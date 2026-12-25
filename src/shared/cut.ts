export type CutMediaKind = 'video' | 'audio';

export interface CutMedia {
    path: string;
    name: string;
    extension: string;
    kind: CutMediaKind;
    durationSeconds: number;
}

export type CutChooseResponse = { ok: true; media: CutMedia } | { ok: false; reason: CutChooseFailure };

export type CutChooseFailure = 'cancelled' | 'unreadable' | 'no-ffmpeg';

export interface CutSegment {
    start: number;
    end: number;
}

export interface CutRequest {
    path: string;
    segments: CutSegment[];
    audioOnly: boolean;
}

export const MAX_CUT_SEGMENTS = 200;

export const CUT_END_TOLERANCE_SECONDS = 0.5;

export function toMilliseconds(seconds: number): number {
    return Math.round(seconds * 1000);
}

export function formatMillisecondsArg(milliseconds: number): string {
    if (!Number.isFinite(milliseconds)) {
        return '0';
    }
    const rounded = Math.round(milliseconds);
    if (rounded === 0) {
        return '0';
    }
    const sign = rounded < 0 ? '-' : '';
    const abs = Math.abs(rounded);
    const whole = Math.floor(abs / 1000);
    const fraction = abs % 1000;
    if (fraction === 0) {
        return `${sign}${String(whole)}`;
    }
    return `${sign}${String(whole)}.${String(fraction).padStart(3, '0').replace(/0+$/, '')}`;
}

export function segmentDurationMs(segment: CutSegment): number {
    return toMilliseconds(segment.end) - toMilliseconds(segment.start);
}

export function normalizeCutSegment(segment: CutSegment): CutSegment {
    return {
        start: toMilliseconds(segment.start) / 1000,
        end: toMilliseconds(segment.end) / 1000
    };
}

export function isValidCutSegment(segment: unknown, durationSeconds: number): segment is CutSegment {
    if (segment === null || typeof segment !== 'object') {
        return false;
    }
    const { start, end } = segment as Partial<CutSegment>;
    if (typeof start !== 'number' || typeof end !== 'number' || !Number.isFinite(start) || !Number.isFinite(end)) {
        return false;
    }
    if (start < 0 || end > durationSeconds + CUT_END_TOLERANCE_SECONDS) {
        return false;
    }
    const clampedEnd = Math.min(end, durationSeconds);
    return toMilliseconds(clampedEnd) > toMilliseconds(start);
}

export type CutSegmentStatus = 'waiting' | 'cutting' | 'done' | 'error' | 'cancelled';

export interface CutSegmentState {
    segment: CutSegment;
    status: CutSegmentStatus;
    percent: number;
    outputPath: string | null;
    error: string | null;
}

export type CutRunStatus = 'running' | 'done' | 'cancelled';

export interface CutRun {
    id: number;
    mediaName: string;
    outputDirectory: string;
    audioOnly: boolean;
    status: CutRunStatus;
    segments: CutSegmentState[];
}

export type CutStartFailure = 'busy' | 'invalid' | 'unreadable' | 'no-ffmpeg' | 'folder';

export type CutStartResponse = { ok: true; run: CutRun } | { ok: false; reason: CutStartFailure };

export const CUT_MEDIA_SCHEME = 'pullwave-cut';

export type CutMediaRoute = 'media' | 'preview' | 'thumbnail';

export interface CutPreviewRequest {
    segment: CutSegment;
    convert: boolean;
}

export type CutPreviewResponse = { ok: true; url: string; start: number; end: number; converted: boolean } | { ok: false; reason: CutPreviewFailure };

export type CutPreviewFailure = 'no-file' | 'invalid' | 'no-ffmpeg' | 'failed' | 'cancelled';

export interface CutApi {
    choose: () => Promise<CutChooseResponse>;
    probe: (path: string) => Promise<CutChooseResponse>;
    pathForFile: (file: File) => string;
    start: (request: CutRequest) => Promise<CutStartResponse>;
    cancel: () => Promise<void>;
    current: () => Promise<CutRun | null>;
    onProgress: (listener: (run: CutRun) => void) => () => void;
    thumbnail: () => Promise<string | null>;
    preview: (request: CutPreviewRequest) => Promise<CutPreviewResponse>;
    clear: () => Promise<void>;
}
