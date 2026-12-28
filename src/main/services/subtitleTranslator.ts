import type { TranscriptionLanguage } from '@shared/anime';
import type { LlmCompletionResult, LlmError } from '@shared/llm';
import { formatSeriesContext, type AnimeSubtitleContext } from './animeSubtitleContext';
import { cleanAssEscapes, cleanCueText, foreignLeakageIndicesOf, isCjkLanguage } from './subtitleCleanup';

export const HALVES_FROM_CUES = 60;
export const MAX_BATCH_CUES = 120;
export const MAX_BATCH_CHARACTERS = 9000;
export const PREVIOUS_BATCH_CONTEXT_LINES = 8;
export const MAX_ATTEMPTS = 2;
export const MAX_KEPT_BATCHES = 100;
export const MAX_RATE_LIMIT_WAITS = 4;
export const DEFAULT_RATE_LIMIT_WAIT_SECONDS = 5;
export const MAX_RATE_LIMIT_WAIT_SECONDS = 60;
const CHARACTERS_PER_TOKEN = 4;
const MIN_DUPLICATE_GUARD_LENGTH = 8;
const MIN_CJK_DUPLICATE_GUARD_LENGTH = 4;

interface TranslateInputItem {
    i: number;
    source: string;
}

export interface TranslatedBatches {
    get: (key: string) => string[] | undefined;
    set: (key: string, texts: string[]) => void;
    delete: (key: string) => void;
}

export function createTranslatedBatches(limit: number = MAX_KEPT_BATCHES): TranslatedBatches {
    const kept = new Map<string, string[]>();
    return {
        get: (key) => {
            return kept.get(key);
        },
        set: (key, texts) => {
            kept.delete(key);
            kept.set(key, texts);
            if (kept.size > limit) {
                kept.delete(kept.keys().next().value as string);
            }
        },
        delete: (key) => {
            kept.delete(key);
        }
    };
}

export interface TranslatorDependencies {
    complete: (system: string, user: string) => Promise<LlmCompletionResult>;
    sleep?: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
    signal?: AbortSignal;
    onProgress?: (done: number, total: number) => void;
    batches?: TranslatedBatches;
}

export type TranslateTextsResult = { ok: true; texts: string[] } | { ok: false; error: LlmError };

const CANCELLED: LlmError = { code: 'CANCELLED', raw: 'The translation was cancelled.' };

export interface RecognizedSpeech {
    title: string | null;
}

export interface PreviousTranslatedLine {
    source: string;
    translated: string;
    speaker?: string | null;
}

export interface TranslationPromptOptions {
    seriesTitle?: string | null;
    previousLines?: readonly PreviousTranslatedLine[];
    speakers?: readonly (string | null)[];
    foreignLeakageIndices?: readonly number[];
}

export interface TranslateTextsOptions {
    seriesTitle?: string | null;
    speakers?: readonly (string | null)[];
    audioLanguage?: TranscriptionLanguage;
}

function recognizedSpeechPrompt(recognized: RecognizedSpeech): string {
    const intro = recognized.title === null ? 'The lines were transcribed from the audio of an episode.' : `The lines were transcribed from the audio of the series "${recognized.title}".`;
    return `${intro} They come from automatic speech recognition and may contain mistakes such as homophones, misheard names, wrong kanji, or a sentence split across adjacent lines. Use surrounding lines and the series reference to recover what was actually said before translating.`;
}

function seriesReferencePrompt(seriesContext: AnimeSubtitleContext | null | undefined, recognized: RecognizedSpeech | undefined, seriesTitle: string | null | undefined): string | null {
    if (seriesContext !== undefined && seriesContext !== null) {
        return `Series reference (use these official spellings, character genders, and terminology):\n${formatSeriesContext(seriesContext)}`;
    }
    if (recognized === undefined && seriesTitle !== undefined && seriesTitle !== null && seriesTitle.trim().length > 0) {
        return `Series: ${seriesTitle.trim()}`;
    }
    return null;
}

function previousLinesPrompt(previousLines: readonly PreviousTranslatedLine[] | undefined): string | null {
    if (previousLines === undefined || previousLines.length === 0) {
        return null;
    }
    const formatted = previousLines.map((entry, index) => {
        const tag = entry.speaker !== undefined && entry.speaker !== null && entry.speaker.length > 0 ? `[${entry.speaker}] ` : '';
        return `${index + 1}. ${tag}${JSON.stringify(entry.source)} -> ${JSON.stringify(entry.translated)}`;
    });
    return `Previous translated lines for continuity only (maintain the same character gender, formality, and terminology; do NOT include these lines in your output):\n${formatted.join('\n')}`;
}

function speakerTurnsPrompt(speakers: readonly (string | null)[] | undefined): string | null {
    if (speakers === undefined || speakers.length === 0) {
        return null;
    }
    const hasAny = speakers.some((speaker) => {
        return speaker !== null && speaker.length > 0;
    });
    if (!hasAny) {
        return null;
    }
    const turns = speakers.map((speaker, index) => {
        return `${index + 1}: ${speaker !== null && speaker.length > 0 ? speaker : '?'}`;
    });
    return `Speaker labels for the entries in this batch (1-based index matching the input array; use them to keep each speaker's grammatical gender and voice consistent, and NEVER write speaker labels in the output):\n${turns.join(', ')}`;
}

function leakagePrompt(indices: readonly number[] | undefined): string | null {
    if (indices === undefined || indices.length === 0) {
        return null;
    }
    return `Suspected foreign-language leakage item ids ("i"): ${indices.join(', ')}. Recover the intended spoken phrase using surrounding items before translating.`;
}

export function systemPromptFor(
    language: string,
    recognized?: RecognizedSpeech,
    seriesContext?: AnimeSubtitleContext | null,
    options?: TranslationPromptOptions
): string {
    const sections: string[] = [
        `You are a professional translator of anime subtitles.\nThe user sends a JSON array of objects [{"i": number, "source": string}] representing subtitle lines in chronological order. Translate each "source" into ${language}.`
    ];
    if (recognized !== undefined) {
        sections.push(recognizedSpeechPrompt(recognized));
    }
    const reference = seriesReferencePrompt(seriesContext, recognized, options?.seriesTitle);
    if (reference !== null) {
        sections.push(reference);
    }
    const rules = [
        'Rules:',
        '- Grammatical gender, speaker, and perspective consistency: Pay extreme attention to the grammatical gender of the speaker, the addressee, and anyone referred to (adjectives, participles, pronouns, articles, and greetings). Track who is speaking ("I") and who is being addressed ("you") turn by turn across every line of a scene using the character genders and aliases in the series reference, speaker labels when provided, vocatives, source pronouns, speech styles, and surrounding dialogue. Keep each character\'s grammatical gender and formality consistent across consecutive lines (never flip a speaker\'s gender mid-monologue or mid-scene), and strictly preserve grammatical person and possessive pronouns (never swap first-person vs. second-person possessives such as "my" vs. "your"). Only when gender is genuinely impossible to determine from context, prefer a natural gender-neutral phrasing instead of guessing.',
        '- Dialogue and split sentences: Keep the meaning, tone, and register of spoken dialogue. When a cue has two speakers (such as lines starting with "- "), keep the dashes and keep each speaker\'s gender and voice distinct. When one sentence spans consecutive cues, translate them as one coherent sentence so gender, tense, and syntax agree across the split while keeping the exact same number of entries.',
        '- Subtitle readability: Keep translations natural and concise so they can be read comfortably at spoken pace without adding filler or inflating short lines.',
        '- Names, titles, and honorifics: Keep names of people, places, groups, and techniques consistent in every line. Translate recurring titles, ranks, and forms of address (such as Lady, Sir, Lord, Master, Captain, Hero, Guide) consistently across the entire episode — never mixing a translated form in one line and an untranslated form in another. Keep Japanese honorifics such as -san, -kun, -chan, -sama, -senpai, and -sensei attached to names when present in the source; do not translate or drop them.',
        '- Formatting and output: Strict 1:1 alignment: each output object must correspond ONLY to the exact same input item "i". Keep line breaks (\\n) and any markup tags such as <i>...</i> where they are. Never shift, move, swap, merge, split, duplicate, add, or drop entries between adjacent items, and do not explain anything. Answer with only a JSON array of objects [{"i": number, "text": string}] containing every input "i" exactly once in the same order, with no code fences.'
    ];
    if (isCjkLanguage(language)) {
        rules.push('- Punctuation: use fullwidth punctuation (？, ！) consistently.');
    }
    sections.push(rules.join('\n'));
    const previous = previousLinesPrompt(options?.previousLines);
    if (previous !== null) {
        sections.push(previous);
    }
    const speakers = speakerTurnsPrompt(options?.speakers);
    if (speakers !== null) {
        sections.push(speakers);
    }
    const leakage = leakagePrompt(options?.foreignLeakageIndices);
    if (leakage !== null) {
        sections.push(leakage);
    }
    return sections.join('\n\n');
}

function charactersOf(texts: readonly string[]): number {
    return texts.reduce((total, text) => {
        return total + text.length;
    }, 0);
}

function batchCountOf(texts: readonly string[]): number {
    const least = texts.length >= HALVES_FROM_CUES ? 2 : 1;
    const count = Math.max(least, Math.ceil(texts.length / MAX_BATCH_CUES), Math.ceil(charactersOf(texts) / MAX_BATCH_CHARACTERS));
    return Math.min(count, texts.length);
}

function withinCharacterLimit(group: string[]): string[][] {
    if (group.length <= 1 || charactersOf(group) <= MAX_BATCH_CHARACTERS) {
        return [group];
    }
    const middle = Math.ceil(group.length / 2);
    return [...withinCharacterLimit(group.slice(0, middle)), ...withinCharacterLimit(group.slice(middle))];
}

export function splitIntoBatches(texts: readonly string[]): string[][] {
    if (texts.length === 0) {
        return [];
    }
    const count = batchCountOf(texts);
    const size = Math.floor(texts.length / count);
    const longer = texts.length % count;
    const groups: string[][] = [];
    let start = 0;
    for (let index = 0; index < count; index += 1) {
        const end = start + size + (index < longer ? 1 : 0);
        groups.push(texts.slice(start, end));
        start = end;
    }
    return groups.flatMap(withinCharacterLimit);
}

export interface TranslationEstimate {
    batches: number;
    approxTokens: number;
}

export const PROMPT_TOKENS = Math.ceil(systemPromptFor('Portuguese (Brazil)').length / CHARACTERS_PER_TOKEN);

export function estimateTranslation(texts: readonly string[]): TranslationEstimate {
    const batches = splitIntoBatches(texts).length;
    return { batches, approxTokens: Math.ceil(charactersOf(texts) / CHARACTERS_PER_TOKEN) * 2 + batches * PROMPT_TOKENS };
}

export function withoutEmptyLines(text: string): string {
    return text
        .split(/\r?\n/)
        .filter((line) => {
            return line.trim().length > 0;
        })
        .join('\n');
}

export function comparableLine(text: string): string {
    return text.replace(/[\s、。！？….,!?「」『』()（）]/g, '');
}

export function parseIndexedAnswer(answer: string, expectedCount: number): string[] | null {
    const unfenced = answer.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
    let parsed: unknown;
    try {
        parsed = JSON.parse(unfenced);
    } catch {
        return null;
    }
    if (!Array.isArray(parsed) || parsed.length !== expectedCount) {
        return null;
    }
    const ordered: string[] = [];
    for (let index = 0; index < expectedCount; index += 1) {
        const entry = parsed[index] as unknown;
        if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
            return null;
        }
        const record = entry as Record<string, unknown>;
        if (record.i !== index + 1 || typeof record.text !== 'string') {
            return null;
        }
        ordered.push(withoutEmptyLines(record.text));
    }
    return ordered;
}

function hasIntroducedDuplicate(sources: readonly string[], outputs: readonly string[], cjkTarget: boolean): boolean {
    if (outputs.length < 2) {
        return false;
    }
    const minLength = cjkTarget ? MIN_CJK_DUPLICATE_GUARD_LENGTH : MIN_DUPLICATE_GUARD_LENGTH;
    let prevOut = comparableLine(outputs[0] as string);
    let prevSource = comparableLine(sources[0] as string);
    for (let index = 1; index < outputs.length; index += 1) {
        const out = comparableLine(outputs[index] as string);
        const source = comparableLine(sources[index] as string);
        if (out.length >= minLength && out === prevOut && source !== prevSource) {
            return true;
        }
        prevOut = out;
        prevSource = source;
    }
    return false;
}

function normalizeTranslatedText(text: string, cjkTarget: boolean): string {
    return cjkTarget ? cleanCueText(text, true) : text;
}

export function defaultSleep(milliseconds: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
        const timer = setTimeout(resolve, milliseconds);
        signal?.addEventListener(
            'abort',
            () => {
                clearTimeout(timer);
                resolve();
            },
            { once: true }
        );
    });
}

export function waitSecondsOf(error: LlmError): number {
    return Math.min(MAX_RATE_LIMIT_WAIT_SECONDS, error.retryAfterSeconds ?? DEFAULT_RATE_LIMIT_WAIT_SECONDS);
}

interface Context {
    language: string;
    cjkTarget: boolean;
    recognized?: RecognizedSpeech;
    audioLanguage?: TranscriptionLanguage;
    seriesContext?: AnimeSubtitleContext | null;
    seriesTitle?: string | null;
    dependencies: TranslatorDependencies;
    batches: TranslatedBatches;
    keys: string[];
}

interface BatchSlice {
    texts: string[];
    speakers?: (string | null)[];
    previousLines?: readonly PreviousTranslatedLine[];
}

function payloadOf(cleanedSources: readonly string[]): string {
    const items: TranslateInputItem[] = cleanedSources.map((source, index) => {
        return { i: index + 1, source };
    });
    return JSON.stringify(items);
}

function batchKey(system: string, payload: string): string {
    return `${system}\n${payload}`;
}

function tailContextOf(sources: readonly string[], translated: readonly string[], speakers?: readonly (string | null)[]): PreviousTranslatedLine[] {
    const count = Math.min(PREVIOUS_BATCH_CONTEXT_LINES, sources.length, translated.length);
    const start = sources.length - count;
    const entries: PreviousTranslatedLine[] = [];
    for (let offset = 0; offset < count; offset += 1) {
        const index = start + offset;
        const speaker = speakers?.[index];
        entries.push({
            source: sources[index] as string,
            translated: translated[index] as string,
            ...(speaker !== undefined ? { speaker } : {})
        });
    }
    return entries;
}

function systemForSlice(slice: BatchSlice, cleanedSources: readonly string[], context: Context): string {
    const foreignLeakageIndices =
        context.recognized !== undefined && context.audioLanguage !== undefined
            ? foreignLeakageIndicesOf(cleanedSources, context.audioLanguage)
            : undefined;
    return systemPromptFor(context.language, context.recognized, context.seriesContext, {
        seriesTitle: context.seriesTitle,
        previousLines: slice.previousLines,
        speakers: slice.speakers,
        foreignLeakageIndices
    });
}

async function translateBatch(slice: BatchSlice, context: Context): Promise<TranslateTextsResult> {
    const cleanedSources = slice.texts.map(cleanAssEscapes);
    const system = systemForSlice(slice, cleanedSources, context);
    const payload = payloadOf(cleanedSources);
    const key = batchKey(system, payload);
    const kept = context.batches.get(key);
    if (kept !== undefined) {
        context.keys.push(key);
        return { ok: true, texts: kept };
    }
    const result = await askForBatch(slice, cleanedSources, system, payload, context);
    if (result.ok) {
        context.batches.set(key, result.texts);
        context.keys.push(key);
    }
    return result;
}

async function askForBatch(
    slice: BatchSlice,
    cleanedSources: readonly string[],
    system: string,
    payload: string,
    context: Context
): Promise<TranslateTextsResult> {
    const { dependencies } = context;
    const sleep = dependencies.sleep ?? defaultSleep;
    let rateLimitWaits = 0;
    let attempt = 0;
    while (attempt < MAX_ATTEMPTS) {
        if (dependencies.signal?.aborted === true) {
            return { ok: false, error: CANCELLED };
        }
        const result = await dependencies.complete(system, payload);
        if (!result.ok) {
            if (result.error.code === 'RATE_LIMITED' && rateLimitWaits < MAX_RATE_LIMIT_WAITS) {
                rateLimitWaits += 1;
                await sleep(waitSecondsOf(result.error) * 1000, dependencies.signal);
                continue;
            }
            return { ok: false, error: result.error };
        }
        const answer = parseIndexedAnswer(result.text, slice.texts.length);
        if (answer !== null) {
            const normalized = answer.map((text) => {
                return normalizeTranslatedText(text, context.cjkTarget);
            });
            const hasBlank = normalized.some((text) => {
                return text.length === 0;
            });
            if (!hasBlank && (slice.texts.length === 1 || !hasIntroducedDuplicate(cleanedSources, normalized, context.cjkTarget))) {
                return { ok: true, texts: normalized };
            }
        }
        attempt += 1;
    }
    if (slice.texts.length === 1) {
        return { ok: false, error: { code: 'BAD_RESPONSE', raw: 'The model did not answer with a translation of the line.' } };
    }
    const middle = Math.ceil(slice.texts.length / 2);
    const firstTexts = slice.texts.slice(0, middle);
    const firstSpeakers = slice.speakers?.slice(0, middle);
    const first = await translateBatch({ texts: firstTexts, speakers: firstSpeakers, previousLines: slice.previousLines }, context);
    if (!first.ok) {
        return first;
    }
    const second = await translateBatch(
        {
            texts: slice.texts.slice(middle),
            speakers: slice.speakers?.slice(middle),
            previousLines: tailContextOf(firstTexts, first.texts, firstSpeakers)
        },
        context
    );
    return second.ok ? { ok: true, texts: [...first.texts, ...second.texts] } : second;
}

export async function translateTexts(
    texts: readonly string[],
    language: string,
    dependencies: TranslatorDependencies,
    recognized?: RecognizedSpeech,
    seriesContext?: AnimeSubtitleContext | null,
    options?: TranslateTextsOptions
): Promise<TranslateTextsResult> {
    const positions = texts.flatMap((text, index) => {
        return text.trim().length > 0 ? [index] : [];
    });
    const translated = [...texts];
    const activeTexts = positions.map((position) => {
        return texts[position] as string;
    });
    const activeSpeakers =
        options?.speakers === undefined
            ? undefined
            : positions.map((position) => {
                  return options.speakers?.[position] ?? null;
              });
    const context: Context = {
        language,
        cjkTarget: isCjkLanguage(language),
        recognized,
        audioLanguage: options?.audioLanguage,
        seriesContext,
        seriesTitle: options?.seriesTitle,
        dependencies,
        batches: dependencies.batches ?? createTranslatedBatches(),
        keys: []
    };
    let done = 0;
    let previousLines: PreviousTranslatedLine[] = [];
    dependencies.onProgress?.(0, texts.length);
    for (const batchTexts of splitIntoBatches(activeTexts)) {
        const batchSpeakers = activeSpeakers?.slice(done, done + batchTexts.length);
        const result = await translateBatch(
            {
                texts: batchTexts,
                speakers: batchSpeakers,
                previousLines: previousLines.length > 0 ? previousLines : undefined
            },
            context
        );
        if (!result.ok) {
            return result;
        }
        result.texts.forEach((text, offset) => {
            translated[positions[done + offset] as number] = text;
        });
        previousLines = tailContextOf(batchTexts, result.texts, batchSpeakers);
        done += batchTexts.length;
        dependencies.onProgress?.(texts.length - (positions.length - done), texts.length);
    }
    context.keys.forEach((key) => {
        context.batches.delete(key);
    });
    return { ok: true, texts: translated };
}
