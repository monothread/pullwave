import type { TranslationLanguage } from '@shared/anime';
import type { MangaTranslateOutcome, MangaTranslationJob } from '@shared/mangaTranslation';
import { MangaTranslationQueue } from '@main/services/manga/mangaTranslationQueue';
import type { ChapterTranslationRequest, TranslationProgress } from '@main/services/manga/mangaTranslator';

const LANGUAGE: TranslationLanguage = 'Spanish';

interface Run {
    request: ChapterTranslationRequest;
    onProgress: TranslationProgress;
    signal: AbortSignal;
    finish: (outcome: MangaTranslateOutcome) => void;
}

function setup() {
    const runs: Run[] = [];
    const updates: MangaTranslationJob[] = [];
    const onIdle = vi.fn();
    const queue = new MangaTranslationQueue({
        translate: (request, onProgress, signal) => {
            return new Promise((finish) => {
                runs.push({ request, onProgress, signal, finish });
            });
        },
        onJobUpdate: (job) => {
            updates.push(job);
        },
        onIdle
    });
    return { queue, runs, updates, onIdle };
}

function job(chapterId: number, patch: Partial<MangaTranslationJob>): MangaTranslationJob {
    return { chapterId, language: LANGUAGE, status: 'queued', pagesDone: 0, pageCount: 0, kept: 0, download: null, reason: null, ...patch };
}

describe('MangaTranslationQueue', () => {
    it('translates one chapter at a time, and says when there is nothing left', async () => {
        const { queue, runs, updates, onIdle } = setup();
        queue.start({ chapterId: 1, language: LANGUAGE, again: false });
        queue.start({ chapterId: 2, language: LANGUAGE, again: false });
        expect(runs).toHaveLength(1);
        expect(runs[0]).toMatchObject({ request: { chapterId: 1, language: LANGUAGE, again: false } });
        expect(queue.list()).toEqual([job(1, { status: 'running' }), job(2, {})]);
        expect(queue.has(2)).toBe(true);
        runs[0]?.onProgress(1, 9, { kept: 2 });
        expect(updates.at(-1)).toEqual(job(1, { status: 'running', pagesDone: 1, pageCount: 9, kept: 2 }));
        runs[0]?.finish({ ok: true });
        await vi.waitFor(() => {
            expect(runs).toHaveLength(2);
        });
        expect(updates).toContainEqual(job(1, { status: 'done', pagesDone: 1, pageCount: 9, kept: 2 }));
        expect(onIdle).not.toHaveBeenCalled();
        runs[1]?.finish({ ok: false, reason: 'failed', error: { code: 'INVALID_TOKEN', raw: 'no' } });
        await vi.waitFor(() => {
            expect(onIdle).toHaveBeenCalledTimes(1);
        });
        expect(updates.at(-1)).toEqual(job(2, { status: 'error', reason: 'INVALID_TOKEN: no' }));
        expect(queue.list()).toEqual([]);
    });

    it('gives the reason of a failure that did not come from the model', async () => {
        const { queue, runs, updates } = setup();
        queue.start({ chapterId: 1, language: LANGUAGE, again: false });
        runs[0]?.finish({ ok: false, reason: 'disk' });
        await vi.waitFor(() => {
            expect(updates.at(-1)).toEqual(job(1, { status: 'error', reason: 'disk' }));
        });
    });

    it('cancels the one that waits at once, and tells the one that runs to stop', async () => {
        const { queue, runs, updates } = setup();
        queue.start({ chapterId: 1, language: LANGUAGE, again: false });
        queue.start({ chapterId: 2, language: LANGUAGE, again: false });
        queue.cancel(2);
        expect(updates.at(-1)).toEqual(job(2, { status: 'cancelled', reason: 'cancelled' }));
        queue.cancel(null);
        expect(runs[0]?.signal.aborted).toBe(true);
        runs[0]?.finish({ ok: false, reason: 'cancelled' });
        await vi.waitFor(() => {
            expect(updates.at(-1)).toEqual(job(1, { status: 'cancelled', reason: 'cancelled' }));
        });
        expect(runs).toHaveLength(1);
    });

    it('passes on that a chapter is to be translated again', () => {
        const { queue, runs } = setup();
        queue.start({ chapterId: 1, language: LANGUAGE, again: true });
        expect(runs[0]?.request).toEqual({ chapterId: 1, language: LANGUAGE, again: true });
    });

    it('tells how much of a model was downloaded, on the chapter that runs only, and once for each step', () => {
        const { queue, updates } = setup();
        queue.start({ chapterId: 1, language: LANGUAGE, again: false });
        queue.start({ chapterId: 2, language: LANGUAGE, again: false });
        updates.length = 0;
        queue.showDownload(null);
        queue.showDownload(12);
        queue.showDownload(12);
        expect(updates).toEqual([job(1, { status: 'running', download: 12 })]);
        expect(queue.list()).toEqual([job(1, { status: 'running', download: 12 }), job(2, {})]);
        queue.showDownload(null);
        expect(updates.at(-1)).toEqual(job(1, { status: 'running' }));
    });
});
