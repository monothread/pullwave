// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '@shared/constants';
import type { AnkiApi } from '@shared/anki';
import { INITIAL_LLM_STATUS, useAppStore } from '@renderer/store/appStore';
import { AnkiSettingsSection } from '@renderer/components/AnkiSettings';

function mockAnkiApi(overrides: Partial<AnkiApi> = {}) {
    const api: AnkiApi = {
        status: vi.fn(async () => {
            return { ok: true as const, version: 6, decks: ['Default', 'Anime'], models: ['AnkiMining'], hasDefaultModel: true };
        }),
        modelFields: vi.fn(async () => {
            return { ok: true as const, fields: [] };
        }),
        ensureModel: vi.fn(async () => {
            return { ok: true as const, created: true };
        }),
        extractAudio: vi.fn(async () => {
            return { ok: false as const, reason: 'missing' as const };
        }),
        synthesizeWordAudio: vi.fn(async () => {
            return { ok: false as const, reason: 'disabled' as const };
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
            return { ok: true as const, noteId: 1 };
        }),
        knownWords: vi.fn(async () => {
            return { ok: true as const, deckName: 'Default', fieldName: 'Expression', words: [] };
        }),
        minedNotes: vi.fn(async () => {
            return { ok: true as const, notes: [] };
        }),
        mediaFile: vi.fn(async () => {
            return { ok: false as const, error: { code: 'api' as const, message: 'Not found' } };
        }),
        aiLookup: vi.fn(async () => {
            return { ok: false as const, reason: 'no-token' as const };
        }),
        listDictionaries: vi.fn(async () => {
            return [{ id: 1, name: 'JMdict-PT', format: 'jmdict-simplified' as const, entries: 1500, importedAt: 100 }];
        }),
        importDictionary: vi.fn(async () => {
            return {
                ok: true as const,
                dictionary: { id: 2, name: 'Jitendex', format: 'yomitan' as const, entries: 2000, importedAt: 200 },
                skipped: 0
            };
        }),
        removeDictionary: vi.fn(async () => {
            return [];
        }),
        lookupDictionary: vi.fn(async () => {
            return { ok: true as const, entries: [], hasDictionary: true };
        }),
        ...overrides
    };
    const getLlmStatus = vi.fn(async () => {
        return { canStore: true, providers: [] };
    });
    Object.defineProperty(window, 'api', {
        configurable: true,
        value: { anki: api, getLlmStatus }
    });
    return { api, getLlmStatus };
}

describe('AnkiSettingsSection', () => {
    beforeEach(() => {
        useAppStore.setState({ llmStatus: INITIAL_LLM_STATUS });
    });

    afterEach(() => {
        vi.useRealTimers();
        useAppStore.setState({ llmStatus: INITIAL_LLM_STATUS });
    });

    it('hides Test connection, shows Create model only when missing, imports, and removes dictionary with confirmation', async () => {
        const { api } = mockAnkiApi({
            status: vi.fn(async () => {
                return { ok: true as const, version: 6, decks: ['Default', 'Anime'], models: ['Basic'], hasDefaultModel: false };
            })
        });

        render(
            <AnkiSettingsSection
                draft={{ ...DEFAULT_SETTINGS, anki: { ...DEFAULT_SETTINGS.anki, enabled: true } }}
                change={vi.fn()}
                edit={vi.fn()}
            />
        );

        await waitFor(() => {
            expect(screen.getByText('JMdict-PT (jmdict-simplified, 1500)')).toBeTruthy();
        });
        expect(api.listDictionaries).toHaveBeenCalledTimes(1);
        expect(screen.queryByRole('button', { name: 'Test connection' })).toBeNull();

        await waitFor(() => {
            expect(screen.getByTestId('anki-settings-status').textContent).toBe('Anki online');
        });
        expect(api.status).toHaveBeenCalledWith('http://127.0.0.1:8765', 'AnkiMining');

        const createButton = screen.getByRole('button', { name: 'Create "AnkiMining" model' });
        fireEvent.click(createButton);
        await waitFor(() => {
            expect(screen.getByText('Created note type "AnkiMining".')).toBeTruthy();
        });
        expect(api.ensureModel).toHaveBeenCalledWith('AnkiMining', 'http://127.0.0.1:8765', DEFAULT_SETTINGS.anki.fieldMap);
        expect(screen.queryByRole('button', { name: 'Create "AnkiMining" model' })).toBeNull();

        fireEvent.click(screen.getByRole('button', { name: 'Import dictionary (.zip / .json)' }));
        await waitFor(() => {
            expect(api.importDictionary).toHaveBeenCalledTimes(1);
        });
        expect(screen.getByText('Jitendex (yomitan, 2000)')).toBeTruthy();

        const removeButton = screen.getByRole('button', { name: 'Remove: JMdict-PT' });
        fireEvent.click(removeButton);
        await waitFor(() => {
            expect(screen.getByRole('dialog')).toBeTruthy();
        });
        const dialogButtons = screen.getAllByRole('button', { name: 'Remove' });
        fireEvent.click(dialogButtons[dialogButtons.length - 1] as HTMLElement);
        await waitFor(() => {
            expect(api.removeDictionary).toHaveBeenCalledWith(1);
        });
    });

    it('hides Create model when model already exists, hides advanced defaults, and warns when VOICEVOX or OpenAI token is missing', async () => {
        const firstMock = mockAnkiApi();

        const { rerender } = render(
            <AnkiSettingsSection
                draft={{
                    ...DEFAULT_SETTINGS,
                    anki: { ...DEFAULT_SETTINGS.anki, enabled: true, wordAudioSource: 'voicevox', voicevoxDir: '' }
                }}
                change={vi.fn()}
                edit={vi.fn()}
            />
        );

        expect(screen.getByTestId('anki-settings-status').textContent).toBe('Checking Anki…');
        await waitFor(() => {
            expect(screen.getByTestId('anki-settings-status').textContent).toBe('Anki online');
        });
        expect(firstMock.api.status).toHaveBeenCalledWith('http://127.0.0.1:8765', 'AnkiMining');
        expect(screen.queryByRole('button', { name: 'Create "AnkiMining" model' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Test connection' })).toBeNull();
        await waitFor(() => {
            expect(screen.getByTestId('anki-voicevox-missing-warning').textContent).toBe('VOICEVOX is not installed or configured yet.');
        });
        expect(screen.getByTestId('anki-voicevox-missing-warning').getAttribute('role')).toBe('alert');
        expect(screen.getByLabelText('Deck').tagName).toBe('SELECT');
        const noteTypeInput = screen.getByLabelText('Note type');
        expect(noteTypeInput.tagName).toBe('INPUT');
        expect(noteTypeInput.getAttribute('list')).toBeTruthy();
        expect(screen.getByLabelText('AnkiConnect URL')).toBeTruthy();
        expect(screen.getByLabelText('Lookup source')).toBeTruthy();
        expect(screen.getByLabelText('Translation language')).toBeTruthy();
        expect(screen.getByLabelText('Word audio source')).toBeTruthy();
        expect(screen.queryByRole('button', { name: 'Browse' })).toBeNull();
        expect(screen.queryByText('Field mapping')).toBeNull();
        expect(screen.queryByLabelText('VOICEVOX style ID')).toBeNull();
        expect(screen.queryByLabelText('Audio padding (ms)')).toBeNull();
        expect(screen.queryByLabelText('Audio format')).toBeNull();
        expect(screen.queryByLabelText('Screenshot format')).toBeNull();
        expect(screen.queryByLabelText('Allow duplicate notes')).toBeNull();

        const offlineMock = mockAnkiApi({
            status: vi.fn(async () => {
                return { ok: false as const, error: { code: 'connection' as const, message: 'offline' } };
            })
        });
        rerender(
            <AnkiSettingsSection
                draft={{
                    ...DEFAULT_SETTINGS,
                    anki: { ...DEFAULT_SETTINGS.anki, enabled: true, url: 'http://127.0.0.1:8766', wordAudioSource: 'openai-tts' }
                }}
                change={vi.fn()}
                edit={vi.fn()}
            />
        );

        await waitFor(() => {
            expect(screen.getByTestId('anki-settings-status').textContent).toBe('Anki offline');
        });
        expect(offlineMock.api.status).toHaveBeenCalledWith('http://127.0.0.1:8766', 'AnkiMining');
        expect(offlineMock.getLlmStatus).toHaveBeenCalledTimes(1);
        await waitFor(() => {
            expect(screen.getByTestId('anki-openai-token-warning').textContent).toBe(
                'Configure an OpenAI API key in Translation settings to generate word audio.'
            );
        });
        expect(screen.getByTestId('anki-openai-token-warning').getAttribute('role')).toBe('alert');

        act(() => {
            useAppStore.setState({ llmStatus: { canStore: true, providers: ['openai'] } });
        });
        await waitFor(() => {
            expect(screen.queryByTestId('anki-openai-token-warning')).toBeNull();
        });
    });

    it('debounces live status polling when editing the URL and clears OpenAI warning for speech-openai', async () => {
        vi.useFakeTimers();
        const { api } = mockAnkiApi();
        useAppStore.setState({ llmStatus: { canStore: true, providers: ['speech-openai'] } });

        const { rerender } = render(
            <AnkiSettingsSection
                draft={{
                    ...DEFAULT_SETTINGS,
                    anki: { ...DEFAULT_SETTINGS.anki, enabled: true, url: 'http://127.0.0.1:876', wordAudioSource: 'openai-tts' }
                }}
                change={vi.fn()}
                edit={vi.fn()}
            />
        );

        expect(screen.queryByTestId('anki-openai-token-warning')).toBeNull();
        expect(api.status).not.toHaveBeenCalled();

        rerender(
            <AnkiSettingsSection
                draft={{
                    ...DEFAULT_SETTINGS,
                    anki: { ...DEFAULT_SETTINGS.anki, enabled: true, url: 'http://127.0.0.1:8765', wordAudioSource: 'openai-tts' }
                }}
                change={vi.fn()}
                edit={vi.fn()}
            />
        );

        await act(async () => {
            vi.advanceTimersByTime(400);
            await Promise.resolve();
        });
        expect(api.status).toHaveBeenCalledTimes(1);
        expect(api.status).toHaveBeenCalledWith('http://127.0.0.1:8765', 'AnkiMining');
    });

    it('shows an error alert when Create model fails', async () => {
        mockAnkiApi({
            status: vi.fn(async () => {
                return { ok: true as const, version: 6, decks: ['Default'], models: ['Basic'], hasDefaultModel: false };
            }),
            ensureModel: vi.fn(async () => {
                throw new Error('boom');
            })
        });
        render(
            <AnkiSettingsSection
                draft={{ ...DEFAULT_SETTINGS, anki: { ...DEFAULT_SETTINGS.anki, enabled: true } }}
                change={vi.fn()}
                edit={vi.fn()}
            />
        );

        await waitFor(() => {
            expect(screen.getByRole('button', { name: 'Create "AnkiMining" model' })).toBeTruthy();
        });
        fireEvent.click(screen.getByRole('button', { name: 'Create "AnkiMining" model' }));
        await waitFor(() => {
            expect(screen.getByRole('alert').textContent).toBe(
                'Could not reach AnkiConnect. Make sure Anki is open with AnkiConnect installed.'
            );
        });
    });

    it('shows Download VOICEVOX when configured and missing, reports progress, and switches to ready', async () => {
        let listener: ((state: {
            id: 'voicevox';
            status: 'missing' | 'downloading' | 'ready';
            version: string | null;
            bytesDone: number;
            bytesTotal: number;
            percent: number;
            error: null;
        }) => void) | null = null;
        const { api } = mockAnkiApi({
            voicevoxStatus: vi.fn(async () => {
                return {
                    configured: true,
                    supported: true,
                    state: { id: 'voicevox' as const, status: 'missing' as const, version: 'voicevox-tts-v1', bytesDone: 0, bytesTotal: 0, percent: 0, error: null }
                };
            }),
            installVoicevox: vi.fn(async () => {
                return {
                    configured: true,
                    supported: true,
                    state: { id: 'voicevox' as const, status: 'ready' as const, version: 'voicevox-tts-v1', bytesDone: 100, bytesTotal: 100, percent: 100, error: null }
                };
            }),
            onVoicevoxState: vi.fn((cb) => {
                listener = cb as typeof listener;
                return () => {
                    listener = null;
                };
            })
        });

        render(
            <AnkiSettingsSection
                draft={{ ...DEFAULT_SETTINGS, anki: { ...DEFAULT_SETTINGS.anki, enabled: true, wordAudioSource: 'voicevox' } }}
                change={vi.fn()}
                edit={vi.fn()}
            />
        );

        await screen.findByRole('button', { name: 'Download VOICEVOX' });
        act(() => {
            listener?.({
                id: 'voicevox',
                status: 'downloading',
                version: 'voicevox-tts-v1',
                bytesDone: 50,
                bytesTotal: 100,
                percent: 50,
                error: null
            });
        });
        expect(screen.getByTestId('anki-voicevox-progress').textContent).toBe('Downloading VOICEVOX… 50%');

        act(() => {
            listener?.({
                id: 'voicevox',
                status: 'missing',
                version: 'voicevox-tts-v1',
                bytesDone: 0,
                bytesTotal: 0,
                percent: 0,
                error: null
            });
        });
        fireEvent.click(screen.getByRole('button', { name: 'Download VOICEVOX' }));
        const dialog = await screen.findByRole('dialog');
        expect(dialog.textContent).toContain('github.com/VOICEVOX/voicevox_vvm');
        expect(dialog.textContent).toContain('github.com/VOICEVOX/voicevox_core');
        expect(dialog.getAttribute('aria-describedby')).toBeTruthy();
        expect(screen.getByRole('button', { name: 'BACK' })).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Accept and download' }).className).toBe('btn btn--small');
        fireEvent.click(screen.getByRole('button', { name: 'Accept and download' }));
        await waitFor(() => {
            expect(screen.getByTestId('anki-voicevox-ready').textContent).toBe('VOICEVOX ready');
        });
        expect(api.installVoicevox).toHaveBeenCalledTimes(1);
    });

    it('allows custom modelName while online, falls back empty deckName to Default, and guards VOICEVOX races and failures', async () => {
        const edit = vi.fn();
        let resolveInitialStatus: ((value: {
            configured: boolean;
            supported: boolean;
            customReady: boolean;
            state: { id: 'voicevox'; status: 'missing'; version: string; bytesDone: number; bytesTotal: number; percent: number; error: null };
        }) => void) | null = null;
        let listener: ((state: {
            id: 'voicevox';
            status: 'missing' | 'downloading' | 'verifying' | 'extracting' | 'error' | 'ready';
            version: string | null;
            bytesDone: number;
            bytesTotal: number;
            percent: number;
            error: { code: string; message: string } | null;
        }) => void) | null = null;

        mockAnkiApi({
            status: vi.fn(async () => {
                return { ok: true as const, version: 6, decks: ['Default', 'Anime'], models: ['AnkiMining'], hasDefaultModel: true };
            }),
            voicevoxStatus: vi.fn((): Promise<{
                configured: boolean;
                supported: boolean;
                customReady: boolean;
                state: { id: 'voicevox'; status: 'missing'; version: string; bytesDone: number; bytesTotal: number; percent: number; error: null };
            }> => {
                return new Promise((resolve) => {
                    resolveInitialStatus = resolve;
                });
            }),
            installVoicevox: vi.fn(async () => {
                throw new Error('network down');
            }),
            onVoicevoxState: vi.fn((cb) => {
                listener = cb as typeof listener;
                return () => {
                    listener = null;
                };
            })
        });

        const { unmount } = render(
            <AnkiSettingsSection
                draft={{
                    ...DEFAULT_SETTINGS,
                    anki: { ...DEFAULT_SETTINGS.anki, enabled: true, deckName: '', modelName: 'AnkiMiningV2', wordAudioSource: 'voicevox' }
                }}
                change={vi.fn()}
                edit={edit}
            />
        );

        expect(screen.queryByTestId('anki-voicevox-missing-warning')).toBeNull();

        await waitFor(() => {
            expect(screen.getByTestId('anki-settings-status').textContent).toBe('Anki online');
        });
        expect((screen.getByLabelText('Deck') as HTMLSelectElement).value).toBe('Default');
        expect(screen.getByRole('button', { name: 'Create "AnkiMiningV2" model' })).toBeTruthy();

        fireEvent.change(screen.getByLabelText('Note type'), { target: { value: 'CustomModel' } });
        expect(edit).toHaveBeenCalledWith('anki', {
            ...DEFAULT_SETTINGS.anki,
            enabled: true,
            deckName: '',
            modelName: 'CustomModel',
            wordAudioSource: 'voicevox'
        });

        act(() => {
            listener?.({
                id: 'voicevox',
                status: 'verifying',
                version: 'voicevox-tts-v1',
                bytesDone: 100,
                bytesTotal: 100,
                percent: 100,
                error: null
            });
        });

        act(() => {
            resolveInitialStatus?.({
                configured: true,
                supported: true,
                customReady: false,
                state: { id: 'voicevox', status: 'missing', version: 'voicevox-tts-v1', bytesDone: 0, bytesTotal: 0, percent: 0, error: null }
            });
        });

        await waitFor(() => {
            expect(screen.getByTestId('anki-voicevox-progress').textContent).toBe('Verifying VOICEVOX installer…');
        });

        act(() => {
            listener?.({
                id: 'voicevox',
                status: 'extracting',
                version: 'voicevox-tts-v1',
                bytesDone: 100,
                bytesTotal: 100,
                percent: 100,
                error: null
            });
        });
        expect(screen.getByTestId('anki-voicevox-progress').textContent).toBe('Downloading VOICEVOX core and voice model (~180 MB)…');

        act(() => {
            listener?.({
                id: 'voicevox',
                status: 'missing',
                version: 'voicevox-tts-v1',
                bytesDone: 0,
                bytesTotal: 0,
                percent: 0,
                error: null
            });
        });
        fireEvent.click(screen.getByRole('button', { name: 'Download VOICEVOX' }));
        await screen.findByRole('dialog');
        fireEvent.click(screen.getByRole('button', { name: 'Accept and download' }));
        await waitFor(() => {
            expect(screen.getByTestId('anki-voicevox-error').textContent).toBe('Failed to download VOICEVOX.');
        });
        unmount();
    });

    it('shows unsupported platform warning when VOICEVOX is not supported', async () => {
        mockAnkiApi({
            voicevoxStatus: vi.fn(async () => {
                return {
                    configured: false,
                    supported: false,
                    customReady: false,
                    state: { id: 'voicevox' as const, status: 'missing' as const, version: '0.17.0', bytesDone: 0, bytesTotal: 0, percent: 0, error: null }
                };
            })
        });
        render(
            <AnkiSettingsSection
                draft={{ ...DEFAULT_SETTINGS, anki: { ...DEFAULT_SETTINGS.anki, enabled: true, wordAudioSource: 'voicevox' } }}
                change={vi.fn()}
                edit={vi.fn()}
            />
        );
        await waitFor(() => {
            expect(screen.getByTestId('anki-voicevox-unsupported-warning').textContent).toBe('VOICEVOX is only supported on Linux and Windows x64.');
        });
    });
});
