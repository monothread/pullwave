import { join } from 'node:path';
import type { LlmCompletionResult, SpeechTranslatesTo } from '@shared/llm';
import type { AudioFiles, FfmpegRunner } from '@main/services/audioExtractor';
import type { SubtitleFileSystem } from '@main/services/subtitleFiles';
import {
    CONTEXT_PIECES,
    estimateSubtitleGeneration,
    generateEpisodeSubtitle,
    generationSetupGap,
    piecePromptOf,
    PIECE_STREAMS,
    whisperPromptOf,
    type GenerationProgressExtra,
    type SpeechAccess,
    type SpeechInput,
    type SubtitleGenerationDependencies
} from '@main/services/subtitleGeneration';
import type { LlmAccess } from '@main/services/subtitleTranslation';
import { systemPromptFor } from '@main/services/subtitleTranslator';
import { pcmOf, silence, tone, type PcmStretch } from '../../helpers/speechPcm';

const DIR = join('/lib', 'Naruto');
const TITLE = 'Naruto';
const VIDEO = join(DIR, 'Naruto Episode 1.mp4');
const WORK = join('/tmp', 'work');

function generatedFile(language: string): string {
    return join(DIR, `Naruto Episode 1.generated-${language}.vtt`);
}

const FIRST_PART = 'WEBVTT\n\n1\n00:01.000 --> 00:03.000\nこんにちは\n\n2\n00:04.000 --> 00:06.000 align:start\nまたね\n';
const SECOND_PART = 'WEBVTT\n\n1\n00:02.000 --> 00:04.500\nただいま\n';
const TRANSCRIBED = [
    'WEBVTT',
    '',
    '00:00:01.000 --> 00:00:03.000',
    'こんにちは',
    '',
    '00:00:04.000 --> 00:00:06.000 align:start',
    'またね',
    '',
    '00:10:02.000 --> 00:10:04.500',
    'ただいま',
    ''
].join('\n');
const PART_SIZES: Record<string, number> = { 'part-000.mp3': 1000, 'part-001.mp3': 600 };

function memory(contents: Record<string, string>, overrides: Partial<SubtitleFileSystem> = {}): SubtitleFileSystem & { written: Record<string, string> } {
    const written: Record<string, string> = {};
    return {
        written,
        list: (directory) => {
            return Object.keys({ ...contents, ...written })
                .filter((path) => {
                    return path.startsWith(`${directory}/`) || path.startsWith(`${directory}\\`);
                })
                .map((path) => {
                    return path.slice(directory.length + 1);
                });
        },
        read: (path) => {
            return { ...contents, ...written }[path] ?? null;
        },
        size: (path) => {
            const text = { ...contents, ...written }[path];
            return text === undefined ? null : Buffer.byteLength(text);
        },
        write: (path, content) => {
            written[path] = content;
        },
        ...overrides
    };
}

function audioFiles(names: string[] = ['part-000.mp3', 'part-001.mp3']): AudioFiles & { removed: string[] } {
    const removed: string[] = [];
    return {
        removed,
        makeDirectory: vi.fn(() => {
            return WORK;
        }),
        list: vi.fn(() => {
            return names;
        }),
        read: vi.fn((path: string) => {
            return new TextEncoder().encode(path);
        }),
        size: vi.fn((path: string) => {
            return PART_SIZES[path.slice(WORK.length + 1)] ?? 0;
        }),
        remove: vi.fn((directory: string) => {
            removed.push(directory);
        })
    };
}

function ffmpegOk(): ReturnType<typeof vi.fn<FfmpegRunner>> {
    return vi.fn<FfmpegRunner>(async () => {
        return { code: 0, stderr: '' };
    });
}

type Ask = Extract<SpeechAccess, { ok: true }>['ask'];
type Translate = Extract<LlmAccess, { ok: true }>['ask'];

function speaking(...answers: Array<string | LlmCompletionResult>): ReturnType<typeof vi.fn<Ask>> {
    const queue = [...answers];
    return vi.fn<Ask>(async (): Promise<LlmCompletionResult> => {
        const next = queue.shift() ?? 'WEBVTT\n';
        return typeof next === 'string' ? { ok: true, text: next } : next;
    });
}

function translating(): ReturnType<typeof vi.fn<Translate>> {
    return vi.fn<Translate>(async (_system, user): Promise<LlmCompletionResult> => {
        const items = JSON.parse(user) as Array<{ i: number; source: string }>;
        return {
            ok: true,
            text: JSON.stringify(items.map((item) => {
                return { i: item.i, text: `[${item.source}]` };
            }))
        };
    });
}

function setup(ask: ReturnType<typeof vi.fn<Ask>>, translate: ReturnType<typeof vi.fn<Translate>> = translating(), extra: Partial<SubtitleGenerationDependencies> = {}, translatesTo: SpeechTranslatesTo = 'english') {
    const files = memory({ [VIDEO]: 'v' });
    const audio = audioFiles();
    const ffmpeg = ffmpegOk();
    const translation = vi.fn((): LlmAccess => {
        return { ok: true, ask: translate };
    });
    const dependencies: SubtitleGenerationDependencies = {
        speech: () => {
            return { ok: true, translatesTo, cutsAtPauses: false, ask };
        },
        translation,
        ffmpeg,
        audio,
        files,
        ...extra
    };
    return { files, audio, ffmpeg, translation, translate, dependencies };
}

describe('estimateSubtitleGeneration', () => {
    const WITH_AUDIO = (duration: string): string => {
        return `  Duration: ${duration}, start: 0.000000\n  Stream #0:1: Audio: aac (LC), 48000 Hz, stereo`;
    };

    it('says how long the audio is, in how many parts of ten minutes it goes and about how many bytes that is', async () => {
        const ffmpeg = vi.fn<FfmpegRunner>(async () => {
            return { code: 1, stderr: WITH_AUDIO('00:24:03.52') };
        });
        expect(await estimateSubtitleGeneration(VIDEO, ffmpeg)).toEqual({ ok: true, seconds: 24 * 60 + 3.52, parts: 3, approxBytes: Math.round((24 * 60 + 3.52) * 4000) });
        expect(ffmpeg).toHaveBeenCalledWith(['-hide_banner', '-nostdin', '-i', VIDEO]);
    });

    it.each([
        ['00:10:00.00', 1],
        ['00:10:00.01', 2],
        ['00:00:05.00', 1],
        ['00:00:00.00', 1],
        ['01:00:00.00', 6]
    ])('goes in the right number of parts for %s', async (duration, parts) => {
        const ffmpeg = vi.fn<FfmpegRunner>(async () => {
            return { code: 1, stderr: WITH_AUDIO(duration) };
        });
        expect(await estimateSubtitleGeneration(VIDEO, ffmpeg)).toMatchObject({ ok: true, parts });
    });

    it('uses custom partSeconds when calculating parts for services that use shorter chunks', async () => {
        const ffmpeg = vi.fn<FfmpegRunner>(async () => {
            return { code: 1, stderr: WITH_AUDIO('00:24:03.52') };
        });
        expect(await estimateSubtitleGeneration(VIDEO, ffmpeg, { cutsAtPauses: false, partSeconds: 180 })).toEqual({
            ok: true,
            seconds: 24 * 60 + 3.52,
            parts: 9,
            approxBytes: Math.round((24 * 60 + 3.52) * 4000)
        });
    });

    it.each(['no-audio', 'extract-failed'] as const)('says why when the audio cannot be measured (%s)', async (reason) => {
        const stderr = reason === 'no-audio' ? '  Duration: 00:24:03.52, start: 0.0\n  Stream #0:0: Video: h264' : 'garbage';
        const ffmpeg = vi.fn<FfmpegRunner>(async () => {
            return { code: 1, stderr };
        });
        expect(await estimateSubtitleGeneration(VIDEO, ffmpeg)).toEqual({ ok: false, reason });
    });
});

describe('generateEpisodeSubtitle: transcribing, when the subtitle is in the language that is spoken', () => {
    it('takes the audio out, sends each part, puts the cues together with the times of each part moved to where it starts, and saves them', async () => {
        const ask = speaking(FIRST_PART, SECOND_PART);
        const { files, audio, ffmpeg, translation, dependencies } = setup(ask);
        const result = await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Japanese', title: TITLE }, dependencies, vi.fn());
        expect(result).toEqual({
            ok: true,
            tracks: [{ id: 'generated-Japanese', label: 'Japanese', kind: 'generated' }],
            generated: { id: 'generated-Japanese', label: 'Japanese', kind: 'generated' }
        });
        expect(files.written).toEqual({ [generatedFile('Japanese')]: TRANSCRIBED });
        expect(ffmpeg).toHaveBeenCalledTimes(1);
        expect(ffmpeg.mock.calls[0]?.[0]).toContain(VIDEO);
        expect(ffmpeg.mock.calls[0]?.[0].at(-1)).toBe(join(WORK, 'part-%03d.mp3'));
        expect(audio.removed).toEqual([WORK]);
        expect(translation).not.toHaveBeenCalled();
    });

    it('asks each part to be transcribed, with its audio, duration, file name, language code, prompt, and signal, one after the other', async () => {
        const ask = speaking(FIRST_PART, SECOND_PART);
        const { dependencies } = setup(ask);
        const controller = new AbortController();
        await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'English', language: 'English', title: TITLE }, dependencies, vi.fn(), controller.signal);
        expect(ask.mock.calls).toEqual([
            [
                {
                    task: 'transcribe',
                    audio: new TextEncoder().encode(join(WORK, 'part-000.mp3')),
                    fileName: 'part-0.mp3',
                    languageCode: 'en',
                    durationSeconds: 600,
                    prompt: TITLE,
                    signal: controller.signal
                }
            ],
            [
                {
                    task: 'transcribe',
                    audio: new TextEncoder().encode(join(WORK, 'part-001.mp3')),
                    fileName: 'part-1.mp3',
                    languageCode: 'en',
                    durationSeconds: 600,
                    prompt: TITLE,
                    signal: controller.signal
                }
            ]
        ]);
    });

    it('does not wait for the next part before the answer of the one before', async () => {
        const order: string[] = [];
        const ask = vi.fn<Ask>(async (input): Promise<LlmCompletionResult> => {
            order.push(`start ${input.fileName}`);
            await Promise.resolve();
            order.push(`end ${input.fileName}`);
            return { ok: true, text: 'WEBVTT\n' };
        });
        const { dependencies } = setup(ask);
        await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Japanese', title: TITLE }, dependencies, vi.fn());
        expect(order).toEqual(['start part-0.mp3', 'end part-0.mp3', 'start part-1.mp3', 'end part-1.mp3']);
    });

    it('tells the phase and the plan at every step, with how many parts and bytes were sent', async () => {
        const { dependencies } = setup(speaking(FIRST_PART, SECOND_PART));
        const onProgress = vi.fn<(done: number, total: number, extra: GenerationProgressExtra) => void>();
        await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Japanese', title: TITLE }, dependencies, onProgress);
        expect(onProgress.mock.calls).toEqual([
            [0, 1, { phase: 'extracting', plan: 'transcribe' }],
            [0, 2, { phase: 'sending', plan: 'transcribe', sentBytes: 0, totalBytes: 1600 }],
            [1, 2, { phase: 'sending', plan: 'transcribe', sentBytes: 1000, totalBytes: 1600 }],
            [2, 2, { phase: 'sending', plan: 'transcribe', sentBytes: 1600, totalBytes: 1600 }],
            [0, 1, { phase: 'saving', plan: 'transcribe' }]
        ]);
    });

    it('only transcribes Portuguese audio for a subtitle in Brazilian Portuguese, and names the subtitle after the one that is wanted', async () => {
        const ask = speaking(FIRST_PART, SECOND_PART);
        const { files, translation, dependencies } = setup(ask);
        await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Portuguese', language: 'Portuguese (Brazil)', title: TITLE }, dependencies, vi.fn());
        expect(ask.mock.calls.map((call) => {
            return [call[0].task, call[0].languageCode];
        })).toEqual([['transcribe', 'pt'], ['transcribe', 'pt']]);
        expect(Object.keys(files.written)).toEqual([generatedFile('Portuguese (Brazil)')]);
        expect(translation).not.toHaveBeenCalled();
    });

    it('replaces the subtitle that was there for the language', async () => {
        const existing = memory({ [VIDEO]: 'v', [generatedFile('Japanese')]: 'WEBVTT\n\n00:01.000 --> 00:02.000\nold\n' });
        const { dependencies } = setup(speaking(FIRST_PART, SECOND_PART), translating(), { files: existing });
        await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Japanese', title: TITLE }, dependencies, vi.fn());
        expect(existing.written[generatedFile('Japanese')]).toBe(TRANSCRIBED);
    });
});

describe('generateEpisodeSubtitle: having the audio translated into English at once', () => {
    it('asks each part to be translated, without translating the text afterwards, and saves only the subtitle in English', async () => {
        const ask = speaking('WEBVTT\n\n1\n00:01.000 --> 00:03.000\nHello\n', 'WEBVTT\n\n00:02.000 --> 00:04.000\nI am home\n');
        const { files, translation, dependencies } = setup(ask);
        const onProgress = vi.fn<(done: number, total: number, extra: GenerationProgressExtra) => void>();
        const result = await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'English', title: TITLE }, dependencies, onProgress);
        expect(result).toMatchObject({ ok: true, generated: { id: 'generated-English', label: 'English', kind: 'generated' } });
        expect(ask.mock.calls.map((call) => {
            return [call[0].task, call[0].fileName];
        })).toEqual([['translate', 'part-0.mp3'], ['translate', 'part-1.mp3']]);
        expect(files.written).toEqual({ [generatedFile('English')]: 'WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nHello\n\n00:10:02.000 --> 00:10:04.000\nI am home\n' });
        expect(translation).not.toHaveBeenCalled();
        expect(onProgress.mock.calls.map((call) => {
            return [call[2].phase, call[2].plan];
        })).toEqual([['extracting', 'direct'], ['sending', 'direct'], ['sending', 'direct'], ['sending', 'direct'], ['saving', 'direct']]);
    });

    it('does not ask for the translation of the text when the audio is already in English', async () => {
        const ask = speaking(FIRST_PART, SECOND_PART);
        const { translation, dependencies } = setup(ask);
        await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'English', language: 'English', title: TITLE }, dependencies, vi.fn());
        expect(ask.mock.calls.map((call) => {
            return call[0].task;
        })).toEqual(['transcribe', 'transcribe']);
        expect(translation).not.toHaveBeenCalled();
    });

    describe('when the service refuses to do it', () => {
        const REFUSED: LlmCompletionResult = { ok: false, error: { code: 'BAD_RESPONSE', raw: 'HTTP 400: response_format vtt is not supported' } };

        it('sends the audio again to be transcribed, and translates the text into English afterwards', async () => {
            const ask = speaking(REFUSED, FIRST_PART, SECOND_PART);
            const { files, translation, translate, dependencies } = setup(ask);
            const onProgress = vi.fn<(done: number, total: number, extra: GenerationProgressExtra) => void>();
            const result = await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'English', title: TITLE }, dependencies, onProgress);
            expect(result).toMatchObject({ ok: true, generated: { id: 'generated-English' } });
            expect(ask.mock.calls.map((call) => {
                return [call[0].task, call[0].fileName, call[0].languageCode];
            })).toEqual([['translate', 'part-0.mp3', 'ja'], ['transcribe', 'part-0.mp3', 'ja'], ['transcribe', 'part-1.mp3', 'ja']]);
            expect(translation).toHaveBeenCalledTimes(1);
            expect(translate).toHaveBeenCalledTimes(1);
            expect(translate.mock.calls[0]?.[0]).toBe(systemPromptFor('English', { title: TITLE }));
            expect(translate.mock.calls[0]?.[1]).toBe(JSON.stringify([{ i: 1, source: 'こんにちは' }, { i: 2, source: 'またね' }, { i: 3, source: 'ただいま' }]));
            expect(files.written[generatedFile('English')]).toContain('[こんにちは]');
            expect(onProgress.mock.calls.map((call) => {
                return [call[2].phase, call[2].plan];
            })).toEqual([
                ['extracting', 'direct'],
                ['sending', 'direct'],
                ['sending', 'transcribe-translate'],
                ['sending', 'transcribe-translate'],
                ['sending', 'transcribe-translate'],
                ['translating', 'transcribe-translate'],
                ['translating', 'transcribe-translate'],
                ['translating', 'transcribe-translate'],
                ['saving', 'transcribe-translate']
            ]);
        });

        it.each([
            ['no-token', 'no-translation-token'],
            ['no-model', 'no-translation-model'],
            ['no-address', 'no-translation-address']
        ] as const)('says the translation lacks what "%s" says, when there is nothing to translate the text with', async (lack, reason) => {
            const ask = speaking(REFUSED, FIRST_PART);
            const { files, audio, dependencies } = setup(ask, translating(), {
                translation: () => {
                    return { ok: false, reason: lack };
                }
            });
            expect(await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'English', title: TITLE }, dependencies, vi.fn())).toEqual({ ok: false, reason });
            expect(ask).toHaveBeenCalledTimes(1);
            expect(files.written).toEqual({});
            expect(audio.removed).toEqual([WORK]);
        });

        it('does not go on with a transcription when the refusal is of another kind', async () => {
            const ask = speaking({ ok: false, error: { code: 'INVALID_TOKEN', raw: 'bad key' } });
            const { translation, dependencies } = setup(ask);
            expect(await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'English', title: TITLE }, dependencies, vi.fn())).toEqual({
                ok: false,
                reason: 'failed',
                error: { code: 'INVALID_TOKEN', raw: 'bad key' }
            });
            expect(ask).toHaveBeenCalledTimes(1);
            expect(translation).not.toHaveBeenCalled();
        });

        it('does not go on with a transcription when it is the second part that is refused', async () => {
            const ask = speaking(FIRST_PART, REFUSED);
            const { translation, dependencies } = setup(ask);
            expect(await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'English', title: TITLE }, dependencies, vi.fn())).toEqual({
                ok: false,
                reason: 'failed',
                error: REFUSED.ok ? { code: 'BAD_RESPONSE', raw: '' } : REFUSED.error
            });
            expect(ask).toHaveBeenCalledTimes(2);
            expect(translation).not.toHaveBeenCalled();
        });
    });
});

describe('generateEpisodeSubtitle: part segmentation, Whisper prompts, and speaker diarization', () => {
    it('uses partSeconds for ffmpeg segmentation and cue shifting when provided', async () => {
        const ask = speaking(FIRST_PART, SECOND_PART);
        const { files, ffmpeg, dependencies } = setup(ask, translating(), {
            speech: () => {
                return { ok: true, translatesTo: 'none', cutsAtPauses: false, partSeconds: 180, ask };
            }
        });
        const result = await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Japanese', title: TITLE }, dependencies, vi.fn());
        expect(result).toEqual({
            ok: true,
            tracks: [{ id: 'generated-Japanese', label: 'Japanese', kind: 'generated' }],
            generated: { id: 'generated-Japanese', label: 'Japanese', kind: 'generated' }
        });
        const ffmpegArgs = ffmpeg.mock.calls[0]?.[0] ?? [];
        expect(ffmpegArgs.slice(ffmpegArgs.indexOf('-segment_time')).slice(0, 2)).toEqual(['-segment_time', '180']);
        expect(files.written[generatedFile('Japanese')]).toBe(
            [
                'WEBVTT',
                '',
                '00:00:01.000 --> 00:00:03.000',
                'こんにちは',
                '',
                '00:00:04.000 --> 00:00:06.000 align:start',
                'またね',
                '',
                '00:03:02.000 --> 00:03:04.500',
                'ただいま',
                ''
            ].join('\n')
        );
    });

    describe('when a part comes back with an answer that cannot be used', () => {
        const BAD: LlmCompletionResult = { ok: false, error: { code: 'BAD_RESPONSE', raw: 'HTTP 500: boom' } };
        const REQUEST = { audioLanguage: 'Japanese', language: 'Japanese', title: TITLE } as const;

        function transcribingOnly(ask: ReturnType<typeof vi.fn<Ask>>) {
            return setup(ask, translating(), {
                speech: () => {
                    return { ok: true, translatesTo: 'none', cutsAtPauses: false, ask };
                }
            });
        }

        it('asks for that part once more, and does not lose the ones before', async () => {
            const ask = speaking(FIRST_PART, BAD, SECOND_PART);
            const { files, dependencies } = transcribingOnly(ask);
            expect(await generateEpisodeSubtitle(VIDEO, REQUEST, dependencies, vi.fn())).toEqual({
                ok: true,
                tracks: [{ id: 'generated-Japanese', label: 'Japanese', kind: 'generated' }],
                generated: { id: 'generated-Japanese', label: 'Japanese', kind: 'generated' }
            });
            expect(ask.mock.calls.map(([input]) => {
                return input.fileName;
            })).toEqual(['part-0.mp3', 'part-1.mp3', 'part-1.mp3']);
            expect(files.written).toEqual({ [generatedFile('Japanese')]: TRANSCRIBED });
        });

        it('gives up when it comes back that way twice', async () => {
            const ask = speaking(BAD, BAD, FIRST_PART);
            const { files, dependencies } = transcribingOnly(ask);
            expect(await generateEpisodeSubtitle(VIDEO, REQUEST, dependencies, vi.fn())).toEqual({ ok: false, reason: 'failed', error: { code: 'BAD_RESPONSE', raw: 'HTTP 500: boom' } });
            expect(ask).toHaveBeenCalledTimes(2);
            expect(files.written).toEqual({});
        });

        it.each(['INVALID_TOKEN', 'QUOTA_EXCEEDED', 'MODEL_NOT_FOUND', 'NETWORK'] as const)('does not ask again for a failure that is not that one (%s)', async (code) => {
            const ask = speaking({ ok: false, error: { code, raw: 'x' } }, FIRST_PART);
            expect(await generateEpisodeSubtitle(VIDEO, REQUEST, transcribingOnly(ask).dependencies, vi.fn())).toEqual({ ok: false, reason: 'failed', error: { code, raw: 'x' } });
            expect(ask).toHaveBeenCalledTimes(1);
        });

        it('does not ask again a service that can translate by itself, whose refusal means something else', async () => {
            const ask = speaking(BAD, FIRST_PART);
            expect(await generateEpisodeSubtitle(VIDEO, REQUEST, setup(ask).dependencies, vi.fn())).toEqual({ ok: false, reason: 'failed', error: { code: 'BAD_RESPONSE', raw: 'HTTP 500: boom' } });
            expect(ask).toHaveBeenCalledTimes(1);
        });
    });

    it('leaves out the speakers of a part that do not match its lines', async () => {
        const ask = vi.fn<Ask>(async () => {
            return { ok: true as const, text: FIRST_PART, speakers: ['spk_0'] };
        });
        const translate = translating();
        const { dependencies } = setup(ask, translate, {
            audio: audioFiles(['part-000.mp3']),
            speech: () => {
                return { ok: true, translatesTo: 'none', cutsAtPauses: false, ask };
            }
        });
        await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Spanish', title: TITLE }, dependencies, vi.fn());
        expect(translate.mock.calls.map(([system]) => {
            return system;
        })).toEqual([systemPromptFor('Spanish', { title: TITLE }, null)]);
    });

    it('attaches a concise title/character prompt when sending parts to Whisper-compatible services', async () => {
        const ask = speaking(FIRST_PART, SECOND_PART);
        const { dependencies } = setup(ask, translating(), {}, 'english');
        await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'English', title: TITLE }, dependencies, vi.fn());
        expect(
            ask.mock.calls.map((call) => {
                return call[0].prompt;
            })
        ).toEqual([TITLE, TITLE]);
    });

    it('omits prompt for transcription-only part services such as Gemini transcribe', async () => {
        const ask = speaking(FIRST_PART, SECOND_PART);
        const { dependencies } = setup(ask, translating(), {
            speech: () => {
                return { ok: true, translatesTo: 'none', cutsAtPauses: false, partSeconds: 600, ask };
            }
        });
        await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Japanese', title: TITLE }, dependencies, vi.fn());
        expect(
            ask.mock.calls.map((call) => {
                return call[0].prompt;
            })
        ).toEqual([undefined, undefined]);
    });

    it('uses exact startSeconds and durationSeconds from parts.csv and forwards scoped speaker labels to translation without writing speakers to VTT', async () => {
        const csv = 'part-000.mp3,0.000000,90.500000\npart-001.mp3,90.500000,140.000000\n';
        const audio: AudioFiles = {
            makeDirectory: vi.fn(() => {
                return WORK;
            }),
            list: vi.fn(() => {
                return ['part-000.mp3', 'part-001.mp3', 'parts.csv'];
            }),
            read: vi.fn((path: string) => {
                return path.endsWith('parts.csv') ? new Uint8Array(Buffer.from(csv, 'utf-8')) : new TextEncoder().encode(path);
            }),
            size: vi.fn(() => {
                return 800;
            }),
            remove: vi.fn()
        };
        let callIndex = 0;
        const ask = vi.fn<Ask>(async () => {
            callIndex += 1;
            return callIndex === 1
                ? { ok: true as const, text: FIRST_PART, speakers: ['spk_0', 'spk_1'] }
                : { ok: true as const, text: SECOND_PART, speakers: ['spk_0'] };
        });
        const translate = translating();
        const { files, dependencies } = setup(ask, translate, {
            audio,
            speech: () => {
                return { ok: true, translatesTo: 'none', cutsAtPauses: false, partSeconds: 600, ask };
            }
        });
        const result = await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Portuguese (Brazil)', title: TITLE }, dependencies, vi.fn());
        expect(result).toEqual({
            ok: true,
            tracks: [{ id: 'generated-Portuguese (Brazil)', label: 'Portuguese (Brazil)', kind: 'generated' }],
            generated: { id: 'generated-Portuguese (Brazil)', label: 'Portuguese (Brazil)', kind: 'generated' }
        });
        expect(
            ask.mock.calls.map((call) => {
                return call[0].durationSeconds;
            })
        ).toEqual([90.5, 49.5]);
        expect(translate.mock.calls[0]?.[0]).toContain('1: p1_spk_0, 2: p1_spk_1, 3: p2_spk_0');
        expect(files.written[generatedFile('Portuguese (Brazil)')]).toBe(
            'WEBVTT\n\n00:00:01.000 --> 00:00:03.000\n[こんにちは]\n\n00:00:04.000 --> 00:00:06.000 align:start\n[またね]\n\n00:01:32.500 --> 00:01:35.000\n[ただいま]\n'
        );
    });
});

describe('whisperPromptOf and seriesContext', () => {
    it('formats the series title and character names and clamps to 240 characters', () => {
        const seriesContext = {
            title: 'Death Parade',
            nativeTitle: 'デス・パレード',
            synopsis: 'Souls are judged at Quindecim.',
            characters: [{ full: 'Decim', native: 'デキム' }, { full: 'Chiyuki', native: '知幸' }]
        };
        expect(whisperPromptOf('Death Parade', seriesContext)).toBe('Death Parade: Decim, Chiyuki');
        expect(whisperPromptOf('Death Parade', null)).toBe('Death Parade');
        expect(whisperPromptOf(null, null)).toBe('');
        const longNames = Array.from({ length: 40 }, (_unused, index) => {
            return { full: `CharacterName${index}`, native: null };
        });
        expect(whisperPromptOf('Long Anime', { title: 'Long Anime', nativeTitle: null, synopsis: null, characters: longNames }).length).toBeLessThanOrEqual(240);
    });

    it('prefers the name of the series that was found to the one of the folder', () => {
        expect(whisperPromptOf('death.parade', { title: 'Death Parade', nativeTitle: null, synopsis: null, characters: [] })).toBe('Death Parade');
    });

    it('gives a service that translates by itself the names of the characters', async () => {
        const ask = speaking(FIRST_PART, SECOND_PART);
        const { dependencies } = setup(ask, translating(), {
            resolveSeriesContext: async () => {
                return { title: 'Death Parade', nativeTitle: null, synopsis: null, characters: [{ full: 'Decim', native: null }] };
            }
        });
        await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'English', title: 'Death Parade' }, dependencies, vi.fn());
        expect(ask.mock.calls.map(([input]) => {
            return [input.task, input.prompt];
        })).toEqual([
            ['translate', 'Death Parade: Decim'],
            ['translate', 'Death Parade: Decim']
        ]);
    });

    it('gives the names of the characters to the parts sent after they were found', async () => {
        let found: (context: { title: string; nativeTitle: null; synopsis: null; characters: Array<{ full: string; native: null }> }) => void = () => {
            return undefined;
        };
        const answers = [FIRST_PART, SECOND_PART];
        const ask = vi.fn<Ask>(async () => {
            found({ title: 'Death Parade', nativeTitle: null, synopsis: null, characters: [{ full: 'Decim', native: null }] });
            await Promise.resolve();
            return { ok: true as const, text: answers.shift() as string };
        });
        const { dependencies } = setup(ask, translating(), {
            resolveSeriesContext: () => {
                return new Promise((resolve) => {
                    found = resolve;
                });
            }
        });
        await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'English', title: 'Death Parade' }, dependencies, vi.fn());
        expect(ask.mock.calls.map(([input]) => {
            return input.prompt;
        })).toEqual(['Death Parade', 'Death Parade: Decim']);
    });

    it('enriches piece transcription and translation when resolveSeriesContext returns AniList context', async () => {
        const seriesContext = {
            title: 'Death Parade',
            nativeTitle: 'デス・パレード',
            synopsis: 'Souls are judged at Quindecim.',
            characters: [{ full: 'Decim', native: 'デキム' }]
        };
        const askPiece = speaking('こんにちは');
        const translate = translating();
        const pcm = pcmOf([tone(1)]);
        const pieceAudio: AudioFiles = {
            makeDirectory: vi.fn(() => {
                return WORK;
            }),
            list: vi.fn(() => {
                return ['speech.pcm', 'piece-0000.mp3'];
            }),
            read: vi.fn((path: string) => {
                return path.endsWith('speech.pcm') ? pcm : new Uint8Array([1, 2, 3]);
            }),
            size: vi.fn(() => {
                return 3;
            }),
            remove: vi.fn()
        };
        const { dependencies: gptDeps } = setup(askPiece, translate, {
            audio: pieceAudio,
            speech: () => {
                return { ok: true, translatesTo: 'none', cutsAtPauses: true, ask: askPiece };
            },
            resolveSeriesContext: async () => {
                return seriesContext;
            }
        });
        await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'English', title: 'Death Parade' }, gptDeps, vi.fn());
        expect(askPiece.mock.calls[0]?.[0].prompt).toBe('デス・パレード: デキム');
        expect(translate.mock.calls[0]?.[0]).toBe(systemPromptFor('English', { title: 'Death Parade' }, seriesContext));
    });

    it('resolves seriesContext and sends native names when transcribing CJK audio without translation', async () => {
        const seriesContext = {
            title: 'The Apothecary Diaries',
            nativeTitle: '薬屋のひとりごと',
            synopsis: null,
            characters: [
                { full: 'Maomao', native: '猫猫' },
                { full: 'Jinshi', native: '壬氏' }
            ]
        };
        const resolveSeriesContext = vi.fn(async () => {
            return seriesContext;
        });
        const ask = speaking(FIRST_PART, SECOND_PART);
        const { dependencies } = setup(ask, translating(), { resolveSeriesContext }, 'english');
        const result = await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Japanese', title: 'The Apothecary Diaries', proofread: true }, dependencies, vi.fn());
        expect(result).toEqual({
            ok: true,
            tracks: [{ id: 'generated-Japanese', label: 'Japanese', kind: 'generated' }],
            generated: { id: 'generated-Japanese', label: 'Japanese', kind: 'generated' },
            proofreadFailed: true
        });
        expect(resolveSeriesContext).toHaveBeenCalledTimes(1);
        expect(ask.mock.calls.map(([input]) => {
            return input.prompt;
        })).toEqual(['薬屋のひとりごと: 猫猫, 壬氏', '薬屋のひとりごと: 猫猫, 壬氏']);
    });

    it('cleans punctuation and runs optional proofreading with aligned reference subtitle when transcribing', async () => {
        const seriesContext = {
            title: 'The Apothecary Diaries',
            nativeTitle: '薬屋のひとりごと',
            synopsis: null,
            characters: [{ full: 'Maomao', native: '猫猫' }]
        };
        const rawPart = 'WEBVTT\n\n00:01.000 --> 00:03.000\nキスも十分与えて?\n';
        const files = memory({
            [VIDEO]: 'v',
            [join(DIR, 'Naruto Episode 1.subtitle-Portuguese.vtt')]: 'WEBVTT\n\n00:01.000 --> 00:03.000\nE paguei a ela direitinho.\n'
        });
        const ask = speaking(rawPart, 'WEBVTT\n');
        const proofreadAsk = vi.fn<Translate>(async (_system, user): Promise<LlmCompletionResult> => {
            expect(JSON.parse(user)).toEqual([{ i: 1, raw: 'キスも十分与えて？', ref: 'E paguei a ela direitinho.' }]);
            return { ok: true, text: JSON.stringify([{ i: 1, text: '金子も十分与えて。' }]) };
        });
        const { dependencies } = setup(ask, translating(), {
            files,
            resolveSeriesContext: async () => {
                return seriesContext;
            },
            proofread: () => {
                return { ok: true, ask: proofreadAsk };
            }
        }, 'english');
        const onProgress = vi.fn<(done: number, total: number, extra: GenerationProgressExtra) => void>();
        const result = await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Japanese', title: 'The Apothecary Diaries', proofread: true }, dependencies, onProgress);
        expect(result.ok).toBe(true);
        expect(proofreadAsk).toHaveBeenCalledTimes(1);
        const proofreadSystem = proofreadAsk.mock.calls[0]?.[0] ?? '';
        expect(proofreadSystem).toContain('Series: The Apothecary Diaries (薬屋のひとりごと)');
        expect(proofreadSystem).toContain('aligned official Portuguese subtitle');
        expect(files.written[generatedFile('Japanese')]).toBe('WEBVTT\n\n00:00:01.000 --> 00:00:03.000\n金子も十分与えて。\n');
        expect(onProgress.mock.calls).toEqual([
            [0, 1, { phase: 'extracting', plan: 'transcribe', proofread: true }],
            [0, 2, { phase: 'sending', plan: 'transcribe', proofread: true, sentBytes: 0, totalBytes: 1600 }],
            [1, 2, { phase: 'sending', plan: 'transcribe', proofread: true, sentBytes: 1000, totalBytes: 1600 }],
            [2, 2, { phase: 'sending', plan: 'transcribe', proofread: true, sentBytes: 1600, totalBytes: 1600 }],
            [0, 1, { phase: 'proofreading', plan: 'transcribe', proofread: true }],
            [0, 1, { phase: 'proofreading', plan: 'transcribe', proofread: true }],
            [1, 1, { phase: 'proofreading', plan: 'transcribe', proofread: true }],
            [0, 1, { phase: 'saving', plan: 'transcribe', proofread: true }]
        ]);
    });

    it('reports proofreadFailed without emitting proofread: true when proofreading is requested without a configured language model', async () => {
        const rawPart = 'WEBVTT\n\n00:01.000 --> 00:03.000\n大丈夫?\n';
        const ask = speaking(rawPart, 'WEBVTT\n');
        const onProgress = vi.fn<(done: number, total: number, extra: GenerationProgressExtra) => void>();
        const { files, dependencies } = setup(ask, translating(), {
            proofread: () => {
                return { ok: false, reason: 'no-token' };
            }
        });
        const result = await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Japanese', title: TITLE, proofread: true }, dependencies, onProgress);
        expect(result).toMatchObject({ ok: true, proofreadFailed: true });
        expect(files.written[generatedFile('Japanese')]).toBe('WEBVTT\n\n00:00:01.000 --> 00:00:03.000\n大丈夫？\n');
        expect(onProgress.mock.calls.some((call) => {
            return call[2].proofread === true || call[2].phase === 'proofreading';
        })).toBe(false);
    });

    it('falls back to cleaned transcription with proofreadFailed when optional proofreading fails, and cancels when aborted', async () => {
        const rawPart = 'WEBVTT\n\n00:01.000 --> 00:03.000\n大丈夫?\n';
        const ask = speaking(rawPart, 'WEBVTT\n');
        const { files, dependencies } = setup(ask, translating(), {
            proofread: () => {
                return {
                    ok: true,
                    ask: async (): Promise<LlmCompletionResult> => {
                        return { ok: false, error: { code: 'QUOTA_EXCEEDED', raw: 'quota' } };
                    }
                };
            }
        });
        const fallback = await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Japanese', title: TITLE, proofread: true }, dependencies, vi.fn());
        expect(fallback).toMatchObject({ ok: true, proofreadFailed: true });
        expect(files.written[generatedFile('Japanese')]).toBe('WEBVTT\n\n00:00:01.000 --> 00:00:03.000\n大丈夫？\n');

        const controller = new AbortController();
        const askCancel = speaking(rawPart, 'WEBVTT\n');
        const cancelSetup = setup(askCancel, translating(), {
            proofread: () => {
                return {
                    ok: true,
                    ask: async (): Promise<LlmCompletionResult> => {
                        controller.abort();
                        return { ok: false, error: { code: 'CANCELLED', raw: 'cancelled' } };
                    }
                };
            }
        });
        expect(await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Japanese', title: TITLE, proofread: true }, cancelSetup.dependencies, vi.fn(), controller.signal)).toEqual({
            ok: false,
            reason: 'cancelled'
        });
        expect(cancelSetup.files.written).toEqual({});
    });

    it('uses native title and character names for whisperPromptOf and piecePromptOf when audioLanguage is CJK', () => {
        const seriesContext = {
            title: 'The Apothecary Diaries',
            nativeTitle: '薬屋のひとりごと',
            synopsis: null,
            characters: [{ full: 'Maomao', native: '猫猫' }, { full: 'Jinshi', native: '壬氏' }]
        };
        expect(whisperPromptOf('The Apothecary Diaries', seriesContext, 'Japanese')).toBe('薬屋のひとりごと: 猫猫, 壬氏');
        expect(piecePromptOf('The Apothecary Diaries', ['こんにちは'], seriesContext, 'Japanese')).toBe('薬屋のひとりごと: 猫猫, 壬氏\nこんにちは');
        expect(whisperPromptOf('The Apothecary Diaries', seriesContext, 'English')).toBe('The Apothecary Diaries: Maomao, Jinshi');
    });

    it('clamps prompt header on whole name boundaries and drops oldest previous lines before exceeding 240 chars', () => {
        const characters = Array.from({ length: 30 }, (_unused, index) => {
            return { full: `Character${String(index).padStart(2, '0')}`, native: null };
        });
        const header = whisperPromptOf('Long Series', { title: 'Long Series', nativeTitle: null, synopsis: null, characters });
        expect(header.length).toBeLessThanOrEqual(240);
        expect(header.endsWith(',')).toBe(false);
        expect(/Character\d{2}$/.test(header)).toBe(true);
        const prompt = piecePromptOf('Title', ['あ'.repeat(160), 'い'.repeat(160)], null);
        expect(prompt.length).toBeLessThanOrEqual(240);
        expect(prompt).toBe('Title\n' + 'い'.repeat(160));
    });

    it('does not block part transcription on resolveSeriesContext, and uses the resolved context for translation', async () => {
        const seriesContext = {
            title: 'Death Parade',
            nativeTitle: 'デス・パレード',
            synopsis: 'Souls are judged at Quindecim.',
            characters: [{ full: 'Decim', native: 'デキム' }]
        };
        let releaseContext: (value: typeof seriesContext) => void = () => {
            return undefined;
        };
        let partsCompleted = 0;
        const resolveSeriesContext = vi.fn(() => {
            return new Promise<typeof seriesContext>((resolve) => {
                releaseContext = resolve;
            });
        });
        const ask = vi.fn<Ask>(async () => {
            partsCompleted += 1;
            const text = partsCompleted === 1 ? FIRST_PART : SECOND_PART;
            if (partsCompleted === 2) {
                releaseContext(seriesContext);
            }
            return { ok: true, text };
        });
        const translate = translating();
        const { dependencies } = setup(ask, translate, { resolveSeriesContext }, 'english');
        const result = await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Spanish', title: 'Death Parade' }, dependencies, vi.fn());
        expect(result).toEqual({
            ok: true,
            tracks: [{ id: 'generated-Spanish', label: 'Spanish', kind: 'generated' }],
            generated: { id: 'generated-Spanish', label: 'Spanish', kind: 'generated' }
        });
        expect(partsCompleted).toBe(2);
        expect(resolveSeriesContext).toHaveBeenCalledTimes(1);
        expect(translate.mock.calls[0]?.[0]).toBe(systemPromptFor('Spanish', { title: 'Death Parade' }, seriesContext));
    });

    it('falls back to the bare title when resolveSeriesContext rejects', async () => {
        const ask = speaking(FIRST_PART, SECOND_PART);
        const translate = translating();
        const { dependencies } = setup(
            ask,
            translate,
            {
                resolveSeriesContext: async () => {
                    throw new Error('anilist down');
                }
            },
            'english'
        );
        const result = await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Spanish', title: 'Death Parade' }, dependencies, vi.fn());
        expect(result).toEqual({
            ok: true,
            tracks: [{ id: 'generated-Spanish', label: 'Spanish', kind: 'generated' }],
            generated: { id: 'generated-Spanish', label: 'Spanish', kind: 'generated' }
        });
        expect(translate.mock.calls[0]?.[0]).toBe(systemPromptFor('Spanish', { title: 'Death Parade' }, null));
    });

    it('returns cancelled without calling translate when aborted while awaiting seriesContext before translation', async () => {
        const controller = new AbortController();
        let releaseContext: (value: null) => void = () => {
            return undefined;
        };
        let partsDone = 0;
        const ask = vi.fn<Ask>(async () => {
            partsDone += 1;
            return { ok: true, text: partsDone === 1 ? FIRST_PART : SECOND_PART };
        });
        const translate = translating();
        const onProgress = vi.fn();
        const { files, dependencies } = setup(
            ask,
            translate,
            {
                resolveSeriesContext: () => {
                    return new Promise<null>((resolve) => {
                        releaseContext = resolve;
                    });
                }
            },
            'english'
        );
        const running = generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Spanish', title: 'Death Parade' }, dependencies, onProgress, controller.signal);
        await vi.waitFor(() => {
            expect(partsDone).toBe(2);
        });
        controller.abort();
        releaseContext(null);
        expect(await running).toEqual({ ok: false, reason: 'cancelled' });
        expect(translate).not.toHaveBeenCalled();
        expect(files.written).toEqual({});
        expect(
            onProgress.mock.calls.some((call) => {
                return (call[2] as GenerationProgressExtra).phase === 'translating';
            })
        ).toBe(false);
    });

    it('uses request.seriesContext directly without calling resolveSeriesContext', async () => {
        const seriesContext = {
            title: 'Death Parade',
            nativeTitle: 'デス・パレード',
            synopsis: 'Souls are judged at Quindecim.',
            characters: [{ full: 'Decim', native: 'デキム' }]
        };
        const resolveSeriesContext = vi.fn(async () => {
            return null;
        });
        const ask = speaking(FIRST_PART, SECOND_PART);
        const translate = translating();
        const { dependencies } = setup(ask, translate, { resolveSeriesContext }, 'english');
        const result = await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Spanish', title: 'Death Parade', seriesContext }, dependencies, vi.fn());
        expect(result).toEqual({
            ok: true,
            tracks: [{ id: 'generated-Spanish', label: 'Spanish', kind: 'generated' }],
            generated: { id: 'generated-Spanish', label: 'Spanish', kind: 'generated' }
        });
        expect(resolveSeriesContext).not.toHaveBeenCalled();
        expect(ask.mock.calls[0]?.[0].prompt).toBe('デス・パレード: デキム');
        expect(translate.mock.calls[0]?.[0]).toBe(systemPromptFor('Spanish', { title: 'Death Parade' }, seriesContext));
    });
});

describe('generateEpisodeSubtitle: transcribing and translating the text, when the language of the subtitle is another one', () => {
    it('transcribes in the language that is spoken, translates the text into the language that is wanted, keeps the times and saves only that subtitle', async () => {
        const ask = speaking(FIRST_PART, SECOND_PART);
        const { files, translate, dependencies } = setup(ask);
        const result = await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Spanish', title: TITLE }, dependencies, vi.fn());
        expect(result).toEqual({
            ok: true,
            tracks: [{ id: 'generated-Spanish', label: 'Spanish', kind: 'generated' }],
            generated: { id: 'generated-Spanish', label: 'Spanish', kind: 'generated' }
        });
        expect(ask.mock.calls.map((call) => {
            return [call[0].task, call[0].languageCode];
        })).toEqual([['transcribe', 'ja'], ['transcribe', 'ja']]);
        expect(translate).toHaveBeenCalledTimes(1);
        expect(translate.mock.calls[0]?.[0]).toBe(systemPromptFor('Spanish', { title: TITLE }));
        expect(translate.mock.calls[0]?.[1]).toBe(JSON.stringify([{ i: 1, source: 'こんにちは' }, { i: 2, source: 'またね' }, { i: 3, source: 'ただいま' }]));
        expect(files.written).toEqual({
            [generatedFile('Spanish')]: TRANSCRIBED.replace('こんにちは', '[こんにちは]').replace('またね', '[またね]').replace('ただいま', '[ただいま]')
        });
    });

    it('cleans transcribed cues while keeping speakers aligned and flags foreign leakage in transcribe-translate', async () => {
        const dirty = 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n   \n\n00:00:02.000 --> 00:00:03.000\nこんにちは?\n\n00:00:03.000 --> 00:00:04.000\nWhere?\n';
        const ask = vi.fn<Ask>(async () => {
            return { ok: true, text: dirty, speakers: ['spk_empty', 'spk_a', 'spk_b'] };
        });
        const { files, translate, dependencies } = setup(ask);
        const result = await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Portuguese (Brazil)', title: TITLE }, dependencies, vi.fn());
        expect(result).toEqual({
            ok: true,
            tracks: [{ id: 'generated-Portuguese (Brazil)', label: 'Portuguese (Brazil)', kind: 'generated' }],
            generated: { id: 'generated-Portuguese (Brazil)', label: 'Portuguese (Brazil)', kind: 'generated' }
        });
        expect(translate).toHaveBeenCalledTimes(1);
        expect(translate.mock.calls[0]?.[0]).toBe(
            systemPromptFor('Portuguese (Brazil)', { title: TITLE }, null, {
                speakers: ['p1_spk_a', 'p1_spk_b', 'p2_spk_a', 'p2_spk_b'],
                foreignLeakageIndices: [2, 4]
            })
        );
        expect(translate.mock.calls[0]?.[1]).toBe(
            JSON.stringify([
                { i: 1, source: 'こんにちは？' },
                { i: 2, source: 'Where？' },
                { i: 3, source: 'こんにちは？' },
                { i: 4, source: 'Where？' }
            ])
        );
        expect(files.written[generatedFile('Portuguese (Brazil)')]).toBe(
            'WEBVTT\n\n00:00:02.000 --> 00:00:03.000\n[こんにちは？]\n\n00:00:03.000 --> 00:00:04.000\n[Where？]\n\n00:10:02.000 --> 00:10:03.000\n[こんにちは？]\n\n00:10:03.000 --> 00:10:04.000\n[Where？]\n'
        );
    });

    it('tells how far the transcription and then the translation are', async () => {
        const { dependencies } = setup(speaking(FIRST_PART, SECOND_PART));
        const onProgress = vi.fn<(done: number, total: number, extra: GenerationProgressExtra) => void>();
        await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Spanish', title: TITLE }, dependencies, onProgress);
        const plan = 'transcribe-translate';
        expect(onProgress.mock.calls).toEqual([
            [0, 1, { phase: 'extracting', plan }],
            [0, 2, { phase: 'sending', plan, sentBytes: 0, totalBytes: 1600 }],
            [1, 2, { phase: 'sending', plan, sentBytes: 1000, totalBytes: 1600 }],
            [2, 2, { phase: 'sending', plan, sentBytes: 1600, totalBytes: 1600 }],
            [0, 3, { phase: 'translating', plan }],
            [0, 3, { phase: 'translating', plan }],
            [3, 3, { phase: 'translating', plan }],
            [0, 1, { phase: 'saving', plan }]
        ]);
    });

    it('gives the error of the translation and saves nothing, not even what was transcribed', async () => {
        const translate = vi.fn<Translate>(async (): Promise<LlmCompletionResult> => {
            return { ok: false, error: { code: 'QUOTA_EXCEEDED', raw: 'no credit' } };
        });
        const { files, audio, dependencies } = setup(speaking(FIRST_PART, SECOND_PART), translate);
        expect(await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Spanish', title: TITLE }, dependencies, vi.fn())).toEqual({
            ok: false,
            reason: 'failed',
            error: { code: 'QUOTA_EXCEEDED', raw: 'no credit' }
        });
        expect(files.written).toEqual({});
        expect(audio.removed).toEqual([WORK]);
    });

    it('says it was cancelled when the translation was', async () => {
        const translate = vi.fn<Translate>(async (): Promise<LlmCompletionResult> => {
            return { ok: false, error: { code: 'CANCELLED', raw: 'The translation was cancelled.' } };
        });
        const { dependencies } = setup(speaking(FIRST_PART, SECOND_PART), translate);
        expect(await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Spanish', title: TITLE }, dependencies, vi.fn())).toEqual({ ok: false, reason: 'cancelled' });
    });

    it('does not translate when the user cancels while the last part is answered', async () => {
        const controller = new AbortController();
        const ask = vi.fn<Ask>(async (): Promise<LlmCompletionResult> => {
            controller.abort();
            return { ok: true, text: FIRST_PART };
        });
        const { files, translate, dependencies } = setup(ask, translating(), { audio: audioFiles(['part-000.mp3']) });
        expect(await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Spanish', title: TITLE }, dependencies, vi.fn(), controller.signal)).toEqual({ ok: false, reason: 'cancelled' });
        expect(translate).not.toHaveBeenCalled();
        expect(files.written).toEqual({});
    });
});

describe('generateEpisodeSubtitle: before anything is sent', () => {
    it.each(['no-token', 'no-model', 'no-address'] as const)('says the settings lack what "%s" says for the speech to text, and takes no audio out', async (reason) => {
        const ask = speaking();
        const { audio, ffmpeg, files, dependencies } = setup(ask, translating(), {
            speech: () => {
                return { ok: false, reason };
            }
        });
        expect(await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Japanese', title: TITLE }, dependencies, vi.fn())).toEqual({ ok: false, reason });
        expect(audio.makeDirectory).not.toHaveBeenCalled();
        expect(ffmpeg).not.toHaveBeenCalled();
        expect(ask).not.toHaveBeenCalled();
        expect(files.written).toEqual({});
    });

    it.each([
        ['no-token', 'no-translation-token'],
        ['no-model', 'no-translation-model'],
        ['no-address', 'no-translation-address']
    ] as const)('says the settings lack what "%s" says for the translation, when the plan needs it, before the audio is taken out or sent', async (lack, reason) => {
        const ask = speaking();
        const { audio, ffmpeg, dependencies } = setup(ask, translating(), {
            translation: () => {
                return { ok: false, reason: lack };
            }
        });
        expect(await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Spanish', title: TITLE }, dependencies, vi.fn())).toEqual({ ok: false, reason });
        expect(audio.makeDirectory).not.toHaveBeenCalled();
        expect(ffmpeg).not.toHaveBeenCalled();
        expect(ask).not.toHaveBeenCalled();
    });

    it.each([
        ['Japanese', 'Japanese'],
        ['Japanese', 'English']
    ] as const)('does not look for the translation when the audio in %s goes to a subtitle in %s', async (audioLanguage, language) => {
        const translation = vi.fn((): LlmAccess => {
            return { ok: false, reason: 'no-token' };
        });
        const { dependencies } = setup(speaking(FIRST_PART, SECOND_PART), translating(), { translation });
        const result = await generateEpisodeSubtitle(VIDEO, { audioLanguage, language, title: TITLE }, dependencies, vi.fn());
        expect(result).toMatchObject({ ok: true });
        expect(translation).not.toHaveBeenCalled();
    });

    it('says it was cancelled, and takes no audio out, when the signal was aborted already', async () => {
        const { audio, ffmpeg, dependencies } = setup(speaking());
        const controller = new AbortController();
        controller.abort();
        expect(await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Japanese', title: TITLE }, dependencies, vi.fn(), controller.signal)).toEqual({ ok: false, reason: 'cancelled' });
        expect(audio.makeDirectory).not.toHaveBeenCalled();
        expect(ffmpeg).not.toHaveBeenCalled();
    });
});

describe('generationSetupGap', () => {
    const READY_TRANSLATION = (): LlmAccess => {
        return { ok: true, ask: translating() };
    };

    function speechOf(translatesTo: SpeechTranslatesTo): () => SpeechAccess {
        return () => {
            return { ok: true, translatesTo, cutsAtPauses: false, ask: speaking() };
        };
    }

    it('has nothing missing when the speech service, and the translation when the plan needs it, are ready', () => {
        expect(generationSetupGap({ audioLanguage: 'Japanese', language: 'Spanish' }, { speech: speechOf('english'), translation: READY_TRANSLATION })).toBeNull();
        expect(generationSetupGap({ audioLanguage: 'Japanese', language: 'Japanese' }, { speech: speechOf('english'), translation: READY_TRANSLATION })).toBeNull();
    });

    it.each(['no-token', 'no-model', 'no-address'] as const)('says the speech service lacks "%s", without looking at the translation', (reason) => {
        const translation = vi.fn(READY_TRANSLATION);
        const speech = (): SpeechAccess => {
            return { ok: false, reason };
        };
        expect(generationSetupGap({ audioLanguage: 'Japanese', language: 'Spanish' }, { speech, translation })).toBe(reason);
        expect(translation).not.toHaveBeenCalled();
    });

    it.each([
        ['no-token', 'no-translation-token'],
        ['no-model', 'no-translation-model'],
        ['no-address', 'no-translation-address']
    ] as const)('says the translation lacks what "%s" says when the plan transcribes and then translates', (lack, reason) => {
        const translation = (): LlmAccess => {
            return { ok: false, reason: lack };
        };
        expect(generationSetupGap({ audioLanguage: 'Japanese', language: 'Spanish' }, { speech: speechOf('english'), translation })).toBe(reason);
        expect(generationSetupGap({ audioLanguage: 'Japanese', language: 'English' }, { speech: speechOf('none'), translation })).toBe(reason);
    });

    it.each([
        ['the subtitle is in the spoken language', 'Japanese', 'Japanese', 'english'],
        ['the subtitle is in Brazilian Portuguese and Portuguese is spoken', 'Portuguese', 'Portuguese (Brazil)', 'none'],
        ['the speech service writes English at once', 'Japanese', 'English', 'english']
    ] as const)('does not look at the translation when %s', (_name, audioLanguage, language, translatesTo) => {
        const translation = vi.fn((): LlmAccess => {
            return { ok: false, reason: 'no-token' };
        });
        expect(generationSetupGap({ audioLanguage, language }, { speech: speechOf(translatesTo), translation })).toBeNull();
        expect(translation).not.toHaveBeenCalled();
    });
});

describe('generateEpisodeSubtitle: when the audio cannot be taken out', () => {
    it.each(['extract-failed', 'no-audio'] as const)('says why (%s), sends nothing and removes the folder', async (reason) => {
        const ask = speaking();
        const ffmpeg = vi.fn<FfmpegRunner>(async () => {
            return reason === 'extract-failed' ? { code: 1, stderr: 'boom' } : { code: 0, stderr: '' };
        });
        const audio = audioFiles(reason === 'no-audio' ? [] : ['part-000.mp3']);
        const { files, dependencies } = setup(ask, translating(), { ffmpeg, audio });
        expect(await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Japanese', title: TITLE }, dependencies, vi.fn())).toEqual({ ok: false, reason });
        expect(ask).not.toHaveBeenCalled();
        expect(files.written).toEqual({});
        expect(audio.removed).toEqual([WORK]);
    });

    it('says it was cancelled, not that it failed, when the user cancelled while ffmpeg ran', async () => {
        const controller = new AbortController();
        const ffmpeg = vi.fn<FfmpegRunner>(async () => {
            controller.abort();
            return { code: null, stderr: '' };
        });
        const audio = audioFiles();
        const { dependencies } = setup(speaking(), translating(), { ffmpeg, audio });
        expect(await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Japanese', title: TITLE }, dependencies, vi.fn(), controller.signal)).toEqual({ ok: false, reason: 'cancelled' });
        expect(audio.removed).toEqual([WORK]);
    });
});

describe('generateEpisodeSubtitle: when the service does not work', () => {
    it('gives the error of the service, saves nothing and removes the folder', async () => {
        const ask = speaking({ ok: false, error: { code: 'INVALID_TOKEN', raw: 'bad key' } });
        const { files, audio, dependencies } = setup(ask);
        const onProgress = vi.fn();
        expect(await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Japanese', title: TITLE }, dependencies, onProgress)).toEqual({
            ok: false,
            reason: 'failed',
            error: { code: 'INVALID_TOKEN', raw: 'bad key' }
        });
        expect(ask).toHaveBeenCalledTimes(1);
        expect(onProgress).toHaveBeenLastCalledWith(0, 2, { phase: 'sending', plan: 'transcribe', sentBytes: 0, totalBytes: 1600 });
        expect(files.written).toEqual({});
        expect(audio.removed).toEqual([WORK]);
    });

    it('stops at the part that failed and saves nothing, even when the earlier ones went well', async () => {
        const ask = speaking(FIRST_PART, { ok: false, error: { code: 'QUOTA_EXCEEDED', raw: 'no credit' } });
        const { files, dependencies } = setup(ask);
        expect(await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Japanese', title: TITLE }, dependencies, vi.fn())).toEqual({
            ok: false,
            reason: 'failed',
            error: { code: 'QUOTA_EXCEEDED', raw: 'no credit' }
        });
        expect(files.written).toEqual({});
    });

    it('says it was cancelled when the service answers that it was', async () => {
        const ask = speaking({ ok: false, error: { code: 'CANCELLED', raw: 'The subtitle was cancelled.' } });
        const { dependencies } = setup(ask);
        expect(await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Japanese', title: TITLE }, dependencies, vi.fn())).toEqual({ ok: false, reason: 'cancelled' });
    });

    it('does not ask the next part when the user cancelled', async () => {
        const controller = new AbortController();
        const ask = vi.fn<Ask>(async (): Promise<LlmCompletionResult> => {
            controller.abort();
            return { ok: true, text: FIRST_PART };
        });
        const { files, audio, dependencies } = setup(ask);
        expect(await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Japanese', title: TITLE }, dependencies, vi.fn(), controller.signal)).toEqual({ ok: false, reason: 'cancelled' });
        expect(ask).toHaveBeenCalledTimes(1);
        expect(files.written).toEqual({});
        expect(audio.removed).toEqual([WORK]);
    });

    describe('when it asks to slow down', () => {
        const limited = (seconds?: number): LlmCompletionResult => {
            return { ok: false, error: seconds === undefined ? { code: 'RATE_LIMITED', raw: 'slow' } : { code: 'RATE_LIMITED', raw: 'slow', retryAfterSeconds: seconds } };
        };

        it('waits as long as the service asked and asks the part again', async () => {
            const sleep = vi.fn(async () => {
                return undefined;
            });
            const ask = speaking(limited(2), FIRST_PART, SECOND_PART);
            const { dependencies } = setup(ask, translating(), { sleep });
            const controller = new AbortController();
            expect(await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Japanese', title: TITLE }, dependencies, vi.fn(), controller.signal)).toMatchObject({ ok: true });
            expect(sleep).toHaveBeenCalledTimes(1);
            expect(sleep).toHaveBeenCalledWith(2000, controller.signal);
            expect(ask).toHaveBeenCalledTimes(3);
        });

        it('waits a default time when the service did not say how long, and never more than the longest wait', async () => {
            const sleep = vi.fn(async () => {
                return undefined;
            });
            const ask = speaking(limited(), limited(3600), 'WEBVTT\n', 'WEBVTT\n');
            const { dependencies } = setup(ask, translating(), { sleep });
            await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Japanese', title: TITLE }, dependencies, vi.fn());
            expect(sleep.mock.calls).toEqual([[5000, undefined], [60000, undefined]]);
        });

        it('gives up after waiting as many times as it may', async () => {
            const sleep = vi.fn(async () => {
                return undefined;
            });
            const ask = vi.fn<Ask>(async (): Promise<LlmCompletionResult> => {
                return limited(1);
            });
            const { dependencies } = setup(ask, translating(), { sleep });
            expect(await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Japanese', title: TITLE }, dependencies, vi.fn())).toEqual({
                ok: false,
                reason: 'failed',
                error: { code: 'RATE_LIMITED', raw: 'slow', retryAfterSeconds: 1 }
            });
            expect(sleep).toHaveBeenCalledTimes(4);
            expect(ask).toHaveBeenCalledTimes(5);
        });

        it('stops waiting when the user cancels, without asking the part again', async () => {
            const controller = new AbortController();
            const sleep = vi.fn(async () => {
                controller.abort();
            });
            const ask = vi.fn<Ask>(async (): Promise<LlmCompletionResult> => {
                return limited(1);
            });
            const { dependencies } = setup(ask, translating(), { sleep });
            expect(await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Japanese', title: TITLE }, dependencies, vi.fn(), controller.signal)).toEqual({ ok: false, reason: 'cancelled' });
            expect(ask).toHaveBeenCalledTimes(1);
        });
    });
});

describe('generateEpisodeSubtitle: when there is nothing to save', () => {
    it('says no speech was recognized when no part had any cue, and saves nothing', async () => {
        const { files, audio, translate, dependencies } = setup(speaking('WEBVTT\n', 'WEBVTT\n\nNOTE nothing\n'));
        expect(await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Spanish', title: TITLE }, dependencies, vi.fn())).toEqual({ ok: false, reason: 'no-speech' });
        expect(files.written).toEqual({});
        expect(translate).not.toHaveBeenCalled();
        expect(audio.removed).toEqual([WORK]);
    });

    it('saves the cues of the parts that had speech when another part had none', async () => {
        const { files, dependencies } = setup(speaking('WEBVTT\n', SECOND_PART));
        await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Japanese', title: TITLE }, dependencies, vi.fn());
        expect(files.written[generatedFile('Japanese')]).toBe('WEBVTT\n\n00:10:02.000 --> 00:10:04.500\nただいま\n');
    });

    it('says the file is unreadable when it cannot be saved, and still removes the folder', async () => {
        const files = memory({ [VIDEO]: 'v' }, {
            write: () => {
                throw new Error('disk full');
            }
        });
        const audio = audioFiles();
        const { dependencies } = setup(speaking(FIRST_PART, SECOND_PART), translating(), { files, audio });
        expect(await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Japanese', title: TITLE }, dependencies, vi.fn())).toEqual({ ok: false, reason: 'unreadable' });
        expect(audio.removed).toEqual([WORK]);
    });

    it('says the file is unreadable when it is not among the subtitles after it was saved', async () => {
        const base = memory({ [VIDEO]: 'v' });
        const files: SubtitleFileSystem = {
            ...base,
            list: (directory) => {
                return base.list(directory).filter((name) => {
                    return !name.includes('generated-');
                });
            }
        };
        const { dependencies } = setup(speaking(FIRST_PART, SECOND_PART), translating(), { files });
        expect(await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Japanese', title: TITLE }, dependencies, vi.fn())).toEqual({ ok: false, reason: 'unreadable' });
    });
});

describe('piecePromptOf', () => {
    it.each([
        ['the name of the series alone, for the first piece', 'Naruto', [], 'Naruto'],
        ['nothing, with no name and no piece before', null, [], ''],
        ['the name, then what was said before joined by spaces', 'Naruto', ['こんにちは', 'またね'], 'Naruto\nこんにちは またね'],
        ['only what was said before, with no name', null, ['こんにちは'], 'こんにちは'],
        ['no room for the pieces where nothing was said', 'Naruto', ['', 'またね'], 'Naruto\nまたね'],
        ['the name alone when nothing was said before', 'Naruto', ['', ''], 'Naruto']
    ] as const)('is %s', (_name, title, previous, prompt) => {
        expect(piecePromptOf(title, previous)).toBe(prompt);
    });
});

const LINE_SECONDS = 1.5;

function linesPcm(count: number): Uint8Array {
    const stretches: PcmStretch[] = [silence(1)];
    for (let line = 0; line < count; line += 1) {
        stretches.push(tone(LINE_SECONDS), silence(1));
    }
    return pcmOf(stretches);
}

const TWO_LINES = pcmOf([silence(1), tone(2), silence(1), tone(2), silence(1)]);
const TWO_LINES_VTT = 'WEBVTT\n\n00:00:00.750 --> 00:00:03.200\nこんにちは\n\n00:00:03.750 --> 00:00:06.200\nまたね\n';
const DECODE_ARGS = ['-hide_banner', '-nostdin', '-y', '-v', 'error', '-i', VIDEO, '-vn', '-af', 'aresample=first_pts=0,highpass=f=250,lowpass=f=3500', '-ac', '1', '-ar', '16000', '-f', 's16le', join(WORK, 'speech.pcm')];
const PIECE_BYTES = 100;

function pieceNames(count: number): string[] {
    return Array.from({ length: count }, (_unused, index) => {
        return `piece-${String(index).padStart(4, '0')}.mp3`;
    });
}

function piecesFolder(pcm: Uint8Array | null, pieces: number): AudioFiles & { removed: string[] } {
    const removed: string[] = [];
    return {
        removed,
        makeDirectory: vi.fn(() => {
            return WORK;
        }),
        list: vi.fn(() => {
            return [...(pcm === null ? [] : ['speech.pcm']), ...pieceNames(pieces)];
        }),
        read: vi.fn((path: string) => {
            return path.endsWith('speech.pcm') ? (pcm as Uint8Array) : new TextEncoder().encode(path);
        }),
        size: vi.fn(() => {
            return PIECE_BYTES;
        }),
        remove: vi.fn((directory: string) => {
            removed.push(directory);
        })
    };
}

function hearing(texts: readonly string[]): ReturnType<typeof vi.fn<Ask>> {
    return vi.fn<Ask>(async (input): Promise<LlmCompletionResult> => {
        const index = Number(/piece-(\d+)\.mp3/.exec(input.fileName)?.[1]);
        return { ok: true, text: texts[index] ?? '' };
    });
}

function cuttingSetup(ask: ReturnType<typeof vi.fn<Ask>>, { pcm = TWO_LINES as Uint8Array | null, pieces = 2, translate = translating(), ffmpeg = ffmpegOk() } = {}) {
    const files = memory({ [VIDEO]: 'v' });
    const audio = piecesFolder(pcm, pieces);
    const translation = vi.fn((): LlmAccess => {
        return { ok: true, ask: translate };
    });
    const sleep = vi.fn(async () => {
        return undefined;
    });
    const dependencies: SubtitleGenerationDependencies = {
        speech: () => {
            return { ok: true, translatesTo: 'none', cutsAtPauses: true, ask };
        },
        translation,
        ffmpeg,
        audio,
        files,
        sleep
    };
    return { files, audio, ffmpeg, translation, translate, sleep, dependencies };
}

function piecesArgs(cutTimes: string): string[] {
    return ['-hide_banner', '-nostdin', '-y', '-v', 'error', '-i', VIDEO, '-vn', '-af', 'aresample=first_pts=0', '-ac', '1', '-ar', '16000', '-c:a', 'libmp3lame', '-b:a', '32k', '-f', 'segment', '-segment_times', cutTimes, '-reset_timestamps', '1', join(WORK, 'piece-%04d.mp3')];
}

function askedInputs(ask: ReturnType<typeof vi.fn<Ask>>): SpeechInput[] {
    return ask.mock.calls
        .map((call) => {
            return call[0];
        })
        .sort((first, second) => {
            return first.fileName.localeCompare(second.fileName, 'en', { numeric: true });
        });
}

describe('estimateSubtitleGeneration: cutting the audio at its pauses', () => {
    const PROBE = '  Duration: 00:00:07.00, start: 0.000000\n  Stream #0:1: Audio: aac (LC), 48000 Hz, stereo';

    function measuring(decodeCode = 0): ReturnType<typeof vi.fn<FfmpegRunner>> {
        return vi.fn<FfmpegRunner>(async (args) => {
            return args.includes('-vn') ? { code: decodeCode, stderr: '' } : { code: 1, stderr: PROBE };
        });
    }

    it('says there is one request for each piece, decoding the audio in a folder that it removes afterwards', async () => {
        const ffmpeg = measuring();
        const audio = piecesFolder(TWO_LINES, 0);
        expect(await estimateSubtitleGeneration(VIDEO, ffmpeg, { cutsAtPauses: true, audio })).toEqual({ ok: true, seconds: 7, parts: 2, approxBytes: 28_000 });
        expect(ffmpeg.mock.calls).toEqual([[['-hide_banner', '-nostdin', '-i', VIDEO]], [DECODE_ARGS, undefined]]);
        expect(audio.makeDirectory).toHaveBeenCalledTimes(1);
        expect(audio.removed).toEqual([WORK]);
    });

    it('says there are no requests when nothing is said in the audio', async () => {
        const audio = piecesFolder(pcmOf([silence(3)]), 0);
        expect(await estimateSubtitleGeneration(VIDEO, measuring(), { cutsAtPauses: true, audio })).toEqual({ ok: true, seconds: 7, parts: 0, approxBytes: 28_000 });
    });

    it('decodes nothing when the video has no audio', async () => {
        const ffmpeg = vi.fn<FfmpegRunner>(async () => {
            return { code: 1, stderr: '  Duration: 00:00:07.00, start: 0.0\n  Stream #0:0: Video: h264' };
        });
        const audio = piecesFolder(TWO_LINES, 0);
        expect(await estimateSubtitleGeneration(VIDEO, ffmpeg, { cutsAtPauses: true, audio })).toEqual({ ok: false, reason: 'no-audio' });
        expect(ffmpeg).toHaveBeenCalledTimes(1);
        expect(audio.makeDirectory).not.toHaveBeenCalled();
    });

    it.each([
        ['ffmpeg fails to decode it', 1, TWO_LINES, 'extract-failed'],
        ['the decoded audio is not there', 0, null, 'no-audio'],
        ['the decoded audio is empty', 0, new Uint8Array(0), 'no-audio']
    ] as const)('says why when %s, and removes the folder', async (_name, code, pcm, reason) => {
        const audio = piecesFolder(pcm, 0);
        expect(await estimateSubtitleGeneration(VIDEO, measuring(code), { cutsAtPauses: true, audio })).toEqual({ ok: false, reason });
        expect(audio.removed).toEqual([WORK]);
    });

    it('counts parts of ten minutes, decoding nothing, when the audio is not cut at its pauses', async () => {
        const ffmpeg = measuring();
        const audio = piecesFolder(TWO_LINES, 0);
        expect(await estimateSubtitleGeneration(VIDEO, ffmpeg, { cutsAtPauses: false, audio })).toEqual({ ok: true, seconds: 7, parts: 1, approxBytes: 28_000 });
        expect(ffmpeg).toHaveBeenCalledTimes(1);
        expect(audio.makeDirectory).not.toHaveBeenCalled();
    });
});

describe('generateEpisodeSubtitle: cutting the audio at its pauses', () => {
    it('cuts the audio at its pauses, asks for the text of each piece with the name of the series, and saves the lines with the times of their speech', async () => {
        const ask = hearing(['こんにちは', 'またね']);
        const { files, audio, ffmpeg, translation, dependencies } = cuttingSetup(ask);
        expect(await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Japanese', title: TITLE }, dependencies, vi.fn())).toEqual({
            ok: true,
            tracks: [{ id: 'generated-Japanese', label: 'Japanese', kind: 'generated' }],
            generated: { id: 'generated-Japanese', label: 'Japanese', kind: 'generated' }
        });
        expect(files.written).toEqual({ [generatedFile('Japanese')]: TWO_LINES_VTT });
        expect(ffmpeg.mock.calls).toEqual([[DECODE_ARGS, undefined], [piecesArgs('3.500'), undefined]]);
        expect(askedInputs(ask)).toEqual([0, 1].map((index) => {
            return {
                task: 'transcribe',
                audio: new TextEncoder().encode(join(WORK, pieceNames(2)[index] as string)),
                fileName: `piece-${index}.mp3`,
                languageCode: 'ja',
                prompt: TITLE,
                signal: expect.any(AbortSignal)
            };
        }));
        expect(translation).not.toHaveBeenCalled();
        expect(audio.removed).toEqual([WORK]);
    });

    it('decodes the audio and cuts it with the signal of the subtitle', async () => {
        const controller = new AbortController();
        const { ffmpeg, dependencies } = cuttingSetup(hearing(['a', 'b']));
        await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Japanese', title: TITLE }, dependencies, vi.fn(), controller.signal);
        expect(ffmpeg.mock.calls).toEqual([[DECODE_ARGS, controller.signal], [piecesArgs('3.500'), controller.signal]]);
    });

    it('cuts a single line into one file, with no segment muxer', async () => {
        const ask = hearing(['こんにちは']);
        const { files, ffmpeg, dependencies } = cuttingSetup(ask, { pcm: pcmOf([silence(1), tone(2), silence(1)]), pieces: 1 });
        await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Japanese', title: TITLE }, dependencies, vi.fn());
        expect(ffmpeg.mock.calls[1]?.[0]).toEqual(['-hide_banner', '-nostdin', '-y', '-v', 'error', '-i', VIDEO, '-vn', '-af', 'aresample=first_pts=0', '-ac', '1', '-ar', '16000', '-c:a', 'libmp3lame', '-b:a', '32k', '-f', 'mp3', join(WORK, 'piece-0000.mp3')]);
        expect(files.written[generatedFile('Japanese')]).toBe('WEBVTT\n\n00:00:00.750 --> 00:00:03.200\nこんにちは\n');
    });

    it('tells how it goes: the audio taken out, each piece answered with the bytes sent, and the saving', async () => {
        const onProgress = vi.fn<(done: number, total: number, extra: GenerationProgressExtra) => void>();
        const { dependencies } = cuttingSetup(hearing(['こんにちは', 'またね']));
        await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Japanese', title: TITLE }, dependencies, onProgress);
        expect(onProgress.mock.calls).toEqual([
            [0, 1, { phase: 'extracting', plan: 'transcribe' }],
            [0, 2, { phase: 'sending', plan: 'transcribe', sentBytes: 0, totalBytes: 200 }],
            [1, 2, { phase: 'sending', plan: 'transcribe', sentBytes: 100, totalBytes: 200 }],
            [2, 2, { phase: 'sending', plan: 'transcribe', sentBytes: 200, totalBytes: 200 }],
            [0, 1, { phase: 'saving', plan: 'transcribe' }]
        ]);
    });

    it(`sends the pieces in ${PIECE_STREAMS} streams over stretches of the audio, each piece with what was said in the ${CONTEXT_PIECES} before it in its stream`, async () => {
        const count = 13;
        const texts = Array.from({ length: count }, (_unused, index) => {
            return `line ${index}`;
        });
        const ask = hearing(texts);
        const { files, dependencies } = cuttingSetup(ask, { pcm: linesPcm(count), pieces: count });
        await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Japanese', title: TITLE }, dependencies, vi.fn());
        expect(askedInputs(ask).map((input) => {
            return [input.fileName, input.prompt];
        })).toEqual([
            ['piece-0.mp3', 'Naruto'],
            ['piece-1.mp3', 'Naruto\nline 0'],
            ['piece-2.mp3', 'Naruto\nline 0 line 1'],
            ['piece-3.mp3', 'Naruto'],
            ['piece-4.mp3', 'Naruto\nline 3'],
            ['piece-5.mp3', 'Naruto\nline 3 line 4'],
            ['piece-6.mp3', 'Naruto'],
            ['piece-7.mp3', 'Naruto\nline 6'],
            ['piece-8.mp3', 'Naruto\nline 6 line 7'],
            ['piece-9.mp3', 'Naruto'],
            ['piece-10.mp3', 'Naruto\nline 9'],
            ['piece-11.mp3', 'Naruto\nline 9 line 10'],
            ['piece-12.mp3', 'Naruto']
        ]);
        expect(ask.mock.calls.slice(0, 5).map((call) => {
            return call[0].fileName;
        })).toEqual(['piece-0.mp3', 'piece-3.mp3', 'piece-6.mp3', 'piece-9.mp3', 'piece-12.mp3']);
        const saved = files.written[generatedFile('Japanese')] as string;
        expect(saved.split('\n\n').slice(1, 3)).toEqual(['00:00:00.750 --> 00:00:02.700\nline 0', '00:00:03.250 --> 00:00:05.200\nline 1']);
        expect(saved.match(/-->/g)).toHaveLength(count);
    });

    it('sends what was said before alone when the series has no name', async () => {
        const ask = hearing(['a', 'b', 'c']);
        const { dependencies } = cuttingSetup(ask, { pcm: linesPcm(3), pieces: 3 });
        await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Japanese', title: null }, dependencies, vi.fn());
        expect(askedInputs(ask).map((input) => {
            return input.prompt;
        })).toEqual(['', '', '']);
    });

    it('leaves out the pieces where nothing was said, in the subtitle and in what goes with the next ones', async () => {
        const ask = hearing(['', '  ', 'c', 'd', 'e', 'f', 'g']);
        const { files, dependencies } = cuttingSetup(ask, { pcm: linesPcm(7), pieces: 7 });
        await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Japanese', title: TITLE }, dependencies, vi.fn());
        expect(askedInputs(ask).map((input) => {
            return input.prompt;
        })).toEqual(['Naruto', 'Naruto', 'Naruto', 'Naruto\nc', 'Naruto', 'Naruto\ne', 'Naruto']);
        const saved = files.written[generatedFile('Japanese')] as string;
        expect(saved.split('\n\n').slice(1).map((cue) => {
            return cue.split('\n')[1];
        })).toEqual(['c', 'd', 'e', 'f', 'g']);
        expect(saved.split('\n\n')[1]).toBe('00:00:05.750 --> 00:00:07.700\nc');
    });

    it('says no speech was recognized, and saves nothing, when every piece came back empty', async () => {
        const { files, translate, audio, dependencies } = cuttingSetup(hearing(['', '']));
        expect(await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Spanish', title: TITLE }, dependencies, vi.fn())).toEqual({ ok: false, reason: 'no-speech' });
        expect(files.written).toEqual({});
        expect(translate).not.toHaveBeenCalled();
        expect(audio.removed).toEqual([WORK]);
    });

    it('says no speech was recognized, without cutting the audio or asking the service, when there is no line in it', async () => {
        const ask = hearing([]);
        const { ffmpeg, files, dependencies } = cuttingSetup(ask, { pcm: pcmOf([silence(5)]), pieces: 0 });
        expect(await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Japanese', title: TITLE }, dependencies, vi.fn())).toEqual({ ok: false, reason: 'no-speech' });
        expect(ffmpeg).toHaveBeenCalledTimes(1);
        expect(ask).not.toHaveBeenCalled();
        expect(files.written).toEqual({});
    });

    it.each([
        ['ffmpeg fails to decode the audio', 'decode', 'extract-failed'],
        ['the decoded audio is not there', 'missing', 'no-audio'],
        ['ffmpeg fails to cut the pieces', 'cut', 'extract-failed'],
        ['ffmpeg cuts fewer pieces than there are lines', 'fewer', 'extract-failed']
    ] as const)('says why, asking nothing, when %s', async (_name, failure, reason) => {
        const ask = hearing(['a', 'b']);
        const ffmpeg = vi.fn<FfmpegRunner>(async (args) => {
            const failing = (failure === 'decode' && args.includes('s16le')) || (failure === 'cut' && args.includes('segment'));
            return { code: failing ? 1 : 0, stderr: '' };
        });
        const { files, audio, dependencies } = cuttingSetup(ask, { ffmpeg, pcm: failure === 'missing' ? null : TWO_LINES, pieces: failure === 'fewer' ? 1 : 2 });
        expect(await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Japanese', title: TITLE }, dependencies, vi.fn())).toEqual({ ok: false, reason });
        expect(ask).not.toHaveBeenCalled();
        expect(files.written).toEqual({});
        expect(audio.removed).toEqual([WORK]);
    });

    it('gives the first failure of the service and stops the other streams, saving nothing', async () => {
        const count = 13;
        const error = { code: 'INVALID_TOKEN' as const, raw: 'bad key' };
        const ask = vi.fn<Ask>(async (input): Promise<LlmCompletionResult> => {
            return input.fileName === 'piece-0.mp3' ? { ok: false, error } : { ok: true, text: 'text' };
        });
        const { files, audio, dependencies } = cuttingSetup(ask, { pcm: linesPcm(count), pieces: count });
        expect(await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Japanese', title: TITLE }, dependencies, vi.fn())).toEqual({ ok: false, reason: 'failed', error });
        expect(ask).toHaveBeenCalledTimes(5);
        expect((ask.mock.calls[1]?.[0].signal as AbortSignal).aborted).toBe(true);
        expect(files.written).toEqual({});
        expect(audio.removed).toEqual([WORK]);
    });

    it('waits and asks for a piece again when the service asks to slow down', async () => {
        let first = true;
        const ask = vi.fn<Ask>(async (input): Promise<LlmCompletionResult> => {
            if (input.fileName === 'piece-1.mp3' && first) {
                first = false;
                return { ok: false, error: { code: 'RATE_LIMITED', raw: 'slow down', retryAfterSeconds: 2 } };
            }
            return { ok: true, text: input.fileName === 'piece-0.mp3' ? 'こんにちは' : 'またね' };
        });
        const { files, sleep, dependencies } = cuttingSetup(ask);
        await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Japanese', title: TITLE }, dependencies, vi.fn());
        expect(sleep).toHaveBeenCalledWith(2000, expect.any(AbortSignal));
        expect(ask).toHaveBeenCalledTimes(3);
        expect(files.written[generatedFile('Japanese')]).toBe(TWO_LINES_VTT);
    });

    it.each(['decode', 'cut'] as const)('stops, asking nothing, when it is cancelled while ffmpeg works (%s)', async (step) => {
        const controller = new AbortController();
        const ask = hearing(['a', 'b']);
        const ffmpeg = vi.fn<FfmpegRunner>(async (args) => {
            if ((step === 'decode' && args.includes('s16le')) || (step === 'cut' && args.includes('segment'))) {
                controller.abort();
            }
            return { code: 0, stderr: '' };
        });
        const { files, audio, dependencies } = cuttingSetup(ask, { ffmpeg });
        expect(await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Japanese', title: TITLE }, dependencies, vi.fn(), controller.signal)).toEqual({ ok: false, reason: 'cancelled' });
        expect(ask).not.toHaveBeenCalled();
        expect(files.written).toEqual({});
        expect(audio.removed).toEqual([WORK]);
    });

    it('stops when it is cancelled while the pieces are sent, saving nothing', async () => {
        const controller = new AbortController();
        const ask = vi.fn<Ask>(async (input): Promise<LlmCompletionResult> => {
            controller.abort();
            return input.signal?.aborted === true ? { ok: false, error: { code: 'CANCELLED', raw: 'cancelled' } } : { ok: true, text: 'a' };
        });
        const { files, audio, dependencies } = cuttingSetup(ask);
        expect(await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Japanese', title: TITLE }, dependencies, vi.fn(), controller.signal)).toEqual({ ok: false, reason: 'cancelled' });
        expect(files.written).toEqual({});
        expect(audio.removed).toEqual([WORK]);
    });

    it.each(['English', 'Spanish'] as const)('transcribes and has the language model translate the text into %s, telling it the lines were heard from the audio of the series', async (language) => {
        const ask = hearing(['こんにちは', 'またね']);
        const onProgress = vi.fn<(done: number, total: number, extra: GenerationProgressExtra) => void>();
        const { files, translate, translation, dependencies } = cuttingSetup(ask);
        expect(await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language, title: TITLE }, dependencies, onProgress)).toMatchObject({ ok: true, generated: { id: `generated-${language}` } });
        expect(askedInputs(ask).map((input) => {
            return input.task;
        })).toEqual(['transcribe', 'transcribe']);
        expect(translation).toHaveBeenCalledTimes(1);
        expect(translate.mock.calls).toEqual([[systemPromptFor(language, { title: TITLE }), '[{"i":1,"source":"こんにちは"},{"i":2,"source":"またね"}]', undefined]]);
        expect(files.written).toEqual({ [generatedFile(language)]: 'WEBVTT\n\n00:00:00.750 --> 00:00:03.200\n[こんにちは]\n\n00:00:03.750 --> 00:00:06.200\n[またね]\n' });
        expect(onProgress.mock.calls.map((call) => {
            return [call[2].phase, call[2].plan];
        })).toEqual([
            ['extracting', 'transcribe-translate'],
            ['sending', 'transcribe-translate'],
            ['sending', 'transcribe-translate'],
            ['sending', 'transcribe-translate'],
            ['translating', 'transcribe-translate'],
            ['translating', 'transcribe-translate'],
            ['translating', 'transcribe-translate'],
            ['saving', 'transcribe-translate']
        ]);
    });

    it('tells the language model the lines were heard from the audio of a video when the series has no name', async () => {
        const { translate, dependencies } = cuttingSetup(hearing(['こんにちは', 'またね']));
        await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Spanish', title: null }, dependencies, vi.fn());
        expect(translate.mock.calls[0]?.[0]).toBe(systemPromptFor('Spanish', { title: null }));
    });

    it('says the translation has no token, before decoding or sending anything, when the subtitle is wanted in another language', async () => {
        const ask = hearing(['a', 'b']);
        const { ffmpeg, dependencies } = cuttingSetup(ask);
        dependencies.translation = () => {
            return { ok: false, reason: 'no-token' };
        };
        expect(await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'English', title: TITLE }, dependencies, vi.fn())).toEqual({ ok: false, reason: 'no-translation-token' });
        expect(ffmpeg).not.toHaveBeenCalled();
        expect(ask).not.toHaveBeenCalled();
    });

    it('does not retry BAD_RESPONSE for pause-cut pieces', async () => {
        const ask = vi.fn<Ask>(async (): Promise<LlmCompletionResult> => {
            return { ok: false, error: { code: 'BAD_RESPONSE', raw: 'bad json' } };
        });
        const { files, dependencies } = cuttingSetup(ask, { pcm: pcmOf([silence(1), tone(2)]), pieces: 1 });
        expect(await generateEpisodeSubtitle(VIDEO, { audioLanguage: 'Japanese', language: 'Japanese', title: TITLE }, dependencies, vi.fn())).toEqual({
            ok: false,
            reason: 'failed',
            error: { code: 'BAD_RESPONSE', raw: 'bad json' }
        });
        expect(ask).toHaveBeenCalledTimes(1);
        expect(files.written).toEqual({});
    });
});
