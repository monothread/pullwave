import type { SubtitleTranslationJob } from '@shared/anime';
import { seasonJobsOf } from '@renderer/components/seasonJobs';

function job(episodeId: number, status: SubtitleTranslationJob['status']): SubtitleTranslationJob {
    return { episodeId, language: 'German', status, done: 0, total: 0, reason: null };
}

function isRunning(item: SubtitleTranslationJob): boolean {
    return item.status === 'running' || item.status === 'queued';
}

describe('seasonJobsOf', () => {
    it('is idle, with nothing ended, when no episode of the season has a job', () => {
        expect(seasonJobsOf([1, 2], { 9: job(9, 'running') }, isRunning)).toEqual({ active: false, finished: [], failedCount: 0 });
        expect(seasonJobsOf([], { 1: job(1, 'running') }, isRunning)).toEqual({ active: false, finished: [], failedCount: 0 });
    });

    it('goes on when any episode of the season has a job the check takes as going on', () => {
        expect(seasonJobsOf([1, 2], { 1: job(1, 'done'), 2: job(2, 'queued') }, isRunning)).toEqual({ active: true, finished: [job(1, 'done')], failedCount: 0 });
    });

    it('lists the jobs that ended in the order of the episodes, and counts the ones that failed', () => {
        const updates = { 1: job(1, 'error'), 2: job(2, 'skipped'), 3: job(3, 'error'), 4: job(4, 'cancelled') };
        expect(seasonJobsOf([4, 3, 2, 1], updates, isRunning)).toEqual({
            active: false,
            finished: [job(4, 'cancelled'), job(3, 'error'), job(2, 'skipped'), job(1, 'error')],
            failedCount: 2
        });
    });

    it('asks the check about each job of the season and only those', () => {
        const check = vi.fn(isRunning);
        seasonJobsOf([1, 2], { 1: job(1, 'paused'), 2: job(2, 'done'), 3: job(3, 'running') }, check);
        expect(check.mock.calls).toEqual([[job(1, 'paused')], [job(2, 'done')]]);
    });
});
