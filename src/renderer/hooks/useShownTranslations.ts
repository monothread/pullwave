import { useMemo } from 'react';
import type { LibraryManga } from '@shared/manga';
import type { MangaTranslationJob } from '@shared/mangaTranslation';
import { useMangaStore } from '../store/mangaStore';
import { useHiddenSourceIds } from './useShownManga';

export interface ShownTranslation {
    job: MangaTranslationJob;
    mangaTitle: string | null;
    chapterName: string;
    chapterNumber: number | null;
}

interface KnownChapter {
    sourceId: string;
    mangaTitle: string;
    chapterName: string;
    chapterNumber: number | null;
}

function chaptersOf(library: readonly LibraryManga[], wanted: ReadonlySet<number>): Map<number, KnownChapter> {
    const found = new Map<number, KnownChapter>();
    library.forEach((manga) => {
        manga.chapters.forEach((chapter) => {
            if (wanted.has(chapter.id)) {
                found.set(chapter.id, { sourceId: manga.sourceId, mangaTitle: manga.title, chapterName: chapter.name, chapterNumber: chapter.number });
            }
        });
    });
    return found;
}

export function useShownTranslations(): ShownTranslation[] {
    const hidden = useHiddenSourceIds();
    const jobs = useMangaStore((state) => {
        return state.translationJobs;
    });
    const library = useMangaStore((state) => {
        return state.library;
    });
    return useMemo(() => {
        if (jobs.length === 0) {
            return [];
        }
        const chapters = chaptersOf(
            library,
            new Set(
                jobs.map((job) => {
                    return job.chapterId;
                })
            )
        );
        return jobs.flatMap((job): ShownTranslation[] => {
            const chapter = chapters.get(job.chapterId);
            if (chapter === undefined) {
                return [{ job, mangaTitle: null, chapterName: '', chapterNumber: null }];
            }
            const { sourceId, ...shown } = chapter;
            return hidden.has(sourceId) ? [] : [{ job, ...shown }];
        });
    }, [jobs, library, hidden]);
}
