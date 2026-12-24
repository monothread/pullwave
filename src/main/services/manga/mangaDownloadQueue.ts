import { hasChapterFile, MANGA_AUTO_RETRY_INTERVAL_MS, MANGA_AUTO_RETRY_MAX_ATTEMPTS } from '@shared/manga';
import type { LibraryManga, MangaAutoRetry, MangaChapterRecord, MangaDownloadRequest, MangaError, MangaJob, MangaOutputFormat, MangaRecord } from '@shared/manga';
import type { ChapterDownloadHandle, ChapterDownloadOptions, ChapterDownloadResult } from './mangaChapterDownloader';
import type { ChapterAutoRetryRecord, MangaDb } from './mangaDb';
import { chapterOutputPath, chapterWorkDirectory, DEFAULT_MANGA_FOLDER, formatOfPath, mangaDirectory, numberedPath, pathFor, uniquePath } from './mangaFiles';
import { isInsideDirectory, pathKey } from '../animeFiles';
import { insufficientSpaceMessage, isNoSpaceCode, isNoSpaceMessage } from '../storage/diskErrors';
import type { StorageFullDetails, StorageSpaceCheckResult } from '../storage/storageManager';
import { PageTransferRate } from './mangaTransferRate';

const MIN_PERCENT_STEP = 0.5;
export const RATE_REPORT_INTERVAL_MS = 1000;
export const MAX_TRIES = 3;
export const MANGA_SHUTDOWN_TIMEOUT_MS = 5000;
const FINAL_ERRORS: ReadonlySet<string> = new Set(['EMPTY_CHAPTER', 'DISK']);

function isNoSpaceError(error: MangaError): boolean {
    if (error.code !== 'DISK') {
        return false;
    }
    const systemCode = error.details?.systemCode;
    if (systemCode === 'ENOSPC' || systemCode === 'EDQUOT') {
        return true;
    }
    return isNoSpaceMessage(error.message);
}

export interface MangaDownloadLimits {
    sources: number;
    perSource: number;
}

export const MANGA_DOWNLOAD_LIMITS: MangaDownloadLimits = { sources: 3, perSource: 3 };

export interface MangaQueueSettings {
    mangaDirectory: string;
    mangaFormat: MangaOutputFormat;
}

export interface MangaStorageFallbackChoice {
    volumeId: string;
    rootPath: string;
}

export interface MangaQueueDependencies {
    db: MangaDb;
    download: (options: ChapterDownloadOptions) => ChapterDownloadHandle;
    getSettings: () => MangaQueueSettings;
    defaultDownloadDir: string;
    ensureDirectory: (path: string) => void;
    pathExists: (path: string) => boolean;
    removePath: (path: string) => void;
    countCompletePages: (workDirectory: string) => number;
    onJobUpdate: (job: MangaJob) => void;
    onJobsUpdate?: (jobs: MangaJob[]) => void;
    onLibraryChanged: () => void;
    onLibraryEntryChanged: (mangaId: number) => void;
    onChapterDownloaded?: (mangaId: number) => void;
    onHeldChange: (held: boolean) => void;
    baseDirectory?: () => string;
    canWriteTo?: (path: string) => boolean;
    isVolumeOffline?: (path: string) => boolean;
    isChapterOffline?: (chapterId: number) => boolean;
    volumeIdOfPath?: (path: string) => string | null;
    ensureSpace?: (targetPath: string, excludedVolumeIds: ReadonlySet<string>) => Promise<MangaStorageFallbackChoice | null>;
    checkSpace?: (targetPath: string, excludedVolumeIds: ReadonlySet<string>) => Promise<StorageSpaceCheckResult>;
    fallbackVolume?: (failedPath: string, excludedVolumeIds: ReadonlySet<string>) => Promise<MangaStorageFallbackChoice | null>;
    notifyStorageFull?: (failedPath: string, details?: StorageFullDetails) => void;
    resolveLocation?: (filePath: string) => { volumeId: string; relativePath: string } | null;
    onChapterLocationSaved?: (chapterId: number, filePath: string) => void;
    limits?: MangaDownloadLimits;
    platform?: NodeJS.Platform;
    now?: () => number;
    autoRetryIntervalMs?: number;
    autoRetryMaxAttempts?: number;
}

function isActive(job: MangaJob): boolean {
    return job.status === 'queued' || job.status === 'running';
}

interface ChapterTarget {
    outputPath: string;
    format: MangaOutputFormat;
}

export class MangaDownloadQueue {
    private readonly jobs = new Map<number, MangaJob>();
    private readonly handles = new Map<number, ChapterDownloadHandle>();
    private readonly runSources = new Map<number, string>();
    private readonly lastReported = new Map<number, number>();
    private readonly rates = new Map<number, PageTransferRate>();
    private readonly lastRateReported = new Map<number, number>();
    private readonly rateTimers = new Map<number, ReturnType<typeof setInterval>>();
    private readonly tries = new Map<number, number>();
    private readonly outputPaths = new Map<number, string>();
    private readonly pauseRequested = new Set<number>();
    private held = false;
    private readonly startsWhileHeld = new Set<number>();
    private readonly retryTimers = new Map<number, ReturnType<typeof setTimeout>>();
    private readonly deferredRetries = new Set<number>();
    private readonly triedVolumes = new Map<number, Set<string>>();
    private readonly fallbackBases = new Map<number, string>();
    private closed = false;
    private foldersMoving = false;

    constructor(private readonly deps: MangaQueueDependencies) {}

    list(): MangaJob[] {
        return [...this.jobs.values()];
    }

    pendingCount(): number {
        return this.list().filter(isActive).length;
    }

    setFoldersMoving(moving: boolean): void {
        this.foldersMoving = moving;
        if (!moving) {
            this.flushDeferredRetries();
            this.pump();
        }
    }

    isHeld(): boolean {
        return this.held;
    }

    enqueue(request: MangaDownloadRequest): LibraryManga | null {
        const { manga, chaptersToQueue } = this.deps.db.transaction(() => {
            const known = this.deps.db.findManga(request.manga.sourceId, request.manga.remoteId) !== null;
            const savedManga = this.deps.db.upsertManga(request.manga);
            if (request.details !== null) {
                this.deps.db.saveDetails(savedManga.id, request.details);
            }
            const toQueue: MangaChapterRecord[] = [];
            [...request.chapters]
                .sort((first, second) => {
                    return first.sourceOrder - second.sourceOrder;
                })
                .forEach((chapter) => {
                    const record = this.deps.db.ensureChapter(savedManga.id, chapter, known);
                    if (!hasChapterFile(record.status) && !this.isActiveJob(record.id)) {
                        this.deps.db.clearAutoRetrySchedule(record.id);
                        this.deps.db.markQueued(record.id);
                        toQueue.push(record);
                    }
                });
            return { manga: savedManga, chaptersToQueue: toQueue };
        });
        const queued = chaptersToQueue.map((record) => {
            return this.registerQueuedJob(manga, record);
        });
        this.emitJobs(queued);
        this.deps.onLibraryChanged();
        this.pump();
        return this.deps.db.getLibraryManga(manga.id);
    }

    addToLibrary(request: MangaDownloadRequest): LibraryManga | null {
        const manga = this.deps.db.transaction(() => {
            const known = this.deps.db.findManga(request.manga.sourceId, request.manga.remoteId) !== null;
            const savedManga = this.deps.db.upsertManga(request.manga);
            if (request.details !== null) {
                this.deps.db.saveDetails(savedManga.id, request.details);
            }
            this.deps.db.registerChapters(savedManga.id, request.chapters, known);
            return savedManga;
        });
        this.deps.onLibraryChanged();
        return this.deps.db.getLibraryManga(manga.id);
    }

    downloadMissing(mangaIds: readonly number[]): void {
        const pairs: Array<{ manga: MangaRecord; chapter: MangaChapterRecord }> = [];
        this.deps.db.transaction(() => {
            mangaIds.forEach((mangaId) => {
                const manga = this.deps.db.getManga(mangaId);
                if (manga === null) {
                    return;
                }
                [...this.deps.db.chaptersOf(mangaId)].reverse().forEach((chapter) => {
                    if (!hasChapterFile(chapter.status) && !this.isActiveJob(chapter.id)) {
                        this.deps.db.clearAutoRetrySchedule(chapter.id);
                        this.deps.db.markQueued(chapter.id);
                        pairs.push({ manga, chapter });
                    }
                });
            });
        });
        const queued = pairs.map(({ manga, chapter }) => {
            return this.registerQueuedJob(manga, chapter);
        });
        if (queued.length > 0) {
            this.emitJobs(queued);
            this.deps.onLibraryChanged();
        }
        this.pump();
    }

    downloadChapters(mangaId: number, chapterRemoteIds: readonly number[]): void {
        const manga = this.deps.db.getManga(mangaId);
        if (manga === null) {
            return;
        }
        const chaptersToQueue: MangaChapterRecord[] = [];
        this.deps.db.transaction(() => {
            chapterRemoteIds
                .flatMap((remoteId) => {
                    const chapter = this.deps.db.findChapter(mangaId, remoteId);
                    return chapter === null ? [] : [chapter];
                })
                .sort((first, second) => {
                    return first.sourceOrder - second.sourceOrder;
                })
                .forEach((chapter) => {
                    if (hasChapterFile(chapter.status) || this.isActiveJob(chapter.id)) {
                        return;
                    }
                    this.deps.db.enableAutoRetry(chapter.id);
                    this.deps.db.markQueued(chapter.id);
                    chaptersToQueue.push(chapter);
                });
        });
        const queued = chaptersToQueue.map((chapter) => {
            this.tries.delete(chapter.id);
            return this.registerQueuedJob(manga, chapter);
        });
        if (queued.length > 0) {
            this.emitJobs(queued);
            this.deps.onLibraryChanged();
        }
        this.pump();
    }

    stopAutoRetry(chapterId: number): void {
        this.clearAutoRetry(chapterId);
        const job = this.jobs.get(chapterId);
        if (job !== undefined && job.autoRetry !== undefined) {
            delete job.autoRetry;
            this.deps.onJobUpdate({ ...job });
        }
    }

    retry(chapterId: number): void {
        const chapter = this.deps.db.getChapter(chapterId);
        const manga = chapter === null ? null : this.deps.db.getManga(chapter.mangaId);
        if (chapter === null || manga === null || hasChapterFile(chapter.status) || this.isActiveJob(chapterId)) {
            return;
        }
        this.tries.delete(chapterId);
        this.clearFallbackState(chapterId);
        this.queueChapter(manga, chapter);
        this.deps.onLibraryEntryChanged(manga.id);
        this.pump();
    }

    pause(chapterId: number): void {
        const job = this.jobs.get(chapterId);
        const handle = this.handles.get(chapterId);
        if (job?.status !== 'running' || handle === undefined) {
            return;
        }
        this.pauseRequested.add(chapterId);
        handle.cancel();
    }

    resume(chapterId: number): void {
        const chapter = this.deps.db.getChapter(chapterId);
        if (chapter?.status !== 'paused') {
            return;
        }
        const manga = this.deps.db.getManga(chapter.mangaId);
        if (manga === null || this.isActiveJob(chapterId)) {
            return;
        }
        if (this.held) {
            this.startsWhileHeld.add(chapterId);
        }
        this.tries.delete(chapterId);
        this.clearFallbackState(chapterId);
        this.queueChapter(manga, chapter);
        this.deps.onLibraryEntryChanged(manga.id);
        this.pump();
    }

    restore(): void {
        this.deps.db.pausedChapters().forEach((chapter) => {
            const manga = this.deps.db.getManga(chapter.mangaId);
            if (manga === null || this.jobs.has(chapter.id)) {
                return;
            }
            const outputPath = this.deps.db.outputPathOf(chapter.id) ?? this.findLeftoverWork(manga, chapter);
            if (outputPath !== null) {
                this.outputPaths.set(chapter.id, outputPath);
            }
            const pagesDone = outputPath === null ? 0 : Math.min(this.deps.countCompletePages(chapterWorkDirectory(outputPath)), chapter.pageCount);
            this.jobs.set(chapter.id, {
                ...this.newJob(manga, chapter),
                status: 'paused',
                pagesDone,
                pageCount: chapter.pageCount,
                percent: chapter.pageCount > 0 ? (pagesDone / chapter.pageCount) * 100 : 0
            });
        });
        this.deps.db.pruneFinishedAutoRetries();
        this.deps.db.autoRetryChapters().forEach(({ chapter, retry }) => {
            const manga = this.deps.db.getManga(chapter.mangaId);
            if (manga === null || this.jobs.has(chapter.id)) {
                return;
            }
            const autoRetry = this.restoredAutoRetry(chapter.id, retry);
            if (autoRetry === undefined) {
                return;
            }
            this.jobs.set(chapter.id, { ...this.newJob(manga, chapter), status: 'error', error: chapter.error, autoRetry });
            this.armAutoRetry(chapter.id, autoRetry.nextAt);
        });
    }

    pauseAll(): void {
        this.setHeld(true);
        this.startsWhileHeld.clear();
        this.list().forEach((job) => {
            if (job.status === 'running') {
                this.pause(job.chapterId);
            }
        });
        this.deps.onLibraryChanged();
    }

    private resumeJobs(targets: readonly MangaJob[]): void {
        const pausedTargets = targets.filter((job) => {
            return job.status === 'paused';
        });
        if (pausedTargets.length === 0) {
            return;
        }
        const pairs: Array<{ manga: MangaRecord; chapter: MangaChapterRecord }> = [];
        const mangaCache = new Map<number, MangaRecord | null>();
        this.deps.db.transaction(() => {
            pausedTargets.forEach((job) => {
                const chapter = this.deps.db.getChapter(job.chapterId);
                if (chapter === null || chapter.status !== 'paused' || hasChapterFile(chapter.status) || this.isActiveJob(job.chapterId)) {
                    return;
                }
                let manga = mangaCache.get(chapter.mangaId);
                if (manga === undefined) {
                    manga = this.deps.db.getManga(chapter.mangaId);
                    mangaCache.set(chapter.mangaId, manga);
                }
                if (manga === null) {
                    return;
                }
                this.deps.db.clearAutoRetrySchedule(chapter.id);
                this.deps.db.markQueued(chapter.id);
                pairs.push({ manga, chapter });
            });
        });
        if (pairs.length === 0) {
            return;
        }
        const queued: MangaJob[] = [];
        const touchedMangaIds = new Set<number>();
        pairs.forEach(({ manga, chapter }) => {
            if (this.held) {
                this.startsWhileHeld.add(chapter.id);
            }
            this.tries.delete(chapter.id);
            this.clearFallbackState(chapter.id);
            queued.push(this.registerQueuedJob(manga, chapter));
            touchedMangaIds.add(manga.id);
        });
        this.emitJobs(queued);
        touchedMangaIds.forEach((mangaId) => {
            this.deps.onLibraryEntryChanged(mangaId);
        });
    }

    resumeAll(): void {
        this.setHeld(false);
        this.startsWhileHeld.clear();
        this.resumeJobs(this.list());
        this.flushDeferredRetries();
        this.pump();
    }

    pauseMangas(mangaIds: readonly number[]): void {
        const targets = this.jobsOfMangas(mangaIds);
        const runningIds: number[] = [];
        const waitingJobs: MangaJob[] = [];
        targets.forEach((job) => {
            if (job.status === 'running') {
                runningIds.push(job.chapterId);
            } else if (job.status === 'queued') {
                waitingJobs.push(job);
            }
        });
        if (waitingJobs.length > 0) {
            this.deps.db.transaction(() => {
                waitingJobs.forEach((job) => {
                    this.deps.db.markPaused(job.chapterId);
                });
            });
        }
        runningIds.forEach((chapterId) => {
            this.pause(chapterId);
        });
        const paused = waitingJobs.map((job) => {
            this.startsWhileHeld.delete(job.chapterId);
            this.forgetRate(job.chapterId);
            Object.assign(job, { status: 'paused', bytesPerSecond: null, etaSeconds: null });
            return { ...job };
        });
        if (paused.length > 0 || runningIds.length > 0) {
            this.emitJobs(paused);
            this.deps.onLibraryChanged();
        }
    }

    resumeMangas(mangaIds: readonly number[]): void {
        this.resumeJobs(this.jobsOfMangas(mangaIds));
        this.pump();
    }

    cancelMangas(mangaIds: readonly number[]): void {
        const targets = this.jobsOfMangas(mangaIds).filter((job) => {
            return job.status === 'queued' || job.status === 'running' || job.status === 'paused';
        });
        if (targets.length === 0) {
            return;
        }
        const runningIds: number[] = [];
        const inactiveJobs: MangaJob[] = [];
        targets.forEach((job) => {
            if (this.handles.has(job.chapterId)) {
                runningIds.push(job.chapterId);
            } else {
                inactiveJobs.push(job);
            }
        });
        runningIds.forEach((chapterId) => {
            const handle = this.handles.get(chapterId);
            if (handle !== undefined) {
                this.pauseRequested.delete(chapterId);
                this.clearAutoRetry(chapterId);
                handle.cancel();
            }
        });
        if (inactiveJobs.length === 0) {
            return;
        }
        this.deps.db.transaction(() => {
            inactiveJobs.forEach((job) => {
                this.deps.db.removeAutoRetry(job.chapterId);
                this.deps.db.markFailed(job.chapterId, 'cancelled', null);
            });
        });
        const cancelled: MangaJob[] = [];
        const touchedMangaIds = new Set<number>();
        inactiveJobs.forEach((job) => {
            this.discardWork(job.chapterId);
            this.startsWhileHeld.delete(job.chapterId);
            this.clearFallbackState(job.chapterId);
            this.clearRetryTimer(job.chapterId);
            this.deferredRetries.delete(job.chapterId);
            delete job.autoRetry;
            Object.assign(job, { status: 'cancelled' });
            cancelled.push({ ...job });
            touchedMangaIds.add(job.mangaId);
        });
        this.emitJobs(cancelled);
        touchedMangaIds.forEach((mangaId) => {
            this.deps.onLibraryEntryChanged(mangaId);
        });
    }

    cancel(chapterId: number): void {
        const job = this.jobs.get(chapterId);
        if (job === undefined || job.status === 'done') {
            return;
        }
        const handle = this.handles.get(chapterId);
        if (handle !== undefined) {
            this.pauseRequested.delete(chapterId);
            this.clearAutoRetry(chapterId);
            handle.cancel();
            return;
        }
        this.discardWork(chapterId);
        this.startsWhileHeld.delete(chapterId);
        this.clearFallbackState(chapterId);
        this.clearAutoRetry(chapterId);
        delete job.autoRetry;
        this.deps.db.markFailed(chapterId, 'cancelled', null);
        this.update(job, { status: 'cancelled' });
        this.deps.onLibraryEntryChanged(job.mangaId);
    }

    clearFinished(): void {
        this.list().forEach((job) => {
            if (!isActive(job) && job.status !== 'paused' && job.autoRetry === undefined) {
                this.clearFallbackState(job.chapterId);
                this.jobs.delete(job.chapterId);
            }
        });
    }

    forget(chapterIds: number[]): void {
        chapterIds.forEach((chapterId) => {
            this.pauseRequested.delete(chapterId);
            this.startsWhileHeld.delete(chapterId);
            const handle = this.handles.get(chapterId);
            if (handle === undefined) {
                this.discardWork(chapterId);
            } else {
                handle.cancel();
            }
            this.clearAutoRetry(chapterId);
            this.jobs.delete(chapterId);
            this.lastReported.delete(chapterId);
            this.forgetRate(chapterId);
            this.tries.delete(chapterId);
            this.clearFallbackState(chapterId);
        });
        this.pump();
    }

    hasRunsToEnd(): boolean {
        return this.handles.size > 0;
    }

    async shutdown(timeoutMs: number = MANGA_SHUTDOWN_TIMEOUT_MS): Promise<void> {
        this.closed = true;
        this.retryTimers.forEach((timer) => {
            clearTimeout(timer);
        });
        this.retryTimers.clear();
        this.deferredRetries.clear();
        if (this.held) {
            this.list().forEach((job) => {
                if (job.status === 'queued' && !this.handles.has(job.chapterId)) {
                    this.deps.db.markPaused(job.chapterId);
                }
            });
        }
        const ending: Array<Promise<unknown>> = [];
        const discarded: number[] = [];
        this.handles.forEach((handle, chapterId) => {
            if (this.pauseRequested.has(chapterId)) {
                this.deps.db.markPaused(chapterId);
            } else {
                discarded.push(chapterId);
            }
            ending.push(handle.result);
            handle.cancel();
        });
        if (ending.length > 0) {
            let timer: ReturnType<typeof setTimeout> | undefined;
            await Promise.race([
                Promise.allSettled(ending),
                new Promise((resolve) => {
                    timer = setTimeout(resolve, timeoutMs);
                })
            ]);
            clearTimeout(timer);
        }
        discarded.forEach((chapterId) => {
            this.discardWork(chapterId);
            if (this.deps.db.getAutoRetry(chapterId) !== null) {
                this.deps.db.setOutputPath(chapterId, null);
            }
        });
    }

    private jobsOfMangas(mangaIds: readonly number[]): MangaJob[] {
        const wanted = new Set(mangaIds);
        return this.list().filter((job) => {
            return wanted.has(job.mangaId);
        });
    }

    private isActiveJob(chapterId: number): boolean {
        const job = this.jobs.get(chapterId);
        return job !== undefined && isActive(job);
    }

    private newJob(manga: MangaRecord, chapter: MangaChapterRecord): MangaJob {
        return {
            chapterId: chapter.id,
            mangaId: manga.id,
            mangaTitle: manga.title,
            chapterName: chapter.name.length > 0 ? chapter.name : `Chapter ${chapter.number ?? ''}`.trim(),
            sourceId: manga.sourceId,
            status: 'queued',
            pagesDone: 0,
            pageCount: 0,
            percent: 0,
            bytesPerSecond: null,
            etaSeconds: null,
            error: null,
            missingPages: 0
        };
    }

    private emitJobs(jobs: MangaJob[]): void {
        if (jobs.length === 0) {
            return;
        }
        if (this.deps.onJobsUpdate !== undefined) {
            this.deps.onJobsUpdate(jobs);
            return;
        }
        jobs.forEach((job) => {
            this.deps.onJobUpdate(job);
        });
    }

    private registerQueuedJob(manga: MangaRecord, chapter: MangaChapterRecord): MangaJob {
        this.clearRetryTimer(chapter.id);
        const job = this.newJob(manga, chapter);
        this.jobs.set(chapter.id, job);
        return { ...job };
    }

    private queueChapter(manga: MangaRecord, chapter: MangaChapterRecord, clearSchedule = true): void {
        if (hasChapterFile(chapter.status) || this.isActiveJob(chapter.id)) {
            return;
        }
        if (clearSchedule) {
            this.deps.db.clearAutoRetrySchedule(chapter.id);
        }
        this.deps.db.markQueued(chapter.id);
        this.deps.onJobUpdate(this.registerQueuedJob(manga, chapter));
    }

    private update(job: MangaJob, changes: Partial<MangaJob>): void {
        const stopsRunning = changes.status !== undefined && changes.status !== 'running';
        if (stopsRunning) {
            this.forgetRate(job.chapterId);
        }
        Object.assign(job, stopsRunning ? { ...changes, bytesPerSecond: null, etaSeconds: null } : changes);
        this.deps.onJobUpdate({ ...job });
    }

    private now(): number {
        return (this.deps.now ?? Date.now)();
    }

    private forgetRate(chapterId: number): void {
        this.rates.delete(chapterId);
        this.lastRateReported.delete(chapterId);
        const timer = this.rateTimers.get(chapterId);
        if (timer !== undefined) {
            clearInterval(timer);
            this.rateTimers.delete(chapterId);
        }
    }

    private startRate(job: MangaJob): void {
        this.forgetRate(job.chapterId);
        this.rates.set(job.chapterId, new PageTransferRate(this.now()));
        const timer = setInterval(() => {
            this.reportRate(job);
        }, RATE_REPORT_INTERVAL_MS);
        timer.unref?.();
        this.rateTimers.set(job.chapterId, timer);
    }

    private reportRate(job: MangaJob): void {
        const changes = this.rateChanges(job, job.pageCount - job.pagesDone);
        const changed = changes.bytesPerSecond !== undefined && (changes.bytesPerSecond !== job.bytesPerSecond || changes.etaSeconds !== job.etaSeconds);
        if (changed) {
            this.update(job, changes);
        }
    }

    private setHeld(held: boolean): void {
        if (this.held !== held) {
            this.held = held;
            this.deps.onHeldChange(held);
        }
    }

    private runsBySource(): Map<string, number> {
        const runs = new Map<string, number>();
        this.runSources.forEach((sourceId) => {
            runs.set(sourceId, (runs.get(sourceId) ?? 0) + 1);
        });
        return runs;
    }

    private canStart(job: MangaJob, runs: ReadonlyMap<string, number>): boolean {
        if (job.status !== 'queued' || this.handles.has(job.chapterId)) {
            return false;
        }
        if (this.held && !this.startsWhileHeld.has(job.chapterId)) {
            return false;
        }
        const limits = this.deps.limits ?? MANGA_DOWNLOAD_LIMITS;
        const running = runs.get(job.sourceId) ?? 0;
        return running < limits.perSource && (running > 0 || runs.size < limits.sources);
    }

    private pump(): void {
        if (this.closed || this.foldersMoving) {
            return;
        }
        const runs = this.runsBySource();
        for (const job of this.jobs.values()) {
            if (this.canStart(job, runs) && this.launch(job)) {
                runs.set(job.sourceId, (runs.get(job.sourceId) ?? 0) + 1);
            }
        }
    }

    private clearFallbackState(chapterId: number): void {
        this.triedVolumes.delete(chapterId);
        this.fallbackBases.delete(chapterId);
    }

    private recordTriedVolume(chapterId: number, path: string): Set<string> {
        const tried = this.triedVolumes.get(chapterId) ?? new Set<string>();
        const volumeId = this.deps.volumeIdOfPath?.(path) ?? null;
        if (volumeId !== null) {
            tried.add(volumeId);
        }
        this.triedVolumes.set(chapterId, tried);
        return tried;
    }

    private targetFor(manga: MangaRecord, chapter: MangaChapterRecord): ChapterTarget {
        const fallbackBase = this.fallbackBases.get(chapter.id);
        const platform = this.deps.platform ?? process.platform;
        const format = this.deps.getSettings().mangaFormat;
        const known = this.outputPaths.get(chapter.id) ?? this.deps.db.outputPathOf(chapter.id);
        const knownMatchesFallback = fallbackBase === undefined || (known !== null && isInsideDirectory(known, fallbackBase, platform));
        if (known !== null && knownMatchesFallback && this.deps.isVolumeOffline?.(known) !== true && this.canReuse(chapter.id, known)) {
            return { outputPath: known, format: formatOfPath(known) };
        }
        const basePath =
            fallbackBase !== undefined
                ? chapterOutputPath(mangaDirectory(fallbackBase, manga.title, platform), chapter, format, platform)
                : this.wantedPath(manga, chapter);
        const outputPath = uniquePath(
            basePath,
            (path) => {
                return this.isPlaceTaken(chapter.id, path) || this.deps.pathExists(path) || this.deps.pathExists(chapterWorkDirectory(path));
            },
            platform
        );
        return { outputPath, format };
    }

    private canReuse(chapterId: number, outputPath: string): boolean {
        return !this.deps.pathExists(outputPath) && !this.isPlaceTaken(chapterId, outputPath);
    }

    private isPlaceTaken(chapterId: number, outputPath: string): boolean {
        const platform = this.deps.platform ?? process.platform;
        const wantedKey = pathKey(outputPath, platform);
        let takenHere = false;
        for (const [otherId, path] of this.outputPaths) {
            if (otherId !== chapterId && pathKey(path, platform) === wantedKey) {
                takenHere = true;
                break;
            }
        }
        return takenHere || this.deps.db.isOutputPathClaimed(outputPath, chapterId);
    }

    private existingMangaFolder(mangaId: number, platform: NodeJS.Platform): string | null {
        const path = pathFor(platform);
        const downloaded = this.deps.db.chaptersOf(mangaId).find((chapter) => {
            return (
                hasChapterFile(chapter.status) &&
                chapter.filePath !== null &&
                this.deps.isChapterOffline?.(chapter.id) !== true &&
                this.deps.isVolumeOffline?.(chapter.filePath) !== true
            );
        });
        if (downloaded?.filePath) {
            const folder = path.dirname(downloaded.filePath);
            if (this.deps.pathExists(folder)) {
                return folder;
            }
        }
        return null;
    }

    private wantedPath(manga: MangaRecord, chapter: MangaChapterRecord): string {
        const platform = this.deps.platform ?? process.platform;
        const settings = this.deps.getSettings();
        const existingFolder = this.existingMangaFolder(manga.id, platform);
        const base =
            this.deps.baseDirectory?.() ??
            (settings.mangaDirectory.length > 0 ? settings.mangaDirectory : pathFor(platform).join(this.deps.defaultDownloadDir, DEFAULT_MANGA_FOLDER));
        return chapterOutputPath(existingFolder ?? mangaDirectory(base, manga.title, platform), chapter, settings.mangaFormat, platform);
    }

    private findLeftoverWork(manga: MangaRecord, chapter: MangaChapterRecord): string | null {
        const platform = this.deps.platform ?? process.platform;
        const wanted = this.wantedPath(manga, chapter);
        for (let attempt = 1; ; attempt += 1) {
            const candidate = numberedPath(wanted, attempt, platform);
            const hasWork = this.deps.pathExists(chapterWorkDirectory(candidate));
            const isFinished = this.deps.pathExists(candidate);
            if (!hasWork && !isFinished) {
                return null;
            }
            if (hasWork && !isFinished && !this.isPlaceTaken(chapter.id, candidate)) {
                this.deps.db.setOutputPath(chapter.id, candidate);
                return candidate;
            }
        }
    }

    private handleDownloadOutcome(
        job: MangaJob,
        result: { status: 'done'; value: ChapterDownloadResult } | { status: 'cancelled' } | { status: 'error'; error: MangaError },
        paused: boolean,
        skipDiscardWork = false
    ): void {
        const { db } = this.deps;
        if (this.jobs.get(job.chapterId) !== job) {
            if (!skipDiscardWork) {
                this.discardWork(job.chapterId);
            }
            this.pump();
            return;
        }
        if (result.status === 'cancelled' && paused) {
            db.markPaused(job.chapterId);
            this.update(job, { status: 'paused' });
        } else if (result.status === 'cancelled') {
            if (!skipDiscardWork) {
                this.discardWork(job.chapterId);
            }
            if (!this.closed) {
                this.clearAutoRetry(job.chapterId);
                this.clearFallbackState(job.chapterId);
            }
            delete job.autoRetry;
            if (!this.closed || db.getAutoRetry(job.chapterId) === null) {
                db.markFailed(job.chapterId, 'cancelled', null);
            } else {
                db.setOutputPath(job.chapterId, null);
            }
            this.update(job, { status: 'cancelled' });
        } else if (result.status === 'error') {
            this.onFailure(job, result.error);
        } else {
            this.finishDownloaded(job, result.value);
        }
        if (job.status !== 'queued') {
            this.startsWhileHeld.delete(job.chapterId);
        }
        this.deps.onLibraryEntryChanged(job.mangaId);
        this.pump();
    }

    private tryReactiveFallback(job: MangaJob, failedOutputPath: string, error: MangaError): void {
        const fallbackVolume = this.deps.fallbackVolume;
        if (fallbackVolume === undefined) {
            this.deps.notifyStorageFull?.(failedOutputPath);
            this.clearFallbackState(job.chapterId);
            this.handleDownloadOutcome(job, { status: 'error', error }, false);
            return;
        }
        let cancelled = false;
        const cancelFn = (): void => {
            cancelled = true;
        };
        const tried = this.recordTriedVolume(job.chapterId, failedOutputPath);
        const resultPromise = fallbackVolume(failedOutputPath, tried)
            .catch(() => {
                return null;
            })
            .then((fallback): { status: 'cancelled' } | { status: 'error'; error: MangaError } => {
                if (this.handles.get(job.chapterId)?.cancel === cancelFn) {
                    this.handles.delete(job.chapterId);
                    this.runSources.delete(job.chapterId);
                }
                const paused = this.pauseRequested.delete(job.chapterId);
                if (this.jobs.get(job.chapterId) !== job) {
                    this.discardWork(job.chapterId);
                    this.pump();
                    return { status: 'cancelled' };
                }
                if (cancelled || paused || this.closed) {
                    this.handleDownloadOutcome(job, { status: 'cancelled' }, paused);
                    return { status: 'cancelled' };
                }
                if (fallback !== null && !tried.has(fallback.volumeId)) {
                    this.discardWork(job.chapterId);
                    this.outputPaths.delete(job.chapterId);
                    this.deps.db.setOutputPath(job.chapterId, null);
                    this.fallbackBases.set(job.chapterId, fallback.rootPath);
                    this.tries.delete(job.chapterId);
                    this.deps.db.markQueued(job.chapterId);
                    this.update(job, { status: 'queued', error: null });
                    this.deps.onLibraryEntryChanged(job.mangaId);
                    this.pump();
                    return { status: 'cancelled' };
                }
                this.deps.notifyStorageFull?.(failedOutputPath);
                this.clearFallbackState(job.chapterId);
                this.handleDownloadOutcome(job, { status: 'error', error }, false);
                return { status: 'error', error };
            });
        this.handles.set(job.chapterId, { result: resultPromise, cancel: cancelFn });
        this.runSources.set(job.chapterId, job.sourceId);
    }

    private startActualDownload(job: MangaJob, manga: MangaRecord, chapter: MangaChapterRecord, outputPath: string, format: MangaOutputFormat): boolean {
        const { db } = this.deps;
        try {
            this.deps.ensureDirectory(pathFor(this.deps.platform ?? process.platform).dirname(outputPath));
        } catch (error) {
            const mangaError: MangaError = { code: 'DISK', message: error instanceof Error ? error.message : String(error) };
            if (isNoSpaceCode(error) && this.deps.fallbackVolume !== undefined) {
                this.tryReactiveFallback(job, outputPath, mangaError);
                return true;
            }
            if (isNoSpaceCode(error)) {
                this.deps.notifyStorageFull?.(outputPath);
            }
            this.clearFallbackState(job.chapterId);
            this.finishWithError(job, mangaError);
            this.deps.onLibraryEntryChanged(job.mangaId);
            return false;
        }
        this.outputPaths.set(chapter.id, outputPath);
        db.markDownloading(chapter.id, outputPath);
        this.lastReported.delete(chapter.id);
        if (job.status !== 'running' || job.error !== null) {
            this.update(job, { status: 'running', error: null });
        }
        this.deps.onLibraryEntryChanged(job.mangaId);
        const handle = this.deps.download({
            chapterRemoteId: chapter.remoteId,
            seriesTitle: manga.title,
            chapter,
            details: { author: manga.author, artist: manga.artist, description: manga.description, genres: manga.genres },
            format,
            outputPath,
            onPageCount: (pageCount) => {
                db.setPageCount(chapter.id, pageCount);
                this.update(job, { pageCount });
                this.startRate(job);
            },
            onPageFetched: (bytes) => {
                this.rates.get(chapter.id)?.add(this.now(), bytes);
            },
            onProgress: (pagesDone, pageCount) => {
                this.reportProgress(job, pagesDone, pageCount);
            }
        });
        this.handles.set(chapter.id, handle);
        this.runSources.set(chapter.id, job.sourceId);
        void handle.result.then((result) => {
            this.handles.delete(chapter.id);
            this.runSources.delete(chapter.id);
            const paused = this.pauseRequested.delete(chapter.id);
            if (
                result.status === 'error' &&
                !paused &&
                !this.closed &&
                this.jobs.get(chapter.id) === job &&
                isNoSpaceError(result.error)
            ) {
                this.tryReactiveFallback(job, outputPath, result.error);
                return;
            }
            this.handleDownloadOutcome(job, result, paused);
        });
        return true;
    }

    private launch(job: MangaJob): boolean {
        const { db } = this.deps;
        const chapter = db.getChapter(job.chapterId);
        const manga = chapter === null ? null : db.getManga(chapter.mangaId);
        if (chapter === null || manga === null) {
            this.clearFallbackState(job.chapterId);
            this.jobs.delete(job.chapterId);
            return false;
        }
        const { outputPath, format } = this.targetFor(manga, chapter);
        if (this.deps.canWriteTo?.(outputPath) === false) {
            this.clearFallbackState(job.chapterId);
            this.finishWithError(job, { code: 'DISK', message: 'The storage volume is offline. Reconnect it before downloading.' });
            this.deps.onLibraryEntryChanged(job.mangaId);
            return false;
        }
        const { checkSpace, ensureSpace } = this.deps;
        if (checkSpace === undefined && ensureSpace === undefined) {
            return this.startActualDownload(job, manga, chapter, outputPath, format);
        }
        let cancelled = false;
        const excluded = new Set(this.triedVolumes.get(chapter.id));
        const cancelFn = (): void => {
            cancelled = true;
        };
        let spacePromise: Promise<StorageSpaceCheckResult>;
        if (checkSpace !== undefined) {
            spacePromise = checkSpace(outputPath, excluded);
        } else if (ensureSpace !== undefined) {
            spacePromise = ensureSpace(outputPath, excluded).then((fallback): StorageSpaceCheckResult => {
                return { ok: true, fallback };
            });
        } else {
            return this.startActualDownload(job, manga, chapter, outputPath, format);
        }
        const resultPromise = spacePromise
            .catch((): StorageSpaceCheckResult => {
                return { ok: true, fallback: null };
            })
            .then((spaceResult): { status: 'cancelled' } => {
                if (this.handles.get(chapter.id)?.cancel === cancelFn) {
                    this.handles.delete(chapter.id);
                    this.runSources.delete(chapter.id);
                }
                const paused = this.pauseRequested.delete(chapter.id);
                if (this.jobs.get(chapter.id) !== job) {
                    this.pump();
                    return { status: 'cancelled' };
                }
                if (cancelled || paused || this.closed) {
                    this.handleDownloadOutcome(job, { status: 'cancelled' }, paused, true);
                    return { status: 'cancelled' };
                }
                if (!spaceResult.ok) {
                    this.deps.notifyStorageFull?.(outputPath, {
                        volumeId: spaceResult.volumeId,
                        volumeLabel: spaceResult.volumeLabel,
                        freeBytes: spaceResult.freeBytes,
                        requiredBytes: spaceResult.requiredBytes
                    });
                    this.clearFallbackState(chapter.id);
                    this.tries.delete(chapter.id);
                    this.finishWithError(job, {
                        code: 'DISK',
                        message: insufficientSpaceMessage(spaceResult.volumeLabel)
                    });
                    this.deps.onLibraryEntryChanged(job.mangaId);
                    this.pump();
                    return { status: 'cancelled' };
                }
                const fallback = spaceResult.fallback;
                let nextOutput = outputPath;
                let nextFormat = format;
                if (fallback !== null && !excluded.has(fallback.volumeId)) {
                    this.recordTriedVolume(chapter.id, outputPath);
                    this.outputPaths.set(chapter.id, outputPath);
                    this.discardWork(chapter.id);
                    db.setOutputPath(chapter.id, null);
                    this.fallbackBases.set(chapter.id, fallback.rootPath);
                    const nextTarget = this.targetFor(manga, chapter);
                    nextOutput = nextTarget.outputPath;
                    nextFormat = nextTarget.format;
                }
                if (this.foldersMoving) {
                    db.markQueued(chapter.id);
                    this.update(job, { status: 'queued', error: null });
                    this.deps.onLibraryEntryChanged(job.mangaId);
                    return { status: 'cancelled' };
                }
                if (this.deps.canWriteTo?.(nextOutput) === false) {
                    this.clearFallbackState(chapter.id);
                    this.finishWithError(job, { code: 'DISK', message: 'The storage volume is offline. Reconnect it before downloading.' });
                    this.deps.onLibraryEntryChanged(job.mangaId);
                    this.pump();
                    return { status: 'cancelled' };
                }
                if (!this.startActualDownload(job, manga, chapter, nextOutput, nextFormat)) {
                    this.pump();
                }
                return { status: 'cancelled' };
            });
        this.handles.set(chapter.id, { result: resultPromise, cancel: cancelFn });
        this.runSources.set(chapter.id, job.sourceId);
        this.update(job, { status: 'running', error: null });
        return true;
    }

    private reportProgress(job: MangaJob, pagesDone: number, pageCount: number): void {
        const changes = { ...this.pageChanges(job, pagesDone, pageCount), ...this.rateChanges(job, pageCount - pagesDone) };
        if (Object.keys(changes).length > 0) {
            this.update(job, changes);
        }
    }

    private pageChanges(job: MangaJob, pagesDone: number, pageCount: number): Partial<MangaJob> {
        const percent = pageCount > 0 ? (pagesDone / pageCount) * 100 : 0;
        const last = this.lastReported.get(job.chapterId) ?? 0;
        if (percent < 100 && Math.abs(percent - last) < MIN_PERCENT_STEP) {
            return {};
        }
        this.lastReported.set(job.chapterId, percent);
        return { pagesDone, pageCount, percent };
    }

    private rateChanges(job: MangaJob, pagesLeft: number): Partial<MangaJob> {
        const rate = this.rates.get(job.chapterId);
        const at = this.now();
        const last = this.lastRateReported.get(job.chapterId);
        if (rate === undefined || (last !== undefined && at - last < RATE_REPORT_INTERVAL_MS)) {
            return {};
        }
        this.lastRateReported.set(job.chapterId, at);
        return rate.measure(at, pagesLeft);
    }

    private onFailure(job: MangaJob, error: MangaError): void {
        const tries = (this.tries.get(job.chapterId) ?? 0) + 1;
        if (FINAL_ERRORS.has(error.code) || isNoSpaceError(error) || tries >= MAX_TRIES) {
            this.tries.delete(job.chapterId);
            this.finishWithError(job, error);
            return;
        }
        this.tries.set(job.chapterId, tries);
        this.deps.db.markQueued(job.chapterId);
        this.update(job, { status: 'queued', error: null });
    }

    private finishDownloaded(job: MangaJob, result: ChapterDownloadResult): void {
        const { filePath, sizeBytes, pageCount, missingPages } = result;
        const location = this.deps.resolveLocation?.(filePath) ?? null;
        if (missingPages.length > 0) {
            this.deps.db.markIncomplete(job.chapterId, filePath, sizeBytes, pageCount, location);
        } else {
            this.deps.db.markDone(job.chapterId, filePath, sizeBytes, pageCount, location);
        }
        if (location === null) {
            this.deps.onChapterLocationSaved?.(job.chapterId, filePath);
        }
        this.outputPaths.delete(job.chapterId);
        this.tries.delete(job.chapterId);
        this.clearFallbackState(job.chapterId);
        this.clearAutoRetry(job.chapterId);
        delete job.autoRetry;
        this.deps.onChapterDownloaded?.(job.mangaId);
        this.update(job, { status: 'done', percent: 100, pagesDone: pageCount, pageCount, missingPages: missingPages.length });
        this.jobs.delete(job.chapterId);
    }

    private finishWithError(job: MangaJob, error: MangaError): void {
        this.discardWork(job.chapterId);
        this.clearFallbackState(job.chapterId);
        this.deps.db.markFailed(job.chapterId, 'error', error);
        if (isNoSpaceError(error)) {
            this.clearAutoRetry(job.chapterId);
        } else {
            const autoRetry = this.nextAutoRetry(job.chapterId);
            if (autoRetry !== undefined) {
                this.armAutoRetry(job.chapterId, autoRetry.nextAt);
                this.update(job, { status: 'error', error, autoRetry });
                return;
            }
        }
        delete job.autoRetry;
        this.update(job, { status: 'error', error });
    }

    private autoRetryInterval(): number {
        return this.deps.autoRetryIntervalMs ?? MANGA_AUTO_RETRY_INTERVAL_MS;
    }

    private autoRetryMax(): number {
        return this.deps.autoRetryMaxAttempts ?? MANGA_AUTO_RETRY_MAX_ATTEMPTS;
    }

    private clearRetryTimer(chapterId: number): void {
        const timer = this.retryTimers.get(chapterId);
        if (timer !== undefined) {
            clearTimeout(timer);
            this.retryTimers.delete(chapterId);
        }
        this.deferredRetries.delete(chapterId);
    }

    private clearAutoRetry(chapterId: number): void {
        this.clearRetryTimer(chapterId);
        this.deps.db.removeAutoRetry(chapterId);
    }

    private scheduleNextAutoRetry(chapterId: number, attempts: number, max: number): MangaAutoRetry | undefined {
        if (attempts >= max) {
            this.clearAutoRetry(chapterId);
            return undefined;
        }
        const attempt = attempts + 1;
        const nextAt = this.now() + this.autoRetryInterval();
        this.deps.db.scheduleAutoRetry(chapterId, attempt, nextAt);
        return { nextAt, attempt, max };
    }

    private nextAutoRetry(chapterId: number): MangaAutoRetry | undefined {
        const stored = this.deps.db.getAutoRetry(chapterId);
        if (stored === null) {
            return undefined;
        }
        return this.scheduleNextAutoRetry(chapterId, stored.attempts, this.autoRetryMax());
    }

    private restoredAutoRetry(chapterId: number, retry: ChapterAutoRetryRecord): MangaAutoRetry | undefined {
        const max = this.autoRetryMax();
        if (retry.nextRetryAt !== null) {
            if (retry.attempts > max) {
                this.deps.db.removeAutoRetry(chapterId);
                return undefined;
            }
            return { nextAt: retry.nextRetryAt, attempt: retry.attempts, max };
        }
        return this.scheduleNextAutoRetry(chapterId, retry.attempts, max);
    }

    private armAutoRetry(chapterId: number, nextAt: number): void {
        this.clearRetryTimer(chapterId);
        if (this.closed) {
            return;
        }
        const delay = Math.max(0, nextAt - this.now());
        const timer = setTimeout(() => {
            this.retryTimers.delete(chapterId);
            this.triggerAutoRetry(chapterId);
        }, delay);
        timer.unref?.();
        this.retryTimers.set(chapterId, timer);
    }

    private flushDeferredRetries(): void {
        if (this.closed || this.foldersMoving || this.held || this.deferredRetries.size === 0) {
            return;
        }
        const deferred = [...this.deferredRetries];
        this.deferredRetries.clear();
        deferred.forEach((chapterId) => {
            this.triggerAutoRetry(chapterId);
        });
    }

    private triggerAutoRetry(chapterId: number): void {
        if (this.closed) {
            return;
        }
        const chapter = this.deps.db.getChapter(chapterId);
        const manga = chapter === null ? null : this.deps.db.getManga(chapter.mangaId);
        if (chapter === null || manga === null) {
            this.stopAutoRetry(chapterId);
            this.jobs.delete(chapterId);
            return;
        }
        const stored = this.deps.db.getAutoRetry(chapterId);
        if (stored === null || stored.nextRetryAt === null) {
            return;
        }
        if (chapter.status !== 'error' || this.isActiveJob(chapterId)) {
            if (hasChapterFile(chapter.status) || chapter.status === 'cancelled') {
                this.stopAutoRetry(chapterId);
            }
            return;
        }
        if (this.foldersMoving || this.held) {
            this.deferredRetries.add(chapterId);
            return;
        }
        this.tries.delete(chapterId);
        this.clearFallbackState(chapterId);
        this.queueChapter(manga, chapter);
        this.deps.onLibraryEntryChanged(manga.id);
        this.pump();
    }

    private discardWork(chapterId: number): void {
        const path = this.outputPaths.get(chapterId);
        this.outputPaths.delete(chapterId);
        if (path !== undefined && this.deps.isVolumeOffline?.(path) !== true) {
            this.deps.removePath(chapterWorkDirectory(path));
        }
    }
}
