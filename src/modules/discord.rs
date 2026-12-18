use crate::constants;
use discord_rich_presence::{
    DiscordIpc, DiscordIpcClient,
    activity::{Activity, Assets},
};
use std::{
    sync::{
        Mutex,
        mpsc::{self, RecvTimeoutError, Sender},
    },
    time::Duration,
};

enum Presence {
    Krunker(String),
    Site { name: String, host: String },
    Nothing,
}

static UPDATES: Mutex<Option<Sender<Presence>>> = Mutex::new(None);
const RETRY_EVERY: Duration = Duration::from_secs(15);

pub fn start() {
    let (sender, receiver) = mpsc::channel::<Presence>();
    *UPDATES.lock().unwrap() = Some(sender);
    std::thread::spawn(move || {
        let mut client = DiscordIpcClient::new(constants::DISCORD_CLIENT_ID);
        let mut connected = client.connect().is_ok();
        let mut presence: Option<Presence> = None;
        loop {
            match receiver.recv_timeout(RETRY_EVERY) {
                Ok(update) => presence = Some(update),
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => break,
            }
            if !connected {
                client.close().ok();
                connected = client.connect().is_ok();
            }
            let Some(shown) = presence.as_ref() else { continue };
            if connected && !show(&mut client, shown) {
                connected = false;
            }
            if matches!(shown, Presence::Nothing) {
                presence = None;
            }
        }
    });
}

fn send(presence: Presence) {
    if let Some(sender) = &*UPDATES.lock().unwrap() {
        sender.send(presence).ok();
    }
}

pub fn update(state: String) {
    send(Presence::Krunker(state));
}

pub fn show_site(name: String, host: String) {
    send(Presence::Site { name, host });
}

pub fn clear() {
    send(Presence::Nothing);
}

fn show(client: &mut DiscordIpcClient, presence: &Presence) -> bool {
    let (details, state) = match presence {
        Presence::Krunker(state) => ("Krunker", state.as_str()),
        Presence::Site { name, host } => (name.as_str(), host.as_str()),
        Presence::Nothing => return client.clear_activity().is_ok() && client.recv().is_ok(),
    };
    let activity = Activity::new().details(details).state(state).assets(Assets::new());
    client.set_activity(activity).is_ok() && client.recv().is_ok()
}
