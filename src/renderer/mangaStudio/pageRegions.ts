import type { PageBox, PageRegion } from '@shared/mangaStudio';

export const BUBBLE_LABEL = 0;
export const MIN_SCORE = 0.4;
export const TILE_FROM_RATIO = 1.8;
export const TILE_RATIO = 1.4;
export const TILE_OVERLAP = 0.3;
const SAME_TEXT_SHARE = 0.6;
const CUT_MARGIN = 2;

export interface Detection {
    label: number;
    score: number;
    box: PageBox;
}

export interface PageTile {
    top: number;
    height: number;
}

export function tilesOf(width: number, height: number): PageTile[] {
    if (height <= width * TILE_FROM_RATIO) {
        return [{ top: 0, height }];
    }
    const tileHeight = Math.round(width * TILE_RATIO);
    const step = Math.round(tileHeight * (1 - TILE_OVERLAP));
    const tiles: PageTile[] = [];
    for (let top = 0; ; top += step) {
        if (top + tileHeight >= height) {
            tiles.push({ top: height - tileHeight, height: tileHeight });
            return tiles;
        }
        tiles.push({ top, height: tileHeight });
    }
}

export function isCutByTile(box: PageBox, tile: PageTile, pageHeight: number): boolean {
    const cutAbove = tile.top > 0 && box.top <= tile.top + CUT_MARGIN;
    const cutBelow = tile.top + tile.height < pageHeight && box.bottom >= tile.top + tile.height - CUT_MARGIN;
    return cutAbove || cutBelow;
}

export function clipBox(box: PageBox, limits: PageBox): PageBox {
    return {
        left: Math.max(limits.left, Math.floor(box.left)),
        top: Math.max(limits.top, Math.floor(box.top)),
        right: Math.min(limits.right, Math.ceil(box.right)),
        bottom: Math.min(limits.bottom, Math.ceil(box.bottom))
    };
}

export function expandBox(box: PageBox, by: number): PageBox {
    return { left: box.left - by, top: box.top - by, right: box.right + by, bottom: box.bottom + by };
}

export function areaOf(box: PageBox): number {
    return Math.max(0, box.right - box.left) * Math.max(0, box.bottom - box.top);
}

function sharedArea(first: PageBox, second: PageBox): number {
    return areaOf({
        left: Math.max(first.left, second.left),
        top: Math.max(first.top, second.top),
        right: Math.min(first.right, second.right),
        bottom: Math.min(first.bottom, second.bottom)
    });
}

function isSameThing(first: PageBox, second: PageBox): boolean {
    return sharedArea(first, second) > SAME_TEXT_SHARE * Math.min(areaOf(first), areaOf(second));
}

function withoutRepeated(detections: readonly Detection[], isRepeated: (first: PageBox, second: PageBox) => boolean): PageBox[] {
    const kept: PageBox[] = [];
    [...detections]
        .sort((first, second) => {
            return second.score - first.score;
        })
        .forEach(({ box }) => {
            const repeated = kept.some((other) => {
                return isRepeated(box, other);
            });
            if (!repeated) {
                kept.push(box);
            }
        });
    return kept;
}

function holdsCenterOf(bubble: PageBox, text: PageBox): boolean {
    const x = (text.left + text.right) / 2;
    const y = (text.top + text.bottom) / 2;
    return x > bubble.left && x < bubble.right && y > bubble.top && y < bubble.bottom;
}

function smallestBubbleAround(text: PageBox, bubbles: readonly PageBox[]): PageBox | null {
    return bubbles.reduce<PageBox | null>((best, bubble) => {
        if (!holdsCenterOf(bubble, text)) {
            return best;
        }
        return best === null || areaOf(bubble) < areaOf(best) ? bubble : best;
    }, null);
}

function isCutByPage(box: PageBox, pageHeight: number): boolean {
    return box.top <= CUT_MARGIN || box.bottom >= pageHeight - CUT_MARGIN;
}

function inReadingOrder(first: PageRegion, second: PageRegion): number {
    return first.text.top - second.text.top || second.text.right - first.text.right;
}

export function regionsOf(detections: readonly Detection[], width: number, height: number): PageRegion[] {
    const page: PageBox = { left: 0, top: 0, right: width, bottom: height };
    const trusted = detections.filter((detection) => {
        return detection.score >= MIN_SCORE;
    });
    const bubbles = trusted
        .filter((detection) => {
            return detection.label === BUBBLE_LABEL;
        })
        .map((detection) => {
            return clipBox(detection.box, page);
        });
    const texts = withoutRepeated(
        trusted.filter((detection) => {
            return detection.label !== BUBBLE_LABEL;
        }),
        isSameThing
    )
        .map((box) => {
            return clipBox(box, page);
        })
        .filter((box) => {
            return areaOf(box) > 0 && !isCutByPage(box, height);
        });
    const holders = texts.map((text) => {
        return smallestBubbleAround(text, bubbles);
    });
    const holderUses = new Map<PageBox, number>();
    holders.forEach((holder) => {
        if (holder !== null) {
            holderUses.set(holder, (holderUses.get(holder) ?? 0) + 1);
        }
    });
    return texts
        .map((text, index): PageRegion => {
            const holder = holders[index] ?? null;
            return { text, bounds: holder !== null && holderUses.get(holder) === 1 ? holder : text, inBubble: holder !== null, overArt: false };
        })
        .sort(inReadingOrder);
}
