import { dirname } from 'node:path';
import { asTranslationLanguage } from '@shared/anime';
import { IPC } from '@shared/constants';
import { hasChapterFile, IDLE_MANGA_CHECK_STATE } from '@shared/manga';
import type { ComponentHealth, LibraryManga, MangaChapter, MangaChapterRecord, MangaCheckResponse, MangaCheckState, MangaUpdateEntry, ReadingEntry, MangaGroup, MangaHealth, MangaToolUpdateResult, MangaToolVersions, MangaGroupResponse, MangaImportResponse, MangaJob, MangaMigrationResponse, MangaRenameSeriesResponse, MangaResult, MangaRetitleResponse, MangaSeriesResponse, MangaSourceMigrationResponse, MangaStatusInfo } from '@shared/manga';
import type { MangaChapterTranslation, MangaTranslateStart, MangaTranslationJob } from '@shared/mangaTranslation';
import type { MangaTranslations } from '../services/manga/mangaTranslations';
import type { MangaDb } from '../services/manga/mangaDb';
import type { MangaCovers } from '../services/manga/mangaCovers';
import type { MangaIcons } from '../services/manga/mangaIcons';
import { parseCoverUrl } from '../services/manga/mangaPageProtocol';
import type { MangaReader } from '../services/manga/mangaReader';
import type { MangaFolderRenameOutcome } from '../services/manga/mangaMigration';
import type { MangaRepair } from '../services/manga/mangaRepair';
import type { MangaToolUpdates } from '../services/manga/mangaToolUpdates';
import type { MangaDownloadQueue } from '../services/manga/mangaDownloadQueue';
import { asDownloadRequest, asReadingRecord, asExtensionAction, asGroupName, asId, asIds, asPageIndex, asListRequest, asPackageName, asPreferenceChange, asReadRequest, asRetitleRequest, asSeriesRequest, asSourceId, asSourceMigrationRequest, asStoreUrl } from '../services/manga/mangaRequests';
import { cleanSeriesName } from '@shared/series';
import { pathKey } from '../services/animeFiles';
import type { MangaService } from '../services/manga/mangaService';
import { fromStoredAddress, toStoredAddress } from '../services/manga/serverAddress';
import { createStorageOperationLock, type StorageOperationLock } from '../services/storage/operationLock';
import type { IpcMainLike } from './registerHandlers';

export interface MangaHandlerDependencies {
    service: Pick<MangaService, 'status' | 'health' | 'restartPrograms' | 'install' | 'installHelper' | 'removeHelper' | 'updateAllExtensions' | 'stores' | 'addStore' | 'removeStore' | 'extensions' | 'changeExtension' | 'sources' | 'list' | 'details' | 'chaptersByIds' | 'warmUp' | 'sourcePreferences' | 'sourceFilters' | 'setSourcePreference'> & {
        readonly baseUrl: string | null;
    };
    queue: MangaDownloadQueue;
    updates: Pick<MangaToolUpdates, 'check' | 'updateHelper'>;
    checkNewChapters: (mangaId: number | null) => Promise<MangaCheckResponse>;
    checkState: () => MangaCheckState;
    icons: Pick<MangaIcons, 'present'>;
    covers: Pick<MangaCovers, 'urlOf' | 'refresh' | 'backfill' | 'remove' | 'needsServer' | 'pending'>;
    db: MangaDb;
    reader: Pick<MangaReader, 'pages'>;
    repair: Pick<MangaRepair, 'repair' | 'repairMissing' | 'isRepairing'>;
    translations: Pick<MangaTranslations, 'list' | 'jobs' | 'isTranslating' | 'start' | 'cancel' | 'forget' | 'forgetWork' | 'relink'>;
    removeChapterFiles: (paths: string[]) => void;
    operationLock?: StorageOperationLock;
    platform?: NodeJS.Platform;
    isFileOffline?: (path: string) => boolean;
    isChapterOffline?: (chapterId: number) => boolean;
    resolveChapterState?: (chapter: MangaChapterRecord) => { fileMissing: boolean; volumeOffline: boolean };
    resolveLibraryChapterStates?: (library: readonly LibraryManga[]) => Map<number, { fileMissing: boolean; volumeOffline: boolean }>;
    resolveMangaChapterStates?: (manga: LibraryManga) => Map<number, { fileMissing: boolean; volumeOffline: boolean }>;
    invalidateFileStates?: (chapterIds?: readonly number[]) => void;
    folderOf: (mangaId: number) => string | null;
    openFolder: (path: string) => void;
    openSite: (url: string) => void;
    migrateFolder: () => Promise<MangaMigrationResponse>;
    importLibrary?: () => Promise<MangaImportResponse>;
    refreshMetadata?: (mangaId: number) => void;
    cleanupStaleMetadata?: (folders: readonly string[]) => void;
    renameFolder: (manga: LibraryManga, title: string) => Promise<MangaFolderRenameOutcome>;
    onLibraryChanged: () => void;
    onLibraryEntryChanged?: (mangaId: number) => void;
    onTranslationsChanged?: () => void;
}

const UNSUPPORTED_STATUS: MangaStatusInfo = { supported: false, tool: null, helper: null, helperProblem: null, helperExternal: false, server: 'stopped', serverError: null };
const UNSUPPORTED_MESSAGE = 'The manga section is only available on Linux and Windows (64 bits).';

function failure(code: 'INVALID_REQUEST' | 'UNKNOWN', message: string): { ok: false; error: { code: typeof code; message: string } } {
    return { ok: false, error: { code, message } };
}

function invalid(message: string): MangaResult<never> {
    return failure('INVALID_REQUEST', message);
}

function registerUnsupported(ipcMain: IpcMainLike): void {
    const unsupported = failure('UNKNOWN', UNSUPPORTED_MESSAGE);
    ipcMain.handle(IPC.mangaStatus, (): MangaStatusInfo => {
        return UNSUPPORTED_STATUS;
    });
    ipcMain.handle(IPC.mangaInstall, () => {
        return null;
    });
    ipcMain.handle(IPC.mangaTranslateStart, (): MangaTranslateStart => {
        return { ok: false, reason: 'missing' };
    });
    ipcMain.handle(IPC.mangaTranslateCancel, () => {
        return undefined;
    });
    [IPC.mangaTranslationJobs, IPC.mangaTranslations].forEach((channel) => {
        ipcMain.handle(channel, () => {
            return [];
        });
    });
    ipcMain.handle(IPC.mangaUpdates, (): MangaUpdateEntry[] => {
        return [];
    });
    ipcMain.handle(IPC.mangaReadingHistory, (): ReadingEntry[] => {
        return [];
    });
    ipcMain.handle(IPC.mangaCheckNew, (): MangaCheckResponse => {
        return unsupported;
    });
    ipcMain.handle(IPC.mangaCheckState, (): MangaCheckState => {
        return IDLE_MANGA_CHECK_STATE;
    });
    [IPC.mangaClearUpdates, IPC.mangaRemoveReading, IPC.mangaClearReading].forEach((channel) => {
        ipcMain.handle(channel, () => {
            return undefined;
        });
    });
    ipcMain.handle(IPC.mangaRecordReading, (): ReadingEntry | null => {
        return null;
    });
    [IPC.mangaHelperInstall, IPC.mangaHelperRemove, IPC.mangaOpenSite].forEach((channel) => {
        ipcMain.handle(channel, () => {
            return undefined;
        });
    });
    ipcMain.handle(IPC.mangaMigrateFolder, (): MangaMigrationResponse => {
        return { ok: false, reason: 'failed' };
    });
    ipcMain.handle(IPC.mangaImportLibrary, (): MangaImportResponse => {
        return { ok: false, reason: 'cancelled' };
    });
    [IPC.mangaSetSeries, IPC.mangaRenameSeries].forEach((channel) => {
        ipcMain.handle(channel, (): MangaSeriesResponse => {
            return { ok: false, reason: 'invalid' };
        });
    });
    ipcMain.handle(IPC.mangaGroups, (): MangaGroup[] => {
        return [];
    });
    [IPC.mangaGroupCreate, IPC.mangaGroupRename].forEach((channel) => {
        ipcMain.handle(channel, (): MangaGroupResponse => {
            return { ok: false, reason: 'invalid' };
        });
    });
    [IPC.mangaGroupDelete, IPC.mangaGroupMove, IPC.mangaGroupMembers].forEach((channel) => {
        ipcMain.handle(channel, () => {
            return undefined;
        });
    });
    ipcMain.handle(IPC.mangaMigrateSource, (): MangaSourceMigrationResponse => {
        return { ok: false, reason: 'invalid' };
    });
    ipcMain.handle(IPC.mangaRetitle, (): MangaRetitleResponse => {
        return { ok: false, reason: 'invalid' };
    });
    ipcMain.handle(IPC.mangaToolsCheck, (): MangaToolVersions => {
        return { flaresolverr: null };
    });
    ipcMain.handle(IPC.mangaHelperUpdate, (): MangaToolUpdateResult => {
        return { ok: false, reason: 'unsupported', message: null };
    });
    [IPC.mangaHealth, IPC.mangaRestartPrograms].forEach((channel) => {
        ipcMain.handle(channel, (): MangaHealth => {
            const none: ComponentHealth = { state: 'not-installed', version: null, message: null, external: false };
            return { server: none, helper: null };
        });
    });
    ipcMain.handle(IPC.mangaExtensionsUpdateAll, () => {
        return unsupported;
    });
    [IPC.mangaStores, IPC.mangaStoreAdd, IPC.mangaStoreRemove, IPC.mangaExtensions, IPC.mangaExtensionChange, IPC.mangaSources, IPC.mangaSourcePreferences, IPC.mangaSourcePreferenceSet, IPC.mangaSourceFilters, IPC.mangaReadPages, IPC.mangaRepairChapter, IPC.mangaList, IPC.mangaDetails, IPC.mangaChaptersByIds].forEach((channel) => {
        ipcMain.handle(channel, () => {
            return unsupported;
        });
    });
    [IPC.mangaAddToLibrary, IPC.mangaDownload, IPC.mangaLibraryEntry].forEach((channel) => {
        ipcMain.handle(channel, () => {
            return null;
        });
    });
    [IPC.mangaLibrary, IPC.mangaJobs].forEach((channel) => {
        ipcMain.handle(channel, () => {
            return [];
        });
    });
    ipcMain.handle(IPC.mangaQueueHeld, () => {
        return false;
    });
    [
        IPC.mangaDownloadMissing,
        IPC.mangaCancel,
        IPC.mangaRetry,
        IPC.mangaStopAutoRetry,
        IPC.mangaPause,
        IPC.mangaResume,
        IPC.mangaPauseAll,
        IPC.mangaResumeAll,
        IPC.mangaPauseMangas,
        IPC.mangaResumeMangas,
        IPC.mangaCancelMangas,
        IPC.mangaClearFinished,
        IPC.mangaRemoveDownload,
        IPC.mangaRemoveManga,
        IPC.mangaOpenFolder
    ].forEach((channel) => {
        ipcMain.handle(channel, () => {
            return undefined;
        });
    });
}

export function registerMangaHandlers(ipcMain: IpcMainLike, deps: MangaHandlerDependencies | null): void {
    if (deps === null) {
        registerUnsupported(ipcMain);
        return;
    }
    const { service, queue, db, reader, repair, removeChapterFiles, covers, icons, onLibraryChanged, onLibraryEntryChanged, onTranslationsChanged, checkNewChapters, checkState, renameFolder, refreshMetadata, translations, isFileOffline, isChapterOffline, resolveChapterState, resolveLibraryChapterStates, resolveMangaChapterStates, invalidateFileStates } = deps;
    const operationLock = deps.operationLock ?? createStorageOperationLock();
    const platform = deps.platform ?? process.platform;
    const releaseStack: Array<() => void> = [];

    function present(
        manga: LibraryManga,
        chapterStates?: ReadonlyMap<number, { fileMissing: boolean; volumeOffline: boolean }>,
        knownCoverHash?: string | null
    ): LibraryManga {
        const hasResolver = chapterStates !== undefined || resolveChapterState !== undefined;
        const chapters = !hasResolver
            ? manga.chapters
            : manga.chapters.map((chapter) => {
                  const state = chapterStates !== undefined ? chapterStates.get(chapter.id) : resolveChapterState?.(chapter);
                  if (state === undefined || (!state.fileMissing && !state.volumeOffline)) {
                      return chapter;
                  }
                  return {
                      ...chapter,
                      ...(state.fileMissing ? { fileMissing: true } : {}),
                      ...(state.volumeOffline ? { volumeOffline: true } : {})
                  };
              });
        return { ...manga, chapters, thumbnailUrl: covers.urlOf(manga.id, knownCoverHash) ?? fromStoredAddress(manga.thumbnailUrl, service.baseUrl) };
    }

    function store<T extends { thumbnailUrl: string | null }>(value: T): T {
        const kept = value.thumbnailUrl === null ? null : parseCoverUrl(value.thumbnailUrl);
        if (kept !== null) {
            return { ...value, thumbnailUrl: db.getManga(kept.mangaId)?.thumbnailUrl ?? null };
        }
        return { ...value, thumbnailUrl: toStoredAddress(value.thumbnailUrl, service.baseUrl) };
    }

    function refreshCover(mangaId: number): void {
        void covers.refresh(mangaId).then((changed) => {
            if (changed) {
                if (onLibraryEntryChanged !== undefined) {
                    onLibraryEntryChanged(mangaId);
                } else {
                    onLibraryChanged();
                }
            }
        });
    }

    function isMigrating(): boolean {
        return operationLock.isBusy();
    }

    function setMigrating(value: boolean): void {
        if (value) {
            releaseStack.push(operationLock.acquire());
            queue.setFoldersMoving(true);
            return;
        }
        releaseStack.pop()?.();
        if (releaseStack.length === 0) {
            queue.setFoldersMoving(false);
        }
    }

    function isWorkingOn(mangaId: number): boolean {
        const downloading = queue.list().some((job) => {
            return job.mangaId === mangaId && (job.status === 'queued' || job.status === 'running' || job.status === 'paused');
        });
        return (
            downloading ||
            repair.isRepairing(mangaId) ||
            translations.isTranslating(
                db.chaptersOf(mangaId).map((chapter) => {
                    return chapter.id;
                })
            )
        );
    }

    async function retitle(mangaId: number, title: string): Promise<MangaRetitleResponse> {
        const manga = db.getLibraryManga(mangaId);
        if (manga === null) {
            return { ok: false, reason: 'not-found' };
        }
        if (manga.title === title) {
            return { ok: true, manga: present(manga, resolveMangaChapterStates?.(manga)) };
        }
        if (isMigrating() || isWorkingOn(mangaId)) {
            return { ok: false, reason: 'busy' };
        }
        setMigrating(true);
        let folderMoved = false;
        try {
            const moved = await renameFolder(manga, title);
            if (!moved.ok) {
                return moved;
            }
            folderMoved = true;
            db.renameManga(mangaId, title);
        } catch {
            if (folderMoved) {
                invalidateFileStates?.();
                onLibraryChanged();
            }
            return { ok: false, reason: 'failed' };
        } finally {
            setMigrating(false);
        }
        if (folderMoved) {
            invalidateFileStates?.();
        }
        onLibraryChanged();
        refreshMetadata?.(mangaId);
        const renamed = db.getLibraryManga(mangaId);
        return renamed === null ? { ok: false, reason: 'not-found' } : { ok: true, manga: present(renamed, resolveMangaChapterStates?.(renamed)) };
    }

    function removeFilesOf(paths: Array<string | null>): void {
        removeChapterFiles(
            paths.filter((path): path is string => {
                return path !== null && isFileOffline?.(path) !== true;
            })
        );
    }

    ipcMain.handle(IPC.mangaStatus, (): MangaStatusInfo => {
        return service.status();
    });
    ipcMain.handle(IPC.mangaInstall, () => {
        return service.install();
    });
    ipcMain.handle(IPC.mangaTranslateStart, (_event, chapterId, again, language): MangaTranslateStart => {
        const id = asId(chapterId);
        if (id === null) {
            return { ok: false, reason: 'missing' };
        }
        return isMigrating() ? { ok: false, reason: 'moving' } : translations.start(id, again === true, asTranslationLanguage(language));
    });
    ipcMain.handle(IPC.mangaTranslateCancel, (_event, chapterId) => {
        const id = asId(chapterId);
        if (id !== null) {
            translations.cancel(id);
        }
    });
    ipcMain.handle(IPC.mangaTranslationJobs, (): MangaTranslationJob[] => {
        return translations.jobs();
    });
    ipcMain.handle(IPC.mangaTranslations, (): Promise<MangaChapterTranslation[]> => {
        return translations.list();
    });
    ipcMain.handle(IPC.mangaHelperInstall, async () => {
        await service.installHelper();
    });
    ipcMain.handle(IPC.mangaHelperRemove, async () => {
        await service.removeHelper();
    });
    ipcMain.handle(IPC.mangaExtensionsUpdateAll, () => {
        return service.updateAllExtensions();
    });
    ipcMain.handle(IPC.mangaStores, () => {
        return service.stores();
    });
    ipcMain.handle(IPC.mangaStoreAdd, (_event, indexUrl) => {
        const address = asStoreUrl(indexUrl);
        return address === null ? invalid('The address of the store must start with http:// or https://.') : service.addStore(address);
    });
    ipcMain.handle(IPC.mangaStoreRemove, (_event, indexUrl) => {
        const address = asStoreUrl(indexUrl);
        return address === null ? invalid('The address of the store is not valid.') : service.removeStore(address);
    });
    ipcMain.handle(IPC.mangaExtensions, (_event, refresh) => {
        return service.extensions(refresh === true);
    });
    ipcMain.handle(IPC.mangaExtensionChange, (_event, pkgName, action) => {
        const pkg = asPackageName(pkgName);
        const chosen = asExtensionAction(action);
        return pkg === null || chosen === null ? invalid('The extension or the action is not valid.') : service.changeExtension(pkg, chosen);
    });
    ipcMain.handle(IPC.mangaSources, async () => {
        const result = await service.sources();
        return result.ok
            ? {
                  ...result,
                  value: result.value.map((source) => {
                      return { ...source, iconUrl: icons.present(source.iconUrl) };
                  })
              }
            : result;
    });
    ipcMain.handle(IPC.mangaSourcePreferences, (_event, sourceId) => {
        const id = asSourceId(sourceId);
        return id === null ? invalid('The source is not valid.') : service.sourcePreferences(id);
    });
    ipcMain.handle(IPC.mangaReadPages, (_event, request) => {
        const checked = asReadRequest(request);
        return checked === null ? invalid('The chapter is not valid.') : reader.pages(checked);
    });
    ipcMain.handle(IPC.mangaRepairChapter, (_event, chapterId, pageIndex) => {
        const id = asId(chapterId);
        const index = pageIndex === null ? null : asPageIndex(pageIndex);
        if (id === null || (pageIndex !== null && index === null)) {
            return invalid('The chapter is not valid.');
        }
        if (isMigrating()) {
            return invalid('The folder of the mangas is being moved.');
        }
        const chapter = db.getChapter(id);
        if (
            chapter?.filePath !== null &&
            chapter?.filePath !== undefined &&
            (isChapterOffline?.(id) === true || isFileOffline?.(chapter.filePath) === true)
        ) {
            return invalid('The storage volume is offline. Reconnect it before repairing.');
        }
        return repair.repair(id, index);
    });
    ipcMain.handle(IPC.mangaSourceFilters, (_event, sourceId) => {
        const id = asSourceId(sourceId);
        return id === null ? invalid('The source is not valid.') : service.sourceFilters(id);
    });
    ipcMain.handle(IPC.mangaSourcePreferenceSet, (_event, change) => {
        const checked = asPreferenceChange(change);
        return checked === null ? invalid('The change to the setting is not valid.') : service.setSourcePreference(checked);
    });
    ipcMain.handle(IPC.mangaList, (_event, request) => {
        const checked = asListRequest(request);
        if (checked === null) {
            return invalid('The request for the list is not valid.');
        }
        if (checked.kind === 'search' && checked.query.length === 0 && (checked.filters ?? []).length === 0) {
            return invalid('The search is empty.');
        }
        return service.list(checked);
    });
    ipcMain.handle(IPC.mangaChaptersByIds, async (_event, chapterRemoteIds): Promise<MangaResult<MangaChapter[]>> => {
        const ids = asIds(chapterRemoteIds);
        return ids.length === 0 ? { ok: true, value: [] } : service.chaptersByIds(ids);
    });
    ipcMain.handle(IPC.mangaDetails, async (_event, remoteId) => {
        const id = asId(remoteId);
        if (id === null) {
            return invalid('The manga is not valid.');
        }
        const result = await service.details(id);
        if (result.ok) {
            const saved = db.findManga(result.value.details.sourceId, result.value.details.remoteId);
            if (saved !== null) {
                db.setThumbnail(saved.id, toStoredAddress(result.value.details.thumbnailUrl, service.baseUrl));
                refreshCover(saved.id);
            }
        }
        return result;
    });
    ipcMain.handle(IPC.mangaAddToLibrary, (_event, request) => {
        const checked = asDownloadRequest(request);
        if (checked === null) {
            return null;
        }
        const manga = queue.addToLibrary({
            ...checked,
            manga: store(checked.manga),
            details: checked.details === null ? null : store(checked.details)
        });
        if (manga !== null) {
            refreshCover(manga.id);
        }
        return manga === null ? null : present(manga, resolveMangaChapterStates?.(manga));
    });
    ipcMain.handle(IPC.mangaDownload, (_event, request) => {
        const checked = asDownloadRequest(request);
        if (checked === null || isMigrating()) {
            return null;
        }
        const manga = queue.enqueue({
            ...checked,
            manga: store(checked.manga),
            details: checked.details === null ? null : store(checked.details)
        });
        if (manga !== null) {
            refreshCover(manga.id);
        }
        return manga === null ? null : present(manga, resolveMangaChapterStates?.(manga));
    });
    ipcMain.handle(IPC.mangaDownloadMissing, (_event, mangaIds) => {
        if (!isMigrating()) {
            const ids = asIds(mangaIds);
            queue.downloadMissing(ids);
            void repair.repairMissing(ids);
        }
    });
    ipcMain.handle(IPC.mangaLibrary, (): LibraryManga[] => {
        const library = db.list();
        if (service.baseUrl === null && covers.needsServer) {
            service.warmUp();
        }
        if (covers.pending(service.baseUrl !== null)) {
            void covers.backfill().then((changed) => {
                if (changed) {
                    onLibraryChanged();
                }
            });
        }
        const chapterStates = resolveLibraryChapterStates?.(library);
        const coverHashes = db.coverHashes();
        return library.map((manga) => {
            return present(manga, chapterStates, coverHashes.get(manga.id) ?? null);
        });
    });
    ipcMain.handle(IPC.mangaLibraryEntry, (_event, mangaId: unknown): LibraryManga | null => {
        const id = asId(mangaId);
        const manga = id === null ? null : db.getLibraryManga(id);
        return manga === null ? null : present(manga, resolveMangaChapterStates?.(manga));
    });
    ipcMain.handle(IPC.mangaJobs, (): MangaJob[] => {
        return queue.list();
    });
    ipcMain.handle(IPC.mangaQueueHeld, (): boolean => {
        return queue.isHeld();
    });
    const byChapter: Array<[string, 'cancel' | 'retry' | 'stopAutoRetry' | 'pause' | 'resume']> = [
        [IPC.mangaCancel, 'cancel'],
        [IPC.mangaRetry, 'retry'],
        [IPC.mangaStopAutoRetry, 'stopAutoRetry'],
        [IPC.mangaPause, 'pause'],
        [IPC.mangaResume, 'resume']
    ];
    ipcMain.handle(IPC.mangaPauseAll, (): void => {
        queue.pauseAll();
    });
    ipcMain.handle(IPC.mangaResumeAll, (): void => {
        if (!isMigrating()) {
            queue.resumeAll();
        }
    });
    ipcMain.handle(IPC.mangaPauseMangas, (_event, mangaIds): void => {
        queue.pauseMangas(asIds(mangaIds));
    });
    ipcMain.handle(IPC.mangaResumeMangas, (_event, mangaIds): void => {
        if (!isMigrating()) {
            queue.resumeMangas(asIds(mangaIds));
        }
    });
    ipcMain.handle(IPC.mangaCancelMangas, (_event, mangaIds): void => {
        queue.cancelMangas(asIds(mangaIds));
    });
    byChapter.forEach(([channel, action]) => {
        ipcMain.handle(channel, (_event, chapterId) => {
            const id = asId(chapterId);
            if (id !== null && (!isMigrating() || action === 'cancel' || action === 'pause' || action === 'stopAutoRetry')) {
                queue[action](id);
            }
        });
    });
    ipcMain.handle(IPC.mangaClearFinished, () => {
        queue.clearFinished();
    });
    ipcMain.handle(IPC.mangaRemoveDownload, (_event, chapterId) => {
        const id = asId(chapterId);
        const chapter = id === null ? null : db.getChapter(id);
        if (id === null || chapter === null || isMigrating() || !hasChapterFile(chapter.status)) {
            return;
        }
        if (chapter.filePath !== null && (isChapterOffline?.(id) === true || isFileOffline?.(chapter.filePath) === true)) {
            return;
        }
        queue.forget([id]);
        translations.forget([id]);
        const removed = db.removeDownload(id);
        invalidateFileStates?.([id]);
        removeFilesOf([removed]);
        deps.refreshMetadata?.(chapter.mangaId);
        if (removed !== null) {
            deps.cleanupStaleMetadata?.([dirname(removed)]);
        }
        deps.onLibraryChanged();
        onTranslationsChanged?.();
    });
    ipcMain.handle(IPC.mangaRemoveManga, (_event, mangaId) => {
        const id = asId(mangaId);
        if (id === null || isMigrating() || db.getManga(id) === null) {
            return;
        }
        const chapters = db.chaptersOf(id);
        const chapterIds = chapters.map((chapter) => {
            return chapter.id;
        });
        const offlineChapterIds: number[] = [];
        const onlineChapterIds: number[] = [];
        const offlinePaths = new Set<string>();
        chapters.forEach((chapter) => {
            const isOffline =
                isChapterOffline?.(chapter.id) === true ||
                (chapter.filePath !== null && isFileOffline?.(chapter.filePath) === true);
            if (isOffline) {
                offlineChapterIds.push(chapter.id);
                if (chapter.filePath !== null) {
                    offlinePaths.add(pathKey(chapter.filePath, platform));
                }
            } else {
                onlineChapterIds.push(chapter.id);
            }
        });
        queue.forget(chapterIds);
        if (offlineChapterIds.length > 0) {
            translations.forgetWork(offlineChapterIds);
        }
        if (onlineChapterIds.length > 0) {
            translations.forget(onlineChapterIds);
        }
        const removed = db.removeManga(id, platform).filter((path): path is string => {
            return path !== null && !offlinePaths.has(pathKey(path, platform)) && isFileOffline?.(path) !== true;
        });
        invalidateFileStates?.(chapterIds);
        removeFilesOf(removed);
        deps.cleanupStaleMetadata?.(
            removed.map((path) => {
                return dirname(path);
            })
        );
        covers.remove(id);
        deps.onLibraryChanged();
        onTranslationsChanged?.();
    });
    ipcMain.handle(IPC.mangaOpenFolder, (_event, mangaId) => {
        const id = asId(mangaId);
        const folder = id === null ? null : deps.folderOf(id);
        if (folder !== null) {
            deps.openFolder(folder);
        }
    });
    ipcMain.handle(IPC.mangaSetSeries, (_event, request): MangaSeriesResponse => {
        const checked = asSeriesRequest(request);
        if (checked === null || db.getManga(checked.mangaId) === null) {
            return { ok: false, reason: 'invalid' };
        }
        if (!db.setSeries(checked.mangaId, checked.series, checked.season, checked.seasonName)) {
            return { ok: false, reason: 'season-taken', suggested: db.firstFreeSeason(checked.series ?? '', [checked.mangaId]) };
        }
        deps.refreshMetadata?.(checked.mangaId);
        deps.onLibraryChanged();
        return { ok: true };
    });
    ipcMain.handle(IPC.mangaRenameSeries, (_event, mangaIds, series): MangaRenameSeriesResponse => {
        const ids = asIds(mangaIds);
        const name = typeof series === 'string' ? cleanSeriesName(series) : null;
        if (ids.length === 0 || name === null) {
            return { ok: false, reason: 'invalid' };
        }
        const outcome = db.renameSeries(ids, name);
        if (!outcome.ok) {
            return { ok: false, reason: 'season-taken', manga: outcome.manga, season: outcome.season, suggested: outcome.suggested };
        }
        ids.forEach((id) => {
            deps.refreshMetadata?.(id);
        });
        deps.onLibraryChanged();
        return { ok: true };
    });
    ipcMain.handle(IPC.mangaGroups, (): MangaGroup[] => {
        return db.listGroups();
    });
    ipcMain.handle(IPC.mangaGroupCreate, (_event, name): MangaGroupResponse => {
        const cleaned = asGroupName(name);
        if (cleaned === null) {
            return { ok: false, reason: 'invalid' };
        }
        const group = db.createGroup(cleaned);
        return group === null ? { ok: false, reason: 'taken' } : { ok: true, group };
    });
    ipcMain.handle(IPC.mangaGroupRename, (_event, groupId, name): MangaGroupResponse => {
        const id = asId(groupId);
        const cleaned = asGroupName(name);
        if (id === null || cleaned === null) {
            return { ok: false, reason: 'invalid' };
        }
        if (db.getGroup(id) === null) {
            return { ok: false, reason: 'not-found' };
        }
        const group = db.renameGroup(id, cleaned);
        return group === null ? { ok: false, reason: 'taken' } : { ok: true, group };
    });
    ipcMain.handle(IPC.mangaGroupDelete, (_event, groupId) => {
        const id = asId(groupId);
        if (id !== null) {
            db.deleteGroup(id);
            deps.onLibraryChanged();
        }
    });
    ipcMain.handle(IPC.mangaGroupMove, (_event, groupId, direction) => {
        const id = asId(groupId);
        if (id !== null && (direction === 'up' || direction === 'down') && db.moveGroup(id, direction)) {
            deps.onLibraryChanged();
        }
    });
    ipcMain.handle(IPC.mangaGroupMembers, (_event, groupId, mangaIds, member) => {
        const id = asId(groupId);
        if (id !== null && typeof member === 'boolean') {
            const ids = asIds(mangaIds);
            db.setGroupMembers(id, ids, member);
            if (ids.length === 1 && ids[0] !== undefined && onLibraryEntryChanged !== undefined) {
                onLibraryEntryChanged(ids[0]);
            } else {
                deps.onLibraryChanged();
            }
        }
    });
    ipcMain.handle(IPC.mangaMigrateSource, async (_event, request): Promise<MangaSourceMigrationResponse> => {
        const checked = asSourceMigrationRequest(request);
        if (checked === null) {
            return { ok: false, reason: 'invalid' };
        }
        if (isMigrating() || isWorkingOn(checked.mangaId)) {
            return { ok: false, reason: 'busy' };
        }
        const outcome = db.moveToSource(checked.mangaId, {
            manga: store(checked.target.manga),
            details: checked.target.details === null ? null : store(checked.target.details),
            chapters: checked.target.chapters
        });
        if (!outcome.ok) {
            return { ok: false, reason: outcome.reason };
        }
        const droppedIds = queue
            .list()
            .filter((job) => {
                return job.mangaId === checked.mangaId && db.getChapter(job.chapterId) === null;
            })
            .map((job) => {
                return job.chapterId;
            });
        if (droppedIds.length > 0) {
            droppedIds.forEach((id) => {
                queue.stopAutoRetry(id);
            });
            queue.forget(droppedIds);
            translations.forgetWork(droppedIds);
            invalidateFileStates?.(droppedIds);
        }
        deps.onLibraryChanged();
        onTranslationsChanged?.();
        refreshCover(checked.mangaId);
        const titleChanged = outcome.previousTitle !== checked.target.manga.title;
        await retitle(checked.mangaId, checked.target.manga.title);
        if (!titleChanged) {
            deps.refreshMetadata?.(checked.mangaId);
        }
        const manga = db.getLibraryManga(checked.mangaId);
        return manga === null
            ? { ok: false, reason: 'not-found' }
            : { ok: true, manga: present(manga, resolveMangaChapterStates?.(manga)), previousTitle: outcome.previousTitle, chapterMoves: outcome.chapterMoves, matched: outcome.matched, added: outcome.added, dropped: outcome.dropped };
    });
    ipcMain.handle(IPC.mangaRetitle, async (_event, request): Promise<MangaRetitleResponse> => {
        const checked = asRetitleRequest(request);
        return checked === null ? { ok: false, reason: 'invalid' } : retitle(checked.mangaId, checked.title);
    });
    ipcMain.handle(IPC.mangaToolsCheck, () => {
        return deps.updates.check();
    });
    ipcMain.handle(IPC.mangaHelperUpdate, async () => {
        const result = await deps.updates.updateHelper();
        return result;
    });
    ipcMain.handle(IPC.mangaHealth, (_event, start) => {
        return service.health(start === true);
    });
    ipcMain.handle(IPC.mangaRestartPrograms, (): Promise<MangaHealth> => {
        return service.restartPrograms();
    });
    ipcMain.handle(IPC.mangaUpdates, (): MangaUpdateEntry[] => {
        const coverHashes = db.coverHashes();
        return db.updates().map((entry) => {
            return { ...entry, thumbnailUrl: covers.urlOf(entry.mangaId, coverHashes.get(entry.mangaId) ?? null) ?? fromStoredAddress(entry.thumbnailUrl, service.baseUrl) };
        });
    });
    ipcMain.handle(IPC.mangaClearUpdates, () => {
        db.clearUpdates();
    });
    ipcMain.handle(IPC.mangaCheckNew, (_event, mangaId): Promise<MangaCheckResponse> | MangaCheckResponse => {
        if (mangaId === null) {
            return checkNewChapters(null);
        }
        const id = asId(mangaId);
        return id === null ? failure('INVALID_REQUEST', 'The manga is not valid.') : checkNewChapters(id);
    });
    ipcMain.handle(IPC.mangaCheckState, (): MangaCheckState => {
        return checkState();
    });
    function presentReading(entry: ReadingEntry): ReadingEntry {
        const kept = entry.libraryMangaId === null ? null : covers.urlOf(entry.libraryMangaId);
        return { ...entry, thumbnailUrl: kept ?? fromStoredAddress(entry.thumbnailUrl, service.baseUrl) };
    }

    ipcMain.handle(IPC.mangaRecordReading, (_event, record): ReadingEntry | null => {
        let checked = asReadingRecord(record);
        if (checked === null) {
            const withLocalChapter = asReadingRecord(record, true);
            if (withLocalChapter !== null && withLocalChapter.chapterRemoteId < 0) {
                const manga = db.findManga(withLocalChapter.sourceId, withLocalChapter.mangaRemoteId);
                if (manga !== null && db.findChapter(manga.id, withLocalChapter.chapterRemoteId) !== null) {
                    checked = withLocalChapter;
                }
            }
        }
        if (checked === null) {
            return null;
        }
        return presentReading(db.recordReading(store(checked)));
    });
    ipcMain.handle(IPC.mangaReadingHistory, (): ReadingEntry[] => {
        const coverHashes = db.coverHashes();
        return db.readingHistory().map((entry) => {
            const kept = entry.libraryMangaId === null ? null : covers.urlOf(entry.libraryMangaId, coverHashes.get(entry.libraryMangaId) ?? null);
            return { ...entry, thumbnailUrl: kept ?? fromStoredAddress(entry.thumbnailUrl, service.baseUrl) };
        });
    });
    ipcMain.handle(IPC.mangaRemoveReading, (_event, id) => {
        const checked = asId(id);
        if (checked !== null) {
            db.removeReading(checked);
        }
    });
    ipcMain.handle(IPC.mangaClearReading, () => {
        db.clearReading();
    });
    ipcMain.handle(IPC.mangaOpenSite, (_event, url) => {
        const address = asStoreUrl(url);
        if (address !== null) {
            deps.openSite(address);
        }
    });
    ipcMain.handle(IPC.mangaMigrateFolder, async (): Promise<MangaMigrationResponse> => {
        if (isMigrating() || queue.pendingCount() > 0 || translations.jobs().length > 0) {
            return { ok: false, reason: 'busy' };
        }
        setMigrating(true);
        try {
            const result = await deps.migrateFolder();
            if (result.ok) {
                invalidateFileStates?.();
                deps.onLibraryChanged();
                onTranslationsChanged?.();
            }
            return result;
        } finally {
            setMigrating(false);
        }
    });
    ipcMain.handle(IPC.mangaImportLibrary, async (): Promise<MangaImportResponse> => {
        if (isMigrating()) {
            return { ok: false, reason: 'busy' };
        }
        if (deps.importLibrary === undefined) {
            return { ok: false, reason: 'cancelled' };
        }
        setMigrating(true);
        try {
            const result = await deps.importLibrary();
            if (result.ok) {
                invalidateFileStates?.();
                deps.onLibraryChanged();
                onTranslationsChanged?.();
            }
            return result;
        } finally {
            setMigrating(false);
        }
    });
}
