import { describe, expect, it, vi } from 'vitest';
import { lookupAnkiTermWithAi, parseAiLookupResponse } from '@main/services/ankiAiLookup';

describe('ankiAiLookup', () => {
    it('parses JSON responses with and without markdown code fences', () => {
        const raw = '```json\n{"expression":"食べる","reading":"たべる","meanings":["comer"],"note":"forma passada","sentenceTranslation":"Eu comi.","sentenceTranslationHighlight":"comi"}\n```';
        expect(parseAiLookupResponse(raw)).toEqual({
            expression: '食べる',
            reading: 'たべる',
            meanings: ['comer'],
            note: 'forma passada',
            sentenceTranslation: 'Eu comi.',
            sentenceTranslationHighlight: 'comi'
        });
        expect(parseAiLookupResponse('invalid')).toBeNull();
        expect(parseAiLookupResponse('{"expression":"","reading":"","meanings":[],"sentenceTranslation":""}')).toBeNull();
    });

    it('returns setup gaps when LLM access is not configured', async () => {
        const result = await lookupAnkiTermWithAi(
            { term: '食べた', sentence: 'りんごを食べた。', targetLanguage: 'Portuguese' },
            () => {
                return { ok: false, reason: 'no-token' };
            }
        );
        expect(result).toEqual({ ok: false, reason: 'no-token' });
    });

    it('rejects blank requests and forwards valid prompts to the LLM', async () => {
        const ask = vi.fn(async () => {
            return {
                ok: true as const,
                text: JSON.stringify({
                    expression: '食べる',
                    reading: 'たべる',
                    meanings: ['comer'],
                    note: 'passado simples',
                    sentenceTranslation: 'Comi uma maçã.',
                    sentenceTranslationHighlight: 'Comi'
                })
            };
        });

        expect(await lookupAnkiTermWithAi({ term: ' ', sentence: 'a', targetLanguage: 'English' }, () => {
            return { ok: true, ask };
        })).toEqual({ ok: false, reason: 'invalid' });

        const ok = await lookupAnkiTermWithAi(
            { term: '食べた', sentence: 'りんごを食べた。', targetLanguage: 'Portuguese' },
            () => {
                return { ok: true, ask };
            }
        );
        expect(ok).toEqual({
            ok: true,
            result: {
                expression: '食べる',
                reading: 'たべる',
                meanings: ['comer'],
                note: 'passado simples',
                sentenceTranslation: 'Comi uma maçã.',
                sentenceTranslationHighlight: 'Comi'
            }
        });
        expect(ask).toHaveBeenCalledTimes(1);
        const call = ask.mock.calls[0] as unknown as [string, string, AbortSignal];
        expect(call[0]).toContain('Japanese language dictionary and grammar assistant');
        expect(call[1]).toBe(JSON.stringify({ term: '食べた', sentence: 'りんごを食べた。', targetLanguage: 'Portuguese' }));
        expect(call[2]).toBeInstanceOf(AbortSignal);
    });
});
