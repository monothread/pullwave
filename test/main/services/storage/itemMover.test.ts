import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { STORAGE_MARKER_FILES } from '@shared/storage';
import { AnimeDb } from '@main/services/animeDb';
import { MangaDb } from '@main/services/manga/mangaDb';
import { moveAnimeItemToVolume, moveMangaItemToVolume } from '@main/services/storage/itemMover';
import { PRIMARY_VOLUME_ID, StorageManager } from '@main/services/storage/storageManager';
import { cleanTempDirs, makeTempDir } from '../../../helpers/tempDir';

afterEach(() => {
    cleanTempDirs();
});

async function createSetup() {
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

    const animeStorage = new StorageManager({
        section: 'anime',
        storePath: join(userData, 'anime-storage-volumes.json'),
        initialPrimaryDir: primaryAnime,
        generateId: () => {
            return 'disk-2';
        },
        now: () => {
            return 1700000000000;
        }
    });
    const mangaStorage = new StorageManager({
        section: 'manga',
        storePath: join(userData, 'manga-storage-volumes.json'),
        initialPrimaryDir: primaryManga,
        generateId: () => {
            return 'disk-2';
        },
        now: () => {
            return 1700000000000;
        }
    });
    expect((await animeStorage.addVolume(secondAnime, 'Anime Disk 2')).ok).toBe(true);
    expect((await mangaStorage.addVolume(secondManga, 'Manga Disk 2')).ok).toBe(true);
    const animeDb = new AnimeDb(':memory:');
    const mangaDb = new MangaDb(':memory:');
    return { base, primaryAnime, primaryManga, secondAnime, secondManga, animeStorage, mangaStorage, animeDb, mangaDb };
}

describe('itemMover', () => {
    it('moves an anime item with subtitles and metadata across volumes and updates db locations', async () => {
        const { primaryAnime, secondAnime, animeStorage, animeDb } = await createSetup();
        const episodeDir = join(primaryAnime, 'Frieren', 'Episode 1');
        mkdirSync(episodeDir, { recursive: true });
        const videoPath = join(episodeDir, 'Frieren Episode 1.mp4');
        const subPath = join(episodeDir, 'Frieren Episode 1.vtt');
        const metaPath = join(episodeDir, 'pullwave.json');
        writeFileSync(videoPath, 'video-bytes-1234');
        writeFileSync(subPath, 'WEBVTT');
        writeFileSync(metaPath, JSON.stringify({ version: 1 }));

        const anime = animeDb.upsertAnime({ title: 'Frieren', query: 'frieren', searchIndex: 1 });
        const episode = animeDb.ensureEpisode(anime.id, '1');
        const location = animeStorage.locationOfPath(videoPath)!;
        animeDb.markDone(episode.id, videoPath, 16, location);

        const progressEvents: Array<{ done: number; total: number }> = [];
        const result = await moveAnimeItemToVolume({
            db: animeDb,
            storage: animeStorage,
            animeId: anime.id,
            targetVolumeId: 'disk-2',
            platform: process.platform,
            onProgress: (progress) => {
                progressEvents.push({ done: progress.done, total: progress.total });
            }
        });

        expect(result).toEqual({ ok: true, section: 'anime', itemId: anime.id, files: 3, toVolumeId: 'disk-2' });
        expect(progressEvents[progressEvents.length - 1]).toEqual({ done: 3, total: 3 });

        const movedVideo = join(secondAnime, 'Frieren', 'Episode 1', 'Frieren Episode 1.mp4');
        expect(existsSync(movedVideo)).toBe(true);
        expect(readFileSync(movedVideo, 'utf-8')).toBe('video-bytes-1234');
        expect(existsSync(join(secondAnime, 'Frieren', 'Episode 1', 'Frieren Episode 1.vtt'))).toBe(true);
        expect(existsSync(join(secondAnime, 'Frieren', 'Episode 1', 'pullwave.json'))).toBe(true);
        expect(existsSync(videoPath)).toBe(false);
        expect(existsSync(episodeDir)).toBe(false);

        expect(animeDb.getEpisodeLocation(episode.id)).toEqual({
            episodeId: episode.id,
            animeId: anime.id,
            volumeId: 'disk-2',
            relativePath: join('Frieren', 'Episode 1', 'Frieren Episode 1.mp4'),
            filePath: movedVideo,
            sizeBytes: 16
        });
    });

    it('rejects moving an anime when destination lacks free space without modifying source', async () => {
        const { primaryAnime, secondAnime, animeStorage, animeDb } = await createSetup();
        const episodeDir = join(primaryAnime, 'Naruto', 'Episode 1');
        mkdirSync(episodeDir, { recursive: true });
        const videoPath = join(episodeDir, 'Naruto Episode 1.mp4');
        writeFileSync(videoPath, '0123456789');

        const anime = animeDb.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 1 });
        const episode = animeDb.ensureEpisode(anime.id, '1');
        animeDb.markDone(episode.id, videoPath, 10);

        const probedPaths: string[] = [];
        const result = await moveAnimeItemToVolume({
            db: animeDb,
            storage: animeStorage,
            animeId: anime.id,
            targetVolumeId: 'disk-2',
            platform: process.platform,
            onProgress: () => {
                return undefined;
            },
            readSpace: async (target) => {
                probedPaths.push(target);
                return { totalBytes: 1000, freeBytes: 5 };
            }
        });

        expect(result.ok).toBe(false);
        expect(probedPaths).toEqual([secondAnime]);
        expect(existsSync(videoPath)).toBe(true);
    });

    it('rejects moving when source or target volume is offline', async () => {
        const { secondAnime, animeStorage, animeDb } = await createSetup();
        const episodeDir = join(secondAnime, 'Bleach', 'Episode 1');
        mkdirSync(episodeDir, { recursive: true });
        const videoPath = join(episodeDir, 'Bleach Episode 1.mp4');
        writeFileSync(videoPath, 'video');

        const anime = animeDb.upsertAnime({ title: 'Bleach', query: 'bleach', searchIndex: 1 });
        const episode = animeDb.ensureEpisode(anime.id, '1');
        const location = animeStorage.locationOfPath(videoPath)!;
        animeDb.markDone(episode.id, videoPath, 5, location);

        rmSync(join(secondAnime, STORAGE_MARKER_FILES.anime));

        const fromOffline = await moveAnimeItemToVolume({
            db: animeDb,
            storage: animeStorage,
            animeId: anime.id,
            targetVolumeId: PRIMARY_VOLUME_ID,
            platform: process.platform,
            onProgress: () => {
                return undefined;
            }
        });
        expect(fromOffline).toEqual({ ok: false, reason: 'source-offline' });

        const toOffline = await moveAnimeItemToVolume({
            db: animeDb,
            storage: animeStorage,
            animeId: anime.id,
            targetVolumeId: 'disk-2',
            platform: process.platform,
            onProgress: () => {
                return undefined;
            }
        });
        expect(toOffline).toEqual({ ok: false, reason: 'target-offline' });
    });

    it('moves a manga cbz and translation sidecar across volumes and refreshes metadata', async () => {
        const { primaryManga, secondManga, mangaStorage, mangaDb } = await createSetup();
        const mangaDir = join(primaryManga, 'Berserk');
        mkdirSync(mangaDir, { recursive: true });
        const cbzPath = join(mangaDir, 'Chapter 1.cbz');
        const translationPath = `${cbzPath}.portuguese-brazil.translation`;
        writeFileSync(cbzPath, 'cbz-data-123');
        writeFileSync(translationPath, 'translation-data');

        const manga = mangaDb.upsertManga({ sourceId: 'src', remoteId: 1, title: 'Berserk', thumbnailUrl: null });
        const chapter = mangaDb.ensureChapter(manga.id, { remoteId: 10, name: 'Chapter 1', number: 1, dateUploaded: null, scanlator: null, sourceOrder: 1 });
        const location = mangaStorage.locationOfPath(cbzPath)!;
        mangaDb.markDone(chapter.id, cbzPath, 12, 20, location);

        const result = await moveMangaItemToVolume({
            db: mangaDb,
            storage: mangaStorage,
            mangaId: manga.id,
            targetVolumeId: 'disk-2',
            platform: process.platform,
            onProgress: () => {
                return undefined;
            }
        });

        expect(result).toEqual({ ok: true, section: 'manga', itemId: manga.id, files: 2, toVolumeId: 'disk-2' });
        const movedCbz = join(secondManga, 'Berserk', 'Chapter 1.cbz');
        expect(existsSync(movedCbz)).toBe(true);
        expect(existsSync(`${movedCbz}.portuguese-brazil.translation`)).toBe(true);
        expect(existsSync(join(secondManga, 'Berserk', 'pullwave.json'))).toBe(true);
        expect(existsSync(cbzPath)).toBe(false);

        expect(mangaDb.getChapterLocation(chapter.id)).toEqual({
            chapterId: chapter.id,
            mangaId: manga.id,
            volumeId: 'disk-2',
            relativePath: join('Berserk', 'Chapter 1.cbz'),
            filePath: movedCbz,
            sizeBytes: 12
        });
    });

    it('rejects moving an item to the same volume', async () => {
        const { primaryAnime, animeStorage, animeDb } = await createSetup();
        const episodeDir = join(primaryAnime, 'One Piece', 'Episode 1');
        mkdirSync(episodeDir, { recursive: true });
        const videoPath = join(episodeDir, 'One Piece Episode 1.mp4');
        writeFileSync(videoPath, 'video');

        const anime = animeDb.upsertAnime({ title: 'One Piece', query: 'one piece', searchIndex: 1 });
        const episode = animeDb.ensureEpisode(anime.id, '1');
        const location = animeStorage.locationOfPath(videoPath)!;
        animeDb.markDone(episode.id, videoPath, 5, location);

        const result = await moveAnimeItemToVolume({
            db: animeDb,
            storage: animeStorage,
            animeId: anime.id,
            targetVolumeId: PRIMARY_VOLUME_ID,
            platform: process.platform,
            onProgress: () => {
                return undefined;
            }
        });
        expect(result).toEqual({ ok: false, reason: 'same-volume' });
    });

    it('does not delete a source file still referenced by another anime row', async () => {
        const { primaryAnime, secondAnime, animeStorage, animeDb } = await createSetup();
        const episodeDir = join(primaryAnime, 'Shared', 'Episode 1');
        mkdirSync(episodeDir, { recursive: true });
        const videoPath = join(episodeDir, 'Shared Episode 1.mp4');
        writeFileSync(videoPath, 'shared-video');

        const first = animeDb.upsertAnime({ title: 'Shared', query: 'shared', searchIndex: 1 });
        const firstEp = animeDb.ensureEpisode(first.id, '1');
        const location = animeStorage.locationOfPath(videoPath)!;
        animeDb.markDone(firstEp.id, videoPath, 12, location);

        const second = animeDb.upsertAnime({ title: 'Shared Alias', query: 'shared', searchIndex: 2 });
        const secondEp = animeDb.ensureEpisode(second.id, '1');
        animeDb.markDone(secondEp.id, videoPath, 12);

        const result = await moveAnimeItemToVolume({
            db: animeDb,
            storage: animeStorage,
            animeId: first.id,
            targetVolumeId: 'disk-2',
            platform: process.platform,
            onProgress: () => {
                return undefined;
            }
        });
        expect(result.ok).toBe(true);
        expect(existsSync(videoPath)).toBe(true);
        expect(existsSync(join(secondAnime, 'Shared', 'Episode 1', 'Shared Episode 1.mp4'))).toBe(true);
    });

    it('rolls back copied files and keeps original DB location when DB commit throws', async () => {
        const { primaryAnime, secondAnime, animeStorage, animeDb } = await createSetup();
        const episodeDir = join(primaryAnime, 'Rollback Show', 'Episode 1');
        mkdirSync(episodeDir, { recursive: true });
        const videoPath = join(episodeDir, 'Rollback Show Episode 1.mp4');
        writeFileSync(videoPath, 'keep-me');

        const anime = animeDb.upsertAnime({ title: 'Rollback Show', query: 'rollback', searchIndex: 1 });
        const episode = animeDb.ensureEpisode(anime.id, '1');
        const location = animeStorage.locationOfPath(videoPath)!;
        animeDb.markDone(episode.id, videoPath, 7, location);

        const failingDb = {
            getLibraryAnime: animeDb.getLibraryAnime.bind(animeDb),
            getEpisodeLocation: animeDb.getEpisodeLocation.bind(animeDb),
            setEpisodeLocations: () => {
                throw new Error('SQLITE_FULL');
            }
        };

        const result = await moveAnimeItemToVolume({
            db: failingDb,
            storage: animeStorage,
            animeId: anime.id,
            targetVolumeId: 'disk-2',
            platform: process.platform,
            onProgress: () => {
                return undefined;
            }
        });

        expect(result).toEqual({ ok: false, reason: 'failed' });
        expect(existsSync(videoPath)).toBe(true);
        expect(existsSync(join(secondAnime, 'Rollback Show', 'Episode 1', 'Rollback Show Episode 1.mp4'))).toBe(false);
    });

    it('preserves committed destination files when checkpointFull and DB rollback both throw', async () => {
        const { primaryAnime, secondAnime, animeStorage, animeDb } = await createSetup();
        const episodeDir = join(primaryAnime, 'Keep Dest', 'Episode 1');
        mkdirSync(episodeDir, { recursive: true });
        const videoPath = join(episodeDir, 'Keep Dest Episode 1.mp4');
        writeFileSync(videoPath, 'important-video');

        const anime = animeDb.upsertAnime({ title: 'Keep Dest', query: 'keep', searchIndex: 1 });
        const episode = animeDb.ensureEpisode(anime.id, '1');
        const location = animeStorage.locationOfPath(videoPath)!;
        animeDb.markDone(episode.id, videoPath, 15, location);

        let calls = 0;
        const db = {
            getLibraryAnime: animeDb.getLibraryAnime.bind(animeDb),
            getEpisodeLocation: animeDb.getEpisodeLocation.bind(animeDb),
            setEpisodeLocations: (updates: Parameters<typeof animeDb.setEpisodeLocations>[0]) => {
                calls += 1;
                if (calls === 1) {
                    animeDb.setEpisodeLocations(updates);
                    return;
                }
                throw new Error('SQLITE_BUSY');
            },
            checkpointFull: () => {
                throw new Error('SQLITE_BUSY');
            }
        };

        const result = await moveAnimeItemToVolume({
            db,
            storage: animeStorage,
            animeId: anime.id,
            targetVolumeId: 'disk-2',
            platform: process.platform,
            onProgress: () => {
                return undefined;
            }
        });

        expect(result).toEqual({ ok: false, reason: 'failed' });
        expect(existsSync(join(secondAnime, 'Keep Dest', 'Episode 1', 'Keep Dest Episode 1.mp4'))).toBe(true);
        expect(existsSync(videoPath)).toBe(true);
    });

    it('restores null size_bytes on anime rollback when oldSizeBytes was null', async () => {
        const { primaryAnime, secondAnime, animeStorage, animeDb } = await createSetup();
        const episodeDir = join(primaryAnime, 'Null Size Show', 'Episode 1');
        mkdirSync(episodeDir, { recursive: true });
        const videoPath = join(episodeDir, 'Null Size Show Episode 1.mp4');
        writeFileSync(videoPath, 'payload-bytes');

        const anime = animeDb.upsertAnime({ title: 'Null Size Show', query: 'null-size', searchIndex: 1 });
        const episode = animeDb.ensureEpisode(anime.id, '1');
        const location = animeStorage.locationOfPath(videoPath)!;
        animeDb.markDone(episode.id, videoPath, null, location);

        let calls = 0;
        const db = {
            getLibraryAnime: animeDb.getLibraryAnime.bind(animeDb),
            getEpisodeLocation: animeDb.getEpisodeLocation.bind(animeDb),
            setEpisodeLocations: (updates: Parameters<typeof animeDb.setEpisodeLocations>[0]) => {
                calls += 1;
                animeDb.setEpisodeLocations(updates);
                if (calls === 1) {
                    return;
                }
            },
            checkpointFull: () => {
                throw new Error('SQLITE_BUSY');
            }
        };

        const result = await moveAnimeItemToVolume({
            db,
            storage: animeStorage,
            animeId: anime.id,
            targetVolumeId: 'disk-2',
            platform: process.platform,
            onProgress: () => {
                return undefined;
            }
        });

        expect(result).toEqual({ ok: false, reason: 'failed' });
        expect(animeDb.getEpisodeLocation(episode.id)?.sizeBytes).toBeNull();
        expect(existsSync(videoPath)).toBe(true);
        expect(existsSync(join(secondAnime, 'Null Size Show', 'Episode 1', 'Null Size Show Episode 1.mp4'))).toBe(false);
    });

    it('rolls back manga copied files when DB commit throws', async () => {
        const { primaryManga, secondManga, mangaStorage, mangaDb } = await createSetup();
        const mangaDir = join(primaryManga, 'Rollback Manga');
        mkdirSync(mangaDir, { recursive: true });
        const chapterPath = join(mangaDir, 'Chapter 1.cbz');
        writeFileSync(chapterPath, 'cbz-rollback-data');

        const manga = mangaDb.upsertManga({ sourceId: 'src', remoteId: 77, title: 'Rollback Manga', thumbnailUrl: null });
        const chapter = mangaDb.ensureChapter(manga.id, { remoteId: 771, name: 'Chapter 1', number: 1, dateUploaded: null, scanlator: null, sourceOrder: 1 });
        mangaDb.markDone(chapter.id, chapterPath, 17, 1, mangaStorage.locationOfPath(chapterPath)!);

        const failingDb = {
            getLibraryManga: mangaDb.getLibraryManga.bind(mangaDb),
            getChapterLocation: mangaDb.getChapterLocation.bind(mangaDb),
            setChapterLocations: () => {
                throw new Error('SQLITE_FULL');
            },
            list: mangaDb.list.bind(mangaDb)
        };

        const result = await moveMangaItemToVolume({
            db: failingDb,
            storage: mangaStorage,
            mangaId: manga.id,
            targetVolumeId: 'disk-2',
            platform: process.platform,
            onProgress: () => {
                return undefined;
            }
        });

        expect(result).toEqual({ ok: false, reason: 'failed' });
        expect(existsSync(chapterPath)).toBe(true);
        expect(existsSync(join(secondManga, 'Rollback Manga', 'Chapter 1.cbz'))).toBe(false);
    });
});
