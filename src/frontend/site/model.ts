import official from "../../officialSites.json";

export interface SavedSite {
    url: string;
    name: string;
}

export const KRUNKER_URL = "https://krunker.io/";
const MAX_NAME = 48;
const MAX_SITES = 100;

function parse(url: string): URL | null{
    try {
        return new URL(url);
    }
    catch {
        return null;
    }
}

export function hostOf(url: string): string{
    return parse(url)?.hostname ?? "";
}

export function isKrunker(url: string): boolean{
    const host = hostOf(url);
    return host === "krunker.io" || host.endsWith(".krunker.io");
}

export function supported(url: string): boolean{
    const host = hostOf(url);
    return host !== "" && official.some((site) => hostOf(site.url) === host);
}

export function cleanUrl(input: string): string | null{
    const text = input.trim();
    if (!text || /\s/.test(text)) return null;
    const url = parse(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
    if (!url || (url.protocol !== "https:" && url.protocol !== "http:")) return null;
    if (!url.hostname || url.username || url.password) return null;
    return url.href;
}

export function nameFor(url: string): string{
    const host = hostOf(url).replace(/^www\./, "");
    const labels = host.split(".");
    if (labels.length < 2 || /^[\d.]+$/.test(host)) return host;
    const label = labels[labels.length - 2];
    return label.charAt(0).toUpperCase() + label.slice(1);
}

export function cleanName(name: string, url: string): string{
    return name.trim().slice(0, MAX_NAME).trim() || nameFor(url);
}

export class Sites {
    bridge: WebViewBridge;
    data: Record<string, any>;
    list: SavedSite[];
    start: string;

    constructor(bridge: WebViewBridge, data: Record<string, any>){
        this.bridge = bridge;
        this.data = data;
        const stored: unknown[] = Array.isArray(data.sites) ? data.sites : [];
        this.list = stored
            .filter((site): site is SavedSite => typeof (site as SavedSite)?.url === "string" && typeof (site as SavedSite)?.name === "string")
            .map(({ url, name }) => ({ url, name }));
        this.start = typeof data.startSite === "string" ? data.startSite : "";
    }

    save(): void{
        this.data.sites = this.list;
        this.bridge.postMessage(`set-config-json sites ${JSON.stringify(this.list)}`);
    }

    setStart(url: string): void{
        this.start = url;
        this.data.startSite = url;
        this.bridge.postMessage(`set-config-json startSite ${JSON.stringify(url)}`);
    }

    at(host: string): SavedSite | undefined{
        return this.list.find((site) => hostOf(site.url) === host);
    }

    add(url: string, name: string): string | null{
        if (isKrunker(url)) return "Krunker is always in the list";
        if (this.list.some((site) => site.url === url)) return "That site is in your list already";
        if (this.list.length >= MAX_SITES) return "The list is full";
        this.list.push({ url, name: cleanName(name, url) });
        this.save();
        return null;
    }

    change(site: SavedSite, url: string, name: string): string | null{
        if (isKrunker(url)) return "Krunker is always in the list";
        if (this.list.some((other) => other !== site && other.url === url)) return "That site is in your list already";
        if (this.start === site.url) this.setStart(url);
        site.url = url;
        site.name = cleanName(name, url);
        this.save();
        return null;
    }

    remove(site: SavedSite): void{
        this.list = this.list.filter((other) => other !== site);
        if (this.start === site.url) this.setStart("");
        this.save();
    }

    move(site: SavedSite, by: number): void{
        const from = this.list.indexOf(site);
        const to = from + by;
        if (from < 0 || to < 0 || to >= this.list.length) return;
        this.list.splice(from, 1);
        this.list.splice(to, 0, site);
        this.save();
    }

    open(url: string): void{
        this.bridge.postMessage(`site-open ${url}`);
    }
}
