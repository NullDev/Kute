use std::{ffi::CString, io, path::Path};

pub fn open(target: impl AsRef<std::ffi::OsStr>) {
    std::process::Command::new("open").arg(target).spawn().ok();
}

pub fn reveal(path: &Path) {
    let mut command = std::process::Command::new("open");
    if path.is_file() {
        command.arg("-R");
    }
    command.arg(path).spawn().ok();
}

pub fn trash(path: &Path) -> io::Result<()> {
    use objc2_foundation::{NSFileManager, NSString, NSURL};
    let url = NSURL::fileURLWithPath(&NSString::from_str(&path.to_string_lossy()));
    NSFileManager::defaultManager()
        .trashItemAtURL_resultingItemURL_error(&url, None)
        .map_err(|error| io::Error::other(error.localizedDescription().to_string()))
}

fn sysctl_bytes(name: &str) -> Option<Vec<u8>> {
    let name = CString::new(name).ok()?;
    let mut size = 0usize;
    unsafe {
        if libc::sysctlbyname(name.as_ptr(), std::ptr::null_mut(), &mut size, std::ptr::null_mut(), 0) != 0 || size == 0 {
            return None;
        }
        let mut buffer = vec![0u8; size];
        if libc::sysctlbyname(name.as_ptr(), buffer.as_mut_ptr().cast(), &mut size, std::ptr::null_mut(), 0) != 0 {
            return None;
        }
        buffer.truncate(size);
        Some(buffer)
    }
}

pub fn sysctl_string(name: &str) -> Option<String> {
    let bytes = sysctl_bytes(name)?;
    let text = String::from_utf8_lossy(&bytes).trim_end_matches('\0').trim().to_string();
    (!text.is_empty()).then_some(text)
}

pub fn sysctl_u64(name: &str) -> Option<u64> {
    let bytes = sysctl_bytes(name)?;
    match bytes.len() {
        4 => Some(u32::from_ne_bytes(bytes.try_into().ok()?) as u64),
        8 => Some(u64::from_ne_bytes(bytes.try_into().ok()?)),
        _ => None,
    }
}

pub fn child_pids() -> Vec<i32> {
    let mut pids = vec![0i32; 256];
    let bytes = (pids.len() * size_of::<i32>()) as libc::c_int;
    let count = unsafe { libc::proc_listchildpids(std::process::id() as libc::pid_t, pids.as_mut_ptr().cast(), bytes) };
    pids.truncate(count.max(0) as usize);
    pids.retain(|pid| *pid > 0);
    pids
}

#[allow(deprecated)]
fn mach_ticks_to_ms(ticks: u64) -> u64 {
    let mut timebase = libc::mach_timebase_info { numer: 0, denom: 0 };
    unsafe { libc::mach_timebase_info(&mut timebase) };
    if timebase.denom == 0 {
        return 0;
    }
    (ticks as u128 * timebase.numer as u128 / timebase.denom as u128 / 1_000_000) as u64
}

fn cpu_ticks(pid: i32) -> Option<u64> {
    let mut usage: libc::rusage_info_v2 = unsafe { std::mem::zeroed() };
    let result = unsafe { libc::proc_pid_rusage(pid, libc::RUSAGE_INFO_V2, (&raw mut usage).cast()) };
    (result == 0).then_some(usage.ri_user_time + usage.ri_system_time)
}

pub fn process_tree_cpu_ms() -> u64 {
    let ticks = std::iter::once(std::process::id() as i32).chain(child_pids()).filter_map(cpu_ticks).sum();
    mach_ticks_to_ms(ticks)
}

pub fn resident_mb(pid: i32) -> Option<u64> {
    let mut usage: libc::rusage_info_v2 = unsafe { std::mem::zeroed() };
    let result = unsafe { libc::proc_pid_rusage(pid, libc::RUSAGE_INFO_V2, (&raw mut usage).cast()) };
    (result == 0).then_some(usage.ri_resident_size / (1024 * 1024))
}

pub fn alive(pid: u32) -> bool {
    unsafe { libc::kill(pid as libc::pid_t, 0) == 0 }
}

pub fn battery() -> (bool, bool) {
    let Ok(output) = std::process::Command::new("pmset").args(["-g", "batt"]).output() else {
        return (false, false);
    };
    let text = String::from_utf8_lossy(&output.stdout);
    (text.contains("InternalBattery"), text.contains("'Battery Power'"))
}
