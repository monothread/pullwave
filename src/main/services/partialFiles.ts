import { readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';

export interface DirectoryEntry {
    name: string;
    isFile: boolean;
}

export type ListDirectory = (dir: string) => DirectoryEntry[];

const LEFTOVER_SUFFIX = '(?:\\.part|\\.ytdl|\\.part-Frag\\d+(?:\\.part)?)';

function escapeForPattern(text: string): string {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function defaultListDirectory(dir: string): DirectoryEntry[] {
    try {
        return readdirSync(dir, { withFileTypes: true }).map((entry) => {
            return { name: entry.name, isFile: entry.isFile() };
        });
    } catch {
        return [];
    }
}

export function findPartialFiles(finalPath: string, listDirectory: ListDirectory = defaultListDirectory): string[] {
    const name = basename(finalPath);
    const extension = extname(name);
    const stem = extension.length > 0 ? name.slice(0, -extension.length) : name;
    if (stem.length === 0) {
        return [];
    }
    const sameName = new RegExp(`^${escapeForPattern(name)}${LEFTOVER_SUFFIX}$`);
    const perFormat = new RegExp(`^${escapeForPattern(stem)}\\.f[A-Za-z0-9_-]+\\.[A-Za-z0-9]+${LEFTOVER_SUFFIX}$`);
    const dir = dirname(finalPath);
    return listDirectory(dir)
        .filter((entry) => {
            return entry.isFile && (sameName.test(entry.name) || perFormat.test(entry.name));
        })
        .map((entry) => {
            return join(dir, entry.name);
        });
}

const DOWNLOAD_LEFTOVER = /\.(?:part|ytdl)$|\.part-Frag\d+$|^\.pullwave-server$|\.mp4\.(?:video|audio|joined)\.mp4$/;

export function removeDownloadLeftovers(directory: string, listDirectory: ListDirectory = defaultListDirectory): void {
    removeFiles(
        listDirectory(directory)
            .filter((entry) => {
                return entry.isFile && DOWNLOAD_LEFTOVER.test(entry.name);
            })
            .map((entry) => {
                return join(directory, entry.name);
            })
    );
}

export function isSameFile(first: string, second: string): boolean {
    const [one, other] = [first, second].map((path) => {
        return statSync(path, { bigint: true, throwIfNoEntry: false });
    });
    return one !== undefined && other !== undefined && one.dev === other.dev && one.ino === other.ino;
}

export function moveFilesVideoLast(from: string, to: string): void {
    const names = readdirSync(from).sort((first, second) => {
        return Number(extname(first) === '.mp4') - Number(extname(second) === '.mp4');
    });
    names.forEach((name) => {
        renameSync(join(from, name), join(to, name));
    });
}

export function removeFiles(paths: readonly string[], remove: (path: string) => void = defaultRemove): void {
    paths.forEach((path) => {
        try {
            remove(path);
        } catch {
            return;
        }
    });
}

function defaultRemove(path: string): void {
    rmSync(path, { force: true });
}
