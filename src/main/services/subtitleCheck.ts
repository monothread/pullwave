import {
    MAX_SUBTITLE_BYTES,
    NOT_MATCHED_ERROR,
    type AniError,
    type AniRunResult,
    type AnimeEpisodeRecord,
    type AnimeRecord,
    type AnimeSubtitleCheckResponse
} from '@shared/anime';
import type { AniStreamOptions } from './aniCliService';
import type { ResolvedSubtitles, SourceSubtitle } from './aniStream';
import { findInSource, type FoundInSource, type SourceSearch } from './animeSourceLookup';
import { defaultSubtitleFileSystem, listSubtitleFiles, sourceLabelKey, sourceLabelOf, sourceSubtitlePath, sourceSubtitleToWebVtt, type SubtitleFileSystem } from './subtitleFiles';

export interface SubtitleCheckDependencies {
    resolveSubtitles: (request: AniStreamOptions) => Promise<AniRunResult<ResolvedSubtitles>>;
    search: SourceSearch;
    anilistId?: () => number | null;
    fetchText: (url: string, referer: string | null, origin?: string | null) => Promise<string | null>;
    saveSource?: (found: FoundInSource) => boolean;
    files?: SubtitleFileSystem;
}

const CANCELLED_ERROR: AniError = { code: 'UNKNOWN', raw: 'The request was cancelled.' };

type SourcePlace = Pick<AniStreamOptions, 'query' | 'index' | 'sourceId'>;

function failed(error: AniError): AnimeSubtitleCheckResponse {
    return { ok: false, reason: 'failed', error };
}

function placeIn(query: string, index: number, sourceId: string | null | undefined): SourcePlace {
    return { query, index, ...(sourceId === null || sourceId === undefined ? {} : { sourceId }) };
}

async function findPlace(anime: AnimeRecord, dependencies: SubtitleCheckDependencies): Promise<AniRunResult<SourcePlace>> {
    const found = await findInSource({ ...anime, searchIndex: 0 }, dependencies.anilistId?.() ?? null, dependencies.search);
    if (found.status !== 'done') {
        return found;
    }
    if (found.value === null || dependencies.saveSource?.(found.value) === false) {
        return { status: 'error', error: NOT_MATCHED_ERROR };
    }
    return { status: 'done', value: placeIn(found.value.query, found.value.result.index, found.value.result.sourceId) };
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

async function resolveFromSource(anime: AnimeRecord, episode: string, dependencies: SubtitleCheckDependencies): Promise<AniRunResult<ResolvedSubtitles>> {
    if (anime.searchIndex >= 1) {
        const known = await dependencies.resolveSubtitles({ ...placeIn(anime.query, anime.searchIndex, anime.sourceId), episode });
        if (known.status !== 'error' || known.error.code !== 'NOT_MATCHED') {
            return known;
        }
    }
    const place = await findPlace(anime, dependencies);
    return place.status === 'done' ? dependencies.resolveSubtitles({ ...place.value, episode }) : place;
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
    const resolved = await resolveFromSource(anime, episode.number, dependencies);
    if (resolved.status === 'error') {
        return failed(resolved.error);
    }
    if (resolved.status === 'cancelled') {
        return failed(CANCELLED_ERROR);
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
