import { createSearchInput, matches, setHidden, HIDDEN_ATTR } from "./searchInput";

const INPUT_ID = "kuteClanSearch";
const TABS = ["Members", "Requests"];

class ClanSearch {
    queries: Record<string, string> = {};
    menu: HTMLElement | null = document.getElementById("menuWindow");
    observer = new MutationObserver(() => this.scan());

    constructor(){
        if (!this.menu) return;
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
            const input = createSearchInput(tab === "Requests" ? "Search requests" : "Search members", this.queries[tab] ?? "", (value) => {
                this.queries[tab] = value;
                const current = document.getElementById("clanErr");
                if (current) this.mutate(() => this.filter(current, value));
            });
            input.id = INPUT_ID;
            input.style.marginTop = "14px";
            input.dataset.tab = tab;
            list.before(input);
            if (hadFocus) input.focus();
            this.filter(list, this.queries[tab] ?? "");
        });
    }

    filter(list: HTMLElement, query: string): void{
        for (const row of list.querySelectorAll(".settName")) setHidden(row, !matches(row.querySelector("a")?.textContent, query));
        for (const body of list.querySelectorAll(".setBodH")){
            const head = body.previousElementSibling;
            const empty = query.trim() !== "" && body.querySelector(`.settName:not([${HIDDEN_ATTR}])`) === null;
            setHidden(body, empty);
            if (head?.classList.contains("setHed") && !head.querySelector("#clanDeclineAll")) setHidden(head, empty);
        }
    }

    mutate(change: () => void): void{
        this.observer.disconnect();
        change();
        this.observe();
    }
}

export default new ClanSearch();
