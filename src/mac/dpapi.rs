use crate::debug_print;
use aes_gcm::{
    Aes256Gcm, KeyInit, Nonce,
    aead::{Aead, AeadCore, OsRng, Payload},
};
use security_framework::passwords::{get_generic_password, set_generic_password};
use sha2::{Digest, Sha256};
use std::sync::{
    Mutex,
    atomic::{AtomicBool, Ordering},
};

const SERVICE: &str = "lol.kute.Kute";
const ACCOUNT: &str = "account-key-v1";
const ITEM_NOT_FOUND: i32 = -25300;

static KEY: Mutex<Option<[u8; 32]>> = Mutex::new(None);
static DECLINED: AtomicBool = AtomicBool::new(false);

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn unhex(text: &str) -> Option<Vec<u8>> {
    if !text.len().is_multiple_of(2) {
        return None;
    }
    (0..text.len()).step_by(2).map(|i| u8::from_str_radix(&text[i..i + 2], 16).ok()).collect()
}

fn load_or_create() -> Option<[u8; 32]> {
    match get_generic_password(SERVICE, ACCOUNT) {
        Ok(stored) => unhex(std::str::from_utf8(&stored).ok()?)?.try_into().ok(),
        Err(error) if error.code() == ITEM_NOT_FOUND => {
            let key: [u8; 32] = Aes256Gcm::generate_key(OsRng).into();
            set_generic_password(SERVICE, ACCOUNT, hex(&key).as_bytes()).ok()?;
            Some(key)
        }
        Err(error) => {
            debug_print!("dpapi: keychain refused the account key ({error})");
            DECLINED.store(true, Ordering::Relaxed);
            None
        }
    }
}

fn master_key() -> Option<[u8; 32]> {
    let mut cached = KEY.lock().unwrap();
    if cached.is_none() && !DECLINED.load(Ordering::Relaxed) {
        *cached = load_or_create();
        if cached.is_none() {
            debug_print!("dpapi: no keychain key, nothing gets stored");
        }
    }
    *cached
}

fn cipher(entropy: &[u8]) -> Option<Aes256Gcm> {
    let mut hasher = Sha256::new();
    hasher.update(master_key()?);
    hasher.update(entropy);
    Aes256Gcm::new_from_slice(&hasher.finalize()).ok()
}

pub fn protect(text: &str, entropy: &[u8], _description: &str) -> Option<String> {
    let cipher = cipher(entropy)?;
    let nonce = Aes256Gcm::generate_nonce(&mut OsRng);
    let sealed = cipher
        .encrypt(
            &nonce,
            Payload {
                msg: text.as_bytes(),
                aad: b"",
            },
        )
        .ok()?;
    Some(hex(&[nonce.as_slice(), &sealed].concat()))
}

pub fn unprotect(text: &str, entropy: &[u8]) -> Option<String> {
    let bytes = unhex(text)?;
    if bytes.len() < 12 {
        return None;
    }
    let (nonce, sealed) = bytes.split_at(12);
    let plain = cipher(entropy)?.decrypt(Nonce::from_slice(nonce), sealed).ok()?;
    String::from_utf8(plain).ok()
}
