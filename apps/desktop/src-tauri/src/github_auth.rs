//! GitHub App device flow and token lifecycle for the single github.com account.
//!
//! This module owns the authorization state machine. The only secret-bearing
//! values are the device code, user access token and refresh token. They stay in
//! `DeviceFlowRegistry` (memory only, never serialized) and the operating-system
//! credential store respectively. View structs returned by IPC contain only
//! status, expiry metadata and fixed, secret-free error reasons.

use std::fmt;
use std::sync::Mutex;
use std::time::Duration;

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::credential_store::CredentialStore;
use crate::database::Database;
use crate::domain::ProjectError;
use crate::github_auth_repository::{GitHubAuthRepository, GitHubConnectionRow};
use crate::source_repository::{NewSyncRecord, SourceRepository};
use crate::sources::{
    SourceHealthStatus, SourceReason, SourceType, SyncResult, GITHUB_SOURCE_ID, GITHUB_TTL_MS,
};

/// Non-secret Client ID recorded by 0023 for the DevDesk-Jacksonhua GitHub App.
pub const GITHUB_CLIENT_ID: &str = "Iv23liMYJd5Ovjjl3CAg";
pub const GITHUB_OAUTH_BASE: &str = "https://github.com";
const DEVICE_CODE_GRANT_TYPE: &str = "urn:ietf:params:oauth:grant-type:device_code";
const REFRESH_TOKEN_GRANT_TYPE: &str = "refresh_token";
const CREDENTIAL_VERSION: u8 = 1;
const HTTP_TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum GitHubConnectionState {
    Disconnected,
    Connected,
    ReauthRequired,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubConnectionView {
    pub state: GitHubConnectionState,
    pub connected_at: Option<i64>,
    pub access_expires_at: Option<i64>,
    pub refresh_expires_at: Option<i64>,
    pub last_refreshed_at: Option<i64>,
    pub last_error: Option<SourceReason>,
    /// True when the local clock says the short-lived access token is at/past
    /// expiry while the refresh token is still usable. The caller should call
    /// `refresh_credentials`/`ensure_access_token` before using the API.
    pub needs_refresh: bool,
}

fn disconnected_view() -> GitHubConnectionView {
    GitHubConnectionView {
        state: GitHubConnectionState::Disconnected,
        connected_at: None,
        access_expires_at: None,
        refresh_expires_at: None,
        last_refreshed_at: None,
        last_error: None,
        needs_refresh: false,
    }
}

fn reauth_view(row: &GitHubConnectionRow) -> GitHubConnectionView {
    GitHubConnectionView {
        state: GitHubConnectionState::ReauthRequired,
        connected_at: Some(row.connected_at),
        access_expires_at: Some(row.access_expires_at),
        refresh_expires_at: Some(row.refresh_expires_at),
        last_refreshed_at: row.last_refreshed_at,
        last_error: row.last_error.clone(),
        needs_refresh: false,
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubDeviceFlowView {
    pub flow_id: String,
    pub user_code: String,
    pub verification_uri: String,
    pub expires_at: i64,
    pub interval_seconds: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum GitHubDeviceFlowStatus {
    Pending,
    SlowDown,
    Connected,
    Expired,
    Denied,
    Error,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubDeviceFlowPoll {
    pub status: GitHubDeviceFlowStatus,
    pub interval_seconds: Option<i64>,
    pub reason: Option<SourceReason>,
    pub connection: Option<GitHubConnectionView>,
}

impl GitHubDeviceFlowPoll {
    fn pending(interval_seconds: i64) -> Self {
        Self {
            status: GitHubDeviceFlowStatus::Pending,
            interval_seconds: Some(interval_seconds),
            reason: None,
            connection: None,
        }
    }

    fn slow_down(interval_seconds: i64) -> Self {
        Self {
            status: GitHubDeviceFlowStatus::SlowDown,
            interval_seconds: Some(interval_seconds),
            reason: None,
            connection: None,
        }
    }

    fn terminal(status: GitHubDeviceFlowStatus, reason: SourceReason) -> Self {
        Self {
            status,
            interval_seconds: None,
            reason: Some(reason),
            connection: None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GitHubHttpFailureKind {
    Unauthorized,
    PermissionDenied,
    RateLimited,
    Server,
    Other,
}

/// Pure classifier used by read-only GitHub API calls in later slices. It makes
/// the 403/429 distinction explicit so a rate-limit or ordinary request failure
/// is never treated as revoked authorization.
pub fn classify_github_http_failure(status: u16, rate_limited: bool) -> GitHubHttpFailureKind {
    match status {
        401 => GitHubHttpFailureKind::Unauthorized,
        403 if rate_limited => GitHubHttpFailureKind::RateLimited,
        403 => GitHubHttpFailureKind::PermissionDenied,
        429 => GitHubHttpFailureKind::RateLimited,
        500..=599 => GitHubHttpFailureKind::Server,
        _ => GitHubHttpFailureKind::Other,
    }
}

#[derive(Clone, Default, Deserialize)]
pub struct OAuthPayload {
    pub access_token: Option<String>,
    pub token_type: Option<String>,
    pub scope: Option<String>,
    pub expires_in: Option<i64>,
    pub refresh_token: Option<String>,
    pub refresh_token_expires_in: Option<i64>,
    pub error: Option<String>,
    pub error_description: Option<String>,
    pub error_uri: Option<String>,
    pub device_code: Option<String>,
    pub user_code: Option<String>,
    pub verification_uri: Option<String>,
    pub interval: Option<i64>,
}

/// Redact all token/device-code fields if a payload is ever formatted for tests
/// or diagnostics. Production code never logs this value.
impl fmt::Debug for OAuthPayload {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("OAuthPayload")
            .field("error", &self.error)
            .field("has_access_token", &self.access_token.is_some())
            .field("has_refresh_token", &self.refresh_token.is_some())
            .field("expires_in", &self.expires_in)
            .field("refresh_token_expires_in", &self.refresh_token_expires_in)
            .field("interval", &self.interval)
            .finish_non_exhaustive()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GitHubTransportError {
    Network,
    RateLimited,
    Server,
    Protocol,
}

fn transport_reason(error: GitHubTransportError) -> SourceReason {
    match error {
        GitHubTransportError::Network => {
            SourceReason::new("github-network-error", "GitHub 网络请求失败，请稍后重试。")
        }
        GitHubTransportError::RateLimited => {
            SourceReason::new("github-rate-limited", "GitHub 请求被限流，请稍后重试。")
        }
        GitHubTransportError::Server => {
            SourceReason::new("github-server-error", "GitHub 服务暂时不可用，请稍后重试。")
        }
        GitHubTransportError::Protocol => {
            SourceReason::new("github-protocol-error", "GitHub 返回了无法识别的响应。")
        }
    }
}

fn reason_error(reason: &SourceReason) -> ProjectError {
    ProjectError::new(&reason.code, reason.message.clone())
}

fn oauth_error_reason(code: &str) -> SourceReason {
    match code {
        "device_flow_disabled" => SourceReason::new(
            "github-device-flow-disabled",
            "GitHub App 未启用 Device Flow，请先在 App 设置中开启。",
        ),
        "incorrect_client_credentials" => SourceReason::new(
            "github-client-credentials",
            "GitHub App 的 Client ID 无效。",
        ),
        "unsupported_grant_type" => {
            SourceReason::new("github-oauth-error", "GitHub 拒绝了授权请求。")
        }
        "incorrect_device_code" | "bad_verification_code" => SourceReason::new(
            "github-device-code-invalid",
            "配对码已失效，请重新发起授权。",
        ),
        "unverified_user_email" => {
            SourceReason::new("github-email-unverified", "GitHub 账号的邮箱尚未验证。")
        }
        "access_denied" => SourceReason::new("github-access-denied", "你已拒绝本次 GitHub 授权。"),
        "expired_token" => SourceReason::new(
            "github-device-code-expired",
            "配对码已过期，请重新发起授权。",
        ),
        "bad_refresh_token" => SourceReason::new(
            "github-authorization-revoked",
            "GitHub 授权已失效，请重新授权。",
        ),
        _ => SourceReason::new("github-oauth-error", "GitHub 授权请求失败，请稍后重试。"),
    }
}

fn credential_missing_reason() -> SourceReason {
    SourceReason::new(
        "github-credential-missing",
        "本机 GitHub 凭据缺失，请重新授权。",
    )
}

fn credential_unreadable_reason() -> SourceReason {
    SourceReason::new(
        "github-credential-unreadable",
        "本机 GitHub 凭据无法读取，请重新授权。",
    )
}

fn credential_expired_reason() -> SourceReason {
    SourceReason::new(
        "github-credential-expired",
        "GitHub 授权已过期，请重新授权。",
    )
}

fn invalid_token_response_reason() -> SourceReason {
    SourceReason::new(
        "github-invalid-token-response",
        "GitHub 未返回有效的过期用户令牌，请重新发起授权。",
    )
}

fn invalid_device_code_response() -> ProjectError {
    ProjectError::new(
        "github-invalid-device-code-response",
        "GitHub 未返回有效的设备配对信息，请稍后重试。",
    )
}

fn flow_not_found() -> ProjectError {
    ProjectError::new(
        "github-flow-not-found",
        "当前没有有效的 GitHub 配对流程，请重新发起授权。",
    )
}

fn already_connected() -> ProjectError {
    ProjectError::new(
        "github-already-connected",
        "已连接一个 GitHub 账号；请先清除本机凭据，再重新授权。",
    )
}

fn not_connected() -> ProjectError {
    ProjectError::new("github-not-connected", "GitHub 尚未连接。")
}

/// A redacted credential stored only in the OS credential store. Deliberately
/// no Debug implementation: formatting it cannot expose its token fields.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
struct StoredCredential {
    version: u8,
    access_token: String,
    refresh_token: String,
    access_expires_at: i64,
    refresh_expires_at: i64,
}

fn parse_credential(raw: &str) -> Result<StoredCredential, SourceReason> {
    let credential: StoredCredential =
        serde_json::from_str(raw).map_err(|_| credential_unreadable_reason())?;
    if credential.version != CREDENTIAL_VERSION
        || credential.access_token.is_empty()
        || credential.refresh_token.is_empty()
    {
        return Err(credential_unreadable_reason());
    }
    Ok(credential)
}

fn serialize_credential(credential: &StoredCredential) -> Result<String, SourceReason> {
    serde_json::to_string(credential)
        .map_err(|_| SourceReason::new("github-credential-store-failed", "无法编码 GitHub 凭据。"))
}

/// Validate the expiring-token contract before any token is accepted. A
/// non-expiring token, missing refresh token, or non-bearer token is a protocol
/// failure; there is deliberately no fallback to long-lived credentials.
fn credential_from_grant(
    payload: &OAuthPayload,
    now: i64,
) -> Result<StoredCredential, SourceReason> {
    let bearer = payload
        .token_type
        .as_deref()
        .map(|value| value.eq_ignore_ascii_case("bearer"))
        .unwrap_or(false);
    let access_token = payload
        .access_token
        .as_deref()
        .filter(|value| !value.is_empty());
    let refresh_token = payload
        .refresh_token
        .as_deref()
        .filter(|value| !value.is_empty());
    let expires_in = payload.expires_in.filter(|value| *value > 0);
    let refresh_expires_in = payload.refresh_token_expires_in.filter(|value| *value > 0);

    let (Some(access_token), Some(refresh_token), Some(expires_in), Some(refresh_expires_in)) =
        (access_token, refresh_token, expires_in, refresh_expires_in)
    else {
        return Err(invalid_token_response_reason());
    };
    if !bearer {
        return Err(invalid_token_response_reason());
    }

    Ok(StoredCredential {
        version: CREDENTIAL_VERSION,
        access_token: access_token.to_string(),
        refresh_token: refresh_token.to_string(),
        access_expires_at: now.saturating_add(expires_in.saturating_mul(1_000)),
        refresh_expires_at: now.saturating_add(refresh_expires_in.saturating_mul(1_000)),
    })
}

#[async_trait]
pub trait GitHubAuthTransport: Send + Sync {
    async fn request_device_code(
        &self,
        client_id: &str,
    ) -> Result<OAuthPayload, GitHubTransportError>;
    async fn poll_access_token(
        &self,
        client_id: &str,
        device_code: &str,
    ) -> Result<OAuthPayload, GitHubTransportError>;
    async fn refresh_access_token(
        &self,
        client_id: &str,
        refresh_token: &str,
    ) -> Result<OAuthPayload, GitHubTransportError>;
}

pub struct HttpGitHubTransport {
    client: reqwest::Client,
    oauth_base: String,
}

impl HttpGitHubTransport {
    pub fn new() -> Result<Self, ProjectError> {
        Self::with_base(GITHUB_OAUTH_BASE)
    }

    /// The production base is github.com; tests can point the same transport at
    /// a loopback mock server. Only https://github.com is ever used in the app.
    pub fn with_base(oauth_base: impl Into<String>) -> Result<Self, ProjectError> {
        let client = reqwest::Client::builder()
            .timeout(HTTP_TIMEOUT)
            .user_agent(format!("DevDesk/{}", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|_| {
                ProjectError::new(
                    "github-client-unavailable",
                    "无法初始化 GitHub 网络客户端。",
                )
            })?;
        Ok(Self {
            client,
            oauth_base: oauth_base.into().trim_end_matches('/').to_string(),
        })
    }

    async fn post_form(
        &self,
        path: &str,
        fields: &[(&str, &str)],
    ) -> Result<OAuthPayload, GitHubTransportError> {
        let response = self
            .client
            .post(format!("{}{}", self.oauth_base, path))
            .header(reqwest::header::ACCEPT, "application/json")
            .form(fields)
            .send()
            .await
            .map_err(|_| GitHubTransportError::Network)?;
        let status = response.status().as_u16();
        if status == 429 {
            return Err(GitHubTransportError::RateLimited);
        }
        if (500..=599).contains(&status) {
            return Err(GitHubTransportError::Server);
        }
        response
            .json::<OAuthPayload>()
            .await
            .map_err(|_| GitHubTransportError::Protocol)
    }
}

#[async_trait]
impl GitHubAuthTransport for HttpGitHubTransport {
    async fn request_device_code(
        &self,
        client_id: &str,
    ) -> Result<OAuthPayload, GitHubTransportError> {
        // scope=offline_access is the only scope a GitHub App may request; it
        // guarantees expiring user tokens and a refresh token. App permissions
        // themselves are fixed in the GitHub App registration (0023).
        self.post_form(
            "/login/device/code",
            &[("client_id", client_id), ("scope", "offline_access")],
        )
        .await
    }

    async fn poll_access_token(
        &self,
        client_id: &str,
        device_code: &str,
    ) -> Result<OAuthPayload, GitHubTransportError> {
        self.post_form(
            "/login/oauth/access_token",
            &[
                ("client_id", client_id),
                ("device_code", device_code),
                ("grant_type", DEVICE_CODE_GRANT_TYPE),
            ],
        )
        .await
    }

    async fn refresh_access_token(
        &self,
        client_id: &str,
        refresh_token: &str,
    ) -> Result<OAuthPayload, GitHubTransportError> {
        // Device-flow-issued tokens do not require client_secret for refresh.
        self.post_form(
            "/login/oauth/access_token",
            &[
                ("client_id", client_id),
                ("grant_type", REFRESH_TOKEN_GRANT_TYPE),
                ("refresh_token", refresh_token),
            ],
        )
        .await
    }
}

#[derive(Clone)]
struct PendingDeviceFlow {
    flow_id: String,
    device_code: String,
    expires_at: i64,
    interval_seconds: i64,
}

/// In-memory registry for the single pending device flow. The device_code is a
/// secret-like bearer value and is never serialized or returned to the UI.
#[derive(Default)]
pub struct DeviceFlowRegistry {
    pending: Mutex<Option<PendingDeviceFlow>>,
}

impl DeviceFlowRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    fn replace(&self, flow: PendingDeviceFlow) {
        *self
            .pending
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(flow);
    }

    fn get(&self) -> Option<PendingDeviceFlow> {
        self.pending
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }

    fn clear_if(&self, flow_id: &str) -> bool {
        let mut pending = self
            .pending
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if pending
            .as_ref()
            .map(|flow| flow.flow_id == flow_id)
            .unwrap_or(false)
        {
            *pending = None;
            true
        } else {
            false
        }
    }

    fn update_interval_if(&self, flow_id: &str, interval_seconds: i64) {
        let mut pending = self
            .pending
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(flow) = pending.as_mut() {
            if flow.flow_id == flow_id {
                flow.interval_seconds = interval_seconds;
            }
        }
    }
}

pub struct GitHubAuthService<'a> {
    database: &'a Database,
    credentials: &'a dyn CredentialStore,
    transport: &'a dyn GitHubAuthTransport,
    flows: &'a DeviceFlowRegistry,
    client_id: &'a str,
}

/// Cancel a pending flow without needing database or network access. The
/// comparison by flow_id ensures a stale UI timer cannot cancel a newer flow.
pub fn cancel_device_flow(flows: &DeviceFlowRegistry, flow_id: &str) -> bool {
    flows.clear_if(flow_id)
}

impl<'a> GitHubAuthService<'a> {
    pub fn new(
        database: &'a Database,
        credentials: &'a dyn CredentialStore,
        transport: &'a dyn GitHubAuthTransport,
        flows: &'a DeviceFlowRegistry,
    ) -> Self {
        Self {
            database,
            credentials,
            transport,
            flows,
            client_id: GITHUB_CLIENT_ID,
        }
    }

    async fn ensure_github_source(&self, now: i64) -> Result<(), ProjectError> {
        SourceRepository::new(self.database.pool())
            .ensure_source(
                GITHUB_SOURCE_ID,
                SourceType::GitHub,
                "GitHub",
                GITHUB_TTL_MS,
                now,
            )
            .await?;
        Ok(())
    }

    async fn insert_auth_sync(
        &self,
        result: SyncResult,
        error: Option<&SourceReason>,
        now: i64,
    ) -> Result<(), ProjectError> {
        let sync = NewSyncRecord {
            source_id: GITHUB_SOURCE_ID.to_string(),
            started_at: now,
            finished_at: now,
            result,
            error: error.cloned(),
            // 0024 only performs credential health checks. No Repo/PR/Issue
            // scope is claimed until 0026+, so data freshness stays UNVERIFIED.
            coverage: Vec::new(),
        };
        SourceRepository::new(self.database.pool())
            .insert_sync(&sync)
            .await?;
        Ok(())
    }

    async fn mark_auth_success(&self, now: i64) -> Result<(), ProjectError> {
        self.ensure_github_source(now).await?;
        SourceRepository::new(self.database.pool())
            .record_health(
                GITHUB_SOURCE_ID,
                SourceHealthStatus::Available,
                None,
                now,
                now,
            )
            .await?;
        self.insert_auth_sync(SyncResult::Succeeded, None, now)
            .await
    }

    async fn mark_auth_reauth(
        &self,
        reason: &SourceReason,
        health: SourceHealthStatus,
        now: i64,
    ) -> Result<(), ProjectError> {
        GitHubAuthRepository::new(self.database.pool())
            .mark_reauth_required(reason, now)
            .await?;
        self.ensure_github_source(now).await?;
        SourceRepository::new(self.database.pool())
            .record_health(GITHUB_SOURCE_ID, health, Some(reason), now, now)
            .await?;
        self.insert_auth_sync(SyncResult::Failed, Some(reason), now)
            .await
    }

    /// A transient auth request failure is a Sync Result only. It never changes
    /// Source Health and never deletes valid credentials.
    async fn mark_auth_transient(
        &self,
        reason: &SourceReason,
        now: i64,
    ) -> Result<(), ProjectError> {
        GitHubAuthRepository::new(self.database.pool())
            .mark_transient_error(reason, now)
            .await?;
        self.ensure_github_source(now).await?;
        self.insert_auth_sync(SyncResult::Failed, Some(reason), now)
            .await
    }

    /// Read the non-secret connection view. Missing/unreadable/expired refresh
    /// credentials are converted into one persisted reauthorization state (and
    /// one failed SyncResult); later reads of REAUTH_REQUIRED do not spam history.
    pub async fn connection(&self, now: i64) -> Result<GitHubConnectionView, ProjectError> {
        let repository = GitHubAuthRepository::new(self.database.pool());
        let Some(row) = repository.get_connection().await? else {
            return Ok(disconnected_view());
        };
        if row.status == GitHubConnectionState::ReauthRequired {
            return Ok(reauth_view(&row));
        }

        let raw = self.credentials.load().map_err(|error| {
            ProjectError::new("github-credential-store-unavailable", error.message)
        })?;
        let credential = match raw.as_deref() {
            None => {
                let reason = credential_missing_reason();
                let _ = self.credentials.delete();
                self.mark_auth_reauth(&reason, SourceHealthStatus::Unavailable, now)
                    .await?;
                return Ok(self.reauth_view_after_update(&repository, now).await?);
            }
            Some(raw) => match parse_credential(raw) {
                Ok(credential) => credential,
                Err(reason) => {
                    let _ = self.credentials.delete();
                    self.mark_auth_reauth(&reason, SourceHealthStatus::Unavailable, now)
                        .await?;
                    return Ok(self.reauth_view_after_update(&repository, now).await?);
                }
            },
        };

        if now >= row.refresh_expires_at {
            let _ = credential;
            let reason = credential_expired_reason();
            let _ = self.credentials.delete();
            self.mark_auth_reauth(&reason, SourceHealthStatus::PermissionDenied, now)
                .await?;
            return Ok(self.reauth_view_after_update(&repository, now).await?);
        }

        Ok(GitHubConnectionView {
            state: GitHubConnectionState::Connected,
            connected_at: Some(row.connected_at),
            access_expires_at: Some(row.access_expires_at),
            refresh_expires_at: Some(row.refresh_expires_at),
            last_refreshed_at: row.last_refreshed_at,
            last_error: row.last_error,
            needs_refresh: now >= row.access_expires_at,
        })
    }

    async fn reauth_view_after_update(
        &self,
        repository: &GitHubAuthRepository<'_>,
        _now: i64,
    ) -> Result<GitHubConnectionView, ProjectError> {
        let row = repository.get_connection().await?.ok_or_else(|| {
            ProjectError::new(
                "database-error",
                "GitHub 连接状态无法重新读取，请稍后重试。",
            )
        })?;
        Ok(reauth_view(&row))
    }

    pub async fn begin_device_flow(&self, now: i64) -> Result<GitHubDeviceFlowView, ProjectError> {
        if self.connection(now).await?.state == GitHubConnectionState::Connected {
            return Err(already_connected());
        }

        let payload = self
            .transport
            .request_device_code(self.client_id)
            .await
            .map_err(|error| reason_error(&transport_reason(error)))?;
        if let Some(code) = payload.error.as_deref() {
            return Err(reason_error(&oauth_error_reason(code)));
        }

        let Some(device_code) = payload
            .device_code
            .clone()
            .filter(|value| !value.is_empty())
        else {
            return Err(invalid_device_code_response());
        };
        let Some(user_code) = payload.user_code.clone().filter(|value| !value.is_empty()) else {
            return Err(invalid_device_code_response());
        };
        let Some(verification_uri) = payload
            .verification_uri
            .clone()
            .filter(|value| !value.is_empty())
        else {
            return Err(invalid_device_code_response());
        };
        let Some(expires_in) = payload.expires_in.filter(|value| *value > 0) else {
            return Err(invalid_device_code_response());
        };
        let Some(interval) = payload.interval.filter(|value| *value > 0) else {
            return Err(invalid_device_code_response());
        };

        let flow = PendingDeviceFlow {
            flow_id: Uuid::new_v4().to_string(),
            device_code,
            expires_at: now.saturating_add(expires_in.saturating_mul(1_000)),
            interval_seconds: interval,
        };
        let view = GitHubDeviceFlowView {
            flow_id: flow.flow_id.clone(),
            user_code,
            verification_uri,
            expires_at: flow.expires_at,
            interval_seconds: interval,
        };
        self.flows.replace(flow);
        Ok(view)
    }

    pub async fn poll_device_flow(
        &self,
        flow_id: &str,
        now: i64,
    ) -> Result<GitHubDeviceFlowPoll, ProjectError> {
        let Some(pending) = self.flows.get() else {
            return Err(flow_not_found());
        };
        if pending.flow_id != flow_id {
            return Err(flow_not_found());
        }

        if now >= pending.expires_at {
            self.flows.clear_if(flow_id);
            return Ok(GitHubDeviceFlowPoll::terminal(
                GitHubDeviceFlowStatus::Expired,
                SourceReason::new(
                    "github-device-code-expired",
                    "配对码已过期，请重新发起授权。",
                ),
            ));
        }

        let payload = self
            .transport
            .poll_access_token(self.client_id, &pending.device_code)
            .await
            .map_err(|error| reason_error(&transport_reason(error)))?;

        if let Some(code) = payload.error.as_deref() {
            return match code {
                "authorization_pending" => {
                    Ok(GitHubDeviceFlowPoll::pending(pending.interval_seconds))
                }
                "slow_down" => {
                    let interval = payload
                        .interval
                        .filter(|value| *value > 0)
                        .unwrap_or_else(|| pending.interval_seconds.saturating_add(5))
                        .max(1);
                    self.flows.update_interval_if(flow_id, interval);
                    Ok(GitHubDeviceFlowPoll::slow_down(interval))
                }
                "expired_token" => {
                    self.flows.clear_if(flow_id);
                    Ok(GitHubDeviceFlowPoll::terminal(
                        GitHubDeviceFlowStatus::Expired,
                        oauth_error_reason("expired_token"),
                    ))
                }
                "access_denied" => {
                    self.flows.clear_if(flow_id);
                    Ok(GitHubDeviceFlowPoll::terminal(
                        GitHubDeviceFlowStatus::Denied,
                        oauth_error_reason("access_denied"),
                    ))
                }
                other => {
                    self.flows.clear_if(flow_id);
                    Ok(GitHubDeviceFlowPoll::terminal(
                        GitHubDeviceFlowStatus::Error,
                        oauth_error_reason(other),
                    ))
                }
            };
        }

        let credential = match credential_from_grant(&payload, now) {
            Ok(credential) => credential,
            Err(reason) => {
                self.flows.clear_if(flow_id);
                return Ok(GitHubDeviceFlowPoll::terminal(
                    GitHubDeviceFlowStatus::Error,
                    reason,
                ));
            }
        };
        let encoded = match serialize_credential(&credential) {
            Ok(encoded) => encoded,
            Err(reason) => {
                self.flows.clear_if(flow_id);
                return Ok(GitHubDeviceFlowPoll::terminal(
                    GitHubDeviceFlowStatus::Error,
                    reason,
                ));
            }
        };
        if self.credentials.store(&encoded).is_err() {
            self.flows.clear_if(flow_id);
            return Ok(GitHubDeviceFlowPoll::terminal(
                GitHubDeviceFlowStatus::Error,
                SourceReason::new(
                    "github-credential-store-unavailable",
                    "无法把 GitHub 凭据保存到操作系统凭据存储。",
                ),
            ));
        }

        let repository = GitHubAuthRepository::new(self.database.pool());
        if let Err(error) = repository
            .save_connected(
                now,
                credential.access_expires_at,
                credential.refresh_expires_at,
            )
            .await
        {
            let _ = self.credentials.delete();
            self.flows.clear_if(flow_id);
            return Err(ProjectError::from(error));
        }
        if let Err(error) = self.mark_auth_success(now).await {
            // Do not leave a connection marked connected when its Source/history
            // could not be persisted.
            let _ = self.credentials.delete();
            let _ = repository.delete_connection().await;
            self.flows.clear_if(flow_id);
            return Err(error);
        }

        self.flows.clear_if(flow_id);
        let connection = self.connection(now).await?;
        Ok(GitHubDeviceFlowPoll {
            status: GitHubDeviceFlowStatus::Connected,
            interval_seconds: None,
            reason: None,
            connection: Some(connection),
        })
    }

    pub fn cancel_device_flow(&self, flow_id: &str) -> bool {
        self.flows.clear_if(flow_id)
    }

    /// A read-only GitHub API call returned 401. The stored access token was
    /// accepted locally as unexpired but GitHub has rejected it (for example
    /// the user revoked the App authorization). Remove the local secret once,
    /// mark reauthorization required, and stop future retries until the user
    /// explicitly authorizes again. Repeated calls are idempotent.
    pub async fn handle_api_unauthorized(&self, now: i64) -> Result<(), ProjectError> {
        let repository = GitHubAuthRepository::new(self.database.pool());
        let Some(row) = repository.get_connection().await? else {
            return Ok(());
        };
        if row.status == GitHubConnectionState::ReauthRequired {
            return Ok(());
        }
        let _ = self.credentials.delete();
        let reason = oauth_error_reason("bad_refresh_token");
        self.mark_auth_reauth(&reason, SourceHealthStatus::PermissionDenied, now)
            .await?;
        Ok(())
    }

    /// Return a usable access token to an in-process collector. Tokens are
    /// never returned from an IPC command. If the token is still valid, no
    /// network request is made. When expired, refresh exactly once; a transport
    /// failure leaves credentials intact for a later explicit retry, while a
    /// rejected refresh transitions to REAUTH_REQUIRED and stops future retries.
    pub async fn ensure_access_token(&self, now: i64) -> Result<String, ProjectError> {
        let repository = GitHubAuthRepository::new(self.database.pool());
        let Some(row) = repository.get_connection().await? else {
            return Err(not_connected());
        };
        if row.status == GitHubConnectionState::ReauthRequired {
            return Err(reason_error(row.last_error.as_ref().unwrap_or(
                &SourceReason::new("github-reauth-required", "GitHub 需要重新授权。"),
            )));
        }

        let raw = self.credentials.load().map_err(|error| {
            ProjectError::new("github-credential-store-unavailable", error.message)
        })?;
        let Some(raw) = raw else {
            let reason = credential_missing_reason();
            let _ = self.credentials.delete();
            self.mark_auth_reauth(&reason, SourceHealthStatus::Unavailable, now)
                .await?;
            return Err(reason_error(&reason));
        };
        let credential = match parse_credential(&raw) {
            Ok(credential) => credential,
            Err(reason) => {
                let _ = self.credentials.delete();
                self.mark_auth_reauth(&reason, SourceHealthStatus::Unavailable, now)
                    .await?;
                return Err(reason_error(&reason));
            }
        };

        if now >= row.refresh_expires_at {
            let reason = credential_expired_reason();
            let _ = self.credentials.delete();
            self.mark_auth_reauth(&reason, SourceHealthStatus::PermissionDenied, now)
                .await?;
            return Err(reason_error(&reason));
        }
        if now < row.access_expires_at {
            return Ok(credential.access_token);
        }

        let payload = match self
            .transport
            .refresh_access_token(self.client_id, &credential.refresh_token)
            .await
        {
            Ok(payload) => payload,
            Err(error) => {
                let reason = transport_reason(error);
                self.mark_auth_transient(&reason, now).await?;
                return Err(reason_error(&reason));
            }
        };

        if let Some(code) = payload.error.as_deref() {
            if code == "bad_refresh_token" {
                let reason = oauth_error_reason(code);
                let _ = self.credentials.delete();
                self.mark_auth_reauth(&reason, SourceHealthStatus::PermissionDenied, now)
                    .await?;
                return Err(reason_error(&reason));
            }
            let reason = oauth_error_reason(code);
            self.mark_auth_transient(&reason, now).await?;
            return Err(reason_error(&reason));
        }

        let new_credential = match credential_from_grant(&payload, now) {
            Ok(credential) => credential,
            Err(reason) => {
                let _ = self.credentials.delete();
                self.mark_auth_reauth(&reason, SourceHealthStatus::Error, now)
                    .await?;
                return Err(reason_error(&reason));
            }
        };
        let encoded = match serialize_credential(&new_credential) {
            Ok(encoded) => encoded,
            Err(reason) => {
                let _ = self.credentials.delete();
                self.mark_auth_reauth(&reason, SourceHealthStatus::Error, now)
                    .await?;
                return Err(reason_error(&reason));
            }
        };
        if self.credentials.store(&encoded).is_err() {
            let _ = self.credentials.delete();
            let reason = SourceReason::new(
                "github-credential-store-unavailable",
                "无法把 GitHub 凭据保存到操作系统凭据存储。",
            );
            self.mark_auth_reauth(&reason, SourceHealthStatus::Error, now)
                .await?;
            return Err(reason_error(&reason));
        }

        repository
            .save_refreshed(
                now,
                new_credential.access_expires_at,
                new_credential.refresh_expires_at,
            )
            .await?;
        self.mark_auth_success(now).await?;
        Ok(new_credential.access_token)
    }

    pub async fn refresh_credentials(
        &self,
        now: i64,
    ) -> Result<GitHubConnectionView, ProjectError> {
        self.ensure_access_token(now).await?;
        self.connection(now).await
    }

    /// Clear only the local credential and metadata. GitHub-side authorization
    /// is revoked by the user in GitHub Settings; this method never calls a
    /// GitHub mutation API. Source history is retained.
    pub async fn clear_credentials(&self, now: i64) -> Result<GitHubConnectionView, ProjectError> {
        self.credentials.delete().map_err(|error| {
            ProjectError::new("github-credential-store-unavailable", error.message)
        })?;
        GitHubAuthRepository::new(self.database.pool())
            .delete_connection()
            .await?;

        let source_repository = SourceRepository::new(self.database.pool());
        if source_repository.get_row(GITHUB_SOURCE_ID).await?.is_some() {
            let reason = SourceReason::new("github-disconnected", "GitHub 尚未连接。");
            source_repository
                .record_health(
                    GITHUB_SOURCE_ID,
                    SourceHealthStatus::Unknown,
                    Some(&reason),
                    now,
                    now,
                )
                .await?;
        }
        Ok(disconnected_view())
    }
}
