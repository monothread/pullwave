import { normalizeAnkiExpression } from '@shared/anki';
import { matchesDeinflected } from '@shared/ankiDeinflector';
import type { SubtitleToken } from './ankiCard';

const MAX_SPAN_TOKENS = 10;
const MIN_DEINFLECT_CHARS = 2;
const MAX_DEINFLECT_CHARS = 24;
const MAX_DEINFLECT_CACHE_ENTRIES = 2_000;
const ASCII_WORD_ONLY = /^[A-Za-z0-9]+$/;

export interface MatchedTokenSpan {
    readonly expression: string;
    readonly spanId: number;
}

export interface KnownWordMatcher {
    readonly size: number;
    readonly version: number;
    matchExpression: (surface: string) => string | null;
    matchTokens: (text: string, tokens: readonly SubtitleToken[]) => boolean[];
    matchTokenExpressions: (text: string, tokens: readonly SubtitleToken[]) => Array<string | null>;
    matchTokenSpans: (text: string, tokens: readonly SubtitleToken[]) => Array<MatchedTokenSpan | null>;
}

export function createKnownWordMatcher(
    words: Iterable<string>,
    version = 0,
    preNormalized = false
): KnownWordMatcher {
    const wordSet = new Set<string>();
    let maxWordLength = 0;
    for (const raw of words) {
        const normalized = preNormalized ? raw : normalizeAnkiExpression(raw);
        if (normalized.length > 0 && !wordSet.has(normalized)) {
            wordSet.add(normalized);
            if (normalized.length > maxWordLength) {
                maxWordLength = normalized.length;
            }
        }
    }
    const deinflectCache = new Map<string, string | null>();

    const matchSurface = (surface: string): string | null => {
        if (surface.length <= maxWordLength && wordSet.has(surface)) {
            return surface;
        }
        if (surface.length < MIN_DEINFLECT_CHARS || surface.length > MAX_DEINFLECT_CHARS || ASCII_WORD_ONLY.test(surface)) {
            return null;
        }
        const cached = deinflectCache.get(surface);
        if (cached !== undefined) {
            return cached;
        }
        let matchedWord: string | null = null;
        const captureWord = (term: string): boolean => {
            if (term !== surface && wordSet.has(term)) {
                matchedWord = term;
                return true;
            }
            return false;
        };
        matchesDeinflected(surface, captureWord);
        if (deinflectCache.size >= MAX_DEINFLECT_CACHE_ENTRIES) {
            const oldestKey = deinflectCache.keys().next().value;
            if (oldestKey !== undefined) {
                deinflectCache.delete(oldestKey);
            }
        }
        deinflectCache.set(surface, matchedWord);
        return matchedWord;
    };

    const matchTokenSpans = (text: string, tokens: readonly SubtitleToken[]): Array<MatchedTokenSpan | null> => {
        const spans = new Array<MatchedTokenSpan | null>(tokens.length).fill(null);
        if (wordSet.size === 0 || tokens.length === 0) {
            return spans;
        }
        const maxSpanChars = Math.max(maxWordLength, MAX_DEINFLECT_CHARS);
        let index = 0;
        let nextSpanId = 0;
        while (index < tokens.length) {
            const startToken = tokens[index] as SubtitleToken;
            if (!startToken.isWordLike) {
                index += 1;
                continue;
            }
            let maxContiguousEnd = index;
            const upperBound = Math.min(tokens.length - 1, index + MAX_SPAN_TOKENS - 1);
            while (maxContiguousEnd + 1 <= upperBound) {
                const nextToken = tokens[maxContiguousEnd + 1] as SubtitleToken;
                if (!nextToken.isWordLike || nextToken.end - startToken.start > maxSpanChars) {
                    break;
                }
                maxContiguousEnd += 1;
            }
            let matchedEnd = -1;
            let matchedExpression: string | null = null;
            for (let endIndex = maxContiguousEnd; endIndex >= index; endIndex -= 1) {
                const endToken = tokens[endIndex] as SubtitleToken;
                const surface = text.slice(startToken.start, endToken.end);
                const found = matchSurface(surface);
                if (found !== null) {
                    matchedEnd = endIndex;
                    matchedExpression = found;
                    break;
                }
            }
            if (matchedEnd !== -1 && matchedExpression !== null) {
                const span: MatchedTokenSpan = { expression: matchedExpression, spanId: nextSpanId };
                nextSpanId += 1;
                for (let mark = index; mark <= matchedEnd; mark += 1) {
                    spans[mark] = span;
                }
                index = matchedEnd + 1;
            } else {
                index += 1;
            }
        }
        return spans;
    };

    const matchTokenExpressions = (text: string, tokens: readonly SubtitleToken[]): Array<string | null> => {
        return matchTokenSpans(text, tokens).map((span) => {
            return span !== null ? span.expression : null;
        });
    };

    const matchExpression = (surface: string): string | null => {
        const collapsed = surface.replace(/\s+/g, ' ').trim();
        if (collapsed.length === 0) {
            return null;
        }
        return matchSurface(collapsed);
    };

    return {
        size: wordSet.size,
        version,
        matchExpression,
        matchTokenExpressions,
        matchTokenSpans,
        matchTokens: (text: string, tokens: readonly SubtitleToken[]): boolean[] => {
            return matchTokenSpans(text, tokens).map((span) => {
                return span !== null;
            });
        }
    };
}

export const EMPTY_KNOWN_MATCHER: KnownWordMatcher = createKnownWordMatcher([], 0, true);

export function expandHighlightForExpression(
    sentence: string,
    tokens: readonly SubtitleToken[],
    baseHighlight: readonly [number, number] | null,
    expression: string
): [number, number] | null {
    if (baseHighlight === null) {
        return null;
    }
    const [baseStart, baseEnd] = baseHighlight;
    const target = normalizeAnkiExpression(expression);
    if (target.length === 0 || tokens.length === 0) {
        return [baseStart, baseEnd];
    }
    const startIndex = tokens.findIndex((token) => {
        return token.isWordLike && token.start === baseStart;
    });
    if (startIndex === -1) {
        return [baseStart, baseEnd];
    }
    const startToken = tokens[startIndex] as SubtitleToken;
    const maxSpanChars = Math.max(target.length, MAX_DEINFLECT_CHARS);
    const upperBound = Math.min(tokens.length - 1, startIndex + MAX_SPAN_TOKENS - 1);
    let maxContiguousEnd = startIndex;
    while (maxContiguousEnd + 1 <= upperBound) {
        const nextToken = tokens[maxContiguousEnd + 1] as SubtitleToken;
        if (!nextToken.isWordLike || nextToken.end - startToken.start > maxSpanChars) {
            break;
        }
        maxContiguousEnd += 1;
    }
    const isTarget = (term: string): boolean => {
        return term === target;
    };
    for (let endIndex = maxContiguousEnd; endIndex >= startIndex; endIndex -= 1) {
        const endToken = tokens[endIndex] as SubtitleToken;
        if (endToken.end < baseEnd) {
            break;
        }
        const surface = sentence.slice(startToken.start, endToken.end);
        if (surface === target || (surface.length >= MIN_DEINFLECT_CHARS && surface.length <= MAX_DEINFLECT_CHARS && matchesDeinflected(surface, isTarget))) {
            return [startToken.start, endToken.end];
        }
    }
    return [baseStart, baseEnd];
}
