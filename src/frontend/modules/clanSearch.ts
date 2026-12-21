const INPUT_ID = "kuteClanSearch";
const TABS = ["Members", "Requests"];
const HIDDEN_ATTR = "data-kute-hidden";

const STYLE = `
#${INPUT_ID} { margin: 14px 0 0; color: #fff; background-color: rgba(0, 0, 0, 0.5); }
#${INPUT_ID}::placeholder { color: rgba(255, 255, 255, 0.5); }
#menuWindow [${HIDDEN_ATTR}] { display: none !important; }
`;

class ClanSearch {
    queries: Record<string, string> = {};
    menu: HTMLElement | null = document.getElementById("menuWindow");
    observer = new MutationObserver(() => this.scan());

    constructor(){
        if (!this.menu) return;
        const style = document.createElement("style");
        style.textContent = STYLE;
        document.head.append(style);
        this.observe();
        this.scan();
    }

    observe(): void{
        if (this.menu) this.observer.observe(this.menu, { childList: true, subtree: true });
    }

    activeTab(): string | null{
        const tab = this.menu?.querySelector(".bigMenTabs .bigMenTabA");
        if (!tab || !/windows\[12\]\.switchTab/.test(tab.getAttribute("onclick") ?? "")) return null;
        const name = tab.textContent?.trim() ?? "";
        return TABS.includes(name) ? name : null;
    }

    scan(): void{
        const tab = this.activeTab();
        const list = document.getElementById("clanErr");
        const existing = document.getElementById(INPUT_ID) as HTMLInputElement | null;
        if (!tab || !list){
            if (existing) this.mutate(() => existing.remove());
            return;
        }
        if (existing?.dataset.tab === tab && existing.nextElementSibling === list){
            this.mutate(() => this.filter(list, this.queries[tab] ?? ""));
            return;
        }
        const hadFocus = document.activeElement === existing;
        this.mutate(() => {
            existing?.remove();
            const input = this.createInput(tab);
            list.before(input);
            if (hadFocus) input.focus();
            this.filter(list, this.queries[tab] ?? "");
        });
    }

    createInput(tab: string): HTMLInputElement{
        const input = document.createElement("input");
        input.id = INPUT_ID;
        input.type = "search";
        input.className = "tSearch";
        input.placeholder = tab === "Requests" ? "Search requests" : "Search members";
        input.autocomplete = "off";
        input.spellcheck = false;
        input.dataset.tab = tab;
        input.value = this.queries[tab] ?? "";
        input.addEventListener("input", () => {
            this.queries[tab] = input.value;
            const list = document.getElementById("clanErr");
            if (list) this.mutate(() => this.filter(list, input.value));
        });
        input.addEventListener("keydown", (event) => {
            event.stopPropagation();
            if (event.key === "Escape" && input.value){
                event.preventDefault();
                input.value = "";
                input.dispatchEvent(new Event("input"));
            }
        });
        input.addEventListener("keyup", (event) => event.stopPropagation());
        return input;
    }

    filter(list: HTMLElement, query: string): void{
        const needle = query.trim().toLowerCase();
        for (const row of list.querySelectorAll(".settName")){
            const name = row.querySelector("a")?.textContent?.toLowerCase() ?? "";
            row.toggleAttribute(HIDDEN_ATTR, needle !== "" && !name.includes(needle));
        }
        for (const body of list.querySelectorAll(".setBodH")){
            const head = body.previousElementSibling;
            const empty = needle !== "" && body.querySelector(`.settName:not([${HIDDEN_ATTR}])`) === null;
            body.toggleAttribute(HIDDEN_ATTR, empty);
            if (head?.classList.contains("setHed") && !head.querySelector("#clanDeclineAll")) head.toggleAttribute(HIDDEN_ATTR, empty);
        }
    }

    mutate(change: () => void): void{
        this.observer.disconnect();
        change();
        this.observe();
    }
}

export default new ClanSearch();
