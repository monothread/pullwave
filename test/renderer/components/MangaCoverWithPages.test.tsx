// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { DEFAULT_SETTINGS } from '@shared/constants';
import { MangaCoverWithPages } from '@renderer/components/MangaCoverWithPages';
import { MangaDetail } from '@renderer/components/MangaDetail';
import { MangaEntryCard, MangaLibrary } from '@renderer/components/MangaLibrary';
import { pagesOf } from '@renderer/components/mangaText';
import { useAppStore } from '@renderer/store/appStore';
import { useMangaStore } from '@renderer/store/mangaStore';
import { makeChapterRecord, makeDetails, makeLibraryManga, makeSummary } from '../../helpers/mangaFixtures';
import { installMockApi } from '../../helpers/mockApi';

const initialApp = useAppStore.getState();
const initialManga = useMangaStore.getState();
const MANGA = makeLibraryManga([makeChapterRecord({ id: 1, remoteId: 11, pageCount: 1200 }), makeChapterRecord({ id: 2, remoteId: 12, pageCount: 34 }), makeChapterRecord({ id: 3, remoteId: 13, pageCount: 0, status: 'idle' })]);

beforeEach(() => {
    installMockApi();
    useAppStore.setState({ ...initialApp, settings: { ...DEFAULT_SETTINGS, language: 'en' } });
    useMangaStore.setState({ ...initialManga });
});

describe('pagesOf', () => {
    it('adds the pages of every chapter of every manga', () => {
        expect(pagesOf([])).toBe(0);
        expect(pagesOf([MANGA])).toBe(1234);
        expect(pagesOf([MANGA, makeLibraryManga([makeChapterRecord({ pageCount: 6 })])])).toBe(1240);
    });
});

describe('MangaCoverWithPages', () => {
    it.each([
        [1, 'en', '1 page'],
        [1234, 'en', '1,234 pages'],
        [1234, 'pt', '1.234 páginas']
    ] as const)('writes %i pages over the cover in %s', (pages, language, text) => {
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, language } });
        const { container } = render(<MangaCoverWithPages url="http://x/cover" pages={pages} />);
        expect(container.querySelector('.cover-frame > img.cover')).toHaveAttribute('src', 'http://x/cover');
        expect(container.querySelector('.cover-frame')).toContainElement(screen.getByTestId('manga-cover-pages'));
        expect(screen.getByTestId('manga-cover-pages')).toHaveTextContent(text);
    });

    it('is the plain cover while no page is known', () => {
        const { container } = render(<MangaCoverWithPages url="http://x/cover" pages={0} />);
        expect(screen.queryByTestId('manga-cover-pages')).not.toBeInTheDocument();
        expect(container.firstElementChild).toHaveClass('cover');
    });
});

describe('the pages on the covers of the app', () => {
    it('are the ones of the manga in its card', () => {
        render(<MangaEntryCard manga={MANGA} onOpen={vi.fn()} />);
        expect(screen.getByTestId('manga-cover-pages')).toHaveTextContent('1,234 pages');
    });

    it('are the ones of every manga of a series in its card', () => {
        const first = { ...MANGA, id: 1, series: 'Saga', season: 1 };
        const second = { ...makeLibraryManga([makeChapterRecord({ id: 9, mangaId: 2, pageCount: 6 })]), id: 2, remoteId: 8, title: 'Two', series: 'Saga', season: 2 };
        useMangaStore.setState({ library: [first, second], view: 'library' });
        render(<MangaLibrary />);
        expect(screen.getByTestId('manga-series')).toContainElement(screen.getByTestId('manga-cover-pages'));
        expect(screen.getByTestId('manga-cover-pages')).toHaveTextContent('1,240 pages');
    });

    it('are in the page of a manga of the library, and not in one that is not there', () => {
        useMangaStore.setState({ library: [MANGA], selectionFrom: 'library', selection: { manga: makeSummary(), status: 'ready', details: makeDetails(), chapters: [], selected: [], error: null } });
        const { unmount } = render(<MangaDetail />);
        expect(screen.getByTestId('manga-cover-pages')).toHaveTextContent('1,234 pages');
        unmount();
        useMangaStore.setState({ library: [] });
        render(<MangaDetail />);
        expect(screen.queryByTestId('manga-cover-pages')).not.toBeInTheDocument();
    });

    it('are the ones the source tells in the page of a manga that has nothing downloaded, before and after its details are read', () => {
        const selection = { status: 'ready' as const, chapters: [], selected: [], error: null };
        useMangaStore.setState({ library: [], selection: { ...selection, manga: makeSummary({ pages: 110 }), details: null } });
        const { unmount } = render(<MangaDetail />);
        expect(screen.getByTestId('manga-cover-pages')).toHaveTextContent('110 pages');
        unmount();
        useMangaStore.setState({ library: [makeLibraryManga([])], selection: { ...selection, manga: makeSummary(), details: makeDetails({ pages: 112 }) } });
        const opened = render(<MangaDetail />);
        expect(screen.getByTestId('manga-cover-pages')).toHaveTextContent('112 pages');
        opened.unmount();
        useMangaStore.setState({ library: [MANGA] });
        render(<MangaDetail />);
        expect(screen.getByTestId('manga-cover-pages')).toHaveTextContent('1,234 pages');
    });
});
