import { useEffect, useState } from 'react';
import { isFixedSpeechModel, LLM_PROVIDER_IDS, LLM_PROVIDERS, SPEECH_PROVIDER_IDS, SPEECH_PROVIDERS, speechModelOf, speechTokenSlot, THINKING_LEVELS, type LlmStatus, type LlmTokenSlot, type SpeechProviderId } from '@shared/llm';
import { DEFAULT_SETTINGS } from '@shared/constants';
import type { Settings } from '@shared/types';
import { useTranslator } from '../i18n/useTranslator';
import { useAppStore } from '../store/appStore';
import { ConfirmButton } from './ConfirmButton';
import { SelectField, TextField } from './fields';
import { providerName, speechProviderName, thinkingLevelName } from './translateText';

interface TranslationSettingsProps {
    draft: Settings;
    change: <K extends keyof Settings>(key: K, value: Settings[K]) => void;
    edit: <K extends keyof Settings>(key: K, value: Settings[K]) => void;
    changeMany: (patch: Partial<Settings>) => void;
}

const GEMINI_MODEL = /^gemini-/;

interface TokenTexts {
    label: string;
    saved: string;
    none: string;
    save: string;
    clear: string;
}

interface TokenFieldProps {
    slot: LlmTokenSlot;
    inputId: string;
    texts: TokenTexts;
    status: LlmStatus;
    onChanged: () => Promise<void>;
}

function TokenField({ slot, inputId, texts, status, onChanged }: TokenFieldProps) {
    const t = useTranslator();
    const [token, setToken] = useState('');
    const [failed, setFailed] = useState(false);
    const hasToken = status.providers.includes(slot);

    async function saveToken(): Promise<void> {
        const saved = await window.api.setLlmToken(slot, token);
        setFailed(!saved);
        if (saved) {
            setToken('');
            await onChanged();
        }
    }

    async function clearToken(): Promise<void> {
        await window.api.clearLlmToken(slot);
        await onChanged();
    }

    return (
        <div className="field">
            <label className="field__label" htmlFor={inputId}>
                {texts.label}
            </label>
            <p className="update-status" aria-live="polite">
                {hasToken ? texts.saved : texts.none}
            </p>
            <div className="field-row">
                <input
                    id={inputId}
                    className="input"
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    value={token}
                    disabled={!status.canStore}
                    onChange={(event) => {
                        setToken(event.target.value);
                    }}
                />
                <button
                    type="button"
                    className="btn btn--small btn--primary"
                    disabled={!status.canStore || token.trim().length === 0}
                    onClick={() => {
                        void saveToken();
                    }}
                >
                    {texts.save}
                </button>
                {hasToken && (
                    <ConfirmButton
                        className="btn btn--small"
                        dialog={{ title: t('confirm.tokenRemove.title'), message: t('confirm.tokenRemove.message'), confirmLabel: texts.clear }}
                        onConfirm={() => {
                            void clearToken();
                        }}
                    >
                        {texts.clear}
                    </ConfirmButton>
                )}
            </div>
            {failed && (
                <p className="field__warning" role="alert">
                    {t('settings.translate.token.failed')}
                </p>
            )}
        </div>
    );
}

export function TranslationSettings({ draft, change, edit, changeMany }: TranslationSettingsProps) {
    const t = useTranslator();
    const status = useAppStore((state) => {
        return state.llmStatus;
    });
    const refreshLlmStatus = useAppStore((state) => {
        return state.refreshLlmStatus;
    });
    const provider = draft.translateProvider;
    const speech = draft.transcribeProvider;

    function chooseSpeech(next: SpeechProviderId): void {
        const patch: Partial<Settings> = { transcribeProvider: next };
        if (!isFixedSpeechModel(next) && (draft.transcribeModel.length === 0 || GEMINI_MODEL.test(draft.transcribeModel))) {
            patch.transcribeModel = DEFAULT_SETTINGS.transcribeModel;
        }
        changeMany(patch);
    }

    async function refreshStatus(): Promise<void> {
        await refreshLlmStatus();
    }

    useEffect(() => {
        void refreshLlmStatus();
    }, [refreshLlmStatus]);

    return (
        <>
            <fieldset className="panel">
                <legend>{t('settings.translate')}</legend>
                <p className="field__hint">{t('settings.translate.hint')}</p>
                {!status.canStore && (
                    <p className="field__warning" role="alert">
                        {t('settings.translate.token.unavailable')}
                    </p>
                )}
                <SelectField
                    label={t('settings.translate.provider')}
                    value={provider}
                    options={LLM_PROVIDER_IDS}
                    formatOption={(option) => {
                        return providerName(option, t);
                    }}
                    onChange={(value) => {
                        change('translateProvider', value);
                    }}
                />
                <TextField
                    label={t('settings.translate.model')}
                    value={draft.translateModel}
                    hint={t('settings.translate.model.hint')}
                    onChange={(value) => {
                        edit('translateModel', value);
                    }}
                />
                <SelectField
                    label={t('settings.translate.thinking')}
                    value={draft.translateThinkingLevel}
                    options={THINKING_LEVELS}
                    hint={t('settings.translate.thinking.hint')}
                    formatOption={(option) => {
                        return thinkingLevelName(option, t);
                    }}
                    onChange={(value) => {
                        change('translateThinkingLevel', value);
                    }}
                />
                <TextField
                    label={t('settings.translate.baseUrl')}
                    value={draft.translateBaseUrl}
                    placeholder={LLM_PROVIDERS[provider].defaultBaseUrl}
                    hint={t('settings.translate.baseUrl.hint')}
                    onChange={(value) => {
                        edit('translateBaseUrl', value);
                    }}
                />
                <TokenField
                    key={provider}
                    slot={provider}
                    inputId="llm-token"
                    texts={{
                        label: t('settings.translate.token'),
                        saved: t('settings.translate.token.saved'),
                        none: t('settings.translate.token.none'),
                        save: t('settings.translate.token.save'),
                        clear: t('settings.translate.token.clear')
                    }}
                    status={status}
                    onChanged={refreshStatus}
                />
            </fieldset>

            <fieldset className="panel">
                <legend>{t('settings.speech')}</legend>
                <p className="field__hint">{t('settings.speech.hint')}</p>
                <SelectField
                    label={t('settings.speech.provider')}
                    value={speech}
                    options={SPEECH_PROVIDER_IDS}
                    formatOption={(option) => {
                        return speechProviderName(option, t);
                    }}
                    onChange={chooseSpeech}
                />
                <TextField
                    label={t('settings.speech.model')}
                    value={speechModelOf(speech, draft.transcribeModel)}
                    hint={t('settings.speech.model.hint')}
                    disabled={isFixedSpeechModel(speech)}
                    onChange={(value) => {
                        edit('transcribeModel', value);
                    }}
                />
                <TextField
                    label={t('settings.speech.baseUrl')}
                    value={draft.transcribeBaseUrl}
                    placeholder={SPEECH_PROVIDERS[speech].defaultBaseUrl}
                    hint={t('settings.speech.baseUrl.hint')}
                    onChange={(value) => {
                        edit('transcribeBaseUrl', value);
                    }}
                />
                <TokenField
                    key={speechTokenSlot(speech)}
                    slot={speechTokenSlot(speech)}
                    inputId="speech-token"
                    texts={{
                        label: t('settings.speech.token'),
                        saved: t('settings.speech.token.saved'),
                        none: t('settings.speech.token.none'),
                        save: t('settings.speech.token.save'),
                        clear: t('settings.speech.token.clear')
                    }}
                    status={status}
                    onChanged={refreshStatus}
                />
            </fieldset>
        </>
    );
}
