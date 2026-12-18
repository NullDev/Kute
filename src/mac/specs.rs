use super::sys;
use serde_json::{Value, json};
use std::ffi::c_void;

const MAX_DISPLAYS: usize = 16;

#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    fn CGGetActiveDisplayList(max_displays: u32, displays: *mut u32, count: *mut u32) -> i32;
    fn CGMainDisplayID() -> u32;
    fn CGDisplayCopyDisplayMode(display: u32) -> *mut c_void;
    fn CGDisplayModeGetRefreshRate(mode: *mut c_void) -> f64;
    fn CGDisplayModeGetPixelWidth(mode: *mut c_void) -> usize;
    fn CGDisplayModeGetPixelHeight(mode: *mut c_void) -> usize;
    fn CGDisplayModeRelease(mode: *mut c_void);
}

fn displays() -> Vec<Value> {
    let mut ids = [0u32; MAX_DISPLAYS];
    let mut count = 0u32;
    if unsafe { CGGetActiveDisplayList(MAX_DISPLAYS as u32, ids.as_mut_ptr(), &mut count) } != 0 {
        return Vec::new();
    }
    let main = unsafe { CGMainDisplayID() };
    ids.iter()
        .take(count as usize)
        .filter_map(|&id| unsafe {
            let mode = CGDisplayCopyDisplayMode(id);
            if mode.is_null() {
                return None;
            }
            let rate = CGDisplayModeGetRefreshRate(mode);
            let display = json!({
                "name": format!("display-{id}"),
                "width": CGDisplayModeGetPixelWidth(mode),
                "height": CGDisplayModeGetPixelHeight(mode),
                "hz": if rate > 0.0 { rate.round() as u32 } else { 60 },
                "primary": id == main,
                "hostsWindow": id == main,
                "adapter": Value::Null,
            });
            CGDisplayModeRelease(mode);
            Some(display)
        })
        .collect()
}

fn os_name() -> Option<String> {
    let version = sys::sysctl_string("kern.osproductversion")?;
    Some(match sys::sysctl_string("kern.osversion") {
        Some(build) => format!("macOS {version} ({build})"),
        None => format!("macOS {version}"),
    })
}

pub fn collect(_window: u64) -> Value {
    let (laptop, on_battery) = sys::battery();
    let (user_flags, disabled_defaults) = crate::modules::flaglist::user_flag_names();
    let chip = sys::sysctl_string("machdep.cpu.brand_string");
    json!({
        "platform": "macos",
        "osBuild": os_name(),
        "kernel": sys::sysctl_string("kern.osrelease"),
        "model": sys::sysctl_string("hw.model"),
        "userFlags": user_flags,
        "disabledDefaults": disabled_defaults,
        "displays": displays(),
        "gpus": [{
            "name": chip,
            "vramMb": Value::Null,
            "vendorId": Value::Null,
            "software": false,
            "luid": Value::Null,
            "driver": Value::Null,
        }],
        "renderAdapter": Value::Null,
        "hook": crate::app::hook_state(),
        "hybrid": Value::Null,
        "hybridSource": "unknown",
        "powerOverlay": Value::Null,
        "cpu": {
            "name": chip,
            "threads": std::thread::available_parallelism().map(|n| n.get()).unwrap_or(0),
        },
        "ramMb": sys::sysctl_u64("hw.memsize").map(|bytes| bytes / (1024 * 1024)),
        "laptop": laptop,
        "onBattery": on_battery,
    })
}
