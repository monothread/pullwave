import type { ANIME_SUBTITLE_LANGUAGES, AnimeSubtitleSetting, TranslationLanguage } from './anime';
import { SAME_AS_SUBTITLES } from './mangaTranslation';
import type { LanguageCode, Settings } from './types';

export type AnimeSubtitleLanguage = (typeof ANIME_SUBTITLE_LANGUAGES)[number];

export const SUBTITLE_FALLBACK_LABEL = 'English';

export const SUBTITLE_LABEL_OF_LANGUAGE: Record<LanguageCode, AnimeSubtitleLanguage> = {
    en: 'English',
    pt: 'Portuguese',
    es: 'Spanish',
    zh: SUBTITLE_FALLBACK_LABEL,
    ja: SUBTITLE_FALLBACK_LABEL
};

const TRANSLATION_OF_SUBTITLE: Record<AnimeSubtitleLanguage, TranslationLanguage> = {
    English: 'English',
    Portuguese: 'Portuguese (Brazil)',
    Spanish: 'Spanish',
    French: 'French',
    German: 'German',
    Italian: 'Italian',
    Russian: 'Russian'
};

const TRANSLATION_OF_APP_LANGUAGE: Record<LanguageCode, TranslationLanguage> = {
    en: 'English',
    pt: 'Portuguese (Brazil)',
    es: 'Spanish',
    ja: 'Japanese',
    zh: 'Chinese'
};

export function translationTargetOf(setting: AnimeSubtitleSetting, appLanguage: LanguageCode): TranslationLanguage {
    if (setting === 'default') {
        return TRANSLATION_OF_APP_LANGUAGE[appLanguage];
    }
    if (setting === 'auto') {
        return TRANSLATION_OF_SUBTITLE[SUBTITLE_LABEL_OF_LANGUAGE[appLanguage]];
    }
    return TRANSLATION_OF_SUBTITLE[setting];
}

export function preferredSubtitleLanguageOf(setting: AnimeSubtitleSetting, appLanguage: LanguageCode): TranslationLanguage | null {
    return setting === 'default' ? null : translationTargetOf(setting, appLanguage);
}

export function mangaTranslationTargetOf({ mangaTranslationLanguage, animeSubtitles }: Pick<Settings, 'mangaTranslationLanguage' | 'animeSubtitles'>, appLanguage: LanguageCode): TranslationLanguage {
    return mangaTranslationLanguage === SAME_AS_SUBTITLES ? translationTargetOf(animeSubtitles, appLanguage) : mangaTranslationLanguage;
}

const CODE_OF_TRANSLATION: Record<TranslationLanguage, string> = {
    'Portuguese (Brazil)': 'pt',
    Portuguese: 'pt',
    Spanish: 'es',
    English: 'en',
    French: 'fr',
    German: 'de',
    Italian: 'it',
    Russian: 'ru',
    Japanese: 'ja',
    Chinese: 'zh',
    Korean: 'ko',
    Arabic: 'ar',
    Turkish: 'tr',
    Indonesian: 'id'
};

export function isWrittenIn(sourceLanguage: string, target: TranslationLanguage): boolean {
    return sourceLanguage.toLowerCase().split(/[-_]/)[0] === CODE_OF_TRANSLATION[target];
}
