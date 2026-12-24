import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, rmdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { IPC } from '@shared/constants';
import type { LlmTokenSlot } from '@shared/llm';
import { resolveLanguage } from '@shared/i18n/core';
import { hasChapterFile, isMangaSupported } from '@shared/manga';
import { mangaTranslationTargetOf } from '@shared/subtitleTarget';
import { mangaModelOf } from '@shared/translationModel';
import type { Settings, SiteBrowser } from '@shared/types';
import type { MangaHandlerDependencies } from './ipc/registerMangaHandlers';
import { isInsideDirectory, pathKey } from './services/animeFiles';
import { createLlmAccess } from './services/llmAccess';
import type { LlmFetch } from './services/llmProviders';
import { createModelLoader } from './services/manga/mangaModels';
import { MangaStudio, type OpenStudioWindow } from './services/manga/mangaStudio';
import { MangaTranslationQueue } from './services/manga/mangaTranslationQueue';
import { MangaTranslations } from './services/manga/mangaTranslations';
import { MangaTranslationStore } from './services/manga/mangaTranslationStore';
import { MangaTranslationWork } from './services/manga/mangaTranslationWork';
import { MangaTranslator, pageHash } from './services/manga/mangaTranslator';
import { MangaChapterDownloader } from './services/manga/mangaChapterDownloader';
import { MangaDb } from './services/manga/mangaDb';
import { MangaDownloadQueue } from './services/manga/mangaDownloadQueue';
import { importMangaLibrary } from './services/manga/mangaLibraryImport';
import { scanMangaLibraryFolder, type MangaScanFileSystem } from './services/manga/mangaLibraryScan';
import { defaultMangaMetadataFiles, MANGA_METADATA_FILE, refreshMangaMetadataFor, type MangaMetadataFiles } from './services/manga/mangaMetadata';
import { migrateMangaFolder, renameMangaFolder, type MangaMigrationFileSystem } from './services/manga/mangaMigration';
import { MangaUpdateChecker } from './services/manga/mangaUpdateChecker';
import { COMIC_INFO_FILE, DEFAULT_MANGA_FOLDER, isCompletePage, mangaDirectory, pathFor } from './services/manga/mangaFiles';
import { createImageFetcher } from './services/manga/mangaImages';
import { LocalPages } from './services/manga/localPages';
import { MangaCovers } from './services/manga/mangaCovers';
import { CoverChain, fallbackProviders } from './services/covers/coverChain';
import { MangaIcons } from './services/manga/mangaIcons';
import { createMangaProtocolHandler } from './services/manga/mangaPageProtocol';
import { MangaReader } from './services/manga/mangaReader';
import { MangaRepair } from './services/manga/mangaRepair';
import { MangaService } from './services/manga/mangaService';
import { SuwayomiClient } from './services/manga/suwayomiClient';
import { CloudflareMonitor } from './services/tools/cloudflareMonitor';
import { FlareSolverrDocker, FlareSolverrDockerError, type FlareSolverrDockerDependencies } from './services/tools/flaresolverrDocker';
import { SUWAYOMI_SELECTED_FILE, suwayomiSpec } from './services/tools/suwayomiRelease';
import { MangaToolUpdates } from './services/manga/mangaToolUpdates';
import { readSelectedFlareSolverr } from './services/tools/flaresolverrUpdate';
import { createStorageFallbackAdapters, type StorageManager } from './services/storage/storageManager';
import { FileStateCache, type FileStateRecord } from './services/storage/fileStateCache';
import { SuwayomiServer, type SuwayomiServerDependencies } from './services/tools/suwayomiServer';
import { ToolInstaller, type ToolInstallerDependencies } from './services/tools/toolInstaller';

export interface MangaRuntimeOptions {
    platform: NodeJS.Platform;
    arch: string;
    dataDir: string;
    defaultDownloadDir: string;
    getSettings: () => Settings;
    send: (channel: string, payload?: unknown) => void;
    openFolder: (path: string) => void;
    checkTimes?: { firstMs: number; everyMs: number };
    openSite?: (url: string, browser: SiteBrowser) => void;
    chooseLibraryFolder?: (startAt: string) => Promise<string | null>;
    chooseMigrationFolder?: (startAt: string) => Promise<string | null>;
    saveMangaDirectory?: (directory: string) => void;
    migrationFiles?: MangaMigrationFileSystem;
    metadataFiles?: MangaMetadataFiles;
    scanFiles?: MangaScanFileSystem;
    externalBaseUrl?: string | null;
    coverFallbackUrl?: string;
    systemLocale?: string;
    getLlmToken?: (slot: LlmTokenSlot) => string | null;
    llmFetch?: LlmFetch;
    openStudioWindow?: OpenStudioWindow;
    bubbleDetectorPath?: string;
    drawingRestorerPath?: string;
    onDiagnostic?: (message: string) => void;
    toolDependencies?: Partial<ToolInstallerDependencies>;
    serverDependencies?: Partial<SuwayomiServerDependencies>;
    helperDependencies?: FlareSolverrDockerDependencies;
    storage?: StorageManager;
    fetchImpl?: typeof fetch;
}

export interface MangaRuntime {
    service: MangaService;
    queue: MangaDownloadQueue;
    db: MangaDb;
    handlers: MangaHandlerDependencies;
    checker: MangaUpdateChecker;
    updates: MangaToolUpdates;
    pageHandler: (request: Request) => Promise<Response>;
    solverUrl: () => Promise<string>;
    prepare: () => void;
    invalidateFileStates: () => void;
    hasProcessesToEnd: () => boolean;
    shutdown: () => Promise<void>;
}

function pathSize(path: string): number | null {
    try {
        const stats = statSync(path);
        if (stats.isFile()) {
            return stats.size;
        }
        if (stats.isDirectory()) {
            return readdirSync(path, { withFileTypes: true }).reduce((total, entry) => {
                if (!entry.isFile()) {
                    return total;
                }
                const entrySize = pathSize(join(path, entry.name));
                return total + (entrySize ?? 0);
            }, 0);
        }
        return null;
    } catch {
        return null;
    }
}

function removeChapterPath(path: string): void {
    let stats;
    try {
        stats = statSync(path);
    } catch {
        return;
    }
    const isArchive = stats.isFile() && path.toLowerCase().endsWith('.cbz');
    const isOwnFolder = stats.isDirectory() && existsSync(join(path, COMIC_INFO_FILE));
    if (isArchive || isOwnFolder) {
        rmSync(path, { recursive: true, force: true });
        try {
            const parent = dirname(path);
            const remaining = readdirSync(parent);
            if (remaining.length === 0) {
                rmdirSync(parent);
                return;
            }
            if (remaining.length === 1 && remaining[0] === MANGA_METADATA_FILE) {
                rmSync(join(parent, MANGA_METADATA_FILE), { force: true });
                rmdirSync(parent);
            }
        } catch {
            return;
        }
    }
}

function isRealPathInside(child: string, parent: string, platform: NodeJS.Platform): boolean {
    if (!isInsideDirectory(child, parent, platform)) {
        return false;
    }
    try {
        const realParent = realpathSync(parent);
        const realChild = realpathSync(child);
        return isInsideDirectory(realChild, realParent, platform);
    } catch {
        return false;
    }
}

function removeMetadataIfRegularFile(metadataPath: string): void {
    try {
        const stats = lstatSync(metadataPath);
        if (stats.isFile() && !stats.isSymbolicLink()) {
            rmSync(metadataPath, { force: true });
        }
    } catch {
        return;
    }
}

function countCompletePages(workDirectory: string): number {
    try {
        return readdirSync(workDirectory).filter(isCompletePage).length;
    } catch {
        return 0;
    }
}

export function forgetSelectedServer(toolsDirectory: string, remove: (path: string) => void = (path) => {
    rmSync(path, { force: true });
}): void {
    [SUWAYOMI_SELECTED_FILE, `${SUWAYOMI_SELECTED_FILE}.part`].forEach((name) => {
        try {
            remove(join(toolsDirectory, name));
        } catch {
            return;
        }
    });
}

export function createMangaRuntime(options: MangaRuntimeOptions): MangaRuntime | null {
    const external = options.externalBaseUrl ?? null;
    if (!isMangaSupported(options.platform, options.arch) && external === null) {
        return null;
    }
    const root = join(options.dataDir, 'manga');
    forgetSelectedServer(join(root, 'tools'));
    const flaresolverrFile = join(root, 'tools', 'flaresolverr-selected.json');
    const spec = suwayomiSpec(options.platform, options.arch);
    const db = new MangaDb(join(root, 'manga.db'));
    db.failInterrupted();
    const fileStateCache = new FileStateCache(options.storage, existsSync);
    const invalidateMangaFileStates = (mangaId: number): void => {
        db.chaptersOf(mangaId).forEach((chapter) => {
            fileStateCache.invalidate(chapter.id);
        });
    };
    const backfillChapterLocations = (): void => {
        const storage = options.storage;
        if (storage === undefined) {
            return;
        }
        const updates = db.chapterLocationsWithoutVolume().flatMap((row) => {
            if (row.filePath === null) {
                return [];
            }
            const location = storage.locationOfPath(row.filePath);
            return location === null ? [] : [{ chapterId: row.chapterId, volumeId: location.volumeId, relativePath: location.relativePath }];
        });
        db.setChapterLocations(updates);
    };
    const recordChapterLocation = (chapterId: number, filePath: string): void => {
        const storage = options.storage;
        if (storage === undefined) {
            return;
        }
        const location = storage.locationOfPath(filePath);
        if (location !== null) {
            db.setChapterLocations([{ chapterId, volumeId: location.volumeId, relativePath: location.relativePath }]);
        }
    };
    backfillChapterLocations();
    const isOfflinePath = (path: string): boolean => {
        return options.storage?.isPathOnOfflineVolume(path) ?? false;
    };
    const canWriteMangaPath = (path: string): boolean => {
        return !isOfflinePath(path);
    };
    const baseDirectory = (): string => {
        if (options.storage !== undefined) {
            return options.storage.defaultDirectory();
        }
        const configured = options.getSettings().mangaDirectory;
        return configured.length > 0 ? configured : join(options.defaultDownloadDir, DEFAULT_MANGA_FOLDER);
    };
    const configuredBaseDirectory = (): string => {
        const configured = options.getSettings().mangaDirectory;
        return configured.length > 0 ? configured : join(options.defaultDownloadDir, DEFAULT_MANGA_FOLDER);
    };
    const installer = new ToolInstaller({
        rootDirectory: join(root, 'tools'),
        onState: (state) => {
            options.send(IPC.eventMangaTool, state);
        },
        ...options.toolDependencies
    });
    const helper =
        isMangaSupported(options.platform, options.arch) && external === null
            ? new FlareSolverrDocker({
                  onState: (state) => {
                      options.send(IPC.eventMangaTool, state);
                  },
                  version: readSelectedFlareSolverr(flaresolverrFile) ?? undefined,
                  ...options.helperDependencies
              })
            : null;
    const externalHelper = (): string => {
        return options.getSettings().mangaFlaresolverrUrl;
    };
    let closed = false;
    const solverUrl = async (): Promise<string> => {
        if (closed) {
            throw new FlareSolverrDockerError('DISABLED', 'The app is closing');
        }
        const own = externalHelper();
        if (own.length > 0) {
            return own;
        }
        if (helper === null || !options.getSettings().mangaFlaresolverrEnabled) {
            throw new FlareSolverrDockerError('DISABLED', 'FlareSolverr is not installed in the global settings');
        }
        return helper.ensureResponding();
    };
    const monitor =
        helper === null
            ? null
            : new CloudflareMonitor({
                  target: () => {
                      const own = externalHelper();
                      return own.length > 0 ? Promise.resolve(own) : helper.ensureRunning();
                  },
                  onChange: (active) => {
                      options.send(IPC.eventMangaCloudflare, active);
                  }
              });
    const helperUrl = async (): Promise<string | null> => {
        if (helper === null || monitor === null) {
            return null;
        }
        if (externalHelper().length === 0 && !options.getSettings().mangaFlaresolverrEnabled) {
            return null;
        }
        if (externalHelper().length === 0) {
            if (!helper.isReady) {
                return null;
            }
            await helper.ensureRunning();
        }
        return monitor.start();
    };
    const server = new SuwayomiServer({
        spec: spec ?? suwayomiSpec('linux', 'x64')!,
        installDirectory: spec === null ? '' : installer.directoryOf(spec),
        dataDirectory: join(root, 'server'),
        platform: options.platform,
        onStatus: (status) => {
            options.send(IPC.eventMangaServer, status);
        },
        helperUrl,
        ...options.serverDependencies
    });
    const holder: { service: MangaService | null } = { service: null };
    const baseUrl = (): Promise<string> => {
        return holder.service!.requireServer();
    };
    const client = new SuwayomiClient({ baseUrl, fetchImpl: options.fetchImpl });
    const service = new MangaService({
        spec,
        helper,
        externalHelper,
        helperEnabled: () => {
            return options.getSettings().mangaFlaresolverrEnabled;
        },
        helperUrl,
        tool: installer,
        server,
        client: () => {
            return client;
        },
        externalBaseUrl: external
    });
    holder.service = service;
    const downloader = new MangaChapterDownloader({
        pages: (chapterRemoteId) => {
            return service.pagesOf(chapterRemoteId);
        },
        fetchImage: createImageFetcher({ baseUrl, fetchImpl: options.fetchImpl })
    });
    const send = options.send;
    const notifyLibraryChanged = (): void => {
        send(IPC.eventMangaLibrary);
    };
    const notifyLibraryEntryChanged = (mangaId: number): void => {
        send(IPC.eventMangaLibraryEntry, mangaId);
    };
    const notifyTranslationsChanged = (): void => {
        send(IPC.eventMangaTranslationsChanged);
    };
    const isOfflineChapter = (chapterId: number): boolean => {
        const chapter = db.getChapter(chapterId);
        if (chapter === null || chapter.filePath === null) {
            return false;
        }
        if (options.storage === undefined) {
            return false;
        }
        const stored = db.getChapterLocation(chapterId);
        return (
            options.storage.resolveFilePath(
                { volumeId: stored?.volumeId ?? null, relativePath: stored?.relativePath ?? null, filePath: chapter.filePath }
            ).state === 'offline'
        );
    };
    const refreshMetadata = (mangaId: number): void => {
        const manga = db.getLibraryManga(mangaId);
        if (manga === null) {
            return;
        }
        const storage = options.storage;
        const locations =
            storage === undefined
                ? null
                : new Map(
                      db.chapterLocationsOfManga(mangaId).map((location) => {
                          return [location.chapterId, location];
                      })
                  );
        const onlineChapters = manga.chapters.filter((chapter) => {
            if (!hasChapterFile(chapter.status) || chapter.filePath === null) {
                return true;
            }
            if (locations !== null && storage !== undefined) {
                const location = locations.get(chapter.id);
                const offlineByLocation =
                    location !== undefined &&
                    storage.resolveFilePath({
                        filePath: location.filePath,
                        volumeId: location.volumeId,
                        relativePath: location.relativePath
                    }).state === 'offline';
                if (offlineByLocation) {
                    return false;
                }
            }
            return !isOfflinePath(chapter.filePath);
        });
        const hasOnlineFile = onlineChapters.some((chapter) => {
            return hasChapterFile(chapter.status) && chapter.filePath !== null;
        });
        if (!hasOnlineFile) {
            return;
        }
        refreshMangaMetadataFor({ ...manga, chapters: onlineChapters }, options.metadataFiles ?? defaultMangaMetadataFiles, options.platform);
    };
    const queue = new MangaDownloadQueue({
        db,
        download: (downloadOptions) => {
            return downloader.download(downloadOptions);
        },
        getSettings: () => {
            const settings = options.getSettings();
            return { mangaDirectory: settings.mangaDirectory, mangaFormat: settings.mangaFormat };
        },
        defaultDownloadDir: options.defaultDownloadDir,
        platform: options.platform,
        ensureDirectory: (path) => {
            mkdirSync(path, { recursive: true });
        },
        pathExists: existsSync,
        removePath: (path) => {
            rmSync(path, { recursive: true, force: true });
        },
        countCompletePages,
        onJobUpdate: (job) => {
            send(IPC.eventMangaJob, job);
        },
        onJobsUpdate: (jobs) => {
            send(IPC.eventMangaJobs, jobs);
        },
        onLibraryChanged: notifyLibraryChanged,
        onLibraryEntryChanged: notifyLibraryEntryChanged,
        onChapterDownloaded: (mangaId) => {
            invalidateMangaFileStates(mangaId);
            refreshMetadata(mangaId);
        },
        onHeldChange: (held) => {
            send(IPC.eventMangaQueueHeld, held);
        },
        baseDirectory,
        canWriteTo: canWriteMangaPath,
        isVolumeOffline: isOfflinePath,
        isChapterOffline: isOfflineChapter,
        ...createStorageFallbackAdapters(options.storage),
        resolveLocation: (filePath) => {
            return options.storage?.locationOfPath(filePath) ?? null;
        },
        onChapterLocationSaved: recordChapterLocation
    });
    queue.restore();
    const localPages = new LocalPages();
    const icons = new MangaIcons({
        directory: join(root, 'icons'),
        baseUrl: () => {
            return service.baseUrl;
        },
        fetchImpl: options.fetchImpl
    });
    const covers = new MangaCovers({
        directory: join(root, 'covers'),
        db,
        baseUrl: () => {
            return service.baseUrl;
        },
        fetchImpl: options.fetchImpl,
        fallback: new CoverChain('manga', fallbackProviders('manga', { baseUrl: options.coverFallbackUrl, fetchFn: options.fetchImpl }))
    });
    const fileOf = (chapterId: number): string | null => {
        const chapter = db.getChapter(chapterId);
        if (chapter === null || !hasChapterFile(chapter.status) || chapter.filePath === null) {
            return null;
        }
        if (options.storage !== undefined) {
            const stored = db.getChapterLocation(chapterId);
            const resolved = options.storage.resolveFilePath(
                { volumeId: stored?.volumeId ?? null, relativePath: stored?.relativePath ?? null, filePath: chapter.filePath }
            );
            return resolved.state === 'offline' ? null : resolved.path;
        }
        return chapter.filePath;
    };
    const reader = new MangaReader({
        fileOf,
        incompletePageCount: (chapterId) => {
            const chapter = db.getChapter(chapterId);
            return chapter?.status === 'incomplete' ? chapter.pageCount : null;
        },
        localPages,
        remotePages: (chapterRemoteId) => {
            return service.pagesOf(chapterRemoteId);
        }
    });
    const repair = new MangaRepair({
        db,
        repair: (repairOptions, signal) => {
            return downloader.repair(repairOptions, signal);
        },
        pathExists: (path) => {
            return !isOfflinePath(path) && existsSync(path);
        },
        onLibraryEntryChanged: notifyLibraryEntryChanged,
        onChapterRepaired: (mangaId) => {
            invalidateMangaFileStates(mangaId);
            refreshMetadata(mangaId);
        },
        resolveLocation: (filePath) => {
            return options.storage?.locationOfPath(filePath) ?? null;
        }
    });
    const updates = new MangaToolUpdates({
        flaresolverrFile,
        helper: () => {
            return helper !== null && externalHelper().length === 0 && options.getSettings().mangaFlaresolverrEnabled ? helper : null;
        },
        helperChanged: () => {
            return service.applyHelper();
        },
        fetchImpl: options.fetchImpl
    });
    const llm = createLlmAccess({
        getModel: () => {
            return mangaModelOf(options.getSettings());
        },
        getToken: options.getLlmToken,
        fetchImpl: options.llmFetch
    });
    const translationStore = new MangaTranslationStore(new MangaTranslationWork(join(root, 'translations')));
    const modelInstaller = new ToolInstaller({
        rootDirectory: join(root, 'tools'),
        onState: (state) => {
            translationQueue.showDownload(state.status === 'downloading' ? state.percent : null);
        },
        ...options.toolDependencies
    });
    const studio = new MangaStudio({
        openWindow: options.openStudioWindow ?? (() => {
            return Promise.reject(new Error('The page editor is not available'));
        }),
        loadDetector: createModelLoader('detector', { installer: modelInstaller, customPath: options.bubbleDetectorPath }),
        loadRestorer: createModelLoader('restorer', { installer: modelInstaller, customPath: options.drawingRestorerPath })
    });
    const translator = new MangaTranslator({
        sourceOf: (chapterId) => {
            const path = fileOf(chapterId);
            const chapter = db.getChapter(chapterId);
            const manga = chapter === null ? null : db.getManga(chapter.mangaId);
            if (path === null || chapter === null || manga === null || !existsSync(path)) {
                return null;
            }
            return { path, pageCount: chapter.status === 'incomplete' ? chapter.pageCount : null, manga };
        },
        localPages,
        store: translationStore,
        studio,
        llm,
        overArt: () => {
            return options.getSettings().mangaTranslateOverArt;
        },
        onPageSaved: (translation) => {
            send(IPC.eventMangaTranslation, translation);
        }
    });
    const translationQueue = new MangaTranslationQueue({
        translate: (request, onProgress, signal) => {
            return translator.translate(request, onProgress, signal);
        },
        onJobUpdate: (job) => {
            send(IPC.eventMangaTranslationJob, job);
            if (job.status === 'error') {
                options.onDiagnostic?.(`The translation of the manga chapter ${String(job.chapterId)} stopped after ${String(job.pagesDone)} of ${String(job.pageCount)} pages: ${job.reason ?? 'unknown'}`);
            }
        },
        onIdle: () => {
            studio.close();
        }
    });
    const translations = new MangaTranslations({
        queue: translationQueue,
        store: translationStore,
        llm,
        chapters: () => {
            const storage = options.storage;
            const locations = storage === undefined ? null : new Map(
                db.chapterLocations().map((location) => {
                    return [location.chapterId, location];
                })
            );
            const statuses = storage?.snapshotStatuses();
            return db.list().flatMap((manga) => {
                return manga.chapters.flatMap((chapter) => {
                    if (!hasChapterFile(chapter.status) || chapter.filePath === null) {
                        return [];
                    }
                    if (storage !== undefined) {
                        const stored = locations?.get(chapter.id) ?? null;
                        const resolved = storage.resolveFilePath(
                            { volumeId: stored?.volumeId ?? null, relativePath: stored?.relativePath ?? null, filePath: chapter.filePath },
                            statuses
                        );
                        if (resolved.state === 'offline' || resolved.path === null) {
                            return [];
                        }
                        return [{ id: chapter.id, path: resolved.path }];
                    }
                    return [{ id: chapter.id, path: chapter.filePath }];
                });
            });
        },
        fileOf,
        pathExists: existsSync,
        hashOf: async (chapter, index) => {
            try {
                return pageHash(await localPages.read(chapter.path, index));
            } catch {
                return null;
            }
        },
        isKnown: (chapterId) => {
            return db.getChapter(chapterId) !== null;
        },
        isOffline: isOfflineChapter,
        language: () => {
            const settings = options.getSettings();
            return mangaTranslationTargetOf(settings, resolveLanguage(settings.language, options.systemLocale));
        }
    });
    const handlers: MangaHandlerDependencies = {
        translations,
        service,
        updates,
        covers,
        icons,
        checkNewChapters: (mangaId) => {
            return mangaId === null ? checker.checkNow('manual') : checker.checkManga(mangaId);
        },
        checkState: () => {
            return checker.state();
        },
        queue,
        db,
        reader,
        repair,
        removeChapterFiles: (paths) => {
            paths.forEach(removeChapterPath);
        },
        folderOf: (mangaId) => {
            const manga = db.getLibraryManga(mangaId);
            if (manga === null) {
                return null;
            }
            const downloaded = manga.chapters.find((chapter) => {
                return hasChapterFile(chapter.status) && chapter.filePath !== null && !isOfflineChapter(chapter.id) && !isOfflinePath(chapter.filePath);
            });
            if (downloaded?.filePath != null) {
                return pathFor(options.platform).dirname(downloaded.filePath);
            }
            const hasOfflineOnly = manga.chapters.some((chapter) => {
                return hasChapterFile(chapter.status) && chapter.filePath !== null && (isOfflineChapter(chapter.id) || isOfflinePath(chapter.filePath));
            });
            return hasOfflineOnly ? null : mangaDirectory(baseDirectory(), manga.title, options.platform);
        },
        openFolder: options.openFolder,
        openSite: (url) => {
            options.openSite?.(url, options.getSettings().mangaSiteBrowser);
        },
        migrateFolder: async () => {
            const currentDirectory = configuredBaseDirectory();
            const chosen = await (options.chooseMigrationFolder?.(currentDirectory) ?? Promise.resolve(null));
            if (chosen === null) {
                return { ok: false, reason: 'cancelled' };
            }
            if (options.storage?.overlapsNonPrimaryVolume(chosen) === true) {
                return { ok: false, reason: 'conflict' };
            }
            const outcome = await migrateMangaFolder({
                db,
                files: options.migrationFiles,
                shouldInclude: (chapter) => {
                    if (chapter.filePath === null) {
                        return false;
                    }
                    if (isOfflineChapter(chapter.id) || isOfflinePath(chapter.filePath)) {
                        return false;
                    }
                    if (options.storage === undefined) {
                        return true;
                    }
                    const stored = db.getChapterLocation(chapter.id);
                    if (stored?.volumeId !== null && stored?.volumeId !== undefined) {
                        const currentOwner = options.storage.volumeContaining(currentDirectory);
                        if (currentOwner !== null && stored.volumeId !== currentOwner.id) {
                            return false;
                        }
                    }
                    return isInsideDirectory(chapter.filePath, currentDirectory, options.platform);
                },
                platform: options.platform,
                currentDirectory,
                newDirectory: chosen,
                saveDirectory: (directory) => {
                    options.saveMangaDirectory?.(directory);
                },
                onProgress: (progress) => {
                    send(IPC.eventMangaMigration, progress);
                }
            });
            if (outcome.ok) {
                const storage = options.storage;
                if (storage !== undefined) {
                    const updated = db.chapterLocations().flatMap((row) => {
                        if (row.filePath === null || !isInsideDirectory(row.filePath, chosen, options.platform)) {
                            return [];
                        }
                        const location = storage.locationOfPath(row.filePath);
                        return location === null ? [] : [{ chapterId: row.chapterId, volumeId: location.volumeId, relativePath: location.relativePath }];
                    });
                    db.setChapterLocations(updated);
                }
                db.list().forEach((manga) => {
                    const onlineChapters = manga.chapters.filter((chapter) => {
                        return (
                            hasChapterFile(chapter.status) &&
                            chapter.filePath !== null &&
                            !isOfflineChapter(chapter.id) &&
                            !isOfflinePath(chapter.filePath) &&
                            isInsideDirectory(chapter.filePath, chosen, options.platform)
                        );
                    });
                    if (onlineChapters.length > 0) {
                        refreshMangaMetadataFor({ ...manga, chapters: onlineChapters }, options.metadataFiles ?? defaultMangaMetadataFiles, options.platform);
                    }
                });
            }
            return outcome.ok ? { ...outcome, destination: chosen } : outcome;
        },
        importLibrary: async () => {
            const initialBase = baseDirectory();
            const chosen = await (options.chooseLibraryFolder?.(initialBase) ?? Promise.resolve(null));
            if (chosen === null) {
                return { ok: false, reason: 'cancelled' };
            }
            const currentBase = baseDirectory();
            const allowed =
                options.storage !== undefined
                    ? options.storage.isInsideAnyOnlineVolume(chosen, options.scanFiles === undefined)
                    : options.scanFiles === undefined
                      ? isRealPathInside(chosen, currentBase, options.platform)
                      : isInsideDirectory(chosen, currentBase, options.platform);
            if (!allowed) {
                return { ok: false, reason: 'outside', folder: currentBase };
            }
            const scan = await scanMangaLibraryFolder(chosen, options.scanFiles, options.platform);
            const summary = importMangaLibrary(db, scan, {
                pathSize,
                isVolumeOffline: isOfflinePath,
                isChapterOffline: isOfflineChapter,
                onMangaSaved: (mangaId) => {
                    db.chaptersOf(mangaId).forEach((chapter) => {
                        if (hasChapterFile(chapter.status) && chapter.filePath !== null) {
                            recordChapterLocation(chapter.id, chapter.filePath);
                        }
                    });
                    refreshMetadata(mangaId);
                }
            });
            await translations.relink();
            return { ok: true, ...summary };
        },
        isFileOffline: isOfflinePath,
        isChapterOffline: isOfflineChapter,
        resolveChapterState: (chapter) => {
            if (!hasChapterFile(chapter.status)) {
                return { fileMissing: false, volumeOffline: false };
            }
            const stored = options.storage === undefined ? null : db.getChapterLocation(chapter.id);
            return fileStateCache.resolve({
                id: chapter.id,
                filePath: chapter.filePath,
                volumeId: stored?.volumeId ?? null,
                relativePath: stored?.relativePath ?? null
            });
        },
        resolveLibraryChapterStates: (library) => {
            const locations = options.storage === undefined ? null : new Map(
                db.chapterLocations().map((location) => {
                    return [location.chapterId, location];
                })
            );
            const records: FileStateRecord[] = [];
            library.forEach((manga) => {
                manga.chapters.forEach((chapter) => {
                    if (!hasChapterFile(chapter.status)) {
                        return;
                    }
                    const stored = locations?.get(chapter.id) ?? null;
                    records.push({
                        id: chapter.id,
                        filePath: chapter.filePath,
                        volumeId: stored?.volumeId ?? null,
                        relativePath: stored?.relativePath ?? null
                    });
                });
            });
            return fileStateCache.resolveMany(records);
        },
        resolveMangaChapterStates: (manga) => {
            const locations = options.storage === undefined ? null : new Map(
                db.chapterLocationsOfManga(manga.id).map((location) => {
                    return [location.chapterId, location];
                })
            );
            const records: FileStateRecord[] = [];
            manga.chapters.forEach((chapter) => {
                if (!hasChapterFile(chapter.status)) {
                    return;
                }
                const stored = locations?.get(chapter.id) ?? null;
                records.push({
                    id: chapter.id,
                    filePath: chapter.filePath,
                    volumeId: stored?.volumeId ?? null,
                    relativePath: stored?.relativePath ?? null
                });
            });
            return fileStateCache.resolveMany(records);
        },
        invalidateFileStates: (chapterIds) => {
            if (chapterIds === undefined) {
                fileStateCache.invalidateAll();
                return;
            }
            chapterIds.forEach((chapterId) => {
                fileStateCache.invalidate(chapterId);
            });
        },
        refreshMetadata,
        cleanupStaleMetadata: (folders) => {
            if (folders.length === 0) {
                return;
            }
            const activeFolders = new Set<string>();
            const pathApi = pathFor(options.platform);
            db.list().forEach((manga) => {
                manga.chapters.forEach((chapter) => {
                    if (hasChapterFile(chapter.status) && chapter.filePath !== null) {
                        activeFolders.add(pathKey(pathApi.dirname(chapter.filePath), options.platform));
                    }
                });
            });
            new Set(folders).forEach((folder) => {
                if (activeFolders.has(pathKey(folder, options.platform)) || isOfflinePath(folder)) {
                    return;
                }
                removeMetadataIfRegularFile(join(folder, MANGA_METADATA_FILE));
                try {
                    if (readdirSync(folder).length === 0) {
                        rmdirSync(folder);
                    }
                } catch {
                    return;
                }
            });
        },
        renameFolder: (manga, title) => {
            const downloadedChapters = manga.chapters.filter((chapter) => {
                return hasChapterFile(chapter.status) && chapter.filePath !== null;
            });
            const hasOffline = downloadedChapters.some((chapter) => {
                return chapter.filePath !== null && (isOfflinePath(chapter.filePath) || isOfflineChapter(chapter.id));
            });
            if (hasOffline) {
                return Promise.resolve({ ok: false, reason: 'failed' });
            }
            const pathApi = pathFor(options.platform);
            const distinctFolders = new Set(
                downloadedChapters.map((chapter) => {
                    return pathKey(pathApi.dirname(chapter.filePath as string), options.platform);
                })
            );
            if (distinctFolders.size > 1) {
                return Promise.resolve({ ok: false, reason: 'failed' });
            }
            const downloaded = downloadedChapters[0];
            const currentFolder = downloaded?.filePath != null ? pathApi.dirname(downloaded.filePath) : mangaDirectory(baseDirectory(), manga.title, options.platform);
            const currentFolderKey = pathKey(currentFolder, options.platform);
            const sharesCurrentFolder = db.list().some((other) => {
                if (other.id === manga.id) {
                    return false;
                }
                return other.chapters.some((chapter) => {
                    return hasChapterFile(chapter.status) && chapter.filePath !== null && pathKey(pathApi.dirname(chapter.filePath), options.platform) === currentFolderKey;
                });
            });
            if (sharesCurrentFolder) {
                return Promise.resolve({ ok: false, reason: 'conflict' });
            }
            const parentDirectory = pathApi.dirname(currentFolder);
            return renameMangaFolder({
                db,
                files: options.migrationFiles,
                platform: options.platform,
                manga,
                currentFolder,
                newFolder: mangaDirectory(parentDirectory, title, options.platform)
            }).then((outcome) => {
                if (outcome.ok) {
                    db.chaptersOf(manga.id).forEach((chapter) => {
                        if (hasChapterFile(chapter.status) && chapter.filePath !== null) {
                            recordChapterLocation(chapter.id, chapter.filePath);
                        }
                    });
                }
                return outcome;
            });
        },
        onLibraryChanged: notifyLibraryChanged,
        onLibraryEntryChanged: notifyLibraryEntryChanged,
        onTranslationsChanged: notifyTranslationsChanged
    };
    const checker = new MangaUpdateChecker({
        db,
        fetchManga: async (remoteId) => {
            const result = await service.details(remoteId);
            if (!result.ok) {
                throw new Error(result.error.message);
            }
            return result.value;
        },
        installedSourceIds: async () => {
            const sources = await service.sources();
            return sources.ok
                ? new Set(
                      sources.value.map((source) => {
                          return source.id;
                      })
                  )
                : null;
        },
        isEnabled: () => {
            return options.getSettings().mangaCheckNewChapters;
        },
        firstDelayMs: options.checkTimes?.firstMs,
        intervalMs: options.checkTimes?.everyMs,
        autoDownload: () => {
            return options.getSettings().mangaAutoDownloadNew;
        },
        download: (mangaId, chapterRemoteIds) => {
            queue.downloadChapters(mangaId, chapterRemoteIds);
        },
        onNewChapters: (news) => {
            send(IPC.eventMangaNewChapters, news);
        },
        onLibraryChanged: notifyLibraryChanged,
        onProgress: (state) => {
            send(IPC.eventMangaCheckState, state);
        }
    });
    return {
        service,
        queue,
        db,
        handlers,
        checker,
        updates,
        solverUrl,
        pageHandler: createMangaProtocolHandler(
            {
                fileOf,
                read: (path, index) => {
                    return localPages.read(path, index);
                }
            },
            {
                fileOf: (mangaId) => {
                    return covers.fileOf(mangaId);
                },
                read: (path) => {
                    return covers.read(path);
                }
            },
            {
                fileOf: (key) => {
                    return icons.fileOf(key);
                },
                read: (path) => {
                    return icons.read(path);
                }
            },
            {
                read: ({ chapterId, language, index }) => {
                    const path = fileOf(chapterId);
                    return path === null ? Promise.reject(new Error('The chapter has no file')) : translationStore.overlay({ id: chapterId, path, language }, index);
                }
            }
        ),
        hasProcessesToEnd: () => {
            return service.hasProcessesToEnd;
        },
        prepare: () => {
            void service.install().then(() => {
                if (spec !== null && installer.isReady(spec)) {
                    installer.removeOthers(spec);
                    if (db.wasUsed) {
                        service.warmUp();
                    }
                }
            });
            checker.start();
            void translations.storeUnfinished();
        },
        invalidateFileStates: () => {
            fileStateCache.invalidateAll();
        },
        shutdown: async () => {
            closed = true;
            checker.stop();
            translationQueue.cancel(null);
            studio.close();
            localPages.close();
            await Promise.all([queue.shutdown(), repair.shutdown(), service.shutdown(), monitor?.stop()]);
        }
    };
}
