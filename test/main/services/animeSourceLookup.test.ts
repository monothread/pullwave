import { MAX_SEARCH_RESULTS, type AniRunResult, type AnimeSearchResult } from '@shared/anime';
import { findInSource, type SourceSearch } from '@main/services/animeSourceLookup';
import { makeAnime } from '../../helpers/animeFixtures';

const NARUTO: AnimeSearchResult = { index: 3, title: 'Naruto', sourceId: '20:a:20' };

function done(...value: AnimeSearchResult[]): AniRunResult<AnimeSearchResult[]> {
    return { status: 'done', value };
}

function searching(answers: Record<string, AniRunResult<AnimeSearchResult[]>>) {
    return vi.fn<SourceSearch>(async (query) => {
        return answers[query] ?? { status: 'error', error: { code: 'NO_RESULTS', raw: 'No results found!' } };
    });
}

describe('findInSource', () => {
    const anime = makeAnime([], { title: 'Naruto', query: 'naru', searchIndex: 0 });

    it('reads the whole search it was saved with, and stops there when the anime is in it', async () => {
        const search = searching({ naru: done({ index: 1, title: 'Other' }, NARUTO) });
        expect(await findInSource(anime, null, search)).toEqual({ status: 'done', value: { query: 'naru', result: NARUTO } });
        expect(search.mock.calls).toEqual([['naru', MAX_SEARCH_RESULTS]]);
    });

    it('reads only up to its place when that is known', async () => {
        const search = searching({ naru: done(NARUTO) });
        await findInSource({ ...anime, searchIndex: 3 }, null, search);
        expect(search.mock.calls).toEqual([['naru', 3]]);
    });

    it.each([
        ['finds nothing', undefined],
        ['does not list it', done({ index: 1, title: 'Other' })]
    ])('searches for its title when the search it was saved with %s', async (_case, first) => {
        const search = searching({ ...(first === undefined ? {} : { naru: first }), Naruto: done(NARUTO) });
        expect(await findInSource({ ...anime, searchIndex: 2 }, null, search)).toEqual({ status: 'done', value: { query: 'Naruto', result: NARUTO } });
        expect(search.mock.calls).toEqual([['naru', 2], ['Naruto', MAX_SEARCH_RESULTS]]);
    });

    it('does not search twice for the same words, and says when it is not there', async () => {
        const search = searching({});
        expect(await findInSource({ ...anime, query: 'Naruto' }, null, search)).toEqual({ status: 'done', value: null });
        expect(search).toHaveBeenCalledTimes(1);
    });

    it.each<AniRunResult<AnimeSearchResult[]>>([{ status: 'cancelled' }, { status: 'error', error: { code: 'BLOCKED', raw: 'Blocked by cloudflare.' } }])('stops at a search that could not be made: %j', async (answer) => {
        const search = searching({ naru: answer });
        expect(await findInSource(anime, null, search)).toEqual(answer);
        expect(search).toHaveBeenCalledTimes(1);
    });

    it('knows it by its id in AniList when the source calls it something else', async () => {
        const renamed: AnimeSearchResult = { index: 1, title: 'A Certain Dark Item', sourceId: '186742:x:1' };
        const item = makeAnime([], { title: 'Toaru Anbu no ITEM', query: 'item', searchIndex: 0 });
        expect(await findInSource(item, 186742, searching({ item: done(renamed) }))).toEqual({ status: 'done', value: { query: 'item', result: renamed } });
        expect(await findInSource(item, 18674, searching({ item: done(renamed) }))).toEqual({ status: 'done', value: null });
    });
});
