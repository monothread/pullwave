import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_FILE_STATE_TTL_MS, FileStateCache } from '@main/services/storage/fileStateCache';
import type { ResolvedFileLocation, VolumeStatus } from '@main/services/storage/storageManager';

describe('FileStateCache', () => {
    it('caches file existence without storage and refreshes after invalidation or TTL expiry', () => {
        let now = 1000;
        let ch1Exists = true;
        const exists = vi.fn((path: string): boolean => {
            return path === '/manga/ch1.cbz' ? ch1Exists : false;
        });
        const cache = new FileStateCache(undefined, exists, {
            ttlMs: 500,
            now: () => {
                return now;
            }
        });

        expect(cache.resolve({ id: 1, filePath: '/manga/ch1.cbz', volumeId: null, relativePath: null })).toEqual({
            fileMissing: false,
            volumeOffline: false
        });
        ch1Exists = false;
        expect(cache.resolve({ id: 1, filePath: '/manga/ch1.cbz', volumeId: null, relativePath: null })).toEqual({
            fileMissing: false,
            volumeOffline: false
        });
        expect(cache.resolve({ id: 2, filePath: '/manga/ch2.cbz', volumeId: null, relativePath: null })).toEqual({
            fileMissing: true,
            volumeOffline: false
        });
        expect(cache.resolve({ id: 3, filePath: null, volumeId: null, relativePath: null })).toEqual({
            fileMissing: true,
            volumeOffline: false
        });
        expect(exists).toHaveBeenCalledTimes(2);

        cache.invalidate(1);
        expect(cache.resolve({ id: 1, filePath: '/manga/ch1.cbz', volumeId: null, relativePath: null })).toEqual({
            fileMissing: true,
            volumeOffline: false
        });
        expect(exists).toHaveBeenCalledTimes(3);

        ch1Exists = true;
        now += 500;
        expect(cache.resolve({ id: 1, filePath: '/manga/ch1.cbz', volumeId: null, relativePath: null })).toEqual({
            fileMissing: false,
            volumeOffline: false
        });
        expect(exists).toHaveBeenCalledTimes(4);

        cache.invalidateAll();
        cache.resolve({ id: 1, filePath: '/manga/ch1.cbz', volumeId: null, relativePath: null });
        cache.resolve({ id: 2, filePath: '/manga/ch2.cbz', volumeId: null, relativePath: null });
        expect(exists).toHaveBeenCalledTimes(6);
    });

    it('invalidates cached entry when file location fields change', () => {
        const exists = vi.fn((path: string): boolean => {
            return path === '/new/ch1.cbz';
        });
        const cache = new FileStateCache(undefined, exists);

        expect(cache.resolve({ id: 1, filePath: '/old/ch1.cbz', volumeId: null, relativePath: null })).toEqual({
            fileMissing: true,
            volumeOffline: false
        });
        expect(cache.resolve({ id: 1, filePath: '/new/ch1.cbz', volumeId: null, relativePath: null })).toEqual({
            fileMissing: false,
            volumeOffline: false
        });
        expect(exists).toHaveBeenCalledTimes(2);
    });

    it('snapshots volume statuses once per batch, refreshes statuses on invalidate(id), and skips snapshot when empty or null', () => {
        let extOnline = false;
        let now = 100;
        const snapshotStatuses = vi.fn((): Map<string, VolumeStatus> => {
            return new Map<string, VolumeStatus>([
                ['primary', { online: true, offlineReason: null, deviceId: 1 }],
                ['ext', { online: extOnline, offlineReason: extOnline ? null : 'missing', deviceId: extOnline ? 2 : null }]
            ]);
        });
        const resolveFilePath = vi.fn(
            (record: { volumeId: string | null; relativePath: string | null; filePath: string | null }, cachedStatuses?: ReadonlyMap<string, VolumeStatus>): ResolvedFileLocation => {
                const status = record.volumeId === null ? undefined : cachedStatuses?.get(record.volumeId);
                if (status !== undefined && !status.online) {
                    return { path: record.filePath, volumeId: record.volumeId, state: 'offline' };
                }
                if (record.filePath === '/missing.cbz') {
                    return { path: record.filePath, volumeId: 'primary', state: 'missing' };
                }
                return { path: record.filePath, volumeId: record.volumeId, state: 'ok' };
            }
        );
        const exists = vi.fn(() => {
            return true;
        });
        const cache = new FileStateCache({ snapshotStatuses, resolveFilePath }, exists, {
            now: () => {
                return now;
            }
        });

        expect(cache.resolveMany([])).toEqual(new Map());
        expect(snapshotStatuses).not.toHaveBeenCalled();

        expect(cache.resolveMany([{ id: 9, filePath: null, volumeId: null, relativePath: null }]).get(9)).toEqual({
            fileMissing: true,
            volumeOffline: false
        });
        expect(snapshotStatuses).not.toHaveBeenCalled();
        expect(resolveFilePath).not.toHaveBeenCalled();

        const records = [
            { id: 1, filePath: '/ok.cbz', volumeId: 'primary', relativePath: 'ok.cbz' },
            { id: 2, filePath: '/missing.cbz', volumeId: 'primary', relativePath: 'missing.cbz' },
            { id: 3, filePath: '/ext.cbz', volumeId: 'ext', relativePath: 'ext.cbz' }
        ];
        const first = cache.resolveMany(records);
        expect(first.get(1)).toEqual({ fileMissing: false, volumeOffline: false });
        expect(first.get(2)).toEqual({ fileMissing: true, volumeOffline: false });
        expect(first.get(3)).toEqual({ fileMissing: false, volumeOffline: true });
        expect(snapshotStatuses).toHaveBeenCalledTimes(1);
        expect(resolveFilePath).toHaveBeenCalledTimes(3);
        expect(exists).not.toHaveBeenCalled();

        const second = cache.resolveMany(records);
        expect(second.get(1)).toEqual({ fileMissing: false, volumeOffline: false });
        expect(snapshotStatuses).toHaveBeenCalledTimes(1);
        expect(resolveFilePath).toHaveBeenCalledTimes(3);

        extOnline = true;
        cache.invalidate(3);
        expect(cache.resolve(records[2]!)).toEqual({ fileMissing: false, volumeOffline: false });
        expect(snapshotStatuses).toHaveBeenCalledTimes(2);
        expect(resolveFilePath).toHaveBeenCalledTimes(4);

        now += DEFAULT_FILE_STATE_TTL_MS;
        cache.resolveMany(records);
        expect(snapshotStatuses).toHaveBeenCalledTimes(3);
        expect(resolveFilePath).toHaveBeenCalledTimes(7);

        cache.invalidateAll();
        cache.resolveMany(records);
        expect(snapshotStatuses).toHaveBeenCalledTimes(4);
        expect(resolveFilePath).toHaveBeenCalledTimes(10);
    });
});
