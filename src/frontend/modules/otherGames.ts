import { kute } from "../client";
import { dressHeaderItem } from "../headerItem";
import css from "../site/site.css";
import { h, on, shadowHost } from "../site/dom";
import { GamesView } from "../site/gamesView";
import { Sites } from "../site/model";

const HOST_ID = "kuteOtherGames";

class OtherGames {
    item: HTMLDivElement = document.createElement("div");
    separator: HTMLDivElement = document.createElement("div");
    observer = new MutationObserver(() => this.place());
    enabled = false;
    close: (() => void) | null = null;

    constructor(){
        this.item.addEventListener("click", () => this.open());
        kute.settings.toggleOtherGames = (enabled): void => this.toggle(enabled);
        kute.otherGames = { open: (): void => this.open() };
        this.toggle(kute.settings.data.otherGames !== false);
    }

    toggle(enabled: boolean): void{
        this.enabled = enabled;
        this.observer.disconnect();
        if (!enabled){
            this.item.remove();
            this.separator.remove();
            this.close?.();
            return;
        }
        this.place();
        const header = document.querySelector("#playerHeaderEl");
        if (header) this.observer.observe(header, { childList: true, subtree: true });
    }

    place(): void{
        const right = document.querySelector("#playerHeaderEl .headerBarRight");
        if (!right) return;
        const accounts = right.querySelector("#kuteAccountsSeparator");
        if (this.item.parentElement === right && this.item.previousElementSibling === accounts) return;
        dressHeaderItem(right, this.item, this.separator, "sports_esports", "Other Games");
        if (accounts) accounts.after(this.item, this.separator);
        else right.prepend(this.item, this.separator);
    }

    open(): void{
        if (!this.enabled){
            kute.showNotification("Turn Other Games on first", false, 4);
            return;
        }
        if (document.getElementById(HOST_ID)) return;

        const { host, root } = shadowHost(css, false);
        host.id = HOST_ID;

        const escape = new AbortController();
        const close = (): void => {
            escape.abort();
            host.remove();
            this.close = null;
        };
        this.close = close;

        const sites = new Sites(window.chrome.webview, kute.settings.data);
        const games = new GamesView(sites, location.href, close);
        const panel = h("div", { className: "panel" },
            h("div", { className: "head" },
                h("span", { className: "title" }, "Other Games"),
                h("button", { className: "close", title: "Close", onclick: close }, "×"),
            ),
            h("div", { className: "body" },
                h("p", { className: "intro" }, "Kute works with other browser games too. Protox is supported officially, any other site can be added. The Kute button on that page brings you back."),
                games.element,
            ),
        );
        const backdrop = h("div", { className: "backdrop" }, panel);
        on(backdrop, "mousedown", (event: MouseEvent) => {
            if (event.target === backdrop) close();
        });
        on(document, "keydown", (event: KeyboardEvent) => {
            if (event.key === "Escape") close();
        }, { signal: escape.signal });

        root.append(backdrop);
        document.body.append(host);
    }
}

export default new OtherGames();
