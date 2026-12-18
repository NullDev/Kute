use crate::{
    debug_print,
    modules::{blocklist, sites},
    utils,
};
use base64::{Engine, engine::general_purpose::STANDARD};
use std::{
    collections::HashSet,
    fs,
    io::Read,
    path::{Path, PathBuf},
    sync::{LazyLock, Mutex},
    time::Duration,
};
use ureq::ResponseExt;

const FOLDER: &str = "site-icons";
const MAX_AGE: Duration = Duration::from_secs(14 * 24 * 60 * 60);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(6);
const MAX_PAGE_BYTES: u64 = 1024 * 1024;
const MAX_ICON_BYTES: u64 = 256 * 1024;
const MAX_CANDIDATES: usize = 4;
const WORKERS: usize = 4;
const WANTED_SIZE: u32 = 128;
const TOUCH_ICON_SIZE: u32 = 180;
const VECTOR_SIZE: u32 = 40;
const UNKNOWN_SIZE: u32 = 32;

static TRIED: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(|| Mutex::new(HashSet::new()));

fn file_name(host: &str) -> String {
    host.chars()
        .map(|c| if c.is_ascii_alphanumeric() || matches!(c, '.' | '-') { c } else { '_' })
        .collect()
}

fn mime_of(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG") {
        return Some("image/png");
    }
    if bytes.starts_with(&[0, 0, 1, 0]) {
        return Some("image/x-icon");
    }
    if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        return Some("image/jpeg");
    }
    if bytes.starts_with(b"GIF8") {
        return Some("image/gif");
    }
    if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        return Some("image/webp");
    }
    let start = String::from_utf8_lossy(&bytes[..bytes.len().min(1024)]).to_ascii_lowercase();
    let start = start.trim_start_matches('\u{feff}').trim_start();
    let vector = start.starts_with("<svg")
        || ((start.starts_with("<?xml") || start.starts_with("<!--") || start.starts_with("<!doctype svg")) && start.contains("<svg"));
    vector.then_some("image/svg+xml")
}

fn attributes(tag: &str) -> Vec<(String, String)> {
    let mut found = Vec::new();
    let mut rest = tag;
    loop {
        rest = rest.trim_start_matches(|c: char| c.is_ascii_whitespace() || c == '/');
        if rest.is_empty() || rest.starts_with('>') {
            return found;
        }
        let end = rest.find(|c: char| c.is_ascii_whitespace() || matches!(c, '=' | '>' | '/')).unwrap_or(rest.len());
        let name = rest[..end].to_ascii_lowercase();
        rest = rest[end..].trim_start();
        let Some(after) = rest.strip_prefix('=') else {
            if end == 0 {
                return found;
            }
            found.push((name, String::new()));
            continue;
        };
        let after = after.trim_start();
        let (value, left) = match after.chars().next() {
            Some(quote @ ('"' | '\'')) => after[1..].split_once(quote).unwrap_or((&after[1..], "")),
            _ => after.split_at(after.find(|c: char| c.is_ascii_whitespace() || c == '>').unwrap_or(after.len())),
        };
        found.push((name, value.replace("&amp;", "&")));
        rest = left;
    }
}

fn tags<'a>(html: &'a str, lower: &'a str, name: &'a str) -> impl Iterator<Item = Vec<(String, String)>> + 'a {
    lower.match_indices(name).filter_map(move |(at, _)| {
        let tag = &html[at + name.len()..];
        tag.starts_with(|c: char| c.is_ascii_whitespace()).then(|| attributes(tag))
    })
}

fn value_of<'a>(attributes: &'a [(String, String)], name: &str) -> &'a str {
    attributes.iter().find(|(key, _)| key == name).map_or("", |(_, value)| value)
}

fn icon_size(rel: &str, sizes: &str, kind: &str, href: &str) -> u32 {
    let path = href.split(['?', '#']).next().unwrap_or_default().to_ascii_lowercase();
    if kind.contains("svg") || path.ends_with(".svg") {
        return VECTOR_SIZE;
    }
    let largest = sizes
        .to_ascii_lowercase()
        .split_ascii_whitespace()
        .filter_map(|size| size.split_once('x')?.0.parse().ok())
        .max();
    largest.unwrap_or(if rel.contains("apple") { TOUCH_ICON_SIZE } else { UNKNOWN_SIZE })
}

fn candidates(html: &str) -> Vec<String> {
    let lower = html.to_ascii_lowercase();
    let mut icons: Vec<(u32, String)> = tags(html, &lower, "<link")
        .filter_map(|link| {
            let rel = value_of(&link, "rel").to_ascii_lowercase();
            let is_icon = rel
                .split_ascii_whitespace()
                .any(|word| matches!(word, "icon" | "apple-touch-icon" | "apple-touch-icon-precomposed"));
            let href = value_of(&link, "href").trim();
            (is_icon && !href.is_empty()).then(|| (icon_size(&rel, value_of(&link, "sizes"), value_of(&link, "type"), href), href.to_string()))
        })
        .collect();
    icons.sort_by_key(|(size, _)| if *size >= WANTED_SIZE { (0, *size) } else { (1, WANTED_SIZE - size) });
    let mut seen = HashSet::new();
    icons
        .into_iter()
        .map(|(_, href)| href)
        .filter(|href| seen.insert(href.clone()))
        .take(MAX_CANDIDATES)
        .collect()
}

fn base_of(html: &str) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    tags(html, &lower, "<base")
        .map(|base| value_of(&base, "href").to_string())
        .find(|href| !href.is_empty())
}

fn resolve(base: &str, href: &str) -> Option<String> {
    let href = href.split('#').next()?.trim();
    let (scheme, rest) = base.split_once("://")?;
    let (authority, path) = rest.split_at(rest.find(['/', '?', '#']).unwrap_or(rest.len()));
    let joined = if href.starts_with("https://") || href.starts_with("http://") {
        href.to_string()
    } else if href.starts_with("//") {
        format!("{scheme}:{href}")
    } else if href.split(['/', '?']).next()?.contains(':') {
        return None;
    } else {
        let path = path.split(['?', '#']).next().unwrap_or_default();
        let folder = if href.starts_with('/') {
            ""
        } else {
            path.rfind('/').map_or("/", |end| &path[..=end])
        };
        let full = format!("{folder}{href}");
        let (path, query) = full.split_at(full.find('?').unwrap_or(full.len()));
        let mut parts: Vec<&str> = Vec::new();
        for part in path.split('/').skip(1) {
            match part {
                "." => {}
                ".." => {
                    parts.pop();
                }
                _ => parts.push(part),
            }
        }
        format!("{scheme}://{authority}/{}{query}", parts.join("/"))
    };
    let url = joined.replace(' ', "%20");
    sites::valid_url(&url).then_some(url)
}

fn inline_icon(href: &str) -> Option<Vec<u8>> {
    let (_, data) = href.strip_prefix("data:image/")?.split_once(";base64,")?;
    STANDARD.decode(data.trim()).ok()
}

fn get(agent: &ureq::Agent, url: &str, limit: u64) -> Option<(String, Vec<u8>)> {
    if blocklist::is_blocked(url) {
        return None;
    }
    let response = agent.get(url).call().ok()?;
    let end = response.get_uri().to_string();
    let mut bytes = Vec::new();
    response.into_body().into_reader().take(limit).read_to_end(&mut bytes).ok()?;
    Some((end, bytes))
}

fn find_icon(agent: &ureq::Agent, page: &str) -> Option<Vec<u8>> {
    let (page, html) = get(agent, page, MAX_PAGE_BYTES).unwrap_or_else(|| (page.to_string(), Vec::new()));
    let html = String::from_utf8_lossy(&html);
    let base = base_of(&html).and_then(|base| resolve(&page, &base)).unwrap_or_else(|| page.clone());
    let declared = candidates(&html).into_iter().map(|href| (base.clone(), href));
    declared.chain([(page, "/favicon.ico".to_string())]).find_map(|(base, href)| {
        let bytes = inline_icon(&href).or_else(|| Some(get(agent, &resolve(&base, &href)?, MAX_ICON_BYTES + 1)?.1))?;
        (bytes.len() as u64 <= MAX_ICON_BYTES && mime_of(&bytes).is_some()).then_some(bytes)
    })
}

fn agent() -> ureq::Agent {
    let system = if cfg!(windows) {
        "Windows NT 10.0; Win64; x64"
    } else if cfg!(target_os = "macos") {
        "Macintosh; Intel Mac OS X 10_15_7"
    } else {
        "X11; Linux x86_64"
    };
    ureq::Agent::config_builder()
        .timeout_global(Some(REQUEST_TIMEOUT))
        .user_agent(format!(
            "Mozilla/5.0 ({system}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/{}.0.0.0 Safari/537.36",
            cef::sys::CHROME_VERSION_MAJOR
        ))
        .build()
        .into()
}

fn is_old(file: &Path) -> bool {
    let age = fs::metadata(file).and_then(|meta| meta.modified()).ok().and_then(|time| time.elapsed().ok());
    age.is_some_and(|age| age > MAX_AGE)
}

fn forget_removed(folder: &Path, pages: &[(String, String)]) {
    let known: HashSet<String> = pages.iter().map(|(host, _)| file_name(host)).collect();
    for entry in fs::read_dir(folder).into_iter().flatten().flatten() {
        if !known.contains(entry.file_name().to_string_lossy().as_ref()) {
            fs::remove_file(entry.path()).ok();
        }
    }
    TRIED.lock().unwrap().retain(|host| pages.iter().any(|(known, _)| known == host));
}

fn show(browser_id: i32, host: &str, bytes: &[u8]) {
    if let Some(mime) = mime_of(bytes) {
        sites::show_icon(browser_id, host, format!("data:{mime};base64,{}", STANDARD.encode(bytes)));
    }
}

struct Missing {
    host: String,
    page: String,
    file: PathBuf,
    shown: bool,
}

fn fetch_missing(browser_id: i32, missing: Vec<Missing>) {
    let agent = agent();
    let workers = missing.len().min(WORKERS);
    let queue = Mutex::new(missing.into_iter());
    std::thread::scope(|scope| {
        for _ in 0..workers {
            scope.spawn(|| {
                loop {
                    let Some(site) = queue.lock().unwrap().next() else { return };
                    let icon = find_icon(&agent, &site.page);
                    debug_print!(
                        "site icons: {} {}",
                        site.host,
                        icon.as_ref().map_or("none".to_string(), |icon| format!("{} bytes", icon.len()))
                    );
                    let Some(icon) = icon else { continue };
                    fs::write(&site.file, &icon).ok();
                    if !site.shown {
                        show(browser_id, &site.host, &icon);
                    }
                }
            });
        }
    });
}

pub fn request(browser_id: i32) {
    let pages = sites::icon_pages();
    std::thread::spawn(move || {
        let folder = utils::settings_dir().join(FOLDER);
        fs::create_dir_all(&folder).ok();
        forget_removed(&folder, &pages);
        let mut missing = Vec::new();
        for (host, page) in pages {
            let file = folder.join(file_name(&host));
            let stored = fs::read(&file).ok().filter(|bytes| mime_of(bytes).is_some());
            if let Some(bytes) = &stored {
                show(browser_id, &host, bytes);
            }
            if (stored.is_none() || is_old(&file)) && TRIED.lock().unwrap().insert(host.clone()) {
                missing.push(Missing {
                    host,
                    page,
                    file,
                    shown: stored.is_some(),
                });
            }
        }
        if !missing.is_empty() {
            fetch_missing(browser_id, missing);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn best_icon_comes_first() {
        let krunker = r#"<link rel="shortcut icon" type="image/png" href="./img/favicon.png"><link rel="stylesheet" href="./css/material-icons.css">
            <link rel="apple-touch-icon" sizes="60x60" href="./img/pwa/icon60x60.png"><link rel="apple-touch-icon" sizes="196x196" href="./img/pwa/icon196x196.png">
            <link rel="apple-touch-icon" sizes="1024x1024" href="./img/pwa/icon1024x1024.png"><link rel="icon" type="image/png" href="./img/pwa/icon32x32.png">"#;
        assert_eq!(
            candidates(krunker),
            [
                "./img/pwa/icon196x196.png",
                "./img/pwa/icon1024x1024.png",
                "./img/pwa/icon60x60.png",
                "./img/favicon.png"
            ]
        );
        let protox = r#"<link href="/favicon.ico" rel="shortcut icon"><link href="/favicon-16x16.png" rel="icon" sizes="16x16" type="image/png">
            <link href="/favicon.svg" rel="icon" type="image/svg+xml"><link href="/apple-touch-icon.png" rel="apple-touch-icon" sizes="180x180">"#;
        assert_eq!(
            candidates(protox),
            ["/apple-touch-icon.png", "/favicon.svg", "/favicon.ico", "/favicon-16x16.png"]
        );
    }

    #[test]
    fn link_tags_in_every_shape() {
        assert_eq!(candidates("<LINK\n  REL='Icon'\n  HREF='/a.png?x=1&amp;y=2'\n/>"), ["/a.png?x=1&y=2"]);
        assert_eq!(candidates("<link rel=icon href=/a.png><link rel=icon href=/a.png>"), ["/a.png"]);
        assert_eq!(candidates("<link data-a=\"1>2\" rel=\"icon\" crossorigin href=\"b.ico\">"), ["b.ico"]);
        assert!(candidates("<link rel=\"mask-icon\" href=\"/m.svg\"><link rel=\"icon\"><linkicon rel=icon href=x>").is_empty());
        assert!(candidates("<link rel=\"icon\" href=\"unfinished").len() <= 1);
        assert!(candidates("<link = = \"'>< link <link").is_empty());
        assert!(candidates("<link rel=\"icon\" \u{e4}=\u{f6} href=\"\u{fc}.png").len() <= 1);
    }

    #[test]
    fn addresses_are_resolved() {
        let page = "https://example.com/games/one?x=/y/#z";
        for (href, url) in [
            ("./img/a.png", "https://example.com/games/img/a.png"),
            ("../a.png?v=2", "https://example.com/a.png?v=2"),
            ("../../../a.png", "https://example.com/a.png"),
            ("/a b.png", "https://example.com/a%20b.png"),
            ("//cdn.example.com/a.png", "https://cdn.example.com/a.png"),
            ("http://example.org/a.png", "http://example.org/a.png"),
        ] {
            assert_eq!(resolve(page, href).as_deref(), Some(url));
        }
        assert_eq!(resolve("https://example.com", "a.png").as_deref(), Some("https://example.com/a.png"));
        assert_eq!(
            resolve("https://example.com:8080/x", "/a.png").as_deref(),
            Some("https://example.com:8080/a.png")
        );
        assert_eq!(resolve(page, "javascript:alert(1)"), None);
        assert_eq!(resolve(page, "file:///C:/a.png"), None);
        assert_eq!(base_of("<head><base target=_blank><base href=\"/static/\">").as_deref(), Some("/static/"));
    }

    #[test]
    fn only_images_count() {
        assert_eq!(mime_of(b"\x89PNG\r\n\x1a\n"), Some("image/png"));
        assert_eq!(mime_of(&[0, 0, 1, 0, 3, 0]), Some("image/x-icon"));
        assert_eq!(mime_of(b"RIFF\x10\0\0\0WEBPVP8 "), Some("image/webp"));
        assert_eq!(mime_of(b"<?xml version=\"1.0\"?>\n<svg xmlns"), Some("image/svg+xml"));
        assert_eq!(mime_of(b"\n<svg viewBox"), Some("image/svg+xml"));
        assert_eq!(mime_of(b"<!DOCTYPE html><html><body><svg></svg>"), None);
        assert_eq!(mime_of(b""), None);
        assert_eq!(inline_icon("data:image/gif;base64,R0lGODdh").as_deref().and_then(mime_of), Some("image/gif"));
        assert_eq!(inline_icon("data:text/html;base64,R0lGODdh"), None);
    }

    #[test]
    fn file_names_are_plain() {
        assert_eq!(file_name("protox.io"), "protox.io");
        assert_eq!(file_name("[::1]"), "___1_");
        assert_eq!(file_name("a/../b\\c"), "a_.._b_c");
    }
}
