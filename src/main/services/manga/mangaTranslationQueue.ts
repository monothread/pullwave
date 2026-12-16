import type { TranslationLanguage } from '@shared/anime';
import type { MangaTranslateOutcome, MangaTranslationJob, MangaTranslationStatus } from '@shared/mangaTranslation';
import { SubtitleJobQueue, type SubtitleJob } from '../subtitleJobQueue';
import type { ChapterTranslationRequest, TranslationProgress } from './mangaTranslator';

interface ChapterRequest {
    episodeId: number;
    language: TranslationLanguage;
    again: boolean;
}

type ChapterJob = SubtitleJob<TranslationLanguage> & { kept?: number };

export interface MangaTranslationQueueDependencies {
    translate: (request: ChapterTranslationRequest, onProgress: TranslationProgress, signal: AbortSignal) => Promise<MangaTranslateOutcome>;
    onJobUpdate: (job: MangaTranslationJob) => void;
    onIdle: () => void;
}

const STATUS_OF: Record<SubtitleJob<TranslationLanguage>['status'], MangaTranslationStatus> = {
    queued: 'queued',
    paused: 'queued',
    running: 'running',
    done: 'done',
    skipped: 'done',
    error: 'error',
    cancelled: 'cancelled'
};

function present({ episodeId, language, status, done, total, reason, kept }: ChapterJob, download: number | null): MangaTranslationJob {
    return { chapterId: episodeId, language, status: STATUS_OF[status], pagesDone: done, pageCount: total, kept: kept ?? 0, download: status === 'running' ? download : null, reason };
}

export class MangaTranslationQueue {
    private readonly jobs: SubtitleJobQueue<ChapterRequest, MangaTranslateOutcome>;

    private download: number | null = null;

    constructor(private readonly deps: MangaTranslationQueueDependencies) {
        this.jobs = new SubtitleJobQueue<ChapterRequest, MangaTranslateOutcome>({
            run: (request, onProgress, signal) => {
                return deps.translate({ chapterId: request.episodeId, language: request.language, again: request.again }, onProgress, signal);
            },
            onJobUpdate: (job) => {
                deps.onJobUpdate(present(job, this.download));
                if (this.jobs.list().length === 0) {
                    deps.onIdle();
                }
            }
        });
    }

    list(): MangaTranslationJob[] {
        return this.jobs.list().map((job) => {
            return present(job, this.download);
        });
    }

    has(chapterId: number): boolean {
        return this.jobs.has(chapterId);
    }

    start({ chapterId, language, again }: ChapterTranslationRequest): void {
        void this.jobs.enqueue({ episodeId: chapterId, language, again });
    }

    showDownload(percent: number | null): void {
        if (percent === this.download) {
            return;
        }
        this.download = percent;
        this.list().forEach((job) => {
            if (job.status === 'running') {
                this.deps.onJobUpdate(job);
            }
        });
    }

    cancel(chapterId: number | null): void {
        this.jobs.cancel(chapterId);
    }
}
