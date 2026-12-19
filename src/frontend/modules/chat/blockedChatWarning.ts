const WORD_CHAR = /[\p{L}\p{N}]/u;
const BLOCKED_PATTERNS = [
    ...["null", "client", "dot", "d0t", "nig", "sid"].map((part) => new RegExp(part, "iu")),
    /(?<![\p{L}\p{N}])fu+(?![\p{L}\p{N}])/iu,
];
const ECHO_WINDOW_MS = 4000;
const WARNING_COLOR = "#ff5a5a";

export type BlockedMatch = { match: string, word: string };

/**
 * @param {string} text
 * @return {BlockedMatch | null} the first blocked part of the text and the word it sits in
 */
export function blockedWord(text: string): BlockedMatch | null{
    let start = Infinity;
    let end = 0;
    for (const pattern of BLOCKED_PATTERNS){
        const found = pattern.exec(text);
        if (found && found.index < start){
            start = found.index;
            end = found.index + found[0].length;
        }
    }
    if (start === Infinity) return null;
    let wordStart = start;
    let wordEnd = end;
    while (wordStart > 0 && WORD_CHAR.test(text[wordStart - 1])) wordStart--;
    while (wordEnd < text.length && WORD_CHAR.test(text[wordEnd])) wordEnd++;
    return { match: text.slice(start, end), word: text.slice(wordStart, wordEnd) };
}

/**
 * @param {BlockedMatch} blocked
 * @return {string} the blocked part, with the word around it when it is only part of one
 */
export function describeBlocked({ match, word }: BlockedMatch): string{
    if (word.toLowerCase() === match.toLowerCase()) return `"${match}"`;
    return `"${match}" (in "${word}")`;
}

/**
 * @param {string} sent
 * @param {string} shown
 * @return {boolean} whether the shown line is the sent one, censored characters included
 */
export function sameMessage(sent: string, shown: string): boolean{
    const plain = (text: string): string => text.replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, "").trim().replace(/\s+/g, " ");
    const a = plain(sent);
    const b = plain(shown);
    if (a.length !== b.length || a.length === 0) return false;
    for (let i = 0; i < a.length; i++){
        if (a[i] !== b[i] && b[i] !== "*") return false;
    }
    return true;
}

class BlockedChatWarning {
    chatList: HTMLElement | null = null;
    chatInput: HTMLInputElement | null = null;
    typed = "";
    pending: { text: string, blocked: BlockedMatch, at: number }[] = [];
    observer: MutationObserver;

    constructor(){
        this.observer = new MutationObserver((mutations) => {
            if (this.pending.length === 0) return;
            for (const mutation of mutations) for (const node of mutation.addedNodes) this.check(node);
        });
        this.attach();
    }

    onInput = (): void => {
        this.typed = this.chatInput?.value ?? "";
    };

    onKey = (event: KeyboardEvent): void => {
        if (event.key !== "Enter" || event.isComposing) return;
        const text = this.chatInput?.value || this.typed;
        this.typed = "";
        const blocked = blockedWord(text);
        if (!blocked) return;
        const now = performance.now();
        this.pending = this.pending.filter((entry) => now - entry.at < ECHO_WINDOW_MS);
        this.pending.push({ text, blocked, at: now });
    };

    check(node: Node): void{
        if (!(node instanceof HTMLElement) || node.dataset.tab !== "-1") return;
        const item = node.querySelector(".chatItem");
        const message = item?.querySelector(".chatMsg");
        if (!item || !message || item.firstChild === message || item.querySelector(".tradeMsg")) return;
        const now = performance.now();
        const index = this.pending.findIndex((entry) => now - entry.at < ECHO_WINDOW_MS && sameMessage(entry.text, message.textContent ?? ""));
        if (index === -1) return;
        const [{ blocked }] = this.pending.splice(index, 1);
        const warning = document.createElement("span");
        warning.className = "chatMsg";
        warning.style.color = WARNING_COLOR;
        warning.textContent = ` \u200EMessage not sent. Krunker blocks ${describeBlocked(blocked)} in chat, nobody else saw it.\u200E`;
        item.append(document.createElement("br"), warning);
        if (this.chatList) this.chatList.scrollTop = 1e9;
    }

    attach(): void{
        this.chatList = document.getElementById("chatList");
        const input = document.getElementById("chatInput");
        this.chatInput = input instanceof HTMLInputElement ? input : null;
        if (!this.chatList || !this.chatInput) return;
        this.chatInput.addEventListener("input", this.onInput);
        this.chatInput.addEventListener("keydown", this.onKey, { capture: true });
        this.observer.observe(this.chatList, { childList: true });
    }
}

export default new BlockedChatWarning();
