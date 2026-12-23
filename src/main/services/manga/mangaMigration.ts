import { copyFileSync, constants, existsSync, mkdirSync, readdirSync, renameSync, rmdirSync, rmSync, statSync } from 'node:fs';
import { posix, win32 } from 'node:path';
import { hasChapterFile } from '@shared/manga';
import type { LibraryManga, MangaChapterRecord, MangaMigrationFailure, MangaMigrationProgress } from '@shared/manga';
import { isInsideDirectory, pathKey, relativeInsideDirectory, removeEmptyDirectories } from '../animeFiles';
import type { MangaDb } from './mangaDb';
import { checkFreeSpace, readSpaceSnapshot, type SpaceSnapshot } from '../storage/freeSpace';
import { chapterWorkDirectory } from './mangaFiles';
import { MANGA_METADATA_FILE } from './mangaMetadata';
import { translationFilePaths } from './mangaTranslationFiles';

export interface MangaMigrationFileSystem {
    size: (path: string) => number | null;
    exists: (path: string) => boolean;
    isDirectory: (path: string) => boolean;
    listFiles: (directory: string) => string[];
    makeDirectory: (path: string) => void;
    copy: (from: string, to: string) => Promise<void>;
    removeFile: (path: string) => void;
    removeEmptyDirectory: (path: string) => void;
    rename: (from: string, to: string) => void;
}

function listRecursively(directory: string, prefix: string): string[] {
    return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
        const relative = prefix.length > 0 ? `${prefix}/${entry.name}` : entry.name;
        return entry.isDirectory() ? listRecursively(`${directory}/${entry.name}`, relative) : [relative];
    });
}

export const defaultMangaMigrationFileSystem: MangaMigrationFileSystem = {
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
    isDirectory: (path) => {
        try {
            return statSync(path).isDirectory();
        } catch {
            return false;
        }
    },
    listFiles: (directory) => {
        return listRecursively(directory, '');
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
    },
    rename: (from, to) => {
        renameSync(from, to);
    }
};

export interface MangaMigrationDependencies {
    db: Pick<MangaDb, 'list' | 'relinkChapters'>;
    files?: MangaMigrationFileSystem;
    readSpace?: (path: string) => Promise<SpaceSnapshot | null>;
    shouldInclude?: (chapter: MangaChapterRecord) => boolean;
    platform: NodeJS.Platform;
    currentDirectory: string;
    newDirectory: string;
    saveDirectory: (directory: string) => void;
    onProgress: (progress: MangaMigrationProgress) => void;
}

export type MangaMigrationOutcome = { ok: true; chapters: number; files: number } | { ok: false; reason: Exclude<MangaMigrationFailure, 'cancelled' | 'busy'> };

interface PlannedFile {
    from: string;
    to: string;
}

interface PlannedChapter {
    chapterId: number;
    oldPath: string;
    oldSizeBytes: number | null;
    newPath: string;
    oldMangaFolder: string;
    files: PlannedFile[];
    translations: PlannedFile[];
}

function pathFor(platform: NodeJS.Platform): typeof posix {
    return platform === 'win32' ? win32 : posix;
}

function filesOfChapter(oldPath: string, newPath: string, files: MangaMigrationFileSystem, platform: NodeJS.Platform): PlannedFile[] {
    const path = pathFor(platform);
    if (!files.isDirectory(oldPath)) {
        return [{ from: oldPath, to: newPath }];
    }
    return files.listFiles(oldPath).map((relative) => {
        const parts = relative.split('/');
        return { from: path.join(oldPath, ...parts), to: path.join(newPath, ...parts) };
    });
}

function translationsOfChapter(oldPath: string, newPath: string, files: MangaMigrationFileSystem, platform: NodeJS.Platform): PlannedFile[] {
    const destinations = translationFilePaths(newPath, platform);
    return translationFilePaths(oldPath, platform).flatMap((from, index) => {
        return files.exists(from) ? [{ from, to: destinations[index] as string }] : [];
    });
}

function plannedFiles(chapters: readonly PlannedChapter[]): PlannedFile[] {
    return chapters.flatMap((chapter) => {
        return [...chapter.files, ...chapter.translations];
    });
}

function planChapters(library: readonly LibraryManga[], dependencies: MangaMigrationDependencies, files: MangaMigrationFileSystem): PlannedChapter[] {
    const { platform, currentDirectory, newDirectory, shouldInclude } = dependencies;
    const path = pathFor(platform);
    return library.flatMap((manga) => {
        return manga.chapters.flatMap((chapter: MangaChapterRecord) => {
            const oldPath = chapter.filePath;
            if (shouldInclude !== undefined && !shouldInclude(chapter)) {
                return [];
            }
            if (!hasChapterFile(chapter.status) || oldPath === null || !files.exists(oldPath) || !isInsideDirectory(oldPath, currentDirectory, platform)) {
                return [];
            }
            const oldMangaFolder = path.dirname(oldPath);
            const relative = relativeInsideDirectory(oldPath, currentDirectory, platform);
            if (relative === null) {
                return [];
            }
            const newPath = path.join(newDirectory, relative);
            return [{ chapterId: chapter.id, oldPath, oldSizeBytes: chapter.sizeBytes, newPath, oldMangaFolder, files: filesOfChapter(oldPath, newPath, files, platform), translations: translationsOfChapter(oldPath, newPath, files, platform) }];
        });
    });
}

function hasConflict(chapters: readonly PlannedChapter[], files: MangaMigrationFileSystem, platform: NodeJS.Platform): boolean {
    const destinations = new Set<string>();
    return plannedFiles(chapters).some((file) => {
        const key = pathKey(file.to, platform);
        if (destinations.has(key) || files.exists(file.to)) {
            return true;
        }
        destinations.add(key);
        return false;
    });
}

function missingFolders(directory: string, files: MangaMigrationFileSystem, platform: NodeJS.Platform): string[] {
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

function undoCopy(copied: readonly string[], created: ReadonlySet<string>, files: MangaMigrationFileSystem): void {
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

function copiesAreComplete(chapters: readonly PlannedChapter[], files: MangaMigrationFileSystem): boolean {
    return plannedFiles(chapters).every((file) => {
        const original = files.size(file.from);
        return original !== null && files.size(file.to) === original;
    });
}

function sizeOfMoved(chapter: PlannedChapter, files: MangaMigrationFileSystem): number | null {
    const sizes = chapter.files.map((file) => {
        return files.size(file.to);
    });
    return sizes.every((size): size is number => {
        return size !== null;
    })
        ? sizes.reduce((total, size) => {
              return total + size;
          }, 0)
        : null;
}

function foldersToClean(chapters: readonly PlannedChapter[], files: MangaMigrationFileSystem, dependencies: MangaMigrationDependencies): string[] {
    const path = pathFor(dependencies.platform);
    const folders = new Set<string>();
    chapters.forEach((chapter) => {
        folders.add(chapter.oldMangaFolder);
        if (files.isDirectory(chapter.oldPath)) {
            chapter.files.forEach((file) => {
                let current = path.dirname(file.from);
                while (path.resolve(current) !== path.resolve(chapter.oldMangaFolder) && isInsideDirectory(current, chapter.oldPath, dependencies.platform)) {
                    folders.add(current);
                    current = path.dirname(current);
                }
            });
            folders.add(chapter.oldPath);
        }
    });
    const currentKey = pathKey(dependencies.currentDirectory, dependencies.platform);
    return [
        ...byDepth(folders).filter((folder) => {
            return pathKey(folder, dependencies.platform) !== currentKey;
        }),
        dependencies.currentDirectory
    ];
}

export async function migrateMangaFolder(dependencies: MangaMigrationDependencies): Promise<MangaMigrationOutcome> {
    const { db, platform, currentDirectory, newDirectory } = dependencies;
    const files = dependencies.files ?? defaultMangaMigrationFileSystem;
    const path = pathFor(platform);
    if (pathKey(newDirectory, platform) === pathKey(currentDirectory, platform)) {
        return { ok: false, reason: 'same' };
    }
    if (isInsideDirectory(newDirectory, currentDirectory, platform)) {
        return { ok: false, reason: 'inside' };
    }
    const chapters = planChapters(db.list(), dependencies, files);
    if (hasConflict(chapters, files, platform)) {
        return { ok: false, reason: 'conflict' };
    }
    const plan = plannedFiles(chapters);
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
        if (!copiesAreComplete(chapters, files)) {
            throw new Error('A copy is not like its original.');
        }
    } catch {
        undoCopy(copied, created, files);
        return { ok: false, reason: 'failed' };
    }
    try {
        db.relinkChapters(
            chapters.map((chapter) => {
                return { chapterId: chapter.chapterId, filePath: chapter.newPath, sizeBytes: sizeOfMoved(chapter, files) };
            })
        );
        dependencies.saveDirectory(newDirectory);
    } catch {
        try {
            db.relinkChapters(
                chapters.map((chapter) => {
                    return { chapterId: chapter.chapterId, filePath: chapter.oldPath, sizeBytes: chapter.oldSizeBytes };
                })
            );
        } catch {
            return { ok: false, reason: 'failed' };
        }
        undoCopy(copied, created, files);
        return { ok: false, reason: 'failed' };
    }
    const remainingMangaFolders = new Set<string>();
    db.list().forEach((manga) => {
        manga.chapters.forEach((chapter) => {
            if (hasChapterFile(chapter.status) && chapter.filePath !== null) {
                remainingMangaFolders.add(pathKey(path.dirname(chapter.filePath), platform));
            }
        });
    });
    const oldMetadata = [...new Set(chapters.map((chapter) => {
        return path.join(chapter.oldMangaFolder, MANGA_METADATA_FILE);
    }))].filter((metaPath) => {
        return files.exists(metaPath) && !remainingMangaFolders.has(pathKey(path.dirname(metaPath), platform));
    });
    removeOldFiles(
        [
            ...plan,
            ...oldMetadata.map((from) => {
                return { from, to: from };
            })
        ],
        foldersToClean(chapters, files, dependencies),
        files
    );
    return { ok: true, chapters: chapters.length, files: plan.length };
}

function removeOldFiles(plan: readonly PlannedFile[], folders: readonly string[], files: MangaMigrationFileSystem): void {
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

export interface MangaFolderRenameDependencies {
    db: Pick<MangaDb, 'relinkChapters' | 'relinkFolder' | 'outputPathOf'>;
    files?: MangaMigrationFileSystem;
    platform: NodeJS.Platform;
    manga: LibraryManga;
    currentFolder: string;
    newFolder: string;
}

export type MangaFolderRenameOutcome = { ok: true } | { ok: false; reason: 'conflict' | 'failed' };

interface FolderLinks {
    chapters: Array<{ chapterId: number; filePath: string; sizeBytes: number | null }>;
    outputs: Array<{ chapterId: number; outputPath: string }>;
}

function isSameFolder(first: string, second: string, platform: NodeJS.Platform): boolean {
    return pathKey(first, platform) === pathKey(second, platform);
}

function movedInto(target: string, dependencies: MangaFolderRenameDependencies): string | null {
    const { currentFolder, newFolder, platform } = dependencies;
    if (!isInsideDirectory(target, currentFolder, platform)) {
        return null;
    }
    const relative = relativeInsideDirectory(target, currentFolder, platform);
    if (relative === null) {
        return null;
    }
    const path = pathFor(platform);
    return path.join(newFolder, relative);
}

function folderLinks(dependencies: MangaFolderRenameDependencies): FolderLinks {
    const links: FolderLinks = { chapters: [], outputs: [] };
    dependencies.manga.chapters.forEach((chapter) => {
        const filePath = chapter.filePath !== null && hasChapterFile(chapter.status) ? movedInto(chapter.filePath, dependencies) : null;
        if (filePath !== null) {
            links.chapters.push({ chapterId: chapter.id, filePath, sizeBytes: chapter.sizeBytes });
        }
        const outputPath = dependencies.db.outputPathOf(chapter.id);
        const movedOutput = outputPath === null ? null : movedInto(outputPath, dependencies);
        if (movedOutput !== null) {
            links.outputs.push({ chapterId: chapter.id, outputPath: movedOutput });
        }
    });
    return links;
}

function renameWholeFolder(dependencies: MangaFolderRenameDependencies, files: MangaMigrationFileSystem): MangaFolderRenameOutcome | null {
    const { db, currentFolder, newFolder } = dependencies;
    if (!files.exists(currentFolder) || files.exists(newFolder)) {
        return null;
    }
    const links = folderLinks(dependencies);
    try {
        files.rename(currentFolder, newFolder);
    } catch {
        return null;
    }
    try {
        db.relinkFolder(links);
        return { ok: true };
    } catch {
        renameBack(dependencies, files);
        return { ok: false, reason: 'failed' };
    }
}

function renameBack(dependencies: MangaFolderRenameDependencies, files: MangaMigrationFileSystem): void {
    try {
        files.rename(dependencies.newFolder, dependencies.currentFolder);
    } catch {
        return;
    }
}

async function copyFolder(dependencies: MangaFolderRenameDependencies, files: MangaMigrationFileSystem): Promise<MangaFolderRenameOutcome> {
    const outcome = await migrateMangaFolder({
        db: {
            list: () => {
                return [dependencies.manga];
            },
            relinkChapters: (updates) => {
                dependencies.db.relinkChapters(updates);
            }
        },
        files,
        platform: dependencies.platform,
        currentDirectory: dependencies.currentFolder,
        newDirectory: dependencies.newFolder,
        saveDirectory: () => {
            return undefined;
        },
        onProgress: () => {
            return undefined;
        }
    });
    if (!outcome.ok && outcome.reason !== 'same') {
        return { ok: false, reason: outcome.reason === 'conflict' ? 'conflict' : 'failed' };
    }
    await moveCutShortWork(dependencies, files);
    return { ok: true };
}

interface WorkMove {
    from: string;
    to: string;
}

async function moveWork(move: WorkMove, files: MangaMigrationFileSystem, platform: NodeJS.Platform): Promise<boolean> {
    if (!files.exists(move.from)) {
        return true;
    }
    if (files.exists(move.to)) {
        return false;
    }
    const path = pathFor(platform);
    try {
        files.makeDirectory(path.dirname(move.to));
        files.rename(move.from, move.to);
        return true;
    } catch (error) {
        const code = typeof error === 'object' && error !== null && 'code' in error ? String((error as { code: unknown }).code) : '';
        if (code !== 'EXDEV') {
            return false;
        }
    }
    const copied: string[] = [];
    const created = new Set<string>();
    try {
        const items = files.isDirectory(move.from)
            ? files.listFiles(move.from).map((relative) => {
                  const parts = relative.split('/');
                  return { from: path.join(move.from, ...parts), to: path.join(move.to, ...parts) };
              })
            : [{ from: move.from, to: move.to }];
        for (const item of items) {
            const folder = path.dirname(item.to);
            missingFolders(folder, files, platform).forEach((missing) => {
                created.add(missing);
            });
            files.makeDirectory(folder);
            await files.copy(item.from, item.to);
            copied.push(item.to);
        }
        const ok = items.every((item) => {
            const size = files.size(item.from);
            return size !== null && files.size(item.to) === size;
        });
        if (!ok) {
            throw new Error('Work copy size mismatch.');
        }
        items.forEach((item) => {
            try {
                files.removeFile(item.from);
            } catch {
                return;
            }
        });
        if (files.isDirectory(move.from)) {
            const nested = new Set<string>([move.from]);
            const resolvedMoveFrom = path.resolve(move.from);
            items.forEach((item) => {
                let current = path.dirname(item.from);
                while (path.resolve(current) !== resolvedMoveFrom && current !== path.dirname(current)) {
                    nested.add(current);
                    current = path.dirname(current);
                }
            });
            const ordered = [...nested].sort((first, second) => {
                return second.length - first.length;
            });
            removeEmptyDirectories(ordered, (folder) => {
                files.removeEmptyDirectory(folder);
            });
        }
        return true;
    } catch {
        undoCopy(copied, created, files);
        return false;
    }
}

async function moveCutShortWork(dependencies: MangaFolderRenameDependencies, files: MangaMigrationFileSystem): Promise<void> {
    const { db, platform, currentFolder } = dependencies;
    const moved: Array<{ link: { chapterId: number; outputPath: string }; move: WorkMove }> = [];
    for (const link of folderLinks(dependencies).outputs) {
        const outputPath = db.outputPathOf(link.chapterId);
        const move = outputPath === null ? null : { from: chapterWorkDirectory(outputPath), to: chapterWorkDirectory(link.outputPath) };
        if (move !== null && (await moveWork(move, files, platform))) {
            moved.push({ link, move });
        }
    }
    if (moved.length === 0) {
        return;
    }
    try {
        db.relinkFolder({
            chapters: [],
            outputs: moved.map((item) => {
                return item.link;
            })
        });
    } catch {
        for (const item of moved) {
            await moveWork({ from: item.move.to, to: item.move.from }, files, platform);
        }
        return;
    }
    removeEmptyDirectories([currentFolder], (folder) => {
        files.removeEmptyDirectory(folder);
    });
}

export async function renameMangaFolder(dependencies: MangaFolderRenameDependencies): Promise<MangaFolderRenameOutcome> {
    if (isSameFolder(dependencies.currentFolder, dependencies.newFolder, dependencies.platform)) {
        return { ok: true };
    }
    const files = dependencies.files ?? defaultMangaMigrationFileSystem;
    return renameWholeFolder(dependencies, files) ?? copyFolder(dependencies, files);
}
