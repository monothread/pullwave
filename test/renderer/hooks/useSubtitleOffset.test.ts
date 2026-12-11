// @vitest-environment jsdom
import { createRef, type RefObject } from 'react';
import { act, renderHook } from '@testing-library/react';
import { applyTrackOffset, useSubtitleOffset } from '@renderer/hooks/useSubtitleOffset';
import { fakeCue, fakeTextTrackList, type FakeTextTrack, type FakeTextTrackCue } from '../../helpers/textTracks';

function makeVideo(tracks: FakeTextTrack[] = []): {
    video: HTMLVideoElement;
    ref: RefObject<HTMLVideoElement | null>;
    list: ReturnType<typeof fakeTextTrackList>;
} {
    const video = document.createElement('video');
    const list = fakeTextTrackList(tracks);
    Object.defineProperty(video, 'textTracks', { value: list, configurable: true });
    const ref = createRef<HTMLVideoElement>();
    (ref as { current: HTMLVideoElement | null }).current = video;
    return { video, ref, list };
}

function timingsOf(cues: readonly FakeTextTrackCue[]): Array<[number, number]> {
    return cues.map((cue) => {
        return [cue.startTime, cue.endTime];
    });
}

beforeEach(() => {
    window.localStorage.clear();
});

describe('applyTrackOffset', () => {
    it('ignores tracks with null or empty cues', () => {
        const nullTrack: FakeTextTrack = { id: 'default', mode: 'showing', cues: null };
        const emptyTrack: FakeTextTrack = { id: 'default', mode: 'showing', cues: [] };
        expect(() => {
            applyTrackOffset(nullTrack as unknown as TextTrack, 0.5);
            applyTrackOffset(emptyTrack as unknown as TextTrack, 0.5);
        }).not.toThrow();
    });

    it('shifts cues relative to their original timings without drift and restores them at zero', () => {
        const cues = [fakeCue(1.234, 3.5), fakeCue(5, 8.125)];
        const track: FakeTextTrack = { id: 'default', mode: 'showing', cues };
        applyTrackOffset(track as unknown as TextTrack, 0.1);
        expect(timingsOf(cues)).toEqual([
            [1.334, 3.6],
            [5.1, 8.225]
        ]);
        applyTrackOffset(track as unknown as TextTrack, 0.3);
        expect(timingsOf(cues)).toEqual([
            [1.534, 3.8],
            [5.3, 8.425]
        ]);
        applyTrackOffset(track as unknown as TextTrack, -0.5);
        expect(timingsOf(cues)).toEqual([
            [0.734, 3],
            [4.5, 7.625]
        ]);
        applyTrackOffset(track as unknown as TextTrack, 0);
        expect(timingsOf(cues)).toEqual([
            [1.234, 3.5],
            [5, 8.125]
        ]);
    });

    it('clamps shifted cues at zero without producing negative times', () => {
        const cues = [fakeCue(0.2, 0.8), fakeCue(0.5, 2)];
        const track: FakeTextTrack = { id: 'default', mode: 'showing', cues };
        applyTrackOffset(track as unknown as TextTrack, -1);
        expect(timingsOf(cues)).toEqual([
            [0, 0],
            [0, 1]
        ]);
        applyTrackOffset(track as unknown as TextTrack, 0);
        expect(timingsOf(cues)).toEqual([
            [0.2, 0.8],
            [0.5, 2]
        ]);
    });

    it('updates endTime before startTime when shifting past the previous endTime', () => {
        const order: string[] = [];
        let start = 1;
        let end = 2;
        const cue = {
            get startTime(): number {
                return start;
            },
            set startTime(value: number) {
                order.push(`start=${String(value)}`);
                start = value;
            },
            get endTime(): number {
                return end;
            },
            set endTime(value: number) {
                order.push(`end=${String(value)}`);
                end = value;
            }
        };
        const track: FakeTextTrack = { id: 'default', mode: 'showing', cues: [cue] };
        applyTrackOffset(track as unknown as TextTrack, 5);
        expect(order).toEqual(['end=7', 'start=6']);
        expect([cue.startTime, cue.endTime]).toEqual([6, 7]);
    });

    it('updates startTime before endTime when shifting backward past the previous startTime and skips unchanged writes', () => {
        const order: string[] = [];
        let start = 6;
        let end = 7;
        const cue = {
            get startTime(): number {
                return start;
            },
            set startTime(value: number) {
                order.push(`start=${String(value)}`);
                start = value;
            },
            get endTime(): number {
                return end;
            },
            set endTime(value: number) {
                order.push(`end=${String(value)}`);
                end = value;
            }
        };
        const track: FakeTextTrack = { id: 'default', mode: 'showing', cues: [cue] };
        applyTrackOffset(track as unknown as TextTrack, -5);
        expect(order).toEqual(['start=1', 'end=2']);
        applyTrackOffset(track as unknown as TextTrack, -5);
        expect(order).toEqual(['start=1', 'end=2']);
    });

    it('does not touch cues when applying zero offset to a track that was never shifted', () => {
        const writes: string[] = [];
        const cue = {
            get startTime(): number {
                return 1;
            },
            set startTime(value: number) {
                writes.push(`start=${String(value)}`);
            },
            get endTime(): number {
                return 3;
            },
            set endTime(value: number) {
                writes.push(`end=${String(value)}`);
            }
        };
        const track: FakeTextTrack = { id: 'default', mode: 'showing', cues: [cue] };
        applyTrackOffset(track as unknown as TextTrack, 0);
        expect(writes).toEqual([]);
    });
});

describe('useSubtitleOffset', () => {
    it('starts at zero, steps by 0.1s, shifts active track cues, and does not persist to localStorage', () => {
        const activeCues = [fakeCue(2, 4), fakeCue(6, 8)];
        const otherCues = [fakeCue(1, 3)];
        const { ref } = makeVideo([
            { id: 'default', mode: 'showing', cues: activeCues },
            { id: 'other', mode: 'disabled', cues: otherCues }
        ]);
        const { result } = renderHook(() => {
            return useSubtitleOffset(ref, 'default');
        });
        expect(result.current.offset).toBe(0);

        let returned = 0;
        act(() => {
            returned = result.current.step(1);
        });
        expect(returned).toBe(0.1);
        expect(result.current.offset).toBe(0.1);
        expect(timingsOf(activeCues)).toEqual([
            [2.1, 4.1],
            [6.1, 8.1]
        ]);
        expect(timingsOf(otherCues)).toEqual([[1, 3]]);
        expect(window.localStorage.length).toBe(0);

        act(() => {
            result.current.step(-1);
            result.current.step(-1);
        });
        expect(result.current.offset).toBe(-0.1);
        expect(timingsOf(activeCues)).toEqual([
            [1.9, 3.9],
            [5.9, 7.9]
        ]);

        act(() => {
            result.current.reset();
        });
        expect(result.current.offset).toBe(0);
        expect(timingsOf(activeCues)).toEqual([
            [2, 4],
            [6, 8]
        ]);
    });

    it('applies the current offset when cues finish loading asynchronously via track load, change, or addtrack', () => {
        const track: FakeTextTrack = { id: 'default', mode: 'showing', cues: null };
        const { video, ref, list } = makeVideo([track]);
        const trackElement = document.createElement('track');
        video.appendChild(trackElement);

        const { result } = renderHook(() => {
            return useSubtitleOffset(ref, 'default');
        });
        act(() => {
            result.current.step(1);
            result.current.step(1);
        });
        expect(result.current.offset).toBe(0.2);

        const loadedCues = [fakeCue(10, 12)];
        track.cues = loadedCues;
        act(() => {
            trackElement.dispatchEvent(new Event('load'));
        });
        expect(timingsOf(loadedCues)).toEqual([[10.2, 12.2]]);

        const addedCues = [fakeCue(20, 22)];
        track.cues = addedCues;
        act(() => {
            list.dispatchEvent(new Event('addtrack'));
        });
        expect(timingsOf(addedCues)).toEqual([[20.2, 22.2]]);

        const changedCues = [fakeCue(30, 32)];
        track.cues = changedCues;
        act(() => {
            list.dispatchEvent(new Event('change'));
        });
        expect(timingsOf(changedCues)).toEqual([[30.2, 32.2]]);
    });

    it('resets the offset and restores previous track cues when switching or disabling subtitles', () => {
        const firstCues = [fakeCue(4, 6)];
        const secondCues = [fakeCue(10, 12)];
        const { ref } = makeVideo([
            { id: 'default', mode: 'showing', cues: firstCues },
            { id: 'subtitle-Japanese', mode: 'disabled', cues: secondCues }
        ]);
        const { result, rerender } = renderHook(
            ({ selected }: { selected: string | null }) => {
                return useSubtitleOffset(ref, selected);
            },
            { initialProps: { selected: 'default' as string | null } }
        );

        act(() => {
            result.current.step(1);
            result.current.step(1);
            result.current.step(1);
        });
        expect(result.current.offset).toBe(0.3);
        expect(timingsOf(firstCues)).toEqual([[4.3, 6.3]]);

        rerender({ selected: 'subtitle-Japanese' });
        expect(result.current.offset).toBe(0);
        expect(timingsOf(firstCues)).toEqual([[4, 6]]);
        expect(timingsOf(secondCues)).toEqual([[10, 12]]);

        act(() => {
            result.current.step(-1);
        });
        expect(result.current.offset).toBe(-0.1);
        expect(timingsOf(secondCues)).toEqual([[9.9, 11.9]]);

        rerender({ selected: null });
        expect(result.current.offset).toBe(0);
        expect(timingsOf(secondCues)).toEqual([[10, 12]]);
    });

    it('does not resurrect a previous offset after toggling a track off and back on or switching away and back', () => {
        const firstCues = [fakeCue(4, 6)];
        const secondCues = [fakeCue(10, 12)];
        const { ref } = makeVideo([
            { id: 'default', mode: 'showing', cues: firstCues },
            { id: 'subtitle-Japanese', mode: 'disabled', cues: secondCues }
        ]);
        const { result, rerender } = renderHook(
            ({ selected }: { selected: string | null }) => {
                return useSubtitleOffset(ref, selected);
            },
            { initialProps: { selected: 'default' as string | null } }
        );

        act(() => {
            result.current.step(1);
            result.current.step(1);
            result.current.step(1);
        });
        expect(result.current.offset).toBe(0.3);
        expect(timingsOf(firstCues)).toEqual([[4.3, 6.3]]);

        rerender({ selected: null });
        expect(result.current.offset).toBe(0);
        expect(timingsOf(firstCues)).toEqual([[4, 6]]);

        rerender({ selected: 'default' });
        expect(result.current.offset).toBe(0);
        expect(timingsOf(firstCues)).toEqual([[4, 6]]);

        act(() => {
            result.current.step(-1);
            result.current.step(-1);
        });
        expect(result.current.offset).toBe(-0.2);

        rerender({ selected: 'subtitle-Japanese' });
        expect(result.current.offset).toBe(0);

        rerender({ selected: 'default' });
        expect(result.current.offset).toBe(0);
        expect(timingsOf(firstCues)).toEqual([[4, 6]]);
    });

    it('clamps stepping at the limits and removes all event listeners on unmount', () => {
        const cues = [fakeCue(10, 12)];
        const { video, ref, list } = makeVideo([{ id: 'default', mode: 'showing', cues }]);
        const removeVideo = vi.spyOn(video, 'removeEventListener');
        const removeList = vi.spyOn(list, 'removeEventListener');
        const { result, unmount } = renderHook(() => {
            return useSubtitleOffset(ref, 'default');
        });

        act(() => {
            for (let count = 0; count < 605; count += 1) {
                result.current.step(1);
            }
        });
        expect(result.current.offset).toBe(60);
        expect(timingsOf(cues)).toEqual([[70, 72]]);

        act(() => {
            result.current.reset();
        });
        act(() => {
            for (let count = 0; count < 605; count += 1) {
                result.current.step(-1);
            }
        });
        expect(result.current.offset).toBe(-60);
        expect(timingsOf(cues)).toEqual([[0, 0]]);

        unmount();
        expect(removeVideo).toHaveBeenCalledWith('load', expect.any(Function), true);
        expect(removeList).toHaveBeenCalledWith('change', expect.any(Function));
        expect(removeList).toHaveBeenCalledWith('addtrack', expect.any(Function));
    });

    it('does nothing when stepping or resetting while no subtitle is selected or when video ref is null', () => {
        const ref = createRef<HTMLVideoElement>();
        const { result } = renderHook(() => {
            return useSubtitleOffset(ref, null);
        });
        let returned = -1;
        act(() => {
            returned = result.current.step(1);
            result.current.reset();
        });
        expect(returned).toBe(0);
        expect(result.current.offset).toBe(0);
    });
});
