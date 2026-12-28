import {
    generatePlanOf,
    SPEECH_PART_SECONDS,
    TRANSCRIPTION_LANGUAGE_CODES,
    type SubtitleGenerateEstimateResponse,
    type SubtitleGeneratePlan,
    type SubtitleGenerateResponse,
    type SubtitleGenerateSetupGap,
    type SubtitleGenerateSetupRequest,
    type SubtitleGenerationPhase,
    type TranscriptionLanguage,
    type TranslationLanguage
} from '@shared/anime';
import type { LlmCompletionResult, SpeechTranslatesTo } from '@shared/llm';
import { characterNamesOf, nativeCharacterNamesOf, type AnimeSubtitleContext } from './animeSubtitleContext';
import { AUDIO_BYTES_PER_SECOND, decodeSpeechAudio, defaultAudioFiles, extractAudioParts, extractAudioPieces, probeAudio, type AudioFiles, type ExtractedAudioPart, type FfmpegRunner } from './audioExtractor';
import type { SpeechCompletionResult } from './geminiTranscribe';
import type { SpeechTask } from './speechProviders';
import { cutTimesOf, findSpeech, loudnessOf, pcmSeconds, piecesOf, type SpeechPiece } from './speechSegmenter';
import { alignReferenceCues, cleanCueText, cleanTranscribedCues, findReferenceSubtitle, isCjkLanguage } from './subtitleCleanup';
import { defaultSubtitleFileSystem, generatedSubtitlePath, listSubtitleFiles, type SubtitleFileSystem } from './subtitleFiles';
import { proofreadCues } from './subtitleProofreader';
import type { LlmAccess } from './subtitleTranslation';
import { defaultSleep, MAX_RATE_LIMIT_WAITS, translateTexts, waitSecondsOf, type TranslatedBatches } from './subtitleTranslator';
import { formatVttTime, parseVtt, serializeVtt, shiftCues, type VttCue } from './vttCues';

export const PIECE_STREAMS = 6;
export const CONTEXT_PIECES = 2;
const MAX_WHISPER_PROMPT_CHARS = 240;
const MAX_BAD_RESPONSE_RETRIES = 1;

export interface SpeechInput {
    task: SpeechTask;
    audio: Uint8Array;
    fileName: string;
    languageCode: string;
    durationSeconds?: number;
    prompt?: string;
    signal?: AbortSignal;
}

export type SpeechAccess =
    | { ok: true; translatesTo: SpeechTranslatesTo; cutsAtPauses: boolean; partSeconds?: number; ask: (input: SpeechInput) => Promise<SpeechCompletionResult> }
    | { ok: false; reason: 'no-token' | 'no-model' | 'no-address' };

export interface SubtitleGenerationDependencies {
    speech: () => SpeechAccess;
    translation: () => LlmAccess;
    proofread?: () => LlmAccess;
    ffmpeg: FfmpegRunner;
    audio?: AudioFiles;
    files?: SubtitleFileSystem;
    sleep?: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
    batches?: TranslatedBatches;
    resolveSeriesContext?: (signal?: AbortSignal) => Promise<AnimeSubtitleContext | null>;
}

export interface GenerationRequest {
    audioLanguage: TranscriptionLanguage;
    language: TranslationLanguage;
    title: string | null;
    seriesContext?: AnimeSubtitleContext | null;
    proofread?: boolean;
}

export interface GenerationProgressExtra {
    phase: SubtitleGenerationPhase;
    plan: SubtitleGeneratePlan;
    proofread?: boolean;
    proofreadFailed?: boolean;
    sentBytes?: number;
    totalBytes?: number;
}

export type GenerationProgress = (done: number, total: number, extra: GenerationProgressExtra) => void;

function isAborted(signal?: AbortSignal): boolean {
    return signal?.aborted === true;
}

const TRANSLATION_FAILURES: Record<'no-token' | 'no-model' | 'no-address', SubtitleGenerateSetupGap> = {
    'no-token': 'no-translation-token',
    'no-model': 'no-translation-model',
    'no-address': 'no-translation-address'
};

type FailedRequest = Extract<LlmCompletionResult, { ok: false }>;

const CANCELLED_ERROR: FailedRequest = { ok: false, error: { code: 'CANCELLED', raw: 'The subtitle was cancelled.' } };

type SpeechPieces = { ok: true; pieces: SpeechPiece[] } | { ok: false; reason: 'no-audio' | 'extract-failed' };

async function speechPiecesOf(videoPath: string, directory: string, ffmpeg: FfmpegRunner, audio: AudioFiles, signal?: AbortSignal): Promise<SpeechPieces> {
    const decoded = await decodeSpeechAudio(videoPath, directory, ffmpeg, audio, signal);
    if (!decoded.ok) {
        return decoded;
    }
    return { ok: true, pieces: piecesOf(findSpeech(loudnessOf(decoded.pcm)), pcmSeconds(decoded.pcm)) };
}

export async function estimateSubtitleGeneration(
    videoPath: string,
    ffmpeg: FfmpegRunner,
    options: { cutsAtPauses: boolean; partSeconds?: number; audio?: AudioFiles } = { cutsAtPauses: false }
): Promise<SubtitleGenerateEstimateResponse> {
    const probe = await probeAudio(videoPath, ffmpeg);
    if (!probe.ok) {
        return { ok: false, reason: probe.reason };
    }
    const approxBytes = Math.round(probe.seconds * AUDIO_BYTES_PER_SECOND);
    if (!options.cutsAtPauses) {
        const partSeconds = options.partSeconds ?? SPEECH_PART_SECONDS;
        return { ok: true, seconds: probe.seconds, parts: Math.max(1, Math.ceil(probe.seconds / partSeconds)), approxBytes };
    }
    const audio = options.audio ?? defaultAudioFiles;
    const directory = audio.makeDirectory();
    try {
        const found = await speechPiecesOf(videoPath, directory, ffmpeg, audio);
        return found.ok ? { ok: true, seconds: probe.seconds, parts: found.pieces.length, approxBytes } : { ok: false, reason: found.reason };
    } finally {
        audio.remove(directory);
    }
}

async function askPart(input: Omit<SpeechInput, 'signal'>, access: Extract<SpeechAccess, { ok: true }>, dependencies: SubtitleGenerationDependencies, signal?: AbortSignal): Promise<SpeechCompletionResult> {
    const sleep = dependencies.sleep ?? defaultSleep;
    const onlyTranscribesParts = access.translatesTo === 'none' && !access.cutsAtPauses;
    let waits = 0;
    let badResponses = 0;
    for (;;) {
        if (isAborted(signal)) {
            return CANCELLED_ERROR;
        }
        const result = await access.ask({ ...input, signal });
        if (result.ok) {
            return result;
        }
        if (result.error.code === 'RATE_LIMITED' && waits < MAX_RATE_LIMIT_WAITS) {
            waits += 1;
            await sleep(waitSecondsOf(result.error) * 1000, signal);
            continue;
        }
        if (onlyTranscribesParts && result.error.code === 'BAD_RESPONSE' && badResponses < MAX_BAD_RESPONSE_RETRIES) {
            badResponses += 1;
            continue;
        }
        return result;
    }
}

type PartsResult =
    | { ok: true; cues: VttCue[]; speakers?: (string | null)[] }
    | { ok: false; response: SubtitleGenerateResponse; refused: boolean };

interface SendContext {
    task: SpeechTask;
    audioLanguage: TranscriptionLanguage;
    title: string | null;
    seriesContext: () => AnimeSubtitleContext | null;
    access: Extract<SpeechAccess, { ok: true }>;
    dependencies: SubtitleGenerationDependencies;
    audio: AudioFiles;
    report: (done: number, total: number, sentBytes: number) => void;
    signal?: AbortSignal;
}

function responseOf(result: FailedRequest): SubtitleGenerateResponse {
    return result.error.code === 'CANCELLED' ? { ok: false, reason: 'cancelled' } : { ok: false, reason: 'failed', error: result.error };
}

function inputOf(context: SendContext, audio: Uint8Array, fileName: string): Omit<SpeechInput, 'signal'> {
    return {
        task: context.task,
        audio,
        fileName,
        languageCode: TRANSCRIPTION_LANGUAGE_CODES[context.audioLanguage]
    };
}

function clampTitleAndNames(seriesTitle: string, names: readonly string[], limit: number): string {
    const trimmedTitle = seriesTitle.trim();
    if (trimmedTitle.length > limit) {
        return trimmedTitle.slice(0, limit).trimEnd();
    }
    if (names.length === 0) {
        return trimmedTitle;
    }
    let result = trimmedTitle;
    let count = 0;
    for (const rawName of names) {
        const name = rawName.trim();
        if (name.length === 0) {
            continue;
        }
        const separator = result.length === 0 ? '' : count === 0 ? ': ' : ', ';
        const next = `${result}${separator}${name}`;
        if (next.length > limit) {
            break;
        }
        result = next;
        count += 1;
    }
    return result;
}

function promptHeaderOf(title: string | null, seriesContext: AnimeSubtitleContext | null | undefined, audioLanguage?: TranscriptionLanguage): string {
    const useNative = audioLanguage !== undefined && isCjkLanguage(audioLanguage) && seriesContext !== undefined && seriesContext !== null;
    const names =
        seriesContext !== undefined && seriesContext !== null
            ? useNative
                ? nativeCharacterNamesOf(seriesContext)
                : characterNamesOf(seriesContext)
            : [];
    const seriesTitle = useNative ? (seriesContext.nativeTitle ?? seriesContext.title ?? title ?? '') : (seriesContext?.title ?? title ?? '');
    return clampTitleAndNames(seriesTitle, names, MAX_WHISPER_PROMPT_CHARS);
}

export function whisperPromptOf(title: string | null, seriesContext?: AnimeSubtitleContext | null, audioLanguage?: TranscriptionLanguage): string {
    return promptHeaderOf(title, seriesContext, audioLanguage);
}

function scopedSpeakersOf(rawSpeakers: readonly (string | null)[] | undefined, cueCount: number, partIndex: number, totalParts: number): (string | null)[] {
    if (rawSpeakers === undefined || rawSpeakers.length !== cueCount) {
        return Array.from({ length: cueCount }, () => {
            return null;
        });
    }
    return rawSpeakers.map((speaker) => {
        if (speaker === null || speaker.length === 0) {
            return null;
        }
        return totalParts > 1 ? `p${partIndex + 1}_${speaker}` : speaker;
    });
}

async function sendParts(parts: readonly ExtractedAudioPart[], context: SendContext): Promise<PartsResult> {
    const cues: VttCue[] = [];
    const speakers: (string | null)[] = [];
    let hasSpeakers = false;
    let sentBytes = 0;
    context.report(0, parts.length, 0);
    for (const [index, part] of parts.entries()) {
        const baseInput: Omit<SpeechInput, 'signal'> = {
            ...inputOf(context, context.audio.read(part.path), `part-${index}.mp3`),
            durationSeconds: part.durationSeconds
        };
        const prompt = context.access.translatesTo === 'english' ? whisperPromptOf(context.title, context.seriesContext(), context.audioLanguage) : '';
        const input = prompt.length > 0 ? { ...baseInput, prompt } : baseInput;
        const result = await askPart(input, context.access, context.dependencies, context.signal);
        if (!result.ok) {
            return { ok: false, response: responseOf(result), refused: index === 0 && result.error.code === 'BAD_RESPONSE' };
        }
        const partCues = parseVtt(result.text).cues;
        cues.push(...shiftCues(partCues, part.startSeconds));
        const partSpeakers = scopedSpeakersOf(result.speakers, partCues.length, index, parts.length);
        if (
            partSpeakers.some((speaker) => {
                return speaker !== null;
            })
        ) {
            hasSpeakers = true;
        }
        speakers.push(...partSpeakers);
        sentBytes += context.audio.size(part.path);
        context.report(index + 1, parts.length, sentBytes);
    }
    return hasSpeakers ? { ok: true, cues, speakers } : { ok: true, cues };
}

function isNotEmpty(text: string): boolean {
    return text.length > 0;
}

export function piecePromptOf(title: string | null, previous: readonly string[], seriesContext?: AnimeSubtitleContext | null, audioLanguage?: TranscriptionLanguage): string {
    const header = promptHeaderOf(title, seriesContext, audioLanguage);
    const kept = previous.filter(isNotEmpty);
    if (kept.length === 0) {
        return header;
    }
    const chosen: string[] = [];
    const baseLength = header.length > 0 ? header.length + 1 : 0;
    let total = baseLength;
    for (let index = kept.length - 1; index >= 0; index -= 1) {
        const line = kept[index] as string;
        const extra = chosen.length === 0 ? line.length : line.length + 1;
        if (total + extra > MAX_WHISPER_PROMPT_CHARS) {
            break;
        }
        chosen.unshift(line);
        total += extra;
    }
    return [header, chosen.join(' ')].filter(isNotEmpty).join('\n');
}

function cuesOfPieces(pieces: readonly SpeechPiece[], texts: readonly string[]): VttCue[] {
    return pieces.flatMap((piece, index) => {
        const text = texts[index] ?? '';
        return text.length === 0 ? [] : [{ id: null, timing: `${formatVttTime(piece.start)} --> ${formatVttTime(piece.end)}`, text }];
    });
}

async function sendPieces(pieces: readonly SpeechPiece[], paths: readonly string[], context: SendContext): Promise<PartsResult> {
    const texts = paths.map(() => {
        return '';
    });
    const stop = new AbortController();
    const signal = context.signal === undefined ? stop.signal : AbortSignal.any([context.signal, stop.signal]);
    const stretch = Math.ceil(paths.length / PIECE_STREAMS);
    let failure = null as FailedRequest | null;
    let done = 0;
    let sentBytes = 0;
    context.report(0, paths.length, 0);
    const runStream = async (first: number): Promise<void> => {
        for (let index = first; index < Math.min(paths.length, first + stretch) && failure === null; index += 1) {
            const path = paths[index] as string;
            const previous = texts.slice(Math.max(first, index - CONTEXT_PIECES), index);
            const input = {
                ...inputOf(context, context.audio.read(path), `piece-${index}.mp3`),
                prompt: piecePromptOf(context.title, previous, context.seriesContext(), context.audioLanguage)
            };
            const result = await askPart(input, context.access, context.dependencies, signal);
            if (!result.ok) {
                failure ??= result;
                stop.abort();
                return;
            }
            texts[index] = result.text.trim();
            done += 1;
            sentBytes += context.audio.size(path);
            context.report(done, paths.length, sentBytes);
        }
    };
    const firsts = Array.from({ length: Math.ceil(paths.length / stretch) }, (_unused, stream) => {
        return stream * stretch;
    });
    await Promise.all(firsts.map(runStream));
    if (failure !== null) {
        return { ok: false, response: responseOf(failure), refused: false };
    }
    return { ok: true, cues: cuesOfPieces(pieces, texts) };
}

type Translated = { ok: true; cues: VttCue[] } | { ok: false; response: SubtitleGenerateResponse };

function cleanTranscribedWithSpeakers(
    cues: readonly VttCue[],
    speakers: readonly (string | null)[] | undefined,
    language: TranscriptionLanguage
): { cues: VttCue[]; speakers?: (string | null)[] } {
    if (speakers === undefined) {
        return { cues: cleanTranscribedCues(cues, language) };
    }
    const cjk = isCjkLanguage(language);
    const keptCues: VttCue[] = [];
    const keptSpeakers: (string | null)[] = [];
    for (let index = 0; index < cues.length; index += 1) {
        const cue = cues[index] as VttCue;
        const text = cleanCueText(cue.text, cjk);
        if (text.length === 0) {
            continue;
        }
        keptCues.push({ ...cue, text });
        keptSpeakers.push(speakers[index] ?? null);
    }
    return { cues: keptCues, speakers: keptSpeakers };
}

async function translateCues(
    cues: readonly VttCue[],
    speakers: readonly (string | null)[] | undefined,
    request: GenerationRequest,
    seriesContext: AnimeSubtitleContext | null,
    translation: Extract<LlmAccess, { ok: true }>,
    dependencies: SubtitleGenerationDependencies,
    report: (done: number, total: number) => void,
    signal?: AbortSignal
): Promise<Translated> {
    const result = await translateTexts(
        cues.map((cue) => {
            return cue.text;
        }),
        request.language,
        {
            complete: (system, user) => {
                return translation.ask(system, user, signal);
            },
            sleep: dependencies.sleep,
            signal,
            onProgress: report,
            batches: dependencies.batches
        },
        { title: request.title },
        seriesContext,
        {
            audioLanguage: request.audioLanguage,
            ...(speakers !== undefined ? { speakers } : {})
        }
    );
    if (!result.ok) {
        return { ok: false, response: result.error.code === 'CANCELLED' ? { ok: false, reason: 'cancelled' } : { ok: false, reason: 'failed', error: result.error } };
    }
    return {
        ok: true,
        cues: cues.map((cue, index) => {
            return { ...cue, text: result.texts[index] as string };
        })
    };
}

type Access = { ok: true; speech: Extract<SpeechAccess, { ok: true }>; translation: LlmAccess | null } | { ok: false; reason: SubtitleGenerateSetupGap };

export type GenerationSetupDependencies = Pick<SubtitleGenerationDependencies, 'speech' | 'translation'>;

function accessFor(request: SubtitleGenerateSetupRequest, dependencies: GenerationSetupDependencies): Access & { plan: SubtitleGeneratePlan } {
    const speech = dependencies.speech();
    if (!speech.ok) {
        return { ok: false, reason: speech.reason, plan: 'transcribe' };
    }
    const plan = generatePlanOf(request.audioLanguage, request.language, speech.translatesTo);
    if (plan !== 'transcribe-translate') {
        return { ok: true, speech, translation: null, plan };
    }
    const translation = dependencies.translation();
    return translation.ok ? { ok: true, speech, translation, plan } : { ok: false, reason: TRANSLATION_FAILURES[translation.reason], plan };
}

export function generationSetupGap(request: SubtitleGenerateSetupRequest, dependencies: GenerationSetupDependencies): SubtitleGenerateSetupGap | null {
    const access = accessFor(request, dependencies);
    return access.ok ? null : access.reason;
}

type Transcribed =
    | { ok: true; cues: VttCue[]; speakers?: (string | null)[]; plan: SubtitleGeneratePlan; translation: LlmAccess | null }
    | { ok: false; response: SubtitleGenerateResponse };

interface TranscribeContext {
    videoPath: string;
    directory: string;
    request: GenerationRequest;
    seriesContext: Promise<AnimeSubtitleContext | null>;
    resolvedSeriesContext: () => AnimeSubtitleContext | null;
    access: Extract<Access, { ok: true }>;
    plan: SubtitleGeneratePlan;
    proofreadActive: boolean;
    dependencies: SubtitleGenerationDependencies;
    audio: AudioFiles;
    onProgress: GenerationProgress;
    signal?: AbortSignal;
}

function totalBytesOf(paths: readonly string[], audio: AudioFiles): number {
    return paths.reduce((total, path) => {
        return total + audio.size(path);
    }, 0);
}

function sendContextOf(context: TranscribeContext, task: SpeechTask, plan: () => SubtitleGeneratePlan, totalBytes: number): SendContext {
    return {
        task,
        audioLanguage: context.request.audioLanguage,
        title: context.request.title,
        seriesContext: context.resolvedSeriesContext,
        access: context.access.speech,
        dependencies: context.dependencies,
        audio: context.audio,
        report: (done, total, sentBytes) => {
            const extra: GenerationProgressExtra = {
                phase: 'sending',
                plan: plan(),
                sentBytes,
                totalBytes,
                ...(context.proofreadActive ? { proofread: true } : {})
            };
            context.onProgress(done, total, extra);
        },
        signal: context.signal
    };
}

async function transcribeInParts(context: TranscribeContext): Promise<Transcribed> {
    const { audio, signal } = context;
    const partSeconds = context.access.speech.partSeconds ?? SPEECH_PART_SECONDS;
    const parts = await extractAudioParts(context.videoPath, context.directory, context.dependencies.ffmpeg, audio, signal, partSeconds);
    if (isAborted(signal)) {
        return { ok: false, response: { ok: false, reason: 'cancelled' } };
    }
    if (!parts.ok) {
        return { ok: false, response: { ok: false, reason: parts.reason } };
    }
    let plan = context.plan;
    const totalBytes = totalBytesOf(
        parts.parts.map((part) => {
            return part.path;
        }),
        audio
    );
    const send = (task: SpeechTask): Promise<PartsResult> => {
        return sendParts(
            parts.parts,
            sendContextOf(
                context,
                task,
                () => {
                    return plan;
                },
                totalBytes
            )
        );
    };
    let translation = context.access.translation;
    let sent = await send(plan === 'direct' ? 'translate' : 'transcribe');
    if (!sent.ok && plan === 'direct' && sent.refused) {
        const fallback = context.dependencies.translation();
        if (!fallback.ok) {
            return { ok: false, response: { ok: false, reason: TRANSLATION_FAILURES[fallback.reason] } };
        }
        translation = fallback;
        plan = 'transcribe-translate';
        sent = await send('transcribe');
    }
    return sent.ok ? { ok: true, cues: sent.cues, ...(sent.speakers !== undefined ? { speakers: sent.speakers } : {}), plan, translation } : { ok: false, response: sent.response };
}

async function transcribeAtPauses(context: TranscribeContext): Promise<Transcribed> {
    const { audio, signal } = context;
    const found = await speechPiecesOf(context.videoPath, context.directory, context.dependencies.ffmpeg, audio, signal);
    if (isAborted(signal)) {
        return { ok: false, response: { ok: false, reason: 'cancelled' } };
    }
    if (!found.ok) {
        return { ok: false, response: { ok: false, reason: found.reason } };
    }
    if (found.pieces.length === 0) {
        return { ok: false, response: { ok: false, reason: 'no-speech' } };
    }
    const extracted = await extractAudioPieces(context.videoPath, context.directory, cutTimesOf(found.pieces), context.dependencies.ffmpeg, audio, signal);
    if (isAborted(signal)) {
        return { ok: false, response: { ok: false, reason: 'cancelled' } };
    }
    if (!extracted.ok) {
        return { ok: false, response: { ok: false, reason: extracted.reason } };
    }
    if (extracted.paths.length > 0) {
        await context.seriesContext;
        if (isAborted(signal)) {
            return { ok: false, response: { ok: false, reason: 'cancelled' } };
        }
    }
    const plan = context.plan;
    const sendContext = sendContextOf(
        context,
        'transcribe',
        () => {
            return plan;
        },
        totalBytesOf(extracted.paths, audio)
    );
    const sent = await sendPieces(found.pieces, extracted.paths, sendContext);
    return sent.ok ? { ok: true, cues: sent.cues, plan, translation: context.access.translation } : { ok: false, response: sent.response };
}

function saveSubtitle(videoPath: string, language: TranslationLanguage, cues: VttCue[], files: SubtitleFileSystem): SubtitleGenerateResponse {
    const target = generatedSubtitlePath(videoPath, language);
    try {
        files.write(target, serializeVtt({ preamble: 'WEBVTT', cues }));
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
        generated: saved.track
    };
}

export async function generateEpisodeSubtitle(
    videoPath: string,
    request: GenerationRequest,
    dependencies: SubtitleGenerationDependencies,
    onProgress: GenerationProgress,
    signal?: AbortSignal
): Promise<SubtitleGenerateResponse> {
    const files = dependencies.files ?? defaultSubtitleFileSystem;
    const audio = dependencies.audio ?? defaultAudioFiles;
    const access = accessFor(request, dependencies);
    if (!access.ok) {
        return { ok: false, reason: access.reason };
    }
    if (isAborted(signal)) {
        return { ok: false, reason: 'cancelled' };
    }
    const directory = audio.makeDirectory();
    try {
        let settledSeriesContext: AnimeSubtitleContext | null = request.seriesContext ?? null;
        const seriesContext =
            request.seriesContext !== undefined
                ? Promise.resolve(request.seriesContext)
                : dependencies.resolveSeriesContext === undefined
                    ? Promise.resolve(null)
                    : dependencies
                          .resolveSeriesContext(signal)
                          .then((resolved) => {
                              settledSeriesContext = resolved;
                              return resolved;
                          })
                          .catch(() => {
                              return null;
                          });
        const proofreadAccess = access.plan === 'transcribe' && request.proofread === true ? dependencies.proofread?.() : undefined;
        const proofreadActive = proofreadAccess?.ok === true;
        let proofreadFailed = access.plan === 'transcribe' && request.proofread === true && !proofreadActive;
        onProgress(0, 1, proofreadActive ? { phase: 'extracting', plan: access.plan, proofread: true } : { phase: 'extracting', plan: access.plan });
        const context: TranscribeContext = {
            videoPath,
            directory,
            request,
            seriesContext,
            resolvedSeriesContext: () => {
                return settledSeriesContext;
            },
            access,
            plan: access.plan,
            proofreadActive,
            dependencies,
            audio,
            onProgress,
            signal
        };
        const transcribed = access.speech.cutsAtPauses ? await transcribeAtPauses(context) : await transcribeInParts(context);
        if (!transcribed.ok) {
            return transcribed.response;
        }
        if (transcribed.cues.length === 0) {
            return { ok: false, reason: 'no-speech' };
        }
        const { plan, translation } = transcribed;
        let cues = transcribed.cues;
        if (plan === 'transcribe-translate' && translation?.ok === true) {
            const cleaned = cleanTranscribedWithSpeakers(cues, transcribed.speakers, request.audioLanguage);
            cues = cleaned.cues;
            if (cues.length === 0) {
                return { ok: false, reason: 'no-speech' };
            }
            const resolvedContext = await seriesContext;
            if (isAborted(signal)) {
                return { ok: false, reason: 'cancelled' };
            }
            onProgress(0, cues.length, { phase: 'translating', plan });
            const translated = await translateCues(
                cues,
                cleaned.speakers,
                request,
                resolvedContext,
                translation,
                dependencies,
                (done, total) => {
                    onProgress(done, total, { phase: 'translating', plan });
                },
                signal
            );
            if (!translated.ok) {
                return translated.response;
            }
            cues = translated.cues;
        }
        if (plan === 'transcribe') {
            cues = cleanTranscribedCues(cues, request.audioLanguage);
            if (cues.length === 0) {
                return { ok: false, reason: 'no-speech' };
            }
            if (proofreadAccess?.ok === true) {
                const resolvedContext = await seriesContext;
                if (isAborted(signal)) {
                    return { ok: false, reason: 'cancelled' };
                }
                const reference = findReferenceSubtitle(videoPath, request.language, files);
                const alignedReferences = reference === null ? undefined : alignReferenceCues(cues, reference.cues);
                onProgress(0, cues.length, { phase: 'proofreading', plan, proofread: true });
                const proofread = await proofreadCues(
                    cues.map((cue) => {
                        return cue.text;
                    }),
                    {
                        audioLanguage: request.audioLanguage,
                        seriesTitle: request.title,
                        seriesContext: resolvedContext,
                        referenceLabel: reference?.label ?? null,
                        references: alignedReferences
                    },
                    {
                        complete: (system, user) => {
                            return proofreadAccess.ask(system, user, signal);
                        },
                        sleep: dependencies.sleep,
                        signal,
                        onProgress: (done, total) => {
                            onProgress(done, total, { phase: 'proofreading', plan, proofread: true });
                        },
                        batches: dependencies.batches
                    }
                );
                if (!proofread.ok && proofread.error.code === 'CANCELLED') {
                    return { ok: false, reason: 'cancelled' };
                }
                if (proofread.ok) {
                    const updated = cues.map((cue, index) => {
                        return { ...cue, text: proofread.texts[index] as string };
                    });
                    const cleanedAfter = cleanTranscribedCues(updated, request.audioLanguage);
                    if (cleanedAfter.length > 0) {
                        cues = cleanedAfter;
                    }
                } else {
                    proofreadFailed = true;
                }
            }
        }
        const savingExtra: GenerationProgressExtra = {
            phase: 'saving',
            plan,
            ...(proofreadActive ? { proofread: true } : {}),
            ...(proofreadActive && proofreadFailed ? { proofreadFailed: true } : {})
        };
        onProgress(0, 1, savingExtra);
        const saved = saveSubtitle(videoPath, request.language, cues, files);
        return saved.ok && proofreadFailed ? { ...saved, proofreadFailed: true } : saved;
    } finally {
        audio.remove(directory);
    }
}
