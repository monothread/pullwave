import { RANGE_END_MARGIN, atRangeEnd, mediaTimeOf, outsideRange, rangeEndMargin, rangeLength, timeInRange, type PlaybackRange } from '@renderer/components/playbackRange';

const PART: PlaybackRange = { start: 20, end: 50 };
const SHORT_PART: PlaybackRange = { start: 1.0, end: 1.02 };

describe('RANGE_END_MARGIN', () => {
    it('counts the last twentieth of a second as the end', () => {
        expect(RANGE_END_MARGIN).toBe(0.05);
    });
});

describe('rangeEndMargin', () => {
    it('caps the margin at a tenth of the length for millisecond cuts', () => {
        expect(rangeEndMargin(PART)).toBe(0.05);
        expect(rangeEndMargin({ start: 1, end: 1.5 })).toBe(0.05);
        expect(rangeEndMargin(SHORT_PART)).toBeCloseTo(0.002, 6);
        expect(rangeEndMargin({ start: 1, end: 1 })).toBe(0);
        expect(rangeEndMargin({ start: 2, end: 1 })).toBe(0);
    });
});

describe('rangeLength', () => {
    it.each([
        [{ start: 20, end: 50 }, 30],
        [{ start: 0, end: 0.5 }, 0.5],
        [{ start: 10, end: 10 }, 0],
        [{ start: 10, end: 5 }, 0]
    ])('measures %j as %s', (range, length) => {
        expect(rangeLength(range)).toBe(length);
    });
});

describe('timeInRange', () => {
    it.each([
        [20, 0],
        [35, 15],
        [50, 30],
        [5, 0],
        [90, 30]
    ])('shows the time %s of the media as %s of the part', (time, shown) => {
        expect(timeInRange(time, PART)).toBe(shown);
    });
});

describe('mediaTimeOf', () => {
    it.each([
        [0, 20],
        [12, 32],
        [30, 50],
        [-4, 20],
        [45, 50]
    ])('takes the point %s of the part to the time %s of the media', (point, time) => {
        expect(mediaTimeOf(point, PART)).toBe(time);
    });
});

describe('atRangeEnd', () => {
    it.each([
        [49.9, false],
        [49.96, true],
        [50, true],
        [80, true],
        [20, false]
    ])('says whether %s is at the end of the part: %s', (time, end) => {
        expect(atRangeEnd(time, PART)).toBe(end);
    });

    it('keeps a short millisecond part playable until its proportional end margin', () => {
        expect(atRangeEnd(1.0, SHORT_PART)).toBe(false);
        expect(atRangeEnd(1.015, SHORT_PART)).toBe(false);
        expect(atRangeEnd(1.017, SHORT_PART)).toBe(false);
        expect(atRangeEnd(1.019, SHORT_PART)).toBe(true);
    });
});

describe('outsideRange', () => {
    it.each([
        [0, true],
        [19.94, true],
        [19.96, false],
        [20, false],
        [35, false],
        [49.96, true],
        [60, true]
    ])('says whether %s is outside the part: %s', (time, outside) => {
        expect(outsideRange(time, PART)).toBe(outside);
    });

    it('does not treat the start of a short millisecond part as outside the range', () => {
        expect(outsideRange(1.0, SHORT_PART)).toBe(false);
        expect(outsideRange(1.01, SHORT_PART)).toBe(false);
        expect(outsideRange(0.997, SHORT_PART)).toBe(true);
        expect(outsideRange(0.999, SHORT_PART)).toBe(false);
        expect(outsideRange(1.019, SHORT_PART)).toBe(true);
    });
});
