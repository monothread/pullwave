import { useEffect, useState } from 'react';
import {
    DEFAULT_TRANSCRIPTION_LANGUAGE,
    generatePlanOf,
    type AnimeSubtitleTrack,
    type SubtitleGenerateEstimateResponse,
    type SubtitleGenerateResponse,
    type SubtitleGenerationJob,
    type TranscriptionLanguage,
    type TranslationLanguage
} from '@shared/anime';
import type { Translator } from '@shared/i18n';
import { speechTranslatesTo } from '@shared/llm';
import { useModalDialog } from '../hooks/useModalDialog';
import { useTranslationTarget } from '../hooks/useTranslationTarget';
import { useTranslator } from '../i18n/useTranslator';
import { useAnimeStore } from '../store/animeStore';
import { useAppStore } from '../store/appStore';
import { isGenerationInQueue } from '../store/subtitleActivity';
import { ConfirmButton } from './ConfirmButton';
import { GenerateProgressPanel } from './GenerateProgressPanel';
import { GenerateLanguages, SentFacts } from './GenerateSetupParts';
import { formatBytes } from './jobStatus';
import { generateEstimateFailureText, generateFailureText } from './translateText';

interface SubtitleGenerateDialogProps {
    episodeId: number;
    tracks: readonly AnimeSubtitleTrack[];
    onGenerated: (tracks: AnimeSubtitleTrack[], generated: AnimeSubtitleTrack, proofreadFailed?: boolean) => void;
    onClose: () => void;
}

function estimateText(estimate: SubtitleGenerateEstimateResponse | null, t: Translator): string {
    if (estimate === null) {
        return t('anime.generate.estimating');
    }
    if (!estimate.ok) {
        return generateEstimateFailureText(estimate.reason, t);
    }
    return t('anime.generate.sent.audioValue', {
        minutes: Math.max(1, Math.round(estimate.seconds / 60)),
        size: formatBytes(estimate.approxBytes),
        parts: estimate.parts
    });
}

export function SubtitleGenerateDialog({ episodeId, tracks, onGenerated, onClose }: SubtitleGenerateDialogProps) {
    const t = useTranslator();
    const settings = useAppStore((state) => {
        return state.settings;
    });
    const [audioLanguage, setAudioLanguage] = useState<TranscriptionLanguage>(DEFAULT_TRANSCRIPTION_LANGUAGE);
    const [language, setLanguage] = useState<TranslationLanguage>(useTranslationTarget());
    const [estimate, setEstimate] = useState<SubtitleGenerateEstimateResponse | null>(null);
    const [job, setJob] = useState<SubtitleGenerationJob | null>(null);
    const [failure, setFailure] = useState<Extract<SubtitleGenerateResponse, { ok: false }> | null>(null);
    const [running, setRunning] = useState(false);
    const inQueue = useAnimeStore((state) => {
        const queued = state.generationUpdates[episodeId];
        return queued !== undefined && isGenerationInQueue(queued);
    });
    const closePlayer = useAnimeStore((state) => {
        return state.closePlayer;
    });
    const openSubtitleJobs = useAnimeStore((state) => {
        return state.openSubtitleJobs;
    });
    const { dialogRef, handleKeyDown } = useModalDialog(onClose, !running);
    const chosenPlan = generatePlanOf(audioLanguage, language, speechTranslatesTo(settings.transcribeProvider));
    const ownJob = running ? job : null;
    const plan = ownJob?.plan ?? chosenPlan;
    const paused = ownJob?.status === 'paused';
    const queuedElsewhere = !running && inQueue;
    const willReplace = tracks.some((track) => {
        return track.kind === 'generated' && track.label === language;
    });

    useEffect(() => {
        let current = true;
        void window.api.estimateAnimeSubtitleGeneration(episodeId).then((response) => {
            if (current) {
                setEstimate(response);
            }
        });
        return () => {
            current = false;
        };
    }, [episodeId]);

    useEffect(() => {
        return window.api.onSubtitleGenerationUpdate((update) => {
            if (update.episodeId === episodeId) {
                setJob(update);
            }
        });
    }, [episodeId]);

    async function start(): Promise<void> {
        setFailure(null);
        setRunning(true);
        try {
            const request = chosenPlan === 'transcribe' ? { episodeId, audioLanguage, language, proofread: true } : { episodeId, audioLanguage, language };
            const response = await window.api.generateAnimeSubtitle(request);
            if (response.ok) {
                if (response.proofreadFailed === true) {
                    onGenerated(response.tracks, response.generated, true);
                } else {
                    onGenerated(response.tracks, response.generated);
                }
            } else if (response.reason !== 'cancelled') {
                setFailure(response);
            }
        } finally {
            setRunning(false);
            setJob(null);
        }
    }

    return (
        <div className="modal-backdrop">
            <div ref={dialogRef} className="modal modal--wide generate" role="dialog" aria-modal="true" aria-labelledby="generate-subtitle-title" onKeyDown={handleKeyDown}>
                <h2 id="generate-subtitle-title" className="modal__title">
                    {t('anime.generate.title')}
                </h2>
                <p className="modal__hint">{t('anime.generate.intro')}</p>
                <GenerateLanguages
                    audioLanguage={audioLanguage}
                    language={language}
                    plan={chosenPlan}
                    disabled={running}
                    onAudioLanguage={setAudioLanguage}
                    onLanguage={setLanguage}
                    t={t}
                />
                {willReplace && (
                    <p className="field__hint" data-testid="generate-replace-note">
                        {t('anime.generate.replaceNote')}
                    </p>
                )}
                <SentFacts
                    audio={estimateText(estimate, t)}
                    cost={t('anime.generate.sent.cost')}
                    translating={plan === 'transcribe-translate'}
                    proofreading={chosenPlan === 'transcribe'}
                    settings={settings}
                    t={t}
                />
                {running && (
                    <>
                        {ownJob?.plan !== undefined && ownJob.plan !== chosenPlan && <p className="generate__plan generate__plan--notice">{t('anime.generate.fallback')}</p>}
                        <GenerateProgressPanel
                            plan={plan}
                            job={ownJob}
                            language={language}
                            proofread={ownJob === null ? chosenPlan === 'transcribe' : ownJob.proofread === true}
                            parts={estimate?.ok === true ? estimate.parts : 1}
                            approxBytes={estimate?.ok === true ? estimate.approxBytes : 0}
                        />
                    </>
                )}
                {paused && (
                    <p className="field__warning" role="status" data-testid="generate-paused">
                        {t('anime.subtitleJobs.paused')}
                    </p>
                )}
                {queuedElsewhere && (
                    <p className="field__hint" role="status" data-testid="generate-queued">
                        {t('anime.generate.queued')}
                    </p>
                )}
                {failure !== null && (
                    <p className="field__warning" role="alert">
                        {generateFailureText(failure, t)}
                    </p>
                )}
                <div className="modal__actions">
                    {paused && (
                        <button
                            type="button"
                            className="btn btn--small btn--primary"
                            onClick={() => {
                                void window.api.resumeAnimeSubtitleGeneration(episodeId);
                            }}
                        >
                            {t('anime.subtitleJobs.resume')}
                        </button>
                    )}
                    {queuedElsewhere && (
                        <button
                            type="button"
                            className="btn btn--small btn--primary"
                            onClick={() => {
                                closePlayer();
                                openSubtitleJobs();
                            }}
                        >
                            {t('anime.generateSeason.seeProgress')}
                        </button>
                    )}
                    {running ? (
                        <ConfirmButton
                            className="btn btn--small"
                            dialog={{ title: t('confirm.generateCancel.title'), message: t('confirm.generateCancel.message'), confirmLabel: t('anime.generate.cancel'), cancelLabel: t('confirm.back') }}
                            onConfirm={() => {
                                void window.api.cancelAnimeSubtitleGeneration(episodeId);
                            }}
                        >
                            {t('anime.generate.cancel')}
                        </ConfirmButton>
                    ) : (
                        <button
                            type="button"
                            className="btn btn--small btn--primary"
                            disabled={estimate?.ok !== true || queuedElsewhere}
                            onClick={() => {
                                void start();
                            }}
                        >
                            {t('anime.generate.start')}
                        </button>
                    )}
                    <button type="button" className="btn btn--small btn--ghost" disabled={running} onClick={onClose}>
                        {t('anime.generate.close')}
                    </button>
                </div>
            </div>
        </div>
    );
}
