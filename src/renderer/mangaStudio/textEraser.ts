import type { PageBox, PageRegion } from '@shared/mangaStudio';
import { forEachNear, patchesOf, spreadPixels, type Patches } from './letterPatches';
import { clipBox, expandBox } from './pageRegions';

export interface Raster {
    data: Uint8ClampedArray;
    width: number;
    height: number;
}

export type Rgb = readonly [number, number, number];

export interface Erasure {
    area: PageBox;
    mask: Uint8Array;
    background: Rgb;
}

export const INK_DIFFERENCE = 48;
export const CALM_DIFFERENCE = 24;
export const CALM_SHARE_IN_BUBBLE = 0.8;
export const CALM_SHARE_OUTSIDE = 0.93;
const LUMINANCE_BINS = 32;
const BIN_SHIFT = 3;
const MIN_PADDING = 4;
const PADDING_PER_WIDTH = 200;
const MIN_SPREAD = 2;
const SPREAD_PER_WIDTH = 400;
const NOISE_DIFFERENCE = 4;
const NOISE_REACH = 8;
const LETTER_STRENGTH_SHARE = 0.5;
const CROSSING_GROWTH_PER_WIDTH = 30;
const LONGEST_CROSSING_PER_WIDTH = 15;

export function luminanceOf(red: number, green: number, blue: number): number {
    return 0.299 * red + 0.587 * green + 0.114 * blue;
}

export function differenceAt(raster: Raster, offset: number, color: Rgb): number {
    return Math.max(
        Math.abs((raster.data[offset] as number) - color[0]),
        Math.abs((raster.data[offset + 1] as number) - color[1]),
        Math.abs((raster.data[offset + 2] as number) - color[2])
    );
}

export function forEachPixel(raster: Raster, area: PageBox, visit: (offset: number, position: number) => void): void {
    let position = 0;
    for (let y = area.top; y < area.bottom; y += 1) {
        for (let x = area.left; x < area.right; x += 1) {
            visit((y * raster.width + x) * 4, position);
            position += 1;
        }
    }
}

function backgroundOf(raster: Raster, area: PageBox): Rgb {
    const bins = new Float64Array(LUMINANCE_BINS * 4);
    forEachPixel(raster, area, (offset) => {
        const red = raster.data[offset] as number;
        const green = raster.data[offset + 1] as number;
        const blue = raster.data[offset + 2] as number;
        const bin = (Math.min(255, Math.round(luminanceOf(red, green, blue))) >> BIN_SHIFT) * 4;
        bins[bin] = (bins[bin] as number) + 1;
        bins[bin + 1] = (bins[bin + 1] as number) + red;
        bins[bin + 2] = (bins[bin + 2] as number) + green;
        bins[bin + 3] = (bins[bin + 3] as number) + blue;
    });
    let best = 0;
    for (let bin = 4; bin < bins.length; bin += 4) {
        if ((bins[bin] as number) > (bins[best] as number)) {
            best = bin;
        }
    }
    const count = bins[best] as number;
    return [Math.round((bins[best + 1] as number) / count), Math.round((bins[best + 2] as number) / count), Math.round((bins[best + 3] as number) / count)];
}

function largestOf(sizes: readonly number[]): number {
    return sizes.reduce((best, size, label) => {
        return size > (sizes[best] as number) ? label : best;
    }, 0);
}

function outsideOf(paper: Patches): Uint8Array {
    const inside = largestOf(paper.sizes);
    return Uint8Array.from(paper.labels, (label) => {
        return label !== -1 && label !== inside && paper.touchesEdge[label] === true ? 1 : 0;
    });
}

interface StrokeTraits {
    strengths: number[];
    sizesInCore: number[];
    sizesWithinCore: number[];
}

function traitsOf({ labels, sizes }: Patches, differences: Uint8Array, isInCore: Uint8Array, isWithinCore: Uint8Array): StrokeTraits {
    const strengths = new Array<number>(sizes.length).fill(0);
    const sizesInCore = new Array<number>(sizes.length).fill(0);
    const sizesWithinCore = new Array<number>(sizes.length).fill(0);
    labels.forEach((label, position) => {
        if (label !== -1) {
            strengths[label] = Math.max(strengths[label] as number, differences[position] as number);
            sizesInCore[label] = (sizesInCore[label] as number) + (isInCore[position] as number);
            sizesWithinCore[label] = (sizesWithinCore[label] as number) + (isWithinCore[position] as number);
        }
    });
    return { strengths, sizesInCore, sizesWithinCore };
}

function lettersOf(strokes: Patches, { strengths, sizesInCore, sizesWithinCore }: StrokeTraits, outside: Uint8Array, width: number, height: number, longestCrossing: number): Uint8Array {
    const strongest = strengths.reduce((best, strength) => {
        return Math.max(best, strength);
    }, 0);
    const isLetter = strokes.touchesEdge.map((reachesEdge, label) => {
        const isWithin = sizesWithinCore[label] === strokes.sizes[label];
        const isShortCrossing = (sizesInCore[label] as number) > 0 && (strokes.spans[label] as number) <= longestCrossing;
        return (isWithin || isShortCrossing) && !reachesEdge && (strengths[label] as number) >= strongest * LETTER_STRENGTH_SHARE;
    });
    strokes.labels.forEach((label, position) => {
        if (label !== -1 && isLetter[label] === true) {
            forEachNear(position, width, height, 'straight', (near) => {
                if (outside[near] === 1) {
                    isLetter[label] = false;
                }
            });
        }
    });
    return Uint8Array.from(strokes.labels, (label) => {
        return label !== -1 && isLetter[label] === true ? 1 : 0;
    });
}

function grownWithin(core: PageBox, bounds: PageBox, growth: number): PageBox {
    return {
        left: Math.min(core.left, Math.max(core.left - growth, bounds.left)),
        top: Math.min(core.top, Math.max(core.top - growth, bounds.top)),
        right: Math.max(core.right, Math.min(core.right + growth, bounds.right)),
        bottom: Math.max(core.bottom, Math.min(core.bottom + growth, bounds.bottom))
    };
}

function pixelsIn(box: PageBox, area: PageBox): Uint8Array {
    const width = area.right - area.left;
    return Uint8Array.from({ length: width * (area.bottom - area.top) }, (_unused, position) => {
        const x = area.left + (position % width);
        const y = area.top + Math.floor(position / width);
        return x >= box.left && x < box.right && y >= box.top && y < box.bottom ? 1 : 0;
    });
}

function markOutsideOfCore(outside: Uint8Array, ink: Uint8Array, core: PageBox, area: PageBox): void {
    const areaWidth = area.right - area.left;
    const width = core.right - core.left;
    const height = core.bottom - core.top;
    const positionInArea = (position: number): number => {
        return (core.top - area.top + Math.floor(position / width)) * areaWidth + core.left - area.left + (position % width);
    };
    const inkOfCore = Uint8Array.from({ length: width * height }, (_unused, position) => {
        return ink[positionInArea(position)] as number;
    });
    outsideOf(patchesOf(inkOfCore, 0, width, height)).forEach((isOutside, position) => {
        if (isOutside === 1) {
            outside[positionInArea(position)] = 1;
        }
    });
}

export function findText(raster: Raster, region: PageRegion): Erasure | null {
    const padding = Math.max(MIN_PADDING, Math.round(raster.width / PADDING_PER_WIDTH));
    const page: PageBox = { left: 0, top: 0, right: raster.width, bottom: raster.height };
    const core = clipBox(expandBox(region.text, padding), page);
    const shortSide = Math.min(region.text.right - region.text.left, region.text.bottom - region.text.top);
    const growth = Math.round(Math.min(shortSide / 2, raster.width / CROSSING_GROWTH_PER_WIDTH));
    const area = region.inBubble ? grownWithin(core, clipBox(region.bounds, page), growth) : core;
    const width = area.right - area.left;
    const height = area.bottom - area.top;
    if (core.right <= core.left || core.bottom <= core.top) {
        return null;
    }
    const background = backgroundOf(raster, core);
    const differences = new Uint8Array(width * height);
    forEachPixel(raster, area, (offset, position) => {
        differences[position] = differenceAt(raster, offset, background);
    });
    const ink = differences.map((difference) => {
        return difference > INK_DIFFERENCE ? 1 : 0;
    });
    const outside = outsideOf(patchesOf(ink, 0, width, height));
    markOutsideOfCore(outside, ink, core, area);
    const isInCore = pixelsIn(core, area);
    const strokes = patchesOf(ink, 1, width, height);
    const letters = lettersOf(strokes, traitsOf(strokes, differences, isInCore, pixelsIn(expandBox(core, -1), area)), outside, width, height, Math.min(shortSide, raster.width / LONGEST_CROSSING_PER_WIDTH));
    if (!letters.includes(1)) {
        return null;
    }
    const near = spreadPixels(letters, width, height, Math.max(MIN_SPREAD, Math.round(raster.width / SPREAD_PER_WIDTH)));
    const noisy = spreadPixels(letters, width, height, NOISE_REACH);
    const coreSize = (core.right - core.left) * (core.bottom - core.top);
    let quiet = 0;
    const mask = letters.map((letter, position) => {
        const difference = differences[position] as number;
        const isPaper = ink[position] === 0 && outside[position] === 0;
        const isMasked = letter === 1 || (isPaper && (near[position] === 1 || (noisy[position] === 1 && difference > NOISE_DIFFERENCE && difference <= CALM_DIFFERENCE)));
        quiet += isInCore[position] === 1 && (isMasked || difference <= CALM_DIFFERENCE) ? 1 : 0;
        return isMasked ? 1 : 0;
    });
    return quiet / coreSize >= (region.inBubble ? CALM_SHARE_IN_BUBBLE : CALM_SHARE_OUTSIDE) ? { area, mask, background } : null;
}
