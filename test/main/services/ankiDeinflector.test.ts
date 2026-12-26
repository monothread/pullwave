import { describe, expect, it } from 'vitest';
import { ADJ_I, INITIAL_RULES, V1, V5, VK, VS, categoryOfTag, deinflect } from '@main/services/ankiDeinflector';

function reasonsOf(text: string, term: string, rules: number): string[] | null {
    const found = deinflect(text).find((candidate) => {
        return candidate.term === term && (candidate.rules & rules) !== 0;
    });
    return found === undefined ? null : found.reasons;
}

describe('ankiDeinflector', () => {
    it('returns untouched text first with INITIAL_RULES', () => {
        expect(deinflect('猫')[0]).toEqual({ term: '猫', rules: INITIAL_RULES, reasons: [] });
        expect(deinflect('猫').some((candidate) => {
            return candidate.term === '猫る';
        })).toBe(false);
    });

    it('deinflects ichidan verbs', () => {
        expect(reasonsOf('食べた', '食べる', V1)).toEqual(['past']);
        expect(reasonsOf('食べて', '食べる', V1)).toEqual(['te-form']);
        expect(reasonsOf('食べない', '食べる', V1)).toEqual(['negative']);
        expect(reasonsOf('食べられる', '食べる', V1)).toEqual(['potential or passive']);
        expect(reasonsOf('食べさせる', '食べる', V1)).toEqual(['causative']);
        expect(reasonsOf('食べさせられなかった', '食べる', V1)).toEqual(['past', 'negative', 'potential or passive', 'causative']);
    });

    it('deinflects godan, suru, kuru, and irregular iku forms', () => {
        const cases: readonly (readonly [string, string, number])[] = [
            ['買った', '買う', V5],
            ['書いた', '書く', V5],
            ['泳いだ', '泳ぐ', V5],
            ['話した', '話す', V5],
            ['待った', '待つ', V5],
            ['死んだ', '死ぬ', V5],
            ['遊んだ', '遊ぶ', V5],
            ['読んだ', '読む', V5],
            ['帰った', '帰る', V5],
            ['行った', '行く', V5],
            ['行って', '行く', V5],
            ['した', 'する', VS],
            ['できる', 'する', VS],
            ['せず', 'する', VS],
            ['せぬ', 'する', VS],
            ['こない', 'くる', VK],
            ['こず', 'くる', VK],
            ['こぬ', 'くる', VK],
            ['来た', '来る', VK],
            ['来ず', '来る', VK],
            ['来ぬ', '来る', VK],
            ['ください', 'くださる', V5],
            ['いらっしゃい', 'いらっしゃる', V5]
        ];
        for (const [inflected, dictionary, rule] of cases) {
            expect(reasonsOf(inflected, dictionary, rule)).not.toBeNull();
        }
    });

    it('deinflects i-adjectives, te-auxiliaries, and stem suffixes', () => {
        expect(reasonsOf('高くなかった', '高い', ADJ_I)).toEqual(['past', 'negative']);
        expect(reasonsOf('食べている', '食べる', V1)).toEqual(['progressive', 'te-form']);
        expect(reasonsOf('買っちゃった', '買う', V5)).toEqual(['past', 'completive (colloquial)', 'te-form']);
        expect(reasonsOf('食べながら', '食べる', V1)).toEqual(['while']);
        expect(reasonsOf('読んでいませんでした', '読む', V5)).toEqual(['negative', 'past', 'polite', 'progressive', 'te-form']);
        expect(reasonsOf('読んでくる', '読む', V5)).toEqual(['approaching', 'te-form']);
        expect(reasonsOf('勉強した', '勉強', VS)).not.toBeNull();
        expect(deinflect('あいたい').some((candidate) => {
            return candidate.term === 'ある' || candidate.term === 'あいたいる';
        })).toBe(false);
        expect(deinflect('だった').some((candidate) => {
            return candidate.term === 'だ';
        })).toBe(true);
    });

    it('avoids generating phonotactically invalid stems from sokuon forms', () => {
        const chiatte = deinflect('っちゃって').map((candidate) => {
            return candidate.term;
        });
        expect(chiatte).toEqual(['っちゃって']);

        const kotowatte = deinflect('断っちゃって').map((candidate) => {
            return candidate.term;
        });
        expect(kotowatte).toContain('断る');
        expect(kotowatte).not.toContain('断っちゃっる');
        expect(kotowatte).not.toContain('断っちゃっつ');
        expect(kotowatte).not.toContain('断っる');
        expect(kotowatte).not.toContain('断っつ');
        expect(kotowatte).not.toContain('う');
        expect(kotowatte).not.toContain('つ');
        expect(kotowatte).not.toContain('る');
    });

    it('maps JMdict part-of-speech tags to category bit flags', () => {
        expect(categoryOfTag('v1')).toBe(V1);
        expect(categoryOfTag('vz')).toBe(V1);
        expect(categoryOfTag('v5k')).toBe(V5);
        expect(categoryOfTag('vk')).toBe(VK);
        expect(categoryOfTag('vs-i')).toBe(VS);
        expect(categoryOfTag('adj-i')).toBe(ADJ_I);
        expect(categoryOfTag('n')).toBe(0);
    });
});
