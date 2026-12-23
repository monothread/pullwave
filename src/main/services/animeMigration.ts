import { copyFileSync, constants, existsSync, mkdirSync, rmdirSync, rmSync, statSync } from 'node:fs';
import { posix, win32 } from 'node:path';
import type { AnimeEpisodeRecord, AnimeMigrationFailure, AnimeMigrationProgress, LibraryAnime } from '@shared/anime';
import type { AnimeDb } from './animeDb';
import { checkFreeSpace, readSpaceSnapshot, type SpaceSnapshot } from './storage/freeSpace';
import {
    animeDownloadDirectory,
    animeFolderOf,
    episodeDownloadDirectory,
    episodeFolderOf,
    filesOfEpisode,
    isInsideDirectory,
    METADATA_FILE_NAME,
    pathKey,
    removeEmptyDirectories,
    seasonDownloadDirectory,
    seriesFolderOf
} from './animeFiles';

export interface MigrationFileSystem {
    size: (path: string) => number | null;
    exists: (path: string) => boolean;
    makeDirectory: (path: string) => void;
    copy: (from: string, to: string) => Promise<void>;
    removeFile: (path: string) => void;
    removeEmptyDirectory: (path: string) => void;
}

export const defaultMigrationFileSystem: MigrationFileSystem = {
    size: (path) => {
        try {
            const stats = statSync(path);
            return stats.isFile() ? stats.size : null;
        } catch {
            return null;
        }
    },
    exists: (path) => {
        return existsSync(path);
    },
    makeDirectory: (path) => {
        mkdirSync(path, { recursive: true });
    },
    copy: (from, to) => {
        return new Promise((resolve, reject) => {
            setImmediate(() => {
                try {
                    copyFileSync(from, to, constants.COPYFILE_EXCL);
                    resolve();
                } catch (error) {
                    reject(error instanceof Error ? error : new Error(String(error)));
                }
            });
        });
    },
    removeFile: (path) => {
        rmSync(path, { force: true });
    },
    removeEmptyDirectory: (path) => {
        rmdirSync(path);
    }
};

export interface MigrationDependencies {
    db: Pick<AnimeDb, 'list' | 'relinkEpisodes'>;
    filesOf?: (videoPath: string) => string[];
    files?: MigrationFileSystem;
    shouldInclude?: (episode: AnimeEpisodeRecord) => boolean;
    readSpace?: (path: string) => Promise<SpaceSnapshot | null>;
    platform: NodeJS.Platform;
    currentDirectory: string;
    newDirectory: string;
    saveDirectory: (directory: string) => void;
    onProgress: (progress: AnimeMigrationProgress) => void;
}

export type MigrationOutcome = { ok: true; episodes: number; files: number } | { ok: false; reason: Exclude<AnimeMigrationFailure, 'cancelled' | 'busy'> };

interface PlannedFile {
    from: string;
    to: string;
}

interface PlannedEpisode {
    episodeId: number;
    number: string;
    oldVideoPath: string;
    oldSizeBytes: number | null;
    newVideoPath: string;
    files: PlannedFile[];
}

function pathFor(platform: NodeJS.Platform): typeof posix {
    return platform === 'win32' ? win32 : posix;
}

function newEpisodeFolder(anime: LibraryAnime, number: string, newDirectory: string, platform: NodeJS.Platform): string {
    const folder =
        anime.series !== null && anime.season !== null
            ? seasonDownloadDirectory(newDirectory, anime.series, anime.season, anime.title, platform)
            : animeDownloadDirectory(newDirectory, anime.title, platform);
    return episodeDownloadDirectory(folder, number, platform);
}

function withoutRepeats(planned: readonly PlannedFile[], platform: NodeJS.Platform): PlannedFile[] {
    const seen = new Set<string>();
    return planned.filter((file) => {
        const key = pathKey(file.to, platform);
        if (seen.has(key)) {
            return false;
        }
        seen.add(key);
        return true;
    });
}

function planEpisodes(library: readonly LibraryAnime[], dependencies: MigrationDependencies, files: MigrationFileSystem): PlannedEpisode[] {
    const { platform, newDirectory, shouldInclude } = dependencies;
    const path = pathFor(platform);
    const filesOf =
        dependencies.filesOf ??
        ((videoPath: string): string[] => {
            return filesOfEpisode(videoPath, undefined, platform);
        });
    return library.flatMap((anime) => {
        return anime.episodes.flatMap((episode) => {
            if (episode.status !== 'done' || episode.filePath === null || (shouldInclude !== undefined && !shouldInclude(episode)) || files.size(episode.filePath) === null) {
                return [];
            }
            const folder = newEpisodeFolder(anime, episode.number, newDirectory, platform);
            const planned = withoutRepeats(
                filesOf(episode.filePath)
                    .filter((file) => {
                        return files.exists(file);
                    })
                    .map((file) => {
                        return { from: file, to: path.join(folder, path.basename(file)) };
                    }),
                platform
            );
            return [
                {
                    episodeId: episode.id,
                    number: episode.number,
                    oldVideoPath: episode.filePath,
                    oldSizeBytes: episode.sizeBytes,
                    newVideoPath: path.join(folder, path.basename(episode.filePath)),
                    files: planned
                }
            ];
        });
    });
}

function hasConflict(episodes: readonly PlannedEpisode[], files: MigrationFileSystem, platform: NodeJS.Platform): boolean {
    const destinations = new Set<string>();
    return episodes
        .flatMap((episode) => {
            return episode.files;
        })
        .some((file) => {
            const key = pathKey(file.to, platform);
            if (destinations.has(key) || files.exists(file.to)) {
                return true;
            }
            destinations.add(key);
            return false;
        });
}

function missingFolders(directory: string, files: MigrationFileSystem, platform: NodeJS.Platform): string[] {
    const missing: string[] = [];
    let current = directory;
    const path = pathFor(platform);
    while (!files.exists(current) && path.dirname(current) !== current) {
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

function undoCopy(copied: readonly string[], created: ReadonlySet<string>, files: MigrationFileSystem): void {
    copied.forEach((file) => {
        try {
            files.removeFile(file);
        } catch {
            return;
        }
    });
    byDepth(created).forEach((folder) => {
        try {
            files.removeEmptyDirectory(folder);
        } catch {
            return;
        }
    });
}

function copiesAreComplete(episodes: readonly PlannedEpisode[], files: MigrationFileSystem): boolean {
    return episodes
        .flatMap((episode) => {
            return episode.files;
        })
        .every((file) => {
            const original = files.size(file.from);
            return original !== null && files.size(file.to) === original;
        });
}

function foldersToClean(episodes: readonly PlannedEpisode[], dependencies: MigrationDependencies): string[] {
    const { platform, currentDirectory } = dependencies;
    const folders = new Set<string>();
    episodes.forEach((episode) => {
        const episodeFolder = episodeFolderOf(episode.oldVideoPath, episode.number, platform);
        const animeFolder = animeFolderOf(episode.oldVideoPath, episode.number, platform);
        const seriesFolder = seriesFolderOf(animeFolder, platform);
        const ownFolders = episodeFolder === null && !isInsideDirectory(animeFolder, currentDirectory, platform) ? [] : [animeFolder, seriesFolder];
        [episodeFolder, ...ownFolders].forEach((folder) => {
            if (folder !== null) {
                folders.add(folder);
            }
        });
    });
    const currentKey = pathKey(currentDirectory, platform);
    return [
        ...byDepth(folders).filter((folder) => {
            return pathKey(folder, platform) !== currentKey;
        }),
        currentDirectory
    ];
}

export async function migrateAnimeFolder(dependencies: MigrationDependencies): Promise<MigrationOutcome> {
    const { db, platform, currentDirectory, newDirectory } = dependencies;
    const files = dependencies.files ?? defaultMigrationFileSystem;
    const path = pathFor(platform);
    if (pathKey(newDirectory, platform) === pathKey(currentDirectory, platform)) {
        return { ok: false, reason: 'same' };
    }
    if (isInsideDirectory(newDirectory, currentDirectory, platform)) {
        return { ok: false, reason: 'inside' };
    }
    const episodes = planEpisodes(db.list(), dependencies, files);
    if (hasConflict(episodes, files, platform)) {
        return { ok: false, reason: 'conflict' };
    }
    const plan = episodes.flatMap((episode) => {
        return episode.files;
    });
    const totalBytes = plan.reduce((sum, file) => {
        return sum + (files.size(file.from) ?? 0);
    }, 0);
    const spaceCheck = await checkFreeSpace(newDirectory, totalBytes, dependencies.readSpace ?? (dependencies.files === undefined ? readSpaceSnapshot : () => {
        return Promise.resolve(null);
    }));
    if (spaceCheck !== null && !spaceCheck.ok) {
        return { ok: false, reason: 'no-space' };
    }
    const copied: string[] = [];
    const created = new Set<string>();
    dependencies.onProgress({ done: 0, total: plan.length });
    try {
        for (const file of plan) {
            const folder = path.dirname(file.to);
            missingFolders(folder, files, platform).forEach((missing) => {
                created.add(missing);
            });
            files.makeDirectory(folder);
            await files.copy(file.from, file.to);
            copied.push(file.to);
            dependencies.onProgress({ done: copied.length, total: plan.length });
        }
        if (!copiesAreComplete(episodes, files)) {
            throw new Error('A copy is not like its original.');
        }
    } catch {
        undoCopy(copied, created, files);
        return { ok: false, reason: 'failed' };
    }
    try {
        db.relinkEpisodes(
            episodes.map((episode) => {
                return { episodeId: episode.episodeId, filePath: episode.newVideoPath, sizeBytes: files.size(episode.newVideoPath) };
            })
        );
        dependencies.saveDirectory(newDirectory);
    } catch {
        try {
            db.relinkEpisodes(
                episodes.map((episode) => {
                    return { episodeId: episode.episodeId, filePath: episode.oldVideoPath, sizeBytes: episode.oldSizeBytes };
                })
            );
        } catch {
            return { ok: false, reason: 'failed' };
        }
        undoCopy(copied, created, files);
        return { ok: false, reason: 'failed' };
    }
    const remainingFolders = new Set<string>();
    db.list().forEach((anime) => {
        anime.episodes.forEach((episode) => {
            if (episode.status === 'done' && episode.filePath !== null) {
                remainingFolders.add(pathKey(path.dirname(episode.filePath), platform));
            }
        });
    });
    const oldFilesToRemove = plan.filter((file) => {
        if (path.basename(file.from).toLowerCase() !== METADATA_FILE_NAME.toLowerCase()) {
            return true;
        }
        return !remainingFolders.has(pathKey(path.dirname(file.from), platform));
    });
    removeOldFiles(oldFilesToRemove, foldersToClean(episodes, dependencies), files);
    return { ok: true, episodes: episodes.length, files: plan.length };
}

function removeOldFiles(plan: readonly PlannedFile[], folders: readonly string[], files: MigrationFileSystem): void {
    plan.forEach((file) => {
        try {
            files.removeFile(file.from);
        } catch {
            return;
        }
    });
    removeEmptyDirectories(folders, (folder) => {
        files.removeEmptyDirectory(folder);
    });
}
