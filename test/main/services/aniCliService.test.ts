import { createHash } from 'node:crypto';
import { patchAniCli } from '@main/services/aniPatches';
import { SELECTION_LINES } from '../../helpers/aniCliScripts';
import { MAX_SEARCH_RESULTS, type AniRunResult } from '@shared/anime';
import type { AniClearance, SiteClearance } from '@main/services/aniClearance';
import { AniCliLocator, type AniLocations, type AniPrograms, type AniTools, type AniToolsFs } from '@main/services/aniCliLocator';
import { AniCliService, type AniDownloadOptions } from '@main/services/aniCliService';
import type { AniRunHandle, AniRunOptions, AniRunOutcome, MenuChoice } from '@main/services/aniCliRunner';

const NOW = 1_700_000_000_000;

beforeEach(() => {
    vi.spyOn(Date, 'now').mockReturnValue(NOW);
});

afterEach(() => {
    vi.restoreAllMocks();
});

const LOCATIONS: AniLocations = {
    scriptsDir: '/app/resources/ani-scripts',
    dataDir: '/data/anime'
};
const SCRIPT = '/data/tools/anicli/abc/ani-cli';
const BUSYBOX = '/data/tools/busybox/1.35/busybox';
const CURL = '/data/tools/curl/8.0/curl';
const RUNNER = '/app/resources/ani-scripts/pullwave-run.sh';
const TOOLS: AniTools = {
    ytdlp: { path: '/data/tools/ytdlp/1/yt-dlp', source: 'installed' },
    ffmpeg: { path: '/data/tools/ffmpeg/b/bin/ffmpeg', source: 'installed' },
    deno: null,
    ffprobe: null
};

function outcome(partial: Partial<AniRunOutcome> = {}): AniRunOutcome {
    return { exitCode: 1, output: '', menuChoices: [], destination: null, moreResults: false, downloadFailed: false, server: null, ...partial };
}

function animeChoices(...titles: string[]): MenuChoice[] {
    return titles.map((title, position) => {
        return { prompt: 'Select anime:', choice: `${position + 1} ${title}` };
    });
}

function episodeChoices(...numbers: string[]): MenuChoice[] {
    return numbers.map((number) => {
        return { prompt: 'Select episode:', choice: number };
    });
}

function done(value: AniRunOutcome): AniRunResult<AniRunOutcome> {
    return { status: 'done', value };
}

interface Setup {
    service: AniCliService;
    run: ReturnType<typeof vi.fn>;
    cancel: ReturnType<typeof vi.fn>;
    prepareTools: ReturnType<typeof vi.spyOn>;
    callsOf: () => AniRunOptions[];
}

interface SetupOptions {
    subtitleLabels?: () => string[];
    scriptText?: string;
    clearance?: Pick<AniClearance, 'current' | 'renew'>;
}

const ALL_INSTALLED: AniPrograms = {
    anicli: () => {
        return SCRIPT;
    },
    busybox: () => {
        return '/nonexistent/busybox';
    },
    curl: () => {
        return CURL;
    }
};

function setup(results: Array<AniRunResult<AniRunOutcome>>, scriptExists: Array<boolean> = [true, true, true], options: SetupOptions = {}): Setup {
    let existsCalls = 0;
    const fs: AniToolsFs = {
        exists: () => {
            return true;
        },
        mkdir: () => {
            return undefined;
        },
        symlink: () => {
            return undefined;
        },
        readlink: () => {
            return null;
        },
        remove: () => {
            return undefined;
        },
        readText: (path) => {
            return path === SCRIPT ? (options.scriptText ?? null) : null;
        },
        writeText: () => {
            return undefined;
        }
    };
    const programs: AniPrograms = {
        anicli: () => {
            const answer = scriptExists[existsCalls] ?? scriptExists[scriptExists.length - 1] ?? false;
            existsCalls += 1;
            return answer ? SCRIPT : null;
        },
        busybox: () => {
            return BUSYBOX;
        },
        curl: () => {
            return CURL;
        }
    };
    const locator = new AniCliLocator(LOCATIONS, programs, fs, 'linux');
    const prepareTools = vi.spyOn(locator, 'prepareTools');
    const cancel = vi.fn();
    const queue = [...results];
    const run = vi.fn((): AniRunHandle => {
        const next = queue.shift() ?? done(outcome());
        return { result: Promise.resolve(next), cancel };
    });
    const service = new AniCliService({ locator, customScriptPath: () => { return ''; }, tools: () => { return TOOLS; }, subtitleLabels: options.subtitleLabels, clearance: options.clearance, run });
    return {
        service,
        run,
        cancel,
        prepareTools,
        callsOf: () => {
            return run.mock.calls.map((call) => {
                return (call as unknown as [AniRunOptions])[0];
            });
        }
    };
}

describe('AniCliService and a source behind the check of Cloudflare', () => {
    const SITE_SCRIPT = 'miruro_base="https://miruro.cx"\n';
    const BLOCKED = done(outcome({ output: 'Blocked by cloudflare.' }));
    const OLD: SiteClearance = { host: 'miruro.cx', cookie: 'cf_clearance=old', userAgent: 'Browser 0' };
    const NEW: SiteClearance = { host: 'miruro.cx', cookie: 'cf_clearance=new', userAgent: 'Browser 1' };

    function cleared(first: SiteClearance | null) {
        return {
            current: vi.fn<AniClearance['current']>().mockReturnValueOnce(first).mockReturnValue(NEW),
            renew: vi.fn<AniClearance['renew']>().mockResolvedValue(null)
        };
    }

    it('runs with what is kept, and when it is refused renews it and runs the same again', async () => {
        const clearance = cleared(OLD);
        const { service, callsOf } = setup([BLOCKED, done(outcome({ menuChoices: animeChoices('Naruto') }))], [true], { scriptText: SITE_SCRIPT, clearance });
        expect(await service.search('naruto')).toEqual({ status: 'done', value: [{ index: 1, title: 'Naruto' }] });
        const [first, second] = callsOf();
        expect(first?.env).toMatchObject({ PULLWAVE_SITE: 'https://miruro.cx', PULLWAVE_SITE_COOKIE: 'cf_clearance=old', PULLWAVE_SITE_USER_AGENT: 'Browser 0' });
        expect(second?.env).toMatchObject({ PULLWAVE_SITE: 'https://miruro.cx', PULLWAVE_SITE_COOKIE: 'cf_clearance=new', PULLWAVE_SITE_USER_AGENT: 'Browser 1' });
        expect(second?.args).toEqual(first?.args);
        expect(clearance.current.mock.calls).toEqual([['miruro.cx'], ['miruro.cx']]);
        expect(clearance.renew.mock.calls).toEqual([['miruro.cx', OLD]]);
    });

    it('does the same for a download, which keeps telling its progress', async () => {
        const clearance = cleared(null);
        const onProgress = vi.fn();
        const { service, callsOf } = setup([BLOCKED, done(outcome({ exitCode: 0, destination: '/d/1.mp4' }))], [true], { scriptText: SITE_SCRIPT, clearance });
        expect(await service.download({ query: 'naruto', index: 1, episode: '1', downloadDir: '/d', onProgress }).result).toEqual({ status: 'done', value: { filePath: '/d/1.mp4' } });
        expect(callsOf()[0]?.env).not.toHaveProperty('PULLWAVE_SITE_COOKIE');
        expect(callsOf()[1]?.onProgress).toBe(onProgress);
        expect(clearance.renew.mock.calls).toEqual([['miruro.cx', null]]);
    });

    it('gives the reason when it cannot be renewed', async () => {
        const clearance = cleared(null);
        clearance.renew.mockResolvedValue({ code: 'HELPER_MISSING', raw: 'no docker' });
        const { service, run } = setup([BLOCKED], [true], { scriptText: SITE_SCRIPT, clearance });
        expect(await service.episodes('naruto', 1)).toEqual({ status: 'error', error: { code: 'HELPER_MISSING', raw: 'no docker' } });
        expect(run).toHaveBeenCalledTimes(1);
    });

    it('only says it was blocked when the site of the script is not known', async () => {
        const clearance = cleared(null);
        const { service, run } = setup([BLOCKED], [true], { scriptText: 'no site here', clearance });
        expect(await service.search('naruto')).toMatchObject({ status: 'error', error: { code: 'BLOCKED', raw: 'Blocked by cloudflare.' } });
        expect(run).toHaveBeenCalledTimes(1);
        expect(clearance.renew).not.toHaveBeenCalled();
    });
});

describe('AniCliService subtitles', () => {
    const PATCHABLE = ['# header', 'miruro_media() {', SELECTION_LINES, '}'].join('\n');

    it('passes the languages to try to ani-cli', async () => {
        const { service, callsOf } = setup([done(outcome({ exitCode: 0 }))], [true], { subtitleLabels: () => { return ['Portuguese', 'English']; } });
        await service.download({ query: 'naruto', index: 1, episode: '1', downloadDir: '/d' }).result;
        expect(callsOf()[0]?.env).toMatchObject({ PULLWAVE_SUB_LABELS: 'Portuguese|English' });
    });

    it('leaves the choice to ani-cli when no languages are given', async () => {
        const { service, callsOf } = setup([done(outcome({ menuChoices: animeChoices('Naruto') }))]);
        await service.search('naruto');
        expect(callsOf()[0]?.env).toMatchObject({ PULLWAVE_SUB_LABELS: '' });
    });

    it('runs the patched copy of the script when it can be patched', async () => {
        const { service, callsOf } = setup([done(outcome({ exitCode: 0 }))], [true], { scriptText: PATCHABLE });
        await service.download({ query: 'naruto', index: 1, episode: '1', downloadDir: '/d' }).result;
        const patched = patchAniCli(PATCHABLE) as string;
        expect(callsOf()[0]?.args.slice(0, 3)).toEqual(['sh', RUNNER, `/data/anime/ani-cli.${createHash('sha256').update(patched).digest('hex').slice(0, 16)}.patched`]);
    });

    it('runs the script as it is when it cannot be patched', async () => {
        const { service, callsOf } = setup([done(outcome({ exitCode: 0 }))], [true], { scriptText: 'something else' });
        await service.download({ query: 'naruto', index: 1, episode: '1', downloadDir: '/d' }).result;
        expect(callsOf()[0]?.args.slice(0, 3)).toEqual(['sh', RUNNER, SCRIPT]);
    });
});

describe('AniCliService.resolveSubtitles', () => {
    const LINK = 'https://hls.example.top/v/abc/1080/index.m3u8';
    const request = { query: 'naruto', index: 2, episode: '4' };
    const ENGLISH = '{"label":"English","src":"https://s/en.vtt","default":true}';
    const PORTUGUESE = '{"label":"Portuguese","src":"https://s/pt.vtt"}';
    const printed = ['All links:', `1080 >${LINK}`, 'Selected link:', LINK, 'Subtitles:', 'https://s/en.vtt', 'Referer:', 'https://embed.example/', 'Subtitle list:', ENGLISH, PORTUGUESE].join('\n');

    it('asks ani-cli the way it does to watch, and reads the subtitles and the referer', async () => {
        const { service, callsOf } = setup([done(outcome({ exitCode: 0, output: printed }))]);
        expect(await service.resolveSubtitles(request)).toEqual({
            status: 'done',
            value: {
                referer: 'https://embed.example/',
                subtitles: [
                    { label: 'English', src: 'https://s/en.vtt' },
                    { label: 'Portuguese', src: 'https://s/pt.vtt' }
                ]
            }
        });
        const [call] = callsOf();
        expect(call?.args).toEqual(['sh', RUNNER, SCRIPT, '-S', '2', '-e', '4', '-q', 'best', 'naruto']);
        expect(call?.env).toMatchObject({ ANI_CLI_PLAYER: 'debug', ANI_CLI_MODE: 'sub', ANI_CLI_DOWNLOAD_DIR: '.', PULLWAVE_SEARCH_MIN: '2' });
    });

    it('asks ani-cli to read the search up to the position of the anime whose subtitles are asked for', async () => {
        const { service, callsOf } = setup([done(outcome({ exitCode: 0, output: printed }))]);
        await service.resolveSubtitles({ ...request, index: 33 });
        expect(callsOf()[0]?.args).toEqual(['sh', RUNNER, SCRIPT, '-S', '33', '-e', '4', '-q', 'best', 'naruto']);
        expect(callsOf()[0]?.env).toMatchObject({ PULLWAVE_SEARCH_MIN: '33' });
    });

    it('gives an empty list when the script reports no subtitles', async () => {
        const output = ['Selected link:', LINK, 'Subtitles:', 'Referer:', 'https://embed.example/'].join('\n');
        const { service } = setup([done(outcome({ exitCode: 0, output }))]);
        expect(await service.resolveSubtitles(request)).toEqual({ status: 'done', value: { referer: 'https://embed.example/', subtitles: [] } });
    });

    it('maps what ani-cli reports when the episode cannot be played', async () => {
        const { service } = setup([done(outcome({ exitCode: 1, output: 'No sources found for dub!\n' }))]);
        expect(await service.resolveSubtitles(request)).toEqual({ status: 'error', error: { code: 'NO_SOURCES', raw: 'No sources found for dub!', details: { occurredAt: NOW, exitCode: 1, operation: 'Asking ani-cli for the stream of an episode' } } });
    });

    it('does not trust a list when ani-cli failed, nor one that comes without a stream', async () => {
        expect((await setup([done(outcome({ exitCode: 1, output: printed }))]).service.resolveSubtitles(request)).status).toBe('error');
        const noStream = ['Subtitle list:', ENGLISH].join('\n');
        expect(await setup([done(outcome({ exitCode: 0, output: noStream }))]).service.resolveSubtitles(request)).toEqual({
            status: 'error',
            error: { code: 'UNKNOWN', raw: noStream, details: { occurredAt: NOW, exitCode: 0, operation: 'Asking ani-cli for the stream of an episode' } }
        });
    });

    it('rejects an invalid request without running anything, and reports a missing ani-cli', async () => {
        const invalid = setup([]);
        expect(await invalid.service.resolveSubtitles({ ...request, episode: '1; rm -rf /' })).toEqual({ status: 'error', error: { code: 'UNKNOWN', raw: 'Invalid episode: 1; rm -rf /' } });
        expect(invalid.run).not.toHaveBeenCalled();
        const missing = setup([], [false]);
        expect(await missing.service.resolveSubtitles(request)).toEqual({
            status: 'error',
            error: { code: 'UNKNOWN', raw: 'ani-cli is not installed.' }
        });
        expect(missing.run).not.toHaveBeenCalled();
    });

    it('passes on a failure to start and on a cancellation', async () => {
        const failure: AniRunResult<AniRunOutcome> = { status: 'error', error: { code: 'BINARY_MISSING', raw: 'spawn ENOENT' } };
        expect(await setup([failure]).service.resolveSubtitles(request)).toEqual(failure);
        expect(await setup([{ status: 'cancelled' }]).service.resolveSubtitles(request)).toEqual({ status: 'cancelled' });
    });
});

describe('AniCliService.resolveStream', () => {
    const LINK = 'https://hls.example.top/v/abc/1080/index.m3u8';
    const request = { query: 'naruto', index: 2, episode: '4' };
    const printed = ['All links:', `1080 >${LINK}`, 'Selected link:', LINK, 'Subtitles:', 'https://s/pt.vtt', 'Referer:', 'https://embed.example/'].join('\n');

    it('asks ani-cli to print the address, without downloading, and reads it', async () => {
        const { service, callsOf } = setup([done(outcome({ exitCode: 0, output: printed }))]);
        expect(await service.resolveStream(request)).toEqual({ status: 'done', value: { url: LINK, subtitleUrl: 'https://s/pt.vtt', referer: 'https://embed.example/', subtitles: [] } });

        const [call] = callsOf();
        expect(call?.args).toEqual(['sh', RUNNER, SCRIPT, '-S', '2', '-e', '4', '-q', 'best', 'naruto']);
        expect(call?.env).toMatchObject({ ANI_CLI_PLAYER: 'debug', ANI_CLI_MODE: 'sub', ANI_CLI_DOWNLOAD_DIR: '.', PULLWAVE_SEARCH_MIN: '2' });
    });

    it('asks ani-cli to read the search up to the position of the anime to watch', async () => {
        const { service, callsOf } = setup([done(outcome({ exitCode: 0, output: printed }))]);
        await service.resolveStream({ ...request, index: 33 });
        expect(callsOf()[0]?.args).toEqual(['sh', RUNNER, SCRIPT, '-S', '33', '-e', '4', '-q', 'best', 'naruto']);
        expect(callsOf()[0]?.env).toMatchObject({ PULLWAVE_SEARCH_MIN: '33' });
    });

    it('maps what ani-cli reports when there is no address', async () => {
        const { service } = setup([done(outcome({ exitCode: 1, output: 'No sources found for dub!\n' }))]);
        expect(await service.resolveStream(request)).toEqual({ status: 'error', error: { code: 'NO_SOURCES', raw: 'No sources found for dub!', details: { occurredAt: NOW, exitCode: 1, operation: 'Asking ani-cli for the stream of an episode' } } });
    });

    it('does not trust an address when ani-cli failed', async () => {
        const { service } = setup([done(outcome({ exitCode: 1, output: printed }))]);
        expect((await service.resolveStream(request)).status).toBe('error');
    });

    it('fails when ani-cli ends well but printed no address', async () => {
        const { service } = setup([done(outcome({ exitCode: 0, output: 'nothing useful' }))]);
        expect(await service.resolveStream(request)).toEqual({ status: 'error', error: { code: 'UNKNOWN', raw: 'nothing useful', details: { occurredAt: NOW, exitCode: 0, operation: 'Asking ani-cli for the stream of an episode' } } });
    });

    it('rejects an invalid request without running anything', async () => {
        const { service, run } = setup([]);
        expect(await service.resolveStream({ ...request, episode: '1; rm -rf /' })).toEqual({ status: 'error', error: { code: 'UNKNOWN', raw: 'Invalid episode: 1; rm -rf /' } });
        expect(run).not.toHaveBeenCalled();
    });

    it('reports a missing ani-cli', async () => {
        const { service, run } = setup([], [false]);
        expect(await service.resolveStream(request)).toEqual({
            status: 'error',
            error: { code: 'UNKNOWN', raw: 'ani-cli is not installed.' }
        });
        expect(run).not.toHaveBeenCalled();
    });

    it('passes on a failure to start and on a cancellation', async () => {
        const failure: AniRunResult<AniRunOutcome> = { status: 'error', error: { code: 'BINARY_MISSING', raw: 'spawn ENOENT' } };
        expect(await setup([failure]).service.resolveStream(request)).toEqual(failure);
        expect(await setup([{ status: 'cancelled' }]).service.resolveStream(request)).toEqual({ status: 'cancelled' });
    });
});

describe('AniCliService and the servers of the source', () => {
    const LINK = 'https://hls.example.top/v/abc/1080/index.m3u8';

    it('tells ani-cli which ones to leave out, and says which one was used', async () => {
        const { service, callsOf } = setup([done(outcome({ exitCode: 0, output: `Selected link:\n${LINK}`, server: '1080p B' }))]);
        expect(await service.resolveStream({ query: 'naruto', index: 1, episode: '1', skipServers: ['1080p A', '720p A'] })).toEqual({ status: 'done', value: { url: LINK, subtitleUrl: null, referer: null, subtitles: [], server: '1080p B' } });
        expect(callsOf()[0]?.env).toMatchObject({ PULLWAVE_SKIP_SERVERS: '1080p A|720p A' });
    });

    it('does the same for a download, and leaves the variable out when there is none to leave out', async () => {
        const onServer = vi.fn();
        const { service, callsOf } = setup([done(outcome({ exitCode: 0 })), done(outcome({ exitCode: 0 }))]);
        await service.download({ query: 'naruto', index: 1, episode: '1', downloadDir: '/d', skipServers: ['1080p A'], onServer }).result;
        await service.download({ query: 'naruto', index: 1, episode: '1', downloadDir: '/d', skipServers: [] }).result;
        expect(callsOf()[0]?.env).toMatchObject({ PULLWAVE_SKIP_SERVERS: '1080p A' });
        expect(callsOf()[0]?.onServer).toBe(onServer);
        expect(callsOf()[1]?.env).not.toHaveProperty('PULLWAVE_SKIP_SERVERS');
    });
});

describe('AniCliService.isAvailable', () => {
    it('is true when a copy of ani-cli exists', () => {
        expect(setup([]).service.isAvailable()).toBe(true);
    });

    it('is false when there is none', () => {
        expect(setup([], [false]).service.isAvailable()).toBe(false);
    });
});

describe('AniCliService.search', () => {
    it.each(['before', 'while'] as const)('stops ani-cli when it is given up %s it runs', async (moment) => {
        const { service, cancel } = setup([done(outcome({ menuChoices: animeChoices('Naruto') }))]);
        const giveUp = new AbortController();
        if (moment === 'before') {
            giveUp.abort();
        }
        const searching = service.search('naruto', 1, giveUp.signal);
        giveUp.abort();
        await searching;
        expect(cancel).toHaveBeenCalledTimes(1);
    });

    it('leaves ani-cli alone when it is given up after it ended', async () => {
        const { service, cancel } = setup([done(outcome({ menuChoices: animeChoices('Naruto') }))]);
        const giveUp = new AbortController();
        await service.search('naruto', 1, giveUp.signal);
        giveUp.abort();
        expect(cancel).not.toHaveBeenCalled();
    });

    it('runs ani-cli with the cleaned query in an isolated environment', async () => {
        const { service, callsOf, prepareTools } = setup([done(outcome({ menuChoices: animeChoices('Naruto') }))]);
        await service.search('-d naruto &');

        expect(prepareTools).toHaveBeenCalledWith(TOOLS);
        const [call] = callsOf();
        expect(call?.binary).toBe(BUSYBOX);
        expect(call?.args).toEqual(['sh', RUNNER, SCRIPT, 'd naruto']);
        expect(call?.env).toMatchObject({
            PATH: '/data/anime/tools',
            ANI_CLI_MODE: 'sub',
            ANI_CLI_DOWNLOAD_DIR: '.',
            ANI_CLI_TMP_DIR: '.',
            ANI_CLI_MENU: 'pullwave_menu',
            PULLWAVE_SEARCH_MIN: '1'
        });
    });

    it.each([
        [undefined, '1'],
        [1, '1'],
        [30, '30'],
        [2.7, '2'],
        [0, '1'],
        [-4, '1'],
        [MAX_SEARCH_RESULTS, String(MAX_SEARCH_RESULTS)],
        [MAX_SEARCH_RESULTS + 400, String(MAX_SEARCH_RESULTS)]
    ])('asks ani-cli for at least the position %s of the search, never past the most results listed (%s)', async (atLeast, asked) => {
        const { service, callsOf } = setup([done(outcome({ menuChoices: animeChoices('Naruto') }))]);
        await service.search('naruto', atLeast);

        expect(callsOf()).toHaveLength(1);
        expect(callsOf()[0]?.args).toEqual(['sh', RUNNER, SCRIPT, 'naruto']);
        expect(callsOf()[0]?.env).toMatchObject({ PULLWAVE_SEARCH_MIN: asked });
    });

    it('lists the results with whether the source has more after them', async () => {
        const { service } = setup([done(outcome({ menuChoices: animeChoices('One', 'Two'), moreResults: true }))]);
        expect(await service.searchListing('naruto', 1)).toEqual({
            status: 'done',
            value: { results: [{ index: 1, title: 'One' }, { index: 2, title: 'Two' }], hasNextPage: true, limited: false }
        });
    });

    it('says the source has no more when ani-cli did not say so', async () => {
        const { service } = setup([done(outcome({ menuChoices: animeChoices('One'), moreResults: false }))]);
        expect(await service.searchListing('naruto')).toEqual({ status: 'done', value: { results: [{ index: 1, title: 'One' }], hasNextPage: false, limited: false } });
    });

    it('gives only the results from `search`, without the listing', async () => {
        const { service } = setup([done(outcome({ menuChoices: animeChoices('One', 'Two'), moreResults: true }))]);
        expect(await service.search('naruto')).toEqual({ status: 'done', value: [{ index: 1, title: 'One' }, { index: 2, title: 'Two' }] });
    });

    describe('when the source has more results than the most that are listed', () => {
        function titles(count: number): string[] {
            return Array.from({ length: count }, (_value, position) => {
                return `Anime ${String(position + 1)}`;
            });
        }

        it('lists no more than the most allowed and says the list is limited, not that the source has no more', async () => {
            const { service } = setup([done(outcome({ menuChoices: animeChoices(...titles(MAX_SEARCH_RESULTS + 15)), moreResults: true }))]);
            const answer = await service.searchListing('a', MAX_SEARCH_RESULTS);

            expect(answer.status).toBe('done');
            const listing = answer.status === 'done' ? answer.value : null;
            expect(listing?.results).toHaveLength(MAX_SEARCH_RESULTS);
            expect(listing?.results[0]).toEqual({ index: 1, title: 'Anime 1' });
            expect(listing?.results[MAX_SEARCH_RESULTS - 1]).toEqual({ index: MAX_SEARCH_RESULTS, title: `Anime ${String(MAX_SEARCH_RESULTS)}` });
            expect(listing?.hasNextPage).toBe(false);
            expect(listing?.limited).toBe(true);
        });

        it('is limited when it reaches the most allowed and the source has more', async () => {
            const { service } = setup([done(outcome({ menuChoices: animeChoices(...titles(MAX_SEARCH_RESULTS)), moreResults: true }))]);
            const answer = await service.searchListing('a');
            expect(answer.status === 'done' && answer.value.results).toHaveLength(MAX_SEARCH_RESULTS);
            expect(answer.status === 'done' && answer.value.hasNextPage).toBe(false);
            expect(answer.status === 'done' && answer.value.limited).toBe(true);
        });

        it('is not limited when the most allowed are exactly all the source has', async () => {
            const { service } = setup([done(outcome({ menuChoices: animeChoices(...titles(MAX_SEARCH_RESULTS)), moreResults: false }))]);
            const answer = await service.searchListing('a');
            expect(answer.status === 'done' && answer.value.results).toHaveLength(MAX_SEARCH_RESULTS);
            expect(answer.status === 'done' && answer.value.hasNextPage).toBe(false);
            expect(answer.status === 'done' && answer.value.limited).toBe(false);
        });

        it('is limited when ani-cli gave more than the most allowed even if it did not say the source has more', async () => {
            const { service } = setup([done(outcome({ menuChoices: animeChoices(...titles(MAX_SEARCH_RESULTS + 1)), moreResults: false }))]);
            const answer = await service.searchListing('a');
            expect(answer.status === 'done' && answer.value.results).toHaveLength(MAX_SEARCH_RESULTS);
            expect(answer.status === 'done' && answer.value.hasNextPage).toBe(false);
            expect(answer.status === 'done' && answer.value.limited).toBe(true);
        });

        it('keeps asking for more while the list is under the most allowed', async () => {
            const { service } = setup([done(outcome({ menuChoices: animeChoices(...titles(MAX_SEARCH_RESULTS - 1)), moreResults: true }))]);
            const answer = await service.searchListing('a');
            expect(answer.status === 'done' && answer.value.hasNextPage).toBe(true);
            expect(answer.status === 'done' && answer.value.limited).toBe(false);
        });
    });

    it('knows the site ani-cli reads the anime from once it has run the script, and not before', async () => {
        const { service } = setup([done(outcome({ menuChoices: animeChoices('Naruto') }))], [true], { scriptText: '#!/bin/sh\nbase_api="https://hianime.at"' });
        expect(service.provider).toBeNull();
        await service.search('naruto');
        expect(service.provider).toBe('hianime.at');
    });

    it('returns the results in the order ani-cli listed them', async () => {
        const { service } = setup([done(outcome({ menuChoices: animeChoices('Cyberpunk: Edgerunners', 'Cyberpunk: Edgerunners 2') }))]);
        expect(await service.search('cyberpunk')).toEqual({
            status: 'done',
            value: [
                { index: 1, title: 'Cyberpunk: Edgerunners' },
                { index: 2, title: 'Cyberpunk: Edgerunners 2' }
            ]
        });
    });

    it('tells apart the results that have the same title by what the id of the source says', async () => {
        const choices: MenuChoice[] = [
            { prompt: 'Select anime:', choice: '1 pwid:nisekoi-false-love-603 Nisekoi: False Love' },
            { prompt: 'Select anime:', choice: '2 pwid:nisekoi-false-love-season-2-605 Nisekoi: False Love' },
            { prompt: 'Select anime:', choice: '3 pwid:nisekoi-ova-604 Nisekoi OVA' }
        ];
        const { service } = setup([done(outcome({ menuChoices: choices }))]);
        expect(await service.search('nisekoi')).toEqual({
            status: 'done',
            value: [
                { index: 1, title: 'Nisekoi: False Love', sourceId: 'nisekoi-false-love-603' },
                { index: 2, title: 'Nisekoi: False Love (season 2)', sourceId: 'nisekoi-false-love-season-2-605' },
                { index: 3, title: 'Nisekoi OVA', sourceId: 'nisekoi-ova-604' }
            ]
        });
    });

    it('leaves the results with the same title as they are when the script gives no ids', async () => {
        const { service } = setup([done(outcome({ menuChoices: animeChoices('Nisekoi: False Love', 'Nisekoi: False Love') }))]);
        expect(await service.search('nisekoi')).toEqual({
            status: 'done',
            value: [
                { index: 1, title: 'Nisekoi: False Love' },
                { index: 2, title: 'Nisekoi: False Love' }
            ]
        });
    });

    it('skips menu lines that are not numbered titles', async () => {
        const { service } = setup([done(outcome({ menuChoices: [...animeChoices('Naruto'), { prompt: 'Select anime:', choice: 'garbage' }] }))]);
        expect(await service.search('naruto')).toEqual({ status: 'done', value: [{ index: 1, title: 'Naruto' }] });
    });

    it('ignores choices made for other prompts', async () => {
        const { service } = setup([done(outcome({ menuChoices: [...episodeChoices('1', '2'), ...animeChoices('Naruto')] }))]);
        expect(await service.search('naruto')).toEqual({ status: 'done', value: [{ index: 1, title: 'Naruto' }] });
    });

    it('treats a lone result, picked by ani-cli, as the first one', async () => {
        const { service } = setup([done(outcome({ menuChoices: episodeChoices('1', '2', '3') }))]);
        expect(await service.search('Kaguya-sama')).toEqual({ status: 'done', value: [{ index: 1, title: 'Kaguya-sama', unconfirmed: true }] });
    });

    it('lists a lone result with its own title, and no mark, when the menu shows it (the script of the app)', async () => {
        const { service } = setup([done(outcome({ menuChoices: [{ prompt: 'Select anime:', choice: '1 pwid:trails-of-cold-steel-9 The Legend of Heroes: Trails of Cold Steel - Northern War' }] }))]);
        expect(await service.search('The Cold Sato-san is Only Sweet to Me')).toEqual({
            status: 'done',
            value: [{ index: 1, title: 'The Legend of Heroes: Trails of Cold Steel - Northern War', sourceId: 'trails-of-cold-steel-9' }]
        });
    });

    it('does not mark as unconfirmed the results of a list of several anime', async () => {
        const { service } = setup([done(outcome({ menuChoices: animeChoices('Naruto', 'Naruto Shippuden') }))]);
        const result = await service.search('naruto');
        expect(result).toEqual({ status: 'done', value: [{ index: 1, title: 'Naruto' }, { index: 2, title: 'Naruto Shippuden' }] });
    });

    it('treats a clean exit without any menu as a lone result with a single episode', async () => {
        const { service } = setup([done(outcome({ exitCode: 0, output: 'hianime.at links fetched\n' }))]);
        expect(await service.search('kimi no na wa')).toEqual({ status: 'done', value: [{ index: 1, title: 'kimi no na wa', unconfirmed: true }] });
    });

    it('maps what ani-cli reports when there is nothing to list', async () => {
        const { service } = setup([done(outcome({ output: 'No results found!\n' }))]);
        expect(await service.search('zzzz')).toEqual({ status: 'error', error: { code: 'NO_RESULTS', raw: 'No results found!', details: { occurredAt: NOW, exitCode: 1, operation: 'Searching for the anime with ani-cli' } } });
    });

    it('does not run anything for an empty search', async () => {
        const { service, run } = setup([]);
        expect(await service.search(' -- &&& ')).toEqual({ status: 'error', error: { code: 'UNKNOWN', raw: 'The search is empty.' } });
        expect(run).not.toHaveBeenCalled();
    });

    it('reports a missing ani-cli', async () => {
        const { service, run } = setup([], [false]);
        expect(await service.search('naruto')).toEqual({
            status: 'error',
            error: { code: 'UNKNOWN', raw: 'ani-cli is not installed.' }
        });
        expect(run).not.toHaveBeenCalled();
    });

    it('passes on a failure to start the program', async () => {
        const failure: AniRunResult<AniRunOutcome> = { status: 'error', error: { code: 'BINARY_MISSING', raw: 'spawn ENOENT' } };
        expect(await setup([failure]).service.search('naruto')).toEqual(failure);
    });

    it('passes on a cancellation', async () => {
        expect(await setup([{ status: 'cancelled' }]).service.search('naruto')).toEqual({ status: 'cancelled' });
    });
});

describe('AniCliService.episodes', () => {
    it('lists the episodes of the chosen result', async () => {
        const { service, callsOf } = setup([done(outcome({ menuChoices: episodeChoices('1', '2', '3') }))]);
        expect(await service.episodes('cyberpunk edgerunners', 2)).toEqual({ status: 'done', value: ['1', '2', '3'] });
        expect(callsOf()[0]?.args).toEqual(['sh', RUNNER, SCRIPT, '-S', '2', 'cyberpunk edgerunners']);
        expect(callsOf()[0]?.env).toMatchObject({ ANI_CLI_MODE: 'sub' });
    });

    it('asks ani-cli to read the search up to the position of the result, so one past the first page is found', async () => {
        const { service, callsOf } = setup([done(outcome({ menuChoices: episodeChoices('1', '2') }))]);
        expect(await service.episodes('naruto', 45)).toEqual({ status: 'done', value: ['1', '2'] });
        expect(callsOf()[0]?.args).toEqual(['sh', RUNNER, SCRIPT, '-S', '45', 'naruto']);
        expect(callsOf()[0]?.env).toMatchObject({ PULLWAVE_SEARCH_MIN: '45' });
    });

    it('asks for the same position when it confirms episode 1 of an anime that ani-cli does not list', async () => {
        const { service, callsOf } = setup([done(outcome({ exitCode: 0, output: 'links fetched\n' })), done(outcome({ exitCode: 0 }))]);
        await service.episodes('naruto', 45);
        expect(callsOf()).toHaveLength(2);
        expect(callsOf()[0]?.env).toMatchObject({ PULLWAVE_SEARCH_MIN: '45' });
        expect(callsOf()[1]?.args).toEqual(['sh', RUNNER, SCRIPT, '-S', '45', '-e', '1', 'naruto']);
        expect(callsOf()[1]?.env).toMatchObject({ PULLWAVE_SEARCH_MIN: '45' });
    });

    it('confirms episode 1 for an anime that ani-cli does not list (a film)', async () => {
        const { service, callsOf } = setup([done(outcome({ exitCode: 0, output: 'links fetched\n' })), done(outcome({ exitCode: 0 }))]);
        expect(await service.episodes('kimi no na wa', 1)).toEqual({ status: 'done', value: ['1'] });
        expect(callsOf()[1]?.args).toEqual(['sh', RUNNER, SCRIPT, '-S', '1', '-e', '1', 'kimi no na wa']);
    });

    it('fails when ani-cli refuses episode 1 of an unlisted anime', async () => {
        const { service } = setup([done(outcome({ exitCode: 0 })), done(outcome({ exitCode: 1, output: 'Invalid episode!\n' }))]);
        expect(await service.episodes('x', 1)).toEqual({ status: 'error', error: { code: 'INVALID_SELECTION', raw: 'Invalid episode!', details: { occurredAt: NOW, exitCode: 1, operation: 'Listing the episodes of an anime with ani-cli' } } });
    });

    it('passes on a cancellation while confirming episode 1', async () => {
        const { service } = setup([done(outcome({ exitCode: 0 })), { status: 'cancelled' }]);
        expect(await service.episodes('x', 1)).toEqual({ status: 'cancelled' });
    });

    it('reports a missing ani-cli while confirming episode 1', async () => {
        const { service } = setup([done(outcome({ exitCode: 0 }))], [true, false]);
        expect(await service.episodes('x', 1)).toEqual({
            status: 'error',
            error: { code: 'UNKNOWN', raw: 'ani-cli is not installed.' }
        });
    });

    it('maps what ani-cli reports when the list cannot be read', async () => {
        const { service } = setup([done(outcome({ exitCode: 1, output: 'Connection error: could not fetch https://x (curl exit 6)\n' }))]);
        expect(await service.episodes('naruto', 1)).toEqual({
            status: 'error',
            error: { code: 'NETWORK', raw: 'Connection error: could not fetch https://x (curl exit 6)', details: { occurredAt: NOW, exitCode: 1, operation: 'Listing the episodes of an anime with ani-cli' } }
        });
    });

    it('reports a missing ani-cli', async () => {
        const { service, run } = setup([], [false]);
        expect((await service.episodes('naruto', 1)).status).toBe('error');
        expect(run).not.toHaveBeenCalled();
    });

    it('passes on a failure to start and on a cancellation', async () => {
        const failure: AniRunResult<AniRunOutcome> = { status: 'error', error: { code: 'BINARY_MISSING', raw: 'spawn ENOENT' } };
        expect(await setup([failure]).service.episodes('naruto', 1)).toEqual(failure);
        expect(await setup([{ status: 'cancelled' }]).service.episodes('naruto', 1)).toEqual({ status: 'cancelled' });
    });
});

describe('AniCliService.download', () => {
    const request: AniDownloadOptions = {
        query: 'cyberpunk edgerunners',
        index: 1,
        episode: '3',
        downloadDir: '/home/me/Anime'
    };

    it('runs the download with its own folder, always in the subtitled mode', async () => {
        const { service, callsOf, prepareTools } = setup([done(outcome({ exitCode: 0, destination: '/home/me/Anime/Cyberpunk_ Edgerunners Episode 3.mp4' }))]);
        const handle = service.download(request);

        expect(await handle.result).toEqual({ status: 'done', value: { filePath: '/home/me/Anime/Cyberpunk_ Edgerunners Episode 3.mp4' } });
        expect(prepareTools).toHaveBeenCalledWith(TOOLS);
        expect(callsOf()[0]?.args).toEqual(['sh', RUNNER, SCRIPT, '-d', '-S', '1', '-e', '3', '-q', 'best', 'cyberpunk edgerunners']);
        expect(callsOf()[0]?.env).toMatchObject({ ANI_CLI_MODE: 'sub', ANI_CLI_DOWNLOAD_DIR: '/home/me/Anime', ANI_CLI_TMP_DIR: '/home/me/Anime', PULLWAVE_SEARCH_MIN: '1' });
    });

    it('asks ani-cli to read the search up to the position of the anime to download', async () => {
        const { service, callsOf } = setup([done(outcome({ exitCode: 0 }))]);
        await service.download({ ...request, index: 61 }).result;
        expect(callsOf()[0]?.args).toEqual(['sh', RUNNER, SCRIPT, '-d', '-S', '61', '-e', '3', '-q', 'best', 'cyberpunk edgerunners']);
        expect(callsOf()[0]?.env).toMatchObject({ PULLWAVE_SEARCH_MIN: '61' });
    });

    it('reports no file when yt-dlp never said where it wrote', async () => {
        const { service } = setup([done(outcome({ exitCode: 0 }))]);
        expect(await service.download(request).result).toEqual({ status: 'done', value: { filePath: null } });
    });

    it('forwards the progress, part, joining and destination callbacks', async () => {
        const onProgress = vi.fn();
        const onPart = vi.fn();
        const onJoin = vi.fn();
        const onDestination = vi.fn();
        const { service, callsOf } = setup([done(outcome({ exitCode: 0 }))]);
        await service.download({ ...request, onProgress, onPart, onJoin, onDestination }).result;
        expect(callsOf()[0]?.onProgress).toBe(onProgress);
        expect(callsOf()[0]?.onPart).toBe(onPart);
        expect(callsOf()[0]?.onJoin).toBe(onJoin);
        expect(callsOf()[0]?.onDestination).toBe(onDestination);
    });

    it('maps a failed download', async () => {
        const { service } = setup([done(outcome({ exitCode: 1, output: 'No sources found for dub!\n' }))]);
        expect(await service.download(request).result).toEqual({ status: 'error', error: { code: 'NO_SOURCES', raw: 'No sources found for dub!', details: { occurredAt: NOW, exitCode: 1, operation: 'Downloading an episode with ani-cli' } } });
    });

    it('passes on a failure to start and on a cancellation', async () => {
        const failure: AniRunResult<AniRunOutcome> = { status: 'error', error: { code: 'BINARY_MISSING', raw: 'spawn ENOENT' } };
        expect(await setup([failure]).service.download(request).result).toEqual(failure);
        expect(await setup([{ status: 'cancelled' }]).service.download(request).result).toEqual({ status: 'cancelled' });
    });

    it('cancels the run it started', () => {
        const { service, cancel } = setup([done(outcome({ exitCode: 0 }))]);
        service.download(request).cancel();
        expect(cancel).toHaveBeenCalledTimes(1);
    });

    it('rejects an invalid request without running anything', async () => {
        const { service, run } = setup([]);
        const handle = service.download({ ...request, episode: '1; rm -rf /' });
        expect(await handle.result).toEqual({ status: 'error', error: { code: 'UNKNOWN', raw: 'Invalid episode: 1; rm -rf /' } });
        expect(() => {
            handle.cancel();
        }).not.toThrow();
        expect(run).not.toHaveBeenCalled();
    });

    it('reports a missing ani-cli', async () => {
        const { service, run } = setup([], [false]);
        const handle = service.download(request);
        expect(await handle.result).toEqual({
            status: 'error',
            error: { code: 'UNKNOWN', raw: 'ani-cli is not installed.' }
        });
        expect(() => {
            handle.cancel();
        }).not.toThrow();
        expect(run).not.toHaveBeenCalled();
    });
});

describe('AniCliService default runner', () => {
    it('starts a real process when no runner is injected', async () => {
        const locator = new AniCliLocator(LOCATIONS, ALL_INSTALLED, {
            exists: () => {
                return true;
            },
            mkdir: () => {
                return undefined;
            },
            symlink: () => {
                return undefined;
            },
            readlink: () => {
                return null;
            },
            remove: () => {
                return undefined;
            },
            readText: () => {
                return null;
            },
            writeText: () => {
                return undefined;
            }
        });
        const service = new AniCliService({ locator, customScriptPath: () => { return ''; }, tools: () => { return TOOLS; } });
        const result = await service.search('naruto');
        expect(result).toMatchObject({ status: 'error', error: { code: 'BINARY_MISSING' } });
    });
});

describe('AniCliService and the id of the anime in the source', () => {
    const request = { query: 'naruto', index: 4, episode: '1', sourceId: '20:miruro:20' };
    const gone = outcome({ exitCode: 1, output: 'The anime is not in the list!\nInvalid anime selection\n' });

    it('gives it to ani-cli in the downloads, the streams, the subtitles and the lists of episodes', async () => {
        const { service, callsOf } = setup([done(outcome({ exitCode: 0 })), done(outcome({ exitCode: 0 })), done(outcome({ exitCode: 0 })), done(outcome({ exitCode: 0 })), done(outcome({ exitCode: 0 }))]);
        await service.download({ ...request, downloadDir: '/d' }).result;
        await service.resolveStream(request);
        await service.resolveSubtitles(request);
        await service.episodes('naruto', 4, '20:miruro:20');
        expect(callsOf().map((call) => {
            return [call.env?.PULLWAVE_ANIME_ID, call.env?.PULLWAVE_SEARCH_MIN];
        })).toEqual(Array.from({ length: 5 }, () => {
            return ['20:miruro:20', '4'];
        }));
    });

    it('gives none when there is none, nor to a search', async () => {
        const { service, callsOf } = setup([done(outcome({ exitCode: 0 })), done(outcome({ exitCode: 1, output: 'No results found!' }))]);
        await service.download({ query: 'naruto', index: 4, episode: '1', downloadDir: '/d' }).result;
        await service.search('naruto');
        callsOf().forEach((call) => {
            expect(call.env).not.toHaveProperty('PULLWAVE_ANIME_ID');
        });
    });

    it('looks in the whole search when the anime is not where it was, and says when it is nowhere', async () => {
        const { service, callsOf } = setup([done(gone), done(gone)]);
        expect(await service.download({ ...request, downloadDir: '/d' }).result).toMatchObject({ status: 'error', error: { code: 'NOT_MATCHED' } });
        expect(callsOf().map((call) => {
            return call.env?.PULLWAVE_SEARCH_MIN;
        })).toEqual(['4', String(MAX_SEARCH_RESULTS)]);
    });
});
