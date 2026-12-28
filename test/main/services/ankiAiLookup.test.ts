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
        expect(call[0]).toContain('written strictly in the requested targetLanguage');
        expect(call[0]).toContain('never write the explanation prose in Japanese unless targetLanguage is Japanese');
        expect(call[1]).toBe(JSON.stringify({ term: '食べた', sentence: 'りんごを食べた。', targetLanguage: 'Portuguese' }));
        expect(call[2]).toBeInstanceOf(AbortSignal);
    });

    it('includes aligned reference subtitle context and parses optional subtitleWarning only when non-empty', async () => {
        expect(
            parseAiLookupResponse(
                JSON.stringify({
                    expression: '白粉',
                    reading: 'おしろい',
                    meanings: ['pó facial'],
                    note: '',
                    sentenceTranslation: 'Pó facial é veneno.',
                    sentenceTranslationHighlight: 'Pó facial',
                    subtitleWarning: 'Provável erro de reconhecimento: "おしろいとく" deveria ser "おしろいは毒".'
                })
            )
        ).toEqual({
            expression: '白粉',
            reading: 'おしろい',
            meanings: ['pó facial'],
            note: '',
            sentenceTranslation: 'Pó facial é veneno.',
            sentenceTranslationHighlight: 'Pó facial',
            subtitleWarning: 'Provável erro de reconhecimento: "おしろいとく" deveria ser "おしろいは毒".'
        });

        expect(
            parseAiLookupResponse(
                JSON.stringify({
                    expression: '猫',
                    reading: 'ねこ',
                    meanings: ['gato'],
                    note: '',
                    sentenceTranslation: 'Gato.',
                    sentenceTranslationHighlight: 'Gato',
                    subtitleWarning: '   '
                })
            )
        ).toEqual({
            expression: '猫',
            reading: 'ねこ',
            meanings: ['gato'],
            note: '',
            sentenceTranslation: 'Gato.',
            sentenceTranslationHighlight: 'Gato'
        });

        const ask = vi.fn(async () => {
            return {
                ok: true as const,
                text: JSON.stringify({
                    expression: '白粉',
                    reading: 'おしろい',
                    meanings: ['face powder'],
                    note: 'noun',
                    sentenceTranslation: 'Face powder is poison.',
                    sentenceTranslationHighlight: 'Face powder',
                    subtitleWarning: 'Likely ASR error: "おしろいとく" should be "おしろいは毒".'
                })
            };
        });
        const response = await lookupAnkiTermWithAi(
            { term: 'おしろいとく', sentence: 'おしろいとく。', targetLanguage: 'English' },
            () => {
                return { ok: true, ask };
            },
            undefined,
            { label: 'English', text: 'Face powder is poison.' }
        );
        expect(response).toEqual({
            ok: true,
            result: {
                expression: '白粉',
                reading: 'おしろい',
                meanings: ['face powder'],
                note: 'noun',
                sentenceTranslation: 'Face powder is poison.',
                sentenceTranslationHighlight: 'Face powder',
                subtitleWarning: 'Likely ASR error: "おしろいとく" should be "おしろいは毒".'
            }
        });
        const call = ask.mock.calls[0] as unknown as [string, string, AbortSignal];
        expect(call[0]).toContain('subtitleWarning');
        expect(call[1]).toBe(
            JSON.stringify({
                term: 'おしろいとく',
                sentence: 'おしろいとく。',
                targetLanguage: 'English',
                referenceLanguage: 'English',
                referenceSubtitle: 'Face powder is poison.'
            })
        );
    });

    it('omits reference prompt for blank reference text, clamps long references, and ignores non-string subtitleWarning', async () => {
        expect(
            parseAiLookupResponse(
                JSON.stringify({
                    expression: '猫',
                    reading: 'ねこ',
                    meanings: ['cat'],
                    note: '',
                    sentenceTranslation: 'Cat.',
                    sentenceTranslationHighlight: 'Cat',
                    subtitleWarning: 123
                })
            )
        ).toEqual({
            expression: '猫',
            reading: 'ねこ',
            meanings: ['cat'],
            note: '',
            sentenceTranslation: 'Cat.',
            sentenceTranslationHighlight: 'Cat'
        });
        const longWarning = 'w'.repeat(500);
        expect(
            parseAiLookupResponse(
                JSON.stringify({
                    expression: '猫',
                    reading: 'ねこ',
                    meanings: ['cat'],
                    note: '',
                    sentenceTranslation: 'Cat.',
                    sentenceTranslationHighlight: 'Cat',
                    subtitleWarning: longWarning
                })
            )?.subtitleWarning
        ).toBe('w'.repeat(400));

        const ask = vi.fn(async () => {
            return {
                ok: true as const,
                text: JSON.stringify({
                    expression: '猫',
                    reading: 'ねこ',
                    meanings: ['cat'],
                    note: '',
                    sentenceTranslation: 'Cat.',
                    sentenceTranslationHighlight: 'Cat'
                })
            };
        });
        await lookupAnkiTermWithAi(
            { term: '猫', sentence: '猫。', targetLanguage: 'English' },
            () => {
                return { ok: true, ask };
            },
            undefined,
            { label: 'English', text: '   ' }
        );
        expect((ask.mock.calls[0] as unknown as [string, string])[0]).not.toContain('subtitleWarning');
        expect(JSON.parse((ask.mock.calls[0] as unknown as [string, string])[1])).toEqual({
            term: '猫',
            sentence: '猫。',
            targetLanguage: 'English'
        });

        await lookupAnkiTermWithAi(
            { term: '猫', sentence: '猫。', targetLanguage: 'English' },
            () => {
                return { ok: true, ask };
            },
            undefined,
            { label: 'English', text: 'x'.repeat(1200) }
        );
        expect(JSON.parse((ask.mock.calls[1] as unknown as [string, string])[1]).referenceSubtitle).toBe('x'.repeat(1000));
    });
});
