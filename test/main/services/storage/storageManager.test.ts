import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { STORAGE_MARKER_FILES, type StorageSection } from '@shared/storage';
import { PRIMARY_VOLUME_ID, StorageManager } from '@main/services/storage/storageManager';
import { readVolumeMarker, writeVolumeMarker } from '@main/services/storage/volumeMarker';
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
});
