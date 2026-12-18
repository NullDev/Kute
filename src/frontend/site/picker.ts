import css from "./site.css";
import pickerCss from "./picker.css";
import logo from "../components/logo.webp";
import official from "../../officialSites.json";
import { drawIcon, h, shadowHost } from "./dom";
import { avatar, requestIcons } from "./icons";
import { KRUNKER_URL, Sites, cleanUrl, hostOf, isKrunker, nameFor } from "./model";

export const PICKER_HOST = "kute.invalid";

export class GamePicker {
    sites: Sites;
    stage = h("div", { className: "stage" });

    constructor(bridge: WebViewBridge, data: Record<string, any>){
        this.sites = new Sites(bridge, data);
        const { host, root } = shadowHost(css + pickerCss, false);
        root.classList.add("picker");
        const mark = h("canvas", { className: "mark", width: 192, height: 192 });
        drawIcon(mark, logo);
        root.append(h("div", { className: "center" }, mark, this.stage));
        document.body.replaceChildren(host);
        this.choose();
        requestIcons(this.stage);
    }

    start(name: string, start: string, url: string): void{
        this.sites.setStart(start);
        this.sites.open(url);
        this.stage.replaceChildren(h("h1", null, `Starting ${name}`));
    }

    card(name: string, line: string, key: string, onclick: () => void): HTMLElement{
        return h("button", { className: "card", onclick },
            avatar(name, key),
            h("b", null, name),
            h("small", null, line),
        );
    }

    choose(): void{
        this.stage.replaceChildren(
            h("h1", null, "What do you want to play?"),
            h("p", null, "Kute will start with this game. You can change that later."),
            h("div", { className: "cards" },
                this.card("Krunker", "krunker.io", "krunker.io", () => this.start("Krunker", "", KRUNKER_URL)),
                ...official.filter((site) => site.preset).map(({ name, url }) => this.card(name, hostOf(url), hostOf(url), () => this.start(name, url, url))),
                this.card("Other", "any browser game", "other", () => this.other()),
            ),
        );
    }

    other(): void{
        const input = h("input", { className: "field", placeholder: "Address of the game", spellcheck: false });
        const problem = h("p", { className: "hint bad" });
        const play = (): void => {
            const url = cleanUrl(input.value);
            if (!url){
                problem.textContent = "That is not a web address";
                return;
            }
            if (isKrunker(url)){
                this.start("Krunker", "", url);
                return;
            }
            const known = this.sites.at(hostOf(url));
            const name = known?.name ?? nameFor(url);
            problem.textContent = known ? "" : this.sites.add(url, name) ?? "";
            if (!problem.textContent) this.start(name, known?.url ?? url, url);
        };
        input.addEventListener("keydown", (event) => {
            if (!event.isTrusted) return;
            if (event.key === "Enter") play();
            if (event.key === "Escape") this.choose();
        });
        this.stage.replaceChildren(
            h("h1", null, "Which game?"),
            h("p", null, "Kute works with most browser games. The Kute button on the page has your games and settings."),
            h("div", { className: "other" },
                input,
                problem,
                h("div", { className: "actions" },
                    h("button", { className: "button", onclick: () => this.choose() }, "Back"),
                    h("span", { className: "space" }),
                    h("button", { className: "button main", onclick: play }, "Play"),
                ),
            ),
        );
        input.focus();
    }
}
