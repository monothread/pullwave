import { useMemo } from 'react';
import type { TranslationLanguage } from '@shared/anime';
import { isMangaTranslationActive, type MangaChapterTranslation, type MangaTranslationJob } from '@shared/mangaTranslation';
import { useMangaStore } from '../store/mangaStore';
import { useMangaTranslationTarget } from './useMangaTranslationTarget';

export interface ChapterTranslation {
    job: MangaTranslationJob | undefined;
    translation: MangaChapterTranslation | undefined;
}

export interface DisplayChapterTranslation extends ChapterTranslation {
    available: MangaChapterTranslation[];
}

function latestSavedAt(translation: MangaChapterTranslation): number {
    let latest = 0;
    translation.pages.forEach((page) => {
        if (page.savedAt > latest) {
            latest = page.savedAt;
        }
    });
    return latest;
}

export function pickChapterTranslation(
    available: readonly MangaChapterTranslation[],
    targetLanguage: TranslationLanguage,
    preferredLanguage: TranslationLanguage | null
): MangaChapterTranslation | undefined {
    if (available.length === 0) {
        return undefined;
    }
    if (preferredLanguage !== null) {
        const preferred = available.find((candidate) => {
            return candidate.language === preferredLanguage;
        });
        if (preferred !== undefined) {
            return preferred;
        }
    }
    const target = available.find((candidate) => {
        return candidate.language === targetLanguage;
    });
    if (target !== undefined) {
        return target;
    }
    return available.reduce((newest, candidate) => {
        return latestSavedAt(candidate) > latestSavedAt(newest) ? candidate : newest;
    });
}

export function useChapterTranslation(chapterId: number | null): ChapterTranslation {
    const language = useMangaTranslationTarget();
    const job = useMangaStore((state) => {
        return state.translationJobs.find((candidate) => {
            return candidate.chapterId === chapterId && isMangaTranslationActive(candidate);
        });
    });
    const translation = useMangaStore((state) => {
        return state.translations.find((candidate) => {
            return candidate.chapterId === chapterId && candidate.language === language;
        });
    });
    return { job, translation };
}

export function useDisplayChapterTranslation(
    chapterId: number | null,
    preferredLanguage: TranslationLanguage | null
): DisplayChapterTranslation {
    const targetLanguage = useMangaTranslationTarget();
    const translations = useMangaStore((state) => {
        return state.translations;
    });
    const job = useMangaStore((state) => {
        return state.translationJobs.find((candidate) => {
            return candidate.chapterId === chapterId && isMangaTranslationActive(candidate);
        });
    });
    const available = useMemo(() => {
        if (chapterId === null) {
            return [];
        }
        return translations
            .filter((candidate) => {
                return candidate.chapterId === chapterId && candidate.pages.length > 0;
            })
            .sort((first, second) => {
                return first.language.localeCompare(second.language);
            });
    }, [translations, chapterId]);
    const translation = useMemo(() => {
        return pickChapterTranslation(available, targetLanguage, preferredLanguage);
    }, [available, targetLanguage, preferredLanguage]);
    return { job, translation, available };
}
