import { existsSync, statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import type { MangaChapter, MangaDetails, MangaSummary } from '@shared/manga';
import { INTERRUPTED_MESSAGE, MAX_READING_KEPT, MAX_UPDATES_KEPT, MangaDb } from '@main/services/manga/mangaDb';
import { cleanTempDirs, makeTempDir } from '../../../helpers/tempDir';

const MANGA: MangaSummary = { remoteId: 7, sourceId: '123', title: 'One Piece', thumbnailUrl: 'http://127.0.0.1:1/t.jpg' };

function chapter(remoteId: number, overrides: Partial<MangaChapter> = {}): MangaChapter {
    return { remoteId, name: `Chapter ${remoteId}`, number: remoteId, dateUploaded: 1700000000000, scanlator: null, sourceOrder: remoteId, ...overrides };
}

function setup() {
    const db = new MangaDb(':memory:', () => {
        return 5000;
    });
    return { db, manga: db.upsertManga(MANGA) };
}

afterEach(() => {
    cleanTempDirs();
});

describe('MangaDb schema', () => {
    it('writes through the WAL journal, flushing the disk only when the journal is copied into the file', () => {
        const path = join(makeTempDir(), 'manga.db');
        const db = new MangaDb(path);
        db.close();
        const raw = new DatabaseSync(path);
        expect(raw.prepare('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'wal' });
        raw.close();
        const again = new MangaDb(path);
        const check = new DatabaseSync(path);
        expect(check.prepare('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'wal' });
        check.close();
        again.close();
    });

    it('copies the journal into the file and empties it on a checkpoint, and keeps working after it', () => {
        const path = join(makeTempDir(), 'manga.db');
        const db = new MangaDb(path);
        const saved = db.upsertManga(MANGA);
        expect(statSync(`${path}-wal`).size).toBeGreaterThan(0);
        db.checkpoint();
        expect(statSync(`${path}-wal`).size).toBe(0);
        const other = db.upsertManga({ ...MANGA, remoteId: 8, title: 'Bleach' });
        expect(db.getManga(saved.id)).toEqual(saved);
        expect(db.getManga(other.id)?.title).toBe('Bleach');
        db.close();
    });

    it('finds the chapter that has a place through an index of the chapters being made', () => {
        const path = join(makeTempDir(), 'manga.db');
        new MangaDb(path).close();
        const raw = new DatabaseSync(path);
        expect(raw.prepare(`SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'chapter_output_path'`).get()).toEqual({
            sql: 'CREATE INDEX chapter_output_path ON chapter (output_path) WHERE output_path IS NOT NULL'
        });
        const plan = raw.prepare('EXPLAIN QUERY PLAN SELECT 1 AS claimed FROM chapter WHERE output_path = ? AND id != ? LIMIT 1').all('/a.cbz', 1);
        expect(plan.map((step) => {
            return step.detail;
        })).toEqual(['SEARCH chapter USING COVERING INDEX chapter_output_path (output_path=?)']);
        raw.close();
    });

    it('adds the index of the places to a library of the previous version, keeping its chapters', () => {
        const path = join(makeTempDir(), 'manga.db');
        const before = new MangaDb(path);
        const manga = before.upsertManga(MANGA);
        const id = before.ensureChapter(manga.id, chapter(1)).id;
        before.markDownloading(id, '/library/One Piece/Chapter 1.cbz');
        before.close();
        const old = new DatabaseSync(path);
        old.exec('DROP INDEX manga_group_member_manga; DROP INDEX chapter_volume; ALTER TABLE chapter DROP COLUMN relative_path; ALTER TABLE chapter DROP COLUMN volume_id; DROP TABLE chapter_auto_retry; DROP INDEX chapter_output_path; PRAGMA user_version = 10;');
        old.close();
        const db = new MangaDb(path);
        expect(db.schemaVersion).toBe(15);
        expect(db.isOutputPathClaimed('/library/One Piece/Chapter 1.cbz', id + 1)).toBe(true);
        expect(db.isOutputPathClaimed('/library/One Piece/Chapter 1.cbz', id)).toBe(false);
        expect(db.isOutputPathClaimed('/library/One Piece/Chapter 2.cbz', id + 1)).toBe(false);
        db.close();
    });

    it('applies the migrations and remembers the version', () => {
        expect(new MangaDb(':memory:').schemaVersion).toBe(15);
    });

    it('keeps the library in a file and reads it again', () => {
        const path = join(makeTempDir(), 'sub', 'manga.db');
        const first = new MangaDb(path);
        const saved = first.upsertManga(MANGA);
        first.close();
        expect(existsSync(path)).toBe(true);
        const second = new MangaDb(path);
        expect(second.schemaVersion).toBe(15);
        expect(second.getManga(saved.id)).toEqual(saved);
        second.close();
    });
});

describe('MangaDb mangas', () => {
    it('adds a manga to the library', () => {
        const { manga } = setup();
        expect(manga).toEqual({
            id: 1,
            sourceId: '123',
            remoteId: 7,
            title: 'One Piece',
            thumbnailUrl: 'http://127.0.0.1:1/t.jpg',
            url: null,
            author: null,
            artist: null,
            description: null,
            genres: [],
            status: 'unknown',
            createdAt: 5000,
            series: null,
            season: null,
            seasonName: null
        });
    });

    it('is the same entry when the same manga of the same source is added again, with its title and cover refreshed', () => {
        const { db, manga } = setup();
        const again = db.upsertManga({ ...MANGA, title: 'One Piece (new)', thumbnailUrl: null });
        expect(again).toEqual({ ...manga, title: 'One Piece (new)', thumbnailUrl: null });
        expect(db.list()).toHaveLength(1);
    });

    it('keeps the same number of two sources apart', () => {
        const { db } = setup();
        const other = db.upsertManga({ ...MANGA, sourceId: '999' });
        expect(other.id).toBe(2);
        expect(db.list()).toHaveLength(2);
    });

    it('keeps what the source says about a manga, and keeps it when the manga is added again', () => {
        const { db, manga } = setup();
        db.saveDetails(manga.id, { url: 'https://dex.example/one-piece', author: 'Oda', artist: 'Oda E.', description: 'Pirates', genres: ['Action', 'Adventure'], status: 'ongoing' });
        const expected = { url: 'https://dex.example/one-piece', author: 'Oda', artist: 'Oda E.', description: 'Pirates', genres: ['Action', 'Adventure'], status: 'ongoing' };
        expect(db.getManga(manga.id)).toMatchObject(expected);
        expect(db.upsertManga({ ...MANGA, title: 'One Piece 2' })).toMatchObject({ ...expected, title: 'One Piece 2' });
    });

    it('reads damaged details as empty', () => {
        const { db, manga } = setup();
        const raw = db as unknown as { run: (sql: string, ...params: unknown[]) => void };
        raw.run("UPDATE manga SET genres = 'not json', status = 'weird' WHERE id = ?", manga.id);
        expect(db.getManga(manga.id)).toMatchObject({ genres: [], status: 'unknown' });
        raw.run("UPDATE manga SET genres = '{\"a\":1}' WHERE id = ?", manga.id);
        expect(db.getManga(manga.id)?.genres).toEqual([]);
        raw.run("UPDATE manga SET genres = '[\"x\", 5, \"y\"]' WHERE id = ?", manga.id);
        expect(db.getManga(manga.id)?.genres).toEqual(['x', 'y']);
    });

    it('finds a manga by id and by source', () => {
        const { db, manga } = setup();
        expect(db.getManga(manga.id)).toEqual(manga);
        expect(db.findManga('123', 7)).toEqual(manga);
        expect(db.getManga(99)).toBeNull();
        expect(db.findManga('123', 8)).toBeNull();
        expect(db.findManga('other', 7)).toBeNull();
    });

    it('lists the library by title, ignoring case', () => {
        const { db } = setup();
        db.upsertManga({ ...MANGA, remoteId: 8, title: 'bleach' });
        db.upsertManga({ ...MANGA, remoteId: 9, title: 'Akira' });
        expect(db.list().map((manga) => {
            return manga.title;
        })).toEqual(['Akira', 'bleach', 'One Piece']);
    });

    it('gives a manga with its chapters, and null for one that is not there', () => {
        const { db, manga } = setup();
        db.registerChapters(manga.id, [chapter(1)]);
        expect(db.getLibraryManga(manga.id)).toMatchObject({ id: manga.id, title: 'One Piece', chapters: [{ remoteId: 1 }] });
        expect(db.getLibraryManga(99)).toBeNull();
    });
});

describe('MangaDb whether the section was used', () => {
    const RECORD = { sourceId: '123', mangaRemoteId: 7, title: 'One Piece', thumbnailUrl: null, chapterRemoteId: 11, chapterName: 'Romance Dawn', chapterNumber: 1, page: 3, pageCount: 20 };

    it('was not used while there is no manga and nothing was read', () => {
        expect(new MangaDb(':memory:').wasUsed).toBe(false);
    });

    it('was used once a manga is in the library', () => {
        expect(setup().db.wasUsed).toBe(true);
    });

    it('was used once something was read, with nothing in the library', () => {
        const db = new MangaDb(':memory:');
        db.recordReading(RECORD);
        expect(db.wasUsed).toBe(true);
    });

    it('was not used again after the manga is removed and the history is empty', () => {
        const { db, manga } = setup();
        db.removeManga(manga.id);
        expect(db.wasUsed).toBe(false);
    });
});

describe('MangaDb chapters', () => {
    it('registers the chapters as idle, newest first', () => {
        const { db, manga } = setup();
        db.registerChapters(manga.id, [chapter(1), chapter(3), chapter(2)]);
        const chapters = db.chaptersOf(manga.id);
        expect(chapters.map((item) => {
            return item.remoteId;
        })).toEqual([3, 2, 1]);
        expect(chapters[0]).toEqual({
            id: 2,
            mangaId: manga.id,
            remoteId: 3,
            name: 'Chapter 3',
            number: 3,
            dateUploaded: 1700000000000,
            scanlator: null,
            sourceOrder: 3,
            status: 'idle',
            pageCount: 0,
            filePath: null,
            sizeBytes: null,
            error: null,
            downloadedAt: null,
            addedAt: null
        });
    });

    it('keeps the state of a chapter it has already and updates what the source says now', () => {
        const { db, manga } = setup();
        db.registerChapters(manga.id, [chapter(1)]);
        const first = db.chaptersOf(manga.id)[0]!;
        db.markDone(first.id, '/m/Chapter 1.cbz', 100, 20);
        db.registerChapters(manga.id, [chapter(1, { name: 'Corrected', number: 1.5, scanlator: 'G', sourceOrder: 5 })]);
        expect(db.chaptersOf(manga.id)).toHaveLength(1);
        expect(db.getChapter(first.id)).toMatchObject({ name: 'Corrected', number: 1.5, scanlator: 'G', sourceOrder: 5, status: 'done', filePath: '/m/Chapter 1.cbz' });
    });

    it('registers nothing and keeps the library when a chapter cannot be saved', () => {
        const { db, manga } = setup();
        expect(() => {
            db.registerChapters(manga.id, [chapter(1), { ...chapter(2), name: undefined as unknown as string }]);
        }).toThrow();
        expect(db.chaptersOf(manga.id)).toEqual([]);
    });

    it('puts one chapter in the library and gives it back', () => {
        const { db, manga } = setup();
        const ensured = db.ensureChapter(manga.id, chapter(4));
        expect(ensured).toMatchObject({ remoteId: 4, status: 'idle' });
        expect(db.ensureChapter(manga.id, chapter(4)).id).toBe(ensured.id);
    });

    it('finds a chapter by id and by its number on the server', () => {
        const { db, manga } = setup();
        const saved = db.ensureChapter(manga.id, chapter(4));
        expect(db.getChapter(saved.id)).toEqual(saved);
        expect(db.findChapter(manga.id, 4)).toEqual(saved);
        expect(db.getChapter(99)).toBeNull();
        expect(db.findChapter(manga.id, 5)).toBeNull();
    });

    it('orders chapters with the same position by when they were added', () => {
        const { db, manga } = setup();
        db.registerChapters(manga.id, [chapter(1, { sourceOrder: 0 }), chapter(2, { sourceOrder: 0 })]);
        expect(db.chaptersOf(manga.id).map((item) => {
            return item.remoteId;
        })).toEqual([1, 2]);
    });

    it('reads an unknown stored status as an error', () => {
        const { db, manga } = setup();
        const saved = db.ensureChapter(manga.id, chapter(1));
        (db as unknown as { run: (sql: string, ...params: unknown[]) => void }).run("UPDATE chapter SET status = 'weird' WHERE id = ?", saved.id);
        expect(db.getChapter(saved.id)?.status).toBe('error');
    });
});

describe('MangaDb states of a download', () => {
    function withChapter() {
        const { db, manga } = setup();
        const saved = db.ensureChapter(manga.id, chapter(1));
        return { db, manga, id: saved.id };
    }

    it('goes queued, downloading, paused and done, remembering where it is made until it is done', () => {
        const { db, id } = withChapter();
        expect(db.outputPathOf(id)).toBeNull();
        db.markQueued(id);
        expect(db.getChapter(id)?.status).toBe('queued');
        db.markDownloading(id, '/m/Chapter 1.cbz');
        expect(db.getChapter(id)?.status).toBe('downloading');
        expect(db.outputPathOf(id)).toBe('/m/Chapter 1.cbz');
        db.setPageCount(id, 30);
        expect(db.getChapter(id)?.pageCount).toBe(30);
        db.markPaused(id);
        expect(db.getChapter(id)?.status).toBe('paused');
        expect(db.outputPathOf(id)).toBe('/m/Chapter 1.cbz');
        db.markQueued(id);
        expect(db.outputPathOf(id)).toBe('/m/Chapter 1.cbz');
        db.markDone(id, '/m/Chapter 1.cbz', 4096, 30);
        expect(db.getChapter(id)).toMatchObject({ status: 'done', filePath: '/m/Chapter 1.cbz', sizeBytes: 4096, pageCount: 30, error: null, downloadedAt: 5000 });
        expect(db.outputPathOf(id)).toBeNull();
    });

    it('marks a chapter made without some pages as incomplete, keeps its file and can make it whole later', () => {
        const { db, id } = withChapter();
        db.markDownloading(id, '/m/Chapter 1.cbz');
        db.markIncomplete(id, '/m/Chapter 1.cbz', 2048, 30);
        expect(db.getChapter(id)).toMatchObject({ status: 'incomplete', filePath: '/m/Chapter 1.cbz', sizeBytes: 2048, pageCount: 30, error: null, downloadedAt: 5000 });
        expect(db.outputPathOf(id)).toBeNull();
        db.markDone(id, '/m/Chapter 1.cbz', 4096, 30);
        expect(db.getChapter(id)).toMatchObject({ status: 'done', filePath: '/m/Chapter 1.cbz', sizeBytes: 4096, pageCount: 30 });
    });

    it('forgets where a chapter was made once it fails or is cancelled (its pages are deleted then)', () => {
        const { db, id } = withChapter();
        db.markDownloading(id, '/m/Chapter 1.cbz');
        db.markFailed(id, 'error', { code: 'DISK', message: 'full' });
        expect(db.outputPathOf(id)).toBeNull();
        db.markDownloading(id, '/m/Chapter 1 (2).cbz');
        db.markFailed(id, 'cancelled', null);
        expect(db.outputPathOf(id)).toBeNull();
    });

    it('sets the place of a chapter, and has none for a chapter it does not know', () => {
        const { db, id } = withChapter();
        db.setOutputPath(id, '/m/Chapter 1.cbz');
        expect(db.outputPathOf(id)).toBe('/m/Chapter 1.cbz');
        expect(db.getChapter(id)?.status).toBe('idle');
        expect(db.outputPathOf(999)).toBeNull();
    });

    it('tells whether another chapter claims a place', () => {
        const { db, manga } = setup();
        const first = db.ensureChapter(manga.id, chapter(1)).id;
        const second = db.ensureChapter(manga.id, chapter(2)).id;
        db.markDownloading(first, '/m/Chapter 1.cbz');
        expect(db.isOutputPathClaimed('/m/Chapter 1.cbz', second)).toBe(true);
        expect(db.isOutputPathClaimed('/m/Chapter 1.cbz', first)).toBe(false);
        expect(db.isOutputPathClaimed('/m/Chapter 2.cbz', second)).toBe(false);
    });

    it('adds the place to a library made before it existed, keeping its paused chapters without one', () => {
        const path = join(makeTempDir(), 'before.db');
        const before = new MangaDb(path);
        const manga = before.upsertManga(MANGA);
        const id = before.ensureChapter(manga.id, chapter(1)).id;
        before.markPaused(id);
        before.close();
        const old = new DatabaseSync(path);
        old.exec('DROP INDEX manga_group_member_manga; DROP INDEX chapter_volume; ALTER TABLE chapter DROP COLUMN relative_path; ALTER TABLE chapter DROP COLUMN volume_id; DROP TABLE chapter_auto_retry; DROP INDEX chapter_output_path; ALTER TABLE chapter DROP COLUMN error_details; ALTER TABLE chapter DROP COLUMN output_path; PRAGMA user_version = 8;');
        old.close();
        const db = new MangaDb(path);
        expect(db.schemaVersion).toBe(15);
        expect(db.pausedChapters().map((item) => {
            return [item.id, item.status];
        })).toEqual([[id, 'paused']]);
        expect(db.outputPathOf(id)).toBeNull();
        db.close();
    });

    it('adds the column of the error details to a library of the previous version, keeping the errors that were there', () => {
        const path = join(makeTempDir(), 'manga.db');
        const before = new MangaDb(path);
        const manga = before.upsertManga(MANGA);
        const id = before.ensureChapter(manga.id, chapter(1)).id;
        before.markFailed(id, 'error', { code: 'DISK', message: 'full' });
        before.close();
        const old = new DatabaseSync(path);
        old.exec('DROP INDEX manga_group_member_manga; DROP INDEX chapter_volume; ALTER TABLE chapter DROP COLUMN relative_path; ALTER TABLE chapter DROP COLUMN volume_id; DROP TABLE chapter_auto_retry; DROP INDEX chapter_output_path; ALTER TABLE chapter DROP COLUMN error_details; PRAGMA user_version = 9;');
        old.close();
        const db = new MangaDb(path);
        expect(db.schemaVersion).toBe(15);
        expect(db.getChapter(id)?.error).toEqual({ code: 'DISK', message: 'full' });
        db.markFailed(id, 'error', { code: 'DISK', message: 'full again', details: { occurredAt: 7 } });
        expect(db.getChapter(id)?.error).toEqual({ code: 'DISK', message: 'full again', details: { occurredAt: 7 } });
        db.close();
    });

    it('lists the paused chapters manga by manga, the oldest chapter first', () => {
        const { db, manga } = setup();
        const other = db.upsertManga({ remoteId: 8, sourceId: 'src', title: 'Bleach', thumbnailUrl: null });
        const later = db.ensureChapter(manga.id, chapter(3)).id;
        const earlier = db.ensureChapter(manga.id, chapter(1)).id;
        const running = db.ensureChapter(manga.id, chapter(2)).id;
        const otherPaused = db.ensureChapter(other.id, chapter(1)).id;
        [later, earlier, otherPaused].forEach((id) => {
            db.markPaused(id);
        });
        db.markDownloading(running, '/m/Chapter 2.cbz');
        expect(db.pausedChapters().map((item) => {
            return item.id;
        })).toEqual([earlier, later, otherPaused]);
        expect(db.pausedChapters()[0]).toMatchObject({ mangaId: manga.id, remoteId: 1, status: 'paused' });
    });

    it('keeps the error of a failure and clears it when the download starts again', () => {
        const { db, id } = withChapter();
        db.markFailed(id, 'error', { code: 'IMAGE', message: 'page 3 is not an image' });
        expect(db.getChapter(id)).toMatchObject({ status: 'error', error: { code: 'IMAGE', message: 'page 3 is not an image' } });
        db.markDownloading(id, '/m/Chapter 1.cbz');
        expect(db.getChapter(id)).toMatchObject({ status: 'downloading', error: null });
        db.markFailed(id, 'error', { code: 'DISK', message: 'full' });
        db.markQueued(id);
        expect(db.getChapter(id)?.error).toBeNull();
    });

    it('keeps everything known about the error of a failure, and no more once the download starts again', () => {
        const { db, id } = withChapter();
        const details = {
            occurredAt: 1700000000123,
            operation: 'Downloading a page of the chapter',
            url: 'http://127.0.0.1:1/p/3',
            httpStatus: 503,
            errorName: 'Error',
            stack: 'Error: The server answered 503 for a page\n    at fetchPage (a.ts:1:1)'
        };
        db.markFailed(id, 'error', { code: 'REQUEST_FAILED', message: 'The server answered 503 for a page', details });
        expect(db.getChapter(id)?.error).toEqual({ code: 'REQUEST_FAILED', message: 'The server answered 503 for a page', details });
        db.markDownloading(id, '/m/Chapter 1.cbz');
        expect(db.getChapter(id)?.error).toBeNull();
        db.markFailed(id, 'error', { code: 'DISK', message: 'full' });
        expect(db.getChapter(id)?.error).toEqual({ code: 'DISK', message: 'full' });
    });

    it('does not give the details of an old error to the error of a download that was interrupted', () => {
        const { db, id } = withChapter();
        db.markFailed(id, 'error', { code: 'IMAGE', message: 'old', details: { occurredAt: 1, operation: 'old operation' } });
        db.markQueued(id);
        db.failInterrupted();
        expect(db.getChapter(id)?.error).toEqual({ code: 'UNKNOWN', message: INTERRUPTED_MESSAGE });
    });

    it('reads an error whose stored details are damaged as an error without details', () => {
        const path = join(makeTempDir(), 'manga.db');
        const first = new MangaDb(path);
        const manga = first.upsertManga(MANGA);
        const id = first.ensureChapter(manga.id, chapter(1)).id;
        first.markFailed(id, 'error', { code: 'DISK', message: 'full' });
        first.close();
        const raw = new DatabaseSync(path);
        raw.exec(`UPDATE chapter SET error_details = '{not json'`);
        raw.close();
        const db = new MangaDb(path);
        expect(db.getChapter(id)?.error).toEqual({ code: 'DISK', message: 'full' });
        db.close();
    });

    it('records a cancellation without an error', () => {
        const { db, id } = withChapter();
        db.markFailed(id, 'cancelled', null);
        expect(db.getChapter(id)).toMatchObject({ status: 'cancelled', error: null });
    });

    it('turns what was queued or downloading when the app closed into an error, and leaves the rest', () => {
        const { db, manga } = setup();
        const ids = [1, 2, 3, 4, 5].map((number) => {
            return db.ensureChapter(manga.id, chapter(number)).id;
        });
        db.markQueued(ids[0]!);
        db.markDownloading(ids[1]!, '/m/2.cbz');
        db.markPaused(ids[2]!);
        db.markDone(ids[3]!, '/m/4.cbz', 1, 1);
        db.failInterrupted();
        const states = ids.map((id) => {
            return db.getChapter(id);
        });
        expect(states[0]).toMatchObject({ status: 'error', error: { code: 'UNKNOWN', message: INTERRUPTED_MESSAGE } });
        expect(states[1]).toMatchObject({ status: 'error', error: { code: 'UNKNOWN', message: INTERRUPTED_MESSAGE } });
        expect(states.slice(2).map((state) => {
            return state?.status;
        })).toEqual(['paused', 'done', 'idle']);
        expect(db.outputPathOf(ids[1]!)).toBe('/m/2.cbz');
    });
});

describe('MangaDb the page of the manga on its site', () => {
    it('is kept with the details, replaced when the source says another one, and cleared when it says none', () => {
        const { db, manga } = setup();
        const details = { url: 'https://dex.example/one-piece', author: null, artist: null, description: null, genres: [], status: 'unknown' as const };
        db.saveDetails(manga.id, details);
        expect(db.getManga(manga.id)?.url).toBe('https://dex.example/one-piece');
        db.saveDetails(manga.id, { ...details, url: 'https://other.example/op' });
        expect(db.getLibraryManga(manga.id)?.url).toBe('https://other.example/op');
        db.saveDetails(manga.id, { ...details, url: null });
        expect(db.getManga(manga.id)?.url).toBeNull();
    });

    it('is added to a library made before it existed, keeping what was in it', () => {
        const path = join(makeTempDir(), 'old.db');
        const old = new DatabaseSync(path);
        old.exec(`CREATE TABLE manga (id INTEGER PRIMARY KEY AUTOINCREMENT, source_id TEXT NOT NULL, remote_id INTEGER NOT NULL, title TEXT NOT NULL, thumbnail_url TEXT, created_at INTEGER NOT NULL, UNIQUE (source_id, remote_id));
            CREATE TABLE chapter (id INTEGER PRIMARY KEY AUTOINCREMENT, manga_id INTEGER NOT NULL REFERENCES manga (id) ON DELETE CASCADE, remote_id INTEGER NOT NULL, name TEXT NOT NULL, number REAL, date_uploaded INTEGER, scanlator TEXT, source_order INTEGER NOT NULL, status TEXT NOT NULL, page_count INTEGER NOT NULL DEFAULT 0, file_path TEXT, size_bytes INTEGER, error_code TEXT, error_raw TEXT, downloaded_at INTEGER, UNIQUE (manga_id, remote_id));
            ALTER TABLE manga ADD COLUMN author TEXT; ALTER TABLE manga ADD COLUMN artist TEXT; ALTER TABLE manga ADD COLUMN description TEXT; ALTER TABLE manga ADD COLUMN genres TEXT; ALTER TABLE manga ADD COLUMN status TEXT;
            INSERT INTO manga (source_id, remote_id, title, thumbnail_url, created_at, author) VALUES ('s', 1, 'Old', NULL, 3, 'Someone');
            PRAGMA user_version = 2;`);
        old.close();
        const db = new MangaDb(path);
        expect(db.schemaVersion).toBe(15);
        expect(db.list()).toEqual([{ id: 1, sourceId: 's', remoteId: 1, title: 'Old', thumbnailUrl: null, url: null, author: 'Someone', artist: null, description: null, genres: [], status: 'unknown', createdAt: 3, series: null, season: null, seasonName: null, groupIds: [], chapters: [] }]);
        db.close();
    });
});

describe('MangaDb moving the files', () => {
    it('points chapters at the files they were moved to, with their new size, and touches no other', () => {
        const { db, manga } = setup();
        const first = db.ensureChapter(manga.id, chapter(1));
        const second = db.ensureChapter(manga.id, chapter(2));
        const third = db.ensureChapter(manga.id, chapter(3));
        db.markDone(first.id, '/old/1.cbz', 10, 3);
        db.markDone(second.id, '/old/2.cbz', 20, 3);
        db.markDone(third.id, '/old/3.cbz', 30, 3);
        db.relinkChapters([
            { chapterId: first.id, filePath: '/new/1.cbz', sizeBytes: 11 },
            { chapterId: second.id, filePath: '/new/2', sizeBytes: null }
        ]);
        expect(db.getChapter(first.id)).toMatchObject({ filePath: '/new/1.cbz', sizeBytes: 11, status: 'done' });
        expect(db.getChapter(second.id)).toMatchObject({ filePath: '/new/2', sizeBytes: null, status: 'done' });
        expect(db.getChapter(third.id)).toMatchObject({ filePath: '/old/3.cbz', sizeBytes: 30 });
    });

    it('changes nothing when one of them fails', () => {
        const { db, manga } = setup();
        const first = db.ensureChapter(manga.id, chapter(1));
        db.markDone(first.id, '/old/1.cbz', 10, 3);
        expect(() => {
            db.relinkChapters([
                { chapterId: first.id, filePath: '/new/1.cbz', sizeBytes: 11 },
                { chapterId: 1, filePath: Symbol('invalid') as unknown as string, sizeBytes: 1 }
            ]);
        }).toThrow();
        expect(db.getChapter(first.id)?.filePath).toBe('/old/1.cbz');
    });

    it('does nothing for no chapters', () => {
        const { db } = setup();
        expect(() => {
            db.relinkChapters([]);
        }).not.toThrow();
    });
    it('points the files and the work of chapters at the folder they were moved to, together, and touches no other', () => {
        const { db, manga } = setup();
        const first = db.ensureChapter(manga.id, chapter(1));
        const second = db.ensureChapter(manga.id, chapter(2));
        const third = db.ensureChapter(manga.id, chapter(3));
        db.markDone(first.id, '/old/Chapter 1.cbz', 10, 3);
        db.setOutputPath(second.id, '/old/Chapter 2.cbz');
        db.setOutputPath(third.id, '/elsewhere/Chapter 3.cbz');
        db.relinkFolder({ chapters: [{ chapterId: first.id, filePath: '/new/Chapter 1.cbz', sizeBytes: 11 }], outputs: [{ chapterId: second.id, outputPath: '/new/Chapter 2.cbz' }] });
        expect(db.getChapter(first.id)).toMatchObject({ status: 'done', filePath: '/new/Chapter 1.cbz', sizeBytes: 11 });
        expect(db.outputPathOf(second.id)).toBe('/new/Chapter 2.cbz');
        expect(db.outputPathOf(third.id)).toBe('/elsewhere/Chapter 3.cbz');
    });

    it('changes neither the files nor the work of any chapter when one of them fails, and does nothing for none', () => {
        const { db, manga } = setup();
        const first = db.ensureChapter(manga.id, chapter(1));
        const second = db.ensureChapter(manga.id, chapter(2));
        db.markDone(first.id, '/old/Chapter 1.cbz', 10, 3);
        db.setOutputPath(second.id, '/old/Chapter 2.cbz');
        expect(() => {
            db.relinkFolder({
                chapters: [{ chapterId: first.id, filePath: '/new/Chapter 1.cbz', sizeBytes: 11 }],
                outputs: [
                    { chapterId: second.id, outputPath: '/new/Chapter 2.cbz' },
                    { chapterId: second.id, outputPath: Symbol('invalid') as unknown as string }
                ]
            });
        }).toThrow();
        expect(db.getChapter(first.id)).toMatchObject({ filePath: '/old/Chapter 1.cbz', sizeBytes: 10 });
        expect(db.outputPathOf(second.id)).toBe('/old/Chapter 2.cbz');
        expect(() => {
            db.relinkFolder({ chapters: [], outputs: [] });
        }).not.toThrow();
    });
});

describe('MangaDb series', () => {
    function addManga(db: MangaDb, remoteId: number, title: string) {
        return db.upsertManga({ remoteId, sourceId: '123', title, thumbnailUrl: null });
    }

    it('starts with no series', () => {
        const { manga } = setup();
        expect(manga).toMatchObject({ series: null, season: null, seasonName: null });
    });

    it('joins a manga to a series with its place and its name in it, and takes it out again', () => {
        const { db, manga } = setup();
        expect(db.setSeries(manga.id, 'Frieren', 2, 'Beyond Journey')).toBe(true);
        expect(db.getManga(manga.id)).toMatchObject({ series: 'Frieren', season: 2, seasonName: 'Beyond Journey' });
        expect(db.setSeries(manga.id, null, null)).toBe(true);
        expect(db.getManga(manga.id)).toMatchObject({ series: null, season: null, seasonName: null });
    });

    it('forgets the season and its name when the series is taken away', () => {
        const { db, manga } = setup();
        db.setSeries(manga.id, 'Frieren', 2, 'Name');
        db.setSeries(manga.id, null, 5, 'Name');
        expect(db.getManga(manga.id)).toMatchObject({ series: null, season: null, seasonName: null });
    });

    it('says no for a manga that is not there', () => {
        const { db } = setup();
        expect(db.setSeries(999, 'Frieren', 1)).toBe(false);
    });

    it('refuses a season another manga of the series has, the same series written another way too', () => {
        const { db, manga } = setup();
        const other = addManga(db, 8, 'Frieren 2');
        db.setSeries(manga.id, 'Frieren', 1);
        expect(db.setSeries(other.id, '  FRIEREN ', 1)).toBe(false);
        expect(db.getManga(other.id)?.series).toBeNull();
        expect(db.setSeries(other.id, 'Frieren', 2)).toBe(true);
        expect(db.setSeries(manga.id, 'Frieren', 1)).toBe(true);
    });

    it('uses the spelling the library already has for a series', () => {
        const { db, manga } = setup();
        const other = addManga(db, 8, 'Frieren 2');
        db.setSeries(manga.id, 'Sousou no Frieren', 1);
        db.setSeries(other.id, 'sousou  no frieren', 2);
        expect(db.getManga(other.id)?.series).toBe('Sousou no Frieren');
        expect(db.canonicalSeries('SOUSOU NO FRIEREN')).toBe('Sousou no Frieren');
        expect(db.canonicalSeries('Another')).toBe('Another');
        expect(db.canonicalSeries('Sousou no Frieren', [manga.id, other.id])).toBe('Sousou no Frieren');
    });

    it('gives the seasons a series has and the first free one', () => {
        const { db, manga } = setup();
        const other = addManga(db, 8, 'Frieren 2');
        db.setSeries(manga.id, 'Frieren', 1);
        db.setSeries(other.id, 'Frieren', 3);
        expect(db.seasonsOfSeries('frieren').sort()).toEqual([1, 3]);
        expect(db.seasonsOfSeries('Frieren', [other.id])).toEqual([1]);
        expect(db.firstFreeSeason('Frieren')).toBe(4);
        expect(db.firstFreeSeason('Nothing')).toBe(1);
        expect(db.seasonTaken('Frieren', 3, manga.id)).toBe(true);
        expect(db.seasonTaken('Frieren', 3, other.id)).toBe(false);
    });

    it('renames a series for all the mangas in it, keeping each season', () => {
        const { db, manga } = setup();
        const other = addManga(db, 8, 'Frieren 2');
        const alone = addManga(db, 9, 'Alone');
        db.setSeries(manga.id, 'Frieren', 1, 'First');
        db.setSeries(other.id, 'Frieren', 2);
        expect(db.renameSeries([manga.id, other.id, alone.id], 'Sousou no Frieren')).toEqual({ ok: true });
        expect(db.getManga(manga.id)).toMatchObject({ series: 'Sousou no Frieren', season: 1, seasonName: 'First' });
        expect(db.getManga(other.id)).toMatchObject({ series: 'Sousou no Frieren', season: 2 });
        expect(db.getManga(alone.id)).toMatchObject({ series: 'Sousou no Frieren', season: 1 });
    });

    it('joins two series when the name is the one the other has, unless a season is in both, and then changes nothing', () => {
        const { db, manga } = setup();
        const two = addManga(db, 8, 'Two');
        const three = addManga(db, 9, 'Three');
        db.setSeries(manga.id, 'A', 1);
        db.setSeries(two.id, 'B', 1);
        db.setSeries(three.id, 'B', 2);
        expect(db.renameSeries([two.id, three.id], 'a')).toEqual({ ok: false, manga: 'Two', season: 1, suggested: 2 });
        expect(db.getManga(two.id)?.series).toBe('B');
        expect(db.getManga(three.id)?.series).toBe('B');
        db.setSeries(manga.id, 'A', 7);
        expect(db.renameSeries([two.id, three.id], 'a')).toEqual({ ok: true });
        expect(db.getManga(two.id)).toMatchObject({ series: 'A', season: 1 });
        expect(db.getManga(three.id)).toMatchObject({ series: 'A', season: 2 });
    });

    it('ignores the mangas of a rename that are not in the library', () => {
        const { db, manga } = setup();
        expect(db.renameSeries([manga.id, 999], 'X')).toEqual({ ok: true });
        expect(db.getManga(manga.id)).toMatchObject({ series: 'X', season: 1 });
    });

    it('keeps the series when the manga is added to the library again', () => {
        const { db, manga } = setup();
        db.setSeries(manga.id, 'Frieren', 2, 'Name');
        expect(db.upsertManga({ ...MANGA, title: 'Frieren 2' })).toMatchObject({ series: 'Frieren', season: 2, seasonName: 'Name' });
    });
});

describe('MangaDb groups', () => {
    function addManga(db: MangaDb, remoteId: number, title: string) {
        return db.upsertManga({ remoteId, sourceId: '123', title, thumbnailUrl: null });
    }

    it('makes groups, lists them in the order they were made and finds each by its id', () => {
        const { db } = setup();
        const manhwas = db.createGroup('Manhwas');
        const mangas = db.createGroup('mangas');
        expect(manhwas).toEqual({ id: 1, name: 'Manhwas' });
        expect(db.listGroups()).toEqual([manhwas, mangas]);
        expect(db.getGroup(1)).toEqual(manhwas);
        expect(db.getGroup(99)).toBeNull();
    });

    describe('the order of the groups', () => {
        function names(db: MangaDb): string[] {
            return db.listGroups().map((group) => {
                return group.name;
            });
        }

        it('puts a new group at the end', () => {
            const { db } = setup();
            db.createGroup('Zeta');
            db.createGroup('Alpha');
            db.createGroup('Mid');
            expect(names(db)).toEqual(['Zeta', 'Alpha', 'Mid']);
        });

        it('moves a group up, by changing places with the one before it', () => {
            const { db } = setup();
            db.createGroup('A');
            db.createGroup('B');
            const c = db.createGroup('C')!;
            expect(db.moveGroup(c.id, 'up')).toBe(true);
            expect(names(db)).toEqual(['A', 'C', 'B']);
            expect(db.moveGroup(c.id, 'up')).toBe(true);
            expect(names(db)).toEqual(['C', 'A', 'B']);
        });

        it('moves a group down, by changing places with the one after it', () => {
            const { db } = setup();
            const a = db.createGroup('A')!;
            db.createGroup('B');
            db.createGroup('C');
            expect(db.moveGroup(a.id, 'down')).toBe(true);
            expect(names(db)).toEqual(['B', 'A', 'C']);
            expect(db.moveGroup(a.id, 'down')).toBe(true);
            expect(names(db)).toEqual(['B', 'C', 'A']);
        });

        it('does nothing for the first group going up, the last going down, and a group that is not there', () => {
            const { db } = setup();
            const a = db.createGroup('A')!;
            db.createGroup('B');
            const c = db.createGroup('C')!;
            expect(db.moveGroup(a.id, 'up')).toBe(false);
            expect(db.moveGroup(c.id, 'down')).toBe(false);
            expect(db.moveGroup(99, 'up')).toBe(false);
            expect(db.moveGroup(99, 'down')).toBe(false);
            expect(names(db)).toEqual(['A', 'B', 'C']);
        });

        it('does nothing when there is a single group', () => {
            const { db } = setup();
            const only = db.createGroup('Only')!;
            expect(db.moveGroup(only.id, 'up')).toBe(false);
            expect(db.moveGroup(only.id, 'down')).toBe(false);
            expect(names(db)).toEqual(['Only']);
        });

        it('keeps the order after a group is deleted, and still moves the ones next to the gap', () => {
            const { db } = setup();
            db.createGroup('A');
            const b = db.createGroup('B')!;
            const c = db.createGroup('C')!;
            const d = db.createGroup('D')!;
            db.deleteGroup(b.id);
            expect(names(db)).toEqual(['A', 'C', 'D']);
            expect(db.moveGroup(d.id, 'up')).toBe(true);
            expect(names(db)).toEqual(['A', 'D', 'C']);
            expect(db.moveGroup(c.id, 'up')).toBe(true);
            expect(names(db)).toEqual(['A', 'C', 'D']);
        });

        it('puts a group made after a deletion at the end, and moves it like the others', () => {
            const { db } = setup();
            db.createGroup('A');
            const b = db.createGroup('B')!;
            db.deleteGroup(b.id);
            const e = db.createGroup('E')!;
            db.createGroup('F');
            expect(names(db)).toEqual(['A', 'E', 'F']);
            expect(db.moveGroup(e.id, 'down')).toBe(true);
            expect(names(db)).toEqual(['A', 'F', 'E']);
        });

        it('keeps the order when a group is renamed, and when the library is opened again', () => {
            const path = join(makeTempDir(), 'groups.db');
            const first = new MangaDb(path);
            first.createGroup('B');
            const a = first.createGroup('A')!;
            first.moveGroup(a.id, 'up');
            first.renameGroup(a.id, 'Zed');
            expect(names(first)).toEqual(['Zed', 'B']);
            first.close();
            const second = new MangaDb(path);
            expect(names(second)).toEqual(['Zed', 'B']);
            second.close();
        });
    });

    it('does not make two groups with the same name, whatever the case or the accents', () => {
        const { db } = setup();
        db.createGroup('Mangás');
        expect(db.createGroup('MANGAS')).toBeNull();
        expect(db.listGroups()).toHaveLength(1);
    });

    it('renames a group, but not to the name of another one, nor a group that is not there', () => {
        const { db } = setup();
        const first = db.createGroup('Mangas')!;
        db.createGroup('Manhwas');
        expect(db.renameGroup(first.id, 'Shonen')).toEqual({ id: first.id, name: 'Shonen' });
        expect(db.renameGroup(first.id, 'manhwas')).toBeNull();
        expect(db.renameGroup(first.id, 'SHONEN')).toEqual({ id: first.id, name: 'SHONEN' });
        expect(db.renameGroup(99, 'X')).toBeNull();
    });

    it('puts mangas in a group, in several groups, and takes them out', () => {
        const { db, manga } = setup();
        const other = addManga(db, 8, 'Bleach');
        const mangas = db.createGroup('Mangas')!;
        const favorites = db.createGroup('Favorites')!;
        db.setGroupMembers(mangas.id, [manga.id, other.id], true);
        db.setGroupMembers(favorites.id, [manga.id], true);
        db.setGroupMembers(favorites.id, [manga.id], true);
        expect(db.groupIdsOf(manga.id)).toEqual([mangas.id, favorites.id]);
        expect(db.groupIdsOf(other.id)).toEqual([mangas.id]);
        expect(db.getLibraryManga(manga.id)?.groupIds).toEqual([mangas.id, favorites.id]);
        expect(db.list().map((item) => {return item.groupIds})).toEqual([[mangas.id], [mangas.id, favorites.id]]);
        db.setGroupMembers(mangas.id, [manga.id], false);
        expect(db.groupIdsOf(manga.id)).toEqual([favorites.id]);
    });

    it('ignores mangas that are not there and groups that are not there', () => {
        const { db, manga } = setup();
        const group = db.createGroup('Mangas')!;
        db.setGroupMembers(group.id, [999], true);
        db.setGroupMembers(99, [manga.id], true);
        expect(db.groupIdsOf(manga.id)).toEqual([]);
    });

    it('deletes a group but not its mangas, and a manga that is removed leaves its groups', () => {
        const { db, manga } = setup();
        const other = addManga(db, 8, 'Bleach');
        const group = db.createGroup('Mangas')!;
        db.setGroupMembers(group.id, [manga.id, other.id], true);
        db.removeManga(other.id);
        expect(db.groupIdsOf(other.id)).toEqual([]);
        db.deleteGroup(group.id);
        expect(db.listGroups()).toEqual([]);
        expect(db.getManga(manga.id)).not.toBeNull();
        expect(db.groupIdsOf(manga.id)).toEqual([]);
        expect(() => {
            db.deleteGroup(99);
        }).not.toThrow();
    });

    it('puts a manga that joins a series in the groups the series is in', () => {
        const { db, manga } = setup();
        const second = addManga(db, 8, 'Frieren 2');
        const third = addManga(db, 9, 'Frieren 3');
        const mangas = db.createGroup('Mangas')!;
        const favorites = db.createGroup('Favorites')!;
        db.setSeries(manga.id, 'Frieren', 1);
        db.setGroupMembers(mangas.id, [manga.id], true);
        db.setSeries(second.id, 'Frieren', 2);
        expect(db.groupIdsOf(second.id)).toEqual([mangas.id]);
        db.setGroupMembers(favorites.id, [second.id], true);
        db.setSeries(third.id, 'frieren', 3);
        expect(db.groupIdsOf(third.id)).toEqual([mangas.id, favorites.id]);
    });

    it('does that for a series that is renamed to the name of another one too', () => {
        const { db, manga } = setup();
        const second = addManga(db, 8, 'Other');
        const mangas = db.createGroup('Mangas')!;
        db.setSeries(manga.id, 'A', 5);
        db.setGroupMembers(mangas.id, [manga.id], true);
        db.setSeries(second.id, 'B', 1);
        db.renameSeries([second.id], 'a');
        expect(db.getManga(second.id)?.series).toBe('A');
        expect(db.groupIdsOf(second.id)).toEqual([mangas.id]);
    });
});

describe('MangaDb moving a manga to another source', () => {
    const TARGET = { remoteId: 70, sourceId: '999', title: 'One Piece (other)', thumbnailUrl: 'http://127.0.0.1:1/other.jpg' };

    function details(overrides: Partial<MangaDetails> = {}): MangaDetails {
        return { ...TARGET, url: 'https://other.example/op', author: 'Oda', artist: null, description: 'D', genres: ['Action'], status: 'completed', ...overrides };
    }

    function inLibrary() {
        const context = setup();
        const one = context.db.ensureChapter(context.manga.id, chapter(1));
        const two = context.db.ensureChapter(context.manga.id, chapter(2));
        const three = context.db.ensureChapter(context.manga.id, chapter(3));
        const four = context.db.ensureChapter(context.manga.id, chapter(4));
        context.db.markDone(one.id, '/m/One Piece/Chapter 1.cbz', 10, 3);
        context.db.markDone(three.id, '/m/One Piece/Chapter 3.cbz', 30, 3);
        context.db.markFailed(four.id, 'error', { code: 'IMAGE', message: 'x' });
        return { ...context, one, two, three, four };
    }

    it('makes the manga the one of the other source, keeping its title, its series, its groups and its folder', () => {
        const { db, manga, one } = inLibrary();
        db.setSeries(manga.id, 'One Piece', 1, 'Arc');
        const group = db.createGroup('Mangas')!;
        db.setGroupMembers(group.id, [manga.id], true);
        const result = db.moveToSource(manga.id, { manga: TARGET, details: details(), chapters: [chapter(1, { remoteId: 701 }), chapter(2, { remoteId: 702 }), chapter(5, { remoteId: 705 })] });
        expect(result).toEqual({
            ok: true,
            previousTitle: 'One Piece',
            chapterMoves: [
                { from: 1, to: 701 },
                { from: 2, to: 702 }
            ],
            matched: 2,
            added: 1,
            dropped: 1
        });
        expect(db.getManga(manga.id)).toMatchObject({
            id: manga.id,
            sourceId: '999',
            remoteId: 70,
            title: 'One Piece',
            thumbnailUrl: 'http://127.0.0.1:1/other.jpg',
            url: 'https://other.example/op',
            author: 'Oda',
            genres: ['Action'],
            status: 'completed',
            series: 'One Piece',
            season: 1,
            seasonName: 'Arc'
        });
        expect(db.groupIdsOf(manga.id)).toEqual([group.id]);
        expect(db.findManga('123', 7)).toBeNull();
        expect(db.findManga('999', 70)?.id).toBe(manga.id);
        expect(db.getChapter(one.id)).toMatchObject({ remoteId: 701, status: 'done', filePath: '/m/One Piece/Chapter 1.cbz', sizeBytes: 10 });
    });

    it('keeps an incomplete chapter that the other source lacks, with its file', () => {
        const { db, manga, two } = inLibrary();
        db.markIncomplete(two.id, '/m/One Piece/Chapter 2.cbz', 20, 5);
        const result = db.moveToSource(manga.id, { manga: TARGET, details: null, chapters: [chapter(1, { remoteId: 701 })] });
        expect(result).toEqual({ ok: true, previousTitle: 'One Piece', chapterMoves: [{ from: 1, to: 701 }], matched: 1, added: 0, dropped: 1 });
        expect(db.getChapter(two.id)).toMatchObject({ status: 'incomplete', filePath: '/m/One Piece/Chapter 2.cbz', pageCount: 5 });
    });

    it('keeps the state and the file of the chapters that match, and takes the data of the new ones', () => {
        const { db, manga, one, two } = inLibrary();
        db.moveToSource(manga.id, {
            manga: TARGET,
            details: null,
            chapters: [chapter(1, { remoteId: 701, name: 'Romance Dawn', scanlator: 'G', dateUploaded: 5, sourceOrder: 11 }), chapter(2, { remoteId: 702 })]
        });
        expect(db.getChapter(one.id)).toMatchObject({ remoteId: 701, name: 'Romance Dawn', scanlator: 'G', dateUploaded: 5, sourceOrder: 11, status: 'done', pageCount: 3 });
        expect(db.getChapter(two.id)).toMatchObject({ remoteId: 702, status: 'idle', filePath: null });
    });

    it('marks the chapters that are new in the other source as arrived now, and not the ones that matched', () => {
        const { db, manga, one } = inLibrary();
        db.moveToSource(manga.id, { manga: TARGET, details: null, chapters: [chapter(1, { remoteId: 701 }), chapter(9, { remoteId: 709 })] });
        expect(db.getChapter(one.id)?.addedAt).toBeNull();
        expect(db.findChapter(manga.id, 709)?.addedAt).toBe(5000);
    });

    it('keeps a downloaded chapter the other source lacks, removes the others, and adds the new ones as not downloaded', () => {
        const { db, manga, three, four } = inLibrary();
        db.moveToSource(manga.id, { manga: TARGET, details: null, chapters: [chapter(1, { remoteId: 701 }), chapter(9, { remoteId: 709 })] });
        expect(db.getChapter(three.id)).toMatchObject({ remoteId: three.remoteId, status: 'done', filePath: '/m/One Piece/Chapter 3.cbz' });
        expect(db.getChapter(four.id)).toBeNull();
        const byRemote = db.chaptersOf(manga.id).map((item) => {return [item.remoteId, item.status]}).sort();
        expect(byRemote).toEqual([[3, 'done'], [701, 'done'], [709, 'idle']]);
    });

    it('keeps the cover and what the source says when the other one gives no details', () => {
        const { db, manga } = inLibrary();
        db.saveDetails(manga.id, { url: 'https://old.example/op', author: 'Old', artist: null, description: null, genres: [], status: 'ongoing' });
        db.moveToSource(manga.id, { manga: TARGET, details: null, chapters: [chapter(1, { remoteId: 701 })] });
        expect(db.getManga(manga.id)).toMatchObject({ url: 'https://old.example/op', author: 'Old', thumbnailUrl: 'http://127.0.0.1:1/other.jpg' });
    });

    it('says why it does not happen, and changes nothing', () => {
        const { db, manga } = inLibrary();
        const other = db.upsertManga({ remoteId: 70, sourceId: '999', title: 'Already here', thumbnailUrl: null });
        expect(db.moveToSource(999, { manga: TARGET, details: null, chapters: [] })).toEqual({ ok: false, reason: 'not-found' });
        expect(db.moveToSource(manga.id, { manga: { ...TARGET, sourceId: '123', remoteId: 7 }, details: null, chapters: [] })).toEqual({ ok: false, reason: 'same' });
        expect(db.moveToSource(manga.id, { manga: TARGET, details: null, chapters: [chapter(1, { remoteId: 701 })] })).toEqual({ ok: false, reason: 'exists' });
        expect(db.getManga(manga.id)).toMatchObject({ sourceId: '123', remoteId: 7 });
        expect(db.chaptersOf(manga.id)).toHaveLength(4);
        expect(db.getManga(other.id)?.title).toBe('Already here');
    });

    it('changes nothing when it fails half way', () => {
        const { db, manga, one } = inLibrary();
        expect(() => {
            db.moveToSource(manga.id, { manga: { ...TARGET, sourceId: undefined as unknown as string }, details: null, chapters: [chapter(1, { remoteId: 701 })] });
        }).toThrow();
        expect(db.getManga(manga.id)).toMatchObject({ sourceId: '123', remoteId: 7 });
        expect(db.getChapter(one.id)?.remoteId).toBe(1);
    });
});

describe('MangaDb renaming a manga', () => {
    const RECORD = { sourceId: '123', mangaRemoteId: 7, title: 'One Piece', thumbnailUrl: null, chapterRemoteId: 1, chapterName: 'Chapter 1', chapterNumber: 1, page: 2, pageCount: 9 };

    it('changes its title and the title of its reading history, and nothing else', () => {
        const { db, manga } = setup();
        const one = db.ensureChapter(manga.id, chapter(1));
        db.markDone(one.id, '/m/One Piece/Chapter 1.cbz', 10, 3);
        const other = db.upsertManga({ remoteId: 8, sourceId: '123', title: 'Bleach', thumbnailUrl: null });
        const savedOne = db.recordReading(RECORD);
        expect(savedOne).toMatchObject({ sourceId: '123', mangaRemoteId: 7, title: 'One Piece', page: 2, pageCount: 9, libraryMangaId: manga.id });
        db.recordReading({ ...RECORD, mangaRemoteId: 8, title: 'Bleach' });
        expect(db.renameManga(manga.id, 'New Title')).toBe(true);
        expect(db.getManga(manga.id)).toMatchObject({ id: manga.id, sourceId: '123', remoteId: 7, title: 'New Title', thumbnailUrl: 'http://127.0.0.1:1/t.jpg' });
        expect(db.getChapter(one.id)).toMatchObject({ remoteId: 1, status: 'done', filePath: '/m/One Piece/Chapter 1.cbz' });
        expect(db.getManga(other.id)?.title).toBe('Bleach');
        expect(
            db.readingHistory().map((entry) => {
                return [entry.mangaRemoteId, entry.title];
            })
        ).toEqual([
            [8, 'Bleach'],
            [7, 'New Title']
        ]);
    });

    it('says when there is no such manga', () => {
        const { db } = setup();
        expect(db.renameManga(999, 'New Title')).toBe(false);
    });

    it('changes nothing when it fails half way', () => {
        const { db, manga } = setup();
        db.recordReading(RECORD);
        expect(() => {
            db.renameManga(manga.id, undefined as unknown as string);
        }).toThrow();
        expect(db.getManga(manga.id)?.title).toBe('One Piece');
        expect(db.readingHistory()[0]?.title).toBe('One Piece');
    });
});

describe('MangaDb when a chapter was put in the library', () => {
    it('has no time for the chapters a manga comes with', () => {
        const { db, manga } = setup();
        expect(db.ensureChapter(manga.id, chapter(1)).addedAt).toBeNull();
        db.registerChapters(manga.id, [chapter(2), chapter(3)]);
        expect(db.chaptersOf(manga.id).map((item) => {return item.addedAt})).toEqual([null, null, null]);
    });

    it('keeps the time a chapter arrived later, and does not change it when the source gives it again', () => {
        let clock = 1000;
        const db = new MangaDb(':memory:', () => {
            return clock;
        });
        const manga = db.upsertManga(MANGA);
        db.registerChapters(manga.id, [chapter(1)]);
        clock = 9000;
        db.registerChapters(manga.id, [chapter(1, { name: 'Renamed' }), chapter(2)], true);
        expect(db.findChapter(manga.id, 1)).toMatchObject({ name: 'Renamed', addedAt: null });
        expect(db.findChapter(manga.id, 2)?.addedAt).toBe(9000);
        clock = 20000;
        db.registerChapters(manga.id, [chapter(2, { name: 'Again' })], true);
        expect(db.findChapter(manga.id, 2)).toMatchObject({ name: 'Again', addedAt: 9000 });
    });

    it('gives a chapter that arrived later when it is ensured', () => {
        const { db, manga } = setup();
        expect(db.ensureChapter(manga.id, chapter(1), true).addedAt).toBe(5000);
    });

    it('is not known for the chapters of a library made before it was kept', () => {
        const path = join(makeTempDir(), 'old.db');
        const old = new DatabaseSync(path);
        old.exec(`CREATE TABLE manga (id INTEGER PRIMARY KEY AUTOINCREMENT, source_id TEXT NOT NULL, remote_id INTEGER NOT NULL, title TEXT NOT NULL, thumbnail_url TEXT, created_at INTEGER NOT NULL, UNIQUE (source_id, remote_id));
            CREATE TABLE chapter (id INTEGER PRIMARY KEY AUTOINCREMENT, manga_id INTEGER NOT NULL REFERENCES manga (id) ON DELETE CASCADE, remote_id INTEGER NOT NULL, name TEXT NOT NULL, number REAL, date_uploaded INTEGER, scanlator TEXT, source_order INTEGER NOT NULL, status TEXT NOT NULL, page_count INTEGER NOT NULL DEFAULT 0, file_path TEXT, size_bytes INTEGER, error_code TEXT, error_raw TEXT, downloaded_at INTEGER, UNIQUE (manga_id, remote_id));
            ALTER TABLE manga ADD COLUMN author TEXT; ALTER TABLE manga ADD COLUMN artist TEXT; ALTER TABLE manga ADD COLUMN description TEXT; ALTER TABLE manga ADD COLUMN genres TEXT; ALTER TABLE manga ADD COLUMN status TEXT; ALTER TABLE manga ADD COLUMN url TEXT;
            ALTER TABLE manga ADD COLUMN series TEXT; ALTER TABLE manga ADD COLUMN season INTEGER; ALTER TABLE manga ADD COLUMN season_name TEXT;
            CREATE TABLE manga_group (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, created_at INTEGER NOT NULL);
            CREATE TABLE manga_group_member (group_id INTEGER NOT NULL REFERENCES manga_group (id) ON DELETE CASCADE, manga_id INTEGER NOT NULL REFERENCES manga (id) ON DELETE CASCADE, PRIMARY KEY (group_id, manga_id));
            INSERT INTO manga (source_id, remote_id, title, created_at) VALUES ('s', 1, 'Old', 3);
            INSERT INTO chapter (manga_id, remote_id, name, source_order, status) VALUES (1, 5, 'Chapter 5', 5, 'idle');
            PRAGMA user_version = 4;`);
        old.close();
        const db = new MangaDb(path);
        expect(db.schemaVersion).toBe(15);
        expect(db.chaptersOf(1)[0]).toMatchObject({ remoteId: 5, addedAt: null });
        db.close();
    });
});

describe('MangaDb removal', () => {
    it('removes the download of a chapter: gives the file it had and keeps the chapter as one that is not downloaded', () => {
        const { db, manga } = setup();
        const saved = db.ensureChapter(manga.id, chapter(1));
        db.markDone(saved.id, '/m/Chapter 1.cbz', 1, 1);
        expect(db.removeDownload(saved.id)).toBe('/m/Chapter 1.cbz');
        expect(db.getChapter(saved.id)).toMatchObject({ id: saved.id, remoteId: 1, name: 'Chapter 1', status: 'idle', filePath: null, sizeBytes: null, downloadedAt: null, error: null });
    });

    it('removes the download of an incomplete chapter too', () => {
        const { db, manga } = setup();
        const saved = db.ensureChapter(manga.id, chapter(1));
        db.markIncomplete(saved.id, '/m/Chapter 1.cbz', 1, 3);
        expect(db.removeDownload(saved.id)).toBe('/m/Chapter 1.cbz');
        expect(db.getChapter(saved.id)).toMatchObject({ status: 'idle', filePath: null, sizeBytes: null, downloadedAt: null });
    });

    it('gives nothing, and changes nothing, for a chapter that is not downloaded or not there', () => {
        const { db, manga } = setup();
        const saved = db.ensureChapter(manga.id, chapter(1));
        db.markFailed(saved.id, 'error', { code: 'IMAGE', message: 'x' });
        expect(db.removeDownload(saved.id)).toBeNull();
        expect(db.getChapter(saved.id)).toMatchObject({ status: 'error', error: { code: 'IMAGE', message: 'x' } });
        expect(db.removeDownload(99)).toBeNull();
    });

    it('removes a manga with all its chapters and gives the files they had', () => {
        const { db, manga } = setup();
        const first = db.ensureChapter(manga.id, chapter(1));
        db.ensureChapter(manga.id, chapter(2));
        const third = db.ensureChapter(manga.id, chapter(3));
        db.markDone(first.id, '/m/1.cbz', 1, 1);
        db.markDone(third.id, '/m/3.cbz', 1, 1);
        expect(db.removeManga(manga.id).sort()).toEqual(['/m/1.cbz', '/m/3.cbz']);
        expect(db.getManga(manga.id)).toBeNull();
        expect(db.chaptersOf(manga.id)).toEqual([]);
    });

    it('does not touch the other mangas', () => {
        const { db, manga } = setup();
        const other = db.upsertManga({ ...MANGA, remoteId: 8, title: 'Other' });
        db.ensureChapter(other.id, chapter(1));
        db.removeManga(manga.id);
        expect(db.getLibraryManga(other.id)?.chapters).toHaveLength(1);
    });
});

describe('MangaDb the cover that is kept', () => {
    it('has no cover kept at first, and remembers the fingerprint of the one that is', () => {
        const { db, manga } = setup();
        expect(db.coverHash(manga.id)).toBeNull();
        db.setCoverHash(manga.id, 'a'.repeat(64));
        expect(db.coverHash(manga.id)).toBe('a'.repeat(64));
        db.setCoverHash(manga.id, null);
        expect(db.coverHash(manga.id)).toBeNull();
    });

    it('has no fingerprint for a manga that is not there', () => {
        expect(new MangaDb(':memory:').coverHash(99)).toBeNull();
    });

    it('lists the mangas that have no cover kept, the ones whose source gives none too (their cover is looked for elsewhere)', () => {
        const { db, manga } = setup();
        const other = db.upsertManga({ remoteId: 8, sourceId: '123', title: 'Bleach', thumbnailUrl: '/api/v1/manga/8/thumbnail' });
        const coverless = db.upsertManga({ remoteId: 9, sourceId: '123', title: 'No cover', thumbnailUrl: null });
        expect(db.coverless().map((item) => {
            return item.id;
        })).toEqual([manga.id, other.id, coverless.id]);
        db.setCoverHash(manga.id, 'b'.repeat(64));
        db.setCoverHash(coverless.id, 'd'.repeat(64));
        expect(db.coverless().map((item) => {
            return item.id;
        })).toEqual([other.id]);
    });

    it('changes where the cover is on the source, keeping the cover that is kept', () => {
        const { db, manga } = setup();
        db.setCoverHash(manga.id, 'c'.repeat(64));
        db.setThumbnail(manga.id, '/api/v1/manga/7/thumbnail?new');
        expect(db.getManga(manga.id)?.thumbnailUrl).toBe('/api/v1/manga/7/thumbnail?new');
        expect(db.coverHash(manga.id)).toBe('c'.repeat(64));
        db.setThumbnail(manga.id, null);
        expect(db.getManga(manga.id)?.thumbnailUrl).toBeNull();
    });

    it('adds the column to a library made before the covers were kept', () => {
        const path = join(makeTempDir(), 'old.db');
        const old = new DatabaseSync(path);
        old.exec(`CREATE TABLE manga (id INTEGER PRIMARY KEY AUTOINCREMENT, source_id TEXT NOT NULL, remote_id INTEGER NOT NULL, title TEXT NOT NULL, thumbnail_url TEXT, created_at INTEGER NOT NULL, UNIQUE (source_id, remote_id));
            CREATE TABLE chapter (id INTEGER PRIMARY KEY AUTOINCREMENT, manga_id INTEGER NOT NULL REFERENCES manga (id) ON DELETE CASCADE, remote_id INTEGER NOT NULL, name TEXT NOT NULL, number REAL, date_uploaded INTEGER, scanlator TEXT, source_order INTEGER NOT NULL, status TEXT NOT NULL, page_count INTEGER NOT NULL DEFAULT 0, file_path TEXT, size_bytes INTEGER, error_code TEXT, error_raw TEXT, downloaded_at INTEGER, UNIQUE (manga_id, remote_id));
            ALTER TABLE manga ADD COLUMN author TEXT; ALTER TABLE manga ADD COLUMN artist TEXT; ALTER TABLE manga ADD COLUMN description TEXT; ALTER TABLE manga ADD COLUMN genres TEXT; ALTER TABLE manga ADD COLUMN status TEXT; ALTER TABLE manga ADD COLUMN url TEXT;
            ALTER TABLE manga ADD COLUMN series TEXT; ALTER TABLE manga ADD COLUMN season INTEGER; ALTER TABLE manga ADD COLUMN season_name TEXT;
            CREATE TABLE manga_group (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, created_at INTEGER NOT NULL);
            CREATE TABLE manga_group_member (group_id INTEGER NOT NULL REFERENCES manga_group (id) ON DELETE CASCADE, manga_id INTEGER NOT NULL REFERENCES manga (id) ON DELETE CASCADE, PRIMARY KEY (group_id, manga_id));
            ALTER TABLE chapter ADD COLUMN added_at INTEGER;
            INSERT INTO manga (source_id, remote_id, title, thumbnail_url, created_at) VALUES ('s', 1, 'Old', '/api/v1/manga/1/thumbnail', 3);
            PRAGMA user_version = 5;`);
        old.close();
        const db = new MangaDb(path);
        expect(db.schemaVersion).toBe(15);
        expect(db.coverHash(1)).toBeNull();
        expect(db.coverless().map((item) => {
            return item.title;
        })).toEqual(['Old']);
        db.close();
    });
});

describe('MangaDb the history of new chapters', () => {
    function updatesSetup() {
        let clock = 1000;
        const db = new MangaDb(':memory:', () => {
            clock += 10;
            return clock;
        });
        return { db, manga: db.upsertManga(MANGA) };
    }

    it('writes nothing for the chapters a manga comes with', () => {
        const { db, manga } = updatesSetup();
        db.registerChapters(manga.id, [chapter(1), chapter(2)]);
        expect(db.updates()).toEqual([]);
    });

    it('writes the chapters that arrive later, each with how it came, and not the ones it had', () => {
        const { db, manga } = updatesSetup();
        db.registerChapters(manga.id, [chapter(1), chapter(2)]);
        db.registerChapters(manga.id, [chapter(1), chapter(2), chapter(3)], 'auto');
        db.registerChapters(manga.id, [chapter(4)], true);
        db.registerChapters(manga.id, [chapter(5)], 'move');
        expect(
            db.updates().map((entry) => {
                return [entry.chapterRemoteId, entry.origin];
            })
        ).toEqual([
            [5, 'move'],
            [4, 'manual'],
            [3, 'auto']
        ]);
    });

    it('does not write again a chapter that was written already, even if it arrives again with another origin', () => {
        const { db, manga } = updatesSetup();
        db.registerChapters(manga.id, [chapter(1)]);
        db.registerChapters(manga.id, [chapter(2)], 'auto');
        db.registerChapters(manga.id, [chapter(2)], 'manual');
        expect(db.updates()).toHaveLength(1);
        expect(db.updates()[0]?.origin).toBe('auto');
    });

    it('gives the manga, the chapter and the times of each entry, the newest first', () => {
        const { db, manga } = updatesSetup();
        db.registerChapters(manga.id, [chapter(1)]);
        db.registerChapters(manga.id, [chapter(2, { name: 'Second', number: 2, dateUploaded: 1700000000000, sourceOrder: 2 })], 'auto');
        const saved = db.findChapter(manga.id, 2)!;
        db.markDone(saved.id, '/m/2.cbz', 1, 1);
        expect(db.updates()).toEqual([
            {
                id: expect.any(Number),
                mangaId: manga.id,
                mangaTitle: 'One Piece',
                thumbnailUrl: 'http://127.0.0.1:1/t.jpg',
                chapterId: saved.id,
                chapterRemoteId: 2,
                chapterName: 'Second',
                chapterNumber: 2,
                dateUploaded: 1700000000000,
                foundAt: saved.addedAt! + 10,
                origin: 'auto',
                status: 'done'
            }
        ]);
    });

    it('lists the newest of several mangas first, and only as many as asked', () => {
        const { db, manga } = updatesSetup();
        const other = db.upsertManga({ remoteId: 8, sourceId: '123', title: 'Bleach', thumbnailUrl: null });
        db.registerChapters(manga.id, [chapter(1)]);
        db.registerChapters(other.id, [chapter(1)]);
        db.registerChapters(manga.id, [chapter(2)], 'auto');
        db.registerChapters(other.id, [chapter(2)], 'auto');
        db.registerChapters(manga.id, [chapter(3)], 'auto');
        expect(
            db.updates().map((entry) => {
                return `${entry.mangaTitle} ${entry.chapterRemoteId}`;
            })
        ).toEqual(['One Piece 3', 'Bleach 2', 'One Piece 2']);
        expect(db.updates(2)).toHaveLength(2);
    });

    it('keeps only the latest ones', () => {
        const { db, manga } = updatesSetup();
        db.registerChapters(manga.id, [chapter(1)]);
        const many = Array.from({ length: MAX_UPDATES_KEPT + 20 }, (_item, index) => {
            return chapter(100 + index);
        });
        db.registerChapters(manga.id, many, 'auto');
        expect(db.updates(MAX_UPDATES_KEPT + 50)).toHaveLength(MAX_UPDATES_KEPT);
    });

    it('forgets the entries of a manga that leaves the library, and of a chapter that goes in a move to another source', () => {
        const { db, manga } = updatesSetup();
        db.registerChapters(manga.id, [chapter(1)]);
        db.registerChapters(manga.id, [chapter(2)], 'auto');
        db.moveToSource(manga.id, { manga: { remoteId: 70, sourceId: '999', title: 'One Piece', thumbnailUrl: null }, details: null, chapters: [chapter(1)] });
        expect(db.updates()).toEqual([]);
        db.registerChapters(manga.id, [chapter(9)], 'auto');
        db.removeManga(manga.id);
        expect(db.updates()).toEqual([]);
    });

    it('writes the chapters a move to another source brings as having come with the move', () => {
        const { db, manga } = updatesSetup();
        db.registerChapters(manga.id, [chapter(1)]);
        db.moveToSource(manga.id, { manga: { remoteId: 70, sourceId: '999', title: 'One Piece', thumbnailUrl: null }, details: null, chapters: [chapter(1), chapter(2)] });
        expect(
            db.updates().map((entry) => {
                return [entry.chapterRemoteId, entry.origin];
            })
        ).toEqual([[2, 'move']]);
    });

    it('clears the list', () => {
        const { db, manga } = updatesSetup();
        db.registerChapters(manga.id, [chapter(1)]);
        db.registerChapters(manga.id, [chapter(2)], 'auto');
        db.clearUpdates();
        expect(db.updates()).toEqual([]);
        expect(db.chaptersOf(manga.id)).toHaveLength(2);
    });

    it('reads an origin it does not know as manual', () => {
        const { db, manga } = updatesSetup();
        db.registerChapters(manga.id, [chapter(1)]);
        db.registerChapters(manga.id, [chapter(2)], 'auto');
        const raw = (db as unknown as { db: { exec: (sql: string) => void } }).db;
        raw.exec(`UPDATE chapter_update SET origin = 'weird'`);
        expect(db.updates()[0]?.origin).toBe('manual');
    });
});

describe('MangaDb the history of reading', () => {
    const RECORD = { sourceId: '123', mangaRemoteId: 7, title: 'One Piece', thumbnailUrl: '/api/v1/manga/7/thumbnail', chapterRemoteId: 11, chapterName: 'Romance Dawn', chapterNumber: 1, page: 3, pageCount: 20 };

    function readingSetup() {
        let clock = 5000;
        const db = new MangaDb(':memory:', () => {
            clock += 10;
            return clock;
        });
        return db;
    }

    it('keeps where the user is in a manga, for a manga that is not in the library too', () => {
        const db = readingSetup();
        db.recordReading(RECORD);
        expect(db.readingHistory()).toEqual([{ ...RECORD, id: expect.any(Number), readAt: 5010, libraryMangaId: null }]);
    });

    it('keeps a manga of the library under the title of the library, whatever title the reader gives', () => {
        const db = readingSetup();
        db.upsertManga({ remoteId: 7, sourceId: '123', title: 'Title of the library', thumbnailUrl: null });
        db.recordReading({ ...RECORD, title: 'Title of the source' });
        db.recordReading({ ...RECORD, mangaRemoteId: 8, title: 'Bleach' });
        expect(
            db.readingHistory().map((entry) => {
                return [entry.mangaRemoteId, entry.title];
            })
        ).toEqual([
            [8, 'Bleach'],
            [7, 'Title of the library']
        ]);
    });

    it('says the manga is in the library when it is, by its source and number', () => {
        const db = readingSetup();
        const manga = db.upsertManga({ remoteId: 7, sourceId: '123', title: 'One Piece', thumbnailUrl: null });
        db.recordReading(RECORD);
        db.recordReading({ ...RECORD, mangaRemoteId: 8, title: 'Bleach' });
        expect(
            db.readingHistory().map((entry) => {
                return [entry.title, entry.libraryMangaId];
            })
        ).toEqual([
            ['Bleach', null],
            ['One Piece', manga.id]
        ]);
    });

    it('has one line for each manga, which follows the chapter and the page, and goes to the top', () => {
        const db = readingSetup();
        db.recordReading(RECORD);
        db.recordReading({ ...RECORD, mangaRemoteId: 8, title: 'Bleach', chapterRemoteId: 1 });
        db.recordReading({ ...RECORD, chapterRemoteId: 12, chapterName: 'Second', chapterNumber: 2, page: 0, pageCount: 18, title: 'One Piece (new title)', thumbnailUrl: null });
        expect(db.readingHistory()).toEqual([
            { id: expect.any(Number), sourceId: '123', mangaRemoteId: 7, title: 'One Piece (new title)', thumbnailUrl: null, chapterRemoteId: 12, chapterName: 'Second', chapterNumber: 2, page: 0, pageCount: 18, readAt: 5030, libraryMangaId: null },
            expect.objectContaining({ title: 'Bleach', readAt: 5020 })
        ]);
    });

    it('keeps the same manga of two sources apart', () => {
        const db = readingSetup();
        db.recordReading(RECORD);
        db.recordReading({ ...RECORD, sourceId: '999' });
        expect(db.readingHistory()).toHaveLength(2);
    });

    it('lists only as many as asked, and keeps only the latest', () => {
        const db = readingSetup();
        for (let index = 1; index <= MAX_READING_KEPT + 10; index += 1) {
            db.recordReading({ ...RECORD, mangaRemoteId: index, title: `Manga ${String(index)}` });
        }
        expect(db.readingHistory(MAX_READING_KEPT + 50)).toHaveLength(MAX_READING_KEPT);
        expect(db.readingHistory(3)).toHaveLength(3);
        expect(db.readingHistory()[0]?.title).toBe(`Manga ${String(MAX_READING_KEPT + 10)}`);
    });

    it('lists every reading it keeps when no limit is asked, so the oldest kept one is still there', () => {
        const db = readingSetup();
        for (let index = 1; index <= MAX_READING_KEPT + 10; index += 1) {
            db.recordReading({ ...RECORD, mangaRemoteId: index, title: `Manga ${String(index)}` });
        }
        const history = db.readingHistory();
        expect(history).toHaveLength(MAX_READING_KEPT);
        expect(history[0]?.title).toBe(`Manga ${String(MAX_READING_KEPT + 10)}`);
        expect(history[MAX_READING_KEPT - 1]?.title).toBe('Manga 11');
    });

    it('removes a line, or all of them', () => {
        const db = readingSetup();
        db.recordReading(RECORD);
        db.recordReading({ ...RECORD, mangaRemoteId: 8, title: 'Bleach' });
        db.removeReading(db.readingHistory()[0]!.id);
        expect(
            db.readingHistory().map((entry) => {
                return entry.title;
            })
        ).toEqual(['One Piece']);
        db.removeReading(9999);
        expect(db.readingHistory()).toHaveLength(1);
        db.clearReading();
        expect(db.readingHistory()).toEqual([]);
    });

    it('keeps the lines of a manga that leaves the library', () => {
        const db = readingSetup();
        const manga = db.upsertManga({ remoteId: 7, sourceId: '123', title: 'One Piece', thumbnailUrl: null });
        db.recordReading(RECORD);
        db.removeManga(manga.id);
        expect(db.readingHistory()[0]?.libraryMangaId).toBeNull();
        expect(db.readingHistory()).toHaveLength(1);
    });

    it('forgets the line of a manga when it moves to another source, whose chapters are numbered differently', () => {
        const db = readingSetup();
        const manga = db.upsertManga({ remoteId: 7, sourceId: '123', title: 'One Piece', thumbnailUrl: null });
        db.registerChapters(manga.id, [chapter(11)]);
        db.recordReading(RECORD);
        db.recordReading({ ...RECORD, mangaRemoteId: 8, title: 'Bleach' });
        db.moveToSource(manga.id, { manga: { remoteId: 70, sourceId: '999', title: 'One Piece', thumbnailUrl: null }, details: null, chapters: [chapter(11)] });
        expect(
            db.readingHistory().map((entry) => {
                return entry.title;
            })
        ).toEqual(['Bleach']);
    });
});

describe('MangaDb the tables of the histories in a library made before them', () => {
    it('adds them, empty, to a library of the version before', () => {
        const path = join(makeTempDir(), 'before.db');
        const old = new DatabaseSync(path);
        old.exec(`CREATE TABLE manga (id INTEGER PRIMARY KEY AUTOINCREMENT, source_id TEXT NOT NULL, remote_id INTEGER NOT NULL, title TEXT NOT NULL, thumbnail_url TEXT, created_at INTEGER NOT NULL, UNIQUE (source_id, remote_id));
            CREATE TABLE chapter (id INTEGER PRIMARY KEY AUTOINCREMENT, manga_id INTEGER NOT NULL REFERENCES manga (id) ON DELETE CASCADE, remote_id INTEGER NOT NULL, name TEXT NOT NULL, number REAL, date_uploaded INTEGER, scanlator TEXT, source_order INTEGER NOT NULL, status TEXT NOT NULL, page_count INTEGER NOT NULL DEFAULT 0, file_path TEXT, size_bytes INTEGER, error_code TEXT, error_raw TEXT, downloaded_at INTEGER, UNIQUE (manga_id, remote_id));
            ALTER TABLE manga ADD COLUMN author TEXT; ALTER TABLE manga ADD COLUMN artist TEXT; ALTER TABLE manga ADD COLUMN description TEXT; ALTER TABLE manga ADD COLUMN genres TEXT; ALTER TABLE manga ADD COLUMN status TEXT; ALTER TABLE manga ADD COLUMN url TEXT;
            ALTER TABLE manga ADD COLUMN series TEXT; ALTER TABLE manga ADD COLUMN season INTEGER; ALTER TABLE manga ADD COLUMN season_name TEXT;
            CREATE TABLE manga_group (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, created_at INTEGER NOT NULL);
            CREATE TABLE manga_group_member (group_id INTEGER NOT NULL REFERENCES manga_group (id) ON DELETE CASCADE, manga_id INTEGER NOT NULL REFERENCES manga (id) ON DELETE CASCADE, PRIMARY KEY (group_id, manga_id));
            ALTER TABLE chapter ADD COLUMN added_at INTEGER;
            ALTER TABLE manga ADD COLUMN cover_hash TEXT;
            INSERT INTO manga (source_id, remote_id, title, created_at) VALUES ('s', 1, 'Old', 3);
            PRAGMA user_version = 6;`);
        old.close();
        const db = new MangaDb(path);
        expect(db.schemaVersion).toBe(15);
        expect(db.updates()).toEqual([]);
        expect(db.readingHistory()).toEqual([]);
        db.recordReading({ sourceId: 's', mangaRemoteId: 1, title: 'Old', thumbnailUrl: null, chapterRemoteId: 2, chapterName: '', chapterNumber: null, page: 0, pageCount: 1 });
        expect(db.readingHistory()[0]?.libraryMangaId).toBe(1);
        db.close();
    });
});

describe('MangaDb the order of the groups in a library made before it', () => {
    it('gives the groups that were there the alphabetical order they had, and goes on from it', () => {
        const path = join(makeTempDir(), 'before-order.db');
        const old = new DatabaseSync(path);
        old.exec(`CREATE TABLE manga (id INTEGER PRIMARY KEY AUTOINCREMENT, source_id TEXT NOT NULL, remote_id INTEGER NOT NULL, title TEXT NOT NULL, thumbnail_url TEXT, created_at INTEGER NOT NULL, UNIQUE (source_id, remote_id));
            CREATE TABLE chapter (id INTEGER PRIMARY KEY AUTOINCREMENT, manga_id INTEGER NOT NULL REFERENCES manga (id) ON DELETE CASCADE, remote_id INTEGER NOT NULL, name TEXT NOT NULL, number REAL, date_uploaded INTEGER, scanlator TEXT, source_order INTEGER NOT NULL, status TEXT NOT NULL, page_count INTEGER NOT NULL DEFAULT 0, file_path TEXT, size_bytes INTEGER, error_code TEXT, error_raw TEXT, downloaded_at INTEGER, UNIQUE (manga_id, remote_id));
            ALTER TABLE manga ADD COLUMN author TEXT; ALTER TABLE manga ADD COLUMN artist TEXT; ALTER TABLE manga ADD COLUMN description TEXT; ALTER TABLE manga ADD COLUMN genres TEXT; ALTER TABLE manga ADD COLUMN status TEXT; ALTER TABLE manga ADD COLUMN url TEXT;
            ALTER TABLE manga ADD COLUMN series TEXT; ALTER TABLE manga ADD COLUMN season INTEGER; ALTER TABLE manga ADD COLUMN season_name TEXT;
            CREATE TABLE manga_group (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, created_at INTEGER NOT NULL);
            CREATE TABLE manga_group_member (group_id INTEGER NOT NULL REFERENCES manga_group (id) ON DELETE CASCADE, manga_id INTEGER NOT NULL REFERENCES manga (id) ON DELETE CASCADE, PRIMARY KEY (group_id, manga_id));
            ALTER TABLE chapter ADD COLUMN added_at INTEGER;
            ALTER TABLE manga ADD COLUMN cover_hash TEXT;
            CREATE TABLE chapter_update (id INTEGER PRIMARY KEY AUTOINCREMENT, manga_id INTEGER NOT NULL REFERENCES manga (id) ON DELETE CASCADE, chapter_id INTEGER NOT NULL REFERENCES chapter (id) ON DELETE CASCADE, found_at INTEGER NOT NULL, origin TEXT NOT NULL);
            CREATE TABLE reading_history (id INTEGER PRIMARY KEY AUTOINCREMENT, source_id TEXT NOT NULL, manga_remote_id INTEGER NOT NULL, title TEXT NOT NULL, thumbnail_url TEXT, chapter_remote_id INTEGER NOT NULL, chapter_name TEXT NOT NULL, chapter_number REAL, page INTEGER NOT NULL, page_count INTEGER NOT NULL, read_at INTEGER NOT NULL, UNIQUE (source_id, manga_remote_id));
            INSERT INTO manga_group (name, created_at) VALUES ('Manhwas', 1), ('mangas', 2), ('Favorites', 3), ('Mangas', 4);
            PRAGMA user_version = 7;`);
        old.close();
        const db = new MangaDb(path);
        expect(db.schemaVersion).toBe(15);
        expect(
            db.listGroups().map((group) => {
                return group.name;
            })
        ).toEqual(['Favorites', 'mangas', 'Mangas', 'Manhwas']);
        const added = db.createGroup('Zeta')!;
        expect(db.listGroups().at(-1)).toEqual(added);
        const favorites = db.listGroups()[0]!;
        expect(db.moveGroup(favorites.id, 'down')).toBe(true);
        expect(db.listGroups()[1]).toEqual(favorites);
        db.close();
    });
});

describe('MangaDb chapter auto-retry', () => {
    it('adds the chapter_auto_retry table when upgrading from version 11', () => {
        const path = join(makeTempDir(), 'v11.db');
        const before = new MangaDb(path);
        const manga = before.upsertManga(MANGA);
        const ch = before.ensureChapter(manga.id, chapter(1));
        before.close();
        const raw = new DatabaseSync(path);
        raw.exec('DROP INDEX manga_group_member_manga; DROP INDEX chapter_volume; ALTER TABLE chapter DROP COLUMN relative_path; ALTER TABLE chapter DROP COLUMN volume_id; DROP TABLE chapter_auto_retry; PRAGMA user_version = 11;');
        raw.close();

        const upgraded = new MangaDb(path);
        expect(upgraded.schemaVersion).toBe(15);
        upgraded.enableAutoRetry(ch.id);
        expect(upgraded.getAutoRetry(ch.id)).toEqual({ chapterId: ch.id, attempts: 0, nextRetryAt: null });
        upgraded.close();

        const check = new DatabaseSync(path);
        const columns = (check.prepare('PRAGMA table_info(chapter_auto_retry)').all() as Array<{ name: string }>).map((column) => {
            return column.name;
        });
        expect(columns).toEqual(['chapter_id', 'attempts', 'next_retry_at']);
        check.close();
    });

    it('enables, schedules, clears schedule, resets on re-enable and removes auto-retry records', () => {
        const { db, manga } = setup();
        const ch = db.ensureChapter(manga.id, chapter(1));
        expect(db.getAutoRetry(ch.id)).toBeNull();

        db.enableAutoRetry(ch.id);
        expect(db.getAutoRetry(ch.id)).toEqual({ chapterId: ch.id, attempts: 0, nextRetryAt: null });

        db.scheduleAutoRetry(ch.id, 3, 99_000);
        expect(db.getAutoRetry(ch.id)).toEqual({ chapterId: ch.id, attempts: 3, nextRetryAt: 99_000 });

        db.clearAutoRetrySchedule(ch.id);
        expect(db.getAutoRetry(ch.id)).toEqual({ chapterId: ch.id, attempts: 3, nextRetryAt: null });

        db.enableAutoRetry(ch.id);
        expect(db.getAutoRetry(ch.id)).toEqual({ chapterId: ch.id, attempts: 0, nextRetryAt: null });

        db.removeAutoRetry(ch.id);
        expect(db.getAutoRetry(ch.id)).toBeNull();
    });

    it('returns only errored chapters with auto-retry ordered by manga, sourceOrder and id', () => {
        const { db, manga } = setup();
        const other = db.upsertManga({ ...MANGA, remoteId: 8, title: 'Bleach' });
        const chLate = db.ensureChapter(manga.id, chapter(10, { sourceOrder: 20 }));
        const chEarlyFirst = db.ensureChapter(manga.id, chapter(11, { sourceOrder: 5 }));
        const chEarlySecond = db.ensureChapter(manga.id, chapter(15, { sourceOrder: 5 }));
        const chManualError = db.ensureChapter(manga.id, chapter(16, { sourceOrder: 1 }));
        const chDone = db.ensureChapter(manga.id, chapter(12, { sourceOrder: 1 }));
        const chIncomplete = db.ensureChapter(manga.id, chapter(13, { sourceOrder: 2 }));
        const chPaused = db.ensureChapter(manga.id, chapter(14, { sourceOrder: 3 }));
        const chOther = db.ensureChapter(other.id, chapter(1, { sourceOrder: 1 }));

        [chLate, chEarlyFirst, chEarlySecond, chDone, chIncomplete, chPaused, chOther].forEach((item) => {
            db.enableAutoRetry(item.id);
        });
        db.markFailed(chLate.id, 'error', { code: 'REQUEST_FAILED', message: 'late' });
        db.scheduleAutoRetry(chLate.id, 2, 20_000);
        db.markFailed(chEarlyFirst.id, 'error', { code: 'EMPTY_CHAPTER', message: 'early 1' });
        db.scheduleAutoRetry(chEarlyFirst.id, 1, 10_000);
        db.markFailed(chEarlySecond.id, 'error', { code: 'EMPTY_CHAPTER', message: 'early 2' });
        db.scheduleAutoRetry(chEarlySecond.id, 1, 12_000);
        db.markFailed(chManualError.id, 'error', { code: 'REQUEST_FAILED', message: 'manual' });
        db.markDone(chDone.id, '/m/12.cbz', 100, 5);
        db.markIncomplete(chIncomplete.id, '/m/13.cbz', 100, 5);
        db.markPaused(chPaused.id);
        db.markFailed(chOther.id, 'error', { code: 'IMAGE', message: 'bad' });

        expect(
            db.autoRetryChapters().map((entry) => {
                return {
                    id: entry.chapter.id,
                    status: entry.chapter.status,
                    error: entry.chapter.error,
                    retry: entry.retry
                };
            })
        ).toEqual([
            {
                id: chEarlyFirst.id,
                status: 'error',
                error: { code: 'EMPTY_CHAPTER', message: 'early 1' },
                retry: { chapterId: chEarlyFirst.id, attempts: 1, nextRetryAt: 10_000 }
            },
            {
                id: chEarlySecond.id,
                status: 'error',
                error: { code: 'EMPTY_CHAPTER', message: 'early 2' },
                retry: { chapterId: chEarlySecond.id, attempts: 1, nextRetryAt: 12_000 }
            },
            {
                id: chLate.id,
                status: 'error',
                error: { code: 'REQUEST_FAILED', message: 'late' },
                retry: { chapterId: chLate.id, attempts: 2, nextRetryAt: 20_000 }
            },
            {
                id: chOther.id,
                status: 'error',
                error: { code: 'IMAGE', message: 'bad' },
                retry: { chapterId: chOther.id, attempts: 0, nextRetryAt: null }
            }
        ]);
    });

    it('prunes auto-retry rows for done, incomplete and cancelled chapters while keeping errored, queued and paused ones', () => {
        const { db, manga } = setup();
        const chError = db.ensureChapter(manga.id, chapter(1));
        const chQueued = db.ensureChapter(manga.id, chapter(2));
        const chPaused = db.ensureChapter(manga.id, chapter(3));
        const chDone = db.ensureChapter(manga.id, chapter(4));
        const chIncomplete = db.ensureChapter(manga.id, chapter(5));
        const chCancelled = db.ensureChapter(manga.id, chapter(6));

        [chError, chQueued, chPaused, chDone, chIncomplete, chCancelled].forEach((item) => {
            db.enableAutoRetry(item.id);
        });
        db.markFailed(chError.id, 'error', { code: 'REQUEST_FAILED', message: 'err' });
        db.markQueued(chQueued.id);
        db.markPaused(chPaused.id);
        db.markDone(chDone.id, '/m/4.cbz', 10, 1);
        db.markIncomplete(chIncomplete.id, '/m/5.cbz', 10, 1);
        db.markFailed(chCancelled.id, 'cancelled', null);

        db.pruneFinishedAutoRetries();

        expect(db.getAutoRetry(chError.id)).toEqual({ chapterId: chError.id, attempts: 0, nextRetryAt: null });
        expect(db.getAutoRetry(chQueued.id)).toEqual({ chapterId: chQueued.id, attempts: 0, nextRetryAt: null });
        expect(db.getAutoRetry(chPaused.id)).toEqual({ chapterId: chPaused.id, attempts: 0, nextRetryAt: null });
        expect(db.getAutoRetry(chDone.id)).toBeNull();
        expect(db.getAutoRetry(chIncomplete.id)).toBeNull();
        expect(db.getAutoRetry(chCancelled.id)).toBeNull();
    });

    it('cascades deletion of auto-retry rows when a manga is removed or chapters are dropped in source migration', () => {
        const { db, manga } = setup();
        const chKeep = db.ensureChapter(manga.id, chapter(1));
        const chDrop = db.ensureChapter(manga.id, chapter(2));
        db.enableAutoRetry(chKeep.id);
        db.enableAutoRetry(chDrop.id);

        db.moveToSource(manga.id, {
            manga: { remoteId: 77, sourceId: '999', title: 'One Piece', thumbnailUrl: null },
            details: null,
            chapters: [chapter(1)]
        });
        expect(db.getAutoRetry(chDrop.id)).toBeNull();
        expect(db.getAutoRetry(chKeep.id)).toEqual({ chapterId: chKeep.id, attempts: 0, nextRetryAt: null });

        db.removeManga(manga.id);
        expect(db.getAutoRetry(chKeep.id)).toBeNull();
    });
});

describe('MangaDb batch lookups and index', () => {
    it('uses the manga_group_member_manga index when reading groups of a manga', () => {
        const path = join(makeTempDir(), 'index.db');
        const db = new MangaDb(path);
        const manga = db.upsertManga(MANGA);
        const group = db.createGroup('Favorites')!;
        db.setGroupMembers(group.id, [manga.id], true);
        expect(db.groupIdsOf(manga.id)).toEqual([group.id]);
        db.close();

        const raw = new DatabaseSync(path);
        const plan = raw.prepare('EXPLAIN QUERY PLAN SELECT group_id FROM manga_group_member WHERE manga_id = ? ORDER BY group_id').all(manga.id) as Array<{ detail: string }>;
        raw.close();
        expect(plan.some((row) => {
            return row.detail.includes('manga_group_member_manga');
        })).toBe(true);
    });

    it('returns cover hashes, chapter locations per manga and full batched list', () => {
        const { db, manga } = setup();
        const second = db.upsertManga({ sourceId: '1', remoteId: 2, title: 'Bleach', thumbnailUrl: null });
        const firstGroup = db.createGroup('Shonen')!;
        const secondGroup = db.createGroup('Favorites')!;
        db.setGroupMembers(firstGroup.id, [manga.id, second.id], true);
        db.setGroupMembers(secondGroup.id, [manga.id], true);
        db.setCoverHash(manga.id, 'hash-one');
        const ch1 = db.ensureChapter(manga.id, chapter(1));
        const chIncomplete = db.ensureChapter(manga.id, chapter(3));
        const chIdle = db.ensureChapter(manga.id, chapter(4));
        const ch2 = db.ensureChapter(second.id, chapter(2));
        db.markDone(ch1.id, '/m/1.cbz', 10, 5, { volumeId: 'primary', relativePath: '1.cbz' });
        db.markIncomplete(chIncomplete.id, '/m/3.cbz', 15, 7, { volumeId: 'primary', relativePath: '3.cbz' });
        db.markDone(ch2.id, '/m/2.cbz', 20, 8, { volumeId: 'primary', relativePath: '2.cbz' });

        expect(db.coverHashes()).toEqual(new Map([[manga.id, 'hash-one']]));
        expect(db.chapterLocationsOfManga(manga.id)).toEqual([
            { chapterId: ch1.id, mangaId: manga.id, volumeId: 'primary', relativePath: '1.cbz', filePath: '/m/1.cbz', sizeBytes: 10 },
            { chapterId: chIncomplete.id, mangaId: manga.id, volumeId: 'primary', relativePath: '3.cbz', filePath: '/m/3.cbz', sizeBytes: 15 }
        ]);
        expect(db.list()).toEqual([
            {
                ...db.getManga(second.id)!,
                groupIds: [firstGroup.id],
                chapters: [db.getChapter(ch2.id)!]
            },
            {
                ...db.getManga(manga.id)!,
                groupIds: [firstGroup.id, secondGroup.id],
                chapters: [db.getChapter(chIdle.id)!, db.getChapter(chIncomplete.id)!, db.getChapter(ch1.id)!]
            }
        ]);
        expect(new MangaDb(':memory:').list()).toEqual([]);
    });
});
