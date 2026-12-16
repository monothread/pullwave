import type { PageBox } from '@shared/mangaStudio';
import { patchesOf, shrinkPixels, spreadPixels } from './letterPatches';
import { areaOf, clipBox, expandBox } from './pageRegions';
import { forEachPixel, luminanceOf, type Raster } from './textEraser';

export type InkTone = 'dark' | 'light';

export interface ArtLetters {
    area: PageBox;
    mask: Uint8Array;
    tone: InkTone;
}

interface Candidate {
    tone: InkTone;
    letters: Uint8Array;
    score: number;
}

const THRESHOLDS: ReadonlyArray<{ tone: InkTone; limit: number }> = [
    { tone: 'dark', limit: 50 },
    { tone: 'dark', limit: 90 },
    { tone: 'light', limit: 235 },
    { tone: 'light', limit: 205 }
];
const GLYPH_AREA = 1.3;
const PADDING = 0.25;
const MIN_PADDING = 6;
const MAX_SPAN = 1.8;
const MAX_THICKNESS = 0.34;
const MIN_SIZE = 6;
const MIN_COVERAGE = 0.6;
const MIN_CONTRAST = 0.25;
const OUTLINE = 0.16;
const MIN_OUTLINE = 3;
const MAX_OUTLINE = 10;

export function glyphSizeOf(text: PageBox, source: string): number {
    const glyphs = Math.max(1, [...source.replace(/\s/g, '')].length);
    return Math.sqrt(areaOf(text) / (glyphs * GLYPH_AREA));
}

function lettersIn(ink: Uint8Array, width: number, height: number, glyph: number): Uint8Array {
    const patches = patchesOf(ink, 1, width, height);
    const isLetter = patches.sizes.map((size, label) => {
        return size >= MIN_SIZE && patches.touchesEdge[label] === false && (patches.spans[label] as number) <= glyph * MAX_SPAN;
    });
    const cores = shrinkPixels(ink, width, height, Math.max(1, Math.round((glyph * MAX_THICKNESS) / 2)));
    cores.forEach((core, position) => {
        if (core === 1) {
            isLetter[patches.labels[position] as number] = false;
        }
    });
    return Uint8Array.from(patches.labels, (label) => {
        return label !== -1 && isLetter[label] === true ? 1 : 0;
    });
}

function coverageOf(letters: Uint8Array, width: number, height: number, text: PageBox, glyph: number): number {
    const columns = Math.max(1, Math.round((text.right - text.left) / glyph));
    const rows = Math.max(1, Math.round((text.bottom - text.top) / glyph));
    const filled = new Uint8Array(columns * rows);
    letters.forEach((letter, position) => {
        if (letter === 1) {
            const x = position % width;
            const column = Math.min(columns - 1, Math.floor((x / width) * columns));
            const row = Math.min(rows - 1, Math.floor(((position - x) / width / height) * rows));
            filled[row * columns + column] = 1;
        }
    });
    return filled.reduce((total, cell) => {
        return total + cell;
    }, 0) / filled.length;
}

function contrastOf(luminance: Uint8Array, letters: Uint8Array, width: number, height: number): number {
    const near = spreadPixels(letters, width, height, 1);
    const around = spreadPixels(letters, width, height, 3);
    const sums = { ink: 0, inkCount: 0, ring: 0, ringCount: 0 };
    letters.forEach((letter, position) => {
        if (letter === 1) {
            sums.ink += luminance[position] as number;
            sums.inkCount += 1;
        } else if (around[position] === 1 && near[position] === 0) {
            sums.ring += luminance[position] as number;
            sums.ringCount += 1;
        }
    });
    return sums.inkCount === 0 || sums.ringCount === 0 ? 0 : Math.abs(sums.ink / sums.inkCount - sums.ring / sums.ringCount) / 255;
}

export function findArtLetters(raster: Raster, text: PageBox, source: string): ArtLetters | null {
    const glyph = glyphSizeOf(text, source);
    const area = clipBox(expandBox(text, Math.max(MIN_PADDING, glyph * PADDING)), { left: 0, top: 0, right: raster.width, bottom: raster.height });
    const width = area.right - area.left;
    const height = area.bottom - area.top;
    if (width <= 0 || height <= 0) {
        return null;
    }
    const luminance = new Uint8Array(width * height);
    forEachPixel(raster, area, (offset, position) => {
        luminance[position] = luminanceOf(raster.data[offset] as number, raster.data[offset + 1] as number, raster.data[offset + 2] as number);
    });
    const best = THRESHOLDS.reduce<Candidate | null>((found, { tone, limit }) => {
        const ink = luminance.map((value) => {
            return (tone === 'dark' ? value < limit : value > limit) ? 1 : 0;
        });
        const letters = lettersIn(ink, width, height, glyph);
        const coverage = coverageOf(letters, width, height, text, glyph);
        const contrast = contrastOf(luminance, letters, width, height);
        const score = coverage >= MIN_COVERAGE && contrast >= MIN_CONTRAST ? coverage * contrast : 0;
        return score > (found?.score ?? 0) ? { tone, letters, score } : found;
    }, null);
    if (best === null) {
        return null;
    }
    const outline = Math.min(MAX_OUTLINE, Math.max(MIN_OUTLINE, Math.round(glyph * OUTLINE)));
    return { area, mask: spreadPixels(best.letters, width, height, outline), tone: best.tone };
}
