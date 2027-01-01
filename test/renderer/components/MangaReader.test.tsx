// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEFAULT_SETTINGS } from '@shared/constants';
import { CLOUDFLARE_SHOW_AFTER_MS } from '@renderer/components/MangaCloudflareNotice';
import { MangaReader } from '@renderer/components/MangaReader';
import { loadLastChapter, loadLastPosition, loadProgress, loadReaderPrefs, saveLastPosition, PREFS_KEY, progressKey, saveProgress, saveReaderPrefs } from '@renderer/components/readerPrefs';
import { useAppStore } from '@renderer/store/appStore';
import { useMangaStore, type MangaReaderState, type ReaderChapter } from '@renderer/store/mangaStore';
import { useStorageStore } from '@renderer/store/storageStore';
import { makeChapterRecord, makeLibraryManga } from '../../helpers/mangaFixtures';
import { installMockApi, type MockApiHandle } from '../../helpers/mockApi';
import { installFakeFullscreen, type FakeFullscreen } from '../../helpers/fakeFullscreen';
import { useFxStore } from '@renderer/fx/fxStore';
import { useUiPrefsStore } from '@renderer/store/uiPrefsStore';

const { playUiSoundMock } = vi.hoisted(() => {
    return { playUiSoundMock: vi.fn() };
});
vi.mock('@renderer/sound/uiSound', () => {
    return { playUiSound: playUiSoundMock, setUiSoundVolume: vi.fn() };
});

let mock: MockApiHandle;
const initialApp = useAppStore.getState();
const initialManga = useMangaStore.getState();
const initialStorage = useStorageStore.getState();

const CHAPTERS: ReaderChapter[] = [
    { remoteId: 1, libraryChapterId: null, name: 'Chapter 1', number: 1 },
    { remoteId: 2, libraryChapterId: 8, name: 'Chapter 2', number: 2 },
    { remoteId: 3, libraryChapterId: null, name: '', number: 3 }
];
const PAGES = ['http://127.0.0.1:4321/p/0', 'http://127.0.0.1:4321/p/1', 'http://127.0.0.1:4321/p/2'];

function open(patch: Partial<MangaReaderState> = {}): void {
    useMangaStore.setState({ reader: { status: 'ready', mangaTitle: 'One Piece', chapters: CHAPTERS, index: 1, pages: PAGES, local: false, missing: [], error: null, ...patch } });
}

function shownPage(): string | null {
    return screen.getByRole('img').getAttribute('src');
}

beforeEach(() => {
    window.localStorage.clear();
    playUiSoundMock.mockClear();
    useFxStore.setState({ celebrations: 0, failures: 0, dances: 0, rainbow: false });
    useUiPrefsStore.setState({ sounds: true });
    mock = installMockApi();
    mock.api.manga.readPages.mockResolvedValue({ ok: true, value: { pages: PAGES, local: false, missing: [] } });
    useAppStore.setState({ ...initialApp, settings: DEFAULT_SETTINGS, toasts: [] });
    useMangaStore.setState({ ...initialManga });
    useStorageStore.setState({ ...initialStorage, storageFull: null });
});

describe('MangaReader the bar', () => {
    it('shows nothing while it is closed', () => {
        const { container } = render(<MangaReader />);
        expect(container).toBeEmptyDOMElement();
    });

    it('says what is being read and where, and closes', async () => {
        const user = userEvent.setup();
        open();
        render(<MangaReader />);
        expect(screen.getByRole('region', { name: 'Reader' })).toBeInTheDocument();
        expect(screen.getByText('One Piece · Chapter 2')).toBeInTheDocument();
        expect(screen.getByText('1 / 3')).toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: '← CLOSE' }));
        expect(useMangaStore.getState().reader.status).toBe('closed');
    });

    it('names a chapter that has no name by its number', () => {
        open({ index: 2 });
        render(<MangaReader />);
        expect(screen.getByText('One Piece · #3')).toBeInTheDocument();
    });

    it('goes to the next and the previous chapter, and disables them at the ends', async () => {
        const user = userEvent.setup();
        open({ index: 0 });
        render(<MangaReader />);
        expect(screen.getByRole('button', { name: 'PREVIOUS CHAPTER' })).toBeDisabled();
        await user.click(screen.getByRole('button', { name: 'NEXT CHAPTER' }));
        expect(mock.api.manga.readPages).toHaveBeenCalledWith({ chapterRemoteId: 2, libraryChapterId: 8 });
        expect(useMangaStore.getState().reader.index).toBe(1);
        open({ index: 2 });
        expect(await screen.findByRole('button', { name: 'NEXT CHAPTER' })).toBeDisabled();
        await user.click(screen.getByRole('button', { name: 'PREVIOUS CHAPTER' }));
        expect(mock.api.manga.readPages).toHaveBeenLastCalledWith({ chapterRemoteId: 2, libraryChapterId: 8 });
    });

    it('says while the pages are loading, why they could not be, and when there are none', () => {
        open({ status: 'loading', pages: [] });
        const { rerender } = render(<MangaReader />);
        expect(screen.getByText('Loading the pages…')).toBeInTheDocument();
        expect(screen.queryByText(/ \/ /)).not.toBeInTheDocument();
        open({ status: 'error', pages: [], error: { code: 'API_ERROR', message: 'Cloudflare bypass currently disabled' } });
        rerender(<MangaReader />);
        expect(screen.getByRole('alert')).toHaveTextContent('The site or the extension reported an error.');
        expect(within(screen.getByRole('alert')).getByRole('button')).toHaveAttribute('title', 'Click to see the technical error');
        open({ pages: [] });
        rerender(<MangaReader />);
        expect(screen.getByText('This chapter has no pages.')).toBeInTheDocument();
    });
});

describe('MangaReader single page', () => {
    it('shows the first page and moves with the keys of the direction', () => {
        open();
        render(<MangaReader />);
        expect(shownPage()).toBe(PAGES[0]);
        expect(screen.getByRole('img')).toHaveAccessibleName('Page 1');
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(shownPage()).toBe(PAGES[1]);
        fireEvent.keyDown(window, { key: 'ArrowDown' });
        expect(shownPage()).toBe(PAGES[2]);
        fireEvent.keyDown(window, { key: 'ArrowLeft' });
        fireEvent.keyDown(window, { key: 'PageUp' });
        expect(shownPage()).toBe(PAGES[0]);
        fireEvent.keyDown(window, { key: ' ' });
        expect(shownPage()).toBe(PAGES[1]);
        fireEvent.keyDown(window, { key: ' ', shiftKey: true });
        expect(shownPage()).toBe(PAGES[0]);
        fireEvent.keyDown(window, { key: 'End' });
        expect(shownPage()).toBe(PAGES[2]);
        fireEvent.keyDown(window, { key: 'Home' });
        expect(shownPage()).toBe(PAGES[0]);
    });

    it('moves by the click on the sides of the page, by the direction', async () => {
        const user = userEvent.setup();
        open();
        render(<MangaReader />);
        const stage = screen.getByTestId('reader-stage');
        stage.getBoundingClientRect = () => {
            return { left: 0, width: 200, top: 0, right: 200, bottom: 100, height: 100, x: 0, y: 0, toJSON: () => {return undefined} };
        };
        fireEvent.click(stage, { clientX: 150 });
        expect(shownPage()).toBe(PAGES[1]);
        fireEvent.click(stage, { clientX: 50 });
        expect(shownPage()).toBe(PAGES[0]);
        await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
        await user.selectOptions(screen.getByLabelText('Reading direction'), 'rtl');
        await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
        fireEvent.click(stage, { clientX: 50 });
        expect(shownPage()).toBe(PAGES[1]);
        fireEvent.click(stage, { clientX: 150 });
        expect(shownPage()).toBe(PAGES[0]);
        fireEvent.keyDown(window, { key: 'ArrowLeft' });
        expect(shownPage()).toBe(PAGES[1]);
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(shownPage()).toBe(PAGES[0]);
    });

    it('shows the end zone past the last page and opens the next chapter at its first page on the next advance', async () => {
        saveProgress('One Piece|3', 2);
        open();
        render(<MangaReader />);
        fireEvent.keyDown(window, { key: 'End' });
        expect(mock.api.manga.readPages).not.toHaveBeenCalled();
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(mock.api.manga.readPages).not.toHaveBeenCalled();
        const zone = screen.getByTestId('reader-zone-end');
        expect(within(zone).getByText('#3')).toBeInTheDocument();
        expect(zone.querySelector('.reader__zone-arrow')).toHaveTextContent('→');
        expect(within(zone).getByText('Advance again to go to the next chapter, or go back to stay.')).toBeInTheDocument();
        expect(within(zone).queryByRole('progressbar')).not.toBeInTheDocument();
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(mock.api.manga.readPages).toHaveBeenLastCalledWith({ chapterRemoteId: 3, libraryChapterId: null });
        expect(await screen.findByText('1 / 3')).toBeInTheDocument();
        expect(useMangaStore.getState().reader).toMatchObject({ index: 2, entry: 'start', status: 'ready' });
        expect(screen.queryByTestId('reader-zone-end')).not.toBeInTheDocument();
        fireEvent.keyDown(window, { key: 'ArrowLeft' });
        fireEvent.keyDown(window, { key: 'ArrowLeft' });
        expect(await screen.findByText('3 / 3')).toBeInTheDocument();
        expect(useMangaStore.getState().reader).toMatchObject({ index: 1, entry: 'end', status: 'ready' });
        expect(screen.queryByTestId('reader-complete')).toBeNull();
        expect(useFxStore.getState().celebrations).toBe(1);
    });

    describe('across the seasons of a series', () => {
        const SEASON_ONE = makeLibraryManga([makeChapterRecord({ id: 10, remoteId: 100, name: 'S1', number: 1, sourceOrder: 1 })], { id: 1, remoteId: 7, title: 'One Piece', series: 'One Piece', season: 1 });
        const SEASON_TWO = makeLibraryManga([makeChapterRecord({ id: 20, remoteId: 200, name: 'S2 first', number: 1, sourceOrder: 1 }), makeChapterRecord({ id: 21, remoteId: 201, name: 'S2 last', number: 2, sourceOrder: 2 })], {
            id: 2,
            remoteId: 8,
            title: 'One Piece 2',
            series: 'One Piece',
            season: 2
        });
        const SUMMARY = { remoteId: 7, sourceId: '123', title: 'One Piece', thumbnailUrl: null };

        beforeEach(() => {
            useMangaStore.setState({ library: [SEASON_TWO, SEASON_ONE] });
        });

        it('offers the next chapter at the end of the season and opens the first chapter of the next one', async () => {
            const user = userEvent.setup();
            open({ index: 2, manga: SUMMARY });
            render(<MangaReader />);
            expect(screen.getByRole('button', { name: 'NEXT CHAPTER' })).toBeEnabled();
            await user.click(screen.getByRole('button', { name: 'NEXT CHAPTER' }));
            expect(mock.api.manga.readPages).toHaveBeenLastCalledWith({ chapterRemoteId: 200, libraryChapterId: 20 });
            expect(useMangaStore.getState().reader).toMatchObject({ mangaTitle: 'One Piece 2', index: 0 });
        });

        it('offers the previous chapter at the start of the season and opens the last chapter of the previous one', async () => {
            const user = userEvent.setup();
            open({ index: 0, mangaTitle: 'One Piece 2', manga: { remoteId: 8, sourceId: '123', title: 'One Piece 2', thumbnailUrl: null }, chapters: [{ remoteId: 200, libraryChapterId: 20, name: 'S2 first', number: 1 }] });
            render(<MangaReader />);
            await user.click(screen.getByRole('button', { name: 'PREVIOUS CHAPTER' }));
            expect(mock.api.manga.readPages).toHaveBeenLastCalledWith({ chapterRemoteId: 100, libraryChapterId: 10 });
            expect(useMangaStore.getState().reader).toMatchObject({ mangaTitle: 'One Piece', index: 0 });
        });

        it('disables the buttons at the ends of the first and the last seasons', () => {
            open({ index: 0, manga: SUMMARY, chapters: [{ remoteId: 100, libraryChapterId: 10, name: 'S1', number: 1 }] });
            const { unmount } = render(<MangaReader />);
            expect(screen.getByRole('button', { name: 'PREVIOUS CHAPTER' })).toBeDisabled();
            expect(screen.getByRole('button', { name: 'NEXT CHAPTER' })).toBeEnabled();
            unmount();
            open({ index: 0, mangaTitle: 'One Piece 2', manga: { remoteId: 8, sourceId: '123', title: 'One Piece 2', thumbnailUrl: null }, chapters: [{ remoteId: 201, libraryChapterId: 21, name: 'S2 last', number: 2 }] });
            render(<MangaReader />);
            expect(screen.getByRole('button', { name: 'NEXT CHAPTER' })).toBeDisabled();
        });
    });

    it('shows the start zone before the first page and opens the previous chapter at its last page without celebrating', async () => {
        saveProgress('One Piece|1', 0);
        open();
        render(<MangaReader />);
        fireEvent.keyDown(window, { key: 'ArrowLeft' });
        expect(mock.api.manga.readPages).not.toHaveBeenCalled();
        const zone = screen.getByTestId('reader-zone-start');
        expect(within(zone).getByText('Chapter 1')).toBeInTheDocument();
        expect(zone.querySelector('.reader__zone-arrow')).toHaveTextContent('←');
        fireEvent.keyDown(window, { key: 'ArrowLeft' });
        expect(mock.api.manga.readPages).toHaveBeenLastCalledWith({ chapterRemoteId: 1, libraryChapterId: null });
        expect(await screen.findByText('3 / 3')).toBeInTheDocument();
        expect(useMangaStore.getState().reader).toMatchObject({ index: 0, entry: 'end', status: 'ready' });
        expect(screen.queryByTestId('reader-complete')).toBeNull();
        expect(useFxStore.getState().celebrations).toBe(0);
    });

    it('navigates between pages and transition zones by clicking the sides and the zone button without double firing', async () => {
        const user = userEvent.setup();
        open();
        render(<MangaReader />);
        const stage = stageOf200();
        fireEvent.click(stage, { clientX: 10 });
        const startZone = screen.getByTestId('reader-zone-start');
        expect(within(startZone).getByText('Chapter 1')).toBeInTheDocument();
        fireEvent.click(stage, { clientX: 190 });
        expect(screen.queryByTestId('reader-zone-start')).not.toBeInTheDocument();
        expect(shownPage()).toBe(PAGES[0]);
        fireEvent.click(stage, { clientX: 10 });
        await user.click(within(screen.getByTestId('reader-zone-start')).getByRole('button', { name: 'GO TO THE PREVIOUS CHAPTER' }));
        expect(mock.api.manga.readPages).toHaveBeenCalledTimes(1);
        expect(mock.api.manga.readPages).toHaveBeenLastCalledWith({ chapterRemoteId: 1, libraryChapterId: null });
        expect(await screen.findByText('3 / 3')).toBeInTheDocument();
        const nextStage = stageOf200();
        fireEvent.click(nextStage, { clientX: 190 });
        expect(screen.getByTestId('reader-zone-end')).toBeInTheDocument();
        fireEvent.click(nextStage, { clientX: 100 });
        expect(screen.getByTestId('reader-zone-end')).toBeInTheDocument();
        fireEvent.click(nextStage, { clientX: 10 });
        expect(screen.queryByTestId('reader-zone-end')).not.toBeInTheDocument();
        expect(shownPage()).toBe(PAGES[2]);
        fireEvent.click(nextStage, { clientX: 190 });
        await user.click(within(screen.getByTestId('reader-zone-end')).getByRole('button', { name: 'GO TO THE NEXT CHAPTER' }));
        expect(mock.api.manga.readPages).toHaveBeenCalledTimes(2);
        expect(mock.api.manga.readPages).toHaveBeenLastCalledWith({ chapterRemoteId: 2, libraryChapterId: 8 });
        expect(await screen.findByText('1 / 3')).toBeInTheDocument();
    });

    it('lets Space activate the focused transition zone button instead of turning the page', async () => {
        const user = userEvent.setup();
        saveReaderPrefs({ ...loadReaderPrefs(), chapterSwitch: false });
        open();
        render(<MangaReader />);
        fireEvent.keyDown(window, { key: 'End' });
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        const nextButton = within(screen.getByTestId('reader-zone-end')).getByRole('button', { name: 'GO TO THE NEXT CHAPTER' });
        nextButton.focus();
        await user.keyboard(' ');
        expect(mock.api.manga.readPages).toHaveBeenCalledTimes(1);
        expect(mock.api.manga.readPages).toHaveBeenLastCalledWith({ chapterRemoteId: 3, libraryChapterId: null });
        expect(await screen.findByText('1 / 3')).toBeInTheDocument();
        fireEvent.keyDown(window, { key: 'ArrowLeft' });
        const prevButton = within(screen.getByTestId('reader-zone-start')).getByRole('button', { name: 'GO TO THE PREVIOUS CHAPTER' });
        prevButton.focus();
        await user.keyboard(' ');
        expect(mock.api.manga.readPages).toHaveBeenCalledTimes(2);
        expect(mock.api.manga.readPages).toHaveBeenLastCalledWith({ chapterRemoteId: 2, libraryChapterId: 8 });
        expect(await screen.findByText('3 / 3')).toBeInTheDocument();
    });

    it('ignores rapid repeated advances on the transition zone so it does not skip a chapter', async () => {
        let resolvePages: (value: { ok: true; value: { pages: string[]; local: false; missing: number[] } }) => void = () => {
            return undefined;
        };
        mock.api.manga.readPages.mockReturnValue(
            new Promise((resolve) => {
                resolvePages = resolve;
            })
        );
        open({ index: 0 });
        render(<MangaReader />);
        fireEvent.keyDown(window, { key: 'End' });
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        const button = within(screen.getByTestId('reader-zone-end')).getByRole('button', { name: 'GO TO THE NEXT CHAPTER' });
        fireEvent.click(button);
        fireEvent.click(button);
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(mock.api.manga.readPages).toHaveBeenCalledTimes(1);
        expect(mock.api.manga.readPages).toHaveBeenCalledWith({ chapterRemoteId: 2, libraryChapterId: 8 });
        expect(useMangaStore.getState().reader).toMatchObject({ index: 1, status: 'loading' });
        await act(async () => {
            resolvePages({ ok: true, value: { pages: PAGES, local: false, missing: [] } });
        });
        expect(useMangaStore.getState().reader).toMatchObject({ index: 1, status: 'ready' });
    });

    it('only switches chapters via the zone button when automatic chapter switching is off in single page mode', async () => {
        const user = userEvent.setup();
        saveReaderPrefs({ ...loadReaderPrefs(), chapterSwitch: false });
        open();
        render(<MangaReader />);
        fireEvent.keyDown(window, { key: 'End' });
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        const endZone = screen.getByTestId('reader-zone-end');
        expect(within(endZone).queryByText('Advance again to go to the next chapter, or go back to stay.')).not.toBeInTheDocument();
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(mock.api.manga.readPages).not.toHaveBeenCalled();
        expect(screen.getByTestId('reader-zone-end')).toBeInTheDocument();
        await user.click(within(endZone).getByRole('button', { name: 'GO TO THE NEXT CHAPTER' }));
        expect(mock.api.manga.readPages).toHaveBeenLastCalledWith({ chapterRemoteId: 3, libraryChapterId: null });
        expect(await screen.findByText('1 / 3')).toBeInTheDocument();
        fireEvent.keyDown(window, { key: 'ArrowLeft' });
        const startZone = screen.getByTestId('reader-zone-start');
        expect(within(startZone).queryByText('Go back again to go to the previous chapter, or advance to stay.')).not.toBeInTheDocument();
        fireEvent.keyDown(window, { key: 'ArrowLeft' });
        expect(mock.api.manga.readPages).toHaveBeenCalledTimes(1);
        await user.click(within(startZone).getByRole('button', { name: 'GO TO THE PREVIOUS CHAPTER' }));
        expect(mock.api.manga.readPages).toHaveBeenLastCalledWith({ chapterRemoteId: 2, libraryChapterId: 8 });
        expect(await screen.findByText('3 / 3')).toBeInTheDocument();
    });

    it('shows the boundary messages when there is no previous or next chapter and clears the zone on Home, End or mode change', async () => {
        const user = userEvent.setup();
        open({ index: 0 });
        const { unmount } = render(<MangaReader />);
        fireEvent.keyDown(window, { key: 'ArrowLeft' });
        expect(within(screen.getByTestId('reader-zone-start')).getByText('This is the first chapter.')).toBeInTheDocument();
        fireEvent.keyDown(window, { key: 'ArrowLeft' });
        expect(mock.api.manga.readPages).not.toHaveBeenCalled();
        fireEvent.keyDown(window, { key: 'End' });
        expect(screen.queryByTestId('reader-zone-start')).not.toBeInTheDocument();
        expect(shownPage()).toBe(PAGES[2]);
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(within(screen.getByTestId('reader-zone-end')).getByText('Chapter 2')).toBeInTheDocument();
        fireEvent.keyDown(window, { key: 'Home' });
        expect(screen.queryByTestId('reader-zone-end')).not.toBeInTheDocument();
        expect(shownPage()).toBe(PAGES[0]);
        fireEvent.keyDown(window, { key: 'ArrowLeft' });
        expect(screen.getByTestId('reader-zone-start')).toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
        await user.selectOptions(screen.getByLabelText('Reading mode'), 'vertical');
        await user.selectOptions(screen.getByLabelText('Reading mode'), 'single');
        expect(screen.queryByTestId('reader-zone-start')).not.toBeInTheDocument();
        expect(shownPage()).toBe(PAGES[0]);
        unmount();
        open({ index: 2 });
        render(<MangaReader />);
        fireEvent.keyDown(window, { key: 'End' });
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(within(screen.getByTestId('reader-zone-end')).getByText('This is the last chapter.')).toBeInTheDocument();
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(mock.api.manga.readPages).not.toHaveBeenCalled();
    });

    it('respects rtl direction on single page transition zones', async () => {
        saveReaderPrefs({ ...loadReaderPrefs(), direction: 'rtl' });
        open();
        render(<MangaReader />);
        fireEvent.keyDown(window, { key: 'End' });
        fireEvent.keyDown(window, { key: 'ArrowLeft' });
        expect(screen.getByTestId('reader-zone-end').querySelector('.reader__zone-arrow')).toHaveTextContent('←');
        fireEvent.keyDown(window, { key: 'ArrowLeft' });
        expect(mock.api.manga.readPages).toHaveBeenLastCalledWith({ chapterRemoteId: 3, libraryChapterId: null });
        expect(await screen.findByText('1 / 3')).toBeInTheDocument();
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(screen.getByTestId('reader-zone-start').querySelector('.reader__zone-arrow')).toHaveTextContent('→');
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(mock.api.manga.readPages).toHaveBeenLastCalledWith({ chapterRemoteId: 2, libraryChapterId: 8 });
        expect(await screen.findByText('3 / 3')).toBeInTheDocument();
    });

    it('changes chapter with N and P, and closes with Escape', () => {
        open();
        render(<MangaReader />);
        fireEvent.keyDown(window, { key: 'n' });
        expect(mock.api.manga.readPages).toHaveBeenLastCalledWith({ chapterRemoteId: 3, libraryChapterId: null });
        fireEvent.keyDown(window, { key: 'P' });
        expect(mock.api.manga.readPages).toHaveBeenLastCalledWith({ chapterRemoteId: 2, libraryChapterId: 8 });
        fireEvent.keyDown(window, { key: 'Escape' });
        expect(useMangaStore.getState().reader.status).toBe('closed');
    });

    it('ignores the keys typed in a field', async () => {
        const user = userEvent.setup();
        open();
        render(<MangaReader />);
        await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
        const select = screen.getByLabelText('Reading mode');
        fireEvent.keyDown(select, { key: 'ArrowRight' });
        expect(shownPage()).toBe(PAGES[0]);
    });

    it('loads the next pages before they are needed', () => {
        const sources: string[] = [];
        const original = window.Image;
        class FakeImage {
            set src(value: string) {
                sources.push(value);
            }
        }
        window.Image = FakeImage as unknown as typeof Image;
        open();
        render(<MangaReader />);
        window.Image = original;
        expect(sources).toEqual([PAGES[1], PAGES[2]]);
    });

    it('tries again only the page that failed, and loads it again', async () => {
        const user = userEvent.setup();
        open();
        render(<MangaReader />);
        await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
        await user.selectOptions(screen.getByLabelText('Reading mode'), 'vertical');
        await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
        const before = screen.getAllByRole('img');
        fireEvent.error(before[1]!);
        const alerts = screen.getAllByRole('alert');
        expect(alerts).toHaveLength(1);
        expect(alerts[0]).toHaveTextContent('Page 2 could not be loaded.');
        await user.click(screen.getByRole('button', { name: 'TRY AGAIN' }));
        const after = screen.getAllByRole('img');
        expect(after).toHaveLength(3);
        expect(after[0]).toBe(before[0]);
        expect(after[2]).toBe(before[2]);
        expect(after[1]).toHaveAttribute('src', PAGES[1]);
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('says a page could not be loaded and tries it again', async () => {
        const user = userEvent.setup();
        open();
        render(<MangaReader />);
        fireEvent.error(screen.getByRole('img'));
        expect(screen.getByRole('alert')).toHaveTextContent('Page 1 could not be loaded.');
        expect(screen.queryByRole('img')).not.toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'TRY AGAIN' }));
        expect(screen.getByRole('img')).toHaveAttribute('src', PAGES[0]);
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
});

describe('MangaReader the blocks that say a page is loading', () => {
    function blocks(): HTMLElement[] {
        return screen.queryAllByRole('status').filter((item) => {
            return item.classList.contains('reader__loading-page');
        });
    }

    it('holds the place of the reading with a block while the chapter opens, instead of a line of text', () => {
        open({ status: 'loading', pages: [] });
        render(<MangaReader />);
        const block = screen.getByTestId('reader-loading');
        expect(block).toHaveAttribute('role', 'status');
        expect(block).toHaveClass('reader__stage', 'reader__chapter-loading');
        expect(block).toHaveTextContent('Loading the pages…');
        expect(block.tagName).toBe('DIV');
        expect(document.querySelector('p.empty')).toBeNull();
    });

    it('takes the block of the chapter away when it is ready, and when it fails', () => {
        open({ status: 'loading', pages: [] });
        const { rerender } = render(<MangaReader />);
        open();
        rerender(<MangaReader />);
        expect(screen.queryByTestId('reader-loading')).not.toBeInTheDocument();
        open({ status: 'error', pages: [], error: { code: 'API_ERROR', message: 'x' } });
        rerender(<MangaReader />);
        expect(screen.queryByTestId('reader-loading')).not.toBeInTheDocument();
    });

    it('says the page is loading until its picture arrives, one page at a time', () => {
        open();
        render(<MangaReader />);
        const [block] = blocks();
        expect(block).toHaveTextContent('Loading page 1…');
        expect(block).toHaveAttribute('data-page', '0');
        const picture = screen.getByRole('img');
        expect(picture).toHaveClass('reader__img', 'reader__img--pending');
        expect(picture).not.toHaveAttribute('data-page');
        fireEvent.load(picture);
        expect(blocks()).toHaveLength(0);
        expect(screen.getByRole('img')).toHaveClass('reader__img');
        expect(screen.getByRole('img')).not.toHaveClass('reader__img--pending');
        expect(screen.getByRole('img')).toHaveAttribute('data-page', '0');
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(blocks()).toHaveLength(1);
        expect(blocks()[0]).toHaveTextContent('Loading page 2…');
    });

    it('has a block in the place of every page in the scroll, and takes away only the one of the page that arrived', () => {
        window.localStorage.setItem(PREFS_KEY, JSON.stringify({ mode: 'webtoon' }));
        open();
        render(<MangaReader />);
        expect(
            blocks().map((item) => {
                return item.textContent;
            })
        ).toEqual(['Loading page 1…', 'Loading page 2…', 'Loading page 3…']);
        fireEvent.load(screen.getAllByRole('img')[1]!);
        expect(
            blocks().map((item) => {
                return item.textContent;
            })
        ).toEqual(['Loading page 1…', 'Loading page 3…']);
        expect(screen.getAllByRole('img')[1]).toHaveAttribute('data-page', '1');
        expect(screen.getAllByRole('img')[0]).not.toHaveAttribute('data-page');
    });

    it('holds the picture on its way inside the slot of its own page, so a lazy picture starts when its page comes near', () => {
        window.localStorage.setItem(PREFS_KEY, JSON.stringify({ mode: 'webtoon' }));
        open();
        render(<MangaReader />);
        const images = screen.getAllByRole('img');
        PAGES.forEach((_address, index) => {
            const slot = screen.getByTestId(`reader-slot-${String(index)}`);
            expect(slot).toHaveClass('reader__slot', 'reader__slot--pending');
            expect(slot.parentElement).toBe(screen.getByTestId('reader-scroll'));
            expect(slot.children).toHaveLength(2);
            expect(slot.children[0]).toHaveClass('reader__loading-page');
            expect(slot.children[1]).toBe(images[index]);
        });
    });

    it('lets the slot of the page that arrived go, with the same picture in it (it is not loaded again)', () => {
        window.localStorage.setItem(PREFS_KEY, JSON.stringify({ mode: 'webtoon' }));
        open();
        render(<MangaReader />);
        const picture = screen.getAllByRole('img')[1]!;
        fireEvent.load(picture);
        const slot = screen.getByTestId('reader-slot-1');
        expect(slot).toHaveClass('reader__slot');
        expect(slot).not.toHaveClass('reader__slot--pending');
        expect(slot.children).toHaveLength(1);
        expect(slot.children[0]).toBe(picture);
        expect(screen.getByTestId('reader-slot-0')).toHaveClass('reader__slot--pending');
        expect(screen.getByTestId('reader-slot-2')).toHaveClass('reader__slot--pending');
    });

    it('shows the failure of a page in the place of its block, and the block again when it is tried again', async () => {
        const user = userEvent.setup();
        open();
        render(<MangaReader />);
        fireEvent.error(screen.getByRole('img'));
        expect(blocks()).toHaveLength(0);
        expect(screen.getByRole('alert')).toHaveTextContent('Page 1 could not be loaded.');
        await user.click(screen.getByRole('button', { name: 'TRY AGAIN' }));
        expect(blocks()).toHaveLength(1);
        expect(blocks()[0]).toHaveTextContent('Loading page 1…');
    });

    it('starts the pages of another chapter with their blocks', () => {
        open();
        render(<MangaReader />);
        fireEvent.load(screen.getByRole('img'));
        expect(blocks()).toHaveLength(0);
        act(() => {
            useMangaStore.setState({ reader: { ...useMangaStore.getState().reader, index: 2, pages: ['http://127.0.0.1:4321/q/0'] } });
        });
        expect(blocks()).toHaveLength(1);
        expect(blocks()[0]).toHaveTextContent('Loading page 1…');
    });
});

describe('MangaReader a downloaded chapter that lacks pages', () => {
    const LOCAL = ['pullwave-manga://page/8/0', 'pullwave-manga://page/8/1', 'pullwave-manga://page/8/2'];

    it('says the page was not downloaded, and offers to download it instead of loading it again', () => {
        open({ pages: LOCAL, local: true, missing: [0] });
        render(<MangaReader />);
        fireEvent.error(screen.getByRole('img'));
        expect(screen.getByRole('alert')).toHaveTextContent('Page 1 was not downloaded.');
        expect(screen.queryByRole('img')).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'DOWNLOAD PAGE' })).toBeEnabled();
        expect(screen.queryByRole('button', { name: 'TRY AGAIN' })).not.toBeInTheDocument();
    });

    it('downloads the page of the chapter of the library, and shows it once it is there', async () => {
        const user = userEvent.setup();
        mock.api.manga.repairChapter.mockResolvedValue({ ok: true, value: { missing: [] } });
        open({ pages: LOCAL, local: true, missing: [0] });
        render(<MangaReader />);
        fireEvent.error(screen.getByRole('img'));
        await user.click(screen.getByRole('button', { name: 'DOWNLOAD PAGE' }));
        expect(mock.api.manga.repairChapter).toHaveBeenCalledTimes(1);
        expect(mock.api.manga.repairChapter).toHaveBeenCalledWith(8, 0);
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        expect(screen.getByRole('img')).toHaveAttribute('src', LOCAL[0]);
        expect(useMangaStore.getState().reader.missing).toEqual([]);
    });

    it('tells that the page could not be downloaded, and lets the user try again', async () => {
        const user = userEvent.setup();
        mock.api.manga.repairChapter.mockResolvedValueOnce({ ok: false, error: { code: 'REQUEST_FAILED', message: 'The server answered 500 for a page' } });
        mock.api.manga.repairChapter.mockResolvedValueOnce({ ok: true, value: { missing: [] } });
        open({ pages: LOCAL, local: true, missing: [0] });
        render(<MangaReader />);
        fireEvent.error(screen.getByRole('img'));
        await user.click(screen.getByRole('button', { name: 'DOWNLOAD PAGE' }));
        const alerts = screen.getAllByRole('alert');
        expect(alerts.map((alert) => {
            return alert.textContent;
        })).toEqual(['Page 1 was not downloaded.', 'The page could not be downloaded. Try again.']);
        expect(screen.queryByRole('img')).not.toBeInTheDocument();
        expect(useMangaStore.getState().reader.missing).toEqual([0]);
        expect(screen.getByRole('button', { name: 'DOWNLOAD PAGE' })).toBeEnabled();
        await user.click(screen.getByRole('button', { name: 'DOWNLOAD PAGE' }));
        expect(mock.api.manga.repairChapter).toHaveBeenCalledTimes(2);
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        expect(screen.getByRole('img')).toHaveAttribute('src', LOCAL[0]);
    });

    it('keeps the button off while the page is being downloaded', async () => {
        const user = userEvent.setup();
        let answer: (result: { ok: true; value: { missing: number[] } }) => void = () => {
            return undefined;
        };
        mock.api.manga.repairChapter.mockReturnValue(
            new Promise((resolve) => {
                answer = resolve;
            })
        );
        open({ pages: LOCAL, local: true, missing: [0] });
        render(<MangaReader />);
        fireEvent.error(screen.getByRole('img'));
        await user.click(screen.getByRole('button', { name: 'DOWNLOAD PAGE' }));
        expect(screen.getByRole('button', { name: 'DOWNLOAD PAGE' })).toBeDisabled();
        await act(async () => {
            answer({ ok: true, value: { missing: [] } });
        });
        expect(screen.getByRole('img')).toHaveAttribute('src', LOCAL[0]);
        expect(mock.api.manga.repairChapter).toHaveBeenCalledTimes(1);
    });

    it('downloads only the page that is lacking in the scroll, and leaves the other pages as they are', async () => {
        const user = userEvent.setup();
        mock.api.manga.repairChapter.mockResolvedValue({ ok: true, value: { missing: [] } });
        open({ pages: LOCAL, local: true, missing: [2] });
        render(<MangaReader />);
        await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
        await user.selectOptions(screen.getByLabelText('Reading mode'), 'vertical');
        await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
        const before = screen.getAllByRole('img');
        fireEvent.error(before[2]!);
        expect(screen.getByRole('alert')).toHaveTextContent('Page 3 was not downloaded.');
        await user.click(screen.getByRole('button', { name: 'DOWNLOAD PAGE' }));
        expect(mock.api.manga.repairChapter).toHaveBeenCalledWith(8, 2);
        const after = screen.getAllByRole('img');
        expect(after).toHaveLength(3);
        expect(after[0]).toBe(before[0]);
        expect(after[1]).toBe(before[1]);
        expect(after[2]).toHaveAttribute('src', LOCAL[2]);
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('loads again a page that is there but did not load, even when the chapter lacks another page', async () => {
        const user = userEvent.setup();
        open({ pages: LOCAL, local: true, missing: [2] });
        render(<MangaReader />);
        fireEvent.error(screen.getByRole('img'));
        expect(screen.getByRole('alert')).toHaveTextContent('Page 1 could not be loaded.');
        expect(screen.queryByRole('button', { name: 'DOWNLOAD PAGE' })).not.toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'TRY AGAIN' }));
        expect(mock.api.manga.repairChapter).not.toHaveBeenCalled();
        expect(screen.getByRole('img')).toHaveAttribute('src', LOCAL[0]);
    });

    it('forgets that a page could not be downloaded when the chapter changes', async () => {
        const user = userEvent.setup();
        mock.api.manga.repairChapter.mockResolvedValue({ ok: false, error: { code: 'IMAGE', message: 'A page came back empty' } });
        open({ pages: LOCAL, local: true, missing: [0] });
        render(<MangaReader />);
        fireEvent.error(screen.getByRole('img'));
        await user.click(screen.getByRole('button', { name: 'DOWNLOAD PAGE' }));
        expect(screen.getByText('The page could not be downloaded. Try again.')).toBeInTheDocument();
        mock.api.manga.readPages.mockResolvedValue({ ok: true, value: { pages: PAGES, local: false, missing: [] } });
        await act(async () => {
            await useMangaStore.getState().goToChapter(1);
        });
        fireEvent.error(screen.getByRole('img'));
        expect(screen.getByRole('alert')).toHaveTextContent('Page 1 could not be loaded.');
        expect(screen.queryByText('The page could not be downloaded. Try again.')).not.toBeInTheDocument();
    });
});

const SIX_PAGES = [0, 1, 2, 3, 4, 5].map((index) => {
    return `http://127.0.0.1:4321/p/${String(index)}`;
});
const FIVE_PAGES = SIX_PAGES.slice(0, 5);

function twoPagesOn(patch: Partial<ReturnType<typeof loadReaderPrefs>> = {}): void {
    saveReaderPrefs({ ...loadReaderPrefs(), twoPages: true, ...patch });
}

function shownPages(): Array<string | null> {
    return screen.getAllByRole('img').map((image) => {
        return image.getAttribute('src');
    });
}

function loadWith(image: HTMLElement, width: number, height: number): void {
    Object.defineProperty(image, 'naturalWidth', { value: width, configurable: true });
    Object.defineProperty(image, 'naturalHeight', { value: height, configurable: true });
    fireEvent.load(image);
}

function stageOf200(): HTMLElement {
    const stage = screen.getByTestId('reader-stage');
    stage.getBoundingClientRect = () => {
        return { left: 0, width: 200, top: 0, right: 200, bottom: 100, height: 100, x: 0, y: 0, toJSON: () => {return undefined} };
    };
    return stage;
}

describe('MangaReader two pages side by side', () => {
    it('is off by default: one page at a time, with no row of pages', () => {
        open({ pages: SIX_PAGES });
        render(<MangaReader />);
        expect(screen.queryByTestId('reader-spread')).not.toBeInTheDocument();
        expect(shownPages()).toEqual([SIX_PAGES[0]]);
        expect(screen.getByText('1 / 6')).toBeInTheDocument();
    });

    it('is a switch of the settings, off at first, with its hint, kept as it is chosen', async () => {
        const user = userEvent.setup();
        open({ pages: SIX_PAGES });
        const { unmount } = render(<MangaReader />);
        await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
        const toggle = screen.getByRole('switch', { name: 'Two pages side by side' });
        expect(toggle).not.toBeChecked();
        expect(screen.getByText('In the single page mode, shows two pages at a time (1 and 2, 3 and 4, and so on). The direction decides which one is on the left.')).toBeInTheDocument();
        await user.click(toggle);
        expect(toggle).toBeChecked();
        expect(JSON.parse(window.localStorage.getItem(PREFS_KEY) ?? '{}')).toEqual({ mode: 'single', direction: 'ltr', scale: 'width', autoScrollSpeed: 80, pageGap: 8, chapterSwitch: true, twoPages: true });
        expect(shownPages()).toEqual([SIX_PAGES[0], SIX_PAGES[1]]);
        unmount();
        render(<MangaReader />);
        expect(shownPages()).toEqual([SIX_PAGES[0], SIX_PAGES[1]]);
        await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
        await user.click(screen.getByRole('switch', { name: 'Two pages side by side' }));
        expect(screen.getAllByRole('img')).toHaveLength(1);
        expect(screen.queryByTestId('reader-spread')).not.toBeInTheDocument();
    });

    it('shows the first two pages in a row, the cover with its pair, and says both in the bar and in the progress', () => {
        twoPagesOn();
        open({ pages: SIX_PAGES });
        render(<MangaReader />);
        const row = screen.getByTestId('reader-spread');
        expect(row).toHaveClass('reader__spread', 'reader__spread--pair');
        expect(row).toHaveAttribute('data-direction', 'ltr');
        expect(within(row).getAllByRole('img').map((image) => { return image.getAttribute('src'); })).toEqual([SIX_PAGES[0], SIX_PAGES[1]]);
        expect(within(row).getByRole('img', { name: 'Page 1' })).toBeInTheDocument();
        expect(within(row).getByRole('img', { name: 'Page 2' })).toBeInTheDocument();
        expect(screen.getByText('1–2 / 6')).toBeInTheDocument();
        expect(screen.getByRole('progressbar', { name: 'Reading progress' })).toHaveAttribute('aria-valuenow', '33');
        expect(screen.getByTestId('reader-stage')).toContainElement(row);
    });

    it('puts the direction of the reading in the row, so the first page is on the right when it goes from the right', () => {
        twoPagesOn({ direction: 'rtl' });
        open({ pages: SIX_PAGES });
        render(<MangaReader />);
        expect(screen.getByTestId('reader-spread')).toHaveAttribute('data-direction', 'rtl');
        expect(screen.getByTestId('reader-stage')).toHaveAttribute('data-direction', 'rtl');
        expect(shownPages()).toEqual([SIX_PAGES[0], SIX_PAGES[1]]);
    });

    it('turns two pages at a time with the keys', () => {
        twoPagesOn();
        open({ pages: SIX_PAGES });
        render(<MangaReader />);
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(shownPages()).toEqual([SIX_PAGES[2], SIX_PAGES[3]]);
        expect(screen.getByText('3–4 / 6')).toBeInTheDocument();
        fireEvent.keyDown(window, { key: 'ArrowDown' });
        expect(shownPages()).toEqual([SIX_PAGES[4], SIX_PAGES[5]]);
        expect(screen.getByText('5–6 / 6')).toBeInTheDocument();
        fireEvent.keyDown(window, { key: 'ArrowLeft' });
        expect(shownPages()).toEqual([SIX_PAGES[2], SIX_PAGES[3]]);
        fireEvent.keyDown(window, { key: 'PageUp' });
        expect(shownPages()).toEqual([SIX_PAGES[0], SIX_PAGES[1]]);
        fireEvent.keyDown(window, { key: ' ' });
        expect(shownPages()).toEqual([SIX_PAGES[2], SIX_PAGES[3]]);
        fireEvent.keyDown(window, { key: ' ', shiftKey: true });
        expect(shownPages()).toEqual([SIX_PAGES[0], SIX_PAGES[1]]);
    });

    it('shows the start zone before the first pair and goes to the previous chapter on the next retreat', async () => {
        mock.api.manga.readPages.mockResolvedValue({ ok: true, value: { pages: SIX_PAGES, local: false, missing: [] } });
        twoPagesOn();
        open({ pages: SIX_PAGES });
        render(<MangaReader />);
        fireEvent.keyDown(window, { key: 'ArrowLeft' });
        expect(mock.api.manga.readPages).not.toHaveBeenCalled();
        expect(screen.getByTestId('reader-zone-start')).toBeInTheDocument();
        fireEvent.keyDown(window, { key: 'ArrowLeft' });
        expect(mock.api.manga.readPages).toHaveBeenLastCalledWith({ chapterRemoteId: 1, libraryChapterId: null });
        expect(await screen.findByText('5–6 / 6')).toBeInTheDocument();
        expect(useMangaStore.getState().reader).toMatchObject({ index: 0, entry: 'end', status: 'ready' });
    });

    it('shows the end zone past the last pair and goes to the next chapter on the next advance', async () => {
        mock.api.manga.readPages.mockResolvedValue({ ok: true, value: { pages: SIX_PAGES, local: false, missing: [] } });
        twoPagesOn();
        open({ pages: SIX_PAGES });
        render(<MangaReader />);
        fireEvent.keyDown(window, { key: 'End' });
        expect(shownPages()).toEqual([SIX_PAGES[4], SIX_PAGES[5]]);
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(mock.api.manga.readPages).not.toHaveBeenCalled();
        expect(screen.getByTestId('reader-zone-end')).toBeInTheDocument();
        const stage = stageOf200();
        fireEvent.click(stage, { clientX: 60 });
        expect(screen.queryByTestId('reader-zone-end')).not.toBeInTheDocument();
        expect(shownPages()).toEqual([SIX_PAGES[4], SIX_PAGES[5]]);
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(mock.api.manga.readPages).toHaveBeenLastCalledWith({ chapterRemoteId: 3, libraryChapterId: null });
        expect(await screen.findByText('1–2 / 6')).toBeInTheDocument();
        expect(useMangaStore.getState().reader).toMatchObject({ index: 2, entry: 'start', status: 'ready' });
    });

    it('keeps the resumed page without playing a sound when leaving the start zone in two page mode', () => {
        saveProgress('One Piece|2', 1);
        twoPagesOn();
        open({ pages: SIX_PAGES });
        render(<MangaReader />);
        expect(loadProgress('One Piece|2')).toBe(1);
        playUiSoundMock.mockClear();
        fireEvent.keyDown(window, { key: 'ArrowLeft' });
        expect(screen.getByTestId('reader-zone-start')).toBeInTheDocument();
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(screen.queryByTestId('reader-zone-start')).not.toBeInTheDocument();
        expect(loadProgress('One Piece|2')).toBe(1);
        expect(playUiSoundMock).not.toHaveBeenCalled();
    });

    it('clears the transition zone when toggling two pages side by side', async () => {
        const user = userEvent.setup();
        twoPagesOn();
        open({ pages: SIX_PAGES });
        render(<MangaReader />);
        fireEvent.keyDown(window, { key: 'End' });
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(screen.getByTestId('reader-zone-end')).toBeInTheDocument();
        expect(loadProgress('One Piece|2')).toBe(0);
        await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
        await user.click(screen.getByRole('switch', { name: 'Two pages side by side' }));
        expect(screen.queryByTestId('reader-zone-end')).not.toBeInTheDocument();
        expect(screen.getByText('6 / 6')).toBeInTheDocument();
    });

    it('goes to the first view with Home and to the last one with End', () => {
        twoPagesOn();
        open({ pages: SIX_PAGES });
        render(<MangaReader />);
        fireEvent.keyDown(window, { key: 'End' });
        expect(shownPages()).toEqual([SIX_PAGES[4], SIX_PAGES[5]]);
        fireEvent.keyDown(window, { key: 'Home' });
        expect(shownPages()).toEqual([SIX_PAGES[0], SIX_PAGES[1]]);
    });

    it('turns by the click in the corners of the stage, by the direction, and not on the pages in between', () => {
        twoPagesOn();
        open({ pages: SIX_PAGES });
        render(<MangaReader />);
        const stage = stageOf200();
        fireEvent.click(stage, { clientX: 190 });
        expect(shownPages()).toEqual([SIX_PAGES[2], SIX_PAGES[3]]);
        fireEvent.click(stage, { clientX: 10 });
        expect(shownPages()).toEqual([SIX_PAGES[0], SIX_PAGES[1]]);
        [60, 100, 140].forEach((clientX) => {
            fireEvent.click(stage, { clientX });
            expect(shownPages()).toEqual([SIX_PAGES[0], SIX_PAGES[1]]);
        });
    });

    it('turns the other way in the corners when the reading goes from the right', () => {
        twoPagesOn({ direction: 'rtl' });
        open({ pages: SIX_PAGES });
        render(<MangaReader />);
        const stage = stageOf200();
        fireEvent.click(stage, { clientX: 10 });
        expect(shownPages()).toEqual([SIX_PAGES[2], SIX_PAGES[3]]);
        fireEvent.click(stage, { clientX: 190 });
        expect(shownPages()).toEqual([SIX_PAGES[0], SIX_PAGES[1]]);
    });

    it('leaves the last page alone when the chapter has an odd number of pages', () => {
        twoPagesOn();
        open({ pages: FIVE_PAGES });
        render(<MangaReader />);
        fireEvent.keyDown(window, { key: 'End' });
        expect(screen.getByTestId('reader-spread')).toHaveClass('reader__spread--single');
        expect(screen.getByTestId('reader-spread')).not.toHaveClass('reader__spread--pair');
        expect(shownPages()).toEqual([FIVE_PAGES[4]]);
        expect(screen.getByText('5 / 5')).toBeInTheDocument();
    });

    it('puts two pages side by side whatever their shape: a page cut by its source, wider than it is tall, goes beside its pair', () => {
        twoPagesOn();
        open({ pages: SIX_PAGES });
        render(<MangaReader />);
        const [first, second] = screen.getAllByRole('img');
        loadWith(first as HTMLElement, 1200, 300);
        loadWith(second as HTMLElement, 1200, 250);
        expect(shownPages()).toEqual([SIX_PAGES[0], SIX_PAGES[1]]);
        expect(screen.getByTestId('reader-spread')).toHaveClass('reader__spread--pair');
        expect(screen.getByText('1–2 / 6')).toBeInTheDocument();
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        const [third, fourth] = screen.getAllByRole('img');
        loadWith(third as HTMLElement, 2000, 100);
        loadWith(fourth as HTMLElement, 100, 2000);
        expect(shownPages()).toEqual([SIX_PAGES[2], SIX_PAGES[3]]);
        expect(screen.getByText('3–4 / 6')).toBeInTheDocument();
    });

    it('keeps two pages together when the first is wide and the second tall, and when both are square', () => {
        twoPagesOn();
        open({ pages: SIX_PAGES });
        render(<MangaReader />);
        const [first, second] = screen.getAllByRole('img');
        loadWith(first as HTMLElement, 300, 150);
        loadWith(second as HTMLElement, 150, 150);
        expect(shownPages()).toEqual([SIX_PAGES[0], SIX_PAGES[1]]);
    });

    it('starts on the pair that holds the page the chapter was left on', () => {
        saveProgress('One Piece|2', 3);
        twoPagesOn();
        open({ pages: SIX_PAGES });
        render(<MangaReader />);
        expect(shownPages()).toEqual([SIX_PAGES[2], SIX_PAGES[3]]);
        expect(screen.getByText('3–4 / 6')).toBeInTheDocument();
    });

    it('remembers the first page of the pair, and the end only when the last page is on screen', () => {
        twoPagesOn();
        open({ pages: SIX_PAGES });
        render(<MangaReader />);
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(loadProgress('One Piece|2')).toBe(2);
        expect(loadLastPosition('One Piece')).toEqual({ chapterRemoteId: 2, page: 2 });
        expect(useMangaStore.getState().readKeys).toEqual([]);
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(loadProgress('One Piece|2')).toBe(0);
        expect(useMangaStore.getState().readKeys).toEqual([progressKey('One Piece', 2)]);
    });

    it('counts a chapter of an odd number of pages as read when its last page, alone, is on screen', () => {
        twoPagesOn();
        open({ pages: FIVE_PAGES });
        render(<MangaReader />);
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(screen.getByText('5 / 5')).toBeInTheDocument();
        expect(useMangaStore.getState().readKeys).toEqual([progressKey('One Piece', 2)]);
    });

    it('does nothing in the scroll modes: every page is in the column, with no row of pages', () => {
        twoPagesOn({ mode: 'vertical' });
        open({ pages: SIX_PAGES });
        render(<MangaReader />);
        expect(screen.queryByTestId('reader-spread')).not.toBeInTheDocument();
        expect(screen.getByTestId('reader-scroll')).toBeInTheDocument();
        expect(screen.getAllByRole('img')).toHaveLength(6);
    });

    it('says the page that is loading in the place of each one of the pair', () => {
        twoPagesOn();
        open({ pages: SIX_PAGES });
        render(<MangaReader />);
        expect(screen.getByText('Loading page 1…')).toBeInTheDocument();
        expect(screen.getByText('Loading page 2…')).toBeInTheDocument();
        fireEvent.load(screen.getAllByRole('img')[0] as HTMLElement);
        expect(screen.queryByText('Loading page 1…')).not.toBeInTheDocument();
        expect(screen.getByText('Loading page 2…')).toBeInTheDocument();
    });
});

describe('MangaReader progress', () => {
    it('starts on the page the chapter was left on and keeps the page as it moves', () => {
        saveProgress('One Piece|2', 1);
        open();
        render(<MangaReader />);
        expect(shownPage()).toBe(PAGES[1]);
        fireEvent.keyDown(window, { key: 'ArrowLeft' });
        expect(loadProgress('One Piece|2')).toBe(0);
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(loadProgress('One Piece|2')).toBe(1);
    });

    it('starts over when the chapter was finished, and remembers the end as read', () => {
        saveProgress('One Piece|2', 7);
        open();
        render(<MangaReader />);
        expect(shownPage()).toBe(PAGES[0]);
        fireEvent.keyDown(window, { key: 'End' });
        expect(loadProgress('One Piece|2')).toBe(0);
    });
});

describe('MangaReader scroll', () => {
    it('shows every page in a column, in the vertical and the webtoon modes', async () => {
        const user = userEvent.setup();
        open();
        render(<MangaReader />);
        await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
        await user.selectOptions(screen.getByLabelText('Reading mode'), 'vertical');
        const scroll = screen.getByTestId('reader-scroll');
        expect(scroll).toHaveClass('reader__scroll--vertical');
        expect(
            screen.getAllByRole('img').map((image) => {
                return image.getAttribute('src');
            })
        ).toEqual(PAGES);
        expect(screen.getAllByRole('img')[0]).toHaveAttribute('loading', 'lazy');
        expect(screen.getByLabelText('Reading direction')).toBeDisabled();
        await user.selectOptions(screen.getByLabelText('Reading mode'), 'webtoon');
        expect(screen.getByTestId('reader-scroll')).toHaveClass('reader__scroll--webtoon', 'reader__stage--width');
        expect(screen.getByLabelText('Page size')).toBeDisabled();
    });

    it('keeps the arrows for the scroll itself', async () => {
        const user = userEvent.setup();
        open();
        render(<MangaReader />);
        await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
        await user.selectOptions(screen.getByLabelText('Reading mode'), 'vertical');
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(screen.getByText('1 / 3')).toBeInTheDocument();
    });

    it('follows the page that is in view', async () => {
        const user = userEvent.setup();
        let callback: IntersectionObserverCallback = () => {return undefined};
        const observed: Element[] = [];
        const disconnect = vi.fn();
        class FakeObserver {
            constructor(handler: IntersectionObserverCallback) {
                callback = handler;
            }
            observe(element: Element) {
                observed.push(element);
            }
            disconnect = disconnect;
        }
        vi.stubGlobal('IntersectionObserver', FakeObserver);
        open();
        const { unmount } = render(<MangaReader />);
        await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
        await user.selectOptions(screen.getByLabelText('Reading mode'), 'vertical');
        expect(observed).toHaveLength(3);
        const entry = (index: number, ratio: number, isIntersecting: boolean) => {
            return { target: observed[index], intersectionRatio: ratio, isIntersecting } as unknown as IntersectionObserverEntry;
        };
        callback([entry(0, 0.2, true), entry(1, 0.8, true), entry(2, 0, false)], {} as IntersectionObserver);
        expect(await screen.findByText('2 / 3')).toBeInTheDocument();
        callback([entry(0, 0, false), entry(1, 0, false), entry(2, 0, false)], {} as IntersectionObserver);
        expect(screen.getByText('2 / 3')).toBeInTheDocument();
        unmount();
        expect(disconnect).toHaveBeenCalled();
        vi.unstubAllGlobals();
    });
});

describe('MangaReader settings', () => {
    it('opens and closes the panel with the button and with Escape, and offers the choices', async () => {
        const user = userEvent.setup();
        open();
        render(<MangaReader />);
        const gear = screen.getByRole('button', { name: 'READER SETTINGS' });
        expect(gear).toHaveAttribute('aria-expanded', 'false');
        await user.click(gear);
        expect(gear).toHaveAttribute('aria-expanded', 'true');
        const options = (label: string): Array<string | null> => {
            return Array.from(screen.getByLabelText(label).querySelectorAll('option')).map((option) => {
                return option.textContent;
            });
        };
        expect(options('Reading mode')).toEqual(['Single page', 'Vertical scroll', 'Webtoon']);
        expect(options('Reading direction')).toEqual(['Left to right', 'Right to left']);
        expect(options('Page size')).toEqual(['Fit to width', 'Fit to height', 'Fit to screen', 'Original size']);
        expect(screen.queryByLabelText('Background')).not.toBeInTheDocument();
        fireEvent.keyDown(window, { key: 'Escape' });
        expect(screen.queryByLabelText('Reading mode')).not.toBeInTheDocument();
        expect(useMangaStore.getState().reader.status).toBe('ready');
        await user.click(gear);
        await user.click(gear);
        expect(screen.queryByLabelText('Reading mode')).not.toBeInTheDocument();
    });

    it('changes the size and keeps what was chosen, without a background setting', async () => {
        const user = userEvent.setup();
        open();
        const { unmount } = render(<MangaReader />);
        await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
        expect(screen.getByTestId('reader-stage')).toHaveClass('reader__stage--width');
        await user.selectOptions(screen.getByLabelText('Page size'), 'original');
        expect(screen.getByTestId('reader-stage')).toHaveClass('reader__stage--original');
        expect(screen.getByRole('region', { name: 'Reader' }).className).toBe('manga__reader reader');
        expect(JSON.parse(window.localStorage.getItem(PREFS_KEY) ?? '{}')).toEqual({ mode: 'single', direction: 'ltr', scale: 'original', autoScrollSpeed: 80, pageGap: 8, chapterSwitch: true, twoPages: false });
        unmount();
        render(<MangaReader />);
        expect(screen.getByTestId('reader-stage')).toHaveClass('reader__stage--original');
        expect(screen.getByRole('region', { name: 'Reader' }).className).toBe('manga__reader reader');
    });

    it.each(['single', 'vertical', 'webtoon'] as const)('renders no reader background modifier class in %s mode even when legacy background is stored', (mode) => {
        window.localStorage.setItem(PREFS_KEY, JSON.stringify({ mode, background: 'white' }));
        window.localStorage.setItem('pullwave.manga.readerByManga', JSON.stringify({ 'One Piece': { mode, background: 'gray' } }));
        open({ mangaTitle: 'One Piece' });
        render(<MangaReader />);
        expect(screen.getByRole('region', { name: 'Reader' }).className).toBe('manga__reader reader');
    });
});

describe('MangaReader the progress of the chapter', () => {
    it('shows how much of the chapter was read, in the bar of the neon of the app', async () => {
        open();
        render(<MangaReader />);
        const bar = screen.getByRole('progressbar', { name: 'Reading progress' });
        expect(bar).toHaveClass('progress', 'reader__progress');
        expect(bar).toHaveAttribute('aria-valuenow', '33');
        expect(bar.querySelector('.progress__bar')).toHaveStyle({ width: `${String((1 / 3) * 100)}%` });
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(await screen.findByText('2 / 3')).toBeInTheDocument();
        expect(screen.getByRole('progressbar', { name: 'Reading progress' })).toHaveAttribute('aria-valuenow', '67');
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(await screen.findByText('3 / 3')).toBeInTheDocument();
        expect(screen.getByRole('progressbar', { name: 'Reading progress' })).toHaveAttribute('aria-valuenow', '100');
        expect(screen.getByRole('progressbar', { name: 'Reading progress' }).querySelector('.progress__bar')).toHaveStyle({ width: '100%' });
    });

    describe('in the scroll', () => {
        let main: HTMLElement;
        let contentTop: number;

        beforeEach(() => {
            main = document.createElement('div');
            main.className = 'app__main';
            document.body.appendChild(main);
            contentTop = 0;
            vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
                const rect = (top: number, height: number): DOMRect => {
                    return { top, height, bottom: top + height, left: 0, right: 0, width: 0, x: 0, y: top, toJSON: () => { return {}; } } as DOMRect;
                };
                if (this === main) {
                    return rect(0, 500);
                }
                if (this.getAttribute('data-testid') === 'reader-scroll') {
                    return rect(contentTop, 3000);
                }
                return rect(0, 0);
            });
        });

        afterEach(() => {
            vi.restoreAllMocks();
            main.remove();
        });

        async function openScrollMode(mode: 'vertical' | 'webtoon'): Promise<void> {
            const user = userEvent.setup();
            open();
            render(<MangaReader />, { container: main.appendChild(document.createElement('div')) });
            await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
            await user.selectOptions(screen.getByLabelText('Reading mode'), mode);
        }

        function bar(): HTMLElement {
            return screen.getByRole('progressbar', { name: 'Reading progress' });
        }

        it.each(['vertical', 'webtoon'] as const)('follows the scroll in the %s mode, not the number of pages', async (mode) => {
            await openScrollMode(mode);
            expect(bar()).toHaveAttribute('aria-valuenow', '0');
            expect(bar().querySelector('.progress__bar')).toHaveStyle({ width: '0%' });
            contentTop = -1250;
            act(() => {
                main.dispatchEvent(new Event('scroll'));
            });
            expect(bar()).toHaveAttribute('aria-valuenow', '50');
            expect(bar().querySelector('.progress__bar')).toHaveStyle({ width: '50%' });
            expect(screen.getByText('1 / 3')).toBeInTheDocument();
            contentTop = -2500;
            act(() => {
                main.dispatchEvent(new Event('scroll'));
            });
            expect(bar()).toHaveAttribute('aria-valuenow', '100');
            expect(bar().querySelector('.progress__bar')).toHaveStyle({ width: '100%' });
        });

        it('goes back to following the page in the single page mode', async () => {
            await openScrollMode('vertical');
            contentTop = -1250;
            act(() => {
                main.dispatchEvent(new Event('scroll'));
            });
            expect(bar()).toHaveAttribute('aria-valuenow', '50');
            await userEvent.setup().selectOptions(screen.getByLabelText('Reading mode'), 'single');
            expect(bar()).toHaveAttribute('aria-valuenow', '33');
        });
    });

    describe('in the scroll with lazy manhwa pages', () => {
        let main: HTMLElement;
        let scrollTop: number;
        let heights: number[];
        let pageGap: number;
        let resizeNotifiers: Array<() => void>;

        beforeEach(() => {
            main = document.createElement('div');
            main.className = 'app__main';
            document.body.appendChild(main);
            scrollTop = 0;
            heights = [5000, 630, 630, 630];
            pageGap = 0;
            resizeNotifiers = [];
            class FakeResizeObserver {
                constructor(handler: () => void) {
                    resizeNotifiers.push(handler);
                }
                observe = vi.fn();
                disconnect = vi.fn();
            }
            vi.stubGlobal('ResizeObserver', FakeResizeObserver);
            vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
                const rect = (top: number, height: number): DOMRect => {
                    return { top, height, bottom: top + height, left: 0, right: 0, width: 0, x: 0, y: top, toJSON: () => { return {}; } } as DOMRect;
                };
                if (this === main) {
                    return rect(0, 900);
                }
                const pageAttr = this.getAttribute('data-page');
                if (pageAttr !== null) {
                    const index = Number(pageAttr);
                    let top = -scrollTop;
                    for (let prior = 0; prior < index; prior += 1) {
                        top += (heights[prior] ?? 0) + pageGap;
                    }
                    return rect(top, heights[index] ?? 0);
                }
                if (this.getAttribute('data-testid') === 'reader-scroll') {
                    const totalHeight =
                        heights.reduce((sum, height) => {
                            return sum + height;
                        }, 0) +
                        pageGap * Math.max(0, heights.length - 1);
                    return rect(-scrollTop, totalHeight);
                }
                return rect(0, 0);
            });
        });

        afterEach(() => {
            vi.unstubAllGlobals();
            vi.restoreAllMocks();
            main.remove();
        });

        it.each(['webtoon', 'vertical'] as const)('keeps the progress bar steady in %s mode when tall pages below finish loading', async (mode) => {
            const user = userEvent.setup();
            pageGap = mode === 'vertical' ? 8 : 0;
            open({ pages: ['http://127.0.0.1:4321/p/0', 'http://127.0.0.1:4321/p/1', 'http://127.0.0.1:4321/p/2', 'http://127.0.0.1:4321/p/3'] });
            render(<MangaReader />, { container: main.appendChild(document.createElement('div')) });
            await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
            await user.selectOptions(screen.getByLabelText('Reading mode'), mode);

            const images = screen.getAllByRole('img');
            fireEvent.load(images[0] as HTMLImageElement);

            scrollTop = 4100;
            act(() => {
                main.dispatchEvent(new Event('scroll'));
            });
            const bar = screen.getByRole('progressbar', { name: 'Reading progress' });
            const expectedFraction = 0.82 / 3.82;
            const expectedBefore = Math.round(expectedFraction * 100);
            const expectedWidth = `${String(expectedFraction * 100)}%`;
            expect(bar).toHaveAttribute('aria-valuenow', String(expectedBefore));
            expect(bar.querySelector('.progress__bar')).toHaveStyle({ width: expectedWidth });

            heights[1] = 5000;
            fireEvent.load(images[1] as HTMLImageElement);
            act(() => {
                resizeNotifiers.forEach((notify) => {
                    notify();
                });
            });
            expect(bar).toHaveAttribute('aria-valuenow', String(expectedBefore));
            expect(bar.querySelector('.progress__bar')).toHaveStyle({ width: expectedWidth });

            heights[2] = 5000;
            heights[3] = 5000;
            fireEvent.load(images[2] as HTMLImageElement);
            fireEvent.load(images[3] as HTMLImageElement);
            act(() => {
                resizeNotifiers.forEach((notify) => {
                    notify();
                });
            });
            expect(bar).toHaveAttribute('aria-valuenow', String(expectedBefore));
            expect(bar.querySelector('.progress__bar')).toHaveStyle({ width: expectedWidth });

            scrollTop = 19100 + pageGap * 3;
            act(() => {
                main.dispatchEvent(new Event('scroll'));
            });
            expect(bar).toHaveAttribute('aria-valuenow', '100');
            expect(bar.querySelector('.progress__bar')).toHaveStyle({ width: '100%' });
        });
    });

    it('is not there while the pages load or when there are none', () => {
        open({ status: 'loading', pages: [] });
        const { rerender } = render(<MangaReader />);
        expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
        open({ pages: [] });
        rerender(<MangaReader />);
        expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    });
});

describe('MangaReader the chapter list', () => {
    it('is between the previous and the next chapter, with every chapter and the one being read chosen', () => {
        open();
        render(<MangaReader />);
        const select = screen.getByLabelText('Go to chapter');
        expect(select).toHaveValue('1');
        expect(
            Array.from(select.querySelectorAll('option')).map((option) => {
                return [option.getAttribute('value'), option.textContent];
            })
        ).toEqual([
            ['0', 'Chapter 1'],
            ['1', 'Chapter 2'],
            ['2', '#3']
        ]);
        const buttons = Array.from(select.parentElement!.children);
        expect(buttons.indexOf(select)).toBe(1);
        expect(buttons[0]).toHaveTextContent('PREVIOUS CHAPTER');
        expect(buttons[2]).toHaveTextContent('NEXT CHAPTER');
    });

    it('jumps to the chapter that is picked, reading it from where it is', async () => {
        const user = userEvent.setup();
        open({ index: 0 });
        render(<MangaReader />);
        await user.selectOptions(screen.getByLabelText('Go to chapter'), '2');
        expect(mock.api.manga.readPages).toHaveBeenCalledWith({ chapterRemoteId: 3, libraryChapterId: null });
        expect(useMangaStore.getState().reader.index).toBe(2);
    });
});

describe('MangaReader the settings stay in view', () => {
    it('opens inside the bar that stays on top of the page, wherever the user is reading', async () => {
        const user = userEvent.setup();
        open();
        render(<MangaReader />);
        await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
        const panel = screen.getByLabelText('Reading mode').closest('.reader__settings');
        expect(panel).not.toBeNull();
        expect(panel!.parentElement).toHaveClass('reader__bar');
    });
});

describe('MangaReader back to the top', () => {
    function scrollArea(): HTMLElement {
        const area = document.createElement('div');
        area.className = 'app__main';
        area.scrollTo = vi.fn() as unknown as typeof area.scrollTo;
        document.body.appendChild(area);
        return area;
    }

    afterEach(() => {
        document.querySelectorAll('.app__main').forEach((element) => {
            element.remove();
        });
    });

    describe('the scroll to the top', () => {
        let frames: Array<(time: number) => void>;

        beforeEach(() => {
            frames = [];
            vi.stubGlobal('requestAnimationFrame', (callback: (time: number) => void) => {
                frames.push(callback);
                return frames.length;
            });
            vi.stubGlobal('cancelAnimationFrame', (id: number) => {
                frames[id - 1] = () => {
                    return undefined;
                };
            });
        });

        afterEach(() => {
            vi.unstubAllGlobals();
        });

        function runFrame(time: number): void {
            const run = frames.splice(0);
            act(() => {
                run.forEach((frame) => {
                    frame(time);
                });
            });
        }

        async function openScrolledDown(top: number): Promise<{ area: HTMLElement; button: HTMLElement }> {
            const area = scrollArea();
            open();
            render(<MangaReader />, { container: area.appendChild(document.createElement('div')) });
            area.scrollTop = top;
            fireEvent.scroll(area);
            return { area, button: await screen.findByRole('button', { name: 'Back to the top' }) };
        }

        it('shows a button at the corner once the page is scrolled down', async () => {
            const area = scrollArea();
            open();
            render(<MangaReader />, { container: area.appendChild(document.createElement('div')) });
            expect(screen.queryByRole('button', { name: 'Back to the top' })).not.toBeInTheDocument();
            area.scrollTop = 900;
            fireEvent.scroll(area);
            expect(await screen.findByRole('button', { name: 'Back to the top' })).toHaveClass('reader__top');
            area.scrollTop = 100;
            fireEvent.scroll(area);
            await vi.waitFor(() => {
                expect(screen.queryByRole('button', { name: 'Back to the top' })).not.toBeInTheDocument();
            });
        });

        it('glides up frame by frame, slowly at the start and at the end, and lands on the top', async () => {
            const user = userEvent.setup();
            const { area, button } = await openScrolledDown(900);
            await user.click(button);
            expect(area.scrollTo).not.toHaveBeenCalled();
            expect(area.scrollTop).toBe(900);
            runFrame(1000);
            expect(area.scrollTop).toBe(900);
            runFrame(1100);
            const early = area.scrollTop;
            expect(early).toBeLessThan(900);
            expect(early).toBeGreaterThan(800);
            runFrame(1250);
            const middle = area.scrollTop;
            expect(middle).toBeLessThan(early);
            runFrame(1350);
            expect(area.scrollTop).toBeLessThan(middle);
            runFrame(5000);
            expect(area.scrollTop).toBe(0);
            expect(frames).toHaveLength(0);
        });

        it('stops where it is when the user takes over', async () => {
            const user = userEvent.setup();
            const { area, button } = await openScrolledDown(900);
            await user.click(button);
            runFrame(1000);
            runFrame(1200);
            const stoppedAt = area.scrollTop;
            expect(stoppedAt).toBeGreaterThan(0);
            fireEvent.wheel(area);
            runFrame(1400);
            runFrame(5000);
            expect(area.scrollTop).toBe(stoppedAt);
        });

        it('stops the auto scroll that was going on', async () => {
            const user = userEvent.setup();
            const { area } = await openScrolledDown(900);
            await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
            await user.selectOptions(screen.getByLabelText('Reading mode'), 'vertical');
            await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
            await user.click(screen.getByRole('button', { name: 'AUTO SCROLL' }));
            expect(screen.getByRole('button', { name: 'STOP SCROLL' })).toHaveAttribute('aria-pressed', 'true');
            area.scrollTop = 3000;
            fireEvent.scroll(area);
            await user.click(await screen.findByRole('button', { name: 'Back to the top' }));
            expect(screen.getByRole('button', { name: 'AUTO SCROLL' })).toHaveAttribute('aria-pressed', 'false');
        });
    });
});

describe('MangaReader auto scroll', () => {
    let frames: Array<(time: number) => void> = [];
    let area: HTMLElement;

    beforeEach(() => {
        frames = [];
        vi.stubGlobal('requestAnimationFrame', (callback: (time: number) => void) => {
            frames.push(callback);
            return frames.length;
        });
        vi.stubGlobal('cancelAnimationFrame', (id: number) => {
            frames[id - 1] = () => {
                return undefined;
            };
        });
        area = document.createElement('div');
        area.className = 'app__main';
        Object.defineProperty(area, 'clientHeight', { value: 500, configurable: true });
        Object.defineProperty(area, 'scrollHeight', { value: 5000, configurable: true });
        document.body.appendChild(area);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        area.remove();
    });

    function tick(time: number): void {
        const run = frames.splice(0);
        act(() => {
            run.forEach((frame) => {
                frame(time);
            });
        });
    }

    async function openScroll(user: ReturnType<typeof userEvent.setup>, patch: Partial<MangaReaderState> = {}): Promise<void> {
        open(patch);
        render(<MangaReader />, { container: area.appendChild(document.createElement('div')) });
        await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
        await user.selectOptions(screen.getByLabelText('Reading mode'), 'vertical');
        await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
    }

    it('is off in the single page mode, and says why', () => {
        open();
        render(<MangaReader />);
        const button = screen.getByRole('button', { name: 'AUTO SCROLL' });
        expect(button).toBeDisabled();
        expect(button).toHaveAttribute('title', 'Auto scroll works in the vertical scroll and webtoon modes.');
    });

    it('scrolls the page down by itself at the speed chosen, and stops when told to', async () => {
        const user = userEvent.setup();
        await openScroll(user);
        const button = screen.getByRole('button', { name: 'AUTO SCROLL' });
        expect(button).toBeEnabled();
        expect(button).toHaveAttribute('aria-pressed', 'false');
        await user.click(button);
        expect(screen.getByRole('button', { name: 'STOP SCROLL' })).toHaveAttribute('aria-pressed', 'true');
        tick(1000);
        tick(2000);
        expect(area.scrollTop).toBe(80);
        tick(3000);
        expect(area.scrollTop).toBe(160);
        await user.click(screen.getByRole('button', { name: 'STOP SCROLL' }));
        expect(screen.getByRole('button', { name: 'AUTO SCROLL' })).toHaveAttribute('aria-pressed', 'false');
        tick(4000);
        expect(area.scrollTop).toBe(160);
    });

    it('uses the speed of the settings, and keeps it', async () => {
        const user = userEvent.setup();
        await openScroll(user);
        await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
        const speed = screen.getByLabelText('Auto scroll speed (pixels per second)');
        expect(speed).toHaveValue(80);
        expect(speed).toHaveAttribute('min', '10');
        expect(speed).toHaveAttribute('max', '600');
        expect(speed).toHaveAttribute('step', '10');
        fireEvent.change(speed, { target: { value: '200' } });
        expect(JSON.parse(window.localStorage.getItem(PREFS_KEY) ?? '{}')).toMatchObject({ autoScrollSpeed: 200 });
        await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
        await user.click(screen.getByRole('button', { name: 'AUTO SCROLL' }));
        tick(1000);
        tick(2000);
        expect(area.scrollTop).toBe(200);
    });

    it('keeps the speed inside its limits', async () => {
        const user = userEvent.setup();
        await openScroll(user);
        await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
        const speed = screen.getByLabelText('Auto scroll speed (pixels per second)');
        fireEvent.change(speed, { target: { value: '99999' } });
        expect(speed).toHaveValue(600);
        fireEvent.change(speed, { target: { value: '1' } });
        expect(speed).toHaveValue(10);
    });

    it('stops by itself at the end of the last chapter', async () => {
        const user = userEvent.setup();
        await openScroll(user, { index: 2 });
        area.scrollTop = 4600;
        await user.click(screen.getByRole('button', { name: 'AUTO SCROLL' }));
        tick(1000);
        tick(2000);
        expect(screen.getByRole('button', { name: 'AUTO SCROLL' })).toHaveAttribute('aria-pressed', 'false');
    });

    it('waits at the end of the chapter for the next one when it opens by itself', async () => {
        const user = userEvent.setup();
        await openScroll(user);
        area.scrollTop = 4600;
        await user.click(screen.getByRole('button', { name: 'AUTO SCROLL' }));
        tick(1000);
        tick(2000);
        tick(3000);
        expect(screen.getByRole('button', { name: 'STOP SCROLL' })).toHaveAttribute('aria-pressed', 'true');
    });

    it('stops at the end of the chapter when the next one does not open by itself', async () => {
        const user = userEvent.setup();
        window.localStorage.setItem(PREFS_KEY, JSON.stringify({ chapterSwitch: false }));
        await openScroll(user);
        area.scrollTop = 4600;
        await user.click(screen.getByRole('button', { name: 'AUTO SCROLL' }));
        tick(1000);
        tick(2000);
        expect(screen.getByRole('button', { name: 'AUTO SCROLL' })).toHaveAttribute('aria-pressed', 'false');
    });

    it('stops when the reader goes back to one page at a time', async () => {
        const user = userEvent.setup();
        await openScroll(user);
        await user.click(screen.getByRole('button', { name: 'AUTO SCROLL' }));
        await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
        await user.selectOptions(screen.getByLabelText('Reading mode'), 'single');
        expect(screen.getByRole('button', { name: 'AUTO SCROLL' })).toBeDisabled();
        expect(screen.getByRole('button', { name: 'AUTO SCROLL' })).toHaveAttribute('aria-pressed', 'false');
    });
});

describe('MangaReader the space between the pages', () => {
    async function openVertical(user: ReturnType<typeof userEvent.setup>): Promise<void> {
        open();
        render(<MangaReader />);
        await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
        await user.selectOptions(screen.getByLabelText('Reading mode'), 'vertical');
    }

    it('is 8 pixels by default in the vertical scroll', async () => {
        const user = userEvent.setup();
        await openVertical(user);
        expect(screen.getByLabelText('Space between pages (pixels)')).toHaveValue(8);
        expect(screen.getByTestId('reader-scroll')).toHaveStyle({ gap: '8px' });
    });

    it('can be made zero, which joins the pages, and is kept', async () => {
        const user = userEvent.setup();
        await openVertical(user);
        const field = screen.getByLabelText('Space between pages (pixels)');
        expect(field).toHaveAttribute('min', '0');
        expect(field).toHaveAttribute('max', '100');
        expect(field).toHaveAttribute('step', '4');
        fireEvent.change(field, { target: { value: '0' } });
        expect(screen.getByTestId('reader-scroll')).toHaveStyle({ gap: '0px' });
        expect(JSON.parse(window.localStorage.getItem(PREFS_KEY) ?? '{}')).toMatchObject({ pageGap: 0 });
    });

    it('can be made wider, within its limits', async () => {
        const user = userEvent.setup();
        await openVertical(user);
        const field = screen.getByLabelText('Space between pages (pixels)');
        fireEvent.change(field, { target: { value: '40' } });
        expect(screen.getByTestId('reader-scroll')).toHaveStyle({ gap: '40px' });
        fireEvent.change(field, { target: { value: '5000' } });
        expect(field).toHaveValue(100);
        fireEvent.change(field, { target: { value: '-3' } });
        expect(field).toHaveValue(0);
    });

    it('is off, and says why, in the single page mode and in the webtoon mode', async () => {
        const user = userEvent.setup();
        open();
        render(<MangaReader />);
        await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
        expect(screen.getByLabelText('Space between pages (pixels)')).toBeDisabled();
        expect(screen.getByText('Only in the vertical scroll; the webtoon mode has none.')).toBeInTheDocument();
        await user.selectOptions(screen.getByLabelText('Reading mode'), 'webtoon');
        expect(screen.getByLabelText('Space between pages (pixels)')).toBeDisabled();
        expect(screen.getByTestId('reader-scroll')).not.toHaveAttribute('style');
    });
});

describe('MangaReader continuing where the manga was last read', () => {
    it('keeps the chapter and the page as the pages are turned, the last page included', () => {
        open();
        render(<MangaReader />);
        expect(loadLastPosition('One Piece')).toEqual({ chapterRemoteId: 2, page: 0 });
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(loadLastPosition('One Piece')).toEqual({ chapterRemoteId: 2, page: 1 });
        fireEvent.keyDown(window, { key: 'End' });
        expect(loadLastPosition('One Piece')).toEqual({ chapterRemoteId: 2, page: 2 });
        expect(loadProgress('One Piece|2')).toBe(0);
    });

    it('keeps the new chapter with the page it starts on when the reader goes to another chapter', async () => {
        saveProgress('One Piece|3', 1);
        open();
        render(<MangaReader />);
        act(() => {
            open({ index: 2 });
        });
        expect(loadLastPosition('One Piece')).toEqual({ chapterRemoteId: 3, page: 1 });
    });

    it('keeps nothing while the pages load, when there are none, or when the chapter did not load', () => {
        open({ status: 'loading', pages: [] });
        const { rerender } = render(<MangaReader />);
        expect(loadLastPosition('One Piece')).toBeNull();
        open({ status: 'ready', pages: [] });
        rerender(<MangaReader />);
        expect(loadLastPosition('One Piece')).toBeNull();
        open({ status: 'error', pages: [], error: { code: 'API_ERROR', message: 'x' } });
        rerender(<MangaReader />);
        expect(loadLastPosition('One Piece')).toBeNull();
    });

    it('starts on the last page when the manga was last read there, though the chapter starts over when it is opened from its row', () => {
        saveLastPosition('One Piece', 2, 2);
        open({ resume: true });
        const { unmount } = render(<MangaReader />);
        expect(shownPage()).toBe(PAGES[2]);
        expect(screen.getByText('3 / 3')).toBeInTheDocument();
        unmount();
        saveProgress('One Piece|2', 0);
        open({ resume: false });
        render(<MangaReader />);
        expect(shownPage()).toBe(PAGES[0]);
    });

    it('starts on the page the manga was last read on, not on the one the chapter was left on, when it is continued', () => {
        saveProgress('One Piece|2', 1);
        saveLastPosition('One Piece', 2, 2);
        open({ resume: true });
        render(<MangaReader />);
        expect(shownPage()).toBe(PAGES[2]);
    });

    it('starts on the page the chapter was left on when it is not continued, whatever the last position', () => {
        saveProgress('One Piece|2', 1);
        saveLastPosition('One Piece', 2, 2);
        open();
        render(<MangaReader />);
        expect(shownPage()).toBe(PAGES[1]);
    });

    it('starts where the chapter was left when the last position is of another chapter, or there is none', () => {
        saveProgress('One Piece|2', 1);
        saveLastPosition('One Piece', 1, 2);
        open({ resume: true });
        const { unmount } = render(<MangaReader />);
        expect(shownPage()).toBe(PAGES[1]);
        unmount();
        window.localStorage.clear();
        saveProgress('One Piece|2', 1);
        open({ resume: true });
        render(<MangaReader />);
        expect(shownPage()).toBe(PAGES[1]);
    });

    it('starts on the first page when the page kept is past the end of the chapter', () => {
        saveLastPosition('One Piece', 2, 9);
        open({ resume: true });
        render(<MangaReader />);
        expect(shownPage()).toBe(PAGES[0]);
    });

    it('keeps the last position of each manga on its own', () => {
        open();
        render(<MangaReader />);
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        act(() => {
            open({ mangaTitle: 'Bleach', index: 0 });
        });
        expect(loadLastPosition('Bleach')).toEqual({ chapterRemoteId: 1, page: 0 });
        expect(loadLastPosition('One Piece')).toEqual({ chapterRemoteId: 2, page: 1 });
    });
});

describe('MangaReader what was read', () => {
    beforeEach(() => {
        useMangaStore.setState({ readKeys: [] });
    });

    it('remembers the chapter the manga is being read in', () => {
        open();
        render(<MangaReader />);
        expect(loadLastChapter('One Piece')).toBe(2);
        act(() => {
            open({ index: 0 });
        });
        expect(loadLastChapter('One Piece')).toBe(1);
    });

    it('does not remember a chapter that did not load', () => {
        open({ status: 'loading', pages: [] });
        render(<MangaReader />);
        expect(loadLastChapter('One Piece')).toBeNull();
    });

    it('marks the chapter as read only when its last page is reached', async () => {
        open();
        render(<MangaReader />);
        expect(useMangaStore.getState().readKeys).toEqual([]);
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(await screen.findByText('2 / 3')).toBeInTheDocument();
        expect(useMangaStore.getState().readKeys).toEqual([]);
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(await screen.findByText('3 / 3')).toBeInTheDocument();
        expect(useMangaStore.getState().readKeys).toEqual([progressKey('One Piece', 2)]);
    });

    it('marks a chapter of one page as read right away', () => {
        open({ pages: [PAGES[0]!] });
        render(<MangaReader />);
        expect(useMangaStore.getState().readKeys).toEqual([progressKey('One Piece', 2)]);
    });
});

describe('MangaReader the buttons at the corner', () => {
    it('has the auto scroll beside the one that goes back to the top, at the bottom right, and none in the bar', async () => {
        const user = userEvent.setup();
        open();
        const area = document.createElement('div');
        area.className = 'app__main';
        area.scrollTo = vi.fn() as unknown as typeof area.scrollTo;
        document.body.appendChild(area);
        render(<MangaReader />, { container: area.appendChild(document.createElement('div')) });
        const auto = screen.getByRole('button', { name: 'AUTO SCROLL' });
        expect(auto.closest('.reader__float')).not.toBeNull();
        expect(auto.closest('.reader__bar')).toBeNull();
        expect(screen.queryByRole('button', { name: 'Back to the top' })).not.toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
        await user.selectOptions(screen.getByLabelText('Reading mode'), 'vertical');
        area.scrollTop = 900;
        fireEvent.scroll(area);
        const top = await screen.findByRole('button', { name: 'Back to the top' });
        expect(top.parentElement).toBe(auto.parentElement);
        expect(auto.parentElement).toHaveClass('reader__float');
        area.remove();
    });

    it('is not there while the pages load', () => {
        open({ status: 'loading', pages: [] });
        render(<MangaReader />);
        expect(screen.queryByRole('button', { name: 'AUTO SCROLL' })).not.toBeInTheDocument();
    });
});

describe('MangaReader the size of the pages by default', () => {
    it('fits the pages to the width until the user chooses another size', async () => {
        const user = userEvent.setup();
        open();
        render(<MangaReader />);
        expect(screen.getByTestId('reader-stage')).toHaveClass('reader__stage--width');
        await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
        expect(screen.getByLabelText('Page size')).toHaveValue('width');
    });
});

describe('MangaReader coming back to a page in the scroll', () => {
    const MANY = ['p/0', 'p/1', 'p/2', 'p/3', 'p/4'].map((path) => {
        return `http://127.0.0.1:4321/${path}`;
    });
    let observed: Element[];
    let callback: IntersectionObserverCallback;
    let broughtIntoView: string[];

    function entry(index: number, ratio: number): IntersectionObserverEntry {
        return { target: observed[index], intersectionRatio: ratio, isIntersecting: ratio > 0 } as unknown as IntersectionObserverEntry;
    }

    function image(index: number): HTMLElement {
        return screen.getAllByRole('img')[index]!;
    }

    function renderScroll(savedPage: number, mode: 'vertical' | 'webtoon' | 'single' = 'vertical'): void {
        saveReaderPrefs({ ...loadReaderPrefs(), mode });
        if (savedPage > 0) {
            saveProgress('One Piece|2', savedPage);
        }
        open({ pages: MANY });
        render(<MangaReader />);
    }

    beforeEach(() => {
        observed = [];
        broughtIntoView = [];
        callback = () => {
            return undefined;
        };
        class FakeObserver {
            constructor(handler: IntersectionObserverCallback) {
                callback = handler;
            }
            observe(element: Element) {
                observed.push(element);
            }
            disconnect() {
                return undefined;
            }
        }
        vi.stubGlobal('IntersectionObserver', FakeObserver);
        Element.prototype.scrollIntoView = function scrollIntoView(this: HTMLElement) {
            broughtIntoView.push(this.dataset['page'] ?? '');
        };
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.useRealTimers();
        delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    });

    it('brings the chapter to the page it was left on, and says that page', () => {
        renderScroll(2);
        expect(broughtIntoView).toEqual(['2']);
        expect(screen.getByText('3 / 5')).toBeInTheDocument();
    });

    it('loads at once the pictures above that page and the next one, and the others when they come in view', () => {
        renderScroll(2);
        expect(
            screen.getAllByRole('img').map((item) => {
                return item.getAttribute('loading');
            })
        ).toEqual([null, null, null, null, 'lazy']);
    });

    it('does not let the pages that come in view change the place while the pictures above it arrive', () => {
        renderScroll(2);
        act(() => {
            callback([entry(0, 0.9), entry(1, 0.1)], {} as IntersectionObserver);
        });
        expect(screen.getByText('3 / 5')).toBeInTheDocument();
        expect(loadProgress('One Piece|2')).toBe(2);
    });

    it('brings the chapter back to the page every time a picture above it arrives', () => {
        renderScroll(2);
        broughtIntoView.length = 0;
        fireEvent.load(image(0));
        fireEvent.load(image(1));
        expect(broughtIntoView).toEqual(['2', '2']);
    });

    it('goes back to following the page in view once every picture up to the page has arrived', () => {
        renderScroll(2);
        fireEvent.load(image(0));
        fireEvent.load(image(1));
        act(() => {
            callback([entry(0, 0.9)], {} as IntersectionObserver);
        });
        expect(screen.getByText('3 / 5')).toBeInTheDocument();
        fireEvent.load(image(2));
        act(() => {
            callback([entry(0, 0.9), entry(3, 0.1)], {} as IntersectionObserver);
        });
        expect(screen.getByText('1 / 5')).toBeInTheDocument();
        expect(loadProgress('One Piece|2')).toBe(0);
    });

    it('counts a picture that failed as one that is no longer being waited for', () => {
        renderScroll(1);
        fireEvent.error(image(0));
        fireEvent.load(image(1));
        act(() => {
            callback([entry(0, 0.2), entry(1, 0.7)], {} as IntersectionObserver);
        });
        expect(screen.getByText('2 / 5')).toBeInTheDocument();
        expect(screen.getByText('Page 1 could not be loaded.')).toBeInTheDocument();
    });

    it('does not count the pictures after the page, which are not waited for', () => {
        renderScroll(1);
        fireEvent.load(image(3));
        fireEvent.load(image(4));
        broughtIntoView.length = 0;
        fireEvent.load(image(0));
        expect(broughtIntoView).toEqual(['1']);
    });

    it.each([['wheel'], ['touchstart'], ['mousedown'], ['keydown']] as const)('lets the user take over with %s', (name) => {
        renderScroll(2);
        fireEvent[name === 'keydown' ? 'keyDown' : name === 'mousedown' ? 'mouseDown' : name === 'touchstart' ? 'touchStart' : 'wheel'](window, name === 'keydown' ? { key: 'Shift' } : {});
        act(() => {
            callback([entry(0, 0.9)], {} as IntersectionObserver);
        });
        expect(screen.getByText('1 / 5')).toBeInTheDocument();
    });

    it('stops correcting the place after a few seconds even if a picture never arrives', () => {
        vi.useFakeTimers();
        renderScroll(2);
        act(() => {
            vi.advanceTimersByTime(7999);
        });
        act(() => {
            callback([entry(0, 0.9)], {} as IntersectionObserver);
        });
        expect(screen.getByText('3 / 5')).toBeInTheDocument();
        act(() => {
            vi.advanceTimersByTime(1);
        });
        act(() => {
            callback([entry(0, 0.9)], {} as IntersectionObserver);
        });
        expect(screen.getByText('1 / 5')).toBeInTheDocument();
    });

    it('does nothing about the place when the chapter starts at the first page, which follows the page in view at once', () => {
        renderScroll(0);
        expect(broughtIntoView).toEqual([]);
        expect(
            screen.getAllByRole('img').map((item) => {
                return item.getAttribute('loading');
            })
        ).toEqual(['lazy', 'lazy', 'lazy', 'lazy', 'lazy']);
        act(() => {
            callback([entry(0, 0.2), entry(1, 0.8)], {} as IntersectionObserver);
        });
        expect(screen.getByText('2 / 5')).toBeInTheDocument();
    });

    it('starts on the page it was left on in the page by page mode, with nothing to bring into view', () => {
        renderScroll(2, 'single');
        expect(broughtIntoView).toEqual([]);
        expect(shownPage()).toBe(MANY[2]);
    });

    it('brings the next chapter to its own page when the reader goes to it', () => {
        saveProgress('One Piece|3', 3);
        renderScroll(2);
        broughtIntoView.length = 0;
        act(() => {
            useMangaStore.setState({ reader: { ...useMangaStore.getState().reader, index: 2 } });
        });
        expect(broughtIntoView).toEqual(['3']);
        expect(screen.getByText('4 / 5')).toBeInTheDocument();
    });
});

describe('MangaReader the history of reading', () => {
    const MANGA = { remoteId: 7, sourceId: '123', title: 'One Piece', thumbnailUrl: '/api/v1/manga/7/thumbnail' };
    const RECORD = { sourceId: '123', mangaRemoteId: 7, title: 'One Piece', thumbnailUrl: '/api/v1/manga/7/thumbnail', chapterRemoteId: 2, chapterName: 'Chapter 2', chapterNumber: 2, pageCount: 3 };

    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('writes where the user is a moment after the page stops changing', () => {
        open({ manga: MANGA });
        render(<MangaReader />);
        act(() => {
            vi.advanceTimersByTime(799);
        });
        expect(mock.api.manga.recordReading).not.toHaveBeenCalled();
        act(() => {
            vi.advanceTimersByTime(1);
        });
        expect(mock.api.manga.recordReading).toHaveBeenCalledTimes(1);
        expect(mock.api.manga.recordReading).toHaveBeenCalledWith({ ...RECORD, page: 0 });
    });

    it('writes the title the chapters are read under, which the page of the manga takes from the library, not the one of the source', () => {
        open({ manga: { ...MANGA, title: 'Title of the source' }, mangaTitle: 'One Piece' });
        render(<MangaReader />);
        act(() => {
            vi.advanceTimersByTime(800);
        });
        expect(mock.api.manga.recordReading).toHaveBeenCalledTimes(1);
        expect(mock.api.manga.recordReading).toHaveBeenCalledWith({ ...RECORD, page: 0 });
    });

    it('writes only the page the user stopped on when they turn the pages quickly', () => {
        open({ manga: MANGA });
        render(<MangaReader />);
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        act(() => {
            vi.advanceTimersByTime(500);
        });
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        act(() => {
            vi.advanceTimersByTime(799);
        });
        expect(mock.api.manga.recordReading).not.toHaveBeenCalled();
        act(() => {
            vi.advanceTimersByTime(1);
        });
        expect(mock.api.manga.recordReading).toHaveBeenCalledTimes(1);
        expect(mock.api.manga.recordReading).toHaveBeenCalledWith({ ...RECORD, page: 2 });
    });

    it('writes what is waiting when the reader closes, so a chapter left at once is not lost', () => {
        open({ manga: MANGA });
        const { unmount } = render(<MangaReader />);
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        unmount();
        expect(mock.api.manga.recordReading).toHaveBeenCalledTimes(1);
        expect(mock.api.manga.recordReading).toHaveBeenCalledWith({ ...RECORD, page: 1 });
        act(() => {
            vi.advanceTimersByTime(5000);
        });
        expect(mock.api.manga.recordReading).toHaveBeenCalledTimes(1);
    });

    it('does not write twice what was written already when the reader closes', () => {
        open({ manga: MANGA });
        const { unmount } = render(<MangaReader />);
        act(() => {
            vi.advanceTimersByTime(800);
        });
        unmount();
        expect(mock.api.manga.recordReading).toHaveBeenCalledTimes(1);
    });

    it('writes what is waiting when the reader goes to another chapter, and then the new one', () => {
        open({ manga: MANGA, index: 0 });
        render(<MangaReader />);
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        act(() => {
            useMangaStore.setState({ reader: { ...useMangaStore.getState().reader, index: 1, pages: PAGES.slice(0, 2) } });
        });
        expect(mock.api.manga.recordReading).toHaveBeenCalledTimes(1);
        expect(mock.api.manga.recordReading).toHaveBeenLastCalledWith({ ...RECORD, chapterRemoteId: 1, chapterName: 'Chapter 1', chapterNumber: 1, page: 1 });
        act(() => {
            vi.advanceTimersByTime(800);
        });
        expect(mock.api.manga.recordReading).toHaveBeenCalledTimes(2);
        expect(mock.api.manga.recordReading).toHaveBeenLastCalledWith({ ...RECORD, chapterRemoteId: 2, chapterName: 'Chapter 2', chapterNumber: 2, pageCount: 2, page: 0 });
    });

    it('writes nothing when the manga is not known, while the pages are loading, or when there are none', () => {
        open({ manga: null });
        const { unmount } = render(<MangaReader />);
        unmount();
        open({ manga: MANGA, status: 'loading', pages: [] });
        const second = render(<MangaReader />);
        second.unmount();
        open({ manga: MANGA, pages: [] });
        const third = render(<MangaReader />);
        act(() => {
            vi.advanceTimersByTime(5000);
        });
        third.unmount();
        open({ manga: undefined });
        render(<MangaReader />);
        act(() => {
            vi.advanceTimersByTime(5000);
        });
        expect(mock.api.manga.recordReading).not.toHaveBeenCalled();
    });
});

describe('MangaReader the check of Cloudflare while the pages are asked for', () => {
    const MANGA = { remoteId: 7, sourceId: '123', title: 'One Piece', thumbnailUrl: null };

    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('says a check of the source of the manga is going on while the pages load, after a moment', () => {
        useMangaStore.setState({ cloudflare: [{ id: 1, host: 'dex.example', startedAt: 1 }] });
        open({ status: 'loading', pages: [], manga: MANGA });
        render(<MangaReader />);
        expect(screen.getByText('Loading the pages…')).toBeInTheDocument();
        expect(screen.queryByTestId('manga-cloudflare')).not.toBeInTheDocument();
        act(() => {
            vi.advanceTimersByTime(CLOUDFLARE_SHOW_AFTER_MS);
        });
        expect(screen.getByTestId('manga-cloudflare')).toHaveTextContent('Passing the Cloudflare check of dex.example');
    });

    it('does not say it for the check of another source, nor once the pages are there', () => {
        useMangaStore.setState({ cloudflare: [{ id: 1, host: 'dex.example', startedAt: 1 }], library: [makeLibraryManga([], { id: 1, sourceId: '999', url: 'https://dex.example/m' })] });
        open({ status: 'loading', pages: [], manga: MANGA });
        const { unmount } = render(<MangaReader />);
        act(() => {
            vi.advanceTimersByTime(CLOUDFLARE_SHOW_AFTER_MS * 2);
        });
        expect(screen.queryByTestId('manga-cloudflare')).not.toBeInTheDocument();
        unmount();
        useMangaStore.setState({ library: [] });
        open({ status: 'ready', manga: MANGA });
        render(<MangaReader />);
        act(() => {
            vi.advanceTimersByTime(CLOUDFLARE_SHOW_AFTER_MS * 2);
        });
        expect(screen.queryByTestId('manga-cloudflare')).not.toBeInTheDocument();
    });
});

describe('MangaReader the zones between chapters', () => {
    let area: HTMLElement;
    let frames: Array<(time: number) => void>;

    function box(top: number, height: number): DOMRect {
        return { top, height, bottom: top + height, left: 0, right: 0, width: 0, x: 0, y: top, toJSON: () => { return {}; } } as DOMRect;
    }

    beforeEach(() => {
        area = document.createElement('div');
        area.className = 'app__main';
        area.scrollTo = vi.fn() as unknown as typeof area.scrollTo;
        document.body.appendChild(area);
        frames = [];
        vi.stubGlobal('requestAnimationFrame', (callback: (time: number) => void) => {
            frames.push(callback);
            return frames.length;
        });
        vi.stubGlobal('cancelAnimationFrame', (id: number) => {
            frames[id - 1] = () => {
                return undefined;
            };
        });
        vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
            if (this === area) {
                return box(112, 652);
            }
            if (this.classList.contains('reader__bar')) {
                return box(112, 90);
            }
            if (this.getAttribute('data-testid') === 'reader-scroll') {
                return box(678 - area.scrollTop, 3000);
            }
            return box(0, 0);
        });
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
        area.remove();
    });

    function show(patch: Partial<MangaReaderState> = {}, mode: 'vertical' | 'webtoon' | 'single' = 'webtoon') {
        window.localStorage.setItem(PREFS_KEY, JSON.stringify({ mode }));
        open(patch);
        return render(<MangaReader />, { container: area.appendChild(document.createElement('div')) });
    }

    function runFrames(time: number): void {
        const run = frames.splice(0);
        act(() => {
            run.forEach((frame) => {
                frame(time);
            });
        });
    }

    it.each(['vertical', 'webtoon'] as const)('has a zone above the first page and one below the last in the %s mode', (mode) => {
        show({}, mode);
        const start = screen.getByTestId('reader-zone-start');
        const end = screen.getByTestId('reader-zone-end');
        const pages = screen.getByTestId('reader-scroll');
        expect(start.nextElementSibling).toBe(pages);
        expect(pages.nextElementSibling).toBe(end);
        expect(pages.parentElement).toHaveClass('reader__flow');
        expect(within(start).getByText('Chapter 1')).toBeInTheDocument();
        expect(within(end).getByText('#3')).toBeInTheDocument();
        expect(pages.querySelectorAll('img')).toHaveLength(3);
    });

    describe('the zones at the edge of a season', () => {
        const SEASON_ONE = makeLibraryManga([makeChapterRecord({ id: 10, remoteId: 100, name: 'S1 last', number: 9, sourceOrder: 1 })], { id: 1, remoteId: 7, title: 'One Piece', series: 'One Piece', season: 1 });
        const SEASON_TWO = makeLibraryManga([makeChapterRecord({ id: 20, remoteId: 200, name: 'S2 first', number: 1, sourceOrder: 1 }), makeChapterRecord({ id: 21, remoteId: 201, name: 'S2 last', number: 2, sourceOrder: 2 })], {
            id: 2,
            remoteId: 8,
            title: 'One Piece 2',
            series: 'One Piece',
            season: 2
        });

        beforeEach(() => {
            useMangaStore.setState({ library: [SEASON_TWO, SEASON_ONE] });
        });

        it('names the first chapter of the next season in the zone below the last chapter, instead of saying it is the last', () => {
            show({ index: 0, manga: { remoteId: 7, sourceId: '123', title: 'One Piece', thumbnailUrl: null }, chapters: [{ remoteId: 100, libraryChapterId: 10, name: 'S1 last', number: 9 }] });
            const end = screen.getByTestId('reader-zone-end');
            expect(within(end).getByText('S2 first')).toBeInTheDocument();
            expect(within(end).getByRole('button', { name: 'GO TO THE NEXT CHAPTER' })).toBeInTheDocument();
            expect(within(end).queryByText('This is the last chapter.')).not.toBeInTheDocument();
            expect(within(screen.getByTestId('reader-zone-start')).getByText('This is the first chapter.')).toBeInTheDocument();
        });

        it('names the last chapter of the previous season in the zone above the first chapter', () => {
            show({ index: 0, mangaTitle: 'One Piece 2', manga: { remoteId: 8, sourceId: '123', title: 'One Piece 2', thumbnailUrl: null }, chapters: [{ remoteId: 200, libraryChapterId: 20, name: 'S2 first', number: 1 }, { remoteId: 201, libraryChapterId: 21, name: 'S2 last', number: 2 }] });
            const start = screen.getByTestId('reader-zone-start');
            expect(within(start).getByText('S1 last')).toBeInTheDocument();
            expect(within(start).queryByText('This is the first chapter.')).not.toBeInTheDocument();
        });

        it('says it is the last chapter only after the last chapter of the last season', () => {
            show({ index: 1, mangaTitle: 'One Piece 2', manga: { remoteId: 8, sourceId: '123', title: 'One Piece 2', thumbnailUrl: null }, chapters: [{ remoteId: 200, libraryChapterId: 20, name: 'S2 first', number: 1 }, { remoteId: 201, libraryChapterId: 21, name: 'S2 last', number: 2 }] });
            expect(within(screen.getByTestId('reader-zone-end')).getByText('This is the last chapter.')).toBeInTheDocument();
        });
    });

    describe('a chapter read to its end in the scroll', () => {
        function bringEndIntoView(top: number): void {
            const end = screen.getByTestId('reader-zone-end');
            end.getBoundingClientRect = () => {
                return box(top, 468);
            };
            fireEvent.scroll(area);
            runFrames(10);
        }

        it('is stamped and celebrated when the zone below its last page comes into view, and only then', () => {
            show();
            runFrames(5);
            expect(screen.queryByTestId('reader-complete')).toBeNull();
            bringEndIntoView(764 - 46);
            expect(screen.queryByTestId('reader-complete')).toBeNull();
            expect(useFxStore.getState().celebrations).toBe(0);
            bringEndIntoView(764 - 120);
            expect(screen.getByTestId('reader-complete')).toHaveTextContent('CHAPTER COMPLETE');
            expect(useFxStore.getState().celebrations).toBe(1);
            bringEndIntoView(764 - 400);
            expect(useFxStore.getState().celebrations).toBe(1);
        });

        it('fills the bar of the zone as the user goes through it, with no mark of a shine', () => {
            show();
            runFrames(5);
            bringEndIntoView(764 - 200);
            const bar = within(screen.getByTestId('reader-zone-end')).getByRole('progressbar');
            const before = Number(bar.getAttribute('aria-valuenow'));
            bringEndIntoView(764 - 450);
            expect(Number(bar.getAttribute('aria-valuenow'))).toBeGreaterThan(before);
            expect(bar).not.toHaveAttribute('data-full');
        });

        it.each(['vertical', 'webtoon'] as const)('is not stamped again at the start of the next chapter, in the %s mode, when the user goes on to it', async (mode) => {
            const user = userEvent.setup();
            show({}, mode);
            runFrames(5);
            bringEndIntoView(764 - 400);
            expect(screen.getByTestId('reader-complete')).toHaveTextContent('CHAPTER COMPLETE');
            expect(useFxStore.getState().celebrations).toBe(1);
            await user.click(within(screen.getByTestId('reader-zone-end')).getByRole('button', { name: 'GO TO THE NEXT CHAPTER' }));
            expect(await screen.findByText('1 / 3')).toBeInTheDocument();
            expect(useMangaStore.getState().reader).toMatchObject({ index: 2, entry: 'start', status: 'ready' });
            runFrames(10);
            expect(screen.queryByTestId('reader-complete')).toBeNull();
            expect(useFxStore.getState().celebrations).toBe(1);
        });

        it('is stamped in the next chapter too, once its own end is reached', async () => {
            const user = userEvent.setup();
            show();
            runFrames(5);
            bringEndIntoView(764 - 400);
            await user.click(within(screen.getByTestId('reader-zone-end')).getByRole('button', { name: 'GO TO THE NEXT CHAPTER' }));
            expect(await screen.findByText('1 / 3')).toBeInTheDocument();
            runFrames(10);
            expect(screen.queryByTestId('reader-complete')).toBeNull();
            bringEndIntoView(764 - 400);
            expect(screen.getByTestId('reader-complete')).toHaveTextContent('CHAPTER COMPLETE');
            expect(useFxStore.getState().celebrations).toBe(2);
        });

        it('is not celebrated in a chapter reached from the one after it', () => {
            show({ entry: 'end' });
            runFrames(5);
            bringEndIntoView(764 - 300);
            expect(screen.queryByTestId('reader-complete')).toBeNull();
            expect(useFxStore.getState().celebrations).toBe(0);
        });
    });

    it('has no zone one page at a time', () => {
        show({}, 'single');
        expect(screen.queryByTestId('reader-zone-start')).not.toBeInTheDocument();
        expect(screen.queryByTestId('reader-zone-end')).not.toBeInTheDocument();
        expect(screen.queryByTestId('reader-scroll')).not.toBeInTheDocument();
    });

    it('has no zone while the chapter loads, or when it has no pages', () => {
        show({ status: 'loading', pages: [] });
        expect(screen.queryByTestId('reader-zone-end')).not.toBeInTheDocument();
    });

    it('says there is no previous chapter at the first one and no next chapter at the last one', () => {
        const { unmount } = show({ index: 0 });
        expect(within(screen.getByTestId('reader-zone-start')).getByText('This is the first chapter.')).toBeInTheDocument();
        expect(within(screen.getByTestId('reader-zone-end')).getByText('Chapter 2')).toBeInTheDocument();
        unmount();
        show({ index: 2 });
        expect(within(screen.getByTestId('reader-zone-end')).getByText('This is the last chapter.')).toBeInTheDocument();
        expect(within(screen.getByTestId('reader-zone-start')).getByText('Chapter 2')).toBeInTheDocument();
    });

    it('shows how the zone is made: as tall as most of the window', () => {
        show();
        expect(screen.getByTestId('reader-zone-end')).toHaveStyle({ height: `${String(Math.max(240, Math.round(window.innerHeight * 0.6)))}px` });
    });

    it('goes to the next chapter with the button of its zone, and reads it from its start', async () => {
        const user = userEvent.setup();
        saveProgress('One Piece|3', 1);
        show();
        await user.click(within(screen.getByTestId('reader-zone-end')).getByRole('button', { name: 'GO TO THE NEXT CHAPTER' }));
        expect(mock.api.manga.readPages).toHaveBeenCalledWith({ chapterRemoteId: 3, libraryChapterId: null });
        expect(await screen.findByText('1 / 3')).toBeInTheDocument();
        expect(useMangaStore.getState().reader).toMatchObject({ index: 2, entry: 'start', status: 'ready' });
        expect(screen.getByText('One Piece · #3')).toBeInTheDocument();
    });

    it('goes to the previous chapter with the button of its zone, and reads it from its end', async () => {
        const user = userEvent.setup();
        saveProgress('One Piece|1', 1);
        show();
        await user.click(within(screen.getByTestId('reader-zone-start')).getByRole('button', { name: 'GO TO THE PREVIOUS CHAPTER' }));
        expect(mock.api.manga.readPages).toHaveBeenCalledWith({ chapterRemoteId: 1, libraryChapterId: null });
        expect(await screen.findByText('3 / 3')).toBeInTheDocument();
        expect(useMangaStore.getState().reader).toMatchObject({ index: 0, entry: 'end', status: 'ready' });
        expect(loadLastPosition('One Piece')).toEqual({ chapterRemoteId: 1, page: 2 });
    });

    it('shows only the chapter that is on, not the one it came from', async () => {
        const user = userEvent.setup();
        show();
        await user.click(within(screen.getByTestId('reader-zone-end')).getByRole('button', { name: 'GO TO THE NEXT CHAPTER' }));
        await screen.findByText('1 / 3');
        expect(screen.getAllByTestId('reader-scroll')).toHaveLength(1);
        expect(screen.getByTestId('reader-scroll').querySelectorAll('img')).toHaveLength(3);
        expect(screen.getAllByTestId('reader-zone-end')).toHaveLength(1);
        expect(screen.getAllByTestId('reader-zone-start')).toHaveLength(1);
        expect(screen.queryByText('One Piece · Chapter 2')).not.toBeInTheDocument();
    });

    it('starts a chapter reached by scrolling on its first page, whatever it was left on', () => {
        saveProgress('One Piece|2', 1);
        show({ entry: 'start' });
        expect(screen.getByText('1 / 3')).toBeInTheDocument();
    });

    it('starts a chapter reached from the one after it on its last page, whatever it was left on', () => {
        saveProgress('One Piece|2', 1);
        show({ entry: 'end' });
        expect(screen.getByText('3 / 3')).toBeInTheDocument();
    });

    it('starts where the chapter was left when it was not reached by scrolling', () => {
        saveProgress('One Piece|2', 1);
        show();
        expect(screen.getByText('2 / 3')).toBeInTheDocument();
    });

    it('brings a chapter reached from the one after it to the end of its last page, not to the top of it', () => {
        const bring = vi.fn();
        Element.prototype.scrollIntoView = bring;
        show({ entry: 'end' });
        expect(bring).toHaveBeenCalledWith({ block: 'end' });
        bring.mockClear();
        act(() => {
            useMangaStore.setState({ reader: { ...useMangaStore.getState().reader, entry: undefined, resume: true } });
        });
        delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    });

    it('puts the first page just under the bar when a chapter starts, the zone above it out of view', () => {
        show();
        expect(area.scrollTop).toBe(678 - (112 + 90 + 8));
    });

    it('does not move the page of a chapter that is brought to a page it was left on', () => {
        const bring = vi.fn();
        Element.prototype.scrollIntoView = bring;
        saveProgress('One Piece|2', 2);
        show();
        expect(area.scrollTop).toBe(0);
        expect(bring).toHaveBeenCalledWith(undefined);
        delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    });

    it('has the switch in the settings, on, and keeps it when it is turned off, which takes the bar and the hint out of the zones', async () => {
        const user = userEvent.setup();
        show();
        await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
        const toggle = screen.getByRole('switch', { name: 'Switch chapter automatically' });
        expect(toggle).toBeChecked();
        expect(screen.getByText('In scroll modes, going through the zone at the end (or the start) opens the next (or previous) chapter. In single page mode, advancing (or going back) again on the transition screen does the same. Off: only the button in the zone does.')).toBeInTheDocument();
        expect(within(screen.getByTestId('reader-zone-end')).getByRole('progressbar')).toBeInTheDocument();
        await user.click(toggle);
        expect(toggle).not.toBeChecked();
        expect(JSON.parse(window.localStorage.getItem(PREFS_KEY) ?? '{}')).toMatchObject({ chapterSwitch: false });
        expect(within(screen.getByTestId('reader-zone-end')).queryByRole('progressbar')).not.toBeInTheDocument();
        expect(within(screen.getByTestId('reader-zone-end')).getByRole('button', { name: 'GO TO THE NEXT CHAPTER' })).toBeInTheDocument();
    });

    it('goes back to where the chapter starts, not to the zone above it, with the button at the corner', async () => {
        const user = userEvent.setup();
        show();
        const start = area.scrollTop;
        expect(screen.queryByRole('button', { name: 'Back to the top' })).not.toBeInTheDocument();
        area.scrollTop = start + 900;
        fireEvent.scroll(area);
        await user.click(await screen.findByRole('button', { name: 'Back to the top' }));
        runFrames(0);
        runFrames(10_000);
        expect(area.scrollTop).toBe(start);
    });

    it('shows the button at the corner only after the chapter was scrolled, not at its start', async () => {
        show();
        expect(screen.queryByRole('button', { name: 'Back to the top' })).not.toBeInTheDocument();
        area.scrollTop = area.scrollTop + 300;
        fireEvent.scroll(area);
        expect(screen.queryByRole('button', { name: 'Back to the top' })).not.toBeInTheDocument();
        area.scrollTop = area.scrollTop + 200;
        fireEvent.scroll(area);
        expect(await screen.findByRole('button', { name: 'Back to the top' })).toBeInTheDocument();
    });

    it('keeps the progress bar to the pages, not to the zones', () => {
        show();
        const bar = screen.getByRole('progressbar', { name: 'Reading progress' });
        expect(bar).toHaveAttribute('aria-valuenow', '0');
    });
});


describe('MangaReader fullscreen', () => {
    let fake: FakeFullscreen;

    beforeEach(() => {
        fake = installFakeFullscreen();
    });

    afterEach(() => {
        fake.restore();
    });

    async function renderInMode(mode: 'single' | 'vertical' | 'webtoon'): Promise<HTMLElement> {
        const user = userEvent.setup();
        open();
        const { container } = render(
            <main className="app__main">
                <MangaReader />
            </main>
        );
        if (mode !== 'single') {
            await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
            await user.selectOptions(screen.getByLabelText('Reading mode'), mode);
            await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
        }
        return container.querySelector('.app__main') as HTMLElement;
    }

    it.each(['vertical', 'webtoon'] as const)('puts the area that scrolls the pages in fullscreen with a double click on them, and takes it out with another (%s)', async (mode) => {
        const main = await renderInMode(mode);
        const scroll = screen.getByTestId('reader-scroll');
        expect(scroll).toHaveAttribute('data-fullscreen', 'false');
        fireEvent.doubleClick(screen.getAllByRole('img')[1]!);
        expect(fake.requests).toEqual([main]);
        expect(scroll).toHaveAttribute('data-fullscreen', 'true');
        fireEvent.doubleClick(scroll);
        expect(fake.exits()).toBe(1);
        expect(scroll).toHaveAttribute('data-fullscreen', 'false');
    });

    it('puts the reader in fullscreen with a double click in the strip in the middle, one page at a time, and takes it out with another', async () => {
        const main = await renderInMode('single');
        const stage = stageOf200();
        fireEvent.doubleClick(stage, { clientX: 100 });
        expect(fake.requests).toEqual([main]);
        fireEvent.doubleClick(stage, { clientX: 90 });
        expect(fake.exits()).toBe(1);
    });

    it('does nothing with a double click on the sides, one page at a time, where a click turns the page', async () => {
        await renderInMode('single');
        const stage = stageOf200();
        [10, 50, 150, 190].forEach((clientX) => {
            fireEvent.doubleClick(stage, { clientX });
        });
        expect(fake.requests).toEqual([]);
    });

    it('puts the reader in fullscreen with a double click in the strip in the middle with two pages, and not beside it, where the pages are', async () => {
        saveReaderPrefs({ ...loadReaderPrefs(), twoPages: true });
        const main = await renderInMode('single');
        const stage = stageOf200();
        [10, 60, 140, 190].forEach((clientX) => {
            fireEvent.doubleClick(stage, { clientX });
        });
        expect(fake.requests).toEqual([]);
        fireEvent.doubleClick(stage, { clientX: 100 });
        expect(fake.requests).toEqual([main]);
    });

    it('does not turn the page with a click in the strip in the middle', async () => {
        await renderInMode('single');
        const stage = stageOf200();
        [80, 100, 120].forEach((clientX) => {
            fireEvent.click(stage, { clientX });
        });
        expect(shownPage()).toBe(PAGES[0]);
    });

    it('does nothing with a double click on a button of a page that did not load, in the strip in the middle too', async () => {
        await renderInMode('single');
        const stage = stageOf200();
        fireEvent.error(screen.getByRole('img'));
        fireEvent.doubleClick(screen.getByRole('button', { name: 'TRY AGAIN' }), { clientX: 100 });
        expect(stage).toBeInTheDocument();
        expect(fake.requests).toEqual([]);
    });

    it('does nothing with a double click on a button of a page that did not load', async () => {
        await renderInMode('vertical');
        fireEvent.error(screen.getAllByRole('img')[0]!);
        fireEvent.doubleClick(screen.getByRole('button', { name: 'TRY AGAIN' }));
        expect(fake.requests).toEqual([]);
    });

    it('leaves the fullscreen with Escape and keeps the reader open; Escape out of fullscreen closes it', async () => {
        await renderInMode('vertical');
        fireEvent.doubleClick(screen.getByTestId('reader-scroll'));
        act(() => {
            fireEvent.keyDown(window, { key: 'Escape' });
        });
        expect(fake.exits()).toBe(1);
        expect(useMangaStore.getState().reader.status).toBe('ready');
        vi.useFakeTimers();
        try {
            vi.advanceTimersByTime(600);
            act(() => {
                fireEvent.keyDown(window, { key: 'Escape' });
            });
        } finally {
            vi.useRealTimers();
        }
        expect(useMangaStore.getState().reader.status).toBe('closed');
    });

    it('keeps the reader open on the Escape with which the window itself left the fullscreen', async () => {
        await renderInMode('vertical');
        fireEvent.doubleClick(screen.getByTestId('reader-scroll'));
        act(() => {
            fake.end();
        });
        act(() => {
            fireEvent.keyDown(window, { key: 'Escape' });
        });
        expect(useMangaStore.getState().reader.status).toBe('ready');
        expect(fake.exits()).toBe(0);
    });

    it('stays in fullscreen while another chapter loads, when it fails to, and once it is there', async () => {
        await renderInMode('webtoon');
        fireEvent.doubleClick(screen.getByTestId('reader-scroll'));
        act(() => {
            open({ status: 'loading', index: 2, pages: [] });
        });
        expect(screen.getByTestId('reader-loading')).toBeInTheDocument();
        act(() => {
            open({ status: 'error', index: 2, pages: [], error: { code: 'UNKNOWN', message: 'boom' } });
        });
        act(() => {
            open({ status: 'ready', index: 2 });
        });
        expect(fake.exits()).toBe(0);
        expect(fake.current()).not.toBeNull();
        expect(screen.getByTestId('reader-scroll')).toHaveAttribute('data-fullscreen', 'true');
    });

    it('stays in fullscreen when the mode changes, and leaves it when the reader closes', async () => {
        const user = userEvent.setup();
        await renderInMode('vertical');
        fireEvent.doubleClick(screen.getByTestId('reader-scroll'));
        await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
        await user.selectOptions(screen.getByLabelText('Reading mode'), 'single');
        expect(fake.exits()).toBe(0);
        expect(fake.current()).not.toBeNull();
        await user.selectOptions(screen.getByLabelText('Reading mode'), 'webtoon');
        expect(fake.exits()).toBe(0);
        expect(screen.getByTestId('reader-scroll')).toHaveAttribute('data-fullscreen', 'true');
        await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
        await user.click(screen.getByRole('button', { name: '← CLOSE' }));
        expect(fake.exits()).toBe(1);
        expect(fake.current()).toBeNull();
    });

    describe('the bar in fullscreen', () => {
        afterEach(() => {
            vi.useRealTimers();
        });

        it('keeps the bar visible outside of fullscreen even after 5 seconds', async () => {
            const main = await renderInMode('vertical');
            vi.useFakeTimers();
            const bar = main.querySelector('.reader__bar') as HTMLElement;
            expect(bar).toHaveAttribute('data-hidden', 'false');
            act(() => {
                vi.advanceTimersByTime(10000);
            });
            expect(bar).toHaveAttribute('data-hidden', 'false');
        });

        it('hides the bar after 5 seconds in fullscreen, shows it on hover, and hides it again 5 seconds after leaving', async () => {
            const main = await renderInMode('vertical');
            vi.useFakeTimers();
            const bar = main.querySelector('.reader__bar') as HTMLElement;
            fireEvent.doubleClick(screen.getByTestId('reader-scroll'));
            expect(bar).toHaveAttribute('data-hidden', 'false');

            act(() => {
                vi.advanceTimersByTime(4999);
            });
            expect(bar).toHaveAttribute('data-hidden', 'false');
            act(() => {
                vi.advanceTimersByTime(1);
            });
            expect(bar).toHaveAttribute('data-hidden', 'true');

            fireEvent.mouseMove(main, { clientY: 300 });
            expect(bar).toHaveAttribute('data-hidden', 'true');

            fireEvent.mouseMove(main, { clientY: 20 });
            expect(bar).toHaveAttribute('data-hidden', 'false');
            act(() => {
                vi.advanceTimersByTime(10000);
            });
            expect(bar).toHaveAttribute('data-hidden', 'false');

            fireEvent.mouseMove(main, { clientY: 300 });
            act(() => {
                vi.advanceTimersByTime(4999);
            });
            expect(bar).toHaveAttribute('data-hidden', 'false');
            act(() => {
                vi.advanceTimersByTime(1);
            });
            expect(bar).toHaveAttribute('data-hidden', 'true');
        });

        it('keeps the bar visible while reader settings are open and hides it 5 seconds after they close', async () => {
            const main = await renderInMode('vertical');
            vi.useFakeTimers();
            const bar = main.querySelector('.reader__bar') as HTMLElement;
            fireEvent.doubleClick(screen.getByTestId('reader-scroll'));
            fireEvent.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
            act(() => {
                vi.advanceTimersByTime(10000);
            });
            expect(bar).toHaveAttribute('data-hidden', 'false');

            fireEvent.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
            act(() => {
                vi.advanceTimersByTime(4999);
            });
            expect(bar).toHaveAttribute('data-hidden', 'false');
            act(() => {
                vi.advanceTimersByTime(1);
            });
            expect(bar).toHaveAttribute('data-hidden', 'true');
        });

        it('shows the bar again immediately when leaving fullscreen', async () => {
            const main = await renderInMode('single');
            vi.useFakeTimers();
            const bar = main.querySelector('.reader__bar') as HTMLElement;
            const stage = stageOf200();
            fireEvent.doubleClick(stage, { clientX: 100 });
            act(() => {
                vi.advanceTimersByTime(5000);
            });
            expect(bar).toHaveAttribute('data-hidden', 'true');

            fireEvent.doubleClick(stage, { clientX: 100 });
            expect(bar).toHaveAttribute('data-hidden', 'false');
        });

        it('keeps the bar visible while hovering inside the settings panel and hides it 5 seconds after clicking outside', async () => {
            const main = await renderInMode('vertical');
            vi.useFakeTimers();
            const bar = main.querySelector('.reader__bar') as HTMLElement;
            fireEvent.doubleClick(screen.getByTestId('reader-scroll'));
            fireEvent.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
            const panel = main.querySelector('.reader__settings') as HTMLElement;
            fireEvent.mouseMove(panel, { clientY: 260 });
            act(() => {
                vi.advanceTimersByTime(10000);
            });
            expect(bar).toHaveAttribute('data-hidden', 'false');

            fireEvent.mouseMove(main, { clientY: 400 });
            fireEvent.click(screen.getByTestId('reader-scroll'));
            expect(main.querySelector('.reader__settings')).toBeNull();
            act(() => {
                vi.advanceTimersByTime(4999);
            });
            expect(bar).toHaveAttribute('data-hidden', 'false');
            act(() => {
                vi.advanceTimersByTime(1);
            });
            expect(bar).toHaveAttribute('data-hidden', 'true');
        });

        it('keeps auto-hiding the bar across chapter changes and mode switches in fullscreen', async () => {
            const main = await renderInMode('vertical');
            vi.useFakeTimers();
            const bar = main.querySelector('.reader__bar') as HTMLElement;
            fireEvent.doubleClick(screen.getByTestId('reader-scroll'));
            act(() => {
                open({ status: 'loading', index: 2, pages: [] });
            });
            act(() => {
                open({ status: 'ready', index: 2 });
            });
            act(() => {
                vi.advanceTimersByTime(5000);
            });
            expect(bar).toHaveAttribute('data-hidden', 'true');

            fireEvent.mouseMove(main, { clientY: 16 });
            expect(bar).toHaveAttribute('data-hidden', 'false');
            fireEvent.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
            fireEvent.change(screen.getByLabelText('Reading mode'), { target: { value: 'single' } });
            fireEvent.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
            fireEvent.mouseMove(main, { clientY: 400 });
            act(() => {
                vi.advanceTimersByTime(5000);
            });
            expect(bar).toHaveAttribute('data-hidden', 'true');
        });
    });

    describe('the cursor in fullscreen', () => {
        function requireElement(parent: ParentNode, selector: string): HTMLElement {
            const element = parent.querySelector(selector);
            if (!(element instanceof HTMLElement)) {
                throw new Error(`Expected element matching ${selector}`);
            }
            return element;
        }

        function readerElement(): HTMLElement {
            return screen.getByRole('region', { name: 'Reader' });
        }

        afterEach(() => {
            vi.useRealTimers();
        });

        it('keeps the cursor visible outside of fullscreen even after 5 seconds', async () => {
            await renderInMode('vertical');
            vi.useFakeTimers();
            const readerSection = readerElement();
            expect(readerSection).toHaveAttribute('data-cursor-hidden', 'false');
            act(() => {
                vi.advanceTimersByTime(10000);
            });
            expect(readerSection).toHaveAttribute('data-cursor-hidden', 'false');
        });

        it('hides the cursor after 5 seconds in fullscreen, shows it again on any mouse movement on a child without showing the bar, and hides it after another 5 seconds', async () => {
            const main = await renderInMode('vertical');
            vi.useFakeTimers();
            const readerSection = readerElement();
            const bar = requireElement(main, '.reader__bar');
            const scroll = screen.getByTestId('reader-scroll');
            fireEvent.doubleClick(scroll);
            expect(readerSection).toHaveAttribute('data-cursor-hidden', 'false');

            act(() => {
                vi.advanceTimersByTime(4999);
            });
            expect(readerSection).toHaveAttribute('data-cursor-hidden', 'false');
            act(() => {
                vi.advanceTimersByTime(1);
            });
            expect(readerSection).toHaveAttribute('data-cursor-hidden', 'true');
            expect(bar).toHaveAttribute('data-hidden', 'true');

            fireEvent.mouseMove(scroll, { clientY: 300 });
            expect(readerSection).toHaveAttribute('data-cursor-hidden', 'false');
            expect(bar).toHaveAttribute('data-hidden', 'true');

            act(() => {
                vi.advanceTimersByTime(4999);
            });
            expect(readerSection).toHaveAttribute('data-cursor-hidden', 'false');
            act(() => {
                vi.advanceTimersByTime(1);
            });
            expect(readerSection).toHaveAttribute('data-cursor-hidden', 'true');
        });

        it('restarts the countdown on mouse movement anywhere inside the fullscreen area', async () => {
            await renderInMode('webtoon');
            vi.useFakeTimers();
            const readerSection = readerElement();
            const scroll = screen.getByTestId('reader-scroll');
            fireEvent.doubleClick(scroll);

            act(() => {
                vi.advanceTimersByTime(3000);
            });
            fireEvent.mouseMove(scroll, { clientY: 350 });
            act(() => {
                vi.advanceTimersByTime(3000);
            });
            expect(readerSection).toHaveAttribute('data-cursor-hidden', 'false');
            act(() => {
                vi.advanceTimersByTime(2000);
            });
            expect(readerSection).toHaveAttribute('data-cursor-hidden', 'true');
        });

        it('keeps the cursor visible while hovering the top bar and hides it 5 seconds after leaving the bar', async () => {
            const main = await renderInMode('vertical');
            vi.useFakeTimers();
            const readerSection = readerElement();
            const bar = requireElement(main, '.reader__bar');
            fireEvent.doubleClick(screen.getByTestId('reader-scroll'));
            fireEvent.mouseMove(bar, { clientY: 16 });
            act(() => {
                vi.advanceTimersByTime(10000);
            });
            expect(bar).toHaveAttribute('data-hidden', 'false');
            expect(readerSection).toHaveAttribute('data-cursor-hidden', 'false');

            fireEvent.mouseMove(main, { clientY: 300 });
            act(() => {
                vi.advanceTimersByTime(4999);
            });
            expect(readerSection).toHaveAttribute('data-cursor-hidden', 'false');
            act(() => {
                vi.advanceTimersByTime(1);
            });
            expect(readerSection).toHaveAttribute('data-cursor-hidden', 'true');
        });

        it('hides the cursor in single mode and shows it immediately when leaving fullscreen', async () => {
            await renderInMode('single');
            vi.useFakeTimers();
            const readerSection = readerElement();
            const stage = stageOf200();
            fireEvent.doubleClick(stage, { clientX: 100 });
            act(() => {
                vi.advanceTimersByTime(5000);
            });
            expect(readerSection).toHaveAttribute('data-cursor-hidden', 'true');

            fireEvent.doubleClick(stage, { clientX: 100 });
            expect(readerSection).toHaveAttribute('data-cursor-hidden', 'false');
        });

        it('keeps the cursor visible while reader settings are open and waits a fresh 5 seconds after they close', async () => {
            await renderInMode('vertical');
            vi.useFakeTimers();
            const readerSection = readerElement();
            fireEvent.doubleClick(screen.getByTestId('reader-scroll'));
            act(() => {
                vi.advanceTimersByTime(5000);
            });
            expect(readerSection).toHaveAttribute('data-cursor-hidden', 'true');

            fireEvent.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
            expect(readerSection).toHaveAttribute('data-cursor-hidden', 'false');
            act(() => {
                vi.advanceTimersByTime(10000);
            });
            expect(readerSection).toHaveAttribute('data-cursor-hidden', 'false');

            fireEvent.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
            act(() => {
                vi.advanceTimersByTime(4999);
            });
            expect(readerSection).toHaveAttribute('data-cursor-hidden', 'false');
            act(() => {
                vi.advanceTimersByTime(1);
            });
            expect(readerSection).toHaveAttribute('data-cursor-hidden', 'true');
        });

        it('keeps the cursor visible while the page picker is open and waits a fresh 5 seconds after closing it with Escape', async () => {
            const main = await renderInMode('vertical');
            vi.useFakeTimers();
            const readerSection = readerElement();
            const pageButton = requireElement(main, '.reader__page');
            fireEvent.doubleClick(screen.getByTestId('reader-scroll'));
            act(() => {
                vi.advanceTimersByTime(5000);
            });
            expect(readerSection).toHaveAttribute('data-cursor-hidden', 'true');

            fireEvent.click(pageButton);
            expect(readerSection).toHaveAttribute('data-cursor-hidden', 'false');
            act(() => {
                vi.advanceTimersByTime(10000);
            });
            expect(readerSection).toHaveAttribute('data-cursor-hidden', 'false');

            fireEvent.keyDown(window, { key: 'Escape' });
            expect(pageButton).toHaveAttribute('aria-expanded', 'false');
            act(() => {
                vi.advanceTimersByTime(4999);
            });
            expect(readerSection).toHaveAttribute('data-cursor-hidden', 'false');
            act(() => {
                vi.advanceTimersByTime(1);
            });
            expect(readerSection).toHaveAttribute('data-cursor-hidden', 'true');
        });

        it('keeps the cursor visible while the storage full dialog is open and waits a fresh 5 seconds after dismissing it', async () => {
            await renderInMode('vertical');
            vi.useFakeTimers();
            const readerSection = readerElement();
            fireEvent.doubleClick(screen.getByTestId('reader-scroll'));
            act(() => {
                vi.advanceTimersByTime(5000);
            });
            expect(readerSection).toHaveAttribute('data-cursor-hidden', 'true');

            act(() => {
                useStorageStore.setState({
                    storageFull: {
                        section: 'manga',
                        volumeId: null,
                        volumeLabel: 'Library',
                        freeBytes: 100,
                        requiredBytes: 1000
                    }
                });
            });
            expect(readerSection).toHaveAttribute('data-cursor-hidden', 'false');
            act(() => {
                vi.advanceTimersByTime(10000);
            });
            expect(readerSection).toHaveAttribute('data-cursor-hidden', 'false');

            act(() => {
                useStorageStore.setState({ storageFull: null });
            });
            act(() => {
                vi.advanceTimersByTime(4999);
            });
            expect(readerSection).toHaveAttribute('data-cursor-hidden', 'false');
            act(() => {
                vi.advanceTimersByTime(1);
            });
            expect(readerSection).toHaveAttribute('data-cursor-hidden', 'true');
        });

        it('keeps auto-hiding the cursor across chapter changes and mode switches in fullscreen', async () => {
            const main = await renderInMode('vertical');
            vi.useFakeTimers();
            const readerSection = readerElement();
            const bar = requireElement(main, '.reader__bar');
            fireEvent.doubleClick(screen.getByTestId('reader-scroll'));
            act(() => {
                open({ status: 'loading', index: 2, pages: [] });
            });
            act(() => {
                open({ status: 'ready', index: 2 });
            });
            act(() => {
                vi.advanceTimersByTime(5000);
            });
            expect(readerSection).toHaveAttribute('data-cursor-hidden', 'true');

            fireEvent.mouseMove(main, { clientY: 16 });
            expect(bar).toHaveAttribute('data-hidden', 'false');
            expect(readerSection).toHaveAttribute('data-cursor-hidden', 'false');
            fireEvent.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
            fireEvent.change(screen.getByLabelText('Reading mode'), { target: { value: 'single' } });
            fireEvent.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
            expect(screen.getByTestId('reader-stage')).toBeInTheDocument();
            fireEvent.mouseMove(main, { clientY: 300 });
            act(() => {
                vi.advanceTimersByTime(4999);
            });
            expect(readerSection).toHaveAttribute('data-cursor-hidden', 'false');
            act(() => {
                vi.advanceTimersByTime(1);
            });
            expect(readerSection).toHaveAttribute('data-cursor-hidden', 'true');
        });
    });

    describe('the reading spot', () => {
        let observers: { callback: ResizeObserverCallback; observed: Element[] }[];
        let width: number;

        class FakeResizeObserver {
            observed: Element[] = [];

            constructor(public callback: ResizeObserverCallback) {
                observers.push(this);
            }

            observe(element: Element): void {
                this.observed.push(element);
            }

            unobserve(): void {
                return undefined;
            }

            disconnect(): void {
                return undefined;
            }
        }

        function box(top: number, height: number): DOMRect {
            return { top, bottom: top + height, height, left: 0, right: width, width, x: 0, y: top, toJSON: () => { return {}; } };
        }

        function resize(): void {
            observers.forEach((observer) => {
                observer.callback([], {} as ResizeObserver);
            });
        }

        async function renderWithGeometry(mode: 'vertical' | 'webtoon'): Promise<HTMLElement> {
            const main = await renderInMode(mode);
            let scrolled = 0;
            Object.defineProperty(main, 'clientHeight', { configurable: true, value: 1000 });
            Object.defineProperty(main, 'scrollTop', {
                configurable: true,
                get: () => {
                    return scrolled;
                },
                set: (value: number) => {
                    scrolled = value;
                }
            });
            vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
                const page = (this as HTMLElement).dataset['page'];
                if (page !== undefined) {
                    return box(Number(page) * width * 1.5 - scrolled, width * 1.5);
                }
                if (this.classList.contains('reader__flow')) {
                    return box(-scrolled, width * 6);
                }
                return box(0, 0);
            });
            resize();
            return main;
        }

        beforeEach(() => {
            observers = [];
            width = 1000;
            vi.stubGlobal('ResizeObserver', FakeResizeObserver);
        });

        afterEach(() => {
            vi.restoreAllMocks();
            vi.unstubAllGlobals();
        });

        it.each(['vertical', 'webtoon'] as const)('watches the pages that scroll (%s)', async (mode) => {
            const main = await renderInMode(mode);
            const flow = main.querySelector('.reader__flow');
            expect(flow).not.toBeNull();
            expect(observers.flatMap((observer) => { return observer.observed; })).toContain(flow);
        });

        it('has no pages that scroll to watch one page at a time', async () => {
            const main = await renderInMode('single');
            expect(main.querySelector('.reader__flow')).toBeNull();
        });

        it.each(['vertical', 'webtoon'] as const)('brings back the page and the spot in it when the pages grow in fullscreen and shrink out of it (%s)', async (mode) => {
            const main = await renderWithGeometry(mode);
            main.scrollTop = 1750;
            fireEvent.scroll(main);
            fireEvent.doubleClick(screen.getByTestId('reader-scroll'));
            expect(fake.current()).toBe(main);
            width = 1200;
            resize();
            expect(main.scrollTop).toBe(2200);
            fireEvent.doubleClick(screen.getByTestId('reader-scroll'));
            expect(fake.current()).toBeNull();
            width = 1000;
            resize();
            expect(main.scrollTop).toBe(1750);
        });

        it.each(['vertical', 'webtoon'] as const)('brings back the page and the spot in it when the window changes the width of the pages (%s)', async (mode) => {
            const main = await renderWithGeometry(mode);
            main.scrollTop = 1750;
            fireEvent.scroll(main);
            width = 800;
            resize();
            expect(main.scrollTop).toBe(1300);
            expect(fake.current()).toBeNull();
        });
    });
});

describe('MangaReader: the pages turn', () => {
    it('says no way for the first page, and then which way each page was turned', () => {
        open();
        render(<MangaReader />);
        const stage = screen.getByTestId('reader-stage');
        expect(stage).not.toHaveAttribute('data-turn');
        expect(stage).toHaveAttribute('data-direction', 'ltr');
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(screen.getByTestId('reader-stage')).toHaveAttribute('data-turn', 'forward');
        fireEvent.keyDown(window, { key: 'ArrowLeft' });
        expect(screen.getByTestId('reader-stage')).toHaveAttribute('data-turn', 'back');
    });

    it('tells the style sheet the direction of the reading, so the pages come from the side the reading goes to', () => {
        saveReaderPrefs({ mode: 'single', direction: 'rtl', scale: 'width', autoScrollSpeed: 80, pageGap: 8, chapterSwitch: true, twoPages: false });
        open();
        render(<MangaReader />);
        expect(screen.getByTestId('reader-stage')).toHaveAttribute('data-direction', 'rtl');
        fireEvent.keyDown(window, { key: 'ArrowLeft' });
        expect(screen.getByTestId('reader-stage')).toHaveAttribute('data-turn', 'forward');
    });

    it('keeps the same element for the number of the page and only changes its text, since it has no flip to start again', () => {
        open();
        render(<MangaReader />);
        const before = document.querySelector('.reader__page-text') as HTMLElement;
        expect(before).toHaveTextContent('1 / 3');
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        const after = document.querySelector('.reader__page-text') as HTMLElement;
        expect(after).toHaveTextContent('2 / 3');
        expect(after).toBe(before);
    });
});

describe('MangaReader: the sound of a page', () => {
    it('plays a soft note for each page turned, and none for the first page', () => {
        open();
        render(<MangaReader />);
        expect(playUiSoundMock).not.toHaveBeenCalled();
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(playUiSoundMock.mock.calls).toEqual([['page'], ['page']]);
    });

    it('is quiet while the sounds are off', () => {
        useUiPrefsStore.setState({ sounds: false });
        open();
        render(<MangaReader />);
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(playUiSoundMock).not.toHaveBeenCalled();
    });

    it('plays nothing in the scroll, where pages are not turned', () => {
        saveReaderPrefs({ mode: 'vertical', direction: 'ltr', scale: 'width', autoScrollSpeed: 80, pageGap: 8, chapterSwitch: true, twoPages: false });
        open();
        render(<MangaReader />);
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(playUiSoundMock).not.toHaveBeenCalled();
    });
});

describe('MangaReader: a chapter read to its end', () => {
    function stamp(): HTMLElement | null {
        return screen.queryByTestId('reader-complete');
    }

    it('is stamped and celebrated when its last page is reached by turning the pages, once', () => {
        open();
        render(<MangaReader />);
        expect(stamp()).toBeNull();
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(stamp()).toBeNull();
        expect(useFxStore.getState().celebrations).toBe(0);
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(stamp()).toHaveTextContent('CHAPTER COMPLETE');
        expect(stamp()).toHaveAttribute('role', 'status');
        expect(stamp()).toHaveClass('reader__complete');
        expect(useFxStore.getState().celebrations).toBe(1);
        fireEvent.keyDown(window, { key: 'ArrowLeft' });
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(useFxStore.getState().celebrations).toBe(1);
    });

    it('is not celebrated when the user comes back into it from the chapter after it, which starts on its last page', () => {
        open({ entry: 'end' });
        render(<MangaReader />);
        expect(screen.getByText('3 / 3')).toBeInTheDocument();
        expect(stamp()).toBeNull();
        expect(useFxStore.getState().celebrations).toBe(0);
    });

    it('is not celebrated just by being opened on its first page', () => {
        open();
        render(<MangaReader />);
        expect(useFxStore.getState().celebrations).toBe(0);
    });

    it('is stamped and celebrated once when advancing past a single-page chapter', () => {
        open({ pages: [PAGES[0]!] });
        const { unmount } = render(<MangaReader />);
        expect(screen.getByText('1 / 1')).toBeInTheDocument();
        expect(stamp()).toBeNull();
        expect(useFxStore.getState().celebrations).toBe(0);
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(screen.getByTestId('reader-zone-end')).toBeInTheDocument();
        expect(stamp()).toHaveTextContent('CHAPTER COMPLETE');
        expect(useFxStore.getState().celebrations).toBe(1);
        fireEvent.keyDown(window, { key: 'ArrowLeft' });
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(useFxStore.getState().celebrations).toBe(1);
        unmount();
        useFxStore.setState({ celebrations: 0 });
        open({ pages: [PAGES[0]!], entry: 'end' });
        render(<MangaReader />);
        fireEvent.keyDown(window, { key: 'ArrowRight' });
        expect(screen.getByTestId('reader-zone-end')).toBeInTheDocument();
        expect(stamp()).toBeNull();
        expect(useFxStore.getState().celebrations).toBe(0);
    });
});

describe('MangaReader: the scroll shows what it does', () => {
    let area: HTMLElement;
    let frames: Array<(time: number) => void> = [];

    beforeEach(() => {
        frames = [];
        vi.stubGlobal('requestAnimationFrame', (callback: (time: number) => void) => {
            frames.push(callback);
            return frames.length;
        });
        vi.stubGlobal('cancelAnimationFrame', () => {
            return undefined;
        });
        area = document.createElement('div');
        area.className = 'app__main';
        Object.defineProperty(area, 'clientHeight', { value: 500, configurable: true });
        Object.defineProperty(area, 'scrollHeight', { value: 5000, configurable: true });
        area.scrollTo = vi.fn() as unknown as typeof area.scrollTo;
        document.body.appendChild(area);
        saveReaderPrefs({ mode: 'vertical', direction: 'ltr', scale: 'width', autoScrollSpeed: 120, pageGap: 8, chapterSwitch: true, twoPages: false });
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        area.remove();
    });

    it('runs chevrons down the button of the auto scroll, with the speed, while it goes', async () => {
        const user = userEvent.setup();
        open();
        render(<MangaReader />, { container: area.appendChild(document.createElement('div')) });
        expect(screen.queryByTestId('reader-auto-flow')).toBeNull();
        await user.click(screen.getByRole('button', { name: 'AUTO SCROLL' }));
        const flow = screen.getByTestId('reader-auto-flow');
        expect(flow).toHaveAttribute('aria-hidden', 'true');
        expect(flow.querySelectorAll('span:not(.reader__auto-speed)')).toHaveLength(3);
        expect(flow.querySelector('.reader__auto-speed')).toHaveTextContent('120 px/s');
        expect(screen.getByRole('button', { name: 'STOP SCROLL' })).toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'STOP SCROLL' }));
        expect(screen.queryByTestId('reader-auto-flow')).toBeNull();
    });

    it('draws a ring around the button back to the top that fills as the chapter is read', async () => {
        open();
        render(<MangaReader />, { container: area.appendChild(document.createElement('div')) });
        area.scrollTop = 900;
        fireEvent.scroll(area);
        const button = await screen.findByRole('button', { name: 'Back to the top' });
        const ring = button.querySelector('svg.reader__top-ring') as SVGElement;
        expect(ring).toHaveAttribute('aria-hidden', 'true');
        expect(ring.querySelector('circle.reader__top-ring-track')).toHaveAttribute('r', '19');
        const fill = ring.querySelector('circle.reader__top-ring-fill') as SVGElement;
        expect(fill).toHaveAttribute('stroke-dasharray', '100');
        expect(fill).toHaveAttribute('stroke-dashoffset');
        const offset = Number(fill.getAttribute('stroke-dashoffset'));
        expect(offset).toBeGreaterThanOrEqual(0);
        expect(offset).toBeLessThanOrEqual(100);
    });
});

describe('MangaReader: the page a chapter was brought to', () => {
    it('glows when its picture arrives, and only that one', () => {
        saveReaderPrefs({ mode: 'vertical', direction: 'ltr', scale: 'width', autoScrollSpeed: 80, pageGap: 8, chapterSwitch: true, twoPages: false });
        saveProgress(progressKey('One Piece', 2), 2);
        open();
        render(<MangaReader />);
        const images = Array.from(document.querySelectorAll('img.reader__img'));
        images.forEach((image) => {
            fireEvent.load(image);
        });
        expect(
            Array.from(document.querySelectorAll('img.reader__img')).map((image) => {
                return image.classList.contains('reader__img--restored');
            })
        ).toEqual([false, false, true]);
    });

    it('is nothing special when the chapter starts at its first page', () => {
        saveReaderPrefs({ mode: 'vertical', direction: 'ltr', scale: 'width', autoScrollSpeed: 80, pageGap: 8, chapterSwitch: true, twoPages: false });
        open();
        render(<MangaReader />);
        document.querySelectorAll('img.reader__img').forEach((image) => {
            fireEvent.load(image);
        });
        expect(document.querySelectorAll('.reader__img--restored')).toHaveLength(0);
    });
});

describe('MangaReader the settings close with a click outside them', () => {
    async function openSettings(): Promise<ReturnType<typeof userEvent.setup>> {
        const user = userEvent.setup();
        await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
        expect(screen.getByLabelText('Reading mode')).toBeInTheDocument();
        return user;
    }

    it('closes them with a click on the pages, and the click does not turn the page', async () => {
        open();
        render(<MangaReader />);
        await openSettings();
        const stage = stageOf200();
        fireEvent.click(stage, { clientX: 190 });
        expect(screen.queryByLabelText('Reading mode')).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'READER SETTINGS' })).toHaveAttribute('aria-expanded', 'false');
        expect(shownPage()).toBe(PAGES[0]);
        fireEvent.click(stage, { clientX: 190 });
        expect(shownPage()).toBe(PAGES[1]);
    });

    it('closes them with a click on the title of the bar, and on anything else outside', async () => {
        open();
        render(<MangaReader />);
        const user = await openSettings();
        await user.click(screen.getByText('One Piece · Chapter 2'));
        expect(screen.queryByLabelText('Reading mode')).not.toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
        expect(screen.getByLabelText('Reading mode')).toBeInTheDocument();
        fireEvent.click(document.body);
        expect(screen.queryByLabelText('Reading mode')).not.toBeInTheDocument();
    });

    it('only closes them with a click on a button outside, which does not do what it says', async () => {
        open();
        render(<MangaReader />);
        const user = await openSettings();
        await user.click(screen.getByRole('button', { name: 'NEXT CHAPTER' }));
        expect(screen.queryByLabelText('Reading mode')).not.toBeInTheDocument();
        expect(mock.api.manga.readPages).not.toHaveBeenCalled();
        expect(useMangaStore.getState().reader.index).toBe(1);
        await user.click(screen.getByRole('button', { name: 'NEXT CHAPTER' }));
        expect(mock.api.manga.readPages).toHaveBeenCalledWith({ chapterRemoteId: 3, libraryChapterId: null });
    });

    it('keeps them open with a click inside them: on a field, on a choice, on a label', async () => {
        open();
        render(<MangaReader />);
        const user = await openSettings();
        await user.selectOptions(screen.getByLabelText('Page size'), 'height');
        await user.click(screen.getByLabelText('Reading mode'));
        await user.click(screen.getByText('Reading mode'));
        expect(screen.getByLabelText('Reading mode')).toBeInTheDocument();
        expect(screen.getByTestId('reader-stage')).toHaveClass('reader__stage--height');
    });

    it('closes them with the gear, as before, and with Escape without closing the reader', async () => {
        open();
        render(<MangaReader />);
        const user = await openSettings();
        await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
        expect(screen.queryByLabelText('Reading mode')).not.toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
        fireEvent.keyDown(window, { key: 'Escape' });
        expect(screen.queryByLabelText('Reading mode')).not.toBeInTheDocument();
        expect(useMangaStore.getState().reader.status).toBe('ready');
    });

    it('stops listening once they are closed: a click outside works as usual', async () => {
        open();
        render(<MangaReader />);
        const user = await openSettings();
        await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
        await user.click(screen.getByRole('button', { name: 'NEXT CHAPTER' }));
        expect(mock.api.manga.readPages).toHaveBeenCalledWith({ chapterRemoteId: 3, libraryChapterId: null });
    });
});

describe('MangaReader the pages loaded before they are needed', () => {
    function fakeImages(): { sources: string[]; decoded: string[]; restore: () => void } {
        const sources: string[] = [];
        const decoded: string[] = [];
        const original = window.Image;
        class FakeImage {
            private address = '';
            set src(value: string) {
                this.address = value;
                sources.push(value);
            }
            decode(): Promise<void> {
                decoded.push(this.address);
                return Promise.resolve();
            }
        }
        window.Image = FakeImage as unknown as typeof Image;
        return {
            sources,
            decoded,
            restore: () => {
                window.Image = original;
            }
        };
    }

    it('loads and decodes the three pages after the page on screen, and one more for each page turned, never twice', () => {
        const images = fakeImages();
        try {
            open({ pages: SIX_PAGES });
            render(<MangaReader />);
            expect(images.sources).toEqual([SIX_PAGES[1], SIX_PAGES[2], SIX_PAGES[3]]);
            expect(images.decoded).toEqual([SIX_PAGES[1], SIX_PAGES[2], SIX_PAGES[3]]);
            fireEvent.keyDown(window, { key: 'ArrowRight' });
            expect(images.sources).toEqual([SIX_PAGES[1], SIX_PAGES[2], SIX_PAGES[3], SIX_PAGES[4]]);
            fireEvent.keyDown(window, { key: 'ArrowRight' });
            fireEvent.keyDown(window, { key: 'ArrowRight' });
            expect(images.sources).toEqual([SIX_PAGES[1], SIX_PAGES[2], SIX_PAGES[3], SIX_PAGES[4], SIX_PAGES[5]]);
            fireEvent.keyDown(window, { key: 'ArrowLeft' });
            expect(images.sources).toHaveLength(5);
        } finally {
            images.restore();
        }
    });

    it('loads the three pages after the pair on screen with two pages side by side', () => {
        const images = fakeImages();
        try {
            twoPagesOn();
            open({ pages: SIX_PAGES });
            render(<MangaReader />);
            expect(images.sources).toEqual([SIX_PAGES[2], SIX_PAGES[3], SIX_PAGES[4]]);
            fireEvent.keyDown(window, { key: 'ArrowRight' });
            expect(images.sources).toEqual([SIX_PAGES[2], SIX_PAGES[3], SIX_PAGES[4], SIX_PAGES[5]]);
        } finally {
            images.restore();
        }
    });

    it('loads only the pages the chapter has', () => {
        const images = fakeImages();
        try {
            open({ pages: PAGES });
            render(<MangaReader />);
            expect(images.sources).toEqual([PAGES[1], PAGES[2]]);
            fireEvent.keyDown(window, { key: 'End' });
            expect(images.sources).toEqual([PAGES[1], PAGES[2]]);
        } finally {
            images.restore();
        }
    });

    it('loads nothing ahead in the scroll modes, where the pages are all on the page, and while the chapter loads', () => {
        const images = fakeImages();
        try {
            saveReaderPrefs({ ...loadReaderPrefs(), mode: 'vertical' });
            open({ pages: SIX_PAGES });
            const { rerender } = render(<MangaReader />);
            expect(images.sources).toEqual([]);
            saveReaderPrefs({ ...loadReaderPrefs(), mode: 'single' });
            open({ status: 'loading', pages: [] });
            rerender(<MangaReader />);
            expect(images.sources).toEqual([]);
        } finally {
            images.restore();
        }
    });

    it('does not break where the browser has no decode', () => {
        const images = fakeImages();
        try {
            (window.Image.prototype as { decode?: unknown }).decode = undefined;
            open({ pages: SIX_PAGES });
            render(<MangaReader />);
            expect(images.sources).toHaveLength(3);
            expect(images.decoded).toEqual([]);
        } finally {
            images.restore();
        }
    });

    it('forgets what it held when the chapter changes, so the same address is loaded again in the next one', () => {
        const images = fakeImages();
        try {
            open({ pages: SIX_PAGES });
            render(<MangaReader />);
            expect(images.sources).toHaveLength(3);
            act(() => {
                open({ pages: [...SIX_PAGES], index: 2 });
            });
            expect(images.sources).toHaveLength(6);
            expect(images.sources.slice(3)).toEqual([SIX_PAGES[1], SIX_PAGES[2], SIX_PAGES[3]]);
        } finally {
            images.restore();
        }
    });
});

describe('MangaReader each manga is read the way it was set', () => {
    async function setMode(user: ReturnType<typeof userEvent.setup>, mode: string): Promise<void> {
        await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
        await user.selectOptions(screen.getByLabelText('Reading mode'), mode);
        await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
    }

    it('keeps a manga as webtoon when another one is changed to one page at a time', async () => {
        const user = userEvent.setup();
        open({ mangaTitle: 'One Piece' });
        render(<MangaReader />);
        await setMode(user, 'webtoon');
        expect(screen.getByTestId('reader-scroll')).toHaveClass('reader__scroll--webtoon');
        act(() => {
            open({ mangaTitle: 'Naruto' });
        });
        await setMode(user, 'single');
        expect(screen.getByTestId('reader-stage')).toBeInTheDocument();
        act(() => {
            open({ mangaTitle: 'One Piece' });
        });
        expect(screen.getByTestId('reader-scroll')).toHaveClass('reader__scroll--webtoon');
        expect(screen.queryByTestId('reader-stage')).not.toBeInTheDocument();
        act(() => {
            open({ mangaTitle: 'Naruto' });
        });
        expect(screen.getByTestId('reader-stage')).toBeInTheDocument();
        expect(screen.queryByTestId('reader-scroll')).not.toBeInTheDocument();
    });

    it('keeps every setting of a manga: the direction, the size and two pages', async () => {
        const user = userEvent.setup();
        open({ mangaTitle: 'One Piece', pages: SIX_PAGES });
        render(<MangaReader />);
        await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
        await user.selectOptions(screen.getByLabelText('Reading direction'), 'rtl');
        await user.selectOptions(screen.getByLabelText('Page size'), 'height');
        await user.click(screen.getByRole('switch', { name: 'Two pages side by side' }));
        await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
        act(() => {
            open({ mangaTitle: 'Naruto', pages: SIX_PAGES });
        });
        await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
        await user.selectOptions(screen.getByLabelText('Reading direction'), 'ltr');
        await user.selectOptions(screen.getByLabelText('Page size'), 'width');
        await user.click(screen.getByRole('switch', { name: 'Two pages side by side' }));
        await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
        expect(screen.queryByTestId('reader-spread')).not.toBeInTheDocument();
        act(() => {
            open({ mangaTitle: 'One Piece', pages: SIX_PAGES });
        });
        expect(screen.getByTestId('reader-spread')).toHaveAttribute('data-direction', 'rtl');
        expect(screen.getByTestId('reader-stage')).toHaveClass('reader__stage--height');
        expect(loadReaderPrefs('One Piece')).toEqual({ mode: 'single', direction: 'rtl', scale: 'height', autoScrollSpeed: 80, pageGap: 8, chapterSwitch: true, twoPages: true });
        expect(loadReaderPrefs('Naruto')).toEqual({ mode: 'single', direction: 'ltr', scale: 'width', autoScrollSpeed: 80, pageGap: 8, chapterSwitch: true, twoPages: false });
    });

    it('starts a manga that was never set with what was chosen last, and reads again the preferences of each manga when the reader is opened again', async () => {
        const user = userEvent.setup();
        saveReaderPrefs({ ...loadReaderPrefs(), mode: 'vertical' });
        open({ mangaTitle: 'Bleach' });
        const { rerender } = render(<MangaReader />);
        expect(screen.getByTestId('reader-scroll')).toBeInTheDocument();
        await setMode(user, 'single');
        act(() => {
            useMangaStore.getState().closeReader();
        });
        rerender(<MangaReader />);
        act(() => {
            open({ mangaTitle: 'Bleach' });
        });
        expect(screen.getByTestId('reader-stage')).toBeInTheDocument();
    });

    it('reads a manga with preferences it was given before this version as the ones kept for every manga', () => {
        window.localStorage.setItem(PREFS_KEY, JSON.stringify({ mode: 'webtoon', direction: 'rtl' }));
        open({ mangaTitle: 'Old Manga' });
        render(<MangaReader />);
        expect(screen.getByTestId('reader-scroll')).toHaveClass('reader__scroll--webtoon');
        expect(loadReaderPrefs('Old Manga').direction).toBe('rtl');
    });
});

describe('MangaReader the translation of the chapter', () => {
    const LOCAL = ['pullwave-manga://page/8/0', 'pullwave-manga://page/8/1'];
    const TRANSLATED = 'pullwave-manga://translation/8/English/0?v=5';

    function openTranslated(pages = [{ index: 0, savedAt: 5 }]): void {
        useMangaStore.setState({ translations: [{ chapterId: 8, language: 'English', pages, complete: true }] });
        open({ pages: LOCAL, local: true });
    }

    it('draws the translation over the original page, and goes back and forth between them', async () => {
        const user = userEvent.setup();
        openTranslated();
        render(<MangaReader />);
        const picture = screen.getByRole('img');
        expect(picture).toHaveAttribute('src', TRANSLATED);
        expect(picture).toHaveClass('reader__img--translated');
        expect(picture.style.backgroundImage).toBe(`url("${LOCAL[0] as string}")`);
        await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
        await user.click(screen.getByRole('button', { name: 'SHOW ORIGINAL' }));
        expect(screen.getByRole('img')).toBe(picture);
        expect(picture).toHaveAttribute('src', LOCAL[0]);
        expect(picture).not.toHaveClass('reader__img--translated');
        expect(picture.style.backgroundImage).toBe('');
        await user.click(screen.getByRole('button', { name: 'SHOW TRANSLATION' }));
        expect(picture).toHaveAttribute('src', TRANSLATED);
    });

    it('shows the original of a page that has no translation', () => {
        openTranslated([{ index: 1, savedAt: 5 }]);
        render(<MangaReader />);
        expect(shownPage()).toBe(LOCAL[0]);
    });

    it('falls back to the original when the translated picture does not load', () => {
        openTranslated();
        render(<MangaReader />);
        fireEvent.error(screen.getByRole('img'));
        expect(shownPage()).toBe(LOCAL[0]);
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        fireEvent.error(screen.getByRole('img'));
        expect(screen.getByRole('alert')).toHaveTextContent('Page 1 could not be loaded.');
    });

    it('shows each page as soon as it is translated', () => {
        open({ pages: LOCAL, local: true });
        render(<MangaReader />);
        expect(shownPage()).toBe(LOCAL[0]);
        act(() => {
            useMangaStore.setState({ translations: [{ chapterId: 8, language: 'English', pages: [{ index: 0, savedAt: 5 }], complete: false }] });
        });
        expect(shownPage()).toBe(TRANSLATED);
    });

    it('places the translation controls inside reader settings and hides them when closed', async () => {
        const user = userEvent.setup();
        useMangaStore.setState({ translations: [{ chapterId: 8, language: 'English', pages: [{ index: 0, savedAt: 5 }], complete: false }] });
        open({ pages: LOCAL, local: true });
        render(<MangaReader />);
        expect(screen.queryByTestId('reader-translation')).not.toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
        const group = screen.getByTestId('reader-translation');
        expect(group.closest('.reader__settings')).not.toBeNull();
        expect(
            within(group)
                .getAllByRole('button')
                .map((button) => {
                    return button.textContent;
                })
        ).toEqual(['SHOW ORIGINAL', 'CONTINUE TRANSLATION']);
        expect(screen.queryByLabelText('Translation language')).not.toBeInTheDocument();
    });

    it('shows the translation progress pill in the bar while translating even when settings are closed', async () => {
        const user = userEvent.setup();
        useMangaStore.setState({
            translationJobs: [{ chapterId: 8, language: 'English', status: 'running', pagesDone: 3, pageCount: 10, kept: 0, download: null, reason: null }]
        });
        open({ pages: LOCAL, local: true });
        render(<MangaReader />);
        const progress = screen.getByTestId('reader-translation-progress');
        expect(progress.closest('.reader__settings')).toBeNull();
        expect(within(progress).getByRole('progressbar')).toHaveTextContent('3 of 10 pages');
        await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
        expect(screen.getAllByRole('progressbar', { name: /Chapter 2/ })).toHaveLength(1);
    });

    it('shows an available translation in another language while keeping TRANSLATE on the target language', async () => {
        const user = userEvent.setup();
        useMangaStore.setState({
            translations: [{ chapterId: 8, language: 'Portuguese (Brazil)', pages: [{ index: 0, savedAt: 5 }], complete: false }]
        });
        open({ pages: LOCAL, local: true });
        render(<MangaReader />);
        expect(screen.getByRole('img')).toHaveAttribute('src', 'pullwave-manga://translation/8/Portuguese%20(Brazil)/0?v=5');
        await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
        expect(screen.getByRole('button', { name: 'SHOW ORIGINAL' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'TRANSLATE: Chapter 2' })).toBeInTheDocument();
        expect(screen.queryByLabelText('Translation language')).not.toBeInTheDocument();
    });

    it('lets the user switch between multiple available translation languages inside reader settings and re-enables display', async () => {
        const user = userEvent.setup();
        useMangaStore.setState({
            translations: [
                { chapterId: 8, language: 'Portuguese (Brazil)', pages: [{ index: 0, savedAt: 10 }], complete: false },
                { chapterId: 8, language: 'English', pages: [{ index: 0, savedAt: 5 }], complete: true }
            ]
        });
        open({ pages: LOCAL, local: true });
        render(<MangaReader />);
        expect(screen.getByRole('img')).toHaveAttribute('src', 'pullwave-manga://translation/8/English/0?v=5');
        await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
        await user.click(screen.getByRole('button', { name: 'SHOW ORIGINAL' }));
        expect(screen.getByRole('img')).toHaveAttribute('src', LOCAL[0]);
        const selector = screen.getByLabelText('Translation language');
        expect(selector).toHaveValue('English');
        expect(
            within(selector)
                .getAllByRole('option')
                .map((option) => {
                    return option.textContent;
                })
        ).toEqual(['English', 'Portuguese (Brazil)']);
        await user.selectOptions(selector, 'Portuguese (Brazil)');
        expect(screen.getByRole('img')).toHaveAttribute('src', 'pullwave-manga://translation/8/Portuguese%20(Brazil)/0?v=10');
        expect(screen.getByRole('button', { name: 'SHOW ORIGINAL' })).toBeInTheDocument();
    });

    it('keeps reader settings open when dismissing the translate confirm dialog via backdrop click', async () => {
        const user = userEvent.setup();
        open({ pages: LOCAL, local: true });
        render(<MangaReader />);
        await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
        await user.click(screen.getByRole('button', { name: 'TRANSLATE: Chapter 2' }));
        const dialog = screen.getByRole('dialog');
        const backdrop = dialog.closest('.modal-backdrop') as HTMLElement;
        await user.click(backdrop);
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'TRANSLATE: Chapter 2' })).toBeInTheDocument();
    });

    it('offers to translate only a chapter that is on the disk', async () => {
        const user = userEvent.setup();
        open({ pages: LOCAL, local: true });
        const { unmount } = render(<MangaReader />);
        await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
        expect(screen.getByRole('button', { name: 'TRANSLATE: Chapter 2' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'SHOW ORIGINAL' })).not.toBeInTheDocument();
        unmount();
        open();
        render(<MangaReader />);
        await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
        expect(screen.queryByRole('button', { name: 'TRANSLATE: Chapter 2' })).not.toBeInTheDocument();
        expect(screen.queryByTestId('reader-translation')).not.toBeInTheDocument();
    });
});

describe('MangaReader: page picker', () => {
    it('jumps to a selected page in single-page mode and closes with Escape before closing the reader', async () => {
        const user = userEvent.setup();
        const pages = Array.from({ length: 15 }, (_unused, index) => {
            return `http://127.0.0.1:4321/api/v1/chapter/101/page/${String(index)}`;
        });
        open({ pages });
        render(<MangaReader />);

        await user.click(screen.getByRole('button', { name: '1 / 15 — Go to page' }));
        expect(screen.getByRole('dialog', { name: 'Go to page' })).toBeInTheDocument();
        fireEvent.keyDown(window, { key: 'Escape' });
        expect(screen.queryByRole('dialog', { name: 'Go to page' })).not.toBeInTheDocument();
        expect(screen.getByRole('region', { name: 'Reader' })).toBeInTheDocument();

        await user.click(screen.getByRole('button', { name: '1 / 15 — Go to page' }));
        await user.clear(screen.getByLabelText('Page'));
        await user.type(screen.getByLabelText('Page'), '12');
        await user.keyboard('{Enter}');
        expect(screen.getByRole('button', { name: '12 / 15 — Go to page' })).toBeInTheDocument();
        expect(screen.getByRole('img', { name: 'Page 12' })).toHaveAttribute('src', 'http://127.0.0.1:4321/api/v1/chapter/101/page/11');
    });

    it('jumps to the spread containing the chosen page in two-page mode', async () => {
        const user = userEvent.setup();
        saveReaderPrefs({ mode: 'single', direction: 'ltr', scale: 'width', autoScrollSpeed: 80, pageGap: 8, chapterSwitch: true, twoPages: true });
        const pages = Array.from({ length: 10 }, (_unused, index) => {
            return `http://127.0.0.1:4321/api/v1/chapter/101/page/${String(index)}`;
        });
        open({ pages });
        render(<MangaReader />);

        await user.click(screen.getByRole('button', { name: '1–2 / 10 — Go to page' }));
        await user.clear(screen.getByLabelText('Page'));
        await user.type(screen.getByLabelText('Page'), '8');
        await user.click(screen.getByRole('button', { name: 'GO' }));
        expect(screen.getByRole('button', { name: '7–8 / 10 — Go to page' })).toBeInTheDocument();
    });

    it('keeps skipped pages lazy and loads only a small window around the target when jumping in vertical mode', async () => {
        const user = userEvent.setup();
        saveReaderPrefs({ mode: 'vertical', direction: 'ltr', scale: 'width', autoScrollSpeed: 80, pageGap: 8, chapterSwitch: true, twoPages: false });
        const pages = Array.from({ length: 30 }, (_unused, index) => {
            return `http://127.0.0.1:4321/api/v1/chapter/101/page/${String(index)}`;
        });
        open({ pages });
        render(<MangaReader />);

        await user.click(screen.getByRole('button', { name: '1 / 30 — Go to page' }));
        await user.clear(screen.getByLabelText('Page'));
        await user.type(screen.getByLabelText('Page'), '25');
        await user.click(screen.getByRole('button', { name: 'GO' }));
        expect(screen.getByRole('button', { name: '25 / 30 — Go to page' })).toBeInTheDocument();
        expect(screen.getByRole('img', { name: 'Page 10' })).toHaveAttribute('loading', 'lazy');
        expect(screen.getByRole('img', { name: 'Page 20' })).toHaveAttribute('loading', 'lazy');
        expect(screen.getByRole('img', { name: 'Page 22' })).toHaveAttribute('loading', 'lazy');
        expect(screen.getByRole('img', { name: 'Page 23' })).not.toHaveAttribute('loading');
        expect(screen.getByRole('img', { name: 'Page 25' })).not.toHaveAttribute('loading');
        expect(screen.getByRole('img', { name: 'Page 27' })).not.toHaveAttribute('loading');
        expect(screen.getByRole('img', { name: 'Page 28' })).toHaveAttribute('loading', 'lazy');
    });

    it('closes the reader settings popover when opening the page picker and vice versa', async () => {
        const user = userEvent.setup();
        open();
        render(<MangaReader />);

        await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
        expect(screen.getByLabelText('Reading mode')).toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: '1 / 3 — Go to page' }));
        expect(screen.queryByLabelText('Reading mode')).not.toBeInTheDocument();
        expect(screen.getByRole('dialog', { name: 'Go to page' })).toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
        expect(screen.queryByRole('dialog', { name: 'Go to page' })).not.toBeInTheDocument();
        expect(screen.getByLabelText('Reading mode')).toBeInTheDocument();
    });

    it('ignores reader page and chapter shortcuts while focus is on buttons inside the page picker', async () => {
        const user = userEvent.setup();
        const pages = Array.from({ length: 15 }, (_unused, index) => {
            return `http://127.0.0.1:4321/api/v1/chapter/101/page/${String(index)}`;
        });
        open({ pages });
        render(<MangaReader />);

        await user.click(screen.getByRole('button', { name: '1 / 15 — Go to page' }));
        const forward = screen.getByRole('button', { name: '+10' });
        forward.focus();
        fireEvent.keyDown(forward, { key: 'ArrowRight' });
        fireEvent.keyDown(forward, { key: 'n' });
        fireEvent.keyDown(forward, { key: 'p' });
        expect(screen.getByRole('button', { name: '1 / 15 — Go to page' })).toBeInTheDocument();
        expect(mock.api.manga.readPages).not.toHaveBeenCalled();
    });

    it('keeps focus on relative jump buttons when jumping inside MangaReader', async () => {
        const user = userEvent.setup();
        const pages = Array.from({ length: 30 }, (_unused, index) => {
            return `http://127.0.0.1:4321/api/v1/chapter/101/page/${String(index)}`;
        });
        open({ pages });
        render(<MangaReader />);

        await user.click(screen.getByRole('button', { name: '1 / 30 — Go to page' }));
        const forward = screen.getByRole('button', { name: '+10' });
        await user.click(forward);
        expect(screen.getByRole('button', { name: '11 / 30 — Go to page' })).toBeInTheDocument();
        expect(forward).toHaveFocus();
    });

    it('tracks intersections during a jump anchor so releasing does not snap back to the pre-jump page', async () => {
        const user = userEvent.setup();
        type Observed = { callback: IntersectionObserverCallback; targets: Element[]; disconnected: boolean };
        const observers: Observed[] = [];
        vi.stubGlobal(
            'IntersectionObserver',
            class {
                private readonly record: Observed;
                constructor(callback: IntersectionObserverCallback) {
                    this.record = { callback, targets: [], disconnected: false };
                    observers.push(this.record);
                }
                observe(target: Element): void {
                    this.record.targets.push(target);
                }
                disconnect(): void {
                    this.record.disconnected = true;
                }
                unobserve(): void {
                    return undefined;
                }
            }
        );
        try {
            saveReaderPrefs({ mode: 'vertical', direction: 'ltr', scale: 'width', autoScrollSpeed: 80, pageGap: 8, chapterSwitch: true, twoPages: false });
            const pages = Array.from({ length: 30 }, (_unused, index) => {
                return `http://127.0.0.1:4321/api/v1/chapter/101/page/${String(index)}`;
            });
            open({ pages });
            render(<MangaReader />);

            const active = (): Observed => {
                return observers.filter((observer) => {
                    return !observer.disconnected;
                }).at(-1)!;
            };
            const targetOf = (pageIndex: number): Element => {
                return active().targets.find((element) => {
                    return (element as HTMLElement).dataset['page'] === String(pageIndex);
                })!;
            };
            const fire = (entries: Array<{ page: number; intersecting: boolean; ratio: number }>): void => {
                act(() => {
                    active().callback(
                        entries.map((item) => {
                            return { target: targetOf(item.page), isIntersecting: item.intersecting, intersectionRatio: item.ratio } as IntersectionObserverEntry;
                        }),
                        {} as IntersectionObserver
                    );
                });
            };

            fire([{ page: 0, intersecting: true, ratio: 1 }]);
            expect(screen.getByRole('button', { name: '1 / 30 — Go to page' })).toBeInTheDocument();

            await user.click(screen.getByRole('button', { name: '1 / 30 — Go to page' }));
            await user.clear(screen.getByLabelText('Page'));
            await user.type(screen.getByLabelText('Page'), '25');
            await user.click(screen.getByRole('button', { name: 'GO' }));
            expect(screen.getByRole('button', { name: '25 / 30 — Go to page' })).toBeInTheDocument();

            fire([
                { page: 0, intersecting: false, ratio: 0 },
                { page: 24, intersecting: true, ratio: 0.75 }
            ]);
            expect(screen.getByRole('button', { name: '25 / 30 — Go to page' })).toBeInTheDocument();

            act(() => {
                window.dispatchEvent(new Event('wheel'));
            });
            fire([
                { page: 24, intersecting: true, ratio: 0.5 },
                { page: 25, intersecting: true, ratio: 0.25 }
            ]);
            expect(screen.getByRole('button', { name: '25 / 30 — Go to page' })).toBeInTheDocument();
        } finally {
            vi.unstubAllGlobals();
        }
    });
});
