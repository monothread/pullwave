import { readdirSync, statSync } from 'node:fs';
import { join, posix, win32 } from 'node:path';
import { IPC } from '@shared/constants';
import { hasChapterFile } from '@shared/manga';
import type {
    StorageAddResponse,
    StorageImportResult,
    StorageItemStatus,
    StorageItemSummary,
    StorageMigrateProgress,
    StorageMigrateResponse,
    StorageMoveProgress,
    StorageMoveResponse,
    StoragePurgeItemResponse,
    StorageReconnectResponse,
    StorageRemoveResponse,
    StorageRenameResponse,
    StorageSection,
    StorageSetDefaultResponse,
    StorageSnapshot
} from '@shared/storage';
import type { AnimeRuntime } from '../animeRuntime';
import type { MangaRuntime } from '../mangaRuntime';
import { animeFolderOf, isInsideDirectory, relativeInsideDirectory } from '../services/animeFiles';
import { importLibrary } from '../services/libraryImport';
import { scanLibraryFolder } from '../services/libraryScan';
import { migrateAnimeFolder } from '../services/animeMigration';
import { importMangaLibrary } from '../services/manga/mangaLibraryImport';
import { migrateMangaFolder } from '../services/manga/mangaMigration';
import { scanMangaLibraryFolder } from '../services/manga/mangaLibraryScan';
import { moveAnimeItemToVolume, moveMangaItemToVolume } from '../services/storage/itemMover';
import { createStorageOperationLock, type StorageOperationLock } from '../services/storage/operationLock';
import type { StorageManager, VolumeStatus } from '../services/storage/storageManager';
import type { IpcMainLike } from './registerHandlers';

export interface StorageHandlerDependencies {
    ipcMain: IpcMainLike;
    storages: Record<StorageSection, StorageManager | null>;
    anime: (Pick<AnimeRuntime, 'db' | 'queue' | 'handlers'> & Partial<Pick<AnimeRuntime, 'invalidateFileStates'>>) | null;
    manga: (Pick<MangaRuntime, 'db' | 'queue' | 'handlers'> & Partial<Pick<MangaRuntime, 'invalidateFileStates'>>) | null;
    platform: NodeJS.Platform;
    operationLock?: StorageOperationLock;
    operationLocks?: Record<StorageSection, StorageOperationLock>;
    chooseVolumeFolder: (section: StorageSection) => Promise<string | null>;
    chooseReconnectFolder: (section: StorageSection, startAt: string) => Promise<string | null>;
    chooseMigrateFolder?: (section: StorageSection, startAt: string) => Promise<string | null>;
    savePrimaryDirectory?: (section: StorageSection, directory: string) => void;
    openFolder: (path: string) => void;
    send: (channel: string, payload?: unknown) => void;
}

function asString(value: unknown): string {
    return typeof value === 'string' ? value : '';
}

function asId(value: unknown): number | null {
    return typeof value === 'number' && Number.isInteger(value) && value >= 1 ? value : null;
}

function asSection(value: unknown): StorageSection | null {
    return value === 'anime' || value === 'manga' ? value : null;
}

function fileSize(path: string): number | null {
    try {
        const stats = statSync(path);
        return stats.isFile() ? stats.size : null;
    } catch {
        return null;
    }
}

function pathSize(path: string): number | null {
    try {
        const stats = statSync(path);
        if (stats.isFile()) {
            return stats.size;
        }
        if (stats.isDirectory()) {
            return readdirSync(path, { withFileTypes: true }).reduce((total, entry) => {
                if (entry.isSymbolicLink()) {
                    return total;
                }
                return total + (pathSize(join(path, entry.name)) ?? 0);
            }, 0);
        }
        return null;
    } catch {
        return null;
    }
}

function summarizeStatus(hasOffline: boolean, hasMissing: boolean): StorageItemStatus {
    if (hasOffline) {
        return 'offline';
    }
    if (hasMissing) {
        return 'missing';
    }
    return 'ok';
}

function buildAnimeItems(
    anime: StorageHandlerDependencies['anime'],
    storage: StorageManager,
    volumeLabels: ReadonlyMap<string, string>,
    countsByVolume: Map<string, number>,
    cachedStatuses: ReadonlyMap<string, VolumeStatus>,
    platform: NodeJS.Platform
): StorageItemSummary[] {
    if (anime === null) {
        return [];
    }
    const locationByEpisode = new Map(
        anime.db.episodeLocations().map((row) => {
            return [row.episodeId, row];
        })
    );
    const items: StorageItemSummary[] = [];
    anime.db.list().forEach((entry) => {
        const doneEpisodes = entry.episodes.filter((episode) => {
            return episode.status === 'done' && episode.filePath !== null;
        });
        if (doneEpisodes.length === 0) {
            return;
        }
        const volumes = new Set<string>();
        let sizeBytes = 0;
        let hasOfflineFiles = false;
        let hasMissingFiles = false;
        let folderPath: string | null = null;
        doneEpisodes.forEach((episode) => {
            const stored = locationByEpisode.get(episode.id);
            const resolved = storage.resolveFilePath(
                { volumeId: stored?.volumeId ?? null, relativePath: stored?.relativePath ?? null, filePath: episode.filePath },
                cachedStatuses
            );
            if (resolved.volumeId !== null) {
                volumes.add(resolved.volumeId);
            }
            if (resolved.state === 'offline') {
                hasOfflineFiles = true;
            } else if (resolved.state === 'missing') {
                hasMissingFiles = true;
            }
            sizeBytes += episode.sizeBytes ?? 0;
            if (folderPath === null && resolved.path !== null) {
                folderPath = animeFolderOf(resolved.path, episode.number, platform);
            }
        });
        const volumeIds = [...volumes];
        volumeIds.forEach((volumeId) => {
            countsByVolume.set(volumeId, (countsByVolume.get(volumeId) ?? 0) + 1);
        });
        const primaryVolumeId = volumeIds[0] ?? null;
        items.push({
            section: 'anime',
            id: entry.id,
            title: entry.title,
            volumeId: primaryVolumeId,
            volumeIds,
            volumeLabel: primaryVolumeId === null ? null : (volumeLabels.get(primaryVolumeId) ?? primaryVolumeId),
            folderPath,
            fileCount: doneEpisodes.length,
            sizeBytes,
            status: summarizeStatus(hasOfflineFiles, hasMissingFiles),
            hasOfflineFiles,
            hasMissingFiles,
            isMixedVolumes: volumeIds.length > 1
        });
    });
    return items;
}

function buildMangaItems(
    manga: StorageHandlerDependencies['manga'],
    storage: StorageManager,
    volumeLabels: ReadonlyMap<string, string>,
    countsByVolume: Map<string, number>,
    cachedStatuses: ReadonlyMap<string, VolumeStatus>,
    platform: NodeJS.Platform
): StorageItemSummary[] {
    if (manga === null) {
        return [];
    }
    const pathApi = platform === 'win32' ? win32 : posix;
    const locationByChapter = new Map(
        manga.db.chapterLocations().map((row) => {
            return [row.chapterId, row];
        })
    );
    const items: StorageItemSummary[] = [];
    manga.db.list().forEach((entry) => {
        const chapters = entry.chapters.filter((chapter) => {
            return hasChapterFile(chapter.status) && chapter.filePath !== null;
        });
        if (chapters.length === 0) {
            return;
        }
        const volumes = new Set<string>();
        let sizeBytes = 0;
        let hasOfflineFiles = false;
        let hasMissingFiles = false;
        let folderPath: string | null = null;
        chapters.forEach((chapter) => {
            const stored = locationByChapter.get(chapter.id);
            const resolved = storage.resolveFilePath(
                { volumeId: stored?.volumeId ?? null, relativePath: stored?.relativePath ?? null, filePath: chapter.filePath },
                cachedStatuses
            );
            if (resolved.volumeId !== null) {
                volumes.add(resolved.volumeId);
            }
            if (resolved.state === 'offline') {
                hasOfflineFiles = true;
            } else if (resolved.state === 'missing') {
                hasMissingFiles = true;
            }
            sizeBytes += chapter.sizeBytes ?? 0;
            if (folderPath === null && resolved.path !== null) {
                folderPath = pathApi.dirname(resolved.path);
            }
        });
        const volumeIds = [...volumes];
        volumeIds.forEach((volumeId) => {
            countsByVolume.set(volumeId, (countsByVolume.get(volumeId) ?? 0) + 1);
        });
        const primaryVolumeId = volumeIds[0] ?? null;
        items.push({
            section: 'manga',
            id: entry.id,
            title: entry.title,
            volumeId: primaryVolumeId,
            volumeIds,
            volumeLabel: primaryVolumeId === null ? null : (volumeLabels.get(primaryVolumeId) ?? primaryVolumeId),
            folderPath,
            fileCount: chapters.length,
            sizeBytes,
            status: summarizeStatus(hasOfflineFiles, hasMissingFiles),
            hasOfflineFiles,
            hasMissingFiles,
            isMixedVolumes: volumeIds.length > 1
        });
    });
    return items;
}

export function registerStorageHandlers(deps: StorageHandlerDependencies): void {
    const { ipcMain, storages, anime, manga, platform, send } = deps;
    const sharedLock = deps.operationLock ?? createStorageOperationLock();
    const locks: Record<StorageSection, StorageOperationLock> = deps.operationLocks ?? {
        anime: sharedLock,
        manga: sharedLock
    };
    const lockFor = (section: StorageSection): StorageOperationLock => {
        return locks[section];
    };
    const lastOnlineBySection: Record<StorageSection, Map<string, boolean>> = {
        anime: new Map(),
        manga: new Map()
    };

    const notifyChanged = (section: StorageSection): void => {
        send(IPC.eventStorageChanged, section);
    };

    const notifyLibrary = (section: StorageSection): void => {
        if (section === 'anime') {
            anime?.invalidateFileStates?.();
            send(IPC.eventAnimeLibrary);
        } else {
            manga?.invalidateFileStates?.();
            send(IPC.eventMangaLibrary);
            send(IPC.eventMangaTranslationsChanged);
        }
        notifyChanged(section);
    };

    const storageFor = (section: StorageSection | null): StorageManager | null => {
        if (section === null) {
            return null;
        }
        return storages[section];
    };

    const relinkVolumeInDb = (section: StorageSection, storage: StorageManager, volumeId: string, previousRoot: string | null): number => {
        if (section === 'anime') {
            if (anime === null) {
                return 0;
            }
            const animeRows = anime.db.episodesOfVolume(volumeId);
            const relinked = anime.db.relinkVolumeEpisodes(volumeId, (relativePath) => {
                return storage.pathForLocation(volumeId, relativePath);
            });
            if (relinked > 0) {
                animeRows.forEach((row) => {
                    anime.handlers.refreshMetadata(row.episodeId);
                });
            }
            return relinked;
        }
        if (manga === null) {
            return 0;
        }
        const mangaRows = manga.db.chaptersOfVolume(volumeId);
        const relinked = manga.db.relinkVolumeChapters(
            volumeId,
            (relativePath) => {
                return storage.pathForLocation(volumeId, relativePath);
            },
            (outputPath) => {
                if (previousRoot !== null && isInsideDirectory(outputPath, previousRoot, platform)) {
                    const relative = relativeInsideDirectory(outputPath, previousRoot, platform);
                    if (relative !== null) {
                        return storage.pathForLocation(volumeId, relative);
                    }
                }
                const location = storage.locationOfPath(outputPath);
                if (location === null || location.volumeId !== volumeId) {
                    return null;
                }
                return storage.pathForLocation(volumeId, location.relativePath);
            }
        );
        if (relinked > 0) {
            const mangaIds = new Set(
                mangaRows.map((row) => {
                    return row.mangaId;
                })
            );
            mangaIds.forEach((mangaId) => {
                manga.handlers.refreshMetadata?.(mangaId);
            });
        }
        return relinked;
    };

    const volumeEntries = (section: StorageSection, storage: StorageManager, volumeId: string): { itemIds: Set<number>; entryIds: number[] } => {
        const itemIds = new Set<number>();
        const entryIds: number[] = [];
        if (section === 'anime') {
            if (anime === null) {
                return { itemIds, entryIds };
            }
            const locationByEpisode = new Map(
                anime.db.episodeLocations().map((row) => {
                    return [row.episodeId, row];
                })
            );
            anime.db.list().forEach((entry) => {
                entry.episodes.forEach((episode) => {
                    if (episode.status !== 'done' || episode.filePath === null) {
                        return;
                    }
                    const stored = locationByEpisode.get(episode.id);
                    const resolved = storage.resolveFilePath({
                        volumeId: stored?.volumeId ?? null,
                        relativePath: stored?.relativePath ?? null,
                        filePath: episode.filePath
                    });
                    if (resolved.volumeId === volumeId) {
                        itemIds.add(entry.id);
                        entryIds.push(episode.id);
                    }
                });
            });
            return { itemIds, entryIds };
        }
        if (manga === null) {
            return { itemIds, entryIds };
        }
        const locationByChapter = new Map(
            manga.db.chapterLocations().map((row) => {
                return [row.chapterId, row];
            })
        );
        manga.db.list().forEach((entry) => {
            entry.chapters.forEach((chapter) => {
                if (!hasChapterFile(chapter.status) || chapter.filePath === null) {
                    return;
                }
                const stored = locationByChapter.get(chapter.id);
                const resolved = storage.resolveFilePath({
                    volumeId: stored?.volumeId ?? null,
                    relativePath: stored?.relativePath ?? null,
                    filePath: chapter.filePath
                });
                if (resolved.volumeId === volumeId) {
                    itemIds.add(entry.id);
                    entryIds.push(chapter.id);
                }
            });
        });
        return { itemIds, entryIds };
    };

    const isItemBusy = (section: StorageSection, itemId: number): boolean => {
        if (lockFor(section).isBusy()) {
            return true;
        }
        if (section === 'anime') {
            const downloading =
                anime?.queue.list().some((job) => {
                    return job.animeId === itemId && (job.status === 'queued' || job.status === 'running' || job.status === 'paused');
                }) ?? false;
            const episodeIds = new Set(
                (anime?.db.getLibraryAnime(itemId)?.episodes ?? []).map((episode) => {
                    return episode.id;
                })
            );
            const subtitleJobs = anime?.handlers.subtitles.jobs();
            const translating =
                subtitleJobs?.translations.some((job) => {
                    return episodeIds.has(job.episodeId) && (job.status === 'queued' || job.status === 'running');
                }) ?? false;
            const generating =
                subtitleJobs?.generations.some((job) => {
                    return episodeIds.has(job.episodeId) && (job.status === 'queued' || job.status === 'running');
                }) ?? false;
            return downloading || translating || generating;
        }
        const chapterIds = (manga?.db.chaptersOf(itemId) ?? []).map((chapter) => {
            return chapter.id;
        });
        const downloading =
            manga?.queue.list().some((job) => {
                return job.mangaId === itemId && (job.status === 'queued' || job.status === 'running' || job.status === 'paused');
            }) ?? false;
        const repairing = manga?.handlers.repair.isRepairing(itemId) ?? false;
        const translating = manga?.handlers.translations.isTranslating(chapterIds) ?? false;
        return downloading || repairing || translating;
    };

    const isVolumeBusy = (section: StorageSection, storage: StorageManager, volumeId: string): boolean => {
        const defaultVolumeId = storage.getDefaultVolumeId();
        const { itemIds } = volumeEntries(section, storage, volumeId);
        for (const itemId of itemIds) {
            if (isItemBusy(section, itemId)) {
                return true;
            }
        }
        if (section === 'anime') {
            const activeAnimeJobs =
                anime?.queue.list().filter((job) => {
                    return job.status === 'queued' || job.status === 'running' || job.status === 'paused';
                }) ?? [];
            return activeAnimeJobs.some((job) => {
                return itemIds.has(job.animeId) || defaultVolumeId === volumeId;
            });
        }
        const activeMangaJobs =
            manga?.queue.list().filter((job) => {
                return job.status === 'queued' || job.status === 'running' || job.status === 'paused';
            }) ?? [];
        return activeMangaJobs.some((job) => {
            if (itemIds.has(job.mangaId)) {
                return true;
            }
            const outputPath = manga?.db.outputPathOf(job.chapterId) ?? null;
            if (outputPath !== null) {
                return storage.volumeContaining(outputPath)?.id === volumeId;
            }
            return defaultVolumeId === volumeId;
        });
    };

    ipcMain.handle(IPC.storageList, async (_event, rawSection): Promise<StorageSnapshot> => {
        const section = asSection(rawSection);
        const storage = storageFor(section);
        if (section === null || storage === null) {
            return { section: section ?? 'anime', volumes: [], items: [] };
        }
        const cachedStatuses = storage.snapshotStatuses();
        const volumeLabels = new Map<string, string>();
        storage.getVolumes().forEach((volume) => {
            volumeLabels.set(volume.id, volume.label);
        });
        const countsByVolume = new Map<string, number>();
        const items =
            section === 'anime'
                ? buildAnimeItems(anime, storage, volumeLabels, countsByVolume, cachedStatuses, platform)
                : buildMangaItems(manga, storage, volumeLabels, countsByVolume, cachedStatuses, platform);
        const volumes = await storage.listVolumes(countsByVolume, cachedStatuses);
        const previousOnline = lastOnlineBySection[section];
        const nextOnline = new Map<string, boolean>();
        let statusChanged = false;
        volumes.forEach((volume) => {
            nextOnline.set(volume.id, volume.online);
            const before = previousOnline.get(volume.id);
            if (before !== undefined && before !== volume.online) {
                statusChanged = true;
            }
        });
        lastOnlineBySection[section] = nextOnline;
        if (statusChanged) {
            if (section === 'anime') {
                anime?.invalidateFileStates?.();
                send(IPC.eventAnimeLibrary);
            } else {
                manga?.invalidateFileStates?.();
                send(IPC.eventMangaLibrary);
                send(IPC.eventMangaTranslationsChanged);
            }
        }
        return { section, volumes, items };
    });

    ipcMain.handle(IPC.storageAddVolume, async (_event, rawSection, label): Promise<StorageAddResponse> => {
        const section = asSection(rawSection);
        const storage = storageFor(section);
        if (section === null || storage === null || lockFor(section).isBusy()) {
            return { ok: false, reason: 'failed' };
        }
        const chosen = await deps.chooseVolumeFolder(section);
        if (chosen === null) {
            return { ok: false, reason: 'cancelled' };
        }
        if (lockFor(section).isBusy()) {
            return { ok: false, reason: 'failed' };
        }
        const previousRoots = new Map(
            storage.getVolumes().map((volume) => {
                return [volume.id, volume.rootPath];
            })
        );
        const result = await storage.addVolume(chosen, typeof label === 'string' ? label : undefined);
        if (result.ok) {
            if (result.reconnected) {
                relinkVolumeInDb(section, storage, result.volume.id, previousRoots.get(result.volume.id) ?? null);
                notifyLibrary(section);
            } else {
                notifyChanged(section);
            }
        }
        return result;
    });

    ipcMain.handle(IPC.storageRenameVolume, async (_event, rawSection, volumeId, label): Promise<StorageRenameResponse> => {
        const section = asSection(rawSection);
        const storage = storageFor(section);
        if (section === null || storage === null) {
            return { ok: false, reason: 'not-found' };
        }
        if (lockFor(section).isBusy()) {
            return { ok: false, reason: 'failed' };
        }
        const result = await storage.renameVolume(asString(volumeId), asString(label));
        if (result.ok) {
            notifyChanged(section);
        }
        return result;
    });

    ipcMain.handle(IPC.storageSetDefault, (_event, rawSection, volumeId): StorageSetDefaultResponse => {
        const section = asSection(rawSection);
        const storage = storageFor(section);
        if (section === null || storage === null) {
            return { ok: false, reason: 'not-found' };
        }
        const result = storage.setDefaultVolume(asString(volumeId));
        if (result.ok) {
            notifyChanged(section);
        }
        return result;
    });

    ipcMain.handle(IPC.storageReconnectVolume, async (_event, rawSection, volumeId): Promise<StorageReconnectResponse> => {
        const section = asSection(rawSection);
        const storage = storageFor(section);
        if (section === null || storage === null) {
            return { ok: false, reason: 'not-found' };
        }
        if (lockFor(section).isBusy()) {
            return { ok: false, reason: 'failed' };
        }
        const id = asString(volumeId);
        const existing = storage.getVolume(id);
        if (existing === null) {
            return { ok: false, reason: 'not-found' };
        }
        const previousRoot = existing.rootPath;
        const chosen = await deps.chooseReconnectFolder(section, existing.rootPath);
        if (chosen === null) {
            return { ok: false, reason: 'cancelled' };
        }
        if (lockFor(section).isBusy()) {
            return { ok: false, reason: 'failed' };
        }
        const result = await storage.reconnectVolume(id, chosen);
        if (!result.ok) {
            return result;
        }
        const relinkedCount = relinkVolumeInDb(section, storage, id, previousRoot);
        notifyLibrary(section);
        return { ...result, relinkedCount };
    });

    ipcMain.handle(IPC.storageMigrateVolume, async (_event, rawSection, volumeId): Promise<StorageMigrateResponse> => {
        const section = asSection(rawSection);
        const storage = storageFor(section);
        if (section === null || storage === null) {
            return { ok: false, reason: 'not-found' };
        }
        const id = asString(volumeId);
        const existing = storage.getVolume(id);
        if (existing === null) {
            return { ok: false, reason: 'not-found' };
        }
        if (!storage.isVolumeOnline(id)) {
            return { ok: false, reason: 'offline' };
        }
        if (lockFor(section).isBusy() || isVolumeBusy(section, storage, id)) {
            return { ok: false, reason: 'busy' };
        }
        const previousRoot = existing.rootPath;
        const chooseMigrate = deps.chooseMigrateFolder ?? deps.chooseReconnectFolder;
        const chosen = await chooseMigrate(section, previousRoot);
        if (chosen === null) {
            return { ok: false, reason: 'cancelled' };
        }
        if (lockFor(section).isBusy() || isVolumeBusy(section, storage, id)) {
            return { ok: false, reason: 'busy' };
        }
        const check = storage.checkRelocateTarget(id, chosen);
        if (!check.ok) {
            return check;
        }
        const targetRoot = check.newRoot;
        const onProgress = (progress: { done: number; total: number }): void => {
            const payload: StorageMigrateProgress = { section, volumeId: id, done: progress.done, total: progress.total };
            send(IPC.eventStorageMigrateProgress, payload);
        };
        const saveRelocation = (directory: string): void => {
            const relocated = storage.commitRelocatedVolume(id, directory);
            if (!relocated.ok) {
                throw new Error(`Could not relocate volume: ${relocated.reason}`);
            }
            if (existing.isPrimary && deps.savePrimaryDirectory !== undefined) {
                try {
                    deps.savePrimaryDirectory(section, directory);
                } catch (error) {
                    storage.restoreVolumeRoot(id, previousRoot);
                    throw error;
                }
            }
        };
        const shouldIncludeEntry = (
            filePath: string | null,
            storedVolumeId: string | null | undefined,
            isOffline: boolean
        ): boolean => {
            if (filePath === null || isOffline || storage.isPathOnOfflineVolume(filePath)) {
                return false;
            }
            if (storedVolumeId !== null && storedVolumeId !== undefined && storedVolumeId !== id) {
                return false;
            }
            return isInsideDirectory(filePath, previousRoot, platform);
        };
        const locationForTarget = (filePath: string | null): { volumeId: string; relativePath: string } | null => {
            if (filePath === null || !isInsideDirectory(filePath, targetRoot, platform)) {
                return null;
            }
            return storage.locationOfPath(filePath);
        };
        const finishVolumeSummary = async (count: number, files: number): Promise<StorageMigrateResponse> => {
            if (existing.requiresMarker) {
                storage.removeOldMarker(previousRoot, id, targetRoot);
            }
            notifyLibrary(section);
            const counts = new Map<string, number>();
            const statuses = storage.snapshotStatuses();
            const labels = new Map(
                storage.getVolumes().map((volume) => {
                    return [volume.id, volume.label];
                })
            );
            if (section === 'anime') {
                buildAnimeItems(anime, storage, labels, counts, statuses, platform);
            } else {
                buildMangaItems(manga, storage, labels, counts, statuses, platform);
            }
            const volumes = await storage.listVolumes(counts, statuses);
            const updatedVolume = volumes.find((entry) => {
                return entry.id === id;
            });
            if (updatedVolume === undefined) {
                return { ok: false, reason: 'not-found' };
            }
            return { ok: true, section, volume: updatedVolume, count, files, destination: targetRoot };
        };
        if (section === 'anime') {
            anime?.queue.setFoldersMoving(true);
        } else {
            manga?.queue.setFoldersMoving(true);
        }
        try {
            return await lockFor(section).runExclusive(async (): Promise<StorageMigrateResponse> => {
                if (section === 'anime') {
                    if (anime === null) {
                        return { ok: false, reason: 'not-found' };
                    }
                    const outcome = await migrateAnimeFolder({
                        db: anime.db,
                        platform,
                        currentDirectory: previousRoot,
                        newDirectory: targetRoot,
                        shouldInclude: (episode) => {
                            const stored = anime.db.getEpisodeLocation(episode.id);
                            return shouldIncludeEntry(episode.filePath, stored?.volumeId, anime.handlers.isEpisodeOffline?.(episode.id) === true);
                        },
                        saveDirectory: saveRelocation,
                        onProgress
                    });
                    if (!outcome.ok) {
                        return outcome;
                    }
                    try {
                        const updates = anime.db.episodeLocations().flatMap((row) => {
                            const location = locationForTarget(row.filePath);
                            return location === null ? [] : [{ episodeId: row.episodeId, volumeId: location.volumeId, relativePath: location.relativePath }];
                        });
                        anime.db.setEpisodeLocations(updates);
                        updates.forEach((update) => {
                            anime.handlers.refreshMetadata(update.episodeId);
                        });
                        return await finishVolumeSummary(outcome.episodes, outcome.files);
                    } catch {
                        return { ok: false, reason: 'failed' };
                    }
                }
                if (manga === null) {
                    return { ok: false, reason: 'not-found' };
                }
                const outcome = await migrateMangaFolder({
                    db: manga.db,
                    platform,
                    currentDirectory: previousRoot,
                    newDirectory: targetRoot,
                    shouldInclude: (chapter) => {
                        const stored = manga.db.getChapterLocation(chapter.id);
                        return shouldIncludeEntry(chapter.filePath, stored?.volumeId, manga.handlers.isChapterOffline?.(chapter.id) === true);
                    },
                    saveDirectory: saveRelocation,
                    onProgress
                });
                if (!outcome.ok) {
                    return outcome;
                }
                try {
                    const migratedMangaIds = new Set<number>();
                    const updates = manga.db.chapterLocations().flatMap((row) => {
                        const location = locationForTarget(row.filePath);
                        if (location === null) {
                            return [];
                        }
                        migratedMangaIds.add(row.mangaId);
                        return [{ chapterId: row.chapterId, volumeId: location.volumeId, relativePath: location.relativePath }];
                    });
                    manga.db.setChapterLocations(updates);
                    migratedMangaIds.forEach((mangaId) => {
                        manga.handlers.refreshMetadata?.(mangaId);
                    });
                    return await finishVolumeSummary(outcome.chapters, outcome.files);
                } catch {
                    return { ok: false, reason: 'failed' };
                }
            });
        } finally {
            if (section === 'anime') {
                anime?.queue.setFoldersMoving(false);
            } else {
                manga?.queue.setFoldersMoving(false);
            }
        }
    });

    ipcMain.handle(IPC.storageRemoveVolume, (_event, rawSection, volumeId, purgeItems): StorageRemoveResponse => {
        const section = asSection(rawSection);
        const storage = storageFor(section);
        if (section === null || storage === null) {
            return { ok: false, reason: 'not-found' };
        }
        const id = asString(volumeId);
        const existing = storage.getVolume(id);
        if (existing === null) {
            return { ok: false, reason: 'not-found' };
        }
        if (existing.isPrimary) {
            return { ok: false, reason: 'primary' };
        }
        if (lockFor(section).isBusy() || isVolumeBusy(section, storage, id)) {
            return { ok: false, reason: 'busy' };
        }
        const { itemIds, entryIds } = volumeEntries(section, storage, id);
        const itemCount = itemIds.size;
        if (itemCount > 0 && purgeItems !== true) {
            return { ok: false, reason: 'not-empty', itemCount };
        }
        const removed = storage.removeVolumeRecord(id);
        if (!removed.ok) {
            return removed;
        }
        let removedCount = 0;
        if (itemCount > 0) {
            if (section === 'anime' && anime !== null) {
                const episodeIds = [
                    ...new Set([
                        ...entryIds,
                        ...anime.db.episodesOfVolume(id).map((row) => {
                            return row.episodeId;
                        })
                    ])
                ];
                anime.queue.forget(episodeIds);
                anime.handlers.subtitles.forgetGenerations(episodeIds);
                const purged = anime.db.purgeVolumeEpisodes(id, entryIds);
                removedCount = purged.removedAnimeIds.length;
            } else if (section === 'manga' && manga !== null) {
                const chapterIds = [
                    ...new Set([
                        ...entryIds,
                        ...manga.db.chaptersOfVolume(id).map((row) => {
                            return row.chapterId;
                        })
                    ])
                ];
                manga.queue.forget(chapterIds);
                manga.handlers.translations.forgetWork(chapterIds);
                const purged = manga.db.purgeVolumeChapters(id, entryIds);
                purged.removedMangaIds.forEach((mangaId) => {
                    manga.handlers.covers.remove(mangaId);
                });
                removedCount = purged.removedMangaIds.length;
            }
        }
        notifyLibrary(section);
        return { ok: true, removedCount };
    });

    ipcMain.handle(IPC.storageOpenFolder, (_event, rawSection, volumeId): void => {
        const section = asSection(rawSection);
        const storage = storageFor(section);
        if (section === null || storage === null) {
            return;
        }
        const id = asString(volumeId);
        const volume = storage.getVolume(id);
        if (volume === null || !storage.isVolumeOnline(id)) {
            return;
        }
        deps.openFolder(volume.rootPath);
    });

    ipcMain.handle(IPC.storageImportVolume, async (_event, rawSection, volumeId): Promise<StorageImportResult> => {
        const section = asSection(rawSection);
        const storage = storageFor(section);
        if (section === null || storage === null) {
            return { ok: false, reason: 'unsupported' };
        }
        const id = asString(volumeId);
        const check = storage.checkWriteAllowed(id);
        if (!check.ok) {
            return check;
        }
        const lock = lockFor(section);
        if (lock.isBusy()) {
            return { ok: false, reason: 'busy' };
        }
        const directory = check.volume.rootPath;
        return lock.runExclusive(async () => {
            if (section === 'anime') {
                if (anime === null) {
                    return { ok: false, reason: 'unsupported' };
                }
                const summary = importLibrary(anime.db, scanLibraryFolder(directory), {
                    fileSize,
                    isVolumeOffline: (path) => {
                        return storage.isPathOnOfflineVolume(path);
                    },
                    isEpisodeOffline: anime.handlers.isEpisodeOffline,
                    onEpisodeSaved: (episodeId) => {
                        const episode = anime.db.getEpisode(episodeId);
                        if (episode?.filePath !== null && episode?.filePath !== undefined) {
                            const location = storage.locationOfPath(episode.filePath);
                            if (location !== null) {
                                anime.db.setEpisodeLocations([{ episodeId, volumeId: location.volumeId, relativePath: location.relativePath }]);
                            }
                        }
                        anime.handlers.refreshMetadata(episodeId);
                    }
                });
                notifyLibrary('anime');
                return { ok: true, section: 'anime', ...summary };
            }
            if (manga === null) {
                return { ok: false, reason: 'unsupported' };
            }
            const scan = await scanMangaLibraryFolder(directory, undefined, platform);
            const summary = importMangaLibrary(manga.db, scan, {
                pathSize,
                isVolumeOffline: (path) => {
                    return storage.isPathOnOfflineVolume(path);
                },
                isChapterOffline: manga.handlers.isChapterOffline,
                onMangaSaved: (mangaId) => {
                    const updates = manga.db.chaptersOf(mangaId).flatMap((chapter) => {
                        if (!hasChapterFile(chapter.status) || chapter.filePath === null) {
                            return [];
                        }
                        const location = storage.locationOfPath(chapter.filePath);
                        return location === null ? [] : [{ chapterId: chapter.id, volumeId: location.volumeId, relativePath: location.relativePath }];
                    });
                    manga.db.setChapterLocations(updates);
                    manga.handlers.refreshMetadata?.(mangaId);
                }
            });
            await manga.handlers.translations.relink();
            notifyLibrary('manga');
            return { ok: true, section: 'manga', ...summary };
        });
    });

    ipcMain.handle(IPC.storageMoveItem, async (_event, rawSection, itemId, targetVolumeId): Promise<StorageMoveResponse> => {
        const section = asSection(rawSection);
        const storage = storageFor(section);
        const id = asId(itemId);
        const targetId = asString(targetVolumeId);
        if (section === null || storage === null || id === null || targetId.length === 0) {
            return { ok: false, reason: 'not-found' };
        }
        if (isItemBusy(section, id)) {
            return { ok: false, reason: 'busy' };
        }
        if (section === 'anime') {
            anime?.queue.setFoldersMoving(true);
        } else {
            manga?.queue.setFoldersMoving(true);
        }
        const onProgress = (progress: StorageMoveProgress): void => {
            send(IPC.eventStorageMoveProgress, progress);
        };
        try {
            const result = await lockFor(section).runExclusive(async () => {
                if (section === 'anime') {
                    if (anime === null) {
                        return { ok: false, reason: 'not-found' } as const;
                    }
                    return moveAnimeItemToVolume({ db: anime.db, storage, animeId: id, targetVolumeId: targetId, platform, onProgress });
                }
                if (manga === null) {
                    return { ok: false, reason: 'not-found' } as const;
                }
                return moveMangaItemToVolume({ db: manga.db, storage, mangaId: id, targetVolumeId: targetId, platform, onProgress });
            });
            if (result.ok || result.reason === 'failed') {
                notifyLibrary(section);
            }
            return result;
        } finally {
            if (section === 'anime') {
                anime?.queue.setFoldersMoving(false);
            } else {
                manga?.queue.setFoldersMoving(false);
            }
        }
    });

    ipcMain.handle(IPC.storagePurgeItem, (_event, rawSection, itemId): StoragePurgeItemResponse => {
        const section = asSection(rawSection);
        const id = asId(itemId);
        if (section === null || id === null) {
            return { ok: false, reason: 'not-found' };
        }
        if (isItemBusy(section, id)) {
            return { ok: false, reason: 'busy' };
        }
        if (section === 'anime') {
            if (anime === null) {
                return { ok: false, reason: 'not-found' };
            }
            const entry = anime.db.getLibraryAnime(id);
            if (entry === null) {
                return { ok: false, reason: 'not-found' };
            }
            const episodeIds = entry.episodes.map((episode) => {
                return episode.id;
            });
            anime.queue.forget(episodeIds);
            anime.handlers.subtitles.forgetGenerations(episodeIds);
            anime.db.removeAnime(id, platform);
            notifyLibrary('anime');
            return { ok: true };
        }
        if (manga === null) {
            return { ok: false, reason: 'not-found' };
        }
        const entry = manga.db.getLibraryManga(id);
        if (entry === null) {
            return { ok: false, reason: 'not-found' };
        }
        const chapterIds = entry.chapters.map((chapter) => {
            return chapter.id;
        });
        manga.queue.forget(chapterIds);
        manga.handlers.translations.forgetWork(chapterIds);
        manga.db.removeManga(id, platform);
        manga.handlers.covers.remove(id);
        notifyLibrary('manga');
        return { ok: true };
    });
}
