import type { AnimeSearchResult } from '@shared/anime';
import { anilistIdOfSource, comparableTitle, resolveResult } from '@main/services/animeSourceMatch';

describe('comparableTitle', () => {
    it.each([
        ['Dandadan', 'dandadan'],
        ['  DANDADAN  ', 'dandadan'],
        ['Frieren: Beyond Journey\'s End', 'frierenbeyondjourneysend'],
        ['Dandadan (28 episodes)', 'dandadan'],
        ['One Piece (1180 episodes)', 'onepiece'],
        ['Name [Dub]', 'name'],
        ['Pokémon', 'pokemon'],
        ['Re:Zero − Starting Life', 'rezerostartinglife'],
        ['葬送のフリーレン', '葬送のフリーレン'],
        ['', '']
    ])('turns "%s" into "%s"', (title, expected) => {
        expect(comparableTitle(title)).toBe(expected);
    });

    it('gives the same text for a title whose number of episodes changed', () => {
        expect(comparableTitle('One Piece (1180 episodes)')).toBe(comparableTitle('One Piece (1181 episodes)'));
    });
});

describe('resolveResult with the id of the source', () => {
    const TWINS: AnimeSearchResult[] = [
        { index: 1, title: 'Nisekoi: False Love', sourceId: 'nisekoi-false-love-603' },
        { index: 2, title: 'Nisekoi: False Love (season 2)', sourceId: 'nisekoi-false-love-season-2-605' },
        { index: 3, title: 'Nisekoi OVA', sourceId: 'nisekoi-ova-604' }
    ];

    it('finds the anime by its id, wherever it is listed now', () => {
        expect(resolveResult({ title: 'Nisekoi: False Love (season 2)', searchIndex: 1, sourceId: 'nisekoi-false-love-season-2-605' }, TWINS)).toBe(2);
        expect(resolveResult({ title: 'Nisekoi: False Love', searchIndex: 2, sourceId: 'nisekoi-false-love-603' }, TWINS)).toBe(1);
    });

    it('tells apart two anime by the id even when the title says another one, and goes by the exact title without it', () => {
        const without = resolveResult({ title: 'Nisekoi: False Love', searchIndex: 5 }, TWINS);
        expect(without).toBe(1);
        expect(resolveResult({ title: 'Nisekoi: False Love', searchIndex: 5, sourceId: 'nisekoi-false-love-season-2-605' }, TWINS)).toBe(2);
    });

    it('goes on by the title and the place when the id is not listed (any more) or not known', () => {
        expect(resolveResult({ title: 'Nisekoi OVA', searchIndex: 3, sourceId: 'another-id-1' }, TWINS)).toBe(3);
        expect(resolveResult({ title: 'Nisekoi OVA', searchIndex: 3, sourceId: null }, TWINS)).toBe(3);
        expect(resolveResult({ title: 'Nisekoi OVA', searchIndex: 9 }, TWINS)).toBe(3);
    });
});

describe('resolveResult', () => {
    const RESULTS: AnimeSearchResult[] = [
        { index: 1, title: 'One Piece (1180 episodes)' },
        { index: 2, title: 'One Piece Film: Red' },
        { index: 3, title: 'One Piece: Heroines' }
    ];

    it('keeps the place the anime had when its title is still there', () => {
        expect(resolveResult({ title: 'One Piece Film: Red', searchIndex: 2 }, RESULTS)).toBe(2);
    });

    it('keeps the place when only the number of episodes in the title changed', () => {
        expect(resolveResult({ title: 'One Piece (1179 episodes)', searchIndex: 1 }, RESULTS)).toBe(1);
    });

    it('finds the anime at its new place when a new anime was listed before it', () => {
        const results: AnimeSearchResult[] = [{ index: 1, title: 'One Piece Fan Letter' }, ...RESULTS.map((result) => {
            return { index: result.index + 1, title: result.title };
        })];

        expect(resolveResult({ title: 'One Piece Film: Red', searchIndex: 2 }, results)).toBe(3);
    });

    it('finds the anime by its title when its place is not known (0)', () => {
        expect(resolveResult({ title: 'One Piece: Heroines', searchIndex: 0 }, RESULTS)).toBe(3);
    });

    it('does not mind case, accents or punctuation in the title', () => {
        expect(resolveResult({ title: 'ONE PIECE — film red', searchIndex: 1 }, RESULTS)).toBe(2);
    });

    it('gives null when no result has the title', () => {
        expect(resolveResult({ title: 'Naruto', searchIndex: 2 }, RESULTS)).toBeNull();
    });

    it('gives null when there are no results', () => {
        expect(resolveResult({ title: 'Naruto', searchIndex: 1 }, [])).toBeNull();
    });

    it('gives null when the title has no letters or numbers to compare', () => {
        expect(resolveResult({ title: '(12 episodes)', searchIndex: 1 }, RESULTS)).toBeNull();
        expect(resolveResult({ title: '', searchIndex: 1 }, RESULTS)).toBeNull();
    });

    it('gives null when more than one result has the title and none of them is at the place the anime had', () => {
        const results: AnimeSearchResult[] = [
            { index: 1, title: 'Bleach (366 episodes)' },
            { index: 2, title: 'Bleach (13 episodes)' },
            { index: 3, title: 'Bleach: Thousand-Year Blood War' }
        ];

        expect(resolveResult({ title: 'Bleach', searchIndex: 3 }, results)).toBeNull();
    });

    it('keeps the place the anime had when more than one result has the title and one of them is there', () => {
        const results: AnimeSearchResult[] = [
            { index: 1, title: 'Bleach (366 episodes)' },
            { index: 2, title: 'Bleach (13 episodes)' }
        ];

        expect(resolveResult({ title: 'Bleach', searchIndex: 2 }, results)).toBe(2);
    });

    it('does not mind the number of episodes nor the case when there is only one result', () => {
        expect(resolveResult({ title: 'Dandadan (28 episodes)', searchIndex: 4 }, [{ index: 1, title: 'Dandadan' }])).toBe(1);
        expect(resolveResult({ title: 'Dandadan (28 episodes)', searchIndex: 0 }, [{ index: 1, title: 'dandadan' }])).toBe(1);
    });
});

describe('resolveMatchedResult never guesses', () => {
    function listed(...titles: string[]): AnimeSearchResult[] {
        return titles.map((title, position) => {
            return { index: position + 1, title };
        });
    }

    function place(title: string, results: AnimeSearchResult[], searchIndex = 0): number | null {
        return resolveResult({ title, searchIndex }, results);
    }

    it.each([
        ['a lone result of another season', 'Frieren Season 2', ['Frieren']],
        ['a part that is not listed', 'Final Season (Part 2)', ['Final Season', 'Other']],
        ['a remake that says another year', 'Fruits Basket (tv 2019)', ['Fruits Basket', 'Fruits Basket (2019)']],
        ['a season told apart by its last marks', 'Gintama\'', ['Gintama', 'Other']],
        ['a season with one more exclamation mark', 'Working!!!', ['Working!!', 'Other']]
    ])('gives null for %s', (_case, title, titles) => {
        expect(place(title, listed(...titles))).toBeNull();
    });

    it.each([
        ['the year', 'Hunter x Hunter (2011)', ['Hunter x Hunter', 'Hunter x Hunter (2011)'], 2],
        ['brackets around the whole title', '[Oshi No Ko]', ['Other', '[Oshi No Ko]'], 2],
        ['a part, written without its brackets', 'Final Season (Part 2)', ['Final Season', 'Final Season Part 2'], 2],
        ['the same marks at the end', 'K-On!!', ['K-On!', 'K-On!!'], 2],
        ['one exclamation mark more or less', 'Naruto Shippuden', ['Other', 'NARUTO: Shippuden!'], 2]
    ])('finds the title with %s', (_case, title, titles, expected) => {
        expect(place(title, listed(...titles))).toBe(expected);
    });

    it('takes the only result ani-cli picked by itself when the place was known, and compares its name when it was not', () => {
        const picked: AnimeSearchResult[] = [{ index: 1, title: 'cyberpunk', unconfirmed: true }];
        expect(place('Cyberpunk: Edgerunners', picked, 1)).toBe(1);
        expect(place('Cyberpunk: Edgerunners', picked)).toBeNull();
        expect(place('Cyberpunk', picked)).toBe(1);
    });
});

describe('the id of AniList', () => {
    const RESULTS: AnimeSearchResult[] = [{ index: 1, title: 'Renamed', sourceId: '11757:a:1' }, { index: 2, title: 'Other', sourceId: '5:b:2' }];

    it('is read from the id the source gives', () => {
        expect(['186742:x:1', 'naruto-1', ''].map(anilistIdOfSource)).toEqual([186742, null, null]);
    });

    it('is not used for a title that brackets or marks tell apart from another, since it was found without them', () => {
        const titles = ['Sword Art Online: Alicization (Part 2)', 'Gintama\'', 'Gintama.', 'K-On!!', '[Oshi No Ko]'];
        expect(titles.map((title) => {
            return resolveResult({ title, searchIndex: 0, anilistId: 11757 }, RESULTS);
        })).toEqual([null, null, null, null, null]);
        expect(resolveResult({ title: 'Sword Art Online (25 episodes)', searchIndex: 0, anilistId: 11757 }, RESULTS)).toBe(1);
    });

    it('decides between two results with the same title', () => {
        const twins: AnimeSearchResult[] = [{ index: 1, title: 'Dororo', sourceId: '1:a:1' }, { index: 2, title: 'Dororo', sourceId: '2:b:2' }];
        expect(resolveResult({ title: 'Dororo', searchIndex: 0, anilistId: 2 }, twins)).toBe(2);
        expect(resolveResult({ title: 'Dororo', searchIndex: 0 }, twins)).toBeNull();
    });
});

describe('the name inside the id of the old source', () => {
    const FOURTH = 'Classroom of the Elite 4th Season: Second Year, First Semester';
    const RESULTS: AnimeSearchResult[] = [{ index: 1, title: 'Classroom of the Elite', sourceId: '98659:a:1' }, { index: 4, title: FOURTH, sourceId: '180745:b:2' }];
    const STORED = { title: 'Classroom of the Elite IV', searchIndex: 0, sourceId: 'classroom-of-the-elite-4th-season-second-year-first-semester-36' };

    it('finds the anime the new source calls by its whole name', () => {
        expect(resolveResult(STORED, RESULTS)).toBe(4);
        expect(resolveResult({ ...STORED, sourceId: '180745:other:2' }, RESULTS)).toBeNull();
        expect(resolveResult({ ...STORED, sourceId: null }, RESULTS)).toBeNull();
    });

    it('decides nothing when the id of AniList says another one, when two results have the name, or when marks tell them apart', () => {
        expect(resolveResult({ ...STORED, anilistId: 98659 }, RESULTS)).toBeNull();
        expect(resolveResult(STORED, [...RESULTS, { index: 5, title: FOURTH }])).toBeNull();
        expect(resolveResult({ title: 'K-On! Season 2', searchIndex: 0, sourceId: 'k-on-7' }, [{ index: 1, title: 'K-On!!' }, { index: 2, title: 'Other' }])).toBeNull();
    });
});

describe('a result that AniList says is another anime', () => {
    it('is never taken, even with the same title, when the right one is not listed', () => {
        const ova: AnimeSearchResult[] = [{ index: 1, title: 'Nisekoi: OVA', sourceId: '2:a:2' }, { index: 2, title: 'Other' }];
        expect(resolveResult({ title: 'Nisekoi OVA', searchIndex: 0, anilistId: 1 }, ova)).toBeNull();
        expect(resolveResult({ title: 'Nisekoi OVA', searchIndex: 0, anilistId: 2 }, ova)).toBe(1);
        expect(resolveResult({ title: 'Kaguya-sama Season 2', searchIndex: 0, sourceId: 'kaguya-sama-7', anilistId: 112641 }, [{ index: 1, title: 'Kaguya-sama', sourceId: '101921:a:1' }])).toBeNull();
    });
});
