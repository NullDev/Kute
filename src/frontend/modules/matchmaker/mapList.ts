import { OFFICIAL_MAPS, mapModes, officialMaps } from "../shared/maps";
import { MAP_FILTER, RAID_MAPS, mapKind, normalizeMap, type MapKind } from "./filter";

const CACHE_KEY = "kute_mm_maps";
const RECHECK_MS = 7 * 24 * 60 * 60 * 1000;

interface LearnedMap {
    name: string;
    kind: MapKind;
    at: number;
}

type LearnedMaps = Record<string, LearnedMap>;

const BUNDLED = { normal: MAP_FILTER, raid: RAID_MAPS };

function readLearned(): LearnedMaps{
    try {
        const stored = JSON.parse(localStorage.getItem(CACHE_KEY) ?? "{}");
        return Object.fromEntries(Object.entries((stored ?? {}) as LearnedMaps).filter(
            ([id, map]) => Number(id) >= OFFICIAL_MAPS.length && typeof map?.name === "string",
        ));
    }
    catch {
        return {};
    }
}

function writeLearned(maps: LearnedMaps): void{
    try {
        localStorage.setItem(CACHE_KEY, JSON.stringify(maps));
    }
    catch {}
}

export function pickerMaps(kind: "normal" | "raid"): string[]{
    const names = [...BUNDLED[kind]];
    const known = new Set(names.map(normalizeMap));
    for (const map of Object.values(readLearned())){
        if (map.kind === kind && !known.has(normalizeMap(map.name))) names.push(map.name);
    }
    return names;
}

export function mapIds(): Map<string, number>{
    const ids = new Map(OFFICIAL_MAPS.map((name, id) => [normalizeMap(name), id]));
    for (const [id, map] of Object.entries(readLearned())) ids.set(normalizeMap(map.name), Number(id));
    return ids;
}

export async function learnMaps(): Promise<boolean>{
    const learned = readLearned();
    let changed = false;
    for (const [id, name] of await officialMaps()){
        if (id < OFFICIAL_MAPS.length) continue;
        const known = learned[id];
        if (known?.name === name && (known.kind !== "other" || Date.now() - known.at < RECHECK_MS)) continue;
        const modes = await mapModes(id);
        if (modes === null) continue;
        learned[id] = { name, kind: mapKind(modes), at: Date.now() };
        changed = true;
    }
    if (changed) writeLearned(learned);
    return changed;
}
