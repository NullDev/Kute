use crate::{constants, debug_print, modules, utils};
use std::{
    env,
    ffi::CString,
    fs, io,
    os::unix::ffi::OsStrExt,
    path::{Path, PathBuf},
    process::Command,
    sync::{
        LazyLock,
        atomic::{AtomicBool, Ordering},
    },
};

pub const ASSET: &str = constants::MAC_ASSET;
pub const PART_PLACE: &str = "into Kute's folder in Application Support";

const APP_NAME: &str = "Kute.app";
const EXECUTABLE: &str = "Contents/MacOS/Kute";
const STAGE_DIR: &str = ".kute-update.noindex";
const MARKER: &str = "ready";

static BUNDLE: LazyLock<Option<PathBuf>> = LazyLock::new(find_bundle);
static RESTART: AtomicBool = AtomicBool::new(false);

fn find_bundle() -> Option<PathBuf> {
    let exe = fs::canonicalize(env::current_exe().ok()?).ok()?;
    let macos = exe.parent()?;
    let bundle = macos.parent()?.parent()?;
    (macos.ends_with("Contents/MacOS") && bundle.extension().is_some_and(|extension| extension == "app")).then(|| bundle.to_path_buf())
}

fn stage_dir() -> Option<PathBuf> {
    Some(BUNDLE.as_ref()?.parent()?.join(STAGE_DIR))
}

fn work_dir() -> PathBuf {
    utils::settings_dir().join("update")
}

fn writable(path: &Path) -> bool {
    CString::new(path.as_os_str().as_bytes()).is_ok_and(|path| unsafe { libc::access(path.as_ptr(), libc::W_OK) } == 0)
}

pub fn can_install() -> bool {
    let Some(bundle) = BUNDLE.as_ref() else { return false };
    let translocated = bundle.components().any(|part| part.as_os_str() == "AppTranslocation");
    !translocated && writable(bundle) && bundle.parent().is_some_and(writable)
}

pub fn part_path(version: &str) -> Option<PathBuf> {
    let dir = work_dir();
    fs::create_dir_all(&dir).ok()?;
    Some(dir.join(format!("kute-{version}.dmg.part")))
}

fn run(command: &mut Command) -> Result<(), String> {
    let tool = command.get_program().to_string_lossy().to_string();
    let output = command.output().map_err(|e| format!("{tool} did not start: {e}"))?;
    if output.status.success() {
        return Ok(());
    }
    let said = String::from_utf8_lossy(&output.stderr);
    Err(format!("{tool} failed: {}", said.trim().lines().last().unwrap_or("no message")))
}

fn detach(mount: &Path) {
    if mount.exists() {
        run(Command::new("/usr/bin/hdiutil").arg("detach").arg(mount).arg("-force")).ok();
        fs::remove_dir(mount).ok();
    }
}

fn stage_from(image: &Path, mount: &Path, stage: &Path, version: &str) -> Result<(), String> {
    let logged = |shown: &'static str| {
        move |detail: String| {
            debug_print!("updater: {detail}");
            shown.to_string()
        }
    };
    run(Command::new("/usr/bin/xattr").args(["-d", "com.apple.quarantine"]).arg(image)).ok();
    detach(mount);
    fs::create_dir_all(mount).map_err(|e| format!("Could not open the download ({e})."))?;
    run(Command::new("/usr/bin/hdiutil")
        .args(["attach", "-nobrowse", "-readonly", "-noautoopen", "-noverify", "-mountpoint"])
        .arg(mount)
        .arg(image))
    .map_err(logged("Could not open the downloaded disk image."))?;
    let source = mount.join(APP_NAME);
    if !source.join(EXECUTABLE).is_file() {
        return Err("The download holds no Kute.app.".to_string());
    }
    fs::remove_dir_all(stage).ok();
    fs::create_dir_all(stage).map_err(|e| format!("Could not write next to Kute.app ({e})."))?;
    let staged = stage.join(APP_NAME);
    run(Command::new("/usr/bin/ditto").arg(&source).arg(&staged)).map_err(logged("Could not copy the new version next to Kute.app."))?;
    run(Command::new("/usr/bin/xattr").args(["-dr", "com.apple.quarantine"]).arg(&staged)).ok();
    run(Command::new("/usr/bin/codesign")
        .args(["--verify", "--deep", "--strict", "-R", constants::MAC_UPDATE_REQUIREMENT])
        .arg(&staged))
    .map_err(logged("The new version is not signed by Kute's developer, it was not installed."))?;
    fs::write(stage.join(MARKER), version).map_err(|e| format!("Could not write next to Kute.app ({e})."))?;
    debug_print!("updater: {version} staged in {}", stage.display());
    Ok(())
}

pub fn finish(part: &Path, version: &str) -> Result<(), String> {
    let stage = stage_dir().ok_or("Kute does not run from an app bundle.")?;
    let image = part.with_extension("");
    fs::rename(part, &image).map_err(|e| format!("Could not write {PART_PLACE} ({e})."))?;
    let mount = work_dir().join("mount");
    let result = stage_from(&image, &mount, &stage, version);
    detach(&mount);
    fs::remove_file(&image).ok();
    if result.is_err() {
        fs::remove_dir_all(&stage).ok();
    }
    result
}

fn swap(staged: &Path, bundle: &Path, stage: &Path) -> io::Result<()> {
    if !staged.join(EXECUTABLE).is_file() {
        return Err(io::Error::other("the staged copy is incomplete"));
    }
    let from = CString::new(staged.as_os_str().as_bytes())?;
    let to = CString::new(bundle.as_os_str().as_bytes())?;
    if unsafe { libc::renamex_np(from.as_ptr(), to.as_ptr(), libc::RENAME_SWAP) } == 0 {
        return Ok(());
    }
    let old = stage.join("old.app");
    fs::rename(bundle, &old)?;
    if let Err(error) = fs::rename(staged, bundle) {
        fs::rename(&old, bundle)?;
        return Err(error);
    }
    Ok(())
}

fn staged_version(stage: &Path) -> Option<semver::Version> {
    semver::Version::parse(fs::read_to_string(stage.join(MARKER)).ok()?.trim()).ok()
}

fn apply() -> bool {
    let (Some(bundle), Some(stage)) = (BUNDLE.as_ref(), stage_dir()) else {
        return false;
    };
    if !stage.exists() {
        return false;
    }
    let current = semver::Version::parse(env!("CARGO_PKG_VERSION")).ok();
    let newer = staged_version(&stage).zip(current).is_some_and(|(staged, current)| staged > current);
    let applied = newer
        && swap(&stage.join(APP_NAME), bundle, &stage)
            .inspect_err(|e| debug_print!("updater: could not swap the app: {e}"))
            .is_ok();
    if bundle.join(EXECUTABLE).is_file() {
        fs::remove_dir_all(&stage).ok();
    }
    debug_print!("updater: staged update installed: {applied}");
    applied
}

pub fn restart() {
    RESTART.store(true, Ordering::SeqCst);
    crate::window::close_all();
}

pub fn install_pending() {
    if modules::bench::active() {
        return;
    }
    apply();
    if RESTART.load(Ordering::SeqCst) {
        modules::lifecycle::relaunch();
    }
}

#[cfg(feature = "auto-update")]
pub fn install_staged_at_start() {
    if !apply() {
        return;
    }
    if let Some(exe) = BUNDLE.as_ref().map(|bundle| bundle.join(EXECUTABLE)) {
        Command::new(exe)
            .args(env::args().skip(1).filter(|arg| !arg.starts_with(modules::lifecycle::WAIT_PID_ARG)))
            .arg(modules::lifecycle::wait_pid_arg())
            .spawn()
            .ok();
    }
    std::process::exit(0);
}

pub fn cleanup() {
    if modules::bench::active() {
        return;
    }
    detach(&work_dir().join("mount"));
    fs::remove_dir_all(work_dir()).ok();
}
