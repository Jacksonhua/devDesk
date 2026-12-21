use std::fs;
use std::path::PathBuf;

use serde_json::Value;

fn config_path() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tauri.conf.json")
}

fn config() -> Value {
    serde_json::from_str(&fs::read_to_string(config_path()).expect("tauri.conf.json is readable"))
        .expect("tauri.conf.json is valid JSON")
}

#[test]
fn windows_bundle_is_a_per_user_nsis_installer_without_elevation() {
    let config = config();
    let bundle = &config["bundle"];
    assert_eq!(bundle["active"], true);
    let targets = bundle["targets"].as_array().expect("targets is an array");
    assert_eq!(
        targets.len(),
        1,
        "one deterministic installer target: {targets:?}"
    );
    assert_eq!(targets[0], "nsis");

    let windows = &bundle["windows"];
    assert_eq!(windows["nsis"]["installMode"], "currentUser");
    assert_eq!(windows["nsis"]["displayLanguageSelector"], false);
    // WebView2 is the only runtime prerequisite; the bootstrapper is silent and needs a
    // network connection only on machines where WebView2 is missing.
    assert_eq!(
        windows["webviewInstallMode"]["type"],
        "downloadBootstrapper"
    );
    assert_eq!(windows["webviewInstallMode"]["silent"], true);
    let _ = &windows["nsis"]["startMenuFolder"];
}

#[test]
fn installer_never_offers_a_silent_data_delete_option_or_downgrade() {
    let config = config();
    let windows = &config["bundle"]["windows"];
    // Downgrades are refused so an older schema can never be opened over newer user data.
    assert_eq!(windows["allowDowngrades"], false);
    // Tauri 2's NSIS uninstaller has no auto-delete-app-data switch. Make sure nobody adds
    // a hook/template that would delete or rewrite the database directory on uninstall.
    assert!(
        windows["nsis"].get("installerHooks").is_none(),
        "no uninstall hooks that could delete app data"
    );
    assert!(
        windows["nsis"].get("template").is_none(),
        "use the stock NSIS template"
    );
    let raw = fs::read_to_string(config_path()).unwrap();
    for forbidden in ["deleteAppData", "delete_app_data", "DELETEAPPDATA"] {
        assert!(
            !raw.contains(forbidden),
            "unexpected data-deletion option {forbidden}"
        );
    }
    // No updater configuration is present in this slice.
    assert!(config
        .get("plugins")
        .and_then(|plugins| plugins.get("updater"))
        .is_none());
}

#[test]
fn main_window_disables_tauri_native_drag_drop_for_frontend_html5_drag() {
    let config = config();
    let windows = config["app"]["windows"]
        .as_array()
        .expect("app.windows must be an array");
    assert_eq!(
        windows.len(),
        1,
        "only the main application window is configured"
    );
    assert_eq!(windows[0]["label"], "main");
    // Tauri replaces WebView2's drag/drop handler by default on Windows. HTML5 drag events
    // (used by the Tasks board) only reach the frontend after this native handler is disabled.
    assert_eq!(windows[0]["dragDropEnabled"], false);
}

#[test]
fn app_versions_are_in_sync_and_no_update_cloud_or_analytics_plugin_was_added() {
    let config = config();
    let version = config["version"].as_str().expect("version is a string");
    assert_eq!(config["identifier"], "com.devdesk.desktop");

    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let cargo = fs::read_to_string(manifest_dir.join("Cargo.toml")).unwrap();
    let package_version_line = cargo
        .lines()
        .find(|line| line.trim_start().starts_with("version ="))
        .expect("package version line");
    assert!(
        package_version_line.contains(&format!("\"{version}\"")),
        "Cargo package version must match tauri.conf.json"
    );
    let package_json: Value = serde_json::from_str(
        &fs::read_to_string(manifest_dir.join("..").join("package.json")).unwrap(),
    )
    .unwrap();
    assert_eq!(
        package_json["version"], version,
        "package.json version must match"
    );

    // This slice must not introduce update, cloud, telemetry or analytics dependencies.
    let dependencies = serde_json::to_string(&package_json["dependencies"]).unwrap()
        + &serde_json::to_string(&package_json["devDependencies"]).unwrap();
    for forbidden in [
        "updater",
        "analytics",
        "telemetry",
        "sentry",
        "posthog",
        "segment",
    ] {
        assert!(
            !dependencies.to_ascii_lowercase().contains(forbidden),
            "forbidden dependency {forbidden}"
        );
    }
    let cargo_lower = cargo.to_ascii_lowercase();
    for forbidden in [
        "tauri-plugin-updater",
        "tauri-plugin-http",
        "sentry",
        "opentelemetry",
    ] {
        assert!(
            !cargo_lower.contains(forbidden),
            "forbidden Cargo dependency {forbidden}"
        );
    }
}
