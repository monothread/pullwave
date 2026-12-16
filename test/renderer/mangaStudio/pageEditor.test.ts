import type { Lettering, PageBox, PageRegion } from '@shared/mangaStudio';
import { analyzePage, decodePage, letterPage } from '@renderer/mangaStudio/pageEditor';
import type { Detection } from '@renderer/mangaStudio/pageRegions';
import { fakePage, installOffscreenCanvas, type CanvasLog } from '../../helpers/offscreenCanvas';
import { BLACK, colorAt, fillBox, makeRaster, paint, type Color, type TestRaster } from '../../helpers/raster';

const TEXT = { left: 80, top: 80, right: 160, bottom: 120 };
const BALLOON = { left: 40, top: 40, right: 200, bottom: 160 };
const REGION: PageRegion = { text: TEXT, bounds: BALLOON, inBubble: true, overArt: false };
const FOUND: Detection[] = [
    { label: 0, score: 0.9, box: BALLOON },
    { label: 1, score: 0.9, box: TEXT }
];

let log: CanvasLog;

function written(paper?: Color, ink: Color = BLACK, width = 400, height = 560): TestRaster {
    const raster = makeRaster(width, height, paper);
    fillBox(raster, { left: 100, top: 90, right: 104, bottom: 110 }, ink);
    fillBox(raster, { left: 120, top: 90, right: 140, bottom: 94 }, ink);
    return raster;
}

function decoded(bytes: Uint8Array | null | undefined): string {
    return Buffer.from(bytes ?? []).toString('utf-8');
}

function lettering(text: string, region = REGION): Lettering {
    return { region, source: 'はいはい', text };
}

beforeEach(() => {
    log = installOffscreenCanvas();
});

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('decodePage', () => {
    it('hands the bytes of the picture to the browser, and puts white paper behind a page that has none', async () => {
        const page = fakePage(makeRaster(3, 2, BLACK), log);
        const createBitmap = vi.fn<(blob: Blob) => Promise<ImageBitmap>>(() => {
            return Promise.resolve(page);
        });
        vi.stubGlobal('createImageBitmap', createBitmap);
        const decodedPage = await decodePage(Uint8Array.from([1, 2, 3]));
        expect([decodedPage.width, decodedPage.height]).toEqual([3, 2]);
        expect(colorAt((decodedPage as unknown as { raster: TestRaster }).raster, 1, 1)).toEqual(BLACK);
        expect(log.filled).toEqual([{ left: 0, top: 0, width: 3, height: 2, fillStyle: '#ffffff' }]);
        expect(log.closed).toBe(1);
        const blob = createBitmap.mock.calls[0]?.[0] as Blob;
        expect(new Uint8Array(await blob.arrayBuffer())).toEqual(Uint8Array.from([1, 2, 3]));
    });
});

describe('analyzePage', () => {
    it('gives the texts that can be erased, with the page and a close-up of each', async () => {
        const analysis = await analyzePage(fakePage(written()), FOUND, false);
        expect(analysis.regions).toEqual([REGION]);
        expect(decoded(analysis.page)).toBe('image/jpeg 400x560');
        expect(analysis.crops.map(decoded)).toEqual(['image/jpeg 96x56']);
        expect(log.encoded).toEqual([
            { type: 'image/jpeg', quality: 0.9, width: 400, height: 560 },
            { type: 'image/jpeg', quality: 0.9, width: 96, height: 56 }
        ]);
    });

    it('shrinks a page that is too large for the model, keeping its shape', async () => {
        const analysis = await analyzePage(fakePage(written(undefined, BLACK, 2048, 2800)), FOUND, false);
        expect(decoded(analysis.page)).toBe('image/jpeg 1024x1400');
    });

    it('makes no picture when there is no text, or none that can be erased', async () => {
        await expect(analyzePage(fakePage(written()), [], false)).resolves.toEqual({ regions: [], page: new Uint8Array(), crops: [] });
        await expect(analyzePage(fakePage(makeRaster(400, 560)), FOUND, false)).resolves.toEqual({ regions: [], page: new Uint8Array(), crops: [] });
        expect(log.encoded).toEqual([]);
    });
});

describe('letterPage', () => {
    it('paints the paper over the letters only, writes the translation, and leaves the rest transparent', async () => {
        const result = await letterPage(fakePage(written([250, 240, 230])), [lettering('Sim')], null);
        expect(decoded(result.overlay)).toBe('image/png 400x560');
        expect(result.kept).toBe(0);
        const overlay = log.painted[0] as unknown as TestRaster;
        expect(colorAt(overlay, 101, 100)).toEqual([250, 240, 230]);
        expect(overlay.data[(100 * 400 + 101) * 4 + 3]).toBe(255);
        expect(overlay.data[(150 * 400 + 101) * 4 + 3]).toBe(0);
        expect(overlay.data[(300 * 400 + 300) * 4 + 3]).toBe(0);
        expect(log.texts).toEqual([{ text: 'Sim', x: 120, y: 100, font: '600 20px "Noto Sans", "Segoe UI", sans-serif', fillStyle: '#111111', direction: 'ltr' }]);
    });

    it('writes in white over a dark balloon', async () => {
        await letterPage(fakePage(written([12, 12, 12], [255, 255, 255])), [lettering('Sim')], null);
        expect(log.texts[0]?.fillStyle).toBe('#ffffff');
    });

    it('keeps the original of a text that does not fit, or that is no longer found, and counts it', async () => {
        const tooLong = lettering('palavra '.repeat(200));
        const result = await letterPage(fakePage(written()), [lettering('Sim'), tooLong], null);
        expect(result.kept).toBe(1);
        expect(log.texts).toHaveLength(1);
        const nothing = await letterPage(fakePage(makeRaster(400, 560)), [lettering('Sim')], null);
        expect(nothing).toEqual({ overlay: null, kept: 1 });
    });
});

describe('the direction of the text', () => {
    it.each([
        ['نعم!', 'rtl'],
        ['Sim!', 'ltr']
    ])('of %s is %s', async (text, direction) => {
        await letterPage(fakePage(written()), [lettering(text)], null);
        expect(log.texts).toEqual([expect.objectContaining({ text, direction })]);
    });
});

describe('the text over the drawing', () => {
    const ART: PageRegion = { text: { left: 100, top: 100, right: 180, bottom: 180 }, bounds: { left: 100, top: 100, right: 180, bottom: 180 }, inBubble: false, overArt: true };

    function drawn(): TestRaster {
        const raster = makeRaster(400, 560);
        for (let y = 0; y < 560; y += 1) {
            for (let x = 0; x < 400; x += 1) {
                paint(raster, x, y, [100 + ((x * 7) % 90), 110 + ((y * 5) % 80), 150]);
            }
        }
        [0, 1].forEach((row) => {
            [0, 1].forEach((column) => {
                const left = 108 + column * 40;
                const top = 108 + row * 40;
                fillBox(raster, { left, top, right: left + 24, bottom: top + 5 }, BLACK);
                fillBox(raster, { left: left + 10, top, right: left + 15, bottom: top + 24 }, BLACK);
            });
        });
        return raster;
    }

    const restorer = {
        restore: vi.fn((_page: ImageBitmap, { area }: { area: PageBox; mask: Uint8Array }) => {
            return Promise.resolve(new Uint8ClampedArray((area.right - area.left) * (area.bottom - area.top) * 4).fill(77));
        })
    };
    const over: Lettering = { region: ART, source: '信じたい', text: 'Sim' };

    beforeEach(() => {
        restorer.restore.mockClear();
    });

    it('is left out of the analysis unless it is asked for, and then marked', async () => {
        const found: Detection[] = [{ label: 2, score: 0.9, box: ART.text }];
        await expect(analyzePage(fakePage(drawn()), found, false)).resolves.toMatchObject({ regions: [] });
        await expect(analyzePage(fakePage(drawn()), found, true)).resolves.toMatchObject({ regions: [ART] });
    });

    it('keeps an ordinary balloon as it was when it is asked for', async () => {
        await expect(analyzePage(fakePage(written()), FOUND, true)).resolves.toMatchObject({ regions: [REGION] });
    });

    it('puts the rebuilt drawing only where the letters were, and writes over it with an outline', async () => {
        const result = await letterPage(fakePage(drawn()), [over], restorer);
        expect(result.kept).toBe(0);
        const overlay = log.painted[0] as unknown as TestRaster;
        expect(colorAt(overlay, 112, 110)).toEqual([77, 77, 77]);
        expect(overlay.data[(110 * 400 + 112) * 4 + 3]).toBe(255);
        expect(overlay.data[(140 * 400 + 112) * 4 + 3]).toBe(0);
        expect(overlay.data[(300 * 400 + 300) * 4 + 3]).toBe(0);
        expect(restorer.restore).toHaveBeenCalledTimes(1);
        expect(log.texts).toEqual([expect.objectContaining({ text: 'Sim', x: 140, fillStyle: '#111111' })]);
        expect(log.outlines).toEqual([expect.objectContaining({ text: 'Sim', x: 140, fillStyle: '#ffffff' })]);
    });

    it('keeps the original, without rebuilding anything, when the letters are not found or the translation does not fit', async () => {
        await expect(letterPage(fakePage(makeRaster(400, 560, [120, 130, 140])), [over], restorer)).resolves.toEqual({ overlay: null, kept: 1 });
        await expect(letterPage(fakePage(drawn()), [{ ...over, text: 'palavra '.repeat(200) }], restorer)).resolves.toEqual({ overlay: null, kept: 1 });
        expect(restorer.restore).not.toHaveBeenCalled();
    });

    it('writes no outline inside a balloon', async () => {
        await letterPage(fakePage(written()), [lettering('Sim')], restorer);
        expect(log.outlines).toEqual([]);
    });
});
