import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
    ANKI_DEFAULT_DECK_NAME,
    ANKI_DEFAULT_MODEL_NAME,
    ANKI_LOOKUP_MODES,
    ANKI_TARGET_LANGUAGES,
    ANKI_WORD_AUDIO_SOURCES,
    type AnkiDictionaryInfo,
    type AnkiSettings
} from '@shared/anki';
import type { ToolState } from '@shared/tools';
import type { Settings } from '@shared/types';
import { useTranslator } from '../i18n/useTranslator';
import { useAnkiStatus } from '../hooks/useAnkiStatus';
import { useAppStore } from '../store/appStore';
import { ConfirmButton } from './ConfirmButton';
import { FieldShell, SelectField, TextField, ToggleField } from './fields';

interface AnkiSettingsProps {
    draft: Settings;
    change: <K extends keyof Settings>(key: K, value: Settings[K]) => void;
    edit: <K extends keyof Settings>(key: K, value: Settings[K]) => void;
}

interface VoicevoxInfo {
    configured: boolean;
    supported: boolean;
    customReady: boolean;
}

interface VoicevoxStatusNoticeProps {
    info: VoicevoxInfo | null;
    toolState: ToolState | null;
    installing: boolean;
    onInstall: () => void;
}

function truncateMessage(raw: string, maxLength: number = 300): string {
    return raw.length > maxLength ? `${raw.slice(0, maxLength)}…` : raw;
}

function VoicevoxStatusNotice({ info, toolState, installing, onInstall }: VoicevoxStatusNoticeProps) {
    const t = useTranslator();
    if (info === null) {
        return null;
    }
    const status = toolState?.status;
    if (status === 'downloading' || status === 'verifying' || status === 'extracting') {
        const percent = toolState?.percent ?? 0;
        const label =
            status === 'verifying'
                ? t('anki.wordAudio.voicevoxVerifying')
                : status === 'extracting'
                  ? t('anki.wordAudio.voicevoxExtracting')
                  : t('anki.wordAudio.voicevoxInstalling', { percent });
        return (
            <p
                className="field__hint"
                role="progressbar"
                aria-label={label}
                aria-valuetext={label}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percent}
                data-testid="anki-voicevox-progress"
            >
                {label}
            </p>
        );
    }
    if (status === 'ready' || (status !== 'error' && info.customReady)) {
        return (
            <div className="settings__actions-row">
                <span className="player__anki-status-badge player__anki-status-badge--online" role="status" data-testid="anki-voicevox-ready">
                    {t('anki.wordAudio.voicevoxReady')}
                </span>
            </div>
        );
    }
    if (!info.supported) {
        return (
            <p className="field__warning" role="alert" data-testid="anki-voicevox-unsupported-warning">
                {t('anki.wordAudio.voicevoxUnsupported')}
            </p>
        );
    }
    if (info.configured) {
        return (
            <>
                <div className="settings__actions-row">
                    <ConfirmButton
                        className="btn btn--small"
                        disabled={installing}
                        dialog={{
                            title: t('anki.wordAudio.voicevoxConfirmTitle'),
                            message: t('anki.wordAudio.voicevoxConfirmMessage'),
                            confirmLabel: t('anki.wordAudio.voicevoxConfirmAccept'),
                            cancelLabel: t('confirm.back'),
                            destructive: false
                        }}
                        onConfirm={onInstall}
                    >
                        {t('anki.wordAudio.voicevoxDownload')}
                    </ConfirmButton>
                </div>
                {status === 'error' && (
                    <p className="field__warning" role="alert" data-testid="anki-voicevox-error">
                        {truncateMessage(toolState?.error?.message ?? t('anki.wordAudio.voicevoxInstallFailed'))}
                    </p>
                )}
            </>
        );
    }
    if (status === 'error') {
        return (
            <p className="field__warning" role="alert" data-testid="anki-voicevox-error">
                {truncateMessage(toolState?.error?.message ?? t('anki.wordAudio.voicevoxMissing'))}
            </p>
        );
    }
    return (
        <p className="field__warning" role="alert" data-testid="anki-voicevox-missing-warning">
            {t('anki.wordAudio.voicevoxMissing')}
        </p>
    );
}

function OpenAiTokenWarning() {
    const t = useTranslator();
    const llmStatus = useAppStore((state) => {
        return state.llmStatus;
    });
    const refreshLlmStatus = useAppStore((state) => {
        return state.refreshLlmStatus;
    });
    const [checked, setChecked] = useState(false);

    useEffect(() => {
        let active = true;
        void refreshLlmStatus()
            .catch(() => {
                return undefined;
            })
            .finally(() => {
                if (active) {
                    setChecked(true);
                }
            });
        return () => {
            active = false;
        };
    }, [refreshLlmStatus]);

    const hasOpenAiToken = llmStatus.providers.includes('openai') || llmStatus.providers.includes('speech-openai');
    if (!checked || hasOpenAiToken) {
        return null;
    }
    return (
        <p className="field__warning" role="alert" data-testid="anki-openai-token-warning">
            {t('anki.wordAudio.noOpenAiToken')}
        </p>
    );
}

function VoicevoxSection() {
    const t = useTranslator();
    const mountedRef = useRef(true);
    const eventSeqRef = useRef(0);
    const actionSeqRef = useRef(0);
    const [info, setInfo] = useState<VoicevoxInfo | null>(null);
    const [toolState, setToolState] = useState<ToolState | null>(null);
    const [installing, setInstalling] = useState(false);

    useEffect(() => {
        mountedRef.current = true;
        const seqAtStart = eventSeqRef.current;
        const actionSeqAtStart = actionSeqRef.current;
        void window.api.anki
            .voicevoxStatus()
            .then((next) => {
                if (!mountedRef.current) {
                    return;
                }
                if (actionSeqRef.current === actionSeqAtStart) {
                    setInfo({
                        configured: next.configured,
                        supported: next.supported,
                        customReady: next.customReady === true
                    });
                }
                if (eventSeqRef.current === seqAtStart) {
                    setToolState(next.state);
                }
            })
            .catch(() => {
                if (!mountedRef.current || actionSeqRef.current !== actionSeqAtStart) {
                    return;
                }
                setInfo({ configured: false, supported: true, customReady: false });
            });
        const stop = window.api.anki.onVoicevoxState((state) => {
            if (!mountedRef.current) {
                return;
            }
            eventSeqRef.current += 1;
            setToolState(state);
        });
        return () => {
            mountedRef.current = false;
            stop();
        };
    }, []);

    async function installVoicevox(): Promise<void> {
        const seq = actionSeqRef.current + 1;
        actionSeqRef.current = seq;
        setInstalling(true);
        const isCurrent = (): boolean => {
            return mountedRef.current && actionSeqRef.current === seq;
        };
        try {
            const next = await window.api.anki.installVoicevox();
            if (!isCurrent()) {
                return;
            }
            eventSeqRef.current += 1;
            setInfo({
                configured: next.configured,
                supported: next.supported,
                customReady: next.customReady === true
            });
            setToolState(next.state);
        } catch {
            if (!isCurrent()) {
                return;
            }
            eventSeqRef.current += 1;
            setToolState({
                id: 'voicevox',
                status: 'error',
                version: null,
                bytesDone: 0,
                bytesTotal: 0,
                percent: 0,
                error: { code: 'DOWNLOAD_FAILED', message: t('anki.wordAudio.voicevoxInstallFailed') }
            });
        } finally {
            if (isCurrent()) {
                setInstalling(false);
            }
        }
    }

    return (
        <VoicevoxStatusNotice
            info={info}
            toolState={toolState}
            installing={installing}
            onInstall={() => {
                void installVoicevox();
            }}
        />
    );
}

function mergeOption(options: readonly string[], current: string): string[] {
    const trimmed = current.trim();
    if (trimmed.length === 0 || options.includes(trimmed)) {
        return [...options];
    }
    return [trimmed, ...options];
}

export function AnkiSettingsSection({ draft, change, edit }: AnkiSettingsProps) {
    const t = useTranslator();
    const modelListId = useId();
    const anki = draft.anki;
    const mountedRef = useRef(true);
    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);
    const latestAnkiRef = useRef(anki);
    useEffect(() => {
        latestAnkiRef.current = anki;
    }, [anki]);

    const connectionSeqRef = useRef(0);
    const [statusMessage, setStatusMessage] = useState<string | null>(null);
    const [statusKind, setStatusKind] = useState<'info' | 'error'>('info');
    const [creatingModel, setCreatingModel] = useState(false);
    const [createdModels, setCreatedModels] = useState<string[]>([]);
    const [dictionaries, setDictionaries] = useState<AnkiDictionaryInfo[]>([]);
    const [importing, setImporting] = useState(false);
    const [removingId, setRemovingId] = useState<number | null>(null);
    const [dictMessage, setDictMessage] = useState<string | null>(null);
    const [dictKind, setDictKind] = useState<'info' | 'error'>('info');

    useEffect(() => {
        let active = true;
        void window.api.anki
            .listDictionaries()
            .then((list) => {
                if (active) {
                    setDictionaries(list);
                }
            })
            .catch(() => {
                if (active) {
                    setDictionaries([]);
                }
            });
        return () => {
            active = false;
        };
    }, []);

    function updateAnki<K extends keyof AnkiSettings>(key: K, value: AnkiSettings[K], immediate: boolean): void {
        const next: AnkiSettings = { ...latestAnkiRef.current, [key]: value };
        latestAnkiRef.current = next;
        if (immediate) {
            change('anki', next);
        } else {
            edit('anki', next);
        }
    }

    function updateEnabled(value: boolean): void {
        if (!value) {
            setStatusMessage(null);
        }
        updateAnki('enabled', value, true);
    }

    function updateUrl(value: string): void {
        connectionSeqRef.current += 1;
        setCreatedModels([]);
        setStatusMessage(null);
        updateAnki('url', value, false);
    }

    function updateModel(value: string): void {
        connectionSeqRef.current += 1;
        setStatusMessage(null);
        updateAnki('modelName', value, false);
    }

    const effectiveDeckName = anki.deckName.trim() || ANKI_DEFAULT_DECK_NAME;
    const effectiveModelName = anki.modelName.trim() || ANKI_DEFAULT_MODEL_NAME;
    const liveStatus = useAnkiStatus(anki.enabled, anki.url, effectiveModelName, 400);

    const knownModels = useMemo(() => {
        if (createdModels.length === 0) {
            return liveStatus.models;
        }
        return [...new Set([...liveStatus.models, ...createdModels])];
    }, [liveStatus.models, createdModels]);

    const modelAlreadyExists = liveStatus.state === 'online' && knownModels.includes(effectiveModelName);
    const canCreateModel = anki.enabled && liveStatus.state === 'online' && !modelAlreadyExists;

    async function ensureModel(): Promise<void> {
        const seq = connectionSeqRef.current + 1;
        connectionSeqRef.current = seq;
        setCreatingModel(true);
        const isCurrent = (): boolean => {
            return mountedRef.current && connectionSeqRef.current === seq;
        };
        try {
            const response = await window.api.anki.ensureModel(effectiveModelName, anki.url, anki.fieldMap);
            if (!isCurrent()) {
                return;
            }
            if (!response.ok) {
                setStatusKind('error');
                setStatusMessage(response.error.code === 'connection' ? t('anki.error.connection') : response.error.message);
                return;
            }
            setCreatedModels((current) => {
                return current.includes(effectiveModelName) ? current : [...current, effectiveModelName];
            });
            setStatusKind('info');
            setStatusMessage(
                response.created
                    ? t('anki.settings.modelCreated', { model: effectiveModelName })
                    : t('anki.settings.modelExists', { model: effectiveModelName })
            );
        } catch {
            if (isCurrent()) {
                setStatusKind('error');
                setStatusMessage(t('anki.error.connection'));
            }
        } finally {
            if (isCurrent()) {
                setCreatingModel(false);
            }
        }
    }

    async function importDictionary(): Promise<void> {
        setImporting(true);
        setDictMessage(null);
        try {
            const response = await window.api.anki.importDictionary();
            if (!mountedRef.current) {
                return;
            }
            if (!response.ok) {
                if (response.reason !== 'cancelled') {
                    setDictKind('error');
                    setDictMessage(t(`anki.dict.error.${response.reason}`));
                }
                return;
            }
            setDictionaries((current) => {
                return [...current, response.dictionary];
            });
            setDictKind('info');
            setDictMessage(t('anki.dict.imported', { name: response.dictionary.name, count: response.dictionary.entries }));
        } catch {
            if (mountedRef.current) {
                setDictKind('error');
                setDictMessage(t('anki.dict.error.invalid'));
            }
        } finally {
            if (mountedRef.current) {
                setImporting(false);
            }
        }
    }

    async function removeDictionary(id: number): Promise<void> {
        setRemovingId(id);
        setDictMessage(null);
        try {
            const list = await window.api.anki.removeDictionary(id);
            if (mountedRef.current) {
                setDictionaries(list);
            }
        } catch {
            if (mountedRef.current) {
                setDictKind('error');
                setDictMessage(t('anki.dict.error.unreadable'));
            }
        } finally {
            if (mountedRef.current) {
                setRemovingId(null);
            }
        }
    }

    const deckOptions = useMemo(() => {
        return mergeOption(liveStatus.decks, effectiveDeckName);
    }, [liveStatus.decks, effectiveDeckName]);

    const modelOptions = useMemo(() => {
        return mergeOption(knownModels, effectiveModelName);
    }, [knownModels, effectiveModelName]);

    return (
        <fieldset className="panel">
            <legend>{t('anki.settings.title')}</legend>
            <div className="settings__anki-status-row">
                <ToggleField
                    label={t('anki.settings.enabled')}
                    checked={anki.enabled}
                    onChange={updateEnabled}
                />
                {anki.enabled && liveStatus.state !== 'disabled' && (
                    <span
                        className={`player__anki-status-badge${
                            liveStatus.state === 'online'
                                ? ' player__anki-status-badge--online'
                                : liveStatus.state === 'offline'
                                  ? ' player__anki-status-badge--offline'
                                  : ''
                        }`}
                        role="status"
                        data-testid="anki-settings-status"
                    >
                        {t(`anki.status.${liveStatus.state}`)}
                    </span>
                )}
            </div>
            <div className="settings__grid">
                <TextField
                    label={t('anki.settings.url')}
                    value={anki.url}
                    placeholder="http://127.0.0.1:8765"
                    onChange={updateUrl}
                />
                {liveStatus.decks.length > 0 ? (
                    <SelectField
                        label={t('anki.settings.deck')}
                        value={effectiveDeckName}
                        options={deckOptions}
                        onChange={(value) => {
                            updateAnki('deckName', value, true);
                        }}
                    />
                ) : (
                    <TextField
                        label={t('anki.settings.deck')}
                        value={anki.deckName}
                        placeholder={ANKI_DEFAULT_DECK_NAME}
                        onChange={(value) => {
                            updateAnki('deckName', value, false);
                        }}
                    />
                )}
                {knownModels.length > 0 ? (
                    <FieldShell label={t('anki.settings.model')}>
                        <input
                            className="input"
                            type="text"
                            aria-label={t('anki.settings.model')}
                            list={modelListId}
                            value={anki.modelName}
                            placeholder={ANKI_DEFAULT_MODEL_NAME}
                            onChange={(event) => {
                                updateModel(event.target.value);
                            }}
                        />
                        <datalist id={modelListId}>
                            {modelOptions.map((option) => {
                                return <option key={option} value={option} />;
                            })}
                        </datalist>
                    </FieldShell>
                ) : (
                    <TextField
                        label={t('anki.settings.model')}
                        value={anki.modelName}
                        placeholder={ANKI_DEFAULT_MODEL_NAME}
                        onChange={updateModel}
                    />
                )}
                <SelectField
                    label={t('anki.settings.lookupMode')}
                    value={anki.lookupMode}
                    options={ANKI_LOOKUP_MODES}
                    formatOption={(value) => {
                        return t(`anki.lookupMode.${value}`);
                    }}
                    onChange={(value) => {
                        updateAnki('lookupMode', value, true);
                    }}
                />
                <SelectField
                    label={t('anki.settings.targetLanguage')}
                    value={anki.targetLanguage}
                    options={ANKI_TARGET_LANGUAGES}
                    onChange={(value) => {
                        updateAnki('targetLanguage', value, true);
                    }}
                />
                <SelectField
                    label={t('anki.settings.wordAudioSource')}
                    value={anki.wordAudioSource}
                    options={ANKI_WORD_AUDIO_SOURCES}
                    formatOption={(value) => {
                        return t(`anki.wordAudioSource.${value}`);
                    }}
                    onChange={(value) => {
                        updateAnki('wordAudioSource', value, true);
                    }}
                />
            </div>

            {anki.wordAudioSource === 'openai-tts' && <OpenAiTokenWarning />}
            {anki.wordAudioSource === 'voicevox' && <VoicevoxSection />}

            {canCreateModel && (
                <div className="settings__actions-row">
                    <button
                        type="button"
                        className="btn btn--small"
                        disabled={creatingModel}
                        onClick={() => {
                            void ensureModel();
                        }}
                    >
                        {t('anki.settings.createModel', { model: effectiveModelName })}
                    </button>
                </div>
            )}
            {statusMessage !== null && (
                <p className={statusKind === 'error' ? 'field__warning' : 'field__hint'} role={statusKind === 'error' ? 'alert' : 'status'}>
                    {statusMessage}
                </p>
            )}

            <div className="settings__subheading">{t('anki.dict.title')}</div>
            <div className="settings__actions-row">
                <button
                    type="button"
                    className="btn btn--small"
                    disabled={importing}
                    onClick={() => {
                        void importDictionary();
                    }}
                >
                    {importing ? t('anki.dict.importing') : t('anki.dict.import')}
                </button>
            </div>
            {dictMessage !== null && (
                <p className={dictKind === 'error' ? 'field__warning' : 'field__hint'} role={dictKind === 'error' ? 'alert' : 'status'}>
                    {dictMessage}
                </p>
            )}
            {dictionaries.length === 0 ? (
                <p className="field__hint">{t('anki.dict.empty')}</p>
            ) : (
                <ul className="settings__dict-list">
                    {dictionaries.map((dict) => {
                        return (
                            <li key={dict.id} className="settings__dict-item">
                                <span>{`${dict.name} (${dict.format}, ${String(dict.entries)})`}</span>
                                <ConfirmButton
                                    className="btn btn--small btn--hot"
                                    ariaLabel={`${t('anki.dict.remove')}: ${dict.name}`}
                                    disabled={removingId === dict.id}
                                    dialog={{
                                        title: t('anki.dict.remove'),
                                        message: t('anki.dict.removeConfirm', { name: dict.name }),
                                        confirmLabel: t('anki.dict.remove')
                                    }}
                                    onConfirm={() => {
                                        void removeDictionary(dict.id);
                                    }}
                                >
                                    {t('anki.dict.remove')}
                                </ConfirmButton>
                            </li>
                        );
                    })}
                </ul>
            )}
        </fieldset>
    );
}
