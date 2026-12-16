import { describeTranslation, parseManifest, withPage, type TranslatedPage } from '@main/services/manga/mangaTranslationManifest';

const PAGE: TranslatedPage = { index: 1, hash: 'h', hasOverlay: true, kept: 0, savedAt: 5, lines: [{ source: 'はい', text: 'Sim' }] };

describe('parseManifest', () => {
    it('reads what was written, dropping what it does not know', () => {
        expect(parseManifest(JSON.stringify({ complete: true, pages: [PAGE], extra: 1 }))).toEqual({ complete: true, pages: [PAGE] });
    });

    it.each([
        ['text that is not JSON', '{'],
        ['nothing', 'null'],
        ['no state', JSON.stringify({ pages: [] })],
        ['no pages', JSON.stringify({ complete: true })],
        ['a page with a negative number', JSON.stringify({ complete: true, pages: [{ ...PAGE, index: -1 }] })],
        ['a page that is too far', JSON.stringify({ complete: true, pages: [{ ...PAGE, index: 5000 }] })],
        ['a page number that climbs folders', JSON.stringify({ complete: true, pages: [{ ...PAGE, index: '../1' }] })],
        ['a page without lines', JSON.stringify({ complete: true, pages: [{ ...PAGE, lines: undefined }] })],
        ['a line of another shape', JSON.stringify({ complete: true, pages: [{ ...PAGE, lines: [{ source: 'a' }] }] })],
        ['a page that is nothing', JSON.stringify({ complete: true, pages: [null] })]
    ])('refuses %s', (_name, content) => {
        expect(parseManifest(content)).toBeNull();
    });
});

describe('withPage', () => {
    it('puts the page in its place, replacing the one before, and the translation is no longer complete', () => {
        const first = { ...PAGE, index: 0 };
        expect(withPage({ complete: true, pages: [PAGE] }, first)).toEqual({ complete: false, pages: [first, PAGE] });
        expect(withPage({ complete: true, pages: [first, PAGE] }, { ...PAGE, hash: 'new' })).toEqual({ complete: false, pages: [first, { ...PAGE, hash: 'new' }] });
    });
});

describe('describeTranslation', () => {
    it('names only the pages that have something to show', () => {
        expect(describeTranslation(3, 'Spanish', { complete: true, pages: [{ ...PAGE, index: 0, hasOverlay: false }, PAGE] })).toEqual({
            chapterId: 3,
            language: 'Spanish',
            complete: true,
            pages: [{ index: 1, savedAt: 5 }]
        });
    });
});
