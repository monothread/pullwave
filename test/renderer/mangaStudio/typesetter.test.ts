import type { PageRegion } from '@shared/mangaStudio';
import { findText, type Erasure } from '@renderer/mangaStudio/textEraser';
import { artSpaceOf, balloonSpaceOf, fontRangeFor, layoutText, LINE_HEIGHT, SIDE_MARGIN, type BalloonSpace } from '@renderer/mangaStudio/typesetter';
import { BLACK, fillBox, makeRaster, outlineBox } from '../../helpers/raster';

const measure = (text: string): number => {
    return [...text].length * 0.5;
};

function space(width: number, height: number): BalloonSpace {
    return { top: 0, centerX: 500, centerY: height / 2, reach: new Float64Array(height).fill(width / 2) };
}

function textsOf(layout: ReturnType<typeof layoutText>): string[] | undefined {
    return layout?.lines.map((line) => {
        return line.text;
    });
}

describe('fontRangeFor', () => {
    const region: PageRegion = { text: { left: 0, top: 0, right: 260, bottom: 100 }, bounds: { left: 0, top: 0, right: 300, bottom: 150 }, inBubble: true, overArt: false };

    it('follows the size of the original letters', () => {
        expect(fontRangeFor(region, 'ああああ あああああ', 2000)).toEqual({ smallest: 16, largest: 54 });
    });

    it('never goes over the share of the width of the page, nor under the smallest size', () => {
        expect(fontRangeFor(region, 'あ', 1000)).toEqual({ smallest: 8, largest: 50 });
        expect(fontRangeFor(region, 'あ'.repeat(2000), 2000)).toEqual({ smallest: 16, largest: 16 });
        expect(fontRangeFor(region, '', 300)).toEqual({ smallest: 8, largest: 15 });
    });
});

describe('balloonSpaceOf', () => {
    const region: PageRegion = { text: { left: 80, top: 80, right: 120, bottom: 120 }, bounds: { left: 40, top: 50, right: 160, bottom: 150 }, inBubble: true, overArt: false };

    it('measures the free space to both sides of the middle of the text, up to the outline', () => {
        const raster = makeRaster(200, 200);
        outlineBox(raster, { left: 50, top: 50, right: 160, bottom: 150 }, 3, BLACK);
        fillBox(raster, { left: 90, top: 90, right: 110, bottom: 94 }, BLACK);
        const found = balloonSpaceOf(raster, region, findText(raster, region) as Erasure);
        expect({ top: found.top, centerX: found.centerX, centerY: found.centerY, rows: found.reach.length }).toEqual({ top: 50, centerX: 100, centerY: 100, rows: 100 });
        expect(found.reach[0]).toBe(0);
        expect(found.reach[42]).toBe(48);
        expect(found.reach[99]).toBe(0);
    });

    it('stays inside the area of the text when it is not in a balloon', () => {
        const raster = makeRaster(200, 200);
        fillBox(raster, { left: 90, top: 90, right: 110, bottom: 94 }, BLACK);
        const free: PageRegion = { ...region, inBubble: false, overArt: false };
        const found = balloonSpaceOf(raster, free, findText(raster, free) as Erasure);
        expect({ top: found.top, rows: found.reach.length, reach: found.reach[10] }).toEqual({ top: 76, rows: 48, reach: 24 });
    });
});

describe('artSpaceOf', () => {
    const page = { left: 0, top: 0, right: 1000, bottom: 1400 };
    const region = (left: number, right: number): PageRegion => {
        const text = { left, top: 100, right, bottom: 300 };
        return { text, bounds: text, inBubble: false, overArt: true };
    };

    it('is wider than a vertical text, as a line across needs, up to three times or its height', () => {
        expect(artSpaceOf(region(480, 520), [], page)).toMatchObject({ top: 100, centerX: 500, centerY: 200 });
        expect(artSpaceOf(region(480, 520), [], page).reach).toEqual(new Float64Array(200).fill(60));
        expect(artSpaceOf(region(440, 560), [], page).reach[0]).toBe(100);
        expect(artSpaceOf(region(300, 700), [], page).reach[0]).toBe(200);
    });

    it('stops at the edge of the page and at the texts beside it, but not at the ones above or below', () => {
        expect(artSpaceOf(region(10, 50), [], page).reach[0]).toBe(30);
        expect(artSpaceOf(region(480, 520), [{ left: 540, top: 150, right: 700, bottom: 250 }], page).reach[0]).toBe(40);
        expect(artSpaceOf(region(480, 520), [{ left: 300, top: 150, right: 455, bottom: 250 }], page).reach[0]).toBe(45);
        expect(artSpaceOf(region(480, 520), [{ left: 490, top: 310, right: 700, bottom: 400 }], page).reach[0]).toBe(60);
    });
});

describe('layoutText', () => {
    it('writes a short text on one line, in the middle and as large as it may be', () => {
        expect(layoutText(space(400, 200), 'Oi!', { smallest: 10, largest: 40 }, measure)).toEqual({ size: 40, lines: [{ text: 'Oi!', x: 500, y: 100 }] });
    });

    it('breaks the lines between words and keeps them centered', () => {
        const layout = layoutText(space(200, 200), 'uma grande salva de palmas', { smallest: 10, largest: 20 }, measure);
        expect(layout).toEqual({
            size: 20,
            lines: [
                { text: 'uma grande salva', x: 500, y: 100 - (20 * LINE_HEIGHT) / 2 },
                { text: 'de palmas', x: 500, y: 100 + (20 * LINE_HEIGHT) / 2 }
            ]
        });
    });

    it('shrinks the letters until the text fits', () => {
        const layout = layoutText(space(100, 60), 'uma grande salva de palmas', { smallest: 8, largest: 40 }, measure);
        expect(layout?.size).toBeLessThan(40);
        expect(layout?.size).toBeGreaterThanOrEqual(8);
        expect((layout?.lines.length ?? 0) * (layout?.size ?? 0) * LINE_HEIGHT).toBeLessThanOrEqual(60);
        layout?.lines.forEach((line) => {
            expect(measure(line.text) * layout.size).toBeLessThanOrEqual(100 - layout.size * SIDE_MARGIN * 2);
        });
    });

    it('follows the shape of the balloon, with shorter lines where it is narrower', () => {
        const oval = space(0, 100);
        oval.reach.forEach((_unused, row) => {
            oval.reach[row] = 100 * Math.sqrt(1 - ((row - 49.5) / 50) ** 2);
        });
        const lines = textsOf(layoutText(oval, 'aa bb cc dd ee ff gg hh ii jj kk ll mm', { smallest: 10, largest: 18 }, measure)) ?? [];
        expect(lines.length).toBeGreaterThanOrEqual(3);
        expect((lines[0] as string).length).toBeLessThan((lines[1] as string).length);
    });

    it('splits long words only when nothing else fits, and puts back together the ones that end on one line', () => {
        const layout = layoutText(space(60, 120), 'infelizmente sim', { smallest: 10, largest: 12 }, measure);
        expect(textsOf(layout)).toEqual(['infeli-', 'zmente', 'sim']);
        const rejoined = layoutText(space(84, 120), 'responsabilidades minhas', { smallest: 10, largest: 12 }, measure);
        expect(textsOf(rejoined)).toEqual(['responsab-', 'ilidades', 'minhas']);
    });

    it('breaks between characters in the scripts that have no spaces', () => {
        expect(textsOf(layoutText(space(60, 120), '今日はいい天気ですね', { smallest: 20, largest: 20 }, measure))).toEqual(['今日はい', 'い天気で', 'すね']);
    });

    it('gives nothing when the text does not fit even at the smallest size', () => {
        expect(layoutText(space(20, 20), 'uma fala muito longa para este balão', { smallest: 10, largest: 20 }, measure)).toBeNull();
        expect(layoutText(space(8, 100), '今日', { smallest: 10, largest: 20 }, measure)).toBeNull();
        expect(layoutText(space(8, 100), 'sim', { smallest: 10, largest: 20 }, measure)).toBeNull();
    });
});

describe('the places where a line may break', () => {
    const space = (width: number, height: number): BalloonSpace => {
        return { top: 0, centerX: 500, centerY: height / 2, reach: new Float64Array(height).fill(width / 2) };
    };
    const measureHalf = (text: string): number => {
        return [...text].length * 0.5;
    };
    const linesOf = (text: string, width: number): string[] => {
        return (layoutText(space(width, 400), text, { smallest: 20, largest: 20 }, measureHalf)?.lines ?? []).map((line) => {
            return line.text;
        });
    };

    it('never cut the words of a line that quotes one ideogram', () => {
        expect(linesOf('O selo 封 protege esta cidade inteira', 110).join(' ').split(/\s+/)).toEqual(['O', 'selo', '封', 'protege', 'esta', 'cidade', 'inteira']);
    });

    it('never cut a name, a number or a contraction among ideograms', () => {
        const lines = linesOf("我们在2026年见到Carrot's了", 110);
        expect(lines.join('')).toBe("我们在2026年见到Carrot's了");
        ["Carrot's", '2026'].forEach((whole) => {
            expect(
                lines.some((line) => {
                    return line.includes(whole);
                })
            ).toBe(true);
        });
    });

    it('leave no closing mark at the start of a line, nor an opening one at its end', () => {
        const lines = linesOf('もう戻れない。「行こう。」ラーメン、食べよう！', 74);
        expect(lines.join('')).toBe('もう戻れない。「行こう。」ラーメン、食べよう！');
        expect(lines.length).toBeGreaterThan(3);
        lines.forEach((line) => {
            expect(line).not.toMatch(/^[。、！？」ー]|「$/);
        });
    });

    it('are anywhere when a piece is wider than the balloon, rather than leaving the text out', () => {
        expect(linesOf('封ABCDEFGHIJKLMNOP', 74).join('')).toBe('封ABCDEFGHIJKLMNOP');
    });

    it('never halve an Arabic word, whose letters are joined', () => {
        expect(linesOf('المستكشفونالعظماء', 74)).toEqual([]);
    });
});
