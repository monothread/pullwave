import {
    MAX_SUBTITLE_BYTES,
    type AniError,
    type AniRunResult,
    type AnimeEpisodeRecord,
    type AnimeRecord,
    type AnimeSearchResult,
    type AnimeSubtitleCheckResponse
} from '@shared/anime';
import type { AniStreamOptions } from './aniCliService';
import type { ResolvedSubtitles, SourceSubtitle } from './aniStream';
import { comparableTitle } from './animeSourceMatch';
import { defaultSubtitleFileSystem, listSubtitleFiles, sourceLabelKey, sourceLabelOf, sourceSubtitlePath, sourceSubtitleToWebVtt, type SubtitleFileSystem } from './subtitleFiles';

export interface SubtitleCheckDependencies {
    resolveSubtitles: (request: AniStreamOptions) => Promise<AniRunResult<ResolvedSubtitles>>;
    search: (query: string) => Promise<AniRunResult<AnimeSearchResult[]>>;
    quality: () => string;
    fetchText: (url: string, referer: string | null, origin?: string | null) => Promise<string | null>;
    sourceProvider?: () => string | null;
    updateAnimeSource?: (animeId: number, searchIndex: number, sourceId: string | null, sourceProvider: string | null) => void;
    files?: SubtitleFileSystem;
}

function failed(error: AniError): AnimeSubtitleCheckResponse {
    return { ok: false, reason: 'failed', error };
}

function matchSearchResult(anime: AnimeRecord, results: readonly AnimeSearchResult[]): AnimeSearchResult | undefined {
    const wanted = comparableTitle(anime.title);
    let exactMatch: AnimeSearchResult | undefined;
    let normalizedMatch: AnimeSearchResult | undefined;
    for (const result of results) {
        if (anime.sourceId !== null && result.sourceId === anime.sourceId) {
            return result;
        }
        if (exactMatch === undefined && result.title === anime.title) {
            exactMatch = result;
        }
        if (normalizedMatch === undefined && wanted.length > 0 && comparableTitle(result.title) === wanted) {
            normalizedMatch = result;
        }
    }
    return exactMatch ?? normalizedMatch;
}

async function positionOf(anime: AnimeRecord, dependencies: SubtitleCheckDependencies): Promise<number | AniError> {
    if (anime.searchIndex >= 1) {
        return anime.searchIndex;
    }
    const found = await dependencies.search(anime.query);
    if (found.status === 'error') {
        return found.error;
    }
    const match = found.status === 'done' ? matchSearchResult(anime, found.value) : undefined;
    if (match === undefined) {
        return { code: 'NO_RESULTS', raw: 'The anime was not found in the search.' };
    }
    dependencies.updateAnimeSource?.(anime.id, match.index, match.sourceId ?? null, dependencies.sourceProvider?.() ?? null);
    return match.index;
}

function missingSubtitles(offered: readonly SourceSubtitle[], haveKeys: ReadonlySet<string>): SourceSubtitle[] {
    const seen = new Set(haveKeys);
    return offered.filter((subtitle) => {
        const key = sourceLabelKey(subtitle.label);
        if (seen.has(key)) {
            return false;
        }
        seen.add(key);
        return true;
    });
}

export async function checkSubtitles(
    anime: AnimeRecord,
    episode: AnimeEpisodeRecord,
    dependencies: SubtitleCheckDependencies
): Promise<AnimeSubtitleCheckResponse> {
    const videoPath = episode.filePath;
    if (episode.status !== 'done' || videoPath === null) {
        return { ok: false, reason: 'missing' };
    }
    const files = dependencies.files ?? defaultSubtitleFileSystem;
    const position = await positionOf(anime, dependencies);
    if (typeof position !== 'number') {
        return failed(position);
    }
    const resolved = await dependencies.resolveSubtitles({
        query: anime.query,
        index: position,
        episode: episode.number,
        quality: dependencies.quality()
    });
    if (resolved.status === 'error') {
        return failed(resolved.error);
    }
    if (resolved.status === 'cancelled') {
        return failed({ code: 'UNKNOWN', raw: 'The request was cancelled.' });
    }
    const haveKeys = new Set(
        listSubtitleFiles(videoPath, files)
            .filter((file) => {
                return file.track.kind !== 'imported';
            })
            .map((file) => {
                return sourceLabelKey(file.track.label);
            })
    );
    const missing = missingSubtitles(resolved.value.subtitles, haveKeys);
    const added: string[] = [];
    for (const subtitle of missing) {
        const text =
            resolved.value.origin === undefined
                ? await dependencies.fetchText(subtitle.src, resolved.value.referer)
                : await dependencies.fetchText(subtitle.src, resolved.value.referer, resolved.value.origin);
        const vtt = text === null || Buffer.byteLength(text, 'utf-8') > MAX_SUBTITLE_BYTES ? null : sourceSubtitleToWebVtt(text);
        if (vtt !== null) {
            files.write(sourceSubtitlePath(videoPath, subtitle.label), vtt);
            added.push(sourceLabelOf(subtitle.label));
        }
    }
    if (missing.length > 0 && added.length === 0) {
        return failed({ code: 'NETWORK', raw: 'The subtitles could not be downloaded.' });
    }
    return {
        ok: true,
        added,
        tracks: listSubtitleFiles(videoPath, files).map((file) => {
            return file.track;
        })
    };
}
