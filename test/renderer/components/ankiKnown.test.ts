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

    it('matches expressions with omitted particles and returns the original stored expression', () => {
        const matcher = createKnownWordMatcher(
            ['ご飯を食べる', '水を飲む', 'ごはんをたべる', 'お腹が空く', '頭がいい', '私は知らない', 'アニメを見る', 'コーヒーが好き', 'ドアが開く', 'テレビは見る', 'ｺｰﾋｰが好き'],
            2
        );
        expect(matcher.size).toBe(11);

        const sentence = 'ちゃんとご飯食べてる？';
        const tokens = segmentSubtitleTokens(sentence);
        expect(matcher.matchTokenSpans(sentence, tokens)).toEqual([
            null,
            { expression: 'ご飯を食べる', spanId: 0 },
            { expression: 'ご飯を食べる', spanId: 0 },
            { expression: 'ご飯を食べる', spanId: 0 },
            { expression: 'ご飯を食べる', spanId: 0 },
            null
        ]);
        expect(expandHighlightForExpression(sentence, tokens, [4, 6], 'ご飯を食べる')).toEqual([4, 10]);
        expect(expandHighlightForExpression('ちゃんとご飯を食べてる？', segmentSubtitleTokens('ちゃんとご飯を食べてる？'), [4, 6], 'ご飯を食べる')).toEqual([4, 11]);
        expect(expandHighlightForExpression('ちゃんとご飯食べる', segmentSubtitleTokens('ちゃんとご飯食べる'), [4, 6], 'ご飯を食べる')).toEqual([4, 9]);
        expect(expandHighlightForExpression(sentence, tokens, [4, 8], 'ご飯を食べる')).toEqual([4, 10]);
        expect(expandHighlightForExpression(sentence, tokens, [5, 8], 'ご飯を食べる')).toEqual([5, 8]);
        expect(matcher.matchExpression('ご飯を食べてる')).toBe('ご飯を食べる');
        expect(matcher.matchExpression('ご飯食べてる')).toBe('ご飯を食べる');
        expect(matcher.matchExpression('水飲んでる')).toBe('水を飲む');
        expect(matcher.matchExpression('ごはんたべてる')).toBe('ごはんをたべる');
        expect(matcher.matchExpression('お腹空いた')).toBe('お腹が空く');
        expect(matcher.matchExpression('頭いい')).toBe('頭がいい');
        expect(matcher.matchExpression('私知らない')).toBe('私は知らない');
        expect(matcher.matchExpression('アニメ見た')).toBe('アニメを見る');
        expect(matcher.matchExpression('コーヒー好き')).toBe('コーヒーが好き');
        expect(matcher.matchExpression('ｺｰﾋｰ好き')).toBe('ｺｰﾋｰが好き');
        expect(matcher.matchExpression('ドア開いた')).toBe('ドアが開く');
        expect(matcher.matchExpression('テレビ見る')).toBe('テレビは見る');

        const longestMatcher = createKnownWordMatcher(['ご飯', 'ご飯を食べる'], 1);
        const longestTokens = segmentSubtitleTokens(sentence);
        expect(longestMatcher.matchTokenSpans(sentence, longestTokens)).toEqual([
            null,
            { expression: 'ご飯を食べる', spanId: 0 },
            { expression: 'ご飯を食べる', spanId: 0 },
            { expression: 'ご飯を食べる', spanId: 0 },
            { expression: 'ご飯を食べる', spanId: 0 },
            null
        ]);
    });

    it('prefers exact stored matches over dropped-particle variants across direct, deinflected, and BFS paths', () => {
        const both = createKnownWordMatcher(['ご飯を食べる', 'ご飯食べる'], 1);
        expect(both.size).toBe(2);
        expect(both.matchExpression('ご飯食べてる')).toBe('ご飯食べる');
        expect(both.matchExpression('ご飯を食べてる')).toBe('ご飯を食べる');
        expect(both.matchExpression('ご飯食べる')).toBe('ご飯食べる');

        const directShadow = createKnownWordMatcher(['目が覚めた', '目覚める', '手を離した', '手離す', '得る', '得がたい'], 1);
        expect(directShadow.matchExpression('目覚めた')).toBe('目覚める');
        expect(directShadow.matchExpression('手離した')).toBe('手離す');
        expect(directShadow.matchExpression('得たい')).toBe('得る');

        const bfsOrder = createKnownWordMatcher(['ご飯を食べさせる', 'ご飯食べる'], 1);
        expect(bfsOrder.matchExpression('ご飯食べさせてる')).toBe('ご飯食べる');

        const bfsStemOrder = createKnownWordMatcher(['ご飯を食べつ', 'ご飯食べる'], 1);
        expect(bfsStemOrder.matchExpression('ご飯食べてる')).toBe('ご飯食べる');

        const ambiguousFirst = createKnownWordMatcher(['頭がいい', '頭はいい', 'ご飯が食べる', 'ご飯を食べる'], 1);
        const ambiguousReversed = createKnownWordMatcher(['ご飯を食べる', 'ご飯が食べる', '頭はいい', '頭がいい'], 1);
        expect(ambiguousFirst.matchExpression('頭いい')).toBe('頭がいい');
        expect(ambiguousReversed.matchExpression('頭いい')).toBe('頭がいい');
        expect(ambiguousFirst.matchExpression('ご飯食べてる')).toBe('ご飯を食べる');
        expect(ambiguousReversed.matchExpression('ご飯食べてる')).toBe('ご飯を食べる');
    });

    it('avoids false positives on lexical stems, kana, boundaries, spaces, NFD marks, and handles surrogate pairs', () => {
        const safe = createKnownWordMatcher(
            [
                'ありがとう',
                'おはよう',
                'かがみ',
                'めがね',
                '今日は',
                '猫を',
                'ご飯が',
                '私をご',
                'を見るる',
                'が食べる',
                'は食べる',
                'わたしはいく',
                'おなかがすく',
                '上がった',
                '下がった',
                '手がかり',
                '歯がゆい',
                '見はなす',
                '立ち上がって',
                '広がって',
                '転がり込む',
                '嫌がらせ',
                '我がまま',
                '恩がましい',
                '曲がって',
                'ご飯 を 食べる',
                '一は\u309aい'
            ],
            1
        );
        expect(safe.matchExpression('ありとう')).toBeNull();
        expect(safe.matchExpression('およう')).toBeNull();
        expect(safe.matchExpression('かみ')).toBeNull();
        expect(safe.matchExpression('めね')).toBeNull();
        expect(safe.matchExpression('今日')).toBeNull();
        expect(safe.matchExpression('猫')).toBeNull();
        expect(safe.matchExpression('ご飯')).toBeNull();
        expect(safe.matchExpression('私ご')).toBeNull();
        expect(safe.matchExpression('見るる')).toBeNull();
        expect(safe.matchExpression('食べる')).toBeNull();
        expect(safe.matchExpression('わたしいく')).toBeNull();
        expect(safe.matchExpression('おなかすく')).toBeNull();
        expect(safe.matchExpression('上った')).toBeNull();
        expect(safe.matchExpression('下った')).toBeNull();
        expect(safe.matchExpression('手かり')).toBeNull();
        expect(safe.matchExpression('歯ゆい')).toBeNull();
        expect(safe.matchExpression('見なす')).toBeNull();
        expect(safe.matchExpression('立ち上って')).toBeNull();
        expect(safe.matchExpression('広って')).toBeNull();
        expect(safe.matchExpression('転り込む')).toBeNull();
        expect(safe.matchExpression('嫌らせ')).toBeNull();
        expect(safe.matchExpression('我まま')).toBeNull();
        expect(safe.matchExpression('恩ましい')).toBeNull();
        expect(safe.matchExpression('曲って')).toBeNull();
        expect(safe.matchExpression('ご飯  食べる')).toBeNull();
        expect(safe.matchExpression('ご飯食べる')).toBeNull();
        expect(safe.matchExpression('一\u309aい')).toBeNull();

        const unicodeMatcher = createKnownWordMatcher(['お腹か\u3099空く', '𠮷が食べる', '気を𠮷', 'ASCIIをテスト'], 1);
        expect(unicodeMatcher.matchExpression('お腹空く')).toBe('お腹か\u3099空く');
        expect(unicodeMatcher.matchExpression('𠮷食べる')).toBe('𠮷が食べる');
        expect(unicodeMatcher.matchExpression('気𠮷')).toBeNull();
        expect(unicodeMatcher.matchExpression('ASCIIテスト')).toBe('ASCIIをテスト');
    });
});
