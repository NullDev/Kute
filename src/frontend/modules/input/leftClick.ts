import { kute, ready } from "../../client";

const F20 = 131;
const ALT_SLOT = "cont_shoot1Key_alt";
const PRIMARY_SLOT = "cont_shoot1Key";
const FEATURE = "left-click-f20";
const SPECTATE_CHECK_MS = 500;

let told: boolean | undefined;
let spectateTimer: ReturnType<typeof setInterval> | undefined;

function read(slot: string): number | null{
    const value = localStorage.getItem(slot);
    return value === null ? null : Number(value);
}

function altSlotTaken(): boolean{
    const alt = read(ALT_SLOT);
    return alt !== null && alt !== F20;
}

export function hostSupports(): boolean{
    return kute.hostFeatures?.includes(FEATURE) === true;
}

export function claimAltShoot(): boolean{
    return !altSlotTaken() || !hostSupports();
}

export function prepareShootBind(): void{
    if (!altSlotTaken()){
        localStorage.setItem(ALT_SLOT, String(F20));
        return;
    }
    ready.then(() => {
        if (!hostSupports()) localStorage.setItem(ALT_SLOT, String(F20));
    });
}

export function syncLeftClick(): void{
    if (!hostSupports()) return;
    const bound = read(ALT_SLOT) === F20 || read(PRIMARY_SLOT) === F20;
    const f20 = bound && window.spectating !== true;
    if (f20 === told) return;
    told = f20;
    window.chrome.webview.postMessage(`left-click-f20, ${f20}`);
}

export function followSpectating(): void{
    document.addEventListener("pointerlockchange", () => {
        clearInterval(spectateTimer);
        spectateTimer = undefined;
        if (document.pointerLockElement) spectateTimer = setInterval(syncLeftClick, SPECTATE_CHECK_MS);
    });
}
