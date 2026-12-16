import { kute } from "../../client";

const STYLE_ID = "kute_fontMetrics";
const FAMILY = "gamefont";
const FONT_FILE = "FrVrKrunkerBold2.ttf";
const OVERRIDES = "ascent-override: 150%; descent-override: 25%; line-gap-override: 0%;";
const SYNTHESIS = ":root { font-synthesis-weight: none; }";

interface FontRule {
    node: Element;
    src: string;
}

function absoluteSrc(src: string, base: string): string | null{
    const url = /url\(\s*["']?([^"')]+)["']?\s*\)/.exec(src)?.[1];
    if (!url) return null;
    try {
        return new URL(url, base).href;
    }
    catch {
        return null;
    }
}

function gameFontRule(): FontRule | null{
    let found: FontRule | null = null;
    for (const sheet of Array.from(document.styleSheets)){
        const node = sheet.ownerNode;
        if (!(node instanceof Element) || node.id === STYLE_ID) continue;
        let rules: CSSRuleList;
        try {
            rules = sheet.cssRules;
        }
        catch {
            continue;
        }
        for (const rule of Array.from(rules)){
            if (!(rule instanceof CSSFontFaceRule)) continue;
            if (rule.style.getPropertyValue("font-family").replace(/["']/g, "").trim().toLowerCase() !== FAMILY) continue;
            const src = absoluteSrc(rule.style.getPropertyValue("src"), sheet.href ?? document.baseURI);
            found = src ? { node, src } : null;
        }
    }
    return found?.src.split(/[?#]/)[0].endsWith(`/${FONT_FILE}`) ? found : null;
}

class FontMetrics {
    constructor(){
        kute.settings.toggleFontMetrics = (enabled): void => this.toggle(enabled);
        this.toggle(true);
    }

    toggle(enabled: boolean): void{
        document.getElementById(STYLE_ID)?.remove();
        if (!enabled || kute.platform !== "linux") return;
        const rule = gameFontRule();
        if (!rule) return;
        const style = document.createElement("style");
        style.id = STYLE_ID;
        style.textContent = `@font-face { font-family: "GameFont"; src: url(${JSON.stringify(rule.src)}); ${OVERRIDES} }\n${SYNTHESIS}`;
        rule.node.after(style);
    }
}

export default new FontMetrics();
