import { statSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { AnimeHistoryRequest, AnimeScheduleEntry } from '@shared/anime';
import { AnimeDb, INTERRUPTED_MESSAGE, MAX_HISTORY_ENTRIES, MAX_UPDATES_KEPT, type NewAnime } from '@main/services/animeDb';
import { cleanTempDirs, makeTempDir } from '../../helpers/tempDir';

const NARUTO: NewAnime = { title: 'Naruto', query: 'naruto', searchIndex: 1 };
const NOW = 1_700_000_000_000;

function makeDb(): AnimeDb {
    return new AnimeDb(':memory:', () => {
        return NOW;
    });
}

afterEach(() => {
    cleanTempDirs();
});

describe('AnimeDb schema', () => {
    it('writes through the WAL journal, flushing the disk only when the journal is copied into the file', () => {
        const path = join(makeTempDir(), 'anime.db');
        new AnimeDb(path).close();
        const raw = new DatabaseSync(path);
        expect(raw.prepare('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'wal' });
        raw.close();
    });

    it('copies the journal into the file and empties it on a checkpoint, and keeps working after it', () => {
        const path = join(makeTempDir(), 'anime.db');
        const db = new AnimeDb(path, () => {
            return NOW;
        });
        const anime = db.upsertAnime(NARUTO);
        expect(statSync(`${path}-wal`).size).toBeGreaterThan(0);
        db.checkpoint();
        expect(statSync(`${path}-wal`).size).toBe(0);
        db.ensureEpisode(anime.id, '1');
        expect(db.list().map((entry) => {
            return entry.title;
        })).toEqual(['Naruto']);
        db.close();
    });

    it('applies the migrations and remembers the version', () => {
        expect(makeDb().schemaVersion).toBe(18);
    });

    it('keeps the data and does not migrate again when the file is opened twice', () => {
        const path = join(makeTempDir(), 'nested', 'anime.db');
        const first = new AnimeDb(path, () => {
            return NOW;
        });
        const anime = first.upsertAnime(NARUTO);
        first.ensureEpisode(anime.id, '1');
        first.close();

        const second = new AnimeDb(path);
        expect(second.schemaVersion).toBe(18);
        expect(second.list()).toEqual([
            {
                id: anime.id,
                title: 'Naruto',
                query: 'naruto',
                searchIndex: 1,
                sourceId: null,
                createdAt: NOW,
                series: null,
                season: null,
                seasonName: null,
                airing: { status: null, override: null, complete: false },
                episodes: [
                    {
                        id: 1,
                        animeId: anime.id,
                        number: '1',
                        status: 'queued',
                        filePath: null,
                        sizeBytes: null,
                        error: null,
                        positionSeconds: 0,
                        durationSeconds: 0,
                        watched: false,
                        downloadedAt: null,
                        addedAt: null,
                        fileMissing: false,
                        noAudio: false
                    }
                ]
            }
        ]);
        second.close();
    });

    it('rolls a failed migration back and reports the error', () => {
        const path = join(makeTempDir(), 'anime.db');
        const raw = new DatabaseSync(path);
        raw.exec('CREATE TABLE anime (leftover TEXT)');
        raw.close();

        expect(() => {
            return new AnimeDb(path);
        }).toThrow(/already exists/);

        const check = new DatabaseSync(path);
        expect(check.prepare('PRAGMA user_version').get()).toEqual({ user_version: 0 });
        expect(check.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()).toEqual([{ name: 'anime' }]);
        check.close();
    });

    it('rolls a new database back whole when its last migration fails, so no table of the earlier ones is left', () => {
        const path = join(makeTempDir(), 'anime.db');
        const raw = new DatabaseSync(path);
        raw.exec('CREATE TABLE episode_update (leftover TEXT)');
        raw.close();

        expect(() => {
            return new AnimeDb(path);
        }).toThrow(/already exists/);

        const check = new DatabaseSync(path);
        expect(check.prepare('PRAGMA user_version').get()).toEqual({ user_version: 0 });
        expect(check.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()).toEqual([{ name: 'episode_update' }]);
        check.close();
    });

    it('applies all the migrations of a new database in one go and leaves the version at the last one', () => {
        const path = join(makeTempDir(), 'anime.db');

        new AnimeDb(path).close();

        expect(versionOf(path)).toBe(18);
        expect(tablesOf(path)).toEqual(['anime', 'anime_cover', 'anime_history', 'anime_schedule_cache', 'episode', 'episode_auto_retry', 'episode_update']);
    });

    it('uses the default clock when none is given', () => {
        const db = new AnimeDb(':memory:');
        const before = Date.now();
        const anime = db.upsertAnime(NARUTO);
        expect(anime.createdAt).toBeGreaterThanOrEqual(before);
        expect(anime.createdAt).toBeLessThanOrEqual(Date.now());
    });
});

describe('AnimeDb with the id of the source', () => {
    const SEASON_1: NewAnime = { title: 'Nisekoi: False Love', query: 'nisekoi', searchIndex: 1, sourceId: 'nisekoi-false-love-603' };
    const SEASON_2: NewAnime = { title: 'Nisekoi: False Love (season 2)', query: 'nisekoi', searchIndex: 2, sourceId: 'nisekoi-false-love-season-2-605' };

    it('keeps the id of the anime, and null for the ones that have none', () => {
        const db = makeDb();
        expect(db.upsertAnime(SEASON_1).sourceId).toBe('nisekoi-false-love-603');
        expect(db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 1 }).sourceId).toBeNull();
        expect(db.upsertAnime({ title: 'Bleach', query: 'bleach', searchIndex: 1, sourceId: null }).sourceId).toBeNull();
        expect(db.upsertAnime({ title: 'One Piece', query: 'one piece', searchIndex: 1, sourceId: '' }).sourceId).toBeNull();
    });

    it('keeps two anime with the same title apart when their ids are not the same, each with its episodes', () => {
        const db = makeDb();
        const first = db.upsertAnime({ ...SEASON_1, title: 'Nisekoi: False Love' });
        const second = db.upsertAnime({ ...SEASON_2, title: 'Nisekoi: False Love' });
        expect(second.id).not.toBe(first.id);
        expect(first.title).toBe('Nisekoi: False Love');
        expect(second.title).toBe('Nisekoi: False Love (season 2)');
        db.registerEpisodes(first.id, ['1', '2', '3']);
        db.registerEpisodes(second.id, ['1', '2']);
        expect(
            db.list().map((anime) => {
                return [anime.title, anime.searchIndex, anime.sourceId, anime.episodes.length];
            })
        ).toEqual([
            ['Nisekoi: False Love', 1, 'nisekoi-false-love-603', 3],
            ['Nisekoi: False Love (season 2)', 2, 'nisekoi-false-love-season-2-605', 2]
        ]);
    });

    it('is the same anime when the id is the same: its place and its search are refreshed, and its title is kept', () => {
        const db = makeDb();
        const first = db.upsertAnime(SEASON_2);
        const again = db.upsertAnime({ ...SEASON_2, title: 'Another way to write it', query: 'nisekoi 2', searchIndex: 7 });
        expect(again).toEqual({ ...first, query: 'nisekoi 2', searchIndex: 7 });
        expect(db.list()).toHaveLength(1);
    });

    it('finds the anime of an id again when it is added a second time', () => {
        const db = makeDb();
        const first = db.upsertAnime(SEASON_1);
        const again = db.upsertAnime({ ...SEASON_1, searchIndex: 7 });
        expect(again).toEqual({ ...first, searchIndex: 7 });
        expect(db.list()).toHaveLength(1);
    });

    it('gives the id to an anime that was added before the ids were known, with its title and at the place it has now', () => {
        const db = makeDb();
        const legacy = db.upsertAnime({ title: 'Nisekoi: False Love', query: 'nisekoi', searchIndex: 1 });
        db.registerEpisodes(legacy.id, ['1', '2']);
        const adopted = db.upsertAnime({ ...SEASON_1, query: 'nisekoi false love' });
        expect(adopted).toEqual({ ...legacy, sourceId: 'nisekoi-false-love-603', query: 'nisekoi false love' });
        expect(db.list()).toHaveLength(1);
        expect(db.list()[0]?.episodes).toHaveLength(2);
    });

    it('does not take an anime that was added before for the one with an id when it was at another place: the title is made different', () => {
        const db = makeDb();
        const legacy = db.upsertAnime({ title: 'Nisekoi: False Love', query: 'nisekoi', searchIndex: 1 });
        const second = db.upsertAnime({ title: 'Nisekoi: False Love', query: 'nisekoi', searchIndex: 2, sourceId: 'nisekoi-false-love-season-2-605' });
        expect(second.id).not.toBe(legacy.id);
        expect(second.title).toBe('Nisekoi: False Love (season 2)');
        expect(db.getAnime(legacy.id)?.sourceId).toBeNull();
    });

    it('makes the title different with the number of the id when the id says nothing more than the title', () => {
        const db = makeDb();
        db.upsertAnime({ title: 'Same Name', query: 'same', searchIndex: 1, sourceId: 'same-name-10' });
        expect(db.upsertAnime({ title: 'Same Name', query: 'same', searchIndex: 2, sourceId: 'same-name-11' }).title).toBe('Same Name (11)');
    });

    it('makes the title different once more when what the id says is taken too', () => {
        const db = makeDb();
        db.upsertAnime({ title: 'Same Name', query: 'same', searchIndex: 1, sourceId: 'same-name-10' });
        db.upsertAnime({ title: 'Same Name', query: 'same', searchIndex: 2, sourceId: 'same-name-ova-11' });
        expect(db.upsertAnime({ title: 'Same Name', query: 'same', searchIndex: 3, sourceId: 'same-name-ova-12' }).title).toBe('Same Name (ova) (12)');
    });

    it('goes on finding the anime by the id when it is listed at another place', () => {
        const db = makeDb();
        const season = db.upsertAnime(SEASON_2);
        db.saveSource(season.id, { query: season.query, result: { index: 9, title: season.title } }, null);
        expect(db.findAnime('whatever', 'nisekoi-false-love-season-2-605')?.id).toBe(season.id);
        expect(db.upsertAnime({ ...SEASON_2, searchIndex: 4 }).id).toBe(season.id);
    });

    it('is found by the id, and by the title when the id is not known', () => {
        const db = makeDb();
        const season = db.upsertAnime(SEASON_2);
        expect(db.findAnime(SEASON_2.title)).toEqual(season);
        expect(db.findAnime('another title', 'nisekoi-false-love-season-2-605')).toEqual(season);
        expect(db.findAnime('another title', 'unknown-1')).toBeNull();
        expect(db.findAnime(SEASON_2.title, 'nisekoi-false-love-603')).toBeNull();
        const legacy = db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 1 });
        expect(db.findAnime('Naruto', 'naruto-12')).toEqual(legacy);
        expect(db.findAnime(SEASON_2.title, null)).toEqual(season);
        expect(db.findAnime(SEASON_2.title, '')).toEqual(season);
    });

    describe('when ani-cli moves to another site', () => {
        const HIANIME = { title: 'Naruto', query: 'naruto', searchIndex: 3, audio: 'sub' as const, sourceId: 'naruto-12', sourceProvider: 'hianime.at' };

        it('takes an anime that is added again with the title it has and the id of the other site for the same anime, with its episodes', () => {
            const db = makeDb();
            const old = db.upsertAnime(HIANIME);
            db.registerEpisodes(old.id, ['1', '2', '3']);
            const again = db.upsertAnime({ ...HIANIME, query: 'naruto shippuden', searchIndex: 6, sourceId: 'ReooPAxPMsHM4KPMY', sourceProvider: 'allanime.day' });
            expect(again.id).toBe(old.id);
            expect(again).toMatchObject({ title: 'Naruto', sourceId: 'ReooPAxPMsHM4KPMY', query: 'naruto shippuden', searchIndex: 6 });
            expect(db.list()).toHaveLength(1);
            expect(db.list()[0]?.episodes).toHaveLength(3);
        });

        it('goes on finding it by the new id after that', () => {
            const db = makeDb();
            const old = db.upsertAnime(HIANIME);
            db.upsertAnime({ ...HIANIME, sourceId: 'ReooPAxPMsHM4KPMY', sourceProvider: 'allanime.day' });
            expect(db.upsertAnime({ ...HIANIME, searchIndex: 9, sourceId: 'ReooPAxPMsHM4KPMY', sourceProvider: 'allanime.day' }).id).toBe(old.id);
            expect(db.getAnime(old.id)?.searchIndex).toBe(9);
        });

        it('still tells another anime of the same site that has the same title and another id', () => {
            const db = makeDb();
            const first = db.upsertAnime(HIANIME);
            const second = db.upsertAnime({ ...HIANIME, searchIndex: 4, sourceId: 'naruto-season-2-13' });
            expect(second.id).not.toBe(first.id);
            expect(second.title).toBe('Naruto (season 2)');
        });

        it('does not take an id for the one of another anime only because two sites give the same id', () => {
            const db = makeDb();
            const first = db.upsertAnime({ ...HIANIME, sourceId: '603' });
            const other = db.upsertAnime({ ...HIANIME, title: 'Bleach', query: 'bleach', sourceId: '603', sourceProvider: 'allanime.day' });
            expect(other.id).not.toBe(first.id);
            expect(db.list()).toHaveLength(2);
        });

        it('takes the site from the anime that had none, when the id is the same', () => {
            const db = makeDb();
            const first = db.upsertAnime({ ...HIANIME, sourceProvider: null });
            expect(db.upsertAnime(HIANIME).id).toBe(first.id);
        });

        it('does not tell the sites apart when the site is not known: the anime is told by the id, as before', () => {
            const db = makeDb();
            const first = db.upsertAnime({ ...HIANIME, sourceProvider: null });
            const second = db.upsertAnime({ ...HIANIME, searchIndex: 4, sourceId: 'naruto-season-2-13', sourceProvider: null });
            expect(second.id).not.toBe(first.id);
            expect(second.title).toBe('Naruto (season 2)');
        });

        it('finds the anime for a request of the new site by its title, and for one of the same site only by its id', () => {
            const db = makeDb();
            const old = db.upsertAnime(HIANIME);
            expect(db.findAnime('Naruto', 'ReooPAxPMsHM4KPMY', 'allanime.day')?.id).toBe(old.id);
            expect(db.findAnime('Naruto', 'naruto-season-2-13', 'hianime.at')).toBeNull();
            expect(db.findAnime('Naruto', 'naruto-12', 'hianime.at')?.id).toBe(old.id);
            expect(db.findAnime('Naruto', 'ReooPAxPMsHM4KPMY', null)).toBeNull();
        });
    });

    it('is not lost by a title that is searched again without the id: the title still finds the record', () => {
        const db = makeDb();
        const season = db.upsertAnime(SEASON_2);
        const again = db.upsertAnime({ title: SEASON_2.title, query: 'nisekoi', searchIndex: 5 });
        expect(again.id).toBe(season.id);
        expect(again.sourceId).toBe('nisekoi-false-love-season-2-605');
        expect(again.searchIndex).toBe(5);
    });
});

describe('AnimeDb.upsertAnime', () => {
    it('creates an anime', () => {
        expect(makeDb().upsertAnime(NARUTO)).toEqual({ id: 1, title: 'Naruto', query: 'naruto', searchIndex: 1, sourceId: null, createdAt: NOW, series: null, season: null, seasonName: null, airing: { status: null, override: null, complete: false } });
    });

    it('treats the same title and audio as the same anime and refreshes its search data', () => {
        const db = makeDb();
        const first = db.upsertAnime(NARUTO);
        const second = db.upsertAnime({ ...NARUTO, query: 'naruto shippuden', searchIndex: 3 });
        expect(second).toEqual({ id: first.id, title: 'Naruto', query: 'naruto shippuden', searchIndex: 3, sourceId: null, createdAt: NOW, series: null, season: null, seasonName: null, airing: { status: null, override: null, complete: false } });
        expect(db.list()).toHaveLength(1);
    });

    it('keeps one anime for a title, always stored as the subtitled one', () => {
        const path = join(makeTempDir(), 'anime.db');
        const db = new AnimeDb(path);
        const first = db.upsertAnime(NARUTO);
        const again = db.upsertAnime({ ...NARUTO, searchIndex: 3 });
        expect(again.id).toBe(first.id);
        expect(again.searchIndex).toBe(3);
        db.close();
        const raw = new DatabaseSync(path);
        expect(raw.prepare('SELECT title, audio FROM anime').all()).toEqual([{ title: 'Naruto', audio: 'sub' }]);
        raw.close();
    });
});

describe('AnimeDb.ensureEpisode', () => {
    it('queues a new episode', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        expect(db.ensureEpisode(anime.id, '1')).toMatchObject({ animeId: anime.id, number: '1', status: 'queued', error: null });
    });

    it('queues a failed or cancelled episode again and clears its error', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        const failed = db.ensureEpisode(anime.id, '1');
        db.markFailed(failed.id, 'error', { code: 'NETWORK', raw: 'boom' });
        expect(db.ensureEpisode(anime.id, '1')).toMatchObject({ id: failed.id, status: 'queued', error: null });

        db.markFailed(failed.id, 'cancelled', null);
        expect(db.ensureEpisode(anime.id, '1').status).toBe('queued');
    });

    it('leaves a downloaded episode alone', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        const episode = db.ensureEpisode(anime.id, '1');
        db.markDone(episode.id, '/a/1.mp4', 100);
        expect(db.ensureEpisode(anime.id, '1')).toMatchObject({ id: episode.id, status: 'done', filePath: '/a/1.mp4', sizeBytes: 100 });
    });
});

describe('AnimeDb.markForRedownload', () => {
    it('queues a downloaded episode again and forgets the file that is not there', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        const episode = db.ensureEpisode(anime.id, '1');
        db.markDone(episode.id, '/a/1.mp4', 100);

        db.markForRedownload(episode.id);

        expect(db.getEpisode(episode.id)).toMatchObject({ id: episode.id, animeId: anime.id, number: '1', status: 'queued', filePath: null, sizeBytes: null, error: null, noAudio: false });
    });

    it('keeps the watched mark and the position of the episode', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        const episode = db.ensureEpisode(anime.id, '1');
        db.markDone(episode.id, '/a/1.mp4', 100);
        db.saveProgress({ episodeId: episode.id, positionSeconds: 120.5, durationSeconds: 1420, watched: true });

        db.markForRedownload(episode.id);

        expect(db.getEpisode(episode.id)).toMatchObject({ status: 'queued', positionSeconds: 120.5, durationSeconds: 1420, watched: true });
    });

    it('leaves the other episodes of the anime as they are', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        const missing = db.ensureEpisode(anime.id, '1');
        const other = db.ensureEpisode(anime.id, '2');
        db.markDone(missing.id, '/a/1.mp4', 100);
        db.markDone(other.id, '/a/2.mp4', 200);

        db.markForRedownload(missing.id);

        expect(db.getEpisode(other.id)).toMatchObject({ status: 'done', filePath: '/a/2.mp4', sizeBytes: 200 });
    });

    it('does nothing to an episode that is not downloaded', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        const failed = db.ensureEpisode(anime.id, '1');
        db.markFailed(failed.id, 'error', { code: 'NETWORK', raw: 'boom' });
        const paused = db.ensureEpisode(anime.id, '2');
        db.markPaused(paused.id);
        const waiting = db.ensureEpisode(anime.id, '3');
        db.registerEpisodes(anime.id, ['4']);
        const idle = db.getEpisodeByNumber(anime.id, '4') as { id: number };

        [failed.id, paused.id, waiting.id, idle.id].forEach((id) => {
            db.markForRedownload(id);
        });

        expect(
            db.getLibraryAnime(anime.id)?.episodes.map((episode) => {
                return [episode.number, episode.status, episode.error?.code ?? null];
            })
        ).toEqual([
            ['1', 'error', 'NETWORK'],
            ['2', 'paused', null],
            ['3', 'queued', null],
            ['4', 'idle', null]
        ]);
    });

    it('does nothing for an episode that does not exist', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        db.ensureEpisode(anime.id, '1');

        expect(() => {
            db.markForRedownload(99);
        }).not.toThrow();
        expect(db.getEpisode(99)).toBeNull();
    });
});

describe('AnimeDb lookups', () => {
    it('finds an anime, an episode and the anime with its episodes by id', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        const episode = db.ensureEpisode(anime.id, '2');
        expect(db.getAnime(anime.id)).toEqual(anime);
        expect(db.getEpisode(episode.id)).toEqual(episode);
        expect(db.getLibraryAnime(anime.id)).toEqual({ ...anime, episodes: [episode] });
    });

    it('answers null for what does not exist', () => {
        const db = makeDb();
        expect(db.getAnime(99)).toBeNull();
        expect(db.getEpisode(99)).toBeNull();
        expect(db.getLibraryAnime(99)).toBeNull();
    });
});

describe('AnimeDb.list', () => {
    it('is empty at first', () => {
        expect(makeDb().list()).toEqual([]);
    });

    it('orders the animes by title, ignoring case, and the episodes by number', () => {
        const db = makeDb();
        const one = db.upsertAnime({ ...NARUTO, title: 'one piece' });
        const bleach = db.upsertAnime({ ...NARUTO, title: 'Bleach' });
        ['10', '2', '1', '1.5'].forEach((number) => {
            db.ensureEpisode(bleach.id, number);
        });
        const list = db.list();
        expect(
            list.map((anime) => {
                return anime.title;
            })
        ).toEqual(['Bleach', 'one piece']);
        expect(
            list[0]?.episodes.map((episode) => {
                return episode.number;
            })
        ).toEqual(['1', '1.5', '2', '10']);
        expect(list[1]?.id).toBe(one.id);
    });
});

describe('AnimeDb status changes', () => {
    it('marks an episode as downloading and clears the previous error', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        const episode = db.ensureEpisode(anime.id, '1');
        db.markFailed(episode.id, 'error', { code: 'BLOCKED', raw: 'Blocked by cloudflare.' });
        db.markDownloading(episode.id);
        expect(db.getEpisode(episode.id)).toMatchObject({ status: 'downloading', error: null });
    });

    it('keeps that FlareSolverr was missing when an episode failed', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        const episode = db.ensureEpisode(anime.id, '1');
        db.markFailed(episode.id, 'error', { code: 'HELPER_MISSING', raw: 'no docker' });
        expect(db.getEpisode(episode.id)).toMatchObject({ status: 'error', error: { code: 'HELPER_MISSING', raw: 'no docker' } });
    });

    it('marks an episode as done with its file and size', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        const episode = db.ensureEpisode(anime.id, '1');
        db.markDone(episode.id, '/a/Naruto Episode 1.mp4', 1234);
        expect(db.getEpisode(episode.id)).toMatchObject({
            status: 'done',
            filePath: '/a/Naruto Episode 1.mp4',
            sizeBytes: 1234,
            error: null,
            downloadedAt: NOW
        });
    });

    it('accepts an unknown size', () => {
        const db = makeDb();
        const episode = db.ensureEpisode(db.upsertAnime(NARUTO).id, '1');
        db.markDone(episode.id, '/a/1.mp4', null);
        expect(db.getEpisode(episode.id)?.sizeBytes).toBeNull();
    });

    it('records an error with its code and text', () => {
        const db = makeDb();
        const episode = db.ensureEpisode(db.upsertAnime(NARUTO).id, '1');
        db.markFailed(episode.id, 'error', { code: 'NO_SOURCES', raw: 'No sources found for sub!' });
        expect(db.getEpisode(episode.id)).toMatchObject({ status: 'error', error: { code: 'NO_SOURCES', raw: 'No sources found for sub!' } });
    });

    it('keeps everything known about the error of a failure, and no more once the download starts again or the episode is asked for again', () => {
        const db = makeDb();
        const episode = db.ensureEpisode(db.upsertAnime(NARUTO).id, '1');
        const details = { occurredAt: 1700000000123, operation: 'Downloading an episode with ani-cli', exitCode: 1 };
        db.markFailed(episode.id, 'error', { code: 'NO_SOURCES', raw: 'No sources found for sub!', details });
        expect(db.getEpisode(episode.id)?.error).toEqual({ code: 'NO_SOURCES', raw: 'No sources found for sub!', details });
        db.markDownloading(episode.id);
        expect(db.getEpisode(episode.id)?.error).toBeNull();
        db.markFailed(episode.id, 'error', { code: 'NETWORK', raw: 'offline', details });
        db.ensureEpisode(db.getEpisode(episode.id)!.animeId, '1');
        expect(db.getEpisode(episode.id)).toMatchObject({ status: 'queued', error: null });
        db.markFailed(episode.id, 'error', { code: 'NETWORK', raw: 'offline' });
        expect(db.getEpisode(episode.id)?.error).toEqual({ code: 'NETWORK', raw: 'offline' });
    });

    it('does not give the details of an old error to the error of a download that was interrupted', () => {
        const db = makeDb();
        const episode = db.ensureEpisode(db.upsertAnime(NARUTO).id, '1');
        db.markFailed(episode.id, 'error', { code: 'NETWORK', raw: 'old', details: { occurredAt: 1 } });
        db.markDownloading(episode.id);
        db.failInterrupted();
        expect(db.getEpisode(episode.id)?.error).toEqual({ code: 'UNKNOWN', raw: INTERRUPTED_MESSAGE });
    });

    it('reads an error whose stored details are damaged as an error without details', () => {
        const path = join(makeTempDir(), 'anime.db');
        const first = new AnimeDb(path);
        const episode = first.ensureEpisode(first.upsertAnime(NARUTO).id, '1');
        first.markFailed(episode.id, 'error', { code: 'NETWORK', raw: 'offline' });
        first.close();
        const raw = new DatabaseSync(path);
        raw.exec(`UPDATE episode SET error_details = '[]'`);
        raw.close();
        const db = new AnimeDb(path);
        expect(db.getEpisode(episode.id)?.error).toEqual({ code: 'NETWORK', raw: 'offline' });
        db.close();
    });

    it('adds the column of the error details to a library of the previous version, keeping the errors that were there', () => {
        const path = join(makeTempDir(), 'anime.db');
        const first = new AnimeDb(path);
        const episode = first.ensureEpisode(first.upsertAnime(NARUTO).id, '1');
        first.markFailed(episode.id, 'error', { code: 'NETWORK', raw: 'offline' });
        first.close();
        const raw = new DatabaseSync(path);
        raw.exec('DROP INDEX IF EXISTS anime_airing_finished_at; ALTER TABLE anime DROP COLUMN airing_finished_at; DROP INDEX episode_volume; ALTER TABLE episode DROP COLUMN relative_path; ALTER TABLE episode DROP COLUMN volume_id; DROP TABLE episode_auto_retry; ALTER TABLE anime_history DROP COLUMN source_provider; ALTER TABLE episode DROP COLUMN no_audio; ALTER TABLE anime_history DROP COLUMN watched_at; DROP INDEX anime_source_id; ALTER TABLE anime DROP COLUMN source_provider; ALTER TABLE anime DROP COLUMN source_id; ALTER TABLE episode DROP COLUMN error_details; PRAGMA user_version = 9;');
        raw.close();
        const db = new AnimeDb(path);
        expect(db.schemaVersion).toBe(18);
        expect(db.getEpisode(episode.id)?.error).toEqual({ code: 'NETWORK', raw: 'offline' });
        db.markFailed(episode.id, 'error', { code: 'NETWORK', raw: 'offline again', details: { occurredAt: 7 } });
        expect(db.getEpisode(episode.id)?.error).toEqual({ code: 'NETWORK', raw: 'offline again', details: { occurredAt: 7 } });
        db.close();
    });

    it('records a cancellation without an error', () => {
        const db = makeDb();
        const episode = db.ensureEpisode(db.upsertAnime(NARUTO).id, '1');
        db.markFailed(episode.id, 'cancelled', null);
        expect(db.getEpisode(episode.id)).toMatchObject({ status: 'cancelled', error: null });
    });

    it('reads an unrecognised stored error code and status as UNKNOWN and error', () => {
        const path = join(makeTempDir(), 'anime.db');
        const db = new AnimeDb(path);
        const episode = db.ensureEpisode(db.upsertAnime(NARUTO).id, '1');
        db.close();
        const raw = new DatabaseSync(path);
        raw.prepare('UPDATE episode SET status = ?, error_code = ?, error_raw = ? WHERE id = ?').run('mystery', 'FROM_THE_FUTURE', 'x', episode.id);
        raw.close();

        const reopened = new AnimeDb(path);
        expect(reopened.getEpisode(episode.id)).toMatchObject({ status: 'error', error: { code: 'UNKNOWN', raw: 'x' } });
        reopened.close();
    });
});

describe('AnimeDb.failInterrupted', () => {
    it('fails what was queued or downloading and leaves the rest', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        const queued = db.ensureEpisode(anime.id, '1');
        const downloading = db.ensureEpisode(anime.id, '2');
        const done = db.ensureEpisode(anime.id, '3');
        const cancelled = db.ensureEpisode(anime.id, '4');
        db.markDownloading(downloading.id);
        db.markDone(done.id, '/a/3.mp4', 1);
        db.markFailed(cancelled.id, 'cancelled', null);

        db.failInterrupted();

        expect(db.getEpisode(queued.id)).toMatchObject({ status: 'error', error: { code: 'UNKNOWN', raw: INTERRUPTED_MESSAGE } });
        expect(db.getEpisode(downloading.id)).toMatchObject({ status: 'error', error: { code: 'UNKNOWN', raw: INTERRUPTED_MESSAGE } });
        expect(db.getEpisode(done.id)?.status).toBe('done');
        expect(db.getEpisode(cancelled.id)?.status).toBe('cancelled');
    });
});

describe('AnimeDb.pausedEpisodes', () => {
    it('lists the paused episodes anime by anime, in the order they were put in the library, and none of the others', () => {
        const db = makeDb();
        const naruto = db.upsertAnime(NARUTO);
        const bleach = db.upsertAnime({ title: 'Bleach', query: 'bleach', searchIndex: 2 });
        const bleachPaused = db.ensureEpisode(bleach.id, '4');
        const second = db.ensureEpisode(naruto.id, '2');
        const first = db.ensureEpisode(naruto.id, '1');
        const running = db.ensureEpisode(naruto.id, '3');
        [bleachPaused, second, first].forEach((episode) => {
            db.markPaused(episode.id);
        });
        db.markDownloading(running.id);

        expect(db.pausedEpisodes().map((episode) => {
            return [episode.animeId, episode.number, episode.status];
        })).toEqual([
            [naruto.id, '2', 'paused'],
            [naruto.id, '1', 'paused'],
            [bleach.id, '4', 'paused']
        ]);
    });

    it('is empty when nothing is paused', () => {
        expect(makeDb().pausedEpisodes()).toEqual([]);
    });
});

describe('AnimeDb.saveProgress', () => {
    it('stores the position, the duration and whether it was watched', () => {
        const db = makeDb();
        const episode = db.ensureEpisode(db.upsertAnime(NARUTO).id, '1');
        db.saveProgress({ episodeId: episode.id, positionSeconds: 61.5, durationSeconds: 1440, watched: false });
        expect(db.getEpisode(episode.id)).toMatchObject({ positionSeconds: 61.5, durationSeconds: 1440, watched: false });

        db.saveProgress({ episodeId: episode.id, positionSeconds: 1430, durationSeconds: 1440, watched: true });
        expect(db.getEpisode(episode.id)).toMatchObject({ positionSeconds: 1430, durationSeconds: 1440, watched: true });
    });
});

describe('AnimeDb removal', () => {
    it('removes an episode and gives back its file', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        const episode = db.ensureEpisode(anime.id, '1');
        db.markDone(episode.id, '/a/1.mp4', 1);
        expect(db.removeEpisode(episode.id)).toBe('/a/1.mp4');
        expect(db.getEpisode(episode.id)).toBeNull();
        expect(db.getAnime(anime.id)).not.toBeNull();
    });

    it('gives back null for an episode without a file or that does not exist', () => {
        const db = makeDb();
        const episode = db.ensureEpisode(db.upsertAnime(NARUTO).id, '1');
        expect(db.removeEpisode(episode.id)).toBeNull();
        expect(db.removeEpisode(99)).toBeNull();
    });

    it('removes an anime with its episodes and gives back the files of the downloaded ones', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        const first = db.ensureEpisode(anime.id, '1');
        const second = db.ensureEpisode(anime.id, '2');
        db.ensureEpisode(anime.id, '3');
        db.markDone(first.id, '/a/1.mp4', 1);
        db.markDone(second.id, '/a/2.mp4', 1);

        expect(db.removeAnime(anime.id)).toEqual(['/a/1.mp4', '/a/2.mp4']);
        expect(db.getAnime(anime.id)).toBeNull();
        expect(db.getEpisode(first.id)).toBeNull();
        expect(db.list()).toEqual([]);
    });

    it('does not touch other animes', () => {
        const db = makeDb();
        const other = db.upsertAnime({ ...NARUTO, title: 'Bleach' });
        db.ensureEpisode(other.id, '1');
        const anime = db.upsertAnime(NARUTO);
        db.removeAnime(anime.id);
        expect(db.getLibraryAnime(other.id)?.episodes).toHaveLength(1);
    });
});

describe('AnimeDb importing what was found on the disk', () => {
    it('adds an anime, and keeps it as it is when it is already there', () => {
        const db = makeDb();
        const added = db.importAnime({ title: 'Naruto', query: 'naruto', searchIndex: 2 });
        expect(added).toEqual({ id: 1, title: 'Naruto', query: 'naruto', searchIndex: 2, sourceId: null, createdAt: NOW, series: null, season: null, seasonName: null, airing: { status: null, override: null, complete: false } });
        expect(db.importAnime({ title: 'Naruto', query: 'other', searchIndex: 9 })).toEqual(added);
        expect(db.list()).toHaveLength(1);
    });

    it('updates source identity when free and ignores updates that conflict with another anime', () => {
        const db = makeDb();
        const first = db.upsertAnime({ ...NARUTO, sourceId: 'old-1', sourceProvider: 'allanime' });
        const second = db.upsertAnime({ title: 'Bleach', query: 'bleach', searchIndex: 1, sourceId: 'bleach-2', sourceProvider: 'allanime' });

        db.updateSourceIdentity(first.id, 'new-1', 'allanime');
        expect(db.getAnime(first.id)?.sourceId).toBe('new-1');

        db.updateSourceIdentity(first.id, 'bleach-2', 'allanime');
        expect(db.getAnime(first.id)?.sourceId).toBe('new-1');
        expect(db.getAnime(second.id)?.sourceId).toBe('bleach-2');
    });

    it('fills in the search data that was not known', () => {
        const db = makeDb();
        db.importAnime({ title: 'Naruto', query: 'Naruto', searchIndex: 0 });
        expect(db.importAnime({ title: 'Naruto', query: 'naruto', searchIndex: 4 })).toMatchObject({ query: 'naruto', searchIndex: 4 });
        expect(db.importAnime({ title: 'Naruto', query: 'again', searchIndex: 7 })).toMatchObject({ query: 'naruto', searchIndex: 4 });
    });

    it('keeps one anime for a title imported twice', () => {
        const db = makeDb();
        const first = db.importAnime({ title: 'Naruto', query: 'naruto', searchIndex: 1 });
        expect(db.importAnime({ title: 'Naruto', query: 'naruto', searchIndex: 1 })).toEqual(first);
        expect(db.list()).toHaveLength(1);
    });

    it('finds an episode by its number', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        const episode = db.ensureEpisode(anime.id, '1.5');
        expect(db.getEpisodeByNumber(anime.id, '1.5')).toEqual(episode);
        expect(db.getEpisodeByNumber(anime.id, '2')).toBeNull();
        expect(db.getEpisodeByNumber(99, '1.5')).toBeNull();
    });

    it('points an episode to another file, keeping the rest', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        const episode = db.ensureEpisode(anime.id, '1');
        db.markDone(episode.id, '/old/a.mp4', 10);
        db.saveProgress({ episodeId: episode.id, positionSeconds: 5, durationSeconds: 100, watched: true });
        db.relinkEpisode(episode.id, '/new/a.mp4', 20);
        expect(db.getEpisode(episode.id)).toMatchObject({ status: 'done', filePath: '/new/a.mp4', sizeBytes: 20, positionSeconds: 5, watched: true, downloadedAt: NOW });
    });

    it('points several episodes to new files all together', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        const first = db.ensureEpisode(anime.id, '1');
        const second = db.ensureEpisode(anime.id, '2');
        db.markDone(first.id, '/old/1.mp4', 10);
        db.markDone(second.id, '/old/2.mp4', 20);
        db.saveProgress({ episodeId: second.id, positionSeconds: 7, durationSeconds: 100, watched: true });

        db.relinkEpisodes([
            { episodeId: first.id, filePath: '/new/1.mp4', sizeBytes: 11 },
            { episodeId: second.id, filePath: '/new/2.mp4', sizeBytes: null }
        ]);

        expect(db.getEpisode(first.id)).toMatchObject({ status: 'done', filePath: '/new/1.mp4', sizeBytes: 11 });
        expect(db.getEpisode(second.id)).toMatchObject({ status: 'done', filePath: '/new/2.mp4', sizeBytes: null, positionSeconds: 7, watched: true });
    });

    it('changes none of the episodes when one of them cannot be pointed to a new file', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        const first = db.ensureEpisode(anime.id, '1');
        db.markDone(first.id, '/old/1.mp4', 10);

        expect(() => {
            db.relinkEpisodes([
                { episodeId: first.id, filePath: '/new/1.mp4', sizeBytes: 11 },
                { episodeId: 2, filePath: Symbol('invalid') as unknown as string, sizeBytes: 1 }
            ]);
        }).toThrow();

        expect(db.getEpisode(first.id)).toMatchObject({ filePath: '/old/1.mp4', sizeBytes: 10 });
        db.relinkEpisodes([{ episodeId: first.id, filePath: '/again/1.mp4', sizeBytes: 12 }]);
        expect(db.getEpisode(first.id)).toMatchObject({ filePath: '/again/1.mp4', sizeBytes: 12 });
    });

    it('does nothing when there is no episode to point', () => {
        const db = makeDb();
        expect(() => {
            db.relinkEpisodes([]);
        }).not.toThrow();
    });

    it('never says on its own that a file is missing', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        db.markDone(db.ensureEpisode(anime.id, '1').id, '/a.mp4', 1);
        expect(db.getEpisode(1)?.fileMissing).toBe(false);
    });
});

describe('AnimeDb series and seasons', () => {
    it('adds the columns by a migration that keeps what was there', () => {
        const dir = makeTempDir();
        const path = join(dir, 'anime.db');
        const old = new DatabaseSync(path);
        old.exec(
            `CREATE TABLE anime (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, query TEXT NOT NULL, search_index INTEGER NOT NULL, audio TEXT NOT NULL, created_at INTEGER NOT NULL, UNIQUE (title, audio));
             CREATE TABLE episode (id INTEGER PRIMARY KEY AUTOINCREMENT, anime_id INTEGER NOT NULL REFERENCES anime (id) ON DELETE CASCADE, number TEXT NOT NULL, status TEXT NOT NULL, file_path TEXT, size_bytes INTEGER, error_code TEXT, error_raw TEXT, position_seconds REAL NOT NULL DEFAULT 0, duration_seconds REAL NOT NULL DEFAULT 0, watched INTEGER NOT NULL DEFAULT 0, downloaded_at INTEGER, UNIQUE (anime_id, number));
             INSERT INTO anime (title, query, search_index, audio, created_at) VALUES ('Naruto', 'naruto', 1, 'sub', 5);
             PRAGMA user_version = 1;`
        );
        old.close();

        const db = new AnimeDb(path, () => {
            return NOW;
        });
        expect(db.schemaVersion).toBe(18);
        expect(db.list()).toEqual([{ id: 1, title: 'Naruto', query: 'naruto', searchIndex: 1, sourceId: null, createdAt: 5, series: null, season: null, seasonName: null, airing: { status: null, override: null, complete: false }, episodes: [] }]);
        db.close();
    });

    it('starts with no series', () => {
        expect(makeDb().upsertAnime(NARUTO)).toMatchObject({ series: null, season: null });
    });

    it('joins an anime to a series with a season, and takes it out again', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        expect(db.setSeries(anime.id, 'Naruto Series', 2)).toBe(true);
        expect(db.getAnime(anime.id)).toMatchObject({ series: 'Naruto Series', season: 2 });
        expect(db.setSeries(anime.id, null, null)).toBe(true);
        expect(db.getAnime(anime.id)).toMatchObject({ series: null, season: null });
    });

    it('keeps the series when the anime is saved again', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        db.setSeries(anime.id, 'Naruto Series', 2);
        db.upsertAnime({ ...NARUTO, query: 'naruto again' });
        expect(db.getAnime(anime.id)).toMatchObject({ query: 'naruto again', series: 'Naruto Series', season: 2 });
    });

    it('refuses a season that another anime of the series and audio has, whatever the case or the accents of the name', () => {
        const db = makeDb();
        const first = db.upsertAnime(NARUTO);
        const second = db.upsertAnime({ ...NARUTO, title: 'Naruto 2', searchIndex: 2 });
        db.setSeries(first.id, 'Pokémon', 1);
        expect(db.seasonTaken('pokemon', 1, second.id)).toBe(true);
        expect(db.setSeries(second.id, 'POKEMON', 1)).toBe(false);
        expect(db.getAnime(second.id)).toMatchObject({ series: null, season: null });
        expect(db.setSeries(second.id, 'POKEMON', 2)).toBe(true);
    });

    it('allows the same season in another series, another audio, or the anime itself', () => {
        const db = makeDb();
        const sub = db.upsertAnime(NARUTO);
        const dub = db.upsertAnime({ ...NARUTO });
        const other = db.upsertAnime({ ...NARUTO, title: 'Other', searchIndex: 3 });
        db.setSeries(sub.id, 'Series', 1);
        expect(db.setSeries(dub.id, 'Series', 1)).toBe(true);
        expect(db.setSeries(other.id, 'Another series', 1)).toBe(true);
        expect(db.setSeries(sub.id, 'Series', 1)).toBe(true);
        expect(db.seasonTaken('Series', 1, sub.id)).toBe(false);
    });

    it('does nothing for an anime that is not there', () => {
        expect(makeDb().setSeries(99, 'Series', 1)).toBe(false);
    });

    it('finds an anime by its title', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        expect(db.findAnime('Naruto')).toEqual(anime);
        expect(db.findAnime('naruto')).toBeNull();
        expect(db.findAnime('Bleach')).toBeNull();
    });

    it('does not replace a series when an anime is imported', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        db.setSeries(anime.id, 'Series', 3);
        expect(db.importAnime(NARUTO)).toMatchObject({ series: 'Series', season: 3 });
    });

    it('keeps one spelling for a series: the same name in another case, with other accents or extra spaces joins the one that is there', () => {
        const db = makeDb();
        const first = db.upsertAnime(NARUTO);
        const second = db.upsertAnime({ ...NARUTO, title: 'Naruto 2', searchIndex: 2 });
        const third = db.upsertAnime({ ...NARUTO, title: 'Naruto 3', searchIndex: 3 });
        db.setSeries(first.id, 'Pokémon Journeys', 1);
        db.setSeries(second.id, 'POKEMON   journeys', 2);
        db.setSeries(third.id, ' pokemon journeys ', 3);
        expect(
            db.list().map((anime) => {
                return [anime.series, anime.season];
            })
        ).toEqual([
            ['Pokémon Journeys', 1],
            ['Pokémon Journeys', 2],
            ['Pokémon Journeys', 3]
        ]);
    });

    it('lets the only anime of a series spell it differently', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        db.setSeries(anime.id, 'frieren', 1);
        db.setSeries(anime.id, 'Frieren', 1);
        expect(db.getAnime(anime.id)?.series).toBe('Frieren');
    });

    it('gives the spelling of the library for a name, or the name itself when it is new', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        db.setSeries(anime.id, 'Bleach', 1);
        expect(db.canonicalSeries('BLEACH')).toBe('Bleach');
        expect(db.canonicalSeries('Bleach', anime.id)).toBe('Bleach');
        expect(db.canonicalSeries('Frieren')).toBe('Frieren');
        expect(db.canonicalSeries('bleach', anime.id)).toBe('bleach');
    });

    it('keeps the name an anime is shown with in its series, and drops it with the series', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        expect(db.setSeries(anime.id, 'Bleach', 2, 'Thousand-Year Blood War')).toBe(true);
        expect(db.getAnime(anime.id)).toMatchObject({ series: 'Bleach', season: 2, seasonName: 'Thousand-Year Blood War' });
        expect(db.setSeries(anime.id, 'Bleach', 2)).toBe(true);
        expect(db.getAnime(anime.id)?.seasonName).toBeNull();
        db.setSeries(anime.id, 'Bleach', 3, 'Arc');
        db.setSeries(anime.id, null, null, 'Ignored');
        expect(db.getAnime(anime.id)).toMatchObject({ series: null, season: null, seasonName: null });
    });

    it('places an anime at an occupied order by shifting that order and every later one up by 1', () => {
        const db = makeDb();
        const ids = [1, 2, 3, 4, 5, 6, 7].map((season) => {
            const anime = db.upsertAnime({ title: `Season ${season}`, query: `s${season}`, searchIndex: season });
            db.setSeries(anime.id, 'My Show', season);
            return anime.id;
        });
        const other = db.upsertAnime({ title: 'Other Show', query: 'other', searchIndex: 1 });
        db.setSeries(other.id, 'Other Show', 4);
        const ova = db.upsertAnime({ title: 'My Show OVA', query: 'ova', searchIndex: 8 });

        expect(db.canPlaceSeries('my show', 4, ova.id)).toBe(true);
        expect(db.placeSeries(ova.id, 'my show', 4, 'OVA')).toEqual({ ok: true, shiftedIds: [ids[6], ids[5], ids[4], ids[3]] });
        expect(
            db.list()
                .filter((anime) => {
                    return anime.series === 'My Show';
                })
                .sort((first, second) => {
                    return (first.season ?? 0) - (second.season ?? 0);
                })
                .map((anime) => {
                    return [anime.title, anime.season, anime.seasonName];
                })
        ).toEqual([
            ['Season 1', 1, null],
            ['Season 2', 2, null],
            ['Season 3', 3, null],
            ['My Show OVA', 4, 'OVA'],
            ['Season 4', 5, null],
            ['Season 5', 6, null],
            ['Season 6', 7, null],
            ['Season 7', 8, null]
        ]);
        expect(db.getAnime(other.id)).toMatchObject({ series: 'Other Show', season: 4 });
    });

    it('does not shift anyone when placing into a gap, and shifts all later entries when colliding before a gap', () => {
        const db = makeDb();
        const one = db.upsertAnime({ title: 'S1', query: 's1', searchIndex: 1 });
        const three = db.upsertAnime({ title: 'S3', query: 's3', searchIndex: 2 });
        const five = db.upsertAnime({ title: 'S5', query: 's5', searchIndex: 3 });
        db.setSeries(one.id, 'Show', 1);
        db.setSeries(three.id, 'Show', 3);
        db.setSeries(five.id, 'Show', 5);

        const two = db.upsertAnime({ title: 'S2', query: 's2', searchIndex: 4 });
        expect(db.placeSeries(two.id, 'Show', 2)).toEqual({ ok: true, shiftedIds: [] });
        expect(db.getAnime(three.id)?.season).toBe(3);
        expect(db.getAnime(five.id)?.season).toBe(5);

        const ova = db.upsertAnime({ title: 'OVA', query: 'ova', searchIndex: 5 });
        expect(db.placeSeries(ova.id, 'Show', 3, 'OVA')).toEqual({ ok: true, shiftedIds: [five.id, three.id] });
        expect([db.getAnime(one.id)?.season, db.getAnime(two.id)?.season, db.getAnime(ova.id)?.season, db.getAnime(three.id)?.season, db.getAnime(five.id)?.season]).toEqual([1, 2, 3, 4, 6]);
    });

    it('moves an existing anime inside its series, shifting others only on collision, and refuses overflow past MAX_SEASON', () => {
        const db = makeDb();
        const one = db.upsertAnime({ title: 'S1', query: 's1', searchIndex: 1 });
        const two = db.upsertAnime({ title: 'S2', query: 's2', searchIndex: 2 });
        const last = db.upsertAnime({ title: 'S99', query: 's99', searchIndex: 3 });
        db.setSeries(one.id, 'Show', 1);
        db.setSeries(two.id, 'Show', 2);
        db.setSeries(last.id, 'Show', 99);

        expect(db.canPlaceSeries('Show', 2, one.id)).toBe(false);
        expect(db.placeSeries(one.id, 'Show', 2)).toEqual({ ok: false, reason: 'overflow' });
        expect([db.getAnime(one.id)?.season, db.getAnime(two.id)?.season, db.getAnime(last.id)?.season]).toEqual([1, 2, 99]);

        expect(db.canPlaceSeries('Show', 5, one.id)).toBe(true);
        expect(db.placeSeries(one.id, 'Show', 5)).toEqual({ ok: true, shiftedIds: [] });
        expect([db.getAnime(one.id)?.season, db.getAnime(two.id)?.season, db.getAnime(last.id)?.season]).toEqual([5, 2, 99]);
        expect(db.canPlaceSeries('Show', 5, one.id)).toBe(true);

        const ninetyEight = db.upsertAnime({ title: 'S98', query: 's98', searchIndex: 4 });
        expect(db.canPlaceSeries('Almost Full', 98, ninetyEight.id)).toBe(true);
        expect(db.placeSeries(ninetyEight.id, 'Almost Full', 98)).toEqual({ ok: true, shiftedIds: [] });
        const inserted98 = db.upsertAnime({ title: 'New S98', query: 'ns98', searchIndex: 5 });
        expect(db.canPlaceSeries('Almost Full', 98, inserted98.id)).toBe(true);
        expect(db.placeSeries(inserted98.id, 'Almost Full', 98)).toEqual({ ok: true, shiftedIds: [ninetyEight.id] });
        expect([db.getAnime(inserted98.id)?.season, db.getAnime(ninetyEight.id)?.season]).toEqual([98, 99]);

        const moveA = db.upsertAnime({ title: 'Move A', query: 'ma', searchIndex: 6 });
        const moveB = db.upsertAnime({ title: 'Move B', query: 'mb', searchIndex: 7 });
        const moveC = db.upsertAnime({ title: 'Move C', query: 'mc', searchIndex: 8 });
        db.setSeries(moveA.id, 'Moving', 1);
        db.setSeries(moveB.id, 'Moving', 2);
        db.setSeries(moveC.id, 'Moving', 3);
        expect(db.placeSeries(moveA.id, 'Moving', 2)).toEqual({ ok: true, shiftedIds: [moveC.id, moveB.id] });
        expect([db.getAnime(moveA.id)?.season, db.getAnime(moveB.id)?.season, db.getAnime(moveC.id)?.season]).toEqual([2, 3, 4]);
        expect(db.placeSeries(moveC.id, 'Moving', 2)).toEqual({ ok: true, shiftedIds: [moveB.id, moveA.id] });
        expect([db.getAnime(moveC.id)?.season, db.getAnime(moveA.id)?.season, db.getAnime(moveB.id)?.season]).toEqual([2, 3, 4]);

        expect(db.placeSeries(one.id, 'Show', 5, 'Moved')).toEqual({ ok: true, shiftedIds: [] });
        expect(db.getAnime(one.id)).toMatchObject({ season: 5, seasonName: 'Moved' });
        expect(db.placeSeries(999, 'Show', 1)).toEqual({ ok: false, reason: 'missing' });
        expect(db.placeSeries(one.id, null, null)).toEqual({ ok: true, shiftedIds: [] });
        expect(db.getAnime(one.id)).toMatchObject({ series: null, season: null, seasonName: null });
    });

    it('matches findAnimeForUpsert to upsertBySourceId when a legacy row has a different non-zero searchIndex', () => {
        const db = makeDb();
        const legacy = db.upsertAnime({ title: 'Foo', query: 'foo', searchIndex: 1 });
        expect(db.findAnimeForUpsert({ title: 'Foo', searchIndex: 5, sourceId: 'src-1', sourceProvider: 'miruro.cx' })).toBeNull();
        expect(db.findAnimeForUpsert({ title: 'Foo', searchIndex: 1, sourceId: 'src-1', sourceProvider: 'miruro.cx' })?.id).toBe(legacy.id);
    });

    it('does not use the name to tell the anime of a series apart: only the order counts', () => {
        const db = makeDb();
        const first = db.upsertAnime(NARUTO);
        const second = db.upsertAnime({ ...NARUTO, title: 'Naruto 2', searchIndex: 2 });
        db.setSeries(first.id, 'Naruto', 1, 'Same name');
        expect(db.setSeries(second.id, 'Naruto', 2, 'Same name')).toBe(true);
        expect(db.setSeries(second.id, 'Naruto', 1, 'Other name')).toBe(false);
    });

    it('adds the column of the name by a migration that keeps what was there', () => {
        const dir = makeTempDir();
        const path = join(dir, 'anime.db');
        const first = new AnimeDb(path, () => {
            return NOW;
        });
        const anime = first.upsertAnime(NARUTO);
        first.setSeries(anime.id, 'Series', 2);
        first.close();
        const raw = new DatabaseSync(path);
        raw.exec('DROP INDEX IF EXISTS anime_airing_finished_at; ALTER TABLE anime DROP COLUMN airing_finished_at; DROP INDEX IF EXISTS anime_anilist_id; DROP INDEX IF EXISTS anime_season; DROP INDEX IF EXISTS episode_status; DROP INDEX IF EXISTS episode_update_anime; DROP INDEX IF EXISTS episode_update_episode; DROP INDEX episode_volume; ALTER TABLE episode DROP COLUMN relative_path; ALTER TABLE episode DROP COLUMN volume_id; DROP TABLE episode_auto_retry; ALTER TABLE anime_history DROP COLUMN source_provider; ALTER TABLE episode DROP COLUMN no_audio; ALTER TABLE anime_history DROP COLUMN watched_at; DROP INDEX anime_source_id; ALTER TABLE anime DROP COLUMN source_provider; ALTER TABLE anime DROP COLUMN source_id; ALTER TABLE episode DROP COLUMN error_details; ALTER TABLE anime DROP COLUMN airing_override; ALTER TABLE anime DROP COLUMN airing_checked_at; ALTER TABLE anime DROP COLUMN airing_status; ALTER TABLE anime DROP COLUMN anilist_id; DROP TABLE episode_update; ALTER TABLE episode DROP COLUMN added_at; ALTER TABLE anime DROP COLUMN episodes_baseline_at; ALTER TABLE anime DROP COLUMN season_name; DROP TABLE anime_history; DROP TABLE anime_cover; DROP TABLE anime_schedule_cache; PRAGMA user_version = 2;');
        raw.close();

        const db = new AnimeDb(path);
        expect(db.schemaVersion).toBe(18);
        expect(db.getAnime(anime.id)).toMatchObject({ series: 'Series', season: 2, seasonName: null });
        db.close();
    }, 30_000);
});

describe('AnimeDb history', () => {
    const NARUTO_OPENED: AnimeHistoryRequest = { title: 'Naruto', query: 'naruto', index: 1, episode: null };
    const BLEACH_WATCHED: AnimeHistoryRequest = { title: 'Bleach', query: 'bleach', index: 4, episode: '12' };

    function makeClockedDb(): AnimeDb {
        let tick = NOW;
        return new AnimeDb(':memory:', () => {
            tick += 1000;
            return tick;
        });
    }

    it('is empty at first', () => {
        expect(makeDb().listHistory()).toEqual([]);
    });

    it('keeps an anime that was only opened, with no episode', () => {
        const db = makeClockedDb();
        db.recordHistory(NARUTO_OPENED);
        expect(db.listHistory()).toEqual([{ id: 1, title: 'Naruto', query: 'naruto', searchIndex: 1, episode: null, openedAt: NOW + 1000, watchedAt: null }]);
    });

    it('keeps an anime that was watched, with its episode, and does not need it to be in the library', () => {
        const db = makeClockedDb();
        db.recordHistory(BLEACH_WATCHED);
        expect(db.listHistory()).toEqual([{ id: 1, title: 'Bleach', query: 'bleach', searchIndex: 4, episode: '12', openedAt: NOW + 1000, watchedAt: NOW + 1000 }]);
        expect(db.list()).toEqual([]);
    });

    it('lists the most recent first', () => {
        const db = makeClockedDb();
        db.recordHistory(NARUTO_OPENED);
        db.recordHistory(BLEACH_WATCHED);
        expect(
            db.listHistory().map((entry) => {
                return entry.title;
            })
        ).toEqual(['Bleach', 'Naruto']);
    });

    it('moves an anime that is opened again to the top, as one entry, refreshing its search data', () => {
        const db = makeClockedDb();
        db.recordHistory(NARUTO_OPENED);
        db.recordHistory(BLEACH_WATCHED);
        db.recordHistory({ ...NARUTO_OPENED, query: 'naruto shippuden', index: 3 });

        expect(db.listHistory()).toEqual([
            { id: 1, title: 'Naruto', query: 'naruto shippuden', searchIndex: 3, episode: null, openedAt: NOW + 3000, watchedAt: null },
            { id: 2, title: 'Bleach', query: 'bleach', searchIndex: 4, episode: '12', openedAt: NOW + 2000, watchedAt: NOW + 2000 }
        ]);
    });

    it('keeps the last episode watched when the anime is opened again without one, and replaces it with a new one', () => {
        const db = makeClockedDb();
        db.recordHistory(BLEACH_WATCHED);
        db.recordHistory({ ...BLEACH_WATCHED, episode: null });
        expect(db.listHistory()[0]?.episode).toBe('12');
        db.recordHistory({ ...BLEACH_WATCHED, episode: '13' });
        expect(db.listHistory()[0]?.episode).toBe('13');
    });

    describe('when an episode was last watched', () => {
        it('is not set by opening an anime, only by watching an episode of it', () => {
            const db = makeClockedDb();
            db.recordHistory(NARUTO_OPENED);
            expect(db.listHistory()[0]).toMatchObject({ title: 'Naruto', openedAt: NOW + 1000, watchedAt: null });

            db.recordHistory({ ...NARUTO_OPENED, episode: '4' });
            expect(db.listHistory()[0]).toMatchObject({ title: 'Naruto', episode: '4', openedAt: NOW + 2000, watchedAt: NOW + 2000 });
        });

        it('is the moment of the last episode watched, and a new one moves it', () => {
            const db = makeClockedDb();
            db.recordHistory(BLEACH_WATCHED);
            db.recordHistory({ ...BLEACH_WATCHED, episode: '13' });
            expect(db.listHistory()[0]).toMatchObject({ episode: '13', openedAt: NOW + 2000, watchedAt: NOW + 2000 });
        });

        it('stays where it was when the anime is only opened again, while the moment it was opened moves', () => {
            const db = makeClockedDb();
            db.recordHistory(BLEACH_WATCHED);
            db.recordHistory({ ...BLEACH_WATCHED, episode: null });
            db.recordHistory({ ...BLEACH_WATCHED, episode: null });

            expect(db.listHistory()).toEqual([{ id: 1, title: 'Bleach', query: 'bleach', searchIndex: 4, episode: '12', openedAt: NOW + 3000, watchedAt: NOW + 1000 }]);
        });

        it('keeps when the episode was watched when the anime is only opened again afterwards', () => {
            const db = makeClockedDb();
            db.recordHistory({ ...NARUTO_OPENED, episode: '1' });
            db.recordHistory({ ...NARUTO_OPENED });
            const entries = db.listHistory();
            expect(entries).toHaveLength(1);
            expect(entries[0]?.watchedAt).toBe(NOW + 1000);
            expect(entries[0]?.episode).toBe('1');
        });

        it('is gone with the entry when the history is cleared or the entry removed', () => {
            const db = makeClockedDb();
            db.recordHistory(BLEACH_WATCHED);
            db.removeHistory(1);
            expect(db.listHistory()).toEqual([]);
            db.recordHistory(BLEACH_WATCHED);
            db.clearHistory();
            expect(db.listHistory()).toEqual([]);
        });
    });

    it('keeps one entry for a title, however often it is opened', () => {
        const db = makeClockedDb();
        db.recordHistory(NARUTO_OPENED);
        db.recordHistory({ ...NARUTO_OPENED });
        expect(
            db.listHistory().map((entry) => {
                return entry.title;
            })
        ).toEqual(['Naruto']);
    });

    it('keeps the 50 most recent anime and drops the oldest', () => {
        const db = makeClockedDb();
        expect(MAX_HISTORY_ENTRIES).toBe(50);
        for (let number = 1; number <= MAX_HISTORY_ENTRIES + 3; number += 1) {
            db.recordHistory({ ...NARUTO_OPENED, title: `Anime ${number}` });
        }
        const titles = db.listHistory().map((entry) => {
            return entry.title;
        });
        expect(titles).toHaveLength(MAX_HISTORY_ENTRIES);
        expect(titles[0]).toBe('Anime 53');
        expect(titles[MAX_HISTORY_ENTRIES - 1]).toBe('Anime 4');
    });

    it('removes one entry and leaves the others', () => {
        const db = makeClockedDb();
        db.recordHistory(NARUTO_OPENED);
        db.recordHistory(BLEACH_WATCHED);
        db.removeHistory(1);
        expect(
            db.listHistory().map((entry) => {
                return entry.title;
            })
        ).toEqual(['Bleach']);
        db.removeHistory(99);
        expect(db.listHistory()).toHaveLength(1);
    });

    it('clears every entry', () => {
        const db = makeClockedDb();
        db.recordHistory(NARUTO_OPENED);
        db.recordHistory(BLEACH_WATCHED);
        db.clearHistory();
        expect(db.listHistory()).toEqual([]);
    });

    it('is not touched by removing the anime from the library', () => {
        const db = makeClockedDb();
        const anime = db.upsertAnime(NARUTO);
        db.recordHistory(NARUTO_OPENED);
        db.removeAnime(anime.id);
        expect(db.listHistory()).toHaveLength(1);
    });

    it('is added to a library of the previous version without touching what it holds', () => {
        const path = join(makeTempDir(), 'anime.db');
        const old = new AnimeDb(path, () => {
            return NOW;
        });
        const anime = old.upsertAnime(NARUTO);
        old.ensureEpisode(anime.id, '1');
        old.close();
        const raw = new DatabaseSync(path);
        raw.exec('DROP INDEX IF EXISTS anime_airing_finished_at; ALTER TABLE anime DROP COLUMN airing_finished_at; DROP INDEX IF EXISTS anime_anilist_id; DROP INDEX IF EXISTS anime_season; DROP INDEX IF EXISTS episode_status; DROP INDEX IF EXISTS episode_update_anime; DROP INDEX IF EXISTS episode_update_episode; DROP INDEX episode_volume; ALTER TABLE episode DROP COLUMN relative_path; ALTER TABLE episode DROP COLUMN volume_id; DROP TABLE episode_auto_retry; ALTER TABLE anime_history DROP COLUMN source_provider; ALTER TABLE episode DROP COLUMN no_audio; ALTER TABLE anime_history DROP COLUMN watched_at; DROP INDEX anime_source_id; ALTER TABLE anime DROP COLUMN source_provider; ALTER TABLE anime DROP COLUMN source_id; ALTER TABLE episode DROP COLUMN error_details; ALTER TABLE anime DROP COLUMN airing_override; ALTER TABLE anime DROP COLUMN airing_checked_at; ALTER TABLE anime DROP COLUMN airing_status; ALTER TABLE anime DROP COLUMN anilist_id; DROP TABLE episode_update; ALTER TABLE episode DROP COLUMN added_at; ALTER TABLE anime DROP COLUMN episodes_baseline_at; DROP TABLE anime_history; DROP TABLE anime_cover; DROP TABLE anime_schedule_cache; PRAGMA user_version = 3;');
        raw.close();

        const db = new AnimeDb(path, () => {
            return NOW;
        });
        expect(db.schemaVersion).toBe(18);
        expect(db.listHistory()).toEqual([]);
        expect(db.list()).toHaveLength(1);
        expect(db.list()[0]?.episodes).toHaveLength(1);
        db.close();
    });
});

const RELEASED_MIGRATIONS: readonly string[] = [
    `CREATE TABLE anime (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        query TEXT NOT NULL,
        search_index INTEGER NOT NULL,
        audio TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        UNIQUE (title, audio)
    );
    CREATE TABLE episode (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        anime_id INTEGER NOT NULL REFERENCES anime (id) ON DELETE CASCADE,
        number TEXT NOT NULL,
        status TEXT NOT NULL,
        file_path TEXT,
        size_bytes INTEGER,
        error_code TEXT,
        error_raw TEXT,
        position_seconds REAL NOT NULL DEFAULT 0,
        duration_seconds REAL NOT NULL DEFAULT 0,
        watched INTEGER NOT NULL DEFAULT 0,
        downloaded_at INTEGER,
        UNIQUE (anime_id, number)
    );`,
    `ALTER TABLE anime ADD COLUMN series TEXT;
    ALTER TABLE anime ADD COLUMN season INTEGER;`,
    `ALTER TABLE anime ADD COLUMN season_name TEXT;`,
    `CREATE TABLE anime_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        query TEXT NOT NULL,
        search_index INTEGER NOT NULL,
        audio TEXT NOT NULL,
        episode TEXT,
        opened_at INTEGER NOT NULL,
        UNIQUE (title, audio)
    );`,
    `CREATE TABLE anime_cover (
        key TEXT PRIMARY KEY,
        url TEXT,
        checked_at INTEGER NOT NULL
    );
    CREATE TABLE anime_schedule_cache (
        from_at INTEGER NOT NULL,
        to_at INTEGER NOT NULL,
        fetched_at INTEGER NOT NULL,
        entries TEXT NOT NULL,
        PRIMARY KEY (from_at, to_at)
    );`
];


function makeReleasedDatabase(path: string, version: number = RELEASED_MIGRATIONS.length): void {
    const raw = new DatabaseSync(path);
    RELEASED_MIGRATIONS.slice(0, version).forEach((migration) => {
        raw.exec(migration);
    });
    raw.exec(`PRAGMA user_version = ${version}`);
    raw.close();
}

function tablesOf(path: string): string[] {
    const raw = new DatabaseSync(path, { readOnly: true });
    const names = raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
    raw.close();
    return names.map((row) => {
        return String(row.name);
    });
}

function schemaOf(path: string): Array<{ name: string; sql: string }> {
    const raw = new DatabaseSync(path, { readOnly: true });
    const rows = raw.prepare("SELECT name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name").all();
    raw.close();
    return rows.map((row) => {
        return { name: String(row.name), sql: String(row.sql) };
    });
}

function versionOf(path: string): number {
    const raw = new DatabaseSync(path, { readOnly: true });
    const version = Number((raw.prepare('PRAGMA user_version').get() as { user_version: number }).user_version);
    raw.close();
    return version;
}

function releasedRowsOf(path: string): Record<string, unknown[]> {
    const raw = new DatabaseSync(path, { readOnly: true });
    const rows = {
        anime: raw.prepare('SELECT id, title, query, search_index, audio, created_at, series, season, season_name FROM anime ORDER BY id').all().map((row) => {
            return { ...row };
        }),
        episode: raw.prepare('SELECT id, anime_id, number, status, file_path, size_bytes, error_code, error_raw, position_seconds, duration_seconds, watched, downloaded_at FROM episode ORDER BY id').all().map((row) => {
            return { ...row };
        }),
        anime_history: raw.prepare('SELECT id, title, query, search_index, audio, episode, opened_at FROM anime_history ORDER BY id').all().map((row) => {
            return { ...row };
        })
    };
    raw.close();
    return rows;
}

describe('AnimeDb upgrade of the last release', () => {
    function fillReleasedDatabase(path: string): void {
        const raw = new DatabaseSync(path);
        raw.exec(`
            INSERT INTO anime (id, title, query, search_index, audio, created_at, series, season, season_name) VALUES
                (1, 'Naruto', 'naruto', 1, 'sub', 1700000000000, NULL, NULL, NULL),
                (2, 'Frieren: Beyond Journey''s End', 'Frieren', 1, 'sub', 1700000001000, 'Frieren', 1, NULL),
                (3, 'Frieren: Beyond Journey''s End Season 2', 'Frieren', 2, 'dub', 1700000002000, 'Frieren', 2, 'The Second Season'),
                (4, 'Bleach', 'bleach', 0, 'sub', 1700000003000, NULL, NULL, NULL);
            INSERT INTO episode (id, anime_id, number, status, file_path, size_bytes, error_code, error_raw, position_seconds, duration_seconds, watched, downloaded_at) VALUES
                (1, 1, '1', 'done', '/lib/Naruto/Episode 1/Naruto Episode 1.mp4', 123456, NULL, NULL, 600.5, 1400, 1, 1700000100000),
                (2, 1, '2', 'queued', NULL, NULL, NULL, NULL, 0, 0, 0, NULL),
                (3, 2, '1', 'downloading', NULL, NULL, NULL, NULL, 0, 0, 0, NULL),
                (4, 2, '2', 'error', NULL, NULL, 'NETWORK', 'curl: (6) Could not resolve host', 0, 0, 0, NULL),
                (5, 3, '12.5', 'cancelled', NULL, NULL, NULL, NULL, 12, 1500, 0, NULL),
                (6, 4, '366', 'done', 'D:\\Anime\\Bleach\\Episode 366\\Bleach Episode 366.mp4', 99, NULL, NULL, 1400, 1400, 1, 1700000200000);
            INSERT INTO anime_history (id, title, query, search_index, audio, episode, opened_at) VALUES
                (1, 'Naruto', 'naruto', 1, 'sub', NULL, 1700000300000),
                (2, 'Frieren: Beyond Journey''s End', 'Frieren', 1, 'sub', '3', 1700000400000);
        `);
        raw.close();
    }

    it('is at version 5 as published, and the current code goes to version 8: the table of availability comes and goes, and the one of updates comes', () => {
        expect(RELEASED_MIGRATIONS).toHaveLength(5);
        const path = join(makeTempDir(), 'anime.db');
        makeReleasedDatabase(path);
        expect(versionOf(path)).toBe(5);
        expect(tablesOf(path)).toEqual(['anime', 'anime_cover', 'anime_history', 'anime_schedule_cache', 'episode']);

        new AnimeDb(path).close();

        expect(versionOf(path)).toBe(18);
        expect(tablesOf(path)).toEqual(['anime', 'anime_cover', 'anime_history', 'anime_schedule_cache', 'episode', 'episode_auto_retry', 'episode_update']);
    });

    it('keeps every row of the last release exactly as it was', () => {
        const path = join(makeTempDir(), 'anime.db');
        makeReleasedDatabase(path);
        fillReleasedDatabase(path);
        const before = releasedRowsOf(path);

        new AnimeDb(path).close();

        expect(releasedRowsOf(path)).toEqual(before);
        expect(before.anime).toHaveLength(4);
        expect(before.episode).toHaveLength(6);
        expect(before.anime_history).toHaveLength(2);
    });

    it('reads the library, the episodes and the history of the last release with the current code', () => {
        const path = join(makeTempDir(), 'anime.db');
        makeReleasedDatabase(path);
        fillReleasedDatabase(path);

        const db = new AnimeDb(path, () => {
            return NOW;
        });

        expect(
            db.list().map((anime) => {
                return [anime.title, anime.series, anime.season, anime.seasonName, anime.episodes.length];
            })
        ).toEqual([
            ['Bleach', null, null, null, 1],
            ['Frieren: Beyond Journey\'s End', 'Frieren', 1, null, 2],
            ['Frieren: Beyond Journey\'s End Season 2', 'Frieren', 2, 'The Second Season', 1],
            ['Naruto', null, null, null, 2]
        ]);
        expect(db.getEpisode(1)).toMatchObject({ status: 'done', filePath: '/lib/Naruto/Episode 1/Naruto Episode 1.mp4', sizeBytes: 123456, positionSeconds: 600.5, durationSeconds: 1400, watched: true });
        expect(db.getEpisode(4)).toMatchObject({ status: 'error', error: { code: 'NETWORK', raw: 'curl: (6) Could not resolve host' } });
        expect(db.getEpisode(5)).toMatchObject({ number: '12.5', status: 'cancelled' });
        expect(db.listHistory().map((entry) => {
            return [entry.title, entry.episode];
        })).toEqual([
            ['Frieren: Beyond Journey\'s End', '3'],
            ['Naruto', null]
        ]);
        db.close();
    });

    it('fails what the last release left queued or downloading, as the app does at start, and keeps the rest', () => {
        const path = join(makeTempDir(), 'anime.db');
        makeReleasedDatabase(path);
        fillReleasedDatabase(path);
        const db = new AnimeDb(path);

        db.failInterrupted();

        expect(
            [1, 2, 3, 4, 5, 6].map((id) => {
                return db.getEpisode(id)?.status;
            })
        ).toEqual(['done', 'error', 'error', 'error', 'cancelled', 'done']);
        db.close();
    });

    it('lets the new features write to a database that was upgraded, next to what was already there', () => {
        const path = join(makeTempDir(), 'anime.db');
        makeReleasedDatabase(path);
        fillReleasedDatabase(path);
        const db = new AnimeDb(path, () => {
            return NOW;
        });

        db.saveCover('naruto', 'https://s4.anilist.co/naruto.jpg');
        db.saveScheduleCache(1_700_000_000, 1_700_086_400, [], NOW - 1);
        db.markPaused(2);
        db.registerEpisodesBaseline(1, ['1', '2']);
        const arrived = db.registerNewEpisodes(1, ['1', '2', '3'], 'auto');

        expect(arrived).toEqual(['3']);
        expect(db.updates()).toEqual([
            { id: 1, animeId: 1, animeTitle: 'Naruto', episodeId: db.getEpisodeByNumber(1, '3')?.id, episodeNumber: '3', foundAt: NOW, origin: 'auto', status: 'idle' }
        ]);
        expect(db.getCover('naruto')).toEqual({ url: 'https://s4.anilist.co/naruto.jpg', checkedAt: NOW });
        expect(db.findScheduleCache(1_700_000_000, 1_700_086_400, NOW - 1)).toEqual([]);
        expect(db.getEpisode(2)?.status).toBe('paused');
        expect(db.list()).toHaveLength(4);
        db.close();
    });

    it('does not migrate again when the upgraded database is opened once more, and keeps what the new features saved', () => {
        const path = join(makeTempDir(), 'anime.db');
        makeReleasedDatabase(path);
        fillReleasedDatabase(path);
        const first = new AnimeDb(path, () => {
            return NOW;
        });
        first.saveCover('naruto', null);
        first.close();
        const schema = schemaOf(path);

        const second = new AnimeDb(path, () => {
            return NOW;
        });

        expect(second.schemaVersion).toBe(18);
        expect(second.getCover('naruto')).toEqual({ url: null, checkedAt: NOW });
        second.close();
        expect(schemaOf(path)).toEqual(schema);
    });

    it.each([1, 2, 3, 4, 5])('upgrades a database of version %i to the same schema a new database has', (version) => {
        const directory = makeTempDir();
        const upgraded = join(directory, 'upgraded.db');
        const fresh = join(directory, 'fresh.db');
        makeReleasedDatabase(upgraded, version);
        new AnimeDb(fresh).close();

        new AnimeDb(upgraded).close();

        expect(versionOf(upgraded)).toBe(18);
        expect(schemaOf(upgraded)).toEqual(schemaOf(fresh));
    });

    it('a migration that fails is undone, and the database stays at the version of the release', () => {
        const path = join(makeTempDir(), 'anime.db');
        makeReleasedDatabase(path);
        fillReleasedDatabase(path);
        const raw = new DatabaseSync(path);
        raw.exec('CREATE TABLE anime_availability (in_the_way INTEGER)');
        raw.close();

        expect(() => {
            return new AnimeDb(path);
        }).toThrow(/anime_availability/);

        expect(versionOf(path)).toBe(5);
        expect(tablesOf(path)).toEqual(['anime', 'anime_availability', 'anime_cover', 'anime_history', 'anime_schedule_cache', 'episode']);
        expect(releasedRowsOf(path).episode).toHaveLength(6);
    });

    it('opens a database that a newer version of the app made, as it is', () => {
        const path = join(makeTempDir(), 'anime.db');
        makeReleasedDatabase(path);
        fillReleasedDatabase(path);
        const raw = new DatabaseSync(path);
        raw.exec('CREATE TABLE from_the_future (id INTEGER); PRAGMA user_version = 19;');
        raw.close();

        const db = new AnimeDb(path);

        expect(db.schemaVersion).toBe(19);
        expect(db.list()).toHaveLength(4);
        db.close();
        expect(versionOf(path)).toBe(19);
        expect(tablesOf(path)).toContain('from_the_future');
    });
});

describe('AnimeDb covers', () => {
    it('has none for a title that was never saved', () => {
        expect(makeDb().getCover('naruto')).toBeNull();
    });

    it('keeps the address of a cover with the moment it was checked', () => {
        const db = makeDb();
        db.saveCover('naruto', 'https://s4.anilist.co/naruto.jpg');
        expect(db.getCover('naruto')).toEqual({ url: 'https://s4.anilist.co/naruto.jpg', checkedAt: NOW });
    });

    it('keeps that a title has no cover, which is not the same as not having checked it', () => {
        const db = makeDb();
        db.saveCover('unknown anime', null);
        expect(db.getCover('unknown anime')).toEqual({ url: null, checkedAt: NOW });
    });

    it('replaces the address and the moment when the same title is saved again', () => {
        let moment = NOW;
        const db = new AnimeDb(':memory:', () => {
            return moment;
        });
        db.saveCover('naruto', 'https://s4.anilist.co/old.jpg');
        moment = NOW + 5000;
        db.saveCover('naruto', 'https://s4.anilist.co/new.jpg');
        expect(db.getCover('naruto')).toEqual({ url: 'https://s4.anilist.co/new.jpg', checkedAt: NOW + 5000 });
    });

    it('keeps the titles apart', () => {
        const db = makeDb();
        db.saveCover('naruto', 'https://s4.anilist.co/naruto.jpg');
        db.saveCover('bleach', null);
        expect(db.getCover('naruto')?.url).toBe('https://s4.anilist.co/naruto.jpg');
        expect(db.getCover('bleach')?.url).toBeNull();
        expect(db.getCover('one piece')).toBeNull();
    });

    it('survives the library being removed: covers are not tied to an anime', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        db.saveCover('naruto', 'https://s4.anilist.co/naruto.jpg');
        db.removeAnime(anime.id);
        expect(db.getCover('naruto')?.url).toBe('https://s4.anilist.co/naruto.jpg');
    });
});

describe('AnimeDb migrations 7 and 8 on a database of the last release', () => {
    function fillAvailability(path: string): void {
        const raw = new DatabaseSync(path);
        raw.exec(`
            CREATE TABLE anime_availability (
                anilist_id INTEGER NOT NULL, audio TEXT NOT NULL, available INTEGER NOT NULL, query TEXT, result_index INTEGER, result_title TEXT, checked_at INTEGER NOT NULL,
                PRIMARY KEY (anilist_id, audio)
            );
            INSERT INTO anime_availability (anilist_id, audio, available, query, result_index, result_title, checked_at) VALUES (7, 'sub', 1, 'Dandadan', 3, 'Dandadan (28 episodes)', 1700000000000);
            INSERT INTO anime (id, title, query, search_index, audio, created_at) VALUES (1, 'Naruto', 'naruto', 1, 'sub', 1700000000000);
            INSERT INTO episode (id, anime_id, number, status) VALUES (1, 1, '1', 'done');
            PRAGMA user_version = 6;
        `);
        raw.close();
    }

    function columnsOf(path: string, table: string): string[] {
        const raw = new DatabaseSync(path, { readOnly: true });
        const columns = raw.prepare(`PRAGMA table_info(${table})`).all();
        raw.close();
        return columns.map((column) => {
            return String(column.name);
        });
    }

    it('drops the table of availability and adds the table of updates, the index and the columns', () => {
        const path = join(makeTempDir(), 'anime.db');
        makeReleasedDatabase(path);
        fillAvailability(path);

        new AnimeDb(path).close();

        expect(versionOf(path)).toBe(18);
        expect(tablesOf(path)).toEqual(['anime', 'anime_cover', 'anime_history', 'anime_schedule_cache', 'episode', 'episode_auto_retry', 'episode_update']);
        expect(columnsOf(path, 'anime')).toEqual(['id', 'title', 'query', 'search_index', 'audio', 'created_at', 'series', 'season', 'season_name', 'episodes_baseline_at', 'anilist_id', 'airing_status', 'airing_checked_at', 'airing_override', 'source_id', 'source_provider', 'airing_finished_at']);
        expect(columnsOf(path, 'episode')).toEqual([
            'id',
            'anime_id',
            'number',
            'status',
            'file_path',
            'size_bytes',
            'error_code',
            'error_raw',
            'position_seconds',
            'duration_seconds',
            'watched',
            'downloaded_at',
            'added_at',
            'error_details',
            'no_audio',
            'volume_id',
            'relative_path'
        ]);
        expect(columnsOf(path, 'episode_update')).toEqual(['id', 'anime_id', 'episode_id', 'found_at', 'origin']);
        expect(
            schemaOf(path).filter((entry) => {
                return entry.name === 'episode_update_found';
            })
        ).toEqual([{ name: 'episode_update_found', sql: 'CREATE INDEX episode_update_found ON episode_update (found_at DESC, id DESC)' }]);
    });

    it('keeps the library of a database at version 6 as it was, with no baseline and no arrival time', () => {
        const path = join(makeTempDir(), 'anime.db');
        makeReleasedDatabase(path);
        fillAvailability(path);

        const db = new AnimeDb(path, () => {
            return NOW;
        });

        expect(db.list()).toEqual([
            {
                id: 1,
                title: 'Naruto',
                query: 'naruto',
                searchIndex: 1,
                sourceId: null,
                createdAt: 1700000000000,
                series: null,
                season: null,
                seasonName: null,
                airing: { status: null, override: null, complete: false },
                episodes: [
                    {
                        id: 1,
                        animeId: 1,
                        number: '1',
                        status: 'done',
                        filePath: null,
                        sizeBytes: null,
                        error: null,
                        positionSeconds: 0,
                        durationSeconds: 0,
                        watched: false,
                        downloadedAt: null,
                        addedAt: null,
                        fileMissing: false,
                        noAudio: false
                    }
                ]
            }
        ]);
        expect(db.hasEpisodesBaseline(1)).toBe(false);
        expect(db.updates()).toEqual([]);
        db.close();
    });

    it('gives a new database the same schema as one upgraded from version 6', () => {
        const directory = makeTempDir();
        const upgraded = join(directory, 'upgraded.db');
        const fresh = join(directory, 'fresh.db');
        makeReleasedDatabase(upgraded);
        fillAvailability(upgraded);
        new AnimeDb(fresh).close();

        new AnimeDb(upgraded).close();

        expect(schemaOf(upgraded)).toEqual(schemaOf(fresh));
    });

    it('undoes migration 8 when it fails, and stays at version 7 with the table of availability already dropped', () => {
        const path = join(makeTempDir(), 'anime.db');
        makeReleasedDatabase(path);
        fillAvailability(path);
        const blocker = new DatabaseSync(path);
        blocker.exec('CREATE TABLE episode_update (in_the_way INTEGER)');
        blocker.close();

        expect(() => {
            return new AnimeDb(path);
        }).toThrow(/episode_update/);

        expect(versionOf(path)).toBe(7);
        expect(tablesOf(path)).toEqual(['anime', 'anime_cover', 'anime_history', 'anime_schedule_cache', 'episode', 'episode_update']);
        expect(columnsOf(path, 'anime')).not.toContain('episodes_baseline_at');
        expect(columnsOf(path, 'episode')).not.toContain('added_at');
    });
});

describe('AnimeDb episodes baseline', () => {
    it('says an anime has no baseline until its episodes were read once', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        expect(db.hasEpisodesBaseline(anime.id)).toBe(false);
    });

    it('says an anime that does not exist has no baseline', () => {
        expect(makeDb().hasEpisodesBaseline(999)).toBe(false);
    });

    it('registers the episodes as idle without an arrival time, and marks the baseline', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);

        db.registerEpisodesBaseline(anime.id, ['1', '2', '3']);

        expect(db.hasEpisodesBaseline(anime.id)).toBe(true);
        expect(
            db.getLibraryAnime(anime.id)?.episodes.map((episode) => {
                return [episode.number, episode.status, episode.addedAt];
            })
        ).toEqual([
            ['1', 'idle', null],
            ['2', 'idle', null],
            ['3', 'idle', null]
        ]);
        expect(db.updates()).toEqual([]);
    });

    it('leaves the episodes the library has as they are, whatever their status', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        const episode = db.ensureEpisode(anime.id, '1');
        db.markDone(episode.id, '/lib/Naruto/Naruto Episode 1.mp4', 1024);

        db.registerEpisodesBaseline(anime.id, ['1', '2']);

        expect(db.getEpisode(episode.id)).toMatchObject({ status: 'done', filePath: '/lib/Naruto/Naruto Episode 1.mp4', sizeBytes: 1024, addedAt: null });
        expect(db.getEpisodeByNumber(anime.id, '2')).toMatchObject({ status: 'idle' });
    });

    it('keeps the baseline of one anime apart from the others', () => {
        const db = makeDb();
        const first = db.upsertAnime(NARUTO);
        const second = db.upsertAnime({ ...NARUTO, title: 'Bleach', query: 'bleach' });

        db.registerEpisodesBaseline(first.id, ['1']);

        expect(db.hasEpisodesBaseline(first.id)).toBe(true);
        expect(db.hasEpisodesBaseline(second.id)).toBe(false);
    });

    it('registers nothing when an episode cannot be saved', () => {
        const db = makeDb();
        expect(() => {
            db.registerEpisodesBaseline(999, ['1']);
        }).toThrow();
        expect(db.list()).toEqual([]);
    });
});

describe('AnimeDb.registerNewEpisodes', () => {
    function makeClockedDb(clock: { now: number }): AnimeDb {
        return new AnimeDb(':memory:', () => {
            return clock.now;
        });
    }

    it('adds the episodes the anime lacks as idle with the time they arrived, and gives them back in the order they were given', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        db.registerEpisodesBaseline(anime.id, ['1', '2']);

        const arrived = db.registerNewEpisodes(anime.id, ['1', '2', '4', '3'], 'auto');

        expect(arrived).toEqual(['4', '3']);
        expect(
            db.getLibraryAnime(anime.id)?.episodes.map((episode) => {
                return [episode.number, episode.status, episode.addedAt];
            })
        ).toEqual([
            ['1', 'idle', null],
            ['2', 'idle', null],
            ['3', 'idle', NOW],
            ['4', 'idle', NOW]
        ]);
    });

    it('gives back nothing and writes nothing when the anime has all the episodes', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        db.registerEpisodesBaseline(anime.id, ['1', '2']);

        expect(db.registerNewEpisodes(anime.id, ['1', '2'], 'auto')).toEqual([]);
        expect(db.updates()).toEqual([]);
    });

    it('does not count an episode as new twice', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        db.registerEpisodesBaseline(anime.id, ['1']);

        expect(db.registerNewEpisodes(anime.id, ['1', '2'], 'auto')).toEqual(['2']);
        expect(db.registerNewEpisodes(anime.id, ['1', '2'], 'manual')).toEqual([]);
        expect(db.updates()).toHaveLength(1);
    });

    it('leaves an episode that was downloaded as it is and does not list it as new', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        const episode = db.ensureEpisode(anime.id, '1');
        db.markDone(episode.id, '/lib/Naruto/Naruto Episode 1.mp4', 1024);

        expect(db.registerNewEpisodes(anime.id, ['1'], 'auto')).toEqual([]);

        expect(db.getEpisode(episode.id)).toMatchObject({ status: 'done', filePath: '/lib/Naruto/Naruto Episode 1.mp4', addedAt: null });
    });

    it('writes a line of the list of updates for each new episode, with the origin and the time', () => {
        const clock = { now: NOW };
        const db = makeClockedDb(clock);
        const anime = db.upsertAnime(NARUTO);
        db.registerEpisodesBaseline(anime.id, ['1']);

        db.registerNewEpisodes(anime.id, ['1', '2'], 'auto');
        clock.now = NOW + 1000;
        db.registerNewEpisodes(anime.id, ['1', '2', '3'], 'manual');

        expect(db.updates()).toEqual([
            { id: 2, animeId: anime.id, animeTitle: 'Naruto', episodeId: db.getEpisodeByNumber(anime.id, '3')?.id, episodeNumber: '3', foundAt: NOW + 1000, origin: 'manual', status: 'idle' },
            { id: 1, animeId: anime.id, animeTitle: 'Naruto', episodeId: db.getEpisodeByNumber(anime.id, '2')?.id, episodeNumber: '2', foundAt: NOW, origin: 'auto', status: 'idle' }
        ]);
    });

    it('keeps only the most recent lines of the list of updates', () => {
        const clock = { now: NOW };
        const db = makeClockedDb(clock);
        const anime = db.upsertAnime(NARUTO);
        db.registerEpisodesBaseline(anime.id, []);
        const numbers = Array.from({ length: MAX_UPDATES_KEPT + 5 }, (_value, position) => {
            return String(position + 1);
        });

        db.registerNewEpisodes(anime.id, numbers, 'auto');

        const kept = db.updates(MAX_UPDATES_KEPT + 50);
        expect(kept).toHaveLength(MAX_UPDATES_KEPT);
        expect(kept[0]?.episodeNumber).toBe(String(MAX_UPDATES_KEPT + 5));
        expect(kept.at(-1)?.episodeNumber).toBe('6');
    });

    it('registers nothing when an episode cannot be saved', () => {
        const db = makeDb();
        expect(() => {
            db.registerNewEpisodes(999, ['1'], 'auto');
        }).toThrow();
        expect(db.updates()).toEqual([]);
        expect(db.list()).toEqual([]);
    });
});

describe('AnimeDb.updates', () => {
    it('is empty when nothing arrived', () => {
        expect(makeDb().updates()).toEqual([]);
    });

    it('shows the status the episode has now', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        db.registerEpisodesBaseline(anime.id, []);
        db.registerNewEpisodes(anime.id, ['1', '2'], 'auto');
        db.ensureEpisode(anime.id, '1');
        const second = db.getEpisodeByNumber(anime.id, '2');
        db.markDone((second as { id: number }).id, '/lib/Naruto/Naruto Episode 2.mp4', 10);

        expect(
            db.updates().map((entry) => {
                return [entry.episodeNumber, entry.status];
            })
        ).toEqual([
            ['2', 'done'],
            ['1', 'queued']
        ]);
    });

    it('tells the audio of the anime', () => {
        const db = makeDb();
        const anime = db.upsertAnime({ ...NARUTO });
        db.registerEpisodesBaseline(anime.id, []);
        db.registerNewEpisodes(anime.id, ['1'], 'auto');

        expect(db.updates()[0]).toMatchObject({ animeTitle: 'Naruto' });
    });

    it('lists the most recent first, and no more than the limit', () => {
        const clock = { now: NOW };
        const db = new AnimeDb(':memory:', () => {
            return clock.now;
        });
        const anime = db.upsertAnime(NARUTO);
        db.registerEpisodesBaseline(anime.id, []);
        ['1', '2', '3'].forEach((number, position) => {
            clock.now = NOW + position;
            db.registerNewEpisodes(anime.id, [number], 'auto');
        });

        expect(
            db.updates(2).map((entry) => {
                return entry.episodeNumber;
            })
        ).toEqual(['3', '2']);
    });

    it('lists an unknown origin as automatic and an unknown status as an error', () => {
        const path = join(makeTempDir(), 'anime.db');
        const first = new AnimeDb(path);
        const anime = first.upsertAnime(NARUTO);
        first.registerEpisodesBaseline(anime.id, []);
        first.registerNewEpisodes(anime.id, ['1'], 'auto');
        first.close();
        const raw = new DatabaseSync(path);
        raw.exec("UPDATE episode_update SET origin = 'from-the-future'; UPDATE episode SET status = 'from-the-future'");
        raw.close();

        const db = new AnimeDb(path);

        expect(db.updates()[0]).toMatchObject({ origin: 'auto', status: 'error' });
        db.close();
    });

    it('forgets the lines of an episode that is removed and of an anime that is removed', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        db.registerEpisodesBaseline(anime.id, []);
        db.registerNewEpisodes(anime.id, ['1', '2'], 'auto');

        db.removeEpisode((db.getEpisodeByNumber(anime.id, '1') as { id: number }).id);
        expect(
            db.updates().map((entry) => {
                return entry.episodeNumber;
            })
        ).toEqual(['2']);

        db.removeAnime(anime.id);
        expect(db.updates()).toEqual([]);
    });
});

describe('AnimeDb.clearUpdates', () => {
    it('empties the list and leaves the episodes in the library', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        db.registerEpisodesBaseline(anime.id, []);
        db.registerNewEpisodes(anime.id, ['1', '2'], 'auto');

        db.clearUpdates();

        expect(db.updates()).toEqual([]);
        expect(db.getLibraryAnime(anime.id)?.episodes).toHaveLength(2);
    });

    it('does nothing when the list is empty', () => {
        const db = makeDb();
        expect(() => {
            db.clearUpdates();
        }).not.toThrow();
        expect(db.updates()).toEqual([]);
    });
});

describe('AnimeDb.saveSource', () => {
    it('keeps the search, the place and the id the anime was found with, and nothing of the others', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        const other = db.upsertAnime({ title: 'Bleach', query: 'bleach', searchIndex: 1 });
        expect(db.saveSource(anime.id, { query: 'Naruto', result: { index: 4, title: 'NARUTO', sourceId: '20:a:20' } }, 'miruro.cx')).toBe(true);
        expect(db.getAnime(anime.id)).toEqual({ ...anime, query: 'Naruto', searchIndex: 4, sourceId: '20:a:20' });
        expect(db.getAnime(other.id)).toEqual(other);
    });

    it('changes nothing when the id belongs to another anime, or when the anime is unknown', () => {
        const db = makeDb();
        db.upsertAnime({ title: 'Bleach', query: 'bleach', searchIndex: 1, sourceId: '20:a:20', sourceProvider: 'miruro.cx' });
        const anime = db.upsertAnime(NARUTO);
        const found = { query: 'Naruto', result: { index: 4, title: 'NARUTO', sourceId: '20:a:20' } };
        expect(db.saveSource(anime.id, found, 'miruro.cx')).toBe(false);
        expect(db.saveSource(999, found, 'miruro.cx')).toBe(false);
        expect(db.getAnime(anime.id)).toEqual(anime);
    });
});

describe('AnimeDb and the id of AniList after the source changed', () => {
    function withOld(titles: Array<[string, number]>) {
        const db = makeDb();
        const ids = titles.map(([title, anilistId]) => {
            const { id } = db.upsertAnime({ title, query: title, searchIndex: 1, sourceId: `${title}-1`, sourceProvider: 'hianime.at' });
            db.saveAiring(id, anilistId, 'ongoing');
            return id;
        });
        db.invalidateOtherProvider('miruro.cx');
        return { db, ids };
    }
    const RENAMED = { title: 'A Certain Dark Item', query: 'dark item', searchIndex: 2, sourceId: '186742:x:1', sourceProvider: 'miruro.cx' };

    it('joins an anime added from the new source to the one of the library, under its old name, instead of making another', () => {
        const { db, ids } = withOld([['Toaru Anbu no ITEM', 186742]]);
        expect(db.findAnime(RENAMED.title, RENAMED.sourceId, 'miruro.cx')?.id).toBe(ids[0]);
        expect(db.upsertAnime(RENAMED)).toMatchObject({ id: ids[0], title: 'Toaru Anbu no ITEM', query: 'dark item', searchIndex: 2, sourceId: '186742:x:1' });
        expect(db.list()).toHaveLength(1);
    });

    it.each<[string, Array<[string, number]>]>([
        ['two anime of the library have it', [['Pseudo Harem', 186742], ['Giji Harem', 186742]]],
        ['the title is told apart by its brackets', [['Dark Item (Part 2)', 186742]]]
    ])('makes another when %s', (_case, titles) => {
        const { db } = withOld(titles);
        expect(db.findAnime(RENAMED.title, RENAMED.sourceId, 'miruro.cx')).toBeNull();
        db.upsertAnime(RENAMED);
        expect(db.list()).toHaveLength(titles.length + 1);
    });

    it('is only given when no other anime of the library has it', () => {
        const { db, ids } = withOld([['Pseudo Harem', 1], ['Giji Harem', 1], ['Naruto', 20]]);
        expect(ids.map((id) => {
            return db.uniqueAnilistId(id);
        })).toEqual([null, null, 20]);
        expect(db.uniqueAnilistId(db.upsertAnime({ title: 'New', query: 'new', searchIndex: 1 }).id)).toBeNull();
        expect(db.uniqueAnilistId(999)).toBeNull();
    });
});

describe('AnimeDb schedule cache', () => {
    const FROM = 1_700_000_000;
    const TO = FROM + 86_400;
    const SINCE = NOW - 24 * 60 * 60 * 1000;

    function entry(anilistId: number, airingAt: number, overrides: Partial<AnimeScheduleEntry> = {}): AnimeScheduleEntry {
        return { anilistId, title: `Anime ${anilistId}`, english: `Anime ${anilistId}`, romaji: `Other ${anilistId}`, names: [`Anime ${anilistId}`, `Other ${anilistId}`], episode: 3, airingAt, coverUrl: `https://s4.anilist.co/${anilistId}.jpg`, ...overrides };
    }

    function makeClockedDb(clock: { now: number }): AnimeDb {
        return new AnimeDb(':memory:', () => {
            return clock.now;
        });
    }

    it('has nothing for a stretch that was never listed', () => {
        expect(makeDb().findScheduleCache(FROM, TO, SINCE)).toBeNull();
    });

    it('gives back the episodes that were saved for the stretch, as they were', () => {
        const db = makeDb();
        const entries = [entry(1, FROM + 100), entry(2, FROM + 200, { coverUrl: null, episode: 12 })];
        db.saveScheduleCache(FROM, TO, entries, SINCE);
        expect(db.findScheduleCache(FROM, TO, SINCE)).toEqual(entries);
    });

    it('gives an empty day back as empty, not as missing', () => {
        const db = makeDb();
        db.saveScheduleCache(FROM, TO, [], SINCE);
        expect(db.findScheduleCache(FROM, TO, SINCE)).toEqual([]);
    });

    it('answers a shorter stretch from one that covers it, with only the episodes inside it', () => {
        const db = makeDb();
        const week = FROM + 7 * 86_400;
        db.saveScheduleCache(FROM, week, [entry(1, FROM), entry(2, FROM + 86_399), entry(3, FROM + 86_400), entry(4, week - 1)], SINCE);
        expect(
            db.findScheduleCache(FROM, TO, SINCE)?.map((found) => {
                return found.anilistId;
            })
        ).toEqual([1, 2]);
    });

    it('does not count an episode that airs at the end of the stretch (the end is not part of it)', () => {
        const db = makeDb();
        db.saveScheduleCache(FROM, TO + 1000, [entry(1, TO), entry(2, TO - 1)], SINCE);
        expect(
            db.findScheduleCache(FROM, TO, SINCE)?.map((found) => {
                return found.anilistId;
            })
        ).toEqual([2]);
    });

    it('does not answer a longer stretch, or one that starts before or ends after what was listed', () => {
        const db = makeDb();
        db.saveScheduleCache(FROM, TO, [entry(1, FROM + 1)], SINCE);
        expect(db.findScheduleCache(FROM - 1, TO, SINCE)).toBeNull();
        expect(db.findScheduleCache(FROM, TO + 1, SINCE)).toBeNull();
        expect(db.findScheduleCache(FROM + 3600, TO + 3600, SINCE)).toBeNull();
    });

    it('does not answer from a listing that was asked before the moment given', () => {
        const clock = { now: NOW - 25 * 60 * 60 * 1000 };
        const db = makeClockedDb(clock);
        db.saveScheduleCache(FROM, TO, [entry(1, FROM + 1)], 0);
        clock.now = NOW;
        expect(db.findScheduleCache(FROM, TO, SINCE)).toBeNull();
        expect(db.findScheduleCache(FROM, TO, NOW - 26 * 60 * 60 * 1000)).toHaveLength(1);
    });

    it('answers from a listing asked exactly at the moment given', () => {
        const db = makeDb();
        db.saveScheduleCache(FROM, TO, [entry(1, FROM + 1)], 0);
        expect(db.findScheduleCache(FROM, TO, NOW)).toHaveLength(1);
        expect(db.findScheduleCache(FROM, TO, NOW + 1)).toBeNull();
    });

    it('uses the newest of the listings that cover the stretch', () => {
        const clock = { now: NOW - 3600_000 };
        const db = makeClockedDb(clock);
        db.saveScheduleCache(FROM, TO + 86_400, [entry(1, FROM + 10, { title: 'Old' })], 0);
        clock.now = NOW;
        db.saveScheduleCache(FROM, TO, [entry(1, FROM + 10, { title: 'New' })], 0);
        expect(db.findScheduleCache(FROM, TO, SINCE)?.[0]?.title).toBe('New');
    });

    it('replaces what was kept for the same stretch', () => {
        const clock = { now: NOW - 3600_000 };
        const db = makeClockedDb(clock);
        db.saveScheduleCache(FROM, TO, [entry(1, FROM + 10)], 0);
        clock.now = NOW;
        db.saveScheduleCache(FROM, TO, [entry(2, FROM + 20)], 0);
        expect(
            db.findScheduleCache(FROM, TO, NOW)?.map((found) => {
                return found.anilistId;
            })
        ).toEqual([2]);
    });

    it('forgets the listings asked before the moment given when a new one is saved', () => {
        const clock = { now: NOW - 30 * 60 * 60 * 1000 };
        const db = makeClockedDb(clock);
        db.saveScheduleCache(FROM, TO, [entry(1, FROM + 1)], 0);
        clock.now = NOW;
        db.saveScheduleCache(FROM + 86_400, TO + 86_400, [entry(2, FROM + 86_401)], SINCE);
        expect(db.findScheduleCache(FROM, TO, 0)).toBeNull();
        expect(db.findScheduleCache(FROM + 86_400, TO + 86_400, 0)).toHaveLength(1);
    });

    it('keeps the listings that are still fresh when it forgets the old ones', () => {
        const db = makeDb();
        db.saveScheduleCache(FROM, TO, [entry(1, FROM + 1)], SINCE);
        db.saveScheduleCache(FROM + 86_400, TO + 86_400, [entry(2, FROM + 86_401)], SINCE);
        expect(db.findScheduleCache(FROM, TO, SINCE)).toHaveLength(1);
        expect(db.findScheduleCache(FROM + 86_400, TO + 86_400, SINCE)).toHaveLength(1);
    });

    it('treats a listing kept by an older version, whose anime lack the two names, as missing', () => {
        const path = join(makeTempDir(), 'anime.db');
        new AnimeDb(path).close();
        const raw = new DatabaseSync(path);
        const { english, romaji, ...old } = entry(1, FROM + 1);
        void english;
        void romaji;
        raw.prepare('INSERT INTO anime_schedule_cache (from_at, to_at, fetched_at, entries) VALUES (?, ?, ?, ?)').run(FROM, TO, NOW, JSON.stringify([old]));
        raw.close();
        const db = new AnimeDb(path);

        expect(db.findScheduleCache(FROM, TO, 0)).toBeNull();
        db.close();
    });

    it('keeps the two names of each anime as they were saved', () => {
        const db = makeDb();
        db.saveScheduleCache(FROM, TO, [entry(1, FROM + 1, { english: null, romaji: 'Romaji only' })], SINCE);
        expect(db.findScheduleCache(FROM, TO, SINCE)).toEqual([entry(1, FROM + 1, { english: null, romaji: 'Romaji only' })]);
    });

    it('treats what it cannot read as missing: a row that is not JSON, and one that is not a list', () => {
        const path = join(makeTempDir(), 'anime.db');
        new AnimeDb(path).close();
        const raw = new DatabaseSync(path);
        raw.prepare('INSERT INTO anime_schedule_cache (from_at, to_at, fetched_at, entries) VALUES (?, ?, ?, ?)').run(FROM, TO, NOW, 'not json');
        raw.prepare('INSERT INTO anime_schedule_cache (from_at, to_at, fetched_at, entries) VALUES (?, ?, ?, ?)').run(FROM + 1, TO, NOW, '{"airingAt":1}');
        raw.close();
        const db = new AnimeDb(path);

        expect(db.findScheduleCache(FROM, TO, 0)).toBeNull();
        expect(db.findScheduleCache(FROM + 1, TO, 0)).toBeNull();
        db.close();
    });

    it('leaves out an item of a row that has no time to tell if it is inside the stretch', () => {
        const path = join(makeTempDir(), 'anime.db');
        new AnimeDb(path).close();
        const raw = new DatabaseSync(path);
        raw.prepare('INSERT INTO anime_schedule_cache (from_at, to_at, fetched_at, entries) VALUES (?, ?, ?, ?)').run(FROM, TO, NOW, JSON.stringify([{ anilistId: 1, english: null, romaji: null }, entry(2, FROM + 5)]));
        raw.close();
        const db = new AnimeDb(path);

        expect(
            db.findScheduleCache(FROM, TO, 0)?.map((found) => {
                return found.anilistId;
            })
        ).toEqual([2]);
        db.close();
    });
});

describe('AnimeDb paused episodes', () => {
    it('keeps an episode as paused, without the error it had', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        const episode = db.ensureEpisode(anime.id, '1');
        db.markFailed(episode.id, 'error', { code: 'NETWORK', raw: 'offline' });

        db.markPaused(episode.id);

        expect(db.getEpisode(episode.id)).toMatchObject({ status: 'paused', error: null });
    });

    it('does not fail a paused episode when the app starts, as it does with the ones that were waiting or downloading', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        const paused = db.ensureEpisode(anime.id, '1');
        const downloading = db.ensureEpisode(anime.id, '2');
        const queued = db.ensureEpisode(anime.id, '3');
        db.markPaused(paused.id);
        db.markDownloading(downloading.id);

        db.failInterrupted();

        expect(db.getEpisode(paused.id)?.status).toBe('paused');
        expect(db.getEpisode(downloading.id)?.status).toBe('error');
        expect(db.getEpisode(queued.id)?.status).toBe('error');
    });

    it('goes back to downloading, and then done, when it is resumed', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        const episode = db.ensureEpisode(anime.id, '1');
        db.markPaused(episode.id);

        db.markDownloading(episode.id);
        expect(db.getEpisode(episode.id)?.status).toBe('downloading');
        db.markDone(episode.id, '/lib/Naruto/Naruto Episode 1.mp4', 10);
        expect(db.getEpisode(episode.id)).toMatchObject({ status: 'done', sizeBytes: 10 });
    });
});

describe('AnimeDb episodes that are in the library but not downloaded', () => {
    it('reads the idle status', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        db.registerEpisodes(anime.id, ['1']);
        expect(db.getLibraryAnime(anime.id)?.episodes).toEqual([
            {
                id: 1,
                animeId: anime.id,
                number: '1',
                status: 'idle',
                filePath: null,
                sizeBytes: null,
                error: null,
                positionSeconds: 0,
                durationSeconds: 0,
                watched: false,
                downloadedAt: null,
                addedAt: null,
                fileMissing: false,
                noAudio: false
            }
        ]);
    });

    it('registers every episode as idle, in order, whatever the order they came in', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        db.registerEpisodes(anime.id, ['10', '2', '1', '11.5']);
        expect(
            db.getLibraryAnime(anime.id)?.episodes.map((episode) => {
                return [episode.number, episode.status];
            })
        ).toEqual([
            ['1', 'idle'],
            ['2', 'idle'],
            ['10', 'idle'],
            ['11.5', 'idle']
        ]);
    });

    it('leaves the episodes it already has as they are, whatever their status, and adds only the new ones', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        const done = db.ensureEpisode(anime.id, '1');
        db.markDone(done.id, '/a/1.mp4', 100);
        const failed = db.ensureEpisode(anime.id, '2');
        db.markFailed(failed.id, 'error', { code: 'NETWORK', raw: 'boom' });
        db.ensureEpisode(anime.id, '3');

        db.registerEpisodes(anime.id, ['1', '2', '3', '4']);

        expect(
            db.getLibraryAnime(anime.id)?.episodes.map((episode) => {
                return [episode.number, episode.status];
            })
        ).toEqual([
            ['1', 'done'],
            ['2', 'error'],
            ['3', 'queued'],
            ['4', 'idle']
        ]);
        expect(db.getEpisodeByNumber(anime.id, '1')).toMatchObject({ id: done.id, filePath: '/a/1.mp4', sizeBytes: 100 });
        expect(db.getEpisodeByNumber(anime.id, '2')).toMatchObject({ id: failed.id, error: { code: 'NETWORK', raw: 'boom' } });
    });

    it('can register the same episodes again without repeating them', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        db.registerEpisodes(anime.id, ['1', '2']);
        db.registerEpisodes(anime.id, ['1', '2']);
        expect(db.getLibraryAnime(anime.id)?.episodes).toHaveLength(2);
    });

    it('registers nothing for an empty list, and keeps the episodes of the other anime apart', () => {
        const db = makeDb();
        const first = db.upsertAnime(NARUTO);
        const second = db.upsertAnime({ ...NARUTO, title: 'Bleach', searchIndex: 2 });
        db.registerEpisodes(first.id, []);
        db.registerEpisodes(first.id, ['1']);
        db.registerEpisodes(second.id, ['1', '2']);
        expect(db.getLibraryAnime(first.id)?.episodes).toHaveLength(1);
        expect(db.getLibraryAnime(second.id)?.episodes).toHaveLength(2);
    });

    it('registers all the episodes or none: a failure leaves nothing behind', () => {
        const db = makeDb();
        expect(() => {
            db.registerEpisodes(999, ['1', '2']);
        }).toThrow();
        expect(db.list()).toEqual([]);
        const anime = db.upsertAnime(NARUTO);
        expect(db.getLibraryAnime(anime.id)?.episodes).toEqual([]);
    });

    it('queues an idle episode when it is asked to be downloaded, and the idle ones are not failed by an interruption', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        db.registerEpisodes(anime.id, ['1', '2']);
        expect(db.ensureEpisode(anime.id, '1')).toMatchObject({ number: '1', status: 'queued' });
        db.failInterrupted();
        expect(
            db.getLibraryAnime(anime.id)?.episodes.map((episode) => {
                return [episode.number, episode.status];
            })
        ).toEqual([
            ['1', 'error'],
            ['2', 'idle']
        ]);
    });

    it('removes an idle episode, which has no file to give back', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        db.registerEpisodes(anime.id, ['1']);
        const episode = db.getEpisodeByNumber(anime.id, '1');
        expect(db.removeEpisode(episode?.id ?? 0)).toBeNull();
        expect(db.getLibraryAnime(anime.id)?.episodes).toEqual([]);
    });

    it('removes an anime that has only idle episodes, giving back no files', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        db.registerEpisodes(anime.id, ['1', '2']);
        expect(db.removeAnime(anime.id)).toEqual([]);
        expect(db.list()).toEqual([]);
    });
});

describe('AnimeDb seasons of a series', () => {
    function withSeasons() {
        const db = makeDb();
        const first = db.upsertAnime({ ...NARUTO, title: 'Frieren', searchIndex: 1 });
        const second = db.upsertAnime({ ...NARUTO, title: 'Frieren 2', searchIndex: 2 });
        const third = db.upsertAnime({ ...NARUTO, title: 'Frieren 3', searchIndex: 4 });
        const other = db.upsertAnime({ ...NARUTO, title: 'Other', searchIndex: 3 });
        db.setSeries(first.id, 'Frieren', 1);
        db.setSeries(second.id, 'Frieren', 3);
        db.setSeries(third.id, 'Frieren', 7);
        db.setSeries(other.id, 'Another series', 9);
        return { db, first, second, third, other };
    }

    it('lists the seasons a series has, whatever the case or the accents of its name', () => {
        const { db } = withSeasons();
        expect(db.seasonsOfSeries('FRIEREN').sort()).toEqual([1, 3, 7]);
        expect(db.seasonsOfSeries('frieren').sort()).toEqual([1, 3, 7]);
        expect(db.seasonsOfSeries('Another series')).toEqual([9]);
        expect(db.seasonsOfSeries('Unknown')).toEqual([]);
    });

    it('leaves out the anime that are asked to be left out', () => {
        const { db, first, second } = withSeasons();
        expect(db.seasonsOfSeries('Frieren', [first.id]).sort()).toEqual([3, 7]);
        expect(db.seasonsOfSeries('Frieren', [first.id, second.id])).toEqual([7]);
    });

    it('does not count an anime that has no series or no season', () => {
        const db = makeDb();
        db.upsertAnime(NARUTO);
        expect(db.seasonsOfSeries('Naruto')).toEqual([]);
    });

    it('gives the last season plus one as the first free one, and 1 for a series with none', () => {
        const { db, first, second, third } = withSeasons();
        expect(db.firstFreeSeason('Frieren')).toBe(8);
        expect(db.firstFreeSeason('Frieren', [third.id])).toBe(4);
        expect(db.firstFreeSeason('Frieren', [second.id, third.id])).toBe(2);
        expect(db.firstFreeSeason('Frieren', [first.id, second.id, third.id])).toBe(1);
        expect(db.firstFreeSeason('New series')).toBe(1);
    });
});

describe('AnimeDb.renameSeries', () => {
    function twoSeries() {
        const db = makeDb();
        const one = db.upsertAnime({ ...NARUTO, title: 'Frieren', searchIndex: 1 });
        const two = db.upsertAnime({ ...NARUTO, title: 'Frieren 2', searchIndex: 2 });
        const alone = db.upsertAnime({ ...NARUTO, title: 'Bleach', searchIndex: 3 });
        const target = db.upsertAnime({ ...NARUTO, title: 'Pokemon', searchIndex: 4 });
        db.setSeries(one.id, 'Frieren', 1, 'The beginning');
        db.setSeries(two.id, 'Frieren', 2);
        db.setSeries(target.id, 'Journeys', 1);
        return { db, one, two, alone, target };
    }

    function seriesOf(db: AnimeDb): Array<[string, string | null, number | null, string | null]> {
        return db.list().map((anime) => {
            return [anime.title, anime.series, anime.season, anime.seasonName];
        });
    }

    it('gives all the anime of the list the new name, keeping each season and the name shown', () => {
        const { db, one, two } = twoSeries();
        expect(db.renameSeries([one.id, two.id], 'Sousou no Frieren')).toEqual({ ok: true });
        expect(seriesOf(db)).toEqual([
            ['Bleach', null, null, null],
            ['Frieren', 'Sousou no Frieren', 1, 'The beginning'],
            ['Frieren 2', 'Sousou no Frieren', 2, null],
            ['Pokemon', 'Journeys', 1, null]
        ]);
    });

    it('makes an anime that was on its own the first season of the series, with the name given', () => {
        const { db, alone } = twoSeries();
        expect(db.renameSeries([alone.id], 'Bleach: Thousand-Year Blood War')).toEqual({ ok: true });
        expect(db.getAnime(alone.id)).toMatchObject({ series: 'Bleach: Thousand-Year Blood War', season: 1, seasonName: null });
    });

    it('joins another series when the name is one it has, keeping the seasons that do not clash and the spelling the other one has', () => {
        const { db, one, two } = twoSeries();
        db.setSeries(one.id, 'Frieren', 5);
        db.setSeries(two.id, 'Frieren', 6);
        expect(db.renameSeries([one.id, two.id], 'JOURNEYS')).toEqual({ ok: true });
        expect(db.seasonsOfSeries('Journeys').sort()).toEqual([1, 5, 6]);
        expect(db.getAnime(one.id)?.series).toBe('Journeys');
        expect(db.getAnime(two.id)?.series).toBe('Journeys');
    });

    it('refuses a name another series has when a season clashes, saying which anime, which season and the next free one, and changes nothing', () => {
        const { db, one, two } = twoSeries();
        const before = seriesOf(db);
        expect(db.renameSeries([one.id, two.id], 'journeys')).toEqual({ ok: false, anime: 'Frieren', season: 1, suggested: 2 });
        expect(seriesOf(db)).toEqual(before);
    });

    it('suggests the last season of the other series plus one', () => {
        const { db, one, two } = twoSeries();
        const third = db.upsertAnime({ ...NARUTO, title: 'Pokemon 3', searchIndex: 5 });
        db.setSeries(third.id, 'Journeys', 4);
        expect(db.renameSeries([one.id, two.id], 'Journeys')).toEqual({ ok: false, anime: 'Frieren', season: 1, suggested: 5 });
    });

    it('does not clash with itself: the name written in another case or with other accents is a rename', () => {
        const { db, one, two } = twoSeries();
        expect(db.renameSeries([one.id, two.id], 'FRIEREN')).toEqual({ ok: true });
        expect(db.getAnime(one.id)?.series).toBe('FRIEREN');
        expect(db.getAnime(two.id)?.series).toBe('FRIEREN');
        expect(db.seasonsOfSeries('frieren').sort()).toEqual([1, 2]);
    });

    it('renames the series of an anime that is not in the list only when it is the one of the others', () => {
        const { db, one, two } = twoSeries();
        db.renameSeries([one.id], 'Frieren part one');
        expect(db.getAnime(one.id)?.series).toBe('Frieren part one');
        expect(db.getAnime(two.id)?.series).toBe('Frieren');
    });

    it('ignores the ids that are not anime, and does nothing for a list with none', () => {
        const { db, one } = twoSeries();
        expect(db.renameSeries([999, one.id], 'Renamed')).toEqual({ ok: true });
        expect(db.getAnime(one.id)?.series).toBe('Renamed');
        const before = seriesOf(db);
        expect(db.renameSeries([], 'Nothing')).toEqual({ ok: true });
        expect(db.renameSeries([777], 'Nothing')).toEqual({ ok: true });
        expect(seriesOf(db)).toEqual(before);
    });
});

describe('AnimeDb the releases of the anime', () => {
    function makeClockedDb(clock: { now: number }): AnimeDb {
        return new AnimeDb(':memory:', () => {
            return clock.now;
        });
    }

    it('knows nothing about the releases of an anime that was just put in the library, and does not take it for complete', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);

        expect(anime.airing).toEqual({ status: null, override: null, complete: false });
        expect(db.airingStates()).toEqual([{ id: anime.id, title: 'Naruto', anilistId: null, status: null, checkedAt: null }]);
    });

    it('keeps what AniList said: the anime it was matched to, the status and the time it was asked', () => {
        const clock = { now: NOW };
        const db = makeClockedDb(clock);
        const anime = db.upsertAnime(NARUTO);

        db.saveAiring(anime.id, 20, 'finished');

        expect(db.getAnime(anime.id)?.airing).toEqual({ status: 'finished', override: null, complete: true });
        expect(db.airingStates()).toEqual([{ id: anime.id, title: 'Naruto', anilistId: 20, status: 'finished', checkedAt: NOW }]);
    });

    it('takes an anime that is still going on as not complete', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);

        db.saveAiring(anime.id, 20, 'ongoing');

        expect(db.getAnime(anime.id)?.airing).toEqual({ status: 'ongoing', override: null, complete: false });
    });

    it('keeps the time AniList was asked even when it found nothing sure (no anime, no status)', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);

        db.saveAiring(anime.id, null, null);

        expect(db.airingStates()[0]).toEqual({ id: anime.id, title: 'Naruto', anilistId: null, status: null, checkedAt: NOW });
        expect(db.getAnime(anime.id)?.airing.complete).toBe(false);
    });

    it('lets the user say that the releases are over, whatever AniList says, and that they are not', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        db.saveAiring(anime.id, 20, 'ongoing');

        db.setAiringOverride(anime.id, 'complete');
        expect(db.getAnime(anime.id)?.airing).toEqual({ status: 'ongoing', override: 'complete', complete: true });

        db.saveAiring(anime.id, 20, 'finished');
        db.setAiringOverride(anime.id, 'ongoing');
        expect(db.getAnime(anime.id)?.airing).toEqual({ status: 'finished', override: 'ongoing', complete: false });
    });

    it('goes back to following AniList when the choice of the user is taken off', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        db.saveAiring(anime.id, 20, 'finished');
        db.setAiringOverride(anime.id, 'ongoing');

        db.setAiringOverride(anime.id, null);

        expect(db.getAnime(anime.id)?.airing).toEqual({ status: 'finished', override: null, complete: true });
    });

    it('keeps the choice of the user when AniList is asked again', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        db.setAiringOverride(anime.id, 'complete');

        db.saveAiring(anime.id, 20, 'ongoing');

        expect(db.getAnime(anime.id)?.airing).toEqual({ status: 'ongoing', override: 'complete', complete: true });
    });

    it('keeps each anime apart and shows the releases in the library list', () => {
        const db = makeDb();
        const first = db.upsertAnime(NARUTO);
        const second = db.upsertAnime({ ...NARUTO, title: 'Bleach', query: 'bleach' });
        db.saveAiring(first.id, 20, 'finished');

        expect(
            db.list().map((anime) => {
                return [anime.title, anime.airing.complete];
            })
        ).toEqual([
            ['Bleach', false],
            ['Naruto', true]
        ]);
        expect(db.getLibraryAnime(second.id)?.airing).toEqual({ status: null, override: null, complete: false });
    });

    it('does nothing for an anime that does not exist', () => {
        const db = makeDb();
        db.upsertAnime(NARUTO);

        db.saveAiring(999, 20, 'finished');
        db.setAiringOverride(999, 'complete');

        expect(db.list()[0]?.airing).toEqual({ status: null, override: null, complete: false });
        expect(db.getAnilistId(999)).toBeNull();
        expect(db.airingFinishedTimes()).toEqual(new Map());
    });

    it('reads the stored anilist_id for an anime and returns null before it is matched', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        expect(db.getAnilistId(anime.id)).toBeNull();
        db.saveAiring(anime.id, 20, 'finished');
        expect(db.getAnilistId(anime.id)).toBe(20);
    });

    it('reads a value it does not know as nothing said', () => {
        const path = join(makeTempDir(), 'anime.db');
        const first = new AnimeDb(path);
        const anime = first.upsertAnime(NARUTO);
        first.close();
        const raw = new DatabaseSync(path);
        raw.exec("UPDATE anime SET airing_status = 'from-the-future', airing_override = 'from-the-future'");
        raw.close();

        const db = new AnimeDb(path);

        expect(db.getAnime(anime.id)?.airing).toEqual({ status: null, override: null, complete: false });
        db.close();
    });

    it('records airing_finished_at on ongoing or matched-null transitions to finished, preserves it while finished, and clears it otherwise', () => {
        const clock = { now: NOW };
        const db = makeClockedDb(clock);
        const alreadyEnded = db.upsertAnime({ title: 'Already Ended', query: 'ended', searchIndex: 1 });
        const transitioning = db.upsertAnime({ title: 'Transitioning', query: 'transitioning', searchIndex: 2 });
        const unmatched = db.upsertAnime({ title: 'Unmatched', query: 'unmatched', searchIndex: 3 });
        const matchedNoStatus = db.upsertAnime({ title: 'Matched No Status', query: 'nostatus', searchIndex: 4 });
        const droppedMatch = db.upsertAnime({ title: 'Dropped Match', query: 'dropped', searchIndex: 5 });

        db.saveAiring(alreadyEnded.id, 1, 'finished');
        db.saveAiring(transitioning.id, 2, 'ongoing');
        db.saveAiring(unmatched.id, null, null);
        db.saveAiring(matchedNoStatus.id, 4, null);
        db.saveAiring(droppedMatch.id, 5, 'ongoing');
        expect(db.airingFinishedTimes()).toEqual(new Map());

        clock.now = NOW + 1000;
        db.saveAiring(unmatched.id, 3, 'finished');
        db.saveAiring(transitioning.id, 2, 'ongoing');
        db.saveAiring(alreadyEnded.id, 1, 'finished');
        db.saveAiring(droppedMatch.id, null, null);
        expect(db.airingFinishedTimes()).toEqual(new Map());

        clock.now = NOW + 2000;
        db.saveAiring(transitioning.id, 2, 'finished');
        expect(db.airingFinishedTimes()).toEqual(new Map([[transitioning.id, NOW + 2000]]));

        clock.now = NOW + 3000;
        db.saveAiring(matchedNoStatus.id, 4, 'finished');
        expect(db.airingFinishedTimes()).toEqual(
            new Map([
                [transitioning.id, NOW + 2000],
                [matchedNoStatus.id, NOW + 3000]
            ])
        );

        clock.now = NOW + 5000;
        db.saveAiring(transitioning.id, 2, 'finished');
        expect(db.airingFinishedTimes()).toEqual(
            new Map([
                [transitioning.id, NOW + 2000],
                [matchedNoStatus.id, NOW + 3000]
            ])
        );

        clock.now = NOW + 6000;
        db.saveAiring(transitioning.id, 2, 'ongoing');
        expect(db.airingFinishedTimes()).toEqual(new Map([[matchedNoStatus.id, NOW + 3000]]));

        clock.now = NOW + 7000;
        db.saveAiring(transitioning.id, 2, 'finished');
        expect(db.airingFinishedTimes()).toEqual(
            new Map([
                [transitioning.id, NOW + 7000],
                [matchedNoStatus.id, NOW + 3000]
            ])
        );

        clock.now = NOW + 8000;
        db.saveAiring(transitioning.id, null, null);
        db.saveAiring(matchedNoStatus.id, null, null);
        expect(db.airingFinishedTimes()).toEqual(new Map());
    });

    it('keeps airing_finished_at NULL when an unknown stored airing_status transitions to finished', () => {
        const path = join(makeTempDir(), 'unknown-status.db');
        const first = new AnimeDb(path, () => {
            return NOW;
        });
        const anime = first.upsertAnime(NARUTO);
        first.close();
        const raw = new DatabaseSync(path);
        raw.exec("UPDATE anime SET airing_status = 'from-the-future', anilist_id = 20");
        raw.close();

        const db = new AnimeDb(path, () => {
            return NOW + 1000;
        });
        db.saveAiring(anime.id, 20, 'finished');
        expect(db.getAnime(anime.id)?.airing).toEqual({ status: 'finished', override: null, complete: true });
        expect(db.airingFinishedTimes()).toEqual(new Map());
        db.close();
    });
});

describe('AnimeDb migration 9 on a database of the last release', () => {
    function columnsOf(path: string): string[] {
        const raw = new DatabaseSync(path, { readOnly: true });
        const columns = raw.prepare('PRAGMA table_info(anime)').all();
        raw.close();
        return columns.map((column) => {
            return String(column.name);
        });
    }

    function releasedAtVersion8(path: string): void {
        new AnimeDb(path).close();
        const raw = new DatabaseSync(path);
        raw.exec(
            `INSERT INTO anime (id, title, query, search_index, audio, created_at) VALUES (1, 'Naruto', 'naruto', 1, 'sub', 1700000000000);
             DROP INDEX IF EXISTS anime_airing_finished_at;
             ALTER TABLE anime DROP COLUMN airing_finished_at;
             DROP TABLE episode_auto_retry;
             ALTER TABLE anime_history DROP COLUMN source_provider; ALTER TABLE episode DROP COLUMN no_audio; ALTER TABLE anime_history DROP COLUMN watched_at; DROP INDEX anime_source_id; ALTER TABLE anime DROP COLUMN source_provider; ALTER TABLE anime DROP COLUMN source_id;
             ALTER TABLE episode DROP COLUMN error_details;
             DROP INDEX IF EXISTS anime_anilist_id; DROP INDEX IF EXISTS anime_season; DROP INDEX IF EXISTS episode_status; DROP INDEX IF EXISTS episode_update_anime; DROP INDEX IF EXISTS episode_update_episode;
             ALTER TABLE anime DROP COLUMN airing_override; ALTER TABLE anime DROP COLUMN airing_checked_at; ALTER TABLE anime DROP COLUMN airing_status; ALTER TABLE anime DROP COLUMN anilist_id;
             DROP INDEX episode_volume; ALTER TABLE episode DROP COLUMN relative_path; ALTER TABLE episode DROP COLUMN volume_id;
             PRAGMA user_version = 8;`
        );
        raw.close();
    }

    it('adds the columns of the releases to a database of version 8 and keeps what was there', () => {
        const path = join(makeTempDir(), 'anime.db');
        releasedAtVersion8(path);
        expect(columnsOf(path)).not.toContain('anilist_id');

        const db = new AnimeDb(path);

        expect(db.schemaVersion).toBe(18);
        expect(columnsOf(path).slice(-7)).toEqual(['anilist_id', 'airing_status', 'airing_checked_at', 'airing_override', 'source_id', 'source_provider', 'airing_finished_at']);
        expect(db.list()).toEqual([
            {
                id: 1,
                title: 'Naruto',
                query: 'naruto',
                searchIndex: 1,
                sourceId: null,
                createdAt: 1700000000000,
                series: null,
                season: null,
                seasonName: null,
                airing: { status: null, override: null, complete: false },
                episodes: []
            }
        ]);
        db.close();
    });

    it('leaves the anime that were there without a status, so they go on being looked at until AniList says they are over', () => {
        const path = join(makeTempDir(), 'anime.db');
        releasedAtVersion8(path);

        const db = new AnimeDb(path);

        expect(db.airingStates()).toEqual([{ id: 1, title: 'Naruto', anilistId: null, status: null, checkedAt: null }]);
        expect(db.getAnime(1)?.airing.complete).toBe(false);
        db.close();
    });

    it('gives the upgraded database the same schema a new one has', () => {
        const directory = makeTempDir();
        const upgraded = join(directory, 'upgraded.db');
        const fresh = join(directory, 'fresh.db');
        releasedAtVersion8(upgraded);
        new AnimeDb(fresh).close();

        new AnimeDb(upgraded).close();

        expect(schemaOf(upgraded)).toEqual(schemaOf(fresh));
    });
});

describe('AnimeDb migration 12: when an episode was last watched', () => {
    function columnsOf(path: string): string[] {
        const raw = new DatabaseSync(path, { readOnly: true });
        const names = (raw.prepare('PRAGMA table_info(anime_history)').all() as Array<{ name: string }>).map((column) => {
            return column.name;
        });
        raw.close();
        return names;
    }

    function previousVersionWith(path: string): void {
        const first = new AnimeDb(path, () => {
            return NOW;
        });
        first.recordHistory({ title: 'Naruto', query: 'naruto', index: 1, episode: null });
        first.recordHistory({ title: 'Bleach', query: 'bleach', index: 4, episode: '12' });
        first.close();
        const raw = new DatabaseSync(path);
        raw.exec('DROP INDEX IF EXISTS anime_airing_finished_at; ALTER TABLE anime DROP COLUMN airing_finished_at; DROP INDEX episode_volume; ALTER TABLE episode DROP COLUMN relative_path; ALTER TABLE episode DROP COLUMN volume_id; DROP TABLE episode_auto_retry; ALTER TABLE anime_history DROP COLUMN source_provider; ALTER TABLE episode DROP COLUMN no_audio; ALTER TABLE anime_history DROP COLUMN watched_at; PRAGMA user_version = 11;');
        raw.close();
    }

    it('has the column in a new database, and the history gives it', () => {
        const path = join(makeTempDir(), 'anime.db');
        new AnimeDb(path).close();
        expect(columnsOf(path)).toEqual(['id', 'title', 'query', 'search_index', 'audio', 'episode', 'opened_at', 'watched_at', 'source_provider']);
    });

    it('adds the column to the database of the previous version, keeping every entry, and does not guess when anything was watched', () => {
        const path = join(makeTempDir(), 'anime.db');
        previousVersionWith(path);
        expect(columnsOf(path)).toEqual(['id', 'title', 'query', 'search_index', 'audio', 'episode', 'opened_at']);

        const db = new AnimeDb(path, () => {
            return NOW + 5000;
        });

        expect(db.schemaVersion).toBe(18);
        expect(columnsOf(path)).toEqual(['id', 'title', 'query', 'search_index', 'audio', 'episode', 'opened_at', 'watched_at', 'source_provider']);
        expect(db.listHistory()).toEqual([
            { id: 2, title: 'Bleach', query: 'bleach', searchIndex: 4, episode: '12', openedAt: NOW, watchedAt: null },
            { id: 1, title: 'Naruto', query: 'naruto', searchIndex: 1, episode: null, openedAt: NOW, watchedAt: null }
        ]);
        db.close();
    });

    it('sets the moment from the next episode watched, and not from opening what was there', () => {
        const path = join(makeTempDir(), 'anime.db');
        previousVersionWith(path);
        const db = new AnimeDb(path, () => {
            return NOW + 5000;
        });

        db.recordHistory({ title: 'Bleach', query: 'bleach', index: 4, episode: null });
        expect(db.listHistory().find((entry) => { return entry.title === 'Bleach'; })).toMatchObject({ openedAt: NOW + 5000, watchedAt: null });

        db.recordHistory({ title: 'Naruto', query: 'naruto', index: 1, episode: '2' });
        expect(db.listHistory().find((entry) => { return entry.title === 'Naruto'; })).toMatchObject({ episode: '2', openedAt: NOW + 5000, watchedAt: NOW + 5000 });
        db.close();
    });

    it('does not migrate again when the upgraded database is opened once more', () => {
        const path = join(makeTempDir(), 'anime.db');
        previousVersionWith(path);
        new AnimeDb(path).close();
        const second = new AnimeDb(path);
        expect(second.schemaVersion).toBe(18);
        expect(columnsOf(path).filter((name) => { return name === 'watched_at'; })).toHaveLength(1);
        second.close();
    });
});

describe('AnimeDb audio of the episodes', () => {
    function downloaded(db: AnimeDb, animeTitle = 'Naruto', number = '1', path = `/lib/${animeTitle}/${number}.mp4`): number {
        const anime = db.upsertAnime({ ...NARUTO, title: animeTitle, query: animeTitle.toLowerCase() });
        const episode = db.ensureEpisode(anime.id, number);
        db.markDone(episode.id, path, 100);
        return episode.id;
    }

    it('knows nothing about the audio of an episode that was downloaded, and lists it to be looked at', () => {
        const db = makeDb();
        const id = downloaded(db);

        expect(db.getEpisode(id)).toMatchObject({ status: 'done', noAudio: false });
        expect(db.episodesToCheckAudio()).toMatchObject([{ id, number: '1', filePath: '/lib/Naruto/1.mp4' }]);
    });

    it('marks a video that has no audio, and stops listing it to be looked at', () => {
        const db = makeDb();
        const id = downloaded(db);

        db.markAudioChecked(id, '/lib/Naruto/1.mp4', false);

        expect(db.getEpisode(id)).toMatchObject({ noAudio: true });
        expect(db.episodesToCheckAudio()).toEqual([]);
    });

    it('records that a video has audio, and stops listing it to be looked at', () => {
        const db = makeDb();
        const id = downloaded(db);

        db.markAudioChecked(id, '/lib/Naruto/1.mp4', true);

        expect(db.getEpisode(id)).toMatchObject({ noAudio: false });
        expect(db.episodesToCheckAudio()).toEqual([]);
    });

    it('counts only for the file that was looked at', () => {
        const db = makeDb();
        const id = downloaded(db);

        db.markAudioChecked(id, '/lib/Naruto/other.mp4', false);

        expect(db.getEpisode(id)).toMatchObject({ noAudio: false, filePath: '/lib/Naruto/1.mp4' });
        expect(db.episodesToCheckAudio()).toMatchObject([{ id }]);
    });

    it('does nothing for an episode that is not downloaded or does not exist', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        const waiting = db.ensureEpisode(anime.id, '1');

        db.markAudioChecked(waiting.id, '/lib/Naruto/1.mp4', false);
        db.markAudioChecked(99, '/lib/Naruto/1.mp4', false);

        expect(db.getEpisode(waiting.id)).toMatchObject({ status: 'queued', noAudio: false });
        expect(db.episodesToCheckAudio()).toEqual([]);
    });

    it('saves the size of a file that was repaired in place, and leaves the rest of the episode as it is', () => {
        const db = makeDb();
        const id = downloaded(db);
        db.markAudioChecked(id, '/lib/Naruto/1.mp4', false);

        db.updateFileSize(id, '/lib/Naruto/1.mp4', 4242);

        expect(db.getEpisode(id)).toMatchObject({ status: 'done', filePath: '/lib/Naruto/1.mp4', sizeBytes: 4242, noAudio: true });
    });

    it('saves the size only for the file that was repaired', () => {
        const db = makeDb();
        const id = downloaded(db);

        db.updateFileSize(id, '/lib/Naruto/other.mp4', 4242);

        expect(db.getEpisode(id)).toMatchObject({ filePath: '/lib/Naruto/1.mp4', sizeBytes: 100 });
    });

    it('saves no size for an episode that is not downloaded or does not exist', () => {
        const db = makeDb();
        const anime = db.upsertAnime(NARUTO);
        const waiting = db.ensureEpisode(anime.id, '1');

        db.updateFileSize(waiting.id, '/lib/Naruto/1.mp4', 4242);
        db.updateFileSize(99, '/lib/Naruto/1.mp4', 4242);

        expect(db.getEpisode(waiting.id)).toMatchObject({ status: 'queued', sizeBytes: null });
        expect(db.getEpisode(99)).toBeNull();
    });

    it('lists only the downloaded episodes that were never looked at, anime by anime', () => {
        const db = makeDb();
        const checked = downloaded(db, 'Naruto', '1');
        const second = downloaded(db, 'Naruto', '2');
        const other = downloaded(db, 'Bleach', '1');
        const anime = db.upsertAnime({ ...NARUTO, title: 'Naruto' });
        const failed = db.ensureEpisode(anime.id, '3');
        db.markFailed(failed.id, 'error', { code: 'NETWORK', raw: 'boom' });
        db.markAudioChecked(checked, '/lib/Naruto/1.mp4', true);

        expect(
            db.episodesToCheckAudio().map((episode) => {
                return episode.id;
            })
        ).toEqual([second, other]);
    });

    it('keeps what was found when the episode is pointed to its file in a new place', () => {
        const db = makeDb();
        const id = downloaded(db);
        db.markAudioChecked(id, '/lib/Naruto/1.mp4', false);

        db.markDone(id, '/moved/Naruto/1.mp4', 100);

        expect(db.getEpisode(id)).toMatchObject({ filePath: '/moved/Naruto/1.mp4', noAudio: true });
    });

    it('forgets what was found when the episode is queued to be downloaded again, so the new video is looked at', () => {
        const db = makeDb();
        const id = downloaded(db);
        db.markAudioChecked(id, '/lib/Naruto/1.mp4', false);

        db.markForRedownload(id);
        db.markDone(id, '/lib/Naruto/1.mp4', 200);

        expect(db.getEpisode(id)).toMatchObject({ status: 'done', sizeBytes: 200, noAudio: false });
        expect(db.episodesToCheckAudio()).toMatchObject([{ id }]);
    });
});

describe('AnimeDb migration 13: audio of an episode', () => {
    function episodeColumns(path: string): string[] {
        const raw = new DatabaseSync(path, { readOnly: true });
        const names = (raw.prepare('PRAGMA table_info(episode)').all() as Array<{ name: string }>).map((column) => {
            return column.name;
        });
        raw.close();
        return names;
    }

    function previousVersionWith(path: string): void {
        const first = new AnimeDb(path, () => {
            return NOW;
        });
        const anime = first.upsertAnime(NARUTO);
        first.markDone(first.ensureEpisode(anime.id, '1').id, '/lib/Naruto/1.mp4', 100);
        first.markDone(first.ensureEpisode(anime.id, '2').id, '/lib/Naruto/2.mp4', 200);
        first.close();
        const raw = new DatabaseSync(path);
        raw.exec('DROP INDEX IF EXISTS anime_airing_finished_at; ALTER TABLE anime DROP COLUMN airing_finished_at; DROP INDEX episode_volume; ALTER TABLE episode DROP COLUMN relative_path; ALTER TABLE episode DROP COLUMN volume_id; DROP TABLE episode_auto_retry; ALTER TABLE anime_history DROP COLUMN source_provider; ALTER TABLE episode DROP COLUMN no_audio; PRAGMA user_version = 12;');
        raw.close();
    }

    it('has the column in a new database', () => {
        const path = join(makeTempDir(), 'anime.db');
        new AnimeDb(path).close();
        expect(episodeColumns(path)).toContain('no_audio');
    });

    it('adds the column to the database of the previous version, keeping every episode, and does not guess about any audio', () => {
        const path = join(makeTempDir(), 'anime.db');
        previousVersionWith(path);
        expect(episodeColumns(path)).not.toContain('no_audio');

        const db = new AnimeDb(path);

        expect(db.schemaVersion).toBe(18);
        expect(episodeColumns(path).filter((name) => { return name === 'no_audio'; })).toHaveLength(1);
        expect(
            db.list()[0]?.episodes.map((episode) => {
                return [episode.number, episode.status, episode.filePath, episode.sizeBytes, episode.noAudio];
            })
        ).toEqual([
            ['1', 'done', '/lib/Naruto/1.mp4', 100, false],
            ['2', 'done', '/lib/Naruto/2.mp4', 200, false]
        ]);
        expect(
            db.episodesToCheckAudio().map((episode) => {
                return episode.number;
            })
        ).toEqual(['1', '2']);
        db.close();
    });

    it('does not migrate again when the upgraded database is opened once more, and keeps what the check found', () => {
        const path = join(makeTempDir(), 'anime.db');
        previousVersionWith(path);
        const first = new AnimeDb(path);
        first.markAudioChecked(1, '/lib/Naruto/1.mp4', false);
        first.close();

        const second = new AnimeDb(path);

        expect(second.schemaVersion).toBe(18);
        expect(second.getEpisode(1)).toMatchObject({ noAudio: true });
        expect(second.getEpisode(2)).toMatchObject({ noAudio: false });
        expect(second.episodesToCheckAudio().map((episode) => {
            return episode.id;
        })).toEqual([2]);
        second.close();
    });
});

describe('AnimeDb migration 14: provider invalidation across provider switches', () => {
    it('resets search_index to 0 on anime and history from another or unknown provider while preserving entries from the current provider', () => {
        const db = makeDb();
        const oldAnime = db.upsertAnime({ title: 'Old Show', query: 'old show', searchIndex: 3, sourceId: 'old-show-1', sourceProvider: 'hianime.at' });
        const legacyAnime = db.upsertAnime({ title: 'Legacy Show', query: 'legacy show', searchIndex: 2 });
        const currentAnime = db.upsertAnime({ title: 'Current Show', query: 'current show', searchIndex: 5, sourceId: '120377:abc:42310', sourceProvider: 'miruro.cx' });

        db.recordHistory({ title: 'Old History', query: 'old history', index: 4, episode: '1' }, 'hianime.at');
        db.recordHistory({ title: 'Legacy History', query: 'legacy history', index: 2, episode: null });
        db.recordHistory({ title: 'Current History', query: 'current history', index: 7, episode: '3' }, 'miruro.cx');

        db.invalidateOtherProvider('miruro.cx');

        expect(db.getAnime(oldAnime.id)).toMatchObject({ searchIndex: 0, sourceId: 'old-show-1' });
        expect(db.getAnime(legacyAnime.id)).toMatchObject({ searchIndex: 0 });
        expect(db.getAnime(currentAnime.id)).toMatchObject({ searchIndex: 5, sourceId: '120377:abc:42310' });

        const historyByTitle = new Map(
            db.listHistory().map((entry) => {
                return [entry.title, entry.searchIndex];
            })
        );
        expect(historyByTitle.get('Old History')).toBe(0);
        expect(historyByTitle.get('Legacy History')).toBe(0);
        expect(historyByTitle.get('Current History')).toBe(7);

        const relinked = db.upsertAnime({ title: 'Old Show', query: 'old show', searchIndex: 1, sourceId: '999:miruro:888', sourceProvider: 'miruro.cx' });
        expect(relinked.id).toBe(oldAnime.id);
        expect(relinked.searchIndex).toBe(1);
        expect(relinked.sourceId).toBe('999:miruro:888');

        const relinkedLegacy = db.upsertAnime({ title: 'Legacy Show', query: 'legacy show', searchIndex: 4, sourceId: '111:miruro:222', sourceProvider: 'miruro.cx' });
        expect(relinkedLegacy.id).toBe(legacyAnime.id);
        expect(relinkedLegacy.searchIndex).toBe(4);
        expect(relinkedLegacy.sourceId).toBe('111:miruro:222');
        expect(db.list()).toHaveLength(3);
    });

    it('relinks an invalidated row with a legacy source_id and NULL source_provider without duplicating', () => {
        const db = makeDb();
        const legacyWithId = db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 3, sourceId: 'naruto-677', sourceProvider: null });
        db.invalidateOtherProvider('miruro.cx');
        expect(db.getAnime(legacyWithId.id)?.searchIndex).toBe(0);
        expect(db.findAnime('Naruto', '20:miruro:20', 'miruro.cx')?.id).toBe(legacyWithId.id);

        const relinked = db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 1, sourceId: '20:miruro:20', sourceProvider: 'miruro.cx' });
        expect(relinked.id).toBe(legacyWithId.id);
        expect(relinked.title).toBe('Naruto');
        expect(relinked.sourceId).toBe('20:miruro:20');
        expect(relinked.searchIndex).toBe(1);
        expect(db.list()).toHaveLength(1);
    });

    it('persists sourceProvider on upsertAnime without sourceId and on updateSourceIdentity with null sourceId', () => {
        const path = join(makeTempDir(), 'anime.db');
        const db = new AnimeDb(path, () => {
            return NOW;
        });
        const created = db.upsertAnime({ title: 'No Id Show', query: 'no id', searchIndex: 2, sourceProvider: 'miruro.cx' });
        db.invalidateOtherProvider('miruro.cx');
        expect(db.getAnime(created.id)?.searchIndex).toBe(2);

        const older = db.upsertAnime({ title: 'Legacy No Id', query: 'legacy', searchIndex: 1 });
        db.updateSourceIdentity(older.id, null, 'miruro.cx');
        db.invalidateOtherProvider('miruro.cx');
        expect(db.getAnime(older.id)?.searchIndex).toBe(1);
        db.close();
    });

    it('upgrades schema v13 to v14 adding anime_history.source_provider and updates it via recordHistory', () => {
        const path = join(makeTempDir(), 'v13.db');
        new AnimeDb(path).close();
        const raw = new DatabaseSync(path);
        raw.exec('DROP INDEX IF EXISTS anime_airing_finished_at; ALTER TABLE anime DROP COLUMN airing_finished_at; DROP INDEX episode_volume; ALTER TABLE episode DROP COLUMN relative_path; ALTER TABLE episode DROP COLUMN volume_id; DROP TABLE episode_auto_retry; ALTER TABLE anime_history DROP COLUMN source_provider; PRAGMA user_version = 13;');
        raw.prepare('INSERT INTO anime_history (title, query, search_index, audio, episode, opened_at, watched_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run('Naruto', 'naruto', 3, 'sub', '1', 100, 100);
        raw.close();

        const db = new AnimeDb(path, () => {
            return NOW;
        });
        expect(db.schemaVersion).toBe(18);
        db.invalidateOtherProvider('miruro.cx');
        expect(db.listHistory()[0]?.searchIndex).toBe(0);

        db.recordHistory({ title: 'Naruto', query: 'naruto', index: 2, episode: '2' }, 'miruro.cx');
        db.invalidateOtherProvider('miruro.cx');
        expect(db.listHistory()[0]?.searchIndex).toBe(2);
        db.close();
    });
});

describe('AnimeDb with a dubbed anime kept by an earlier version of the app', () => {
    function withLegacy(rows: Array<{ title: string; audio: 'sub' | 'dub'; sourceId?: string; searchIndex?: number }>, history: Array<{ title: string; audio: 'sub' | 'dub'; episode: string | null }> = []) {
        const path = join(makeTempDir(), 'anime.db');
        new AnimeDb(path).close();
        const raw = new DatabaseSync(path);
        rows.forEach((row) => {
            raw.prepare('INSERT INTO anime (title, query, search_index, audio, created_at, source_id, source_provider) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
                row.title,
                row.title.toLowerCase(),
                row.searchIndex ?? 1,
                row.audio,
                1,
                row.sourceId ?? null,
                row.sourceId === undefined ? null : 'hianime.at'
            );
        });
        history.forEach((entry, position) => {
            raw.prepare('INSERT INTO anime_history (title, query, search_index, audio, episode, opened_at, watched_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(entry.title, entry.title.toLowerCase(), 1, entry.audio, entry.episode, position + 1, position + 1);
        });
        raw.close();
        return { path, db: new AnimeDb(path, () => {
            return NOW;
        }) };
    }

    function audios(path: string): Array<Record<string, unknown>> {
        const raw = new DatabaseSync(path);
        const rows = raw.prepare('SELECT id, title, audio FROM anime ORDER BY id').all();
        raw.close();
        return rows;
    }

    it('adds the episodes of a title to the dubbed anime that has it, instead of a second anime of the same title', () => {
        const { db, path } = withLegacy([{ title: 'Naruto', audio: 'dub' }]);
        const anime = db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 4 });
        expect(anime).toMatchObject({ id: 1, title: 'Naruto', searchIndex: 4 });
        expect(audios(path)).toEqual([{ id: 1, title: 'Naruto', audio: 'dub' }]);
        db.close();
    });

    it('finds the dubbed anime by its id, and gives a new anime of the same title another one only for another id', () => {
        const { db, path } = withLegacy([{ title: 'Naruto', audio: 'dub', sourceId: 'naruto-12' }]);
        expect(db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 2, sourceId: 'naruto-12', sourceProvider: 'hianime.at' })).toMatchObject({ id: 1, searchIndex: 2 });
        expect(db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 3, sourceId: 'naruto-99', sourceProvider: 'hianime.at' })).toMatchObject({ id: 2, title: 'Naruto (99)' });
        expect(audios(path)).toEqual([
            { id: 1, title: 'Naruto', audio: 'dub' },
            { id: 2, title: 'Naruto (99)', audio: 'sub' }
        ]);
        db.close();
    });

    it('finds the dubbed anime by its title, and the subtitled one first when the title has both', () => {
        const only = withLegacy([{ title: 'Naruto', audio: 'dub' }]);
        expect(only.db.findAnime('Naruto')).toMatchObject({ id: 1 });
        expect(only.db.findAnime('Naruto', 'naruto-1')).toMatchObject({ id: 1 });
        only.db.close();
        const both = withLegacy([{ title: 'Naruto', audio: 'dub' }, { title: 'Naruto', audio: 'sub' }]);
        expect(both.db.findAnime('Naruto')).toMatchObject({ id: 2 });
        expect(both.db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 5 })).toMatchObject({ id: 2, searchIndex: 5 });
        both.db.close();
    });

    it('lists the subtitled anime of a title before the dubbed one, which is how the screen finds an anime by its title', () => {
        const { db } = withLegacy([{ title: 'Naruto', audio: 'dub' }, { title: 'Bleach', audio: 'sub' }, { title: 'Naruto', audio: 'sub' }]);
        expect(db.list().map((anime) => {
            return anime.id;
        })).toEqual([2, 3, 1]);
        db.close();
    });

    it('imports a title into the dubbed anime that has it', () => {
        const { db, path } = withLegacy([{ title: 'Naruto', audio: 'dub', searchIndex: 0 }]);
        expect(db.importAnime({ title: 'Naruto', query: 'naruto', searchIndex: 6 })).toMatchObject({ id: 1, searchIndex: 6 });
        expect(db.importAnime({ title: 'Naruto', query: 'other', searchIndex: 7 })).toMatchObject({ id: 1, query: 'naruto', searchIndex: 6 });
        expect(audios(path)).toHaveLength(1);
        db.close();
    });

    it('counts the season a dubbed anime has in a series as taken', () => {
        const { db } = withLegacy([{ title: 'Frieren', audio: 'dub' }, { title: 'Frieren 2', audio: 'sub' }]);
        expect(db.setSeries(1, 'Frieren', 1)).toBe(true);
        expect(db.seasonTaken('Frieren', 1, 2)).toBe(true);
        expect(db.setSeries(2, 'Frieren', 1)).toBe(false);
        expect(db.seasonsOfSeries('frieren')).toEqual([1]);
        expect(db.firstFreeSeason('Frieren')).toBe(2);
        db.close();
    });

    it('moves the entry of the history of a dubbed anime to the top, and keeps one entry for the title', () => {
        const { db } = withLegacy([], [{ title: 'Naruto', audio: 'dub', episode: '3' }]);
        db.recordHistory({ title: 'Naruto', query: 'naruto', index: 2, episode: '4' });
        expect(db.listHistory()).toEqual([{ id: 1, title: 'Naruto', query: 'naruto', searchIndex: 2, episode: '4', openedAt: NOW, watchedAt: NOW }]);
        db.close();
    });

    it('joins into one the entries a title had in both audios, keeping the subtitled one', () => {
        const { db } = withLegacy([], [{ title: 'Naruto', audio: 'dub', episode: '3' }, { title: 'Naruto', audio: 'sub', episode: '1' }, { title: 'Bleach', audio: 'dub', episode: null }]);
        db.recordHistory({ title: 'Naruto', query: 'naruto', index: 2, episode: null });
        expect(db.listHistory().map((entry) => {
            return [entry.id, entry.title, entry.episode];
        })).toEqual([
            [2, 'Naruto', '1'],
            [3, 'Bleach', null]
        ]);
        db.close();
    });

    it('does not give back to be deleted a file another anime still points at', () => {
        const { db } = withLegacy([{ title: 'Naruto', audio: 'dub' }, { title: 'Naruto', audio: 'sub' }]);
        const legacy = db.ensureEpisode(1, '1');
        const twin = db.ensureEpisode(2, '1');
        const own = db.ensureEpisode(2, '2');
        db.markDone(legacy.id, '/lib/Naruto/Episode 1/Naruto Episode 1.mp4', 10);
        db.markDone(twin.id, '/lib/Naruto/Episode 1/Naruto Episode 1.mp4', 10);
        db.markDone(own.id, '/lib/Naruto/Episode 2/Naruto Episode 2.mp4', 10);
        expect(db.removeAnime(2)).toEqual(['/lib/Naruto/Episode 2/Naruto Episode 2.mp4']);
        expect(db.removeAnime(1)).toEqual(['/lib/Naruto/Episode 1/Naruto Episode 1.mp4']);
        db.close();
    });

    it('does not give back the file of an episode another episode still points at', () => {
        const { db } = withLegacy([{ title: 'Naruto', audio: 'dub' }, { title: 'Naruto', audio: 'sub' }]);
        const legacy = db.ensureEpisode(1, '1');
        const twin = db.ensureEpisode(2, '1');
        db.markDone(legacy.id, '/lib/Naruto Episode 1.mp4', 10);
        db.markDone(twin.id, '/lib/Naruto Episode 1.mp4', 10);
        expect(db.removeEpisode(twin.id)).toBeNull();
        expect(db.removeEpisode(legacy.id)).toBe('/lib/Naruto Episode 1.mp4');
        db.close();
    });

    it('preserves existing sourceProvider when updateSourceIdentity is called with null and avoids conflicts', () => {
        const path = join(makeTempDir(), 'anime.db');
        const db = new AnimeDb(path, () => {
            return NOW;
        });
        const first = db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 1, sourceId: 'old-id', sourceProvider: 'provider-a' });
        const second = db.upsertAnime({ title: 'Bleach', query: 'bleach', searchIndex: 2, sourceId: 'taken-id', sourceProvider: 'provider-a' });

        db.updateSourceIdentity(first.id, 'new-id', null);
        db.updateSourceIdentity(first.id, 'taken-id', 'provider-a');
        db.close();

        const raw = new DatabaseSync(path, { readOnly: true });
        const rows = raw.prepare('SELECT id, source_id, source_provider FROM anime ORDER BY id').all();
        raw.close();
        expect(rows).toEqual([
            { id: first.id, source_id: 'new-id', source_provider: 'provider-a' },
            { id: second.id, source_id: 'taken-id', source_provider: 'provider-a' }
        ]);
    });
});

describe('AnimeDb.updateSourceIdentity when the source changes', () => {
    it('forgets the id of the old source when the new one gives none', () => {
        const db = new AnimeDb(':memory:');
        const anime = db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 1, sourceId: 'naruto-1', sourceProvider: 'hianime.at' });
        expect(db.updateSourceIdentity(anime.id, null, 'miruro.cx')).toBe(true);
        expect(db.getAnime(anime.id)?.sourceId).toBeNull();
        db.close();
    });

    it('says no, and changes nothing, when another anime of the library has the id', () => {
        const db = new AnimeDb(':memory:');
        db.upsertAnime({ title: 'Frieren', query: 'frieren', searchIndex: 1, sourceId: '1:a:1', sourceProvider: 'miruro.cx' });
        const second = db.upsertAnime({ title: 'Frieren Season 2', query: 'frieren', searchIndex: 2, sourceId: 'old-2', sourceProvider: 'hianime.at' });
        expect(db.updateSourceIdentity(second.id, '1:a:1', 'miruro.cx')).toBe(false);
        expect(db.getAnime(second.id)?.sourceId).toBe('old-2');
        db.close();
    });
});

describe('AnimeDb.importAnime after the source changed twice', () => {
    it('lets the place it brings be reset, since it can come from another source', () => {
        const db = makeDb();
        const anime = db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 1, sourceId: '20:a:20', sourceProvider: 'miruro.cx' });
        db.invalidateOtherProvider('other.example');
        db.importAnime({ title: 'Naruto', query: 'naruto', searchIndex: 7 });
        db.invalidateOtherProvider('miruro.cx');
        expect(db.getAnime(anime.id)?.searchIndex).toBe(0);
    });
});

describe('AnimeDb auto-retry persistence', () => {
    it('tracks, schedules, clears, prunes and cascades auto-retry rows for failed episodes', () => {
        const db = makeDb();
        const firstAnime = db.upsertAnime(NARUTO);
        const secondAnime = db.upsertAnime({ title: 'Bleach', query: 'bleach', searchIndex: 2 });
        const first = db.ensureEpisode(firstAnime.id, '1');
        const second = db.ensureEpisode(firstAnime.id, '2');
        const third = db.ensureEpisode(firstAnime.id, '3');
        const fourth = db.ensureEpisode(firstAnime.id, '4');
        const fifth = db.ensureEpisode(secondAnime.id, '10');

        expect(db.getAutoRetry(first.id)).toBeNull();

        [first, second, third, fourth, fifth].forEach((episode) => {
            db.enableAutoRetry(episode.id);
        });
        expect(db.getAutoRetry(first.id)).toEqual({ episodeId: first.id, attempts: 0, nextRetryAt: null });

        db.scheduleAutoRetry(first.id, 1, NOW + 3_600_000);
        expect(db.getAutoRetry(first.id)).toEqual({ episodeId: first.id, attempts: 1, nextRetryAt: NOW + 3_600_000 });

        db.clearAutoRetrySchedule(first.id);
        expect(db.getAutoRetry(first.id)).toEqual({ episodeId: first.id, attempts: 1, nextRetryAt: null });

        db.enableAutoRetry(first.id);
        expect(db.getAutoRetry(first.id)).toEqual({ episodeId: first.id, attempts: 0, nextRetryAt: null });

        db.scheduleAutoRetry(first.id, 2, NOW + 7_200_000);
        db.markFailed(first.id, 'error', { code: 'NETWORK', raw: 'timeout' });
        db.markDone(second.id, '/lib/Naruto/2.mp4', 100);
        db.markFailed(third.id, 'cancelled', null);
        db.markPaused(fourth.id);
        db.markFailed(fifth.id, 'error', { code: 'NO_SOURCES', raw: 'none' });

        expect(db.autoRetryEpisodes()).toEqual([
            {
                episode: {
                    id: first.id,
                    animeId: firstAnime.id,
                    number: '1',
                    status: 'error',
                    filePath: null,
                    sizeBytes: null,
                    error: { code: 'NETWORK', raw: 'timeout' },
                    positionSeconds: 0,
                    durationSeconds: 0,
                    watched: false,
                    downloadedAt: null,
                    addedAt: null,
                    fileMissing: false,
                    noAudio: false
                },
                retry: { episodeId: first.id, attempts: 2, nextRetryAt: NOW + 7_200_000 }
            },
            {
                episode: {
                    id: fifth.id,
                    animeId: secondAnime.id,
                    number: '10',
                    status: 'error',
                    filePath: null,
                    sizeBytes: null,
                    error: { code: 'NO_SOURCES', raw: 'none' },
                    positionSeconds: 0,
                    durationSeconds: 0,
                    watched: false,
                    downloadedAt: null,
                    addedAt: null,
                    fileMissing: false,
                    noAudio: false
                },
                retry: { episodeId: fifth.id, attempts: 0, nextRetryAt: null }
            }
        ]);

        db.pruneFinishedAutoRetries();
        expect(db.getAutoRetry(first.id)).toEqual({ episodeId: first.id, attempts: 2, nextRetryAt: NOW + 7_200_000 });
        expect(db.getAutoRetry(second.id)).toBeNull();
        expect(db.getAutoRetry(third.id)).toBeNull();
        expect(db.getAutoRetry(fourth.id)).toEqual({ episodeId: fourth.id, attempts: 0, nextRetryAt: null });

        db.removeAutoRetry(first.id);
        expect(db.getAutoRetry(first.id)).toBeNull();

        db.enableAutoRetry(first.id);
        db.removeEpisode(first.id);
        expect(db.getAutoRetry(first.id)).toBeNull();

        db.removeAnime(secondAnime.id);
        expect(db.getAutoRetry(fifth.id)).toBeNull();
    });

    it('upgrades schema v14 to v15 adding episode_auto_retry, keeping existing episodes and not migrating again', () => {
        const path = join(makeTempDir(), 'v14.db');
        const initial = new AnimeDb(path, () => {
            return NOW;
        });
        const anime = initial.upsertAnime(NARUTO);
        const episode = initial.ensureEpisode(anime.id, '24');
        initial.markFailed(episode.id, 'error', { code: 'NETWORK', raw: 'offline' });
        initial.close();

        const raw = new DatabaseSync(path);
        raw.exec('DROP INDEX IF EXISTS anime_airing_finished_at; ALTER TABLE anime DROP COLUMN airing_finished_at; DROP INDEX episode_volume; ALTER TABLE episode DROP COLUMN relative_path; ALTER TABLE episode DROP COLUMN volume_id; DROP TABLE episode_auto_retry; PRAGMA user_version = 14;');
        raw.close();

        const upgraded = new AnimeDb(path, () => {
            return NOW;
        });
        expect(upgraded.schemaVersion).toBe(18);
        const inspect = new DatabaseSync(path);
        const columns = (inspect.prepare('PRAGMA table_info(episode_auto_retry)').all() as Array<{ name: string }>).map((column) => {
            return column.name;
        });
        inspect.close();
        expect(columns).toEqual(['episode_id', 'attempts', 'next_retry_at']);
        expect(upgraded.getEpisode(episode.id)).toEqual({
            id: episode.id,
            animeId: anime.id,
            number: '24',
            status: 'error',
            filePath: null,
            sizeBytes: null,
            error: { code: 'NETWORK', raw: 'offline' },
            positionSeconds: 0,
            durationSeconds: 0,
            watched: false,
            downloadedAt: null,
            addedAt: null,
            fileMissing: false,
            noAudio: false
        });
        upgraded.enableAutoRetry(episode.id);
        upgraded.scheduleAutoRetry(episode.id, 1, NOW + 3_600_000);
        expect(upgraded.autoRetryEpisodes()).toEqual([
            {
                episode: upgraded.getEpisode(episode.id),
                retry: { episodeId: episode.id, attempts: 1, nextRetryAt: NOW + 3_600_000 }
            }
        ]);
        upgraded.close();

        const reopened = new AnimeDb(path);
        expect(reopened.schemaVersion).toBe(18);
        expect(reopened.getAutoRetry(episode.id)).toEqual({ episodeId: episode.id, attempts: 1, nextRetryAt: NOW + 3_600_000 });
        reopened.close();
    });
});

describe('AnimeDb migration 18: airing_finished_at', () => {
    it('upgrades schema v17 to v18 adding airing_finished_at and its partial index without disturbing existing finished rows', () => {
        const path = join(makeTempDir(), 'v17.db');
        const initial = new AnimeDb(path, () => {
            return NOW;
        });
        const finished = initial.upsertAnime({ title: 'Ended Show', query: 'ended', searchIndex: 1 });
        const ongoing = initial.upsertAnime({ title: 'Airing Show', query: 'airing', searchIndex: 2 });
        initial.saveAiring(finished.id, 10, 'finished');
        initial.saveAiring(ongoing.id, 11, 'ongoing');
        initial.close();

        const raw = new DatabaseSync(path);
        raw.exec('DROP INDEX IF EXISTS anime_airing_finished_at; ALTER TABLE anime DROP COLUMN airing_finished_at; PRAGMA user_version = 17;');
        raw.close();

        const upgraded = new AnimeDb(path, () => {
            return NOW + 5000;
        });
        expect(upgraded.schemaVersion).toBe(18);
        expect(upgraded.airingFinishedTimes()).toEqual(new Map());
        expect(upgraded.getAnime(finished.id)?.airing).toEqual({ status: 'finished', override: null, complete: true });
        expect(upgraded.getAnime(ongoing.id)?.airing).toEqual({ status: 'ongoing', override: null, complete: false });
        expect(upgraded.airingStates()).toEqual([
            { id: finished.id, title: 'Ended Show', anilistId: 10, status: 'finished', checkedAt: NOW },
            { id: ongoing.id, title: 'Airing Show', anilistId: 11, status: 'ongoing', checkedAt: NOW }
        ]);

        upgraded.saveAiring(finished.id, 10, 'finished');
        expect(upgraded.airingFinishedTimes()).toEqual(new Map());

        upgraded.saveAiring(ongoing.id, 11, 'finished');
        expect(upgraded.airingFinishedTimes()).toEqual(new Map([[ongoing.id, NOW + 5000]]));
        upgraded.close();

        const fresh = join(makeTempDir(), 'fresh.db');
        new AnimeDb(fresh).close();
        expect(schemaOf(path)).toEqual(schemaOf(fresh));

        const reopened = new AnimeDb(path, () => {
            return NOW + 10_000;
        });
        expect(reopened.schemaVersion).toBe(18);
        expect(reopened.airingFinishedTimes()).toEqual(new Map([[ongoing.id, NOW + 5000]]));
        reopened.close();
    });
});

describe('AnimeDb nested transactions and batch lookups', () => {
    it('supports nested transactions and rolls back only on outer failure', () => {
        const db = makeDb();
        const anime = db.upsertAnime({ title: 'Nested', query: 'nested', searchIndex: 1 });
        const returned = db.transaction(() => {
            db.registerEpisodes(anime.id, ['1', '2']);
            return db.transaction(() => {
                db.registerEpisodes(anime.id, ['3']);
                return 42;
            });
        });
        expect(returned).toBe(42);
        expect(
            db.getLibraryAnime(anime.id)?.episodes.map((episode) => {
                return episode.number;
            })
        ).toEqual(['1', '2', '3']);

        expect(() => {
            db.transaction(() => {
                db.registerEpisodes(anime.id, ['4']);
                throw new Error('rollback');
            });
        }).toThrow('rollback');
        expect(
            db.getLibraryAnime(anime.id)?.episodes.map((episode) => {
                return episode.number;
            })
        ).toEqual(['1', '2', '3']);

        db.transaction(() => {
            db.registerEpisodes(anime.id, ['5']);
        });
        expect(
            db.getLibraryAnime(anime.id)?.episodes.map((episode) => {
                return episode.number;
            })
        ).toEqual(['1', '2', '3', '5']);
    });

    it('returns episode locations per anime and batches list()', () => {
        const db = makeDb();
        expect(db.list()).toEqual([]);
        const first = db.upsertAnime({ title: 'Alpha', query: 'alpha', searchIndex: 1 });
        const second = db.upsertAnime({ title: 'Beta', query: 'beta', searchIndex: 2 });
        const ep2 = db.ensureEpisode(first.id, '2');
        const ep1 = db.ensureEpisode(first.id, '1');
        const epOther = db.ensureEpisode(second.id, '1');
        db.markDone(ep1.id, '/a/1.mp4', 100, { volumeId: 'primary', relativePath: 'a/1.mp4' });
        db.markDone(epOther.id, '/b/1.mp4', 200, { volumeId: 'primary', relativePath: 'b/1.mp4' });

        expect(db.episodeLocationsOfAnime(first.id)).toEqual([
            { episodeId: ep1.id, animeId: first.id, volumeId: 'primary', relativePath: 'a/1.mp4', filePath: '/a/1.mp4', sizeBytes: 100 }
        ]);
        expect(db.list()).toEqual([
            { ...db.getAnime(first.id)!, episodes: [db.getEpisode(ep1.id)!, db.getEpisode(ep2.id)!] },
            { ...db.getAnime(second.id)!, episodes: [db.getEpisode(epOther.id)!] }
        ]);
    });
});
