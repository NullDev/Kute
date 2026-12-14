import { kute } from "../client";
import css from "../site/site.css";
import { h, on, shadowHost } from "../site/dom";
import { GamesView } from "../site/gamesView";
import { Sites } from "../site/model";

const HOST_ID = "kuteOtherGames";

export function open(): void{
    if (document.getElementById(HOST_ID)) return;
    if (!kute.hostFeatures?.includes("sites")){
        kute.showNotification("Other Games needs a newer Kute", false, 5);
        return;
    }

    const { host, root } = shadowHost(css, false);
    host.id = HOST_ID;

    const escape = new AbortController();
    const close = (): void => {
        escape.abort();
        host.remove();
    };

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
