import type { PageRegion } from '@shared/mangaStudio';
import { findText, luminanceOf, type Erasure } from '@renderer/mangaStudio/textEraser';
import { BLACK, fillBox, makeRaster, outlineBox, paint, type Color, type TestRaster } from '../../helpers/raster';

const REGION: PageRegion = { text: { left: 60, top: 60, right: 140, bottom: 140 }, bounds: { left: 40, top: 40, right: 160, bottom: 160 }, inBubble: true, overArt: false };

function maskedAt(erasure: Erasure, x: number, y: number): boolean {
    const width = erasure.area.right - erasure.area.left;
    return erasure.mask[(y - erasure.area.top) * width + x - erasure.area.left] === 1;
}

function drawWord(raster: TestRaster, color: Color = BLACK): void {
    fillBox(raster, { left: 80, top: 80, right: 84, bottom: 120 }, color);
    fillBox(raster, { left: 100, top: 80, right: 120, bottom: 84 }, color);
}

describe('luminanceOf', () => {
    it('weighs the channels as the eye does', () => {
        expect(luminanceOf(255, 255, 255)).toBeCloseTo(255);
        expect(luminanceOf(0, 0, 0)).toBe(0);
        expect(luminanceOf(0, 255, 0)).toBeGreaterThan(luminanceOf(255, 0, 0));
    });
});

describe('findText', () => {
    it('masks the letters and a thin ring around them, and gives the color of the paper', () => {
        const raster = makeRaster(200, 200);
        drawWord(raster);
        const erasure = findText(raster, REGION) as Erasure;
        expect(erasure.area).toEqual({ left: 49, top: 49, right: 151, bottom: 151 });
        expect((findText(raster, { ...REGION, inBubble: false }) as Erasure).area).toEqual({ left: 56, top: 56, right: 144, bottom: 144 });
        expect(erasure.background).toEqual([255, 255, 255]);
        expect(maskedAt(erasure, 82, 100)).toBe(true);
        expect(maskedAt(erasure, 78, 100)).toBe(true);
        expect(maskedAt(erasure, 77, 100)).toBe(false);
        expect(maskedAt(erasure, 110, 82)).toBe(true);
        expect(maskedAt(erasure, 110, 110)).toBe(false);
    });

    it('works on light letters over a dark balloon', () => {
        const raster = makeRaster(200, 200, [10, 10, 10]);
        drawWord(raster, [250, 250, 250]);
        const erasure = findText(raster, REGION) as Erasure;
        expect(erasure.background).toEqual([10, 10, 10]);
        expect(maskedAt(erasure, 82, 100)).toBe(true);
    });

    it('never touches a line that crosses the area, such as the outline of the balloon', () => {
        const raster = makeRaster(200, 200);
        drawWord(raster);
        fillBox(raster, { left: 56, top: 130, right: 144, bottom: 133 }, BLACK);
        const erasure = findText(raster, REGION) as Erasure;
        for (let x = 56; x < 144; x += 1) {
            expect(maskedAt(erasure, x, 131)).toBe(false);
        }
        expect(maskedAt(erasure, 82, 100)).toBe(true);
    });

    it('never touches the drawing beyond the outline of the balloon, not even loose dots', () => {
        const raster = makeRaster(200, 200);
        drawWord(raster);
        fillBox(raster, { left: 56, top: 130, right: 144, bottom: 133 }, BLACK);
        fillBox(raster, { left: 70, top: 137, right: 72, bottom: 139 }, BLACK);
        fillBox(raster, { left: 90, top: 137, right: 92, bottom: 139 }, BLACK);
        const erasure = findText(raster, REGION) as Erasure;
        expect(maskedAt(erasure, 70, 137)).toBe(false);
        expect(maskedAt(erasure, 90, 138)).toBe(false);
    });

    it('also takes the strokes closed inside another letter', () => {
        const raster = makeRaster(200, 200);
        outlineBox(raster, { left: 80, top: 80, right: 120, bottom: 120 }, 4, BLACK);
        outlineBox(raster, { left: 93, top: 93, right: 107, bottom: 107 }, 3, BLACK);
        const erasure = findText(raster, REGION) as Erasure;
        expect(maskedAt(erasure, 82, 100)).toBe(true);
        expect(maskedAt(erasure, 94, 100)).toBe(true);
    });

    it('cleans the faint noise that a compressed picture leaves near the letters, and only near them', () => {
        const raster = makeRaster(200, 200);
        drawWord(raster);
        paint(raster, 76, 100, [235, 235, 235]);
        paint(raster, 66, 100, [235, 235, 235]);
        const erasure = findText(raster, REGION) as Erasure;
        expect(maskedAt(erasure, 76, 100)).toBe(true);
        expect(maskedAt(erasure, 66, 100)).toBe(false);
    });

    it('finds nothing where there is no ink, only the outline, or no area', () => {
        expect(findText(makeRaster(200, 200), REGION)).toBeNull();
        const outlined = makeRaster(200, 200);
        fillBox(outlined, { left: 56, top: 130, right: 144, bottom: 133 }, BLACK);
        expect(findText(outlined, REGION)).toBeNull();
        const outside: PageRegion = { ...REGION, text: { left: 400, top: 400, right: 450, bottom: 450 } };
        expect(findText(makeRaster(200, 200), outside)).toBeNull();
    });

    it('gives up on letters over a drawing, which could not be erased without harming it', () => {
        const raster = makeRaster(200, 200);
        for (let y = 0; y < 200; y += 1) {
            for (let x = 0; x < 200; x += 1) {
                paint(raster, x, y, [(x * 255) / 200, (y * 255) / 200, 120]);
            }
        }
        drawWord(raster);
        expect(findText(raster, REGION)).toBeNull();
    });

    it('asks for a calmer background outside a balloon than inside one', () => {
        const raster = makeRaster(200, 200);
        drawWord(raster);
        fillBox(raster, { left: 56, top: 132, right: 144, bottom: 144 }, BLACK);
        expect(findText(raster, REGION)).not.toBeNull();
        expect(findText(raster, { ...REGION, inBubble: false, overArt: false })).toBeNull();
    });

    describe('at the edge of the place the detector gave', () => {
        const WIDE: PageRegion = { text: { left: 80, top: 80, right: 160, bottom: 120 }, bounds: { left: 40, top: 40, right: 200, bottom: 160 }, inBubble: true, overArt: false };

        function drawLetters(raster: TestRaster): void {
            fillBox(raster, { left: 90, top: 92, right: 94, bottom: 110 }, BLACK);
            fillBox(raster, { left: 100, top: 92, right: 120, bottom: 96 }, BLACK);
        }

        it('erases the whole letter that goes a little past it', () => {
            const raster = makeRaster(400, 560);
            drawLetters(raster);
            fillBox(raster, { left: 150, top: 92, right: 168, bottom: 96 }, BLACK);
            const erasure = findText(raster, WIDE) as Erasure;
            expect(maskedAt(erasure, 155, 93)).toBe(true);
            expect(maskedAt(erasure, 167, 93)).toBe(true);
        });

        it('leaves a letter that is wholly beyond it, as it belongs to another text', () => {
            const raster = makeRaster(400, 560);
            drawLetters(raster);
            fillBox(raster, { left: 166, top: 92, right: 170, bottom: 96 }, BLACK);
            expect(maskedAt(findText(raster, WIDE) as Erasure, 167, 93)).toBe(false);
        });

        it('leaves what goes past it outside of a balloon', () => {
            const raster = makeRaster(400, 560);
            drawLetters(raster);
            fillBox(raster, { left: 150, top: 92, right: 168, bottom: 96 }, BLACK);
            expect(maskedAt(findText(raster, { ...WIDE, inBubble: false }) as Erasure, 155, 93)).toBe(false);
        });

        it('never paints paper over a pale drawing beside the balloon, whose strokes are weaker than the letters', () => {
            const raster = makeRaster(400, 560);
            drawLetters(raster);
            for (let y = 70; y < 130; y += 1) {
                for (let x = 154; x < 180; x += 1) {
                    paint(raster, x, y, (x * 7 + y * 13) % 31 === 0 ? [195, 200, 190] : [212, 218, 208]);
                }
            }
            const erasure = findText(raster, WIDE) as Erasure;
            expect(maskedAt(erasure, 92, 100)).toBe(true);
            for (let y = 78; y < 122; y += 1) {
                for (let x = 154; x < 163; x += 1) {
                    expect(maskedAt(erasure, x, y)).toBe(false);
                }
            }
        });

        it.each([0.2, 0.4, 0.6])('does not flatten the shade of a balloon that gets darker by %f a pixel', (slope) => {
            const raster = makeRaster(400, 560);
            for (let y = 0; y < 560; y += 1) {
                for (let x = 0; x < 400; x += 1) {
                    const shade = Math.round(Math.max(120, 255 - Math.max(0, x - 70) * slope));
                    paint(raster, x, y, [shade, shade, 255]);
                }
            }
            drawLetters(raster);
            const erasure = findText(raster, WIDE);
            const flattened = erasure === null ? [] : [...erasure.mask.keys()].filter((position) => {
                const width = erasure.area.right - erasure.area.left;
                const offset = ((erasure.area.top + Math.floor(position / width)) * 400 + erasure.area.left + (position % width)) * 4;
                const red = raster.data[offset] as number;
                return erasure.mask[position] === 1 && red > 60 && Math.abs(red - erasure.background[0]) > 24;
            });
            expect(flattened).toEqual([]);
        });
    });
});
