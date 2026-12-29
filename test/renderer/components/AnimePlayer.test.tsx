// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AnimeSubtitleTrack } from '@shared/anime';
import { DEFAULT_SETTINGS } from '@shared/constants';
import { AnimePlayer, SAVE_INTERVAL_SECONDS } from '@renderer/components/AnimePlayer';
import { INFO_NOTICE_MS, Toast } from '@renderer/components/Toast';
import { INITIAL_SEARCH, UNSUPPORTED_STATUS, useAnimeStore } from '@renderer/store/animeStore';
import { useAppStore } from '@renderer/store/appStore';
import { AUTO_NEXT_STORAGE_KEY, useUiPrefsStore } from '@renderer/store/uiPrefsStore';
import { AUTO_NEXT_DELAY_MS } from '@renderer/components/AutoNextPanel';
import { makeAnime, makeEpisode } from '../../helpers/animeFixtures';
import { makeRect } from '../../helpers/domRect';
import { openedPlayerSettings, openedSubtitleMenu, openPlayerSettings, subtitleMenu, subtitleOption } from '../../helpers/playerSettings';
import { installMockApi, type MockApiHandle } from '../../helpers/mockApi';

const previewMedia = vi.hoisted(() => {
    return {
        open: vi.fn((): { element: HTMLVideoElement; close: () => void } => {
            return { element: document.createElement('video'), close: vi.fn() };
        })
    };
});

vi.mock('@renderer/components/previewMedia', () => {
    return { openPreviewMedia: previewMedia.open };
});


let mock: MockApiHandle;
const initialApp = useAppStore.getState();
const initialAnime = useAnimeStore.getState();

const FIRST = makeEpisode({ id: 1, number: '1', positionSeconds: 600, durationSeconds: 1440 });
const SECOND = makeEpisode({ id: 2, number: '2' });
const THIRD = makeEpisode({ id: 3, number: '3', status: 'queued', filePath: null });
const ANIME = makeAnime([FIRST, SECOND, THIRD], { id: 5, title: 'Naruto' });

beforeEach(() => {
    mock = installMockApi();
    useAppStore.setState({ ...initialApp, settings: DEFAULT_SETTINGS });
    useAnimeStore.setState({ ...initialAnime, status: UNSUPPORTED_STATUS, jobs: [], library: [ANIME], search: INITIAL_SEARCH, selection: null, playing: { animeId: 5, episodeId: 1 } });
    mock.api.listAnimeLibrary.mockResolvedValue([ANIME]);
    mock.api.listAnimeSubtitles.mockResolvedValue([{ id: '', label: 'English', kind: 'default' }]);
    window.localStorage.clear();
    useUiPrefsStore.setState({ autoNext: true });
});

const JAPANESE: AnimeSubtitleTrack = { id: 'subtitle-Japanese', label: 'Japanese', kind: 'source' };
const ARABIC: AnimeSubtitleTrack = { id: 'subtitle-Arabic', label: 'Arabic', kind: 'source' };
const GERMAN: AnimeSubtitleTrack = { id: 'translated-German', label: 'German', kind: 'translated' };
const IMPORTED: AnimeSubtitleTrack = { id: 'import-aula', label: 'aula', kind: 'imported' };
const ENGLISH: AnimeSubtitleTrack = { id: '', label: 'English', kind: 'default' };

function trackElements(): HTMLTrackElement[] {
    return Array.from(document.querySelectorAll('track'));
}

function shownTracks(): string[] {
    return trackElements()
        .filter((track) => {
            return track.hasAttribute('default');
        })
        .map((track) => {
            return track.id;
        });
}

function getVideo(): HTMLVideoElement {
    const video = document.querySelector('video');
    if (!video) {
        throw new Error('No video');
    }
    return video;
}

interface ManagerNames {
    gear: string;
    manage: string;
    dialog: string;
}

const ENGLISH_MANAGER: ManagerNames = { gear: 'Settings', manage: 'MANAGE SUBTITLES', dialog: 'Manage subtitles' };

async function openManager(names: ManagerNames = ENGLISH_MANAGER): Promise<HTMLElement> {
    await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
    });
    await openPlayerSettings({ gear: names.gear, menu: 'Subtitles' });
    fireEvent.click(await screen.findByRole('button', { name: names.manage }));
    return screen.findByRole('dialog', { name: names.dialog });
}

function setPlayback(video: HTMLVideoElement, currentTime: number, duration: number): void {
    Object.defineProperty(video, 'duration', { value: duration, configurable: true });
    video.currentTime = currentTime;
}

describe('AnimePlayer', () => {
    it('renders nothing when nothing is playing', () => {
        useAnimeStore.setState({ playing: null });
        const { container } = render(<AnimePlayer />);
        expect(container).toBeEmptyDOMElement();
    });

    it('renders nothing when the episode is no longer in the library', () => {
        useAnimeStore.setState({ playing: { animeId: 5, episodeId: 99 } });
        const { container } = render(<AnimePlayer />);
        expect(container).toBeEmptyDOMElement();
        useAnimeStore.setState({ playing: { animeId: 77, episodeId: 1 } });
        expect(container).toBeEmptyDOMElement();
    });

    it('opens a dialog with the video of the episode and its subtitles', () => {
        render(<AnimePlayer />);
        const dialog = screen.getByRole('dialog', { name: 'Naruto · EP 1' });
        expect(dialog).toHaveAttribute('aria-modal', 'true');
        expect(screen.getByRole('heading', { name: 'Naruto · EP 1' })).toBeInTheDocument();

        const video = getVideo();
        expect(video).toHaveAttribute('src', expect.stringMatching(/^pullwave-media:\/\/episode\/1\?v=\d+$/));
        expect(video).toHaveAttribute('crossorigin', 'anonymous');
        expect(video.controls).toBe(false);
        expect(video.autoplay).toBe(true);
        expect(video.parentElement).toHaveClass('player__stage');
        expect(video.nextElementSibling).toHaveClass('player__controls');
        expect(screen.getByRole('button', { name: 'Play' })).toBeInTheDocument();
        expect(screen.getByRole('slider', { name: 'Seek' })).toBeInTheDocument();
        expect(screen.getByRole('slider', { name: 'Volume' })).toBeInTheDocument();
        expect(openedSubtitleMenu()).toHaveValue('default');
        expect(screen.getByRole('button', { name: 'Fullscreen' })).toBeInTheDocument();
        const track = video.querySelector('track');
        expect(track).toHaveAttribute('src', 'pullwave-media://subtitle/1');
        expect(track).toHaveAttribute('kind', 'subtitles');
        expect(track).toHaveAttribute('label', 'Subtitles');
        expect(track).toHaveAttribute('id', 'default');
        expect(track?.hasAttribute('default')).toBe(true);
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('gives the video an address of its own each time the player is opened, so the browser cannot mistake it for an earlier opening of a file that was not a video yet', () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(1_000);
            const first = render(<AnimePlayer />);
            expect(getVideo()).toHaveAttribute('src', 'pullwave-media://episode/1?v=1000');
            first.unmount();

            vi.setSystemTime(2_000);
            render(<AnimePlayer />);
            expect(getVideo()).toHaveAttribute('src', 'pullwave-media://episode/1?v=2000');
        } finally {
            vi.useRealTimers();
        }
    });

    it('keeps the address of the video while the player stays open, whatever happens to the screen around it', () => {
        render(<AnimePlayer />);
        const before = getVideo().getAttribute('src');

        act(() => {
            useAnimeStore.setState({ library: [{ ...ANIME }] });
        });

        expect(getVideo().getAttribute('src')).toBe(before);
    });

    it('focuses the close button', () => {
        render(<AnimePlayer />);
        expect(screen.getByRole('button', { name: 'CLOSE' })).toHaveFocus();
    });

    it('resumes where the episode stopped', () => {
        render(<AnimePlayer />);
        const video = getVideo();
        fireEvent.loadedMetadata(video);
        expect(video.currentTime).toBe(600);
    });

    it('says for a moment where the episode picked up, over the video', () => {
        render(<AnimePlayer />);
        const chip = screen.getByTestId('player-resumed');
        expect(chip).toHaveClass('player__resumed');
        expect(chip).toHaveTextContent('Resumed at 10:00');
        expect(chip.parentElement).toHaveClass('player__stage');
    });

    it('says nothing about resuming when the episode starts from the beginning', () => {
        useAnimeStore.setState({ playing: { animeId: 5, episodeId: 2 } });
        render(<AnimePlayer />);
        expect(screen.queryByTestId('player-resumed')).toBeNull();
    });

    it('starts from the beginning when there is nothing to resume', () => {
        useAnimeStore.setState({ playing: { animeId: 5, episodeId: 2 } });
        render(<AnimePlayer />);
        const video = getVideo();
        fireEvent.loadedMetadata(video);
        expect(video.currentTime).toBe(0);
    });

    describe('saving the progress', () => {
        it('saves every few seconds while it plays', () => {
            render(<AnimePlayer />);
            const video = getVideo();
            setPlayback(video, 100, 1440);
            fireEvent.timeUpdate(video);
            expect(mock.api.saveAnimeProgress).toHaveBeenCalledTimes(1);
            expect(mock.api.saveAnimeProgress).toHaveBeenLastCalledWith({ episodeId: 1, positionSeconds: 100, durationSeconds: 1440, watched: false });

            setPlayback(video, 100 + SAVE_INTERVAL_SECONDS - 1, 1440);
            fireEvent.timeUpdate(video);
            expect(mock.api.saveAnimeProgress).toHaveBeenCalledTimes(1);

            setPlayback(video, 100 + SAVE_INTERVAL_SECONDS, 1440);
            fireEvent.timeUpdate(video);
            expect(mock.api.saveAnimeProgress).toHaveBeenCalledTimes(2);
            expect(mock.api.saveAnimeProgress).toHaveBeenLastCalledWith({ episodeId: 1, positionSeconds: 105, durationSeconds: 1440, watched: false });
        });

        it('also saves when it is paused and when it ends, marking it watched near the end', () => {
            render(<AnimePlayer />);
            const video = getVideo();
            setPlayback(video, 300, 1440);
            fireEvent.pause(video);
            expect(mock.api.saveAnimeProgress).toHaveBeenLastCalledWith({ episodeId: 1, positionSeconds: 300, durationSeconds: 1440, watched: false });

            setPlayback(video, 1440, 1440);
            fireEvent.ended(video);
            expect(mock.api.saveAnimeProgress).toHaveBeenLastCalledWith({ episodeId: 1, positionSeconds: 1440, durationSeconds: 1440, watched: true });
        });

        it('counts the episode as watched once 75 percent of it was seen, and not before', () => {
            render(<AnimePlayer />);
            const video = getVideo();
            setPlayback(video, 1079, 1440);
            fireEvent.pause(video);
            expect(mock.api.saveAnimeProgress).toHaveBeenLastCalledWith({ episodeId: 1, positionSeconds: 1079, durationSeconds: 1440, watched: false });

            setPlayback(video, 1080, 1440);
            fireEvent.pause(video);
            expect(mock.api.saveAnimeProgress).toHaveBeenLastCalledWith({ episodeId: 1, positionSeconds: 1080, durationSeconds: 1440, watched: true });
        });

        it('keeps an episode that was already watched as watched when it is watched again from the start', () => {
            useAnimeStore.setState({ library: [makeAnime([makeEpisode({ id: 1, number: '1', watched: true, positionSeconds: 1400, durationSeconds: 1440 })], { id: 5, title: 'Naruto' })] });
            render(<AnimePlayer />);
            const video = getVideo();
            setPlayback(video, 100, 1440);
            fireEvent.pause(video);
            expect(mock.api.saveAnimeProgress).toHaveBeenLastCalledWith({ episodeId: 1, positionSeconds: 100, durationSeconds: 1440, watched: true });
        });

        it('does not save before the duration is known', () => {
            render(<AnimePlayer />);
            const video = getVideo();
            Object.defineProperty(video, 'duration', { value: Number.NaN, configurable: true });
            fireEvent.pause(video);
            expect(mock.api.saveAnimeProgress).not.toHaveBeenCalled();
        });
    });

    describe('closing', () => {
        it('saves, closes and refreshes the library', async () => {
            const user = userEvent.setup();
            render(<AnimePlayer />);
            setPlayback(getVideo(), 700, 1440);

            await user.click(screen.getByRole('button', { name: 'CLOSE' }));

            expect(mock.api.saveAnimeProgress).toHaveBeenCalledWith({ episodeId: 1, positionSeconds: 700, durationSeconds: 1440, watched: false });
            expect(useAnimeStore.getState().playing).toBeNull();
            expect(mock.api.listAnimeLibrary).toHaveBeenCalledTimes(1);
        });

        it('closes with Escape and ignores other keys', () => {
            render(<AnimePlayer />);
            setPlayback(getVideo(), 10, 1440);
            fireEvent.keyDown(window, { key: 'Enter' });
            expect(useAnimeStore.getState().playing).not.toBeNull();

            act(() => {
                fireEvent.keyDown(window, { key: 'Escape' });
            });
            expect(useAnimeStore.getState().playing).toBeNull();
            expect(mock.api.saveAnimeProgress).toHaveBeenCalledTimes(1);
        });

        it('stops listening for Escape once it is gone', () => {
            const { unmount } = render(<AnimePlayer />);
            unmount();
            fireEvent.keyDown(window, { key: 'Escape' });
            expect(mock.api.saveAnimeProgress).not.toHaveBeenCalled();
        });
    });

    describe('next episode', () => {
        it('offers the next one when it is downloaded and plays it', async () => {
            const user = userEvent.setup();
            render(<AnimePlayer />);
            setPlayback(getVideo(), 900, 1440);

            await user.click(screen.getByRole('button', { name: 'NEXT EPISODE' }));

            expect(mock.api.saveAnimeProgress).toHaveBeenCalledWith({ episodeId: 1, positionSeconds: 900, durationSeconds: 1440, watched: false });
            expect(useAnimeStore.getState().playing).toEqual({ animeId: 5, episodeId: 2 });
        });

        it('starts the new episode on a fresh video', async () => {
            const user = userEvent.setup();
            render(<AnimePlayer />);
            const first = getVideo();
            await user.click(screen.getByRole('button', { name: 'NEXT EPISODE' }));
            const second = getVideo();
            expect(second).not.toBe(first);
            expect(second).toHaveAttribute('src', expect.stringMatching(/^pullwave-media:\/\/episode\/2\?v=\d+$/));
            expect(screen.getByRole('dialog', { name: 'Naruto · EP 2' })).toBeInTheDocument();
        });

        it('keeps the stage that goes to fullscreen in the page when the episode changes, so the browser does not leave fullscreen', async () => {
            const user = userEvent.setup();
            render(<AnimePlayer />);
            const stage = getVideo().parentElement as HTMLElement;
            const dialog = screen.getByRole('dialog');
            expect(stage).toHaveClass('player__stage');

            await user.click(screen.getByRole('button', { name: 'NEXT EPISODE' }));

            expect(stage.isConnected).toBe(true);
            expect(getVideo().parentElement).toBe(stage);
            expect(screen.getByRole('dialog', { name: 'Naruto · EP 2' })).toBe(dialog);
            expect(within(stage).getByRole('button', { name: 'Fullscreen' })).toBeInTheDocument();
            expect(within(stage).queryByRole('button', { name: 'NEXT EPISODE' })).not.toBeInTheDocument();
            expect(within(dialog).getByRole('heading', { name: 'Naruto · EP 2' })).toBeInTheDocument();
        });

        it('keeps the stage in the page when the previous episode is played too', async () => {
            const user = userEvent.setup();
            useAnimeStore.setState({ playing: { animeId: 5, episodeId: 2 } });
            render(<AnimePlayer />);
            const stage = getVideo().parentElement as HTMLElement;

            await user.click(screen.getByRole('button', { name: 'PREVIOUS EPISODE' }));

            expect(useAnimeStore.getState().playing).toEqual({ animeId: 5, episodeId: 1 });
            expect(stage.isConnected).toBe(true);
            expect(getVideo().parentElement).toBe(stage);
            expect(getVideo()).toHaveAttribute('src', expect.stringMatching(/^pullwave-media:\/\/episode\/1\?v=\d+$/));
        });

        it('does not offer it when the next episode is not downloaded or there is none', () => {
            useAnimeStore.setState({ playing: { animeId: 5, episodeId: 2 } });
            const { unmount } = render(<AnimePlayer />);
            expect(screen.queryByRole('button', { name: 'NEXT EPISODE' })).not.toBeInTheDocument();
            unmount();

            useAnimeStore.setState({ library: [makeAnime([SECOND], { id: 5 })], playing: { animeId: 5, episodeId: 2 } });
            render(<AnimePlayer />);
            expect(screen.queryByRole('button', { name: 'NEXT EPISODE' })).not.toBeInTheDocument();
        });
    });

    describe('the next episode that starts by itself', () => {
        function endEpisode(): void {
            const video = getVideo();
            setPlayback(video, 1440, 1440);
            act(() => {
                fireEvent.ended(video);
            });
        }

        it('shows no panel while the episode plays', () => {
            render(<AnimePlayer />);
            expect(screen.queryByRole('region', { name: 'NEXT EPISODE' })).not.toBeInTheDocument();
        });

        it('shows the panel of the next episode over the video when the episode ends, after saving it as watched', () => {
            render(<AnimePlayer />);
            endEpisode();
            expect(mock.api.saveAnimeProgress).toHaveBeenLastCalledWith({ episodeId: 1, positionSeconds: 1440, durationSeconds: 1440, watched: true });
            const panel = screen.getByRole('region', { name: 'NEXT EPISODE' });
            expect(panel.parentElement).toHaveClass('player__stage');
            expect(within(panel).getByText('Naruto · EP 2')).toBeInTheDocument();
            expect(within(panel).getByText('Starts in 10s')).toBeInTheDocument();
        });

        it('shows the cover of the anime beside the name of the next episode', () => {
            render(<AnimePlayer />);
            endEpisode();
            const panel = screen.getByRole('region', { name: 'NEXT EPISODE' });
            expect(panel).toHaveClass('player__auto-next--cover');
            expect(panel.querySelector('.player__auto-next-cover')).toHaveAttribute('aria-hidden', 'true');
        });

        it('plays the next episode by itself when the count is over', () => {
            vi.useFakeTimers();
            try {
                render(<AnimePlayer />);
                endEpisode();
                act(() => {
                    vi.advanceTimersByTime(AUTO_NEXT_DELAY_MS);
                });
                expect(useAnimeStore.getState().playing).toEqual({ animeId: 5, episodeId: 2 });
                expect(screen.getByRole('dialog', { name: 'Naruto · EP 2' })).toBeInTheDocument();
                expect(screen.queryByRole('region', { name: 'NEXT EPISODE' })).not.toBeInTheDocument();
            } finally {
                vi.useRealTimers();
            }
        });

        it('keeps the stage in the page when the next episode starts by itself, so a viewer in fullscreen stays in it', () => {
            vi.useFakeTimers();
            try {
                render(<AnimePlayer />);
                const stage = getVideo().parentElement as HTMLElement;
                const first = getVideo();
                Object.defineProperty(document, 'fullscreenElement', { value: stage, configurable: true });
                endEpisode();
                act(() => {
                    vi.advanceTimersByTime(AUTO_NEXT_DELAY_MS);
                });
                expect(useAnimeStore.getState().playing).toEqual({ animeId: 5, episodeId: 2 });
                expect(stage.isConnected).toBe(true);
                expect(document.fullscreenElement).toBe(stage);
                expect(getVideo()).not.toBe(first);
                expect(getVideo().parentElement).toBe(stage);
                expect(getVideo()).toHaveAttribute('src', expect.stringMatching(/^pullwave-media:\/\/episode\/2\?v=\d+$/));
            } finally {
                Object.defineProperty(document, 'fullscreenElement', { value: null, configurable: true });
                vi.useRealTimers();
            }
        });

        it('plays the next episode at once with PLAY NOW', async () => {
            const user = userEvent.setup();
            render(<AnimePlayer />);
            endEpisode();
            await user.click(screen.getByRole('button', { name: 'PLAY NOW' }));
            expect(useAnimeStore.getState().playing).toEqual({ animeId: 5, episodeId: 2 });
        });

        it('stays on the episode, with no panel, when the user cancels', () => {
            vi.useFakeTimers();
            try {
                render(<AnimePlayer />);
                endEpisode();
                fireEvent.click(screen.getByRole('button', { name: 'CANCEL' }));
                expect(screen.queryByRole('region', { name: 'NEXT EPISODE' })).not.toBeInTheDocument();
                act(() => {
                    vi.advanceTimersByTime(AUTO_NEXT_DELAY_MS);
                });
                expect(useAnimeStore.getState().playing).toEqual({ animeId: 5, episodeId: 1 });
            } finally {
                vi.useRealTimers();
            }
        });

        it('stays on the episode when the user plays it again before the count is over', () => {
            render(<AnimePlayer />);
            endEpisode();
            act(() => {
                fireEvent.play(getVideo());
            });
            expect(screen.queryByRole('region', { name: 'NEXT EPISODE' })).not.toBeInTheDocument();
            expect(useAnimeStore.getState().playing).toEqual({ animeId: 5, episodeId: 1 });
        });

        it('shows no panel when there is no next episode downloaded', () => {
            useAnimeStore.setState({ playing: { animeId: 5, episodeId: 2 } });
            render(<AnimePlayer />);
            endEpisode();
            expect(screen.queryByRole('region', { name: 'NEXT EPISODE' })).not.toBeInTheDocument();
        });

        it('shows no panel when it was turned off', () => {
            useUiPrefsStore.setState({ autoNext: false });
            render(<AnimePlayer />);
            endEpisode();
            expect(screen.queryByRole('region', { name: 'NEXT EPISODE' })).not.toBeInTheDocument();
        });

        it('is turned off and on from the settings of the player, and the choice is kept', async () => {
            const user = userEvent.setup();
            mock.api.listAnimeSubtitles.mockResolvedValue([]);
            render(<AnimePlayer />);
            await user.click(screen.getByRole('button', { name: 'Settings' }));
            const toggle = screen.getByRole('switch', { name: 'Next episode automatically' });
            expect(toggle).toHaveProperty('checked', true);
            await user.click(toggle);
            expect(useUiPrefsStore.getState().autoNext).toBe(false);
            expect(window.localStorage.getItem(AUTO_NEXT_STORAGE_KEY)).toBe('off');
            expect(screen.getByRole('switch', { name: 'Next episode automatically' })).toHaveProperty('checked', false);
            endEpisode();
            expect(screen.queryByRole('region', { name: 'NEXT EPISODE' })).not.toBeInTheDocument();
        });
    });

    describe('across the seasons of a series', () => {
        const seasonOne = makeAnime([makeEpisode({ id: 1, number: '1' }), makeEpisode({ id: 2, number: '2' })], { id: 5, title: 'Frieren', series: 'Frieren', season: 1 });
        const seasonTwo = makeAnime([makeEpisode({ id: 3, number: '1' }), makeEpisode({ id: 4, number: '2' })], { id: 6, title: 'Frieren Season 2', series: 'Frieren', season: 2 });

        beforeEach(() => {
            useAnimeStore.setState({ library: [seasonTwo, seasonOne] });
        });

        it('plays the first episode of the next season from the last one of the season', async () => {
            const user = userEvent.setup();
            useAnimeStore.setState({ playing: { animeId: 5, episodeId: 2 } });
            render(<AnimePlayer />);

            await user.click(screen.getByRole('button', { name: 'NEXT EPISODE' }));

            expect(useAnimeStore.getState().playing).toEqual({ animeId: 6, episodeId: 3 });
            expect(screen.getByRole('dialog', { name: 'Frieren Season 2 · EP 1' })).toBeInTheDocument();
        });

        it('plays the last episode of the previous season from the first one of the season', async () => {
            const user = userEvent.setup();
            useAnimeStore.setState({ playing: { animeId: 6, episodeId: 3 } });
            render(<AnimePlayer />);

            await user.click(screen.getByRole('button', { name: 'PREVIOUS EPISODE' }));

            expect(useAnimeStore.getState().playing).toEqual({ animeId: 5, episodeId: 2 });
            expect(screen.getByRole('dialog', { name: 'Frieren · EP 2' })).toBeInTheDocument();
        });

        it('does not offer a way out of the first and last seasons', () => {
            useAnimeStore.setState({ playing: { animeId: 6, episodeId: 4 } });
            const { unmount } = render(<AnimePlayer />);
            expect(screen.queryByRole('button', { name: 'NEXT EPISODE' })).not.toBeInTheDocument();
            unmount();

            useAnimeStore.setState({ playing: { animeId: 5, episodeId: 1 } });
            render(<AnimePlayer />);
            expect(screen.queryByRole('button', { name: 'PREVIOUS EPISODE' })).not.toBeInTheDocument();
        });
    });

    describe('previous episode', () => {
        it('offers the previous one when it is downloaded, saves and plays it', async () => {
            const user = userEvent.setup();
            useAnimeStore.setState({ playing: { animeId: 5, episodeId: 2 } });
            render(<AnimePlayer />);
            setPlayback(getVideo(), 300, 1440);

            await user.click(screen.getByRole('button', { name: 'PREVIOUS EPISODE' }));

            expect(mock.api.saveAnimeProgress).toHaveBeenCalledTimes(1);
            expect(mock.api.saveAnimeProgress).toHaveBeenCalledWith({ episodeId: 2, positionSeconds: 300, durationSeconds: 1440, watched: false });
            expect(useAnimeStore.getState().playing).toEqual({ animeId: 5, episodeId: 1 });
            expect(getVideo()).toHaveAttribute('src', expect.stringMatching(/^pullwave-media:\/\/episode\/1\?v=\d+$/));
            expect(screen.getByRole('dialog', { name: 'Naruto · EP 1' })).toBeInTheDocument();
        });

        it('offers both the previous and the next episode when both are downloaded, previous first', () => {
            const third = makeEpisode({ id: 3, number: '3', filePath: '/lib/Naruto/Naruto Episode 3.mp4' });
            useAnimeStore.setState({ library: [makeAnime([FIRST, SECOND, third], { id: 5, title: 'Naruto' })], playing: { animeId: 5, episodeId: 2 } });
            render(<AnimePlayer />);
            const labels = screen.getAllByRole('button').map((button) => {
                return button.textContent;
            });
            expect(labels.indexOf('PREVIOUS EPISODE')).toBeGreaterThanOrEqual(0);
            expect(labels.indexOf('PREVIOUS EPISODE')).toBeLessThan(labels.indexOf('NEXT EPISODE'));
        });

        it('does not offer it on the first episode, when the previous is not downloaded or is not there', () => {
            const { unmount } = render(<AnimePlayer />);
            expect(screen.queryByRole('button', { name: 'PREVIOUS EPISODE' })).not.toBeInTheDocument();
            unmount();

            const missing = makeEpisode({ id: 1, number: '1', status: 'queued', filePath: null });
            useAnimeStore.setState({ library: [makeAnime([missing, SECOND], { id: 5 })], playing: { animeId: 5, episodeId: 2 } });
            render(<AnimePlayer />);
            expect(screen.queryByRole('button', { name: 'PREVIOUS EPISODE' })).not.toBeInTheDocument();
        });
    });

    it('tells the user when the video cannot be played', () => {
        render(<AnimePlayer />);
        fireEvent.error(getVideo());
        expect(screen.getByRole('alert')).toHaveTextContent('This video could not be played. Its format may not be supported by the app.');
    });

    it('forgets the error when another episode starts', async () => {
        const user = userEvent.setup();
        render(<AnimePlayer />);
        fireEvent.error(getVideo());
        await user.click(screen.getByRole('button', { name: 'NEXT EPISODE' }));
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    describe('subtitles', () => {
        it('asks for the subtitles of the episode', async () => {
            render(<AnimePlayer />);
            await subtitleMenu();
            expect(mock.api.listAnimeSubtitles).toHaveBeenCalledTimes(1);
            expect(mock.api.listAnimeSubtitles).toHaveBeenCalledWith(1);
        });

        it('adds a track for each subtitle of the episode, the first one showing', async () => {
            useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, animeSubtitles: 'default' } });
            mock.api.listAnimeSubtitles.mockResolvedValue([ENGLISH, JAPANESE, IMPORTED]);
            render(<AnimePlayer />);
            await subtitleOption('Japanese');

            expect(
                trackElements().map((track) => {
                    return [track.id, track.getAttribute('src'), track.getAttribute('label'), track.hasAttribute('default')];
                })
            ).toEqual([
                ['default', 'pullwave-media://subtitle/1', 'English', true],
                ['subtitle-Japanese', 'pullwave-media://subtitle/1/subtitle-Japanese', 'Japanese', false],
                ['import-aula', 'pullwave-media://subtitle/1/import-aula', 'aula', false]
            ]);
            expect(openedSubtitleMenu()).toHaveValue('default');
        });

        it('has no track and no subtitle control when the episode has no subtitles', async () => {
            mock.api.listAnimeSubtitles.mockResolvedValue([]);
            render(<AnimePlayer />);
            await act(async () => {
                await Promise.resolve();
            });
            expect(trackElements()).toEqual([]);
            expect(screen.queryByRole('combobox', { name: 'Subtitles' })).not.toBeInTheDocument();
        });

        it('shows the subtitle the viewer picks and remembers it for the episode', async () => {
            mock.api.listAnimeSubtitles.mockResolvedValue([ENGLISH, JAPANESE]);
            const user = userEvent.setup();
            render(<AnimePlayer />);
            await subtitleOption('Japanese');

            await user.selectOptions(openedSubtitleMenu(), 'subtitle-Japanese');
            expect(openedSubtitleMenu()).toHaveValue('subtitle-Japanese');
            expect(
                trackElements().map((track) => {
                    return track.hasAttribute('default');
                })
            ).toEqual([false, true]);
            expect(window.localStorage.getItem('pullwave-subtitle-1')).toBe('subtitle-Japanese');

            await user.selectOptions(openedSubtitleMenu(), 'off');
            expect(window.localStorage.getItem('pullwave-subtitle-1')).toBe('off');
        });

        it('uses what the viewer chose the last time they watched the episode', async () => {
            window.localStorage.setItem('pullwave-subtitle-1', 'subtitle-Japanese');
            mock.api.listAnimeSubtitles.mockResolvedValue([ENGLISH, JAPANESE]);
            render(<AnimePlayer />);
            await subtitleOption('Japanese');
            expect(openedSubtitleMenu()).toHaveValue('subtitle-Japanese');
        });

        it('keeps the subtitles off when the viewer turned them off before', async () => {
            window.localStorage.setItem('pullwave-subtitle-1', 'off');
            mock.api.listAnimeSubtitles.mockResolvedValue([ENGLISH, JAPANESE]);
            render(<AnimePlayer />);
            await subtitleOption('Japanese');
            expect(openedSubtitleMenu()).toHaveValue('off');
        });

        it('falls back to the first subtitle when the one chosen before is gone', async () => {
            useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, animeSubtitles: 'default' } });
            window.localStorage.setItem('pullwave-subtitle-1', 'subtitle-Korean');
            mock.api.listAnimeSubtitles.mockResolvedValue([ENGLISH, JAPANESE]);
            render(<AnimePlayer />);
            await subtitleOption('Japanese');
            expect(openedSubtitleMenu()).toHaveValue('default');
        });

        describe('in the language of the settings', () => {
            const SOURCE_ENGLISH: AnimeSubtitleTrack = { id: 'subtitle-English', label: 'English', kind: 'source' };

            it('opens with the subtitle in that language, wherever it is in the list, and does not take it for a choice of the viewer', async () => {
                useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, language: 'en', animeSubtitles: 'German' } });
                mock.api.listAnimeSubtitles.mockResolvedValue([ENGLISH, ARABIC, GERMAN]);
                render(<AnimePlayer />);
                await subtitleOption('German');

                expect(openedSubtitleMenu()).toHaveValue('translated-German');
                expect(shownTracks()).toEqual(['translated-German']);
                expect(window.localStorage.getItem('pullwave-subtitle-1')).toBeNull();
            });

            it('follows the language of the app when the settings say so', async () => {
                useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, language: 'en', animeSubtitles: 'auto' } });
                mock.api.listAnimeSubtitles.mockResolvedValue([ARABIC, SOURCE_ENGLISH]);
                render(<AnimePlayer />);
                await subtitleOption('English');

                expect(openedSubtitleMenu()).toHaveValue('subtitle-English');
                expect(shownTracks()).toEqual(['subtitle-English']);
            });

            it('opens with the first subtitle when the settings leave the choice to ani-cli', async () => {
                useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, language: 'en', animeSubtitles: 'default' } });
                mock.api.listAnimeSubtitles.mockResolvedValue([ARABIC, SOURCE_ENGLISH]);
                render(<AnimePlayer />);
                await subtitleOption('English');

                expect(openedSubtitleMenu()).toHaveValue('subtitle-Arabic');
                expect(shownTracks()).toEqual(['subtitle-Arabic']);
            });

            it('follows a change of the settings while the episode is open', async () => {
                useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, language: 'en', animeSubtitles: 'English' } });
                mock.api.listAnimeSubtitles.mockResolvedValue([ENGLISH, ARABIC, GERMAN]);
                render(<AnimePlayer />);
                await subtitleOption('German');
                expect(shownTracks()).toEqual(['default']);

                act(() => {
                    useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, language: 'en', animeSubtitles: 'German' } });
                });

                await vi.waitFor(() => {
                    expect(shownTracks()).toEqual(['translated-German']);
                });
            });

            describe('translated while the episode is open', () => {
                function translation(status: 'running' | 'done' | 'error'): void {
                    useAnimeStore.setState({ translationUpdates: { 1: { episodeId: 1, language: 'German', status, done: 0, total: 1, reason: null } } });
                }

                async function openedWhileTranslating(): Promise<void> {
                    useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, language: 'en', animeSubtitles: 'German' } });
                    mock.api.listAnimeSubtitles.mockResolvedValueOnce([ENGLISH, ARABIC]).mockResolvedValueOnce([ENGLISH, ARABIC, GERMAN]);
                    translation('running');
                    render(<AnimePlayer />);
                    await subtitleOption('Arabic');
                }

                it('shows the subtitle once the translation ends, without taking it for a choice of the viewer', async () => {
                    await openedWhileTranslating();
                    expect(shownTracks()).toEqual(['default']);

                    act(() => {
                        translation('done');
                    });

                    await vi.waitFor(() => {
                        expect(shownTracks()).toEqual(['translated-German']);
                    });
                    expect(mock.api.listAnimeSubtitles.mock.calls).toEqual([[1], [1]]);
                    expect(window.localStorage.getItem('pullwave-subtitle-1')).toBeNull();
                });

                it.each([
                    ['subtitle-Arabic', ['subtitle-Arabic']],
                    ['off', []]
                ] as const)('only adds it to the list when the viewer chose %s', async (choice, shown) => {
                    window.localStorage.setItem('pullwave-subtitle-1', choice);
                    await openedWhileTranslating();

                    act(() => {
                        translation('done');
                    });

                    await vi.waitFor(() => {
                        expect(
                            trackElements().map((track) => {
                                return track.id;
                            })
                        ).toEqual(['default', 'subtitle-Arabic', 'translated-German']);
                    });
                    expect(shownTracks()).toEqual(shown);
                    expect(window.localStorage.getItem('pullwave-subtitle-1')).toBe(choice);
                });

                it('does not read the subtitles again when the translation fails', async () => {
                    await openedWhileTranslating();
                    await act(async () => {
                        translation('error');
                        await Promise.resolve();
                    });
                    expect(mock.api.listAnimeSubtitles.mock.calls).toEqual([[1]]);
                });
            });

            it('keeps what the viewer chose for the episode in another language', async () => {
                useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, language: 'en', animeSubtitles: 'German' } });
                window.localStorage.setItem('pullwave-subtitle-1', 'subtitle-Arabic');
                mock.api.listAnimeSubtitles.mockResolvedValue([ENGLISH, ARABIC, GERMAN]);
                render(<AnimePlayer />);
                await subtitleOption('German');

                expect(openedSubtitleMenu()).toHaveValue('subtitle-Arabic');
                expect(shownTracks()).toEqual(['subtitle-Arabic']);
            });
        });

        it('does not use a list that arrives after the player was closed', async () => {
            let resolve: (tracks: AnimeSubtitleTrack[]) => void = () => {
                return undefined;
            };
            mock.api.listAnimeSubtitles.mockReturnValue(
                new Promise<AnimeSubtitleTrack[]>((done) => {
                    resolve = done;
                })
            );
            const { unmount } = render(<AnimePlayer />);
            unmount();
            await act(async () => {
                resolve([ENGLISH, JAPANESE]);
                await Promise.resolve();
            });
            expect(document.querySelector('track')).toBeNull();
        });

        it('asks again for the subtitles of the next episode', async () => {
            const user = userEvent.setup();
            render(<AnimePlayer />);
            await subtitleMenu();
            await user.click(screen.getByRole('button', { name: 'NEXT EPISODE' }));
            expect(mock.api.listAnimeSubtitles).toHaveBeenLastCalledWith(2);
        });
    });

    describe('loading a subtitle', () => {
        it('asks the app to load a file for this episode, and shows the new subtitle', async () => {
            mock.api.listAnimeSubtitles.mockResolvedValue([ENGLISH]);
            mock.api.importAnimeSubtitle.mockResolvedValue({ ok: true, tracks: [ENGLISH, IMPORTED], imported: IMPORTED });
            const user = userEvent.setup();
            render(<AnimePlayer />);
            await openManager();

            await user.click(screen.getByRole('button', { name: 'LOAD SUBTITLE' }));

            expect(mock.api.importAnimeSubtitle).toHaveBeenCalledTimes(1);
            expect(mock.api.importAnimeSubtitle).toHaveBeenCalledWith(1);
            expect(await subtitleOption('aula')).toBeInTheDocument();
            expect(openedSubtitleMenu()).toHaveValue('import-aula');
            expect(window.localStorage.getItem('pullwave-subtitle-1')).toBe('import-aula');
            expect(document.querySelector('track[id="import-aula"]')).toHaveAttribute('src', 'pullwave-media://subtitle/1/import-aula');
            expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        });

        it('shows the subtitle loaded for an episode that had none', async () => {
            mock.api.listAnimeSubtitles.mockResolvedValue([]);
            mock.api.importAnimeSubtitle.mockResolvedValue({ ok: true, tracks: [IMPORTED], imported: IMPORTED });
            const user = userEvent.setup();
            render(<AnimePlayer />);
            await openManager();
            await user.click(screen.getByRole('button', { name: 'LOAD SUBTITLE' }));
            expect(await subtitleMenu()).toHaveValue('import-aula');
        });

        it('does nothing when the user gives up', async () => {
            mock.api.importAnimeSubtitle.mockResolvedValue({ ok: false, reason: 'cancelled' });
            const user = userEvent.setup();
            render(<AnimePlayer />);
            await openManager();
            await user.click(screen.getByRole('button', { name: 'LOAD SUBTITLE' }));
            expect(screen.queryByRole('alert')).not.toBeInTheDocument();
            expect(openedSubtitleMenu()).toHaveValue('default');
            expect(window.localStorage.getItem('pullwave-subtitle-1')).toBeNull();
        });

        it.each([
            ['unsupported', 'This file is not a subtitle the player understands. Use a .vtt or .srt file.'],
            ['too-large', 'This subtitle file is too large.'],
            ['unreadable', 'The subtitle file could not be read.'],
            ['missing', 'This episode is no longer in the library.'],
            ['busy', 'The subtitle of this episode is being created. Wait for it to end to load another one.']
        ] as const)('says why it could not load the file (%s)', async (reason, message) => {
            mock.api.importAnimeSubtitle.mockResolvedValue({ ok: false, reason });
            const user = userEvent.setup();
            render(<AnimePlayer />);
            await openManager();
            await user.click(screen.getByRole('button', { name: 'LOAD SUBTITLE' }));
            expect(screen.getByRole('alert')).toHaveTextContent(message);
        });

        it.each(['queued', 'running', 'paused'] as const)('turns off loading a file while the subtitle of this episode is %s in the line of creation', async (status) => {
            useAnimeStore.setState({ generationUpdates: { 1: { episodeId: 1, language: 'Japanese', status, done: 0, total: 0, reason: null } } });
            const user = userEvent.setup();
            render(<AnimePlayer />);
            await openManager();
            const load = screen.getByRole('button', { name: 'LOAD SUBTITLE' });
            expect(load).toBeDisabled();
            expect(screen.getByTestId('subtitle-load-blocked')).toHaveTextContent('The subtitle of this episode is being created. Wait for it to end to load another one.');
            await user.click(load);
            expect(mock.api.importAnimeSubtitle).not.toHaveBeenCalled();
        });

        it.each(['done', 'error', 'cancelled'] as const)('lets a file be loaded when the subtitle of this episode is %s', async (status) => {
            useAnimeStore.setState({ generationUpdates: { 1: { episodeId: 1, language: 'Japanese', status, done: 0, total: 0, reason: null } } });
            render(<AnimePlayer />);
            await openManager();
            expect(screen.getByRole('button', { name: 'LOAD SUBTITLE' })).toBeEnabled();
            expect(screen.queryByTestId('subtitle-load-blocked')).not.toBeInTheDocument();
        });

        it('lets a file be loaded while the subtitle of another episode is being created', async () => {
            useAnimeStore.setState({ generationUpdates: { 2: { episodeId: 2, language: 'Japanese', status: 'running', done: 0, total: 0, reason: null } } });
            render(<AnimePlayer />);
            await openManager();
            expect(screen.getByRole('button', { name: 'LOAD SUBTITLE' })).toBeEnabled();
        });

        it('offers the subtitle created for this episode once its creation ends, without closing the player', async () => {
            const created: AnimeSubtitleTrack = { id: 'generated-Japanese', label: 'Japanese', kind: 'generated' };
            mock.api.listAnimeSubtitles.mockResolvedValueOnce([]).mockResolvedValueOnce([created]);
            useAnimeStore.setState({ generationUpdates: { 1: { episodeId: 1, language: 'Japanese', status: 'running', done: 0, total: 0, reason: null } } });
            render(<AnimePlayer />);
            await vi.waitFor(() => {
                expect(mock.api.listAnimeSubtitles).toHaveBeenCalledTimes(1);
            });
            act(() => {
                useAnimeStore.setState({ generationUpdates: { 1: { episodeId: 1, language: 'Japanese', status: 'done', done: 1, total: 1, reason: null } } });
            });
            await vi.waitFor(() => {
                expect(document.querySelector('track[id="generated-Japanese"]')).toHaveAttribute('src', 'pullwave-media://subtitle/1/generated-Japanese');
            });
            expect(mock.api.listAnimeSubtitles).toHaveBeenCalledTimes(2);
            expect(mock.api.listAnimeSubtitles).toHaveBeenLastCalledWith(1);
        });

        it('does not read the subtitles again when the creation of this episode ends without one', async () => {
            useAnimeStore.setState({ generationUpdates: { 1: { episodeId: 1, language: 'Japanese', status: 'running', done: 0, total: 0, reason: null } } });
            render(<AnimePlayer />);
            await vi.waitFor(() => {
                expect(mock.api.listAnimeSubtitles).toHaveBeenCalledTimes(1);
            });
            act(() => {
                useAnimeStore.setState({ generationUpdates: { 1: { episodeId: 1, language: 'Japanese', status: 'error', done: 0, total: 0, reason: 'no-audio' } } });
            });
            await Promise.resolve();
            expect(mock.api.listAnimeSubtitles).toHaveBeenCalledTimes(1);
        });

        it('turns loading a file on again once the creation of this episode ends', async () => {
            useAnimeStore.setState({ generationUpdates: { 1: { episodeId: 1, language: 'Japanese', status: 'running', done: 0, total: 0, reason: null } } });
            render(<AnimePlayer />);
            await openManager();
            expect(screen.getByRole('button', { name: 'LOAD SUBTITLE' })).toBeDisabled();
            act(() => {
                useAnimeStore.setState({ generationUpdates: { 1: { episodeId: 1, language: 'Japanese', status: 'done', done: 1, total: 1, reason: null } } });
            });
            expect(screen.getByRole('button', { name: 'LOAD SUBTITLE' })).toBeEnabled();
        });

        it('forgets the message after a file loads', async () => {
            mock.api.importAnimeSubtitle.mockResolvedValueOnce({ ok: false, reason: 'unsupported' });
            mock.api.importAnimeSubtitle.mockResolvedValueOnce({ ok: true, tracks: [ENGLISH, IMPORTED], imported: IMPORTED });
            const user = userEvent.setup();
            render(<AnimePlayer />);
            await openManager();
            await user.click(screen.getByRole('button', { name: 'LOAD SUBTITLE' }));
            expect(screen.getByRole('alert')).toBeInTheDocument();
            await user.click(screen.getByRole('button', { name: 'LOAD SUBTITLE' }));
            await subtitleOption('aula');
            expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        });
    });

    describe('checking for subtitles the source offers', () => {
        const PORTUGUESE: AnimeSubtitleTrack = { id: 'subtitle-Portuguese', label: 'Portuguese', kind: 'source' };

        async function ready() {
            const user = userEvent.setup();
            render(<AnimePlayer />);
            await openManager();
            return user;
        }

        it('has a button next to LOAD SUBTITLE, in the window of the subtitles', async () => {
            await ready();
            expect(screen.getByRole('dialog', { name: 'Manage subtitles' })).toContainElement(screen.getByRole('button', { name: 'CHECK SUBTITLES' }));
            expect(screen.getByRole('button', { name: 'CHECK SUBTITLES' })).toBeEnabled();
            expect(screen.getByRole('button', { name: 'LOAD SUBTITLE' })).toBeInTheDocument();
            expect(mock.api.checkAnimeSubtitles).not.toHaveBeenCalled();
        });

        it('asks about the episode that is playing and shows the subtitles that came in its list', async () => {
            mock.api.checkAnimeSubtitles.mockResolvedValue({ ok: true, added: ['Portuguese'], tracks: [ENGLISH, PORTUGUESE] });
            const user = await ready();

            await user.click(screen.getByRole('button', { name: 'CHECK SUBTITLES' }));

            expect(mock.api.checkAnimeSubtitles).toHaveBeenCalledTimes(1);
            expect(mock.api.checkAnimeSubtitles).toHaveBeenCalledWith(1);
            expect(await subtitleOption('Portuguese')).toBeInTheDocument();
            expect(document.querySelector('track[id="subtitle-Portuguese"]')).toHaveAttribute('src', 'pullwave-media://subtitle/1/subtitle-Portuguese');
            expect(openedSubtitleMenu()).toHaveValue('default');
        });

        it('says which subtitles came with a notice of the app, not with a message in the player', async () => {
            mock.api.checkAnimeSubtitles.mockResolvedValue({ ok: true, added: ['Portuguese'], tracks: [ENGLISH, PORTUGUESE] });
            const user = await ready();
            await user.click(screen.getByRole('button', { name: 'CHECK SUBTITLES' }));
            await subtitleOption('Portuguese');

            expect(useAppStore.getState().notice).toEqual({ kind: 'info', message: 'NEW SUBTITLES ADDED (1): Portuguese' });
            expect(screen.queryByRole('status')).not.toBeInTheDocument();
            expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        });

        it('lists the names of every subtitle that came', async () => {
            mock.api.checkAnimeSubtitles.mockResolvedValue({ ok: true, added: ['Portuguese', 'Spanish'], tracks: [ENGLISH, PORTUGUESE, { id: 'subtitle-Spanish', label: 'Spanish', kind: 'source' }] });
            const user = await ready();
            await user.click(screen.getByRole('button', { name: 'CHECK SUBTITLES' }));
            await subtitleOption('Spanish');
            expect(useAppStore.getState().notice).toEqual({ kind: 'info', message: 'NEW SUBTITLES ADDED (2): Portuguese, Spanish' });
        });

        it('says there is nothing new when the source offers no others, and keeps the list', async () => {
            mock.api.checkAnimeSubtitles.mockResolvedValue({ ok: true, added: [], tracks: [ENGLISH, JAPANESE] });
            const user = await ready();
            await user.click(screen.getByRole('button', { name: 'CHECK SUBTITLES' }));
            await vi.waitFor(() => {
                expect(useAppStore.getState().notice).toEqual({ kind: 'info', message: 'NO NEW SUBTITLES: THE SOURCE OFFERS NO OTHERS.' });
            });
            expect(await subtitleOption('Japanese')).toBeInTheDocument();
        });

        it('shows that it is checking, with the button off, until the answer comes', async () => {
            let answer: (value: { ok: true; added: string[]; tracks: AnimeSubtitleTrack[] }) => void = () => {
                return undefined;
            };
            mock.api.checkAnimeSubtitles.mockReturnValue(
                new Promise((resolve) => {
                    answer = resolve;
                })
            );
            const user = await ready();
            await user.click(screen.getByRole('button', { name: 'CHECK SUBTITLES' }));
            expect(screen.getByRole('button', { name: 'CHECKING…' })).toBeDisabled();
            expect(useAppStore.getState().notice).toBeNull();

            await act(async () => {
                answer({ ok: true, added: [], tracks: [ENGLISH] });
            });
            expect(screen.getByRole('button', { name: 'CHECK SUBTITLES' })).toBeEnabled();
            expect(useAppStore.getState().notice).toEqual({ kind: 'info', message: 'NO NEW SUBTITLES: THE SOURCE OFFERS NO OTHERS.' });
        });

        it('says why it could not check, as an error notice in the words used for the errors of the section', async () => {
            mock.api.checkAnimeSubtitles.mockResolvedValue({ ok: false, reason: 'failed', error: { code: 'BLOCKED', raw: '403' } });
            const user = await ready();
            await user.click(screen.getByRole('button', { name: 'CHECK SUBTITLES' }));
            await vi.waitFor(() => {
                expect(useAppStore.getState().notice).toEqual({ kind: 'error', message: 'Could not check the subtitles. The source blocked the request. Try again later.' });
            });
            expect(screen.getByRole('button', { name: 'CHECK SUBTITLES' })).toBeEnabled();
            expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        });

        it('says when the video of the episode is not on the disk', async () => {
            mock.api.checkAnimeSubtitles.mockResolvedValue({ ok: false, reason: 'missing' });
            const user = await ready();
            await user.click(screen.getByRole('button', { name: 'CHECK SUBTITLES' }));
            await vi.waitFor(() => {
                expect(useAppStore.getState().notice).toEqual({ kind: 'error', message: 'The video of this episode is not on the disk, so there is nothing to add subtitles to.' });
            });
        });

        it('puts the message of a new check in place of the last one', async () => {
            mock.api.checkAnimeSubtitles.mockResolvedValueOnce({ ok: false, reason: 'missing' });
            mock.api.checkAnimeSubtitles.mockResolvedValueOnce({ ok: true, added: [], tracks: [ENGLISH] });
            const user = await ready();
            await user.click(screen.getByRole('button', { name: 'CHECK SUBTITLES' }));
            await vi.waitFor(() => {
                expect(useAppStore.getState().notice?.kind).toBe('error');
            });
            await user.click(screen.getByRole('button', { name: 'CHECK SUBTITLES' }));
            await vi.waitFor(() => {
                expect(useAppStore.getState().notice).toEqual({ kind: 'info', message: 'NO NEW SUBTITLES: THE SOURCE OFFERS NO OTHERS.' });
            });
            expect(useAppStore.getState().toasts).toEqual([]);
        });

        describe('in another language', () => {
            const BRAZIL: AnimeSubtitleTrack = { id: 'subtitle-Portuguese (- Portuguese(Brazil))', label: 'Portuguese (- Portuguese(Brazil))', kind: 'source' };
            const LATIN: AnimeSubtitleTrack = { id: 'subtitle-Spanish (- Spanish(Latin America))', label: 'Spanish (- Spanish(Latin America))', kind: 'source' };

            beforeEach(() => {
                useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, language: 'pt' } });
            });

            it('writes the names of the subtitles of the source in the language of the app, in the menu of the player', async () => {
                mock.api.listAnimeSubtitles.mockResolvedValue([ENGLISH, BRAZIL, LATIN, IMPORTED]);
                render(<AnimePlayer />);
                const menu = await subtitleMenu({ gear: 'Configurações', menu: 'Legendas' });
                expect(Array.from(menu.querySelectorAll('option')).map((option) => {
                    return option.textContent;
                })).toEqual(expect.arrayContaining(['Inglês', 'Português (Brasil)', 'Espanhol (América Latina)', 'aula']));
                expect(screen.queryByRole('option', { name: 'Portuguese (- Portuguese(Brazil))' })).not.toBeInTheDocument();
            });

            it('keeps the name the file has in the <track> and writes the new ones with the same names in the notice', async () => {
                mock.api.listAnimeSubtitles.mockResolvedValue([ENGLISH]);
                mock.api.checkAnimeSubtitles.mockResolvedValue({ ok: true, added: ['Portuguese (- Portuguese(Brazil))', 'Spanish (- Spanish(Latin America))'], tracks: [ENGLISH, BRAZIL, LATIN] });
                const user = userEvent.setup();
                render(<AnimePlayer />);
                await openManager({ gear: 'Configurações', manage: 'GERENCIAR LEGENDAS', dialog: 'Gerenciar legendas' });
                await user.click(screen.getByRole('button', { name: 'VERIFICAR LEGENDAS' }));

                await vi.waitFor(() => {
                    expect(useAppStore.getState().notice).toEqual({ kind: 'info', message: 'NOVAS LEGENDAS ADICIONADAS (2): Português (Brasil), Espanhol (América Latina)' });
                });
                expect(document.querySelector('track[id="subtitle-Portuguese (- Portuguese(Brazil))"]')).toHaveAttribute('label', 'Portuguese (- Portuguese(Brazil))');
                expect(document.querySelector('track[id="subtitle-Portuguese (- Portuguese(Brazil))"]')).toHaveAttribute(
                    'src',
                    'pullwave-media://subtitle/1/subtitle-Portuguese%20(-%20Portuguese(Brazil))'
                );
            });
        });

        describe('how long the notice stays on the screen', () => {
            afterEach(() => {
                vi.useRealTimers();
            });

            async function checkWithToast(response: Parameters<typeof mock.api.checkAnimeSubtitles.mockResolvedValue>[0]) {
                mock.api.checkAnimeSubtitles.mockResolvedValue(response);
                render(
                    <>
                        <AnimePlayer />
                        <Toast />
                    </>
                );
                await openManager();
                vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
                await act(async () => {
                    fireEvent.click(screen.getByRole('button', { name: 'CHECK SUBTITLES' }));
                });
            }

            it('is the toast of the app, and an information goes away by itself after 5 seconds', async () => {
                expect(INFO_NOTICE_MS).toBe(5000);
                await checkWithToast({ ok: true, added: [], tracks: [ENGLISH] });
                const toast = screen.getByRole('status');
                expect(toast).toHaveClass('toast', 'toast--info');
                expect(toast).toHaveTextContent('NO NEW SUBTITLES: THE SOURCE OFFERS NO OTHERS.');
                act(() => {
                    vi.advanceTimersByTime(INFO_NOTICE_MS - 1);
                });
                expect(screen.getByRole('status')).toBeInTheDocument();
                act(() => {
                    vi.advanceTimersByTime(1);
                });
                expect(screen.queryByRole('status')).not.toBeInTheDocument();
                expect(useAppStore.getState().notice).toBeNull();
            });

            it('keeps an error until it is dismissed', async () => {
                await checkWithToast({ ok: false, reason: 'missing' });
                act(() => {
                    vi.advanceTimersByTime(INFO_NOTICE_MS * 10);
                });
                const toast = screen.getByRole('alert');
                expect(toast).toHaveClass('toast', 'toast--error');
                expect(toast).toHaveTextContent('The video of this episode is not on the disk, so there is nothing to add subtitles to.');
                fireEvent.click(screen.getByRole('button', { name: 'Dismiss notification' }));
                expect(screen.queryByRole('alert')).not.toBeInTheDocument();
            });
        });
    });
});

describe('AnimePlayer and the window of the subtitles', () => {
    const SPANISH: AnimeSubtitleTrack = { id: 'translated-Spanish', label: 'Spanish', kind: 'translated' };
    const SUBTITLE_BUTTONS = ['LOAD SUBTITLE', 'CHECK SUBTITLES', 'TRANSLATE SUBTITLE', 'CREATE SUBTITLE'];

    beforeEach(() => {
        mock.api.listAnimeSubtitles.mockResolvedValue([ENGLISH, JAPANESE]);
        mock.api.estimateAnimeSubtitleTranslation.mockResolvedValue({ ok: true, cues: 12, batches: 1, approxTokens: 350 });
    });

    it('has no subtitle button in the header, only the ones of the episodes and the one that closes', async () => {
        render(<AnimePlayer />);
        await act(async () => {
            await Promise.resolve();
            await Promise.resolve();
        });
        SUBTITLE_BUTTONS.forEach((name) => {
            expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
        });
        const header = screen.getByRole('heading', { name: 'Naruto · EP 1' }).closest('header') as HTMLElement;
        expect(within(header).getAllByRole('button').map((button) => {
            return button.textContent;
        })).toEqual(['NEXT EPISODE', 'CLOSE']);
    });

    it('has the way into the window in the gear of the player, also for an episode with no subtitles', async () => {
        mock.api.listAnimeSubtitles.mockResolvedValue([]);
        render(<AnimePlayer />);
        await act(async () => {
            await Promise.resolve();
            await Promise.resolve();
        });
        const panel = openedPlayerSettings();
        expect(within(panel).getByRole('button', { name: 'MANAGE SUBTITLES' })).toBeInTheDocument();
        expect(within(panel).queryByRole('combobox', { name: 'Subtitles' })).not.toBeInTheDocument();
    });

    it('opens from the gear, which closes its panel, and is not there before', async () => {
        render(<AnimePlayer />);
        expect(screen.queryByRole('dialog', { name: 'Manage subtitles' })).not.toBeInTheDocument();
        await openManager();
        expect(screen.getByRole('dialog', { name: 'Manage subtitles' })).toBeInTheDocument();
        expect(screen.queryByRole('dialog', { name: 'Settings' })).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Settings' })).toHaveAttribute('aria-expanded', 'false');
    });

    it('is in the part of the player that goes to fullscreen, with the video and the bar, so it shows there too', async () => {
        render(<AnimePlayer />);
        const manager = await openManager();
        const stage = getVideo().parentElement as HTMLElement;
        expect(stage).toContainElement(manager);
        expect(stage).toContainElement(screen.getByRole('button', { name: 'Fullscreen' }));
    });

    it('has only the buttons that get more subtitles: the menu of the subtitles and their size stay in the gear', async () => {
        render(<AnimePlayer />);
        const manager = await openManager();
        expect(within(manager).queryByRole('combobox')).not.toBeInTheDocument();
        expect(within(manager).queryByRole('group', { name: 'Subtitle size' })).not.toBeInTheDocument();
        expect(within(manager).getAllByRole('button').map((button) => {
            return button.textContent;
        })).toEqual(['LOAD SUBTITLE', 'TRANSLATE SUBTITLE', 'CREATE SUBTITLE', 'CHECK SUBTITLES', 'CLOSE']);

        fireEvent.click(within(manager).getByRole('button', { name: 'CLOSE' }));
        const panel = openedPlayerSettings();
        expect(within(panel).getByRole('combobox', { name: 'Subtitles' })).toHaveValue('default');
        expect(within(panel).getByRole('group', { name: 'Subtitle size' })).toHaveTextContent('100%');
    });

    it('shows the subtitle chosen in the gear, turns them off, and remembers the choice for the episode', async () => {
        const user = userEvent.setup();
        render(<AnimePlayer />);
        await subtitleMenu();
        await user.selectOptions(openedSubtitleMenu(), 'subtitle-Japanese');
        expect(trackElements().map((track) => {
            return track.hasAttribute('default');
        })).toEqual([false, true]);
        expect(window.localStorage.getItem('pullwave-subtitle-1')).toBe('subtitle-Japanese');
        await user.selectOptions(openedSubtitleMenu(), 'off');
        expect(window.localStorage.getItem('pullwave-subtitle-1')).toBe('off');
    });

    it('changes the size of the subtitles of the video from the gear, and remembers it', async () => {
        const user = userEvent.setup();
        render(<AnimePlayer />);
        await subtitleMenu();
        const panel = openedPlayerSettings();
        expect(getVideo().style.getPropertyValue('--subtitle-scale')).toBe('1');
        await user.click(within(panel).getByRole('button', { name: 'Larger subtitles' }));
        expect(getVideo().style.getPropertyValue('--subtitle-scale')).toBe('1.25');
        expect(window.localStorage.getItem('pullwave-subtitle-scale')).toBe('1.25');
        await user.click(within(panel).getByRole('button', { name: 'Smaller subtitles' }));
        await user.click(within(panel).getByRole('button', { name: 'Smaller subtitles' }));
        expect(getVideo().style.getPropertyValue('--subtitle-scale')).toBe('0.75');
        expect(within(panel).getByRole('group', { name: 'Subtitle size' })).toHaveTextContent('75%');
    });

    it('closes with its button and with Esc, and the player goes on', async () => {
        const user = userEvent.setup();
        render(<AnimePlayer />);
        const manager = await openManager();
        await user.click(within(manager).getByRole('button', { name: 'CLOSE' }));
        expect(screen.queryByRole('dialog', { name: 'Manage subtitles' })).not.toBeInTheDocument();
        expect(useAnimeStore.getState().playing).toEqual({ animeId: 5, episodeId: 1 });

        const again = await openManager();
        fireEvent.keyDown(again, { key: 'Escape' });
        expect(screen.queryByRole('dialog', { name: 'Manage subtitles' })).not.toBeInTheDocument();
        expect(useAnimeStore.getState().playing).toEqual({ animeId: 5, episodeId: 1 });
        expect(mock.api.saveAnimeProgress).not.toHaveBeenCalled();
    });

    it('does not seek the video with the arrows pressed in the window', async () => {
        render(<AnimePlayer />);
        const manager = await openManager();
        const video = getVideo();
        setPlayback(video, 100, 1440);
        fireEvent.keyDown(within(manager).getByRole('button', { name: 'LOAD SUBTITLE' }), { key: 'ArrowRight' });
        expect(video.currentTime).toBe(100);
    });

    it('keeps the window open under the dialog of the translation, which is in the same part of the player and above it', async () => {
        const user = userEvent.setup();
        render(<AnimePlayer />);
        await openManager();
        await user.click(screen.getByRole('button', { name: 'TRANSLATE SUBTITLE' }));
        const translate = await screen.findByRole('dialog', { name: 'Translate a subtitle' });
        const manager = screen.getByRole('dialog', { name: 'Manage subtitles' });
        const stage = getVideo().parentElement as HTMLElement;
        expect(stage).toContainElement(translate);
        expect(stage).toContainElement(manager);
        expect(manager.compareDocumentPosition(translate) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('goes back to the window when the dialog of the translation closes, with the new subtitle chosen in the gear', async () => {
        const user = userEvent.setup();
        mock.api.translateAnimeSubtitle.mockResolvedValue({ ok: true, tracks: [ENGLISH, JAPANESE, SPANISH], translated: SPANISH });
        render(<AnimePlayer />);
        await openManager();
        await user.click(screen.getByRole('button', { name: 'TRANSLATE SUBTITLE' }));
        await screen.findByText('12 lines, 1 requests, about 350 tokens of your account.');
        await user.click(screen.getByRole('button', { name: 'TRANSLATE' }));
        await vi.waitFor(() => {
            expect(screen.queryByRole('dialog', { name: 'Translate a subtitle' })).not.toBeInTheDocument();
        });
        expect(screen.getByRole('dialog', { name: 'Manage subtitles' })).toBeInTheDocument();
        expect(openedSubtitleMenu()).toHaveValue('translated-Spanish');
        expect(await subtitleOption('Spanish')).toBeInTheDocument();
        expect(window.localStorage.getItem('pullwave-subtitle-1')).toBe('translated-Spanish');
    });

    it('closes only the dialog of the translation with Esc, and the window stays', async () => {
        const user = userEvent.setup();
        render(<AnimePlayer />);
        await openManager();
        await user.click(screen.getByRole('button', { name: 'TRANSLATE SUBTITLE' }));
        fireEvent.keyDown(await screen.findByRole('dialog', { name: 'Translate a subtitle' }), { key: 'Escape' });
        expect(screen.queryByRole('dialog', { name: 'Translate a subtitle' })).not.toBeInTheDocument();
        expect(screen.getByRole('dialog', { name: 'Manage subtitles' })).toBeInTheDocument();
        expect(useAnimeStore.getState().playing).toEqual({ animeId: 5, episodeId: 1 });
    });

    it('opens the dialog to create the subtitle in the same part of the player, over the window', async () => {
        const user = userEvent.setup();
        mock.api.listAnimeSubtitles.mockResolvedValue([]);
        mock.api.estimateAnimeSubtitleGeneration.mockResolvedValue({ ok: true, seconds: 1500, parts: 3, approxBytes: 6_000_000 });
        render(<AnimePlayer />);
        await openManager();
        await user.click(screen.getByRole('button', { name: 'CREATE SUBTITLE' }));
        const create = await screen.findByRole('dialog', { name: 'Create a subtitle' });
        const manager = screen.getByRole('dialog', { name: 'Manage subtitles' });
        expect(getVideo().parentElement).toContainElement(create);
        expect(manager.compareDocumentPosition(create) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('says why a file could not be loaded inside the window, and not in the header', async () => {
        const user = userEvent.setup();
        mock.api.importAnimeSubtitle.mockResolvedValue({ ok: false, reason: 'unreadable' });
        render(<AnimePlayer />);
        const manager = await openManager();
        await user.click(within(manager).getByRole('button', { name: 'LOAD SUBTITLE' }));
        const alert = screen.getByRole('alert');
        expect(alert).toHaveTextContent('The subtitle file could not be read.');
        expect(manager).toContainElement(alert);
        const header = screen.getByRole('heading', { name: 'Naruto · EP 1' }).closest('header') as HTMLElement;
        expect(header).not.toContainElement(alert);
    });

    it('goes on saying a video that does not play in the header, with the window closed', () => {
        render(<AnimePlayer />);
        fireEvent.error(getVideo());
        const header = screen.getByRole('heading', { name: 'Naruto · EP 1' }).closest('header')?.parentElement as HTMLElement;
        expect(within(header).getByRole('alert')).toHaveTextContent('This video could not be played. Its format may not be supported by the app.');
        expect(screen.queryByRole('dialog', { name: 'Manage subtitles' })).not.toBeInTheDocument();
    });
});

describe('AnimePlayer translating subtitles', () => {
    const SPANISH: AnimeSubtitleTrack = { id: 'translated-Spanish', label: 'Spanish', kind: 'translated' };

    beforeEach(() => {
        mock.api.estimateAnimeSubtitleTranslation.mockResolvedValue({ ok: true, cues: 12, batches: 1, approxTokens: 350 });
    });

    async function opened() {
        const user = userEvent.setup();
        render(<AnimePlayer />);
        await openManager();
        await user.click(await screen.findByRole('button', { name: 'TRANSLATE SUBTITLE' }));
        await screen.findByText('12 lines, 1 requests, about 350 tokens of your account.');
        return user;
    }

    it('has a button between LOAD SUBTITLE and CHECK SUBTITLES in the window of the subtitles, and no dialog until it is pressed', async () => {
        render(<AnimePlayer />);
        const manager = await openManager();
        await within(manager).findByRole('button', { name: 'TRANSLATE SUBTITLE' });
        const labels = within(manager).getAllByRole('button').map((button) => {
            return button.textContent;
        });
        expect(labels.indexOf('LOAD SUBTITLE')).toBeLessThan(labels.indexOf('TRANSLATE SUBTITLE'));
        expect(labels.indexOf('TRANSLATE SUBTITLE')).toBeLessThan(labels.indexOf('CHECK SUBTITLES'));
        expect(screen.queryByRole('dialog', { name: 'Translate a subtitle' })).not.toBeInTheDocument();
        expect(mock.api.estimateAnimeSubtitleTranslation).not.toHaveBeenCalled();
    });

    it('opens the dialog for the episode that is playing, with the subtitles it has', async () => {
        mock.api.listAnimeSubtitles.mockResolvedValue([ENGLISH, JAPANESE]);
        await opened();
        expect(screen.getByRole('dialog', { name: 'Translate a subtitle' })).toBeInTheDocument();
        expect(mock.api.estimateAnimeSubtitleTranslation).toHaveBeenCalledWith({ episodeId: 1, trackId: null });
        expect(Array.from(screen.getByLabelText('Translate from').querySelectorAll('option')).map((option) => {
            return option.textContent;
        })).toEqual(['Automatic (English when there is one)', 'English', 'Japanese']);
    });

    it('closes the dialog and goes on playing', async () => {
        const user = await opened();
        await user.click(within(screen.getByRole('dialog', { name: 'Translate a subtitle' })).getByRole('button', { name: 'CLOSE' }));
        expect(screen.queryByRole('dialog', { name: 'Translate a subtitle' })).not.toBeInTheDocument();
        expect(screen.getByRole('dialog', { name: 'Naruto · EP 1' })).toBeInTheDocument();
        expect(useAnimeStore.getState().playing).toEqual({ animeId: 5, episodeId: 1 });
    });

    it('does not close the player when Esc closes the dialog', async () => {
        await opened();
        fireEvent.keyDown(screen.getByRole('dialog', { name: 'Translate a subtitle' }), { key: 'Escape' });
        expect(screen.queryByRole('dialog', { name: 'Translate a subtitle' })).not.toBeInTheDocument();
        expect(useAnimeStore.getState().playing).toEqual({ animeId: 5, episodeId: 1 });
    });

    describe('when the translation is done', () => {
        async function translated() {
            mock.api.translateAnimeSubtitle.mockResolvedValue({ ok: true, tracks: [ENGLISH, SPANISH], translated: SPANISH });
            const user = await opened();
            await user.click(screen.getByRole('button', { name: 'TRANSLATE' }));
            await vi.waitFor(() => {
                expect(screen.queryByRole('dialog', { name: 'Translate a subtitle' })).not.toBeInTheDocument();
            });
            return user;
        }

        it('puts the new subtitle in the list of the player and shows it', async () => {
            await translated();
            expect(mock.api.translateAnimeSubtitle).toHaveBeenCalledWith({ episodeId: 1, trackId: null, language: 'English' });
            expect(await subtitleOption('Spanish')).toBeInTheDocument();
            expect(document.querySelector('track[id="translated-Spanish"]')).toHaveAttribute('src', 'pullwave-media://subtitle/1/translated-Spanish');
            expect(openedSubtitleMenu()).toHaveValue('translated-Spanish');
        });

        it('remembers the new subtitle as the choice of the episode', async () => {
            await translated();
            expect(window.localStorage.getItem('pullwave-subtitle-1')).toBe('translated-Spanish');
        });

        it('says it was translated with a notice of the app', async () => {
            await translated();
            expect(useAppStore.getState().notice).toEqual({ kind: 'info', message: 'SUBTITLE TRANSLATED INTO Spanish.' });
        });
    });

    it('keeps the dialog open, with the reason, when the translation fails', async () => {
        mock.api.translateAnimeSubtitle.mockResolvedValue({ ok: false, reason: 'no-token' });
        const user = await opened();
        await user.click(screen.getByRole('button', { name: 'TRANSLATE' }));
        expect(await screen.findByRole('alert')).toHaveTextContent('There is no token for this provider. Add one in the anime settings.');
        expect(screen.getByRole('dialog', { name: 'Translate a subtitle' })).toBeInTheDocument();
        expect(useAppStore.getState().notice).toBeNull();
        expect(document.querySelector('track[id="translated-Spanish"]')).toBeNull();
    });
});

describe('AnimePlayer making again a subtitle the episode has', () => {
    const GENERATED: AnimeSubtitleTrack = { id: 'generated-English', label: 'English', kind: 'generated' };
    const TRANSLATED: AnimeSubtitleTrack = { id: 'translated-English', label: 'English', kind: 'translated' };

    beforeEach(() => {
        mock.api.listAnimeSubtitles.mockResolvedValue([JAPANESE, GENERATED, TRANSLATED, IMPORTED]);
        mock.api.estimateAnimeSubtitleGeneration.mockResolvedValue({ ok: true, seconds: 60, parts: 1, approxBytes: 1000 });
        mock.api.estimateAnimeSubtitleTranslation.mockResolvedValue({ ok: true, cues: 12, batches: 1, approxTokens: 350 });
        mock.api.generateAnimeSubtitle.mockResolvedValue({ ok: true, tracks: [JAPANESE, GENERATED, TRANSLATED, IMPORTED], generated: GENERATED });
        mock.api.translateAnimeSubtitle.mockResolvedValue({ ok: true, tracks: [JAPANESE, GENERATED, TRANSLATED, IMPORTED], translated: TRANSLATED });
        mock.api.importAnimeSubtitle.mockResolvedValue({ ok: true, tracks: [JAPANESE, GENERATED, TRANSLATED, IMPORTED], imported: IMPORTED });
    });

    function trackOf(id: string): HTMLTrackElement {
        return document.querySelector(`track[id="${id}"]`) as HTMLTrackElement;
    }

    const MAKERS: ReadonlyArray<[string, string, (user: ReturnType<typeof userEvent.setup>) => Promise<void>]> = [
        [
            'created',
            'generated-English',
            async (user) => {
                await user.click(screen.getByRole('button', { name: 'CREATE SUBTITLE' }));
                await user.click(await screen.findByRole('button', { name: 'CREATE' }));
            }
        ],
        [
            'translated',
            'translated-English',
            async (user) => {
                await user.click(screen.getByRole('button', { name: 'TRANSLATE SUBTITLE' }));
                await user.click(await screen.findByRole('button', { name: 'TRANSLATE' }));
            }
        ],
        [
            'loaded',
            'import-aula',
            async (user) => {
                await user.click(screen.getByRole('button', { name: 'LOAD SUBTITLE' }));
            }
        ]
    ];

    it.each(MAKERS)('reads again the subtitle that was %s, and not the others', async (_name, id, make) => {
        const user = userEvent.setup();
        render(<AnimePlayer />);
        await openManager();
        const before = new Map(trackElements().map((track) => {
            return [track.id, track];
        }));
        const src = `pullwave-media://subtitle/1/${id}`;
        expect(trackOf(id)).toHaveAttribute('src', src);

        await make(user);
        await vi.waitFor(() => {
            expect(trackOf(id)).toHaveAttribute('src', `${src}?v=1`);
        });
        expect(trackElements().filter((track) => {
            return before.get(track.id) !== track;
        }).map((track) => {
            return track.id;
        })).toEqual([id]);

        await make(user);
        await vi.waitFor(() => {
            expect(trackOf(id)).toHaveAttribute('src', `${src}?v=2`);
        });
    });

    it('tells apart in the menu the ones in the same language', async () => {
        render(<AnimePlayer />);
        await openManager();
        expect(await subtitleOption('English (created from the audio)')).toBeInTheDocument();
        expect(await subtitleOption('English (translated)')).toBeInTheDocument();
    });

    it('warns in the window that creates the subtitle that the one there is will be replaced', async () => {
        const user = userEvent.setup();
        render(<AnimePlayer />);
        await openManager();
        await user.click(screen.getByRole('button', { name: 'CREATE SUBTITLE' }));
        expect(await screen.findByTestId('generate-replace-note')).toBeInTheDocument();
    });
});

describe('AnimePlayer creating the subtitle of an episode that has none', () => {
    const JAPANESE_TRACK: AnimeSubtitleTrack = { id: 'generated-Japanese', label: 'Japanese', kind: 'generated' };

    const AUDIO_TEXT = '25 min · about 5.7 MiB · 3 requests';

    beforeEach(() => {
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, animeSubtitles: 'English' } });
        mock.api.listAnimeSubtitles.mockResolvedValue([]);
        mock.api.estimateAnimeSubtitleGeneration.mockResolvedValue({ ok: true, seconds: 1500, parts: 3, approxBytes: 6_000_000 });
    });

    async function withoutSubtitles() {
        const user = userEvent.setup();
        render(<AnimePlayer />);
        await openManager();
        const button = await screen.findByRole('button', { name: 'CREATE SUBTITLE' });
        return { user, button };
    }

    it('offers CREATE SUBTITLE instead of TRANSLATE SUBTITLE when the list of subtitles comes empty', async () => {
        await withoutSubtitles();
        expect(screen.queryByRole('button', { name: 'TRANSLATE SUBTITLE' })).not.toBeInTheDocument();
        expect(screen.queryByRole('dialog', { name: 'Create a subtitle' })).not.toBeInTheDocument();
        expect(mock.api.estimateAnimeSubtitleGeneration).not.toHaveBeenCalled();
    });

    it('always offers CREATE SUBTITLE even before the list of subtitles arrives, while waiting to show TRANSLATE SUBTITLE', async () => {
        mock.api.listAnimeSubtitles.mockReturnValue(new Promise(() => {
            return undefined;
        }));
        render(<AnimePlayer />);
        await openManager();
        expect(screen.getByRole('button', { name: 'LOAD SUBTITLE' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'CREATE SUBTITLE' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'TRANSLATE SUBTITLE' })).not.toBeInTheDocument();
    });

    it('offers both TRANSLATE SUBTITLE and CREATE SUBTITLE when the episode already has a subtitle, and CREATE SUBTITLE opens the audio generation dialog', async () => {
        const user = userEvent.setup();
        mock.api.listAnimeSubtitles.mockResolvedValue([ENGLISH]);
        render(<AnimePlayer />);
        await openManager();
        expect(await screen.findByRole('button', { name: 'TRANSLATE SUBTITLE' })).toBeInTheDocument();
        const createButton = screen.getByRole('button', { name: 'CREATE SUBTITLE' });
        expect(createButton).toBeInTheDocument();
        await user.click(createButton);
        expect(screen.getByRole('dialog', { name: 'Create a subtitle' })).toBeInTheDocument();
        expect(mock.api.estimateAnimeSubtitleGeneration).toHaveBeenCalledWith(1);
    });

    it('opens the dialog for the episode that is playing, and measures its audio', async () => {
        const { user, button } = await withoutSubtitles();
        await user.click(button);
        expect(screen.getByRole('dialog', { name: 'Create a subtitle' })).toBeInTheDocument();
        expect(await screen.findByText(AUDIO_TEXT)).toBeInTheDocument();
        expect(mock.api.estimateAnimeSubtitleGeneration).toHaveBeenCalledTimes(1);
        expect(mock.api.estimateAnimeSubtitleGeneration).toHaveBeenCalledWith(1);
        expect(mock.api.estimateAnimeSubtitleTranslation).not.toHaveBeenCalled();
    });

    it('closes the dialog and goes on playing', async () => {
        const { user, button } = await withoutSubtitles();
        await user.click(button);
        await user.click(within(await screen.findByRole('dialog', { name: 'Create a subtitle' })).getByRole('button', { name: 'CLOSE' }));
        expect(screen.queryByRole('dialog', { name: 'Create a subtitle' })).not.toBeInTheDocument();
        expect(screen.getByRole('dialog', { name: 'Naruto · EP 1' })).toBeInTheDocument();
    });

    describe('when the subtitle is made', () => {
        async function created() {
            mock.api.generateAnimeSubtitle.mockResolvedValue({ ok: true, tracks: [JAPANESE_TRACK], generated: JAPANESE_TRACK });
            const { user, button } = await withoutSubtitles();
            await user.click(button);
            await screen.findByText(AUDIO_TEXT);
            expect(screen.getByLabelText('Language of the subtitle')).toHaveValue('English');
            await user.selectOptions(screen.getByLabelText('Language of the subtitle'), 'Japanese');
            await user.click(screen.getByRole('button', { name: 'CREATE' }));
            await vi.waitFor(() => {
                expect(screen.queryByRole('dialog', { name: 'Create a subtitle' })).not.toBeInTheDocument();
            });
            return user;
        }

        it('asks for it with the languages chosen in the window, and puts it in the list of the player, showing it', async () => {
            await created();
            expect(mock.api.generateAnimeSubtitle).toHaveBeenCalledWith({ episodeId: 1, audioLanguage: 'Japanese', language: 'Japanese', proofread: true });
            expect(await subtitleOption('Japanese')).toBeInTheDocument();
            expect(document.querySelector('track[id="generated-Japanese"]')).toHaveAttribute('src', 'pullwave-media://subtitle/1/generated-Japanese');
            expect(openedSubtitleMenu()).toHaveValue('generated-Japanese');
        });

        it('remembers it as the choice of the episode and says so with a notice of the app', async () => {
            await created();
            expect(window.localStorage.getItem('pullwave-subtitle-1')).toBe('generated-Japanese');
            expect(useAppStore.getState().notice).toEqual({ kind: 'info', message: 'SUBTITLE CREATED IN Japanese.' });
        });

        it('shows TRANSLATE SUBTITLE alongside CREATE SUBTITLE once the episode has a subtitle', async () => {
            await created();
            expect(screen.getByRole('button', { name: 'TRANSLATE SUBTITLE' })).toBeInTheDocument();
            expect(screen.getByRole('button', { name: 'CREATE SUBTITLE' })).toBeInTheDocument();
        });
    });

    it('keeps the dialog open, with the reason, when the subtitle could not be made', async () => {
        mock.api.generateAnimeSubtitle.mockResolvedValue({ ok: false, reason: 'no-token' });
        const { user, button } = await withoutSubtitles();
        await user.click(button);
        await screen.findByText(AUDIO_TEXT);
        await user.click(screen.getByRole('button', { name: 'CREATE' }));
        expect(await screen.findByRole('alert')).toHaveTextContent('There is no token for this service. Add one in the anime settings.');
        expect(screen.getByRole('dialog', { name: 'Create a subtitle' })).toBeInTheDocument();
        expect(useAppStore.getState().notice).toBeNull();
        expect(screen.getByRole('button', { name: 'CREATE SUBTITLE' })).toBeInTheDocument();
    });
});

describe('AnimePlayer: the preview of the timeline', () => {
    it('takes it from the file of the episode, at the second under the mouse, only once the mouse is on the timeline', () => {
        previewMedia.open.mockClear();
        render(<AnimePlayer />);
        const video = getVideo();
        Object.defineProperty(video, 'duration', { value: 1440, configurable: true });
        act(() => {
            video.dispatchEvent(new Event('durationchange'));
        });
        expect(previewMedia.open).not.toHaveBeenCalled();

        const bar = screen.getByRole('slider', { name: 'Seek' });
        bar.getBoundingClientRect = () => {
            return { left: 0, width: 1440, right: 1440, top: 0, bottom: 6, height: 6, x: 0, y: 0, toJSON: () => { return {}; } };
        };
        fireEvent.mouseMove(bar, { clientX: 600.5 });
        const source = { kind: 'file', url: video.getAttribute('src') };
        expect(source.url).toMatch(/^pullwave-media:\/\/episode\/1\?v=\d+$/);
        expect(previewMedia.open).toHaveBeenCalledTimes(1);
        expect(previewMedia.open).toHaveBeenCalledWith(source, 600, expect.any(Function));
        expect(document.querySelectorAll('video')).toHaveLength(1);
    });
});

describe('AnimePlayer: deleting a translated subtitle', () => {
    it('lists translated subtitles in Manage Subtitles, confirms deletion, updates tracks and resets active selection', async () => {
        const user = userEvent.setup();
        const source = { id: 'subtitle-English', label: 'English', kind: 'source' as const };
        const translated = { id: 'translated-Spanish', label: 'Spanish', kind: 'translated' as const };
        mock.api.listAnimeSubtitles.mockResolvedValue([source, translated]);
        mock.api.deleteAnimeSubtitle.mockResolvedValue({ ok: true, tracks: [source] });
        window.localStorage.setItem('pullwave-subtitle-1', 'translated-Spanish');

        render(<AnimePlayer />);
        await vi.waitFor(() => {
            expect(mock.api.listAnimeSubtitles).toHaveBeenCalledWith(1);
        });

        await user.click(screen.getByRole('button', { name: 'Settings' }));
        await user.click(screen.getByRole('button', { name: 'MANAGE SUBTITLES' }));

        expect(screen.getByText('Translated subtitles')).toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'DELETE Spanish' }));
        expect(screen.getByRole('dialog', { name: 'Delete translated subtitle' })).toBeInTheDocument();

        const confirmDialog = screen.getByRole('dialog', { name: 'Delete translated subtitle' });
        await user.click(within(confirmDialog).getByRole('button', { name: 'DELETE' }));

        await vi.waitFor(() => {
            expect(mock.api.deleteAnimeSubtitle).toHaveBeenCalledWith(1, 'translated-Spanish');
        });
        expect(useAppStore.getState().notice).toEqual({ kind: 'info', message: 'TRANSLATED SUBTITLE DELETED.' });
        expect(shownTracks()).toEqual(['subtitle-English']);
        expect(window.localStorage.getItem('pullwave-subtitle-1')).toBe('translated-Spanish');
        expect(screen.queryByRole('button', { name: 'DELETE Spanish' })).not.toBeInTheDocument();
    });

    describe('with a language in the settings', () => {
        const SOURCE_GERMAN: AnimeSubtitleTrack = { id: 'subtitle-German', label: 'German', kind: 'source' };

        beforeEach(() => {
            useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, language: 'en', animeSubtitles: 'German' } });
        });

        async function deleteGerman(before: AnimeSubtitleTrack[], after: AnimeSubtitleTrack[]): Promise<() => void> {
            mock.api.listAnimeSubtitles.mockResolvedValue(before);
            mock.api.deleteAnimeSubtitle.mockResolvedValue({ ok: true, tracks: after });
            const user = userEvent.setup();
            const { unmount } = render(<AnimePlayer />);
            const manager = await openManager();
            await user.click(within(manager).getByRole('button', { name: 'DELETE German' }));
            await user.click(within(screen.getByRole('dialog', { name: 'Delete translated subtitle' })).getByRole('button', { name: 'DELETE' }));
            await vi.waitFor(() => {
                expect(useAppStore.getState().notice).toEqual({ kind: 'info', message: 'TRANSLATED SUBTITLE DELETED.' });
            });
            expect(mock.api.deleteAnimeSubtitle.mock.calls).toEqual([[1, 'translated-German']]);
            return unmount;
        }

        it('goes to the one in that language that is left', async () => {
            window.localStorage.setItem('pullwave-subtitle-1', 'translated-German');
            await deleteGerman([ARABIC, SOURCE_GERMAN, GERMAN], [ARABIC, SOURCE_GERMAN]);
            expect(shownTracks()).toEqual(['subtitle-German']);
        });

        it('goes to the first one when none is left in that language, and shows the translation made again later', async () => {
            const close = await deleteGerman([ENGLISH, ARABIC, GERMAN], [ENGLISH, ARABIC]);
            expect(shownTracks()).toEqual(['default']);
            expect(window.localStorage.getItem('pullwave-subtitle-1')).toBeNull();

            close();
            render(<AnimePlayer />);
            await subtitleOption('German');
            expect(shownTracks()).toEqual(['translated-German']);
        });

        it('does not leave the subtitles off for the episode when the only one is deleted', async () => {
            const close = await deleteGerman([GERMAN], []);
            expect(trackElements()).toEqual([]);
            expect(window.localStorage.getItem('pullwave-subtitle-1')).toBeNull();

            close();
            render(<AnimePlayer />);
            await subtitleOption('German');
            expect(shownTracks()).toEqual(['translated-German']);
        });

        it('keeps the one the viewer chose when another is deleted', async () => {
            window.localStorage.setItem('pullwave-subtitle-1', 'subtitle-Arabic');
            await deleteGerman([ENGLISH, ARABIC, GERMAN], [ENGLISH, ARABIC]);
            expect(shownTracks()).toEqual(['subtitle-Arabic']);
            expect(window.localStorage.getItem('pullwave-subtitle-1')).toBe('subtitle-Arabic');
        });
    });
});

interface MockTextTrack {
    id: string;
    mode: TextTrackMode;
    activeCues: Array<{ text: string; startTime: number; endTime: number; line: number | 'auto'; snapToLines: boolean }>;
}

function makeMockTrack(id: string, text: string): MockTextTrack {
    return {
        id,
        mode: 'disabled',
        activeCues: [{ text, startTime: 1, endTime: 3, line: 'auto', snapToLines: false }]
    };
}

function attachMockTextTracks(video: HTMLVideoElement, tracks: MockTextTrack[]): void {
    Object.defineProperty(video, 'textTracks', {
        configurable: true,
        value: Object.assign(tracks, {
            addEventListener: vi.fn(),
            removeEventListener: vi.fn()
        })
    });
}

describe('AnimePlayer: Anki mining status and toggle', () => {
    const JAPANESE_DEFAULT: AnimeSubtitleTrack = { id: '', label: 'Japanese', kind: 'default' };
    const NEUTRAL_DEFAULT: AnimeSubtitleTrack = { id: '', label: 'Default', kind: 'default' };
    const SOURCE_ENGLISH: AnimeSubtitleTrack = { id: 'subtitle-English', label: 'English', kind: 'source' };
    const JAPANESE_FORCED: AnimeSubtitleTrack = { id: 'subtitle-Japanese (Forced)', label: 'Japanese (Forced)', kind: 'source' };
    const JAPANESE_IMPORTED_SUFFIX: AnimeSubtitleTrack = { id: 'import-episode.ja', label: 'episode.ja', kind: 'imported' };
    const JAPANESE_NATIVE_LABEL: AnimeSubtitleTrack = { id: 'subtitle-日本語', label: '日本語', kind: 'source' };
    const JAPANESE_GENERATED: AnimeSubtitleTrack = { id: 'generated-Japanese', label: 'Japanese', kind: 'generated' };
    const JAPANESE_TRANSLATED: AnimeSubtitleTrack = { id: 'translated-Japanese', label: 'Japanese', kind: 'translated' };

    it('hides the Anki status badge when disabled and shows online or offline status when enabled', async () => {
        render(<AnimePlayer />);
        expect(screen.queryByTestId('player-anki-status')).toBeNull();

        mock.api.anki.status.mockResolvedValueOnce({ ok: true, version: 6, decks: ['Default'], models: ['AnkiMining'], hasDefaultModel: true });
        act(() => {
            useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, anki: { ...DEFAULT_SETTINGS.anki, enabled: true } } });
        });
        expect(await screen.findByTestId('player-anki-status')).toHaveTextContent('Anki online');

        mock.api.anki.status.mockResolvedValueOnce({ ok: false, error: { code: 'connection', message: 'offline' } });
        act(() => {
            useAppStore.setState({
                settings: { ...DEFAULT_SETTINGS, anki: { ...DEFAULT_SETTINGS.anki, enabled: true, url: 'http://127.0.0.1:8766' } }
            });
        });
        await vi.waitFor(() => {
            expect(screen.getByTestId('player-anki-status')).toHaveTextContent('Anki offline');
        });
    });

    it('clears an open mining popup when Anki mining is disabled so Escape closes the player and re-enabling does not reopen it', async () => {
        mock.api.listAnimeSubtitles.mockResolvedValue([JAPANESE]);
        render(<AnimePlayer />);
        const playerVideo = getVideo();
        attachMockTextTracks(playerVideo, [makeMockTrack('subtitle-Japanese', '猫が好き。')]);
        await subtitleOption('Japanese');
        act(() => {
            useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, anki: { ...DEFAULT_SETTINGS.anki, enabled: true } } });
        });
        const overlay = await screen.findByTestId('subtitle-overlay');
        const token = within(overlay).getAllByRole('button')[0] as HTMLElement;
        fireEvent.click(token);
        expect(await screen.findByTestId('anki-mining-popup')).toBeInTheDocument();

        act(() => {
            useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, anki: { ...DEFAULT_SETTINGS.anki, enabled: false } } });
        });
        expect(screen.queryByTestId('anki-mining-popup')).toBeNull();

        act(() => {
            useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, anki: { ...DEFAULT_SETTINGS.anki, enabled: true } } });
        });
        expect(screen.queryByTestId('anki-mining-popup')).toBeNull();

        act(() => {
            fireEvent.keyDown(window, { key: 'Escape' });
        });
        expect(useAnimeStore.getState().playing).toBeNull();
    });

    it('disables mining overlay, keeps native track showing, does not fetch known words, and closes on Escape for non-Japanese subtitles', async () => {
        const track = makeMockTrack('subtitle-English', 'Hello world');
        mock.api.anki.status.mockResolvedValue({ ok: true, version: 6, decks: ['Default'], models: ['AnkiMining'], hasDefaultModel: true });
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, anki: { ...DEFAULT_SETTINGS.anki, enabled: true } } });
        mock.api.listAnimeSubtitles.mockResolvedValue([SOURCE_ENGLISH]);
        render(<AnimePlayer />);
        const playerVideo = getVideo();
        attachMockTextTracks(playerVideo, [track]);
        await subtitleOption('English');
        expect(await screen.findByTestId('player-anki-status')).toHaveTextContent('Anki online');

        act(() => {
            playerVideo.dispatchEvent(new Event('cuechange'));
        });

        expect(screen.queryByTestId('subtitle-overlay')).toBeNull();
        expect(track.mode).toBe('showing');
        expect(mock.api.anki.knownWords).not.toHaveBeenCalled();

        act(() => {
            fireEvent.keyDown(window, { key: 'Escape' });
        });
        expect(useAnimeStore.getState().playing).toBeNull();
    });

    it('disables mining for a default track with a neutral label', async () => {
        const user = userEvent.setup();
        const track = makeMockTrack('default', '猫が好き。');
        mock.api.anki.status.mockResolvedValue({ ok: true, version: 6, decks: ['Default'], models: ['AnkiMining'], hasDefaultModel: true });
        mock.api.listAnimeSubtitles.mockResolvedValue([NEUTRAL_DEFAULT]);
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, anki: { ...DEFAULT_SETTINGS.anki, enabled: true } } });
        render(<AnimePlayer />);
        const playerVideo = getVideo();
        attachMockTextTracks(playerVideo, [track]);
        await subtitleOption('Default');
        expect(await screen.findByTestId('player-anki-status')).toHaveTextContent('Anki online');

        await user.selectOptions(openedSubtitleMenu(), 'off');
        await user.selectOptions(openedSubtitleMenu(), 'default');
        act(() => {
            playerVideo.dispatchEvent(new Event('cuechange'));
        });

        expect(screen.queryByTestId('subtitle-overlay')).toBeNull();
        expect(track.mode).toBe('showing');
        expect(mock.api.anki.knownWords).not.toHaveBeenCalled();
    });

    it.each<Array<{ track: AnimeSubtitleTrack; optionLabel: string }>[number]>([
        { track: JAPANESE_DEFAULT, optionLabel: 'Japanese' },
        { track: JAPANESE_FORCED, optionLabel: 'Japanese · Forced' },
        { track: JAPANESE_IMPORTED_SUFFIX, optionLabel: 'episode.ja' },
        { track: JAPANESE_NATIVE_LABEL, optionLabel: '日本語' }
    ])('activates mining overlay and fetches known words for Japanese subtitle $optionLabel', async ({ track: japaneseTrack, optionLabel }) => {
        const trackId = japaneseTrack.id.length > 0 ? japaneseTrack.id : 'default';
        const track = makeMockTrack(trackId, '猫が好き。');
        mock.api.anki.status.mockResolvedValue({ ok: true, version: 6, decks: ['Default'], models: ['AnkiMining'], hasDefaultModel: true });
        mock.api.anki.knownWords.mockResolvedValue({ ok: true, deckName: 'Default', fieldName: 'Expression', words: [] });
        mock.api.listAnimeSubtitles.mockResolvedValue([japaneseTrack]);
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, anki: { ...DEFAULT_SETTINGS.anki, enabled: true } } });
        render(<AnimePlayer />);
        const playerVideo = getVideo();
        attachMockTextTracks(playerVideo, [track]);
        await subtitleOption(optionLabel);

        act(() => {
            playerVideo.dispatchEvent(new Event('cuechange'));
        });

        const overlay = await screen.findByTestId('subtitle-overlay');
        expect(overlay.textContent).toBe('猫が好き。');
        expect(track.mode).toBe('hidden');
        await vi.waitFor(() => {
            expect(mock.api.anki.knownWords).toHaveBeenCalledTimes(1);
        });
    });

    it('closes the mining popup, shows native subtitle, lets Escape close, and stops reopening after switching Japanese to English and back', async () => {
        const user = userEvent.setup();
        const jpTrack = makeMockTrack('subtitle-Japanese', '猫が好き。');
        const enTrack = makeMockTrack('default', 'I like cats.');
        mock.api.listAnimeSubtitles.mockResolvedValue([JAPANESE, ENGLISH]);
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, animeSubtitles: 'default', anki: { ...DEFAULT_SETTINGS.anki, enabled: true } } });
        render(<AnimePlayer />);
        const playerVideo = getVideo();
        attachMockTextTracks(playerVideo, [jpTrack, enTrack]);
        await subtitleOption('Japanese');

        act(() => {
            playerVideo.dispatchEvent(new Event('cuechange'));
        });

        const overlay = await screen.findByTestId('subtitle-overlay');
        fireEvent.click(within(overlay).getAllByRole('button')[0] as HTMLElement);
        expect(await screen.findByTestId('anki-mining-popup')).toBeInTheDocument();
        expect(jpTrack.mode).toBe('hidden');

        await user.selectOptions(openedSubtitleMenu(), 'default');
        expect(screen.queryByTestId('anki-mining-popup')).toBeNull();
        expect(screen.queryByTestId('subtitle-overlay')).toBeNull();
        expect(enTrack.mode).toBe('showing');

        await user.selectOptions(openedSubtitleMenu(), 'subtitle-Japanese');
        expect(await screen.findByTestId('subtitle-overlay')).toBeInTheDocument();
        expect(screen.queryByTestId('anki-mining-popup')).toBeNull();
        expect(jpTrack.mode).toBe('hidden');

        act(() => {
            fireEvent.keyDown(window, { key: 'Escape' });
        });
        expect(useAnimeStore.getState().playing).toBeNull();
    });

    it('clears an open mining popup when the reloaded subtitle list replaces Japanese with English and does not reopen when Japanese returns', async () => {
        const jpTrack = makeMockTrack('subtitle-Japanese', '猫が好き。');
        const enTrack = makeMockTrack('default', 'I like cats.');
        mock.api.listAnimeSubtitles
            .mockResolvedValueOnce([JAPANESE, ENGLISH])
            .mockResolvedValueOnce([ENGLISH])
            .mockResolvedValueOnce([JAPANESE, ENGLISH]);
        useAppStore.setState({
            settings: { ...DEFAULT_SETTINGS, language: 'en', animeSubtitles: 'default', anki: { ...DEFAULT_SETTINGS.anki, enabled: true } }
        });
        render(<AnimePlayer />);
        const playerVideo = getVideo();
        attachMockTextTracks(playerVideo, [jpTrack, enTrack]);
        await subtitleOption('Japanese');

        act(() => {
            playerVideo.dispatchEvent(new Event('cuechange'));
        });

        const overlay = await screen.findByTestId('subtitle-overlay');
        fireEvent.click(within(overlay).getAllByRole('button')[0] as HTMLElement);
        expect(await screen.findByTestId('anki-mining-popup')).toBeInTheDocument();
        expect(jpTrack.mode).toBe('hidden');

        act(() => {
            useAnimeStore.setState({
                translationUpdates: { 1: { episodeId: 1, language: 'English', status: 'done', done: 1, total: 1, reason: null } }
            });
        });
        await vi.waitFor(() => {
            expect(mock.api.listAnimeSubtitles).toHaveBeenCalledTimes(2);
            expect(screen.queryByTestId('anki-mining-popup')).toBeNull();
        });
        expect(screen.queryByTestId('subtitle-overlay')).toBeNull();
        expect(enTrack.mode).toBe('showing');

        act(() => {
            useAnimeStore.setState({
                generationUpdates: { 1: { episodeId: 1, language: 'Japanese', status: 'done', done: 1, total: 1, reason: null } }
            });
        });
        await vi.waitFor(() => {
            expect(mock.api.listAnimeSubtitles).toHaveBeenCalledTimes(3);
            expect(screen.getByTestId('subtitle-overlay')).toBeInTheDocument();
        });
        expect(screen.queryByTestId('anki-mining-popup')).toBeNull();
        expect(jpTrack.mode).toBe('hidden');
    });

    it('clears an open mining popup when a reloaded subtitle list switches from one Japanese track to another', async () => {
        const forcedTrack = makeMockTrack('subtitle-Japanese (Forced)', '看板');
        const generatedTrack = makeMockTrack('generated-Japanese', '猫が好き。');
        mock.api.listAnimeSubtitles
            .mockResolvedValueOnce([JAPANESE_FORCED, JAPANESE_GENERATED])
            .mockResolvedValueOnce([JAPANESE_GENERATED, JAPANESE_FORCED]);
        useAppStore.setState({
            settings: { ...DEFAULT_SETTINGS, language: 'en', animeSubtitles: 'default', anki: { ...DEFAULT_SETTINGS.anki, enabled: true } }
        });
        render(<AnimePlayer />);
        const playerVideo = getVideo();
        attachMockTextTracks(playerVideo, [forcedTrack, generatedTrack]);
        await subtitleOption('Japanese · Forced');

        act(() => {
            playerVideo.dispatchEvent(new Event('cuechange'));
        });

        const overlay = await screen.findByTestId('subtitle-overlay');
        fireEvent.click(within(overlay).getAllByRole('button')[0] as HTMLElement);
        expect(await screen.findByTestId('anki-mining-popup')).toBeInTheDocument();

        act(() => {
            useAnimeStore.setState({
                generationUpdates: { 1: { episodeId: 1, language: 'Japanese', status: 'done', done: 1, total: 1, reason: null } }
            });
        });
        await vi.waitFor(() => {
            expect(mock.api.listAnimeSubtitles).toHaveBeenCalledTimes(2);
            expect(openedSubtitleMenu()).toHaveValue('generated-Japanese');
        });
        expect(screen.queryByTestId('anki-mining-popup')).toBeNull();
    });

    it('closes an open mining popup when deleting the active translated Japanese subtitle falls back to English', async () => {
        const user = userEvent.setup();
        const jpTranslated = makeMockTrack('translated-Japanese', '猫が好き。');
        const enTrack = makeMockTrack('subtitle-English', 'I like cats.');
        mock.api.listAnimeSubtitles.mockResolvedValue([JAPANESE_TRANSLATED, SOURCE_ENGLISH]);
        mock.api.deleteAnimeSubtitle.mockResolvedValue({ ok: true, tracks: [SOURCE_ENGLISH] });
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, animeSubtitles: 'default', anki: { ...DEFAULT_SETTINGS.anki, enabled: true } } });
        render(<AnimePlayer />);
        const playerVideo = getVideo();
        attachMockTextTracks(playerVideo, [jpTranslated, enTrack]);
        await subtitleOption('Japanese');

        act(() => {
            playerVideo.dispatchEvent(new Event('cuechange'));
        });

        const overlay = await screen.findByTestId('subtitle-overlay');
        fireEvent.click(within(overlay).getAllByRole('button')[0] as HTMLElement);
        expect(await screen.findByTestId('anki-mining-popup')).toBeInTheDocument();

        const manager = await openManager();
        await user.click(within(manager).getByRole('button', { name: 'DELETE Japanese' }));
        await user.click(within(screen.getByRole('dialog', { name: 'Delete translated subtitle' })).getByRole('button', { name: 'DELETE' }));

        await vi.waitFor(() => {
            expect(mock.api.deleteAnimeSubtitle).toHaveBeenCalledWith(1, 'translated-Japanese');
            expect(screen.queryByTestId('anki-mining-popup')).toBeNull();
        });
        expect(screen.queryByTestId('subtitle-overlay')).toBeNull();
        expect(enTrack.mode).toBe('showing');
    });

    it('fetches known words only once when cycling non-Japanese to Japanese to non-Japanese and back to Japanese', async () => {
        const user = userEvent.setup();
        const enTrack = makeMockTrack('subtitle-English', 'Hello world');
        const jpTrack = makeMockTrack('subtitle-Japanese', '猫が好き。');
        mock.api.anki.status.mockResolvedValue({ ok: true, version: 6, decks: ['Default'], models: ['AnkiMining'], hasDefaultModel: true });
        mock.api.anki.knownWords.mockResolvedValue({ ok: true, deckName: 'Default', fieldName: 'Expression', words: ['猫'] });
        mock.api.listAnimeSubtitles.mockResolvedValue([SOURCE_ENGLISH, JAPANESE]);
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, animeSubtitles: 'default', anki: { ...DEFAULT_SETTINGS.anki, enabled: true } } });
        render(<AnimePlayer />);
        const playerVideo = getVideo();
        attachMockTextTracks(playerVideo, [enTrack, jpTrack]);
        await subtitleOption('English');
        expect(await screen.findByTestId('player-anki-status')).toHaveTextContent('Anki online');
        expect(mock.api.anki.knownWords).not.toHaveBeenCalled();

        await user.selectOptions(openedSubtitleMenu(), 'subtitle-Japanese');
        await vi.waitFor(() => {
            expect(mock.api.anki.knownWords).toHaveBeenCalledTimes(1);
        });
        act(() => {
            playerVideo.dispatchEvent(new Event('cuechange'));
        });
        const firstOverlay = await screen.findByTestId('subtitle-overlay');
        expect(within(firstOverlay).getByRole('button', { name: '猫' }).className).toContain('player__subtitle-token--mined');

        await user.selectOptions(openedSubtitleMenu(), 'subtitle-English');
        expect(screen.queryByTestId('subtitle-overlay')).toBeNull();

        await user.selectOptions(openedSubtitleMenu(), 'subtitle-Japanese');
        const secondOverlay = await screen.findByTestId('subtitle-overlay');
        expect(within(secondOverlay).getByRole('button', { name: '猫' }).className).toContain('player__subtitle-token--mined');
        expect(mock.api.anki.knownWords).toHaveBeenCalledTimes(1);
    });
});

function dragPopupHeader(stage: HTMLElement, popup: HTMLElement, header: HTMLElement, deltaX: number, deltaY: number): void {
    vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue(makeRect(0, 0, 1000, 600));
    vi.spyOn(popup, 'getBoundingClientRect').mockReturnValue(makeRect(300, 200, 400, 200));
    const down = new Event('pointerdown', { bubbles: true, cancelable: true });
    Object.assign(down, { pointerId: 1, button: 0, clientX: 500, clientY: 220 });
    const move = new Event('pointermove', { bubbles: true, cancelable: true });
    Object.assign(move, { pointerId: 1, clientX: 500 + deltaX, clientY: 220 + deltaY });
    const up = new Event('pointerup', { bubbles: true, cancelable: true });
    Object.assign(up, { pointerId: 1, clientX: 500 + deltaX, clientY: 220 + deltaY });
    act(() => {
        header.dispatchEvent(down);
        window.dispatchEvent(move);
        window.dispatchEvent(up);
    });
}

describe('AnimePlayer: Anki mining session counter', () => {
    async function mineToken(tokenIndex: number, createLabel: string = 'Create Anki card'): Promise<string> {
        const overlay = await screen.findByTestId('subtitle-overlay');
        const tokens = within(overlay).getAllByRole('button');
        const token = tokens[tokenIndex] as HTMLElement;
        const text = token.textContent ?? '';
        fireEvent.click(token);
        const popup = await screen.findByTestId('anki-mining-popup');
        const createButton = within(popup).getByRole('button', { name: createLabel });
        await vi.waitFor(() => {
            expect(createButton).toBeEnabled();
        });
        fireEvent.click(createButton);
        await vi.waitFor(() => {
            expect(screen.queryByTestId('anki-mining-popup')).toBeNull();
        });
        return text;
    }

    function enableManualMining(language: 'en' | 'pt' = 'en'): void {
        useAppStore.setState({
            settings: {
                ...DEFAULT_SETTINGS,
                language,
                animeSubtitles: 'default',
                anki: {
                    ...DEFAULT_SETTINGS.anki,
                    enabled: true,
                    lookupMode: 'manual',
                    wordAudioSource: 'none'
                }
            }
        });
    }

    beforeEach(() => {
        mock.api.anki.status.mockResolvedValue({ ok: true, version: 6, decks: ['Default'], models: ['AnkiMining'], hasDefaultModel: true });
        mock.api.anki.knownWords.mockResolvedValue({ ok: true, deckName: 'Default', fieldName: 'Expression', words: [] });
        mock.api.anki.extractAudio.mockResolvedValue({ ok: false, reason: 'missing' });
        mock.api.anki.addCard.mockResolvedValue({ ok: true, noteId: 101 });
        mock.api.listAnimeSubtitles.mockResolvedValue([JAPANESE]);
    });

    it('hides the session counter when Anki is disabled and when enabled on a non-Japanese subtitle with no cards created', async () => {
        const sourceEnglish: AnimeSubtitleTrack = { id: 'subtitle-English', label: 'English', kind: 'source' };
        mock.api.listAnimeSubtitles.mockResolvedValue([sourceEnglish]);
        render(<AnimePlayer />);
        expect(screen.queryByTestId('player-anki-session-count')).toBeNull();

        enableManualMining('en');
        await subtitleOption('English');
        expect(await screen.findByTestId('player-anki-status')).toHaveTextContent('Anki online');
        expect(screen.queryByTestId('player-anki-session-count')).toBeNull();
    });

    it('shows zero initially on a Japanese subtitle and increments both the badge and toast/notice on each created card', async () => {
        enableManualMining('en');
        render(<AnimePlayer />);
        const video = getVideo();
        attachMockTextTracks(video, [makeMockTrack('subtitle-Japanese', '猫と犬')]);
        await subtitleOption('Japanese');

        act(() => {
            video.dispatchEvent(new Event('cuechange'));
        });

        const initialBadge = await screen.findByTestId('player-anki-session-count');
        expect(initialBadge).toHaveTextContent('Session: 0 cards');
        expect(initialBadge).toHaveClass('player__anki-status-badge', 'player__anki-session-badge');
        expect(initialBadge).not.toHaveClass('player__anki-session-badge--active');

        const firstWord = await mineToken(0);
        expect(mock.api.anki.addCard).toHaveBeenCalledTimes(1);
        expect(screen.getByTestId('player-anki-session-count')).toHaveTextContent('Session: 1 card');
        expect(screen.getByTestId('player-anki-session-count')).toHaveClass('player__anki-session-badge--active');
        expect(screen.getByTestId('anki-sent-bubble')).toHaveTextContent(`Card #1 "${firstWord}" added to Anki.`);
        expect(useAppStore.getState().notice).toEqual({ kind: 'info', message: `Card #1 "${firstWord}" added to Anki.` });

        const secondWord = await mineToken(1);
        expect(mock.api.anki.addCard).toHaveBeenCalledTimes(2);
        expect(screen.getByTestId('player-anki-session-count')).toHaveTextContent('Session: 2 cards');
        expect(screen.getByTestId('anki-sent-bubble')).toHaveTextContent(`Card #2 "${secondWord}" added to Anki.`);
        expect(useAppStore.getState().notice).toEqual({ kind: 'info', message: `Card #2 "${secondWord}" added to Anki.` });
    });

    it('keeps the session count across episode and season switches and when temporarily changing to a non-Japanese subtitle', async () => {
        const user = userEvent.setup();
        const sourceEnglish: AnimeSubtitleTrack = { id: 'subtitle-English', label: 'English', kind: 'source' };
        const seasonOne = makeAnime([makeEpisode({ id: 1, number: '1' }), makeEpisode({ id: 2, number: '2' })], { id: 5, title: 'Frieren', series: 'Frieren', season: 1 });
        const seasonTwo = makeAnime([makeEpisode({ id: 3, number: '1' })], { id: 6, title: 'Frieren Season 2', series: 'Frieren', season: 2 });
        useAnimeStore.setState({ library: [seasonTwo, seasonOne], playing: { animeId: 5, episodeId: 1 } });
        mock.api.listAnimeSubtitles.mockResolvedValue([JAPANESE, sourceEnglish]);
        enableManualMining('en');

        render(<AnimePlayer />);
        const firstVideo = getVideo();
        attachMockTextTracks(firstVideo, [makeMockTrack('subtitle-Japanese', '猫'), makeMockTrack('subtitle-English', 'Cat')]);
        await subtitleOption('Japanese');
        act(() => {
            firstVideo.dispatchEvent(new Event('cuechange'));
        });

        await mineToken(0);
        expect(screen.getByTestId('player-anki-session-count')).toHaveTextContent('Session: 1 card');

        await user.selectOptions(openedSubtitleMenu(), 'subtitle-English');
        expect(screen.getByTestId('player-anki-session-count')).toHaveTextContent('Session: 1 card');

        await user.click(screen.getByRole('button', { name: 'NEXT EPISODE' }));
        expect(useAnimeStore.getState().playing).toEqual({ animeId: 5, episodeId: 2 });
        expect(screen.getByTestId('player-anki-session-count')).toHaveTextContent('Session: 1 card');

        const secondVideo = getVideo();
        attachMockTextTracks(secondVideo, [makeMockTrack('subtitle-Japanese', '犬')]);
        await subtitleOption('Japanese');
        act(() => {
            secondVideo.dispatchEvent(new Event('cuechange'));
        });
        const secondWord = await mineToken(0);
        expect(screen.getByTestId('player-anki-session-count')).toHaveTextContent('Session: 2 cards');
        expect(screen.getByTestId('anki-sent-bubble')).toHaveTextContent(`Card #2 "${secondWord}" added to Anki.`);

        await user.click(screen.getByRole('button', { name: 'NEXT EPISODE' }));
        expect(useAnimeStore.getState().playing).toEqual({ animeId: 6, episodeId: 3 });
        expect(screen.getByTestId('player-anki-session-count')).toHaveTextContent('Session: 2 cards');

        const thirdVideo = getVideo();
        attachMockTextTracks(thirdVideo, [makeMockTrack('subtitle-Japanese', '鳥')]);
        await subtitleOption('Japanese');
        act(() => {
            thirdVideo.dispatchEvent(new Event('cuechange'));
        });
        const thirdWord = await mineToken(0);
        expect(screen.getByTestId('player-anki-session-count')).toHaveTextContent('Session: 3 cards');
        expect(screen.getByTestId('anki-sent-bubble')).toHaveTextContent(`Card #3 "${thirdWord}" added to Anki.`);
    });

    it('resets the session count when Anki is disabled and when the player is closed and reopened', async () => {
        enableManualMining('en');
        render(<AnimePlayer />);
        const video = getVideo();
        attachMockTextTracks(video, [makeMockTrack('subtitle-Japanese', '猫')]);
        await subtitleOption('Japanese');
        act(() => {
            video.dispatchEvent(new Event('cuechange'));
        });

        await mineToken(0);
        expect(screen.getByTestId('player-anki-session-count')).toHaveTextContent('Session: 1 card');

        act(() => {
            useAppStore.setState({ settings: { ...useAppStore.getState().settings, anki: { ...useAppStore.getState().settings.anki, enabled: false } } });
        });
        expect(screen.queryByTestId('player-anki-session-count')).toBeNull();

        act(() => {
            useAppStore.setState({ settings: { ...useAppStore.getState().settings, anki: { ...useAppStore.getState().settings.anki, enabled: true } } });
        });
        expect(screen.getByTestId('player-anki-session-count')).toHaveTextContent('Session: 0 cards');

        await mineToken(0);
        expect(screen.getByTestId('player-anki-session-count')).toHaveTextContent('Session: 1 card');

        act(() => {
            useAnimeStore.setState({ playing: null });
        });
        expect(screen.queryByTestId('player-anki-session-count')).toBeNull();

        act(() => {
            useAnimeStore.setState({ playing: { animeId: 5, episodeId: 1 } });
        });
        const reopenedVideo = getVideo();
        attachMockTextTracks(reopenedVideo, [makeMockTrack('subtitle-Japanese', '猫')]);
        await subtitleOption('Japanese');
        expect(screen.getByTestId('player-anki-session-count')).toHaveTextContent('Session: 0 cards');
    });

    it('renders localized Portuguese text for the session badge and card toast', async () => {
        enableManualMining('pt');
        render(<AnimePlayer />);
        const video = getVideo();
        attachMockTextTracks(video, [makeMockTrack('subtitle-Japanese', '猫と犬')]);
        await vi.waitFor(() => {
            expect(mock.api.listAnimeSubtitles).toHaveBeenCalledTimes(1);
        });
        act(() => {
            video.dispatchEvent(new Event('cuechange'));
        });

        expect(await screen.findByTestId('player-anki-session-count')).toHaveTextContent('Sessão: 0 cards');

        const firstWord = await mineToken(0, 'Criar card Anki');
        expect(screen.getByTestId('player-anki-session-count')).toHaveTextContent('Sessão: 1 card');
        expect(screen.getByTestId('anki-sent-bubble')).toHaveTextContent(`Card #1 "${firstWord}" adicionado ao Anki.`);
        expect(useAppStore.getState().notice).toEqual({ kind: 'info', message: `Card #1 "${firstWord}" adicionado ao Anki.` });

        const secondWord = await mineToken(1, 'Criar card Anki');
        expect(screen.getByTestId('player-anki-session-count')).toHaveTextContent('Sessão: 2 cards');
        expect(screen.getByTestId('anki-sent-bubble')).toHaveTextContent(`Card #2 "${secondWord}" adicionado ao Anki.`);
    });

    describe('draggable popup position memory', () => {
        it('remembers popup position across words and episodes and resets on header double-click, disabling Anki, or reopening the player', async () => {
            const user = userEvent.setup();
            enableManualMining('en');
            render(<AnimePlayer />);
            const firstVideo = getVideo();
            const stage = firstVideo.parentElement as HTMLElement;
            attachMockTextTracks(firstVideo, [makeMockTrack('subtitle-Japanese', '猫と犬')]);
            await subtitleOption('Japanese');
            act(() => {
                firstVideo.dispatchEvent(new Event('cuechange'));
            });

            const firstOverlay = await screen.findByTestId('subtitle-overlay');
            fireEvent.click(within(firstOverlay).getAllByRole('button')[0] as HTMLElement);
            const firstPopup = await screen.findByTestId('anki-mining-popup');
            expect(firstPopup).not.toHaveClass('player__anki-popup--positioned');

            dragPopupHeader(stage, firstPopup, screen.getByTestId('anki-mining-popup-header'), 300, -100);
            expect(firstPopup).toHaveClass('player__anki-popup--positioned');
            expect(firstPopup.style.left).toBe('100%');
            expect(firstPopup.style.top).toBe('calc(0.25 * (100% - 0px))');

            fireEvent.click(within(firstPopup).getByRole('button', { name: 'Close Anki popup' }));
            expect(screen.queryByTestId('anki-mining-popup')).toBeNull();

            fireEvent.click(within(firstOverlay).getAllByRole('button')[1] as HTMLElement);
            const reopenedForNextWord = await screen.findByTestId('anki-mining-popup');
            expect(reopenedForNextWord).toHaveClass('player__anki-popup--positioned');
            expect(reopenedForNextWord.style.left).toBe('100%');
            expect(reopenedForNextWord.style.top).toBe('calc(0.25 * (100% - 0px))');

            await user.click(screen.getByRole('button', { name: 'NEXT EPISODE' }));
            const secondVideo = getVideo();
            attachMockTextTracks(secondVideo, [makeMockTrack('subtitle-Japanese', '鳥')]);
            await subtitleOption('Japanese');
            act(() => {
                secondVideo.dispatchEvent(new Event('cuechange'));
            });
            const secondOverlay = await screen.findByTestId('subtitle-overlay');
            fireEvent.click(within(secondOverlay).getAllByRole('button')[0] as HTMLElement);
            const nextEpisodePopup = await screen.findByTestId('anki-mining-popup');
            expect(nextEpisodePopup).toHaveClass('player__anki-popup--positioned');
            expect(nextEpisodePopup.style.left).toBe('100%');
            expect(nextEpisodePopup.style.top).toBe('calc(0.25 * (100% - 0px))');

            fireEvent.doubleClick(screen.getByTestId('anki-mining-popup-header'));
            expect(nextEpisodePopup).not.toHaveClass('player__anki-popup--positioned');

            dragPopupHeader(stage, nextEpisodePopup, screen.getByTestId('anki-mining-popup-header'), -300, 100);
            expect(nextEpisodePopup.style.left).toBe('0%');
            expect(nextEpisodePopup.style.top).toBe('calc(0.75 * (100% - 0px))');

            act(() => {
                useAppStore.setState({ settings: { ...useAppStore.getState().settings, anki: { ...useAppStore.getState().settings.anki, enabled: false } } });
            });
            act(() => {
                useAppStore.setState({ settings: { ...useAppStore.getState().settings, anki: { ...useAppStore.getState().settings.anki, enabled: true } } });
            });
            act(() => {
                secondVideo.dispatchEvent(new Event('cuechange'));
            });
            const reenabledOverlay = await screen.findByTestId('subtitle-overlay');
            fireEvent.click(within(reenabledOverlay).getAllByRole('button')[0] as HTMLElement);
            const afterDisablePopup = await screen.findByTestId('anki-mining-popup');
            expect(afterDisablePopup).not.toHaveClass('player__anki-popup--positioned');

            dragPopupHeader(stage, afterDisablePopup, screen.getByTestId('anki-mining-popup-header'), 300, -100);
            expect(afterDisablePopup.style.left).toBe('100%');

            act(() => {
                useAnimeStore.setState({ playing: null });
            });
            act(() => {
                useAnimeStore.setState({ playing: { animeId: 5, episodeId: 1 } });
            });
            const reopenedVideo = getVideo();
            attachMockTextTracks(reopenedVideo, [makeMockTrack('subtitle-Japanese', '猫')]);
            await subtitleOption('Japanese');
            act(() => {
                reopenedVideo.dispatchEvent(new Event('cuechange'));
            });
            const reopenedOverlay = await screen.findByTestId('subtitle-overlay');
            fireEvent.click(within(reopenedOverlay).getAllByRole('button')[0] as HTMLElement);
            const afterReopenPopup = await screen.findByTestId('anki-mining-popup');
            expect(afterReopenPopup).not.toHaveClass('player__anki-popup--positioned');
        });
    });

    describe('mining seek step', () => {
        it('seeks 2 seconds only when Anki mining is enabled with a Japanese subtitle and 5 seconds otherwise', async () => {
            const user = userEvent.setup();
            const sourceEnglish: AnimeSubtitleTrack = { id: 'subtitle-English', label: 'English', kind: 'source' };
            mock.api.listAnimeSubtitles.mockResolvedValue([JAPANESE, sourceEnglish]);
            render(<AnimePlayer />);
            const video = getVideo();
            Object.defineProperty(video, 'duration', { value: 120, configurable: true });
            await subtitleOption('Japanese');

            video.currentTime = 30;
            fireEvent.keyDown(document.body, { key: 'ArrowRight' });
            expect(video.currentTime).toBe(35);
            expect(screen.getByTestId('player-skip')).toHaveTextContent('5s ❯❯');

            enableManualMining('en');
            await vi.waitFor(() => {
                expect(screen.getByTestId('player-anki-session-count')).toBeInTheDocument();
            });
            video.currentTime = 30;
            fireEvent.keyDown(document.body, { key: 'ArrowRight' });
            expect(video.currentTime).toBe(32);
            expect(screen.getByTestId('player-skip')).toHaveTextContent('2s ❯❯');

            fireEvent.keyDown(document.body, { key: 'ArrowLeft' });
            expect(video.currentTime).toBe(30);
            expect(screen.getByTestId('player-skip')).toHaveTextContent('❮❮ 2s');

            await user.selectOptions(openedSubtitleMenu(), 'subtitle-English');
            video.currentTime = 30;
            fireEvent.keyDown(document.body, { key: 'ArrowRight' });
            expect(video.currentTime).toBe(35);
            expect(screen.getByTestId('player-skip')).toHaveTextContent('5s ❯❯');

            await user.selectOptions(openedSubtitleMenu(), 'subtitle-Japanese');
            video.currentTime = 30;
            fireEvent.keyDown(document.body, { key: 'ArrowLeft' });
            expect(video.currentTime).toBe(28);
            expect(screen.getByTestId('player-skip')).toHaveTextContent('❮❮ 2s');

            act(() => {
                useAppStore.setState({ settings: { ...useAppStore.getState().settings, anki: { ...useAppStore.getState().settings.anki, enabled: false } } });
            });
            video.currentTime = 30;
            fireEvent.keyDown(document.body, { key: 'ArrowRight' });
            expect(video.currentTime).toBe(35);
            expect(screen.getByTestId('player-skip')).toHaveTextContent('5s ❯❯');
        });
    });

    describe('mined card viewer flow', () => {
        it('opens the mined card viewer on single-word click without triggering lookup/audio, toggles to creation and back, and skips viewer on multi-token drag', async () => {
            mock.api.anki.knownWords.mockResolvedValue({ ok: true, deckName: 'Default', fieldName: 'Expression', words: ['猫'] });
            mock.api.anki.minedNotes.mockResolvedValue({
                ok: true,
                notes: [
                    {
                        noteId: 50,
                        modelName: 'AnkiMining',
                        tags: ['anime'],
                        expression: '猫',
                        reading: 'ねこ',
                        meaning: 'cat',
                        note: '',
                        sentence: '猫が寝る。',
                        sentenceTranslation: 'The cat sleeps.',
                        frequency: '300',
                        pitch: '[1]',
                        source: 'Naruto - Ep 1 @ 0:10',
                        fields: [],
                        media: []
                    }
                ]
            });
            enableManualMining('en');
            useAppStore.setState({
                settings: {
                    ...useAppStore.getState().settings,
                    anki: { ...useAppStore.getState().settings.anki, lookupMode: 'dictionary', wordAudioSource: 'none' }
                }
            });
            render(<AnimePlayer />);
            const video = getVideo();
            attachMockTextTracks(video, [makeMockTrack('subtitle-Japanese', '猫と犬')]);
            await subtitleOption('Japanese');
            await vi.waitFor(() => {
                expect(mock.api.anki.knownWords).toHaveBeenCalledTimes(1);
            });
            act(() => {
                video.dispatchEvent(new Event('cuechange'));
            });

            const overlay = await screen.findByTestId('subtitle-overlay');
            const tokens = within(overlay).getAllByRole('button');
            const cat = tokens[0] as HTMLElement;
            const dog = tokens[2] as HTMLElement;

            fireEvent.click(cat);
            const minedPopup = await screen.findByTestId('anki-mined-popup');
            expect(await screen.findByTestId('anki-mined-sentence')).toHaveTextContent('猫が寝る。');
            expect(mock.api.anki.lookupDictionary).not.toHaveBeenCalled();
            expect(mock.api.anki.aiLookup).not.toHaveBeenCalled();
            expect(mock.api.anki.extractAudio).not.toHaveBeenCalled();
            expect(mock.api.anki.synthesizeWordAudio).not.toHaveBeenCalled();

            const stage = video.parentElement as HTMLElement;
            dragPopupHeader(stage, minedPopup, screen.getByTestId('anki-mined-popup-header'), 300, -100);

            fireEvent.click(screen.getByRole('button', { name: 'Mine again' }));
            const createPopup = await screen.findByTestId('anki-mining-popup');
            expect(createPopup).toHaveClass('player__anki-popup--positioned');
            expect(createPopup.style.left).toBe('100%');
            expect(mock.api.anki.extractAudio).toHaveBeenCalledTimes(1);

            fireEvent.click(screen.getByRole('button', { name: 'View mined card' }));
            expect(await screen.findByTestId('anki-mined-popup')).toBeInTheDocument();
            fireEvent.click(screen.getByRole('button', { name: 'Close Anki popup' }));

            const originalElementFromPoint = document.elementFromPoint;
            Object.defineProperty(document, 'elementFromPoint', {
                configurable: true,
                value: () => {
                    return dog;
                }
            });
            try {
                fireEvent.pointerDown(cat, { button: 0, clientX: 10, clientY: 10 });
                fireEvent.pointerMove(window, { clientX: 90, clientY: 10 });
                fireEvent.pointerUp(window, { clientX: 90, clientY: 10 });
            } finally {
                Object.defineProperty(document, 'elementFromPoint', {
                    configurable: true,
                    value: originalElementFromPoint
                });
            }
            expect(await screen.findByTestId('anki-mining-popup')).toBeInTheDocument();
            expect(screen.queryByTestId('anki-mined-popup')).toBeNull();
        });

        it('opens the mined card viewer for the dictionary expression of a deinflected token and does not increment session count when addCard fails', async () => {
            mock.api.anki.knownWords.mockResolvedValue({ ok: true, deckName: 'Default', fieldName: 'Expression', words: ['食べる'] });
            mock.api.anki.minedNotes.mockResolvedValue({
                ok: true,
                notes: [
                    {
                        noteId: 60,
                        modelName: 'AnkiMining',
                        tags: [],
                        expression: '食べる',
                        reading: 'たべる',
                        meaning: 'to eat',
                        note: '',
                        sentence: '食べた。',
                        sentenceTranslation: '',
                        frequency: '',
                        pitch: '',
                        source: '',
                        fields: [],
                        media: []
                    }
                ]
            });
            mock.api.anki.addCard.mockResolvedValueOnce({ ok: false, error: { code: 'duplicate', message: 'dup' } });
            enableManualMining('en');
            render(<AnimePlayer />);
            const video = getVideo();
            attachMockTextTracks(video, [makeMockTrack('subtitle-Japanese', '食べた。')]);
            await subtitleOption('Japanese');
            await vi.waitFor(() => {
                expect(mock.api.anki.knownWords).toHaveBeenCalledTimes(1);
            });
            act(() => {
                video.dispatchEvent(new Event('cuechange'));
            });

            const overlay = await screen.findByTestId('subtitle-overlay');
            const buttons = within(overlay).getAllByRole('button');
            const firstToken = buttons[0] as HTMLElement;
            const secondToken = buttons[1] as HTMLElement;
            fireEvent.click(firstToken);
            expect(await screen.findByTestId('anki-mining-popup')).toBeInTheDocument();
            expect(screen.getByRole('button', { name: 'View mined: 食べる' })).toBeInTheDocument();
            expect(mock.api.anki.minedNotes).not.toHaveBeenCalled();

            const originalElementFromPoint = document.elementFromPoint;
            Object.defineProperty(document, 'elementFromPoint', {
                configurable: true,
                value: () => {
                    return secondToken;
                }
            });
            try {
                fireEvent.pointerDown(firstToken, { button: 0, clientX: 10, clientY: 10 });
                fireEvent.pointerMove(window, { clientX: 60, clientY: 10 });
                fireEvent.pointerUp(window, { clientX: 60, clientY: 10 });
            } finally {
                Object.defineProperty(document, 'elementFromPoint', {
                    configurable: true,
                    value: originalElementFromPoint
                });
            }
            expect(await screen.findByTestId('anki-mined-popup')).toBeInTheDocument();
            expect(mock.api.anki.minedNotes).toHaveBeenCalledWith({ expression: '食べる' });

            fireEvent.click(screen.getByRole('button', { name: 'Mine again' }));
            const createButton = await screen.findByRole('button', { name: 'Create Anki card' });
            fireEvent.click(createButton);
            expect(await screen.findByRole('alert')).toHaveTextContent('This note already exists in the selected deck.');
            expect(screen.getByTestId('player-anki-session-count')).toHaveTextContent('Session: 0 cards');
            expect(screen.queryByTestId('anki-sent-bubble')).toBeNull();
        });

        it('keeps an open popup open when Escape cancels a subtitle token drag', async () => {
            enableManualMining('en');
            render(<AnimePlayer />);
            const video = getVideo();
            attachMockTextTracks(video, [makeMockTrack('subtitle-Japanese', '猫と犬')]);
            await subtitleOption('Japanese');
            act(() => {
                video.dispatchEvent(new Event('cuechange'));
            });

            const overlay = await screen.findByTestId('subtitle-overlay');
            const tokens = within(overlay).getAllByRole('button');
            fireEvent.click(tokens[0] as HTMLElement);
            expect(await screen.findByTestId('anki-mining-popup')).toBeInTheDocument();

            fireEvent.pointerDown(tokens[2] as HTMLElement, { button: 0, clientX: 50, clientY: 10 });
            expect(overlay).toHaveAttribute('data-dragging', 'true');
            fireEvent.keyDown(window, { key: 'Escape' });
            expect(overlay).not.toHaveAttribute('data-dragging');
            expect(screen.getByTestId('anki-mining-popup')).toBeInTheDocument();
        });

        it('opens the mined card viewer when dragging across multiple tokens that match a mined expression', async () => {
            mock.api.anki.knownWords.mockResolvedValue({ ok: true, deckName: 'Default', fieldName: 'Expression', words: ['気をつける'] });
            mock.api.anki.minedNotes.mockResolvedValue({
                ok: true,
                notes: [
                    {
                        noteId: 77,
                        modelName: 'AnkiMining',
                        tags: [],
                        expression: '気をつける',
                        reading: 'きをつける',
                        meaning: 'to be careful',
                        note: '',
                        sentence: '気をつけて。',
                        sentenceTranslation: '',
                        frequency: '',
                        pitch: '',
                        source: '',
                        fields: [],
                        media: []
                    }
                ]
            });
            enableManualMining('en');
            render(<AnimePlayer />);
            const video = getVideo();
            attachMockTextTracks(video, [makeMockTrack('subtitle-Japanese', '気をつけて。')]);
            await subtitleOption('Japanese');
            await vi.waitFor(() => {
                expect(mock.api.anki.knownWords).toHaveBeenCalledTimes(1);
            });
            act(() => {
                video.dispatchEvent(new Event('cuechange'));
            });

            const overlay = await screen.findByTestId('subtitle-overlay');
            const buttons = within(overlay).getAllByRole('button');
            const firstToken = buttons[0] as HTMLElement;
            const lastToken = buttons[buttons.length - 1] as HTMLElement;
            const originalElementFromPoint = document.elementFromPoint;
            Object.defineProperty(document, 'elementFromPoint', {
                configurable: true,
                value: () => {
                    return lastToken;
                }
            });
            try {
                fireEvent.pointerDown(firstToken, { button: 0, clientX: 10, clientY: 10 });
                fireEvent.pointerMove(window, { clientX: 120, clientY: 10 });
                fireEvent.pointerUp(window, { clientX: 120, clientY: 10 });
            } finally {
                Object.defineProperty(document, 'elementFromPoint', {
                    configurable: true,
                    value: originalElementFromPoint
                });
            }

            expect(await screen.findByTestId('anki-mined-popup')).toBeInTheDocument();
            expect(mock.api.anki.minedNotes).toHaveBeenCalledWith({ expression: '気をつける' });
        });

        it('opens creation mode with a parent shortcut when clicking a sub-token of a mined phrase', async () => {
            mock.api.anki.knownWords.mockResolvedValue({
                ok: true,
                deckName: 'Default',
                fieldName: 'Expression',
                words: ['お話にならない']
            });
            mock.api.anki.minedNotes.mockResolvedValue({
                ok: true,
                notes: [
                    {
                        noteId: 88,
                        modelName: 'AnkiMining',
                        tags: [],
                        expression: 'お話にならない',
                        reading: 'おはなしにならない',
                        meaning: 'ridiculous',
                        note: '',
                        sentence: 'お話にならないよ',
                        sentenceTranslation: '',
                        frequency: '',
                        pitch: '',
                        source: '',
                        fields: [],
                        media: []
                    }
                ]
            });
            enableManualMining('en');
            render(<AnimePlayer />);
            const video = getVideo();
            attachMockTextTracks(video, [makeMockTrack('subtitle-Japanese', 'お話にならないよ')]);
            await subtitleOption('Japanese');
            await vi.waitFor(() => {
                expect(mock.api.anki.knownWords).toHaveBeenCalledTimes(1);
            });
            act(() => {
                video.dispatchEvent(new Event('cuechange'));
            });

            const overlay = await screen.findByTestId('subtitle-overlay');
            const buttons = within(overlay).getAllByRole('button');
            const naiToken = buttons[3] as HTMLElement;
            expect(naiToken).toHaveClass('player__subtitle-token--mined');

            fireEvent.click(naiToken);
            expect(await screen.findByTestId('anki-mining-popup')).toBeInTheDocument();
            expect(screen.queryByTestId('anki-mined-popup')).toBeNull();
            expect(mock.api.anki.minedNotes).not.toHaveBeenCalled();

            fireEvent.click(screen.getByRole('button', { name: 'View mined: お話にならない' }));
            expect(await screen.findByTestId('anki-mined-popup')).toBeInTheDocument();
            expect(mock.api.anki.minedNotes).toHaveBeenCalledWith({ expression: 'お話にならない' });

            fireEvent.click(screen.getByRole('button', { name: 'Mine again' }));
            expect(await screen.findByTestId('anki-mining-popup')).toBeInTheDocument();
            expect(screen.getByRole('button', { name: 'View mined: お話にならない' })).toBeInTheDocument();
        });

        it('does not add the inflected surface form to knownWords so clicking it again queries the saved dictionary expression', async () => {
            mock.api.anki.knownWords.mockResolvedValue({ ok: true, deckName: 'Default', fieldName: 'Expression', words: [] });
            mock.api.anki.lookupDictionary.mockResolvedValue({
                ok: true,
                hasDictionary: true,
                entries: [
                    {
                        expression: '食べる',
                        reading: 'たべる',
                        meanings: ['to eat'],
                        matchLength: 3,
                        frequency: null,
                        pitch: null
                    }
                ]
            });
            mock.api.anki.addCard.mockResolvedValue({ ok: true, noteId: 99 });
            mock.api.anki.minedNotes.mockResolvedValue({
                ok: true,
                notes: [
                    {
                        noteId: 99,
                        modelName: 'AnkiMining',
                        tags: [],
                        expression: '食べる',
                        reading: 'たべる',
                        meaning: 'to eat',
                        note: '',
                        sentence: '食べた。',
                        sentenceTranslation: '',
                        frequency: '',
                        pitch: '',
                        source: '',
                        fields: [],
                        media: []
                    }
                ]
            });
            enableManualMining('en');
            useAppStore.setState((state) => {
                return {
                    settings: {
                        ...state.settings,
                        anki: {
                            ...state.settings.anki,
                            lookupMode: 'dictionary'
                        }
                    }
                };
            });
            render(<AnimePlayer />);
            const video = getVideo();
            attachMockTextTracks(video, [makeMockTrack('subtitle-Japanese', '食べた。')]);
            await subtitleOption('Japanese');
            await vi.waitFor(() => {
                expect(mock.api.anki.knownWords).toHaveBeenCalledTimes(1);
            });
            act(() => {
                video.dispatchEvent(new Event('cuechange'));
            });

            const overlay = await screen.findByTestId('subtitle-overlay');
            const buttons = within(overlay).getAllByRole('button');
            const firstToken = buttons[0] as HTMLElement;
            const secondToken = buttons[1] as HTMLElement;
            const originalElementFromPoint = document.elementFromPoint;
            Object.defineProperty(document, 'elementFromPoint', {
                configurable: true,
                value: () => {
                    return secondToken;
                }
            });
            try {
                fireEvent.pointerDown(firstToken, { button: 0, clientX: 10, clientY: 10 });
                fireEvent.pointerMove(window, { clientX: 60, clientY: 10 });
                fireEvent.pointerUp(window, { clientX: 60, clientY: 10 });

                expect(await screen.findByText('たべる')).toBeInTheDocument();
                fireEvent.click(screen.getByRole('button', { name: 'Create Anki card' }));
                expect(await screen.findByTestId('anki-sent-bubble')).toHaveTextContent('Card #1 "食べる" added to Anki.');

                fireEvent.pointerDown(firstToken, { button: 0, clientX: 10, clientY: 10 });
                fireEvent.pointerMove(window, { clientX: 60, clientY: 10 });
                fireEvent.pointerUp(window, { clientX: 60, clientY: 10 });
            } finally {
                Object.defineProperty(document, 'elementFromPoint', {
                    configurable: true,
                    value: originalElementFromPoint
                });
            }

            expect(await screen.findByTestId('anki-mined-popup')).toBeInTheDocument();
            expect(mock.api.anki.minedNotes).toHaveBeenCalledWith({ expression: '食べる' });
        });
    });
});
