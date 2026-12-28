import { TRANSLATION_LANGUAGES, type AnimeSubtitleTrack, type TranslationLanguage } from '@shared/anime';
import { findSubtitleIn, hasFullSubtitleIn, hasSubtitleIn, labelIsInLanguage, subtitleMatchesLanguage } from '@shared/subtitleLanguage';
import { sourceLabelOf } from '@main/services/subtitleFiles';

const LABELS: Record<TranslationLanguage, readonly string[]> = {
    'Portuguese (Brazil)': ['Portuguese (Brazil)', 'Portuguese - Brazilian Portuguese', 'Brazilian', 'Português (Brasil)', 'Portugu_s (Brasil)', 'pt-BR', 'pt', 'por', 'pob', 'PORTUGUESE'],
    Portuguese: ['Portuguese', 'Portuguese (Brazil)', 'Português', 'Portugu_s', 'pt-PT', 'pt'],
    Spanish: ['Spanish', 'Spanish - Latin America', 'Español', 'Espa_ol', 'Espanol', 'Castellano', 'Latino', 'Español (España)', 'es', 'es-419', 'es_ES', 'spa', 'spanish'],
    English: ['English', 'English (CC)', 'ENGLISH', 'Inglés', 'Ingl_s', 'en', 'en-US', 'eng'],
    French: ['French', 'Français', 'Fran_ais', 'Francais', 'fr', 'fr-FR', 'fre', 'fra'],
    German: ['German', 'Deutsch', 'de', 'de-DE', 'ger', 'deu'],
    Italian: ['Italian', 'Italiano', 'it', 'it-IT', 'ita'],
    Russian: ['Russian', 'Русский', 'ru', 'ru-RU', 'rus'],
    Japanese: ['Japanese', '日本語', 'ja', 'jp', 'jpn'],
    Chinese: ['Chinese', 'Chinese (Simplified)', 'Mandarin', '中文', '简体中文', '繁體中文', 'zh', 'zh-Hans', 'chs', 'cht'],
    Korean: ['Korean', '한국어', 'ko', 'kor'],
    Arabic: ['Arabic', 'العربية', 'ar', 'ara'],
    Turkish: ['Turkish', 'Türkçe', 'Turkce', 'T_rk_e', 'tr', 'tur'],
    Indonesian: ['Indonesian', 'Bahasa Indonesia', 'id', 'ind']
};

const NEUTRAL = ['Default', 'subtitle', 'Signs & Songs', 'Full', 'Forced', '_______', '', '   ', 'CC', 'SDH', 'v2'];

function otherLanguages(language: TranslationLanguage): TranslationLanguage[] {
    const portuguese = (candidate: TranslationLanguage): boolean => {
        return candidate.startsWith('Portuguese');
    };
    return TRANSLATION_LANGUAGES.filter((candidate) => {
        return candidate !== language && !(portuguese(candidate) && portuguese(language));
    });
}

describe('labelIsInLanguage', () => {
    describe.each(TRANSLATION_LANGUAGES)('%s', (language) => {
        it.each(LABELS[language])('finds the language in the label %j', (label) => {
            expect(labelIsInLanguage(label, language)).toBe(true);
        });

        it.each(otherLanguages(language).flatMap((other) => {
            return LABELS[other].filter((label) => {
                return !(language.startsWith('Portuguese') && label.toLowerCase().includes('portugu'));
            });
        }))('does not find it in the label of another language %j', (label) => {
            expect(labelIsInLanguage(label, language)).toBe(false);
        });

        it.each(NEUTRAL)('does not find it in a label that names no language %j', (label) => {
            expect(labelIsInLanguage(label, language)).toBe(false);
        });
    });

    it('takes both kinds of Portuguese for the same language', () => {
        expect(labelIsInLanguage('Portuguese', 'Portuguese (Brazil)')).toBe(true);
        expect(labelIsInLanguage('Portuguese - Brazilian Portuguese', 'Portuguese')).toBe(true);
    });

    it('finds the names of the source once the patch of ani-cli wrote them in a file name', () => {
        expect(labelIsInLanguage('Espa_ol', 'Spanish')).toBe(true);
        expect(labelIsInLanguage('Espa__ol', 'Spanish')).toBe(true);
        expect(labelIsInLanguage('Portugu_s - Brasil', 'Portuguese (Brazil)')).toBe(true);
        expect(labelIsInLanguage('Fran_ais', 'French')).toBe(true);
        expect(labelIsInLanguage(sourceLabelOf('Español'), 'Spanish')).toBe(true);
        expect(labelIsInLanguage(sourceLabelOf('Русский'), 'Russian')).toBe(true);
        expect(labelIsInLanguage(sourceLabelOf('Português - Brasil'), 'Portuguese (Brazil)')).toBe(true);
        expect(labelIsInLanguage(sourceLabelOf('Français'), 'French')).toBe(true);
        expect(labelIsInLanguage(sourceLabelOf('Türkçe'), 'Turkish')).toBe(true);
    });

    it('does not take a name the file name turned into underscores for any language', () => {
        TRANSLATION_LANGUAGES.forEach((language) => {
            expect(labelIsInLanguage('_______', language)).toBe(false);
            expect(labelIsInLanguage('___', language)).toBe(false);
        });
    });

    it('only takes a code when the label is a code and nothing else', () => {
        expect(labelIsInLanguage('de', 'German')).toBe(true);
        expect(labelIsInLanguage('Español de España', 'German')).toBe(false);
        expect(labelIsInLanguage('Subtitulado por fans', 'Portuguese')).toBe(false);
        expect(labelIsInLanguage('it is fine', 'Italian')).toBe(false);
        expect(labelIsInLanguage('en-US-x', 'English')).toBe(false);
    });

    it('ignores the spaces around the label', () => {
        expect(labelIsInLanguage('  es  ', 'Spanish')).toBe(true);
        expect(labelIsInLanguage('  Spanish ', 'Spanish')).toBe(true);
    });
});

describe('findSubtitleIn', () => {
    const ENGLISH: AnimeSubtitleTrack = { id: 'subtitle-English', label: 'English', kind: 'source' };
    const FULL: AnimeSubtitleTrack = { id: 'subtitle-Portuguese - Brazilian', label: 'Portuguese - Brazilian', kind: 'source' };
    const TRANSLATED: AnimeSubtitleTrack = { id: 'translated-Portuguese (Brazil)', label: 'Portuguese (Brazil)', kind: 'translated' };
    const FORCED: AnimeSubtitleTrack = { id: '', label: 'Portuguese - Brazilian (Forced)', kind: 'default' };

    it('gives the first subtitle in the language', () => {
        expect(findSubtitleIn([ENGLISH, FULL, TRANSLATED], 'Portuguese (Brazil)')).toBe(FULL);
        expect(findSubtitleIn([ENGLISH, TRANSLATED, FULL], 'Portuguese (Brazil)')).toBe(TRANSLATED);
    });

    it.each(['Portuguese - Brazilian (Forced)', 'Portuguese (Brazilian (FORCED))', 'Portuguese (Signs_Songs)', 'Portuguese (Signs & Songs)'])('gives the full subtitle that comes after the partial one %j', (label) => {
        expect(findSubtitleIn([{ ...FORCED, label }, ENGLISH, FULL], 'Portuguese (Brazil)')).toBe(FULL);
    });

    it('gives the first partial subtitle when there is no full one in the language', () => {
        const signs: AnimeSubtitleTrack = { id: 'subtitle-Portuguese (Signs)', label: 'Portuguese (Signs)', kind: 'source' };
        expect(findSubtitleIn([ENGLISH, FORCED, signs], 'Portuguese (Brazil)')).toBe(FORCED);
    });

    it('gives none when no subtitle is in the language', () => {
        expect(findSubtitleIn([], 'Spanish')).toBeUndefined();
        expect(findSubtitleIn([ENGLISH, FULL], 'Spanish')).toBeUndefined();
    });
});

describe('hasSubtitleIn', () => {
    it('finds a subtitle in the language wherever it is in the list, of any kind', () => {
        expect(
            hasSubtitleIn(
                [
                    { id: '', label: 'English', kind: 'default' },
                    { id: 'translated-Portuguese (Brazil)', label: 'Portuguese (Brazil)', kind: 'translated' }
                ],
                'Portuguese (Brazil)'
            )
        ).toBe(true);
    });

    it('finds none without subtitles, or when all are in other languages', () => {
        expect(hasSubtitleIn([], 'Spanish')).toBe(false);
        expect(hasSubtitleIn([{ id: '', label: 'English', kind: 'default' }], 'Spanish')).toBe(false);
    });
});

describe('subtitleMatchesLanguage', () => {
    describe.each(TRANSLATION_LANGUAGES)('%s', (language) => {
        it.each(LABELS[language])('matches the label %j', (label) => {
            expect(subtitleMatchesLanguage(label, language)).toBe(true);
        });

        it.each(otherLanguages(language).flatMap((other) => {
            return LABELS[other].filter((label) => {
                return !(language.startsWith('Portuguese') && label.toLowerCase().includes('portugu'));
            });
        }))('does not match the label of another language %j', (label) => {
            expect(subtitleMatchesLanguage(label, language)).toBe(false);
        });

        it.each(NEUTRAL)('does not match a neutral label %j', (label) => {
            expect(subtitleMatchesLanguage(label, language)).toBe(false);
        });
    });

    it.each([
        'Japanese',
        '日本語',
        'ja',
        'jp',
        'jpn',
        'ja-JP',
        'ja (2)',
        'ja-JP (2)',
        'ja (CC)',
        'ja (Forced)',
        'jpn (CC)',
        'ja-forced',
        'Japanese (Forced)',
        'Japanese (CC)',
        'Japanese (Signs)',
        'Japanese (Signs & Songs)',
        'episode.ja',
        'episode.ja-JP',
        'episode.ja_JP',
        'episode_ja',
        'episode-ja',
        'episode (ja)',
        'episode _ja_',
        'episode.ja.forced',
        'episode.ja.sdh',
        'episode.ja.v2',
        'episode.ja (2)',
        'Naruto.S01E01.jpn',
        'Frieren.jp',
        '  episode.JA  '
    ])('matches the Japanese subtitle label %j', (label) => {
        expect(subtitleMatchesLanguage(label, 'Japanese')).toBe(true);
    });

    it.each(['English', 'Portuguese (Brazil)', 'Spanish', 'Chinese', 'Default', 'aula', 'episode.en', 'episode.pt', 'photo.jpg', 'file.js', 'episode.jap', 'Japan', 'en-US-x', '   ', ''])(
        'does not match the non-Japanese subtitle label %j',
        (label) => {
            expect(subtitleMatchesLanguage(label, 'Japanese')).toBe(false);
        }
    );

    it('does not match prose words that happen to end with a short language code', () => {
        expect(subtitleMatchesLanguage('my anime id', 'Indonesian')).toBe(false);
        expect(subtitleMatchesLanguage('obra de', 'German')).toBe(false);
        expect(subtitleMatchesLanguage('let it', 'Italian')).toBe(false);
    });

    it('matches labels processed by sourceLabelOf', () => {
        expect(subtitleMatchesLanguage(sourceLabelOf('日本語'), 'Japanese')).toBe(true);
        expect(subtitleMatchesLanguage(sourceLabelOf('Japanese (Forced)'), 'Japanese')).toBe(true);
        expect(subtitleMatchesLanguage(sourceLabelOf('Español'), 'Spanish')).toBe(true);
        expect(subtitleMatchesLanguage(sourceLabelOf('Русский'), 'Russian')).toBe(true);
    });

    it.each(['English from Japanese audio', 'English - Japanese dub', 'English audio.ja'])(
        'matches %j as Japanese without audio or dub hint filtering',
        (label) => {
            expect(subtitleMatchesLanguage(label, 'Japanese')).toBe(true);
        }
    );
});

describe('hasFullSubtitleIn', () => {
    it('rejects partial subtitles and audio or dub hints without parentheses', () => {
        expect(hasFullSubtitleIn([{ id: '1', label: 'Japanese (Forced)', kind: 'source' }], 'Japanese')).toBe(false);
        expect(hasFullSubtitleIn([{ id: '2', label: 'English from Japanese audio', kind: 'source' }], 'Japanese')).toBe(false);
        expect(hasFullSubtitleIn([{ id: '3', label: 'English - Japanese dub', kind: 'source' }], 'Japanese')).toBe(false);
        expect(hasFullSubtitleIn([{ id: '4', label: 'English audio.ja', kind: 'source' }], 'Japanese')).toBe(false);
        expect(hasFullSubtitleIn([{ id: '5', label: 'Japanese (from audio)', kind: 'source' }], 'Japanese')).toBe(true);
        expect(hasFullSubtitleIn([{ id: '6', label: 'episode.ja', kind: 'generated' }], 'Japanese')).toBe(true);
    });
});
