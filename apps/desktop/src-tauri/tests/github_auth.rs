use std::collections::VecDeque;
use std::fs;
use std::sync::Mutex;

use async_trait::async_trait;
use devdesk_lib::credential_store::{CredentialStore, MemoryCredentialStore};
use devdesk_lib::database::{initialize_database, Database};
use devdesk_lib::github_auth::{
    cancel_device_flow, classify_github_http_failure, DeviceFlowRegistry, GitHubAuthService,
    GitHubAuthTransport, GitHubConnectionState, GitHubDeviceFlowStatus, GitHubHttpFailureKind,
    GitHubTransportError, HttpGitHubTransport, OAuthPayload, GITHUB_CLIENT_ID,
};
use devdesk_lib::sources::{
    get_source, list_sources, refresh_source, DataFreshness, SourceHealthStatus, SyncResult,
    GITHUB_SOURCE_ID,
};
use tempfile::tempdir;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

const T0: i64 = 1_000_000;
const ORIGINAL_ACCESS: &str = "ghu_test_original_access_0024";
const ORIGINAL_REFRESH: &str = "ghr_test_original_refresh_0024";
const NEW_ACCESS: &str = "ghu_test_rotated_access_0024";
const NEW_REFRESH: &str = "ghr_test_rotated_refresh_0024";

#[derive(Default)]
struct FakeServer {
    device_queue: Mutex<VecDeque<Result<OAuthPayload, GitHubTransportError>>>,
    poll_queue: Mutex<VecDeque<Result<OAuthPayload, GitHubTransportError>>>,
    refresh_queue: Mutex<VecDeque<Result<OAuthPayload, GitHubTransportError>>>,
    device_calls: Mutex<Vec<String>>,
    poll_calls: Mutex<Vec<(String, String)>>,
    refresh_calls: Mutex<Vec<(String, String)>>,
}

fn pop_front<T>(queue: &Mutex<VecDeque<T>>) -> T {
    queue
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .pop_front()
        .expect("scripted fake server response")
}

impl FakeServer {
    fn queue_device(&self, response: Result<OAuthPayload, GitHubTransportError>) {
        self.device_queue.lock().unwrap().push_back(response);
    }

    fn queue_poll(&self, response: Result<OAuthPayload, GitHubTransportError>) {
        self.poll_queue.lock().unwrap().push_back(response);
    }

    fn queue_refresh(&self, response: Result<OAuthPayload, GitHubTransportError>) {
        self.refresh_queue.lock().unwrap().push_back(response);
    }

    fn device_call_count(&self) -> usize {
        self.device_calls.lock().unwrap().len()
    }

    fn poll_call_count(&self) -> usize {
        self.poll_calls.lock().unwrap().len()
    }

    fn refresh_call_count(&self) -> usize {
        self.refresh_calls.lock().unwrap().len()
    }
}

#[async_trait]
impl GitHubAuthTransport for FakeServer {
    async fn request_device_code(
        &self,
        client_id: &str,
    ) -> Result<OAuthPayload, GitHubTransportError> {
        self.device_calls
            .lock()
            .unwrap()
            .push(client_id.to_string());
        pop_front(&self.device_queue)
    }

    async fn poll_access_token(
        &self,
        client_id: &str,
        device_code: &str,
    ) -> Result<OAuthPayload, GitHubTransportError> {
        self.poll_calls
            .lock()
            .unwrap()
            .push((client_id.to_string(), device_code.to_string()));
        pop_front(&self.poll_queue)
    }

    async fn refresh_access_token(
        &self,
        client_id: &str,
        refresh_token: &str,
    ) -> Result<OAuthPayload, GitHubTransportError> {
        self.refresh_calls
            .lock()
            .unwrap()
            .push((client_id.to_string(), refresh_token.to_string()));
        pop_front(&self.refresh_queue)
    }
}

struct Harness {
    _app_data: tempfile::TempDir,
    database: Database,
    store: MemoryCredentialStore,
    server: FakeServer,
    flows: DeviceFlowRegistry,
}

impl Harness {
    async fn new() -> Self {
        let app_data = tempdir().unwrap();
        let database = initialize_database(app_data.path()).await.unwrap();
        Self {
            _app_data: app_data,
            database,
            store: MemoryCredentialStore::new(),
            server: FakeServer::default(),
            flows: DeviceFlowRegistry::new(),
        }
    }

    fn service(&self) -> GitHubAuthService<'_> {
        GitHubAuthService::new(&self.database, &self.store, &self.server, &self.flows)
    }
}

fn device_payload(
    device_code: &str,
    user_code: &str,
    expires_in: i64,
    interval: i64,
) -> OAuthPayload {
    OAuthPayload {
        device_code: Some(device_code.to_string()),
        user_code: Some(user_code.to_string()),
        verification_uri: Some("https://github.com/login/device".to_string()),
        expires_in: Some(expires_in),
        interval: Some(interval),
        ..OAuthPayload::default()
    }
}

fn token_payload(
    access_token: &str,
    refresh_token: &str,
    expires_in: i64,
    refresh_expires_in: i64,
) -> OAuthPayload {
    OAuthPayload {
        access_token: Some(access_token.to_string()),
        token_type: Some("bearer".to_string()),
        expires_in: Some(expires_in),
        refresh_token: Some(refresh_token.to_string()),
        refresh_token_expires_in: Some(refresh_expires_in),
        ..OAuthPayload::default()
    }
}

fn error_payload(code: &str) -> OAuthPayload {
    OAuthPayload {
        error: Some(code.to_string()),
        ..OAuthPayload::default()
    }
}

async fn connect_with(
    harness: &Harness,
    start_at: i64,
    access_lifetime_seconds: i64,
    refresh_lifetime_seconds: i64,
) -> devdesk_lib::github_auth::GitHubConnectionView {
    harness.server.queue_device(Ok(device_payload(
        "device-code-secret",
        "ABCD-EFGH",
        900,
        5,
    )));
    let flow = harness.service().begin_device_flow(start_at).await.unwrap();
    assert_eq!(flow.user_code, "ABCD-EFGH");
    assert_eq!(flow.interval_seconds, 5);
    harness.server.queue_poll(Ok(token_payload(
        ORIGINAL_ACCESS,
        ORIGINAL_REFRESH,
        access_lifetime_seconds,
        refresh_lifetime_seconds,
    )));
    let poll = harness
        .service()
        .poll_device_flow(&flow.flow_id, start_at + 1_000)
        .await
        .unwrap();
    assert_eq!(poll.status, GitHubDeviceFlowStatus::Connected);
    poll.connection
        .expect("successful poll returns a connection view")
}

async fn checkpoint(database: &Database) {
    sqlx::query("PRAGMA wal_checkpoint(TRUNCATE)")
        .execute(database.pool())
        .await
        .unwrap();
}

fn database_bytes(database: &Database) -> Vec<u8> {
    fs::read(database.path()).unwrap()
}

fn contains_ascii(bytes: &[u8], needle: &str) -> bool {
    !needle.is_empty()
        && bytes
            .windows(needle.len())
            .any(|window| window == needle.as_bytes())
}

fn source_json(source: &devdesk_lib::sources::SourceView) -> String {
    serde_json::to_string(source).unwrap()
}

#[tokio::test]
async fn device_flow_requires_successful_poll_before_connected() {
    let harness = Harness::new().await;
    let service = harness.service();

    harness.server.queue_device(Ok(device_payload(
        "device-code-secret",
        "ABCD-EFGH",
        900,
        5,
    )));
    let flow = service.begin_device_flow(T0).await.unwrap();
    assert_eq!(flow.user_code, "ABCD-EFGH");
    assert_eq!(flow.verification_uri, "https://github.com/login/device");
    assert_eq!(flow.expires_at, T0 + 900_000);
    assert_eq!(flow.interval_seconds, 5);
    assert_eq!(harness.server.device_call_count(), 1);
    let serialized_flow = serde_json::to_string(&flow).unwrap();
    assert!(!serialized_flow.contains("device-code-secret"));
    assert_eq!(
        harness.server.device_calls.lock().unwrap().as_slice(),
        [GITHUB_CLIENT_ID.to_string()]
    );

    assert_eq!(
        service.connection(T0).await.unwrap().state,
        GitHubConnectionState::Disconnected
    );
    assert!(list_sources(&harness.database, T0)
        .await
        .unwrap()
        .iter()
        .all(|source| source.id != GITHUB_SOURCE_ID));

    harness
        .server
        .queue_poll(Ok(error_payload("authorization_pending")));
    let pending = service
        .poll_device_flow(&flow.flow_id, T0 + 1_000)
        .await
        .unwrap();
    assert_eq!(pending.status, GitHubDeviceFlowStatus::Pending);
    assert_eq!(pending.interval_seconds, Some(5));
    assert_eq!(
        service.connection(T0 + 1_000).await.unwrap().state,
        GitHubConnectionState::Disconnected
    );

    let mut slow_down = error_payload("slow_down");
    slow_down.interval = Some(11);
    harness.server.queue_poll(Ok(slow_down));
    let slowed = service
        .poll_device_flow(&flow.flow_id, T0 + 2_000)
        .await
        .unwrap();
    assert_eq!(slowed.status, GitHubDeviceFlowStatus::SlowDown);
    assert_eq!(slowed.interval_seconds, Some(11));

    harness.server.queue_poll(Ok(token_payload(
        ORIGINAL_ACCESS,
        ORIGINAL_REFRESH,
        28_800,
        15_897_600,
    )));
    let connected = service
        .poll_device_flow(&flow.flow_id, T0 + 3_000)
        .await
        .unwrap();
    assert_eq!(connected.status, GitHubDeviceFlowStatus::Connected);
    let connection = connected.connection.clone().unwrap();
    assert_eq!(connection.state, GitHubConnectionState::Connected);
    assert_eq!(connection.connected_at, Some(T0 + 3_000));
    assert_eq!(connection.access_expires_at, Some(T0 + 3_000 + 28_800_000));

    let serialized = serde_json::to_string(&connected).unwrap();
    assert!(!serialized.contains(ORIGINAL_ACCESS));
    assert!(!serialized.contains(ORIGINAL_REFRESH));
    assert!(!serialized.contains("device-code-secret"));

    let source = get_source(&harness.database, GITHUB_SOURCE_ID, T0 + 3_000)
        .await
        .unwrap();
    assert_eq!(source.health.status, SourceHealthStatus::Available);
    assert_eq!(
        source.latest_sync.as_ref().unwrap().result,
        SyncResult::Succeeded
    );
    assert!(source.latest_sync.as_ref().unwrap().coverage.is_empty());
    assert_eq!(source.freshness, DataFreshness::Unverified);
    assert!(!source_json(&source).contains(ORIGINAL_ACCESS));

    let error = service.begin_device_flow(T0 + 4_000).await.unwrap_err();
    assert_eq!(error.code, "github-already-connected");
    assert_eq!(harness.server.device_call_count(), 1);
}

#[tokio::test]
async fn device_flow_expiry_denial_cancel_and_invalid_tokens_never_connect() {
    let harness = Harness::new().await;
    let service = harness.service();

    harness
        .server
        .queue_device(Ok(device_payload("dev-expiry", "CODE-0001", 900, 5)));
    let flow = service.begin_device_flow(T0).await.unwrap();
    let expired = service
        .poll_device_flow(&flow.flow_id, T0 + 900_000)
        .await
        .unwrap();
    assert_eq!(expired.status, GitHubDeviceFlowStatus::Expired);
    assert_eq!(expired.reason.unwrap().code, "github-device-code-expired");
    assert_eq!(harness.server.poll_call_count(), 0);
    assert_eq!(
        service
            .poll_device_flow(&flow.flow_id, T0 + 900_001)
            .await
            .unwrap_err()
            .code,
        "github-flow-not-found"
    );

    harness
        .server
        .queue_device(Ok(device_payload("dev-denied", "CODE-0002", 900, 5)));
    let denied_flow = service.begin_device_flow(T0).await.unwrap();
    harness
        .server
        .queue_poll(Ok(error_payload("access_denied")));
    let denied = service
        .poll_device_flow(&denied_flow.flow_id, T0 + 1_000)
        .await
        .unwrap();
    assert_eq!(denied.status, GitHubDeviceFlowStatus::Denied);
    assert_eq!(denied.reason.unwrap().code, "github-access-denied");
    assert_eq!(
        service.connection(T0 + 1_000).await.unwrap().state,
        GitHubConnectionState::Disconnected
    );

    harness
        .server
        .queue_device(Ok(device_payload("dev-cancel", "CODE-0003", 900, 5)));
    let cancelled_flow = service.begin_device_flow(T0).await.unwrap();
    assert!(cancel_device_flow(&harness.flows, &cancelled_flow.flow_id));
    assert!(!cancel_device_flow(&harness.flows, &cancelled_flow.flow_id));
    assert_eq!(
        service
            .poll_device_flow(&cancelled_flow.flow_id, T0 + 1_000)
            .await
            .unwrap_err()
            .code,
        "github-flow-not-found"
    );
    assert_eq!(
        service.connection(T0 + 1_000).await.unwrap().state,
        GitHubConnectionState::Disconnected
    );

    harness
        .server
        .queue_device(Ok(error_payload("device_flow_disabled")));
    assert_eq!(
        service.begin_device_flow(T0).await.unwrap_err().code,
        "github-device-flow-disabled"
    );

    harness
        .server
        .queue_device(Ok(device_payload("dev-invalid", "CODE-0004", 900, 5)));
    let invalid_flow = service.begin_device_flow(T0).await.unwrap();
    harness.server.queue_poll(Ok(OAuthPayload {
        access_token: Some("ghu_no_refresh_0024".to_string()),
        token_type: Some("bearer".to_string()),
        expires_in: Some(28_800),
        ..OAuthPayload::default()
    }));
    let invalid = service
        .poll_device_flow(&invalid_flow.flow_id, T0 + 1_000)
        .await
        .unwrap();
    assert_eq!(invalid.status, GitHubDeviceFlowStatus::Error);
    assert_eq!(
        invalid.reason.unwrap().code,
        "github-invalid-token-response"
    );
    assert!(harness.store.load().unwrap().is_none());
    assert_eq!(
        service.connection(T0 + 1_000).await.unwrap().state,
        GitHubConnectionState::Disconnected
    );
}

#[tokio::test]
async fn refresh_rotates_credentials_at_access_expiry_and_keeps_secrets_out_of_sqlite() {
    let harness = Harness::new().await;
    let connection = connect_with(&harness, T0, 10, 100).await;
    let access_expires_at = connection.access_expires_at.unwrap();
    let service = harness.service();

    assert_eq!(
        service
            .connection(access_expires_at - 1)
            .await
            .unwrap()
            .needs_refresh,
        false
    );
    assert_eq!(
        service
            .ensure_access_token(access_expires_at - 1)
            .await
            .unwrap(),
        ORIGINAL_ACCESS
    );
    assert_eq!(harness.server.refresh_call_count(), 0);

    harness
        .server
        .queue_refresh(Ok(token_payload(NEW_ACCESS, NEW_REFRESH, 30, 200)));
    assert_eq!(
        service
            .ensure_access_token(access_expires_at)
            .await
            .unwrap(),
        NEW_ACCESS
    );
    assert_eq!(harness.server.refresh_call_count(), 1);
    {
        let calls = harness.server.refresh_calls.lock().unwrap();
        assert_eq!(calls[0].0, GITHUB_CLIENT_ID);
        assert_eq!(calls[0].1, ORIGINAL_REFRESH);
    }

    let raw = harness.store.load().unwrap().unwrap();
    assert!(raw.contains(NEW_ACCESS));
    assert!(raw.contains(NEW_REFRESH));
    assert!(!raw.contains(ORIGINAL_ACCESS));
    assert!(!raw.contains(ORIGINAL_REFRESH));

    let rotated = service.connection(access_expires_at).await.unwrap();
    assert_eq!(rotated.state, GitHubConnectionState::Connected);
    assert_eq!(rotated.needs_refresh, false);
    assert_eq!(rotated.access_expires_at, Some(access_expires_at + 30_000));
    assert_eq!(rotated.last_refreshed_at, Some(access_expires_at));
    assert!(rotated.last_error.is_none());
    assert_eq!(
        service
            .ensure_access_token(access_expires_at + 29_999)
            .await
            .unwrap(),
        NEW_ACCESS
    );
    assert_eq!(harness.server.refresh_call_count(), 1);

    let source = get_source(&harness.database, GITHUB_SOURCE_ID, access_expires_at)
        .await
        .unwrap();
    assert_eq!(source.health.status, SourceHealthStatus::Available);
    assert_eq!(
        source.latest_sync.as_ref().unwrap().result,
        SyncResult::Succeeded
    );
    assert!(!source_json(&source).contains(NEW_ACCESS));
    let view_json = serde_json::to_string(&rotated).unwrap();
    assert!(!view_json.contains(NEW_ACCESS));
    assert!(!view_json.contains(NEW_REFRESH));

    checkpoint(&harness.database).await;
    let bytes = database_bytes(&harness.database);
    for secret in [
        ORIGINAL_ACCESS,
        ORIGINAL_REFRESH,
        NEW_ACCESS,
        NEW_REFRESH,
        "device-code-secret",
    ] {
        assert!(!contains_ascii(&bytes, secret), "SQLite leaked {secret}");
    }
}

#[tokio::test]
async fn transient_refresh_failure_keeps_credentials_and_health_but_records_sync_failure() {
    let harness = Harness::new().await;
    let connection = connect_with(&harness, T0, 10, 100).await;
    let access_expires_at = connection.access_expires_at.unwrap();
    let service = harness.service();

    harness
        .server
        .queue_refresh(Err(GitHubTransportError::Network));
    let error = service
        .ensure_access_token(access_expires_at)
        .await
        .unwrap_err();
    assert_eq!(error.code, "github-network-error");
    assert_eq!(
        harness
            .store
            .load()
            .unwrap()
            .unwrap()
            .contains(ORIGINAL_ACCESS),
        true
    );
    let still_connected = service.connection(access_expires_at).await.unwrap();
    assert_eq!(still_connected.state, GitHubConnectionState::Connected);
    assert_eq!(still_connected.needs_refresh, true);
    assert_eq!(
        still_connected.last_error.as_ref().unwrap().code,
        "github-network-error"
    );
    let source = get_source(&harness.database, GITHUB_SOURCE_ID, access_expires_at)
        .await
        .unwrap();
    assert_eq!(source.health.status, SourceHealthStatus::Available);
    let latest = source.latest_sync.as_ref().unwrap();
    assert_eq!(latest.result, SyncResult::Failed);
    assert_eq!(latest.error.as_ref().unwrap().code, "github-network-error");

    harness
        .server
        .queue_refresh(Err(GitHubTransportError::RateLimited));
    let error = service
        .ensure_access_token(access_expires_at + 1)
        .await
        .unwrap_err();
    assert_eq!(error.code, "github-rate-limited");
    let after_limit = service.connection(access_expires_at + 1).await.unwrap();
    assert_eq!(after_limit.state, GitHubConnectionState::Connected);
    assert_eq!(after_limit.needs_refresh, true);
    let source = get_source(&harness.database, GITHUB_SOURCE_ID, access_expires_at + 1)
        .await
        .unwrap();
    assert_eq!(source.health.status, SourceHealthStatus::Available);
    let latest = source.latest_sync.as_ref().unwrap();
    assert_eq!(latest.result, SyncResult::Failed);
    assert_eq!(latest.error.as_ref().unwrap().code, "github-rate-limited");
    assert_eq!(harness.server.refresh_call_count(), 2);
    assert!(harness
        .store
        .load()
        .unwrap()
        .unwrap()
        .contains(ORIGINAL_REFRESH));
}

#[tokio::test]
async fn rejected_refresh_clears_local_secret_requires_reauth_and_does_not_retry() {
    let harness = Harness::new().await;
    let connection = connect_with(&harness, T0, 10, 100).await;
    let access_expires_at = connection.access_expires_at.unwrap();
    let service = harness.service();

    harness
        .server
        .queue_refresh(Ok(error_payload("bad_refresh_token")));
    let error = service
        .ensure_access_token(access_expires_at)
        .await
        .unwrap_err();
    assert_eq!(error.code, "github-authorization-revoked");
    assert!(harness.store.load().unwrap().is_none());
    let reauth = service.connection(access_expires_at).await.unwrap();
    assert_eq!(reauth.state, GitHubConnectionState::ReauthRequired);
    assert_eq!(
        reauth.last_error.as_ref().unwrap().code,
        "github-authorization-revoked"
    );
    let source = get_source(&harness.database, GITHUB_SOURCE_ID, access_expires_at)
        .await
        .unwrap();
    assert_eq!(source.health.status, SourceHealthStatus::PermissionDenied);
    assert_eq!(
        source.health.reason.as_ref().unwrap().code,
        "github-authorization-revoked"
    );
    let latest = source.latest_sync.as_ref().unwrap();
    assert_eq!(latest.result, SyncResult::Failed);
    assert_eq!(
        latest.error.as_ref().unwrap().code,
        "github-authorization-revoked"
    );
    assert_eq!(harness.server.refresh_call_count(), 1);

    let repeated = service
        .ensure_access_token(access_expires_at + 10_000)
        .await
        .unwrap_err();
    assert_eq!(repeated.code, "github-authorization-revoked");
    assert_eq!(harness.server.refresh_call_count(), 1);

    let reauth_at = access_expires_at + 20_000;
    harness
        .server
        .queue_device(Ok(device_payload("dev-reauth", "WXYZ-1234", 900, 5)));
    let flow = service.begin_device_flow(reauth_at).await.unwrap();
    harness.server.queue_poll(Ok(token_payload(
        NEW_ACCESS,
        NEW_REFRESH,
        28_800,
        15_897_600,
    )));
    let connected = service
        .poll_device_flow(&flow.flow_id, reauth_at + 1_000)
        .await
        .unwrap();
    assert_eq!(connected.status, GitHubDeviceFlowStatus::Connected);
    assert_eq!(
        connected.connection.unwrap().state,
        GitHubConnectionState::Connected
    );
    let raw = harness.store.load().unwrap().unwrap();
    assert!(raw.contains(NEW_ACCESS));
    assert!(!raw.contains(ORIGINAL_ACCESS));
    let source = get_source(&harness.database, GITHUB_SOURCE_ID, reauth_at + 1_000)
        .await
        .unwrap();
    assert_eq!(source.health.status, SourceHealthStatus::Available);
    assert!(source.health.reason.is_none());
    assert_eq!(
        source.latest_sync.as_ref().unwrap().result,
        SyncResult::Succeeded
    );
}

#[tokio::test]
async fn expired_refresh_token_requires_reauth_without_a_network_call() {
    let harness = Harness::new().await;
    let connection = connect_with(&harness, T0, 10, 100).await;
    let refresh_expires_at = connection.refresh_expires_at.unwrap();
    let service = harness.service();

    let error = service
        .ensure_access_token(refresh_expires_at)
        .await
        .unwrap_err();
    assert_eq!(error.code, "github-credential-expired");
    assert_eq!(harness.server.refresh_call_count(), 0);
    assert!(harness.store.load().unwrap().is_none());
    let reauth = service.connection(refresh_expires_at).await.unwrap();
    assert_eq!(reauth.state, GitHubConnectionState::ReauthRequired);
    assert_eq!(
        reauth.last_error.as_ref().unwrap().code,
        "github-credential-expired"
    );
    let source = get_source(&harness.database, GITHUB_SOURCE_ID, refresh_expires_at)
        .await
        .unwrap();
    assert_eq!(source.health.status, SourceHealthStatus::PermissionDenied);
    assert_eq!(
        source.health.reason.as_ref().unwrap().code,
        "github-credential-expired"
    );
    let latest = source.latest_sync.as_ref().unwrap();
    assert_eq!(latest.result, SyncResult::Failed);
    assert_eq!(
        latest.error.as_ref().unwrap().code,
        "github-credential-expired"
    );
}

#[tokio::test]
async fn missing_credential_is_detected_as_unavailable_reauth_not_a_network_failure() {
    let harness = Harness::new().await;
    connect_with(&harness, T0, 10, 100).await;
    harness.store.delete().unwrap();
    let service = harness.service();

    let connection = service.connection(T0 + 2_000).await.unwrap();
    assert_eq!(connection.state, GitHubConnectionState::ReauthRequired);
    assert_eq!(
        connection.last_error.as_ref().unwrap().code,
        "github-credential-missing"
    );
    let source = get_source(&harness.database, GITHUB_SOURCE_ID, T0 + 2_000)
        .await
        .unwrap();
    assert_eq!(source.health.status, SourceHealthStatus::Unavailable);
    assert_eq!(
        source.health.reason.as_ref().unwrap().code,
        "github-credential-missing"
    );
    let latest = source.latest_sync.as_ref().unwrap();
    assert_eq!(latest.result, SyncResult::Failed);
    assert_eq!(
        latest.error.as_ref().unwrap().code,
        "github-credential-missing"
    );
    assert_eq!(harness.server.refresh_call_count(), 0);
    let history_before = source.history.len();
    let error = service.ensure_access_token(T0 + 2_000).await.unwrap_err();
    assert_eq!(error.code, "github-credential-missing");
    assert_eq!(harness.server.refresh_call_count(), 0);
    let source_after = get_source(&harness.database, GITHUB_SOURCE_ID, T0 + 2_000)
        .await
        .unwrap();
    assert_eq!(source_after.history.len(), history_before);
}

#[tokio::test]
async fn clear_credentials_is_local_only_idempotent_and_keeps_source_history() {
    let harness = Harness::new().await;
    connect_with(&harness, T0, 10, 100).await;
    let service = harness.service();
    let before = get_source(&harness.database, GITHUB_SOURCE_ID, T0 + 3_000)
        .await
        .unwrap();
    let history_before = before.history.len();

    let cleared = service.clear_credentials(T0 + 4_000).await.unwrap();
    assert_eq!(cleared.state, GitHubConnectionState::Disconnected);
    assert!(harness.store.load().unwrap().is_none());
    assert_eq!(
        service.connection(T0 + 4_000).await.unwrap().state,
        GitHubConnectionState::Disconnected
    );
    let after = get_source(&harness.database, GITHUB_SOURCE_ID, T0 + 4_000)
        .await
        .unwrap();
    assert_eq!(after.health.status, SourceHealthStatus::Unknown);
    assert_eq!(
        after.health.reason.as_ref().unwrap().code,
        "github-disconnected"
    );
    assert_eq!(after.history.len(), history_before);
    assert_eq!(
        after.latest_sync.as_ref().unwrap().result,
        SyncResult::Succeeded
    );

    let cleared_again = service.clear_credentials(T0 + 5_000).await.unwrap();
    assert_eq!(cleared_again.state, GitHubConnectionState::Disconnected);
    let after_again = get_source(&harness.database, GITHUB_SOURCE_ID, T0 + 5_000)
        .await
        .unwrap();
    assert_eq!(after_again.history.len(), history_before);
    assert_eq!(harness.server.refresh_call_count(), 0);
    assert_eq!(harness.server.device_call_count(), 1);
}

#[test]
fn permission_and_rate_limit_failures_are_classified_separately() {
    assert_eq!(
        classify_github_http_failure(401, false),
        GitHubHttpFailureKind::Unauthorized
    );
    assert_eq!(
        classify_github_http_failure(403, true),
        GitHubHttpFailureKind::RateLimited
    );
    assert_eq!(
        classify_github_http_failure(403, false),
        GitHubHttpFailureKind::PermissionDenied
    );
    assert_eq!(
        classify_github_http_failure(429, false),
        GitHubHttpFailureKind::RateLimited
    );
    assert_eq!(
        classify_github_http_failure(500, false),
        GitHubHttpFailureKind::Server
    );
    assert_eq!(
        classify_github_http_failure(404, false),
        GitHubHttpFailureKind::Other
    );
}

#[tokio::test]
async fn generic_source_refresh_keeps_github_authorization_health_intact() {
    let harness = Harness::new().await;
    connect_with(&harness, T0, 28_800, 15_897_600).await;
    let before = get_source(&harness.database, GITHUB_SOURCE_ID, T0 + 2_000)
        .await
        .unwrap();
    let error = refresh_source(&harness.database, GITHUB_SOURCE_ID, T0 + 2_000)
        .await
        .unwrap_err();
    assert_eq!(error.code, "source-managed-by-github-auth");
    let after = get_source(&harness.database, GITHUB_SOURCE_ID, T0 + 2_000)
        .await
        .unwrap();
    assert_eq!(after.health.status, SourceHealthStatus::Available);
    assert!(after.health.reason.is_none());
    assert_eq!(after.history.len(), before.history.len());
    assert_eq!(after.latest_sync.unwrap().result, SyncResult::Succeeded);
}

#[test]
fn oauth_payload_debug_redacts_token_and_device_code_values() {
    let payload = OAuthPayload {
        access_token: Some("ghu_debug_secret".to_string()),
        refresh_token: Some("ghr_debug_secret".to_string()),
        device_code: Some("device_debug_secret".to_string()),
        token_type: Some("bearer".to_string()),
        ..OAuthPayload::default()
    };
    let rendered = format!("{payload:?}");
    assert!(!rendered.contains("ghu_debug_secret"));
    assert!(!rendered.contains("ghr_debug_secret"));
    assert!(!rendered.contains("device_debug_secret"));
}

async fn read_http_request(listener: &tokio::net::TcpListener) -> (String, String) {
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
            let content_length = head
                .lines()
                .find_map(|line| {
                    let (name, value) = line.split_once(':')?;
                    if name.eq_ignore_ascii_case("content-length") {
                        value.trim().parse::<usize>().ok()
                    } else {
                        None
                    }
                })
                .unwrap_or(0);
            while buffer.len() < position + 4 + content_length {
                let read = stream.read(&mut chunk).await.unwrap();
                if read == 0 {
                    break;
                }
                buffer.extend_from_slice(&chunk[..read]);
            }
            let body = String::from_utf8_lossy(&buffer[position + 4..]).to_string();
            let _ = stream
                .write_all(
                    b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}",
                )
                .await;
            return (head, body);
        }
    }
    panic!("incomplete HTTP request");
}

#[tokio::test]
async fn http_transport_uses_device_flow_forms_and_never_sends_a_client_secret() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let base = format!("http://{address}");
    let server = tokio::spawn(async move {
        let (_, device_body) = read_http_request(&listener).await;
        let (_, poll_body) = read_http_request(&listener).await;
        let (_, refresh_body) = read_http_request(&listener).await;
        (device_body, poll_body, refresh_body)
    });

    let transport = HttpGitHubTransport::with_base(&base).unwrap();
    transport
        .request_device_code("client-id-0024")
        .await
        .unwrap();
    transport
        .poll_access_token("client-id-0024", "device-code-0024")
        .await
        .unwrap();
    transport
        .refresh_access_token("client-id-0024", "refresh-token-0024")
        .await
        .unwrap();
    let (device_body, poll_body, refresh_body) = server.await.unwrap();

    assert!(device_body.contains("client_id=client-id-0024"));
    assert!(device_body.contains("scope=offline_access"));
    assert!(!device_body.contains("client_secret"));

    assert!(poll_body.contains("device_code=device-code-0024"));
    assert!(poll_body.contains("grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Adevice_code"));
    assert!(!poll_body.contains("client_secret"));

    assert!(refresh_body.contains("refresh_token=refresh-token-0024"));
    assert!(refresh_body.contains("grant_type=refresh_token"));
    assert!(!refresh_body.contains("client_secret"));
}
