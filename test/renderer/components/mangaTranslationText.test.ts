import { createTranslator } from '@shared/i18n';
import { mangaTranslationFailureText } from '@renderer/components/mangaTranslationText';

const t = createTranslator('en');

describe('mangaTranslationFailureText', () => {
    it.each([
        ['missing', 'The file of this chapter was not found.'],
        ['unreadable', 'A page of this chapter could not be read.'],
        ['detector', 'The balloon detector could not be downloaded. Check the connection and try again.'],
        ['restorer', 'The model that rebuilds the drawing could not be downloaded. Check the connection and try again.'],
        ['studio', 'A page could not be edited. Try again; the pages already translated are kept.'],
        ['disk', 'The translated page could not be saved. Check the free space on the disk.'],
        ['busy', 'This chapter is already being translated.'],
        ['moving', 'The folder of the manga is being moved. Try again when it is done.'],
        ['cancelled', 'The translation was cancelled. The pages already translated are kept.'],
        ['no-token', 'There is no token for the provider of the translation. Check it in the manga settings.'],
        ['no-model', 'No model is set for the translation. Choose one in the manga settings.'],
        ['no-address', 'The provider of the translation needs an address. Write it in the manga settings.']
    ])('explains "%s"', (reason, text) => {
        expect(mangaTranslationFailureText(reason, t)).toBe(text);
    });

    it('explains an error of the model in the words of the app', () => {
        expect(mangaTranslationFailureText('INVALID_TOKEN: sk: bad', t)).toBe(`The translation stopped: ${t('llm.error.INVALID_TOKEN')}`);
    });

    it('suggests a model that accepts images, with what the provider said, when the answer cannot be used', () => {
        expect(mangaTranslationFailureText('BAD_RESPONSE: HTTP 400: no images: sorry', t)).toBe(
            'The model did not give a usable answer. Check that it accepts images. HTTP 400: no images: sorry'
        );
    });

    it('shows as it is a reason it does not know', () => {
        expect(mangaTranslationFailureText('odd', t)).toBe('The translation stopped: odd');
    });
});
