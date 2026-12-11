import {
    bcp47LanguageOf,
    extractWordsFromInteraction,
    groupWordsIntoCues,
    parseOffsetSeconds,
    transcribedCuesToVtt,
    transcribeWithGeminiTranscribe,
    type GeminiTranscribeRequest,
    type TranscribedCue,
    type WordTiming
} from '@main/services/geminiTranscribe';
import type { LlmFetch } from '@main/services/llmProviders';

interface Call {
    url: string;
    init: RequestInit;
}

const AUDIO = new Uint8Array([0x49, 0x44, 0x33, 1, 2, 3]);
const BASE: GeminiTranscribeRequest = {
    baseUrl: '',
    model: 'gemini-transcribe-1',
    token: 'gem-secret',
    languageCode: 'ja',
    audio: AUDIO
};

function fakeFetch(response: Response | Error): { fetchImpl: LlmFetch; calls: Call[] } {
    const calls: Call[] = [];
    const fetchImpl: LlmFetch = (url, init) => {
        calls.push({ url, init });
        return response instanceof Error ? Promise.reject(response) : Promise.resolve(response);
    };
    return { fetchImpl, calls };
}

describe('bcp47LanguageOf', () => {
    it.each([
        ['ru', 'ru-RU'],
        ['ja', 'ja-JP'],
        ['en', 'en-US'],
        ['pt', 'pt-BR'],
        ['zh', 'zh-CN'],
        ['ko', 'ko-KR'],
        ['es', 'es-ES'],
        ['ja-JP', 'ja-JP']
    ])('maps %s to %s', (code, expected) => {
        expect(bcp47LanguageOf(code)).toBe(expected);
    });
});

describe('parseOffsetSeconds', () => {
    it.each([
        [0, 0],
        [1.25, 1.25],
        ['0.4s', 0.4],
        ['12.345s', 12.345],
        ['5.5', 5.5],
        ['01:02.500', 62.5],
        ['01:02:03.500', 3723.5]
    ])('parses %p as %d', (raw, expected) => {
        expect(parseOffsetSeconds(raw)).toBeCloseTo(expected, 6);
    });

    it.each([-1, Number.NaN, '', 'invalid', null, undefined])('rejects %p', (raw) => {
        expect(parseOffsetSeconds(raw)).toBeNull();
    });
});

describe('extractWordsFromInteraction', () => {
    it('extracts words from top-level word_info sorted by start time', () => {
        const words = extractWordsFromInteraction({
            status: 'completed',
            word_info: [
                { word: 'world.', start_offset: '0.6s', end_offset: '1.1s', speaker_label: 'spk_0' },
                { word: 'Hello', start_offset: '0.1s', end_offset: '0.5s', speaker_label: 'spk_0' }
            ]
        });
        expect(words).toEqual([
            { text: 'Hello', start: 0.1, end: 0.5, speaker: 'spk_0' },
            { text: 'world.', start: 0.6, end: 1.1, speaker: 'spk_0' }
        ]);
    });

    it('extracts word_info annotations nested inside outputs and steps', () => {
        const fromOutputs = extractWordsFromInteraction({
            outputs: [
                {
                    annotations: [
                        { type: 'other', text: 'ignored', start_offset: '0s', end_offset: '1s' },
                        { type: 'word_info', text: 'Hi', start_offset: '1.0s', end_offset: '1.4s', speaker: 'spk_1' }
                    ]
                }
            ]
        });
        expect(fromOutputs).toEqual([{ text: 'Hi', start: 1, end: 1.4, speaker: 'spk_1' }]);

        const fromSteps = extractWordsFromInteraction({
            steps: [
                {
                    content: [
                        {
                            annotations: [
                                { text: 'Ok', start_time: 2, end_time: 2.5, speaker_tag: 2 }
                            ]
                        }
                    ]
                }
            ]
        });
        expect(fromSteps).toEqual([{ text: 'Ok', start: 2, end: 2.5, speaker: 'spk_2' }]);
    });

    it('clamps end times and drops words starting at or after maxSeconds', () => {
        const words = extractWordsFromInteraction(
            {
                status: 'completed',
                word_info: [
                    { word: 'Inside', start_offset: '8.5s', end_offset: '12.0s', speaker: 'spk_0' },
                    { word: 'Outside', start_offset: '10.0s', end_offset: '11.0s', speaker: 'spk_0' }
                ]
            },
            10
        );
        expect(words).toEqual([{ text: 'Inside', start: 8.5, end: 10, speaker: 'spk_0' }]);
    });

    it.each([
        ['outputs', { outputs: [{ annotations: [{ text: 'one', start: 0, end: 1 }] }, { annotations: [{ text: 'two', start: 2, end: 3 }] }] }],
        ['contents', { outputs: [{ content: [{ annotations: [{ text: 'one', start: 0, end: 1 }] }, { annotations: [{ text: 'two', start: 2, end: 3 }] }] }] }],
        ['steps', { steps: [{ content: [{ word_info: [{ text: 'one', start: 0, end: 1 }] }] }, { content: [{ word_info: [{ text: 'two', start: 2, end: 3 }] }] }] }]
    ])('reads all the words of an answer in many %s', (_name, body) => {
        expect(extractWordsFromInteraction(body)).toEqual([
            { text: 'one', start: 0, end: 1, speaker: null },
            { text: 'two', start: 2, end: 3, speaker: null }
        ]);
    });

    it('reads the words once when the answer says them in two places', () => {
        const words = [{ type: 'word', text: 'one', start: 0, end: 1, speaker: ' ' }];
        expect(extractWordsFromInteraction({ word_info: words, annotations: words, outputs: [{ annotations: words, content: [{ annotations: words }] }] })).toEqual([{ text: 'one', start: 0, end: 1, speaker: null }]);
    });

    it('gives a word that ends before it starts a moment of its own', () => {
        expect(extractWordsFromInteraction({ word_info: [{ text: 'odd', start: 2, end: 1 }] })).toEqual([{ text: 'odd', start: 2, end: 2.05, speaker: null }]);
    });

    it.each(['failed', 'FAILED', 'incomplete', 'cancelled', 'in_progress', 'requires_action'])('does not take an answer that is "%s" for the whole audio, with words or without', (status) => {
        expect(extractWordsFromInteraction({ status, outputs: [] })).toBeNull();
        expect(extractWordsFromInteraction({ status, word_info: [{ text: 'half', start: 0, end: 1 }] })).toBeNull();
    });

    it.each([
        ['an output', { outputs: [{ text: 'Spoken' }] }],
        ['the content of an output', { outputs: [{ content: [{ text: 'Spoken' }] }] }],
        ['the content of a step', { steps: [{ content: [{ text: 'Spoken' }] }] }]
    ])('does not take a text with no times in %s for silence', (_name, body) => {
        expect(extractWordsFromInteraction({ status: 'completed', ...body })).toBeNull();
    });

    it('returns empty array for silent valid interaction and null when text has no word timestamps or all words are out of bounds', () => {
        expect(extractWordsFromInteraction({ status: 'completed', output_text: '', outputs: [] })).toEqual([]);
        expect(extractWordsFromInteraction({ status: 'completed', output_text: 'Spoken without timestamps' })).toBeNull();
        expect(extractWordsFromInteraction({ status: 'completed', word_info: [{ word: 'Late', start_offset: '20s', end_offset: '21s' }] }, 10)).toBeNull();
        expect(extractWordsFromInteraction('not json')).toBeNull();
    });
});

describe('groupWordsIntoCues', () => {
    it('groups Latin words into natural cues, splitting on speaker change, pauses, and sentence end', () => {
        const cues = groupWordsIntoCues([
            { text: 'Good', start: 0.1, end: 0.3, speaker: 'spk_0' },
            { text: 'morning,', start: 0.35, end: 0.7, speaker: 'spk_0' },
            { text: 'Rit.', start: 0.75, end: 1.1, speaker: 'spk_0' },
            { text: 'Morning', start: 1.2, end: 1.5, speaker: 'spk_1' },
            { text: 'Red', start: 1.55, end: 1.8, speaker: 'spk_1' },
            { text: 'Later', start: 3.0, end: 3.4, speaker: 'spk_1' }
        ]);
        expect(cues).toEqual([
            { start: 0, end: 1, text: 'Good morning, Rit.', speaker: 'spk_0' },
            { start: 1, end: 2, text: 'Morning Red', speaker: 'spk_1' },
            { start: 2.8, end: 3.8, text: 'Later', speaker: 'spk_1' }
        ]);
    });

    it('joins Japanese CJK tokens without inserting spaces and breaks on Japanese punctuation', () => {
        const cues = groupWordsIntoCues([
            { text: 'おはよう', start: 0.2, end: 0.6, speaker: 'spk_0' },
            { text: 'ございます。', start: 0.6, end: 1.2, speaker: 'spk_0' },
            { text: '準備は', start: 1.3, end: 1.7, speaker: 'spk_1' },
            { text: 'いい？', start: 1.7, end: 2.1, speaker: 'spk_1' }
        ]);
        expect(cues).toEqual([
            { start: 0, end: 1.1, text: 'おはようございます。', speaker: 'spk_0' },
            { start: 1.1, end: 2.1, text: '準備はいい？', speaker: 'spk_1' }
        ]);
        expect(transcribedCuesToVtt(cues)).toBe('WEBVTT\n\n00:00:00.000 --> 00:00:01.100\nおはようございます。\n\n00:00:01.100 --> 00:00:02.100\n準備はいい？\n');
    });

    function word(text: string, start: number, end: number, speaker: string | null = 'spk_0'): WordTiming {
        return { text, start, end, speaker };
    }

    function timesOf(cues: readonly TranscribedCue[]): Array<[number, number, string]> {
        return cues.map((cue) => {
            return [Number(cue.start.toFixed(3)), Number(cue.end.toFixed(3)), cue.text];
        });
    }

    function saying(...texts: string[]): string[] {
        return groupWordsIntoCues(
            texts.map((text, index) => {
                return word(text, 10 + index * 0.4, 10.4 + index * 0.4);
            })
        ).map((cue) => {
            return cue.text;
        });
    }

    it.each([
        ['Korean, which has spaces', ['나는', '학교에', '갑니다.'], ['나는 학교에 갑니다.']],
        ['Chinese, which has none', ['我', '去', '学校。'], ['我去学校。']],
        ['Latin words among Japanese ones', ['あの', 'OK', 'です。'], ['あのOKです。']],
        ['punctuation apart', ['Wait', ',', 'Red', '!'], ['Wait, Red!']],
        ['a quote in the middle', ['He', 'said', '"hello', 'there"', 'twice'], ['He said "hello there" twice']]
    ])('puts together the words of %s', (_name, texts, lines) => {
        expect(saying(...texts)).toEqual(lines);
    });

    it.each([
        ['a full stop', ['Go.', 'Now.'], ['Go.', 'Now.']],
        ['an exclamation mark', ['¡Vamos!', 'Ya'], ['¡Vamos!', 'Ya']],
        ['a question mark', ['Você', 'vem?', 'Sim'], ['Você vem?', 'Sim']],
        ['an ellipsis', ['Well…', 'fine'], ['Well…', 'fine']],
        ['a closing bracket after the full stop', ['「行くぞ。」', 'ああ。'], ['「行くぞ。」', 'ああ。']],
        ['a closing quote after the question mark', ['"Really?"', 'Yes'], ['"Really?"', 'Yes']]
    ])('breaks the line after %s, with the same person speaking and no pause', (_name, texts, lines) => {
        expect(saying(...texts)).toEqual(lines);
    });

    it.each(['Mr.', 'Mrs.', 'Dr.', 'Sr.', 'Sra.'])('does not break the line after %s', (title) => {
        expect(saying(title, 'Smith', 'waits.')).toEqual([`${title} Smith waits.`]);
    });

    it.each([
        [48, 1],
        [49, 2]
    ])('fits a line of Latin text of %i characters in %i', (length, count) => {
        expect(saying('a'.repeat(24), 'b'.repeat(length - 25))).toHaveLength(count);
    });

    it.each([
        [24, 1],
        [25, 2]
    ])('fits a line of Japanese text of %i characters in %i', (length, count) => {
        expect(saying('あ'.repeat(12), 'い'.repeat(length - 12))).toHaveLength(count);
    });

    it('lasts until the last of the words that overlap ends', () => {
        expect(timesOf(groupWordsIntoCues([word('wonderful', 10, 11.8), word('day', 10.5, 10.8)]))).toEqual([[9.8, 11.8, 'wonderful day']]);
    });

    it('gives no lines when there are no words', () => {
        expect(groupWordsIntoCues([])).toEqual([]);
    });

    it('leaves the words it was given as they were', () => {
        const words = [word('治す。', 10, 18)];
        groupWordsIntoCues(words);
        expect(words).toEqual([word('治す。', 10, 18)]);
    });

    it('keeps a sentence whole and takes it off the screen when the end of its last word was stretched over the silence', () => {
        const cues = groupWordsIntoCues([word('私が', 173.76, 174.52), word('治す。', 174.52, 182.84), word('リジェネレート。', 182.84, 183.56)]);
        expect(timesOf(cues)).toEqual([
            [173.56, 176.07, '私が治す。'],
            [182.64, 183.84, 'リジェネレート。']
        ]);
    });

    it('finds the pause hidden by a stretched word in the middle of a sentence', () => {
        const cues = groupWordsIntoCues([word('Ruti', 10, 16), word('waited', 16, 16.5)]);
        expect(timesOf(cues)).toEqual([
            [9.8, 11.1, 'Ruti'],
            [15.8, 16.8, 'waited']
        ]);
    });

    it.each([
        ['うん。', word('う', 1330.92, 1334.28), word('ん。', 1334.28, 1335.5)],
        ['はい。', word('は', 1330.92, 1334.28), word('い。', 1334.28, 1335.5)],
        ['好的。', word('好', 1330.92, 1334.28), word('的。', 1334.28, 1335.5)]
    ])('does not break the short word %s in two when its first character was stretched over the silence', (text, first, second) => {
        expect(timesOf(groupWordsIntoCues([first, second]))).toEqual([[1330.72, 1332.47, text]]);
    });

    it('joins a short word that was not stretched as it is', () => {
        expect(timesOf(groupWordsIntoCues([word('う', 10, 10.4), word('ん。', 10.4, 10.9)]))).toEqual([[9.8, 10.9, 'うん。']]);
    });

    it.each([
        ['another person says the second', word('う', 10, 14), word('ん。', 14, 14.3, 'spk_1'), [[9.8, 10.85, 'う'], [13.8, 14.8, 'ん。']]],
        ['the second is another word of two characters', word('え', 10, 14), word('何で', 14, 14.5), [[9.8, 10.85, 'え'], [13.8, 14.8, '何で']]],
        ['the second is longer', word('あ', 10, 14), word('綺麗な雪。', 14, 15.5), [[9.8, 10.85, 'あ'], [13.8, 15.5, '綺麗な雪。']]],
        ['the first is longer', word('うう', 10, 14), word('ん。', 14, 14.3), [[9.8, 11.2, 'うう'], [13.8, 14.8, 'ん。']]],
        ['there is a pause between them', word('う', 10, 12), word('ん。', 13, 13.3), [[9.8, 10.85, 'う'], [12.8, 13.8, 'ん。']]],
        ['they are Korean, whose words are whole', word('네', 10, 14), word('왜.', 14, 14.3), [[9.8, 10.85, '네'], [13.8, 14.8, '왜.']]],
        ['they are Latin, whose words are whole', word('I', 10, 14), word('do', 14, 14.3), [[9.8, 10.8, 'I'], [13.8, 14.8, 'do']]],
        ['only the first is Japanese', word('あ', 10, 14), word('OK', 14, 14.3), [[9.8, 10.85, 'あ'], [13.8, 14.8, 'OK']]]
    ])('still breaks after a stretched word when %s', (_name, first, second, expected) => {
        expect(timesOf(groupWordsIntoCues([first, second]))).toEqual(expected);
    });

    it('cuts a line with too much text in the middle, never leaving its last word alone', () => {
        const cues = groupWordsIntoCues([
            word('この家と', 10, 10.5),
            word('あのベッドが', 10.5, 11),
            word('二人の帰る', 11, 11.5),
            word('場所で', 11.5, 12),
            word('あって', 12, 12.5),
            word('だったんだよ。', 12.5, 12.54)
        ]);
        expect(timesOf(cues)).toEqual([
            [9.8, 11.3, 'この家とあのベッドが二人の帰る'],
            [11.3, 13.25, '場所であってだったんだよ。']
        ]);
    });

    it('cuts a line that takes too long to say in the middle', () => {
        const words = Array.from({ length: 8 }, (_unused, index) => {
            return word('word', index * 0.9, (index + 1) * 0.9);
        });
        expect(timesOf(groupWordsIntoCues(words))).toEqual([
            [0, 3.4, 'word word word word'],
            [3.4, 7.2, 'word word word word']
        ]);
    });

    it('keeps cutting until every line fits', () => {
        const words = Array.from({ length: 8 }, (_unused, index) => {
            return word('あいうえおかきくけこ', index * 2, (index + 1) * 2);
        });
        expect(timesOf(groupWordsIntoCues(words))).toEqual([
            [0, 3.8, 'あいうえおかきくけこあいうえおかきくけこ'],
            [3.8, 7.8, 'あいうえおかきくけこあいうえおかきくけこ'],
            [7.8, 11.8, 'あいうえおかきくけこあいうえおかきくけこ'],
            [11.8, 16, 'あいうえおかきくけこあいうえおかきくけこ']
        ]);
    });

    it('does not cut a word, however long', () => {
        const text = 'あ'.repeat(30);
        expect(timesOf(groupWordsIntoCues([word(text, 5, 8)]))).toEqual([[4.8, 9.3, text]]);
    });

    it.each([
        ['one second for a short line', 'はい。', 1],
        ['longer for more Japanese text', 'あいうえおかきくけこ', 1.5],
        ['longer for more Latin text', 'abcdefghijklmnopqrstuvwxyz', 1.56]
    ])('keeps a line on the screen long enough to be read: %s', (_name, text, seconds) => {
        expect(timesOf(groupWordsIntoCues([word(text, 10, 10.04)]))).toEqual([[9.8, Number((9.8 + seconds).toFixed(3)), text]]);
    });

    it('never keeps a line on the screen over the next one', () => {
        const cues = groupWordsIntoCues([word('はい。', 10, 10.04), word('いいえ。', 10.5, 10.6, 'spk_1')]);
        expect(timesOf(cues)).toEqual([
            [9.8, 10.3, 'はい。'],
            [10.3, 11.3, 'いいえ。']
        ]);
    });

    it('takes two lines said at the same time off the screen when the next one comes', () => {
        const cues = groupWordsIntoCues([word('はい、そうですね。', 10, 12), word('いいえ。', 10, 10.4, 'spk_1'), word('あの。', 10.5, 11, 'spk_0')]);
        expect(timesOf(cues)).toEqual([
            [9.8, 10.3, 'はい、そうですね。'],
            [9.8, 10.3, 'いいえ。'],
            [10.3, 11.3, 'あの。']
        ]);
    });

    it('shows two lines said at the same time for as long as each needs', () => {
        const cues = groupWordsIntoCues([word('はい。', 10, 10.4), word('いいえ。', 10, 10.4, 'spk_1')]);
        expect(timesOf(cues)).toEqual([
            [9.8, 10.8, 'はい。'],
            [9.8, 10.8, 'いいえ。']
        ]);
    });

    it('does not go over the end of the audio', () => {
        expect(timesOf(groupWordsIntoCues([word('はい。', 599.5, 599.6)], 600))).toEqual([[599.3, 600, 'はい。']]);
    });
});

describe('transcribeWithGeminiTranscribe', () => {
    it('sends an Interactions API verbatim request with word timestamps and speaker diarization and returns VTT plus speaker list', async () => {
        const body = {
            status: 'completed',
            outputs: [
                {
                    annotations: [
                        { type: 'word_info', text: 'こんにちは。', start_offset: '0.500s', end_offset: '1.200s', speaker: 'spk_0' },
                        { type: 'word_info', text: 'ただいま。', start_offset: '2.000s', end_offset: '2.800s', speaker: 'spk_1' }
                    ]
                }
            ]
        };
        const { fetchImpl, calls } = fakeFetch(new Response(JSON.stringify(body), { status: 200 }));
        const result = await transcribeWithGeminiTranscribe({ ...BASE, maxSeconds: 600 }, fetchImpl);
        expect(result).toEqual({
            ok: true,
            text: 'WEBVTT\n\n00:00:00.300 --> 00:00:01.300\nこんにちは。\n\n00:00:01.800 --> 00:00:02.800\nただいま。\n',
            speakers: ['spk_0', 'spk_1']
        });
        expect(calls).toHaveLength(1);
        expect(calls[0]?.url).toBe('https://generativelanguage.googleapis.com/v1beta/interactions');
        expect(calls[0]?.init.headers).toEqual({ 'Content-Type': 'application/json', 'x-goog-api-key': 'gem-secret' });
        expect(JSON.parse(calls[0]?.init.body as string)).toEqual({
            model: 'gemini-transcribe-1',
            input: [{ type: 'audio', mime_type: 'audio/mp3', data: Buffer.from(AUDIO).toString('base64') }],
            generation_config: {
                transcription_config: {
                    language_codes: ['ja-JP'],
                    mode: {
                        type: 'verbatim',
                        diarization_mode: 'speaker',
                        timestamp_granularities: ['word']
                    }
                }
            }
        });
    });

    it('drops the words the answer puts after the end of the audio it sent', async () => {
        const body = {
            status: 'completed',
            word_info: [
                { text: 'はい。', start_offset: '1s', end_offset: '2s', speaker: 'spk_0' },
                { text: '幻。', start_offset: '20s', end_offset: '21s', speaker: 'spk_1' }
            ]
        };
        const { fetchImpl } = fakeFetch(new Response(JSON.stringify(body), { status: 200 }));
        expect(await transcribeWithGeminiTranscribe({ ...BASE, maxSeconds: 10 }, fetchImpl)).toEqual({ ok: true, text: 'WEBVTT\n\n00:00:00.800 --> 00:00:02.000\nはい。\n', speakers: ['spk_0'] });
    });

    it('asks at the address of the settings, whether or not it ends in a slash', async () => {
        const { fetchImpl, calls } = fakeFetch(new Response(JSON.stringify({ status: 'completed' }), { status: 200 }));
        await transcribeWithGeminiTranscribe({ ...BASE, baseUrl: 'https://proxy.example/v1beta//' }, fetchImpl);
        expect(calls[0]?.url).toBe('https://proxy.example/v1beta/interactions');
    });

    it('does not let a line go over the end of the audio it sent', async () => {
        const body = { status: 'completed', word_info: [{ type: 'word_info', text: 'はい。', start_offset: '9.5s', end_offset: '9.6s', speaker: 'spk_0' }] };
        const { fetchImpl } = fakeFetch(new Response(JSON.stringify(body), { status: 200 }));
        expect(await transcribeWithGeminiTranscribe({ ...BASE, maxSeconds: 10 }, fetchImpl)).toEqual({
            ok: true,
            text: 'WEBVTT\n\n00:00:09.300 --> 00:00:10.000\nはい。\n',
            speakers: ['spk_0']
        });
    });

    it('maps HTTP 503 to RATE_LIMITED, invalid JSON to BAD_RESPONSE, network errors to NETWORK, and aborted signals to CANCELLED', async () => {
        const rate = await transcribeWithGeminiTranscribe(BASE, fakeFetch(new Response('busy', { status: 503, headers: { 'retry-after': '7' } })).fetchImpl);
        expect(rate).toEqual({ ok: false, error: { code: 'RATE_LIMITED', raw: 'HTTP 503: busy', retryAfterSeconds: 7 } });

        const bad = await transcribeWithGeminiTranscribe(BASE, fakeFetch(new Response('not-json gem-secret', { status: 200 })).fetchImpl);
        expect(bad).toEqual({ ok: false, error: { code: 'BAD_RESPONSE', raw: 'The answer does not contain word timestamps: not-json [token]' } });

        const net = await transcribeWithGeminiTranscribe(BASE, fakeFetch(new Error('offline')).fetchImpl);
        expect(net).toEqual({ ok: false, error: { code: 'NETWORK', raw: 'offline' } });

        const controller = new AbortController();
        controller.abort();
        const cancelled = await transcribeWithGeminiTranscribe({ ...BASE, signal: controller.signal }, fakeFetch(new Error('aborted')).fetchImpl);
        expect(cancelled).toEqual({ ok: false, error: { code: 'CANCELLED', raw: 'The subtitle was cancelled.' } });
    });

    it('sets no limit of time of its own', async () => {
        const timeout = vi.spyOn(AbortSignal, 'timeout');
        const { fetchImpl, calls } = fakeFetch(new Response(JSON.stringify({ status: 'completed' }), { status: 200 }));
        await transcribeWithGeminiTranscribe(BASE, fetchImpl);
        expect(calls[0]?.init.signal).toBeUndefined();
        expect(timeout).not.toHaveBeenCalled();
        timeout.mockRestore();
    });

    it('waits for the service until the user cancels', async () => {
        const controller = new AbortController();
        const signals: unknown[] = [];
        const never: LlmFetch = (_url, init) => {
            signals.push(init.signal);
            return new Promise<Response>((_resolve, reject) => {
                (init.signal as AbortSignal).addEventListener('abort', () => {
                    reject(new Error('aborted'));
                });
            });
        };
        const pending = transcribeWithGeminiTranscribe({ ...BASE, signal: controller.signal }, never);
        controller.abort();
        expect(await pending).toEqual({ ok: false, error: { code: 'CANCELLED', raw: 'The subtitle was cancelled.' } });
        expect(signals).toEqual([controller.signal]);
    });
});
