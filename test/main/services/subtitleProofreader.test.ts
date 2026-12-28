import type { LlmCompletionResult } from '@shared/llm';
import type { AnimeSubtitleContext } from '@main/services/animeSubtitleContext';
import { proofreadCues, proofreadPromptOf } from '@main/services/subtitleProofreader';
import { MAX_BATCH_CUES } from '@main/services/subtitleTranslator';

const SERIES_CONTEXT: AnimeSubtitleContext = {
    title: 'The Apothecary Diaries',
    nativeTitle: '薬屋のひとりごと',
    synopsis: 'Maomao solves mysteries in the rear palace.',
    characters: [
        { full: 'Maomao', native: '猫猫', gender: 'Female' },
        { full: 'Jinshi', native: '壬氏', gender: 'Male' }
    ]
};

describe('proofreadPromptOf', () => {
    it('includes native series context, strict 1:1 indexed rules, previous lines, ref guide, and leakage indices', () => {
        const prompt = proofreadPromptOf({
            audioLanguage: 'Japanese',
            seriesTitle: 'The Apothecary Diaries',
            seriesContext: SERIES_CONTEXT,
            referenceLabel: 'Portuguese (- Portuguese(Brazil))',
            references: [null, 'E paguei a ela direitinho.', 'Estão te chamando?'],
            previousLines: [{ raw: '辞書となった', corrected: '侍女となった' }],
            foreignLeakageIndices: [3]
        });
        expect(prompt).toContain('Series: The Apothecary Diaries (薬屋のひとりごと)');
        expect(prompt).toContain('Maomao (猫猫, Female), Jinshi (壬氏, Male)');
        expect(prompt).toContain('Strict 1:1 alignment');
        expect(prompt).toContain('NEVER shift, move, swap, merge, split, duplicate, add, or drop text');
        expect(prompt).not.toContain('broken words split across adjacent lines');
        expect(prompt).toContain('fullwidth punctuation (？, ！)');
        expect(prompt).toContain('1. "辞書となった" -> "侍女となった"');
        expect(prompt).toContain('aligned official Portuguese (- Portuguese(Brazil)) subtitle');
        expect(prompt).toContain('Suspected foreign-language leakage item ids ("i"): 3.');
    });

    it('falls back to bare series title and omits CJK-only rules for non-CJK audio', () => {
        const prompt = proofreadPromptOf({
            audioLanguage: 'English',
            seriesTitle: 'Death Parade'
        });
        expect(prompt).toContain('Series: Death Parade');
        expect(prompt).not.toContain('fullwidth punctuation');
        expect(prompt).not.toContain('Suspected foreign-language leakage');
    });
});

describe('proofreadCues', () => {
    it('sends indexed objects with inline ref fields, parses indexed output, and keeps blank slots untouched', async () => {
        const complete = vi.fn(async (_system: string, user: string): Promise<LlmCompletionResult> => {
            expect(JSON.parse(user)).toEqual([
                { i: 1, raw: 'キスも十分与えて。', ref: 'E paguei a ela direitinho.' },
                { i: 2, raw: 'Where?', ref: 'Estão te chamando?' },
                { i: 3, raw: '辞書となったのだった。', ref: 'se tornou dama de companhia' }
            ]);
            return {
                ok: true,
                text: '```json\n[{"i":1,"text":"給金も十分与えて。"},{"i":2,"text":"え？"},{"i":3,"text":"侍女となったのだった。"}]\n```'
            };
        });
        const onProgress = vi.fn();
        const result = await proofreadCues(
            ['キスも十分与えて。', '   ', 'Where?', '辞書となったのだった。'],
            {
                audioLanguage: 'Japanese',
                seriesContext: SERIES_CONTEXT,
                referenceLabel: 'Portuguese',
                references: ['E paguei a ela direitinho.', null, 'Estão te chamando?', 'se tornou dama de companhia']
            },
            { complete, onProgress }
        );
        expect(result).toEqual({
            ok: true,
            texts: ['給金も十分与えて。', '   ', 'え？', '侍女となったのだった。']
        });
        expect(complete).toHaveBeenCalledTimes(1);
        const system = complete.mock.calls[0]?.[0] ?? '';
        expect(system).toContain('aligned official Portuguese subtitle');
        expect(system).toContain('Suspected foreign-language leakage item ids ("i"): 2.');
        expect(onProgress.mock.calls).toEqual([
            [0, 4],
            [4, 4]
        ]);
    });

    it('returns immediately when there are no non-empty cues', async () => {
        const complete = vi.fn();
        const result = await proofreadCues(['', '  '], { audioLanguage: 'Japanese' }, { complete });
        expect(result).toEqual({ ok: true, texts: ['', '  '] });
        expect(complete).not.toHaveBeenCalled();
    });

    it('carries corrected tail context across batches', async () => {
        const lines = Array.from({ length: MAX_BATCH_CUES + 2 }, (_unused, index) => {
            return `台詞${index}`;
        });
        const complete = vi.fn(async (_system: string, user: string): Promise<LlmCompletionResult> => {
            const input = JSON.parse(user) as Array<{ i: number; raw: string }>;
            return {
                ok: true,
                text: JSON.stringify(
                    input.map((entry) => {
                        return { i: entry.i, text: `修正${entry.raw}` };
                    })
                )
            };
        });
        const result = await proofreadCues(lines, { audioLanguage: 'Japanese', seriesContext: SERIES_CONTEXT }, { complete });
        expect(result.ok).toBe(true);
        expect(complete).toHaveBeenCalledTimes(2);
        const secondSystem = complete.mock.calls[1]?.[0] ?? '';
        expect(secondSystem).toContain('1. "台詞53" -> "修正台詞53"');
        expect(secondSystem).toContain('8. "台詞60" -> "修正台詞60"');
        expect(secondSystem).not.toContain('Suspected foreign-language leakage');
    });

    it('restores original text when the model introduces a duplicate line and bisects when multiple lines shift', async () => {
        const complete = vi.fn(async (_system: string, user: string): Promise<LlmCompletionResult> => {
            const input = JSON.parse(user) as Array<{ i: number; raw: string }>;
            if (input.length === 3) {
                return {
                    ok: true,
                    text: JSON.stringify([
                        { i: 1, text: input[1]?.raw },
                        { i: 2, text: input[2]?.raw },
                        { i: 3, text: input[2]?.raw }
                    ])
                };
            }
            return {
                ok: true,
                text: JSON.stringify(
                    input.map((entry) => {
                        return { i: entry.i, text: `直_${entry.raw}` };
                    })
                )
            };
        });
        const result = await proofreadCues(['まさか人さらい', '親父、心配するだろうな', '皇子のご誕生です'], { audioLanguage: 'Japanese' }, { complete });
        expect(result).toEqual({ ok: true, texts: ['直_まさか人さらい', '直_親父、心配するだろうな', '直_皇子のご誕生です'] });
        expect(complete.mock.calls.length).toBeGreaterThanOrEqual(4);
    });

    it('keeps the original line when a single introduced duplicate appears in a batch', async () => {
        const complete = vi.fn(async (): Promise<LlmCompletionResult> => {
            return {
                ok: true,
                text: JSON.stringify([
                    { i: 1, text: '申し訳ないのですが、医官は今、皇子の診察にかかりきりでして。' },
                    { i: 2, text: '申し訳ないのですが、医官は今、皇子の診察にかかりきりでして。' }
                ])
            };
        });
        const result = await proofreadCues(['申し訳ないのですが。', '医官は今、皇子の処置にかかりきりでして。'], { audioLanguage: 'Japanese' }, { complete });
        expect(result).toEqual({
            ok: true,
            texts: ['申し訳ないのですが、医官は今、皇子の診察にかかりきりでして。', '医官は今、皇子の処置にかかりきりでして。']
        });
        expect(complete).toHaveBeenCalledTimes(1);
    });

    it('retries on RATE_LIMITED and rejects mismatched index ids before bisecting', async () => {
        const sleep = vi.fn(async () => {
            return undefined;
        });
        let calls = 0;
        const complete = vi.fn(async (_system: string, user: string): Promise<LlmCompletionResult> => {
            calls += 1;
            const input = JSON.parse(user) as Array<{ i: number; raw: string }>;
            if (calls === 1) {
                return { ok: false, error: { code: 'RATE_LIMITED', raw: 'slow down', retryAfterSeconds: 3 } };
            }
            if (input.length === 2) {
                return { ok: true, text: JSON.stringify([{ i: 2, text: 'swapped' }, { i: 1, text: 'swapped' }]) };
            }
            return { ok: true, text: JSON.stringify([{ i: 1, text: `ok-${input[0]?.raw}` }]) };
        });
        const result = await proofreadCues(['あ', 'い'], { audioLanguage: 'Japanese' }, { complete, sleep });
        expect(result).toEqual({ ok: true, texts: ['ok-あ', 'ok-い'] });
        expect(sleep).toHaveBeenCalledWith(3000, undefined);
        expect(calls).toBe(5);
    });

    it('returns CANCELLED when signal is aborted and propagates non-rate-limit errors', async () => {
        const controller = new AbortController();
        controller.abort();
        const complete = vi.fn();
        expect(await proofreadCues(['a'], { audioLanguage: 'Japanese' }, { complete, signal: controller.signal })).toEqual({
            ok: false,
            error: { code: 'CANCELLED', raw: 'The subtitle proofreading was cancelled.' }
        });
        expect(complete).not.toHaveBeenCalled();

        const failing = vi.fn(async (): Promise<LlmCompletionResult> => {
            return { ok: false, error: { code: 'INVALID_TOKEN', raw: 'bad key' } };
        });
        expect(await proofreadCues(['a'], { audioLanguage: 'Japanese' }, { complete: failing })).toEqual({
            ok: false,
            error: { code: 'INVALID_TOKEN', raw: 'bad key' }
        });
    });

    it('keeps the original line when a single-line batch still cannot be parsed cleanly', async () => {
        const complete = vi.fn(async (): Promise<LlmCompletionResult> => {
            return { ok: true, text: 'not json' };
        });
        expect(await proofreadCues(['元の台詞'], { audioLanguage: 'Japanese' }, { complete })).toEqual({
            ok: true,
            texts: ['元の台詞']
        });
        expect(complete).toHaveBeenCalledTimes(2);
    });
});
