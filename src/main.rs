#![cfg_attr(feature = "packaged", windows_subsystem = "windows")]
use cef::{args::Args, *};
use std::{
    env,
    sync::{LazyLock, Mutex},
};

mod app;
mod bridge;
mod config;
mod constants;
mod handlers;
#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod mac;
mod renderer;
mod utils;
#[cfg(windows)]
mod window;
#[cfg(target_os = "linux")]
use linux as platform;
#[cfg(target_os = "macos")]
use mac as platform;
#[cfg(unix)]
use platform::window;
pub mod modules {
    pub mod accounts;
    pub mod bench;
    pub mod bisect;
    pub mod blocklist;
    #[cfg(windows)]
    pub mod cef_files;
    pub mod custom_css;
    pub mod dev;
    pub mod devtools;
    pub mod diagnostics;
    pub mod discord;
    #[cfg(windows)]
    pub mod dpapi;
    #[cfg(unix)]
    pub use crate::platform::dpapi;
    pub mod eventlog;
    pub mod files;
    pub mod flaglist;
    #[cfg(windows)]
    pub mod gpu;
    #[cfg(unix)]
    pub use crate::platform::gpu;
    pub mod hotkeys;
    pub mod icons;
    #[cfg(windows)]
    pub mod input;
    #[cfg(unix)]
    pub use crate::platform::input;
    pub mod lifecycle;
    #[cfg(windows)]
    pub mod load;
    #[cfg(unix)]
    pub use crate::platform::load;
    #[cfg(windows)]
    pub mod nvidia;
    #[cfg(unix)]
    pub use crate::platform::nvidia;
    #[cfg(windows)]
    pub mod obs;
    #[cfg(unix)]
    pub use crate::platform::obs;
    pub mod online;
    #[cfg(windows)]
    pub mod overlays;
    pub mod ping;
    #[cfg(windows)]
    pub mod power;
    pub mod recovery;
    #[cfg(unix)]
    pub use crate::platform::power;
    #[cfg(windows)]
    pub mod priority;
    #[cfg(unix)]
    pub use crate::platform::priority;
    pub mod protox;
    #[cfg(windows)]
    pub mod render_hook;
    #[cfg(unix)]
    pub use crate::platform::render_hook;
    #[cfg(windows)]
    pub mod replay;
    #[cfg(unix)]
    pub use crate::platform::replay;
    pub mod resource;
    pub mod site_icons;
    pub mod sites;
    pub mod skybox;
    pub mod sounds;
    #[cfg(windows)]
    pub mod specs;
    #[cfg(unix)]
    pub use crate::platform::specs;
    #[cfg(windows)]
    pub mod spotify;
    #[cfg(unix)]
    pub use crate::platform::spotify;
    pub mod swapper;
    #[cfg(windows)]
    pub mod swapper_watch;
    #[cfg(windows)]
    pub mod updater;
    #[cfg(unix)]
    pub use crate::platform::updater;
    pub mod userscripts;
    pub mod zip;
}

static LAUNCH_ARGS: LazyLock<Mutex<Vec<String>>> =
    LazyLock::new(|| Mutex::new(env::args().skip(1).filter(|arg| !modules::lifecycle::is_internal_arg(arg)).collect()));
static CONFIG: LazyLock<Mutex<config::Config>> = LazyLock::new(|| Mutex::new(config::Config::load()));
static JS_VERSION: LazyLock<Mutex<String>> = LazyLock::new(|| Mutex::new("0.0.0".to_string()));

fn main() {
    #[cfg(target_os = "macos")]
    let _framework = mac::application::load_framework();
    let _ = api_hash(sys::CEF_API_VERSION_LAST, 0);

    if modules::obs::handle_cli_flags() || modules::dev::handle_cli_flags() {
        return;
    }

    if let Some(process_type) = utils::process_type() {
        #[cfg(windows)]
        modules::lifecycle::set_child_crash_filter(&process_type);
        modules::priority::apply_to_self();
        modules::priority::high_qos_self();
        if utils::has_arg("--raise-timer-frequency") {
            utils::raise_timer_frequency();
        }
        match process_type.as_str() {
            "gpu-process" => modules::render_hook::load(),
            "utility" if utils::has_arg("--utility-sub-type=audio.mojom.AudioService") => modules::input::spawn_audio_window_thread(),
            _ => {}
        }
    }

    let args = Args::new();
    let mut cef_app = app::KuteApp::new();
    let code = execute_process(Some(args.as_main_args()), Some(&mut cef_app), std::ptr::null_mut());
    if code >= 0 {
        std::process::exit(code);
    }
    #[cfg(target_os = "macos")]
    mac::application::install();
    std::sync::LazyLock::force(&modules::eventlog::START);

    let bench = modules::bench::config();
    let new_install = bench.is_none() && modules::sites::new_install();
    if let Some(bench) = bench {
        modules::bench::prepare_environment(bench);
    } else {
        modules::lifecycle::wait_for_previous_instance();
        modules::lifecycle::register_instance();
        #[cfg(all(target_os = "macos", feature = "auto-update"))]
        mac::update_install::install_staged_at_start();
        modules::recovery::start();
    }
    if new_install {
        modules::sites::ask_for_game();
    }
    #[cfg(feature = "packaged")]
    {
        modules::lifecycle::set_panic_hook().ok();
        modules::updater::installer_cleanup().ok();
        #[cfg(windows)]
        if bench.is_none() {
            modules::cef_files::check();
        }
    }
    #[cfg(windows)]
    modules::lifecycle::set_crash_filter();

    if let Err(e) = app::init_fs() {
        eprintln!("failed to set all the files in place {}", e);
    }
    modules::userscripts::seed_shipped();
    modules::custom_css::migrate();
    if bench.is_none() {
        std::thread::spawn(|| {
            std::sync::LazyLock::force(&modules::swapper::SWAPS);
        });
        #[cfg(windows)]
        modules::swapper_watch::start();
    }

    if bench.is_none() {
        modules::nvidia::ensure_profile();
        modules::gpu::apply_hybrid_defaults();
        modules::power::boost();
    }
    app::create_frame_timing_mapping();
    app::load_flags();
    app::set_limiter_mode();
    if app::has_flag("--raise-timer-frequency") {
        utils::raise_timer_frequency();
    }
    app::prepare_profile();
    modules::priority::prefer_cache_cores();
    modules::priority::high_qos_self();

    let settings = app::settings();
    if initialize(Some(args.as_main_args()), Some(&settings), Some(&mut cef_app), std::ptr::null_mut()) != 1 {
        eprintln!("cef initialize failed");
        std::process::exit(1);
    }

    #[cfg(target_os = "macos")]
    mac::application::install_menu();
    run_message_loop();
    modules::online::set_on_site(false);
    debug_print!("main: message loop ended");
    shutdown();
    debug_print!("main: cef shut down");

    #[cfg(unix)]
    app::remove_frame_timing_mapping();

    if bench.is_none() {
        modules::power::restore();
        CONFIG.lock().unwrap().save();
        modules::recovery::clean_exit();
    }
    #[cfg(feature = "auto-update")]
    modules::updater::install_pending();
}
