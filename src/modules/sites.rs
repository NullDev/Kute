use crate::{app, bridge, constants, debug_print, handlers, modules, renderer, utils, window};
use base64::Engine;
use cef::{rc::*, *};
use serde_json::{Map, Value, json};
use std::{
    cell::RefCell,
    collections::{HashMap, HashSet},
    sync::{
        LazyLock, Mutex, OnceLock,
        atomic::{AtomicU8, Ordering},
    },
};

pub const SITE_ARG: &str = "--site=";
pub const OPEN_ARG: &str = "--kute-open=";
const PICKER_URL: &str = "https://kute.invalid/";
const PICKER_SETTING: &str = "gamePicker";
const PICKER_PAGE: &str = include_str!("../gamePicker.html");
const ERROR_PAGE: &str = "chrome-error://";
const MAX_URL: usize = 2048;
const MAX_NAME: usize = 48;
const MAX_SITES: usize = 100;
const MAX_BUTTONS: usize = 200;
const WORLD: &str = "kute";
const BINDING: &str = "kutePost";
const RECEIVE: &str = "kuteReceive";
const SCRIPT_MARKER: &str = "\n//#kute-site:";
const INJECT_ATTEMPTS: u8 = 3;
const RETRY_MS: i64 = 150;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Mode {
    Krunker,
    Site,
    Other,
}

pub fn host_of(url: &str) -> Option<&str> {
    let (scheme, rest) = url.split_once("://")?;
    if scheme != "https" && scheme != "http" {
        return None;
    }
    let authority = &rest[..rest.find(['/', '?', '#']).unwrap_or(rest.len())];
    if authority.contains('@') {
        return None;
    }
    let host = match authority.strip_prefix('[') {
        Some(_) => &authority[..=authority.find(']')?],
        None => authority.split(':').next().unwrap_or(""),
    };
    (!host.is_empty()).then_some(host)
}

pub fn valid_url(url: &str) -> bool {
    url.len() <= MAX_URL && host_of(url).is_some() && !url.chars().any(|c| c.is_whitespace() || c.is_control() || c == '"')
}

pub fn mode_of(url: &str) -> Mode {
    if url.starts_with("https://") && utils::krunker_path(url).is_some() {
        Mode::Krunker
    } else if host_of(url).is_some() {
        Mode::Site
    } else {
        Mode::Other
    }
}

pub fn is_error_page(url: &str) -> bool {
    url.starts_with(ERROR_PAGE)
}

static MAIN_MODE: AtomicU8 = AtomicU8::new(Mode::Krunker as u8);
static MAIN_URL: Mutex<String> = Mutex::new(String::new());

pub fn main_mode() -> Mode {
    match MAIN_MODE.load(Ordering::Relaxed) {
        mode if mode == Mode::Site as u8 => Mode::Site,
        _ => Mode::Krunker,
    }
}

fn leave_krunker(browser: &Browser) {
    modules::input::set_pointer_locked(false);
    modules::input::set_rampboost(false);
    modules::input::set_left_click_f20(true);
    modules::input::set_wheel_to_page(false);
    app::set_in_menu(false);
    modules::devtools::set_cpu_throttling(browser, 1.0);
    if let Some(host) = browser.host() {
        host.set_audio_muted(0);
    }
}

type Presence = Option<(String, String)>;

static SHOWN: Mutex<Option<Presence>> = Mutex::new(None);

fn presence_of(url: &str) -> Presence {
    let host = host_of(url)?;
    let site = saved_sites().into_iter().find(|site| host_of(&site.url) == Some(host))?;
    Some((site.name, modules::protox::activity(url).unwrap_or(host).to_string()))
}

fn show_presence(url: &str) {
    let wanted = presence_of(url);
    let mut shown = SHOWN.lock().unwrap();
    if shown.as_ref() == Some(&wanted) {
        return;
    }
    match &wanted {
        Some((name, state)) => modules::discord::show_site(name.clone(), state.clone()),
        None => modules::discord::clear(),
    }
    *shown = Some(wanted);
}

fn entered(browser: &Browser, url: &str) {
    let mode = mode_of(url);
    if mode == Mode::Other {
        return;
    }
    *MAIN_URL.lock().unwrap() = url.to_string();
    let before = main_mode();
    MAIN_MODE.store(mode as u8, Ordering::Relaxed);
    modules::online::set_on_site(mode == Mode::Site && !is_picker(url));
    match (before, mode) {
        (Mode::Krunker, Mode::Site) => {
            leave_krunker(browser);
            *SHOWN.lock().unwrap() = None;
            show_presence(url);
        }
        (Mode::Site, Mode::Site) => show_presence(url),
        (Mode::Site, Mode::Krunker) => {
            modules::discord::clear();
            *SHOWN.lock().unwrap() = None;
            forget();
        }
        _ => {}
    }
}

pub fn main_navigated(browser: &Browser, url: &str) {
    entered(browser, url);
}

pub fn document_loaded(browser: &Browser) {
    if main_mode() == Mode::Site {
        modules::protox::page_loaded(browser);
    }
}

pub fn document_started(browser: &Browser, url: &str) {
    entered(browser, url);
    if is_picker(url) && !picker_pending() {
        open(&start_url());
        return;
    }
    if mode_of(url) == Mode::Site {
        inject(browser, 1);
    }
}

pub fn load_failed(browser: &Browser, url: &str) {
    document_started(browser, url);
}

fn on_site(browser: &Browser) -> bool {
    main_mode() == Mode::Site && browser.main_frame().is_some_and(|frame| mode_of(&utils::cef_to_string(&frame.url())) == Mode::Site)
}

#[derive(Default)]
struct Injection {
    tree_call: i32,
    world_call: i32,
    context: Option<i32>,
    attempt: u8,
}

thread_local! {
    static INJECTION: RefCell<Injection> = RefCell::default();
    static OBSERVER: RefCell<Option<Registration>> = const { RefCell::new(None) };
}

wrap_dev_tools_message_observer! {
    struct SiteObserver;

    impl DevToolsMessageObserver {
        fn on_dev_tools_method_result(
            &self,
            browser: Option<&mut Browser>,
            message_id: ::std::os::raw::c_int,
            success: ::std::os::raw::c_int,
            result: Option<&[u8]>,
        ) {
            if let Some(browser) = browser {
                method_result(browser, message_id, success != 0, result.unwrap_or_default());
            }
        }

        fn on_dev_tools_event(&self, browser: Option<&mut Browser>, method: Option<&CefString>, params: Option<&[u8]>) {
            let (Some(browser), Some(method), Some(params)) = (browser, method, params) else { return };
            if method.to_string() == "Runtime.bindingCalled" {
                binding_called(browser, params);
            }
        }
    }
}

wrap_task! {
    struct RetryTask {
        browser_id: i32,
        attempt: u8,
    }

    impl Task {
        fn execute(&self) {
            if main_mode() == Mode::Site
                && let Some(browser) = window::browser_by_id(self.browser_id)
            {
                inject(&browser, self.attempt);
            }
        }
    }
}

fn observe(browser: &Browser) {
    OBSERVER.with_borrow_mut(|observer| {
        if observer.is_none()
            && let Some(host) = browser.host()
        {
            *observer = host.add_dev_tools_message_observer(Some(&mut SiteObserver::new()));
        }
    });
}

fn forget() {
    OBSERVER.set(None);
    INJECTION.set(Injection::default());
}

pub fn game_section(bundle: &str) -> &str {
    bundle.rfind(SCRIPT_MARKER).map_or(bundle, |end| &bundle[..end])
}

fn site_section(bundle: &str) -> Option<String> {
    let start = bundle.rfind(SCRIPT_MARKER)? + SCRIPT_MARKER.len();
    let encoded = bundle[start..].lines().next()?.trim();
    let bytes = base64::engine::general_purpose::STANDARD.decode(encoded).ok()?;
    String::from_utf8(bytes).ok().filter(|script| !script.is_empty())
}

fn script() -> Option<String> {
    site_section(&renderer::bundle_source()).or_else(|| site_section(renderer::embedded_bundle()))
}

fn inject(browser: &Browser, attempt: u8) {
    observe(browser);
    INJECTION.set(Injection {
        tree_call: modules::devtools::frame_tree(browser),
        attempt,
        ..Default::default()
    });
}

fn method_result(browser: &Browser, id: i32, success: bool, result: &[u8]) {
    let (is_tree, is_world, attempt) = INJECTION.with_borrow(|injection| (id == injection.tree_call, id == injection.world_call, injection.attempt));
    if id == 0 || (!is_tree && !is_world) {
        return;
    }
    if !on_site(browser) {
        INJECTION.set(Injection::default());
        return;
    }
    let result: Value = serde_json::from_slice(result).unwrap_or_default();
    if is_tree
        && success
        && let Some(frame) = result["frameTree"]["frame"]["id"].as_str()
    {
        let world_call = modules::devtools::create_isolated_world(browser, frame, WORLD);
        INJECTION.with_borrow_mut(|injection| {
            injection.tree_call = 0;
            injection.world_call = world_call;
        });
        return;
    }
    if is_world
        && success
        && let Some(context) = result["executionContextId"].as_i64().and_then(|context| i32::try_from(context).ok())
        && let Some(script) = script()
    {
        modules::devtools::add_binding(browser, BINDING, context);
        modules::devtools::evaluate_in(browser, &script, context);
        INJECTION.with_borrow_mut(|injection| {
            injection.world_call = 0;
            injection.context = Some(context);
        });
        return;
    }
    debug_print!("sites: step failed (attempt {attempt}): {result}");
    INJECTION.set(Injection::default());
    if attempt < INJECT_ATTEMPTS {
        let mut task = RetryTask::new(browser.identifier(), attempt + 1);
        post_delayed_task(ThreadId::UI, Some(&mut task), RETRY_MS);
    }
}

fn binding_called(browser: &Browser, params: &[u8]) {
    let Ok(event) = serde_json::from_slice::<Value>(params) else { return };
    let context = event["executionContextId"].as_i64().and_then(|context| i32::try_from(context).ok());
    let current = INJECTION.with_borrow(|injection| injection.context);
    if event["name"] != BINDING || context.is_none() || context != current || browser.is_popup() != 0 {
        return;
    }
    if let (Some(context), Some(message)) = (context, event["payload"].as_str()) {
        handle_message(browser, context, message);
    }
}

fn reply(browser: &Browser, context: i32, value: &Value) {
    modules::devtools::evaluate_in(browser, &format!("globalThis.{RECEIVE}?.({value})"), context);
}

wrap_task! {
    struct IconTask {
        browser_id: i32,
        message: Value,
    }

    impl Task {
        fn execute(&self) {
            let Some(browser) = window::browser_by_id(self.browser_id) else { return };
            if main_mode() == Mode::Krunker {
                bridge::post_json(&browser, &self.message.to_string());
            } else if let Some(context) = INJECTION.with_borrow(|injection| injection.context) {
                reply(&browser, context, &self.message);
            }
        }
    }
}

pub fn show_icon(browser_id: i32, host: &str, image: String) {
    let mut task = IconTask::new(browser_id, json!({ "siteIcon": { "host": host, "image": image } }));
    post_task(ThreadId::UI, Some(&mut task));
}

pub fn icon_pages() -> Vec<(String, String)> {
    let mut seen = HashSet::new();
    std::iter::once(constants::KRUNKER_URL.to_string())
        .chain(PRESETS.iter().map(|site| site.url.clone()))
        .chain(saved_sites().into_iter().map(|site| site.url))
        .filter_map(|url| {
            let host = host_of(&url)?.to_ascii_lowercase();
            let page = url.split(['?', '#']).next()?.to_string();
            seen.insert(host.clone()).then_some((host, page))
        })
        .collect()
}

pub fn open(url: &str) {
    let url = url.trim();
    if valid_url(url) {
        window::load_in_main(url);
    }
}

fn unused_dir(dir: &std::path::Path) -> bool {
    match std::fs::read_dir(dir) {
        Ok(mut entries) => entries.next().is_none(),
        Err(error) => error.kind() == std::io::ErrorKind::NotFound,
    }
}

pub fn new_install() -> bool {
    unused_dir(&utils::settings_dir())
}

pub fn ask_for_game() {
    if PRESETS.is_empty() {
        return;
    }
    let mut config = crate::CONFIG.lock().unwrap();
    config.set(PICKER_SETTING, true);
    config.save();
}

fn picker_pending() -> bool {
    !PRESETS.is_empty() && utils::config(PICKER_SETTING, false)
}

fn is_picker(url: &str) -> bool {
    host_of(url).is_some() && host_of(url) == host_of(PICKER_URL)
}

pub fn picker_page(url: &str) -> Option<Vec<u8>> {
    if url != PICKER_URL {
        return None;
    }
    let links: String = std::iter::once((constants::KRUNKER_URL, "Krunker"))
        .chain(PRESETS.iter().map(|site| (site.url.as_str(), site.name.as_str())))
        .map(|(url, name)| format!("<a href=\"{url}\">{name}</a>"))
        .collect();
    Some(PICKER_PAGE.replace("{{links}}", &links).into_bytes())
}

fn arg_url(prefix: &str) -> Option<String> {
    std::env::args()
        .find_map(|arg| arg.strip_prefix(prefix).map(str::to_string))
        .filter(|url| valid_url(url))
}

pub fn start_url() -> String {
    let krunker = constants::KRUNKER_URL.to_string();
    if std::env::var_os(modules::recovery::ENV).is_some() {
        return krunker;
    }
    if let Some(url) = arg_url(OPEN_ARG).or_else(|| arg_url(SITE_ARG)) {
        return url;
    }
    let plain: Vec<String> = crate::LAUNCH_ARGS.lock().unwrap().iter().filter(|arg| !arg.starts_with("--")).cloned().collect();
    if let Some(link) = official_link(plain.iter().map(String::as_str)) {
        return link.to_string();
    }
    if !plain.is_empty() {
        return krunker;
    }
    if picker_pending() {
        return PICKER_URL.to_string();
    }
    let start = utils::config("startSite", String::new());
    if valid_url(&start) { start } else { krunker }
}

pub fn restart_arg() -> Option<String> {
    let url = MAIN_URL.lock().unwrap().clone();
    match mode_of(&url) {
        Mode::Site if is_picker(&url) => None,
        Mode::Site if valid_url(&url) => Some(format!("{OPEN_ARG}{url}")),
        Mode::Krunker => Some(format!("{OPEN_ARG}{}", constants::KRUNKER_URL)),
        _ => None,
    }
}

pub fn take_args(args: &str) -> bool {
    let named = args.split_whitespace().find_map(|arg| arg.strip_prefix(SITE_ARG));
    let Some(url) = named.or_else(|| official_link(args.split_whitespace())) else {
        return false;
    };
    open(url);
    true
}

struct Site {
    url: String,
    name: String,
}

static OFFICIAL_JSON: LazyLock<Value> = LazyLock::new(|| serde_json::from_str(include_str!("../officialSites.json")).unwrap_or_default());

static OFFICIAL: LazyLock<Vec<Site>> = LazyLock::new(|| clean_sites(&OFFICIAL_JSON));

static PRESETS: LazyLock<Vec<Site>> = LazyLock::new(|| {
    let listed = OFFICIAL_JSON.as_array().into_iter().flatten();
    clean_sites(&listed.filter(|site| site["preset"] == true).cloned().collect())
});

fn official(url: &str) -> bool {
    url.starts_with("https://") && OFFICIAL.iter().any(|site| host_of(&site.url) == host_of(url))
}

fn official_link<'a>(mut args: impl Iterator<Item = &'a str>) -> Option<&'a str> {
    args.find(|arg| valid_url(arg) && official(arg))
}

fn with_presets(presets: &[Site], sites: &mut Vec<Site>, offered: &mut Vec<String>) -> bool {
    let known = offered.len();
    for preset in presets {
        let Some(host) = host_of(&preset.url) else { continue };
        if offered.iter().any(|seen| seen == host) {
            continue;
        }
        offered.push(host.to_string());
        if sites.len() < MAX_SITES && !sites.iter().any(|site| host_of(&site.url) == Some(host)) {
            sites.push(Site {
                url: preset.url.clone(),
                name: preset.name.clone(),
            });
        }
    }
    offered.len() != known
}

pub fn seed_presets() {
    if std::env::var_os(modules::recovery::ENV).is_some() {
        return;
    }
    let mut config = crate::CONFIG.lock().unwrap();
    let mut sites = clean_sites(&config.get::<Value>("sites").unwrap_or_default());
    let mut offered: Vec<String> = config.get("sitePresets").unwrap_or_default();
    if !with_presets(&PRESETS, &mut sites, &mut offered) {
        return;
    }
    config.set("sites", sites_json(&sites));
    config.set("sitePresets", offered);
    drop(config);
    crate::config::save_soon();
}

fn clean_name(name: &str) -> String {
    name.chars().filter(|c| !c.is_control()).take(MAX_NAME).collect::<String>().trim().to_string()
}

fn clean_sites(value: &Value) -> Vec<Site> {
    let mut seen = HashSet::new();
    value
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|entry| {
            let url = entry["url"].as_str()?.trim();
            if !valid_url(url) || mode_of(url) != Mode::Site || !seen.insert(url.to_string()) {
                return None;
            }
            let name = clean_name(entry["name"].as_str().unwrap_or_default());
            let name = if name.is_empty() { host_of(url)?.to_string() } else { name };
            Some(Site { url: url.to_string(), name })
        })
        .take(MAX_SITES)
        .collect()
}

fn sites_json(sites: &[Site]) -> Value {
    sites.iter().map(|site| json!({ "url": site.url, "name": site.name })).collect()
}

fn saved_sites() -> Vec<Site> {
    clean_sites(&utils::config("sites", Value::Null))
}

fn clean_buttons(value: &Value) -> Value {
    let unit = |value: &Value| value.as_f64().filter(|number| (0.0..=1.0).contains(number));
    let buttons: Map<String, Value> = value
        .as_object()
        .into_iter()
        .flatten()
        .filter(|(host, _)| !host.is_empty() && host.len() <= 255)
        .filter_map(|(host, spot)| Some((host.clone(), json!({ "x": unit(&spot["x"])?, "y": unit(&spot["y"])? }))))
        .take(MAX_BUTTONS)
        .collect();
    Value::Object(buttons)
}

pub fn owns(setting: &str) -> bool {
    matches!(setting, "sites" | "startSite" | "siteButton")
}

pub fn store(setting: &str, value: &Value) {
    let cleaned = match setting {
        "sites" => sites_json(&clean_sites(value)),
        "startSite" => match value.as_str() {
            Some(url) if valid_url(url) && mode_of(url) == Mode::Site => json!(url),
            _ => json!(""),
        },
        "siteButton" => clean_buttons(value),
        _ => return,
    };
    {
        let mut config = crate::CONFIG.lock().unwrap();
        config.set(setting, cleaned);
        if setting == "startSite" {
            config.set(PICKER_SETTING, false);
        }
    }
    crate::config::save_soon();
    if setting == "sites" && main_mode() == Mode::Site {
        show_presence(&MAIN_URL.lock().unwrap().clone());
    }
}

struct Shared {
    all: HashMap<String, String>,
    restart_only: Vec<String>,
    live_when_on: Vec<String>,
}

static SHARED: LazyLock<Shared> = LazyLock::new(|| {
    let settings: Map<String, Value> = serde_json::from_str(include_str!("../cSettings.json")).unwrap_or_default();
    let shared = |info: &&Value| info["sites"].as_bool() == Some(true);
    let marked = |mark: &str| -> Vec<String> {
        settings
            .iter()
            .filter(|(_, info)| shared(info) && info[mark].as_bool() == Some(true))
            .map(|(id, _)| id.clone())
            .collect()
    };
    Shared {
        all: settings
            .iter()
            .filter(|(_, info)| shared(info))
            .map(|(id, info)| (id.clone(), info["name"].as_str().unwrap_or(id).to_string()))
            .collect(),
        restart_only: marked("needsRestart"),
        live_when_on: marked("liveWhenOn"),
    }
});

static AT_START: OnceLock<Vec<Option<Value>>> = OnceLock::new();

fn restart_only_values() -> Vec<Option<Value>> {
    let config = crate::CONFIG.lock().unwrap();
    SHARED.restart_only.iter().map(|id| config.get::<Value>(id)).collect()
}

pub fn remember_start() {
    AT_START.get_or_init(restart_only_values);
}

fn needs_restart(setting: &str, on: bool) -> bool {
    let listed = |ids: &[String]| ids.iter().any(|id| id == setting);
    listed(&SHARED.restart_only) && !(on && listed(&SHARED.live_when_on))
}

fn restart_pending() -> bool {
    let Some(at_start) = AT_START.get() else { return false };
    SHARED
        .restart_only
        .iter()
        .zip(at_start.iter().zip(restart_only_values()))
        .any(|(id, (before, now))| *before != now && needs_restart(id, now == Some(Value::Bool(true))))
}

fn send_info(browser: &Browser, context: i32) {
    let mut data = Map::new();
    {
        let config = crate::CONFIG.lock().unwrap();
        for id in SHARED.all.keys() {
            if let Some(value) = config.get::<Value>(id) {
                data.insert(id.clone(), value);
            }
        }
        data.insert("startSite".to_string(), json!(config.get::<String>("startSite").unwrap_or_default()));
        data.insert("siteButton".to_string(), clean_buttons(&config.get::<Value>("siteButton").unwrap_or_default()));
    }
    data.insert("sites".to_string(), sites_json(&saved_sites()));
    let info = json!({
        "site": true,
        "settings": { "data": data },
        "version": env!("CARGO_PKG_VERSION"),
        "platform": std::env::consts::OS,
        "hostFeatures": bridge::host_features(),
        "running": bridge::running(),
        "restartPending": restart_pending(),
    });
    reply(browser, context, &info);
}

fn handle_message(browser: &Browser, context: i32, message: &str) {
    debug_print!("site message: {}", message.chars().take(200).collect::<String>());
    if let Some(url) = message.strip_prefix("site-open ") {
        open(url);
        return;
    }
    if let Some(rest) = message.strip_prefix("set-config-json ") {
        if let Some((setting, value)) = rest.split_once(' ')
            && owns(setting)
            && value.len() <= 16 * 1024
            && let Ok(value) = serde_json::from_str::<Value>(value)
        {
            store(setting, &value);
        }
        return;
    }
    let parts: Vec<&str> = message.split(", ").map(str::trim).collect();
    match parts.as_slice() {
        ["get-info"] => {
            send_info(browser, context);
            modules::recovery::milestone("loaded");
        }
        ["set-config", setting, value] => {
            if let Some(name) = SHARED.all.get(*setting) {
                handlers::apply_setting(browser, setting, value);
                modules::protox::setting_changed(browser, setting, name, value, needs_restart(setting, *value == "true"));
            }
        }
        ["playing"] => modules::protox::playing(browser),
        ["site-icons"] => modules::site_icons::request(browser.identifier()),
        ["restart"] => modules::lifecycle::restart(),
        ["close"] => window::close_all(),
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn modes() {
        assert_eq!(mode_of("https://krunker.io/"), Mode::Krunker);
        assert_eq!(mode_of("https://krunker.io/?game=FRA:abc"), Mode::Krunker);
        assert_eq!(mode_of("https://krunker.io/kute-bench?hook=1"), Mode::Krunker);
        assert_eq!(mode_of("https://assets.krunker.io/a.png"), Mode::Krunker);
        assert_eq!(mode_of("http://krunker.io/"), Mode::Site);
        assert_eq!(mode_of("https://protox.io/"), Mode::Site);
        assert_eq!(mode_of("http://127.0.0.1:8080/x"), Mode::Site);
        assert_eq!(mode_of("https://krunker.io.example.com/"), Mode::Site);
        assert_eq!(mode_of("https://example.com/krunker.io/"), Mode::Site);
        assert_eq!(mode_of("chrome-error://chromewebdata/"), Mode::Other);
        assert!(is_error_page("chrome-error://chromewebdata/"));
        assert_eq!(mode_of("https://krunker.io@example.com/"), Mode::Other);
        assert_eq!(mode_of("blob:https://example.com/1234"), Mode::Other);
        assert_eq!(mode_of("about:blank"), Mode::Other);
        assert_eq!(mode_of("data:text/html,x"), Mode::Other);
        assert_eq!(mode_of("file:///C:/x.html"), Mode::Other);
        assert_eq!(mode_of("devtools://devtools/x"), Mode::Other);
        assert_eq!(mode_of(""), Mode::Other);
    }

    #[test]
    fn site_script_is_read_from_the_bundle() {
        let script = "(()=>{console.log(\"site */ \\n\")})();";
        let encoded = base64::engine::general_purpose::STANDARD.encode(script);
        let bundle = format!("\"use strict\";(()=>{{}})();{SCRIPT_MARKER}{encoded}\n");
        assert_eq!(site_section(&bundle).as_deref(), Some(script));
        assert_eq!(site_section("\"use strict\";(()=>{})();\n"), None);
        assert_eq!(site_section(&format!("x{SCRIPT_MARKER}not base64!\n")), None);
        assert_eq!(site_section(&format!("x{SCRIPT_MARKER}\n")), None);
        assert_eq!(game_section(&bundle), "\"use strict\";(()=>{})();");
        assert_eq!(game_section("\"use strict\";(()=>{})();\n"), "\"use strict\";(()=>{})();\n");
    }

    #[test]
    fn hosts() {
        assert_eq!(host_of("https://protox.io/play?x=1"), Some("protox.io"));
        assert_eq!(host_of("http://localhost:3000"), Some("localhost"));
        assert_eq!(host_of("http://[::1]:3000/x"), Some("[::1]"));
        assert_eq!(host_of("https://user:pw@example.com/"), None);
        assert_eq!(host_of("https:///x"), None);
        assert_eq!(host_of("javascript:alert(1)"), None);
    }

    #[test]
    fn urls() {
        assert!(valid_url("https://protox.io/"));
        assert!(!valid_url("https://protox.io/ x"));
        assert!(!valid_url("https://protox.io/\"x"));
        assert!(!valid_url("ftp://protox.io/"));
        assert!(!valid_url(&format!("https://protox.io/{}", "a".repeat(MAX_URL))));
    }

    #[test]
    fn site_list_is_cleaned() {
        let raw = json!([
            { "url": "https://protox.io/", "name": "  Protox\u{7} " },
            { "url": "https://protox.io/", "name": "twice" },
            { "url": "https://krunker.io/", "name": "krunker is not a site" },
            { "url": "javascript:alert(1)", "name": "x" },
            { "url": "https://venge.io/", "name": "" },
            { "name": "no url" },
            "junk"
        ]);
        let sites = clean_sites(&raw);
        let listed: Vec<(&str, &str)> = sites.iter().map(|site| (site.url.as_str(), site.name.as_str())).collect();
        assert_eq!(listed, [("https://protox.io/", "Protox"), ("https://venge.io/", "venge.io")]);
        assert!(clean_sites(&json!("nope")).is_empty());
    }

    #[test]
    fn button_spots_are_cleaned() {
        let raw = json!({ "protox.io": { "x": 0.5, "y": 1 }, "bad.io": { "x": 2, "y": 0 }, "": { "x": 0, "y": 0 }, "half.io": { "x": 0.1 } });
        assert_eq!(clean_buttons(&raw), json!({ "protox.io": { "x": 0.5, "y": 1.0 } }));
        assert_eq!(clean_buttons(&json!([1, 2])), json!({}));
    }

    #[test]
    fn only_marked_settings_are_shared() {
        assert_eq!(SHARED.all.get("gameFpsLimit").map(String::as_str), Some("FPS Limit"));
        assert!(SHARED.all.contains_key("hardFlip"));
        assert!(SHARED.all.contains_key("protoxJoinButton"));
        for krunker_only in ["userscripts", "swapper", "accountManager", "customCss", "disableBundleUpdates", "rawInput"] {
            assert!(!SHARED.all.contains_key(krunker_only), "{krunker_only}");
        }
        assert!(SHARED.restart_only.iter().all(|id| SHARED.all.contains_key(id)));
        assert!(needs_restart("hardFlip", true));
        assert!(!needs_restart("gameFpsLimit", false));
        assert!(!needs_restart("disableOnlineFeatures", true));
        assert!(needs_restart("disableOnlineFeatures", false));
    }

    #[test]
    fn official_sites() {
        assert!(official("https://protox.io/play?match=EU:abc"));
        assert!(!official("http://protox.io/"));
        assert!(!official("https://protox.io.example.com/"));
        assert!(!official("https://venge.io/"));
        let args = [
            "--flag",
            "https://krunker.io/?game=FRA:abc",
            "https://venge.io/",
            "https://protox.io/play?match=EU:abc",
        ];
        assert_eq!(official_link(args.into_iter()), Some("https://protox.io/play?match=EU:abc"));
        assert_eq!(official_link(["https://krunker.io/?game=FRA:abc"].into_iter()), None);
    }

    #[test]
    fn only_an_unused_folder_is_a_new_install() {
        let dir = std::env::temp_dir().join(format!("kute-new-install-{}", std::process::id()));
        std::fs::remove_dir_all(&dir).ok();
        assert!(unused_dir(&dir));
        std::fs::create_dir_all(&dir).unwrap();
        assert!(unused_dir(&dir));
        std::fs::create_dir(dir.join("cef")).unwrap();
        assert!(!unused_dir(&dir));
        std::fs::remove_dir(dir.join("cef")).unwrap();
        std::fs::write(dir.join("settings.json"), "").unwrap();
        assert!(!unused_dir(&dir));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn picker_page_links_the_games() {
        assert_eq!(mode_of(PICKER_URL), Mode::Site);
        assert!(is_picker(PICKER_URL));
        assert!(!is_picker("https://krunker.io/"));
        assert!(!is_picker("about:blank"));
        let page = String::from_utf8(picker_page(PICKER_URL).unwrap()).unwrap();
        assert!(page.is_ascii());
        assert!(page.contains("<body><a href=\"https://krunker.io\">Krunker</a></body>"));
        assert!(picker_page("https://kute.invalid/favicon.ico").is_none());
        assert!(picker_page("https://protox.io/").is_none());
    }

    #[test]
    fn protox_is_supported_but_not_preset() {
        assert!(official("https://protox.io/"));
        assert!(PRESETS.iter().all(|site| host_of(&site.url) != Some("protox.io")));
    }

    #[test]
    fn presets_are_offered_once() {
        let mut sites = clean_sites(&json!([{ "url": "https://venge.io/", "name": "Venge" }]));
        let mut offered = Vec::new();
        assert!(with_presets(&OFFICIAL, &mut sites, &mut offered));
        let urls: Vec<&str> = sites.iter().map(|site| site.url.as_str()).collect();
        assert_eq!(urls, ["https://venge.io/", "https://protox.io/"]);
        assert_eq!(offered, ["protox.io"]);

        sites.retain(|site| site.url != "https://protox.io/");
        assert!(!with_presets(&OFFICIAL, &mut sites, &mut offered));
        assert_eq!(sites.len(), 1);

        let mut own = clean_sites(&json!([{ "url": "https://protox.io/play", "name": "mine" }]));
        let mut fresh = Vec::new();
        assert!(with_presets(&OFFICIAL, &mut own, &mut fresh));
        assert_eq!(own.len(), 1);
        assert_eq!(own[0].name, "mine");
    }
}
