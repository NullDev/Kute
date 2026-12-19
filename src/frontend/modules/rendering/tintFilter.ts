export type TintMode = "multiply" | "overlay" | "soft-light" | "screen" | "color";

export const TINT_MODES: TintMode[] = ["multiply", "overlay", "soft-light", "screen", "color"];

const LUMA = [0.3, 0.59, 0.11];
const TABLE_SIZE = 256;
const IDENTITY_ROWS = ["1 0 0 0 0", "0 1 0 0 0", "0 0 1 0 0"];

type Blend = (backdrop: number, source: number) => number;

function channels(hex: string): number[]{
    const value = Number.parseInt(hex.slice(1), 16);
    return [(value >> 16) & 255, (value >> 8) & 255, value & 255].map((channel) => channel / 255);
}

function number(value: number): string{
    return String(Math.round(value * 1e5) / 1e5);
}

function overlay(backdrop: number, source: number): number{
    return backdrop <= 0.5 ? 2 * backdrop * source : 1 - 2 * (1 - backdrop) * (1 - source);
}

function softLight(backdrop: number, source: number): number{
    if (source <= 0.5) return backdrop - (1 - 2 * source) * backdrop * (1 - backdrop);
    const lifted = backdrop <= 0.25 ? ((16 * backdrop - 12) * backdrop + 4) * backdrop : Math.sqrt(backdrop);
    return backdrop + (2 * source - 1) * (lifted - backdrop);
}

function table(value: (input: number) => number): string{
    return Array.from({ length: TABLE_SIZE }, (_, index) => number(value(index / (TABLE_SIZE - 1)))).join(" ");
}

function matrix(rows: string[]): string{
    return `<feColorMatrix type="matrix" values="${rows.join(" ")}"/>`;
}

export interface Grade {
    brightness: number;
    contrast: number;
}

export const NEUTRAL_GRADE: Grade = { brightness: 1, contrast: 1 };

function gradeLine(grade: Grade): [number, number]{
    return [grade.contrast * grade.brightness, 0.5 * (1 - grade.contrast)];
}

export function isNeutral(grade: Grade): boolean{
    return grade.brightness === 1 && grade.contrast === 1;
}

function scaled(slopes: number[], offsets: number[], grade: Grade): string{
    const [k, o] = gradeLine(grade);
    const rows = slopes.map((slope, channel) => [0, 1, 2].map((column) => (column === channel ? number(k * slope) : "0")).join(" ") + ` 0 ${number(k * offsets[channel] + o)}`);
    return matrix([...rows, "0 0 0 1 0"]);
}

function curves(blend: Blend, tint: number[], strength: number, grade: Grade): string{
    const [k, o] = gradeLine(grade);
    const functions = ["R", "G", "B"].map((name, channel) => {
        const values = table((backdrop) => {
            const blended = backdrop + strength * (blend(backdrop, tint[channel]) - backdrop);
            return Math.min(1, Math.max(0, k * blended + o));
        });
        return `<feFunc${name} type="table" tableValues="${values}"/>`;
    });
    return `<feComponentTransfer>${functions.join("")}</feComponentTransfer>`;
}

function recolor(tint: number[], strength: number, grade: Grade): string{
    const [k, o] = gradeLine(grade);
    const luma = tint.reduce((sum, channel, index) => sum + channel * LUMA[index], 0);
    const below = luma - Math.min(...tint);
    const above = Math.max(...tint) - luma;
    const room = (light: number): number => Math.min(1, below > 1e-6 ? light / below : 1, above > 1e-6 ? (1 - light) / above : 1);

    const carry = matrix([...IDENTITY_ROWS, `${LUMA.join(" ")} 0 0`]);
    const clip = `<feComponentTransfer><feFuncA type="table" tableValues="${table((light) => 0.5 + 0.5 * room(light))}"/></feComponentTransfer>`;
    const rows = tint.map((channel, row) => {
        const offset = strength * (channel - luma);
        const weights = LUMA.map((weight, column) => number(k * (strength * weight + (column === row ? 1 - strength : 0))));
        return `${weights.join(" ")} ${number(2 * k * offset)} ${number(k * -offset + o)}`;
    });
    return carry + clip + matrix([...rows, "0 0 0 0 1"]);
}

export function tintPrimitives(color: string, strength: number, mode: TintMode, grade: Grade = NEUTRAL_GRADE): string{
    const tint = channels(color);
    if (strength <= 0) return scaled([1, 1, 1], [0, 0, 0], grade);
    switch (mode){
        case "screen":
            return scaled(tint.map((channel) => 1 - strength * channel), tint.map((channel) => strength * channel), grade);
        case "overlay":
            return curves(overlay, tint, strength, grade);
        case "soft-light":
            return curves(softLight, tint, strength, grade);
        case "color":
            return recolor(tint, strength, grade);
        default:
            return scaled(tint.map((channel) => 1 - strength + strength * channel), [0, 0, 0], grade);
    }
}
