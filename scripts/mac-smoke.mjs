import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const label = process.argv[2] ?? "run";
const app = path.resolve(process.argv[3] ?? path.join("target", "mac", "Kute.app"));
const out = path.resolve("target", "mac", "smoke", label);
const port = Number(process.env.KUTE_DEBUG_PORT ?? 13222);
const seconds = Number(process.env.KUTE_SMOKE_SECONDS ?? 40);
const url = process.env.KUTE_SMOKE_URL ?? "https://krunker.io/";
const extraArgs = (process.env.KUTE_SMOKE_ARGS ?? "").split(" ").filter(Boolean);
const settingsDir = path.join(os.homedir(), "Library", "Application Support", "Kute");
const crashDir = path.join(os.homedir(), "Library", "Logs", "DiagnosticReports");
const binary = path.join(app, "Contents", "MacOS", "Kute");
const pageFacts = `JSON.stringify({
    href: location.href,
    title: document.title,
    readyState: document.readyState,
    bridge: typeof window.chrome?.webview?.postMessage,
    userAgent: navigator.userAgent,
    canvases: document.querySelectorAll("canvas").length,
    ids: ["uiBase", "menuHolder", "menuWindow", "instructionHolder", "gameUI", "mainLogo"].filter(id => document.getElementById(id)),
    width: innerWidth,
    height: innerHeight,
    pixelRatio: devicePixelRatio,
})`;

/** @type {{ name: string, state: "ok" | "FAIL" | "info", detail: string }[]} */
const checks = [];

/**
 * @param {string} name
 * @param {boolean | null} ok
 * @param {unknown} [detail]
 * @return {boolean}
 */
function check(name, ok, detail = ""){
    /** @type {"ok" | "FAIL" | "info"} */
    let result = "info";
    if (ok !== null) result = ok ? "ok" : "FAIL";
    checks.push({ name, state: result, detail: String(detail) });
    console.log(`${result.padEnd(4)} ${name}${detail === "" ? "" : `: ${detail}`}`);
    return ok === true;
}

/**
 * @param {number} ms
 * @return {Promise<void>}
 */
function sleep(ms){
    return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * @param {string} command
 * @param {string[]} args
 * @return {{ status: number | null, text: string }}
 */
function run(command, args){
    const result = spawnSync(command, args, { encoding: "utf8" });
    return { status: result.error ? null : result.status, text: `${result.stdout ?? ""}${result.stderr ?? ""}`.trim() };
}

/**
 * @param {string} pathname
 * @return {Promise<any>}
 */
async function getJson(pathname){
    for (const host of ["127.0.0.1", "[::1]"]){
        try {
            const response = await fetch(`http://${host}:${port}${pathname}`, { signal: AbortSignal.timeout(2000) });
            if (response.ok) return await response.json();
        }
        catch {
            continue;
        }
    }
    return null;
}

/**
 * @param {string} socketUrl
 * @param {{ method: string, params?: Record<string, unknown> }[]} calls
 * @return {Promise<any[]>}
 */
function cdp(socketUrl, calls){
    return new Promise(resolve => {
        /** @type {any[]} */
        const results = calls.map(() => null);
        const socket = new WebSocket(socketUrl);
        let waiting = calls.length;
        let done = false;
        const finish = () => {
            if (done) return;
            done = true;
            socket.close();
            resolve(results);
        };
        setTimeout(finish, 20000);
        socket.addEventListener("open", () => {
            calls.forEach((call, index) => socket.send(JSON.stringify({ id: index + 1, ...call })));
        });
        socket.addEventListener("message", event => {
            const message = JSON.parse(String(event.data));
            if (!message.id) return;
            results[message.id - 1] = message.result ?? { error: message.error };
            waiting -= 1;
            if (waiting === 0) finish();
        });
        socket.addEventListener("error", finish);
        socket.addEventListener("close", finish);
    });
}

/**
 * @return {string[]}
 */
function processes(){
    return run("ps", ["-axo", "pid=,ppid=,rss=,command="]).text
        .split("\n")
        .filter(line => line.includes(app))
        .map(line => line.trim().replace(app, "Kute.app"));
}

/**
 * @param {number} since
 * @return {string[]}
 */
function crashReports(since){
    if (!fs.existsSync(crashDir)) return [];
    return fs.readdirSync(crashDir)
        .filter(name => name.includes("Kute") && fs.statSync(path.join(crashDir, name)).mtimeMs >= since);
}

/**
 * @param {string} text
 * @param {RegExp} pattern
 * @return {string[]}
 */
function linesWith(text, pattern){
    return text.split("\n").filter(line => pattern.test(line)).map(line => line.trim().slice(0, 300));
}

if (!fs.existsSync(binary)){
    console.error(`${binary} is missing, bundle the app first (bun macapp.js)`);
    process.exit(1);
}

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
if (process.env.KUTE_SMOKE_FRESH === "1") fs.rmSync(settingsDir, { recursive: true, force: true });

const system = {
    os: run("sw_vers", ["-productVersion"]).text,
    arch: os.arch(),
    cpu: run("sysctl", ["-n", "machdep.cpu.brand_string"]).text,
    model: run("sysctl", ["-n", "hw.model"]).text,
    memoryGb: Math.round(os.totalmem() / 1073741824),
};
console.log(`${label}: ${app} on macOS ${system.os} ${system.arch}, ${system.cpu}, ${system.model}`);
if (extraArgs.length) check("extra arguments", null, extraArgs.join(" "));
run("screencapture", ["-x", path.join(out, "desktop-before.png")]);

const signature = run("codesign", ["--verify", "--deep", "--strict", "--verbose=2", app]);
check("codesign accepts the bundle (--verify --deep --strict)", signature.status === 0, signature.text.split("\n").slice(-2).join(" | "));
const linked = run("otool", ["-L", binary]);
check("libraries the main executable links", null, linked.text.split("\n").slice(1).map(line => line.trim().split(" ")[0]).join(", "));

const started = Date.now();
const logPath = path.join(out, "host.log");
const logFile = fs.openSync(logPath, "w");
const child = spawn(binary, [`--kute-open=${url}`, "--remote-allow-origins=*", ...extraArgs], {
    env: { ...process.env, KUTE_DEBUG_PORT: String(port), KUTE_API_URL: "http://127.0.0.1:3030/api" },
    stdio: ["ignore", logFile, logFile],
});
/** @type {{ code: number | null, signal: string | null, afterMs: number }[]} */
const exits = [];
child.on("exit", (code, signal) => {
    exits.push({ code, signal, afterMs: Date.now() - started });
});
const exitOf = () => exits.at(0) ?? null;
child.on("error", error => {
    console.error("cannot start", error);
});

/** @type {any} */
let version = null;
for (let waited = 0; waited < 60 && !version && !exitOf(); waited++){
    await sleep(1000);
    version = await getJson("/json/version");
}
const portAnswered = check("DevTools port answers", Boolean(version), version ? `${version.Browser} after ${Math.round((Date.now() - started) / 1000)} s` : "no answer in 60 s");

/** @type {any[]} */
let targets = [];
/** @type {any} */
let page = null;
/** @type {any} */
let gpu = null;
if (portAnswered){
    await sleep(seconds * 1000);
    targets = (await getJson("/json/list")) ?? [];
    const target = targets.find(entry => entry.type === "page" && !String(entry.url).startsWith("devtools://"));
    check("page target exists", Boolean(target), target ? `${target.url} "${target.title}"` : `${targets.length} targets`);
    if (target){
        const [facts, shot] = await cdp(target.webSocketDebuggerUrl, [
            { method: "Runtime.evaluate", params: { expression: pageFacts, returnByValue: true } },
            { method: "Page.captureScreenshot", params: { format: "png" } },
        ]);
        try {
            page = JSON.parse(facts?.result?.value);
        }
        catch {
            page = null;
        }
        check("page answers over DevTools", Boolean(page), page ? `${page.readyState}, ${page.width}x${page.height} at ${page.pixelRatio}x, ${page.canvases} canvas, ids ${page.ids.join(" ") || "none"}` : JSON.stringify(facts));
        if (page){
            check("page is on the game's site", new URL(page.href).hostname.endsWith("krunker.io"), `${page.href} "${page.title}"`);
            check("bridge exists in the page (chrome.webview.postMessage)", page.bridge === "function", page.bridge);
            check("user agent", null, page.userAgent);
        }
        if (shot?.data) fs.writeFileSync(path.join(out, "page.png"), Buffer.from(shot.data, "base64"));
        check("page screenshot", Boolean(shot?.data), shot?.data ? "page.png" : JSON.stringify(shot));
    }
    if (version.webSocketDebuggerUrl){
        const [info] = await cdp(version.webSocketDebuggerUrl, [{ method: "SystemInfo.getInfo" }]);
        gpu = info?.gpu ? { devices: info.gpu.devices, featureStatus: info.gpu.featureStatus, model: info.modelName } : info;
        const device = info?.gpu?.devices?.[0];
        check("graphics as Chromium sees it", null, device ? `${device.vendorString} ${device.deviceString}, webgl ${info.gpu.featureStatus?.webgl}, webgl2 ${info.gpu.featureStatus?.webgl2}, compositing ${info.gpu.featureStatus?.gpu_compositing}` : JSON.stringify(info));
    }
}

const desktop = run("screencapture", ["-x", path.join(out, "desktop.png")]);
check("desktop screenshot", null, desktop.status === 0 ? "desktop.png" : desktop.text);

const running = processes();
fs.writeFileSync(path.join(out, "processes.txt"), `${running.join("\n")}\n`);
const early = exitOf();
check("main process is still running", !early, early ? `gone after ${early.afterMs} ms, code ${early.code}, signal ${early.signal}` : `${running.length} processes`);
const gpuProcess = running.find(line => line.includes("--type=gpu-process"));
const gpuFlags = (gpuProcess ?? "").split(" ").filter(part => /^--(use-gl|use-angle|enable-unsafe-swiftshader)/.test(part));
check("GPU process is running", Boolean(gpuProcess), gpuProcess ? `${/Kute Helper[^/]*\.app/.exec(gpuProcess)?.[0]} ${gpuFlags.join(" ")}` : "");
check("renderer process is running", running.some(line => line.includes("--type=renderer")), `${running.filter(line => line.includes("--type=renderer")).length}`);

if (!early && version?.webSocketDebuggerUrl){
    await cdp(version.webSocketDebuggerUrl, [{ method: "Browser.close" }]);
    for (let waited = 0; waited < 10 && !exitOf(); waited++) await sleep(1000);
    const closed = exitOf();
    check("closes by itself after Browser.close", null, closed ? `yes, code ${closed.code}` : "no, killed");
}
if (!exitOf()) child.kill("SIGTERM");
await sleep(2000);
run("pkill", ["-9", "-f", app]);
await sleep(3000);
fs.closeSync(logFile);

const log = fs.readFileSync(logPath, "utf8");
const unknownFlags = linesWith(log, /unrecognized flag/);
const ignoredFlags = linesWith(log, /remaining arguments were ignored/);
check("host log", null, `${log.split("\n").length} lines`);
check("page sent get-info to the host (the bundle ran)", /web message: get-info/.test(log), "");
check("V8 flags it does not know", null, unknownFlags.length ? [...new Set(unknownFlags)].join(" | ") : "none");
check("V8 dropped no flag after an unknown one", ignoredFlags.length === 0, [...new Set(ignoredFlags)].join(" | "));
check("message loop ended in the log", null, /main: message loop ended/.test(log) ? "yes" : "no");

const crashes = crashReports(started);
for (const name of crashes) fs.copyFileSync(path.join(crashDir, name), path.join(out, name));
check("no crash report written", crashes.length === 0, crashes.join(", "));

const failed = checks.filter(entry => entry.state === "FAIL");
const report = { label, app, system, seconds, version, targets, page, gpu, processes: running, exit: exitOf(), crashes, checks };
fs.writeFileSync(path.join(out, "report.json"), `${JSON.stringify(report, null, 4)}\n`);
fs.writeFileSync(path.join(out, "report.md"), [
    `### ${label}: ${failed.length ? `${failed.length} of ${checks.length} checks FAILED` : `all ${checks.length} checks passed`}`,
    "",
    `macOS ${system.os} ${system.arch}, ${system.cpu}, ${system.model}, ${system.memoryGb} GB`,
    "",
    "| | check | detail |",
    "|---|---|---|",
    ...checks.map(entry => `| ${entry.state} | ${entry.name} | ${entry.detail.replaceAll("|", "\\|").slice(0, 400)} |`),
    "",
].join("\n"));
console.log(`${label}: ${failed.length} failed, report in ${out}`);
process.exit(failed.length ? 1 : 0);
