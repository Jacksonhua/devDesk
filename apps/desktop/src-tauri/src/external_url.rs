//! User-triggered handoff of a GitHub link to the system default browser.
//!
//! Tauri's default new-window policy is `Deny`, so a plain `<a target="_blank">`
//! is cancelled by WebView2 before it reaches the browser. This command is the
//! explicit opening path for the links the product displays. It accepts only
//! `https://github.com/...` and never reads GitHub on the user's behalf.

use crate::domain::ProjectError;

const MAX_URL_LENGTH: usize = 4096;

fn invalid_url() -> ProjectError {
    ProjectError::new(
        "external-url-invalid",
        "这个链接不是可打开的 GitHub HTTPS 地址。",
    )
}

/// Parses and validates a URL shown by the UI before any browser handoff.
///
/// Only `https://github.com` on the default port, without credentials, is
/// accepted. The parsed URL is returned in canonical form so the browser never
/// receives the raw value from the database or the GitHub API.
fn validate_github_url(raw: &str) -> Result<String, ProjectError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_URL_LENGTH {
        return Err(invalid_url());
    }
    let parsed = tauri::Url::parse(trimmed).map_err(|_| invalid_url())?;
    if parsed.scheme() != "https"
        || parsed.host_str() != Some("github.com")
        || parsed.port().is_some()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
    {
        return Err(invalid_url());
    }
    Ok(parsed.to_string())
}

/// Opens one product-displayed GitHub link in the user's default browser.
pub fn open_github_url_in_browser(raw: &str) -> Result<(), ProjectError> {
    let url = validate_github_url(raw)?;
    launch_default_browser(&url)
}

#[cfg(windows)]
fn launch_default_browser(url: &str) -> Result<(), ProjectError> {
    use std::ptr;

    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    fn wide_null(value: &str) -> Vec<u16> {
        value.encode_utf16().chain(std::iter::once(0)).collect()
    }

    let operation = wide_null("open");
    let target = wide_null(url);
    // `open` asks Windows to hand the HTTPS URL to the registered default browser.
    // No shell command line is built and no argument is concatenated.
    let result = unsafe {
        ShellExecuteW(
            ptr::null_mut(),
            operation.as_ptr(),
            target.as_ptr(),
            ptr::null(),
            ptr::null(),
            SW_SHOWNORMAL,
        )
    };
    if result as isize <= 32 {
        return Err(ProjectError::new(
            "external-url-open-failed",
            "无法在系统默认浏览器中打开这个 GitHub 链接，请重试。",
        ));
    }
    Ok(())
}

#[cfg(not(windows))]
fn launch_default_browser(_url: &str) -> Result<(), ProjectError> {
    Err(ProjectError::new(
        "external-url-unsupported-platform",
        "当前版本只支持在 Windows 的默认浏览器中打开链接。",
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_the_github_https_links_shown_by_the_app() {
        for url in [
            "https://github.com/apps/devdesk-jacksonhua/installations/new",
            "https://github.com/login/device",
            "https://github.com/Jacksonhua/devdesk-github-test",
            "https://github.com/Jacksonhua/devdesk-github-test/pull/2#discussion_r123",
            "https://github.com/Jacksonhua/devdesk-github-test/issues/7#issuecomment-456",
            "https://github.com/Jacksonhua/devdesk-github-test/commit/abc123",
            "https://github.com/Jacksonhua/devdesk-github-test/actions/runs/1/job/2",
        ] {
            assert_eq!(validate_github_url(url).unwrap(), url);
        }
    }

    #[test]
    fn trims_surrounding_whitespace_and_normalises_the_host() {
        assert_eq!(
            validate_github_url("  https://GitHub.com/acme/alpha  ").unwrap(),
            "https://github.com/acme/alpha"
        );
    }

    #[test]
    fn rejects_links_that_are_not_github_https_urls() {
        for url in [
            "",
            "   ",
            "github.com/acme/alpha",
            "http://github.com/acme/alpha",
            "https://evil.example/acme/alpha",
            "https://github.com.evil.example/acme/alpha",
            "https://github.com@evil.example/acme/alpha",
            "https://user:secret@github.com/acme/alpha",
            "https://github.com:8443/acme/alpha",
            "javascript:alert(1)",
            "file:///C:/Windows/System32/calc.exe",
            "mailto:user@github.com",
            "ssh://git@github.com/acme/alpha.git",
        ] {
            let error = validate_github_url(url).unwrap_err();
            assert_eq!(
                error.code, "external-url-invalid",
                "unexpectedly accepted {url:?}"
            );
        }
    }

    #[test]
    fn rejects_an_unbounded_url() {
        let oversized = format!("https://github.com/{}", "a".repeat(MAX_URL_LENGTH));
        assert_eq!(
            validate_github_url(&oversized).unwrap_err().code,
            "external-url-invalid"
        );
    }

    #[cfg(not(windows))]
    #[test]
    fn non_windows_platforms_report_an_explicit_unsupported_error() {
        let error = open_github_url_in_browser("https://github.com/acme/alpha").unwrap_err();
        assert_eq!(error.code, "external-url-unsupported-platform");
    }
}
