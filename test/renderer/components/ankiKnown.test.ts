import { describe, expect, it } from 'vitest';
import { deinflect, matchesDeinflected } from '@shared/ankiDeinflector';
import { segmentSubtitleTokens } from '@renderer/components/ankiCard';
import { createKnownWordMatcher, expandHighlightForExpression } from '@renderer/components/ankiKnown';

function matchedTextOf(matcher: ReturnType<typeof createKnownWordMatcher>, text: string): string {
    const tokens = segmentSubtitleTokens(text);
    const flags = matcher.matchTokens(text, tokens);
    return tokens
        .filter((_token, index) => {
            return flags[index] === true;
        })
        .map((token) => {
            return token.text;
        })
        .join('');
}

describe('ankiKnown matcher', () => {
    it('matches exact words, multi-token conjugations (5-9 tokens), and skips punctuation', () => {
        const cases: readonly (readonly [string, string, string])[] = [
            ['食べる', '食べなかった', '食べなかった'],
            ['食べる', '食べませんでした', '食べませんでした'],
            ['食べる', '食べてしまった', '食べてしまった'],
            ['食べる', '食べられなかった', '食べられなかった'],
            ['食べる', '食べさせられた', '食べさせられた'],
            ['食べる', '食べさせられなかった', '食べさせられなかった'],
            ['行く', '行かなかった', '行かなかった'],
            ['高い', '高くなかった', '高くなかった'],
            ['読む', '読まなかった', '読まなかった'],
            ['読む', '読んでいませんでした', '読んでいませんでした'],
            ['買う', '買っちゃった', '買っちゃった'],
            ['手放す', '手放さなかった', '手放さなかった'],
            ['勉強', '勉強しなかった', '勉強しなかった']
        ];
        for (const [dictionary, surface, expected] of cases) {
            const matcher = createKnownWordMatcher([dictionary]);
            expect(matchedTextOf(matcher, surface)).toBe(expected);
        }

        const mixed = createKnownWordMatcher(['猫', '食べる', '解決', '手放す']);
        expect(matchedTextOf(mixed, '猫が食べた。解決して、手放した！')).toBe('猫食べた解決して手放した');
    });

    it('matches pre-normalized word lists with an immutable size property and skips ASCII deinflection', () => {
        const matcher = createKnownWordMatcher(['猫', 'cat'], 3, true);
        expect(matcher.version).toBe(3);
        expect(matcher.size).toBe(2);
        const descriptor = Object.getOwnPropertyDescriptor(matcher, 'size');
        expect(descriptor?.get).toBeUndefined();
        expect(matchedTextOf(matcher, 'cats')).toBe('');
        expect(matchedTextOf(matcher, 'cat')).toBe('cat');
    });

    it('avoids duplicate predicate calls and matches deinflect reachability', () => {
        const seen = new Set<string>();
        let calls = 0;
        expect(
            matchesDeinflected('食べさせられなかった', (term) => {
                calls += 1;
                seen.add(term);
                return false;
            })
        ).toBe(false);
        expect(calls).toBe(seen.size);
        const fullTerms = new Set(
            deinflect('食べさせられなかった').map((candidate) => {
                return candidate.term;
            })
        );
        expect(seen).toEqual(fullTerms);

        expect(
            matchesDeinflected('', () => {
                return true;
            })
        ).toBe(false);
    });

    it('expands a single clicked verb stem highlight to the full conjugated span', () => {
        const sentence = '次は断っちゃっていいわよ。';
        const tokens = segmentSubtitleTokens(sentence);
        expect(expandHighlightForExpression(sentence, tokens, [2, 3], '断る')).toEqual([2, 8]);
        expect(expandHighlightForExpression(sentence, tokens, [2, 8], '断る')).toEqual([2, 8]);
        expect(expandHighlightForExpression(sentence, tokens, [0, 1], '次')).toEqual([0, 1]);
        expect(expandHighlightForExpression(sentence, tokens, null, '断る')).toBeNull();
    });

    it('returns the matched dictionary expression for exact, multi-token, and deinflected tokens', () => {
        const matcher = createKnownWordMatcher(['猫', '食べる', '気をつける'], 1);
        const sentence = '猫が食べた。気をつけて。';
        const tokens = segmentSubtitleTokens(sentence);
        const expressions = matcher.matchTokenExpressions(sentence, tokens);
        const matched = tokens
            .map((token, index) => {
                return [token.text, expressions[index]];
            })
            .filter(([, expression]) => {
                return expression !== null;
            });

        expect(matched).toEqual([
            ['猫', '猫'],
            ['食', '食べる'],
            ['べた', '食べる'],
            ['気', '気をつける'],
            ['を', '気をつける'],
            ['つけ', '気をつける'],
            ['て', '気をつける']
        ]);
        expect(matcher.matchTokens(sentence, tokens)).toEqual([
            true,
            false,
            true,
            true,
            false,
            true,
            true,
            true,
            true,
            false
        ]);
        expect(matcher.matchExpression('  猫  ')).toBe('猫');
        expect(matcher.matchExpression('食べた')).toBe('食べる');
        expect(matcher.matchExpression('気をつけて')).toBe('気をつける');
        expect(matcher.matchExpression('猫と犬')).toBeNull();
        expect(matcher.matchExpression('   ')).toBeNull();

        const spacedMatcher = createKnownWordMatcher(['pick up'], 1);
        expect(spacedMatcher.matchExpression('pick\n  up')).toBe('pick up');

        const repeatSentence = '食べる食べる';
        const repeatTokens = segmentSubtitleTokens(repeatSentence);
        const repeatSpans = matcher.matchTokenSpans(repeatSentence, repeatTokens);
        expect(repeatSpans).toEqual([
            { expression: '食べる', spanId: 0 },
            { expression: '食べる', spanId: 1 }
        ]);
    });
});
