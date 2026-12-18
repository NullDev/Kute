import shared from "site-settings";
import { h } from "./dom";

type Option = (typeof shared)[number];

export interface SiteInfo {
    settings: { data: Record<string, any> };
    version?: string;
    platform?: string;
    hostFeatures?: string[];
    restartPending?: boolean;
}

const SLIDER_DELAY_MS = 400;

export function sharedOptions(info: SiteInfo): Option[]{
    return shared.filter((option) => (!option.hostFeature || info.hostFeatures?.includes(option.hostFeature) === true)
        && (!option.site || option.site === location.hostname)
        && (!option.platforms || option.platforms.includes(info.platform ?? "windows")));
}

export class SettingsView {
    bridge: WebViewBridge;
    info: SiteInfo;
    restartNeeded: () => void;
    element = h("div");
    timers = new Map<string, number>();

    constructor(bridge: WebViewBridge, info: SiteInfo, restartNeeded: () => void){
        this.bridge = bridge;
        this.info = info;
        this.restartNeeded = restartNeeded;
        let group: HTMLDetailsElement | null = null;
        let category = "";
        for (const option of sharedOptions(info)){
            if (!group || option.category !== category){
                ({ category } = option);
                group = h("details", { open: this.element.childElementCount === 0 }, h("summary", null, category));
                this.element.append(group);
            }
            group.append(this.row(option));
        }
    }

    value(option: Option): string | number | boolean | undefined{
        return this.info.settings.data[option.id] ?? option.defaultValue;
    }

    set(option: Option, value: string | number | boolean): void{
        this.info.settings.data[option.id] = value;
        this.bridge.postMessage(`set-config, ${option.id}, ${value}`);
        if (option.needsRestart && !(option.liveWhenOn && value === true)) this.restartNeeded();
    }

    control(option: Option): HTMLElement | null{
        if (option.type === "checkbox"){
            const input = h("input", { type: "checkbox", className: "switch", checked: this.value(option) === true });
            input.addEventListener("change", (event) => {
                if (event.isTrusted) this.set(option, input.checked);
            });
            return input;
        }
        if (option.type === "select"){
            const select = h("select", null, ...(option.options ?? []).map((name) => h("option", { value: name }, name)));
            select.value = String(this.value(option));
            select.addEventListener("change", (event) => {
                if (event.isTrusted) this.set(option, select.value);
            });
            return select;
        }
        if (option.type === "slider"){
            const limits = { min: String(option.min ?? 0), max: String(option.max ?? 100), step: String(option.step ?? 1), value: String(this.value(option) ?? 0) };
            const range = h("input", { type: "range", ...limits });
            const number = h("input", { type: "number", className: "number", ...limits });
            const changed = (from: HTMLInputElement, to: HTMLInputElement): void => {
                const value = Number(from.value);
                if (from.value === "" || !Number.isFinite(value)) return;
                to.value = from.value;
                clearTimeout(this.timers.get(option.id));
                this.timers.set(option.id, setTimeout(() => this.set(option, value), SLIDER_DELAY_MS));
            };
            range.addEventListener("input", (event) => {
                if (event.isTrusted) changed(range, number);
            });
            number.addEventListener("input", (event) => {
                if (event.isTrusted) changed(number, range);
            });
            return h("span", { className: "slide" }, range, number);
        }
        return null;
    }

    row(option: Option): HTMLElement{
        return h("label", { className: "setting" },
            h("span", { className: "text" },
                option.name,
                option.needsRestart ? h("span", { className: "restart", title: "Needs a restart of Kute" }, " *") : null,
                option.description ? h("small", null, option.description) : null,
            ),
            this.control(option),
        );
    }
}
