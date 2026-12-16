type Child = Node | string | null | undefined | false;

export function on(target: EventTarget, type: string, handler: (event: any) => void, options?: AddEventListenerOptions): void{
    target.addEventListener(type, (event) => {
        if (event.isTrusted) handler(event);
    }, options);
}

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> | null = null, ...children: Child[]): HTMLElementTagNameMap[K]{
    const element = document.createElement(tag);
    for (const [key, value] of Object.entries(props ?? {})){
        if (value === undefined || value === null) continue;
        if (key.startsWith("on") && typeof value === "function") on(element, key.slice(2), value as (event: Event) => void);
        else (element as any)[key] = value;
    }
    element.append(...children.filter((child): child is Node | string => child !== null && child !== undefined && child !== false));
    return element;
}

export function drawIcon(canvas: HTMLCanvasElement, dataUrl: string): void{
    const bytes = Uint8Array.from(atob(dataUrl.slice(dataUrl.indexOf(",") + 1)), (char) => char.charCodeAt(0));
    createImageBitmap(new Blob([bytes], { type: "image/webp" }))
        .then((bitmap) => {
            canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
            bitmap.close();
        })
        .catch(() => {});
}

export function shadowHost(css: string, open: boolean): { host: HTMLDivElement, root: HTMLDivElement }{
    const host = document.createElement("div");
    const shadow = host.attachShadow({ mode: open ? "open" : "closed" });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    shadow.adoptedStyleSheets = [sheet];
    const root = h("div", { className: "root" });
    for (const type of ["keydown", "keyup", "keypress", "wheel", "contextmenu"]) root.addEventListener(type, (event) => event.stopPropagation());
    shadow.append(root);
    return { host, root };
}
