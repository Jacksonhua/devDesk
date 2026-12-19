use std::fs;

use serde_json::Value;

#[test]
fn main_window_can_open_the_native_directory_picker_but_gains_no_other_dialog_capabilities() {
    let capabilities_path =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("capabilities/default.json");
    let capabilities: Value =
        serde_json::from_str(&fs::read_to_string(capabilities_path).unwrap()).unwrap();
    let permissions = capabilities["permissions"].as_array().unwrap();
    assert_eq!(capabilities["windows"][0], "main");
    assert!(permissions.iter().any(|value| value == "dialog:allow-open"));
    assert!(permissions
        .iter()
        .any(|value| value == "clipboard-manager:allow-write-text"));
    for forbidden in [
        "dialog:allow-save",
        "dialog:allow-ask",
        "dialog:allow-confirm",
        "dialog:allow-message",
        "dialog:allow-close",
        "dialog:allow-destroy",
        "dialog:default",
    ] {
        assert!(
            !permissions.iter().any(|value| value == forbidden),
            "unexpected dialog permission {forbidden}"
        );
    }
}
