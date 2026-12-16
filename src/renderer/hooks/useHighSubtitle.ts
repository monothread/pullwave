import { useEffect, useState, type RefObject } from 'react';

const MIDDLE_PERCENT = 50;

function isAtTop({ line, snapToLines }: VTTCue): boolean {
    if (line === 'auto') {
        return false;
    }
    return snapToLines ? line >= 0 : line < MIDDLE_PERCENT;
}

function hasLineAtTop(video: HTMLVideoElement, selectedSubtitle: string | null): boolean {
    const selected = Array.from(video.textTracks).find((track) => {
        return track.id === selectedSubtitle;
    });
    return Array.from(selected?.activeCues ?? []).some((cue) => {
        return isAtTop(cue as VTTCue);
    });
}

export function useHighSubtitle(video: RefObject<HTMLVideoElement | null>, selectedSubtitle: string | null): boolean {
    const [high, setHigh] = useState(false);

    useEffect(() => {
        const element = video.current;
        if (!element) {
            return undefined;
        }
        const update = (): void => {
            setHigh(hasLineAtTop(element, selectedSubtitle));
        };
        update();
        element.addEventListener('cuechange', update, true);
        return () => {
            element.removeEventListener('cuechange', update, true);
        };
    }, [video, selectedSubtitle]);

    return high;
}
