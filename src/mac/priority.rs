use super::sys;
use crate::utils::config;

fn nice_of(level: &str) -> i32 {
    match level {
        "Below Normal" => 5,
        "Low" | "Idle" => 19,
        _ => 0,
    }
}

fn renice(pid: i32, nice: i32) {
    unsafe {
        libc::setpriority(libc::PRIO_PROCESS, pid as libc::id_t, nice);
    }
}

pub fn high_qos_self() {}

pub fn prefer_cache_cores() {}

pub fn apply_to_self() {
    let nice = nice_of(&config("webviewPriority", "Normal".to_string()));
    if nice != 0 {
        renice(0, nice);
    }
}

pub fn set(level: impl AsRef<str>) {
    let nice = nice_of(level.as_ref());
    for pid in std::iter::once(std::process::id() as i32).chain(sys::child_pids()) {
        renice(pid, nice);
    }
}
