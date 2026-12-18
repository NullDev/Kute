import fs from "node:fs";
import os from "node:os";
import http from "node:http";
import path from "node:path";
import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";

const testApp = path.resolve(process.argv[2] ?? path.join("target", "mac", "update-test", "Kute.app"));
const image = path.resolve(process.argv[3] ?? path.join("target", "mac", "kute-silicon-macos.dmg"));
const releaseApp = path.resolve(process.argv[4] ?? path.join("target", "mac", "Kute.app"));
const out = path.resolve("target", "mac", "smoke", "update");
const port = Number(process.env.KUTE_DEBUG_PORT ?? 13222);
const serverPort = Number(process.env.KUTE_UPDATE_TEST_PORT ?? 14555);
const assetName = "kute-silicon-macos.dmg";
const fakeVersion = "99.0.0";
const settingsDir = path.join(os.homedir(), "Library", "Application Support", "Kute");
const work = fs.realpathSync(fs.mkdtempSync(path.join(os.homedir(), "kute-update-test-")));
const installDir = path.join(work, "Applications");
const installed = path.join(installDir, "Kute.app");
const installedBinary = path.join(installed, "Contents", "MacOS", "Kute");
const stageDir = path.join(installDir, ".kute-update.noindex");
const mountDir = path.join(settingsDir, "update", "mount");
const gamePage = "https://krunker.io/";
const pageScript = path.join(settingsDir, "scripts", "kute-update-test.js");
const pageScriptSource = `(() => {
    const webview = window.chrome && window.chrome.webview;
    if (!webview) return;
    const restart = RESTART;
    let asked = false;
    let restarting = false;
    webview.addEventListener("message", event => {
        const update = event && event.data && event.data.update;
        if (!update) return;
        if (update.stage === "offer" && update.install && !asked){
            asked = true;
            webview.postMessage("update-install");
        }
        if (restart && update.stage === "ready" && !restarting){
            restarting = true;
            setTimeout(() => webview.postMessage("update-restart"), 12000);
        }
    });
    setInterval(() => webview.postMessage("update-state"), 1000);
})();
`;
const startedAt = Date.now();

/** @type {{ name: string, state: "ok" | "FAIL" | "info", detail: string }[]} */
const checks = [];
/** @type {Record<string, { file: string, size: number, sha256: string }>} */
const images = {};
const hashes = { release: "", test: "" };
let serving = "good";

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
    const result = spawnSync(command, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    return { status: result.error ? null : result.status, text: `${result.stdout ?? ""}${result.stderr ?? ""}`.trim() };
}

/**
 * @param {string} file
 * @return {string}
 */
function sha256(file){
    const hash = crypto.createHash("sha256");
    const handle = fs.openSync(file, "r");
    const buffer = Buffer.alloc(4 * 1024 * 1024);
    for (let read = fs.readSync(handle, buffer, 0, buffer.length, null); read > 0; read = fs.readSync(handle, buffer, 0, buffer.length, null)){
        hash.update(buffer.subarray(0, read));
    }
    fs.closeSync(handle);
    return hash.digest("hex");
}

/**
 * @param {string} name
 * @param {string} file
 */
function register(name, file){
    images[name] = { file, size: fs.statSync(file).size, sha256: sha256(file) };
}

/**
 * @param {string} name
 * @param {(app: string) => void} change
 * @return {boolean}
 */
function buildImage(name, change){
    const root = path.join(work, `image-${name}`);
    const copy = path.join(root, "Kute.app");
    fs.mkdirSync(root, { recursive: true });
    const copied = run("ditto", [releaseApp, copy]);
    if (copied.status !== 0) return check(`image "${name}" is built`, false, copied.text);
    change(copy);
    const file = path.join(work, `${name}.dmg`);
    let made = { status: /** @type {number | null} */ (1), text: "" };
    for (let attempt = 0; attempt < 3 && made.status !== 0; attempt++){
        made = run("hdiutil", ["create", "-volname", "Kute", "-srcfolder", root, "-ov", "-format", "UDRO", file]);
    }
    fs.rmSync(root, { recursive: true, force: true });
    if (made.status !== 0) return check(`image "${name}" is built`, false, made.text.split("\n").slice(-2).join(" | "));
    register(name, file);
    return true;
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
 * @param {string} method
 * @param {Record<string, unknown>} [params]
 * @param {number} [timeout]
 * @return {Promise<any>}
 */
function cdp(socketUrl, method, params = {}, timeout = 15000){
    return new Promise(resolve => {
        const socket = new WebSocket(socketUrl);
        let done = false;
        const finish = (/** @type {any} */ value) => {
            if (done) return;
            done = true;
            socket.close();
            resolve(value);
        };
        setTimeout(() => finish(null), timeout);
        socket.addEventListener("open", () => socket.send(JSON.stringify({ id: 1, method, params })));
        socket.addEventListener("message", event => {
            const message = JSON.parse(String(event.data));
            if (message.id === 1) finish(message.result ?? { error: message.error });
        });
        socket.addEventListener("error", () => finish(null));
        socket.addEventListener("close", () => finish(null));
    });
}

/**
 * @return {Promise<any>}
 */
async function pageTarget(){
    const targets = (await getJson("/json/list")) ?? [];
    return targets.find((/** @type {any} */ entry) => entry.type === "page" && String(entry.url).startsWith(gamePage)) ?? null;
}

/**
 * @param {string[]} stages
 * @param {number} seconds
 * @return {string}
 */
function stageWaiter(stages, seconds){
    return `new Promise(resolve => {
    const webview = window.chrome?.webview;
    if (!webview) return resolve("null");
    const wanted = ${JSON.stringify(stages)};
    let last = null;
    let timer = 0;
    const done = hit => {
        clearInterval(timer);
        webview.removeEventListener("message", onMessage);
        resolve(JSON.stringify({ hit, last }));
    };
    const onMessage = event => {
        const update = event?.data?.update;
        if (!update) return;
        last = update;
        if (wanted.includes(update.stage)) done(update);
    };
    webview.addEventListener("message", onMessage);
    webview.postMessage("update-state");
    timer = setInterval(() => webview.postMessage("update-state"), 1000);
    setTimeout(() => done(null), ${seconds * 1000});
})`;
}

/**
 * @param {string} message
 * @return {Promise<void>}
 */
async function post(message){
    const target = await pageTarget();
    if (target) await cdp(target.webSocketDebuggerUrl, "Runtime.evaluate", { expression: `window.chrome.webview.postMessage(${JSON.stringify(message)})` });
}

/**
 * @param {string[]} stages
 * @param {number} seconds
 * @return {Promise<any>}
 */
async function waitForStage(stages, seconds){
    const deadline = Date.now() + (seconds * 1000);
    /** @type {any} */
    let seen = null;
    while (Date.now() < deadline){
        const target = await pageTarget();
        if (!target){
            await sleep(1000);
            continue;
        }
        const slice = Math.max(1, Math.min(10, Math.ceil((deadline - Date.now()) / 1000)));
        const result = await cdp(
            target.webSocketDebuggerUrl,
            "Runtime.evaluate",
            { expression: stageWaiter(stages, slice), returnByValue: true, awaitPromise: true },
            (slice + 5) * 1000,
        );
        /** @type {any} */
        let answer = null;
        try {
            answer = JSON.parse(result?.result?.value);
        }
        catch {
            answer = null;
        }
        if (answer?.hit) return answer.hit;
        if (answer?.last) seen = answer.last;
        if (!answer) await sleep(1000);
    }
    return seen ? { stage: "none of the awaited", last: seen } : null;
}

/**
 * @return {{ pid: number, command: string }[]}
 */
function mainProcesses(){
    return run("ps", ["-axo", "pid=,command="]).text
        .split("\n")
        .map(line => line.trim())
        .filter(line => line.includes(work) && !line.includes("--type="))
        .map(line => ({ pid: Number(line.split(" ")[0]), command: line.slice(line.indexOf(" ") + 1) }));
}

/**
 * @param {string} label
 * @return {{ ok: boolean, detail: string }}
 */
function signatureNow(label){
    const lastLine = (/** @type {string} */ text) => text.split("\n").slice(-1)[0];
    const pid = mainProcesses()[0]?.pid;
    const onDisk = run("codesign", ["--verify", "--deep", "--strict", installed]);
    const running = pid ? run("codesign", ["--verify", "--verbose=4", `+${pid}`]) : { status: null, text: "no process" };
    const details = pid ? run("codesign", ["-d", "--verbose=4", `+${pid}`]) : { status: null, text: "" };
    const kernel = pid ? run("sudo", ["-n", "launchctl", "procinfo", String(pid)]) : { status: null, text: "" };
    fs.writeFileSync(path.join(out, `${label}-signature.txt`), [
        `pid ${pid ?? "none"}, ${Math.round((Date.now() - startedAt) / 1000)} s into the test`,
        "codesign --verify --deep --strict (on disk):",
        onDisk.text || "valid",
        "codesign --verify +pid:",
        running.text,
        "codesign -d +pid:",
        details.text,
        "launchctl procinfo:",
        kernel.text.split("\n").filter(line => /code sign|csflags|cs_|platform|validat|team|entitle/i.test(line)).join("\n") || kernel.text.slice(0, 2000),
        "",
    ].join("\n"));
    const dynamic = /dynamically valid/.test(running.text);
    return {
        ok: onDisk.status === 0 && dynamic,
        detail: `on disk ${onDisk.status === 0 ? "valid" : lastLine(onDisk.text)}, running ${dynamic ? "valid" : lastLine(running.text)}`,
    };
}

/**
 * @param {string} name
 * @param {number} pid
 * @return {Promise<string>}
 */
async function stuck(name, pid){
    run("screencapture", ["-x", path.join(out, `${name}-stuck.png`)]);
    fs.writeFileSync(path.join(out, `${name}-stuck-targets.json`), `${JSON.stringify(await getJson("/json/list"), null, 4)}\n`);
    const file = path.join(out, `${name}-stuck-sample.txt`);
    let sampled = run("sample", [String(pid), "2", "-file", file]);
    if (!fs.existsSync(file)) sampled = run("sudo", ["-n", "sample", String(pid), "2", "-file", file]);
    return fs.existsSync(file) ? "screenshot, page list and a sample of the process saved" : `screenshot and page list saved, no sample: ${sampled.text.split("\n").slice(-1)[0]}`;
}

/**
 * @return {Promise<void>}
 */
async function stopAll(){
    run("pkill", ["-9", "-f", work]);
    for (let waited = 0; waited < 10 && (await getJson("/json/version")); waited++) await sleep(1000);
    await sleep(1000);
}

/**
 * @return {Promise<boolean>}
 */
async function closeApp(){
    const version = await getJson("/json/version");
    if (version?.webSocketDebuggerUrl) await cdp(version.webSocketDebuggerUrl, "Browser.close");
    for (let waited = 0; waited < 20 && mainProcesses().length; waited++) await sleep(1000);
    const closed = mainProcesses().length === 0;
    await stopAll();
    return closed;
}

/**
 * @return {boolean}
 */
function install(){
    fs.rmSync(installDir, { recursive: true, force: true });
    fs.mkdirSync(installDir, { recursive: true });
    return run("ditto", [testApp, installed]).status === 0;
}

/**
 * @param {string} label
 * @param {boolean} [withPort]
 * @return {Promise<boolean>}
 */
async function start(label, withPort = true){
    const log = fs.openSync(path.join(out, `${label}.log`), "a");
    /** @type {NodeJS.ProcessEnv} */
    const env = {
        ...process.env,
        KUTE_DEBUG_PORT: String(port),
        KUTE_API_URL: "http://127.0.0.1:3030/api",
        KUTE_UPDATE_URL: `http://127.0.0.1:${serverPort}/latest`,
    };
    if (!withPort) delete env.KUTE_DEBUG_PORT;
    const child = spawn(installedBinary, [`--kute-open=${gamePage}`, "--remote-allow-origins=*"], {
        env,
        stdio: ["ignore", log, log],
        detached: true,
    });
    child.on("error", error => console.error("cannot start", error));
    child.unref();
    fs.closeSync(log);
    for (let waited = 0; waited < 60; waited++){
        await sleep(1000);
        if (withPort ? await getJson("/json/version") : mainProcesses().length > 0) return true;
    }
    return false;
}

/**
 * @return {string}
 */
function installedIs(){
    if (!fs.existsSync(installedBinary)) return "missing";
    const hash = sha256(installedBinary);
    if (hash === hashes.release) return "release";
    return hash === hashes.test ? "test" : "unknown";
}

/**
 * @return {string}
 */
function leftovers(){
    const mounted = run("hdiutil", ["info"]).text.split("\n").filter(line => line.includes(work) || line.includes(mountDir));
    return [fs.existsSync(stageDir) ? "staging folder" : "", fs.existsSync(mountDir) ? "mount folder" : "", mounted.length ? `mounted: ${mounted.join(" ")}` : ""]
        .filter(Boolean)
        .join(", ");
}

/**
 * @param {string} name
 * @return {Promise<void>}
 */
async function refused(name){
    serving = name;
    if (!install()){
        check(`${name}: test app installed`, false);
        return;
    }
    if (!check(`${name}: app starts`, await start(name))){
        await stopAll();
        return;
    }
    const offer = await waitForStage(["offer"], 90);
    const signature = signatureNow(name);
    check(`${name}: macOS accepts the running test app's signature`, signature.ok, signature.detail);
    if (!check(`${name}: update is offered and installable`, offer?.install === true, JSON.stringify(offer))){
        await stopAll();
        return;
    }
    await post("update-install");
    const end = await waitForStage(["ready", "failed"], 240);
    check(`${name}: the update is refused`, end?.stage === "failed" && /not signed/.test(end.error ?? ""), JSON.stringify(end));
    check(`${name}: nothing is left behind`, leftovers() === "", leftovers());
    check(`${name}: app closes`, null, (await closeApp()) ? "by itself" : "killed");
    check(`${name}: the installed app is untouched`, installedIs() === "test", installedIs());
}

/**
 * @param {string} name
 * @return {Promise<boolean>}
 */
async function staged(name){
    serving = "good";
    if (!install()) return check(`${name}: test app installed`, false);
    if (!check(`${name}: app starts`, await start(name))){
        await stopAll();
        return false;
    }
    const offer = await waitForStage(["offer"], 90);
    const signature = signatureNow(name);
    check(`${name}: macOS accepts the running test app's signature`, signature.ok, signature.detail);
    if (!check(`${name}: update is offered and installable`, offer?.install === true, JSON.stringify(offer))){
        await stopAll();
        return false;
    }
    await post("update-install");
    const end = await waitForStage(["ready", "failed"], 300);
    if (!check(`${name}: the update is staged`, end?.stage === "ready", JSON.stringify(end))){
        await stopAll();
        return false;
    }
    const marker = fs.existsSync(path.join(stageDir, "ready")) ? fs.readFileSync(path.join(stageDir, "ready"), "utf8") : "";
    check(`${name}: staged copy is marked ready`, marker === fakeVersion, marker);
    check(`${name}: the running app is not replaced yet`, installedIs() === "test", installedIs());
    check(`${name}: the disk image is detached`, !fs.existsSync(mountDir), "");
    return true;
}

/**
 * @param {string} name
 */
function swapped(name){
    check(`${name}: the installed app is the new one`, installedIs() === "release", installedIs());
    check(`${name}: nothing is left behind`, leftovers() === "", leftovers());
    const signature = run("codesign", ["--verify", "--deep", "--strict", installed]);
    check(`${name}: codesign accepts the installed app`, signature.status === 0, signature.text.split("\n").slice(-1)[0]);
    check(`${name}: no quarantine mark on it`, run("xattr", ["-p", "com.apple.quarantine", installed]).status !== 0, "");
    check(`${name}: notarization ticket`, null, run("xcrun", ["stapler", "validate", installed]).text.split("\n").slice(-1)[0]);
}

/**
 * @param {number} pid
 * @return {string}
 */
function askToQuit(pid){
    const asked = run("osascript", ["-l", "JavaScript", "-e", `ObjC.import("AppKit"); const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(${pid}); app.isNil() ? "no such app" : String(app.terminate);`]);
    return asked.text.trim().split("\n").slice(-1)[0];
}

/**
 * @param {"restart" | "quit"} name
 * @return {Promise<void>}
 */
async function unattended(name){
    serving = "good";
    if (!install()){
        check(`${name}: test app installed`, false);
        return;
    }
    fs.mkdirSync(path.dirname(pageScript), { recursive: true });
    fs.writeFileSync(pageScript, pageScriptSource.replace("RESTART", String(name === "restart")));
    const answered = await start(name, false);
    const first = mainProcesses().map(entry => entry.pid);
    if (!check(`${name}: app starts without a DevTools port`, answered && first.length > 0, first.join(" "))){
        fs.rmSync(pageScript, { force: true });
        await stopAll();
        return;
    }
    let ready = false;
    for (let waited = 0; waited < 300 && !ready; waited++){
        await sleep(1000);
        ready = fs.existsSync(path.join(stageDir, "ready"));
    }
    fs.rmSync(pageScript, { force: true });
    if (!check(`${name}: the page stages the update by itself`, ready, "")){
        await stopAll();
        return;
    }
    check(`${name}: the running app is not replaced yet`, installedIs() === "test", installedIs());
    if (name === "quit"){
        await sleep(3000);
        check("quit: macOS takes the quit request (what Cmd+Q sends)", null, askToQuit(first[0]));
    }
    let after = /** @type {{ pid: number, command: string }[]} */ ([]);
    for (let waited = 0; waited < 90; waited++){
        await sleep(1000);
        const now = mainProcesses();
        after = now.filter(entry => !first.includes(entry.pid));
        const oldGone = !now.some(entry => first.includes(entry.pid));
        if (oldGone && installedIs() === "release" && (name === "quit" || after.length)) break;
        if (waited === 60 && !oldGone){
            check(`${name}: still running after 60 s`, null, await stuck(name, first[0]));
        }
    }
    check(`${name}: the old process ends by itself`, !mainProcesses().some(entry => first.includes(entry.pid)), "");
    if (name === "quit"){
        await sleep(10000);
        check("quit: no new process starts", mainProcesses().length === 0, mainProcesses().map(entry => entry.pid).join(" "));
        swapped(name);
        await stopAll();
        return;
    }
    check("restart: a new process runs", after.length > 0, after.map(entry => entry.pid).join(" "));
    swapped(name);
    await sleep(15000);
    const renderers = run("ps", ["-axo", "command="]).text.split("\n").filter(line => line.includes(work) && line.includes("--type=renderer")).length;
    check("restart: the new app is still up with a renderer after 15 s", mainProcesses().length > 0 && renderers > 0, `${renderers} renderer processes`);
    const updated = signatureNow("restart-updated");
    check("restart: macOS accepts the restarted app's signature while it runs", updated.ok, updated.detail);
    await stopAll();
}

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
if (process.env.KUTE_SMOKE_FRESH === "1") fs.rmSync(settingsDir, { recursive: true, force: true });

hashes.release = sha256(path.join(releaseApp, "Contents", "MacOS", "Kute"));
hashes.test = sha256(path.join(testApp, "Contents", "MacOS", "Kute"));
check("test build and release build differ", hashes.release !== hashes.test, `${hashes.test.slice(0, 12)} and ${hashes.release.slice(0, 12)}`);
const team = /TeamIdentifier=(\S+)/.exec(run("codesign", ["-dv", "--verbose=2", releaseApp]).text)?.[1] ?? "none";
check("release app's team", null, team);
register("good", image);
check("release disk image", null, `${Math.round(images.good.size / 1048576)} MB`);
buildImage("tampered", app => fs.writeFileSync(path.join(app, "Contents", "Resources", "added.txt"), "not part of the signed app\n"));
buildImage("stranger", app => {
    const signed = run("codesign", ["--force", "--deep", "--sign", "-", app]);
    const valid = run("codesign", ["--verify", "--deep", "--strict", app]);
    check("the stranger's app carries a valid signature of its own", signed.status === 0 && valid.status === 0, `${signed.text} ${valid.text}`.trim().split("\n").slice(-1)[0]);
});

const server = http.createServer((request, response) => {
    const served = images[serving];
    if (request.url === "/latest"){
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({
            tag_name: fakeVersion,
            assets: [{
                name: assetName,
                state: "uploaded",
                size: served.size,
                digest: `sha256:${served.sha256}`,
                browser_download_url: `http://127.0.0.1:${serverPort}/${assetName}`,
            }],
        }));
    }
    else if (request.url === `/${assetName}`){
        response.writeHead(200, { "content-type": "application/octet-stream", "content-length": served.size });
        fs.createReadStream(served.file).pipe(response);
    }
    else {
        response.writeHead(404);
        response.end();
    }
});
await new Promise(resolve => server.listen(serverPort, "127.0.0.1", () => resolve(null)));

if (images.tampered) await refused("tampered");
if (images.stranger) await refused("stranger");

if (await staged("later")){
    check("later: app closes", (await closeApp()), "");
    swapped("later");
}

await unattended("restart");
await unattended("quit");

if (await staged("killed")){
    await stopAll();
    check("killed: the staged copy survives a killed app", fs.existsSync(path.join(stageDir, "ready")) && installedIs() === "test", installedIs());
    const answered = await start("killed");
    check("killed: the next start installs it and comes up", answered, "");
    const updated = signatureNow("killed-updated");
    check("killed: macOS accepts the updated app's signature while it runs", updated.ok, updated.detail);
    swapped("killed");
    check("killed: new app closes", null, (await closeApp()) ? "by itself" : "killed");
}

await stopAll();
server.close();
fs.rmSync(work, { recursive: true, force: true });

const systemLog = run("log", [
    "show", "--last", `${Math.ceil((Date.now() - startedAt) / 1000) + 5}s`, "--style", "compact", "--predicate",
    '(process == "kernel" AND (eventMessage CONTAINS "CODE SIGNING" OR eventMessage CONTAINS "AMFI" OR eventMessage CONTAINS "cs_invalid")) OR process == "amfid"',
]);
const signingLines = systemLog.text.split("\n").filter(line => /kute/i.test(line));
fs.writeFileSync(path.join(out, "codesigning-log.txt"), `${signingLines.slice(0, 2000).join("\n")}\n`);
check("macOS log lines about Kute's code signature", null, `${signingLines.length}${signingLines.length ? `, first: ${signingLines[0].slice(0, 300)}` : ""}`);

const failed = checks.filter(entry => entry.state === "FAIL");
fs.writeFileSync(path.join(out, "report.json"), `${JSON.stringify({ label: "update", hashes, team, checks }, null, 4)}\n`);
fs.writeFileSync(path.join(out, "report.md"), [
    `### update: ${failed.length ? `${failed.length} of ${checks.length} checks FAILED` : `all ${checks.length} checks passed`}`,
    "",
    "| | check | detail |",
    "|---|---|---|",
    ...checks.map(entry => `| ${entry.state} | ${entry.name} | ${entry.detail.replaceAll("|", "\\|").slice(0, 400)} |`),
    "",
].join("\n"));
console.log(`update: ${failed.length} failed, report in ${out}`);
process.exit(failed.length ? 1 : 0);
