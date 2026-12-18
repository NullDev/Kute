use crate::{debug_print, modules::blocklist, utils};
use serde_json::{Value, json};
use std::{
    hash::{BuildHasher, RandomState},
    sync::{Condvar, Mutex, Once},
    time::Duration,
};

const INTERVAL: Duration = Duration::from_secs(60);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_DOUBLINGS: u32 = 4;

static ON_SITE: Mutex<bool> = Mutex::new(false);
static CHANGED: Condvar = Condvar::new();
static WORKER: Once = Once::new();

pub fn set_on_site(on_site: bool) {
    let mut current = ON_SITE.lock().unwrap();
    if *current == on_site {
        return;
    }
    *current = on_site;
    CHANGED.notify_all();
    if on_site {
        WORKER.call_once(|| {
            std::thread::spawn(run);
        });
    }
}

pub fn recheck() {
    let _current = ON_SITE.lock().unwrap();
    CHANGED.notify_all();
}

fn new_id() -> String {
    (0..2u8).map(|part| format!("{:016x}", RandomState::new().hash_one(part))).collect()
}

fn pause(failures: u32) -> Duration {
    INTERVAL * 2u32.pow(failures.min(MAX_DOUBLINGS))
}

fn post(agent: &ureq::Agent, url: &str, body: &Value) -> Option<Value> {
    let response = agent.post(url).header("Content-Type", "application/json").send(body.to_string()).ok()?;
    let reply: Value = serde_json::from_str(&response.into_body().read_to_string().ok()?).ok()?;
    (reply["ok"] == true).then_some(reply)
}

fn report(agent: &ureq::Agent, url: &str, id: &str) -> bool {
    let first = !utils::config("counted", false);
    let reply = post(agent, url, &json!({ "id": id, "first": first }));
    debug_print!("online: reported, {}", if reply.is_some() { "counted" } else { "no answer" });
    if reply.as_ref().is_some_and(|reply| reply["counted"] == true) {
        crate::CONFIG.lock().unwrap().set("counted", true);
        crate::config::save_soon();
    }
    reply.is_some()
}

fn run() {
    let url = format!("{}/online", utils::api_url());
    let agent: ureq::Agent = ureq::Agent::config_builder().timeout_global(Some(REQUEST_TIMEOUT)).build().into();
    let id = new_id();
    let allowed = || !blocklist::is_blocked(&url);
    let mut failures = 0;
    loop {
        drop(CHANGED.wait_while(ON_SITE.lock().unwrap(), |on_site| !*on_site || !allowed()).unwrap());
        failures = if report(&agent, &url, &id) { 0 } else { failures + 1 };
        let (on_site, waited) = CHANGED
            .wait_timeout_while(ON_SITE.lock().unwrap(), pause(failures), |on_site| *on_site && allowed())
            .unwrap();
        drop(on_site);
        if !waited.timed_out() && failures == 0 && allowed() {
            post(&agent, &url, &json!({ "id": id, "leave": true }));
            debug_print!("online: left");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_are_random_hex() {
        let id = new_id();
        assert_eq!(id.len(), 32);
        assert!(id.chars().all(|c| c.is_ascii_digit() || ('a'..='f').contains(&c)));
        assert_ne!(id, new_id());
    }

    #[test]
    fn failures_slow_the_reports_down() {
        assert_eq!(pause(0), Duration::from_secs(60));
        assert_eq!(pause(1), Duration::from_secs(120));
        assert_eq!(pause(4), Duration::from_secs(960));
        assert_eq!(pause(u32::MAX), Duration::from_secs(960));
    }
}
