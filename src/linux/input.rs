use crate::{bridge, window};
use cef::*;
use std::sync::atomic::{AtomicBool, Ordering};

static POINTER_LOCKED: AtomicBool = AtomicBool::new(false);
static RAMPBOOST: AtomicBool = AtomicBool::new(false);
const SPACE_MS: i64 = 5;
const VK_SPACE: i32 = 0x20;
#[cfg(target_os = "linux")]
const SPACE_KEYCODE: i32 = 65;
#[cfg(target_os = "macos")]
const SPACE_KEYCODE: i32 = 49;

pub fn set_pointer_locked(locked: bool) {
    POINTER_LOCKED.store(locked, Ordering::Relaxed);
}

pub fn pointer_locked() -> bool {
    POINTER_LOCKED.load(Ordering::Relaxed)
}

pub fn set_left_click_f20(_enabled: bool) {}

pub fn set_wheel_to_page(_enabled: bool) {}

pub fn set_rampboost(enabled: bool) {
    RAMPBOOST.store(enabled, Ordering::Relaxed);
}

fn space(browser: &Browser, types: &[KeyEventType]) {
    let Some(host) = browser.host() else { return };
    for type_ in types {
        let event = KeyEvent {
            type_: *type_,
            windows_key_code: VK_SPACE,
            native_key_code: SPACE_KEYCODE,
            character: VK_SPACE as u16,
            unmodified_character: VK_SPACE as u16,
            ..Default::default()
        };
        host.send_key_event(Some(&event));
    }
}

wrap_task! {
    struct SpaceUpTask {
        browser_id: i32,
    }

    impl Task {
        fn execute(&self) {
            if let Some(browser) = window::browser_by_id(self.browser_id) {
                space(&browser, &[KeyEventType::KEYUP]);
            }
        }
    }
}

pub fn ramp_wheel(browser: &Browser, up: bool) {
    if !RAMPBOOST.load(Ordering::Relaxed) || !pointer_locked() {
        return;
    }
    bridge::post_json(browser, &serde_json::json!({ "rampWheel": if up { 1 } else { -1 } }).to_string());
    space(browser, &[KeyEventType::RAWKEYDOWN, KeyEventType::CHAR]);
    let mut task = SpaceUpTask::new(browser.identifier());
    post_delayed_task(ThreadId::UI, Some(&mut task), SPACE_MS);
}

pub fn spawn_audio_window_thread() {}
