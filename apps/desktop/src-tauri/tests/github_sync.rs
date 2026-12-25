use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;

use async_trait::async_trait;
use devdesk_lib::credential_store::{CredentialStore, MemoryCredentialStore};
use devdesk_lib::database::{initialize_database, Database};
use devdesk_lib::github_auth::{
    DeviceFlowRegistry, GitHubAuthService, GitHubAuthTransport, GitHubConnectionState,
    GitHubTransportError, OAuthPayload,
};
use devdesk_lib::github_repository_api::{
    GitHubInstallation, GitHubRepositoryApi, GitHubRepositoryApiError,
    GitHubRepositoryApiErrorKind, GitHubRepositoryInfo,
};
use devdesk_lib::github_sync::{
    active_sync_repositories, add_sync_repositories, list_available_repositories,
    list_selected_repositories, remove_sync_repositories,
};
use devdesk_lib::sources::{get_source, set_source_enabled, SourceHealthStatus, GITHUB_SOURCE_ID};
use tempfile::tempdir;

const T0: i64 = 1_000_000;
const ACCESS: &str = "ghu_repo_selection_access_0025";
const REFRESH: &str = "ghr_repo_selection_refresh_0025";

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

#[derive(Default)]
struct FakeRepositoryApi {
    installation_queue: InstallationQueue,
    repository_queues: Mutex<HashMap<String, RepositoryQueue>>,
    installation_calls: Mutex<Vec<String>>,
    repository_calls: Mutex<Vec<(String, String)>>,
}

type InstallationQueue = Mutex<VecDeque<Result<Vec<GitHubInstallation>, GitHubRepositoryApiError>>>;
type RepositoryQueue = VecDeque<Result<Vec<GitHubRepositoryInfo>, GitHubRepositoryApiError>>;

impl FakeRepositoryApi {
    fn queue_installations(
        &self,
        response: Result<Vec<GitHubInstallation>, GitHubRepositoryApiError>,
    ) {
        self.installation_queue.lock().unwrap().push_back(response);
    }

    fn queue_repositories(
        &self,
        installation_id: &str,
        response: Result<Vec<GitHubRepositoryInfo>, GitHubRepositoryApiError>,
    ) {
        self.repository_queues
            .lock()
            .unwrap()
            .entry(installation_id.to_string())
            .or_default()
            .push_back(response);
    }

    fn installation_call_count(&self) -> usize {
        self.installation_calls.lock().unwrap().len()
    }

    fn repository_call_ids(&self) -> Vec<String> {
        self.repository_calls
            .lock()
            .unwrap()
            .iter()
            .map(|(_, installation_id)| installation_id.clone())
            .collect()
    }
}

#[async_trait]
impl GitHubRepositoryApi for FakeRepositoryApi {
    async fn authenticated_login(
        &self,
        _access_token: &str,
    ) -> Result<String, GitHubRepositoryApiError> {
        Ok("octocat".to_string())
    }

    async fn list_installations(
        &self,
        access_token: &str,
    ) -> Result<Vec<GitHubInstallation>, GitHubRepositoryApiError> {
        self.installation_calls
            .lock()
            .unwrap()
            .push(access_token.to_string());
        pop(&self.installation_queue)
    }

    async fn list_installation_repositories(
        &self,
        access_token: &str,
        installation_id: &str,
    ) -> Result<Vec<GitHubRepositoryInfo>, GitHubRepositoryApiError> {
        self.repository_calls
            .lock()
            .unwrap()
            .push((access_token.to_string(), installation_id.to_string()));
        let mut queues = self.repository_queues.lock().unwrap();
        let queue = queues.get_mut(installation_id).unwrap_or_else(|| {
            panic!("no scripted repositories for installation {installation_id}")
        });
        queue
            .pop_front()
            .expect("scripted fake repository response")
    }
}

struct Harness {
    _app_data: tempfile::TempDir,
    database: Database,
    store: MemoryCredentialStore,
    flows: DeviceFlowRegistry,
    auth_server: FakeAuthServer,
    api: FakeRepositoryApi,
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
            api: FakeRepositoryApi::default(),
        }
    }

    fn auth(&self) -> GitHubAuthService<'_> {
        GitHubAuthService::new(&self.database, &self.store, &self.auth_server, &self.flows)
    }
}

fn device_payload() -> OAuthPayload {
    OAuthPayload {
        device_code: Some("sync-device-code".to_string()),
        user_code: Some("SYNC-0025".to_string()),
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

fn installation(id: &str, account: &str, suspended: bool) -> GitHubInstallation {
    GitHubInstallation {
        id: id.to_string(),
        account_login: account.to_string(),
        repository_selection: "selected".to_string(),
        suspended,
    }
}

fn repo(
    id: &str,
    installation_id: &str,
    owner: &str,
    name: &str,
    private: bool,
) -> GitHubRepositoryInfo {
    GitHubRepositoryInfo {
        repository_id: id.to_string(),
        installation_id: installation_id.to_string(),
        owner_login: owner.to_string(),
        name: name.to_string(),
        full_name: format!("{owner}/{name}"),
        html_url: format!("https://github.com/{owner}/{name}"),
        private,
    }
}

fn sample_repos() -> Vec<GitHubRepositoryInfo> {
    vec![
        repo("1001", "101", "acme", "alpha", false),
        repo("1002", "101", "acme", "beta", true),
        repo("1003", "101", "acme", "gamma", false),
        repo("1004", "101", "other", "delta", false),
    ]
}

fn queue_catalog(harness: &Harness, repos: &[GitHubRepositoryInfo]) {
    harness
        .api
        .queue_installations(Ok(vec![installation("101", "acme", false)]));
    harness.api.queue_repositories("101", Ok(repos.to_vec()));
}

fn ids(repositories: &[devdesk_lib::github_sync_repository::GitHubSyncRepository]) -> Vec<String> {
    repositories
        .iter()
        .map(|repository| repository.repository_id.clone())
        .collect()
}

fn request_problem_codes(
    problems: &[devdesk_lib::github_sync::GitHubRepositoryProblem],
) -> Vec<String> {
    problems
        .iter()
        .map(|problem| problem.code.clone())
        .collect()
}

#[tokio::test]
async fn explicit_selection_starts_empty_and_only_selected_enter_active_targets() {
    let harness = Harness::new().await;
    connect_account(&harness, T0).await;
    let repos = sample_repos();

    assert!(list_selected_repositories(&harness.database)
        .await
        .unwrap()
        .is_empty());
    assert!(active_sync_repositories(&harness.database, T0 + 2_000)
        .await
        .unwrap()
        .is_empty());

    queue_catalog(&harness, &repos);
    let catalog =
        list_available_repositories(&harness.database, &harness.auth(), &harness.api, T0 + 3_000)
            .await
            .unwrap();
    assert_eq!(catalog.available, repos);
    assert!(catalog.problems.is_empty());
    assert_eq!(catalog.viewer_login.as_deref(), Some("octocat"));
    assert!(list_selected_repositories(&harness.database)
        .await
        .unwrap()
        .is_empty());
    assert!(active_sync_repositories(&harness.database, T0 + 3_000)
        .await
        .unwrap()
        .is_empty());

    queue_catalog(&harness, &repos);
    let single = add_sync_repositories(
        &harness.database,
        &harness.auth(),
        &harness.api,
        &["1001".to_string()],
        T0 + 4_000,
    )
    .await
    .unwrap();
    assert_eq!(ids(&single.selected), vec!["1001"]);
    assert!(single.problems.is_empty());
    assert_eq!(
        ids(&active_sync_repositories(&harness.database, T0 + 4_000)
            .await
            .unwrap()),
        vec!["1001"]
    );

    queue_catalog(&harness, &repos);
    let batch = add_sync_repositories(
        &harness.database,
        &harness.auth(),
        &harness.api,
        &["1002".to_string(), "1003".to_string()],
        T0 + 5_000,
    )
    .await
    .unwrap();
    assert_eq!(ids(&batch.selected), vec!["1001", "1002", "1003"]);
    assert!(batch.problems.is_empty());
    assert_eq!(
        ids(&active_sync_repositories(&harness.database, T0 + 5_000)
            .await
            .unwrap()),
        vec!["1001", "1002", "1003"]
    );
    assert!(
        !ids(&active_sync_repositories(&harness.database, T0 + 5_000)
            .await
            .unwrap())
        .contains(&"1004".to_string())
    );
}

#[tokio::test]
async fn remove_is_soft_and_reselect_reuses_the_same_row() {
    let harness = Harness::new().await;
    connect_account(&harness, T0).await;
    let repos = sample_repos();
    queue_catalog(&harness, &repos);
    add_sync_repositories(
        &harness.database,
        &harness.auth(),
        &harness.api,
        &["1001".to_string()],
        T0 + 2_000,
    )
    .await
    .unwrap();

    let removed = remove_sync_repositories(&harness.database, &["1001".to_string()], T0 + 3_000)
        .await
        .unwrap();
    assert!(removed.is_empty());
    assert!(list_selected_repositories(&harness.database)
        .await
        .unwrap()
        .is_empty());
    assert!(active_sync_repositories(&harness.database, T0 + 3_000)
        .await
        .unwrap()
        .is_empty());
    let (count, removed_at): (i64, Option<i64>) = sqlx::query_as(
        "SELECT COUNT(*), MAX(removed_at) FROM github_sync_repositories WHERE repository_id = '1001'",
    )
    .fetch_one(harness.database.pool())
    .await
    .unwrap();
    assert_eq!(count, 1);
    assert_eq!(removed_at, Some(T0 + 3_000));

    remove_sync_repositories(&harness.database, &["1001".to_string()], T0 + 3_500)
        .await
        .unwrap();
    let (count_again, removed_at_again): (i64, Option<i64>) = sqlx::query_as(
        "SELECT COUNT(*), MAX(removed_at) FROM github_sync_repositories WHERE repository_id = '1001'",
    )
    .fetch_one(harness.database.pool())
    .await
    .unwrap();
    assert_eq!(count_again, 1);
    assert_eq!(removed_at_again, Some(T0 + 3_000));

    queue_catalog(&harness, &repos);
    let reselected = add_sync_repositories(
        &harness.database,
        &harness.auth(),
        &harness.api,
        &["1001".to_string()],
        T0 + 5_000,
    )
    .await
    .unwrap();
    assert_eq!(ids(&reselected.selected), vec!["1001"]);
    assert_eq!(reselected.selected[0].selected_at, T0 + 5_000);
    let (count_after, removed_after, selected_after): (i64, Option<i64>, i64) = sqlx::query_as(
        "SELECT COUNT(*), MAX(removed_at), MAX(selected_at) \
         FROM github_sync_repositories WHERE repository_id = '1001'",
    )
    .fetch_one(harness.database.pool())
    .await
    .unwrap();
    assert_eq!(count_after, 1);
    assert_eq!(removed_after, None);
    assert_eq!(selected_after, T0 + 5_000);
    assert_eq!(
        ids(&active_sync_repositories(&harness.database, T0 + 5_000)
            .await
            .unwrap()),
        vec!["1001"]
    );
}

#[tokio::test]
async fn catalog_surfaces_installation_problems_and_keeps_other_results() {
    let harness = Harness::new().await;
    connect_account(&harness, T0).await;
    let repo_a = sample_repos().remove(0);

    harness.api.queue_installations(Ok(vec![
        installation("101", "acme", false),
        installation("202", "org-x", false),
        installation("303", "org-y", false),
        installation("404", "suspended-org", true),
    ]));
    harness
        .api
        .queue_repositories("101", Ok(vec![repo_a.clone()]));
    harness.api.queue_repositories(
        "202",
        Err(GitHubRepositoryApiError::new(
            GitHubRepositoryApiErrorKind::AccessBlocked,
        )),
    );
    harness.api.queue_repositories(
        "303",
        Err(GitHubRepositoryApiError::new(
            GitHubRepositoryApiErrorKind::NotFound,
        )),
    );

    let catalog =
        list_available_repositories(&harness.database, &harness.auth(), &harness.api, T0 + 2_000)
            .await
            .unwrap();
    assert_eq!(catalog.available, vec![repo_a]);
    let codes = request_problem_codes(&catalog.problems);
    assert!(codes.contains(&"github-installation-access-blocked".to_string()));
    assert!(codes.contains(&"github-installation-not-found".to_string()));
    assert!(codes.contains(&"github-installation-suspended".to_string()));
    let blocked = catalog
        .problems
        .iter()
        .find(|problem| problem.code == "github-installation-access-blocked")
        .unwrap();
    assert_eq!(blocked.installation_id.as_deref(), Some("202"));
    assert!(blocked.message.contains("组织审批"));
    assert!(blocked.message.contains("请"));
    let not_found = catalog
        .problems
        .iter()
        .find(|problem| problem.code == "github-installation-not-found")
        .unwrap();
    assert!(not_found.message.contains("卸载"));
    let suspended = catalog
        .problems
        .iter()
        .find(|problem| problem.code == "github-installation-suspended")
        .unwrap();
    assert!(suspended.message.contains("暂停"));
    assert!(!harness
        .api
        .repository_call_ids()
        .contains(&"404".to_string()));
    assert!(list_selected_repositories(&harness.database)
        .await
        .unwrap()
        .is_empty());
    assert_eq!(
        harness.auth().connection(T0 + 2_000).await.unwrap().state,
        GitHubConnectionState::Connected
    );
    assert!(harness.store.load().unwrap().is_some());
}

#[tokio::test]
async fn add_rejects_ids_not_in_the_installed_accessible_catalog() {
    let harness = Harness::new().await;
    connect_account(&harness, T0).await;
    let repos = sample_repos();
    queue_catalog(&harness, &repos);
    let result = add_sync_repositories(
        &harness.database,
        &harness.auth(),
        &harness.api,
        &["1001".to_string(), "9999".to_string()],
        T0 + 2_000,
    )
    .await
    .unwrap();
    assert_eq!(ids(&result.selected), vec!["1001"]);
    assert_eq!(
        request_problem_codes(&result.problems),
        vec!["github-repository-not-available"]
    );
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM github_sync_repositories")
        .fetch_one(harness.database.pool())
        .await
        .unwrap();
    assert_eq!(count, 1);

    let empty = add_sync_repositories(
        &harness.database,
        &harness.auth(),
        &harness.api,
        &[],
        T0 + 2_100,
    )
    .await
    .unwrap_err();
    assert_eq!(empty.code, "github-no-repositories-selected");
}

#[tokio::test]
async fn rate_limit_network_and_server_errors_do_not_revoke_credentials_or_connection() {
    let harness = Harness::new().await;
    connect_account(&harness, T0).await;
    let service = harness.auth();
    let cases = [
        GitHubRepositoryApiErrorKind::RateLimited,
        GitHubRepositoryApiErrorKind::Network,
        GitHubRepositoryApiErrorKind::Server,
    ];
    for (index, kind) in cases.into_iter().enumerate() {
        let now = T0 + 2_000 + index as i64 * 100;
        harness
            .api
            .queue_installations(Err(GitHubRepositoryApiError::new(kind)));
        let error = list_available_repositories(&harness.database, &service, &harness.api, now)
            .await
            .unwrap_err();
        assert_eq!(error.code, kind.code());
        assert_eq!(
            service.connection(now).await.unwrap().state,
            GitHubConnectionState::Connected
        );
        assert!(harness.store.load().unwrap().is_some());
        let source = get_source(&harness.database, GITHUB_SOURCE_ID, now)
            .await
            .unwrap();
        assert_eq!(source.health.status, SourceHealthStatus::Available);
    }
}

#[tokio::test]
async fn unauthorized_catalog_marks_reauth_clears_secret_and_blocks_sync_targets() {
    let harness = Harness::new().await;
    connect_account(&harness, T0).await;
    let repos = sample_repos();
    queue_catalog(&harness, &repos);
    add_sync_repositories(
        &harness.database,
        &harness.auth(),
        &harness.api,
        &["1001".to_string()],
        T0 + 2_000,
    )
    .await
    .unwrap();
    assert_eq!(
        ids(&active_sync_repositories(&harness.database, T0 + 2_000)
            .await
            .unwrap()),
        vec!["1001"]
    );

    harness
        .api
        .queue_installations(Err(GitHubRepositoryApiError::new(
            GitHubRepositoryApiErrorKind::Unauthorized,
        )));
    let error =
        list_available_repositories(&harness.database, &harness.auth(), &harness.api, T0 + 3_000)
            .await
            .unwrap_err();
    assert_eq!(error.code, "github-authorization-revoked");
    let calls_after_unauthorized = harness.api.installation_call_count();
    assert!(harness.store.load().unwrap().is_none());
    assert_eq!(
        harness.auth().connection(T0 + 3_000).await.unwrap().state,
        GitHubConnectionState::ReauthRequired
    );
    let source = get_source(&harness.database, GITHUB_SOURCE_ID, T0 + 3_000)
        .await
        .unwrap();
    assert_eq!(source.health.status, SourceHealthStatus::PermissionDenied);
    assert_eq!(
        source.health.reason.as_ref().unwrap().code,
        "github-authorization-revoked"
    );
    assert!(active_sync_repositories(&harness.database, T0 + 3_000)
        .await
        .unwrap()
        .is_empty());

    let calls_before_add = calls_after_unauthorized;
    let add_error = add_sync_repositories(
        &harness.database,
        &harness.auth(),
        &harness.api,
        &["1001".to_string()],
        T0 + 4_000,
    )
    .await
    .unwrap_err();
    assert_eq!(add_error.code, "github-authorization-revoked");
    assert_eq!(harness.api.installation_call_count(), calls_before_add);
    assert_eq!(
        ids(&list_selected_repositories(&harness.database).await.unwrap()),
        vec!["1001"]
    );
    assert!(active_sync_repositories(&harness.database, T0 + 4_000)
        .await
        .unwrap()
        .is_empty());
}

#[tokio::test]
async fn disconnect_blocks_targets_until_reauthorized_and_selection_survives() {
    let harness = Harness::new().await;
    connect_account(&harness, T0).await;
    let repos = sample_repos();
    queue_catalog(&harness, &repos);
    add_sync_repositories(
        &harness.database,
        &harness.auth(),
        &harness.api,
        &["1001".to_string()],
        T0 + 2_000,
    )
    .await
    .unwrap();
    assert_eq!(
        ids(&active_sync_repositories(&harness.database, T0 + 2_000)
            .await
            .unwrap()),
        vec!["1001"]
    );

    let cleared = harness.auth().clear_credentials(T0 + 3_000).await.unwrap();
    assert_eq!(cleared.state, GitHubConnectionState::Disconnected);
    assert!(active_sync_repositories(&harness.database, T0 + 3_000)
        .await
        .unwrap()
        .is_empty());
    assert_eq!(
        ids(&list_selected_repositories(&harness.database).await.unwrap()),
        vec!["1001"]
    );
    let calls_before = harness.api.installation_call_count();
    let disconnected_error = add_sync_repositories(
        &harness.database,
        &harness.auth(),
        &harness.api,
        &["1001".to_string()],
        T0 + 3_100,
    )
    .await
    .unwrap_err();
    assert_eq!(disconnected_error.code, "github-not-connected");
    assert_eq!(harness.api.installation_call_count(), calls_before);

    connect_account(&harness, T0 + 4_000).await;
    assert_eq!(
        ids(&active_sync_repositories(&harness.database, T0 + 5_000)
            .await
            .unwrap()),
        vec!["1001"]
    );

    set_source_enabled(&harness.database, GITHUB_SOURCE_ID, false, T0 + 6_000)
        .await
        .unwrap();
    assert!(active_sync_repositories(&harness.database, T0 + 6_000)
        .await
        .unwrap()
        .is_empty());
    set_source_enabled(&harness.database, GITHUB_SOURCE_ID, true, T0 + 6_100)
        .await
        .unwrap();
    assert_eq!(
        ids(&active_sync_repositories(&harness.database, T0 + 6_100)
            .await
            .unwrap()),
        vec!["1001"]
    );
}

async fn read_http_request(listener: &tokio::net::TcpListener) -> String {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let (mut stream, _) = listener.accept().await.unwrap();
    let mut buffer = Vec::new();
    let mut chunk = [0_u8; 4096];
    loop {
        let read = stream.read(&mut chunk).await.unwrap();
        if read == 0 {
            break;
        }
        buffer.extend_from_slice(&chunk[..read]);
        if let Some(position) = buffer.windows(4).position(|window| window == b"\r\n\r\n") {
            let head = String::from_utf8_lossy(&buffer[..position]).to_string();
            assert!(
                head.starts_with("GET "),
                "repository API must only issue GET requests: {head}"
            );
            let body = if head.starts_with("GET /user HTTP/1.1") {
                r#"{"login":"octocat"}"#
            } else if head.contains("/user/installations?") {
                r#"{"total_count":1,"installations":[{"id":42,"account":{"login":"acme"},"repository_selection":"selected","suspended_at":null}]}"#
            } else if head.contains("/user/installations/42/repositories?") {
                r#"{"total_count":1,"repositories":[{"id":7001,"name":"alpha","full_name":"acme/alpha","html_url":"https://github.com/acme/alpha","private":true,"owner":{"login":"acme"}}]}"#
            } else {
                panic!("unexpected read-only API request: {head}");
            };
            let response = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            stream.write_all(response.as_bytes()).await.unwrap();
            return head;
        }
    }
    panic!("incomplete HTTP request");
}

#[tokio::test]
async fn http_repository_api_uses_bearer_get_only_and_maps_ids_to_text() {
    use devdesk_lib::github_repository_api::HttpGitHubRepositoryApi;

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        let viewer = read_http_request(&listener).await;
        let first = read_http_request(&listener).await;
        let second = read_http_request(&listener).await;
        (viewer, first, second)
    });
    let base = format!("http://{address}");
    let api = HttpGitHubRepositoryApi::with_base(&base).unwrap();

    let login = api
        .authenticated_login("token-selection-0025")
        .await
        .unwrap();
    assert_eq!(login, "octocat");

    let installations = api
        .list_installations("token-selection-0025")
        .await
        .unwrap();
    assert_eq!(installations.len(), 1);
    assert_eq!(installations[0].id, "42");
    assert_eq!(installations[0].account_login, "acme");
    assert_eq!(installations[0].repository_selection, "selected");
    assert!(!installations[0].suspended);

    let repositories = api
        .list_installation_repositories("token-selection-0025", "42")
        .await
        .unwrap();
    assert_eq!(repositories.len(), 1);
    assert_eq!(repositories[0].repository_id, "7001");
    assert_eq!(repositories[0].installation_id, "42");
    assert_eq!(repositories[0].owner_login, "acme");
    assert_eq!(repositories[0].full_name, "acme/alpha");
    assert!(repositories[0].private);

    let (viewer, first, second) = server.await.unwrap();
    for head in [&viewer, &first, &second] {
        let lower = head.to_lowercase();
        assert!(lower.contains("authorization: bearer token-selection-0025"));
        assert!(lower.contains("accept: application/vnd.github+json"));
        assert!(!lower.contains("client_secret"));
    }
    assert!(viewer.starts_with("GET /user HTTP/1.1"));
    assert!(first.starts_with("GET /user/installations?per_page=100&page=1 HTTP/1.1"));
    assert!(
        second.starts_with("GET /user/installations/42/repositories?per_page=100&page=1 HTTP/1.1")
    );
}
