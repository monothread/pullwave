import type { PageBox, PageRegion } from '@shared/mangaStudio';
import { glyphSizeOf } from './artLetters';
import { clipBox } from './pageRegions';
import { differenceAt, forEachPixel, INK_DIFFERENCE, type Erasure, type Raster } from './textEraser';

export const LINE_HEIGHT = 1.15;
export const SIDE_MARGIN = 0.35;
const MIN_SIZE = 8;
const MIN_SIZE_PER_WIDTH = 0.008;
const MAX_SIZE_PER_WIDTH = 0.05;
const GROWTH = 1.15;
const MIN_WORD_PIECE = 3;
const ART_GROWTH = 3;
const UNSPACED_SCRIPT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;
const UNSPACED_TOKENS = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{P}\p{M}ー]|[^\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{P}\p{M}ー]+(?:\p{P}[^\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{P}\p{M}ー]+)*|\s+/gu;
const STAYS_WITH_PREVIOUS = /^[\s\p{Pe}\p{Pf}\p{Po}\p{Pd}\p{M}ーぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮ]/u;
const KEEPS_THE_NEXT = /[\p{Ps}\p{Pi}]$/u;
export const RIGHT_TO_LEFT_SCRIPT = /[\p{Script=Arabic}\p{Script=Hebrew}]/u;

export type MeasureText = (text: string) => number;

export interface FontRange {
    smallest: number;
    largest: number;
}

export interface BalloonSpace {
    top: number;
    centerX: number;
    centerY: number;
    reach: Float64Array;
}

export interface TextLine {
    text: string;
    x: number;
    y: number;
}

export interface TextLayout {
    size: number;
    lines: TextLine[];
}

interface Words {
    items: string[];
    widths: number[];
    heads: ReadonlySet<number>;
    glue: string;
    glueWidth: number;
}

export function fontRangeFor(region: PageRegion, source: string, pageWidth: number): FontRange {
    const smallest = Math.max(MIN_SIZE, Math.round(pageWidth * MIN_SIZE_PER_WIDTH));
    const largest = Math.round(Math.min(pageWidth * MAX_SIZE_PER_WIDTH, glyphSizeOf(region.text, source) * GROWTH));
    return { smallest, largest: Math.max(smallest, largest) };
}

function openPixels(raster: Raster, erasure: Erasure, bounds: PageBox): Uint8Array {
    const width = bounds.right - bounds.left;
    const paper = new Uint8Array(width * (bounds.bottom - bounds.top));
    forEachPixel(raster, bounds, (offset, position) => {
        paper[position] = differenceAt(raster, offset, erasure.background) <= INK_DIFFERENCE ? 1 : 0;
    });
    const open = new Uint8Array(paper.length);
    const pending: number[] = [];
    const areaWidth = erasure.area.right - erasure.area.left;
    erasure.mask.forEach((masked, position) => {
        const x = erasure.area.left + (position % areaWidth);
        const y = erasure.area.top + Math.floor(position / areaWidth);
        if (masked === 1 && x >= bounds.left && x < bounds.right && y >= bounds.top && y < bounds.bottom) {
            const inside = (y - bounds.top) * width + x - bounds.left;
            open[inside] = 1;
            pending.push(inside);
        }
    });
    const visit = (position: number): void => {
        if (paper[position] === 1 && open[position] === 0) {
            open[position] = 1;
            pending.push(position);
        }
    };
    while (pending.length > 0) {
        const position = pending.pop() as number;
        const x = position % width;
        if (x > 0) {
            visit(position - 1);
        }
        if (x < width - 1) {
            visit(position + 1);
        }
        visit(position - width);
        visit(position + width);
    }
    return open;
}

export function balloonSpaceOf(raster: Raster, region: PageRegion, erasure: Erasure): BalloonSpace {
    const page: PageBox = { left: 0, top: 0, right: raster.width, bottom: raster.height };
    const bounds = clipBox(region.inBubble ? region.bounds : erasure.area, page);
    const width = bounds.right - bounds.left;
    const open = openPixels(raster, erasure, bounds);
    const centerX = Math.round((region.text.left + region.text.right) / 2);
    const center = centerX - bounds.left;
    const reach = new Float64Array(bounds.bottom - bounds.top);
    reach.forEach((_unused, row) => {
        const start = row * width;
        let distance = 0;
        while (distance <= center && center + distance < width && open[start + center - distance] === 1 && open[start + center + distance] === 1) {
            distance += 1;
        }
        reach[row] = distance;
    });
    return { top: bounds.top, centerX, centerY: (region.text.top + region.text.bottom) / 2, reach };
}

export function artSpaceOf({ text }: PageRegion, obstacles: readonly PageBox[], page: PageBox): BalloonSpace {
    const width = text.right - text.left;
    const height = text.bottom - text.top;
    const centerX = Math.round((text.left + text.right) / 2);
    const wanted = Math.max(width, Math.min(height, width * ART_GROWTH)) / 2;
    const free = obstacles.reduce((half, box) => {
        const isBeside = box.top < text.bottom && box.bottom > text.top;
        const distance = box.left >= centerX ? box.left - centerX : centerX - box.right;
        return isBeside ? Math.min(half, Math.max(width / 2, distance)) : half;
    }, Math.min(centerX - page.left, page.right - centerX));
    return { top: text.top, centerX, centerY: (text.top + text.bottom) / 2, reach: new Float64Array(height).fill(Math.min(wanted, free)) };
}

function unspacedPieces(text: string): string[] {
    const pieces: string[] = [];
    (text.replace(/\s+/g, ' ').match(UNSPACED_TOKENS) ?? []).forEach((token) => {
        const previous = pieces.at(-1);
        if (previous !== undefined && (STAYS_WITH_PREVIOUS.test(token) || KEEPS_THE_NEXT.test(previous))) {
            pieces[pieces.length - 1] = `${previous}${token}`;
        } else {
            pieces.push(token);
        }
    });
    return pieces;
}

function wordsOf(text: string, measure: MeasureText): Words {
    const unspaced = UNSPACED_SCRIPT.test(text);
    const items = unspaced ? unspacedPieces(text) : text.split(/\s+/);
    return { items, widths: items.map(measure), heads: new Set(), glue: unspaced ? '' : ' ', glueWidth: unspaced ? 0 : measure(' ') };
}

function halvedWords(words: Words, measure: MeasureText): Words | null {
    const items: string[] = [];
    const heads = new Set<number>();
    words.items.forEach((word) => {
        const letters = [...word];
        if (letters.length < MIN_WORD_PIECE * 2 || RIGHT_TO_LEFT_SCRIPT.test(word)) {
            items.push(word);
            return;
        }
        const middle = Math.ceil(letters.length / 2);
        heads.add(items.length);
        items.push(`${letters.slice(0, middle).join('')}-`, letters.slice(middle).join(''));
    });
    return heads.size === 0 ? null : { ...words, items, heads, widths: items.map(measure) };
}

function joinWords(words: Words, first: number, end: number): string {
    let line = '';
    for (let index = first; index < end; index += 1) {
        const word = words.items[index] as string;
        const isLast = index === end - 1;
        const isRejoined = words.heads.has(index) && !isLast;
        line += isRejoined ? word.slice(0, -1) : `${word}${isLast ? '' : words.glue}`;
    }
    return line.trimEnd();
}

function roomAt(space: BalloonSpace, top: number, size: number): number {
    const first = Math.floor(top - space.top);
    const last = Math.ceil(top - space.top + size * LINE_HEIGHT);
    if (first < 0 || last > space.reach.length) {
        return 0;
    }
    let reach = Infinity;
    for (let row = first; row < last; row += 1) {
        reach = Math.min(reach, space.reach[row] as number);
    }
    return Math.max(0, reach * 2 - size * SIDE_MARGIN * 2);
}

function linesWith(space: BalloonSpace, words: Words, size: number, count: number): TextLine[] | null {
    const lineHeight = size * LINE_HEIGHT;
    const start = space.centerY - (count * lineHeight) / 2;
    const lines: TextLine[] = [];
    let next = 0;
    for (let line = 0; line < count && next < words.items.length; line += 1) {
        const room = roomAt(space, start + line * lineHeight, size) / size;
        const first = next;
        let width = words.widths[next] as number;
        if (width > room) {
            return null;
        }
        next += 1;
        while (next < words.items.length && width + words.glueWidth + (words.widths[next] as number) <= room) {
            width += words.glueWidth + (words.widths[next] as number);
            next += 1;
        }
        lines.push({ text: joinWords(words, first, next), x: space.centerX, y: start + (line + 0.5) * lineHeight });
    }
    return next === words.items.length && lines.length === count ? lines : null;
}

function layoutWords(space: BalloonSpace, words: Words, range: FontRange): TextLayout | null {
    for (let size = range.largest; size >= range.smallest; size -= 1) {
        const mostLines = Math.min(words.items.length, Math.floor(space.reach.length / (size * LINE_HEIGHT)));
        for (let count = 1; count <= mostLines; count += 1) {
            const lines = linesWith(space, words, size, count);
            if (lines !== null) {
                return { size, lines };
            }
        }
    }
    return null;
}

export function layoutText(space: BalloonSpace, text: string, range: FontRange, measure: MeasureText): TextLayout | null {
    const words = wordsOf(text.trim(), measure);
    const whole = layoutWords(space, words, range);
    if (whole !== null) {
        return whole;
    }
    if (words.glue === '') {
        const items = [...text.trim().replace(/\s+/g, ' ')];
        return layoutWords(space, { ...words, items, widths: items.map(measure) }, range);
    }
    const halved = halvedWords(words, measure);
    return halved === null ? null : layoutWords(space, halved, range);
}
