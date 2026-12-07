import type { AnimeSearchResult } from '@shared/anime';
import { foldSeries } from '@shared/series';

const BRACKETS = /\s*[([][^)\]]*[)\]]/g;
const NOT_A_LETTER_OR_NUMBER = /[^\p{L}\p{N}]/gu;

export function comparableTitle(title: string): string {
    return foldSeries(title).replace(BRACKETS, '').replace(NOT_A_LETTER_OR_NUMBER, '');
}

const LISTING_NOTE = /\s*[([](?:\d+\s*(?:episodes?|eps?)|sub|dub)[)\]]/gi;
const LAST_MARKS = /[!?'’°.*+☆★♪†]+$/;
const ONE_EXCLAMATION = '!';
const TOLD_APART_BY_MORE_THAN_WORDS = /[()[\]]|!!$|['’°.*+☆★♪†]$/;
const ANILIST_PART = /^(\d+):/;
const NAMED_SOURCE_ID = /^([\p{L}\p{N}-]+)-\d+$/u;

function titleIdentity(title: string): string | null {
    const named = title.replace(LISTING_NOTE, '').trim();
    const letters = foldSeries(named).replace(NOT_A_LETTER_OR_NUMBER, '');
    if (letters.length === 0) {
        return null;
    }
    const marks = LAST_MARKS.exec(named)?.[0].replaceAll('’', "'") ?? '';
    return `${letters} ${marks === ONE_EXCLAMATION ? '' : marks}`;
}

export interface StoredAnimeResult {
    title: string;
    searchIndex: number;
    sourceId?: string | null;
    anilistId?: number | null;
}

export function anilistIdOfSource(sourceId: string): number | null {
    const part = ANILIST_PART.exec(sourceId)?.[1];
    return part === undefined ? null : Number(part);
}

export function isToldByWords(title: string): boolean {
    return !TOLD_APART_BY_MORE_THAN_WORDS.test(title.replace(LISTING_NOTE, '').trim());
}

function trustedAnilistId({ title, anilistId }: StoredAnimeResult): number | null {
    return anilistId !== undefined && anilistId !== null && isToldByWords(title) ? anilistId : null;
}

function byAnilistId(stored: StoredAnimeResult, results: readonly AnimeSearchResult[]): AnimeSearchResult | null {
    const anilistId = trustedAnilistId(stored);
    if (anilistId === null) {
        return null;
    }
    return (
        results.find((result) => {
            return anilistIdOfSource(result.sourceId ?? '') === anilistId;
        }) ?? null
    );
}

function byOldSourceName({ sourceId }: StoredAnimeResult, results: readonly AnimeSearchResult[]): AnimeSearchResult | null {
    const name = NAMED_SOURCE_ID.exec(sourceId ?? '')?.[1];
    if (name === undefined) {
        return null;
    }
    const wanted = titleIdentity(name.replaceAll('-', ' '));
    const same = results.filter((result) => {
        return titleIdentity(result.title) === wanted;
    });
    return same.length === 1 ? (same[0] as AnimeSearchResult) : null;
}

function isPickedByAniCli(stored: StoredAnimeResult, results: readonly AnimeSearchResult[]): boolean {
    return results.length === 1 && results[0]?.unconfirmed === true && stored.searchIndex >= 1;
}

function withoutOtherAnime(stored: StoredAnimeResult, results: readonly AnimeSearchResult[]): readonly AnimeSearchResult[] {
    const anilistId = trustedAnilistId(stored);
    if (anilistId === null) {
        return results;
    }
    return results.filter((result) => {
        return [null, anilistId].includes(anilistIdOfSource(result.sourceId ?? ''));
    });
}

function byKnownIds(stored: StoredAnimeResult, results: readonly AnimeSearchResult[], possible: readonly AnimeSearchResult[]): AnimeSearchResult | null {
    const named = byOldSourceName(stored, results);
    if (named === null) {
        return byAnilistId(stored, possible);
    }
    return possible.includes(named) ? named : null;
}

export function resolveMatchedResult(stored: StoredAnimeResult, results: readonly AnimeSearchResult[]): AnimeSearchResult | null {
    if (isPickedByAniCli(stored, results)) {
        return results[0] as AnimeSearchResult;
    }
    if (stored.sourceId !== undefined && stored.sourceId !== null) {
        const byId = results.find((result) => {
            return result.sourceId === stored.sourceId;
        });
        if (byId !== undefined) {
            return byId;
        }
    }
    const wanted = titleIdentity(stored.title);
    if (wanted === null) {
        return null;
    }
    const possible = withoutOtherAnime(stored, results);
    const same = possible.filter((result) => {
        return titleIdentity(result.title) === wanted;
    });
    const kept = same.find((result) => {
        return result.index === stored.searchIndex;
    });
    if (kept !== undefined) {
        return kept;
    }
    return same.length === 1 ? (same[0] as AnimeSearchResult) : byKnownIds(stored, results, possible);
}

export function resolveResult(stored: StoredAnimeResult, results: readonly AnimeSearchResult[]): number | null {
    return resolveMatchedResult(stored, results)?.index ?? null;
}
