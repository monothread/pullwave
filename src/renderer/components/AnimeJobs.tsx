import { IncrementalItems } from './IncrementalItems';
import { memo, useState } from 'react';
import type { AnimeJob } from '@shared/anime';
import { DownloadHero } from '../downloads/DownloadHero';
import { useAppTimeZone } from '../hooks/useAppTimeZone';
import { AnimeCover } from './AnimeCover';
import { useAppLanguage, useTranslator } from '../i18n/useTranslator';
import { useAnimeStore } from '../store/animeStore';
import { ConfirmButton } from './ConfirmButton';
import { animeErrorReport, animeStatusKey } from './animeText';
import { formatShortTime } from './dateFormat';
import { formatPercent, isJoined, processingTextKey } from './jobStatus';
import { hasParts } from './PartBars';
import { PartsZipper } from './PartsZipper';
import { StepTrail } from './StepTrail';
import { ErrorNotice } from './ErrorNotice';
import { AnimeManageDownloads } from './AnimeManageDownloads';

const ORDER: Record<AnimeJob['status'], number> = { running: 0, done: 0, paused: 1, queued: 2, error: 3, cancelled: 4 };

function isFailed(job: AnimeJob): boolean {
    return job.status === 'error' || job.status === 'cancelled';
}

function isClearable(job: AnimeJob): boolean {
    return isFailed(job) && job.autoRetry === undefined;
}

function hasAutoRetry(job: AnimeJob): boolean {
    return job.status === 'error' && job.autoRetry !== undefined;
}

function isPausable(job: AnimeJob): boolean {
    return job.status === 'running' || job.status === 'queued';
}

function isRunning(job: AnimeJob): boolean {
    return job.status === 'running';
}

function isDone(job: AnimeJob): boolean {
    return job.status === 'done';
}

function isQueued(job: AnimeJob): boolean {
    return job.status === 'queued';
}

function isPaused(job: AnimeJob): boolean {
    return job.status === 'paused';
}

function isManageable(job: AnimeJob): boolean {
    return job.status === 'running' || job.status === 'queued' || job.status === 'paused';
}

function isProcessing(job: AnimeJob): boolean {
    return job.status === 'running' && job.postProcess !== null;
}

function AnimeJobBar({ job }: { job: AnimeJob }) {
    const t = useTranslator();
    if (hasParts(job.parts) && !isJoined(job)) {
        return <PartsZipper parts={job.parts} t={t} />;
    }
    if (isProcessing(job)) {
        return (
            <div className="progress progress--processing" role="progressbar" aria-label={t('job.processingLabel')}>
                <div className="progress__bar" />
            </div>
        );
    }
    return (
        <div
            className="progress"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(job.percent)}
            aria-label={t('anime.progress.aria', { title: job.animeTitle, episode: job.episode })}
        >
            <div className="progress__bar" style={{ width: `${job.percent}%` }} />
        </div>
    );
}

function AnimeJobMeta({ job }: { job: AnimeJob }) {
    const t = useTranslator();
    if (isProcessing(job)) {
        return (
            <div className="job__meta">
                <span className="job__processing">{t(processingTextKey(job.postProcess))}</span>
            </div>
        );
    }
    return (
        <div className="job__meta">
            {!hasParts(job.parts) && <span>{formatPercent(job.percent)}</span>}
            {job.speed && <span>{job.speed}</span>}
            {job.eta && <span>{t('job.eta', { eta: job.eta })}</span>}
        </div>
    );
}

const AnimeJobRow = memo(function AnimeJobRow({ job }: { job: AnimeJob }) {
    const t = useTranslator();
    const language = useAppLanguage();
    const timeZone = useAppTimeZone();
    const title = t('anime.job.title', { title: job.animeTitle, episode: job.episode });
    return (
        <article className={`job job--${job.status}`} data-testid="anime-job">
            <header className="job__head">
                <h3 className="job__title" title={title}>
                    {title}
                </h3>
                <span className="job__badges">
                    <span className={`badge badge--${job.status}`}>{t(animeStatusKey(job.status))}</span>
                </span>
            </header>
            <AnimeJobBar job={job} />
            <StepTrail steps={job.postProcessSteps} status={job.status} t={t} />
            <AnimeJobMeta job={job} />
            {job.error && (
                <p className="field__warning" role="alert">
                    <ErrorNotice report={animeErrorReport(t, job.error)} />
                </p>
            )}
            {job.status === 'error' && job.autoRetry !== undefined && (
                <p className="field__hint" data-testid="anime-job-auto-retry">
                    {t('anime.job.nextRetry', {
                        time: formatShortTime(job.autoRetry.nextAt, language, timeZone),
                        attempt: job.autoRetry.attempt,
                        max: job.autoRetry.max
                    })}
                </p>
            )}
            <div className="job__actions">
                {job.status === 'running' && (
                    <button
                        type="button"
                        className="btn btn--small"
                        onClick={() => {
                            void useAnimeStore.getState().pauseJob(job.episodeId);
                        }}
                    >
                        {t('anime.job.pause')}
                    </button>
                )}
                {job.status === 'paused' && (
                    <button
                        type="button"
                        className="btn btn--small btn--primary"
                        onClick={() => {
                            void useAnimeStore.getState().resumeJob(job.episodeId);
                        }}
                    >
                        {t('anime.job.resume')}
                    </button>
                )}
                {(job.status === 'queued' || job.status === 'running' || job.status === 'paused') && (
                    <ConfirmButton
                        className="btn btn--small btn--hot"
                        dialog={{ title: t('confirm.jobCancel.title'), message: t('confirm.jobCancel.message'), confirmLabel: t('anime.job.cancel'), cancelLabel: t('confirm.back') }}
                        onConfirm={() => {
                            void useAnimeStore.getState().cancelJob(job.episodeId);
                        }}
                    >
                        {t('anime.job.cancel')}
                    </ConfirmButton>
                )}
                {(job.status === 'error' || job.status === 'cancelled') && (
                    <button
                        type="button"
                        className="btn btn--small btn--primary"
                        onClick={() => {
                            void useAnimeStore.getState().retryJob(job.episodeId);
                        }}
                    >
                        {t('anime.job.retry')}
                    </button>
                )}
                {job.status === 'error' && job.autoRetry !== undefined && (
                    <button
                        type="button"
                        className="btn btn--small btn--ghost"
                        onClick={() => {
                            void useAnimeStore.getState().stopAutoRetry(job.episodeId);
                        }}
                    >
                        {t('anime.job.stopAutoRetry')}
                    </button>
                )}
            </div>
        </article>
    );
});

export function AnimeJobs() {
    const t = useTranslator();
    const [managing, setManaging] = useState(false);
    const jobs = useAnimeStore((state) => {
        return state.jobs;
    });
    const queueHeld = useAnimeStore((state) => {
        return state.queueHeld;
    });
    const clearFinishedJobs = useAnimeStore((state) => {
        return state.clearFinishedJobs;
    });
    const pauseAllJobs = useAnimeStore((state) => {
        return state.pauseAllJobs;
    });
    const resumeAllJobs = useAnimeStore((state) => {
        return state.resumeAllJobs;
    });
    const retryFailedJobs = useAnimeStore((state) => {
        return state.retryFailedJobs;
    });

    if (jobs.length === 0) {
        return <p className="empty">{t('anime.jobs.empty')}</p>;
    }
    const failed = jobs.filter(isFailed).length;
    const hasClearable = jobs.some(isClearable);
    const canPauseAll = queueHeld ? jobs.some(isRunning) : jobs.some(isPausable);
    const canResumeAll = queueHeld || jobs.some(isPaused);
    const sorted = [...jobs].sort((first, second) => {
        return ORDER[first.status] - ORDER[second.status];
    });

    const running = jobs.find(isRunning) ?? jobs.find(isDone);
    const waiting = jobs.filter(isQueued).length;

    return (
        <section className="anime__jobs queue" aria-label={t('anime.jobs.label', { count: jobs.length })}>
            {running !== undefined && (
                <DownloadHero
                    id={`anime-${String(running.episodeId)}`}
                    title={running.animeTitle}
                    detail={t('anime.episode', { number: running.episode })}
                    percent={running.percent}
                    parts={running.parts}
                    postProcess={running.postProcess}
                    steps={running.postProcessSteps}
                    done={running.status === 'done'}
                    speed={running.speed}
                    eta={running.eta}
                    kind="anime"
                    cover={<AnimeCover title={running.animeTitle} />}
                    waiting={waiting}
                />
            )}
            <div className="queue__toolbar">
                <span className="section-label">{t('anime.jobs.label', { count: jobs.length })}</span>
                {canPauseAll && (
                    <button
                        type="button"
                        className="btn btn--small"
                        onClick={() => {
                            void pauseAllJobs();
                        }}
                    >
                        {t('anime.jobs.pauseAll')}
                    </button>
                )}
                {canResumeAll && (
                    <button
                        type="button"
                        className="btn btn--small btn--primary"
                        onClick={() => {
                            void resumeAllJobs();
                        }}
                    >
                        {t('anime.jobs.resumeAll')}
                    </button>
                )}
                {jobs.some(isManageable) && (
                    <button
                        type="button"
                        className="btn btn--small"
                        onClick={() => {
                            setManaging(true);
                        }}
                    >
                        {t('anime.jobs.manage')}
                    </button>
                )}
                {failed > 0 && (
                    <button
                        type="button"
                        className="btn btn--small btn--primary"
                        onClick={() => {
                            void retryFailedJobs();
                        }}
                    >
                        {t('anime.jobs.retryAll', { count: failed })}
                    </button>
                )}
                {hasClearable && (
                    <ConfirmButton
                        className="btn btn--small btn--ghost"
                        dialog={{ title: t('confirm.failedClear.title'), message: t('confirm.queueClear.message'), confirmLabel: t('anime.jobs.clear') }}
                        onConfirm={() => {
                            void clearFinishedJobs();
                        }}
                    >
                        {t('anime.jobs.clear')}
                    </ConfirmButton>
                )}
            </div>
            {managing && (
                <AnimeManageDownloads
                    onClose={() => {
                        setManaging(false);
                    }}
                />
            )}
            {queueHeld && (jobs.some(isQueued) || jobs.some(hasAutoRetry)) && <p className="field__hint">{t('anime.jobs.held')}</p>}
            <IncrementalItems items={sorted} listKey="anime-jobs" end="div" renderItem={(job) => {
                return <AnimeJobRow key={job.episodeId} job={job} />;
            }} />
        </section>
    );
}
