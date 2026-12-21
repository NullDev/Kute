export const HIDDEN_ATTR = "data-kute-hidden";
export const SEARCH_CLASS = "kuteSearch";

const STYLE = `
.${SEARCH_CLASS} { color: #fff; background-color: rgba(0, 0, 0, 0.5); }
.${SEARCH_CLASS}::placeholder { color: rgba(255, 255, 255, 0.5); }
[${HIDDEN_ATTR}] { display: none !important; }
`;

let styled = false;

export function createSearchInput(placeholder: string, value: string, onChange: (value: string) => void): HTMLInputElement{
    if (!styled){
        styled = true;
        const style = document.createElement("style");
        style.textContent = STYLE;
        document.head.append(style);
    }
    const input = document.createElement("input");
    input.type = "search";
    input.className = `tSearch ${SEARCH_CLASS}`;
    input.placeholder = placeholder;
    input.autocomplete = "off";
    input.spellcheck = false;
    input.value = value;
    input.addEventListener("input", () => onChange(input.value));
    input.addEventListener("keydown", (event) => {
        event.stopPropagation();
        if (event.key === "Escape" && input.value){
            event.preventDefault();
            input.value = "";
            onChange("");
        }
    });
    input.addEventListener("keyup", (event) => event.stopPropagation());
    return input;
}

export function matches(text: string | null | undefined, query: string): boolean{
    const needle = query.trim().toLowerCase();
    return needle === "" || (text ?? "").toLowerCase().includes(needle);
}

export function setHidden(element: Element, hidden: boolean): void{
    if (element.hasAttribute(HIDDEN_ATTR) !== hidden) element.toggleAttribute(HIDDEN_ATTR, hidden);
}
