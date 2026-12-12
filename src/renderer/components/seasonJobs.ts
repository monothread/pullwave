import type { SubtitleTranslationStatus } from '@shared/anime';

interface SeasonJob {
    status: SubtitleTranslationStatus;
}

export interface SeasonJobs<Job extends SeasonJob> {
    active: boolean;
    finished: Job[];
    failedCount: number;
}

export function seasonJobsOf<Job extends SeasonJob>(episodeIds: readonly number[], updates: Readonly<Record<number, Job>>, isActive: (job: Job) => boolean): SeasonJobs<Job> {
    const jobs: SeasonJobs<Job> = { active: false, finished: [], failedCount: 0 };
    episodeIds.forEach((episodeId) => {
        const job = updates[episodeId];
        if (job === undefined) {
            return;
        }
        if (isActive(job)) {
            jobs.active = true;
            return;
        }
        jobs.finished.push(job);
        if (job.status === 'error') {
            jobs.failedCount += 1;
        }
    });
    return jobs;
}
