type Child = Node | string | null | undefined | false;

const VECTOR_PX = 128;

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

export async function decodeImage(dataUrl: string): Promise<ImageBitmap>{
    const type = dataUrl.slice("data:".length, dataUrl.indexOf(";"));
    if (type !== "image/svg+xml"){
        const bytes = Uint8Array.from(atob(dataUrl.slice(dataUrl.indexOf(",") + 1)), (char) => char.charCodeAt(0));
        return createImageBitmap(new Blob([bytes], { type }));
    }
    const image = new Image();
    image.src = dataUrl;
    await image.decode();
    const canvas = new OffscreenCanvas(VECTOR_PX, VECTOR_PX);
    const scale = VECTOR_PX / Math.max(image.naturalWidth, image.naturalHeight, 1);
    const width = (image.naturalWidth * scale) || VECTOR_PX;
    const height = (image.naturalHeight * scale) || VECTOR_PX;
    canvas.getContext("2d")?.drawImage(image, (VECTOR_PX - width) / 2, (VECTOR_PX - height) / 2, width, height);
    return canvas.transferToImageBitmap();
}

export function drawIcon(canvas: HTMLCanvasElement, dataUrl: string): void{
    decodeImage(dataUrl)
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
