import type { SubtitleTranslationStatus } from '@shared/anime';
import type { LlmError } from '@shared/llm';

export type SubtitleJobProgress = (done: number, total: number, extra?: object) => void;

export interface SubtitleJobRequest {
    episodeId: number;
    language: string;
}

export type SubtitleJobResponse = { ok: true } | { ok: false; reason: string; error?: LlmError };

export interface SubtitleJob<Language extends string> {
    episodeId: number;
    language: Language;
    status: SubtitleTranslationStatus;
    done: number;
    total: number;
    reason: string | null;
}

export interface SubtitleJobQueueDependencies<Request extends SubtitleJobRequest, Response extends SubtitleJobResponse> {
    run: (request: Request, onProgress: SubtitleJobProgress, signal: AbortSignal) => Promise<Response>;
    onJobUpdate: (job: SubtitleJob<Request['language']>) => void;
    concurrency?: number;
    stopsQueue?: (response: Response) => boolean;
    keepsFailures?: boolean;
}

interface Entry<Request extends SubtitleJobRequest, Response extends SubtitleJobResponse> {
    request: Request;
    job: SubtitleJob<Request['language']>;
    controller: AbortController;
    resolve: (response: Response) => void;
}

interface Failure<Request extends SubtitleJobRequest> {
    request: Request;
    job: SubtitleJob<Request['language']>;
}

function reasonOf(response: SubtitleJobResponse): string | null {
    if (response.ok) {
        return null;
    }
    return response.reason === 'failed' && response.error ? `${response.error.code}: ${response.error.raw}` : response.reason;
}

function statusOf(response: SubtitleJobResponse): SubtitleTranslationStatus {
    if (response.ok) {
        return 'done';
    }
    if (response.reason === 'exists') {
        return 'skipped';
    }
    return response.reason === 'cancelled' ? 'cancelled' : 'error';
}

export class SubtitleJobQueue<Request extends SubtitleJobRequest, Response extends SubtitleJobResponse> {
    private readonly entries = new Map<number, Entry<Request, Response>>();
    private readonly failures = new Map<number, Failure<Request>>();
    private readonly waiting: number[] = [];
    private running = 0;

    constructor(private readonly deps: SubtitleJobQueueDependencies<Request, Response>) {}

    list(): Array<SubtitleJob<Request['language']>> {
        const jobs: Array<SubtitleJob<Request['language']>> = [];
        this.entries.forEach((entry) => {
            jobs.push(entry.job);
        });
        this.failures.forEach((failure) => {
            jobs.push(failure.job);
        });
        return jobs;
    }

    has(episodeId: number): boolean {
        return this.entries.has(episodeId);
    }

    enqueue(request: Request): Promise<Response> {
        if (this.entries.has(request.episodeId)) {
            return Promise.resolve({ ok: false, reason: 'busy' } as Response);
        }
        this.failures.delete(request.episodeId);
        return new Promise((resolve) => {
            const job: SubtitleJob<Request['language']> = { episodeId: request.episodeId, language: request.language, status: 'queued', done: 0, total: 0, reason: null };
            this.entries.set(request.episodeId, { request, job, controller: new AbortController(), resolve });
            this.waiting.push(request.episodeId);
            this.deps.onJobUpdate(job);
            this.pump();
        });
    }

    cancel(episodeId: number | null): void {
        const ids = episodeId === null ? [...this.entries.keys()] : [episodeId];
        ids.forEach((id) => {
            const entry = this.entries.get(id);
            if (!entry) {
                return;
            }
            entry.controller.abort();
            if (entry.job.status === 'running') {
                return;
            }
            const position = this.waiting.indexOf(id);
            if (position !== -1) {
                this.waiting.splice(position, 1);
            }
            this.finish(entry, { ok: false, reason: 'cancelled' } as Response);
        });
    }

    resume(episodeId: number | null): void {
        const ids = episodeId === null ? [...this.entries.keys()] : [episodeId];
        ids.forEach((id) => {
            const entry = this.entries.get(id);
            if (entry?.job.status !== 'paused') {
                return;
            }
            this.waiting.push(id);
            this.update(entry, { status: 'queued' });
        });
        this.pump();
    }

    retry(episodeId: number): Promise<Response> | null {
        const failure = this.failures.get(episodeId);
        if (failure === undefined) {
            return null;
        }
        return this.enqueue(failure.request);
    }

    dismiss(episodeId: number): void {
        const failure = this.failures.get(episodeId);
        if (failure === undefined) {
            return;
        }
        this.failures.delete(episodeId);
        this.deps.onJobUpdate({ ...failure.job, status: 'cancelled', reason: 'cancelled' });
    }

    forget(episodeIds: readonly number[]): void {
        episodeIds.forEach((episodeId) => {
            this.cancel(episodeId);
            this.dismiss(episodeId);
        });
    }

    private pauseWaiting(): void {
        this.waiting.splice(0).forEach((id) => {
            this.update(this.entries.get(id) as Entry<Request, Response>, { status: 'paused' });
        });
    }

    private pump(): void {
        const limit = this.deps.concurrency ?? 1;
        while (this.running < limit && this.waiting.length > 0) {
            const id = this.waiting.shift() as number;
            const entry = this.entries.get(id) as Entry<Request, Response>;
            this.running += 1;
            void this.start(entry);
        }
    }

    private async start(entry: Entry<Request, Response>): Promise<void> {
        this.update(entry, { status: 'running' });
        let response: Response;
        try {
            response = await this.deps.run(
                entry.request,
                (done, total, extra) => {
                    this.update(entry, { done, total, ...extra });
                },
                entry.controller.signal
            );
        } catch (error) {
            response = { ok: false, reason: 'failed', error: { code: 'NETWORK', raw: error instanceof Error ? error.message : String(error) } } as Response;
        }
        this.running -= 1;
        this.finish(entry, response);
        this.pump();
    }

    private update(entry: Entry<Request, Response>, change: Partial<SubtitleJob<Request['language']>>): void {
        entry.job = { ...entry.job, ...change };
        this.deps.onJobUpdate(entry.job);
    }

    private finish(entry: Entry<Request, Response>, response: Response): void {
        this.entries.delete(entry.request.episodeId);
        this.update(entry, { status: statusOf(response), reason: reasonOf(response) });
        if (entry.job.status === 'error') {
            this.keepFailure(entry);
            if (this.deps.stopsQueue?.(response) === true) {
                this.pauseWaiting();
            }
        }
        entry.resolve(response);
    }

    private keepFailure(entry: Entry<Request, Response>): void {
        if (this.deps.keepsFailures === true) {
            this.failures.set(entry.request.episodeId, { request: entry.request, job: entry.job });
        }
    }
}
