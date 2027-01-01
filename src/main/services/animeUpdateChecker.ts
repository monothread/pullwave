import {
    IDLE_CHECK_STATE,
    isSiteClosed,
    isUnavailableSource,
    MAX_AUTO_DOWNLOAD_EPISODES,
    type AniErrorCode,
    type AniRunResult,
    type AnimeArrivalOrigin,
    type AnimeCheckResponse,
    type AnimeCheckState,
    type AnimeNewEpisodes,
    type AnimeSearchResult,
    type LibraryAnime
} from '@shared/anime';
import type { AniStreamOptions } from './aniCliService';
import type { ResolvedStream } from './aniStream';
import type { AnimeDb } from './animeDb';
import { findInSource, type FoundInSource } from './animeSourceLookup';

export const CHECK_INTERVAL_MS = 3 * 60 * 60 * 1000;
export const FIRST_CHECK_DELAY_MS = 2 * 60 * 1000;
export const RETRY_BASE_MS = 60 * 60 * 1000;
export const BACKOFF_LIMIT_MS = 6 * 60 * 60 * 1000;
export const FINISHED_GRACE_MS = 7 * 24 * 60 * 60 * 1000;
const STOP_PROBING_CODES: ReadonlySet<AniErrorCode> = new Set<AniErrorCode>([
    'BINARY_MISSING',
    'NOT_MATCHED',
    'NO_RESULTS'
]);

export interface AnimeUpdateCheckerDependencies {
    db: Pick<AnimeDb, 'list' | 'getLibraryAnime' | 'hasEpisodesBaseline' | 'registerEpisodesBaseline' | 'registerNewEpisodes' | 'uniqueAnilistId' | 'saveSource' | 'airingFinishedTimes'>;
    search: (query: string, atLeast?: number) => Promise<AniRunResult<AnimeSearchResult[]>>;
    episodes: (query: string, index: number, sourceId?: string) => Promise<AniRunResult<string[]>>;
    resolveStream: (request: AniStreamOptions) => Promise<AniRunResult<ResolvedStream>>;
    sourceProvider?: () => string | null;
    isEnabled: () => boolean;
    autoDownload?: () => boolean;
    download?: (animeId: number, episodes: string[]) => void;
    onNewEpisodes: (news: AnimeNewEpisodes) => void;
    onLibraryChanged: () => void;
    onProgress?: (state: AnimeCheckState) => void;
    beforeCheck?: () => Promise<void>;
    lastCheck?: { read: () => number | null; write: (time: number) => void };
    now?: () => number;
    firstDelayMs?: number;
    intervalMs?: number;
    retryMs?: number;
}

type FailedOutcome = { kind: 'failed'; blocked: boolean; message: string };
type Outcome = { kind: 'checked' } | { kind: 'skipped' } | FailedOutcome;

type Answer<T> = { ok: true; value: T } | { ok: false; outcome: Outcome };

function answerOf<T>(result: AniRunResult<T>): Answer<T> {
    if (result.status === 'done') {
        return { ok: true, value: result.value };
    }
    if (result.status === 'cancelled') {
        return { ok: false, outcome: { kind: 'failed', blocked: false, message: 'The look for new episodes was cancelled.' } };
    }
    if (result.error.code === 'NO_RESULTS') {
        return { ok: false, outcome: { kind: 'skipped' } };
    }
    return { ok: false, outcome: { kind: 'failed', blocked: isSiteClosed(result.error.code), message: result.error.raw } };
}

function messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function shouldCheckAnime(anime: LibraryAnime, finishedAt: number | null, now: number): boolean {
    if (!anime.airing.complete) {
        return true;
    }
    if (anime.airing.override === 'complete' || finishedAt === null || !Number.isFinite(finishedAt)) {
        return false;
    }
    return Math.abs(now - finishedAt) < FINISHED_GRACE_MS;
}

export class AnimeUpdateChecker {
    private first: ReturnType<typeof setTimeout> | null = null;
    private next: ReturnType<typeof setTimeout> | null = null;
    private running: Promise<AnimeCheckResponse> | null = null;
    private readonly checking = new Map<number, Promise<AnimeCheckResponse>>();
    private stopped = false;
    private failedRuns = 0;
    private progress: AnimeCheckState = IDLE_CHECK_STATE;
    private readonly unavailable = new Map<number, Set<string>>();

    constructor(private readonly deps: AnimeUpdateCheckerDependencies) {}

    start(): void {
        this.stopped = false;
        if (this.first !== null || this.next !== null) {
            return;
        }
        this.first = setTimeout(() => {
            this.first = null;
            void this.runScheduled();
        }, this.firstDelayMs());
    }

    private interval(): number {
        return this.deps.intervalMs ?? CHECK_INTERVAL_MS;
    }

    private now(): number {
        return (this.deps.now ?? Date.now)();
    }

    private firstDelayMs(): number {
        const usual = this.deps.firstDelayMs ?? FIRST_CHECK_DELAY_MS;
        const last = this.deps.lastCheck?.read() ?? null;
        if (last === null || !Number.isFinite(last) || last > this.now()) {
            return usual;
        }
        return Math.max(usual, last + this.interval() - this.now());
    }

    stop(): void {
        this.stopped = true;
        if (this.first !== null) {
            clearTimeout(this.first);
            this.first = null;
        }
        if (this.next !== null) {
            clearTimeout(this.next);
            this.next = null;
        }
    }

    state(): AnimeCheckState {
        return this.progress;
    }

    private report(state: AnimeCheckState): void {
        this.progress = state;
        this.deps.onProgress?.(state);
    }

    nextDelayMs(): number {
        if (this.failedRuns === 0) {
            return this.interval();
        }
        return Math.min((this.deps.retryMs ?? RETRY_BASE_MS) * 2 ** (this.failedRuns - 1), BACKOFF_LIMIT_MS, this.interval());
    }

    private async runScheduled(): Promise<void> {
        await this.checkNow('auto');
        if (!this.stopped) {
            this.next = setTimeout(() => {
                this.next = null;
                void this.runScheduled();
            }, this.deps.isEnabled() ? this.nextDelayMs() : Math.min(this.deps.retryMs ?? RETRY_BASE_MS, this.interval()));
        }
    }

    checkNow(origin: AnimeArrivalOrigin = 'auto'): Promise<AnimeCheckResponse> {
        this.running ??= this.run(origin).finally(() => {
            this.running = null;
        });
        return this.running;
    }

    checkAnime(animeId: number): Promise<AnimeCheckResponse> {
        if (this.running !== null) {
            return this.running;
        }
        const active = this.checking.get(animeId);
        if (active !== undefined) {
            return active;
        }
        const promise = this.runSingle(animeId).finally(() => {
            this.checking.delete(animeId);
        });
        this.checking.set(animeId, promise);
        return promise;
    }

    private async runSingle(animeId: number): Promise<AnimeCheckResponse> {
        this.deps.sourceProvider?.();
        const anime = this.deps.db.getLibraryAnime(animeId);
        if (anime === null) {
            return { ok: false, error: { code: 'NOT_FOUND', message: 'The anime is not in the library.' } };
        }
        const news = this.emptyNews();
        const outcome = await this.attempt(anime, 'manual', news);
        this.tell(news);
        if (outcome.kind === 'failed') {
            return { ok: false, error: { code: 'UNKNOWN', message: outcome.message } };
        }
        return { ok: true, count: news.count, titles: news.titles, failed: 0, skipped: outcome.kind === 'skipped' ? 1 : 0 };
    }

    private emptyNews(): AnimeNewEpisodes {
        return { count: 0, titles: [] };
    }

    private async run(origin: AnimeArrivalOrigin): Promise<AnimeCheckResponse> {
        const news = this.emptyNews();
        if (origin === 'auto' && !this.deps.isEnabled()) {
            return { ok: true, count: 0, titles: [], failed: 0, skipped: 0 };
        }
        let asked = 0;
        let failed = 0;
        let skipped = 0;
        let blocked = false;
        try {
            if (this.deps.beforeCheck !== undefined) {
                this.report({ running: true, origin, done: 0, total: 0, current: null });
                await this.deps.beforeCheck().catch(() => {
                    return undefined;
                });
            }
            this.deps.sourceProvider?.();
            const now = this.now();
            const finishedTimes = this.deps.db.airingFinishedTimes();
            const library = this.deps.db.list().filter((anime) => {
                return shouldCheckAnime(anime, finishedTimes.get(anime.id) ?? null, now);
            });
            if (library.length > 0) {
                this.report({ running: true, origin, done: 0, total: library.length, current: (library[0] as LibraryAnime).title });
            }
            for (const [position, anime] of library.entries()) {
                if (this.stopped) {
                    break;
                }
                const active = this.checking.get(anime.id);
                if (active !== undefined) {
                    await active;
                    continue;
                }
                if (asked > 0) {
                    this.report({ running: true, origin, done: position, total: library.length, current: anime.title });
                }
                asked += 1;
                const outcome = await this.attempt(anime, origin, news);
                if (outcome.kind === 'skipped') {
                    skipped += 1;
                } else if (outcome.kind === 'failed') {
                    failed += 1;
                    if (outcome.blocked) {
                        blocked = true;
                        skipped += library.length - position - 1;
                        break;
                    }
                }
            }
        } finally {
            if (this.progress.running) {
                this.report(IDLE_CHECK_STATE);
            }
        }
        const unanswered = blocked || (asked > 0 && failed === asked);
        this.failedRuns = unanswered ? this.failedRuns + 1 : 0;
        if (origin === 'auto' && asked > 0 && !unanswered && !this.stopped) {
            this.deps.lastCheck?.write(this.now());
        }
        this.tell(news);
        return { ok: true, count: news.count, titles: news.titles, failed, skipped };
    }

    private async attempt(anime: LibraryAnime, origin: AnimeArrivalOrigin, news: AnimeNewEpisodes): Promise<Outcome> {
        try {
            return await this.check(anime, origin, news);
        } catch (error) {
            return { kind: 'failed', blocked: false, message: messageOf(error) };
        }
    }

    private async check(anime: LibraryAnime, origin: AnimeArrivalOrigin, news: AnimeNewEpisodes): Promise<Outcome> {
        const searched = answerOf(await findInSource(anime, this.deps.db.uniqueAnilistId(anime.id), this.deps.search));
        if (!searched.ok) {
            return searched.outcome;
        }
        const found = searched.value;
        if (found === null || !this.deps.db.saveSource(anime.id, found, this.deps.sourceProvider?.() ?? null)) {
            return { kind: 'skipped' };
        }
        const listed = answerOf(await this.deps.episodes(found.query, found.result.index, found.result.sourceId));
        if (!listed.ok) {
            return listed.outcome;
        }
        if (!this.deps.db.hasEpisodesBaseline(anime.id)) {
            this.deps.db.registerEpisodesBaseline(anime.id, listed.value);
            return { kind: 'checked' };
        }
        const candidates = this.newCandidates(anime, listed.value);
        if (candidates.length === 0) {
            this.unavailable.delete(anime.id);
            return { kind: 'checked' };
        }
        const { available, unavailable, failure } = await this.filterAvailable(found, candidates);
        this.rememberUnavailable(anime.id, listed.value, available, unavailable);
        if (available.length > 0) {
            const arrived = this.deps.db.registerNewEpisodes(anime.id, available, origin);
            if (arrived.length > 0) {
                this.addNews(anime, arrived, news);
            }
        }
        return failure ?? { kind: 'checked' };
    }

    private newCandidates(anime: LibraryAnime, listed: readonly string[]): string[] {
        const known = new Set(anime.episodes.map((episode) => {
            return episode.number;
        }));
        const deferred = this.unavailable.get(anime.id);
        const fresh: string[] = [];
        const retried: string[] = [];
        for (const number of listed) {
            if (known.has(number)) {
                continue;
            }
            known.add(number);
            if (deferred?.has(number) === true) {
                retried.push(number);
                continue;
            }
            fresh.push(number);
            if (fresh.length >= MAX_AUTO_DOWNLOAD_EPISODES) {
                break;
            }
        }
        if (fresh.length >= MAX_AUTO_DOWNLOAD_EPISODES) {
            return fresh;
        }
        return [...fresh, ...retried.slice(0, MAX_AUTO_DOWNLOAD_EPISODES - fresh.length)];
    }

    private rememberUnavailable(animeId: number, listed: readonly string[], available: readonly string[], unavailable: readonly string[]): void {
        const present = new Set(listed);
        const previous = this.unavailable.get(animeId);
        const next = new Set<string>();
        previous?.forEach((episode) => {
            if (present.has(episode)) {
                next.add(episode);
            }
        });
        available.forEach((episode) => {
            next.delete(episode);
        });
        unavailable.forEach((episode) => {
            next.add(episode);
        });
        if (next.size === 0) {
            this.unavailable.delete(animeId);
            return;
        }
        this.unavailable.set(animeId, next);
    }

    private async filterAvailable(
        found: FoundInSource,
        candidates: readonly string[]
    ): Promise<{ available: string[]; unavailable: string[]; failure: FailedOutcome | null }> {
        const available: string[] = [];
        const unavailable: string[] = [];
        let failure: FailedOutcome | null = null;
        for (const [position, episode] of candidates.entries()) {
            if (position > 0 && this.stopped) {
                break;
            }
            let result: AniRunResult<ResolvedStream>;
            try {
                result = await this.deps.resolveStream({
                    query: found.query,
                    index: found.result.index,
                    episode,
                    ...(found.result.sourceId === undefined ? {} : { sourceId: found.result.sourceId })
                });
            } catch (error) {
                failure ??= { kind: 'failed', blocked: false, message: messageOf(error) };
                continue;
            }
            if (result.status === 'done') {
                available.push(episode);
                continue;
            }
            if (result.status === 'cancelled') {
                failure ??= { kind: 'failed', blocked: false, message: 'The look for new episodes was cancelled.' };
                continue;
            }
            if (isUnavailableSource(result.error.code)) {
                unavailable.push(episode);
                continue;
            }
            if (isSiteClosed(result.error.code)) {
                failure = { kind: 'failed', blocked: true, message: result.error.raw };
                break;
            }
            failure ??= { kind: 'failed', blocked: false, message: result.error.raw };
            if (STOP_PROBING_CODES.has(result.error.code)) {
                break;
            }
        }
        return { available, unavailable, failure };
    }

    private addNews(anime: LibraryAnime, arrived: readonly string[], news: AnimeNewEpisodes): void {
        news.count += arrived.length;
        news.titles.push(anime.title);
        if (this.deps.autoDownload?.() !== true) {
            return;
        }
        this.deps.download?.(anime.id, [...arrived]);
    }

    private tell(news: AnimeNewEpisodes): void {
        if (news.count > 0) {
            this.deps.onLibraryChanged();
            this.deps.onNewEpisodes(news);
        }
    }
}
