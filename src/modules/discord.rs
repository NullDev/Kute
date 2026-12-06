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

static UPDATES: Mutex<Option<Sender<String>>> = Mutex::new(None);
const RETRY_EVERY: Duration = Duration::from_secs(15);

pub fn start() {
    let (sender, receiver) = mpsc::channel::<String>();
    *UPDATES.lock().unwrap() = Some(sender);
    std::thread::spawn(move || {
        let mut client = DiscordIpcClient::new(constants::DISCORD_CLIENT_ID);
        let mut connected = client.connect().is_ok();
        let mut state: Option<String> = None;
        loop {
            match receiver.recv_timeout(RETRY_EVERY) {
                Ok(update) => state = Some(update),
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => break,
            }
            if !connected {
                client.close().ok();
                connected = client.connect().is_ok();
            }
            let Some(state) = state.as_deref() else { continue };
            if connected && !show(&mut client, state) {
                connected = false;
            }
        }
    });
}

pub fn update(state: String) {
    if let Some(sender) = &*UPDATES.lock().unwrap() {
        sender.send(state).ok();
    }
}

fn show(client: &mut DiscordIpcClient, state: &str) -> bool {
    let activity = Activity::new().details("Krunker").state(state).assets(Assets::new());
    client.set_activity(activity).is_ok() && client.recv().is_ok()
}
