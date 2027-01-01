import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MAX_SEARCH_RESULTS, type AniRunResult, type AnimeAddResponse, type AnimeAudioCheckResponse, type AnimeRepairResponse, type AnimeCheckResponse, type AnimeCheckState, type AnimeImportResponse, type AnimeMigrationResponse, type AnimeScheduleResponse, type AnimeSearchListing, type AnimeSubtitleCheckResponse, type AnimeSubtitleDeleteResponse, type AnimeSubtitleImportResponse, type AnimeSubtitleTrack, type LibraryAnime, type SubtitleEstimateResponse, type SubtitleGenerateEstimateResponse, type SubtitleGenerateResponse, type SubtitleGenerateSetupResponse, type SubtitleJobs, type SubtitleTranslatableResponse, type SubtitleTranslateResponse } from '@shared/anime';
import type { ResolvedStream } from '@main/services/aniStream';
import { IPC } from '@shared/constants';
import { asSourceId, MAX_EPISODES_PER_REQUEST, MAX_SCHEDULE_SPAN_SECONDS, MAX_TEXT_LENGTH, parseDownloadRequest, parseHistoryRequest, parseProgress, parseScheduleRequest, registerAnimeHandlers, type AnimeHandlerDependencies } from '@main/ipc/registerAnimeHandlers';
import type { IpcMainLike } from '@main/ipc/registerHandlers';
import { AnimeDb } from '@main/services/animeDb';
import { cleanTempDirs, makeTempDir } from '../../helpers/tempDir';

afterEach(() => {
    cleanTempDirs();
});

type Handler = (event: unknown, ...args: unknown[]) => unknown;

function makeIpc(): { ipcMain: IpcMainLike; call: (channel: string, ...args: unknown[]) => unknown; channels: () => string[] } {
    const handlers = new Map<string, Handler>();
    return {
        ipcMain: {
            handle: (channel, listener) => {
                handlers.set(channel, listener);
            }
        },
        call: (channel, ...args) => {
            const handler = handlers.get(channel);
            if (!handler) {
                throw new Error(`No handler for ${channel}`);
            }
            return handler({}, ...args);
        },
        channels: () => {
            return [...handlers.keys()].sort();
        }
    };
}

const SUBTITLE_JOBS: SubtitleJobs = {
    translations: [{ episodeId: 4, language: 'Spanish', status: 'running', done: 3, total: 10, reason: null }],
    generations: [{ episodeId: 7, language: 'Korean', status: 'queued', done: 0, total: 0, reason: null }]
};

const ANIME_CHANNELS = [
    IPC.animeAddToLibrary,
    IPC.animeCancel,
    IPC.animeCheckAudio,
    IPC.animeCheckNew,
    IPC.animeCheckState,
    IPC.animeClearFinished,
    IPC.animePauseAll,
    IPC.animeResumeAll,
    IPC.animeQueueHeld,
    IPC.animePauseAnimes,
    IPC.animeResumeAnimes,
    IPC.animeCancelAnimes,
    IPC.animeCover,
    IPC.animePause,
    IPC.animeResume,
    IPC.animeDownload,
    IPC.animeDownloadMissing,
    IPC.animeEpisodes,
    IPC.animeHistoryClear,
    IPC.animeHistoryList,
    IPC.animeHistoryRecord,
    IPC.animeHistoryRemove,
    IPC.animeImportLibrary,
    IPC.animeJobs,
    IPC.animeLibrary,
    IPC.animeLibraryEntry,
    IPC.animeMigrateFolder,
    IPC.animeOpenFolder,
    IPC.animeOpenSeriesFolder,
    IPC.animeProgress,
    IPC.animeRemoveAnime,
    IPC.animeRemoveEpisode,
    IPC.animeRenameSeries,
    IPC.animeRepairEpisodes,
    IPC.animeRedownload,
    IPC.animeRedownloadMany,
    IPC.animeRetry,
    IPC.animeStopAutoRetry,
    IPC.animeSchedule,
    IPC.animeSearch,
    IPC.animeSetAiring,
    IPC.animeSetSeries,
    IPC.animeStatus,
    IPC.animeStreamClose,
    IPC.animeStreamOpen,
    IPC.animeSubtitleGenerate,
    IPC.animeSubtitleGenerateCancel,
    IPC.animeSubtitleGenerateMany,
    IPC.animeSubtitleGeneratable,
    IPC.animeSubtitleGenerateSetup,
    IPC.animeSubtitleGenerateResume,
    IPC.animeSubtitleGenerateRetry,
    IPC.animeSubtitleGenerateDismiss,
    IPC.animeSubtitleJobs,
    IPC.animeSubtitleGenerateEstimate,
    IPC.animeSubtitleImport,
    IPC.animeSubtitleDelete,
    IPC.animeSubtitleTranslate,
    IPC.animeSubtitleTranslateCancel,
    IPC.animeSubtitleTranslateEstimate,
    IPC.animeSubtitleTranslateMany,
    IPC.animeSubtitleTranslatable,
    IPC.animeSubtitles,
    IPC.animeSubtitlesCheck,
    IPC.animeUpdates,
    IPC.animeUpdatesClear
].sort();

function setup(available = true, platform: NodeJS.Platform = 'linux') {
    const ipc = makeIpc();
    const db = new AnimeDb(':memory:', () => {
        return 5;
    });
    const search = vi.fn<(query: string, atLeast: number) => Promise<AniRunResult<AnimeSearchListing>>>(async () => {
        return { status: 'done', value: { results: [{ index: 1, title: 'Naruto' }], hasNextPage: false, limited: false } };
    });
    const episodes = vi.fn(async (): Promise<AniRunResult<string[]>> => {
        return { status: 'done', value: ['1', '2'] };
    });
    const schedule = {
        list: vi.fn(async (): Promise<AnimeScheduleResponse> => {
            return { ok: true, entries: [] };
        })
    };
    const updates = {
        checkNow: vi.fn(async (): Promise<AnimeCheckResponse> => {
            return { ok: true, count: 0, titles: [], failed: 0, skipped: 0 };
        }),
        checkAnime: vi.fn(async (): Promise<AnimeCheckResponse> => {
            return { ok: true, count: 0, titles: [], failed: 0, skipped: 0 };
        }),
        state: vi.fn((): AnimeCheckState => {
            return { running: false, origin: null, done: 0, total: 0, current: null };
        })
    };
    const covers = {
        find: vi.fn(async (): Promise<string | null> => {
            return 'https://s4.anilist.co/cover.jpg';
        })
    };
    const aniCliInfo = { found: true, path: '/data/tools/anicli/abc/ani-cli', version: '5.1.4', source: 'installed' as const };
    const resolveStream = vi.fn(async (): Promise<AniRunResult<ResolvedStream>> => {
        return { status: 'done', value: { url: 'https://cdn.example/master.m3u8', subtitleUrl: null, referer: 'https://embed.example/', subtitles: [] } };
    });
    const streams = {
        create: vi.fn(() => {
            return { sessionId: 's1', url: 'pullwave-stream://p/s1/abc', subtitleUrl: null };
        }),
        close: vi.fn()
    };
    const queue = {
        enqueue: vi.fn((request: { title: string }): LibraryAnime | null => {
            const anime = db.upsertAnime({ title: request.title, query: 'naruto', searchIndex: 1 });
            return db.getLibraryAnime(anime.id);
        }),
        addToLibrary: vi.fn((request: { title: string; query: string; index: number; episodes: string[]; series: string | null; season: number | null; seasonName: string | null }): AnimeAddResponse => {
            const anime = db.upsertAnime({ title: request.title, query: request.query, searchIndex: request.index });
            db.registerEpisodes(anime.id, request.episodes);
            return { ok: true, anime: db.getLibraryAnime(anime.id) as LibraryAnime };
        }),
        downloadMissing: vi.fn(),
        list: vi.fn(() => {
            return [];
        }),
        pendingCount: vi.fn(() => {
            return 0;
        }),
        cancel: vi.fn(),
        retry: vi.fn(),
        stopAutoRetry: vi.fn(),
        redownload: vi.fn(),
        redownloadEpisodes: vi.fn(),
        pause: vi.fn(),
        resume: vi.fn(),
        clearFinished: vi.fn(),
        isHeld: vi.fn(() => {
            return true;
        }),
        pauseAll: vi.fn(),
        resumeAll: vi.fn(),
        pauseAnimes: vi.fn(),
        resumeAnimes: vi.fn(),
        cancelAnimes: vi.fn(),
        forget: vi.fn()
    };
    const removeFiles = vi.fn();
    const removeFolders = vi.fn();
    const removeEmptyFolders = vi.fn();
    const openFolder = vi.fn();
    const refreshMetadata = vi.fn();
    const importLibrary = vi.fn(async (): Promise<AnimeImportResponse> => {
        return { ok: false, reason: 'cancelled' };
    });
    const migrateFolder = vi.fn(async (): Promise<AnimeMigrationResponse> => {
        return { ok: false, reason: 'cancelled' };
    });
    const checkAudio = vi.fn(async (): Promise<AnimeAudioCheckResponse> => {
        return { ok: true, checked: 0, withoutAudio: 0, unreadable: 0, unreadableIds: [], missing: 0 };
    });
    const repairEpisodes = vi.fn<(episodeIds: number[]) => Promise<AnimeRepairResponse>>(async () => {
        return { ok: true, repaired: 0, failed: 0, skipped: 0 };
    });
    const missing = new Set<string>();
    const onLibraryChanged = vi.fn();
    const subtitles = {
        list: vi.fn((): AnimeSubtitleTrack[] => {
            return [{ id: 'subtitle-Japanese', label: 'Japanese', kind: 'source' }];
        }),
        import: vi.fn(async (): Promise<AnimeSubtitleImportResponse> => {
            return { ok: false, reason: 'cancelled' };
        }),
        deleteTranslated: vi.fn((): AnimeSubtitleDeleteResponse => {
            return { ok: true, tracks: [] };
        }),
        check: vi.fn(async (): Promise<AnimeSubtitleCheckResponse> => {
            return { ok: true, added: [], tracks: [] };
        }),
        translate: vi.fn(async (): Promise<SubtitleTranslateResponse> => {
            return { ok: false, reason: 'no-token' };
        }),
        translatable: vi.fn((episodeIds: readonly number[]): SubtitleTranslatableResponse => {
            return {
                language: 'Spanish',
                episodeIds: episodeIds.filter((episodeId) => {
                    return episodeId !== 5;
                })
            };
        }),
        estimate: vi.fn(async (): Promise<SubtitleEstimateResponse> => {
            return { ok: true, cues: 3, batches: 1, approxTokens: 200 };
        }),
        cancelTranslation: vi.fn(),
        generate: vi.fn(async (): Promise<SubtitleGenerateResponse> => {
            return { ok: false, reason: 'no-token' };
        }),
        estimateGeneration: vi.fn(async (): Promise<SubtitleGenerateEstimateResponse> => {
            return { ok: true, seconds: 1440, parts: 3, approxBytes: 5_760_000 };
        }),
        cancelGeneration: vi.fn(),
        generatable: vi.fn((episodeIds: readonly number[]): number[] => {
            return episodeIds.filter((episodeId) => {
                return episodeId !== 5;
            });
        }),
        generationSetup: vi.fn(async (): Promise<SubtitleGenerateSetupResponse> => {
            return { ok: true };
        }),
        resumeGeneration: vi.fn(),
        forgetGenerations: vi.fn(),
        retryGeneration: vi.fn((): Promise<SubtitleGenerateResponse> | null => {
            return null;
        }),
        dismissGeneration: vi.fn(),
        jobs: vi.fn((): SubtitleJobs => {
            return SUBTITLE_JOBS;
        })
    };
    const deps = {
        service: { isAvailable: vi.fn(() => { return available; }), info: vi.fn(() => { return aniCliInfo; }), searchListing: search, episodes, resolveStream },
        schedule,
        covers,
        updates,
        streams,
        queue,
        db,
        removeFiles,
        removeFolders,
        removeEmptyFolders,
        openFolder,
        refreshMetadata,
        importLibrary,
        checkAudio,
        repairEpisodes,
        migrateFolder,
        fileExists: (path: string) => {
            return !missing.has(path);
        },
        baseDirectory: () => {
            return '/lib';
        },
        platform,
        onLibraryChanged,
        subtitles
    } as unknown as AnimeHandlerDependencies;
    registerAnimeHandlers(ipc.ipcMain, deps);
    return { ...ipc, db, search, episodes, resolveStream, schedule, covers, updates, aniCliInfo, streams, queue, removeFiles, removeFolders, removeEmptyFolders, openFolder, refreshMetadata, importLibrary, checkAudio, repairEpisodes, migrateFolder, missing, onLibraryChanged, subtitles, deps };
}

describe('registerAnimeHandlers', () => {
    it('registers every channel of the section', () => {
        expect(setup().channels()).toEqual(ANIME_CHANNELS);
    });

    it('reports whether ani-cli is in place and which one is used', () => {
        const info = { found: true, path: '/data/tools/anicli/abc/ani-cli', version: '5.1.4', source: 'installed' };
        expect(setup(true).call(IPC.animeStatus)).toEqual({ supported: true, available: true, aniCli: info });
        expect(setup(false).call(IPC.animeStatus)).toEqual({ supported: true, available: false, aniCli: info });
    });

    describe('search', () => {
        it('cleans the query and returns the results with whether the source has more, asking for the first ones', async () => {
            const { call, search } = setup();
            expect(await call(IPC.animeSearch, ' -d naruto &')).toEqual({ ok: true, results: [{ index: 1, title: 'Naruto' }], hasNextPage: false, limited: false });
            expect(search).toHaveBeenCalledTimes(1);
            expect(search).toHaveBeenCalledWith('d naruto', 1);
        });

        it('asks for the results after the ones the screen already has, and tells that the source has more', async () => {
            const { call, search } = setup();
            search.mockResolvedValueOnce({ status: 'done', value: { results: [{ index: 29, title: 'Last' }, { index: 30, title: 'Next' }], hasNextPage: true, limited: false } });
            expect(await call(IPC.animeSearch, 'naruto', 29)).toEqual({ ok: true, results: [{ index: 29, title: 'Last' }, { index: 30, title: 'Next' }], hasNextPage: true, limited: false });
            expect(search).toHaveBeenCalledWith('naruto', 30);
        });

        it('passes on that the list reached the most results it lists', async () => {
            const { call, search } = setup();
            search.mockResolvedValueOnce({ status: 'done', value: { results: [{ index: MAX_SEARCH_RESULTS, title: 'Edge' }], hasNextPage: false, limited: true } });
            expect(await call(IPC.animeSearch, 'a', MAX_SEARCH_RESULTS - 1)).toEqual({ ok: true, results: [{ index: MAX_SEARCH_RESULTS, title: 'Edge' }], hasNextPage: false, limited: true });
            expect(search).toHaveBeenCalledWith('a', MAX_SEARCH_RESULTS);
        });

        it('cuts a very long query', async () => {
            const { call, search } = setup();
            await call(IPC.animeSearch, 'a'.repeat(MAX_TEXT_LENGTH + 50));
            expect(search).toHaveBeenCalledWith('a'.repeat(MAX_TEXT_LENGTH), 1);
        });

        it('refuses an empty query or a bad count of results already listed without searching', async () => {
            const { call, search } = setup();
            const refusal = { ok: false, error: { code: 'INVALID_SELECTION', raw: 'The search is empty or the number of results already listed is invalid.' } };
            expect(await call(IPC.animeSearch, '  &&& ')).toEqual(refusal);
            expect(await call(IPC.animeSearch, 42)).toEqual(refusal);
            expect(await call(IPC.animeSearch, 'naruto', -1)).toEqual(refusal);
            expect(await call(IPC.animeSearch, 'naruto', 1.5)).toEqual(refusal);
            expect(await call(IPC.animeSearch, 'naruto', '30')).toEqual(refusal);
            expect(await call(IPC.animeSearch, 'naruto', MAX_SEARCH_RESULTS + 1)).toEqual(refusal);
            expect(search).not.toHaveBeenCalled();
        });

        it('accepts none listed yet, as the first search does, and the most that can be listed', async () => {
            const { call, search } = setup();
            await call(IPC.animeSearch, 'naruto', 0);
            await call(IPC.animeSearch, 'naruto', MAX_SEARCH_RESULTS);
            expect(search.mock.calls).toEqual([
                ['naruto', 1],
                ['naruto', MAX_SEARCH_RESULTS + 1]
            ]);
        });

        it('passes on an error', async () => {
            const { call, search } = setup();
            search.mockResolvedValueOnce({ status: 'error', error: { code: 'NO_RESULTS', raw: 'No results found!' } });
            expect(await call(IPC.animeSearch, 'zzz')).toEqual({ ok: false, error: { code: 'NO_RESULTS', raw: 'No results found!' } });
        });

        it('reports a cancelled search as an error', async () => {
            const { call, search } = setup();
            search.mockResolvedValueOnce({ status: 'cancelled' });
            expect(await call(IPC.animeSearch, 'zzz')).toEqual({ ok: false, error: { code: 'UNKNOWN', raw: 'The search was cancelled.' } });
        });
    });

    describe('episodes', () => {
        it('asks by the id of the source, and leaves out one that is not an id', async () => {
            const { call, episodes } = setup();
            await call(IPC.animeEpisodes, 'naruto', 2, '20:miruro:20');
            await call(IPC.animeEpisodes, 'naruto', 2, 'a b\n');
            expect(episodes.mock.calls).toEqual([['naruto', 2, '20:miruro:20'], ['naruto', 2, undefined]]);
        });

        it('returns the episodes of the chosen result', async () => {
            const { call, episodes } = setup();
            expect(await call(IPC.animeEpisodes, 'naruto', 2)).toEqual({ ok: true, episodes: ['1', '2'] });
            expect(episodes).toHaveBeenCalledWith('naruto', 2, undefined);
        });

        it('refuses a bad query or position without asking ani-cli', async () => {
            const { call, episodes } = setup();
            const refusal = { ok: false, error: { code: 'INVALID_SELECTION', raw: 'The search or the position is invalid.' } };
            expect(await call(IPC.animeEpisodes, '', 1)).toEqual(refusal);
            expect(await call(IPC.animeEpisodes, 'naruto', 0)).toEqual(refusal);
            expect(await call(IPC.animeEpisodes, 'naruto', '1')).toEqual(refusal);
            expect(episodes).not.toHaveBeenCalled();
        });

        it('passes on an error and a cancellation', async () => {
            const { call, episodes } = setup();
            episodes.mockResolvedValueOnce({ status: 'error', error: { code: 'BLOCKED', raw: 'Blocked by cloudflare.' } });
            expect(await call(IPC.animeEpisodes, 'naruto', 1)).toEqual({ ok: false, error: { code: 'BLOCKED', raw: 'Blocked by cloudflare.' } });
            episodes.mockResolvedValueOnce({ status: 'cancelled' });
            expect(await call(IPC.animeEpisodes, 'naruto', 1)).toEqual({ ok: false, error: { code: 'UNKNOWN', raw: 'The search was cancelled.' } });
        });
    });

    describe('download', () => {
        it('queues the episodes and returns the anime', () => {
            const { call, queue } = setup();
            const response = call(IPC.animeDownload, { title: ' Naruto ', query: '-U naruto', index: 2, episodes: ['1', '2', '2'] });

            expect(queue.enqueue).toHaveBeenCalledWith({ title: 'Naruto', query: 'U naruto', index: 2, episodes: ['1', '2'] });
            expect(response).toMatchObject({ ok: true, anime: { title: 'Naruto', episodes: [] } });
        });

        it('queues the episodes under a series and a season', () => {
            const { call, queue } = setup();
            call(IPC.animeDownload, { title: 'Frieren 2', query: 'frieren', index: 2, episodes: ['1'], series: '  Frieren  ', season: 2 });
            expect(queue.enqueue).toHaveBeenCalledWith({ title: 'Frieren 2', query: 'frieren', index: 2, episodes: ['1'], series: 'Frieren', season: 2 });
        });

        it('queues the episodes with the name the anime is shown with in its series', () => {
            const { call, queue } = setup();
            call(IPC.animeDownload, { title: 'Bleach 4', query: 'bleach', index: 4, episodes: ['1'], series: 'Bleach', season: 4, seasonName: '  The   Conflict ' });
            call(IPC.animeDownload, { title: 'Bleach 5', query: 'bleach', index: 5, episodes: ['1'], series: 'Bleach', season: 5, seasonName: '   ' });
            call(IPC.animeDownload, { title: 'Bleach 6', query: 'bleach', index: 6, episodes: ['1'], series: 'Bleach', season: 6, seasonName: null });
            expect(queue.enqueue.mock.calls.map((call) => { return (call[0] as { seasonName?: string | null }).seasonName; })).toEqual(['The Conflict', null, null]);
        });

        it('refuses a name that is too long or is not text, without queueing anything', () => {
            const { call, queue } = setup();
            const base = { title: 'Naruto', query: 'naruto', index: 1, episodes: ['1'], series: 'Naruto', season: 1 };
            expect(call(IPC.animeDownload, { ...base, seasonName: 'a'.repeat(61) })).toEqual({ ok: false, message: 'The series, the order or the name is invalid.' });
            expect(queue.enqueue).not.toHaveBeenCalled();
        });

        it('allows queueing an anime at a taken order when shifting stays within MAX_SEASON, and refuses overflow', () => {
            const { call, db, queue } = setup();
            db.setSeries(db.upsertAnime({ title: 'Frieren', query: 'frieren', searchIndex: 1 }).id, 'Frieren', 2);
            const request = { title: 'Frieren 2', query: 'frieren', index: 2, episodes: ['1'], series: 'frieren', season: 2 };
            queue.enqueue.mockReturnValueOnce({
                id: 2,
                title: 'Frieren 2',
                query: 'frieren',
                searchIndex: 2,
                sourceId: null,
                createdAt: 1,
                series: 'Frieren',
                season: 2,
                seasonName: null,
                airing: { status: null, override: null, complete: false },
                episodes: []
            });
            expect(call(IPC.animeDownload, request)).toMatchObject({ ok: true, anime: { title: 'Frieren 2', series: 'Frieren', season: 2 } });
            expect(queue.enqueue).toHaveBeenCalledTimes(1);
            expect(queue.enqueue).toHaveBeenCalledWith(request);

            db.setSeries(db.upsertAnime({ title: 'Frieren 99', query: 'frieren', searchIndex: 3 }).id, 'Frieren', 99);
            expect(call(IPC.animeDownload, request)).toEqual({
                ok: false,
                message: 'Order 2 of "frieren" cannot be used because shifting existing orders would exceed 99.'
            });
            expect(queue.enqueue).toHaveBeenCalledTimes(1);
        });

        it('accepts the season the anime already has even when another anime in the series is at 99', () => {
            const { call, db, queue } = setup();
            db.setSeries(db.upsertAnime({ title: 'Frieren 2', query: 'frieren', searchIndex: 2 }).id, 'Frieren', 2);
            db.setSeries(db.upsertAnime({ title: 'Frieren 99', query: 'frieren', searchIndex: 3 }).id, 'Frieren', 99);
            const request = { title: 'Frieren 2', query: 'frieren', index: 2, episodes: ['1'], series: 'Frieren', season: 2 };
            queue.enqueue.mockReturnValueOnce({
                id: 1,
                title: 'Frieren 2',
                query: 'frieren',
                searchIndex: 2,
                sourceId: null,
                createdAt: 1,
                series: 'Frieren',
                season: 2,
                seasonName: null,
                airing: { status: null, override: null, complete: false },
                episodes: []
            });
            expect(call(IPC.animeDownload, request)).toMatchObject({ ok: true, anime: { title: 'Frieren 2', season: 2 } });
            expect(queue.enqueue).toHaveBeenCalledWith(request);
        });

        it('refuses an invalid series or season without queueing anything', () => {
            const { call, queue } = setup();
            const base = { title: 'Naruto', query: 'naruto', index: 1, episodes: ['1'] };
            const message = { ok: false, message: 'The series, the order or the name is invalid.' };
            expect(call(IPC.animeDownload, { ...base, series: 'Naruto' })).toEqual(message);
            expect(call(IPC.animeDownload, { ...base, season: 2 })).toEqual(message);
            expect(call(IPC.animeDownload, { ...base, series: 'a'.repeat(101), season: 2 })).toEqual(message);
            expect(call(IPC.animeDownload, { ...base, series: 'Naruto', season: 0 })).toEqual(message);
            expect(call(IPC.animeDownload, { ...base, series: 'Naruto', season: '2' })).toEqual(message);
            expect(call(IPC.animeDownload, { ...base, series: 4, season: 2 })).toEqual(message);
            expect(queue.enqueue).not.toHaveBeenCalled();
        });

        it('treats an empty series with no season as none', () => {
            const { call, queue } = setup();
            call(IPC.animeDownload, { title: 'Naruto', query: 'naruto', index: 1, episodes: ['1'], series: '', season: null });
            expect(queue.enqueue).toHaveBeenCalledWith({ title: 'Naruto', query: 'naruto', index: 1, episodes: ['1'] });
        });

        it('refuses an invalid request without queueing anything', () => {
            const { call, queue } = setup();
            expect(call(IPC.animeDownload, { title: '', query: 'x', index: 1, episodes: ['1'] })).toEqual({ ok: false, message: 'The anime name is missing.' });
            expect(call(IPC.animeDownload, null)).toEqual({ ok: false, message: 'The anime name is missing.' });
            expect(queue.enqueue).not.toHaveBeenCalled();
        });

        it('says so when the library could not return the anime', () => {
            const { call, queue } = setup();
            queue.enqueue.mockReturnValueOnce(null);
            expect(call(IPC.animeDownload, { title: 'Naruto', query: 'naruto', index: 1, episodes: ['1'] })).toEqual({
                ok: false,
                message: 'The anime could not be saved.'
            });
        });
    });

    it('lists the library and the jobs', () => {
        const { call, db, queue } = setup();
        const anime = db.upsertAnime({ title: 'Bleach', query: 'bleach', searchIndex: 1 });
        db.ensureEpisode(anime.id, '1');
        expect(call(IPC.animeLibrary)).toEqual(db.list());
        expect((call(IPC.animeLibrary) as LibraryAnime[])[0]?.episodes).toHaveLength(1);
        expect(call(IPC.animeJobs)).toEqual([]);
        expect(queue.list).toHaveBeenCalledTimes(1);
    });

    it('cancels, retries, stops auto-retry and clears through the queue', () => {
        const { call, queue } = setup();
        call(IPC.animeCancel, 4);
        call(IPC.animeRetry, 5);
        call(IPC.animeStopAutoRetry, 6);
        call(IPC.animeClearFinished);
        expect(queue.cancel).toHaveBeenCalledWith(4);
        expect(queue.retry).toHaveBeenCalledWith(5);
        expect(queue.stopAutoRetry).toHaveBeenCalledWith(6);
        expect(queue.clearFinished).toHaveBeenCalledTimes(1);
    });

    it('queues again through the queue an episode whose file is not on the disk', () => {
        const { call, queue } = setup();

        expect(call(IPC.animeRedownload, 5)).toBeUndefined();

        expect(queue.redownload).toHaveBeenCalledTimes(1);
        expect(queue.redownload).toHaveBeenCalledWith(5);
        expect(queue.retry).not.toHaveBeenCalled();
    });

    it('queues again through the queue every episode of a list, without repeating an id', () => {
        const { call, queue } = setup();

        expect(call(IPC.animeRedownloadMany, [5, 7, 5, 9])).toBeUndefined();

        expect(queue.redownloadEpisodes).toHaveBeenCalledTimes(1);
        expect(queue.redownloadEpisodes).toHaveBeenCalledWith([5, 7, 9]);
    });

    it.each([['text', '5'], ['a number', 5], ['nothing', undefined], ['null', null]])('queues nothing again for a list that is %s', (_name, input) => {
        const { call, queue } = setup();

        call(IPC.animeRedownloadMany, input);

        expect(queue.redownloadEpisodes).toHaveBeenCalledWith([]);
        expect(queue.redownload).not.toHaveBeenCalled();
    });

    it('leaves out of the list the ids that are not a positive whole number', () => {
        const { call, queue } = setup();

        call(IPC.animeRedownloadMany, ['4', 0, -1, 1.5, null, {}, 3]);

        expect(queue.redownloadEpisodes).toHaveBeenCalledWith([3]);
    });

    it('pauses and resumes through the queue', () => {
        const { call, queue } = setup();
        call(IPC.animePause, 6);
        call(IPC.animeResume, 7);
        expect(queue.pause).toHaveBeenCalledTimes(1);
        expect(queue.pause).toHaveBeenCalledWith(6);
        expect(queue.resume).toHaveBeenCalledTimes(1);
        expect(queue.resume).toHaveBeenCalledWith(7);
    });

    it('pauses and resumes everything through the queue, and says whether the queue is held', () => {
        const { call, queue } = setup();
        expect(call(IPC.animeQueueHeld)).toBe(true);
        call(IPC.animePauseAll);
        call(IPC.animeResumeAll);
        expect(queue.isHeld).toHaveBeenCalledTimes(1);
        expect(queue.pauseAll.mock.calls).toEqual([[]]);
        expect(queue.resumeAll.mock.calls).toEqual([[]]);
    });

    it('pauses, resumes and cancels the downloads of the anime given, keeping only valid ids once each', () => {
        const { call, queue } = setup();

        call(IPC.animePauseAnimes, [3, 4, 3, '5', 0, -1, 1.5, null]);
        call(IPC.animeResumeAnimes, [5]);
        call(IPC.animeCancelAnimes, [6, 7]);

        expect(queue.pauseAnimes.mock.calls).toEqual([[[3, 4]]]);
        expect(queue.resumeAnimes.mock.calls).toEqual([[[5]]]);
        expect(queue.cancelAnimes.mock.calls).toEqual([[[6, 7]]]);
    });

    it('treats what is not a list of ids as no anime', () => {
        const { call, queue } = setup();

        [undefined, null, 'x', 7, { 0: 1 }].forEach((value) => {
            call(IPC.animePauseAnimes, value);
            call(IPC.animeResumeAnimes, value);
            call(IPC.animeCancelAnimes, value);
        });

        expect(queue.pauseAnimes.mock.calls).toEqual(Array(5).fill([[]]));
        expect(queue.resumeAnimes.mock.calls).toEqual(Array(5).fill([[]]));
        expect(queue.cancelAnimes.mock.calls).toEqual(Array(5).fill([[]]));
    });

    it('ignores an id that is not a positive whole number', () => {
        const { call, queue, db } = setup();
        ['4', 0, -1, 1.5, null, undefined, {}].forEach((id) => {
            call(IPC.animeCancel, id);
            call(IPC.animeRetry, id);
            call(IPC.animeStopAutoRetry, id);
            call(IPC.animeRedownload, id);
            call(IPC.animePause, id);
            call(IPC.animeResume, id);
            call(IPC.animeRemoveEpisode, id);
            call(IPC.animeRemoveAnime, id);
        });
        expect(queue.cancel).not.toHaveBeenCalled();
        expect(queue.retry).not.toHaveBeenCalled();
        expect(queue.stopAutoRetry).not.toHaveBeenCalled();
        expect(queue.redownload).not.toHaveBeenCalled();
        expect(queue.pause).not.toHaveBeenCalled();
        expect(queue.resume).not.toHaveBeenCalled();
        expect(queue.forget).not.toHaveBeenCalled();
        expect(db.list()).toEqual([]);
    });

    describe('subtitles', () => {
        it('lists the subtitles of an episode', () => {
            const { call, subtitles } = setup();
            expect(call(IPC.animeSubtitles, 4)).toEqual([{ id: 'subtitle-Japanese', label: 'Japanese', kind: 'source' }]);
            expect(subtitles.list).toHaveBeenCalledWith(4);
        });

        it.each([['4'], [0], [-1], [1.5], [null], [undefined]])('lists nothing for the invalid episode %s', (episodeId) => {
            const { call, subtitles } = setup();
            expect(call(IPC.animeSubtitles, episodeId)).toEqual([]);
            expect(subtitles.list).not.toHaveBeenCalled();
        });

        it('loads a subtitle for an episode and gives the answer as it is', async () => {
            const { call, subtitles } = setup();
            const loaded: AnimeSubtitleImportResponse = {
                ok: true,
                tracks: [{ id: 'import-ja', label: 'ja', kind: 'imported' }],
                imported: { id: 'import-ja', label: 'ja', kind: 'imported' }
            };
            subtitles.import.mockResolvedValueOnce(loaded);
            expect(await call(IPC.animeSubtitleImport, 4)).toEqual(loaded);
            expect(subtitles.import).toHaveBeenCalledWith(4);
            expect(await call(IPC.animeSubtitleImport, 4)).toEqual({ ok: false, reason: 'cancelled' });
        });

        it('gives as it is the refusal to load a subtitle while one is being made from the audio', async () => {
            const { call, subtitles } = setup();
            subtitles.import.mockResolvedValueOnce({ ok: false, reason: 'busy' });
            expect(await call(IPC.animeSubtitleImport, 4)).toEqual({ ok: false, reason: 'busy' });
            expect(subtitles.import).toHaveBeenCalledTimes(1);
            expect(subtitles.import).toHaveBeenCalledWith(4);
        });

        it.each([['4'], [0], [-1], [1.5], [null], [undefined]])('does not load a subtitle for the invalid episode %s', async (episodeId) => {
            const { call, subtitles } = setup();
            expect(await call(IPC.animeSubtitleImport, episodeId)).toEqual({ ok: false, reason: 'missing' });
            expect(subtitles.import).not.toHaveBeenCalled();
        });

        describe('checking for the ones the source offers', () => {
            const added: AnimeSubtitleCheckResponse = {
                ok: true,
                added: ['Portuguese'],
                tracks: [
                    { id: 'subtitle-English', label: 'English', kind: 'source' },
                    { id: 'subtitle-Portuguese', label: 'Portuguese', kind: 'source' }
                ]
            };

            it('asks for the episode and gives the answer as it is', async () => {
                const { call, subtitles } = setup();
                subtitles.check.mockResolvedValueOnce(added);
                expect(await call(IPC.animeSubtitlesCheck, 4)).toEqual(added);
                expect(subtitles.check).toHaveBeenCalledTimes(1);
                expect(subtitles.check).toHaveBeenCalledWith(4);
            });

            it('writes again what is kept beside the video when subtitles were added', async () => {
                const { call, subtitles, refreshMetadata } = setup();
                subtitles.check.mockResolvedValueOnce(added);
                await call(IPC.animeSubtitlesCheck, 4);
                expect(refreshMetadata).toHaveBeenCalledTimes(1);
                expect(refreshMetadata).toHaveBeenCalledWith(4);
            });

            it.each([
                ['none were added', { ok: true, added: [], tracks: [] } as AnimeSubtitleCheckResponse],
                ['the episode is missing', { ok: false, reason: 'missing' } as AnimeSubtitleCheckResponse],
                ['the check failed', { ok: false, reason: 'failed', error: { code: 'NETWORK', raw: 'timeout' } } as AnimeSubtitleCheckResponse]
            ])('leaves what is kept beside the video alone when %s', async (_name, answer) => {
                const { call, subtitles, refreshMetadata } = setup();
                subtitles.check.mockResolvedValueOnce(answer);
                expect(await call(IPC.animeSubtitlesCheck, 4)).toEqual(answer);
                expect(refreshMetadata).not.toHaveBeenCalled();
            });

            it.each([['4'], [0], [-1], [1.5], [null], [undefined]])('does not check the invalid episode %s', async (episodeId) => {
                const { call, subtitles } = setup();
                expect(await call(IPC.animeSubtitlesCheck, episodeId)).toEqual({ ok: false, reason: 'missing' });
                expect(subtitles.check).not.toHaveBeenCalled();
            });
        });

        describe('translating one', () => {
            const translated: SubtitleTranslateResponse = {
                ok: true,
                tracks: [
                    { id: '', label: 'Default', kind: 'default' },
                    { id: 'translated-Spanish', label: 'Spanish', kind: 'translated' }
                ],
                translated: { id: 'translated-Spanish', label: 'Spanish', kind: 'translated' }
            };

            it('asks for the translation with what the screen sent, replacing the one the episode has, and gives the answer as it is', async () => {
                const { call, subtitles } = setup();
                subtitles.translate.mockResolvedValueOnce(translated);
                expect(await call(IPC.animeSubtitleTranslate, { episodeId: 4, trackId: 'subtitle-English', language: 'Spanish' })).toEqual(translated);
                expect(subtitles.translate).toHaveBeenCalledTimes(1);
                expect(subtitles.translate).toHaveBeenCalledWith({ episodeId: 4, trackId: 'subtitle-English', language: 'Spanish', replace: true });
            });

            it('lets the app pick the subtitle when none is given, and also accepts the default one (an empty id)', async () => {
                const { call, subtitles } = setup();
                await call(IPC.animeSubtitleTranslate, { episodeId: 4, trackId: null, language: 'Portuguese' });
                await call(IPC.animeSubtitleTranslate, { episodeId: 4, language: 'Portuguese (Brazil)' });
                await call(IPC.animeSubtitleTranslate, { episodeId: 4, trackId: '', language: 'French' });
                expect(subtitles.translate.mock.calls).toEqual([
                    [{ episodeId: 4, trackId: null, language: 'Portuguese', replace: true }],
                    [{ episodeId: 4, trackId: null, language: 'Portuguese (Brazil)', replace: true }],
                    [{ episodeId: 4, trackId: '', language: 'French', replace: true }]
                ]);
            });

            it('writes again what is kept beside the video when it was translated', async () => {
                const { call, subtitles, refreshMetadata } = setup();
                subtitles.translate.mockResolvedValueOnce(translated);
                await call(IPC.animeSubtitleTranslate, { episodeId: 4, trackId: null, language: 'Spanish' });
                expect(refreshMetadata).toHaveBeenCalledTimes(1);
                expect(refreshMetadata).toHaveBeenCalledWith(4);
            });

            it.each([
                ['the settings have no token', { ok: false, reason: 'no-token' } as SubtitleTranslateResponse],
                ['it was cancelled', { ok: false, reason: 'cancelled' } as SubtitleTranslateResponse],
                ['the provider failed', { ok: false, reason: 'failed', error: { code: 'RATE_LIMITED', raw: 'slow down' } } as SubtitleTranslateResponse]
            ])('leaves what is kept beside the video alone when %s', async (_name, answer) => {
                const { call, subtitles, refreshMetadata } = setup();
                subtitles.translate.mockResolvedValueOnce(answer);
                expect(await call(IPC.animeSubtitleTranslate, { episodeId: 4, trackId: null, language: 'Spanish' })).toEqual(answer);
                expect(refreshMetadata).not.toHaveBeenCalled();
            });

            it.each([
                ['an invalid episode', { episodeId: '4', trackId: null, language: 'Spanish' }],
                ['an episode that is zero', { episodeId: 0, trackId: null, language: 'Spanish' }],
                ['a language that is not offered', { episodeId: 4, trackId: null, language: 'Klingon' }],
                ['no language', { episodeId: 4, trackId: null }],
                ['a subtitle id that is not text', { episodeId: 4, trackId: 7, language: 'Spanish' }],
                ['a subtitle id that is too long', { episodeId: 4, trackId: 'x'.repeat(MAX_TEXT_LENGTH + 1), language: 'Spanish' }],
                ['something that is not an object', 'translate'],
                ['nothing', undefined]
            ])('does not translate with %s', async (_name, request) => {
                const { call, subtitles } = setup();
                expect(await call(IPC.animeSubtitleTranslate, request)).toEqual({ ok: false, reason: 'missing' });
                expect(subtitles.translate).not.toHaveBeenCalled();
            });
        });

        describe('estimating a translation', () => {
            it('asks for the estimate of the subtitle and gives the answer as it is', async () => {
                const { call, subtitles } = setup();
                expect(await call(IPC.animeSubtitleTranslateEstimate, { episodeId: 4, trackId: 'subtitle-English' })).toEqual({ ok: true, cues: 3, batches: 1, approxTokens: 200 });
                expect(subtitles.estimate).toHaveBeenCalledTimes(1);
                expect(subtitles.estimate).toHaveBeenCalledWith({ episodeId: 4, trackId: 'subtitle-English' });
            });

            it('lets the app pick the subtitle when none is given', async () => {
                const { call, subtitles } = setup();
                await call(IPC.animeSubtitleTranslateEstimate, { episodeId: 4 });
                expect(subtitles.estimate).toHaveBeenCalledWith({ episodeId: 4, trackId: null });
            });

            it.each([
                ['an invalid episode', { episodeId: 'a', trackId: null }],
                ['a subtitle id that is not text', { episodeId: 4, trackId: false }],
                ['a subtitle id that is too long', { episodeId: 4, trackId: 'x'.repeat(MAX_TEXT_LENGTH + 1) }],
                ['nothing', undefined]
            ])('does not estimate with %s', async (_name, request) => {
                const { call, subtitles } = setup();
                expect(await call(IPC.animeSubtitleTranslateEstimate, request)).toEqual({ ok: false, reason: 'missing' });
                expect(subtitles.estimate).not.toHaveBeenCalled();
            });
        });

        describe('translating many', () => {
            it('queues the translation of each episode, with the subtitle picked by the app and without replacing what it has, and says how many', async () => {
                const { call, subtitles } = setup();
                expect(call(IPC.animeSubtitleTranslateMany, { episodeIds: [4, 5, 6], language: 'German' })).toBe(3);
                await Promise.resolve();
                expect(subtitles.translate.mock.calls).toEqual([
                    [{ episodeId: 4, trackId: null, language: 'German', replace: false }],
                    [{ episodeId: 5, trackId: null, language: 'German', replace: false }],
                    [{ episodeId: 6, trackId: null, language: 'German', replace: false }]
                ]);
            });

            it('leaves out the ids that are not valid and the ones that repeat', () => {
                const { call, subtitles } = setup();
                expect(call(IPC.animeSubtitleTranslateMany, { episodeIds: [4, '5', 0, 4, -1, 1.5, 7], language: 'German' })).toBe(2);
                expect(subtitles.translate.mock.calls).toEqual([
                    [{ episodeId: 4, trackId: null, language: 'German', replace: false }],
                    [{ episodeId: 7, trackId: null, language: 'German', replace: false }]
                ]);
            });

            it('takes no more episodes than a request may have', () => {
                const { call, subtitles } = setup();
                const episodeIds = Array.from({ length: MAX_EPISODES_PER_REQUEST + 5 }, (_value, index) => {
                    return index + 1;
                });
                expect(call(IPC.animeSubtitleTranslateMany, { episodeIds, language: 'German' })).toBe(MAX_EPISODES_PER_REQUEST);
                expect(subtitles.translate).toHaveBeenCalledTimes(MAX_EPISODES_PER_REQUEST);
            });

            it('writes again what is kept beside the video of each one that was translated', async () => {
                const { call, subtitles, refreshMetadata } = setup();
                subtitles.translate.mockResolvedValueOnce({ ok: true, tracks: [], translated: { id: 'translated-German', label: 'German', kind: 'translated' } });
                subtitles.translate.mockResolvedValueOnce({ ok: false, reason: 'no-source' });
                call(IPC.animeSubtitleTranslateMany, { episodeIds: [4, 5], language: 'German' });
                await vi.waitFor(() => {
                    expect(refreshMetadata).toHaveBeenCalledTimes(1);
                });
                expect(refreshMetadata).toHaveBeenCalledWith(4);
            });

            it.each([
                ['a language that is not offered', { episodeIds: [4], language: 'Klingon' }],
                ['no language', { episodeIds: [4] }],
                ['no ids', { episodeIds: [], language: 'German' }],
                ['ids that are not a list', { episodeIds: 4, language: 'German' }],
                ['nothing', undefined]
            ])('queues nothing with %s', (_name, request) => {
                const { call, subtitles } = setup();
                expect(call(IPC.animeSubtitleTranslateMany, request)).toBe(0);
                expect(subtitles.translate).not.toHaveBeenCalled();
            });
        });

        describe('which episodes can be translated', () => {
            it('answers the language that is wanted and which of the episodes can be translated into it', () => {
                const { call, subtitles } = setup();
                expect(call(IPC.animeSubtitleTranslatable, [4, 5, 6])).toEqual({ language: 'Spanish', episodeIds: [4, 6] });
                expect(subtitles.translatable).toHaveBeenCalledTimes(1);
                expect(subtitles.translatable).toHaveBeenCalledWith([4, 5, 6]);
            });

            it('leaves out the ids that are not valid and the ones that repeat, and asks about no more than a request may have', () => {
                const { call, subtitles } = setup();
                call(IPC.animeSubtitleTranslatable, [4, '5', 0, 4, -1, 1.5, 7]);
                expect(subtitles.translatable).toHaveBeenLastCalledWith([4, 7]);
                const episodeIds = Array.from({ length: MAX_EPISODES_PER_REQUEST + 5 }, (_value, index) => {
                    return index + 10;
                });
                call(IPC.animeSubtitleTranslatable, episodeIds);
                expect(subtitles.translatable).toHaveBeenLastCalledWith(episodeIds.slice(0, MAX_EPISODES_PER_REQUEST));
            });

            it.each([['nothing', undefined], ['not a list', 4], ['an object', { episodeIds: [4] }]])('asks about no episode with %s', (_name, input) => {
                const { call, subtitles } = setup();
                expect(call(IPC.animeSubtitleTranslatable, input)).toEqual({ language: 'Spanish', episodeIds: [] });
                expect(subtitles.translatable).toHaveBeenCalledWith([]);
            });
        });

        describe('making one from the audio', () => {
            const generated: SubtitleGenerateResponse = {
                ok: true,
                tracks: [{ id: 'generated-Japanese', label: 'Japanese', kind: 'generated' }],
                generated: { id: 'generated-Japanese', label: 'Japanese', kind: 'generated' }
            };

            it('asks for the subtitle with what the screen sent and gives the answer as it is', async () => {
                const { call, subtitles } = setup();
                subtitles.generate.mockResolvedValueOnce(generated);
                expect(await call(IPC.animeSubtitleGenerate, { episodeId: 4, audioLanguage: 'Japanese', language: 'Spanish' })).toEqual(generated);
                expect(subtitles.generate).toHaveBeenCalledTimes(1);
                expect(subtitles.generate).toHaveBeenCalledWith({ episodeId: 4, audioLanguage: 'Japanese', language: 'Spanish' });
            });

            it('forwards proofread: true when requested and omits non-true values', async () => {
                const { call, subtitles } = setup();
                subtitles.generate.mockResolvedValue(generated);
                await call(IPC.animeSubtitleGenerate, { episodeId: 4, audioLanguage: 'Japanese', language: 'Japanese', proofread: true });
                await call(IPC.animeSubtitleGenerate, { episodeId: 4, audioLanguage: 'Japanese', language: 'Japanese', proofread: false });
                await call(IPC.animeSubtitleGenerate, { episodeId: 4, audioLanguage: 'Japanese', language: 'Japanese', proofread: 'yes' });
                expect(subtitles.generate.mock.calls).toEqual([
                    [{ episodeId: 4, audioLanguage: 'Japanese', language: 'Japanese', proofread: true }],
                    [{ episodeId: 4, audioLanguage: 'Japanese', language: 'Japanese' }],
                    [{ episodeId: 4, audioLanguage: 'Japanese', language: 'Japanese' }]
                ]);
            });

            it('writes again what is kept beside the video when the subtitle was made', async () => {
                const { call, subtitles, refreshMetadata } = setup();
                subtitles.generate.mockResolvedValueOnce(generated);
                await call(IPC.animeSubtitleGenerate, { episodeId: 4, audioLanguage: 'Japanese', language: 'Spanish' });
                expect(refreshMetadata).toHaveBeenCalledTimes(1);
                expect(refreshMetadata).toHaveBeenCalledWith(4);
            });

            it.each([
                ['the settings have no token', { ok: false, reason: 'no-token' } as SubtitleGenerateResponse],
                ['there was no speech', { ok: false, reason: 'no-speech' } as SubtitleGenerateResponse],
                ['it was cancelled', { ok: false, reason: 'cancelled' } as SubtitleGenerateResponse],
                ['the service failed', { ok: false, reason: 'failed', error: { code: 'RATE_LIMITED', raw: 'slow down' } } as SubtitleGenerateResponse]
            ])('leaves what is kept beside the video alone when %s', async (_name, answer) => {
                const { call, subtitles, refreshMetadata } = setup();
                subtitles.generate.mockResolvedValueOnce(answer);
                expect(await call(IPC.animeSubtitleGenerate, { episodeId: 4, audioLanguage: 'Japanese', language: 'Spanish' })).toEqual(answer);
                expect(refreshMetadata).not.toHaveBeenCalled();
            });

            it.each(['Japanese', 'English', 'Chinese', 'Korean', 'Spanish', 'Portuguese', 'French', 'German', 'Italian', 'Russian', 'Arabic', 'Turkish', 'Indonesian'])('takes the spoken language %s', async (audioLanguage) => {
                const { call, subtitles } = setup();
                await call(IPC.animeSubtitleGenerate, { episodeId: 4, audioLanguage, language: 'English' });
                expect(subtitles.generate).toHaveBeenCalledWith({ episodeId: 4, audioLanguage, language: 'English' });
            });

            it.each(['Portuguese (Brazil)', 'Portuguese', 'Spanish', 'English', 'French', 'German', 'Italian', 'Russian', 'Japanese', 'Chinese', 'Korean', 'Arabic', 'Turkish', 'Indonesian'])('takes the language %s for the subtitle', async (language) => {
                const { call, subtitles } = setup();
                await call(IPC.animeSubtitleGenerate, { episodeId: 4, audioLanguage: 'Japanese', language });
                expect(subtitles.generate).toHaveBeenCalledWith({ episodeId: 4, audioLanguage: 'Japanese', language });
            });

            it.each([
                ['an invalid episode', { episodeId: '4', audioLanguage: 'Japanese', language: 'Spanish' }],
                ['an episode that is zero', { episodeId: 0, audioLanguage: 'Japanese', language: 'Spanish' }],
                ['an audio language that is not offered', { episodeId: 4, audioLanguage: 'Klingon', language: 'Spanish' }],
                ['an audio language that only the subtitles have (Brazilian Portuguese)', { episodeId: 4, audioLanguage: 'Portuguese (Brazil)', language: 'Spanish' }],
                ['no audio language', { episodeId: 4, language: 'Spanish' }],
                ['a subtitle language that is not offered', { episodeId: 4, audioLanguage: 'Japanese', language: 'Klingon' }],
                ['no subtitle language', { episodeId: 4, audioLanguage: 'Japanese' }],
                ['something that is not an object', 'generate'],
                ['nothing', undefined]
            ])('does not make a subtitle with %s', async (_name, request) => {
                const { call, subtitles } = setup();
                expect(await call(IPC.animeSubtitleGenerate, request)).toEqual({ ok: false, reason: 'missing' });
                expect(subtitles.generate).not.toHaveBeenCalled();
            });

            it('asks for the estimate of the episode and gives the answer as it is', async () => {
                const { call, subtitles } = setup();
                expect(await call(IPC.animeSubtitleGenerateEstimate, 4)).toEqual({ ok: true, seconds: 1440, parts: 3, approxBytes: 5_760_000 });
                expect(subtitles.estimateGeneration).toHaveBeenCalledTimes(1);
                expect(subtitles.estimateGeneration).toHaveBeenCalledWith(4);
            });

            it.each([['4'], [0], [-1], [1.5], [null], [undefined]])('does not estimate for the invalid episode %s', async (episodeId) => {
                const { call, subtitles } = setup();
                expect(await call(IPC.animeSubtitleGenerateEstimate, episodeId)).toEqual({ ok: false, reason: 'missing' });
                expect(subtitles.estimateGeneration).not.toHaveBeenCalled();
            });

            it('cancels the subtitle of an episode', () => {
                const { call, subtitles } = setup();
                expect(call(IPC.animeSubtitleGenerateCancel, 4)).toBeUndefined();
                expect(subtitles.cancelGeneration).toHaveBeenCalledTimes(1);
                expect(subtitles.cancelGeneration).toHaveBeenCalledWith(4);
            });

            it.each([['4'], [0], [-1], [1.5], [null], [undefined]])('cancels nothing for the invalid episode %s', (episodeId) => {
                const { call, subtitles } = setup();
                call(IPC.animeSubtitleGenerateCancel, episodeId);
                expect(subtitles.cancelGeneration).not.toHaveBeenCalled();
            });
        });

        describe('making them for a whole season', () => {
            const generated: SubtitleGenerateResponse = {
                ok: true,
                tracks: [{ id: 'generated-Spanish', label: 'Spanish', kind: 'generated' }],
                generated: { id: 'generated-Spanish', label: 'Spanish', kind: 'generated' }
            };

            it('lists the episodes that have no subtitle at all, from valid ids only', () => {
                const { call, subtitles } = setup();
                expect(call(IPC.animeSubtitleGeneratable, [4, 5, '6', 0, 4, -1, 1.5, 7])).toEqual([4, 7]);
                expect(subtitles.generatable).toHaveBeenCalledTimes(1);
                expect(subtitles.generatable).toHaveBeenCalledWith([4, 5, 7]);
            });

            it('lists nothing from something that is not a list', () => {
                const { call, subtitles } = setup();
                expect(call(IPC.animeSubtitleGeneratable, 'all')).toEqual([]);
                expect(subtitles.generatable).toHaveBeenCalledWith([]);
            });

            it('asks for no more episodes than one request allows', () => {
                const { call, subtitles } = setup();
                const episodeIds = Array.from({ length: MAX_EPISODES_PER_REQUEST + 5 }, (_value, index) => {
                    return index + 6;
                });
                call(IPC.animeSubtitleGeneratable, episodeIds);
                expect(subtitles.generatable).toHaveBeenCalledWith(episodeIds.slice(0, MAX_EPISODES_PER_REQUEST));
            });

            it('forwards a valid missingSubtitleLanguage and rejects invalid values', async () => {
                const { call, subtitles } = setup();
                expect(call(IPC.animeSubtitleGeneratable, [4, 5, 7], 'Japanese')).toEqual([4, 7]);
                expect(subtitles.generatable).toHaveBeenLastCalledWith([4, 5, 7], 'Japanese');

                expect(call(IPC.animeSubtitleGeneratable, [4, 7], 'Klingon')).toEqual([]);
                expect(call(IPC.animeSubtitleGeneratable, [4, 7], 123)).toEqual([]);
                expect(subtitles.generatable).toHaveBeenCalledTimes(1);

                expect(
                    await call(IPC.animeSubtitleGenerateMany, {
                        episodeIds: [4, 5, 6],
                        audioLanguage: 'Japanese',
                        language: 'Japanese',
                        missingSubtitleLanguage: 'Japanese'
                    })
                ).toEqual({ ok: true, count: 2 });
                expect(subtitles.generatable).toHaveBeenLastCalledWith([4, 5, 6], 'Japanese');

                expect(
                    await call(IPC.animeSubtitleGenerateMany, {
                        episodeIds: [4, 5, 6],
                        audioLanguage: 'Japanese',
                        language: 'Japanese',
                        missingSubtitleLanguage: 'Klingon'
                    })
                ).toEqual({ ok: false, reason: 'missing' });
                expect(subtitles.generatable).toHaveBeenCalledTimes(2);
            });

            it('checks the settings for the chosen languages and gives the answer as it is', async () => {
                const { call, subtitles } = setup();
                expect(await call(IPC.animeSubtitleGenerateSetup, { audioLanguage: 'Japanese', language: 'Spanish' })).toEqual({ ok: true });
                subtitles.generationSetup.mockResolvedValueOnce({ ok: false, reason: 'no-translation-token' });
                expect(await call(IPC.animeSubtitleGenerateSetup, { audioLanguage: 'Korean', language: 'German' })).toEqual({ ok: false, reason: 'no-translation-token' });
                expect(subtitles.generationSetup.mock.calls).toEqual([[{ audioLanguage: 'Japanese', language: 'Spanish' }], [{ audioLanguage: 'Korean', language: 'German' }]]);
            });

            it.each([
                ['an audio language that is not offered', { audioLanguage: 'Klingon', language: 'Spanish' }],
                ['no audio language', { language: 'Spanish' }],
                ['a subtitle language that is not offered', { audioLanguage: 'Japanese', language: 'Klingon' }],
                ['something that is not an object', 'setup'],
                ['nothing', undefined]
            ])('does not check the settings with %s', async (_name, request) => {
                const { call, subtitles } = setup();
                expect(await call(IPC.animeSubtitleGenerateSetup, request)).toEqual({ ok: false, reason: 'missing' });
                expect(subtitles.generationSetup).not.toHaveBeenCalled();
            });

            it('queues every episode without a subtitle with the chosen languages and says how many', async () => {
                const { call, subtitles } = setup();
                expect(await call(IPC.animeSubtitleGenerateMany, { episodeIds: [4, 5, 6], audioLanguage: 'Japanese', language: 'Spanish' })).toEqual({ ok: true, count: 2 });
                expect(subtitles.generationSetup).toHaveBeenCalledTimes(1);
                expect(subtitles.generationSetup).toHaveBeenCalledWith({ audioLanguage: 'Japanese', language: 'Spanish' });
                expect(subtitles.generatable).toHaveBeenCalledWith([4, 5, 6]);
                expect(subtitles.generate.mock.calls).toEqual([
                    [{ episodeId: 4, audioLanguage: 'Japanese', language: 'Spanish' }],
                    [{ episodeId: 6, audioLanguage: 'Japanese', language: 'Spanish' }]
                ]);
            });

            it('keeps only valid episodes, each once, and no more than one request allows', async () => {
                const { call, subtitles } = setup();
                const episodeIds = Array.from({ length: MAX_EPISODES_PER_REQUEST + 5 }, (_value, index) => {
                    return index + 6;
                });
                await call(IPC.animeSubtitleGenerateMany, { episodeIds: [4, '7', 0, 4, -1, 1.5, 8], audioLanguage: 'Japanese', language: 'Spanish' });
                expect(subtitles.generatable).toHaveBeenLastCalledWith([4, 8]);
                await call(IPC.animeSubtitleGenerateMany, { episodeIds, audioLanguage: 'Japanese', language: 'Spanish' });
                expect(subtitles.generatable).toHaveBeenLastCalledWith(episodeIds.slice(0, MAX_EPISODES_PER_REQUEST));
            });

            it('queues nothing and says what is missing when the settings cannot make the subtitles', async () => {
                const { call, subtitles } = setup();
                subtitles.generationSetup.mockResolvedValueOnce({ ok: false, reason: 'no-token' });
                expect(await call(IPC.animeSubtitleGenerateMany, { episodeIds: [4, 6], audioLanguage: 'Japanese', language: 'Spanish' })).toEqual({ ok: false, reason: 'no-token' });
                expect(subtitles.generatable).not.toHaveBeenCalled();
                expect(subtitles.generate).not.toHaveBeenCalled();
            });

            it.each([
                ['an audio language that is not offered', { episodeIds: [4], audioLanguage: 'Klingon', language: 'Spanish' }],
                ['a subtitle language that is not offered', { episodeIds: [4], audioLanguage: 'Japanese', language: 'Klingon' }],
                ['something that is not an object', 'generate'],
                ['nothing', undefined]
            ])('queues nothing with %s', async (_name, request) => {
                const { call, subtitles } = setup();
                expect(await call(IPC.animeSubtitleGenerateMany, request)).toEqual({ ok: false, reason: 'missing' });
                expect(subtitles.generationSetup).not.toHaveBeenCalled();
                expect(subtitles.generate).not.toHaveBeenCalled();
            });

            it('queues nothing when ffmpeg cannot be started', async () => {
                const { call, subtitles } = setup();
                subtitles.generationSetup.mockResolvedValueOnce({ ok: false, reason: 'no-ffmpeg' });
                expect(await call(IPC.animeSubtitleGenerateMany, { episodeIds: [4, 6], audioLanguage: 'Japanese', language: 'Spanish' })).toEqual({ ok: false, reason: 'no-ffmpeg' });
                expect(subtitles.generatable).not.toHaveBeenCalled();
                expect(subtitles.generate).not.toHaveBeenCalled();
            });

            it('queues nothing when no episode is left without a subtitle', async () => {
                const { call, subtitles } = setup();
                expect(await call(IPC.animeSubtitleGenerateMany, { episodeIds: [5], audioLanguage: 'Japanese', language: 'Spanish' })).toEqual({ ok: true, count: 0 });
                expect(subtitles.generate).not.toHaveBeenCalled();
            });

            it('writes again what is kept beside each video whose subtitle was made, and only those', async () => {
                const { call, subtitles, refreshMetadata } = setup();
                subtitles.generate.mockResolvedValueOnce(generated).mockResolvedValueOnce({ ok: false, reason: 'no-speech' });
                call(IPC.animeSubtitleGenerateMany, { episodeIds: [4, 6], audioLanguage: 'Japanese', language: 'Spanish' });
                await vi.waitFor(() => {
                    expect(refreshMetadata).toHaveBeenCalledTimes(1);
                });
                expect(refreshMetadata).toHaveBeenCalledWith(4);
            });
        });

        describe('the subtitles made from the audio that are paused or failed', () => {
            const generated: SubtitleGenerateResponse = {
                ok: true,
                tracks: [{ id: 'generated-Spanish', label: 'Spanish', kind: 'generated' }],
                generated: { id: 'generated-Spanish', label: 'Spanish', kind: 'generated' }
            };

            it('continues the paused subtitle of one episode, or of every episode', () => {
                const { call, subtitles } = setup();
                expect(call(IPC.animeSubtitleGenerateResume, 4)).toBeUndefined();
                expect(call(IPC.animeSubtitleGenerateResume, null)).toBeUndefined();
                expect(subtitles.resumeGeneration.mock.calls).toEqual([[4], [null]]);
            });

            it.each([['4'], [0], [-1], [1.5], [undefined]])('continues nothing for the invalid episode %s', (episodeId) => {
                const { call, subtitles } = setup();
                call(IPC.animeSubtitleGenerateResume, episodeId);
                expect(subtitles.resumeGeneration).not.toHaveBeenCalled();
            });

            it('tries a failed subtitle again, gives the answer and writes again what is kept beside the video when it is made', async () => {
                const { call, subtitles, refreshMetadata } = setup();
                subtitles.retryGeneration.mockReturnValueOnce(Promise.resolve(generated));
                expect(await call(IPC.animeSubtitleGenerateRetry, 4)).toEqual(generated);
                expect(subtitles.retryGeneration).toHaveBeenCalledTimes(1);
                expect(subtitles.retryGeneration).toHaveBeenCalledWith(4);
                expect(refreshMetadata).toHaveBeenCalledTimes(1);
                expect(refreshMetadata).toHaveBeenCalledWith(4);
            });

            it('leaves what is kept beside the video alone when the new try fails too', async () => {
                const { call, subtitles, refreshMetadata } = setup();
                const failed: SubtitleGenerateResponse = { ok: false, reason: 'failed', error: { code: 'QUOTA_EXCEEDED', raw: 'no credit' } };
                subtitles.retryGeneration.mockReturnValueOnce(Promise.resolve(failed));
                expect(await call(IPC.animeSubtitleGenerateRetry, 4)).toEqual(failed);
                expect(refreshMetadata).not.toHaveBeenCalled();
            });

            it('says the subtitle is missing when the episode has no failed subtitle to try again', async () => {
                const { call, subtitles, refreshMetadata } = setup();
                expect(await call(IPC.animeSubtitleGenerateRetry, 4)).toEqual({ ok: false, reason: 'missing' });
                expect(subtitles.retryGeneration).toHaveBeenCalledWith(4);
                expect(refreshMetadata).not.toHaveBeenCalled();
            });

            it.each([['4'], [0], [-1], [1.5], [null], [undefined]])('tries nothing again for the invalid episode %s', async (episodeId) => {
                const { call, subtitles } = setup();
                expect(await call(IPC.animeSubtitleGenerateRetry, episodeId)).toEqual({ ok: false, reason: 'missing' });
                expect(subtitles.retryGeneration).not.toHaveBeenCalled();
            });

            it('forgets the failed subtitle of an episode', () => {
                const { call, subtitles } = setup();
                expect(call(IPC.animeSubtitleGenerateDismiss, 4)).toBeUndefined();
                expect(subtitles.dismissGeneration).toHaveBeenCalledTimes(1);
                expect(subtitles.dismissGeneration).toHaveBeenCalledWith(4);
            });

            it.each([['4'], [0], [-1], [1.5], [null], [undefined]])('forgets nothing for the invalid episode %s', (episodeId) => {
                const { call, subtitles } = setup();
                call(IPC.animeSubtitleGenerateDismiss, episodeId);
                expect(subtitles.dismissGeneration).not.toHaveBeenCalled();
            });
        });

        describe('the subtitles being worked on', () => {
            it('lists the translations and the subtitles made from the audio that wait or go on', () => {
                const { call, subtitles } = setup();
                expect(call(IPC.animeSubtitleJobs)).toEqual(SUBTITLE_JOBS);
                expect(subtitles.jobs).toHaveBeenCalledTimes(1);
                expect(subtitles.jobs).toHaveBeenCalledWith();
            });

            it('ignores what the window sends with the request', () => {
                const { call, subtitles } = setup();
                expect(call(IPC.animeSubtitleJobs, 'anything', 4)).toEqual(SUBTITLE_JOBS);
                expect(subtitles.jobs).toHaveBeenCalledWith();
            });
        });

        describe('cancelling', () => {
            it('cancels the translation of an episode', () => {
                const { call, subtitles } = setup();
                call(IPC.animeSubtitleTranslateCancel, 4);
                expect(subtitles.cancelTranslation).toHaveBeenCalledTimes(1);
                expect(subtitles.cancelTranslation).toHaveBeenCalledWith(4);
            });

            it('cancels all of them when the episode is null', () => {
                const { call, subtitles } = setup();
                call(IPC.animeSubtitleTranslateCancel, null);
                expect(subtitles.cancelTranslation).toHaveBeenCalledWith(null);
            });

            it.each([['4'], [0], [-1], [1.5], [undefined]])('cancels nothing for the invalid episode %s (it is not taken for "all")', (episodeId) => {
                const { call, subtitles } = setup();
                call(IPC.animeSubtitleTranslateCancel, episodeId);
                expect(subtitles.cancelTranslation).not.toHaveBeenCalled();
            });
        });
    });

    describe('setSeries', () => {
        function withSeries() {
            const context = setup();
            const first = context.db.upsertAnime({ title: 'Frieren', query: 'frieren', searchIndex: 1 });
            const second = context.db.upsertAnime({ title: 'Frieren 2', query: 'frieren', searchIndex: 2 });
            const alone = context.db.upsertAnime({ title: 'Bleach', query: 'bleach', searchIndex: 3 });
            context.db.setSeries(first.id, 'Frieren', 1);
            context.db.setSeries(second.id, 'Frieren', 2);
            return { ...context, first, second, alone };
        }

        it('changes the season of an anime inside its series and tells the screen', () => {
            const { call, db, second, onLibraryChanged } = withSeries();
            expect(call(IPC.animeSetSeries, second.id, 'Frieren', 3)).toEqual({ ok: true });
            expect(db.getAnime(second.id)).toMatchObject({ series: 'Frieren', season: 3 });
            expect(onLibraryChanged).toHaveBeenCalledTimes(1);
        });

        it('keeps the spelling the series has, whatever the case, the accents or the spaces the screen sends', () => {
            const { call, db, second } = withSeries();
            expect(call(IPC.animeSetSeries, second.id, '  FRIEREN ', 4)).toEqual({ ok: true });
            expect(db.getAnime(second.id)).toMatchObject({ series: 'Frieren', season: 4 });
        });

        it('saves the name the anime is shown with, cleaned, and none when it is empty or null', () => {
            const { call, db, first } = withSeries();
            call(IPC.animeSetSeries, first.id, 'Frieren', 1, '  Beyond   the End ');
            expect(db.getAnime(first.id)).toMatchObject({ series: 'Frieren', season: 1, seasonName: 'Beyond the End' });
            call(IPC.animeSetSeries, first.id, 'Frieren', 1, '   ');
            expect(db.getAnime(first.id)?.seasonName).toBeNull();
            call(IPC.animeSetSeries, first.id, 'Frieren', 1, 'Named');
            call(IPC.animeSetSeries, first.id, 'Frieren', 1, null);
            expect(db.getAnime(first.id)?.seasonName).toBeNull();
            call(IPC.animeSetSeries, first.id, 'Frieren', 1, 'Named');
            call(IPC.animeSetSeries, first.id, 'Frieren', 1);
            expect(db.getAnime(first.id)?.seasonName).toBeNull();
        });

        it.each([['a name that is too long', 'a'.repeat(61)], ['a name that is not text', 5]])('refuses %s', (_name, seasonName) => {
            const { call, db, first, onLibraryChanged } = withSeries();
            expect(call(IPC.animeSetSeries, first.id, 'Frieren', 1, seasonName)).toEqual({ ok: false, reason: 'invalid' });
            expect(db.getAnime(first.id)).toMatchObject({ series: 'Frieren', season: 1, seasonName: null });
            expect(onLibraryChanged).not.toHaveBeenCalled();
        });

        it('refuses to take an anime out of its series: leaving it is removing the anime', () => {
            const { call, db, first, onLibraryChanged } = withSeries();
            expect(call(IPC.animeSetSeries, first.id, null, null)).toEqual({ ok: false, reason: 'invalid' });
            expect(db.getAnime(first.id)).toMatchObject({ series: 'Frieren', season: 1 });
            expect(onLibraryChanged).not.toHaveBeenCalled();
        });

        it.each([['another series', 'Sousou no Frieren'], ['a series that only looks like it', 'Frieren 2']])('refuses to change the series to %s', (_name, series) => {
            const { call, db, first, onLibraryChanged } = withSeries();
            expect(call(IPC.animeSetSeries, first.id, series, 1)).toEqual({ ok: false, reason: 'invalid' });
            expect(db.getAnime(first.id)).toMatchObject({ series: 'Frieren', season: 1 });
            expect(onLibraryChanged).not.toHaveBeenCalled();
        });

        it('refuses to give a series to an anime that has none', () => {
            const { call, db, alone, onLibraryChanged } = withSeries();
            expect(call(IPC.animeSetSeries, alone.id, 'Frieren', 3)).toEqual({ ok: false, reason: 'invalid' });
            expect(call(IPC.animeSetSeries, alone.id, 'Bleach', 1)).toEqual({ ok: false, reason: 'invalid' });
            expect(db.getAnime(alone.id)).toMatchObject({ series: null, season: null });
            expect(onLibraryChanged).not.toHaveBeenCalled();
        });

        it('shifts existing seasons up when moving to an occupied order and refreshes metadata only for done episodes of affected anime', () => {
            const { call, db, first, second, onLibraryChanged, refreshMetadata } = withSeries();
            const third = db.upsertAnime({ title: 'Frieren 3', query: 'frieren', searchIndex: 4 });
            db.setSeries(third.id, 'Frieren', 5);
            const other = db.upsertAnime({ title: 'Other Show', query: 'other', searchIndex: 5 });
            db.setSeries(other.id, 'Other', 1);
            const ep1 = db.ensureEpisode(first.id, '1');
            db.markDone(ep1.id, '/lib/1.mp4', 100);
            db.registerEpisodes(first.id, ['2']);
            const ep2 = db.ensureEpisode(second.id, '1');
            db.markDone(ep2.id, '/lib/2.mp4', 100);
            const ep3 = db.ensureEpisode(third.id, '1');
            db.markDone(ep3.id, '/lib/3.mp4', 100);
            const otherEp = db.ensureEpisode(other.id, '1');
            db.markDone(otherEp.id, '/lib/other.mp4', 100);

            expect(call(IPC.animeSetSeries, second.id, 'frieren', 1)).toEqual({ ok: true });
            expect(db.getAnime(second.id)).toMatchObject({ series: 'Frieren', season: 1 });
            expect(db.getAnime(first.id)).toMatchObject({ season: 2 });
            expect(db.getAnime(third.id)).toMatchObject({ season: 6 });
            expect(db.getAnime(other.id)).toMatchObject({ series: 'Other', season: 1 });
            expect(refreshMetadata.mock.calls).toEqual([[ep2.id], [ep3.id], [ep1.id]]);
            expect(onLibraryChanged).toHaveBeenCalledTimes(1);
        });

        it('refuses moving to an occupied order when shifting would exceed MAX_SEASON', () => {
            const { call, db, first, second, onLibraryChanged, refreshMetadata } = withSeries();
            const last = db.upsertAnime({ title: 'Frieren 99', query: 'frieren', searchIndex: 4 });
            db.setSeries(last.id, 'Frieren', 99);

            expect(call(IPC.animeSetSeries, second.id, 'frieren', 1)).toEqual({ ok: false, reason: 'season-overflow' });
            expect(db.getAnime(second.id)).toMatchObject({ series: 'Frieren', season: 2 });
            expect(db.getAnime(first.id)).toMatchObject({ season: 1 });
            expect(db.getAnime(last.id)).toMatchObject({ season: 99 });
            expect(refreshMetadata).not.toHaveBeenCalled();
            expect(onLibraryChanged).not.toHaveBeenCalled();
        });

        it('does not refuse the season the anime itself has', () => {
            const { call, first } = withSeries();
            expect(call(IPC.animeSetSeries, first.id, 'Frieren', 1, 'The Start')).toEqual({ ok: true });
        });

        it.each([
            ['an empty series', ['   ', 2]],
            ['a series that is not text', [5, 2]],
            ['no season', ['Frieren', null]],
            ['a season of zero', ['Frieren', 0]],
            ['a season over 99', ['Frieren', 100]],
            ['a season that is not a whole number', ['Frieren', 1.5]],
            ['a season that is text', ['Frieren', '2']]
        ])('refuses %s', (_name, [series, season]) => {
            const { call, db, second, onLibraryChanged } = withSeries();
            expect(call(IPC.animeSetSeries, second.id, series, season)).toEqual({ ok: false, reason: 'invalid' });
            expect(db.getAnime(second.id)).toMatchObject({ series: 'Frieren', season: 2 });
            expect(onLibraryChanged).not.toHaveBeenCalled();
        });

        it.each([['1'], [0], [-1], [1.5], [null], [undefined], [999]])('refuses the anime %s', (animeId) => {
            const { call } = withSeries();
            expect(call(IPC.animeSetSeries, animeId, 'Frieren', 1)).toEqual({ ok: false, reason: 'invalid' });
        });

        it('writes again what is kept beside the downloaded episodes, and only theirs', () => {
            const { call, db, first, refreshMetadata } = withSeries();
            const done = db.ensureEpisode(first.id, '1');
            db.markDone(done.id, '/lib/Frieren/Episode 1/a.mp4', 1);
            db.ensureEpisode(first.id, '2');
            call(IPC.animeSetSeries, first.id, 'Frieren', 1, 'Named');
            expect(refreshMetadata.mock.calls).toEqual([[done.id]]);
        });
    });

    describe('addToLibrary', () => {
        const REQUEST = { title: ' Naruto ', query: '-U naruto', index: 2, episodes: ['1', '2', '2', '3'] };

        it('puts the anime in the library with every episode, and gives it back', () => {
            const { call, queue } = setup();
            const response = call(IPC.animeAddToLibrary, REQUEST);

            expect(queue.addToLibrary).toHaveBeenCalledTimes(1);
            expect(queue.addToLibrary).toHaveBeenCalledWith({ title: 'Naruto', query: 'U naruto', index: 2, episodes: ['1', '2', '3'], series: null, season: null, seasonName: null });
            expect(response).toMatchObject({ ok: true, anime: { title: 'Naruto', episodes: [{ number: '1', status: 'idle' }, { number: '2', status: 'idle' }, { number: '3', status: 'idle' }] } });
            expect(queue.enqueue).not.toHaveBeenCalled();
        });

        it('sends the id of the source with the anime when it came, and nothing when it did not', () => {
            const { call, queue, } = setup();
            call(IPC.animeAddToLibrary, { ...REQUEST, sourceId: 'naruto-12' });
            call(IPC.animeAddToLibrary, { ...REQUEST, sourceId: 'not an id' });
            expect(queue.addToLibrary.mock.calls[0]?.[0]).toMatchObject({ title: 'Naruto', sourceId: 'naruto-12' });
            expect('sourceId' in (queue.addToLibrary.mock.calls[1]?.[0] ?? {})).toBe(false);
        });

        it('sends the series, the season and the name shown, cleaned, and null for what was not given', () => {
            const { call, queue } = setup();
            call(IPC.animeAddToLibrary, { ...REQUEST, series: '  Naruto   Series ', season: 2, seasonName: '  The   Second ' });
            call(IPC.animeAddToLibrary, { ...REQUEST, series: 'Naruto Series', season: 3 });
            call(IPC.animeAddToLibrary, { ...REQUEST, series: 'Naruto Series', season: 4, seasonName: '   ' });
            expect(queue.addToLibrary.mock.calls.map(([request]) => {
                return [request.series, request.season, request.seasonName];
            })).toEqual([
                ['Naruto Series', 2, 'The Second'],
                ['Naruto Series', 3, null],
                ['Naruto Series', 4, null]
            ]);
        });

        it('gives back what the queue answers when shifting would overflow, without changing it', () => {
            const { call, queue } = setup();
            queue.addToLibrary.mockReturnValueOnce({ ok: false, reason: 'season-overflow' });
            expect(call(IPC.animeAddToLibrary, { ...REQUEST, series: 'Naruto', season: 1 })).toEqual({ ok: false, reason: 'season-overflow' });
        });

        it.each([
            ['no name', { ...REQUEST, title: '   ' }],
            ['a search that is not valid', { ...REQUEST, query: '' }],
            ['a position that is not valid', { ...REQUEST, index: 0 }],
            ['a position that is text', { ...REQUEST, index: '2' }],
            ['no episodes', { ...REQUEST, episodes: [] }],
            ['episodes that are not valid', { ...REQUEST, episodes: ['1', '../2'] }],
            ['too many episodes', { ...REQUEST, episodes: Array.from({ length: 2001 }, (_unused, index) => { return String(index + 1); }) }],
            ['a series without a season', { ...REQUEST, series: 'Naruto' }],
            ['a season without a series', { ...REQUEST, season: 2 }],
            ['a season that is not valid', { ...REQUEST, series: 'Naruto', season: 100 }],
            ['a name that is too long', { ...REQUEST, series: 'Naruto', season: 1, seasonName: 'a'.repeat(61) }],
            ['something that is not an object', 'Naruto'],
            ['nothing', undefined]
        ])('refuses %s, and adds nothing', (_name, input) => {
            const { call, queue, onLibraryChanged } = setup();
            expect(call(IPC.animeAddToLibrary, input)).toEqual({ ok: false, reason: 'invalid' });
            expect(queue.addToLibrary).not.toHaveBeenCalled();
            expect(onLibraryChanged).not.toHaveBeenCalled();
        });

        it('accepts every episode of a long anime in one request', () => {
            const { call, queue } = setup();
            const episodes = Array.from({ length: 2000 }, (_unused, index) => {
                return String(index + 1);
            });
            expect(call(IPC.animeAddToLibrary, { ...REQUEST, episodes })).toMatchObject({ ok: true });
            expect(queue.addToLibrary.mock.calls[0]?.[0].episodes).toHaveLength(2000);
        });

        it('does not add anything while the folder is being migrated, and adds again after', async () => {
            const { call, migrateFolder, queue } = setup();
            let finish: (response: AnimeMigrationResponse) => void = () => {
                return;
            };
            migrateFolder.mockReturnValueOnce(
                new Promise((resolve) => {
                    finish = resolve;
                })
            );
            const running = call(IPC.animeMigrateFolder);
            expect(call(IPC.animeAddToLibrary, REQUEST)).toEqual({ ok: false, reason: 'busy' });
            expect(queue.addToLibrary).not.toHaveBeenCalled();

            finish({ ok: false, reason: 'cancelled' });
            await running;
            expect(call(IPC.animeAddToLibrary, REQUEST)).toMatchObject({ ok: true });
            expect(queue.addToLibrary).toHaveBeenCalledTimes(1);
        });
    });

    describe('downloadMissing', () => {
        it('asks the queue for what is missing of the anime, once each', () => {
            const { call, queue } = setup();
            call(IPC.animeDownloadMissing, [3, 4, 4, 5]);
            expect(queue.downloadMissing).toHaveBeenCalledTimes(1);
            expect(queue.downloadMissing).toHaveBeenCalledWith([3, 4, 5]);
        });

        it('leaves out what is not an id of an anime', () => {
            const { call, queue } = setup();
            call(IPC.animeDownloadMissing, [1, '2', 0, -1, 1.5, null, undefined, {}, 6]);
            expect(queue.downloadMissing).toHaveBeenCalledWith([1, 6]);
        });

        it.each([[undefined], [null], ['1,2'], [7], [{}]])('asks for nothing when it is given %s', (ids) => {
            const { call, queue } = setup();
            call(IPC.animeDownloadMissing, ids);
            expect(queue.downloadMissing).toHaveBeenCalledWith([]);
        });

        it('does not queue anything while the folder is being migrated, and queues again after', async () => {
            const { call, migrateFolder, queue } = setup();
            let finish: (response: AnimeMigrationResponse) => void = () => {
                return;
            };
            migrateFolder.mockReturnValueOnce(
                new Promise((resolve) => {
                    finish = resolve;
                })
            );
            const running = call(IPC.animeMigrateFolder);
            call(IPC.animeDownloadMissing, [1]);
            expect(queue.downloadMissing).not.toHaveBeenCalled();

            finish({ ok: false, reason: 'cancelled' });
            await running;
            call(IPC.animeDownloadMissing, [1]);
            expect(queue.downloadMissing).toHaveBeenCalledTimes(1);
        });
    });

    describe('renameSeries', () => {
        function withSeries() {
            const context = setup();
            const one = context.db.upsertAnime({ title: 'Frieren', query: 'frieren', searchIndex: 1 });
            const two = context.db.upsertAnime({ title: 'Frieren 2', query: 'frieren', searchIndex: 2 });
            const other = context.db.upsertAnime({ title: 'Pokemon', query: 'pokemon', searchIndex: 3 });
            context.db.setSeries(one.id, 'Frieren', 1);
            context.db.setSeries(two.id, 'Frieren', 2);
            context.db.setSeries(other.id, 'Journeys', 1);
            return { ...context, one, two, other };
        }

        it('renames the series of all the anime of the list, keeps their seasons and tells the screen once', () => {
            const { call, db, one, two, onLibraryChanged } = withSeries();
            expect(call(IPC.animeRenameSeries, [one.id, two.id], '  Sousou   no Frieren ')).toEqual({ ok: true });
            expect(db.getAnime(one.id)).toMatchObject({ series: 'Sousou no Frieren', season: 1 });
            expect(db.getAnime(two.id)).toMatchObject({ series: 'Sousou no Frieren', season: 2 });
            expect(onLibraryChanged).toHaveBeenCalledTimes(1);
        });

        it('refuses a season the other series has, saying which anime, which season and the next free one, and changes nothing', () => {
            const { call, db, one, two, onLibraryChanged } = withSeries();
            expect(call(IPC.animeRenameSeries, [one.id, two.id], 'journeys')).toEqual({ ok: false, reason: 'season-taken', anime: 'Frieren', season: 1, suggested: 2 });
            expect(db.getAnime(one.id)).toMatchObject({ series: 'Frieren', season: 1 });
            expect(db.getAnime(two.id)).toMatchObject({ series: 'Frieren', season: 2 });
            expect(onLibraryChanged).not.toHaveBeenCalled();
        });

        it('joins the other series when no season clashes, with the spelling it has', () => {
            const { call, db, one, two } = withSeries();
            db.setSeries(one.id, 'Frieren', 8);
            db.setSeries(two.id, 'Frieren', 9);
            expect(call(IPC.animeRenameSeries, [one.id, two.id], 'JOURNEYS')).toEqual({ ok: true });
            expect(db.getAnime(one.id)?.series).toBe('Journeys');
            expect(db.getAnime(two.id)?.series).toBe('Journeys');
        });

        it('gives the name to an anime that was on its own, as its first season', () => {
            const { call, db } = withSeries();
            const alone = db.upsertAnime({ title: 'Bleach', query: 'bleach', searchIndex: 4 });
            expect(call(IPC.animeRenameSeries, [alone.id], 'Bleach Classic')).toEqual({ ok: true });
            expect(db.getAnime(alone.id)).toMatchObject({ series: 'Bleach Classic', season: 1 });
        });

        it('writes again what is kept beside the downloaded episodes of every anime renamed, and only theirs', () => {
            const { call, db, one, two, refreshMetadata } = withSeries();
            const done = db.ensureEpisode(one.id, '1');
            db.markDone(done.id, '/lib/Frieren/Season 1/Episode 1/a.mp4', 1);
            const second = db.ensureEpisode(two.id, '1');
            db.markDone(second.id, '/lib/Frieren/Season 2/Episode 1/a.mp4', 1);
            db.ensureEpisode(two.id, '2');
            call(IPC.animeRenameSeries, [one.id, two.id], 'Renamed');
            expect(refreshMetadata.mock.calls).toEqual([[done.id], [second.id]]);
        });

        it.each([
            ['an empty name', '   '],
            ['a name that is too long', 'a'.repeat(101)],
            ['a name that is not text', 5],
            ['no name', undefined]
        ])('refuses %s, and changes nothing', (_name, name) => {
            const { call, db, one, onLibraryChanged } = withSeries();
            expect(call(IPC.animeRenameSeries, [one.id], name)).toEqual({ ok: false, reason: 'invalid' });
            expect(db.getAnime(one.id)).toMatchObject({ series: 'Frieren', season: 1 });
            expect(onLibraryChanged).not.toHaveBeenCalled();
        });

        it.each([[[]], [[999]], [['1']], [[0, -1, 1.5]], [null], [undefined], ['1,2']])('refuses the list %j, because it has no anime of the library', (ids) => {
            const { call, onLibraryChanged } = withSeries();
            expect(call(IPC.animeRenameSeries, ids, 'Renamed')).toEqual({ ok: false, reason: 'invalid' });
            expect(onLibraryChanged).not.toHaveBeenCalled();
        });

        it('ignores the ids that are not anime of the library and renames the others', () => {
            const { call, db, one } = withSeries();
            expect(call(IPC.animeRenameSeries, [999, '5', one.id, one.id], 'Renamed')).toEqual({ ok: true });
            expect(db.getAnime(one.id)?.series).toBe('Renamed');
        });
    });

    describe('openSeriesFolder', () => {
        function withSeasons(files: Array<[string, string]>) {
            const context = setup();
            const anime = context.db.upsertAnime({ title: 'Frieren', query: 'frieren', searchIndex: 1 });
            files.forEach(([number, path]) => {
                context.db.markDone(context.db.ensureEpisode(anime.id, number).id, path, 10);
            });
            return { ...context, anime };
        }

        it('opens the folder that holds the folders of the seasons of the series', () => {
            const { call, anime, openFolder } = withSeasons([['1', '/lib/Frieren/Season 1/Episode 1/Frieren Episode 1.mp4']]);
            call(IPC.animeOpenSeriesFolder, anime.id);
            expect(openFolder).toHaveBeenCalledTimes(1);
            expect(openFolder).toHaveBeenCalledWith('/lib/Frieren');
        });

        it('opens the folder of the anime itself when it is not in a folder of a season', () => {
            const { call, anime, openFolder } = withSeasons([['1', '/lib/Naruto/Episode 1/Naruto Episode 1.mp4']]);
            call(IPC.animeOpenSeriesFolder, anime.id);
            expect(openFolder).toHaveBeenCalledTimes(1);
            expect(openFolder).toHaveBeenCalledWith('/lib/Naruto');
        });

        it('does not open the folder of a season, which is what the folder of the anime is', () => {
            const { call, anime, openFolder } = withSeasons([['1', '/lib/Frieren/Season 2/Episode 1/Frieren Episode 1.mp4']]);
            call(IPC.animeOpenSeriesFolder, anime.id);
            expect(openFolder).not.toHaveBeenCalledWith('/lib/Frieren/Season 2');
            expect(openFolder).toHaveBeenCalledWith('/lib/Frieren');
        });

        it('skips an episode that is not downloaded to find a video', () => {
            const { call, db, anime, openFolder } = withSeasons([['2', '/lib/Frieren/Season 1/Episode 2/Frieren Episode 2.mp4']]);
            db.registerEpisodes(anime.id, ['1', '3']);
            call(IPC.animeOpenSeriesFolder, anime.id);
            expect(openFolder).toHaveBeenCalledWith('/lib/Frieren');
        });

        it('opens nothing for an anime with nothing downloaded, one that is not in the library or an invalid id', () => {
            const { call, db, anime, openFolder } = withSeasons([]);
            db.registerEpisodes(anime.id, ['1']);
            call(IPC.animeOpenSeriesFolder, anime.id);
            call(IPC.animeOpenSeriesFolder, 999);
            ['1', 0, -1, 1.5, null, undefined].forEach((id) => {
                call(IPC.animeOpenSeriesFolder, id);
            });
            expect(openFolder).not.toHaveBeenCalled();
        });
    });

    describe('openFolder', () => {
        function withAnime(files: Array<[string, string]>) {
            const context = setup();
            const anime = context.db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 1 });
            files.forEach(([number, path]) => {
                context.db.markDone(context.db.ensureEpisode(anime.id, number).id, path, 10);
            });
            return { ...context, anime };
        }

        it('opens the folder that holds the folders of the episodes', () => {
            const { call, anime, openFolder } = withAnime([['1', '/lib/Naruto/Episode 1/Naruto Episode 1.mp4'], ['2', '/lib/Naruto/Episode 2/Naruto Episode 2.mp4']]);
            call(IPC.animeOpenFolder, anime.id);
            expect(openFolder).toHaveBeenCalledTimes(1);
            expect(openFolder).toHaveBeenCalledWith('/lib/Naruto');
        });

        it('opens the folder of the videos downloaded before each episode had its own', () => {
            const { call, anime, openFolder } = withAnime([['1', '/lib/Naruto/Naruto Episode 1.mp4']]);
            call(IPC.animeOpenFolder, anime.id);
            expect(openFolder).toHaveBeenCalledWith('/lib/Naruto');
        });

        it('skips an episode that is not downloaded to find a video', () => {
            const { call, db, anime, openFolder } = withAnime([['2', '/lib/Naruto/Episode 2/Naruto Episode 2.mp4']]);
            db.ensureEpisode(anime.id, '1');
            call(IPC.animeOpenFolder, anime.id);
            expect(openFolder).toHaveBeenCalledWith('/lib/Naruto');
        });

        it('opens nothing for an anime with nothing downloaded, one that is not in the library or an invalid id', () => {
            const { call, db, anime, openFolder } = withAnime([]);
            db.ensureEpisode(anime.id, '1');
            call(IPC.animeOpenFolder, anime.id);
            call(IPC.animeOpenFolder, 999);
            ['1', 0, -1, 1.5, null, undefined].forEach((id) => {
                call(IPC.animeOpenFolder, id);
            });
            expect(openFolder).not.toHaveBeenCalled();
        });
    });

    describe('removeEpisode', () => {
        function withEpisode() {
            const context = setup();
            const anime = context.db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 1 });
            const episode = context.db.ensureEpisode(anime.id, '1');
            context.db.markDone(episode.id, '/lib/Naruto/Naruto Episode 1.mp4', 10);
            return { ...context, episode };
        }

        it('forgets the job, removes the record and always deletes the video and its subtitles', () => {
            const { call, db, episode, queue, removeFiles, removeFolders, onLibraryChanged, subtitles } = withEpisode();
            call(IPC.animeRemoveEpisode, episode.id);

            expect(queue.forget).toHaveBeenCalledWith([episode.id]);
            expect(subtitles.forgetGenerations).toHaveBeenCalledTimes(1);
            expect(subtitles.forgetGenerations).toHaveBeenCalledWith([episode.id]);
            expect(db.getEpisode(episode.id)).toBeNull();
            expect(removeFiles).toHaveBeenCalledWith([
                '/lib/Naruto/Naruto Episode 1.mp4',
                '/lib/Naruto/Naruto Episode 1.vtt',
                '/lib/Naruto/pullwave.json'
            ]);
            expect(removeFolders).not.toHaveBeenCalled();
            expect(onLibraryChanged).toHaveBeenCalledTimes(1);
        });

        it('forgets the job while the episode is still in the library, so the queue can find the folder of its partial file', () => {
            const { call, db, queue } = setup();
            const anime = db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 1 });
            const episode = db.ensureEpisode(anime.id, '1');
            db.markPaused(episode.id);
            const seen: Array<string | null> = [];
            queue.forget.mockImplementation((ids: number[]) => {
                seen.push(...ids.map((id) => {
                    return db.getEpisode(id)?.status ?? null;
                }));
            });

            call(IPC.animeRemoveEpisode, episode.id);

            expect(seen).toEqual(['paused']);
            expect(db.getEpisode(episode.id)).toBeNull();
        });

        it('deletes every subtitle of the episode that is on the disk', () => {
            const folder = makeTempDir();
            ['a.mp4', 'a.vtt', 'a.subtitle-Japanese.vtt', 'a.import-mine.vtt', 'b.vtt'].forEach((name) => {
                writeFileSync(join(folder, name), 'x');
            });
            const { call, db, removeFiles } = setup(true, process.platform);
            const episode = db.ensureEpisode(db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 1 }).id, '1');
            db.markDone(episode.id, join(folder, 'a.mp4'), 10);
            call(IPC.animeRemoveEpisode, episode.id);
            const removed = (removeFiles.mock.calls[0]?.[0] as string[]).sort();
            expect(removed).toEqual([join(folder, 'a.mp4'), join(folder, 'a.vtt'), join(folder, 'a.subtitle-Japanese.vtt'), join(folder, 'a.import-mine.vtt'), join(folder, 'pullwave.json')].sort());
        });

        it('also removes the folder of the episode, once it is empty, when the video is in one', () => {
            const { call, db, removeFiles, removeFolders, removeEmptyFolders } = setup();
            const anime = db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 1 });
            const episode = db.ensureEpisode(anime.id, '1');
            db.markDone(episode.id, '/lib/Naruto/Episode 1/Naruto Episode 1.mp4', 10);
            call(IPC.animeRemoveEpisode, episode.id);

            expect(removeFiles).toHaveBeenCalledWith([
                '/lib/Naruto/Episode 1/Naruto Episode 1.mp4',
                '/lib/Naruto/Episode 1/Naruto Episode 1.vtt',
                '/lib/Naruto/Episode 1/pullwave.json'
            ]);
            expect(removeEmptyFolders).toHaveBeenCalledTimes(1);
            expect(removeEmptyFolders).toHaveBeenCalledWith(['/lib/Naruto/Episode 1']);
            expect(removeFolders).not.toHaveBeenCalled();
        });

        it('leaves the folder alone when the video is not in a folder of its episode', () => {
            const { call, episode, removeEmptyFolders } = withEpisode();
            call(IPC.animeRemoveEpisode, episode.id);
            expect(removeEmptyFolders).not.toHaveBeenCalled();
        });

        it('has no file to delete for an episode that was never downloaded', () => {
            const { call, db, removeFiles, removeEmptyFolders } = setup();
            const episode = db.ensureEpisode(db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 1 }).id, '1');
            call(IPC.animeRemoveEpisode, episode.id);
            expect(db.getEpisode(episode.id)).toBeNull();
            expect(removeFiles).not.toHaveBeenCalled();
            expect(removeEmptyFolders).not.toHaveBeenCalled();
        });
    });

    describe('removeAnime', () => {
        it('forgets the jobs while the anime is still in the library, so the queue can find the folders of the partial files', () => {
            const { call, db, queue } = setup();
            const anime = db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 1 });
            const episode = db.ensureEpisode(anime.id, '1');
            db.markPaused(episode.id);
            const seen: Array<string | null> = [];
            queue.forget.mockImplementation((ids: number[]) => {
                seen.push(...ids.map((id) => {
                    return db.getEpisode(id)?.status ?? null;
                }));
            });

            call(IPC.animeRemoveAnime, anime.id);

            expect(seen).toEqual(['paused']);
            expect(db.getAnime(anime.id)).toBeNull();
        });

        it('forgets the jobs, removes the anime, deletes every video and subtitle and then its folder', () => {
            const { call, db, queue, removeFiles, removeFolders, onLibraryChanged, subtitles } = setup();
            const anime = db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 1 });
            const first = db.ensureEpisode(anime.id, '1');
            const second = db.ensureEpisode(anime.id, '2');
            db.ensureEpisode(anime.id, '3');
            db.markDone(first.id, '/lib/Naruto/1.mp4', 1);
            db.markDone(second.id, '/lib/Naruto/2.mkv', 1);

            call(IPC.animeRemoveAnime, anime.id);

            expect(queue.forget).toHaveBeenCalledWith([first.id, second.id, 3]);
            expect(subtitles.forgetGenerations).toHaveBeenCalledTimes(1);
            expect(subtitles.forgetGenerations).toHaveBeenCalledWith([first.id, second.id, 3]);
            expect(db.getAnime(anime.id)).toBeNull();
            expect(removeFiles).toHaveBeenCalledWith([
                '/lib/Naruto/1.mp4',
                '/lib/Naruto/1.vtt',
                '/lib/Naruto/pullwave.json',
                '/lib/Naruto/2.mkv',
                '/lib/Naruto/2.vtt',
                '/lib/Naruto/pullwave.json'
            ]);
            expect(removeFolders).toHaveBeenCalledWith(['/lib/Naruto']);
            expect(onLibraryChanged).toHaveBeenCalledTimes(1);
        });

        it('removes the empty folders that are left, also when the folder of the anime was renamed', () => {
            const { call, db, removeEmptyFolders } = setup();
            const anime = db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 1 });
            db.markDone(db.ensureEpisode(anime.id, '1').id, '/media/My Naruto/Episode 1/Naruto Episode 1.mp4', 1);
            db.markDone(db.ensureEpisode(anime.id, '2').id, '/media/My Naruto/Episode 2/Naruto Episode 2.mp4', 1);
            db.markDone(db.ensureEpisode(anime.id, '3').id, '/media/Old/Naruto Episode 3.mp4', 1);
            call(IPC.animeRemoveAnime, anime.id);
            expect(removeEmptyFolders).toHaveBeenCalledTimes(1);
            expect(removeEmptyFolders).toHaveBeenCalledWith(['/media/My Naruto/Episode 1', '/media/My Naruto/Episode 2', '/media/My Naruto']);
        });

        it('has no empty folder to remove for an anime that has nothing downloaded', () => {
            const { call, db, removeEmptyFolders } = setup();
            const anime = db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 1 });
            db.ensureEpisode(anime.id, '1');
            call(IPC.animeRemoveAnime, anime.id);
            expect(removeEmptyFolders).toHaveBeenCalledWith([]);
        });

        it('never removes whole the folder that holds the seasons of the other anime of the series', () => {
            const { call, db, removeFolders, removeEmptyFolders, removeFiles } = setup();
            const first = db.upsertAnime({ title: 'Bleach', query: 'bleach', searchIndex: 1 });
            const second = db.upsertAnime({ title: 'Bleach Season 2', query: 'bleach', searchIndex: 2 });
            db.markDone(db.ensureEpisode(first.id, '1').id, '/lib/Bleach/Season 1/Episode 1/Bleach Episode 1.mp4', 1);
            db.markDone(db.ensureEpisode(second.id, '1').id, '/lib/Bleach/Season 2/Episode 1/Bleach Season 2 Episode 1.mp4', 1);
            db.setSeries(first.id, 'Bleach', 1);
            db.setSeries(second.id, 'Bleach', 2);

            call(IPC.animeRemoveAnime, first.id);

            expect(removeFiles).toHaveBeenCalledWith([
                '/lib/Bleach/Season 1/Episode 1/Bleach Episode 1.mp4',
                '/lib/Bleach/Season 1/Episode 1/Bleach Episode 1.vtt',
                '/lib/Bleach/Season 1/Episode 1/pullwave.json'
            ]);
            expect(removeFolders).toHaveBeenCalledWith([]);
            expect(removeEmptyFolders).toHaveBeenCalledWith(['/lib/Bleach/Season 1/Episode 1', '/lib/Bleach/Season 1', '/lib/Bleach']);
            expect(db.getAnime(second.id)).not.toBeNull();
        });

        it('removes the folder of an anime on its own that has the name of a series only when no other anime has files in it', () => {
            const { call, db, removeFolders } = setup();
            const alone = db.upsertAnime({ title: 'Bleach', query: 'bleach', searchIndex: 1 });
            db.markDone(db.ensureEpisode(alone.id, '1').id, '/lib/Bleach/Naruto Episode 1.mp4', 1);
            call(IPC.animeRemoveAnime, alone.id);
            expect(removeFolders).toHaveBeenCalledWith(['/lib/Bleach']);
        });

        it('keeps the folder with the name of the anime when a season of another anime has files in it', () => {
            const { call, db, removeFolders } = setup();
            const alone = db.upsertAnime({ title: 'Bleach', query: 'bleach', searchIndex: 1 });
            const season = db.upsertAnime({ title: 'Bleach Season 2', query: 'bleach', searchIndex: 2 });
            db.markDone(db.ensureEpisode(alone.id, '1').id, '/lib/Bleach/Episode 1/Bleach Episode 1.mp4', 1);
            db.markDone(db.ensureEpisode(season.id, '1').id, '/lib/Bleach/Season 2/Episode 1/Bleach Season 2 Episode 1.mp4', 1);
            db.setSeries(season.id, 'Bleach', 2);
            call(IPC.animeRemoveAnime, alone.id);
            expect(removeFolders).toHaveBeenCalledWith([]);
        });

        it('also removes the folder of an anime that has nothing downloaded', () => {
            const { call, db, removeFiles, removeFolders } = setup();
            const anime = db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 1 });
            db.ensureEpisode(anime.id, '1');
            call(IPC.animeRemoveAnime, anime.id);
            expect(removeFiles).toHaveBeenCalledWith([]);
            expect(removeFolders).toHaveBeenCalledWith(['/lib/Naruto']);
        });

        it('never removes a folder that is not named after the anime', () => {
            const { call, db, removeFolders } = setup();
            const anime = db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 1 });
            db.markDone(db.ensureEpisode(anime.id, '1').id, '/home/me/Videos/1.mp4', 1);
            call(IPC.animeRemoveAnime, anime.id);
            expect(removeFolders).toHaveBeenCalledWith(['/lib/Naruto']);
        });

        it('does nothing for an anime that does not exist', () => {
            const { call, queue, removeFiles, removeFolders, onLibraryChanged } = setup();
            call(IPC.animeRemoveAnime, 99);
            expect(queue.forget).not.toHaveBeenCalled();
            expect(removeFiles).not.toHaveBeenCalled();
            expect(removeFolders).not.toHaveBeenCalled();
            expect(onLibraryChanged).not.toHaveBeenCalled();
        });
    });

    describe('watching without downloading', () => {
        const request = { query: ' -d naruto ', index: 2, episode: '4' };

        it('finds the video and opens a stream for it', async () => {
            const { call, resolveStream, streams } = setup();
            expect(await call(IPC.animeStreamOpen, request)).toEqual({ ok: true, stream: { sessionId: 's1', url: 'pullwave-stream://p/s1/abc', subtitleUrl: null } });
            expect(resolveStream).toHaveBeenCalledWith({ query: 'd naruto', index: 2, episode: '4' });
            expect(streams.create).toHaveBeenCalledWith({ url: 'https://cdn.example/master.m3u8', subtitleUrl: null, referer: 'https://embed.example/', subtitles: [] });
        });

        it('passes on the servers to leave out, and nothing else that is sent in their place', async () => {
            const { call, resolveStream } = setup();
            await call(IPC.animeStreamOpen, { ...request, skipServers: ['1080p A', 5, '', 'a|b', 'a\nb', 'x'.repeat(200), '720p B'] });
            await call(IPC.animeStreamOpen, { ...request, skipServers: 'all' });
            expect(resolveStream.mock.calls).toEqual([[{ query: 'd naruto', index: 2, episode: '4', skipServers: ['1080p A', '720p B'] }], [{ query: 'd naruto', index: 2, episode: '4' }]]);
        });

        it('asks for the stream by the id of the source, and leaves out one that is not an id', async () => {
            const { call, resolveStream } = setup();
            await call(IPC.animeStreamOpen, { query: 'd naruto', index: 2, episode: '4', sourceId: '20:miruro:20' });
            await call(IPC.animeStreamOpen, { query: 'd naruto', index: 2, episode: '4', sourceId: '$(x)' });
            expect(resolveStream.mock.calls).toEqual([[{ query: 'd naruto', index: 2, episode: '4', sourceId: '20:miruro:20' }], [{ query: 'd naruto', index: 2, episode: '4' }]]);
        });

        it('refuses an invalid request without asking ani-cli', async () => {
            const { call, resolveStream } = setup();
            const refusal = { ok: false, error: { code: 'INVALID_SELECTION', raw: 'The search, the position or the episode is invalid.' } };
            expect(await call(IPC.animeStreamOpen, { ...request, query: '&&&' })).toEqual(refusal);
            expect(await call(IPC.animeStreamOpen, { ...request, index: 0 })).toEqual(refusal);
            expect(await call(IPC.animeStreamOpen, { ...request, index: '2' })).toEqual(refusal);
            expect(await call(IPC.animeStreamOpen, { ...request, episode: '1-3' })).toEqual(refusal);
            expect(await call(IPC.animeStreamOpen, null)).toEqual(refusal);
            expect(resolveStream).not.toHaveBeenCalled();
        });

        it('passes on an error and treats a cancellation as one', async () => {
            const { call, resolveStream, streams } = setup();
            resolveStream.mockResolvedValueOnce({ status: 'error', error: { code: 'NO_SOURCES', raw: 'No sources found for dub!' } });
            expect(await call(IPC.animeStreamOpen, request)).toEqual({ ok: false, error: { code: 'NO_SOURCES', raw: 'No sources found for dub!' } });
            resolveStream.mockResolvedValueOnce({ status: 'cancelled' });
            expect(await call(IPC.animeStreamOpen, request)).toEqual({ ok: false, error: { code: 'UNKNOWN', raw: 'The request was cancelled.' } });
            expect(streams.create).not.toHaveBeenCalled();
        });

        it('closes the stream of a session', () => {
            const { call, streams } = setup();
            call(IPC.animeStreamClose, 's1');
            expect(streams.close).toHaveBeenCalledWith('s1');
        });

        it('ignores a session id that is not text or is empty', () => {
            const { call, streams } = setup();
            call(IPC.animeStreamClose, 5);
            call(IPC.animeStreamClose, '');
            call(IPC.animeStreamClose, undefined);
            expect(streams.close).not.toHaveBeenCalled();
        });
    });

    describe('the library', () => {
        it('says which downloaded episodes have lost their file', () => {
            const { call, db, missing } = setup();
            const anime = db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 1 });
            db.markDone(db.ensureEpisode(anime.id, '1').id, '/lib/Naruto/a.mp4', 1);
            db.markDone(db.ensureEpisode(anime.id, '2').id, '/lib/Naruto/b.mp4', 1);
            db.ensureEpisode(anime.id, '3');
            db.markFailed(db.ensureEpisode(anime.id, '4').id, 'error', null);
            missing.add('/lib/Naruto/b.mp4');
            missing.add('/lib/Naruto/never-recorded.mp4');

            const [listed] = call(IPC.animeLibrary) as Array<{ episodes: Array<{ number: string; fileMissing: boolean }> }>;
            expect(
                listed?.episodes.map((episode) => {
                    return [episode.number, episode.fileMissing];
                })
            ).toEqual([
                ['1', false],
                ['2', true],
                ['3', false],
                ['4', false]
            ]);
        });

        it('gives one anime as the library lists it, with which of its downloaded episodes lost their file', () => {
            const { call, db, missing } = setup();
            const naruto = db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 1 });
            const bleach = db.upsertAnime({ title: 'Bleach', query: 'bleach', searchIndex: 1 });
            db.markDone(db.ensureEpisode(naruto.id, '1').id, '/lib/Naruto/a.mp4', 1);
            db.markDone(db.ensureEpisode(naruto.id, '2').id, '/lib/Naruto/b.mp4', 1);
            db.ensureEpisode(bleach.id, '1');
            missing.add('/lib/Naruto/b.mp4');

            const listed = (call(IPC.animeLibrary) as LibraryAnime[]).find((anime) => {
                return anime.id === naruto.id;
            });
            const entry = call(IPC.animeLibraryEntry, naruto.id) as LibraryAnime;
            expect(entry).toEqual(listed);
            expect(
                entry.episodes.map((episode) => {
                    return [episode.number, episode.fileMissing];
                })
            ).toEqual([
                ['1', false],
                ['2', true]
            ]);
        });

        it('gives null for an anime that is not in the library, and for an id that is not a whole positive number', () => {
            const { call, db } = setup();
            const anime = db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 1 });
            const read = vi.spyOn(db, 'getLibraryAnime');
            expect(call(IPC.animeLibraryEntry, anime.id + 100)).toBeNull();
            expect(read).toHaveBeenCalledWith(anime.id + 100);
            read.mockClear();
            [0, -1, 1.5, '1', null, undefined].forEach((value) => {
                expect(call(IPC.animeLibraryEntry, value)).toBeNull();
            });
            expect(read).not.toHaveBeenCalled();
        });
    });

    describe('importLibrary', () => {
        it('puts the folder into the library and tells the screen the library changed', async () => {
            const { call, importLibrary, onLibraryChanged } = setup();
            const result: AnimeImportResponse = { ok: true, added: 3, relinked: 1, skipped: 2, ignored: 4 };
            importLibrary.mockResolvedValueOnce(result);
            expect(await call(IPC.animeImportLibrary)).toEqual(result);
            expect(importLibrary).toHaveBeenCalledTimes(1);
            expect(onLibraryChanged).toHaveBeenCalledTimes(1);
        });

        it('does not tell the screen when the user gave up', async () => {
            const { call, onLibraryChanged } = setup();
            expect(await call(IPC.animeImportLibrary)).toEqual({ ok: false, reason: 'cancelled' });
            expect(onLibraryChanged).not.toHaveBeenCalled();
        });
    });

    describe('checkAudio', () => {
        it('looks at the audio of the library and tells the screen the library changed', async () => {
            const { call, checkAudio, onLibraryChanged } = setup();
            const result: AnimeAudioCheckResponse = { ok: true, checked: 5, withoutAudio: 2, unreadable: 1, unreadableIds: [7], missing: 3 };
            checkAudio.mockResolvedValueOnce(result);

            expect(await call(IPC.animeCheckAudio)).toEqual(result);

            expect(checkAudio).toHaveBeenCalledTimes(1);
            expect(onLibraryChanged).toHaveBeenCalledTimes(1);
        });

        it('does not tell the screen when a check is going on already', async () => {
            const { call, checkAudio, onLibraryChanged } = setup();
            checkAudio.mockResolvedValueOnce({ ok: false, reason: 'busy' });

            expect(await call(IPC.animeCheckAudio)).toEqual({ ok: false, reason: 'busy' });

            expect(onLibraryChanged).not.toHaveBeenCalled();
        });
    });

    describe('repairEpisodes', () => {
        it('repairs the episodes it is given, each once and only the ones that are ids, and tells the screen the library changed', async () => {
            const { call, repairEpisodes, onLibraryChanged } = setup();
            const result: AnimeRepairResponse = { ok: true, repaired: 2, failed: 1, skipped: 0 };
            repairEpisodes.mockResolvedValueOnce(result);

            expect(await call(IPC.animeRepairEpisodes, [5, 7, 5, '4', 0, -1, 1.5, null, {}, 9])).toEqual(result);

            expect(repairEpisodes).toHaveBeenCalledTimes(1);
            expect(repairEpisodes).toHaveBeenCalledWith([5, 7, 9]);
            expect(onLibraryChanged).toHaveBeenCalledTimes(1);
        });

        it.each([[undefined], [null], ['5'], [{}], [7]])('repairs nothing for what is not a list (%j)', async (input) => {
            const { call, repairEpisodes } = setup();

            await call(IPC.animeRepairEpisodes, input);

            expect(repairEpisodes).toHaveBeenCalledWith([]);
        });

        it('does not tell the screen when a repair is going on already', async () => {
            const { call, repairEpisodes, onLibraryChanged } = setup();
            repairEpisodes.mockResolvedValueOnce({ ok: false, reason: 'busy' });

            expect(await call(IPC.animeRepairEpisodes, [1])).toEqual({ ok: false, reason: 'busy' });

            expect(onLibraryChanged).not.toHaveBeenCalled();
        });
    });

    describe('migrateFolder', () => {
        const MOVED: AnimeMigrationResponse = { ok: true, episodes: 3, files: 6, destination: '/new/anime' };

        it('migrates and tells the screen the library changed', async () => {
            const { call, migrateFolder, onLibraryChanged } = setup();
            migrateFolder.mockResolvedValueOnce(MOVED);
            expect(await call(IPC.animeMigrateFolder)).toEqual(MOVED);
            expect(migrateFolder).toHaveBeenCalledTimes(1);
            expect(onLibraryChanged).toHaveBeenCalledTimes(1);
        });

        it.each(['cancelled', 'same', 'inside', 'conflict', 'failed'] as const)('does not tell the screen when it answers %s', async (reason) => {
            const { call, migrateFolder, onLibraryChanged } = setup();
            migrateFolder.mockResolvedValueOnce({ ok: false, reason });
            expect(await call(IPC.animeMigrateFolder)).toEqual({ ok: false, reason });
            expect(onLibraryChanged).not.toHaveBeenCalled();
        });

        it('refuses while an episode is being downloaded, without asking for a folder', async () => {
            const { call, queue, migrateFolder, onLibraryChanged } = setup();
            queue.pendingCount.mockReturnValue(1);
            expect(await call(IPC.animeMigrateFolder)).toEqual({ ok: false, reason: 'busy' });
            expect(migrateFolder).not.toHaveBeenCalled();
            expect(onLibraryChanged).not.toHaveBeenCalled();
        });

        it('refuses a second migration while one is running, and accepts one again after it', async () => {
            const { call, migrateFolder } = setup();
            let finish: (response: AnimeMigrationResponse) => void = () => {
                return;
            };
            migrateFolder.mockReturnValueOnce(
                new Promise((resolve) => {
                    finish = resolve;
                })
            );
            const running = call(IPC.animeMigrateFolder);
            expect(await call(IPC.animeMigrateFolder)).toEqual({ ok: false, reason: 'busy' });
            expect(migrateFolder).toHaveBeenCalledTimes(1);

            finish(MOVED);
            expect(await running).toEqual(MOVED);

            migrateFolder.mockResolvedValueOnce(MOVED);
            expect(await call(IPC.animeMigrateFolder)).toEqual(MOVED);
            expect(migrateFolder).toHaveBeenCalledTimes(2);
        });

        it('accepts another migration after one that failed with an error', async () => {
            const { call, migrateFolder } = setup();
            migrateFolder.mockRejectedValueOnce(new Error('boom'));
            await expect(call(IPC.animeMigrateFolder)).rejects.toThrow('boom');
            migrateFolder.mockResolvedValueOnce(MOVED);
            expect(await call(IPC.animeMigrateFolder)).toEqual(MOVED);
        });

        it('does not queue downloads while it runs, and queues them again after', async () => {
            const { call, migrateFolder, queue } = setup();
            let finish: (response: AnimeMigrationResponse) => void = () => {
                return;
            };
            migrateFolder.mockReturnValueOnce(
                new Promise((resolve) => {
                    finish = resolve;
                })
            );
            const running = call(IPC.animeMigrateFolder);
            const request = { title: 'Naruto', query: 'naruto', index: 1, episodes: ['1'] };
            expect(call(IPC.animeDownload, request)).toEqual({ ok: false, message: 'The anime folder is being migrated. Try again when it is done.' });
            expect(queue.enqueue).not.toHaveBeenCalled();

            finish(MOVED);
            await running;
            expect(call(IPC.animeDownload, request)).toMatchObject({ ok: true });
            expect(queue.enqueue).toHaveBeenCalledTimes(1);
        });
    });

    it('saves the progress of an episode and ignores an invalid update', () => {
        const { call, db, refreshMetadata } = setup();
        const episode = db.ensureEpisode(db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 1 }).id, '1');
        call(IPC.animeProgress, { episodeId: episode.id, positionSeconds: 30, durationSeconds: 1400, watched: false });
        expect(db.getEpisode(episode.id)).toMatchObject({ positionSeconds: 30, durationSeconds: 1400, watched: false });
        expect(refreshMetadata).toHaveBeenCalledTimes(1);
        expect(refreshMetadata).toHaveBeenCalledWith(episode.id);

        call(IPC.animeProgress, { episodeId: episode.id, positionSeconds: -1, durationSeconds: 1400, watched: true });
        expect(db.getEpisode(episode.id)).toMatchObject({ positionSeconds: 30, watched: false });
        expect(refreshMetadata).toHaveBeenCalledTimes(1);
    });
});

describe('registerAnimeHandlers the releases of an anime', () => {
    function addAnime(context: ReturnType<typeof setup>): number {
        return context.db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 1 }).id;
    }

    it.each([['complete' as const], ['ongoing' as const]])('keeps what the user says: %s, and tells the library changed', (override) => {
        const context = setup();
        const id = addAnime(context);

        expect(context.call(IPC.animeSetAiring, id, override)).toBeUndefined();

        expect(context.db.getAnime(id)?.airing).toEqual({ status: null, override, complete: override === 'complete' });
        expect(context.onLibraryChanged).toHaveBeenCalledTimes(1);
    });

    it('goes back to following AniList when null is given', () => {
        const context = setup();
        const id = addAnime(context);
        context.db.saveAiring(id, 20, 'finished');
        context.db.setAiringOverride(id, 'ongoing');

        context.call(IPC.animeSetAiring, id, null);

        expect(context.db.getAnime(id)?.airing).toEqual({ status: 'finished', override: null, complete: true });
        expect(context.onLibraryChanged).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['an id that is not a number', '1', 'complete'],
        ['an id below 1', 0, 'complete'],
        ['an id that is not an integer', 1.5, 'complete'],
        ['no id', undefined, 'complete'],
        ['a choice that is not one of the two', 1, 'done'],
        ['a choice that is not text', 1, 5],
        ['no choice', 1, undefined]
    ])('changes nothing for %s', (_label, id, override) => {
        const context = setup();
        addAnime(context);

        context.call(IPC.animeSetAiring, id, override);

        expect(context.db.getAnime(1)?.airing).toEqual({ status: null, override: null, complete: false });
        expect(context.onLibraryChanged).not.toHaveBeenCalled();
    });

    it('changes nothing for an anime that is not in the library', () => {
        const context = setup();

        context.call(IPC.animeSetAiring, 99, 'complete');

        expect(context.onLibraryChanged).not.toHaveBeenCalled();
    });
});

describe('registerAnimeHandlers updates', () => {
    const FOUND: AnimeCheckResponse = { ok: true, count: 2, titles: ['Naruto'], failed: 1, skipped: 0 };

    it('lists the episodes that arrived, the newest first, from the library', () => {
        const { call, db } = setup();
        const anime = db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 1 });
        db.registerEpisodesBaseline(anime.id, ['1']);
        db.registerNewEpisodes(anime.id, ['1', '2'], 'manual');

        expect(call(IPC.animeUpdates)).toEqual([
            { id: 1, animeId: anime.id, animeTitle: 'Naruto', episodeId: db.getEpisodeByNumber(anime.id, '2')?.id, episodeNumber: '2', foundAt: 5, origin: 'manual', status: 'idle' }
        ]);
    });

    it('lists nothing when nothing arrived', () => {
        expect(setup().call(IPC.animeUpdates)).toEqual([]);
    });

    it('clears the list and leaves the episodes in the library', () => {
        const { call, db } = setup();
        const anime = db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 1 });
        db.registerEpisodesBaseline(anime.id, []);
        db.registerNewEpisodes(anime.id, ['1'], 'auto');

        expect(call(IPC.animeUpdatesClear)).toBeUndefined();

        expect(db.updates()).toEqual([]);
        expect(db.getLibraryAnime(anime.id)?.episodes).toHaveLength(1);
    });

    it('checks every anime of the library, as the user asking for it, when no anime is given', async () => {
        const { call, updates } = setup();
        updates.checkNow.mockResolvedValueOnce(FOUND);

        expect(await call(IPC.animeCheckNew, null)).toEqual(FOUND);

        expect(updates.checkNow).toHaveBeenCalledTimes(1);
        expect(updates.checkNow).toHaveBeenCalledWith('manual');
        expect(updates.checkAnime).not.toHaveBeenCalled();
    });

    it('checks one anime when its id is given', async () => {
        const { call, updates } = setup();
        updates.checkAnime.mockResolvedValueOnce(FOUND);

        expect(await call(IPC.animeCheckNew, 7)).toEqual(FOUND);

        expect(updates.checkAnime).toHaveBeenCalledTimes(1);
        expect(updates.checkAnime).toHaveBeenCalledWith(7);
        expect(updates.checkNow).not.toHaveBeenCalled();
    });

    it('says no check is going on when none is', () => {
        const { call, updates } = setup();

        expect(call(IPC.animeCheckState)).toEqual({ running: false, origin: null, done: 0, total: 0, current: null });
        expect(updates.state).toHaveBeenCalledTimes(1);
    });

    it('says how far the check that is going on is', () => {
        const { call, updates } = setup();
        updates.state.mockReturnValue({ running: true, origin: 'auto', done: 12, total: 200, current: 'Naruto' });

        expect(call(IPC.animeCheckState)).toEqual({ running: true, origin: 'auto', done: 12, total: 200, current: 'Naruto' });
    });

    it.each([
        ['zero', 0],
        ['a negative number', -3],
        ['a number that is not an integer', 1.5],
        ['text', '7'],
        ['nothing', undefined],
        ['an object', { id: 7 }]
    ])('refuses %s as the anime to check, and asks the source about nothing', async (_label, input) => {
        const { call, updates } = setup();

        expect(await call(IPC.animeCheckNew, input)).toEqual({ ok: false, error: { code: 'UNKNOWN', message: 'The anime is invalid.' } });

        expect(updates.checkNow).not.toHaveBeenCalled();
        expect(updates.checkAnime).not.toHaveBeenCalled();
    });
});

describe('registerAnimeHandlers schedule', () => {
    const request = { from: 1_700_000_000, to: 1_700_086_400, refresh: false };

    it('asks the resolver for the day with the request as it came and gives its answer back', async () => {
        const { call, schedule } = setup();
        const entries = [
            {
                anilistId: 154587,
                title: 'Sousou no Frieren',
                english: 'Frieren: Beyond Journey\'s End',
                romaji: 'Sousou no Frieren',
                names: ['Sousou no Frieren', 'Frieren: Beyond Journey\'s End'],
                episode: 12,
                airingAt: 1_700_040_000,
                coverUrl: 'https://img.example/frieren.jpg'
            }
        ];
        schedule.list.mockResolvedValueOnce({ ok: true, entries });

        expect(await call(IPC.animeSchedule, request)).toEqual({ ok: true, entries });
        expect(schedule.list).toHaveBeenCalledTimes(1);
        expect(schedule.list).toHaveBeenCalledWith(request);
    });

    it('gives the error of the resolver back as it is', async () => {
        const { call, schedule } = setup();
        const error = { code: 'NETWORK', raw: 'AniList answered with status 429.' };
        schedule.list.mockResolvedValueOnce({ ok: false, error: { code: 'NETWORK', raw: error.raw } });

        expect(await call(IPC.animeSchedule, request)).toEqual({ ok: false, error });
        expect(schedule.list).toHaveBeenCalledWith(request);
    });

    it.each([
        ['nothing', undefined],
        ['text', 'today'],
        ['a stretch that ends where it starts', { ...request, to: request.from }]
    ])('refuses %s without asking the resolver', async (_name, input) => {
        const { call, schedule } = setup();

        expect(await call(IPC.animeSchedule, input)).toEqual({ ok: false, error: { code: 'INVALID_SELECTION', raw: 'The stretch of time is invalid.' } });
        expect(schedule.list).not.toHaveBeenCalled();
    });
});

describe('parseScheduleRequest', () => {
    const valid = { from: 1_700_000_000, to: 1_700_086_400, refresh: false };

    it('accepts a valid request as it is', () => {
        expect(parseScheduleRequest(valid)).toEqual(valid);
    });

    it('keeps the refresh that was asked for', () => {
        expect(parseScheduleRequest({ ...valid, refresh: true })).toEqual({ ...valid, refresh: true });
    });

    it.each([undefined, null, 'true', 1, 0, {}])('does not refresh when the refresh is %s', (refresh) => {
        expect(parseScheduleRequest({ from: valid.from, to: valid.to, refresh })).toEqual({ ...valid, refresh: false });
    });

    it('keeps only the two moments and the refresh', () => {
        expect(parseScheduleRequest({ ...valid, other: 1 })).toEqual(valid);
    });

    it('accepts the longest stretch that can still be a week', () => {
        const longest = { from: valid.from, to: valid.from + MAX_SCHEDULE_SPAN_SECONDS, refresh: false };
        expect(parseScheduleRequest(longest)).toEqual(longest);
        expect(MAX_SCHEDULE_SPAN_SECONDS).toBe(8 * 24 * 60 * 60);
    });

    it('does not take a stretch longer than that', () => {
        expect(parseScheduleRequest({ from: valid.from, to: valid.from + MAX_SCHEDULE_SPAN_SECONDS + 1 })).toBeNull();
    });

    it.each([
        ['null', null],
        ['a number', 5],
        ['an empty object', {}],
        ['a start that is not a number', { ...valid, from: '1700000000' }],
        ['an end that is not a number', { ...valid, to: '1700086400' }],
        ['a start with decimals', { ...valid, from: 1_700_000_000.5 }],
        ['an end with decimals', { ...valid, to: 1_700_086_400.5 }],
        ['a start before the epoch', { from: 0, to: 100 }],
        ['an end equal to the start', { ...valid, to: valid.from }],
        ['an end before the start', { ...valid, to: valid.from - 1 }],
        ['no start', { to: valid.to }],
        ['no end', { from: valid.from }]
    ])('does not take %s', (_name, input) => {
        expect(parseScheduleRequest(input)).toBeNull();
    });
});

describe('registerAnimeHandlers covers', () => {
    it('looks the cover up by the title and gives the address back', async () => {
        const { call, covers } = setup();

        expect(await call(IPC.animeCover, "Frieren: Beyond Journey's End")).toBe('https://s4.anilist.co/cover.jpg');
        expect(covers.find).toHaveBeenCalledTimes(1);
        expect(covers.find).toHaveBeenCalledWith("Frieren: Beyond Journey's End");
    });

    it('gives null when there is no cover', async () => {
        const { call, covers } = setup();
        covers.find.mockResolvedValueOnce(null);

        expect(await call(IPC.animeCover, 'Unknown anime')).toBeNull();
    });

    it('cleans the title: the spaces around it go, and it is cut to the size every name has', async () => {
        const { call, covers } = setup();

        await call(IPC.animeCover, '  Naruto  ');
        await call(IPC.animeCover, 'x'.repeat(MAX_TEXT_LENGTH + 50));

        expect(covers.find.mock.calls).toEqual([['Naruto'], ['x'.repeat(MAX_TEXT_LENGTH)]]);
    });

    it.each([['nothing', undefined], ['null', null], ['a number', 5], ['an empty title', ''], ['only spaces', '   '], ['an object', {}]])('does not look up %s', async (_name, title) => {
        const { call, covers } = setup();

        expect(await call(IPC.animeCover, title)).toBeNull();
        expect(covers.find).not.toHaveBeenCalled();
    });

    it('passes on the failure when the cover could not be asked for, so the screen can tell', async () => {
        const { call, covers } = setup();
        covers.find.mockRejectedValueOnce(new Error('AniList answered with status 500.'));

        await expect(call(IPC.animeCover, 'Naruto')).rejects.toThrow('AniList answered with status 500.');
    });
});

describe('registerAnimeHandlers where the section does not exist', () => {
    it('answers that it is unsupported and does nothing else', async () => {
        const ipc = makeIpc();
        registerAnimeHandlers(ipc.ipcMain, null);
        const unsupported = { code: 'UNKNOWN', raw: 'The anime section is only available on Linux.' };

        expect(ipc.channels()).toEqual(ANIME_CHANNELS);
        expect(ipc.call(IPC.animeSubtitleJobs)).toEqual({ translations: [], generations: [] });
        expect(ipc.call(IPC.animeStatus)).toEqual({ supported: false, available: false, aniCli: null });
        expect(ipc.call(IPC.animeSearch, 'naruto')).toEqual({ ok: false, error: unsupported });
        expect(ipc.call(IPC.animeEpisodes, 'naruto', 1)).toEqual({ ok: false, error: unsupported });
        expect(ipc.call(IPC.animeDownload, {})).toEqual({ ok: false, message: unsupported.raw });
        expect(ipc.call(IPC.animeSchedule, { from: 1, to: 2, refresh: false })).toEqual({ ok: false, error: unsupported });
        expect(ipc.call(IPC.animeCover, 'Naruto')).toBeNull();
        expect(ipc.call(IPC.animeUpdates)).toEqual([]);
        expect(ipc.call(IPC.animeUpdatesClear)).toBeUndefined();
        expect(ipc.call(IPC.animeSetAiring, 1, 'complete')).toBeUndefined();
        expect(ipc.call(IPC.animeCheckState)).toEqual({ running: false, origin: null, done: 0, total: 0, current: null });
        expect(ipc.call(IPC.animeCheckNew, null)).toEqual({ ok: false, error: { code: 'UNKNOWN', message: unsupported.raw } });
        expect(ipc.call(IPC.animeLibrary)).toEqual([]);
        expect(ipc.call(IPC.animeLibraryEntry, 1)).toBeNull();
        expect(ipc.call(IPC.animeJobs)).toEqual([]);
        expect(ipc.call(IPC.animeQueueHeld)).toBe(false);
        expect(ipc.call(IPC.animeHistoryList)).toEqual([]);
        expect(ipc.call(IPC.animeStreamOpen, {})).toEqual({ ok: false, error: unsupported });
        expect(ipc.call(IPC.animeImportLibrary)).toEqual({ ok: false, reason: 'cancelled' });
        expect(ipc.call(IPC.animeMigrateFolder)).toEqual({ ok: false, reason: 'failed' });
        expect(ipc.call(IPC.animeSetSeries, 1, 'Frieren', 1)).toEqual({ ok: false, reason: 'invalid' });
        expect(ipc.call(IPC.animeAddToLibrary, {})).toEqual({ ok: false, reason: 'invalid' });
        expect(ipc.call(IPC.animeRenameSeries, [1], 'Frieren')).toEqual({ ok: false, reason: 'invalid' });
        expect(ipc.call(IPC.animeCheckAudio)).toEqual({ ok: false, reason: 'unsupported' });
        expect(ipc.call(IPC.animeRepairEpisodes, [1])).toEqual({ ok: false, reason: 'unsupported' });
        expect(ipc.call(IPC.animeSubtitles, 1)).toEqual([]);
        expect(ipc.call(IPC.animeSubtitleImport, 1)).toEqual({ ok: false, reason: 'missing' });
        expect(ipc.call(IPC.animeSubtitleDelete, 1, 'translated-Spanish')).toEqual({ ok: false, reason: 'missing' });
        expect(ipc.call(IPC.animeSubtitlesCheck, 1)).toEqual({ ok: false, reason: 'missing' });
        expect(ipc.call(IPC.animeSubtitleTranslate, { episodeId: 1, trackId: null, language: 'Spanish' })).toEqual({ ok: false, reason: 'missing' });
        expect(ipc.call(IPC.animeSubtitleTranslateEstimate, { episodeId: 1, trackId: null })).toEqual({ ok: false, reason: 'missing' });
        expect(ipc.call(IPC.animeSubtitleTranslateMany, { episodeIds: [1], language: 'Spanish' })).toBe(0);
        expect(ipc.call(IPC.animeSubtitleTranslatable, [1])).toEqual({ language: 'Portuguese (Brazil)', episodeIds: [] });
        expect(ipc.call(IPC.animeSubtitleGenerate, { episodeId: 1, audioLanguage: 'Japanese', language: 'Spanish' })).toEqual({ ok: false, reason: 'missing' });
        expect(ipc.call(IPC.animeSubtitleGenerateEstimate, 1)).toEqual({ ok: false, reason: 'missing' });
        expect(ipc.call(IPC.animeSubtitleGenerateMany, { episodeIds: [1], audioLanguage: 'Japanese', language: 'Spanish' })).toEqual({ ok: false, reason: 'missing' });
        expect(ipc.call(IPC.animeSubtitleGeneratable, [1])).toEqual([]);
        expect(ipc.call(IPC.animeSubtitleGenerateSetup, { audioLanguage: 'Japanese', language: 'Spanish' })).toEqual({ ok: false, reason: 'missing' });
        expect(ipc.call(IPC.animeSubtitleGenerateRetry, 1)).toEqual({ ok: false, reason: 'missing' });
        [IPC.animeSubtitleGenerateCancel, IPC.animeSubtitleGenerateResume, IPC.animeSubtitleGenerateDismiss, IPC.animeSubtitleTranslateCancel, IPC.animeCancel, IPC.animeRetry, IPC.animeStopAutoRetry, IPC.animeRedownload, IPC.animeRedownloadMany, IPC.animePause, IPC.animeResume, IPC.animeClearFinished, IPC.animePauseAll, IPC.animeResumeAll, IPC.animePauseAnimes, IPC.animeResumeAnimes, IPC.animeCancelAnimes, IPC.animeRemoveEpisode, IPC.animeRemoveAnime, IPC.animeOpenFolder, IPC.animeOpenSeriesFolder, IPC.animeDownloadMissing, IPC.animeProgress, IPC.animeStreamClose, IPC.animeHistoryRecord, IPC.animeHistoryRemove, IPC.animeHistoryClear].forEach((channel) => {
            expect(ipc.call(channel, 1)).toBeUndefined();
        });
    });
});

describe('parseDownloadRequest', () => {
    const valid = { title: 'Naruto', query: 'naruto', index: 1, episodes: ['1'] };

    it('keeps the id of the source when it is one, and leaves it out otherwise', () => {
        expect(parseDownloadRequest({ ...valid, sourceId: 'nisekoi-false-love-season-2-605' })).toEqual({ ...valid, sourceId: 'nisekoi-false-love-season-2-605' });
        expect(parseDownloadRequest({ ...valid, sourceId: 'naruto_1' })).toMatchObject({ sourceId: 'naruto_1' });
        ['', 5, null, undefined, {}, '-bad-1', 'has space-1', 'x'.repeat(250), '../../etc'].forEach((sourceId) => {
            expect(parseDownloadRequest({ ...valid, sourceId })).toEqual(valid);
        });
    });

    it('accepts a valid request and cleans it', () => {
        expect(parseDownloadRequest(valid)).toEqual({ title: 'Naruto', query: 'naruto', index: 1, episodes: ['1'] });
        expect(parseDownloadRequest({ ...valid, title: '  Naruto  ', episodes: ['1', '1.5', '1'] })).toEqual({
            title: 'Naruto',
            query: 'naruto',
            index: 1,
            episodes: ['1', '1.5']
        });
    });

    it('carries the name the anime is shown with only when it is given, and leaves it out otherwise', () => {
        expect(parseDownloadRequest({ ...valid, series: 'Bleach', season: 4, seasonName: 'The Conflict' })).toMatchObject({ series: 'Bleach', season: 4, seasonName: 'The Conflict' });
        expect(Object.keys(parseDownloadRequest({ ...valid, series: 'Bleach', season: 4 }) as object)).not.toContain('seasonName');
        expect(parseDownloadRequest({ ...valid, series: 'Bleach', season: 4, seasonName: '' })).toMatchObject({ seasonName: null });
        expect(parseDownloadRequest({ ...valid, series: 'Bleach', season: 4, seasonName: 'a'.repeat(61) })).toBe('The series, the order or the name is invalid.');
    });

    it('carries the series and the season, cleaned, when both are given', () => {
        expect(parseDownloadRequest({ ...valid, series: '  Frieren   Beyond ', season: 3 })).toEqual({
            title: 'Naruto',
            query: 'naruto',
            index: 1,
            episodes: ['1'],
            series: 'Frieren Beyond',
            season: 3
        });
    });

    it('cuts a very long title', () => {
        expect(parseDownloadRequest({ ...valid, title: 'a'.repeat(500) })).toMatchObject({ title: 'a'.repeat(MAX_TEXT_LENGTH) });
    });

    it('needs a title and a usable query', () => {
        const message = 'The anime name is missing.';
        expect(parseDownloadRequest({ ...valid, title: '   ' })).toBe(message);
        expect(parseDownloadRequest({ ...valid, title: 3 })).toBe(message);
        expect(parseDownloadRequest({ ...valid, query: '&&&' })).toBe(message);
        expect(parseDownloadRequest({ ...valid, query: undefined })).toBe(message);
        expect(parseDownloadRequest(undefined)).toBe(message);
        expect(parseDownloadRequest('naruto')).toBe(message);
    });

    it('takes no audio: one that comes with the request is left out (the anime are the subtitled ones)', () => {
        expect(parseDownloadRequest({ ...valid, audio: 'dub' })).toEqual(parseDownloadRequest(valid));
        expect('audio' in (parseDownloadRequest({ ...valid, audio: 'dub' }) as object)).toBe(false);
    });

    it('needs a valid position', () => {
        const message = 'The position of the anime in the search is invalid.';
        expect(parseDownloadRequest({ ...valid, index: 0 })).toBe(message);
        expect(parseDownloadRequest({ ...valid, index: '1' })).toBe(message);
        expect(parseDownloadRequest({ ...valid, index: 1.5 })).toBe(message);
    });

    it('needs valid episodes, and not too many', () => {
        const message = 'The episodes are invalid.';
        expect(parseDownloadRequest({ ...valid, episodes: [] })).toBe(message);
        expect(parseDownloadRequest({ ...valid, episodes: 'all' })).toBe(message);
        expect(parseDownloadRequest({ ...valid, episodes: ['1', '-d'] })).toBe(message);
        expect(parseDownloadRequest({ ...valid, episodes: [1] })).toBe(message);
        const many = Array.from({ length: MAX_EPISODES_PER_REQUEST + 1 }, (_value, position) => {
            return String(position + 1);
        });
        expect(parseDownloadRequest({ ...valid, episodes: many })).toBe(message);
        expect(parseDownloadRequest({ ...valid, episodes: many.slice(0, MAX_EPISODES_PER_REQUEST) })).toMatchObject({ episodes: many.slice(0, MAX_EPISODES_PER_REQUEST) });
    });
});

describe('parseProgress', () => {
    const valid = { episodeId: 3, positionSeconds: 12.5, durationSeconds: 1400, watched: true };

    it('accepts a valid update', () => {
        expect(parseProgress(valid)).toEqual(valid);
        expect(parseProgress({ ...valid, positionSeconds: 0, durationSeconds: 0 })).toEqual({ ...valid, positionSeconds: 0, durationSeconds: 0 });
    });

    it('rejects everything else', () => {
        expect(parseProgress(null)).toBeNull();
        expect(parseProgress('x')).toBeNull();
        expect(parseProgress({ ...valid, episodeId: 0 })).toBeNull();
        expect(parseProgress({ ...valid, episodeId: '3' })).toBeNull();
        expect(parseProgress({ ...valid, positionSeconds: '1' })).toBeNull();
        expect(parseProgress({ ...valid, durationSeconds: undefined })).toBeNull();
        expect(parseProgress({ ...valid, watched: 1 })).toBeNull();
        expect(parseProgress({ ...valid, positionSeconds: Number.NaN })).toBeNull();
        expect(parseProgress({ ...valid, durationSeconds: Number.POSITIVE_INFINITY })).toBeNull();
        expect(parseProgress({ ...valid, positionSeconds: -1 })).toBeNull();
        expect(parseProgress({ ...valid, durationSeconds: -1 })).toBeNull();
    });
});

describe('the history of the anime section', () => {
    const opened = { title: 'Naruto', query: 'naruto', index: 2, episode: null };

    it('starts empty', () => {
        expect(setup().call(IPC.animeHistoryList)).toEqual([]);
    });

    it('keeps what the screen records, most recent first', () => {
        const { call } = setup();
        call(IPC.animeHistoryRecord, opened);
        call(IPC.animeHistoryRecord, { title: 'Bleach', query: 'bleach', index: 0, episode: '12' });

        expect(call(IPC.animeHistoryList)).toEqual([
            { id: 2, title: 'Bleach', query: 'bleach', searchIndex: 0, episode: '12', openedAt: 5, watchedAt: 5 },
            { id: 1, title: 'Naruto', query: 'naruto', searchIndex: 2, episode: null, openedAt: 5, watchedAt: null }
        ]);
    });

    it('does not keep what is invalid', () => {
        const { call, db } = setup();
        [null, 'x', { ...opened, title: '  ' }, { ...opened, query: '--' }, { ...opened, index: -1 }, { ...opened, index: 1.5 }, { ...opened, index: '2' }, { ...opened, episode: 'abc' }].forEach((input) => {
            call(IPC.animeHistoryRecord, input);
        });
        expect(db.listHistory()).toEqual([]);
    });

    it('removes one entry by its id and ignores an invalid id', () => {
        const { call, db } = setup();
        call(IPC.animeHistoryRecord, opened);
        call(IPC.animeHistoryRecord, { ...opened, title: 'Bleach' });

        call(IPC.animeHistoryRemove, 0);
        call(IPC.animeHistoryRemove, '1');
        expect(db.listHistory()).toHaveLength(2);
        call(IPC.animeHistoryRemove, 1);
        expect(
            db.listHistory().map((entry) => {
                return entry.title;
            })
        ).toEqual(['Bleach']);
    });

    it('clears the history', () => {
        const { call, db } = setup();
        call(IPC.animeHistoryRecord, opened);
        call(IPC.animeHistoryClear);
        expect(db.listHistory()).toEqual([]);
    });
});

describe('deleting a translated subtitle', () => {
    it('delegates valid requests, refreshes metadata only on success and rejects invalid episodeId or trackId', () => {
        const { call, subtitles, refreshMetadata } = setup();
        subtitles.deleteTranslated.mockReturnValueOnce({ ok: true, tracks: [{ id: 'subtitle-English', label: 'English', kind: 'source' }] });

        expect(call(IPC.animeSubtitleDelete, 1, 'translated-Spanish')).toEqual({
            ok: true,
            tracks: [{ id: 'subtitle-English', label: 'English', kind: 'source' }]
        });
        expect(subtitles.deleteTranslated).toHaveBeenCalledWith(1, 'translated-Spanish');
        expect(refreshMetadata).toHaveBeenCalledTimes(1);
        expect(refreshMetadata).toHaveBeenCalledWith(1);

        subtitles.deleteTranslated.mockReturnValueOnce({ ok: false, reason: 'not-found' });
        expect(call(IPC.animeSubtitleDelete, 1, 'translated-French')).toEqual({ ok: false, reason: 'not-found' });
        expect(refreshMetadata).toHaveBeenCalledTimes(1);

        expect(call(IPC.animeSubtitleDelete, 0, 'translated-Spanish')).toEqual({ ok: false, reason: 'missing' });
        expect(call(IPC.animeSubtitleDelete, 1, '')).toEqual({ ok: false, reason: 'missing' });
        expect(call(IPC.animeSubtitleDelete, 1, 123)).toEqual({ ok: false, reason: 'missing' });
        expect(subtitles.deleteTranslated).toHaveBeenCalledTimes(2);
    });
});

describe('parseHistoryRequest', () => {
    const valid = { title: 'Naruto', query: 'naruto', index: 2, episode: '3' };

    it('accepts a valid request and cleans it', () => {
        expect(parseHistoryRequest(valid)).toEqual({ title: 'Naruto', query: 'naruto', index: 2, episode: '3' });
        expect(parseHistoryRequest({ ...valid, title: '  Naruto  ' })?.title).toBe('Naruto');
        expect(parseHistoryRequest({ ...valid, title: 'N'.repeat(MAX_TEXT_LENGTH + 20) })?.title).toHaveLength(MAX_TEXT_LENGTH);
    });

    it('takes a missing episode as none, and a position of 0 as unknown', () => {
        expect(parseHistoryRequest({ ...valid, episode: null })?.episode).toBeNull();
        expect(parseHistoryRequest({ ...valid, episode: undefined })?.episode).toBeNull();
        expect(parseHistoryRequest({ ...valid, index: 0 })?.index).toBe(0);
    });

    it('rejects everything else', () => {
        expect(parseHistoryRequest(null)).toBeNull();
        expect(parseHistoryRequest('x')).toBeNull();
        expect(parseHistoryRequest({ ...valid, title: '' })).toBeNull();
        expect(parseHistoryRequest({ ...valid, query: '' })).toBeNull();
        expect(parseHistoryRequest({ ...valid, audio: 'raw' })).toEqual(parseHistoryRequest(valid));
        expect(parseHistoryRequest({ ...valid, index: -1 })).toBeNull();
        expect(parseHistoryRequest({ ...valid, index: 1.5 })).toBeNull();
        expect(parseHistoryRequest({ ...valid, index: Number.NaN })).toBeNull();
        expect(parseHistoryRequest({ ...valid, index: '1' })).toBeNull();
        expect(parseHistoryRequest({ ...valid, episode: 'x' })).toBeNull();
        expect(parseHistoryRequest({ ...valid, episode: 3 })).toBeNull();
    });
});

describe('asSourceId and provider synchronization', () => {
    it('accepts Miruro composite IDs and legacy IDs while rejecting unsafe or malformed values', () => {
        expect(asSourceId('120377:594f4d862712c6b5d0247a30:42310')).toBe('120377:594f4d862712c6b5d0247a30:42310');
        expect(asSourceId('21:abc:')).toBe('21:abc:');
        expect(asSourceId('one-piece-100')).toBe('one-piece-100');
        expect(asSourceId(':leading')).toBeNull();
        expect(asSourceId('../escape')).toBeNull();
        expect(asSourceId('has space')).toBeNull();
        expect(asSourceId('')).toBeNull();
        expect(asSourceId('a'.repeat(202))).toBeNull();
        expect(asSourceId(123)).toBeNull();
    });

    it('preserves Miruro composite sourceId in parseDownloadRequest', () => {
        expect(
            parseDownloadRequest({
                title: 'Cyberpunk: Edgerunners',
                query: 'cyberpunk',
                index: 1,
                episodes: ['1'],
                sourceId: '120377:594f4d862712c6b5d0247a30:42310'
            })
        ).toEqual({
            title: 'Cyberpunk: Edgerunners',
            query: 'cyberpunk',
            index: 1,
            episodes: ['1'],
            sourceId: '120377:594f4d862712c6b5d0247a30:42310'
        });
    });

    it('synchronizes sourceProvider on status, library, entry, history, and download season checks', () => {
        const ipc = makeIpc();
        const db = new AnimeDb(':memory:', () => {
            return 5;
        });
        const old = db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 3, sourceId: 'naruto-1', sourceProvider: 'hianime.at' });
        db.setSeries(old.id, 'Naruto', 1);
        const sourceProvider = vi.fn(() => {
            return 'miruro.cx';
        });
        const base = setup();
        registerAnimeHandlers(ipc.ipcMain, {
            ...base.deps,
            db,
            sourceProvider
        });

        ipc.call(IPC.animeStatus);
        ipc.call(IPC.animeLibrary);
        ipc.call(IPC.animeLibraryEntry, old.id);
        ipc.call(IPC.animeHistoryList);
        ipc.call(IPC.animeHistoryRecord, { title: 'Naruto', query: 'naruto', index: 2, episode: '1' });
        const downloadRes = ipc.call(IPC.animeDownload, {
            title: 'Naruto',
            query: 'naruto',
            index: 1,
            episodes: ['2'],
            sourceId: '20:miruro:20',
            series: 'Naruto',
            season: 1
        });

        expect(sourceProvider).toHaveBeenCalledTimes(6);
        expect(downloadRes).toMatchObject({ ok: true });
        expect(db.listHistory()).toEqual([{ id: 1, title: 'Naruto', query: 'naruto', searchIndex: 2, episode: '1', openedAt: 5, watchedAt: 5 }]);
        db.close();
    });
});
