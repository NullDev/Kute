import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const target = process.env.KUTE_MAC_TARGET ?? "aarch64-apple-darwin";
const profile = process.env.KUTE_BUILD ?? "release";
const buildDir = path.join(process.cwd(), "target", target, profile);
const appPath = path.resolve(process.env.KUTE_MAC_APP ?? path.join("target", "mac", "Kute.app"));
const appId = "lol.kute.Kute";
const appName = "Kute";
const frameworkName = "Chromium Embedded Framework.framework";
const overlayDir = path.join(process.cwd(), "resources", "cef-mac");
const appEntitlements = path.join(process.cwd(), "resources", "mac", "app-entitlements.plist");
const jitEntitlements = path.join(process.cwd(), "resources", "mac", "helper-jit-entitlements.plist");
const minimumSystem = "13.0";
const version = /^version = "([^"]+)"/m.exec(fs.readFileSync(path.join(process.cwd(), "Cargo.toml"), "utf8"))?.[1];
const helpers = [
    { suffix: "", id: "", jit: false },
    { suffix: " (Alerts)", id: ".alerts", jit: false },
    { suffix: " (GPU)", id: ".gpu", jit: true },
    { suffix: " (Plugin)", id: ".plugin", jit: false },
    { suffix: " (Renderer)", id: ".renderer", jit: true },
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
        const versioned = path.join(dir, "Versions", "A");
        return fs.existsSync(versioned) ? versioned : dir;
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
 * @param {string} frameworks
 * @return {string[][]}
 */
function codesignSteps(frameworks){
    const identity = process.env.KUTE_MAC_IDENTITY;
    const base = identity ? ["--force", "--timestamp", "--options", "runtime", "--sign", identity] : ["--force", "--sign", "-"];
    const withEntitlements = (/** @type {string} */ file) => (identity ? ["--entitlements", file] : []);
    const libraries = path.join(frameworks, frameworkName, "Libraries");
    return [
        ...fs.readdirSync(libraries).filter(file => file.endsWith(".dylib")).map(file => [...base, path.join(libraries, file)]),
        [...base, path.join(frameworks, frameworkName)],
        ...helpers.map(helper => [
            ...base,
            ...(helper.jit ? withEntitlements(jitEntitlements) : []),
            path.join(frameworks, `${appName} Helper${helper.suffix}.app`),
        ]),
        [...base, ...withEntitlements(appEntitlements), appPath],
    ];
}

/**
 * @return {string[][]}
 */
function rcodesignSteps(){
    const p12 = process.env.KUTE_MAC_P12;
    if (!p12) return [["sign", appPath]];
    const passwordFile = process.env.KUTE_MAC_P12_PASSWORD_FILE;
    if (!passwordFile) throw new Error("KUTE_MAC_P12 needs KUTE_MAC_P12_PASSWORD_FILE");
    const timestamp = process.env.KUTE_MAC_TIMESTAMP_URL;
    const team = process.env.KUTE_MAC_TEAM_ID;
    const nested = [
        `Contents/Frameworks/${frameworkName}`,
        ...helpers.map(helper => `Contents/Frameworks/${appName} Helper${helper.suffix}.app`),
    ];
    return [[
        "sign",
        "--p12-file", p12,
        "--p12-password-file", passwordFile,
        ...(timestamp ? ["--timestamp-url", timestamp] : []),
        ...(team ? ["--team-name", team] : []),
        "--code-signature-flags", "runtime",
        ...nested.flatMap(item => ["--code-signature-flags", `${item}:runtime`]),
        "--entitlements-xml-file", appEntitlements,
        ...helpers.filter(helper => helper.jit).flatMap(helper => [
            "--entitlements-xml-file",
            `Contents/Frameworks/${appName} Helper${helper.suffix}.app:${jitEntitlements}`,
        ]),
        appPath,
    ]];
}

/**
 * @return {string | null}
 */
function sign(){
    if (process.env.KUTE_MAC_SIGN === "0") return null;
    const onMac = process.platform === "darwin";
    const tool = process.env.KUTE_MAC_CODESIGN ?? (onMac ? "codesign" : "rcodesign");
    const withCertificate = Boolean(onMac ? process.env.KUTE_MAC_IDENTITY : process.env.KUTE_MAC_P12);
    const steps = onMac ? codesignSteps(path.join(appPath, "Contents", "Frameworks")) : rcodesignSteps();
    for (const args of steps){
        const result = spawnSync(tool, args, { stdio: ["ignore", "ignore", "pipe"], encoding: "utf8" });
        if (result.error && /** @type {NodeJS.ErrnoException} */ (result.error).code === "ENOENT"){
            if (withCertificate) throw new Error(`${tool} not found`);
            console.warn(`${tool} not found, the app keeps the signatures of its linker. Set KUTE_MAC_CODESIGN to its path.`);
            return null;
        }
        if (result.status !== 0) throw new Error(`${tool} failed on ${args.at(-1)}: ${result.stderr || result.error}`);
    }
    return withCertificate ? "certificate, hardened runtime" : "ad-hoc, whole bundle";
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
    fs.cpSync(source, path.join(frameworks, frameworkName), { recursive: true, dereference: true });
    const stockOnly = Boolean(process.env.KUTE_MAC_FRAMEWORK) || process.env.KUTE_MAC_STOCK === "1";
    const patched = stockOnly ? [] : overlay(overlayDir, path.join(frameworks, frameworkName));
    for (const helper of helpers){
        const name = `${appName} Helper${helper.suffix}`;
        writeApp(path.join(frameworks, `${name}.app`), name, `${appId}.helper${helper.id}`, binary, true);
    }
    const signed = sign();

    console.log(`Wrote ${appPath} (${Math.round(sizeOf(appPath) / 1048576)} MB)`);
    console.log(`  framework: ${source}${patched.length ? `, ${patched.length} files from resources/cef-mac` : ""}`);
    console.log(`  signature: ${signed ?? "linker only"}`);
}
catch (error){
    console.error("cannot build Kute.app", error);
    process.exitCode = 1;
}
