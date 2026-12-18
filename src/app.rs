use crate::utils::config;
use crate::{handlers, modules, renderer, utils, window};
use cef::{rc::*, *};
use std::{
    env, fs, io, result,
    sync::{
        Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
};
#[cfg(windows)]
use windows::Win32::Foundation::*;
#[cfg(windows)]
use windows::Win32::System::Memory::*;
#[cfg(windows)]
use windows::core::*;

pub fn init_fs() -> result::Result<(), io::Error> {
    let client_dir = utils::settings_dir();
    let swap_dir = client_dir.join("swapper");
    let scripts_dir = client_dir.join("scripts").join("social");

    #[cfg(not(target_os = "macos"))]
    let resources_dir = utils::exe_dir().join("resources");

    fs::create_dir_all(&swap_dir)?;
    fs::create_dir_all(swap_dir.join("css"))?;
    fs::create_dir_all(&scripts_dir)?;
    #[cfg(not(target_os = "macos"))]
    fs::create_dir_all(&resources_dir)?;
    Ok(())
}

#[repr(C)]
pub(crate) struct SharedStats {
    pub(crate) frame_ns: u64,
    pub(crate) fps: u64,
    pub(crate) target_fps: u64,
    pub(crate) stats_request: u64,
    pub(crate) stats_ack: u64,
    pub(crate) present_p50_ns: u64,
    pub(crate) present_p99_ns: u64,
    pub(crate) present_max_ns: u64,
    pub(crate) arrive_p99_ns: u64,
    pub(crate) samples: u64,
    pub(crate) limiter_mode: u64,
    pub(crate) render_adapter: u64,
    pub(crate) hook_state: u64,
    pub(crate) window_size: u64,
}
const SHARED_STATS_SIZE: usize = std::mem::size_of::<SharedStats>();
pub const LIMITER_VIZ: u64 = 1;
pub const LIMITER_HR_TIMER: u64 = 2;

pub(crate) static SHARED_STATS_PTR: AtomicU64 = AtomicU64::new(0);

macro_rules! shared {
    ($field:ident) => {{
        let ptr = SHARED_STATS_PTR.load(Ordering::SeqCst);
        (ptr != 0).then(|| unsafe { AtomicU64::from_ptr((ptr as usize + std::mem::offset_of!(SharedStats, $field)) as *mut u64) })
    }};
}

fn initial_fps_limit() -> u64 {
    match modules::bench::config() {
        Some(bench) => bench.limit,
        None => {
            GAME_FPS_LIMIT.store(config("gameFpsLimit", 0), Ordering::Relaxed);
            MENU_FPS_LIMIT.store(config("menuFpsLimit", 0), Ordering::Relaxed);
            effective_fps_limit(
                GAME_FPS_LIMIT.load(Ordering::Relaxed),
                MENU_FPS_LIMIT.load(Ordering::Relaxed),
                IN_MENU.load(Ordering::Relaxed),
            )
        }
    }
}

#[cfg(unix)]
pub fn create_frame_timing_mapping() {
    let Ok(name) = std::ffi::CString::new(format!("/{}", modules::bench::timing_mapping_name())) else {
        return;
    };
    unsafe {
        let fd = libc::shm_open(name.as_ptr(), libc::O_CREAT | libc::O_RDWR, 0o600);
        if fd < 0 {
            return;
        }
        let sized = libc::ftruncate(fd, SHARED_STATS_SIZE as libc::off_t) == 0 || {
            let mut info: libc::stat = std::mem::zeroed();
            libc::fstat(fd, &mut info) == 0 && info.st_size >= SHARED_STATS_SIZE as libc::off_t
        };
        if sized {
            let view = libc::mmap(
                std::ptr::null_mut(),
                SHARED_STATS_SIZE,
                libc::PROT_READ | libc::PROT_WRITE,
                libc::MAP_SHARED,
                fd,
                0,
            );
            if view != libc::MAP_FAILED {
                std::ptr::write_bytes(view as *mut u8, 0, SHARED_STATS_SIZE);
                SHARED_STATS_PTR.store(view as u64, Ordering::SeqCst);
                set_target_fps(initial_fps_limit());
            }
        }
        libc::close(fd);
    }
}

#[cfg(unix)]
pub fn remove_frame_timing_mapping() {
    if let Ok(name) = std::ffi::CString::new(format!("/{}", modules::bench::timing_mapping_name())) {
        unsafe { libc::shm_unlink(name.as_ptr()) };
    }
}

#[cfg(windows)]
pub fn create_frame_timing_mapping() {
    let fps_limit = initial_fps_limit();
    let name = HSTRING::from(modules::bench::timing_mapping_name());
    unsafe {
        if let Ok(mapping) = CreateFileMappingW(INVALID_HANDLE_VALUE, None, PAGE_READWRITE, 0, SHARED_STATS_SIZE as u32, &name) {
            let view = MapViewOfFile(mapping, FILE_MAP_ALL_ACCESS, 0, 0, SHARED_STATS_SIZE);
            if !view.Value.is_null() {
                std::ptr::write_bytes(view.Value as *mut u8, 0, SHARED_STATS_SIZE);
                SHARED_STATS_PTR.store(view.Value as u64, Ordering::SeqCst);
                set_target_fps(fps_limit);
            }
        }
    }
}

pub fn set_target_fps(fps_limit: u64) {
    if let Some(target) = shared!(target_fps) {
        target.store(fps_limit, Ordering::Relaxed);
    }
}

static GAME_FPS_LIMIT: AtomicU64 = AtomicU64::new(0);
static MENU_FPS_LIMIT: AtomicU64 = AtomicU64::new(0);
static IN_MENU: AtomicBool = AtomicBool::new(true);
static PAGE_LEAVING: AtomicBool = AtomicBool::new(false);

pub fn effective_fps_limit(game: u64, menu: u64, in_menu: bool) -> u64 {
    match (in_menu, game, menu) {
        (false, _, _) | (true, _, 0) => game,
        (true, 0, menu) => menu,
        (true, game, menu) => game.min(menu),
    }
}

fn apply_fps_limit() {
    if modules::bench::active() {
        return;
    }
    if PAGE_LEAVING.load(Ordering::Relaxed) {
        set_target_fps(0);
        return;
    }
    set_target_fps(effective_fps_limit(
        GAME_FPS_LIMIT.load(Ordering::Relaxed),
        MENU_FPS_LIMIT.load(Ordering::Relaxed),
        IN_MENU.load(Ordering::Relaxed),
    ));
}

pub fn set_game_fps_limit(fps_limit: u64) {
    GAME_FPS_LIMIT.store(fps_limit, Ordering::Relaxed);
    apply_fps_limit();
}

pub fn set_menu_fps_limit(fps_limit: u64) {
    MENU_FPS_LIMIT.store(fps_limit, Ordering::Relaxed);
    apply_fps_limit();
}

pub fn set_page_leaving(leaving: bool) {
    if PAGE_LEAVING.swap(leaving, Ordering::Relaxed) != leaving {
        apply_fps_limit();
    }
}

pub fn set_in_menu(in_menu: bool) {
    if IN_MENU.swap(in_menu, Ordering::Relaxed) != in_menu {
        apply_fps_limit();
    }
}

#[cfg(windows)]
pub fn set_window_size(width: u32, height: u32) {
    if let Some(size) = shared!(window_size) {
        size.store(((width as u64) << 32) | height as u64, Ordering::Relaxed);
    }
}

pub fn set_limiter_mode() {
    let mut mode = 0;
    if feature_enabled("KuteFrameLimiter") {
        mode |= LIMITER_VIZ;
    }
    if env::var("KUTE_HR_TIMER").is_ok_and(|value| value == "0") {
    } else {
        mode |= LIMITER_HR_TIMER;
    }
    if let Some(field) = shared!(limiter_mode) {
        field.store(mode, Ordering::Relaxed);
    }
}

static STATS_REQUEST_LOCK: Mutex<()> = Mutex::new(());

pub fn take_present_intervals() -> Option<(u64, u64, u64, u64, u64)> {
    let _one_at_a_time = STATS_REQUEST_LOCK.lock().unwrap();
    let (request_field, ack) = (shared!(stats_request)?, shared!(stats_ack)?);
    let request = request_field.load(Ordering::Relaxed).wrapping_add(1);
    request_field.store(request, Ordering::Release);
    let started = std::time::Instant::now();
    while ack.load(Ordering::Acquire) != request {
        if started.elapsed() > std::time::Duration::from_millis(150) {
            return None;
        }
        std::thread::sleep(std::time::Duration::from_millis(1));
    }
    Some((
        shared!(present_p50_ns)?.load(Ordering::Relaxed),
        shared!(present_p99_ns)?.load(Ordering::Relaxed),
        shared!(present_max_ns)?.load(Ordering::Relaxed),
        shared!(arrive_p99_ns)?.load(Ordering::Relaxed),
        shared!(samples)?.load(Ordering::Relaxed),
    ))
}

#[cfg(windows)]
pub fn render_adapter() -> u64 {
    shared!(render_adapter).map(|field| field.load(Ordering::Relaxed)).unwrap_or(0)
}

pub fn hook_state() -> serde_json::Value {
    #[cfg(windows)]
    let loaded = modules::bench::hook_override().unwrap_or_else(|| *HOOK_AT_START.get().unwrap_or(&true));
    #[cfg(unix)]
    let loaded = true;
    if !loaded {
        return serde_json::json!({ "state": "off" });
    }
    let raw = shared!(hook_state).map(|field| field.load(Ordering::Acquire)).unwrap_or(0);
    let state = match raw & 0xF {
        1 => "ready",
        2 => "failed",
        _ => "waiting",
    };
    serde_json::json!({
        "state": state,
        "mismatch": raw & 16 != 0,
        "installUs": (raw >> 8) & 0xFF_FFFF,
        "modifiedChains": (raw >> 32) & 0xFFFF,
        "stockChains": raw >> 48,
    })
}

pub fn render_stats() -> Option<(u64, u64)> {
    Some((shared!(fps)?.load(Ordering::Relaxed), shared!(frame_ns)?.load(Ordering::Relaxed)))
}

static FLAGS: Mutex<Vec<String>> = Mutex::new(Vec::new());
static PACING_BLOCKED: AtomicBool = AtomicBool::new(false);

fn angle_backend_switch(option: &str) -> Option<&'static str> {
    match option {
        "D3D11" => Some("d3d11"),
        "D3D11on12" => Some("d3d11on12"),
        "OpenGL" => Some("gl"),
        "Vulkan" => Some("vulkan"),
        _ => None,
    }
}

fn color_profile_switch(option: &str) -> Option<&'static str> {
    match option {
        "sRGB" => Some("srgb"),
        "Display P3 D65" => Some("display-p3-d65"),
        "Extended sRGB" => Some("extended-srgb"),
        "scRGB linear" => Some("scrgb-linear"),
        "HDR10" => Some("hdr10"),
        _ => None,
    }
}

pub static HOOK_AT_START: std::sync::OnceLock<bool> = std::sync::OnceLock::new();

pub fn load_flags() {
    HOOK_AT_START.get_or_init(|| config("hardFlip", true));
    let mut flags = modules::flaglist::load();
    if config("wideInlineCaches", true) {
        flags.insert(0, format!("--js-flags={}", crate::constants::WIDE_INLINE_CACHES));
    }
    if config("keyedLoadStubCache", true) {
        flags.insert(0, format!("--js-flags={}", crate::constants::KEYED_LOAD_STUB_CACHE));
    }
    if let Some(bench) = modules::bench::config() {
        flags.extend(modules::bench::flags(bench));
    } else if config("uncapFps", true) {
        flags.push("--disable-frame-rate-limit".to_string());
    }
    if let Some(backend) = angle_backend_switch(&config("angleBackend", "Default".to_string())) {
        flags.push(format!("--use-angle={backend}"));
    }
    if let Some(profile) = color_profile_switch(&config("colorProfile", "Default".to_string())) {
        flags.push(format!("--force-color-profile={profile}"));
    }
    if config("disableOnlineFeatures", false) {
        flags.push("--host-resolver-rules=MAP kute.lol ~NOTFOUND, MAP *.kute.lol ~NOTFOUND".to_string());
    }
    #[cfg(unix)]
    flags.push("--enable-features=KutePresentStats".to_string());
    #[cfg(unix)]
    flags.push("--enable-features=KuteNoExclusiveAccessBubble".to_string());
    #[cfg(target_os = "macos")]
    flags.push("--disable-features=AsyncDns".to_string());
    if modules::bench::config().is_none() {
        for patch in PATCHES {
            flags.push(patch.flag(config(patch.setting, patch.default)));
        }
    }
    *FLAGS.lock().unwrap() = flags;
}

#[cfg(target_os = "linux")]
fn use_x11() -> bool {
    config("displayServer", "X11".to_string()) == "X11" && std::env::var_os("DISPLAY").is_some_and(|display| !display.is_empty())
}

pub struct Patch {
    pub setting: &'static str,
    pub feature: &'static str,
    pub key: &'static str,
    pub default: bool,
}

impl Patch {
    pub fn flag(&self, enabled: bool) -> String {
        format!("--{}-features={}", if enabled { "enable" } else { "disable" }, self.feature)
    }
}

pub const PATCHES: [Patch; 13] = [
    Patch {
        setting: "patchFrameLimiter",
        feature: "KuteFrameLimiter",
        key: "limiter",
        default: true,
    },
    Patch {
        setting: "patchInputPriority",
        feature: "KuteInputNormalPriority",
        key: "inprio",
        default: true,
    },
    Patch {
        setting: "patchFramePacing",
        feature: "KuteFramePacing",
        key: "pacing",
        default: true,
    },
    Patch {
        setting: "patchRawInputMovement",
        feature: "KuteRawInputMovementOnly",
        key: "rawinput",
        default: true,
    },
    Patch {
        setting: "audioFix",
        feature: "KuteAudioPannerPerQuantum",
        key: "panner",
        default: false,
    },
    Patch {
        setting: "patchAudioParamCoalesce",
        feature: "KuteAudioParamCoalesce",
        key: "coalesce",
        default: true,
    },
    Patch {
        setting: "patchCanvasBufferCache",
        feature: "KuteCanvasBufferCache",
        key: "canvas",
        default: true,
    },
    Patch {
        setting: "patchHighQoS",
        feature: "KuteHighQoSForeground",
        key: "qos",
        default: true,
    },
    Patch {
        setting: "patchCacheGameScripts",
        feature: "KuteCacheGameScripts",
        key: "scripts",
        default: true,
    },
    Patch {
        setting: "patchParkBeginFrames",
        feature: "KuteParkBeginFrames",
        key: "park",
        default: true,
    },
    Patch {
        setting: "patchSkipCanvasStats",
        feature: "KuteSkipCanvasPerfSampling",
        key: "canvasstats",
        default: true,
    },
    Patch {
        setting: "patchNoEscCooldown",
        feature: "KuteNoPointerLockEscCooldown",
        key: "esc",
        default: true,
    },
    Patch {
        setting: "patchKeyUpAfterEsc",
        feature: "KuteKeyUpAfterHandledKey",
        key: "keyup",
        default: true,
    },
];

pub fn flags() -> Vec<String> {
    FLAGS.lock().unwrap().clone()
}

pub fn has_flag(wanted: &str) -> bool {
    FLAGS.lock().unwrap().iter().any(|flag| flag == wanted)
}

pub fn feature_enabled(name: &str) -> bool {
    let listed = |switch: &str| {
        FLAGS
            .lock()
            .unwrap()
            .iter()
            .filter_map(|flag| flag.strip_prefix(switch))
            .any(|list| list.split(',').any(|feature| feature.split(':').next() == Some(name)))
    };
    listed("--enable-features=") && !listed("--disable-features=")
}

pub fn frame_limiter() -> &'static str {
    if PACING_BLOCKED.load(Ordering::Relaxed) {
        "page"
    } else if feature_enabled("KuteFrameLimiter") {
        "viz"
    } else {
        "hook"
    }
}

pub fn prepare_profile() {
    let profile_dir = cache_dir().join("Default");
    for sessions in ["Sessions", "Sessions_Encrypted"] {
        let Ok(entries) = fs::read_dir(profile_dir.join(sessions)) else { continue };
        for entry in entries.flatten() {
            fs::remove_file(entry.path()).ok();
        }
    }

    let path = profile_dir.join("Preferences");
    let mut prefs = fs::read_to_string(&path)
        .ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
        .unwrap_or_else(|| serde_json::json!({}));
    let before = prefs.to_string();

    let wanted = [
        ("profile.exit_type", serde_json::Value::String("Normal".to_string())),
        ("credentials_enable_service", serde_json::Value::Bool(false)),
        ("credentials_enable_autosignin", serde_json::Value::Bool(false)),
        ("autofill.profile_enabled", serde_json::Value::Bool(false)),
        ("autofill.credit_card_enabled", serde_json::Value::Bool(false)),
        ("translate.enabled", serde_json::Value::Bool(false)),
        ("browser.enable_spellchecking", serde_json::Value::Bool(false)),
    ];
    for (key, value) in wanted {
        let mut node = &mut prefs;
        for part in key.split('.') {
            if !node.is_object() {
                *node = serde_json::json!({});
            }
            node = node.as_object_mut().unwrap().entry(part).or_insert(serde_json::Value::Null);
        }
        *node = value;
    }

    let after = prefs.to_string();
    if after != before {
        fs::create_dir_all(&profile_dir).ok();
        utils::atomic_write(&path, &after).ok();
    }
}

fn cache_dir() -> std::path::PathBuf {
    if modules::bench::active() {
        modules::bench::profile_dir()
    } else {
        utils::settings_dir().join("cef")
    }
}

pub fn settings() -> Settings {
    let cache_dir = cache_dir();
    let log_file = utils::settings_dir().join("cef_debug.log");
    Settings {
        no_sandbox: 1,
        user_agent_product: CefString::from(format!("Chrome/{0}.0.0.0 Electron/{0}.0.0", sys::CHROME_VERSION_MAJOR).as_str()),
        locale: CefString::from("en-US"),
        accept_language_list: CefString::from("en-US,en"),
        root_cache_path: CefString::from(cache_dir.to_string_lossy().as_ref()),
        cache_path: CefString::from(cache_dir.to_string_lossy().as_ref()),
        persist_session_cookies: 1,
        background_color: 0xFF000000,
        log_file: CefString::from(log_file.to_string_lossy().as_ref()),
        log_severity: if cfg!(feature = "verbose-logs") {
            LogSeverity::WARNING
        } else {
            LogSeverity::DISABLE
        },
        remote_debugging_port: env::var("KUTE_DEBUG_PORT").ok().and_then(|v| v.parse().ok()).unwrap_or(0),
        ..Default::default()
    }
}

pub fn request_context() -> Option<RequestContext> {
    let cache_dir = cache_dir();
    let settings = RequestContextSettings {
        cache_path: CefString::from(cache_dir.to_string_lossy().as_ref()),
        persist_session_cookies: 1,
        accept_language_list: CefString::from("en-US,en"),
        ..Default::default()
    };
    let mut handler = handlers::KuteRequestContextHandler::new();
    request_context_create_context(Some(&settings), Some(&mut handler))
}

pub fn browser_settings() -> BrowserSettings {
    BrowserSettings {
        background_color: 0xFF000000,
        chrome_status_bubble: State::DISABLED,
        chrome_zoom_bubble: State::DISABLED,
        ..Default::default()
    }
}

fn merge_list_switch(cmd: &mut CommandLine, key: &str, value: &str) {
    let name = CefString::from(key);
    let existing = if cmd.has_switch(Some(&name)) != 0 {
        utils::cef_to_string(&cmd.switch_value(Some(&name)))
    } else {
        String::new()
    };
    let mut parts: Vec<&str> = existing.split(',').filter(|s| !s.is_empty()).collect();
    for v in value.split(',').filter(|s| !s.is_empty()) {
        if !parts.contains(&v) {
            parts.push(v);
        }
    }
    let joined = parts.join(",");
    cmd.append_switch_with_value(Some(&name), Some(&CefString::from(joined.as_str())));
}

fn merge_js_flags(cmd: &mut CommandLine, key: &str, value: &str) {
    let name = CefString::from(key);
    let existing = if cmd.has_switch(Some(&name)) != 0 {
        utils::cef_to_string(&cmd.switch_value(Some(&name)))
    } else {
        String::new()
    };
    let joined = if existing.is_empty() {
        value.to_string()
    } else {
        format!("{existing},{value}")
    };
    cmd.append_switch_with_value(Some(&name), Some(&CefString::from(joined.as_str())));
}

wrap_browser_process_handler! {
    struct KuteBrowserProcessHandler;

    impl BrowserProcessHandler {
        fn on_context_initialized(&self) {
            if modules::bench::active() {
                window::create_main_window();
                return;
            }

            modules::sites::seed_presets();
            modules::sites::remember_start();
            if config("discordRPC", true) {
                modules::discord::start();
            }
            if config("matchmaker", true) {
                modules::ping::refresh_region_pings();
            }

            window::create_main_window();

            #[cfg(feature = "auto-update")]
            if config("checkUpdates", true) {
                std::thread::spawn(modules::updater::run);
            }
        }
    }
}

wrap_app! {
    pub struct KuteApp;

    impl App {
        fn browser_process_handler(&self) -> Option<BrowserProcessHandler> {
            Some(KuteBrowserProcessHandler::new())
        }

        fn render_process_handler(&self) -> Option<RenderProcessHandler> {
            Some(renderer::KuteRenderProcessHandler::new())
        }

        fn on_before_command_line_processing(&self, process_type: Option<&CefString>, command_line: Option<&mut CommandLine>) {
            if !process_type.map(|t| t.to_string().is_empty()).unwrap_or(true) {
                return;
            }
            let Some(cmd) = command_line else { return };

            for flag in FLAGS.lock().unwrap().iter() {
                let flag = flag.trim_start_matches("--");
                match flag.split_once('=') {
                    Some((k, v)) if k == "disable-features" || k == "enable-features" => merge_list_switch(cmd, k, v),
                    Some((k, v)) if k == "js-flags" => merge_js_flags(cmd, k, v),
                    Some((k, v)) => cmd.append_switch_with_value(Some(&CefString::from(k)), Some(&CefString::from(v))),
                    None => cmd.append_switch(Some(&CefString::from(flag))),
                }
            }
            cmd.append_switch(Some(&CefString::from("disable-pinch")));
            cmd.append_switch(Some(&CefString::from("no-startup-window")));
            cmd.append_switch(Some(&CefString::from("hide-crash-restore-bubble")));
            merge_list_switch(cmd, "disable-features", "UseActionsForBrowserCommands");
            merge_list_switch(cmd, "disable-features", "OverscrollHistoryNavigation");
            #[cfg(unix)]
            cmd.append_switch(Some(&CefString::from("no-first-run")));
            #[cfg(target_os = "macos")]
            cmd.append_switch(Some(&CefString::from("use-mock-keychain")));
            #[cfg(target_os = "linux")]
            if cmd.has_switch(Some(&CefString::from("ozone-platform"))) == 0 && use_x11() {
                cmd.append_switch_with_value(Some(&CefString::from("ozone-platform")), Some(&CefString::from("x11")));
            }
            #[cfg(target_os = "linux")]
            if utils::cef_to_string(&cmd.switch_value(Some(&CefString::from("ozone-platform")))) != "x11" {
                merge_list_switch(cmd, "disable-features", "KuteFramePacing");
                PACING_BLOCKED.store(true, Ordering::Relaxed);
            }
        }
    }
}
