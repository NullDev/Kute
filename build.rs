use std::{env, fs};
extern crate embed_resource;
extern crate toml;

include!("resources/version_resource.rs");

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

fn cef_files() -> (String, String) {
    use std::io::Read;
    let snapshot = fs::read("resources/cef/v8_context_snapshot.bin")
        .ok()
        .filter(|bytes| !bytes.starts_with(b"version https://git-lfs"));
    let mut header = vec![0u8; 4096];
    let libcef = fs::File::open("resources/cef/libcef.dll").ok().and_then(|mut file| {
        let read = file.read(&mut header).ok()?;
        pe_identity(&header[..read])
    });
    match (snapshot, libcef) {
        (Some(snapshot), Some(libcef)) => (format!("{:016x}", fnv1a(&snapshot)), libcef),
        _ => (String::new(), String::new()),
    }
}

fn main() {
    embed_resource::compile("./resources/client.rc", embed_resource::NONE).manifest_optional().ok();
    if let Err(e) = embed_resource::compile("./resources/kute-manifest.rc", embed_resource::NONE).manifest_required() {
        eprintln!("{}", e)
    };

    let toml_content = fs::read_to_string("Cargo.toml").unwrap();
    let toml: toml::Value = toml::from_str(&toml_content).unwrap();
    let package_version = toml["package"]["version"].as_str().unwrap();
    let js_bundle_version = toml["package"]["metadata"]["js_bundle_version"].as_str().unwrap();

    embed_version_resource(package_version, "Kute", "Kute", "kute.exe", VFT_APP);

    let dest_path = env::current_dir().unwrap().join("target/bundle_version");
    fs::write(dest_path, js_bundle_version).unwrap();

    let wxs_path = "resources/installer_script.wxs";
    let wxs_content = fs::read_to_string(wxs_path).unwrap();
    let regex = regex::Regex::new(r#"Version="([^"]+)""#).unwrap();

    let current_version = regex.captures(&wxs_content).and_then(|cap| cap.get(1)).map(|m| m.as_str());

    if current_version != Some(package_version) {
        let updated_wxs = regex.replace(&wxs_content, format!(r#"Version="{}""#, package_version)).to_string();
        fs::write(wxs_path, updated_wxs).unwrap();
    }

    let (snapshot, libcef) = cef_files();
    println!("cargo:rustc-env=KUTE_CEF_SNAPSHOT={snapshot}");
    println!("cargo:rustc-env=KUTE_CEF_LIBCEF={libcef}");
    println!("cargo:rerun-if-changed=resources/cef/v8_context_snapshot.bin");
    println!("cargo:rerun-if-changed=resources/cef/libcef.dll");

    if env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("linux") {
        println!("cargo:rustc-link-arg-bins=-Wl,-rpath,$ORIGIN");
    }

    println!("cargo:rerun-if-changed=Cargo.toml");
    println!("cargo:rerun-if-changed=resources/kute.exe.manifest");
    println!("cargo:rerun-if-changed=resources/comctl6.manifest");
    println!("cargo:rerun-if-changed=resources/kute-manifest.rc");
    println!("cargo:rerun-if-changed=resources/client.rc");
    println!("cargo:rerun-if-changed=resources/version_resource.rs");
    println!("cargo:rerun-if-changed=resources/kute.ico");
    println!("cargo:rerun-if-changed=resources/installer_script.wxs");
    println!("cargo:rerun-if-changed=target/bundle.js");
}
