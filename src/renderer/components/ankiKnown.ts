import { normalizeAnkiExpression } from '@shared/anki';
import { matchesDeinflected } from '@shared/ankiDeinflector';
import type { SubtitleToken } from './ankiCard';

const MAX_SPAN_TOKENS = 10;
const MIN_DEINFLECT_CHARS = 2;
const MAX_DEINFLECT_CHARS = 24;
const MAX_DEINFLECT_CACHE_ENTRIES = 2_000;
const ASCII_WORD_ONLY = /^[A-Za-z0-9]+$/;

export interface KnownWordMatcher {
    readonly size: number;
    readonly version: number;
    matchTokens: (text: string, tokens: readonly SubtitleToken[]) => boolean[];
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
    const deinflectCache = new Map<string, boolean>();
    const hasWord = (term: string): boolean => {
        return wordSet.has(term);
    };

    const matchesSurface = (surface: string): boolean => {
        if (surface.length <= maxWordLength && wordSet.has(surface)) {
            return true;
        }
        if (surface.length < MIN_DEINFLECT_CHARS || surface.length > MAX_DEINFLECT_CHARS || ASCII_WORD_ONLY.test(surface)) {
            return false;
        }
        const cached = deinflectCache.get(surface);
        if (cached !== undefined) {
            return cached;
        }
        const matched = matchesDeinflected(surface, hasWord);
        if (deinflectCache.size >= MAX_DEINFLECT_CACHE_ENTRIES) {
            const oldestKey = deinflectCache.keys().next().value;
            if (oldestKey !== undefined) {
                deinflectCache.delete(oldestKey);
            }
        }
        deinflectCache.set(surface, matched);
        return matched;
    };

    return {
        size: wordSet.size,
        version,
        matchTokens: (text: string, tokens: readonly SubtitleToken[]): boolean[] => {
            const flags = new Array<boolean>(tokens.length).fill(false);
            if (wordSet.size === 0 || tokens.length === 0) {
                return flags;
            }
            const maxSpanChars = Math.max(maxWordLength, MAX_DEINFLECT_CHARS);
            let index = 0;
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
                for (let endIndex = maxContiguousEnd; endIndex >= index; endIndex -= 1) {
                    const endToken = tokens[endIndex] as SubtitleToken;
                    const surface = text.slice(startToken.start, endToken.end);
                    if (matchesSurface(surface)) {
                        matchedEnd = endIndex;
                        break;
                    }
                }
                if (matchedEnd !== -1) {
                    for (let mark = index; mark <= matchedEnd; mark += 1) {
                        flags[mark] = true;
                    }
                    index = matchedEnd + 1;
                } else {
                    index += 1;
                }
            }
            return flags;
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
