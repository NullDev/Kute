use crate::{constants, debug_print};
use std::{
    env, fs,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
};

pub const ASSET: &str = constants::APPIMAGE_ASSET;
pub const PART_PLACE: &str = "next to the AppImage";

fn appimage() -> Option<PathBuf> {
    env::var_os("APPIMAGE").map(PathBuf::from).filter(|path| path.is_file())
}

pub fn can_install() -> bool {
    appimage().is_some()
}

pub fn part_path(_version: &str) -> Option<PathBuf> {
    appimage().map(|path| path.with_extension("AppImage.part"))
}

pub fn finish(part: &Path, version: &str) -> Result<(), String> {
    let target = appimage().ok_or("This copy of Kute is not an AppImage.")?;
    let mode = fs::metadata(&target).map(|meta| meta.permissions().mode()).unwrap_or(0o755) | 0o111;
    fs::set_permissions(part, fs::Permissions::from_mode(mode)).map_err(|e| format!("Could not make the update executable ({e})."))?;
    fs::rename(part, &target).map_err(|e| format!("Could not replace the AppImage ({e})."))?;
    debug_print!("updater: {} replaced with {version}", target.display());
    Ok(())
}

pub fn restart() {
    crate::modules::lifecycle::restart();
}

pub fn install_pending() {}

pub fn cleanup() {
    if let Some(part) = part_path("") {
        fs::remove_file(part).ok();
    }
}
