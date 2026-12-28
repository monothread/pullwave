import type { TranscriptionLanguage } from '@shared/anime';
import type { LlmCompletionResult, LlmError } from '@shared/llm';
import { formatSeriesContext, type AnimeSubtitleContext } from './animeSubtitleContext';
import { isCjkLanguage, isForeignLeakageCue } from './subtitleCleanup';
import {
    createTranslatedBatches,
    defaultSleep,
    MAX_ATTEMPTS,
    MAX_RATE_LIMIT_WAITS,
    PREVIOUS_BATCH_CONTEXT_LINES,
    splitIntoBatches,
    waitSecondsOf,
    type TranslatedBatches
} from './subtitleTranslator';

export interface ProofreadPreviousLine {
    raw: string;
    corrected: string;
}

export interface ProofreadPromptOptions {
    audioLanguage: TranscriptionLanguage;
    seriesTitle?: string | null;
    seriesContext?: AnimeSubtitleContext | null;
    referenceLabel?: string | null;
    references?: readonly (string | null)[];
    previousLines?: readonly ProofreadPreviousLine[];
    foreignLeakageIndices?: readonly number[];
}

export interface ProofreadDependencies {
    complete: (system: string, user: string) => Promise<LlmCompletionResult>;
    sleep?: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
    signal?: AbortSignal;
    onProgress?: (done: number, total: number) => void;
    batches?: TranslatedBatches;
}

export interface ProofreadRequest {
    audioLanguage: TranscriptionLanguage;
    seriesTitle?: string | null;
    seriesContext?: AnimeSubtitleContext | null;
    referenceLabel?: string | null;
    references?: readonly (string | null)[];
}

export type ProofreadResult = { ok: true; texts: string[] } | { ok: false; error: LlmError };

interface ProofreadInputItem {
    i: number;
    raw: string;
    ref?: string;
}

const CANCELLED: LlmError = { code: 'CANCELLED', raw: 'The subtitle proofreading was cancelled.' };
const SHIFT_BISECT_THRESHOLD = 2;

function seriesSectionOf(seriesContext: AnimeSubtitleContext | null | undefined, seriesTitle: string | null | undefined): string | null {
    if (seriesContext !== undefined && seriesContext !== null) {
        return `Series reference (use these official native spellings, titles, character names, and terminology):\n${formatSeriesContext(seriesContext)}`;
    }
    if (seriesTitle !== undefined && seriesTitle !== null && seriesTitle.trim().length > 0) {
        return `Series: ${seriesTitle.trim()}`;
    }
    return null;
}

function previousSectionOf(previousLines: readonly ProofreadPreviousLine[] | undefined): string | null {
    if (previousLines === undefined || previousLines.length === 0) {
        return null;
    }
    const formatted = previousLines.map((entry, index) => {
        return `${index + 1}. ${JSON.stringify(entry.raw)} -> ${JSON.stringify(entry.corrected)}`;
    });
    return `Previous corrected lines for continuity only (keep spellings and terminology consistent; do NOT include these lines in your output):\n${formatted.join('\n')}`;
}

function referenceGuideOf(label: string | null | undefined, references: readonly (string | null)[] | undefined): string | null {
    const hasAny = references?.some((text) => {
        return text !== null && text.trim().length > 0;
    }) === true;
    if (!hasAny) {
        return null;
    }
    const heading = label !== undefined && label !== null && label.trim().length > 0 ? `official ${label.trim()} subtitle` : 'reference subtitle';
    return `Some input items include a "ref" field from the aligned ${heading}. Use "ref" ONLY as a semantic clue to disambiguate misheard words, homophones, proper nouns, and foreign-language leaks for that exact item "i". Never replace item "i" with text belonging to a neighboring line.`;
}

function leakageSectionOf(indices: readonly number[] | undefined): string | null {
    if (indices === undefined || indices.length === 0) {
        return null;
    }
    return `Suspected foreign-language leakage item ids ("i"): ${indices.join(', ')}. Recover the intended spoken phrase in the target language using surrounding items and "ref" when available.`;
}

export function proofreadPromptOf(options: ProofreadPromptOptions): string {
    const sections: string[] = [
        `You are a meticulous proofreader of automatic speech recognition (ASR) subtitles in ${options.audioLanguage}.\nThe user sends a JSON array of objects [{"i": number, "raw": string, "ref"?: string}] in chronological order.`
    ];
    const series = seriesSectionOf(options.seriesContext, options.seriesTitle);
    if (series !== null) {
        sections.push(series);
    }
    const rules = [
        'Rules:',
        '- Strict 1:1 alignment: each output object must correspond ONLY to the exact same input item "i". NEVER shift, move, swap, merge, split, duplicate, add, or drop text between adjacent items — even if a sentence continues across items or a "ref" spans multiple lines.',
        '- Fix ASR errors only: correct misheard words, wrong homophones, incorrect kanji, and obvious transcription hallucinations inside each item\'s "raw" text using context and the series reference.',
        '- Proper nouns and terminology: keep character names, titles, ranks, place names, and recurring terms written consistently in their official spelling across every item.',
        '- Do not rewrite correct lines: keep natural spoken phrasing, dialect, contractions, and register intact whenever "raw" is already accurate.',
        '- Songs and unintelligible audio: never fabricate lyrics or dialogue that you cannot support from context.',
        '- Formatting and output: preserve line breaks (\\n) inside an entry when present. Do not explain anything. Answer with ONLY a JSON array of objects [{"i": number, "text": string}] containing every input "i" exactly once in the same order, with no code fences.'
    ];
    if (isCjkLanguage(options.audioLanguage)) {
        rules.push('- Script and punctuation: write native vocabulary and established proper nouns in their standard kanji/script instead of stray katakana or wrong kanji homophones, and use fullwidth punctuation (？, ！) consistently.');
    }
    sections.push(rules.join('\n'));
    const previous = previousSectionOf(options.previousLines);
    if (previous !== null) {
        sections.push(previous);
    }
    const reference = referenceGuideOf(options.referenceLabel, options.references);
    if (reference !== null) {
        sections.push(reference);
    }
    const leakage = leakageSectionOf(options.foreignLeakageIndices);
    if (leakage !== null) {
        sections.push(leakage);
    }
    return sections.join('\n\n');
}

interface ProofreadSlice {
    texts: string[];
    references?: (string | null)[];
    previousLines?: readonly ProofreadPreviousLine[];
}

interface ProofreadContext {
    request: ProofreadRequest;
    dependencies: ProofreadDependencies;
    batches: TranslatedBatches;
    keys: string[];
}

function batchKeyOf(system: string, payload: string): string {
    return `proofread\n${system}\n${payload}`;
}

function payloadOf(slice: ProofreadSlice): string {
    const items: ProofreadInputItem[] = slice.texts.map((raw, index) => {
        const ref = slice.references?.[index]?.trim();
        return ref !== undefined && ref.length > 0 ? { i: index + 1, raw, ref } : { i: index + 1, raw };
    });
    return JSON.stringify(items);
}

function tailContextOf(raws: readonly string[], corrected: readonly string[]): ProofreadPreviousLine[] {
    const count = Math.min(PREVIOUS_BATCH_CONTEXT_LINES, raws.length, corrected.length);
    const start = raws.length - count;
    const entries: ProofreadPreviousLine[] = [];
    for (let offset = 0; offset < count; offset += 1) {
        const index = start + offset;
        entries.push({
            raw: raws[index] as string,
            corrected: corrected[index] as string
        });
    }
    return entries;
}

function leakageIndicesOf(texts: readonly string[], language: TranscriptionLanguage): number[] {
    return texts.flatMap((text, index) => {
        return isForeignLeakageCue(text, language) ? [index + 1] : [];
    });
}

function normalizeEntry(text: string): string {
    return text
        .split('\n')
        .filter((line) => {
            return line.trim().length > 0;
        })
        .join('\n');
}

function parseIndexedAnswer(answer: string, expectedCount: number): string[] | null {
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
        ordered.push(normalizeEntry(record.text));
    }
    return ordered;
}

function comparableLine(text: string): string {
    return text.replace(/[\s、。！？….,!?「」『』()（）]/g, '');
}

function isShiftOrDuplicate(raws: readonly string[], outputs: readonly string[], index: number): boolean {
    const out = comparableLine(outputs[index] as string);
    const raw = comparableLine(raws[index] as string);
    if (out.length === 0 || out === raw) {
        return false;
    }
    const prevOut = index > 0 ? comparableLine(outputs[index - 1] as string) : '';
    const prevRaw = index > 0 ? comparableLine(raws[index - 1] as string) : '';
    if (prevOut.length > 0 && out === prevOut && raw !== prevRaw) {
        return true;
    }
    if (prevRaw.length >= 4 && out === prevRaw && raw !== prevRaw) {
        return true;
    }
    const nextRaw = index + 1 < raws.length ? comparableLine(raws[index + 1] as string) : '';
    if (nextRaw.length >= 4 && out === nextRaw && raw !== nextRaw) {
        return true;
    }
    return false;
}

function guardBatchAlignment(raws: readonly string[], outputs: readonly string[]): { suspiciousCount: number; guarded: string[] } {
    let suspiciousCount = 0;
    const guarded = outputs.map((text, index) => {
        if (isShiftOrDuplicate(raws, outputs, index)) {
            suspiciousCount += 1;
            return raws[index] as string;
        }
        return text;
    });
    return { suspiciousCount, guarded };
}

async function proofreadBatch(slice: ProofreadSlice, context: ProofreadContext): Promise<ProofreadResult> {
    const system = proofreadPromptOf({
        audioLanguage: context.request.audioLanguage,
        seriesTitle: context.request.seriesTitle,
        seriesContext: context.request.seriesContext,
        referenceLabel: context.request.referenceLabel,
        references: slice.references,
        previousLines: slice.previousLines,
        foreignLeakageIndices: leakageIndicesOf(slice.texts, context.request.audioLanguage)
    });
    const payload = payloadOf(slice);
    const key = batchKeyOf(system, payload);
    const kept = context.batches.get(key);
    if (kept !== undefined) {
        context.keys.push(key);
        return { ok: true, texts: kept };
    }
    const result = await askForBatch(slice, system, payload, context);
    if (result.ok) {
        context.batches.set(key, result.texts);
        context.keys.push(key);
    }
    return result;
}

async function askForBatch(slice: ProofreadSlice, system: string, payload: string, context: ProofreadContext): Promise<ProofreadResult> {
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
            const { suspiciousCount, guarded } = guardBatchAlignment(slice.texts, answer);
            if (suspiciousCount < SHIFT_BISECT_THRESHOLD || slice.texts.length === 1) {
                return { ok: true, texts: guarded };
            }
        }
        attempt += 1;
    }
    if (slice.texts.length === 1) {
        return { ok: true, texts: [slice.texts[0] as string] };
    }
    const middle = Math.ceil(slice.texts.length / 2);
    const firstTexts = slice.texts.slice(0, middle);
    const first = await proofreadBatch(
        {
            texts: firstTexts,
            references: slice.references?.slice(0, middle),
            previousLines: slice.previousLines
        },
        context
    );
    if (!first.ok) {
        return first;
    }
    const second = await proofreadBatch(
        {
            texts: slice.texts.slice(middle),
            references: slice.references?.slice(middle),
            previousLines: tailContextOf(firstTexts, first.texts)
        },
        context
    );
    return second.ok ? { ok: true, texts: [...first.texts, ...second.texts] } : second;
}

export async function proofreadCues(
    texts: readonly string[],
    request: ProofreadRequest,
    dependencies: ProofreadDependencies
): Promise<ProofreadResult> {
    const positions = texts.flatMap((text, index) => {
        return text.trim().length > 0 ? [index] : [];
    });
    const corrected = [...texts];
    if (positions.length === 0) {
        return { ok: true, texts: corrected };
    }
    const activeTexts = positions.map((position) => {
        return texts[position] as string;
    });
    const activeReferences =
        request.references === undefined
            ? undefined
            : positions.map((position) => {
                  return request.references?.[position] ?? null;
              });
    const context: ProofreadContext = {
        request,
        dependencies,
        batches: dependencies.batches ?? createTranslatedBatches(),
        keys: []
    };
    let done = 0;
    let previousLines: ProofreadPreviousLine[] = [];
    dependencies.onProgress?.(0, texts.length);
    for (const batchTexts of splitIntoBatches(activeTexts)) {
        const batchReferences = activeReferences?.slice(done, done + batchTexts.length);
        const result = await proofreadBatch(
            {
                texts: batchTexts,
                references: batchReferences,
                previousLines: previousLines.length > 0 ? previousLines : undefined
            },
            context
        );
        if (!result.ok) {
            return result;
        }
        result.texts.forEach((text, offset) => {
            corrected[positions[done + offset] as number] = text;
        });
        previousLines = tailContextOf(batchTexts, result.texts);
        done += batchTexts.length;
        dependencies.onProgress?.(texts.length - (positions.length - done), texts.length);
    }
    context.keys.forEach((key) => {
        context.batches.delete(key);
    });
    return { ok: true, texts: corrected };
}
