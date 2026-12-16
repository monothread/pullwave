import type { MessageKey, Translator } from '@shared/i18n/core';
import { isMangaTranslationActive, translationPercent, type MangaTranslationJob } from '@shared/mangaTranslation';
import type { ShownTranslation } from '../hooks/useShownTranslations';
import { useTranslator } from '../i18n/useTranslator';
import { useMangaStore } from '../store/mangaStore';
import { ConfirmButton } from './ConfirmButton';
import { formatPercent } from './jobStatus';
import { mangaTranslationFailureText } from './mangaTranslationText';

type CardStatus = 'queued' | 'running' | 'error';

const STATUS_KEYS: Record<CardStatus, MessageKey> = {
    queued: 'anime.subtitleJobs.status.queued',
    running: 'anime.subtitleJobs.status.running',
    error: 'anime.subtitleJobs.status.error'
};

function statusOf(job: MangaTranslationJob): CardStatus {
    return job.status === 'running' || job.status === 'error' ? job.status : 'queued';
}

function titleOf({ mangaTitle, chapterName, chapterNumber }: ShownTranslation, t: Translator): string {
    if (mangaTitle === null) {
        return t('manga.translate.jobs.unknown');
    }
    const chapter = chapterName.length > 0 || chapterNumber === null ? chapterName : `#${String(chapterNumber)}`;
    return `${mangaTitle} · ${chapter}`;
}

interface CardActionsProps {
    job: MangaTranslationJob;
    title: string;
}

function CardActions({ job, title }: CardActionsProps) {
    const t = useTranslator();
    const retryTranslation = useMangaStore((state) => {
        return state.retryTranslation;
    });
    const cancelTranslation = useMangaStore((state) => {
        return state.cancelTranslation;
    });
    const dismissTranslation = useMangaStore((state) => {
        return state.dismissTranslation;
    });
    if (job.status !== 'error') {
        return (
            <div className="job__actions">
                <ConfirmButton
                    className="btn btn--small btn--hot"
                    ariaLabel={t('manga.translate.jobs.cancelAria', { title })}
                    dialog={{ title: t('manga.translate.jobs.cancelTitle'), message: t('manga.translate.jobs.cancelMessage'), confirmLabel: t('manga.translate.cancel'), cancelLabel: t('confirm.back') }}
                    onConfirm={() => {
                        void cancelTranslation(job.chapterId);
                    }}
                >
                    {t('manga.jobs.cancel')}
                </ConfirmButton>
            </div>
        );
    }
    return (
        <div className="job__actions">
            <button
                type="button"
                className="btn btn--small btn--primary"
                aria-label={t('manga.translate.jobs.retryAria', { title })}
                onClick={() => {
                    void retryTranslation(job.chapterId, job.language);
                }}
            >
                {t('anime.subtitleJobs.retry')}
            </button>
            <button
                type="button"
                className="btn btn--small btn--ghost"
                aria-label={t('manga.translate.jobs.dismissAria', { title })}
                onClick={() => {
                    dismissTranslation(job.chapterId);
                }}
            >
                {t('anime.subtitleJobs.dismiss')}
            </button>
        </div>
    );
}

interface TranslationCardProps {
    translation: ShownTranslation;
}

function TranslationCard({ translation }: TranslationCardProps) {
    const t = useTranslator();
    const { job } = translation;
    const title = titleOf(translation, t);
    const status = statusOf(job);
    const percent = translationPercent(job);
    return (
        <article className={`job job--${status}`} data-testid="manga-translation-job">
            <header className="job__head">
                <h3 className="job__title" title={title}>
                    {title}
                </h3>
                <span className="job__badges">
                    <span className="badge">{t('anime.subtitleJobs.kind.translation')}</span>
                    <span className={`badge badge--${status}`}>{t(STATUS_KEYS[status])}</span>
                </span>
            </header>
            <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-label={t('manga.translate.jobs.progressAria', { title })}>
                <div className="progress__bar" style={{ width: `${String(percent)}%` }} />
            </div>
            <div className="job__meta">
                <span>{formatPercent(percent)}</span>
                {job.pageCount > 0 && <span>{t('manga.jobs.pages', { done: job.pagesDone, total: job.pageCount })}</span>}
                <span>{t('anime.subtitleJobs.into', { language: job.language })}</span>
            </div>
            {job.download !== null && (
                <p className="field__hint" role="status">
                    {t('manga.translate.jobs.downloading', { percent: job.download })}
                </p>
            )}
            {status === 'error' && (
                <p className="field__warning" role="alert">
                    {mangaTranslationFailureText(job.reason ?? '', t)}
                </p>
            )}
            <CardActions job={job} title={title} />
        </article>
    );
}

interface MangaTranslationJobsProps {
    translations: readonly ShownTranslation[];
}

export function MangaTranslationJobs({ translations }: MangaTranslationJobsProps) {
    const t = useTranslator();
    const cancelTranslation = useMangaStore((state) => {
        return state.cancelTranslation;
    });
    const active = translations.filter(({ job }) => {
        return isMangaTranslationActive(job);
    });
    const label = t('anime.subtitleJobs.label', { count: translations.length });
    return (
        <section className="manga__jobs queue" aria-label={label}>
            <div className="queue__toolbar">
                <span className="section-label">{label}</span>
                {active.length > 1 && (
                    <ConfirmButton
                        className="btn btn--small btn--hot"
                        dialog={{
                            title: t('manga.translate.jobs.cancelAllTitle'),
                            message: t('manga.translate.jobs.cancelMessage'),
                            confirmLabel: t('anime.subtitleJobs.cancelAll'),
                            cancelLabel: t('confirm.back')
                        }}
                        onConfirm={() => {
                            active.forEach(({ job }) => {
                                void cancelTranslation(job.chapterId);
                            });
                        }}
                    >
                        {t('anime.subtitleJobs.cancelAll')}
                    </ConfirmButton>
                )}
            </div>
            {translations.map((translation) => {
                return <TranslationCard key={translation.job.chapterId} translation={translation} />;
            })}
        </section>
    );
}
