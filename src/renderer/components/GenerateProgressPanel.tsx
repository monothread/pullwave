import type { SubtitleGeneratePlan, SubtitleGenerationJob, TranslationLanguage } from '@shared/anime';
import type { MessageKey, Translator } from '@shared/i18n';
import { useElapsedSeconds } from '../hooks/useElapsedSeconds';
import { useTranslator } from '../i18n/useTranslator';
import { overallPercent, stepStatesOf, type GenerateStepId, type GenerateStepState } from './generateProgress';
import { formatBytes, formatDuration } from './jobStatus';

const STATE_KEYS: Record<GenerateStepState, MessageKey> = {
    pending: 'anime.generate.state.pending',
    active: 'anime.generate.state.active',
    done: 'anime.generate.state.done',
    failed: 'anime.generate.state.failed'
};

interface StepFacts {
    job: SubtitleGenerationJob | null;
    parts: number;
    approxBytes: number;
}

interface PanelProps extends StepFacts {
    plan: SubtitleGeneratePlan;
    language: TranslationLanguage;
    proofread?: boolean;
}

export function stepLabel(id: GenerateStepId, plan: SubtitleGeneratePlan, language: TranslationLanguage, t: Translator): string {
    switch (id) {
        case 'extract':
            return t('anime.generate.step.extract');
        case 'send':
            return plan === 'direct' ? t('anime.generate.step.sendDirect', { target: language }) : t('anime.generate.step.send');
        case 'translate':
            return t('anime.generate.step.translate', { target: language });
        case 'proofread':
            return t('anime.generate.step.proofread');
        default:
            return t('anime.generate.step.save');
    }
}

export function stepDetail(id: GenerateStepId, state: GenerateStepState, facts: StepFacts, t: Translator): string | null {
    const { job, parts, approxBytes } = facts;
    const totalBytes = job?.totalBytes ?? approxBytes;
    if (id === 'extract') {
        if (state === 'active') {
            return t('anime.generate.detail.extracting');
        }
        return state === 'done' ? t('anime.generate.detail.extracted', { parts, size: formatBytes(totalBytes) }) : null;
    }
    if (id === 'send') {
        if (state === 'active' && job !== null) {
            return t('anime.generate.detail.sending', { done: job.done, total: job.total, sent: formatBytes(job.sentBytes ?? 0), all: formatBytes(totalBytes) });
        }
        return state === 'done' ? t('anime.generate.detail.sending', { done: parts, total: parts, sent: formatBytes(totalBytes), all: formatBytes(totalBytes) }) : null;
    }
    if (id === 'translate' && state === 'active' && job !== null) {
        return t('anime.generate.detail.translating', { done: job.done, total: job.total });
    }
    if (id === 'proofread' && state === 'active' && job !== null) {
        return t('anime.generate.detail.proofreading', { done: job.done, total: job.total });
    }
    return null;
}

export function GenerateProgressPanel(props: PanelProps) {
    const t = useTranslator();
    const elapsed = useElapsedSeconds(true);
    const { plan, job, language, proofread = false } = props;
    const withProofread = proofread || job?.proofread === true || job?.phase === 'proofreading';
    const proofreadFailed = job?.proofreadFailed === true;
    const percent = overallPercent(plan, { phase: job?.phase, done: job?.done ?? 0, total: job?.total ?? 0, proofread: withProofread, proofreadFailed });
    const waiting = job === null || job.status === 'queued' || job.status === 'paused';
    const progressClass = job?.status === 'paused' ? 'generate__progress job--paused' : 'generate__progress';

    return (
        <section className={progressClass} aria-label={t('anime.generate.progress.title')}>
            <div className="progress" role="progressbar" aria-label={t('anime.generate.progressLabel')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
                <div className="progress__bar" style={{ width: `${percent}%` }} />
            </div>
            <p className="generate__elapsed" data-testid="generate-elapsed">
                {waiting ? t('anime.translate.queued') : t('anime.generate.elapsed', { time: formatDuration(elapsed) })}
            </p>
            <ol className="generate__steps">
                {stepStatesOf(plan, job?.phase, withProofread, proofreadFailed).map((step) => {
                    const detail = stepDetail(step.id, step.state, props, t);
                    return (
                        <li key={step.id} className={`generate__step generate__step--${step.state}`} aria-current={step.state === 'active' ? 'step' : undefined}>
                            <span className="generate__icon" aria-hidden="true">
                                {step.state === 'done' && '✓'}
                                {step.state === 'failed' && '!'}
                                {step.state === 'active' && <span className="generate__spinner" />}
                            </span>
                            <span className="generate__step-label">
                                {stepLabel(step.id, plan, language, t)}
                                <span className="generate__sr"> ({t(STATE_KEYS[step.state])})</span>
                            </span>
                            {detail !== null && <span className="generate__detail">{detail}</span>}
                        </li>
                    );
                })}
            </ol>
        </section>
    );
}
