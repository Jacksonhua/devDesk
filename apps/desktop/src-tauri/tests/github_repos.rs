//! 0026 — GitHubRepo snapshot sync, stable external identity and Source scope
//! integration. Sync tests use an injected clock, an in-memory credential
//! store and scripted fake transport; only the HTTP client tests bind a
//! loopback TCP listener. No test performs a real network request.

use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;

use async_trait::async_trait;
use devdesk_lib::application::inspect_health;
use devdesk_lib::credential_store::{CredentialStore, MemoryCredentialStore};
use devdesk_lib::database::{initialize_database, Database};
use devdesk_lib::github_auth::{
    DeviceFlowRegistry, GitHubAuthService, GitHubAuthTransport, GitHubConnectionState,
    GitHubTransportError, OAuthPayload,
};
use devdesk_lib::github_repo::{
    get_github_repo, list_github_repos, repo_scope_key, repo_scope_label,
    sync_selected_github_repos, GitHubRepoSyncOutcome, GitHubRepoSyncPolicy, GitHubRepoView,
};
use devdesk_lib::github_repo_api::{
    GitHubRepoApi, GitHubRepoFetch, GitHubRepoFetchError, GitHubRepoFetchErrorKind,
    GitHubRepoSnapshot,
};
use devdesk_lib::github_repo_repository::{GitHubRepoRecord, GitHubRepoStore};
use devdesk_lib::github_repository_api::GitHubRepositoryInfo;
use devdesk_lib::github_sync_repository::GitHubSyncRepositoryStore;
use devdesk_lib::source_repository::{NewSyncRecord, SourceRepository};
use devdesk_lib::sources::{
    get_source, list_sources, set_source_enabled, DataFreshness, SourceHealthStatus,
    SyncCoverageView, SyncRecordView, SyncResult, GITHUB_SOURCE_ID, GITHUB_TTL_MS,
};
use tempfile::tempdir;

const T0: i64 = 1_000_000;
const ACCESS: &str = "ghu_repo_snapshot_access_0026";
const REFRESH: &str = "ghr_repo_snapshot_refresh_0026";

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

    fn queue_refresh(&self, response: Result<OAuthPayload, GitHubTransportError>) {
        self.refresh_queue.lock().unwrap().push_back(response);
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
        device_code: Some("sync-repo-device-code".to_string()),
        user_code: Some("REPO-0026".to_string()),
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

fn refreshed_token_payload(access_token: &str) -> OAuthPayload {
    OAuthPayload {
        access_token: Some(access_token.to_string()),
        token_type: Some("bearer".to_string()),
        expires_in: Some(28_800),
        refresh_token: Some("ghr_rotated_refresh_0026".to_string()),
        refresh_token_expires_in: Some(15_897_600),
        ..OAuthPayload::default()
    }
}

// ---------------------------------------------------------------------------
// Fake GitHubRepoApi: scripted per owner/name responses and captured calls.
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
struct RepoCall {
    token: String,
    owner: String,
    name: String,
    etag: Option<String>,
}

type FetchResult = Result<GitHubRepoFetch, GitHubRepoFetchError>;

#[derive(Default)]
struct FakeRepoApi {
    inner: Mutex<FakeRepoInner>,
}

#[derive(Default)]
struct FakeRepoInner {
    responses: HashMap<String, VecDeque<FetchResult>>,
    calls: Vec<RepoCall>,
}

impl FakeRepoApi {
    fn queue(&self, owner: &str, name: &str, response: FetchResult) {
        self.inner
            .lock()
            .unwrap()
            .responses
            .entry(format!("{owner}/{name}"))
            .or_default()
            .push_back(response);
    }

    fn calls(&self) -> Vec<RepoCall> {
        self.inner.lock().unwrap().calls.clone()
    }

    fn call_count(&self) -> usize {
        self.inner.lock().unwrap().calls.len()
    }
}

#[async_trait]
impl GitHubRepoApi for FakeRepoApi {
    async fn get_repository(
        &self,
        access_token: &str,
        owner: &str,
        name: &str,
        etag: Option<&str>,
    ) -> FetchResult {
        let mut inner = self.inner.lock().unwrap();
        inner.calls.push(RepoCall {
            token: access_token.to_string(),
            owner: owner.to_string(),
            name: name.to_string(),
            etag: etag.map(str::to_string),
        });
        let key = format!("{owner}/{name}");
        inner
            .responses
            .get_mut(&key)
            .and_then(|queue| queue.pop_front())
            .unwrap_or_else(|| panic!("no scripted response for {key} (etag={etag:?})"))
    }
}

// ---------------------------------------------------------------------------
// Fixtures and helpers.
// ---------------------------------------------------------------------------

fn snapshot(id: &str, owner: &str, name: &str) -> GitHubRepoSnapshot {
    GitHubRepoSnapshot {
        repository_id: id.to_string(),
        owner_login: owner.to_string(),
        name: name.to_string(),
        full_name: format!("{owner}/{name}"),
        html_url: format!("https://github.com/{owner}/{name}"),
        description: Some(format!("{name} description")),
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

fn ok(snapshot: GitHubRepoSnapshot, etag: &str) -> FetchResult {
    Ok(GitHubRepoFetch {
        not_modified: false,
        etag: Some(etag.to_string()),
        snapshot: Some(snapshot),
    })
}

fn not_modified(etag: Option<&str>) -> FetchResult {
    Ok(GitHubRepoFetch {
        not_modified: true,
        etag: etag.map(str::to_string),
        snapshot: None,
    })
}

fn fetch_error(kind: GitHubRepoFetchErrorKind) -> FetchResult {
    Err(GitHubRepoFetchError {
        kind,
        retry_after_seconds: None,
    })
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

fn policy() -> GitHubRepoSyncPolicy {
    GitHubRepoSyncPolicy {
        max_attempts: 2,
        retry_backoff_ms: 0,
    }
}

struct Harness {
    _app_data: tempfile::TempDir,
    database: Database,
    store: MemoryCredentialStore,
    flows: DeviceFlowRegistry,
    auth_server: FakeAuthServer,
    api: FakeRepoApi,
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
            api: FakeRepoApi::default(),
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

    async fn sync(
        &self,
        now: i64,
        policy: &GitHubRepoSyncPolicy,
    ) -> Result<GitHubRepoSyncOutcome, devdesk_lib::domain::ProjectError> {
        sync_selected_github_repos(&self.database, &self.auth(), &self.api, now, policy).await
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

async fn record(harness: &Harness, repository_id: &str) -> GitHubRepoRecord {
    GitHubRepoStore::new(harness.database.pool())
        .get(repository_id)
        .await
        .unwrap()
        .expect("github_repos row exists")
}

async fn count(harness: &Harness, table: &str) -> i64 {
    sqlx::query_scalar(&format!("SELECT COUNT(*) FROM {table}"))
        .fetch_one(harness.database.pool())
        .await
        .unwrap()
}

async fn sync_record_count(harness: &Harness) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM source_sync_records WHERE source_id = ?")
        .bind(GITHUB_SOURCE_ID)
        .fetch_one(harness.database.pool())
        .await
        .unwrap()
}

fn coverage<'a>(record: &'a SyncRecordView, repository_id: &str) -> &'a SyncCoverageView {
    record
        .coverage
        .iter()
        .find(|coverage| coverage.scope_key == repo_scope_key(repository_id))
        .unwrap_or_else(|| panic!("coverage for repo {repository_id}"))
}

// ---------------------------------------------------------------------------
// Sync behavior tests.
// ---------------------------------------------------------------------------

#[tokio::test]
async fn only_selected_repos_are_synced_and_initial_save_is_identity_based() {
    let harness = Harness::connected().await;
    let selected_at = T0 + 2_000;
    // acme/gamma is accessible in GitHub but was never selected: it is not a target.
    harness
        .select(
            &[("1001", "acme", "alpha"), ("1002", "acme", "beta")],
            selected_at,
        )
        .await;

    let now = T0 + 10_000;
    harness.api.queue(
        "acme",
        "alpha",
        ok(snapshot("1001", "acme", "alpha"), "etag-alpha-1"),
    );
    harness.api.queue(
        "acme",
        "beta",
        ok(snapshot("1002", "acme", "beta"), "etag-beta-1"),
    );

    let outcome = harness.sync(now, &policy()).await.unwrap();
    assert_eq!(outcome.refreshed, 2);
    assert_eq!(outcome.failed, 0);
    assert_eq!(
        outcome
            .repos
            .iter()
            .map(|repo| repo.repository_id.as_str())
            .collect::<Vec<_>>(),
        vec!["1001", "1002"]
    );
    assert_eq!(outcome.source.id, GITHUB_SOURCE_ID);
    assert_eq!(outcome.source.health.status, SourceHealthStatus::Available);
    assert_eq!(outcome.source.freshness, DataFreshness::Fresh);

    let latest = outcome.source.latest_sync.as_ref().unwrap();
    assert_eq!(latest.result, SyncResult::Succeeded);
    assert!(latest.error.is_none());
    assert_eq!(latest.coverage.len(), 2);
    assert_eq!(latest.coverage[0].scope_key, "github_repo:1001");
    assert_eq!(latest.coverage[0].scope_label, "GitHub 仓库 · acme/alpha");
    assert_eq!(latest.coverage[1].scope_key, "github_repo:1002");
    assert_eq!(latest.coverage[1].scope_label, "GitHub 仓库 · acme/beta");
    assert!(latest.coverage.iter().all(|coverage| coverage.refreshed
        && coverage.confirmed_at == Some(now)
        && coverage.reason.is_none()));

    let calls = harness.api.calls();
    assert_eq!(calls.len(), 2, "only the two selected repos are requested");
    assert!(calls.iter().all(|call| call.token == ACCESS));
    assert_eq!(
        calls
            .iter()
            .map(|call| format!("{}/{}", call.owner, call.name))
            .collect::<Vec<_>>(),
        vec!["acme/alpha".to_string(), "acme/beta".to_string()]
    );
    assert!(
        calls.iter().all(|call| call.etag.is_none()),
        "an initial fetch has no If-None-Match"
    );

    let alpha = record(&harness, "1001").await;
    assert_eq!(alpha.installation_id, "101");
    assert_eq!(alpha.owner_login, "acme");
    assert_eq!(alpha.name, "alpha");
    assert_eq!(alpha.full_name, "acme/alpha");
    assert_eq!(alpha.html_url, "https://github.com/acme/alpha");
    assert_eq!(alpha.description.as_deref(), Some("alpha description"));
    assert!(!alpha.private);
    assert!(!alpha.fork);
    assert!(!alpha.archived);
    assert_eq!(alpha.visibility, "public");
    assert_eq!(alpha.default_branch.as_deref(), Some("main"));
    assert_eq!(alpha.source_created_at, Some(1_600_000_000_000));
    assert_eq!(alpha.source_updated_at, Some(1_610_000_000_000));
    assert_eq!(alpha.source_pushed_at, Some(1_620_000_000_000));
    assert_eq!(alpha.etag.as_deref(), Some("etag-alpha-1"));
    assert_eq!(alpha.first_seen_at, now);
    assert_eq!(alpha.last_synced_at, now);
    assert_eq!(alpha.last_confirmed_at, now);
    let beta = record(&harness, "1002").await;
    assert_eq!(beta.full_name, "acme/beta");
    assert_eq!(beta.etag.as_deref(), Some("etag-beta-1"));

    assert_eq!(count(&harness, "github_repos").await, 2);
    assert_eq!(
        count(&harness, "github_sync_repositories").await,
        2,
        "syncing never adds or removes explicit selections"
    );
    assert_eq!(
        count(&harness, "activity_events").await,
        0,
        "first discovery is a baseline and must not fabricate an ActivityEvent"
    );

    // View contract: camelCase fields, per-repo diagnostics, no token anywhere.
    let view = get_github_repo(&harness.database, "1001", now)
        .await
        .unwrap();
    assert_eq!(view.repository_id, "1001");
    assert_eq!(view.last_sync_result, Some(SyncResult::Succeeded));
    assert!(view.last_sync_error.is_none());
    assert_eq!(view.freshness, DataFreshness::Fresh);
    assert_eq!(view.last_confirmed_at, now);
    let serialized = serde_json::to_string(&outcome).unwrap();
    for key in [
        "repositoryId",
        "installationId",
        "ownerLogin",
        "fullName",
        "htmlUrl",
        "description",
        "private",
        "fork",
        "archived",
        "visibility",
        "defaultBranch",
        "sourceCreatedAt",
        "sourceUpdatedAt",
        "sourcePushedAt",
        "firstSeenAt",
        "lastSyncedAt",
        "lastConfirmedAt",
        "freshness",
        "lastSyncResult",
        "lastSyncError",
        "refreshed",
        "failed",
    ] {
        assert!(
            serialized.contains(&format!("\"{key}\"")),
            "missing serialized view key {key}"
        );
    }
    assert!(!serialized.contains(ACCESS));
    assert!(!serialized.contains(REFRESH));
    let stored_text: Vec<String> = sqlx::query_scalar(
        "SELECT COALESCE(description,'') || COALESCE(etag,'') || COALESCE(visibility,'') \
                || COALESCE(default_branch,'') || full_name || html_url FROM github_repos",
    )
    .fetch_all(harness.database.pool())
    .await
    .unwrap();
    assert!(stored_text
        .iter()
        .all(|text| !text.contains(ACCESS) && !text.contains(REFRESH)));
}

#[tokio::test]
async fn etag_304_confirms_without_overwriting_snapshot() {
    let harness = Harness::connected().await;
    harness
        .select(&[("1001", "acme", "alpha")], T0 + 2_000)
        .await;
    let t1 = T0 + 10_000;
    harness.api.queue(
        "acme",
        "alpha",
        ok(snapshot("1001", "acme", "alpha"), "etag-a-1"),
    );
    let first = harness.sync(t1, &policy()).await.unwrap();
    assert_eq!(first.refreshed, 1);
    let after_first = record(&harness, "1001").await;

    let t2 = t1 + 5_000;
    harness
        .api
        .queue("acme", "alpha", not_modified(Some("etag-a-1")));
    let second = harness.sync(t2, &policy()).await.unwrap();
    assert_eq!(second.refreshed, 1);
    assert_eq!(second.failed, 0);

    let calls = harness.api.calls();
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[0].etag, None);
    assert_eq!(calls[1].etag.as_deref(), Some("etag-a-1"));

    let stored = record(&harness, "1001").await;
    assert_eq!(
        stored,
        GitHubRepoRecord {
            last_confirmed_at: t2,
            ..after_first.clone()
        },
        "304 only advances the confirmation and keeps the old snapshot and ETag"
    );
    assert_eq!(stored.last_synced_at, t1);
    assert_eq!(stored.first_seen_at, t1);
    assert_eq!(stored.description.as_deref(), Some("alpha description"));
    assert_eq!(stored.etag.as_deref(), Some("etag-a-1"));

    let latest = second.source.latest_sync.as_ref().unwrap();
    assert_eq!(latest.result, SyncResult::Succeeded);
    assert!(latest.error.is_none());
    assert!(latest.coverage[0].refreshed);
    assert_eq!(latest.coverage[0].confirmed_at, Some(t2));
    assert!(latest.coverage[0].reason.is_none());

    assert_eq!(count(&harness, "github_repos").await, 1);
    assert_eq!(count(&harness, "github_sync_repositories").await, 1);
    assert_eq!(count(&harness, "activity_events").await, 0);
    // connect auth success + first sync + 304 sync
    assert_eq!(sync_record_count(&harness).await, 3);

    let fresh = list_github_repos(&harness.database, t2 + GITHUB_TTL_MS)
        .await
        .unwrap();
    assert_eq!(fresh[0].freshness, DataFreshness::Fresh);
    assert_eq!(fresh[0].last_confirmed_at, t2);
    let stale = list_github_repos(&harness.database, t2 + GITHUB_TTL_MS + 1)
        .await
        .unwrap();
    assert_eq!(stale[0].freshness, DataFreshness::Stale);
    assert_eq!(stale[0].last_confirmed_at, t2);
}

#[tokio::test]
async fn not_modified_without_a_stored_snapshot_is_a_repo_failure() {
    let harness = Harness::connected().await;
    harness
        .select(&[("1001", "acme", "alpha")], T0 + 2_000)
        .await;
    let t1 = T0 + 10_000;
    harness
        .api
        .queue("acme", "alpha", not_modified(Some("etag-without-snapshot")));
    let outcome = harness.sync(t1, &policy()).await.unwrap();
    assert_eq!((outcome.refreshed, outcome.failed), (0, 1));
    let latest = outcome.source.latest_sync.as_ref().unwrap();
    assert_eq!(latest.result, SyncResult::Failed);
    let reason = coverage(latest, "1001").reason.as_ref().unwrap();
    assert_eq!(reason.code, "github-repo-snapshot-missing");
    assert!(!coverage(latest, "1001").refreshed);
    assert_eq!(coverage(latest, "1001").confirmed_at, None);
    assert_eq!(
        latest.error.as_ref().unwrap().code,
        "github-repo-snapshot-missing"
    );
    assert_eq!(
        count(&harness, "github_repos").await,
        0,
        "304 must not fabricate a snapshot"
    );
    assert_eq!(
        outcome.source.health.status,
        SourceHealthStatus::Available,
        "the failure is a SyncResult only"
    );
    assert_eq!(
        harness.auth().connection(t1).await.unwrap().state,
        GitHubConnectionState::Connected
    );
}

#[tokio::test]
async fn token_refresh_followed_by_partial_failure_keeps_repo_batch_as_latest_sync() {
    let harness = Harness::connected().await;
    harness
        .select(
            &[("1001", "acme", "alpha"), ("1002", "acme", "beta")],
            T0 + 2_000,
        )
        .await;
    // connect_account polled at T0+1_000 with expires_in 28_800 s; syncing at
    // the exact access expiry forces ensure_access_token to refresh the token.
    let refresh_now = T0 + 1_000 + 28_800_000;
    harness
        .auth_server
        .queue_refresh(Ok(refreshed_token_payload("ghu_refreshed_access_0026")));
    harness.api.queue(
        "acme",
        "alpha",
        ok(snapshot("1001", "acme", "alpha"), "etag-a-1"),
    );
    harness.api.queue(
        "acme",
        "beta",
        fetch_error(GitHubRepoFetchErrorKind::Server),
    );
    harness.api.queue(
        "acme",
        "beta",
        fetch_error(GitHubRepoFetchErrorKind::Server),
    );

    let outcome = harness.sync(refresh_now, &policy()).await.unwrap();
    assert_eq!((outcome.refreshed, outcome.failed), (1, 1));
    let calls = harness.api.calls();
    assert_eq!(calls.len(), 3);
    assert!(
        calls
            .iter()
            .all(|call| call.token == "ghu_refreshed_access_0026"),
        "the refreshed access token must be used for the repository batch"
    );

    // The refresh inserted a coverage-less SUCCEEDED record with the same
    // started_at=refresh_now. Insertion order (rowid) must make the repo batch
    // inserted last the deterministic latest_sync.
    let latest = outcome.source.latest_sync.as_ref().unwrap();
    assert_eq!(latest.result, SyncResult::Partial);
    assert_eq!(latest.started_at, refresh_now);
    assert!(latest.error.is_none());
    assert_eq!(latest.coverage.len(), 2);
    assert_eq!(latest.coverage[0].scope_key, "github_repo:1001");
    assert!(latest.coverage[0].refreshed);
    assert_eq!(latest.coverage[0].confirmed_at, Some(refresh_now));
    assert_eq!(latest.coverage[1].scope_key, "github_repo:1002");
    assert!(!latest.coverage[1].refreshed);
    assert_eq!(
        latest.coverage[1].reason.as_ref().unwrap().code,
        "github-server-error"
    );

    assert_eq!(outcome.source.history.len(), 3);
    assert_eq!(outcome.source.history[0].coverage.len(), 2);
    assert_eq!(outcome.source.history[0].result, SyncResult::Partial);
    assert_eq!(outcome.source.history[1].coverage.len(), 0);
    assert_eq!(outcome.source.history[1].result, SyncResult::Succeeded);
    assert_eq!(outcome.source.history[2].coverage.len(), 0);
    assert_eq!(outcome.source.health.status, SourceHealthStatus::Available);
    assert_eq!(outcome.source.health.checked_at, Some(refresh_now));
    assert_eq!(
        record(&harness, "1001").await.last_confirmed_at,
        refresh_now
    );
    assert!(GitHubRepoStore::new(harness.database.pool())
        .get("1002")
        .await
        .unwrap()
        .is_none());
}

#[tokio::test]
async fn rename_or_transfer_same_id_updates_in_place_and_keeps_one_identity() {
    let harness = Harness::connected().await;
    let selected_at = T0 + 2_000;
    harness
        .select(&[("42", "old-owner", "old-name")], selected_at)
        .await;
    let t1 = T0 + 10_000;
    harness.api.queue(
        "old-owner",
        "old-name",
        ok(snapshot("42", "old-owner", "old-name"), "etag-old"),
    );
    let first = harness.sync(t1, &policy()).await.unwrap();
    assert_eq!(first.refreshed, 1);

    // GitHub redirects the old name to the same repository id under a new owner/name.
    let t2 = t1 + 5_000;
    harness.api.queue(
        "old-owner",
        "old-name",
        ok(snapshot("42", "new-owner", "new-name"), "etag-new"),
    );
    let second = harness.sync(t2, &policy()).await.unwrap();
    assert_eq!(second.refreshed, 1);
    assert_eq!(second.repos.len(), 1);

    let renamed = record(&harness, "42").await;
    assert_eq!(renamed.owner_login, "new-owner");
    assert_eq!(renamed.name, "new-name");
    assert_eq!(renamed.full_name, "new-owner/new-name");
    assert_eq!(renamed.html_url, "https://github.com/new-owner/new-name");
    assert_eq!(renamed.first_seen_at, t1);
    assert_eq!(renamed.last_synced_at, t2);
    assert_eq!(renamed.last_confirmed_at, t2);
    assert_eq!(renamed.etag.as_deref(), Some("etag-new"));

    let selected: (String, String, String, String, i64, i64, String) = sqlx::query_as(
        "SELECT owner_login, name, full_name, html_url, selected_at, updated_at, installation_id \
         FROM github_sync_repositories WHERE repository_id = '42'",
    )
    .fetch_one(harness.database.pool())
    .await
    .unwrap();
    assert_eq!(
        selected,
        (
            "new-owner".to_string(),
            "new-name".to_string(),
            "new-owner/new-name".to_string(),
            "https://github.com/new-owner/new-name".to_string(),
            selected_at,
            t2,
            "101".to_string(),
        ),
        "identity metadata is refreshed in place; selected_at and installation_id survive"
    );

    // The next request follows the new name and carries the new ETag.
    let t3 = t2 + 5_000;
    harness
        .api
        .queue("new-owner", "new-name", not_modified(Some("etag-new")));
    let third = harness.sync(t3, &policy()).await.unwrap();
    assert_eq!(third.refreshed, 1);
    let calls = harness.api.calls();
    assert_eq!(calls.len(), 3);
    assert_eq!(
        (
            calls[0].owner.as_str(),
            calls[0].name.as_str(),
            calls[0].etag.as_deref()
        ),
        ("old-owner", "old-name", None)
    );
    assert_eq!(
        (
            calls[1].owner.as_str(),
            calls[1].name.as_str(),
            calls[1].etag.as_deref()
        ),
        ("old-owner", "old-name", Some("etag-old"))
    );
    assert_eq!(
        (
            calls[2].owner.as_str(),
            calls[2].name.as_str(),
            calls[2].etag.as_deref()
        ),
        ("new-owner", "new-name", Some("etag-new"))
    );
    assert_eq!(count(&harness, "github_repos").await, 1);
    let before_mismatch = record(&harness, "42").await;

    // A 200 whose id differs from the selected id must never overwrite the index-42 snapshot.
    let t4 = t3 + 5_000;
    harness.api.queue(
        "new-owner",
        "new-name",
        ok(snapshot("99", "new-owner", "new-name"), "etag-impostor"),
    );
    let mismatched = harness.sync(t4, &policy()).await.unwrap();
    assert_eq!(mismatched.refreshed, 0);
    assert_eq!(mismatched.failed, 1);
    let latest = mismatched.source.latest_sync.as_ref().unwrap();
    assert_eq!(latest.result, SyncResult::Failed);
    assert_eq!(latest.coverage.len(), 1);
    assert!(!latest.coverage[0].refreshed);
    assert_eq!(latest.coverage[0].confirmed_at, None);
    assert_eq!(
        latest.coverage[0].reason.as_ref().unwrap().code,
        "github-repo-identity-mismatch"
    );
    assert_eq!(
        latest.error.as_ref().unwrap().code,
        "github-repo-identity-mismatch"
    );
    let after_mismatch = record(&harness, "42").await;
    assert_eq!(
        after_mismatch, before_mismatch,
        "identity mismatch never overwrites the snapshot, ETag or confirmation"
    );
    assert!(GitHubRepoStore::new(harness.database.pool())
        .get("99")
        .await
        .unwrap()
        .is_none());
    let view = get_github_repo(&harness.database, "42", t4).await.unwrap();
    assert_eq!(view.full_name, "new-owner/new-name");
    assert_eq!(view.last_sync_result, Some(SyncResult::Failed));
    assert_eq!(
        view.last_sync_error.as_ref().unwrap().code,
        "github-repo-identity-mismatch"
    );
    assert_eq!(count(&harness, "github_repos").await, 1);
}

fn mutate(snapshot: &mut GitHubRepoSnapshot, description: &str) {
    snapshot.description = Some(description.to_string());
}

#[tokio::test]
async fn failure_and_partial_page_keep_old_snapshots_and_only_advance_refreshed_scopes() {
    let harness = Harness::connected().await;
    harness
        .select(
            &[("1001", "acme", "alpha"), ("1002", "acme", "beta")],
            T0 + 2_000,
        )
        .await;
    let t1 = T0 + 10_000;
    let mut alpha_v1 = snapshot("1001", "acme", "alpha");
    mutate(&mut alpha_v1, "alpha v1");
    let mut beta_v1 = snapshot("1002", "acme", "beta");
    mutate(&mut beta_v1, "beta v1");
    harness.api.queue("acme", "alpha", ok(alpha_v1, "etag-a-1"));
    harness.api.queue("acme", "beta", ok(beta_v1, "etag-b-1"));
    let first = harness.sync(t1, &policy()).await.unwrap();
    assert_eq!(
        first.source.latest_sync.as_ref().unwrap().result,
        SyncResult::Succeeded
    );
    let alpha_before = record(&harness, "1001").await;
    let beta_before = record(&harness, "1002").await;

    // A refreshes (200). B hits a transient server error twice (bounded retry)
    // and keeps its old snapshot, ETag and confirmation.
    let t2 = t1 + 5_000;
    let mut alpha_v2 = snapshot("1001", "acme", "alpha");
    mutate(&mut alpha_v2, "alpha v2");
    harness.api.queue("acme", "alpha", ok(alpha_v2, "etag-a-2"));
    harness.api.queue(
        "acme",
        "beta",
        fetch_error(GitHubRepoFetchErrorKind::Server),
    );
    harness.api.queue(
        "acme",
        "beta",
        fetch_error(GitHubRepoFetchErrorKind::Server),
    );
    let partial = harness.sync(t2, &policy()).await.unwrap();
    assert_eq!((partial.refreshed, partial.failed), (1, 1));
    let latest = partial.source.latest_sync.as_ref().unwrap();
    assert_eq!(latest.result, SyncResult::Partial);
    assert!(latest.error.is_none());
    assert_eq!(latest.coverage.len(), 2);
    assert_eq!(latest.coverage[0].scope_key, "github_repo:1001");
    assert_eq!(latest.coverage[1].scope_key, "github_repo:1002");
    assert!(coverage(latest, "1001").refreshed);
    assert_eq!(coverage(latest, "1001").confirmed_at, Some(t2));
    assert!(!coverage(latest, "1002").refreshed);
    assert_eq!(coverage(latest, "1002").confirmed_at, None);
    assert_eq!(
        coverage(latest, "1002").reason.as_ref().unwrap().code,
        "github-server-error"
    );

    let alpha_t2 = record(&harness, "1001").await;
    assert_eq!(alpha_t2.description.as_deref(), Some("alpha v2"));
    assert_eq!(alpha_t2.etag.as_deref(), Some("etag-a-2"));
    assert_eq!(
        (alpha_t2.last_synced_at, alpha_t2.last_confirmed_at),
        (t2, t2)
    );
    let beta_t2 = record(&harness, "1002").await;
    assert_eq!(
        beta_t2, beta_before,
        "a failed repo keeps its snapshot, ETag, last_synced_at and last_confirmed_at"
    );

    let source = get_source(&harness.database, GITHUB_SOURCE_ID, t2)
        .await
        .unwrap();
    assert_eq!(source.health.status, SourceHealthStatus::Available);
    let scope_b = source
        .scopes
        .iter()
        .find(|scope| scope.scope_key == "github_repo:1002")
        .unwrap();
    assert!(!scope_b.refreshed_in_latest);
    assert_eq!(scope_b.reason.as_ref().unwrap().code, "github-server-error");
    assert_eq!(scope_b.last_confirmed_at, Some(t1));
    assert_eq!(scope_b.freshness, DataFreshness::Fresh);
    let view_b = get_github_repo(&harness.database, "1002", t2)
        .await
        .unwrap();
    assert_eq!(view_b.last_sync_result, Some(SyncResult::Failed));
    assert_eq!(
        view_b.last_sync_error.as_ref().unwrap().code,
        "github-server-error"
    );
    let view_a = get_github_repo(&harness.database, "1001", t2)
        .await
        .unwrap();
    assert_eq!(view_a.last_sync_result, Some(SyncResult::Succeeded));
    assert!(view_a.last_sync_error.is_none());
    assert_eq!(alpha_before.last_confirmed_at, t1);

    // Next round: only B succeeds (A now 404s) -> PARTIAL, and B recovers.
    let t3 = t2 + 5_000;
    harness.api.queue(
        "acme",
        "alpha",
        fetch_error(GitHubRepoFetchErrorKind::NotFound),
    );
    let mut beta_v2 = snapshot("1002", "acme", "beta");
    mutate(&mut beta_v2, "beta v2");
    harness.api.queue("acme", "beta", ok(beta_v2, "etag-b-2"));
    let recovered = harness.sync(t3, &policy()).await.unwrap();
    assert_eq!((recovered.refreshed, recovered.failed), (1, 1));
    let latest = recovered.source.latest_sync.as_ref().unwrap();
    assert_eq!(latest.result, SyncResult::Partial);
    assert!(!coverage(latest, "1001").refreshed);
    assert_eq!(
        coverage(latest, "1001").reason.as_ref().unwrap().code,
        "github-repository-not-found"
    );
    assert!(coverage(latest, "1002").refreshed);
    let beta_t3 = record(&harness, "1002").await;
    assert_eq!(beta_t3.description.as_deref(), Some("beta v2"));
    assert_eq!(beta_t3.etag.as_deref(), Some("etag-b-2"));
    assert_eq!(
        (beta_t3.last_synced_at, beta_t3.last_confirmed_at),
        (t3, t3)
    );
    let alpha_t3 = record(&harness, "1001").await;
    assert_eq!(
        alpha_t3, alpha_t2,
        "an unrefreshed scope keeps the last successful snapshot and confirmation"
    );
    assert_eq!(
        get_github_repo(&harness.database, "1002", t3)
            .await
            .unwrap()
            .last_sync_result,
        Some(SyncResult::Succeeded)
    );

    // Every repo fails: FAILED, first reason as batch error, health untouched,
    // and freshness still follows the last successful confirmations.
    let t4 = t3 + 5_000;
    for _ in 0..2 {
        harness.api.queue(
            "acme",
            "alpha",
            fetch_error(GitHubRepoFetchErrorKind::Server),
        );
    }
    for _ in 0..2 {
        harness.api.queue(
            "acme",
            "beta",
            fetch_error(GitHubRepoFetchErrorKind::Server),
        );
    }
    let failed = harness.sync(t4, &policy()).await.unwrap();
    assert_eq!((failed.refreshed, failed.failed), (0, 2));
    let latest = failed.source.latest_sync.as_ref().unwrap();
    assert_eq!(latest.result, SyncResult::Failed);
    assert_eq!(latest.error.as_ref().unwrap().code, "github-server-error");
    assert!(latest.coverage.iter().all(|coverage| {
        !coverage.refreshed
            && coverage.confirmed_at.is_none()
            && coverage.reason.as_ref().unwrap().code == "github-server-error"
    }));
    assert_eq!(failed.source.health.status, SourceHealthStatus::Available);
    assert_eq!(failed.source.health.checked_at, Some(t3));
    assert!(failed.source.health.reason.is_none());
    assert_eq!(record(&harness, "1001").await, alpha_t3);
    assert_eq!(record(&harness, "1002").await, beta_t3);

    let within_ttl = list_github_repos(&harness.database, t4 + 100)
        .await
        .unwrap();
    assert!(
        within_ttl
            .iter()
            .all(|repo| repo.freshness == DataFreshness::Fresh),
        "a failed sync does not immediately make TTL-fresh data stale"
    );
    let alpha_after = within_ttl
        .iter()
        .find(|repo| repo.repository_id == "1001")
        .unwrap();
    assert_eq!(alpha_after.last_sync_result, Some(SyncResult::Failed));
    assert_eq!(
        alpha_after.last_sync_error.as_ref().unwrap().code,
        "github-server-error"
    );
    let stale_at = t3 + GITHUB_TTL_MS + 1;
    let stale = list_github_repos(&harness.database, stale_at)
        .await
        .unwrap();
    assert!(stale
        .iter()
        .all(|repo| repo.freshness == DataFreshness::Stale));
    let source_stale = get_source(&harness.database, GITHUB_SOURCE_ID, stale_at)
        .await
        .unwrap();
    assert_eq!(source_stale.health.status, SourceHealthStatus::Available);
    assert_eq!(source_stale.health.checked_at, Some(t3));
    assert_eq!(source_stale.freshness, DataFreshness::Stale);
}

#[tokio::test]
async fn batch_transaction_rolls_back_snapshots_when_coverage_insert_fails() {
    let harness = Harness::connected().await;
    harness
        .select(
            &[("1001", "acme", "alpha"), ("1002", "acme", "beta")],
            T0 + 2_000,
        )
        .await;
    let t1 = T0 + 10_000;
    harness.api.queue(
        "acme",
        "alpha",
        ok(snapshot("1001", "acme", "alpha"), "etag-a-1"),
    );
    harness.api.queue(
        "acme",
        "beta",
        ok(snapshot("1002", "acme", "beta"), "etag-b-1"),
    );
    let first = harness.sync(t1, &policy()).await.unwrap();
    assert_eq!(first.refreshed, 2);
    let alpha_before = record(&harness, "1001").await;
    let beta_before = record(&harness, "1002").await;
    let health_before = get_source(&harness.database, GITHUB_SOURCE_ID, t1)
        .await
        .unwrap()
        .health;
    let history_before = sync_record_count(&harness).await;
    let coverage_before = count(&harness, "source_sync_coverage").await;
    let selection_before: (String, String, String, String, i64, i64) = sqlx::query_as(
        "SELECT owner_login, name, full_name, html_url, selected_at, updated_at \
         FROM github_sync_repositories WHERE repository_id = '1001'",
    )
    .fetch_one(harness.database.pool())
    .await
    .unwrap();

    // Fail the coverage insert for the second scope. By then this batch has
    // already upserted both snapshots, refreshed selection metadata, confirmed
    // the 304 and inserted the sync record + first coverage inside the one
    // transaction; the abort must roll all of that back.
    sqlx::query(
        "CREATE TRIGGER inject_coverage_failure \
         BEFORE INSERT ON source_sync_coverage \
         WHEN NEW.scope_key = 'github_repo:1002' \
         BEGIN SELECT RAISE(ABORT, 'injected coverage failure'); END",
    )
    .execute(harness.database.pool())
    .await
    .unwrap();

    let t2 = t1 + 5_000;
    harness.api.queue(
        "acme",
        "alpha",
        ok(
            snapshot("1001", "renamed-owner", "renamed-alpha"),
            "etag-a-2",
        ),
    );
    harness
        .api
        .queue("acme", "beta", not_modified(Some("etag-b-1")));
    let error = harness.sync(t2, &policy()).await.unwrap_err();
    assert_eq!(error.code, "database-error");
    assert!(!error.message.contains(ACCESS));

    assert_eq!(
        record(&harness, "1001").await,
        alpha_before,
        "the 200 snapshot/ETag/confirmation and the selection identity update roll back"
    );
    assert_eq!(
        record(&harness, "1002").await,
        beta_before,
        "the 304 confirmation/ETag roll back"
    );
    assert_eq!(sync_record_count(&harness).await, history_before);
    assert_eq!(
        count(&harness, "source_sync_coverage").await,
        coverage_before
    );
    let health_after = get_source(&harness.database, GITHUB_SOURCE_ID, t2)
        .await
        .unwrap()
        .health;
    assert_eq!(
        (
            health_after.status,
            health_after.reason,
            health_after.checked_at
        ),
        (
            health_before.status,
            health_before.reason,
            health_before.checked_at
        ),
        "the AVAILABLE health update is inside the rolled-back transaction"
    );
    let selection_after: (String, String, String, String, i64, i64) = sqlx::query_as(
        "SELECT owner_login, name, full_name, html_url, selected_at, updated_at \
         FROM github_sync_repositories WHERE repository_id = '1001'",
    )
    .fetch_one(harness.database.pool())
    .await
    .unwrap();
    assert_eq!(selection_after, selection_before);
    assert_eq!(
        record(&harness, "1001").await.full_name,
        "acme/alpha",
        "rolled back identity still drives the next request by the old name"
    );

    sqlx::query("DROP TRIGGER inject_coverage_failure")
        .execute(harness.database.pool())
        .await
        .unwrap();

    // Removing the injected failure lets the same batch commit cleanly.
    let t3 = t2 + 5_000;
    harness.api.queue(
        "acme",
        "alpha",
        ok(
            snapshot("1001", "renamed-owner", "renamed-alpha"),
            "etag-a-2",
        ),
    );
    harness
        .api
        .queue("acme", "beta", not_modified(Some("etag-b-1")));
    let recovered = harness.sync(t3, &policy()).await.unwrap();
    assert_eq!((recovered.refreshed, recovered.failed), (2, 0));
    let latest = recovered.source.latest_sync.as_ref().unwrap();
    assert_eq!(latest.result, SyncResult::Succeeded);
    assert_eq!(latest.coverage.len(), 2);
    let calls = harness.api.calls();
    assert_eq!(
        (
            calls[2].owner.as_str(),
            calls[2].name.as_str(),
            calls[2].etag.as_deref()
        ),
        ("acme", "alpha", Some("etag-a-1")),
        "the rolled-back batch did not advance the stored ETag"
    );
    assert_eq!(
        (
            calls[3].owner.as_str(),
            calls[3].name.as_str(),
            calls[3].etag.as_deref()
        ),
        ("acme", "beta", Some("etag-b-1"))
    );
    assert_eq!(calls[4].etag.as_deref(), Some("etag-a-1"));
    assert_eq!(calls[5].etag.as_deref(), Some("etag-b-1"));
    let alpha_after = record(&harness, "1001").await;
    assert_eq!(alpha_after.owner_login, "renamed-owner");
    assert_eq!(alpha_after.full_name, "renamed-owner/renamed-alpha");
    assert_eq!(alpha_after.etag.as_deref(), Some("etag-a-2"));
    assert_eq!(sync_record_count(&harness).await, history_before + 1);
}

#[tokio::test]
async fn bounded_retries_for_transient_errors_but_no_limit_hammering() {
    let harness = Harness::connected().await;
    harness
        .select(&[("1001", "acme", "alpha")], T0 + 2_000)
        .await;
    let t1 = T0 + 10_000;
    for _ in 0..2 {
        harness.api.queue(
            "acme",
            "alpha",
            fetch_error(GitHubRepoFetchErrorKind::Server),
        );
    }
    let failed = harness.sync(t1, &policy()).await.unwrap();
    assert_eq!(
        harness.api.call_count(),
        2,
        "server errors stop at max_attempts"
    );
    assert_eq!(failed.refreshed, 0);
    assert_eq!(failed.failed, 1);
    let latest = failed.source.latest_sync.as_ref().unwrap();
    assert_eq!(latest.result, SyncResult::Failed);
    assert_eq!(
        coverage(latest, "1001").reason.as_ref().unwrap().code,
        "github-server-error"
    );
    assert_eq!(failed.source.health.status, SourceHealthStatus::Available);

    // A transient failure followed by a success produces one snapshot/confirmation.
    let t2 = t1 + 5_000;
    harness.api.queue(
        "acme",
        "alpha",
        fetch_error(GitHubRepoFetchErrorKind::Network),
    );
    harness.api.queue(
        "acme",
        "alpha",
        ok(snapshot("1001", "acme", "alpha"), "etag-a-1"),
    );
    let recovered = harness.sync(t2, &policy()).await.unwrap();
    assert_eq!(harness.api.call_count(), 4);
    assert_eq!(recovered.refreshed, 1);
    assert_eq!(recovered.failed, 0);
    let alpha = record(&harness, "1001").await;
    assert_eq!(alpha.etag.as_deref(), Some("etag-a-1"));
    assert_eq!(alpha.last_confirmed_at, t2);
    assert_eq!(count(&harness, "github_repos").await, 1);
    assert_eq!(sync_record_count(&harness).await, 3);

    // A zero attempt budget is treated as one attempt: never more than one call.
    let t3 = t2 + 5_000;
    harness.api.queue(
        "acme",
        "alpha",
        fetch_error(GitHubRepoFetchErrorKind::Server),
    );
    let one = harness
        .sync(
            t3,
            &GitHubRepoSyncPolicy {
                max_attempts: 0,
                retry_backoff_ms: 0,
            },
        )
        .await
        .unwrap();
    assert_eq!(harness.api.call_count(), 5);
    assert_eq!(one.failed, 1);
    assert_eq!(count(&harness, "github_repos").await, 1);
}

#[tokio::test]
async fn rate_limit_is_not_retried_or_treated_as_revocation() {
    let harness = Harness::connected().await;
    harness
        .select(&[("1001", "acme", "alpha")], T0 + 2_000)
        .await;
    let t1 = T0 + 10_000;
    harness.api.queue(
        "acme",
        "alpha",
        Err(GitHubRepoFetchError {
            kind: GitHubRepoFetchErrorKind::RateLimited,
            retry_after_seconds: Some(17),
        }),
    );
    let outcome = harness.sync(t1, &policy()).await.unwrap();
    assert_eq!(
        harness.api.call_count(),
        1,
        "rate limits are never auto-retried"
    );
    assert_eq!(outcome.refreshed, 0);
    let latest = outcome.source.latest_sync.as_ref().unwrap();
    assert_eq!(latest.result, SyncResult::Failed);
    let reason = coverage(latest, "1001").reason.as_ref().unwrap().clone();
    assert_eq!(reason.code, "github-rate-limited");
    assert!(reason.message.contains("17"), "message: {}", reason.message);
    assert!(reason.message.contains("秒"), "message: {}", reason.message);
    assert!(!reason.message.contains(ACCESS));
    assert!(!reason.message.contains(REFRESH));

    // A rate limit without a Retry-After uses the generic fixed message.
    let t2 = t1 + 5_000;
    harness.api.queue(
        "acme",
        "alpha",
        fetch_error(GitHubRepoFetchErrorKind::RateLimited),
    );
    let generic = harness.sync(t2, &policy()).await.unwrap();
    assert_eq!(harness.api.call_count(), 2);
    let reason = coverage(generic.source.latest_sync.as_ref().unwrap(), "1001")
        .reason
        .as_ref()
        .unwrap()
        .clone();
    assert_eq!(reason.code, "github-rate-limited");
    assert!(reason.message.contains("稍后重试"));
    assert!(!reason.message.contains("秒后"));

    assert_eq!(
        harness.auth().connection(t2).await.unwrap().state,
        GitHubConnectionState::Connected
    );
    assert!(harness.store.load().unwrap().is_some());
    assert_eq!(
        get_source(&harness.database, GITHUB_SOURCE_ID, t2)
            .await
            .unwrap()
            .health
            .status,
        SourceHealthStatus::Available
    );
}

#[tokio::test]
async fn rate_limit_stops_remaining_requests_and_marks_all_remaining_scopes() {
    let harness = Harness::connected().await;
    harness
        .select(
            &[
                ("1001", "acme", "alpha"),
                ("1002", "acme", "beta"),
                ("1003", "acme", "gamma"),
            ],
            T0 + 2_000,
        )
        .await;
    let t1 = T0 + 10_000;
    harness.api.queue(
        "acme",
        "alpha",
        Err(GitHubRepoFetchError {
            kind: GitHubRepoFetchErrorKind::RateLimited,
            retry_after_seconds: Some(23),
        }),
    );
    // No responses are scripted for beta/gamma: a token-wide rate limit must
    // stop the batch before they are requested.
    let outcome = harness.sync(t1, &policy()).await.unwrap();
    assert_eq!(
        harness.api.call_count(),
        1,
        "the rate limit stops the remaining requests"
    );
    assert_eq!(outcome.refreshed, 0);
    assert_eq!(outcome.failed, 3);
    let latest = outcome.source.latest_sync.as_ref().unwrap();
    assert_eq!(latest.result, SyncResult::Failed);
    assert_eq!(latest.coverage.len(), 3);
    assert_eq!(
        latest
            .coverage
            .iter()
            .map(|coverage| coverage.scope_key.clone())
            .collect::<Vec<_>>(),
        vec![
            "github_repo:1001".to_string(),
            "github_repo:1002".to_string(),
            "github_repo:1003".to_string()
        ]
    );
    for repository_id in ["1001", "1002", "1003"] {
        let coverage = coverage(latest, repository_id);
        assert!(!coverage.refreshed);
        assert_eq!(coverage.confirmed_at, None);
        let reason = coverage.reason.as_ref().unwrap();
        assert_eq!(reason.code, "github-rate-limited");
        assert!(reason.message.contains("23"), "message: {}", reason.message);
        assert!(reason.message.contains("秒"), "message: {}", reason.message);
        assert!(!reason.message.contains(ACCESS));
    }
    assert_eq!(latest.error.as_ref().unwrap().code, "github-rate-limited");
    assert_eq!(count(&harness, "github_repos").await, 0);
    assert_eq!(
        harness.auth().connection(t1).await.unwrap().state,
        GitHubConnectionState::Connected
    );
    assert!(harness.store.load().unwrap().is_some());
    assert_eq!(
        get_source(&harness.database, GITHUB_SOURCE_ID, t1)
            .await
            .unwrap()
            .health
            .status,
        SourceHealthStatus::Available,
        "a rate limit is a SyncResult only and does not change health"
    );
}

#[tokio::test]
async fn unauthorized_stops_the_batch_and_revokes_authorization_once() {
    let harness = Harness::connected().await;
    harness
        .select(
            &[("1001", "acme", "alpha"), ("1002", "acme", "beta")],
            T0 + 2_000,
        )
        .await;
    let t1 = T0 + 10_000;
    // Only alpha is scripted: beta must never be requested after the 401.
    harness.api.queue(
        "acme",
        "alpha",
        fetch_error(GitHubRepoFetchErrorKind::Unauthorized),
    );
    let error = harness.sync(t1, &policy()).await.unwrap_err();
    assert_eq!(error.code, "github-authorization-revoked");
    let calls = harness.api.calls();
    assert_eq!(calls.len(), 1);
    assert_eq!(
        (calls[0].owner.as_str(), calls[0].name.as_str()),
        ("acme", "alpha")
    );
    assert!(
        harness.store.load().unwrap().is_none(),
        "revocation clears the local secret"
    );
    assert_eq!(
        harness.auth().connection(t1).await.unwrap().state,
        GitHubConnectionState::ReauthRequired
    );

    let source = get_source(&harness.database, GITHUB_SOURCE_ID, t1)
        .await
        .unwrap();
    assert_eq!(source.health.status, SourceHealthStatus::PermissionDenied);
    assert_eq!(
        source.health.reason.as_ref().unwrap().code,
        "github-authorization-revoked"
    );
    // The coverage-carrying batch inserted last is latest_sync deterministically
    // (insertion-order tie-break), not the coverage-less 0024 auth failure.
    let latest = source.latest_sync.as_ref().expect("latest sync");
    assert_eq!(latest.result, SyncResult::Failed);
    assert_eq!(latest.coverage.len(), 2);
    assert_eq!(
        latest.error.as_ref().unwrap().code,
        "github-authorization-revoked"
    );
    assert!(source
        .history
        .iter()
        .any(|record| record.coverage.is_empty() && record.result == SyncResult::Failed));
    let batch = source
        .history
        .iter()
        .find(|record| record.coverage.len() == 2)
        .expect("the sync batch coverage record is persisted");
    assert_eq!(batch.result, SyncResult::Failed);
    assert_eq!(
        batch.error.as_ref().unwrap().code,
        "github-authorization-revoked"
    );
    assert_eq!(
        batch
            .coverage
            .iter()
            .map(|coverage| coverage.scope_key.clone())
            .collect::<Vec<_>>(),
        vec![
            "github_repo:1001".to_string(),
            "github_repo:1002".to_string()
        ]
    );
    assert!(batch.coverage.iter().all(|coverage| {
        !coverage.refreshed
            && coverage.confirmed_at.is_none()
            && coverage.reason.as_ref().unwrap().code == "github-authorization-revoked"
    }));
    let auth_failures = source
        .history
        .iter()
        .filter(|record| record.result == SyncResult::Failed && record.coverage.is_empty())
        .count();
    assert_eq!(
        auth_failures, 1,
        "handle_api_unauthorized ran exactly once (one 0024 auth failure record)"
    );
    assert_eq!(
        source.history.len(),
        3,
        "connect success + one 0024 auth failure + one coverage-carrying batch"
    );
    assert_eq!(count(&harness, "github_repos").await, 0);
    assert!(
        devdesk_lib::github_sync::active_sync_repositories(&harness.database, t1)
            .await
            .unwrap()
            .is_empty(),
        "a revoked connection is no longer a sync target"
    );
}

#[tokio::test]
async fn unauthorized_after_an_earlier_refresh_keeps_permission_denied_for_the_batch() {
    let harness = Harness::connected().await;
    harness
        .select(
            &[
                ("1001", "acme", "alpha"),
                ("1002", "acme", "beta"),
                ("1003", "acme", "gamma"),
            ],
            T0 + 2_000,
        )
        .await;
    let now = T0 + 10_000;
    // Sorted order is alpha, beta, gamma. alpha refreshes (200), beta returns
    // 401; gamma is never requested.
    harness.api.queue(
        "acme",
        "alpha",
        ok(snapshot("1001", "acme", "alpha"), "etag-a-1"),
    );
    harness.api.queue(
        "acme",
        "beta",
        fetch_error(GitHubRepoFetchErrorKind::Unauthorized),
    );
    let error = harness.sync(now, &policy()).await.unwrap_err();
    assert_eq!(error.code, "github-authorization-revoked");
    let calls = harness.api.calls();
    assert_eq!(calls.len(), 2, "the 401 stops the batch before gamma");
    assert_eq!(
        (calls[0].owner.as_str(), calls[0].name.as_str()),
        ("acme", "alpha")
    );
    assert_eq!(
        (calls[1].owner.as_str(), calls[1].name.as_str()),
        ("acme", "beta")
    );

    // The earlier 200 belongs to this batch, but it must not turn Source health
    // back to AVAILABLE after handle_api_unauthorized set PERMISSION_DENIED.
    assert_eq!(
        harness.auth().connection(now).await.unwrap().state,
        GitHubConnectionState::ReauthRequired
    );
    assert!(harness.store.load().unwrap().is_none());
    let source = get_source(&harness.database, GITHUB_SOURCE_ID, now)
        .await
        .unwrap();
    assert_eq!(
        source.health.status,
        SourceHealthStatus::PermissionDenied,
        "a later 401 must not be overwritten by AVAILABLE from an earlier refreshed repo"
    );
    assert_eq!(
        source.health.reason.as_ref().unwrap().code,
        "github-authorization-revoked"
    );
    assert_eq!(source.health.checked_at, Some(now));

    // The batch inserted last is deterministic latest_sync, with the 200 scope
    // refreshed and current + remaining scopes failed as revoked.
    let latest = source.latest_sync.as_ref().expect("latest sync");
    assert_eq!(latest.result, SyncResult::Partial);
    assert!(latest.error.is_none());
    assert_eq!(latest.coverage.len(), 3);
    assert_eq!(
        latest
            .coverage
            .iter()
            .map(|coverage| coverage.scope_key.as_str())
            .collect::<Vec<_>>(),
        vec!["github_repo:1001", "github_repo:1002", "github_repo:1003"]
    );
    assert!(latest.coverage[0].refreshed);
    assert_eq!(latest.coverage[0].confirmed_at, Some(now));
    assert!(latest.coverage[0].reason.is_none());
    for coverage in &latest.coverage[1..] {
        assert!(!coverage.refreshed);
        assert_eq!(coverage.confirmed_at, None);
        assert_eq!(
            coverage.reason.as_ref().unwrap().code,
            "github-authorization-revoked"
        );
    }

    let store = GitHubRepoStore::new(harness.database.pool());
    assert!(store.get("1001").await.unwrap().is_some());
    assert!(store.get("1002").await.unwrap().is_none());
    assert!(store.get("1003").await.unwrap().is_none());
    assert_eq!(count(&harness, "github_sync_repositories").await, 3);
    assert!(
        devdesk_lib::github_sync::active_sync_repositories(&harness.database, now)
            .await
            .unwrap()
            .is_empty()
    );
}

#[tokio::test]
async fn permission_denied_403_only_fails_that_repo_and_does_not_revoke_connection() {
    let harness = Harness::connected().await;
    harness
        .select(
            &[("1001", "acme", "alpha"), ("1002", "acme", "beta")],
            T0 + 2_000,
        )
        .await;
    let t1 = T0 + 10_000;
    harness.api.queue(
        "acme",
        "alpha",
        fetch_error(GitHubRepoFetchErrorKind::PermissionDenied),
    );
    harness.api.queue(
        "acme",
        "beta",
        ok(snapshot("1002", "acme", "beta"), "etag-b-1"),
    );
    let outcome = harness.sync(t1, &policy()).await.unwrap();
    assert_eq!((outcome.refreshed, outcome.failed), (1, 1));
    let latest = outcome.source.latest_sync.as_ref().unwrap();
    assert_eq!(latest.result, SyncResult::Partial);
    assert_eq!(
        coverage(latest, "1001").reason.as_ref().unwrap().code,
        "github-permission-denied"
    );
    assert!(coverage(latest, "1002").refreshed);
    assert_eq!(harness.api.call_count(), 2, "403 is not retried");
    assert_eq!(
        harness.auth().connection(t1).await.unwrap().state,
        GitHubConnectionState::Connected
    );
    assert!(harness.store.load().unwrap().is_some());
    assert_eq!(outcome.source.health.status, SourceHealthStatus::Available);
    let store = GitHubRepoStore::new(harness.database.pool());
    assert!(store.get("1001").await.unwrap().is_none());
    assert!(store.get("1002").await.unwrap().is_some());
}

#[tokio::test]
async fn only_active_targets_are_syncable_and_disconnect_blocks_any_request() {
    // Not connected and nothing selected: no target, no API call, no SyncRecord.
    let fresh = Harness::new().await;
    let error = fresh.sync(T0, &policy()).await.unwrap_err();
    assert_eq!(error.code, "github-no-active-repositories");
    assert_eq!(fresh.api.call_count(), 0);
    assert_eq!(count(&fresh, "source_sync_records").await, 0);

    // Connected but nothing selected: same.
    let harness = Harness::connected().await;
    let records_before = sync_record_count(&harness).await;
    let error = harness.sync(T0 + 5_000, &policy()).await.unwrap_err();
    assert_eq!(error.code, "github-no-active-repositories");
    assert_eq!(harness.api.call_count(), 0);
    assert_eq!(sync_record_count(&harness).await, records_before);

    // One real sync, then make the selection's Source inactive.
    harness
        .select(&[("1001", "acme", "alpha")], T0 + 2_000)
        .await;
    let t1 = T0 + 10_000;
    harness.api.queue(
        "acme",
        "alpha",
        ok(snapshot("1001", "acme", "alpha"), "etag-a-1"),
    );
    let saved = harness.sync(t1, &policy()).await.unwrap();
    assert_eq!(saved.refreshed, 1);
    let records_after_sync = sync_record_count(&harness).await;

    set_source_enabled(&harness.database, GITHUB_SOURCE_ID, false, t1 + 100)
        .await
        .unwrap();
    let error = harness.sync(t1 + 100, &policy()).await.unwrap_err();
    assert_eq!(error.code, "github-no-active-repositories");
    assert_eq!(harness.api.call_count(), 1);
    assert_eq!(sync_record_count(&harness).await, records_after_sync);
    let enabled = set_source_enabled(&harness.database, GITHUB_SOURCE_ID, true, t1 + 200)
        .await
        .unwrap();
    assert!(enabled.enabled);

    // Disconnected: selection rows and historical snapshots survive locally,
    // but the API is never called.
    let disconnected = harness.auth().clear_credentials(t1 + 300).await.unwrap();
    assert_eq!(disconnected.state, GitHubConnectionState::Disconnected);
    let error = harness.sync(t1 + 300, &policy()).await.unwrap_err();
    assert_eq!(error.code, "github-no-active-repositories");
    assert_eq!(harness.api.call_count(), 1);
    assert_eq!(sync_record_count(&harness).await, records_after_sync);
    let selected = devdesk_lib::github_sync::list_selected_repositories(&harness.database)
        .await
        .unwrap();
    assert_eq!(
        selected
            .iter()
            .map(|repository| repository.repository_id.as_str())
            .collect::<Vec<_>>(),
        vec!["1001"]
    );
    let repos = list_github_repos(&harness.database, t1 + 300)
        .await
        .unwrap();
    assert_eq!(repos.len(), 1);
    assert_eq!(repos[0].full_name, "acme/alpha");
    assert_eq!(repos[0].last_synced_at, t1);
}

#[tokio::test]
async fn repo_views_expose_freshness_and_latest_coverage_diagnostics() {
    let harness = Harness::connected().await;
    harness
        .select(
            &[("1001", "acme", "alpha"), ("1002", "acme", "beta")],
            T0 + 2_000,
        )
        .await;
    let t1 = T0 + 10_000;
    harness.api.queue(
        "acme",
        "alpha",
        ok(snapshot("1001", "acme", "alpha"), "etag-a-1"),
    );
    harness.api.queue(
        "acme",
        "beta",
        ok(snapshot("1002", "acme", "beta"), "etag-b-1"),
    );
    let first = harness.sync(t1, &policy()).await.unwrap();
    assert_eq!(first.refreshed, 2);

    let fresh = list_github_repos(&harness.database, t1 + GITHUB_TTL_MS)
        .await
        .unwrap();
    assert_eq!(fresh.len(), 2);
    assert!(fresh
        .iter()
        .all(|repo| repo.freshness == DataFreshness::Fresh
            && repo.last_sync_result == Some(SyncResult::Succeeded)
            && repo.last_sync_error.is_none()));
    assert_eq!(fresh[0].repository_id, "1001");
    assert_eq!(fresh[1].repository_id, "1002");

    // Alpha fails 404; beta refreshes. Alpha keeps its earlier confirmation.
    let t2 = t1 + 5_000;
    harness.api.queue(
        "acme",
        "alpha",
        fetch_error(GitHubRepoFetchErrorKind::NotFound),
    );
    harness.api.queue(
        "acme",
        "beta",
        ok(snapshot("1002", "acme", "beta"), "etag-b-2"),
    );
    let second = harness.sync(t2, &policy()).await.unwrap();
    assert_eq!((second.refreshed, second.failed), (1, 1));

    let views = list_github_repos(&harness.database, t2).await.unwrap();
    let alpha: &GitHubRepoView = views
        .iter()
        .find(|repo| repo.repository_id == "1001")
        .unwrap();
    assert_eq!(alpha.last_sync_result, Some(SyncResult::Failed));
    assert_eq!(
        alpha.last_sync_error.as_ref().unwrap().code,
        "github-repository-not-found"
    );
    assert_eq!(alpha.last_confirmed_at, t1);
    assert_eq!(alpha.last_synced_at, t1);
    assert_eq!(alpha.freshness, DataFreshness::Fresh);
    let beta = views
        .iter()
        .find(|repo| repo.repository_id == "1002")
        .unwrap();
    assert_eq!(beta.last_sync_result, Some(SyncResult::Succeeded));
    assert!(beta.last_sync_error.is_none());
    assert_eq!(beta.last_confirmed_at, t2);
    assert_eq!(beta.freshness, DataFreshness::Fresh);
    assert_eq!(
        &get_github_repo(&harness.database, "1001", t2)
            .await
            .unwrap(),
        alpha
    );

    // Past the TTL the failed repo is stale, based on its last confirmed success.
    let stale_at = t1 + GITHUB_TTL_MS + 1;
    let stale = get_github_repo(&harness.database, "1001", stale_at)
        .await
        .unwrap();
    assert_eq!(stale.freshness, DataFreshness::Stale);
    assert_eq!(stale.last_sync_result, Some(SyncResult::Failed));
    assert_eq!(
        get_github_repo(&harness.database, "1002", stale_at)
            .await
            .unwrap()
            .freshness,
        DataFreshness::Fresh
    );

    let missing = get_github_repo(&harness.database, "999999", t2)
        .await
        .unwrap_err();
    assert_eq!(missing.code, "github-repo-not-found");
    assert!(!missing.message.contains(ACCESS));

    // `list_sources` GitHub scopes are the active selections, with per-scope
    // freshness and the latest run's coverage reason.
    let sources = list_sources(&harness.database, t2).await.unwrap();
    let github = sources
        .iter()
        .find(|source| source.id == GITHUB_SOURCE_ID)
        .unwrap();
    assert_eq!(github.scopes.len(), 2);
    let scope_alpha = github
        .scopes
        .iter()
        .find(|scope| scope.scope_key == "github_repo:1001")
        .unwrap();
    assert_eq!(scope_alpha.scope_label, "GitHub 仓库 · acme/alpha");
    assert_eq!(scope_alpha.scope_label, repo_scope_label("acme/alpha"));
    assert_eq!(scope_alpha.last_confirmed_at, Some(t1));
    assert_eq!(scope_alpha.freshness, DataFreshness::Fresh);
    assert!(!scope_alpha.refreshed_in_latest);
    assert_eq!(
        scope_alpha.reason.as_ref().unwrap().code,
        "github-repository-not-found"
    );
    let scope_beta = github
        .scopes
        .iter()
        .find(|scope| scope.scope_key == "github_repo:1002")
        .unwrap();
    assert!(scope_beta.refreshed_in_latest);
    assert!(scope_beta.reason.is_none());
    assert_eq!(scope_beta.last_confirmed_at, Some(t2));
    assert_eq!(scope_beta.freshness, DataFreshness::Fresh);
    assert_eq!(github.freshness, DataFreshness::Fresh);

    // A later coverage-less (auth-only) record may be the latest sync. Scopes
    // then show not-refreshed-with-no-reason, and freshness still comes from
    // the confirmations; per-repo diagnostics keep the last real coverage.
    let t3 = t2 + 100;
    let empty_sync = NewSyncRecord {
        source_id: GITHUB_SOURCE_ID.to_string(),
        started_at: t3,
        finished_at: t3,
        result: SyncResult::Succeeded,
        error: None,
        coverage: Vec::new(),
    };
    SourceRepository::new(harness.database.pool())
        .insert_sync(&empty_sync)
        .await
        .unwrap();
    let after = list_sources(&harness.database, t3).await.unwrap();
    let github = after
        .iter()
        .find(|source| source.id == GITHUB_SOURCE_ID)
        .unwrap();
    assert_eq!(github.latest_sync.as_ref().unwrap().coverage.len(), 0);
    assert!(github
        .scopes
        .iter()
        .all(|scope| !scope.refreshed_in_latest && scope.reason.is_none()));
    let scope_alpha = github
        .scopes
        .iter()
        .find(|scope| scope.scope_key == "github_repo:1001")
        .unwrap();
    assert_eq!(scope_alpha.last_confirmed_at, Some(t1));
    assert_eq!(scope_alpha.freshness, DataFreshness::Fresh);
    assert_eq!(github.freshness, DataFreshness::Fresh);
    let alpha_view = get_github_repo(&harness.database, "1001", t3)
        .await
        .unwrap();
    assert_eq!(alpha_view.last_sync_result, Some(SyncResult::Failed));
    assert_eq!(
        alpha_view.last_sync_error.as_ref().unwrap().code,
        "github-repository-not-found"
    );
    let beta_view = get_github_repo(&harness.database, "1002", t3)
        .await
        .unwrap();
    assert_eq!(beta_view.last_sync_result, Some(SyncResult::Succeeded));

    // Soft-removing a selection removes its current scope but keeps its snapshot.
    devdesk_lib::github_sync::remove_sync_repositories(
        &harness.database,
        &["1002".to_string()],
        t3 + 50,
    )
    .await
    .unwrap();
    let after_remove = list_sources(&harness.database, t3 + 50).await.unwrap();
    let github = after_remove
        .iter()
        .find(|source| source.id == GITHUB_SOURCE_ID)
        .unwrap();
    assert_eq!(
        github
            .scopes
            .iter()
            .map(|scope| scope.scope_key.as_str())
            .collect::<Vec<_>>(),
        vec!["github_repo:1001"]
    );
    assert_eq!(
        list_github_repos(&harness.database, t3 + 50)
            .await
            .unwrap()
            .len(),
        2,
        "selection removal never deletes the historical snapshot"
    );
}

// ---------------------------------------------------------------------------
// Loopback HTTP tests for the GET-only conditional client.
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
async fn http_repo_api_is_get_only_conditional_and_maps_statuses() {
    use devdesk_lib::github_repo_api::HttpGitHubRepoApi;

    let full_body = r#"{"id":42,"name":"alpha","full_name":"acme/alpha","html_url":"https://github.com/acme/alpha","description":"Alpha repo","private":true,"fork":true,"archived":false,"visibility":"private","default_branch":"main","owner":{"login":"acme"},"created_at":"2020-01-02T03:04:05Z","updated_at":"2021-02-03T04:05:06Z","pushed_at":null}"#;
    let responses = vec![
        MockResponse::new(200, full_body)
            .header("ETag", "W/\"etag-1\"")
            .header("Content-Type", "application/json"),
        MockResponse::new(304, "").header("ETag", "W/\"etag-1\""),
        MockResponse::new(401, r#"{"message":"Bad credentials"}"#),
        MockResponse::new(403, r#"{"message":"API rate limit exceeded"}"#)
            .header("x-ratelimit-remaining", "0"),
        MockResponse::new(
            403,
            r#"{"message":"Resource not accessible by integration"}"#,
        ),
        MockResponse::new(404, r#"{"message":"Not Found"}"#),
        MockResponse::new(429, r#"{"message":"secondary rate limit"}"#).header("Retry-After", "17"),
        MockResponse::new(500, "oops").header("Retry-After", "3"),
        MockResponse::new(200, r#"{"id":42}"#),
    ];
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(serve_mock(listener, responses));
    let api = HttpGitHubRepoApi::with_base(format!("http://{address}")).unwrap();
    let token = "ghu_http_snapshot_access_0026";

    let first = api
        .get_repository(token, "acme", "alpha", None)
        .await
        .unwrap();
    assert!(!first.not_modified);
    assert_eq!(first.etag.as_deref(), Some("W/\"etag-1\""));
    let parsed = first.snapshot.expect("200 carries a snapshot");
    assert_eq!(parsed.repository_id, "42");
    assert_eq!(parsed.owner_login, "acme");
    assert_eq!(parsed.name, "alpha");
    assert_eq!(parsed.full_name, "acme/alpha");
    assert_eq!(parsed.html_url, "https://github.com/acme/alpha");
    assert_eq!(parsed.description.as_deref(), Some("Alpha repo"));
    assert!(parsed.private);
    assert!(parsed.fork);
    assert!(!parsed.archived);
    assert_eq!(parsed.visibility, "private");
    assert_eq!(parsed.default_branch.as_deref(), Some("main"));
    assert_eq!(parsed.source_created_at, Some(1_577_934_245_000));
    assert_eq!(parsed.source_updated_at, Some(1_612_325_106_000));
    assert_eq!(parsed.source_pushed_at, None);

    let second = api
        .get_repository(token, "acme", "alpha", Some("W/\"etag-1\""))
        .await
        .unwrap();
    assert!(second.not_modified);
    assert!(second.snapshot.is_none());
    assert_eq!(second.etag.as_deref(), Some("W/\"etag-1\""));

    let cases = [
        (GitHubRepoFetchErrorKind::Unauthorized, None),
        (GitHubRepoFetchErrorKind::RateLimited, None),
        (GitHubRepoFetchErrorKind::PermissionDenied, None),
        (GitHubRepoFetchErrorKind::NotFound, None),
        (GitHubRepoFetchErrorKind::RateLimited, Some(17)),
        (GitHubRepoFetchErrorKind::Server, Some(3)),
        (GitHubRepoFetchErrorKind::Protocol, None),
    ];
    for (kind, retry_after) in cases {
        let error = api
            .get_repository(token, "acme", "alpha", None)
            .await
            .unwrap_err();
        assert_eq!(error.kind, kind);
        assert_eq!(error.retry_after_seconds, retry_after);
    }

    let heads = server.await.unwrap();
    assert_eq!(heads.len(), 9);
    for head in &heads {
        let lower = head.to_lowercase();
        assert!(
            head.starts_with("GET /repos/acme/alpha HTTP/1.1"),
            "the repository client must issue GET only: {head}"
        );
        assert!(lower.contains("authorization: bearer ghu_http_snapshot_access_0026"));
        assert!(lower.contains("accept: application/vnd.github+json"));
        assert!(lower.contains("user-agent: devdesk/"));
        assert!(!lower.contains("client_secret"));
    }
    assert!(!heads[0].to_lowercase().contains("if-none-match"));
    assert!(heads[1]
        .to_lowercase()
        .contains("if-none-match: w/\"etag-1\""));
    for head in &heads[2..] {
        assert!(!head.to_lowercase().contains("if-none-match"));
    }
}

#[tokio::test]
async fn http_repo_api_encodes_path_segments_and_maps_transport_failures() {
    use devdesk_lib::github_repo_api::HttpGitHubRepoApi;

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(serve_mock(listener, vec![MockResponse::new(404, "{}")]));
    let api = HttpGitHubRepoApi::with_base(format!("http://{address}")).unwrap();
    let error = api
        .get_repository("token-encode-0026", "we/ird", "na me", None)
        .await
        .unwrap_err();
    assert_eq!(error.kind, GitHubRepoFetchErrorKind::NotFound);
    let heads = server.await.unwrap();
    assert!(
        heads[0].starts_with("GET /repos/we%2Fird/na%20me HTTP/1.1"),
        "unexpected request path: {}",
        heads[0]
    );

    // A port with no listener maps to Network, never Protocol.
    let closed = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let closed_address = closed.local_addr().unwrap();
    drop(closed);
    let offline = HttpGitHubRepoApi::with_base(format!("http://{closed_address}")).unwrap();
    let error = offline
        .get_repository("token-encode-0026", "acme", "alpha", None)
        .await
        .unwrap_err();
    assert_eq!(error.kind, GitHubRepoFetchErrorKind::Network);
    assert!(error.retry_after_seconds.is_none());
}

// ---------------------------------------------------------------------------
// Migration / schema assertions.
// ---------------------------------------------------------------------------

#[tokio::test]
async fn migration_0009_adds_only_github_repos_with_stable_identity_schema() {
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

    let mut tables: Vec<String> = sqlx::query_scalar(
        "SELECT name FROM sqlite_master WHERE type = 'table' \
         AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .fetch_all(database.pool())
    .await
    .unwrap();
    tables.retain(|name| name != "_sqlx_migrations");
    assert_eq!(
        tables,
        vec![
            "activity_events",
            "agent_providers",
            "agent_sessions",
            "github_connection",
            "github_detail_cache",
            "github_issue_pages",
            "github_issues",
            "github_pull_request_baselines",
            "github_pull_request_pages",
            "github_pull_requests",
            "github_repos",
            "github_sync_repositories",
            "persistence_checks",
            "project_path_git_change_baselines",
            "project_path_git_commit_baseline_anchors",
            "project_path_git_commit_cursors",
            "project_path_git_snapshots",
            "project_paths",
            "project_repos",
            "projects",
            "source_sync_coverage",
            "source_sync_records",
            "sources",
            "task_links",
            "tasks",
        ]
    );
    for absent in [
        "github_reviews",
        "github_repo_activity",
        "github_activity_events",
    ] {
        let found: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?",
        )
        .bind(absent)
        .fetch_one(database.pool())
        .await
        .unwrap();
        assert_eq!(found, 0, "{absent} is out of scope for 0026–0029");
    }

    let columns: Vec<(String, String, i64, i64)> = sqlx::query_as(
        "SELECT name, type, \"notnull\", pk FROM pragma_table_info('github_repos') ORDER BY cid",
    )
    .fetch_all(database.pool())
    .await
    .unwrap();
    assert_eq!(
        columns
            .iter()
            .map(|column| column.0.as_str())
            .collect::<Vec<_>>(),
        vec![
            "repository_id",
            "installation_id",
            "owner_login",
            "name",
            "full_name",
            "html_url",
            "description",
            "private",
            "fork",
            "archived",
            "visibility",
            "default_branch",
            "source_created_at",
            "source_updated_at",
            "source_pushed_at",
            "etag",
            "first_seen_at",
            "last_synced_at",
            "last_confirmed_at",
        ]
    );
    let primary_key = columns
        .iter()
        .find(|column| column.0 == "repository_id")
        .unwrap();
    assert_eq!(primary_key.1, "TEXT");
    assert_eq!(primary_key.2, 1);
    assert_eq!(primary_key.3, 1);
    for nullable in [
        "description",
        "default_branch",
        "source_created_at",
        "source_updated_at",
        "source_pushed_at",
        "etag",
    ] {
        let column = columns.iter().find(|column| column.0 == nullable).unwrap();
        assert_eq!(column.2, 0, "{nullable} must be nullable");
    }

    let table_sql: String = sqlx::query_scalar(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'github_repos'",
    )
    .fetch_one(database.pool())
    .await
    .unwrap();
    for check in [
        "CHECK (private IN (0, 1))",
        "CHECK (fork IN (0, 1))",
        "CHECK (archived IN (0, 1))",
    ] {
        assert!(table_sql.contains(check), "missing {check} in {table_sql}");
    }
    let index_sql: String = sqlx::query_scalar(
        "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'idx_github_repos_full_name'",
    )
    .fetch_one(database.pool())
    .await
    .unwrap();
    assert!(index_sql.to_lowercase().contains("lower(full_name)"));
}

// ---------------------------------------------------------------------------
// 0059 — per-repository open PR/Issue counts and latest semantic activity.
// ---------------------------------------------------------------------------

async fn insert_pull_request(
    harness: &Harness,
    repository_id: &str,
    pull_request_id: &str,
    number: i64,
    state: &str,
    // (source_created_at, merged_at, closed_at) — strict semantic event times only.
    event_times: (Option<i64>, Option<i64>, Option<i64>),
) {
    sqlx::query(
        "INSERT INTO github_pull_requests \
         (repository_id, pull_request_id, number, title, state, html_url, \
          source_created_at, merged_at, closed_at, first_seen_at, last_synced_at, \
          last_confirmed_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(repository_id)
    .bind(pull_request_id)
    .bind(number)
    .bind(format!("PR #{number}"))
    .bind(state)
    .bind(format!(
        "https://github.com/acme/pull/{repository_id}/{pull_request_id}"
    ))
    .bind(event_times.0)
    .bind(event_times.1)
    .bind(event_times.2)
    .bind(T0)
    .bind(T0)
    .bind(T0)
    .execute(harness.database.pool())
    .await
    .unwrap();
}

async fn insert_pull_request_page(harness: &Harness, repository_id: &str) {
    sqlx::query(
        "INSERT INTO github_pull_request_pages \
         (repository_id, page, etag, pull_request_ids, has_next, last_confirmed_at) \
         VALUES (?, 1, NULL, '[]', 0, ?)",
    )
    .bind(repository_id)
    .bind(T0)
    .execute(harness.database.pool())
    .await
    .unwrap();
}

async fn insert_issue(
    harness: &Harness,
    repository_id: &str,
    issue_id: &str,
    number: i64,
    state: &str,
    source_created_at: Option<i64>,
    closed_at: Option<i64>,
) {
    sqlx::query(
        "INSERT INTO github_issues \
         (repository_id, issue_id, number, title, state, html_url, \
          source_created_at, closed_at, first_seen_at, last_synced_at, last_confirmed_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(repository_id)
    .bind(issue_id)
    .bind(number)
    .bind(format!("Issue #{number}"))
    .bind(state)
    .bind(format!(
        "https://github.com/acme/issues/{repository_id}/{issue_id}"
    ))
    .bind(source_created_at)
    .bind(closed_at)
    .bind(T0)
    .bind(T0)
    .bind(T0)
    .execute(harness.database.pool())
    .await
    .unwrap();
}

async fn insert_issue_page(harness: &Harness, repository_id: &str) {
    sqlx::query(
        "INSERT INTO github_issue_pages \
         (repository_id, page, etag, issue_ids, has_next, last_confirmed_at) \
         VALUES (?, 1, NULL, '[]', 0, ?)",
    )
    .bind(repository_id)
    .bind(T0)
    .execute(harness.database.pool())
    .await
    .unwrap();
}

async fn mark_pull_request_missing(harness: &Harness, repository_id: &str, pull_request_id: &str) {
    sqlx::query(
        "UPDATE github_pull_requests SET missing_at = ? \
         WHERE repository_id = ? AND pull_request_id = ?",
    )
    .bind(T0 + 1_000)
    .bind(repository_id)
    .bind(pull_request_id)
    .execute(harness.database.pool())
    .await
    .unwrap();
}

#[tokio::test]
async fn repo_views_report_open_counts_activity_and_honest_missing_data() {
    let harness = Harness::connected().await;
    harness
        .select(
            &[
                ("1001", "acme", "alpha"),
                ("1002", "acme", "beta"),
                ("1003", "acme", "gamma"),
            ],
            T0 + 2_000,
        )
        .await;
    for (id, owner, name) in [
        ("1001", "acme", "alpha"),
        ("1002", "acme", "beta"),
        ("1003", "acme", "gamma"),
    ] {
        harness.api.queue(
            owner,
            name,
            ok(snapshot(id, owner, name), &format!("etag-{id}")),
        );
    }
    let outcome = harness.sync(T0 + 10_000, &policy()).await.unwrap();
    assert_eq!(outcome.refreshed, 3);

    // alpha: two open PRs, one merged (merged_at is an event time), one open
    // and one closed Issue; the latest event is the open Issue creation.
    insert_pull_request_page(&harness, "1001").await;
    insert_pull_request(
        &harness,
        "1001",
        "501",
        1,
        "OPEN",
        (Some(1_700_000_000_000), None, None),
    )
    .await;
    insert_pull_request(
        &harness,
        "1001",
        "502",
        2,
        "OPEN",
        (Some(1_700_500_000_000), None, None),
    )
    .await;
    insert_pull_request(
        &harness,
        "1001",
        "503",
        3,
        "MERGED",
        (
            Some(1_699_000_000_000),
            Some(1_700_900_000_000),
            Some(1_700_900_000_001),
        ),
    )
    .await;
    insert_issue_page(&harness, "1001").await;
    insert_issue(
        &harness,
        "1001",
        "701",
        1,
        "OPEN",
        Some(1_701_200_000_000),
        None,
    )
    .await;
    insert_issue(
        &harness,
        "1001",
        "702",
        2,
        "CLOSED",
        Some(1_701_000_000_000),
        Some(1_701_100_000_000),
    )
    .await;

    // beta: a PR sync ran (a page was recorded) but the repository has zero
    // open Pull Requests; Issue data was never collected for beta.
    insert_pull_request_page(&harness, "1002").await;

    let repos = list_github_repos(&harness.database, T0 + 20_000)
        .await
        .unwrap();
    let alpha = repos
        .iter()
        .find(|repo| repo.repository_id == "1001")
        .unwrap();
    let beta = repos
        .iter()
        .find(|repo| repo.repository_id == "1002")
        .unwrap();
    let gamma = repos
        .iter()
        .find(|repo| repo.repository_id == "1003")
        .unwrap();

    assert_eq!(alpha.open_pull_request_count, Some(2));
    assert_eq!(alpha.open_issue_count, Some(1));
    assert_eq!(alpha.last_activity_at, Some(1_701_200_000_000));
    assert_eq!(beta.open_pull_request_count, Some(0));
    assert_eq!(beta.open_issue_count, None);
    assert_eq!(beta.last_activity_at, None);
    assert_eq!(gamma.open_pull_request_count, None);
    assert_eq!(gamma.open_issue_count, None);
    assert_eq!(gamma.last_activity_at, None);

    // A missing (no longer returned) snapshot never counts as open activity.
    mark_pull_request_missing(&harness, "1001", "502").await;
    let repos = list_github_repos(&harness.database, T0 + 30_000)
        .await
        .unwrap();
    let alpha = repos
        .iter()
        .find(|repo| repo.repository_id == "1001")
        .unwrap();
    assert_eq!(alpha.open_pull_request_count, Some(1));
    assert_eq!(alpha.last_activity_at, Some(1_701_200_000_000));
}
