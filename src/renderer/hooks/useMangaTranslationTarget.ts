import type { TranslationLanguage } from '@shared/anime';
import { mangaTranslationTargetOf } from '@shared/subtitleTarget';
import { useAppLanguage } from '../i18n/useTranslator';
import { useAppStore } from '../store/appStore';

export function useMangaTranslationTarget(): TranslationLanguage {
    const settings = useAppStore((state) => {
        return state.settings;
    });
    return mangaTranslationTargetOf(settings, useAppLanguage());
}
