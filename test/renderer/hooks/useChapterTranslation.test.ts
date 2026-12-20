// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { DEFAULT_SETTINGS } from '@shared/constants';
import type { MangaChapterTranslation, MangaTranslationJob } from '@shared/mangaTranslation';
import { pickChapterTranslation, useDisplayChapterTranslation } from '@renderer/hooks/useChapterTranslation';
import { useAppStore } from '@renderer/store/appStore';
import { useMangaStore } from '@renderer/store/mangaStore';

const initialApp = useAppStore.getState();
const initialManga = useMangaStore.getState();

const PT: MangaChapterTranslation = { chapterId: 8, language: 'Portuguese (Brazil)', pages: [{ index: 0, savedAt: 100 }], complete: false };
const EN: MangaChapterTranslation = { chapterId: 8, language: 'English', pages: [{ index: 0, savedAt: 50 }], complete: true };
const ES: MangaChapterTranslation = {
    chapterId: 8,
    language: 'Spanish',
    pages: [
        { index: 0, savedAt: 10 },
        { index: 1, savedAt: 200 }
    ],
    complete: false
};
const ACTIVE_JOB: MangaTranslationJob = { chapterId: 8, language: 'French', status: 'running', pagesDone: 1, pageCount: 5, kept: 0, download: null, reason: null };

beforeEach(() => {
    useAppStore.setState({ ...initialApp, settings: { ...DEFAULT_SETTINGS, animeSubtitles: 'English' } });
    useMangaStore.setState({ ...initialManga, translations: [], translationJobs: [] });
});

describe('pickChapterTranslation', () => {
    it('returns undefined when no translation is available', () => {
        expect(pickChapterTranslation([], 'English', null)).toBeUndefined();
    });

    it('prefers the explicitly chosen language over the target language', () => {
        expect(pickChapterTranslation([EN, PT, ES], 'English', 'Portuguese (Brazil)')).toBe(PT);
    });

    it('falls back to the target language when no preferred language matches', () => {
        expect(pickChapterTranslation([EN, PT, ES], 'English', null)).toBe(EN);
        expect(pickChapterTranslation([EN, PT], 'English', 'French')).toBe(EN);
    });

    it('falls back to the translation with the newest page savedAt and keeps the first on ties', () => {
        expect(pickChapterTranslation([PT, ES], 'English', null)).toBe(ES);
        const tiedA: MangaChapterTranslation = { chapterId: 8, language: 'French', pages: [{ index: 0, savedAt: 100 }], complete: false };
        expect(pickChapterTranslation([PT, tiedA], 'English', null)).toBe(PT);
        expect(pickChapterTranslation([PT], 'English', null)).toBe(PT);
    });
});

describe('useDisplayChapterTranslation', () => {
    it('returns empty state when chapterId is null', () => {
        useMangaStore.setState({ translations: [EN, PT], translationJobs: [ACTIVE_JOB] });
        const { result } = renderHook(() => {
            return useDisplayChapterTranslation(null, null);
        });
        expect(result.current).toEqual({ job: undefined, translation: undefined, available: [] });
    });

    it('filters out empty and other-chapter translations, sorts available by language, and finds active jobs regardless of language', () => {
        const empty: MangaChapterTranslation = { chapterId: 8, language: 'French', pages: [], complete: false };
        const otherChapter: MangaChapterTranslation = { chapterId: 9, language: 'German', pages: [{ index: 0, savedAt: 999 }], complete: true };
        const finishedJob: MangaTranslationJob = { ...ACTIVE_JOB, status: 'done' };
        useMangaStore.setState({
            translations: [ES, empty, otherChapter, PT],
            translationJobs: [finishedJob, ACTIVE_JOB]
        });
        const { result } = renderHook(() => {
            return useDisplayChapterTranslation(8, null);
        });
        expect(result.current.available.map((item) => {
            return item.language;
        })).toEqual(['Portuguese (Brazil)', 'Spanish']);
        expect(result.current.translation).toBe(ES);
        expect(result.current.job).toBe(ACTIVE_JOB);
    });
});
