import { normalizeAnkiExpression } from '@shared/anki';
import { matchesDeinflected } from '@shared/ankiDeinflector';
import { segmentSubtitleTokens, type SubtitleToken } from './ankiCard';

const MAX_SPAN_TOKENS = 10;
const MIN_DEINFLECT_CHARS = 2;
const MAX_DEINFLECT_CHARS = 24;
const MAX_DEINFLECT_CACHE_ENTRIES = 2_000;
const MIN_PARTICLE_DROP_LENGTH = 4;
const MIN_CHARS_AFTER_PARTICLE = 2;
const ASCII_WORD_ONLY = /^[A-Za-z0-9]+$/;
const KANJI_OR_KATAKANA = /[\p{Script=Han}\p{Script=Katakana}ーｰ]/u;
const COMBINING_MARK = /\p{M}/u;
const WHITESPACE_CHAR = /\s/;
const BLOCKED_NEXT_STARTS_AFTER_GA_HA = new Set(['っ', 'ら', 'り', 'る', 'れ', 'ま']);

interface DroppedParticleVariant {
    readonly variant: string;
    readonly rank: number;
}

function particleRank(char: string): number {
    if (char === 'を') {
        return 3;
    }
    if (char === 'が') {
        return 2;
    }
    if (char === 'は') {
        return 1;
    }
    return 0;
}

function standaloneGaHaStarts(text: string): Set<number> {
    const starts = new Set<number>();
    const tokens = segmentSubtitleTokens(text);
    for (let index = 0; index < tokens.length - 1; index += 1) {
        const token = tokens[index] as SubtitleToken;
        if (token.text !== 'が' && token.text !== 'は') {
            continue;
        }
        const nextToken = tokens[index + 1] as SubtitleToken;
        const nextFirst = nextToken.text[0];
        if (nextToken.isWordLike && nextFirst !== undefined && !BLOCKED_NEXT_STARTS_AFTER_GA_HA.has(nextFirst)) {
            starts.add(token.start);
        }
    }
    return starts;
}

function computeDroppedParticleVariant(expression: string): DroppedParticleVariant | null {
    if (expression.length < MIN_PARTICLE_DROP_LENGTH) {
        return null;
    }
    const hasCandidateParticle = expression.includes('を') || expression.includes('が') || expression.includes('は');
    const hasCombiningMark = COMBINING_MARK.test(expression);
    if (!hasCandidateParticle && !hasCombiningMark) {
        return null;
    }
    const normalized = hasCombiningMark ? expression.normalize('NFC') : expression;
    const hasGaOrHa = normalized.includes('が') || normalized.includes('は');
    if (!normalized.includes('を') && !hasGaOrHa) {
        return null;
    }
    const codePoints = Array.from(normalized);
    if (codePoints.length < MIN_PARTICLE_DROP_LENGTH) {
        return null;
    }
    const gaHaStarts = hasGaOrHa ? standaloneGaHaStarts(normalized) : null;
    let codeUnitOffset = 0;
    let changed = false;
    let bestRank = 0;
    let output = '';
    const maxIndex = codePoints.length - MIN_CHARS_AFTER_PARTICLE;
    for (let index = 0; index < codePoints.length; index += 1) {
        const char = codePoints[index] as string;
        const charStart = codeUnitOffset;
        codeUnitOffset += char.length;
        let shouldDrop = false;
        if (index >= 1 && index < maxIndex) {
            const rank = particleRank(char);
            if (rank > 0) {
                const previous = codePoints[index - 1] as string;
                const next = codePoints[index + 1] as string;
                const adjacentSafe = !WHITESPACE_CHAR.test(previous) && !WHITESPACE_CHAR.test(next) && !COMBINING_MARK.test(next);
                if (adjacentSafe) {
                    if (char === 'を') {
                        shouldDrop = true;
                    } else if (gaHaStarts !== null && KANJI_OR_KATAKANA.test(previous) && gaHaStarts.has(charStart)) {
                        shouldDrop = true;
                    }
                    if (shouldDrop && rank > bestRank) {
                        bestRank = rank;
                    }
                }
            }
        }
        if (shouldDrop) {
            changed = true;
            continue;
        }
        output += char;
    }
    return changed && output.length > 0 ? { variant: output, rank: bestRank } : null;
}

function dropOptionalParticles(expression: string): string | null {
    return computeDroppedParticleVariant(expression)?.variant ?? null;
}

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
    const variantEntries = new Map<string, { expression: string; rank: number }>();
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
    for (const expression of wordSet) {
        const derived = computeDroppedParticleVariant(expression);
        if (derived === null || wordSet.has(derived.variant)) {
            continue;
        }
        const existing = variantEntries.get(derived.variant);
        if (
            existing === undefined ||
            derived.rank > existing.rank ||
            (derived.rank === existing.rank && expression < existing.expression)
        ) {
            variantEntries.set(derived.variant, { expression, rank: derived.rank });
        }
    }
    const variantMap = new Map<string, string>();
    for (const [variant, entry] of variantEntries) {
        variantMap.set(variant, entry.expression);
    }
    const deinflectCache = new Map<string, string | null>();

    const matchSurface = (surface: string): string | null => {
        let directVariant: string | null = null;
        if (surface.length <= maxWordLength) {
            if (wordSet.has(surface)) {
                return surface;
            }
            directVariant = variantMap.get(surface) ?? null;
        }
        if (surface.length < MIN_DEINFLECT_CHARS || surface.length > MAX_DEINFLECT_CHARS || ASCII_WORD_ONLY.test(surface)) {
            return directVariant;
        }
        const cached = deinflectCache.get(surface);
        if (cached !== undefined) {
            return cached;
        }
        let exactMatch: string | null = null;
        let variantMatch: string | null = directVariant;
        const captureWord = (term: string): boolean => {
            if (term === surface) {
                return false;
            }
            if (wordSet.has(term)) {
                exactMatch = term;
                return true;
            }
            if (variantMatch === null) {
                const variant = variantMap.get(term);
                if (variant !== undefined) {
                    variantMatch = variant;
                }
            }
            return false;
        };
        matchesDeinflected(surface, captureWord);
        const matchedWord = exactMatch ?? variantMatch;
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
    const targetVariant = dropOptionalParticles(target);
    const isTarget = (term: string): boolean => {
        return term === target || (targetVariant !== null && term === targetVariant);
    };
    for (let endIndex = maxContiguousEnd; endIndex >= startIndex; endIndex -= 1) {
        const endToken = tokens[endIndex] as SubtitleToken;
        if (endToken.end < baseEnd) {
            break;
        }
        const surface = sentence.slice(startToken.start, endToken.end);
        if (
            surface === target ||
            (targetVariant !== null && surface === targetVariant) ||
            (surface.length >= MIN_DEINFLECT_CHARS && surface.length <= MAX_DEINFLECT_CHARS && matchesDeinflected(surface, isTarget))
        ) {
            return [startToken.start, endToken.end];
        }
    }
    return [baseStart, baseEnd];
}
