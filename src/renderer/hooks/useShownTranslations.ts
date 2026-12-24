import { useMemo } from 'react';
import type { LibraryManga } from '@shared/manga';
import { isMangaTranslationActive, type MangaTranslationJob } from '@shared/mangaTranslation';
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

export function useTranslationSummary(): { active: number; hasAny: boolean } {
    const hidden = useHiddenSourceIds();
    const summary = useMangaStore((state) => {
        const activeIds: number[] = [];
        const allIds: number[] = [];
        state.translationJobs.forEach((job) => {
            allIds.push(job.chapterId);
            if (isMangaTranslationActive(job)) {
                activeIds.push(job.chapterId);
            }
        });
        return `${activeIds.join(',')}|${allIds.join(',')}`;
    });
    const library = useMangaStore((state) => {
        return hidden.size > 0 && summary.length > 1 ? state.library : null;
    });
    return useMemo(() => {
        const [activePart = '', allPart = ''] = summary.split('|');
        if (allPart.length === 0) {
            return { active: 0, hasAny: false };
        }
        const activeIds = activePart.length === 0 ? [] : activePart.split(',').map(Number);
        const allIds = allPart.split(',').map(Number);
        if (hidden.size === 0 || library === null) {
            return { active: activeIds.length, hasAny: allIds.length > 0 };
        }
        const wanted = new Set(allIds);
        const hiddenChapters = new Set<number>();
        library.forEach((manga) => {
            if (!hidden.has(manga.sourceId)) {
                return;
            }
            manga.chapters.forEach((chapter) => {
                if (wanted.has(chapter.id)) {
                    hiddenChapters.add(chapter.id);
                }
            });
        });
        let visibleActive = 0;
        activeIds.forEach((id) => {
            if (!hiddenChapters.has(id)) {
                visibleActive += 1;
            }
        });
        return { active: visibleActive, hasAny: allIds.length > hiddenChapters.size };
    }, [summary, library, hidden]);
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
