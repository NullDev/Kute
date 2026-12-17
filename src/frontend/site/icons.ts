import { decodeImage, h } from "./dom";

const FEATURE = "site-icons";
const COLORS = ["#35e0e8", "#f5479b", "#5ce05a", "#ffd54f", "#b388ff", "#ff8a65", "#4fc3f7", "#aed581"];

const icons = new Map<string, ImageBitmap>();
let source: WebViewBridge | null = null;
let view: HTMLElement | null = null;

function colorFor(text: string): string{
    let sum = 0;
    for (const char of text) sum = (sum * 31 + char.charCodeAt(0)) % 9973;
    return COLORS[sum % COLORS.length];
}

function paint(box: HTMLElement, icon: ImageBitmap): void{
    const canvas = h("canvas", { width: icon.width, height: icon.height });
    canvas.getContext("2d")?.drawImage(icon, 0, 0);
    box.replaceChildren(canvas);
    box.style.background = "none";
}

export function avatar(name: string, host: string): HTMLElement{
    const box = h("span", { className: "avatar" }, (name.trim().charAt(0) || "?").toUpperCase());
    box.dataset.host = host;
    box.style.background = colorFor(host);
    const icon = icons.get(host);
    if (icon) paint(box, icon);
    return box;
}

async function receive(event: MessageEvent): Promise<void>{
    const { host, image } = event.data?.siteIcon ?? {};
    if (typeof host !== "string" || typeof image !== "string" || icons.has(host)) return;
    const icon = await decodeImage(image).catch(() => null);
    if (!icon) return;
    icons.set(host, icon);
    for (const box of view?.querySelectorAll<HTMLElement>(".avatar") ?? []){
        if (box.dataset.host === host) paint(box, icon);
    }
}

export function connectIcons(bridge: WebViewBridge, hostFeatures?: string[]): void{
    if (source || !hostFeatures?.includes(FEATURE)) return;
    source = bridge;
    bridge.addEventListener("message", receive);
}

export function disconnectIcons(): void{
    source?.removeEventListener("message", receive);
    source = null;
    view = null;
}

export function requestIcons(root: HTMLElement): void{
    view = root;
    const missing = [...root.querySelectorAll<HTMLElement>(".avatar")].some((box) => !icons.has(box.dataset.host ?? ""));
    if (missing) source?.postMessage(FEATURE);
}
