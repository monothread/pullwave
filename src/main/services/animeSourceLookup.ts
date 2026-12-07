import { MAX_SEARCH_RESULTS, type AniRunResult, type AnimeRecord, type AnimeSearchResult } from '@shared/anime';
import { sanitizeQuery } from './aniArgsBuilder';
import { resolveMatchedResult } from './animeSourceMatch';

export type SourceSearch = (query: string, atLeast: number) => Promise<AniRunResult<AnimeSearchResult[]>>;

export interface FoundInSource {
    query: string;
    result: AnimeSearchResult;
}

function isEmptySearch(searched: AniRunResult<AnimeSearchResult[]>): boolean {
    return searched.status === 'error' && searched.error.code === 'NO_RESULTS';
}

export async function findInSource(anime: AnimeRecord, anilistId: number | null, search: SourceSearch): Promise<AniRunResult<FoundInSource | null>> {
    for (const query of new Set([anime.query, sanitizeQuery(anime.title)])) {
        const isPlaceKnown = query === anime.query && anime.searchIndex >= 1;
        const searched = await search(query, isPlaceKnown ? anime.searchIndex : MAX_SEARCH_RESULTS);
        if (searched.status !== 'done' && !isEmptySearch(searched)) {
            return searched;
        }
        const result = searched.status === 'done' ? resolveMatchedResult({ ...anime, anilistId }, searched.value) : null;
        if (result !== null) {
            return { status: 'done', value: { query, result } };
        }
    }
    return { status: 'done', value: null };
}
