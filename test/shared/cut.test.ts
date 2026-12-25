import { CUT_END_TOLERANCE_SECONDS, MAX_CUT_SEGMENTS, formatMillisecondsArg, isValidCutSegment, normalizeCutSegment, segmentDurationMs, toMilliseconds } from '@shared/cut';

describe('cut constants', () => {
    it('sets the segment limit and end rounding tolerance', () => {
        expect(MAX_CUT_SEGMENTS).toBe(200);
        expect(CUT_END_TOLERANCE_SECONDS).toBe(0.5);
    });
});

describe('toMilliseconds', () => {
    it.each([
        [0, 0],
        [0.001, 1],
        [0.25, 250],
        [1.2344, 1234],
        [1.2346, 1235],
        [59.9996, 60000]
    ])('rounds %s seconds to %s milliseconds', (seconds, expected) => {
        expect(toMilliseconds(seconds)).toBe(expected);
    });
});

describe('formatMillisecondsArg', () => {
    it.each([
        [0, '0'],
        [-0, '0'],
        [1, '0.001'],
        [10, '0.01'],
        [250, '0.25'],
        [999.6, '1'],
        [1000, '1'],
        [1234, '1.234'],
        [60500, '60.5'],
        [-500, '-0.5'],
        [-1000, '-1'],
        [0.4, '0'],
        [-0.4, '0'],
        [Number.NaN, '0'],
        [Number.POSITIVE_INFINITY, '0'],
        [Number.NEGATIVE_INFINITY, '0']
    ])('formats %s milliseconds as %s without scientific notation', (milliseconds, expected) => {
        expect(formatMillisecondsArg(milliseconds)).toBe(expected);
    });
});

describe('segmentDurationMs', () => {
    it('computes the rounded millisecond duration of a segment', () => {
        expect(segmentDurationMs({ start: 1.2344, end: 2.3456 })).toBe(1112);
        expect(segmentDurationMs({ start: 0, end: 0.001 })).toBe(1);
    });
});

describe('normalizeCutSegment', () => {
    it('rounds start and end to exact millisecond boundaries', () => {
        expect(normalizeCutSegment({ start: 1.2344, end: 2.3456 })).toEqual({ start: 1.234, end: 2.346 });
        expect(normalizeCutSegment({ start: 0, end: 0.001 })).toEqual({ start: 0, end: 0.001 });
    });
});

describe('isValidCutSegment', () => {
    it('accepts valid segments including a 1 ms cut and end rounding tolerance', () => {
        expect(isValidCutSegment({ start: 0, end: 0.001 }, 10)).toBe(true);
        expect(isValidCutSegment({ start: 1.0001, end: 1.0009 }, 10)).toBe(true);
        expect(isValidCutSegment({ start: 9.5, end: 10.5 }, 10)).toBe(true);
    });

    it.each([
        ['null', null],
        ['undefined', undefined],
        ['primitive string', 'x'],
        ['primitive number', 42],
        ['empty object', {}],
        ['string start', { start: '1', end: 2 }],
        ['string end', { start: 1, end: '2' }],
        ['NaN start', { start: Number.NaN, end: 2 }],
        ['NaN end', { start: 1, end: Number.NaN }],
        ['Infinity end', { start: 1, end: Number.POSITIVE_INFINITY }],
        ['negative Infinity start', { start: Number.NEGATIVE_INFINITY, end: 2 }],
        ['negative start', { start: -0.001, end: 2 }],
        ['tiny negative start', { start: -0.0001, end: 2 }],
        ['equal start and end', { start: 2, end: 2 }],
        ['end before start', { start: 3, end: 2 }],
        ['sub-millisecond duration that rounds to 0 ms', { start: 1.0001, end: 1.0004 }],
        ['segment that collapses to 0 ms after clamping to duration', { start: 10, end: 10.2 }],
        ['end past tolerance', { start: 1, end: 10.501 }]
    ])('rejects %s', (_what, segment) => {
        expect(isValidCutSegment(segment, 10)).toBe(false);
    });

    it('rejects any cut on a sub-millisecond media duration', () => {
        expect(isValidCutSegment({ start: 0, end: 0.001 }, 0.0004)).toBe(false);
    });
});
