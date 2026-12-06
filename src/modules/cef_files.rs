use crate::{debug_print, utils};
use std::{fs, io::Read};
use windows::{
    Win32::UI::WindowsAndMessaging::{MB_ICONWARNING, MB_OK, MessageBoxW},
    core::*,
};

const SNAPSHOT: &str = env!("KUTE_CEF_SNAPSHOT");
const LIBCEF: &str = env!("KUTE_CEF_LIBCEF");

fn fnv1a(bytes: &[u8]) -> u64 {
    bytes
        .iter()
        .fold(0xcbf29ce484222325, |hash, &byte| (hash ^ byte as u64).wrapping_mul(0x100000001b3))
}

fn pe_identity(header: &[u8]) -> Option<String> {
    if header.get(..2)? != b"MZ" {
        return None;
    }
    let pe = u32::from_le_bytes(header.get(0x3c..0x40)?.try_into().ok()?) as usize;
    if header.get(pe..pe + 4)? != b"PE\0\0" {
        return None;
    }
    let stamp = u32::from_le_bytes(header.get(pe + 8..pe + 12)?.try_into().ok()?);
    let size = u32::from_le_bytes(header.get(pe + 80..pe + 84)?.try_into().ok()?);
    Some(format!("{stamp:08x}-{size:08x}"))
}

/// @returns {bool} true when libcef.dll and v8_context_snapshot.bin are the ones this exe was built with
pub fn installed_as_built() -> bool {
    if SNAPSHOT.is_empty() || LIBCEF.is_empty() {
        return true;
    }
    let dir = utils::exe_dir();
    let snapshot = fs::read(dir.join("v8_context_snapshot.bin")).ok().map(|bytes| format!("{:016x}", fnv1a(&bytes)));
    let mut header = vec![0u8; 4096];
    let libcef = fs::File::open(dir.join("libcef.dll")).ok().and_then(|mut file| {
        let read = file.read(&mut header).ok()?;
        pe_identity(&header[..read])
    });
    let matches = snapshot.as_deref() == Some(SNAPSHOT) && libcef.as_deref() == Some(LIBCEF);
    if !matches {
        debug_print!("cef files: snapshot {snapshot:?} (built with {SNAPSHOT}), libcef {libcef:?} (built with {LIBCEF})");
    }
    matches
}

pub fn check() {
    if installed_as_built() {
        return;
    }
    let text = utils::create_utf_string(
        "The last Kute update did not finish: some of its files are still from the previous version, so the game page would crash (\"Aw, Snap!\").

Restart your PC, that lets Windows finish the update. If this message comes back after the restart, uninstall Kute, restart your PC and install it again from kute.lol.",
    );
    unsafe { MessageBoxW(None, PCWSTR(text.as_ptr()), w!("Kute update"), MB_ICONWARNING | MB_OK) };
}
