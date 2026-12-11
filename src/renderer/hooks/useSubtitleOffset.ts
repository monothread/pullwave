import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { DEFAULT_SUBTITLE_OFFSET, stepSubtitleOffset } from '../components/subtitleOffset';

export interface SubtitleOffset {
    offset: number;
    step: (direction: 1 | -1) => number;
    reset: () => void;
}

interface OffsetState {
    trackId: string | null;
    value: number;
}

interface CueTiming {
    start: number;
    end: number;
}

const originalTimings = new WeakMap<TextTrackCue, CueTiming>();
const shiftedTracks = new WeakSet<TextTrack>();

function roundMillis(seconds: number): number {
    return Math.round(Math.max(0, seconds) * 1000) / 1000;
}

function setCueTiming(cue: TextTrackCue, start: number, end: number): void {
    if (cue.startTime === start && cue.endTime === end) {
        return;
    }
    if (start > cue.endTime) {
        cue.endTime = end;
        cue.startTime = start;
    } else {
        cue.startTime = start;
        cue.endTime = end;
    }
}

export function applyTrackOffset(track: TextTrack, offset: number): void {
    const cueList = track.cues;
    if (!cueList || cueList.length === 0) {
        return;
    }
    if (offset === 0) {
        if (!shiftedTracks.has(track)) {
            return;
        }
        Array.from(cueList).forEach((cue) => {
            const original = originalTimings.get(cue);
            if (original !== undefined) {
                setCueTiming(cue, original.start, original.end);
            }
        });
        shiftedTracks.delete(track);
        return;
    }
    shiftedTracks.add(track);
    Array.from(cueList).forEach((cue) => {
        let original = originalTimings.get(cue);
        if (original === undefined) {
            original = { start: cue.startTime, end: cue.endTime };
            originalTimings.set(cue, original);
        }
        setCueTiming(cue, roundMillis(original.start + offset), roundMillis(original.end + offset));
    });
}

export function useSubtitleOffset(video: RefObject<HTMLVideoElement | null>, selectedSubtitle: string | null): SubtitleOffset {
    const [state, setState] = useState<OffsetState>({ trackId: selectedSubtitle, value: DEFAULT_SUBTITLE_OFFSET });
    if (state.trackId !== selectedSubtitle) {
        setState({ trackId: selectedSubtitle, value: DEFAULT_SUBTITLE_OFFSET });
    }
    const offset = state.trackId === selectedSubtitle ? state.value : DEFAULT_SUBTITLE_OFFSET;
    const selectedRef = useRef(selectedSubtitle);
    const offsetRef = useRef(offset);

    useEffect(() => {
        selectedRef.current = selectedSubtitle;
        offsetRef.current = offset;
    }, [selectedSubtitle, offset]);

    useEffect(() => {
        const element = video.current;
        if (!element) {
            return undefined;
        }
        const apply = (): void => {
            Array.from(element.textTracks).forEach((track) => {
                const targetOffset = track.id === selectedSubtitle ? offset : DEFAULT_SUBTITLE_OFFSET;
                applyTrackOffset(track, targetOffset);
            });
        };
        apply();
        element.addEventListener('load', apply, true);
        element.textTracks.addEventListener('change', apply);
        element.textTracks.addEventListener('addtrack', apply);
        return () => {
            element.removeEventListener('load', apply, true);
            element.textTracks.removeEventListener('change', apply);
            element.textTracks.removeEventListener('addtrack', apply);
        };
    }, [video, selectedSubtitle, offset]);

    const step = useCallback((direction: 1 | -1): number => {
        const trackId = selectedRef.current;
        if (trackId === null) {
            return DEFAULT_SUBTITLE_OFFSET;
        }
        const next = stepSubtitleOffset(offsetRef.current, direction);
        offsetRef.current = next;
        setState({ trackId, value: next });
        return next;
    }, []);

    const reset = useCallback((): void => {
        offsetRef.current = DEFAULT_SUBTITLE_OFFSET;
        setState({ trackId: selectedRef.current, value: DEFAULT_SUBTITLE_OFFSET });
    }, []);

    return { offset, step, reset };
}
