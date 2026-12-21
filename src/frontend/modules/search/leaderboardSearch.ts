import { createSearchInput, matches, setHidden, SEARCH_CLASS } from "./searchInput";

const NAME_HEADERS: Record<string, string> = { Player: "Search players", Clan: "Search clans", Team: "Search teams" };
const OBSERVE: MutationObserverInit = { childList: true, subtree: true, characterData: true };

class LeaderboardSearch {
    queries: Record<string, string> = {};
    pop: HTMLElement | null = document.getElementById("genericPop");
    observer = new MutationObserver(() => this.scan());

    constructor(){
        if (!this.pop) return;
        this.observe();
        this.scan();
    }

    observe(): void{
        if (this.pop) this.observer.observe(this.pop, OBSERVE);
    }

    scan(): void{
        if (!this.pop) return;
        const view = this.pop.querySelector(".category-view");
        const stale = [...this.pop.querySelectorAll<HTMLInputElement>(`input.${SEARCH_CLASS}`)];
        if (!view && stale.length === 0) return;
        const tables = view ? [...view.querySelectorAll<HTMLTableElement>("table.data-table")] : [];
        const focused = stale.find((input) => input === document.activeElement)?.dataset.key;
        this.mutate(() => {
            const kept = new Set<HTMLInputElement>();
            for (const table of tables){
                const input = this.attach(view as Element, table, focused);
                if (input) kept.add(input);
            }
            for (const input of stale) if (!kept.has(input)) input.remove();
        });
    }

    attach(view: Element, table: HTMLTableElement, focused: string | undefined): HTMLInputElement | null{
        const headers = table.tHead?.rows[0]?.cells ?? table.closest(".table-area")?.querySelector<HTMLTableElement>("table.header-table")?.tHead?.rows[0]?.cells;
        if (!headers) return null;
        const column = [...headers].findIndex((cell) => (cell.textContent?.trim() ?? "") in NAME_HEADERS);
        if (column < 0) return null;
        const header = headers[column].textContent?.trim() ?? "";
        const key = `${view.querySelector(".view-title")?.textContent?.trim() ?? "KrunkCup"}/${header}`;
        const anchor = table.closest(".table-area") ?? table.closest(".table-wrapper") ?? table;
        const previous = anchor.previousElementSibling;
        let input = previous instanceof HTMLInputElement && previous.classList.contains(SEARCH_CLASS) && previous.dataset.key === key ? previous : null;
        if (!input){
            input = createSearchInput(NAME_HEADERS[header], this.queries[key] ?? "", (value) => {
                this.queries[key] = value;
                this.scan();
            });
            input.dataset.key = key;
            input.style.margin = "10px 0";
            anchor.before(input);
            if (focused === key) input.focus();
        }
        this.filter(table, column, this.queries[key] ?? "");
        return input;
    }

    filter(table: HTMLTableElement, column: number, query: string): void{
        for (const body of table.tBodies){
            for (const row of body.rows) setHidden(row, !matches(row.cells[column]?.textContent, query));
        }
    }

    mutate(change: () => void): void{
        this.observer.disconnect();
        change();
        this.observe();
    }
}

export default new LeaderboardSearch();
