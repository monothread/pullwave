import { cleanSeasonName, cleanSeriesName, foldSeries, isValidSeason, MAX_SEASON, MAX_SEASON_NAME_LENGTH, MAX_SERIES_LENGTH, sameSeries, shiftOrders, suggestSeries, willShiftSeasons } from '@shared/series';

describe('constants', () => {
    it('allows a name of 100 characters and seasons from 1 to 99', () => {
        expect(MAX_SERIES_LENGTH).toBe(100);
        expect(MAX_SEASON).toBe(99);
        expect(MAX_SEASON_NAME_LENGTH).toBe(60);
    });
});

describe('suggestSeries', () => {
    it.each([
        ["Frieren: Beyond Journey's End Season 2", "Frieren: Beyond Journey's End", 2],
        ['Sousou no Frieren 3rd Season', 'Sousou no Frieren', 3],
        ['Sousou no Frieren 2nd Season', 'Sousou no Frieren', 2],
        ['Sousou no Frieren 1st Season', 'Sousou no Frieren', 1],
        ['Sousou no Frieren 11th Season', 'Sousou no Frieren', 11],
        ['Attack on Titan Season 4', 'Attack on Titan', 4],
        ['Attack on Titan - Season 3', 'Attack on Titan', 3],
        ['Re:Zero: Season 2', 'Re:Zero', 2],
        ['Mushoku Tensei Part 2', 'Mushoku Tensei', 2],
        ['Mushoku Tensei Cour 2', 'Mushoku Tensei', 2],
        ['Overlord Second Season', 'Overlord', 2],
        ['Overlord Third Season', 'Overlord', 3],
        ['Overlord Tenth Season', 'Overlord', 10],
        ['Attack on Titan Final Season', 'Attack on Titan', 1],
        ['  Spaced  Season 5  ', 'Spaced', 5],
        ['SEASON NAMES SEASON 2', 'SEASON NAMES', 2]
    ])('suggests "%s" as %s, season %s', (title, series, season) => {
        expect(suggestSeries(title)).toEqual({ series, season });
    });

    it.each([
        ['Bleach', 'Bleach'],
        ['Bleach: Thousand-Year Blood War Arc', 'Bleach: Thousand-Year Blood War Arc'],
        ['Bleach: Thousand-Year Blood War - The Separation', 'Bleach: Thousand-Year Blood War - The Separation'],
        ['Frieren: Beyond Journey\'s End', 'Frieren: Beyond Journey\'s End'],
        ['Sousou no Frieren - Marumaru no Mahou (Mini Anime)', 'Sousou no Frieren - Marumaru no Mahou (Mini Anime)'],
        ['Mob Psycho 100', 'Mob Psycho 100'],
        ['Season 2', 'Season 2'],
        ['', '']
    ])('keeps "%s" as it is, as season 1', (title, series) => {
        expect(suggestSeries(title)).toEqual({ series, season: 1 });
    });

    it('does not take a season number that is out of range', () => {
        expect(suggestSeries('Naruto Season 100')).toEqual({ series: 'Naruto Season 100', season: 1 });
        expect(suggestSeries('Naruto Season 0')).toEqual({ series: 'Naruto Season 0', season: 1 });
    });

    it('does not take a marker from the middle of a title', () => {
        expect(suggestSeries('Season 2 of Something')).toEqual({ series: 'Season 2 of Something', season: 1 });
        expect(suggestSeries('Part 2 Memories')).toEqual({ series: 'Part 2 Memories', season: 1 });
    });
});

describe('foldSeries and sameSeries', () => {
    it('ignores the case, the accents and the spaces', () => {
        expect(foldSeries('  Pokémon   Journeys ')).toBe('pokemon journeys');
        expect(sameSeries('Pokémon', 'POKEMON')).toBe(true);
        expect(sameSeries('Frieren:  Beyond', 'frieren: beyond ')).toBe(true);
    });

    it('tells different series apart', () => {
        expect(sameSeries('Bleach', 'Bleach: Thousand-Year Blood War')).toBe(false);
        expect(sameSeries('', 'a')).toBe(false);
    });
});

describe('cleanSeriesName', () => {
    it('trims and joins the spaces', () => {
        expect(cleanSeriesName('  Frieren   Beyond  ')).toBe('Frieren Beyond');
    });

    it('refuses an empty name and one that is too long, and accepts the longest one', () => {
        expect(cleanSeriesName('   ')).toBeNull();
        expect(cleanSeriesName('')).toBeNull();
        expect(cleanSeriesName('a'.repeat(100))).toBe('a'.repeat(100));
        expect(cleanSeriesName('a'.repeat(101))).toBeNull();
    });
});

describe('isValidSeason', () => {
    it.each([1, 2, 50, 99])('accepts %s', (season) => {
        expect(isValidSeason(season)).toBe(true);
    });

    it.each([0, -1, 100, 1.5, Number.NaN, '2', null, undefined, {}])('refuses %s', (season) => {
        expect(isValidSeason(season)).toBe(false);
    });
});

describe('cleanSeasonName', () => {
    it('trims and joins the spaces', () => {
        expect(cleanSeasonName('  Thousand-Year   Blood War ')).toBe('Thousand-Year Blood War');
    });

    it('is none for an empty name, and refuses one that is too long', () => {
        expect(cleanSeasonName('')).toBeNull();
        expect(cleanSeasonName('   ')).toBeNull();
        expect(cleanSeasonName('a'.repeat(60))).toBe('a'.repeat(60));
        expect(cleanSeasonName('a'.repeat(61))).toBeUndefined();
    });
});

describe('willShiftSeasons', () => {
    it('does not shift when the target order is unused or the list is empty', () => {
        expect(willShiftSeasons([], 1)).toEqual({ shifts: false, overflow: false });
        expect(willShiftSeasons([1, 2], 99)).toEqual({ shifts: false, overflow: false });
        expect(willShiftSeasons([1, 2, 3, 5, 99], 4)).toEqual({ shifts: false, overflow: false });
    });

    it('shifts without overflow when all colliding and following orders stay within MAX_SEASON, including 98 to 99', () => {
        expect(willShiftSeasons([1, 2, 3, 4, 5, 6, 7], 4)).toEqual({ shifts: true, overflow: false });
        expect(willShiftSeasons([98], 98)).toEqual({ shifts: true, overflow: false });
    });

    it('reports overflow when shifting would push an order past MAX_SEASON', () => {
        expect(willShiftSeasons([1, 2, 99], 2)).toEqual({ shifts: true, overflow: true });
        expect(willShiftSeasons([99], 99)).toEqual({ shifts: true, overflow: true });
    });
});

describe('shiftOrders', () => {
    it('shifts matching series entries at or after the target order by 1 when the target is taken, including across gaps', () => {
        const items = [
            { id: 1, series: 'Show', season: 1 },
            { id: 2, series: 'show', season: 3 },
            { id: 3, series: 'SHOW', season: 4 },
            { id: 4, series: 'Show', season: 6 },
            { id: 5, series: 'Other', season: 4 },
            { id: 6, series: 'Show', season: null },
            { id: 7, series: null, season: null }
        ];
        expect(shiftOrders(items, 'Show', 4, 99)).toEqual([
            { id: 1, series: 'Show', season: 1 },
            { id: 2, series: 'show', season: 3 },
            { id: 3, series: 'SHOW', season: 5 },
            { id: 4, series: 'Show', season: 7 },
            { id: 5, series: 'Other', season: 4 },
            { id: 6, series: 'Show', season: null },
            { id: 7, series: null, season: null }
        ]);
    });

    it('never shifts exceptId when moving upward or downward into an occupied order', () => {
        const items = [
            { id: 1, series: 'Show', season: 1 },
            { id: 2, series: 'Show', season: 2 },
            { id: 3, series: 'Show', season: 3 },
            { id: 5, series: 'Show', season: 5 }
        ];
        expect(shiftOrders(items, 'Show', 2, 5)).toEqual([
            { id: 1, series: 'Show', season: 1 },
            { id: 2, series: 'Show', season: 3 },
            { id: 3, series: 'Show', season: 4 },
            { id: 5, series: 'Show', season: 5 }
        ]);
        expect(shiftOrders(items, 'Show', 2, 1)).toEqual([
            { id: 1, series: 'Show', season: 1 },
            { id: 2, series: 'Show', season: 3 },
            { id: 3, series: 'Show', season: 4 },
            { id: 5, series: 'Show', season: 6 }
        ]);
    });

    it('leaves all entries untouched when empty, when the target order is free, only held by exceptId, or would overflow', () => {
        expect(shiftOrders([], 'Show', 1, 1)).toEqual([]);
        const items = [
            { id: 1, series: 'Show', season: 1 },
            { id: 2, series: 'Show', season: 2 },
            { id: 3, series: 'Show', season: 4 }
        ];
        expect(shiftOrders(items, 'Show', 3, 99)).toEqual(items);
        expect(shiftOrders(items, 'Show', 2, 2)).toEqual(items);
        const withMax = [
            { id: 1, series: 'Show', season: 1 },
            { id: 2, series: 'Show', season: 99 }
        ];
        expect(shiftOrders(withMax, 'Show', 1, 99)).toEqual(withMax);
    });
});
