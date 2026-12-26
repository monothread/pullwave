// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SubtitleOverlay } from '@renderer/components/SubtitleOverlay';
import { createKnownWordMatcher } from '@renderer/components/ankiKnown';

function makeVideoWithCue(text: string, startTime: number, endTime: number, line: number | 'auto' = 'auto') {
    const video = document.createElement('video');
    const track = {
        id: 'jp-track',
        activeCues: [{ text, startTime, endTime, line, snapToLines: false }]
    };
    Object.defineProperty(video, 'textTracks', {
        value: Object.assign([track], {
            addEventListener: vi.fn(),
            removeEventListener: vi.fn()
        })
    });
    video.pause = vi.fn();
    return video;
}

function mockClipboard(impl: (text: string) => Promise<void> = async () => { return undefined; }) {
    const writeText = vi.fn(impl);
    Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText }
    });
    return writeText;
}

afterEach(() => {
    vi.restoreAllMocks();
});

describe('SubtitleOverlay', () => {
    it('renders clickable tokens, pauses video, and copies text when clicking a word', () => {
        const writeText = mockClipboard();
        const video = makeVideoWithCue('猫が好き。', 10, 12);
        const ref = createRef<HTMLVideoElement>();
        ref.current = video;
        const onSelect = vi.fn();

        render(
            <SubtitleOverlay
                video={ref}
                selectedSubtitle="jp-track"
                activeHighlight={null}
                activeSentence={null}
                onSelect={onSelect}
            />
        );

        const overlay = screen.getByTestId('subtitle-overlay');
        expect(overlay.textContent).toBe('猫が好き。');
        const buttons = screen.getAllByRole('button');
        expect(buttons.length).toBeGreaterThan(0);

        fireEvent.click(buttons[0] as HTMLElement);
        expect(video.pause).toHaveBeenCalledTimes(1);
        expect(writeText).toHaveBeenCalledWith('猫');
        expect(onSelect).toHaveBeenCalledTimes(1);
        expect(onSelect.mock.calls[0]?.[0]).toEqual({
            term: '猫',
            lookupText: '猫が好き。',
            sentence: '猫が好き。',
            highlight: [0, 1],
            cueStart: 10,
            cueEnd: 12
        });
    });

    it('renders nothing when no subtitle is selected', () => {
        const video = makeVideoWithCue('猫が好き。', 10, 12);
        const ref = createRef<HTMLVideoElement>();
        ref.current = video;

        const { container } = render(
            <SubtitleOverlay
                video={ref}
                selectedSubtitle={null}
                activeHighlight={null}
                activeSentence={null}
                onSelect={vi.fn()}
            />
        );

        expect(container.firstChild).toBeNull();
    });

    it('applies top positioning class when cue is positioned at top', () => {
        const video = makeVideoWithCue('上の字幕', 1, 3, 10);
        const ref = createRef<HTMLVideoElement>();
        ref.current = video;

        render(
            <SubtitleOverlay
                video={ref}
                selectedSubtitle="jp-track"
                activeHighlight={null}
                activeSentence={null}
                onSelect={vi.fn()}
            />
        );

        expect(screen.getByTestId('subtitle-overlay').className).toContain('player__subtitle-overlay--top');
    });

    it('selects and copies a token on keyboard Enter and Space and pauses the video', () => {
        const writeText = mockClipboard();
        const video = makeVideoWithCue('猫が好き。', 5, 7);
        const ref = createRef<HTMLVideoElement>();
        ref.current = video;
        const onSelect = vi.fn();

        render(
            <SubtitleOverlay
                video={ref}
                selectedSubtitle="jp-track"
                activeHighlight={null}
                activeSentence={null}
                onSelect={onSelect}
            />
        );

        const buttons = screen.getAllByRole('button');
        fireEvent.keyDown(buttons[0] as HTMLElement, { key: 'Enter' });
        fireEvent.keyDown(buttons[0] as HTMLElement, { key: ' ' });
        expect(onSelect).toHaveBeenCalledTimes(2);
        expect(video.pause).toHaveBeenCalledTimes(2);
        expect(writeText).toHaveBeenCalledTimes(2);
        expect(writeText).toHaveBeenLastCalledWith('猫');
    });

    it('highlights tokens during pointer drag, finishes on window pointerup, suppresses duplicate click, and copies span', () => {
        const writeText = mockClipboard();
        const video = makeVideoWithCue('猫が好き。', 10, 12);
        const ref = createRef<HTMLVideoElement>();
        ref.current = video;
        const onSelect = vi.fn();

        render(
            <SubtitleOverlay
                video={ref}
                selectedSubtitle="jp-track"
                activeHighlight={null}
                activeSentence={null}
                onSelect={onSelect}
            />
        );

        const buttons = screen.getAllByRole('button');
        const first = buttons[0] as HTMLElement;
        const second = buttons[1] as HTMLElement;
        const elementFromPoint = vi.fn(() => {
            return second;
        });
        Object.defineProperty(document, 'elementFromPoint', {
            configurable: true,
            value: elementFromPoint
        });

        fireEvent.pointerDown(first, { button: 0 });
        expect(first.className).toContain('player__subtitle-token--selected');
        expect(second.className).not.toContain('player__subtitle-token--selected');

        fireEvent.pointerMove(window, { clientX: 40, clientY: 10 });
        expect(first.className).toContain('player__subtitle-token--selected');
        expect(second.className).toContain('player__subtitle-token--selected');

        fireEvent.pointerUp(second);
        fireEvent.click(second);

        expect(onSelect).toHaveBeenCalledTimes(1);
        expect(onSelect.mock.calls[0]?.[0]).toEqual({
            term: '猫が',
            lookupText: '猫が好き。',
            sentence: '猫が好き。',
            highlight: [0, 2],
            cueStart: 10,
            cueEnd: 12
        });
        expect(writeText).toHaveBeenCalledWith('猫が');
        expect(video.pause).toHaveBeenCalledTimes(1);
    });

    it('cancels drag on Escape or pointercancel without selecting or copying', () => {
        const writeText = mockClipboard();
        const video = makeVideoWithCue('猫が好き。', 10, 12);
        const ref = createRef<HTMLVideoElement>();
        ref.current = video;
        const onSelect = vi.fn();

        render(
            <SubtitleOverlay
                video={ref}
                selectedSubtitle="jp-track"
                activeHighlight={null}
                activeSentence={null}
                onSelect={onSelect}
            />
        );

        const buttons = screen.getAllByRole('button');
        const first = buttons[0] as HTMLElement;

        fireEvent.pointerDown(first, { button: 0 });
        expect(first.className).toContain('player__subtitle-token--selected');
        fireEvent.keyDown(window, { key: 'Escape' });
        expect(first.className).not.toContain('player__subtitle-token--selected');
        fireEvent.pointerUp(window);
        expect(onSelect).not.toHaveBeenCalled();
        expect(writeText).not.toHaveBeenCalled();

        fireEvent.pointerDown(first, { button: 0 });
        fireEvent.pointerCancel(window);
        expect(onSelect).not.toHaveBeenCalled();
        expect(writeText).not.toHaveBeenCalled();
    });

    it('ignores clipboard write failures and still opens selection', () => {
        mockClipboard(async () => {
            throw new Error('clipboard denied');
        });
        const video = makeVideoWithCue('猫が好き。', 2, 4);
        const ref = createRef<HTMLVideoElement>();
        ref.current = video;
        const onSelect = vi.fn();

        render(
            <SubtitleOverlay
                video={ref}
                selectedSubtitle="jp-track"
                activeHighlight={null}
                activeSentence={null}
                onSelect={onSelect}
            />
        );

        const buttons = screen.getAllByRole('button');
        fireEvent.click(buttons[0] as HTMLElement);
        expect(onSelect).toHaveBeenCalledTimes(1);
    });

    it('underlines mined and conjugated tokens in red, keeps selected styling, and still allows clicking', () => {
        mockClipboard();
        const video = makeVideoWithCue('猫が食べた。', 2, 4);
        const ref = createRef<HTMLVideoElement>();
        ref.current = video;
        const onSelect = vi.fn();
        const matcher = createKnownWordMatcher(['猫', '食べる']);

        render(
            <SubtitleOverlay
                video={ref}
                selectedSubtitle="jp-track"
                activeHighlight={[0, 1]}
                activeSentence="猫が食べた。"
                knownMatcher={matcher}
                onSelect={onSelect}
            />
        );

        const buttons = screen.getAllByRole('button');
        const neko = buttons.find((button) => {
            return button.textContent === '猫';
        }) as HTMLElement;
        expect(neko.className).toContain('player__subtitle-token--mined');
        expect(neko.className).toContain('player__subtitle-token--selected');

        const minedButtons = buttons.filter((button) => {
            return button.className.includes('player__subtitle-token--mined');
        });
        expect(
            minedButtons
                .map((button) => {
                    return button.textContent;
                })
                .join('')
        ).toBe('猫食べた');

        fireEvent.click(neko);
        expect(onSelect).toHaveBeenCalledTimes(1);
    });

    it('keeps simultaneous top and bottom cues in separate containers', () => {
        const video = document.createElement('video');
        const track = {
            id: 'jp-track',
            activeCues: [
                { text: '看板', startTime: 1, endTime: 3, line: 10, snapToLines: false },
                { text: '会話です', startTime: 1, endTime: 3, line: 'auto', snapToLines: false }
            ]
        };
        Object.defineProperty(video, 'textTracks', {
            value: Object.assign([track], {
                addEventListener: vi.fn(),
                removeEventListener: vi.fn()
            })
        });
        video.pause = vi.fn();
        const ref = createRef<HTMLVideoElement>();
        ref.current = video;

        render(
            <SubtitleOverlay
                video={ref}
                selectedSubtitle="jp-track"
                activeHighlight={null}
                activeSentence={null}
                onSelect={vi.fn()}
            />
        );

        const topOverlay = screen.getByTestId('subtitle-overlay-top');
        const bottomOverlay = screen.getByTestId('subtitle-overlay');
        expect(topOverlay.className).toContain('player__subtitle-overlay--top');
        expect(topOverlay.textContent).toBe('看板');
        expect(bottomOverlay.className).not.toContain('player__subtitle-overlay--top');
        expect(bottomOverlay.textContent).toBe('会話です');
    });
});
