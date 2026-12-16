// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEFAULT_SETTINGS } from '@shared/constants';
import type { MangaTranslationJob } from '@shared/mangaTranslation';
import { AnimePanel } from '@renderer/components/AnimePanel';
import { DownloadsIndicator } from '@renderer/components/DownloadsIndicator';
import { MangaPanel } from '@renderer/components/MangaPanel';
import { useAppStore } from '@renderer/store/appStore';
import { useAnimeStore } from '@renderer/store/animeStore';
import type { SubtitleActivity } from '@renderer/store/subtitleActivity';
import { useMangaStore } from '@renderer/store/mangaStore';
import { answerDialog } from '../../helpers/confirmDialog';
import { makeChapterRecord, makeLibraryManga, makeMangaJob, makeMangaStatus, makeSource } from '../../helpers/mangaFixtures';
import { installMockApi, type MockApiHandle } from '../../helpers/mockApi';

let mock: MockApiHandle;
const initialApp = useAppStore.getState();
const initialManga = useMangaStore.getState();
const initialAnime = useAnimeStore.getState();
const RUNNING: MangaTranslationJob = { chapterId: 5, language: 'Spanish', status: 'running', pagesDone: 18, pageCount: 73, kept: 0, download: null, reason: null };
const QUEUED: MangaTranslationJob = { ...RUNNING, chapterId: 6, status: 'queued', pagesDone: 0, pageCount: 0 };
const FAILED: MangaTranslationJob = { ...RUNNING, status: 'error', reason: 'QUOTA_EXCEEDED: no credit' };

function show(translationJobs: MangaTranslationJob[]): void {
    useMangaStore.setState({ translationJobs });
    render(<MangaPanel />);
}

function cards(): HTMLElement[] {
    return screen.getAllByTestId('manga-translation-job');
}

beforeEach(() => {
    mock = installMockApi();
    useAppStore.setState({ ...initialApp, settings: DEFAULT_SETTINGS, toasts: [] });
    useAnimeStore.setState({ ...initialAnime });
    useMangaStore.setState({
        ...initialManga,
        status: makeMangaStatus(),
        view: 'downloads',
        library: [makeLibraryManga([makeChapterRecord({ id: 5, remoteId: 11, name: 'Romance Dawn' }), makeChapterRecord({ id: 6, remoteId: 12, name: '', number: 2 })])]
    });
});

describe('the translations in the downloads of the manga', () => {
    it('show each chapter with its state, its pages and its language', () => {
        show([RUNNING, QUEUED]);
        expect(screen.getByRole('region', { name: 'TRANSLATING (2)' })).toBeInTheDocument();
        const [running, queued] = cards() as [HTMLElement, HTMLElement];
        expect(within(running).getByRole('heading', { level: 3 })).toHaveTextContent('One Piece · Romance Dawn');
        expect(within(running).getByText('IN PROGRESS')).toBeInTheDocument();
        expect(within(running).getByRole('progressbar', { name: 'Translation of One Piece · Romance Dawn' })).toHaveAttribute('aria-valuenow', '25');
        expect(running.querySelector('.job__meta')).toHaveTextContent('25.0%18 of 73 pagesInto Spanish');
        expect(within(queued).getByRole('heading', { level: 3 })).toHaveTextContent('One Piece · #2');
        expect(within(queued).getByText('WAITING')).toBeInTheDocument();
        expect(queued.querySelector('.job__meta')).toHaveTextContent('0.0%Into Spanish');
    });

    it('stand alone when nothing is being downloaded, and above the downloads when something is', () => {
        show([RUNNING]);
        expect(screen.queryByText('No downloads going on.')).not.toBeInTheDocument();
        expect(screen.queryByTestId('manga-job')).not.toBeInTheDocument();
    });

    it('come before the downloads', () => {
        useMangaStore.setState({ jobs: [makeMangaJob({ chapterId: 9 })] });
        show([RUNNING]);
        const card = cards()[0] as HTMLElement;
        expect(card.compareDocumentPosition(screen.getByTestId('manga-job'))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    });

    it('leave the notice of no downloads when there is neither', () => {
        show([]);
        expect(screen.getByText('No downloads going on.')).toBeInTheDocument();
        expect(screen.queryByTestId('manga-translation-job')).not.toBeInTheDocument();
    });

    it('are cancelled one at a time, after asking', async () => {
        const user = userEvent.setup();
        show([RUNNING]);
        expect(screen.queryByRole('button', { name: 'STOP ALL' })).not.toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'Cancel the translation of One Piece · Romance Dawn' }));
        expect(screen.getByRole('dialog', { name: 'Cancel this translation?' })).toHaveTextContent('The pages already translated are kept, and you can continue later.');
        await answerDialog(user, 'Cancel this translation?', 'BACK');
        expect(mock.api.manga.cancelTranslation).not.toHaveBeenCalled();
        await user.click(screen.getByRole('button', { name: 'Cancel the translation of One Piece · Romance Dawn' }));
        await answerDialog(user, 'Cancel this translation?', 'CANCEL TRANSLATION');
        expect(mock.api.manga.cancelTranslation.mock.calls).toEqual([[5]]);
    });

    it('are all cancelled at once, leaving the failed ones', async () => {
        const user = userEvent.setup();
        show([RUNNING, QUEUED, { ...FAILED, chapterId: 7 }]);
        await user.click(screen.getByRole('button', { name: 'STOP ALL' }));
        await answerDialog(user, 'Cancel every translation?', 'STOP ALL');
        expect(mock.api.manga.cancelTranslation.mock.calls).toEqual([[5], [6]]);
    });

    it('say why they failed, and can be tried again or removed', async () => {
        const user = userEvent.setup();
        const { view } = useMangaStore.getState();
        show([FAILED]);
        expect(screen.getByRole('alert')).toHaveTextContent('The translation stopped:');
        await user.click(screen.getByRole('button', { name: 'Translate One Piece · Romance Dawn again' }));
        expect(mock.api.manga.translateChapter).toHaveBeenCalledWith(5, false, FAILED.language);
        expect(useMangaStore.getState().view).toBe(view);
        await user.click(screen.getByRole('button', { name: 'Remove the card of the translation of One Piece · Romance Dawn' }));
        expect(useMangaStore.getState().translationJobs).toEqual([]);
        expect(screen.queryByTestId('manga-translation-job')).not.toBeInTheDocument();
    });

    it('say how much of a model was downloaded', () => {
        show([{ ...RUNNING, download: 42 }]);
        expect(screen.getByRole('status')).toHaveTextContent('Downloading a model for the translation: 42%');
    });

    it('name a chapter that left the library', () => {
        show([{ ...RUNNING, chapterId: 99 }]);
        expect(within(cards()[0] as HTMLElement).getByRole('heading', { level: 3 })).toHaveTextContent('Chapter that is no longer in the library');
    });

    it('stay hidden, like the downloads, for the adult sources that are hidden', () => {
        useMangaStore.setState((state) => {
            return { browse: { ...state.browse, sourcesStatus: 'ready', sources: [makeSource({ id: '123', contentWarning: 'NSFW' })] } };
        });
        show([RUNNING]);
        expect(screen.queryByTestId('manga-translation-job')).not.toBeInTheDocument();
    });
});

describe('TRANSLATING in the top bar', () => {
    const SUBTITLE: SubtitleActivity = { kind: 'translation', job: { episodeId: 3, language: 'Spanish', status: 'running', done: 1, total: 2, reason: null } };

    function showBoth(): void {
        render(
            <>
                <DownloadsIndicator />
                {useAppStore.getState().tab === 'anime' ? <AnimePanel /> : <MangaPanel />}
            </>
        );
    }

    it('counts the chapters being translated apart from the downloads, without the failed ones, and leads to them', async () => {
        const user = userEvent.setup();
        useMangaStore.setState({ view: 'library', jobs: [makeMangaJob({ chapterId: 9, status: 'running' })], translationJobs: [RUNNING, { ...FAILED, chapterId: 6 }] });
        showBoth();
        expect(screen.getByRole('button', { name: 'DOWNLOADS (2)' })).toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'Downloads going on: 2' }));
        expect(screen.getByRole('button', { name: 'MANGA: 1 going on' })).toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'TRANSLATING: 1 going on' }));
        expect(useAppStore.getState().tab).toBe('manga');
        expect(cards()).toHaveLength(2);
    });

    it('counts and shows together the subtitles and the chapters when both are being translated', async () => {
        const user = userEvent.setup();
        useAnimeStore.setState({ status: { ...useAnimeStore.getState().status, supported: true }, subtitleJobs: [SUBTITLE], view: 'library' });
        useMangaStore.setState({ view: 'library', translationJobs: [RUNNING] });
        useAppStore.setState({ tab: 'anime' });
        showBoth();
        await user.click(screen.getByRole('button', { name: 'Downloads going on: 2' }));
        await user.click(screen.getByRole('button', { name: 'TRANSLATING: 2 going on' }));
        expect(useAppStore.getState().tab).toBe('anime');
        expect(cards()).toHaveLength(1);
        expect(screen.getByTestId('anime-subtitle-job')).toBeInTheDocument();
    });

    it('shows only the chapters, without the notice of no subtitles, when the screen of the anime is open and only they go on', () => {
        useAnimeStore.setState({ status: { ...useAnimeStore.getState().status, supported: true }, subtitleJobs: [], view: 'subtitles' });
        useMangaStore.setState({ translationJobs: [RUNNING] });
        render(<AnimePanel />);
        expect(cards()).toHaveLength(1);
        expect(screen.queryByText('// NO SUBTITLE IS BEING TRANSLATED OR CREATED.')).not.toBeInTheDocument();
    });
});
