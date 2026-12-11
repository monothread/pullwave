import { SPEECH_PROVIDERS, type LlmCompletionResult, type LlmError } from '@shared/llm';
import { errorOf, failureOf, type LlmFetch } from './llmProviders';
import { formatVttTime } from './vttCues';

const AUDIO_TYPE = 'audio/mp3';
const PAUSE_BREAK_SECONDS = 0.7;
const MAX_CUE_SECONDS = 6;
const MIN_CUE_SECONDS = 1;
const LEAD_SECONDS = 0.2;
const WORD_BASE_SECONDS = 0.5;
const LATIN_PACE: WritingPace = { maxCueChars: 48, spokenSecondsPerChar: 0.15, readingSecondsPerChar: 0.06 };
const CJK_PACE: WritingPace = { maxCueChars: 24, spokenSecondsPerChar: 0.35, readingSecondsPerChar: 0.15 };
const WORD_BEGINNING = /^[\u3040-\u30ff\u4e00-\u9fff]$/;
const WORD_ENDING = /^[\u3040-\u30ff\u4e00-\u9fff][、。！？…,.!?]*$/;
const UNSPACED_CHARACTER = /[\u3000-\u9fff\uff00-\uffef]/;
const CJK_CHARACTER = /[\u3000-\u9fff\uff00-\uffef\uac00-\ud7af]/;
const SENTENCE_END = /[.!?。！？…]+[」』】”’"')\]]*$/;
const ABBREVIATION = /^(?:mr|mrs|ms|dr|dra|sr|sra|jr|st|prof)\.$/i;
const NO_LEADING_SPACE = /^[.,!?;:)\]}、。！？…」』】'”’]/;
const UNFINISHED_STATUSES: readonly string[] = ['failed', 'incomplete', 'cancelled', 'in_progress', 'requires_action'];
const DURATION_SECONDS = /^(\d+(?:\.\d+)?)s$/i;
const PLAIN_NUMBER = /^\d+(?:\.\d+)?$/;
const TIMESTAMP_MM_SS = /^(\d{1,2}):([0-5]\d)(?:\.(\d{1,3}))?$/;
const TIMESTAMP_HH_MM_SS = /^(\d{1,2}):([0-5]\d):([0-5]\d)(?:\.(\d{1,3}))?$/;

const BCP47_BY_CODE: Readonly<Record<string, string>> = {
    ja: 'ja-JP',
    en: 'en-US',
    zh: 'zh-CN',
    ko: 'ko-KR',
    es: 'es-ES',
    pt: 'pt-BR',
    fr: 'fr-FR',
    de: 'de-DE',
    it: 'it-IT',
    ru: 'ru-RU',
    ar: 'ar-EG',
    tr: 'tr-TR',
    id: 'id-ID'
};

export interface GeminiTranscribeRequest {
    baseUrl: string;
    model: string;
    token: string;
    languageCode: string;
    audio: Uint8Array;
    maxSeconds?: number;
    signal?: AbortSignal;
}

export interface WordTiming {
    text: string;
    start: number;
    end: number;
    speaker: string | null;
}

export interface TranscribedCue {
    start: number;
    end: number;
    text: string;
    speaker: string | null;
}

interface WritingPace {
    maxCueChars: number;
    spokenSecondsPerChar: number;
    readingSecondsPerChar: number;
}

export type GeminiTranscribeResult =
    | { ok: true; text: string; speakers: (string | null)[] }
    | { ok: false; error: LlmError };

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asSpeaker(value: unknown): string | null {
    if (typeof value === 'number' && Number.isFinite(value)) {
        return `spk_${String(value)}`;
    }
    if (typeof value !== 'string') {
        return null;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
}

export function bcp47LanguageOf(languageCode: string): string {
    const normalized = languageCode.trim().toLowerCase();
    return BCP47_BY_CODE[normalized] ?? languageCode.trim();
}

function fractionSecondsOf(fraction: string | undefined): number {
    return fraction === undefined ? 0 : Number(fraction.padEnd(3, '0')) / 1000;
}

function parseTimestamp(value: string): number | null {
    const shortMatch = TIMESTAMP_MM_SS.exec(value);
    if (shortMatch !== null) {
        return Number(shortMatch[1]) * 60 + Number(shortMatch[2]) + fractionSecondsOf(shortMatch[3]);
    }
    const longMatch = TIMESTAMP_HH_MM_SS.exec(value);
    if (longMatch !== null) {
        return Number(longMatch[1]) * 3600 + Number(longMatch[2]) * 60 + Number(longMatch[3]) + fractionSecondsOf(longMatch[4]);
    }
    return null;
}

export function parseOffsetSeconds(value: unknown): number | null {
    if (typeof value === 'number') {
        return Number.isFinite(value) && value >= 0 ? value : null;
    }
    if (typeof value !== 'string') {
        return null;
    }
    const trimmed = value.trim();
    const durationMatch = DURATION_SECONDS.exec(trimmed);
    if (durationMatch !== null) {
        return Number(durationMatch[1]);
    }
    if (PLAIN_NUMBER.test(trimmed)) {
        return Number(trimmed);
    }
    return parseTimestamp(trimmed);
}

function wordFromRecord(record: Record<string, unknown>, maxSeconds?: number): WordTiming | 'dropped' | null {
    if (typeof record.type === 'string' && record.type !== 'word_info' && record.type !== 'word') {
        return null;
    }
    const rawText = typeof record.text === 'string' ? record.text : typeof record.word === 'string' ? record.word : null;
    if (rawText === null) {
        return null;
    }
    const text = rawText.trim();
    if (text.length === 0) {
        return null;
    }
    const start = parseOffsetSeconds(record.start_offset ?? record.startOffset ?? record.start_time ?? record.startTime ?? record.start);
    const rawEnd = parseOffsetSeconds(record.end_offset ?? record.endOffset ?? record.end_time ?? record.endTime ?? record.end);
    if (start === null || rawEnd === null) {
        return null;
    }
    if (maxSeconds !== undefined && start >= maxSeconds) {
        return 'dropped';
    }
    const clampedEnd = maxSeconds !== undefined ? Math.min(rawEnd, maxSeconds) : rawEnd;
    const end = clampedEnd > start ? clampedEnd : start + 0.05;
    const speaker = asSpeaker(record.speaker ?? record.speaker_label ?? record.speakerLabel ?? record.speaker_tag ?? record.speakerTag);
    return { text, start, end, speaker };
}

function recordsOf(value: unknown): Record<string, unknown>[] {
    return Array.isArray(value) ? value.filter(isRecord) : [];
}

function contentsOf(holders: readonly Record<string, unknown>[]): Record<string, unknown>[] {
    return holders.flatMap((holder) => {
        return recordsOf(holder.content);
    });
}

function textHoldersOf(body: Record<string, unknown>): Record<string, unknown>[][] {
    const outputs = recordsOf(body.outputs);
    return [[body], outputs, contentsOf(outputs), contentsOf(recordsOf(body.steps))];
}

function wordListsOf(body: Record<string, unknown>): Record<string, unknown>[][] {
    return textHoldersOf(body).flatMap((holders) => {
        return ['word_info', 'annotations'].map((key) => {
            return holders.flatMap((holder) => {
                return recordsOf(holder[key]);
            });
        });
    });
}

function isNonEmptyText(value: unknown): boolean {
    return typeof value === 'string' && value.trim().length > 0;
}

function hasOutputText(body: Record<string, unknown>): boolean {
    return (
        isNonEmptyText(body.output_text) ||
        textHoldersOf(body).some((holders) => {
            return holders.some((holder) => {
                return isNonEmptyText(holder.text);
            });
        })
    );
}

function isUnfinished(body: Record<string, unknown>): boolean {
    return typeof body.status === 'string' && UNFINISHED_STATUSES.includes(body.status.toLowerCase());
}

function isInteractionResponse(body: Record<string, unknown>): boolean {
    return (
        typeof body.status === 'string' ||
        typeof body.output_text === 'string' ||
        Array.isArray(body.outputs) ||
        Array.isArray(body.steps) ||
        Array.isArray(body.annotations) ||
        Array.isArray(body.word_info)
    );
}

export function extractWordsFromInteraction(body: unknown, maxSeconds?: number): WordTiming[] | null {
    if (!isRecord(body) || !isInteractionResponse(body) || isUnfinished(body)) {
        return null;
    }
    const words: WordTiming[] = [];
    let droppedOutOfBounds = false;
    for (const list of wordListsOf(body)) {
        for (const item of list) {
            const parsed = wordFromRecord(item, maxSeconds);
            if (parsed === 'dropped') {
                droppedOutOfBounds = true;
            } else if (parsed !== null) {
                words.push(parsed);
            }
        }
        if (words.length > 0) {
            break;
        }
    }
    if (words.length === 0) {
        return droppedOutOfBounds || hasOutputText(body) ? null : [];
    }
    return words.sort((first, second) => {
        return first.start - second.start;
    });
}

function appendToken(existing: string, next: string): string {
    if (existing.length === 0) {
        return next;
    }
    const lastChar = existing.at(-1) ?? '';
    const firstChar = next.at(0) ?? '';
    if (UNSPACED_CHARACTER.test(lastChar) || UNSPACED_CHARACTER.test(firstChar) || NO_LEADING_SPACE.test(next)) {
        return `${existing}${next}`;
    }
    return `${existing} ${next}`;
}

function paceOf(text: string): WritingPace {
    return CJK_CHARACTER.test(text) ? CJK_PACE : LATIN_PACE;
}

function longestSecondsOf(text: string): number {
    return WORD_BASE_SECONDS + text.length * paceOf(text).spokenSecondsPerChar;
}

function withPlausibleEnd(word: WordTiming): WordTiming {
    return { ...word, end: Math.min(word.end, word.start + longestSecondsOf(word.text)) };
}

function continuesStretchedWord(word: WordTiming, previous: WordTiming): boolean {
    return (
        previous.speaker === word.speaker &&
        WORD_BEGINNING.test(previous.text) &&
        WORD_ENDING.test(word.text) &&
        previous.end - previous.start > longestSecondsOf(previous.text) &&
        word.start - previous.end < PAUSE_BREAK_SECONDS
    );
}

function joinStretchedWords(words: readonly WordTiming[]): WordTiming[] {
    const joined: WordTiming[] = [];
    for (const word of words) {
        const previous = joined.at(-1);
        if (previous !== undefined && continuesStretchedWord(word, previous)) {
            joined[joined.length - 1] = { ...previous, text: `${previous.text}${word.text}`, end: word.end };
        } else {
            joined.push(word);
        }
    }
    return joined;
}

function endsSentence(text: string): boolean {
    return SENTENCE_END.test(text) && !ABBREVIATION.test(text);
}

function startsPhrase(word: WordTiming, previous: WordTiming): boolean {
    return previous.speaker !== word.speaker || word.start - previous.end >= PAUSE_BREAK_SECONDS || endsSentence(previous.text);
}

function phrasesOf(words: readonly WordTiming[]): WordTiming[][] {
    const phrases: WordTiming[][] = [];
    let phrase: WordTiming[] = [];
    for (const word of words) {
        const previous = phrase.at(-1);
        if (previous === undefined || startsPhrase(word, previous)) {
            phrase = [];
            phrases.push(phrase);
        }
        phrase.push(word);
    }
    return phrases;
}

function cueOf(first: WordTiming, rest: readonly WordTiming[]): TranscribedCue {
    const cue: TranscribedCue = { ...first };
    for (const word of rest) {
        cue.text = appendToken(cue.text, word.text);
        cue.end = Math.max(cue.end, word.end);
    }
    return cue;
}

function isTooLong(cue: TranscribedCue): boolean {
    return cue.text.length > paceOf(cue.text).maxCueChars || cue.end - cue.start > MAX_CUE_SECONDS;
}

function middleOf(words: readonly WordTiming[]): number {
    const half = words.reduce((total, word) => {
        return total + word.text.length;
    }, 0) / 2;
    let before = 0;
    let middle = 0;
    for (const { text } of words) {
        if (before + text.length / 2 > half) {
            break;
        }
        before += text.length;
        middle += 1;
    }
    return middle;
}

function cuesOfPhrase(words: readonly WordTiming[]): TranscribedCue[] {
    const [first, ...rest] = words;
    if (first === undefined) {
        return [];
    }
    const cue = cueOf(first, rest);
    if (rest.length === 0 || !isTooLong(cue)) {
        return [cue];
    }
    const middle = middleOf(words);
    return [...cuesOfPhrase(words.slice(0, middle)), ...cuesOfPhrase(words.slice(middle))];
}

function latestEndsOf(starts: readonly number[], maxSeconds: number): number[] {
    const ends: number[] = [];
    let latestEnd = maxSeconds;
    for (let index = starts.length - 1; index >= 0; index -= 1) {
        const start = starts[index] as number;
        const nextStart = starts[index + 1];
        if (nextStart !== undefined && nextStart > start) {
            latestEnd = nextStart;
        }
        ends[index] = latestEnd;
    }
    return ends;
}

function withReadableTimes(cues: readonly TranscribedCue[], maxSeconds: number): TranscribedCue[] {
    const starts = cues.map((cue) => {
        return Math.max(0, cue.start - LEAD_SECONDS);
    });
    const latestEnds = latestEndsOf(starts, maxSeconds);
    return cues.map((cue, index) => {
        const start = starts[index] as number;
        const readingSeconds = Math.max(MIN_CUE_SECONDS, cue.text.length * paceOf(cue.text).readingSecondsPerChar);
        return { ...cue, start, end: Math.min(Math.max(cue.end, start + readingSeconds), latestEnds[index] as number) };
    });
}

export function groupWordsIntoCues(words: readonly WordTiming[], maxSeconds: number = Number.POSITIVE_INFINITY): TranscribedCue[] {
    return withReadableTimes(phrasesOf(joinStretchedWords(words).map(withPlausibleEnd)).flatMap(cuesOfPhrase), maxSeconds);
}

export function transcribedCuesToVtt(cues: readonly TranscribedCue[]): string {
    const blocks = cues.map((cue) => {
        return `${formatVttTime(cue.start)} --> ${formatVttTime(cue.end)}\n${cue.text}\n`;
    });
    return ['WEBVTT\n', ...blocks].join('\n');
}

export async function transcribeWithGeminiTranscribe(request: GeminiTranscribeRequest, fetchImpl: LlmFetch = fetch): Promise<GeminiTranscribeResult> {
    const base = (request.baseUrl.length > 0 ? request.baseUrl : SPEECH_PROVIDERS.gemini.defaultBaseUrl).replace(/\/+$/, '');
    try {
        const response = await fetchImpl(`${base}/interactions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': request.token },
            body: JSON.stringify({
                model: request.model,
                input: [
                    {
                        type: 'audio',
                        mime_type: AUDIO_TYPE,
                        data: Buffer.from(request.audio).toString('base64')
                    }
                ],
                generation_config: {
                    transcription_config: {
                        language_codes: [bcp47LanguageOf(request.languageCode)],
                        mode: {
                            type: 'verbatim',
                            diarization_mode: 'speaker',
                            timestamp_granularities: ['word']
                        }
                    }
                }
            }),
            signal: request.signal
        });
        const text = await response.text();
        if (!response.ok) {
            return { ok: false, error: failureOf(response, text, request.token) };
        }
        let body: unknown = null;
        try {
            body = JSON.parse(text) as unknown;
        } catch {
            body = null;
        }
        const words = extractWordsFromInteraction(body, request.maxSeconds);
        if (words === null) {
            return { ok: false, error: errorOf('BAD_RESPONSE', `The answer does not contain word timestamps: ${text}`, request.token) };
        }
        const cues = groupWordsIntoCues(words, request.maxSeconds);
        return {
            ok: true,
            text: transcribedCuesToVtt(cues),
            speakers: cues.map((cue) => {
                return cue.speaker;
            })
        };
    } catch (error) {
        if (request.signal?.aborted === true) {
            return { ok: false, error: { code: 'CANCELLED', raw: 'The subtitle was cancelled.' } };
        }
        return { ok: false, error: errorOf('NETWORK', error instanceof Error ? error.message : String(error), request.token) };
    }
}

export type SpeechCompletionResult = (Extract<LlmCompletionResult, { ok: true }> & { speakers?: readonly (string | null)[] }) | Extract<LlmCompletionResult, { ok: false }>;
