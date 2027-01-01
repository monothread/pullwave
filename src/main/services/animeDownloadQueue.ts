import type { RepairResult } from './imageHeaderRepair';
import { insufficientSpaceMessage, isNoSpaceCode, isNoSpaceMessage, NO_SPACE_ERROR } from './storage/diskErrors';
import type { StorageFullDetails, StorageSpaceCheckResult } from './storage/storageManager';
import { posix, win32 } from 'node:path';
import type {
    AniDownloadProgress,
    AniError,
    AniErrorCode,
    AniPartStart,
    AniRunResult,
    AnimeAddRequest,
    AnimeAddResponse,
    AnimeAutoRetry,
    AnimeDownloadRequest,
    AnimeEpisodeRecord,
    AnimeJob,
    AnimeRecord,
    AnimeSearchResult,
    LibraryAnime
} from '@shared/anime';
import { ANIME_AUTO_RETRY_INTERVAL_MS, ANIME_AUTO_RETRY_MAX_ATTEMPTS, ANIME_JOIN_STEP, isSiteClosed, isUnavailableSource, NOT_MATCHED_ERROR } from '@shared/anime';
import { CONCURRENT_DOWNLOADS } from '@shared/constants';
import { sameSeries } from '@shared/series';
import type { DownloadPart, Settings } from '@shared/types';
import type { AnimeDb, EpisodeAutoRetryRecord } from './animeDb';
import {
    animeBaseDirectory,
    animeDownloadDirectory,
    animeFileName,
    animeFolderOf,
    episodeDownloadDirectory,
    episodeFolderOf,
    pathKey,
    seasonDownloadDirectory
} from './animeFiles';
import type { AniDownloadHandle, AniDownloadOptions } from './aniCliService';
import { findInSource } from './animeSourceLookup';

const MIN_PERCENT_STEP = 0.5;

export interface AnimeStorageFallbackChoice {
    volumeId: string;
    rootPath: string;
}

export interface AnimeQueueDependencies {
    db: AnimeDb;
    download: (options: AniDownloadOptions) => AniDownloadHandle;
    search?: (query: string, atLeast: number, signal: AbortSignal) => Promise<AniRunResult<AnimeSearchResult[]>>;
    getSettings: () => Settings;
    defaultDownloadDir: string;
    ensureDirectory: (path: string) => void;
    fileSize: (path: string) => number | null;
    directoryExists: (path: string) => boolean;
    onEpisodeDownloaded?: (episodeId: number) => void;
    hasAudio?: (path: string) => Promise<boolean | null>;
    repairVideo?: (path: string) => Promise<RepairResult>;
    onJobUpdate: (job: AnimeJob) => void;
    onJobsUpdate?: (jobs: AnimeJob[]) => void;
    onLibraryChanged: () => void;
    onLibraryEntryChanged: (animeId: number) => void;
    onSeriesShifted?: (animeIds: number[]) => void;
    onHeldChange?: (held: boolean) => void;
    removeDirectory?: (path: string) => void;
    removeFile?: (path: string) => void;
    removePartials?: (directory: string) => void;
    moveFiles?: (from: string, to: string) => void;
    isSameFile?: (first: string, second: string) => boolean;
    platform?: NodeJS.Platform;
    sourceProvider?: () => string | null;
    baseDirectory?: () => string;
    canWriteTo?: (path: string) => boolean;
    isVolumeOffline?: (path: string) => boolean;
    volumeIdOfPath?: (path: string) => string | null;
    ensureSpace?: (targetPath: string, excludedVolumeIds: ReadonlySet<string>) => Promise<AnimeStorageFallbackChoice | null>;
    checkSpace?: (targetPath: string, excludedVolumeIds: ReadonlySet<string>) => Promise<StorageSpaceCheckResult>;
    fallbackVolume?: (failedPath: string, excludedVolumeIds: ReadonlySet<string>) => Promise<AnimeStorageFallbackChoice | null>;
    notifyStorageFull?: (failedPath: string, details?: StorageFullDetails) => void;
    resolveLocation?: (filePath: string) => { volumeId: string; relativePath: string } | null;
    onEpisodeLocationSaved?: (episodeId: number, filePath: string) => void;
    maxConcurrent?: number;
    startGapMs?: number;
    now?: () => number;
    autoRetryIntervalMs?: number;
    autoRetryMaxAttempts?: number;
    canAutoRetry?: () => boolean;
}

interface ServerFailures {
    skipped: string[];
    secondChance: string | null;
}

interface PendingReplacement {
    animeId: number;
    episodeNumber: string;
    filePath: string;
    stagingDir: string | null;
}

export const ANIME_SHUTDOWN_TIMEOUT_MS = 5000;
export const ANIME_MAX_TRIES = 3;
export const REPLACEMENT_FOLDER = 'replacement';
export const MAX_SERVER_FAILURES = 8;
export const START_GAP_MS = 2000;
export const TOO_MANY_WAIT_MS = 60_000;
export const AUTO_RETRY_BUSY_WAIT_MS = 60_000;
const LOCAL_PROBLEM = new RegExp(`${NO_SPACE_ERROR.source}|permission denied|read-only file system|input\\/output error|\\beio\\b|\\benodev\\b|no such device|device not configured`, 'i');
const FINAL_ERRORS: ReadonlySet<AniErrorCode> = new Set<AniErrorCode>(['BLOCKED', 'HELPER_MISSING', 'HELPER_FAILED', 'NO_RESULTS', 'NOT_MATCHED', 'NO_SOURCES', 'NO_SERVERS', 'EPISODE_NOT_RELEASED', 'INVALID_SELECTION', 'BINARY_MISSING']);

class SeasonOverflowError extends Error {}

function isNoSpaceError(error: AniError): boolean {
    return isNoSpaceMessage(error.raw);
}

function unknownError(error: unknown): AniError {
    return { code: 'UNKNOWN', raw: error instanceof Error ? error.message : String(error) };
}

function isActive(job: AnimeJob): boolean {
    return job.status === 'queued' || job.status === 'running';
}

export class AnimeDownloadQueue {
    private readonly jobs = new Map<number, AnimeJob>();
    private readonly handles = new Map<number, AniDownloadHandle>();
    private readonly lastReported = new Map<number, number>();
    private readonly currentParts = new Map<number, number>();
    private readonly downloadDirs = new Map<number, string>();
    private closed = false;
    private readonly pauseRequested = new Set<number>();
    private readonly tries = new Map<number, number>();
    private readonly serverFailures = new Map<number, ServerFailures>();
    private readonly usedServers = new Map<number, string>();
    private nextStartAt = 0;
    private nextStart: ReturnType<typeof setTimeout> | null = null;
    private held = false;
    private heldByFailure = false;
    private foldersMoving = false;
    private readonly startsWhileHeld = new Set<number>();
    private readonly pendingReplacements = new Map<number, PendingReplacement>();
    private readonly triedVolumes = new Map<number, Set<string>>();
    private readonly fallbackBases = new Map<number, string>();
    private readonly retryTimers = new Map<number, ReturnType<typeof setTimeout>>();
    private readonly deferredRetries = new Set<number>();

    constructor(private readonly deps: AnimeQueueDependencies) {}

    list(): AnimeJob[] {
        return [...this.jobs.values()];
    }

    pendingCount(): number {
        return this.list().filter(isActive).length;
    }

    isHeld(): boolean {
        return this.held;
    }

    setFoldersMoving(moving: boolean): void {
        this.foldersMoving = moving;
        if (!moving) {
            this.pump();
        }
    }

    enqueue(request: AnimeDownloadRequest): LibraryAnime | null {
        let refreshIds: number[] = [];
        let outcome: { anime: AnimeRecord; episodesToQueue: AnimeEpisodeRecord[] };
        try {
            outcome = this.deps.db.transaction(() => {
                const saved = this.deps.db.upsertAnime({ title: request.title, query: request.query, searchIndex: request.index, sourceId: request.sourceId ?? null, sourceProvider: this.deps.sourceProvider?.() ?? null });
                if (request.series && request.season) {
                    const sameExistingSeries = saved.series !== null && sameSeries(saved.series, request.series);
                    const nextSeasonName =
                        request.seasonName !== undefined ? request.seasonName : sameExistingSeries ? saved.seasonName : null;
                    const placed = this.deps.db.placeSeries(saved.id, request.series, request.season, nextSeasonName);
                    if (!placed.ok) {
                        throw new SeasonOverflowError();
                    }
                    const changedSelf =
                        !sameExistingSeries || saved.season !== request.season || saved.seasonName !== nextSeasonName;
                    refreshIds = changedSelf ? [saved.id, ...placed.shiftedIds] : placed.shiftedIds;
                }
                const toQueue: AnimeEpisodeRecord[] = [];
                request.episodes.forEach((number) => {
                    const episode = this.deps.db.ensureEpisode(saved.id, number);
                    if (episode.status !== 'done' && !this.isActiveJob(episode.id)) {
                        this.deps.db.clearAutoRetrySchedule(episode.id);
                        toQueue.push(episode);
                    }
                });
                return { anime: saved, episodesToQueue: toQueue };
            });
        } catch (error) {
            if (error instanceof SeasonOverflowError) {
                return null;
            }
            throw error;
        }
        if (refreshIds.length > 0) {
            this.deps.onSeriesShifted?.(refreshIds);
        }
        const queued = outcome.episodesToQueue.map((episode) => {
            return this.registerQueuedJob(outcome.anime, episode);
        });
        this.emitJobs(queued);
        this.deps.onLibraryChanged();
        this.pump();
        return this.deps.db.getLibraryAnime(outcome.anime.id);
    }

    addToLibrary(request: AnimeAddRequest): AnimeAddResponse {
        let shiftedIds: number[] = [];
        let anime: AnimeRecord;
        try {
            anime = this.deps.db.transaction(() => {
                const provider = this.deps.sourceProvider?.() ?? null;
                const known = this.deps.db.findAnimeForUpsert({ title: request.title, searchIndex: request.index, sourceId: request.sourceId ?? null, sourceProvider: provider });
                const joins = known === null && request.series !== null && request.season !== null;
                if (joins && !this.deps.db.canPlaceSeries(request.series as string, request.season as number, 0)) {
                    throw new SeasonOverflowError();
                }
                const saved = this.deps.db.upsertAnime({ title: request.title, query: request.query, searchIndex: request.index, sourceId: request.sourceId ?? null, sourceProvider: provider });
                if (joins) {
                    const placed = this.deps.db.placeSeries(saved.id, request.series, request.season, request.seasonName);
                    if (!placed.ok) {
                        throw new SeasonOverflowError();
                    }
                    shiftedIds = placed.shiftedIds;
                }
                this.deps.db.registerEpisodes(saved.id, request.episodes);
                return saved;
            });
        } catch (error) {
            if (error instanceof SeasonOverflowError) {
                return { ok: false, reason: 'season-overflow' };
            }
            throw error;
        }
        if (shiftedIds.length > 0) {
            this.deps.onSeriesShifted?.(shiftedIds);
        }
        this.deps.onLibraryChanged();
        return { ok: true, anime: this.deps.db.getLibraryAnime(anime.id) as LibraryAnime };
    }

    downloadMissing(animeIds: readonly number[]): void {
        const pairs: Array<{ anime: AnimeRecord; episode: AnimeEpisodeRecord }> = [];
        this.deps.db.transaction(() => {
            animeIds.forEach((animeId) => {
                const anime = this.deps.db.getAnime(animeId);
                if (!anime) {
                    return;
                }
                this.deps.db.getLibraryAnime(animeId)?.episodes.forEach((episode) => {
                    if (episode.status !== 'done' && !this.isActiveJob(episode.id)) {
                        const queuedEpisode = this.deps.db.ensureEpisode(anime.id, episode.number);
                        this.deps.db.clearAutoRetrySchedule(queuedEpisode.id);
                        pairs.push({ anime, episode: queuedEpisode });
                    }
                });
            });
        });
        const queued = pairs.map(({ anime, episode }) => {
            return this.registerQueuedJob(anime, episode);
        });
        if (queued.length > 0) {
            this.emitJobs(queued);
            this.deps.onLibraryChanged();
        }
        this.pump();
    }

    downloadEpisodes(animeId: number, numbers: readonly string[]): void {
        const anime = this.deps.db.getAnime(animeId);
        if (!anime) {
            return;
        }
        const episodesToQueue: AnimeEpisodeRecord[] = [];
        this.deps.db.transaction(() => {
            numbers.forEach((number) => {
                const existing = this.deps.db.getEpisodeByNumber(anime.id, number);
                if (existing !== null && (existing.status === 'done' || this.isActiveJob(existing.id))) {
                    return;
                }
                const episode = this.deps.db.ensureEpisode(anime.id, number);
                this.deps.db.enableAutoRetry(episode.id);
                episodesToQueue.push(episode);
            });
        });
        const queued = episodesToQueue.map((episode) => {
            this.forgetFailures(episode.id);
            return this.registerQueuedJob(anime, episode);
        });
        if (queued.length > 0) {
            this.emitJobs(queued);
            this.deps.onLibraryChanged();
        }
        this.pump();
    }

    stopAutoRetry(episodeId: number): void {
        this.clearAutoRetry(episodeId);
        const job = this.jobs.get(episodeId);
        if (job !== undefined && job.autoRetry !== undefined) {
            delete job.autoRetry;
            this.deps.onJobUpdate({ ...job });
        }
    }

    retry(episodeId: number): void {
        const episode = this.deps.db.getEpisode(episodeId);
        const anime = episode ? this.deps.db.getAnime(episode.animeId) : null;
        if (episode?.status === 'done' && this.jobs.get(episodeId)?.status === 'error') {
            this.redownload(episodeId);
            return;
        }
        if (!episode || !anime || episode.status === 'done' || this.isActiveJob(episodeId)) {
            return;
        }
        this.forgetFailures(episodeId);
        this.clearFallbackState(episodeId);
        if (this.heldByFailure) {
            this.setHeld(false);
        }
        this.queueEpisode(anime, this.deps.db.ensureEpisode(anime.id, episode.number));
        this.deps.onLibraryEntryChanged(anime.id);
        this.pump();
    }

    redownload(episodeId: number): void {
        if (this.closed) {
            return;
        }
        const episode = this.deps.db.getEpisode(episodeId);
        const anime = episode ? this.deps.db.getAnime(episode.animeId) : null;
        if (!episode || !anime || episode.status !== 'done' || this.isActiveJob(episodeId) || !this.canQueueReplacement(episode)) {
            return;
        }
        if (!this.isFileMissing(episode) && episode.filePath !== null) {
            this.pendingReplacements.set(episodeId, {
                animeId: anime.id,
                episodeNumber: episode.number,
                filePath: episode.filePath,
                stagingDir: null
            });
            this.deps.db.markForReplacement(episodeId);
        } else {
            this.deps.db.markForRedownload(episodeId);
        }
        this.queueEpisode(anime, this.deps.db.ensureEpisode(anime.id, episode.number));
        this.deps.onLibraryEntryChanged(anime.id);
        this.pump();
    }

    redownloadEpisodes(episodeIds: readonly number[]): void {
        if (this.closed || episodeIds.length === 0) {
            return;
        }
        const pairs: Array<{ anime: AnimeRecord; episode: AnimeEpisodeRecord }> = [];
        const animeCache = new Map<number, AnimeRecord | null>();
        this.deps.db.transaction(() => {
            episodeIds.forEach((episodeId) => {
                const episode = this.deps.db.getEpisode(episodeId);
                if (episode === null || episode.status !== 'done' || this.isActiveJob(episodeId) || !this.canQueueReplacement(episode)) {
                    return;
                }
                let anime = animeCache.get(episode.animeId);
                if (anime === undefined) {
                    anime = this.deps.db.getAnime(episode.animeId);
                    animeCache.set(episode.animeId, anime);
                }
                if (anime === null) {
                    return;
                }
                if (!this.isFileMissing(episode) && episode.filePath !== null) {
                    this.pendingReplacements.set(episodeId, {
                        animeId: anime.id,
                        episodeNumber: episode.number,
                        filePath: episode.filePath,
                        stagingDir: null
                    });
                    this.deps.db.markForReplacement(episodeId);
                } else {
                    this.deps.db.markForRedownload(episodeId);
                }
                const queuedEpisode = this.deps.db.ensureEpisode(anime.id, episode.number);
                this.deps.db.clearAutoRetrySchedule(queuedEpisode.id);
                pairs.push({ anime, episode: queuedEpisode });
            });
        });
        if (pairs.length === 0) {
            return;
        }
        const queued: AnimeJob[] = [];
        const touchedAnimeIds = new Set<number>();
        pairs.forEach(({ anime, episode }) => {
            this.forgetFailures(episode.id);
            this.clearFallbackState(episode.id);
            queued.push(this.registerQueuedJob(anime, episode));
            touchedAnimeIds.add(anime.id);
        });
        if (this.heldByFailure) {
            this.setHeld(false);
        }
        this.emitJobs(queued);
        if (touchedAnimeIds.size === 1) {
            const onlyAnimeId = touchedAnimeIds.values().next().value;
            if (onlyAnimeId !== undefined) {
                this.deps.onLibraryEntryChanged(onlyAnimeId);
            }
        } else {
            this.deps.onLibraryChanged();
        }
        this.pump();
    }

    restore(): void {
        this.deps.db.pausedEpisodes().forEach((episode) => {
            const anime = this.deps.db.getAnime(episode.animeId);
            if (anime === null || this.jobs.has(episode.id)) {
                return;
            }
            this.jobs.set(episode.id, { ...this.newJob(anime, episode), status: 'paused' });
        });
        this.deps.db.pruneFinishedAutoRetries();
        this.deps.db.autoRetryEpisodes().forEach(({ episode, retry }) => {
            const anime = this.deps.db.getAnime(episode.animeId);
            if (anime === null || this.jobs.has(episode.id)) {
                return;
            }
            const autoRetry = this.restoredAutoRetry(episode.id, retry);
            if (autoRetry === undefined) {
                return;
            }
            this.jobs.set(episode.id, { ...this.newJob(anime, episode), status: 'error', error: episode.error, autoRetry });
            this.armAutoRetry(episode.id, autoRetry.nextAt);
        });
    }

    pause(episodeId: number): void {
        const job = this.jobs.get(episodeId);
        const handle = this.handles.get(episodeId);
        if (job?.status !== 'running' || !handle) {
            return;
        }
        this.pauseRequested.add(episodeId);
        handle.cancel();
    }

    resume(episodeId: number): void {
        const episode = this.deps.db.getEpisode(episodeId);
        if (episode?.status !== 'paused') {
            return;
        }
        const anime = this.deps.db.getAnime(episode.animeId);
        if (anime === null || this.isActiveJob(episodeId)) {
            return;
        }
        if (this.held) {
            this.startsWhileHeld.add(episodeId);
        }
        this.forgetFailures(episodeId);
        this.clearFallbackState(episodeId);
        if (this.heldByFailure) {
            this.setHeld(false);
        }
        this.queueEpisode(anime, this.deps.db.ensureEpisode(anime.id, episode.number));
        this.deps.onLibraryEntryChanged(anime.id);
        this.pump();
    }

    private resumeJobs(targets: readonly AnimeJob[]): void {
        const pausedTargets = targets.filter((job) => {
            return job.status === 'paused';
        });
        if (pausedTargets.length === 0) {
            return;
        }
        const pairs: Array<{ anime: AnimeRecord; episode: AnimeEpisodeRecord }> = [];
        const animeCache = new Map<number, AnimeRecord | null>();
        this.deps.db.transaction(() => {
            pausedTargets.forEach((job) => {
                const episode = this.deps.db.getEpisode(job.episodeId);
                if (episode === null || episode.status !== 'paused' || this.isActiveJob(job.episodeId)) {
                    return;
                }
                let anime = animeCache.get(episode.animeId);
                if (anime === undefined) {
                    anime = this.deps.db.getAnime(episode.animeId);
                    animeCache.set(episode.animeId, anime);
                }
                if (anime === null) {
                    return;
                }
                const queuedEpisode = this.deps.db.ensureEpisode(anime.id, episode.number);
                this.deps.db.clearAutoRetrySchedule(queuedEpisode.id);
                pairs.push({ anime, episode: queuedEpisode });
            });
        });
        if (pairs.length === 0) {
            return;
        }
        if (this.heldByFailure) {
            this.setHeld(false);
        }
        const queued: AnimeJob[] = [];
        const touchedAnimeIds = new Set<number>();
        pairs.forEach(({ anime, episode }) => {
            if (this.held) {
                this.startsWhileHeld.add(episode.id);
            }
            this.forgetFailures(episode.id);
            this.clearFallbackState(episode.id);
            queued.push(this.registerQueuedJob(anime, episode));
            touchedAnimeIds.add(anime.id);
        });
        this.emitJobs(queued);
        touchedAnimeIds.forEach((animeId) => {
            this.deps.onLibraryEntryChanged(animeId);
        });
    }

    pauseAll(): void {
        this.heldByFailure = false;
        this.setHeld(true);
        this.startsWhileHeld.clear();
        this.list().forEach((job) => {
            if (job.status === 'running') {
                this.pause(job.episodeId);
            }
        });
        this.deps.onLibraryChanged();
    }

    resumeAll(): void {
        this.setHeld(false);
        this.startsWhileHeld.clear();
        this.resumeJobs(this.list());
        const deferred = [...this.deferredRetries];
        this.deferredRetries.clear();
        deferred.forEach((episodeId) => {
            this.triggerAutoRetry(episodeId);
        });
        this.pump();
    }

    pauseAnimes(animeIds: readonly number[]): void {
        const targets = this.jobsOfAnimes(animeIds);
        const runningIds: number[] = [];
        const waitingJobs: AnimeJob[] = [];
        targets.forEach((job) => {
            if (job.status === 'running') {
                runningIds.push(job.episodeId);
            } else if (job.status === 'queued') {
                waitingJobs.push(job);
            }
        });
        if (waitingJobs.length > 0) {
            this.deps.db.transaction(() => {
                waitingJobs.forEach((job) => {
                    this.deps.db.markPaused(job.episodeId);
                });
            });
        }
        runningIds.forEach((episodeId) => {
            this.pause(episodeId);
        });
        const paused = waitingJobs.map((job) => {
            this.startsWhileHeld.delete(job.episodeId);
            Object.assign(job, { status: 'paused' });
            return { ...job };
        });
        if (paused.length > 0 || runningIds.length > 0) {
            this.emitJobs(paused);
            this.deps.onLibraryChanged();
        }
    }

    resumeAnimes(animeIds: readonly number[]): void {
        this.resumeJobs(this.jobsOfAnimes(animeIds));
        this.pump();
    }

    cancelAnimes(animeIds: readonly number[]): void {
        const targets = this.jobsOfAnimes(animeIds).filter((job) => {
            return job.status === 'queued' || job.status === 'running' || job.status === 'paused';
        });
        if (targets.length === 0) {
            return;
        }
        const runningIds: number[] = [];
        const replacementJobs: AnimeJob[] = [];
        const regularJobs: AnimeJob[] = [];
        targets.forEach((job) => {
            if (this.handles.has(job.episodeId)) {
                runningIds.push(job.episodeId);
            } else if (this.pendingReplacements.has(job.episodeId)) {
                replacementJobs.push(job);
            } else {
                regularJobs.push(job);
            }
        });
        runningIds.forEach((episodeId) => {
            const handle = this.handles.get(episodeId);
            if (handle !== undefined) {
                this.pauseRequested.delete(episodeId);
                handle.cancel();
            }
        });
        const cancelled: AnimeJob[] = [];
        const touchedAnimeIds = new Set<number>();
        if (regularJobs.length > 0) {
            this.deps.db.transaction(() => {
                regularJobs.forEach((job) => {
                    this.deps.db.removeAutoRetry(job.episodeId);
                    this.deps.db.markFailed(job.episodeId, 'cancelled', null);
                });
            });
        }
        replacementJobs.forEach((job) => {
            const replacement = this.pendingReplacements.get(job.episodeId);
            if (replacement !== undefined) {
                this.abandonReplacement(job.episodeId, replacement);
            }
            this.startsWhileHeld.delete(job.episodeId);
            this.forgetFailures(job.episodeId);
            Object.assign(job, { status: 'cancelled' });
            cancelled.push({ ...job });
            touchedAnimeIds.add(job.animeId);
        });
        regularJobs.forEach((job) => {
            this.removePartial(job.animeId, job.episode, job.episodeId);
            this.startsWhileHeld.delete(job.episodeId);
            this.forgetFailures(job.episodeId);
            this.clearFallbackState(job.episodeId);
            this.clearRetryTimer(job.episodeId);
            this.deferredRetries.delete(job.episodeId);
            delete job.autoRetry;
            Object.assign(job, { status: 'cancelled' });
            cancelled.push({ ...job });
            touchedAnimeIds.add(job.animeId);
        });
        if (cancelled.length > 0) {
            this.emitJobs(cancelled);
            touchedAnimeIds.forEach((animeId) => {
                this.deps.onLibraryEntryChanged(animeId);
            });
        }
    }

    cancel(episodeId: number): void {
        const job = this.jobs.get(episodeId);
        if (!job || (!isActive(job) && job.status !== 'paused')) {
            return;
        }
        const handle = this.handles.get(episodeId);
        if (handle) {
            this.pauseRequested.delete(episodeId);
            handle.cancel();
            return;
        }
        const replacement = this.pendingReplacements.get(episodeId);
        if (replacement !== undefined) {
            this.abandonReplacement(episodeId, replacement);
            this.startsWhileHeld.delete(episodeId);
            this.forgetFailures(episodeId);
            this.update(job, { status: 'cancelled' });
            this.deps.onLibraryEntryChanged(job.animeId);
            return;
        }
        this.removePartial(job.animeId, job.episode, episodeId);
        this.startsWhileHeld.delete(episodeId);
        this.forgetFailures(episodeId);
        this.clearFallbackState(episodeId);
        this.clearAutoRetry(episodeId);
        delete job.autoRetry;
        this.deps.db.markFailed(episodeId, 'cancelled', null);
        this.update(job, { status: 'cancelled' });
        this.deps.onLibraryEntryChanged(job.animeId);
    }

    clearFinished(): void {
        this.list().forEach((job) => {
            if (!isActive(job) && job.status !== 'paused' && job.autoRetry === undefined) {
                this.clearFallbackState(job.episodeId);
                this.jobs.delete(job.episodeId);
            }
        });
    }

    forget(episodeIds: number[]): void {
        episodeIds.forEach((episodeId) => {
            const handle = this.handles.get(episodeId);
            const episode = this.deps.db.getEpisode(episodeId);
            const replacement = this.pendingReplacements.get(episodeId);
            if (replacement !== undefined) {
                this.abandonReplacement(episodeId, replacement);
                handle?.cancel();
            } else if (handle) {
                handle.cancel();
            } else if (episode && episode.status !== 'done') {
                this.removePartial(episode.animeId, episode.number, episodeId);
            }
            this.clearAutoRetry(episodeId);
            this.jobs.delete(episodeId);
            this.lastReported.delete(episodeId);
            this.currentParts.delete(episodeId);
            this.pauseRequested.delete(episodeId);
            this.startsWhileHeld.delete(episodeId);
            this.clearFallbackState(episodeId);
            this.forgetFailures(episodeId);
        });
        this.pump();
    }

    hasRunsToEnd(): boolean {
        return this.handles.size > 0;
    }

    async shutdown(timeoutMs: number = ANIME_SHUTDOWN_TIMEOUT_MS): Promise<void> {
        this.closed = true;
        if (this.nextStart !== null) {
            clearTimeout(this.nextStart);
        }
        this.retryTimers.forEach((timer) => {
            clearTimeout(timer);
        });
        this.retryTimers.clear();
        this.deferredRetries.clear();
        this.pendingReplacements.forEach((_replacement, episodeId) => {
            this.deps.db.keepOldVideo(episodeId);
        });
        if (this.held) {
            this.list().forEach((job) => {
                if (job.status === 'queued' && !this.handles.has(job.episodeId)) {
                    const episode = this.deps.db.getEpisode(job.episodeId);
                    if (episode !== null && episode.status !== 'done') {
                        this.deps.db.markPaused(job.episodeId);
                    }
                }
            });
        }
        const ending: Array<Promise<unknown>> = [];
        const discarded: string[] = [];
        this.handles.forEach((handle, episodeId) => {
            const directory = this.downloadDirs.get(episodeId);
            if (this.pauseRequested.has(episodeId) && !this.pendingReplacements.has(episodeId)) {
                this.deps.db.markPaused(episodeId);
            } else if (directory !== undefined) {
                discarded.push(directory);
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
        discarded.forEach((directory) => {
            this.clearDirectory(directory);
        });
    }

    private jobsOfAnimes(animeIds: readonly number[]): AnimeJob[] {
        const wanted = new Set(animeIds);
        return this.list().filter((job) => {
            return wanted.has(job.animeId);
        });
    }

    private setHeld(held: boolean): void {
        this.heldByFailure = held && this.heldByFailure;
        if (this.held !== held) {
            this.held = held;
            this.deps.onHeldChange?.(held);
        }
    }

    private canStart(job: AnimeJob): boolean {
        if (job.status !== 'queued' || this.handles.has(job.episodeId)) {
            return false;
        }
        return !this.held || this.startsWhileHeld.has(job.episodeId);
    }

    private isActiveJob(episodeId: number): boolean {
        const job = this.jobs.get(episodeId);
        return job !== undefined && isActive(job);
    }

    private newJob(anime: AnimeRecord, episode: AnimeEpisodeRecord): AnimeJob {
        return {
            episodeId: episode.id,
            animeId: anime.id,
            animeTitle: anime.title,
            episode: episode.number,
            status: 'queued',
            percent: 0,
            speed: '',
            eta: '',
            error: null,
            parts: null,
            postProcess: null,
            postProcessSteps: []
        };
    }

    private isFileMissing(episode: AnimeEpisodeRecord): boolean {
        return episode.filePath === null || this.deps.fileSize(episode.filePath) === null;
    }

    private canQueueReplacement(episode: AnimeEpisodeRecord): boolean {
        if (this.isFileMissing(episode)) {
            return true;
        }
        return episode.noAudio && episode.filePath !== null && this.deps.removeFile !== undefined;
    }

    private abandonReplacement(episodeId: number, replacement: PendingReplacement): void {
        this.pendingReplacements.delete(episodeId);
        this.deps.db.keepOldVideo(episodeId);
        if (replacement.stagingDir !== null && !this.handles.has(episodeId)) {
            this.clearDirectory(replacement.stagingDir);
        }
    }

    private stagingDirectoryOf(replacement: PendingReplacement, directory: string, platform: NodeJS.Platform): string {
        if (replacement.stagingDir === null) {
            replacement.stagingDir = (platform === 'win32' ? win32 : posix).join(directory, REPLACEMENT_FOLDER);
            if (this.deps.directoryExists(replacement.stagingDir)) {
                this.clearDirectory(replacement.stagingDir);
            }
        }
        return replacement.stagingDir;
    }

    private emitJobs(jobs: AnimeJob[]): void {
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

    private registerQueuedJob(anime: AnimeRecord, episode: AnimeEpisodeRecord): AnimeJob {
        this.clearRetryTimer(episode.id);
        const job = this.newJob(anime, episode);
        this.jobs.set(episode.id, job);
        return { ...job };
    }

    private queueEpisode(anime: AnimeRecord, episode: AnimeEpisodeRecord): void {
        if (episode.status === 'done' || this.isActiveJob(episode.id)) {
            return;
        }
        this.deps.db.clearAutoRetrySchedule(episode.id);
        this.deps.onJobUpdate(this.registerQueuedJob(anime, episode));
    }

    private clearFallbackState(episodeId: number): void {
        this.triedVolumes.delete(episodeId);
        this.fallbackBases.delete(episodeId);
    }

    private recordTriedVolume(episodeId: number, path: string): Set<string> {
        const tried = this.triedVolumes.get(episodeId) ?? new Set<string>();
        const volumeId = this.deps.volumeIdOfPath?.(path) ?? null;
        if (volumeId !== null) {
            tried.add(volumeId);
        }
        this.triedVolumes.set(episodeId, tried);
        return tried;
    }

    private directoryForBase(anime: AnimeRecord, episode: string, baseDirectory: string, platform: NodeJS.Platform): string {
        const animeDirectory =
            anime.series !== null && anime.season !== null
                ? seasonDownloadDirectory(baseDirectory, anime.series, anime.season, anime.title, platform)
                : animeDownloadDirectory(baseDirectory, anime.title, platform);
        return episodeDownloadDirectory(animeDirectory, episode, platform);
    }

    private downloadDirectoryOf(anime: AnimeRecord, episode: string, platform: NodeJS.Platform, episodeId?: number): string {
        const fallbackBase = episodeId === undefined ? undefined : this.fallbackBases.get(episodeId);
        if (fallbackBase !== undefined) {
            return this.directoryForBase(anime, episode, fallbackBase, platform);
        }
        const animeDirectory = this.existingAnimeDirectory(anime.id, platform) ?? this.newAnimeDirectory(anime, this.deps.getSettings(), platform);
        return episodeDownloadDirectory(animeDirectory, episode, platform);
    }

    discardPartials(animeIds: readonly number[]): void {
        const platform = this.deps.platform ?? process.platform;
        animeIds.forEach((animeId) => {
            const anime = this.deps.db.getLibraryAnime(animeId);
            anime?.episodes.forEach((episode) => {
                if (episode.status !== 'done' && !this.handles.has(episode.id)) {
                    this.deps.removePartials?.(this.downloadDirectoryOf(anime, episode.number, platform, episode.id));
                }
            });
        });
    }

    private clearDirectory(path: string): void {
        if (this.deps.isVolumeOffline?.(path) === true) {
            return;
        }
        try {
            this.deps.removeDirectory?.(path);
        } catch {
            return;
        }
    }

    private removePartial(animeId: number, episode: string, episodeId?: number): void {
        const anime = this.deps.db.getAnime(animeId);
        if (anime) {
            const directory = this.downloadDirectoryOf(anime, episode, this.deps.platform ?? process.platform, episodeId);
            this.clearDirectory(directory);
        }
    }

    private update(job: AnimeJob, changes: Partial<AnimeJob>): void {
        Object.assign(job, changes);
        this.deps.onJobUpdate({ ...job });
    }

    private forgetFailures(episodeId: number): void {
        this.tries.delete(episodeId);
        this.serverFailures.delete(episodeId);
        this.usedServers.delete(episodeId);
    }

    private startLater(milliseconds: number): void {
        this.nextStart ??= setTimeout(() => {
            this.nextStart = null;
            this.pump();
        }, milliseconds);
    }

    private pump(): void {
        if (this.closed || this.foldersMoving) {
            return;
        }
        const limit = this.deps.maxConcurrent ?? CONCURRENT_DOWNLOADS;
        let running = this.handles.size;
        for (const job of this.jobs.values()) {
            if (running >= limit) {
                return;
            }
            if (!this.canStart(job)) {
                continue;
            }
            const wait = this.nextStartAt - Date.now();
            if (wait > 0) {
                this.startLater(wait);
                return;
            }
            if (this.launch(job)) {
                running += 1;
                this.nextStartAt = Date.now() + (this.deps.startGapMs ?? 0);
            }
        }
    }

    private handleDownloadOutcome(
        job: AnimeJob,
        anime: AnimeRecord,
        downloadDir: string,
        platform: NodeJS.Platform,
        result: AniRunResult<{ filePath: string | null }>,
        progressed: boolean,
        paused: boolean,
        skipClearDirectory = false
    ): void {
        if (this.jobs.get(job.episodeId) !== job) {
            if (!skipClearDirectory) {
                this.clearDirectory(downloadDir);
            }
            this.pump();
            return;
        }
        const unfinished = this.pendingReplacements.get(job.episodeId);
        if (result.status === 'cancelled' && unfinished !== undefined && (!paused || this.closed)) {
            this.abandonReplacement(job.episodeId, unfinished);
            if (!skipClearDirectory && !this.closed && unfinished.stagingDir === null) {
                this.clearDirectory(downloadDir);
            }
            this.clearFallbackState(job.episodeId);
            this.update(job, { status: 'cancelled', speed: '', eta: '', postProcess: null });
        } else if (result.status === 'cancelled' && paused) {
            this.deps.db.markPaused(job.episodeId);
            this.update(job, { status: 'paused', speed: '', eta: '', postProcess: null });
        } else if (result.status === 'cancelled') {
            if (!this.closed) {
                if (!skipClearDirectory) {
                    this.clearDirectory(downloadDir);
                }
                this.clearAutoRetry(job.episodeId);
                this.clearFallbackState(job.episodeId);
            }
            delete job.autoRetry;
            if (!this.closed || this.deps.db.getAutoRetry(job.episodeId) === null) {
                this.deps.db.markFailed(job.episodeId, 'cancelled', null);
            }
            this.update(job, { status: 'cancelled', speed: '', eta: '', postProcess: null });
        } else if (result.status === 'error') {
            this.onFailure(job, result.error, progressed);
        } else {
            this.finishDownloaded(job, result.value.filePath, downloadDir, anime.title, platform);
        }
        if (job.status !== 'queued') {
            this.startsWhileHeld.delete(job.episodeId);
        }
        this.deps.onLibraryEntryChanged(job.animeId);
        this.pump();
    }

    private tryReactiveFallback(job: AnimeJob, failedDir: string, error: AniError): void {
        const fallbackVolume = this.deps.fallbackVolume;
        if (fallbackVolume === undefined) {
            this.deps.notifyStorageFull?.(failedDir);
            this.forgetFailures(job.episodeId);
            this.clearFallbackState(job.episodeId);
            this.finishWithError(job, error);
            this.startsWhileHeld.delete(job.episodeId);
            this.deps.onLibraryEntryChanged(job.animeId);
            this.pump();
            return;
        }
        let cancelled = false;
        const cancelFn = (): void => {
            cancelled = true;
        };
        const tried = this.recordTriedVolume(job.episodeId, failedDir);
        const resultPromise = fallbackVolume(failedDir, tried)
            .catch(() => {
                return null;
            })
            .then((fallback): AniRunResult<{ filePath: string | null }> => {
                if (this.handles.get(job.episodeId)?.cancel === cancelFn) {
                    this.handles.delete(job.episodeId);
                }
                this.downloadDirs.delete(job.episodeId);
                const paused = this.pauseRequested.delete(job.episodeId);
                if (this.jobs.get(job.episodeId) !== job) {
                    this.clearDirectory(failedDir);
                    this.pump();
                    return { status: 'cancelled' };
                }
                if (cancelled || paused || this.closed) {
                    const replacement = this.pendingReplacements.get(job.episodeId);
                    if (replacement !== undefined && (!paused || this.closed)) {
                        this.abandonReplacement(job.episodeId, replacement);
                        this.clearFallbackState(job.episodeId);
                        this.update(job, { status: 'cancelled', speed: '', eta: '', postProcess: null });
                    } else if (paused && !this.closed) {
                        this.deps.db.markPaused(job.episodeId);
                        this.update(job, { status: 'paused', speed: '', eta: '', postProcess: null });
                    } else {
                        if (!this.closed) {
                            this.clearDirectory(failedDir);
                            this.clearAutoRetry(job.episodeId);
                            this.clearFallbackState(job.episodeId);
                        }
                        delete job.autoRetry;
                        if (!this.closed || this.deps.db.getAutoRetry(job.episodeId) === null) {
                            this.deps.db.markFailed(job.episodeId, 'cancelled', null);
                        }
                        this.update(job, { status: 'cancelled', speed: '', eta: '', postProcess: null });
                    }
                    this.startsWhileHeld.delete(job.episodeId);
                    this.deps.onLibraryEntryChanged(job.animeId);
                    this.pump();
                    return { status: 'cancelled' };
                }
                if (fallback !== null && !tried.has(fallback.volumeId)) {
                    this.clearDirectory(failedDir);
                    const replacement = this.pendingReplacements.get(job.episodeId);
                    if (replacement !== undefined && replacement.stagingDir !== null) {
                        this.clearDirectory(replacement.stagingDir);
                        replacement.stagingDir = null;
                    }
                    this.fallbackBases.set(job.episodeId, fallback.rootPath);
                    this.forgetFailures(job.episodeId);
                    this.queueAgain(job);
                    this.deps.onLibraryEntryChanged(job.animeId);
                    this.pump();
                    return { status: 'cancelled' };
                }
                this.deps.notifyStorageFull?.(failedDir);
                this.clearFallbackState(job.episodeId);
                this.forgetFailures(job.episodeId);
                this.finishWithError(job, error);
                this.startsWhileHeld.delete(job.episodeId);
                this.deps.onLibraryEntryChanged(job.animeId);
                this.pump();
                return { status: 'error', error };
            });
        this.handles.set(job.episodeId, { result: resultPromise, cancel: cancelFn });
        this.downloadDirs.set(job.episodeId, failedDir);
    }

    private startActualDownload(job: AnimeJob, anime: AnimeRecord, downloadDir: string, platform: NodeJS.Platform): boolean {
        const { db } = this.deps;
        try {
            this.deps.ensureDirectory(downloadDir);
        } catch (error) {
            if (isNoSpaceCode(error) && this.deps.fallbackVolume !== undefined) {
                this.tryReactiveFallback(job, downloadDir, unknownError(error));
                return true;
            }
            if (isNoSpaceCode(error)) {
                this.deps.notifyStorageFull?.(downloadDir);
            }
            this.clearFallbackState(job.episodeId);
            this.finishWithError(job, unknownError(error));
            this.startsWhileHeld.delete(job.episodeId);
            this.deps.onLibraryEntryChanged(job.animeId);
            return false;
        }
        db.markDownloading(job.episodeId);
        this.usedServers.delete(job.episodeId);
        this.lastReported.delete(job.episodeId);
        this.currentParts.delete(job.episodeId);
        this.update(job, { status: 'running', postProcess: null, postProcessSteps: [] });
        this.deps.onLibraryEntryChanged(job.animeId);
        const downloadOptions: AniDownloadOptions = {
            query: anime.query,
            index: anime.searchIndex,
            episode: job.episode,
            ...(anime.sourceId === null ? {} : { sourceId: anime.sourceId }),
            downloadDir,
            skipServers: [...(this.serverFailures.get(job.episodeId)?.skipped ?? [])],
            onServer: (server) => {
                this.usedServers.set(job.episodeId, server);
            },
            onProgress: (progress) => {
                this.reportProgress(job, progress);
            },
            onPart: (part) => {
                this.startPart(job, part);
            },
            onJoin: () => {
                this.startJoin(job);
            }
        };
        const handle =
            this.deps.search === undefined
                ? this.deps.download(downloadOptions)
                : this.findAndDownload(anime, downloadOptions, this.deps.search);
        this.handles.set(job.episodeId, handle);
        this.downloadDirs.set(job.episodeId, downloadDir);
        void handle.result.then((result) => {
            this.handles.delete(job.episodeId);
            this.downloadDirs.delete(job.episodeId);
            const progressed = (this.lastReported.get(job.episodeId) ?? 0) > 0 || (this.currentParts.get(job.episodeId) ?? 0) > 0;
            this.currentParts.delete(job.episodeId);
            const paused = this.pauseRequested.delete(job.episodeId);
            if (
                result.status === 'error' &&
                !paused &&
                !this.closed &&
                this.jobs.get(job.episodeId) === job &&
                isNoSpaceError(result.error)
            ) {
                this.tryReactiveFallback(job, downloadDir, result.error);
                return;
            }
            this.handleDownloadOutcome(job, anime, downloadDir, platform, result, progressed, paused);
        });
        return true;
    }

    private launch(job: AnimeJob): boolean {
        const { db } = this.deps;
        this.deps.sourceProvider?.();
        const anime = db.getAnime(job.animeId);
        if (!anime) {
            this.pendingReplacements.delete(job.episodeId);
            this.clearFallbackState(job.episodeId);
            this.jobs.delete(job.episodeId);
            return false;
        }
        const platform = this.deps.platform ?? process.platform;
        const episodeDir = this.downloadDirectoryOf(anime, job.episode, platform, job.episodeId);
        const replacement = this.pendingReplacements.get(job.episodeId);
        const useStaging = replacement !== undefined && !this.fallbackBases.has(job.episodeId);
        const downloadDir = useStaging ? this.stagingDirectoryOf(replacement, episodeDir, platform) : episodeDir;
        if (this.deps.canWriteTo?.(downloadDir) === false) {
            this.clearFallbackState(job.episodeId);
            this.finishWithError(job, { code: 'UNKNOWN', raw: 'The storage volume is offline. Reconnect it before downloading.' });
            this.startsWhileHeld.delete(job.episodeId);
            this.deps.onLibraryEntryChanged(job.animeId);
            return false;
        }
        const { checkSpace, ensureSpace } = this.deps;
        if (checkSpace === undefined && ensureSpace === undefined) {
            return this.startActualDownload(job, anime, downloadDir, platform);
        }
        let cancelled = false;
        const excluded = new Set(this.triedVolumes.get(job.episodeId));
        const cancelFn = (): void => {
            cancelled = true;
        };
        let spacePromise: Promise<StorageSpaceCheckResult>;
        if (checkSpace !== undefined) {
            spacePromise = checkSpace(downloadDir, excluded);
        } else if (ensureSpace !== undefined) {
            spacePromise = ensureSpace(downloadDir, excluded).then((fallback): StorageSpaceCheckResult => {
                return { ok: true, fallback };
            });
        } else {
            return this.startActualDownload(job, anime, downloadDir, platform);
        }
        const resultPromise = spacePromise
            .catch((): StorageSpaceCheckResult => {
                return { ok: true, fallback: null };
            })
            .then((spaceResult): AniRunResult<{ filePath: string | null }> => {
                if (this.handles.get(job.episodeId)?.cancel === cancelFn) {
                    this.handles.delete(job.episodeId);
                }
                const paused = this.pauseRequested.delete(job.episodeId);
                if (this.jobs.get(job.episodeId) !== job) {
                    this.pump();
                    return { status: 'cancelled' };
                }
                if (cancelled || paused || this.closed) {
                    this.handleDownloadOutcome(job, anime, downloadDir, platform, { status: 'cancelled' }, false, paused, true);
                    return { status: 'cancelled' };
                }
                if (!spaceResult.ok) {
                    this.deps.notifyStorageFull?.(downloadDir, {
                        volumeId: spaceResult.volumeId,
                        volumeLabel: spaceResult.volumeLabel,
                        freeBytes: spaceResult.freeBytes,
                        requiredBytes: spaceResult.requiredBytes
                    });
                    this.clearFallbackState(job.episodeId);
                    this.forgetFailures(job.episodeId);
                    this.finishWithError(job, {
                        code: 'UNKNOWN',
                        raw: insufficientSpaceMessage(spaceResult.volumeLabel)
                    });
                    this.startsWhileHeld.delete(job.episodeId);
                    this.deps.onLibraryEntryChanged(job.animeId);
                    this.pump();
                    return { status: 'cancelled' };
                }
                const fallback = spaceResult.fallback;
                let nextDir = downloadDir;
                if (fallback !== null && !excluded.has(fallback.volumeId)) {
                    this.recordTriedVolume(job.episodeId, downloadDir);
                    if (replacement !== undefined && replacement.stagingDir !== null) {
                        this.clearDirectory(replacement.stagingDir);
                        replacement.stagingDir = null;
                    }
                    this.fallbackBases.set(job.episodeId, fallback.rootPath);
                    nextDir = this.directoryForBase(anime, job.episode, fallback.rootPath, platform);
                }
                if (this.foldersMoving) {
                    this.queueAgain(job);
                    this.deps.onLibraryEntryChanged(job.animeId);
                    return { status: 'cancelled' };
                }
                if (this.deps.canWriteTo?.(nextDir) === false) {
                    this.clearFallbackState(job.episodeId);
                    this.finishWithError(job, { code: 'UNKNOWN', raw: 'The storage volume is offline. Reconnect it before downloading.' });
                    this.startsWhileHeld.delete(job.episodeId);
                    this.deps.onLibraryEntryChanged(job.animeId);
                    this.pump();
                    return { status: 'cancelled' };
                }
                if (!this.startActualDownload(job, anime, nextDir, platform)) {
                    this.pump();
                }
                return { status: 'cancelled' };
            });
        this.handles.set(job.episodeId, { result: resultPromise, cancel: cancelFn });
        this.update(job, { status: 'running', postProcess: null, postProcessSteps: [] });
        return true;
    }

    private findAndDownload(
        anime: AnimeRecord,
        options: AniDownloadOptions,
        search: NonNullable<AnimeQueueDependencies['search']>
    ): AniDownloadHandle {
        const cancellation = new AbortController();
        let inner: AniDownloadHandle | null = anime.searchIndex < 1 ? null : this.deps.download(options);
        const download = async (): Promise<AniRunResult<{ filePath: string | null }>> => {
            const known = await inner?.result;
            if (known !== undefined && (known.status !== 'error' || known.error.code !== 'NOT_MATCHED')) {
                return known;
            }
            const found = await findInSource({ ...anime, searchIndex: 0 }, this.deps.db.uniqueAnilistId(anime.id), (query, atLeast) => {
                return cancellation.signal.aborted ? Promise.resolve({ status: 'cancelled' }) : search(query, atLeast, cancellation.signal);
            });
            if (cancellation.signal.aborted) {
                return { status: 'cancelled' };
            }
            if (found.status !== 'done') {
                return found;
            }
            if (found.value === null || !this.deps.db.saveSource(anime.id, found.value, this.deps.sourceProvider?.() ?? null)) {
                return { status: 'error', error: NOT_MATCHED_ERROR };
            }
            const { query, result } = found.value;
            inner = this.deps.download({ ...options, query, index: result.index, sourceId: result.sourceId });
            return inner.result;
        };
        return {
            result: download().catch((error: unknown) => {
                return { status: 'error', error: unknownError(error) };
            }),
            cancel: (): void => {
                cancellation.abort();
                inner?.cancel();
            }
        };
    }

    private foldersOfOtherAnime(animeId: number, platform: NodeJS.Platform): Set<string> {
        const folders = new Set<string>();
        this.deps.db.list().forEach((other) => {
            if (other.id === animeId) {
                return;
            }
            other.episodes.forEach((episode) => {
                if (episode.status === 'done' && episode.filePath !== null) {
                    folders.add(pathKey(animeFolderOf(episode.filePath, episode.number, platform), platform));
                }
            });
        });
        this.pendingReplacements.forEach((replacement) => {
            if (replacement.animeId !== animeId) {
                folders.add(pathKey(animeFolderOf(replacement.filePath, replacement.episodeNumber, platform), platform));
            }
        });
        this.downloadDirs.forEach((dir, episodeId) => {
            const job = this.jobs.get(episodeId);
            if (job !== undefined && job.animeId !== animeId) {
                folders.add(pathKey((platform === 'win32' ? win32 : posix).dirname(dir), platform));
            }
        });
        return folders;
    }

    private freeSeriesDirectory(anime: AnimeRecord, baseDirectory: string, series: string, season: number, platform: NodeJS.Platform): string {
        const preferred = seasonDownloadDirectory(baseDirectory, series, season, anime.title, platform);
        const taken = this.foldersOfOtherAnime(anime.id, platform);
        if (!taken.has(pathKey(preferred, platform))) {
            return preferred;
        }
        for (let slot = 1; slot <= taken.size + 1; slot += 1) {
            const candidate = seasonDownloadDirectory(baseDirectory, series, slot, anime.title, platform);
            if (!taken.has(pathKey(candidate, platform))) {
                return candidate;
            }
        }
        return seasonDownloadDirectory(baseDirectory, series, taken.size + 2, anime.title, platform);
    }

    private newAnimeDirectory(anime: AnimeRecord, settings: Settings, platform: NodeJS.Platform): string {
        const baseDirectory = this.deps.baseDirectory?.() ?? animeBaseDirectory(settings, this.deps.defaultDownloadDir, platform);
        if (anime.series !== null && anime.season !== null) {
            return this.freeSeriesDirectory(anime, baseDirectory, anime.series, anime.season, platform);
        }
        return animeDownloadDirectory(baseDirectory, anime.title, platform);
    }

    private existingAnimeDirectory(animeId: number, platform: NodeJS.Platform): string | null {
        const downloaded = this.deps.db.getLibraryAnime(animeId)?.episodes.find((episode) => {
            return episode.status === 'done' && episode.filePath !== null && episodeFolderOf(episode.filePath, episode.number, platform) !== null;
        });
        if (downloaded?.filePath && this.deps.isVolumeOffline?.(downloaded.filePath) !== true) {
            const folder = animeFolderOf(downloaded.filePath, downloaded.number, platform);
            if (this.deps.directoryExists(folder)) {
                return folder;
            }
        }
        for (const replacement of this.pendingReplacements.values()) {
            if (
                replacement.animeId === animeId &&
                episodeFolderOf(replacement.filePath, replacement.episodeNumber, platform) !== null &&
                this.deps.isVolumeOffline?.(replacement.filePath) !== true
            ) {
                const folder = animeFolderOf(replacement.filePath, replacement.episodeNumber, platform);
                if (this.deps.directoryExists(folder)) {
                    return folder;
                }
            }
        }
        return null;
    }

    private reportProgress(job: AnimeJob, progress: AniDownloadProgress): void {
        const last = this.lastReported.get(job.episodeId) ?? 0;
        if (progress.percent < 100 && Math.abs(progress.percent - last) < MIN_PERCENT_STEP) {
            return;
        }
        this.lastReported.set(job.episodeId, progress.percent);
        this.update(job, { percent: progress.percent, speed: progress.speed ?? '', eta: progress.eta ?? '', parts: this.partsAfter(job, progress.percent) });
    }

    private startPart(job: AnimeJob, part: AniPartStart): void {
        this.currentParts.set(job.episodeId, part.index);
        this.lastReported.delete(job.episodeId);
        const parts = part.kinds.map((kind, position): DownloadPart => {
            return { kind, percent: position < part.index ? 100 : 0 };
        });
        this.update(job, { parts });
    }

    private startJoin(job: AnimeJob): void {
        const parts = job.parts?.map((part): DownloadPart => {
            return { ...part, percent: 100 };
        }) ?? null;
        this.update(job, { parts, percent: 100, speed: '', eta: '', postProcess: ANIME_JOIN_STEP, postProcessSteps: [...job.postProcessSteps, ANIME_JOIN_STEP] });
    }

    private partsAfter(job: AnimeJob, percent: number): DownloadPart[] | null {
        const index = this.currentParts.get(job.episodeId);
        if (job.parts === null || index === undefined) {
            return job.parts;
        }
        return job.parts.map((part, position) => {
            return position === index ? { ...part, percent: Math.min(100, Math.max(0, percent)) } : part;
        });
    }

    private hasQueuedJob(exceptEpisodeId: number): boolean {
        for (const candidate of this.jobs.values()) {
            if (candidate.episodeId !== exceptEpisodeId && candidate.status === 'queued') {
                return true;
            }
        }
        return false;
    }

    private queueAgain(job: AnimeJob): void {
        this.deps.db.ensureEpisode(job.animeId, job.episode);
        this.update(job, { status: 'queued', speed: '', eta: '', error: null, postProcess: null });
    }

    private changeServer(job: AnimeJob, error: AniError, server: string, progressed: boolean): void {
        const failures = this.serverFailures.get(job.episodeId) ?? { skipped: [], secondChance: null };
        this.serverFailures.set(job.episodeId, failures);
        if (progressed && failures.secondChance !== server) {
            failures.secondChance = server;
            this.queueAgain(job);
            return;
        }
        failures.skipped.push(server);
        if (failures.skipped.length >= MAX_SERVER_FAILURES) {
            this.forgetFailures(job.episodeId);
            this.finishWithError(job, { ...error, code: 'NO_SERVERS' });
            return;
        }
        this.queueAgain(job);
    }

    private onFailure(job: AnimeJob, error: AniError, progressed: boolean): void {
        const server = this.usedServers.get(job.episodeId);
        if (server !== undefined && !FINAL_ERRORS.has(error.code) && !LOCAL_PROBLEM.test(error.raw)) {
            this.changeServer(job, error, server, progressed);
            return;
        }
        const tries = (this.tries.get(job.episodeId) ?? 0) + 1;
        if (FINAL_ERRORS.has(error.code) || isNoSpaceError(error) || tries >= ANIME_MAX_TRIES) {
            this.forgetFailures(job.episodeId);
            this.finishWithError(job, error);
            if (isSiteClosed(error.code) && this.hasQueuedJob(job.episodeId)) {
                this.rescheduleHeldAutoRetries(job.episodeId, error);
                this.startsWhileHeld.clear();
                this.heldByFailure = !this.held || this.heldByFailure;
                this.setHeld(true);
            }
            return;
        }
        this.tries.set(job.episodeId, tries);
        if (error.code === 'TOO_MANY_REQUESTS') {
            this.nextStartAt = Date.now() + tries * TOO_MANY_WAIT_MS;
        }
        this.queueAgain(job);
    }

    private finishDownloaded(job: AnimeJob, filePath: string | null, downloadDir: string, title: string, platform: NodeJS.Platform): void {
        const path = filePath ?? (platform === 'win32' ? win32 : posix).join(downloadDir, animeFileName(title, job.episode));
        const size = this.deps.fileSize(path);
        if (size === null) {
            this.finishWithError(job, { code: 'UNKNOWN', raw: `The downloaded file was not found: ${path}` });
            return;
        }
        const wasReplacement = this.pendingReplacements.has(job.episodeId);
        let finalPath: string;
        try {
            finalPath = this.putInPlace(job.episodeId, path, platform);
        } catch (error) {
            this.finishWithError(job, unknownError(error));
            return;
        }
        this.forgetFailures(job.episodeId);
        this.clearFallbackState(job.episodeId);
        this.clearAutoRetry(job.episodeId);
        if (this.heldByFailure) {
            this.setHeld(false);
        }
        const location = this.deps.resolveLocation?.(finalPath) ?? null;
        this.deps.db.markDone(job.episodeId, finalPath, size, location, wasReplacement);
        if (location === null) {
            this.deps.onEpisodeLocationSaved?.(job.episodeId, finalPath);
        }
        this.tellDownloaded(job.episodeId);
        this.update(job, { status: 'done', percent: 100, speed: '', eta: '', postProcess: null });
        this.jobs.delete(job.episodeId);
        void this.afterDownload(job.animeId, job.episodeId, finalPath);
    }

    private putInPlace(episodeId: number, path: string, platform: NodeJS.Platform): string {
        const replacement = this.pendingReplacements.get(episodeId);
        if (replacement === undefined) {
            return path;
        }
        if (replacement.stagingDir === null) {
            this.pendingReplacements.delete(episodeId);
            if (
                this.deps.isVolumeOffline?.(replacement.filePath) !== true &&
                path !== replacement.filePath &&
                this.deps.isSameFile?.(replacement.filePath, path) !== true
            ) {
                this.removeOldVideo(replacement.filePath);
            }
            return path;
        }
        const { dirname, basename, join } = platform === 'win32' ? win32 : posix;
        const directory = dirname(replacement.stagingDir);
        this.deps.moveFiles?.(replacement.stagingDir, directory);
        this.pendingReplacements.delete(episodeId);
        this.clearDirectory(replacement.stagingDir);
        const finalPath = join(directory, basename(path));
        if (finalPath !== replacement.filePath && this.deps.isSameFile?.(replacement.filePath, finalPath) !== true) {
            this.removeOldVideo(replacement.filePath);
        }
        return finalPath;
    }

    private removeOldVideo(path: string): void {
        try {
            this.deps.removeFile?.(path);
        } catch {
            return;
        }
    }

    private tellDownloaded(episodeId: number): void {
        try {
            this.deps.onEpisodeDownloaded?.(episodeId);
        } catch {
            return;
        }
    }

    private async afterDownload(animeId: number, episodeId: number, path: string): Promise<void> {
        await this.repairVideo(animeId, episodeId, path);
        await this.checkAudio(animeId, episodeId, path);
    }

    private async repairVideo(animeId: number, episodeId: number, path: string): Promise<void> {
        if (!this.deps.repairVideo) {
            return;
        }
        try {
            const result = await this.deps.repairVideo(path);
            if (result.status === 'repaired') {
                this.deps.db.updateFileSize(episodeId, path, result.sizeBytes);
                this.deps.onLibraryEntryChanged(animeId);
            }
        } catch {
            return;
        }
    }

    private async checkAudio(animeId: number, episodeId: number, path: string): Promise<void> {
        if (!this.deps.hasAudio) {
            return;
        }
        try {
            const hasAudio = await this.deps.hasAudio(path);
            if (hasAudio !== null) {
                this.deps.db.markAudioChecked(episodeId, path, hasAudio);
                this.deps.onLibraryEntryChanged(animeId);
            }
        } catch {
            return;
        }
    }

    private now(): number {
        return (this.deps.now ?? Date.now)();
    }

    private autoRetryInterval(): number {
        return this.deps.autoRetryIntervalMs ?? ANIME_AUTO_RETRY_INTERVAL_MS;
    }

    private autoRetryMax(): number {
        return this.deps.autoRetryMaxAttempts ?? ANIME_AUTO_RETRY_MAX_ATTEMPTS;
    }

    private clearRetryTimer(episodeId: number): void {
        const timer = this.retryTimers.get(episodeId);
        if (timer !== undefined) {
            clearTimeout(timer);
            this.retryTimers.delete(episodeId);
        }
        this.deferredRetries.delete(episodeId);
    }

    private clearAutoRetry(episodeId: number): void {
        this.clearRetryTimer(episodeId);
        this.deps.db.removeAutoRetry(episodeId);
    }

    private nextAutoRetry(episodeId: number): AnimeAutoRetry | undefined {
        const stored = this.deps.db.getAutoRetry(episodeId);
        if (stored === null) {
            return undefined;
        }
        const max = this.autoRetryMax();
        if (stored.attempts >= max) {
            this.clearAutoRetry(episodeId);
            return undefined;
        }
        const attempt = stored.attempts + 1;
        const nextAt = this.now() + this.autoRetryInterval();
        this.deps.db.scheduleAutoRetry(episodeId, attempt, nextAt);
        return { nextAt, attempt, max };
    }

    private restoredAutoRetry(episodeId: number, retry: EpisodeAutoRetryRecord): AnimeAutoRetry | undefined {
        const max = this.autoRetryMax();
        if (retry.nextRetryAt !== null) {
            if (retry.attempts > max) {
                this.deps.db.removeAutoRetry(episodeId);
                return undefined;
            }
            return { nextAt: retry.nextRetryAt, attempt: retry.attempts, max };
        }
        if (retry.attempts >= max) {
            this.deps.db.removeAutoRetry(episodeId);
            return undefined;
        }
        const attempt = retry.attempts + 1;
        const nextAt = this.now() + this.autoRetryInterval();
        this.deps.db.scheduleAutoRetry(episodeId, attempt, nextAt);
        return { nextAt, attempt, max };
    }

    private armAutoRetry(episodeId: number, nextAt: number): void {
        this.clearRetryTimer(episodeId);
        if (this.closed) {
            return;
        }
        const delay = Math.max(0, nextAt - this.now());
        const timer = setTimeout(() => {
            this.retryTimers.delete(episodeId);
            this.triggerAutoRetry(episodeId);
        }, delay);
        this.retryTimers.set(episodeId, timer);
    }

    private rescheduleHeldAutoRetries(exceptEpisodeId: number, error: AniError): void {
        this.startsWhileHeld.forEach((otherId) => {
            if (otherId === exceptEpisodeId) {
                return;
            }
            const other = this.jobs.get(otherId);
            if (other?.status === 'queued' && this.deps.db.getAutoRetry(otherId) !== null) {
                this.finishWithError(other, error);
                this.deps.onLibraryEntryChanged(other.animeId);
            }
        });
    }

    private triggerAutoRetry(episodeId: number): void {
        if (this.closed) {
            return;
        }
        const stored = this.deps.db.getAutoRetry(episodeId);
        if (stored === null || stored.nextRetryAt === null) {
            return;
        }
        const episode = this.deps.db.getEpisode(episodeId);
        const anime = episode === null ? null : this.deps.db.getAnime(episode.animeId);
        if (episode === null || anime === null || episode.status !== 'error' || this.isActiveJob(episodeId)) {
            if (episode === null || episode.status === 'done' || episode.status === 'cancelled') {
                this.clearAutoRetry(episodeId);
            }
            return;
        }
        if (this.deps.canAutoRetry?.() === false) {
            const nextAt = this.now() + Math.min(this.autoRetryInterval(), AUTO_RETRY_BUSY_WAIT_MS);
            this.deps.db.scheduleAutoRetry(episodeId, stored.attempts, nextAt);
            this.armAutoRetry(episodeId, nextAt);
            const job = this.jobs.get(episodeId);
            if (job !== undefined && job.status === 'error') {
                this.update(job, { autoRetry: { nextAt, attempt: stored.attempts, max: this.autoRetryMax() } });
            }
            return;
        }
        if (this.held && !this.heldByFailure) {
            this.deferredRetries.add(episodeId);
            return;
        }
        if (this.heldByFailure) {
            this.startsWhileHeld.add(episodeId);
        }
        this.forgetFailures(episodeId);
        this.queueEpisode(anime, this.deps.db.ensureEpisode(anime.id, episode.number));
        this.deps.onLibraryEntryChanged(anime.id);
        this.pump();
    }

    private finishWithError(job: AnimeJob, error: AniError): void {
        this.clearFallbackState(job.episodeId);
        const replacement = this.pendingReplacements.get(job.episodeId);
        if (replacement === undefined) {
            this.deps.db.markFailed(job.episodeId, 'error', error);
            if (isUnavailableSource(error.code) || isNoSpaceError(error)) {
                this.clearAutoRetry(job.episodeId);
            } else {
                const autoRetry = this.nextAutoRetry(job.episodeId);
                if (autoRetry !== undefined) {
                    this.armAutoRetry(job.episodeId, autoRetry.nextAt);
                    this.update(job, { status: 'error', speed: '', eta: '', error, postProcess: null, autoRetry });
                    return;
                }
            }
        } else {
            this.abandonReplacement(job.episodeId, replacement);
        }
        delete job.autoRetry;
        this.update(job, { status: 'error', speed: '', eta: '', error, postProcess: null });
    }
}
