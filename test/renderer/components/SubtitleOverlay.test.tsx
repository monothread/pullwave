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

    it('passes minedExpression on single-token click or key press, suppresses click after Escape cancels drag, and omits it on multi-token drag', () => {
        const video = document.createElement('video');
        const track = {
            id: 'jp-track',
            activeCues: [{ text: '猫と犬', startTime: 1, endTime: 3, line: 'auto', snapToLines: false }]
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
        const onSelect = vi.fn();
        const matcher = createKnownWordMatcher(['猫'], 1);

        render(
            <SubtitleOverlay
                video={ref}
                selectedSubtitle="jp-track"
                activeHighlight={null}
                activeSentence={null}
                knownMatcher={matcher}
                onSelect={onSelect}
            />
        );

        const tokens = screen.getAllByRole('button');
        const cat = tokens[0] as HTMLElement;
        const dog = tokens[2] as HTMLElement;

        fireEvent.click(cat);
        expect(onSelect).toHaveBeenLastCalledWith({
            term: '猫',
            lookupText: '猫と犬',
            sentence: '猫と犬',
            highlight: [0, 1],
            cueStart: 1,
            cueEnd: 3,
            minedExpression: '猫'
        });

        fireEvent.keyDown(cat, { key: 'Enter' });
        expect(onSelect).toHaveBeenLastCalledWith({
            term: '猫',
            lookupText: '猫と犬',
            sentence: '猫と犬',
            highlight: [0, 1],
            cueStart: 1,
            cueEnd: 3,
            minedExpression: '猫'
        });

        fireEvent.keyDown(cat, { key: ' ' });
        expect(onSelect).toHaveBeenLastCalledWith({
            term: '猫',
            lookupText: '猫と犬',
            sentence: '猫と犬',
            highlight: [0, 1],
            cueStart: 1,
            cueEnd: 3,
            minedExpression: '猫'
        });

        const callsBeforeCancel = onSelect.mock.calls.length;
        fireEvent.pointerDown(cat, { button: 0, clientX: 10, clientY: 10 });
        fireEvent.keyDown(window, { key: 'Escape' });
        fireEvent.click(cat);
        expect(onSelect).toHaveBeenCalledTimes(callsBeforeCancel);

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
        expect(onSelect).toHaveBeenLastCalledWith({
            term: '猫と犬',
            lookupText: '猫と犬',
            sentence: '猫と犬',
            highlight: [0, 3],
            cueStart: 1,
            cueEnd: 3
        });
    });

    it('passes minedExpression when a multi-token drag selection matches a mined expression exactly or via deinflection', () => {
        const video = document.createElement('video');
        const track = {
            id: 'jp-track',
            activeCues: [{ text: '猫と犬。食べた。', startTime: 1, endTime: 3, line: 'auto', snapToLines: false }]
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
        const onSelect = vi.fn();
        const matcher = createKnownWordMatcher(['猫と犬', '食べる'], 1);

        render(
            <SubtitleOverlay
                video={ref}
                selectedSubtitle="jp-track"
                activeHighlight={null}
                activeSentence={null}
                knownMatcher={matcher}
                onSelect={onSelect}
            />
        );

        const buttons = screen.getAllByRole('button');
        const cat = buttons[0] as HTMLElement;
        const dog = buttons[2] as HTMLElement;
        const eatStart = buttons[3] as HTMLElement;
        const eatEnd = buttons[4] as HTMLElement;

        const originalElementFromPoint = document.elementFromPoint;
        try {
            Object.defineProperty(document, 'elementFromPoint', {
                configurable: true,
                value: () => {
                    return dog;
                }
            });
            fireEvent.pointerDown(cat, { button: 0, clientX: 10, clientY: 10 });
            fireEvent.pointerMove(window, { clientX: 90, clientY: 10 });
            fireEvent.pointerUp(window, { clientX: 90, clientY: 10 });
            expect(onSelect).toHaveBeenLastCalledWith({
                term: '猫と犬',
                lookupText: '猫と犬。食べた。',
                sentence: '猫と犬。食べた。',
                highlight: [0, 3],
                cueStart: 1,
                cueEnd: 3,
                minedExpression: '猫と犬'
            });

            Object.defineProperty(document, 'elementFromPoint', {
                configurable: true,
                value: () => {
                    return eatEnd;
                }
            });
            fireEvent.pointerDown(eatStart, { button: 0, clientX: 10, clientY: 10 });
            fireEvent.pointerMove(window, { clientX: 90, clientY: 10 });
            fireEvent.pointerUp(window, { clientX: 90, clientY: 10 });
            expect(onSelect).toHaveBeenLastCalledWith({
                term: '食べた',
                lookupText: '食べた。',
                sentence: '猫と犬。食べた。',
                highlight: [4, 7],
                cueStart: 1,
                cueEnd: 3,
                minedExpression: '食べる'
            });
        } finally {
            Object.defineProperty(document, 'elementFromPoint', {
                configurable: true,
                value: originalElementFromPoint
            });
        }
    });

    it('matches minedExpression strictly to the selected span and passes parentMinedExpression for sub-selections', () => {
        const video = document.createElement('video');
        const track = {
            id: 'jp-track',
            activeCues: [{ text: 'お話にならないよ', startTime: 1, endTime: 4, line: 'auto', snapToLines: false }]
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
        const onSelect = vi.fn();
        const phraseOnlyMatcher = createKnownWordMatcher(['お話にならない'], 1);

        const { rerender } = render(
            <SubtitleOverlay
                video={ref}
                selectedSubtitle="jp-track"
                activeHighlight={null}
                activeSentence={null}
                knownMatcher={phraseOnlyMatcher}
                onSelect={onSelect}
            />
        );

        const buttons = screen.getAllByRole('button');
        const startToken = buttons[0] as HTMLElement;
        const niToken = buttons[1] as HTMLElement;
        const naiToken = buttons[3] as HTMLElement;
        const yoToken = buttons[4] as HTMLElement;

        expect(startToken).toHaveClass('player__subtitle-token--mined');
        expect(niToken).toHaveClass('player__subtitle-token--mined');
        expect(buttons[2] as HTMLElement).toHaveClass('player__subtitle-token--mined');
        expect(naiToken).toHaveClass('player__subtitle-token--mined');
        expect(yoToken).not.toHaveClass('player__subtitle-token--mined');

        fireEvent.click(naiToken);
        expect(onSelect).toHaveBeenLastCalledWith({
            term: 'ない',
            lookupText: 'ないよ',
            sentence: 'お話にならないよ',
            highlight: [5, 7],
            cueStart: 1,
            cueEnd: 4,
            parentMinedExpression: 'お話にならない'
        });

        fireEvent.keyDown(naiToken, { key: 'Enter' });
        expect(onSelect).toHaveBeenLastCalledWith({
            term: 'ない',
            lookupText: 'ないよ',
            sentence: 'お話にならないよ',
            highlight: [5, 7],
            cueStart: 1,
            cueEnd: 4,
            parentMinedExpression: 'お話にならない'
        });

        fireEvent.keyDown(naiToken, { key: ' ' });
        expect(onSelect).toHaveBeenLastCalledWith({
            term: 'ない',
            lookupText: 'ないよ',
            sentence: 'お話にならないよ',
            highlight: [5, 7],
            cueStart: 1,
            cueEnd: 4,
            parentMinedExpression: 'お話にならない'
        });

        const originalElementFromPoint = document.elementFromPoint;
        try {
            Object.defineProperty(document, 'elementFromPoint', {
                configurable: true,
                value: () => {
                    return naiToken;
                }
            });
            fireEvent.pointerDown(niToken, { button: 0, clientX: 10, clientY: 10 });
            fireEvent.pointerMove(window, { clientX: 70, clientY: 10 });
            fireEvent.pointerUp(window, { clientX: 70, clientY: 10 });
            expect(onSelect).toHaveBeenLastCalledWith({
                term: 'にならない',
                lookupText: 'にならないよ',
                sentence: 'お話にならないよ',
                highlight: [2, 7],
                cueStart: 1,
                cueEnd: 4,
                parentMinedExpression: 'お話にならない'
            });

            fireEvent.pointerDown(startToken, { button: 0, clientX: 10, clientY: 10 });
            fireEvent.pointerMove(window, { clientX: 90, clientY: 10 });
            fireEvent.pointerUp(window, { clientX: 90, clientY: 10 });
            expect(onSelect).toHaveBeenLastCalledWith({
                term: 'お話にならない',
                lookupText: 'お話にならないよ',
                sentence: 'お話にならないよ',
                highlight: [0, 7],
                cueStart: 1,
                cueEnd: 4,
                minedExpression: 'お話にならない'
            });

            Object.defineProperty(document, 'elementFromPoint', {
                configurable: true,
                value: () => {
                    return yoToken;
                }
            });
            fireEvent.pointerDown(startToken, { button: 0, clientX: 10, clientY: 10 });
            fireEvent.pointerMove(window, { clientX: 110, clientY: 10 });
            fireEvent.pointerUp(window, { clientX: 110, clientY: 10 });
            expect(onSelect).toHaveBeenLastCalledWith({
                term: 'お話にならないよ',
                lookupText: 'お話にならないよ',
                sentence: 'お話にならないよ',
                highlight: [0, 8],
                cueStart: 1,
                cueEnd: 4
            });
        } finally {
            Object.defineProperty(document, 'elementFromPoint', {
                configurable: true,
                value: originalElementFromPoint
            });
        }

        const bothMatcher = createKnownWordMatcher(['お話にならない', 'ない'], 2);
        rerender(
            <SubtitleOverlay
                video={ref}
                selectedSubtitle="jp-track"
                activeHighlight={null}
                activeSentence={null}
                knownMatcher={bothMatcher}
                onSelect={onSelect}
            />
        );
        fireEvent.click(naiToken);
        expect(onSelect).toHaveBeenLastCalledWith({
            term: 'ない',
            lookupText: 'ないよ',
            sentence: 'お話にならないよ',
            highlight: [5, 7],
            cueStart: 1,
            cueEnd: 4,
            minedExpression: 'ない'
        });
    });

    it('does not attach parentMinedExpression when dragging across two separate occurrences or rows of the same mined word', () => {
        const video = document.createElement('video');
        const track = {
            id: 'jp-track',
            activeCues: [{ text: '食べる食べる\n食べる', startTime: 1, endTime: 4, line: 'auto', snapToLines: false }]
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
        const onSelect = vi.fn();
        const matcher = createKnownWordMatcher(['食べる'], 1);

        render(
            <SubtitleOverlay
                video={ref}
                selectedSubtitle="jp-track"
                activeHighlight={null}
                activeSentence={null}
                knownMatcher={matcher}
                onSelect={onSelect}
            />
        );

        const buttons = screen.getAllByRole('button');
        const first = buttons[0] as HTMLElement;
        const second = buttons[1] as HTMLElement;
        const third = buttons[2] as HTMLElement;
        const originalElementFromPoint = document.elementFromPoint;
        try {
            Object.defineProperty(document, 'elementFromPoint', {
                configurable: true,
                value: () => {
                    return second;
                }
            });
            fireEvent.pointerDown(first, { button: 0, clientX: 10, clientY: 10 });
            fireEvent.pointerMove(window, { clientX: 70, clientY: 10 });
            fireEvent.pointerUp(window, { clientX: 70, clientY: 10 });
            expect(onSelect).toHaveBeenLastCalledWith({
                term: '食べる食べる',
                lookupText: '食べる食べる\n食べる',
                sentence: '食べる食べる\n食べる',
                highlight: [0, 6],
                cueStart: 1,
                cueEnd: 4
            });

            Object.defineProperty(document, 'elementFromPoint', {
                configurable: true,
                value: () => {
                    return third;
                }
            });
            fireEvent.pointerDown(second, { button: 0, clientX: 10, clientY: 10 });
            fireEvent.pointerMove(window, { clientX: 70, clientY: 40 });
            fireEvent.pointerUp(window, { clientX: 70, clientY: 40 });
            expect(onSelect).toHaveBeenLastCalledWith({
                term: '食べる\n食べる',
                lookupText: '食べる\n食べる',
                sentence: '食べる食べる\n食べる',
                highlight: [3, 10],
                cueStart: 1,
                cueEnd: 4
            });
        } finally {
            Object.defineProperty(document, 'elementFromPoint', {
                configurable: true,
                value: originalElementFromPoint
            });
        }
    });

    it('underlines dropped-particle expressions and reports the original stored expression on click and full drag', () => {
        const video = document.createElement('video');
        const track = {
            id: 'jp-track',
            activeCues: [{ text: 'ちゃんとご飯食べてる？', startTime: 184, endTime: 187, line: 'auto', snapToLines: false }]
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
        const onSelect = vi.fn();
        const matcher = createKnownWordMatcher(['ご飯を食べる'], 1);

        render(
            <SubtitleOverlay
                video={ref}
                selectedSubtitle="jp-track"
                activeHighlight={null}
                activeSentence={null}
                knownMatcher={matcher}
                onSelect={onSelect}
            />
        );

        const buttons = screen.getAllByRole('button');
        expect(buttons.map((button) => {
            return [button.textContent, button.classList.contains('player__subtitle-token--mined')];
        })).toEqual([
            ['ちゃんと', false],
            ['ご飯', true],
            ['食', true],
            ['べ', true],
            ['てる', true]
        ]);

        const gohan = buttons[1];
        const teru = buttons[4];
        if (!(gohan instanceof HTMLElement) || !(teru instanceof HTMLElement)) {
            throw new Error('Expected token buttons for ご飯 and てる');
        }
        fireEvent.click(gohan);
        expect(onSelect).toHaveBeenLastCalledWith({
            term: 'ご飯',
            lookupText: 'ご飯食べてる？',
            sentence: 'ちゃんとご飯食べてる？',
            highlight: [4, 6],
            cueStart: 184,
            cueEnd: 187,
            parentMinedExpression: 'ご飯を食べる'
        });

        const originalElementFromPoint = document.elementFromPoint;
        try {
            Object.defineProperty(document, 'elementFromPoint', {
                configurable: true,
                value: () => {
                    return teru;
                }
            });
            fireEvent.pointerDown(gohan, { button: 0, clientX: 10, clientY: 10 });
            fireEvent.pointerMove(window, { clientX: 80, clientY: 10 });
            fireEvent.pointerUp(window, { clientX: 80, clientY: 10 });
            expect(onSelect).toHaveBeenLastCalledWith({
                term: 'ご飯食べてる',
                lookupText: 'ご飯食べてる？',
                sentence: 'ちゃんとご飯食べてる？',
                highlight: [4, 10],
                cueStart: 184,
                cueEnd: 187,
                minedExpression: 'ご飯を食べる'
            });
        } finally {
            Object.defineProperty(document, 'elementFromPoint', {
                configurable: true,
                value: originalElementFromPoint
            });
        }
    });
});
