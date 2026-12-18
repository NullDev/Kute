import { kute } from "../../client";
import { TINT_MODES, tintPrimitives } from "./tintFilter";
import type { TintMode } from "./tintFilter";

interface AmbientTintConfig {
    color: string;
    strength: number;
    mode: TintMode;
}

const DEFAULT_CONFIG: AmbientTintConfig = { color: "#9b4dff", strength: 60, mode: "multiply" };
const FILTER_ID = "kuteAmbientTint";
const GAME_CANVAS = "body > canvas:not([id])";
const TARGETS = `${GAME_CANVAS}, #kuteMotionBlur`;
const COLOR_PATTERN = /^#[0-9a-f]{6}$/i;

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

class AmbientTint {
    enabled = false;
    holder: HTMLElement | null = null;
    filter: Element | null = null;
    style: HTMLStyleElement | null = null;
    game: HTMLCanvasElement | null = null;
    gameFilter = "";
    shown = false;
    observer = new MutationObserver(() => this.readGameFilter());
    onPointerLockChange = (): void => this.watchGame();

    constructor(){
        kute.ambientTint = { showOptions: (): Promise<void> => this.showOptions() };
        kute.settings.toggleAmbientTint = (enabled): void => this.toggle(Boolean(enabled));
        this.toggle(Boolean(kute.settings.data.ambientTint));
    }

    get config(): AmbientTintConfig{
        const stored = kute.settings.data.ambientTintConfig ?? {};
        const strength = Number(stored.strength);
        return {
            color: COLOR_PATTERN.test(stored.color) ? stored.color.toLowerCase() : DEFAULT_CONFIG.color,
            strength: Number.isFinite(strength) ? Math.min(100, Math.max(0, Math.round(strength))) : DEFAULT_CONFIG.strength,
            mode: TINT_MODES.includes(stored.mode) ? stored.mode : DEFAULT_CONFIG.mode,
        };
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
            this.watchGame();
            this.apply(this.config);
            return;
        }
        document.removeEventListener("pointerlockchange", this.onPointerLockChange);
        this.observer.disconnect();
        this.game = null;
        this.gameFilter = "";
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
    }

    apply(config: AmbientTintConfig): void{
        if (!this.enabled) return;
        if (!this.filter?.isConnected || !this.style?.isConnected) this.mount();
        this.shown = config.strength > 0;
        if (this.filter && this.shown) this.filter.innerHTML = tintPrimitives(config.color, config.strength / 100, config.mode);
        this.writeRule();
    }

    writeRule(): void{
        if (!this.style) return;
        const chain = [this.gameFilter, `url(#${FILTER_ID})`].filter(Boolean).join(" ");
        this.style.textContent = this.shown ? `${TARGETS}{filter:${chain} !important}` : "";
    }

    watchGame(): void{
        if (!this.game?.isConnected){
            this.observer.disconnect();
            this.game = document.querySelector(GAME_CANVAS);
            if (this.game) this.observer.observe(this.game, { attributes: true, attributeFilter: ["style"] });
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
        const hex = element("atHex") as HTMLInputElement;
        const picker = element("atPicker") as HTMLInputElement;
        const strength = element("atStrength") as HTMLInputElement;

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
            if (shadow.activeElement !== hex) hex.value = config.color;
            picker.value = config.color;
            strength.value = String(config.strength);
            element("atStrengthValue").textContent = `${config.strength}%`;
            presets.forEach((preset, index) => preset.classList.toggle("active", PRESETS[index][1] === config.color));
            modes.forEach((chip, index) => chip.classList.toggle("active", TINT_MODES[index] === config.mode));
            element("atModeHint").textContent = MODES[config.mode][1];
            kute.settings.data.ambientTintConfig = config;
            this.apply(config);
        };

        presets.forEach((preset, index) => {
            preset.onclick = (): void => {
                [, config.color] = PRESETS[index];
                update();
            };
        });
        modes.forEach((chip, index) => {
            chip.onclick = (): void => {
                config.mode = TINT_MODES[index];
                update();
            };
        });

        enabled.checked = this.enabled;
        enabled.onchange = (): void => {
            kute.settings.changeSetting("ambientTint", enabled.checked, false);
            update();
        };
        picker.oninput = (): void => {
            config.color = picker.value.toLowerCase();
            update();
        };
        hex.oninput = (): void => {
            const typed = hex.value.trim();
            const color = typed.startsWith("#") ? typed : `#${typed}`;
            if (!COLOR_PATTERN.test(color)) return;
            config.color = color.toLowerCase();
            update();
        };
        hex.onblur = (): void => update();
        strength.oninput = (): void => {
            config.strength = Number(strength.value);
            update();
        };

        const controller = new AbortController();
        const close = (): void => {
            controller.abort();
            overlay.remove();
            this.saveConfig(config);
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
