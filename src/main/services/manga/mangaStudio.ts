import type { LetteredPage, Lettering, PageAnalysis, StudioJob, StudioReply, StudioTask, StudioValue } from '@shared/mangaStudio';
import type { LoadModel } from './mangaModels';

export const STUDIO_TASK_TIMEOUT_MS = 180_000;
export const RESTORE_TIMEOUT_MS = 900_000;
const CLOSED_MESSAGE = 'The page editor was closed';

export interface StudioWindow {
    send: (task: StudioTask) => void;
    close: () => void;
}

export interface StudioWindowEvents {
    onReply: (reply: StudioReply) => void;
    onGone: (reason: string) => void;
}

export type OpenStudioWindow = (events: StudioWindowEvents) => Promise<StudioWindow>;

export interface MangaStudioDependencies {
    openWindow: OpenStudioWindow;
    loadDetector: LoadModel;
    loadRestorer: LoadModel;
    timeoutMs?: number;
}

export class StudioError extends Error {}

function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
    return new Promise((resolve, reject) => {
        const handleAbort = (): void => {
            reject(signal.reason as StudioError);
        };
        signal.addEventListener('abort', handleAbort, { once: true });
        work.then(resolve, reject).finally(() => {
            signal.removeEventListener('abort', handleAbort);
        });
    });
}

interface PendingTask {
    resolve: (value: StudioValue) => void;
    reject: (error: StudioError) => void;
    timer: ReturnType<typeof setTimeout>;
}

export class MangaStudio {
    private opening: Promise<StudioWindow> | null = null;
    private restorer: Promise<StudioValue> | null = null;
    private readonly pending = new Map<number, PendingTask>();
    private lastId = 0;
    private session = new AbortController();

    constructor(private readonly deps: MangaStudioDependencies) {}

    async analyze(image: Uint8Array, overArt: boolean): Promise<PageAnalysis> {
        return (await this.run({ kind: 'analyze', image, overArt })) as PageAnalysis;
    }

    async letter(image: Uint8Array, letterings: Lettering[]): Promise<LetteredPage> {
        const needsRestorer = letterings.some(({ region }) => {
            return region.overArt;
        });
        if (needsRestorer) {
            await this.prepareRestorer();
        }
        return (await this.run({ kind: 'letter', image, letterings }, needsRestorer ? RESTORE_TIMEOUT_MS : undefined)) as LetteredPage;
    }

    close(reason = CLOSED_MESSAGE): void {
        const opening = this.opening;
        this.opening = null;
        this.restorer = null;
        this.session.abort(new StudioError(reason));
        this.session = new AbortController();
        this.failPending(reason);
        opening?.then(
            (window) => {
                window.close();
            },
            () => {
                return undefined;
            }
        );
    }

    private async prepareRestorer(): Promise<void> {
        const { signal } = this.session;
        this.restorer ??= this.deps.loadRestorer(signal).then((restorer) => {
            signal.throwIfAborted();
            return this.run({ kind: 'load-restorer', restorer });
        });
        const loading = this.restorer;
        try {
            await untilAborted(loading, signal);
        } catch (error) {
            if (this.restorer === loading) {
                this.restorer = null;
            }
            throw error;
        }
    }

    private async run(job: StudioJob, timeoutMs?: number): Promise<StudioValue> {
        this.opening ??= this.open();
        const opening = this.opening;
        try {
            const window = await untilAborted(opening, this.session.signal);
            return await this.ask(window, job, timeoutMs);
        } catch (error) {
            if (this.opening === opening && !(error instanceof StudioError)) {
                this.opening = null;
            }
            throw error;
        }
    }

    private async open(): Promise<StudioWindow> {
        const { session } = this;
        const detector = await this.deps.loadDetector(session.signal);
        session.signal.throwIfAborted();
        let isInUse = true;
        const window = await this.deps.openWindow({
            onReply: (reply) => {
                this.settle(reply);
            },
            onGone: (reason) => {
                if (isInUse && this.session === session) {
                    this.close(reason);
                }
            }
        });
        try {
            await this.ask(window, { kind: 'load', detector });
            return window;
        } catch (error) {
            isInUse = false;
            window.close();
            throw new Error(error instanceof Error ? error.message : String(error), { cause: error });
        }
    }

    private ask(window: StudioWindow, job: StudioJob, timeoutMs = this.deps.timeoutMs ?? STUDIO_TASK_TIMEOUT_MS): Promise<StudioValue> {
        this.lastId += 1;
        const id = this.lastId;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.close('The page editor took too long to answer');
            }, timeoutMs);
            this.pending.set(id, { resolve, reject, timer });
            window.send({ ...job, id });
        });
    }

    private settle(reply: StudioReply): void {
        const task = this.pending.get(reply.id);
        if (task === undefined) {
            return;
        }
        this.pending.delete(reply.id);
        clearTimeout(task.timer);
        if (reply.ok) {
            task.resolve(reply.value);
        } else {
            task.reject(new StudioError(reply.message));
        }
    }

    private failPending(reason: string): void {
        this.pending.forEach((task) => {
            clearTimeout(task.timer);
            task.reject(new StudioError(reason));
        });
        this.pending.clear();
    }
}
