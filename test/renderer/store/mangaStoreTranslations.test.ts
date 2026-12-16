// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { runSuggestion } from '@renderer/home/searchActions';
import { MOUSE_BACK_BUTTON, useMouseNavigation } from '@renderer/hooks/useMouseNavigation';
import { DEFAULT_SETTINGS } from '@shared/constants';
import type { MangaChapterTranslation, MangaTranslationJob } from '@shared/mangaTranslation';
import { runPrimary } from '@renderer/spotlight/spotlightActions';
import { useAppStore } from '@renderer/store/appStore';
import { useMangaStore, type ReaderChapter } from '@renderer/store/mangaStore';
import { defer } from '../../helpers/defer';
import { makeReading } from '../../helpers/homeFixtures';
import { makeChapterRecord, makeLibraryManga, makeMangaStatus } from '../../helpers/mangaFixtures';
import { installMockApi, type MockApiHandle } from '../../helpers/mockApi';

const initialApp = useAppStore.getState();
const initialManga = useMangaStore.getState();
const CHAPTERS: ReaderChapter[] = [{ remoteId: 11, libraryChapterId: 5, name: 'One', number: 1 }];
const PARTIAL: MangaChapterTranslation = { chapterId: 5, language: 'English', pages: [{ index: 0, savedAt: 1 }], complete: false };
const COMPLETE: MangaChapterTranslation = { chapterId: 5, language: 'English', pages: [{ index: 0, savedAt: 1 }, { index: 1, savedAt: 2 }], complete: true };
const RUNNING: MangaTranslationJob = { chapterId: 5, language: 'English', status: 'running', pagesDone: 1, pageCount: 2, kept: 0, download: null, reason: null };

let mock: MockApiHandle;

beforeEach(() => {
    mock = installMockApi();
    mock.api.manga.status.mockResolvedValue(makeMangaStatus());
    useAppStore.setState({ ...initialApp, tab: 'manga', settings: DEFAULT_SETTINGS, toasts: [] });
    useMangaStore.setState({ ...initialManga });
});

async function readChapter(): Promise<void> {
    mock.api.manga.readPages.mockResolvedValue({ ok: true, value: { pages: ['a'], local: true, missing: [] } });
    await useMangaStore.getState().openReader('One Piece', CHAPTERS, 0);
    expect(useMangaStore.getState().reader.status).toBe('ready');
}

describe('the reader left open', () => {
    it('does not cover the manga chosen in the start screen to continue reading', async () => {
        const other = makeLibraryManga([makeChapterRecord({ id: 9 })], { id: 2, remoteId: 70, title: 'Bleach' });
        useMangaStore.setState({ library: [other] });
        await readChapter();
        useAppStore.getState().setTab('home');
        runPrimary({ kind: 'manga', reason: 'continue', entry: makeReading({ libraryMangaId: 2, mangaRemoteId: 70, title: 'Bleach' }) } as Parameters<typeof runPrimary>[0]);
        expect(useAppStore.getState().tab).toBe('manga');
        expect(useMangaStore.getState().selection?.manga.title).toBe('Bleach');
        expect(useMangaStore.getState().reader.status).toBe('closed');
    });

    it('stays open when a translation is tried again from the anime section', async () => {
        await readChapter();
        useAppStore.getState().setTab('anime');
        await useMangaStore.getState().retryTranslation(9, 'French');
        expect(mock.api.manga.translateChapter.mock.calls).toEqual([[9, false, 'French']]);
        expect(useAppStore.getState().tab).toBe('anime');
        expect(useMangaStore.getState().reader.status).toBe('ready');
    });
});

describe('what the main process says while a list is being read', () => {
    it('keeps the translation that ended while the list was being read again', async () => {
        await useMangaStore.getState().init();
        const list = defer<MangaChapterTranslation[]>();
        mock.api.manga.translations.mockReturnValueOnce(list.promise).mockResolvedValueOnce([COMPLETE]);
        const refreshed = useMangaStore.getState().refreshTranslations();
        mock.emitMangaTranslation(COMPLETE);
        list.resolve([PARTIAL]);
        await refreshed;
        expect(useMangaStore.getState().translations).toEqual([COMPLETE]);
    });

    it('drops the card of the job that ended while the window was starting', async () => {
        const list = defer<MangaChapterTranslation[]>();
        mock.api.manga.translations.mockReturnValueOnce(list.promise);
        mock.api.manga.translationJobs.mockResolvedValueOnce([RUNNING]);
        const started = useMangaStore.getState().init();
        await vi.waitFor(() => {
            expect(mock.api.manga.translationJobs).toHaveBeenCalledTimes(1);
        });
        mock.emitMangaTranslationJob({ ...RUNNING, status: 'done', pagesDone: 2 });
        list.resolve([COMPLETE]);
        await started;
        expect(useMangaStore.getState().translationJobs).toEqual([]);
    });
});

describe('the manga being read, chosen in the search of the top', () => {
    it('lets the mouse go back to the reader that the search closed', async () => {
        const { unmount } = renderHook(() => {
            useMouseNavigation();
        });
        const saved = makeLibraryManga([makeChapterRecord({ id: 5, remoteId: 11 })], { id: 1, remoteId: 7, title: 'One Piece' });
        mock.api.manga.library.mockResolvedValue([saved]);
        useMangaStore.setState({ library: [saved] });
        await act(async () => {
            runSuggestion({ kind: 'manga', manga: saved } as Parameters<typeof runSuggestion>[0]);
            await Promise.resolve();
        });
        await act(readChapter);
        await act(async () => {
            runSuggestion({ kind: 'manga', manga: saved } as Parameters<typeof runSuggestion>[0]);
            await Promise.resolve();
        });
        expect(useMangaStore.getState().reader.status).toBe('closed');
        await act(async () => {
            window.dispatchEvent(new MouseEvent('mouseup', { button: MOUSE_BACK_BUTTON, bubbles: true, cancelable: true }));
            await Promise.resolve();
        });
        expect(useMangaStore.getState()).toMatchObject({ view: 'library', reader: { status: 'ready', mangaTitle: 'One Piece' } });
        unmount();
    });
});
