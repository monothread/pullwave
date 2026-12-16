import { useEffect } from 'react';
import { isFixedSpeechModel, LLM_PROVIDER_IDS, SPEECH_PROVIDER_IDS, SPEECH_PROVIDERS, speechModelOf, speechTokenSlot, type SpeechProviderId } from '@shared/llm';
import { DEFAULT_SETTINGS } from '@shared/constants';
import { chooseSpeechProvider, chooseSubtitleProvider } from '@shared/providerSetups';
import type { Settings } from '@shared/types';
import { useTranslator } from '../i18n/useTranslator';
import { useAppStore } from '../store/appStore';
import { SelectField, TextField } from './fields';
import { LanguageModelFields } from './LanguageModelFields';
import { TokenField } from './TokenField';
import { providerName, speechProviderName } from './translateText';

interface TranslationSettingsProps {
    draft: Settings;
    change: <K extends keyof Settings>(key: K, value: Settings[K]) => void;
    edit: <K extends keyof Settings>(key: K, value: Settings[K]) => void;
    changeMany: (patch: Partial<Settings>) => void;
}

const GEMINI_MODEL = /^gemini-/;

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
        const patch = chooseSpeechProvider(draft, next);
        if (!isFixedSpeechModel(next) && (draft.transcribeModel.length === 0 || GEMINI_MODEL.test(draft.transcribeModel))) {
            patch.transcribeModel = DEFAULT_SETTINGS.transcribeModel;
        }
        changeMany(patch);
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
                        changeMany(chooseSubtitleProvider(draft, value));
                    }}
                />
                <LanguageModelFields
                    provider={provider}
                    tokenSlot={provider}
                    tokenInputId="llm-token"
                    model={draft.translateModel}
                    thinkingLevel={draft.translateThinkingLevel}
                    baseUrl={draft.translateBaseUrl}
                    status={status}
                    onModel={(value) => {
                        edit('translateModel', value);
                    }}
                    onThinkingLevel={(value) => {
                        change('translateThinkingLevel', value);
                    }}
                    onBaseUrl={(value) => {
                        edit('translateBaseUrl', value);
                    }}
                    onTokenChanged={refreshLlmStatus}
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
                    onChanged={refreshLlmStatus}
                />
            </fieldset>
        </>
    );
}
