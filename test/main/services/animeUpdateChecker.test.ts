import type { AniError, AniRunResult, AnimeCheckState, AnimeNewEpisodes, AnimeSearchResult } from '@shared/anime';
import { IDLE_CHECK_STATE, MAX_AUTO_DOWNLOAD_EPISODES } from '@shared/anime';
import type { ResolvedStream } from '@main/services/aniStream';
import { AnimeDb } from '@main/services/animeDb';
import {
    AnimeUpdateChecker,
    BACKOFF_LIMIT_MS,
    CHECK_INTERVAL_MS,
    FINISHED_GRACE_MS,
    FIRST_CHECK_DELAY_MS,
    type AnimeUpdateCheckerDependencies
} from '@main/services/animeUpdateChecker';

const NOW = 1_700_000_000_000;
const NO_RESULTS: AniError = { code: 'NO_RESULTS', raw: 'No results found!' };
const NETWORK: AniError = { code: 'NETWORK', raw: 'curl: (6) Could not resolve host' };
const BLOCKED: AniError = { code: 'BLOCKED', raw: 'Blocked by cloudflare.' };
const NO_SOURCES: AniError = { code: 'NO_SOURCES', raw: 'No sources found for sub!' };
const NO_SERVERS: AniError = { code: 'NO_SERVERS', raw: 'No server left!' };
const NOT_RELEASED: AniError = { code: 'EPISODE_NOT_RELEASED', raw: 'Episode not released!' };
const CANCELLED: AniRunResult<ResolvedStream> = { status: 'cancelled' };
const STREAM: ResolvedStream = { url: 'https://cdn.example/index.m3u8', subtitleUrl: null, referer: 'https://embed.example/', subtitles: [] };

function numbers(first: number, last: number): string[] {
    return Array.from({ length: last - first + 1 }, (_value, position) => {
        return String(first + position);
    });
}

function done<T>(value: T): AniRunResult<T> {
    return { status: 'done', value };
}

function failed<T>(error: AniError): AniRunResult<T> {
    return { status: 'error', error };
}

interface Setup {
    db: AnimeDb;
    checker: AnimeUpdateChecker;
    results: Record<string, AnimeSearchResult[]>;
    lists: Record<string, string[]>;
    search: ReturnType<typeof vi.fn<AnimeUpdateCheckerDependencies['search']>>;
    episodes: ReturnType<typeof vi.fn<AnimeUpdateCheckerDependencies['episodes']>>;
    resolveStream: ReturnType<typeof vi.fn<AnimeUpdateCheckerDependencies['resolveStream']>>;
    download: ReturnType<typeof vi.fn<NonNullable<AnimeUpdateCheckerDependencies['download']>>>;
    onNewEpisodes: ReturnType<typeof vi.fn<(news: AnimeNewEpisodes) => void>>;
    onLibraryChanged: ReturnType<typeof vi.fn<() => void>>;
    flags: { enabled: boolean; autoDownload: boolean };
    addAnime: (title: string, query: string, searchIndex: number) => number;
}

function setup(overrides: Partial<AnimeUpdateCheckerDependencies> = {}, clock: { now: number } = { now: NOW }): Setup {
    const db = new AnimeDb(':memory:', () => {
        return clock.now;
    });
    const results: Record<string, AnimeSearchResult[]> = {};
    const lists: Record<string, string[]> = {};
    const flags = { enabled: true, autoDownload: false };
    const search = vi.fn<AnimeUpdateCheckerDependencies['search']>(async (query) => {
        const found = results[query];
        return found === undefined ? failed<AnimeSearchResult[]>(NO_RESULTS) : done(found);
    });
    const episodes = vi.fn<AnimeUpdateCheckerDependencies['episodes']>(async (query, index) => {
        const listed = lists[`${query}:${index}`];
        return listed === undefined ? failed<string[]>(NO_RESULTS) : done(listed);
    });
    const resolveStream = vi.fn<AnimeUpdateCheckerDependencies['resolveStream']>(async () => {
        return done(STREAM);
    });
    const download = vi.fn<NonNullable<AnimeUpdateCheckerDependencies['download']>>();
    const onNewEpisodes = vi.fn<(news: AnimeNewEpisodes) => void>();
    const onLibraryChanged = vi.fn<() => void>();
    const checker = new AnimeUpdateChecker({
        db,
        search,
        episodes,
        resolveStream,
        isEnabled: () => {
            return flags.enabled;
        },
        autoDownload: () => {
            return flags.autoDownload;
        },
        download,
        onNewEpisodes,
        onLibraryChanged,
        ...overrides
    });
    return {
        db,
        checker,
        results,
        lists,
        search,
        episodes,
        resolveStream,
        download,
        onNewEpisodes,
        onLibraryChanged,
        flags,
        addAnime: (title, query, searchIndex) => {
            return db.upsertAnime({ title, query, searchIndex }).id;
        }
    };
}

function readOnce(context: Setup, title: string, query: string, searchIndex: number, known: string[], listed: string[]): number {
    const id = context.addAnime(title, query, searchIndex);
    context.results[query] = [{ index: searchIndex, title }, { index: searchIndex + 10, title: `${title} Movie` }];
    context.lists[`${query}:${searchIndex}`] = known;
    context.db.registerEpisodesBaseline(id, known);
    context.lists[`${query}:${searchIndex}`] = listed;
    return id;
}

describe('AnimeUpdateChecker.checkNow', () => {
    describe('the first reading of the episodes of an anime', () => {
        it('only puts them in the library, as idle, and announces and downloads nothing', async () => {
            const context = setup();
            context.flags.autoDownload = true;
            const id = context.addAnime('Naruto', 'naruto', 2);
            context.results.naruto = [{ index: 1, title: 'Naruto Shippuden' }, { index: 2, title: 'Naruto (220 episodes)' }];
            context.lists['naruto:2'] = ['1', '2', '3'];

            const response = await context.checker.checkNow('auto');

            expect(response).toEqual({ ok: true, count: 0, titles: [], failed: 0, skipped: 0 });
            expect(
                context.db.getLibraryAnime(id)?.episodes.map((episode) => {
                    return [episode.number, episode.status, episode.addedAt];
                })
            ).toEqual([
                ['1', 'idle', null],
                ['2', 'idle', null],
                ['3', 'idle', null]
            ]);
            expect(context.db.hasEpisodesBaseline(id)).toBe(true);
            expect(context.db.updates()).toEqual([]);
            expect(context.download).not.toHaveBeenCalled();
            expect(context.onNewEpisodes).not.toHaveBeenCalled();
            expect(context.onLibraryChanged).not.toHaveBeenCalled();
        });

        it('asks for the search up to the place the anime was saved at, so one that is past the first page of the source is found', async () => {
            const context = setup();
            context.addAnime('Naruto', 'naruto', 45);
            context.results.naruto = [{ index: 44, title: 'Naruto Movie' }, { index: 45, title: 'Naruto' }];
            context.lists['naruto:45'] = ['1'];

            await context.checker.checkNow('auto');

            expect(context.search).toHaveBeenCalledTimes(1);
            expect(context.search).toHaveBeenCalledWith('naruto', 45);
            expect(context.episodes).toHaveBeenCalledTimes(1);
            expect(context.episodes).toHaveBeenCalledWith('naruto', 45, undefined);
        });

        it('asks ani-cli for the search of the anime, and for the episodes of the place it has in the results', async () => {
            const context = setup();
            context.addAnime('Naruto', 'naruto', 2);
            context.results.naruto = [{ index: 1, title: 'Naruto Shippuden' }, { index: 2, title: 'Naruto (220 episodes)' }];
            context.lists['naruto:2'] = ['1'];

            await context.checker.checkNow('auto');

            expect(context.search).toHaveBeenCalledTimes(1);
            expect(context.search).toHaveBeenCalledWith('naruto', 2);
            expect(context.episodes).toHaveBeenCalledTimes(1);
            expect(context.episodes).toHaveBeenCalledWith('naruto', 2, undefined);
        });

        it('leaves the episodes the library already has as they are', async () => {
            const context = setup();
            const id = context.addAnime('Naruto', 'naruto', 1);
            const episode = context.db.ensureEpisode(id, '1');
            context.db.markDone(episode.id, '/lib/Naruto/Naruto Episode 1.mp4', 1024);
            context.results.naruto = [{ index: 1, title: 'Naruto' }, { index: 2, title: 'Naruto Movie' }];
            context.lists['naruto:1'] = ['1', '2'];

            await context.checker.checkNow('auto');

            expect(context.db.getEpisode(episode.id)).toMatchObject({ status: 'done', filePath: '/lib/Naruto/Naruto Episode 1.mp4' });
            expect(context.db.getEpisodeByNumber(id, '2')).toMatchObject({ status: 'idle', addedAt: null });
        });
    });

    describe('the episodes that came after', () => {
        it('puts the new ones in the library as idle with the time they arrived, lists them as updates and tells the screen', async () => {
            const context = setup();
            const id = readOnce(context, 'Naruto', 'naruto', 1, ['1', '2'], ['1', '2', '3', '4']);

            const response = await context.checker.checkNow('auto');

            expect(response).toEqual({ ok: true, count: 2, titles: ['Naruto'], failed: 0, skipped: 0 });
            expect(
                context.db.getLibraryAnime(id)?.episodes.map((episode) => {
                    return [episode.number, episode.status, episode.addedAt];
                })
            ).toEqual([
                ['1', 'idle', null],
                ['2', 'idle', null],
                ['3', 'idle', NOW],
                ['4', 'idle', NOW]
            ]);
            expect(
                context.db.updates().map((entry) => {
                    return [entry.animeTitle, entry.episodeNumber, entry.origin];
                })
            ).toEqual([
                ['Naruto', '4', 'auto'],
                ['Naruto', '3', 'auto']
            ]);
            expect(context.onNewEpisodes).toHaveBeenCalledTimes(1);
            expect(context.onNewEpisodes).toHaveBeenCalledWith({ count: 2, titles: ['Naruto'] });
            expect(context.onLibraryChanged).toHaveBeenCalledTimes(1);
        });

        it('keeps the origin of a check the user asked for', async () => {
            const context = setup();
            readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1', '2']);

            await context.checker.checkNow('manual');

            expect(context.db.updates()[0]).toMatchObject({ episodeNumber: '2', origin: 'manual' });
        });

        it('says nothing and writes nothing when the source lists no episode the library lacks', async () => {
            const context = setup();
            readOnce(context, 'Naruto', 'naruto', 1, ['1', '2'], ['1', '2']);

            const response = await context.checker.checkNow('auto');

            expect(response).toEqual({ ok: true, count: 0, titles: [], failed: 0, skipped: 0 });
            expect(context.db.updates()).toEqual([]);
            expect(context.onNewEpisodes).not.toHaveBeenCalled();
            expect(context.onLibraryChanged).not.toHaveBeenCalled();
        });

        it('does not find the same episode new a second time', async () => {
            const context = setup();
            readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1', '2']);

            await context.checker.checkNow('auto');
            const second = await context.checker.checkNow('auto');

            expect(second).toMatchObject({ count: 0, titles: [] });
            expect(context.db.updates()).toHaveLength(1);
            expect(context.onNewEpisodes).toHaveBeenCalledTimes(1);
        });

        it('adds the new episodes of every anime together, and tells the screen once', async () => {
            const context = setup();
            readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1', '2']);
            readOnce(context, 'Bleach', 'bleach', 2, ['1', '2'], ['1', '2', '3', '4']);
            readOnce(context, 'Gintama', 'gintama', 3, ['1'], ['1']);

            const response = await context.checker.checkNow('auto');

            expect(response).toEqual({ ok: true, count: 3, titles: ['Bleach', 'Naruto'], failed: 0, skipped: 0 });
            expect(context.onNewEpisodes).toHaveBeenCalledTimes(1);
            expect(context.onNewEpisodes).toHaveBeenCalledWith({ count: 3, titles: ['Bleach', 'Naruto'] });
            expect(context.onLibraryChanged).toHaveBeenCalledTimes(1);
        });

        it('puts an episode with a decimal number in the library like any other', async () => {
            const context = setup();
            const id = readOnce(context, 'Naruto', 'naruto', 1, ['1', '2'], ['1', '2', '2.5']);

            await context.checker.checkNow('auto');

            expect(context.db.getEpisodeByNumber(id, '2.5')).toMatchObject({ status: 'idle', addedAt: NOW });
        });
    });

    describe('downloading what is found', () => {
        it('queues the new episodes of the anime, by number, when the setting asks for it', async () => {
            const context = setup();
            context.flags.autoDownload = true;
            const id = readOnce(context, 'Naruto', 'naruto', 1, ['1', '2'], ['1', '2', '3', '4']);

            await context.checker.checkNow('auto');

            expect(context.download).toHaveBeenCalledTimes(1);
            expect(context.download).toHaveBeenCalledWith(id, ['3', '4']);
        });

        it('queues what a check the user asked for finds too', async () => {
            const context = setup();
            context.flags.autoDownload = true;
            const id = readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1', '2']);

            await context.checker.checkNow('manual');

            expect(context.download).toHaveBeenCalledWith(id, ['2']);
        });

        it('queues nothing when the setting does not ask for it, but the episodes are in the library', async () => {
            const context = setup();
            context.flags.autoDownload = false;
            const id = readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1', '2']);

            await context.checker.checkNow('auto');

            expect(context.download).not.toHaveBeenCalled();
            expect(context.db.getEpisodeByNumber(id, '2')).toMatchObject({ status: 'idle' });
        });

        it('reads the setting at every check', async () => {
            const context = setup();
            const id = readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1', '2']);
            await context.checker.checkNow('auto');
            expect(context.download).not.toHaveBeenCalled();

            context.flags.autoDownload = true;
            context.lists['naruto:1'] = ['1', '2', '3'];
            await context.checker.checkNow('auto');

            expect(context.download).toHaveBeenCalledTimes(1);
            expect(context.download).toHaveBeenCalledWith(id, ['3']);
        });

        it('does not need a way to download to find episodes', async () => {
            const context = setup({ download: undefined, autoDownload: undefined });
            readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1', '2']);

            const response = await context.checker.checkNow('auto');

            expect(response).toMatchObject({ count: 1, titles: ['Naruto'] });
        });

        it(`queues them all when there are ${MAX_AUTO_DOWNLOAD_EPISODES} of an anime, a season`, async () => {
            const context = setup();
            context.flags.autoDownload = true;
            const id = readOnce(context, 'Frieren', 'frieren', 1, ['1'], numbers(1, 1 + MAX_AUTO_DOWNLOAD_EPISODES));

            const response = await context.checker.checkNow('auto');

            expect(response).toMatchObject({ count: MAX_AUTO_DOWNLOAD_EPISODES });
            expect(context.download).toHaveBeenCalledWith(id, numbers(2, 1 + MAX_AUTO_DOWNLOAD_EPISODES));
        });

        it(`checks and adds at most ${MAX_AUTO_DOWNLOAD_EPISODES} new episodes per check, leaving the rest for the next check`, async () => {
            const context = setup();
            context.flags.autoDownload = true;
            const id = readOnce(context, 'One Piece', 'one piece', 1, ['1'], numbers(1, 2 + MAX_AUTO_DOWNLOAD_EPISODES));

            const first = await context.checker.checkNow('auto');

            expect(first).toEqual({ ok: true, count: MAX_AUTO_DOWNLOAD_EPISODES, titles: ['One Piece'], failed: 0, skipped: 0 });
            expect(context.resolveStream).toHaveBeenCalledTimes(MAX_AUTO_DOWNLOAD_EPISODES);
            expect(context.download).toHaveBeenCalledTimes(1);
            expect(context.download).toHaveBeenCalledWith(id, numbers(2, 1 + MAX_AUTO_DOWNLOAD_EPISODES));
            expect(context.db.getLibraryAnime(id)?.episodes).toHaveLength(MAX_AUTO_DOWNLOAD_EPISODES + 1);
            expect(context.db.updates()).toHaveLength(MAX_AUTO_DOWNLOAD_EPISODES);
            expect(context.onNewEpisodes).toHaveBeenCalledWith({ count: MAX_AUTO_DOWNLOAD_EPISODES, titles: ['One Piece'] });

            const second = await context.checker.checkNow('auto');

            expect(second).toEqual({ ok: true, count: 1, titles: ['One Piece'], failed: 0, skipped: 0 });
            expect(context.resolveStream).toHaveBeenCalledTimes(MAX_AUTO_DOWNLOAD_EPISODES + 1);
            expect(context.resolveStream).toHaveBeenLastCalledWith({ query: 'one piece', index: 1, episode: String(2 + MAX_AUTO_DOWNLOAD_EPISODES) });
            expect(context.download).toHaveBeenLastCalledWith(id, [String(2 + MAX_AUTO_DOWNLOAD_EPISODES)]);
            expect(context.db.getLibraryAnime(id)?.episodes).toHaveLength(MAX_AUTO_DOWNLOAD_EPISODES + 2);
        });

        it('applies the limit to each anime on its own', async () => {
            const context = setup();
            context.flags.autoDownload = true;
            const small = readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1', '2']);
            const big = readOnce(context, 'One Piece', 'one piece', 2, ['1'], numbers(1, 2 + MAX_AUTO_DOWNLOAD_EPISODES));

            const response = await context.checker.checkNow('auto');

            expect(response).toEqual({
                ok: true,
                count: 1 + MAX_AUTO_DOWNLOAD_EPISODES,
                titles: ['Naruto', 'One Piece'],
                failed: 0,
                skipped: 0
            });
            expect(context.resolveStream).toHaveBeenCalledTimes(1 + MAX_AUTO_DOWNLOAD_EPISODES);
            expect(context.download.mock.calls).toEqual([
                [small, ['2']],
                [big, numbers(2, 1 + MAX_AUTO_DOWNLOAD_EPISODES)]
            ]);
        });

        it('does not check more than the cap when the setting does not ask for downloads', async () => {
            const context = setup();
            readOnce(context, 'One Piece', 'one piece', 1, ['1'], numbers(1, 2 + MAX_AUTO_DOWNLOAD_EPISODES));

            const response = await context.checker.checkNow('auto');

            expect(response).toEqual({ ok: true, count: MAX_AUTO_DOWNLOAD_EPISODES, titles: ['One Piece'], failed: 0, skipped: 0 });
            expect(context.resolveStream).toHaveBeenCalledTimes(MAX_AUTO_DOWNLOAD_EPISODES);
            expect(context.download).not.toHaveBeenCalled();
        });
    });

    describe('checking whether new episodes have a source', () => {
        it('does not ask for streams during the first reading of an anime', async () => {
            const context = setup();
            context.addAnime('Naruto', 'naruto', 1);
            context.results.naruto = [{ index: 1, title: 'Naruto' }];
            context.lists['naruto:1'] = ['1', '2', '3'];

            await context.checker.checkNow('auto');

            expect(context.resolveStream).not.toHaveBeenCalled();
        });

        it('does not ask for streams when there are no new episodes', async () => {
            const context = setup();
            readOnce(context, 'Naruto', 'naruto', 1, ['1', '2'], ['1', '2']);

            await context.checker.checkNow('auto');

            expect(context.resolveStream).not.toHaveBeenCalled();
        });

        it('passes the matched query, index, episode and sourceId to resolveStream', async () => {
            const context = setup();
            const id = context.db.upsertAnime({ title: 'Nisekoi', query: 'nisekoi', searchIndex: 1, sourceId: 'nisekoi-603' }).id;
            context.db.registerEpisodesBaseline(id, ['1']);
            context.results.nisekoi = [{ index: 2, title: 'Nisekoi', sourceId: 'nisekoi-603' }];
            context.lists['nisekoi:2'] = ['1', '2'];

            await context.checker.checkNow('auto');

            expect(context.resolveStream.mock.calls).toEqual([[{ query: 'nisekoi', index: 2, episode: '2', sourceId: 'nisekoi-603' }]]);
        });

        it('checks duplicate episode numbers in the listing only once', async () => {
            const context = setup();
            const id = readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1', '2', '2']);

            const response = await context.checker.checkNow('auto');

            expect(response).toEqual({ ok: true, count: 1, titles: ['Naruto'], failed: 0, skipped: 0 });
            expect(context.resolveStream.mock.calls).toEqual([[{ query: 'naruto', index: 1, episode: '2' }]]);
            expect(context.db.getLibraryAnime(id)?.episodes).toHaveLength(2);
        });

        it.each([
            ['NO_SOURCES', NO_SOURCES],
            ['NO_SERVERS', NO_SERVERS],
            ['EPISODE_NOT_RELEASED', NOT_RELEASED]
        ])('does not add or download an episode when resolveStream reports %s', async (_label, error) => {
            const context = setup();
            context.flags.autoDownload = true;
            const id = readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1', '2']);
            context.resolveStream.mockResolvedValue(failed(error));

            const response = await context.checker.checkNow('auto');

            expect(response).toEqual({ ok: true, count: 0, titles: [], failed: 0, skipped: 0 });
            expect(context.db.getEpisodeByNumber(id, '2')).toBeNull();
            expect(context.db.updates()).toEqual([]);
            expect(context.download).not.toHaveBeenCalled();
            expect(context.onNewEpisodes).not.toHaveBeenCalled();
            expect(context.onLibraryChanged).not.toHaveBeenCalled();
        });

        it('does not add an episode without a source even when auto-download is turned off', async () => {
            const context = setup();
            context.flags.autoDownload = false;
            const id = readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1', '2']);
            context.resolveStream.mockResolvedValue(failed(NO_SOURCES));

            const response = await context.checker.checkNow('auto');

            expect(response).toEqual({ ok: true, count: 0, titles: [], failed: 0, skipped: 0 });
            expect(context.db.getEpisodeByNumber(id, '2')).toBeNull();
            expect(context.db.updates()).toEqual([]);
        });

        it('checks the skipped episode again on the next run and adds it once a source exists', async () => {
            const context = setup();
            context.flags.autoDownload = true;
            const id = readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1', '2']);
            context.resolveStream.mockResolvedValueOnce(failed(NO_SOURCES)).mockResolvedValueOnce(done(STREAM));

            const first = await context.checker.checkNow('auto');
            expect(first).toEqual({ ok: true, count: 0, titles: [], failed: 0, skipped: 0 });
            expect(context.db.getEpisodeByNumber(id, '2')).toBeNull();

            const second = await context.checker.checkNow('auto');
            expect(second).toEqual({ ok: true, count: 1, titles: ['Naruto'], failed: 0, skipped: 0 });
            expect(context.resolveStream.mock.calls).toEqual([
                [{ query: 'naruto', index: 1, episode: '2' }],
                [{ query: 'naruto', index: 1, episode: '2' }]
            ]);
            expect(context.db.getEpisodeByNumber(id, '2')).toMatchObject({ status: 'idle', addedAt: NOW });
            expect(context.download).toHaveBeenCalledWith(id, ['2']);
        });

        it('probes unprobed episodes ahead of previously unavailable ones so episodes past the cap are not starved', async () => {
            const context = setup();
            const id = readOnce(context, 'One Piece', 'one piece', 1, ['1'], numbers(1, 2 + MAX_AUTO_DOWNLOAD_EPISODES));
            const lastEpisode = String(2 + MAX_AUTO_DOWNLOAD_EPISODES);
            context.resolveStream.mockImplementation(async (request) => {
                return request.episode === lastEpisode ? done(STREAM) : failed<ResolvedStream>(NO_SOURCES);
            });

            const first = await context.checker.checkNow('auto');
            expect(first).toEqual({ ok: true, count: 0, titles: [], failed: 0, skipped: 0 });
            expect(context.resolveStream).toHaveBeenCalledTimes(MAX_AUTO_DOWNLOAD_EPISODES);

            const second = await context.checker.checkNow('auto');
            expect(second).toEqual({ ok: true, count: 1, titles: ['One Piece'], failed: 0, skipped: 0 });
            expect(context.resolveStream).toHaveBeenCalledTimes(2 * MAX_AUTO_DOWNLOAD_EPISODES);
            expect(context.resolveStream.mock.calls[MAX_AUTO_DOWNLOAD_EPISODES]).toEqual([{ query: 'one piece', index: 1, episode: lastEpisode }]);
            expect(context.db.getEpisodeByNumber(id, lastEpisode)).toMatchObject({ status: 'idle', addedAt: NOW });
        });

        it('adds only the new episodes that have a source when some do not', async () => {
            const context = setup();
            context.flags.autoDownload = true;
            const id = readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1', '2', '3', '4']);
            context.resolveStream.mockImplementation(async (request) => {
                return request.episode === '3' ? failed<ResolvedStream>(NO_SOURCES) : done(STREAM);
            });

            const response = await context.checker.checkNow('auto');

            expect(response).toEqual({ ok: true, count: 2, titles: ['Naruto'], failed: 0, skipped: 0 });
            expect(
                context.db.getLibraryAnime(id)?.episodes.map((episode) => {
                    return episode.number;
                })
            ).toEqual(['1', '2', '4']);
            expect(
                context.db.updates().map((entry) => {
                    return [entry.animeTitle, entry.episodeNumber, entry.origin];
                })
            ).toEqual([
                ['Naruto', '4', 'auto'],
                ['Naruto', '2', 'auto']
            ]);
            expect(context.download).toHaveBeenCalledWith(id, ['2', '4']);
            expect(context.onNewEpisodes).toHaveBeenCalledWith({ count: 2, titles: ['Naruto'] });
        });

        it.each([
            ['NETWORK error', failed<ResolvedStream>(NETWORK)],
            ['cancellation', CANCELLED]
        ])('saves confirmed episodes and reports failure when another candidate hits a %s', async (_label, failure) => {
            const context = setup();
            context.flags.autoDownload = true;
            const id = readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1', '2', '3', '4']);
            context.resolveStream.mockImplementation(async (request) => {
                return request.episode === '3' ? failure : done(STREAM);
            });

            const response = await context.checker.checkNow('auto');

            expect(response).toEqual({ ok: true, count: 2, titles: ['Naruto'], failed: 1, skipped: 0 });
            expect(
                context.db.getLibraryAnime(id)?.episodes.map((episode) => {
                    return episode.number;
                })
            ).toEqual(['1', '2', '4']);
            expect(context.download).toHaveBeenCalledWith(id, ['2', '4']);
            expect(context.onNewEpisodes).toHaveBeenCalledWith({ count: 2, titles: ['Naruto'] });
            expect(context.onLibraryChanged).toHaveBeenCalledTimes(1);
        });

        it('does not notify when probing fails and no episodes were confirmed', async () => {
            const context = setup();
            const id = readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1', '2']);
            context.resolveStream.mockResolvedValue(failed(NETWORK));

            const response = await context.checker.checkNow('auto');

            expect(response).toEqual({ ok: true, count: 0, titles: [], failed: 1, skipped: 0 });
            expect(context.db.getEpisodeByNumber(id, '2')).toBeNull();
            expect(context.onNewEpisodes).not.toHaveBeenCalled();
            expect(context.onLibraryChanged).not.toHaveBeenCalled();
        });

        it('keeps the first failure message when multiple candidates hit non-blocking errors', async () => {
            const context = setup();
            const id = readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1', '2', '3']);
            context.resolveStream
                .mockResolvedValueOnce(failed({ code: 'NETWORK', raw: 'first failure' }))
                .mockResolvedValueOnce(failed({ code: 'UNKNOWN', raw: 'second failure' }));

            const response = await context.checker.checkAnime(id);

            expect(response).toEqual({ ok: false, error: { code: 'UNKNOWN', message: 'first failure' } });
            expect(context.onNewEpisodes).not.toHaveBeenCalled();
            expect(context.onLibraryChanged).not.toHaveBeenCalled();
        });

        it('saves confirmed episodes and reports failure when resolveStream throws in checkAnime', async () => {
            const context = setup();
            const id = readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1', '2', '3']);
            context.resolveStream.mockImplementation(async (request) => {
                if (request.episode === '3') {
                    throw new Error('stream probe crashed');
                }
                return done(STREAM);
            });

            const response = await context.checker.checkAnime(id);

            expect(response).toEqual({ ok: false, error: { code: 'UNKNOWN', message: 'stream probe crashed' } });
            expect(context.resolveStream.mock.calls).toEqual([
                [{ query: 'naruto', index: 1, episode: '2' }],
                [{ query: 'naruto', index: 1, episode: '3' }]
            ]);
            expect(
                context.db.getLibraryAnime(id)?.episodes.map((episode) => {
                    return episode.number;
                })
            ).toEqual(['1', '2']);
            expect(context.onNewEpisodes).toHaveBeenCalledWith({ count: 1, titles: ['Naruto'] });
            expect(context.onLibraryChanged).toHaveBeenCalledTimes(1);
        });

        it('continues probing later candidates and saves confirmed episodes when resolveStream throws in checkNow', async () => {
            const context = setup();
            const id = readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1', '2', '3', '4']);
            context.resolveStream.mockImplementation(async (request) => {
                if (request.episode === '3') {
                    throw new Error('temporary crash');
                }
                return done(STREAM);
            });

            const response = await context.checker.checkNow('auto');

            expect(response).toEqual({ ok: true, count: 2, titles: ['Naruto'], failed: 1, skipped: 0 });
            expect(context.resolveStream.mock.calls).toEqual([
                [{ query: 'naruto', index: 1, episode: '2' }],
                [{ query: 'naruto', index: 1, episode: '3' }],
                [{ query: 'naruto', index: 1, episode: '4' }]
            ]);
            expect(
                context.db.getLibraryAnime(id)?.episodes.map((episode) => {
                    return episode.number;
                })
            ).toEqual(['1', '2', '4']);
        });

        it.each([
            ['BINARY_MISSING', { code: 'BINARY_MISSING', raw: 'ani-cli not found' } as const],
            ['NOT_MATCHED', { code: 'NOT_MATCHED', raw: 'The anime is not in the list.' } as const],
            ['NO_RESULTS', NO_RESULTS]
        ])('stops probing remaining episodes of the anime on %s while keeping confirmed episodes and moving to the next anime', async (_label, error) => {
            const context = setup();
            const first = readOnce(context, 'Bleach', 'bleach', 2, ['1'], ['1', '2', '3', '4']);
            const second = readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1', '2']);
            context.resolveStream.mockImplementation(async (request) => {
                if (request.query === 'bleach' && request.episode === '3') {
                    return failed<ResolvedStream>(error);
                }
                return done(STREAM);
            });

            const response = await context.checker.checkNow('auto');

            expect(response).toEqual({ ok: true, count: 2, titles: ['Bleach', 'Naruto'], failed: 1, skipped: 0 });
            expect(context.resolveStream.mock.calls).toEqual([
                [{ query: 'bleach', index: 2, episode: '2' }],
                [{ query: 'bleach', index: 2, episode: '3' }],
                [{ query: 'naruto', index: 1, episode: '2' }]
            ]);
            expect(
                context.db.getLibraryAnime(first)?.episodes.map((episode) => {
                    return episode.number;
                })
            ).toEqual(['1', '2']);
            expect(
                context.db.getLibraryAnime(second)?.episodes.map((episode) => {
                    return episode.number;
                })
            ).toEqual(['1', '2']);
        });

        it.each([
            ['BLOCKED', BLOCKED],
            ['HELPER_MISSING', { code: 'HELPER_MISSING', raw: 'no docker' } as const],
            ['HELPER_FAILED', { code: 'HELPER_FAILED', raw: 'solver crashed' } as const],
            ['TOO_MANY_REQUESTS', { code: 'TOO_MANY_REQUESTS', raw: 'HTTP 429' } as const]
        ])('stops probing further episodes and anime on %s while keeping confirmed episodes', async (_label, error) => {
            const context = setup();
            const first = readOnce(context, 'Bleach', 'bleach', 2, ['1'], ['1', '2', '3', '4']);
            readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1', '2']);
            context.resolveStream.mockImplementation(async (request) => {
                return request.episode === '3' ? failed<ResolvedStream>(error) : done(STREAM);
            });

            const response = await context.checker.checkNow('auto');

            expect(response).toEqual({ ok: true, count: 1, titles: ['Bleach'], failed: 1, skipped: 1 });
            expect(context.resolveStream.mock.calls).toEqual([
                [{ query: 'bleach', index: 2, episode: '2' }],
                [{ query: 'bleach', index: 2, episode: '3' }]
            ]);
            expect(
                context.db.getLibraryAnime(first)?.episodes.map((episode) => {
                    return episode.number;
                })
            ).toEqual(['1', '2']);
            expect(context.search).toHaveBeenCalledTimes(1);
            expect(context.onNewEpisodes).toHaveBeenCalledWith({ count: 1, titles: ['Bleach'] });
        });

        it('escalates to a blocking stop when a site-closed error follows a non-blocking error', async () => {
            const context = setup();
            readOnce(context, 'Bleach', 'bleach', 2, ['1'], ['1', '2', '3', '4']);
            readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1', '2']);
            context.resolveStream
                .mockResolvedValueOnce(failed(NETWORK))
                .mockResolvedValueOnce(failed(BLOCKED));

            const response = await context.checker.checkNow('auto');

            expect(response).toEqual({ ok: true, count: 0, titles: [], failed: 1, skipped: 1 });
            expect(context.resolveStream.mock.calls).toEqual([
                [{ query: 'bleach', index: 2, episode: '2' }],
                [{ query: 'bleach', index: 2, episode: '3' }]
            ]);
            expect(context.search).toHaveBeenCalledTimes(1);
        });

        it('stops probing further candidates when the checker is stopped mid-check and keeps confirmed episodes', async () => {
            const context = setup();
            const id = readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1', '2', '3']);
            context.resolveStream.mockImplementation(async () => {
                context.checker.stop();
                return done(STREAM);
            });

            const response = await context.checker.checkNow('auto');

            expect(response).toEqual({ ok: true, count: 1, titles: ['Naruto'], failed: 0, skipped: 0 });
            expect(context.resolveStream).toHaveBeenCalledTimes(1);
            expect(context.db.getLibraryAnime(id)?.episodes.map((episode) => {
                return episode.number;
            })).toEqual(['1', '2']);
        });

        it('reports no new episodes from checkAnime when the new episode has no source', async () => {
            const context = setup();
            context.flags.autoDownload = true;
            const id = readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1', '2']);
            context.resolveStream.mockResolvedValue(failed(NO_SOURCES));

            const response = await context.checker.checkAnime(id);

            expect(response).toEqual({ ok: true, count: 0, titles: [], failed: 0, skipped: 0 });
            expect(context.db.getEpisodeByNumber(id, '2')).toBeNull();
            expect(context.download).not.toHaveBeenCalled();
            expect(context.onNewEpisodes).not.toHaveBeenCalled();
        });
    });

    describe('the setting of the hourly check', () => {
        it('asks about nothing when it is turned off and the check is the hourly one', async () => {
            const context = setup();
            context.flags.enabled = false;
            readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1', '2']);

            const response = await context.checker.checkNow('auto');

            expect(response).toEqual({ ok: true, count: 0, titles: [], failed: 0, skipped: 0 });
            expect(context.search).not.toHaveBeenCalled();
            expect(context.episodes).not.toHaveBeenCalled();
        });

        it('asks anyway when the user asks for the check, whatever the setting says', async () => {
            const context = setup();
            context.flags.enabled = false;
            readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1', '2']);

            const response = await context.checker.checkNow('manual');

            expect(response).toMatchObject({ count: 1, titles: ['Naruto'] });
        });

        it('reads the setting at every check', async () => {
            const context = setup();
            readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1', '2']);
            context.flags.enabled = false;
            await context.checker.checkNow('auto');
            expect(context.search).not.toHaveBeenCalled();

            context.flags.enabled = true;
            const response = await context.checker.checkNow('auto');

            expect(response).toMatchObject({ count: 1 });
        });
    });

    describe('the order of the questions', () => {
        it('asks about one anime right after the other, in the order of the library, with nothing waited for in between', async () => {
            vi.useFakeTimers();
            try {
                const context = setup();
                readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1']);
                readOnce(context, 'Bleach', 'bleach', 2, ['1'], ['1']);
                readOnce(context, 'Gintama', 'gintama', 3, ['1'], ['1']);
                const order: string[] = [];
                context.search.mockImplementation(async (query) => {
                    order.push(`search ${query}`);
                    return done([{ index: ['naruto', 'bleach', 'gintama'].indexOf(query) + 1, title: query }]);
                });
                context.episodes.mockImplementation(async (query, index) => {
                    order.push(`episodes ${query}`);
                    return done(context.lists[`${query}:${index}`] ?? []);
                });

                await context.checker.checkNow('auto');

                expect(order).toEqual(['search bleach', 'episodes bleach', 'search gintama', 'episodes gintama', 'search naruto', 'episodes naruto']);
                expect(vi.getTimerCount()).toBe(0);
            } finally {
                vi.useRealTimers();
            }
        });
    });

    describe('where the anime is in the results of its search', () => {
        it('goes on with the place the anime had when its title is still there', async () => {
            const context = setup();
            const id = readOnce(context, 'Naruto', 'naruto', 3, ['1'], ['1', '2']);

            await context.checker.checkNow('auto');

            expect(context.episodes).toHaveBeenCalledWith('naruto', 3, undefined);
            expect(context.db.getAnime(id)?.searchIndex).toBe(3);
        });

        it('follows the anime to its new place and keeps it, when a new anime was listed before it', async () => {
            const context = setup();
            const id = readOnce(context, 'Naruto', 'naruto', 2, ['1'], ['1']);
            context.results.naruto = [{ index: 1, title: 'Naruto Fan Letter' }, { index: 2, title: 'Naruto Movie' }, { index: 3, title: 'Naruto' }];
            context.lists['naruto:3'] = ['1', '2'];

            const response = await context.checker.checkNow('auto');

            expect(response).toMatchObject({ count: 1, titles: ['Naruto'] });
            expect(context.episodes).toHaveBeenCalledWith('naruto', 3, undefined);
            expect(context.db.getAnime(id)?.searchIndex).toBe(3);
        });

        it('refreshes the stored sourceId when the matched search result provides a new one', async () => {
            const context = setup();
            const id = context.addAnime('Naruto', 'naruto', 1);
            context.results.naruto = [{ index: 1, title: 'Naruto', sourceId: 'naruto-updated-99' }];
            context.lists['naruto:1'] = ['1'];

            await context.checker.checkNow('auto');

            expect(context.db.getAnime(id)?.sourceId).toBe('naruto-updated-99');
        });

        it('finds an anime that was put in the library without its place (0) by its title, and keeps the place', async () => {
            const context = setup();
            const id = context.addAnime('Naruto', 'naruto', 0);
            context.results.naruto = [{ index: 1, title: 'Naruto Movie' }, { index: 2, title: 'Naruto (220 episodes)' }];
            context.lists['naruto:2'] = ['1', '2'];

            await context.checker.checkNow('auto');

            expect(context.db.getAnime(id)?.searchIndex).toBe(2);
            expect(context.db.hasEpisodesBaseline(id)).toBe(true);
        });

        it('takes the only result as the anime when its title is the same without the number of episodes', async () => {
            const context = setup();
            const id = context.addAnime('Dandadan (28 episodes)', 'dandadan', 4);
            context.results.dandadan = [{ index: 1, title: 'dandadan' }];
            context.lists['dandadan:1'] = ['1'];

            await context.checker.checkNow('auto');

            expect(context.episodes).toHaveBeenCalledWith('dandadan', 1, undefined);
            expect(context.db.getAnime(id)?.searchIndex).toBe(1);
        });

        it('leaves the anime for the user, counted as skipped, when its title is not listed any more, and goes on with the others', async () => {
            const context = setup();
            const lost = context.addAnime('Naruto', 'naruto', 1);
            context.results.naruto = [{ index: 1, title: 'Boruto' }, { index: 2, title: 'Naruto Shippuden' }];
            readOnce(context, 'Bleach', 'bleach', 5, ['1'], ['1', '2']);

            const response = await context.checker.checkNow('auto');

            expect(response).toEqual({ ok: true, count: 1, titles: ['Bleach'], failed: 0, skipped: 1 });
            expect(
                context.episodes.mock.calls.map((call) => {
                    return call[0];
                })
            ).toEqual(['bleach']);
            expect(context.db.getAnime(lost)).toMatchObject({ searchIndex: 1 });
            expect(context.db.hasEpisodesBaseline(lost)).toBe(false);
        });

        it('tells the seasons that have the same title by the id of the source, and follows each one to its place', async () => {
            const context = setup();
            const first = context.db.upsertAnime({ title: 'Nisekoi: False Love', query: 'nisekoi', searchIndex: 1, sourceId: 'nisekoi-false-love-603' }).id;
            const second = context.db.upsertAnime({ title: 'Nisekoi: False Love (season 2)', query: 'nisekoi', searchIndex: 2, sourceId: 'nisekoi-false-love-season-2-605' }).id;
            context.db.registerEpisodesBaseline(first, ['1']);
            context.db.registerEpisodesBaseline(second, ['1']);
            context.results.nisekoi = [
                { index: 1, title: 'Nisekoi (new)', sourceId: 'nisekoi-new-1' },
                { index: 2, title: 'Nisekoi: False Love', sourceId: 'nisekoi-false-love-603' },
                { index: 3, title: 'Nisekoi: False Love (season 2)', sourceId: 'nisekoi-false-love-season-2-605' }
            ];
            context.lists['nisekoi:2'] = ['1', '2'];
            context.lists['nisekoi:3'] = ['1', '2', '3'];

            const response = await context.checker.checkNow('auto');

            expect(response).toMatchObject({ failed: 0, skipped: 0 });
            expect(context.episodes).toHaveBeenCalledWith('nisekoi', 2, 'nisekoi-false-love-603');
            expect(context.episodes).toHaveBeenCalledWith('nisekoi', 3, 'nisekoi-false-love-season-2-605');
            expect(context.db.getAnime(first)?.searchIndex).toBe(2);
            expect(context.db.getAnime(second)?.searchIndex).toBe(3);
            expect(context.db.getLibraryAnime(first)?.episodes).toHaveLength(2);
            expect(context.db.getLibraryAnime(second)?.episodes).toHaveLength(3);
        });

        it('leaves the anime for the user when more than one result has its title and none is at its place', async () => {
            const context = setup();
            context.addAnime('Bleach', 'bleach', 3);
            context.results.bleach = [{ index: 1, title: 'Bleach (366 episodes)' }, { index: 2, title: 'Bleach (13 episodes)' }, { index: 3, title: 'Bleach: Thousand-Year Blood War' }];

            const response = await context.checker.checkNow('auto');

            expect(response).toMatchObject({ failed: 0, skipped: 1 });
            expect(context.episodes).not.toHaveBeenCalled();
        });

        it('counts an anime the search no longer finds as skipped, not failed', async () => {
            const context = setup();
            context.addAnime('Naruto', 'naruto', 1);

            const response = await context.checker.checkNow('auto');

            expect(response).toMatchObject({ failed: 0, skipped: 1 });
        });

        it('counts an anime whose episodes the source no longer lists as skipped', async () => {
            const context = setup();
            const id = context.addAnime('Naruto', 'naruto', 1);
            context.results.naruto = [{ index: 1, title: 'Naruto' }, { index: 2, title: 'Naruto Movie' }];

            const response = await context.checker.checkNow('auto');

            expect(response).toMatchObject({ failed: 0, skipped: 1 });
            expect(context.db.hasEpisodesBaseline(id)).toBe(false);
        });
    });

    describe('when the source cannot be asked', () => {
        it('counts the anime it could not reach as failed, leaves them for the next time and goes on', async () => {
            const context = setup();
            const unreached = readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1', '2']);
            readOnce(context, 'Bleach', 'bleach', 2, ['1'], ['1', '2']);
            context.search.mockImplementation(async (query) => {
                return query === 'naruto' ? failed<AnimeSearchResult[]>(NETWORK) : done([{ index: 2, title: 'Bleach' }]);
            });

            const response = await context.checker.checkNow('auto');

            expect(response).toEqual({ ok: true, count: 1, titles: ['Bleach'], failed: 1, skipped: 0 });
            expect(context.db.getEpisodeByNumber(unreached, '2')).toBeNull();
        });

        it('counts a failure to list the episodes as failed too', async () => {
            const context = setup();
            readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1', '2']);
            context.episodes.mockResolvedValue(failed(NETWORK));

            const response = await context.checker.checkNow('auto');

            expect(response).toMatchObject({ count: 0, failed: 1, skipped: 0 });
        });

        it('counts a look that was cancelled as failed', async () => {
            const context = setup();
            readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1', '2']);
            context.search.mockResolvedValue({ status: 'cancelled' });

            const response = await context.checker.checkNow('auto');

            expect(response).toMatchObject({ failed: 1, skipped: 0 });
        });

        it('counts ani-cli that throws as failed, and goes on', async () => {
            const context = setup();
            readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1', '2']);
            readOnce(context, 'Bleach', 'bleach', 2, ['1'], ['1', '2']);
            context.search.mockImplementation(async (query) => {
                if (query === 'naruto') {
                    throw new Error('spawn failed');
                }
                return done([{ index: 2, title: 'Bleach' }]);
            });

            const response = await context.checker.checkNow('auto');

            expect(response).toMatchObject({ count: 1, titles: ['Bleach'], failed: 1 });
        });

        it('counts the library failing to save as failed, and goes on', async () => {
            const context = setup();
            readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1', '2']);
            readOnce(context, 'Bleach', 'bleach', 2, ['1'], ['1', '2']);
            const original = context.db.registerNewEpisodes.bind(context.db);
            let first = true;
            vi.spyOn(context.db, 'registerNewEpisodes').mockImplementation((animeId, listed, origin) => {
                if (first) {
                    first = false;
                    throw new Error('disk full');
                }
                return original(animeId, listed, origin);
            });

            const response = await context.checker.checkNow('auto');

            expect(response).toMatchObject({ count: 1, failed: 1 });
        });

        it('stops asking at once when the source refuses, and counts the rest as skipped', async () => {
            const context = setup();
            readOnce(context, 'Bleach', 'bleach', 2, ['1'], ['1', '2']);
            readOnce(context, 'Gintama', 'gintama', 3, ['1'], ['1', '2']);
            readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1', '2']);
            context.search.mockImplementation(async (query) => {
                return query === 'gintama' ? failed<AnimeSearchResult[]>(BLOCKED) : done([{ index: ['bleach', 'gintama', 'naruto'].indexOf(query) + 2, title: query }]);
            });

            const response = await context.checker.checkNow('auto');

            expect(response).toEqual({ ok: true, count: 1, titles: ['Bleach'], failed: 1, skipped: 1 });
            expect(context.search).toHaveBeenCalledTimes(2);
        });

        it.each([BLOCKED, { code: 'HELPER_MISSING', raw: 'no docker' } as const])('also stops when it is the listing of the episodes that is refused ($code)', async (error) => {
            const context = setup();
            readOnce(context, 'Bleach', 'bleach', 2, ['1'], ['1', '2']);
            readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1', '2']);
            context.episodes.mockResolvedValue(failed(error));

            const response = await context.checker.checkNow('auto');

            expect(response).toEqual({ ok: true, count: 0, titles: [], failed: 1, skipped: 1 });
            expect(context.episodes).toHaveBeenCalledTimes(1);
        });

        it('keeps what it found before the source refused', async () => {
            const context = setup();
            readOnce(context, 'Bleach', 'bleach', 2, ['1'], ['1', '2']);
            readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1', '2']);
            context.search.mockImplementation(async (query) => {
                return query === 'naruto' ? failed<AnimeSearchResult[]>(BLOCKED) : done([{ index: 2, title: 'Bleach' }]);
            });

            await context.checker.checkNow('auto');

            expect(context.onNewEpisodes).toHaveBeenCalledWith({ count: 1, titles: ['Bleach'] });
            expect(context.db.updates()).toHaveLength(1);
        });
    });

    describe('a check that is going on', () => {
        it('is not started again: the same answer comes to whoever asks meanwhile', async () => {
            const context = setup();
            readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1', '2']);

            const first = context.checker.checkNow('auto');
            const second = context.checker.checkNow('manual');
            const answers = await Promise.all([first, second]);

            expect(answers[0]).toBe(answers[1]);
            expect(context.search).toHaveBeenCalledTimes(1);
            expect(context.db.updates()).toHaveLength(1);
        });

        it('can be started again once it ended', async () => {
            const context = setup();
            readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1', '2']);

            await context.checker.checkNow('auto');
            await context.checker.checkNow('auto');

            expect(context.search).toHaveBeenCalledTimes(2);
        });

        it('stops asking about the next anime once the checker is stopped', async () => {
            const context = setup();
            readOnce(context, 'Bleach', 'bleach', 2, ['1'], ['1', '2']);
            readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1', '2']);
            context.search.mockImplementation(async () => {
                context.checker.stop();
                return done([{ index: 2, title: 'Bleach' }]);
            });

            const response = await context.checker.checkNow('auto');

            expect(context.search).toHaveBeenCalledTimes(1);
            expect(response).toMatchObject({ count: 1, titles: ['Bleach'] });
        });

        it('has nothing to do for an empty library', async () => {
            const context = setup();

            expect(await context.checker.checkNow('auto')).toEqual({ ok: true, count: 0, titles: [], failed: 0, skipped: 0 });
            expect(context.search).not.toHaveBeenCalled();
        });
    });
});

describe('AnimeUpdateChecker.checkAnime', () => {
    it('says the anime is not in the library when it is not', async () => {
        const context = setup();

        expect(await context.checker.checkAnime(99)).toEqual({ ok: false, error: { code: 'NOT_FOUND', message: 'The anime is not in the library.' } });
        expect(context.search).not.toHaveBeenCalled();
    });

    it('asks about that anime only, without waiting, as the user asking for it, and tells what was found', async () => {
        const context = setup();
        context.flags.autoDownload = true;
        const id = readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1', '2']);
        readOnce(context, 'Bleach', 'bleach', 2, ['1'], ['1', '2']);

        const response = await context.checker.checkAnime(id);

        expect(response).toEqual({ ok: true, count: 1, titles: ['Naruto'], failed: 0, skipped: 0 });
        expect(context.search).toHaveBeenCalledTimes(1);
        expect(context.search).toHaveBeenCalledWith('naruto', 1);
        expect(context.db.updates()[0]).toMatchObject({ episodeNumber: '2', origin: 'manual' });
        expect(context.download).toHaveBeenCalledWith(id, ['2']);
        expect(context.onNewEpisodes).toHaveBeenCalledWith({ count: 1, titles: ['Naruto'] });
        expect(context.onLibraryChanged).toHaveBeenCalledTimes(1);
    });

    it('asks even when the hourly check is turned off', async () => {
        const context = setup();
        context.flags.enabled = false;
        const id = readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1', '2']);

        expect(await context.checker.checkAnime(id)).toMatchObject({ ok: true, count: 1 });
    });

    it('says nothing when there is nothing new', async () => {
        const context = setup();
        const id = readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1']);

        expect(await context.checker.checkAnime(id)).toEqual({ ok: true, count: 0, titles: [], failed: 0, skipped: 0 });
        expect(context.onNewEpisodes).not.toHaveBeenCalled();
        expect(context.onLibraryChanged).not.toHaveBeenCalled();
    });

    it('only registers the episodes of an anime that is read for the first time', async () => {
        const context = setup();
        context.flags.autoDownload = true;
        const id = context.addAnime('Naruto', 'naruto', 1);
        context.results.naruto = [{ index: 1, title: 'Naruto' }, { index: 2, title: 'Naruto Movie' }];
        context.lists['naruto:1'] = ['1', '2'];

        expect(await context.checker.checkAnime(id)).toMatchObject({ ok: true, count: 0 });
        expect(context.db.getLibraryAnime(id)?.episodes).toHaveLength(2);
        expect(context.download).not.toHaveBeenCalled();
    });

    it('counts an anime that is not listed any more as skipped', async () => {
        const context = setup();
        const id = context.addAnime('Naruto', 'naruto', 1);

        expect(await context.checker.checkAnime(id)).toEqual({ ok: true, count: 0, titles: [], failed: 0, skipped: 1 });
    });

    it('says why the source could not be asked', async () => {
        const context = setup();
        const id = readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1', '2']);
        context.search.mockResolvedValue(failed(NETWORK));

        expect(await context.checker.checkAnime(id)).toEqual({ ok: false, error: { code: 'UNKNOWN', message: 'curl: (6) Could not resolve host' } });
    });

    it('says why when ani-cli throws, or the library cannot save', async () => {
        const context = setup();
        const id = readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1', '2']);
        context.search.mockRejectedValue(new Error('spawn failed'));

        expect(await context.checker.checkAnime(id)).toEqual({ ok: false, error: { code: 'UNKNOWN', message: 'spawn failed' } });
        context.search.mockRejectedValue('not an error');
        expect(await context.checker.checkAnime(id)).toEqual({ ok: false, error: { code: 'UNKNOWN', message: 'not an error' } });
    });

    it('reuses the active full check when checkAnime is called during checkNow', async () => {
        const context = setup();
        const id = readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1', '2']);

        const full = context.checker.checkNow('auto');
        const single = context.checker.checkAnime(id);
        const [fullResult, singleResult] = await Promise.all([full, single]);

        expect(single).toBe(full);
        expect(singleResult).toBe(fullResult);
        expect(context.search).toHaveBeenCalledTimes(1);
        expect(context.resolveStream).toHaveBeenCalledTimes(1);
    });

    it('deduplicates concurrent checkAnime calls for the same anime', async () => {
        const context = setup();
        const id = readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1', '2']);

        const first = context.checker.checkAnime(id);
        const second = context.checker.checkAnime(id);
        const [firstResult, secondResult] = await Promise.all([first, second]);

        expect(second).toBe(first);
        expect(secondResult).toBe(firstResult);
        expect(context.search).toHaveBeenCalledTimes(1);
        expect(context.resolveStream).toHaveBeenCalledTimes(1);
    });

    it('waits for an active checkAnime and skips re-probing that anime during checkNow', async () => {
        const context = setup();
        const firstId = readOnce(context, 'Bleach', 'bleach', 2, ['1'], ['1', '2']);
        readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1', '2']);
        let releaseSearch: () => void = () => {
            return undefined;
        };
        const gate = new Promise<void>((resolve) => {
            releaseSearch = resolve;
        });
        context.search.mockImplementation(async (query) => {
            if (query === 'bleach') {
                await gate;
                return done([{ index: 2, title: 'Bleach' }]);
            }
            return done([{ index: 1, title: 'Naruto' }]);
        });

        const single = context.checker.checkAnime(firstId);
        const full = context.checker.checkNow('manual');
        releaseSearch();
        const [singleResult, fullResult] = await Promise.all([single, full]);

        expect(singleResult).toEqual({ ok: true, count: 1, titles: ['Bleach'], failed: 0, skipped: 0 });
        expect(fullResult).toEqual({ ok: true, count: 1, titles: ['Naruto'], failed: 0, skipped: 0 });
        expect(context.resolveStream.mock.calls).toEqual([
            [{ query: 'bleach', index: 2, episode: '2' }],
            [{ query: 'naruto', index: 1, episode: '2' }]
        ]);
    });
});

describe('AnimeUpdateChecker schedule', () => {
    const HOUR = 60 * 60 * 1000;

    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    function scheduled(overrides: Partial<AnimeUpdateCheckerDependencies> = {}) {
        const context = setup(overrides);
        readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1']);
        return context;
    }

    function lastCheckAt(read: () => number | null) {
        const written: number[] = [];
        return {
            written,
            lastCheck: {
                read,
                write: (time: number) => {
                    written.push(time);
                }
            }
        };
    }

    it('looks every 3 hours', () => {
        expect(CHECK_INTERVAL_MS).toBe(3 * HOUR);
    });

    it('does nothing by itself until it is started', async () => {
        const context = scheduled();

        await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS * 3);

        expect(context.search).not.toHaveBeenCalled();
    });

    it('makes the first check two minutes after it is started, not before, when no look was made in the last 3 hours', async () => {
        const context = scheduled();
        context.checker.start();

        await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS - 1);
        expect(context.search).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);

        expect(context.search).toHaveBeenCalledTimes(1);
        context.checker.stop();
    });

    it('checks again 3 hours after the first check, not every hour', async () => {
        const context = scheduled();
        context.checker.start();
        await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS);
        expect(context.search).toHaveBeenCalledTimes(1);

        await vi.advanceTimersByTimeAsync(2 * HOUR);
        expect(context.search).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(HOUR - 1);
        expect(context.search).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1);
        expect(context.search).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS);

        expect(context.search).toHaveBeenCalledTimes(3);
        context.checker.stop();
    });

    it('uses the times it is given', async () => {
        const context = scheduled({ firstDelayMs: 50, intervalMs: 200 });
        context.checker.start();

        await vi.advanceTimersByTimeAsync(50);
        expect(context.search).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(200);
        expect(context.search).toHaveBeenCalledTimes(2);
        context.checker.stop();
    });

    it('does not start twice', async () => {
        const context = scheduled();
        context.checker.start();
        context.checker.start();

        await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS);

        expect(context.search).toHaveBeenCalledTimes(1);
        context.checker.stop();
    });

    it('does not check any more once it is stopped, before the first check or between two', async () => {
        const context = scheduled();
        context.checker.start();
        context.checker.stop();
        await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS * 2);
        expect(context.search).not.toHaveBeenCalled();

        context.checker.start();
        await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS);
        expect(context.search).toHaveBeenCalledTimes(1);
        context.checker.stop();
        await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS * 3);

        expect(context.search).toHaveBeenCalledTimes(1);
    });

    it('can be started again after it was stopped', async () => {
        const context = scheduled();
        context.checker.start();
        context.checker.stop();

        context.checker.start();
        await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS);

        expect(context.search).toHaveBeenCalledTimes(1);
        context.checker.stop();
    });

    it('does not schedule another check when it is stopped during one', async () => {
        const context = scheduled();
        context.search.mockImplementation(async () => {
            context.checker.stop();
            return done([{ index: 1, title: 'Naruto' }]);
        });
        context.checker.start();

        await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS + CHECK_INTERVAL_MS * 3);

        expect(context.search).toHaveBeenCalledTimes(1);
    });

    it('goes on with the timer when the automatic check is turned off, asking about nothing, and reads the setting again every hour', async () => {
        const context = scheduled();
        context.flags.enabled = false;
        context.checker.start();

        await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS + 3 * HOUR);
        expect(context.search).not.toHaveBeenCalled();
        context.flags.enabled = true;
        await vi.advanceTimersByTimeAsync(HOUR - 1);
        expect(context.search).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);

        expect(context.search).toHaveBeenCalledTimes(1);
        context.checker.stop();
    });

    describe('the last look, kept between runs of the app', () => {
        it('is made two minutes after the app opens when none is known', async () => {
            const { lastCheck } = lastCheckAt(() => {
                return null;
            });
            const context = scheduled({ lastCheck });
            context.checker.start();

            await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS - 1);
            expect(context.search).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(1);

            expect(context.search).toHaveBeenCalledTimes(1);
            context.checker.stop();
        });

        it('waits for what is left of the interval when the last look was made 2 hours ago', async () => {
            const { lastCheck } = lastCheckAt(() => {
                return Date.now() - 2 * HOUR;
            });
            const context = scheduled({ lastCheck });
            context.checker.start();

            await vi.advanceTimersByTimeAsync(HOUR - 1);
            expect(context.search).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(1);

            expect(context.search).toHaveBeenCalledTimes(1);
            context.checker.stop();
        });

        it('is made two minutes after the app opens when the last look was made 3 hours ago or more', async () => {
            const { lastCheck } = lastCheckAt(() => {
                return Date.now() - 4 * HOUR;
            });
            const context = scheduled({ lastCheck });
            context.checker.start();

            await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS);

            expect(context.search).toHaveBeenCalledTimes(1);
            context.checker.stop();
        });

        it('does not come sooner than two minutes after the app opens, even when the interval ends sooner', async () => {
            const { lastCheck } = lastCheckAt(() => {
                return Date.now() - CHECK_INTERVAL_MS + 30_000;
            });
            const context = scheduled({ lastCheck });
            context.checker.start();

            await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS - 1);
            expect(context.search).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(1);

            expect(context.search).toHaveBeenCalledTimes(1);
            context.checker.stop();
        });

        it.each([
            ['in the future (the clock went back)', () => {
                return Date.now() + 5 * HOUR;
            }],
            ['not a number', () => {
                return Number.NaN;
            }],
            ['infinite', () => {
                return Number.POSITIVE_INFINITY;
            }]
        ])('is ignored when the time kept is %s', async (_label, read) => {
            const { lastCheck } = lastCheckAt(read);
            const context = scheduled({ lastCheck });
            context.checker.start();

            await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS);

            expect(context.search).toHaveBeenCalledTimes(1);
            context.checker.stop();
        });

        it('counts from the interval it was given', async () => {
            const { lastCheck } = lastCheckAt(() => {
                return Date.now() - 100;
            });
            const context = scheduled({ lastCheck, firstDelayMs: 50, intervalMs: 200 });
            context.checker.start();

            await vi.advanceTimersByTimeAsync(99);
            expect(context.search).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(1);

            expect(context.search).toHaveBeenCalledTimes(1);
            context.checker.stop();
        });

        it('is kept when a look got answers: the time it ended', async () => {
            const { lastCheck, written } = lastCheckAt(() => {
                return null;
            });
            const context = scheduled({ lastCheck });
            const before = Date.now();

            await context.checker.checkNow('auto');

            expect(written).toEqual([before]);
        });

        it('is kept when only some of the anime answered', async () => {
            const { lastCheck, written } = lastCheckAt(() => {
                return null;
            });
            const context = scheduled({ lastCheck });
            readOnce(context, 'Bleach', 'bleach', 2, ['1'], ['1']);
            context.search.mockImplementation(async (query) => {
                return query === 'naruto' ? failed<AnimeSearchResult[]>(NETWORK) : done([{ index: 2, title: 'Bleach' }]);
            });

            await context.checker.checkNow('auto');

            expect(written).toHaveLength(1);
        });

        it.each([
            [
                'no anime answered',
                () => {
                    return failed<AnimeSearchResult[]>(NETWORK);
                }
            ],
            [
                'the source refused',
                () => {
                    return failed<AnimeSearchResult[]>(BLOCKED);
                }
            ]
        ])('is not kept when %s, so the look is tried again sooner', async (_label, answer) => {
            const { lastCheck, written } = lastCheckAt(() => {
                return null;
            });
            const context = scheduled({ lastCheck });
            context.search.mockResolvedValue(answer());

            await context.checker.checkNow('auto');

            expect(written).toEqual([]);
        });

        it('is not kept for a look the user asked for, for a library with no anime or for a check that is off', async () => {
            const { lastCheck, written } = lastCheckAt(() => {
                return null;
            });
            const empty = setup({ lastCheck });
            await empty.checker.checkNow('auto');
            const context = scheduled({ lastCheck });
            await context.checker.checkNow('manual');
            context.flags.enabled = false;
            await context.checker.checkNow('auto');

            expect(written).toEqual([]);
        });

        it('is not kept when the checker is stopped in the middle of the look', async () => {
            const { lastCheck, written } = lastCheckAt(() => {
                return null;
            });
            const context = scheduled({ lastCheck });
            context.search.mockImplementation(async () => {
                context.checker.stop();
                return done([{ index: 1, title: 'Naruto' }]);
            });

            await context.checker.checkNow('auto');

            expect(written).toEqual([]);
        });

        it('makes the next look 3 hours after the one that was kept', async () => {
            const { lastCheck, written } = lastCheckAt(() => {
                return null;
            });
            const context = scheduled({ lastCheck });
            context.checker.start();
            await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS);
            expect(written).toHaveLength(1);

            await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS - 1);
            expect(context.search).toHaveBeenCalledTimes(1);
            await vi.advanceTimersByTimeAsync(1);

            expect(context.search).toHaveBeenCalledTimes(2);
            expect(written).toHaveLength(2);
            context.checker.stop();
        });
    });

    describe('when the source cannot be reached', () => {
        it('waits the interval while nothing has failed', () => {
            expect(scheduled().checker.nextDelayMs()).toBe(CHECK_INTERVAL_MS);
        });

        it('tries again after an hour, then after twice as long each time, never later than the next look (three hours)', async () => {
            const context = scheduled();
            context.search.mockResolvedValue(failed(NETWORK));
            const waits: number[] = [];

            for (let check = 0; check < 5; check += 1) {
                await context.checker.checkNow('auto');
                waits.push(context.checker.nextDelayMs());
            }

            expect(waits).toEqual([HOUR, 2 * HOUR, CHECK_INTERVAL_MS, CHECK_INTERVAL_MS, CHECK_INTERVAL_MS]);
            expect(BACKOFF_LIMIT_MS).toBe(6 * HOUR);
        });

        it('goes back to the interval at the first check where the source answers', async () => {
            const context = scheduled();
            context.search.mockResolvedValueOnce(failed(NETWORK)).mockResolvedValueOnce(failed(NETWORK));
            await context.checker.checkNow('auto');
            await context.checker.checkNow('auto');
            expect(context.checker.nextDelayMs()).toBe(2 * HOUR);

            await context.checker.checkNow('auto');

            expect(context.checker.nextDelayMs()).toBe(CHECK_INTERVAL_MS);
        });

        it('does not try again sooner when only some of the anime failed', async () => {
            const context = scheduled();
            readOnce(context, 'Bleach', 'bleach', 2, ['1'], ['1']);
            context.search.mockImplementation(async (query) => {
                return query === 'naruto' ? failed<AnimeSearchResult[]>(NETWORK) : done([{ index: 2, title: 'Bleach' }]);
            });

            await context.checker.checkNow('auto');

            expect(context.checker.nextDelayMs()).toBe(CHECK_INTERVAL_MS);
        });

        it('tries again sooner when the source refused, even if it had answered for some', async () => {
            const context = scheduled();
            readOnce(context, 'Bleach', 'bleach', 2, ['1'], ['1']);
            context.search.mockImplementation(async (query) => {
                return query === 'naruto' ? failed<AnimeSearchResult[]>(BLOCKED) : done([{ index: 2, title: 'Bleach' }]);
            });

            await context.checker.checkNow('auto');

            expect(context.checker.nextDelayMs()).toBe(HOUR);
        });

        it('does not try again sooner when a check did not ask about anything', async () => {
            const context = setup();

            await context.checker.checkNow('auto');

            expect(context.checker.nextDelayMs()).toBe(CHECK_INTERVAL_MS);
        });

        it('makes the retry an hour after the look that failed, with the timers', async () => {
            const context = scheduled();
            context.search.mockResolvedValue(failed(NETWORK));
            context.checker.start();

            await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS);
            expect(context.search).toHaveBeenCalledTimes(1);
            await vi.advanceTimersByTimeAsync(HOUR - 1);
            expect(context.search).toHaveBeenCalledTimes(1);
            await vi.advanceTimersByTimeAsync(1);

            expect(context.search).toHaveBeenCalledTimes(2);
            context.checker.stop();
        });

        it('never waits longer than the interval, also for a retry', async () => {
            const context = scheduled({ intervalMs: 30 * 60 * 1000 });
            context.search.mockResolvedValue(failed(NETWORK));

            await context.checker.checkNow('auto');

            expect(context.checker.nextDelayMs()).toBe(30 * 60 * 1000);
        });

        it('waits the time it is given for the first retry, and twice as long for the next one', async () => {
            const context = scheduled({ intervalMs: 1000, retryMs: 100 });
            context.search.mockResolvedValue(failed(NETWORK));

            await context.checker.checkNow('auto');
            expect(context.checker.nextDelayMs()).toBe(100);
            await context.checker.checkNow('auto');

            expect(context.checker.nextDelayMs()).toBe(200);
        });

        it('keeps the interval as the limit when it is longer than the limit of the retries', () => {
            const context = scheduled({ intervalMs: BACKOFF_LIMIT_MS * 2 });

            expect(context.checker.nextDelayMs()).toBe(BACKOFF_LIMIT_MS * 2);
        });
    });
});

describe('AnimeUpdateChecker progress', () => {
    const IDLE = { running: false, origin: null, done: 0, total: 0, current: null };

    function withProgress() {
        const onProgress = vi.fn<(state: AnimeCheckState) => void>();
        const context = setup({ onProgress });
        return { context, onProgress };
    }

    it('is idle until a check begins', () => {
        const { context, onProgress } = withProgress();

        expect(context.checker.state()).toEqual(IDLE);
        expect(context.checker.state()).toBe(IDLE_CHECK_STATE);
        expect(onProgress).not.toHaveBeenCalled();
    });

    it('tells when the check begins, each time it moves on to another anime, with the title of the one it asks about, and when it ends', async () => {
        const { context, onProgress } = withProgress();
        readOnce(context, 'Bleach', 'bleach', 2, ['1'], ['1']);
        readOnce(context, 'Gintama', 'gintama', 3, ['1'], ['1']);
        readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1']);

        await context.checker.checkNow('auto');

        expect(onProgress.mock.calls).toEqual([
            [{ running: true, origin: 'auto', done: 0, total: 3, current: 'Bleach' }],
            [{ running: true, origin: 'auto', done: 1, total: 3, current: 'Gintama' }],
            [{ running: true, origin: 'auto', done: 2, total: 3, current: 'Naruto' }],
            [IDLE]
        ]);
        expect(context.checker.state()).toEqual(IDLE);
    });

    it('says the check was asked for by the user when it was', async () => {
        const { context, onProgress } = withProgress();
        context.flags.enabled = false;
        readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1']);

        await context.checker.checkNow('manual');

        expect(onProgress.mock.calls).toEqual([[{ running: true, origin: 'manual', done: 0, total: 1, current: 'Naruto' }], [IDLE]]);
    });

    it('gives the state of the check that is going on, to who asks meanwhile', async () => {
        const { context } = withProgress();
        readOnce(context, 'Bleach', 'bleach', 2, ['1'], ['1']);
        readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1']);
        const seen: AnimeCheckState[] = [];
        context.search.mockImplementation(async (query) => {
            seen.push(context.checker.state());
            return done([{ index: query === 'bleach' ? 2 : 1, title: query }]);
        });

        await context.checker.checkNow('auto');

        expect(seen).toEqual([
            { running: true, origin: 'auto', done: 0, total: 2, current: 'Bleach' },
            { running: true, origin: 'auto', done: 1, total: 2, current: 'Naruto' }
        ]);
    });

    it('moves on to the next anime whether the one before failed, was skipped or was read', async () => {
        const { context, onProgress } = withProgress();
        context.addAnime('Gintama', 'gintama', 3);
        context.addAnime('Naruto', 'naruto', 1);
        readOnce(context, 'Bleach', 'bleach', 2, ['1'], ['1']);
        context.search.mockImplementation(async (query) => {
            if (query === 'gintama') {
                return failed<AnimeSearchResult[]>(NETWORK);
            }
            return query === 'naruto' ? failed<AnimeSearchResult[]>(NO_RESULTS) : done([{ index: 2, title: 'Bleach' }]);
        });

        await context.checker.checkNow('auto');

        expect(
            onProgress.mock.calls.map(([state]) => {
                return [state.done, state.current];
            })
        ).toEqual([
            [0, 'Bleach'],
            [1, 'Gintama'],
            [2, 'Naruto'],
            [0, null]
        ]);
    });

    it('ends when the source refuses, and does not name the anime that were not asked about', async () => {
        const { context, onProgress } = withProgress();
        readOnce(context, 'Bleach', 'bleach', 2, ['1'], ['1']);
        readOnce(context, 'Gintama', 'gintama', 3, ['1'], ['1']);
        readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1']);
        context.search.mockResolvedValue(failed(BLOCKED));

        await context.checker.checkNow('auto');

        expect(onProgress.mock.calls).toEqual([[{ running: true, origin: 'auto', done: 0, total: 3, current: 'Bleach' }], [IDLE]]);
    });

    it('ends when the checker is stopped in the middle of the check', async () => {
        const { context, onProgress } = withProgress();
        readOnce(context, 'Bleach', 'bleach', 2, ['1'], ['1']);
        readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1']);
        context.search.mockImplementation(async () => {
            context.checker.stop();
            return done([{ index: 2, title: 'Bleach' }]);
        });

        await context.checker.checkNow('auto');

        expect(onProgress.mock.calls.at(-1)).toEqual([IDLE]);
        expect(context.checker.state()).toEqual(IDLE);
    });

    it('tells nothing when the hourly check is off, or when the library is empty', async () => {
        const { context, onProgress } = withProgress();
        await context.checker.checkNow('auto');
        readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1']);
        context.flags.enabled = false;
        await context.checker.checkNow('auto');

        expect(onProgress).not.toHaveBeenCalled();
        expect(context.checker.state()).toEqual(IDLE);
    });

    it('tells nothing for the check of a single anime', async () => {
        const { context, onProgress } = withProgress();
        const id = readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1']);

        await context.checker.checkAnime(id);

        expect(onProgress).not.toHaveBeenCalled();
    });

    it('does not need anyone to listen', async () => {
        const context = setup({ onProgress: undefined });
        readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1']);

        await expect(context.checker.checkNow('auto')).resolves.toMatchObject({ ok: true });
        expect(context.checker.state()).toEqual(IDLE);
    });

    it('does not start a second check while one is going on: who asks meanwhile gets the same answer and no new state', async () => {
        const { context, onProgress } = withProgress();
        readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1']);

        const first = context.checker.checkNow('auto');
        const second = context.checker.checkNow('manual');
        await Promise.all([first, second]);

        expect(onProgress.mock.calls).toEqual([[{ running: true, origin: 'auto', done: 0, total: 1, current: 'Naruto' }], [IDLE]]);
    });
});

describe('AnimeUpdateChecker a check that takes longer than the interval', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    function slow() {
        const context = setup();
        readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1']);
        let release: () => void = () => {
            return undefined;
        };
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        let first = true;
        context.search.mockImplementation(async () => {
            if (first) {
                first = false;
                await gate;
            }
            return done([{ index: 1, title: 'Naruto' }]);
        });
        return { context, release };
    }

    it('does not start another check over it when the hour passes, not even several hours later', async () => {
        const { context, release } = slow();
        context.checker.start();
        await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS);
        expect(context.search).toHaveBeenCalledTimes(1);
        expect(context.checker.state().running).toBe(true);

        await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS * 3);

        expect(context.search).toHaveBeenCalledTimes(1);
        expect(context.checker.state().running).toBe(true);
        release();
        await vi.advanceTimersByTimeAsync(0);
        context.checker.stop();
    });

    it('answers a check asked for meanwhile with the one that is going on', async () => {
        const { context, release } = slow();
        const first = context.checker.checkNow('auto');
        await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS * 2);

        const second = context.checker.checkNow('manual');
        release();
        const answers = await Promise.all([first, second]);

        expect(answers[0]).toBe(answers[1]);
        expect(context.search).toHaveBeenCalledTimes(1);
    });

    it('waits the whole interval after the long check ends before the next one, counted from its end', async () => {
        const { context, release } = slow();
        context.checker.start();
        await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS + CHECK_INTERVAL_MS * 2);
        expect(context.search).toHaveBeenCalledTimes(1);

        release();
        await vi.advanceTimersByTimeAsync(0);
        expect(context.checker.state().running).toBe(false);
        await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS - 1);
        expect(context.search).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1);

        expect(context.search).toHaveBeenCalledTimes(2);
        context.checker.stop();
    });
});

describe('AnimeUpdateChecker the anime whose releases are over', () => {
    const IDLE = { running: false, origin: null, done: 0, total: 0, current: null };

    it('does not ask about an anime that AniList says ended, and asks about the others', async () => {
        const context = setup();
        const ended = readOnce(context, 'Bleach', 'bleach', 2, ['1'], ['1', '2']);
        readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1', '2']);
        context.db.saveAiring(ended, 20, 'finished');

        const response = await context.checker.checkNow('auto');

        expect(response).toEqual({ ok: true, count: 1, titles: ['Naruto'], failed: 0, skipped: 0 });
        expect(context.search).toHaveBeenCalledTimes(1);
        expect(context.search).toHaveBeenCalledWith('naruto', 1);
        expect(context.db.getEpisodeByNumber(ended, '2')).toBeNull();
    });

    it('asks about an anime that AniList says is still going on', async () => {
        const context = setup();
        const going = readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1', '2']);
        context.db.saveAiring(going, 20, 'ongoing');

        await expect(context.checker.checkNow('auto')).resolves.toMatchObject({ count: 1 });
    });

    it('asks about the anime that have no status yet, as before', async () => {
        const context = setup();
        readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1', '2']);
        readOnce(context, 'Bleach', 'bleach', 2, ['1'], ['1', '2']);

        const response = await context.checker.checkNow('auto');

        expect(response).toMatchObject({ count: 2, titles: ['Bleach', 'Naruto'] });
        expect(context.search).toHaveBeenCalledTimes(2);
    });

    it('does not ask about an anime the user says is complete, even if AniList says it is going on', async () => {
        const context = setup();
        const id = readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1', '2']);
        context.db.saveAiring(id, 20, 'ongoing');
        context.db.setAiringOverride(id, 'complete');

        const response = await context.checker.checkNow('auto');

        expect(response).toEqual({ ok: true, count: 0, titles: [], failed: 0, skipped: 0 });
        expect(context.search).not.toHaveBeenCalled();
    });

    it('asks about an anime the user says is going on, even if AniList says it ended', async () => {
        const context = setup();
        const id = readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1', '2']);
        context.db.saveAiring(id, 20, 'finished');
        context.db.setAiringOverride(id, 'ongoing');

        await expect(context.checker.checkNow('auto')).resolves.toMatchObject({ count: 1 });
    });

    it('leaves out the same anime in the check the user asks for', async () => {
        const context = setup();
        const ended = readOnce(context, 'Bleach', 'bleach', 2, ['1'], ['1', '2']);
        readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1', '2']);
        context.db.saveAiring(ended, 20, 'finished');

        await context.checker.checkNow('manual');

        expect(context.search).toHaveBeenCalledTimes(1);
        expect(context.search).toHaveBeenCalledWith('naruto', 1);
    });

    it('still asks about an anime that ended when the user asks about that one only', async () => {
        const context = setup();
        const ended = readOnce(context, 'Bleach', 'bleach', 2, ['1'], ['1', '2']);
        context.db.saveAiring(ended, 20, 'finished');

        const response = await context.checker.checkAnime(ended);

        expect(response).toMatchObject({ ok: true, count: 1, titles: ['Bleach'] });
    });

    it('does nothing, and does not keep a look, when every anime ended', async () => {
        const writes: number[] = [];
        const context = setup({
            lastCheck: {
                read: () => {
                    return null;
                },
                write: (time) => {
                    writes.push(time);
                }
            }
        });
        const id = readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1', '2']);
        context.db.saveAiring(id, 20, 'finished');

        const response = await context.checker.checkNow('auto');

        expect(response).toEqual({ ok: true, count: 0, titles: [], failed: 0, skipped: 0 });
        expect(context.search).not.toHaveBeenCalled();
        expect(writes).toEqual([]);
    });

    it('counts only the anime it asks about in the progress, and never names the ones that ended', async () => {
        const onProgress = vi.fn<(state: AnimeCheckState) => void>();
        const context = setup({ onProgress });
        const ended = readOnce(context, 'Bleach', 'bleach', 2, ['1'], ['1']);
        readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1']);
        readOnce(context, 'One Piece', 'one piece', 3, ['1'], ['1']);
        context.db.saveAiring(ended, 20, 'finished');

        await context.checker.checkNow('auto');

        expect(onProgress.mock.calls).toEqual([
            [{ running: true, origin: 'auto', done: 0, total: 2, current: 'Naruto' }],
            [{ running: true, origin: 'auto', done: 1, total: 2, current: 'One Piece' }],
            [IDLE]
        ]);
    });

    describe('the grace window after an ongoing anime ends', () => {
        it('keeps checking an anime that transitioned from ongoing to finished until the grace window expires', async () => {
            const clock = { now: NOW };
            const context = setup({
                now: () => {
                    return clock.now;
                }
            }, clock);
            context.flags.autoDownload = true;
            const id = readOnce(context, 'Seitokai', 'seitokai', 1, ['11'], ['11', '12']);
            context.db.saveAiring(id, 191656, 'ongoing');
            clock.now = NOW + 1000;
            context.db.saveAiring(id, 191656, 'finished');
            context.resolveStream.mockResolvedValueOnce(failed(NO_SOURCES));

            const first = await context.checker.checkNow('auto');
            expect(first).toEqual({ ok: true, count: 0, titles: [], failed: 0, skipped: 0 });
            expect(context.search.mock.calls).toEqual([['seitokai', 1]]);
            expect(context.episodes.mock.calls).toEqual([['seitokai', 1, undefined]]);
            expect(context.resolveStream.mock.calls).toEqual([[{ query: 'seitokai', index: 1, episode: '12' }]]);
            expect(context.db.getEpisodeByNumber(id, '12')).toBeNull();
            expect(context.download).not.toHaveBeenCalled();

            clock.now = NOW + 1000 + FINISHED_GRACE_MS - 1;
            const second = await context.checker.checkNow('auto');
            expect(second).toEqual({ ok: true, count: 1, titles: ['Seitokai'], failed: 0, skipped: 0 });
            expect(context.search).toHaveBeenCalledTimes(2);
            expect(context.download).toHaveBeenCalledTimes(1);
            expect(context.download).toHaveBeenCalledWith(id, ['12']);
            expect(context.onNewEpisodes).toHaveBeenCalledWith({ count: 1, titles: ['Seitokai'] });
            expect(context.onLibraryChanged).toHaveBeenCalledTimes(1);

            clock.now = NOW + 1000 + FINISHED_GRACE_MS;
            const third = await context.checker.checkNow('auto');
            expect(third).toEqual({ ok: true, count: 0, titles: [], failed: 0, skipped: 0 });
            expect(context.search).toHaveBeenCalledTimes(2);
        });

        it('checks an anime in the same run when beforeCheck transitions it from ongoing to finished', async () => {
            const clock = { now: NOW };
            const order: string[] = [];
            const holder: { db?: AnimeDb; animeId?: number } = {};
            const context = setup({
                now: () => {
                    return clock.now;
                },
                beforeCheck: async () => {
                    order.push('before');
                    if (holder.db !== undefined && holder.animeId !== undefined) {
                        holder.db.saveAiring(holder.animeId, 20, 'finished');
                    }
                }
            }, clock);
            const id = readOnce(context, 'Bleach', 'bleach', 2, ['1'], ['1', '2']);
            holder.db = context.db;
            holder.animeId = id;
            context.db.saveAiring(id, 20, 'ongoing');
            context.search.mockImplementation(async (query) => {
                order.push(`search ${query}`);
                return done([{ index: 2, title: 'Bleach' }]);
            });

            const response = await context.checker.checkNow('auto');

            expect(order).toEqual(['before', 'search bleach']);
            expect(response).toEqual({ ok: true, count: 1, titles: ['Bleach'], failed: 0, skipped: 0 });
            expect(context.db.getAnime(id)?.airing).toEqual({ status: 'finished', override: null, complete: true });
            expect(context.db.airingFinishedTimes()).toEqual(new Map([[id, NOW]]));
        });

        it('stops checking during the grace window when the user marks the anime complete', async () => {
            const clock = { now: NOW };
            const context = setup({
                now: () => {
                    return clock.now;
                }
            }, clock);
            const id = readOnce(context, 'Bleach', 'bleach', 2, ['1'], ['1', '2']);
            context.db.saveAiring(id, 20, 'ongoing');
            context.db.saveAiring(id, 20, 'finished');
            context.db.setAiringOverride(id, 'complete');

            const response = await context.checker.checkNow('auto');

            expect(context.db.airingFinishedTimes()).toEqual(new Map([[id, NOW]]));
            expect(response).toEqual({ ok: true, count: 0, titles: [], failed: 0, skipped: 0 });
            expect(context.search).not.toHaveBeenCalled();
        });

        it('continues checking after the grace window expires when the user marks the anime ongoing', async () => {
            const clock = { now: NOW };
            const context = setup({
                now: () => {
                    return clock.now;
                }
            }, clock);
            context.flags.autoDownload = true;
            const id = readOnce(context, 'Bleach', 'bleach', 2, ['1'], ['1', '2']);
            context.db.saveAiring(id, 20, 'ongoing');
            context.db.saveAiring(id, 20, 'finished');
            context.db.setAiringOverride(id, 'ongoing');
            clock.now = NOW + FINISHED_GRACE_MS;

            const response = await context.checker.checkNow('auto');

            expect(context.db.airingFinishedTimes()).toEqual(new Map([[id, NOW]]));
            expect(response).toEqual({ ok: true, count: 1, titles: ['Bleach'], failed: 0, skipped: 0 });
            expect(context.search.mock.calls).toEqual([['bleach', 2]]);
            expect(context.download).toHaveBeenCalledWith(id, ['2']);
        });

        it('skips an anime that was already finished when first matched even inside the first 7 days', async () => {
            const clock = { now: NOW };
            const context = setup({
                now: () => {
                    return clock.now;
                }
            }, clock);
            const id = readOnce(context, 'Kill la Kill', 'kill la kill', 1, ['24'], ['24', '25']);
            context.db.saveAiring(id, 18679, 'finished');

            const response = await context.checker.checkNow('auto');

            expect(context.db.airingFinishedTimes()).toEqual(new Map());
            expect(response).toEqual({ ok: true, count: 0, titles: [], failed: 0, skipped: 0 });
            expect(context.search).not.toHaveBeenCalled();
        });

        it('applies the grace window per anime in a mixed library, reports progress only for checked anime, and updates lastCheck', async () => {
            const clock = { now: NOW };
            const onProgress = vi.fn<(state: AnimeCheckState) => void>();
            const writes: number[] = [];
            const context = setup({
                now: () => {
                    return clock.now;
                },
                onProgress,
                lastCheck: {
                    read: () => {
                        return null;
                    },
                    write: (time) => {
                        writes.push(time);
                    }
                }
            }, clock);
            const preFinished = readOnce(context, 'Pre Finished', 'pre', 1, ['1'], ['1', '2']);
            const expired = readOnce(context, 'Expired', 'expired', 1, ['1'], ['1', '2']);
            const overridden = readOnce(context, 'Overridden', 'overridden', 1, ['1'], ['1', '2']);
            const inGrace = readOnce(context, 'In Grace', 'grace', 1, ['1'], ['1', '2']);
            const ongoing = readOnce(context, 'Ongoing', 'ongoing', 1, ['1'], ['1', '2']);
            context.db.saveAiring(preFinished, 1, 'finished');
            context.db.saveAiring(expired, 2, 'ongoing');
            context.db.saveAiring(expired, 2, 'finished');
            context.db.saveAiring(ongoing, 5, 'ongoing');
            clock.now = NOW + FINISHED_GRACE_MS;
            context.db.saveAiring(inGrace, 4, 'ongoing');
            context.db.saveAiring(inGrace, 4, 'finished');
            context.db.saveAiring(overridden, 3, 'ongoing');
            context.db.saveAiring(overridden, 3, 'finished');
            context.db.setAiringOverride(overridden, 'complete');

            const response = await context.checker.checkNow('auto');

            expect(response).toEqual({ ok: true, count: 2, titles: ['In Grace', 'Ongoing'], failed: 0, skipped: 0 });
            expect(context.search.mock.calls).toEqual([
                ['grace', 1],
                ['ongoing', 1]
            ]);
            expect(onProgress.mock.calls).toEqual([
                [{ running: true, origin: 'auto', done: 0, total: 2, current: 'In Grace' }],
                [{ running: true, origin: 'auto', done: 1, total: 2, current: 'Ongoing' }],
                [IDLE]
            ]);
            expect(writes).toEqual([NOW + FINISHED_GRACE_MS]);
        });

        it('applies the same grace window for manual checkNow runs and bounds backward clock skew', async () => {
            const clock = { now: NOW };
            const context = setup({
                now: () => {
                    return clock.now;
                }
            }, clock);
            const id = readOnce(context, 'Seitokai', 'seitokai', 1, ['11'], ['11', '12']);
            context.db.saveAiring(id, 191656, 'ongoing');
            context.db.saveAiring(id, 191656, 'finished');

            clock.now = NOW - 10_000;
            const smallSkew = await context.checker.checkNow('manual');
            expect(smallSkew).toEqual({ ok: true, count: 1, titles: ['Seitokai'], failed: 0, skipped: 0 });

            clock.now = NOW - FINISHED_GRACE_MS;
            const largeSkew = await context.checker.checkNow('manual');
            expect(largeSkew).toEqual({ ok: true, count: 0, titles: [], failed: 0, skipped: 0 });
            expect(context.search).toHaveBeenCalledTimes(1);
        });
    });

    describe('what is known about them, brought up to date before each check', () => {
        it('is done once at the start of each check of all the anime, before the anime are chosen, so what it learns counts in that check', async () => {
            const order: string[] = [];
            const holder: { context?: Setup } = {};
            const context = setup({
                beforeCheck: async () => {
                    order.push('before');
                    (holder.context as Setup).db.saveAiring(1, 20, 'finished');
                }
            });
            holder.context = context;
            const ended = readOnce(context, 'Bleach', 'bleach', 2, ['1'], ['1', '2']);
            readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1', '2']);
            expect(ended).toBe(1);
            context.search.mockImplementation(async (query) => {
                order.push(`search ${query}`);
                return done([{ index: 1, title: query }]);
            });

            const response = await context.checker.checkNow('auto');

            expect(order).toEqual(['before', 'search naruto']);
            expect(response).toMatchObject({ count: 1, titles: ['Naruto'] });
        });

        it('is done for the check the user asks for too, and again for each check', async () => {
            const beforeCheck = vi.fn(async (): Promise<void> => {
                return undefined;
            });
            const context = setup({ beforeCheck });
            readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1']);

            await context.checker.checkNow('manual');
            await context.checker.checkNow('auto');

            expect(beforeCheck).toHaveBeenCalledTimes(2);
        });

        it('is not done when the automatic check is off, nor for the check of a single anime', async () => {
            const beforeCheck = vi.fn(async (): Promise<void> => {
                return undefined;
            });
            const context = setup({ beforeCheck });
            const id = readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1']);
            context.flags.enabled = false;

            await context.checker.checkNow('auto');
            await context.checker.checkAnime(id);

            expect(beforeCheck).not.toHaveBeenCalled();
        });

        it('tells the screen a check is going on while it is done, before there is a number of anime', async () => {
            const seen: AnimeCheckState[] = [];
            const holder: { context?: Setup } = {};
            const context = setup({
                beforeCheck: async () => {
                    seen.push((holder.context as Setup).checker.state());
                }
            });
            holder.context = context;
            readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1']);

            await context.checker.checkNow('manual');

            expect(seen).toEqual([{ running: true, origin: 'manual', done: 0, total: 0, current: null }]);
        });

        it('goes on with all the anime that are not known to have ended when it fails', async () => {
            const context = setup({
                beforeCheck: async () => {
                    throw new Error('AniList is down');
                }
            });
            readOnce(context, 'Bleach', 'bleach', 2, ['1'], ['1', '2']);
            readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1', '2']);

            const response = await context.checker.checkNow('auto');

            expect(response).toMatchObject({ ok: true, count: 2, failed: 0 });
        });

        it('ends the state when there is nothing to ask about after it', async () => {
            const onProgress = vi.fn<(state: AnimeCheckState) => void>();
            const context = setup({
                onProgress,
                beforeCheck: async () => {
                    return undefined;
                }
            });

            await context.checker.checkNow('auto');

            expect(onProgress.mock.calls).toEqual([[{ running: true, origin: 'auto', done: 0, total: 0, current: null }], [IDLE]]);
            expect(context.checker.state()).toEqual(IDLE);
        });

        it('ends the state when the checker is stopped while it is done', async () => {
            const holder: { context?: Setup } = {};
            const context = setup({
                beforeCheck: async () => {
                    (holder.context as Setup).checker.stop();
                }
            });
            holder.context = context;
            readOnce(context, 'Naruto', 'naruto', 1, ['1'], ['1']);

            await context.checker.checkNow('auto');

            expect(context.search).not.toHaveBeenCalled();
            expect(context.checker.state()).toEqual(IDLE);
        });

        it('synchronizes sourceProvider before reading the library in checkNow and checkAnime, and updates provider even without sourceId', async () => {
            const events: string[] = [];
            const context = setup({
                sourceProvider: () => {
                    events.push('provider');
                    return 'miruro.cx';
                }
            });
            const anime = context.db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 2, sourceId: 'naruto-1', sourceProvider: 'hianime.at' });
            context.db.registerEpisodesBaseline(anime.id, ['1']);
            context.search.mockImplementation(async () => {
                events.push('search');
                return { status: 'done', value: [{ index: 5, title: 'Naruto' }] };
            });
            context.episodes.mockResolvedValue({ status: 'done', value: ['1', '2'] });

            await context.checker.checkNow('manual');
            expect(events[0]).toBe('provider');
            context.db.invalidateOtherProvider('miruro.cx');
            expect(context.db.getAnime(anime.id)?.searchIndex).toBe(5);

            events.length = 0;
            await context.checker.checkAnime(anime.id);
            expect(events[0]).toBe('provider');
        });
    });
});
