import {
    ANIME_AIRING_OVERRIDES,
    DEFAULT_TRANSLATION_LANGUAGE,
    IDLE_CHECK_STATE,
    MAX_SEARCH_RESULTS,
    type AniError,
    type AnimeCheckResponse,
    type AnimeCheckState,
    type AnimeEpisodeRecord,
    type AnimeHistoryEntry,
    type AnimeHistoryRequest,
    type AnimeDownloadRequest,
    type AnimeDownloadResponse,
    type AnimeAudioCheckResponse,
    type AnimeRepairResponse,
    type AnimeImportResponse,
    type AnimeMigrationResponse,
    type AnimeProgressUpdate,
    type AnimeScheduleRequest,
    type AnimeScheduleResponse,
    type AnimeSeriesResponse,
    type AnimeStreamResponse,
    type AnimeSubtitleCheckResponse,
    type AnimeSubtitleDeleteResponse,
    type AnimeSubtitleImportResponse,
    type AnimeSubtitleTrack,
    type AnimeUpdateEntry,
    type SubtitleEstimateRequest,
    type SubtitleGenerateEstimateResponse,
    type SubtitleGenerateManyResponse,
    type SubtitleGenerateRequest,
    type SubtitleGenerateResponse,
    type SubtitleGenerateSetupRequest,
    type SubtitleGenerateSetupResponse,
    type SubtitleJobs,
    type SubtitleTranslatableResponse,
    TRANSCRIPTION_LANGUAGES,
    type TranscriptionLanguage,
    type SubtitleEstimateResponse,
    type SubtitleTranslateRequest,
    type SubtitleTranslateResponse,
    asTranslationLanguage,
    type TranslationLanguage
} from '@shared/anime';
import { IPC } from '@shared/constants';
import { cleanSeasonName, cleanSeriesName, isValidSeason, MAX_SEASON, sameSeries } from '@shared/series';
import type { AnimeAddResponse, AnimeRenameSeriesResponse, AnimeStatus, LibraryAnime } from '@shared/anime';
import type { AnimeDb } from '../services/animeDb';
import { animeFolderOf, animeFoldersToRemove, episodeFolderOf, filesOfEpisode, foldersWithoutOthers, isInsideDirectory, pathKey, seriesFolderOf } from '../services/animeFiles';
import type { AnimeDownloadQueue } from '../services/animeDownloadQueue';
import type { AnimeUpdateChecker } from '../services/animeUpdateChecker';
import { isValidEpisode, isValidIndex, sanitizeQuery } from '../services/aniArgsBuilder';
import type { AniCliService } from '../services/aniCliService';
import type { StreamSessions } from '../services/streamProxy';
import { createStorageOperationLock, type StorageOperationLock } from '../services/storage/operationLock';
import type { IpcMainLike } from './registerHandlers';

export const MAX_TEXT_LENGTH = 200;
export const MAX_EPISODES_PER_REQUEST = 2000;
export const MAX_SCHEDULE_SPAN_SECONDS = 8 * 24 * 60 * 60;

export interface AnimeHandlerDependencies {
    service: Pick<AniCliService, 'isAvailable' | 'info' | 'searchListing' | 'episodes' | 'resolveStream'>;
    covers: { find: (title: string) => Promise<string | null> };
    updates: Pick<AnimeUpdateChecker, 'checkNow' | 'checkAnime' | 'state'>;
    schedule: { list: (request: AnimeScheduleRequest) => Promise<AnimeScheduleResponse> };
    streams: Pick<StreamSessions, 'create' | 'close'>;
    queue: AnimeDownloadQueue;
    db: AnimeDb;
    removeFiles: (paths: string[]) => void;
    removeFolders: (paths: string[]) => void;
    removeEmptyFolders: (paths: string[]) => void;
    fileExists: (path: string) => boolean;
    isFileOffline?: (path: string) => boolean;
    isEpisodeOffline?: (episodeId: number) => boolean;
    resolveEpisodeState?: (episode: AnimeEpisodeRecord) => { fileMissing: boolean; volumeOffline: boolean };
    resolveLibraryEpisodeStates?: (library: readonly LibraryAnime[]) => Map<number, { fileMissing: boolean; volumeOffline: boolean }>;
    resolveAnimeEpisodeStates?: (anime: LibraryAnime) => Map<number, { fileMissing: boolean; volumeOffline: boolean }>;
    invalidateFileStates?: (episodeIds?: readonly number[]) => void;
    refreshMetadata: (episodeId: number) => void;
    importLibrary: () => Promise<AnimeImportResponse>;
    checkAudio: () => Promise<AnimeAudioCheckResponse>;
    repairEpisodes: (episodeIds: number[]) => Promise<AnimeRepairResponse>;
    migrateFolder: () => Promise<AnimeMigrationResponse>;
    openFolder: (path: string) => void;
    baseDirectory: () => string;
    sourceProvider?: () => string | null;
    platform?: NodeJS.Platform;
    operationLock?: StorageOperationLock;
    onLibraryChanged: () => void;
    subtitles: {
        list: (episodeId: number) => AnimeSubtitleTrack[];
        import: (episodeId: number) => Promise<AnimeSubtitleImportResponse>;
        deleteTranslated: (episodeId: number, trackId: string) => AnimeSubtitleDeleteResponse;
        check: (episodeId: number) => Promise<AnimeSubtitleCheckResponse>;
        translate: (request: SubtitleTranslateRequest) => Promise<SubtitleTranslateResponse>;
        translatable: (episodeIds: readonly number[]) => SubtitleTranslatableResponse;
        estimate: (request: SubtitleEstimateRequest) => Promise<SubtitleEstimateResponse>;
        cancelTranslation: (episodeId: number | null) => void;
        generate: (request: SubtitleGenerateRequest) => Promise<SubtitleGenerateResponse>;
        generatable: (episodeIds: readonly number[], missingSubtitleLanguage?: TranslationLanguage) => number[];
        generationSetup: (request: SubtitleGenerateSetupRequest) => Promise<SubtitleGenerateSetupResponse>;
        estimateGeneration: (episodeId: number) => Promise<SubtitleGenerateEstimateResponse>;
        cancelGeneration: (episodeId: number) => void;
        resumeGeneration: (episodeId: number | null) => void;
        retryGeneration: (episodeId: number) => Promise<SubtitleGenerateResponse> | null;
        dismissGeneration: (episodeId: number) => void;
        forgetGenerations: (episodeIds: readonly number[]) => void;
        jobs: () => SubtitleJobs;
    };
}

const UNSUPPORTED: AniError = { code: 'UNKNOWN', raw: 'The anime section is only available on Linux.' };

function asText(value: unknown): string {
    return typeof value === 'string' ? value : '';
}

function asLoadedCount(value: unknown): number | null {
    if (value === undefined) {
        return 0;
    }
    return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_SEARCH_RESULTS ? value : null;
}

function asId(value: unknown): number | null {
    return typeof value === 'number' && Number.isInteger(value) && value >= 1 ? value : null;
}

function validIds(value: unknown): number[] {
    const ids = (Array.isArray(value) ? value : []).map(asId).filter((id): id is number => {
        return id !== null;
    });
    return [...new Set(ids)];
}

function asSpokenLanguage(value: unknown): TranscriptionLanguage | null {
    return TRANSCRIPTION_LANGUAGES.find((language) => {
        return language === value;
    }) ?? null;
}

function asGenerateSetup(raw: Record<string, unknown>): SubtitleGenerateSetupRequest | null {
    const audioLanguage = asSpokenLanguage(raw.audioLanguage);
    const language = asTranslationLanguage(raw.language);
    if (audioLanguage === null || language === null) {
        return null;
    }
    return raw.proofread === true ? { audioLanguage, language, proofread: true } : { audioLanguage, language };
}

function asTrackId(value: unknown): string | null | undefined {
    if (value === null || value === undefined) {
        return null;
    }
    return typeof value === 'string' && value.length <= MAX_TEXT_LENGTH ? value : undefined;
}

function invalid(raw: string): { ok: false; error: AniError } {
    return { ok: false, error: { code: 'INVALID_SELECTION', raw } };
}

function validQuery(value: unknown): string | null {
    const query = sanitizeQuery(asText(value).slice(0, MAX_TEXT_LENGTH));
    return query.length > 0 ? query : null;
}

export function asSourceId(value: unknown): string | null {
    return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_:-]{0,200}$/.test(value) ? value : null;
}

export function parseDownloadRequest(input: unknown): AnimeDownloadRequest | string {
    const raw = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
    const title = asText(raw.title).trim().slice(0, MAX_TEXT_LENGTH);
    const query = validQuery(raw.query);
    const index = raw.index;
    const episodes = Array.isArray(raw.episodes) ? raw.episodes : [];
    if (title.length === 0 || query === null) {
        return 'The anime name is missing.';
    }
    if (typeof index !== 'number' || !isValidIndex(index)) {
        return 'The position of the anime in the search is invalid.';
    }
    const numbers = [...new Set(episodes.map(asText))];
    if (numbers.length === 0 || numbers.length > MAX_EPISODES_PER_REQUEST || !numbers.every(isValidEpisode)) {
        return 'The episodes are invalid.';
    }
    const joined = parseSeries(raw.series, raw.season, raw.seasonName);
    if (joined === 'invalid') {
        return 'The series, the order or the name is invalid.';
    }
    const sourceId = asSourceId(raw.sourceId);
    return { title, query, index, episodes: numbers, ...(sourceId === null ? {} : { sourceId }), ...(joined ?? {}) };
}

function parseSeries(series: unknown, season: unknown, seasonName: unknown): { series: string; season: number; seasonName?: string | null } | 'invalid' | null {
    const noSeries = series === undefined || series === null || series === '';
    const noSeason = season === undefined || season === null;
    if (noSeries && noSeason) {
        return null;
    }
    const cleaned = noSeries ? null : cleanSeriesName(asText(series));
    if (cleaned === null || !isValidSeason(season)) {
        return 'invalid';
    }
    if (seasonName === undefined) {
        return { series: cleaned, season };
    }
    const name = seasonName === null ? null : cleanSeasonName(asText(seasonName));
    return name === undefined ? 'invalid' : { series: cleaned, season, seasonName: name };
}

export function parseHistoryRequest(input: unknown): AnimeHistoryRequest | null {
    const raw = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
    const title = asText(raw.title).trim().slice(0, MAX_TEXT_LENGTH);
    const query = validQuery(raw.query);
    const { index } = raw;
    const episode = raw.episode === null || raw.episode === undefined ? null : asText(raw.episode);
    if (title.length === 0 || query === null || typeof index !== 'number' || !Number.isInteger(index) || index < 0) {
        return null;
    }
    if (episode !== null && !isValidEpisode(episode)) {
        return null;
    }
    return { title, query, index, episode };
}

export function parseScheduleRequest(input: unknown): AnimeScheduleRequest | null {
    const raw = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
    const { from, to } = raw;
    if (typeof from !== 'number' || typeof to !== 'number' || !Number.isInteger(from) || !Number.isInteger(to)) {
        return null;
    }
    if (from < 1 || to <= from || to - from > MAX_SCHEDULE_SPAN_SECONDS) {
        return null;
    }
    return { from, to, refresh: raw.refresh === true };
}

export function parseProgress(input: unknown): AnimeProgressUpdate | null {
    const raw = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
    const episodeId = asId(raw.episodeId);
    const { positionSeconds, durationSeconds, watched } = raw;
    if (
        episodeId === null ||
        typeof positionSeconds !== 'number' ||
        typeof durationSeconds !== 'number' ||
        typeof watched !== 'boolean' ||
        !Number.isFinite(positionSeconds) ||
        !Number.isFinite(durationSeconds) ||
        positionSeconds < 0 ||
        durationSeconds < 0
    ) {
        return null;
    }
    return { episodeId, positionSeconds, durationSeconds, watched };
}

function emptiedFolders(episodes: readonly AnimeEpisodeRecord[], platform: NodeJS.Platform | undefined): string[] {
    const inFolders = episodes.filter((episode) => {
        return episode.filePath !== null && episodeFolderOf(episode.filePath, episode.number, platform) !== null;
    });
    const episodeFolders = inFolders.map((episode) => {
        return episodeFolderOf(episode.filePath as string, episode.number, platform) as string;
    });
    const animeFolders = inFolders.map((episode) => {
        return animeFolderOf(episode.filePath as string, episode.number, platform);
    });
    const seriesFolders = animeFolders.flatMap((folder) => {
        const series = seriesFolderOf(folder, platform);
        return series === null ? [] : [series];
    });
    return [...new Set([...episodeFolders, ...animeFolders, ...seriesFolders])];
}

function registerUnsupported(ipcMain: IpcMainLike): void {
    const status: AnimeStatus = { supported: false, available: false, aniCli: null };
    ipcMain.handle(IPC.animeStatus, () => {
        return status;
    });
    ipcMain.handle(IPC.animeSearch, () => {
        return { ok: false, error: UNSUPPORTED };
    });
    ipcMain.handle(IPC.animeEpisodes, () => {
        return { ok: false, error: UNSUPPORTED };
    });
    ipcMain.handle(IPC.animeDownload, (): AnimeDownloadResponse => {
        return { ok: false, message: UNSUPPORTED.raw };
    });
    ipcMain.handle(IPC.animeAddToLibrary, (): AnimeAddResponse => {
        return { ok: false, reason: 'invalid' };
    });
    ipcMain.handle(IPC.animeDownloadMissing, (): void => {
        return undefined;
    });
    ipcMain.handle(IPC.animeOpenSeriesFolder, (): void => {
        return undefined;
    });
    ipcMain.handle(IPC.animeRenameSeries, (): AnimeRenameSeriesResponse => {
        return { ok: false, reason: 'invalid' };
    });
    ipcMain.handle(IPC.animeSchedule, (): AnimeScheduleResponse => {
        return { ok: false, error: UNSUPPORTED };
    });
    ipcMain.handle(IPC.animeCover, (): null => {
        return null;
    });
    ipcMain.handle(IPC.animeUpdates, (): AnimeUpdateEntry[] => {
        return [];
    });
    ipcMain.handle(IPC.animeUpdatesClear, (): void => {
        return undefined;
    });
    ipcMain.handle(IPC.animeCheckNew, (): AnimeCheckResponse => {
        return { ok: false, error: { code: 'UNKNOWN', message: UNSUPPORTED.raw } };
    });
    ipcMain.handle(IPC.animeCheckState, (): AnimeCheckState => {
        return IDLE_CHECK_STATE;
    });
    ipcMain.handle(IPC.animeSetAiring, (): void => {
        return undefined;
    });
    ipcMain.handle(IPC.animeLibrary, () => {
        return [];
    });
    ipcMain.handle(IPC.animeLibraryEntry, () => {
        return null;
    });
    ipcMain.handle(IPC.animeJobs, () => {
        return [];
    });
    ipcMain.handle(IPC.animeSubtitleJobs, (): SubtitleJobs => {
        return { translations: [], generations: [] };
    });
    ipcMain.handle(IPC.animeHistoryList, (): AnimeHistoryEntry[] => {
        return [];
    });
    ipcMain.handle(IPC.animeStreamOpen, (): AnimeStreamResponse => {
        return { ok: false, error: UNSUPPORTED };
    });
    ipcMain.handle(IPC.animeImportLibrary, (): AnimeImportResponse => {
        return { ok: false, reason: 'cancelled' };
    });
    ipcMain.handle(IPC.animeCheckAudio, (): AnimeAudioCheckResponse => {
        return { ok: false, reason: 'unsupported' };
    });
    ipcMain.handle(IPC.animeRepairEpisodes, (): AnimeRepairResponse => {
        return { ok: false, reason: 'unsupported' };
    });
    ipcMain.handle(IPC.animeMigrateFolder, (): AnimeMigrationResponse => {
        return { ok: false, reason: 'failed' };
    });
    ipcMain.handle(IPC.animeSetSeries, (): AnimeSeriesResponse => {
        return { ok: false, reason: 'invalid' };
    });
    ipcMain.handle(IPC.animeSubtitles, (): AnimeSubtitleTrack[] => {
        return [];
    });
    ipcMain.handle(IPC.animeSubtitleImport, (): AnimeSubtitleImportResponse => {
        return { ok: false, reason: 'missing' };
    });
    ipcMain.handle(IPC.animeSubtitleDelete, (): AnimeSubtitleDeleteResponse => {
        return { ok: false, reason: 'missing' };
    });
    ipcMain.handle(IPC.animeSubtitlesCheck, (): AnimeSubtitleCheckResponse => {
        return { ok: false, reason: 'missing' };
    });
    ipcMain.handle(IPC.animeSubtitleTranslate, (): SubtitleTranslateResponse => {
        return { ok: false, reason: 'missing' };
    });
    ipcMain.handle(IPC.animeSubtitleTranslateEstimate, (): SubtitleEstimateResponse => {
        return { ok: false, reason: 'missing' };
    });
    ipcMain.handle(IPC.animeSubtitleTranslateMany, (): number => {
        return 0;
    });
    ipcMain.handle(IPC.animeSubtitleTranslatable, (): SubtitleTranslatableResponse => {
        return { language: DEFAULT_TRANSLATION_LANGUAGE, episodeIds: [] };
    });
    ipcMain.handle(IPC.animeSubtitleGenerate, (): SubtitleGenerateResponse => {
        return { ok: false, reason: 'missing' };
    });
    ipcMain.handle(IPC.animeSubtitleGenerateEstimate, (): SubtitleGenerateEstimateResponse => {
        return { ok: false, reason: 'missing' };
    });
    ipcMain.handle(IPC.animeSubtitleGenerateMany, (): SubtitleGenerateManyResponse => {
        return { ok: false, reason: 'missing' };
    });
    ipcMain.handle(IPC.animeSubtitleGeneratable, (): number[] => {
        return [];
    });
    ipcMain.handle(IPC.animeSubtitleGenerateSetup, (): SubtitleGenerateSetupResponse => {
        return { ok: false, reason: 'missing' };
    });
    ipcMain.handle(IPC.animeSubtitleGenerateRetry, (): SubtitleGenerateResponse => {
        return { ok: false, reason: 'missing' };
    });
    ipcMain.handle(IPC.animeQueueHeld, (): boolean => {
        return false;
    });
    [IPC.animeSubtitleTranslateCancel, IPC.animeSubtitleGenerateCancel, IPC.animeSubtitleGenerateResume, IPC.animeSubtitleGenerateDismiss, IPC.animeCancel, IPC.animeRetry, IPC.animeStopAutoRetry, IPC.animeRedownload, IPC.animeRedownloadMany, IPC.animePause, IPC.animeResume, IPC.animeClearFinished, IPC.animePauseAll, IPC.animeResumeAll, IPC.animePauseAnimes, IPC.animeResumeAnimes, IPC.animeCancelAnimes, IPC.animeRemoveEpisode, IPC.animeRemoveAnime, IPC.animeOpenFolder, IPC.animeProgress, IPC.animeStreamClose, IPC.animeHistoryRecord, IPC.animeHistoryRemove, IPC.animeHistoryClear].forEach((channel) => {
        ipcMain.handle(channel, (): void => {
            return undefined;
        });
    });
}

const SERVER_NAME = /^[^|\r\n]{1,120}$/;

function validServers(value: unknown): string[] {
    return Array.isArray(value)
        ? value.filter((server): server is string => {
              return typeof server === 'string' && SERVER_NAME.test(server);
          })
        : [];
}

export function registerAnimeHandlers(ipcMain: IpcMainLike, deps: AnimeHandlerDependencies | null): void {
    if (deps === null) {
        registerUnsupported(ipcMain);
        return;
    }
    const { service, queue, db, fileExists, resolveEpisodeState, resolveLibraryEpisodeStates, resolveAnimeEpisodeStates, invalidateFileStates } = deps;
    const operationLock = deps.operationLock ?? createStorageOperationLock();

    ipcMain.handle(IPC.animeStatus, (): AnimeStatus => {
        deps.sourceProvider?.();
        return { supported: true, available: service.isAvailable(), aniCli: service.info() };
    });
    ipcMain.handle(IPC.animeSearch, async (_event, query, loaded) => {
        const cleaned = validQuery(query);
        const already = asLoadedCount(loaded);
        if (cleaned === null || already === null) {
            return invalid('The search is empty or the number of results already listed is invalid.');
        }
        const result = await service.searchListing(cleaned, already + 1);
        if (result.status === 'done') {
            return { ok: true, ...result.value };
        }
        return { ok: false, error: result.status === 'error' ? result.error : { code: 'UNKNOWN', raw: 'The search was cancelled.' } };
    });
    ipcMain.handle(IPC.animeEpisodes, async (_event, query, index, sourceId) => {
        const cleaned = validQuery(query);
        if (cleaned === null || typeof index !== 'number' || !isValidIndex(index)) {
            return invalid('The search or the position is invalid.');
        }
        const result = await service.episodes(cleaned, index, asSourceId(sourceId) ?? undefined);
        if (result.status === 'done') {
            return { ok: true, episodes: result.value };
        }
        return { ok: false, error: result.status === 'error' ? result.error : { code: 'UNKNOWN', raw: 'The search was cancelled.' } };
    });
    ipcMain.handle(IPC.animeCover, (_event, title): Promise<string | null> => {
        const cleaned = asText(title).trim().slice(0, MAX_TEXT_LENGTH);
        return cleaned.length === 0 ? Promise.resolve(null) : deps.covers.find(cleaned);
    });
    ipcMain.handle(IPC.animeUpdates, (): AnimeUpdateEntry[] => {
        return db.updates();
    });
    ipcMain.handle(IPC.animeUpdatesClear, (): void => {
        db.clearUpdates();
    });
    ipcMain.handle(IPC.animeCheckNew, (_event, animeId): Promise<AnimeCheckResponse> | AnimeCheckResponse => {
        if (animeId === null) {
            return deps.updates.checkNow('manual');
        }
        const id = asId(animeId);
        if (id === null) {
            return { ok: false, error: { code: 'UNKNOWN', message: 'The anime is invalid.' } };
        }
        return deps.updates.checkAnime(id);
    });
    ipcMain.handle(IPC.animeCheckState, (): AnimeCheckState => {
        return deps.updates.state();
    });
    ipcMain.handle(IPC.animeSetAiring, (_event, animeId, override): void => {
        const id = asId(animeId);
        const chosen = override === null ? null : (ANIME_AIRING_OVERRIDES.find((candidate) => {
            return candidate === override;
        }) ?? undefined);
        if (id === null || chosen === undefined || db.getAnime(id) === null) {
            return;
        }
        db.setAiringOverride(id, chosen);
        deps.onLibraryChanged();
    });
    ipcMain.handle(IPC.animeSchedule, (_event, input): Promise<AnimeScheduleResponse> | AnimeScheduleResponse => {
        const request = parseScheduleRequest(input);
        if (request === null) {
            return invalid('The stretch of time is invalid.');
        }
        return deps.schedule.list(request);
    });
    ipcMain.handle(IPC.animeDownload, (_event, input): AnimeDownloadResponse => {
        if (operationLock.isBusy()) {
            return { ok: false, message: 'The anime folder is being migrated. Try again when it is done.' };
        }
        const request = parseDownloadRequest(input);
        if (typeof request === 'string') {
            return { ok: false, message: request };
        }
        const existing = db.findAnimeForUpsert({ title: request.title, searchIndex: request.index, sourceId: request.sourceId ?? null, sourceProvider: deps.sourceProvider?.() ?? null });
        if (request.series && request.season && !db.canPlaceSeries(request.series, request.season, existing?.id ?? 0)) {
            return { ok: false, message: `Order ${request.season} of "${request.series}" cannot be used because shifting existing orders would exceed ${MAX_SEASON}.` };
        }
        const anime = queue.enqueue(request);
        return anime ? { ok: true, anime } : { ok: false, message: 'The anime could not be saved.' };
    });
    ipcMain.handle(IPC.animeAddToLibrary, (_event, input): AnimeAddResponse => {
        if (operationLock.isBusy()) {
            return { ok: false, reason: 'busy' };
        }
        const request = parseDownloadRequest(input);
        if (typeof request === 'string') {
            return { ok: false, reason: 'invalid' };
        }
        return queue.addToLibrary({
            title: request.title,
            query: request.query,
            index: request.index,
            ...(request.sourceId === undefined ? {} : { sourceId: request.sourceId }),
            episodes: request.episodes,
            series: request.series ?? null,
            season: request.season ?? null,
            seasonName: request.seasonName ?? null
        });
    });
    ipcMain.handle(IPC.animeDownloadMissing, (_event, ids): void => {
        if (operationLock.isBusy()) {
            return;
        }
        queue.downloadMissing(validIds(ids));
    });
    function present(anime: LibraryAnime, episodeStates?: ReadonlyMap<number, { fileMissing: boolean; volumeOffline: boolean }>): LibraryAnime {
        return {
            ...anime,
            episodes: anime.episodes.map((episode) => {
                const resolved = episodeStates !== undefined ? episodeStates.get(episode.id) : resolveEpisodeState?.(episode);
                if (resolved !== undefined) {
                    return {
                        ...episode,
                        fileMissing: resolved.fileMissing,
                        ...(resolved.volumeOffline ? { volumeOffline: true } : {})
                    };
                }
                return { ...episode, fileMissing: episode.status === 'done' && (episode.filePath === null || !fileExists(episode.filePath)) };
            })
        };
    }
    ipcMain.handle(IPC.animeLibrary, () => {
        deps.sourceProvider?.();
        const library = db.list();
        const episodeStates = resolveLibraryEpisodeStates?.(library);
        return library.map((anime) => {
            return present(anime, episodeStates);
        });
    });
    ipcMain.handle(IPC.animeLibraryEntry, (_event, animeId: unknown): LibraryAnime | null => {
        deps.sourceProvider?.();
        const id = asId(animeId);
        const anime = id === null ? null : db.getLibraryAnime(id);
        return anime === null ? null : present(anime, resolveAnimeEpisodeStates?.(anime));
    });
    ipcMain.handle(IPC.animeCheckAudio, async (): Promise<AnimeAudioCheckResponse> => {
        const result = await deps.checkAudio();
        if (result.ok) {
            deps.onLibraryChanged();
        }
        return result;
    });
    ipcMain.handle(IPC.animeRepairEpisodes, async (_event, ids): Promise<AnimeRepairResponse> => {
        if (operationLock.isBusy()) {
            return { ok: false, reason: 'busy' };
        }
        return operationLock.runExclusive(async () => {
            const result = await deps.repairEpisodes(validIds(ids));
            if (result.ok) {
                invalidateFileStates?.();
                deps.onLibraryChanged();
            }
            return result;
        });
    });
    ipcMain.handle(IPC.animeImportLibrary, async (): Promise<AnimeImportResponse> => {
        if (operationLock.isBusy()) {
            return { ok: false, reason: 'busy' };
        }
        return operationLock.runExclusive(async () => {
            const result = await deps.importLibrary();
            if (result.ok) {
                invalidateFileStates?.();
                deps.onLibraryChanged();
            }
            return result;
        });
    });
    ipcMain.handle(IPC.animeMigrateFolder, async (): Promise<AnimeMigrationResponse> => {
        if (operationLock.isBusy() || queue.pendingCount() > 0) {
            return { ok: false, reason: 'busy' };
        }
        return operationLock.runExclusive(async () => {
            const result = await deps.migrateFolder();
            if (result.ok) {
                invalidateFileStates?.();
                deps.onLibraryChanged();
            }
            return result;
        });
    });
    ipcMain.handle(IPC.animeJobs, () => {
        return queue.list();
    });
    ipcMain.handle(IPC.animeHistoryList, (): AnimeHistoryEntry[] => {
        deps.sourceProvider?.();
        return db.listHistory();
    });
    ipcMain.handle(IPC.animeHistoryRecord, (_event, input): void => {
        const request = parseHistoryRequest(input);
        if (request !== null) {
            db.recordHistory(request, deps.sourceProvider?.() ?? null);
        }
    });
    ipcMain.handle(IPC.animeHistoryRemove, (_event, id): void => {
        const entryId = asId(id);
        if (entryId !== null) {
            db.removeHistory(entryId);
        }
    });
    ipcMain.handle(IPC.animeHistoryClear, (): void => {
        db.clearHistory();
    });
    ipcMain.handle(IPC.animeCancel, (_event, episodeId): void => {
        const id = asId(episodeId);
        if (id !== null) {
            queue.cancel(id);
        }
    });
    ipcMain.handle(IPC.animePause, (_event, episodeId): void => {
        const id = asId(episodeId);
        if (id !== null) {
            queue.pause(id);
        }
    });
    ipcMain.handle(IPC.animeResume, (_event, episodeId): void => {
        const id = asId(episodeId);
        if (id !== null) {
            queue.resume(id);
        }
    });
    ipcMain.handle(IPC.animeRetry, (_event, episodeId): void => {
        const id = asId(episodeId);
        if (id !== null) {
            queue.retry(id);
        }
    });
    ipcMain.handle(IPC.animeStopAutoRetry, (_event, episodeId): void => {
        const id = asId(episodeId);
        if (id !== null) {
            queue.stopAutoRetry(id);
        }
    });
    ipcMain.handle(IPC.animeRedownload, (_event, episodeId): void => {
        if (operationLock.isBusy()) {
            return;
        }
        const id = asId(episodeId);
        if (id !== null) {
            const episode = db.getEpisode(id);
            if (deps.isEpisodeOffline?.(id) === true || (episode?.filePath !== null && episode?.filePath !== undefined && deps.isFileOffline?.(episode.filePath) === true)) {
                return;
            }
            queue.redownload(id);
        }
    });
    ipcMain.handle(IPC.animeRedownloadMany, (_event, ids): void => {
        if (operationLock.isBusy()) {
            return;
        }
        const onlineIds = validIds(ids).filter((id) => {
            if (deps.isEpisodeOffline?.(id) === true) {
                return false;
            }
            const episode = db.getEpisode(id);
            return episode?.filePath === null || episode?.filePath === undefined || deps.isFileOffline?.(episode.filePath) !== true;
        });
        queue.redownloadEpisodes(onlineIds);
    });
    ipcMain.handle(IPC.animeClearFinished, (): void => {
        queue.clearFinished();
    });
    ipcMain.handle(IPC.animeQueueHeld, (): boolean => {
        return queue.isHeld();
    });
    ipcMain.handle(IPC.animePauseAll, (): void => {
        queue.pauseAll();
    });
    ipcMain.handle(IPC.animeResumeAll, (): void => {
        queue.resumeAll();
    });
    ipcMain.handle(IPC.animePauseAnimes, (_event, animeIds): void => {
        queue.pauseAnimes(validIds(animeIds));
    });
    ipcMain.handle(IPC.animeResumeAnimes, (_event, animeIds): void => {
        queue.resumeAnimes(validIds(animeIds));
    });
    ipcMain.handle(IPC.animeCancelAnimes, (_event, animeIds): void => {
        queue.cancelAnimes(validIds(animeIds));
    });
    ipcMain.handle(IPC.animeRemoveEpisode, (_event, episodeId): void => {
        if (operationLock.isBusy()) {
            return;
        }
        const id = asId(episodeId);
        if (id === null) {
            return;
        }
        queue.forget([id]);
        deps.subtitles.forgetGenerations([id]);
        const number = db.getEpisode(id)?.number ?? '';
        const episodeWasOffline = deps.isEpisodeOffline?.(id) === true;
        const filePath = db.removeEpisode(id);
        invalidateFileStates?.([id]);
        if (filePath !== null && !episodeWasOffline && deps.isFileOffline?.(filePath) !== true) {
            deps.removeFiles(filesOfEpisode(filePath, undefined, deps.platform));
            const folder = episodeFolderOf(filePath, number, deps.platform);
            if (folder !== null) {
                deps.removeEmptyFolders([folder]);
            }
        }
        deps.onLibraryChanged();
    });
    ipcMain.handle(IPC.animeRemoveAnime, (_event, animeId): void => {
        if (operationLock.isBusy()) {
            return;
        }
        const id = asId(animeId);
        const anime = id === null ? null : db.getLibraryAnime(id);
        if (id === null || anime === null) {
            return;
        }
        const episodeIds = anime.episodes.map((episode) => {
            return episode.id;
        });
        queue.forget(episodeIds);
        deps.subtitles.forgetGenerations(episodeIds);
        const offlineEpisodeFiles = new Set<string>();
        const onlineEpisodes = anime.episodes.filter((episode) => {
            const isOffline = deps.isEpisodeOffline?.(episode.id) === true || (episode.filePath !== null && deps.isFileOffline?.(episode.filePath) === true);
            if (isOffline && episode.filePath !== null) {
                offlineEpisodeFiles.add(pathKey(episode.filePath, deps.platform));
            }
            return !isOffline;
        });
        const files = db.removeAnime(id, deps.platform);
        invalidateFileStates?.(episodeIds);
        const onlineFiles = files.filter((file) => {
            return !offlineEpisodeFiles.has(pathKey(file, deps.platform)) && deps.isFileOffline?.(file) !== true;
        });
        deps.removeFiles(
            onlineFiles.flatMap((file) => {
                return filesOfEpisode(file, undefined, deps.platform);
            })
        );
        const others = db.list().flatMap((remaining) => {
            return remaining.episodes.flatMap((episode) => {
                return episode.filePath === null ? [] : [episode.filePath];
            });
        });
        if (offlineEpisodeFiles.size === 0) {
            const baseForRemoval = deps.isFileOffline?.(deps.baseDirectory()) === true ? '' : deps.baseDirectory();
            deps.removeFolders(foldersWithoutOthers(animeFoldersToRemove(anime.title, onlineFiles, baseForRemoval, deps.platform), others, deps.platform));
        } else if (onlineFiles.length > 0) {
            const hasBaseFile = onlineFiles.some((file) => {
                return isInsideDirectory(file, deps.baseDirectory(), deps.platform);
            });
            const baseForRemoval = hasBaseFile ? deps.baseDirectory() : '';
            const folders = animeFoldersToRemove(anime.title, onlineFiles, baseForRemoval, deps.platform);
            deps.removeFolders(foldersWithoutOthers(folders, others, deps.platform));
        }
        deps.removeEmptyFolders(emptiedFolders(onlineEpisodes, deps.platform));
        deps.onLibraryChanged();
    });
    const refreshMetadataOf = (animeId: number): void => {
        db.getLibraryAnime(animeId)?.episodes.forEach((episode) => {
            if (episode.status === 'done') {
                deps.refreshMetadata(episode.id);
            }
        });
    };
    ipcMain.handle(IPC.animeSetSeries, (_event, animeId, series, season, seasonName): AnimeSeriesResponse => {
        const id = asId(animeId);
        const current = id === null ? null : db.getAnime(id);
        if (id === null || current === null || current.series === null) {
            return { ok: false, reason: 'invalid' };
        }
        const cleaned = typeof series === 'string' ? cleanSeriesName(series) : null;
        if (cleaned === null || !sameSeries(cleaned, current.series) || !isValidSeason(season)) {
            return { ok: false, reason: 'invalid' };
        }
        const name = seasonName === null || seasonName === undefined ? null : typeof seasonName === 'string' ? cleanSeasonName(seasonName) : undefined;
        if (name === undefined) {
            return { ok: false, reason: 'invalid' };
        }
        const placed = db.placeSeries(id, current.series, season, name);
        if (!placed.ok) {
            return { ok: false, reason: placed.reason === 'overflow' ? 'season-overflow' : 'invalid' };
        }
        [id, ...placed.shiftedIds].forEach(refreshMetadataOf);
        deps.onLibraryChanged();
        return { ok: true };
    });
    ipcMain.handle(IPC.animeRenameSeries, (_event, ids, name): AnimeRenameSeriesResponse => {
        const animeIds = validIds(ids).filter((id) => {
            return db.getAnime(id) !== null;
        });
        const cleaned = typeof name === 'string' ? cleanSeriesName(name) : null;
        if (animeIds.length === 0 || cleaned === null) {
            return { ok: false, reason: 'invalid' };
        }
        const result = db.renameSeries(animeIds, cleaned);
        if (!result.ok) {
            return { ok: false, reason: 'season-taken', anime: result.anime, season: result.season, suggested: result.suggested };
        }
        animeIds.forEach(refreshMetadataOf);
        deps.onLibraryChanged();
        return { ok: true };
    });
    ipcMain.handle(IPC.animeOpenFolder, (_event, animeId): void => {
        const id = asId(animeId);
        const anime = id === null ? null : db.getLibraryAnime(id);
        const downloaded = anime?.episodes.find((episode) => {
            return episode.status === 'done' && episode.filePath !== null && deps.isEpisodeOffline?.(episode.id) !== true && deps.isFileOffline?.(episode.filePath) !== true;
        });
        if (downloaded?.filePath) {
            deps.openFolder(animeFolderOf(downloaded.filePath, downloaded.number, deps.platform));
        }
    });
    ipcMain.handle(IPC.animeOpenSeriesFolder, (_event, animeId): void => {
        const id = asId(animeId);
        const anime = id === null ? null : db.getLibraryAnime(id);
        const downloaded = anime?.episodes.find((episode) => {
            return episode.status === 'done' && episode.filePath !== null && deps.isEpisodeOffline?.(episode.id) !== true && deps.isFileOffline?.(episode.filePath) !== true;
        });
        if (downloaded?.filePath) {
            const folder = animeFolderOf(downloaded.filePath, downloaded.number, deps.platform);
            deps.openFolder(seriesFolderOf(folder, deps.platform) ?? folder);
        }
    });
    ipcMain.handle(IPC.animeStreamOpen, async (_event, input): Promise<AnimeStreamResponse> => {
        const raw = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
        const query = validQuery(raw.query);
        const episode = asText(raw.episode);
        const { index } = raw;
        if (query === null || typeof index !== 'number' || !isValidIndex(index) || !isValidEpisode(episode)) {
            return invalid('The search, the position or the episode is invalid.');
        }
        const skipServers = validServers(raw.skipServers);
        const sourceId = asSourceId(raw.sourceId);
        const result = await service.resolveStream({ query, index, episode, ...(sourceId === null ? {} : { sourceId }), ...(skipServers.length > 0 ? { skipServers } : {}) });
        if (result.status === 'done') {
            return { ok: true, stream: deps.streams.create(result.value) };
        }
        return { ok: false, error: result.status === 'error' ? result.error : { code: 'UNKNOWN', raw: 'The request was cancelled.' } };
    });
    ipcMain.handle(IPC.animeStreamClose, (_event, sessionId): void => {
        const id = asText(sessionId);
        if (id.length > 0) {
            deps.streams.close(id);
        }
    });
    ipcMain.handle(IPC.animeSubtitles, (_event, episodeId): AnimeSubtitleTrack[] => {
        const id = asId(episodeId);
        return id === null ? [] : deps.subtitles.list(id);
    });
    ipcMain.handle(IPC.animeSubtitleImport, async (_event, episodeId): Promise<AnimeSubtitleImportResponse> => {
        if (operationLock.isBusy()) {
            return { ok: false, reason: 'busy' };
        }
        const id = asId(episodeId);
        return id === null ? { ok: false, reason: 'missing' } : deps.subtitles.import(id);
    });
    ipcMain.handle(IPC.animeSubtitleDelete, (_event, episodeId, trackId): AnimeSubtitleDeleteResponse => {
        if (operationLock.isBusy()) {
            return { ok: false, reason: 'busy' };
        }
        const id = asId(episodeId);
        const track = asTrackId(trackId);
        if (id === null || track === undefined || track === null || track.length === 0) {
            return { ok: false, reason: 'missing' };
        }
        const result = deps.subtitles.deleteTranslated(id, track);
        if (result.ok) {
            deps.refreshMetadata(id);
        }
        return result;
    });
    ipcMain.handle(IPC.animeSubtitlesCheck, async (_event, episodeId): Promise<AnimeSubtitleCheckResponse> => {
        const id = asId(episodeId);
        if (id === null) {
            return { ok: false, reason: 'missing' };
        }
        const result = await deps.subtitles.check(id);
        if (result.ok && result.added.length > 0) {
            deps.refreshMetadata(id);
        }
        return result;
    });
    const translateAndRefresh = async (request: SubtitleTranslateRequest): Promise<SubtitleTranslateResponse> => {
        const result = await deps.subtitles.translate(request);
        if (result.ok) {
            deps.refreshMetadata(request.episodeId);
        }
        return result;
    };
    ipcMain.handle(IPC.animeSubtitleTranslate, (_event, input): Promise<SubtitleTranslateResponse> => {
        if (operationLock.isBusy()) {
            return Promise.resolve({ ok: false, reason: 'busy' });
        }
        const raw = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
        const episodeId = asId(raw.episodeId);
        const trackId = asTrackId(raw.trackId);
        const language = asTranslationLanguage(raw.language);
        if (episodeId === null || trackId === undefined || language === null) {
            return Promise.resolve({ ok: false, reason: 'missing' });
        }
        return translateAndRefresh({ episodeId, trackId, language, replace: true });
    });
    ipcMain.handle(IPC.animeSubtitleTranslateEstimate, (_event, input): Promise<SubtitleEstimateResponse> => {
        const raw = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
        const episodeId = asId(raw.episodeId);
        const trackId = asTrackId(raw.trackId);
        if (episodeId === null || trackId === undefined) {
            return Promise.resolve({ ok: false, reason: 'missing' });
        }
        return deps.subtitles.estimate({ episodeId, trackId });
    });
    ipcMain.handle(IPC.animeSubtitleTranslatable, (_event, episodeIds): SubtitleTranslatableResponse => {
        return deps.subtitles.translatable(validIds(episodeIds).slice(0, MAX_EPISODES_PER_REQUEST));
    });
    ipcMain.handle(IPC.animeSubtitleTranslateMany, (_event, input): number => {
        const raw = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
        const language = asTranslationLanguage(raw.language);
        const ids = validIds(raw.episodeIds).slice(0, MAX_EPISODES_PER_REQUEST);
        if (language === null) {
            return 0;
        }
        ids.forEach((episodeId) => {
            void translateAndRefresh({ episodeId, trackId: null, language, replace: false });
        });
        return ids.length;
    });
    ipcMain.handle(IPC.animeSubtitleTranslateCancel, (_event, episodeId): void => {
        if (episodeId === null) {
            deps.subtitles.cancelTranslation(null);
            return;
        }
        const id = asId(episodeId);
        if (id !== null) {
            deps.subtitles.cancelTranslation(id);
        }
    });
    const refreshWhenGenerated = async (episodeId: number, pending: Promise<SubtitleGenerateResponse>): Promise<SubtitleGenerateResponse> => {
        const result = await pending;
        if (result.ok) {
            deps.refreshMetadata(episodeId);
        }
        return result;
    };
    ipcMain.handle(IPC.animeSubtitleGenerate, (_event, input): Promise<SubtitleGenerateResponse> => {
        if (operationLock.isBusy()) {
            return Promise.resolve({ ok: false, reason: 'busy' });
        }
        const raw = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
        const episodeId = asId(raw.episodeId);
        const setup = asGenerateSetup(raw);
        if (episodeId === null || setup === null) {
            return Promise.resolve({ ok: false, reason: 'missing' });
        }
        return refreshWhenGenerated(episodeId, deps.subtitles.generate({ episodeId, ...setup }));
    });
    ipcMain.handle(IPC.animeSubtitleGenerateSetup, (_event, input): Promise<SubtitleGenerateSetupResponse> => {
        const setup = asGenerateSetup((typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>);
        return setup === null ? Promise.resolve({ ok: false, reason: 'missing' }) : deps.subtitles.generationSetup(setup);
    });
    ipcMain.handle(IPC.animeSubtitleGeneratable, (_event, episodeIds, missingSubtitleLanguage): number[] => {
        const ids = validIds(episodeIds).slice(0, MAX_EPISODES_PER_REQUEST);
        if (missingSubtitleLanguage === undefined || missingSubtitleLanguage === null) {
            return deps.subtitles.generatable(ids);
        }
        const language = asTranslationLanguage(missingSubtitleLanguage);
        if (language === null) {
            return [];
        }
        return deps.subtitles.generatable(ids, language);
    });
    ipcMain.handle(IPC.animeSubtitleGenerateMany, async (_event, input): Promise<SubtitleGenerateManyResponse> => {
        const raw = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
        const setup = asGenerateSetup(raw);
        if (setup === null) {
            return { ok: false, reason: 'missing' };
        }
        const hasLanguageFilter = raw.missingSubtitleLanguage !== undefined && raw.missingSubtitleLanguage !== null;
        const missingSubtitleLanguage = hasLanguageFilter ? asTranslationLanguage(raw.missingSubtitleLanguage) : null;
        if (hasLanguageFilter && missingSubtitleLanguage === null) {
            return { ok: false, reason: 'missing' };
        }
        const checked = await deps.subtitles.generationSetup(setup);
        if (!checked.ok) {
            return checked;
        }
        const idsInput = validIds(raw.episodeIds).slice(0, MAX_EPISODES_PER_REQUEST);
        const ids = missingSubtitleLanguage === null ? deps.subtitles.generatable(idsInput) : deps.subtitles.generatable(idsInput, missingSubtitleLanguage);
        ids.forEach((episodeId) => {
            void refreshWhenGenerated(episodeId, deps.subtitles.generate({ episodeId, ...setup }));
        });
        return { ok: true, count: ids.length };
    });
    ipcMain.handle(IPC.animeSubtitleGenerateRetry, (_event, episodeId): Promise<SubtitleGenerateResponse> => {
        const id = asId(episodeId);
        const pending = id === null ? null : deps.subtitles.retryGeneration(id);
        if (id === null || pending === null) {
            return Promise.resolve({ ok: false, reason: 'missing' });
        }
        return refreshWhenGenerated(id, pending);
    });
    ipcMain.handle(IPC.animeSubtitleGenerateResume, (_event, episodeId): void => {
        if (episodeId === null) {
            deps.subtitles.resumeGeneration(null);
            return;
        }
        const id = asId(episodeId);
        if (id !== null) {
            deps.subtitles.resumeGeneration(id);
        }
    });
    ipcMain.handle(IPC.animeSubtitleGenerateDismiss, (_event, episodeId): void => {
        const id = asId(episodeId);
        if (id !== null) {
            deps.subtitles.dismissGeneration(id);
        }
    });
    ipcMain.handle(IPC.animeSubtitleGenerateEstimate, (_event, episodeId): Promise<SubtitleGenerateEstimateResponse> => {
        const id = asId(episodeId);
        return id === null ? Promise.resolve({ ok: false, reason: 'missing' }) : deps.subtitles.estimateGeneration(id);
    });
    ipcMain.handle(IPC.animeSubtitleGenerateCancel, (_event, episodeId): void => {
        const id = asId(episodeId);
        if (id !== null) {
            deps.subtitles.cancelGeneration(id);
        }
    });
    ipcMain.handle(IPC.animeSubtitleJobs, (): SubtitleJobs => {
        return deps.subtitles.jobs();
    });
    ipcMain.handle(IPC.animeProgress, (_event, input): void => {
        const update = parseProgress(input);
        if (update !== null) {
            db.saveProgress(update);
            deps.refreshMetadata(update.episodeId);
        }
    });
}
