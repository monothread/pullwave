import { createTranslator } from '@shared/i18n';
import { countText } from '@renderer/components/countText';

const t = createTranslator('en');
const FAILED = { one: 'anime.generateSeason.failedOne', many: 'anime.generateSeason.failed' } as const;
const SKIPPED = { one: 'anime.translateSeason.skippedOne', many: 'anime.translateSeason.skipped' } as const;

describe('countText', () => {
    it('uses the text of one for a single item', () => {
        expect(countText(t, 1, FAILED)).toBe('1 episode did not get a subtitle.');
    });

    it.each([
        [0, '0 episodes did not get a subtitle.'],
        [2, '2 episodes did not get a subtitle.'],
        [12, '12 episodes did not get a subtitle.']
    ])('uses the text of many, with the count, for %i items', (count, text) => {
        expect(countText(t, count, FAILED)).toBe(text);
    });

    it('passes the other values to both texts', () => {
        expect(countText(t, 1, SKIPPED, { language: 'German' })).toBe('1 episode already had the subtitle in German and was skipped.');
        expect(countText(t, 3, SKIPPED, { language: 'German' })).toBe('3 episodes already had the subtitle in German and were skipped.');
    });
});
