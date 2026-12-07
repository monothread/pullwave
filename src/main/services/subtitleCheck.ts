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

function failed(error: AniError): AnimeSubtitleCheckResponse {
    return { ok: false, reason: 'failed', error };
}

async function placeOf(anime: AnimeRecord, dependencies: SubtitleCheckDependencies): Promise<AniRunResult<Pick<AniStreamOptions, 'query' | 'index'>>> {
    if (anime.searchIndex >= 1) {
        return { status: 'done', value: { query: anime.query, index: anime.searchIndex } };
    }
    const found = await findInSource(anime, dependencies.anilistId?.() ?? null, dependencies.search);
    if (found.status !== 'done') {
        return found;
    }
    if (found.value === null || dependencies.saveSource?.(found.value) === false) {
        return { status: 'error', error: NOT_MATCHED_ERROR };
    }
    return { status: 'done', value: { query: found.value.query, index: found.value.result.index } };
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
    const place = await placeOf(anime, dependencies);
    if (place.status !== 'done') {
        return failed(place.status === 'error' ? place.error : CANCELLED_ERROR);
    }
    const resolved = await dependencies.resolveSubtitles({
        ...place.value,
        episode: episode.number
    });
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
