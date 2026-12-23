import { rmSync } from 'node:fs';
import { posix, win32 } from 'node:path';
import { hasChapterFile } from '@shared/manga';
import type { StorageMoveProgress, StorageMoveResponse } from '@shared/storage';
import type { AnimeDb } from '../animeDb';
import {
    animeDownloadDirectory,
    animeFolderOf,
    episodeDownloadDirectory,
    episodeFolderOf,
    filesOfEpisode,
    isInsideDirectory,
    pathKey,
    removeEmptyDirectories,
    seasonDownloadDirectory,
    seriesFolderOf
} from '../animeFiles';
import { defaultMigrationFileSystem, type MigrationFileSystem } from '../animeMigration';
import { refreshEpisodeMetadata } from '../episodeMetadata';
import type { MangaDb } from '../manga/mangaDb';
import { mangaDirectory } from '../manga/mangaFiles';
import { MANGA_METADATA_FILE, refreshMangaMetadataFor } from '../manga/mangaMetadata';
import { defaultMangaMigrationFileSystem, type MangaMigrationFileSystem } from '../manga/mangaMigration';
import { translationFilePaths } from '../manga/mangaTranslationFiles';
import { defaultSubtitleFileSystem } from '../subtitleFiles';
import { copyFileDurable, fsyncDirectory } from './atomicWrite';
import { checkFreeSpace, readSpaceSnapshot, type SpaceSnapshot } from './freeSpace';
import type { StorageManager } from './storageManager';

interface PlannedFile {
    from: string;
    to: string;
    bytes: number;
}

function pathFor(platform: NodeJS.Platform): typeof posix {
    return platform === 'win32' ? win32 : posix;
}

function missingFolders(directory: string, exists: (path: string) => boolean, platform: NodeJS.Platform): string[] {
    const missing: string[] = [];
    const path = pathFor(platform);
    let current = directory;
    while (!exists(current) && path.dirname(current) !== current) {
        missing.push(current);
        current = path.dirname(current);
    }
    return missing;
}

function byDepth(folders: Iterable<string>): string[] {
    return [...folders].sort((first, second) => {
        return second.length - first.length;
    });
}

function undoCopy(
    copied: readonly string[],
    created: ReadonlySet<string>,
    removeFile: (path: string) => void,
    removeEmptyDirectory: (path: string) => void
): void {
    copied.forEach((file) => {
        try {
            removeFile(file);
        } catch {
            return;
        }
    });
    byDepth(created).forEach((folder) => {
        try {
            removeEmptyDirectory(folder);
        } catch {
            return;
        }
    });
}

function hasFileConflict(plan: readonly PlannedFile[], exists: (path: string) => boolean, platform: NodeJS.Platform): boolean {
    const destinations = new Set<string>();
    return plan.some((file) => {
        const key = pathKey(file.to, platform);
        if (destinations.has(key) || exists(file.to)) {
            return true;
        }
        destinations.add(key);
        return false;
    });
}

function totalPlannedBytes(plan: readonly PlannedFile[]): number {
    return plan.reduce((total, file) => {
        return total + file.bytes;
    }, 0);
}

function withoutDuplicateDestinations(plan: readonly PlannedFile[], platform: NodeJS.Platform): PlannedFile[] {
    const seen = new Set<string>();
    return plan.filter((file) => {
        const key = pathKey(file.to, platform);
        if (seen.has(key)) {
            return false;
        }
        seen.add(key);
        return true;
    });
}

export interface MoveAnimeItemOptions {
    db: Pick<AnimeDb, 'getLibraryAnime' | 'getEpisodeLocation' | 'setEpisodeLocations'> & {
        list?: AnimeDb['list'];
        getEpisode?: AnimeDb['getEpisode'];
        getAnime?: AnimeDb['getAnime'];
        checkpointFull?: AnimeDb['checkpointFull'];
    };
    storage: StorageManager;
    animeId: number;
    targetVolumeId: string;
    platform: NodeJS.Platform;
    onProgress: (progress: StorageMoveProgress) => void;
    files?: MigrationFileSystem;
    filesOf?: (videoPath: string) => string[];
    readSpace?: (path: string) => Promise<SpaceSnapshot | null>;
}

function cleanupPendingTemp(tempPath: string | null): void {
    if (tempPath === null) {
        return;
    }
    try {
        rmSync(tempPath, { force: true });
    } catch {
        return;
    }
}

export async function moveAnimeItemToVolume(options: MoveAnimeItemOptions): Promise<StorageMoveResponse> {
    const { db, storage, animeId, targetVolumeId, platform } = options;
    const files = options.files ?? defaultMigrationFileSystem;
    const useDurableCopy = options.files === undefined;
    const path = pathFor(platform);
    const anime = db.getLibraryAnime(animeId);
    if (anime === null) {
        return { ok: false, reason: 'not-found' };
    }
    const targetCheck = storage.checkWriteAllowed(targetVolumeId);
    if (!targetCheck.ok) {
        return { ok: false, reason: targetCheck.reason === 'not-found' ? 'not-found' : 'target-offline' };
    }
    const targetBase = storage.directoryOf(targetCheck.volume);
    if (targetBase === null) {
        return { ok: false, reason: 'target-offline' };
    }
    const doneEpisodes = anime.episodes.filter((episode) => {
        return episode.status === 'done' && episode.filePath !== null;
    });
    if (doneEpisodes.length === 0) {
        return { ok: false, reason: 'not-found' };
    }
    const sourceVolumes = new Set<string | null>();
    const episodePlans: Array<{
        episodeId: number;
        number: string;
        oldVideoPath: string;
        oldVolumeId: string | null;
        oldRelativePath: string | null;
        oldSizeBytes: number | null;
        newVideoPath: string;
        newRelativePath: string;
        files: PlannedFile[];
    }> = [];
    const filesOf =
        options.filesOf ??
        ((videoPath: string): string[] => {
            return filesOfEpisode(videoPath, undefined, platform);
        });
    const baseFolder =
        anime.series !== null && anime.season !== null
            ? seasonDownloadDirectory(targetBase, anime.series, anime.season, anime.title, platform)
            : animeDownloadDirectory(targetBase, anime.title, platform);

    for (const episode of doneEpisodes) {
        const stored = db.getEpisodeLocation(episode.id);
        const resolved = storage.resolveFilePath(
            { volumeId: stored?.volumeId ?? null, relativePath: stored?.relativePath ?? null, filePath: episode.filePath }
        );
        if (resolved.state === 'offline') {
            return { ok: false, reason: 'source-offline' };
        }
        if (resolved.path === null || files.size(resolved.path) === null) {
            return { ok: false, reason: 'not-found' };
        }
        sourceVolumes.add(resolved.volumeId);
        if (resolved.volumeId === targetVolumeId) {
            continue;
        }
        const episodeDir = episodeDownloadDirectory(baseFolder, episode.number, platform);
        const planned = withoutDuplicateDestinations(
            filesOf(resolved.path)
                .filter((file) => {
                    return files.exists(file);
                })
                .map((file) => {
                    return {
                        from: file,
                        to: path.join(episodeDir, path.basename(file)),
                        bytes: files.size(file) ?? 0
                    };
                }),
            platform
        );
        const newVideoPath = path.join(episodeDir, path.basename(resolved.path));
        const newRelativePath = path.relative(path.resolve(targetBase), path.resolve(newVideoPath));
        episodePlans.push({
            episodeId: episode.id,
            number: episode.number,
            oldVideoPath: resolved.path,
            oldVolumeId: stored?.volumeId ?? null,
            oldRelativePath: stored?.volumeId !== null && stored?.volumeId !== undefined ? (stored.relativePath ?? null) : null,
            oldSizeBytes: episode.sizeBytes,
            newVideoPath,
            newRelativePath,
            files: planned
        });
    }

    if (episodePlans.length === 0) {
        return { ok: false, reason: 'same-volume' };
    }
    const allFiles = episodePlans.flatMap((episode) => {
        return episode.files;
    });
    if (hasFileConflict(allFiles, files.exists, platform)) {
        return { ok: false, reason: 'conflict' };
    }
    const spaceCheck = await checkFreeSpace(targetBase, totalPlannedBytes(allFiles), options.readSpace ?? (useDurableCopy ? readSpaceSnapshot : () => {
        return Promise.resolve(null);
    }));
    if (spaceCheck !== null && !spaceCheck.ok) {
        return { ok: false, reason: 'no-space', requiredBytes: spaceCheck.requiredBytes, freeBytes: spaceCheck.freeBytes };
    }

    const fromVolumeId = sourceVolumes.size === 1 ? [...sourceVolumes][0] ?? null : null;
    const copied: string[] = [];
    const created = new Set<string>();
    const copiedSizes = new Map<string, number>();
    let pendingTemp: string | null = null;
    options.onProgress({ section: 'anime', itemId: animeId, itemTitle: anime.title, fromVolumeId, toVolumeId: targetVolumeId, done: 0, total: allFiles.length });
    try {
        for (const file of allFiles) {
            const folder = path.dirname(file.to);
            missingFolders(folder, files.exists, platform).forEach((missing) => {
                created.add(missing);
            });
            files.makeDirectory(folder);
            if (useDurableCopy) {
                const result = await copyFileDurable(file.from, file.to, (temp) => {
                    pendingTemp = temp;
                });
                copiedSizes.set(file.to, result.bytes);
            } else {
                await files.copy(file.from, file.to);
            }
            copied.push(file.to);
            options.onProgress({
                section: 'anime',
                itemId: animeId,
                itemTitle: anime.title,
                fromVolumeId,
                toVolumeId: targetVolumeId,
                done: copied.length,
                total: allFiles.length
            });
        }
        const verified = allFiles.every((file) => {
            const original = files.size(file.from);
            const copiedSize = copiedSizes.get(file.to) ?? files.size(file.to);
            if (copiedSize !== null) {
                copiedSizes.set(file.to, copiedSize);
            }
            return original !== null && copiedSize === original;
        });
        if (!verified) {
            throw new Error('A copied file does not match the original size.');
        }
        if (useDurableCopy) {
            fsyncDirectory(targetBase);
            created.forEach((folder) => {
                fsyncDirectory(folder);
            });
        }
    } catch {
        cleanupPendingTemp(pendingTemp);
        undoCopy(copied, created, files.removeFile, files.removeEmptyDirectory);
        return { ok: false, reason: 'failed' };
    }

    let dbCommitted = false;
    try {
        db.setEpisodeLocations(
            episodePlans.map((episode) => {
                return {
                    episodeId: episode.episodeId,
                    volumeId: targetVolumeId,
                    relativePath: episode.newRelativePath,
                    filePath: episode.newVideoPath,
                    sizeBytes: copiedSizes.get(episode.newVideoPath) ?? files.size(episode.newVideoPath)
                };
            })
        );
        dbCommitted = true;
        db.checkpointFull?.();
    } catch {
        if (!dbCommitted) {
            undoCopy(copied, created, files.removeFile, files.removeEmptyDirectory);
            return { ok: false, reason: 'failed' };
        }
        try {
            db.setEpisodeLocations(
                episodePlans.map((episode) => {
                    return {
                        episodeId: episode.episodeId,
                        volumeId: episode.oldVolumeId,
                        relativePath: episode.oldRelativePath,
                        filePath: episode.oldVideoPath,
                        sizeBytes: episode.oldSizeBytes
                    };
                })
            );
            undoCopy(copied, created, files.removeFile, files.removeEmptyDirectory);
        } catch {
            return { ok: false, reason: 'failed' };
        }
        return { ok: false, reason: 'failed' };
    }

    const referencedFiles = new Set<string>();
    const referencedDirs = new Set<string>();
    if (db.list !== undefined) {
        db.list().forEach((entry) => {
            entry.episodes.forEach((episode) => {
                if (episode.filePath !== null) {
                    referencedFiles.add(pathKey(episode.filePath, platform));
                    referencedDirs.add(pathKey(path.dirname(episode.filePath), platform));
                }
            });
        });
    }
    const oldFolders = new Set<string>();
    episodePlans.forEach((episode) => {
        const episodeDir = episodeFolderOf(episode.oldVideoPath, episode.number, platform);
        const animeDir = animeFolderOf(episode.oldVideoPath, episode.number, platform);
        const seriesDir = seriesFolderOf(animeDir, platform);
        [episodeDir, animeDir, seriesDir].forEach((folder) => {
            if (folder !== null) {
                oldFolders.add(folder);
            }
        });
    });
    allFiles.forEach((file) => {
        const fromKey = pathKey(file.from, platform);
        if (referencedFiles.has(fromKey)) {
            return;
        }
        const isSidecarInSharedDir = referencedDirs.has(pathKey(path.dirname(file.from), platform)) && path.basename(file.from).toLowerCase() === 'pullwave.json';
        const sharesEpisodeVideo = episodePlans.some((episode) => {
            return referencedFiles.has(pathKey(episode.oldVideoPath, platform)) && pathKey(path.dirname(file.from), platform) === pathKey(path.dirname(episode.oldVideoPath), platform);
        });
        if (isSidecarInSharedDir || sharesEpisodeVideo) {
            return;
        }
        try {
            files.removeFile(file.from);
        } catch {
            return;
        }
    });
    removeEmptyDirectories(byDepth(oldFolders), (folder) => {
        files.removeEmptyDirectory(folder);
    });
    if (useDurableCopy && db.getEpisode !== undefined && db.getAnime !== undefined) {
        const metadataDb = { getEpisode: db.getEpisode.bind(db), getAnime: db.getAnime.bind(db) };
        episodePlans.forEach((episode) => {
            refreshEpisodeMetadata(metadataDb, episode.episodeId, defaultSubtitleFileSystem, platform);
        });
    }
    return { ok: true, section: 'anime', itemId: animeId, files: allFiles.length, toVolumeId: targetVolumeId };
}

export interface MoveMangaItemOptions {
    db: Pick<MangaDb, 'getLibraryManga' | 'getChapterLocation' | 'setChapterLocations' | 'list'> & {
        checkpointFull?: MangaDb['checkpointFull'];
    };
    storage: StorageManager;
    mangaId: number;
    targetVolumeId: string;
    platform: NodeJS.Platform;
    onProgress: (progress: StorageMoveProgress) => void;
    files?: MangaMigrationFileSystem;
    readSpace?: (path: string) => Promise<SpaceSnapshot | null>;
}

function plannedMangaFiles(oldPath: string, newPath: string, files: MangaMigrationFileSystem, platform: NodeJS.Platform): PlannedFile[] {
    const path = pathFor(platform);
    const items: PlannedFile[] = [];
    if (files.isDirectory(oldPath)) {
        files.listFiles(oldPath).forEach((relative) => {
            const parts = relative.split('/');
            const from = path.join(oldPath, ...parts);
            const to = path.join(newPath, ...parts);
            items.push({ from, to, bytes: files.size(from) ?? 0 });
        });
    } else {
        items.push({ from: oldPath, to: newPath, bytes: files.size(oldPath) ?? 0 });
    }
    const targetTranslations = translationFilePaths(newPath, platform);
    translationFilePaths(oldPath, platform).forEach((from, index) => {
        if (files.exists(from)) {
            items.push({ from, to: targetTranslations[index]!, bytes: files.size(from) ?? 0 });
        }
    });
    return items;
}

export async function moveMangaItemToVolume(options: MoveMangaItemOptions): Promise<StorageMoveResponse> {
    const { db, storage, mangaId, targetVolumeId, platform } = options;
    const files = options.files ?? defaultMangaMigrationFileSystem;
    const useDurableCopy = options.files === undefined;
    const path = pathFor(platform);
    const manga = db.getLibraryManga(mangaId);
    if (manga === null) {
        return { ok: false, reason: 'not-found' };
    }
    const targetCheck = storage.checkWriteAllowed(targetVolumeId);
    if (!targetCheck.ok) {
        return { ok: false, reason: targetCheck.reason === 'not-found' ? 'not-found' : 'target-offline' };
    }
    const targetBase = storage.directoryOf(targetCheck.volume);
    if (targetBase === null) {
        return { ok: false, reason: 'target-offline' };
    }
    const downloadedChapters = manga.chapters.filter((chapter) => {
        return hasChapterFile(chapter.status) && chapter.filePath !== null;
    });
    if (downloadedChapters.length === 0) {
        return { ok: false, reason: 'not-found' };
    }

    const targetFolder = mangaDirectory(targetBase, manga.title, platform);
    const targetFolderKey = pathKey(targetFolder, platform);
    const sharesTargetFolder = db.list().some((entry) => {
        if (entry.id === mangaId) {
            return false;
        }
        return entry.chapters.some((chapter) => {
            return hasChapterFile(chapter.status) && chapter.filePath !== null && pathKey(path.dirname(chapter.filePath), platform) === targetFolderKey;
        });
    });
    const sourceVolumes = new Set<string | null>();
    const chapterPlans: Array<{
        chapterId: number;
        oldPath: string;
        oldFolder: string;
        oldVolumeId: string | null;
        oldRelativePath: string | null;
        oldSizeBytes: number | null;
        newPath: string;
        newRelativePath: string;
        files: PlannedFile[];
    }> = [];

    for (const chapter of downloadedChapters) {
        const stored = db.getChapterLocation(chapter.id);
        const resolved = storage.resolveFilePath(
            { volumeId: stored?.volumeId ?? null, relativePath: stored?.relativePath ?? null, filePath: chapter.filePath }
        );
        if (resolved.state === 'offline') {
            return { ok: false, reason: 'source-offline' };
        }
        if (resolved.path === null || !files.exists(resolved.path)) {
            return { ok: false, reason: 'not-found' };
        }
        sourceVolumes.add(resolved.volumeId);
        if (resolved.volumeId === targetVolumeId) {
            continue;
        }
        const newPath = path.join(targetFolder, path.basename(resolved.path));
        const newRelativePath = path.relative(path.resolve(targetBase), path.resolve(newPath));
        chapterPlans.push({
            chapterId: chapter.id,
            oldPath: resolved.path,
            oldFolder: path.dirname(resolved.path),
            oldVolumeId: stored?.volumeId ?? null,
            oldRelativePath: stored?.volumeId !== null && stored?.volumeId !== undefined ? (stored.relativePath ?? null) : null,
            oldSizeBytes: chapter.sizeBytes,
            newPath,
            newRelativePath,
            files: plannedMangaFiles(resolved.path, newPath, files, platform)
        });
    }

    if (chapterPlans.length === 0) {
        return { ok: false, reason: 'same-volume' };
    }
    const allFiles = chapterPlans.flatMap((chapter) => {
        return chapter.files;
    });
    if (hasFileConflict(allFiles, files.exists, platform)) {
        return { ok: false, reason: 'conflict' };
    }
    const spaceCheck = await checkFreeSpace(targetBase, totalPlannedBytes(allFiles), options.readSpace ?? (useDurableCopy ? readSpaceSnapshot : () => {
        return Promise.resolve(null);
    }));
    if (spaceCheck !== null && !spaceCheck.ok) {
        return { ok: false, reason: 'no-space', requiredBytes: spaceCheck.requiredBytes, freeBytes: spaceCheck.freeBytes };
    }

    const fromVolumeId = sourceVolumes.size === 1 ? [...sourceVolumes][0] ?? null : null;
    const copied: string[] = [];
    const created = new Set<string>();
    options.onProgress({ section: 'manga', itemId: mangaId, itemTitle: manga.title, fromVolumeId, toVolumeId: targetVolumeId, done: 0, total: allFiles.length });
    const copiedSizes = new Map<string, number>();
    let pendingTemp: string | null = null;
    try {
        for (const file of allFiles) {
            const folder = path.dirname(file.to);
            missingFolders(folder, files.exists, platform).forEach((missing) => {
                created.add(missing);
            });
            files.makeDirectory(folder);
            if (useDurableCopy) {
                const result = await copyFileDurable(file.from, file.to, (temp) => {
                    pendingTemp = temp;
                });
                copiedSizes.set(file.to, result.bytes);
            } else {
                await files.copy(file.from, file.to);
            }
            copied.push(file.to);
            options.onProgress({
                section: 'manga',
                itemId: mangaId,
                itemTitle: manga.title,
                fromVolumeId,
                toVolumeId: targetVolumeId,
                done: copied.length,
                total: allFiles.length
            });
        }
        const verified = allFiles.every((file) => {
            const original = files.size(file.from);
            const copiedSize = copiedSizes.get(file.to) ?? files.size(file.to);
            if (copiedSize !== null) {
                copiedSizes.set(file.to, copiedSize);
            }
            return original !== null && copiedSize === original;
        });
        if (!verified) {
            throw new Error('A copied file does not match the original size.');
        }
        if (useDurableCopy) {
            fsyncDirectory(targetBase);
            created.forEach((folder) => {
                fsyncDirectory(folder);
            });
        }
    } catch {
        cleanupPendingTemp(pendingTemp);
        undoCopy(copied, created, files.removeFile, files.removeEmptyDirectory);
        return { ok: false, reason: 'failed' };
    }

    let dbCommitted = false;
    try {
        db.setChapterLocations(
            chapterPlans.map((chapter) => {
                const movedSize = chapter.files
                    .filter((file) => {
                        return isInsideDirectory(file.to, chapter.newPath, platform) || file.to === chapter.newPath;
                    })
                    .reduce((total, file) => {
                        return total + (copiedSizes.get(file.to) ?? 0);
                    }, 0);
                return {
                    chapterId: chapter.chapterId,
                    volumeId: targetVolumeId,
                    relativePath: chapter.newRelativePath,
                    filePath: chapter.newPath,
                    sizeBytes: movedSize
                };
            })
        );
        dbCommitted = true;
        db.checkpointFull?.();
    } catch {
        if (!dbCommitted) {
            undoCopy(copied, created, files.removeFile, files.removeEmptyDirectory);
            return { ok: false, reason: 'failed' };
        }
        try {
            db.setChapterLocations(
                chapterPlans.map((chapter) => {
                    return {
                        chapterId: chapter.chapterId,
                        volumeId: chapter.oldVolumeId,
                        relativePath: chapter.oldRelativePath,
                        filePath: chapter.oldPath,
                        sizeBytes: chapter.oldSizeBytes
                    };
                })
            );
            undoCopy(copied, created, files.removeFile, files.removeEmptyDirectory);
        } catch {
            return { ok: false, reason: 'failed' };
        }
        return { ok: false, reason: 'failed' };
    }

    const oldFolders = new Set<string>();
    const oldMetadata = new Set<string>();
    const activeFolders = new Set<string>();
    const referencedFiles = new Set<string>();
    db.list().forEach((entry) => {
        entry.chapters.forEach((chapter) => {
            if (hasChapterFile(chapter.status) && chapter.filePath !== null) {
                activeFolders.add(pathKey(path.dirname(chapter.filePath), platform));
                referencedFiles.add(pathKey(chapter.filePath, platform));
            }
        });
    });
    chapterPlans.forEach((chapter) => {
        const oldFolderKey = pathKey(chapter.oldFolder, platform);
        const resolvedOldFolder = path.resolve(chapter.oldFolder);
        oldFolders.add(chapter.oldFolder);
        if (!activeFolders.has(oldFolderKey)) {
            oldMetadata.add(path.join(chapter.oldFolder, MANGA_METADATA_FILE));
        }
        if (files.isDirectory(chapter.oldPath)) {
            chapter.files.forEach((file) => {
                let current = path.dirname(file.from);
                while (path.resolve(current) !== resolvedOldFolder && isInsideDirectory(current, chapter.oldPath, platform)) {
                    oldFolders.add(current);
                    current = path.dirname(current);
                }
            });
            oldFolders.add(chapter.oldPath);
        }
    });
    const referencedSidecarsByChapter = new Map<string, Set<string>>();
    chapterPlans.forEach((chapter) => {
        const chapterOldKey = pathKey(chapter.oldPath, platform);
        if (!referencedFiles.has(chapterOldKey)) {
            return;
        }
        const sidecarKeys = new Set(
            translationFilePaths(chapter.oldPath, platform).map((sidecar) => {
                return pathKey(sidecar, platform);
            })
        );
        referencedSidecarsByChapter.set(chapterOldKey, sidecarKeys);
    });
    allFiles.forEach((file) => {
        const fromKey = pathKey(file.from, platform);
        const matchesReferencedChapter = chapterPlans.some((chapter) => {
            const chapterOldKey = pathKey(chapter.oldPath, platform);
            const sidecarKeys = referencedSidecarsByChapter.get(chapterOldKey);
            if (sidecarKeys === undefined) {
                return false;
            }
            return fromKey === chapterOldKey || isInsideDirectory(file.from, chapter.oldPath, platform) || sidecarKeys.has(fromKey);
        });
        if (referencedFiles.has(fromKey) || matchesReferencedChapter) {
            return;
        }
        try {
            files.removeFile(file.from);
        } catch {
            return;
        }
    });
    oldMetadata.forEach((metaPath) => {
        if (files.exists(metaPath)) {
            try {
                files.removeFile(metaPath);
            } catch {
                return;
            }
        }
    });
    removeEmptyDirectories(byDepth(oldFolders), (folder) => {
        files.removeEmptyDirectory(folder);
    });
    if (useDurableCopy && !sharesTargetFolder) {
        const updatedManga = db.getLibraryManga(mangaId);
        if (updatedManga !== null) {
            refreshMangaMetadataFor(updatedManga, undefined, platform);
        }
    }
    return { ok: true, section: 'manga', itemId: mangaId, files: allFiles.length, toVolumeId: targetVolumeId };
}
