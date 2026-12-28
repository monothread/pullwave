// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createRef } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ANKI_SETTINGS, type AnkiApi } from '@shared/anki';
import { AnkiMiningPopup } from '@renderer/components/AnkiMiningPopup';

function mockAnkiApi(overrides: Partial<AnkiApi> = {}): AnkiApi {
    const api: AnkiApi = {
        status: vi.fn(async () => {
            return { ok: true as const, version: 6, decks: ['Default'], models: ['AnkiMining'], hasDefaultModel: true };
        }),
        modelFields: vi.fn(async () => {
            return { ok: true as const, fields: [] };
        }),
        ensureModel: vi.fn(async () => {
            return { ok: true as const, created: true };
        }),
        extractAudio: vi.fn(async () => {
            return { ok: true as const, media: { filename: 'pullwave-clip.mp3', data: 'QUJD' }, mime: 'audio/mpeg' };
        }),
        synthesizeWordAudio: vi.fn(async () => {
            return { ok: true as const, media: { filename: 'pullwave-word.mp3', data: 'V09S' }, mime: 'audio/mpeg' };
        }),
        voicevoxStatus: vi.fn(async () => {
            return {
                configured: false,
                supported: true,
                state: { id: 'voicevox' as const, status: 'missing' as const, version: null, bytesDone: 0, bytesTotal: 0, percent: 0, error: null }
            };
        }),
        installVoicevox: vi.fn(async () => {
            return {
                configured: false,
                supported: true,
                state: { id: 'voicevox' as const, status: 'missing' as const, version: null, bytesDone: 0, bytesTotal: 0, percent: 0, error: null }
            };
        }),
        onVoicevoxState: vi.fn(() => {
            return () => {
                return undefined;
            };
        }),
        addCard: vi.fn(async () => {
            return { ok: true as const, noteId: 42 };
        }),
        knownWords: vi.fn(async () => {
            return { ok: true as const, deckName: 'Default', fieldName: 'Expression', words: [] };
        }),
        aiLookup: vi.fn(async () => {
            return {
                ok: true as const,
                result: {
                    expression: '食べる',
                    reading: 'たべる',
                    meanings: ['comer'],
                    note: 'passado simples',
                    sentenceTranslation: 'Eu comi.',
                    sentenceTranslationHighlight: 'comi'
                }
            };
        }),
        listDictionaries: vi.fn(async () => {
            return [];
        }),
        importDictionary: vi.fn(async () => {
            return { ok: false as const, reason: 'cancelled' as const };
        }),
        removeDictionary: vi.fn(async () => {
            return [];
        }),
        lookupDictionary: vi.fn(async () => {
            return {
                ok: true as const,
                hasDictionary: true,
                entries: [
                    {
                        id: 1,
                        dictionaryName: 'JMdict',
                        expression: '猫',
                        reading: 'ねこ',
                        meanings: ['gato'],
                        partsOfSpeech: ['n'],
                        common: true,
                        frequency: 500,
                        pitch: [1],
                        reasons: [],
                        matchLength: 1
                    }
                ]
            };
        }),
        ...overrides
    };
    Object.defineProperty(window, 'api', {
        configurable: true,
        value: { anki: api }
    });
    return api;
}

describe('AnkiMiningPopup', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        if (typeof URL.createObjectURL !== 'function') {
            Object.defineProperty(URL, 'createObjectURL', {
                configurable: true,
                value: vi.fn(() => {
                    return 'blob:pullwave-audio-preview';
                })
            });
        }
        if (typeof URL.revokeObjectURL !== 'function') {
            Object.defineProperty(URL, 'revokeObjectURL', {
                configurable: true,
                value: vi.fn()
            });
        }
    });

    it('looks up dictionary entry, switches to AI showing translation and note, and sends card', async () => {
        const api = mockAnkiApi();
        const ref = createRef<HTMLVideoElement>();
        ref.current = document.createElement('video');
        const onSent = vi.fn();

        render(
            <AnkiMiningPopup
                video={ref}
                episodeId={7}
                animeTitle="Frieren"
                episodeNumber="01"
                selection={{ term: '猫', lookupText: '猫が好き', sentence: '猫が好き', highlight: [0, 1], cueStart: 10, cueEnd: 12 }}
                settings={DEFAULT_ANKI_SETTINGS}
                cachedMedia={null}
                onCacheMedia={vi.fn()}
                onHighlightChange={vi.fn()}
                onClose={vi.fn()}
                onSent={onSent}
            />
        );

        await waitFor(() => {
            expect(screen.getByText('ねこ')).toBeTruthy();
        });
        expect(screen.getByText('gato')).toBeTruthy();
        expect(api.extractAudio).toHaveBeenCalledWith({
            episodeId: 7,
            startSeconds: 10,
            endSeconds: 12,
            paddingMs: DEFAULT_ANKI_SETTINGS.audioPaddingMs,
            format: DEFAULT_ANKI_SETTINGS.audioFormat
        });

        fireEvent.click(screen.getByRole('button', { name: 'Offline dictionary' }));
        expect(screen.getByText('gato')).toBeTruthy();

        fireEvent.click(screen.getByRole('button', { name: 'AI (LLM)' }));
        await waitFor(() => {
            expect(api.aiLookup).toHaveBeenCalledTimes(1);
        });
        expect(screen.getByText('comer')).toBeTruthy();
        expect(screen.getByText('passado simples')).toBeTruthy();
        expect(screen.getByText('Eu comi.')).toBeTruthy();

        fireEvent.click(screen.getByRole('button', { name: 'Create Anki card' }));
        await waitFor(() => {
            expect(onSent).toHaveBeenCalledWith('食べる', '猫');
        });
        expect(api.addCard).toHaveBeenCalledWith({
            expression: '食べる',
            reading: 'たべる',
            meanings: ['comer'],
            note: 'passado simples',
            sentence: '猫が好き',
            highlight: [0, 1],
            sentenceTranslation: 'Eu comi.',
            sentenceTranslationHighlight: 'comi',
            frequency: '',
            pitch: '',
            source: 'Frieren - Ep 01 @ 0:10',
            wordAudio: null,
            audio: { filename: 'pullwave-clip.mp3', data: 'QUJD' },
            picture: null
        });
    });

    it('renders AnkiConnect errors inline inside the popup for fullscreen visibility', async () => {
        mockAnkiApi({
            addCard: vi.fn(async () => {
                return { ok: false as const, error: { code: 'duplicate' as const, message: 'duplicate' } };
            })
        });
        const ref = createRef<HTMLVideoElement>();
        ref.current = document.createElement('video');

        const onSent = vi.fn();
        render(
            <AnkiMiningPopup
                video={ref}
                episodeId={1}
                animeTitle="Show"
                episodeNumber="01"
                selection={{ term: '猫', lookupText: '猫', sentence: '猫', highlight: [0, 1], cueStart: 1, cueEnd: 2 }}
                settings={DEFAULT_ANKI_SETTINGS}
                cachedMedia={null}
                onCacheMedia={vi.fn()}
                onHighlightChange={vi.fn()}
                onClose={vi.fn()}
                onSent={onSent}
            />
        );

        await waitFor(() => {
            expect(screen.getByText('ねこ')).toBeTruthy();
        });
        fireEvent.click(screen.getByRole('button', { name: 'Create Anki card' }));
        await waitFor(() => {
            expect(screen.getByRole('alert').textContent).toBe('This note already exists in the selected deck.');
        });
        expect(onSent).not.toHaveBeenCalled();
        expect(screen.getByTestId('anki-mining-popup')).toBeTruthy();
        expect(screen.getByRole('alert').className).toContain('player__anki-send-error');
    });

    it('clears stale lookup fields when switching to a failing mode', async () => {
        mockAnkiApi({
            aiLookup: vi.fn(async () => {
                return { ok: false as const, reason: 'no-token' as const };
            })
        });
        const ref = createRef<HTMLVideoElement>();
        ref.current = document.createElement('video');

        render(
            <AnkiMiningPopup
                video={ref}
                episodeId={1}
                animeTitle="Show"
                episodeNumber="01"
                selection={{ term: '猫', lookupText: '猫', sentence: '猫', highlight: [0, 1], cueStart: 1, cueEnd: 2 }}
                settings={DEFAULT_ANKI_SETTINGS}
                cachedMedia={null}
                onCacheMedia={vi.fn()}
                onHighlightChange={vi.fn()}
                onClose={vi.fn()}
                onSent={vi.fn()}
            />
        );

        await waitFor(() => {
            expect(screen.getByText('gato')).toBeTruthy();
        });
        fireEvent.click(screen.getByRole('button', { name: 'AI (LLM)' }));
        await waitFor(() => {
            expect(screen.getByText('Set an API key in Translation settings to use AI lookup.')).toBeTruthy();
        });
        expect(screen.queryByText('gato')).toBeNull();
    });

    it('debounces word audio synthesis, clears stale audio on expression edit, and blocks submit while loading', async () => {
        vi.useFakeTimers();
        try {
            const api = mockAnkiApi();
            const ref = createRef<HTMLVideoElement>();
            ref.current = document.createElement('video');
            const settings = { ...DEFAULT_ANKI_SETTINGS, wordAudioSource: 'voicevox' as const, voicevoxDir: '/opt/tts' };

            render(
                <AnkiMiningPopup
                    video={ref}
                    episodeId={7}
                    animeTitle="Frieren"
                    episodeNumber="01"
                    selection={{ term: '猫', lookupText: '猫が好き', sentence: '猫が好き', highlight: [0, 1], cueStart: 10, cueEnd: 12 }}
                    settings={settings}
                    cachedMedia={null}
                    onCacheMedia={vi.fn()}
                    onHighlightChange={vi.fn()}
                    onClose={vi.fn()}
                    onSent={vi.fn()}
                />
            );

            await vi.waitFor(() => {
                expect(screen.getByText('ねこ')).toBeTruthy();
            });
            expect(api.synthesizeWordAudio).not.toHaveBeenCalled();

            await act(async () => {
                vi.advanceTimersByTime(500);
                await Promise.resolve();
            });
            await vi.waitFor(() => {
                expect(api.synthesizeWordAudio).toHaveBeenCalledTimes(1);
            });
            expect(api.synthesizeWordAudio).toHaveBeenCalledWith({ text: '猫' });

            const audios = document.querySelectorAll('audio');
            expect(audios.length).toBe(2);
            for (const audioEl of Array.from(audios)) {
                expect(audioEl.getAttribute('controlsList')).toBe('nodownload noplaybackrate');
            }

            fireEvent.click(screen.getByRole('button', { name: 'Edit fields' }));
            const expressionInput = screen.getByDisplayValue('猫');
            fireEvent.change(expressionInput, { target: { value: '犬' } });
            fireEvent.change(expressionInput, { target: { value: '犬たち' } });

            const createButton = screen.getByRole('button', { name: 'Create Anki card' }) as HTMLButtonElement;
            expect(createButton.disabled).toBe(true);
            expect(api.synthesizeWordAudio).toHaveBeenCalledTimes(1);

            await act(async () => {
                vi.advanceTimersByTime(500);
                await Promise.resolve();
            });
            await vi.waitFor(() => {
                expect(api.synthesizeWordAudio).toHaveBeenCalledTimes(2);
            });
            expect(api.synthesizeWordAudio).toHaveBeenLastCalledWith({ text: '犬たち' });
        } finally {
            vi.useRealTimers();
        }
    });

    it('hides read-only sentence translation while editing, clears highlight on edit, and shows offline warning', async () => {
        const api = mockAnkiApi();
        const ref = createRef<HTMLVideoElement>();
        ref.current = document.createElement('video');
        const onSent = vi.fn();

        render(
            <AnkiMiningPopup
                video={ref}
                episodeId={7}
                animeTitle="Frieren"
                episodeNumber="01"
                selection={{ term: '猫', lookupText: '猫が好き', sentence: '猫が好き', highlight: [0, 1], cueStart: 10, cueEnd: 12 }}
                settings={{ ...DEFAULT_ANKI_SETTINGS, lookupMode: 'ai' }}
                ankiOffline={true}
                cachedMedia={null}
                onCacheMedia={vi.fn()}
                onHighlightChange={vi.fn()}
                onClose={vi.fn()}
                onSent={onSent}
            />
        );

        expect(screen.getByText('Anki offline')).toBeTruthy();
        await waitFor(() => {
            expect(screen.getByText('Eu comi.')).toBeTruthy();
        });
        expect(api.synthesizeWordAudio).not.toHaveBeenCalled();

        fireEvent.click(screen.getByRole('button', { name: 'Edit fields' }));
        expect(screen.queryByText('Eu comi.')).toBeNull();
        const translationInput = screen.getByDisplayValue('Eu comi.');
        fireEvent.change(translationInput, { target: { value: 'Eu jantei.' } });

        fireEvent.click(screen.getByRole('button', { name: 'Create Anki card' }));
        await waitFor(() => {
            expect(onSent).toHaveBeenCalledWith('食べる', '猫');
        });
        expect(api.addCard).toHaveBeenCalledWith({
            expression: '食べる',
            reading: 'たべる',
            meanings: ['comer'],
            note: 'passado simples',
            sentence: '猫が好き',
            highlight: [0, 1],
            sentenceTranslation: 'Eu jantei.',
            sentenceTranslationHighlight: '',
            frequency: '',
            pitch: '',
            source: 'Frieren - Ep 01 @ 0:10',
            wordAudio: null,
            audio: { filename: 'pullwave-clip.mp3', data: 'QUJD' },
            picture: null
        });
    });

    it('blocks Escape while sending, handles rejected IPC calls, and avoids zero-length highlights', async () => {
        let resolveAdd: (value: { ok: true; noteId: number }) => void = () => {
            return undefined;
        };
        const api = mockAnkiApi({
            lookupDictionary: vi.fn(async () => {
                return {
                    ok: true as const,
                    hasDictionary: true,
                    entries: [
                        {
                            id: 1,
                            dictionaryName: 'JMdict',
                            expression: '猫',
                            reading: 'ねこ',
                            meanings: ['gato'],
                            partsOfSpeech: ['n'],
                            common: true,
                            frequency: null,
                            pitch: [],
                            reasons: [],
                            matchLength: 0
                        }
                    ]
                };
            }),
            extractAudio: vi.fn(async () => {
                throw new Error('extract boom');
            }),
            addCard: vi.fn(() => {
                return new Promise<{ ok: true; noteId: number }>((resolve) => {
                    resolveAdd = resolve;
                });
            })
        });
        const onClose = vi.fn();
        const onHighlightChange = vi.fn();
        const ref = createRef<HTMLVideoElement>();
        ref.current = document.createElement('video');

        render(
            <AnkiMiningPopup
                video={ref}
                episodeId={7}
                animeTitle="Frieren"
                episodeNumber="01"
                selection={{ term: '猫', lookupText: '猫', sentence: '猫が好き', highlight: [0, 1], cueStart: 10, cueEnd: 12 }}
                settings={DEFAULT_ANKI_SETTINGS}
                cachedMedia={null}
                onCacheMedia={vi.fn()}
                onHighlightChange={onHighlightChange}
                onClose={onClose}
                onSent={vi.fn()}
            />
        );

        await waitFor(() => {
            expect(screen.getByText('ねこ')).toBeTruthy();
        });
        expect(onHighlightChange).toHaveBeenCalledWith([0, 1]);
        expect(screen.getByText('Audio clip unavailable.')).toBeTruthy();

        fireEvent.click(screen.getByRole('button', { name: 'Create Anki card' }));
        fireEvent.keyDown(window, { key: 'Escape' });
        expect(onClose).not.toHaveBeenCalled();

        resolveAdd({ ok: true, noteId: 5 });
        await waitFor(() => {
            expect(api.addCard).toHaveBeenCalledTimes(1);
        });
        fireEvent.keyDown(window, { key: 'Escape' });
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('shows an OpenAI token hint when word audio synthesis returns no-token', async () => {
        vi.useFakeTimers();
        try {
            mockAnkiApi({
                synthesizeWordAudio: vi.fn(async () => {
                    return { ok: false as const, reason: 'no-token' as const };
                })
            });
            const ref = createRef<HTMLVideoElement>();
            ref.current = document.createElement('video');

            render(
                <AnkiMiningPopup
                    video={ref}
                    episodeId={7}
                    animeTitle="Frieren"
                    episodeNumber="01"
                    selection={{ term: '猫', lookupText: '猫', sentence: '猫', highlight: [0, 1], cueStart: 10, cueEnd: 12 }}
                    settings={{ ...DEFAULT_ANKI_SETTINGS, lookupMode: 'manual', wordAudioSource: 'openai-tts' }}
                    cachedMedia={null}
                    onCacheMedia={vi.fn()}
                    onHighlightChange={vi.fn()}
                    onClose={vi.fn()}
                    onSent={vi.fn()}
                />
            );

            await act(async () => {
                vi.advanceTimersByTime(500);
                await Promise.resolve();
            });
            await vi.waitFor(() => {
                expect(screen.getByText('Configure an OpenAI API key in Translation settings to generate word audio.')).toBeTruthy();
            });
        } finally {
            vi.useRealTimers();
        }
    });

    it('expands AI lookup highlight to cover the full conjugated verb span in the Anki card', async () => {
        const api = mockAnkiApi({
            aiLookup: vi.fn(async () => {
                return {
                    ok: true as const,
                    result: {
                        expression: '断る',
                        reading: 'ことわる',
                        meanings: ['to refuse'],
                        note: 'te-form contraction',
                        sentenceTranslation: 'You can turn it down next time.',
                        sentenceTranslationHighlight: 'turn it down'
                    }
                };
            })
        });
        const onHighlightChange = vi.fn();
        const onSent = vi.fn();
        const ref = createRef<HTMLVideoElement>();
        ref.current = document.createElement('video');

        render(
            <AnkiMiningPopup
                video={ref}
                episodeId={1}
                animeTitle="I Have a Crush at Work"
                episodeNumber="1"
                selection={{ term: '断', lookupText: '次は断っちゃっていいわよ。', sentence: '次は断っちゃっていいわよ。', highlight: [2, 3], cueStart: 720.85, cueEnd: 722.6 }}
                settings={{ ...DEFAULT_ANKI_SETTINGS, lookupMode: 'ai' }}
                cachedMedia={null}
                onCacheMedia={vi.fn()}
                onHighlightChange={onHighlightChange}
                onClose={vi.fn()}
                onSent={onSent}
            />
        );

        await waitFor(() => {
            expect(screen.getByText('ことわる')).toBeTruthy();
        });
        expect(onHighlightChange).toHaveBeenCalledWith([2, 8]);

        fireEvent.click(screen.getByRole('button', { name: 'Create Anki card' }));
        await waitFor(() => {
            expect(onSent).toHaveBeenCalledWith('断る', '断');
        });
        expect(api.addCard).toHaveBeenCalledWith({
            expression: '断る',
            reading: 'ことわる',
            meanings: ['to refuse'],
            note: 'te-form contraction',
            sentence: '次は断っちゃっていいわよ。',
            highlight: [2, 8],
            sentenceTranslation: 'You can turn it down next time.',
            sentenceTranslationHighlight: 'turn it down',
            frequency: '',
            pitch: '',
            source: 'I Have a Crush at Work - Ep 1 @ 12:00',
            wordAudio: null,
            audio: { filename: 'pullwave-clip.mp3', data: 'QUJD' },
            picture: null
        });
    });

    it('forwards generated subtitle metadata to AI lookup and shows subtitleWarning without saving it to the card', async () => {
        const ref = createRef<HTMLVideoElement>();
        ref.current = document.createElement('video');
        const onSent = vi.fn();
        const api = mockAnkiApi({
            aiLookup: vi.fn(async () => {
                return {
                    ok: true as const,
                    result: {
                        expression: '白粉',
                        reading: 'おしろい',
                        meanings: ['face powder'],
                        note: 'noun',
                        sentenceTranslation: 'Face powder is poison.',
                        sentenceTranslationHighlight: 'Face powder',
                        subtitleWarning: 'Possible ASR error: "おしろいとく" should be "おしろいは毒".'
                    }
                };
            })
        });

        render(
            <AnkiMiningPopup
                video={ref}
                episodeId={7}
                animeTitle="The Apothecary Diaries"
                episodeNumber="1"
                selection={{ term: 'おしろいとく', lookupText: 'おしろいとく。', sentence: 'おしろいとく。', highlight: [0, 6], cueStart: 10, cueEnd: 12 }}
                generatedSubtitleLabel="Japanese"
                settings={{ ...DEFAULT_ANKI_SETTINGS, lookupMode: 'ai' }}
                cachedMedia={null}
                onCacheMedia={vi.fn()}
                onHighlightChange={vi.fn()}
                onClose={vi.fn()}
                onSent={onSent}
            />
        );

        await waitFor(() => {
            expect(screen.getByTestId('anki-subtitle-warning')).toHaveTextContent(
                'Possible subtitle error: Possible ASR error: "おしろいとく" should be "おしろいは毒".'
            );
        });
        expect(api.aiLookup).toHaveBeenCalledWith({
            term: 'おしろいとく',
            sentence: 'おしろいとく。',
            targetLanguage: 'English',
            episodeId: 7,
            cueStart: 10,
            cueEnd: 12,
            generatedSubtitleLabel: 'Japanese'
        });

        fireEvent.click(screen.getByRole('button', { name: 'Create Anki card' }));
        await waitFor(() => {
            expect(onSent).toHaveBeenCalledWith('白粉', 'おしろいとく');
        });
        expect(api.addCard).toHaveBeenCalledWith({
            expression: '白粉',
            reading: 'おしろい',
            meanings: ['face powder'],
            note: 'noun',
            sentence: 'おしろいとく。',
            highlight: [0, 6],
            sentenceTranslation: 'Face powder is poison.',
            sentenceTranslationHighlight: 'Face powder',
            frequency: '',
            pitch: '',
            source: 'The Apothecary Diaries - Ep 1 @ 0:10',
            wordAudio: null,
            audio: { filename: 'pullwave-clip.mp3', data: 'QUJD' },
            picture: null
        });
    });

    it('clears subtitleWarning when AI re-lookup fails or mode switches and omits metadata without generatedSubtitleLabel', async () => {
        const ref = createRef<HTMLVideoElement>();
        ref.current = document.createElement('video');
        const aiLookup = vi
            .fn()
            .mockResolvedValueOnce({
                ok: true as const,
                result: {
                    expression: '白粉',
                    reading: 'おしろい',
                    meanings: ['face powder'],
                    note: 'noun',
                    sentenceTranslation: 'Face powder.',
                    sentenceTranslationHighlight: 'Face powder',
                    subtitleWarning: 'Likely ASR error.'
                }
            })
            .mockResolvedValueOnce({ ok: false as const, reason: 'failed' as const, code: 'NETWORK' as const });
        mockAnkiApi({ aiLookup });

        const { rerender } = render(
            <AnkiMiningPopup
                video={ref}
                episodeId={7}
                animeTitle="Show"
                episodeNumber="1"
                selection={{ term: '白粉', lookupText: '白粉', sentence: '白粉', highlight: [0, 2], cueStart: 10, cueEnd: 12 }}
                generatedSubtitleLabel="Japanese"
                settings={{ ...DEFAULT_ANKI_SETTINGS, lookupMode: 'ai' }}
                cachedMedia={null}
                onCacheMedia={vi.fn()}
                onHighlightChange={vi.fn()}
                onClose={vi.fn()}
                onSent={vi.fn()}
            />
        );

        await waitFor(() => {
            expect(screen.getByTestId('anki-subtitle-warning')).toHaveTextContent('Possible subtitle error: Likely ASR error.');
        });

        rerender(
            <AnkiMiningPopup
                video={ref}
                episodeId={7}
                animeTitle="Show"
                episodeNumber="1"
                selection={{ term: '白粉', lookupText: '白粉', sentence: '白粉', highlight: [0, 2], cueStart: 10, cueEnd: 12 }}
                generatedSubtitleLabel={null}
                settings={{ ...DEFAULT_ANKI_SETTINGS, lookupMode: 'ai' }}
                cachedMedia={null}
                onCacheMedia={vi.fn()}
                onHighlightChange={vi.fn()}
                onClose={vi.fn()}
                onSent={vi.fn()}
            />
        );

        await waitFor(() => {
            expect(aiLookup).toHaveBeenCalledTimes(2);
            expect(screen.queryByTestId('anki-subtitle-warning')).toBeNull();
        });
        expect(aiLookup.mock.calls[1]?.[0]).toEqual({
            term: '白粉',
            sentence: '白粉',
            targetLanguage: 'English'
        });
    });
});
