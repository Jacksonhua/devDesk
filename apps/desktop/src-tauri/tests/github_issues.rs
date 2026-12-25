//! 0029 — GitHubIssue read-only sync, stable composite identity, page
//! cursors/ETag confirmations, coverage/health rules, PR filtering and view
//! freshness.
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
    GitHubDetailFetchError, GitHubDetailFetchErrorKind, GitHubDetailPage, GitHubIssueDetailApi,
};
use devdesk_lib::github_detail_sync::sync_selected_github_issue_details;
use devdesk_lib::github_detail_types::GitHubIssueComment;
use devdesk_lib::github_issue::{
    get_github_issue, issue_page_scope_key, issue_page_scope_label, list_github_issues,
    sync_selected_github_issues, GitHubIssueState, GitHubIssueSyncOutcome, GitHubIssueSyncPolicy,
    GitHubIssueView, GitHubIssuesView,
};
use devdesk_lib::github_issue_api::{
    GitHubIssueApi, GitHubIssueFetchError, GitHubIssueFetchErrorKind, GitHubIssuePageFetch,
    GitHubIssueSnapshot,
};
use devdesk_lib::github_issue_repository::{
    GitHubIssuePageState, GitHubIssueRecord, GitHubIssueStore,
};
use devdesk_lib::github_pull_request_repository::GitHubPullRequestStore;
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
const ACCESS: &str = "ghu_issue_snapshot_access_0029";
const REFRESH: &str = "ghr_issue_snapshot_refresh_0029";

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
        device_code: Some("sync-issue-device-code".to_string()),
        user_code: Some("Issue-0029".to_string()),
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
// Fake GitHubIssueApi: scripted per owner/name responses and calls.
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
struct IssueCall {
    token: String,
    owner: String,
    name: String,
    page: u32,
    etag: Option<String>,
}

type IssueFetchResult = Result<GitHubIssuePageFetch, GitHubIssueFetchError>;

#[derive(Default)]
struct FakeIssueApi {
    inner: Mutex<FakeIssueInner>,
}

#[derive(Default)]
struct FakeIssueInner {
    responses: HashMap<String, VecDeque<IssueFetchResult>>,
    calls: Vec<IssueCall>,
}

impl FakeIssueApi {
    fn queue(&self, owner: &str, name: &str, response: IssueFetchResult) {
        self.inner
            .lock()
            .unwrap()
            .responses
            .entry(format!("{owner}/{name}"))
            .or_default()
            .push_back(response);
    }

    fn calls(&self) -> Vec<IssueCall> {
        self.inner.lock().unwrap().calls.clone()
    }

    fn call_count(&self) -> usize {
        self.inner.lock().unwrap().calls.len()
    }

    /// Keep only the calls recorded since `from` (used to inspect one round).
    fn calls_since(&self, from: usize) -> Vec<IssueCall> {
        self.calls().into_iter().skip(from).collect()
    }
}

#[async_trait]
impl GitHubIssueApi for FakeIssueApi {
    async fn list_issues(
        &self,
        access_token: &str,
        owner: &str,
        name: &str,
        page: u32,
        etag: Option<&str>,
    ) -> IssueFetchResult {
        let mut inner = self.inner.lock().unwrap();
        inner.calls.push(IssueCall {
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
                panic!("no scripted Issue response for {key} page={page} etag={etag:?}")
            })
    }
}

// ---------------------------------------------------------------------------
// Snapshot / page helpers.
// ---------------------------------------------------------------------------

fn issue(id: &str, number: i64, title: &str, state: GitHubIssueState) -> GitHubIssueSnapshot {
    GitHubIssueSnapshot {
        issue_id: id.to_string(),
        number,
        title: title.to_string(),
        state,
        html_url: format!("https://github.com/acme/alpha/issues/{number}"),
        author_login: Some("octocat".to_string()),
        source_created_at: Some(1_700_000_000_000),
        source_updated_at: Some(1_700_100_000_000),
        closed_at: (state != GitHubIssueState::Open).then_some(1_700_200_000_000),
        labels: Some(vec!["bug".to_string(), "auth".to_string()]),
        assignees: Some(vec!["alice".to_string()]),
        milestone_title: Some("v1.0".to_string()),
        comments_count: Some(3),
        body: Some("Issue body from GitHub".to_string()),
    }
}

fn minimal_issue(
    id: &str,
    number: i64,
    title: &str,
    state: GitHubIssueState,
) -> GitHubIssueSnapshot {
    GitHubIssueSnapshot {
        issue_id: id.to_string(),
        number,
        title: title.to_string(),
        state,
        html_url: format!("https://github.com/acme/alpha/issues/{number}"),
        author_login: None,
        source_created_at: None,
        source_updated_at: None,
        closed_at: None,
        labels: None,
        assignees: None,
        milestone_title: None,
        comments_count: None,
        body: None,
    }
}

fn ok_page(
    items: Vec<GitHubIssueSnapshot>,
    etag: Option<&str>,
    has_next: bool,
) -> IssueFetchResult {
    Ok(GitHubIssuePageFetch {
        not_modified: false,
        etag: etag.map(str::to_string),
        items,
        has_next,
    })
}

fn not_modified(etag: Option<&str>) -> IssueFetchResult {
    Ok(GitHubIssuePageFetch {
        not_modified: true,
        etag: etag.map(str::to_string),
        items: Vec::new(),
        has_next: false,
    })
}

fn fetch_error(kind: GitHubIssueFetchErrorKind) -> IssueFetchResult {
    Err(GitHubIssueFetchError {
        kind,
        retry_after_seconds: None,
    })
}

fn rate_limited(retry_after_seconds: Option<u64>) -> IssueFetchResult {
    Err(GitHubIssueFetchError {
        kind: GitHubIssueFetchErrorKind::RateLimited,
        retry_after_seconds,
    })
}

fn default_policy() -> GitHubIssueSyncPolicy {
    GitHubIssueSyncPolicy {
        max_attempts: 2,
        retry_backoff_ms: 0,
        max_pages: 50,
    }
}

fn policy_with(max_attempts: u32, max_pages: u32) -> GitHubIssueSyncPolicy {
    GitHubIssueSyncPolicy {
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
    api: FakeIssueApi,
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
            api: FakeIssueApi::default(),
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
        policy: &GitHubIssueSyncPolicy,
    ) -> Result<GitHubIssueSyncOutcome, devdesk_lib::domain::ProjectError> {
        sync_selected_github_issues(&self.database, &self.auth(), &self.api, now, policy).await
    }

    async fn page_states(&self, repository_id: &str) -> Vec<GitHubIssuePageState> {
        GitHubIssueStore::new(self.database.pool())
            .list_page_states(repository_id)
            .await
            .unwrap()
    }

    async fn record(&self, repository_id: &str, issue_id: &str) -> GitHubIssueRecord {
        GitHubIssueStore::new(self.database.pool())
            .get(repository_id, issue_id)
            .await
            .unwrap()
            .unwrap_or_else(|| panic!("Issue {repository_id}/{issue_id} exists"))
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

async fn view_at(harness: &Harness, now: i64) -> GitHubIssuesView {
    list_github_issues(&harness.database, now).await.unwrap()
}

fn coverage<'a>(
    record: &'a SyncRecordView,
    repository_id: &str,
    page: u32,
) -> &'a SyncCoverageView {
    record
        .coverage
        .iter()
        .find(|coverage| coverage.scope_key == issue_page_scope_key(repository_id, page))
        .unwrap_or_else(|| panic!("coverage for repo {repository_id} page {page}"))
}

fn view_for<'a>(
    view: &'a GitHubIssuesView,
    repository_id: &str,
    issue_id: &str,
) -> &'a GitHubIssueView {
    view.issues
        .iter()
        .find(|issue| issue.repository_id == repository_id && issue.issue_id == issue_id)
        .unwrap_or_else(|| panic!("view Issue {repository_id}/{issue_id}"))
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
    let mut authored_closed = issue("501", 1, "Authored closed one", GitHubIssueState::Closed);
    authored_closed.author_login = Some("alice".to_string());
    authored_closed.html_url = "https://github.com/acme/alpha/issues/1".to_string();
    authored_closed.closed_at = Some(1_700_200_000_000);
    let mut closed = issue("502", 2, "Closed one", GitHubIssueState::Closed);
    closed.author_login = None;
    closed.closed_at = Some(1_700_300_000_000);
    let open = issue("503", 3, "Open one", GitHubIssueState::Open);
    let minimal = minimal_issue("504", 4, "Minimal one", GitHubIssueState::Open);

    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![authored_closed, closed, open, minimal],
            Some("etag-alpha-1"),
            false,
        ),
    );
    h.api.queue(
        "acme",
        "beta",
        ok_page(
            vec![issue("601", 1, "Beta one", GitHubIssueState::Open)],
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

    let latest = outcome.view.latest_sync.clone().expect("Issue latest sync");
    assert_eq!(latest.result, SyncResult::Succeeded);
    assert!(latest.error.is_none());
    assert_eq!(latest.coverage.len(), 2);
    assert_eq!(
        latest.coverage[0].scope_key,
        issue_page_scope_key("1001", 1)
    );
    assert_eq!(latest.coverage[0].scope_key, "github_issues:1001:page:1");
    assert_eq!(
        latest.coverage[0].scope_label,
        issue_page_scope_label("acme/alpha", 1)
    );
    assert_eq!(
        latest.coverage[0].scope_label,
        "GitHub Issue · acme/alpha · 第 1 页"
    );
    assert_eq!(
        latest.coverage[1].scope_key,
        issue_page_scope_key("1002", 1)
    );
    assert_eq!(
        latest.coverage[1].scope_label,
        issue_page_scope_label("acme/beta", 1)
    );
    assert_eq!(
        latest.coverage[1].scope_label,
        "GitHub Issue · acme/beta · 第 1 页"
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
            .any(|scope| scope.scope_key.starts_with("github_issues:")),
        "the Source's repository scopes must stay repo-only"
    );

    let authored_closed_row = h.record("1001", "501").await;
    assert_eq!(authored_closed_row.repository_id, "1001");
    assert_eq!(authored_closed_row.issue_id, "501");
    assert_eq!(authored_closed_row.number, 1);
    assert_eq!(authored_closed_row.title, "Authored closed one");
    assert_eq!(authored_closed_row.state, GitHubIssueState::Closed);
    assert_eq!(
        authored_closed_row.html_url,
        "https://github.com/acme/alpha/issues/1"
    );
    assert_eq!(authored_closed_row.author_login.as_deref(), Some("alice"));
    assert_eq!(
        authored_closed_row.source_created_at,
        Some(1_700_000_000_000)
    );
    assert_eq!(
        authored_closed_row.source_updated_at,
        Some(1_700_100_000_000)
    );
    assert_eq!(authored_closed_row.closed_at, Some(1_700_200_000_000));
    assert_eq!(authored_closed_row.first_seen_at, now);
    assert_eq!(authored_closed_row.last_synced_at, now);
    assert_eq!(authored_closed_row.last_confirmed_at, now);
    assert_eq!(
        authored_closed_row.last_confirmed_sync_id.as_deref(),
        Some(latest.id.as_str())
    );
    assert_eq!(authored_closed_row.missing_at, None);

    let closed_row = h.record("1001", "502").await;
    assert_eq!(closed_row.state, GitHubIssueState::Closed);
    assert_eq!(closed_row.author_login, None);
    assert_eq!(closed_row.closed_at, Some(1_700_300_000_000));

    let open_row = h.record("1001", "503").await;
    assert_eq!(open_row.state, GitHubIssueState::Open);
    assert_eq!(open_row.author_login.as_deref(), Some("octocat"));
    assert_eq!(open_row.closed_at, None);

    let minimal_row = h.record("1001", "504").await;
    assert_eq!(minimal_row.state, GitHubIssueState::Open);
    assert_eq!(minimal_row.author_login, None);
    assert_eq!(minimal_row.source_created_at, None);
    assert_eq!(minimal_row.source_updated_at, None);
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
        vec![GitHubIssuePageState {
            repository_id: "1001".to_string(),
            page: 1,
            etag: Some("etag-alpha-1".to_string()),
            issue_ids: vec![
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

    assert_eq!(count(&h, "github_issues").await, 5);
    assert_eq!(
        sqlx::query_scalar::<_, i64>(
            "SELECT COUNT(*) FROM github_issue_pages WHERE repository_id = '1003'"
        )
        .fetch_one(h.database.pool())
        .await
        .unwrap(),
        0
    );
    assert_eq!(
        count(&h, "activity_events").await,
        0,
        "0029 writes no activity"
    );

    let view = view_at(&h, now).await;
    for issue in &view.issues {
        assert!(issue.refreshed_in_latest);
        assert_eq!(issue.freshness, DataFreshness::Fresh);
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
                issue("11", 1, "One", GitHubIssueState::Open),
                issue("12", 2, "Two", GitHubIssueState::Open),
            ],
            Some("etag-p1"),
            true,
        ),
    );
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![issue("13", 3, "Three", GitHubIssueState::Open)],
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
            "github_issues:1001:page:1",
            "github_issues:1001:page:2",
            "github_issues:1001:page:3"
        ]
    );
    assert!(first_sync.coverage.iter().all(|entry| entry.refreshed
        && entry.confirmed_at == Some(now1)
        && entry.reason.is_none()));

    let states = h.page_states("1001").await;
    assert_eq!(states.len(), 3);
    assert_eq!(states[0].etag.as_deref(), Some("etag-p1"));
    assert_eq!(
        states[0].issue_ids,
        vec!["11".to_string(), "12".to_string()]
    );
    assert!(states[0].has_next);
    assert_eq!(states[1].etag.as_deref(), Some("etag-p2"));
    assert_eq!(states[1].issue_ids, vec!["13".to_string()]);
    assert!(states[1].has_next);
    assert_eq!(states[2].etag.as_deref(), Some("etag-p3"));
    assert!(states[2].issue_ids.is_empty());
    assert!(!states[2].has_next);
    assert_eq!(count(&h, "github_issues").await, 3);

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
            .issues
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
    assert_eq!(count(&h, "github_issues").await, 3);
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
    assert_eq!(count(&empty, "github_issues").await, 0);
    let states = empty.page_states("2001").await;
    assert_eq!(states.len(), 1);
    assert!(states[0].issue_ids.is_empty());
    assert!(!states[0].has_next);
    let sync = outcome.view.latest_sync.unwrap();
    assert_eq!(sync.result, SyncResult::Succeeded);
    assert_eq!(sync.coverage.len(), 1);
    assert_eq!(sync.coverage[0].scope_key, "github_issues:2001:page:1");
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
        "github-issue-cursor-missing"
    );
    let entry = coverage(&sync, "1001", 1);
    assert!(!entry.refreshed);
    assert_eq!(entry.confirmed_at, None);
    assert_eq!(
        entry.reason.as_ref().unwrap().code,
        "github-issue-cursor-missing"
    );
    assert_eq!(
        entry.reason.as_ref().unwrap().message,
        "GitHub 返回内容未变化，但本地没有这一页的游标；本次未确认该页。"
    );
    assert!(
        h.page_states("1001").await.is_empty(),
        "a 304 without stored state never creates a cursor"
    );
    assert_eq!(count(&h, "github_issues").await, 0);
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
    use devdesk_lib::github_issue_api::HttpGitHubIssueApi;

    // The issues endpoint returns both Issues and Pull Requests. An element
    // with a non-null `pull_request` is skipped *before* parsing: the second
    // element would fail Issue parsing (id not numeric, state unknown), but it
    // is a PR and must be skipped without becoming Protocol. The third has
    // `pull_request: null` and is a real Issue.
    let body = concat!(
        r#"[{"id":9001,"number":7,"title":"Closed issue","state":"closed","html_url":"https://github.com/acme/alpha/issues/7","user":{"login":"alice"},"draft":false,"created_at":"2020-01-02T03:04:05Z","updated_at":"2021-02-03T04:05:06Z","closed_at":"2022-01-01T00:00:00Z","body":"secret-body-should-be-ignored","labels":[]},"#,
        r#"{"id":"not-an-issue-id","number":-1,"state":"weird","pull_request":{"url":"https://api.github.com/repos/acme/alpha/pulls/70","html_url":"https://github.com/acme/alpha/pull/70"}},"#,
        r#"{"id":9002,"number":8,"title":"Open issue","state":"OPEN","html_url":"https://github.com/acme/alpha/issues/8","user":null,"created_at":null,"pull_request":null},"#,
        r#"{"id":9003,"number":9,"title":"Closed issue without author","state":"closed","html_url":"https://github.com/acme/alpha/issues/9","closed_at":"2022-01-01T00:00:00Z"}]"#
    );
    let long_body = {
        let items: Vec<String> = (0..100)
            .map(|index| {
                if index % 2 == 0 {
                    format!(
                        r#"{{"id":{},"number":{},"title":"PR mask","state":"open","html_url":"https://github.com/acme/alpha/pull/{}","pull_request":{{"url":"https://api.github.com/repos/acme/alpha/pulls/{}"}}}}"#,
                        index + 1,
                        index + 1,
                        index + 1,
                        index + 1
                    )
                } else {
                    format!(
                        r#"{{"id":{},"number":{},"title":"Issue {}","state":"open","html_url":"https://github.com/acme/alpha/issues/{}"}}"#,
                        index + 1,
                        index + 1,
                        index + 1,
                        index + 1
                    )
                }
            })
            .collect();
        format!("[{}]", items.join(","))
    };
    let all_pull_requests = concat!(
        r#"[{"id":9101,"number":71,"title":"PR one","state":"open","html_url":"https://github.com/acme/alpha/pull/71","pull_request":{"url":"https://api.github.com/repos/acme/alpha/pulls/71"}},"#,
        r#"{"id":9102,"number":72,"title":"PR two","state":"closed","html_url":"https://github.com/acme/alpha/pull/72","pull_request":{"url":"https://api.github.com/repos/acme/alpha/pulls/72"}}]"#
    );
    let invalid_time = r#"[{"id":1,"number":1,"title":"t","state":"open","html_url":"https://x/1","created_at":"not-a-time"}]"#;
    let invalid_state =
        r#"[{"id":1,"number":1,"title":"t","state":"weird","html_url":"https://x/1"}]"#;
    let missing_title = r#"[{"id":1,"number":1,"state":"open","html_url":"https://x/1"}]"#;
    let invalid_id = r#"[{"id":0,"number":1,"title":"t","state":"open","html_url":"https://x/1"}]"#;
    let invalid_closed_at = r#"[{"id":1,"number":1,"title":"t","state":"closed","html_url":"https://x/1","closed_at":"not-a-time"}]"#;
    let link_next = "<http://example.invalid/repos/acme/alpha/issues?page=3>; rel=\"next\", <http://example.invalid/repos/acme/alpha/issues?page=9>; rel=\"last\"";
    let responses = vec![
        MockResponse::new(200, body)
            .header("ETag", "W/\"issue-etag-1\"")
            .header("Link", link_next)
            .header("Content-Type", "application/json"),
        MockResponse::new(200, "[]").header("ETag", "W/\"issue-etag-2\""),
        MockResponse::new(200, &long_body),
        MockResponse::new(200, all_pull_requests),
        MockResponse::new(304, "").header("ETag", "W/\"issue-etag-1\""),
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
        MockResponse::new(200, missing_title),
        MockResponse::new(200, invalid_id),
        MockResponse::new(200, invalid_closed_at),
        MockResponse::new(418, "{}"),
    ];
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(serve_mock(listener, responses));
    let api = HttpGitHubIssueApi::with_base(format!("http://{address}")).unwrap();
    let token = "ghu_issue_http_access_0029";

    let first = api
        .list_issues(token, "acme", "alpha", 2, Some("W/\"issue-etag-0\""))
        .await
        .unwrap();
    assert!(!first.not_modified);
    assert_eq!(first.etag.as_deref(), Some("W/\"issue-etag-1\""));
    assert!(first.has_next, "Link rel=next means another page exists");
    assert_eq!(first.items.len(), 3);
    let closed = &first.items[0];
    assert_eq!(closed.issue_id, "9001");
    assert_eq!(closed.number, 7);
    assert_eq!(closed.title, "Closed issue");
    assert_eq!(closed.state, GitHubIssueState::Closed);
    assert_eq!(closed.html_url, "https://github.com/acme/alpha/issues/7");
    assert_eq!(closed.author_login.as_deref(), Some("alice"));
    assert_eq!(closed.source_created_at, Some(1_577_934_245_000));
    assert_eq!(closed.source_updated_at, Some(1_612_325_106_000));
    assert_eq!(closed.closed_at, Some(1_640_995_200_000));
    let open = &first.items[1];
    assert_eq!(open.issue_id, "9002");
    assert_eq!(open.state, GitHubIssueState::Open);
    assert_eq!(open.author_login, None);
    assert_eq!(open.source_created_at, None);
    assert_eq!(open.source_updated_at, None);
    assert_eq!(open.closed_at, None);
    let closed = &first.items[2];
    assert_eq!(closed.issue_id, "9003");
    assert_eq!(closed.title, "Closed issue without author");
    assert_eq!(closed.state, GitHubIssueState::Closed);
    assert_eq!(closed.author_login, None);
    assert_eq!(closed.closed_at, Some(1_640_995_200_000));

    let second = api
        .list_issues(token, "acme", "alpha", 1, None)
        .await
        .unwrap();
    assert!(second.items.is_empty());
    assert_eq!(second.etag.as_deref(), Some("W/\"issue-etag-2\""));
    assert!(
        !second.has_next,
        "missing Link with fewer than 100 items ends pagination"
    );

    let long = api
        .list_issues(token, "acme", "alpha", 1, None)
        .await
        .unwrap();
    assert_eq!(
        long.items.len(),
        50,
        "half of the raw page was Pull Requests and got filtered out"
    );
    assert!(
        long.has_next,
        "missing Link with 100 raw items conservatively continues even after filtering leaves 50"
    );
    assert_eq!(long.etag, None);

    let all_pr = api
        .list_issues(token, "acme", "alpha", 1, None)
        .await
        .unwrap();
    assert!(!all_pr.not_modified);
    assert!(
        all_pr.items.is_empty(),
        "a page containing only Pull Requests is a successful empty Issue page"
    );
    assert!(!all_pr.has_next);
    assert_eq!(all_pr.etag, None);

    let third = api
        .list_issues(token, "acme", "alpha", 2, Some("W/\"issue-etag-1\""))
        .await
        .unwrap();
    assert!(third.not_modified);
    assert!(third.items.is_empty());
    assert!(!third.has_next);
    assert_eq!(third.etag.as_deref(), Some("W/\"issue-etag-1\""));

    let cases = [
        (GitHubIssueFetchErrorKind::Unauthorized, None),
        (GitHubIssueFetchErrorKind::RateLimited, None),
        (GitHubIssueFetchErrorKind::PermissionDenied, None),
        (GitHubIssueFetchErrorKind::RateLimited, Some(9)),
        (GitHubIssueFetchErrorKind::NotFound, None),
        (GitHubIssueFetchErrorKind::RateLimited, Some(17)),
        (GitHubIssueFetchErrorKind::RateLimited, None),
        (GitHubIssueFetchErrorKind::Server, Some(3)),
        (GitHubIssueFetchErrorKind::Protocol, None),
        (GitHubIssueFetchErrorKind::Protocol, None),
        (GitHubIssueFetchErrorKind::Protocol, None),
        (GitHubIssueFetchErrorKind::Protocol, None),
        (GitHubIssueFetchErrorKind::Protocol, None),
        (GitHubIssueFetchErrorKind::Protocol, None),
    ];
    for (kind, retry_after) in cases {
        let error = api
            .list_issues(token, "acme", "alpha", 1, None)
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
    assert_eq!(heads.len(), 19);
    for head in &heads {
        let lower = head.to_lowercase();
        assert!(
            head.starts_with("GET /repos/acme/alpha/issues?"),
            "GET-only client: {head}"
        );
        assert!(lower.contains("authorization: bearer ghu_issue_http_access_0029"));
        assert!(lower.contains("accept: application/vnd.github+json"));
        assert!(lower.contains("user-agent: devdesk/"));
    }
    assert!(
        heads[0].starts_with(
            "GET /repos/acme/alpha/issues?state=all&per_page=100&page=2&sort=created&direction=asc HTTP/1.1"
        ),
        "unexpected request line: {}",
        heads[0]
    );
    assert!(heads[0]
        .to_lowercase()
        .contains("if-none-match: w/\"issue-etag-0\""));
    assert!(!heads[1].to_lowercase().contains("if-none-match"));
    assert!(heads[1].contains("page=1"));
    assert!(heads[4]
        .to_lowercase()
        .contains("if-none-match: w/\"issue-etag-1\""));
    for head in &heads[5..] {
        assert!(!head.to_lowercase().contains("if-none-match"));
    }
}

#[tokio::test]
async fn http_client_encodes_path_segments_and_maps_network_errors() {
    use devdesk_lib::github_issue_api::HttpGitHubIssueApi;

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(serve_mock(listener, vec![MockResponse::new(404, "{}")]));
    let api = HttpGitHubIssueApi::with_base(format!("http://{address}")).unwrap();
    let error = api
        .list_issues("token-encode-0029", "we/ird", "na me", 1, None)
        .await
        .unwrap_err();
    assert_eq!(error.kind, GitHubIssueFetchErrorKind::NotFound);
    assert!(!format!("{error:?}").contains("token-encode-0029"));
    let heads = server.await.unwrap();
    assert!(
        heads[0].starts_with(
            "GET /repos/we%2Fird/na%20me/issues?state=all&per_page=100&page=1&sort=created&direction=asc HTTP/1.1"
        ),
        "unexpected request path: {}",
        heads[0]
    );

    // page 0 is invalid and must never issue a request.
    let error = api
        .list_issues("token-encode-0029", "acme", "alpha", 0, None)
        .await
        .unwrap_err();
    assert_eq!(error.kind, GitHubIssueFetchErrorKind::Protocol);

    // A port with no listener maps to Network, never Protocol.
    let closed = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let closed_address = closed.local_addr().unwrap();
    drop(closed);
    let offline = HttpGitHubIssueApi::with_base(format!("http://{closed_address}")).unwrap();
    let error = offline
        .list_issues("token-encode-0029", "acme", "alpha", 1, None)
        .await
        .unwrap_err();
    assert_eq!(error.kind, GitHubIssueFetchErrorKind::Network);
    assert!(error.retry_after_seconds.is_none());
}

#[tokio::test]
async fn issue_sync_over_http_filters_pull_requests_before_storage() {
    use devdesk_lib::github_issue_api::HttpGitHubIssueApi;

    let h = Harness::connected().await;
    h.add_repo("1001", "acme", "alpha", T0 + 2_000).await;
    let now = T0 + 10_000;

    // Page 1 mixes a real Issue (`pull_request: null`), a Pull Request (with a
    // non-null `pull_request` object and PR-only draft/merged_at fields), and a
    // second real Issue with no `pull_request` key at all. Page 2 is all PRs.
    let page_one = concat!(
        r#"[{"id":8001,"number":1,"title":"Real issue one","state":"open","html_url":"https://github.com/acme/alpha/issues/1","user":{"login":"alice"},"created_at":"2020-01-02T03:04:05Z","updated_at":"2021-02-03T04:05:06Z","pull_request":null},"#,
        r#"{"id":8101,"number":2,"title":"PR masquerading as an issue","state":"closed","html_url":"https://github.com/acme/alpha/pull/2","draft":true,"merged_at":"2022-01-01T00:00:00Z","pull_request":{"url":"https://api.github.com/repos/acme/alpha/pulls/2","html_url":"https://github.com/acme/alpha/pull/2"}},"#,
        r#"{"id":8002,"number":3,"title":"Real issue two","state":"CLOSED","html_url":"https://github.com/acme/alpha/issues/3","closed_at":"2022-01-01T00:00:00Z"}]"#
    );
    let page_two = r#"[{"id":8102,"number":4,"title":"Another pull request","state":"open","html_url":"https://github.com/acme/alpha/pull/4","pull_request":{"url":"https://api.github.com/repos/acme/alpha/pulls/4"}}]"#;
    let responses = vec![
        MockResponse::new(200, page_one)
            .header("ETag", "\"issue-e2e-1\"")
            .header(
                "Link",
                "<http://example.invalid/repos/acme/alpha/issues?page=2>; rel=\"next\", \
                 <http://example.invalid/repos/acme/alpha/issues?page=2>; rel=\"last\"",
            ),
        MockResponse::new(200, page_two).header("ETag", "\"issue-e2e-2\""),
    ];
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(serve_mock(listener, responses));
    let api = HttpGitHubIssueApi::with_base(format!("http://{address}")).unwrap();

    let outcome = sync_selected_github_issues(&h.database, &h.auth(), &api, now, &default_policy())
        .await
        .unwrap();
    assert_eq!(outcome.refreshed_pages, 2);
    assert_eq!(outcome.failed_pages, 0);
    let sync = outcome.view.latest_sync.clone().unwrap();
    assert_eq!(sync.result, SyncResult::Succeeded);
    assert_eq!(sync.coverage.len(), 2);
    assert!(sync.coverage.iter().all(|entry| entry.refreshed));
    assert_eq!(sync.coverage[0].scope_key, "github_issues:1001:page:1");
    assert_eq!(sync.coverage[1].scope_key, "github_issues:1001:page:2");

    assert_eq!(count(&h, "github_issues").await, 2);
    assert_eq!(count(&h, "github_pull_requests").await, 0);
    assert_eq!(count(&h, "github_pull_request_pages").await, 0);
    assert_eq!(count(&h, "activity_events").await, 0);
    let first = h.record("1001", "8001").await;
    assert_eq!(first.title, "Real issue one");
    assert_eq!(first.state, GitHubIssueState::Open);
    assert_eq!(first.author_login.as_deref(), Some("alice"));
    let second = h.record("1001", "8002").await;
    assert_eq!(second.title, "Real issue two");
    assert_eq!(second.state, GitHubIssueState::Closed);
    assert_eq!(second.closed_at, Some(1_640_995_200_000));
    assert!(GitHubIssueStore::new(h.database.pool())
        .get("1001", "8101")
        .await
        .unwrap()
        .is_none());
    assert!(GitHubIssueStore::new(h.database.pool())
        .get("1001", "8102")
        .await
        .unwrap()
        .is_none());
    let view = view_at(&h, now).await;
    assert_eq!(view.issues.len(), 2);
    assert!(view
        .issues
        .iter()
        .all(|issue| !issue.title.contains("PR") && !issue.title.contains("pull request")));

    // Page state membership only ever contains Issues, never PR ids; an
    // all-PR page is still a successful, confirmed empty Issue page.
    let states = h.page_states("1001").await;
    assert_eq!(states.len(), 2);
    assert_eq!(states[0].etag.as_deref(), Some("\"issue-e2e-1\""));
    assert_eq!(
        states[0].issue_ids,
        vec!["8001".to_string(), "8002".to_string()]
    );
    assert!(states[0].has_next);
    assert_eq!(states[0].last_confirmed_at, now);
    assert_eq!(states[1].etag.as_deref(), Some("\"issue-e2e-2\""));
    assert!(states[1].issue_ids.is_empty());
    assert!(!states[1].has_next);
    assert_eq!(states[1].last_confirmed_at, now);

    let heads = server.await.unwrap();
    assert_eq!(heads.len(), 2);
    assert!(heads[0].starts_with(
        "GET /repos/acme/alpha/issues?state=all&per_page=100&page=1&sort=created&direction=asc HTTP/1.1"
    ));
    assert!(heads[1].starts_with(
        "GET /repos/acme/alpha/issues?state=all&per_page=100&page=2&sort=created&direction=asc HTTP/1.1"
    ));
    for head in &heads {
        let lower = head.to_lowercase();
        assert!(lower.contains(&format!("authorization: bearer {}", ACCESS.to_lowercase())));
        assert!(
            !lower.contains("if-none-match"),
            "first run sends no conditional header"
        );
    }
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
                issue("21", 1, "A one", GitHubIssueState::Open),
                issue("22", 2, "B one", GitHubIssueState::Open),
            ],
            Some("etag-1-old"),
            true,
        ),
    );
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![issue("23", 3, "C one", GitHubIssueState::Open)],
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
            vec![issue("21", 1, "A two", GitHubIssueState::Closed)],
            Some("etag-1-new"),
            true,
        ),
    );
    h.api.queue(
        "acme",
        "alpha",
        fetch_error(GitHubIssueFetchErrorKind::Server),
    );
    h.api.queue(
        "acme",
        "alpha",
        fetch_error(GitHubIssueFetchErrorKind::Server),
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
    assert_eq!(page2.scope_label, "GitHub Issue · acme/alpha · 第 2 页");

    let a = h.record("1001", "21").await;
    assert_eq!(a.title, "A two");
    assert_eq!(a.state, GitHubIssueState::Closed);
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
    assert_eq!(states[0].issue_ids, vec!["21".to_string()]);
    assert_eq!(states[0].last_confirmed_at, now2);
    assert_eq!(states[1].etag.as_deref(), Some("etag-2-old"));
    assert_eq!(states[1].issue_ids, vec!["23".to_string()]);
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
            vec![issue("23", 3, "C two", GitHubIssueState::Closed)],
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
    assert_eq!(c.state, GitHubIssueState::Closed);
    assert_eq!(c.last_synced_at, now3);
    assert_eq!(c.last_confirmed_at, now3);
    let b = h.record("1001", "22").await;
    assert_eq!(b.missing_at, Some(now3), "complete enumeration now omits B");
    assert_eq!(
        b.last_confirmed_at, now1,
        "missing marking never moves confirmation"
    );
    assert_eq!(count(&h, "github_issues").await, 3, "no duplicate rows");
    let states = h.page_states("1001").await;
    assert_eq!(states[1].etag.as_deref(), Some("etag-2-new"));
    assert_eq!(states[1].last_confirmed_at, now3);
    assert_eq!(states[1].issue_ids, vec!["23".to_string()]);
    let view = view_at(&h, now3).await;
    assert_eq!(view.issues.len(), 3);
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
            vec![issue("31", 1, "Alpha one", GitHubIssueState::Open)],
            Some("etag-a"),
            false,
        ),
    );
    h.api.queue(
        "acme",
        "beta",
        ok_page(
            vec![issue("41", 1, "Beta one", GitHubIssueState::Open)],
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
        fetch_error(GitHubIssueFetchErrorKind::NotFound),
    );
    h.api.queue(
        "acme",
        "beta",
        fetch_error(GitHubIssueFetchErrorKind::PermissionDenied),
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
    assert_eq!(states[0].issue_ids, vec!["31".to_string()]);
    let states = h.page_states("1002").await;
    assert_eq!(states[0].etag.as_deref(), Some("etag-b"));
    assert_eq!(states[0].last_confirmed_at, now1);

    // Freshness inside the TTL is still FRESH after a failure; only past TTL is STALE.
    assert_eq!(
        view_at(&h, now1 + GITHUB_TTL_MS).await.issues[0].freshness,
        DataFreshness::Fresh
    );
    assert_eq!(
        view_at(&h, now1 + GITHUB_TTL_MS + 1).await.issues[0].freshness,
        DataFreshness::Stale
    );
    let view = view_at(&h, now2).await;
    assert_eq!(view.issues[0].freshness, DataFreshness::Fresh);
    assert!(!view.issues[0].refreshed_in_latest);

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
        fetch_error(GitHubIssueFetchErrorKind::NotFound),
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
        fetch_error(GitHubIssueFetchErrorKind::PermissionDenied),
    );
    h.api.queue(
        "acme",
        "beta",
        ok_page(
            vec![issue("42", 1, "Beta one", GitHubIssueState::Open)],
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
            vec![issue("51", 1, "Alpha one", GitHubIssueState::Open)],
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
    assert_eq!(remaining.scope_key, "github_issues:1002:page:1");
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
            vec![issue("52", 2, "Alpha two", GitHubIssueState::Open)],
            Some("etag-a2"),
            false,
        ),
    );
    h.api.queue(
        "acme",
        "beta",
        ok_page(
            vec![issue("61", 1, "Beta one", GitHubIssueState::Open)],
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
    assert_eq!(view.issues.len(), 3);
    assert!(view.issues.iter().all(|issue| issue.refreshed_in_latest));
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
            vec![issue("71", 1, "Alpha one", GitHubIssueState::Open)],
            Some("etag-a1"),
            false,
        ),
    );
    h.api.queue(
        "acme",
        "beta",
        ok_page(
            vec![issue("81", 1, "Beta one", GitHubIssueState::Open)],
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
            vec![issue("71", 1, "Alpha changed", GitHubIssueState::Closed)],
            Some("etag-a2"),
            true,
        ),
    );
    h.api.queue(
        "acme",
        "alpha",
        fetch_error(GitHubIssueFetchErrorKind::Unauthorized),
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
    // the failed/remaining coverage is part of the latest Issue sync record.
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
    assert_eq!(a.state, GitHubIssueState::Closed);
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
    assert_eq!(count(&h, "github_issues").await, 2);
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
        fetch_error(GitHubIssueFetchErrorKind::Unauthorized),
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
    assert_eq!(count(&h, "github_issues").await, 0);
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
    assert_eq!(latest.coverage[0].scope_key, "github_issues:1001:page:1");
    assert_eq!(latest.coverage[1].scope_key, "github_issues:1002:page:1");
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
        fetch_error(GitHubIssueFetchErrorKind::Server),
    );
    h.api.queue(
        "acme",
        "alpha",
        fetch_error(GitHubIssueFetchErrorKind::Server),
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
        fetch_error(GitHubIssueFetchErrorKind::Network),
    );
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![issue("91", 1, "First", GitHubIssueState::Open)],
            Some("etag-1"),
            false,
        ),
    );
    let outcome = h.sync(T0 + 20_000, &default_policy()).await.unwrap();
    assert_eq!(h.api.call_count() - calls_before, 2);
    assert_eq!(outcome.refreshed_pages, 1);
    assert_eq!(outcome.failed_pages, 0);
    assert_eq!(count(&h, "github_issues").await, 1);
    assert_eq!(h.record("1001", "91").await.title, "First");

    // Server on the first attempt, success on the second: the snapshot is saved once.
    let calls_before = h.api.call_count();
    h.api.queue(
        "acme",
        "alpha",
        fetch_error(GitHubIssueFetchErrorKind::Server),
    );
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![issue("91", 1, "Second", GitHubIssueState::Open)],
            Some("etag-2"),
            false,
        ),
    );
    let outcome = h.sync(T0 + 30_000, &default_policy()).await.unwrap();
    assert_eq!(h.api.call_count() - calls_before, 2);
    assert_eq!(outcome.refreshed_pages, 1);
    assert_eq!(h.record("1001", "91").await.title, "Second");
    assert_eq!(count(&h, "github_issues").await, 1);
    // The retry saved the snapshot once, and that existing Issue's title change
    // is now one evidence-backed "detected" update (no strict source time).
    let events = activities(&h).await;
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].event_type, "GITHUB_ISSUE_UPDATED");
    assert_eq!(events[0].occurred_at, None);
    assert_eq!(events[0].time_source, None);
    assert_eq!(events[0].collected_at, T0 + 30_000);
    assert_eq!(events[0].title, "Issue acme/alpha #1 已更新：Second");
    let payload: serde_json::Value =
        serde_json::from_str(events[0].payload_json.as_deref().unwrap()).unwrap();
    assert_eq!(payload["changed"], serde_json::json!(["title"]));

    // max_attempts=0 still performs exactly one attempt.
    let calls_before = h.api.call_count();
    h.api.queue(
        "acme",
        "alpha",
        fetch_error(GitHubIssueFetchErrorKind::Server),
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
            GitHubIssueFetchErrorKind::RateLimited,
            "github-rate-limited",
        ),
        (
            GitHubIssueFetchErrorKind::PermissionDenied,
            "github-permission-denied",
        ),
        (
            GitHubIssueFetchErrorKind::NotFound,
            "github-repository-not-found",
        ),
        (GitHubIssueFetchErrorKind::Protocol, "github-protocol-error"),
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
        fetch_error(GitHubIssueFetchErrorKind::Unauthorized),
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
                issue("101", 1, "A", GitHubIssueState::Open),
                issue("102", 2, "B", GitHubIssueState::Open),
            ],
            Some("etag-p1"),
            true,
        ),
    );
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![issue("103", 3, "C", GitHubIssueState::Open)],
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
            vec![issue("101", 1, "A", GitHubIssueState::Open)],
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
        "github-issue-pagination-limit"
    );
    assert_eq!(
        limit.reason.as_ref().unwrap().message,
        "已达到单次同步的分页上限（最多 1 页），仍有后续 Issue 未覆盖。"
    );
    assert_eq!(limit.scope_label, "GitHub Issue · acme/alpha · 第 2 页");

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
    assert_eq!(states[0].issue_ids, vec!["101".to_string()]);
    assert!(states[0].has_next);
    assert_eq!(states[0].last_confirmed_at, now1 + 10_000);
    assert_eq!(states[1].etag.as_deref(), Some("etag-p2"));
    assert_eq!(states[1].issue_ids, vec!["103".to_string()]);
    assert_eq!(states[1].last_confirmed_at, now1);
    assert_eq!(
        view_at(&h, now2)
            .await
            .issues
            .iter()
            .map(|issue| issue.missing_at)
            .collect::<Vec<_>>(),
        vec![None, None, None]
    );
    // Freshness still follows each Issue's own last_confirmed_at (still inside TTL
    // here; past TTL becomes STALE) and is not changed by the page limit itself.
    assert!(view_at(&h, now2)
        .await
        .issues
        .iter()
        .all(|issue| issue.freshness == DataFreshness::Fresh));
    assert_eq!(
        view_at(&h, now1 + GITHUB_TTL_MS + 1).await.issues[1].freshness,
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
        "github-issue-pagination-limit"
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
                issue("111", 1, "A", GitHubIssueState::Open),
                issue("112", 2, "B one", GitHubIssueState::Open),
            ],
            Some("etag-p1"),
            true,
        ),
    );
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![issue("113", 3, "C", GitHubIssueState::Open)],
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
            vec![issue("111", 1, "A", GitHubIssueState::Open)],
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
    assert_eq!(view.issues.len(), 3, "missing rows stay visible");
    assert_eq!(view_for(&view, "1001", "112").missing_at, Some(now2));
    assert!(!view_for(&view, "1001", "112").refreshed_in_latest);
    assert_eq!(view_for(&view, "1001", "111").missing_at, None);
    assert!(view_for(&view, "1001", "111").refreshed_in_latest);
    let got_missing = get_github_issue(&h.database, "1001", "112", now2)
        .await
        .unwrap();
    assert_eq!(got_missing.missing_at, Some(now2));
    assert_eq!(got_missing.title, "B one");

    // Simulate a previously missing Issue that is still a stored member; a 304
    // confirmation must NOT clear its missing_at.
    sqlx::query(
        "UPDATE github_issues SET missing_at = ? WHERE repository_id = '1001' AND issue_id = '111'",
    )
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
            vec![issue("111", 1, "A four", GitHubIssueState::Open)],
            Some("etag-p1c"),
            true,
        ),
    );
    h.api.queue(
        "acme",
        "alpha",
        fetch_error(GitHubIssueFetchErrorKind::Server),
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
            vec![issue("112", 2, "B two", GitHubIssueState::Closed)],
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
    assert_eq!(b.state, GitHubIssueState::Closed);
    assert_eq!(b.first_seen_at, now1, "returning Issue keeps first_seen_at");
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
    assert_eq!(count(&h, "github_issues").await, 3);
    let states = h.page_states("1001").await;
    assert_eq!(states.len(), 2);
    assert_eq!(states[1].etag.as_deref(), Some("etag-p2b"));
    assert_eq!(states[1].issue_ids, vec!["112".to_string()]);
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
async fn same_issue_number_in_two_repositories_is_not_collapsed() {
    let h = Harness::connected().await;
    h.add_repo("1001", "acme", "alpha", T0 + 2_000).await;
    h.add_repo("1002", "acme", "beta", T0 + 2_000).await;
    let now = T0 + 10_000;
    // Seed a PR row (same repository, same number 7 and same numeric id text
    // as the Issue in beta) to prove Issue sync never touches PR tables.
    sqlx::query(
        "INSERT INTO github_pull_requests \
         (repository_id, pull_request_id, number, title, state, html_url, author_login, draft, \
          source_created_at, source_updated_at, merged_at, closed_at, first_seen_at, \
          last_synced_at, last_confirmed_at, last_confirmed_sync_id, missing_at) \
         VALUES ('1001', '700', 7, 'PR untouched', 'MERGED', \
                 'https://github.com/acme/alpha/pull/7', 'octocat', 0, 1700, 1800, 1900, 2000, \
                 3000, 4000, 5000, 'pr-sync-1', NULL)",
    )
    .execute(h.database.pool())
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO github_pull_request_pages \
         (repository_id, page, etag, pull_request_ids, has_next, last_confirmed_at) \
         VALUES ('1001', 1, 'pr-etag', '[\"700\"]', 0, 5000)",
    )
    .execute(h.database.pool())
    .await
    .unwrap();
    let pr_before = GitHubPullRequestStore::new(h.database.pool())
        .get("1001", "700")
        .await
        .unwrap()
        .unwrap();
    let pr_page_before = GitHubPullRequestStore::new(h.database.pool())
        .get_page_state("1001", 1)
        .await
        .unwrap()
        .unwrap();
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![issue("500", 7, "Alpha seven", GitHubIssueState::Open)],
            Some("ea"),
            false,
        ),
    );
    h.api.queue(
        "acme",
        "beta",
        ok_page(
            vec![issue("700", 7, "Beta seven", GitHubIssueState::Open)],
            Some("eb"),
            false,
        ),
    );
    let outcome = h.sync(now, &default_policy()).await.unwrap();
    assert_eq!(outcome.refreshed_pages, 2);
    assert_eq!(count(&h, "github_issues").await, 2);
    assert_eq!(
        h.api.call_count(),
        2,
        "only the issues list endpoint is used"
    );

    // Composite identity: the same number=7 exists twice; ids are per repo.
    let alpha = h.record("1001", "500").await;
    let beta = h.record("1002", "700").await;
    assert_eq!(alpha.number, 7);
    assert_eq!(beta.number, 7);
    assert_eq!(alpha.title, "Alpha seven");
    assert_eq!(beta.title, "Beta seven");
    assert_eq!(h.record("1001", "500").await.repository_id, "1001");
    // A issue_id from one repo must not resolve in the other.
    assert!(GitHubIssueStore::new(h.database.pool())
        .get("1001", "700")
        .await
        .unwrap()
        .is_none());
    assert!(GitHubIssueStore::new(h.database.pool())
        .get("1002", "500")
        .await
        .unwrap()
        .is_none());

    let got = get_github_issue(&h.database, "1002", "700", now)
        .await
        .unwrap();
    assert_eq!(got.title, "Beta seven");
    assert_eq!(got.repository_full_name, "acme/beta");
    let error = get_github_issue(&h.database, "1001", "700", now)
        .await
        .unwrap_err();
    assert_eq!(error.code, "github-issue-not-found");
    assert_eq!(error.message, "找不到这个已同步的 GitHub Issue。");
    let error = get_github_issue(&h.database, "9999", "700", now)
        .await
        .unwrap_err();
    assert_eq!(error.code, "github-issue-not-found");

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
    let got = get_github_issue(&h.database, "1001", "500", now)
        .await
        .unwrap();
    assert_eq!(got.repository_full_name, "new-org/renamed-alpha");

    // PR rows and PR page cursors are byte-for-byte unchanged by Issue sync
    // (count and every field); this unchanged first-import scenario emits no
    // ActivityEvent either.
    assert_eq!(count(&h, "activity_events").await, 0);
    assert_eq!(count(&h, "github_issues").await, 2);
    assert_eq!(count(&h, "github_issue_pages").await, 2);
    assert_eq!(count(&h, "github_pull_requests").await, 1);
    assert_eq!(count(&h, "github_pull_request_pages").await, 1);
    let pr_after = GitHubPullRequestStore::new(h.database.pool())
        .get("1001", "700")
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        pr_after.0, pr_before.0,
        "every stored PR column is unchanged"
    );
    assert_eq!(pr_before.1, "acme/alpha");
    assert_eq!(
        pr_after.1, "new-org/renamed-alpha",
        "the PR view's repository name follows the current github_repos row"
    );
    let pr_page_after = GitHubPullRequestStore::new(h.database.pool())
        .get_page_state("1001", 1)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(pr_page_after, pr_page_before);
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
                issue("121", 1, "A one", GitHubIssueState::Open),
                issue("122", 2, "B one", GitHubIssueState::Open),
            ],
            Some("etag-1"),
            true,
        ),
    );
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![issue("123", 3, "C one", GitHubIssueState::Open)],
            Some("etag-2"),
            false,
        ),
    );
    let first = h.sync(now1, &default_policy()).await.unwrap();
    let first_sync = first.view.latest_sync.clone().unwrap();
    assert_eq!(first_sync.result, SyncResult::Succeeded);
    let records_before = github_sync_record_count(&h).await;
    let coverage_before = github_coverage_count(&h).await;
    let issue_count_before = count(&h, "github_issues").await;

    // Make the second coverage insert of any Issue-scope batch abort. Because
    // `insert_sync_in` runs before any snapshot/cursor/health write, this
    // trigger fires before repository writes are attempted: this test proves
    // the SyncRecord/coverage rows themselves roll back. The two following
    // tests abort later (after page/confirmation writes) to prove the snapshot,
    // page-state, confirmation, missing and health rollback.
    sqlx::query(
        "CREATE TRIGGER fail_second_issue_coverage \
         BEFORE INSERT ON source_sync_coverage \
         WHEN NEW.position = 1 AND NEW.scope_key LIKE 'github_issues:%' \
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
            vec![issue("121", 1, "A changed", GitHubIssueState::Closed)],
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
    assert_eq!(a.state, GitHubIssueState::Open);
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
        states[0].issue_ids,
        vec!["121".to_string(), "122".to_string()]
    );
    assert_eq!(states[0].last_confirmed_at, now1);
    assert_eq!(states[1].etag.as_deref(), Some("etag-2"));
    assert_eq!(states[1].last_confirmed_at, now1);
    assert_eq!(github_sync_record_count(&h).await, records_before);
    assert_eq!(github_coverage_count(&h).await, coverage_before);
    assert_eq!(count(&h, "github_issues").await, issue_count_before);
    assert_eq!(
        source_health(&h, now2).await,
        (SourceHealthStatus::Available, None)
    );
    let view = view_at(&h, now2).await;
    assert_eq!(view.latest_sync.as_ref().unwrap().id, first_sync.id);

    // Removing the trigger lets the same batch succeed, proving no partial writes.
    sqlx::query("DROP TRIGGER fail_second_issue_coverage")
        .execute(h.database.pool())
        .await
        .unwrap();
    let now3 = T0 + 30_000;
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![issue("121", 1, "A changed", GitHubIssueState::Closed)],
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
    assert_eq!(a.state, GitHubIssueState::Closed);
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
    assert_eq!(states[0].issue_ids, vec!["121".to_string()]);
    assert_eq!(states[0].last_confirmed_at, now3);
    assert_eq!(states[1].last_confirmed_at, now3);
    assert_eq!(count(&h, "github_issues").await, issue_count_before);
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
                issue("211", 1, "A one", GitHubIssueState::Open),
                issue("212", 2, "B one", GitHubIssueState::Open),
            ],
            Some("a1-old"),
            true,
        ),
    );
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![issue("213", 3, "C one", GitHubIssueState::Open)],
            Some("a2-old"),
            false,
        ),
    );
    h.api.queue(
        "acme",
        "beta",
        ok_page(
            vec![issue("221", 1, "D one", GitHubIssueState::Open)],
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
    // already inserted the sync/coverage rows, upserted page 1's changed Issue
    // snapshot and page 1's new ETag/membership/last_confirmed, and upserted
    // page 2's changed Issue item — all of those must be rolled back.
    sqlx::query(
        "CREATE TRIGGER fail_second_page_state \
         BEFORE UPDATE ON github_issue_pages \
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
            vec![issue("211", 1, "A changed", GitHubIssueState::Closed)],
            Some("a1-new"),
            true,
        ),
    );
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![issue("213", 3, "C changed", GitHubIssueState::Open)],
            Some("a2-new"),
            false,
        ),
    );
    h.api.queue(
        "acme",
        "beta",
        ok_page(
            vec![issue("221", 1, "D changed", GitHubIssueState::Open)],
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
    assert_eq!(a.state, GitHubIssueState::Open);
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
        states[0].issue_ids,
        vec!["211".to_string(), "212".to_string()]
    );
    assert_eq!(states[0].last_confirmed_at, now1);
    assert!(states[0].has_next);
    assert_eq!(states[1].etag.as_deref(), Some("a2-old"));
    assert_eq!(states[1].issue_ids, vec!["213".to_string()]);
    assert_eq!(states[1].last_confirmed_at, now1);
    assert!(!states[1].has_next);
    let beta_states = h.page_states("1002").await;
    assert_eq!(beta_states[0].etag.as_deref(), Some("b1-old"));
    assert_eq!(beta_states[0].last_confirmed_at, now1);

    assert_eq!(github_sync_record_count(&h).await, records_before);
    assert_eq!(github_coverage_count(&h).await, coverage_before);
    assert_eq!(count(&h, "github_issues").await, 4);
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
            vec![issue("211", 1, "A changed", GitHubIssueState::Closed)],
            Some("a1-new"),
            true,
        ),
    );
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![issue("213", 3, "C changed", GitHubIssueState::Open)],
            Some("a2-new"),
            false,
        ),
    );
    h.api.queue(
        "acme",
        "beta",
        ok_page(
            vec![issue("221", 1, "D changed", GitHubIssueState::Open)],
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
    assert_eq!(a.state, GitHubIssueState::Closed);
    assert_eq!(a.last_synced_at, now3);
    assert_eq!(a.last_confirmed_at, now3);
    assert_eq!(h.record("1001", "213").await.title, "C changed");
    assert_eq!(h.record("1002", "221").await.title, "D changed");
    let b = h.record("1001", "212").await;
    assert_eq!(b.missing_at, Some(now3));
    assert_eq!(b.last_confirmed_at, now1);
    let states = h.page_states("1001").await;
    assert_eq!(states[0].etag.as_deref(), Some("a1-new"));
    assert_eq!(states[0].issue_ids, vec!["211".to_string()]);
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
                issue("231", 1, "A one", GitHubIssueState::Open),
                issue("232", 2, "B one", GitHubIssueState::Open),
            ],
            Some("p1-old"),
            true,
        ),
    );
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![issue("233", 3, "C one", GitHubIssueState::Open)],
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
        states[0].issue_ids,
        vec!["231".to_string(), "232".to_string()]
    );
    assert!(states[0].has_next);
    assert_eq!(states[0].last_confirmed_at, now1);
    assert_eq!(states[1].etag.as_deref(), Some("p2-old"));
    assert_eq!(states[1].issue_ids, vec!["233".to_string()]);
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
                issue("241", 1, "A one", GitHubIssueState::Open),
                issue("242", 2, "B one", GitHubIssueState::Open),
            ],
            Some("a1"),
            true,
        ),
    );
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![issue("243", 3, "C one", GitHubIssueState::Open)],
            Some("a2"),
            false,
        ),
    );
    h.api.queue(
        "acme",
        "beta",
        ok_page(
            vec![issue("251", 1, "D one", GitHubIssueState::Open)],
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
            vec![issue("241", 1, "A two", GitHubIssueState::Open)],
            Some("a1-new"),
            false,
        ),
    );
    h.api.queue(
        "acme",
        "beta",
        fetch_error(GitHubIssueFetchErrorKind::NotFound),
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
    assert_eq!(alpha_states[0].issue_ids, vec!["241".to_string()]);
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
    assert_eq!(beta_states[0].issue_ids, vec!["251".to_string()]);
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
async fn view_freshness_paths_and_issue_latest_sync_isolation() {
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
                issue("131", 5, "Alpha five", GitHubIssueState::Open),
                issue("132", 3, "Alpha three", GitHubIssueState::Closed),
            ],
            Some("ea"),
            false,
        ),
    );
    h.api.queue(
        "Beta",
        "zeta",
        ok_page(
            vec![issue("141", 5, "Beta five", GitHubIssueState::Open)],
            Some("eb"),
            false,
        ),
    );
    let outcome = h.sync(now1, &default_policy()).await.unwrap();
    assert_eq!(outcome.refreshed_pages, 2);
    let mut issue_sync = outcome.view.latest_sync.clone().unwrap();

    // Ordering: lower(full_name), repository_id, number, issue_id.
    assert_eq!(
        outcome
            .view
            .issues
            .iter()
            .map(|item| (item.repository_id.as_str(), item.issue_id.as_str()))
            .collect::<Vec<_>>(),
        vec![("1001", "132"), ("1001", "131"), ("1002", "141")]
    );

    // Freshness boundary: age == TTL is FRESH, one millisecond past is STALE.
    let at_ttl = view_at(&h, now1 + GITHUB_TTL_MS).await;
    assert!(at_ttl
        .issues
        .iter()
        .all(|item| item.freshness == DataFreshness::Fresh));
    let past_ttl = view_at(&h, now1 + GITHUB_TTL_MS + 1).await;
    assert!(past_ttl
        .issues
        .iter()
        .all(|item| item.freshness == DataFreshness::Stale));
    assert!(at_ttl.issues.iter().all(|item| item.refreshed_in_latest));

    // Repeating a sync at the exact same clock value still decides
    // refreshedInLatest by comparing sync ids, never by timestamp equality.
    let repeat_calls_before = h.api.call_count();
    h.api.queue("acme", "alpha", not_modified(None));
    h.api.queue("Beta", "zeta", not_modified(None));
    let repeated = h.sync(now1, &default_policy()).await.unwrap();
    assert_eq!(repeated.refreshed_pages, 2);
    assert_eq!(repeated.failed_pages, 0);
    let repeated_sync = repeated.view.latest_sync.clone().unwrap();
    assert_ne!(repeated_sync.id, issue_sync.id);
    assert_eq!(repeated_sync.started_at, now1);
    assert!(repeated
        .view
        .issues
        .iter()
        .all(|item| item.refreshed_in_latest));
    for (repository_id, issue_id) in [("1001", "131"), ("1001", "132"), ("1002", "141")] {
        let row = h.record(repository_id, issue_id).await;
        assert_eq!(
            row.last_confirmed_sync_id.as_deref(),
            Some(repeated_sync.id.as_str()),
            "304 confirmation moves last_confirmed_sync_id to the new batch"
        );
        assert_eq!(row.last_synced_at, now1, "304 confirms without resaving");
    }
    let repeat_calls = h.api.calls_since(repeat_calls_before);
    assert_eq!(repeat_calls.len(), 2);
    assert!(repeat_calls.iter().all(|call| call.etag.is_some()));
    issue_sync = repeated_sync;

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
    let got = get_github_issue(&h.database, "1001", "132", now1)
        .await
        .unwrap();
    assert_eq!(got.number, 3);
    assert_eq!(got.title, "Alpha three");
    assert_eq!(got.repository_full_name, "acme/alpha");
    assert!(got.refreshed_in_latest);
    let missing = get_github_issue(&h.database, "1001", "999", now1)
        .await
        .unwrap_err();
    assert_eq!(missing.code, "github-issue-not-found");
    assert_eq!(missing.message, "找不到这个已同步的 GitHub Issue。");

    // A later repo-only sync record (same or later timestamp) becomes the
    // Source's overall latest sync but must NOT hide the Issue latest_sync.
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

    // A later PR-scope page record is a GitHub Source record too, but its
    // `github_prs:` coverage is not Issue coverage and must not hide the Issue
    // latest sync or be mistaken for it.
    let pr_scope_sync_id = SourceRepository::new(h.database.pool())
        .insert_sync(&NewSyncRecord {
            source_id: GITHUB_SOURCE_ID.to_string(),
            started_at: later + 150,
            finished_at: later + 150,
            result: SyncResult::Succeeded,
            error: None,
            coverage: vec![NewCoverage {
                scope_key: "github_prs:1001:page:1".to_string(),
                scope_label: "GitHub PR · acme/alpha · 第 1 页".to_string(),
                refreshed: true,
                confirmed_at: Some(later + 150),
                reason: None,
            }],
        })
        .await
        .unwrap();
    assert_eq!(
        SourceRepository::new(h.database.pool())
            .latest_sync_for_scope_prefix(GITHUB_SOURCE_ID, "github_prs:")
            .await
            .unwrap()
            .unwrap()
            .id,
        pr_scope_sync_id
    );
    assert_eq!(
        SourceRepository::new(h.database.pool())
            .latest_sync_for_scope_prefix(GITHUB_SOURCE_ID, "github_issues:")
            .await
            .unwrap()
            .unwrap()
            .id,
        issue_sync.id,
        "a later github_prs: record is never selected as Issue latest sync"
    );

    // A decoy scope key that would match `github_issues:` only if `_` were a LIKE
    // wildcard must NOT be selected as the Issue latest sync.
    let decoy_sync_id = SourceRepository::new(h.database.pool())
        .insert_sync(&NewSyncRecord {
            source_id: GITHUB_SOURCE_ID.to_string(),
            started_at: later + 200,
            finished_at: later + 200,
            result: SyncResult::Succeeded,
            error: None,
            coverage: vec![NewCoverage {
                scope_key: "githubXissues:1001:page:1".to_string(),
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
        .latest_sync_for_scope_prefix(GITHUB_SOURCE_ID, "github_issues:")
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        exact_prefix.id, issue_sync.id,
        "scope prefix matching is exact; `_` is not a LIKE wildcard"
    );

    let view = view_at(&h, now1).await;
    let latest = view
        .latest_sync
        .as_ref()
        .expect("Issue latest sync survives");
    assert_eq!(latest.id, issue_sync.id);
    assert_eq!(latest.result, SyncResult::Succeeded);
    assert_eq!(latest.coverage.len(), 2);
    assert!(latest
        .coverage
        .iter()
        .all(|entry| entry.scope_key.starts_with("github_issues:")));
    assert!(view.issues.iter().all(|item| item.refreshed_in_latest));
    // None of the extra records appear as Issue coverage or change the view.
    assert_eq!(view.issues.len(), 3);

    // An update to `github_repos` selection identity does not add Issue scopes to
    // the SourceView (repo scopes stay repo-only).
    let after_extra = get_source(&h.database, GITHUB_SOURCE_ID, now1)
        .await
        .unwrap();
    assert!(after_extra
        .scopes
        .iter()
        .all(|scope| !scope.scope_key.starts_with("github_issues:")));

    // camelCase serialization of the public contracts.
    let view_json = serde_json::to_value(&view).unwrap();
    assert!(view_json.get("issues").is_some());
    assert!(view_json.get("latestSync").is_some());
    let first_json = &view_json["issues"][0];
    for key in [
        "repositoryId",
        "repositoryFullName",
        "issueId",
        "number",
        "title",
        "state",
        "htmlUrl",
        "authorLogin",
        "sourceCreatedAt",
        "sourceUpdatedAt",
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
    assert!(
        first_json.get("draft").is_none() && first_json.get("mergedAt").is_none(),
        "Issue DTOs carry no PR-only fields"
    );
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

    // A row with no Issue-scope sync history is refreshedInLatest=false and has
    // latestSync=None (manual insert: there is no Issue sync record at all).
    let bare = Harness::connected().await;
    bare.seed_repo("1001", "acme", "alpha", T0 + 2_000).await;
    sqlx::query(
        "INSERT INTO github_issues \
         (repository_id, issue_id, number, title, state, html_url, author_login, \
          source_created_at, source_updated_at, closed_at, first_seen_at, \
          last_synced_at, last_confirmed_at, last_confirmed_sync_id, missing_at) \
         VALUES ('1001', '900', 1, 'Manual', 'OPEN', 'https://github.com/acme/alpha/issues/1', \
                 NULL, NULL, NULL, NULL, ?, ?, ?, NULL, NULL)",
    )
    .bind(now1)
    .bind(now1)
    .bind(now1)
    .execute(bare.database.pool())
    .await
    .unwrap();
    let bare_view = view_at(&bare, now1).await;
    assert!(bare_view.latest_sync.is_none());
    assert_eq!(bare_view.issues.len(), 1);
    assert!(!bare_view.issues[0].refreshed_in_latest);
    assert_eq!(bare_view.issues[0].freshness, DataFreshness::Fresh);
    let bare_stale = view_at(&bare, now1 + GITHUB_TTL_MS + 1).await;
    assert_eq!(bare_stale.issues[0].freshness, DataFreshness::Stale);
}

// ---------------------------------------------------------------------------
// 14. Schema / migration.
// ---------------------------------------------------------------------------

#[test]
fn default_policy_scope_helpers_and_state_serialization_match_contract() {
    assert_eq!(
        GitHubIssueSyncPolicy::default(),
        GitHubIssueSyncPolicy {
            max_attempts: 2,
            retry_backoff_ms: 300,
            max_pages: 50,
        }
    );
    assert_eq!(issue_page_scope_key("42", 3), "github_issues:42:page:3");
    assert_eq!(
        issue_page_scope_label("acme/alpha", 3),
        "GitHub Issue · acme/alpha · 第 3 页"
    );
    assert_eq!(
        serde_json::to_value(GitHubIssueState::Open).unwrap(),
        serde_json::json!("OPEN")
    );
    assert_eq!(
        serde_json::to_value(GitHubIssueState::Closed).unwrap(),
        serde_json::json!("CLOSED")
    );
}

#[tokio::test]
async fn migration_0011_adds_github_issue_tables_and_current_schema_version() {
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
        "0029 adds the two Issue tables and 0030 adds the PR enumeration baseline; no Review/Branch table"
    );

    let pr_columns: Vec<(String, String, i64, i64)> = sqlx::query_as(
        "SELECT name, type, \"notnull\", pk FROM pragma_table_info('github_issues') ORDER BY cid",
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
            "issue_id",
            "number",
            "title",
            "state",
            "html_url",
            "author_login",
            "source_created_at",
            "source_updated_at",
            "closed_at",
            "first_seen_at",
            "last_synced_at",
            "last_confirmed_at",
            "last_confirmed_sync_id",
            "missing_at",
            "body",
            "labels_json",
            "assignees_json",
            "milestone_title",
            "comments_count",
            "details_synced_at",
        ]
    );
    assert_eq!(
        pr_columns[0].3, 1,
        "repository_id is part 1 of the composite PK"
    );
    assert_eq!(pr_columns[1].3, 2, "issue_id is part 2 of the composite PK");
    assert!(
        pr_columns[2..].iter().all(|column| column.3 == 0),
        "number is not a PK"
    );
    for nullable in [
        "body",
        "labels_json",
        "assignees_json",
        "milestone_title",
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

    let page_columns: Vec<String> =
        sqlx::query_scalar("SELECT name FROM pragma_table_info('github_issue_pages') ORDER BY cid")
            .fetch_all(database.pool())
            .await
            .unwrap();
    assert_eq!(
        page_columns,
        vec![
            "repository_id",
            "page",
            "etag",
            "issue_ids",
            "has_next",
            "last_confirmed_at",
        ]
    );

    let pr_sql: String = sqlx::query_scalar(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'github_issues'",
    )
    .fetch_one(database.pool())
    .await
    .unwrap();
    for expected in [
        "PRIMARY KEY (repository_id, issue_id)",
        "UNIQUE (repository_id, number)",
        "CHECK (number > 0)",
        "CHECK (state IN ('OPEN','CLOSED'))",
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
    assert!(
        !pr_sql.contains("draft") && !pr_sql.contains("merged_at"),
        "Issue rows never carry PR-only fields: {pr_sql}"
    );
    let page_sql: String = sqlx::query_scalar(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'github_issue_pages'",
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
        "issue_ids TEXT NOT NULL",
        "last_confirmed_at INTEGER NOT NULL",
    ] {
        assert!(
            page_sql.contains(expected),
            "missing `{expected}` in {page_sql}"
        );
    }
    assert!(!page_sql.contains("github_sync_repositories"));
    assert!(
        !page_sql.contains("pull_request"),
        "Issue page membership only ever lists Issues: {page_sql}"
    );

    for index in ["idx_github_issues_order", "idx_github_issues_updated"] {
        let index_sql: Option<String> =
            sqlx::query_scalar("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?")
                .bind(index)
                .fetch_optional(database.pool())
                .await
                .unwrap();
        assert!(index_sql.is_some(), "missing index {index}");
    }
}

// 0030 — GitHub Issue semantic-time Activity.
// ---------------------------------------------------------------------------

#[tokio::test]
async fn issue_events_require_known_rows_and_only_pure_close_uses_closed_at() {
    let h = Harness::connected().await;
    h.add_repo("1001", "acme", "alpha", T0 + 2_000).await;
    let now1 = T0 + 10_000;
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![
                issue("751", 1, "One", GitHubIssueState::Open),
                issue("752", 2, "Two", GitHubIssueState::Open),
            ],
            Some("etag-1"),
            false,
        ),
    );
    h.sync(now1, &default_policy()).await.unwrap();
    assert!(
        activities(&h).await.is_empty(),
        "first discovery is only a snapshot baseline (there is no ISSUE_OPENED)"
    );

    // updated_at/html_url/author/closed_at alone are not visible state changes.
    let now2 = T0 + 20_000;
    let mut noisy_one = issue("751", 1, "One", GitHubIssueState::Open);
    noisy_one.source_updated_at = Some(9_999_999);
    noisy_one.html_url = "https://github.com/acme/alpha/issues/1?noise=1".to_string();
    noisy_one.author_login = Some("someone-else".to_string());
    noisy_one.closed_at = Some(123);
    let mut noisy_two = issue("752", 2, "Two", GitHubIssueState::Open);
    noisy_two.source_updated_at = Some(9_999_999);
    noisy_two.html_url = "https://github.com/acme/alpha/issues/2?noise=1".to_string();
    noisy_two.closed_at = Some(123);
    h.api.queue(
        "acme",
        "alpha",
        ok_page(vec![noisy_one, noisy_two], Some("etag-2"), false),
    );
    h.sync(now2, &default_policy()).await.unwrap();
    assert!(
        activities(&h).await.is_empty(),
        "updated_at and other non-semantic metadata never create Issue activity"
    );

    // Title change on an existing row: detected only, never timed by updated_at.
    let now3 = T0 + 30_000;
    let mut retitled = issue("751", 1, "One changed", GitHubIssueState::Open);
    retitled.source_updated_at = Some(1_234_567);
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![retitled, issue("752", 2, "Two", GitHubIssueState::Open)],
            Some("etag-3"),
            false,
        ),
    );
    h.sync(now3, &default_policy()).await.unwrap();
    let events = activities(&h).await;
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].source_type, "GITHUB");
    assert_eq!(events[0].project_id, None);
    assert!(!events[0].is_backfilled);
    assert_eq!(events[0].source_id, "github:issue:1001:751");
    assert_eq!(events[0].event_type, "GITHUB_ISSUE_UPDATED");
    assert_eq!(events[0].occurred_at, None);
    assert_eq!(events[0].time_source, None);
    assert_eq!(events[0].collected_at, now3);
    assert_eq!(events[0].title, "Issue acme/alpha #1 已更新：One changed");
    assert!(events[0]
        .description
        .as_deref()
        .unwrap()
        .contains("发生时间未知，仅检测到"));
    assert!(events[0]
        .dedupe_key
        .as_deref()
        .unwrap()
        .starts_with("github:issue:1001:751:updated:"));
    let payload: serde_json::Value =
        serde_json::from_str(events[0].payload_json.as_deref().unwrap()).unwrap();
    assert_eq!(payload["repositoryId"], "1001");
    assert_eq!(payload["repositoryFullName"], "acme/alpha");
    assert_eq!(payload["number"], 1);
    assert_eq!(payload["issueId"], "751");
    assert_eq!(payload["previousState"], "OPEN");
    assert_eq!(payload["state"], "OPEN");
    assert_eq!(payload["changed"], serde_json::json!(["title"]));

    // Pure OPEN -> CLOSED uses closed_at and the closed dedupe key.
    let now4 = T0 + 40_000;
    let closed_at = 1_700_200_000_000;
    let closed = issue("751", 1, "One changed", GitHubIssueState::Closed);
    assert_eq!(closed.closed_at, Some(closed_at));
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![closed, issue("752", 2, "Two", GitHubIssueState::Open)],
            Some("etag-4"),
            false,
        ),
    );
    h.sync(now4, &default_policy()).await.unwrap();
    let events = activities(&h).await;
    assert_eq!(events.len(), 2);
    let closed_event = events
        .iter()
        .find(|event| event.collected_at == now4)
        .unwrap();
    assert_eq!(closed_event.event_type, "GITHUB_ISSUE_UPDATED");
    assert_eq!(closed_event.occurred_at, Some(closed_at));
    assert_eq!(
        closed_event.time_source.as_deref(),
        Some("github_issue_closed_at")
    );
    assert_eq!(
        closed_event.dedupe_key.as_deref(),
        Some("github:issue:1001:751:closed:1700200000000")
    );
    let payload: serde_json::Value =
        serde_json::from_str(closed_event.payload_json.as_deref().unwrap()).unwrap();
    assert_eq!(payload["changed"], serde_json::json!(["state"]));
    assert_eq!(payload["previousState"], "OPEN");
    assert_eq!(payload["state"], "CLOSED");

    // Reopen (CLOSED -> OPEN): no strict source time.
    let now5 = T0 + 50_000;
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![
                issue("751", 1, "One changed", GitHubIssueState::Open),
                issue("752", 2, "Two", GitHubIssueState::Open),
            ],
            Some("etag-5"),
            false,
        ),
    );
    h.sync(now5, &default_policy()).await.unwrap();
    let events = activities(&h).await;
    assert_eq!(events.len(), 3);
    let reopened = events
        .iter()
        .find(|event| event.collected_at == now5)
        .unwrap();
    assert_eq!(reopened.occurred_at, None);
    assert_eq!(reopened.time_source, None);
    let payload: serde_json::Value =
        serde_json::from_str(reopened.payload_json.as_deref().unwrap()).unwrap();
    assert_eq!(payload["changed"], serde_json::json!(["state"]));

    // Title + close together: one event, occurred_at stays NULL.
    let now6 = T0 + 60_000;
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![
                issue("751", 1, "One final", GitHubIssueState::Closed),
                issue("752", 2, "Two", GitHubIssueState::Open),
            ],
            Some("etag-6"),
            false,
        ),
    );
    h.sync(now6, &default_policy()).await.unwrap();
    let events = activities(&h).await;
    assert_eq!(events.len(), 4);
    let mixed = events
        .iter()
        .find(|event| event.collected_at == now6)
        .unwrap();
    assert_eq!(mixed.occurred_at, None);
    assert_eq!(mixed.time_source, None);
    assert!(mixed
        .description
        .as_deref()
        .unwrap()
        .contains("发生时间未知，仅检测到"));
    let payload: serde_json::Value =
        serde_json::from_str(mixed.payload_json.as_deref().unwrap()).unwrap();
    assert_eq!(payload["changed"], serde_json::json!(["state", "title"]));

    // A brand-new Issue is only a baseline, never an ISSUE_UPDATED/OPENED.
    let now7 = T0 + 70_000;
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![
                issue("751", 1, "One final", GitHubIssueState::Closed),
                issue("752", 2, "Two", GitHubIssueState::Open),
                issue("753", 3, "Newcomer", GitHubIssueState::Open),
            ],
            Some("etag-7"),
            false,
        ),
    );
    h.sync(now7, &default_policy()).await.unwrap();
    assert_eq!(h.record("1001", "753").await.title, "Newcomer");
    assert_eq!(activities(&h).await.len(), 4);

    // A repeat 200 of the same snapshots adds no duplicate.
    let now8 = T0 + 80_000;
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![
                issue("751", 1, "One final", GitHubIssueState::Closed),
                issue("752", 2, "Two", GitHubIssueState::Open),
                issue("753", 3, "Newcomer", GitHubIssueState::Open),
            ],
            Some("etag-8"),
            false,
        ),
    );
    h.sync(now8, &default_policy()).await.unwrap();
    let events = activities(&h).await;
    assert_eq!(events.len(), 4);
    assert!(events
        .iter()
        .all(|event| event.event_type == "GITHUB_ISSUE_UPDATED"));

    // Existing ActivityRepository order: known occurrence first, then unknown
    // detections newest-first.
    assert_eq!(events[0].occurred_at, Some(closed_at));
    assert_eq!(events[1].collected_at, now6);
    assert_eq!(events[2].collected_at, now5);
    assert_eq!(events[3].collected_at, now3);
    assert!(events[1..].iter().all(|event| event.occurred_at.is_none()));
}

#[tokio::test]
async fn issue_partial_batch_commits_page_event_then_complete_adds_no_duplicate() {
    let h = Harness::connected().await;
    h.add_repo("1001", "acme", "alpha", T0 + 2_000).await;
    let now1 = T0 + 10_000;
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![issue("951", 1, "Base", GitHubIssueState::Open)],
            Some("etag-1"),
            false,
        ),
    );
    h.sync(now1, &default_policy()).await.unwrap();
    assert!(activities(&h).await.is_empty());

    let now2 = T0 + 20_000;
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![issue("951", 1, "Base2", GitHubIssueState::Open)],
            Some("etag-2"),
            true,
        ),
    );
    h.api.queue(
        "acme",
        "alpha",
        fetch_error(GitHubIssueFetchErrorKind::Server),
    );
    let partial = h.sync(now2, &policy_with(1, 50)).await.unwrap();
    assert_eq!(partial.refreshed_pages, 1);
    assert_eq!(partial.failed_pages, 1);
    assert_eq!(
        partial.view.latest_sync.unwrap().result,
        SyncResult::Partial
    );
    let events = activities(&h).await;
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].event_type, "GITHUB_ISSUE_UPDATED");
    assert_eq!(events[0].occurred_at, None);
    assert_eq!(events[0].collected_at, now2);
    assert_eq!(h.record("1001", "951").await.title, "Base2");
    assert_eq!(h.page_states("1001").await.len(), 1);

    let now3 = T0 + 30_000;
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![issue("951", 1, "Base2", GitHubIssueState::Open)],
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
    assert_eq!(activities(&h).await.len(), 1);
    let states = h.page_states("1001").await;
    assert_eq!(states.len(), 2);
    assert_eq!(states[0].etag.as_deref(), Some("etag-3"));
    assert_eq!(states[0].last_confirmed_at, now3);

    // Disappearing an Issue is only a missing marker, never an activity; a 304
    // confirmation does not derive anything either.
    let now4 = T0 + 40_000;
    h.api
        .queue("acme", "alpha", ok_page(vec![], Some("etag-5"), false));
    h.sync(now4, &default_policy()).await.unwrap();
    assert_eq!(h.record("1001", "951").await.missing_at, Some(now4));
    assert_eq!(activities(&h).await.len(), 1);
    assert_eq!(count(&h, "github_pull_request_baselines").await, 0);
}

#[tokio::test]
async fn issue_activity_insert_failure_rolls_back_snapshot_page_state_and_sync_then_retry_succeeds()
{
    let h = Harness::connected().await;
    h.add_repo("1001", "acme", "alpha", T0 + 2_000).await;
    let now1 = T0 + 10_000;
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![issue("961", 1, "Before", GitHubIssueState::Open)],
            Some("etag-1"),
            false,
        ),
    );
    h.sync(now1, &default_policy()).await.unwrap();
    assert!(activities(&h).await.is_empty());
    let before_record = h.record("1001", "961").await;
    let before_page = h.page_states("1001").await;
    let sync_records_before = github_sync_record_count(&h).await;
    let coverage_before = github_coverage_count(&h).await;

    sqlx::query(
        "CREATE TRIGGER fail_github_issue_activity_insert \
         BEFORE INSERT ON activity_events \
         WHEN NEW.source_type = 'GITHUB' \
         BEGIN SELECT RAISE(ABORT, 'injected issue activity failure'); END",
    )
    .execute(h.database.pool())
    .await
    .unwrap();

    let now2 = T0 + 20_000;
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![issue("961", 1, "After", GitHubIssueState::Open)],
            Some("etag-2"),
            false,
        ),
    );
    let error = h.sync(now2, &default_policy()).await.unwrap_err();
    assert_eq!(error.code, "database-error");
    assert!(!error.message.contains("injected issue activity failure"));
    assert!(!error.message.contains(ACCESS));

    assert_eq!(h.record("1001", "961").await, before_record);
    assert_eq!(h.page_states("1001").await, before_page);
    assert!(activities(&h).await.is_empty());
    assert_eq!(github_sync_record_count(&h).await, sync_records_before);
    assert_eq!(github_coverage_count(&h).await, coverage_before);

    sqlx::query("DROP TRIGGER fail_github_issue_activity_insert")
        .execute(h.database.pool())
        .await
        .unwrap();

    let now3 = T0 + 30_000;
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![issue("961", 1, "After", GitHubIssueState::Open)],
            Some("etag-2"),
            false,
        ),
    );
    h.sync(now3, &default_policy()).await.unwrap();
    assert_eq!(h.record("1001", "961").await.title, "After");
    let events = activities(&h).await;
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].event_type, "GITHUB_ISSUE_UPDATED");
    assert_eq!(events[0].occurred_at, None);
    assert_eq!(events[0].collected_at, now3);
    assert_eq!(github_sync_record_count(&h).await, sync_records_before + 1);
    assert_eq!(github_coverage_count(&h).await, coverage_before + 1);

    // Repeating the same snapshot adds no duplicate event.
    let now4 = T0 + 40_000;
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![issue("961", 1, "After", GitHubIssueState::Open)],
            Some("etag-3"),
            false,
        ),
    );
    h.sync(now4, &default_policy()).await.unwrap();
    assert_eq!(activities(&h).await.len(), 1);
    assert_eq!(count(&h, "github_pull_request_baselines").await, 0);
}

#[tokio::test]
async fn issue_detail_fields_round_trip_from_sync_to_list_and_single_views() {
    let h = Harness::connected().await;
    h.add_repo("1001", "acme", "alpha", T0 + 1_000).await;
    let now = T0 + 10_000;
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![issue("111", 7, "Rich issue", GitHubIssueState::Open)],
            Some("etag-rich"),
            false,
        ),
    );
    h.sync(now, &default_policy()).await.unwrap();

    let view = list_github_issues(&h.database, now + 1).await.unwrap();
    let row = view.issues.first().expect("synced Issue is listed");
    assert_eq!(
        row.labels,
        Some(vec!["bug".to_string(), "auth".to_string()])
    );
    assert_eq!(row.assignees, Some(vec!["alice".to_string()]));
    assert_eq!(row.milestone_title.as_deref(), Some("v1.0"));
    assert_eq!(row.comments_count, Some(3));
    assert_eq!(row.body.as_deref(), Some("Issue body from GitHub"));
    assert_eq!(row.details_synced_at, Some(now));

    let record = h.record("1001", "111").await;
    assert_eq!(record.labels, row.labels);
    assert_eq!(record.assignees, row.assignees);
    assert_eq!(record.milestone_title, row.milestone_title);
    assert_eq!(record.comments_count, row.comments_count);
    assert_eq!(record.body, row.body);

    let single = get_github_issue(&h.database, "1001", "111", now + 1)
        .await
        .unwrap();
    assert_eq!(single.labels, row.labels);
    assert_eq!(single.assignees, row.assignees);
    assert_eq!(single.comments_count, Some(3));
    assert_eq!(single.body, row.body);
}

// ---------------------------------------------------------------------------
// 0064 — deep Issue comment sync.
// ---------------------------------------------------------------------------

struct FakeIssueDetailApi {
    comments: Vec<GitHubIssueComment>,
    fail: bool,
}

#[async_trait]
impl GitHubIssueDetailApi for FakeIssueDetailApi {
    async fn list_comments(
        &self,
        _access_token: &str,
        _owner: &str,
        _name: &str,
        _issue_number: i64,
        _page: u32,
    ) -> Result<GitHubDetailPage<GitHubIssueComment>, GitHubDetailFetchError> {
        if self.fail {
            return Err(GitHubDetailFetchError::new(
                GitHubDetailFetchErrorKind::PermissionDenied,
            ));
        }
        Ok(GitHubDetailPage {
            items: self.comments.clone(),
            has_next: false,
        })
    }
}

#[tokio::test]
async fn issue_comment_detail_sync_populates_timeline_and_preserves_it_on_failure() {
    let h = Harness::connected().await;
    h.add_repo("1001", "acme", "alpha", T0 + 1_000).await;
    let now = T0 + 10_000;
    h.api.queue(
        "acme",
        "alpha",
        ok_page(
            vec![issue("111", 7, "Rich issue", GitHubIssueState::Open)],
            Some("etag-rich"),
            false,
        ),
    );
    h.sync(now, &default_policy()).await.unwrap();

    let comments = vec![GitHubIssueComment {
        id: "8001".to_string(),
        author_login: Some("alice".to_string()),
        body: "First comment".to_string(),
        created_at: Some(T0 + 5_000),
        updated_at: None,
        html_url: Some("https://github.com/acme/alpha/issues/7#issuecomment-8001".to_string()),
    }];
    let detail_now = now + 10_000;
    sync_selected_github_issue_details(
        &h.database,
        &h.auth(),
        &FakeIssueDetailApi {
            comments: comments.clone(),
            fail: false,
        },
        detail_now,
    )
    .await
    .unwrap();

    let single = get_github_issue(&h.database, "1001", "111", detail_now + 1)
        .await
        .unwrap();
    assert_eq!(single.comments.as_ref().unwrap().len(), 1);
    assert_eq!(single.comments.as_ref().unwrap()[0].body, "First comment");
    let status = single
        .detail_statuses
        .iter()
        .find(|status| status.area == "COMMENTS")
        .unwrap();
    assert_eq!(status.result, SyncResult::Succeeded);

    // A failed refresh records the real reason but keeps the prior comment
    // snapshot available to the UI.
    sync_selected_github_issue_details(
        &h.database,
        &h.auth(),
        &FakeIssueDetailApi {
            comments: Vec::new(),
            fail: true,
        },
        detail_now + 10_000,
    )
    .await
    .unwrap();
    let after_failure = get_github_issue(&h.database, "1001", "111", detail_now + 10_001)
        .await
        .unwrap();
    assert_eq!(after_failure.comments.as_ref().unwrap().len(), 1);
    let failed = after_failure
        .detail_statuses
        .iter()
        .find(|status| status.area == "COMMENTS")
        .unwrap();
    assert_eq!(failed.result, SyncResult::Failed);
    assert_eq!(
        failed.error.as_ref().unwrap().code,
        "github-detail-permission-denied"
    );
}
