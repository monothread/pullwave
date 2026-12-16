import { LLM_PROVIDERS, THINKING_LEVELS, type LlmProviderId, type LlmStatus, type LlmTokenSlot, type ThinkingLevel } from '@shared/llm';
import { useTranslator } from '../i18n/useTranslator';
import { SelectField, TextField } from './fields';
import { TokenField } from './TokenField';
import { thinkingLevelName } from './translateText';

interface LanguageModelFieldsProps {
    provider: LlmProviderId;
    tokenSlot: LlmTokenSlot;
    tokenInputId: string;
    model: string;
    thinkingLevel: ThinkingLevel;
    baseUrl: string;
    status: LlmStatus;
    onModel: (model: string) => void;
    onThinkingLevel: (level: ThinkingLevel) => void;
    onBaseUrl: (baseUrl: string) => void;
    onTokenChanged: () => Promise<void>;
}

export function LanguageModelFields({ provider, tokenSlot, tokenInputId, model, thinkingLevel, baseUrl, status, onModel, onThinkingLevel, onBaseUrl, onTokenChanged }: LanguageModelFieldsProps) {
    const t = useTranslator();
    return (
        <>
            <TextField label={t('settings.translate.model')} value={model} hint={t('settings.translate.model.hint')} onChange={onModel} />
            <SelectField
                label={t('settings.translate.thinking')}
                value={thinkingLevel}
                options={THINKING_LEVELS}
                hint={t('settings.translate.thinking.hint')}
                formatOption={(option) => {
                    return thinkingLevelName(option, t);
                }}
                onChange={onThinkingLevel}
            />
            <TextField
                label={t('settings.translate.baseUrl')}
                value={baseUrl}
                placeholder={LLM_PROVIDERS[provider].defaultBaseUrl}
                hint={t('settings.translate.baseUrl.hint')}
                onChange={onBaseUrl}
            />
            <TokenField
                key={tokenSlot}
                slot={tokenSlot}
                inputId={tokenInputId}
                texts={{
                    label: t('settings.translate.token'),
                    saved: t('settings.translate.token.saved'),
                    none: t('settings.translate.token.none'),
                    save: t('settings.translate.token.save'),
                    clear: t('settings.translate.token.clear')
                }}
                status={status}
                onChanged={onTokenChanged}
            />
        </>
    );
}
