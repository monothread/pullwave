import { MANGA_AUTO_RETRY_INTERVAL_MS, MANGA_AUTO_RETRY_MAX_ATTEMPTS } from '@shared/manga';
import type { MangaChapter, MangaDetails, MangaDownloadRequest, MangaError, MangaJob, MangaOutputFormat } from '@shared/manga';
import type { ChapterDownloadHandle, ChapterDownloadOptions, ChapterRunResult, ChapterDownloadResult } from '@main/services/manga/mangaChapterDownloader';
import { MangaDb } from '@main/services/manga/mangaDb';
import { chapterWorkDirectory } from '@main/services/manga/mangaFiles';
import { MANGA_DOWNLOAD_LIMITS, MAX_TRIES, MangaDownloadQueue, RATE_REPORT_INTERVAL_MS, type MangaDownloadLimits, type MangaQueueSettings } from '@main/services/manga/mangaDownloadQueue';

type Result = ChapterRunResult<ChapterDownloadResult>;

interface Download {
    options: ChapterDownloadOptions;
    cancel: ReturnType<typeof vi.fn>;
    finish: (result: Result) => void;
}

const DOWNLOADS = '/home/me/Downloads';
const DETAILS: MangaDetails = {
    remoteId: 7,
    sourceId: 'src-a',
    title: 'One Piece',
    thumbnailUrl: null,
    url: null,
    author: 'Oda',
    artist: null,
    description: 'Pirates',
    genres: ['Action'],
    status: 'ongoing'
};

function chapter(remoteId: number, overrides: Partial<MangaChapter> = {}): MangaChapter {
    return { remoteId, name: `Chapter ${remoteId}`, number: remoteId, dateUploaded: null, scanlator: null, sourceOrder: remoteId, ...overrides };
}

function request(chapters: MangaChapter[], overrides: Partial<MangaDownloadRequest> = {}): MangaDownloadRequest {
    return { manga: { remoteId: 7, sourceId: 'src-a', title: 'One Piece', thumbnailUrl: null }, details: null, chapters, ...overrides };
}

function setup(
    settings: Partial<MangaQueueSettings> = {},
    system: {
        platform?: NodeJS.Platform;
        existing?: string[];
        failDirectory?: boolean;
        pages?: Record<string, number>;
        db?: MangaDb;
        limits?: MangaDownloadLimits | null;
        autoRetryIntervalMs?: number;
        autoRetryMaxAttempts?: number;
    } = {}
) {
    const db =
        system.db ??
        new MangaDb(':memory:', () => {
            return 1000;
        });
    const counted: string[] = [];
    const downloads: Download[] = [];
    const updates: MangaJob[] = [];
    const removed: string[] = [];
    const ensured: string[] = [];
    const state = { settings: { mangaDirectory: '', mangaFormat: 'cbz' as MangaOutputFormat, ...settings }, libraryChanges: 0, entryChanges: [] as number[], existing: [...(system.existing ?? [])] };
    const heldChanges: boolean[] = [];
    const clock = { now: 0 };
    const queue = new MangaDownloadQueue({
        db,
        download: (options): ChapterDownloadHandle => {
            let finish: (result: Result) => void = () => {
                return undefined;
            };
            const result = new Promise<Result>((resolve) => {
                finish = resolve;
            });
            const cancel = vi.fn();
            downloads.push({ options, cancel, finish });
            return { result, cancel };
        },
        getSettings: () => {
            return state.settings;
        },
        defaultDownloadDir: DOWNLOADS,
        platform: system.platform ?? 'linux',
        ensureDirectory: (path) => {
            if (system.failDirectory === true) {
                throw new Error('EACCES: permission denied');
            }
            ensured.push(path);
        },
        pathExists: (path) => {
            return state.existing.includes(path);
        },
        removePath: (path) => {
            removed.push(path);
        },
        countCompletePages: (workDirectory) => {
            counted.push(workDirectory);
            return system.pages?.[workDirectory] ?? 0;
        },
        onJobUpdate: (job) => {
            updates.push(job);
        },
        onLibraryChanged: () => {
            state.libraryChanges += 1;
        },
        onLibraryEntryChanged: (mangaId) => {
            state.entryChanges.push(mangaId);
        },
        onHeldChange: (held) => {
            heldChanges.push(held);
        },
        now: () => {
            return clock.now;
        },
        ...(system.autoRetryIntervalMs === undefined ? {} : { autoRetryIntervalMs: system.autoRetryIntervalMs }),
        ...(system.autoRetryMaxAttempts === undefined ? {} : { autoRetryMaxAttempts: system.autoRetryMaxAttempts }),
        ...(system.limits === null ? {} : { limits: system.limits ?? { sources: 2, perSource: 1 } })
    });
    return { db, queue, downloads, updates, removed, ensured, state, counted, heldChanges, clock };
}

function libraryWith(chapters: MangaChapter[]): { db: MangaDb; mangaId: number } {
    const db = new MangaDb(':memory:', () => {
        return 1000;
    });
    const manga = db.upsertManga({ remoteId: 7, sourceId: 'src-a', title: 'One Piece', thumbnailUrl: null });
    db.registerChapters(manga.id, chapters);
    return { db, mangaId: manga.id };
}

const ONE_PIECE = `${DOWNLOADS}/Pullwave Manga/One Piece`;

async function flush(): Promise<void> {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
}

const DONE = (filePath: string): Result => {
    return { status: 'done', value: { filePath, sizeBytes: 4096, pageCount: 20, missingPages: [] } };
};

describe('MangaDownloadQueue the order of what is queued', () => {
    it('starts with the oldest chapter and goes on to the next ones, whatever order they were sent in', async () => {
        const { queue, downloads } = setup({}, { limits: { sources: 5, perSource: 1 } });
        queue.enqueue(request([chapter(3), chapter(1), chapter(2)]));
        expect(downloads.map((item) => {
            return item.options.chapterRemoteId;
        })).toEqual([1]);
        downloads[0]?.finish(DONE('/m/1.cbz'));
        await flush();
        downloads[1]?.finish(DONE('/m/2.cbz'));
        await flush();
        expect(downloads.map((item) => {
            return item.options.chapterRemoteId;
        })).toEqual([1, 2, 3]);
    });
});

describe('MangaDownloadQueue enqueue', () => {
    it('puts the manga and the chapters in the library, starts the first one and tells how it goes', () => {
        const { queue, db, downloads, updates, state } = setup();
        const library = queue.enqueue(request([chapter(1), chapter(2)], { details: DETAILS }));
        expect(library).toMatchObject({ title: 'One Piece', author: 'Oda', genres: ['Action'], status: 'ongoing' });
        expect(library?.chapters.map((item) => {
            return [item.remoteId, item.status];
        })).toEqual([[2, 'queued'], [1, 'downloading']]);
        expect(downloads).toHaveLength(1);
        expect(downloads[0]?.options).toMatchObject({
            chapterRemoteId: 1,
            seriesTitle: 'One Piece',
            chapter: expect.objectContaining({ remoteId: 1, name: 'Chapter 1', number: 1, scanlator: null }),
            details: { author: 'Oda', artist: null, description: 'Pirates', genres: ['Action'] },
            format: 'cbz',
            outputPath: `${DOWNLOADS}/Pullwave Manga/One Piece/Chapter 1.cbz`
        });
        expect(updates.map((job) => {
            return [job.chapterName, job.status];
        })).toEqual([['Chapter 1', 'queued'], ['Chapter 2', 'queued'], ['Chapter 1', 'running']]);
        expect(state.libraryChanges).toBeGreaterThan(0);
        expect(state.entryChanges).toEqual([1]);
        expect(queue.pendingCount()).toBe(2);
        expect(queue.hasRunsToEnd()).toBe(true);
        expect(db.list()).toHaveLength(1);
    });

    it('does not save details it was not given', () => {
        const { queue, db } = setup();
        queue.enqueue(request([chapter(1)]));
        expect(db.list()[0]).toMatchObject({ author: null, genres: [] });
    });

    it('leaves a chapter that is downloaded, or already waiting, as it is', () => {
        const { queue, db, downloads } = setup();
        queue.enqueue(request([chapter(1)]));
        downloads[0]?.finish(DONE('/m/1.cbz'));
        return flush().then(() => {
            queue.enqueue(request([chapter(1), chapter(2)]));
            queue.enqueue(request([chapter(2)]));
            expect(downloads.map((item) => {
                return item.options.chapterRemoteId;
            })).toEqual([1, 2]);
            expect(db.chaptersOf(1)).toHaveLength(2);
        });
    });

    it('names a chapter without a name after its number', () => {
        const { queue, updates } = setup();
        queue.enqueue(request([chapter(5, { name: '', number: 5 })]));
        expect(updates[0]?.chapterName).toBe('Chapter 5');
    });

    it('uses the folder and the format of the settings', () => {
        const { queue, downloads } = setup({ mangaDirectory: '/mnt/manga', mangaFormat: 'folder' });
        queue.enqueue(request([chapter(3)]));
        expect(downloads[0]?.options).toMatchObject({ format: 'folder', outputPath: '/mnt/manga/One Piece/Chapter 3' });
    });

    it('creates the folder of the manga before it starts', () => {
        const { queue, ensured } = setup();
        queue.enqueue(request([chapter(1)]));
        expect(ensured).toEqual([`${DOWNLOADS}/Pullwave Manga/One Piece`]);
    });

    it('gives another name to a chapter whose place is taken, also by one that is being made', () => {
        const { queue, downloads } = setup({}, { limits: { sources: 5, perSource: 1 }, existing: [`${DOWNLOADS}/Pullwave Manga/One Piece/Chapter 1.cbz`] });
        queue.enqueue(request([chapter(1), chapter(1, { remoteId: 2, scanlator: 'B' })]));
        queue.enqueue(request([chapter(1, { remoteId: 3 })], { manga: { remoteId: 8, sourceId: 'src-b', title: 'One Piece', thumbnailUrl: null } }));
        expect(downloads.map((item) => {
            return item.options.outputPath;
        })).toEqual([`${DOWNLOADS}/Pullwave Manga/One Piece/Chapter 1 (2).cbz`, `${DOWNLOADS}/Pullwave Manga/One Piece/Chapter 1 (3).cbz`]);
    });

    it('treats a work folder left by an earlier run as taking the place', () => {
        const { queue, downloads } = setup({}, { existing: [`${DOWNLOADS}/Pullwave Manga/One Piece/Chapter 1.cbz.part`] });
        queue.enqueue(request([chapter(1)]));
        expect(downloads[0]?.options.outputPath).toBe(`${DOWNLOADS}/Pullwave Manga/One Piece/Chapter 1 (2).cbz`);
    });

    it('uses the rules of Windows for the names when the files are there', () => {
        const { queue, downloads } = setup({ mangaDirectory: 'C:\\Manga' }, { platform: 'win32' });
        queue.enqueue(request([chapter(1)], { manga: { remoteId: 7, sourceId: 'src-a', title: 'CON', thumbnailUrl: null } }));
        expect(downloads[0]?.options.outputPath).toBe('C:\\Manga\\_CON\\Chapter 1.cbz');
    });
});

describe('MangaDownloadQueue while folders are moved', () => {
    it('queues what is asked but starts nothing until the folders are moved, and then starts it in the folder of the title the manga has then', () => {
        const { db, mangaId } = libraryWith([chapter(1), chapter(2)]);
        const { queue, downloads } = setup({}, { db });
        queue.setFoldersMoving(true);
        queue.downloadChapters(mangaId, [1, 2]);
        expect(downloads).toEqual([]);
        expect(queue.pendingCount()).toBe(2);
        expect(
            queue.list().map((job) => {
                return [job.chapterName, job.status];
            })
        ).toEqual([
            ['Chapter 1', 'queued'],
            ['Chapter 2', 'queued']
        ]);
        db.renameManga(mangaId, 'New Title');
        queue.setFoldersMoving(false);
        expect(
            downloads.map((item) => {
                return item.options.outputPath;
            })
        ).toEqual([`${DOWNLOADS}/Pullwave Manga/New Title/Chapter 1.cbz`]);
    });

    it('starts nothing more while folders are moved, even when a download ends, and goes on after', async () => {
        const { db, mangaId } = libraryWith([chapter(1), chapter(2)]);
        const { queue, downloads } = setup({}, { db });
        queue.downloadChapters(mangaId, [1, 2]);
        expect(downloads).toHaveLength(1);
        queue.setFoldersMoving(true);
        downloads[0]!.finish(DONE(`${ONE_PIECE}/Chapter 1.cbz`));
        await flush();
        expect(downloads).toHaveLength(1);
        queue.setFoldersMoving(false);
        expect(
            downloads.map((item) => {
                return item.options.chapterRemoteId;
            })
        ).toEqual([1, 2]);
    });
});

describe('MangaDownloadQueue concurrency', () => {
    it('downloads one chapter at a time for a source and a few sources together', () => {
        const { queue, downloads } = setup({}, { limits: { sources: 2, perSource: 1 } });
        queue.enqueue(request([chapter(1), chapter(2)]));
        queue.enqueue(request([chapter(10)], { manga: { remoteId: 8, sourceId: 'src-b', title: 'Bleach', thumbnailUrl: null } }));
        queue.enqueue(request([chapter(20)], { manga: { remoteId: 9, sourceId: 'src-c', title: 'Naruto', thumbnailUrl: null } }));
        expect(downloads.map((item) => {
            return item.options.chapterRemoteId;
        })).toEqual([1, 10]);
    });

    it('starts the next chapter of the source as soon as the one before ends', async () => {
        const { queue, downloads } = setup();
        queue.enqueue(request([chapter(1), chapter(2)]));
        downloads[0]?.finish(DONE('/m/1.cbz'));
        await flush();
        expect(downloads.map((item) => {
            return item.options.chapterRemoteId;
        })).toEqual([1, 2]);
    });

    it('does not run more than the limit', () => {
        const { queue, downloads } = setup({}, { limits: { sources: 1, perSource: 1 } });
        queue.enqueue(request([chapter(1)]));
        queue.enqueue(request([chapter(10)], { manga: { remoteId: 8, sourceId: 'src-b', title: 'Bleach', thumbnailUrl: null } }));
        expect(downloads).toHaveLength(1);
    });
});

describe('MangaDownloadQueue progress and results', () => {
    it('records the number of pages and reports the progress, skipping changes too small to see', () => {
        const { queue, downloads, updates, db } = setup();
        queue.enqueue(request([chapter(1)]));
        downloads[0]?.options.onPageCount(400);
        downloads[0]?.options.onProgress(1, 400);
        downloads[0]?.options.onProgress(2, 400);
        downloads[0]?.options.onProgress(200, 400);
        downloads[0]?.options.onProgress(400, 400);
        expect(db.chaptersOf(1)[0]?.pageCount).toBe(400);
        const progress = updates.filter((job) => {
            return job.pagesDone > 0;
        });
        expect(progress.map((job) => {
            return [job.pagesDone, job.pageCount, job.percent];
        })).toEqual([[2, 400, 0.5], [200, 400, 50], [400, 400, 100]]);
        expect(progress.at(-1)).toMatchObject({ pagesDone: 400, pageCount: 400, percent: 100, status: 'running' });
    });

    it('keeps a finished chapter in the library and out of the downloads', async () => {
        const { queue, downloads, updates, db, state } = setup();
        queue.enqueue(request([chapter(1)]));
        const before = state.libraryChanges;
        const entriesBefore = state.entryChanges.length;
        downloads[0]?.finish(DONE('/m/Chapter 1.cbz'));
        await flush();
        expect(db.chaptersOf(1)[0]).toMatchObject({ status: 'done', filePath: '/m/Chapter 1.cbz', sizeBytes: 4096, pageCount: 20, downloadedAt: 1000 });
        expect(updates.at(-1)).toMatchObject({ status: 'done', percent: 100, pagesDone: 20, pageCount: 20 });
        expect(queue.list()).toEqual([]);
        expect(state.libraryChanges).toBe(before);
        expect(state.entryChanges.slice(entriesBefore)).toEqual([1]);
        expect(queue.hasRunsToEnd()).toBe(false);
    });

    it('keeps a chapter that ended without some pages as incomplete, with its file, out of the downloads, and tells how many are missing', async () => {
        const { queue, downloads, updates, db, state, removed } = setup();
        queue.enqueue(request([chapter(1)]));
        const before = state.libraryChanges;
        const entriesBefore = state.entryChanges.length;
        downloads[0]?.finish({ status: 'done', value: { filePath: '/m/Chapter 1.cbz', sizeBytes: 2048, pageCount: 20, missingPages: [3, 7] } });
        await flush();
        expect(db.chaptersOf(1)[0]).toMatchObject({ status: 'incomplete', filePath: '/m/Chapter 1.cbz', sizeBytes: 2048, pageCount: 20, downloadedAt: 1000, error: null });
        expect(db.outputPathOf(db.chaptersOf(1)[0]!.id)).toBeNull();
        expect(updates.at(-1)).toMatchObject({ status: 'done', percent: 100, pagesDone: 20, pageCount: 20, missingPages: 2 });
        expect(queue.list()).toEqual([]);
        expect(state.libraryChanges).toBe(before);
        expect(state.entryChanges.slice(entriesBefore)).toEqual([1]);
        expect(removed).toEqual([]);
    });

    it('tells that a chapter that is whole misses no page', async () => {
        const { queue, downloads, updates } = setup();
        queue.enqueue(request([chapter(1)]));
        downloads[0]?.finish(DONE('/m/Chapter 1.cbz'));
        await flush();
        expect(updates.at(-1)).toMatchObject({ status: 'done', missingPages: 0 });
    });

    it('tries a chapter again when it fails, and leaves it as an error after the last try', async () => {
        const { queue, downloads, updates, db, removed } = setup();
        queue.enqueue(request([chapter(1)]));
        for (let attempt = 1; attempt <= MAX_TRIES; attempt += 1) {
            expect(downloads).toHaveLength(attempt);
            downloads[attempt - 1]?.finish({ status: 'error', error: { code: 'REQUEST_FAILED', message: 'site down' } });
            await flush();
        }
        expect(downloads).toHaveLength(MAX_TRIES);
        expect(updates.at(-1)).toMatchObject({ status: 'error', error: { code: 'REQUEST_FAILED', message: 'site down' } });
        expect(db.chaptersOf(1)[0]).toMatchObject({ status: 'error', error: { code: 'REQUEST_FAILED', message: 'site down' } });
        expect(removed).toEqual([`${DOWNLOADS}/Pullwave Manga/One Piece/Chapter 1.cbz.part`]);
        expect(downloads.map((item) => {
            return item.options.outputPath;
        })).toEqual(new Array(MAX_TRIES).fill(`${DOWNLOADS}/Pullwave Manga/One Piece/Chapter 1.cbz`));
    });

    it.each([['EMPTY_CHAPTER'], ['DISK']] as const)('does not try again after %s', async (code) => {
        const { queue, downloads, db } = setup();
        queue.enqueue(request([chapter(1)]));
        downloads[0]?.finish({ status: 'error', error: { code, message: 'no' } });
        await flush();
        expect(downloads).toHaveLength(1);
        expect(db.chaptersOf(1)[0]).toMatchObject({ status: 'error', error: { code, message: 'no' } });
    });

    it('lets the next chapter of the source go while a failed one waits for its next try', async () => {
        const { queue, downloads } = setup();
        queue.enqueue(request([chapter(1), chapter(2)]));
        downloads[0]?.finish({ status: 'error', error: { code: 'REQUEST_FAILED', message: 'x' } });
        await flush();
        expect(downloads.map((item) => {
            return item.options.chapterRemoteId;
        })).toEqual([1, 1]);
    });

    it('resets the tries once a chapter is downloaded', async () => {
        const { queue, downloads } = setup();
        queue.enqueue(request([chapter(1)]));
        downloads[0]?.finish({ status: 'error', error: { code: 'REQUEST_FAILED', message: 'x' } });
        await flush();
        downloads[1]?.finish(DONE('/m/1.cbz'));
        await flush();
        expect(queue.list()).toEqual([]);
    });

    it('leaves a chapter as an error when its folder cannot be made', () => {
        const { queue, downloads, db, updates, state } = setup({}, { failDirectory: true });
        queue.enqueue(request([chapter(1)]));
        expect(downloads).toHaveLength(0);
        expect(updates.at(-1)).toMatchObject({ status: 'error', error: { code: 'DISK', message: 'EACCES: permission denied' } });
        expect(db.chaptersOf(1)[0]?.status).toBe('error');
        expect(state.libraryChanges).toBe(1);
        expect(state.entryChanges).toEqual([1]);
    });

    it('drops a job whose chapter is no longer in the library', () => {
        const { queue, db, downloads } = setup({}, { limits: { sources: 1, perSource: 1 } });
        queue.enqueue(request([chapter(1)], { manga: { remoteId: 7, sourceId: 'src-a', title: 'One Piece', thumbnailUrl: null } }));
        queue.enqueue(request([chapter(5)], { manga: { remoteId: 8, sourceId: 'src-b', title: 'Bleach', thumbnailUrl: null } }));
        db.removeManga(2);
        downloads[0]?.finish(DONE('/m/1.cbz'));
        return flush().then(() => {
            expect(downloads).toHaveLength(1);
            expect(queue.list()).toEqual([]);
        });
    });
});

describe('MangaDownloadQueue the speed and the time left', () => {
    function runningJob(changes: Partial<MangaJob>): MangaJob {
        return {
            chapterId: 1,
            mangaId: 1,
            mangaTitle: 'One Piece',
            chapterName: 'Chapter 1',
            sourceId: 'src-a',
            status: 'running',
            pagesDone: 0,
            pageCount: 10,
            percent: 0,
            bytesPerSecond: null,
            etaSeconds: null,
            error: null,
            missingPages: 0,
            ...changes
        };
    }

    function started(startedAt = 0) {
        const context = setup();
        context.clock.now = startedAt;
        context.queue.enqueue(request([chapter(1)]));
        context.downloads[0]?.options.onPageCount(10);
        return context;
    }

    it('gives a job that waits no speed and no time left', () => {
        const { queue, updates } = setup({}, { limits: { sources: 1, perSource: 1 } });
        queue.enqueue(request([chapter(1), chapter(2)]));
        expect(updates.find((job) => {
            return job.status === 'queued' && job.chapterName === 'Chapter 2';
        })).toEqual(runningJob({ chapterId: 2, chapterName: 'Chapter 2', status: 'queued', pageCount: 0 }));
    });

    it('measures the speed from the start of the run and the time left from the time each page took', () => {
        const { downloads, updates, clock } = started();
        clock.now = 500;
        downloads[0]?.options.onPageFetched(1000);
        downloads[0]?.options.onProgress(1, 10);
        expect(updates.at(-1)).toEqual(runningJob({ pagesDone: 1, percent: 10, bytesPerSecond: 2000, etaSeconds: 4.5 }));
    });

    it('tells the speed at most once a second, while the pages still go to the screen', () => {
        const { downloads, updates, clock } = started();
        clock.now = 500;
        downloads[0]?.options.onPageFetched(1000);
        downloads[0]?.options.onProgress(1, 10);
        clock.now = 900;
        downloads[0]?.options.onPageFetched(1000);
        downloads[0]?.options.onProgress(2, 10);
        expect(updates.at(-1)).toEqual(runningJob({ pagesDone: 2, percent: 20, bytesPerSecond: 2000, etaSeconds: 4.5 }));
        clock.now = 1500;
        downloads[0]?.options.onPageFetched(4000);
        downloads[0]?.options.onProgress(3, 10);
        expect(updates.at(-1)).toEqual(runningJob({ pagesDone: 3, percent: 30, bytesPerSecond: 4000, etaSeconds: 3.5 }));
    });

    it('sends nothing when neither the pages nor the speed have anything new to show', () => {
        const context = setup();
        context.queue.enqueue(request([chapter(1)]));
        context.downloads[0]?.options.onPageCount(400);
        context.clock.now = 100;
        context.downloads[0]?.options.onPageFetched(500);
        context.downloads[0]?.options.onProgress(1, 400);
        const before = context.updates.length;
        context.clock.now = 200;
        context.downloads[0]?.options.onPageFetched(500);
        context.downloads[0]?.options.onProgress(1, 400);
        expect(context.updates).toHaveLength(before);
    });

    it('only counts the pages of the last ten seconds', () => {
        const { downloads, updates, clock } = started();
        clock.now = 1000;
        downloads[0]?.options.onPageFetched(10_000);
        downloads[0]?.options.onProgress(1, 10);
        clock.now = 12_000;
        downloads[0]?.options.onPageFetched(500);
        downloads[0]?.options.onProgress(2, 10);
        expect(updates.at(-1)).toEqual(runningJob({ pagesDone: 2, percent: 20, bytesPerSecond: 50, etaSeconds: 80 }));
    });

    it('counts the time of a page that failed but not its bytes', () => {
        const { downloads, updates, clock } = started();
        clock.now = 1000;
        downloads[0]?.options.onPageFetched(0);
        downloads[0]?.options.onProgress(1, 10);
        expect(updates.at(-1)).toEqual(runningJob({ pagesDone: 1, percent: 10, bytesPerSecond: 0, etaSeconds: 9 }));
    });

    it('tells no speed while only the pages already on the disk go by', () => {
        const { downloads, updates, clock } = started();
        clock.now = 2000;
        downloads[0]?.options.onProgress(5, 10);
        expect(updates.at(-1)).toEqual(runningJob({ pagesDone: 5, percent: 50, bytesPerSecond: null, etaSeconds: null }));
    });

    it('does not take the pages that were on the disk into the time left', () => {
        const { downloads, updates, clock } = started();
        downloads[0]?.options.onProgress(5, 10);
        clock.now = 1000;
        downloads[0]?.options.onPageFetched(2000);
        downloads[0]?.options.onProgress(6, 10);
        expect(updates.at(-1)).toEqual(runningJob({ pagesDone: 6, percent: 60, bytesPerSecond: 2000, etaSeconds: 4 }));
    });

    it('drops the speed when the chapter is paused, and measures again from the new start when it goes on', async () => {
        const { queue, downloads, updates, clock, db } = started();
        clock.now = 1000;
        downloads[0]?.options.onPageFetched(8000);
        downloads[0]?.options.onProgress(1, 10);
        queue.pause(db.chaptersOf(1)[0]!.id);
        downloads[0]?.finish({ status: 'cancelled' });
        await flush();
        expect(updates.at(-1)).toEqual(runningJob({ status: 'paused', pagesDone: 1, percent: 10 }));
        clock.now = 60_000;
        queue.resume(db.chaptersOf(1)[0]!.id);
        expect(updates.at(-1)).toEqual(runningJob({ pageCount: 0 }));
        downloads[1]?.options.onPageCount(10);
        clock.now = 62_000;
        downloads[1]?.options.onPageFetched(1000);
        downloads[1]?.options.onProgress(2, 10);
        expect(updates.at(-1)).toEqual(runningJob({ pagesDone: 2, percent: 20, bytesPerSecond: 500, etaSeconds: 16 }));
    });

    it('drops the speed when the chapter is cancelled', async () => {
        const { queue, downloads, updates, clock, db } = started();
        clock.now = 1000;
        downloads[0]?.options.onPageFetched(8000);
        downloads[0]?.options.onProgress(1, 10);
        queue.cancel(db.chaptersOf(1)[0]!.id);
        downloads[0]?.finish({ status: 'cancelled' });
        await flush();
        expect(updates.at(-1)).toEqual(runningJob({ status: 'cancelled', pagesDone: 1, percent: 10 }));
    });

    it('drops the speed when the chapter waits to be tried again and when it is left as an error', async () => {
        const { downloads, updates, clock } = started();
        const failure: MangaError = { code: 'REQUEST_FAILED', message: 'site down' };
        clock.now = 1000;
        downloads[0]?.options.onPageFetched(8000);
        downloads[0]?.options.onProgress(1, 10);
        downloads[0]?.finish({ status: 'error', error: failure });
        await flush();
        expect(updates.find((job) => {
            return job.status === 'queued' && job.pagesDone === 1;
        })).toEqual(runningJob({ status: 'queued', pagesDone: 1, percent: 10 }));
        for (let attempt = 2; attempt <= MAX_TRIES; attempt += 1) {
            downloads[attempt - 1]?.options.onPageFetched(8000);
            downloads[attempt - 1]?.options.onProgress(2, 10);
            downloads[attempt - 1]?.finish({ status: 'error', error: failure });
            await flush();
        }
        expect(updates.at(-1)).toEqual(runningJob({ status: 'error', pagesDone: 2, percent: 20, error: failure }));
    });

    it('drops the speed when the chapter is done', async () => {
        const { downloads, updates, clock } = started();
        clock.now = 1000;
        downloads[0]?.options.onPageFetched(8000);
        downloads[0]?.options.onProgress(1, 10);
        downloads[0]?.finish(DONE('/m/Chapter 1.cbz'));
        await flush();
        expect(updates.at(-1)).toEqual(runningJob({ status: 'done', pagesDone: 20, pageCount: 20, percent: 100 }));
    });

    it('ignores the pages of a chapter that was forgotten while it ran', () => {
        const { queue, downloads, updates, clock, db } = started();
        queue.forget([db.chaptersOf(1)[0]!.id]);
        clock.now = 1000;
        downloads[0]?.options.onPageFetched(8000);
        expect(queue.list()).toEqual([]);
        expect(updates.at(-1)).toEqual(runningJob({}));
    });

    describe('while no page arrives', () => {
        beforeEach(() => {
            vi.useFakeTimers();
        });

        afterEach(() => {
            vi.useRealTimers();
        });

        function tick(clock: { now: number }, to: number): void {
            clock.now = to;
            vi.advanceTimersByTime(RATE_REPORT_INTERVAL_MS);
        }

        it('looks at the speed again once a second', () => {
            expect(RATE_REPORT_INTERVAL_MS).toBe(1000);
        });

        it('lowers the speed and raises the time left each second a page takes, and knows nothing once no page is in the window', () => {
            const { downloads, updates, clock } = started();
            clock.now = 500;
            downloads[0]?.options.onPageFetched(1000);
            downloads[0]?.options.onProgress(1, 10);
            expect(updates.at(-1)).toEqual(runningJob({ pagesDone: 1, percent: 10, bytesPerSecond: 2000, etaSeconds: 4.5 }));
            tick(clock, 2000);
            expect(updates.at(-1)).toEqual(runningJob({ pagesDone: 1, percent: 10, bytesPerSecond: 500, etaSeconds: 18 }));
            tick(clock, 4000);
            expect(updates.at(-1)).toEqual(runningJob({ pagesDone: 1, percent: 10, bytesPerSecond: 250, etaSeconds: 36 }));
            tick(clock, 11_000);
            expect(updates.at(-1)).toEqual(runningJob({ pagesDone: 1, percent: 10, bytesPerSecond: null, etaSeconds: null }));
        });

        it('sends nothing when the speed looked at again did not change', () => {
            const { updates, clock } = started();
            tick(clock, 1000);
            const before = updates.length;
            tick(clock, 2000);
            tick(clock, 3000);
            expect(updates).toHaveLength(before);
            expect(updates.at(-1)).toEqual(runningJob({}));
        });

        it('starts to look once the pages are known, and stops when the chapter stops running', async () => {
            const { queue, downloads, clock, db } = setup();
            queue.enqueue(request([chapter(1)]));
            expect(vi.getTimerCount()).toBe(0);
            downloads[0]?.options.onPageCount(10);
            expect(vi.getTimerCount()).toBe(1);
            queue.pause(db.chaptersOf(1)[0]!.id);
            downloads[0]?.finish({ status: 'cancelled' });
            await vi.waitFor(() => {
                expect(queue.list()[0]?.status).toBe('paused');
            });
            expect(vi.getTimerCount()).toBe(0);
            clock.now = 5000;
            queue.resume(db.chaptersOf(1)[0]!.id);
            downloads[1]?.options.onPageCount(10);
            expect(vi.getTimerCount()).toBe(1);
            queue.forget([db.chaptersOf(1)[0]!.id]);
            expect(vi.getTimerCount()).toBe(0);
        });
    });

    it('measures from the moment the pages are known, not from the start of the run (asking for the list of the pages can take long)', () => {
        const { queue, downloads, updates, clock } = setup();
        queue.enqueue(request([chapter(1)]));
        clock.now = 5000;
        downloads[0]?.options.onPageCount(10);
        clock.now = 5500;
        downloads[0]?.options.onPageFetched(1000);
        downloads[0]?.options.onProgress(1, 10);
        expect(updates.at(-1)).toEqual(runningJob({ pagesDone: 1, percent: 10, bytesPerSecond: 2000, etaSeconds: 4.5 }));
    });

    it('tells no speed before the pages are known', () => {
        const { queue, downloads, updates, clock } = setup();
        queue.enqueue(request([chapter(1)]));
        clock.now = 3000;
        downloads[0]?.options.onProgress(0, 10);
        expect(updates.at(-1)).toEqual(runningJob({ pageCount: 0 }));
    });
});

describe('MangaDownloadQueue pause all and resume all', () => {
    function byRemote(db: MangaDb, remoteId: number) {
        return db.chaptersOf(1).find((item) => {
            return item.remoteId === remoteId;
        })!;
    }

    it('holds the queue, so the chapters that wait keep waiting, and ends the run of the ones that go on', async () => {
        const { queue, downloads, db, updates, heldChanges } = setup({}, { limits: { sources: 1, perSource: 1 } });
        queue.enqueue(request([chapter(1), chapter(2), chapter(3)]));
        expect(downloads).toHaveLength(1);
        expect(queue.isHeld()).toBe(false);

        queue.pauseAll();

        expect(queue.isHeld()).toBe(true);
        expect(heldChanges).toEqual([true]);
        expect(db.getChapter(byRemote(db, 2).id)?.status).toBe('queued');
        expect(db.getChapter(byRemote(db, 3).id)?.status).toBe('queued');
        expect(downloads[0]?.cancel).toHaveBeenCalledTimes(1);
        downloads[0]?.finish({ status: 'cancelled' });
        await flush();
        expect(db.getChapter(byRemote(db, 1).id)?.status).toBe('paused');
        expect(downloads).toHaveLength(1);
        expect(queue.list().map((job) => {
            return [job.chapterName, job.status];
        })).toEqual([['Chapter 1', 'paused'], ['Chapter 2', 'queued'], ['Chapter 3', 'queued']]);
        expect(updates.filter((job) => {
            return job.status === 'paused';
        }).map((job) => {
            return job.chapterName;
        })).toEqual(['Chapter 1']);
    });

    it('tells the screen of the library once, does nothing with nothing in the queue, and tells the hold only when it changes', () => {
        const { queue, state, heldChanges } = setup();
        queue.pauseAll();
        expect(state.libraryChanges).toBe(1);
        expect(queue.list()).toEqual([]);
        queue.pauseAll();
        expect(heldChanges).toEqual([true]);
        queue.resumeAll();
        queue.resumeAll();
        expect(heldChanges).toEqual([true, false]);
        expect(queue.isHeld()).toBe(false);
    });

    it('starts nothing new in a held queue, a new download or a retry, until everything goes on', async () => {
        const { queue, downloads, db } = setup({}, { limits: { sources: 2, perSource: 1 } });
        queue.pauseAll();
        queue.enqueue(request([chapter(1)]));
        queue.enqueue(request([chapter(5)], { manga: { remoteId: 8, sourceId: 'src-b', title: 'Bleach', thumbnailUrl: null } }));
        expect(downloads).toEqual([]);
        expect(queue.list().map((job) => {
            return job.status;
        })).toEqual(['queued', 'queued']);
        const failed = db.chaptersOf(2)[0]!.id;
        queue.cancel(failed);
        queue.retry(failed);
        expect(downloads).toEqual([]);
        queue.resumeAll();
        expect(downloads.map((item) => {
            return item.options.chapterRemoteId;
        })).toEqual([1, 5]);
    });

    it('starts at once a chapter resumed by itself in a held queue, and keeps the rest waiting', async () => {
        const { queue, downloads, db } = setup({}, { limits: { sources: 1, perSource: 1 } });
        queue.enqueue(request([chapter(1), chapter(2)]));
        queue.pauseAll();
        downloads[0]?.finish({ status: 'cancelled' });
        await flush();
        const first = byRemote(db, 1).id;

        queue.resume(first);

        expect(downloads.map((item) => {
            return item.options.chapterRemoteId;
        })).toEqual([1, 1]);
        expect(downloads[1]?.options.outputPath).toBe(downloads[0]?.options.outputPath);
        expect(queue.isHeld()).toBe(true);
        downloads[1]?.finish(DONE('/m/1.cbz'));
        await flush();
        expect(downloads).toHaveLength(2);
        expect(db.getChapter(byRemote(db, 2).id)?.status).toBe('queued');
        queue.resumeAll();
        expect(downloads.map((item) => {
            return item.options.chapterRemoteId;
        })).toEqual([1, 1, 2]);
    });

    it('tries again in a held queue a chapter resumed by itself whose run failed for a while', async () => {
        const { queue, downloads, db } = setup({}, { limits: { sources: 1, perSource: 1 } });
        queue.enqueue(request([chapter(1)]));
        queue.pauseAll();
        downloads[0]?.finish({ status: 'cancelled' });
        await flush();
        queue.resume(byRemote(db, 1).id);
        downloads[1]?.finish({ status: 'error', error: { code: 'REQUEST_FAILED', message: 'timeout' } });
        await flush();
        expect(downloads).toHaveLength(3);
        expect(db.getChapter(byRemote(db, 1).id)?.status).toBe('downloading');
    });

    it('forgets that a chapter was resumed by itself once it is cancelled, or the queue is paused again', async () => {
        const { queue, downloads, db } = setup({}, { limits: { sources: 1, perSource: 1 } });
        queue.enqueue(request([chapter(1), chapter(2), chapter(3), chapter(4)]));
        const [first, second, third, fourth] = [1, 2, 3, 4].map((remoteId) => {
            return byRemote(db, remoteId).id;
        });
        queue.pauseAll();
        downloads[0]?.finish({ status: 'cancelled' });
        await flush();
        [second, third, fourth].forEach((id) => {
            queue.cancel(id!);
            db.markPaused(id!);
        });
        [first, second, third].forEach((id) => {
            queue.resume(id!);
        });
        expect(queue.list().map((job) => {
            return [job.chapterName, job.status];
        })).toEqual([['Chapter 1', 'running'], ['Chapter 2', 'queued'], ['Chapter 3', 'queued'], ['Chapter 4', 'cancelled']]);

        queue.cancel(third!);
        queue.retry(third!);
        downloads[1]?.finish(DONE('/m/1.cbz'));
        await flush();
        expect(downloads.map((item) => {
            return item.options.chapterRemoteId;
        })).toEqual([1, 1, 2]);
        expect(db.getChapter(third!)?.status).toBe('queued');

        db.markPaused(fourth!);
        queue.resume(fourth!);
        queue.pauseAll();
        downloads[2]?.finish({ status: 'cancelled' });
        await flush();
        expect(downloads).toHaveLength(3);
        expect(queue.list().map((job) => {
            return [job.chapterName, job.status];
        })).toEqual([['Chapter 2', 'paused'], ['Chapter 3', 'queued'], ['Chapter 4', 'queued']]);
    });

    it('leaves the chapters that are over as they are', async () => {
        const { queue, downloads, db } = setup({}, { limits: { sources: 1, perSource: 1 } });
        queue.enqueue(request([chapter(1), chapter(2)]));
        downloads[0]?.finish(DONE('/m/1.cbz'));
        await flush();
        queue.cancel(byRemote(db, 2).id);
        downloads[1]?.finish({ status: 'cancelled' });
        await flush();
        queue.pauseAll();
        expect(db.getChapter(byRemote(db, 1).id)?.status).toBe('done');
        expect(db.getChapter(byRemote(db, 2).id)?.status).toBe('cancelled');
    });

    it('goes on with every paused chapter, as many at once as the limit allows, each source one at a time', async () => {
        const { queue, downloads, db, heldChanges } = setup({}, { limits: { sources: 2, perSource: 1 } });
        queue.enqueue(request([chapter(1), chapter(2), chapter(3)]));
        queue.enqueue(request([chapter(1)], { manga: { remoteId: 8, sourceId: 'src-b', title: 'Naruto', thumbnailUrl: null } }));
        queue.pauseAll();
        downloads.forEach((item) => {
            item.finish({ status: 'cancelled' });
        });
        await flush();
        const started = downloads.length;

        queue.resumeAll();

        expect(heldChanges).toEqual([true, false]);
        expect(downloads.length - started).toBe(2);
        const running = queue.list().filter((job) => {
            return job.status === 'running';
        });
        expect(running.map((job) => {
            return job.sourceId;
        }).sort()).toEqual(['src-a', 'src-b']);
        expect(queue.list().filter((job) => {
            return job.status === 'queued';
        })).toHaveLength(2);
        expect(db.getChapter(byRemote(db, 1).id)?.status).toBe('downloading');
    });

    it('does not start anything when nothing is paused', () => {
        const { queue, downloads, heldChanges } = setup({}, { limits: { sources: 1, perSource: 1 } });
        queue.enqueue(request([chapter(1), chapter(2)]));
        queue.resumeAll();
        expect(downloads).toHaveLength(1);
        expect(downloads[0]?.cancel).not.toHaveBeenCalled();
        expect(heldChanges).toEqual([]);
    });
});

describe('MangaDownloadQueue pause, resume and cancel', () => {
    it('pauses a running chapter keeping its pages, and goes on from the same place', async () => {
        const { queue, downloads, db, removed, updates } = setup();
        queue.enqueue(request([chapter(1)]));
        queue.pause(db.chaptersOf(1)[0]!.id);
        expect(downloads[0]?.cancel).toHaveBeenCalledTimes(1);
        downloads[0]?.finish({ status: 'cancelled' });
        await flush();
        expect(db.chaptersOf(1)[0]?.status).toBe('paused');
        expect(updates.at(-1)?.status).toBe('paused');
        expect(removed).toEqual([]);
        queue.resume(db.chaptersOf(1)[0]!.id);
        expect(downloads).toHaveLength(2);
        expect(downloads[1]?.options.outputPath).toBe(downloads[0]?.options.outputPath);
        expect(db.chaptersOf(1)[0]?.status).toBe('downloading');
    });

    it('lets a paused chapter leave its place to the next one', async () => {
        const { queue, downloads, db } = setup();
        queue.enqueue(request([chapter(1), chapter(2)]));
        queue.pause(db.chaptersOf(1).find((item) => {
            return item.remoteId === 1;
        })!.id);
        downloads[0]?.finish({ status: 'cancelled' });
        await flush();
        expect(downloads.map((item) => {
            return item.options.chapterRemoteId;
        })).toEqual([1, 2]);
    });

    it('ignores a pause for a chapter that is not running, and a resume for one that is not paused', () => {
        const { queue, downloads, db } = setup({}, { limits: { sources: 1, perSource: 1 } });
        queue.enqueue(request([chapter(1), chapter(2)]));
        const waiting = db.chaptersOf(1).find((item) => {
            return item.remoteId === 2;
        })!;
        queue.pause(waiting.id);
        queue.pause(999);
        queue.resume(waiting.id);
        expect(downloads).toHaveLength(1);
        expect(downloads[0]?.cancel).not.toHaveBeenCalled();
    });

    it('cancels a running chapter and deletes its pages', async () => {
        const { queue, downloads, db, removed, updates } = setup();
        queue.enqueue(request([chapter(1)]));
        queue.cancel(db.chaptersOf(1)[0]!.id);
        expect(downloads[0]?.cancel).toHaveBeenCalledTimes(1);
        downloads[0]?.finish({ status: 'cancelled' });
        await flush();
        expect(db.chaptersOf(1)[0]).toMatchObject({ status: 'cancelled', error: null });
        expect(updates.at(-1)?.status).toBe('cancelled');
        expect(removed).toEqual([`${DOWNLOADS}/Pullwave Manga/One Piece/Chapter 1.cbz.part`]);
    });

    it('cancels a chapter that waits, without a run to end, telling the screen only its manga', () => {
        const { queue, downloads, db, updates, state } = setup({}, { limits: { sources: 1, perSource: 1 } });
        queue.enqueue(request([chapter(1), chapter(2)]));
        const waiting = db.chaptersOf(1).find((item) => {
            return item.remoteId === 2;
        })!;
        const libraryBefore = state.libraryChanges;
        const entriesBefore = state.entryChanges.length;
        queue.cancel(waiting.id);
        expect(state.libraryChanges).toBe(libraryBefore);
        expect(state.entryChanges.slice(entriesBefore)).toEqual([1]);
        expect(db.getChapter(waiting.id)).toMatchObject({ status: 'cancelled' });
        expect(updates.at(-1)).toMatchObject({ chapterName: 'Chapter 2', status: 'cancelled' });
        expect(downloads).toHaveLength(1);
    });

    it('cancels a paused chapter and deletes its pages', async () => {
        const { queue, downloads, db, removed } = setup();
        queue.enqueue(request([chapter(1)]));
        const id = db.chaptersOf(1)[0]!.id;
        queue.pause(id);
        downloads[0]?.finish({ status: 'cancelled' });
        await flush();
        queue.cancel(id);
        expect(db.getChapter(id)?.status).toBe('cancelled');
        expect(removed).toEqual([`${DOWNLOADS}/Pullwave Manga/One Piece/Chapter 1.cbz.part`]);
    });

    it('cancels a chapter whose pause was asked for and has not ended yet: the run ends as cancelled and its pages go', async () => {
        const { queue, downloads, db, removed, updates } = setup();
        queue.enqueue(request([chapter(1)]));
        const id = db.findChapter(1, 1)!.id;
        queue.pause(id);
        queue.cancel(id);
        expect(downloads[0]?.cancel).toHaveBeenCalledTimes(2);
        downloads[0]?.finish({ status: 'cancelled' });
        await flush();
        expect(db.getChapter(id)).toMatchObject({ status: 'cancelled', error: null });
        expect(db.outputPathOf(id)).toBeNull();
        expect(updates.at(-1)).toMatchObject({ chapterName: 'Chapter 1', status: 'cancelled' });
        expect(removed).toEqual([`${ONE_PIECE}/Chapter 1.cbz.part`]);
    });

    it('ignores a cancel for a chapter it does not know', () => {
        const { queue, downloads } = setup();
        queue.cancel(999);
        expect(downloads).toEqual([]);
    });
});

describe('MangaDownloadQueue retry, missing and housekeeping', () => {
    it('queues a chapter that failed again, with its tries counted anew', async () => {
        const { queue, downloads, db } = setup();
        queue.enqueue(request([chapter(1)]));
        downloads[0]?.finish({ status: 'error', error: { code: 'EMPTY_CHAPTER', message: 'none' } });
        await flush();
        queue.retry(db.chaptersOf(1)[0]!.id);
        expect(downloads).toHaveLength(2);
        expect(db.chaptersOf(1)[0]?.status).toBe('downloading');
    });

    it('does not queue a chapter that is downloaded, is already active or is not known', async () => {
        const { queue, downloads, db } = setup();
        queue.enqueue(request([chapter(1)]));
        const id = db.chaptersOf(1)[0]!.id;
        queue.retry(id);
        queue.retry(999);
        downloads[0]?.finish(DONE('/m/1.cbz'));
        await flush();
        queue.retry(id);
        expect(downloads).toHaveLength(1);
    });

    it('does not queue an incomplete chapter again: its file is there, and its missing pages are downloaded apart', async () => {
        const { queue, downloads, db } = setup({}, { limits: { sources: 5, perSource: 1 } });
        queue.enqueue(request([chapter(1)]));
        const id = db.chaptersOf(1)[0]!.id;
        downloads[0]?.finish({ status: 'done', value: { filePath: '/m/1.cbz', sizeBytes: 1, pageCount: 3, missingPages: [1] } });
        await flush();
        queue.retry(id);
        queue.downloadMissing([1]);
        queue.downloadChapters(1, [1]);
        queue.enqueue(request([chapter(1)]));
        expect(downloads).toHaveLength(1);
        expect(queue.list()).toEqual([]);
        expect(db.getChapter(id)).toMatchObject({ status: 'incomplete', filePath: '/m/1.cbz' });
    });

    it('queues every chapter of a manga that is not downloaded, and skips the ones that are', async () => {
        const { queue, downloads, db } = setup({}, { limits: { sources: 5, perSource: 1 } });
        const manga = db.upsertManga({ remoteId: 7, sourceId: 'src-a', title: 'One Piece', thumbnailUrl: null });
        db.registerChapters(manga.id, [chapter(1), chapter(2), chapter(3)]);
        db.markDone(db.chaptersOf(manga.id).find((item) => {
            return item.remoteId === 2;
        })!.id, '/m/2.cbz', 1, 1);
        queue.downloadMissing([manga.id, 999]);
        expect(downloads.map((item) => {
            return item.options.chapterRemoteId;
        })).toEqual([1]);
        downloads[0]?.finish(DONE('/m/1.cbz'));
        await flush();
        expect(downloads.map((item) => {
            return item.options.chapterRemoteId;
        })).toEqual([1, 3]);
    });

    it('queues the chapters that are named, the oldest first, and tells the screen', async () => {
        const { queue, downloads, db, state } = setup({}, { limits: { sources: 5, perSource: 1 } });
        const manga = db.upsertManga({ remoteId: 7, sourceId: 'src-a', title: 'One Piece', thumbnailUrl: null });
        db.registerChapters(manga.id, [chapter(1), chapter(2), chapter(3), chapter(4)]);
        const before = state.libraryChanges;
        const entriesBefore = state.entryChanges.length;
        queue.downloadChapters(manga.id, [4, 2, 99]);
        expect(downloads.map((item) => {
            return item.options.chapterRemoteId;
        })).toEqual([2]);
        expect(queue.list().map((job) => {
            return [job.chapterName, job.status];
        })).toEqual([
            ['Chapter 2', 'running'],
            ['Chapter 4', 'queued']
        ]);
        expect(state.libraryChanges).toBe(before + 1);
        expect(state.entryChanges.slice(entriesBefore)).toEqual([manga.id]);
        downloads[0]?.finish(DONE('/m/2.cbz'));
        await flush();
        expect(downloads.map((item) => {
            return item.options.chapterRemoteId;
        })).toEqual([2, 4]);
    });

    it('does not queue again a chapter of the ones named that is downloaded or already waiting, and ignores a manga that is not there', async () => {
        const { queue, downloads, db } = setup({}, { limits: { sources: 5, perSource: 1 } });
        const manga = db.upsertManga({ remoteId: 7, sourceId: 'src-a', title: 'One Piece', thumbnailUrl: null });
        db.registerChapters(manga.id, [chapter(1), chapter(2)]);
        db.markDone(db.findChapter(manga.id, 1)!.id, '/m/1.cbz', 1, 1);
        queue.downloadChapters(manga.id, [1, 2]);
        queue.downloadChapters(manga.id, [2]);
        queue.downloadChapters(999, [1]);
        expect(downloads.map((item) => {
            return item.options.chapterRemoteId;
        })).toEqual([2]);
    });

    it('keeps a paused chapter when it clears what is over, so it can still be cancelled', async () => {
        const { queue, downloads, db, removed } = setup({}, { limits: { sources: 1, perSource: 1 } });
        queue.enqueue(request([chapter(1), chapter(2)]));
        const paused = db.findChapter(1, 1)!.id;
        const waiting = db.findChapter(1, 2)!.id;
        queue.pause(paused);
        downloads[0]?.finish({ status: 'cancelled' });
        await flush();
        queue.cancel(waiting);
        downloads[1]?.finish({ status: 'cancelled' });
        await flush();
        queue.clearFinished();
        expect(queue.list().map((job) => {
            return [job.chapterName, job.status];
        })).toEqual([['Chapter 1', 'paused']]);
        queue.cancel(paused);
        expect(db.getChapter(paused)?.status).toBe('cancelled');
        expect(removed).toEqual([`${ONE_PIECE}/Chapter 2.cbz.part`, `${ONE_PIECE}/Chapter 1.cbz.part`]);
    });

    it('clears what is over and keeps what is going on', async () => {
        const { queue, downloads, db } = setup({}, { limits: { sources: 1, perSource: 1 } });
        queue.enqueue(request([chapter(1), chapter(2), chapter(3)]));
        queue.cancel(db.chaptersOf(1).find((item) => {
            return item.remoteId === 3;
        })!.id);
        expect(queue.list().map((job) => {
            return job.status;
        }).sort()).toEqual(['cancelled', 'queued', 'running']);
        queue.clearFinished();
        expect(queue.list().map((job) => {
            return job.status;
        }).sort()).toEqual(['queued', 'running']);
        expect(downloads).toHaveLength(1);
    });

    it('forgets chapters that left the library: stops them, and deletes their pages and starts the next once the run has ended', async () => {
        const { queue, downloads, db, removed, state } = setup();
        queue.enqueue(request([chapter(1), chapter(2)]));
        const running = db.chaptersOf(1).find((item) => {
            return item.remoteId === 1;
        })!;
        queue.forget([running.id]);
        expect(downloads[0]?.cancel).toHaveBeenCalledTimes(1);
        expect(removed).toEqual([]);
        expect(queue.list().map((job) => {
            return job.chapterName;
        })).toEqual(['Chapter 2']);
        expect(downloads.map((item) => {
            return item.options.chapterRemoteId;
        })).toEqual([1]);
        expect(queue.hasRunsToEnd()).toBe(true);
        const changes = state.libraryChanges;
        const entriesBefore = state.entryChanges.length;
        downloads[0]?.finish({ status: 'cancelled' });
        await flush();
        expect(removed).toEqual([`${ONE_PIECE}/Chapter 1.cbz.part`]);
        expect(downloads.map((item) => {
            return item.options.chapterRemoteId;
        })).toEqual([1, 2]);
        expect(db.getChapter(running.id)?.status).toBe('downloading');
        expect(state.libraryChanges).toBe(changes);
        expect(state.entryChanges.slice(entriesBefore)).toEqual([1]);
    });

    it('forgets a chapter that waits or is paused at once, deleting the pages a paused one kept', async () => {
        const { queue, downloads, db, removed } = setup({}, { limits: { sources: 1, perSource: 1 } });
        queue.enqueue(request([chapter(1), chapter(2)]));
        const first = db.findChapter(1, 1)!.id;
        const second = db.findChapter(1, 2)!.id;
        queue.pause(first);
        downloads[0]?.finish({ status: 'cancelled' });
        await flush();
        queue.forget([first]);
        expect(removed).toEqual([`${ONE_PIECE}/Chapter 1.cbz.part`]);
        queue.forget([second]);
        expect(queue.list()).toEqual([]);
        expect(downloads[1]?.cancel).toHaveBeenCalledTimes(1);
    });
});

describe('MangaDownloadQueue the downloads at the same time', () => {
    function sourceRequest(sourceId: string, remoteId: number, chapters: MangaChapter[]): MangaDownloadRequest {
        return request(chapters, { manga: { remoteId, sourceId, title: `Manga ${sourceId}`, thumbnailUrl: null } });
    }

    function runningBySource(queue: MangaDownloadQueue): Record<string, number> {
        return queue.list().reduce<Record<string, number>>((runs, job) => {
            if (job.status === 'running') {
                runs[job.sourceId] = (runs[job.sourceId] ?? 0) + 1;
            }
            return runs;
        }, {});
    }

    it('are three sources with three chapters each, fixed', () => {
        expect(MANGA_DOWNLOAD_LIMITS).toEqual({ sources: 3, perSource: 3 });
    });

    it('downloads three chapters of a source at once, the chapters of one manga included, the oldest first', () => {
        const { queue, downloads } = setup({}, { limits: null });
        queue.enqueue(request([chapter(5), chapter(4), chapter(3), chapter(2), chapter(1)]));
        expect(downloads.map((item) => {
            return item.options.chapterRemoteId;
        })).toEqual([1, 2, 3]);
        expect(queue.list().filter((job) => {
            return job.status === 'queued';
        }).map((job) => {
            return job.chapterName;
        })).toEqual(['Chapter 4', 'Chapter 5']);
    });

    it('downloads from three sources at once, nine chapters at most, and gives a free place to the next of the same source', async () => {
        const { queue, downloads } = setup({}, { limits: null });
        ['src-a', 'src-b', 'src-c', 'src-d'].forEach((sourceId, index) => {
            queue.enqueue(sourceRequest(sourceId, index + 1, [chapter(1), chapter(2), chapter(3), chapter(4)]));
        });
        expect(downloads).toHaveLength(9);
        expect(runningBySource(queue)).toEqual({ 'src-a': 3, 'src-b': 3, 'src-c': 3 });

        downloads[0]?.finish(DONE('/m/a1.cbz'));
        await flush();
        expect(downloads).toHaveLength(10);
        expect(downloads[9]?.options).toMatchObject({ chapterRemoteId: 4, seriesTitle: 'Manga src-a' });
        expect(runningBySource(queue)).toEqual({ 'src-a': 3, 'src-b': 3, 'src-c': 3 });
    });

    it('lets a fourth source in once one of the three has nothing more to download', async () => {
        const { queue, downloads } = setup({}, { limits: null });
        queue.enqueue(sourceRequest('src-a', 1, [chapter(1)]));
        queue.enqueue(sourceRequest('src-b', 2, [chapter(1)]));
        queue.enqueue(sourceRequest('src-c', 3, [chapter(1)]));
        queue.enqueue(sourceRequest('src-d', 4, [chapter(1), chapter(2)]));
        expect(runningBySource(queue)).toEqual({ 'src-a': 1, 'src-b': 1, 'src-c': 1 });
        downloads[0]?.finish(DONE('/m/a1.cbz'));
        await flush();
        expect(runningBySource(queue)).toEqual({ 'src-b': 1, 'src-c': 1, 'src-d': 2 });
    });

    it('counts a run that is ending for a forgotten chapter until it has ended', async () => {
        const { queue, downloads, db } = setup({}, { limits: { sources: 1, perSource: 1 } });
        queue.enqueue(request([chapter(1)]));
        queue.enqueue(request([chapter(5)], { manga: { remoteId: 8, sourceId: 'src-b', title: 'Bleach', thumbnailUrl: null } }));
        queue.forget([db.findChapter(1, 1)!.id]);
        expect(downloads).toHaveLength(1);
        downloads[0]?.finish({ status: 'cancelled' });
        await flush();
        expect(downloads.map((item) => {
            return item.options.chapterRemoteId;
        })).toEqual([1, 5]);
    });
});

describe('MangaDownloadQueue where a chapter is made', () => {
    it('remembers in the library where a chapter is being made', () => {
        const { queue, db } = setup();
        queue.enqueue(request([chapter(1)]));
        expect(db.outputPathOf(db.findChapter(1, 1)!.id)).toBe(`${ONE_PIECE}/Chapter 1.cbz`);
    });

    it('goes on at the place a chapter had when the app was closed in the middle of it, from the pages it left', () => {
        const { db, mangaId } = libraryWith([chapter(1)]);
        const id = db.findChapter(mangaId, 1)!.id;
        db.markDownloading(id, `${ONE_PIECE}/Chapter 1 (2).cbz`);
        db.failInterrupted();
        const { queue, downloads } = setup({}, { db });
        queue.retry(id);
        expect(downloads[0]?.options).toMatchObject({ outputPath: `${ONE_PIECE}/Chapter 1 (2).cbz`, format: 'cbz' });
    });

    it('makes a chapter in the format of the place it had, even when the setting changed since', () => {
        const { db, mangaId } = libraryWith([chapter(1)]);
        const id = db.findChapter(mangaId, 1)!.id;
        db.markDownloading(id, `${ONE_PIECE}/Chapter 1.cbz`);
        db.markPaused(id);
        const { queue, downloads } = setup({ mangaFormat: 'folder' }, { db });
        queue.resume(id);
        expect(downloads[0]?.options).toMatchObject({ outputPath: `${ONE_PIECE}/Chapter 1.cbz`, format: 'cbz' });
    });

    it('does not go on at a place where the chapter is already, and takes a free one in the format of the settings', () => {
        const { db, mangaId } = libraryWith([chapter(1)]);
        const id = db.findChapter(mangaId, 1)!.id;
        db.markDownloading(id, `${ONE_PIECE}/Chapter 1.cbz`);
        db.failInterrupted();
        const { queue, downloads } = setup({ mangaFormat: 'folder' }, { db, existing: [`${ONE_PIECE}/Chapter 1.cbz`] });
        queue.retry(id);
        expect(downloads[0]?.options).toMatchObject({ outputPath: `${ONE_PIECE}/Chapter 1`, format: 'folder' });
        expect(db.outputPathOf(id)).toBe(`${ONE_PIECE}/Chapter 1`);
    });

    it('does not go on at a place another chapter claims, nor give a new chapter a place another one claims', () => {
        const { db, mangaId } = libraryWith([chapter(1), chapter(2, { name: 'Chapter 1', number: 1, scanlator: 'Other' })]);
        const first = db.findChapter(mangaId, 1)!.id;
        const second = db.findChapter(mangaId, 2)!.id;
        db.markDownloading(first, `${ONE_PIECE}/Chapter 1.cbz`);
        db.markPaused(first);
        db.setOutputPath(second, `${ONE_PIECE}/Chapter 1.cbz`);
        const { queue, downloads } = setup({}, { db });
        queue.retry(second);
        expect(downloads[0]?.options.outputPath).toBe(`${ONE_PIECE}/Chapter 1 (2).cbz`);
    });
});

describe('MangaDownloadQueue the chapters paused when the app last closed', () => {
    it('shows them again as paused, with the pages they kept, and tells nothing until something changes', () => {
        const { db, mangaId } = libraryWith([chapter(1), chapter(2), chapter(3)]);
        const first = db.findChapter(mangaId, 1)!.id;
        const second = db.findChapter(mangaId, 2)!.id;
        db.markDownloading(first, `${ONE_PIECE}/Chapter 1.cbz`);
        db.setPageCount(first, 20);
        db.markPaused(first);
        db.markDownloading(second, `${ONE_PIECE}/Chapter 2.cbz`);
        db.setPageCount(second, 10);
        db.markPaused(second);
        const { queue, updates, counted, downloads } = setup({}, { db, pages: { [`${ONE_PIECE}/Chapter 1.cbz.part`]: 5, [`${ONE_PIECE}/Chapter 2.cbz.part`]: 12 } });
        queue.restore();
        expect(queue.list()).toEqual([
            { chapterId: first, mangaId, mangaTitle: 'One Piece', chapterName: 'Chapter 1', sourceId: 'src-a', status: 'paused', pagesDone: 5, pageCount: 20, percent: 25, bytesPerSecond: null, etaSeconds: null, error: null, missingPages: 0 },
            { chapterId: second, mangaId, mangaTitle: 'One Piece', chapterName: 'Chapter 2', sourceId: 'src-a', status: 'paused', pagesDone: 10, pageCount: 10, percent: 100, bytesPerSecond: null, etaSeconds: null, error: null, missingPages: 0 }
        ]);
        expect(counted).toEqual([`${ONE_PIECE}/Chapter 1.cbz.part`, `${ONE_PIECE}/Chapter 2.cbz.part`]);
        expect(updates).toEqual([]);
        expect(downloads).toEqual([]);
        expect(queue.pendingCount()).toBe(0);
    });

    it('goes on with one from the place it had', () => {
        const { db, mangaId } = libraryWith([chapter(1)]);
        const id = db.findChapter(mangaId, 1)!.id;
        db.markDownloading(id, `${ONE_PIECE}/Chapter 1 (2).cbz`);
        db.markPaused(id);
        const { queue, downloads } = setup({}, { db, existing: [`${ONE_PIECE}/Chapter 1 (2).cbz.part`] });
        queue.restore();
        queue.resume(id);
        expect(downloads[0]?.options).toMatchObject({ outputPath: `${ONE_PIECE}/Chapter 1 (2).cbz`, format: 'cbz' });
        expect(db.getChapter(id)?.status).toBe('downloading');
    });

    it('goes on with all of them at once', () => {
        const { db, mangaId } = libraryWith([chapter(1)]);
        const id = db.findChapter(mangaId, 1)!.id;
        db.markPaused(id);
        const { queue, downloads } = setup({}, { db });
        queue.restore();
        queue.resumeAll();
        expect(downloads.map((item) => {
            return item.options.chapterRemoteId;
        })).toEqual([1]);
    });

    it('cancels one, deleting the pages it kept', () => {
        const { db, mangaId } = libraryWith([chapter(1)]);
        const id = db.findChapter(mangaId, 1)!.id;
        db.markDownloading(id, `${ONE_PIECE}/Chapter 1.cbz`);
        db.markPaused(id);
        const { queue, removed, updates } = setup({}, { db });
        queue.restore();
        queue.cancel(id);
        expect(db.getChapter(id)).toMatchObject({ status: 'cancelled', error: null });
        expect(db.outputPathOf(id)).toBeNull();
        expect(removed).toEqual([`${ONE_PIECE}/Chapter 1.cbz.part`]);
        expect(updates.at(-1)).toMatchObject({ chapterId: id, status: 'cancelled' });
    });

    it('finds the pages of one paused before its place was remembered, and remembers the place', () => {
        const { db, mangaId } = libraryWith([chapter(1)]);
        const id = db.findChapter(mangaId, 1)!.id;
        db.setPageCount(id, 8);
        db.markPaused(id);
        const work = `${ONE_PIECE}/Chapter 1.cbz.part`;
        const { queue, downloads } = setup({}, { db, existing: [work], pages: { [work]: 4 } });
        queue.restore();
        expect(queue.list()[0]).toMatchObject({ status: 'paused', pagesDone: 4, pageCount: 8, percent: 50 });
        expect(db.outputPathOf(id)).toBe(`${ONE_PIECE}/Chapter 1.cbz`);
        queue.resume(id);
        expect(downloads[0]?.options.outputPath).toBe(`${ONE_PIECE}/Chapter 1.cbz`);
    });

    it('skips, when it looks for those pages, a place that is downloaded or claimed by another chapter', () => {
        const { db, mangaId } = libraryWith([chapter(1), chapter(2, { name: 'Chapter 1', number: 1, scanlator: 'Other' })]);
        const id = db.findChapter(mangaId, 1)!.id;
        const other = db.findChapter(mangaId, 2)!.id;
        db.markPaused(id);
        db.markDownloading(other, `${ONE_PIECE}/Chapter 1 (2).cbz`);
        db.failInterrupted();
        const existing = [
            `${ONE_PIECE}/Chapter 1.cbz`,
            `${ONE_PIECE}/Chapter 1.cbz.part`,
            `${ONE_PIECE}/Chapter 1 (2).cbz.part`,
            `${ONE_PIECE}/Chapter 1 (3).cbz.part`
        ];
        const { queue } = setup({}, { db, existing });
        queue.restore();
        expect(db.outputPathOf(id)).toBe(`${ONE_PIECE}/Chapter 1 (3).cbz`);
    });

    it('starts over one whose pages are not found, at a free place', () => {
        const { db, mangaId } = libraryWith([chapter(1)]);
        const id = db.findChapter(mangaId, 1)!.id;
        db.setPageCount(id, 8);
        db.markPaused(id);
        const { queue, downloads, counted } = setup({}, { db, existing: [`${ONE_PIECE}/Chapter 1.cbz`] });
        queue.restore();
        expect(queue.list()[0]).toMatchObject({ status: 'paused', pagesDone: 0, pageCount: 8, percent: 0 });
        expect(counted).toEqual([]);
        expect(db.outputPathOf(id)).toBeNull();
        queue.resume(id);
        expect(downloads[0]?.options.outputPath).toBe(`${ONE_PIECE}/Chapter 1 (2).cbz`);
    });

    it('cancels one whose pages are not found without deleting anything', () => {
        const { db, mangaId } = libraryWith([chapter(1)]);
        const id = db.findChapter(mangaId, 1)!.id;
        db.markPaused(id);
        const { queue, removed } = setup({}, { db });
        queue.restore();
        queue.cancel(id);
        expect(db.getChapter(id)?.status).toBe('cancelled');
        expect(removed).toEqual([]);
    });

    it('gives a percent of 0 to one whose number of pages is not known', () => {
        const { db, mangaId } = libraryWith([chapter(1)]);
        const id = db.findChapter(mangaId, 1)!.id;
        db.markDownloading(id, `${ONE_PIECE}/Chapter 1.cbz`);
        db.markPaused(id);
        const { queue } = setup({}, { db, pages: { [`${ONE_PIECE}/Chapter 1.cbz.part`]: 3 } });
        queue.restore();
        expect(queue.list()[0]).toMatchObject({ pagesDone: 0, pageCount: 0, percent: 0 });
    });

    it('does not show a chapter twice when it is restored again', () => {
        const { db, mangaId } = libraryWith([chapter(1)]);
        db.markPaused(db.findChapter(mangaId, 1)!.id);
        const { queue } = setup({}, { db });
        queue.restore();
        queue.restore();
        expect(queue.list()).toHaveLength(1);
    });

    it('leaves out the chapters that are not paused', () => {
        const { db, mangaId } = libraryWith([chapter(1), chapter(2), chapter(3)]);
        db.markFailed(db.findChapter(mangaId, 1)!.id, 'cancelled', null);
        db.markDone(db.findChapter(mangaId, 2)!.id, '/m/2.cbz', 1, 1);
        const { queue } = setup({}, { db });
        queue.restore();
        expect(queue.list()).toEqual([]);
    });
});

describe('MangaDownloadQueue shutdown', () => {
    it('cancels what runs and deletes its pages, but keeps the pages of a paused one', async () => {
        const { queue, downloads, db, removed } = setup({}, { limits: { sources: 2, perSource: 1 } });
        queue.enqueue(request([chapter(1)]));
        queue.enqueue(request([chapter(10)], { manga: { remoteId: 8, sourceId: 'src-b', title: 'Bleach', thumbnailUrl: null } }));
        queue.pause(db.chaptersOf(1)[0]!.id);
        const closing = queue.shutdown(50);
        downloads.forEach((item) => {
            item.finish({ status: 'cancelled' });
        });
        await closing;
        expect(downloads[0]?.cancel).toHaveBeenCalled();
        expect(downloads[1]?.cancel).toHaveBeenCalled();
        expect(db.chaptersOf(1)[0]?.status).toBe('paused');
        expect(db.outputPathOf(db.chaptersOf(1)[0]!.id)).toBe(`${ONE_PIECE}/Chapter 1.cbz`);
        expect(removed).toEqual([`${DOWNLOADS}/Pullwave Manga/Bleach/Chapter 10.cbz.part`]);
    });

    it('keeps as paused, for the next time the app opens, the chapters that wait in a held queue', async () => {
        const { queue, downloads, db } = setup({}, { limits: { sources: 1, perSource: 1 } });
        queue.enqueue(request([chapter(1), chapter(2)]));
        queue.pauseAll();
        downloads[0]?.finish({ status: 'cancelled' });
        await flush();
        await queue.shutdown(10);
        expect(db.chaptersOf(1).map((item) => {
            return [item.remoteId, item.status];
        })).toEqual([[2, 'paused'], [1, 'paused']]);
    });

    it('leaves the chapters that wait in a queue that is not held for the app to fail when it opens again', async () => {
        const { queue, downloads, db } = setup({}, { limits: { sources: 1, perSource: 1 } });
        queue.enqueue(request([chapter(1), chapter(2)]));
        const closing = queue.shutdown(50);
        downloads[0]?.finish({ status: 'cancelled' });
        await closing;
        expect(db.findChapter(1, 2)?.status).toBe('queued');
    });

    it('does not wait forever for a download that does not end', async () => {
        vi.useFakeTimers();
        try {
            const { queue, removed } = setup();
            queue.enqueue(request([chapter(1)]));
            const closing = queue.shutdown(100);
            await vi.advanceTimersByTimeAsync(100);
            await closing;
            expect(removed).toHaveLength(1);
        } finally {
            vi.useRealTimers();
        }
    });

    it('starts nothing once it is closing', async () => {
        const { queue, downloads } = setup();
        await queue.shutdown(10);
        queue.enqueue(request([chapter(1)]));
        expect(downloads).toHaveLength(0);
        expect(queue.pendingCount()).toBe(1);
    });

    it('does nothing when nothing runs', async () => {
        const { queue, removed } = setup();
        await queue.shutdown(10);
        expect(removed).toEqual([]);
    });
});

describe('MangaDownloadQueue which chapters are new', () => {
    it('gives no time of arrival to the chapters a manga comes with, whether it is added or downloaded', () => {
        const { queue, db } = setup();
        const added = queue.addToLibrary(request([chapter(1), chapter(2)]));
        expect(added?.chapters.map((item) => {return item.addedAt})).toEqual([null, null]);
        const other = queue.enqueue(request([chapter(5)], { manga: { remoteId: 8, sourceId: 'src-a', title: 'Bleach', thumbnailUrl: null } }));
        expect(other?.chapters.map((item) => {return item.addedAt})).toEqual([null]);
        expect(db.list().flatMap((manga) => {return manga.chapters.map((item) => {return item.addedAt})})).toEqual([null, null, null]);
    });

    it('gives a time of arrival to the chapters added to a manga that was in the library already', () => {
        const { queue } = setup();
        queue.addToLibrary(request([chapter(1)]));
        const later = queue.addToLibrary(request([chapter(1), chapter(2), chapter(3)]));
        const byRemote = new Map(
            (later?.chapters ?? []).map((item) => {
                return [item.remoteId, item.addedAt];
            })
        );
        expect(byRemote.get(1)).toBeNull();
        expect(byRemote.get(2)).toBe(1000);
        expect(byRemote.get(3)).toBe(1000);
    });

    it('does the same when the chapters are added by downloading them', () => {
        const { queue } = setup();
        queue.addToLibrary(request([chapter(1)]));
        const later = queue.enqueue(request([chapter(4)]));
        expect(later?.chapters.find((item) => {return item.remoteId === 4})?.addedAt).toBe(1000);
    });
});

describe('MangaDownloadQueue pause, resume and cancel by manga', () => {
    const BLEACH = { manga: { remoteId: 8, sourceId: 'src-b', title: 'Bleach', thumbnailUrl: null } };

    function twoMangas() {
        const context = setup({}, { limits: { sources: 2, perSource: 1 } });
        context.queue.enqueue(request([chapter(1), chapter(2)]));
        context.queue.enqueue(request([chapter(5)], BLEACH));
        const onePiece = context.db.findManga('src-a', 7)!.id;
        const bleach = context.db.findManga('src-b', 8)!.id;
        return { ...context, onePiece, bleach };
    }

    function statuses(queue: MangaDownloadQueue): Array<[string, string]> {
        return queue.list().map((job) => {
            return [`${job.mangaTitle} ${job.chapterName}`, job.status];
        });
    }

    describe('pauseMangas', () => {
        it('ends the run of the chapter that is going on and pauses the ones that wait, without holding the queue', async () => {
            const { queue, downloads, db, heldChanges, updates, onePiece } = twoMangas();
            expect(statuses(queue)).toEqual([['One Piece Chapter 1', 'running'], ['One Piece Chapter 2', 'queued'], ['Bleach Chapter 5', 'running']]);

            queue.pauseMangas([onePiece]);

            expect(downloads[0]?.cancel).toHaveBeenCalledTimes(1);
            expect(downloads[1]?.cancel).not.toHaveBeenCalled();
            expect(db.chaptersOf(onePiece).map((item) => {
                return [item.remoteId, item.status];
            })).toEqual([[2, 'paused'], [1, 'downloading']]);
            downloads[0]?.finish({ status: 'cancelled' });
            await flush();

            expect(db.chaptersOf(onePiece).map((item) => {
                return [item.remoteId, item.status];
            })).toEqual([[2, 'paused'], [1, 'paused']]);
            expect(statuses(queue)).toEqual([['One Piece Chapter 1', 'paused'], ['One Piece Chapter 2', 'paused'], ['Bleach Chapter 5', 'running']]);
            expect(updates.filter((job) => {
                return job.status === 'paused';
            }).map((job) => {
                return job.chapterName;
            })).toEqual(['Chapter 2', 'Chapter 1']);
            expect(queue.isHeld()).toBe(false);
            expect(heldChanges).toEqual([]);
            expect(downloads).toHaveLength(2);
        });

        it('pauses several mangas at once and leaves the others going on', () => {
            const { queue, downloads, onePiece, bleach, state } = twoMangas();
            const before = state.libraryChanges;

            queue.pauseMangas([onePiece, bleach]);

            expect(downloads.map((item) => {
                return item.cancel.mock.calls.length;
            })).toEqual([1, 1]);
            expect(statuses(queue)).toEqual([['One Piece Chapter 1', 'running'], ['One Piece Chapter 2', 'paused'], ['Bleach Chapter 5', 'running']]);
            expect(state.libraryChanges).toBe(before + 1);
        });

        it('does nothing for an unknown id and for no ids, and keeps a chapter that is paused as it is', async () => {
            const { queue, downloads, db, onePiece, bleach } = twoMangas();
            queue.pauseMangas([onePiece]);
            downloads[0]?.finish({ status: 'cancelled' });
            await flush();
            const pausedBefore = queue.list();

            queue.pauseMangas([onePiece, 9999]);
            queue.pauseMangas([]);

            expect(queue.list()).toEqual(pausedBefore);
            expect(downloads[0]?.cancel).toHaveBeenCalledTimes(1);
            expect(downloads[1]?.cancel).not.toHaveBeenCalled();
            expect(db.getChapter(db.chaptersOf(bleach)[0]!.id)?.status).toBe('downloading');
        });

        it('does not start a chapter that was paused while it waited, even when a place is free', async () => {
            const { queue, downloads, onePiece } = twoMangas();
            queue.pauseMangas([onePiece]);
            downloads[0]?.finish({ status: 'cancelled' });
            await flush();
            downloads[1]?.finish(DONE('/m/5.cbz'));
            await flush();

            expect(downloads).toHaveLength(2);
            expect(statuses(queue)).toEqual([['One Piece Chapter 1', 'paused'], ['One Piece Chapter 2', 'paused']]);
        });

        it('pauses by itself a chapter that waits in a held queue, and RESUME ALL queues it again with the others', async () => {
            const { queue, downloads, onePiece, bleach, state } = twoMangas();
            queue.pauseAll();
            queue.pauseMangas([onePiece]);
            downloads[0]?.finish({ status: 'cancelled' });
            downloads[1]?.finish({ status: 'cancelled' });
            await flush();
            expect(statuses(queue)).toEqual([['One Piece Chapter 1', 'paused'], ['One Piece Chapter 2', 'paused'], ['Bleach Chapter 5', 'paused']]);

            const libraryBefore = state.libraryChanges;
            const entriesBefore = state.entryChanges.length;
            queue.resumeAll();

            expect(state.libraryChanges).toBe(libraryBefore);
            expect(state.entryChanges.slice(entriesBefore)).toEqual([onePiece, onePiece, onePiece, bleach, bleach]);
            expect(statuses(queue)).toEqual([['One Piece Chapter 1', 'running'], ['One Piece Chapter 2', 'queued'], ['Bleach Chapter 5', 'running']]);
            expect(downloads.map((item) => {
                return item.options.chapterRemoteId;
            })).toEqual([1, 5, 1, 5]);
        });
    });

    describe('resumeMangas', () => {
        it('queues again the paused chapters of the manga, and the first one goes on from the same place', async () => {
            const { queue, downloads, db, onePiece, bleach, state } = twoMangas();
            queue.pauseMangas([onePiece, bleach]);
            downloads[0]?.finish({ status: 'cancelled' });
            downloads[1]?.finish({ status: 'cancelled' });
            await flush();
            expect(statuses(queue).map(([, status]) => {
                return status;
            })).toEqual(['paused', 'paused', 'paused']);

            const libraryBefore = state.libraryChanges;
            const entriesBefore = state.entryChanges.length;
            queue.resumeMangas([onePiece]);

            expect(state.libraryChanges).toBe(libraryBefore);
            expect(state.entryChanges.slice(entriesBefore)).toEqual([onePiece, onePiece, onePiece]);
            expect(statuses(queue)).toEqual([['One Piece Chapter 1', 'running'], ['One Piece Chapter 2', 'queued'], ['Bleach Chapter 5', 'paused']]);
            expect(downloads).toHaveLength(3);
            expect(downloads[2]?.options.chapterRemoteId).toBe(1);
            expect(downloads[2]?.options.outputPath).toBe(downloads[0]?.options.outputPath);
            expect(db.chaptersOf(bleach)[0]?.status).toBe('paused');
        });

        it('does nothing for the chapters that are running or waiting, for an unknown id and for no ids', () => {
            const { queue, downloads, onePiece, bleach } = twoMangas();
            const before = statuses(queue);

            queue.resumeMangas([onePiece, bleach]);
            queue.resumeMangas([9999]);
            queue.resumeMangas([]);

            expect(statuses(queue)).toEqual(before);
            expect(downloads).toHaveLength(2);
        });

        it('starts a chapter resumed in a held queue, and keeps the rest waiting', async () => {
            const { queue, downloads, onePiece } = twoMangas();
            queue.pauseAll();
            downloads[0]?.finish({ status: 'cancelled' });
            downloads[1]?.finish({ status: 'cancelled' });
            await flush();

            queue.resumeMangas([onePiece]);

            expect(queue.isHeld()).toBe(true);
            expect(downloads.map((item) => {
                return item.options.chapterRemoteId;
            })).toEqual([1, 5, 1]);
        });
    });

    describe('cancelMangas', () => {
        it('cancels the chapter that is going on, the ones that wait and the ones that are paused, and leaves the other manga alone', async () => {
            const { queue, downloads, db, removed, onePiece, state } = twoMangas();
            const libraryBefore = state.libraryChanges;
            const entriesBefore = state.entryChanges.length;

            queue.cancelMangas([onePiece]);

            expect(downloads[0]?.cancel).toHaveBeenCalledTimes(1);
            expect(downloads[1]?.cancel).not.toHaveBeenCalled();
            expect(db.chaptersOf(onePiece).find((item) => {
                return item.remoteId === 2;
            })?.status).toBe('cancelled');
            downloads[0]?.finish({ status: 'cancelled' });
            await flush();

            expect(statuses(queue)).toEqual([['One Piece Chapter 1', 'cancelled'], ['One Piece Chapter 2', 'cancelled'], ['Bleach Chapter 5', 'running']]);
            expect(db.chaptersOf(onePiece).map((item) => {
                return item.status;
            })).toEqual(['cancelled', 'cancelled']);
            expect(removed).toEqual([chapterWorkDirectory(downloads[0]!.options.outputPath)]);
            expect(state.libraryChanges).toBe(libraryBefore);
            expect(state.entryChanges.slice(entriesBefore)).toEqual([onePiece, onePiece]);
        });

        it('cancels the paused chapters of the manga and forgets the pages they kept', async () => {
            const { queue, downloads, db, removed, onePiece } = twoMangas();
            queue.pauseMangas([onePiece]);
            downloads[0]?.finish({ status: 'cancelled' });
            await flush();
            removed.length = 0;

            queue.cancelMangas([onePiece]);

            expect(statuses(queue)).toEqual([['One Piece Chapter 1', 'cancelled'], ['One Piece Chapter 2', 'cancelled'], ['Bleach Chapter 5', 'running']]);
            expect(db.chaptersOf(onePiece).map((item) => {
                return item.status;
            })).toEqual(['cancelled', 'cancelled']);
        });

        it('cancels every manga when all of them are given, and starts nothing after', async () => {
            const { queue, downloads, onePiece, bleach } = twoMangas();

            queue.cancelMangas([onePiece, bleach]);
            downloads[0]?.finish({ status: 'cancelled' });
            downloads[1]?.finish({ status: 'cancelled' });
            await flush();

            expect(statuses(queue)).toEqual([['One Piece Chapter 1', 'cancelled'], ['One Piece Chapter 2', 'cancelled'], ['Bleach Chapter 5', 'cancelled']]);
            expect(downloads).toHaveLength(2);
            expect(queue.pendingCount()).toBe(0);
        });

        it('keeps the chapters that were already cancelled, and does nothing for an unknown id or for no ids', async () => {
            const { queue, downloads, onePiece } = twoMangas();
            queue.cancelMangas([onePiece]);
            downloads[0]?.finish({ status: 'cancelled' });
            await flush();
            const before = queue.list();

            queue.cancelMangas([onePiece]);
            queue.cancelMangas([9999]);
            queue.cancelMangas([]);

            expect(queue.list()).toEqual(before);
            expect(downloads[0]?.cancel).toHaveBeenCalledTimes(1);
        });
    });
});

describe('MangaDownloadQueue automatic retries for new chapters', () => {
    const FAILURE: Result = { status: 'error', error: { code: 'EMPTY_CHAPTER', message: 'no pages yet' } };

    afterEach(() => {
        vi.useRealTimers();
    });

    it('uses 1 hour interval and 24 max attempts by default', () => {
        expect(MANGA_AUTO_RETRY_INTERVAL_MS).toBe(60 * 60 * 1000);
        expect(MANGA_AUTO_RETRY_MAX_ATTEMPTS).toBe(24);
    });

    it('does not schedule automatic retries for manual enqueue or downloadMissing failures', async () => {
        vi.useFakeTimers();
        const { queue, downloads, db } = setup();
        queue.enqueue(request([chapter(1)]));
        const ch1 = db.findChapter(1, 1)!.id;
        downloads[0]?.finish(FAILURE);
        await flush();

        expect(queue.list()[0]).toMatchObject({ chapterId: ch1, status: 'error' });
        expect(queue.list()[0]?.autoRetry).toBeUndefined();
        expect(db.getAutoRetry(ch1)).toBeNull();

        const other = db.upsertManga({ remoteId: 8, sourceId: 'src-b', title: 'Bleach', thumbnailUrl: null });
        db.registerChapters(other.id, [chapter(2)]);
        const ch2 = db.findChapter(other.id, 2)!.id;
        queue.downloadMissing([other.id]);
        expect(downloads).toHaveLength(2);
        expect(downloads[1]?.options.chapterRemoteId).toBe(2);
        downloads[1]?.finish(FAILURE);
        await flush();

        const job2 = queue.list().find((job) => {
            return job.chapterId === ch2;
        });
        expect(job2).toMatchObject({ chapterId: ch2, status: 'error' });
        expect(job2?.autoRetry).toBeUndefined();
        expect(db.getAutoRetry(ch2)).toBeNull();

        await vi.advanceTimersByTimeAsync(MANGA_AUTO_RETRY_INTERVAL_MS * 2);
        expect(downloads).toHaveLength(2);
    });

    it('does not enable auto-retry for chapters already done, incomplete or active when downloadChapters is called', () => {
        const { queue, downloads, db } = setup();
        const manga = db.upsertManga({ remoteId: 7, sourceId: 'src-a', title: 'One Piece', thumbnailUrl: null });
        db.registerChapters(manga.id, [chapter(1), chapter(2), chapter(3)]);
        const chDone = db.findChapter(manga.id, 1)!.id;
        const chIncomplete = db.findChapter(manga.id, 2)!.id;
        const chActive = db.findChapter(manga.id, 3)!.id;
        db.markDone(chDone, '/m/1.cbz', 10, 1);
        db.markIncomplete(chIncomplete, '/m/2.cbz', 10, 2);
        queue.enqueue(request([chapter(3)]));

        queue.downloadChapters(manga.id, [1, 2, 3]);

        expect(db.getAutoRetry(chDone)).toBeNull();
        expect(db.getAutoRetry(chIncomplete)).toBeNull();
        expect(db.getAutoRetry(chActive)).toBeNull();
        expect(downloads).toHaveLength(1);
    });

    it('retries failed new-chapter downloads hourly up to the max attempts and stops afterwards', async () => {
        vi.useFakeTimers();
        const { db, mangaId } = libraryWith([chapter(1)]);
        const { queue, downloads, updates, clock } = setup({}, { db, autoRetryIntervalMs: 60_000, autoRetryMaxAttempts: 2 });
        clock.now = 10_000;
        const chapterId = db.findChapter(mangaId, 1)!.id;

        queue.downloadChapters(mangaId, [1]);
        expect(downloads).toHaveLength(1);

        downloads[0]?.finish(FAILURE);
        await flush();
        expect(queue.list()).toEqual([
            expect.objectContaining({
                chapterId,
                status: 'error',
                error: FAILURE.error,
                autoRetry: { nextAt: 70_000, attempt: 1, max: 2 }
            })
        ]);
        expect(db.getAutoRetry(chapterId)).toEqual({ chapterId, attempts: 1, nextRetryAt: 70_000 });

        clock.now = 69_999;
        await vi.advanceTimersByTimeAsync(59_999);
        expect(downloads).toHaveLength(1);

        clock.now = 70_000;
        await vi.advanceTimersByTimeAsync(1);
        expect(downloads).toHaveLength(2);
        expect(db.getAutoRetry(chapterId)).toEqual({ chapterId, attempts: 1, nextRetryAt: null });

        downloads[1]?.finish(FAILURE);
        await flush();
        expect(queue.list()[0]?.autoRetry).toEqual({ nextAt: 130_000, attempt: 2, max: 2 });

        clock.now = 130_000;
        await vi.advanceTimersByTimeAsync(60_000);
        expect(downloads).toHaveLength(3);

        downloads[2]?.finish(FAILURE);
        await flush();
        expect(queue.list()[0]?.status).toBe('error');
        expect(queue.list()[0]?.autoRetry).toBeUndefined();
        expect(updates.at(-1)?.autoRetry).toBeUndefined();
        expect(db.getAutoRetry(chapterId)).toBeNull();

        clock.now = 500_000;
        await vi.advanceTimersByTimeAsync(370_000);
        expect(downloads).toHaveLength(3);
    });

    it('clears auto-retry when a retry finishes as done or incomplete', async () => {
        vi.useFakeTimers();
        const { db, mangaId } = libraryWith([chapter(1), chapter(2)]);
        const { queue, downloads, clock } = setup({}, { db, limits: { sources: 2, perSource: 2 }, autoRetryIntervalMs: 60_000 });
        clock.now = 1000;
        const ch1 = db.findChapter(mangaId, 1)!.id;
        const ch2 = db.findChapter(mangaId, 2)!.id;

        queue.downloadChapters(mangaId, [1, 2]);
        downloads[0]?.finish(FAILURE);
        downloads[1]?.finish(FAILURE);
        await flush();
        expect(db.getAutoRetry(ch1)).toEqual({ chapterId: ch1, attempts: 1, nextRetryAt: 61_000 });
        expect(db.getAutoRetry(ch2)).toEqual({ chapterId: ch2, attempts: 1, nextRetryAt: 61_000 });

        clock.now = 61_000;
        await vi.advanceTimersByTimeAsync(60_000);
        expect(downloads).toHaveLength(4);

        downloads[2]?.finish({ status: 'done', value: { filePath: '/m/1.cbz', sizeBytes: 10, pageCount: 3, missingPages: [] } });
        downloads[3]?.finish({ status: 'done', value: { filePath: '/m/2.cbz', sizeBytes: 10, pageCount: 3, missingPages: [2] } });
        await flush();

        expect(db.getAutoRetry(ch1)).toBeNull();
        expect(db.getAutoRetry(ch2)).toBeNull();
        expect(queue.list()).toEqual([]);
    });

    it('stops automatic retries on demand, updates the card and allows clearing it afterwards', async () => {
        vi.useFakeTimers();
        const { db, mangaId } = libraryWith([chapter(1), chapter(2)]);
        const { queue, downloads, updates, clock } = setup({}, { db, limits: { sources: 2, perSource: 2 }, autoRetryIntervalMs: 60_000 });
        clock.now = 5000;
        const chAuto = db.findChapter(mangaId, 1)!.id;
        const chManual = db.findChapter(mangaId, 2)!.id;

        queue.downloadChapters(mangaId, [1]);
        queue.downloadMissing([mangaId]);
        downloads[0]?.finish(FAILURE);
        downloads[1]?.finish(FAILURE);
        await flush();

        queue.clearFinished();
        expect(
            queue.list().map((job) => {
                return job.chapterId;
            })
        ).toEqual([chAuto]);
        expect(db.getAutoRetry(chManual)).toBeNull();

        queue.stopAutoRetry(999);
        queue.stopAutoRetry(chAuto);
        expect(db.getAutoRetry(chAuto)).toBeNull();
        expect(queue.list()[0]?.autoRetry).toBeUndefined();
        expect(updates.at(-1)).toMatchObject({ chapterId: chAuto, status: 'error' });
        expect(updates.at(-1)?.autoRetry).toBeUndefined();

        clock.now = 120_000;
        await vi.advanceTimersByTimeAsync(115_000);
        expect(downloads).toHaveLength(2);

        queue.clearFinished();
        expect(queue.list()).toEqual([]);
    });

    it('supports manual retry while auto-retry is pending and cancels auto-retry on cancel or forget', async () => {
        vi.useFakeTimers();
        const { db, mangaId } = libraryWith([chapter(1), chapter(2), chapter(3)]);
        const { queue, downloads, clock } = setup({}, { db, limits: { sources: 3, perSource: 3 }, autoRetryIntervalMs: 60_000 });
        clock.now = 1000;
        const ch1 = db.findChapter(mangaId, 1)!.id;
        const ch2 = db.findChapter(mangaId, 2)!.id;
        const ch3 = db.findChapter(mangaId, 3)!.id;

        queue.downloadChapters(mangaId, [1, 2, 3]);
        downloads[0]?.finish(FAILURE);
        downloads[1]?.finish(FAILURE);
        await flush();

        queue.retry(ch1);
        expect(downloads).toHaveLength(4);
        expect(db.getAutoRetry(ch1)).toEqual({ chapterId: ch1, attempts: 1, nextRetryAt: null });

        queue.cancel(ch2);
        expect(db.getAutoRetry(ch2)).toBeNull();
        expect(
            queue.list().find((job) => {
                return job.chapterId === ch2;
            })?.autoRetry
        ).toBeUndefined();

        queue.cancel(ch3);
        downloads[2]?.finish({ status: 'cancelled' });
        await flush();
        expect(db.getAutoRetry(ch3)).toBeNull();

        downloads[3]?.finish(FAILURE);
        await flush();
        expect(db.getAutoRetry(ch1)).toEqual({ chapterId: ch1, attempts: 2, nextRetryAt: 61_000 });

        queue.forget([ch1]);
        expect(db.getAutoRetry(ch1)).toBeNull();
        clock.now = 200_000;
        await vi.advanceTimersByTimeAsync(199_000);
        expect(downloads).toHaveLength(4);
    });

    it('defers due automatic retries while paused or moving folders and flushes them once both clear', async () => {
        vi.useFakeTimers();
        const { db, mangaId } = libraryWith([chapter(1)]);
        const { queue, downloads, clock } = setup({}, { db, autoRetryIntervalMs: 60_000 });
        clock.now = 1000;

        queue.downloadChapters(mangaId, [1]);
        downloads[0]?.finish(FAILURE);
        await flush();

        queue.pauseAll();
        queue.setFoldersMoving(true);
        clock.now = 61_000;
        await vi.advanceTimersByTimeAsync(60_000);
        expect(downloads).toHaveLength(1);

        queue.setFoldersMoving(false);
        expect(downloads).toHaveLength(1);

        queue.resumeAll();
        expect(downloads).toHaveLength(2);

        downloads[1]?.finish(FAILURE);
        await flush();

        queue.setFoldersMoving(true);
        clock.now = 121_000;
        await vi.advanceTimersByTimeAsync(60_000);
        expect(downloads).toHaveLength(2);

        queue.setFoldersMoving(false);
        expect(downloads).toHaveLength(3);
    });

    it('restores scheduled, overdue and interrupted auto-retries on startup and prunes finished or exhausted ones', async () => {
        vi.useFakeTimers();
        const { db, mangaId } = libraryWith([chapter(1), chapter(2), chapter(3), chapter(4), chapter(5), chapter(6)]);
        const chFuture = db.findChapter(mangaId, 1)!.id;
        const chOverdue = db.findChapter(mangaId, 2)!.id;
        const chInterrupted = db.findChapter(mangaId, 3)!.id;
        const chExhausted = db.findChapter(mangaId, 4)!.id;
        const chOverMax = db.findChapter(mangaId, 5)!.id;
        const chIncomplete = db.findChapter(mangaId, 6)!.id;

        [chFuture, chOverdue, chInterrupted, chExhausted, chOverMax, chIncomplete].forEach((id) => {
            db.enableAutoRetry(id);
        });
        db.markFailed(chFuture, 'error', { code: 'REQUEST_FAILED', message: 'later' });
        db.scheduleAutoRetry(chFuture, 1, 120_000);

        db.markFailed(chOverdue, 'error', { code: 'REQUEST_FAILED', message: 'overdue' });
        db.scheduleAutoRetry(chOverdue, 2, 50_000);

        db.markDownloading(chInterrupted, '/m/3.cbz');
        db.failInterrupted();

        db.markFailed(chExhausted, 'error', { code: 'REQUEST_FAILED', message: 'done trying' });
        db.scheduleAutoRetry(chExhausted, 3, 120_000);
        db.clearAutoRetrySchedule(chExhausted);

        db.markFailed(chOverMax, 'error', { code: 'REQUEST_FAILED', message: 'too many' });
        db.scheduleAutoRetry(chOverMax, 4, 120_000);

        db.markIncomplete(chIncomplete, '/m/6.cbz', 10, 2);

        const { queue, downloads, clock } = setup({}, { db, limits: { sources: 3, perSource: 3 }, autoRetryIntervalMs: 60_000, autoRetryMaxAttempts: 3 });
        clock.now = 100_000;
        queue.restore();

        expect(
            queue.list().map((job) => {
                return { chapterId: job.chapterId, status: job.status, autoRetry: job.autoRetry };
            })
        ).toEqual([
            { chapterId: chFuture, status: 'error', autoRetry: { nextAt: 120_000, attempt: 1, max: 3 } },
            { chapterId: chOverdue, status: 'error', autoRetry: { nextAt: 50_000, attempt: 2, max: 3 } },
            { chapterId: chInterrupted, status: 'error', autoRetry: { nextAt: 160_000, attempt: 1, max: 3 } }
        ]);
        expect(db.getAutoRetry(chExhausted)).toBeNull();
        expect(db.getAutoRetry(chOverMax)).toBeNull();
        expect(db.getAutoRetry(chIncomplete)).toBeNull();

        await vi.advanceTimersByTimeAsync(0);
        expect(
            downloads.map((item) => {
                return item.options.chapterRemoteId;
            })
        ).toEqual([2]);

        clock.now = 120_000;
        await vi.advanceTimersByTimeAsync(20_000);
        expect(
            downloads.map((item) => {
                return item.options.chapterRemoteId;
            })
        ).toEqual([2, 1]);

        clock.now = 160_000;
        await vi.advanceTimersByTimeAsync(40_000);
        expect(
            downloads.map((item) => {
                return item.options.chapterRemoteId;
            })
        ).toEqual([2, 1, 3]);
    });

    it('preserves an in-flight auto-retry chapter on graceful shutdown, clears output_path and cancels armed retry timers', async () => {
        vi.useFakeTimers();
        const { db, mangaId } = libraryWith([chapter(1), chapter(2)]);
        const { queue, downloads, clock } = setup({ mangaFormat: 'cbz' }, { db, limits: { sources: 2, perSource: 2 }, autoRetryIntervalMs: 60_000 });
        clock.now = 10_000;
        const chAuto = db.findChapter(mangaId, 1)!.id;
        const chManual = db.findChapter(mangaId, 2)!.id;

        queue.downloadChapters(mangaId, [1]);
        queue.downloadMissing([mangaId]);
        expect(downloads).toHaveLength(2);
        expect(db.outputPathOf(chAuto)).toBe(`${ONE_PIECE}/Chapter 1.cbz`);

        const closing = queue.shutdown(500);
        downloads[0]?.finish({ status: 'cancelled' });
        downloads[1]?.finish({ status: 'cancelled' });
        await flush();
        await closing;

        expect(db.getChapter(chAuto)?.status).toBe('downloading');
        expect(db.outputPathOf(chAuto)).toBeNull();
        expect(db.getAutoRetry(chAuto)).toEqual({ chapterId: chAuto, attempts: 0, nextRetryAt: null });
        expect(db.getChapter(chManual)?.status).toBe('cancelled');

        db.failInterrupted();
        const next = setup({ mangaDirectory: '/new-root', mangaFormat: 'folder' }, { db, autoRetryIntervalMs: 60_000 });
        next.clock.now = 20_000;
        next.queue.restore();
        expect(next.queue.list()).toEqual([
            expect.objectContaining({
                chapterId: chAuto,
                status: 'error',
                autoRetry: { nextAt: 80_000, attempt: 1, max: 24 }
            })
        ]);
        const closingNext = next.queue.shutdown(0);
        await vi.advanceTimersByTimeAsync(0);
        await closingNext;

        next.clock.now = 200_000;
        await vi.advanceTimersByTimeAsync(180_000);
        expect(next.downloads).toEqual([]);

        const third = setup({ mangaDirectory: '/new-root', mangaFormat: 'folder' }, { db, autoRetryIntervalMs: 60_000 });
        third.clock.now = 80_000;
        third.queue.restore();
        await vi.advanceTimersByTimeAsync(0);
        expect(third.downloads).toHaveLength(1);
        expect(third.downloads[0]?.options.outputPath).toBe('/new-root/One Piece/Chapter 1');
    });

    it('runs MAX_TRIES immediate retries on transient failures before scheduling hourly retry and resets immediate tries on each hourly retry', async () => {
        vi.useFakeTimers();
        const transient: Result = { status: 'error', error: { code: 'REQUEST_FAILED', message: '502' } };
        const { db, mangaId } = libraryWith([chapter(1)]);
        const { queue, downloads, clock } = setup({}, { db, autoRetryIntervalMs: 60_000, autoRetryMaxAttempts: 2 });
        clock.now = 10_000;
        const ch1 = db.findChapter(mangaId, 1)!.id;

        queue.downloadChapters(mangaId, [1]);
        for (let attempt = 0; attempt < MAX_TRIES; attempt += 1) {
            downloads[attempt]?.finish(transient);
            await flush();
        }
        expect(downloads).toHaveLength(MAX_TRIES);
        expect(db.getAutoRetry(ch1)).toEqual({ chapterId: ch1, attempts: 1, nextRetryAt: 70_000 });

        clock.now = 70_000;
        await vi.advanceTimersByTimeAsync(60_000);
        expect(downloads).toHaveLength(MAX_TRIES + 1);
        for (let attempt = 0; attempt < MAX_TRIES; attempt += 1) {
            downloads[MAX_TRIES + attempt]?.finish(transient);
            await flush();
        }
        expect(downloads).toHaveLength(MAX_TRIES * 2);
        expect(db.getAutoRetry(ch1)).toEqual({ chapterId: ch1, attempts: 2, nextRetryAt: 130_000 });
    });

    it('clears auto-retry immediately when cancelling a running chapter so a concurrent shutdown or error cannot resurrect it', async () => {
        vi.useFakeTimers();
        const { db, mangaId } = libraryWith([chapter(1), chapter(2)]);
        const { queue, downloads } = setup({}, { db, limits: { sources: 2, perSource: 2 }, autoRetryIntervalMs: 60_000 });
        const ch1 = db.findChapter(mangaId, 1)!.id;
        const ch2 = db.findChapter(mangaId, 2)!.id;

        queue.downloadChapters(mangaId, [1, 2]);
        queue.cancel(ch1);
        expect(db.getAutoRetry(ch1)).toBeNull();
        queue.cancel(ch2);
        expect(db.getAutoRetry(ch2)).toBeNull();

        const closing = queue.shutdown(500);
        downloads[0]?.finish({ status: 'cancelled' });
        downloads[1]?.finish(FAILURE);
        await flush();
        await closing;

        expect(db.getChapter(ch1)?.status).toBe('cancelled');
        expect(db.getAutoRetry(ch1)).toBeNull();
        expect(db.getAutoRetry(ch2)).toBeNull();
    });

    it('clears deferred auto-retries and running auto-retries when stopAutoRetry is called, and resets attempts when downloadChapters is called again', async () => {
        vi.useFakeTimers();
        const { db, mangaId } = libraryWith([chapter(1), chapter(2)]);
        const { queue, downloads, clock } = setup({}, { db, limits: { sources: 2, perSource: 2 }, autoRetryIntervalMs: 60_000 });
        clock.now = 1000;
        const ch1 = db.findChapter(mangaId, 1)!.id;
        const ch2 = db.findChapter(mangaId, 2)!.id;

        queue.downloadChapters(mangaId, [1, 2]);
        downloads[0]?.finish(FAILURE);
        await flush();
        queue.stopAutoRetry(ch2);
        downloads[1]?.finish(FAILURE);
        await flush();
        expect(db.getAutoRetry(ch2)).toBeNull();
        expect(
            queue.list().find((job) => {
                return job.chapterId === ch2;
            })?.autoRetry
        ).toBeUndefined();

        queue.pauseAll();
        clock.now = 61_000;
        await vi.advanceTimersByTimeAsync(60_000);
        queue.stopAutoRetry(ch1);
        queue.resumeAll();
        expect(downloads).toHaveLength(2);

        queue.downloadChapters(mangaId, [1]);
        expect(db.getAutoRetry(ch1)).toEqual({ chapterId: ch1, attempts: 0, nextRetryAt: null });
        downloads[2]?.finish(FAILURE);
        await flush();
        expect(db.getAutoRetry(ch1)).toEqual({ chapterId: ch1, attempts: 1, nextRetryAt: 121_000 });

        queue.downloadChapters(mangaId, [1]);
        expect(db.getAutoRetry(ch1)).toEqual({ chapterId: ch1, attempts: 0, nextRetryAt: null });
        expect(downloads).toHaveLength(4);
    });

    it('clears autoRetry from the job and notifies listeners if a chapter was completed externally before its timer fired', async () => {
        vi.useFakeTimers();
        const { db, mangaId } = libraryWith([chapter(1)]);
        const { queue, downloads, updates, clock } = setup({}, { db, autoRetryIntervalMs: 60_000 });
        clock.now = 1000;
        const ch1 = db.findChapter(mangaId, 1)!.id;

        queue.downloadChapters(mangaId, [1]);
        downloads[0]?.finish(FAILURE);
        await flush();
        expect(queue.list()[0]?.autoRetry).toEqual({ nextAt: 61_000, attempt: 1, max: 24 });

        db.markDone(ch1, '/imported/Chapter 1.cbz', 100, 3);
        clock.now = 61_000;
        await vi.advanceTimersByTimeAsync(60_000);

        expect(downloads).toHaveLength(1);
        expect(db.getAutoRetry(ch1)).toBeNull();
        expect(queue.list()[0]?.autoRetry).toBeUndefined();
        expect(updates.at(-1)?.autoRetry).toBeUndefined();
        queue.clearFinished();
        expect(queue.list()).toEqual([]);
    });

    it('cleans up cleanly if a scheduled chapter was dropped from the library before its timer fires', async () => {
        vi.useFakeTimers();
        const { db, mangaId } = libraryWith([chapter(1), chapter(2)]);
        const { queue, downloads, clock } = setup({}, { db, autoRetryIntervalMs: 60_000 });
        clock.now = 1000;
        const ch2 = db.findChapter(mangaId, 2)!.id;

        queue.downloadChapters(mangaId, [2]);
        downloads[0]?.finish(FAILURE);
        await flush();
        expect(queue.list()).toHaveLength(1);

        db.moveToSource(mangaId, {
            manga: { remoteId: 70, sourceId: 'src-b', title: 'One Piece', thumbnailUrl: null },
            details: null,
            chapters: [chapter(1)]
        });
        expect(db.getChapter(ch2)).toBeNull();

        clock.now = 61_000;
        await vi.advanceTimersByTimeAsync(60_000);
        expect(downloads).toHaveLength(1);
        expect(queue.list()).toEqual([]);
    });
});

describe('MangaDownloadQueue automatic disk fallback', () => {
    it('switches proactively before downloading when ensureSpace chooses a fallback volume', async () => {
        const db = new MangaDb(':memory:', () => {
            return 1000;
        });
        const downloads: Download[] = [];
        const ensureSpace = vi.fn(async () => {
            return { volumeId: 'disk-2', rootPath: '/mnt/disk-2' };
        });
        const queue = new MangaDownloadQueue({
            db,
            platform: 'linux',
            defaultDownloadDir: '/mnt/disk-1',
            getSettings: () => {
                return { mangaDirectory: '/mnt/disk-1', mangaFormat: 'cbz' };
            },
            baseDirectory: () => {
                return '/mnt/disk-1';
            },
            volumeIdOfPath: (path) => {
                return path.startsWith('/mnt/disk-2') ? 'disk-2' : 'primary';
            },
            ensureSpace,
            fallbackVolume: vi.fn(async () => {
                return null;
            }),
            ensureDirectory: vi.fn(),
            pathExists: () => {
                return false;
            },
            removePath: vi.fn(),
            countCompletePages: () => {
                return 0;
            },
            onJobUpdate: vi.fn(),
            onLibraryChanged: vi.fn(),
            onLibraryEntryChanged: vi.fn(),
            onHeldChange: vi.fn(),
            download: (options) => {
                let finish: (result: Result) => void = () => {
                    return undefined;
                };
                const result = new Promise<Result>((resolve) => {
                    finish = resolve;
                });
                const cancel = vi.fn();
                downloads.push({ options, cancel, finish });
                return { result, cancel };
            }
        });

        queue.enqueue(request([chapter(1)]));
        await flush();

        expect(ensureSpace).toHaveBeenCalledWith('/mnt/disk-1/One Piece/Chapter 1.cbz', new Set());
        expect(downloads).toHaveLength(1);
        expect(downloads[0]?.options.outputPath).toBe('/mnt/disk-2/One Piece/Chapter 1.cbz');
    });

    it('falls back reactively on ENOSPC DISK error, ignores existing manga folder on full disk, and retries on disk 2', async () => {
        const db = new MangaDb(':memory:', () => {
            return 1000;
        });
        const downloads: Download[] = [];
        const removedPaths: string[] = [];
        const manga = db.upsertManga({ remoteId: 7, sourceId: 'src-a', title: 'One Piece', thumbnailUrl: null });
        const ch1 = db.ensureChapter(manga.id, chapter(1));
        db.ensureChapter(manga.id, chapter(2));
        db.markDone(ch1.id, '/mnt/disk-1/One Piece/Chapter 1.cbz', 100, 1);
        const fallbackVolume = vi.fn(async () => {
            return { volumeId: 'disk-2', rootPath: '/mnt/disk-2' };
        });
        const queue = new MangaDownloadQueue({
            db,
            platform: 'linux',
            defaultDownloadDir: '/mnt/disk-1',
            getSettings: () => {
                return { mangaDirectory: '/mnt/disk-1', mangaFormat: 'cbz' };
            },
            baseDirectory: () => {
                return '/mnt/disk-1';
            },
            volumeIdOfPath: (path) => {
                return path.startsWith('/mnt/disk-2') ? 'disk-2' : 'primary';
            },
            fallbackVolume,
            ensureDirectory: vi.fn(),
            pathExists: (path) => {
                return path === '/mnt/disk-1/One Piece';
            },
            removePath: (path) => {
                removedPaths.push(path);
            },
            countCompletePages: () => {
                return 0;
            },
            onJobUpdate: vi.fn(),
            onLibraryChanged: vi.fn(),
            onLibraryEntryChanged: vi.fn(),
            onHeldChange: vi.fn(),
            download: (options) => {
                let finish: (result: Result) => void = () => {
                    return undefined;
                };
                const result = new Promise<Result>((resolve) => {
                    finish = resolve;
                });
                const cancel = vi.fn();
                downloads.push({ options, cancel, finish });
                return { result, cancel };
            }
        });

        queue.downloadChapters(manga.id, [2]);
        expect(downloads[0]?.options.outputPath).toBe('/mnt/disk-1/One Piece/Chapter 2.cbz');

        downloads[0]?.finish({
            status: 'error',
            error: { code: 'DISK', message: 'Write failed', details: { operation: 'download', occurredAt: 1000, systemCode: 'EDQUOT' } }
        });
        await flush();

        expect(fallbackVolume).toHaveBeenCalledWith('/mnt/disk-1/One Piece/Chapter 2.cbz', new Set(['primary']));
        expect(removedPaths).toEqual([chapterWorkDirectory('/mnt/disk-1/One Piece/Chapter 2.cbz')]);
        expect(downloads).toHaveLength(2);
        expect(downloads[1]?.options.outputPath).toBe('/mnt/disk-2/One Piece/Chapter 2.cbz');

        downloads[1]?.finish({
            status: 'done',
            value: { filePath: '/mnt/disk-2/One Piece/Chapter 2.cbz', sizeBytes: 50, pageCount: 2, missingPages: [] }
        });
        await flush();
        expect(db.findChapter(manga.id, 2)?.status).toBe('done');
        expect(db.findChapter(manga.id, 2)?.filePath).toBe('/mnt/disk-2/One Piece/Chapter 2.cbz');
    });

    it('does not trigger fallback on non-space DISK errors such as permission denied', async () => {
        const db = new MangaDb(':memory:', () => {
            return 1000;
        });
        const downloads: Download[] = [];
        const fallbackVolume = vi.fn(async () => {
            return { volumeId: 'disk-2', rootPath: '/mnt/disk-2' };
        });
        const queue = new MangaDownloadQueue({
            db,
            platform: 'linux',
            defaultDownloadDir: '/mnt/disk-1',
            getSettings: () => {
                return { mangaDirectory: '/mnt/disk-1', mangaFormat: 'cbz' };
            },
            baseDirectory: () => {
                return '/mnt/disk-1';
            },
            fallbackVolume,
            ensureDirectory: vi.fn(),
            pathExists: () => {
                return false;
            },
            removePath: vi.fn(),
            countCompletePages: () => {
                return 0;
            },
            onJobUpdate: vi.fn(),
            onLibraryChanged: vi.fn(),
            onLibraryEntryChanged: vi.fn(),
            onHeldChange: vi.fn(),
            download: (options) => {
                let finish: (result: Result) => void = () => {
                    return undefined;
                };
                const result = new Promise<Result>((resolve) => {
                    finish = resolve;
                });
                const cancel = vi.fn();
                downloads.push({ options, cancel, finish });
                return { result, cancel };
            }
        });

        queue.enqueue(request([chapter(1)]));
        downloads[0]?.finish({
            status: 'error',
            error: { code: 'DISK', message: 'EACCES: permission denied' }
        });
        await flush();

        expect(fallbackVolume).not.toHaveBeenCalled();
        expect(downloads).toHaveLength(1);
        expect(queue.list()[0]?.status).toBe('error');
        expect(queue.list()[0]?.error).toEqual({ code: 'DISK', message: 'EACCES: permission denied' });
    });

    it('discards old partial work on disk 1 when a paused chapter switches proactively in launch', async () => {
        const db = new MangaDb(':memory:', () => {
            return 1000;
        });
        const downloads: Download[] = [];
        const removedPaths: string[] = [];
        const manga = db.upsertManga({ remoteId: 7, sourceId: 'src-a', title: 'One Piece', thumbnailUrl: null });
        const ch = db.ensureChapter(manga.id, chapter(1));
        db.markDownloading(ch.id, '/mnt/disk-1/One Piece/Chapter 1.cbz');
        db.markPaused(ch.id);
        const queue = new MangaDownloadQueue({
            db,
            platform: 'linux',
            defaultDownloadDir: '/mnt/disk-1',
            getSettings: () => {
                return { mangaDirectory: '/mnt/disk-1', mangaFormat: 'cbz' };
            },
            baseDirectory: () => {
                return '/mnt/disk-1';
            },
            volumeIdOfPath: (path) => {
                return path.startsWith('/mnt/disk-2') ? 'disk-2' : 'primary';
            },
            ensureSpace: async () => {
                return { volumeId: 'disk-2', rootPath: '/mnt/disk-2' };
            },
            ensureDirectory: vi.fn(),
            pathExists: () => {
                return false;
            },
            removePath: (path) => {
                removedPaths.push(path);
            },
            countCompletePages: () => {
                return 0;
            },
            onJobUpdate: vi.fn(),
            onLibraryChanged: vi.fn(),
            onLibraryEntryChanged: vi.fn(),
            onHeldChange: vi.fn(),
            download: (options) => {
                let finish: (result: Result) => void = () => {
                    return undefined;
                };
                const result = new Promise<Result>((resolve) => {
                    finish = resolve;
                });
                const cancel = vi.fn();
                downloads.push({ options, cancel, finish });
                return { result, cancel };
            }
        });

        queue.restore();
        queue.resume(ch.id);
        await flush();

        expect(removedPaths).toEqual([chapterWorkDirectory('/mnt/disk-1/One Piece/Chapter 1.cbz')]);
        expect(downloads[0]?.options.outputPath).toBe('/mnt/disk-2/One Piece/Chapter 1.cbz');
    });

    it('blocks chapter before starting and notifies storage full when checkSpace fails with no fallback', async () => {
        const db = new MangaDb(':memory:', () => {
            return 1000;
        });
        const downloads: Download[] = [];
        const ensureDirectory = vi.fn();
        const notifyStorageFull = vi.fn();
        const manga = db.upsertManga({ remoteId: 9, sourceId: 'src-a', title: 'Full Manga', thumbnailUrl: null });
        const ch = db.ensureChapter(manga.id, chapter(1));
        const queue = new MangaDownloadQueue({
            db,
            platform: 'linux',
            defaultDownloadDir: '/mnt/disk-1',
            getSettings: () => {
                return { mangaDirectory: '/mnt/disk-1', mangaFormat: 'cbz' };
            },
            baseDirectory: () => {
                return '/mnt/disk-1';
            },
            checkSpace: async () => {
                return {
                    ok: false,
                    volumeId: 'primary',
                    volumeLabel: 'Primary Library',
                    freeBytes: 5 * 1024 * 1024,
                    requiredBytes: 50 * 1024 * 1024
                };
            },
            notifyStorageFull,
            ensureDirectory,
            pathExists: () => {
                return false;
            },
            removePath: vi.fn(),
            countCompletePages: () => {
                return 0;
            },
            onJobUpdate: vi.fn(),
            onLibraryChanged: vi.fn(),
            onLibraryEntryChanged: vi.fn(),
            onHeldChange: vi.fn(),
            download: (options) => {
                let finish: (result: Result) => void = () => {
                    return undefined;
                };
                const result = new Promise<Result>((resolve) => {
                    finish = resolve;
                });
                const cancel = vi.fn();
                downloads.push({ options, cancel, finish });
                return { result, cancel };
            }
        });

        queue.enqueue(
            request([chapter(1)], {
                manga: { remoteId: 9, sourceId: 'src-a', title: 'Full Manga', thumbnailUrl: null }
            })
        );
        await flush();

        expect(ensureDirectory).not.toHaveBeenCalled();
        expect(downloads).toHaveLength(0);
        expect(notifyStorageFull).toHaveBeenCalledWith('/mnt/disk-1/Full Manga/Chapter 1.cbz', {
            volumeId: 'primary',
            volumeLabel: 'Primary Library',
            freeBytes: 5 * 1024 * 1024,
            requiredBytes: 50 * 1024 * 1024
        });
        expect(db.getChapter(ch.id)?.status).toBe('error');
        expect(db.getAutoRetry(ch.id)).toBeNull();
        expect(queue.list()[0]?.error).toEqual({
            code: 'DISK',
            message: 'Insufficient disk space on "Primary Library". Add a new disk in Manage Disks & Storage.'
        });
    });

    it('notifies storage full on mid-download ENOSPC even when fallbackVolume is undefined', async () => {
        const db = new MangaDb(':memory:', () => {
            return 1000;
        });
        const downloads: Download[] = [];
        const notifyStorageFull = vi.fn();
        const queue = new MangaDownloadQueue({
            db,
            platform: 'linux',
            defaultDownloadDir: '/mnt/disk-1',
            getSettings: () => {
                return { mangaDirectory: '/mnt/disk-1', mangaFormat: 'cbz' };
            },
            baseDirectory: () => {
                return '/mnt/disk-1';
            },
            notifyStorageFull,
            ensureDirectory: vi.fn(),
            pathExists: () => {
                return false;
            },
            removePath: vi.fn(),
            countCompletePages: () => {
                return 0;
            },
            onJobUpdate: vi.fn(),
            onLibraryChanged: vi.fn(),
            onLibraryEntryChanged: vi.fn(),
            onHeldChange: vi.fn(),
            download: (options) => {
                let finish: (result: Result) => void = () => {
                    return undefined;
                };
                const result = new Promise<Result>((resolve) => {
                    finish = resolve;
                });
                const cancel = vi.fn();
                downloads.push({ options, cancel, finish });
                return { result, cancel };
            }
        });

        queue.enqueue(
            request([chapter(1)], {
                manga: { remoteId: 11, sourceId: 'src-a', title: 'No Fallback Manga', thumbnailUrl: null }
            })
        );
        downloads[0]?.finish({
            status: 'error',
            error: { code: 'DISK', message: 'ENOSPC: no space left on device' }
        });
        await flush();

        expect(downloads).toHaveLength(1);
        expect(notifyStorageFull).toHaveBeenCalledWith('/mnt/disk-1/No Fallback Manga/Chapter 1.cbz');
        expect(db.getAutoRetry(queue.list()[0]!.chapterId)).toBeNull();
    });

    it('notifies storage full without retrying when reactive fallback finds no other disk', async () => {
        const db = new MangaDb(':memory:', () => {
            return 1000;
        });
        const downloads: Download[] = [];
        const notifyStorageFull = vi.fn();
        const queue = new MangaDownloadQueue({
            db,
            platform: 'linux',
            defaultDownloadDir: '/mnt/disk-1',
            getSettings: () => {
                return { mangaDirectory: '/mnt/disk-1', mangaFormat: 'cbz' };
            },
            baseDirectory: () => {
                return '/mnt/disk-1';
            },
            volumeIdOfPath: () => {
                return 'primary';
            },
            fallbackVolume: async () => {
                return null;
            },
            notifyStorageFull,
            ensureDirectory: vi.fn(),
            pathExists: () => {
                return false;
            },
            removePath: vi.fn(),
            countCompletePages: () => {
                return 0;
            },
            onJobUpdate: vi.fn(),
            onLibraryChanged: vi.fn(),
            onLibraryEntryChanged: vi.fn(),
            onHeldChange: vi.fn(),
            download: (options) => {
                let finish: (result: Result) => void = () => {
                    return undefined;
                };
                const result = new Promise<Result>((resolve) => {
                    finish = resolve;
                });
                const cancel = vi.fn();
                downloads.push({ options, cancel, finish });
                return { result, cancel };
            }
        });

        queue.enqueue(
            request([chapter(1)], {
                manga: { remoteId: 10, sourceId: 'src-a', title: 'Midway Full', thumbnailUrl: null }
            })
        );
        downloads[0]?.finish({
            status: 'error',
            error: { code: 'DISK', message: 'ENOSPC: no space left on device' }
        });
        await flush();

        expect(downloads).toHaveLength(1);
        expect(notifyStorageFull).toHaveBeenCalledWith('/mnt/disk-1/Midway Full/Chapter 1.cbz');
        expect(queue.list()[0]?.status).toBe('error');
    });

    it('emits queued chapters in a single onJobsUpdate batch for downloadMissing and enqueue', () => {
        const db = new MangaDb(':memory:');
        const onJobUpdate = vi.fn();
        const onJobsUpdate = vi.fn();
        const onLibraryChanged = vi.fn();
        const queue = new MangaDownloadQueue({
            db,
            download: () => {
                return {
                    result: new Promise(() => {
                        return undefined;
                    }),
                    cancel: vi.fn()
                };
            },
            getSettings: () => {
                return { mangaDirectory: '/mnt/disk-1', mangaFormat: 'cbz' };
            },
            defaultDownloadDir: '/mnt/disk-1',
            ensureDirectory: vi.fn(),
            pathExists: () => {
                return false;
            },
            removePath: vi.fn(),
            countCompletePages: () => {
                return 0;
            },
            onJobUpdate,
            onJobsUpdate,
            onLibraryChanged,
            onLibraryEntryChanged: vi.fn(),
            onHeldChange: vi.fn(),
            limits: { sources: 0, perSource: 0 }
        });
        const manga = queue.addToLibrary(request([chapter(1), chapter(2), chapter(3)]))!;
        onJobsUpdate.mockClear();
        onJobUpdate.mockClear();
        onLibraryChanged.mockClear();

        queue.downloadMissing([manga.id]);
        expect(onJobsUpdate).toHaveBeenCalledTimes(1);
        expect(onJobsUpdate.mock.calls[0]?.[0].map((job: MangaJob) => {
            return { chapterId: job.chapterId, mangaId: job.mangaId, status: job.status };
        })).toEqual([
            { chapterId: manga.chapters[2]!.id, mangaId: manga.id, status: 'queued' },
            { chapterId: manga.chapters[1]!.id, mangaId: manga.id, status: 'queued' },
            { chapterId: manga.chapters[0]!.id, mangaId: manga.id, status: 'queued' }
        ]);
        expect(onJobUpdate).not.toHaveBeenCalled();
        expect(onLibraryChanged).toHaveBeenCalledTimes(1);

        onJobsUpdate.mockClear();
        queue.downloadMissing([manga.id]);
        expect(onJobsUpdate).not.toHaveBeenCalled();

        queue.pauseMangas([manga.id]);
        expect(onJobsUpdate).toHaveBeenCalledTimes(1);
        expect(onJobsUpdate.mock.calls[0]?.[0].map((job: MangaJob) => {
            return { chapterId: job.chapterId, status: job.status, bytesPerSecond: job.bytesPerSecond, etaSeconds: job.etaSeconds };
        })).toEqual([
            { chapterId: manga.chapters[2]!.id, status: 'paused', bytesPerSecond: null, etaSeconds: null },
            { chapterId: manga.chapters[1]!.id, status: 'paused', bytesPerSecond: null, etaSeconds: null },
            { chapterId: manga.chapters[0]!.id, status: 'paused', bytesPerSecond: null, etaSeconds: null }
        ]);

        onJobsUpdate.mockClear();
        queue.enqueue(request([chapter(4), chapter(5)], { manga: { remoteId: 11, sourceId: 'src-a', title: 'Second', thumbnailUrl: null } }));
        expect(onJobsUpdate).toHaveBeenCalledTimes(1);
        expect(onJobsUpdate.mock.calls[0]?.[0].map((job: MangaJob) => {
            return { chapterName: job.chapterName, status: job.status };
        })).toEqual([
            { chapterName: 'Chapter 4', status: 'queued' },
            { chapterName: 'Chapter 5', status: 'queued' }
        ]);
    });
});
