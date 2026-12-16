import { h } from "./dom";
import { KRUNKER_URL, Sites, cleanUrl, hostOf, isKrunker, nameFor, supported, type SavedSite } from "./model";

const COLORS = ["#35e0e8", "#f5479b", "#5ce05a", "#ffd54f", "#b388ff", "#ff8a65", "#4fc3f7", "#aed581"];

function colorFor(text: string): string{
    let sum = 0;
    for (const char of text) sum = (sum * 31 + char.charCodeAt(0)) % 9973;
    return COLORS[sum % COLORS.length];
}

export function avatar(name: string, key: string): HTMLElement{
    const element = h("span", { className: "avatar" }, (name.trim().charAt(0) || "?").toUpperCase());
    element.style.background = colorFor(key);
    return element;
}

export class GamesView {
    sites: Sites;
    here: string;
    close: () => void;
    element = h("div");
    editing: SavedSite | null = null;
    problem = "";
    draft = "";

    constructor(sites: Sites, here: string, close: () => void){
        this.sites = sites;
        this.here = here;
        this.close = close;
        this.render();
    }

    visit(url: string): void{
        if (hostOf(url) === hostOf(this.here)) this.close();
        else this.sites.open(url);
    }

    star(url: string): HTMLElement{
        const on = this.sites.start === url;
        return h("button", {
            className: on ? "icon on" : "icon",
            title: on ? "Kute starts here" : "Start Kute here",
            onclick: (event: Event) => {
                event.stopPropagation();
                this.sites.setStart(url);
                this.render();
            },
        }, on ? "★" : "☆");
    }

    krunkerRow(): HTMLElement{
        const here = isKrunker(this.here);
        return h("div", { className: here ? "row here" : "row", onclick: () => this.visit(KRUNKER_URL) },
            avatar("K", "krunker.io"),
            h("span", { className: "names" }, h("b", null, here ? "Krunker" : "Back to Krunker"), h("small", null, "krunker.io")),
            this.star(""),
        );
    }

    siteRow(site: SavedSite): HTMLElement{
        const here = !isKrunker(this.here) && hostOf(site.url) === hostOf(this.here);
        return h("div", { className: here ? "row here" : "row", onclick: () => this.visit(site.url) },
            avatar(site.name, hostOf(site.url)),
            h("span", { className: "names" }, h("b", null, site.name), h("small", null, hostOf(site.url))),
            supported(site.url) ? h("span", { className: "tag", title: "Kute has its own features for this game" }, "Supported") : null,
            this.star(site.url),
            h("button", {
                className: "icon",
                title: "Rename, move or remove",
                onclick: (event: Event) => {
                    event.stopPropagation();
                    this.editing = site;
                    this.problem = "";
                    this.render();
                },
            }, "✎"),
        );
    }

    editRow(site: SavedSite): HTMLElement{
        const name = h("input", { className: "field", value: site.name, placeholder: "Name", maxLength: 48, spellcheck: false });
        const url = h("input", { className: "field", value: site.url, placeholder: "Address", spellcheck: false });
        const done = (): void => {
            this.editing = null;
            this.problem = "";
            this.render();
        };
        const save = (): void => {
            const cleaned = cleanUrl(url.value);
            this.problem = cleaned ? this.sites.change(site, cleaned, name.value) ?? "" : "That is not a web address";
            if (this.problem) this.render();
            else done();
        };
        const move = (by: number): void => {
            this.sites.move(site, by);
            this.render();
        };
        for (const input of [name, url]){
            input.addEventListener("keydown", (event) => {
                if (event.isTrusted && event.key === "Enter") save();
            });
        }
        return h("div", { className: "edit" },
            name,
            url,
            h("div", { className: "actions" },
                h("button", { className: "button", title: "Move up", onclick: () => move(-1) }, "▲"),
                h("button", { className: "button", title: "Move down", onclick: () => move(1) }, "▼"),
                h("button", {
                    className: "button danger",
                    onclick: () => {
                        this.sites.remove(site);
                        done();
                    },
                }, "Remove"),
                h("span", { className: "space" }),
                h("button", { className: "button", onclick: done }, "Cancel"),
                h("button", { className: "button main", onclick: save }, "Save"),
            ),
        );
    }

    addHere(): HTMLElement | null{
        const page = cleanUrl(this.here);
        if (!page || isKrunker(page) || this.sites.at(hostOf(page))) return null;
        const url = new URL(page);
        const address = url.origin + url.pathname;
        return h("button", {
            className: "wide",
            onclick: () => {
                this.problem = this.sites.add(address, nameFor(address)) ?? "";
                this.render();
            },
        }, `+ Add ${url.hostname} to my list`);
    }

    addRow(): HTMLElement{
        const input = h("input", { className: "field", value: this.draft, placeholder: "Site address or game link", spellcheck: false });
        const read = (): string | null => {
            this.draft = input.value;
            const cleaned = cleanUrl(input.value);
            this.problem = cleaned ? "" : "That is not a web address";
            if (!cleaned) this.render();
            return cleaned;
        };
        const add = (): void => {
            const cleaned = read();
            if (!cleaned) return;
            this.problem = this.sites.add(cleaned, nameFor(cleaned)) ?? "";
            if (!this.problem) this.draft = "";
            this.render();
        };
        const open = (): void => {
            const cleaned = read();
            if (cleaned) this.sites.open(cleaned);
        };
        input.addEventListener("keydown", (event) => {
            if (event.isTrusted && event.key === "Enter") add();
        });
        return h("div", { className: "add" },
            input,
            h("button", { className: "button", title: "Open it without saving", onclick: open }, "Open"),
            h("button", { className: "button main", title: "Save it in the list", onclick: add }, "Add"),
        );
    }

    render(): void{
        const rows = this.sites.list.map((site) => (site === this.editing ? this.editRow(site) : this.siteRow(site)));
        this.element.replaceChildren(
            this.krunkerRow(),
            ...rows,
            ...[this.addHere()].filter((button) => button !== null),
            this.addRow(),
            this.problem
                ? h("p", { className: "hint bad" }, this.problem)
                : h("p", { className: "hint" }, "★ marks what opens when Kute starts."),
        );
    }
}
