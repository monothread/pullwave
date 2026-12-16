import { translationPercent, type MangaTranslationJob } from '@shared/mangaTranslation';
import { useTranslator } from '../i18n/useTranslator';

interface ChapterTranslationProgressProps {
    job: MangaTranslationJob;
    label: string;
}

export function ChapterTranslationProgress({ job, label }: ChapterTranslationProgressProps) {
    const t = useTranslator();
    const percent = translationPercent(job);
    const pages = job.pageCount === 0 ? t('anime.subtitleJobs.status.queued') : t('manga.jobs.pages', { done: job.pagesDone, total: job.pageCount });
    return (
        <span
            className="btn btn--small translation-card"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
            aria-valuetext={pages}
            aria-label={t('manga.translate.jobs.progressAria', { title: label })}
        >
            <span className="translation-card__bar" style={{ width: `${String(percent)}%` }} />
            <span className="translation-card__pages">{pages}</span>
        </span>
    );
}
