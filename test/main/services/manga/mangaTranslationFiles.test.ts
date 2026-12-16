import { TRANSLATION_LANGUAGES } from '@shared/anime';
import { languageOfSlug, languageSlug, overlayFileName, parseTranslationFileName, translationFilePath, translationFilePaths, translationStem } from '@main/services/manga/mangaTranslationFiles';

describe('the names of the translation files', () => {
    it('follow the whole name of the chapter, so a CBZ and a folder of the same name do not share one', () => {
        expect(translationFilePath('/m/One Piece/Chapter 1.cbz', 'Portuguese (Brazil)')).toBe('/m/One Piece/Chapter 1.cbz.portuguese-brazil.translation');
        expect(translationFilePath('C:\\m\\Chapter 1', 'Spanish')).toBe('C:\\m\\Chapter 1.spanish.translation');
    });

    it('are different for every language, and can be read back', () => {
        const names = translationFilePaths('Chapter 1.5.cbz');
        expect(new Set(names).size).toBe(TRANSLATION_LANGUAGES.length);
        expect(names.map(parseTranslationFileName)).toEqual(
            TRANSLATION_LANGUAGES.map((language) => {
                return { stem: 'Chapter 1.5.cbz', language };
            })
        );
    });

    it.each(['Chapter 1.cbz', 'Chapter 1.cbz.klingon.translation', 'spanish.translation', '.spanish.translation', 'Chapter 1.cbz.spanish.translation.tmp', 'pullwave.json'])(
        'are not taken from a file that is not one (%s)',
        (name) => {
            expect(parseTranslationFileName(name)).toBeNull();
        }
    );

    it.each([
        ['a Linux folder', '/m/One Piece/', 'a'],
        ['a Windows folder', 'C:\\\\m\\\\One Piece\\\\', '話'],
        ['no folder', '', '😀']
    ])('fit in what the disk takes when the name of the chapter is long, in %s', (_name, folder, letter) => {
        const file = `${letter.repeat(Math.floor(250 / Buffer.byteLength(letter)))}.cbz`;
        const paths = translationFilePaths(`${folder}${file}`);
        paths.forEach((path) => {
            expect(path.startsWith(folder)).toBe(true);
            const name = path.slice(folder.length);
            expect(Buffer.byteLength(`${name}.tmp`)).toBeLessThanOrEqual(255);
            expect(name).not.toContain('\uFFFD');
            expect(parseTranslationFileName(name)?.stem).toBe(translationStem(file));
        });
        expect(new Set(paths).size).toBe(TRANSLATION_LANGUAGES.length);
        expect(translationStem(file)).not.toBe(translationStem(`${file}2`));
        expect(translationStem('Chapter 1.cbz')).toBe('Chapter 1.cbz');
    });

    it('give each language a short name that leads back to it', () => {
        expect(languageSlug('Portuguese (Brazil)')).toBe('portuguese-brazil');
        expect(languageOfSlug('portuguese')).toBe('Portuguese');
        expect(languageOfSlug('nope')).toBeNull();
    });

    it('number the pages from one', () => {
        expect([overlayFileName(0), overlayFileName(41), overlayFileName(12344)]).toEqual(['0001.png', '0042.png', '12345.png']);
    });
});
