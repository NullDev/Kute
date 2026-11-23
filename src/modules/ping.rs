use cef::{rc::*, *};
use std::{
    cell::RefCell,
    collections::{BTreeMap, HashMap},
    net::{IpAddr, Ipv4Addr, SocketAddr, TcpStream},
    sync::{Condvar, Mutex},
    time,
};

use crate::{bridge, modules::devtools};

const LOBBY_PORT: u16 = 443;

static LAST_CONNECTED_LOBBY: Mutex<Option<(String, u16, Option<IpAddr>)>> = Mutex::new(None);

thread_local! {
    static REGISTRATIONS: RefCell<Vec<Registration>> = const { RefCell::new(Vec::new()) };
}

wrap_dev_tools_message_observer! {
    struct LobbyObserver;

    impl DevToolsMessageObserver {
        fn on_dev_tools_event(&self, _browser: Option<&mut Browser>, method: Option<&CefString>, params: Option<&[u8]>) {
            let (Some(method), Some(params)) = (method, params) else { return };
            if method.to_string() != "Network.webSocketCreated" {
                return;
            }

            let Ok(json) = serde_json::from_slice::<serde_json::Value>(params) else { return };
            let Some(url) = json.get("url").and_then(|u| u.as_str()) else { return };
            if !url.contains("lobby-") {
                return;
            }

            let Some((scheme, rest)) = url.split_once("://") else { return };
            let authority = rest.split('/').next().unwrap_or(rest);
            let (host, port) = match authority.split_once(':') {
                Some((host, port)) => (host, port.parse().ok()),
                None => (authority, None),
            };
            let port = port.unwrap_or(if scheme == "ws" { 80 } else { LOBBY_PORT });

            let mut lobby = LAST_CONNECTED_LOBBY.lock().unwrap();
            if lobby.as_ref().is_none_or(|(known, known_port, _)| known != host || *known_port != port) {
                *lobby = Some((host.to_string(), port, None));
            }
        }
    }
}

pub fn load(browser: &Browser) {
    devtools::enable_network(browser);
    let Some(host) = browser.host() else { return };
    let mut observer = LobbyObserver::new();
    if let Some(registration) = host.add_dev_tools_message_observer(Some(&mut observer)) {
        REGISTRATIONS.with_borrow_mut(|r| r.push(registration));
    }
}

pub fn ping(browser_id: i32) {
    std::thread::spawn(move || {
        let Some((addr, port)) = lobby_address() else { return };
        let timeout = time::Duration::from_secs(1);
        if let Some(rtt) = tcp_rtt(addr, port, timeout).or_else(|| icmp_rtt(addr, timeout)) {
            bridge::post_json_later(browser_id, format!("{{\"pingInfo\":{rtt}}}"));
        }
    });
}

fn tcp_rtt(ip: IpAddr, port: u16, timeout: time::Duration) -> Option<u32> {
    if ip.is_loopback() {
        return None;
    }
    let start = time::Instant::now();
    TcpStream::connect_timeout(&SocketAddr::new(ip, port), timeout).ok()?;
    Some((start.elapsed().as_secs_f64() * 1000.0).round() as u32)
}

fn icmp_rtt(ip: IpAddr, timeout: time::Duration) -> Option<u32> {
    ping_rs::send_ping(&ip, timeout, Default::default(), Some(&ping_rs::PingOptions { ttl: 128, dont_fragment: true }))
        .ok()
        .map(|reply| reply.rtt)
}

fn region_rtt(ip: IpAddr) -> Option<u32> {
    let timeout = time::Duration::from_millis(1500);
    if let Some(first) = tcp_rtt(ip, LOBBY_PORT, timeout) {
        return Some(tcp_rtt(ip, LOBBY_PORT, timeout).map_or(first, |second| first.min(second)));
    }
    (0..2).find_map(|_| icmp_rtt(ip, timeout))
}

fn lobby_address() -> Option<(IpAddr, u16)> {
    let lobby = LAST_CONNECTED_LOBBY.lock().unwrap().clone();
    let Some((host, port, resolved)) = lobby else {
        return Some((IpAddr::V4(Ipv4Addr::new(127, 0, 0, 1)), LOBBY_PORT));
    };
    if let Some(ip) = resolved {
        return Some((ip, port));
    }
    let ip = dns_lookup::lookup_host(&host).ok()?.next()?;
    let mut lobby = LAST_CONNECTED_LOBBY.lock().unwrap();
    if let Some((known, known_port, resolved)) = lobby.as_mut()
        && *known == host
        && *known_port == port
    {
        *resolved = Some(ip);
    }
    Some((ip, port))
}

struct RegionPings {
    pings: BTreeMap<String, u32>,
    taken: Option<time::Instant>,
    refreshing: bool,
}

static REGION_PINGS: Mutex<RegionPings> = Mutex::new(RegionPings {
    pings: BTreeMap::new(),
    taken: None,
    refreshing: false,
});
static REGION_ROUND: Condvar = Condvar::new();
const REGION_PINGS_MAX_AGE: time::Duration = time::Duration::from_secs(60);
const FIRST_ROUND_WAIT: time::Duration = time::Duration::from_millis(1500);

pub fn ping_regions(browser_id: i32) {
    std::thread::spawn(move || {
        refresh_region_pings();
        let cache = REGION_PINGS.lock().unwrap();
        let (cache, _) = REGION_ROUND
            .wait_timeout_while(cache, FIRST_ROUND_WAIT, |cache| cache.taken.is_none() && cache.refreshing)
            .unwrap();
        let json = serde_json::to_string(&cache.pings).unwrap_or_else(|_| "{}".to_string());
        drop(cache);
        bridge::post_json_later(browser_id, format!("{{\"regionPings\":{json}}}"));
    });
}

pub fn refresh_region_pings() {
    let mut cache = REGION_PINGS.lock().unwrap();
    if cache.refreshing || cache.taken.is_some_and(|taken| taken.elapsed() < REGION_PINGS_MAX_AGE) {
        return;
    }
    cache.refreshing = true;
    drop(cache);
    std::thread::spawn(|| {
        let complete = measure_region_pings();
        let mut cache = REGION_PINGS.lock().unwrap();
        if complete {
            cache.taken = Some(time::Instant::now());
        }
        cache.refreshing = false;
        drop(cache);
        REGION_ROUND.notify_all();
    });
}

fn measure_region_pings() -> bool {
    let agent: ureq::Agent = ureq::Agent::config_builder().timeout_global(Some(time::Duration::from_secs(5))).build().into();
    let servers: HashMap<String, String> = agent
        .get("https://matchmaker.krunker.io/ping-list?hostname=krunker.io")
        .call()
        .ok()
        .and_then(|response| response.into_body().read_to_string().ok())
        .and_then(|body| serde_json::from_str(&body).ok())
        .unwrap_or_default();
    if servers.is_empty() {
        return false;
    }

    let pings: Vec<_> = servers
        .into_iter()
        .map(|(region, address)| {
            std::thread::spawn(move || {
                let host = address.split(':').next()?;
                let ip = dns_lookup::lookup_host(host).ok()?.find(IpAddr::is_ipv4)?;
                let rtt = region_rtt(ip)?;
                REGION_PINGS.lock().unwrap().pings.insert(region, rtt);
                Some(())
            })
        })
        .collect();
    for ping in pings {
        ping.join().ok();
    }
    true
}
