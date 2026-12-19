import { kute } from "../../client";
import { OFFICIAL_MAPS, mapLabel } from "../shared/maps";
import { TINT_MODES, isNeutral, tintPrimitives } from "./tintFilter";
import type { TintMode } from "./tintFilter";

interface TintLook {
    color: string;
    strength: number;
    mode: TintMode;
    brightness: number;
    contrast: number;
}

interface AmbientTintConfig extends TintLook {
    maps: Record<string, TintLook>;
}

const DEFAULT_LOOK: TintLook = { color: "#9b4dff", strength: 60, mode: "multiply", brightness: 100, contrast: 100 };
const GRADE_MIN = 50;
const GRADE_MAX = 150;
const FILTER_ID = "kuteAmbientTint";
const GAME_CANVAS = "body > canvas:not([id]):not([style*=\"fixed\"])";
const TARGETS = `${GAME_CANVAS}, #kuteMotionBlur`;
const MAP_LABEL = "#mapInfo";
const COLOR_PATTERN = /^#[0-9a-f]{6}$/i;
const MAX_MAPS = 200;
const MAX_MAP_NAME = 64;
const MAP_CHECKS_MS = [400, 1000, 2000, 4000];
const MAP_RETRY_MS = 250;
const MAP_RETRIES = 40;

const PRESETS: [string, string][] = [
    ["Violet", "#9b4dff"],
    ["Magenta", "#ff3ec8"],
    ["Pink", "#ff7ab8"],
    ["Red", "#ff4b4b"],
    ["Amber", "#ffb347"],
    ["Mint", "#5dffb0"],
    ["Cyan", "#3fd8ff"],
    ["Blue", "#4d6bff"],
];

const MODES: Record<TintMode, [string, string]> = {
    multiply: ["Multiply", "Colors what is lit and keeps black black, like a colored light. Costs the least FPS"],
    overlay: ["Overlay", "Stronger contrast and color. Costs a little more FPS on a weak graphics chip"],
    "soft-light": ["Soft light", "A gentle wash of color. Costs a little more FPS on a weak graphics chip"],
    screen: ["Screen", "Lifts dark areas toward your color. Costs the least FPS"],
    color: ["Color", "Swaps the hue and keeps the brightness. Costs the most FPS on a weak graphics chip"],
};

function mapKey(name: string): string{
    return name.trim().toLowerCase().replace(/_/g, " ");
}

function ownLook(maps: Record<string, TintLook>, key: string | null): TintLook | undefined{
    return key !== null && Object.prototype.hasOwnProperty.call(maps, key) ? maps[key] : undefined;
}

function percent(value: unknown, min: number, max: number, fallback: number): number{
    return typeof value === "number" && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback;
}

function readLook(stored: any, fallback: TintLook): TintLook{
    return {
        color: COLOR_PATTERN.test(stored?.color) ? stored.color.toLowerCase() : fallback.color,
        strength: percent(stored?.strength, 0, 100, fallback.strength),
        mode: TINT_MODES.includes(stored?.mode) ? stored.mode : fallback.mode,
        brightness: percent(stored?.brightness, GRADE_MIN, GRADE_MAX, 100),
        contrast: percent(stored?.contrast, GRADE_MIN, GRADE_MAX, 100),
    };
}

function lookOf({ color, strength, mode, brightness, contrast }: TintLook): TintLook{
    return { color, strength, mode, brightness, contrast };
}

function gradeOf(look: TintLook): { brightness: number; contrast: number }{
    return { brightness: look.brightness / 100, contrast: look.contrast / 100 };
}

function currentMap(): string | null{
    try {
        const map = window.getGameActivity?.()?.map;
        return typeof map === "string" && map.trim() ? map : null;
    }
    catch {
        return null;
    }
}

class AmbientTint {
    enabled = false;
    holder: HTMLElement | null = null;
    filter: Element | null = null;
    style: HTMLStyleElement | null = null;
    game: HTMLCanvasElement | null = null;
    gameFilter = "";
    shown = false;
    applied = "";
    preview: TintLook | null = null;
    retries = 0;
    retryTimer: ReturnType<typeof setTimeout> | undefined;
    mapLabel: Element | null = null;
    following = false;
    observer = new MutationObserver(() => this.readGameFilter());
    mapObserver = new MutationObserver(() => this.followMap());
    onPointerLockChange = (): void => {
        this.watch();
        this.refresh();
    };

    onMessage = (event: MessageEvent): void => {
        if (event.data === "game-updated") this.followMap();
    };

    constructor(){
        kute.ambientTint = { showOptions: (): Promise<void> => this.showOptions() };
        kute.settings.toggleAmbientTint = (enabled): void => this.toggle(Boolean(enabled));
        this.toggle(Boolean(kute.settings.data.ambientTint));
    }

    get config(): AmbientTintConfig{
        const stored = kute.settings.data.ambientTintConfig ?? {};
        const base = readLook(stored, DEFAULT_LOOK);
        const maps: Record<string, TintLook> = {};
        const entries = stored.maps && typeof stored.maps === "object" ? Object.entries(stored.maps) : [];
        for (const [name, look] of entries.slice(0, MAX_MAPS)){
            const key = mapKey(name);
            if (key && key.length <= MAX_MAP_NAME) maps[key] = readLook(look, base);
        }
        return { ...base, maps };
    }

    saveConfig(config: AmbientTintConfig): void{
        kute.settings.data.ambientTintConfig = config;
        window.chrome.webview.postMessage(`set-config-json ambientTintConfig ${JSON.stringify(config)}`);
    }

    toggle(enabled: boolean): void{
        if (enabled === this.enabled) return;
        this.enabled = enabled;
        if (enabled){
            document.addEventListener("pointerlockchange", this.onPointerLockChange);
            window.chrome.webview.addEventListener("message", this.onMessage);
            this.watch();
            this.refresh();
            return;
        }
        document.removeEventListener("pointerlockchange", this.onPointerLockChange);
        window.chrome.webview.removeEventListener("message", this.onMessage);
        clearTimeout(this.retryTimer);
        this.retries = 0;
        this.observer.disconnect();
        this.mapObserver.disconnect();
        this.game = null;
        this.mapLabel = null;
        this.gameFilter = "";
        this.applied = "";
        this.holder?.remove();
        this.holder = null;
        this.filter = null;
        this.style?.remove();
        this.style = null;
    }

    mount(): void{
        this.holder?.remove();
        this.style?.remove();
        const holder = document.createElement("div");
        holder.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" style="position:absolute;width:0;height:0">
            <filter id="${FILTER_ID}" x="0" y="0" width="100%" height="100%" color-interpolation-filters="sRGB"></filter></svg>`;
        document.body.append(holder);
        const style = document.createElement("style");
        document.head.append(style);
        this.holder = holder;
        this.filter = holder.querySelector("filter");
        this.style = style;
        this.applied = "";
    }

    look(): TintLook{
        if (this.preview) return this.preview;
        const { config } = this;
        if (Object.keys(config.maps).length === 0) return config;
        const map = currentMap();
        if (map === null) this.retryLater();
        else this.retries = 0;
        return ownLook(config.maps, map === null ? null : mapKey(map)) ?? config;
    }

    retryLater(): void{
        if (this.retries >= MAP_RETRIES) return;
        this.retries++;
        clearTimeout(this.retryTimer);
        this.retryTimer = setTimeout(() => this.refresh(), MAP_RETRY_MS);
    }

    followMap(): void{
        this.refresh();
        if (this.following) return;
        this.following = true;
        MAP_CHECKS_MS.forEach((delay, index) => setTimeout(() => {
            if (index === MAP_CHECKS_MS.length - 1) this.following = false;
            this.refresh();
        }, delay));
    }

    refresh(): void{
        if (!this.enabled) return;
        if (!this.filter?.isConnected || !this.style?.isConnected) this.mount();
        const look = this.look();
        const signature = `${look.color} ${look.strength} ${look.mode} ${look.brightness} ${look.contrast}`;
        if (signature === this.applied) return;
        this.applied = signature;
        const grade = gradeOf(look);
        this.shown = look.strength > 0 || !isNeutral(grade);
        if (this.filter && this.shown) this.filter.innerHTML = tintPrimitives(look.color, look.strength / 100, look.mode, grade);
        this.writeRule();
    }

    writeRule(): void{
        if (!this.style) return;
        const chain = [this.gameFilter, `url(#${FILTER_ID})`].filter(Boolean).join(" ");
        this.style.textContent = this.shown ? `${TARGETS}{filter:${chain} !important}` : "";
    }

    watch(): void{
        if (!this.game?.isConnected){
            this.observer.disconnect();
            this.game = document.querySelector(GAME_CANVAS);
            if (this.game) this.observer.observe(this.game, { attributes: true, attributeFilter: ["style"] });
        }
        if (!this.mapLabel?.isConnected){
            this.mapObserver.disconnect();
            this.mapLabel = document.querySelector(MAP_LABEL);
            if (this.mapLabel) this.mapObserver.observe(this.mapLabel, { childList: true, characterData: true, subtree: true });
        }
        this.readGameFilter();
    }

    readGameFilter(): void{
        const filter = this.game?.style.filter ?? "";
        if (filter === this.gameFilter) return;
        this.gameFilter = filter;
        this.writeRule();
    }

    async showOptions(): Promise<void>{
        const html = await import("../../components/ambientTintOptions.html");
        const { config } = this;
        const here = currentMap();
        const hereKey = here === null ? null : mapKey(here);
        let target = ownLook(config.maps, hereKey) ? hereKey : null;

        const overlay = document.createElement("div");
        overlay.style.cssText =
            "position:fixed;inset:0;z-index:2147483000;display:flex;justify-content:flex-end;align-items:center;padding-right:2vw";
        const host = document.createElement("div");
        const peek = document.createElement("style");
        peek.textContent = "#windowHolder{visibility:hidden !important}";
        overlay.append(host, peek);
        const shadow = host.attachShadow({ mode: "open" });
        shadow.innerHTML = html.default;

        const element = (id: string): HTMLElement => (shadow.querySelector(`#${id}`) as HTMLElement);
        const enabled = element("atEnabled") as HTMLInputElement;
        const maps = element("atMap") as HTMLSelectElement;
        const hex = element("atHex") as HTMLInputElement;
        const picker = element("atPicker") as HTMLInputElement;
        const strength = element("atStrength") as HTMLInputElement;
        const brightness = element("atBrightness") as HTMLInputElement;
        const contrast = element("atContrast") as HTMLInputElement;

        const official = new Map(OFFICIAL_MAPS.map((name) => [mapKey(name), mapLabel(name)]));
        const label = (key: string): string => {
            if (key === hereKey && here !== null) return mapLabel(here);
            return official.get(key) ?? mapLabel(key.replace(/ /g, "_"));
        };
        let listed = "";
        const listMaps = (): void => {
            const stored = Object.keys(config.maps);
            const state = stored.join("|");
            if (state === listed && maps.options.length > 0) return;
            listed = state;
            const keys = [...new Set([...(hereKey === null ? [] : [hereKey]), ...stored, ...official.keys()])];
            const options = keys.map((key) => {
                const mark = ownLook(config.maps, key) ? "\u25CF " : "";
                return new Option(`${mark}${label(key)}${key === hereKey ? " (this map)" : ""}`, key);
            });
            maps.replaceChildren(new Option("All maps", ""), ...options);
        };

        const presets = PRESETS.map(([name, color]) => {
            const preset = document.createElement("div");
            preset.className = "atPreset";
            preset.title = name;
            preset.style.background = color;
            return preset;
        });
        element("atPresets").append(...presets);

        const modes = TINT_MODES.map((mode) => {
            const chip = document.createElement("div");
            chip.className = "atMode";
            chip.textContent = MODES[mode][0];
            return chip;
        });
        element("atModes").append(...modes);

        const update = (): void => {
            const own = ownLook(config.maps, target);
            const look = own ?? config;
            listMaps();
            maps.value = target ?? "";
            if (target === null) element("atMapText").textContent = "Used on every map without a tint of its own";
            else if (own) element("atMapText").textContent = `${label(target)} has its own tint.`;
            else element("atMapText").textContent = `${label(target)} uses the tint for all maps. Change anything to give it its own`;
            element("atMapReset").hidden = !own;
            if (shadow.activeElement !== hex) hex.value = look.color;
            picker.value = look.color;
            strength.value = String(look.strength);
            element("atStrengthValue").textContent = `${look.strength}%`;
            brightness.value = String(look.brightness);
            element("atBrightnessValue").textContent = `${look.brightness}%`;
            contrast.value = String(look.contrast);
            element("atContrastValue").textContent = `${look.contrast}%`;
            presets.forEach((preset, index) => preset.classList.toggle("active", PRESETS[index][1] === look.color));
            modes.forEach((chip, index) => chip.classList.toggle("active", TINT_MODES[index] === look.mode));
            element("atModeHint").textContent = MODES[look.mode][1];
            kute.settings.data.ambientTintConfig = config;
            this.preview = lookOf(look);
            this.refresh();
        };

        const change = (patch: Partial<TintLook>): void => {
            if (target === null) Object.assign(config, patch);
            else config.maps[target] = { ...lookOf(ownLook(config.maps, target) ?? config), ...patch };
            update();
        };

        presets.forEach((preset, index) => {
            preset.onclick = (): void => change({ color: PRESETS[index][1] });
        });
        modes.forEach((chip, index) => {
            chip.onclick = (): void => change({ mode: TINT_MODES[index] });
        });

        enabled.checked = this.enabled;
        enabled.onchange = (): void => {
            kute.settings.changeSetting("ambientTint", enabled.checked, false);
            update();
        };
        maps.onchange = (): void => {
            target = maps.value || null;
            update();
        };
        element("atMapReset").onclick = (): void => {
            if (target === null) return;
            config.maps = Object.fromEntries(Object.entries(config.maps).filter(([key]) => key !== target));
            update();
        };
        picker.oninput = (): void => change({ color: picker.value.toLowerCase() });
        hex.oninput = (): void => {
            const typed = hex.value.trim();
            const color = typed.startsWith("#") ? typed : `#${typed}`;
            if (COLOR_PATTERN.test(color)) change({ color: color.toLowerCase() });
        };
        hex.onblur = (): void => update();
        strength.oninput = (): void => change({ strength: Number(strength.value) });
        brightness.oninput = (): void => change({ brightness: Number(brightness.value) });
        contrast.oninput = (): void => change({ contrast: Number(contrast.value) });
        brightness.ondblclick = (): void => change({ brightness: 100 });
        contrast.ondblclick = (): void => change({ contrast: 100 });

        const controller = new AbortController();
        const close = (): void => {
            controller.abort();
            overlay.remove();
            this.preview = null;
            this.saveConfig(config);
            this.refresh();
        };
        element("atDone").onclick = close;
        overlay.addEventListener("mousedown", (event) => {
            if (event.target === overlay) close();
        });
        document.addEventListener(
            "keydown",
            (event) => {
                if (event.key !== "Escape") return;
                event.stopPropagation();
                close();
            },
            { signal: controller.signal, capture: true },
        );

        update();
        document.body.append(overlay);
    }
}

export default new AmbientTint();
