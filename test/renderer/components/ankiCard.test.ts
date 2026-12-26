import { describe, expect, it } from 'vitest';
import {
    buildSelectionForRange,
    formatSourceLabel,
    segmentSubtitleTokens,
    stripVttTags
} from '@renderer/components/ankiCard';

describe('ankiCard helpers', () => {
    it('strips VTT markup tags and decodes HTML entities cleanly', () => {
        expect(stripVttTags('<i><c.yellow>こんにちは</c></i>&nbsp;&amp;&lt;&gt;&#x27;&apos;\r\n世界')).toBe("こんにちは &<>''\n世界");
        expect(stripVttTags('x < y <i>z</i>')).toBe('x < y z');
    });

    it('segments Japanese text into clickable word and punctuation tokens', () => {
        const tokens = segmentSubtitleTokens('猫が好き。');
        expect(tokens.length).toBeGreaterThan(0);
        expect(tokens.map((token) => {
            return token.text;
        }).join('')).toBe('猫が好き。');
        expect(tokens.some((token) => {
            return token.text === '。' && !token.isWordLike;
        })).toBe(true);
    });

    it('builds clamped subtitle selections trimming whitespace offsets and rejects empty ranges', () => {
        expect(buildSelectionForRange('  猫が好き ', 0, 5, 10, 12)).toEqual({
            term: '猫が好',
            lookupText: '猫が好き',
            sentence: '  猫が好き ',
            highlight: [2, 5],
            cueStart: 10,
            cueEnd: 12
        });
        expect(buildSelectionForRange('猫が好き', 2, 2, 10, 12)).toBeNull();
        expect(buildSelectionForRange('   ', 0, 3, 10, 12)).toBeNull();
    });

    it('formats source labels with anime title, episode number, and timestamp', () => {
        expect(formatSourceLabel('Frieren', '01', 252)).toBe('Frieren - Ep 01 @ 4:12');
    });
});
