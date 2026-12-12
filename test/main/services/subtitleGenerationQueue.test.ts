import type { SubtitleGenerateRequest, SubtitleGenerateResponse, SubtitleGenerationJob } from '@shared/anime';
import { SubtitleGenerationQueue, type SubtitleGenerationQueueDependencies } from '@main/services/subtitleGenerationQueue';
import { SubtitleJobQueue } from '@main/services/subtitleJobQueue';

const JAPANESE = (episodeId: number): SubtitleGenerateRequest => {
    return { episodeId, audioLanguage: 'Japanese', language: 'Japanese' };
};

const DONE: SubtitleGenerateResponse = {
    ok: true,
    tracks: [{ id: 'generated-Japanese', label: 'Japanese', kind: 'generated' }],
    generated: { id: 'generated-Japanese', label: 'Japanese', kind: 'generated' }
};

interface Pending {
    request: SubtitleGenerateRequest;
    onProgress: (done: number, total: number, extra?: object) => void;
    signal: AbortSignal;
    finish: (response: SubtitleGenerateResponse) => void;
    fail: (error: unknown) => void;
}

type QueueOptions = Pick<SubtitleGenerationQueueDependencies, 'stopsQueue' | 'keepsFailures'>;

const QUOTA: SubtitleGenerateResponse = { ok: false, reason: 'failed', error: { code: 'QUOTA_EXCEEDED', raw: 'no credit' } };

function stopsOnQuota(response: SubtitleGenerateResponse): boolean {
    return !response.ok && response.reason === 'failed' && response.error.code === 'QUOTA_EXCEEDED';
}

const ACCOUNT_RULES: QueueOptions = { stopsQueue: stopsOnQuota, keepsFailures: true };

function setup(concurrency?: number, options: QueueOptions = {}) {
    const pending: Pending[] = [];
    const updates: SubtitleGenerationJob[] = [];
    const run = vi.fn((request: SubtitleGenerateRequest, onProgress: (done: number, total: number, extra?: object) => void, signal: AbortSignal): Promise<SubtitleGenerateResponse> => {
        return new Promise((resolve, reject) => {
            pending.push({ request, onProgress, signal, finish: resolve, fail: reject });
        });
    });
    const dependencies: SubtitleGenerationQueueDependencies = {
        run,
        onJobUpdate: (job) => {
            updates.push(job);
        },
        concurrency,
        ...options
    };
    return { queue: new SubtitleGenerationQueue(dependencies), pending, updates, run };
}

describe('SubtitleGenerationQueue', () => {
    it('is a queue of jobs, like the one of the translations', () => {
        expect(setup().queue).toBeInstanceOf(SubtitleJobQueue);
        expect(setup().queue.list()).toEqual([]);
    });

    it('queues an episode, starts it and tells each step with the spoken language', async () => {
        const { queue, pending, updates, run } = setup();
        const answer = queue.enqueue(JAPANESE(4));
        expect(run).toHaveBeenCalledTimes(1);
        expect(run.mock.calls[0]?.[0]).toEqual(JAPANESE(4));
        pending[0]?.onProgress(1, 3);
        pending[0]?.finish(DONE);
        expect(await answer).toEqual(DONE);
        expect(queue.list()).toEqual([]);
        expect(updates).toEqual([
            { episodeId: 4, language: 'Japanese', status: 'queued', done: 0, total: 0, reason: null },
            { episodeId: 4, language: 'Japanese', status: 'running', done: 0, total: 0, reason: null },
            { episodeId: 4, language: 'Japanese', status: 'running', done: 1, total: 3, reason: null },
            { episodeId: 4, language: 'Japanese', status: 'done', done: 1, total: 3, reason: null }
        ]);
    });

    it('adds what the job says about itself (the phase, the plan, the bytes) to the job, and keeps it while the numbers change', async () => {
        const { queue, pending, updates } = setup();
        const answer = queue.enqueue(JAPANESE(4));
        pending[0]?.onProgress(0, 1, { phase: 'extracting', plan: 'transcribe' });
        pending[0]?.onProgress(1, 3, { phase: 'sending', plan: 'transcribe', sentBytes: 100, totalBytes: 300 });
        pending[0]?.onProgress(0, 9);
        pending[0]?.finish(DONE);
        await answer;
        expect(updates.slice(2)).toEqual([
            { episodeId: 4, language: 'Japanese', status: 'running', done: 0, total: 1, reason: null, phase: 'extracting', plan: 'transcribe' },
            { episodeId: 4, language: 'Japanese', status: 'running', done: 1, total: 3, reason: null, phase: 'sending', plan: 'transcribe', sentBytes: 100, totalBytes: 300 },
            { episodeId: 4, language: 'Japanese', status: 'running', done: 0, total: 9, reason: null, phase: 'sending', plan: 'transcribe', sentBytes: 100, totalBytes: 300 },
            { episodeId: 4, language: 'Japanese', status: 'done', done: 0, total: 9, reason: null, phase: 'sending', plan: 'transcribe', sentBytes: 100, totalBytes: 300 }
        ]);
    });

    it('does one episode at a time, and starts the next when one ends', async () => {
        const { queue, pending, run } = setup();
        const first = queue.enqueue(JAPANESE(1));
        const second = queue.enqueue(JAPANESE(2));
        expect(run).toHaveBeenCalledTimes(1);
        pending[0]?.finish(DONE);
        await first;
        expect(run).toHaveBeenCalledTimes(2);
        pending[1]?.finish(DONE);
        await second;
        expect(queue.list()).toEqual([]);
    });

    it('says an episode that has a job already is busy', async () => {
        const { queue, run } = setup();
        void queue.enqueue(JAPANESE(1));
        expect(await queue.enqueue({ episodeId: 1, audioLanguage: 'English', language: 'English' })).toEqual({ ok: false, reason: 'busy' });
        expect(run).toHaveBeenCalledTimes(1);
    });

    it.each(['missing', 'no-token', 'no-model', 'no-address', 'no-audio', 'no-speech', 'extract-failed', 'unreadable', 'busy'] as const)('says it failed for "%s", with that reason', async (reason) => {
        const { queue, pending, updates } = setup();
        const answer = queue.enqueue(JAPANESE(1));
        pending[0]?.finish({ ok: false, reason });
        expect(await answer).toEqual({ ok: false, reason });
        expect(updates.at(-1)).toEqual({ episodeId: 1, language: 'Japanese', status: 'error', done: 0, total: 0, reason });
    });

    it('says it failed with what the service said', async () => {
        const { queue, pending, updates } = setup();
        const answer = queue.enqueue(JAPANESE(1));
        pending[0]?.finish({ ok: false, reason: 'failed', error: { code: 'RATE_LIMITED', raw: 'slow' } });
        await answer;
        expect(updates.at(-1)).toEqual({ episodeId: 1, language: 'Japanese', status: 'error', done: 0, total: 0, reason: 'RATE_LIMITED: slow' });
    });

    it('turns what the job throws into a failure', async () => {
        const { queue, pending, updates } = setup();
        const answer = queue.enqueue(JAPANESE(1));
        pending[0]?.fail(new Error('boom'));
        expect(await answer).toEqual({ ok: false, reason: 'failed', error: { code: 'NETWORK', raw: 'boom' } });
        expect(updates.at(-1)?.reason).toBe('NETWORK: boom');
    });

    it('aborts the signal of the one that is running when it is cancelled, and takes the one that is waiting out of the line', async () => {
        const { queue, pending, updates, run } = setup();
        const first = queue.enqueue(JAPANESE(1));
        const second = queue.enqueue(JAPANESE(2));
        queue.cancel(2);
        expect(await second).toEqual({ ok: false, reason: 'cancelled' });
        expect(updates.at(-1)).toEqual({ episodeId: 2, language: 'Japanese', status: 'cancelled', done: 0, total: 0, reason: 'cancelled' });
        queue.cancel(1);
        expect(pending[0]?.signal.aborted).toBe(true);
        pending[0]?.finish({ ok: false, reason: 'cancelled' });
        expect(await first).toEqual({ ok: false, reason: 'cancelled' });
        expect(run).toHaveBeenCalledTimes(1);
    });

    it('cancels all of them when the episode is null', async () => {
        const { queue, pending } = setup();
        const first = queue.enqueue(JAPANESE(1));
        const second = queue.enqueue(JAPANESE(2));
        queue.cancel(null);
        expect(pending[0]?.signal.aborted).toBe(true);
        expect(await second).toEqual({ ok: false, reason: 'cancelled' });
        pending[0]?.finish({ ok: false, reason: 'cancelled' });
        expect(await first).toEqual({ ok: false, reason: 'cancelled' });
        expect(queue.list()).toEqual([]);
    });

    it('does as many at once as the concurrency says', () => {
        const { queue, run } = setup(2);
        void queue.enqueue(JAPANESE(1));
        void queue.enqueue(JAPANESE(2));
        void queue.enqueue(JAPANESE(3));
        expect(run).toHaveBeenCalledTimes(2);
    });

    it('says whether an episode has a job that waits, runs or is paused', async () => {
        const { queue, pending } = setup();
        expect(queue.has(1)).toBe(false);
        const first = queue.enqueue(JAPANESE(1));
        void queue.enqueue(JAPANESE(2));
        expect(queue.has(1)).toBe(true);
        expect(queue.has(2)).toBe(true);
        pending[0]?.finish(DONE);
        await first;
        expect(queue.has(1)).toBe(false);
    });

    it('neither keeps the failures nor pauses the line unless it is told to', async () => {
        const { queue, pending, run } = setup();
        const first = queue.enqueue(JAPANESE(1));
        void queue.enqueue(JAPANESE(2));
        pending[0]?.finish(QUOTA);
        await first;
        expect(run).toHaveBeenCalledTimes(2);
        expect(queue.list()).toEqual([{ episodeId: 2, language: 'Japanese', status: 'running', done: 0, total: 0, reason: null }]);
        expect(queue.retry(1)).toBeNull();
    });
});

describe('SubtitleGenerationQueue when the account is refused', () => {
    it('pauses every episode that waits, keeps the failure, and starts nothing else', async () => {
        const { queue, pending, updates, run } = setup(undefined, ACCOUNT_RULES);
        const first = queue.enqueue(JAPANESE(1));
        void queue.enqueue(JAPANESE(2));
        void queue.enqueue(JAPANESE(3));
        pending[0]?.finish(QUOTA);
        expect(await first).toEqual(QUOTA);

        expect(run).toHaveBeenCalledTimes(1);
        expect(updates.slice(-3)).toEqual([
            { episodeId: 1, language: 'Japanese', status: 'error', done: 0, total: 0, reason: 'QUOTA_EXCEEDED: no credit' },
            { episodeId: 2, language: 'Japanese', status: 'paused', done: 0, total: 0, reason: null },
            { episodeId: 3, language: 'Japanese', status: 'paused', done: 0, total: 0, reason: null }
        ]);
        expect(queue.list()).toEqual([
            { episodeId: 2, language: 'Japanese', status: 'paused', done: 0, total: 0, reason: null },
            { episodeId: 3, language: 'Japanese', status: 'paused', done: 0, total: 0, reason: null },
            { episodeId: 1, language: 'Japanese', status: 'error', done: 0, total: 0, reason: 'QUOTA_EXCEEDED: no credit' }
        ]);
        expect(queue.has(2)).toBe(true);
        expect(queue.has(1)).toBe(false);
    });

    it('keeps a failure that does not stop the line, and goes on with the next episode', async () => {
        const { queue, pending, run } = setup(undefined, ACCOUNT_RULES);
        const first = queue.enqueue(JAPANESE(1));
        void queue.enqueue(JAPANESE(2));
        pending[0]?.finish({ ok: false, reason: 'no-audio' });
        await first;
        expect(run).toHaveBeenCalledTimes(2);
        expect(queue.list()).toEqual([
            { episodeId: 2, language: 'Japanese', status: 'running', done: 0, total: 0, reason: null },
            { episodeId: 1, language: 'Japanese', status: 'error', done: 0, total: 0, reason: 'no-audio' }
        ]);
    });

    it('keeps neither a cancelled job nor one that ended well', async () => {
        const { queue, pending } = setup(undefined, ACCOUNT_RULES);
        const first = queue.enqueue(JAPANESE(1));
        const second = queue.enqueue(JAPANESE(2));
        queue.cancel(2);
        await second;
        pending[0]?.finish(DONE);
        await first;
        expect(queue.list()).toEqual([]);
    });

    it('continues one paused episode, which starts once nothing runs, and leaves the others paused', async () => {
        const { queue, pending, updates, run } = setup(undefined, ACCOUNT_RULES);
        const first = queue.enqueue(JAPANESE(1));
        const second = queue.enqueue(JAPANESE(2));
        void queue.enqueue(JAPANESE(3));
        pending[0]?.finish(QUOTA);
        await first;

        queue.resume(2);
        expect(updates.slice(-2)).toEqual([
            { episodeId: 2, language: 'Japanese', status: 'queued', done: 0, total: 0, reason: null },
            { episodeId: 2, language: 'Japanese', status: 'running', done: 0, total: 0, reason: null }
        ]);
        expect(run).toHaveBeenCalledTimes(2);
        expect(run.mock.calls[1]?.[0]).toEqual(JAPANESE(2));
        pending[1]?.finish(DONE);
        expect(await second).toEqual(DONE);
        expect(run).toHaveBeenCalledTimes(2);
        expect(queue.list()).toEqual([
            { episodeId: 3, language: 'Japanese', status: 'paused', done: 0, total: 0, reason: null },
            { episodeId: 1, language: 'Japanese', status: 'error', done: 0, total: 0, reason: 'QUOTA_EXCEEDED: no credit' }
        ]);
    });

    it('continues every paused episode in the order they were queued', async () => {
        const { queue, pending, run } = setup(undefined, ACCOUNT_RULES);
        const first = queue.enqueue(JAPANESE(1));
        const second = queue.enqueue(JAPANESE(2));
        void queue.enqueue(JAPANESE(3));
        pending[0]?.finish(QUOTA);
        await first;

        queue.resume(null);
        expect(run).toHaveBeenCalledTimes(2);
        expect(run.mock.calls[1]?.[0]).toEqual(JAPANESE(2));
        expect(queue.list()[1]).toEqual({ episodeId: 3, language: 'Japanese', status: 'queued', done: 0, total: 0, reason: null });
        pending[1]?.finish(DONE);
        await second;
        expect(run).toHaveBeenCalledTimes(3);
        expect(run.mock.calls[2]?.[0]).toEqual(JAPANESE(3));
    });

    it('continues nothing for an episode that is not paused or not in the queue', async () => {
        const { queue, updates, run } = setup(undefined, ACCOUNT_RULES);
        void queue.enqueue(JAPANESE(1));
        void queue.enqueue(JAPANESE(2));
        const before = updates.length;
        queue.resume(1);
        queue.resume(2);
        queue.resume(9);
        expect(updates).toHaveLength(before);
        expect(run).toHaveBeenCalledTimes(1);
    });

    it('cancels a paused episode, which ends without having run', async () => {
        const { queue, pending, updates, run } = setup(undefined, ACCOUNT_RULES);
        const first = queue.enqueue(JAPANESE(1));
        const second = queue.enqueue(JAPANESE(2));
        pending[0]?.finish(QUOTA);
        await first;

        queue.cancel(2);
        expect(await second).toEqual({ ok: false, reason: 'cancelled' });
        expect(updates.at(-1)).toEqual({ episodeId: 2, language: 'Japanese', status: 'cancelled', done: 0, total: 0, reason: 'cancelled' });
        expect(queue.has(2)).toBe(false);
        queue.resume(null);
        expect(run).toHaveBeenCalledTimes(1);
    });

    it('cancels the paused episodes too when every episode is cancelled', async () => {
        const { queue, pending } = setup(undefined, ACCOUNT_RULES);
        const first = queue.enqueue(JAPANESE(1));
        const second = queue.enqueue(JAPANESE(2));
        const third = queue.enqueue(JAPANESE(3));
        pending[0]?.finish(QUOTA);
        await first;
        queue.cancel(null);
        expect(await second).toEqual({ ok: false, reason: 'cancelled' });
        expect(await third).toEqual({ ok: false, reason: 'cancelled' });
        expect(queue.list()).toEqual([{ episodeId: 1, language: 'Japanese', status: 'error', done: 0, total: 0, reason: 'QUOTA_EXCEEDED: no credit' }]);
    });

    it('tries a failed episode again with the same request, and forgets the failure', async () => {
        const { queue, pending, updates, run } = setup(undefined, ACCOUNT_RULES);
        const first = queue.enqueue({ episodeId: 1, audioLanguage: 'Korean', language: 'Spanish' });
        pending[0]?.finish(QUOTA);
        await first;

        const again = queue.retry(1);
        expect(again).not.toBeNull();
        expect(run).toHaveBeenCalledTimes(2);
        expect(run.mock.calls[1]?.[0]).toEqual({ episodeId: 1, audioLanguage: 'Korean', language: 'Spanish' });
        expect(updates.slice(-2)).toEqual([
            { episodeId: 1, language: 'Spanish', status: 'queued', done: 0, total: 0, reason: null },
            { episodeId: 1, language: 'Spanish', status: 'running', done: 0, total: 0, reason: null }
        ]);
        expect(queue.list()).toEqual([{ episodeId: 1, language: 'Spanish', status: 'running', done: 0, total: 0, reason: null }]);
        pending[1]?.finish(DONE);
        expect(await again).toEqual(DONE);
        expect(queue.list()).toEqual([]);
    });

    it('tries nothing again for an episode without a failure', () => {
        const { queue, run } = setup(undefined, ACCOUNT_RULES);
        expect(queue.retry(1)).toBeNull();
        expect(run).not.toHaveBeenCalled();
    });

    it('forgets the failure when the episode is queued again by another request', async () => {
        const { queue, pending } = setup(undefined, ACCOUNT_RULES);
        const first = queue.enqueue(JAPANESE(1));
        pending[0]?.finish({ ok: false, reason: 'no-audio' });
        await first;
        void queue.enqueue({ episodeId: 1, audioLanguage: 'English', language: 'English' });
        expect(queue.list()).toEqual([{ episodeId: 1, language: 'English', status: 'running', done: 0, total: 0, reason: null }]);
        expect(queue.retry(1)).toBeNull();
    });

    it('forgets a failure that is dismissed, telling it as withdrawn, and nothing else', async () => {
        const { queue, pending, updates } = setup(undefined, ACCOUNT_RULES);
        const first = queue.enqueue(JAPANESE(1));
        void queue.enqueue(JAPANESE(2));
        pending[0]?.finish(QUOTA);
        await first;
        const before = updates.length;
        queue.dismiss(1);
        queue.dismiss(2);
        queue.dismiss(9);
        expect(updates.slice(before)).toEqual([{ episodeId: 1, language: 'Japanese', status: 'cancelled', done: 0, total: 0, reason: 'cancelled' }]);
        expect(queue.list()).toEqual([{ episodeId: 2, language: 'Japanese', status: 'paused', done: 0, total: 0, reason: null }]);
        expect(queue.retry(1)).toBeNull();
    });

    it('pauses the line without keeping the failure when it is told to stop but not to keep failures', async () => {
        const { queue, pending, run } = setup(undefined, { stopsQueue: stopsOnQuota });
        const first = queue.enqueue(JAPANESE(1));
        void queue.enqueue(JAPANESE(2));
        pending[0]?.finish(QUOTA);
        await first;
        expect(run).toHaveBeenCalledTimes(1);
        expect(queue.list()).toEqual([{ episodeId: 2, language: 'Japanese', status: 'paused', done: 0, total: 0, reason: null }]);
        expect(queue.retry(1)).toBeNull();
    });

    it('forgets every job of the episodes given: the ones that wait or are paused are cancelled, the running one is aborted, the failures are withdrawn', async () => {
        const { queue, pending, updates } = setup(2, ACCOUNT_RULES);
        const failing = queue.enqueue(JAPANESE(1));
        const running = queue.enqueue(JAPANESE(2));
        const paused = queue.enqueue(JAPANESE(3));
        void queue.enqueue(JAPANESE(4));
        pending[0]?.finish(QUOTA);
        await failing;

        queue.forget([1, 2, 3, 9]);

        expect(pending[1]?.signal.aborted).toBe(true);
        expect(await paused).toEqual({ ok: false, reason: 'cancelled' });
        pending[1]?.finish({ ok: false, reason: 'cancelled' });
        expect(await running).toEqual({ ok: false, reason: 'cancelled' });
        expect(queue.list()).toEqual([{ episodeId: 4, language: 'Japanese', status: 'paused', done: 0, total: 0, reason: null }]);
        expect(updates).toContainEqual({ episodeId: 1, language: 'Japanese', status: 'cancelled', done: 0, total: 0, reason: 'cancelled' });
        expect(updates).toContainEqual({ episodeId: 3, language: 'Japanese', status: 'cancelled', done: 0, total: 0, reason: 'cancelled' });
    });

    it('lets the other episodes that run at the same time end by themselves', async () => {
        const { queue, pending, run } = setup(2, ACCOUNT_RULES);
        const first = queue.enqueue(JAPANESE(1));
        const second = queue.enqueue(JAPANESE(2));
        void queue.enqueue(JAPANESE(3));
        pending[0]?.finish(QUOTA);
        await first;
        expect(pending[1]?.signal.aborted).toBe(false);
        pending[1]?.finish(DONE);
        expect(await second).toEqual(DONE);
        expect(run).toHaveBeenCalledTimes(2);
        expect(queue.list()[0]).toEqual({ episodeId: 3, language: 'Japanese', status: 'paused', done: 0, total: 0, reason: null });
    });
});
