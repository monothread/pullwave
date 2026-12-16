// @vitest-environment jsdom
import { createRef, type RefObject } from 'react';
import { act, renderHook } from '@testing-library/react';
import { useHighSubtitle } from '@renderer/hooks/useHighSubtitle';
import { fakeTextTrackList, type FakeActiveCue, type FakeTextTrack } from '../../helpers/textTracks';

const BOTTOM: FakeActiveCue = { line: 'auto', snapToLines: true };
const TOP: FakeActiveCue = { line: 5, snapToLines: false };

function makeVideo(tracks: FakeTextTrack[]): { ref: RefObject<HTMLVideoElement | null>; changeCues: () => void } {
    const video = document.createElement('video');
    const element = document.createElement('track');
    video.append(element);
    Object.defineProperty(video, 'textTracks', { value: fakeTextTrackList(tracks), configurable: true });
    const ref = createRef<HTMLVideoElement>();
    (ref as { current: HTMLVideoElement | null }).current = video;
    return {
        ref,
        changeCues: () => {
            act(() => {
                element.dispatchEvent(new Event('cuechange'));
            });
        }
    };
}

describe('useHighSubtitle', () => {
    it.each([
        ['at the place the player chooses', BOTTOM, false],
        ['on a line counted from the bottom', { line: -2, snapToLines: true }, false],
        ['on the first line', { line: 0, snapToLines: true }, true],
        ['on a line counted from the top', { line: 2, snapToLines: true }, true],
        ['near the top by percentage', TOP, true],
        ['in the middle by percentage', { line: 50, snapToLines: false }, false],
        ['near the bottom by percentage', { line: 90, snapToLines: false }, false]
    ] as const)('knows a line %s', (_place, cue, expected) => {
        const { ref } = makeVideo([{ id: 'subtitle-English', mode: 'showing', activeCues: [cue] }]);
        const { result } = renderHook(() => {
            return useHighSubtitle(ref, 'subtitle-English');
        });
        expect(result.current).toBe(expected);
    });

    it('follows the lines as they change, and finds the one at the top among others', () => {
        const track: FakeTextTrack = { id: 'subtitle-English', mode: 'showing', activeCues: [] };
        const { ref, changeCues } = makeVideo([track]);
        const { result } = renderHook(() => {
            return useHighSubtitle(ref, 'subtitle-English');
        });
        expect(result.current).toBe(false);
        track.activeCues = [BOTTOM, TOP];
        changeCues();
        expect(result.current).toBe(true);
        track.activeCues = [BOTTOM];
        changeCues();
        expect(result.current).toBe(false);
    });

    it('looks only at the subtitle that is chosen', () => {
        const { ref } = makeVideo([
            { id: 'subtitle-English', mode: 'disabled', activeCues: [TOP] },
            { id: 'subtitle-Spanish', mode: 'showing', activeCues: [BOTTOM] }
        ]);
        const { result, rerender } = renderHook(
            ({ selected }: { selected: string | null }) => {
                return useHighSubtitle(ref, selected);
            },
            { initialProps: { selected: 'subtitle-Spanish' as string | null } }
        );
        expect(result.current).toBe(false);
        rerender({ selected: 'subtitle-English' });
        expect(result.current).toBe(true);
        rerender({ selected: null });
        expect(result.current).toBe(false);
    });

    it('has none while the subtitle is not loaded, or there is no video', () => {
        const { ref } = makeVideo([{ id: 'subtitle-English', mode: 'showing', activeCues: null }]);
        expect(
            renderHook(() => {
                return useHighSubtitle(ref, 'subtitle-English');
            }).result.current
        ).toBe(false);
        expect(
            renderHook(() => {
                return useHighSubtitle(createRef<HTMLVideoElement>(), 'subtitle-English');
            }).result.current
        ).toBe(false);
    });

    it('stops following when the player closes', () => {
        const { ref } = makeVideo([]);
        const remove = vi.spyOn(ref.current as HTMLVideoElement, 'removeEventListener');
        const { unmount } = renderHook(() => {
            return useHighSubtitle(ref, null);
        });
        unmount();
        expect(remove).toHaveBeenCalledWith('cuechange', expect.any(Function), true);
    });
});
