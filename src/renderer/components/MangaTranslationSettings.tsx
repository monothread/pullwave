import { useEffect } from 'react';
import { mangaTokenSlot } from '@shared/llm';
import { MANGA_PROVIDER_SETTINGS, MANGA_TRANSLATION_SETTINGS, SAME_AS_SUBTITLES } from '@shared/mangaTranslation';
import { chooseMangaProvider } from '@shared/providerSetups';
import { translationTargetOf } from '@shared/subtitleTarget';
import type { Settings } from '@shared/types';
import { useAppLanguage, useTranslator } from '../i18n/useTranslator';
import { useAppStore } from '../store/appStore';
import { SelectField, ToggleField } from './fields';
import { LanguageModelFields } from './LanguageModelFields';
import { providerName } from './translateText';

interface MangaTranslationSettingsProps {
    draft: Settings;
    change: <K extends keyof Settings>(key: K, value: Settings[K]) => void;
    edit: <K extends keyof Settings>(key: K, value: Settings[K]) => void;
    changeMany: (patch: Partial<Settings>) => void;
}

export function MangaTranslationSettings({ draft, change, edit, changeMany }: MangaTranslationSettingsProps) {
    const t = useTranslator();
    const appLanguage = useAppLanguage();
    const status = useAppStore((state) => {
        return state.llmStatus;
    });
    const refreshLlmStatus = useAppStore((state) => {
        return state.refreshLlmStatus;
    });
    const provider = draft.mangaTranslateProvider;
    const subtitleModel = [providerName(draft.translateProvider, t), draft.translateModel].filter(Boolean).join(', ');

    useEffect(() => {
        void refreshLlmStatus();
    }, [refreshLlmStatus]);

    return (
        <fieldset className="panel">
            <legend>{t('settings.manga.translation')}</legend>
            <p className="field__hint">{t('settings.manga.translation.hint')}</p>
            <SelectField
                label={t('settings.mangaTranslationLanguage')}
                value={draft.mangaTranslationLanguage}
                options={MANGA_TRANSLATION_SETTINGS}
                formatOption={(setting) => {
                    return setting === SAME_AS_SUBTITLES ? t('settings.mangaTranslation.sameAsSubtitles', { value: translationTargetOf(draft.animeSubtitles, appLanguage) }) : setting;
                }}
                hint={t('settings.mangaTranslationLanguage.hint')}
                onChange={(value) => {
                    change('mangaTranslationLanguage', value);
                }}
            />
            <ToggleField
                label={t('settings.mangaTranslateOverArt')}
                checked={draft.mangaTranslateOverArt}
                hint={t('settings.mangaTranslateOverArt.hint')}
                onChange={(value) => {
                    change('mangaTranslateOverArt', value);
                }}
            />
            <SelectField
                label={t('settings.translate.provider')}
                value={provider}
                options={MANGA_PROVIDER_SETTINGS}
                formatOption={(option) => {
                    return option === SAME_AS_SUBTITLES ? t('settings.mangaTranslation.sameAsSubtitles', { value: subtitleModel }) : providerName(option, t);
                }}
                hint={t('settings.mangaTranslateProvider.hint')}
                onChange={(value) => {
                    changeMany(chooseMangaProvider(draft, value));
                }}
            />
            {provider !== SAME_AS_SUBTITLES && !status.canStore && (
                <p className="field__warning" role="alert">
                    {t('settings.translate.token.unavailable')}
                </p>
            )}
            {provider !== SAME_AS_SUBTITLES && (
                <LanguageModelFields
                    provider={provider}
                    tokenSlot={mangaTokenSlot(provider)}
                    tokenInputId="manga-llm-token"
                    model={draft.mangaTranslateModel}
                    thinkingLevel={draft.mangaTranslateThinkingLevel}
                    baseUrl={draft.mangaTranslateBaseUrl}
                    status={status}
                    onModel={(value) => {
                        edit('mangaTranslateModel', value);
                    }}
                    onThinkingLevel={(value) => {
                        change('mangaTranslateThinkingLevel', value);
                    }}
                    onBaseUrl={(value) => {
                        edit('mangaTranslateBaseUrl', value);
                    }}
                    onTokenChanged={refreshLlmStatus}
                />
            )}
        </fieldset>
    );
}
