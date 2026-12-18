use std::sync::{Mutex, OnceLock};

static LAST: Mutex<Option<(u64, u64)>> = Mutex::new(None);
static HOST: OnceLock<libc::mach_port_t> = OnceLock::new();

fn cpu_ticks() -> Option<(u64, u64)> {
    let mut info = libc::host_cpu_load_info { cpu_ticks: [0; 4] };
    let mut count = (size_of::<libc::host_cpu_load_info>() / size_of::<libc::integer_t>()) as libc::mach_msg_type_number_t;
    #[allow(deprecated)]
    let host = *HOST.get_or_init(|| unsafe { libc::mach_host_self() });
    let result = unsafe { libc::host_statistics(host, libc::HOST_CPU_LOAD_INFO, (&raw mut info).cast(), &mut count) };
    if result != libc::KERN_SUCCESS {
        return None;
    }
    let ticks = info.cpu_ticks.map(u64::from);
    let idle = ticks[libc::CPU_STATE_IDLE as usize];
    let total: u64 = ticks.iter().sum();
    Some((total - idle, total))
}

pub fn sample() -> serde_json::Value {
    let now = cpu_ticks();
    let previous = std::mem::replace(&mut *LAST.lock().unwrap(), now);
    let busy = match (previous, now) {
        (Some((busy_a, total_a)), Some((busy_b, total_b))) if total_b > total_a => {
            Some(((busy_b - busy_a) as f64 * 1000.0 / (total_b - total_a) as f64).round() / 10.0)
        }
        _ => return serde_json::Value::Null,
    };
    serde_json::json!({
        "cpuSpeed": null,
        "cpuBusy": busy,
        "cpuLimit": null,
        "thermalLimit": null,
        "temperature": null,
        "gpu": null,
        "nvidia": null,
    })
}
