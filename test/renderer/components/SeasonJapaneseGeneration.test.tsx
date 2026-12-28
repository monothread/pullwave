// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { SubtitleGenerationJob } from '@shared/anime';
import { DEFAULT_SETTINGS } from '@shared/constants';
import { SeasonJapaneseGeneration } from '@renderer/components/SeasonJapaneseGeneration';
import { useAnimeStore } from '@renderer/store/animeStore';
import { useAppStore } from '@renderer/store/appStore';
import { makeAnime, makeEpisode, makeStatus } from '../../helpers/animeFixtures';
import { answerDialog } from '../../helpers/confirmDialog';
import { installMockApi, type MockApiHandle } from '../../helpers/mockApi';

let mock: MockApiHandle;
const initialApp = useAppStore.getState();
const initialAnime = useAnimeStore.getState();
let dispose: () => void;

const ANIME = makeAnime(
    [
        makeEpisode({ id: 1, number: '1' }),
        makeEpisode({ id: 2, number: '2' }),
        makeEpisode({ id: 3, number: '3', status: 'queued', filePath: null })
    ],
    { id: 10, title: 'Naruto' }
);

const BUTTON = 'CREATE JAPANESE SUBTITLES: Naruto';
const DIALOG_TITLE = 'Create Japanese subtitles?';

function emit(update: SubtitleGenerationJob): void {
    act(() => {
        mock.emitSubtitleGeneration(update);
    });
}

beforeEach(async () => {
    mock = installMockApi();
    useAppStore.setState({
        ...initialApp,
        settings: { ...DEFAULT_SETTINGS, anki: { ...DEFAULT_SETTINGS.anki, enabled: true } }
    });
    useAnimeStore.setState({ ...initialAnime, generationUpdates: {}, subtitleJobs: [], view: 'library', returnView: 'library' });
    mock.api.getAnimeStatus.mockResolvedValue(makeStatus());
    mock.api.listGeneratableEpisodes.mockImplementation(async (episodeIds: number[]) => {
        return [...episodeIds];
    });
    dispose = await useAnimeStore.getState().init();
});

afterEach(() => {
    dispose();
    useAnimeStore.setState(initialAnime, true);
    useAppStore.setState(initialApp, true);
});

describe('SeasonJapaneseGeneration', () => {
    it('renders nothing and does not query when Anki mining is disabled', () => {
        useAppStore.setState({
            ...initialApp,
            settings: { ...DEFAULT_SETTINGS, anki: { ...DEFAULT_SETTINGS.anki, enabled: false } }
        });
        const view = render(<SeasonJapaneseGeneration anime={ANIME} />);
        expect(view.container).toBeEmptyDOMElement();
        expect(mock.api.listGeneratableEpisodes).not.toHaveBeenCalled();
    });

    it('renders nothing when every downloaded episode already has Japanese subtitles', async () => {
        mock.api.listGeneratableEpisodes.mockResolvedValue([]);
        render(<SeasonJapaneseGeneration anime={ANIME} />);
        await vi.waitFor(() => {
            expect(mock.api.listGeneratableEpisodes).toHaveBeenCalledWith([1, 2], 'Japanese');
        });
        expect(screen.queryByRole('button')).not.toBeInTheDocument();
    });

    it('opens a confirmation dialog without setup dialog and queues Japanese generation on confirm', async () => {
        const user = userEvent.setup();
        render(<SeasonJapaneseGeneration anime={ANIME} />);
        const button = await screen.findByRole('button', { name: BUTTON });
        expect(button).toHaveTextContent('CREATE JAPANESE SUBTITLES');
        expect(mock.api.generateAnimeSubtitles).not.toHaveBeenCalled();

        await user.click(button);
        expect(screen.getByText('Create Japanese subtitles for 2 episodes without Japanese subtitles? Progress will appear in Downloads / Translating.')).toBeInTheDocument();
        await answerDialog(user, DIALOG_TITLE, 'CONFIRM');

        expect(mock.api.generateAnimeSubtitles).toHaveBeenCalledTimes(1);
        expect(mock.api.generateAnimeSubtitles).toHaveBeenCalledWith({
            episodeIds: [1, 2],
            audioLanguage: 'Japanese',
            language: 'Japanese',
            missingSubtitleLanguage: 'Japanese',
            proofread: true
        });
    });

    it('uses singular confirmation text for a single episode', async () => {
        mock.api.listGeneratableEpisodes.mockResolvedValue([2]);
        const user = userEvent.setup();
        render(<SeasonJapaneseGeneration anime={ANIME} />);
        await user.click(await screen.findByRole('button', { name: BUTTON }));
        expect(screen.getByText('Create Japanese subtitles for 1 episode without Japanese subtitles? Progress will appear in Downloads / Translating.')).toBeInTheDocument();
    });

    it('does not queue generation when the user cancels confirmation', async () => {
        const user = userEvent.setup();
        render(<SeasonJapaneseGeneration anime={ANIME} />);
        await user.click(await screen.findByRole('button', { name: BUTTON }));
        await answerDialog(user, DIALOG_TITLE, 'CANCEL');
        expect(mock.api.generateAnimeSubtitles).not.toHaveBeenCalled();
    });

    it('shows an inline warning when generation setup fails', async () => {
        mock.api.generateAnimeSubtitles.mockResolvedValue({ ok: false, reason: 'no-token' });
        const user = userEvent.setup();
        render(<SeasonJapaneseGeneration anime={ANIME} />);
        await user.click(await screen.findByRole('button', { name: BUTTON }));
        await answerDialog(user, DIALOG_TITLE, 'CONFIRM');
        expect(await screen.findByRole('alert')).toHaveTextContent('There is no token for this service. Add one in the anime settings.');
    });

    it('hides the button while a generation job is active in the season and refreshes when it completes', async () => {
        render(<SeasonJapaneseGeneration anime={ANIME} />);
        await screen.findByRole('button', { name: BUTTON });
        emit({ episodeId: 1, language: 'Japanese', status: 'running', done: 0, total: 1, reason: null });
        expect(screen.queryByRole('button', { name: BUTTON })).not.toBeInTheDocument();

        mock.api.listGeneratableEpisodes.mockResolvedValue([]);
        emit({ episodeId: 1, language: 'Japanese', status: 'done', done: 1, total: 1, reason: null });
        await vi.waitFor(() => {
            expect(mock.api.listGeneratableEpisodes).toHaveBeenCalledTimes(2);
            expect(mock.api.listGeneratableEpisodes).toHaveBeenLastCalledWith([1, 2], 'Japanese');
            expect(screen.queryByRole('button', { name: BUTTON })).not.toBeInTheDocument();
        });
    });

    it('clears stale generatable ids and setup failure when switching seasons', async () => {
        mock.api.generateAnimeSubtitles.mockResolvedValue({ ok: false, reason: 'no-token' });
        const user = userEvent.setup();
        const { rerender } = render(<SeasonJapaneseGeneration anime={ANIME} />);
        await user.click(await screen.findByRole('button', { name: BUTTON }));
        await answerDialog(user, DIALOG_TITLE, 'CONFIRM');
        expect(await screen.findByRole('alert')).toBeInTheDocument();

        let resolveNext: (ids: number[]) => void = () => {
            return undefined;
        };
        mock.api.listGeneratableEpisodes.mockReturnValueOnce(
            new Promise<number[]>((resolve) => {
                resolveNext = resolve;
            })
        );
        const otherSeason = makeAnime([makeEpisode({ id: 20, number: '1' })], { id: 12, title: 'Naruto S2' });
        rerender(<SeasonJapaneseGeneration anime={otherSeason} />);
        expect(screen.queryByRole('button', { name: BUTTON })).not.toBeInTheDocument();
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();

        await act(async () => {
            resolveNext([]);
            await Promise.resolve();
        });
        expect(screen.queryByRole('button')).not.toBeInTheDocument();
    });

    it('shows an error if generateAnimeSubtitles rejects instead of leaving an unhandled rejection', async () => {
        mock.api.generateAnimeSubtitles.mockRejectedValue(new Error('ipc down'));
        const user = userEvent.setup();
        render(<SeasonJapaneseGeneration anime={ANIME} />);
        await user.click(await screen.findByRole('button', { name: BUTTON }));
        await answerDialog(user, DIALOG_TITLE, 'CONFIRM');
        expect(await screen.findByRole('alert')).toBeInTheDocument();
    });
});
