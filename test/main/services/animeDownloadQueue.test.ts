import { join } from 'node:path';
import type { AniDownloadProgress, AniRunResult, AnimeAddRequest, AnimeDownloadRequest, AnimeJob, AnimeSearchResult } from '@shared/anime';
import { ANIME_AUTO_RETRY_INTERVAL_MS, ANIME_AUTO_RETRY_MAX_ATTEMPTS, ANIME_JOIN_STEP, MAX_SEARCH_RESULTS, NOT_MATCHED_ERROR } from '@shared/anime';
import { DEFAULT_SETTINGS } from '@shared/constants';
import type { DownloadPart, Settings } from '@shared/types';
import { AnimeDb } from '@main/services/animeDb';
import { ANIME_MAX_TRIES, AUTO_RETRY_BUSY_WAIT_MS, AnimeDownloadQueue, MAX_SERVER_FAILURES, TOO_MANY_WAIT_MS, REPLACEMENT_FOLDER, type AnimeQueueDependencies } from '@main/services/animeDownloadQueue';
import { DEFAULT_ANIME_FOLDER } from '@main/services/animeFiles';
import type { AniDownloadHandle, AniDownloadOptions } from '@main/services/aniCliService';
import type { RepairResult } from '@main/services/imageHeaderRepair';

type DownloadResult = AniRunResult<{ filePath: string | null }>;

interface Download {
    options: AniDownloadOptions;
    cancel: ReturnType<typeof vi.fn>;
    finish: (result: DownloadResult) => void;
}

const DOWNLOADS = '/home/me/Downloads';
const REQUEST: AnimeDownloadRequest = { title: 'Naruto', query: 'naruto', index: 2, episodes: ['1', '2', '3'] };

function setup(
    settings: Partial<Settings> & { maxConcurrent?: number } = {},
    files: Record<string, number> = {},
    system: { platform?: NodeJS.Platform; downloads?: string; directories?: string[] } = {},
    site: { provider: string | null; search?: AnimeQueueDependencies['search'] } = { provider: null },
    audio: {
        hasAudio?: (path: string) => Promise<boolean | null>;
        repairVideo?: (path: string) => Promise<RepairResult>;
        removeFile?: (path: string) => void;
        withoutRemoveFile?: boolean;
        startGapMs?: number;
        onEpisodeDownloaded?: (episodeId: number) => void;
    } = {}
) {
    const { maxConcurrent, ...restSettings } = settings;
    const db = new AnimeDb(':memory:', () => {
        return 1000;
    });
    const downloads: Download[] = [];
    const updates: AnimeJob[] = [];
    const heldChanges: boolean[] = [];
    const state = { settings: { ...DEFAULT_SETTINGS, ...restSettings }, libraryChanges: 0, entryChanges: [] as number[], shifted: [] as number[][], directories: [] as string[], files: { ...files }, downloaded: [] as number[] };
    const ensureDirectory = vi.fn((path: string) => {
        state.directories.push(path);
    });
    const removeDirectory = vi.fn();
    const removeFile = vi.fn((path: string) => {
        if (audio.removeFile) {
            audio.removeFile(path);
        }
        delete state.files[path];
    });
    const isSameFile = vi.fn((first: string, second: string) => {
        return first === second;
    });
    const moveFiles = vi.fn((from: string, to: string) => {
        Object.entries(state.files).forEach(([path, size]) => {
            if (path.startsWith(join(from, '/'))) {
                state.files[join(to, path.slice(from.length))] = size;
                delete state.files[path];
            }
        });
    });
    const hasAudio = audio.hasAudio ? vi.fn(audio.hasAudio) : undefined;
    const repairVideo = audio.repairVideo ? vi.fn(audio.repairVideo) : undefined;
    const queue = new AnimeDownloadQueue({
        db,
        download: (options): AniDownloadHandle => {
            let finish: (result: DownloadResult) => void = () => {
                return undefined;
            };
            const result = new Promise<DownloadResult>((resolve) => {
                finish = resolve;
            });
            const cancel = vi.fn();
            downloads.push({ options, cancel, finish });
            return { result, cancel };
        },
        getSettings: () => {
            return state.settings;
        },
        maxConcurrent,
        startGapMs: audio.startGapMs,
        defaultDownloadDir: system.downloads ?? DOWNLOADS,
        platform: system.platform,
        sourceProvider: () => {
            return site.provider;
        },
        search: site.search,
        ensureDirectory,
        removeDirectory,
        moveFiles,
        isSameFile,
        removeFile: audio.withoutRemoveFile ? undefined : removeFile,
        hasAudio,
        repairVideo,
        fileSize: (path) => {
            return state.files[path] ?? null;
        },
        directoryExists: (path) => {
            return (system.directories ?? []).includes(path);
        },
        onEpisodeDownloaded: (episodeId) => {
            state.downloaded.push(episodeId);
            audio.onEpisodeDownloaded?.(episodeId);
        },
        onJobUpdate: (job) => {
            updates.push(job);
        },
        onLibraryChanged: () => {
            state.libraryChanges += 1;
        },
        onLibraryEntryChanged: (animeId) => {
            state.entryChanges.push(animeId);
        },
        onSeriesShifted: (animeIds) => {
            state.shifted.push(animeIds);
        },
        onHeldChange: (held) => {
            heldChanges.push(held);
        }
    });
    return { db, queue, downloads, updates, state, ensureDirectory, removeDirectory, removeFile, moveFiles, isSameFile, hasAudio, repairVideo, site, heldChanges };
}

async function settleResults(): Promise<void> {
    await Promise.resolve();
    await Promise.resolve();
}

function doneAt(path: string | null): DownloadResult {
    return { status: 'done', value: { filePath: path } };
}

describe('AnimeDownloadQueue.enqueue', () => {
    it('adds the anime and its episodes to the library and queues a job for each', () => {
        const { queue, db, updates, state } = setup({ maxConcurrent: 2 });
        const anime = queue.enqueue(REQUEST);

        expect(anime).toMatchObject({ title: 'Naruto', query: 'naruto', searchIndex: 2 });
        expect(
            anime?.episodes.map((episode) => {
                return [episode.number, episode.status];
            })
        ).toEqual([
            ['1', 'downloading'],
            ['2', 'downloading'],
            ['3', 'queued']
        ]);
        expect(db.list()).toHaveLength(1);
        expect(updates[0]).toEqual({
            episodeId: 1,
            animeId: 1,
            animeTitle: 'Naruto',
            episode: '1',
            status: 'queued',
            percent: 0,
            speed: '',
            eta: '',
            error: null,
            parts: null,
            postProcess: null,
            postProcessSteps: []
        });
        expect(state.libraryChanges).toBeGreaterThan(0);
    });

    it('starts as many downloads as the setting allows, in the order of the episodes', () => {
        const { queue, downloads, ensureDirectory } = setup({ maxConcurrent: 2 });
        queue.enqueue(REQUEST);

        expect(downloads).toHaveLength(2);
        expect(downloads[0]?.options).toMatchObject({
            query: 'naruto',
            index: 2,
            episode: '1',
            downloadDir: join(DOWNLOADS, DEFAULT_ANIME_FOLDER, 'Naruto', 'Episode 1')
        });
        expect(downloads[1]?.options.episode).toBe('2');
        expect(downloads[1]?.options.downloadDir).toBe(join(DOWNLOADS, DEFAULT_ANIME_FOLDER, 'Naruto', 'Episode 2'));
        expect(ensureDirectory).toHaveBeenCalledTimes(2);
        expect(ensureDirectory).toHaveBeenNthCalledWith(1, join(DOWNLOADS, DEFAULT_ANIME_FOLDER, 'Naruto', 'Episode 1'));
        expect(ensureDirectory).toHaveBeenNthCalledWith(2, join(DOWNLOADS, DEFAULT_ANIME_FOLDER, 'Naruto', 'Episode 2'));
        expect(
            queue.list().map((job) => {
                return job.status;
            })
        ).toEqual(['running', 'running', 'queued']);
        expect(queue.pendingCount()).toBe(3);
    });

    it('uses the folder chosen', () => {
        const { queue, downloads } = setup({ animeDownloadDir: '/media/anime' });
        queue.enqueue({ ...REQUEST, episodes: ['1'] });
        expect(downloads[0]?.options).toMatchObject({ downloadDir: join('/media/anime', 'Naruto', 'Episode 1') });
    });

    it('names the folder after the anime without forbidden characters', () => {
        const { queue, downloads } = setup();
        queue.enqueue({ ...REQUEST, title: 'Re:Zero / Season 2', episodes: ['1'] });
        expect(downloads[0]?.options.downloadDir).toBe(join(DOWNLOADS, DEFAULT_ANIME_FOLDER, 'Re_Zero _ Season 2', 'Episode 1'));
    });

    it('leaves downloaded episodes and episodes already waiting alone', async () => {
        const { queue, downloads, state } = setup({ maxConcurrent: 1 }, { '/a/1.mp4': 10 });
        queue.enqueue({ ...REQUEST, episodes: ['1'] });
        downloads[0]?.finish(doneAt('/a/1.mp4'));
        await settleResults();

        queue.enqueue({ ...REQUEST, episodes: ['1', '2'] });
        queue.enqueue({ ...REQUEST, episodes: ['2'] });

        expect(downloads.map((download) => {
            return download.options.episode;
        })).toEqual(['1', '2']);
        expect(state.libraryChanges).toBeGreaterThan(0);
    });

    it('queues an episode that failed before again', async () => {
        const { queue, downloads } = setup({ maxConcurrent: 1 });
        queue.enqueue({ ...REQUEST, episodes: ['1'] });
        downloads[0]?.finish({ status: 'error', error: { code: 'NO_SOURCES', raw: 'down' } });
        await settleResults();

        queue.enqueue({ ...REQUEST, episodes: ['1'] });
        expect(downloads).toHaveLength(2);
        expect(queue.list()).toHaveLength(1);
        expect(queue.list()[0]).toMatchObject({ status: 'running', error: null });
    });
});

describe('AnimeDownloadQueue on Windows', () => {
    const WINDOWS_DOWNLOADS = 'C:\\Users\\me\\Downloads';

    it('saves in a folder named after the anime with Windows rules, inside Downloads', () => {
        const { queue, downloads, ensureDirectory } = setup({}, {}, { platform: 'win32', downloads: WINDOWS_DOWNLOADS });
        queue.enqueue({ ...REQUEST, title: 'NUL', episodes: ['1'] });
        const folder = 'C:\\Users\\me\\Downloads\\Pullwave Anime\\_NUL\\Episode 1';
        expect(downloads[0]?.options.downloadDir).toBe(folder);
        expect(ensureDirectory).toHaveBeenCalledWith(folder);
    });

    it('uses the folder of the settings', () => {
        const { queue, downloads } = setup({ animeDownloadDir: 'D:\\Anime' }, {}, { platform: 'win32', downloads: WINDOWS_DOWNLOADS });
        queue.enqueue({ ...REQUEST, title: 'Re:Zero', episodes: ['1'] });
        expect(downloads[0]?.options.downloadDir).toBe('D:\\Anime\\Re_Zero\\Episode 1');
    });

    it('looks for the file in that folder when yt-dlp did not say where it wrote', async () => {
        const path = 'D:\\Anime\\Re_Zero\\Episode 1\\Re_Zero Episode 1.mp4';
        const { queue, db, downloads } = setup({ animeDownloadDir: 'D:\\Anime' }, { [path]: 10 }, { platform: 'win32', downloads: WINDOWS_DOWNLOADS });
        queue.enqueue({ ...REQUEST, title: 'Re:Zero', episodes: ['1'] });
        downloads[0]?.finish(doneAt(null));
        await settleResults();
        expect(db.getEpisode(1)).toMatchObject({ status: 'done', filePath: path });
    });

    it('keeps the path of a long title inside the limit of Windows', () => {
        const base = `C:\\${'a'.repeat(120)}`;
        const { queue, downloads } = setup({ animeDownloadDir: base }, {}, { platform: 'win32', downloads: WINDOWS_DOWNLOADS });
        const title = 'T'.repeat(60);
        queue.enqueue({ ...REQUEST, title, episodes: ['1'] });
        const folder = downloads[0]?.options.downloadDir ?? '';
        expect(folder.endsWith('\\Episode 1')).toBe(true);
        expect(`${folder.replace('Episode 1', 'Episode 999')}\\${title} Episode 999.mp4`.length).toBeLessThanOrEqual(240);
    });
});

describe('AnimeDownloadQueue progress', () => {
    it('reports the percent, the speed and the time left', () => {
        const { queue, downloads, updates } = setup();
        queue.enqueue({ ...REQUEST, episodes: ['1'] });
        const progress: AniDownloadProgress = { percent: 12.5, totalBytes: 100, speed: '1.00MiB/s', eta: '00:30' };
        downloads[0]?.options.onProgress?.(progress);
        expect(updates.at(-1)).toMatchObject({ status: 'running', percent: 12.5, speed: '1.00MiB/s', eta: '00:30' });
    });

    it('shows empty text when ani-cli gave no speed or time left', () => {
        const { queue, downloads, updates } = setup();
        queue.enqueue({ ...REQUEST, episodes: ['1'] });
        downloads[0]?.options.onProgress?.({ percent: 5, totalBytes: null, speed: null, eta: null });
        expect(updates.at(-1)).toMatchObject({ percent: 5, speed: '', eta: '' });
    });

    it('does not report a change smaller than half a percent, but always the end', () => {
        const { queue, downloads, updates } = setup();
        queue.enqueue({ ...REQUEST, episodes: ['1'] });
        const report = (percent: number): void => {
            downloads[0]?.options.onProgress?.({ percent, totalBytes: null, speed: null, eta: null });
        };
        const before = updates.length;
        report(0.2);
        report(1);
        report(1.2);
        report(1.6);
        report(99.9);
        report(100);
        report(100);

        expect(
            updates.slice(before).map((job) => {
                return job.percent;
            })
        ).toEqual([1, 1.6, 99.9, 100, 100]);
    });
});

describe('AnimeDownloadQueue progress of an episode whose picture and audio are downloaded apart', () => {
    function report(downloads: ReturnType<typeof setup>['downloads'], percent: number): void {
        downloads[0]?.options.onProgress?.({ percent, totalBytes: null, speed: '1.00MiB/s', eta: '00:10' });
    }

    it('gives the episode a bar for each part as the first part starts, all empty, and sends them to the window', () => {
        const { queue, downloads, updates } = setup();
        queue.enqueue({ ...REQUEST, episodes: ['1'] });
        const before = updates.length;
        downloads[0]?.options.onPart?.({ kinds: ['video', 'audio'], index: 0 });
        expect(updates.slice(before)).toEqual([
            { episodeId: 1, animeId: 1, animeTitle: 'Naruto', episode: '1', status: 'running', percent: 0, speed: '', eta: '', error: null, parts: [{ kind: 'video', percent: 0 }, { kind: 'audio', percent: 0 }], postProcess: null, postProcessSteps: [] }
        ]);
    });

    it('fills the bar of the picture and then the one of the audio, the picture staying full, with the percentage of the part going on', () => {
        const { queue, downloads, updates } = setup();
        queue.enqueue({ ...REQUEST, episodes: ['1'] });
        downloads[0]?.options.onPart?.({ kinds: ['video', 'audio'], index: 0 });
        report(downloads, 40);
        expect(updates.at(-1)).toMatchObject({ percent: 40, speed: '1.00MiB/s', eta: '00:10', parts: [{ kind: 'video', percent: 40 }, { kind: 'audio', percent: 0 }] });
        report(downloads, 100);
        expect(updates.at(-1)).toMatchObject({ percent: 100, parts: [{ kind: 'video', percent: 100 }, { kind: 'audio', percent: 0 }] });
        downloads[0]?.options.onPart?.({ kinds: ['video', 'audio'], index: 1 });
        expect(updates.at(-1)).toMatchObject({ parts: [{ kind: 'video', percent: 100 }, { kind: 'audio', percent: 0 }] });
        report(downloads, 25);
        expect(updates.at(-1)).toMatchObject({ percent: 25, parts: [{ kind: 'video', percent: 100 }, { kind: 'audio', percent: 25 }] });
    });

    it('takes the parts before the one that starts as complete, even when their last line was never seen', () => {
        const { queue, downloads } = setup();
        queue.enqueue({ ...REQUEST, episodes: ['1'] });
        downloads[0]?.options.onPart?.({ kinds: ['video', 'audio'], index: 0 });
        report(downloads, 60);
        downloads[0]?.options.onPart?.({ kinds: ['video', 'audio'], index: 1 });
        expect(queue.list()[0]?.parts).toEqual([
            { kind: 'video', percent: 100 },
            { kind: 'audio', percent: 0 }
        ]);
    });

    it('counts the small steps of each part from its own start, so the first lines of the audio are not held back', () => {
        const { queue, downloads, updates } = setup();
        queue.enqueue({ ...REQUEST, episodes: ['1'] });
        downloads[0]?.options.onPart?.({ kinds: ['video', 'audio'], index: 0 });
        report(downloads, 100);
        downloads[0]?.options.onPart?.({ kinds: ['video', 'audio'], index: 1 });
        const before = updates.length;
        report(downloads, 0.3);
        report(downloads, 0.6);
        expect(
            updates.slice(before).map((job) => {
                return job.parts?.[1]?.percent;
            })
        ).toEqual([0.6]);
    });

    it('keeps the bar of a part between 0 and 100 whatever yt-dlp says', () => {
        const { queue, downloads } = setup();
        queue.enqueue({ ...REQUEST, episodes: ['1'] });
        downloads[0]?.options.onPart?.({ kinds: ['video', 'audio'], index: 0 });
        report(downloads, 104);
        expect(queue.list()[0]?.parts?.[0]).toEqual({ kind: 'video', percent: 100 });
    });

    it('has no bars of parts for an episode that comes whole', () => {
        const { queue, downloads } = setup();
        queue.enqueue({ ...REQUEST, episodes: ['1'] });
        report(downloads, 30);
        expect(queue.list()[0]).toMatchObject({ percent: 30, parts: null });
    });

    it('keeps the parts of each episode apart', () => {
        const { queue, downloads } = setup({ maxConcurrent: 2 });
        queue.enqueue({ ...REQUEST, episodes: ['1', '2'] });
        downloads[0]?.options.onPart?.({ kinds: ['video', 'audio'], index: 0 });
        downloads[1]?.options.onProgress?.({ percent: 50, totalBytes: null, speed: null, eta: null });
        expect(queue.list().map((job) => {
            return job.parts;
        })).toEqual([[{ kind: 'video', percent: 0 }, { kind: 'audio', percent: 0 }], null]);
    });

    it('keeps the bars of a paused episode, and a resumed one starts again as a new job does, until its run says which part starts', async () => {
        const { queue, downloads } = setup();
        queue.enqueue({ ...REQUEST, episodes: ['1'] });
        downloads[0]?.options.onPart?.({ kinds: ['video', 'audio'], index: 0 });
        report(downloads, 100);
        downloads[0]?.options.onPart?.({ kinds: ['video', 'audio'], index: 1 });
        report(downloads, 30);
        queue.pause(1);
        downloads[0]?.finish({ status: 'cancelled' });
        await settleResults();
        expect(queue.list()[0]).toMatchObject({ status: 'paused', parts: [{ kind: 'video', percent: 100 }, { kind: 'audio', percent: 30 }] });
        queue.resume(1);
        downloads[1]?.options.onProgress?.({ percent: 80, totalBytes: null, speed: null, eta: null });
        expect(queue.list()[0]).toMatchObject({ status: 'running', percent: 80, parts: null });
        downloads[1]?.options.onPart?.({ kinds: ['video', 'audio'], index: 1 });
        downloads[1]?.options.onProgress?.({ percent: 35, totalBytes: null, speed: null, eta: null });
        expect(queue.list()[0]?.parts).toEqual([
            { kind: 'video', percent: 100 },
            { kind: 'audio', percent: 35 }
        ]);
    });
});

describe('AnimeDownloadQueue the joining of an episode whose picture and audio came apart', () => {
    const BOTH_FULL: DownloadPart[] = [{ kind: 'video', percent: 100 }, { kind: 'audio', percent: 100 }];

    function downloadBothParts(downloads: ReturnType<typeof setup>['downloads'], index = 0): void {
        const options = downloads[index]?.options;
        options?.onPart?.({ kinds: ['video', 'audio'], index: 0 });
        options?.onProgress?.({ percent: 100, totalBytes: null, speed: '2.00MiB/s', eta: '00:00' });
        options?.onPart?.({ kinds: ['video', 'audio'], index: 1 });
        options?.onProgress?.({ percent: 60, totalBytes: null, speed: '1.00MiB/s', eta: '00:04' });
    }

    it('fills every bar, ends the speed and the time left, and says the joining goes on, as soon as ffmpeg starts joining', () => {
        const { queue, downloads, updates } = setup();
        queue.enqueue({ ...REQUEST, episodes: ['1'] });
        downloadBothParts(downloads);
        const before = updates.length;
        downloads[0]?.options.onJoin?.();
        expect(updates.slice(before)).toEqual([
            { episodeId: 1, animeId: 1, animeTitle: 'Naruto', episode: '1', status: 'running', percent: 100, speed: '', eta: '', error: null, parts: BOTH_FULL, postProcess: 'Merger', postProcessSteps: ['Merger'] }
        ]);
        expect(queue.list()[0]).toEqual(updates.at(-1));
    });

    it('names the step as the step of yt-dlp that joins the picture and the audio, so the screen tells it the same way', () => {
        expect(ANIME_JOIN_STEP).toBe('Merger');
    });

    it('says the joining goes on for an episode that has no bars of parts too', () => {
        const { queue, downloads } = setup();
        queue.enqueue({ ...REQUEST, episodes: ['1'] });
        downloads[0]?.options.onJoin?.();
        expect(queue.list()[0]).toMatchObject({ status: 'running', percent: 100, parts: null, postProcess: 'Merger', postProcessSteps: ['Merger'] });
    });

    it('ends the joining when the episode is complete and keeps the step, so the card shows every step done', async () => {
        const { queue, downloads, updates } = setup({ maxConcurrent: 1 }, { '/a/Naruto Episode 1.mp4': 4096 });
        queue.enqueue({ ...REQUEST, episodes: ['1'] });
        downloadBothParts(downloads);
        downloads[0]?.options.onJoin?.();
        downloads[0]?.finish(doneAt('/a/Naruto Episode 1.mp4'));
        await settleResults();
        expect(updates.at(-1)).toEqual({ episodeId: 1, animeId: 1, animeTitle: 'Naruto', episode: '1', status: 'done', percent: 100, speed: '', eta: '', error: null, parts: BOTH_FULL, postProcess: null, postProcessSteps: ['Merger'] });
    });

    it('ends the joining of an episode paused while it joined, and its next run starts with no step', async () => {
        const { queue, downloads } = setup();
        queue.enqueue({ ...REQUEST, episodes: ['1'] });
        downloadBothParts(downloads);
        downloads[0]?.options.onJoin?.();
        queue.pause(1);
        downloads[0]?.finish({ status: 'cancelled' });
        await settleResults();
        expect(queue.list()[0]).toMatchObject({ status: 'paused', postProcess: null, postProcessSteps: ['Merger'] });
        queue.resume(1);
        expect(queue.list()[0]).toMatchObject({ status: 'running', postProcess: null, postProcessSteps: [] });
    });

    it('ends the joining of an episode cancelled while it joined', async () => {
        const { queue, downloads } = setup();
        queue.enqueue({ ...REQUEST, episodes: ['1'] });
        downloads[0]?.options.onJoin?.();
        queue.cancel(1);
        downloads[0]?.finish({ status: 'cancelled' });
        await settleResults();
        expect(queue.list()[0]).toMatchObject({ status: 'cancelled', postProcess: null });
    });

    it('ends the joining of an episode whose run failed for good', async () => {
        const { queue, downloads } = setup();
        queue.enqueue({ ...REQUEST, episodes: ['1'] });
        downloads[0]?.options.onJoin?.();
        downloads[0]?.finish({ status: 'error', error: { code: 'NO_SOURCES', raw: 'No sources found for sub!' } });
        await settleResults();
        expect(queue.list()[0]).toMatchObject({ status: 'error', postProcess: null });
    });

    it('ends the joining of an episode whose run failed and is tried again, and the new try starts with no step', async () => {
        const { queue, downloads } = setup({ maxConcurrent: 1 });
        queue.enqueue({ ...REQUEST, episodes: ['1'] });
        downloads[0]?.options.onJoin?.();
        downloads[0]?.finish({ status: 'error', error: { code: 'NETWORK', raw: 'The connection dropped.' } });
        await settleResults();
        expect(downloads).toHaveLength(2);
        expect(queue.list()[0]).toMatchObject({ status: 'running', postProcess: null, postProcessSteps: [] });
    });
});

describe('AnimeDownloadQueue results', () => {
    it('stores the file and size of a finished episode and starts the next one', async () => {
        const { queue, db, downloads, updates, state } = setup({ maxConcurrent: 1 }, { '/a/Naruto Episode 1.mp4': 4096 });
        queue.enqueue({ ...REQUEST, episodes: ['1', '2'] });
        const changesBefore = state.libraryChanges;
        const entriesBefore = state.entryChanges.length;
        downloads[0]?.finish(doneAt('/a/Naruto Episode 1.mp4'));
        await settleResults();

        expect(db.getEpisode(1)).toMatchObject({ status: 'done', filePath: '/a/Naruto Episode 1.mp4', sizeBytes: 4096, downloadedAt: 1000 });
        expect(updates.filter((job) => {
            return job.episodeId === 1;
        }).at(-1)).toMatchObject({ status: 'done', percent: 100, speed: '', eta: '' });
        expect(downloads).toHaveLength(2);
        expect(downloads[1]?.options.episode).toBe('2');
        expect(state.libraryChanges).toBe(changesBefore);
        expect(state.entryChanges.slice(entriesBefore)).toEqual([1, 1]);
    });

    it('looks for the file where ani-cli names it when yt-dlp did not say where it wrote', async () => {
        const path = join(DOWNLOADS, DEFAULT_ANIME_FOLDER, 'Re_Zero', 'Episode 1', 'Re_Zero Episode 1.mp4');
        const { queue, db, downloads } = setup({}, { [path]: 10 });
        queue.enqueue({ ...REQUEST, title: 'Re:Zero', episodes: ['1'] });
        downloads[0]?.finish(doneAt(null));
        await settleResults();
        expect(db.getEpisode(1)).toMatchObject({ status: 'done', filePath: path, sizeBytes: 10 });
    });

    it('fails an episode whose file is not there', async () => {
        const { queue, db, downloads, updates } = setup();
        queue.enqueue({ ...REQUEST, episodes: ['1'] });
        downloads[0]?.finish(doneAt('/a/missing.mp4'));
        await settleResults();

        const error = { code: 'UNKNOWN', raw: 'The downloaded file was not found: /a/missing.mp4' };
        expect(db.getEpisode(1)).toMatchObject({ status: 'error', error });
        expect(updates.at(-1)).toMatchObject({ status: 'error', error });
    });

    it('records the error of a failed download and moves on', async () => {
        const { queue, db, downloads, updates } = setup({ maxConcurrent: 1 });
        queue.enqueue({ ...REQUEST, episodes: ['1', '2'] });
        const error = { code: 'NO_SOURCES' as const, raw: 'No sources found for sub!' };
        downloads[0]?.finish({ status: 'error', error });
        await settleResults();

        expect(db.getEpisode(1)).toMatchObject({ status: 'error', error });
        expect(updates.filter((job) => {
            return job.episodeId === 1;
        }).at(-1)).toMatchObject({ status: 'error', error, speed: '', eta: '' });
        expect(downloads).toHaveLength(2);
    });

    it('records a cancelled download', async () => {
        const { queue, db, downloads, updates } = setup();
        queue.enqueue({ ...REQUEST, episodes: ['1'] });
        downloads[0]?.finish({ status: 'cancelled' });
        await settleResults();

        expect(db.getEpisode(1)).toMatchObject({ status: 'cancelled', error: null });
        expect(updates.at(-1)).toMatchObject({ status: 'cancelled' });
    });

    it('fails the job when the folder cannot be created and uses the slot for the next one', async () => {
        const { queue, db, downloads, ensureDirectory, updates } = setup({ maxConcurrent: 1 });
        ensureDirectory.mockImplementationOnce(() => {
            throw new Error('EACCES: permission denied');
        });
        queue.enqueue({ ...REQUEST, episodes: ['1', '2'] });

        const error = { code: 'UNKNOWN', raw: 'EACCES: permission denied' };
        expect(db.getEpisode(1)).toMatchObject({ status: 'error', error });
        expect(updates.find((job) => {
            return job.status === 'error';
        })).toMatchObject({ episodeId: 1, error });
        expect(downloads).toHaveLength(1);
        expect(downloads[0]?.options.episode).toBe('2');
    });

    it('describes a folder failure that is not an Error', () => {
        const { queue, db, ensureDirectory } = setup({ maxConcurrent: 1 });
        ensureDirectory.mockImplementationOnce(() => {
            throw 'disk full';
        });
        queue.enqueue({ ...REQUEST, episodes: ['1'] });
        expect(db.getEpisode(1)?.error).toEqual({ code: 'UNKNOWN', raw: 'disk full' });
    });

    it('drops a job whose anime is gone before it starts', () => {
        const { queue, db, downloads } = setup({ maxConcurrent: 1 });
        queue.pauseAll();
        queue.enqueue({ ...REQUEST, episodes: ['1'] });
        db.removeAnime(1);

        queue.resumeAll();

        expect(queue.list()).toEqual([]);
        expect(downloads).toEqual([]);
    });
});

describe('AnimeDownloadQueue.cancel', () => {
    it('asks a running download to stop, lets its result settle the job and then deletes the folder of the episode', async () => {
        const { queue, downloads, db, removeDirectory } = setup({ maxConcurrent: 1 });
        queue.enqueue({ ...REQUEST, episodes: ['1'] });
        queue.cancel(1);
        expect(downloads[0]?.cancel).toHaveBeenCalledTimes(1);
        expect(queue.list()[0]?.status).toBe('running');
        expect(removeDirectory).not.toHaveBeenCalled();

        downloads[0]?.finish({ status: 'cancelled' });
        await settleResults();
        expect(queue.list()[0]?.status).toBe('cancelled');
        expect(db.getEpisode(1)?.status).toBe('cancelled');
        expect(removeDirectory.mock.calls).toEqual([[join(DOWNLOADS, DEFAULT_ANIME_FOLDER, 'Naruto', 'Episode 1')]]);
    });

    it('cancels a waiting job on the spot, deleting the folder of the episode (a partial file of an earlier run may be there)', () => {
        const { queue, downloads, db, updates, state, removeDirectory } = setup({ maxConcurrent: 1 });
        queue.enqueue({ ...REQUEST, episodes: ['1', '2'] });
        const changesBefore = state.libraryChanges;
        const entriesBefore = state.entryChanges.length;
        queue.cancel(2);

        expect(db.getEpisode(2)).toMatchObject({ status: 'cancelled', error: null });
        expect(updates.at(-1)).toMatchObject({ episodeId: 2, status: 'cancelled' });
        expect(downloads).toHaveLength(1);
        expect(state.libraryChanges).toBe(changesBefore);
        expect(state.entryChanges.slice(entriesBefore)).toEqual([1]);
        expect(removeDirectory.mock.calls).toEqual([[join(DOWNLOADS, DEFAULT_ANIME_FOLDER, 'Naruto', 'Episode 2')]]);
    });

    it('cancels a download whose pause was asked for and has not ended yet: the run ends as cancelled and its folder goes', async () => {
        const { queue, downloads, db, updates, removeDirectory } = setup({ maxConcurrent: 1 });
        queue.enqueue({ ...REQUEST, episodes: ['1'] });
        queue.pause(1);
        queue.cancel(1);
        expect(downloads[0]?.cancel).toHaveBeenCalledTimes(2);

        downloads[0]?.finish({ status: 'cancelled' });
        await settleResults();
        expect(db.getEpisode(1)).toMatchObject({ status: 'cancelled', error: null });
        expect(updates.at(-1)).toMatchObject({ episodeId: 1, status: 'cancelled' });
        expect(removeDirectory.mock.calls).toEqual([[join(DOWNLOADS, DEFAULT_ANIME_FOLDER, 'Naruto', 'Episode 1')]]);
    });

    it('ignores a job that is unknown or already over', async () => {
        const { queue, downloads, updates } = setup({ maxConcurrent: 1 }, { '/a/1.mp4': 1 });
        queue.enqueue({ ...REQUEST, episodes: ['1'] });
        downloads[0]?.finish(doneAt('/a/1.mp4'));
        await settleResults();
        const count = updates.length;

        queue.cancel(1);
        queue.cancel(99);

        expect(updates).toHaveLength(count);
        expect(downloads[0]?.cancel).not.toHaveBeenCalled();
    });

    it('ignores a job that failed or was cancelled already', async () => {
        const { queue, downloads, removeDirectory } = setup({ maxConcurrent: 2 });
        queue.enqueue({ ...REQUEST, episodes: ['1', '2'] });
        downloads[0]?.finish({ status: 'error', error: { code: 'NO_SOURCES', raw: 'Blocked.' } });
        queue.cancel(2);
        downloads[1]?.finish({ status: 'cancelled' });
        await settleResults();
        removeDirectory.mockClear();

        queue.cancel(1);
        queue.cancel(2);

        expect(removeDirectory).not.toHaveBeenCalled();
        expect(queue.list().map((job) => {
            return job.status;
        })).toEqual(['error', 'cancelled']);
    });
});

describe('AnimeDownloadQueue.retry', () => {
    it('queues an episode that failed again', async () => {
        const { queue, downloads, db } = setup({ maxConcurrent: 1 });
        queue.enqueue({ ...REQUEST, episodes: ['1'] });
        downloads[0]?.finish({ status: 'error', error: { code: 'NO_SOURCES', raw: 'Blocked by cloudflare.' } });
        await settleResults();

        queue.retry(1);

        expect(downloads).toHaveLength(2);
        expect(downloads[1]?.options.episode).toBe('1');
        expect(db.getEpisode(1)).toMatchObject({ status: 'downloading', error: null });
    });

    it('also works for an episode left unfinished by an earlier run of the app', () => {
        const { queue, downloads, db } = setup();
        const anime = db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 1 });
        const episode = db.ensureEpisode(anime.id, '7');
        db.failInterrupted();

        queue.retry(episode.id);

        expect(downloads).toHaveLength(1);
        expect(downloads[0]?.options).toMatchObject({ query: 'naruto', index: 1, episode: '7' });
    });

    it('does nothing for an episode that is downloaded, already active or does not exist', async () => {
        const { queue, downloads } = setup({ maxConcurrent: 1 }, { '/a/1.mp4': 1 });
        queue.enqueue({ ...REQUEST, episodes: ['1', '2'] });
        downloads[0]?.finish(doneAt('/a/1.mp4'));
        await settleResults();
        const started = downloads.length;

        queue.retry(1);
        queue.retry(2);
        queue.retry(99);

        expect(downloads).toHaveLength(started);
    });
});

describe('AnimeDownloadQueue.redownload', () => {
    const FILE = '/a/Naruto Episode 1.mp4';

    async function withDownloadedEpisode(maxConcurrent = 1) {
        const context = setup({ maxConcurrent }, { [FILE]: 4096 });
        context.queue.enqueue({ ...REQUEST, episodes: ['1'] });
        context.downloads[0]?.finish(doneAt(FILE));
        await settleResults();
        return context;
    }

    it('queues a downloaded episode again when its file is not on the disk, and downloads it with the same options as the first time', async () => {
        const { queue, downloads, db, state } = await withDownloadedEpisode();
        delete state.files[FILE];
        const libraryChanges = state.libraryChanges;
        const entriesBefore = state.entryChanges.length;

        queue.redownload(1);

        expect(downloads).toHaveLength(2);
        expect(downloads[1]?.options).toMatchObject({
            query: 'naruto',
            index: 2,
            episode: '1',
            downloadDir: downloads[0]?.options.downloadDir
        });
        expect(db.getEpisode(1)).toMatchObject({ status: 'downloading', filePath: null, sizeBytes: null, error: null });
        expect(queue.list()).toEqual([{ episodeId: 1, animeId: 1, animeTitle: 'Naruto', episode: '1', status: 'running', percent: 0, speed: '', eta: '', error: null, parts: null, postProcess: null, postProcessSteps: [] }]);
        expect(state.libraryChanges).toBe(libraryChanges);
        expect(state.entryChanges.slice(entriesBefore)).toEqual([1, 1]);
    });

    it('puts the episode back in the library as downloaded once the new download finishes', async () => {
        const { queue, downloads, db, state } = await withDownloadedEpisode();
        delete state.files[FILE];
        queue.redownload(1);
        state.files[FILE] = 8192;

        downloads[1]?.finish(doneAt(FILE));
        await settleResults();

        expect(db.getEpisode(1)).toMatchObject({ status: 'done', filePath: FILE, sizeBytes: 8192 });
        expect(queue.list()).toEqual([]);
        expect(state.downloaded).toEqual([1, 1]);
    });

    it('keeps the watched mark of the episode', async () => {
        const { queue, db, state } = await withDownloadedEpisode();
        db.saveProgress({ episodeId: 1, positionSeconds: 90, durationSeconds: 1420, watched: true });
        delete state.files[FILE];

        queue.redownload(1);

        expect(db.getEpisode(1)).toMatchObject({ watched: true, positionSeconds: 90, durationSeconds: 1420 });
    });

    it('queues an episode whose record has no file at all', async () => {
        const { queue, downloads, db } = await withDownloadedEpisode();
        const record = db.getEpisode(1) as NonNullable<ReturnType<AnimeDb['getEpisode']>>;
        vi.spyOn(db, 'getEpisode').mockReturnValueOnce({ ...record, filePath: null });

        queue.redownload(1);

        expect(downloads).toHaveLength(2);
        expect(downloads[1]?.options.episode).toBe('1');
        expect(db.getEpisode(1)).toMatchObject({ status: 'downloading', filePath: null });
    });

    it('does nothing for an episode whose file is on the disk, so a video that exists is never downloaded over', async () => {
        const { queue, downloads, db, updates, state } = await withDownloadedEpisode();
        const libraryChanges = state.libraryChanges;
        const entriesBefore = state.entryChanges.length;
        const updatesBefore = updates.length;

        queue.redownload(1);

        expect(downloads).toHaveLength(1);
        expect(db.getEpisode(1)).toMatchObject({ status: 'done', filePath: FILE, sizeBytes: 4096 });
        expect(updates).toHaveLength(updatesBefore);
        expect(state.libraryChanges).toBe(libraryChanges);
        expect(state.entryChanges.slice(entriesBefore)).toEqual([]);
    });

    it('does nothing for an episode that is not downloaded', async () => {
        const { queue, downloads, db, state } = setup({ maxConcurrent: 1 });
        queue.enqueue({ ...REQUEST, episodes: ['1', '2'] });
        downloads[0]?.finish({ status: 'error', error: { code: 'NO_SOURCES', raw: 'Blocked by cloudflare.' } });
        await settleResults();
        const libraryChanges = state.libraryChanges;
        const entriesBefore = state.entryChanges.length;

        queue.redownload(1);
        queue.redownload(2);

        expect(downloads).toHaveLength(2);
        expect(db.getEpisode(1)).toMatchObject({ status: 'error', error: { code: 'NO_SOURCES', raw: 'Blocked by cloudflare.' } });
        expect(db.getEpisode(2)).toMatchObject({ status: 'downloading' });
        expect(state.libraryChanges).toBe(libraryChanges);
        expect(state.entryChanges.slice(entriesBefore)).toEqual([]);
    });

    it('does nothing for an episode that does not exist', async () => {
        const { queue, downloads, state } = await withDownloadedEpisode();
        delete state.files[FILE];

        queue.redownload(99);

        expect(downloads).toHaveLength(1);
    });

    it('does nothing for an episode whose anime is gone', async () => {
        const { queue, downloads, db, state } = await withDownloadedEpisode();
        delete state.files[FILE];
        vi.spyOn(db, 'getAnime').mockReturnValueOnce(null);

        queue.redownload(1);

        expect(downloads).toHaveLength(1);
        expect(db.getEpisode(1)).toMatchObject({ status: 'done', filePath: FILE });
    });

    it('queues the episode only once when it is asked twice', async () => {
        const { queue, downloads, state } = await withDownloadedEpisode();
        delete state.files[FILE];

        queue.redownload(1);
        queue.redownload(1);

        expect(downloads).toHaveLength(2);
        expect(queue.list()).toHaveLength(1);
    });

    it('waits its turn when the downloads that are allowed at once are running', async () => {
        const { queue, downloads, db, state } = setup({ maxConcurrent: 1 }, { [FILE]: 4096 });
        queue.enqueue({ ...REQUEST, episodes: ['1'] });
        downloads[0]?.finish(doneAt(FILE));
        await settleResults();
        queue.enqueue({ ...REQUEST, episodes: ['2'] });
        delete state.files[FILE];

        queue.redownload(1);

        expect(downloads).toHaveLength(2);
        expect(db.getEpisode(1)).toMatchObject({ status: 'queued', filePath: null });
        expect(queue.list().map((job) => {
            return [job.episode, job.status];
        })).toEqual([['2', 'running'], ['1', 'queued']]);

        downloads[1]?.finish({ status: 'error', error: { code: 'NO_SOURCES', raw: 'Nothing.' } });
        await settleResults();

        expect(downloads).toHaveLength(3);
        expect(downloads[2]?.options.episode).toBe('1');
    });

    it('starts nothing in a held queue until everything goes on', async () => {
        const { queue, downloads, state } = await withDownloadedEpisode();
        delete state.files[FILE];
        queue.pauseAll();

        queue.redownload(1);

        expect(downloads).toHaveLength(1);
        expect(queue.list()).toMatchObject([{ episodeId: 1, status: 'queued' }]);

        queue.resumeAll();

        expect(downloads).toHaveLength(2);
        expect(downloads[1]?.options.episode).toBe('1');
    });

    it('defers deleting the existing file on replace until the download actually launches, and restores it if cancelled while queued', async () => {
        const { queue, downloads, db, state, removeFile } = setup({ maxConcurrent: 1 }, { [FILE]: 4096 });
        queue.enqueue({ ...REQUEST, episodes: ['1'] });
        downloads[0]?.finish(doneAt(FILE));
        await settleResults();
        db.markAudioChecked(1, FILE, false);

        queue.enqueue({ ...REQUEST, episodes: ['2'] });
        queue.redownload(1);

        expect(removeFile).not.toHaveBeenCalled();
        expect(state.files[FILE]).toBe(4096);
        expect(db.getEpisode(1)).toMatchObject({ status: 'queued' });

        queue.cancel(1);
        expect(removeFile).not.toHaveBeenCalled();
        expect(state.files[FILE]).toBe(4096);
        expect(db.getEpisode(1)).toMatchObject({ status: 'done', filePath: FILE, sizeBytes: 4096, noAudio: true });
    });

    it('keeps the old video, and says why, when the folder of the new one cannot be made', async () => {
        const { queue, downloads, db, state, ensureDirectory, removeFile } = setup({ maxConcurrent: 1 }, { [FILE]: 4096 });
        queue.enqueue({ ...REQUEST, episodes: ['1'] });
        downloads[0]?.finish(doneAt(FILE));
        await settleResults();
        db.markAudioChecked(1, FILE, false);
        ensureDirectory.mockImplementation(() => {
            throw new Error('EACCES');
        });

        queue.redownload(1);

        expect(downloads).toHaveLength(1);
        expect(removeFile).not.toHaveBeenCalled();
        expect(state.files[FILE]).toBe(4096);
        expect(db.getEpisode(1)).toMatchObject({ status: 'done', filePath: FILE, sizeBytes: 4096, noAudio: true });
        expect(queue.list()).toMatchObject([{ episodeId: 1, status: 'error', error: { code: 'UNKNOWN', raw: 'EACCES' } }]);
    });

    it('restores a queued replacement on forget and ignores redownload after shutdown', async () => {
        const { queue, downloads, db, state, removeFile } = setup({ maxConcurrent: 1 }, { [FILE]: 4096 });
        queue.enqueue({ ...REQUEST, episodes: ['1'] });
        downloads[0]?.finish(doneAt(FILE));
        await settleResults();
        db.markAudioChecked(1, FILE, false);

        queue.enqueue({ ...REQUEST, episodes: ['2'] });
        queue.redownload(1);
        queue.forget([1]);
        expect(removeFile).not.toHaveBeenCalled();
        expect(db.getEpisode(1)).toMatchObject({ status: 'done', filePath: FILE, sizeBytes: 4096, noAudio: true });

        const closing = queue.shutdown();
        downloads[1]?.finish({ status: 'cancelled' });
        await closing;

        queue.redownload(1);
        expect(state.files[FILE]).toBe(4096);
        expect(db.getEpisode(1)).toMatchObject({ status: 'done', filePath: FILE, sizeBytes: 4096, noAudio: true });
    });

    it('restores a queued replacement on shutdown without deleting the existing file', async () => {
        const { queue, downloads, db, state, removeFile } = setup({ maxConcurrent: 1 }, { [FILE]: 4096 });
        queue.enqueue({ ...REQUEST, episodes: ['1'] });
        downloads[0]?.finish(doneAt(FILE));
        await settleResults();
        db.markAudioChecked(1, FILE, false);

        queue.enqueue({ ...REQUEST, episodes: ['2'] });
        queue.redownload(1);
        expect(removeFile).not.toHaveBeenCalled();

        const closing = queue.shutdown();
        downloads[1]?.finish({ status: 'cancelled' });
        await closing;

        expect(removeFile).not.toHaveBeenCalled();
        expect(state.files[FILE]).toBe(4096);
        expect(db.getEpisode(1)).toMatchObject({ status: 'done', filePath: FILE, sizeBytes: 4096, noAudio: true });
    });
});

async function flushAudioCheck(): Promise<void> {
    await new Promise((resolve) => {
        setImmediate(resolve);
    });
}

describe('AnimeDownloadQueue looks at the audio of a video that was downloaded', () => {
    const FILE = '/a/Naruto Episode 1.mp4';

    async function download(audio: Parameters<typeof setup>[4]) {
        const context = setup({ maxConcurrent: 1 }, { [FILE]: 4096 }, {}, { provider: null }, audio);
        context.queue.enqueue({ ...REQUEST, episodes: ['1'] });
        context.downloads[0]?.finish(doneAt(FILE));
        await settleResults();
        await flushAudioCheck();
        return context;
    }

    it('marks the episode when the video has no audio, and tells the screen the library changed', async () => {
        const { db, hasAudio, state } = await download({ hasAudio: async () => { return false; } });

        expect(hasAudio).toHaveBeenCalledTimes(1);
        expect(hasAudio).toHaveBeenCalledWith(FILE);
        expect(db.getEpisode(1)).toMatchObject({ status: 'done', filePath: FILE, noAudio: true });
        expect(db.episodesToCheckAudio()).toEqual([]);
        expect(state.libraryChanges).toBe(1);
        expect(state.entryChanges).toEqual([1, 1, 1]);
    });

    it('records that the video has audio, without marking the episode', async () => {
        const { db, hasAudio } = await download({ hasAudio: async () => { return true; } });

        expect(hasAudio).toHaveBeenCalledWith(FILE);
        expect(db.getEpisode(1)).toMatchObject({ status: 'done', noAudio: false });
        expect(db.episodesToCheckAudio()).toEqual([]);
    });

    it('leaves the episode to be looked at later when the check could not tell', async () => {
        const { db, state } = await download({ hasAudio: async () => { return null; } });

        expect(db.getEpisode(1)).toMatchObject({ status: 'done', noAudio: false });
        expect(db.episodesToCheckAudio()).toMatchObject([{ id: 1 }]);
        expect(state.libraryChanges).toBe(1);
        expect(state.entryChanges).toEqual([1, 1]);
    });

    it('leaves the episode as it is when the check fails', async () => {
        const { db, queue, state } = await download({
            hasAudio: async () => {
                throw new Error('ffmpeg is not there');
            }
        });

        expect(db.getEpisode(1)).toMatchObject({ status: 'done', filePath: FILE, noAudio: false });
        expect(db.episodesToCheckAudio()).toMatchObject([{ id: 1 }]);
        expect(queue.list()).toEqual([]);
        expect(state.libraryChanges).toBe(1);
        expect(state.entryChanges).toEqual([1, 1]);
    });

    it('does not look at anything when the queue was not given a way to', async () => {
        const { db, hasAudio } = await download({});

        expect(hasAudio).toBeUndefined();
        expect(db.getEpisode(1)).toMatchObject({ status: 'done', noAudio: false });
        expect(db.episodesToCheckAudio()).toMatchObject([{ id: 1 }]);
    });

    it('does not make the episode wait for the check: it is in the library at once and is marked when the check ends', async () => {
        let answer: (hasAudio: boolean) => void = () => {
            return undefined;
        };
        const pending = new Promise<boolean>((resolve) => {
            answer = resolve;
        });
        const { db, queue } = await download({ hasAudio: () => { return pending; } });

        expect(db.getEpisode(1)).toMatchObject({ status: 'done', noAudio: false });
        expect(queue.list()).toEqual([]);

        answer(false);
        await flushAudioCheck();

        expect(db.getEpisode(1)).toMatchObject({ status: 'done', noAudio: true });
    });

    it('does not look at a download that failed, or whose file was not found', async () => {
        const { queue, downloads, hasAudio } = setup({ maxConcurrent: 1 }, {}, {}, { provider: null }, { hasAudio: async () => { return false; } });
        queue.enqueue({ ...REQUEST, episodes: ['1', '2'] });
        downloads[0]?.finish({ status: 'error', error: { code: 'NO_SOURCES', raw: 'Blocked by cloudflare.' } });
        await settleResults();
        downloads[1]?.finish(doneAt('/a/missing.mp4'));
        await settleResults();
        await flushAudioCheck();

        expect(hasAudio).not.toHaveBeenCalled();
    });
});

describe('AnimeDownloadQueue repairs a video that was hidden behind a picture', () => {
    const FILE = '/a/Naruto Episode 1.mp4';

    async function download(options: Parameters<typeof setup>[4]) {
        const context = setup({ maxConcurrent: 1 }, { [FILE]: 4096 }, {}, { provider: null }, options);
        context.queue.enqueue({ ...REQUEST, episodes: ['1'] });
        context.downloads[0]?.finish(doneAt(FILE));
        await settleResults();
        await flushAudioCheck();
        await flushAudioCheck();
        return context;
    }

    it('repairs the file that was downloaded, saves its new size and tells the screen the library changed', async () => {
        const { db, repairVideo, state } = await download({ repairVideo: async () => { return { status: 'repaired', sizeBytes: 3000 }; } });

        expect(repairVideo).toHaveBeenCalledTimes(1);
        expect(repairVideo).toHaveBeenCalledWith(FILE);
        expect(db.getEpisode(1)).toMatchObject({ status: 'done', filePath: FILE, sizeBytes: 3000 });
        expect(state.libraryChanges).toBe(1);
        expect(state.entryChanges).toEqual([1, 1, 1]);
    });

    it('looks at the audio of the file after the repair, and not before: the file the check sees is the repaired one', async () => {
        const order: string[] = [];
        const { db } = await download({
            repairVideo: async () => {
                order.push('repair start');
                await flushAudioCheck();
                order.push('repair end');
                return { status: 'repaired', sizeBytes: 3000 };
            },
            hasAudio: async () => {
                order.push('audio');
                return true;
            }
        });

        expect(order).toEqual(['repair start', 'repair end', 'audio']);
        expect(db.getEpisode(1)).toMatchObject({ sizeBytes: 3000, noAudio: false });
    });

    it.each([['needs nothing', { status: 'not-needed' }], ['could not be repaired', { status: 'failed' }]] as const)('leaves the episode as it was when the video %s, and still looks at its audio', async (_name, result) => {
        const { db, hasAudio, state } = await download({
            repairVideo: async () => {
                return result;
            },
            hasAudio: async () => {
                return false;
            }
        });

        expect(db.getEpisode(1)).toMatchObject({ status: 'done', filePath: FILE, sizeBytes: 4096, noAudio: true });
        expect(hasAudio).toHaveBeenCalledWith(FILE);
        expect(state.libraryChanges).toBe(1);
        expect(state.entryChanges).toEqual([1, 1, 1]);
    });

    it('leaves the episode as it is when the repair throws, and still looks at its audio', async () => {
        const { db, hasAudio, queue } = await download({
            repairVideo: async () => {
                throw new Error('ffmpeg is not there');
            },
            hasAudio: async () => {
                return true;
            }
        });

        expect(db.getEpisode(1)).toMatchObject({ status: 'done', filePath: FILE, sizeBytes: 4096, noAudio: false });
        expect(hasAudio).toHaveBeenCalledTimes(1);
        expect(queue.list()).toEqual([]);
    });

    it('does not repair anything when the queue was not given a way to', async () => {
        const { db, repairVideo } = await download({ hasAudio: async () => { return true; } });

        expect(repairVideo).toBeUndefined();
        expect(db.getEpisode(1)).toMatchObject({ status: 'done', sizeBytes: 4096 });
    });

    it('does not make the episode wait for the repair: it is in the library at once and has its new size when the repair ends', async () => {
        let finish: (result: RepairResult) => void = () => {
            return undefined;
        };
        const pending = new Promise<RepairResult>((resolve) => {
            finish = resolve;
        });
        const { db, queue } = await download({ repairVideo: () => { return pending; } });

        expect(db.getEpisode(1)).toMatchObject({ status: 'done', sizeBytes: 4096 });
        expect(queue.list()).toEqual([]);

        finish({ status: 'repaired', sizeBytes: 3000 });
        await flushAudioCheck();

        expect(db.getEpisode(1)).toMatchObject({ status: 'done', sizeBytes: 3000 });
    });

    it('does not repair a download that failed, or whose file was not found', async () => {
        const { queue, downloads, repairVideo } = setup({ maxConcurrent: 1 }, {}, {}, { provider: null }, { repairVideo: async () => { return { status: 'repaired', sizeBytes: 1 }; } });
        queue.enqueue({ ...REQUEST, episodes: ['1', '2'] });
        downloads[0]?.finish({ status: 'error', error: { code: 'NO_SOURCES', raw: 'Blocked by cloudflare.' } });
        await settleResults();
        downloads[1]?.finish(doneAt('/a/missing.mp4'));
        await settleResults();
        await flushAudioCheck();

        expect(repairVideo).not.toHaveBeenCalled();
    });
});

describe('AnimeDownloadQueue.redownload of an episode whose video has no audio', () => {
    const FILE = '/a/Naruto Episode 1.mp4';
    const FOLDER = join(DOWNLOADS, DEFAULT_ANIME_FOLDER, 'Naruto', 'Episode 1');
    const NEW_FILE = join(FOLDER, REPLACEMENT_FOLDER, 'Naruto Episode 1.mp4');
    const PLACED = join(FOLDER, 'Naruto Episode 1.mp4');

    async function withSilentEpisode(audio: Parameters<typeof setup>[4] = {}, maxConcurrent = 1) {
        const context = setup({ maxConcurrent }, { [FILE]: 4096 }, {}, { provider: null }, audio);
        context.queue.enqueue({ ...REQUEST, episodes: ['1'] });
        context.downloads[0]?.finish(doneAt(FILE));
        await settleResults();
        context.db.markAudioChecked(1, FILE, false);
        return context;
    }

    it('downloads the episode again, and leaves the old video alone meanwhile', async () => {
        const { queue, downloads, db, removeFile, removeDirectory, state } = await withSilentEpisode();
        const libraryChanges = state.libraryChanges;
        const entriesBefore = state.entryChanges.length;

        queue.redownload(1);

        expect(removeFile).not.toHaveBeenCalled();
        expect(removeDirectory).not.toHaveBeenCalled();
        expect(downloads).toHaveLength(2);
        expect(downloads[1]?.options).toMatchObject({ query: 'naruto', index: 2, episode: '1' });
        expect(db.getEpisode(1)).toMatchObject({ status: 'downloading', filePath: FILE, sizeBytes: 4096, noAudio: true });
        expect(state.libraryChanges).toBe(libraryChanges);
        expect(state.entryChanges.slice(entriesBefore)).toEqual([1, 1]);
    });

    it('looks at the new video when it finishes', async () => {
        const { queue, downloads, db, state } = await withSilentEpisode({ hasAudio: async () => { return true; } });
        queue.redownload(1);
        state.files[NEW_FILE] = 8192;

        downloads[1]?.finish(doneAt(NEW_FILE));
        await settleResults();
        await flushAudioCheck();

        expect(db.getEpisode(1)).toMatchObject({ status: 'done', filePath: PLACED, sizeBytes: 8192, noAudio: false });
        expect(db.episodesToCheckAudio()).toEqual([]);
    });

    it('marks the episode again, and keeps offering to download it again, when the source gives the same video with no audio', async () => {
        const { queue, downloads, db, state } = await withSilentEpisode({ hasAudio: async () => { return false; } });
        queue.redownload(1);
        state.files[NEW_FILE] = 4096;

        downloads[1]?.finish(doneAt(NEW_FILE));
        await settleResults();
        await flushAudioCheck();

        expect(db.getEpisode(1)).toMatchObject({ status: 'done', filePath: PLACED, noAudio: true });
        queue.redownload(1);
        expect(downloads).toHaveLength(3);
        expect(db.getEpisode(1)).toMatchObject({ status: 'downloading', filePath: PLACED, noAudio: true });
    });

    it('keeps the new video when the old one, which has another name, cannot be deleted', async () => {
        const { queue, downloads, db, state } = await withSilentEpisode({
            removeFile: () => {
                throw new Error('EACCES: permission denied');
            }
        });
        queue.redownload(1);
        state.files[NEW_FILE] = 8192;
        downloads[1]?.finish(doneAt(NEW_FILE));
        await settleResults();

        expect(db.getEpisode(1)).toMatchObject({ status: 'done', filePath: PLACED, sizeBytes: 8192, noAudio: false });
        expect(state.files[FILE]).toBe(4096);
    });

    it('leaves the video as it is when the queue has no way to delete a file', async () => {
        const { queue, downloads, db, removeFile } = await withSilentEpisode({ withoutRemoveFile: true });

        queue.redownload(1);

        expect(removeFile).not.toHaveBeenCalled();
        expect(downloads).toHaveLength(1);
        expect(db.getEpisode(1)).toMatchObject({ status: 'done', filePath: FILE, noAudio: true });
    });

    it('does not delete a video that was not found to have no audio', async () => {
        const { queue, downloads, db, removeFile } = await withSilentEpisode();
        db.markForRedownload(1);
        db.markDone(1, FILE, 4096);
        db.markAudioChecked(1, FILE, true);

        queue.redownload(1);

        expect(removeFile).not.toHaveBeenCalled();
        expect(downloads).toHaveLength(1);
        expect(db.getEpisode(1)).toMatchObject({ status: 'done', filePath: FILE, noAudio: false });
    });

    it('does not delete anything when the file is gone already, and downloads it again', async () => {
        const { queue, downloads, db, removeFile, state } = await withSilentEpisode();
        delete state.files[FILE];

        queue.redownload(1);

        expect(removeFile).not.toHaveBeenCalled();
        expect(downloads).toHaveLength(2);
        expect(db.getEpisode(1)).toMatchObject({ status: 'downloading', filePath: null, noAudio: false });
    });
});

describe('AnimeDownloadQueue.redownloadEpisodes', () => {
    const SILENT = '/a/Naruto Episode 1.mp4';
    const GONE = '/a/Naruto Episode 2.mp4';
    const FINE = '/a/Naruto Episode 3.mp4';

    it('queues again the ones whose file is gone or has no audio, and leaves the others as they are', async () => {
        const { queue, downloads, db, removeFile, state } = setup({ maxConcurrent: 5 }, { [SILENT]: 1, [GONE]: 2, [FINE]: 3 });
        queue.enqueue({ ...REQUEST, episodes: ['1', '2', '3'] });
        downloads[0]?.finish(doneAt(SILENT));
        downloads[1]?.finish(doneAt(GONE));
        downloads[2]?.finish(doneAt(FINE));
        await settleResults();
        db.markAudioChecked(1, SILENT, false);
        db.markAudioChecked(3, FINE, true);
        delete state.files[GONE];

        queue.redownloadEpisodes([1, 2, 3, 99]);

        expect(removeFile).not.toHaveBeenCalled();
        expect(downloads.slice(3).map((download) => {
            return download.options.episode;
        })).toEqual(['1', '2']);
        expect(db.getEpisode(1)).toMatchObject({ status: 'downloading', filePath: SILENT });
        expect(db.getEpisode(2)).toMatchObject({ status: 'downloading', filePath: null });
        expect(db.getEpisode(3)).toMatchObject({ status: 'done', filePath: FINE, noAudio: false });
    });

    it('does nothing for an empty list', async () => {
        const { queue, downloads, state } = setup({ maxConcurrent: 1 });
        const libraryChanges = state.libraryChanges;
        const entriesBefore = state.entryChanges.length;

        queue.redownloadEpisodes([]);

        expect(downloads).toEqual([]);
        expect(state.libraryChanges).toBe(libraryChanges);
        expect(state.entryChanges.slice(entriesBefore)).toEqual([]);
    });
});

describe('AnimeDownloadQueue.clearFinished', () => {
    it('removes the jobs that are over and keeps the ones that are not', async () => {
        const { queue, downloads } = setup({ maxConcurrent: 1 }, { '/a/1.mp4': 1 });
        queue.enqueue({ ...REQUEST, episodes: ['1', '2', '3'] });
        downloads[0]?.finish(doneAt('/a/1.mp4'));
        await settleResults();
        queue.cancel(3);

        queue.clearFinished();

        expect(
            queue.list().map((job) => {
                return [job.episode, job.status];
            })
        ).toEqual([['2', 'running']]);
    });
});

describe('AnimeDownloadQueue.forget', () => {
    it('stops what is running, drops the job, and deletes the folder and starts the next once the run has ended', async () => {
        const { queue, downloads, db, removeDirectory } = setup({ maxConcurrent: 1 });
        queue.enqueue({ ...REQUEST, episodes: ['1', '2'] });

        queue.forget([1]);
        db.removeEpisode(1);

        expect(downloads[0]?.cancel).toHaveBeenCalledTimes(1);
        expect(
            queue.list().map((job) => {
                return job.episode;
            })
        ).toEqual(['2']);
        expect(removeDirectory).not.toHaveBeenCalled();
        expect(downloads).toHaveLength(1);
        expect(queue.hasRunsToEnd()).toBe(true);

        downloads[0]?.finish({ status: 'cancelled' });
        await settleResults();
        expect(removeDirectory.mock.calls).toEqual([[join(DOWNLOADS, DEFAULT_ANIME_FOLDER, 'Naruto', 'Episode 1')]]);
        expect(downloads.map((download) => {
            return download.options.episode;
        })).toEqual(['1', '2']);
        expect(queue.list()).toHaveLength(1);
    });

    it('deletes the folder of a forgotten episode whose run got to the end anyway: it is not in the library', async () => {
        const { queue, downloads, db, removeDirectory } = setup({ maxConcurrent: 1 }, { '/a/1.mp4': 1 });
        queue.enqueue({ ...REQUEST, episodes: ['1'] });
        queue.forget([1]);
        db.removeEpisode(1);
        downloads[0]?.finish(doneAt('/a/1.mp4'));
        await settleResults();
        expect(removeDirectory.mock.calls).toEqual([[join(DOWNLOADS, DEFAULT_ANIME_FOLDER, 'Naruto', 'Episode 1')]]);
        expect(db.getEpisode(1)).toBeNull();
    });

    it('deletes at once the folder of an episode that waits, failed or was cancelled, and not of one that is downloaded', async () => {
        const { queue, downloads, db, removeDirectory } = setup({ maxConcurrent: 1 }, { '/a/4.mp4': 1 });
        const anime = queue.enqueue({ ...REQUEST, episodes: ['4', '1', '2', '3', '5'] })!;
        downloads[0]?.finish(doneAt('/a/4.mp4'));
        await settleResults();
        downloads[1]?.finish({ status: 'error', error: { code: 'NO_SOURCES', raw: 'Blocked.' } });
        await settleResults();
        queue.cancel(db.ensureEpisode(anime.id, '2').id);
        downloads[2]?.finish({ status: 'cancelled' });
        await settleResults();
        removeDirectory.mockClear();
        const ids = ['4', '1', '2', '5'].map((number) => {
            return db.ensureEpisode(anime.id, number).id;
        });

        queue.forget(ids);

        expect(removeDirectory.mock.calls).toEqual([[join(DOWNLOADS, DEFAULT_ANIME_FOLDER, 'Naruto', 'Episode 1')], [join(DOWNLOADS, DEFAULT_ANIME_FOLDER, 'Naruto', 'Episode 2')], [join(DOWNLOADS, DEFAULT_ANIME_FOLDER, 'Naruto', 'Episode 5')]]);
        expect(queue.list().map((job) => {
            return [job.episode, job.status];
        })).toEqual([['3', 'running']]);
        expect(downloads.at(-1)?.options.episode).toBe('3');
    });

    it('is harmless for an episode without a job', () => {
        const { queue } = setup();
        expect(() => {
            queue.forget([5]);
        }).not.toThrow();
    });
});

describe('AnimeDownloadQueue.shutdown', () => {
    it('cancels every running download', () => {
        const { queue, downloads } = setup({ maxConcurrent: 2 });
        queue.enqueue(REQUEST);
        queue.shutdown();
        expect(downloads[0]?.cancel).toHaveBeenCalledTimes(1);
        expect(downloads[1]?.cancel).toHaveBeenCalledTimes(1);
    });

    it('does nothing when nothing runs', () => {
        const { queue } = setup();
        expect(() => {
            queue.shutdown();
        }).not.toThrow();
        expect(queue.pendingCount()).toBe(0);
    });
});

describe('AnimeDownloadQueue folders and metadata', () => {
    const ANIME_FOLDER = join(DOWNLOADS, DEFAULT_ANIME_FOLDER, 'Naruto');

    function withDownloaded(videoPath: string, directories: string[]) {
        const context = setup({}, {}, { directories });
        const anime = context.db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 2 });
        context.db.markDone(context.db.ensureEpisode(anime.id, '1').id, videoPath, 10);
        return { ...context, anime };
    }

    it('tells that an episode was downloaded once it is in the library, and not before', async () => {
        const { queue, downloads, state } = setup({ maxConcurrent: 1 }, { '/a/Naruto Episode 1.mp4': 4096 });
        queue.enqueue({ ...REQUEST, episodes: ['1'] });
        expect(state.downloaded).toEqual([]);
        downloads[0]?.finish(doneAt('/a/Naruto Episode 1.mp4'));
        await settleResults();
        expect(state.downloaded).toEqual([1]);
    });

    it('does not tell it for an episode that failed because its file is not there', async () => {
        const { queue, downloads, state } = setup({ maxConcurrent: 1 });
        queue.enqueue({ ...REQUEST, episodes: ['1'] });
        downloads[0]?.finish(doneAt('/a/missing.mp4'));
        await settleResults();
        expect(state.downloaded).toEqual([]);
    });

    it('puts a new episode with the others when the folder of the anime was renamed or moved', () => {
        const renamed = join('/media', 'My Naruto');
        const { queue, downloads, ensureDirectory } = withDownloaded(join(renamed, 'Episode 1', 'Naruto Episode 1.mp4'), [renamed]);
        queue.enqueue({ ...REQUEST, episodes: ['2'] });
        expect(downloads[0]?.options.downloadDir).toBe(join(renamed, 'Episode 2'));
        expect(ensureDirectory).toHaveBeenCalledWith(join(renamed, 'Episode 2'));
    });

    it('goes back to the folder named after the anime when the one it had is gone', () => {
        const { queue, downloads } = withDownloaded(join('/media', 'My Naruto', 'Episode 1', 'Naruto Episode 1.mp4'), []);
        queue.enqueue({ ...REQUEST, episodes: ['2'] });
        expect(downloads[0]?.options.downloadDir).toBe(join(ANIME_FOLDER, 'Episode 2'));
    });

    it('does not take the folder of a video that is not in the folder of an episode for the folder of the anime', () => {
        const { queue, downloads } = withDownloaded(join('/media', 'Videos', 'Naruto Episode 1.mp4'), [join('/media', 'Videos')]);
        queue.enqueue({ ...REQUEST, episodes: ['2'] });
        expect(downloads[0]?.options.downloadDir).toBe(join(ANIME_FOLDER, 'Episode 2'));
    });

    it('ignores episodes that are not downloaded when it looks for the folder of the anime', () => {
        const { queue, downloads, db, anime } = withDownloaded(join('/media', 'My Naruto', 'Episode 1', 'Naruto Episode 1.mp4'), [join('/media', 'My Naruto')]);
        db.markFailed(db.ensureEpisode(anime.id, '1').id, 'error', { code: 'UNKNOWN', raw: 'x' });
        queue.enqueue({ ...REQUEST, episodes: ['2'] });
        expect(downloads[0]?.options.downloadDir).toBe(join(ANIME_FOLDER, 'Episode 2'));
    });
});

describe('AnimeDownloadQueue series', () => {
    const SERIES_REQUEST: AnimeDownloadRequest = { title: 'Frieren Season 2', query: 'frieren', index: 2, episodes: ['1', '2'], series: 'Frieren', season: 2 };

    it('saves the series and the season with the anime', () => {
        const { queue, db } = setup();
        queue.enqueue(SERIES_REQUEST);
        expect(db.getAnime(1)).toMatchObject({ title: 'Frieren Season 2', series: 'Frieren', season: 2 });
    });

    it('downloads into the folder of the season, inside the folder of the series', () => {
        const { queue, downloads, ensureDirectory } = setup({ maxConcurrent: 2 });
        queue.enqueue(SERIES_REQUEST);
        expect(downloads[0]?.options.downloadDir).toBe(join(DOWNLOADS, DEFAULT_ANIME_FOLDER, 'Frieren', 'Season 2', 'Episode 1'));
        expect(downloads[1]?.options.downloadDir).toBe(join(DOWNLOADS, DEFAULT_ANIME_FOLDER, 'Frieren', 'Season 2', 'Episode 2'));
        expect(ensureDirectory).toHaveBeenNthCalledWith(1, join(DOWNLOADS, DEFAULT_ANIME_FOLDER, 'Frieren', 'Season 2', 'Episode 1'));
    });

    it('joins the series with the spelling the library already has, so the folders are the same', () => {
        const { queue, downloads, db } = setup({ maxConcurrent: 2 });
        queue.enqueue({ ...SERIES_REQUEST, title: 'Frieren', season: 1, episodes: ['1'], index: 1 });
        queue.enqueue({ ...SERIES_REQUEST, series: ' FRIEREN ', episodes: ['1'] });
        expect(db.getAnime(2)).toMatchObject({ series: 'Frieren', season: 2 });
        expect(downloads[1]?.options.downloadDir).toBe(join(DOWNLOADS, DEFAULT_ANIME_FOLDER, 'Frieren', 'Season 2', 'Episode 1'));
    });

    it('saves the name the anime is shown with, and keeps it when a later request does not say one', () => {
        const { queue, db } = setup();
        queue.enqueue({ ...SERIES_REQUEST, seasonName: 'The Second One', episodes: ['1'] });
        expect(db.getAnime(1)).toMatchObject({ season: 2, seasonName: 'The Second One' });
        queue.enqueue({ ...SERIES_REQUEST, episodes: ['2'] });
        expect(db.getAnime(1)?.seasonName).toBe('The Second One');
        queue.enqueue({ ...SERIES_REQUEST, seasonName: null, episodes: ['3'] });
        expect(db.getAnime(1)?.seasonName).toBeNull();
    });

    it('puts two seasons of a series side by side', () => {
        const { queue, downloads } = setup({ maxConcurrent: 2 });
        queue.enqueue({ ...SERIES_REQUEST, title: 'Frieren', season: 1, episodes: ['1'], index: 1 });
        queue.enqueue({ ...SERIES_REQUEST, episodes: ['1'] });
        expect(downloads[0]?.options.downloadDir).toBe(join(DOWNLOADS, DEFAULT_ANIME_FOLDER, 'Frieren', 'Season 1', 'Episode 1'));
        expect(downloads[1]?.options.downloadDir).toBe(join(DOWNLOADS, DEFAULT_ANIME_FOLDER, 'Frieren', 'Season 2', 'Episode 1'));
    });

    it('uses the folder of the series of the settings and the rules of the system the files are on', () => {
        const { queue, downloads } = setup({ animeDownloadDir: 'D:\\Anime' }, {}, { platform: 'win32', downloads: 'C:\\Users\\me\\Downloads' });
        queue.enqueue({ ...SERIES_REQUEST, series: 'Re:Zero', episodes: ['1'] });
        expect(downloads[0]?.options.downloadDir).toBe('D:\\Anime\\Re_Zero\\Season 2\\Episode 1');
    });

    it('keeps an anime that is not in a series in a folder of its own, as before', () => {
        const { queue, downloads } = setup();
        queue.enqueue({ ...REQUEST, episodes: ['1'] });
        expect(downloads[0]?.options.downloadDir).toBe(join(DOWNLOADS, DEFAULT_ANIME_FOLDER, 'Naruto', 'Episode 1'));
    });

    it('leaves the series of an anime as it is when the request does not say one', () => {
        const { queue, db } = setup();
        queue.enqueue({ ...SERIES_REQUEST, episodes: ['1'] });
        queue.enqueue({ ...SERIES_REQUEST, series: undefined, season: undefined, episodes: ['2'] });
        expect(db.getAnime(1)).toMatchObject({ series: 'Frieren', season: 2 });
    });

    it('keeps downloading into the folder an anime already has, even after it was joined to a series', () => {
        const { queue, downloads, db } = setup({}, {}, { directories: [join('/media', 'My Naruto')] });
        const anime = db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 2 });
        db.markDone(db.ensureEpisode(anime.id, '1').id, join('/media', 'My Naruto', 'Episode 1', 'Naruto Episode 1.mp4'), 10);
        queue.enqueue({ ...REQUEST, series: 'Naruto Series', season: 1, episodes: ['2'] });
        expect(downloads[0]?.options.downloadDir).toBe(join('/media', 'My Naruto', 'Episode 2'));
    });

    it('shifts the existing anime up when enqueue joins at an occupied season', () => {
        const { queue, db, state } = setup();
        queue.enqueue({ ...SERIES_REQUEST, title: 'Frieren', season: 2, episodes: ['1'] });
        queue.enqueue({ ...SERIES_REQUEST, episodes: ['1'] });
        expect(db.getAnime(1)).toMatchObject({ title: 'Frieren', series: 'Frieren', season: 3 });
        expect(db.getAnime(2)).toMatchObject({ title: 'Frieren Season 2', series: 'Frieren', season: 2 });
        expect(state.shifted).toEqual([[1], [2, 1]]);
    });
});

describe('AnimeDownloadQueue pause and resume', () => {
    async function pausedEpisode(settings: Partial<Settings> & { maxConcurrent?: number } = { maxConcurrent: 1 }) {
        const result = setup(settings);
        result.queue.enqueue({ ...REQUEST, episodes: ['1', '2'] });
        result.downloads[0]?.options.onProgress?.({ percent: 40, totalBytes: 100, speed: '1MiB/s', eta: '00:05' });
        result.queue.pause(1);
        result.downloads[0]?.finish({ status: 'cancelled' });
        await settleResults();
        return result;
    }

    describe('pause', () => {
        it('asks the running download to stop, and lets its result settle the job', () => {
            const { queue, downloads } = setup({ maxConcurrent: 1 });
            queue.enqueue({ ...REQUEST, episodes: ['1'] });

            queue.pause(1);

            expect(downloads[0]?.cancel).toHaveBeenCalledTimes(1);
            expect(queue.list()[0]?.status).toBe('running');
        });

        it('leaves the episode paused, in the job and in the library, without speed or time', async () => {
            const { queue, db } = await pausedEpisode();

            expect(queue.list()[0]).toMatchObject({ episodeId: 1, status: 'paused', percent: 40, speed: '', eta: '', error: null });
            expect(db.getEpisode(1)).toMatchObject({ status: 'paused', error: null });
        });

        it('tells the screen that the job is paused, and that its anime changed', async () => {
            const result = setup({ maxConcurrent: 1 });
            result.queue.enqueue({ ...REQUEST, episodes: ['1'] });
            const changes = result.state.libraryChanges;
            const entriesBefore = result.state.entryChanges.length;

            result.queue.pause(1);
            result.downloads[0]?.finish({ status: 'cancelled' });
            await settleResults();

            expect(result.updates.at(-1)).toMatchObject({ episodeId: 1, status: 'paused' });
            expect(result.state.libraryChanges).toBe(changes);
            expect(result.state.entryChanges.slice(entriesBefore)).toEqual([1]);
        });

        it('frees its place for the next episode', async () => {
            const { downloads } = await pausedEpisode();

            expect(downloads).toHaveLength(2);
            expect(downloads[1]?.options.episode).toBe('2');
        });

        it('does not count as a pending download', async () => {
            const { queue } = await pausedEpisode({ maxConcurrent: 2 });

            expect(queue.pendingCount()).toBe(1);
        });

        it('does nothing for an episode that is waiting, over, paused or unknown', async () => {
            const { queue, downloads, updates } = setup({ maxConcurrent: 1 }, { '/a/1.mp4': 1 });
            queue.enqueue({ ...REQUEST, episodes: ['1', '2'] });
            queue.pause(2);
            expect(downloads[0]?.cancel).not.toHaveBeenCalled();
            downloads[0]?.finish(doneAt('/a/1.mp4'));
            await settleResults();
            const count = updates.length;

            queue.pause(1);
            queue.pause(99);

            expect(updates).toHaveLength(count);
            expect(downloads[0]?.cancel).not.toHaveBeenCalled();
            expect(queue.list()[0]?.status).toBe('running');
        });

        it('ends as done when the download finished before the pause could end it', async () => {
            const { queue, downloads, db } = setup({ maxConcurrent: 1 }, { '/a/1.mp4': 10 });
            queue.enqueue({ ...REQUEST, episodes: ['1'] });
            queue.pause(1);

            downloads[0]?.finish(doneAt('/a/1.mp4'));
            await settleResults();

            expect(queue.list()).toEqual([]);
            expect(db.getEpisode(1)).toMatchObject({ status: 'done', filePath: '/a/1.mp4' });
        });

        it('does not turn a later failure into a pause', async () => {
            const { queue, downloads, db } = setup({ maxConcurrent: 1 });
            queue.enqueue({ ...REQUEST, episodes: ['1'] });
            queue.pause(1);
            downloads[0]?.finish({ status: 'error', error: { code: 'NO_SOURCES', raw: 'offline' } });
            await settleResults();

            expect(queue.list()[0]?.status).toBe('error');
            expect(db.getEpisode(1)).toMatchObject({ status: 'error', error: { code: 'NO_SOURCES', raw: 'offline' } });
        });

        it('does not turn a cancel after a failed pause into a pause', async () => {
            const { queue, downloads } = setup({ maxConcurrent: 1 });
            queue.enqueue({ ...REQUEST, episodes: ['1'] });
            queue.pause(1);
            downloads[0]?.finish({ status: 'error', error: { code: 'NO_SOURCES', raw: 'offline' } });
            await settleResults();
            queue.retry(1);

            queue.cancel(1);
            downloads[1]?.finish({ status: 'cancelled' });
            await settleResults();

            expect(queue.list()[0]?.status).toBe('cancelled');
        });
    });

    describe('resume', () => {
        it('queues the paused episode again and starts it with the data of the anime', async () => {
            const { queue, downloads, db } = await pausedEpisode({ maxConcurrent: 2 });
            downloads[1]?.finish({ status: 'cancelled' });
            await settleResults();

            queue.resume(1);

            expect(downloads).toHaveLength(3);
            expect(downloads[2]?.options).toMatchObject({ query: 'naruto', index: 2, episode: '1' });
            expect(queue.list().find((job) => {
                return job.episodeId === 1;
            })?.status).toBe('running');
            expect(db.getEpisode(1)?.status).toBe('downloading');
        });

        it('downloads into the same folder, so the partial file is found again', async () => {
            const { queue, downloads } = await pausedEpisode({ maxConcurrent: 2 });
            const folder = downloads[0]?.options.downloadDir;

            queue.resume(1);

            expect(downloads.at(-1)?.options.downloadDir).toBe(folder);
            expect(downloads.at(-1)?.options.episode).toBe('1');
        });

        it('waits for its turn when the queue is full', async () => {
            const { queue, downloads } = await pausedEpisode({ maxConcurrent: 1 });

            queue.resume(1);

            expect(downloads).toHaveLength(2);
            expect(queue.list().find((job) => {
                return job.episodeId === 1;
            })?.status).toBe('queued');
            downloads[1]?.finish({ status: 'cancelled' });
            await settleResults();
            expect(downloads).toHaveLength(3);
        });

        it('finishes like any other episode', async () => {
            const { queue, downloads, db, state } = await pausedEpisode({ maxConcurrent: 2 });
            state.files['/a/1.mp4'] = 2048;
            queue.resume(1);

            downloads.at(-1)?.finish(doneAt('/a/1.mp4'));
            await settleResults();

            expect(db.getEpisode(1)).toMatchObject({ status: 'done', filePath: '/a/1.mp4', sizeBytes: 2048 });
            expect(state.downloaded).toEqual([1]);
        });

        it('also works for an episode that was paused in an earlier run of the app', () => {
            const { queue, downloads, db } = setup();
            const anime = db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 1 });
            const episode = db.ensureEpisode(anime.id, '7');
            db.markPaused(episode.id);
            db.failInterrupted();
            expect(db.getEpisode(episode.id)?.status).toBe('paused');

            queue.resume(episode.id);

            expect(downloads).toHaveLength(1);
            expect(downloads[0]?.options).toMatchObject({ query: 'naruto', index: 1, episode: '7' });
        });

        it.each(['downloading', 'queued', 'done', 'error', 'cancelled'] as const)('does nothing for an episode that is %s', (status) => {
            const { queue, downloads, db } = setup();
            const anime = db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 1 });
            const episode = db.ensureEpisode(anime.id, '1');
            if (status === 'downloading') {
                db.markDownloading(episode.id);
            } else if (status === 'done') {
                db.markDone(episode.id, '/a/1.mp4', 1);
            } else if (status === 'error' || status === 'cancelled') {
                db.markFailed(episode.id, status, null);
            }

            queue.resume(episode.id);

            expect(downloads).toHaveLength(0);
        });

        it('does nothing for an episode that does not exist', () => {
            const { queue, downloads } = setup();

            queue.resume(99);

            expect(downloads).toHaveLength(0);
        });
    });

    describe('cancel, forget and shutdown on a paused episode', () => {
        it('cancels it on the spot, in the job and in the library', async () => {
            const { queue, db, updates, state } = await pausedEpisode();
            const changes = state.libraryChanges;
            const entriesBefore = state.entryChanges.length;

            queue.cancel(1);

            expect(queue.list()[0]).toMatchObject({ episodeId: 1, status: 'cancelled' });
            expect(db.getEpisode(1)).toMatchObject({ status: 'cancelled', error: null });
            expect(updates.at(-1)).toMatchObject({ episodeId: 1, status: 'cancelled' });
            expect(state.libraryChanges).toBe(changes);
            expect(state.entryChanges.slice(entriesBefore)).toEqual([1]);
        });

        it('can be retried after it was cancelled', async () => {
            const { queue, downloads } = await pausedEpisode({ maxConcurrent: 2 });
            queue.cancel(1);

            queue.retry(1);

            expect(downloads.at(-1)?.options.episode).toBe('1');
        });

        it('cancels it deleting the folder of the episode with its partial file', async () => {
            const { queue, removeDirectory } = await pausedEpisode();
            removeDirectory.mockClear();

            queue.cancel(1);

            expect(removeDirectory.mock.calls).toEqual([[join(DOWNLOADS, DEFAULT_ANIME_FOLDER, 'Naruto', 'Episode 1')]]);
        });

        it('is not cleared with the finished ones: it has no run, but it is not over, so it stays and can still be cancelled', async () => {
            const { queue, db } = await pausedEpisode();

            queue.clearFinished();

            expect(queue.list().find((job) => {
                return job.episodeId === 1;
            })).toMatchObject({ status: 'paused' });
            queue.cancel(1);
            expect(db.getEpisode(1)?.status).toBe('cancelled');
        });

        it('is forgotten when the episode is removed from the library, and its partial file goes', async () => {
            const { queue, removeDirectory } = await pausedEpisode();
            removeDirectory.mockClear();

            queue.forget([1]);

            expect(
                queue.list().some((job) => {
                    return job.episodeId === 1;
                })
            ).toBe(false);
            expect(removeDirectory.mock.calls).toEqual([[join(DOWNLOADS, DEFAULT_ANIME_FOLDER, 'Naruto', 'Episode 1')]]);
        });

        it('is left alone when the app closes: nothing is running for it', async () => {
            const { queue, downloads, db } = await pausedEpisode({ maxConcurrent: 1 });
            downloads[1]?.finish({ status: 'cancelled' });
            await settleResults();

            queue.shutdown();

            expect(downloads[0]?.cancel).toHaveBeenCalledTimes(1);
            expect(db.getEpisode(1)?.status).toBe('paused');
        });
    });
});

describe('AnimeDownloadQueue the episodes paused when the app last closed', () => {
    function libraryWithPaused() {
        const result = setup({ maxConcurrent: 1 });
        const naruto = result.db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 1 });
        const bleach = result.db.upsertAnime({ title: 'Bleach', query: 'bleach', searchIndex: 3 });
        const paused = [result.db.ensureEpisode(naruto.id, '2'), result.db.ensureEpisode(bleach.id, '5')];
        paused.forEach((episode) => {
            result.db.markPaused(episode.id);
        });
        const others = [result.db.ensureEpisode(naruto.id, '1'), result.db.ensureEpisode(naruto.id, '3')];
        result.db.markDone(others[0]!.id, '/a/1.mp4', 1);
        result.db.markFailed(others[1]!.id, 'cancelled', null);
        return { ...result, naruto, bleach, paused };
    }

    it('shows them again as paused, anime by anime, and tells nothing until something changes', () => {
        const { queue, updates, downloads, naruto, bleach, paused } = libraryWithPaused();

        queue.restore();

        expect(queue.list()).toEqual([
            { episodeId: paused[0]!.id, animeId: naruto.id, animeTitle: 'Naruto', episode: '2', status: 'paused', percent: 0, speed: '', eta: '', error: null, parts: null, postProcess: null, postProcessSteps: [] },
            { episodeId: paused[1]!.id, animeId: bleach.id, animeTitle: 'Bleach', episode: '5', status: 'paused', percent: 0, speed: '', eta: '', error: null, parts: null, postProcess: null, postProcessSteps: [] }
        ]);
        expect(updates).toEqual([]);
        expect(downloads).toEqual([]);
        expect(queue.pendingCount()).toBe(0);
    });

    it('does not show one twice when it is restored again', () => {
        const { queue } = libraryWithPaused();
        queue.restore();
        queue.restore();
        expect(queue.list()).toHaveLength(2);
    });

    it('goes on with one from the folder of its episode', () => {
        const { queue, downloads, db, paused } = libraryWithPaused();
        queue.restore();

        queue.resume(paused[0]!.id);

        expect(downloads).toHaveLength(1);
        expect(downloads[0]?.options).toMatchObject({ query: 'naruto', episode: '2', downloadDir: join(DOWNLOADS, DEFAULT_ANIME_FOLDER, 'Naruto', 'Episode 2') });
        expect(db.getEpisode(paused[0]!.id)?.status).toBe('downloading');
    });

    it('cancels one, deleting the folder of the episode with its partial file', () => {
        const { queue, db, updates, removeDirectory, paused } = libraryWithPaused();
        queue.restore();

        queue.cancel(paused[1]!.id);

        expect(db.getEpisode(paused[1]!.id)).toMatchObject({ status: 'cancelled', error: null });
        expect(updates.at(-1)).toMatchObject({ episodeId: paused[1]!.id, status: 'cancelled' });
        expect(removeDirectory.mock.calls).toEqual([[join(DOWNLOADS, DEFAULT_ANIME_FOLDER, 'Bleach', 'Episode 5')]]);
    });

    it('shows nothing when no episode is paused', () => {
        const { queue } = setup();
        queue.restore();
        expect(queue.list()).toEqual([]);
    });
});

describe('AnimeDownloadQueue closing the app with downloads going on', () => {
    const TWO_EPISODES = { ...REQUEST, episodes: ['1', '2'] };

    describe('hasRunsToEnd', () => {
        it('is false with nothing running, true while a download runs and false once it ended', async () => {
            const { queue, downloads } = setup({ maxConcurrent: 1 });
            expect(queue.hasRunsToEnd()).toBe(false);

            queue.enqueue({ ...REQUEST, episodes: ['1'] });
            expect(queue.hasRunsToEnd()).toBe(true);

            downloads[0]?.finish(doneAt(null));
            await settleResults();
            expect(queue.hasRunsToEnd()).toBe(false);
        });
    });

    describe('shutdown of a download that is running', () => {
        it('cancels it, marks it cancelled in the library and deletes the folder of its episode', async () => {
            const { queue, downloads, db, removeDirectory } = setup({ maxConcurrent: 1 });
            queue.enqueue({ ...REQUEST, episodes: ['1'] });
            const directory = downloads[0]?.options.downloadDir as string;

            const shutdown = queue.shutdown();
            downloads[0]?.finish({ status: 'cancelled' });
            await shutdown;

            expect(downloads[0]?.cancel).toHaveBeenCalledTimes(1);
            expect(directory).toBe(join(DOWNLOADS, DEFAULT_ANIME_FOLDER, 'Naruto', 'Episode 1'));
            expect(removeDirectory).toHaveBeenCalledTimes(1);
            expect(removeDirectory).toHaveBeenCalledWith(directory);
            expect(queue.list()[0]).toMatchObject({ episodeId: 1, status: 'cancelled' });
            expect(db.getEpisode(1)?.status).toBe('cancelled');
        });

        it('deletes the folder of every running download', async () => {
            const { queue, downloads, removeDirectory } = setup({ maxConcurrent: 2 });
            queue.enqueue(TWO_EPISODES);
            const directories = downloads.map((download) => {
                return download.options.downloadDir;
            });

            const shutdown = queue.shutdown();
            downloads.forEach((download) => {
                download.finish({ status: 'cancelled' });
            });
            await shutdown;

            expect(directories).toEqual([join(DOWNLOADS, DEFAULT_ANIME_FOLDER, 'Naruto', 'Episode 1'), join(DOWNLOADS, DEFAULT_ANIME_FOLDER, 'Naruto', 'Episode 2')]);
            expect(removeDirectory.mock.calls).toEqual([[directories[0]], [directories[1]]]);
        });

        it('waits for the process to end before it deletes the folder, which it may still be writing to', async () => {
            const { queue, downloads, removeDirectory } = setup({ maxConcurrent: 1 });
            queue.enqueue({ ...REQUEST, episodes: ['1'] });

            const shutdown = queue.shutdown();
            await settleResults();
            expect(removeDirectory).not.toHaveBeenCalled();

            downloads[0]?.finish({ status: 'cancelled' });
            await shutdown;
            expect(removeDirectory).toHaveBeenCalledTimes(1);
        });

        it('deletes the folder even when the process does not end in time, and does not wait longer', async () => {
            vi.useFakeTimers();
            try {
                const { queue, removeDirectory } = setup({ maxConcurrent: 1 });
                queue.enqueue({ ...REQUEST, episodes: ['1'] });

                const shutdown = queue.shutdown(5000);
                await vi.advanceTimersByTimeAsync(4999);
                expect(removeDirectory).not.toHaveBeenCalled();
                await vi.advanceTimersByTimeAsync(1);
                await shutdown;

                expect(removeDirectory).toHaveBeenCalledTimes(1);
                expect(vi.getTimerCount()).toBe(0);
            } finally {
                vi.useRealTimers();
            }
        });

        it('does not start the episodes that wait, and leaves them as they are', async () => {
            const { queue, downloads, removeDirectory } = setup({ maxConcurrent: 1 });
            queue.enqueue(TWO_EPISODES);

            const shutdown = queue.shutdown();
            downloads[0]?.finish({ status: 'cancelled' });
            await shutdown;

            expect(downloads).toHaveLength(1);
            expect(removeDirectory).toHaveBeenCalledTimes(1);
            expect(
                queue.list().map((job) => {
                    return job.status;
                })
            ).toEqual(['cancelled', 'queued']);
        });

        it('does not fail with nothing running', async () => {
            const { queue } = setup();
            await expect(queue.shutdown()).resolves.toBeUndefined();
            expect(queue.pendingCount()).toBe(0);
        });
    });

    describe('shutdown while a download is being paused', () => {
        it('keeps the episode as paused in the library at once, and does not delete its folder', async () => {
            const { queue, downloads, db, removeDirectory } = setup({ maxConcurrent: 1 });
            queue.enqueue({ ...REQUEST, episodes: ['1'] });
            downloads[0]?.options.onProgress?.({ percent: 40, totalBytes: 100, speed: '1MiB/s', eta: '00:05' });
            queue.pause(1);

            const shutdown = queue.shutdown();
            expect(db.getEpisode(1)?.status).toBe('paused');

            downloads[0]?.finish({ status: 'cancelled' });
            await shutdown;
            expect(db.getEpisode(1)?.status).toBe('paused');
            expect(queue.list()[0]).toMatchObject({ status: 'paused' });
            expect(removeDirectory).not.toHaveBeenCalled();
        });

        it('keeps the one that was being paused and deletes the folder of the other', async () => {
            const { queue, downloads, db, removeDirectory } = setup({ maxConcurrent: 2 });
            queue.enqueue(TWO_EPISODES);
            queue.pause(1);

            const shutdown = queue.shutdown();
            downloads.forEach((download) => {
                download.finish({ status: 'cancelled' });
            });
            await shutdown;

            expect(db.getEpisode(1)?.status).toBe('paused');
            expect(removeDirectory).toHaveBeenCalledTimes(1);
            expect(removeDirectory).toHaveBeenCalledWith(downloads[1]?.options.downloadDir);
        });
    });
});

describe('AnimeDownloadQueue downloads that are complete', () => {
    it('says it is done and then leaves the list, because it is in the library', async () => {
        const { queue, downloads, updates } = setup({ maxConcurrent: 1 }, { '/a/Naruto Episode 1.mp4': 4096 });
        queue.enqueue({ ...REQUEST, episodes: ['1'] });
        downloads[0]?.finish(doneAt('/a/Naruto Episode 1.mp4'));
        await settleResults();

        expect(updates.at(-1)).toEqual({ episodeId: 1, animeId: 1, animeTitle: 'Naruto', episode: '1', status: 'done', percent: 100, speed: '', eta: '', error: null, parts: null, postProcess: null, postProcessSteps: [] });
        expect(queue.list()).toEqual([]);
        expect(queue.pendingCount()).toBe(0);
    });

    it('leaves only the one that finished, and keeps what is running, waiting, failed or cancelled', async () => {
        const { queue, downloads } = setup({ maxConcurrent: 2 }, { '/a/1.mp4': 1 });
        queue.enqueue({ ...REQUEST, episodes: ['1', '2', '3', '4'] });
        downloads[0]?.finish(doneAt('/a/1.mp4'));
        await settleResults();
        downloads[1]?.finish({ status: 'error', error: { code: 'NO_SOURCES', raw: 'boom' } });
        await settleResults();
        queue.cancel(4);

        expect(
            queue.list().map((job) => {
                return [job.episode, job.status];
            })
        ).toEqual([
            ['2', 'error'],
            ['3', 'running'],
            ['4', 'running']
        ]);
    });

    it('starts the next one when one finishes', async () => {
        const { queue, downloads } = setup({ maxConcurrent: 1 }, { '/a/1.mp4': 1 });
        queue.enqueue({ ...REQUEST, episodes: ['1', '2'] });
        downloads[0]?.finish(doneAt('/a/1.mp4'));
        await settleResults();
        expect(downloads).toHaveLength(2);
        expect(downloads[1]?.options.episode).toBe('2');
    });

    it('does not take the job out of the list when the download failed because its file is not there', async () => {
        const { queue, downloads } = setup({ maxConcurrent: 1 });
        queue.enqueue({ ...REQUEST, episodes: ['1'] });
        downloads[0]?.finish(doneAt('/a/missing.mp4'));
        await settleResults();
        expect(queue.list()).toMatchObject([{ episodeId: 1, status: 'error' }]);
    });
});

describe('AnimeDownloadQueue with the id of the source', () => {
    const FIRST = { title: 'Nisekoi: False Love', query: 'nisekoi', index: 1, audio: 'sub' as const, sourceId: 'nisekoi-false-love-603' };
    const SECOND = { title: 'Nisekoi: False Love (season 2)', query: 'nisekoi', index: 2, audio: 'sub' as const, sourceId: 'nisekoi-false-love-season-2-605' };

    it('queues the episodes of two anime that have the same title as two anime, each with its own', () => {
        const { queue, db } = setup({ maxConcurrent: 1 });
        const first = queue.enqueue({ ...FIRST, episodes: ['1', '2'] });
        const second = queue.enqueue({ ...SECOND, episodes: ['1'] });
        expect(first?.id).not.toBe(second?.id);
        expect(
            db.list().map((anime) => {
                return [anime.title, anime.sourceId, anime.searchIndex, anime.episodes.length];
            })
        ).toEqual([
            ['Nisekoi: False Love', 'nisekoi-false-love-603', 1, 2],
            ['Nisekoi: False Love (season 2)', 'nisekoi-false-love-season-2-605', 2, 1]
        ]);
    });

    it('asks ani-cli for the place of each anime in the search, so the episode of the second season is the one of the second season', () => {
        const { queue, downloads } = setup({ maxConcurrent: 2 });
        queue.enqueue({ ...FIRST, episodes: ['1'] });
        queue.enqueue({ ...SECOND, episodes: ['1'] });
        expect(
            downloads.map((download) => {
                return [download.options.index, download.options.episode];
            })
        ).toEqual([[1, '1'], [2, '1']]);
    });

    it('adds the two anime that have the same title to the library as two, with the series and the seasons each asked for', () => {
        const { queue, db } = setup();
        const request = { query: 'nisekoi', audio: 'sub' as const, episodes: ['1', '2'], seasonName: null };
        expect(queue.addToLibrary({ ...request, title: FIRST.title, index: 1, sourceId: FIRST.sourceId, series: 'Nisekoi', season: 1 }).ok).toBe(true);
        expect(queue.addToLibrary({ ...request, title: SECOND.title, index: 2, sourceId: SECOND.sourceId, series: 'Nisekoi', season: 2 }).ok).toBe(true);
        expect(
            db.list().map((anime) => {
                return [anime.title, anime.series, anime.season];
            })
        ).toEqual([
            ['Nisekoi: False Love', 'Nisekoi', 1],
            ['Nisekoi: False Love (season 2)', 'Nisekoi', 2]
        ]);
    });

    it('shifts an existing season up when a second anime with the same title takes its order', () => {
        const { queue, db, state } = setup();
        const request = { query: 'nisekoi', audio: 'sub' as const, episodes: ['1'], seasonName: null };
        const first = queue.addToLibrary({ ...request, title: FIRST.title, index: 1, sourceId: FIRST.sourceId, series: 'Nisekoi', season: 1 });
        expect(first).toMatchObject({ ok: true, anime: { title: FIRST.title, series: 'Nisekoi', season: 1 } });
        const response = queue.addToLibrary({ ...request, title: FIRST.title, index: 2, sourceId: SECOND.sourceId, series: 'Nisekoi', season: 1 });
        expect(response).toMatchObject({ ok: true, anime: { title: 'Nisekoi: False Love (season 2)', series: 'Nisekoi', season: 1 } });
        expect(
            db.list().map((anime) => {
                return [anime.title, anime.series, anime.season];
            })
        ).toEqual([
            ['Nisekoi: False Love', 'Nisekoi', 2],
            ['Nisekoi: False Love (season 2)', 'Nisekoi', 1]
        ]);
        expect(state.shifted).toEqual([[1]]);
    });

    it('keeps the anime when ani-cli moves to another site: it is added again with the new id and is still one, with its episodes and its series', () => {
        const { queue, db, site } = setup();
        const request = { query: 'nisekoi', audio: 'sub' as const, seasonName: null };
        site.provider = 'hianime.at';
        queue.addToLibrary({ ...request, title: 'Nisekoi: False Love', index: 1, sourceId: 'nisekoi-false-love-603', episodes: ['1', '2'], series: 'Nisekoi', season: 1 });
        site.provider = 'allanime.day';
        const again = queue.addToLibrary({ ...request, title: 'Nisekoi: False Love', index: 4, sourceId: 'ReooPAxPMsHM4KPMY', episodes: ['1', '2', '3'], series: 'Other', season: 7 });
        expect(again.ok).toBe(true);
        expect(
            db.list().map((anime) => {
                return [anime.title, anime.sourceId, anime.searchIndex, anime.series, anime.season, anime.episodes.length];
            })
        ).toEqual([['Nisekoi: False Love', 'ReooPAxPMsHM4KPMY', 4, 'Nisekoi', 1, 3]]);
    });

    it('queues the episodes of an anime of the old site on the same anime when ani-cli moved', () => {
        const { queue, db, site } = setup({ maxConcurrent: 1 });
        site.provider = 'hianime.at';
        queue.enqueue({ ...FIRST, episodes: ['1'] });
        site.provider = 'allanime.day';
        queue.enqueue({ ...FIRST, index: 2, sourceId: 'ReooPAxPMsHM4KPMY', episodes: ['2'] });
        expect(db.list()).toHaveLength(1);
        expect(db.list()[0]).toMatchObject({ sourceId: 'ReooPAxPMsHM4KPMY', searchIndex: 2 });
    });

    it('does not take the second season for the first one on the same site', () => {
        const { queue, db, site } = setup();
        site.provider = 'hianime.at';
        queue.enqueue({ ...FIRST, episodes: ['1'] });
        queue.enqueue({ ...SECOND, title: FIRST.title, episodes: ['1'] });
        expect(db.list()).toHaveLength(2);
    });

    it('is the same anime when it is added again with the same id, and goes on with its series', () => {
        const { queue, db } = setup();
        const request = { query: 'nisekoi', audio: 'sub' as const, episodes: ['1'], seasonName: null };
        queue.addToLibrary({ ...request, title: SECOND.title, index: 2, sourceId: SECOND.sourceId, series: 'Nisekoi', season: 2 });
        const again = queue.addToLibrary({ ...request, title: SECOND.title, index: 5, sourceId: SECOND.sourceId, series: 'Other', season: 9 });
        expect(again.ok).toBe(true);
        expect(db.list()).toHaveLength(1);
        expect(db.list()[0]).toMatchObject({ series: 'Nisekoi', season: 2, searchIndex: 5 });
    });
});

describe('AnimeDownloadQueue.addToLibrary', () => {
    function addition(overrides: Partial<AnimeAddRequest> = {}): AnimeAddRequest {
        return { title: 'Naruto', query: 'naruto', index: 2, episodes: ['1', '2', '3'], series: null, season: null, seasonName: null, ...overrides };
    }

    it('puts the anime in the library with every episode idle, and downloads nothing', () => {
        const { queue, db, downloads, updates, state } = setup();
        const response = queue.addToLibrary(addition());

        expect(response).toMatchObject({ ok: true, anime: { title: 'Naruto', query: 'naruto', searchIndex: 2, series: null, season: null } });
        expect(
            db.getLibraryAnime(1)?.episodes.map((episode) => {
                return [episode.number, episode.status];
            })
        ).toEqual([
            ['1', 'idle'],
            ['2', 'idle'],
            ['3', 'idle']
        ]);
        expect(downloads).toEqual([]);
        expect(updates).toEqual([]);
        expect(queue.list()).toEqual([]);
        expect(queue.pendingCount()).toBe(0);
        expect(state.libraryChanges).toBe(1);
    });

    it('gives back the anime as the library has it, with its episodes', () => {
        const { queue } = setup();
        const response = queue.addToLibrary(addition({ episodes: ['1', '2'] }));
        expect(response.ok && response.anime.episodes.map((episode) => {
            return episode.status;
        })).toEqual(['idle', 'idle']);
    });

    it('saves the series, the season and the name shown when it is new to the library', () => {
        const { queue, db } = setup();
        queue.addToLibrary(addition({ series: 'Naruto Series', season: 2, seasonName: 'The second' }));
        expect(db.getAnime(1)).toMatchObject({ series: 'Naruto Series', season: 2, seasonName: 'The second' });
    });

    it('shifts existing seasons up when the requested order is already used in the series and reports the shifted ids', () => {
        const { queue, db, state } = setup();
        queue.addToLibrary(addition({ title: 'Frieren', series: 'Frieren', season: 1 }));
        queue.addToLibrary(addition({ title: 'Frieren 3', series: 'frieren', season: 3 }));
        const changes = state.libraryChanges;

        const response = queue.addToLibrary(addition({ title: 'Frieren 2', series: 'FRIEREN', season: 1 }));

        expect(response).toMatchObject({ ok: true, anime: { title: 'Frieren 2', series: 'Frieren', season: 1 } });
        expect(
            db.list().map((anime) => {
                return [anime.title, anime.series, anime.season];
            })
        ).toEqual([
            ['Frieren', 'Frieren', 2],
            ['Frieren 2', 'Frieren', 1],
            ['Frieren 3', 'Frieren', 4]
        ]);
        expect(state.shifted).toEqual([[2, 1]]);
        expect(state.libraryChanges).toBe(changes + 1);
    });

    it('refuses adding when shifting existing orders would exceed MAX_SEASON and leaves the library unchanged', () => {
        const { queue, db, state } = setup();
        queue.addToLibrary(addition({ title: 'Frieren', series: 'Frieren', season: 1 }));
        queue.addToLibrary(addition({ title: 'Frieren 99', series: 'Frieren', season: 99 }));
        const changes = state.libraryChanges;

        const response = queue.addToLibrary(addition({ title: 'Frieren OVA', series: 'Frieren', season: 1 }));

        expect(response).toEqual({ ok: false, reason: 'season-overflow' });
        expect(db.findAnime('Frieren OVA')).toBeNull();
        expect(
            db.list().map((anime) => {
                return [anime.title, anime.season];
            })
        ).toEqual([
            ['Frieren', 1],
            ['Frieren 99', 99]
        ]);
        expect(state.shifted).toEqual([]);
        expect(state.libraryChanges).toBe(changes);
    });

    it('rolls back enqueue without queueing episodes or mutating an existing anime when shifting would exceed MAX_SEASON', () => {
        const { queue, db, state, downloads, updates } = setup();
        queue.addToLibrary(addition({ title: 'Frieren', series: 'Frieren', season: 1 }));
        queue.addToLibrary(addition({ title: 'Frieren 99', series: 'Frieren', season: 99 }));
        const existing = db.upsertAnime({ title: 'Existing', query: 'old-query', searchIndex: 5 });
        const changes = state.libraryChanges;

        const newAttempt = queue.enqueue({ title: 'Frieren OVA', query: 'frieren ova', index: 3, episodes: ['1'], series: 'Frieren', season: 1 });
        expect(newAttempt).toBeNull();
        expect(db.findAnime('Frieren OVA')).toBeNull();

        const moveAttempt = queue.enqueue({ title: 'Existing', query: 'new-query', index: 9, episodes: ['1'], series: 'Frieren', season: 1 });
        expect(moveAttempt).toBeNull();
        expect(db.getAnime(existing.id)).toMatchObject({ query: 'old-query', searchIndex: 5, series: null, season: null });
        expect(
            db.list().map((anime) => {
                return [anime.title, anime.season];
            })
        ).toEqual([
            ['Existing', null],
            ['Frieren', 1],
            ['Frieren 99', 99]
        ]);
        expect(queue.list()).toEqual([]);
        expect(downloads).toEqual([]);
        expect(updates).toEqual([]);
        expect(state.shifted).toEqual([]);
        expect(state.libraryChanges).toBe(changes);
    });

    it('does not collide with a shifted anime folder on disk when downloading a newly inserted season', () => {
        const { queue, db, downloads } = setup();
        const existing = db.upsertAnime({ title: 'Frieren', query: 'frieren', searchIndex: 1 });
        db.setSeries(existing.id, 'Frieren', 1);
        const ep1 = db.ensureEpisode(existing.id, '1');
        const oldVideo = join(DOWNLOADS, 'Pullwave Anime', 'Frieren', 'Season 1', 'Episode 1', 'Frieren Episode 1.mp4');
        db.markDone(ep1.id, oldVideo, 1024);

        const placed = db.placeSeries(db.upsertAnime({ title: 'Frieren OVA', query: 'frieren ova', searchIndex: 2 }).id, 'Frieren', 1);
        expect(placed).toEqual({ ok: true, shiftedIds: [existing.id] });

        queue.enqueue({ title: 'Frieren OVA', query: 'frieren ova', index: 2, episodes: ['1'], series: 'Frieren', season: 1 });
        expect(downloads[0]?.options.downloadDir).toBe(join(DOWNLOADS, 'Pullwave Anime', 'Frieren', 'Season 2', 'Episode 1'));
    });

    it('keeps legacy anime with a different non-zero searchIndex separate when adding a sourced anime with the same title', () => {
        const { queue, db } = setup();
        queue.addToLibrary(addition({ title: 'Foo', query: 'foo', index: 1, series: 'Foo', season: 1 }));
        const response = queue.addToLibrary({ title: 'Foo', query: 'foo', index: 5, sourceId: 'src-1', episodes: ['1'], series: 'Foo', season: 1, seasonName: 'Remake' });
        expect(response).toMatchObject({ ok: true, anime: { series: 'Foo', season: 1, seasonName: 'Remake' } });
        expect(db.list()).toHaveLength(2);
        expect(
            db.list().map((anime) => {
                return [anime.series, anime.season, anime.seasonName];
            })
        ).toEqual([
            ['Foo', 2, null],
            ['Foo', 1, 'Remake']
        ]);
    });

    it('allows the same season for the other audio of the series', () => {
        const { queue } = setup();
        queue.addToLibrary(addition({ title: 'Frieren', series: 'Frieren', season: 1 }));
        expect(queue.addToLibrary(addition({ title: 'Frieren', series: 'Frieren', season: 1 })).ok).toBe(true);
    });

    it('keeps the series an anime has when it is added again with another one', () => {
        const { queue, db } = setup();
        queue.addToLibrary(addition({ series: 'Naruto Series', season: 1 }));

        const response = queue.addToLibrary(addition({ series: 'Another series', season: 5, seasonName: 'Other' }));

        expect(response).toMatchObject({ ok: true });
        expect(db.getAnime(1)).toMatchObject({ series: 'Naruto Series', season: 1, seasonName: null });
    });

    it('does not give a series to an anime that is in the library on its own', () => {
        const { queue, db } = setup();
        queue.addToLibrary(addition());
        queue.addToLibrary(addition({ series: 'Naruto Series', season: 1 }));
        expect(db.getAnime(1)).toMatchObject({ series: null, season: null });
    });

    it('does not refuse a season that the anime itself already has when it is added again', () => {
        const { queue } = setup();
        queue.addToLibrary(addition({ series: 'Naruto Series', season: 1 }));
        expect(queue.addToLibrary(addition({ series: 'Naruto Series', season: 1 })).ok).toBe(true);
    });

    it('adds the episodes it did not have when it is added again, and leaves the others as they are', async () => {
        const { queue, db, downloads } = setup({ maxConcurrent: 1 }, { '/a/Naruto Episode 1.mp4': 10 });
        queue.enqueue({ ...REQUEST, episodes: ['1'] });
        downloads[0]?.finish(doneAt('/a/Naruto Episode 1.mp4'));
        await settleResults();

        queue.addToLibrary(addition({ index: 3, episodes: ['1', '2', '3'] }));

        expect(
            db.getLibraryAnime(1)?.episodes.map((episode) => {
                return [episode.number, episode.status];
            })
        ).toEqual([
            ['1', 'done'],
            ['2', 'idle'],
            ['3', 'idle']
        ]);
        expect(db.getAnime(1)?.searchIndex).toBe(3);
    });

    it('keeps one anime for a title added twice', () => {
        const { queue, db } = setup();
        queue.addToLibrary(addition());
        queue.addToLibrary(addition());
        expect(db.list().map((anime) => {
            return anime.title;
        })).toEqual(['Naruto']);
    });
});

describe('AnimeDownloadQueue.downloadMissing', () => {
    function library(settings: Partial<Settings> & { maxConcurrent?: number } = {}, files: Record<string, number> = {}) {
        const context = setup(settings, files);
        context.queue.addToLibrary({ title: 'Naruto', query: 'naruto', index: 2, episodes: ['1', '2', '3', '4'], series: null, season: null, seasonName: null });
        return context;
    }

    it('queues every episode that is not downloaded, and starts as many as the limit allows', () => {
        const { queue, downloads, updates, state } = library({ maxConcurrent: 2 });
        const changes = state.libraryChanges;

        queue.downloadMissing([1]);

        expect(
            queue.list().map((job) => {
                return [job.episode, job.status];
            })
        ).toEqual([
            ['1', 'running'],
            ['2', 'running'],
            ['3', 'queued'],
            ['4', 'queued']
        ]);
        expect(downloads.map((download) => {
            return download.options.episode;
        })).toEqual(['1', '2']);
        expect(updates.filter((job) => {
            return job.status === 'queued';
        })).toHaveLength(4);
        expect(state.libraryChanges).toBeGreaterThan(changes);
    });

    it('leaves out the downloaded episodes and the ones already waiting or downloading', async () => {
        const { queue, downloads } = library({ maxConcurrent: 1 }, { '/a/1.mp4': 10 });
        queue.enqueue({ ...REQUEST, episodes: ['1'] });
        downloads[0]?.finish(doneAt('/a/1.mp4'));
        await settleResults();
        queue.enqueue({ ...REQUEST, episodes: ['3'] });
        const started = downloads.length;

        queue.downloadMissing([1]);

        expect(
            queue.list().map((job) => {
                return [job.episode, job.status];
            })
        ).toEqual([
            ['3', 'running'],
            ['2', 'queued'],
            ['4', 'queued']
        ]);
        expect(downloads).toHaveLength(started);
    });

    it('queues the ones that failed, were cancelled or were paused, and the ones that were never downloaded', () => {
        const { queue, db } = library({ maxConcurrent: 0 });
        db.markFailed(2, 'error', { code: 'NETWORK', raw: 'boom' });
        db.markFailed(3, 'cancelled', null);
        db.markPaused(4);

        queue.downloadMissing([1]);

        expect(
            queue.list().map((job) => {
                return [job.episode, job.status];
            })
        ).toEqual([
            ['1', 'queued'],
            ['2', 'queued'],
            ['3', 'queued'],
            ['4', 'queued']
        ]);
        expect(db.getEpisode(2)).toMatchObject({ status: 'queued', error: null });
    });

    it('does the episodes of every anime of the list, and only of the list', () => {
        const { queue, state } = library({ maxConcurrent: 0 });
        queue.addToLibrary({ title: 'Bleach', query: 'bleach', index: 3, episodes: ['1', '2'], series: null, season: null, seasonName: null });
        queue.addToLibrary({ title: 'Other', query: 'other', index: 4, episodes: ['1'], series: null, season: null, seasonName: null });
        const changes = state.libraryChanges;

        queue.downloadMissing([1, 3]);

        expect(
            queue.list().map((job) => {
                return [job.animeTitle, job.episode];
            })
        ).toEqual([
            ['Naruto', '1'],
            ['Naruto', '2'],
            ['Naruto', '3'],
            ['Naruto', '4'],
            ['Other', '1']
        ]);
        expect(state.libraryChanges).toBe(changes + 1);
    });

    it('ignores an anime that is not in the library', () => {
        const { queue, downloads } = library({ maxConcurrent: 0 });
        queue.downloadMissing([99]);
        expect(queue.list()).toEqual([]);
        expect(downloads).toEqual([]);
    });

    it('does nothing for an empty list, and for an anime whose episodes are all downloaded', async () => {
        const { queue, downloads } = setup({ maxConcurrent: 1 }, { '/a/Naruto Episode 1.mp4': 10 });
        queue.addToLibrary({ title: 'Naruto', query: 'naruto', index: 2, episodes: ['1'], series: null, season: null, seasonName: null });
        queue.downloadMissing([]);
        expect(queue.list()).toEqual([]);
        queue.downloadMissing([1]);
        downloads[0]?.finish(doneAt('/a/Naruto Episode 1.mp4'));
        await settleResults();

        queue.downloadMissing([1]);

        expect(queue.list()).toEqual([]);
        expect(downloads).toHaveLength(1);
    });

    it('does not start anything once the app is closing', async () => {
        const { queue, downloads } = library({ maxConcurrent: 2 });
        await queue.shutdown();
        queue.downloadMissing([1]);
        expect(downloads).toEqual([]);
    });
});

describe('AnimeDownloadQueue.downloadEpisodes', () => {
    function library(settings: Partial<Settings> & { maxConcurrent?: number } = {}, files: Record<string, number> = {}) {
        const context = setup(settings, files);
        context.queue.addToLibrary({ title: 'Naruto', query: 'naruto', index: 2, episodes: ['1', '2', '3', '4'], series: null, season: null, seasonName: null });
        return context;
    }

    it('queues only the episodes given, and starts as many as the limit allows', () => {
        const { queue, downloads, updates, state } = library({ maxConcurrent: 1 });
        const changes = state.libraryChanges;
        const entriesBefore = state.entryChanges.length;

        queue.downloadEpisodes(1, ['3', '4']);

        expect(
            queue.list().map((job) => {
                return [job.animeTitle, job.episode, job.status];
            })
        ).toEqual([
            ['Naruto', '3', 'running'],
            ['Naruto', '4', 'queued']
        ]);
        expect(
            downloads.map((download) => {
                return download.options.episode;
            })
        ).toEqual(['3']);
        expect(
            updates.filter((job) => {
                return job.status === 'queued';
            })
        ).toHaveLength(2);
        expect(state.libraryChanges).toBe(changes + 1);
        expect(state.entryChanges.slice(entriesBefore)).toEqual([1]);
    });

    it('tells the library it changed once, when nothing starts', () => {
        const { queue, state } = library({ maxConcurrent: 0 });
        const changes = state.libraryChanges;

        queue.downloadEpisodes(1, ['3', '4']);

        expect(state.libraryChanges).toBe(changes + 1);
    });

    it('asks ani-cli for the search and the audio the anime was found by', () => {
        const { queue, downloads } = library({ maxConcurrent: 1 });

        queue.downloadEpisodes(1, ['4']);

        expect(downloads[0]?.options).toMatchObject({ query: 'naruto', index: 2, episode: '4' });
    });

    it('leaves the library episodes that were not given as they are', () => {
        const { queue, db } = library({ maxConcurrent: 0 });

        queue.downloadEpisodes(1, ['2']);

        expect(db.getEpisode(2)).toMatchObject({ number: '2', status: 'queued' });
        expect(db.getEpisode(1)).toMatchObject({ number: '1', status: 'idle' });
        expect(db.getEpisode(3)).toMatchObject({ number: '3', status: 'idle' });
    });

    it('adds an episode the library does not have yet, as queued', () => {
        const { queue, db } = library({ maxConcurrent: 0 });

        queue.downloadEpisodes(1, ['5']);

        expect(db.getEpisodeByNumber(1, '5')).toMatchObject({ status: 'queued' });
        expect(
            queue.list().map((job) => {
                return job.episode;
            })
        ).toEqual(['5']);
    });

    it('leaves out an episode that is downloaded and one that is already waiting or downloading', async () => {
        const { queue, downloads } = library({ maxConcurrent: 1 }, { '/a/1.mp4': 10 });
        queue.enqueue({ ...REQUEST, episodes: ['1'] });
        downloads[0]?.finish(doneAt('/a/1.mp4'));
        await settleResults();
        queue.enqueue({ ...REQUEST, episodes: ['3'] });
        const started = downloads.length;

        queue.downloadEpisodes(1, ['1', '3', '4']);

        expect(
            queue.list().map((job) => {
                return [job.episode, job.status];
            })
        ).toEqual([
            ['3', 'running'],
            ['4', 'queued']
        ]);
        expect(downloads).toHaveLength(started);
    });

    it('ignores an anime that is not in the library, and says nothing changed', () => {
        const { queue, downloads, state } = library({ maxConcurrent: 0 });
        const changes = state.libraryChanges;

        queue.downloadEpisodes(99, ['1']);

        expect(queue.list()).toEqual([]);
        expect(downloads).toEqual([]);
        expect(state.libraryChanges).toBe(changes);
    });

    it('queues nothing for an empty list', () => {
        const { queue, downloads } = library({ maxConcurrent: 2 });

        queue.downloadEpisodes(1, []);

        expect(queue.list()).toEqual([]);
        expect(downloads).toEqual([]);
    });

    it('does not start anything once the app is closing', async () => {
        const { queue, downloads } = library({ maxConcurrent: 2 });
        await queue.shutdown();

        queue.downloadEpisodes(1, ['1']);

        expect(downloads).toEqual([]);
    });
});

describe('AnimeDownloadQueue tries again by itself', () => {
    const NETWORK_ERROR = { code: 'NETWORK' as const, raw: 'The connection dropped.' };

    it('tries an episode three times at most', () => {
        expect(ANIME_MAX_TRIES).toBe(3);
    });

    it.each(['NETWORK', 'UNKNOWN'] as const)('queues the episode again, in the same place, when the run fails with %s', async (code) => {
        const { queue, downloads, db, updates } = setup({ maxConcurrent: 1 });
        queue.enqueue({ ...REQUEST, episodes: ['1', '2'] });

        downloads[0]?.finish({ status: 'error', error: { code, raw: 'It failed.' } });
        await settleResults();

        expect(downloads).toHaveLength(2);
        expect(downloads[1]?.options.episode).toBe('1');
        expect(downloads[1]?.options.downloadDir).toBe(downloads[0]?.options.downloadDir);
        expect(db.getEpisode(1)).toMatchObject({ status: 'downloading', error: null });
        expect(updates.filter((job) => {
            return job.episodeId === 1;
        }).map((job) => {
            return job.status;
        })).toEqual(['queued', 'running', 'queued', 'running']);
        expect(queue.list().map((job) => {
            return [job.episode, job.status, job.error];
        })).toEqual([['1', 'running', null], ['2', 'queued', null]]);
    });

    it('leaves the episode as an error, with what went wrong, once it has failed three times, and goes on with the next one', async () => {
        const { queue, downloads, db, updates } = setup({ maxConcurrent: 1 });
        queue.enqueue({ ...REQUEST, episodes: ['1', '2'] });

        downloads[0]?.finish({ status: 'error', error: NETWORK_ERROR });
        await settleResults();
        downloads[1]?.finish({ status: 'error', error: NETWORK_ERROR });
        await settleResults();
        expect(downloads).toHaveLength(3);
        expect(queue.list()[0]).toMatchObject({ episode: '1', status: 'running' });
        downloads[2]?.finish({ status: 'error', error: NETWORK_ERROR });
        await settleResults();

        expect(db.getEpisode(1)).toMatchObject({ status: 'error', error: NETWORK_ERROR });
        expect(updates.filter((job) => {
            return job.episodeId === 1;
        }).at(-1)).toMatchObject({ status: 'error', error: NETWORK_ERROR, speed: '', eta: '' });
        expect(downloads).toHaveLength(4);
        expect(downloads[3]?.options.episode).toBe('2');
    });

    it.each(['NO_RESULTS', 'NOT_MATCHED', 'NO_SOURCES', 'EPISODE_NOT_RELEASED', 'INVALID_SELECTION', 'BINARY_MISSING'] as const)('does not try again a failure that asking again will not fix (%s)', async (code) => {
        const { queue, downloads, db } = setup({ maxConcurrent: 1 });
        queue.enqueue({ ...REQUEST, episodes: ['1', '2'] });

        downloads[0]?.finish({ status: 'error', error: { code, raw: 'Nothing to do.' } });
        await settleResults();

        expect(db.getEpisode(1)).toMatchObject({ status: 'error', error: { code, raw: 'Nothing to do.' } });
        expect(downloads).toHaveLength(2);
        expect(downloads[1]?.options.episode).toBe('2');
    });

    it.each(['BLOCKED', 'HELPER_MISSING', 'HELPER_FAILED'] as const)('fails immediately on %s and holds remaining queued episodes without retrying', async (code) => {
        const { queue, downloads, db, heldChanges } = setup({ maxConcurrent: 1 });
        queue.enqueue({ ...REQUEST, episodes: ['1', '2'] });

        downloads[0]?.finish({ status: 'error', error: { code, raw: 'Blocked by cloudflare.' } });
        await settleResults();

        expect(db.getEpisode(1)).toMatchObject({ status: 'error', error: { code, raw: 'Blocked by cloudflare.' } });
        expect(downloads).toHaveLength(1);
        expect(queue.isHeld()).toBe(true);
        expect(heldChanges).toEqual([true]);
        expect(queue.list().map((job) => {
            return [job.episode, job.status];
        })).toEqual([['1', 'error'], ['2', 'queued']]);

        queue.resumeAll();
        expect(queue.isHeld()).toBe(false);
        expect(heldChanges).toEqual([true, false]);
        expect(downloads).toHaveLength(2);
        expect(downloads[1]?.options.episode).toBe('2');
    });

    it('goes on with everything when the episode that was blocked is tried again, but not when the user paused the queue', async () => {
        const { queue, downloads } = setup({ maxConcurrent: 2 });
        queue.enqueue({ ...REQUEST, episodes: ['1'] });
        queue.enqueue({ ...REQUEST, episodes: ['2', '3', '4'] });
        downloads[0]?.finish({ status: 'error', error: { code: 'BLOCKED', raw: 'Blocked by cloudflare.' } });
        await settleResults();
        expect(queue.isHeld()).toBe(true);

        queue.retry(1);
        expect(queue.isHeld()).toBe(false);
        expect(downloads).toHaveLength(3);

        queue.pauseAll();
        downloads[1]?.finish({ status: 'error', error: { code: 'NO_SOURCES', raw: 'Nothing.' } });
        await settleResults();
        queue.retry(2);
        expect(queue.isHeld()).toBe(true);
        expect(downloads).toHaveLength(3);
    });

    it('does not hold the queue on BLOCKED when no other episodes are waiting', async () => {
        const { queue, downloads, db } = setup({ maxConcurrent: 1 });
        queue.enqueue({ ...REQUEST, episodes: ['1'] });

        downloads[0]?.finish({ status: 'error', error: { code: 'BLOCKED', raw: 'Blocked by cloudflare.' } });
        await settleResults();

        expect(db.getEpisode(1)).toMatchObject({ status: 'error', error: { code: 'BLOCKED', raw: 'Blocked by cloudflare.' } });
        expect(downloads).toHaveLength(1);
        expect(queue.isHeld()).toBe(false);
    });

    it('gives an episode three new tries when it is retried by hand, after it used its tries', async () => {
        const { queue, downloads, db } = setup({ maxConcurrent: 1 });
        queue.enqueue({ ...REQUEST, episodes: ['1'] });
        for (let run = 0; run < ANIME_MAX_TRIES; run += 1) {
            downloads[run]?.finish({ status: 'error', error: NETWORK_ERROR });
            await settleResults();
        }
        expect(db.getEpisode(1)?.status).toBe('error');
        expect(downloads).toHaveLength(3);

        queue.retry(1);
        for (let run = 3; run < 3 + ANIME_MAX_TRIES - 1; run += 1) {
            downloads[run]?.finish({ status: 'error', error: NETWORK_ERROR });
            await settleResults();
        }

        expect(downloads).toHaveLength(6);
        expect(queue.list()[0]).toMatchObject({ status: 'running', error: null });
    });

    it('finishes an episode that failed twice and then worked, which leaves the list like any other that is done', async () => {
        const { queue, downloads, db } = setup({ maxConcurrent: 1 }, { [join(DOWNLOADS, DEFAULT_ANIME_FOLDER, 'Naruto', 'Episode 1', 'Naruto Episode 1.mkv')]: 100 });
        queue.enqueue({ ...REQUEST, episodes: ['1'] });
        downloads[0]?.finish({ status: 'error', error: NETWORK_ERROR });
        await settleResults();
        downloads[1]?.finish({ status: 'error', error: NETWORK_ERROR });
        await settleResults();
        downloads[2]?.finish(doneAt(join(DOWNLOADS, DEFAULT_ANIME_FOLDER, 'Naruto', 'Episode 1', 'Naruto Episode 1.mkv')));
        await settleResults();
        expect(db.getEpisode(1)?.status).toBe('done');
        expect(queue.list()).toEqual([]);
    });
});

describe('AnimeDownloadQueue never runs more than three at once', () => {
    const TEN = Array.from({ length: 10 }, (_unused, position) => {
        return String(position + 1);
    });

    function seasons() {
        const context = setup();
        const ids = ['Season 1', 'Season 2'].map((title) => {
            const anime = context.db.upsertAnime({ title, query: title, searchIndex: 1 });
            context.db.registerEpisodes(anime.id, TEN);
            return anime.id;
        }) as [number, number];
        return { ...context, ids };
    }

    it.each<[string, (context: ReturnType<typeof seasons>) => void]>([
        ['a season', ({ queue, ids }) => {
            queue.downloadMissing([ids[0]]);
        }],
        ['a series', ({ queue, ids }) => {
            queue.downloadMissing(ids);
        }],
        ['one season right after another', ({ queue, ids }) => {
            queue.downloadMissing([ids[0]]);
            queue.downloadMissing([ids[1]]);
        }],
        ['episodes picked by hand or found by the check', ({ queue, ids }) => {
            queue.downloadEpisodes(ids[0], TEN);
            queue.downloadEpisodes(ids[1], TEN);
        }],
        ['episodes of a search', ({ queue }) => {
            queue.enqueue({ ...REQUEST, episodes: TEN });
        }],
        ['every episode that failed, tried again', ({ queue, db }) => {
            db.list().flatMap((anime) => {
                return anime.episodes;
            }).forEach((episode) => {
                db.markFailed(episode.id, 'error', null);
                queue.retry(episode.id);
            });
        }]
    ])('with %s', (_case, start) => {
        const context = seasons();
        start(context);
        expect(context.downloads.map((download) => {
            return download.options.episode;
        })).toEqual(['1', '2', '3']);
    });
});

describe('AnimeDownloadQueue pause all and resume all', () => {
    it('starts only three of many paused episodes when everything goes on, in order, and one more each time one ends', async () => {
        const { queue, downloads } = setup();
        const episodes = Array.from({ length: 10 }, (_unused, position) => {
            return String(position + 1);
        });
        queue.enqueue({ ...REQUEST, episodes });
        queue.pauseAnimes([1]);
        downloads.forEach((download) => {
            download.finish({ status: 'cancelled' });
        });
        await settleResults();
        expect(queue.list().map((job) => {
            return job.status;
        })).toEqual(episodes.map(() => {
            return 'paused';
        }));
        const before = downloads.length;
        const startedNow = (): string[] => {
            return downloads.slice(before).map((download) => {
                return download.options.episode;
            });
        };

        queue.resumeAll();
        expect(startedNow()).toEqual(['1', '2', '3']);

        downloads[before]?.finish({ status: 'error', error: { code: 'NO_SOURCES', raw: 'Nothing.' } });
        await settleResults();
        expect(startedNow()).toEqual(['1', '2', '3', '4']);
        expect(queue.list().filter((job) => {
            return job.status === 'running';
        })).toHaveLength(3);
    });

    function status(db: AnimeDb, number: string): string | undefined {
        return db.getLibraryAnime(1)?.episodes.find((episode) => {
            return episode.number === number;
        })?.status;
    }

    it('holds the queue, so the episodes that wait keep waiting, and ends the run of the ones that go on', async () => {
        const { queue, downloads, db, updates, heldChanges } = setup({ maxConcurrent: 1 });
        queue.enqueue({ ...REQUEST, episodes: ['1', '2', '3'] });
        expect(queue.isHeld()).toBe(false);

        queue.pauseAll();

        expect(queue.isHeld()).toBe(true);
        expect(heldChanges).toEqual([true]);
        expect(downloads[0]?.cancel).toHaveBeenCalledTimes(1);
        expect(status(db, '2')).toBe('queued');
        expect(status(db, '3')).toBe('queued');
        downloads[0]?.finish({ status: 'cancelled' });
        await settleResults();

        expect(status(db, '1')).toBe('paused');
        expect(downloads).toHaveLength(1);
        expect(queue.list().map((job) => {
            return [job.episode, job.status];
        })).toEqual([['1', 'paused'], ['2', 'queued'], ['3', 'queued']]);
        expect(updates.filter((job) => {
            return job.status === 'paused';
        }).map((job) => {
            return job.episode;
        })).toEqual(['1']);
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

    it('starts nothing new in a held queue, a new download or a retry, until everything goes on', () => {
        const { queue, downloads } = setup({ maxConcurrent: 2 });
        queue.pauseAll();
        queue.enqueue({ ...REQUEST, episodes: ['1'] });
        queue.enqueue({ title: 'Bleach', query: 'bleach', index: 1, episodes: ['5'] });
        expect(downloads).toEqual([]);
        expect(queue.list().map((job) => {
            return job.status;
        })).toEqual(['queued', 'queued']);
        queue.cancel(1);
        queue.retry(1);
        expect(downloads).toEqual([]);

        queue.resumeAll();

        expect(downloads.map((item) => {
            return item.options.episode;
        })).toEqual(['1', '5']);
    });

    it('starts at once an episode resumed by itself in a held queue, and keeps the rest waiting', async () => {
        const { queue, downloads, db } = setup({ maxConcurrent: 1 });
        queue.enqueue({ ...REQUEST, episodes: ['1', '2'] });
        queue.pauseAll();
        downloads[0]?.finish({ status: 'cancelled' });
        await settleResults();

        queue.resume(1);

        expect(downloads.map((item) => {
            return item.options.episode;
        })).toEqual(['1', '1']);
        expect(queue.isHeld()).toBe(true);
        downloads[1]?.finish(doneAt(null));
        await settleResults();
        expect(downloads).toHaveLength(2);
        expect(status(db, '2')).toBe('queued');
        queue.resumeAll();
        expect(downloads.map((item) => {
            return item.options.episode;
        })).toEqual(['1', '1', '2']);
    });

    it('queues again every paused episode with RESUME ALL, and lets the queue go', async () => {
        const { queue, downloads, db, heldChanges } = setup({ maxConcurrent: 2 });
        queue.enqueue({ ...REQUEST, episodes: ['1', '2', '3'] });
        queue.pauseAll();
        downloads[0]?.finish({ status: 'cancelled' });
        downloads[1]?.finish({ status: 'cancelled' });
        await settleResults();
        expect(queue.list().map((job) => {
            return job.status;
        })).toEqual(['paused', 'paused', 'queued']);

        queue.resumeAll();

        expect(heldChanges).toEqual([true, false]);
        expect(queue.isHeld()).toBe(false);
        expect(queue.list().map((job) => {
            return job.status;
        })).toEqual(['running', 'running', 'queued']);
        expect(status(db, '1')).toBe('downloading');
        expect(status(db, '2')).toBe('downloading');
        expect(downloads.map((item) => {
            return item.options.episode;
        })).toEqual(['1', '2', '1', '2']);
    });

    it('does not start an episode paused by itself again when a held episode resumed by itself fails and is tried again', async () => {
        const { queue, downloads } = setup({ maxConcurrent: 1 });
        queue.enqueue({ ...REQUEST, episodes: ['1', '2'] });
        queue.pauseAll();
        downloads[0]?.finish({ status: 'cancelled' });
        await settleResults();
        queue.resume(1);

        downloads[1]?.finish({ status: 'error', error: { code: 'NETWORK', raw: 'down' } });
        await settleResults();

        expect(downloads.map((item) => {
            return item.options.episode;
        })).toEqual(['1', '1', '1']);
        expect(queue.list().map((job) => {
            return [job.episode, job.status];
        })).toEqual([['1', 'running'], ['2', 'queued']]);
    });

    it('keeps the episodes that wait in a held queue as paused when the app is closed, so they are found paused when it opens again', async () => {
        const { queue, downloads, db } = setup({ maxConcurrent: 1 });
        queue.enqueue({ ...REQUEST, episodes: ['1', '2', '3'] });
        queue.pauseAll();

        const closing = queue.shutdown();
        downloads[0]?.finish({ status: 'cancelled' });
        await closing;

        expect(status(db, '1')).toBe('paused');
        expect(status(db, '2')).toBe('paused');
        expect(status(db, '3')).toBe('paused');
    });

    it('leaves the episodes that wait as they are when the app is closed without PAUSE ALL', async () => {
        const { queue, downloads, db } = setup({ maxConcurrent: 1 });
        queue.enqueue({ ...REQUEST, episodes: ['1', '2'] });

        const closing = queue.shutdown();
        downloads[0]?.finish({ status: 'cancelled' });
        await closing;

        expect(status(db, '2')).toBe('queued');
    });
});

describe('AnimeDownloadQueue pause, resume and cancel by anime', () => {
    const BLEACH = { title: 'Bleach', query: 'bleach', index: 1, audio: 'sub' as const, episodes: ['5'] };

    function twoAnime() {
        const context = setup({ maxConcurrent: 2 });
        context.queue.enqueue({ ...REQUEST, episodes: ['1', '2'] });
        context.queue.enqueue(BLEACH);
        const naruto = context.db.list().find((anime) => {
            return anime.title === 'Naruto';
        })!.id;
        const bleach = context.db.list().find((anime) => {
            return anime.title === 'Bleach';
        })!.id;
        return { ...context, naruto, bleach };
    }

    function statuses(queue: AnimeDownloadQueue): Array<[string, string]> {
        return queue.list().map((job) => {
            return [`${job.animeTitle} ${job.episode}`, job.status];
        });
    }

    describe('pauseAnimes', () => {
        it('ends the run of the episodes that are going on and pauses the ones that wait, without holding the queue', async () => {
            const { queue, downloads, db, heldChanges, updates, naruto } = twoAnime();
            expect(statuses(queue)).toEqual([['Naruto 1', 'running'], ['Naruto 2', 'running'], ['Bleach 5', 'queued']]);

            queue.pauseAnimes([naruto]);

            expect(downloads[0]?.cancel).toHaveBeenCalledTimes(1);
            expect(downloads[1]?.cancel).toHaveBeenCalledTimes(1);
            downloads[0]?.finish({ status: 'cancelled' });
            downloads[1]?.finish({ status: 'cancelled' });
            await settleResults();

            expect(db.getLibraryAnime(naruto)?.episodes.map((episode) => {
                return [episode.number, episode.status];
            })).toEqual([['1', 'paused'], ['2', 'paused']]);
            expect(updates.filter((job) => {
                return job.status === 'paused';
            }).map((job) => {
                return job.episode;
            })).toEqual(['1', '2']);
            expect(queue.isHeld()).toBe(false);
            expect(heldChanges).toEqual([]);
            expect(statuses(queue)).toEqual([['Naruto 1', 'paused'], ['Naruto 2', 'paused'], ['Bleach 5', 'running']]);
        });

        it('pauses where it is an episode that waits, which has nothing downloaded to keep', () => {
            const { queue, db, bleach } = twoAnime();

            queue.pauseAnimes([bleach]);

            expect(statuses(queue)).toEqual([['Naruto 1', 'running'], ['Naruto 2', 'running'], ['Bleach 5', 'paused']]);
            expect(db.getLibraryAnime(bleach)?.episodes[0]?.status).toBe('paused');
        });

        it('does nothing for an unknown id, for no ids, and for an episode that is paused or over', () => {
            const { queue, downloads, naruto } = twoAnime();
            queue.pauseAnimes([naruto]);
            const before = queue.list();

            queue.pauseAnimes([9999]);
            queue.pauseAnimes([]);

            expect(queue.list()).toEqual(before);
            expect(downloads[0]?.cancel).toHaveBeenCalledTimes(1);
        });

        it('tells the screen of the library once', () => {
            const { queue, state, naruto, bleach } = twoAnime();
            const before = state.libraryChanges;

            queue.pauseAnimes([naruto, bleach]);

            expect(state.libraryChanges).toBe(before + 1);
        });
    });

    describe('resumeAnimes', () => {
        it('queues again the paused episodes of the anime, and leaves the paused ones of another anime as they are', async () => {
            const { queue, downloads, naruto, bleach } = twoAnime();
            queue.pauseAnimes([naruto, bleach]);
            downloads[0]?.finish({ status: 'cancelled' });
            downloads[1]?.finish({ status: 'cancelled' });
            await settleResults();
            expect(statuses(queue).map(([, status]) => {
                return status;
            })).toEqual(['paused', 'paused', 'paused']);

            queue.resumeAnimes([naruto]);

            expect(statuses(queue)).toEqual([['Naruto 1', 'running'], ['Naruto 2', 'running'], ['Bleach 5', 'paused']]);
            expect(downloads).toHaveLength(4);
            expect(downloads[2]?.options.episode).toBe('1');
            expect(downloads[2]?.options.downloadDir).toBe(downloads[0]?.options.downloadDir);
        });

        it('does nothing for the episodes that are running or waiting, for an unknown id and for no ids', () => {
            const { queue, downloads, naruto, bleach } = twoAnime();
            const before = statuses(queue);

            queue.resumeAnimes([naruto, bleach]);
            queue.resumeAnimes([9999]);
            queue.resumeAnimes([]);

            expect(statuses(queue)).toEqual(before);
            expect(downloads).toHaveLength(2);
        });

        it('starts an episode resumed in a held queue, and keeps the rest waiting', async () => {
            const { queue, downloads, naruto } = twoAnime();
            queue.pauseAll();
            downloads[0]?.finish({ status: 'cancelled' });
            downloads[1]?.finish({ status: 'cancelled' });
            await settleResults();

            queue.resumeAnimes([naruto]);

            expect(queue.isHeld()).toBe(true);
            expect(downloads.map((item) => {
                return item.options.episode;
            })).toEqual(['1', '2', '1', '2']);
            expect(statuses(queue)).toEqual([['Naruto 1', 'running'], ['Naruto 2', 'running'], ['Bleach 5', 'queued']]);
        });
    });

    describe('cancelAnimes', () => {
        it('cancels the episodes that are going on, the ones that wait and the ones that are paused, and leaves the other anime alone', async () => {
            const { queue, downloads, db, removeDirectory, naruto } = twoAnime();

            queue.cancelAnimes([naruto]);

            expect(downloads[0]?.cancel).toHaveBeenCalledTimes(1);
            expect(downloads[1]?.cancel).toHaveBeenCalledTimes(1);
            downloads[0]?.finish({ status: 'cancelled' });
            downloads[1]?.finish({ status: 'cancelled' });
            await settleResults();

            expect(statuses(queue)).toEqual([['Naruto 1', 'cancelled'], ['Naruto 2', 'cancelled'], ['Bleach 5', 'running']]);
            expect(db.getLibraryAnime(naruto)?.episodes.map((episode) => {
                return episode.status;
            })).toEqual(['cancelled', 'cancelled']);
            expect(removeDirectory.mock.calls.map((call) => {
                return call[0];
            })).toEqual([downloads[0]?.options.downloadDir, downloads[1]?.options.downloadDir]);
        });

        it('cancels on the spot the episodes that wait or are paused, deleting what they kept', async () => {
            const { queue, downloads, db, removeDirectory, bleach, naruto } = twoAnime();
            queue.pauseAnimes([naruto]);
            downloads[0]?.finish({ status: 'cancelled' });
            downloads[1]?.finish({ status: 'cancelled' });
            await settleResults();
            removeDirectory.mockClear();

            queue.cancelAnimes([naruto, bleach]);
            expect(downloads[2]?.cancel).toHaveBeenCalledTimes(1);
            downloads[2]?.finish({ status: 'cancelled' });
            await settleResults();

            expect(statuses(queue).map(([, status]) => {
                return status;
            })).toEqual(['cancelled', 'cancelled', 'cancelled']);
            expect(db.getLibraryAnime(naruto)?.episodes.map((episode) => {
                return episode.status;
            })).toEqual(['cancelled', 'cancelled']);
            expect(removeDirectory).toHaveBeenCalledWith(join(DOWNLOADS, DEFAULT_ANIME_FOLDER, 'Naruto', 'Episode 1'));
            expect(removeDirectory).toHaveBeenCalledWith(join(DOWNLOADS, DEFAULT_ANIME_FOLDER, 'Naruto', 'Episode 2'));
        });

        it('cancels every anime when all of them are given, and starts nothing after', async () => {
            const { queue, downloads, naruto, bleach } = twoAnime();

            queue.cancelAnimes([naruto, bleach]);
            downloads[0]?.finish({ status: 'cancelled' });
            downloads[1]?.finish({ status: 'cancelled' });
            await settleResults();

            expect(statuses(queue).map(([, status]) => {
                return status;
            })).toEqual(['cancelled', 'cancelled', 'cancelled']);
            expect(downloads).toHaveLength(2);
            expect(queue.pendingCount()).toBe(0);
        });

        it('keeps the episodes that were already cancelled, and does nothing for an unknown id or for no ids', async () => {
            const { queue, downloads, naruto } = twoAnime();
            queue.cancelAnimes([naruto]);
            downloads[0]?.finish({ status: 'cancelled' });
            downloads[1]?.finish({ status: 'cancelled' });
            await settleResults();
            const before = queue.list();

            queue.cancelAnimes([naruto]);
            queue.cancelAnimes([9999]);
            queue.cancelAnimes([]);

            expect(queue.list()).toEqual(before);
            expect(downloads[0]?.cancel).toHaveBeenCalledTimes(1);
        });
    });

    describe('an anime known by its id in the source', () => {
        const GONE: DownloadResult = { status: 'error', error: { code: 'NOT_MATCHED', raw: 'The anime is not in the list!' } };

        function known(results: AnimeSearchResult[]) {
            const search = vi.fn(async () => {
                return { status: 'done' as const, value: results };
            });
            const context = setup({}, {}, {}, { provider: 'miruro.cx', search });
            const anime = context.db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 2, sourceId: '20:old:20', sourceProvider: 'miruro.cx' });
            context.queue.downloadEpisodes(anime.id, ['1']);
            return { ...context, anime, search };
        }

        it('is downloaded by the id, with no search before', () => {
            const { downloads, search } = known([]);
            expect(downloads.map((download) => {
                return download.options;
            })).toMatchObject([{ query: 'naruto', index: 2, sourceId: '20:old:20' }]);
            expect(search).not.toHaveBeenCalled();
        });

        it('is looked up again when the id is gone, and downloaded with the new one', async () => {
            const { downloads, db, anime } = known([{ index: 1, title: 'Other', sourceId: '1:other:1' }, { index: 5, title: 'Naruto', sourceId: '20:new:20' }]);
            downloads[0]?.finish(GONE);
            await flushAudioCheck();
            expect(downloads[1]?.options).toMatchObject({ index: 5, sourceId: '20:new:20', episode: '1' });
            expect(db.getAnime(anime.id)).toMatchObject({ searchIndex: 5, sourceId: '20:new:20' });
        });

        it('downloads nothing when no result is surely it', async () => {
            const { downloads, db } = known([{ index: 2, title: 'Boruto', sourceId: '7:b:7' }]);
            downloads[0]?.finish(GONE);
            await flushAudioCheck();
            expect(downloads).toHaveLength(1);
            expect(db.getEpisode(1)).toMatchObject({ status: 'error', error: NOT_MATCHED_ERROR });
        });
    });

    describe('resolving an anime whose searchIndex was reset after a provider switch', () => {
        it('searches by query, updates searchIndex and source identity, and downloads the matched result', async () => {
            const search = vi.fn(async () => {
                return {
                    status: 'done' as const,
                    value: [
                        { index: 1, title: 'Other Anime', sourceId: '1:other:1' },
                        { index: 4, title: 'Naruto', sourceId: '20:miruro:20' }
                    ]
                };
            });
            const { queue, db, downloads } = setup(
                {},
                { [join(DOWNLOADS, DEFAULT_ANIME_FOLDER, 'Naruto', 'Episode 1', 'Naruto Episode 1.mp4')]: 100 },
                {},
                { provider: 'miruro.cx', search }
            );
            const anime = db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 2, sourceId: 'naruto-1', sourceProvider: 'hianime.at' });
            db.invalidateOtherProvider('miruro.cx');
            expect(db.getAnime(anime.id)?.searchIndex).toBe(0);

            queue.downloadEpisodes(anime.id, ['1']);
            await flushAudioCheck();

            expect(search).toHaveBeenCalledWith('naruto', MAX_SEARCH_RESULTS, expect.any(AbortSignal));
            expect(downloads).toHaveLength(1);
            expect(downloads[0]?.options.index).toBe(4);
            expect(db.getAnime(anime.id)).toMatchObject({ searchIndex: 4, sourceId: '20:miruro:20' });

            downloads[0]?.finish(doneAt(join(DOWNLOADS, DEFAULT_ANIME_FOLDER, 'Naruto', 'Episode 1', 'Naruto Episode 1.mp4')));
            await flushAudioCheck();
            expect(db.getEpisode(1)?.status).toBe('done');
        });

        it('fails with NOT_MATCHED when the anime cannot be matched on the new provider', async () => {
            const search = vi.fn(async () => {
                return {
                    status: 'done' as const,
                    value: [
                        { index: 1, title: 'Bleach', sourceId: '269:b:269' },
                        { index: 2, title: 'One Piece', sourceId: '21:op:21' }
                    ]
                };
            });
            const { queue, db, downloads } = setup({}, {}, {}, { provider: 'miruro.cx', search });
            const anime = db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 0 });

            queue.downloadEpisodes(anime.id, ['1']);
            await flushAudioCheck();

            expect(downloads).toHaveLength(0);
            expect(db.getEpisode(1)).toMatchObject({ status: 'error', error: NOT_MATCHED_ERROR });
        });

        it('propagates search errors, supports cancelling before or after search resolves, and persists provider even without sourceId', async () => {
            const failingSearch = vi.fn(async () => {
                return { status: 'error' as const, error: { code: 'NO_SOURCES' as const, raw: 'no sources' } };
            });
            const failed = setup({}, {}, {}, { provider: 'miruro.cx', search: failingSearch });
            const failedAnime = failed.db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 0 });
            failed.queue.downloadEpisodes(failedAnime.id, ['1']);
            await flushAudioCheck();
            expect(failed.db.getEpisode(1)).toMatchObject({ status: 'error', error: { code: 'NO_SOURCES', raw: 'no sources' } });

            let finishSearch: (result: AniRunResult<AnimeSearchResult[]>) => void = () => {
                return undefined;
            };
            const pendingSearch = vi.fn(() => {
                return new Promise<AniRunResult<AnimeSearchResult[]>>((resolve) => {
                    finishSearch = resolve;
                });
            });
            const cancelling = setup({}, {}, {}, { provider: 'miruro.cx', search: pendingSearch });
            const cancellingAnime = cancelling.db.upsertAnime({ title: 'Bleach', query: 'bleach', searchIndex: 0 });
            cancelling.queue.downloadEpisodes(cancellingAnime.id, ['1']);
            cancelling.queue.cancel(1);
            finishSearch({ status: 'done', value: [{ index: 1, title: 'Bleach', sourceId: '269:b:269' }] });
            await flushAudioCheck();
            expect(cancelling.downloads).toHaveLength(0);
            expect(cancelling.db.getEpisode(1)?.status).toBe('cancelled');

            const noIdSearch = vi.fn(async () => {
                return { status: 'done' as const, value: [{ index: 3, title: 'One Piece' }] };
            });
            const innerCancel = setup({}, {}, {}, { provider: 'miruro.cx', search: noIdSearch });
            const opAnime = innerCancel.db.upsertAnime({ title: 'One Piece', query: 'one piece', searchIndex: 0 });
            innerCancel.queue.downloadEpisodes(opAnime.id, ['1']);
            await flushAudioCheck();
            expect(innerCancel.downloads).toHaveLength(1);
            innerCancel.db.invalidateOtherProvider('miruro.cx');
            expect(innerCancel.db.getAnime(opAnime.id)?.searchIndex).toBe(3);

            innerCancel.queue.cancel(1);
            expect(innerCancel.downloads[0]?.cancel).toHaveBeenCalledTimes(1);
        });
    });
});

describe('AnimeDownloadQueue finding an old anime in a new source', () => {
    type Search = (query: string, atLeast: number, signal: AbortSignal) => Promise<AniRunResult<AnimeSearchResult[]>>;

    function migrated(search: Search, title = 'Naruto', maxConcurrent = 1) {
        const context = setup({ maxConcurrent }, {}, {}, { provider: 'miruro.cx', search });
        const anime = context.db.upsertAnime({ title, query: 'naruto', searchIndex: 2, sourceId: 'old-1', sourceProvider: 'hianime.at' });
        context.db.invalidateOtherProvider('miruro.cx');
        return { ...context, anime };
    }

    it('reads every page of the search, so an anime past the first one is found', async () => {
        const search = vi.fn<Search>(async (_query, atLeast) => {
            return { status: 'done', value: atLeast >= 40 ? [{ index: 1, title: 'Other' }, { index: 40, title: 'Naruto' }] : [{ index: 1, title: 'Other' }] };
        });
        const { queue, downloads, anime } = migrated(search);
        queue.downloadEpisodes(anime.id, ['1']);
        await flushAudioCheck();
        expect(search).toHaveBeenCalledWith('naruto', MAX_SEARCH_RESULTS, expect.any(AbortSignal));
        expect(downloads[0]?.options.index).toBe(40);
    });

    it('asks the user to search again, and downloads nothing, when the only result has another title', async () => {
        const { queue, downloads, db, anime } = migrated(async () => {
            return { status: 'done', value: [{ index: 1, title: 'Frieren', sourceId: '1:a:1' }] };
        }, 'Frieren Season 2');
        queue.downloadEpisodes(anime.id, ['5']);
        await flushAudioCheck();
        expect(downloads).toHaveLength(0);
        expect(db.getEpisode(1)).toMatchObject({ status: 'error', error: { code: 'NOT_MATCHED' } });
        expect(db.getAnime(anime.id)).toMatchObject({ searchIndex: 0, sourceId: 'old-1' });
    });

    it('asks the user to search again when the result found belongs to another anime of the library', async () => {
        const { queue, downloads, db, anime } = migrated(async () => {
            return { status: 'done', value: [{ index: 3, title: 'Naruto', sourceId: '20:a:20' }] };
        });
        db.upsertAnime({ title: 'Naruto again', query: 'naruto', searchIndex: 3, sourceId: '20:a:20', sourceProvider: 'miruro.cx' });
        queue.downloadEpisodes(anime.id, ['1']);
        await flushAudioCheck();
        expect(downloads).toHaveLength(0);
        expect(db.getEpisode(1)).toMatchObject({ status: 'error', error: { code: 'NOT_MATCHED' } });
        expect(db.getAnime(anime.id)?.searchIndex).toBe(0);
    });

    it.each(['cancel', 'pause'] as const)('ends the search at once on %s, and frees its place in the queue', async (action) => {
        const { queue, db, anime } = migrated((_query, _atLeast, signal) => {
            return new Promise((resolve) => {
                signal?.addEventListener('abort', () => {
                    resolve({ status: 'cancelled' });
                });
            });
        });
        queue.downloadEpisodes(anime.id, ['1']);
        expect(queue.hasRunsToEnd()).toBe(true);
        queue[action](1);
        await flushAudioCheck();
        expect(db.getEpisode(1)?.status).toBe(action === 'cancel' ? 'cancelled' : 'paused');
        expect(queue.hasRunsToEnd()).toBe(false);
    });

    it('fails the episode, and goes on with the next, when the search breaks', async () => {
        const { queue, db, anime } = migrated(() => {
            return Promise.reject(new Error('ENOSPC'));
        });
        queue.downloadEpisodes(anime.id, ['1']);
        for (let run = 0; run < ANIME_MAX_TRIES; run += 1) {
            await flushAudioCheck();
        }
        expect(db.getEpisode(1)).toMatchObject({ status: 'error', error: { code: 'UNKNOWN', raw: 'ENOSPC' } });
        expect(queue.hasRunsToEnd()).toBe(false);
    });
});

describe('AnimeDownloadQueue when what comes after a download fails', () => {
    it('keeps the episode as downloaded and starts the next one', async () => {
        const context = setup({ maxConcurrent: 1 }, { '/a/1.mp4': 10 }, {}, { provider: null }, {
            onEpisodeDownloaded: () => {
                throw new Error('EACCES');
            }
        });
        context.queue.enqueue({ ...REQUEST, episodes: ['1', '2'] });
        context.downloads[0]?.finish(doneAt('/a/1.mp4'));
        await flushAudioCheck();
        expect(context.db.getEpisode(1)?.status).toBe('done');
        expect(context.downloads).toHaveLength(2);
        expect(context.queue.list()).toMatchObject([{ episode: '2', status: 'running' }]);
    });
});

describe('AnimeDownloadQueue keeps the old video until its replacement is complete', () => {
    const FOLDER = join(DOWNLOADS, DEFAULT_ANIME_FOLDER, 'Naruto', 'Episode 1');
    const FILE = join(FOLDER, 'Naruto Episode 1.mp4');
    const STAGING = join(FOLDER, REPLACEMENT_FOLDER);
    const KEPT = { status: 'done', filePath: FILE, sizeBytes: 4096, noAudio: true };

    async function replacing() {
        const context = setup({ maxConcurrent: 1 }, { [FILE]: 4096 }, { directories: [join(DOWNLOADS, DEFAULT_ANIME_FOLDER, 'Naruto')] });
        context.queue.enqueue({ ...REQUEST, episodes: ['1'] });
        context.downloads[0]?.finish(doneAt(FILE));
        await settleResults();
        context.db.markAudioChecked(1, FILE, false);
        context.queue.redownload(1);
        return context;
    }

    it('downloads beside it, without touching it', async () => {
        const { downloads, removeFile, state, db } = await replacing();
        expect(downloads[1]?.options.downloadDir).toBe(STAGING);
        expect(removeFile).not.toHaveBeenCalled();
        expect(state.files[FILE]).toBe(4096);
        expect(db.getEpisode(1)?.status).toBe('downloading');
    });

    it.each(['NO_RESULTS', 'HELPER_MISSING', 'NO_SOURCES'] as const)('keeps it when the new download fails (%s), shows why, and can be tried again', async (code) => {
        const { queue, downloads, db, state, removeDirectory, removeFile } = await replacing();
        downloads[1]?.finish({ status: 'error', error: { code, raw: 'why' } });
        await settleResults();
        expect(removeFile).not.toHaveBeenCalled();
        expect(state.files[FILE]).toBe(4096);
        expect(db.getEpisode(1)).toMatchObject(KEPT);
        expect(removeDirectory.mock.calls).toEqual([[STAGING]]);
        expect(queue.list()).toMatchObject([{ status: 'error', error: { code, raw: 'why' } }]);
        queue.retry(1);
        expect(downloads).toHaveLength(3);
        expect(downloads[2]?.options.downloadDir).toBe(STAGING);
    });

    it('keeps it when the new download is cancelled while it runs', async () => {
        const { queue, downloads, db, state, removeDirectory } = await replacing();
        queue.cancel(1);
        expect(downloads[1]?.cancel).toHaveBeenCalledTimes(1);
        downloads[1]?.finish({ status: 'cancelled' });
        await settleResults();
        expect(state.files[FILE]).toBe(4096);
        expect(db.getEpisode(1)).toMatchObject(KEPT);
        expect(removeDirectory.mock.calls).toEqual([[STAGING]]);
    });

    it('goes on in the same place after a pause, and keeps the old video when it is cancelled while paused', async () => {
        const { queue, downloads, db, removeDirectory } = await replacing();
        queue.pause(1);
        downloads[1]?.finish({ status: 'cancelled' });
        await settleResults();
        expect(db.getEpisode(1)?.status).toBe('paused');
        queue.resume(1);
        expect(downloads[2]?.options.downloadDir).toBe(STAGING);
        queue.pause(1);
        downloads[2]?.finish({ status: 'cancelled' });
        await settleResults();
        queue.cancel(1);
        expect(db.getEpisode(1)).toMatchObject(KEPT);
        expect(removeDirectory.mock.calls).toEqual([[STAGING]]);
    });

    it('puts the new one in its place when it is complete', async () => {
        const { downloads, db, state, moveFiles, removeDirectory } = await replacing();
        const fresh = join(STAGING, 'Naruto Episode 1.mp4');
        state.files[fresh] = 8192;
        downloads[1]?.finish(doneAt(fresh));
        await settleResults();
        expect(moveFiles.mock.calls).toEqual([[STAGING, FOLDER]]);
        expect(removeDirectory.mock.calls).toEqual([[STAGING]]);
        expect(db.getEpisode(1)).toMatchObject({ status: 'done', filePath: FILE, sizeBytes: 8192, noAudio: false });
    });

    it('deletes the old video when the new one has another name', async () => {
        const { downloads, db, state, removeFile } = await replacing();
        const fresh = join(STAGING, 'NARUTO Episode 1.mp4');
        state.files[fresh] = 8192;
        downloads[1]?.finish(doneAt(fresh));
        await settleResults();
        expect(removeFile.mock.calls).toEqual([[FILE]]);
        expect(db.getEpisode(1)).toMatchObject({ status: 'done', filePath: join(FOLDER, 'NARUTO Episode 1.mp4') });
    });

    it.each(['cancelled', 'error', 'done'] as const)('never loses a video when its temporary folder cannot be deleted (%s), not even when it is cancelled again', async (end) => {
        const { queue, downloads, db, state, removeDirectory } = await replacing();
        removeDirectory.mockImplementation((path: string) => {
            if (path === STAGING) {
                throw new Error('EBUSY');
            }
        });
        const fresh = join(STAGING, 'Naruto Episode 1.mp4');
        state.files[fresh] = 8192;
        downloads[1]?.finish(end === 'done' ? doneAt(fresh) : end === 'error' ? { status: 'error', error: { code: 'NO_SOURCES', raw: 'why' } } : { status: 'cancelled' });
        await flushAudioCheck();
        queue.cancel(1);
        expect(queue.hasRunsToEnd()).toBe(false);
        expect(db.getEpisode(1)).toMatchObject({ status: 'done', filePath: FILE, sizeBytes: end === 'done' ? 8192 : 4096 });
        expect(removeDirectory.mock.calls.every(([path]) => {
            return path === STAGING;
        })).toBe(true);
    });

    it('does not delete the new video when the disk takes its name and the old one for the same file', async () => {
        const { downloads, db, state, removeFile, isSameFile } = await replacing();
        isSameFile.mockReturnValue(true);
        const fresh = join(STAGING, 'NARUTO Episode 1.mp4');
        state.files[fresh] = 8192;
        downloads[1]?.finish(doneAt(fresh));
        await settleResults();
        expect(isSameFile).toHaveBeenCalledWith(FILE, join(FOLDER, 'NARUTO Episode 1.mp4'));
        expect(removeFile).not.toHaveBeenCalled();
        expect(db.getEpisode(1)).toMatchObject({ status: 'done', filePath: join(FOLDER, 'NARUTO Episode 1.mp4') });
    });

    it('still knows the old video when the app dies in the middle', async () => {
        const { db } = await replacing();
        expect(db.getEpisode(1)).toMatchObject({ status: 'downloading', filePath: FILE });
        db.failInterrupted();
        expect(db.getEpisode(1)).toMatchObject(KEPT);
    });

    it('keeps the old video when the new one cannot be moved into its place', async () => {
        const { queue, downloads, db, state, moveFiles, removeFile } = await replacing();
        moveFiles.mockImplementation(() => {
            throw new Error('EBUSY');
        });
        const fresh = join(STAGING, 'Naruto Episode 1.mp4');
        state.files[fresh] = 8192;
        downloads[1]?.finish(doneAt(fresh));
        await settleResults();
        expect(removeFile).not.toHaveBeenCalled();
        expect(db.getEpisode(1)).toMatchObject(KEPT);
        expect(queue.list()).toMatchObject([{ status: 'error', error: { code: 'UNKNOWN', raw: 'EBUSY' } }]);
    });

    it.each([false, true])('keeps it when the app closes during the download (being paused: %s)', async (paused) => {
        const { queue, downloads, db, state } = await replacing();
        if (paused) {
            queue.pause(1);
        }
        const closing = queue.shutdown();
        downloads[1]?.finish({ status: 'cancelled' });
        await closing;
        await settleResults();
        expect(state.files[FILE]).toBe(4096);
        expect(db.getEpisode(1)).toMatchObject(KEPT);
    });

    it('stops the download when the episode is taken out of the library', async () => {
        const { queue, downloads, db, removeDirectory } = await replacing();
        queue.forget([1]);
        expect(downloads[1]?.cancel).toHaveBeenCalledTimes(1);
        expect(db.getEpisode(1)).toMatchObject(KEPT);
        downloads[1]?.finish({ status: 'cancelled' });
        await settleResults();
        expect(removeDirectory.mock.calls).toEqual([[STAGING]]);
    });
});

describe('AnimeDownloadQueue changes the server by itself', () => {
    const REFUSED: DownloadResult = { status: 'error', error: { code: 'NETWORK', raw: 'ERROR: HTTP Error 403: Forbidden' } };

    function started(episodes = ['1']) {
        const context = setup({ maxConcurrent: 1 });
        context.queue.enqueue({ ...REQUEST, episodes });
        const fail = async (server: string | null, percent = 0, result = REFUSED): Promise<void> => {
            const download = context.downloads.at(-1);
            if (server !== null) {
                download?.options.onServer?.(server);
            }
            if (percent > 0) {
                download?.options.onProgress?.({ percent, totalBytes: 100, speed: null, eta: null });
            }
            download?.finish(result);
            await flushAudioCheck();
        };
        const skipped = (): readonly string[] | undefined => {
            return context.downloads.at(-1)?.options.skipServers;
        };
        return { ...context, fail, skipped };
    }

    it('asks for another at once when one refuses, and goes through more than three', async () => {
        const { fail, skipped, downloads, db } = started();
        expect(skipped()).toEqual([]);
        await fail('1080p A');
        expect(skipped()).toEqual(['1080p A']);
        await fail('1080p B');
        await fail('1080p C');
        expect(skipped()).toEqual(['1080p A', '1080p B', '1080p C']);
        expect(downloads).toHaveLength(4);
        expect(db.getEpisode(1)?.status).toBe('downloading');
    });

    it('gives one more chance to a server that dropped halfway, so what was downloaded is used', async () => {
        const { fail, skipped } = started();
        await fail('1080p A', 40);
        expect(skipped()).toEqual([]);
        await fail('1080p A', 60);
        expect(skipped()).toEqual(['1080p A']);
        await fail('1080p B', 10);
        expect(skipped()).toEqual(['1080p A']);
    });

    it('stops with what went wrong after too many, and goes on with the next episode', async () => {
        const { fail, skipped, downloads, db } = started(['1', '2']);
        for (let server = 1; server <= MAX_SERVER_FAILURES; server += 1) {
            await fail(`1080p ${String(server)}`);
        }
        expect(db.getEpisode(1)).toMatchObject({ status: 'error', error: { code: 'NO_SERVERS', raw: 'ERROR: HTTP Error 403: Forbidden' } });
        expect(downloads.at(-1)?.options.episode).toBe('2');
        expect(skipped()).toEqual([]);
    });

    it('does not try again when the source has no server left', async () => {
        const { fail, downloads, db } = started();
        await fail('1080p A');
        await fail(null, 0, { status: 'error', error: { code: 'NO_SERVERS', raw: 'No server left!' } });
        expect(downloads).toHaveLength(2);
        expect(db.getEpisode(1)).toMatchObject({ status: 'error', error: { code: 'NO_SERVERS' } });
    });

    it('does not blame the server for a local permission problem and retries up to max tries', async () => {
        const raw = "ERROR: unable to open for writing: [Errno 13] Permission denied: 'x'";
        const { fail, skipped, downloads, db } = started();
        for (let run = 0; run < ANIME_MAX_TRIES; run += 1) {
            expect(skipped()).toEqual([]);
            await fail('1080p A', 0, { status: 'error', error: { code: 'NETWORK', raw } });
        }
        expect(downloads).toHaveLength(ANIME_MAX_TRIES);
        expect(db.getEpisode(1)).toMatchObject({ status: 'error', error: { raw } });
    });

    it('stops immediately without switching server or retrying when disk is full', async () => {
        const raw = 'ERROR: unable to write data: [Errno 28] No space left on device';
        const { fail, skipped, downloads, db } = started();
        expect(skipped()).toEqual([]);
        await fail('1080p A', 0, { status: 'error', error: { code: 'NETWORK', raw } });
        expect(downloads).toHaveLength(1);
        expect(db.getEpisode(1)).toMatchObject({ status: 'error', error: { raw } });
    });

    it('tries every server again when the user tries again', async () => {
        const { queue, fail, skipped } = started();
        await fail('1080p A');
        await fail(null, 0, { status: 'error', error: { code: 'NO_SERVERS', raw: 'No server left!' } });
        queue.retry(1);
        expect(skipped()).toEqual([]);
    });
});

describe('AnimeDownloadQueue does not press the source', () => {
    const TOO_MANY: DownloadResult = { status: 'error', error: { code: 'TOO_MANY_REQUESTS', raw: 'Too many requests (HTTP 429)' } };

    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    function paced(episodes: string[]) {
        const context = setup({}, {}, {}, { provider: null }, { startGapMs: 2000 });
        context.queue.enqueue({ ...REQUEST, episodes });
        return {
            ...context,
            started: () => {
                return context.downloads.map((download) => {
                    return download.options.episode;
                });
            }
        };
    }

    it('starts the three one after another, not together', async () => {
        const { started } = paced(['1', '2', '3', '4']);
        expect(started()).toEqual(['1']);
        await vi.advanceTimersByTimeAsync(1999);
        expect(started()).toEqual(['1']);
        await vi.advanceTimersByTimeAsync(1);
        expect(started()).toEqual(['1', '2']);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(started()).toEqual(['1', '2', '3']);
    });

    it('does not run through the queue when every episode fails at once', async () => {
        const { downloads, started } = paced(['1', '2', '3', '4', '5']);
        for (let run = 0; run < 3; run += 1) {
            downloads.at(-1)?.finish({ status: 'error', error: { code: 'NO_SOURCES', raw: 'Nothing.' } });
            await vi.advanceTimersByTimeAsync(0);
            expect(started()).toHaveLength(run + 1);
            await vi.advanceTimersByTimeAsync(2000);
            expect(started()).toHaveLength(run + 2);
        }
    });

    it('waits longer each time the source says there are too many requests, starting nothing meanwhile, and then goes on', async () => {
        const { downloads, started, db } = paced(['1', '2']);
        downloads[0]?.finish(TOO_MANY);
        await vi.advanceTimersByTimeAsync(TOO_MANY_WAIT_MS - 1);
        expect(started()).toEqual(['1']);
        expect(db.getEpisode(1)?.status).toBe('queued');
        await vi.advanceTimersByTimeAsync(1);
        expect(started()).toEqual(['1', '1']);
        downloads[1]?.finish(TOO_MANY);
        await vi.advanceTimersByTimeAsync(2 * TOO_MANY_WAIT_MS - 1);
        expect(started()).toEqual(['1', '1']);
        await vi.advanceTimersByTimeAsync(1);
        expect(started()).toEqual(['1', '1', '1']);
    });

    it('holds the queue, with the others still waiting, when the source goes on saying it', async () => {
        const { queue, downloads, db, heldChanges } = paced(['1', '2', '3']);
        for (let run = 0; run < ANIME_MAX_TRIES; run += 1) {
            downloads[run]?.finish(TOO_MANY);
            await vi.advanceTimersByTimeAsync(run === ANIME_MAX_TRIES - 1 ? 0 : (run + 1) * TOO_MANY_WAIT_MS);
        }
        expect(db.getEpisode(1)).toMatchObject({ status: 'error', error: { code: 'TOO_MANY_REQUESTS' } });
        expect(heldChanges).toEqual([true]);
        await vi.advanceTimersByTimeAsync(3_600_000);
        expect(downloads).toHaveLength(ANIME_MAX_TRIES);
        expect(queue.list().filter((job) => {
            return job.status === 'queued';
        })).toHaveLength(2);
    });

    it('starts nothing after the app closes', async () => {
        const { queue, downloads } = paced(['1', '2']);
        const closing = queue.shutdown();
        downloads[0]?.finish({ status: 'cancelled' });
        await closing;
        await vi.advanceTimersByTimeAsync(60_000);
        expect(downloads).toHaveLength(1);
    });
});

describe('AnimeDownloadQueue hourly auto-retry for new episodes', () => {
    const FINAL_ERROR = { status: 'error' as const, error: { code: 'INVALID_SELECTION' as const, raw: 'Invalid selection!' } };
    const BLOCKED_ERROR = { status: 'error' as const, error: { code: 'BLOCKED' as const, raw: 'Blocked by cloudflare.' } };

    function episodeIdOf(db: AnimeDb, animeId: number, number: string): number {
        const episode = db.getEpisodeByNumber(animeId, number);
        if (episode === null) {
            throw new Error(`Episode ${number} not found for anime ${animeId}`);
        }
        return episode.id;
    }

    function autoSetup(overrides: { maxConcurrent?: number; maxAttempts?: number; canAutoRetry?: () => boolean; db?: AnimeDb; files?: Record<string, number> } = {}) {
        const db = overrides.db ?? new AnimeDb(':memory:', () => {
            return Date.now();
        });
        const downloads: Download[] = [];
        const updates: AnimeJob[] = [];
        const files = { ...(overrides.files ?? {}) };
        const queue = new AnimeDownloadQueue({
            db,
            download: (options): AniDownloadHandle => {
                let finish: (result: DownloadResult) => void = () => {
                    return undefined;
                };
                const result = new Promise<DownloadResult>((resolve) => {
                    finish = resolve;
                });
                const cancel = vi.fn();
                downloads.push({ options, cancel, finish });
                return { result, cancel };
            },
            getSettings: () => {
                return DEFAULT_SETTINGS;
            },
            defaultDownloadDir: DOWNLOADS,
            maxConcurrent: overrides.maxConcurrent ?? 2,
            autoRetryMaxAttempts: overrides.maxAttempts,
            canAutoRetry: overrides.canAutoRetry,
            ensureDirectory: vi.fn(),
            fileSize: (path) => {
                return files[path] ?? null;
            },
            directoryExists: () => {
                return false;
            },
            onJobUpdate: (job) => {
                updates.push(job);
            },
            onLibraryChanged: vi.fn(),
            onLibraryEntryChanged: vi.fn()
        });
        return { db, queue, downloads, updates, files };
    }

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-10T18:00:00Z'));
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it.each(['NO_SOURCES', 'NO_SERVERS', 'EPISODE_NOT_RELEASED'] as const)('does not schedule hourly auto-retry when a new-episode download fails with %s', async (code) => {
        const { db, queue, downloads, updates } = autoSetup();
        const anime = db.upsertAnime({ title: 'Heavy Knight', query: 'heavy knight', searchIndex: 1 });
        queue.downloadEpisodes(anime.id, ['24']);
        const episodeId = episodeIdOf(db, anime.id, '24');
        const error = { code, raw: `Failure: ${code}` };

        downloads[0]?.finish({ status: 'error', error });
        await vi.advanceTimersByTimeAsync(0);

        expect(queue.list()).toEqual([
            {
                episodeId,
                animeId: anime.id,
                animeTitle: 'Heavy Knight',
                episode: '24',
                status: 'error',
                percent: 0,
                speed: '',
                eta: '',
                error,
                parts: null,
                postProcess: null,
                postProcessSteps: []
            }
        ]);
        expect(updates.at(-1)?.autoRetry).toBeUndefined();
        expect(db.getAutoRetry(episodeId)).toBeNull();

        await vi.advanceTimersByTimeAsync(ANIME_AUTO_RETRY_INTERVAL_MS * 2);
        expect(downloads).toHaveLength(1);
    });

    it('schedules hourly retries up to 24 attempts for failed new-episode downloads and stops after the 24th retry fails', async () => {
        const { db, queue, downloads } = autoSetup();
        const anime = db.upsertAnime({ title: 'Heavy Knight', query: 'heavy knight', searchIndex: 1 });
        queue.downloadEpisodes(anime.id, ['24']);
        const episodeId = episodeIdOf(db, anime.id, '24');

        const start = Date.now();
        downloads[0]?.finish(FINAL_ERROR);
        await vi.advanceTimersByTimeAsync(0);

        expect(queue.list()).toEqual([
            {
                episodeId,
                animeId: anime.id,
                animeTitle: 'Heavy Knight',
                episode: '24',
                status: 'error',
                percent: 0,
                speed: '',
                eta: '',
                error: FINAL_ERROR.error,
                parts: null,
                postProcess: null,
                postProcessSteps: [],
                autoRetry: { nextAt: start + ANIME_AUTO_RETRY_INTERVAL_MS, attempt: 1, max: ANIME_AUTO_RETRY_MAX_ATTEMPTS }
            }
        ]);
        expect(db.getAutoRetry(episodeId)).toEqual({ episodeId, attempts: 1, nextRetryAt: start + ANIME_AUTO_RETRY_INTERVAL_MS });

        for (let attempt = 1; attempt <= ANIME_AUTO_RETRY_MAX_ATTEMPTS; attempt += 1) {
            await vi.advanceTimersByTimeAsync(ANIME_AUTO_RETRY_INTERVAL_MS - 1);
            expect(downloads).toHaveLength(attempt);
            await vi.advanceTimersByTimeAsync(1);
            expect(downloads).toHaveLength(attempt + 1);
            expect(queue.list()[0]?.autoRetry).toBeUndefined();

            downloads[attempt]?.finish(FINAL_ERROR);
            await vi.advanceTimersByTimeAsync(0);

            if (attempt < ANIME_AUTO_RETRY_MAX_ATTEMPTS) {
                expect(queue.list()[0]?.autoRetry).toEqual({
                    nextAt: Date.now() + ANIME_AUTO_RETRY_INTERVAL_MS,
                    attempt: attempt + 1,
                    max: ANIME_AUTO_RETRY_MAX_ATTEMPTS
                });
            } else {
                expect(queue.list()[0]?.status).toBe('error');
                expect(queue.list()[0]?.autoRetry).toBeUndefined();
                expect(db.getAutoRetry(episodeId)).toBeNull();
            }
        }

        await vi.advanceTimersByTimeAsync(ANIME_AUTO_RETRY_INTERVAL_MS * 2);
        expect(downloads).toHaveLength(ANIME_AUTO_RETRY_MAX_ATTEMPTS + 1);
    });

    it('does not schedule hourly auto-retry for manual enqueue or downloadMissing', async () => {
        const { db, queue, downloads } = autoSetup();
        queue.enqueue({ title: 'Naruto', query: 'naruto', index: 1, episodes: ['1'] });
        const second = db.upsertAnime({ title: 'Bleach', query: 'bleach', searchIndex: 2 });
        db.registerEpisodes(second.id, ['1']);
        queue.downloadMissing([second.id]);

        downloads[0]?.finish(FINAL_ERROR);
        downloads[1]?.finish(FINAL_ERROR);
        await vi.advanceTimersByTimeAsync(0);

        expect(queue.list().every((job) => {
            return job.status === 'error' && job.autoRetry === undefined;
        })).toBe(true);
        await vi.advanceTimersByTimeAsync(ANIME_AUTO_RETRY_INTERVAL_MS * 2);
        expect(downloads).toHaveLength(2);
    });

    it('does not overwrite an active downloading episode or enable auto-retry for skipped episodes, and resets attempts when re-queued by downloadEpisodes', async () => {
        const { db, queue, downloads, files } = autoSetup({ maxConcurrent: 2 });
        const anime = db.upsertAnime({ title: 'Heavy Knight', query: 'heavy knight', searchIndex: 1 });
        const ep1 = db.ensureEpisode(anime.id, '1');
        files['/done/1.mp4'] = 1024;
        db.markDone(ep1.id, '/done/1.mp4', 1024);

        queue.enqueue({ title: 'Heavy Knight', query: 'heavy knight', index: 1, episodes: ['2'] });
        const ep2Id = episodeIdOf(db, anime.id, '2');
        expect(db.getEpisode(ep2Id)?.status).toBe('downloading');

        queue.downloadEpisodes(anime.id, ['1', '2', '3']);
        const ep3Id = episodeIdOf(db, anime.id, '3');
        expect(db.getEpisode(ep2Id)?.status).toBe('downloading');
        expect(db.getAutoRetry(ep1.id)).toBeNull();
        expect(db.getAutoRetry(ep2Id)).toBeNull();
        expect(db.getAutoRetry(ep3Id)).toEqual({ episodeId: ep3Id, attempts: 0, nextRetryAt: null });

        downloads[1]?.finish(FINAL_ERROR);
        await vi.advanceTimersByTimeAsync(0);
        expect(db.getAutoRetry(ep3Id)?.attempts).toBe(1);

        queue.downloadEpisodes(anime.id, ['3']);
        expect(db.getAutoRetry(ep3Id)).toEqual({ episodeId: ep3Id, attempts: 0, nextRetryAt: null });
    });

    it('clears pending retry timers and schedule when re-queued through enqueue or downloadMissing', async () => {
        const { db, queue, downloads } = autoSetup({ maxConcurrent: 2 });
        const anime = db.upsertAnime({ title: 'Heavy Knight', query: 'heavy knight', searchIndex: 1 });
        queue.downloadEpisodes(anime.id, ['24', '25']);
        const ep24 = episodeIdOf(db, anime.id, '24');
        const ep25 = episodeIdOf(db, anime.id, '25');

        downloads[0]?.finish(FINAL_ERROR);
        downloads[1]?.finish(FINAL_ERROR);
        await vi.advanceTimersByTimeAsync(0);
        expect(db.getAutoRetry(ep24)?.nextRetryAt).not.toBeNull();
        expect(db.getAutoRetry(ep25)?.nextRetryAt).not.toBeNull();

        queue.enqueue({ title: 'Heavy Knight', query: 'heavy knight', index: 1, episodes: ['24'] });
        queue.downloadMissing([anime.id]);
        expect(db.getAutoRetry(ep24)).toEqual({ episodeId: ep24, attempts: 1, nextRetryAt: null });
        expect(db.getAutoRetry(ep25)).toEqual({ episodeId: ep25, attempts: 1, nextRetryAt: null });

        await vi.advanceTimersByTimeAsync(ANIME_AUTO_RETRY_INTERVAL_MS * 2);
        expect(downloads).toHaveLength(4);
    });

    it('stops automatic retries when stopAutoRetry is called, skips spurious updates when absent, and cancels deferred retries', async () => {
        const { db, queue, downloads, updates } = autoSetup();
        const anime = db.upsertAnime({ title: 'Heavy Knight', query: 'heavy knight', searchIndex: 1 });
        queue.downloadEpisodes(anime.id, ['24']);
        const episodeId = episodeIdOf(db, anime.id, '24');

        const start = Date.now();
        downloads[0]?.finish(FINAL_ERROR);
        await vi.advanceTimersByTimeAsync(0);
        expect(queue.list()[0]?.autoRetry).toEqual({
            nextAt: start + ANIME_AUTO_RETRY_INTERVAL_MS,
            attempt: 1,
            max: ANIME_AUTO_RETRY_MAX_ATTEMPTS
        });

        queue.pauseAll();
        await vi.advanceTimersByTimeAsync(ANIME_AUTO_RETRY_INTERVAL_MS);
        expect(downloads).toHaveLength(1);

        queue.stopAutoRetry(episodeId);

        expect(queue.list()[0]).toMatchObject({ episodeId, status: 'error', error: FINAL_ERROR.error });
        expect(queue.list()[0]?.autoRetry).toBeUndefined();
        expect(updates.at(-1)?.autoRetry).toBeUndefined();
        expect(db.getAutoRetry(episodeId)).toBeNull();

        const beforeNoOp = updates.length;
        queue.stopAutoRetry(episodeId);
        queue.stopAutoRetry(999);
        expect(updates).toHaveLength(beforeNoOp);

        queue.resumeAll();
        await vi.advanceTimersByTimeAsync(ANIME_AUTO_RETRY_INTERVAL_MS * 2);
        expect(downloads).toHaveLength(1);
    });

    it('clears auto-retry when a retry succeeds, is cancelled while running or queued, or is forgotten', async () => {
        const { db, queue, downloads, files } = autoSetup({ maxConcurrent: 2 });
        const anime = db.upsertAnime({ title: 'Heavy Knight', query: 'heavy knight', searchIndex: 1 });
        queue.downloadEpisodes(anime.id, ['24', '25', '26', '27']);
        const ep24 = episodeIdOf(db, anime.id, '24');
        const ep25 = episodeIdOf(db, anime.id, '25');
        const ep26 = episodeIdOf(db, anime.id, '26');
        const ep27 = episodeIdOf(db, anime.id, '27');

        queue.cancel(ep27);
        expect(db.getAutoRetry(ep27)).toBeNull();

        downloads[0]?.finish(FINAL_ERROR);
        downloads[1]?.finish(FINAL_ERROR);
        await vi.advanceTimersByTimeAsync(0);
        downloads[2]?.finish(FINAL_ERROR);
        await vi.advanceTimersByTimeAsync(0);

        queue.forget([ep26]);
        expect(db.getAutoRetry(ep26)).toBeNull();

        files['/done/24.mp4'] = 1024;
        await vi.advanceTimersByTimeAsync(ANIME_AUTO_RETRY_INTERVAL_MS);
        expect(downloads).toHaveLength(5);

        downloads[3]?.finish(doneAt('/done/24.mp4'));
        queue.cancel(ep25);
        downloads[4]?.finish({ status: 'cancelled' });
        await vi.advanceTimersByTimeAsync(0);

        expect(db.getAutoRetry(ep24)).toBeNull();
        expect(db.getAutoRetry(ep25)).toBeNull();
        await vi.advanceTimersByTimeAsync(ANIME_AUTO_RETRY_INTERVAL_MS * 2);
        expect(downloads).toHaveLength(5);
    });

    it('cleans up stale done or cancelled episodes when a scheduled timer fires', async () => {
        const { db, queue, downloads } = autoSetup();
        const anime = db.upsertAnime({ title: 'Heavy Knight', query: 'heavy knight', searchIndex: 1 });
        queue.downloadEpisodes(anime.id, ['24']);
        const episodeId = episodeIdOf(db, anime.id, '24');

        downloads[0]?.finish(FINAL_ERROR);
        await vi.advanceTimersByTimeAsync(0);

        db.markDone(episodeId, '/done/24.mp4', 100);
        await vi.advanceTimersByTimeAsync(ANIME_AUTO_RETRY_INTERVAL_MS);

        expect(downloads).toHaveLength(1);
        expect(db.getAutoRetry(episodeId)).toBeNull();
    });

    it('keeps auto-retrying jobs during clearFinished while clearing regular failed jobs', async () => {
        const { db, queue, downloads } = autoSetup();
        queue.enqueue({ title: 'Naruto', query: 'naruto', index: 1, episodes: ['1'] });
        const second = db.upsertAnime({ title: 'Heavy Knight', query: 'heavy knight', searchIndex: 2 });
        queue.downloadEpisodes(second.id, ['24']);

        downloads[0]?.finish(FINAL_ERROR);
        downloads[1]?.finish(FINAL_ERROR);
        await vi.advanceTimersByTimeAsync(0);

        queue.clearFinished();

        expect(queue.list().map((job) => {
            return [job.animeTitle, job.episode, job.autoRetry !== undefined];
        })).toEqual([['Heavy Knight', '24', true]]);
    });

    it('runs manual retry immediately and preserves the remaining retry count if it fails again', async () => {
        const { db, queue, downloads } = autoSetup({ maxAttempts: 3 });
        const anime = db.upsertAnime({ title: 'Heavy Knight', query: 'heavy knight', searchIndex: 1 });
        queue.downloadEpisodes(anime.id, ['24']);
        const episodeId = episodeIdOf(db, anime.id, '24');

        downloads[0]?.finish(FINAL_ERROR);
        await vi.advanceTimersByTimeAsync(0);
        expect(queue.list()[0]?.autoRetry?.attempt).toBe(1);

        queue.retry(episodeId);
        expect(downloads).toHaveLength(2);
        expect(db.getAutoRetry(episodeId)).toEqual({ episodeId, attempts: 1, nextRetryAt: null });

        downloads[1]?.finish(FINAL_ERROR);
        await vi.advanceTimersByTimeAsync(0);
        expect(queue.list()[0]?.autoRetry?.attempt).toBe(2);
    });

    it('defers scheduled auto-retry while manually paused and runs it on resumeAll', async () => {
        const { db, queue, downloads } = autoSetup();
        const anime = db.upsertAnime({ title: 'Heavy Knight', query: 'heavy knight', searchIndex: 1 });
        queue.downloadEpisodes(anime.id, ['24']);

        downloads[0]?.finish(FINAL_ERROR);
        await vi.advanceTimersByTimeAsync(0);
        queue.pauseAll();

        await vi.advanceTimersByTimeAsync(ANIME_AUTO_RETRY_INTERVAL_MS);
        expect(downloads).toHaveLength(1);

        queue.resumeAll();
        expect(downloads).toHaveLength(2);
    });

    it('reschedules peer auto-retries when a held site-closed retry fails again, and unholds heldByFailure once a retry succeeds', async () => {
        const { db, queue, downloads, files } = autoSetup({ maxConcurrent: 1 });
        const anime = db.upsertAnime({ title: 'Heavy Knight', query: 'heavy knight', searchIndex: 1 });
        queue.downloadEpisodes(anime.id, ['24', '25']);
        const ep24 = episodeIdOf(db, anime.id, '24');
        const ep25 = episodeIdOf(db, anime.id, '25');

        downloads[0]?.finish(BLOCKED_ERROR);
        await vi.advanceTimersByTimeAsync(0);
        expect(queue.isHeld()).toBe(true);

        db.markFailed(ep25, 'error', BLOCKED_ERROR.error);
        const sameTime = Date.now() + ANIME_AUTO_RETRY_INTERVAL_MS;
        db.scheduleAutoRetry(ep25, 1, sameTime);
        queue.restore();
        queue.enqueue({ title: 'Naruto', query: 'naruto', index: 2, episodes: ['1'] });

        await vi.advanceTimersByTimeAsync(ANIME_AUTO_RETRY_INTERVAL_MS);
        expect(downloads).toHaveLength(2);
        expect(downloads[1]?.options.episode).toBe('24');

        downloads[1]?.finish(BLOCKED_ERROR);
        await vi.advanceTimersByTimeAsync(0);
        expect(queue.list().find((job) => {
            return job.episodeId === ep24;
        })?.autoRetry?.attempt).toBe(2);
        expect(queue.list().find((job) => {
            return job.episodeId === ep25;
        })?.status).toBe('queued');

        files['/done/24.mp4'] = 1024;
        await vi.advanceTimersByTimeAsync(ANIME_AUTO_RETRY_INTERVAL_MS);
        expect(downloads).toHaveLength(3);
        downloads[2]?.finish(doneAt('/done/24.mp4'));
        await vi.advanceTimersByTimeAsync(0);

        expect(queue.isHeld()).toBe(false);
        expect(downloads).toHaveLength(4);
    });

    it('reschedules queued peer auto-retries in startsWhileHeld when another scheduled auto-retry hits a site-closed error', async () => {
        const db = new AnimeDb(':memory:', () => {
            return Date.now();
        });
        const anime = db.upsertAnime({ title: 'Heavy Knight', query: 'heavy knight', searchIndex: 1 });
        const ep24 = db.ensureEpisode(anime.id, '24');
        const ep25 = db.ensureEpisode(anime.id, '25');
        const dueAt = Date.now() + ANIME_AUTO_RETRY_INTERVAL_MS;
        [ep24, ep25].forEach((episode) => {
            db.enableAutoRetry(episode.id);
            db.scheduleAutoRetry(episode.id, 1, dueAt);
            db.markFailed(episode.id, 'error', BLOCKED_ERROR.error);
        });

        const { queue, downloads } = autoSetup({ db, maxConcurrent: 1 });
        queue.restore();
        queue.enqueue({ title: 'Naruto', query: 'naruto', index: 2, episodes: ['1', '2'] });
        downloads[0]?.finish(BLOCKED_ERROR);
        await vi.advanceTimersByTimeAsync(0);
        expect(queue.isHeld()).toBe(true);

        await vi.advanceTimersByTimeAsync(ANIME_AUTO_RETRY_INTERVAL_MS);
        expect(downloads).toHaveLength(2);
        expect(downloads[1]?.options.episode).toBe('24');

        downloads[1]?.finish(BLOCKED_ERROR);
        await vi.advanceTimersByTimeAsync(0);

        expect(queue.list().find((job) => {
            return job.episodeId === ep24.id;
        })).toMatchObject({ status: 'error', autoRetry: { attempt: 2, max: ANIME_AUTO_RETRY_MAX_ATTEMPTS } });
        expect(queue.list().find((job) => {
            return job.episodeId === ep25.id;
        })).toMatchObject({ status: 'error', autoRetry: { attempt: 2, max: ANIME_AUTO_RETRY_MAX_ATTEMPTS } });
    });

    it('waits, updates nextAt on the job and retries once canAutoRetry allows it again', async () => {
        let allowed = false;
        const { db, queue, downloads, updates } = autoSetup({
            canAutoRetry: () => {
                return allowed;
            }
        });
        const anime = db.upsertAnime({ title: 'Heavy Knight', query: 'heavy knight', searchIndex: 1 });
        queue.downloadEpisodes(anime.id, ['24']);
        const episodeId = episodeIdOf(db, anime.id, '24');

        downloads[0]?.finish(FINAL_ERROR);
        await vi.advanceTimersByTimeAsync(0);

        await vi.advanceTimersByTimeAsync(ANIME_AUTO_RETRY_INTERVAL_MS);
        expect(downloads).toHaveLength(1);
        const expectedDelayedAt = Date.now() + AUTO_RETRY_BUSY_WAIT_MS;
        expect(db.getAutoRetry(episodeId)).toEqual({ episodeId, attempts: 1, nextRetryAt: expectedDelayedAt });
        expect(updates.at(-1)?.autoRetry).toEqual({ nextAt: expectedDelayedAt, attempt: 1, max: ANIME_AUTO_RETRY_MAX_ATTEMPTS });

        allowed = true;
        await vi.advanceTimersByTimeAsync(AUTO_RETRY_BUSY_WAIT_MS);
        expect(downloads).toHaveLength(2);
    });

    it('restores failed and gracefully shut-down auto-retry episodes, prunes stale or exhausted rows, is idempotent, and clears armed timers on shutdown', async () => {
        const db = new AnimeDb(':memory:', () => {
            return Date.now();
        });
        const firstRun = autoSetup({ db, maxAttempts: 24 });
        const anime = db.upsertAnime({ title: 'Heavy Knight', query: 'heavy knight', searchIndex: 1 });
        firstRun.queue.downloadEpisodes(anime.id, ['24', '25']);
        const ep24 = episodeIdOf(db, anime.id, '24');
        const ep25 = episodeIdOf(db, anime.id, '25');

        const doneEp = db.ensureEpisode(anime.id, '26');
        db.enableAutoRetry(doneEp.id);
        db.markDone(doneEp.id, '/done/26.mp4', 100);

        const exhaustedInterrupted = db.ensureEpisode(anime.id, '27');
        db.enableAutoRetry(exhaustedInterrupted.id);
        db.scheduleAutoRetry(exhaustedInterrupted.id, 24, Date.now());
        db.clearAutoRetrySchedule(exhaustedInterrupted.id);
        db.markFailed(exhaustedInterrupted.id, 'error', FINAL_ERROR.error);

        const overLimit = db.ensureEpisode(anime.id, '28');
        db.enableAutoRetry(overLimit.id);
        db.scheduleAutoRetry(overLimit.id, 25, Date.now() + 1000);
        db.markFailed(overLimit.id, 'error', FINAL_ERROR.error);

        firstRun.downloads[0]?.finish(FINAL_ERROR);
        await vi.advanceTimersByTimeAsync(0);
        const scheduledAt = firstRun.queue.list().find((job) => {
            return job.episodeId === ep24;
        })?.autoRetry?.nextAt;
        expect(scheduledAt).toBe(Date.now() + ANIME_AUTO_RETRY_INTERVAL_MS);

        const closingFirst = firstRun.queue.shutdown(5000);
        firstRun.downloads[1]?.finish({ status: 'cancelled' });
        await closingFirst;
        expect(db.getEpisode(ep25)?.status).toBe('downloading');

        await vi.advanceTimersByTimeAsync(ANIME_AUTO_RETRY_INTERVAL_MS * 2);
        expect(firstRun.downloads).toHaveLength(2);

        db.failInterrupted();
        const secondRun = autoSetup({ db, maxAttempts: 24 });
        secondRun.queue.restore();
        secondRun.queue.restore();

        expect(db.getAutoRetry(doneEp.id)).toBeNull();
        expect(db.getAutoRetry(exhaustedInterrupted.id)).toBeNull();
        expect(db.getAutoRetry(overLimit.id)).toBeNull();
        expect(secondRun.queue.list()).toEqual([
            {
                episodeId: ep24,
                animeId: anime.id,
                animeTitle: 'Heavy Knight',
                episode: '24',
                status: 'error',
                percent: 0,
                speed: '',
                eta: '',
                error: FINAL_ERROR.error,
                parts: null,
                postProcess: null,
                postProcessSteps: [],
                autoRetry: { nextAt: scheduledAt as number, attempt: 1, max: ANIME_AUTO_RETRY_MAX_ATTEMPTS }
            },
            {
                episodeId: ep25,
                animeId: anime.id,
                animeTitle: 'Heavy Knight',
                episode: '25',
                status: 'error',
                percent: 0,
                speed: '',
                eta: '',
                error: db.getEpisode(ep25)?.error ?? null,
                parts: null,
                postProcess: null,
                postProcessSteps: [],
                autoRetry: { nextAt: Date.now() + ANIME_AUTO_RETRY_INTERVAL_MS, attempt: 1, max: ANIME_AUTO_RETRY_MAX_ATTEMPTS }
            }
        ]);

        await vi.advanceTimersByTimeAsync(0);
        expect(secondRun.downloads.map((item) => {
            return item.options.episode;
        })).toEqual(['24']);

        const closingSecond = secondRun.queue.shutdown(5000);
        secondRun.downloads[0]?.finish({ status: 'cancelled' });
        await closingSecond;
        await vi.advanceTimersByTimeAsync(ANIME_AUTO_RETRY_INTERVAL_MS * 2);
        expect(secondRun.downloads).toHaveLength(1);
    });
});

describe('AnimeDownloadQueue automatic disk fallback', () => {
    it('switches proactively before starting download when ensureSpace selects a fallback volume', async () => {
        const db = new AnimeDb(':memory:', () => {
            return 1000;
        });
        const downloads: Download[] = [];
        const ensuredDirs: string[] = [];
        const ensureSpace = vi.fn(async () => {
            return { volumeId: 'disk-2', rootPath: '/mnt/disk-2' };
        });
        const queue = new AnimeDownloadQueue({
            db,
            platform: 'linux',
            defaultDownloadDir: '/mnt/disk-1',
            getSettings: () => {
                return { ...DEFAULT_SETTINGS, animeDownloadDir: '/mnt/disk-1' };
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
            ensureDirectory: (dir) => {
                ensuredDirs.push(dir);
            },
            directoryExists: () => {
                return false;
            },
            fileSize: () => {
                return 100;
            },
            onJobUpdate: vi.fn(),
            onLibraryChanged: vi.fn(),
            onLibraryEntryChanged: vi.fn(),
            download: (options) => {
                let finish: (result: DownloadResult) => void = () => {
                    return undefined;
                };
                const result = new Promise<DownloadResult>((resolve) => {
                    finish = resolve;
                });
                const cancel = vi.fn();
                downloads.push({ options, cancel, finish });
                return { result, cancel };
            }
        });

        queue.enqueue({ title: 'Frieren', query: 'frieren', index: 1, episodes: ['1'] });
        await settleResults();

        expect(ensureSpace).toHaveBeenCalledWith('/mnt/disk-1/Frieren/Episode 1', new Set());
        expect(downloads).toHaveLength(1);
        expect(downloads[0]?.options.downloadDir).toBe('/mnt/disk-2/Frieren/Episode 1');
        expect(ensuredDirs).toEqual(['/mnt/disk-2/Frieren/Episode 1']);
    });

    it('falls back reactively on ENOSPC, cleans up partial directory on full disk, ignores existing anime dir, and completes on disk 2', async () => {
        const db = new AnimeDb(':memory:', () => {
            return 1000;
        });
        const downloads: Download[] = [];
        const removedDirs: string[] = [];
        const anime = db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 1 });
        const ep1 = db.ensureEpisode(anime.id, '1');
        db.markDone(ep1.id, '/mnt/disk-1/Naruto/Episode 1/Naruto Episode 1.mp4', 100);
        const fallbackVolume = vi.fn(async () => {
            return { volumeId: 'disk-2', rootPath: '/mnt/disk-2' };
        });
        const queue = new AnimeDownloadQueue({
            db,
            platform: 'linux',
            defaultDownloadDir: '/mnt/disk-1',
            getSettings: () => {
                return { ...DEFAULT_SETTINGS, animeDownloadDir: '/mnt/disk-1' };
            },
            baseDirectory: () => {
                return '/mnt/disk-1';
            },
            volumeIdOfPath: (path) => {
                return path.startsWith('/mnt/disk-2') ? 'disk-2' : 'primary';
            },
            fallbackVolume,
            ensureDirectory: vi.fn(),
            removeDirectory: (dir) => {
                removedDirs.push(dir);
            },
            directoryExists: (dir) => {
                return dir === '/mnt/disk-1/Naruto';
            },
            fileSize: () => {
                return 200;
            },
            onJobUpdate: vi.fn(),
            onLibraryChanged: vi.fn(),
            onLibraryEntryChanged: vi.fn(),
            download: (options) => {
                let finish: (result: DownloadResult) => void = () => {
                    return undefined;
                };
                const result = new Promise<DownloadResult>((resolve) => {
                    finish = resolve;
                });
                const cancel = vi.fn();
                downloads.push({ options, cancel, finish });
                return { result, cancel };
            }
        });

        queue.enqueue({ title: 'Naruto', query: 'naruto', index: 1, episodes: ['2'] });
        expect(downloads[0]?.options.downloadDir).toBe('/mnt/disk-1/Naruto/Episode 2');

        downloads[0]?.finish({ status: 'error', error: { code: 'UNKNOWN', raw: 'write failed: No space left on device' } });
        await settleResults();

        expect(fallbackVolume).toHaveBeenCalledWith('/mnt/disk-1/Naruto/Episode 2', new Set(['primary']));
        expect(removedDirs).toEqual(['/mnt/disk-1/Naruto/Episode 2']);
        expect(downloads).toHaveLength(2);
        expect(downloads[1]?.options.downloadDir).toBe('/mnt/disk-2/Naruto/Episode 2');

        downloads[1]?.finish({ status: 'done', value: { filePath: '/mnt/disk-2/Naruto/Episode 2/Naruto Episode 2.mp4' } });
        await settleResults();
        const ep2 = db.getLibraryAnime(anime.id)?.episodes.find((ep) => {
            return ep.number === '2';
        });
        expect(ep2?.status).toBe('done');
        expect(ep2?.filePath).toBe('/mnt/disk-2/Naruto/Episode 2/Naruto Episode 2.mp4');
    });

    it('fails cleanly when no fallback volume is available and does not loop', async () => {
        const db = new AnimeDb(':memory:', () => {
            return 1000;
        });
        const downloads: Download[] = [];
        const fallbackVolume = vi.fn(async () => {
            return null;
        });
        const queue = new AnimeDownloadQueue({
            db,
            platform: 'linux',
            defaultDownloadDir: '/mnt/disk-1',
            getSettings: () => {
                return { ...DEFAULT_SETTINGS, animeDownloadDir: '/mnt/disk-1' };
            },
            baseDirectory: () => {
                return '/mnt/disk-1';
            },
            volumeIdOfPath: () => {
                return 'primary';
            },
            fallbackVolume,
            ensureDirectory: vi.fn(),
            directoryExists: () => {
                return false;
            },
            fileSize: () => {
                return 0;
            },
            onJobUpdate: vi.fn(),
            onLibraryChanged: vi.fn(),
            onLibraryEntryChanged: vi.fn(),
            download: (options) => {
                let finish: (result: DownloadResult) => void = () => {
                    return undefined;
                };
                const result = new Promise<DownloadResult>((resolve) => {
                    finish = resolve;
                });
                const cancel = vi.fn();
                downloads.push({ options, cancel, finish });
                return { result, cancel };
            }
        });

        queue.enqueue({ title: 'Full Test', query: 'full', index: 1, episodes: ['1'] });
        downloads[0]?.finish({ status: 'error', error: { code: 'UNKNOWN', raw: 'ENOSPC: no space left on device' } });
        await settleResults();

        expect(fallbackVolume).toHaveBeenCalledWith('/mnt/disk-1/Full Test/Episode 1', new Set(['primary']));
        expect(downloads).toHaveLength(1);
        expect(queue.list()[0]?.status).toBe('error');
        expect(queue.list()[0]?.error).toEqual({ code: 'UNKNOWN', raw: 'ENOSPC: no space left on device' });
    });

    it('falls back on EDQUOT and Windows disk-full messages without looping through servers', async () => {
        for (const message of ['sh: write error: Disk quota exceeded', 'There is not enough space on the disk.']) {
            const db = new AnimeDb(':memory:', () => {
                return 1000;
            });
            const downloads: Download[] = [];
            const fallbackVolume = vi.fn(async () => {
                return { volumeId: 'disk-2', rootPath: '/mnt/disk-2' };
            });
            const queue = new AnimeDownloadQueue({
                db,
                platform: 'linux',
                defaultDownloadDir: '/mnt/disk-1',
                getSettings: () => {
                    return { ...DEFAULT_SETTINGS, animeDownloadDir: '/mnt/disk-1' };
                },
                baseDirectory: () => {
                    return '/mnt/disk-1';
                },
                volumeIdOfPath: (path) => {
                    return path.startsWith('/mnt/disk-2') ? 'disk-2' : 'primary';
                },
                fallbackVolume,
                ensureDirectory: vi.fn(),
                directoryExists: () => {
                    return false;
                },
                fileSize: () => {
                    return 100;
                },
                onJobUpdate: vi.fn(),
                onLibraryChanged: vi.fn(),
                onLibraryEntryChanged: vi.fn(),
                download: (options) => {
                    let finish: (result: DownloadResult) => void = () => {
                        return undefined;
                    };
                    const result = new Promise<DownloadResult>((resolve) => {
                        finish = resolve;
                    });
                    const cancel = vi.fn();
                    downloads.push({ options, cancel, finish });
                    return { result, cancel };
                }
            });

            queue.enqueue({ title: 'Quota Show', query: 'quota', index: 1, episodes: ['1'] });
            downloads[0]?.options.onServer?.('s1');
            downloads[0]?.finish({ status: 'error', error: { code: 'UNKNOWN', raw: message } });
            await settleResults();

            expect(fallbackVolume).toHaveBeenCalledTimes(1);
            expect(downloads[1]?.options.downloadDir).toBe('/mnt/disk-2/Quota Show/Episode 1');
            expect(downloads[1]?.options.skipServers).toEqual([]);
        }
    });

    it('awaits in-flight ensureSpace during shutdown and never deletes directory on preflight cancel', async () => {
        const db = new AnimeDb(':memory:', () => {
            return 1000;
        });
        const removedDirs: string[] = [];
        let resolved = false;
        let resolveSpace: (choice: { volumeId: string; rootPath: string } | null) => void = () => {
            return undefined;
        };
        const queue = new AnimeDownloadQueue({
            db,
            platform: 'linux',
            defaultDownloadDir: '/mnt/disk-1',
            getSettings: () => {
                return { ...DEFAULT_SETTINGS, animeDownloadDir: '/mnt/disk-1' };
            },
            baseDirectory: () => {
                return '/mnt/disk-1';
            },
            ensureSpace: () => {
                return new Promise((resolve) => {
                    resolveSpace = (choice) => {
                        resolved = true;
                        resolve(choice);
                    };
                });
            },
            ensureDirectory: vi.fn(),
            removeDirectory: (dir) => {
                removedDirs.push(dir);
            },
            directoryExists: () => {
                return false;
            },
            fileSize: () => {
                return 0;
            },
            onJobUpdate: vi.fn(),
            onLibraryChanged: vi.fn(),
            onLibraryEntryChanged: vi.fn(),
            download: vi.fn()
        });

        queue.enqueue({ title: 'Shutdown Test', query: 'shutdown', index: 1, episodes: ['1'] });
        const shuttingDown = queue.shutdown(5000);
        await settleResults();
        expect(resolved).toBe(false);

        resolveSpace({ volumeId: 'disk-2', rootPath: '/mnt/disk-2' });
        await shuttingDown;
        expect(resolved).toBe(true);
        expect(removedDirs).toEqual([]);
    });

    it('removes old video on disk 1 and clears pendingReplacements when replacement falls back to disk 2', async () => {
        const db = new AnimeDb(':memory:', () => {
            return 1000;
        });
        const downloads: Download[] = [];
        const removedFiles: string[] = [];
        const anime = db.upsertAnime({ title: 'Silent', query: 'silent', searchIndex: 1 });
        const ep = db.ensureEpisode(anime.id, '1');
        const oldPath = '/mnt/disk-1/Silent/Episode 1/Silent Episode 1.mp4';
        db.markDone(ep.id, oldPath, 100);
        db.markAudioChecked(ep.id, oldPath, false);
        const queue = new AnimeDownloadQueue({
            db,
            platform: 'linux',
            defaultDownloadDir: '/mnt/disk-1',
            getSettings: () => {
                return { ...DEFAULT_SETTINGS, animeDownloadDir: '/mnt/disk-1' };
            },
            baseDirectory: () => {
                return '/mnt/disk-1';
            },
            volumeIdOfPath: (path) => {
                return path.startsWith('/mnt/disk-2') ? 'disk-2' : 'primary';
            },
            fallbackVolume: async () => {
                return { volumeId: 'disk-2', rootPath: '/mnt/disk-2' };
            },
            ensureDirectory: vi.fn(),
            removeDirectory: vi.fn(),
            removeFile: (file) => {
                removedFiles.push(file);
            },
            directoryExists: (dir) => {
                return dir === '/mnt/disk-1/Silent';
            },
            fileSize: () => {
                return 250;
            },
            onJobUpdate: vi.fn(),
            onLibraryChanged: vi.fn(),
            onLibraryEntryChanged: vi.fn(),
            download: (options) => {
                let finish: (result: DownloadResult) => void = () => {
                    return undefined;
                };
                const result = new Promise<DownloadResult>((resolve) => {
                    finish = resolve;
                });
                const cancel = vi.fn();
                downloads.push({ options, cancel, finish });
                return { result, cancel };
            }
        });

        queue.redownload(ep.id);
        downloads[0]?.finish({ status: 'error', error: { code: 'UNKNOWN', raw: 'No space left on device' } });
        await settleResults();
        const newPath = '/mnt/disk-2/Silent/Episode 1/Silent Episode 1.mp4';
        expect(downloads[1]?.options.downloadDir).toBe('/mnt/disk-2/Silent/Episode 1');

        downloads[1]?.finish({ status: 'done', value: { filePath: newPath } });
        await settleResults();
        expect(removedFiles).toEqual([oldPath]);
        expect(db.getEpisode(ep.id)?.filePath).toBe(newPath);
    });

    it('clears the fallback volume directory when cancelling a paused episode that fell back to disk 2', async () => {
        const db = new AnimeDb(':memory:', () => {
            return 1000;
        });
        const downloads: Download[] = [];
        const removedDirs: string[] = [];
        const anime = db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 1 });
        const ep1 = db.ensureEpisode(anime.id, '1');
        db.markDone(ep1.id, '/mnt/disk-1/Naruto/Episode 1/Naruto Episode 1.mp4', 100);
        const queue = new AnimeDownloadQueue({
            db,
            platform: 'linux',
            defaultDownloadDir: '/mnt/disk-1',
            getSettings: () => {
                return { ...DEFAULT_SETTINGS, animeDownloadDir: '/mnt/disk-1' };
            },
            baseDirectory: () => {
                return '/mnt/disk-1';
            },
            volumeIdOfPath: (path) => {
                return path.startsWith('/mnt/disk-2') ? 'disk-2' : 'primary';
            },
            fallbackVolume: async () => {
                return { volumeId: 'disk-2', rootPath: '/mnt/disk-2' };
            },
            ensureDirectory: vi.fn(),
            removeDirectory: (dir) => {
                removedDirs.push(dir);
            },
            directoryExists: (dir) => {
                return dir === '/mnt/disk-1/Naruto';
            },
            fileSize: () => {
                return 0;
            },
            onJobUpdate: vi.fn(),
            onLibraryChanged: vi.fn(),
            onLibraryEntryChanged: vi.fn(),
            download: (options) => {
                let finish: (result: DownloadResult) => void = () => {
                    return undefined;
                };
                const result = new Promise<DownloadResult>((resolve) => {
                    finish = resolve;
                });
                const cancel = vi.fn();
                downloads.push({ options, cancel, finish });
                return { result, cancel };
            }
        });

        const enqueued = queue.enqueue({ title: 'Naruto', query: 'naruto', index: 1, episodes: ['2'] });
        const ep2Id = enqueued!.episodes.find((ep) => {
            return ep.number === '2';
        })!.id;
        downloads[0]?.finish({ status: 'error', error: { code: 'UNKNOWN', raw: 'No space left on device' } });
        await settleResults();
        removedDirs.length = 0;

        queue.pause(ep2Id);
        downloads[1]?.finish({ status: 'cancelled' });
        await settleResults();

        queue.cancel(ep2Id);
        expect(removedDirs).toEqual(['/mnt/disk-2/Naruto/Episode 2']);
    });

    it('does not start download if cancelled during ensureSpace preflight', async () => {
        const db = new AnimeDb(':memory:', () => {
            return 1000;
        });
        const downloads: Download[] = [];
        let resolveSpace: (choice: { volumeId: string; rootPath: string } | null) => void = () => {
            return undefined;
        };
        const queue = new AnimeDownloadQueue({
            db,
            platform: 'linux',
            defaultDownloadDir: '/mnt/disk-1',
            getSettings: () => {
                return { ...DEFAULT_SETTINGS, animeDownloadDir: '/mnt/disk-1' };
            },
            baseDirectory: () => {
                return '/mnt/disk-1';
            },
            ensureSpace: () => {
                return new Promise((resolve) => {
                    resolveSpace = resolve;
                });
            },
            ensureDirectory: vi.fn(),
            directoryExists: () => {
                return false;
            },
            fileSize: () => {
                return 0;
            },
            onJobUpdate: vi.fn(),
            onLibraryChanged: vi.fn(),
            onLibraryEntryChanged: vi.fn(),
            download: (options) => {
                let finish: (result: DownloadResult) => void = () => {
                    return undefined;
                };
                const result = new Promise<DownloadResult>((resolve) => {
                    finish = resolve;
                });
                const cancel = vi.fn();
                downloads.push({ options, cancel, finish });
                return { result, cancel };
            }
        });

        const anime = queue.enqueue({ title: 'Cancel Preflight', query: 'cancel', index: 1, episodes: ['1'] });
        const episodeId = anime!.episodes[0]!.id;
        queue.cancel(episodeId);
        resolveSpace({ volumeId: 'disk-2', rootPath: '/mnt/disk-2' });
        await settleResults();

        expect(downloads).toHaveLength(0);
        expect(queue.list()[0]?.status).toBe('cancelled');
    });

    it('blocks download before starting and notifies storage full when checkSpace fails with no fallback', async () => {
        const db = new AnimeDb(':memory:', () => {
            return 1000;
        });
        const downloads: Download[] = [];
        const ensureDirectory = vi.fn();
        const notifyStorageFull = vi.fn();
        const queue = new AnimeDownloadQueue({
            db,
            platform: 'linux',
            defaultDownloadDir: '/mnt/disk-1',
            getSettings: () => {
                return { ...DEFAULT_SETTINGS, animeDownloadDir: '/mnt/disk-1' };
            },
            baseDirectory: () => {
                return '/mnt/disk-1';
            },
            checkSpace: async () => {
                return {
                    ok: false,
                    volumeId: 'primary',
                    volumeLabel: 'Primary Library',
                    freeBytes: 10 * 1024 * 1024,
                    requiredBytes: 100 * 1024 * 1024
                };
            },
            notifyStorageFull,
            ensureDirectory,
            directoryExists: () => {
                return false;
            },
            fileSize: () => {
                return 0;
            },
            onJobUpdate: vi.fn(),
            onLibraryChanged: vi.fn(),
            onLibraryEntryChanged: vi.fn(),
            download: (options) => {
                let finish: (result: DownloadResult) => void = () => {
                    return undefined;
                };
                const result = new Promise<DownloadResult>((resolve) => {
                    finish = resolve;
                });
                const cancel = vi.fn();
                downloads.push({ options, cancel, finish });
                return { result, cancel };
            }
        });

        queue.enqueue({ title: 'Full Disk Show', query: 'full', index: 1, episodes: ['1'] });
        await settleResults();

        expect(ensureDirectory).not.toHaveBeenCalled();
        expect(downloads).toHaveLength(0);
        expect(notifyStorageFull).toHaveBeenCalledWith('/mnt/disk-1/Full Disk Show/Episode 1', {
            volumeId: 'primary',
            volumeLabel: 'Primary Library',
            freeBytes: 10 * 1024 * 1024,
            requiredBytes: 100 * 1024 * 1024
        });
        expect(queue.list()[0]?.status).toBe('error');
        expect(queue.list()[0]?.error?.raw).toContain('Insufficient disk space on "Primary Library"');
        expect(db.getAutoRetry(queue.list()[0]!.episodeId)).toBeNull();
    });

    it('does not notify storage full when cancelled during checkSpace returning ok false', async () => {
        const db = new AnimeDb(':memory:', () => {
            return 1000;
        });
        const notifyStorageFull = vi.fn();
        let resolveSpace: (value: { ok: false; volumeId: string; volumeLabel: string; freeBytes: number; requiredBytes: number }) => void = () => {
            return undefined;
        };
        const queue = new AnimeDownloadQueue({
            db,
            platform: 'linux',
            defaultDownloadDir: '/mnt/disk-1',
            getSettings: () => {
                return { ...DEFAULT_SETTINGS, animeDownloadDir: '/mnt/disk-1' };
            },
            baseDirectory: () => {
                return '/mnt/disk-1';
            },
            checkSpace: () => {
                return new Promise((resolve) => {
                    resolveSpace = resolve;
                });
            },
            notifyStorageFull,
            ensureDirectory: vi.fn(),
            directoryExists: () => {
                return false;
            },
            fileSize: () => {
                return 0;
            },
            onJobUpdate: vi.fn(),
            onLibraryChanged: vi.fn(),
            onLibraryEntryChanged: vi.fn(),
            download: vi.fn()
        });

        const anime = queue.enqueue({ title: 'Cancel Full', query: 'cf', index: 1, episodes: ['1'] });
        queue.cancel(anime!.episodes[0]!.id);
        resolveSpace({
            ok: false,
            volumeId: 'primary',
            volumeLabel: 'Primary Library',
            freeBytes: 1,
            requiredBytes: 100 * 1024 * 1024
        });
        await settleResults();

        expect(notifyStorageFull).not.toHaveBeenCalled();
        expect(queue.list()[0]?.status).toBe('cancelled');
    });

    it('notifies storage full on mid-download ENOSPC even when fallbackVolume is undefined', async () => {
        const db = new AnimeDb(':memory:', () => {
            return 1000;
        });
        const downloads: Download[] = [];
        const notifyStorageFull = vi.fn();
        const queue = new AnimeDownloadQueue({
            db,
            platform: 'linux',
            defaultDownloadDir: '/mnt/disk-1',
            getSettings: () => {
                return { ...DEFAULT_SETTINGS, animeDownloadDir: '/mnt/disk-1' };
            },
            baseDirectory: () => {
                return '/mnt/disk-1';
            },
            notifyStorageFull,
            ensureDirectory: vi.fn(),
            directoryExists: () => {
                return false;
            },
            fileSize: () => {
                return 0;
            },
            onJobUpdate: vi.fn(),
            onLibraryChanged: vi.fn(),
            onLibraryEntryChanged: vi.fn(),
            download: (options) => {
                let finish: (result: DownloadResult) => void = () => {
                    return undefined;
                };
                const result = new Promise<DownloadResult>((resolve) => {
                    finish = resolve;
                });
                const cancel = vi.fn();
                downloads.push({ options, cancel, finish });
                return { result, cancel };
            }
        });

        queue.enqueue({ title: 'No Fallback Mid', query: 'nfm', index: 1, episodes: ['1'] });
        downloads[0]?.finish({ status: 'error', error: { code: 'UNKNOWN', raw: 'ENOSPC: no space left on device' } });
        await settleResults();

        expect(downloads).toHaveLength(1);
        expect(notifyStorageFull).toHaveBeenCalledWith('/mnt/disk-1/No Fallback Mid/Episode 1');
        expect(db.getAutoRetry(queue.list()[0]!.episodeId)).toBeNull();
    });

    it('notifies storage full without retrying when reactive fallback finds no other disk', async () => {
        const db = new AnimeDb(':memory:', () => {
            return 1000;
        });
        const downloads: Download[] = [];
        const notifyStorageFull = vi.fn();
        const queue = new AnimeDownloadQueue({
            db,
            platform: 'linux',
            defaultDownloadDir: '/mnt/disk-1',
            getSettings: () => {
                return { ...DEFAULT_SETTINGS, animeDownloadDir: '/mnt/disk-1' };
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
            directoryExists: () => {
                return false;
            },
            fileSize: () => {
                return 0;
            },
            onJobUpdate: vi.fn(),
            onLibraryChanged: vi.fn(),
            onLibraryEntryChanged: vi.fn(),
            download: (options) => {
                let finish: (result: DownloadResult) => void = () => {
                    return undefined;
                };
                const result = new Promise<DownloadResult>((resolve) => {
                    finish = resolve;
                });
                const cancel = vi.fn();
                downloads.push({ options, cancel, finish });
                return { result, cancel };
            }
        });

        queue.enqueue({ title: 'Midway Full', query: 'mid', index: 1, episodes: ['1'] });
        downloads[0]?.finish({ status: 'error', error: { code: 'UNKNOWN', raw: 'ENOSPC: no space left on device' } });
        await settleResults();

        expect(downloads).toHaveLength(1);
        expect(notifyStorageFull).toHaveBeenCalledWith('/mnt/disk-1/Midway Full/Episode 1');
        expect(queue.list()[0]?.status).toBe('error');
    });

    it('emits queued episodes in a single onJobsUpdate batch for downloadMissing', () => {
        const db = new AnimeDb(':memory:');
        const onJobUpdate = vi.fn();
        const onJobsUpdate = vi.fn();
        const onLibraryChanged = vi.fn();
        const queue = new AnimeDownloadQueue({
            db,
            getSettings: () => {
                return DEFAULT_SETTINGS;
            },
            defaultDownloadDir: '/downloads',
            ensureDirectory: vi.fn(),
            directoryExists: () => {
                return false;
            },
            fileSize: () => {
                return null;
            },
            onJobUpdate,
            onJobsUpdate,
            onLibraryChanged,
            onLibraryEntryChanged: vi.fn(),
            maxConcurrent: 0,
            download: () => {
                return {
                    result: new Promise(() => {
                        return undefined;
                    }),
                    cancel: vi.fn()
                };
            }
        });
        const added = queue.addToLibrary({
            title: 'Batched',
            query: 'batched',
            index: 1,
            episodes: ['1', '2', '3'],
            series: null,
            season: null,
            seasonName: null
        });
        if (!added.ok) {
            throw new Error('Expected addToLibrary to succeed');
        }
        onJobsUpdate.mockClear();
        onJobUpdate.mockClear();
        onLibraryChanged.mockClear();

        queue.downloadMissing([added.anime.id]);
        expect(onJobsUpdate).toHaveBeenCalledTimes(1);
        expect(onJobsUpdate.mock.calls[0]?.[0].map((job: AnimeJob) => {
            return { episodeId: job.episodeId, animeId: job.animeId, episode: job.episode, status: job.status };
        })).toEqual([
            { episodeId: added.anime.episodes[0]!.id, animeId: added.anime.id, episode: '1', status: 'queued' },
            { episodeId: added.anime.episodes[1]!.id, animeId: added.anime.id, episode: '2', status: 'queued' },
            { episodeId: added.anime.episodes[2]!.id, animeId: added.anime.id, episode: '3', status: 'queued' }
        ]);
        expect(onJobUpdate).not.toHaveBeenCalled();
        expect(onLibraryChanged).toHaveBeenCalledTimes(1);

        onJobsUpdate.mockClear();
        queue.downloadMissing([added.anime.id]);
        expect(onJobsUpdate).not.toHaveBeenCalled();

        queue.pauseAnimes([added.anime.id]);
        expect(onJobsUpdate).toHaveBeenCalledTimes(1);
        expect(onJobsUpdate.mock.calls[0]?.[0].map((job: AnimeJob) => {
            return { episode: job.episode, status: job.status };
        })).toEqual([
            { episode: '1', status: 'paused' },
            { episode: '2', status: 'paused' },
            { episode: '3', status: 'paused' }
        ]);

        onJobsUpdate.mockClear();
        queue.enqueue({ title: 'Second', query: 'second', index: 1, episodes: ['1', '2'] });
        expect(onJobsUpdate).toHaveBeenCalledTimes(1);
        expect(onJobsUpdate.mock.calls[0]?.[0].map((job: AnimeJob) => {
            return { animeTitle: job.animeTitle, episode: job.episode, status: job.status };
        })).toEqual([
            { animeTitle: 'Second', episode: '1', status: 'queued' },
            { animeTitle: 'Second', episode: '2', status: 'queued' }
        ]);
    });
});
