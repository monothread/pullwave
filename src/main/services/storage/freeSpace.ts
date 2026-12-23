import { lstat, statfs } from 'node:fs/promises';
import { dirname } from 'node:path';
import { STORAGE_SAFETY_MARGIN_BYTES } from '@shared/storage';

export interface SpaceSnapshot {
    totalBytes: number;
    freeBytes: number;
}

export type FreeSpaceCheck =
    | { ok: true; freeBytes: number; totalBytes: number }
    | { ok: false; requiredBytes: number; freeBytes: number };

async function existingAncestor(directory: string): Promise<string> {
    let current = directory;
    for (;;) {
        try {
            await lstat(current);
            return current;
        } catch {
            const parent = dirname(current);
            if (parent === current) {
                return current;
            }
            current = parent;
        }
    }
}

export async function readSpaceSnapshot(directory: string): Promise<SpaceSnapshot | null> {
    try {
        const stats = await statfs(await existingAncestor(directory));
        return {
            totalBytes: stats.blocks * stats.bsize,
            freeBytes: stats.bavail * stats.bsize
        };
    } catch {
        return null;
    }
}

export async function checkFreeSpace(
    directory: string,
    requiredBytes: number,
    readSpace: (path: string) => Promise<SpaceSnapshot | null> = readSpaceSnapshot,
    marginBytes: number = STORAGE_SAFETY_MARGIN_BYTES
): Promise<FreeSpaceCheck | null> {
    const space = await readSpace(directory);
    if (space === null) {
        return null;
    }
    const needed = Math.max(0, requiredBytes) + Math.max(0, marginBytes);
    if (space.freeBytes < needed) {
        return { ok: false, requiredBytes: needed, freeBytes: space.freeBytes };
    }
    return { ok: true, freeBytes: space.freeBytes, totalBytes: space.totalBytes };
}
