use crate::utils;
use serde::Deserialize;
use std::{
    sync::{LazyLock, Mutex, RwLock},
    time::{Duration, Instant},
};

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Action {
    NewLobby,
    Matchmaker,
    Reload,
    Fullscreen,
    DevTools,
}

const ACTIONS: [(Action, &str, u16); 5] = [
    (Action::NewLobby, "newLobby", 0x73),
    (Action::Matchmaker, "matchmaker", 0x75),
    (Action::Reload, "reload", 0x74),
    (Action::Fullscreen, "fullscreen", 0x7A),
    (Action::DevTools, "devtools", 0x7B),
];

const SHIFT: u32 = 2;
const CONTROL: u32 = 4;
pub const ALT: u32 = 8;

#[derive(Deserialize, Clone, Copy, PartialEq, Eq)]
struct Binding {
    key: u16,
    #[serde(default)]
    ctrl: bool,
    #[serde(default)]
    alt: bool,
    #[serde(default)]
    shift: bool,
}

static BINDINGS: LazyLock<RwLock<Vec<(Action, Binding)>>> = LazyLock::new(|| RwLock::new(load()));

fn load() -> Vec<(Action, Binding)> {
    let stored = utils::config("hotkeys", serde_json::Map::new());
    ACTIONS
        .iter()
        .filter_map(|&(action, id, default)| {
            let binding = match stored.get(id) {
                None => Binding {
                    key: default,
                    ctrl: false,
                    alt: false,
                    shift: false,
                },
                Some(value) => serde_json::from_value::<Binding>(value.clone()).ok()?,
            };
            (binding.key != 0).then_some((action, binding))
        })
        .collect()
}

pub fn reload() {
    *BINDINGS.write().unwrap() = load();
}

static PAUSED_UNTIL: Mutex<Option<Instant>> = Mutex::new(None);
const PAUSE_LIMIT: Duration = Duration::from_secs(15);

pub fn pause(on: bool) {
    *PAUSED_UNTIL.lock().unwrap() = on.then(|| Instant::now() + PAUSE_LIMIT);
}

pub fn action_for(key_code: i32, modifiers: u32) -> Option<Action> {
    if PAUSED_UNTIL.lock().unwrap().is_some_and(|until| Instant::now() < until) {
        return None;
    }
    let pressed = Binding {
        key: u16::try_from(key_code).ok()?,
        ctrl: modifiers & CONTROL != 0,
        alt: modifiers & ALT != 0,
        shift: modifiers & SHIFT != 0,
    };
    BINDINGS.read().unwrap().iter().find(|(_, binding)| *binding == pressed).map(|(action, _)| *action)
}
