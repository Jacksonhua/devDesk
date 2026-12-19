//! Operating-system credential storage boundary for GitHub tokens.
//!
//! The production store is the Windows Credential Manager (through the keyring
//! crate). No token ever belongs in SQLite, config, logs, or an IPC response.
//! Tests inject the in-memory implementation; automated tests never touch the
//! real OS credential store.

use std::fmt;
use std::sync::Mutex;

/// One entry only. The service/account names are non-secret and also form the
/// credential reference that the database may store.
pub const CREDENTIAL_SERVICE: &str = "com.devdesk.desktop.github";
pub const CREDENTIAL_ACCOUNT: &str = "github.com/user-access";
pub const CREDENTIAL_REF: &str = "github.com/user-access";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CredentialStoreError {
    pub message: String,
}

impl CredentialStoreError {
    pub fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
        }
    }
}

impl fmt::Display for CredentialStoreError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for CredentialStoreError {}

/// Load/store/delete a single opaque credential payload. Implementations must
/// not log `secret` and must map backend errors to fixed, secret-free messages.
pub trait CredentialStore: Send + Sync {
    fn load(&self) -> Result<Option<String>, CredentialStoreError>;
    fn store(&self, secret: &str) -> Result<(), CredentialStoreError>;
    fn delete(&self) -> Result<(), CredentialStoreError>;
}

/// Test-only in-memory implementation. Each instance holds exactly one slot,
/// mirroring the single connected-account credential.
#[derive(Default)]
pub struct MemoryCredentialStore {
    inner: Mutex<Option<String>>,
}

impl MemoryCredentialStore {
    pub fn new() -> Self {
        Self::default()
    }
}

impl CredentialStore for MemoryCredentialStore {
    fn load(&self) -> Result<Option<String>, CredentialStoreError> {
        Ok(self
            .inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone())
    }

    fn store(&self, secret: &str) -> Result<(), CredentialStoreError> {
        *self
            .inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(secret.to_string());
        Ok(())
    }

    fn delete(&self) -> Result<(), CredentialStoreError> {
        *self
            .inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = None;
        Ok(())
    }
}

/// Production store: Windows Credential Manager on Windows via keyring's
/// `windows-native` backend. The code is still compiled on other targets in
/// this Windows-first project; unavailable platform backends return a fixed
/// error instead of falling back to plaintext storage.
pub struct OsCredentialStore;

impl OsCredentialStore {
    pub fn new() -> Self {
        Self
    }
}

impl Default for OsCredentialStore {
    fn default() -> Self {
        Self::new()
    }
}

impl CredentialStore for OsCredentialStore {
    fn load(&self) -> Result<Option<String>, CredentialStoreError> {
        let entry = keyring::Entry::new(CREDENTIAL_SERVICE, CREDENTIAL_ACCOUNT)
            .map_err(|_| CredentialStoreError::new("无法访问操作系统凭据存储。"))?;
        match entry.get_password() {
            Ok(secret) => Ok(Some(secret)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err(CredentialStoreError::new(
                "无法读取操作系统凭据存储中的 GitHub 凭据。",
            )),
        }
    }

    fn store(&self, secret: &str) -> Result<(), CredentialStoreError> {
        let entry = keyring::Entry::new(CREDENTIAL_SERVICE, CREDENTIAL_ACCOUNT)
            .map_err(|_| CredentialStoreError::new("无法访问操作系统凭据存储。"))?;
        entry
            .set_password(secret)
            .map_err(|_| CredentialStoreError::new("无法把 GitHub 凭据保存到操作系统凭据存储。"))
    }

    fn delete(&self) -> Result<(), CredentialStoreError> {
        let entry = keyring::Entry::new(CREDENTIAL_SERVICE, CREDENTIAL_ACCOUNT)
            .map_err(|_| CredentialStoreError::new("无法访问操作系统凭据存储。"))?;
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(_) => Err(CredentialStoreError::new(
                "无法清除操作系统凭据存储中的 GitHub 凭据。",
            )),
        }
    }
}
