import { isMangaTranslationActive, type MangaChapterTranslation, type MangaTranslationJob } from '@shared/mangaTranslation';
import { useMangaStore } from '../store/mangaStore';
import { useMangaTranslationTarget } from './useMangaTranslationTarget';

export interface ChapterTranslation {
    job: MangaTranslationJob | undefined;
    translation: MangaChapterTranslation | undefined;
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
