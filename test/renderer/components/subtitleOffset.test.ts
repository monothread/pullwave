import {
    clampSubtitleOffset,
    DEFAULT_SUBTITLE_OFFSET,
    formatSubtitleOffset,
    MAX_SUBTITLE_OFFSET,
    MIN_SUBTITLE_OFFSET,
    stepSubtitleOffset,
    SUBTITLE_OFFSET_STEP
} from '@renderer/components/subtitleOffset';

describe('subtitle offset constants', () => {
    it('defines 0.1s steps between -60s and +60s starting at 0', () => {
        expect(DEFAULT_SUBTITLE_OFFSET).toBe(0);
        expect(SUBTITLE_OFFSET_STEP).toBe(0.1);
        expect(MIN_SUBTITLE_OFFSET).toBe(-60);
        expect(MAX_SUBTITLE_OFFSET).toBe(60);
    });
});

describe('clampSubtitleOffset', () => {
    it('keeps values within bounds rounded to tenths without negative zero', () => {
        expect(clampSubtitleOffset(0)).toBe(0);
        expect(Object.is(clampSubtitleOffset(-0), 0)).toBe(true);
        expect(Object.is(clampSubtitleOffset(-0.04), 0)).toBe(true);
        expect(clampSubtitleOffset(0.14)).toBe(0.1);
        expect(clampSubtitleOffset(0.16)).toBe(0.2);
        expect(clampSubtitleOffset(0.1 + 0.2)).toBe(0.3);
        expect(clampSubtitleOffset(-0.1 - 0.2)).toBe(-0.3);
        expect(clampSubtitleOffset(-100)).toBe(-60);
        expect(clampSubtitleOffset(100)).toBe(60);
    });
});

describe('stepSubtitleOffset', () => {
    it('steps earlier and later in 0.1s increments and clamps at the limits', () => {
        expect(stepSubtitleOffset(0, 1)).toBe(0.1);
        expect(stepSubtitleOffset(0, -1)).toBe(-0.1);
        expect(stepSubtitleOffset(0.2, 1)).toBe(0.3);
        expect(stepSubtitleOffset(-0.1, 1)).toBe(0);
        expect(Object.is(stepSubtitleOffset(-0.1, 1), 0)).toBe(true);
        expect(stepSubtitleOffset(60, 1)).toBe(60);
        expect(stepSubtitleOffset(-60, -1)).toBe(-60);
    });
});

describe('formatSubtitleOffset', () => {
    it.each([
        [0, '0.0s'],
        [-0, '0.0s'],
        [0.1, '+0.1s'],
        [1.5, '+1.5s'],
        [-0.1, '-0.1s'],
        [-12.3, '-12.3s'],
        [0.1 + 0.2, '+0.3s'],
        [100, '+60.0s'],
        [-100, '-60.0s']
    ])('formats %s as %s', (seconds, expected) => {
        expect(formatSubtitleOffset(seconds)).toBe(expected);
    });
});
