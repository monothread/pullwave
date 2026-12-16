export interface FakeTextTrackCue {
    startTime: number;
    endTime: number;
}

export interface FakeActiveCue {
    line: number | 'auto';
    snapToLines: boolean;
}

export interface FakeTextTrack {
    id: string;
    mode: TextTrackMode;
    cues?: FakeTextTrackCue[] | null;
    activeCues?: FakeActiveCue[] | null;
}

export function fakeCue(startTime: number, endTime: number): FakeTextTrackCue {
    return { startTime, endTime };
}

export type FakeTextTrackList = FakeTextTrack[] & Pick<EventTarget, 'addEventListener' | 'removeEventListener' | 'dispatchEvent'>;

export function fakeTextTrackList(tracks: FakeTextTrack[] = []): FakeTextTrackList {
    const target = new EventTarget();
    return Object.assign(tracks, {
        addEventListener: target.addEventListener.bind(target),
        removeEventListener: target.removeEventListener.bind(target),
        dispatchEvent: target.dispatchEvent.bind(target)
    });
}
