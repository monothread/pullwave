import { useEffect, useState } from 'react';
import {
    DEFAULT_TRANSCRIPTION_LANGUAGE,
    generatePlanOf,
    type SubtitleGenerateManyResponse,
    type SubtitleGenerateSetupRequest,
    type SubtitleGenerateSetupResponse,
    type TranscriptionLanguage,
    type TranslationLanguage
} from '@shared/anime';
import { speechTranslatesTo } from '@shared/llm';
import { useModalDialog } from '../hooks/useModalDialog';
import { useTranslationTarget } from '../hooks/useTranslationTarget';
import { useTranslator } from '../i18n/useTranslator';
import { useAppStore } from '../store/appStore';
import { countText, type CountKeys } from './countText';
import { GenerateLanguages, SentFacts } from './GenerateSetupParts';
import { generateFailureText } from './translateText';

const AUDIO_KEYS: CountKeys = { one: 'anime.generateSeason.audioValueOne', many: 'anime.generateSeason.audioValue' };

interface SeasonGenerateDialogProps {
    count: number;
    onConfirm: (request: SubtitleGenerateSetupRequest) => Promise<SubtitleGenerateManyResponse>;
    onClose: () => void;
}

interface CheckedSetup extends SubtitleGenerateSetupRequest {
    response: SubtitleGenerateSetupResponse;
}

function setupOf(checked: CheckedSetup | null, request: SubtitleGenerateSetupRequest): SubtitleGenerateSetupResponse | null {
    if (checked === null || checked.audioLanguage !== request.audioLanguage || checked.language !== request.language) {
        return null;
    }
    return checked.response;
}

export function SeasonGenerateDialog({ count, onConfirm, onClose }: SeasonGenerateDialogProps) {
    const t = useTranslator();
    const settings = useAppStore((state) => {
        return state.settings;
    });
    const [audioLanguage, setAudioLanguage] = useState<TranscriptionLanguage>(DEFAULT_TRANSCRIPTION_LANGUAGE);
    const [language, setLanguage] = useState<TranslationLanguage>(useTranslationTarget());
    const [checked, setChecked] = useState<CheckedSetup | null>(null);
    const [starting, setStarting] = useState(false);
    const { dialogRef, handleKeyDown } = useModalDialog(onClose, !starting);
    const plan = generatePlanOf(audioLanguage, language, speechTranslatesTo(settings.transcribeProvider));
    const setup = setupOf(checked, { audioLanguage, language });

    useEffect(() => {
        let current = true;
        void window.api.checkSubtitleGenerationSetup({ audioLanguage, language }).then((response) => {
            if (current) {
                setChecked({ audioLanguage, language, response });
            }
        });
        return () => {
            current = false;
        };
    }, [audioLanguage, language]);

    async function confirm(): Promise<void> {
        setStarting(true);
        const request: SubtitleGenerateSetupRequest =
            plan === 'transcribe' ? { audioLanguage, language, proofread: true } : { audioLanguage, language };
        const response = await onConfirm(request);
        if (response.ok) {
            onClose();
            return;
        }
        setChecked({ audioLanguage, language, response });
        setStarting(false);
    }

    return (
        <div className="modal-backdrop">
            <div ref={dialogRef} className="modal modal--wide generate" role="dialog" aria-modal="true" aria-labelledby="generate-season-title" onKeyDown={handleKeyDown}>
                <h2 id="generate-season-title" className="modal__title">
                    {t('anime.generateSeason.title')}
                </h2>
                <p className="modal__hint">{t('anime.generateSeason.intro')}</p>
                <GenerateLanguages
                    audioLanguage={audioLanguage}
                    language={language}
                    plan={plan}
                    disabled={starting}
                    onAudioLanguage={setAudioLanguage}
                    onLanguage={setLanguage}
                    t={t}
                />
                <SentFacts
                    audio={countText(t, count, AUDIO_KEYS)}
                    cost={t('anime.generateSeason.cost')}
                    translating={plan === 'transcribe-translate'}
                    proofreading={plan === 'transcribe'}
                    settings={settings}
                    t={t}
                />
                {setup === null && (
                    <p className="field__hint" role="status">
                        {t('anime.generateSeason.checking')}
                    </p>
                )}
                {setup?.ok === false && (
                    <p className="field__warning" role="alert">
                        {generateFailureText(setup, t)}
                    </p>
                )}
                <div className="modal__actions">
                    <button
                        type="button"
                        className="btn btn--small btn--primary"
                        disabled={setup?.ok !== true || starting}
                        onClick={() => {
                            void confirm();
                        }}
                    >
                        {t('anime.generateSeason.start')}
                    </button>
                    <button type="button" className="btn btn--small btn--ghost" disabled={starting} onClick={onClose}>
                        {t('anime.generateSeason.cancel')}
                    </button>
                </div>
            </div>
        </div>
    );
}
