import { findArtLetters, glyphSizeOf, type ArtLetters } from '@renderer/mangaStudio/artLetters';
import { BLACK, fillBox, makeRaster, paint, WHITE, type Color, type TestRaster } from '../../helpers/raster';

const TEXT = { left: 40, top: 40, right: 120, bottom: 120 };
const SOURCE = '信じたい';

function art(low = 100): TestRaster {
    const raster = makeRaster(200, 200);
    for (let y = 0; y < 200; y += 1) {
        for (let x = 0; x < 200; x += 1) {
            paint(raster, x, y, [low + ((x * 3) % 60), low + ((y * 3) % 60), low + 20]);
        }
    }
    return raster;
}

function write(raster: TestRaster, ink: Color, outline: Color | null = null): TestRaster {
    [48, 88].forEach((top) => {
        [48, 88].forEach((left) => {
            if (outline !== null) {
                fillBox(raster, { left: left - 3, top: top - 3, right: left + 27, bottom: top + 8 }, outline);
                fillBox(raster, { left: left + 7, top: top - 3, right: left + 18, bottom: top + 27 }, outline);
            }
            fillBox(raster, { left, top, right: left + 24, bottom: top + 5 }, ink);
            fillBox(raster, { left: left + 10, top, right: left + 15, bottom: top + 24 }, ink);
        });
    });
    return raster;
}

function maskedAt({ area, mask }: ArtLetters, x: number, y: number): boolean {
    return mask[(y - area.top) * (area.right - area.left) + x - area.left] === 1;
}

describe('glyphSizeOf', () => {
    it('comes from the space of the text and how many characters it has, without the spaces', () => {
        expect(glyphSizeOf(TEXT, '信じ たい')).toBeCloseTo(Math.sqrt(6400 / 5.2));
        expect(glyphSizeOf(TEXT, '')).toBeCloseTo(Math.sqrt(6400 / 1.3));
    });
});

describe('findArtLetters', () => {
    it.each([
        ['dark letters', BLACK, null, 'dark'],
        ['dark letters with a light outline', BLACK, WHITE, 'dark'],
        ['light letters', WHITE, null, 'light'],
        ['light letters with a dark outline', WHITE, BLACK, 'light']
    ] as const)('finds %s over a drawing, with the ring around them and nothing beyond', (_name, ink, outline, tone) => {
        const letters = findArtLetters(write(art(), ink, outline), TEXT, SOURCE) as ArtLetters;
        expect(letters.tone).toBe(tone);
        expect(maskedAt(letters, 60, 50)).toBe(true);
        expect(maskedAt(letters, 46, 50)).toBe(true);
        expect(maskedAt(letters, 100, 100)).toBe(true);
        expect(maskedAt(letters, 50, 80)).toBe(false);
        expect(maskedAt(letters, 81, 70)).toBe(false);
    });

    it('never takes a line of the drawing that crosses the text, nor a large dark shape', () => {
        const raster = write(art(), BLACK);
        fillBox(raster, { left: 0, top: 80, right: 200, bottom: 82 }, BLACK);
        const letters = findArtLetters(raster, TEXT, SOURCE) as ArtLetters;
        expect(maskedAt(letters, 45, 80)).toBe(false);
        expect(maskedAt(letters, 60, 50)).toBe(true);
        const shape = art();
        fillBox(shape, { left: 50, top: 50, right: 110, bottom: 110 }, BLACK);
        expect(findArtLetters(shape, TEXT, SOURCE)).toBeNull();
    });

    it('finds nothing in a drawing without letters, with letters in one corner only, or that hardly stand out', () => {
        expect(findArtLetters(art(), TEXT, SOURCE)).toBeNull();
        const corner = art();
        fillBox(corner, { left: 48, top: 48, right: 60, bottom: 53 }, BLACK);
        expect(findArtLetters(corner, TEXT, SOURCE)).toBeNull();
        expect(findArtLetters(write(art(90), [85, 85, 85]), TEXT, SOURCE)).toBeNull();
        expect(findArtLetters(art(), { left: 400, top: 400, right: 450, bottom: 450 }, SOURCE)).toBeNull();
    });
});
