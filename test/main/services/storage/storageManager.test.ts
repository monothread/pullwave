import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { STORAGE_MARKER_FILES, type StorageFullEvent, type StorageSection } from '@shared/storage';
import { PRIMARY_VOLUME_ID, StorageManager } from '@main/services/storage/storageManager';
import * as atomicWrite from '@main/services/storage/atomicWrite';
import { markerPathFor, readVolumeMarker, writeVolumeMarker } from '@main/services/storage/volumeMarker';
import { cleanTempDirs, makeTempDir } from '../../../helpers/tempDir';

afterEach(() => {
    cleanTempDirs();
});

function createManager(section: StorageSection = 'anime', overrides: Partial<ConstructorParameters<typeof StorageManager>[0]> = {}) {
    const base = makeTempDir();
    const userData = join(base, 'userData');
    const primaryDir = join(base, 'downloads', section === 'anime' ? 'Pullwave Anime' : 'Pullwave Manga');
    mkdirSync(userData, { recursive: true });
    mkdirSync(primaryDir, { recursive: true });
    let nextId = 1;
    const manager = new StorageManager({
        section,
        storePath: join(userData, `${section}-storage-volumes.json`),
        initialPrimaryDir: primaryDir,
        generateId: () => {
            const id = `vol-${nextId}`;
            nextId += 1;
            return id;
        },
        now: () => {
            return 1700000000000;
        },
        ...overrides
    });
    return { base, userData, primaryDir, manager };
}

describe('StorageManager', () => {
    it('initializes a primary volume for a section without creating a marker', () => {
        const { primaryDir, manager } = createManager('anime');
        const volumes = manager.getVolumes();
        expect(volumes).toHaveLength(1);
        expect(volumes[0]).toEqual({
            id: PRIMARY_VOLUME_ID,
            label: 'Primary Library',
            rootPath: primaryDir,
            createdAt: 1700000000000,
            isPrimary: true,
            requiresMarker: false
        });
        expect(manager.getDefaultVolumeId()).toBe(PRIMARY_VOLUME_ID);
        expect(existsSync(join(primaryDir, STORAGE_MARKER_FILES.anime))).toBe(false);
    });

    it('adds a secondary volume using the chosen folder directly as its root path', async () => {
        const { manager } = createManager('anime');
        const secondDisk = makeTempDir();

        const added = await manager.addVolume(secondDisk, 'USB Anime');
        expect(added.ok).toBe(true);
        if (!added.ok) {
            return;
        }
        expect(added.reconnected).toBe(false);
        expect(added.existingMarker).toBe(false);
        expect(added.volume.id).toBe('vol-1');
        expect(added.volume.section).toBe('anime');
        expect(added.volume.label).toBe('USB Anime');
        expect(added.volume.online).toBe(true);
        expect(added.volume.rootPath).toBe(secondDisk);
        expect(readVolumeMarker(secondDisk, 'anime')).toEqual({
            version: 1,
            section: 'anime',
            volumeId: 'vol-1',
            label: 'USB Anime',
            createdAt: 1700000000000
        });
    });

    it('requires separate non-overlapping folders for anime and manga', async () => {
        const parent = makeTempDir();
        const animeRoot = join(parent, 'anime');
        const mangaRoot = join(parent, 'manga');
        mkdirSync(animeRoot);
        mkdirSync(mangaRoot);

        const animeStore = join(makeTempDir(), 'anime-storage-volumes.json');
        const mangaStore = join(makeTempDir(), 'manga-storage-volumes.json');
        const animePrimary = makeTempDir();
        const mangaPrimary = makeTempDir();
        const animeManager: StorageManager = new StorageManager({
            section: 'anime',
            storePath: animeStore,
            initialPrimaryDir: animePrimary,
            otherRoots: (): string[] => {
                return mangaManager.getVolumes().map((volume) => {
                    return volume.rootPath;
                });
            },
            generateId: () => {
                return 'vol-anime';
            }
        });
        const mangaManager: StorageManager = new StorageManager({
            section: 'manga',
            storePath: mangaStore,
            initialPrimaryDir: mangaPrimary,
            otherRoots: (): string[] => {
                return animeManager.getVolumes().map((volume) => {
                    return volume.rootPath;
                });
            },
            generateId: () => {
                return 'vol-manga';
            }
        });

        expect((await animeManager.addVolume(animeRoot, 'Anime Disk')).ok).toBe(true);
        expect((await mangaManager.addVolume(mangaRoot, 'Manga Disk')).ok).toBe(true);
        expect(await mangaManager.addVolume(animeRoot, 'Same')).toEqual({ ok: false, reason: 'overlap' });
        expect(await mangaManager.addVolume(parent, 'Parent')).toEqual({ ok: false, reason: 'overlap' });
        expect(existsSync(join(animeRoot, STORAGE_MARKER_FILES.anime))).toBe(true);
        expect(existsSync(join(mangaRoot, STORAGE_MARKER_FILES.manga))).toBe(true);
    });

    it('rejects duplicate or overlapping folders within the same section', async () => {
        const { primaryDir, manager } = createManager('anime');
        const secondDisk = makeTempDir();
        const nested = join(secondDisk, 'nested');
        mkdirSync(nested);

        expect(await manager.addVolume(primaryDir)).toEqual({ ok: false, reason: 'duplicate' });
        expect((await manager.addVolume(secondDisk, 'Disk 2')).ok).toBe(true);
        expect(await manager.addVolume(nested)).toEqual({ ok: false, reason: 'overlap' });
    });

    it('detects missing marker as offline to prevent phantom files on unmounted paths', async () => {
        const { manager } = createManager('anime');
        const usbPath = makeTempDir();
        await manager.addVolume(usbPath, 'Pendrive');

        rmSync(join(usbPath, STORAGE_MARKER_FILES.anime));

        const status = manager.statusOf('vol-1');
        expect(status).toEqual({ online: false, offlineReason: 'marker-missing', deviceId: null });
        expect(manager.checkWriteAllowed('vol-1')).toEqual({ ok: false, reason: 'offline' });
        expect(manager.isPathOnOfflineVolume(join(usbPath, 'Show', 'Episode 1', 'ep.mp4'))).toBe(true);
        expect(manager.isInsideAnyOnlineVolume(usbPath)).toBe(false);
    });

    it('detects marker mismatch and reconnects when mount point changes', async () => {
        const { manager } = createManager('anime');
        const oldMount = makeTempDir();
        const newMount = makeTempDir();
        const otherMount = makeTempDir();

        await manager.addVolume(oldMount, 'Portable');
        const marker = readVolumeMarker(oldMount, 'anime')!;
        writeVolumeMarker(newMount, marker);
        writeVolumeMarker(otherMount, { version: 1, section: 'anime', volumeId: 'different-vol', label: 'Other', createdAt: 1 });
        rmSync(oldMount, { recursive: true, force: true });

        expect(manager.statusOf('vol-1')).toEqual({ online: false, offlineReason: 'missing', deviceId: null });
        expect(await manager.reconnectVolume('vol-1', otherMount)).toEqual({ ok: false, reason: 'mismatch' });

        const reconnected = await manager.reconnectVolume('vol-1', newMount);
        expect(reconnected.ok).toBe(true);
        if (!reconnected.ok) {
            return;
        }
        expect(reconnected.volume.rootPath).toBe(newMount);
        expect(reconnected.volume.online).toBe(true);
        expect(manager.pathForLocation('vol-1', join('Show', 'Episode 1', 'ep.mp4'))).toBe(join(newMount, 'Show', 'Episode 1', 'ep.mp4'));
    });

    it('reconnects automatically when adding a folder with an existing known marker', async () => {
        const { manager } = createManager('anime');
        const oldMount = makeTempDir();
        const movedMount = makeTempDir();

        await manager.addVolume(oldMount, 'SSD');
        writeVolumeMarker(movedMount, readVolumeMarker(oldMount, 'anime')!);
        rmSync(oldMount, { recursive: true, force: true });

        const result = await manager.addVolume(movedMount);
        expect(result.ok).toBe(true);
        if (!result.ok) {
            return;
        }
        expect(result.reconnected).toBe(true);
        expect(result.volume.id).toBe('vol-1');
        expect(result.volume.rootPath).toBe(movedMount);
    });

    it('resolves file locations accurately for ok, missing, and offline states', async () => {
        const { manager } = createManager('anime');
        const secondDisk = makeTempDir();
        await manager.addVolume(secondDisk, 'Disk B');

        const epFile = join(secondDisk, 'Show', 'Episode 1', 'ep.mp4');
        mkdirSync(join(secondDisk, 'Show', 'Episode 1'), { recursive: true });
        writeFileSync(epFile, 'video');

        const location = manager.locationOfPath(epFile);
        expect(location).toEqual({ volumeId: 'vol-1', relativePath: join('Show', 'Episode 1', 'ep.mp4') });
        expect(manager.resolveFilePath({ ...location!, filePath: epFile })).toEqual({
            path: epFile,
            volumeId: 'vol-1',
            state: 'ok'
        });

        rmSync(epFile);
        expect(manager.resolveFilePath({ ...location!, filePath: epFile })).toEqual({
            path: epFile,
            volumeId: 'vol-1',
            state: 'missing'
        });

        rmSync(join(secondDisk, STORAGE_MARKER_FILES.anime));
        expect(manager.resolveFilePath({ ...location!, filePath: epFile })).toEqual({
            path: epFile,
            volumeId: 'vol-1',
            state: 'offline'
        });
    });

    it('sets default volume only when online and resets default when removing a non-primary volume', async () => {
        const { manager } = createManager('manga');
        const secondDisk = makeTempDir();
        await manager.addVolume(secondDisk, 'Disk B');

        expect(manager.setDefaultVolume('vol-1')).toEqual({ ok: true, volumeId: 'vol-1' });
        expect(manager.getDefaultVolumeId()).toBe('vol-1');
        expect(manager.removeVolumeRecord(PRIMARY_VOLUME_ID)).toEqual({ ok: false, reason: 'primary' });
        expect(manager.removeVolumeRecord('vol-1')).toEqual({ ok: true });
        expect(manager.getDefaultVolumeId()).toBe(PRIMARY_VOLUME_ID);

        await manager.addVolume(secondDisk, 'Disk B Again');
        rmSync(join(secondDisk, STORAGE_MARKER_FILES.manga));
        expect(manager.setDefaultVolume('vol-1')).toEqual({ ok: false, reason: 'offline' });
    });

    it('renames a volume and updates its marker when online', async () => {
        const { manager } = createManager('anime');
        const secondDisk = makeTempDir();
        await manager.addVolume(secondDisk, 'Old Name');

        const renamed = await manager.renameVolume('vol-1', 'New Name');
        expect(renamed.ok).toBe(true);
        if (!renamed.ok) {
            return;
        }
        expect(renamed.volume.label).toBe('New Name');
        expect(readVolumeMarker(secondDisk, 'anime')?.label).toBe('New Name');
        expect(await manager.renameVolume('vol-1', '   ')).toEqual({ ok: false, reason: 'invalid' });
    });

    it('lists volumes and flags volumes sharing the same physical device', async () => {
        const { manager } = createManager('anime');
        const secondDisk = makeTempDir();
        await manager.addVolume(secondDisk, 'Same Disk');

        const volumes = await manager.listVolumes();
        expect(volumes).toHaveLength(2);
        expect(volumes[0]!.sameDiskAs).toEqual(['vol-1']);
        expect(volumes[1]!.sameDiskAs).toEqual([PRIMARY_VOLUME_ID]);
    });

    it('rejects adding a copied marker when the original volume is still online at another path', async () => {
        const { manager } = createManager('anime');
        const original = makeTempDir();
        const clone = makeTempDir();
        await manager.addVolume(original, 'Original');
        writeVolumeMarker(clone, readVolumeMarker(original, 'anime')!);

        expect(await manager.addVolume(clone, 'Clone')).toEqual({ ok: false, reason: 'duplicate' });
        expect(manager.getVolume('vol-1')?.rootPath).toBe(original);
    });

    it('rejects path traversal and normalizes backslash separators on win32', async () => {
        const { manager } = createManager('anime');
        const secondDisk = makeTempDir();
        await manager.addVolume(secondDisk, 'Disk B');

        expect(manager.pathForLocation('vol-1', '../../etc/passwd')).toBeNull();
        expect(manager.pathForLocation('vol-1', '/etc/passwd')).toBeNull();

        const winManager = new StorageManager({
            section: 'anime',
            storePath: join(makeTempDir(), 'anime-storage-volumes.json'),
            initialPrimaryDir: 'D:\\Anime',
            platform: 'win32'
        });
        expect(winManager.pathForLocation(PRIMARY_VOLUME_ID, 'Show\\Episode 1\\ep.mp4')).toBe('D:\\Anime\\Show\\Episode 1\\ep.mp4');
        expect(winManager.pathForLocation(PRIMARY_VOLUME_ID, 'C:relative\\ep.mp4')).toBeNull();
    });

    it('quarantines corrupt registry and recovers from backup without wiping secondary volumes', async () => {
        const { userData, primaryDir, manager } = createManager('anime');
        const secondDisk = makeTempDir();
        await manager.addVolume(secondDisk, 'Disk B');
        await manager.renameVolume('vol-1', 'Disk B Renamed');

        const storePath = join(userData, 'anime-storage-volumes.json');
        expect(existsSync(`${storePath}.bak`)).toBe(true);
        writeFileSync(storePath, '{not valid json');

        const recovered = new StorageManager({
            section: 'anime',
            storePath,
            initialPrimaryDir: primaryDir,
            now: () => {
                return 1700000000999;
            }
        });
        expect(recovered.getVolume('vol-1')).not.toBeNull();
        expect(existsSync(join(userData, 'anime-storage-volumes.json.corrupt.1700000000999'))).toBe(true);
    });

    it('throws instead of silently overwriting a corrupt registry when no backup exists', () => {
        const base = makeTempDir();
        const userData = join(base, 'userData');
        const primaryDir = join(base, 'anime');
        mkdirSync(userData, { recursive: true });
        mkdirSync(primaryDir, { recursive: true });
        const storePath = join(userData, 'anime-storage-volumes.json');
        writeFileSync(storePath, '{broken');

        expect(() => {
            return new StorageManager({
                section: 'anime',
                storePath,
                initialPrimaryDir: primaryDir,
                now: () => {
                    return 1700000001234;
                }
            });
        }).toThrow(/corrupt/i);
        expect(readdirSync(userData)).toContain('anime-storage-volumes.json.corrupt.1700000001234');
        expect(existsSync(storePath)).toBe(false);
    });

    it('rejects a registry file whose section does not match', () => {
        const base = makeTempDir();
        const userData = join(base, 'userData');
        const primaryDir = join(base, 'anime');
        mkdirSync(userData, { recursive: true });
        mkdirSync(primaryDir, { recursive: true });
        const storePath = join(userData, 'anime-storage-volumes.json');
        writeFileSync(storePath, JSON.stringify({ version: 1, section: 'manga', defaultVolumeId: null, volumes: [] }));

        expect(() => {
            return new StorageManager({ section: 'anime', storePath, initialPrimaryDir: primaryDir });
        }).toThrow(/corrupt/i);
    });

    it('rejects overlapping roots reported by otherRoots to prevent cross-section deletion', async () => {
        const mangaDir = makeTempDir();
        const { manager } = createManager('anime', {
            otherRoots: () => {
                return [mangaDir];
            }
        });
        const nested = join(mangaDir, 'nested');
        mkdirSync(nested);

        expect(await manager.addVolume(mangaDir, 'Shared')).toEqual({ ok: false, reason: 'overlap' });
        expect(await manager.addVolume(nested, 'Nested')).toEqual({ ok: false, reason: 'overlap' });
    });

    it('quarantines a registry when any volume entry is malformed instead of dropping it silently', () => {
        const base = makeTempDir();
        const userData = join(base, 'userData');
        const primaryDir = join(base, 'anime');
        mkdirSync(userData, { recursive: true });
        mkdirSync(primaryDir, { recursive: true });
        const storePath = join(userData, 'anime-storage-volumes.json');
        writeFileSync(
            storePath,
            JSON.stringify({
                version: 1,
                section: 'anime',
                defaultVolumeId: 'primary',
                volumes: [
                    { id: 'primary', label: 'Primary Library', rootPath: primaryDir, createdAt: 1, isPrimary: true, requiresMarker: false },
                    { id: '../invalid', label: 'Bad', rootPath: base, createdAt: 2, isPrimary: false, requiresMarker: true }
                ]
            })
        );

        expect(() => {
            return new StorageManager({
                section: 'anime',
                storePath,
                initialPrimaryDir: primaryDir,
                now: () => {
                    return 1700000005555;
                }
            });
        }).toThrow(/corrupt/i);
        expect(existsSync(join(userData, 'anime-storage-volumes.json.corrupt.1700000005555'))).toBe(true);
    });

    it('preserves Linux backslash filenames in pathForLocation and allows leading double-dot folder names', async () => {
        const { manager } = createManager('anime', { platform: 'linux' });
        const secondDisk = makeTempDir();
        await manager.addVolume(secondDisk, 'Disk B');

        expect(manager.pathForLocation('vol-1', 'Foo\\Bar/ep1.mp4')).toBe(join(secondDisk, 'Foo\\Bar/ep1.mp4'));
        expect(manager.pathForLocation('vol-1', '..foo/ep1.mp4')).toBe(join(secondDisk, '..foo/ep1.mp4'));
        expect(manager.locationOfPath(join(secondDisk, '..foo', 'ep1.mp4'))).toEqual({
            volumeId: 'vol-1',
            relativePath: '..foo/ep1.mp4'
        });
    });

    it('does not mutate volume label when marker write fails during rename', async () => {
        let failMarkerWrite = false;
        const { manager } = createManager('anime', {
            fs: {
                exists: (path) => {
                    return existsSync(path);
                },
                isDirectory: (path) => {
                    return existsSync(path);
                },
                deviceOf: () => {
                    return 1;
                },
                makeDirectory: (path) => {
                    mkdirSync(path, { recursive: true });
                },
                isWritable: () => {
                    return true;
                },
                readSpace: async () => {
                    return { totalBytes: 1000, freeBytes: 500 };
                },
                folderBytes: async () => {
                    return 0;
                },
                marker: {
                    read: (path) => {
                        try {
                            return readFileSync(path, 'utf-8');
                        } catch {
                            return null;
                        }
                    },
                    writeAtomic: (path, content) => {
                        if (failMarkerWrite) {
                            throw new Error('EROFS');
                        }
                        writeFileSync(path, content, 'utf-8');
                    }
                }
            }
        });
        const secondDisk = makeTempDir();
        await manager.addVolume(secondDisk, 'Original');
        failMarkerWrite = true;

        expect(await manager.renameVolume('vol-1', 'Renamed')).toEqual({ ok: false, reason: 'failed' });
        expect(manager.getVolume('vol-1')?.label).toBe('Original');
    });

    it('rejects reconnecting to a read-only directory', async () => {
        let writable = true;
        const { manager } = createManager('anime', {
            fs: {
                exists: (path) => {
                    return existsSync(path);
                },
                isDirectory: (path) => {
                    return existsSync(path);
                },
                deviceOf: () => {
                    return 1;
                },
                makeDirectory: (path) => {
                    mkdirSync(path, { recursive: true });
                },
                isWritable: () => {
                    return writable;
                },
                readSpace: async () => {
                    return { totalBytes: 1000, freeBytes: 500 };
                },
                folderBytes: async () => {
                    return 0;
                },
                marker: {
                    read: (path) => {
                        try {
                            return readFileSync(path, 'utf-8');
                        } catch {
                            return null;
                        }
                    },
                    writeAtomic: (path, content) => {
                        writeFileSync(path, content, 'utf-8');
                    }
                }
            }
        });
        const secondDisk = makeTempDir();
        await manager.addVolume(secondDisk, 'Portable');
        writable = false;

        expect(await manager.reconnectVolume('vol-1', secondDisk)).toEqual({ ok: false, reason: 'not-writable' });
    });

    it('returns duplicate when re-adding an already-online secondary volume at the same path', async () => {
        const { manager } = createManager('anime');
        const secondDisk = makeTempDir();

        const first = await manager.addVolume(secondDisk, 'USB One');
        expect(first.ok).toBe(true);
        expect(await manager.addVolume(secondDisk, 'USB Again')).toEqual({ ok: false, reason: 'duplicate' });
    });

    it('updates label and marker when reconnecting an offline known volume via addVolume with a custom label', async () => {
        const { manager } = createManager('anime');
        const oldPath = makeTempDir();
        const newPath = makeTempDir();
        await manager.addVolume(oldPath, 'Old Label');
        const markerRaw = readFileSync(join(oldPath, STORAGE_MARKER_FILES.anime), 'utf-8');
        writeFileSync(join(newPath, STORAGE_MARKER_FILES.anime), markerRaw);
        rmSync(oldPath, { recursive: true, force: true });

        const reconnected = await manager.addVolume(newPath, 'New Label');
        expect(reconnected.ok).toBe(true);
        if (!reconnected.ok) {
            return;
        }
        expect(reconnected.reconnected).toBe(true);
        expect(reconnected.volume.label).toBe('New Label');
        expect(readVolumeMarker(newPath, 'anime')?.label).toBe('New Label');
    });

    it('rejects malformed Windows extended-length paths in addVolume', async () => {
        const { manager } = createManager('anime', { platform: 'win32' });
        expect(await manager.addVolume('\\\\?\\')).toEqual({ ok: false, reason: 'invalid' });
        expect(await manager.addVolume('\\\\?\\C:relative\\folder')).toEqual({ ok: false, reason: 'invalid' });
    });

    it('updates primary path via syncPrimaryPath and detects non-primary overlaps', async () => {
        const { manager } = createManager('anime');
        const newPrimary = makeTempDir();
        const extra = makeTempDir();
        const nestedExtra = join(extra, 'child');
        mkdirSync(nestedExtra);

        manager.syncPrimaryPath(newPrimary);
        expect(manager.defaultDirectory()).toBe(newPrimary);

        await manager.addVolume(extra, 'Extra');
        expect(manager.overlapsNonPrimaryVolume(nestedExtra)).toBe(true);
        expect(manager.overlapsNonPrimaryVolume(newPrimary)).toBe(false);
    });

    describe('automatic fallback volume selection', () => {
        function makeFallbackFs(
            spaces: ReadonlyMap<string, { totalBytes: number; freeBytes: number } | null>,
            devices: ReadonlyMap<string, number | null>,
            writable: ReadonlyMap<string, boolean> = new Map()
        ): NonNullable<ConstructorParameters<typeof StorageManager>[0]['fs']> {
            return {
                exists: (path) => {
                    return existsSync(path);
                },
                isDirectory: (path) => {
                    return existsSync(path);
                },
                deviceOf: (path) => {
                    return devices.get(path) ?? 99;
                },
                makeDirectory: (path) => {
                    mkdirSync(path, { recursive: true });
                },
                isWritable: (path) => {
                    return writable.get(path) ?? true;
                },
                readSpace: async (path) => {
                    return spaces.get(path) ?? null;
                },
                folderBytes: async () => {
                    return 0;
                },
                marker: {
                    read: (path) => {
                        try {
                            return readFileSync(path, 'utf-8');
                        } catch {
                            return null;
                        }
                    },
                    writeAtomic: (path, content) => {
                        writeFileSync(path, content, 'utf-8');
                    }
                }
            };
        }

        it('switches to the online writable volume with the most free space on a different physical disk and promotes it to default', async () => {
            const events: Array<{ next: string; prev: string }> = [];
            const base = makeTempDir();
            const primaryDir = join(base, 'primary');
            const disk2 = join(base, 'disk2');
            const disk3 = join(base, 'disk3');
            const siblingOnDisk1 = join(base, 'sibling-on-disk1');
            mkdirSync(primaryDir, { recursive: true });
            mkdirSync(disk2, { recursive: true });
            mkdirSync(disk3, { recursive: true });
            mkdirSync(siblingOnDisk1, { recursive: true });
            const spaces = new Map<string, { totalBytes: number; freeBytes: number } | null>([
                [primaryDir, { totalBytes: 1000, freeBytes: 5 }],
                [siblingOnDisk1, { totalBytes: 1000, freeBytes: 5 }],
                [disk2, { totalBytes: 1000, freeBytes: 200 }],
                [disk3, { totalBytes: 1000, freeBytes: 800 }]
            ]);
            const devices = new Map<string, number>([
                [primaryDir, 10],
                [siblingOnDisk1, 10],
                [disk2, 20],
                [disk3, 30]
            ]);
            const list = ['sibling-1', 'disk-2', 'disk-3'];
            let idx = 0;
            const manager = new StorageManager({
                section: 'anime',
                storePath: join(base, 'userData', 'anime-storage-volumes.json'),
                initialPrimaryDir: primaryDir,
                onDefaultChanged: (next, prev) => {
                    events.push({ next, prev });
                },
                generateId: () => {
                    return list[idx++] ?? `v-${idx}`;
                },
                now: () => {
                    return 5000;
                },
                fs: makeFallbackFs(spaces, devices)
            });
            await manager.addVolume(siblingOnDisk1, 'Sibling');
            await manager.addVolume(disk2, 'Disk 2');
            await manager.addVolume(disk3, 'Disk 3');
            events.length = 0;

            const chosen = await manager.switchToFallbackVolume(primaryDir, new Set(), 100);
            expect(chosen?.volume.id).toBe('disk-3');
            expect(chosen?.previousDefaultId).toBe(PRIMARY_VOLUME_ID);
            expect(chosen?.freeBytes).toBe(800);
            expect(chosen?.switched).toBe(true);
            expect(manager.getDefaultVolumeId()).toBe('disk-3');
            expect(events).toEqual([{ next: 'disk-3', prev: PRIMARY_VOLUME_ID }]);

            const second = await manager.switchToFallbackVolume(primaryDir, new Set(), 100);
            expect(second?.volume.id).toBe('disk-3');
            expect(second?.switched).toBe(false);
            expect(events).toHaveLength(1);
        });

        it('does not fall back to another folder on the same full physical disk or to offline volumes', async () => {
            const base = makeTempDir();
            const primaryDir = join(base, 'primary');
            const sameDisk = join(base, 'same-disk');
            const offlineDisk = join(base, 'offline-disk');
            mkdirSync(primaryDir, { recursive: true });
            mkdirSync(sameDisk, { recursive: true });
            mkdirSync(offlineDisk, { recursive: true });
            const ids = ['same', 'offline'];
            let idx = 0;
            const spaces = new Map<string, { totalBytes: number; freeBytes: number } | null>([
                [primaryDir, { totalBytes: 1000, freeBytes: 900 }],
                [sameDisk, { totalBytes: 1000, freeBytes: 900 }],
                [offlineDisk, { totalBytes: 1000, freeBytes: 900 }]
            ]);
            const devices = new Map<string, number>([
                [primaryDir, 10],
                [sameDisk, 10],
                [offlineDisk, 20]
            ]);
            const manager = new StorageManager({
                section: 'anime',
                storePath: join(base, 'userData', 'anime-storage-volumes.json'),
                initialPrimaryDir: primaryDir,
                generateId: () => {
                    return ids[idx++] ?? `v-${idx}`;
                },
                fs: makeFallbackFs(spaces, devices)
            });
            await manager.addVolume(sameDisk, 'Same Disk');
            await manager.addVolume(offlineDisk, 'Offline Disk');
            rmSync(join(offlineDisk, STORAGE_MARKER_FILES.anime));

            expect(await manager.switchToFallbackVolume(primaryDir, new Set(), 100)).toBeNull();
            expect(manager.getDefaultVolumeId()).toBe(PRIMARY_VOLUME_ID);
        });

        it('returns null from ensureSpaceOrFallback when target volume is offline so unplugged titles are not split', async () => {
            const base = makeTempDir();
            const primaryDir = join(base, 'primary');
            const usbDir = join(base, 'usb');
            mkdirSync(primaryDir, { recursive: true });
            mkdirSync(usbDir, { recursive: true });
            const spaces = new Map<string, { totalBytes: number; freeBytes: number } | null>([
                [primaryDir, { totalBytes: 1000, freeBytes: 900 }],
                [usbDir, { totalBytes: 1000, freeBytes: 900 }]
            ]);
            const devices = new Map<string, number>([
                [primaryDir, 10],
                [usbDir, 20]
            ]);
            const manager = new StorageManager({
                section: 'anime',
                storePath: join(base, 'userData', 'anime-storage-volumes.json'),
                initialPrimaryDir: primaryDir,
                generateId: () => {
                    return 'usb';
                },
                fs: makeFallbackFs(spaces, devices)
            });
            await manager.addVolume(usbDir, 'USB');
            rmSync(join(usbDir, STORAGE_MARKER_FILES.anime));

            expect(await manager.ensureSpaceOrFallback(join(usbDir, 'Show', 'ep.mp4'), new Set(), 100)).toBeNull();
        });

        it('does not exclude primary when an excluded secondary volume is offline and its parent st_dev matches primary', async () => {
            const base = makeTempDir();
            const primaryDir = join(base, 'primary');
            const offlineUsb = join(base, 'offline-usb');
            const goodDisk = join(base, 'good-disk');
            mkdirSync(primaryDir, { recursive: true });
            mkdirSync(offlineUsb, { recursive: true });
            mkdirSync(goodDisk, { recursive: true });
            const ids = ['offline-usb', 'good-disk'];
            let idx = 0;
            const spaces = new Map<string, { totalBytes: number; freeBytes: number } | null>([
                [primaryDir, { totalBytes: 1000, freeBytes: 900 }],
                [offlineUsb, { totalBytes: 1000, freeBytes: 900 }],
                [goodDisk, { totalBytes: 1000, freeBytes: 5 }]
            ]);
            const devices = new Map<string, number>([
                [primaryDir, 10],
                [offlineUsb, 10],
                [goodDisk, 30]
            ]);
            const manager = new StorageManager({
                section: 'anime',
                storePath: join(base, 'userData', 'anime-storage-volumes.json'),
                initialPrimaryDir: primaryDir,
                generateId: () => {
                    return ids[idx++] ?? `v-${idx}`;
                },
                fs: makeFallbackFs(spaces, devices)
            });
            await manager.addVolume(offlineUsb, 'Offline USB');
            await manager.addVolume(goodDisk, 'Good Disk');
            rmSync(join(offlineUsb, STORAGE_MARKER_FILES.anime));

            const chosen = await manager.switchToFallbackVolume(goodDisk, new Set(['offline-usb']), 100);
            expect(chosen?.volume.id).toBe(PRIMARY_VOLUME_ID);
            expect(manager.getDefaultVolumeId()).toBe(PRIMARY_VOLUME_ID);
        });

        it('short-circuits immediately without calling readSpace when only one volume is registered', async () => {
            const base = makeTempDir();
            const primaryDir = join(base, 'primary');
            mkdirSync(primaryDir, { recursive: true });
            const readSpace = vi.fn(async () => {
                return { totalBytes: 1000, freeBytes: 0 };
            });
            const manager = new StorageManager({
                section: 'anime',
                storePath: join(base, 'userData', 'anime-storage-volumes.json'),
                initialPrimaryDir: primaryDir,
                fs: {
                    ...makeFallbackFs(new Map(), new Map()),
                    readSpace
                }
            });

            expect(await manager.ensureSpaceOrFallback(join(primaryDir, 'ep.mp4'))).toBeNull();
            expect(await manager.switchToFallbackVolume(primaryDir)).toBeNull();
            expect(readSpace).not.toHaveBeenCalled();
        });

        it('proactively promotes the disk with most free space when ensureSpaceOrFallback sees low space on target', async () => {
            const base = makeTempDir();
            const primaryDir = join(base, 'primary');
            const disk2 = join(base, 'disk2');
            mkdirSync(primaryDir, { recursive: true });
            mkdirSync(disk2, { recursive: true });
            const spaces = new Map<string, { totalBytes: number; freeBytes: number } | null>([
                [primaryDir, { totalBytes: 1000, freeBytes: 5 }],
                [disk2, { totalBytes: 1000, freeBytes: 500 }]
            ]);
            const devices = new Map<string, number>([
                [primaryDir, 10],
                [disk2, 20]
            ]);
            const manager = new StorageManager({
                section: 'anime',
                storePath: join(base, 'userData', 'anime-storage-volumes.json'),
                initialPrimaryDir: primaryDir,
                generateId: () => {
                    return 'disk-2';
                },
                fs: makeFallbackFs(spaces, devices)
            });
            await manager.addVolume(disk2, 'Disk 2');

            const chosen = await manager.ensureSpaceOrFallback(join(primaryDir, 'Show', 'ep.mp4'), new Set(), 100);
            expect(chosen?.volume.id).toBe('disk-2');
            expect(chosen?.switched).toBe(true);
            expect(manager.getDefaultVolumeId()).toBe('disk-2');
            expect(manager.volumeIdOfPath(join(disk2, 'Show', 'ep.mp4'))).toBe('disk-2');
        });

        it('checks download space in O(1) using per-section margins without calling folderBytes and handles fallbacks and null statfs', async () => {
            const base = makeTempDir();
            const animeDir = join(base, 'anime');
            const animeDisk2 = join(base, 'anime-2');
            const mangaDir = join(base, 'manga');
            mkdirSync(animeDir, { recursive: true });
            mkdirSync(animeDisk2, { recursive: true });
            mkdirSync(mangaDir, { recursive: true });
            const folderBytes = vi.fn(async () => {
                return 0;
            });
            const animeFullEvents: StorageFullEvent[] = [];
            let animeFree: number | null = 99 * 1024 * 1024;
            let animeDisk2Free: number | null = 150 * 1024 * 1024;
            let mangaFree: number | null = 49 * 1024 * 1024;
            let throwOnFull = false;

            const makeFs = (getFree: (path: string) => number | null, getDev: (path: string) => number) => {
                return {
                    exists: existsSync,
                    isDirectory: () => {
                        return true;
                    },
                    deviceOf: getDev,
                    makeDirectory: () => {
                        return;
                    },
                    isWritable: () => {
                        return true;
                    },
                    readSpace: async (path: string) => {
                        const free = getFree(path);
                        return free === null ? null : { totalBytes: 1024 * 1024 * 1024, freeBytes: free };
                    },
                    folderBytes,
                    marker: {
                        read: (path: string) => {
                            return existsSync(path) ? readFileSync(path, 'utf-8') : null;
                        },
                        writeAtomic: (path: string, content: string) => {
                            writeFileSync(path, content);
                        }
                    }
                };
            };

            const animeManager = new StorageManager({
                section: 'anime',
                storePath: join(base, 'anime-storage-volumes.json'),
                initialPrimaryDir: animeDir,
                generateId: () => {
                    return 'disk-2';
                },
                onFull: (event) => {
                    animeFullEvents.push(event);
                    if (throwOnFull) {
                        throw new Error('listener boom');
                    }
                },
                fs: makeFs(
                    (path) => {
                        return path === animeDisk2 ? animeDisk2Free : animeFree;
                    },
                    (path) => {
                        return path === animeDisk2 ? 20 : 10;
                    }
                )
            });
            const mangaManager = new StorageManager({
                section: 'manga',
                storePath: join(base, 'manga-storage-volumes.json'),
                initialPrimaryDir: mangaDir,
                fs: makeFs(
                    () => {
                        return mangaFree;
                    },
                    () => {
                        return 10;
                    }
                )
            });

            expect(await animeManager.checkDownloadSpace(join(animeDir, 'Show', 'ep.mp4'))).toEqual({
                ok: false,
                volumeId: 'primary',
                volumeLabel: 'Primary Library',
                freeBytes: 99 * 1024 * 1024,
                requiredBytes: 100 * 1024 * 1024
            });
            expect(await mangaManager.checkDownloadSpace(join(mangaDir, 'Title', 'Ch 1.cbz'))).toEqual({
                ok: false,
                volumeId: 'primary',
                volumeLabel: 'Primary Library',
                freeBytes: 49 * 1024 * 1024,
                requiredBytes: 50 * 1024 * 1024
            });

            animeFree = 100 * 1024 * 1024;
            mangaFree = 50 * 1024 * 1024;
            expect(await animeManager.checkDownloadSpace(join(animeDir, 'Show', 'ep.mp4'))).toEqual({ ok: true, fallback: null });
            expect(await mangaManager.checkDownloadSpace(join(mangaDir, 'Title', 'Ch 1.cbz'))).toEqual({ ok: true, fallback: null });

            animeFree = null;
            expect(await animeManager.checkDownloadSpace(join(animeDir, 'Show', 'ep.mp4'))).toEqual({ ok: true, fallback: null });
            expect(await animeManager.checkDownloadSpace(join(animeDir, 'Show', 'ep.mp4'), new Set(['primary']))).toEqual({
                ok: false,
                volumeId: 'primary',
                volumeLabel: 'Primary Library',
                freeBytes: null,
                requiredBytes: 100 * 1024 * 1024
            });

            expect(folderBytes).not.toHaveBeenCalled();

            await animeManager.addVolume(animeDisk2, 'Disk 2');
            folderBytes.mockClear();
            animeFree = 10 * 1024 * 1024;
            expect(await animeManager.checkDownloadSpace(join(animeDir, 'Show', 'ep.mp4'))).toEqual({
                ok: true,
                fallback: { volumeId: 'disk-2', rootPath: animeDisk2 }
            });
            animeDisk2Free = 5 * 1024 * 1024;
            expect(await animeManager.checkDownloadSpace(join(animeDisk2, 'Show', 'ep.mp4'))).toEqual({
                ok: false,
                volumeId: 'disk-2',
                volumeLabel: 'Disk 2',
                freeBytes: 5 * 1024 * 1024,
                requiredBytes: 100 * 1024 * 1024
            });
            expect(folderBytes).not.toHaveBeenCalled();

            throwOnFull = true;
            await animeManager.notifyFullForPath(join(animeDir, 'Show', 'ep.mp4'));
            expect(animeFullEvents).toEqual([
                {
                    section: 'anime',
                    volumeId: 'primary',
                    volumeLabel: 'Primary Library',
                    freeBytes: 10 * 1024 * 1024,
                    requiredBytes: 100 * 1024 * 1024
                }
            ]);
        });
    });

    describe('relocating volumes', () => {
        it('validates relocate targets against missing, offline, same, inside, overlap, non-writable, and conflicting marker', async () => {
            const base = makeTempDir();
            const primaryDir = join(base, 'primary');
            const disk2 = join(base, 'disk2');
            const dest = join(base, 'dest');
            const inside = join(disk2, 'sub');
            const missing = join(base, 'missing');
            mkdirSync(primaryDir, { recursive: true });
            mkdirSync(disk2, { recursive: true });
            mkdirSync(dest, { recursive: true });
            mkdirSync(inside, { recursive: true });

            const manager = new StorageManager({
                section: 'anime',
                storePath: join(base, 'userData', 'anime-storage-volumes.json'),
                initialPrimaryDir: primaryDir,
                generateId: () => {
                    return 'disk-2';
                },
                now: () => {
                    return 1700000000000;
                }
            });
            await manager.addVolume(disk2, 'Disk 2');

            expect(manager.checkRelocateTarget('missing', dest)).toEqual({ ok: false, reason: 'not-found' });
            expect(manager.checkRelocateTarget('disk-2', disk2)).toEqual({ ok: false, reason: 'same' });
            expect(manager.checkRelocateTarget('disk-2', inside)).toEqual({ ok: false, reason: 'inside' });
            expect(manager.checkRelocateTarget('disk-2', primaryDir)).toEqual({ ok: false, reason: 'overlap' });
            expect(manager.checkRelocateTarget('disk-2', missing)).toEqual({ ok: false, reason: 'failed' });
            expect(manager.checkRelocateTarget('disk-2', '   ')).toEqual({ ok: false, reason: 'failed' });
            expect(manager.checkRelocateTarget('disk-2', 'relative/path')).toEqual({ ok: false, reason: 'failed' });

            const alias = join(base, 'disk2-alias');
            symlinkSync(disk2, alias);
            expect(manager.checkRelocateTarget('disk-2', alias)).toEqual({ ok: false, reason: 'same' });

            const innerAlias = join(base, 'disk2-inner-alias');
            symlinkSync(inside, innerAlias);
            expect(manager.checkRelocateTarget('disk-2', innerAlias)).toEqual({ ok: false, reason: 'inside' });

            writeVolumeMarker(dest, {
                version: 1,
                section: 'anime',
                volumeId: 'other-disk',
                label: 'Other',
                createdAt: 1
            });
            expect(manager.checkRelocateTarget('disk-2', dest)).toEqual({ ok: false, reason: 'conflict' });

            const matchingDest = join(base, 'matching-dest');
            mkdirSync(matchingDest, { recursive: true });
            writeVolumeMarker(matchingDest, {
                version: 1,
                section: 'anime',
                volumeId: 'disk-2',
                label: 'Disk 2',
                createdAt: 1700000000000
            });
            expect(manager.checkRelocateTarget('disk-2', matchingDest).ok).toBe(true);

            const cleanDest = join(base, 'clean-dest');
            mkdirSync(cleanDest, { recursive: true });
            const valid = manager.checkRelocateTarget('disk-2', cleanDest);
            expect(valid.ok).toBe(true);
            if (valid.ok) {
                expect(valid.newRoot).toBe(cleanDest);
            }

            rmSync(markerPathFor(disk2, 'anime'));
            expect(manager.checkRelocateTarget('disk-2', cleanDest)).toEqual({ ok: false, reason: 'offline' });
        });

        it('returns not-writable when destination is not writable and guards removeOldMarker and restoreVolumeRoot', async () => {
            const base = makeTempDir();
            const primaryDir = join(base, 'primary');
            const disk2 = join(base, 'disk2');
            const dest = join(base, 'dest');
            mkdirSync(primaryDir, { recursive: true });
            mkdirSync(disk2, { recursive: true });
            mkdirSync(dest, { recursive: true });

            const manager = new StorageManager({
                section: 'anime',
                storePath: join(base, 'userData', 'anime-storage-volumes.json'),
                initialPrimaryDir: primaryDir,
                generateId: () => {
                    return 'disk-2';
                },
                now: () => {
                    return 1700000000000;
                },
                fs: {
                    exists: existsSync,
                    isDirectory: () => {
                        return true;
                    },
                    deviceOf: () => {
                        return 10;
                    },
                    makeDirectory: (path) => {
                        mkdirSync(path, { recursive: true });
                    },
                    isWritable: (path) => {
                        return path !== dest;
                    },
                    readSpace: async () => {
                        return { totalBytes: 1000, freeBytes: 500 };
                    },
                    folderBytes: async () => {
                        return 0;
                    },
                    marker: {
                        read: (path) => {
                            return existsSync(path) ? readFileSync(path, 'utf-8') : null;
                        },
                        writeAtomic: (path, content) => {
                            writeFileSync(path, content);
                        },
                        remove: (path) => {
                            rmSync(path, { force: true });
                            return true;
                        }
                    }
                }
            });
            await manager.addVolume(disk2, 'Disk 2');

            expect(manager.checkRelocateTarget('disk-2', dest)).toEqual({ ok: false, reason: 'not-writable' });

            expect(manager.removeOldMarker(disk2, 'wrong-id', dest)).toBe(false);
            expect(existsSync(markerPathFor(disk2, 'anime'))).toBe(true);

            const alias = join(base, 'disk2-alias');
            symlinkSync(disk2, alias);
            expect(manager.removeOldMarker(disk2, 'disk-2', alias)).toBe(false);
            expect(existsSync(markerPathFor(disk2, 'anime'))).toBe(true);

            manager.restoreVolumeRoot('primary', dest);
            expect(manager.getVolume('primary')?.rootPath).toBe(dest);
            manager.restoreVolumeRoot('primary', primaryDir);
            expect(manager.getVolume('primary')?.rootPath).toBe(primaryDir);
        });

        it('computes locationOfPath cleanly with Windows extended-length paths', () => {
            const storePath = join(makeTempDir(), 'anime-storage-volumes.json');
            const manager = new StorageManager({
                section: 'anime',
                storePath,
                initialPrimaryDir: 'D:\\Anime',
                platform: 'win32',
                fs: {
                    exists: () => {
                        return true;
                    },
                    isDirectory: () => {
                        return true;
                    },
                    deviceOf: () => {
                        return 1;
                    },
                    makeDirectory: () => {
                        return;
                    },
                    isWritable: () => {
                        return true;
                    },
                    readSpace: async () => {
                        return { totalBytes: 1000, freeBytes: 500 };
                    },
                    folderBytes: async () => {
                        return 0;
                    },
                    marker: {
                        read: () => {
                            return null;
                        },
                        writeAtomic: () => {
                            return;
                        }
                    }
                }
            });

            expect(manager.locationOfPath('\\\\?\\D:\\Anime\\Show\\Episode 1\\ep.mp4')).toEqual({
                volumeId: 'primary',
                relativePath: 'Show\\Episode 1\\ep.mp4'
            });
        });

        it('relocates a secondary volume preserving volumeId, removes old marker on demand, and rolls back new marker if commit fails', async () => {
            const base = makeTempDir();
            const primaryDir = join(base, 'primary');
            const disk2 = join(base, 'disk2');
            const dest = join(base, 'dest');
            mkdirSync(primaryDir, { recursive: true });
            mkdirSync(disk2, { recursive: true });
            mkdirSync(dest, { recursive: true });

            const storePath = join(base, 'userData', 'anime-storage-volumes.json');
            const manager = new StorageManager({
                section: 'anime',
                storePath,
                initialPrimaryDir: primaryDir,
                generateId: () => {
                    return 'disk-2';
                },
                now: () => {
                    return 1700000000000;
                }
            });
            await manager.addVolume(disk2, 'Disk 2');

            const realWriteAtomic = atomicWrite.writeFileAtomicSync;
            const spy = vi.spyOn(atomicWrite, 'writeFileAtomicSync').mockImplementation((path, content, options) => {
                if (path === storePath) {
                    throw new Error('EIO');
                }
                realWriteAtomic(path, content, options);
            });
            try {
                expect(() => {
                    manager.commitRelocatedVolume('disk-2', dest);
                }).toThrow('EIO');
            } finally {
                spy.mockRestore();
            }
            expect(existsSync(markerPathFor(dest, 'anime'))).toBe(false);
            expect(manager.getVolume('disk-2')?.rootPath).toBe(disk2);

            const relocated = manager.commitRelocatedVolume('disk-2', dest);
            expect(relocated).toEqual({
                ok: true,
                previousRoot: disk2,
                volume: {
                    id: 'disk-2',
                    label: 'Disk 2',
                    rootPath: dest,
                    createdAt: 1700000000000,
                    isPrimary: false,
                    requiresMarker: true
                }
            });
            expect(readVolumeMarker(dest, 'anime')).toEqual({
                version: 1,
                section: 'anime',
                volumeId: 'disk-2',
                label: 'Disk 2',
                createdAt: 1700000000000
            });
            expect(manager.removeOldMarker(disk2, 'disk-2', dest)).toBe(true);
            expect(existsSync(markerPathFor(disk2, 'anime'))).toBe(false);
        });
    });
});
