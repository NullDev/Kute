use cef::*;
use std::sync::atomic::{AtomicI32, AtomicU32, Ordering};

static NEXT_ID: AtomicI32 = AtomicI32::new(1);

fn call(browser: &Browser, method: &str, params: Option<DictionaryValue>) -> i32 {
    let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
    let Some(host) = browser.host() else { return id };
    let mut params = params;
    host.execute_dev_tools_method(id, Some(&CefString::from(method)), params.as_mut());
    id
}

static LAST_THROTTLE_BITS: AtomicU32 = AtomicU32::new(1.0f32.to_bits());

pub fn set_cpu_throttling(browser: &Browser, value: f32) {
    if LAST_THROTTLE_BITS.swap(value.to_bits(), Ordering::Relaxed) == value.to_bits() {
        return;
    }
    let Some(params) = dictionary_value_create() else { return };
    params.set_double(Some(&CefString::from("rate")), value as f64);
    call(browser, "Emulation.setCPUThrottlingRate", Some(params));
}

pub fn clear_cache(browser: &Browser) {
    set_cpu_throttling(browser, 1.0);

    call(browser, "Network.clearBrowserCache", None);
    if let Some(params) = dictionary_value_create() {
        params.set_string(Some(&CefString::from("origin")), Some(&CefString::from("https://krunker.io")));
        params.set_string(Some(&CefString::from("storageTypes")), Some(&CefString::from("all")));
        call(browser, "Storage.clearDataForOrigin", Some(params));
    }
    browser.reload();
}

pub fn click(browser: &Browser, x: i32, y: i32) {
    for event in ["mousePressed", "mouseReleased"] {
        let Some(params) = dictionary_value_create() else { return };
        params.set_string(Some(&CefString::from("type")), Some(&CefString::from(event)));
        params.set_int(Some(&CefString::from("x")), x);
        params.set_int(Some(&CefString::from("y")), y);
        params.set_string(Some(&CefString::from("button")), Some(&CefString::from("left")));
        params.set_int(Some(&CefString::from("clickCount")), 1);
        call(browser, "Input.dispatchMouseEvent", Some(params));
    }
}

#[cfg(target_os = "linux")]
pub fn bring_to_front(browser: &Browser) {
    call(browser, "Page.bringToFront", None);
}

#[cfg(target_os = "linux")]
pub fn mouse_event(browser: &Browser, kind: &str, x: i32, y: i32, held: bool) {
    let Some(params) = dictionary_value_create() else { return };
    params.set_string(Some(&CefString::from("type")), Some(&CefString::from(kind)));
    params.set_int(Some(&CefString::from("x")), x);
    params.set_int(Some(&CefString::from("y")), y);
    let pressing = kind != "mouseMoved";
    params.set_string(
        Some(&CefString::from("button")),
        Some(&CefString::from(if pressing || held { "left" } else { "none" })),
    );
    params.set_int(Some(&CefString::from("buttons")), i32::from(held));
    if pressing {
        params.set_int(Some(&CefString::from("clickCount")), 1);
    }
    call(browser, "Input.dispatchMouseEvent", Some(params));
}

pub fn evaluate(browser: &Browser, expression: &str) {
    let Some(params) = dictionary_value_create() else { return };
    params.set_string(Some(&CefString::from("expression")), Some(&CefString::from(expression)));
    call(browser, "Runtime.evaluate", Some(params));
}

pub fn enable_network(browser: &Browser) {
    let Some(params) = dictionary_value_create() else { return };
    params.set_int(Some(&CefString::from("maxPostDataSize")), 64 * 1024);
    call(browser, "Network.enable", Some(params));
}

pub fn get_response_body(browser: &Browser, request_id: &str) -> i32 {
    let Some(params) = dictionary_value_create() else { return 0 };
    params.set_string(Some(&CefString::from("requestId")), Some(&CefString::from(request_id)));
    call(browser, "Network.getResponseBody", Some(params))
}

pub fn add_document_script(browser: &Browser, source: &str) {
    let Some(params) = dictionary_value_create() else { return };
    params.set_string(Some(&CefString::from("source")), Some(&CefString::from(source)));
    params.set_bool(Some(&CefString::from("runImmediately")), 1);
    call(browser, "Page.addScriptToEvaluateOnNewDocument", Some(params));
}

pub fn frame_tree(browser: &Browser) -> i32 {
    call(browser, "Page.getFrameTree", None)
}

pub fn create_isolated_world(browser: &Browser, frame_id: &str, name: &str) -> i32 {
    let Some(params) = dictionary_value_create() else { return 0 };
    params.set_string(Some(&CefString::from("frameId")), Some(&CefString::from(frame_id)));
    params.set_string(Some(&CefString::from("worldName")), Some(&CefString::from(name)));
    call(browser, "Page.createIsolatedWorld", Some(params))
}

pub fn add_binding(browser: &Browser, name: &str, context: i32) {
    let Some(params) = dictionary_value_create() else { return };
    params.set_string(Some(&CefString::from("name")), Some(&CefString::from(name)));
    params.set_int(Some(&CefString::from("executionContextId")), context);
    call(browser, "Runtime.addBinding", Some(params));
}

pub fn evaluate_in(browser: &Browser, expression: &str, context: i32) {
    let Some(params) = dictionary_value_create() else { return };
    params.set_string(Some(&CefString::from("expression")), Some(&CefString::from(expression)));
    params.set_int(Some(&CefString::from("contextId")), context);
    params.set_bool(Some(&CefString::from("silent")), 1);
    call(browser, "Runtime.evaluate", Some(params));
}
