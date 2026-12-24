import { useMemo } from 'react';
import type { LibraryAnime, SubtitleGenerationJob } from '@shared/anime';
import type { MessageKey, Translator } from '@shared/i18n';
import { useTranslator } from '../i18n/useTranslator';
import { useAnimeStore } from '../store/animeStore';
import { isGenerationInQueue, type SubtitleActivity, type SubtitleActivityKind } from '../store/subtitleActivity';
import { ConfirmButton } from './ConfirmButton';
import { overallPercent, stepOfPhase } from './generateProgress';
import { stepDetail, stepLabel } from './GenerateProgressPanel';
import { formatPercent } from './jobStatus';
import { generateReasonText } from './translateText';

const KIND_KEYS: Record<SubtitleActivityKind, MessageKey> = {
    translation: 'anime.subtitleJobs.kind.translation',
    generation: 'anime.subtitleJobs.kind.generation'
};

type CardStatus = 'queued' | 'running' | 'paused' | 'error';

const STATUS_KEYS: Record<CardStatus, MessageKey> = {
    queued: 'anime.subtitleJobs.status.queued',
    running: 'anime.subtitleJobs.status.running',
    paused: 'anime.subtitleJobs.status.paused',
    error: 'anime.subtitleJobs.status.error'
};

const DETAIL_SEPARATOR = ' · ';

export function episodeOf(library: readonly LibraryAnime[], episodeId: number): { title: string; episode: string } | null {
    for (const anime of library) {
        const episode = anime.episodes.find((candidate) => {
            return candidate.id === episodeId;
        });
        if (episode !== undefined) {
            return { title: anime.title, episode: episode.number };
        }
    }
    return null;
}

export function activityPercent(activity: SubtitleActivity): number {
    const { job } = activity;
    if (activity.kind === 'generation') {
        return activity.job.plan === undefined ? 0 : overallPercent(activity.job.plan, activity.job);
    }
    return job.total > 0 ? Math.round((Math.min(job.done, job.total) / job.total) * 100) : 0;
}

function generationStepText(job: SubtitleGenerationJob, t: Translator): string | null {
    if (job.phase === undefined || job.plan === undefined) {
        return null;
    }
    const step = stepOfPhase(job.phase);
    const label = stepLabel(step, job.plan, job.language, t);
    const detail = stepDetail(step, 'active', { job, parts: job.total, approxBytes: job.totalBytes ?? 0 }, t);
    return detail === null ? label : `${label}${DETAIL_SEPARATOR}${detail}`;
}

export function activityDetail(activity: SubtitleActivity, t: Translator): string {
    const into = t('anime.subtitleJobs.into', { language: activity.job.language });
    if (activity.kind === 'translation') {
        return into;
    }
    if (activity.job.status === 'error') {
        return generateReasonText(activity.job.reason ?? '', t);
    }
    if (activity.job.status === 'paused') {
        return t('anime.subtitleJobs.paused');
    }
    return generationStepText(activity.job, t) ?? into;
}

function statusOf(activity: SubtitleActivity): CardStatus {
    const { status } = activity.job;
    if (status === 'running' || status === 'paused' || status === 'error') {
        return status;
    }
    return 'queued';
}

interface CardActionsProps {
    activity: SubtitleActivity;
    status: CardStatus;
    title: string;
    t: Translator;
}

function CardActions({ activity, status, title, t }: CardActionsProps) {
    const cancelSubtitleJob = useAnimeStore((state) => {
        return state.cancelSubtitleJob;
    });
    const resumeSubtitleJob = useAnimeStore((state) => {
        return state.resumeSubtitleJob;
    });
    const retrySubtitleJob = useAnimeStore((state) => {
        return state.retrySubtitleJob;
    });
    const dismissSubtitleJob = useAnimeStore((state) => {
        return state.dismissSubtitleJob;
    });
    const { episodeId } = activity.job;

    if (status === 'error') {
        return (
            <div className="job__actions">
                <button
                    type="button"
                    className="btn btn--small btn--primary"
                    aria-label={t('anime.subtitleJobs.retryAria', { title })}
                    onClick={() => {
                        void retrySubtitleJob(episodeId);
                    }}
                >
                    {t('anime.subtitleJobs.retry')}
                </button>
                <button
                    type="button"
                    className="btn btn--small btn--ghost"
                    aria-label={t('anime.subtitleJobs.dismissAria', { title })}
                    onClick={() => {
                        void dismissSubtitleJob(episodeId);
                    }}
                >
                    {t('anime.subtitleJobs.dismiss')}
                </button>
            </div>
        );
    }
    return (
        <div className="job__actions">
            {status === 'paused' && (
                <button
                    type="button"
                    className="btn btn--small btn--primary"
                    aria-label={t('anime.subtitleJobs.resumeAria', { title })}
                    onClick={() => {
                        void resumeSubtitleJob(episodeId);
                    }}
                >
                    {t('anime.subtitleJobs.resume')}
                </button>
            )}
            <ConfirmButton
                className="btn btn--small btn--hot"
                ariaLabel={t('anime.subtitleJobs.cancelAria', { title })}
                dialog={{ title: t('confirm.subtitleJobCancel.title'), message: t('confirm.subtitleJobCancel.message'), confirmLabel: t('anime.job.cancel'), cancelLabel: t('confirm.back') }}
                onConfirm={() => {
                    void cancelSubtitleJob(activity);
                }}
            >
                {t('anime.job.cancel')}
            </ConfirmButton>
        </div>
    );
}

export function AnimeSubtitleJobs() {
    const t = useTranslator();
    const activities = useAnimeStore((state) => {
        return state.subtitleJobs;
    });
    const library = useAnimeStore((state) => {
        return state.library;
    });
    const cancelAllSubtitleJobs = useAnimeStore((state) => {
        return state.cancelAllSubtitleJobs;
    });
    const resumeAllSubtitleJobs = useAnimeStore((state) => {
        return state.resumeAllSubtitleJobs;
    });
    const hasPaused = activities.some((activity) => {
        return activity.job.status === 'paused';
    });
    const canStop = activities.some((activity) => {
        return isGenerationInQueue(activity.job);
    });
    const episodesById = useMemo(() => {
        const map = new Map<number, { title: string; episode: string }>();
        library.forEach((anime) => {
            anime.episodes.forEach((episode) => {
                map.set(episode.id, { title: anime.title, episode: episode.number });
            });
        });
        return map;
    }, [library]);

    if (activities.length === 0) {
        return <p className="empty">{t('anime.subtitleJobs.empty')}</p>;
    }
    return (
        <section className="anime__jobs queue" aria-label={t('anime.subtitleJobs.label', { count: activities.length })}>
            <div className="queue__toolbar">
                <span className="section-label">{t('anime.subtitleJobs.label', { count: activities.length })}</span>
                {hasPaused && (
                    <button
                        type="button"
                        className="btn btn--small btn--primary"
                        onClick={() => {
                            void resumeAllSubtitleJobs();
                        }}
                    >
                        {t('anime.subtitleJobs.resumeAll')}
                    </button>
                )}
                {canStop && (
                    <ConfirmButton
                        className="btn btn--small btn--hot"
                        dialog={{
                            title: t('confirm.subtitleJobsCancelAll.title'),
                            message: t('confirm.subtitleJobsCancelAll.message'),
                            confirmLabel: t('anime.subtitleJobs.cancelAll'),
                            cancelLabel: t('confirm.back')
                        }}
                        onConfirm={() => {
                            void cancelAllSubtitleJobs();
                        }}
                    >
                        {t('anime.subtitleJobs.cancelAll')}
                    </ConfirmButton>
                )}
            </div>
            {activities.map((activity) => {
                const found = episodesById.get(activity.job.episodeId) ?? null;
                const title = found === null ? t('anime.subtitleJobs.unknown') : t('anime.job.title', { title: found.title, episode: found.episode });
                const percent = activityPercent(activity);
                const status = statusOf(activity);
                return (
                    <article key={`${activity.kind}-${String(activity.job.episodeId)}`} className={`job job--${status}`} data-testid="anime-subtitle-job">
                        <header className="job__head">
                            <h3 className="job__title" title={title}>
                                {title}
                            </h3>
                            <span className="job__badges">
                                <span className="badge">{t(KIND_KEYS[activity.kind])}</span>
                                <span className={`badge badge--${status}`}>{t(STATUS_KEYS[status])}</span>
                            </span>
                        </header>
                        <div
                            className="progress"
                            role="progressbar"
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-valuenow={percent}
                            aria-label={t('anime.subtitleJobs.progress', { title })}
                        >
                            <div className="progress__bar" style={{ width: `${percent}%` }} />
                        </div>
                        <div className="job__meta">
                            <span>{formatPercent(percent)}</span>
                            <span>{activityDetail(activity, t)}</span>
                        </div>
                        <CardActions activity={activity} status={status} title={title} t={t} />
                    </article>
                );
            })}
        </section>
    );
}
