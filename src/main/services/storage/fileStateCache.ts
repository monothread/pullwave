import type { StorageManager, VolumeStatus } from './storageManager';

export const DEFAULT_FILE_STATE_TTL_MS = 5000;

export interface FileState {
    fileMissing: boolean;
    volumeOffline: boolean;
}

export interface FileStateRecord {
    id: number;
    filePath: string | null;
    volumeId: string | null;
    relativePath: string | null;
}

interface CachedFileState {
    filePath: string | null;
    volumeId: string | null;
    relativePath: string | null;
    checkedAt: number;
    state: FileState;
}

export interface FileStateCacheOptions {
    ttlMs?: number;
    now?: () => number;
}

export class FileStateCache {
    private readonly entries = new Map<number, CachedFileState>();
    private cachedStatuses: Map<string, VolumeStatus> | null = null;
    private statusesCheckedAt = 0;
    private readonly ttlMs: number;
    private readonly now: () => number;

    constructor(
        private readonly storage: Pick<StorageManager, 'snapshotStatuses' | 'resolveFilePath'> | undefined,
        private readonly exists: (path: string) => boolean,
        options: FileStateCacheOptions = {}
    ) {
        this.ttlMs = options.ttlMs ?? DEFAULT_FILE_STATE_TTL_MS;
        this.now = options.now ?? Date.now;
    }

    resolve(record: FileStateRecord): FileState {
        const at = this.now();
        const cached = this.getFresh(record, at);
        if (cached !== null) {
            return cached;
        }
        const computed = this.compute(record, this.statuses(at));
        this.set(record, computed, at);
        return computed;
    }

    resolveMany(records: readonly FileStateRecord[]): Map<number, FileState> {
        const result = new Map<number, FileState>();
        if (records.length === 0) {
            return result;
        }
        const at = this.now();
        let statuses: Map<string, VolumeStatus> | undefined;
        records.forEach((record) => {
            const cached = this.getFresh(record, at);
            if (cached !== null) {
                result.set(record.id, cached);
                return;
            }
            if (statuses === undefined && this.storage !== undefined && record.filePath !== null) {
                statuses = this.statuses(at);
            }
            const computed = this.compute(record, statuses);
            this.set(record, computed, at);
            result.set(record.id, computed);
        });
        return result;
    }

    invalidate(id: number): void {
        this.entries.delete(id);
        this.cachedStatuses = null;
        this.statusesCheckedAt = 0;
    }

    invalidateAll(): void {
        this.entries.clear();
        this.cachedStatuses = null;
        this.statusesCheckedAt = 0;
    }

    private isFresh(checkedAt: number, at: number): boolean {
        return at - checkedAt < this.ttlMs;
    }

    private getFresh(record: FileStateRecord, at: number): FileState | null {
        const cached = this.entries.get(record.id);
        if (cached === undefined) {
            return null;
        }
        const sameLocation =
            cached.filePath === record.filePath &&
            cached.volumeId === record.volumeId &&
            cached.relativePath === record.relativePath;
        if (!sameLocation || !this.isFresh(cached.checkedAt, at)) {
            return null;
        }
        return cached.state;
    }

    private set(record: FileStateRecord, state: FileState, at: number): void {
        this.entries.set(record.id, {
            filePath: record.filePath,
            volumeId: record.volumeId,
            relativePath: record.relativePath,
            checkedAt: at,
            state
        });
    }

    private statuses(at: number): Map<string, VolumeStatus> | undefined {
        if (this.storage === undefined) {
            return undefined;
        }
        if (this.cachedStatuses === null || !this.isFresh(this.statusesCheckedAt, at)) {
            this.cachedStatuses = this.storage.snapshotStatuses();
            this.statusesCheckedAt = at;
        }
        return this.cachedStatuses;
    }

    private compute(record: FileStateRecord, statuses: ReadonlyMap<string, VolumeStatus> | undefined): FileState {
        if (record.filePath === null) {
            return { fileMissing: true, volumeOffline: false };
        }
        if (this.storage !== undefined) {
            const resolved = this.storage.resolveFilePath(
                { volumeId: record.volumeId, relativePath: record.relativePath, filePath: record.filePath },
                statuses
            );
            if (resolved.state === 'offline') {
                return { fileMissing: false, volumeOffline: true };
            }
            return { fileMissing: resolved.state === 'missing', volumeOffline: false };
        }
        return { fileMissing: !this.exists(record.filePath), volumeOffline: false };
    }
}
