import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';
import type { FoundInSource } from './animeSourceLookup';
import { anilistIdOfSource, isToldByWords } from './animeSourceMatch';
import { JOURNAL_PRAGMAS } from './sqliteJournal';
import { pathKey } from './animeFiles';
import type {
    AniError,
    AniErrorCode,
    AnimeAiringOverride,
    AnimeAiringStatus,
    AnimeArrivalOrigin,
    AnimeEpisodeRecord,
    AnimeEpisodeStatus,
    AnimeHistoryEntry,
    AnimeHistoryRequest,
    AnimeProgressUpdate,
    AnimeRecord,
    AnimeScheduleEntry,
    AnimeUpdateEntry,
    LibraryAnime
} from '@shared/anime';
import { ANIME_AIRING_OVERRIDES, ANIME_AIRING_STATUSES, isAnimeComplete } from '@shared/anime';
import { MAX_SEASON, sameSeries } from '@shared/series';
import { sourceIdNumber, sourceQualifier } from '@shared/animeSource';
import { parseErrorDetails, serializeErrorDetails } from './errorDetails';

export const INTERRUPTED_MESSAGE = 'The app was closed before the download finished.';

const MIGRATIONS: readonly string[] = [
    `CREATE TABLE anime (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        query TEXT NOT NULL,
        search_index INTEGER NOT NULL,
        audio TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        UNIQUE (title, audio)
    );
    CREATE TABLE episode (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        anime_id INTEGER NOT NULL REFERENCES anime (id) ON DELETE CASCADE,
        number TEXT NOT NULL,
        status TEXT NOT NULL,
        file_path TEXT,
        size_bytes INTEGER,
        error_code TEXT,
        error_raw TEXT,
        position_seconds REAL NOT NULL DEFAULT 0,
        duration_seconds REAL NOT NULL DEFAULT 0,
        watched INTEGER NOT NULL DEFAULT 0,
        downloaded_at INTEGER,
        UNIQUE (anime_id, number)
    );`,
    `ALTER TABLE anime ADD COLUMN series TEXT;
    ALTER TABLE anime ADD COLUMN season INTEGER;`,
    `ALTER TABLE anime ADD COLUMN season_name TEXT;`,
    `CREATE TABLE anime_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        query TEXT NOT NULL,
        search_index INTEGER NOT NULL,
        audio TEXT NOT NULL,
        episode TEXT,
        opened_at INTEGER NOT NULL,
        UNIQUE (title, audio)
    );`,
    `CREATE TABLE anime_cover (
        key TEXT PRIMARY KEY,
        url TEXT,
        checked_at INTEGER NOT NULL
    );
    CREATE TABLE anime_schedule_cache (
        from_at INTEGER NOT NULL,
        to_at INTEGER NOT NULL,
        fetched_at INTEGER NOT NULL,
        entries TEXT NOT NULL,
        PRIMARY KEY (from_at, to_at)
    );`,
    `CREATE TABLE anime_availability (
        anilist_id INTEGER NOT NULL,
        audio TEXT NOT NULL,
        available INTEGER NOT NULL,
        query TEXT,
        result_index INTEGER,
        result_title TEXT,
        checked_at INTEGER NOT NULL,
        PRIMARY KEY (anilist_id, audio)
    );`,
    `DROP TABLE anime_availability;`,
    `ALTER TABLE anime ADD COLUMN episodes_baseline_at INTEGER;
    ALTER TABLE episode ADD COLUMN added_at INTEGER;
    CREATE TABLE episode_update (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        anime_id INTEGER NOT NULL REFERENCES anime (id) ON DELETE CASCADE,
        episode_id INTEGER NOT NULL REFERENCES episode (id) ON DELETE CASCADE,
        found_at INTEGER NOT NULL,
        origin TEXT NOT NULL
    );
    CREATE INDEX episode_update_found ON episode_update (found_at DESC, id DESC);`,
    `ALTER TABLE anime ADD COLUMN anilist_id INTEGER;
    ALTER TABLE anime ADD COLUMN airing_status TEXT;
    ALTER TABLE anime ADD COLUMN airing_checked_at INTEGER;
    ALTER TABLE anime ADD COLUMN airing_override TEXT;`,
    `ALTER TABLE episode ADD COLUMN error_details TEXT;`,
    `ALTER TABLE anime ADD COLUMN source_id TEXT;
    ALTER TABLE anime ADD COLUMN source_provider TEXT;
    CREATE INDEX anime_source_id ON anime (source_id, audio);`,
    `ALTER TABLE anime_history ADD COLUMN watched_at INTEGER;`,
    `ALTER TABLE episode ADD COLUMN no_audio INTEGER;`,
    `ALTER TABLE anime_history ADD COLUMN source_provider TEXT;`,
    `CREATE TABLE episode_auto_retry (
        episode_id INTEGER PRIMARY KEY REFERENCES episode (id) ON DELETE CASCADE,
        attempts INTEGER NOT NULL DEFAULT 0,
        next_retry_at INTEGER
    );`,
    `ALTER TABLE episode ADD COLUMN volume_id TEXT;
    ALTER TABLE episode ADD COLUMN relative_path TEXT;
    CREATE INDEX episode_volume ON episode (volume_id);`,
    `CREATE INDEX IF NOT EXISTS episode_status ON episode (status);
    CREATE INDEX IF NOT EXISTS anime_anilist_id ON anime (anilist_id) WHERE anilist_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS episode_update_anime ON episode_update (anime_id);
    CREATE INDEX IF NOT EXISTS episode_update_episode ON episode_update (episode_id);
    CREATE INDEX IF NOT EXISTS anime_season ON anime (season) WHERE season IS NOT NULL;`,
    `ALTER TABLE anime ADD COLUMN airing_finished_at INTEGER;
    CREATE INDEX IF NOT EXISTS anime_airing_finished_at ON anime (airing_finished_at) WHERE airing_finished_at IS NOT NULL;`
];

export const MAX_HISTORY_ENTRIES = 50;
export const MAX_UPDATES_KEPT = 1000;
const ARRIVAL_ORIGINS: readonly AnimeArrivalOrigin[] = ['auto', 'manual'];

const EPISODE_STATUSES: readonly AnimeEpisodeStatus[] = ['idle', 'queued', 'downloading', 'paused', 'done', 'error', 'cancelled'];
const ERROR_CODES: readonly AniErrorCode[] = [
    'NO_RESULTS',
    'NOT_MATCHED',
    'BLOCKED',
    'HELPER_MISSING',
    'HELPER_FAILED',
    'NETWORK',
    'NO_SOURCES',
    'NO_SERVERS',
    'TOO_MANY_REQUESTS',
    'EPISODE_NOT_RELEASED',
    'INVALID_SELECTION',
    'BINARY_MISSING',
    'UNKNOWN'
];

export interface AnimeAiringState {
    id: number;
    title: string;
    anilistId: number | null;
    status: AnimeAiringStatus | null;
    checkedAt: number | null;
}

export const STORED_AUDIO = 'sub';
const SUBTITLED_FIRST = `audio = '${STORED_AUDIO}' DESC, id`;

export interface NewAnime {
    title: string;
    query: string;
    searchIndex: number;
    sourceId?: string | null;
    sourceProvider?: string | null;
}

export interface StoredCover {
    url: string | null;
    checkedAt: number;
}

export interface EpisodeAutoRetryRecord {
    episodeId: number;
    attempts: number;
    nextRetryAt: number | null;
}

export interface StoredEpisodeLocation {
    episodeId: number;
    animeId: number;
    volumeId: string | null;
    relativePath: string | null;
    filePath: string | null;
    sizeBytes: number | null;
}

export type PlaceSeriesResult = { ok: true; shiftedIds: number[] } | { ok: false; reason: 'missing' | 'overflow' };

export interface AutoRetryEpisode {
    episode: AnimeEpisodeRecord;
    retry: EpisodeAutoRetryRecord;
}

type Row = Record<string, unknown>;

function text(row: Row, column: string): string {
    const value = row[column];
    return typeof value === 'string' ? value : '';
}

function nullableText(row: Row, column: string): string | null {
    const value = row[column];
    return typeof value === 'string' ? value : null;
}

function numeric(row: Row, column: string): number {
    const value = row[column];
    return typeof value === 'number' ? value : Number(value ?? 0);
}

function nullableNumeric(row: Row, column: string): number | null {
    const value = row[column];
    return typeof value === 'number' ? value : null;
}

function pick<T extends string, F extends T | null = T>(value: string, allowed: readonly T[], fallback: F): T | F {
    return allowed.find((candidate) => {
        return candidate === value;
    }) ?? fallback;
}

function toAnime(row: Row): AnimeRecord {
    const status = pick(text(row, 'airing_status'), ANIME_AIRING_STATUSES, null);
    const override = pick(text(row, 'airing_override'), ANIME_AIRING_OVERRIDES, null);
    return {
        id: numeric(row, 'id'),
        title: text(row, 'title'),
        query: text(row, 'query'),
        searchIndex: numeric(row, 'search_index'),
        sourceId: nullableText(row, 'source_id'),
        createdAt: numeric(row, 'created_at'),
        series: nullableText(row, 'series'),
        season: nullableNumeric(row, 'season'),
        seasonName: nullableText(row, 'season_name'),
        airing: { status, override, complete: isAnimeComplete(status, override) }
    };
}

function toError(row: Row): AniError | null {
    const raw = nullableText(row, 'error_raw');
    if (raw === null) {
        return null;
    }
    const details = parseErrorDetails(nullableText(row, 'error_details'));
    return { code: pick(text(row, 'error_code'), ERROR_CODES, 'UNKNOWN'), raw, ...(details === undefined ? {} : { details }) };
}

function toEpisode(row: Row): AnimeEpisodeRecord {
    return {
        id: numeric(row, 'id'),
        animeId: numeric(row, 'anime_id'),
        number: text(row, 'number'),
        status: pick(text(row, 'status'), EPISODE_STATUSES, 'error'),
        filePath: nullableText(row, 'file_path'),
        sizeBytes: nullableNumeric(row, 'size_bytes'),
        error: toError(row),
        positionSeconds: numeric(row, 'position_seconds'),
        durationSeconds: numeric(row, 'duration_seconds'),
        watched: numeric(row, 'watched') === 1,
        downloadedAt: nullableNumeric(row, 'downloaded_at'),
        addedAt: nullableNumeric(row, 'added_at'),
        fileMissing: false,
        noAudio: nullableNumeric(row, 'no_audio') === 1
    };
}

function toHistoryEntry(row: Row): AnimeHistoryEntry {
    return {
        id: numeric(row, 'id'),
        title: text(row, 'title'),
        query: text(row, 'query'),
        searchIndex: numeric(row, 'search_index'),
        episode: nullableText(row, 'episode'),
        openedAt: numeric(row, 'opened_at'),
        watchedAt: nullableNumeric(row, 'watched_at')
    };
}

function toAutoRetry(row: Row): EpisodeAutoRetryRecord {
    return {
        episodeId: numeric(row, 'episode_id'),
        attempts: numeric(row, 'attempts'),
        nextRetryAt: nullableNumeric(row, 'next_retry_at')
    };
}

function compareEpisodes(first: AnimeEpisodeRecord, second: AnimeEpisodeRecord): number {
    return Number(first.number) - Number(second.number);
}

export class AnimeDb {
    private readonly db: DatabaseSync;
    private readonly statements = new Map<string, StatementSync>();
    private transactionDepth = 0;

    constructor(
        path: string,
        private readonly now: () => number = Date.now
    ) {
        if (path !== ':memory:') {
            mkdirSync(dirname(path), { recursive: true });
        }
        this.db = new DatabaseSync(path);
        try {
            this.db.exec('PRAGMA foreign_keys = ON');
            this.db.exec(JOURNAL_PRAGMAS);
            this.migrate();
        } catch (error) {
            this.db.close();
            throw error;
        }
    }

    transaction<T>(work: () => T): T {
        const outer = this.transactionDepth === 0;
        if (outer) {
            this.db.exec('BEGIN');
        }
        this.transactionDepth += 1;
        try {
            const result = work();
            if (outer) {
                this.db.exec('COMMIT');
            }
            return result;
        } catch (error) {
            if (outer) {
                try {
                    this.db.exec('ROLLBACK');
                } catch {
                    throw error;
                }
            }
            throw error;
        } finally {
            this.transactionDepth -= 1;
        }
    }

    private migrate(): void {
        const current = numeric(this.one('PRAGMA user_version') ?? {}, 'user_version');
        if (current === 0) {
            this.applyMigrations(MIGRATIONS, 0);
            return;
        }
        MIGRATIONS.slice(current).forEach((migration, offset) => {
            this.applyMigrations([migration], current + offset);
        });
    }

    private applyMigrations(migrations: readonly string[], from: number): void {
        this.db.exec('BEGIN');
        try {
            migrations.forEach((migration) => {
                this.db.exec(migration);
            });
            this.db.exec(`PRAGMA user_version = ${from + migrations.length}`);
            this.db.exec('COMMIT');
        } catch (error) {
            this.db.exec('ROLLBACK');
            throw error;
        }
    }

    private statement(sql: string): StatementSync {
        let prepared = this.statements.get(sql);
        if (prepared === undefined) {
            prepared = this.db.prepare(sql);
            this.statements.set(sql, prepared);
        }
        return prepared;
    }

    private one(sql: string, ...params: SQLInputValue[]): Row | null {
        return (this.statement(sql).get(...params) as Row | undefined) ?? null;
    }

    private all(sql: string, ...params: SQLInputValue[]): Row[] {
        return this.statement(sql).all(...params) as Row[];
    }

    private run(sql: string, ...params: SQLInputValue[]): void {
        this.statement(sql).run(...params);
    }

    checkpoint(): void {
        this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    }

    checkpointFull(): void {
        this.db.exec('PRAGMA wal_checkpoint(FULL)');
    }

    get schemaVersion(): number {
        return numeric(this.one('PRAGMA user_version') ?? {}, 'user_version');
    }

    close(): void {
        this.db.close();
    }

    upsertAnime(input: NewAnime): AnimeRecord {
        if (input.sourceId !== undefined && input.sourceId !== null && input.sourceId !== '') {
            return this.upsertBySourceId(input, input.sourceId);
        }
        const provider = input.sourceProvider ?? null;
        const known = this.byTitle(input.title);
        if (known !== null) {
            return this.updateAnime(
                known,
                'query = ?, search_index = ?, source_provider = COALESCE(?, source_provider)',
                input.query,
                input.searchIndex,
                provider
            );
        }
        return this.insertAnime(input.title, input.query, input.searchIndex, null, provider);
    }

    private byTitle(title: string): Row | null {
        return this.one(`SELECT * FROM anime WHERE title = ? ORDER BY ${SUBTITLED_FIRST} LIMIT 1`, title);
    }

    private insertAnime(title: string, query: string, searchIndex: number, sourceId: string | null = null, sourceProvider: string | null = null): AnimeRecord {
        const row = this.one(
            'INSERT INTO anime (title, query, search_index, audio, created_at, source_id, source_provider) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *',
            title,
            query,
            searchIndex,
            STORED_AUDIO,
            this.now(),
            sourceId,
            sourceProvider
        );
        return toAnime(row ?? {});
    }

    private updateAnime(row: Row, assignments: string, ...values: SQLInputValue[]): AnimeRecord {
        const updated = this.one(`UPDATE anime SET ${assignments} WHERE id = ? RETURNING *`, ...values, numeric(row, 'id'));
        return toAnime(updated ?? row);
    }

    private findBySourceIdRow(input: Pick<NewAnime, 'title' | 'searchIndex' | 'sourceProvider'>, sourceId: string): Row | null {
        const provider = input.sourceProvider ?? null;
        const known = this.one(
            `SELECT * FROM anime WHERE source_id = ? AND (source_provider IS NULL OR ? IS NULL OR source_provider = ?) ORDER BY ${SUBTITLED_FIRST} LIMIT 1`,
            sourceId,
            provider,
            provider
        );
        if (known) {
            return known;
        }
        const legacy = this.one(
            `SELECT * FROM anime WHERE title = ? AND source_id IS NULL AND (search_index = ? OR search_index = 0) ORDER BY ${SUBTITLED_FIRST} LIMIT 1`,
            input.title,
            input.searchIndex
        );
        if (legacy) {
            return legacy;
        }
        if (provider !== null) {
            return (
                this.one(
                    `SELECT * FROM anime WHERE title = ? AND ((source_provider IS NOT NULL AND source_provider != ?) OR (source_provider IS NULL AND search_index = 0)) ORDER BY ${SUBTITLED_FIRST} LIMIT 1`,
                    input.title,
                    provider
                ) ?? this.movedByAnilistId(sourceId, provider)
            );
        }
        return null;
    }

    findAnimeForUpsert(input: Pick<NewAnime, 'title' | 'searchIndex' | 'sourceId' | 'sourceProvider'>): AnimeRecord | null {
        if (input.sourceId !== undefined && input.sourceId !== null && input.sourceId !== '') {
            const row = this.findBySourceIdRow(input, input.sourceId);
            return row ? toAnime(row) : null;
        }
        const row = this.byTitle(input.title);
        return row ? toAnime(row) : null;
    }

    private upsertBySourceId(input: NewAnime, sourceId: string): AnimeRecord {
        const provider = input.sourceProvider ?? null;
        const known = this.one(
            `SELECT * FROM anime WHERE source_id = ? AND (source_provider IS NULL OR ? IS NULL OR source_provider = ?) ORDER BY ${SUBTITLED_FIRST} LIMIT 1`,
            sourceId,
            provider,
            provider
        );
        if (known) {
            return this.updateAnime(known, 'query = ?, search_index = ?, source_provider = COALESCE(source_provider, ?)', input.query, input.searchIndex, provider);
        }
        const legacy = this.one(
            `SELECT * FROM anime WHERE title = ? AND source_id IS NULL AND (search_index = ? OR search_index = 0) ORDER BY ${SUBTITLED_FIRST} LIMIT 1`,
            input.title,
            input.searchIndex
        );
        if (legacy) {
            return this.updateAnime(legacy, 'source_id = ?, source_provider = ?, query = ?, search_index = ?', sourceId, provider, input.query, input.searchIndex);
        }
        if (provider !== null) {
            const moved = this.one(
                `SELECT * FROM anime WHERE title = ? AND ((source_provider IS NOT NULL AND source_provider != ?) OR (source_provider IS NULL AND search_index = 0)) ORDER BY ${SUBTITLED_FIRST} LIMIT 1`,
                input.title,
                provider
            ) ?? this.movedByAnilistId(sourceId, provider);
            if (moved) {
                return this.updateAnime(moved, 'source_id = ?, source_provider = ?, query = ?, search_index = ?', sourceId, provider, input.query, input.searchIndex);
            }
        }
        return this.insertAnime(this.freeTitle(input.title, sourceId), input.query, input.searchIndex, sourceId, provider);
    }

    private freeTitle(title: string, sourceId: string): string {
        const taken = (candidate: string): boolean => {
            return this.one('SELECT 1 AS found FROM anime WHERE title = ?', candidate) !== null;
        };
        if (!taken(title)) {
            return title;
        }
        const qualifier = sourceQualifier(title, sourceId);
        const qualified = qualifier === null ? title : `${title} (${qualifier})`;
        if (!taken(qualified)) {
            return qualified;
        }
        const numbered = `${qualified} (${sourceIdNumber(sourceId)})`;
        return taken(numbered) ? `${numbered} (${this.now()})` : numbered;
    }

    importAnime(input: NewAnime): AnimeRecord {
        const known = this.byTitle(input.title);
        if (known === null) {
            return this.insertAnime(input.title, input.query, input.searchIndex);
        }
        if (numeric(known, 'search_index') < 1) {
            return this.updateAnime(known, 'query = ?, search_index = ?, source_provider = NULL', input.query, input.searchIndex);
        }
        return toAnime(known);
    }

    seasonTaken(series: string, season: number, exceptAnimeId: number): boolean {
        return this.all('SELECT * FROM anime WHERE season = ? AND id != ?', season, exceptAnimeId).some((row) => {
            const other = nullableText(row, 'series');
            return other !== null && sameSeries(other, series);
        });
    }

    canonicalSeries(series: string, exceptAnimeId = 0): string {
        const known = this.all('SELECT series FROM anime WHERE series IS NOT NULL AND id != ? ORDER BY id', exceptAnimeId).find((row) => {
            return sameSeries(text(row, 'series'), series);
        });
        return known ? text(known, 'series') : series;
    }

    setSeries(animeId: number, series: string | null, season: number | null, seasonName: string | null = null): boolean {
        const anime = this.getAnime(animeId);
        if (!anime) {
            return false;
        }
        if (series !== null && season !== null && this.seasonTaken(series, season, animeId)) {
            return false;
        }
        this.run(
            'UPDATE anime SET series = ?, season = ?, season_name = ? WHERE id = ?',
            series === null ? null : this.canonicalSeries(series, animeId),
            season,
            series === null ? null : seasonName,
            animeId
        );
        return true;
    }

    canPlaceSeries(series: string, season: number, exceptAnimeId: number): boolean {
        const others = this.all('SELECT season, series FROM anime WHERE series IS NOT NULL AND season IS NOT NULL AND id != ?', exceptAnimeId).filter((row) => {
            return sameSeries(text(row, 'series'), series);
        });
        if (!others.some((row) => {
            return numeric(row, 'season') === season;
        })) {
            return true;
        }
        return !others.some((row) => {
            const order = numeric(row, 'season');
            return order >= season && order >= MAX_SEASON;
        });
    }

    placeSeries(animeId: number, series: string | null, season: number | null, seasonName: string | null = null): PlaceSeriesResult {
        return this.transaction(() => {
            const anime = this.getAnime(animeId);
            if (!anime) {
                return { ok: false, reason: 'missing' };
            }
            if (series === null || season === null) {
                this.run('UPDATE anime SET series = NULL, season = NULL, season_name = NULL WHERE id = ?', animeId);
                return { ok: true, shiftedIds: [] };
            }
            const others = this.all('SELECT id, series, season FROM anime WHERE series IS NOT NULL AND season IS NOT NULL AND id != ?', animeId).filter((row) => {
                return sameSeries(text(row, 'series'), series);
            });
            const hasCollision = others.some((row) => {
                return numeric(row, 'season') === season;
            });
            const shiftedIds: number[] = [];
            if (hasCollision) {
                const toShift = others
                    .filter((row) => {
                        return numeric(row, 'season') >= season;
                    })
                    .sort((first, second) => {
                        return numeric(second, 'season') - numeric(first, 'season');
                    });
                if (toShift.some((row) => {
                    return numeric(row, 'season') >= MAX_SEASON;
                })) {
                    return { ok: false, reason: 'overflow' };
                }
                toShift.forEach((row) => {
                    const id = numeric(row, 'id');
                    this.run('UPDATE anime SET season = season + 1 WHERE id = ?', id);
                    shiftedIds.push(id);
                });
            }
            this.run(
                'UPDATE anime SET series = ?, season = ?, season_name = ? WHERE id = ?',
                this.canonicalSeries(series, animeId),
                season,
                seasonName,
                animeId
            );
            return { ok: true, shiftedIds };
        });
    }

    getEpisodeByNumber(animeId: number, number: string): AnimeEpisodeRecord | null {
        const row = this.one('SELECT * FROM episode WHERE anime_id = ? AND number = ?', animeId, number);
        return row ? toEpisode(row) : null;
    }

    relinkEpisode(episodeId: number, filePath: string, sizeBytes: number | null): void {
        this.run('UPDATE episode SET file_path = ?, size_bytes = ? WHERE id = ?', filePath, sizeBytes, episodeId);
    }

    relinkEpisodes(updates: ReadonlyArray<{ episodeId: number; filePath: string; sizeBytes: number | null }>): void {
        this.db.exec('BEGIN');
        try {
            updates.forEach((update) => {
                this.relinkEpisode(update.episodeId, update.filePath, update.sizeBytes);
            });
            this.db.exec('COMMIT');
        } catch (error) {
            this.db.exec('ROLLBACK');
            throw error;
        }
    }

    getEpisodeLocation(episodeId: number): StoredEpisodeLocation | null {
        const row = this.one('SELECT id, anime_id, volume_id, relative_path, file_path, size_bytes FROM episode WHERE id = ?', episodeId);
        if (row === null) {
            return null;
        }
        return {
            episodeId: numeric(row, 'id'),
            animeId: numeric(row, 'anime_id'),
            volumeId: nullableText(row, 'volume_id'),
            relativePath: nullableText(row, 'relative_path'),
            filePath: nullableText(row, 'file_path'),
            sizeBytes: nullableNumeric(row, 'size_bytes')
        };
    }

    episodeLocations(): StoredEpisodeLocation[] {
        return this.all('SELECT id, anime_id, volume_id, relative_path, file_path, size_bytes FROM episode WHERE status = \'done\' AND file_path IS NOT NULL').map((row) => {
            return {
                episodeId: numeric(row, 'id'),
                animeId: numeric(row, 'anime_id'),
                volumeId: nullableText(row, 'volume_id'),
                relativePath: nullableText(row, 'relative_path'),
                filePath: nullableText(row, 'file_path'),
                sizeBytes: nullableNumeric(row, 'size_bytes')
            };
        });
    }

    episodeLocationsOfAnime(animeId: number): StoredEpisodeLocation[] {
        return this.all(`SELECT id, anime_id, volume_id, relative_path, file_path, size_bytes FROM episode WHERE anime_id = ? AND status = 'done' AND file_path IS NOT NULL`, animeId).map((row) => {
            return {
                episodeId: numeric(row, 'id'),
                animeId: numeric(row, 'anime_id'),
                volumeId: nullableText(row, 'volume_id'),
                relativePath: nullableText(row, 'relative_path'),
                filePath: nullableText(row, 'file_path'),
                sizeBytes: nullableNumeric(row, 'size_bytes')
            };
        });
    }

    episodeLocationsWithoutVolume(): StoredEpisodeLocation[] {
        return this.all(`SELECT id, anime_id, volume_id, relative_path, file_path, size_bytes FROM episode WHERE status = 'done' AND file_path IS NOT NULL AND volume_id IS NULL`).map((row) => {
            return {
                episodeId: numeric(row, 'id'),
                animeId: numeric(row, 'anime_id'),
                volumeId: nullableText(row, 'volume_id'),
                relativePath: nullableText(row, 'relative_path'),
                filePath: nullableText(row, 'file_path'),
                sizeBytes: nullableNumeric(row, 'size_bytes')
            };
        });
    }

    episodesOfVolume(volumeId: string): StoredEpisodeLocation[] {
        return this.all(`SELECT id, anime_id, volume_id, relative_path, file_path, size_bytes FROM episode WHERE volume_id = ?`, volumeId).map((row) => {
            return {
                episodeId: numeric(row, 'id'),
                animeId: numeric(row, 'anime_id'),
                volumeId: nullableText(row, 'volume_id'),
                relativePath: nullableText(row, 'relative_path'),
                filePath: nullableText(row, 'file_path'),
                sizeBytes: nullableNumeric(row, 'size_bytes')
            };
        });
    }

    setEpisodeLocations(updates: ReadonlyArray<{ episodeId: number; volumeId: string | null; relativePath: string | null; filePath?: string; sizeBytes?: number | null }>): void {
        if (updates.length === 0) {
            return;
        }
        this.db.exec('BEGIN');
        try {
            updates.forEach((update) => {
                if (update.filePath !== undefined) {
                    if (update.sizeBytes !== undefined) {
                        this.run(
                            'UPDATE episode SET volume_id = ?, relative_path = ?, file_path = ?, size_bytes = ? WHERE id = ?',
                            update.volumeId,
                            update.relativePath,
                            update.filePath,
                            update.sizeBytes,
                            update.episodeId
                        );
                    } else {
                        this.run(
                            'UPDATE episode SET volume_id = ?, relative_path = ?, file_path = ? WHERE id = ?',
                            update.volumeId,
                            update.relativePath,
                            update.filePath,
                            update.episodeId
                        );
                    }
                } else {
                    this.run('UPDATE episode SET volume_id = ?, relative_path = ? WHERE id = ?', update.volumeId, update.relativePath, update.episodeId);
                }
            });
            this.db.exec('COMMIT');
        } catch (error) {
            try {
                this.db.exec('ROLLBACK');
            } catch {
                throw error;
            }
            throw error;
        }
    }

    relinkVolumeEpisodes(volumeId: string, resolvePath: (relativePath: string) => string | null): number {
        const rows = this.episodesOfVolume(volumeId);
        const updates: Array<{ episodeId: number; volumeId: string | null; relativePath: string | null; filePath: string }> = [];
        rows.forEach((row) => {
            if (row.relativePath === null) {
                return;
            }
            const nextPath = resolvePath(row.relativePath);
            if (nextPath !== null && nextPath !== row.filePath) {
                updates.push({ episodeId: row.episodeId, volumeId, relativePath: row.relativePath, filePath: nextPath });
            }
        });
        this.setEpisodeLocations(updates);
        return updates.length;
    }

    purgeVolumeEpisodes(volumeId: string, extraEpisodeIds: readonly number[] = []): { episodeIds: number[]; removedAnimeIds: number[] } {
        const rows = this.episodesOfVolume(volumeId);
        const byId = new Map<number, StoredEpisodeLocation>();
        rows.forEach((row) => {
            byId.set(row.episodeId, row);
        });
        const missingIds = extraEpisodeIds.filter((id) => {
            return !byId.has(id);
        });
        if (missingIds.length > 0) {
            const placeholders = missingIds.map(() => {
                return '?';
            }).join(', ');
            this.all(
                `SELECT id, anime_id, volume_id, relative_path, file_path, size_bytes FROM episode WHERE id IN (${placeholders})`,
                ...missingIds
            ).forEach((row) => {
                const entry: StoredEpisodeLocation = {
                    episodeId: numeric(row, 'id'),
                    animeId: numeric(row, 'anime_id'),
                    volumeId: nullableText(row, 'volume_id'),
                    relativePath: nullableText(row, 'relative_path'),
                    filePath: nullableText(row, 'file_path'),
                    sizeBytes: nullableNumeric(row, 'size_bytes')
                };
                byId.set(entry.episodeId, entry);
            });
        }
        const episodeIds = [...byId.keys()];
        const animeIds = [
            ...new Set(
                [...byId.values()].map((row) => {
                    return row.animeId;
                })
            )
        ];
        const removedAnimeIds: number[] = [];
        this.db.exec('BEGIN');
        try {
            this.run('DELETE FROM episode WHERE volume_id = ?', volumeId);
            if (missingIds.length > 0) {
                const extraPlaceholders = missingIds.map(() => {
                    return '?';
                }).join(', ');
                this.run(`DELETE FROM episode WHERE id IN (${extraPlaceholders})`, ...missingIds);
            }
            if (animeIds.length > 0) {
                const placeholders = animeIds.map(() => {
                    return '?';
                }).join(', ');
                const orphaned = this.all(
                    `SELECT id FROM anime WHERE id IN (${placeholders}) AND NOT EXISTS (SELECT 1 FROM episode WHERE episode.anime_id = anime.id)`,
                    ...animeIds
                );
                orphaned.forEach((row) => {
                    const animeId = numeric(row, 'id');
                    removedAnimeIds.push(animeId);
                });
                if (removedAnimeIds.length > 0) {
                    const orphanPlaceholders = removedAnimeIds.map(() => {
                        return '?';
                    }).join(', ');
                    this.run(`DELETE FROM anime WHERE id IN (${orphanPlaceholders})`, ...removedAnimeIds);
                }
            }
            this.db.exec('COMMIT');
        } catch (error) {
            try {
                this.db.exec('ROLLBACK');
            } catch {
                throw error;
            }
            throw error;
        }
        return { episodeIds, removedAnimeIds };
    }

    registerEpisodes(animeId: number, numbers: readonly string[]): void {
        this.transaction(() => {
            numbers.forEach((number) => {
                this.run(`INSERT INTO episode (anime_id, number, status) VALUES (?, ?, 'idle') ON CONFLICT (anime_id, number) DO NOTHING`, animeId, number);
            });
        });
    }

    hasEpisodesBaseline(animeId: number): boolean {
        return nullableNumeric(this.one('SELECT episodes_baseline_at FROM anime WHERE id = ?', animeId) ?? {}, 'episodes_baseline_at') !== null;
    }

    registerEpisodesBaseline(animeId: number, numbers: readonly string[]): void {
        this.transaction(() => {
            numbers.forEach((number) => {
                this.run(`INSERT INTO episode (anime_id, number, status) VALUES (?, ?, 'idle') ON CONFLICT (anime_id, number) DO NOTHING`, animeId, number);
            });
            this.run('UPDATE anime SET episodes_baseline_at = ? WHERE id = ?', this.now(), animeId);
        });
    }

    registerNewEpisodes(animeId: number, numbers: readonly string[], origin: AnimeArrivalOrigin): string[] {
        const arrived: string[] = [];
        this.transaction(() => {
            const foundAt = this.now();
            numbers.forEach((number) => {
                const row = this.one(
                    `INSERT INTO episode (anime_id, number, status, added_at) VALUES (?, ?, 'idle', ?) ON CONFLICT (anime_id, number) DO NOTHING RETURNING id`,
                    animeId,
                    number,
                    foundAt
                );
                if (row !== null) {
                    arrived.push(number);
                    this.run('INSERT INTO episode_update (anime_id, episode_id, found_at, origin) VALUES (?, ?, ?, ?)', animeId, numeric(row, 'id'), foundAt, origin);
                }
            });
            this.run('DELETE FROM episode_update WHERE id NOT IN (SELECT id FROM episode_update ORDER BY found_at DESC, id DESC LIMIT ?)', MAX_UPDATES_KEPT);
        });
        return arrived;
    }

    airingStates(): AnimeAiringState[] {
        return this.all('SELECT id, title, anilist_id, airing_status, airing_checked_at FROM anime ORDER BY id').map((row) => {
            return {
                id: numeric(row, 'id'),
                title: text(row, 'title'),
                anilistId: nullableNumeric(row, 'anilist_id'),
                status: pick(text(row, 'airing_status'), ANIME_AIRING_STATUSES, null),
                checkedAt: nullableNumeric(row, 'airing_checked_at')
            };
        });
    }

    saveAiring(animeId: number, anilistId: number | null, status: AnimeAiringStatus | null): void {
        const checkedAt = this.now();
        this.run(
            `UPDATE anime
             SET anilist_id = ?,
                 airing_status = ?,
                 airing_checked_at = ?,
                 airing_finished_at = CASE
                     WHEN ? = 'finished' AND (airing_status = 'ongoing' OR (anilist_id IS NOT NULL AND airing_status IS NULL)) THEN ?
                     WHEN ? = 'finished' AND airing_status = 'finished' THEN airing_finished_at
                     ELSE NULL
                 END
             WHERE id = ?`,
            anilistId,
            status,
            checkedAt,
            status,
            checkedAt,
            status,
            animeId
        );
    }

    airingFinishedTimes(): Map<number, number> {
        const times = new Map<number, number>();
        this.all('SELECT id, airing_finished_at FROM anime WHERE airing_finished_at IS NOT NULL').forEach((row) => {
            const finishedAt = nullableNumeric(row, 'airing_finished_at');
            if (finishedAt !== null) {
                times.set(numeric(row, 'id'), finishedAt);
            }
        });
        return times;
    }

    getAnilistId(animeId: number): number | null {
        const row = this.one('SELECT anilist_id FROM anime WHERE id = ?', animeId);
        return row === null ? null : nullableNumeric(row, 'anilist_id');
    }

    setAiringOverride(animeId: number, override: AnimeAiringOverride | null): void {
        this.run('UPDATE anime SET airing_override = ? WHERE id = ?', override, animeId);
    }

    uniqueAnilistId(animeId: number): number | null {
        const row = this.one('SELECT anilist_id FROM anime WHERE id = ? AND (SELECT COUNT(*) FROM anime AS other WHERE other.anilist_id = anime.anilist_id) = 1', animeId);
        return row === null ? null : nullableNumeric(row, 'anilist_id');
    }

    saveSource(animeId: number, found: FoundInSource, sourceProvider: string | null): boolean {
        if (!this.updateSourceIdentity(animeId, found.result.sourceId ?? null, sourceProvider)) {
            return false;
        }
        this.run('UPDATE anime SET query = ?, search_index = ? WHERE id = ?', found.query, found.result.index, animeId);
        return true;
    }

    private movedByAnilistId(sourceId: string, provider: string | null): Row | null {
        const anilistId = anilistIdOfSource(sourceId);
        if (anilistId === null || provider === null) {
            return null;
        }
        const rows = this.all('SELECT * FROM anime WHERE anilist_id = ?', anilistId);
        const [only] = rows;
        if (only === undefined || rows.length > 1 || !isToldByWords(text(only, 'title')) || nullableText(only, 'source_provider') === provider) {
            return null;
        }
        return only;
    }

    animeOfOtherProvider(provider: string): number[] {
        return this.all('SELECT id FROM anime WHERE search_index > 0 AND (source_provider IS NULL OR source_provider != ?)', provider).map((row) => {
            return numeric(row, 'id');
        });
    }

    invalidateOtherProvider(provider: string): void {
        this.run('UPDATE anime SET search_index = 0 WHERE search_index > 0 AND (source_provider IS NULL OR source_provider != ?)', provider);
        this.run('UPDATE anime_history SET search_index = 0 WHERE search_index > 0 AND (source_provider IS NULL OR source_provider != ?)', provider);
    }

    updateSourceIdentity(animeId: number, sourceId: string | null, sourceProvider: string | null): boolean {
        const current = this.one('SELECT source_id, source_provider FROM anime WHERE id = ?', animeId);
        if (current === null) {
            return false;
        }
        const currentId = nullableText(current, 'source_id');
        const currentProvider = nullableText(current, 'source_provider');
        const nextProvider = sourceProvider ?? currentProvider;
        const movedSource = currentProvider !== null && nextProvider !== currentProvider;
        const nextId = sourceId ?? (movedSource ? null : currentId);
        if (currentId === nextId && currentProvider === nextProvider) {
            return true;
        }
        if (nextId !== null) {
            const conflict = this.one(
                'SELECT id FROM anime WHERE id != ? AND source_id = ? AND (source_provider IS NULL OR ? IS NULL OR source_provider = ?) LIMIT 1',
                animeId,
                nextId,
                nextProvider,
                nextProvider
            );
            if (conflict !== null) {
                return false;
            }
        }
        this.run('UPDATE anime SET source_id = ?, source_provider = ? WHERE id = ?', nextId, nextProvider, animeId);
        return true;
    }

    updates(limit = 200): AnimeUpdateEntry[] {
        return this.all(
            `SELECT u.id AS id, u.anime_id AS anime_id, u.episode_id AS episode_id, u.found_at AS found_at, u.origin AS origin,
                    a.title AS title, a.audio AS audio, e.number AS number, e.status AS status
             FROM episode_update u
             JOIN anime a ON a.id = u.anime_id
             JOIN episode e ON e.id = u.episode_id
             ORDER BY u.found_at DESC, u.id DESC LIMIT ?`,
            limit
        ).map((row) => {
            return {
                id: numeric(row, 'id'),
                animeId: numeric(row, 'anime_id'),
                animeTitle: text(row, 'title'),
                        episodeId: numeric(row, 'episode_id'),
                episodeNumber: text(row, 'number'),
                foundAt: numeric(row, 'found_at'),
                origin: pick(text(row, 'origin'), ARRIVAL_ORIGINS, 'auto'),
                status: pick(text(row, 'status'), EPISODE_STATUSES, 'error')
            };
        });
    }

    clearUpdates(): void {
        this.run('DELETE FROM episode_update');
    }

    seasonsOfSeries(series: string, exceptAnimeIds: readonly number[] = []): number[] {
        return this.all('SELECT * FROM anime WHERE series IS NOT NULL AND season IS NOT NULL')
            .filter((row) => {
                return !exceptAnimeIds.includes(numeric(row, 'id')) && sameSeries(text(row, 'series'), series);
            })
            .map((row) => {
                return numeric(row, 'season');
            });
    }

    firstFreeSeason(series: string, exceptAnimeIds: readonly number[] = []): number {
        return Math.max(0, ...this.seasonsOfSeries(series, exceptAnimeIds)) + 1;
    }

    renameSeries(animeIds: readonly number[], series: string): { ok: true } | { ok: false; anime: string; season: number; suggested: number } {
        const animes = animeIds.flatMap((id) => {
            const anime = this.getAnime(id);
            return anime === null ? [] : [anime];
        });
        const known = this.all('SELECT id, series FROM anime WHERE series IS NOT NULL ORDER BY id').find((row) => {
            return !animeIds.includes(numeric(row, 'id')) && sameSeries(text(row, 'series'), series);
        });
        const name = known ? text(known, 'series') : series;
        const moves = animes.map((anime) => {
            return { anime, season: anime.season ?? 1 };
        });
        const clash = moves.find(({ season }) => {
            return this.seasonsOfSeries(name, animeIds).includes(season);
        });
        if (clash) {
            return { ok: false, anime: clash.anime.title, season: clash.season, suggested: this.firstFreeSeason(name, animeIds) };
        }
        this.db.exec('BEGIN');
        try {
            moves.forEach(({ anime, season }) => {
                this.run('UPDATE anime SET series = ?, season = ?, season_name = ? WHERE id = ?', name, season, anime.seasonName, anime.id);
            });
            this.db.exec('COMMIT');
        } catch (error) {
            this.db.exec('ROLLBACK');
            throw error;
        }
        return { ok: true };
    }

    ensureEpisode(animeId: number, number: string): AnimeEpisodeRecord {
        const row = this.one(
            `INSERT INTO episode (anime_id, number, status) VALUES (?, ?, 'queued')
             ON CONFLICT (anime_id, number) DO UPDATE SET
                status = CASE WHEN status = 'done' THEN status ELSE 'queued' END,
                error_code = CASE WHEN status = 'done' THEN error_code ELSE NULL END,
                error_raw = CASE WHEN status = 'done' THEN error_raw ELSE NULL END,
                error_details = CASE WHEN status = 'done' THEN error_details ELSE NULL END
             RETURNING *`,
            animeId,
            number
        );
        return toEpisode(row ?? {});
    }

    findAnime(title: string, sourceId?: string | null, sourceProvider?: string | null): AnimeRecord | null {
        if (sourceId !== undefined && sourceId !== null && sourceId !== '') {
            const provider = sourceProvider ?? null;
            const row = this.one(
                `SELECT * FROM anime WHERE (
                    (source_id = ? AND (source_provider IS NULL OR ? IS NULL OR source_provider = ?))
                    OR (title = ? AND source_id IS NULL)
                    OR (title = ? AND ? IS NOT NULL AND ((source_provider IS NOT NULL AND source_provider != ?) OR (source_provider IS NULL AND search_index = 0)))
                 ) ORDER BY (source_id = ?) DESC, ${SUBTITLED_FIRST} LIMIT 1`,
                sourceId,
                provider,
                provider,
                title,
                title,
                provider,
                provider,
                sourceId
            ) ?? this.movedByAnilistId(sourceId, provider);
            return row ? toAnime(row) : null;
        }
        const row = this.byTitle(title);
        return row ? toAnime(row) : null;
    }

    getAnime(id: number): AnimeRecord | null {
        const row = this.one('SELECT * FROM anime WHERE id = ?', id);
        return row ? toAnime(row) : null;
    }

    getEpisode(id: number): AnimeEpisodeRecord | null {
        const row = this.one('SELECT * FROM episode WHERE id = ?', id);
        return row ? toEpisode(row) : null;
    }

    getLibraryAnime(id: number): LibraryAnime | null {
        const anime = this.getAnime(id);
        return anime ? { ...anime, episodes: this.episodesOf(id) } : null;
    }

    private episodesOf(animeId: number): AnimeEpisodeRecord[] {
        return this.all('SELECT * FROM episode WHERE anime_id = ?', animeId).map(toEpisode).sort(compareEpisodes);
    }

    list(): LibraryAnime[] {
        const animes = this.all(`SELECT * FROM anime ORDER BY title COLLATE NOCASE, ${SUBTITLED_FIRST}`).map(toAnime);
        if (animes.length === 0) {
            return [];
        }
        const episodesByAnime = new Map<number, AnimeEpisodeRecord[]>();
        this.all('SELECT * FROM episode').forEach((row) => {
            const episode = toEpisode(row);
            const list = episodesByAnime.get(episode.animeId);
            if (list === undefined) {
                episodesByAnime.set(episode.animeId, [episode]);
            } else {
                list.push(episode);
            }
        });
        return animes.map((anime) => {
            const episodes = episodesByAnime.get(anime.id);
            if (episodes !== undefined) {
                episodes.sort(compareEpisodes);
            }
            return { ...anime, episodes: episodes ?? [] };
        });
    }

    markDownloading(episodeId: number): void {
        this.run(`UPDATE episode SET status = 'downloading', error_code = NULL, error_raw = NULL, error_details = NULL WHERE id = ?`, episodeId);
    }

    markPaused(episodeId: number): void {
        this.run(`UPDATE episode SET status = 'paused', error_code = NULL, error_raw = NULL, error_details = NULL WHERE id = ?`, episodeId);
    }

    markForRedownload(episodeId: number): void {
        this.run(`UPDATE episode SET status = 'queued', file_path = NULL, volume_id = NULL, relative_path = NULL, size_bytes = NULL, no_audio = NULL, error_code = NULL, error_raw = NULL, error_details = NULL WHERE id = ? AND status = 'done'`, episodeId);
    }

    markForReplacement(episodeId: number): void {
        this.run(`UPDATE episode SET status = 'queued', error_code = NULL, error_raw = NULL, error_details = NULL WHERE id = ? AND status = 'done'`, episodeId);
    }

    forgetOldVideo(episodeId: number): void {
        this.run('UPDATE episode SET file_path = NULL, volume_id = NULL, relative_path = NULL, size_bytes = NULL, no_audio = NULL WHERE id = ?', episodeId);
    }

    keepOldVideo(episodeId: number): void {
        this.run(`UPDATE episode SET status = 'done', error_code = NULL, error_raw = NULL, error_details = NULL WHERE id = ? AND file_path IS NOT NULL`, episodeId);
    }

    markDone(
        episodeId: number,
        filePath: string,
        sizeBytes: number | null,
        location?: { volumeId: string; relativePath: string } | null,
        resetAudio = false
    ): void {
        const audioAssignment = resetAudio ? ', no_audio = NULL' : '';
        if (location !== undefined) {
            this.run(
                `UPDATE episode SET status = 'done', file_path = ?, volume_id = ?, relative_path = ?, size_bytes = ?${audioAssignment}, error_code = NULL, error_raw = NULL, error_details = NULL, downloaded_at = ? WHERE id = ?`,
                filePath,
                location?.volumeId ?? null,
                location?.relativePath ?? null,
                sizeBytes,
                this.now(),
                episodeId
            );
            return;
        }
        this.run(
            `UPDATE episode SET status = 'done', file_path = ?, size_bytes = ?${audioAssignment}, error_code = NULL, error_raw = NULL, error_details = NULL, downloaded_at = ? WHERE id = ?`,
            filePath,
            sizeBytes,
            this.now(),
            episodeId
        );
    }

    updateFileSize(episodeId: number, filePath: string, sizeBytes: number): void {
        this.run(`UPDATE episode SET size_bytes = ? WHERE id = ? AND status = 'done' AND file_path = ?`, sizeBytes, episodeId, filePath);
    }

    markAudioChecked(episodeId: number, filePath: string, hasAudio: boolean): void {
        this.run(`UPDATE episode SET no_audio = ? WHERE id = ? AND status = 'done' AND file_path = ?`, hasAudio ? 0 : 1, episodeId, filePath);
    }

    episodesToCheckAudio(): AnimeEpisodeRecord[] {
        return this.all(`SELECT * FROM episode WHERE status = 'done' AND file_path IS NOT NULL AND no_audio IS NULL ORDER BY anime_id, id`).map(toEpisode);
    }

    markFailed(episodeId: number, status: 'error' | 'cancelled', error: AniError | null): void {
        this.run(
            `UPDATE episode SET status = ?, error_code = ?, error_raw = ?, error_details = ? WHERE id = ?`,
            status,
            error?.code ?? null,
            error?.raw ?? null,
            serializeErrorDetails(error?.details),
            episodeId
        );
    }

    pausedEpisodes(): AnimeEpisodeRecord[] {
        return this.all(`SELECT * FROM episode WHERE status = 'paused' ORDER BY anime_id, id`).map(toEpisode);
    }

    enableAutoRetry(episodeId: number): void {
        this.run(
            `INSERT INTO episode_auto_retry (episode_id, attempts, next_retry_at) VALUES (?, 0, NULL)
             ON CONFLICT (episode_id) DO UPDATE SET attempts = 0, next_retry_at = NULL`,
            episodeId
        );
    }

    getAutoRetry(episodeId: number): EpisodeAutoRetryRecord | null {
        const row = this.one('SELECT episode_id, attempts, next_retry_at FROM episode_auto_retry WHERE episode_id = ?', episodeId);
        return row ? toAutoRetry(row) : null;
    }

    scheduleAutoRetry(episodeId: number, attempts: number, nextRetryAt: number): void {
        this.run('UPDATE episode_auto_retry SET attempts = ?, next_retry_at = ? WHERE episode_id = ?', attempts, nextRetryAt, episodeId);
    }

    clearAutoRetrySchedule(episodeId: number): void {
        this.run('UPDATE episode_auto_retry SET next_retry_at = NULL WHERE episode_id = ? AND next_retry_at IS NOT NULL', episodeId);
    }

    removeAutoRetry(episodeId: number): void {
        this.run('DELETE FROM episode_auto_retry WHERE episode_id = ?', episodeId);
    }

    pruneFinishedAutoRetries(): void {
        this.run(
            `DELETE FROM episode_auto_retry WHERE EXISTS (SELECT 1 FROM episode WHERE id = episode_auto_retry.episode_id AND status IN ('done', 'cancelled'))`
        );
    }

    autoRetryEpisodes(): AutoRetryEpisode[] {
        return this.all(
            `SELECT e.*, r.attempts AS retry_attempts, r.next_retry_at AS retry_next_at
             FROM episode_auto_retry r
             JOIN episode e ON e.id = r.episode_id
             WHERE e.status = 'error'
             ORDER BY e.anime_id, e.id`
        ).map((row) => {
            return {
                episode: toEpisode(row),
                retry: {
                    episodeId: numeric(row, 'id'),
                    attempts: numeric(row, 'retry_attempts'),
                    nextRetryAt: nullableNumeric(row, 'retry_next_at')
                }
            };
        });
    }

    failInterrupted(): void {
        this.run(`UPDATE episode SET status = 'done', error_code = NULL, error_raw = NULL, error_details = NULL WHERE status IN ('queued', 'downloading', 'paused') AND file_path IS NOT NULL`);
        this.run(
            `UPDATE episode SET status = 'error', error_code = 'UNKNOWN', error_raw = ?, error_details = NULL WHERE status IN ('queued', 'downloading')`,
            INTERRUPTED_MESSAGE
        );
    }

    saveProgress(update: AnimeProgressUpdate): void {
        this.run(
            `UPDATE episode SET position_seconds = ?, duration_seconds = ?, watched = ? WHERE id = ?`,
            update.positionSeconds,
            update.durationSeconds,
            update.watched ? 1 : 0,
            update.episodeId
        );
    }

    recordHistory(request: AnimeHistoryRequest, sourceProvider: string | null = null): void {
        const now = this.now();
        const watchedAt = request.episode === null ? null : now;
        const known = this.one(`SELECT id FROM anime_history WHERE title = ? ORDER BY ${SUBTITLED_FIRST} LIMIT 1`, request.title);
        if (known === null) {
            this.run(
                'INSERT INTO anime_history (title, query, search_index, audio, episode, opened_at, watched_at, source_provider) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
                request.title,
                request.query,
                request.index,
                STORED_AUDIO,
                request.episode,
                now,
                watchedAt,
                sourceProvider
            );
        } else {
            const id = numeric(known, 'id');
            this.run(
                `UPDATE anime_history SET query = ?, search_index = ?, episode = COALESCE(?, episode), opened_at = ?, watched_at = COALESCE(?, watched_at), source_provider = COALESCE(?, source_provider)
                 WHERE id = ?`,
                request.query,
                request.index,
                request.episode,
                now,
                watchedAt,
                sourceProvider,
                id
            );
            this.run('DELETE FROM anime_history WHERE title = ? AND id != ?', request.title, id);
        }
        this.run(
            `DELETE FROM anime_history WHERE id NOT IN (SELECT id FROM anime_history ORDER BY opened_at DESC, id DESC LIMIT ?)`,
            MAX_HISTORY_ENTRIES
        );
    }

    listHistory(): AnimeHistoryEntry[] {
        return this.all('SELECT * FROM anime_history ORDER BY opened_at DESC, id DESC').map(toHistoryEntry);
    }

    removeHistory(id: number): void {
        this.run('DELETE FROM anime_history WHERE id = ?', id);
    }

    clearHistory(): void {
        this.run('DELETE FROM anime_history');
    }

    findScheduleCache(from: number, to: number, since: number): AnimeScheduleEntry[] | null {
        const row = this.one(
            'SELECT entries FROM anime_schedule_cache WHERE from_at <= ? AND to_at >= ? AND fetched_at >= ? ORDER BY fetched_at DESC LIMIT 1',
            from,
            to,
            since
        );
        if (!row) {
            return null;
        }
        try {
            const entries: unknown = JSON.parse(text(row, 'entries'));
            if (!Array.isArray(entries)) {
                return null;
            }
            const listed = entries as AnimeScheduleEntry[];
            if (
                listed.some((entry) => {
                    return !('english' in entry) || !('romaji' in entry);
                })
            ) {
                return null;
            }
            return listed.filter((entry) => {
                return typeof entry.airingAt === 'number' && entry.airingAt >= from && entry.airingAt < to;
            });
        } catch {
            return null;
        }
    }

    saveScheduleCache(from: number, to: number, entries: readonly AnimeScheduleEntry[], since: number): void {
        this.run(
            `INSERT INTO anime_schedule_cache (from_at, to_at, fetched_at, entries) VALUES (?, ?, ?, ?)
             ON CONFLICT (from_at, to_at) DO UPDATE SET fetched_at = excluded.fetched_at, entries = excluded.entries`,
            from,
            to,
            this.now(),
            JSON.stringify(entries)
        );
        this.run('DELETE FROM anime_schedule_cache WHERE fetched_at < ?', since);
    }

    getCover(key: string): StoredCover | null {
        const row = this.one('SELECT * FROM anime_cover WHERE key = ?', key);
        return row ? { url: nullableText(row, 'url'), checkedAt: numeric(row, 'checked_at') } : null;
    }

    saveCover(key: string, url: string | null): void {
        this.run(
            `INSERT INTO anime_cover (key, url, checked_at) VALUES (?, ?, ?)
             ON CONFLICT (key) DO UPDATE SET url = excluded.url, checked_at = excluded.checked_at`,
            key,
            url,
            this.now()
        );
    }

    private referencedIndex(platform: NodeJS.Platform): { paths: Set<string>; byVolume: Map<string, Set<string>> } {
        const paths = new Set<string>();
        const byVolume = new Map<string, Set<string>>();
        this.all('SELECT volume_id, relative_path, file_path FROM episode WHERE file_path IS NOT NULL OR relative_path IS NOT NULL').forEach((row) => {
            const candidatePath = nullableText(row, 'file_path');
            if (candidatePath !== null) {
                paths.add(pathKey(candidatePath, platform));
            }
            const volumeId = nullableText(row, 'volume_id');
            const relativePath = nullableText(row, 'relative_path');
            if (volumeId !== null && relativePath !== null) {
                const normalized = platform === 'win32' ? relativePath.replace(/\\/g, '/').toLowerCase() : relativePath;
                const set = byVolume.get(volumeId) ?? new Set<string>();
                set.add(normalized);
                byVolume.set(volumeId, set);
            }
        });
        return { paths, byVolume };
    }

    private isReferencedInIndex(
        filePath: string,
        location: StoredEpisodeLocation | null,
        index: { paths: Set<string>; byVolume: Map<string, Set<string>> },
        platform: NodeJS.Platform
    ): boolean {
        if (index.paths.has(pathKey(filePath, platform))) {
            return true;
        }
        if (location?.volumeId !== null && location?.volumeId !== undefined && location.relativePath !== null) {
            const wantedRelative = platform === 'win32' ? location.relativePath.replace(/\\/g, '/').toLowerCase() : location.relativePath;
            return index.byVolume.get(location.volumeId)?.has(wantedRelative) ?? false;
        }
        return false;
    }

    removeEpisode(episodeId: number, platform: NodeJS.Platform = process.platform): string | null {
        const location = this.getEpisodeLocation(episodeId);
        const filePath = location?.filePath ?? null;
        this.run('DELETE FROM episode WHERE id = ?', episodeId);
        if (filePath === null) {
            return null;
        }
        return !this.isReferencedInIndex(filePath, location, this.referencedIndex(platform), platform) ? filePath : null;
    }

    removeAnime(animeId: number, platform: NodeJS.Platform = process.platform): string[] {
        const locations = this.all('SELECT * FROM episode WHERE anime_id = ? AND file_path IS NOT NULL', animeId)
            .sort((first, second) => {
                return compareEpisodes(toEpisode(first), toEpisode(second));
            })
            .map((row) => {
                const loc: StoredEpisodeLocation = {
                    episodeId: numeric(row, 'id'),
                    animeId: numeric(row, 'anime_id'),
                    volumeId: nullableText(row, 'volume_id'),
                    relativePath: nullableText(row, 'relative_path'),
                    filePath: nullableText(row, 'file_path'),
                    sizeBytes: nullableNumeric(row, 'size_bytes')
                };
                return { filePath: loc.filePath as string, location: loc };
            });
        this.run('DELETE FROM anime WHERE id = ?', animeId);
        if (locations.length === 0) {
            return [];
        }
        const index = this.referencedIndex(platform);
        return locations
            .filter(({ filePath, location }) => {
                return !this.isReferencedInIndex(filePath, location, index, platform);
            })
            .map(({ filePath }) => {
                return filePath;
            });
    }
}
