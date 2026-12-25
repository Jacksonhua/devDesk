//! 0028 — GitHubPullRequest read-only sync, stable composite identity, page
//! cursors/ETag confirmations, coverage/health rules and view freshness.
//!
//! Sync tests use an injected clock, a real temporary SQLite database, an
//! in-memory credential store and a scripted fake transport/API. Only the HTTP
//! client tests bind a loopback TCP listener; no test performs a real network
//! request.

use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;

use async_trait::async_trait;
use devdesk_lib::activity_repository::ActivityRepository;
use devdesk_lib::application::inspect_health;
use devdesk_lib::credential_store::MemoryCredentialStore;
use devdesk_lib::database::{initialize_database, Database};
use devdesk_lib::domain::ActivityEvent;
use devdesk_lib::github_auth::{
    DeviceFlowRegistry, GitHubAuthService, GitHubAuthTransport, GitHubConnectionState,
    GitHubTransportError, OAuthPayload,
};
use devdesk_lib::github_detail_api::{
    GitHubDetailFetchError, GitHubDetailFetchErrorKind, GitHubDetailPage,
    GitHubPullRequestDetailApi, GitHubPullRequestDetailSnapshot,
};
use devdesk_lib::github_detail_sync::sync_selected_github_pull_request_details;
use devdesk_lib::github_detail_types::{
    GitHubIssueComment, GitHubPullRequestCheck, GitHubPullRequestCommit, GitHubPullRequestFile,
    GitHubPullRequestReview, GitHubPullRequestReviewComment,
};
use devdesk_lib::github_pull_request::{
    get_github_pull_request, list_github_pull_requests, pr_page_scope_key, pr_page_scope_label,
    sync_selected_github_pull_requests, GitHubPullRequestState, GitHubPullRequestSyncOutcome,
    GitHubPullRequestSyncPolicy, GitHubPullRequestView, GitHubPullRequestsView,
};
use devdesk_lib::github_pull_request_api::{
    GitHubPullRequestApi, GitHubPullRequestFetchError, GitHubPullRequestFetchErrorKind,
    GitHubPullRequestPageFetch, GitHubPullRequestSnapshot,
};
use devdesk_lib::github_pull_request_repository::{
    GitHubPullRequestPageState, GitHubPullRequestRecord, GitHubPullRequestStore,
};
use devdesk_lib::github_repo_api::GitHubRepoSnapshot;
use devdesk_lib::github_repo_repository::GitHubRepoStore;
use devdesk_lib::github_repository_api::GitHubRepositoryInfo;
use devdesk_lib::github_sync_repository::GitHubSyncRepositoryStore;
use devdesk_lib::source_repository::{NewCoverage, NewSyncRecord, SourceRepository};
use devdesk_lib::sources::{
    evaluate_freshness, get_source, DataFreshness, SourceHealthStatus, SyncCoverageView,
    SyncRecordView, SyncResult, GITHUB_SOURCE_ID, GITHUB_TTL_MS,
};
use tempfile::tempdir;

const T0: i64 = 1_000_000;
const ACCESS: &str = "ghu_pr_snapshot_access_0028";
const REFRESH: &str = "ghr_pr_snapshot_refresh_0028";

// ---------------------------------------------------------------------------
// Fake GitHub auth transport (device flow) + in-memory OS credential store.
// ---------------------------------------------------------------------------

#[derive(Default)]
struct FakeAuthServer {
    device_queue: Mutex<VecDeque<Result<OAuthPayload, GitHubTransportError>>>,
    poll_queue: Mutex<VecDeque<Result<OAuthPayload, GitHubTransportError>>>,
    refresh_queue: Mutex<VecDeque<Result<OAuthPayload, GitHubTransportError>>>,
}

fn pop<T>(queue: &Mutex<VecDeque<T>>) -> T {
    queue
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .pop_front()
        .expect("scripted fake auth response")
}

impl FakeAuthServer {
    fn queue_device(&self, response: Result<OAuthPayload, GitHubTransportError>) {
        self.device_queue.lock().unwrap().push_back(response);
    }

    fn queue_poll(&self, response: Result<OAuthPayload, GitHubTransportError>) {
        self.poll_queue.lock().unwrap().push_back(response);
    }
}

#[async_trait]
impl GitHubAuthTransport for FakeAuthServer {
    async fn request_device_code(
        &self,
        _client_id: &str,
    ) -> Result<OAuthPayload, GitHubTransportError> {
        pop(&self.device_queue)
    }

    async fn poll_access_token(
        &self,
        _client_id: &str,
        _device_code: &str,
    ) -> Result<OAuthPayload, GitHubTransportError> {
        pop(&self.poll_queue)
    }

    async fn refresh_access_token(
        &self,
        _client_id: &str,
        _refresh_token: &str,
    ) -> Result<OAuthPayload, GitHubTransportError> {
        pop(&self.refresh_queue)
    }
}

fn device_payload() -> OAuthPayload {
    OAuthPayload {
        device_code: Some("sync-pr-device-code".to_string()),
        user_code: Some("PR-0028".to_string()),
        verification_uri: Some("https://github.com/login/device".to_string()),
        expires_in: Some(900),
        interval: Some(5),
        ..OAuthPayload::default()
    }
}

fn token_payload() -> OAuthPayload {
    OAuthPayload {
        access_token: Some(ACCESS.to_string()),
        token_type: Some("bearer".to_string()),
        expires_in: Some(28_800),
        refresh_token: Some(REFRESH.to_string()),
        refresh_token_expires_in: Some(15_897_600),
        ..OAuthPayload::default()
    }
}

// ---------------------------------------------------------------------------
// Fake GitHubPullRequestApi: scripted per owner/name responses and calls.
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
struct PrCall {
    token: String,
    owner: String,
    name: String,
    page: u32,
    etag: Option<String>,
}

type PrFetchResult = Result<GitHubPullRequestPageFetch, GitHubPullRequestFetchError>;

#[derive(Default)]
struct FakePrApi {
    inner: Mutex<FakePrInner>,
}

#[derive(Default)]
struct FakePrInner {
    responses: HashMap<String, VecDeque<PrFetchResult>>,
    calls: Vec<PrCall>,
}

impl FakePrApi {
    fn queue(&self, owner: &str, name: &str, response: PrFetchResult) {
        self.inner
            .lock()
            .unwrap()
            .responses
            .entry(format!("{owner}/{name}"))
            .or_default()
            .push_back(response);
    }

    fn calls(&self) -> Vec<PrCall> {
        self.inner.lock().unwrap().calls.clone()
    }

    fn call_count(&self) -> usize {
        self.inner.lock().unwrap().calls.len()
    }

    /// Keep only the calls recorded since `from` (used to inspect one round).
    fn calls_since(&self, from: usize) -> Vec<PrCall> {
        self.calls().into_iter().skip(from).collect()
    }
}

#[async_trait]
impl GitHubPullRequestApi for FakePrApi {
    async fn list_pull_requests(
        &self,
        access_token: &str,
        owner: &str,
        name: &str,
        page: u32,
        etag: Option<&str>,
    ) -> PrFetchResult {
        let mut inner = self.inner.lock().unwrap();
        inner.calls.push(PrCall {
            token: access_token.to_string(),
            owner: owner.to_string(),
            name: name.to_string(),
            page,
            etag: etag.map(str::to_string),
        });
        let key = format!("{owner}/{name}");
        inner
            .responses
            .get_mut(&key)
            .and_then(|queue| queue.pop_front())
            .unwrap_or_else(|| {
                panic!("no scripted PR response for {key} page={page} etag={etag:?}")
            })
    }
}

// ---------------------------------------------------------------------------
// Snapshot / page helpers.
// ---------------------------------------------------------------------------

fn pr(
    id: &str,
    number: i64,
    title: &str,
    state: GitHubPullRequestState,
) -> GitHubPullRequestSnapshot {
    GitHubPullRequestSnapshot {
        pull_request_id: id.to_string(),
        number,
        title: title.to_string(),
        state,
        html_url: format!("https://github.com/acme/alpha/pull/{number}"),
        author_login: Some("octocat".to_string()),
        draft: Some(false),
        source_created_at: Some(1_700_000_000_000),
        source_updated_at: Some(1_700_100_000_000),
        merged_at: (state == GitHubPullRequestState::Merged).then_some(1_700_200_000_000),
        closed_at: (state != GitHubPullRequestState::Open).then_some(1_700_200_000_000),
        body: Some("PR body from GitHub".to_string()),
        source_branch: Some("feature/pr-view".to_string()),
        target_branch: Some("main".to_string()),
        mergeable: Some(true),
        comments_count: Some(2),
    }
}

fn minimal_pr(
    id: &str,
    number: i64,
    title: &str,
    state: GitHubPullRequestState,
) -> GitHubPullRequestSnapshot {
    GitHubPullRequestSnapshot {
        pull_request_id: id.to_string(),
        number,
        title: title.to_string(),
        state,
        html_url: format!("https://github.com/acme/alpha/pull/{number}"),
        author_login: None,
        draft: None,
        source_created_at: None,
        source_updated_at: None,
        merged_at: None,
        closed_at: None,
        body: None,
        source_branch: None,
        target_branch: None,
        mergeable: None,
        comments_count: None,
    }
}

fn ok_page(
    items: Vec<GitHubPullRequestSnapshot>,
    etag: Option<&str>,
    has_next: bool,
) -> PrFetchResult {
    Ok(GitHubPullRequestPageFetch {
        not_modified: false,
        etag: etag.map(str::to_string),
        items,
        has_next,
    })
}

fn not_modified(etag: Option<&str>) -> PrFetchResult {
    Ok(GitHubPullRequestPageFetch {
        not_modified: true,
        etag: etag.map(str::to_string),
        items: Vec::new(),
        has_next: false,
    })
}

fn fetch_error(kind: GitHubPullRequestFetchErrorKind) -> PrFetchResult {
    Err(GitHubPullRequestFetchError {
        kind,
        retry_after_seconds: None,
    })
}

fn rate_limited(retry_after_seconds: Option<u64>) -> PrFetchResult {
    Err(GitHubPullRequestFetchError {
        kind: GitHubPullRequestFetchErrorKind::RateLimited,
        retry_after_seconds,
    })
}

fn default_policy() -> GitHubPullRequestSyncPolicy {
    GitHubPullRequestSyncPolicy {
        max_attempts: 2,
        retry_backoff_ms: 0,
        max_pages: 50,
    }
}

fn policy_with(max_attempts: u32, max_pages: u32) -> GitHubPullRequestSyncPolicy {
    GitHubPullRequestSyncPolicy {
        max_attempts,
        retry_backoff_ms: 0,
        max_pages,
    }
}

fn repo_snapshot(id: &str, owner: &str, name: &str) -> GitHubRepoSnapshot {
    GitHubRepoSnapshot {
        repository_id: id.to_string(),
        owner_login: owner.to_string(),
        name: name.to_string(),
        full_name: format!("{owner}/{name}"),
        html_url: format!("https://github.com/{owner}/{name}"),
        description: None,
        private: false,
        fork: false,
        archived: false,
        visibility: "public".to_string(),
        default_branch: Some("main".to_string()),
        source_created_at: Some(1_600_000_000_000),
        source_updated_at: Some(1_610_000_000_000),
        source_pushed_at: Some(1_620_000_000_000),
    }
}

fn repository_info(id: &str, owner: &str, name: &str) -> GitHubRepositoryInfo {
    GitHubRepositoryInfo {
        repository_id: id.to_string(),
        installation_id: "101".to_string(),
        owner_login: owner.to_string(),
        name: name.to_string(),
        full_name: format!("{owner}/{name}"),
        html_url: format!("https://github.com/{owner}/{name}"),
        private: false,
    }
}

// ---------------------------------------------------------------------------
// Harness.
// ---------------------------------------------------------------------------

struct Harness {
    _app_data: tempfile::TempDir,
    database: Database,
    store: MemoryCredentialStore,
    flows: DeviceFlowRegistry,
    auth_server: FakeAuthServer,
    api: FakePrApi,
}

impl Harness {
    async fn new() -> Self {
        let app_data = tempdir().unwrap();
        let database = initialize_database(app_data.path()).await.unwrap();
        Self {
            _app_data: app_data,
            database,
            store: MemoryCredentialStore::new(),
            flows: DeviceFlowRegistry::new(),
            auth_server: FakeAuthServer::default(),
            api: FakePrApi::default(),
        }
    }

    fn auth(&self) -> GitHubAuthService<'_> {
        GitHubAuthService::new(&self.database, &self.store, &self.auth_server, &self.flows)
    }

    async fn connected() -> Self {
        let harness = Self::new().await;
        connect_account(&harness, T0).await;
        harness
    }

    async fn seed_repo(&self, id: &str, owner: &str, name: &str, now: i64) {
        GitHubRepoStore::new(self.database.pool())
            .save_snapshot(&repo_snapshot(id, owner, name), "101", None, now)
            .await
            .unwrap();
    }

    async fn select(&self, specs: &[(&str, &str, &str)], now: i64) {
        let repos: Vec<GitHubRepositoryInfo> = specs
            .iter()
            .map(|(id, owner, name)| repository_info(id, owner, name))
            .collect();
        GitHubSyncRepositoryStore::new(self.database.pool())
            .upsert_many(&repos, now)
            .await
            .unwrap();
    }

    /// Seed a `github_repos` row and add an active selection for it.
    async fn add_repo(&self, id: &str, owner: &str, name: &str, now: i64) {
        self.seed_repo(id, owner, name, now).await;
        self.select(&[(id, owner, name)], now).await;
    }

    async fn sync(
        &self,
        now: i64,
        policy: &GitHubPullRequestSyncPolicy,
    ) -> Result<GitHubPullRequestSyncOutcome, devdesk_lib::domain::ProjectError> {
        sync_selected_github_pull_requests(&self.database, &self.auth(), &self.api, now, policy)
            .await
    }

    async fn page_states(&self, repository_id: &str) -> Vec<GitHubPullRequestPageState> {
        GitHubPullRequestStore::new(self.database.pool())
            .list_page_states(repository_id)
            .await
            .unwrap()
    }

    async fn record(&self, repository_id: &str, pull_request_id: &str) -> GitHubPullRequestRecord {
        GitHubPullRequestStore::new(self.database.pool())
            .get(repository_id, pull_request_id)
            .await
            .unwrap()
            .unwrap_or_else(|| panic!("PR {repository_id}/{pull_request_id} exists"))
            .0
    }

    async fn connection_state(&self, now: i64) -> GitHubConnectionState {
        self.auth().connection(now).await.unwrap().state
    }
}

async fn connect_account(harness: &Harness, start: i64) {
    harness.auth_server.queue_device(Ok(device_payload()));
    let flow = harness.auth().begin_device_flow(start).await.unwrap();
    harness.auth_server.queue_poll(Ok(token_payload()));
    let connected = harness
        .auth()
        .poll_device_flow(&flow.flow_id, start + 1_000)
        .await
        .unwrap();
    assert_eq!(
        connected.connection.unwrap().state,
        GitHubConnectionState::Connected
    );
}

async fn count(harness: &Harness, table: &str) -> i64 {
    sqlx::query_scalar(&format!("SELECT COUNT(*) FROM {table}"))
        .fetch_one(harness.database.pool())
        .await
        .unwrap()
}

async fn activities(harness: &Harness) -> Vec<ActivityEvent> {
    ActivityRepository::new(harness.database.pool())
        .list_visible_events()
        .await
        .unwrap()
}

async fn baseline(harness: &Harness, repository_id: &str) -> Option<i64> {
    sqlx::query_scalar(
        "SELECT completed_at FROM github_pull_request_baselines WHERE repository_id = ?",
    )
    .bind(repository_id)
    .fetch_optional(harness.database.pool())
    .await
    .unwrap()
}

async fn github_sync_record_count(harness: &Harness) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM source_sync_records WHERE source_id = ?")
        .bind(GITHUB_SOURCE_ID)
        .fetch_one(harness.database.pool())
        .await
        .unwrap()
}

async fn github_coverage_count(harness: &Harness) -> i64 {
    sqlx::query_scalar(
        "SELECT COUNT(*) FROM source_sync_coverage c \
         JOIN source_sync_records r ON r.id = c.sync_id WHERE r.source_id = ?",
    )
    .bind(GITHUB_SOURCE_ID)
    .fetch_one(harness.database.pool())
    .await
    .unwrap()
}

async fn source_health(harness: &Harness, now: i64) -> (SourceHealthStatus, Option<String>) {
    let source = get_source(&harness.database, GITHUB_SOURCE_ID, now)
        .await
        .unwrap();
    (
        source.health.status,
        source.health.reason.map(|reason| reason.code),
    )
}

async fn view_at(harness: &Harness, now: i64) -> GitHubPullRequestsView {
    list_github_pull_requests(&harness.database, now)
        .await
        .unwrap()
}

fn coverage<'a>(
    record: &'a SyncRecordView,
    repository_id: &str,
    page: u32,
) -> &'a SyncCoverageView {
    record
        .coverage
        .iter()
        .find(|coverage| coverage.scope_key == pr_page_scope_key(repository_id, page))
        .unwrap_or_else(|| panic!("coverage for repo {repository_id} page {page}"))
}

fn view_for<'a>(
    view: &'a GitHubPullRequestsView,
    repository_id: &str,
    pull_request_id: &str,
) -> &'a GitHubPullRequestView {
    view.pull_requests
        .iter()
        .find(|pr| pr.repository_id == repository_id && pr.pull_request_id == pull_request_id)
        .unwrap_or_else(|| panic!("view PR {repository_id}/{pull_request_id}"))
}

// ---------------------------------------------------------------------------
// 1. Only selected repositories; first 200 page saves real fields.
// ---------------------------------------------------------------------------

#[tokio::test]
async fn empty_selection_returns_error_without_any_request_or_record() {
    let h = Harness::connected().await;
    let records_before = github_sync_record_count(&h).await;
    let error = h.sync(T0 + 10_000, &default_policy()).await.unwrap_err();
    assert_eq!(error.code, "github-no-active-repositories");
    assert_eq!(
        error.message,
        "没有可同步的 GitHub 仓库：请先在 Settings 选择仓库，并确认 GitHub 已连接且来源已启用。"
    );
    assert_eq!(
        h.api.call_count(),
        0,
        "no API request for an empty selection"
    );
    assert_eq!(
        github_sync_record_count(&h).await,
        records_before,
        "no SyncRecord is written for an empty selection"
    );
}

#[tokio::test]
async fn only_selected_repos_are_synced_and_first_page_saves_real_fields() {
    let h = Harness::connected().await;
    let seeded_at = T0 + 2_000;
    h.seed_repo("1001", "acme", "alpha", seeded_at).await;
    h.seed_repo("1002", "acme", "beta", seeded_at).await;
    // Accessible in `github_repos` but never selected: not a target.
    h.seed_repo("1003", "acme", "gamma", seeded_at).await;
    h.select(
        &[("1001", "acme", "alpha"), ("1002", "acme", "beta")],
        seeded_at,
    )
    .await;

    let now = T0 + 10_000;
    let mut merged = pr("501", 1, "Merged one", GitHubPullRequestState::Merged);
    merged.author_login = Some("alice".to_string());
    merged.draft = Some(true);
    merged.html_url = "https://github.com/acme/alpha/pull/1".to_string();
    merged.merged_at = Some(1_700_200_000_000);
    merged.closed_at = Some(1_700_200_000_000);
    let mut closed = pr("502", 2, "Closed one", GitHubPullRequestState::Closed);
    closed.author_login = None;
    closed.merged_at = None;
    closed.closed_at = Some(1_700_300_000_000);
    let open = pr("503", 3, "Open one", GitHubPullRequestState::Open);
    let minimal = minimal_pr("504", 4, "Minimal one", GitHubPullRequestState::Open);

    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![merged, closed, open, minimal],
            Some("etag-alpha-1"),
            false,
        ),
    );
    h.api.queue(
        "acme",
        "beta",
        ok_page(
            vec![pr("601", 1, "Beta one", GitHubPullRequestState::Open)],
            Some("etag-beta-1"),
            false,
        ),
    );

    let outcome = h.sync(now, &default_policy()).await.unwrap();
    assert_eq!(outcome.refreshed_pages, 2);
    assert_eq!(outcome.failed_pages, 0);

    let calls = h.api.calls();
    assert_eq!(calls.len(), 2, "only the two selected repos are requested");
    assert!(calls.iter().all(|call| call.token == ACCESS));
    assert_eq!(
        calls
            .iter()
            .map(|call| format!("{}/{}", call.owner, call.name))
            .collect::<Vec<_>>(),
        vec!["acme/alpha".to_string(), "acme/beta".to_string()]
    );
    assert!(calls
        .iter()
        .all(|call| call.page == 1 && call.etag.is_none()));

    let latest = outcome.view.latest_sync.clone().expect("PR latest sync");
    assert_eq!(latest.result, SyncResult::Succeeded);
    assert!(latest.error.is_none());
    assert_eq!(latest.coverage.len(), 2);
    assert_eq!(latest.coverage[0].scope_key, pr_page_scope_key("1001", 1));
    assert_eq!(latest.coverage[0].scope_key, "github_prs:1001:page:1");
    assert_eq!(
        latest.coverage[0].scope_label,
        pr_page_scope_label("acme/alpha", 1)
    );
    assert_eq!(
        latest.coverage[0].scope_label,
        "GitHub PR · acme/alpha · 第 1 页"
    );
    assert_eq!(latest.coverage[1].scope_key, pr_page_scope_key("1002", 1));
    assert_eq!(
        latest.coverage[1].scope_label,
        pr_page_scope_label("acme/beta", 1)
    );
    assert_eq!(
        latest.coverage[1].scope_label,
        "GitHub PR · acme/beta · 第 1 页"
    );
    for entry in &latest.coverage {
        assert!(entry.refreshed);
        assert_eq!(entry.confirmed_at, Some(now));
        assert!(entry.reason.is_none());
    }
    assert_eq!(outcome.source.id, GITHUB_SOURCE_ID);
    assert_eq!(outcome.source.health.status, SourceHealthStatus::Available);
    assert!(
        !outcome
            .source
            .scopes
            .iter()
            .any(|scope| scope.scope_key.starts_with("github_prs:")),
        "the Source's repository scopes must stay repo-only"
    );

    let merged_row = h.record("1001", "501").await;
    assert_eq!(merged_row.repository_id, "1001");
    assert_eq!(merged_row.pull_request_id, "501");
    assert_eq!(merged_row.number, 1);
    assert_eq!(merged_row.title, "Merged one");
    assert_eq!(merged_row.state, GitHubPullRequestState::Merged);
    assert_eq!(merged_row.html_url, "https://github.com/acme/alpha/pull/1");
    assert_eq!(merged_row.author_login.as_deref(), Some("alice"));
    assert_eq!(merged_row.draft, Some(true));
    assert_eq!(merged_row.source_created_at, Some(1_700_000_000_000));
    assert_eq!(merged_row.source_updated_at, Some(1_700_100_000_000));
    assert_eq!(merged_row.merged_at, Some(1_700_200_000_000));
    assert_eq!(merged_row.closed_at, Some(1_700_200_000_000));
    assert_eq!(merged_row.first_seen_at, now);
    assert_eq!(merged_row.last_synced_at, now);
    assert_eq!(merged_row.last_confirmed_at, now);
    assert_eq!(
        merged_row.last_confirmed_sync_id.as_deref(),
        Some(latest.id.as_str())
    );
    assert_eq!(merged_row.missing_at, None);

    let closed_row = h.record("1001", "502").await;
    assert_eq!(closed_row.state, GitHubPullRequestState::Closed);
    assert_eq!(closed_row.author_login, None);
    assert_eq!(closed_row.merged_at, None);
    assert_eq!(closed_row.closed_at, Some(1_700_300_000_000));
    assert_eq!(closed_row.draft, Some(false));

    let open_row = h.record("1001", "503").await;
    assert_eq!(open_row.state, GitHubPullRequestState::Open);
    assert_eq!(open_row.author_login.as_deref(), Some("octocat"));
    assert_eq!(open_row.merged_at, None);
    assert_eq!(open_row.closed_at, None);

    let minimal_row = h.record("1001", "504").await;
    assert_eq!(minimal_row.state, GitHubPullRequestState::Open);
    assert_eq!(minimal_row.author_login, None);
    assert_eq!(minimal_row.draft, None);
    assert_eq!(minimal_row.source_created_at, None);
    assert_eq!(minimal_row.source_updated_at, None);
    assert_eq!(minimal_row.merged_at, None);
    assert_eq!(minimal_row.closed_at, None);

    let beta_row = h.record("1002", "601").await;
    assert_eq!(
        beta_row.number, 1,
        "number is only unique within a repository"
    );
    assert_eq!(beta_row.title, "Beta one");

    let states = h.page_states("1001").await;
    assert_eq!(
        states,
        vec![GitHubPullRequestPageState {
            repository_id: "1001".to_string(),
            page: 1,
            etag: Some("etag-alpha-1".to_string()),
            pull_request_ids: vec![
                "501".to_string(),
                "502".to_string(),
                "503".to_string(),
                "504".to_string()
            ],
            has_next: false,
            last_confirmed_at: now,
        }]
    );
    assert_eq!(
        h.page_states("1002").await[0].etag.as_deref(),
        Some("etag-beta-1")
    );

    assert_eq!(count(&h, "github_pull_requests").await, 5);
    assert_eq!(
        sqlx::query_scalar::<_, i64>(
            "SELECT COUNT(*) FROM github_pull_request_pages WHERE repository_id = '1003'"
        )
        .fetch_one(h.database.pool())
        .await
        .unwrap(),
        0
    );
    assert_eq!(
        count(&h, "activity_events").await,
        0,
        "0028 writes no activity"
    );

    let view = view_at(&h, now).await;
    for pull_request in &view.pull_requests {
        assert!(pull_request.refreshed_in_latest);
        assert_eq!(pull_request.freshness, DataFreshness::Fresh);
    }
}

// ---------------------------------------------------------------------------
// 2. Pagination, 304/ETag confirmation and empty repository.
// ---------------------------------------------------------------------------

#[tokio::test]
async fn pagination_collects_all_pages_and_counter_handles_empty_state() {
    let h = Harness::connected().await;
    h.add_repo("1001", "acme", "alpha", T0 + 2_000).await;
    let now1 = T0 + 10_000;
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![
                pr("11", 1, "One", GitHubPullRequestState::Open),
                pr("12", 2, "Two", GitHubPullRequestState::Open),
            ],
            Some("etag-p1"),
            true,
        ),
    );
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![pr("13", 3, "Three", GitHubPullRequestState::Open)],
            Some("etag-p2"),
            true,
        ),
    );
    h.api
        .queue("acme", "alpha", ok_page(vec![], Some("etag-p3"), false));

    let first = h.sync(now1, &default_policy()).await.unwrap();
    assert_eq!(first.refreshed_pages, 3);
    assert_eq!(first.failed_pages, 0);
    let calls = h.api.calls();
    assert_eq!(
        calls.iter().map(|call| call.page).collect::<Vec<_>>(),
        vec![1, 2, 3]
    );
    assert!(calls.iter().all(|call| call.etag.is_none()));
    let first_sync = first.view.latest_sync.clone().unwrap();
    assert_eq!(first_sync.result, SyncResult::Succeeded);
    assert_eq!(
        first_sync
            .coverage
            .iter()
            .map(|entry| entry.scope_key.as_str())
            .collect::<Vec<_>>(),
        vec![
            "github_prs:1001:page:1",
            "github_prs:1001:page:2",
            "github_prs:1001:page:3"
        ]
    );
    assert!(first_sync.coverage.iter().all(|entry| entry.refreshed
        && entry.confirmed_at == Some(now1)
        && entry.reason.is_none()));

    let states = h.page_states("1001").await;
    assert_eq!(states.len(), 3);
    assert_eq!(states[0].etag.as_deref(), Some("etag-p1"));
    assert_eq!(
        states[0].pull_request_ids,
        vec!["11".to_string(), "12".to_string()]
    );
    assert!(states[0].has_next);
    assert_eq!(states[1].etag.as_deref(), Some("etag-p2"));
    assert_eq!(states[1].pull_request_ids, vec!["13".to_string()]);
    assert!(states[1].has_next);
    assert_eq!(states[2].etag.as_deref(), Some("etag-p3"));
    assert!(states[2].pull_request_ids.is_empty());
    assert!(!states[2].has_next);
    assert_eq!(count(&h, "github_pull_requests").await, 3);

    // Unchanged second run: every page answers 304 with its stored ETag.
    let now2 = T0 + 20_000;
    let calls_before = h.api.call_count();
    h.api
        .queue("acme", "alpha", not_modified(Some("etag-p1-refreshed")));
    h.api.queue("acme", "alpha", not_modified(None));
    h.api.queue("acme", "alpha", not_modified(None));
    let second = h.sync(now2, &default_policy()).await.unwrap();
    assert_eq!(second.refreshed_pages, 3);
    assert_eq!(second.failed_pages, 0);
    let second_calls = h.api.calls_since(calls_before);
    assert_eq!(
        second_calls
            .iter()
            .map(|call| call.page)
            .collect::<Vec<_>>(),
        vec![1, 2, 3]
    );
    assert_eq!(
        second_calls
            .iter()
            .map(|call| call.etag.clone())
            .collect::<Vec<_>>(),
        vec![
            Some("etag-p1".to_string()),
            Some("etag-p2".to_string()),
            Some("etag-p3".to_string())
        ]
    );
    let second_sync = second.view.latest_sync.clone().unwrap();
    assert_eq!(second_sync.result, SyncResult::Succeeded);
    assert!(second_sync.coverage.iter().all(|entry| entry.refreshed));
    assert_eq!(
        second
            .view
            .pull_requests
            .iter()
            .map(|entry| entry.refreshed_in_latest)
            .collect::<Vec<_>>(),
        vec![true, true, true]
    );

    for id in ["11", "12", "13"] {
        let row = h.record("1001", id).await;
        assert_eq!(row.first_seen_at, now1, "first_seen_at is preserved");
        assert_eq!(row.last_synced_at, now1, "304 never moves last_synced_at");
        assert_eq!(row.last_confirmed_at, now2);
        assert_eq!(
            row.last_confirmed_sync_id.as_deref(),
            Some(second_sync.id.as_str())
        );
        assert_eq!(row.missing_at, None);
    }
    let row = h.record("1001", "11").await;
    assert_eq!(row.title, "One");
    let states = h.page_states("1001").await;
    assert_eq!(
        states[0].etag.as_deref(),
        Some("etag-p1-refreshed"),
        "COALESCE(response, stored)"
    );
    assert_eq!(
        states[1].etag.as_deref(),
        Some("etag-p2"),
        "missing 304 ETag keeps stored ETag"
    );
    assert_eq!(states[0].last_confirmed_at, now2);
    assert_eq!(states[2].last_confirmed_at, now2);
    assert_eq!(count(&h, "github_pull_requests").await, 3);
    assert_eq!(count(&h, "activity_events").await, 0);
    assert!(view_at(&h, now2)
        .await
        .latest_sync
        .unwrap()
        .coverage
        .iter()
        .all(|c| c.refreshed));

    // An empty repository (200 [] has_next=false) succeeds with one page and no rows.
    let empty = Harness::connected().await;
    empty.add_repo("2001", "empty", "repo", T0 + 2_000).await;
    empty
        .api
        .queue("empty", "repo", ok_page(vec![], Some("etag-empty"), false));
    let outcome = empty.sync(T0 + 10_000, &default_policy()).await.unwrap();
    assert_eq!(outcome.refreshed_pages, 1);
    assert_eq!(outcome.failed_pages, 0);
    assert_eq!(count(&empty, "github_pull_requests").await, 0);
    let states = empty.page_states("2001").await;
    assert_eq!(states.len(), 1);
    assert!(states[0].pull_request_ids.is_empty());
    assert!(!states[0].has_next);
    let sync = outcome.view.latest_sync.unwrap();
    assert_eq!(sync.result, SyncResult::Succeeded);
    assert_eq!(sync.coverage.len(), 1);
    assert_eq!(sync.coverage[0].scope_key, "github_prs:2001:page:1");
    assert!(sync.coverage[0].refreshed);
}

#[tokio::test]
async fn not_modified_without_a_stored_cursor_fails_that_page() {
    let h = Harness::connected().await;
    h.add_repo("1001", "acme", "alpha", T0 + 2_000).await;
    let now = T0 + 10_000;
    let health_before = source_health(&h, now).await;
    h.api
        .queue("acme", "alpha", not_modified(Some("etag-without-state")));
    let outcome = h.sync(now, &default_policy()).await.unwrap();
    assert_eq!(outcome.refreshed_pages, 0);
    assert_eq!(outcome.failed_pages, 1);
    let sync = outcome.view.latest_sync.unwrap();
    assert_eq!(sync.result, SyncResult::Failed);
    assert_eq!(
        sync.error.as_ref().unwrap().code,
        "github-pr-cursor-missing"
    );
    let entry = coverage(&sync, "1001", 1);
    assert!(!entry.refreshed);
    assert_eq!(entry.confirmed_at, None);
    assert_eq!(
        entry.reason.as_ref().unwrap().code,
        "github-pr-cursor-missing"
    );
    assert_eq!(
        entry.reason.as_ref().unwrap().message,
        "GitHub 返回内容未变化，但本地没有这一页的游标；本次未确认该页。"
    );
    assert!(
        h.page_states("1001").await.is_empty(),
        "a 304 without stored state never creates a cursor"
    );
    assert_eq!(count(&h, "github_pull_requests").await, 0);
    assert_eq!(
        source_health(&h, now).await,
        health_before,
        "a non-401 failure leaves health unchanged"
    );
}

// ---------------------------------------------------------------------------
// 3. Loopback HTTP client: GET-only, conditional, status mapping, parsing.
// ---------------------------------------------------------------------------

struct MockResponse {
    status: u16,
    headers: Vec<(String, String)>,
    body: String,
}

impl MockResponse {
    fn new(status: u16, body: &str) -> Self {
        Self {
            status,
            headers: Vec::new(),
            body: body.to_string(),
        }
    }

    fn header(mut self, name: &str, value: &str) -> Self {
        self.headers.push((name.to_string(), value.to_string()));
        self
    }
}

async fn read_request_head(stream: &mut tokio::net::TcpStream) -> String {
    use tokio::io::AsyncReadExt;
    let mut buffer = Vec::new();
    let mut chunk = [0_u8; 4096];
    loop {
        let read = stream.read(&mut chunk).await.unwrap();
        if read == 0 {
            break;
        }
        buffer.extend_from_slice(&chunk[..read]);
        if let Some(position) = buffer.windows(4).position(|window| window == b"\r\n\r\n") {
            return String::from_utf8_lossy(&buffer[..position]).to_string();
        }
    }
    panic!(
        "incomplete HTTP request: {}",
        String::from_utf8_lossy(&buffer)
    );
}

fn reason_phrase(status: u16) -> &'static str {
    match status {
        200 => "OK",
        304 => "Not Modified",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        418 => "I'm a teapot",
        429 => "Too Many Requests",
        500 => "Internal Server Error",
        _ => "Status",
    }
}

async fn serve_mock(
    listener: tokio::net::TcpListener,
    responses: Vec<MockResponse>,
) -> Vec<String> {
    use tokio::io::AsyncWriteExt;
    let mut captured = Vec::new();
    for response in responses {
        let (mut stream, _) = listener.accept().await.unwrap();
        let head = read_request_head(&mut stream).await;
        captured.push(head);
        let mut raw = format!(
            "HTTP/1.1 {} {}\r\n",
            response.status,
            reason_phrase(response.status)
        );
        for (name, value) in &response.headers {
            raw.push_str(&format!("{name}: {value}\r\n"));
        }
        raw.push_str(&format!(
            "Content-Length: {}\r\nConnection: close\r\n\r\n",
            response.body.len()
        ));
        raw.push_str(&response.body);
        stream.write_all(raw.as_bytes()).await.unwrap();
        stream.flush().await.unwrap();
    }
    captured
}

#[tokio::test]
async fn http_client_is_get_only_conditional_and_maps_statuses() {
    use devdesk_lib::github_pull_request_api::HttpGitHubPullRequestApi;

    let body = concat!(
        r#"[{"id":9001,"number":7,"title":"Merged feature","state":"closed","html_url":"https://github.com/acme/alpha/pull/7","user":{"login":"alice"},"draft":false,"created_at":"2020-01-02T03:04:05Z","updated_at":"2021-02-03T04:05:06Z","closed_at":"2022-01-01T00:00:00Z","merged_at":"2022-01-01T00:00:00Z","body":"secret-body-should-be-ignored","labels":[]},"#,
        r#"{"id":9002,"number":8,"title":"Draft PR","state":"OPEN","html_url":"https://github.com/acme/alpha/pull/8","user":null,"created_at":null},"#,
        r#"{"id":9003,"number":9,"title":"Closed PR","state":"closed","html_url":"https://github.com/acme/alpha/pull/9","merged_at":null,"closed_at":"2022-01-01T00:00:00Z"}]"#
    );
    let long_body = {
        let items: Vec<String> = (0..100)
            .map(|index| {
                format!(
                    r#"{{"id":{},"number":{},"title":"PR {}","state":"open","html_url":"https://github.com/acme/alpha/pull/{}"}}"#,
                    index + 1,
                    index + 1,
                    index + 1,
                    index + 1
                )
            })
            .collect();
        format!("[{}]", items.join(","))
    };
    let invalid_time = r#"[{"id":1,"number":1,"title":"t","state":"open","html_url":"https://x/1","created_at":"not-a-time"}]"#;
    let invalid_state =
        r#"[{"id":1,"number":1,"title":"t","state":"weird","html_url":"https://x/1"}]"#;
    let invalid_state_with_merged_at = r#"[{"id":1,"number":1,"title":"t","state":"weird","html_url":"https://x/1","merged_at":"2022-01-01T00:00:00Z"}]"#;
    let missing_title = r#"[{"id":1,"number":1,"state":"open","html_url":"https://x/1"}]"#;
    let invalid_id = r#"[{"id":0,"number":1,"title":"t","state":"open","html_url":"https://x/1"}]"#;
    let link_next = "<http://example.invalid/repos/acme/alpha/pulls?page=3>; rel=\"next\", <http://example.invalid/repos/acme/alpha/pulls?page=9>; rel=\"last\"";
    let responses = vec![
        MockResponse::new(200, body)
            .header("ETag", "W/\"pr-etag-1\"")
            .header("Link", link_next)
            .header("Content-Type", "application/json"),
        MockResponse::new(200, "[]").header("ETag", "W/\"pr-etag-2\""),
        MockResponse::new(200, &long_body),
        MockResponse::new(304, "").header("ETag", "W/\"pr-etag-1\""),
        MockResponse::new(401, r#"{"message":"secret-body-unauthorized"}"#),
        MockResponse::new(403, "{}").header("x-ratelimit-remaining", "0"),
        MockResponse::new(403, "{}"),
        MockResponse::new(403, "{}").header("Retry-After", "9"),
        MockResponse::new(404, "{}"),
        MockResponse::new(429, "{}").header("Retry-After", "17"),
        MockResponse::new(429, "{}"),
        MockResponse::new(500, "oops").header("Retry-After", "3"),
        MockResponse::new(200, invalid_time),
        MockResponse::new(200, invalid_state),
        MockResponse::new(200, invalid_state_with_merged_at),
        MockResponse::new(200, missing_title),
        MockResponse::new(200, invalid_id),
        MockResponse::new(418, "{}"),
    ];
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(serve_mock(listener, responses));
    let api = HttpGitHubPullRequestApi::with_base(format!("http://{address}")).unwrap();
    let token = "ghu_pr_http_access_0028";

    let first = api
        .list_pull_requests(token, "acme", "alpha", 2, Some("W/\"pr-etag-0\""))
        .await
        .unwrap();
    assert!(!first.not_modified);
    assert_eq!(first.etag.as_deref(), Some("W/\"pr-etag-1\""));
    assert!(first.has_next, "Link rel=next means another page exists");
    assert_eq!(first.items.len(), 3);
    let merged = &first.items[0];
    assert_eq!(merged.pull_request_id, "9001");
    assert_eq!(merged.number, 7);
    assert_eq!(merged.title, "Merged feature");
    assert_eq!(merged.state, GitHubPullRequestState::Merged);
    assert_eq!(merged.html_url, "https://github.com/acme/alpha/pull/7");
    assert_eq!(merged.author_login.as_deref(), Some("alice"));
    assert_eq!(merged.draft, Some(false));
    assert_eq!(merged.source_created_at, Some(1_577_934_245_000));
    assert_eq!(merged.source_updated_at, Some(1_612_325_106_000));
    assert_eq!(merged.closed_at, Some(1_640_995_200_000));
    assert_eq!(merged.merged_at, Some(1_640_995_200_000));
    let open = &first.items[1];
    assert_eq!(open.pull_request_id, "9002");
    assert_eq!(open.state, GitHubPullRequestState::Open);
    assert_eq!(open.author_login, None);
    assert_eq!(open.draft, None, "missing draft stays None, never invented");
    assert_eq!(open.source_created_at, None);
    assert_eq!(open.source_updated_at, None);
    assert_eq!(open.merged_at, None);
    assert_eq!(open.closed_at, None);
    let closed = &first.items[2];
    assert_eq!(closed.state, GitHubPullRequestState::Closed);
    assert_eq!(closed.author_login, None);
    assert_eq!(closed.draft, None);
    assert_eq!(closed.merged_at, None);
    assert_eq!(closed.closed_at, Some(1_640_995_200_000));

    let second = api
        .list_pull_requests(token, "acme", "alpha", 1, None)
        .await
        .unwrap();
    assert!(second.items.is_empty());
    assert_eq!(second.etag.as_deref(), Some("W/\"pr-etag-2\""));
    assert!(
        !second.has_next,
        "missing Link with fewer than 100 items ends pagination"
    );

    let long = api
        .list_pull_requests(token, "acme", "alpha", 1, None)
        .await
        .unwrap();
    assert_eq!(long.items.len(), 100);
    assert!(
        long.has_next,
        "missing Link with >= 100 items conservatively continues"
    );
    assert_eq!(long.etag, None);

    let third = api
        .list_pull_requests(token, "acme", "alpha", 2, Some("W/\"pr-etag-1\""))
        .await
        .unwrap();
    assert!(third.not_modified);
    assert!(third.items.is_empty());
    assert!(!third.has_next);
    assert_eq!(third.etag.as_deref(), Some("W/\"pr-etag-1\""));

    let cases = [
        (GitHubPullRequestFetchErrorKind::Unauthorized, None),
        (GitHubPullRequestFetchErrorKind::RateLimited, None),
        (GitHubPullRequestFetchErrorKind::PermissionDenied, None),
        (GitHubPullRequestFetchErrorKind::RateLimited, Some(9)),
        (GitHubPullRequestFetchErrorKind::NotFound, None),
        (GitHubPullRequestFetchErrorKind::RateLimited, Some(17)),
        (GitHubPullRequestFetchErrorKind::RateLimited, None),
        (GitHubPullRequestFetchErrorKind::Server, Some(3)),
        (GitHubPullRequestFetchErrorKind::Protocol, None),
        (GitHubPullRequestFetchErrorKind::Protocol, None),
        (GitHubPullRequestFetchErrorKind::Protocol, None),
        (GitHubPullRequestFetchErrorKind::Protocol, None),
        (GitHubPullRequestFetchErrorKind::Protocol, None),
        (GitHubPullRequestFetchErrorKind::Protocol, None),
    ];
    for (kind, retry_after) in cases {
        let error = api
            .list_pull_requests(token, "acme", "alpha", 1, None)
            .await
            .unwrap_err();
        assert_eq!(error.kind, kind);
        assert_eq!(error.retry_after_seconds, retry_after);
        let debug = format!("{error:?}");
        assert!(!debug.contains(token), "no token may leak into errors");
        assert!(
            !debug.contains("secret-body"),
            "no response body may leak into errors"
        );
    }

    let heads = server.await.unwrap();
    assert_eq!(heads.len(), 18);
    for head in &heads {
        let lower = head.to_lowercase();
        assert!(
            head.starts_with("GET /repos/acme/alpha/pulls?"),
            "GET-only client: {head}"
        );
        assert!(lower.contains("authorization: bearer ghu_pr_http_access_0028"));
        assert!(lower.contains("accept: application/vnd.github+json"));
        assert!(lower.contains("user-agent: devdesk/"));
    }
    assert!(
        heads[0].starts_with(
            "GET /repos/acme/alpha/pulls?state=all&per_page=100&page=2&sort=created&direction=asc HTTP/1.1"
        ),
        "unexpected request line: {}",
        heads[0]
    );
    assert!(heads[0]
        .to_lowercase()
        .contains("if-none-match: w/\"pr-etag-0\""));
    assert!(!heads[1].to_lowercase().contains("if-none-match"));
    assert!(heads[1].contains("page=1"));
    assert!(heads[3]
        .to_lowercase()
        .contains("if-none-match: w/\"pr-etag-1\""));
    for head in &heads[4..] {
        assert!(!head.to_lowercase().contains("if-none-match"));
    }
}

#[tokio::test]
async fn http_client_encodes_path_segments_and_maps_network_errors() {
    use devdesk_lib::github_pull_request_api::HttpGitHubPullRequestApi;

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(serve_mock(listener, vec![MockResponse::new(404, "{}")]));
    let api = HttpGitHubPullRequestApi::with_base(format!("http://{address}")).unwrap();
    let error = api
        .list_pull_requests("token-encode-0028", "we/ird", "na me", 1, None)
        .await
        .unwrap_err();
    assert_eq!(error.kind, GitHubPullRequestFetchErrorKind::NotFound);
    assert!(!format!("{error:?}").contains("token-encode-0028"));
    let heads = server.await.unwrap();
    assert!(
        heads[0].starts_with(
            "GET /repos/we%2Fird/na%20me/pulls?state=all&per_page=100&page=1&sort=created&direction=asc HTTP/1.1"
        ),
        "unexpected request path: {}",
        heads[0]
    );

    // page 0 is invalid and must never issue a request.
    let error = api
        .list_pull_requests("token-encode-0028", "acme", "alpha", 0, None)
        .await
        .unwrap_err();
    assert_eq!(error.kind, GitHubPullRequestFetchErrorKind::Protocol);

    // A port with no listener maps to Network, never Protocol.
    let closed = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let closed_address = closed.local_addr().unwrap();
    drop(closed);
    let offline = HttpGitHubPullRequestApi::with_base(format!("http://{closed_address}")).unwrap();
    let error = offline
        .list_pull_requests("token-encode-0028", "acme", "alpha", 1, None)
        .await
        .unwrap_err();
    assert_eq!(error.kind, GitHubPullRequestFetchErrorKind::Network);
    assert!(error.retry_after_seconds.is_none());
}

// ---------------------------------------------------------------------------
// 4. Partial page failure keeps the old snapshot, ETag and confirmation.
// ---------------------------------------------------------------------------

#[tokio::test]
async fn partial_page_failure_keeps_old_snapshot_etag_and_confirmation() {
    let h = Harness::connected().await;
    h.add_repo("1001", "acme", "alpha", T0 + 2_000).await;
    let now1 = T0 + 10_000;
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![
                pr("21", 1, "A one", GitHubPullRequestState::Open),
                pr("22", 2, "B one", GitHubPullRequestState::Open),
            ],
            Some("etag-1-old"),
            true,
        ),
    );
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![pr("23", 3, "C one", GitHubPullRequestState::Open)],
            Some("etag-2-old"),
            false,
        ),
    );
    let first = h.sync(now1, &default_policy()).await.unwrap();
    assert_eq!(first.refreshed_pages, 2);
    let first_sync = first.view.latest_sync.clone().unwrap();

    // Round 2: page 1 returns a changed title for A, page 2 fails with Server.
    let now2 = T0 + 20_000;
    let calls_before = h.api.call_count();
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![pr("21", 1, "A two", GitHubPullRequestState::Closed)],
            Some("etag-1-new"),
            true,
        ),
    );
    h.api.queue(
        "acme",
        "alpha",
        fetch_error(GitHubPullRequestFetchErrorKind::Server),
    );
    h.api.queue(
        "acme",
        "alpha",
        fetch_error(GitHubPullRequestFetchErrorKind::Server),
    );
    let second = h.sync(now2, &default_policy()).await.unwrap();
    assert_eq!(second.refreshed_pages, 1);
    assert_eq!(second.failed_pages, 1);
    let second_calls = h.api.calls_since(calls_before);
    assert_eq!(
        second_calls
            .iter()
            .map(|call| call.page)
            .collect::<Vec<_>>(),
        vec![1, 2, 2],
        "server failure on page 2 is retried up to max_attempts=2"
    );
    let second_sync = second.view.latest_sync.clone().unwrap();
    assert_eq!(second_sync.result, SyncResult::Partial);
    assert!(second_sync.error.is_none());
    assert_eq!(second_sync.coverage.len(), 2);
    let page1 = coverage(&second_sync, "1001", 1);
    assert!(page1.refreshed);
    assert_eq!(page1.confirmed_at, Some(now2));
    assert!(page1.reason.is_none());
    let page2 = coverage(&second_sync, "1001", 2);
    assert!(!page2.refreshed);
    assert_eq!(page2.confirmed_at, None);
    assert_eq!(page2.reason.as_ref().unwrap().code, "github-server-error");
    assert_eq!(page2.scope_label, "GitHub PR · acme/alpha · 第 2 页");

    let a = h.record("1001", "21").await;
    assert_eq!(a.title, "A two");
    assert_eq!(a.state, GitHubPullRequestState::Closed);
    assert_eq!(a.last_synced_at, now2);
    assert_eq!(a.last_confirmed_at, now2);
    assert_eq!(
        a.last_confirmed_sync_id.as_deref(),
        Some(second_sync.id.as_str())
    );
    assert_eq!(a.missing_at, None);

    let b = h.record("1001", "22").await;
    assert_eq!(b.title, "B one");
    assert_eq!(b.last_synced_at, now1);
    assert_eq!(b.last_confirmed_at, now1);
    assert_eq!(
        b.last_confirmed_sync_id.as_deref(),
        Some(first_sync.id.as_str())
    );
    assert_eq!(
        b.missing_at, None,
        "incomplete enumeration never marks missing"
    );

    let c = h.record("1001", "23").await;
    assert_eq!(c.title, "C one");
    assert_eq!(c.last_synced_at, now1);
    assert_eq!(c.last_confirmed_at, now1);
    assert_eq!(
        c.last_confirmed_sync_id.as_deref(),
        Some(first_sync.id.as_str())
    );
    assert_eq!(c.missing_at, None);

    let states = h.page_states("1001").await;
    assert_eq!(states[0].etag.as_deref(), Some("etag-1-new"));
    assert_eq!(states[0].pull_request_ids, vec!["21".to_string()]);
    assert_eq!(states[0].last_confirmed_at, now2);
    assert_eq!(states[1].etag.as_deref(), Some("etag-2-old"));
    assert_eq!(states[1].pull_request_ids, vec!["23".to_string()]);
    assert_eq!(
        states[1].last_confirmed_at, now1,
        "failed page cursor is not advanced"
    );
    assert!(!states[1].has_next);

    let view = view_at(&h, now2).await;
    assert!(view_for(&view, "1001", "21").refreshed_in_latest);
    assert!(!view_for(&view, "1001", "22").refreshed_in_latest);
    assert!(!view_for(&view, "1001", "23").refreshed_in_latest);
    assert_eq!(view_for(&view, "1001", "23").title, "C one");

    // Round 3: page 1 304, page 2 succeeds again -> SUCCEEDED, no duplicate rows.
    let now3 = T0 + 30_000;
    let calls_before = h.api.call_count();
    h.api
        .queue("acme", "alpha", not_modified(Some("etag-1-new")));
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![pr("23", 3, "C two", GitHubPullRequestState::Merged)],
            Some("etag-2-new"),
            false,
        ),
    );
    let third = h.sync(now3, &default_policy()).await.unwrap();
    assert_eq!(third.refreshed_pages, 2);
    assert_eq!(third.failed_pages, 0);
    let third_calls = h.api.calls_since(calls_before);
    assert_eq!(
        third_calls
            .iter()
            .map(|call| (call.page, call.etag.clone()))
            .collect::<Vec<_>>(),
        vec![
            (1, Some("etag-1-new".to_string())),
            (2, Some("etag-2-old".to_string()))
        ]
    );
    let third_sync = third.view.latest_sync.clone().unwrap();
    assert_eq!(third_sync.result, SyncResult::Succeeded);
    let a = h.record("1001", "21").await;
    assert_eq!(
        a.last_synced_at, now2,
        "304 keeps last_synced_at from the last 200"
    );
    assert_eq!(a.last_confirmed_at, now3);
    assert_eq!(
        a.last_confirmed_sync_id.as_deref(),
        Some(third_sync.id.as_str())
    );
    let c = h.record("1001", "23").await;
    assert_eq!(c.title, "C two");
    assert_eq!(c.state, GitHubPullRequestState::Merged);
    assert_eq!(c.last_synced_at, now3);
    assert_eq!(c.last_confirmed_at, now3);
    let b = h.record("1001", "22").await;
    assert_eq!(b.missing_at, Some(now3), "complete enumeration now omits B");
    assert_eq!(
        b.last_confirmed_at, now1,
        "missing marking never moves confirmation"
    );
    assert_eq!(
        count(&h, "github_pull_requests").await,
        3,
        "no duplicate rows"
    );
    let states = h.page_states("1001").await;
    assert_eq!(states[1].etag.as_deref(), Some("etag-2-new"));
    assert_eq!(states[1].last_confirmed_at, now3);
    assert_eq!(states[1].pull_request_ids, vec!["23".to_string()]);
    let view = view_at(&h, now3).await;
    assert_eq!(view.pull_requests.len(), 3);
    assert_eq!(view_for(&view, "1001", "22").missing_at, Some(now3));
    assert!(!view_for(&view, "1001", "22").refreshed_in_latest);
}

// ---------------------------------------------------------------------------
// 5. All-failed non-401 preserves history/health/connection and TTL freshness.
// ---------------------------------------------------------------------------

#[tokio::test]
async fn failed_first_page_preserves_history_and_health_rules() {
    let h = Harness::connected().await;
    h.add_repo("1001", "acme", "alpha", T0 + 2_000).await;
    h.add_repo("1002", "acme", "beta", T0 + 2_000).await;
    let now1 = T0 + 10_000;
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![pr("31", 1, "Alpha one", GitHubPullRequestState::Open)],
            Some("etag-a"),
            false,
        ),
    );
    h.api.queue(
        "acme",
        "beta",
        ok_page(
            vec![pr("41", 1, "Beta one", GitHubPullRequestState::Open)],
            Some("etag-b"),
            false,
        ),
    );
    let first = h.sync(now1, &default_policy()).await.unwrap();
    assert_eq!(first.refreshed_pages, 2);
    let first_sync = first.view.latest_sync.clone().unwrap();

    let now2 = T0 + 20_000;
    let calls_before = h.api.call_count();
    h.api.queue(
        "acme",
        "alpha",
        fetch_error(GitHubPullRequestFetchErrorKind::NotFound),
    );
    h.api.queue(
        "acme",
        "beta",
        fetch_error(GitHubPullRequestFetchErrorKind::PermissionDenied),
    );
    let second = h.sync(now2, &default_policy()).await.unwrap();
    assert_eq!(second.refreshed_pages, 0);
    assert_eq!(second.failed_pages, 2);
    let second_sync = second.view.latest_sync.clone().unwrap();
    assert_eq!(second_sync.result, SyncResult::Failed);
    assert_eq!(
        second_sync.error.as_ref().unwrap().code,
        "github-repository-not-found",
        "FAILED error is the first unrefreshed reason"
    );
    assert_eq!(
        coverage(&second_sync, "1001", 1)
            .reason
            .as_ref()
            .unwrap()
            .code,
        "github-repository-not-found"
    );
    assert_eq!(
        coverage(&second_sync, "1002", 1)
            .reason
            .as_ref()
            .unwrap()
            .code,
        "github-permission-denied"
    );
    assert!(second_sync
        .coverage
        .iter()
        .all(|entry| !entry.refreshed && entry.confirmed_at.is_none()));
    let second_calls = h.api.calls_since(calls_before);
    assert_eq!(
        second_calls
            .iter()
            .map(|call| format!("{}/{}", call.owner, call.name))
            .collect::<Vec<_>>(),
        vec!["acme/alpha".to_string(), "acme/beta".to_string()],
        "403 permission only stops that repo; 404 is not retried"
    );

    // Health is not rewritten by non-401 failures; the connection stays CONNECTED.
    assert_eq!(
        source_health(&h, now2).await,
        (SourceHealthStatus::Available, None)
    );
    assert_eq!(
        h.connection_state(now2).await,
        GitHubConnectionState::Connected
    );
    let row = h.record("1001", "31").await;
    assert_eq!(row.title, "Alpha one");
    assert_eq!(row.last_synced_at, now1);
    assert_eq!(row.last_confirmed_at, now1);
    assert_eq!(
        row.last_confirmed_sync_id.as_deref(),
        Some(first_sync.id.as_str())
    );
    assert_eq!(row.missing_at, None);
    let states = h.page_states("1001").await;
    assert_eq!(states[0].etag.as_deref(), Some("etag-a"));
    assert_eq!(states[0].last_confirmed_at, now1);
    assert_eq!(states[0].pull_request_ids, vec!["31".to_string()]);
    let states = h.page_states("1002").await;
    assert_eq!(states[0].etag.as_deref(), Some("etag-b"));
    assert_eq!(states[0].last_confirmed_at, now1);

    // Freshness inside the TTL is still FRESH after a failure; only past TTL is STALE.
    assert_eq!(
        view_at(&h, now1 + GITHUB_TTL_MS).await.pull_requests[0].freshness,
        DataFreshness::Fresh
    );
    assert_eq!(
        view_at(&h, now1 + GITHUB_TTL_MS + 1).await.pull_requests[0].freshness,
        DataFreshness::Stale
    );
    let view = view_at(&h, now2).await;
    assert_eq!(view.pull_requests[0].freshness, DataFreshness::Fresh);
    assert!(!view.pull_requests[0].refreshed_in_latest);

    // Seed UNKNOWN health with no prior success: an all-failed non-401 batch
    // must leave it UNKNOWN (no invented AVAILABLE/ERROR).
    let unknown = Harness::connected().await;
    unknown.add_repo("3001", "acme", "gamma", T0 + 2_000).await;
    SourceRepository::new(unknown.database.pool())
        .record_health(
            GITHUB_SOURCE_ID,
            SourceHealthStatus::Unknown,
            None,
            T0 + 3_000,
            T0 + 3_000,
        )
        .await
        .unwrap();
    unknown.api.queue(
        "acme",
        "gamma",
        fetch_error(GitHubPullRequestFetchErrorKind::NotFound),
    );
    let outcome = unknown.sync(T0 + 10_000, &default_policy()).await.unwrap();
    assert_eq!(outcome.failed_pages, 1);
    assert_eq!(outcome.view.latest_sync.unwrap().result, SyncResult::Failed);
    assert_eq!(
        source_health(&unknown, T0 + 10_000).await,
        (SourceHealthStatus::Unknown, None)
    );
    assert_eq!(
        unknown.connection_state(T0 + 10_000).await,
        GitHubConnectionState::Connected
    );
}

#[tokio::test]
async fn permission_denied_stops_only_that_repository_and_continues_next() {
    let h = Harness::connected().await;
    h.add_repo("1001", "acme", "alpha", T0 + 2_000).await;
    h.add_repo("1002", "acme", "beta", T0 + 2_000).await;
    let now = T0 + 10_000;
    h.api.queue(
        "acme",
        "alpha",
        fetch_error(GitHubPullRequestFetchErrorKind::PermissionDenied),
    );
    h.api.queue(
        "acme",
        "beta",
        ok_page(
            vec![pr("42", 1, "Beta one", GitHubPullRequestState::Open)],
            Some("etag-b"),
            false,
        ),
    );
    let outcome = h.sync(now, &default_policy()).await.unwrap();
    assert_eq!(outcome.refreshed_pages, 1);
    assert_eq!(outcome.failed_pages, 1);
    assert_eq!(h.api.call_count(), 2);
    let sync = outcome.view.latest_sync.unwrap();
    assert_eq!(sync.result, SyncResult::Partial);
    assert!(sync.error.is_none());
    assert_eq!(
        coverage(&sync, "1001", 1).reason.as_ref().unwrap().code,
        "github-permission-denied"
    );
    assert!(coverage(&sync, "1002", 1).refreshed);
    assert_eq!(h.record("1002", "42").await.title, "Beta one");
    assert_eq!(
        source_health(&h, now).await,
        (SourceHealthStatus::Available, None)
    );
    assert_eq!(
        h.connection_state(now).await,
        GitHubConnectionState::Connected
    );
}

// ---------------------------------------------------------------------------
// 6. Rate limit stops the batch, reports a retry hint and recovers later.
// ---------------------------------------------------------------------------

#[tokio::test]
async fn rate_limit_stops_batch_and_reports_retry_hint() {
    let h = Harness::connected().await;
    h.add_repo("1001", "acme", "alpha", T0 + 2_000).await;
    h.add_repo("1002", "acme", "beta", T0 + 2_000).await;
    let now1 = T0 + 10_000;
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![pr("51", 1, "Alpha one", GitHubPullRequestState::Open)],
            Some("etag-a1"),
            true,
        ),
    );
    h.api.queue("acme", "alpha", rate_limited(Some(120)));

    let first = h.sync(now1, &default_policy()).await.unwrap();
    assert_eq!(first.refreshed_pages, 1);
    assert_eq!(first.failed_pages, 2);
    let calls = h.api.calls();
    assert_eq!(
        calls
            .iter()
            .map(|call| (format!("{}/{}", call.owner, call.name), call.page))
            .collect::<Vec<_>>(),
        vec![("acme/alpha".to_string(), 1), ("acme/alpha".to_string(), 2)],
        "rate limit is not retried and the remaining repository is not requested"
    );
    let first_sync = first.view.latest_sync.clone().unwrap();
    assert_eq!(first_sync.result, SyncResult::Partial);
    assert!(first_sync.error.is_none());
    assert_eq!(first_sync.coverage.len(), 3);
    assert!(coverage(&first_sync, "1001", 1).refreshed);
    let limited = coverage(&first_sync, "1001", 2);
    assert!(!limited.refreshed);
    assert_eq!(limited.confirmed_at, None);
    assert_eq!(limited.reason.as_ref().unwrap().code, "github-rate-limited");
    assert_eq!(
        limited.reason.as_ref().unwrap().message,
        "GitHub 请求被限流，请在 120 秒后重试。"
    );
    let remaining = coverage(&first_sync, "1002", 1);
    assert!(!remaining.refreshed);
    assert_eq!(
        remaining.reason.as_ref().unwrap().code,
        "github-rate-limited"
    );
    assert_eq!(
        remaining.reason.as_ref().unwrap().message,
        "GitHub 请求被限流，请在 120 秒后重试。",
        "remaining repository page 1 carries the same hint"
    );
    assert_eq!(remaining.scope_key, "github_prs:1002:page:1");
    assert_eq!(
        h.connection_state(now1).await,
        GitHubConnectionState::Connected
    );
    assert_eq!(
        source_health(&h, now1).await,
        (SourceHealthStatus::Available, None)
    );
    assert_eq!(h.record("1001", "51").await.title, "Alpha one");
    assert!(
        h.page_states("1002").await.is_empty(),
        "remaining repo got no state write"
    );

    let now2 = T0 + 20_000;
    let calls_before = h.api.call_count();
    h.api.queue("acme", "alpha", not_modified(None));
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![pr("52", 2, "Alpha two", GitHubPullRequestState::Open)],
            Some("etag-a2"),
            false,
        ),
    );
    h.api.queue(
        "acme",
        "beta",
        ok_page(
            vec![pr("61", 1, "Beta one", GitHubPullRequestState::Open)],
            Some("etag-b1"),
            false,
        ),
    );
    let second = h.sync(now2, &default_policy()).await.unwrap();
    assert_eq!(second.refreshed_pages, 3);
    assert_eq!(second.failed_pages, 0);
    let second_calls = h.api.calls_since(calls_before);
    assert_eq!(
        second_calls
            .iter()
            .map(|call| (
                format!("{}/{}", call.owner, call.name),
                call.page,
                call.etag.clone()
            ))
            .collect::<Vec<_>>(),
        vec![
            ("acme/alpha".to_string(), 1, Some("etag-a1".to_string())),
            ("acme/alpha".to_string(), 2, None),
            ("acme/beta".to_string(), 1, None)
        ]
    );
    let second_sync = second.view.latest_sync.unwrap();
    assert_eq!(second_sync.result, SyncResult::Succeeded);
    let a1 = h.record("1001", "51").await;
    assert_eq!(
        a1.last_synced_at, now1,
        "304 confirmation keeps the original snapshot time"
    );
    assert_eq!(a1.last_confirmed_at, now2);
    assert_eq!(h.record("1001", "52").await.last_synced_at, now2);
    assert_eq!(h.record("1002", "61").await.last_synced_at, now2);
    let view = view_at(&h, now2).await;
    assert_eq!(view.pull_requests.len(), 3);
    assert!(view.pull_requests.iter().all(|pr| pr.refreshed_in_latest));
}

// ---------------------------------------------------------------------------
// 7. 401 stops the batch and keeps the auth state authoritative.
// ---------------------------------------------------------------------------

#[tokio::test]
async fn unauthorized_stops_batch_keeps_auth_authoritative() {
    let h = Harness::connected().await;
    h.add_repo("1001", "acme", "alpha", T0 + 2_000).await;
    h.add_repo("1002", "acme", "beta", T0 + 2_000).await;
    let now1 = T0 + 10_000;
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![pr("71", 1, "Alpha one", GitHubPullRequestState::Open)],
            Some("etag-a1"),
            false,
        ),
    );
    h.api.queue(
        "acme",
        "beta",
        ok_page(
            vec![pr("81", 1, "Beta one", GitHubPullRequestState::Open)],
            Some("etag-b1"),
            false,
        ),
    );
    h.sync(now1, &default_policy()).await.unwrap();

    // Round 2: alpha page 1 returns a changed title AND advertises a next page;
    // alpha page 2 is 401. Beta must never be requested again.
    let now2 = T0 + 20_000;
    let calls_before = h.api.call_count();
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![pr("71", 1, "Alpha changed", GitHubPullRequestState::Closed)],
            Some("etag-a2"),
            true,
        ),
    );
    h.api.queue(
        "acme",
        "alpha",
        fetch_error(GitHubPullRequestFetchErrorKind::Unauthorized),
    );
    let error = h.sync(now2, &default_policy()).await.unwrap_err();
    assert_eq!(error.code, "github-authorization-revoked");
    assert_eq!(
        error.message,
        "GitHub 授权已失效或已被撤销，请重新连接 GitHub 后再同步。"
    );
    let second_calls = h.api.calls_since(calls_before);
    assert_eq!(
        second_calls
            .iter()
            .map(|call| (format!("{}/{}", call.owner, call.name), call.page))
            .collect::<Vec<_>>(),
        vec![("acme/alpha".to_string(), 1), ("acme/alpha".to_string(), 2)],
        "no request is issued after the 401, including beta"
    );

    assert_eq!(
        h.connection_state(now2).await,
        GitHubConnectionState::ReauthRequired
    );
    assert_eq!(
        source_health(&h, now2).await,
        (
            SourceHealthStatus::PermissionDenied,
            Some("github-authorization-revoked".to_string())
        ),
        "AVAILABLE from the earlier successful page must never overwrite PERMISSION_DENIED"
    );

    // The batch was committed: the earlier successful page is preserved and
    // the failed/remaining coverage is part of the latest PR sync record.
    let view = view_at(&h, now2).await;
    let latest = view
        .latest_sync
        .clone()
        .expect("committed unauthorized batch");
    assert_eq!(
        latest.result,
        SyncResult::Partial,
        "1 refreshed of 3 coverage entries"
    );
    assert!(latest.error.is_none());
    assert_eq!(latest.coverage.len(), 3);
    let page1 = coverage(&latest, "1001", 1);
    assert!(page1.refreshed);
    assert_eq!(page1.confirmed_at, Some(now2));
    for (repo, page) in [("1001", 2u32), ("1002", 1u32)] {
        let entry = coverage(&latest, repo, page);
        assert!(!entry.refreshed);
        assert_eq!(entry.confirmed_at, None);
        assert_eq!(
            entry.reason.as_ref().unwrap().code,
            "github-authorization-revoked"
        );
    }
    let a = h.record("1001", "71").await;
    assert_eq!(a.title, "Alpha changed");
    assert_eq!(a.state, GitHubPullRequestState::Closed);
    assert_eq!(a.last_synced_at, now2);
    assert_eq!(a.last_confirmed_at, now2);
    assert_eq!(
        a.last_confirmed_sync_id.as_deref(),
        Some(latest.id.as_str())
    );
    let b = h.record("1002", "81").await;
    assert_eq!(b.last_synced_at, now1);
    assert_eq!(b.last_confirmed_at, now1);
    assert_eq!(b.title, "Beta one");
    assert!(!view_for(&view, "1002", "81").refreshed_in_latest);
    assert_eq!(h.page_states("1002").await[0].last_confirmed_at, now1);
    assert_eq!(count(&h, "github_pull_requests").await, 2);
}

#[tokio::test]
async fn unauthorized_on_first_request_marks_all_pages_and_returns_revoked() {
    let h = Harness::connected().await;
    h.add_repo("1001", "acme", "alpha", T0 + 2_000).await;
    h.add_repo("1002", "acme", "beta", T0 + 2_000).await;
    let now = T0 + 10_000;
    h.api.queue(
        "acme",
        "alpha",
        fetch_error(GitHubPullRequestFetchErrorKind::Unauthorized),
    );
    let error = h.sync(now, &default_policy()).await.unwrap_err();
    assert_eq!(error.code, "github-authorization-revoked");
    assert_eq!(h.api.call_count(), 1, "only alpha page 1 is requested");
    assert_eq!(
        h.connection_state(now).await,
        GitHubConnectionState::ReauthRequired
    );
    assert_eq!(
        source_health(&h, now).await,
        (
            SourceHealthStatus::PermissionDenied,
            Some("github-authorization-revoked".to_string())
        )
    );
    assert_eq!(count(&h, "github_pull_requests").await, 0);
    let view = view_at(&h, now).await;
    let latest = view.latest_sync.unwrap();
    assert_eq!(latest.result, SyncResult::Failed);
    assert_eq!(
        latest.error.as_ref().unwrap().code,
        "github-authorization-revoked"
    );
    assert_eq!(latest.coverage.len(), 2);
    assert!(latest.coverage.iter().all(|entry| !entry.refreshed
        && entry.reason.as_ref().unwrap().code == "github-authorization-revoked"));
    assert_eq!(latest.coverage[0].scope_key, "github_prs:1001:page:1");
    assert_eq!(latest.coverage[1].scope_key, "github_prs:1002:page:1");
    assert!(h.page_states("1001").await.is_empty());
    assert!(h.page_states("1002").await.is_empty());

    // Once the auth is revoked the repository selection is no longer
    // schedulable, so the next sync reports no active repositories and writes
    // nothing (no API call, no new record).
    let records_before = github_sync_record_count(&h).await;
    let error = h.sync(now + 1_000, &default_policy()).await.unwrap_err();
    assert_eq!(error.code, "github-no-active-repositories");
    assert_eq!(h.api.call_count(), 1);
    assert_eq!(github_sync_record_count(&h).await, records_before);
}

// ---------------------------------------------------------------------------
// 8. Bounded retries for transient errors only.
// ---------------------------------------------------------------------------

#[tokio::test]
async fn bounded_retries_for_transient_errors_only() {
    let h = Harness::connected().await;
    h.add_repo("1001", "acme", "alpha", T0 + 2_000).await;

    // Server twice then failure: exactly max_attempts=2 calls.
    h.api.queue(
        "acme",
        "alpha",
        fetch_error(GitHubPullRequestFetchErrorKind::Server),
    );
    h.api.queue(
        "acme",
        "alpha",
        fetch_error(GitHubPullRequestFetchErrorKind::Server),
    );
    let outcome = h.sync(T0 + 10_000, &default_policy()).await.unwrap();
    assert_eq!(h.api.call_count(), 2);
    assert_eq!(outcome.refreshed_pages, 0);
    assert_eq!(outcome.failed_pages, 1);
    let sync = outcome.view.latest_sync.unwrap();
    assert_eq!(sync.result, SyncResult::Failed);
    assert_eq!(sync.error.as_ref().unwrap().code, "github-server-error");
    assert_eq!(
        coverage(&sync, "1001", 1).reason.as_ref().unwrap().code,
        "github-server-error"
    );

    // Network on the first attempt, success on the second.
    let calls_before = h.api.call_count();
    h.api.queue(
        "acme",
        "alpha",
        fetch_error(GitHubPullRequestFetchErrorKind::Network),
    );
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![pr("91", 1, "First", GitHubPullRequestState::Open)],
            Some("etag-1"),
            false,
        ),
    );
    let outcome = h.sync(T0 + 20_000, &default_policy()).await.unwrap();
    assert_eq!(h.api.call_count() - calls_before, 2);
    assert_eq!(outcome.refreshed_pages, 1);
    assert_eq!(outcome.failed_pages, 0);
    assert_eq!(count(&h, "github_pull_requests").await, 1);
    assert_eq!(h.record("1001", "91").await.title, "First");

    // Server on the first attempt, success on the second: the snapshot is saved once.
    let calls_before = h.api.call_count();
    h.api.queue(
        "acme",
        "alpha",
        fetch_error(GitHubPullRequestFetchErrorKind::Server),
    );
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![pr("91", 1, "Second", GitHubPullRequestState::Open)],
            Some("etag-2"),
            false,
        ),
    );
    let outcome = h.sync(T0 + 30_000, &default_policy()).await.unwrap();
    assert_eq!(h.api.call_count() - calls_before, 2);
    assert_eq!(outcome.refreshed_pages, 1);
    assert_eq!(h.record("1001", "91").await.title, "Second");
    assert_eq!(count(&h, "github_pull_requests").await, 1);
    // The retry saved the snapshot once, and that existing PR's title change is
    // now one evidence-backed "detected" update (no strict source time).
    let events = activities(&h).await;
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].event_type, "GITHUB_PR_UPDATED");
    assert_eq!(events[0].occurred_at, None);
    assert_eq!(events[0].time_source, None);
    assert_eq!(events[0].collected_at, T0 + 30_000);
    assert_eq!(events[0].title, "PR acme/alpha #1 已更新：Second");
    let payload: serde_json::Value =
        serde_json::from_str(events[0].payload_json.as_deref().unwrap()).unwrap();
    assert_eq!(payload["changed"], serde_json::json!(["title"]));

    // max_attempts=0 still performs exactly one attempt.
    let calls_before = h.api.call_count();
    h.api.queue(
        "acme",
        "alpha",
        fetch_error(GitHubPullRequestFetchErrorKind::Server),
    );
    let outcome = h.sync(T0 + 40_000, &policy_with(0, 50)).await.unwrap();
    assert_eq!(h.api.call_count() - calls_before, 1);
    assert_eq!(outcome.failed_pages, 1);
    assert_eq!(
        outcome
            .view
            .latest_sync
            .unwrap()
            .error
            .as_ref()
            .unwrap()
            .code,
        "github-server-error"
    );

    // Non-transient kinds are never retried (one call each).
    for (kind, expected_code) in [
        (
            GitHubPullRequestFetchErrorKind::RateLimited,
            "github-rate-limited",
        ),
        (
            GitHubPullRequestFetchErrorKind::PermissionDenied,
            "github-permission-denied",
        ),
        (
            GitHubPullRequestFetchErrorKind::NotFound,
            "github-repository-not-found",
        ),
        (
            GitHubPullRequestFetchErrorKind::Protocol,
            "github-protocol-error",
        ),
    ] {
        let fresh = Harness::connected().await;
        fresh.add_repo("1001", "acme", "alpha", T0 + 2_000).await;
        fresh.api.queue("acme", "alpha", fetch_error(kind));
        let outcome = fresh.sync(T0 + 10_000, &default_policy()).await.unwrap();
        assert_eq!(fresh.api.call_count(), 1, "{kind:?} must not be retried");
        assert_eq!(outcome.failed_pages, 1);
        let sync = outcome.view.latest_sync.unwrap();
        assert_eq!(sync.error.as_ref().unwrap().code, expected_code);
    }
    let fresh = Harness::connected().await;
    fresh.add_repo("1001", "acme", "alpha", T0 + 2_000).await;
    fresh.api.queue(
        "acme",
        "alpha",
        fetch_error(GitHubPullRequestFetchErrorKind::Unauthorized),
    );
    let error = fresh
        .sync(T0 + 10_000, &default_policy())
        .await
        .unwrap_err();
    assert_eq!(error.code, "github-authorization-revoked");
    assert_eq!(fresh.api.call_count(), 1, "401 must not be retried");
}

// ---------------------------------------------------------------------------
// 9. Pagination limit: extra failed coverage, never a false complete.
// ---------------------------------------------------------------------------

#[tokio::test]
async fn pagination_limit_marks_uncovered_without_false_complete() {
    let h = Harness::connected().await;
    h.add_repo("1001", "acme", "alpha", T0 + 2_000).await;
    let now1 = T0 + 10_000;
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![
                pr("101", 1, "A", GitHubPullRequestState::Open),
                pr("102", 2, "B", GitHubPullRequestState::Open),
            ],
            Some("etag-p1"),
            true,
        ),
    );
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![pr("103", 3, "C", GitHubPullRequestState::Open)],
            Some("etag-p2"),
            false,
        ),
    );
    let first = h.sync(now1, &default_policy()).await.unwrap();
    assert_eq!(first.refreshed_pages, 2);
    let first_sync = first.view.latest_sync.clone().unwrap();

    // max_pages=1 while page 1 still reports has_next: page 2 is uncovered.
    let now2 = T0 + 20_000;
    let calls_before = h.api.call_count();
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![pr("101", 1, "A", GitHubPullRequestState::Open)],
            Some("etag-p1b"),
            true,
        ),
    );
    let second = h.sync(now2, &policy_with(2, 1)).await.unwrap();
    assert_eq!(
        h.api.call_count() - calls_before,
        1,
        "the page limit stops requests"
    );
    assert_eq!(second.refreshed_pages, 1);
    assert_eq!(second.failed_pages, 1);
    let second_sync = second.view.latest_sync.clone().unwrap();
    assert_eq!(second_sync.result, SyncResult::Partial);
    assert!(second_sync.error.is_none());
    assert_eq!(second_sync.coverage.len(), 2);
    assert!(coverage(&second_sync, "1001", 1).refreshed);
    let limit = coverage(&second_sync, "1001", 2);
    assert!(!limit.refreshed);
    assert_eq!(limit.confirmed_at, None);
    assert_eq!(
        limit.reason.as_ref().unwrap().code,
        "github-pr-pagination-limit"
    );
    assert_eq!(
        limit.reason.as_ref().unwrap().message,
        "已达到单次同步的分页上限（最多 1 页），仍有后续 Pull Request 未覆盖。"
    );
    assert_eq!(limit.scope_label, "GitHub PR · acme/alpha · 第 2 页");

    // Incomplete -> B (not listed on page 1 anymore) is NOT marked missing and
    // the old page 2 cursor is NOT pruned or moved.
    let b = h.record("1001", "102").await;
    assert_eq!(b.missing_at, None);
    assert_eq!(b.last_synced_at, now1);
    assert_eq!(b.last_confirmed_at, now1);
    assert_eq!(
        b.last_confirmed_sync_id.as_deref(),
        Some(first_sync.id.as_str())
    );
    let c = h.record("1001", "103").await;
    assert_eq!(c.missing_at, None);
    assert_eq!(c.last_synced_at, now1);
    let states = h.page_states("1001").await;
    assert_eq!(states.len(), 2);
    assert_eq!(states[0].etag.as_deref(), Some("etag-p1b"));
    assert_eq!(states[0].pull_request_ids, vec!["101".to_string()]);
    assert!(states[0].has_next);
    assert_eq!(states[0].last_confirmed_at, now1 + 10_000);
    assert_eq!(states[1].etag.as_deref(), Some("etag-p2"));
    assert_eq!(states[1].pull_request_ids, vec!["103".to_string()]);
    assert_eq!(states[1].last_confirmed_at, now1);
    assert_eq!(
        view_at(&h, now2)
            .await
            .pull_requests
            .iter()
            .map(|pr| pr.missing_at)
            .collect::<Vec<_>>(),
        vec![None, None, None]
    );
    // Freshness still follows each PR's own last_confirmed_at (still inside TTL
    // here; past TTL becomes STALE) and is not changed by the page limit itself.
    assert!(view_at(&h, now2)
        .await
        .pull_requests
        .iter()
        .all(|pr| pr.freshness == DataFreshness::Fresh));
    assert_eq!(
        view_at(&h, now1 + GITHUB_TTL_MS + 1).await.pull_requests[1].freshness,
        DataFreshness::Stale
    );

    // The 304 path reaches the same limit when the stored page has has_next=true
    // and page == max_pages: page 1 confirms, page 2 is reported uncovered.
    let now3 = T0 + 30_000;
    let calls_before = h.api.call_count();
    h.api.queue("acme", "alpha", not_modified(None));
    let third = h.sync(now3, &policy_with(2, 1)).await.unwrap();
    assert_eq!(h.api.call_count() - calls_before, 1);
    assert_eq!(third.refreshed_pages, 1);
    assert_eq!(third.failed_pages, 1);
    let third_sync = third.view.latest_sync.unwrap();
    assert_eq!(third_sync.result, SyncResult::Partial);
    assert_eq!(
        coverage(&third_sync, "1001", 2)
            .reason
            .as_ref()
            .unwrap()
            .code,
        "github-pr-pagination-limit"
    );
    assert!(coverage(&third_sync, "1001", 1).refreshed);
    let a = h.record("1001", "101").await;
    assert_eq!(a.last_synced_at, now2, "304 keeps the 200 snapshot time");
    assert_eq!(a.last_confirmed_at, now3);
    assert_eq!(h.record("1001", "102").await.missing_at, None);
    assert_eq!(h.page_states("1001").await[1].last_confirmed_at, now1);
}

// ---------------------------------------------------------------------------
// 10. Missing rows are retained, marked on complete success only, and return.
// ---------------------------------------------------------------------------

#[tokio::test]
async fn missing_rows_are_retained_marked_and_can_return() {
    let h = Harness::connected().await;
    h.add_repo("1001", "acme", "alpha", T0 + 2_000).await;
    let now1 = T0 + 10_000;
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![
                pr("111", 1, "A", GitHubPullRequestState::Open),
                pr("112", 2, "B one", GitHubPullRequestState::Open),
            ],
            Some("etag-p1"),
            true,
        ),
    );
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![pr("113", 3, "C", GitHubPullRequestState::Open)],
            Some("etag-p2"),
            false,
        ),
    );
    let first = h.sync(now1, &default_policy()).await.unwrap();
    let first_sync = first.view.latest_sync.clone().unwrap();
    assert_eq!(h.page_states("1001").await.len(), 2);

    // Round 2 (complete, one page): only A remains -> B and C are marked missing
    // and the old page 2 cursor is pruned. Rows are kept.
    let now2 = T0 + 20_000;
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![pr("111", 1, "A", GitHubPullRequestState::Open)],
            Some("etag-p1b"),
            false,
        ),
    );
    let second = h.sync(now2, &default_policy()).await.unwrap();
    let second_sync = second.view.latest_sync.clone().unwrap();
    assert_eq!(second_sync.result, SyncResult::Succeeded);
    assert_eq!(second.refreshed_pages, 1);
    let b = h.record("1001", "112").await;
    assert_eq!(b.missing_at, Some(now2));
    assert_eq!(b.title, "B one");
    assert_eq!(b.last_synced_at, now1);
    assert_eq!(b.last_confirmed_at, now1);
    assert_eq!(
        b.last_confirmed_sync_id.as_deref(),
        Some(first_sync.id.as_str())
    );
    assert_ne!(
        b.last_confirmed_sync_id.as_deref(),
        Some(second_sync.id.as_str())
    );
    let c = h.record("1001", "113").await;
    assert_eq!(c.missing_at, Some(now2));
    assert_eq!(c.last_confirmed_at, now1);
    assert_eq!(
        h.page_states("1001").await.len(),
        1,
        "page > last_page is pruned"
    );
    let view = view_at(&h, now2).await;
    assert_eq!(view.pull_requests.len(), 3, "missing rows stay visible");
    assert_eq!(view_for(&view, "1001", "112").missing_at, Some(now2));
    assert!(!view_for(&view, "1001", "112").refreshed_in_latest);
    assert_eq!(view_for(&view, "1001", "111").missing_at, None);
    assert!(view_for(&view, "1001", "111").refreshed_in_latest);
    let got_missing = get_github_pull_request(&h.database, "1001", "112", now2)
        .await
        .unwrap();
    assert_eq!(got_missing.missing_at, Some(now2));
    assert_eq!(got_missing.title, "B one");

    // Simulate a previously missing PR that is still a stored member; a 304
    // confirmation must NOT clear its missing_at.
    sqlx::query("UPDATE github_pull_requests SET missing_at = ? WHERE repository_id = '1001' AND pull_request_id = '111'")
        .bind(now2 - 500)
        .execute(h.database.pool())
        .await
        .unwrap();
    let now3 = T0 + 30_000;
    h.api.queue("acme", "alpha", not_modified(None));
    let third = h.sync(now3, &default_policy()).await.unwrap();
    assert_eq!(third.refreshed_pages, 1);
    let a = h.record("1001", "111").await;
    assert_eq!(
        a.missing_at,
        Some(now2 - 500),
        "304 never clears missing_at"
    );
    assert_eq!(a.last_confirmed_at, now3);
    assert_eq!(a.last_synced_at, now2);
    assert_eq!(h.record("1001", "112").await.missing_at, Some(now2));
    assert_eq!(h.record("1001", "113").await.missing_at, Some(now2));

    // Round 4 (partial failure): page 1 (200) now lists A again, page 2 fails
    // with Server. The 200 clears A's missing marker, but B/C stay missing and
    // no cursor cleanup happens because the enumeration is incomplete.
    let now4 = T0 + 40_000;
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![pr("111", 1, "A four", GitHubPullRequestState::Open)],
            Some("etag-p1c"),
            true,
        ),
    );
    h.api.queue(
        "acme",
        "alpha",
        fetch_error(GitHubPullRequestFetchErrorKind::Server),
    );
    let fourth = h.sync(now4, &policy_with(1, 50)).await.unwrap();
    assert_eq!(fourth.refreshed_pages, 1);
    assert_eq!(fourth.failed_pages, 1);
    assert_eq!(fourth.view.latest_sync.unwrap().result, SyncResult::Partial);
    let a = h.record("1001", "111").await;
    assert_eq!(a.missing_at, None, "a 200 snapshot clears missing_at");
    assert_eq!(a.title, "A four");
    assert_eq!(a.last_synced_at, now4);
    assert_eq!(h.record("1001", "112").await.missing_at, Some(now2));
    assert_eq!(h.record("1001", "113").await.missing_at, Some(now2));

    // Round 5: page 1 304 (has_next true, etag-p1c), page 2 200 lists B again.
    // B reappears without a new row: missing cleared, snapshot updated, and C
    // (still absent) remains missing with its old timestamp.
    let now5 = T0 + 50_000;
    h.api.queue("acme", "alpha", not_modified(None));
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![pr("112", 2, "B two", GitHubPullRequestState::Merged)],
            Some("etag-p2b"),
            false,
        ),
    );
    let fifth = h.sync(now5, &default_policy()).await.unwrap();
    assert_eq!(fifth.refreshed_pages, 2);
    assert_eq!(fifth.failed_pages, 0);
    assert_eq!(
        fifth.view.latest_sync.unwrap().result,
        SyncResult::Succeeded
    );
    let b = h.record("1001", "112").await;
    assert_eq!(b.missing_at, None);
    assert_eq!(b.title, "B two");
    assert_eq!(b.state, GitHubPullRequestState::Merged);
    assert_eq!(b.first_seen_at, now1, "returning PR keeps first_seen_at");
    assert_eq!(b.last_synced_at, now5);
    assert_eq!(b.last_confirmed_at, now5);
    let a = h.record("1001", "111").await;
    assert_eq!(a.last_synced_at, now4);
    assert_eq!(a.last_confirmed_at, now5);
    assert_eq!(a.missing_at, None);
    let c = h.record("1001", "113").await;
    assert_eq!(
        c.missing_at,
        Some(now2),
        "still absent C keeps its earlier missing_at"
    );
    assert_eq!(count(&h, "github_pull_requests").await, 3);
    let states = h.page_states("1001").await;
    assert_eq!(states.len(), 2);
    assert_eq!(states[1].etag.as_deref(), Some("etag-p2b"));
    assert_eq!(states[1].pull_request_ids, vec!["112".to_string()]);
    assert_eq!(
        states[0].etag.as_deref(),
        Some("etag-p1c"),
        "304 without ETag keeps stored ETag"
    );
}

// ---------------------------------------------------------------------------
// 11. Same number in two repositories is not collapsed; rename shows new name.
// ---------------------------------------------------------------------------

#[tokio::test]
async fn same_pr_number_in_two_repositories_is_not_collapsed_and_pr_not_issue() {
    let h = Harness::connected().await;
    h.add_repo("1001", "acme", "alpha", T0 + 2_000).await;
    h.add_repo("1002", "acme", "beta", T0 + 2_000).await;
    let now = T0 + 10_000;
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![pr("500", 7, "Alpha seven", GitHubPullRequestState::Open)],
            Some("ea"),
            false,
        ),
    );
    h.api.queue(
        "acme",
        "beta",
        ok_page(
            vec![pr("700", 7, "Beta seven", GitHubPullRequestState::Open)],
            Some("eb"),
            false,
        ),
    );
    let outcome = h.sync(now, &default_policy()).await.unwrap();
    assert_eq!(outcome.refreshed_pages, 2);
    assert_eq!(count(&h, "github_pull_requests").await, 2);
    assert_eq!(
        h.api.call_count(),
        2,
        "only the pulls list endpoint is used"
    );

    // Composite identity: the same number=7 exists twice; ids are per repo.
    let alpha = h.record("1001", "500").await;
    let beta = h.record("1002", "700").await;
    assert_eq!(alpha.number, 7);
    assert_eq!(beta.number, 7);
    assert_eq!(alpha.title, "Alpha seven");
    assert_eq!(beta.title, "Beta seven");
    assert_eq!(h.record("1001", "500").await.repository_id, "1001");
    // A pull_request_id from one repo must not resolve in the other.
    assert!(GitHubPullRequestStore::new(h.database.pool())
        .get("1001", "700")
        .await
        .unwrap()
        .is_none());
    assert!(GitHubPullRequestStore::new(h.database.pool())
        .get("1002", "500")
        .await
        .unwrap()
        .is_none());

    let got = get_github_pull_request(&h.database, "1002", "700", now)
        .await
        .unwrap();
    assert_eq!(got.title, "Beta seven");
    assert_eq!(got.repository_full_name, "acme/beta");
    let error = get_github_pull_request(&h.database, "1001", "700", now)
        .await
        .unwrap_err();
    assert_eq!(error.code, "github-pull-request-not-found");
    assert_eq!(error.message, "找不到这个已同步的 GitHub Pull Request。");
    let error = get_github_pull_request(&h.database, "9999", "700", now)
        .await
        .unwrap_err();
    assert_eq!(error.code, "github-pull-request-not-found");

    // A rename/transfer reflected in github_repos is what the list shows.
    sqlx::query("UPDATE github_repos SET full_name = ? WHERE repository_id = '1001'")
        .bind("new-org/renamed-alpha")
        .execute(h.database.pool())
        .await
        .unwrap();
    let view = view_at(&h, now).await;
    assert_eq!(
        view_for(&view, "1001", "500").repository_full_name,
        "new-org/renamed-alpha"
    );
    assert_eq!(
        view_for(&view, "1002", "700").repository_full_name,
        "acme/beta"
    );
    let got = get_github_pull_request(&h.database, "1001", "500", now)
        .await
        .unwrap();
    assert_eq!(got.repository_full_name, "new-org/renamed-alpha");

    // This rename-only scenario changes no visible PR state or title, so it
    // must not create an ActivityEvent; PRs also stay separate from Issues.
    assert_eq!(count(&h, "activity_events").await, 0);
    assert_eq!(count(&h, "github_issues").await, 0);
    assert_eq!(count(&h, "github_issue_pages").await, 0);
}

// ---------------------------------------------------------------------------
// 12. One transaction: failures at any point roll everything back.
// ---------------------------------------------------------------------------

#[tokio::test]
async fn batch_transaction_rolls_back_everything_on_coverage_failure() {
    let h = Harness::connected().await;
    h.add_repo("1001", "acme", "alpha", T0 + 2_000).await;
    let now1 = T0 + 10_000;
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![
                pr("121", 1, "A one", GitHubPullRequestState::Open),
                pr("122", 2, "B one", GitHubPullRequestState::Open),
            ],
            Some("etag-1"),
            true,
        ),
    );
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![pr("123", 3, "C one", GitHubPullRequestState::Open)],
            Some("etag-2"),
            false,
        ),
    );
    let first = h.sync(now1, &default_policy()).await.unwrap();
    let first_sync = first.view.latest_sync.clone().unwrap();
    assert_eq!(first_sync.result, SyncResult::Succeeded);
    let records_before = github_sync_record_count(&h).await;
    let coverage_before = github_coverage_count(&h).await;
    let pr_count_before = count(&h, "github_pull_requests").await;

    // Make the second coverage insert of any PR-scope batch abort. Because
    // `insert_sync_in` runs before any snapshot/cursor/health write, this
    // trigger fires before repository writes are attempted: this test proves
    // the SyncRecord/coverage rows themselves roll back. The two following
    // tests abort later (after page/confirmation writes) to prove the snapshot,
    // page-state, confirmation, missing and health rollback.
    sqlx::query(
        "CREATE TRIGGER fail_second_pr_coverage \
         BEFORE INSERT ON source_sync_coverage \
         WHEN NEW.position = 1 AND NEW.scope_key LIKE 'github_prs:%' \
         BEGIN SELECT RAISE(ABORT, 'injected coverage failure'); END",
    )
    .execute(h.database.pool())
    .await
    .unwrap();

    // Round 2 is a 200 page plus a 304 confirmation; the trigger aborts on the
    // second coverage row, so this round never reaches those repository writes.
    let now2 = T0 + 20_000;
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![pr("121", 1, "A changed", GitHubPullRequestState::Closed)],
            Some("etag-1-bad"),
            true,
        ),
    );
    h.api.queue("acme", "alpha", not_modified(None));
    let error = h.sync(now2, &default_policy()).await.unwrap_err();
    assert_eq!(error.code, "database-error");
    assert!(
        !error.message.contains("injected coverage failure") && !error.message.contains(ACCESS)
    );

    // Snapshots, page cursors/ETags/confirmations, sync record/coverage and
    // health are all exactly as before the failed transaction.
    let a = h.record("1001", "121").await;
    assert_eq!(a.title, "A one");
    assert_eq!(a.state, GitHubPullRequestState::Open);
    assert_eq!(a.last_synced_at, now1);
    assert_eq!(a.last_confirmed_at, now1);
    assert_eq!(
        a.last_confirmed_sync_id.as_deref(),
        Some(first_sync.id.as_str())
    );
    let b = h.record("1001", "122").await;
    assert_eq!(b.last_synced_at, now1);
    assert_eq!(b.last_confirmed_at, now1);
    assert_eq!(b.missing_at, None);
    let c = h.record("1001", "123").await;
    assert_eq!(c.last_synced_at, now1);
    assert_eq!(c.last_confirmed_at, now1);
    let states = h.page_states("1001").await;
    assert_eq!(states.len(), 2);
    assert_eq!(states[0].etag.as_deref(), Some("etag-1"));
    assert_eq!(
        states[0].pull_request_ids,
        vec!["121".to_string(), "122".to_string()]
    );
    assert_eq!(states[0].last_confirmed_at, now1);
    assert_eq!(states[1].etag.as_deref(), Some("etag-2"));
    assert_eq!(states[1].last_confirmed_at, now1);
    assert_eq!(github_sync_record_count(&h).await, records_before);
    assert_eq!(github_coverage_count(&h).await, coverage_before);
    assert_eq!(count(&h, "github_pull_requests").await, pr_count_before);
    assert_eq!(
        source_health(&h, now2).await,
        (SourceHealthStatus::Available, None)
    );
    let view = view_at(&h, now2).await;
    assert_eq!(view.latest_sync.as_ref().unwrap().id, first_sync.id);

    // Removing the trigger lets the same batch succeed, proving no partial writes.
    sqlx::query("DROP TRIGGER fail_second_pr_coverage")
        .execute(h.database.pool())
        .await
        .unwrap();
    let now3 = T0 + 30_000;
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![pr("121", 1, "A changed", GitHubPullRequestState::Closed)],
            Some("etag-1-new"),
            true,
        ),
    );
    h.api.queue("acme", "alpha", not_modified(None));
    let third = h.sync(now3, &default_policy()).await.unwrap();
    assert_eq!(third.refreshed_pages, 2);
    assert_eq!(third.failed_pages, 0);
    assert_eq!(
        third.view.latest_sync.as_ref().unwrap().result,
        SyncResult::Succeeded
    );
    assert_eq!(github_sync_record_count(&h).await, records_before + 1);
    let a = h.record("1001", "121").await;
    assert_eq!(a.title, "A changed");
    assert_eq!(a.state, GitHubPullRequestState::Closed);
    assert_eq!(a.last_synced_at, now3);
    assert_eq!(a.last_confirmed_at, now3);
    let c = h.record("1001", "123").await;
    assert_eq!(c.last_confirmed_at, now3);
    assert_eq!(c.last_synced_at, now1, "304 never moves last_synced_at");
    let b = h.record("1001", "122").await;
    assert_eq!(
        b.missing_at,
        Some(now3),
        "complete round now marks omitted B missing"
    );
    let states = h.page_states("1001").await;
    assert_eq!(states[0].etag.as_deref(), Some("etag-1-new"));
    assert_eq!(states[0].pull_request_ids, vec!["121".to_string()]);
    assert_eq!(states[0].last_confirmed_at, now3);
    assert_eq!(states[1].last_confirmed_at, now3);
    assert_eq!(count(&h, "github_pull_requests").await, pr_count_before);
}

#[tokio::test]
async fn second_page_failure_rolls_back_earlier_snapshot_and_page_state() {
    let h = Harness::connected().await;
    h.add_repo("1001", "acme", "alpha", T0 + 2_000).await;
    h.add_repo("1002", "acme", "beta", T0 + 2_000).await;
    let now1 = T0 + 10_000;
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![
                pr("211", 1, "A one", GitHubPullRequestState::Open),
                pr("212", 2, "B one", GitHubPullRequestState::Open),
            ],
            Some("a1-old"),
            true,
        ),
    );
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![pr("213", 3, "C one", GitHubPullRequestState::Open)],
            Some("a2-old"),
            false,
        ),
    );
    h.api.queue(
        "acme",
        "beta",
        ok_page(
            vec![pr("221", 1, "D one", GitHubPullRequestState::Open)],
            Some("b1-old"),
            false,
        ),
    );
    let first = h.sync(now1, &default_policy()).await.unwrap();
    assert_eq!(first.refreshed_pages, 3);
    let first_sync = first.view.latest_sync.clone().unwrap();
    let records_before = github_sync_record_count(&h).await;
    let coverage_before = github_coverage_count(&h).await;

    // Seed a non-AVAILABLE health so a committed AVAILABLE update would be visible.
    SourceRepository::new(h.database.pool())
        .record_health(
            GITHUB_SOURCE_ID,
            SourceHealthStatus::Unknown,
            None,
            now1 + 1,
            now1 + 1,
        )
        .await
        .unwrap();
    assert_eq!(
        source_health(&h, now1 + 1).await,
        (SourceHealthStatus::Unknown, None)
    );

    // Abort on the second page's page-state upsert. By then the batch has
    // already inserted the sync/coverage rows, upserted page 1's changed PR
    // snapshot and page 1's new ETag/membership/last_confirmed, and upserted
    // page 2's changed PR item — all of those must be rolled back.
    sqlx::query(
        "CREATE TRIGGER fail_second_page_state \
         BEFORE UPDATE ON github_pull_request_pages \
         WHEN NEW.repository_id = '1001' AND NEW.page = 2 \
         BEGIN SELECT RAISE(ABORT, 'injected second page failure'); END",
    )
    .execute(h.database.pool())
    .await
    .unwrap();

    let now2 = T0 + 20_000;
    let calls_before = h.api.call_count();
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![pr("211", 1, "A changed", GitHubPullRequestState::Closed)],
            Some("a1-new"),
            true,
        ),
    );
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![pr("213", 3, "C changed", GitHubPullRequestState::Open)],
            Some("a2-new"),
            false,
        ),
    );
    h.api.queue(
        "acme",
        "beta",
        ok_page(
            vec![pr("221", 1, "D changed", GitHubPullRequestState::Open)],
            Some("b1-new"),
            false,
        ),
    );
    let error = h.sync(now2, &default_policy()).await.unwrap_err();
    assert_eq!(error.code, "database-error");
    assert!(!error.message.contains("injected second page") && !error.message.contains(ACCESS));
    assert_eq!(
        h.api.call_count() - calls_before,
        3,
        "all fetches precede the single transaction"
    );

    // Page 1 was already written inside the failed transaction: its snapshot
    // change must be rolled back.
    let a = h.record("1001", "211").await;
    assert_eq!(a.title, "A one");
    assert_eq!(a.state, GitHubPullRequestState::Open);
    assert_eq!(a.last_synced_at, now1);
    assert_eq!(a.last_confirmed_at, now1);
    assert_eq!(
        a.last_confirmed_sync_id.as_deref(),
        Some(first_sync.id.as_str())
    );

    // Page 2's item upsert and the not-yet-applied other repo's plan are rolled
    // back too (all three API fetches happened before the transaction).
    let c = h.record("1001", "213").await;
    assert_eq!(c.title, "C one");
    assert_eq!(c.last_synced_at, now1);
    assert_eq!(c.last_confirmed_at, now1);
    let d = h.record("1002", "221").await;
    assert_eq!(d.title, "D one");
    assert_eq!(d.last_synced_at, now1);
    assert_eq!(d.last_confirmed_at, now1);

    // Without the trigger this complete round would have marked B missing at now2.
    let b = h.record("1001", "212").await;
    assert_eq!(b.missing_at, None);
    assert_eq!(b.last_confirmed_at, now1);

    // Page 1's already-written page state is rolled back too.
    let states = h.page_states("1001").await;
    assert_eq!(states.len(), 2);
    assert_eq!(states[0].etag.as_deref(), Some("a1-old"));
    assert_eq!(
        states[0].pull_request_ids,
        vec!["211".to_string(), "212".to_string()]
    );
    assert_eq!(states[0].last_confirmed_at, now1);
    assert!(states[0].has_next);
    assert_eq!(states[1].etag.as_deref(), Some("a2-old"));
    assert_eq!(states[1].pull_request_ids, vec!["213".to_string()]);
    assert_eq!(states[1].last_confirmed_at, now1);
    assert!(!states[1].has_next);
    let beta_states = h.page_states("1002").await;
    assert_eq!(beta_states[0].etag.as_deref(), Some("b1-old"));
    assert_eq!(beta_states[0].last_confirmed_at, now1);

    assert_eq!(github_sync_record_count(&h).await, records_before);
    assert_eq!(github_coverage_count(&h).await, coverage_before);
    assert_eq!(count(&h, "github_pull_requests").await, 4);
    assert_eq!(
        view_at(&h, now2).await.latest_sync.as_ref().unwrap().id,
        first_sync.id
    );
    assert_eq!(
        source_health(&h, now2).await,
        (SourceHealthStatus::Unknown, None),
        "this trigger aborts before the health update; health is unchanged here (the 304-confirmation rollback test proves the AVAILABLE update rolls back)"
    );

    // Removing the trigger lets the same batch succeed and then change every
    // value asserted above.
    sqlx::query("DROP TRIGGER fail_second_page_state")
        .execute(h.database.pool())
        .await
        .unwrap();
    let now3 = T0 + 30_000;
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![pr("211", 1, "A changed", GitHubPullRequestState::Closed)],
            Some("a1-new"),
            true,
        ),
    );
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![pr("213", 3, "C changed", GitHubPullRequestState::Open)],
            Some("a2-new"),
            false,
        ),
    );
    h.api.queue(
        "acme",
        "beta",
        ok_page(
            vec![pr("221", 1, "D changed", GitHubPullRequestState::Open)],
            Some("b1-new"),
            false,
        ),
    );
    let third = h.sync(now3, &default_policy()).await.unwrap();
    assert_eq!(third.refreshed_pages, 3);
    assert_eq!(third.failed_pages, 0);
    assert_eq!(
        third.view.latest_sync.as_ref().unwrap().result,
        SyncResult::Succeeded
    );
    assert_eq!(github_sync_record_count(&h).await, records_before + 1);
    let a = h.record("1001", "211").await;
    assert_eq!(a.title, "A changed");
    assert_eq!(a.state, GitHubPullRequestState::Closed);
    assert_eq!(a.last_synced_at, now3);
    assert_eq!(a.last_confirmed_at, now3);
    assert_eq!(h.record("1001", "213").await.title, "C changed");
    assert_eq!(h.record("1002", "221").await.title, "D changed");
    let b = h.record("1001", "212").await;
    assert_eq!(b.missing_at, Some(now3));
    assert_eq!(b.last_confirmed_at, now1);
    let states = h.page_states("1001").await;
    assert_eq!(states[0].etag.as_deref(), Some("a1-new"));
    assert_eq!(states[0].pull_request_ids, vec!["211".to_string()]);
    assert_eq!(states[0].last_confirmed_at, now3);
    assert_eq!(states[1].etag.as_deref(), Some("a2-new"));
    assert_eq!(states[1].last_confirmed_at, now3);
    assert_eq!(
        h.page_states("1002").await[0].etag.as_deref(),
        Some("b1-new")
    );
    assert_eq!(
        source_health(&h, now3).await,
        (SourceHealthStatus::Available, None)
    );
}

#[tokio::test]
async fn health_update_failure_rolls_back_304_confirmations_and_page_cursor_updates() {
    let h = Harness::connected().await;
    h.add_repo("1001", "acme", "alpha", T0 + 2_000).await;
    let now1 = T0 + 10_000;
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![
                pr("231", 1, "A one", GitHubPullRequestState::Open),
                pr("232", 2, "B one", GitHubPullRequestState::Open),
            ],
            Some("p1-old"),
            true,
        ),
    );
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![pr("233", 3, "C one", GitHubPullRequestState::Open)],
            Some("p2-old"),
            false,
        ),
    );
    let first = h.sync(now1, &default_policy()).await.unwrap();
    let first_sync = first.view.latest_sync.clone().unwrap();
    let records_before = github_sync_record_count(&h).await;
    let coverage_before = github_coverage_count(&h).await;

    SourceRepository::new(h.database.pool())
        .record_health(
            GITHUB_SOURCE_ID,
            SourceHealthStatus::Unknown,
            None,
            now1 + 1,
            now1 + 1,
        )
        .await
        .unwrap();

    // Abort the final AVAILABLE health UPDATE, after all 304 confirmations have
    // already advanced page ETags, page last_confirmed_at and member rows.
    sqlx::query(
        "CREATE TRIGGER fail_health_available \
         BEFORE UPDATE OF health ON sources \
         WHEN NEW.id = 'github' AND NEW.health = 'AVAILABLE' \
         BEGIN SELECT RAISE(ABORT, 'injected health failure'); END",
    )
    .execute(h.database.pool())
    .await
    .unwrap();

    let now2 = T0 + 20_000;
    h.api.queue("acme", "alpha", not_modified(Some("p1-new")));
    h.api.queue("acme", "alpha", not_modified(None));
    let error = h.sync(now2, &default_policy()).await.unwrap_err();
    assert_eq!(error.code, "database-error");
    assert!(!error.message.contains("injected health") && !error.message.contains(ACCESS));

    // 304 confirmations / ETag refreshes from the failed transaction are gone.
    let states = h.page_states("1001").await;
    assert_eq!(states.len(), 2);
    assert_eq!(states[0].etag.as_deref(), Some("p1-old"));
    assert_eq!(
        states[0].pull_request_ids,
        vec!["231".to_string(), "232".to_string()]
    );
    assert!(states[0].has_next);
    assert_eq!(states[0].last_confirmed_at, now1);
    assert_eq!(states[1].etag.as_deref(), Some("p2-old"));
    assert_eq!(states[1].pull_request_ids, vec!["233".to_string()]);
    assert_eq!(states[1].last_confirmed_at, now1);
    for id in ["231", "232", "233"] {
        let row = h.record("1001", id).await;
        assert_eq!(row.last_synced_at, now1);
        assert_eq!(
            row.last_confirmed_at, now1,
            "304 confirmation was rolled back"
        );
        assert_eq!(
            row.last_confirmed_sync_id.as_deref(),
            Some(first_sync.id.as_str())
        );
        assert_eq!(row.missing_at, None);
    }
    assert_eq!(github_sync_record_count(&h).await, records_before);
    assert_eq!(github_coverage_count(&h).await, coverage_before);
    assert_eq!(
        view_at(&h, now2).await.latest_sync.as_ref().unwrap().id,
        first_sync.id
    );
    assert_eq!(
        source_health(&h, now2).await,
        (SourceHealthStatus::Unknown, None),
        "the health UPDATE was rolled back"
    );

    sqlx::query("DROP TRIGGER fail_health_available")
        .execute(h.database.pool())
        .await
        .unwrap();
    let now3 = T0 + 30_000;
    h.api.queue("acme", "alpha", not_modified(Some("p1-new")));
    h.api.queue("acme", "alpha", not_modified(None));
    let third = h.sync(now3, &default_policy()).await.unwrap();
    assert_eq!(third.refreshed_pages, 2);
    assert_eq!(third.failed_pages, 0);
    let third_sync = third.view.latest_sync.clone().unwrap();
    assert_eq!(third_sync.result, SyncResult::Succeeded);
    let states = h.page_states("1001").await;
    assert_eq!(states[0].etag.as_deref(), Some("p1-new"));
    assert_eq!(states[0].last_confirmed_at, now3);
    assert_eq!(states[1].last_confirmed_at, now3);
    for id in ["231", "232", "233"] {
        let row = h.record("1001", id).await;
        assert_eq!(row.last_synced_at, now1, "304 never moves last_synced_at");
        assert_eq!(row.last_confirmed_at, now3);
        assert_eq!(
            row.last_confirmed_sync_id.as_deref(),
            Some(third_sync.id.as_str())
        );
    }
    assert_eq!(
        source_health(&h, now3).await,
        (SourceHealthStatus::Available, None)
    );
    assert_eq!(github_sync_record_count(&h).await, records_before + 1);
}

// An earlier completed repository in a batch whose later repository fails
// still completes (missing marking + cursor pruning); the failed repo is untouched.
#[tokio::test]
async fn completed_repo_still_marks_missing_and_prunes_when_a_later_repo_fails() {
    let h = Harness::connected().await;
    h.add_repo("1001", "acme", "alpha", T0 + 2_000).await;
    h.add_repo("1002", "acme", "beta", T0 + 2_000).await;
    let now1 = T0 + 10_000;
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![
                pr("241", 1, "A one", GitHubPullRequestState::Open),
                pr("242", 2, "B one", GitHubPullRequestState::Open),
            ],
            Some("a1"),
            true,
        ),
    );
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![pr("243", 3, "C one", GitHubPullRequestState::Open)],
            Some("a2"),
            false,
        ),
    );
    h.api.queue(
        "acme",
        "beta",
        ok_page(
            vec![pr("251", 1, "D one", GitHubPullRequestState::Open)],
            Some("b1"),
            false,
        ),
    );
    let first = h.sync(now1, &default_policy()).await.unwrap();
    assert_eq!(first.refreshed_pages, 3);
    let first_sync = first.view.latest_sync.clone().unwrap();

    let now2 = T0 + 20_000;
    let calls_before = h.api.call_count();
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![pr("241", 1, "A two", GitHubPullRequestState::Open)],
            Some("a1-new"),
            false,
        ),
    );
    h.api.queue(
        "acme",
        "beta",
        fetch_error(GitHubPullRequestFetchErrorKind::NotFound),
    );
    let second = h.sync(now2, &default_policy()).await.unwrap();
    assert_eq!(second.refreshed_pages, 1);
    assert_eq!(second.failed_pages, 1);
    let sync = second.view.latest_sync.clone().unwrap();
    assert_eq!(sync.result, SyncResult::Partial);
    assert!(sync.error.is_none());
    assert!(coverage(&sync, "1001", 1).refreshed);
    assert_eq!(
        coverage(&sync, "1002", 1).reason.as_ref().unwrap().code,
        "github-repository-not-found"
    );
    let second_calls = h.api.calls_since(calls_before);
    assert_eq!(
        second_calls
            .iter()
            .map(|call| (format!("{}/{}", call.owner, call.name), call.page))
            .collect::<Vec<_>>(),
        vec![("acme/alpha".to_string(), 1), ("acme/beta".to_string(), 1)]
    );

    // Alpha was completely enumerated, so missing marking and cursor pruning
    // apply to it even though the later repository failed in the same batch.
    let a = h.record("1001", "241").await;
    assert_eq!(a.title, "A two");
    assert_eq!(a.last_confirmed_sync_id.as_deref(), Some(sync.id.as_str()));
    for id in ["242", "243"] {
        let row = h.record("1001", id).await;
        assert_eq!(
            row.missing_at,
            Some(now2),
            "{id} was omitted from a complete enumeration"
        );
        assert_eq!(row.last_confirmed_at, now1);
        assert_eq!(row.last_synced_at, now1);
        assert_eq!(
            row.last_confirmed_sync_id.as_deref(),
            Some(first_sync.id.as_str())
        );
    }
    let alpha_states = h.page_states("1001").await;
    assert_eq!(
        alpha_states.len(),
        1,
        "the old page 2 cursor is pruned for the completed repo"
    );
    assert_eq!(alpha_states[0].etag.as_deref(), Some("a1-new"));
    assert_eq!(alpha_states[0].pull_request_ids, vec!["241".to_string()]);
    assert!(!alpha_states[0].has_next);
    assert_eq!(alpha_states[0].last_confirmed_at, now2);

    // The failed later repository is untouched and never falsely completed.
    let d = h.record("1002", "251").await;
    assert_eq!(d.title, "D one");
    assert_eq!(d.missing_at, None);
    assert_eq!(d.last_synced_at, now1);
    assert_eq!(d.last_confirmed_at, now1);
    assert_eq!(
        d.last_confirmed_sync_id.as_deref(),
        Some(first_sync.id.as_str())
    );
    let beta_states = h.page_states("1002").await;
    assert_eq!(beta_states.len(), 1);
    assert_eq!(beta_states[0].etag.as_deref(), Some("b1"));
    assert_eq!(beta_states[0].pull_request_ids, vec!["251".to_string()]);
    assert!(!beta_states[0].has_next);
    assert_eq!(beta_states[0].last_confirmed_at, now1);

    let view = view_at(&h, now2).await;
    assert!(view_for(&view, "1001", "241").refreshed_in_latest);
    assert!(!view_for(&view, "1002", "251").refreshed_in_latest);
    assert_eq!(view_for(&view, "1001", "242").missing_at, Some(now2));
    assert_eq!(
        source_health(&h, now2).await,
        (SourceHealthStatus::Available, None)
    );
}

// ---------------------------------------------------------------------------
// 13. View ordering, freshness paths, latestSync isolation, serialization.
// ---------------------------------------------------------------------------

#[tokio::test]
async fn view_freshness_paths_and_pr_latest_sync_isolation() {
    let h = Harness::connected().await;
    // `Beta/zeta` sorts after `acme/alpha` when compared lower-cased.
    h.add_repo("1002", "Beta", "zeta", T0 + 2_000).await;
    h.add_repo("1001", "acme", "alpha", T0 + 2_000).await;
    let now1 = T0 + 10_000;
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![
                pr("131", 5, "Alpha five", GitHubPullRequestState::Open),
                pr("132", 3, "Alpha three", GitHubPullRequestState::Closed),
            ],
            Some("ea"),
            false,
        ),
    );
    h.api.queue(
        "Beta",
        "zeta",
        ok_page(
            vec![pr("141", 5, "Beta five", GitHubPullRequestState::Open)],
            Some("eb"),
            false,
        ),
    );
    let outcome = h.sync(now1, &default_policy()).await.unwrap();
    assert_eq!(outcome.refreshed_pages, 2);
    let pr_sync = outcome.view.latest_sync.clone().unwrap();

    // Ordering: lower(full_name), repository_id, number, pull_request_id.
    assert_eq!(
        outcome
            .view
            .pull_requests
            .iter()
            .map(|item| (item.repository_id.as_str(), item.pull_request_id.as_str()))
            .collect::<Vec<_>>(),
        vec![("1001", "132"), ("1001", "131"), ("1002", "141")]
    );

    // Freshness boundary: age == TTL is FRESH, one millisecond past is STALE.
    let at_ttl = view_at(&h, now1 + GITHUB_TTL_MS).await;
    assert!(at_ttl
        .pull_requests
        .iter()
        .all(|item| item.freshness == DataFreshness::Fresh));
    let past_ttl = view_at(&h, now1 + GITHUB_TTL_MS + 1).await;
    assert!(past_ttl
        .pull_requests
        .iter()
        .all(|item| item.freshness == DataFreshness::Stale));
    assert!(at_ttl
        .pull_requests
        .iter()
        .all(|item| item.refreshed_in_latest));

    // Compare with the exact contract used by the view.
    assert_eq!(
        evaluate_freshness(now1, Some(now1), GITHUB_TTL_MS),
        DataFreshness::Fresh
    );
    assert_eq!(
        evaluate_freshness(now1 + GITHUB_TTL_MS + 1, Some(now1), GITHUB_TTL_MS),
        DataFreshness::Stale
    );
    assert_eq!(
        evaluate_freshness(now1, None, GITHUB_TTL_MS),
        DataFreshness::Unverified
    );

    // get by composite key and not-found error are exact.
    let got = get_github_pull_request(&h.database, "1001", "132", now1)
        .await
        .unwrap();
    assert_eq!(got.number, 3);
    assert_eq!(got.title, "Alpha three");
    assert_eq!(got.repository_full_name, "acme/alpha");
    assert!(got.refreshed_in_latest);
    let missing = get_github_pull_request(&h.database, "1001", "999", now1)
        .await
        .unwrap_err();
    assert_eq!(missing.code, "github-pull-request-not-found");
    assert_eq!(missing.message, "找不到这个已同步的 GitHub Pull Request。");

    // A later repo-only sync record (same or later timestamp) becomes the
    // Source's overall latest sync but must NOT hide the PR latest_sync.
    let later = now1 + 500;
    let repo_sync_id = SourceRepository::new(h.database.pool())
        .insert_sync(&NewSyncRecord {
            source_id: GITHUB_SOURCE_ID.to_string(),
            started_at: later,
            finished_at: later,
            result: SyncResult::Succeeded,
            error: None,
            coverage: vec![NewCoverage {
                scope_key: "github_repo:1001".to_string(),
                scope_label: "GitHub 仓库 · acme/alpha".to_string(),
                refreshed: true,
                confirmed_at: Some(later),
                reason: None,
            }],
        })
        .await
        .unwrap();
    // ... and a later coverage-less auth-only record on top.
    let auth_sync_id = SourceRepository::new(h.database.pool())
        .insert_sync(&NewSyncRecord {
            source_id: GITHUB_SOURCE_ID.to_string(),
            started_at: later + 100,
            finished_at: later + 100,
            result: SyncResult::Succeeded,
            error: None,
            coverage: Vec::new(),
        })
        .await
        .unwrap();
    let source = get_source(&h.database, GITHUB_SOURCE_ID, now1)
        .await
        .unwrap();
    assert_eq!(source.latest_sync.as_ref().unwrap().id, auth_sync_id);
    assert_eq!(source.history[1].id, repo_sync_id);

    // A decoy scope key that would match `github_prs:` only if `_` were a LIKE
    // wildcard must NOT be selected as the PR latest sync.
    let decoy_sync_id = SourceRepository::new(h.database.pool())
        .insert_sync(&NewSyncRecord {
            source_id: GITHUB_SOURCE_ID.to_string(),
            started_at: later + 200,
            finished_at: later + 200,
            result: SyncResult::Succeeded,
            error: None,
            coverage: vec![NewCoverage {
                scope_key: "githubXprs:1001:page:1".to_string(),
                scope_label: "decoy".to_string(),
                refreshed: true,
                confirmed_at: Some(later + 200),
                reason: None,
            }],
        })
        .await
        .unwrap();
    let decoy_source = get_source(&h.database, GITHUB_SOURCE_ID, now1)
        .await
        .unwrap();
    assert_eq!(decoy_source.latest_sync.as_ref().unwrap().id, decoy_sync_id);
    let exact_prefix = SourceRepository::new(h.database.pool())
        .latest_sync_for_scope_prefix(GITHUB_SOURCE_ID, "github_prs:")
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        exact_prefix.id, pr_sync.id,
        "scope prefix matching is exact; `_` is not a LIKE wildcard"
    );

    let view = view_at(&h, now1).await;
    let latest = view.latest_sync.as_ref().expect("PR latest sync survives");
    assert_eq!(latest.id, pr_sync.id);
    assert_eq!(latest.result, SyncResult::Succeeded);
    assert_eq!(latest.coverage.len(), 2);
    assert!(latest
        .coverage
        .iter()
        .all(|entry| entry.scope_key.starts_with("github_prs:")));
    assert!(view
        .pull_requests
        .iter()
        .all(|item| item.refreshed_in_latest));
    // None of the extra records appear as PR coverage or change the view.
    assert_eq!(view.pull_requests.len(), 3);

    // An update to `github_repos` selection identity does not add PR scopes to
    // the SourceView (repo scopes stay repo-only).
    let after_extra = get_source(&h.database, GITHUB_SOURCE_ID, now1)
        .await
        .unwrap();
    assert!(after_extra
        .scopes
        .iter()
        .all(|scope| !scope.scope_key.starts_with("github_prs:")));

    // camelCase serialization of the public contracts.
    let view_json = serde_json::to_value(&view).unwrap();
    assert!(view_json.get("pullRequests").is_some());
    assert!(view_json.get("latestSync").is_some());
    let first_json = &view_json["pullRequests"][0];
    for key in [
        "repositoryId",
        "repositoryFullName",
        "pullRequestId",
        "number",
        "title",
        "state",
        "htmlUrl",
        "authorLogin",
        "draft",
        "sourceCreatedAt",
        "sourceUpdatedAt",
        "mergedAt",
        "closedAt",
        "firstSeenAt",
        "lastSyncedAt",
        "lastConfirmedAt",
        "missingAt",
        "freshness",
        "refreshedInLatest",
    ] {
        assert!(
            first_json.get(key).is_some(),
            "missing camelCase field {key}"
        );
    }
    assert_eq!(first_json["state"], "CLOSED");
    assert_eq!(first_json["refreshedInLatest"], true);
    let latest_json = &view_json["latestSync"];
    assert!(latest_json.get("startedAt").is_some());
    assert!(latest_json["coverage"][0].get("scopeKey").is_some());
    assert!(latest_json["coverage"][0].get("confirmedAt").is_some());

    let outcome_json = serde_json::to_value(&outcome).unwrap();
    for key in ["source", "view", "refreshedPages", "failedPages"] {
        assert!(
            outcome_json.get(key).is_some(),
            "missing outcome field {key}"
        );
    }
    assert_eq!(outcome_json["refreshedPages"], 2);
    assert_eq!(outcome_json["failedPages"], 0);

    // A row with no PR-scope sync history is refreshedInLatest=false and has
    // latestSync=None (manual insert: there is no PR sync record at all).
    let bare = Harness::connected().await;
    bare.seed_repo("1001", "acme", "alpha", T0 + 2_000).await;
    sqlx::query(
        "INSERT INTO github_pull_requests \
         (repository_id, pull_request_id, number, title, state, html_url, author_login, draft, \
          source_created_at, source_updated_at, merged_at, closed_at, first_seen_at, \
          last_synced_at, last_confirmed_at, last_confirmed_sync_id, missing_at) \
         VALUES ('1001', '900', 1, 'Manual', 'OPEN', 'https://github.com/acme/alpha/pull/1', \
                 NULL, NULL, NULL, NULL, NULL, NULL, ?, ?, ?, NULL, NULL)",
    )
    .bind(now1)
    .bind(now1)
    .bind(now1)
    .execute(bare.database.pool())
    .await
    .unwrap();
    let bare_view = view_at(&bare, now1).await;
    assert!(bare_view.latest_sync.is_none());
    assert_eq!(bare_view.pull_requests.len(), 1);
    assert!(!bare_view.pull_requests[0].refreshed_in_latest);
    assert_eq!(bare_view.pull_requests[0].freshness, DataFreshness::Fresh);
    let bare_stale = view_at(&bare, now1 + GITHUB_TTL_MS + 1).await;
    assert_eq!(bare_stale.pull_requests[0].freshness, DataFreshness::Stale);
}

// ---------------------------------------------------------------------------
// 14. Schema / migration.
// ---------------------------------------------------------------------------

#[tokio::test]
async fn migration_0010_adds_github_pull_request_tables_and_current_schema_version() {
    let app_data = tempdir().unwrap();
    let database = initialize_database(app_data.path()).await.unwrap();
    let health = inspect_health(&database).await.unwrap();
    assert_eq!(health.migration_version, 24);
    assert_eq!(health.migrations.len(), 24);
    assert_eq!(
        health
            .migrations
            .iter()
            .map(|migration| migration.version)
            .collect::<Vec<_>>(),
        vec![1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24]
    );
    assert!(health.migrations.iter().all(|migration| migration.success));
    assert_eq!(health.migrations[9].version, 10);
    assert_eq!(health.migrations[10].version, 11);
    assert_eq!(health.migrations[11].version, 12);
    assert_eq!(health.migrations[12].version, 13);
    assert_eq!(health.migrations[13].version, 14);

    let mut tables: Vec<String> = sqlx::query_scalar(
        "SELECT name FROM sqlite_master WHERE type = 'table' \
         AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .fetch_all(database.pool())
    .await
    .unwrap();
    tables.retain(|name| name != "_sqlx_migrations");
    assert_eq!(
        tables
            .iter()
            .filter(|name| name.starts_with("github_"))
            .map(String::as_str)
            .collect::<Vec<_>>(),
        vec![
            "github_connection",
            "github_detail_cache",
            "github_issue_pages",
            "github_issues",
            "github_pull_request_baselines",
            "github_pull_request_pages",
            "github_pull_requests",
            "github_repos",
            "github_sync_repositories",
        ],
        "0010 adds the two PR tables, 0029 the two Issue tables and 0030 the PR enumeration baseline; no Review/Branch table"
    );

    let pr_columns: Vec<(String, String, i64, i64)> = sqlx::query_as(
        "SELECT name, type, \"notnull\", pk FROM pragma_table_info('github_pull_requests') ORDER BY cid",
    )
    .fetch_all(database.pool())
    .await
    .unwrap();
    assert_eq!(
        pr_columns
            .iter()
            .map(|column| column.0.as_str())
            .collect::<Vec<_>>(),
        vec![
            "repository_id",
            "pull_request_id",
            "number",
            "title",
            "state",
            "html_url",
            "author_login",
            "draft",
            "source_created_at",
            "source_updated_at",
            "merged_at",
            "closed_at",
            "first_seen_at",
            "last_synced_at",
            "last_confirmed_at",
            "last_confirmed_sync_id",
            "missing_at",
            "body",
            "source_branch",
            "target_branch",
            "mergeable",
            "comments_count",
            "details_synced_at",
        ]
    );
    assert_eq!(
        pr_columns[0].3, 1,
        "repository_id is part 1 of the composite PK"
    );
    assert_eq!(
        pr_columns[1].3, 2,
        "pull_request_id is part 2 of the composite PK"
    );
    assert!(
        pr_columns[2..].iter().all(|column| column.3 == 0),
        "number is not a PK"
    );
    for nullable in [
        "body",
        "source_branch",
        "target_branch",
        "mergeable",
        "comments_count",
        "details_synced_at",
    ] {
        let column = pr_columns
            .iter()
            .find(|column| column.0 == nullable)
            .unwrap();
        assert_eq!(
            column.2, 0,
            "{nullable} must be nullable for honest unknowns"
        );
    }

    let page_columns: Vec<String> = sqlx::query_scalar(
        "SELECT name FROM pragma_table_info('github_pull_request_pages') ORDER BY cid",
    )
    .fetch_all(database.pool())
    .await
    .unwrap();
    assert_eq!(
        page_columns,
        vec![
            "repository_id",
            "page",
            "etag",
            "pull_request_ids",
            "has_next",
            "last_confirmed_at",
        ]
    );

    let pr_sql: String = sqlx::query_scalar(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'github_pull_requests'",
    )
    .fetch_one(database.pool())
    .await
    .unwrap();
    for expected in [
        "PRIMARY KEY (repository_id, pull_request_id)",
        "UNIQUE (repository_id, number)",
        "CHECK (number > 0)",
        "CHECK (state IN ('OPEN','CLOSED','MERGED'))",
        "CHECK (mergeable IS NULL OR mergeable IN (0, 1))",
        "CHECK (comments_count IS NULL OR comments_count >= 0)",
        "REFERENCES github_repos(repository_id) ON DELETE RESTRICT",
        "last_confirmed_sync_id",
        "missing_at",
    ] {
        assert!(
            pr_sql.contains(expected),
            "missing `{expected}` in {pr_sql}"
        );
    }
    assert!(!pr_sql.contains("github_sync_repositories"));
    let page_sql: String = sqlx::query_scalar(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'github_pull_request_pages'",
    )
    .fetch_one(database.pool())
    .await
    .unwrap();
    for expected in [
        "PRIMARY KEY (repository_id, page)",
        "CHECK (page >= 1)",
        "CHECK (has_next IN (0,1))",
        "REFERENCES github_repos(repository_id) ON DELETE RESTRICT",
        "etag TEXT",
        "pull_request_ids TEXT NOT NULL",
        "last_confirmed_at INTEGER NOT NULL",
    ] {
        assert!(
            page_sql.contains(expected),
            "missing `{expected}` in {page_sql}"
        );
    }
    assert!(!page_sql.contains("github_sync_repositories"));

    for index in [
        "idx_github_pull_requests_order",
        "idx_github_pull_requests_updated",
    ] {
        let index_sql: Option<String> =
            sqlx::query_scalar("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?")
                .bind(index)
                .fetch_optional(database.pool())
                .await
                .unwrap();
        assert!(index_sql.is_some(), "missing index {index}");
    }
}

// 15. 0030 — GitHub PR semantic-time Activity.
// ---------------------------------------------------------------------------

#[tokio::test]
async fn pr_baseline_first_sync_opened_after_baseline_and_unchanged_syncs_emit_no_duplicates() {
    let h = Harness::connected().await;
    h.add_repo("1001", "acme", "alpha", T0 + 2_000).await;

    // First 0030 sync: the historical PR only establishes a baseline.
    let now1 = T0 + 10_000;
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![pr("501", 1, "Existing", GitHubPullRequestState::Open)],
            Some("etag-1"),
            false,
        ),
    );
    h.sync(now1, &default_policy()).await.unwrap();
    assert!(
        activities(&h).await.is_empty(),
        "first sync only establishes the PR enumeration baseline"
    );
    assert_eq!(baseline(&h, "1001").await, Some(now1));
    assert_eq!(count(&h, "github_pull_request_baselines").await, 1);

    // A PR absent before the baseline and created strictly after it is newly opened.
    let now2 = T0 + 20_000;
    let created = 1_700_000_000_000;
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![
                pr("501", 1, "Existing", GitHubPullRequestState::Open),
                pr("502", 2, "Fresh", GitHubPullRequestState::Open),
            ],
            Some("etag-2"),
            false,
        ),
    );
    h.sync(now2, &default_policy()).await.unwrap();
    let events = activities(&h).await;
    assert_eq!(events.len(), 1);
    let opened = &events[0];
    assert_eq!(opened.source_type, "GITHUB");
    assert_eq!(opened.project_id, None);
    assert!(!opened.is_backfilled);
    assert_eq!(opened.source_id, "github:pr:1001:502");
    assert_eq!(opened.event_type, "GITHUB_PR_OPENED");
    assert_eq!(opened.occurred_at, Some(created));
    assert_eq!(opened.time_source.as_deref(), Some("github_pr_created_at"));
    assert_eq!(opened.collected_at, now2);
    assert_eq!(opened.title, "PR acme/alpha #2 已开启：Fresh");
    assert!(opened
        .description
        .as_deref()
        .unwrap()
        .contains("created_at"));
    assert_eq!(
        opened.dedupe_key.as_deref(),
        Some("github:pr:1001:502:opened:1700000000000")
    );
    let payload_text = opened.payload_json.as_deref().unwrap();
    assert!(!payload_text.contains("token"));
    let payload: serde_json::Value = serde_json::from_str(payload_text).unwrap();
    assert_eq!(payload["repositoryId"], "1001");
    assert_eq!(payload["repositoryFullName"], "acme/alpha");
    assert_eq!(payload["number"], 2);
    assert_eq!(payload["pullRequestId"], "502");
    assert!(payload["previousState"].is_null());
    assert_eq!(payload["state"], "OPEN");
    assert_eq!(payload["changed"], serde_json::json!(["opened"]));
    assert_eq!(baseline(&h, "1001").await, Some(now2));

    // An identical 200 snapshot and a 304 confirmation add no events.
    let now3 = T0 + 30_000;
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![
                pr("501", 1, "Existing", GitHubPullRequestState::Open),
                pr("502", 2, "Fresh", GitHubPullRequestState::Open),
            ],
            Some("etag-3"),
            false,
        ),
    );
    h.sync(now3, &default_policy()).await.unwrap();
    assert_eq!(activities(&h).await.len(), 1);
    assert_eq!(baseline(&h, "1001").await, Some(now3));

    let now4 = T0 + 40_000;
    h.api.queue("acme", "alpha", not_modified(Some("etag-4")));
    h.sync(now4, &default_policy()).await.unwrap();
    assert_eq!(activities(&h).await.len(), 1);
    assert_eq!(baseline(&h, "1001").await, Some(now4));

    // Only metadata changed (updated_at/html_url/author/timestamps) — no event.
    let now5 = T0 + 50_000;
    let mut noisy_existing = pr("501", 1, "Existing", GitHubPullRequestState::Open);
    noisy_existing.source_updated_at = Some(9_999_999);
    noisy_existing.html_url = "https://github.com/acme/alpha/pull/1?noise=1".to_string();
    noisy_existing.author_login = Some("someone-else".to_string());
    noisy_existing.closed_at = Some(123);
    noisy_existing.merged_at = Some(456);
    let mut noisy_fresh = pr("502", 2, "Fresh", GitHubPullRequestState::Open);
    noisy_fresh.source_updated_at = Some(9_999_999);
    noisy_fresh.html_url = "https://github.com/acme/alpha/pull/2?noise=1".to_string();
    noisy_fresh.closed_at = Some(123);
    h.api.queue(
        "acme",
        "alpha",
        ok_page(vec![noisy_existing, noisy_fresh], Some("etag-5"), false),
    );
    h.sync(now5, &default_policy()).await.unwrap();
    assert_eq!(
        activities(&h).await.len(),
        1,
        "updated_at and other non-semantic metadata never create activity"
    );
    assert_eq!(baseline(&h, "1001").await, Some(now5));
}

#[tokio::test]
async fn pr_title_draft_close_reopen_and_merge_use_only_strict_source_times() {
    let h = Harness::connected().await;
    h.add_repo("1001", "acme", "alpha", T0 + 2_000).await;
    let now1 = T0 + 10_000;
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![
                pr("601", 1, "Title A", GitHubPullRequestState::Open),
                pr("602", 2, "Title B", GitHubPullRequestState::Open),
            ],
            Some("etag-1"),
            false,
        ),
    );
    h.sync(now1, &default_policy()).await.unwrap();
    assert!(activities(&h).await.is_empty());

    // Title change with updated_at set: detected only, never timed by updated_at.
    let now2 = T0 + 20_000;
    let mut retitled = pr("601", 1, "Title A2", GitHubPullRequestState::Open);
    retitled.source_updated_at = Some(1_234_567);
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![
                retitled,
                pr("602", 2, "Title B", GitHubPullRequestState::Open),
            ],
            Some("etag-2"),
            false,
        ),
    );
    h.sync(now2, &default_policy()).await.unwrap();
    let events = activities(&h).await;
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].event_type, "GITHUB_PR_UPDATED");
    assert_eq!(events[0].occurred_at, None);
    assert_eq!(events[0].time_source, None);
    assert_eq!(events[0].collected_at, now2);
    assert!(events[0]
        .description
        .as_deref()
        .unwrap()
        .contains("发生时间未知，仅检测到"));
    let payload: serde_json::Value =
        serde_json::from_str(events[0].payload_json.as_deref().unwrap()).unwrap();
    assert_eq!(payload["changed"], serde_json::json!(["title"]));
    assert_eq!(payload["previousState"], "OPEN");
    assert_eq!(payload["state"], "OPEN");

    // Draft-only change: one detected event.
    let now3 = T0 + 30_000;
    let mut drafted = pr("601", 1, "Title A2", GitHubPullRequestState::Open);
    drafted.draft = Some(true);
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![
                drafted,
                pr("602", 2, "Title B", GitHubPullRequestState::Open),
            ],
            Some("etag-3"),
            false,
        ),
    );
    h.sync(now3, &default_policy()).await.unwrap();
    let events = activities(&h).await;
    assert_eq!(events.len(), 2);
    let draft_event = events
        .iter()
        .find(|event| event.collected_at == now3)
        .unwrap();
    assert_eq!(draft_event.event_type, "GITHUB_PR_UPDATED");
    assert_eq!(draft_event.occurred_at, None);
    let payload: serde_json::Value =
        serde_json::from_str(draft_event.payload_json.as_deref().unwrap()).unwrap();
    assert_eq!(payload["changed"], serde_json::json!(["draft"]));

    // Pure OPEN -> CLOSED uses closed_at.
    let now4 = T0 + 40_000;
    let mut closed = pr("601", 1, "Title A2", GitHubPullRequestState::Closed);
    closed.draft = Some(true);
    let closed_at = 1_700_200_000_000;
    assert_eq!(closed.closed_at, Some(closed_at));
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![
                closed,
                pr("602", 2, "Title B", GitHubPullRequestState::Open),
            ],
            Some("etag-4"),
            false,
        ),
    );
    h.sync(now4, &default_policy()).await.unwrap();
    let events = activities(&h).await;
    assert_eq!(events.len(), 3);
    let closed_event = events
        .iter()
        .find(|event| event.collected_at == now4)
        .unwrap();
    assert_eq!(closed_event.event_type, "GITHUB_PR_UPDATED");
    assert_eq!(closed_event.occurred_at, Some(closed_at));
    assert_eq!(
        closed_event.time_source.as_deref(),
        Some("github_pr_closed_at")
    );
    assert_eq!(
        closed_event.dedupe_key.as_deref(),
        Some("github:pr:1001:601:closed:1700200000000")
    );
    let payload: serde_json::Value =
        serde_json::from_str(closed_event.payload_json.as_deref().unwrap()).unwrap();
    assert_eq!(payload["changed"], serde_json::json!(["state"]));
    assert_eq!(payload["previousState"], "OPEN");
    assert_eq!(payload["state"], "CLOSED");

    // Reopen (CLOSED -> OPEN) has no strict source time.
    let now5 = T0 + 50_000;
    let mut reopened = pr("601", 1, "Title A2", GitHubPullRequestState::Open);
    reopened.draft = Some(true);
    reopened.closed_at = Some(closed_at);
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![
                reopened,
                pr("602", 2, "Title B", GitHubPullRequestState::Open),
            ],
            Some("etag-5"),
            false,
        ),
    );
    h.sync(now5, &default_policy()).await.unwrap();
    let events = activities(&h).await;
    assert_eq!(events.len(), 4);
    let reopened_event = events
        .iter()
        .find(|event| event.collected_at == now5)
        .unwrap();
    assert_eq!(reopened_event.event_type, "GITHUB_PR_UPDATED");
    assert_eq!(reopened_event.occurred_at, None);
    assert_eq!(reopened_event.time_source, None);
    let payload: serde_json::Value =
        serde_json::from_str(reopened_event.payload_json.as_deref().unwrap()).unwrap();
    assert_eq!(payload["changed"], serde_json::json!(["state"]));

    // Merge alone: exactly one MERGED event at merged_at (updated_at differs).
    let now6 = T0 + 60_000;
    let merged_at = 1_700_300_000_000;
    let mut merged = pr("601", 1, "Title A2", GitHubPullRequestState::Merged);
    merged.draft = Some(true);
    merged.merged_at = Some(merged_at);
    merged.source_updated_at = Some(7_777_777);
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![
                merged.clone(),
                pr("602", 2, "Title B", GitHubPullRequestState::Open),
            ],
            Some("etag-6"),
            false,
        ),
    );
    h.sync(now6, &default_policy()).await.unwrap();
    let events = activities(&h).await;
    assert_eq!(
        events.len(),
        5,
        "the merge alone adds no extra UPDATED event"
    );
    let merged_event = events
        .iter()
        .find(|event| event.collected_at == now6)
        .unwrap();
    assert_eq!(merged_event.event_type, "GITHUB_PR_MERGED");
    assert_eq!(merged_event.occurred_at, Some(merged_at));
    assert_eq!(
        merged_event.time_source.as_deref(),
        Some("github_pr_merged_at")
    );
    assert_eq!(merged_event.source_id, "github:pr:1001:601");
    assert_eq!(merged_event.title, "PR acme/alpha #1 已合并：Title A2");
    assert_eq!(
        merged_event.dedupe_key.as_deref(),
        Some("github:pr:1001:601:merged:1700300000000")
    );
    let payload: serde_json::Value =
        serde_json::from_str(merged_event.payload_json.as_deref().unwrap()).unwrap();
    assert_eq!(payload["previousState"], "OPEN");
    assert_eq!(payload["state"], "MERGED");
    assert_eq!(payload["changed"], serde_json::json!(["state"]));

    // Existing ActivityRepository ordering: known occurrences first (newest
    // first), unknown-time observations last (newest detection first).
    assert_eq!(events[0].occurred_at, Some(merged_at));
    assert_eq!(events[1].occurred_at, Some(closed_at));
    assert_eq!(events[2].collected_at, now5);
    assert_eq!(events[3].collected_at, now3);
    assert_eq!(events[4].collected_at, now2);
    assert!(events[2..].iter().all(|event| event.occurred_at.is_none()));

    // A repeat 200 of the same merged snapshot adds no duplicate.
    let now7 = T0 + 70_000;
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![
                merged,
                pr("602", 2, "Title B", GitHubPullRequestState::Open),
            ],
            Some("etag-7"),
            false,
        ),
    );
    h.sync(now7, &default_policy()).await.unwrap();
    assert_eq!(activities(&h).await.len(), 5);
    assert_eq!(baseline(&h, "1001").await, Some(now7));
}

#[tokio::test]
async fn pr_closed_to_merged_and_merge_with_title_emit_merge_plus_detected_update() {
    let h = Harness::connected().await;
    h.add_repo("1001", "acme", "alpha", T0 + 2_000).await;
    let now1 = T0 + 10_000;
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![
                pr("701", 1, "Closed one", GitHubPullRequestState::Closed),
                pr("702", 2, "Open two", GitHubPullRequestState::Open),
            ],
            Some("etag-1"),
            false,
        ),
    );
    h.sync(now1, &default_policy()).await.unwrap();
    assert!(activities(&h).await.is_empty());

    let now2 = T0 + 20_000;
    let merged_at = 1_700_200_000_000;
    let merged_closed = pr("701", 1, "Closed one", GitHubPullRequestState::Merged);
    assert_eq!(merged_closed.merged_at, Some(merged_at));
    let merged_retitled = pr("702", 2, "Renamed two", GitHubPullRequestState::Merged);
    h.api.queue(
        "acme",
        "alpha",
        ok_page(vec![merged_closed, merged_retitled], Some("etag-2"), false),
    );
    h.sync(now2, &default_policy()).await.unwrap();
    let events = activities(&h).await;
    assert_eq!(events.len(), 3);

    let closed_to_merged = events
        .iter()
        .find(|event| event.source_id == "github:pr:1001:701")
        .unwrap();
    assert_eq!(closed_to_merged.event_type, "GITHUB_PR_MERGED");
    assert_eq!(closed_to_merged.occurred_at, Some(merged_at));
    assert_eq!(
        closed_to_merged.time_source.as_deref(),
        Some("github_pr_merged_at")
    );
    let payload: serde_json::Value =
        serde_json::from_str(closed_to_merged.payload_json.as_deref().unwrap()).unwrap();
    assert_eq!(payload["previousState"], "CLOSED");
    assert_eq!(payload["state"], "MERGED");

    let merge_with_title: Vec<&ActivityEvent> = events
        .iter()
        .filter(|event| event.source_id == "github:pr:1001:702")
        .collect();
    assert_eq!(merge_with_title.len(), 2);
    let merged = merge_with_title
        .iter()
        .find(|event| event.event_type == "GITHUB_PR_MERGED")
        .unwrap();
    assert_eq!(merged.occurred_at, Some(merged_at));
    assert_eq!(merged.title, "PR acme/alpha #2 已合并：Renamed two");
    let updated = merge_with_title
        .iter()
        .find(|event| event.event_type == "GITHUB_PR_UPDATED")
        .unwrap();
    assert_eq!(updated.occurred_at, None);
    assert_eq!(updated.time_source, None);
    assert_eq!(updated.collected_at, now2);
    assert!(updated
        .description
        .as_deref()
        .unwrap()
        .contains("与合并同时观察到"));
    assert!(updated
        .description
        .as_deref()
        .unwrap()
        .contains("发生时间未知，仅检测到"));
    let payload: serde_json::Value =
        serde_json::from_str(updated.payload_json.as_deref().unwrap()).unwrap();
    assert_eq!(payload["changed"], serde_json::json!(["title"]));
    assert_eq!(payload["previousState"], "OPEN");
    assert_eq!(payload["state"], "MERGED");
}

#[tokio::test]
async fn pr_partial_batch_commits_page_events_without_advancing_baseline_until_complete() {
    let h = Harness::connected().await;
    h.add_repo("1001", "acme", "alpha", T0 + 2_000).await;
    let now1 = T0 + 10_000;
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![pr("801", 1, "Base", GitHubPullRequestState::Open)],
            Some("etag-1"),
            false,
        ),
    );
    h.sync(now1, &default_policy()).await.unwrap();
    assert_eq!(baseline(&h, "1001").await, Some(now1));
    assert!(activities(&h).await.is_empty());

    // Page 1 succeeds (new PR + existing-row title change), page 2 fails.
    let now2 = T0 + 20_000;
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![
                pr("801", 1, "Base changed", GitHubPullRequestState::Open),
                pr("802", 2, "New", GitHubPullRequestState::Open),
            ],
            Some("etag-2"),
            true,
        ),
    );
    h.api.queue(
        "acme",
        "alpha",
        fetch_error(GitHubPullRequestFetchErrorKind::Server),
    );
    let partial = h.sync(now2, &policy_with(1, 50)).await.unwrap();
    assert_eq!(partial.refreshed_pages, 1);
    assert_eq!(partial.failed_pages, 1);
    assert_eq!(
        partial.view.latest_sync.unwrap().result,
        SyncResult::Partial
    );

    let events = activities(&h).await;
    assert_eq!(events.len(), 2);
    let opened = events
        .iter()
        .find(|event| event.event_type == "GITHUB_PR_OPENED")
        .unwrap();
    assert_eq!(opened.source_id, "github:pr:1001:802");
    assert_eq!(opened.collected_at, now2);
    let updated = events
        .iter()
        .find(|event| event.event_type == "GITHUB_PR_UPDATED")
        .unwrap();
    assert_eq!(updated.source_id, "github:pr:1001:801");
    assert_eq!(updated.occurred_at, None);
    assert_eq!(updated.collected_at, now2);
    assert_eq!(
        baseline(&h, "1001").await,
        Some(now1),
        "a partial batch must never advance the complete-enumeration baseline"
    );
    assert_eq!(h.record("1001", "801").await.title, "Base changed");

    // Complete enumeration over both pages: same snapshots add no duplicates
    // and only now advance the baseline.
    let now3 = T0 + 30_000;
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![
                pr("801", 1, "Base changed", GitHubPullRequestState::Open),
                pr("802", 2, "New", GitHubPullRequestState::Open),
            ],
            Some("etag-3"),
            true,
        ),
    );
    h.api
        .queue("acme", "alpha", ok_page(vec![], Some("etag-4"), false));
    let complete = h.sync(now3, &default_policy()).await.unwrap();
    assert_eq!(complete.failed_pages, 0);
    assert_eq!(
        complete.view.latest_sync.unwrap().result,
        SyncResult::Succeeded
    );
    assert_eq!(activities(&h).await.len(), 2);
    assert_eq!(baseline(&h, "1001").await, Some(now3));

    // Disappearing rows are marked missing without any activity; reappearing
    // unchanged snapshots also add nothing.
    let now4 = T0 + 40_000;
    h.api
        .queue("acme", "alpha", ok_page(vec![], Some("etag-5"), false));
    h.sync(now4, &default_policy()).await.unwrap();
    assert_eq!(h.record("1001", "801").await.missing_at, Some(now4));
    assert_eq!(h.record("1001", "802").await.missing_at, Some(now4));
    assert_eq!(activities(&h).await.len(), 2);
    assert_eq!(baseline(&h, "1001").await, Some(now4));

    let now5 = T0 + 50_000;
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![
                pr("801", 1, "Base changed", GitHubPullRequestState::Open),
                pr("802", 2, "New", GitHubPullRequestState::Open),
            ],
            Some("etag-6"),
            false,
        ),
    );
    h.sync(now5, &default_policy()).await.unwrap();
    assert_eq!(h.record("1001", "801").await.missing_at, None);
    assert_eq!(activities(&h).await.len(), 2);
    assert_eq!(baseline(&h, "1001").await, Some(now5));
}

#[tokio::test]
async fn pr_activity_insert_and_baseline_failures_roll_back_everything_then_retry_succeeds() {
    let h = Harness::connected().await;
    h.add_repo("1001", "acme", "alpha", T0 + 2_000).await;
    let now1 = T0 + 10_000;
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![pr("901", 1, "Before", GitHubPullRequestState::Open)],
            Some("etag-1"),
            false,
        ),
    );
    h.sync(now1, &default_policy()).await.unwrap();
    assert!(activities(&h).await.is_empty());
    let before_record = h.record("1001", "901").await;
    let before_page = h.page_states("1001").await;
    let sync_records_before = github_sync_record_count(&h).await;
    let coverage_before = github_coverage_count(&h).await;
    assert_eq!(baseline(&h, "1001").await, Some(now1));

    sqlx::query(
        "CREATE TRIGGER fail_github_activity_insert \
         BEFORE INSERT ON activity_events \
         WHEN NEW.source_type = 'GITHUB' \
         BEGIN SELECT RAISE(ABORT, 'injected activity failure'); END",
    )
    .execute(h.database.pool())
    .await
    .unwrap();

    let now2 = T0 + 20_000;
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![pr("901", 1, "After", GitHubPullRequestState::Open)],
            Some("etag-2"),
            false,
        ),
    );
    let error = h.sync(now2, &default_policy()).await.unwrap_err();
    assert_eq!(error.code, "database-error");
    assert!(!error.message.contains("injected activity failure"));
    assert!(!error.message.contains(ACCESS));

    let record = h.record("1001", "901").await;
    assert_eq!(record.title, "Before");
    assert_eq!(record, before_record);
    assert_eq!(h.page_states("1001").await, before_page);
    assert_eq!(baseline(&h, "1001").await, Some(now1));
    assert!(activities(&h).await.is_empty());
    assert_eq!(github_sync_record_count(&h).await, sync_records_before);
    assert_eq!(github_coverage_count(&h).await, coverage_before);

    sqlx::query("DROP TRIGGER fail_github_activity_insert")
        .execute(h.database.pool())
        .await
        .unwrap();

    let now3 = T0 + 30_000;
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![pr("901", 1, "After", GitHubPullRequestState::Open)],
            Some("etag-2"),
            false,
        ),
    );
    h.sync(now3, &default_policy()).await.unwrap();
    assert_eq!(h.record("1001", "901").await.title, "After");
    let events = activities(&h).await;
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].event_type, "GITHUB_PR_UPDATED");
    assert_eq!(events[0].occurred_at, None);
    assert_eq!(events[0].collected_at, now3);
    assert_eq!(baseline(&h, "1001").await, Some(now3));
    assert_eq!(github_sync_record_count(&h).await, sync_records_before + 1);
    assert_eq!(github_coverage_count(&h).await, coverage_before + 1);

    // Abort the baseline upsert: the whole complete batch (including a 304
    // confirmation and the sync record) must roll back and leave the baseline.
    sqlx::query(
        "CREATE TRIGGER fail_pr_baseline \
         BEFORE UPDATE ON github_pull_request_baselines \
         WHEN NEW.repository_id = '1001' \
         BEGIN SELECT RAISE(ABORT, 'injected baseline failure'); END",
    )
    .execute(h.database.pool())
    .await
    .unwrap();
    let now4 = T0 + 40_000;
    h.api.queue("acme", "alpha", not_modified(Some("etag-2")));
    let error = h.sync(now4, &default_policy()).await.unwrap_err();
    assert_eq!(error.code, "database-error");
    assert!(!error.message.contains("injected baseline failure"));
    assert_eq!(baseline(&h, "1001").await, Some(now3));
    assert_eq!(h.page_states("1001").await[0].last_confirmed_at, now3);
    assert_eq!(h.record("1001", "901").await.last_confirmed_at, now3);
    assert_eq!(github_sync_record_count(&h).await, sync_records_before + 1);
    assert_eq!(github_coverage_count(&h).await, coverage_before + 1);
    assert_eq!(activities(&h).await.len(), 1);

    sqlx::query("DROP TRIGGER fail_pr_baseline")
        .execute(h.database.pool())
        .await
        .unwrap();
    let now5 = T0 + 50_000;
    h.api.queue("acme", "alpha", not_modified(Some("etag-2")));
    h.sync(now5, &default_policy()).await.unwrap();
    assert_eq!(baseline(&h, "1001").await, Some(now5));
    assert_eq!(
        activities(&h).await.len(),
        1,
        "retry yields no duplicate event"
    );
}

#[tokio::test]
async fn pull_request_detail_fields_round_trip_from_sync_to_list_and_single_views() {
    let h = Harness::connected().await;
    h.add_repo("1001", "acme", "alpha", T0 + 1_000).await;
    let now = T0 + 10_000;
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![pr("111", 7, "Rich PR", GitHubPullRequestState::Open)],
            Some("etag-rich"),
            false,
        ),
    );
    h.sync(now, &default_policy()).await.unwrap();

    let view = list_github_pull_requests(&h.database, now + 1)
        .await
        .unwrap();
    let row = view.pull_requests.first().expect("synced PR is listed");
    assert_eq!(row.source_branch.as_deref(), Some("feature/pr-view"));
    assert_eq!(row.target_branch.as_deref(), Some("main"));
    assert_eq!(row.body.as_deref(), Some("PR body from GitHub"));
    assert_eq!(row.mergeable, Some(true));
    assert_eq!(row.comments_count, Some(2));
    assert_eq!(row.details_synced_at, Some(now));

    let record = h.record("1001", "111").await;
    assert_eq!(record.source_branch, row.source_branch);
    assert_eq!(record.target_branch, row.target_branch);
    assert_eq!(record.body, row.body);
    assert_eq!(record.mergeable, row.mergeable);
    assert_eq!(record.comments_count, row.comments_count);

    let single = get_github_pull_request(&h.database, "1001", "111", now + 1)
        .await
        .unwrap();
    assert_eq!(single.source_branch, row.source_branch);
    assert_eq!(single.target_branch, row.target_branch);
    assert_eq!(single.mergeable, Some(true));
    assert_eq!(single.comments_count, Some(2));
}

// ---------------------------------------------------------------------------
// 0064 — deep detail sync: reviews, discussion, commits, files, CI.
// ---------------------------------------------------------------------------

#[derive(Clone)]
struct FakeDetailApi {
    mergeable: Option<bool>,
    head_sha: Option<String>,
    reviews: Vec<GitHubPullRequestReview>,
    comments: Vec<GitHubIssueComment>,
    review_comments: Vec<GitHubPullRequestReviewComment>,
    commits: Vec<GitHubPullRequestCommit>,
    files: Vec<GitHubPullRequestFile>,
    check_runs: Vec<GitHubPullRequestCheck>,
    commit_statuses: Vec<GitHubPullRequestCheck>,
    deny_checks: bool,
}

impl FakeDetailApi {
    fn standard() -> Self {
        Self {
            mergeable: Some(true),
            head_sha: Some("abc123def".to_string()),
            reviews: vec![GitHubPullRequestReview {
                id: "5001".to_string(),
                author_login: Some("alice".to_string()),
                state: "APPROVED".to_string(),
                body: Some("Looks good".to_string()),
                submitted_at: Some(T0 + 5_000),
                commit_id: Some("abc123def".to_string()),
                html_url: Some(
                    "https://github.com/acme/alpha/pull/7#pullrequestreview-5001".to_string(),
                ),
            }],
            comments: vec![GitHubIssueComment {
                id: "6001".to_string(),
                author_login: Some("bob".to_string()),
                body: "Thanks for the fix".to_string(),
                created_at: Some(T0 + 6_000),
                updated_at: None,
                html_url: Some(
                    "https://github.com/acme/alpha/pull/7#issuecomment-6001".to_string(),
                ),
            }],
            review_comments: vec![GitHubPullRequestReviewComment {
                id: "7001".to_string(),
                review_id: Some("5001".to_string()),
                in_reply_to_id: None,
                author_login: Some("carol".to_string()),
                body: "Nit: rename this variable".to_string(),
                path: Some("src/lib.rs".to_string()),
                line: Some(10),
                created_at: Some(T0 + 7_000),
                updated_at: None,
                html_url: Some("https://github.com/acme/alpha/pull/7#discussion_r7001".to_string()),
            }],
            commits: vec![GitHubPullRequestCommit {
                sha: "abc123def".to_string(),
                message: "Fix bug\n\nLonger body".to_string(),
                author_login: Some("alice".to_string()),
                author_name: Some("Alice".to_string()),
                committed_at: Some(T0 + 4_000),
                html_url: Some("https://github.com/acme/alpha/commit/abc123def".to_string()),
            }],
            files: vec![GitHubPullRequestFile {
                filename: "src/lib.rs".to_string(),
                previous_filename: None,
                status: "modified".to_string(),
                additions: 3,
                deletions: 1,
                changes: 4,
            }],
            check_runs: vec![GitHubPullRequestCheck {
                id: "check-run:1".to_string(),
                kind: "CHECK_RUN".to_string(),
                name: "build".to_string(),
                status: Some("completed".to_string()),
                conclusion: Some("success".to_string()),
                details_url: Some("https://ci.example/check/1".to_string()),
                app_name: Some("GitHub Actions".to_string()),
                started_at: Some(T0 + 1_000),
                completed_at: Some(T0 + 2_000),
            }],
            commit_statuses: vec![GitHubPullRequestCheck {
                id: "status:ci/lint".to_string(),
                kind: "COMMIT_STATUS".to_string(),
                name: "ci/lint".to_string(),
                status: Some("success".to_string()),
                conclusion: None,
                details_url: Some("https://ci.example/lint".to_string()),
                app_name: None,
                started_at: Some(T0 + 1_000),
                completed_at: Some(T0 + 2_000),
            }],
            deny_checks: false,
        }
    }
}

#[async_trait]
impl GitHubPullRequestDetailApi for FakeDetailApi {
    async fn get_pull_request(
        &self,
        _access_token: &str,
        _owner: &str,
        _name: &str,
        _pull_request_number: i64,
    ) -> Result<GitHubPullRequestDetailSnapshot, GitHubDetailFetchError> {
        Ok(GitHubPullRequestDetailSnapshot {
            mergeable: self.mergeable,
            head_sha: self.head_sha.clone(),
        })
    }

    async fn list_reviews(
        &self,
        _access_token: &str,
        _owner: &str,
        _name: &str,
        _pull_request_number: i64,
        _page: u32,
    ) -> Result<GitHubDetailPage<GitHubPullRequestReview>, GitHubDetailFetchError> {
        Ok(GitHubDetailPage {
            items: self.reviews.clone(),
            has_next: false,
        })
    }

    async fn list_conversation_comments(
        &self,
        _access_token: &str,
        _owner: &str,
        _name: &str,
        _pull_request_number: i64,
        _page: u32,
    ) -> Result<GitHubDetailPage<GitHubIssueComment>, GitHubDetailFetchError> {
        Ok(GitHubDetailPage {
            items: self.comments.clone(),
            has_next: false,
        })
    }

    async fn list_review_comments(
        &self,
        _access_token: &str,
        _owner: &str,
        _name: &str,
        _pull_request_number: i64,
        _page: u32,
    ) -> Result<GitHubDetailPage<GitHubPullRequestReviewComment>, GitHubDetailFetchError> {
        Ok(GitHubDetailPage {
            items: self.review_comments.clone(),
            has_next: false,
        })
    }

    async fn list_commits(
        &self,
        _access_token: &str,
        _owner: &str,
        _name: &str,
        _pull_request_number: i64,
        _page: u32,
    ) -> Result<GitHubDetailPage<GitHubPullRequestCommit>, GitHubDetailFetchError> {
        Ok(GitHubDetailPage {
            items: self.commits.clone(),
            has_next: false,
        })
    }

    async fn list_files(
        &self,
        _access_token: &str,
        _owner: &str,
        _name: &str,
        _pull_request_number: i64,
        _page: u32,
    ) -> Result<GitHubDetailPage<GitHubPullRequestFile>, GitHubDetailFetchError> {
        Ok(GitHubDetailPage {
            items: self.files.clone(),
            has_next: false,
        })
    }

    async fn list_check_runs(
        &self,
        _access_token: &str,
        _owner: &str,
        _name: &str,
        _head_sha: &str,
        _page: u32,
    ) -> Result<GitHubDetailPage<GitHubPullRequestCheck>, GitHubDetailFetchError> {
        if self.deny_checks {
            return Err(GitHubDetailFetchError::new(
                GitHubDetailFetchErrorKind::PermissionDenied,
            ));
        }
        Ok(GitHubDetailPage {
            items: self.check_runs.clone(),
            has_next: false,
        })
    }

    async fn get_commit_status(
        &self,
        _access_token: &str,
        _owner: &str,
        _name: &str,
        _head_sha: &str,
    ) -> Result<Vec<GitHubPullRequestCheck>, GitHubDetailFetchError> {
        if self.deny_checks {
            return Err(GitHubDetailFetchError::new(
                GitHubDetailFetchErrorKind::PermissionDenied,
            ));
        }
        Ok(self.commit_statuses.clone())
    }
}

async fn base_synced_pull_request(h: &Harness) -> i64 {
    let now = T0 + 10_000;
    h.add_repo("1001", "acme", "alpha", T0 + 1_000).await;
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![pr("111", 7, "Rich PR", GitHubPullRequestState::Open)],
            Some("etag-rich"),
            false,
        ),
    );
    h.sync(now, &default_policy()).await.unwrap();
    now
}

#[tokio::test]
async fn deep_detail_sync_populates_all_pr_areas_and_list_summaries() {
    let h = Harness::connected().await;
    let base_now = base_synced_pull_request(&h).await;
    let detail_now = base_now + 10_000;
    sync_selected_github_pull_request_details(
        &h.database,
        &h.auth(),
        &FakeDetailApi::standard(),
        detail_now,
    )
    .await
    .unwrap();

    let view = list_github_pull_requests(&h.database, detail_now + 1)
        .await
        .unwrap();
    let row = view.pull_requests.first().expect("PR list row");
    assert_eq!(row.reviews, None);
    assert_eq!(row.comments, None);
    let summary = row.review_summary.clone().expect("review summary");
    assert_eq!(summary.approved, 1);
    let ci = row.ci_summary.clone().expect("CI summary");
    assert_eq!(ci.state, "SUCCESS");
    assert_eq!(ci.success, 2);
    assert_eq!(row.detail_statuses.len(), 7);

    let single = get_github_pull_request(&h.database, "1001", "111", detail_now + 1)
        .await
        .unwrap();
    assert_eq!(single.mergeable, Some(true));
    assert_eq!(single.reviews.as_ref().unwrap().len(), 1);
    assert_eq!(single.comments.as_ref().unwrap().len(), 1);
    assert_eq!(single.review_comments.as_ref().unwrap().len(), 1);
    assert_eq!(single.commits.as_ref().unwrap().len(), 1);
    assert_eq!(single.files.as_ref().unwrap().len(), 1);
    assert_eq!(single.checks.as_ref().unwrap().len(), 2);
    assert_eq!(
        single
            .detail_statuses
            .iter()
            .find(|s| s.area == "CHECKS")
            .unwrap()
            .result,
        SyncResult::Succeeded
    );
}

#[tokio::test]
async fn ci_permission_failure_only_marks_checks_and_preserves_previous_checks() {
    let h = Harness::connected().await;
    let base_now = base_synced_pull_request(&h).await;
    sync_selected_github_pull_request_details(
        &h.database,
        &h.auth(),
        &FakeDetailApi::standard(),
        base_now + 10_000,
    )
    .await
    .unwrap();

    let mut second = FakeDetailApi::standard();
    second.reviews[0].state = "CHANGES_REQUESTED".to_string();
    second.reviews[0].body = Some("One more change".to_string());
    second.deny_checks = true;
    let later = base_now + 20_000;
    sync_selected_github_pull_request_details(&h.database, &h.auth(), &second, later)
        .await
        .unwrap();

    let single = get_github_pull_request(&h.database, "1001", "111", later + 1)
        .await
        .unwrap();
    let checks_status = single
        .detail_statuses
        .iter()
        .find(|status| status.area == "CHECKS")
        .unwrap();
    assert_eq!(checks_status.result, SyncResult::Failed);
    let error = checks_status.error.as_ref().expect("CI permission error");
    assert_eq!(error.code, "github-ci-permission-denied");
    assert!(error.message.contains("Checks: Read"));
    // Old checks are kept, and the other areas still refreshed.
    assert_eq!(single.checks.as_ref().unwrap().len(), 2);
    assert_eq!(single.ci_summary.as_ref().unwrap().state, "SUCCESS");
    assert_eq!(
        single.reviews.as_ref().unwrap()[0].state,
        "CHANGES_REQUESTED"
    );
    assert_eq!(single.review_summary.as_ref().unwrap().changes_requested, 1);
}
