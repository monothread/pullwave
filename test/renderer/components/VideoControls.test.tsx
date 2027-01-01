// @vitest-environment jsdom
import { createRef, type RefObject } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { openedPlayerSettings } from '../../helpers/playerSettings';
import { fakeCue, fakeTextTrackList, type FakeTextTrack } from '../../helpers/textTracks';
import type { PlaybackRange } from '@renderer/components/playbackRange';
import type { SubtitleManagerSetting } from '@renderer/components/PlayerSettings';
import { VideoControls, formatClock, formatClockWithMilliseconds, type SubtitleOption } from '@renderer/components/VideoControls';
import type { SeekPreviewSource } from '@renderer/components/seekPreview';
import { useStorageStore } from '@renderer/store/storageStore';

const seekPreview = vi.hoisted(() => {
    return { frame: null as HTMLCanvasElement | null, calls: [] as Array<[SeekPreviewSource | undefined, number | null]> };
});

vi.mock('@renderer/hooks/useSeekPreview', () => {
    return {
        useSeekPreview: (source: SeekPreviewSource | undefined, second: number | null): HTMLCanvasElement | null => {
            seekPreview.calls.push([source, second]);
            return seekPreview.frame;
        }
    };
});

interface Harness {
    video: HTMLVideoElement;
    ref: RefObject<HTMLVideoElement | null>;
    play: ReturnType<typeof vi.fn>;
    pause: ReturnType<typeof vi.fn>;
    unmount: () => void;
    onSelectSubtitle: ReturnType<typeof vi.fn>;
}

const OPTIONS: SubtitleOption[] = [
    { id: 'default', label: 'English' },
    { id: 'subtitle-Japanese', label: 'Japanese' }
];

function setupOpen(subtitles: SubtitleOption[] = OPTIONS, duration = 120, selected: string | null = 'default'): Harness {
    const harness = setup(subtitles, duration, selected);
    openedPlayerSettings();
    return harness;
}

function setup(subtitles: SubtitleOption[] = OPTIONS, duration = 120, selected: string | null = 'default'): Harness {
    const video = document.createElement('video');
    Object.defineProperty(video, 'duration', { value: duration, configurable: true });
    const play = vi.fn(() => {
        Object.defineProperty(video, 'paused', { value: false, configurable: true });
        return Promise.resolve();
    });
    const pause = vi.fn(() => {
        Object.defineProperty(video, 'paused', { value: true, configurable: true });
    });
    video.play = play;
    video.pause = pause;
    const stage = document.createElement('div');
    stage.appendChild(video);
    document.body.appendChild(stage);
    const ref = createRef<HTMLVideoElement>();
    (ref as { current: HTMLVideoElement | null }).current = video;
    const onSelectSubtitle = vi.fn();
    const { unmount } = render(<VideoControls video={ref} subtitles={subtitles} selectedSubtitle={selected} onSelectSubtitle={onSelectSubtitle} />);
    return { video, ref, play, pause, unmount, onSelectSubtitle };
}

function setupRange(range: PlaybackRange = { start: 20, end: 50 }, readyState = 0) {
    const video = document.createElement('video');
    Object.defineProperty(video, 'duration', { value: 120, configurable: true });
    Object.defineProperty(video, 'readyState', { value: readyState, configurable: true });
    Object.defineProperty(video, 'paused', { value: true, configurable: true, writable: true });
    const play = vi.fn(() => {
        Object.defineProperty(video, 'paused', { value: false, configurable: true, writable: true });
        video.dispatchEvent(new Event('play'));
        return Promise.resolve();
    });
    const pause = vi.fn(() => {
        Object.defineProperty(video, 'paused', { value: true, configurable: true, writable: true });
    });
    video.play = play;
    video.pause = pause;
    document.body.appendChild(video);
    const ref = createRef<HTMLVideoElement>();
    (ref as { current: HTMLVideoElement | null }).current = video;
    const view = render(<VideoControls video={ref} subtitles={[]} selectedSubtitle={null} onSelectSubtitle={vi.fn()} range={range} />);
    return { video, ref, play, pause, ...view };
}

beforeEach(() => {
    window.localStorage.clear();
});

afterEach(() => {
    document.body.innerHTML = '';
    seekPreview.frame = null;
    seekPreview.calls.length = 0;
});

describe('formatClock', () => {
    it.each([
        [0, '0:00'],
        [5, '0:05'],
        [65, '1:05'],
        [600, '10:00'],
        [3600, '1:00:00'],
        [3725.9, '1:02:05'],
        [Number.NaN, '0:00'],
        [Number.POSITIVE_INFINITY, '0:00'],
        [-4, '0:00']
    ])('formats %s as %s', (seconds, expected) => {
        expect(formatClock(seconds)).toBe(expected);
    });
});

describe('formatClockWithMilliseconds', () => {
    it.each([
        [0, '0:00.000'],
        [0.005, '0:00.005'],
        [5.25, '0:05.250'],
        [65.123, '1:05.123'],
        [59.9996, '1:00.000'],
        [3600, '1:00:00.000'],
        [3725.9, '1:02:05.900'],
        [Number.NaN, '0:00.000'],
        [Number.POSITIVE_INFINITY, '0:00.000'],
        [Number.NEGATIVE_INFINITY, '0:00.000'],
        [-0.001, '0:00.000'],
        [-4, '0:00.000']
    ])('formats %s as %s', (seconds, expected) => {
        expect(formatClockWithMilliseconds(seconds)).toBe(expected);
    });
});

describe('VideoControls millisecond precision', () => {
    it('shows milliseconds on current time, duration and hover tooltip when precision is milliseconds', () => {
        const video = document.createElement('video');
        Object.defineProperty(video, 'duration', { value: 120, configurable: true });
        Object.defineProperty(video, 'currentTime', { value: 1.234, configurable: true, writable: true });
        const ref = { current: video };
        render(<VideoControls video={ref} subtitles={[]} selectedSubtitle={null} onSelectSubtitle={vi.fn()} range={{ start: 1, end: 2.5 }} precision="milliseconds" />);
        expect(screen.getByText('0:00.234')).toBeInTheDocument();
        expect(screen.getByText('0:01.500')).toBeInTheDocument();
        const slider = screen.getByRole('slider', { name: 'Seek' });
        slider.getBoundingClientRect = () => {
            return { left: 0, right: 100, width: 100, top: 0, bottom: 10, height: 10, x: 0, y: 0, toJSON: () => { return {}; } };
        };
        fireEvent.mouseMove(slider, { clientX: 50 });
        expect(screen.getByRole('tooltip')).toHaveTextContent('0:00.750');
        act(() => {
            video.currentTime = 1.875;
            fireEvent.timeUpdate(video);
        });
        expect(screen.getByText('0:00.875')).toBeInTheDocument();
    });

    it('shows milliseconds without a range when precision is milliseconds', () => {
        const video = document.createElement('video');
        Object.defineProperty(video, 'duration', { value: 4.5, configurable: true });
        Object.defineProperty(video, 'currentTime', { value: 0.25, configurable: true, writable: true });
        const ref = { current: video };
        render(<VideoControls video={ref} subtitles={[]} selectedSubtitle={null} onSelectSubtitle={vi.fn()} precision="milliseconds" />);
        expect(screen.getByText('0:00.250')).toBeInTheDocument();
        expect(screen.getByText('0:04.500')).toBeInTheDocument();
    });
});

function fill(): HTMLElement {
    return document.querySelector('.player__timeline .progress__bar') as HTMLElement;
}

describe('VideoControls', () => {
    it('starts paused at 0:00 with the duration of the video', () => {
        setup();
        expect(screen.getByRole('button', { name: 'Play' })).toHaveTextContent('▶');
        expect(screen.getByRole('button', { name: 'Play' }).querySelector('.player__icon')).toHaveClass('player__icon--play');
        expect(screen.getAllByText('0:00')).toHaveLength(1);
        expect(screen.getByText('2:00')).toBeInTheDocument();
        expect(screen.getByRole('slider', { name: 'Seek' })).toHaveAttribute('max', '120');
        expect(screen.getByRole('slider', { name: 'Volume' })).toHaveValue('1');
    });

    it('shows a zero duration while it is unknown', () => {
        setup(OPTIONS, Number.NaN);
        expect(screen.getAllByText('0:00')).toHaveLength(2);
        expect(screen.getByRole('slider', { name: 'Seek' })).toHaveAttribute('max', '0');
    });

    it('plays and pauses the video', async () => {
        const { video, play, pause } = setup();
        const user = userEvent.setup();

        await user.click(screen.getByRole('button', { name: 'Play' }));
        expect(play).toHaveBeenCalledTimes(1);
        act(() => {
            fireEvent.play(video);
        });
        expect(screen.getByRole('button', { name: 'Pause' })).toHaveTextContent('❚❚');
        expect(screen.getByRole('button', { name: 'Pause' }).querySelector('.player__icon')).toHaveClass('player__icon--pause');
        expect(document.querySelector('.player__controls')).toHaveAttribute('data-playing', 'true');

        await user.click(screen.getByRole('button', { name: 'Pause' }));
        expect(pause).toHaveBeenCalledTimes(1);
        act(() => {
            fireEvent.pause(video);
        });
        expect(screen.getByRole('button', { name: 'Play' })).toBeInTheDocument();
        expect(document.querySelector('.player__controls')).toHaveAttribute('data-playing', 'false');
    });

    it('ignores a play request the browser refuses', async () => {
        const { video, play } = setup();
        play.mockImplementationOnce(() => {
            return Promise.reject(new Error('NotAllowedError'));
        });
        await userEvent.setup().click(screen.getByRole('button', { name: 'Play' }));
        expect(play).toHaveBeenCalledTimes(1);
        expect(video.paused).toBe(true);
    });

    it('follows the playback time', () => {
        const { video } = setup();
        video.currentTime = 75;
        act(() => {
            fireEvent.timeUpdate(video);
        });
        expect(screen.getByText('1:15')).toBeInTheDocument();
        const seek = screen.getByRole('slider', { name: 'Seek' });
        expect(seek).toHaveValue('75');
        expect(fill().style.width).toBe('62.5%');
    });

    it('lets the thumb of the timeline stand at any time, not only at steps', () => {
        const { video } = setup();
        const seek = screen.getByRole('slider', { name: 'Seek' });
        expect(seek).toHaveAttribute('step', 'any');
        video.currentTime = 42.437;
        act(() => {
            fireEvent.timeUpdate(video);
        });
        expect(seek).toHaveValue('42.437');
    });

    it('seeks when the slider moves', () => {
        const { video } = setup();
        fireEvent.change(screen.getByRole('slider', { name: 'Seek' }), { target: { value: '42' } });
        expect(video.currentTime).toBe(42);
    });

    it.each([
        ['ArrowRight', 50, 55],
        ['ArrowLeft', 50, 45],
        ['ArrowLeft', 2, 0],
        ['ArrowRight', 118, 120]
    ])('moves 5 seconds with %s from %s to %s', (key, from, to) => {
        const { video } = setup();
        video.currentTime = from;
        act(() => {
            fireEvent.timeUpdate(video);
        });
        const keyEvent = fireEvent.keyDown(screen.getByRole('slider', { name: 'Seek' }), { key });
        expect(keyEvent).toBe(false);
        expect(video.currentTime).toBe(to);
    });

    it('leaves other keys alone, so Escape still closes the dialog', () => {
        const { video } = setup();
        video.currentTime = 10;
        act(() => {
            fireEvent.timeUpdate(video);
        });
        const notPrevented = fireEvent.keyDown(screen.getByRole('slider', { name: 'Seek' }), { key: 'Escape' });
        expect(notPrevented).toBe(true);
        expect(video.currentTime).toBe(10);
    });

    describe('keyboard shortcuts', () => {
        function pressOn(target: Element, init: KeyboardEventInit): boolean {
            return fireEvent.keyDown(target, init);
        }

        function setVideoState(video: HTMLVideoElement, values: { currentTime?: number; volume?: number; muted?: boolean }): void {
            Object.assign(video, values);
        }

        it('plays and pauses with the space bar from anywhere on the page', () => {
            const { video, play, pause } = setup();

            const firstPress = pressOn(document.body, { key: ' ' });
            expect(firstPress).toBe(false);
            expect(play).toHaveBeenCalledTimes(1);
            expect(pause).not.toHaveBeenCalled();

            pressOn(document.body, { key: ' ' });
            expect(pause).toHaveBeenCalledTimes(1);
            expect(play).toHaveBeenCalledTimes(1);
            expect(video.paused).toBe(true);
        });

        it('plays with the space bar when the focus is on the video stage', () => {
            const { video, play } = setup();
            pressOn(video.parentElement as HTMLElement, { key: ' ' });
            expect(play).toHaveBeenCalledTimes(1);
        });

        it('plays with the space bar when the focus is on the seek slider', () => {
            const { play } = setup();
            pressOn(screen.getByRole('slider', { name: 'Seek' }), { key: ' ' });
            expect(play).toHaveBeenCalledTimes(1);
        });

        it('plays with the space bar even when a button of the bar has the focus, without pressing it', () => {
            const { video, play } = setup();
            const mute = screen.getByRole('button', { name: 'Mute' });
            mute.focus();
            expect(pressOn(mute, { key: ' ' })).toBe(false);
            expect(fireEvent.keyUp(mute, { key: ' ' })).toBe(false);
            expect(play).toHaveBeenCalledTimes(1);
            expect(video.muted).toBe(false);
        });

        it('plays with the space bar when a button outside the bar has the focus, like the close button of the player', () => {
            const { play } = setup();
            const close = document.createElement('button');
            document.body.appendChild(close);
            close.focus();
            expect(pressOn(close, { key: ' ' })).toBe(false);
            expect(fireEvent.keyUp(close, { key: ' ' })).toBe(false);
            expect(play).toHaveBeenCalledTimes(1);
        });

        it('leaves the space bar to a focused button of the settings, which is pressed by it', async () => {
            const { play, pause } = setup();
            openedPlayerSettings();
            const larger = screen.getByRole('button', { name: 'Larger subtitles' });
            expect(pressOn(larger, { key: ' ' })).toBe(true);
            expect(fireEvent.keyUp(larger, { key: ' ' })).toBe(true);
            expect(play).not.toHaveBeenCalled();
            expect(pause).not.toHaveBeenCalled();
        });

        it('does not hold back the release of other keys', () => {
            setup();
            expect(fireEvent.keyUp(document.body, { key: 'a' })).toBe(true);
            expect(fireEvent.keyUp(document.body, { key: ' ', ctrlKey: true })).toBe(true);
        });

        it.each([
            ['ArrowRight', 50, 55],
            ['ArrowLeft', 50, 45],
            ['ArrowLeft', 2, 0],
            ['ArrowRight', 118, 120]
        ])('moves 5 seconds with %s from %s to %s from anywhere on the page', (key, from, to) => {
            const { video } = setup();
            setVideoState(video, { currentTime: from });
            const notPrevented = pressOn(document.body, { key });
            expect(notPrevented).toBe(false);
            expect(video.currentTime).toBe(to);
        });

        it('flashes the seek over the video: forward on the right, backward on the left, and not for the other keys', () => {
            const { video } = setup();
            setVideoState(video, { currentTime: 50 });
            expect(screen.queryByTestId('player-skip')).toBeNull();
            pressOn(document.body, { key: 'ArrowRight' });
            const forward = screen.getByTestId('player-skip');
            expect(forward).toHaveClass('player__skip', 'player__skip--forward');
            expect(forward).toHaveAttribute('aria-hidden', 'true');
            expect(forward).toHaveTextContent('5s ❯❯');
            pressOn(document.body, { key: 'ArrowLeft' });
            const backward = screen.getByTestId('player-skip');
            expect(backward).toHaveClass('player__skip', 'player__skip--backward');
            expect(backward).toHaveTextContent('❮❮ 5s');
            expect(backward).not.toBe(forward);
            ['animationend', 'webkitAnimationEnd'].forEach((name) => {
                fireEvent(backward, new Event(name, { bubbles: true }));
            });
            expect(screen.queryByTestId('player-skip')).toBeNull();
            pressOn(document.body, { key: 'ArrowUp' });
            pressOn(document.body, { key: ' ' });
            expect(screen.queryByTestId('player-skip')).toBeNull();
        });

        it.each([
            ['ArrowUp', 0.5, 0.55],
            ['ArrowDown', 0.5, 0.45],
            ['ArrowUp', 0.98, 1],
            ['ArrowDown', 0.03, 0],
            ['ArrowUp', 1, 1],
            ['ArrowDown', 0, 0]
        ])('changes the volume with %s from %s to %s', (key, from, to) => {
            const { video } = setup();
            setVideoState(video, { volume: from });
            const notPrevented = pressOn(document.body, { key });
            expect(notPrevented).toBe(false);
            expect(video.volume).toBe(to);
            expect(video.muted).toBe(to === 0);
        });

        it('does not drift from zero after many steps down', () => {
            const { video } = setup();
            setVideoState(video, { volume: 0.15 });
            pressOn(document.body, { key: 'ArrowDown' });
            pressOn(document.body, { key: 'ArrowDown' });
            pressOn(document.body, { key: 'ArrowDown' });
            expect(video.volume).toBe(0);
            expect(video.muted).toBe(true);
        });

        it('raises the volume from silence and unmutes when the video was muted', () => {
            const { video } = setup();
            setVideoState(video, { volume: 0.8, muted: true });
            pressOn(document.body, { key: 'ArrowUp' });
            expect(video.volume).toBe(0.05);
            expect(video.muted).toBe(false);
        });

        it('moves 5 seconds with the arrows on the seek slider', () => {
            const { video } = setup();
            setVideoState(video, { currentTime: 30 });
            const notPrevented = pressOn(screen.getByRole('slider', { name: 'Seek' }), { key: 'ArrowRight' });
            expect(notPrevented).toBe(false);
            expect(video.currentTime).toBe(35);
        });

        it('uses the custom seekStepSeconds for arrow keys, clamping, and the skip flash label', () => {
            const video = document.createElement('video');
            Object.defineProperty(video, 'duration', { value: 120, configurable: true });
            const stage = document.createElement('div');
            stage.appendChild(video);
            document.body.appendChild(stage);
            const ref = createRef<HTMLVideoElement>();
            (ref as { current: HTMLVideoElement | null }).current = video;
            const onSelectSubtitle = vi.fn();
            const { rerender } = render(
                <VideoControls video={ref} subtitles={OPTIONS} selectedSubtitle="subtitle-Japanese" onSelectSubtitle={onSelectSubtitle} seekStepSeconds={2} />
            );

            setVideoState(video, { currentTime: 50 });
            expect(pressOn(document.body, { key: 'ArrowRight' })).toBe(false);
            expect(video.currentTime).toBe(52);
            expect(screen.getByTestId('player-skip')).toHaveTextContent('2s ❯❯');

            expect(pressOn(document.body, { key: 'ArrowLeft' })).toBe(false);
            expect(video.currentTime).toBe(50);
            expect(screen.getByTestId('player-skip')).toHaveTextContent('❮❮ 2s');

            setVideoState(video, { currentTime: 1 });
            pressOn(document.body, { key: 'ArrowLeft' });
            expect(video.currentTime).toBe(0);

            setVideoState(video, { currentTime: 119 });
            pressOn(document.body, { key: 'ArrowRight' });
            expect(video.currentTime).toBe(120);

            rerender(
                <VideoControls video={ref} subtitles={OPTIONS} selectedSubtitle="default" onSelectSubtitle={onSelectSubtitle} seekStepSeconds={5} />
            );
            expect(screen.getByTestId('player-skip')).toHaveTextContent('2s ❯❯');

            setVideoState(video, { currentTime: 50 });
            pressOn(document.body, { key: 'ArrowRight' });
            expect(video.currentTime).toBe(55);
            expect(screen.getByTestId('player-skip')).toHaveTextContent('5s ❯❯');
        });

        it('leaves the arrows to the volume slider, which moves by them', () => {
            const { video } = setup();
            setVideoState(video, { currentTime: 30, volume: 0.5 });
            const notPrevented = pressOn(screen.getByRole('slider', { name: 'Volume' }), { key: 'ArrowUp' });
            expect(notPrevented).toBe(true);
            expect(video.currentTime).toBe(30);
            expect(video.volume).toBe(0.5);
        });

        it.each([' ', 'ArrowRight', 'ArrowUp'])('leaves %s to a text field', (key) => {
            const { video, play } = setup();
            setVideoState(video, { currentTime: 30, volume: 0.5 });
            const field = document.createElement('input');
            field.type = 'text';
            document.body.appendChild(field);
            const notPrevented = pressOn(field, { key });
            expect(notPrevented).toBe(true);
            expect(play).not.toHaveBeenCalled();
            expect(video.currentTime).toBe(30);
            expect(video.volume).toBe(0.5);
        });

        it('leaves the keys to a select and to a text area', () => {
            const { video, play } = setup();
            setVideoState(video, { currentTime: 30 });
            const select = document.createElement('select');
            const area = document.createElement('textarea');
            document.body.append(select, area);
            expect(pressOn(select, { key: 'ArrowRight' })).toBe(true);
            expect(pressOn(area, { key: ' ' })).toBe(true);
            expect(play).not.toHaveBeenCalled();
            expect(video.currentTime).toBe(30);
        });

        it('leaves the keys to an editable element', () => {
            const { play } = setup();
            const editable = document.createElement('div');
            Object.defineProperty(editable, 'isContentEditable', { value: true });
            document.body.appendChild(editable);
            expect(pressOn(editable, { key: ' ' })).toBe(true);
            expect(play).not.toHaveBeenCalled();
        });

        it.each([
            ['ctrlKey', 'ArrowRight'],
            ['altKey', 'ArrowLeft'],
            ['metaKey', ' '],
            ['shiftKey', 'ArrowUp']
        ])('ignores %s combined with %s', (modifier, key) => {
            const { video, play } = setup();
            setVideoState(video, { currentTime: 30, volume: 0.5 });
            const notPrevented = pressOn(document.body, { key, [modifier]: true });
            expect(notPrevented).toBe(true);
            expect(play).not.toHaveBeenCalled();
            expect(video.currentTime).toBe(30);
            expect(video.volume).toBe(0.5);
        });

        it('does nothing for a duration that is not known yet when seeking', () => {
            const { video } = setup(OPTIONS, Number.NaN);
            setVideoState(video, { currentTime: 0 });
            pressOn(document.body, { key: 'ArrowRight' });
            expect(video.currentTime).toBe(0);
        });

        it('stops listening when the controls are removed', () => {
            const { play, unmount } = setup();
            unmount();
            const notPrevented = pressOn(document.body, { key: ' ' });
            expect(notPrevented).toBe(true);
            expect(play).not.toHaveBeenCalled();
        });
    });

    it('mutes and unmutes the video', async () => {
        const { video } = setup();
        const user = userEvent.setup();

        await user.click(screen.getByRole('button', { name: 'Mute' }));
        expect(video.muted).toBe(true);
        act(() => {
            fireEvent(video, new Event('volumechange'));
        });
        expect(screen.getByRole('button', { name: 'Unmute' })).toHaveTextContent('🔇');
        expect(screen.getByRole('button', { name: 'Unmute' }).querySelector('.player__icon')).toHaveClass('player__icon--mute');
        expect(screen.getByRole('slider', { name: 'Volume' })).toHaveValue('0');

        await user.click(screen.getByRole('button', { name: 'Unmute' }));
        expect(video.muted).toBe(false);
        act(() => {
            fireEvent(video, new Event('volumechange'));
        });
        expect(screen.getByRole('button', { name: 'Mute' })).toHaveTextContent('🔊');
        expect(screen.getByRole('button', { name: 'Mute' }).querySelector('.player__icon')).toHaveClass('player__icon--volume');
        expect(screen.getByRole('slider', { name: 'Volume' })).toHaveValue('1');
    });

    it('changes the volume and mutes at zero', () => {
        const { video } = setup();
        const volume = screen.getByRole('slider', { name: 'Volume' });

        fireEvent.change(volume, { target: { value: '0.5' } });
        expect(video.volume).toBe(0.5);
        expect(video.muted).toBe(false);
        act(() => {
            fireEvent(video, new Event('volumechange'));
        });
        expect(volume.style.getPropertyValue('--progress')).toBe('50%');

        fireEvent.change(volume, { target: { value: '0' } });
        expect(video.volume).toBe(0);
        expect(video.muted).toBe(true);
        act(() => {
            fireEvent(video, new Event('volumechange'));
        });
        expect(screen.getByRole('button', { name: 'Unmute' })).toBeInTheDocument();
    });

    describe('subtitles', () => {
        it('lists the subtitles with an option to turn them off, and shows the selected one', () => {
            setupOpen();
            const select = screen.getByRole('combobox', { name: 'Subtitles' });
            expect(select).toHaveValue('default');
            expect(
                within(select)
                    .getAllByRole('option')
                    .map((option) => {
                        return [option.getAttribute('value'), option.textContent];
                    })
            ).toEqual([
                ['off', 'Off'],
                ['default', 'English'],
                ['subtitle-Japanese', 'Japanese']
            ]);
        });

        it('shows "off" when no subtitle is selected', () => {
            setupOpen(OPTIONS, 120, null);
            expect(screen.getByRole('combobox', { name: 'Subtitles' })).toHaveValue('off');
        });

        it('tells which subtitle was chosen, and null for off', async () => {
            const { onSelectSubtitle } = setupOpen();
            const user = userEvent.setup();
            await user.selectOptions(screen.getByRole('combobox', { name: 'Subtitles' }), 'subtitle-Japanese');
            expect(onSelectSubtitle).toHaveBeenLastCalledWith('subtitle-Japanese');
            await user.selectOptions(screen.getByRole('combobox', { name: 'Subtitles' }), 'off');
            expect(onSelectSubtitle).toHaveBeenLastCalledWith(null);
            expect(onSelectSubtitle).toHaveBeenCalledTimes(2);
        });

        it('keeps the settings closed until the gear is clicked, and the sound stays on the bar', async () => {
            setup();
            const user = userEvent.setup();
            const gear = screen.getByRole('button', { name: 'Settings' });
            expect(gear).toHaveAttribute('aria-expanded', 'false');
            expect(gear).toHaveAttribute('aria-haspopup', 'dialog');
            expect(screen.queryByRole('dialog', { name: 'Settings' })).not.toBeInTheDocument();
            expect(screen.queryByRole('combobox', { name: 'Subtitles' })).not.toBeInTheDocument();
            expect(screen.getByRole('button', { name: 'Mute' })).toBeInTheDocument();
            expect(screen.getByRole('slider', { name: 'Volume' })).toBeInTheDocument();

            await user.click(gear);
            expect(gear).toHaveAttribute('aria-expanded', 'true');
            const dialog = screen.getByRole('dialog', { name: 'Settings' });
            expect(within(dialog).getByRole('combobox', { name: 'Subtitles' })).toBeInTheDocument();
            expect(within(dialog).getByRole('group', { name: 'Subtitle size' })).toBeInTheDocument();
            expect(within(dialog).queryByRole('combobox', { name: 'Subtitle color' })).not.toBeInTheDocument();
            expect(within(dialog).queryByRole('combobox', { name: 'Subtitle background' })).not.toBeInTheDocument();
            expect(within(dialog).queryByRole('button', { name: 'Mute' })).not.toBeInTheDocument();

            await user.click(gear);
            expect(gear).toHaveAttribute('aria-expanded', 'false');
            expect(screen.queryByRole('dialog', { name: 'Settings' })).not.toBeInTheDocument();
        });

        it('closes the settings with Escape and with a click outside, but not with a click inside', async () => {
            setup();
            const user = userEvent.setup();
            const gear = screen.getByRole('button', { name: 'Settings' });

            await user.click(gear);
            await user.click(screen.getByText('Subtitle size'));
            expect(screen.getByRole('dialog', { name: 'Settings' })).toBeInTheDocument();
            await user.keyboard('{Escape}');
            expect(screen.queryByRole('dialog', { name: 'Settings' })).not.toBeInTheDocument();

            await user.click(gear);
            await user.click(document.body);
            expect(screen.queryByRole('dialog', { name: 'Settings' })).not.toBeInTheDocument();

            await user.click(gear);
            await user.keyboard('a');
            expect(screen.getByRole('dialog', { name: 'Settings' })).toBeInTheDocument();
        });

        it('does not seek the video with the arrows inside the settings', async () => {
            const { video } = setup();
            Object.defineProperty(video, 'currentTime', { value: 10, writable: true, configurable: true });
            openedPlayerSettings();
            const user = userEvent.setup();
            screen.getByRole('combobox', { name: 'Subtitles' }).focus();
            await user.keyboard('{ArrowRight}');
            expect(video.currentTime).toBe(10);
        });

        it('has no gear when the video has no subtitles, because there is nothing to set', () => {
            setup([]);
            expect(screen.queryByRole('button', { name: 'Settings' })).not.toBeInTheDocument();
            expect(screen.queryByRole('combobox', { name: 'Subtitles' })).not.toBeInTheDocument();
        });

        it('says in the bar whether a line of the selected track is at the top of the video', () => {
            const { video } = setup(OPTIONS, 120, 'subtitle-Japanese');
            const element = document.createElement('track');
            video.append(element);
            const track: FakeTextTrack = { id: 'subtitle-Japanese', mode: 'showing', activeCues: [{ line: 'auto', snapToLines: true }] };
            Object.defineProperty(video, 'textTracks', { value: fakeTextTrackList([track]), configurable: true });
            const bar = document.querySelector('.player__controls');
            act(() => {
                element.dispatchEvent(new Event('cuechange'));
            });
            expect(bar).toHaveAttribute('data-high-subtitle', 'false');
            track.activeCues = [{ line: 5, snapToLines: false }];
            act(() => {
                element.dispatchEvent(new Event('cuechange'));
            });
            expect(bar).toHaveAttribute('data-high-subtitle', 'true');
        });

        it('shows the selected track and hides the others', () => {
            const { video, ref, unmount } = setup(OPTIONS, 120, 'subtitle-Japanese');
            const tracks: FakeTextTrack[] = [{ id: 'default', mode: 'showing' }, { id: 'subtitle-Japanese', mode: 'disabled' }, { id: 'other', mode: 'showing' }];
            Object.defineProperty(video, 'textTracks', { value: fakeTextTrackList(tracks), configurable: true });
            unmount();
            render(<VideoControls video={ref} subtitles={OPTIONS} selectedSubtitle="subtitle-Japanese" onSelectSubtitle={vi.fn()} />);
            expect(
                tracks.map((track) => {
                    return [track.id, track.mode];
                })
            ).toEqual([
                ['default', 'disabled'],
                ['subtitle-Japanese', 'showing'],
                ['other', 'disabled']
            ]);
        });

        it('puts the choice back when the browser shows another track by itself afterwards', () => {
            const { video, ref, unmount } = setup(OPTIONS, 120, 'subtitle-Japanese');
            const tracks: FakeTextTrack[] = [{ id: 'default', mode: 'disabled' }, { id: 'subtitle-Japanese', mode: 'showing' }, { id: 'other', mode: 'disabled' }];
            const list = fakeTextTrackList(tracks);
            Object.defineProperty(video, 'textTracks', { value: list, configurable: true });
            unmount();
            render(<VideoControls video={ref} subtitles={OPTIONS} selectedSubtitle="subtitle-Japanese" onSelectSubtitle={vi.fn()} />);

            (tracks[2] as FakeTextTrack).mode = 'showing';
            list.dispatchEvent(new Event('change'));

            expect(
                tracks.map((track) => {
                    return [track.id, track.mode];
                })
            ).toEqual([
                ['default', 'disabled'],
                ['subtitle-Japanese', 'showing'],
                ['other', 'disabled']
            ]);
        });

        it('puts the choice back when the chosen track is hidden by the browser', () => {
            const { video, ref, unmount } = setup(OPTIONS, 120, 'subtitle-Japanese');
            const tracks: FakeTextTrack[] = [{ id: 'default', mode: 'disabled' }, { id: 'subtitle-Japanese', mode: 'showing' }];
            const list = fakeTextTrackList(tracks);
            Object.defineProperty(video, 'textTracks', { value: list, configurable: true });
            unmount();
            render(<VideoControls video={ref} subtitles={OPTIONS} selectedSubtitle="subtitle-Japanese" onSelectSubtitle={vi.fn()} />);

            (tracks[1] as FakeTextTrack).mode = 'disabled';
            list.dispatchEvent(new Event('change'));

            expect((tracks[1] as FakeTextTrack).mode).toBe('showing');
        });

        it('applies the choice to a track that is added afterwards', () => {
            const { video, ref, unmount } = setup(OPTIONS, 120, 'subtitle-Japanese');
            const tracks: FakeTextTrack[] = [{ id: 'subtitle-Japanese', mode: 'showing' }];
            const list = fakeTextTrackList(tracks);
            Object.defineProperty(video, 'textTracks', { value: list, configurable: true });
            unmount();
            render(<VideoControls video={ref} subtitles={OPTIONS} selectedSubtitle="subtitle-Japanese" onSelectSubtitle={vi.fn()} />);

            tracks.push({ id: 'added', mode: 'showing' });
            list.dispatchEvent(new Event('addtrack'));

            expect(
                tracks.map((track) => {
                    return [track.id, track.mode];
                })
            ).toEqual([
                ['subtitle-Japanese', 'showing'],
                ['added', 'disabled']
            ]);
        });

        it('stops listening to the tracks when the controls go away', () => {
            const { video, ref, unmount } = setup(OPTIONS, 120, 'subtitle-Japanese');
            const tracks: FakeTextTrack[] = [{ id: 'default', mode: 'disabled' }, { id: 'subtitle-Japanese', mode: 'showing' }];
            const list = fakeTextTrackList(tracks);
            Object.defineProperty(video, 'textTracks', { value: list, configurable: true });
            unmount();
            const { unmount: unmountAgain } = render(<VideoControls video={ref} subtitles={OPTIONS} selectedSubtitle="subtitle-Japanese" onSelectSubtitle={vi.fn()} />);
            unmountAgain();

            (tracks[0] as FakeTextTrack).mode = 'showing';
            list.dispatchEvent(new Event('change'));

            expect((tracks[0] as FakeTextTrack).mode).toBe('showing');
        });

        it('makes the subtitles bigger and smaller, remembers it and shows it on the video', async () => {
            const { video } = setupOpen();
            const user = userEvent.setup();
            expect(video.style.getPropertyValue('--subtitle-scale')).toBe('1');
            expect(within(screen.getByRole('group', { name: 'Subtitle size' })).getByText('100%')).toBeInTheDocument();

            await user.click(screen.getByRole('button', { name: 'Larger subtitles' }));
            await user.click(screen.getByRole('button', { name: 'Larger subtitles' }));
            expect(video.style.getPropertyValue('--subtitle-scale')).toBe('1.5');
            expect(screen.getByText('150%')).toBeInTheDocument();
            expect(window.localStorage.getItem('pullwave-subtitle-scale')).toBe('1.5');

            await user.click(screen.getByRole('button', { name: 'Smaller subtitles' }));
            expect(video.style.getPropertyValue('--subtitle-scale')).toBe('1.25');
            expect(screen.getByText('125%')).toBeInTheDocument();
            expect(window.localStorage.getItem('pullwave-subtitle-scale')).toBe('1.25');
        });

        it('starts at the size the viewer chose before', () => {
            window.localStorage.setItem('pullwave-subtitle-scale', '2');
            const { video } = setupOpen();
            expect(video.style.getPropertyValue('--subtitle-scale')).toBe('2');
            expect(screen.getByText('200%')).toBeInTheDocument();
        });

        it('stops at the smallest and the largest size', async () => {
            const user = userEvent.setup();
            window.localStorage.setItem('pullwave-subtitle-scale', '0.5');
            const { unmount } = setupOpen();
            expect(screen.getByRole('button', { name: 'Smaller subtitles' })).toBeDisabled();
            expect(screen.getByRole('button', { name: 'Larger subtitles' })).toBeEnabled();
            unmount();
            document.body.innerHTML = '';

            window.localStorage.setItem('pullwave-subtitle-scale', '3');
            setupOpen();
            expect(screen.getByRole('button', { name: 'Larger subtitles' })).toBeDisabled();
            expect(screen.getByRole('button', { name: 'Smaller subtitles' })).toBeEnabled();
            await user.click(screen.getByRole('button', { name: 'Larger subtitles' }));
            expect(screen.getByText('300%')).toBeInTheDocument();
        });

        it('has no size control when the video has no subtitles', () => {
            setup([]);
            expect(screen.queryByRole('group', { name: 'Subtitle size' })).not.toBeInTheDocument();
            expect(screen.queryByRole('button', { name: 'Larger subtitles' })).not.toBeInTheDocument();
        });

        it('hides every track when the subtitles are off', () => {
            const { video, ref, unmount } = setupOpen();
            const tracks: FakeTextTrack[] = [{ id: 'default', mode: 'showing' }, { id: 'subtitle-Japanese', mode: 'showing' }];
            Object.defineProperty(video, 'textTracks', { value: fakeTextTrackList(tracks), configurable: true });
            unmount();
            render(<VideoControls video={ref} subtitles={OPTIONS} selectedSubtitle={null} onSelectSubtitle={vi.fn()} />);
            expect(
                tracks.map((track) => {
                    return track.mode;
                })
            ).toEqual(['disabled', 'disabled']);
        });
    });

    it('enters and leaves fullscreen with the stage that holds the video and the controls', async () => {
        const { video } = setup();
        const stage = video.parentElement as HTMLElement;
        const requestFullscreen = vi.fn(() => {
            return Promise.resolve();
        });
        const exitFullscreen = vi.fn(() => {
            return Promise.resolve();
        });
        stage.requestFullscreen = requestFullscreen;
        document.exitFullscreen = exitFullscreen;
        const user = userEvent.setup();

        await user.click(screen.getByRole('button', { name: 'Fullscreen' }));
        expect(requestFullscreen).toHaveBeenCalledTimes(1);
        expect(exitFullscreen).not.toHaveBeenCalled();

        Object.defineProperty(document, 'fullscreenElement', { value: stage, configurable: true });
        await user.click(screen.getByRole('button', { name: 'Fullscreen' }));
        expect(exitFullscreen).toHaveBeenCalledTimes(1);
        expect(requestFullscreen).toHaveBeenCalledTimes(1);
        Object.defineProperty(document, 'fullscreenElement', { value: null, configurable: true });
    });

    describe('loading after a jump', () => {
        beforeEach(() => {
            vi.useFakeTimers();
        });

        afterEach(() => {
            vi.useRealTimers();
        });

        function emit(video: HTMLVideoElement, name: string): void {
            act(() => {
                video.dispatchEvent(new Event(name));
            });
        }

        function wait(ms: number): void {
            act(() => {
                vi.advanceTimersByTime(ms);
            });
        }

        it('shows a loading mark over the video when the data takes a moment, and takes it away when it arrives', () => {
            const { video } = setup();
            expect(screen.queryByRole('status', { name: 'Loading…' })).not.toBeInTheDocument();
            emit(video, 'seeking');
            emit(video, 'waiting');
            expect(screen.queryByRole('status', { name: 'Loading…' })).not.toBeInTheDocument();
            wait(150);
            expect(screen.getByRole('status', { name: 'Loading…' })).toBeInTheDocument();
            emit(video, 'playing');
            expect(screen.queryByRole('status', { name: 'Loading…' })).not.toBeInTheDocument();
        });

        it('shows nothing when the jump is answered at once', () => {
            const { video } = setup();
            emit(video, 'seeking');
            wait(100);
            emit(video, 'seeked');
            wait(500);
            expect(screen.queryByRole('status', { name: 'Loading…' })).not.toBeInTheDocument();
        });
    });

    describe('the timeline', () => {
        function timeline(): HTMLInputElement {
            return screen.getByRole('slider', { name: 'Seek' }) as HTMLInputElement;
        }

        it('is the bar of a download under the slider: a .progress with a .progress__bar as wide as what was watched, in a box with the slider', () => {
            setup([], 200);
            const box = timeline().parentElement as HTMLElement;
            expect(box).toHaveClass('player__timeline');
            expect(Array.from(box.children).map((child) => { return child.className; })).toEqual(['progress', 'player__range player__seek']);
            const bar = box.querySelector('.progress') as HTMLElement;
            expect(bar).toHaveAttribute('aria-hidden', 'true');
            expect(Array.from(bar.children).map((child) => { return child.className; })).toEqual(['player__buffered', 'progress__bar']);
            expect(fill().style.width).toBe('0%');
        });

        function measure(bar: HTMLInputElement): void {
            bar.getBoundingClientRect = () => {
                return { left: 100, width: 200, right: 300, top: 0, bottom: 6, height: 6, x: 100, y: 0, toJSON: () => { return {}; } };
            };
            Object.defineProperty(bar.parentElement as HTMLElement, 'offsetLeft', { value: 60, configurable: true });
        }

        it('shows the time under the mouse above the timeline, following the mouse, and hides it when the mouse leaves', () => {
            setup([], 200);
            const bar = timeline();
            measure(bar);
            expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();

            fireEvent.mouseMove(bar, { clientX: 150 });
            const tooltip = screen.getByRole('tooltip');
            expect(tooltip).toHaveTextContent('0:50');
            expect(tooltip).toHaveStyle({ left: '25%' });

            fireEvent.mouseMove(bar, { clientX: 300 });
            expect(screen.getByRole('tooltip')).toHaveTextContent('3:20');
            expect(screen.getByRole('tooltip')).toHaveStyle({ left: '100%' });

            fireEvent.mouseMove(bar, { clientX: 100 });
            expect(screen.getByRole('tooltip')).toHaveTextContent('0:00');
            expect(screen.getByRole('tooltip')).toHaveStyle({ left: '0%' });

            fireEvent.mouseLeave(bar);
            expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
        });

        it('keeps the tooltip in the box of the timeline, after the slider, so it stands right above the bar and not above the whole bar of the controls', () => {
            setup([], 200);
            const bar = timeline();
            measure(bar);
            fireEvent.mouseMove(bar, { clientX: 150 });

            const box = bar.parentElement as HTMLElement;
            const tooltip = screen.getByRole('tooltip');
            expect(tooltip.parentElement).toBe(box);
            expect(tooltip).toHaveClass('player__hover');
            expect(Array.from(box.children).map((child) => { return child.className; })).toEqual(['progress', 'player__range player__seek', 'player__hover']);
            expect(box.parentElement).toHaveClass('player__controls');
            expect(tooltip.parentElement).not.toBe(box.parentElement);
        });

        it('places the tooltip by the part of the bar the mouse is on, so a magnified interface (the bar measured wider than it is laid out) does not move it', () => {
            setup([], 200);
            const bar = timeline();
            bar.getBoundingClientRect = () => {
                return { left: 190, width: 2824, right: 3014, top: 0, bottom: 10, height: 10, x: 190, y: 0, toJSON: () => { return {}; } };
            };
            fireEvent.mouseMove(bar, { clientX: 190 + 2824 * 0.5 });
            expect(screen.getByRole('tooltip')).toHaveTextContent('1:40');
            expect(screen.getByRole('tooltip')).toHaveStyle({ left: '50%' });
            fireEvent.mouseMove(bar, { clientX: 190 + 2824 * 0.9 });
            expect(screen.getByRole('tooltip')).toHaveTextContent('3:00');
            expect(screen.getByRole('tooltip')).toHaveStyle({ left: '90%' });
        });

        it('clamps the mouse to the bar: past its ends the tooltip stays at the end', () => {
            setup([], 200);
            const bar = timeline();
            measure(bar);
            fireEvent.mouseMove(bar, { clientX: 20 });
            expect(screen.getByRole('tooltip')).toHaveTextContent('0:00');
            expect(screen.getByRole('tooltip')).toHaveStyle({ left: '0%' });
            fireEvent.mouseMove(bar, { clientX: 900 });
            expect(screen.getByRole('tooltip')).toHaveTextContent('3:20');
            expect(screen.getByRole('tooltip')).toHaveStyle({ left: '100%' });
        });

        it('shows nothing under the mouse while the length of the video is not known', () => {
            setup([], 0);
            const bar = timeline();
            measure(bar);
            fireEvent.mouseMove(bar, { clientX: 150 });
            expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
        });

        it('widens the bar of the part already watched as the video plays', () => {
            const { video } = setup([], 200);
            Object.defineProperty(video, 'currentTime', { value: 20, configurable: true });
            Object.defineProperty(video, 'buffered', {
                value: { length: 1, start: () => { return 0; }, end: () => { return 100; } },
                configurable: true
            });
            act(() => {
                video.dispatchEvent(new Event('progress'));
                video.dispatchEvent(new Event('timeupdate'));
            });
            expect(fill().style.width).toBe('10%');
        });
    });

    describe('in fullscreen', () => {
        function controls(): HTMLElement {
            return document.querySelector('.player__controls') as HTMLElement;
        }

        afterEach(() => {
            Object.defineProperty(document, 'fullscreenElement', { value: null, configurable: true });
            vi.useRealTimers();
        });

        it('shows the controls and hides them after 3 seconds without mouse movement, showing them again on movement', () => {
            vi.useFakeTimers();
            const { video } = setup();
            const stage = video.parentElement as HTMLElement;
            expect(controls()).toHaveAttribute('data-hidden', 'false');

            Object.defineProperty(document, 'fullscreenElement', { value: stage, configurable: true });
            act(() => {
                document.dispatchEvent(new Event('fullscreenchange'));
            });
            expect(controls()).toHaveAttribute('data-hidden', 'false');
            act(() => {
                vi.advanceTimersByTime(3000);
            });
            expect(controls()).toHaveAttribute('data-hidden', 'true');

            act(() => {
                stage.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
            });
            expect(controls()).toHaveAttribute('data-hidden', 'false');
        });

        it('keeps the controls while the settings are open and hides them 3 seconds after they close', () => {
            vi.useFakeTimers();
            const { video } = setup();
            const stage = video.parentElement as HTMLElement;
            Object.defineProperty(document, 'fullscreenElement', { value: stage, configurable: true });
            act(() => {
                document.dispatchEvent(new Event('fullscreenchange'));
            });
            openedPlayerSettings();
            act(() => {
                vi.advanceTimersByTime(10000);
            });
            expect(controls()).toHaveAttribute('data-hidden', 'false');
            expect(screen.getByRole('dialog', { name: 'Settings' })).toBeInTheDocument();

            fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
            expect(controls()).toHaveAttribute('data-hidden', 'true');
        });

        it('keeps the controls visible while the storage full dialog is open in fullscreen', () => {
            vi.useFakeTimers();
            const { video } = setup();
            const stage = video.parentElement;
            if (!(stage instanceof HTMLElement)) {
                throw new Error('Expected video parent element');
            }
            Object.defineProperty(document, 'fullscreenElement', { value: stage, configurable: true });
            act(() => {
                document.dispatchEvent(new Event('fullscreenchange'));
            });
            act(() => {
                vi.advanceTimersByTime(3000);
            });
            expect(controls()).toHaveAttribute('data-hidden', 'true');

            try {
                act(() => {
                    useStorageStore.setState({
                        storageFull: {
                            section: 'anime',
                            volumeId: null,
                            volumeLabel: 'Library',
                            freeBytes: 100,
                            requiredBytes: 1000
                        }
                    });
                });
                expect(controls()).toHaveAttribute('data-hidden', 'false');
            } finally {
                act(() => {
                    useStorageStore.setState({ storageFull: null });
                });
            }
            expect(controls()).toHaveAttribute('data-hidden', 'true');
        });

        it('keeps the controls visible outside of fullscreen', () => {
            vi.useFakeTimers();
            setup();
            act(() => {
                vi.advanceTimersByTime(10000);
            });
            expect(controls()).toHaveAttribute('data-hidden', 'false');
        });
    });

    describe('clicking the video', () => {
        beforeEach(() => {
            vi.useFakeTimers();
        });

        afterEach(() => {
            vi.useRealTimers();
        });

        it('plays or pauses after a single click', () => {
            const { video, play, pause } = setup();
            fireEvent.click(video);
            expect(play).not.toHaveBeenCalled();
            act(() => {
                vi.advanceTimersByTime(250);
            });
            expect(play).toHaveBeenCalledTimes(1);

            fireEvent.click(video);
            act(() => {
                vi.advanceTimersByTime(250);
            });
            expect(pause).toHaveBeenCalledTimes(1);
        });

        it('enters fullscreen on a double click without pausing or playing', () => {
            const { video, play, pause } = setup();
            const requestFullscreen = vi.fn(() => {
                return Promise.resolve();
            });
            (video.parentElement as HTMLElement).requestFullscreen = requestFullscreen;

            fireEvent.click(video);
            fireEvent.click(video);
            fireEvent.doubleClick(video);
            act(() => {
                vi.advanceTimersByTime(1000);
            });
            expect(requestFullscreen).toHaveBeenCalledTimes(1);
            expect(play).not.toHaveBeenCalled();
            expect(pause).not.toHaveBeenCalled();
        });

        it('leaves fullscreen on a double click while in fullscreen', () => {
            const { video } = setup();
            const exitFullscreen = vi.fn(() => {
                return Promise.resolve();
            });
            document.exitFullscreen = exitFullscreen;
            Object.defineProperty(document, 'fullscreenElement', { value: video.parentElement, configurable: true });
            fireEvent.doubleClick(video);
            expect(exitFullscreen).toHaveBeenCalledTimes(1);
            Object.defineProperty(document, 'fullscreenElement', { value: null, configurable: true });
        });

        it('drops a pending click when the controls are removed', () => {
            const { video, play, unmount } = setup();
            fireEvent.click(video);
            unmount();
            act(() => {
                vi.advanceTimersByTime(1000);
            });
            expect(play).not.toHaveBeenCalled();
        });
    });

    it('does nothing when the video is gone', async () => {
        const { ref } = setup();
        (ref as { current: HTMLVideoElement | null }).current = null;
        const user = userEvent.setup();
        await user.click(screen.getByRole('button', { name: 'Play' }));
        await user.click(screen.getByRole('button', { name: 'Mute' }));
        await user.click(screen.getByRole('button', { name: 'Fullscreen' }));
        fireEvent.change(screen.getByRole('slider', { name: 'Seek' }), { target: { value: '10' } });
        fireEvent.change(screen.getByRole('slider', { name: 'Volume' }), { target: { value: '0.2' } });
        expect(screen.getByRole('button', { name: 'Play' })).toBeInTheDocument();
    });

    it('stops listening to the video when it is removed', () => {
        const { video, unmount } = setup();
        const add = vi.spyOn(video, 'addEventListener');
        const remove = vi.spyOn(video, 'removeEventListener');
        unmount();
        expect(remove.mock.calls.map((call) => {
            return call[0];
        })).toEqual([
            'load', 'cuechange',
            'seeking', 'waiting', 'playing', 'seeked', 'canplay', 'emptied', 'error',
            'progress', 'timeupdate', 'seeked', 'loadedmetadata', 'durationchange', 'emptied',
            'play', 'pause', 'timeupdate', 'durationchange', 'loadedmetadata', 'volumechange', 'seeked', 'ended', 'play', 'pause', 'click', 'dblclick'
        ]);
        expect(add).not.toHaveBeenCalled();
    });
});

describe('VideoControls on a part of the media', () => {
    it('goes to the start of the part as soon as the media can be played', () => {
        const { video } = setupRange();
        expect(video.currentTime).toBe(0);
        video.dispatchEvent(new Event('loadedmetadata'));
        expect(video.currentTime).toBe(20);
    });

    it('goes to the start of the part at once when the media was already loaded', () => {
        const { video } = setupRange({ start: 20, end: 50 }, 1);
        expect(video.currentTime).toBe(20);
    });

    it('shows the timeline of the part: from 0 to its length', () => {
        const { video } = setupRange();
        video.currentTime = 35;
        act(() => {
            fireEvent.timeUpdate(video);
        });
        const seek = screen.getByRole('slider', { name: 'Seek' });
        expect(seek).toHaveAttribute('max', '30');
        expect(seek).toHaveValue('15');
        expect(screen.getByText('0:15')).toBeInTheDocument();
        expect(screen.getByText('0:30')).toBeInTheDocument();
        expect(fill().style.width).toBe('50%');
    });

    it('shows the start of the part for a time before it and its end for a time after it', () => {
        const { video } = setupRange();
        video.currentTime = 5;
        act(() => {
            fireEvent.timeUpdate(video);
        });
        expect(screen.getByRole('slider', { name: 'Seek' })).toHaveValue('0');
        expect(fill().style.width).toBe('0%');
        video.currentTime = 90;
        act(() => {
            fireEvent.timeUpdate(video);
        });
        expect(screen.getByRole('slider', { name: 'Seek' })).toHaveValue('30');
        expect(fill().style.width).toBe('100%');
    });

    it('seeks inside the part when the slider moves', () => {
        const { video } = setupRange();
        fireEvent.change(screen.getByRole('slider', { name: 'Seek' }), { target: { value: '12' } });
        expect(video.currentTime).toBe(32);
    });

    it('stops at the end of the part, on its last moment', () => {
        const { video, pause, play } = setupRange();
        void video.play();
        expect(play).toHaveBeenCalledTimes(1);
        video.currentTime = 49.97;
        video.dispatchEvent(new Event('timeupdate'));
        expect(pause).toHaveBeenCalledTimes(1);
        expect(video.currentTime).toBe(50);
    });

    it('keeps playing before the end of the part', () => {
        const { video, pause } = setupRange();
        void video.play();
        video.currentTime = 40;
        video.dispatchEvent(new Event('timeupdate'));
        expect(pause).not.toHaveBeenCalled();
        expect(video.currentTime).toBe(40);
    });

    it('does not pause a media that is already paused at the end', () => {
        const { video, pause } = setupRange();
        video.currentTime = 50;
        video.dispatchEvent(new Event('timeupdate'));
        expect(pause).not.toHaveBeenCalled();
    });

    it.each([
        ['at the end of the part', 50, 20],
        ['before the part', 3, 20],
        ['inside the part', 33, 33]
    ])('plays from the start of the part when played %s', (_where, from, to) => {
        const { video } = setupRange();
        video.currentTime = from;
        void video.play();
        expect(video.currentTime).toBe(to);
    });

    it.each([
        ['ArrowRight', 47, 50],
        ['ArrowLeft', 22, 20],
        ['ArrowRight', 30, 35]
    ])('moves with %s from %s to %s without leaving the part', (key, from, to) => {
        const { video } = setupRange();
        video.currentTime = from;
        fireEvent.keyDown(document.body, { key });
        expect(video.currentTime).toBe(to);
    });

    it('stops keeping the media inside the part once it is gone', () => {
        const { video, unmount } = setupRange();
        unmount();
        video.dispatchEvent(new Event('loadedmetadata'));
        expect(video.currentTime).toBe(0);
    });

    it('follows a new part', () => {
        const { video, ref, rerender } = setupRange();
        rerender(<VideoControls video={ref} subtitles={[]} selectedSubtitle={null} onSelectSubtitle={vi.fn()} range={{ start: 60, end: 70 }} />);
        video.dispatchEvent(new Event('loadedmetadata'));
        expect(video.currentTime).toBe(60);
        expect(screen.getByRole('slider', { name: 'Seek' })).toHaveAttribute('max', '10');
    });
});

describe('VideoControls following the time from the events of the video', () => {
    beforeEach(() => {
        vi.spyOn(window, 'requestAnimationFrame');
    });

    afterEach(() => {
        cleanup();
        vi.restoreAllMocks();
    });

    function play(video: HTMLVideoElement): void {
        Object.defineProperty(video, 'paused', { value: false, configurable: true });
        act(() => {
            fireEvent.play(video);
        });
    }

    it('asks for no frame, paused or playing', () => {
        const { video } = setup();
        expect(window.requestAnimationFrame).not.toHaveBeenCalled();
        play(video);
        expect(window.requestAnimationFrame).not.toHaveBeenCalled();
    });

    it('moves the bar and the time with the video at each timeupdate while it plays', () => {
        const { video } = setup();
        play(video);
        video.currentTime = 30.4;
        act(() => {
            fireEvent.timeUpdate(video);
        });
        expect(fill().style.width).toBe(`${(30.4 / 120) * 100}%`);
        expect(screen.getByRole('slider', { name: 'Seek' })).toHaveValue('30.4');
        expect(screen.getByText('0:30')).toBeInTheDocument();
        video.currentTime = 45;
        act(() => {
            fireEvent.timeUpdate(video);
        });
        expect(screen.getByRole('slider', { name: 'Seek' })).toHaveValue('45');
        expect(screen.getByText('0:45')).toBeInTheDocument();
        expect(window.requestAnimationFrame).not.toHaveBeenCalled();
    });

    it('moves the bar of a part from 0 to its length', () => {
        const { video } = setupRange({ start: 20, end: 30 });
        play(video);
        video.currentTime = 22.5;
        act(() => {
            fireEvent.timeUpdate(video);
        });
        expect(fill().style.width).toBe('25%');
        expect(screen.getByRole('slider', { name: 'Seek' })).toHaveValue('2.5');
    });
});

describe('VideoControls: the icons and the switch of the next episode', () => {
    function renderControls(autoNext?: { enabled: boolean; onToggle: () => void }, subtitles: SubtitleOption[] = []) {
        const ref = createRef<HTMLVideoElement>();
        const video = document.createElement('video');
        document.body.appendChild(video);
        (ref as { current: HTMLVideoElement | null }).current = video;
        render(<VideoControls video={ref} subtitles={subtitles} selectedSubtitle={null} onSelectSubtitle={vi.fn()} autoNext={autoNext} />);
    }

    it('draws the fullscreen button with its icon, hidden from the screen readers', () => {
        renderControls();
        const icon = screen.getByRole('button', { name: 'Fullscreen' }).querySelector('.player__icon');
        expect(icon).toHaveClass('player__icon--fullscreen');
        expect(icon).toHaveAttribute('aria-hidden', 'true');
        expect(icon).toHaveTextContent('⛶');
    });

    it('has no gear with no subtitles and no switch of the next episode', () => {
        renderControls();
        expect(screen.queryByRole('button', { name: 'Settings' })).not.toBeInTheDocument();
    });

    it('has the gear for the switch of the next episode, and hands it to the settings', async () => {
        const user = userEvent.setup();
        const onToggle = vi.fn();
        renderControls({ enabled: false, onToggle });
        await user.click(screen.getByRole('button', { name: 'Settings' }));
        const toggle = screen.getByRole('switch', { name: 'Next episode automatically' });
        expect(toggle).toHaveProperty('checked', false);
        await user.click(toggle);
        expect(onToggle).toHaveBeenCalledTimes(1);
    });
});

describe('VideoControls: the window of the subtitles', () => {
    function renderWithManager(overrides: Partial<SubtitleManagerSetting> = {}, subtitles: SubtitleOption[] = OPTIONS) {
        const ref = createRef<HTMLVideoElement>();
        const stage = document.createElement('div');
        const video = document.createElement('video');
        stage.appendChild(video);
        document.body.appendChild(stage);
        (ref as { current: HTMLVideoElement | null }).current = video;
        const manager: SubtitleManagerSetting = { loaded: true, hasSubtitles: true, checking: false, failure: null, onLoad: vi.fn(), onTranslate: vi.fn(), onGenerate: vi.fn(), onCheck: vi.fn(), ...overrides };
        const onSelectSubtitle = vi.fn();
        const view = render(<VideoControls video={ref} subtitles={subtitles} selectedSubtitle="default" onSelectSubtitle={onSelectSubtitle} subtitleManager={manager} />);
        return { manager, onSelectSubtitle, video, view };
    }

    it('has the gear even for an episode with no subtitles, since the way to get one is in the window', () => {
        renderWithManager({ hasSubtitles: false }, []);
        expect(screen.getByRole('button', { name: 'Settings' })).toBeInTheDocument();
    });

    it('has no window and no way into it when the player is not given one (the stream of the search)', async () => {
        const user = userEvent.setup();
        setup();
        await user.click(screen.getByRole('button', { name: 'Settings' }));
        expect(screen.queryByRole('button', { name: 'MANAGE SUBTITLES' })).not.toBeInTheDocument();
        expect(screen.queryByRole('dialog', { name: 'Manage subtitles' })).not.toBeInTheDocument();
    });

    it('opens it from the gear, closing the panel of the settings, and not before', async () => {
        const user = userEvent.setup();
        renderWithManager();
        expect(screen.queryByRole('dialog', { name: 'Manage subtitles' })).not.toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'Settings' }));
        await user.click(screen.getByRole('button', { name: 'MANAGE SUBTITLES' }));
        expect(screen.getByRole('dialog', { name: 'Manage subtitles' })).toBeInTheDocument();
        expect(screen.queryByRole('dialog', { name: 'Settings' })).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Settings' })).toHaveAttribute('aria-expanded', 'false');
    });

    it('hands it what the screen can do about the subtitles, and only that: the menu and the size stay in the settings', async () => {
        const user = userEvent.setup();
        const { manager } = renderWithManager();
        await user.click(screen.getByRole('button', { name: 'Settings' }));
        await user.click(screen.getByRole('button', { name: 'MANAGE SUBTITLES' }));
        const window = screen.getByRole('dialog', { name: 'Manage subtitles' });
        expect(within(window).queryByRole('combobox')).not.toBeInTheDocument();
        expect(within(window).queryByRole('group', { name: 'Subtitle size' })).not.toBeInTheDocument();
        await user.click(within(window).getByRole('button', { name: 'LOAD SUBTITLE' }));
        await user.click(within(window).getByRole('button', { name: 'TRANSLATE SUBTITLE' }));
        await user.click(within(window).getByRole('button', { name: 'CREATE SUBTITLE' }));
        await user.click(within(window).getByRole('button', { name: 'CHECK SUBTITLES' }));
        expect([manager.onLoad, manager.onTranslate, manager.onGenerate, manager.onCheck].map((callback) => {
            return vi.mocked(callback).mock.calls.length;
        })).toEqual([1, 1, 1, 1]);
    });

    it('keeps the menu of the subtitles and the size in the settings, next to the way into the window', async () => {
        const user = userEvent.setup();
        const { onSelectSubtitle, video } = renderWithManager();
        await user.click(screen.getByRole('button', { name: 'Settings' }));
        const panel = screen.getByRole('dialog', { name: 'Settings' });
        expect(within(panel).getByRole('combobox', { name: 'Subtitles' })).toHaveValue('default');
        await user.selectOptions(within(panel).getByRole('combobox', { name: 'Subtitles' }), 'subtitle-Japanese');
        expect(onSelectSubtitle).toHaveBeenCalledWith('subtitle-Japanese');
        expect(video.style.getPropertyValue('--subtitle-scale')).toBe('1');
        await user.click(within(panel).getByRole('button', { name: 'Larger subtitles' }));
        expect(video.style.getPropertyValue('--subtitle-scale')).toBe('1.25');
        expect(within(panel).getByRole('button', { name: 'MANAGE SUBTITLES' })).toBeInTheDocument();
    });

    it('puts the window next to the bar, not inside it, so the bar hiding does not hide it', async () => {
        const user = userEvent.setup();
        renderWithManager();
        await user.click(screen.getByRole('button', { name: 'Settings' }));
        await user.click(screen.getByRole('button', { name: 'MANAGE SUBTITLES' }));
        const backdrop = screen.getByRole('dialog', { name: 'Manage subtitles' }).parentElement as HTMLElement;
        expect(backdrop).toHaveClass('modal-backdrop');
        expect(backdrop.closest('.player__controls')).toBeNull();
        expect(screen.getByRole('button', { name: 'Settings' }).closest('.player__controls')).not.toBeNull();
    });

    it('closes with its button and with Esc, and the gear stays', async () => {
        const user = userEvent.setup();
        renderWithManager();
        await user.click(screen.getByRole('button', { name: 'Settings' }));
        await user.click(screen.getByRole('button', { name: 'MANAGE SUBTITLES' }));
        await user.click(screen.getByRole('button', { name: 'CLOSE' }));
        expect(screen.queryByRole('dialog', { name: 'Manage subtitles' })).not.toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'Settings' }));
        await user.click(screen.getByRole('button', { name: 'MANAGE SUBTITLES' }));
        fireEvent.keyDown(screen.getByRole('dialog', { name: 'Manage subtitles' }), { key: 'Escape' });
        expect(screen.queryByRole('dialog', { name: 'Manage subtitles' })).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Settings' })).toBeInTheDocument();
    });

    it('shows what the screen says went wrong in the window', async () => {
        const user = userEvent.setup();
        renderWithManager({ failure: 'The subtitle file could not be read.' });
        await user.click(screen.getByRole('button', { name: 'Settings' }));
        await user.click(screen.getByRole('button', { name: 'MANAGE SUBTITLES' }));
        expect(within(screen.getByRole('dialog', { name: 'Manage subtitles' })).getByRole('alert')).toHaveTextContent('The subtitle file could not be read.');
    });
});

describe('VideoControls: the playful extras', () => {
    function lastPlayed(video: HTMLVideoElement, event: 'play' | 'pause'): void {
        act(() => {
            video.dispatchEvent(new Event(event));
        });
    }

    it('pops a big mark in the middle of the video when it plays or pauses, and takes it away when it is over', () => {
        const { video } = setup();
        expect(screen.queryByTestId('player-center')).toBeNull();
        lastPlayed(video, 'play');
        const played = screen.getByTestId('player-center');
        expect(played).toHaveClass('player__center', 'player__center--play');
        expect(played).toHaveAttribute('aria-hidden', 'true');
        expect(played).toHaveTextContent('▶');
        lastPlayed(video, 'pause');
        const paused = screen.getByTestId('player-center');
        expect(paused).toHaveClass('player__center', 'player__center--pause');
        expect(paused).toHaveTextContent('❚❚');
        expect(paused).not.toBe(played);
        ['animationend', 'webkitAnimationEnd'].forEach((name) => {
            fireEvent(paused, new Event(name, { bubbles: true }));
        });
        expect(screen.queryByTestId('player-center')).toBeNull();
    });

    it('says the volume in a bubble beside the slider while it changes, with the keys and with the slider', () => {
        const { video } = setup();
        expect(screen.queryByTestId('player-volume-bubble')).toBeNull();
        fireEvent.change(screen.getByRole('slider', { name: 'Volume' }), { target: { value: '0.55' } });
        const bubble = screen.getByTestId('player-volume-bubble');
        expect(bubble).toHaveClass('player__volume-bubble');
        expect(bubble).toHaveAttribute('aria-hidden', 'true');
        expect(bubble).toHaveTextContent('55%');
        expect(bubble.parentElement).toHaveClass('player__volume-wrap');
        fireEvent.keyDown(document.body, { key: 'ArrowDown' });
        expect(screen.getByTestId('player-volume-bubble')).toHaveTextContent('50%');
        expect(video.volume).toBe(0.5);
        ['animationend', 'webkitAnimationEnd'].forEach((name) => {
            fireEvent(screen.getByTestId('player-volume-bubble'), new Event(name, { bubbles: true }));
        });
        expect(screen.queryByTestId('player-volume-bubble')).toBeNull();
    });

    it('puts no mark over the video for the pause that comes when the episode ends, where the panel of the next one shows', () => {
        const { video } = setup();
        Object.defineProperty(video, 'ended', { configurable: true, value: true });
        lastPlayed(video, 'pause');
        expect(screen.queryByTestId('player-center')).toBeNull();
        Object.defineProperty(video, 'ended', { configurable: true, value: false });
        lastPlayed(video, 'pause');
        expect(screen.getByTestId('player-center')).toHaveClass('player__center--pause');
    });

    it('still puts the mark for a play after the episode ended', () => {
        const { video } = setup();
        Object.defineProperty(video, 'ended', { configurable: true, value: true });
        lastPlayed(video, 'play');
        expect(screen.getByTestId('player-center')).toHaveClass('player__center--play');
    });

    it('shows no bubble for a key that is not about the volume', () => {
        setup();
        fireEvent.keyDown(document.body, { key: 'ArrowRight' });
        expect(screen.queryByTestId('player-volume-bubble')).toBeNull();
    });

    it.each([
        [0.8, false, 'volume', '🔊'],
        [0.3, false, 'volume-low', '🔉'],
        [0.8, true, 'mute', '🔇'],
        [0, false, 'mute', '🔇']
    ] as const)('draws the volume %s (muted: %s) with the %s icon', (volume, muted, name, glyph) => {
        const { video } = setup();
        video.volume = volume;
        video.muted = muted;
        act(() => {
            video.dispatchEvent(new Event('volumechange'));
        });
        const button = screen.getByRole('button', { name: muted || volume === 0 ? 'Unmute' : 'Mute' });
        const icon = button.querySelector('.player__icon') as HTMLElement;
        expect(icon).toHaveClass(`player__icon--${name}`);
        expect(icon).toHaveTextContent(glyph);
    });

    it('shows how much is loaded as a lighter stretch under the part watched', () => {
        const { video } = setup([], 200);
        const stretch = document.querySelector('.player__buffered') as HTMLElement;
        expect(stretch).toHaveStyle({ width: '0%' });
        Object.defineProperty(video, 'buffered', { configurable: true, value: { length: 1, start: () => { return 0; }, end: () => { return 50; } } });
        act(() => {
            video.dispatchEvent(new Event('progress'));
        });
        expect(document.querySelector('.player__buffered')).toHaveStyle({ width: '25%' });
    });

    it('shows no loaded stretch when the timeline is of a part of the media', () => {
        setupRange();
        expect(document.querySelector('.player__buffered')).toBeNull();
    });
});

describe('VideoControls: the picture of the preview above the timeline', () => {
    const FILE: SeekPreviewSource = { kind: 'file', url: 'pullwave-media://episode/1?v=1000' };
    let getContext: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => {
            return { drawImage: vi.fn() } as unknown as CanvasRenderingContext2D;
        });
    });

    afterEach(() => {
        getContext.mockRestore();
    });

    function renderWith(preview: SeekPreviewSource | undefined, duration = 200, range?: PlaybackRange): HTMLInputElement {
        const video = document.createElement('video');
        Object.defineProperty(video, 'duration', { value: duration, configurable: true });
        document.body.appendChild(video);
        const ref = createRef<HTMLVideoElement>();
        (ref as { current: HTMLVideoElement | null }).current = video;
        render(<VideoControls video={ref} subtitles={[]} selectedSubtitle={null} onSelectSubtitle={vi.fn()} range={range} preview={preview} />);
        const bar = screen.getByRole('slider', { name: 'Seek' }) as HTMLInputElement;
        bar.getBoundingClientRect = () => {
            return { left: 100, width: 200, right: 300, top: 0, bottom: 6, height: 6, x: 100, y: 0, toJSON: () => { return {}; } };
        };
        return bar;
    }

    function frame(): HTMLCanvasElement {
        const canvas = document.createElement('canvas');
        canvas.width = 160;
        canvas.height = 90;
        return canvas;
    }

    it('asks for no second while the mouse is not on the timeline', () => {
        renderWith(FILE);
        expect(seekPreview.calls.at(-1)).toEqual([FILE, null]);
    });

    it('asks for the whole second of the media under the mouse, as the mouse moves', () => {
        const bar = renderWith(FILE);
        fireEvent.mouseMove(bar, { clientX: 150 });
        expect(seekPreview.calls.at(-1)).toEqual([FILE, 50]);
        fireEvent.mouseMove(bar, { clientX: 150.9 });
        expect(seekPreview.calls.at(-1)).toEqual([FILE, 50]);
        fireEvent.mouseMove(bar, { clientX: 201 });
        expect(seekPreview.calls.at(-1)).toEqual([FILE, 101]);
        fireEvent.mouseMove(bar, { clientX: 300 });
        expect(seekPreview.calls.at(-1)).toEqual([FILE, 199]);
        fireEvent.mouseLeave(bar);
        expect(seekPreview.calls.at(-1)).toEqual([FILE, null]);
    });

    it('asks for the second of the media, not of the part, when only a part is played', () => {
        const bar = renderWith(FILE, 120, { start: 20, end: 50 });
        fireEvent.mouseMove(bar, { clientX: 150 });
        expect(screen.getByRole('tooltip')).toHaveTextContent('0:07');
        expect(seekPreview.calls.at(-1)).toEqual([FILE, 27]);
    });

    it('shows the picture in the tooltip, above the time under the mouse', () => {
        const shown = frame();
        seekPreview.frame = shown;
        const bar = renderWith(FILE);
        expect(screen.queryByTestId('player-thumb')).not.toBeInTheDocument();

        fireEvent.mouseMove(bar, { clientX: 150 });
        const tooltip = screen.getByRole('tooltip');
        const thumb = within(tooltip).getByTestId('player-thumb') as HTMLCanvasElement;
        expect(thumb).toHaveClass('player__thumb');
        expect(thumb.width).toBe(160);
        expect(thumb.height).toBe(90);
        expect(tooltip.firstChild).toBe(thumb);
        expect(tooltip).toHaveTextContent('0:50');

        fireEvent.mouseLeave(bar);
        expect(screen.queryByTestId('player-thumb')).not.toBeInTheDocument();
    });

    it('shows the time alone while there is no picture yet', () => {
        const bar = renderWith(FILE);
        fireEvent.mouseMove(bar, { clientX: 150 });
        expect(screen.getByRole('tooltip')).toHaveTextContent('0:50');
        expect(screen.queryByTestId('player-thumb')).not.toBeInTheDocument();
    });

    it('asks for nothing and shows the time alone when the player has no source for it', () => {
        seekPreview.frame = frame();
        const bar = renderWith(undefined);
        fireEvent.mouseMove(bar, { clientX: 150 });
        expect(seekPreview.calls.at(-1)).toEqual([undefined, null]);
        expect(seekPreview.calls.every(([source, second]) => {
            return source === undefined && second === null;
        })).toBe(true);
        expect(screen.getByRole('tooltip')).toHaveTextContent('0:50');
    });

    it('asks for nothing while the length of the media is not known', () => {
        const bar = renderWith(FILE, 0);
        fireEvent.mouseMove(bar, { clientX: 150 });
        expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
        expect(seekPreview.calls.at(-1)).toEqual([FILE, null]);
    });
});

describe('VideoControls subtitle timing', () => {
    function setupWithCues(subtitles: SubtitleOption[] = OPTIONS, selected: string | null = 'default') {
        const video = document.createElement('video');
        Object.defineProperty(video, 'duration', { value: 120, configurable: true });
        const englishCues = [fakeCue(1, 3), fakeCue(5, 7)];
        const japaneseCues = [fakeCue(2, 4)];
        const tracks: FakeTextTrack[] = [
            { id: 'default', mode: 'showing', cues: englishCues },
            { id: 'subtitle-Japanese', mode: 'disabled', cues: japaneseCues }
        ];
        Object.defineProperty(video, 'textTracks', { value: fakeTextTrackList(tracks), configurable: true });
        const stage = document.createElement('div');
        stage.appendChild(video);
        document.body.appendChild(stage);
        const ref = createRef<HTMLVideoElement>();
        (ref as { current: HTMLVideoElement | null }).current = video;
        const onSelectSubtitle = vi.fn();
        const view = render(<VideoControls video={ref} subtitles={subtitles} selectedSubtitle={selected} onSelectSubtitle={onSelectSubtitle} />);
        return { video, ref, englishCues, japaneseCues, onSelectSubtitle, ...view };
    }

    it('shifts active subtitle cues via Settings buttons and resets back to original timings', async () => {
        const user = userEvent.setup();
        const { englishCues, japaneseCues } = setupWithCues();
        openedPlayerSettings();

        const timing = screen.getByRole('group', { name: 'Subtitle timing' });
        expect(within(timing).getByText('0.0s')).toBeInTheDocument();
        expect(within(timing).getByRole('button', { name: 'Reset subtitle timing' })).toBeDisabled();

        await user.click(within(timing).getByRole('button', { name: 'Show subtitles later' }));
        await user.click(within(timing).getByRole('button', { name: 'Show subtitles later' }));
        expect(within(timing).getByText('+0.2s')).toBeInTheDocument();
        expect(englishCues).toEqual([
            { startTime: 1.2, endTime: 3.2 },
            { startTime: 5.2, endTime: 7.2 }
        ]);
        expect(japaneseCues).toEqual([{ startTime: 2, endTime: 4 }]);

        await user.click(within(timing).getByRole('button', { name: 'Show subtitles earlier' }));
        expect(within(timing).getByText('+0.1s')).toBeInTheDocument();
        expect(englishCues).toEqual([
            { startTime: 1.1, endTime: 3.1 },
            { startTime: 5.1, endTime: 7.1 }
        ]);

        await user.click(within(timing).getByRole('button', { name: 'Reset subtitle timing' }));
        expect(within(timing).getByText('0.0s')).toBeInTheDocument();
        expect(englishCues).toEqual([
            { startTime: 1, endTime: 3 },
            { startTime: 5, endTime: 7 }
        ]);
    });

    it('shifts active subtitle cues with G and H shortcuts, shows the OSD pill, remounts on each step, and clears it on animation end', () => {
        const { englishCues } = setupWithCues();
        expect(screen.queryByTestId('player-subtitle-offset')).not.toBeInTheDocument();

        expect(fireEvent.keyDown(window, { key: 'h' })).toBe(false);
        const firstBadge = screen.getByTestId('player-subtitle-offset');
        expect(firstBadge).toHaveClass('player__subtitle-offset');
        expect(firstBadge).toHaveAttribute('aria-hidden', 'true');
        expect(firstBadge).toHaveTextContent('Subtitles +0.1s');
        expect(englishCues).toEqual([
            { startTime: 1.1, endTime: 3.1 },
            { startTime: 5.1, endTime: 7.1 }
        ]);

        expect(fireEvent.keyDown(window, { key: 'g' })).toBe(false);
        expect(fireEvent.keyDown(window, { key: 'g' })).toBe(false);
        const nextBadge = screen.getByTestId('player-subtitle-offset');
        expect(nextBadge).not.toBe(firstBadge);
        expect(nextBadge).toHaveTextContent('Subtitles -0.1s');
        expect(englishCues).toEqual([
            { startTime: 0.9, endTime: 2.9 },
            { startTime: 4.9, endTime: 6.9 }
        ]);

        ['animationend', 'webkitAnimationEnd'].forEach((name) => {
            fireEvent(nextBadge, new Event(name, { bubbles: true }));
        });
        expect(screen.queryByTestId('player-subtitle-offset')).not.toBeInTheDocument();
    });

    it('ignores G and H when no subtitle is selected, when no subtitles exist, or inside a form input', () => {
        const first = setupWithCues(OPTIONS, null);
        expect(fireEvent.keyDown(window, { key: 'h' })).toBe(true);
        expect(fireEvent.keyDown(window, { key: 'g' })).toBe(true);
        expect(screen.queryByTestId('player-subtitle-offset')).not.toBeInTheDocument();
        expect(first.englishCues).toEqual([
            { startTime: 1, endTime: 3 },
            { startTime: 5, endTime: 7 }
        ]);
        first.unmount();

        const second = setupWithCues([], 'default');
        expect(fireEvent.keyDown(window, { key: 'h' })).toBe(true);
        expect(screen.queryByTestId('player-subtitle-offset')).not.toBeInTheDocument();
        second.unmount();

        const third = setupWithCues();
        const input = document.createElement('input');
        document.body.appendChild(input);
        expect(fireEvent.keyDown(input, { key: 'h' })).toBe(true);
        expect(screen.queryByTestId('player-subtitle-offset')).not.toBeInTheDocument();
        expect(third.englishCues).toEqual([
            { startTime: 1, endTime: 3 },
            { startTime: 5, endTime: 7 }
        ]);
    });

    it('resets the timing offset, clears the OSD pill, and restores cues when switching or toggling subtitle tracks', () => {
        const { ref, englishCues, japaneseCues, onSelectSubtitle, rerender } = setupWithCues();
        fireEvent.keyDown(window, { key: 'h' });
        fireEvent.keyDown(window, { key: 'h' });
        expect(screen.getByTestId('player-subtitle-offset')).toHaveTextContent('Subtitles +0.2s');
        expect(englishCues).toEqual([
            { startTime: 1.2, endTime: 3.2 },
            { startTime: 5.2, endTime: 7.2 }
        ]);

        rerender(<VideoControls video={ref} subtitles={OPTIONS} selectedSubtitle="subtitle-Japanese" onSelectSubtitle={onSelectSubtitle} />);
        expect(screen.queryByTestId('player-subtitle-offset')).not.toBeInTheDocument();
        expect(englishCues).toEqual([
            { startTime: 1, endTime: 3 },
            { startTime: 5, endTime: 7 }
        ]);
        expect(japaneseCues).toEqual([{ startTime: 2, endTime: 4 }]);

        rerender(<VideoControls video={ref} subtitles={OPTIONS} selectedSubtitle="default" onSelectSubtitle={onSelectSubtitle} />);
        expect(englishCues).toEqual([
            { startTime: 1, endTime: 3 },
            { startTime: 5, endTime: 7 }
        ]);
        openedPlayerSettings();
        expect(within(screen.getByRole('group', { name: 'Subtitle timing' })).getByText('0.0s')).toBeInTheDocument();
    });
});
