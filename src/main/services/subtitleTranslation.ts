import {
    MAX_SUBTITLE_BYTES,
    type SubtitleEstimateRequest,
    type SubtitleEstimateResponse,
    type SubtitleTranslateRequest,
    type SubtitleTranslateResponse,
    type TranslationLanguage
} from '@shared/anime';
import type { LlmCompletionResult } from '@shared/llm';
import type { AnimeSubtitleContext } from './animeSubtitleContext';
import { defaultSubtitleFileSystem, hasTranslatedSubtitle, listSubtitleFiles, toWebVtt, translatedSubtitlePath, type SubtitleFile, type SubtitleFileSystem } from './subtitleFiles';
import { hasSubtitleIn } from './subtitleLanguage';
import { estimateTranslation, translateTexts, type TranslatedBatches } from './subtitleTranslator';
import { parseVtt, serializeVtt, type ParsedVtt } from './vttCues';

const ENGLISH = /english/i;

export type LlmAccess = { ok: true; ask: (system: string, user: string, signal?: AbortSignal) => Promise<LlmCompletionResult> } | { ok: false; reason: 'no-token' | 'no-model' | 'no-address' };

export interface SubtitleTranslationDependencies {
    llm: () => LlmAccess;
    files?: SubtitleFileSystem;
    sleep?: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
    batches?: TranslatedBatches;
    resolveSeriesContext?: (signal?: AbortSignal) => Promise<AnimeSubtitleContext | null>;
}

type SourceFailure = Extract<SubtitleTranslateResponse, { ok: false; reason: string }>['reason'];
type Source = { ok: true; file: SubtitleFile; parsed: ParsedVtt } | { ok: false; reason: Extract<SourceFailure, 'no-source' | 'unreadable' | 'too-large' | 'empty'> };

function pickSource(files: readonly SubtitleFile[], trackId: string | null): SubtitleFile | null {
    if (trackId !== null) {
        return files.find((file) => {
            return file.track.id === trackId;
        }) ?? null;
    }
    const originals = files.filter((file) => {
        return file.track.kind !== 'translated';
    });
    return originals.find((file) => {
        return ENGLISH.test(file.track.label);
    }) ?? originals.find((file) => {
        return file.track.kind === 'default';
    }) ?? originals[0] ?? null;
}

function readSource(videoPath: string, trackId: string | null, files: SubtitleFileSystem): Source {
    const file = pickSource(listSubtitleFiles(videoPath, files), trackId);
    if (file === null) {
        return { ok: false, reason: 'no-source' };
    }
    const size = files.size(file.path);
    if (size === null) {
        return { ok: false, reason: 'unreadable' };
    }
    if (size > MAX_SUBTITLE_BYTES) {
        return { ok: false, reason: 'too-large' };
    }
    const text = files.read(file.path);
    const vtt = text === null ? null : toWebVtt(text);
    if (vtt === null) {
        return { ok: false, reason: 'unreadable' };
    }
    const parsed = parseVtt(vtt);
    return parsed.cues.length === 0 ? { ok: false, reason: 'empty' } : { ok: true, file, parsed };
}

function textsOf(parsed: ParsedVtt): string[] {
    return parsed.cues.map((cue) => {
        return cue.text;
    });
}

export function estimateSubtitleTranslation(videoPath: string, request: Pick<SubtitleEstimateRequest, 'trackId'>, files: SubtitleFileSystem = defaultSubtitleFileSystem): SubtitleEstimateResponse {
    const source = readSource(videoPath, request.trackId, files);
    if (!source.ok) {
        return { ok: false, reason: source.reason };
    }
    const estimate = estimateTranslation(textsOf(source.parsed));
    return { ok: true, cues: source.parsed.cues.length, batches: estimate.batches, approxTokens: estimate.approxTokens };
}

export type TranslationProgress = (done: number, total: number) => void;

function hasOtherSubtitleIn(videoPath: string, language: TranslationLanguage, files: SubtitleFileSystem): boolean {
    const tracks = listSubtitleFiles(videoPath, files).map((file) => {
        return file.track;
    });
    return hasSubtitleIn(tracks, language);
}

export function canBeTranslated(videoPath: string, language: TranslationLanguage, files: SubtitleFileSystem = defaultSubtitleFileSystem): boolean {
    if (hasTranslatedSubtitle(videoPath, language, files) || hasOtherSubtitleIn(videoPath, language, files)) {
        return false;
    }
    return pickSource(listSubtitleFiles(videoPath, files), null) !== null;
}

function isAborted(signal?: AbortSignal): boolean {
    return signal?.aborted === true;
}

export async function translateEpisodeSubtitle(
    videoPath: string,
    request: Pick<SubtitleTranslateRequest, 'trackId' | 'replace'> & { language: TranslationLanguage; title?: string | null; seriesContext?: AnimeSubtitleContext | null },
    dependencies: SubtitleTranslationDependencies,
    onProgress: TranslationProgress,
    signal?: AbortSignal
): Promise<SubtitleTranslateResponse> {
    const files = dependencies.files ?? defaultSubtitleFileSystem;
    if (request.replace !== true && hasTranslatedSubtitle(videoPath, request.language, files)) {
        return { ok: false, reason: 'exists' };
    }
    const access = dependencies.llm();
    if (!access.ok) {
        return { ok: false, reason: access.reason };
    }
    if (request.replace !== true && hasOtherSubtitleIn(videoPath, request.language, files)) {
        return { ok: false, reason: 'exists' };
    }
    const source = readSource(videoPath, request.trackId, files);
    if (!source.ok) {
        return { ok: false, reason: source.reason };
    }
    if (isAborted(signal)) {
        return { ok: false, reason: 'cancelled' };
    }
    const total = source.parsed.cues.length;
    let reportedInitial = false;
    let seriesContext: AnimeSubtitleContext | null;
    if (request.seriesContext !== undefined) {
        seriesContext = request.seriesContext;
    } else if (dependencies.resolveSeriesContext !== undefined) {
        onProgress(0, total);
        reportedInitial = true;
        seriesContext = await dependencies.resolveSeriesContext(signal).catch(() => {
            return null;
        });
    } else {
        seriesContext = null;
    }
    if (isAborted(signal)) {
        return { ok: false, reason: 'cancelled' };
    }
    const result = await translateTexts(
        textsOf(source.parsed),
        request.language,
        {
            complete: (system, user) => {
                return access.ask(system, user, signal);
            },
            sleep: dependencies.sleep,
            batches: dependencies.batches,
            signal,
            onProgress: (done, count) => {
                if (reportedInitial && done === 0 && count === total) {
                    reportedInitial = false;
                    return;
                }
                onProgress(done, count);
            }
        },
        undefined,
        seriesContext,
        request.title !== undefined && request.title !== null ? { seriesTitle: request.title } : undefined
    );
    if (!result.ok) {
        return result.error.code === 'CANCELLED' ? { ok: false, reason: 'cancelled' } : { ok: false, reason: 'failed', error: result.error };
    }
    const target = translatedSubtitlePath(videoPath, request.language);
    const translated: ParsedVtt = {
        preamble: source.parsed.preamble,
        cues: source.parsed.cues.map((cue, index) => {
            return { ...cue, text: result.texts[index] as string };
        })
    };
    try {
        files.write(target, serializeVtt(translated));
    } catch {
        return { ok: false, reason: 'unreadable' };
    }
    const tracks = listSubtitleFiles(videoPath, files);
    const saved = tracks.find((file) => {
        return file.path === target;
    });
    if (!saved) {
        return { ok: false, reason: 'unreadable' };
    }
    return {
        ok: true,
        tracks: tracks.map((file) => {
            return file.track;
        }),
        translated: saved.track
    };
}
