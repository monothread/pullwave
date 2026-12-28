import type { ReactNode } from 'react';
import { TRANSCRIPTION_LANGUAGES, TRANSLATION_LANGUAGES, type SubtitleGeneratePlan, type TranscriptionLanguage, type TranslationLanguage } from '@shared/anime';
import type { Translator } from '@shared/i18n';
import { speechModelOf } from '@shared/llm';
import type { Settings } from '@shared/types';
import { SelectField } from './fields';
import { providerName, speechProviderName } from './translateText';

interface GenerateLanguagesProps {
    audioLanguage: TranscriptionLanguage;
    language: TranslationLanguage;
    plan: SubtitleGeneratePlan;
    disabled: boolean;
    onAudioLanguage: (language: TranscriptionLanguage) => void;
    onLanguage: (language: TranslationLanguage) => void;
    t: Translator;
}

export function GenerateLanguages({ audioLanguage, language, plan, disabled, onAudioLanguage, onLanguage, t }: GenerateLanguagesProps) {
    return (
        <>
            <div className="generate__languages">
                <SelectField label={t('anime.generate.audioLanguage')} value={audioLanguage} options={TRANSCRIPTION_LANGUAGES} disabled={disabled} onChange={onAudioLanguage} />
                <span className="generate__arrow" aria-hidden="true">
                    →
                </span>
                <SelectField label={t('anime.generate.targetLanguage')} value={language} options={TRANSLATION_LANGUAGES} disabled={disabled} onChange={onLanguage} />
            </div>
            <p className="generate__plan" data-testid="generate-plan">
                {t(`anime.generate.plan.${plan}`, { audio: audioLanguage, target: language })}
            </p>
        </>
    );
}

interface SentFactsProps {
    audio: ReactNode;
    cost: string;
    translating: boolean;
    proofreading?: boolean;
    settings: Settings;
    t: Translator;
}

export function SentFacts({ audio, cost, translating, proofreading = false, settings, t }: SentFactsProps) {
    const speechModel = speechModelOf(settings.transcribeProvider, settings.transcribeModel);
    return (
        <section className="generate__card" aria-label={t('anime.generate.sent.title')}>
            <span className="section-label">{t('anime.generate.sent.title')}</span>
            <p className="generate__privacy">{t('anime.generate.sent.privacy')}</p>
            <dl className="generate__facts">
                <dt>{t('anime.generate.sent.audio')}</dt>
                <dd data-testid="generate-estimate">{audio}</dd>
                <dt>{t('anime.generate.sent.speech')}</dt>
                <dd>{t('anime.generate.sent.service', { provider: speechProviderName(settings.transcribeProvider, t), model: speechModel.length > 0 ? speechModel : '—' })}</dd>
                {(translating || proofreading) && (
                    <>
                        <dt>{t(translating ? 'anime.generate.sent.translation' : 'anime.generate.sent.proofreading')}</dt>
                        <dd>{t('anime.generate.sent.service', { provider: providerName(settings.translateProvider, t), model: settings.translateModel.length > 0 ? settings.translateModel : '—' })}</dd>
                    </>
                )}
            </dl>
            <p className="modal__hint">{cost}</p>
        </section>
    );
}
