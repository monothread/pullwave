import type { LlmCompletionResult } from '@shared/llm';
import {
    createTranslatedBatches,
    DEFAULT_RATE_LIMIT_WAIT_SECONDS,
    estimateTranslation,
    HALVES_FROM_CUES,
    MAX_ATTEMPTS,
    MAX_BATCH_CHARACTERS,
    MAX_BATCH_CUES,
    MAX_KEPT_BATCHES,
    PROMPT_TOKENS,
    MAX_RATE_LIMIT_WAIT_SECONDS,
    MAX_RATE_LIMIT_WAITS,
    parseIndexedAnswer,
    splitIntoBatches,
    systemPromptFor,
    translateTexts,
    type TranslatorDependencies
} from '@main/services/subtitleTranslator';

interface InputItem {
    i: number;
    source: string;
}

function answer(texts: string[]): LlmCompletionResult {
    return {
        ok: true,
        text: JSON.stringify(texts.map((text, index) => {
            return { i: index + 1, text };
        }))
    };
}

function payloadOf(texts: string[]): string {
    return JSON.stringify(texts.map((source, index) => {
        return { i: index + 1, source };
    }));
}

function parseSources(user: string): string[] {
    return (JSON.parse(user) as InputItem[]).map((item) => {
        return item.source;
    });
}

function bracketing(): TranslatorDependencies['complete'] {
    return vi.fn(async (_system: string, user: string): Promise<LlmCompletionResult> => {
        return answer(parseSources(user).map((text) => {
            return `[${text}]`;
        }));
    });
}

describe('systemPromptFor', () => {
    function roleFor(language: string): string {
        return `You are a professional translator of anime subtitles.\nThe user sends a JSON array of objects [{"i": number, "source": string}] representing subtitle lines in chronological order. Translate each "source" into ${language}.`;
    }

    const RULES = [
        'Rules:',
        '- Grammatical gender, speaker, and perspective consistency: Pay extreme attention to the grammatical gender of the speaker, the addressee, and anyone referred to (adjectives, participles, pronouns, articles, and greetings). Track who is speaking ("I") and who is being addressed ("you") turn by turn across every line of a scene using the character genders and aliases in the series reference, speaker labels when provided, vocatives, source pronouns, speech styles, and surrounding dialogue. Keep each character\'s grammatical gender and formality consistent across consecutive lines (never flip a speaker\'s gender mid-monologue or mid-scene), and strictly preserve grammatical person and possessive pronouns (never swap first-person vs. second-person possessives such as "my" vs. "your"). Only when gender is genuinely impossible to determine from context, prefer a natural gender-neutral phrasing instead of guessing.',
        '- Dialogue and split sentences: Keep the meaning, tone, and register of spoken dialogue. When a cue has two speakers (such as lines starting with "- "), keep the dashes and keep each speaker\'s gender and voice distinct. When one sentence spans consecutive cues, translate them as one coherent sentence so gender, tense, and syntax agree across the split while keeping the exact same number of entries.',
        '- Subtitle readability: Keep translations natural and concise so they can be read comfortably at spoken pace without adding filler or inflating short lines.',
        '- Names, titles, and honorifics: Keep names of people, places, groups, and techniques consistent in every line. Translate recurring titles, ranks, and forms of address (such as Lady, Sir, Lord, Master, Captain, Hero, Guide) consistently across the entire episode — never mixing a translated form in one line and an untranslated form in another. Keep Japanese honorifics such as -san, -kun, -chan, -sama, -senpai, and -sensei attached to names when present in the source; do not translate or drop them.',
        '- Formatting and output: Strict 1:1 alignment: each output object must correspond ONLY to the exact same input item "i". Keep line breaks (\\n) and any markup tags such as <i>...</i> where they are. Never shift, move, swap, merge, split, duplicate, add, or drop entries between adjacent items, and do not explain anything. Answer with only a JSON array of objects [{"i": number, "text": string}] containing every input "i" exactly once in the same order, with no code fences.'
    ].join('\n');
    const CJK_RULE = '- Punctuation: use fullwidth punctuation (？, ！) consistently.';
    const RECOGNITION =
        'They come from automatic speech recognition and may contain mistakes such as homophones, misheard names, wrong kanji, or a sentence split across adjacent lines. Use surrounding lines and the series reference to recover what was actually said before translating.';
    const CONTEXT = {
        title: 'Death Parade',
        nativeTitle: 'デス・パレード',
        synopsis: 'Souls are judged at Quindecim.',
        characters: [{ full: 'Decim', native: 'デキム', gender: 'Male' }]
    };
    const REFERENCE =
        'Series reference (use these official spellings, character genders, and terminology):\nSeries: Death Parade (デス・パレード)\nPremise: Souls are judged at Quindecim.\nCharacters: Decim (デキム, Male)';
    const CONTINUITY = 'Previous translated lines for continuity only (maintain the same character gender, formality, and terminology; do NOT include these lines in your output):';
    const LABELS =
        "Speaker labels for the entries in this batch (1-based index matching the input array; use them to keep each speaker's grammatical gender and voice consistent, and NEVER write speaker labels in the output):";

    function prompt(...sections: string[]): string {
        return sections.join('\n\n');
    }

    it.each(['Portuguese (Brazil)', 'Spanish'])('has the role and the rules to translate into %s', (language) => {
        expect(systemPromptFor(language)).toBe(prompt(roleFor(language), RULES));
    });

    it.each([
        ['Frieren', prompt(roleFor('Spanish'), 'Series: Frieren', RULES)],
        ['  Frieren ', prompt(roleFor('Spanish'), 'Series: Frieren', RULES)],
        ['  ', prompt(roleFor('Spanish'), RULES)],
        [null, prompt(roleFor('Spanish'), RULES)]
    ])('says the name of the series when it is known (%j)', (seriesTitle, expected) => {
        expect(systemPromptFor('Spanish', undefined, null, { seriesTitle })).toBe(expected);
    });

    it('says the lines were heard from the audio of the series, and its name only once', () => {
        expect(systemPromptFor('Spanish', { title: 'Tsukimichi' }, null, { seriesTitle: 'Tsukimichi' })).toBe(prompt(roleFor('Spanish'), `The lines were transcribed from the audio of the series "Tsukimichi". ${RECOGNITION}`, RULES));
    });

    it('says the lines were heard from the audio of an episode when the series has no name', () => {
        expect(systemPromptFor('Spanish', { title: null })).toBe(prompt(roleFor('Spanish'), `The lines were transcribed from the audio of an episode. ${RECOGNITION}`, RULES));
    });

    it('has what is known of the series in place of its name', () => {
        expect(systemPromptFor('Spanish', undefined, CONTEXT, { seriesTitle: 'death.parade' })).toBe(prompt(roleFor('Spanish'), REFERENCE, RULES));
    });

    it('has everything in its order: the series, the rules, the lines before and who speaks', () => {
        expect(
            systemPromptFor('Spanish', { title: 'Death Parade' }, CONTEXT, {
                previousLines: [
                    { source: 'Welcome.', translated: 'Bienvenido.', speaker: 'spk_0' },
                    { source: 'Thanks.', translated: 'Gracias.', speaker: null },
                    { source: 'Bye.', translated: 'Adiós.' }
                ],
                speakers: ['spk_0', null, '']
            })
        ).toBe(
            prompt(
                roleFor('Spanish'),
                `The lines were transcribed from the audio of the series "Death Parade". ${RECOGNITION}`,
                REFERENCE,
                RULES,
                `${CONTINUITY}\n1. [spk_0] "Welcome." -> "Bienvenido."\n2. "Thanks." -> "Gracias."\n3. "Bye." -> "Adiós."`,
                `${LABELS}\n1: spk_0, 2: ?, 3: ?`
            )
        );
    });

    it.each([[[]], [[null, null]], [['', null]]])('says nothing of the lines before and of who speaks when there are none (%j)', (speakers) => {
        expect(systemPromptFor('Spanish', undefined, null, { previousLines: [], speakers })).toBe(prompt(roleFor('Spanish'), RULES));
    });

    it('adds the CJK punctuation rule for Japanese targets and leakage ids when provided', () => {
        expect(systemPromptFor('Japanese', { title: 'Test' }, null, { foreignLeakageIndices: [2, 5] })).toBe(
            prompt(
                roleFor('Japanese'),
                `The lines were transcribed from the audio of the series "Test". ${RECOGNITION}`,
                `${RULES}\n${CJK_RULE}`,
                'Suspected foreign-language leakage item ids ("i"): 2, 5. Recover the intended spoken phrase using surrounding items before translating.'
            )
        );
    });
});

describe('splitIntoBatches', () => {
    it('gives nothing for no texts', () => {
        expect(splitIntoBatches([])).toEqual([]);
    });

    it('keeps few short texts in one batch', () => {
        expect(splitIntoBatches(['a', 'b', 'c'])).toEqual([['a', 'b', 'c']]);
    });

    function lines(count: number): string[] {
        return Array.from({ length: count }, (_value, index) => {
            return `t${index}`;
        });
    }

    it('has the limits of the halves and of a batch', () => {
        expect([HALVES_FROM_CUES, MAX_BATCH_CUES, MAX_BATCH_CHARACTERS]).toEqual([60, 120, 9000]);
    });

    it('keeps a subtitle shorter than the halves in one batch', () => {
        const texts = lines(HALVES_FROM_CUES - 1);
        expect(splitIntoBatches(texts)).toEqual([texts]);
    });

    it('cuts an episode in two halves of the same size', () => {
        const texts = lines(200);
        expect(splitIntoBatches(texts)).toEqual([texts.slice(0, 100), texts.slice(100)]);
    });

    it('gives the first half the line left over when they do not divide evenly', () => {
        const texts = lines(HALVES_FROM_CUES + 1);
        expect(splitIntoBatches(texts)).toEqual([texts.slice(0, 31), texts.slice(31)]);
    });

    it('cuts a subtitle in more parts of the same size when a half would pass the most lines a batch takes', () => {
        const texts = lines(MAX_BATCH_CUES * 2 + 1);
        const batches = splitIntoBatches(texts);
        expect(batches.map((batch) => {
            return batch.length;
        })).toEqual([81, 80, 80]);
        expect(batches.flat()).toEqual(texts);
    });

    it('cuts a subtitle in more parts when the halves would pass the most characters a batch takes', () => {
        const texts = Array.from({ length: 100 }, () => {
            return 'x'.repeat(200);
        });
        expect(splitIntoBatches(texts).map((batch) => {
            return batch.length;
        })).toEqual([34, 33, 33]);
    });

    it('cuts again a part whose lines are long enough to pass the most characters', () => {
        const long = 'x'.repeat(MAX_BATCH_CHARACTERS - 1);
        expect(splitIntoBatches([long, 'ab', 'cd'])).toEqual([[long], ['ab'], ['cd']]);
    });

    it('gives a text that is longer than a batch a batch of its own', () => {
        const huge = 'y'.repeat(MAX_BATCH_CHARACTERS + 10);
        expect(splitIntoBatches([huge, 'a'])).toEqual([[huge], ['a']]);
    });

    it('keeps the order of the texts', () => {
        const texts = Array.from({ length: MAX_BATCH_CUES * 2 + 3 }, (_value, index) => {
            return `t${index}`;
        });
        expect(splitIntoBatches(texts).flat()).toEqual(texts);
    });
});

describe('estimateTranslation', () => {
    it('counts the instructions by their length', () => {
        expect(PROMPT_TOKENS).toBe(Math.ceil(systemPromptFor('Portuguese (Brazil)').length / 4));
    });

    it('counts the requests and about the tokens of what goes and what comes back, plus the instructions', () => {
        expect(estimateTranslation(['abcd', 'efgh'])).toEqual({ batches: 1, approxTokens: 2 * 2 + PROMPT_TOKENS });
    });

    it('rounds the tokens of the text up', () => {
        expect(estimateTranslation(['abcde'])).toEqual({ batches: 1, approxTokens: 2 * 2 + PROMPT_TOKENS });
    });

    it('adds the instructions again for every request: twice for an episode in two halves', () => {
        const texts = Array.from({ length: HALVES_FROM_CUES }, () => {
            return 'abcd';
        });
        expect(estimateTranslation(texts)).toEqual({ batches: 2, approxTokens: HALVES_FROM_CUES * 2 + 2 * PROMPT_TOKENS });
    });

    it('is nothing for no text', () => {
        expect(estimateTranslation([])).toEqual({ batches: 0, approxTokens: 0 });
    });
});

describe('parseIndexedAnswer', () => {
    it('reads indexed objects in sequential order and drops empty lines including CRLF', () => {
        expect(parseIndexedAnswer('[{"i":1,"text":"a"},{"i":2,"text":"b\\r\\n\\r\\nc"}]', 2)).toEqual(['a', 'b\nc']);
        expect(parseIndexedAnswer('[]', 0)).toEqual([]);
    });

    it.each([
        ['a code fence with the language', '```json\n[{"i":1,"text":"a"},{"i":2,"text":"b"}]\n```'],
        ['a code fence without it', '```\n[{"i":1,"text":"a"},{"i":2,"text":"b"}]\n```'],
        ['spaces around it', '  \n[{"i":1,"text":"a"},{"i":2,"text":"b"}]\n  ']
    ])('reads indexed objects inside %s', (_name, text) => {
        expect(parseIndexedAnswer(text, 2)).toEqual(['a', 'b']);
    });

    it.each([
        ['text that is not JSON', 'Here you go: a, b'],
        ['a bare array of strings', '["a","b"]'],
        ['an object', '{"i":1,"text":"a"}'],
        ['wrong length', '[{"i":1,"text":"a"}]'],
        ['out-of-order ids', '[{"i":2,"text":"b"},{"i":1,"text":"a"}]'],
        ['duplicate ids', '[{"i":1,"text":"a"},{"i":1,"text":"b"}]'],
        ['zero-based id', '[{"i":0,"text":"a"},{"i":1,"text":"b"}]'],
        ['null entry', '[null,{"i":2,"text":"b"}]'],
        ['non-string text', '[{"i":1,"text":"a"},{"i":2,"text":2}]'],
        ['nothing', '']
    ])('gives null for %s', (_name, text) => {
        expect(parseIndexedAnswer(text, 2)).toBeNull();
    });
});

describe('translateTexts', () => {
    it('sends indexed JSON objects with the instructions for the language and gives them back in order', async () => {
        const complete = bracketing();
        const result = await translateTexts(['Hello', 'Bye\nnow'], 'Spanish', { complete });
        expect(result).toEqual({ ok: true, texts: ['[Hello]', '[Bye\nnow]'] });
        expect(complete).toHaveBeenCalledTimes(1);
        expect(complete).toHaveBeenCalledWith(systemPromptFor('Spanish'), payloadOf(['Hello', 'Bye\nnow']));
    });

    it('cleans ASS hard-space escapes before sending and normalizes CJK punctuation for Japanese targets', async () => {
        const complete = vi.fn<TranslatorDependencies['complete']>().mockResolvedValueOnce(answer(['何これ?', 'すごい!']));
        const result = await translateTexts(['Hello\\hworld', 'Wow'], 'Japanese', { complete });
        expect(result).toEqual({ ok: true, texts: ['何これ？', 'すごい！'] });
        expect(complete).toHaveBeenCalledWith(systemPromptFor('Japanese'), payloadOf(['Hello world', 'Wow']));
    });

    it('flags suspected foreign-language leakage ids only for recognized CJK speech', async () => {
        const complete = bracketing();
        await translateTexts(['こんにちは', 'Where?'], 'Portuguese (Brazil)', { complete }, { title: 'Test' }, null, { audioLanguage: 'Japanese' });
        expect(complete).toHaveBeenCalledWith(
            systemPromptFor('Portuguese (Brazil)', { title: 'Test' }, null, { foreignLeakageIndices: [2] }),
            payloadOf(['こんにちは', 'Where?'])
        );
    });

    it('tells the model the texts were written from the audio of the series when that is said', async () => {
        const complete = bracketing();
        const result = await translateTexts(['こんにちは'], 'Spanish', { complete }, { title: 'Naruto' });
        expect(result).toEqual({ ok: true, texts: ['[こんにちは]'] });
        expect(complete).toHaveBeenCalledTimes(1);
        expect(complete).toHaveBeenCalledWith(systemPromptFor('Spanish', { title: 'Naruto' }), payloadOf(['こんにちは']));
    });

    it('asks once for each batch and keeps the order across them', async () => {
        const complete = bracketing();
        const texts = Array.from({ length: MAX_BATCH_CUES + 5 }, (_value, index) => {
            return `t${index}`;
        });
        const result = await translateTexts(texts, 'French', { complete });
        expect(complete).toHaveBeenCalledTimes(2);
        expect(result).toEqual({
            ok: true,
            texts: texts.map((text) => {
                return `[${text}]`;
            })
        });
    });

    it('does not send the empty texts and keeps them where they were', async () => {
        const complete = bracketing();
        const result = await translateTexts(['', 'Hi', '  ', 'Yo'], 'German', { complete });
        expect(complete).toHaveBeenCalledWith(systemPromptFor('German'), payloadOf(['Hi', 'Yo']));
        expect(result).toEqual({ ok: true, texts: ['', '[Hi]', '  ', '[Yo]'] });
    });

    it('asks for nothing when there is nothing to translate', async () => {
        const complete = bracketing();
        expect(await translateTexts(['', ' '], 'German', { complete })).toEqual({ ok: true, texts: ['', ' '] });
        expect(await translateTexts([], 'German', { complete })).toEqual({ ok: true, texts: [] });
        expect(complete).not.toHaveBeenCalled();
    });

    it('tells how far it is, counting the empty texts as done', async () => {
        const onProgress = vi.fn();
        const texts = ['', ...Array.from({ length: 80 }, (_value, index) => {
            return `t${index}`;
        })];
        await translateTexts(texts, 'Italian', { complete: bracketing(), onProgress });
        expect(onProgress.mock.calls).toEqual([
            [0, texts.length],
            [41, texts.length],
            [texts.length, texts.length]
        ]);
    });

    describe('when the list that comes back is wrong', () => {
        it('asks again for the same batch and takes the right answer', async () => {
            const complete = vi.fn<TranslatorDependencies['complete']>()
                .mockResolvedValueOnce(answer(['only one']))
                .mockResolvedValueOnce(answer(['A', 'B']));
            expect(await translateTexts(['a', 'b'], 'Spanish', { complete })).toEqual({ ok: true, texts: ['A', 'B'] });
            expect(MAX_ATTEMPTS).toBe(2);
            expect(complete).toHaveBeenCalledTimes(2);
            expect(complete.mock.calls.map((call) => {
                return call[1];
            })).toEqual([payloadOf(['a', 'b']), payloadOf(['a', 'b'])]);
        });

        it('retries and bisects a batch when the model duplicates a long translated line across distinct sources', async () => {
            const complete = vi.fn(async (_system: string, user: string): Promise<LlmCompletionResult> => {
                const texts = parseSources(user);
                if (texts.length > 1) {
                    return answer(texts.map(() => {
                        return 'Frase duplicada';
                    }));
                }
                return answer(texts.map((text) => {
                    return `OK:${text}`;
                }));
            });
            const result = await translateTexts(['first line', 'second line'], 'Spanish', { complete });
            expect(result).toEqual({ ok: true, texts: ['OK:first line', 'OK:second line'] });
            expect(complete.mock.calls.map((call) => {
                return call[1];
            })).toEqual([
                payloadOf(['first line', 'second line']),
                payloadOf(['first line', 'second line']),
                payloadOf(['first line']),
                payloadOf(['second line'])
            ]);
        });

        it('does not treat identical ASS-escaped sources or short non-CJK duplicates as shifts, and detects short CJK duplicates', async () => {
            const escaped = vi.fn(async (): Promise<LlmCompletionResult> => {
                return answer(['Olá, mundo!', 'Olá, mundo!']);
            });
            expect(await translateTexts(['Hello\\hworld', 'Hello world'], 'Portuguese (Brazil)', { complete: escaped })).toEqual({
                ok: true,
                texts: ['Olá, mundo!', 'Olá, mundo!']
            });
            expect(escaped).toHaveBeenCalledTimes(1);

            const shortLatin = vi.fn(async (): Promise<LlmCompletionResult> => {
                return answer(['Sim!', 'Sim!']);
            });
            expect(await translateTexts(['Yes.', 'Yeah.'], 'Portuguese (Brazil)', { complete: shortLatin })).toEqual({
                ok: true,
                texts: ['Sim!', 'Sim!']
            });
            expect(shortLatin).toHaveBeenCalledTimes(1);

            const shortCjk = vi.fn(async (_system: string, user: string): Promise<LlmCompletionResult> => {
                const sources = parseSources(user);
                return sources.length > 1
                    ? answer(['何してるの？', '何してるの？'])
                    : answer(sources.map((text) => {
                          return `J:${text}`;
                      }));
            });
            expect(await translateTexts(['First line', 'Second line'], 'Japanese', { complete: shortCjk })).toEqual({
                ok: true,
                texts: ['J:First line', 'J:Second line']
            });
            expect(shortCjk).toHaveBeenCalledTimes(4);
        });

        it('retries and bisects when the model returns a blank translation for a non-empty source', async () => {
            const complete = vi.fn<TranslatorDependencies['complete']>()
                .mockResolvedValueOnce(answer(['   ']))
                .mockResolvedValueOnce(answer(['Hola']));
            expect(await translateTexts(['Hello'], 'Spanish', { complete })).toEqual({ ok: true, texts: ['Hola'] });
            expect(complete).toHaveBeenCalledTimes(2);
        });

        it('omits foreign-language leakage ids when recognized speech context is absent', async () => {
            const complete = bracketing();
            await translateTexts(['こんにちは', 'Where?'], 'Portuguese (Brazil)', { complete }, undefined, null, { audioLanguage: 'Japanese' });
            expect(vi.mocked(complete).mock.calls[0]?.[0]).not.toContain('foreign-language leakage');
        });

        it('cuts the batch in two when it keeps coming wrong, and asks for each half', async () => {
            const complete = vi.fn(async (_system: string, user: string): Promise<LlmCompletionResult> => {
                const texts = parseSources(user);
                return texts.length > 2 ? answer(['wrong size']) : answer(texts.map((text) => {
                    return text.toUpperCase();
                }));
            });
            const result = await translateTexts(['a', 'b', 'c', 'd'], 'Spanish', { complete });
            expect(result).toEqual({ ok: true, texts: ['A', 'B', 'C', 'D'] });
            expect(complete.mock.calls.map((call) => {
                return call[1];
            })).toEqual([
                ...Array.from({ length: MAX_ATTEMPTS }, () => {
                    return payloadOf(['a', 'b', 'c', 'd']);
                }),
                payloadOf(['a', 'b']),
                payloadOf(['c', 'd'])
            ]);
        });

        it('cuts an odd batch with the bigger half first', async () => {
            const complete = vi.fn(async (_system: string, user: string): Promise<LlmCompletionResult> => {
                const texts = parseSources(user);
                return texts.length > 2 ? answer([]) : answer(texts);
            });
            await translateTexts(['a', 'b', 'c'], 'Spanish', { complete });
            expect(complete.mock.calls.slice(MAX_ATTEMPTS).map((call) => {
                return call[1];
            })).toEqual([payloadOf(['a', 'b']), payloadOf(['c'])]);
        });

        it('fails when a single line keeps coming wrong', async () => {
            const complete = vi.fn(async (): Promise<LlmCompletionResult> => {
                return { ok: true, text: 'nope' };
            });
            expect(await translateTexts(['a'], 'Spanish', { complete })).toEqual({
                ok: false,
                error: { code: 'BAD_RESPONSE', raw: 'The model did not answer with a translation of the line.' }
            });
            expect(complete).toHaveBeenCalledTimes(MAX_ATTEMPTS);
        });

        it('fails with the error of the second half when the first half went well', async () => {
            const complete = vi.fn(async (_system: string, user: string): Promise<LlmCompletionResult> => {
                const texts = parseSources(user);
                if (texts.length > 2) {
                    return answer([]);
                }
                return texts[0] === 'a' ? answer(['A', 'B']) : { ok: false, error: { code: 'QUOTA_EXCEEDED', raw: 'no credit' } };
            });
            expect(await translateTexts(['a', 'b', 'c', 'd'], 'Spanish', { complete })).toEqual({
                ok: false,
                error: { code: 'QUOTA_EXCEEDED', raw: 'no credit' }
            });
        });
    });

    describe('when the provider fails', () => {
        it.each(['INVALID_TOKEN', 'QUOTA_EXCEEDED', 'MODEL_NOT_FOUND', 'THINKING_LEVEL', 'NETWORK', 'BAD_RESPONSE'] as const)('stops at once on %s, without asking again', async (code) => {
            const complete = vi.fn(async (): Promise<LlmCompletionResult> => {
                return { ok: false, error: { code, raw: 'x' } };
            });
            const texts = Array.from({ length: MAX_BATCH_CUES + 1 }, () => {
                return 'a';
            });
            expect(await translateTexts(texts, 'Spanish', { complete })).toEqual({ ok: false, error: { code, raw: 'x' } });
            expect(complete).toHaveBeenCalledTimes(1);
        });

        it('waits as long as the provider asked and asks again when it is limiting the requests', async () => {
            const sleep = vi.fn(async () => {
                return undefined;
            });
            const complete = vi.fn<TranslatorDependencies['complete']>()
                .mockResolvedValueOnce({ ok: false, error: { code: 'RATE_LIMITED', raw: 'slow', retryAfterSeconds: 7 } })
                .mockResolvedValueOnce(answer(['A']));
            expect(await translateTexts(['a'], 'Spanish', { complete, sleep })).toEqual({ ok: true, texts: ['A'] });
            expect(sleep).toHaveBeenCalledTimes(1);
            expect(sleep).toHaveBeenCalledWith(7000, undefined);
        });

        it('waits a default time when the provider did not say how long, and never more than the longest wait', async () => {
            const sleep = vi.fn(async () => {
                return undefined;
            });
            const complete = vi.fn<TranslatorDependencies['complete']>()
                .mockResolvedValueOnce({ ok: false, error: { code: 'RATE_LIMITED', raw: 'slow' } })
                .mockResolvedValueOnce({ ok: false, error: { code: 'RATE_LIMITED', raw: 'slow', retryAfterSeconds: 3600 } })
                .mockResolvedValueOnce(answer(['A']));
            await translateTexts(['a'], 'Spanish', { complete, sleep });
            expect(sleep.mock.calls).toEqual([[DEFAULT_RATE_LIMIT_WAIT_SECONDS * 1000, undefined], [MAX_RATE_LIMIT_WAIT_SECONDS * 1000, undefined]]);
        });

        it('passes the signal to the wait', async () => {
            const sleep = vi.fn(async () => {
                return undefined;
            });
            const controller = new AbortController();
            const complete = vi.fn<TranslatorDependencies['complete']>()
                .mockResolvedValueOnce({ ok: false, error: { code: 'RATE_LIMITED', raw: 'slow', retryAfterSeconds: 1 } })
                .mockResolvedValueOnce(answer(['A']));
            await translateTexts(['a'], 'Spanish', { complete, sleep, signal: controller.signal });
            expect(sleep).toHaveBeenCalledWith(1000, controller.signal);
        });

        it('gives up after waiting as many times as it may', async () => {
            const sleep = vi.fn(async () => {
                return undefined;
            });
            const limited: LlmCompletionResult = { ok: false, error: { code: 'RATE_LIMITED', raw: 'slow', retryAfterSeconds: 1 } };
            const complete = vi.fn(async (): Promise<LlmCompletionResult> => {
                return limited;
            });
            expect(await translateTexts(['a'], 'Spanish', { complete, sleep })).toEqual(limited);
            expect(sleep).toHaveBeenCalledTimes(MAX_RATE_LIMIT_WAITS);
            expect(complete).toHaveBeenCalledTimes(MAX_RATE_LIMIT_WAITS + 1);
        });

        it('does not count the waits as attempts at a wrong list', async () => {
            const sleep = vi.fn(async () => {
                return undefined;
            });
            const complete = vi.fn<TranslatorDependencies['complete']>()
                .mockResolvedValueOnce(answer([]))
                .mockResolvedValueOnce({ ok: false, error: { code: 'RATE_LIMITED', raw: 'slow', retryAfterSeconds: 1 } })
                .mockResolvedValueOnce(answer(['A']));
            expect(await translateTexts(['a'], 'Spanish', { complete, sleep })).toEqual({ ok: true, texts: ['A'] });
            expect(complete).toHaveBeenCalledTimes(3);
        });

        it('waits for real, and ends the wait early when the signal is aborted', async () => {
            const controller = new AbortController();
            const complete = vi.fn<TranslatorDependencies['complete']>()
                .mockResolvedValueOnce({ ok: false, error: { code: 'RATE_LIMITED', raw: 'slow', retryAfterSeconds: 30 } })
                .mockResolvedValueOnce(answer(['A']));
            const pending = translateTexts(['a'], 'Spanish', { complete, signal: controller.signal });
            await vi.waitFor(() => {
                expect(complete).toHaveBeenCalledTimes(1);
            });
            controller.abort();
            expect(await pending).toEqual({ ok: false, error: { code: 'CANCELLED', raw: 'The translation was cancelled.' } });
            expect(complete).toHaveBeenCalledTimes(1);
        });

        it('really waits the time before asking again', async () => {
            vi.useFakeTimers();
            try {
                const complete = vi.fn<TranslatorDependencies['complete']>()
                    .mockResolvedValueOnce({ ok: false, error: { code: 'RATE_LIMITED', raw: 'slow', retryAfterSeconds: 2 } })
                    .mockResolvedValueOnce(answer(['A']));
                const pending = translateTexts(['a'], 'Spanish', { complete });
                await vi.advanceTimersByTimeAsync(1999);
                expect(complete).toHaveBeenCalledTimes(1);
                await vi.advanceTimersByTimeAsync(1);
                expect(await pending).toEqual({ ok: true, texts: ['A'] });
                expect(complete).toHaveBeenCalledTimes(2);
            } finally {
                vi.useRealTimers();
            }
        });
    });

    describe('when it is cancelled', () => {
        it('does not ask when the signal was aborted already', async () => {
            const controller = new AbortController();
            controller.abort();
            const complete = bracketing();
            expect(await translateTexts(['a'], 'Spanish', { complete, signal: controller.signal })).toEqual({
                ok: false,
                error: { code: 'CANCELLED', raw: 'The translation was cancelled.' }
            });
            expect(complete).not.toHaveBeenCalled();
        });

        it('stops before the next batch', async () => {
            const controller = new AbortController();
            const complete = vi.fn(async (_system: string, user: string): Promise<LlmCompletionResult> => {
                controller.abort();
                return answer(parseSources(user));
            });
            const texts = Array.from({ length: MAX_BATCH_CUES + 1 }, () => {
                return 'a';
            });
            expect(await translateTexts(texts, 'Spanish', { complete, signal: controller.signal })).toEqual({
                ok: false,
                error: { code: 'CANCELLED', raw: 'The translation was cancelled.' }
            });
            expect(complete).toHaveBeenCalledTimes(1);
        });
    });
});

describe('createTranslatedBatches', () => {
    it('keeps a batch, gives it back and forgets it when asked', () => {
        const batches = createTranslatedBatches();
        expect(batches.get('a')).toBeUndefined();
        batches.set('a', ['A']);
        expect(batches.get('a')).toEqual(['A']);
        batches.delete('a');
        expect(batches.get('a')).toBeUndefined();
    });

    it('forgets the oldest batch past its limit, counting a batch kept again as new', () => {
        const batches = createTranslatedBatches(2);
        batches.set('a', ['A']);
        batches.set('b', ['B']);
        batches.set('a', ['A2']);
        batches.set('c', ['C']);
        expect(batches.get('b')).toBeUndefined();
        expect(batches.get('a')).toEqual(['A2']);
        expect(batches.get('c')).toEqual(['C']);
    });

    it('keeps a hundred batches by default', () => {
        expect(MAX_KEPT_BATCHES).toBe(100);
        const batches = createTranslatedBatches();
        Array.from({ length: MAX_KEPT_BATCHES + 1 }, (_value, index) => {
            batches.set(`k${index}`, [`${index}`]);
            return index;
        });
        expect(batches.get('k0')).toBeUndefined();
        expect(batches.get('k1')).toEqual(['1']);
        expect(batches.get(`k${MAX_KEPT_BATCHES}`)).toEqual([`${MAX_KEPT_BATCHES}`]);
    });
});

describe('translateTexts going on after a failure', () => {
    const EPISODE = Array.from({ length: 80 }, (_value, index) => {
        return `line ${index}`;
    });

    it('does not ask again for the half that was translated when the other one failed, and asks anew once the translation was whole', async () => {
        const batches = createTranslatedBatches();
        const failing = vi.fn(async (_system: string, user: string): Promise<LlmCompletionResult> => {
            const texts = parseSources(user);
            if (texts[0] === 'line 40') {
                return { ok: false, error: { code: 'QUOTA_EXCEEDED', raw: 'no credit' } };
            }
            return answer(texts.map((text) => {
                return text.toUpperCase();
            }));
        });
        expect(await translateTexts(EPISODE, 'Spanish', { complete: failing, batches })).toEqual({ ok: false, error: { code: 'QUOTA_EXCEEDED', raw: 'no credit' } });
        expect(failing).toHaveBeenCalledTimes(2);

        const working = bracketing();
        const result = await translateTexts(EPISODE, 'Spanish', { complete: working, batches });
        expect(result).toEqual({
            ok: true,
            texts: EPISODE.map((text, index) => {
                return index < 40 ? text.toUpperCase() : `[${text}]`;
            })
        });
        expect(working).toHaveBeenCalledTimes(1);
        expect(vi.mocked(working).mock.calls[0]?.[1]).toBe(payloadOf(EPISODE.slice(40)));

        const again = bracketing();
        await translateTexts(EPISODE, 'Spanish', { complete: again, batches });
        expect(again).toHaveBeenCalledTimes(2);
    });

    it('does not take a batch kept for another language', async () => {
        const batches = createTranslatedBatches();
        const failing = vi.fn(async (_system: string, user: string): Promise<LlmCompletionResult> => {
            const texts = parseSources(user);
            return texts[0] === 'line 40' ? { ok: false, error: { code: 'NETWORK', raw: 'down' } } : answer(texts);
        });
        await translateTexts(EPISODE, 'Spanish', { complete: failing, batches });

        const german = bracketing();
        await translateTexts(EPISODE, 'German', { complete: german, batches });
        expect(german).toHaveBeenCalledTimes(2);
    });

    it('keeps nothing between translations when it is given nowhere to keep the batches', async () => {
        const failing = vi.fn(async (_system: string, user: string): Promise<LlmCompletionResult> => {
            const texts = parseSources(user);
            return texts[0] === 'line 40' ? { ok: false, error: { code: 'NETWORK', raw: 'down' } } : answer(texts);
        });
        await translateTexts(EPISODE, 'Spanish', { complete: failing });

        const working = bracketing();
        await translateTexts(EPISODE, 'Spanish', { complete: working });
        expect(working).toHaveBeenCalledTimes(2);
    });

    it('keeps the lines before in both halves of a batch that had to be cut', async () => {
        const complete = vi.fn(async (_system: string, user: string): Promise<LlmCompletionResult> => {
            const texts = parseSources(user);
            return texts[0] === 'line 40' && texts.length === 40 ? answer(['wrong length']) : answer(texts);
        });
        expect(await translateTexts(EPISODE, 'Spanish', { complete })).toEqual({ ok: true, texts: EPISODE });
        const asked = complete.mock.calls.map(([system, user]) => {
            const sources = parseSources(user);
            return [system.includes('8. "line 39" -> "line 39"'), system.includes('8. "line 59" -> "line 59"'), sources[0], sources.length];
        });
        expect(asked).toEqual([
            [false, false, 'line 0', 40],
            [true, false, 'line 40', 40],
            [true, false, 'line 40', 40],
            [true, false, 'line 40', 20],
            [false, true, 'line 60', 20]
        ]);
    });

    it('takes the empty lines out of the answers, which would end the line of the subtitle in the file', async () => {
        const complete = vi.fn(async (): Promise<LlmCompletionResult> => {
            return answer(['\n\nUno', 'Dos\n\n \nresto', '<i>Tres</i>\ny', 'Cuatro\n']);
        });
        expect(await translateTexts(['one', 'two', 'three', 'four'], 'Spanish', { complete })).toEqual({ ok: true, texts: ['Uno', 'Dos\nresto', '<i>Tres</i>\ny', 'Cuatro'] });
    });

    it('passes the last 8 translated lines of the previous batch and matching speaker labels to the next batch, including on half-split retries', async () => {
        const complete = bracketing();
        const speakers = EPISODE.map((_line, index) => {
            return `spk_${index}`;
        });
        const labelsOf = (from: number, to: number): string => {
            return speakers.slice(from, to).map((speaker, index) => {
                return `${index + 1}: ${speaker}`;
            }).join(', ');
        };
        const result = await translateTexts(EPISODE, 'Portuguese (Brazil)', { complete }, undefined, null, { speakers });
        expect(result.ok).toBe(true);
        const calls = vi.mocked(complete).mock.calls;
        expect(calls).toHaveLength(2);
        expect(calls[0]?.[0]).not.toContain('Previous translated lines');
        expect(calls[0]?.[0].endsWith(`\n${labelsOf(0, 40)}`)).toBe(true);
        expect(calls[1]?.[0]).toContain('Previous translated lines for continuity only');
        expect(calls[1]?.[0]).toContain('1. [spk_32] "line 32" -> "[line 32]"');
        expect(calls[1]?.[0]).toContain('8. [spk_39] "line 39" -> "[line 39]"');
        expect(calls[1]?.[0].endsWith(`\n${labelsOf(40, EPISODE.length)}`)).toBe(true);
        expect(calls[1]?.[1]).toBe(payloadOf(EPISODE.slice(40)));

        let failedFull = 0;
        const splitting = vi.fn(async (_system: string, user: string): Promise<LlmCompletionResult> => {
            const texts = parseSources(user);
            if (texts.length === 4 && failedFull < 2) {
                failedFull += 1;
                return { ok: true, text: '[{"i":1,"text":"wrong length"}]' };
            }
            return answer(
                texts.map((text) => {
                    return `[${text}]`;
                })
            );
        });
        const splitResult = await translateTexts(['a', 'b', 'c', 'd'], 'Spanish', { complete: splitting }, undefined, null, {
            speakers: ['spk_0', 'spk_1', 'spk_2', 'spk_3']
        });
        expect(splitResult).toEqual({ ok: true, texts: ['[a]', '[b]', '[c]', '[d]'] });
        expect(splitting.mock.calls[2]?.[0]).toContain('1: spk_0, 2: spk_1');
        expect(splitting.mock.calls[3]?.[0]).toContain('1. [spk_0] "a" -> "[a]"');
        expect(splitting.mock.calls[3]?.[0]).toContain('2. [spk_1] "b" -> "[b]"');
        expect(splitting.mock.calls[3]?.[0]).toContain('1: spk_2, 2: spk_3');
    });
});
