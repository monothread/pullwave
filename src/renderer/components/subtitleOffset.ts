export const DEFAULT_SUBTITLE_OFFSET = 0;
export const SUBTITLE_OFFSET_STEP = 0.1;
export const MIN_SUBTITLE_OFFSET = -60;
export const MAX_SUBTITLE_OFFSET = 60;

const OFFSET_PRECISION = 1 / SUBTITLE_OFFSET_STEP;

export function clampSubtitleOffset(seconds: number): number {
    const bounded = Math.min(MAX_SUBTITLE_OFFSET, Math.max(MIN_SUBTITLE_OFFSET, seconds));
    const clean = Math.round(bounded * OFFSET_PRECISION) / OFFSET_PRECISION;
    return Object.is(clean, -0) ? 0 : clean;
}

export function stepSubtitleOffset(offset: number, direction: 1 | -1): number {
    return clampSubtitleOffset(offset + direction * SUBTITLE_OFFSET_STEP);
}

export function formatSubtitleOffset(seconds: number): string {
    const clean = clampSubtitleOffset(seconds);
    const prefix = clean > 0 ? '+' : '';
    return `${prefix}${clean.toFixed(1)}s`;
}
