import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const target = process.env.KUTE_MAC_TARGET ?? "aarch64-apple-darwin";
const profile = process.env.KUTE_BUILD ?? "release";
const buildDir = path.join(process.cwd(), "target", target, profile);
const appPath = path.join(process.cwd(), "target", "mac", "Kute.app");
const appId = "lol.kute.Kute";
const appName = "Kute";
const frameworkName = "Chromium Embedded Framework.framework";
const overlayDir = path.join(process.cwd(), "resources", "cef-mac");
const minimumSystem = "13.0";
const version = /^version = "([^"]+)"/m.exec(fs.readFileSync(path.join(process.cwd(), "Cargo.toml"), "utf8"))?.[1];
const helpers = [
    { suffix: "", id: "" },
    { suffix: " (Alerts)", id: ".alerts" },
    { suffix: " (GPU)", id: ".gpu" },
    { suffix: " (Plugin)", id: ".plugin" },
    { suffix: " (Renderer)", id: ".renderer" },
];

/**
 * @param {string} text
 * @return {string}
 */
function escapeXml(text){
    return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/**
 * @param {unknown} value
 * @param {string} indent
 * @return {string}
 */
function plistValue(value, indent){
    if (typeof value === "boolean") return `${indent}<${value}/>\n`;
    if (typeof value === "string") return `${indent}<string>${escapeXml(value)}</string>\n`;
    const entries = Object.entries(/** @type {Record<string, unknown>} */ (value))
        .map(([key, entry]) => `${indent}\t<key>${escapeXml(key)}</key>\n${plistValue(entry, `${indent}\t`)}`)
        .join("");
    return `${indent}<dict>\n${entries}${indent}</dict>\n`;
}

/**
 * @param {Record<string, unknown>} entries
 * @return {string}
 */
function plist(entries){
    return "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n"
        + "<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n"
        + `<plist version="1.0">\n${plistValue(entries, "")}</plist>\n`;
}

/**
 * @param {string} executable
 * @param {string} identifier
 * @param {boolean} helper
 * @return {string}
 */
function infoPlist(executable, identifier, helper){
    return plist({
        CFBundleDevelopmentRegion: "en",
        CFBundleDisplayName: helper ? executable : appName,
        CFBundleExecutable: executable,
        CFBundleIdentifier: identifier,
        CFBundleInfoDictionaryVersion: "6.0",
        CFBundleName: helper ? executable : appName,
        CFBundlePackageType: "APPL",
        CFBundleShortVersionString: version,
        CFBundleSignature: "????",
        CFBundleVersion: version,
        ...(helper ? { LSUIElement: "1" } : {
            CFBundleIconFile: "kute.icns",
            LSApplicationCategoryType: "public.app-category.action-games",
            NSHighResolutionCapable: true,
            NSPrincipalClass: "NSApplication",
        }),
        LSEnvironment: { MallocNanoZone: "0" },
        LSFileQuarantineEnabled: true,
        LSMinimumSystemVersion: minimumSystem,
        NSBluetoothAlwaysUsageDescription: "A website asked for Bluetooth.",
        NSCameraUsageDescription: "A website asked for the camera.",
        NSMicrophoneUsageDescription: "A website asked for the microphone.",
        NSSupportsAutomaticGraphicsSwitching: true,
    });
}

/**
 * @param {string} dir
 * @param {number} depth
 * @return {string | null}
 */
function findFramework(dir, depth){
    if (depth < 0 || !fs.existsSync(dir)) return null;
    const entries = fs.readdirSync(dir, { withFileTypes: true }).filter(entry => entry.isDirectory());
    const hit = entries.find(entry => entry.name === frameworkName);
    if (hit) return path.join(dir, hit.name);
    for (const entry of entries){
        const found = findFramework(path.join(dir, entry.name), depth - 1);
        if (found) return found;
    }
    return null;
}

/**
 * @return {string}
 */
function frameworkSource(){
    const given = process.env.KUTE_MAC_FRAMEWORK;
    if (given){
        const dir = path.basename(given) === frameworkName ? given : path.join(given, frameworkName);
        if (!fs.existsSync(path.join(dir, "Chromium Embedded Framework"))) throw new Error(`no framework in ${given}`);
        return dir;
    }
    const stock = findFramework(path.join(buildDir, "build"), 5);
    if (!stock) throw new Error(`no ${frameworkName} under ${path.join(buildDir, "build")}, build the client first`);
    return stock;
}

/**
 * @param {string} file
 * @return {boolean}
 */
function isLfsPointer(file){
    const handle = fs.openSync(file, "r");
    const head = Buffer.alloc(40);
    const read = fs.readSync(handle, head, 0, head.length, 0);
    fs.closeSync(handle);
    return head.subarray(0, read).toString("latin1").startsWith("version https://git-lfs");
}

/**
 * @param {string} from
 * @param {string} to
 * @return {string[]}
 */
function overlay(from, to){
    /** @type {string[]} */
    const copied = [];
    if (!fs.existsSync(from)) return copied;
    for (const entry of fs.readdirSync(from, { withFileTypes: true, recursive: true })){
        if (!entry.isFile()) continue;
        const source = path.join(entry.parentPath, entry.name);
        const relative = path.relative(from, source);
        if (isLfsPointer(source)) throw new Error(`${relative} in resources/cef-mac is a git lfs pointer, run "git lfs pull"`);
        fs.mkdirSync(path.dirname(path.join(to, relative)), { recursive: true });
        fs.copyFileSync(source, path.join(to, relative));
        copied.push(relative);
    }
    return copied;
}

/**
 * @param {string} dir
 * @return {number}
 */
function sizeOf(dir){
    let total = 0;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true, recursive: true })){
        if (entry.isFile()) total += fs.statSync(path.join(entry.parentPath, entry.name)).size;
    }
    return total;
}

/**
 * @param {string} bundle
 * @param {string} executable
 * @param {string} identifier
 * @param {string} binary
 * @param {boolean} helper
 */
function writeApp(bundle, executable, identifier, binary, helper){
    const contents = path.join(bundle, "Contents");
    fs.mkdirSync(path.join(contents, "MacOS"), { recursive: true });
    fs.writeFileSync(path.join(contents, "Info.plist"), infoPlist(executable, identifier, helper));
    fs.writeFileSync(path.join(contents, "PkgInfo"), "APPL????");
    fs.copyFileSync(binary, path.join(contents, "MacOS", executable));
    fs.chmodSync(path.join(contents, "MacOS", executable), 0o755);
}

/**
 * @return {boolean}
 */
function sign(){
    if (process.env.KUTE_MAC_SIGN === "0") return false;
    const onMac = process.platform === "darwin";
    const tool = process.env.KUTE_MAC_CODESIGN ?? (onMac ? "codesign" : "rcodesign");
    const frameworks = path.join(appPath, "Contents", "Frameworks");
    const steps = onMac
        ? [
            ...fs.readdirSync(path.join(frameworks, frameworkName, "Libraries"))
                .filter(file => file.endsWith(".dylib"))
                .map(file => path.join(frameworks, frameworkName, "Libraries", file)),
            path.join(frameworks, frameworkName),
            ...helpers.map(helper => path.join(frameworks, `${appName} Helper${helper.suffix}.app`)),
            appPath,
        ].map(item => ["--force", "--sign", "-", item])
        : [["sign", appPath]];
    for (const args of steps){
        const result = spawnSync(tool, args, { stdio: ["ignore", "ignore", "pipe"], encoding: "utf8" });
        if (result.error && /** @type {NodeJS.ErrnoException} */ (result.error).code === "ENOENT"){
            console.warn(`${tool} not found, the app keeps the signatures of its linker. Set KUTE_MAC_CODESIGN to its path.`);
            return false;
        }
        if (result.status !== 0) throw new Error(`${tool} ${args.join(" ")} failed: ${result.stderr || result.error}`);
    }
    return true;
}

try {
    if (!version) throw new Error("no version in Cargo.toml");
    const binary = path.join(buildDir, "kute");
    if (!fs.existsSync(binary)) throw new Error(`${binary} is missing, build the client for ${target} first`);
    const source = frameworkSource();

    fs.rmSync(appPath, { recursive: true, force: true });
    const frameworks = path.join(appPath, "Contents", "Frameworks");
    writeApp(appPath, appName, appId, binary, false);
    fs.mkdirSync(path.join(appPath, "Contents", "Resources"), { recursive: true });
    fs.copyFileSync(path.join(process.cwd(), "resources", "kute.icns"), path.join(appPath, "Contents", "Resources", "kute.icns"));
    fs.cpSync(source, path.join(frameworks, frameworkName), { recursive: true, verbatimSymlinks: true });
    const patched = process.env.KUTE_MAC_FRAMEWORK ? [] : overlay(overlayDir, path.join(frameworks, frameworkName));
    for (const helper of helpers){
        const name = `${appName} Helper${helper.suffix}`;
        writeApp(path.join(frameworks, `${name}.app`), name, `${appId}.helper${helper.id}`, binary, true);
    }
    const signed = sign();

    console.log(`Wrote ${appPath} (${Math.round(sizeOf(appPath) / 1048576)} MB)`);
    console.log(`  framework: ${source}${patched.length ? `, ${patched.length} files from resources/cef-mac` : ""}`);
    console.log(`  signature: ${signed ? "ad-hoc, whole bundle" : "linker only"}`);
}
catch (error){
    console.error("cannot build Kute.app", error);
    process.exitCode = 1;
}
