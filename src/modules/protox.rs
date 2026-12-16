use crate::{modules, utils};
use cef::*;
use serde_json::Value;

const HOST: &str = "protox.io";
const TAG: &str = "KUTE";
const COLOR: &str = "#35e0e8";
const JOIN_BUTTON_SETTING: &str = "protoxJoinButton";
const NOTICES_SETTING: &str = "protoxChatNotices";
const SHOW_JOIN_BUTTON: &str = "(()=>{let tries=0;const show=()=>{const menu=window.protox?.menu;if(typeof menu?.showJoinButton===\"function\")menu.showJoinButton();else if(++tries<40)setTimeout(show,500)};show()})()";
const CLEAR_CHAT: &str = "window.protox?.chat?.clear?.()";

pub fn is_protox(url: &str) -> bool {
    url.starts_with("https://") && modules::sites::host_of(url) == Some(HOST)
}

fn in_match(url: &str) -> bool {
    let path = url.split_once("://").and_then(|(_, rest)| rest.split_once('/')).map_or("", |(_, path)| path);
    path.split_once('?')
        .is_some_and(|(page, query)| page == "play" && query.split('&').any(|pair| pair.starts_with("match=")))
}

pub fn activity(url: &str) -> Option<&'static str> {
    is_protox(url).then(|| if in_match(url) { "In a match" } else { "In the menu" })
}

fn on_page(browser: &Browser) -> bool {
    browser.is_popup() == 0 && browser.main_frame().is_some_and(|frame| is_protox(&utils::cef_to_string(&frame.url())))
}

fn chat_call(text: &str) -> String {
    format!("window.protox?.chat?.add?.({},{{tag:\"{TAG}\",tagColor:\"{COLOR}\"}})", Value::from(text))
}

fn say(browser: &Browser, text: &str) {
    if on_page(browser) && utils::config(NOTICES_SETTING, true) {
        modules::devtools::evaluate(browser, &chat_call(text));
    }
}

pub fn page_loaded(browser: &Browser) {
    if on_page(browser) && utils::config(JOIN_BUTTON_SETTING, true) {
        modules::devtools::evaluate(browser, SHOW_JOIN_BUTTON);
    }
}

pub fn playing(browser: &Browser) {
    say(
        browser,
        &format!(
            "Kute {} is running. Press Esc, then click the Kute button for its settings.",
            env!("CARGO_PKG_VERSION")
        ),
    );
}

fn notice(setting: &str, name: &str, value: &str, needs_restart: bool) -> String {
    let shown = match (setting, value) {
        ("gameFpsLimit", "0") => "unlimited",
        (_, "true") => "on",
        (_, "false") => "off",
        _ => value,
    };
    let after = if needs_restart { " (after a restart of Kute)" } else { "" };
    format!("{name}: {shown}{after}")
}

pub fn setting_changed(browser: &Browser, setting: &str, name: &str, value: &str, needs_restart: bool) {
    if !on_page(browser) {
        return;
    }
    match (setting, value) {
        (JOIN_BUTTON_SETTING, "true") => page_loaded(browser),
        (JOIN_BUTTON_SETTING, _) => say(browser, "The JOIN button goes away with the next page load (F5)."),
        (NOTICES_SETTING, "false") => modules::devtools::evaluate(browser, CLEAR_CHAT),
        _ => say(browser, &notice(setting, name, value, needs_restart)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pages() {
        assert!(is_protox("https://protox.io/"));
        assert!(is_protox("https://protox.io/play?match=EU:N5mQCVud"));
        assert!(!is_protox("http://protox.io/"));
        assert!(!is_protox("https://protox.io.example.com/"));
        assert!(!is_protox("https://example.com/protox.io/"));
        assert!(!is_protox("https://protox.io@example.com/"));
        assert_eq!(activity("https://protox.io/"), Some("In the menu"));
        assert_eq!(activity("https://protox.io/play?match=EU:N5mQCVud"), Some("In a match"));
        assert_eq!(activity("https://protox.io/play?x=1&match=EU:N5mQCVud"), Some("In a match"));
        assert_eq!(activity("https://protox.io/play"), Some("In the menu"));
        assert_eq!(activity("https://protox.io/?next=play?match=1"), Some("In the menu"));
        assert_eq!(activity("https://example.com/play?match=1"), None);
    }

    #[test]
    fn chat_text_is_a_string_literal() {
        let call = chat_call("a\"b\\c\n</script>${x}`");
        assert_eq!(
            call,
            "window.protox?.chat?.add?.(\"a\\\"b\\\\c\\n</script>${x}`\",{tag:\"KUTE\",tagColor:\"#35e0e8\"})"
        );
    }

    #[test]
    fn notices() {
        assert_eq!(notice("gameFpsLimit", "FPS Limit", "240", false), "FPS Limit: 240");
        assert_eq!(notice("gameFpsLimit", "FPS Limit", "0", false), "FPS Limit: unlimited");
        assert_eq!(notice("hardFlip", "Present Hook", "false", true), "Present Hook: off (after a restart of Kute)");
        assert_eq!(notice("startMode", "Start Mode", "Maximized", false), "Start Mode: Maximized");
    }
}
