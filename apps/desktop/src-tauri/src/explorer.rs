//! Controlled local "open in Windows Explorer" action for confirmed ProjectPath roots.
//!
//! The command accepts stable Project/ProjectPath ids, re-reads the persisted registered
//! root and re-validates it before asking Windows Explorer to open exactly that directory.
//! It never concatenates a shell command line, never opens a parent directory as a
//! fallback and never changes Git or GitHub state.

use std::fs;
use std::path::Path;
#[cfg(windows)]
use std::path::PathBuf;

use crate::database::Database;
use crate::domain::ProjectError;
use crate::projects;

/// Opens one confirmed ProjectPath root in Windows Explorer.
///
/// The ProjectPath must still belong to the given confirmed Project. The registered root
/// is validated again at click time: a missing/unreadable path or a non-directory is
/// reported to the UI and nothing is opened. When validation succeeds, Explorer receives
/// exactly this directory (never a guessed parent).
pub async fn open_project_path_in_explorer(
    database: &Database,
    project_id: &str,
    path_id: &str,
) -> Result<(), ProjectError> {
    let project = projects::get_project(database, project_id).await?;
    let path = project
        .paths
        .iter()
        .find(|path| path.id == path_id)
        .ok_or_else(|| {
            ProjectError::new(
                "project-path-not-found",
                "找不到这个 ProjectPath，可能它已被移除；请刷新页面后重试。",
            )
        })?;
    open_directory_in_explorer(Path::new(&path.root_path))
}

/// Validates that `path` is currently an accessible directory without opening anything.
pub(crate) fn validate_explorer_directory(path: &Path) -> Result<(), ProjectError> {
    let metadata = fs::metadata(path).map_err(|_| {
        ProjectError::new(
            "path-unavailable",
            "路径不存在或当前不可访问，无法打开资源管理器。",
        )
    })?;
    if !metadata.is_dir() {
        return Err(ProjectError::new(
            "path-not-a-directory",
            "这个路径不是目录，无法打开资源管理器。",
        ));
    }
    Ok(())
}

/// Re-validates the registered directory and asks the OS file manager to open it.
///
/// Only Windows is implemented for this task. Other platforms return a clear error
/// instead of guessing a file manager command. A spawn failure is reported to the UI;
/// the parent directory is never opened as a fallback.
fn open_directory_in_explorer(path: &Path) -> Result<(), ProjectError> {
    validate_explorer_directory(path)?;
    launch_explorer(path)
}

#[cfg(windows)]
fn launch_explorer(path: &Path) -> Result<(), ProjectError> {
    use std::process::{Command, Stdio};

    // Resolve the Windows system executable explicitly when possible rather than relying
    // on the parent process PATH. `Command` passes the directory as one argument without a
    // shell, so the frontend never builds an explorer.exe command line.
    let explorer = std::env::var_os("SystemRoot")
        .map(PathBuf::from)
        .map(|root| root.join("explorer.exe"))
        .filter(|candidate| candidate.is_file())
        .unwrap_or_else(|| PathBuf::from("explorer.exe"));
    Command::new(explorer)
        .arg(path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(drop)
        .map_err(|_| {
            ProjectError::new(
                "explorer-open-failed",
                "无法打开 Windows 资源管理器，请重试。",
            )
        })
}

#[cfg(not(windows))]
fn launch_explorer(_path: &Path) -> Result<(), ProjectError> {
    Err(ProjectError::new(
        "explorer-unsupported-platform",
        "当前版本只支持在 Windows 资源管理器中打开目录。",
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_an_existing_directory() {
        let directory = tempfile::tempdir().expect("temporary directory");
        validate_explorer_directory(directory.path()).expect("directory is openable");
    }

    #[test]
    fn rejects_a_missing_path_without_guessing_a_parent() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let missing = directory.path().join("removed-root");
        let error = validate_explorer_directory(&missing).expect_err("missing path is rejected");
        assert_eq!(error.code, "path-unavailable");
    }

    #[test]
    fn rejects_a_file_instead_of_a_directory() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let file = directory.path().join("not-a-directory.txt");
        fs::write(&file, "file").expect("fixture file");
        let error = validate_explorer_directory(&file).expect_err("file is rejected");
        assert_eq!(error.code, "path-not-a-directory");
    }
}
