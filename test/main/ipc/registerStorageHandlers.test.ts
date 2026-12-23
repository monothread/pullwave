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
        }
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
});
