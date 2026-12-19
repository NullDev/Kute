import { kute } from "../client";

const SOUND_PATH = "/sound/headshot_0.mp3";
const SOUND_URL = `https://assets.krunker.io${SOUND_PATH}`;

function savedVolume(key: string, fallback: number): number{
    const value = Number.parseFloat(localStorage.getItem(`kro_setngss_${key}`) ?? "");
    return Number.isFinite(value) ? Math.min(Math.max(value, 0), 1) : fallback;
}

function gameSoundUrl(): string | null{
    try {
        const sound = window.SOUND as { sounds?: Record<string, { _src?: unknown } | undefined> } | undefined;
        const src = sound?.sounds?.headshot_0?._src;
        const url = Array.isArray(src) ? src[0] : src;
        return typeof url === "string" && url.length > 0 ? url : null;
    }
    catch {
        return null;
    }
}

function defaultSoundUrl(): string{
    const entry = performance.getEntriesByType("resource").find((resource) => resource.name.includes(SOUND_PATH));
    return entry?.name ?? SOUND_URL;
}

class HsSound {
    observer = new MutationObserver((mutations) => this.parseChat(mutations));
    context: AudioContext | null = null;
    buffer: Promise<AudioBuffer | null> | null = null;
    bufferUrl = "";

    constructor(){
        kute.settings.toggleHsSound = (enabled): void => this.toggle(enabled);
        this.toggle(true);
    }

    toggle(enabled: boolean): void{
        this.observer.disconnect();
        if (!enabled) return;
        for (const id of ["chatList", "killFeed"]){
            const list = document.getElementById(id);
            if (list) this.observer.observe(list, { childList: true });
        }
        this.load();
    }

    load(): Promise<AudioBuffer | null>{
        const url = gameSoundUrl() ?? defaultSoundUrl();
        if (this.buffer && url === this.bufferUrl) return this.buffer;
        this.context ??= new AudioContext();
        const {context} = this;
        this.bufferUrl = url;
        const buffer = fetch(url)
            .then((response) => (response.ok ? response.arrayBuffer() : Promise.reject(new Error(String(response.status)))))
            .then((data) => context.decodeAudioData(data))
            .catch(() => {
                if (this.buffer === buffer) this.buffer = null;
                return null;
            });
        this.buffer = buffer;
        return buffer;
    }

    async play(): Promise<void>{
        const volume = savedVolume("sound", 0.8) * savedVolume("playerVolume", 1);
        if (volume <= 0) return;
        const buffer = await this.load();
        const {context} = this;
        if (!buffer || !context) return;
        if (context.state === "suspended") await context.resume().catch(() => undefined);
        const gain = context.createGain();
        gain.gain.value = volume;
        gain.connect(context.destination);
        const source = context.createBufferSource();
        source.buffer = buffer;
        source.connect(gain);
        source.start();
    }

    parseChat(mutations: MutationRecord[]): void{
        for (const mutation of mutations){
            for (const newNode of mutation.addedNodes){
                if (!(newNode instanceof HTMLElement) || newNode.tagName !== "DIV") continue;

                const messageSpan = newNode.querySelector("span.chatMsg, span.killfeedMsg");
                if (!messageSpan || !messageSpan.querySelector("img")) continue;
                if (messageSpan.querySelector("img[src*='headshot_0']")) continue;

                const firstColoredSpan = messageSpan.querySelector("span[style*='color:#'], span[style*='color: rgb']");
                if (!(firstColoredSpan instanceof HTMLElement)) continue;
                const spanColor = firstColoredSpan.style.color.trim().toLowerCase();
                const spanText = firstColoredSpan.textContent.trim();

                if (spanColor === "rgb(255, 255, 255)" && spanText === "You") this.play().catch(() => undefined);
            }
        }
    }
}

export default new HsSound();
