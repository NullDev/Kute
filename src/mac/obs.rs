use crate::bridge;

pub fn set_plugin_installed(frame: &cef::Frame, _install: bool) {
    crate::CONFIG.lock().unwrap().set("obsCapturePlugin", false);
    crate::config::save_soon();
    let payload = serde_json::json!({
        "type": "obs-plugin",
        "ok": false,
        "message": "The OBS plugin is Windows only. On macOS add a macOS Screen Capture source for the Kute window.",
    });
    bridge::post_json_to_frame(frame, &payload.to_string());
}

pub fn handle_cli_flags() -> bool {
    false
}
