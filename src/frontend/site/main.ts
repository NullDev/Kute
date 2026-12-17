import css from "./site.css";
import icon from "../components/badge.webp";
import { drawIcon, h, on, shadowHost } from "./dom";
import { GamesView } from "./gamesView";
import { connectIcons } from "./icons";
import { Sites, isKrunker } from "./model";
import { GamePicker, PICKER_HOST } from "./picker";
import { SettingsView, type SiteInfo } from "./settingsView";

const POST = "kutePost";
const RECEIVE = "kuteReceive";
const LOADED = "kuteSite";
const REMOUNT_MS = 1000;
const SIZE = 36;
const PANEL_WIDTH = 400;
const MARGIN = 8;
const DRAG_PX = 4;
const DEFAULT_SPOT = { x: 1, y: 0.5 };

interface Spot {
    x: number;
    y: number;
}

function unit(value: unknown, fallback: number): number{
    return typeof value === "number" && value >= 0 && value <= 1 ? value : fallback;
}

class SiteMenu {
    bridge: WebViewBridge;
    info: SiteInfo;
    host: HTMLDivElement;
    root: HTMLDivElement;
    launcher: HTMLButtonElement;
    panel: HTMLDivElement | null = null;
    spot: Spot;
    drag: { id: number, startX: number, startY: number, offsetX: number, offsetY: number, moved: boolean } | null = null;
    restartPending: boolean;
    outside = new AbortController();
    mounted = 0;
    played = false;
    retry = 0;
    parent: Element | null = null;
    watcher = new MutationObserver(() => this.mount(false));

    constructor(bridge: WebViewBridge, info: SiteInfo){
        this.bridge = bridge;
        this.info = info;
        this.restartPending = info.restartPending === true;
        const saved = info.settings.data.siteButton?.[location.hostname];
        this.spot = { x: unit(saved?.x, DEFAULT_SPOT.x), y: unit(saved?.y, DEFAULT_SPOT.y) };

        ({ host: this.host, root: this.root } = shadowHost(css, false));
        this.host.popover = "manual";

        const canvas = h("canvas", { width: 56, height: 56 });
        drawIcon(canvas, icon);
        this.launcher = h("button", { className: "launcher", title: "Kute" }, "K", canvas);
        on(this.launcher, "pointerdown", (event: PointerEvent) => this.dragStart(event));
        on(this.launcher, "pointermove", (event: PointerEvent) => this.dragMove(event));
        on(this.launcher, "pointerup", (event: PointerEvent) => this.dragEnd(event));
        on(this.launcher, "pointercancel", () => this.dragCancel());
        this.root.append(this.launcher);
        this.place();

        on(window, "resize", () => {
            this.mount(false);
            this.place();
        });
        on(document, "pointerlockchange", () => this.pageChanged());
        on(document, "fullscreenchange", () => this.pageChanged());
        this.pageChanged();
    }

    watch(parent: Element | null): void{
        this.parent = parent;
        this.watcher.disconnect();
        this.watcher.observe(document, { childList: true });
        if (parent) this.watcher.observe(parent, { childList: true });
    }

    mount(restack: boolean): void{
        const parent = document.documentElement;
        if (parent !== this.parent) this.watch(parent);
        if (!parent) return;
        if (this.host.parentNode === parent){
            if (restack) this.raise();
            return;
        }
        const wait = this.mounted + REMOUNT_MS - Date.now();
        if (wait > 0){
            this.retry ||= setTimeout(() => {
                this.retry = 0;
                this.mount(false);
            }, wait);
            return;
        }
        this.mounted = Date.now();
        parent.append(this.host);
        this.raise();
    }

    raise(): void{
        try {
            if (this.host.matches(":popover-open")) this.host.hidePopover();
            this.host.showPopover();
        }
        catch {}
    }

    pageChanged(): void{
        const fullscreen = document.fullscreenElement;
        const reachable = document.pointerLockElement === null && (fullscreen === null || fullscreen === document.documentElement);
        this.root.hidden = !reachable;
        if (reachable) this.mount(true);
        else this.close();
        if (document.pointerLockElement !== null && !this.played){
            this.played = true;
            this.bridge.postMessage("playing");
        }
    }

    place(): void{
        const left = MARGIN + this.spot.x * Math.max(0, window.innerWidth - SIZE - 2 * MARGIN);
        const top = MARGIN + this.spot.y * Math.max(0, window.innerHeight - SIZE - 2 * MARGIN);
        this.launcher.style.left = `${Math.round(left)}px`;
        this.launcher.style.top = `${Math.round(top)}px`;
        this.placePanel();
    }

    placePanel(): void{
        if (!this.panel) return;
        const box = this.launcher.getBoundingClientRect();
        const { style } = this.panel;
        const leftRoom = box.left - 2 * MARGIN;
        const rightRoom = window.innerWidth - box.right - 2 * MARGIN;
        if (Math.max(leftRoom, rightRoom) >= PANEL_WIDTH){
            const before = leftRoom >= rightRoom;
            style.left = before ? "" : `${Math.round(box.right + MARGIN)}px`;
            style.right = before ? `${Math.round(window.innerWidth - box.left + MARGIN)}px` : "";
            style.top = `${MARGIN}px`;
            style.bottom = "";
            style.maxHeight = `${Math.max(160, window.innerHeight - 2 * MARGIN)}px`;
            return;
        }
        const below = box.top + SIZE / 2 < window.innerHeight / 2;
        const room = below ? window.innerHeight - box.bottom : box.top;
        style.left = box.left + SIZE / 2 < window.innerWidth / 2 ? `${MARGIN}px` : "";
        style.right = style.left ? "" : `${MARGIN}px`;
        style.top = below ? `${Math.round(box.bottom + MARGIN)}px` : "";
        style.bottom = below ? "" : `${Math.round(window.innerHeight - box.top + MARGIN)}px`;
        style.maxHeight = `${Math.max(160, Math.round(room - 2 * MARGIN))}px`;
    }

    dragStart(event: PointerEvent): void{
        if (event.button !== 0) return;
        const box = this.launcher.getBoundingClientRect();
        this.drag = { id: event.pointerId, startX: event.clientX, startY: event.clientY, offsetX: event.clientX - box.left, offsetY: event.clientY - box.top, moved: false };
        this.launcher.setPointerCapture(event.pointerId);
    }

    dragMove(event: PointerEvent): void{
        const { drag } = this;
        if (!drag || event.pointerId !== drag.id) return;
        if (!drag.moved && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < DRAG_PX) return;
        if (!drag.moved){
            drag.moved = true;
            this.launcher.classList.add("dragging");
            this.close();
        }
        const rangeX = Math.max(1, window.innerWidth - SIZE - 2 * MARGIN);
        const rangeY = Math.max(1, window.innerHeight - SIZE - 2 * MARGIN);
        this.spot = {
            x: Math.min(1, Math.max(0, (event.clientX - drag.offsetX - MARGIN) / rangeX)),
            y: Math.min(1, Math.max(0, (event.clientY - drag.offsetY - MARGIN) / rangeY)),
        };
        this.place();
    }

    dragEnd(event: PointerEvent): void{
        const { drag } = this;
        if (!drag || event.pointerId !== drag.id) return;
        this.dragCancel();
        if (!drag.moved){
            this.toggle();
            return;
        }
        const spots = { ...this.info.settings.data.siteButton, [location.hostname]: { x: Number(this.spot.x.toFixed(4)), y: Number(this.spot.y.toFixed(4)) } };
        this.info.settings.data.siteButton = spots;
        this.bridge.postMessage(`set-config-json siteButton ${JSON.stringify(spots)}`);
    }

    dragCancel(): void{
        if (this.drag && this.launcher.hasPointerCapture(this.drag.id)) this.launcher.releasePointerCapture(this.drag.id);
        this.drag = null;
        this.launcher.classList.remove("dragging");
    }

    toggle(): void{
        if (this.panel) this.close();
        else this.open();
    }

    close(): void{
        this.outside.abort();
        this.panel?.remove();
        this.panel = null;
        this.root.classList.remove("open");
    }

    open(): void{
        const foot = h("div", { className: "foot", hidden: !this.restartPending },
            h("span", null, "Restart Kute to apply the changes."),
            h("button", { className: "button main", onclick: () => this.bridge.postMessage("restart") }, "Restart"),
        );
        const sites = new Sites(this.bridge, this.info.settings.data);
        const games = new GamesView(sites, location.href, () => this.close());
        const settings = new SettingsView(this.bridge, this.info, () => {
            this.restartPending = true;
            foot.hidden = false;
        });
        const mark = h("canvas", { width: 48, height: 48 });
        drawIcon(mark, icon);
        this.panel = h("div", { className: "panel" },
            h("div", { className: "head" },
                mark,
                h("span", { className: "title" }, "Kute"),
                h("span", { className: "version" }, this.info.version ? `v${this.info.version}` : ""),
                h("button", { className: "close", title: "Close", onclick: () => this.close() }, "×"),
            ),
            h("div", { className: "body" },
                h("div", { className: "label" }, "GAMES"),
                games.element,
                h("div", { className: "label" }, "SETTINGS"),
                settings.element,
            ),
            foot,
        );
        this.root.append(this.panel);
        this.root.classList.add("open");
        this.placePanel();

        this.outside = new AbortController();
        const { signal } = this.outside;
        on(window, "pointerdown", (event: PointerEvent) => {
            if (!event.composedPath().includes(this.host)) this.close();
        }, { capture: true, signal });
        on(window, "keydown", (event: KeyboardEvent) => {
            if (event.key === "Escape") this.close();
        }, { capture: true, signal });
    }
}

function connect(scope: Record<string, any>): WebViewBridge{
    const listeners = new Set<HostMessageListener>();
    scope[RECEIVE] = (data: unknown): void => {
        for (const listener of [...listeners]) listener({ data } as MessageEvent);
    };
    return {
        postMessage: (message) => scope[POST]?.(message),
        addEventListener: (_type, listener) => void listeners.add(listener),
        removeEventListener: (_type, listener) => void listeners.delete(listener),
    };
}

function start(bridge: WebViewBridge): void{
    const info = new Promise<SiteInfo>((resolve) => {
        const listener = (event: MessageEvent): void => {
            if (!event.data?.site || !event.data.settings?.data) return;
            bridge.removeEventListener("message", listener);
            resolve(event.data);
        };
        bridge.addEventListener("message", listener);
        bridge.postMessage("get-info");
    });
    const parsed = new Promise<void>((resolve) => {
        if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => resolve(), { once: true });
        else resolve();
    });
    Promise.all([info, parsed])
        .then(([data]) => {
            connectIcons(bridge, data.hostFeatures);
            return location.hostname === PICKER_HOST ? new GamePicker(bridge, data.settings.data) : new SiteMenu(bridge, data);
        })
        .catch(() => {});
}

const scope = globalThis as Record<string, any>;
if (!scope[LOADED] && window === window.top && !isKrunker(location.href)){
    scope[LOADED] = true;
    start(connect(scope));
}
