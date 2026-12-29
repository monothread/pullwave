import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron';
import { IPC } from '@shared/constants';
import type { AnimeCheckState, AnimeCoverUpdate, AnimeJob, AnimeMigrationProgress, AnimeNewEpisodes, AutoTranslateOffReason, SubtitleGenerationJob, SubtitleTranslationJob } from '@shared/anime';
import type { ConvertRun } from '@shared/convert';
import type { CutRun } from '@shared/cut';
import type { LogBatch } from '@shared/logs';
import type { MangaChapterTranslation, MangaTranslationJob } from '@shared/mangaTranslation';
import type { MangaCheckState, MangaCloudflareActivity, MangaJob, MangaMigrationProgress, MangaNewChapters, MangaServerStatus } from '@shared/manga';
import type { MergeRun } from '@shared/merge';
import type { StorageFullEvent, StorageMigrateProgress, StorageMoveProgress, StorageSection } from '@shared/storage';
import type { ToolState } from '@shared/tools';
import type { AppUpdateState, CyberApi, DownloadJob } from '@shared/types';

function subscribe<T>(channel: string, listener: (payload: T) => void): () => void {
    const wrapped = (_event: IpcRendererEvent, payload: T): void => {
        listener(payload);
    };
    ipcRenderer.on(channel, wrapped);
    return (): void => {
        ipcRenderer.removeListener(channel, wrapped);
    };
}

const manga: CyberApi['manga'] = {
    status: () => {
        return ipcRenderer.invoke(IPC.mangaStatus);
    },
    install: () => {
        return ipcRenderer.invoke(IPC.mangaInstall);
    },
    installHelper: () => {
        return ipcRenderer.invoke(IPC.mangaHelperInstall);
    },
    removeHelper: () => {
        return ipcRenderer.invoke(IPC.mangaHelperRemove);
    },
    updateAllExtensions: () => {
        return ipcRenderer.invoke(IPC.mangaExtensionsUpdateAll);
    },
    stores: () => {
        return ipcRenderer.invoke(IPC.mangaStores);
    },
    addStore: (indexUrl) => {
        return ipcRenderer.invoke(IPC.mangaStoreAdd, indexUrl);
    },
    removeStore: (indexUrl) => {
        return ipcRenderer.invoke(IPC.mangaStoreRemove, indexUrl);
    },
    extensions: (refresh) => {
        return ipcRenderer.invoke(IPC.mangaExtensions, refresh);
    },
    changeExtension: (pkgName, action) => {
        return ipcRenderer.invoke(IPC.mangaExtensionChange, pkgName, action);
    },
    sources: () => {
        return ipcRenderer.invoke(IPC.mangaSources);
    },
    sourcePreferences: (sourceId) => {
        return ipcRenderer.invoke(IPC.mangaSourcePreferences, sourceId);
    },
    setSourcePreference: (change) => {
        return ipcRenderer.invoke(IPC.mangaSourcePreferenceSet, change);
    },
    readPages: (request) => {
        return ipcRenderer.invoke(IPC.mangaReadPages, request);
    },
    sourceFilters: (sourceId) => {
        return ipcRenderer.invoke(IPC.mangaSourceFilters, sourceId);
    },
    list: (request) => {
        return ipcRenderer.invoke(IPC.mangaList, request);
    },
    details: (remoteId) => {
        return ipcRenderer.invoke(IPC.mangaDetails, remoteId);
    },
    chaptersByIds: (chapterRemoteIds) => {
        return ipcRenderer.invoke(IPC.mangaChaptersByIds, chapterRemoteIds);
    },
    addToLibrary: (request) => {
        return ipcRenderer.invoke(IPC.mangaAddToLibrary, request);
    },
    download: (request) => {
        return ipcRenderer.invoke(IPC.mangaDownload, request);
    },
    downloadMissing: (mangaIds) => {
        return ipcRenderer.invoke(IPC.mangaDownloadMissing, mangaIds);
    },
    library: () => {
        return ipcRenderer.invoke(IPC.mangaLibrary);
    },
    libraryEntry: (mangaId) => {
        return ipcRenderer.invoke(IPC.mangaLibraryEntry, mangaId);
    },
    jobs: () => {
        return ipcRenderer.invoke(IPC.mangaJobs);
    },
    cancel: (chapterId) => {
        return ipcRenderer.invoke(IPC.mangaCancel, chapterId);
    },
    retry: (chapterId) => {
        return ipcRenderer.invoke(IPC.mangaRetry, chapterId);
    },
    stopAutoRetry: (chapterId) => {
        return ipcRenderer.invoke(IPC.mangaStopAutoRetry, chapterId);
    },
    repairChapter: (chapterId, pageIndex) => {
        return ipcRenderer.invoke(IPC.mangaRepairChapter, chapterId, pageIndex);
    },
    pause: (chapterId) => {
        return ipcRenderer.invoke(IPC.mangaPause, chapterId);
    },
    resume: (chapterId) => {
        return ipcRenderer.invoke(IPC.mangaResume, chapterId);
    },
    pauseAll: () => {
        return ipcRenderer.invoke(IPC.mangaPauseAll);
    },
    resumeAll: () => {
        return ipcRenderer.invoke(IPC.mangaResumeAll);
    },
    pauseMangas: (mangaIds) => {
        return ipcRenderer.invoke(IPC.mangaPauseMangas, mangaIds);
    },
    resumeMangas: (mangaIds) => {
        return ipcRenderer.invoke(IPC.mangaResumeMangas, mangaIds);
    },
    cancelMangas: (mangaIds) => {
        return ipcRenderer.invoke(IPC.mangaCancelMangas, mangaIds);
    },
    queueHeld: () => {
        return ipcRenderer.invoke(IPC.mangaQueueHeld);
    },
    clearFinished: () => {
        return ipcRenderer.invoke(IPC.mangaClearFinished);
    },
    removeDownload: (chapterId) => {
        return ipcRenderer.invoke(IPC.mangaRemoveDownload, chapterId);
    },
    removeManga: (mangaId) => {
        return ipcRenderer.invoke(IPC.mangaRemoveManga, mangaId);
    },
    openFolder: (mangaId) => {
        return ipcRenderer.invoke(IPC.mangaOpenFolder, mangaId);
    },
    openSite: (url) => {
        return ipcRenderer.invoke(IPC.mangaOpenSite, url);
    },
    updates: () => {
        return ipcRenderer.invoke(IPC.mangaUpdates);
    },
    clearUpdates: () => {
        return ipcRenderer.invoke(IPC.mangaClearUpdates);
    },
    checkNewChapters: (mangaId) => {
        return ipcRenderer.invoke(IPC.mangaCheckNew, mangaId);
    },
    checkState: () => {
        return ipcRenderer.invoke(IPC.mangaCheckState);
    },
    recordReading: (record) => {
        return ipcRenderer.invoke(IPC.mangaRecordReading, record);
    },
    readingHistory: () => {
        return ipcRenderer.invoke(IPC.mangaReadingHistory);
    },
    removeReading: (id) => {
        return ipcRenderer.invoke(IPC.mangaRemoveReading, id);
    },
    clearReading: () => {
        return ipcRenderer.invoke(IPC.mangaClearReading);
    },
    migrateFolder: () => {
        return ipcRenderer.invoke(IPC.mangaMigrateFolder);
    },
    importLibrary: () => {
        return ipcRenderer.invoke(IPC.mangaImportLibrary);
    },
    setSeries: (request) => {
        return ipcRenderer.invoke(IPC.mangaSetSeries, request);
    },
    renameSeries: (mangaIds, series) => {
        return ipcRenderer.invoke(IPC.mangaRenameSeries, mangaIds, series);
    },
    groups: () => {
        return ipcRenderer.invoke(IPC.mangaGroups);
    },
    createGroup: (name) => {
        return ipcRenderer.invoke(IPC.mangaGroupCreate, name);
    },
    renameGroup: (groupId, name) => {
        return ipcRenderer.invoke(IPC.mangaGroupRename, groupId, name);
    },
    deleteGroup: (groupId) => {
        return ipcRenderer.invoke(IPC.mangaGroupDelete, groupId);
    },
    moveGroup: (groupId, direction) => {
        return ipcRenderer.invoke(IPC.mangaGroupMove, groupId, direction);
    },
    setGroupMembers: (groupId, mangaIds, member) => {
        return ipcRenderer.invoke(IPC.mangaGroupMembers, groupId, mangaIds, member);
    },
    migrateSource: (request) => {
        return ipcRenderer.invoke(IPC.mangaMigrateSource, request);
    },
    retitle: (request) => {
        return ipcRenderer.invoke(IPC.mangaRetitle, request);
    },
    checkToolUpdates: () => {
        return ipcRenderer.invoke(IPC.mangaToolsCheck);
    },
    updateHelper: () => {
        return ipcRenderer.invoke(IPC.mangaHelperUpdate);
    },
    health: (start) => {
        return ipcRenderer.invoke(IPC.mangaHealth, start);
    },
    restartPrograms: () => {
        return ipcRenderer.invoke(IPC.mangaRestartPrograms);
    },
    translateChapter: (chapterId, again, language) => {
        return ipcRenderer.invoke(IPC.mangaTranslateStart, chapterId, again, language);
    },
    cancelTranslation: (chapterId) => {
        return ipcRenderer.invoke(IPC.mangaTranslateCancel, chapterId);
    },
    translationJobs: () => {
        return ipcRenderer.invoke(IPC.mangaTranslationJobs);
    },
    translations: () => {
        return ipcRenderer.invoke(IPC.mangaTranslations);
    },
    onTranslationJob: (listener) => {
        return subscribe<MangaTranslationJob>(IPC.eventMangaTranslationJob, listener);
    },
    onTranslation: (listener) => {
        return subscribe<MangaChapterTranslation>(IPC.eventMangaTranslation, listener);
    },
    onTranslationsChanged: (listener) => {
        return subscribe<undefined>(IPC.eventMangaTranslationsChanged, () => {
            listener();
        });
    },
    onMigrationProgress: (listener) => {
        return subscribe<MangaMigrationProgress>(IPC.eventMangaMigration, listener);
    },
    onNewChapters: (listener) => {
        return subscribe<MangaNewChapters>(IPC.eventMangaNewChapters, listener);
    },
    onCheckState: (listener) => {
        return subscribe<MangaCheckState>(IPC.eventMangaCheckState, listener);
    },
    onToolState: (listener) => {
        return subscribe<ToolState>(IPC.eventMangaTool, listener);
    },
    onServerStatus: (listener) => {
        return subscribe<MangaServerStatus>(IPC.eventMangaServer, listener);
    },
    onCloudflareActivity: (listener) => {
        return subscribe<MangaCloudflareActivity[]>(IPC.eventMangaCloudflare, listener);
    },
    onJobUpdate: (listener) => {
        return subscribe<MangaJob>(IPC.eventMangaJob, listener);
    },
    onJobsUpdate: (listener) => {
        return subscribe<MangaJob[]>(IPC.eventMangaJobs, listener);
    },
    onQueueHeld: (listener) => {
        return subscribe<boolean>(IPC.eventMangaQueueHeld, listener);
    },
    onLibraryChanged: (listener) => {
        return subscribe<undefined>(IPC.eventMangaLibrary, () => {
            listener();
        });
    },
    onLibraryEntryChanged: (listener) => {
        return subscribe<number>(IPC.eventMangaLibraryEntry, listener);
    }
};

const cut: CyberApi['cut'] = {
    choose: () => {
        return ipcRenderer.invoke(IPC.cutChoose);
    },
    probe: (path) => {
        return ipcRenderer.invoke(IPC.cutProbe, path);
    },
    pathForFile: (file) => {
        return webUtils.getPathForFile(file);
    },
    start: (request) => {
        return ipcRenderer.invoke(IPC.cutStart, request);
    },
    cancel: () => {
        return ipcRenderer.invoke(IPC.cutCancel);
    },
    current: () => {
        return ipcRenderer.invoke(IPC.cutCurrent);
    },
    onProgress: (listener) => {
        return subscribe<CutRun>(IPC.eventCutProgress, listener);
    },
    thumbnail: () => {
        return ipcRenderer.invoke(IPC.cutThumbnail);
    },
    preview: (request) => {
        return ipcRenderer.invoke(IPC.cutPreview, request);
    },
    clear: () => {
        return ipcRenderer.invoke(IPC.cutClear);
    }
};

const convert: CyberApi['convert'] = {
    choose: () => {
        return ipcRenderer.invoke(IPC.convertChoose);
    },
    probe: (path) => {
        return ipcRenderer.invoke(IPC.convertProbe, path);
    },
    pathForFile: (file) => {
        return webUtils.getPathForFile(file);
    },
    start: (request) => {
        return ipcRenderer.invoke(IPC.convertStart, request);
    },
    cancel: () => {
        return ipcRenderer.invoke(IPC.convertCancel);
    },
    current: () => {
        return ipcRenderer.invoke(IPC.convertCurrent);
    },
    onProgress: (listener) => {
        return subscribe<ConvertRun>(IPC.eventConvertProgress, listener);
    },
    clear: () => {
        return ipcRenderer.invoke(IPC.convertClear);
    }
};

const merge: CyberApi['merge'] = {
    choose: () => {
        return ipcRenderer.invoke(IPC.mergeChoose);
    },
    probe: (path) => {
        return ipcRenderer.invoke(IPC.mergeProbe, path);
    },
    pathForFile: (file) => {
        return webUtils.getPathForFile(file);
    },
    start: (request) => {
        return ipcRenderer.invoke(IPC.mergeStart, request);
    },
    cancel: () => {
        return ipcRenderer.invoke(IPC.mergeCancel);
    },
    current: () => {
        return ipcRenderer.invoke(IPC.mergeCurrent);
    },
    onProgress: (listener) => {
        return subscribe<MergeRun>(IPC.eventMergeProgress, listener);
    },
    clear: () => {
        return ipcRenderer.invoke(IPC.mergeClear);
    }
};

const explorer: CyberApi['explorer'] = {
    list: (directory, showHidden) => {
        return ipcRenderer.invoke(IPC.explorerList, directory, showHidden);
    },
    openFolder: (directory) => {
        return ipcRenderer.invoke(IPC.explorerOpenFolder, directory);
    },
    createFolder: (parentDir, name) => {
        return ipcRenderer.invoke(IPC.explorerCreateFolder, parentDir, name);
    },
    rename: (path, newName) => {
        return ipcRenderer.invoke(IPC.explorerRename, path, newName);
    },
    trash: (path) => {
        return ipcRenderer.invoke(IPC.explorerTrash, path);
    },
    openExternal: (path) => {
        return ipcRenderer.invoke(IPC.explorerOpenExternal, path);
    },
    preview: (token) => {
        return ipcRenderer.invoke(IPC.explorerPreview, token);
    },
    cancelPreview: () => {
        return ipcRenderer.invoke(IPC.explorerCancelPreview);
    }
};

const logs: CyberApi['logs'] = {
    snapshot: (source) => {
        return ipcRenderer.invoke(IPC.logsSnapshot, source);
    },
    clear: (source) => {
        return ipcRenderer.invoke(IPC.logsClear, source);
    },
    watch: (source, listener) => {
        void ipcRenderer.invoke(IPC.logsWatch, source);
        const stop = subscribe<LogBatch>(IPC.eventLogLines, (batch) => {
            if (batch.source === source) {
                listener(batch.lines);
            }
        });
        return (): void => {
            stop();
            void ipcRenderer.invoke(IPC.logsUnwatch, source);
        };
    }
};

const programs: CyberApi['programs'] = {
    status: () => {
        return ipcRenderer.invoke(IPC.programsStatus);
    },
    install: (id) => {
        return ipcRenderer.invoke(IPC.programsInstall, id);
    },
    reinstall: (id) => {
        return ipcRenderer.invoke(IPC.programsReinstall, id);
    },
    check: () => {
        return ipcRenderer.invoke(IPC.programsCheck);
    },
    update: (id) => {
        return ipcRenderer.invoke(IPC.programsUpdate, id);
    },
    reset: (id) => {
        return ipcRenderer.invoke(IPC.programsReset, id);
    },
    onToolState: (listener) => {
        return subscribe<ToolState>(IPC.eventProgramTool, listener);
    },
    onUpdateState: (listener) => {
        return subscribe<ToolState>(IPC.eventProgramUpdate, listener);
    }
};

const storage: CyberApi['storage'] = {
    list: (section) => {
        return ipcRenderer.invoke(IPC.storageList, section);
    },
    addVolume: (section, label) => {
        return ipcRenderer.invoke(IPC.storageAddVolume, section, label);
    },
    renameVolume: (section, volumeId, label) => {
        return ipcRenderer.invoke(IPC.storageRenameVolume, section, volumeId, label);
    },
    setDefaultVolume: (section, volumeId) => {
        return ipcRenderer.invoke(IPC.storageSetDefault, section, volumeId);
    },
    reconnectVolume: (section, volumeId) => {
        return ipcRenderer.invoke(IPC.storageReconnectVolume, section, volumeId);
    },
    migrateVolume: (section, volumeId) => {
        return ipcRenderer.invoke(IPC.storageMigrateVolume, section, volumeId);
    },
    removeVolume: (section, volumeId, purgeItems) => {
        return ipcRenderer.invoke(IPC.storageRemoveVolume, section, volumeId, purgeItems);
    },
    openVolumeFolder: (section, volumeId) => {
        return ipcRenderer.invoke(IPC.storageOpenFolder, section, volumeId);
    },
    importFromVolume: (section, volumeId) => {
        return ipcRenderer.invoke(IPC.storageImportVolume, section, volumeId);
    },
    moveItem: (section, itemId, targetVolumeId) => {
        return ipcRenderer.invoke(IPC.storageMoveItem, section, itemId, targetVolumeId);
    },
    purgeItem: (section, itemId) => {
        return ipcRenderer.invoke(IPC.storagePurgeItem, section, itemId);
    },
    onMoveProgress: (listener) => {
        return subscribe<StorageMoveProgress>(IPC.eventStorageMoveProgress, listener);
    },
    onMigrateProgress: (listener) => {
        return subscribe<StorageMigrateProgress>(IPC.eventStorageMigrateProgress, listener);
    },
    onFull: (listener) => {
        return subscribe<StorageFullEvent>(IPC.eventStorageFull, listener);
    },
    onChanged: (listener) => {
        return subscribe<StorageSection | undefined>(IPC.eventStorageChanged, (section) => {
            listener(section);
        });
    }
};

const anki: CyberApi['anki'] = {
    status: (url, modelName) => {
        return ipcRenderer.invoke(IPC.ankiStatus, url, modelName);
    },
    modelFields: (modelName, url) => {
        return ipcRenderer.invoke(IPC.ankiModelFields, modelName, url);
    },
    ensureModel: (modelName, url, fieldMap) => {
        return ipcRenderer.invoke(IPC.ankiEnsureModel, modelName, url, fieldMap);
    },
    extractAudio: (request) => {
        return ipcRenderer.invoke(IPC.ankiExtractAudio, request);
    },
    synthesizeWordAudio: (request) => {
        return ipcRenderer.invoke(IPC.ankiWordAudio, request);
    },
    voicevoxStatus: () => {
        return ipcRenderer.invoke(IPC.ankiVoicevoxStatus);
    },
    installVoicevox: () => {
        return ipcRenderer.invoke(IPC.ankiVoicevoxInstall);
    },
    onVoicevoxState: (listener) => {
        return subscribe<ToolState>(IPC.eventAnkiVoicevoxTool, listener);
    },
    addCard: (draft) => {
        return ipcRenderer.invoke(IPC.ankiAddCard, draft);
    },
    knownWords: () => {
        return ipcRenderer.invoke(IPC.ankiKnownWords);
    },
    minedNotes: (request) => {
        return ipcRenderer.invoke(IPC.ankiMinedNotes, request);
    },
    mediaFile: (request) => {
        return ipcRenderer.invoke(IPC.ankiMediaFile, request);
    },
    aiLookup: (request) => {
        return ipcRenderer.invoke(IPC.ankiAiLookup, request);
    },
    listDictionaries: () => {
        return ipcRenderer.invoke(IPC.ankiDictList);
    },
    importDictionary: () => {
        return ipcRenderer.invoke(IPC.ankiDictImport);
    },
    removeDictionary: (id) => {
        return ipcRenderer.invoke(IPC.ankiDictRemove, id);
    },
    lookupDictionary: (request) => {
        return ipcRenderer.invoke(IPC.ankiDictLookup, request);
    }
};

const api: CyberApi = {
    anki,
    manga,
    storage,
    getSettings: () => {
        return ipcRenderer.invoke(IPC.settingsGet);
    },
    saveSettings: (settings) => {
        return ipcRenderer.invoke(IPC.settingsSave, settings);
    },
    addDownload: (url, downloadDir, options) => {
        return ipcRenderer.invoke(IPC.queueAdd, url, downloadDir, options);
    },
    listJobs: () => {
        return ipcRenderer.invoke(IPC.queueList);
    },
    cancelJob: (id) => {
        return ipcRenderer.invoke(IPC.queueCancel, id);
    },
    pauseJob: (id) => {
        return ipcRenderer.invoke(IPC.queuePause, id);
    },
    resumeJob: (id) => {
        return ipcRenderer.invoke(IPC.queueResume, id);
    },
    stopJob: (id) => {
        return ipcRenderer.invoke(IPC.queueStop, id);
    },
    retryJob: (id) => {
        return ipcRenderer.invoke(IPC.queueRetry, id);
    },
    clearPartialFiles: (id) => {
        return ipcRenderer.invoke(IPC.queueClearPartials, id);
    },
    removeJob: (id) => {
        return ipcRenderer.invoke(IPC.queueRemove, id);
    },
    clearFinished: () => {
        return ipcRenderer.invoke(IPC.queueClearFinished);
    },
    listHistory: () => {
        return ipcRenderer.invoke(IPC.historyList);
    },
    clearHistory: () => {
        return ipcRenderer.invoke(IPC.historyClear);
    },
    checkBinaries: () => {
        return ipcRenderer.invoke(IPC.binariesCheck);
    },
    programs,
    cut,
    convert,
    merge,
    explorer,
    logs,
    getAppUpdateState: () => {
        return ipcRenderer.invoke(IPC.appUpdateGet);
    },
    checkAppUpdate: () => {
        return ipcRenderer.invoke(IPC.appUpdateCheck);
    },
    downloadAppUpdate: () => {
        return ipcRenderer.invoke(IPC.appUpdateDownload);
    },
    installAppUpdate: () => {
        return ipcRenderer.invoke(IPC.appUpdateInstall);
    },
    getTraySupport: () => {
        return ipcRenderer.invoke(IPC.traySupport);
    },
    listBrowsers: (refresh) => {
        return ipcRenderer.invoke(IPC.browsersList, refresh);
    },
    chooseDirectory: (defaultPath) => {
        return ipcRenderer.invoke(IPC.dialogChooseDir, defaultPath);
    },
    showItemInFolder: (path) => {
        return ipcRenderer.invoke(IPC.shellShowItem, path);
    },
    getDiskUsage: (section) => {
        return ipcRenderer.invoke(IPC.diskUsage, section);
    },
    getAnimeStatus: () => {
        return ipcRenderer.invoke(IPC.animeStatus);
    },
    searchAnime: (query, loaded) => {
        return ipcRenderer.invoke(IPC.animeSearch, query, loaded);
    },
    listAnimeEpisodes: (query, index, sourceId) => {
        return ipcRenderer.invoke(IPC.animeEpisodes, query, index, sourceId);
    },
    downloadAnime: (request) => {
        return ipcRenderer.invoke(IPC.animeDownload, request);
    },
    listAnimeLibrary: () => {
        return ipcRenderer.invoke(IPC.animeLibrary);
    },
    getAnimeLibraryEntry: (animeId) => {
        return ipcRenderer.invoke(IPC.animeLibraryEntry, animeId);
    },
    listAnimeHistory: () => {
        return ipcRenderer.invoke(IPC.animeHistoryList);
    },
    recordAnimeHistory: (request) => {
        return ipcRenderer.invoke(IPC.animeHistoryRecord, request);
    },
    removeAnimeHistory: (id) => {
        return ipcRenderer.invoke(IPC.animeHistoryRemove, id);
    },
    clearAnimeHistory: () => {
        return ipcRenderer.invoke(IPC.animeHistoryClear);
    },
    listAnimeJobs: () => {
        return ipcRenderer.invoke(IPC.animeJobs);
    },
    cancelAnimeJob: (episodeId) => {
        return ipcRenderer.invoke(IPC.animeCancel, episodeId);
    },
    pauseAnimeJob: (episodeId) => {
        return ipcRenderer.invoke(IPC.animePause, episodeId);
    },
    resumeAnimeJob: (episodeId) => {
        return ipcRenderer.invoke(IPC.animeResume, episodeId);
    },
    retryAnimeJob: (episodeId) => {
        return ipcRenderer.invoke(IPC.animeRetry, episodeId);
    },
    stopAnimeAutoRetry: (episodeId) => {
        return ipcRenderer.invoke(IPC.animeStopAutoRetry, episodeId);
    },
    redownloadAnimeEpisode: (episodeId) => {
        return ipcRenderer.invoke(IPC.animeRedownload, episodeId);
    },
    redownloadAnimeEpisodes: (episodeIds) => {
        return ipcRenderer.invoke(IPC.animeRedownloadMany, episodeIds);
    },
    clearFinishedAnimeJobs: () => {
        return ipcRenderer.invoke(IPC.animeClearFinished);
    },
    pauseAllAnimeJobs: () => {
        return ipcRenderer.invoke(IPC.animePauseAll);
    },
    resumeAllAnimeJobs: () => {
        return ipcRenderer.invoke(IPC.animeResumeAll);
    },
    animeQueueHeld: () => {
        return ipcRenderer.invoke(IPC.animeQueueHeld);
    },
    pauseAnimes: (animeIds) => {
        return ipcRenderer.invoke(IPC.animePauseAnimes, animeIds);
    },
    resumeAnimes: (animeIds) => {
        return ipcRenderer.invoke(IPC.animeResumeAnimes, animeIds);
    },
    cancelAnimes: (animeIds) => {
        return ipcRenderer.invoke(IPC.animeCancelAnimes, animeIds);
    },
    removeAnimeEpisode: (episodeId) => {
        return ipcRenderer.invoke(IPC.animeRemoveEpisode, episodeId);
    },
    removeAnime: (animeId) => {
        return ipcRenderer.invoke(IPC.animeRemoveAnime, animeId);
    },
    openAnimeFolder: (animeId) => {
        return ipcRenderer.invoke(IPC.animeOpenFolder, animeId);
    },
    openAnimeSeriesFolder: (animeId) => {
        return ipcRenderer.invoke(IPC.animeOpenSeriesFolder, animeId);
    },
    addAnimeToLibrary: (request) => {
        return ipcRenderer.invoke(IPC.animeAddToLibrary, request);
    },
    downloadMissingAnime: (animeIds) => {
        return ipcRenderer.invoke(IPC.animeDownloadMissing, animeIds);
    },
    renameAnimeSeries: (animeIds, name) => {
        return ipcRenderer.invoke(IPC.animeRenameSeries, animeIds, name);
    },
    setAnimeSeries: (animeId, series, season, seasonName) => {
        return ipcRenderer.invoke(IPC.animeSetSeries, animeId, series, season, seasonName);
    },
    importAnimeLibrary: () => {
        return ipcRenderer.invoke(IPC.animeImportLibrary);
    },
    checkAnimeAudio: () => {
        return ipcRenderer.invoke(IPC.animeCheckAudio);
    },
    repairAnimeEpisodes: (episodeIds) => {
        return ipcRenderer.invoke(IPC.animeRepairEpisodes, episodeIds);
    },
    migrateAnimeFolder: () => {
        return ipcRenderer.invoke(IPC.animeMigrateFolder);
    },
    saveAnimeProgress: (update) => {
        return ipcRenderer.invoke(IPC.animeProgress, update);
    },
    listAnimeSubtitles: (episodeId) => {
        return ipcRenderer.invoke(IPC.animeSubtitles, episodeId);
    },
    checkAnimeSubtitles: (episodeId) => {
        return ipcRenderer.invoke(IPC.animeSubtitlesCheck, episodeId);
    },
    importAnimeSubtitle: (episodeId) => {
        return ipcRenderer.invoke(IPC.animeSubtitleImport, episodeId);
    },
    deleteAnimeSubtitle: (episodeId, trackId) => {
        return ipcRenderer.invoke(IPC.animeSubtitleDelete, episodeId, trackId);
    },
    translateAnimeSubtitle: (request) => {
        return ipcRenderer.invoke(IPC.animeSubtitleTranslate, request);
    },
    estimateAnimeSubtitleTranslation: (request) => {
        return ipcRenderer.invoke(IPC.animeSubtitleTranslateEstimate, request);
    },
    listTranslatableEpisodes: (episodeIds) => {
        return ipcRenderer.invoke(IPC.animeSubtitleTranslatable, episodeIds);
    },
    translateAnimeSubtitles: (request) => {
        return ipcRenderer.invoke(IPC.animeSubtitleTranslateMany, request);
    },
    cancelAnimeSubtitleTranslation: (episodeId) => {
        return ipcRenderer.invoke(IPC.animeSubtitleTranslateCancel, episodeId);
    },
    generateAnimeSubtitle: (request) => {
        return ipcRenderer.invoke(IPC.animeSubtitleGenerate, request);
    },
    estimateAnimeSubtitleGeneration: (episodeId) => {
        return ipcRenderer.invoke(IPC.animeSubtitleGenerateEstimate, episodeId);
    },
    cancelAnimeSubtitleGeneration: (episodeId) => {
        return ipcRenderer.invoke(IPC.animeSubtitleGenerateCancel, episodeId);
    },
    generateAnimeSubtitles: (request) => {
        return ipcRenderer.invoke(IPC.animeSubtitleGenerateMany, request);
    },
    listGeneratableEpisodes: (episodeIds, missingSubtitleLanguage) => {
        return ipcRenderer.invoke(IPC.animeSubtitleGeneratable, episodeIds, missingSubtitleLanguage);
    },
    checkSubtitleGenerationSetup: (request) => {
        return ipcRenderer.invoke(IPC.animeSubtitleGenerateSetup, request);
    },
    resumeAnimeSubtitleGeneration: (episodeId) => {
        return ipcRenderer.invoke(IPC.animeSubtitleGenerateResume, episodeId);
    },
    retryAnimeSubtitleGeneration: (episodeId) => {
        return ipcRenderer.invoke(IPC.animeSubtitleGenerateRetry, episodeId);
    },
    dismissAnimeSubtitleGeneration: (episodeId) => {
        return ipcRenderer.invoke(IPC.animeSubtitleGenerateDismiss, episodeId);
    },
    listSubtitleJobs: () => {
        return ipcRenderer.invoke(IPC.animeSubtitleJobs);
    },
    getLlmStatus: () => {
        return ipcRenderer.invoke(IPC.llmStatus);
    },
    setLlmToken: (provider, token) => {
        return ipcRenderer.invoke(IPC.llmTokenSet, provider, token);
    },
    clearLlmToken: (provider) => {
        return ipcRenderer.invoke(IPC.llmTokenClear, provider);
    },
    openAnimeStream: (request) => {
        return ipcRenderer.invoke(IPC.animeStreamOpen, request);
    },
    closeAnimeStream: (sessionId) => {
        return ipcRenderer.invoke(IPC.animeStreamClose, sessionId);
    },
    listAnimeSchedule: (request) => {
        return ipcRenderer.invoke(IPC.animeSchedule, request);
    },
    findAnimeCover: (title) => {
        return ipcRenderer.invoke(IPC.animeCover, title);
    },
    listAnimeUpdates: () => {
        return ipcRenderer.invoke(IPC.animeUpdates);
    },
    clearAnimeUpdates: () => {
        return ipcRenderer.invoke(IPC.animeUpdatesClear);
    },
    checkNewAnimeEpisodes: (animeId) => {
        return ipcRenderer.invoke(IPC.animeCheckNew, animeId);
    },
    setAnimeAiring: (animeId, override) => {
        return ipcRenderer.invoke(IPC.animeSetAiring, animeId, override);
    },
    getAnimeCheckState: () => {
        return ipcRenderer.invoke(IPC.animeCheckState);
    },
    onSubtitleGenerationUpdate: (listener) => {
        return subscribe<SubtitleGenerationJob>(IPC.eventSubtitleGeneration, listener);
    },
    onSubtitleTranslationUpdate: (listener) => {
        return subscribe<SubtitleTranslationJob>(IPC.eventSubtitleTranslation, listener);
    },
    onAnimeJobUpdate: (listener) => {
        return subscribe<AnimeJob>(IPC.eventAnimeJob, listener);
    },
    onAnimeJobsUpdate: (listener) => {
        return subscribe<AnimeJob[]>(IPC.eventAnimeJobs, listener);
    },
    onAnimeQueueHeld: (listener) => {
        return subscribe<boolean>(IPC.eventAnimeQueueHeld, listener);
    },
    onAnimeLibraryChanged: (listener) => {
        return subscribe<undefined>(IPC.eventAnimeLibrary, () => {
            listener();
        });
    },
    onAnimeLibraryEntryChanged: (listener) => {
        return subscribe<number>(IPC.eventAnimeLibraryEntry, listener);
    },
    onAnimeMigrationProgress: (listener) => {
        return subscribe<AnimeMigrationProgress>(IPC.eventAnimeMigration, listener);
    },
    onAnimeCoverUpdate: (listener) => {
        return subscribe<AnimeCoverUpdate>(IPC.eventAnimeCover, listener);
    },
    onAnimeNewEpisodes: (listener) => {
        return subscribe<AnimeNewEpisodes>(IPC.eventAnimeNewEpisodes, listener);
    },
    onAnimeAutoTranslateOff: (listener) => {
        return subscribe<AutoTranslateOffReason>(IPC.eventAnimeAutoTranslateOff, listener);
    },
    onAnimeCheckState: (listener) => {
        return subscribe<AnimeCheckState>(IPC.eventAnimeCheckState, listener);
    },
    onJobUpdate: (listener) => {
        return subscribe<DownloadJob>(IPC.eventJobUpdate, listener);
    },
    onJobRemoved: (listener) => {
        return subscribe<string>(IPC.eventJobRemoved, listener);
    },
    onAppUpdateState: (listener) => {
        return subscribe<AppUpdateState>(IPC.eventAppUpdateState, listener);
    },
    onHistoryChanged: (listener) => {
        return subscribe<undefined>(IPC.eventHistoryChanged, () => {
            listener();
        });
    }
};

contextBridge.exposeInMainWorld('api', api);
