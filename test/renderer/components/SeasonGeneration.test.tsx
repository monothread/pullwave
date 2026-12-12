// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { SubtitleGenerationJob } from '@shared/anime';
import { DEFAULT_SETTINGS } from '@shared/constants';
import { SeasonGeneration } from '@renderer/components/SeasonGeneration';
import { useAnimeStore } from '@renderer/store/animeStore';
import { useAppStore } from '@renderer/store/appStore';
import { makeAnime, makeEpisode, makeStatus } from '../../helpers/animeFixtures';
import { installMockApi, type MockApiHandle } from '../../helpers/mockApi';

let mock: MockApiHandle;
const initialApp = useAppStore.getState();
const initialAnime = useAnimeStore.getState();
let dispose: () => void;

const ANIME = makeAnime(
    [
        makeEpisode({ id: 1, number: '1' }),
        makeEpisode({ id: 2, number: '2' }),
        makeEpisode({ id: 3, number: '3', status: 'queued', filePath: null }),
        makeEpisode({ id: 4, number: '4', status: 'error', filePath: null })
    ],
    { id: 10, title: 'Naruto' }
);

const BUTTON = 'CREATE SUBTITLES: Naruto';
const WINDOW = 'Create the subtitles of the season';

beforeEach(async () => {
    mock = installMockApi();
    useAppStore.setState({ ...initialApp, settings: { ...DEFAULT_SETTINGS, animeSubtitles: 'German' } });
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

function job(episodeId: number, status: SubtitleGenerationJob['status'], overrides: Partial<SubtitleGenerationJob> = {}): SubtitleGenerationJob {
    return { episodeId, language: 'German', status, done: 0, total: 0, reason: null, ...overrides };
}

function emit(update: SubtitleGenerationJob): void {
    act(() => {
        mock.emitSubtitleGeneration(update);
    });
}

async function openWindow() {
    const user = userEvent.setup();
    render(<SeasonGeneration anime={ANIME} />);
    await user.click(await screen.findByRole('button', { name: BUTTON }));
    return user;
}

async function confirmed() {
    const user = await openWindow();
    const window = screen.getByRole('dialog', { name: WINDOW });
    await vi.waitFor(() => {
        expect(within(window).getByRole('button', { name: 'CONFIRM' })).toBeEnabled();
    });
    await user.click(within(window).getByRole('button', { name: 'CONFIRM' }));
    return user;
}

describe('SeasonGeneration', () => {
    it('offers to create the subtitles of the season when some downloaded episode has none, without starting anything', async () => {
        render(<SeasonGeneration anime={ANIME} />);
        const button = await screen.findByRole('button', { name: BUTTON });
        expect(button).toHaveTextContent('CREATE SUBTITLES');
        expect(button).toHaveClass('btn', 'btn--small');
        expect(mock.api.listGeneratableEpisodes).toHaveBeenCalledTimes(1);
        expect(mock.api.listGeneratableEpisodes).toHaveBeenCalledWith([1, 2]);
        expect(mock.api.generateAnimeSubtitles).not.toHaveBeenCalled();
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('shows no button when every downloaded episode has a subtitle already', async () => {
        mock.api.listGeneratableEpisodes.mockResolvedValue([]);
        render(<SeasonGeneration anime={ANIME} />);
        await vi.waitFor(() => {
            expect(mock.api.listGeneratableEpisodes).toHaveBeenCalledTimes(1);
        });
        expect(screen.queryByRole('button')).not.toBeInTheDocument();
    });

    it('does not take an answer that came after the season changed, nor one that came after it left the screen', async () => {
        let answerOld: (ids: number[]) => void = () => {
            return undefined;
        };
        mock.api.listGeneratableEpisodes.mockReturnValueOnce(new Promise<number[]>((resolve) => {
            answerOld = resolve;
        })).mockResolvedValueOnce([]);
        const view = render(<SeasonGeneration anime={ANIME} />);
        const other = makeAnime([makeEpisode({ id: 1, number: '1' })], { id: 10, title: 'Naruto' });
        view.rerender(<SeasonGeneration anime={other} />);
        await vi.waitFor(() => {
            expect(mock.api.listGeneratableEpisodes).toHaveBeenLastCalledWith([1]);
        });
        await act(async () => {
            answerOld([1, 2]);
            await Promise.resolve();
        });
        expect(screen.queryByRole('button', { name: BUTTON })).not.toBeInTheDocument();

        let answerLate: (ids: number[]) => void = () => {
            return undefined;
        };
        mock.api.listGeneratableEpisodes.mockReturnValueOnce(new Promise<number[]>((resolve) => {
            answerLate = resolve;
        }));
        cleanup();
        const consoleError = vi.spyOn(console, 'error');
        render(<SeasonGeneration anime={ANIME} />).unmount();
        await act(async () => {
            answerLate([1]);
            await Promise.resolve();
        });
        expect(consoleError).not.toHaveBeenCalled();
        consoleError.mockRestore();
    });

    it('shows nothing and asks nothing when no episode of the season is downloaded', () => {
        const waiting = makeAnime([makeEpisode({ id: 3, number: '3', status: 'queued', filePath: null })], { id: 11, title: 'Bleach' });
        const view = render(<SeasonGeneration anime={waiting} />);
        expect(view.container).toBeEmptyDOMElement();
        expect(mock.api.listGeneratableEpisodes).not.toHaveBeenCalled();
    });

    it('asks again which episodes have no subtitle when the player closes, where a subtitle can be loaded or deleted', async () => {
        render(<SeasonGeneration anime={ANIME} />);
        await screen.findByRole('button', { name: BUTTON });
        act(() => {
            useAnimeStore.setState({ playing: { animeId: 10, episodeId: 1 } });
        });
        mock.api.listGeneratableEpisodes.mockResolvedValue([]);
        act(() => {
            useAnimeStore.setState({ playing: null });
        });
        await vi.waitFor(() => {
            expect(screen.queryByRole('button', { name: BUTTON })).not.toBeInTheDocument();
        });
        expect(mock.api.listGeneratableEpisodes).toHaveBeenLastCalledWith([1, 2]);
    });

    describe('the window of the choices', () => {
        it('opens with the count of the episodes without a subtitle', async () => {
            mock.api.listGeneratableEpisodes.mockResolvedValue([2]);
            await openWindow();
            expect(screen.getByTestId('generate-estimate')).toHaveTextContent('1 episode');
        });

        it('closes without asking anything when the user gives up', async () => {
            const user = await openWindow();
            await user.click(within(screen.getByRole('dialog', { name: WINDOW })).getByRole('button', { name: 'CANCEL' }));
            expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
            expect(screen.getByRole('button', { name: BUTTON })).toBeInTheDocument();
            expect(mock.api.generateAnimeSubtitles).not.toHaveBeenCalled();
        });

        it('queues the episodes without a subtitle with the languages chosen, and closes', async () => {
            mock.api.listGeneratableEpisodes.mockResolvedValue([2]);
            await confirmed();
            expect(mock.api.generateAnimeSubtitles).toHaveBeenCalledTimes(1);
            expect(mock.api.generateAnimeSubtitles).toHaveBeenCalledWith({ episodeIds: [2], audioLanguage: 'Japanese', language: 'German' });
            await vi.waitFor(() => {
                expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
            });
        });

        it('asks again which episodes have no subtitle when the start found none left, so the button goes away', async () => {
            mock.api.generateAnimeSubtitles.mockResolvedValue({ ok: true, count: 0 });
            await openWindow();
            mock.api.listGeneratableEpisodes.mockResolvedValue([]);
            const window = screen.getByRole('dialog', { name: WINDOW });
            await vi.waitFor(() => {
                expect(within(window).getByRole('button', { name: 'CONFIRM' })).toBeEnabled();
            });
            await userEvent.setup().click(within(window).getByRole('button', { name: 'CONFIRM' }));
            await vi.waitFor(() => {
                expect(screen.queryByRole('button', { name: BUTTON })).not.toBeInTheDocument();
            });
            expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
            expect(mock.api.listGeneratableEpisodes).toHaveBeenCalledTimes(2);
        });

        it('does not ask again when the main process refused to start', async () => {
            mock.api.generateAnimeSubtitles.mockResolvedValue({ ok: false, reason: 'no-token' });
            await confirmed();
            await within(screen.getByRole('dialog', { name: WINDOW })).findByRole('alert');
            expect(mock.api.listGeneratableEpisodes).toHaveBeenCalledTimes(1);
        });

        it('stays open with what is missing when the main process refuses to start', async () => {
            mock.api.generateAnimeSubtitles.mockResolvedValue({ ok: false, reason: 'no-token' });
            await confirmed();
            const window = screen.getByRole('dialog', { name: WINDOW });
            expect(await within(window).findByRole('alert')).toHaveTextContent('There is no token for this service. Add one in the anime settings.');
        });
    });

    describe('while it goes on', () => {
        it.each(['queued', 'running', 'paused'] as const)('has only the button to the screen of the subtitles while an episode is %s, which opens it', async (status) => {
            const user = await confirmed();
            emit(job(1, status));
            const button = screen.getByRole('button', { name: 'SEE PROGRESS' });
            expect(button).toHaveClass('btn', 'btn--small', 'btn--primary');
            expect(button).toHaveAttribute('data-testid', 'season-generation-progress');
            expect(screen.getAllByRole('button')).toEqual([button]);
            await user.click(button);
            expect(useAnimeStore.getState()).toMatchObject({ view: 'subtitles', returnView: 'library' });
        });

        it('keeps the button while any of the season goes on', async () => {
            await confirmed();
            emit(job(1, 'running'));
            emit(job(2, 'queued'));
            emit(job(1, 'done'));
            expect(screen.getByRole('button', { name: 'SEE PROGRESS' })).toBeInTheDocument();
        });

        it('ignores the updates of episodes that are not of the season', async () => {
            render(<SeasonGeneration anime={ANIME} />);
            await screen.findByRole('button', { name: BUTTON });
            emit(job(99, 'running'));
            expect(screen.queryByRole('button', { name: 'SEE PROGRESS' })).not.toBeInTheDocument();
            expect(screen.getByRole('button', { name: BUTTON })).toBeInTheDocument();
        });

        it('shows the same button at once when the screen is opened again', async () => {
            await confirmed();
            emit(job(2, 'paused'));
            cleanup();
            mock.api.listGeneratableEpisodes.mockReturnValue(new Promise(() => {
                return undefined;
            }));
            render(<SeasonGeneration anime={ANIME} />);
            expect(screen.getByRole('button', { name: 'SEE PROGRESS' })).toBeInTheDocument();
            expect(screen.queryByRole('button', { name: BUTTON })).not.toBeInTheDocument();
        });
    });

    describe('when it ended', () => {
        it('asks again which episodes have no subtitle when one ends, and hides the button when none is left', async () => {
            await confirmed();
            emit(job(1, 'running'));
            mock.api.listGeneratableEpisodes.mockResolvedValue([]);
            emit(job(1, 'done'));
            await vi.waitFor(() => {
                expect(screen.queryByRole('button')).not.toBeInTheDocument();
            });
            expect(mock.api.listGeneratableEpisodes).toHaveBeenLastCalledWith([1, 2]);
            expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        });

        it('warns how many episodes did not get a subtitle, with a button to see why, and offers to create them again', async () => {
            const user = await confirmed();
            emit(job(1, 'done'));
            emit(job(2, 'error', { reason: 'QUOTA_EXCEEDED: no credit' }));
            const alert = screen.getByRole('alert');
            expect(alert).toHaveTextContent('1 episode did not get a subtitle.');
            expect(alert).toHaveClass('field__warning');
            expect(await screen.findByRole('button', { name: BUTTON })).toBeInTheDocument();
            const why = screen.getByRole('button', { name: 'SEE WHY' });
            expect(why).toHaveClass('btn', 'btn--small', 'btn--ghost');
            await user.click(why);
            expect(useAnimeStore.getState()).toMatchObject({ view: 'subtitles', returnView: 'library' });
        });

        it('counts in the plural the episodes that did not get a subtitle when there are more than one', async () => {
            await confirmed();
            emit(job(1, 'error', { reason: 'no-audio' }));
            emit(job(2, 'error', { reason: 'no-audio' }));
            expect(screen.getByRole('alert')).toHaveTextContent('2 episodes did not get a subtitle.');
        });

        it('does not warn about the ones that were cancelled', async () => {
            await confirmed();
            emit(job(1, 'cancelled', { reason: 'cancelled' }));
            emit(job(2, 'done'));
            expect(screen.queryByRole('alert')).not.toBeInTheDocument();
            expect(screen.queryByRole('button', { name: 'SEE WHY' })).not.toBeInTheDocument();
        });

        it('forgets the warning when the failed subtitle is removed from the list', async () => {
            await confirmed();
            emit(job(2, 'error', { reason: 'no-audio' }));
            expect(screen.getByRole('alert')).toBeInTheDocument();
            await act(async () => {
                await useAnimeStore.getState().dismissSubtitleJob(2);
            });
            expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        });

        it('forgets the warning when the failed episode is queued again', async () => {
            await confirmed();
            emit(job(2, 'error', { reason: 'no-audio' }));
            emit(job(2, 'queued'));
            expect(screen.queryByRole('alert')).not.toBeInTheDocument();
            expect(screen.getByRole('button', { name: 'SEE PROGRESS' })).toBeInTheDocument();
        });
    });
});
