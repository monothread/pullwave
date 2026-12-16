import type { PageBox } from '@shared/mangaStudio';
import { areaOf, clipBox, expandBox, isCutByTile, regionsOf, tilesOf, type Detection } from '@renderer/mangaStudio/pageRegions';

function box(left: number, top: number, right: number, bottom: number): PageBox {
    return { left, top, right, bottom };
}

function bubble(at: PageBox, score = 0.9): Detection {
    return { label: 0, score, box: at };
}

function text(at: PageBox, score = 0.9, label = 1): Detection {
    return { label, score, box: at };
}

describe('tilesOf', () => {
    it('looks at an ordinary page, and at a double one, in one go', () => {
        expect(tilesOf(1000, 1400)).toEqual([{ top: 0, height: 1400 }]);
        expect(tilesOf(1000, 1800)).toEqual([{ top: 0, height: 1800 }]);
        expect(tilesOf(2000, 1400)).toEqual([{ top: 0, height: 1400 }]);
    });

    it('cuts a tall strip in overlapping tiles that end exactly at its bottom', () => {
        expect(tilesOf(1000, 3000)).toEqual([
            { top: 0, height: 1400 },
            { top: 980, height: 1400 },
            { top: 1600, height: 1400 }
        ]);
    });
});

describe('isCutByTile', () => {
    const middle = { top: 1000, height: 1400 };

    it('is true for a box that reaches an edge the tile shares with another', () => {
        expect(isCutByTile(box(0, 1001, 10, 1100), middle, 5000)).toBe(true);
        expect(isCutByTile(box(0, 2300, 10, 2399), middle, 5000)).toBe(true);
    });

    it('is false inside the tile, and at the edges of the page itself', () => {
        expect(isCutByTile(box(0, 1100, 10, 1200), middle, 5000)).toBe(false);
        expect(isCutByTile(box(0, 0, 10, 100), { top: 0, height: 1400 }, 5000)).toBe(false);
        expect(isCutByTile(box(0, 2300, 10, 2400), middle, 2400)).toBe(false);
    });
});

describe('the box helpers', () => {
    it('clip to whole pixels inside the limits, grow, and measure', () => {
        expect(clipBox(box(-3.2, 4.7, 10.1, 99), box(0, 0, 50, 60))).toEqual(box(0, 4, 11, 60));
        expect(expandBox(box(10, 10, 20, 20), 5)).toEqual(box(5, 5, 25, 25));
        expect(areaOf(box(0, 0, 4, 5))).toBe(20);
        expect(areaOf(box(10, 0, 4, 5))).toBe(0);
    });
});

describe('regionsOf', () => {
    it('gives a text the space of the balloon around it', () => {
        expect(regionsOf([bubble(box(100, 100, 300, 300)), text(box(150, 150, 250, 250))], 1000, 1400)).toEqual([
            { text: box(150, 150, 250, 250), bounds: box(100, 100, 300, 300), inBubble: true, overArt: false }
        ]);
    });

    it('keeps a text outside a balloon to its own space', () => {
        expect(regionsOf([text(box(150, 150, 250, 250), 0.9, 2)], 1000, 1400)).toEqual([{ text: box(150, 150, 250, 250), bounds: box(150, 150, 250, 250), inBubble: false, overArt: false }]);
    });

    it('picks the smallest of the balloons around the text', () => {
        const regions = regionsOf([bubble(box(0, 50, 900, 900)), bubble(box(100, 100, 300, 300)), text(box(150, 150, 250, 250))], 1000, 1400);
        expect(regions[0]?.bounds).toEqual(box(100, 100, 300, 300));
    });

    it('keeps each of the texts that share a balloon to its own space, so they do not write over each other', () => {
        const regions = regionsOf([bubble(box(100, 100, 300, 600)), text(box(150, 150, 250, 250)), text(box(150, 400, 250, 500))], 1000, 1400);
        expect(regions).toEqual([
            { text: box(150, 150, 250, 250), bounds: box(150, 150, 250, 250), inBubble: true, overArt: false },
            { text: box(150, 400, 250, 500), bounds: box(150, 400, 250, 500), inBubble: true, overArt: false }
        ]);
    });

    it('drops what the detector is not sure of', () => {
        expect(regionsOf([text(box(150, 150, 250, 250), 0.39)], 1000, 1400)).toEqual([]);
        const unsure = regionsOf([bubble(box(100, 100, 300, 300), 0.39), text(box(150, 150, 250, 250), 0.4)], 1000, 1400);
        expect(unsure).toEqual([{ text: box(150, 150, 250, 250), bounds: box(150, 150, 250, 250), inBubble: false, overArt: false }]);
    });

    it('keeps only the surest of the boxes found twice over the same text', () => {
        const regions = regionsOf([text(box(150, 150, 250, 250), 0.5), text(box(148, 152, 252, 249), 0.8), text(box(160, 160, 200, 200), 0.6)], 1000, 1400);
        expect(regions).toEqual([{ text: box(148, 152, 252, 249), bounds: box(148, 152, 252, 249), inBubble: false, overArt: false }]);
    });

    it('leaves alone a text cut by the top or the bottom of the page, and one with no size', () => {
        expect(regionsOf([text(box(150, 0, 250, 90)), text(box(150, 1350, 250, 1400)), text(box(400, 300, 400, 320))], 1000, 1400)).toEqual([]);
    });

    it('orders the texts from top to bottom, and from right to left on the same height', () => {
        const regions = regionsOf([text(box(100, 500, 200, 600)), text(box(100, 100, 200, 200)), text(box(600, 100, 700, 200))], 1000, 1400);
        expect(
            regions.map((region) => {
                return [region.text.left, region.text.top];
            })
        ).toEqual([
            [600, 100],
            [100, 100],
            [100, 500]
        ]);
    });
});
