import type { TranslationLanguage } from '@shared/anime';
import { preferredSubtitleLanguageOf } from '@shared/subtitleTarget';
import { useAppLanguage } from '../i18n/useTranslator';
import { useAppStore } from '../store/appStore';

export function usePreferredSubtitleLanguage(): TranslationLanguage | null {
    const animeSubtitles = useAppStore((state) => {
        return state.settings.animeSubtitles;
    });
    return preferredSubtitleLanguageOf(animeSubtitles, useAppLanguage());
}
