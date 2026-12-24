import type { LibraryAnime } from '@shared/anime';
import type { LibraryManga } from '@shared/manga';
import { foldText, groupLibrary } from '../components/animeText';

export const SEARCH_SUGGESTION_LIMIT = 6;

export type SearchSuggestion =
    | { kind: 'anime'; key: string; title: string; animeId: number }
    | { kind: 'manga'; key: string; title: string; manga: LibraryManga }
    | { kind: 'search-anime'; key: string; query: string }
    | { kind: 'search-manga'; key: string; query: string };

export function searchSuggestions(query: string, anime: readonly LibraryAnime[], manga: readonly LibraryManga[], animeSupported: boolean, mangaSupported: boolean, limit: number = SEARCH_SUGGESTION_LIMIT): SearchSuggestion[] {
    const text = query.trim();
    if (text === '') {
        return [];
    }
    const foldedQuery = foldText(text);
    const found: SearchSuggestion[] = [];
    for (const group of groupLibrary(anime)) {
        if (found.length >= limit) {
            break;
        }
        const first = group.entries[0];
        if (first !== undefined && foldText(group.series).includes(foldedQuery)) {
            found.push({ kind: 'anime', key: `anime-${group.key}`, title: group.series, animeId: first.id });
        }
    }
    for (const entry of manga) {
        if (found.length >= limit) {
            break;
        }
        if (foldText(entry.title).includes(foldedQuery)) {
            found.push({ kind: 'manga', key: `manga-${String(entry.id)}`, title: entry.title, manga: entry });
        }
    }
    const searches: SearchSuggestion[] = [];
    if (animeSupported) {
        searches.push({ kind: 'search-anime', key: 'search-anime', query: text });
    }
    if (mangaSupported) {
        searches.push({ kind: 'search-manga', key: 'search-manga', query: text });
    }
    return [...found, ...searches];
}
