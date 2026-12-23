import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { IPC } from '@shared/constants';
import { STORAGE_MARKER_FILES } from '@shared/storage';
import { AnimeDb } from '@main/services/animeDb';
import { MangaDb } from '@main/services/manga/mangaDb';
import { createStorageOperationLock } from '@main/services/storage/operationLock';
import { StorageManager } from '@main/services/storage/storageManager';
import { registerStorageHandlers } from '@main/ipc/registerStorageHandlers';
import { cleanTempDirs, makeTempDir } from '../../helpers/tempDir';

afterEach(() => {
    cleanTempDirs();
});

function createIpc() {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    return {
        ipcMain: {
            handle: (channel: string, listener: (event: unknown, ...args: unknown[]) => unknown) => {
                handlers.set(channel, listener);
            }
        },
        invoke: async <T>(channel: string, ...args: unknown[]): Promise<T> => {
            const handler = handlers.get(channel);
            if (handler === undefined) {
                throw new Error(`Missing handler: ${channel}`);
            }
            return (await handler({}, ...args)) as T;
        }
    };
}

function createHarness() {
    const base = makeTempDir();
    const userData = join(base, 'userData');
    const primaryAnime = join(base, 'primary', 'Pullwave Anime');
    const primaryManga = join(base, 'primary', 'Pullwave Manga');
    const secondAnime = join(base, 'second-anime');
    const secondManga = join(base, 'second-manga');
    mkdirSync(userData, { recursive: true });
    mkdirSync(primaryAnime, { recursive: true });
    mkdirSync(primaryManga, { recursive: true });
    mkdirSync(secondAnime, { recursive: true });
    mkdirSync(secondManga, { recursive: true });

    const animeStorage: StorageManager = new StorageManager({
        section: 'anime',
        storePath: join(userData, 'anime-storage-volumes.json'),
        initialPrimaryDir: primaryAnime,
        otherRoots: (): string[] => {
            return mangaStorage.getVolumes().map((volume) => {
                return volume.rootPath;
            });
        },
        generateId: () => {
            return 'disk-2';
        },
        now: () => {
            return 1700000000000;
        }
    });
    const mangaStorage: StorageManager = new StorageManager({
        section: 'manga',
        storePath: join(userData, 'manga-storage-volumes.json'),
        initialPrimaryDir: primaryManga,
        otherRoots: (): string[] => {
            return animeStorage.getVolumes().map((volume) => {
                return volume.rootPath;
            });
        },
        generateId: () => {
            return 'disk-2';
        },
        now: () => {
            return 1700000000000;
        }
    });
    const operationLocks = {
        anime: createStorageOperationLock(),
        manga: createStorageOperationLock()
    };
    const animeDb = new AnimeDb(':memory:');
    const mangaDb = new MangaDb(':memory:');
    const sent: Array<{ channel: string; payload: unknown }> = [];
    const ipc = createIpc();
    let nextAddAnimeDir: string | null = secondAnime;
    let nextAddMangaDir: string | null = secondManga;
    let nextReconnectAnimeDir: string | null = secondAnime;
    let nextReconnectMangaDir: string | null = secondManga;
    let nextMigrateAnimeDir: string | null = null;
    let nextMigrateMangaDir: string | null = null;
    const savedPrimaryDirs: Array<{ section: 'anime' | 'manga'; directory: string }> = [];
    let failSavePrimary: Error | null = null;
    let onBeforeMigrateChoose: (() => void) | null = null;

    const anime = {
        db: animeDb,
        queue: {
            list: vi.fn(() => {
                return [];
            }),
            forget: vi.fn(),
            setFoldersMoving: vi.fn()
        },
        handlers: {
            refreshMetadata: vi.fn(),
            subtitles: {
                forgetGenerations: vi.fn(),
                jobs: vi.fn(() => {
                    return { translations: [], generations: [] };
                })
            }
        }
    };
    const manga = {
        db: mangaDb,
        queue: {
            list: vi.fn(() => {
                return [];
            }),
            forget: vi.fn(),
            setFoldersMoving: vi.fn()
        },
        handlers: {
            refreshMetadata: vi.fn(),
            translations: {
                isTranslating: vi.fn(() => {
                    return false;
                }),
                forget: vi.fn(),
                forgetWork: vi.fn(),
                relink: vi.fn(async () => {
                    return 0;
                })
            },
            covers: { remove: vi.fn() },
            repair: {
                isRepairing: vi.fn(() => {
                    return false;
                })
            },
            isChapterOffline: vi.fn<(chapterId: number) => boolean>(() => {
                return false;
            })
        }
    };

    registerStorageHandlers({
        ipcMain: ipc.ipcMain,
        storages: { anime: animeStorage, manga: mangaStorage },
        anime: anime as unknown as Parameters<typeof registerStorageHandlers>[0]['anime'],
        manga: manga as unknown as Parameters<typeof registerStorageHandlers>[0]['manga'],
        platform: process.platform,
        operationLocks,
        chooseVolumeFolder: async (section) => {
            return section === 'anime' ? nextAddAnimeDir : nextAddMangaDir;
        },
        chooseReconnectFolder: async (section) => {
            return section === 'anime' ? nextReconnectAnimeDir : nextReconnectMangaDir;
        },
        chooseMigrateFolder: async (section) => {
            onBeforeMigrateChoose?.();
            return section === 'anime' ? nextMigrateAnimeDir : nextMigrateMangaDir;
        },
        savePrimaryDirectory: (section, directory) => {
            if (failSavePrimary !== null) {
                throw failSavePrimary;
            }
            savedPrimaryDirs.push({ section, directory });
        },
        openFolder: vi.fn(),
        send: (channel, payload) => {
            sent.push({ channel, payload });
        }
    });

    return {
        primaryAnime,
        primaryManga,
        secondAnime,
        secondManga,
        animeStorage,
        mangaStorage,
        animeDb,
        mangaDb,
        anime,
        manga,
        operationLocks,
        ipc,
        sent,
        setAddDir: (section: 'anime' | 'manga', dir: string | null) => {
            if (section === 'anime') {
                nextAddAnimeDir = dir;
            } else {
                nextAddMangaDir = dir;
            }
        },
        setReconnectDir: (section: 'anime' | 'manga', dir: string | null) => {
            if (section === 'anime') {
                nextReconnectAnimeDir = dir;
            } else {
                nextReconnectMangaDir = dir;
            }
        },
        setMigrateDir: (section: 'anime' | 'manga', dir: string | null) => {
            if (section === 'anime') {
                nextMigrateAnimeDir = dir;
            } else {
                nextMigrateMangaDir = dir;
            }
        },
        setFailSavePrimary: (error: Error | null) => {
            failSavePrimary = error;
        },
        setOnBeforeMigrateChoose: (fn: (() => void) | null) => {
            onBeforeMigrateChoose = fn;
        },
        savedPrimaryDirs
    };
}

describe('registerStorageHandlers', () => {
    it('adds volumes independently per section, moves anime across volumes, and notifies renderer', async () => {
        const harness = createHarness();
        const add = await harness.ipc.invoke<{ ok: boolean; volume?: { id: string } }>(IPC.storageAddVolume, 'anime', 'Anime Disk Two');
        expect(add.ok).toBe(true);
        expect(harness.animeStorage.getVolumes()).toHaveLength(2);
        expect(harness.mangaStorage.getVolumes()).toHaveLength(1);

        const epDir = join(harness.primaryAnime, 'Cowboy Bebop', 'Episode 1');
        mkdirSync(epDir, { recursive: true });
        const video = join(epDir, 'Cowboy Bebop Episode 1.mp4');
        writeFileSync(video, 'bebop-video');
        const anime = harness.animeDb.upsertAnime({ title: 'Cowboy Bebop', query: 'bebop', searchIndex: 1 });
        const ep = harness.animeDb.ensureEpisode(anime.id, '1');
        const loc = harness.animeStorage.locationOfPath(video)!;
        harness.animeDb.markDone(ep.id, video, 11, loc);

        const snapshot = await harness.ipc.invoke<{ section: string; volumes: Array<{ id: string }>; items: Array<Record<string, unknown>> }>(IPC.storageList, 'anime');
        expect(snapshot.section).toBe('anime');
        expect(snapshot.volumes).toHaveLength(2);
        expect(snapshot.items).toEqual([
            {
                section: 'anime',
                id: anime.id,
                title: 'Cowboy Bebop',
                volumeId: 'primary',
                volumeIds: ['primary'],
                volumeLabel: 'Primary Library',
                folderPath: join(harness.primaryAnime, 'Cowboy Bebop'),
                fileCount: 1,
                sizeBytes: 11,
                status: 'ok',
                hasOfflineFiles: false,
                hasMissingFiles: false,
                isMixedVolumes: false
            }
        ]);

        const moved = await harness.ipc.invoke(IPC.storageMoveItem, 'anime', anime.id, 'disk-2');
        expect(moved).toEqual({ ok: true, section: 'anime', itemId: anime.id, files: 1, toVolumeId: 'disk-2' });
        expect(existsSync(join(harness.secondAnime, 'Cowboy Bebop', 'Episode 1', 'Cowboy Bebop Episode 1.mp4'))).toBe(true);
        expect(harness.sent.some((event) => {
            return event.channel === IPC.eventStorageMoveProgress;
        })).toBe(true);
        expect(harness.sent.some((event) => {
            return event.channel === IPC.eventAnimeLibrary;
        })).toBe(true);
    });

    it('keeps manga untouched when removing a separate anime folder and blocks cross-section overlap', async () => {
        const harness = createHarness();
        const parent = makeTempDir();
        const animeDisk = join(parent, 'anime');
        const mangaDisk = join(parent, 'manga');
        mkdirSync(animeDisk);
        mkdirSync(mangaDisk);
        harness.setAddDir('anime', animeDisk);
        harness.setAddDir('manga', animeDisk);
        await harness.ipc.invoke(IPC.storageAddVolume, 'anime', 'Anime Disk');
        expect(await harness.ipc.invoke(IPC.storageAddVolume, 'manga', 'Same Folder')).toEqual({ ok: false, reason: 'overlap' });

        harness.setAddDir('manga', mangaDisk);
        await harness.ipc.invoke(IPC.storageAddVolume, 'manga', 'Manga Disk');

        const epDir = join(animeDisk, 'Lost Anime', 'Episode 1');
        const mangaDir = join(mangaDisk, 'Kept Manga');
        mkdirSync(epDir, { recursive: true });
        mkdirSync(mangaDir, { recursive: true });
        const video = join(epDir, 'Lost Anime Episode 1.mp4');
        const cbz = join(mangaDir, 'Chapter 1.cbz');
        writeFileSync(video, 'lost');
        writeFileSync(cbz, 'kept');

        const anime = harness.animeDb.upsertAnime({ title: 'Lost Anime', query: 'lost', searchIndex: 1 });
        const ep = harness.animeDb.ensureEpisode(anime.id, '1');
        harness.animeDb.markDone(ep.id, video, 4, harness.animeStorage.locationOfPath(video)!);

        const manga = harness.mangaDb.upsertManga({ sourceId: 'src', remoteId: 1, title: 'Kept Manga', thumbnailUrl: null });
        const chapter = harness.mangaDb.ensureChapter(manga.id, { remoteId: 1, name: 'Chapter 1', number: 1, dateUploaded: null, scanlator: null, sourceOrder: 1 });
        harness.mangaDb.markDone(chapter.id, cbz, 4, 1, harness.mangaStorage.locationOfPath(cbz)!);

        const refused = await harness.ipc.invoke(IPC.storageRemoveVolume, 'anime', 'disk-2', false);
        expect(refused).toEqual({ ok: false, reason: 'not-empty', itemCount: 1 });

        const removed = await harness.ipc.invoke(IPC.storageRemoveVolume, 'anime', 'disk-2', true);
        expect(removed).toEqual({ ok: true, removedCount: 1 });
        expect(harness.animeDb.list()).toEqual([]);
        expect(harness.mangaDb.list()).toHaveLength(1);
        expect(harness.mangaStorage.getVolume('disk-2')).not.toBeNull();
        expect(existsSync(video)).toBe(true);
        expect(existsSync(cbz)).toBe(true);
    });

    it('purges a single manga item using forgetWork without touching files on disk', async () => {
        const harness = createHarness();
        const mangaDir = join(harness.primaryManga, 'Akira');
        mkdirSync(mangaDir, { recursive: true });
        const cbz = join(mangaDir, 'Chapter 1.cbz');
        writeFileSync(cbz, 'cbz');
        const manga = harness.mangaDb.upsertManga({ sourceId: 'src', remoteId: 5, title: 'Akira', thumbnailUrl: null });
        const chapter = harness.mangaDb.ensureChapter(manga.id, { remoteId: 10, name: 'Chapter 1', number: 1, dateUploaded: null, scanlator: null, sourceOrder: 1 });
        harness.mangaDb.markDone(chapter.id, cbz, 3, 1);

        const purged = await harness.ipc.invoke(IPC.storagePurgeItem, 'manga', manga.id);
        expect(purged).toEqual({ ok: true });
        expect(harness.mangaDb.list()).toEqual([]);
        expect(existsSync(cbz)).toBe(true);
        expect(harness.manga.handlers.translations.forgetWork).toHaveBeenCalledWith([chapter.id]);
        expect(harness.manga.handlers.translations.forget).not.toHaveBeenCalled();
    });

    it('refuses removing the default anime volume while a queued anime job has no volume_id yet', async () => {
        const harness = createHarness();
        await harness.ipc.invoke(IPC.storageAddVolume, 'anime', 'Disk Two');
        harness.animeStorage.setDefaultVolume('disk-2');
        harness.anime.queue.list.mockReturnValue([
            {
                episodeId: 99,
                animeId: 42,
                animeTitle: 'Pending',
                episode: '1',
                status: 'queued',
                percent: 0,
                speed: '',
                eta: '',
                error: null,
                parts: null,
                postProcess: null,
                postProcessSteps: []
            }
        ] as never);

        const removed = await harness.ipc.invoke(IPC.storageRemoveVolume, 'anime', 'disk-2', true);
        expect(removed).toEqual({ ok: false, reason: 'busy' });
    });

    it('calls forgetWork before purging manga chapters on volume removal', async () => {
        const harness = createHarness();
        await harness.ipc.invoke(IPC.storageAddVolume, 'manga', 'Disk Two');
        const mangaDir = join(harness.secondManga, 'Lost Manga');
        mkdirSync(mangaDir, { recursive: true });
        const cbz = join(mangaDir, 'Chapter 1.cbz');
        writeFileSync(cbz, 'cbz');
        const manga = harness.mangaDb.upsertManga({ sourceId: 'src', remoteId: 9, title: 'Lost Manga', thumbnailUrl: null });
        const chapter = harness.mangaDb.ensureChapter(manga.id, { remoteId: 19, name: 'Chapter 1', number: 1, dateUploaded: null, scanlator: null, sourceOrder: 1 });
        harness.mangaDb.markDone(chapter.id, cbz, 3, 1, harness.mangaStorage.locationOfPath(cbz)!);

        const events: string[] = [];
        const origPurge = harness.mangaDb.purgeVolumeChapters.bind(harness.mangaDb);
        harness.manga.handlers.translations.forgetWork.mockImplementation(() => {
            events.push('forgetWork');
        });
        harness.mangaDb.purgeVolumeChapters = (volumeId) => {
            events.push('purge');
            return origPurge(volumeId);
        };

        const removed = await harness.ipc.invoke(IPC.storageRemoveVolume, 'manga', 'disk-2', true);
        expect(removed).toEqual({ ok: true, removedCount: 1 });
        expect(events).toEqual(['forgetWork', 'purge']);
        expect(harness.manga.handlers.translations.forget).not.toHaveBeenCalled();
    });

    it('relinks paused manga output_path when reconnecting a volume', async () => {
        const harness = createHarness();
        await harness.ipc.invoke(IPC.storageAddVolume, 'manga', 'Disk Two');
        const movedRoot = makeTempDir();
        const oldCbz = join(harness.secondManga, 'Paused Series', 'Ch 1.cbz');
        const pausedOutput = join(harness.secondManga, 'Paused Series', 'Ch 2.cbz');
        mkdirSync(join(harness.secondManga, 'Paused Series'), { recursive: true });
        writeFileSync(oldCbz, 'cbz');
        const manga = harness.mangaDb.upsertManga({ sourceId: 'src', remoteId: 11, title: 'Paused Series', thumbnailUrl: null });
        const ch1 = harness.mangaDb.ensureChapter(manga.id, { remoteId: 1, name: 'Ch 1', number: 1, dateUploaded: null, scanlator: null, sourceOrder: 1 });
        const ch2 = harness.mangaDb.ensureChapter(manga.id, { remoteId: 2, name: 'Ch 2', number: 2, dateUploaded: null, scanlator: null, sourceOrder: 2 });
        harness.mangaDb.markDone(ch1.id, oldCbz, 3, 1, harness.mangaStorage.locationOfPath(oldCbz)!);
        harness.mangaDb.markDownloading(ch2.id, pausedOutput);
        harness.mangaDb.markPaused(ch2.id);

        const markerContent = readFileSync(join(harness.secondManga, STORAGE_MARKER_FILES.manga), 'utf-8');
        writeFileSync(join(movedRoot, STORAGE_MARKER_FILES.manga), markerContent);
        rmSync(harness.secondManga, { recursive: true, force: true });
        harness.setReconnectDir('manga', movedRoot);

        const reconnected = await harness.ipc.invoke<{ ok: boolean; relinkedCount?: number }>(IPC.storageReconnectVolume, 'manga', 'disk-2');
        expect(reconnected.ok).toBe(true);
        expect(reconnected.relinkedCount).toBe(1);
        expect(harness.mangaDb.outputPathOf(ch2.id)).toBe(join(movedRoot, 'Paused Series', 'Ch 2.cbz'));
    });

    it('reports removedCount as 0 when purging a volume removes only part of a mixed-volume anime', async () => {
        const harness = createHarness();
        await harness.ipc.invoke(IPC.storageAddVolume, 'anime', 'Disk Two');

        const ep1Dir = join(harness.primaryAnime, 'Mixed Show', 'Episode 1');
        const ep2Dir = join(harness.secondAnime, 'Mixed Show', 'Episode 2');
        mkdirSync(ep1Dir, { recursive: true });
        mkdirSync(ep2Dir, { recursive: true });
        const video1 = join(ep1Dir, 'Mixed Show Episode 1.mp4');
        const video2 = join(ep2Dir, 'Mixed Show Episode 2.mp4');
        writeFileSync(video1, 'one');
        writeFileSync(video2, 'two');

        const anime = harness.animeDb.upsertAnime({ title: 'Mixed Show', query: 'mixed', searchIndex: 1 });
        const ep1 = harness.animeDb.ensureEpisode(anime.id, '1');
        const ep2 = harness.animeDb.ensureEpisode(anime.id, '2');
        harness.animeDb.markDone(ep1.id, video1, 3, harness.animeStorage.locationOfPath(video1)!);
        harness.animeDb.markDone(ep2.id, video2, 3, harness.animeStorage.locationOfPath(video2)!);

        const removed = await harness.ipc.invoke(IPC.storageRemoveVolume, 'anime', 'disk-2', true);
        expect(removed).toEqual({ ok: true, removedCount: 0 });
        expect(harness.animeDb.getLibraryAnime(anime.id)?.episodes).toHaveLength(1);
    });

    it('preserves db rows when storage.removeVolumeRecord fails', async () => {
        const harness = createHarness();
        await harness.ipc.invoke(IPC.storageAddVolume, 'anime', 'Disk Two');
        const epDir = join(harness.secondAnime, 'Keep Me', 'Episode 1');
        mkdirSync(epDir, { recursive: true });
        const video = join(epDir, 'Keep Me Episode 1.mp4');
        writeFileSync(video, 'data');
        const anime = harness.animeDb.upsertAnime({ title: 'Keep Me', query: 'keep', searchIndex: 1 });
        const ep = harness.animeDb.ensureEpisode(anime.id, '1');
        harness.animeDb.markDone(ep.id, video, 4, harness.animeStorage.locationOfPath(video)!);

        harness.animeStorage.removeVolumeRecord = () => {
            throw new Error('EROFS');
        };

        await expect(harness.ipc.invoke(IPC.storageRemoveVolume, 'anime', 'disk-2', true)).rejects.toThrow('EROFS');
        expect(harness.animeDb.list()).toHaveLength(1);
        expect(harness.animeDb.getEpisode(ep.id)?.status).toBe('done');
    });

    it('purges rows with null volume_id whose filePath falls under the removed volume', async () => {
        const harness = createHarness();
        await harness.ipc.invoke(IPC.storageAddVolume, 'anime', 'Disk Two');
        const epDir = join(harness.secondAnime, 'Legacy Show', 'Episode 1');
        mkdirSync(epDir, { recursive: true });
        const video = join(epDir, 'Legacy Show Episode 1.mp4');
        writeFileSync(video, 'legacy');
        const anime = harness.animeDb.upsertAnime({ title: 'Legacy Show', query: 'legacy', searchIndex: 1 });
        const ep = harness.animeDb.ensureEpisode(anime.id, '1');
        harness.animeDb.markDone(ep.id, video, 6, null);

        const removed = await harness.ipc.invoke(IPC.storageRemoveVolume, 'anime', 'disk-2', true);
        expect(removed).toEqual({ ok: true, removedCount: 1 });
        expect(harness.animeDb.list()).toEqual([]);
        expect(existsSync(video)).toBe(true);
    });

    it('keeps anime and manga operation locks independent', async () => {
        const harness = createHarness();
        const releaseAnime = harness.operationLocks.anime.acquire();
        try {
            expect(await harness.ipc.invoke(IPC.storageAddVolume, 'anime', 'Blocked')).toEqual({ ok: false, reason: 'failed' });
            const mangaAdded = await harness.ipc.invoke<{ ok: boolean }>(IPC.storageAddVolume, 'manga', 'Unblocked');
            expect(mangaAdded.ok).toBe(true);
        } finally {
            releaseAnime();
        }
    });

    it('skips offline manga chapters during storageImportVolume using isChapterOffline', async () => {
        const harness = createHarness();
        await harness.ipc.invoke(IPC.storageAddVolume, 'manga', 'Disk Two');
        const mangaDir = join(harness.secondManga, 'Offline Manga');
        mkdirSync(mangaDir, { recursive: true });
        const cbz = join(mangaDir, 'Chapter 1.cbz');
        writeFileSync(cbz, 'cbz');
        const manga = harness.mangaDb.upsertManga({ sourceId: 'local', remoteId: 1, title: 'Offline Manga', thumbnailUrl: null });
        const ch = harness.mangaDb.ensureChapter(manga.id, { remoteId: 1, name: 'Chapter 1', number: 1, dateUploaded: null, scanlator: null, sourceOrder: 1 });
        harness.mangaDb.markDone(ch.id, '/missing-mount/Offline Manga/Chapter 1.cbz', 3, 1, { volumeId: 'offline-vol', relativePath: 'Offline Manga/Chapter 1.cbz' });
        harness.manga.handlers.isChapterOffline.mockImplementation((chapterId: number) => {
            return chapterId === ch.id;
        });

        const imported = await harness.ipc.invoke<{ ok: boolean; relinked?: number }>(IPC.storageImportVolume, 'manga', 'disk-2');
        expect(imported.ok).toBe(true);
        expect(harness.mangaDb.getChapterLocation(ch.id)?.filePath).toBe('/missing-mount/Offline Manga/Chapter 1.cbz');
    });

    it('emits library event when storageList detects a volume transitioning between online and offline', async () => {
        const harness = createHarness();
        await harness.ipc.invoke(IPC.storageAddVolume, 'anime', 'Removable');
        const markerPath = join(harness.secondAnime, STORAGE_MARKER_FILES.anime);
        const markerContent = readFileSync(markerPath, 'utf-8');
        harness.sent.length = 0;

        await harness.ipc.invoke(IPC.storageList, 'anime');
        expect(harness.sent.filter((event) => {
            return event.channel === IPC.eventAnimeLibrary;
        })).toHaveLength(0);

        rmSync(markerPath);
        await harness.ipc.invoke(IPC.storageList, 'anime');
        expect(harness.sent.filter((event) => {
            return event.channel === IPC.eventAnimeLibrary;
        })).toHaveLength(1);

        writeFileSync(markerPath, markerContent);
        await harness.ipc.invoke(IPC.storageList, 'anime');
        expect(harness.sent.filter((event) => {
            return event.channel === IPC.eventAnimeLibrary;
        })).toHaveLength(2);
    });

    it('migrates a secondary anime volume, preserves its volumeId, removes the old marker, and emits progress', async () => {
        const harness = createHarness();
        await harness.ipc.invoke(IPC.storageAddVolume, 'anime', 'Disk Two');
        const epDir = join(harness.secondAnime, 'Moved Show', 'Episode 1');
        mkdirSync(epDir, { recursive: true });
        const video = join(epDir, 'Moved Show Episode 1.mp4');
        writeFileSync(video, 'video-bytes');

        const anime = harness.animeDb.upsertAnime({ title: 'Moved Show', query: 'moved', searchIndex: 1 });
        const ep = harness.animeDb.ensureEpisode(anime.id, '1');
        harness.animeDb.markDone(ep.id, video, 11, harness.animeStorage.locationOfPath(video)!);

        const destination = join(makeTempDir(), 'anime-disk-2-moved');
        mkdirSync(destination, { recursive: true });
        harness.setMigrateDir('anime', destination);
        harness.sent.length = 0;

        const result = await harness.ipc.invoke<{
            ok: boolean;
            volume?: { id: string; rootPath: string };
            count?: number;
            files?: number;
            destination?: string;
        }>(IPC.storageMigrateVolume, 'anime', 'disk-2');

        expect(result.ok).toBe(true);
        expect(result.volume?.id).toBe('disk-2');
        expect(result.volume?.rootPath).toBe(destination);
        expect(result.count).toBe(1);
        expect(result.files).toBe(1);
        expect(result.destination).toBe(destination);
        expect(existsSync(join(destination, 'Moved Show', 'Episode 1', 'Moved Show Episode 1.mp4'))).toBe(true);
        expect(existsSync(video)).toBe(false);
        expect(existsSync(join(harness.secondAnime, STORAGE_MARKER_FILES.anime))).toBe(false);
        const destMarker = JSON.parse(readFileSync(join(destination, STORAGE_MARKER_FILES.anime), 'utf-8')) as { volumeId: string };
        expect(destMarker.volumeId).toBe('disk-2');
        expect(harness.animeDb.getEpisodeLocation(ep.id)).toEqual({
            animeId: anime.id,
            episodeId: ep.id,
            filePath: join(destination, 'Moved Show', 'Episode 1', 'Moved Show Episode 1.mp4'),
            relativePath: join('Moved Show', 'Episode 1', 'Moved Show Episode 1.mp4'),
            sizeBytes: 11,
            volumeId: 'disk-2'
        });
        expect(harness.savedPrimaryDirs).toEqual([]);
        expect(harness.sent).toEqual([
            { channel: IPC.eventStorageMigrateProgress, payload: { section: 'anime', volumeId: 'disk-2', done: 0, total: 1 } },
            { channel: IPC.eventStorageMigrateProgress, payload: { section: 'anime', volumeId: 'disk-2', done: 1, total: 1 } },
            { channel: IPC.eventAnimeLibrary, payload: undefined },
            { channel: IPC.eventStorageChanged, payload: 'anime' }
        ]);
        expect(harness.anime.handlers.refreshMetadata).toHaveBeenCalledWith(ep.id);
        expect(harness.anime.queue.setFoldersMoving).toHaveBeenNthCalledWith(1, true);
        expect(harness.anime.queue.setFoldersMoving).toHaveBeenLastCalledWith(false);
    });

    it('migrates a primary volume and persists savePrimaryDirectory, rolling back volume root, DB, and files if savePrimaryDirectory throws', async () => {
        const harness = createHarness();
        const epDir = join(harness.primaryAnime, 'Rollback Show', 'Episode 1');
        mkdirSync(epDir, { recursive: true });
        const video = join(epDir, 'Rollback Show Episode 1.mp4');
        writeFileSync(video, 'rollback-bytes');
        const anime = harness.animeDb.upsertAnime({ title: 'Rollback Show', query: 'rollback', searchIndex: 1 });
        const ep = harness.animeDb.ensureEpisode(anime.id, '1');
        harness.animeDb.markDone(ep.id, video, 14, harness.animeStorage.locationOfPath(video)!);

        const destination = join(makeTempDir(), 'primary-moved');
        mkdirSync(destination, { recursive: true });
        harness.setMigrateDir('anime', destination);
        harness.setFailSavePrimary(new Error('disk readonly'));

        const failed = await harness.ipc.invoke<{ ok: boolean; reason?: string }>(IPC.storageMigrateVolume, 'anime', 'primary');
        expect(failed).toEqual({ ok: false, reason: 'failed' });
        expect(harness.animeStorage.getVolume('primary')?.rootPath).toBe(harness.primaryAnime);
        expect(harness.savedPrimaryDirs).toEqual([]);
        expect(existsSync(video)).toBe(true);
        expect(existsSync(join(destination, 'Rollback Show'))).toBe(false);
        expect(harness.animeDb.getEpisodeLocation(ep.id)?.filePath).toBe(video);
        expect(harness.anime.queue.setFoldersMoving).toHaveBeenNthCalledWith(1, true);
        expect(harness.anime.queue.setFoldersMoving).toHaveBeenLastCalledWith(false);

        harness.setFailSavePrimary(null);
        const succeeded = await harness.ipc.invoke<{ ok: boolean; destination?: string }>(IPC.storageMigrateVolume, 'anime', 'primary');
        expect(succeeded.ok).toBe(true);
        expect(succeeded.destination).toBe(destination);
        expect(harness.animeStorage.getVolume('primary')?.rootPath).toBe(destination);
        expect(harness.savedPrimaryDirs).toEqual([{ section: 'anime', directory: destination }]);
        expect(existsSync(join(destination, 'Rollback Show', 'Episode 1', 'Rollback Show Episode 1.mp4'))).toBe(true);
        expect(existsSync(video)).toBe(false);
    });

    it('rejects storageMigrateVolume when missing, offline, cancelled, busy before or after dialog, or targeting invalid folder', async () => {
        const harness = createHarness();
        expect(await harness.ipc.invoke(IPC.storageMigrateVolume, 'invalid', 'primary')).toEqual({ ok: false, reason: 'not-found' });
        expect(await harness.ipc.invoke(IPC.storageMigrateVolume, 'anime', 'does-not-exist')).toEqual({ ok: false, reason: 'not-found' });
        await harness.ipc.invoke(IPC.storageAddVolume, 'anime', 'Disk Two');

        harness.setMigrateDir('anime', null);
        expect(await harness.ipc.invoke(IPC.storageMigrateVolume, 'anime', 'disk-2')).toEqual({ ok: false, reason: 'cancelled' });

        harness.setMigrateDir('anime', harness.secondAnime);
        expect(await harness.ipc.invoke(IPC.storageMigrateVolume, 'anime', 'disk-2')).toEqual({ ok: false, reason: 'same' });

        const nested = join(harness.secondAnime, 'nested');
        mkdirSync(nested, { recursive: true });
        harness.setMigrateDir('anime', nested);
        expect(await harness.ipc.invoke(IPC.storageMigrateVolume, 'anime', 'disk-2')).toEqual({ ok: false, reason: 'inside' });

        harness.setMigrateDir('anime', harness.primaryAnime);
        expect(await harness.ipc.invoke(IPC.storageMigrateVolume, 'anime', 'disk-2')).toEqual({ ok: false, reason: 'overlap' });

        const destination = join(makeTempDir(), 'busy-dest');
        mkdirSync(destination, { recursive: true });
        harness.setMigrateDir('anime', destination);
        let release = (): void => {
            return;
        };
        harness.setOnBeforeMigrateChoose(() => {
            release = harness.operationLocks.anime.acquire();
        });
        expect(await harness.ipc.invoke(IPC.storageMigrateVolume, 'anime', 'disk-2')).toEqual({ ok: false, reason: 'busy' });
        harness.setOnBeforeMigrateChoose(null);
        release();

        rmSync(join(harness.secondAnime, STORAGE_MARKER_FILES.anime));
        expect(await harness.ipc.invoke(IPC.storageMigrateVolume, 'anime', 'disk-2')).toEqual({ ok: false, reason: 'offline' });
    });

    it('skips offline and other-volume manga chapters when migrating a manga volume and refreshes migrated metadata', async () => {
        const harness = createHarness();
        await harness.ipc.invoke(IPC.storageAddVolume, 'manga', 'Disk Two');
        const primaryFolder = join(harness.primaryManga, 'My Manga');
        const secondaryFolder = join(harness.secondManga, 'Second Manga');
        const offlineFolder = join(harness.primaryManga, 'Offline Manga');
        mkdirSync(primaryFolder, { recursive: true });
        mkdirSync(secondaryFolder, { recursive: true });
        mkdirSync(offlineFolder, { recursive: true });
        const primaryFile = join(primaryFolder, 'Chapter 1.cbz');
        const secondaryFile = join(secondaryFolder, 'Chapter 1.cbz');
        const offlineFile = join(offlineFolder, 'Chapter 1.cbz');
        writeFileSync(primaryFile, 'primary');
        writeFileSync(secondaryFile, 'secondary');
        writeFileSync(offlineFile, 'offline');

        const m1 = harness.mangaDb.upsertManga({ sourceId: 's', remoteId: 1, title: 'My Manga', thumbnailUrl: null });
        const ch1 = harness.mangaDb.ensureChapter(m1.id, { remoteId: 1, name: 'Ch 1', number: 1, dateUploaded: null, scanlator: null, sourceOrder: 1 });
        harness.mangaDb.markDone(ch1.id, primaryFile, 7, 1, harness.mangaStorage.locationOfPath(primaryFile)!);

        const m2 = harness.mangaDb.upsertManga({ sourceId: 's', remoteId: 2, title: 'Second Manga', thumbnailUrl: null });
        const ch2 = harness.mangaDb.ensureChapter(m2.id, { remoteId: 1, name: 'Ch 1', number: 1, dateUploaded: null, scanlator: null, sourceOrder: 1 });
        harness.mangaDb.markDone(ch2.id, secondaryFile, 9, 1, harness.mangaStorage.locationOfPath(secondaryFile)!);

        const m3 = harness.mangaDb.upsertManga({ sourceId: 's', remoteId: 3, title: 'Offline Manga', thumbnailUrl: null });
        const ch3 = harness.mangaDb.ensureChapter(m3.id, { remoteId: 1, name: 'Ch 1', number: 1, dateUploaded: null, scanlator: null, sourceOrder: 1 });
        harness.mangaDb.markDone(ch3.id, offlineFile, 7, 1, harness.mangaStorage.locationOfPath(offlineFile)!);
        harness.manga.handlers.isChapterOffline.mockImplementation((chapterId: number) => {
            return chapterId === ch3.id;
        });

        const destination = join(makeTempDir(), 'primary-manga-moved');
        mkdirSync(destination, { recursive: true });
        harness.setMigrateDir('manga', destination);

        const result = await harness.ipc.invoke<{ ok: boolean; count?: number; files?: number }>(IPC.storageMigrateVolume, 'manga', 'primary');
        expect(result.ok).toBe(true);
        expect(result.count).toBe(1);
        expect(result.files).toBe(1);
        expect(existsSync(join(destination, 'My Manga', 'Chapter 1.cbz'))).toBe(true);
        expect(existsSync(secondaryFile)).toBe(true);
        expect(existsSync(offlineFile)).toBe(true);
        expect(harness.mangaDb.getChapterLocation(ch2.id)?.volumeId).toBe('disk-2');
        expect(harness.mangaDb.getChapterLocation(ch3.id)?.filePath).toBe(offlineFile);
        expect(harness.manga.handlers.refreshMetadata).toHaveBeenCalledTimes(1);
        expect(harness.manga.handlers.refreshMetadata).toHaveBeenCalledWith(m1.id);
        expect(harness.manga.handlers.refreshMetadata).not.toHaveBeenCalledWith(m3.id);
    });
});
