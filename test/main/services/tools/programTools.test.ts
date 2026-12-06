import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { PROGRAM_IDS, type ProgramId, type ToolSpec, type ToolState } from '@shared/tools';
import type { extractArchive } from '@main/services/tools/archiveExtract';
import { LookupError, type LatestDependencies } from '@main/services/tools/programLatest';
import { ffmpegSpec, pinnedSpec, ytdlpSpec, denoSpec, aniCliSpec } from '@main/services/tools/programSpecs';
import { PATCHED_CHECK_FILE, PREPARE_CONCURRENCY, ProgramTools, SELECTED_SUFFIX, type AniCliCheck, type RunProgram } from '@main/services/tools/programTools';
import { ToolInstaller } from '@main/services/tools/toolInstaller';
import { ToolDownloadError, type DownloadOptions, type DownloadResult } from '@main/services/tools/toolDownload';
import { patchAniCli } from '@main/services/aniPatches';
import { aniCliScript } from '../../../helpers/aniCliScripts';
import { cleanTempDirs, makeTempDir } from '../../../helpers/tempDir';

const LINUX_FFMPEG_ASSET = 'ffmpeg-n9.0-latest-linux64-gpl-shared-9.0.tar.xz';
const SHA_A = 'aa'.repeat(32);
const SHA_B = 'bb'.repeat(32);
const COMMIT = 'c'.repeat(40);

type Download = (options: DownloadOptions) => Promise<DownloadResult>;

interface Setup {
    tools: ProgramTools;
    root: string;
    states: ToolState[];
    updates: ToolState[];
    downloads: DownloadOptions[];
    run: ReturnType<typeof vi.fn<RunProgram>>;
    register: (spec: ToolSpec) => void;
    failing: Set<string>;
    corrupt: Set<string>;
    custom: Record<string, string>;
    latest: { value: Partial<Record<ProgramId, ToolSpec | Error>> };
    gate: { value: Promise<void> | null };
    contents: Map<string, string>;
    check: { value: AniCliCheck | null };
}

function setup(options: { platform?: NodeJS.Platform; arch?: string } = {}): Setup {
    const platform = options.platform ?? 'linux';
    const arch = options.arch ?? 'x64';
    const root = makeTempDir();
    const states: ToolState[] = [];
    const updates: ToolState[] = [];
    const downloads: DownloadOptions[] = [];
    const failing = new Set<string>();
    const corrupt = new Set<string>();
    const custom: Record<string, string> = {};
    const latest: { value: Partial<Record<ProgramId, ToolSpec | Error>> } = { value: {} };
    const gate: { value: Promise<void> | null } = { value: null };
    const contents = new Map<string, string>();
    const check: { value: AniCliCheck | null } = { value: null };
    const specs = new Map<string, ToolSpec>();
    PROGRAM_IDS.forEach((id) => {
        (['linux', 'win32'] as const).forEach((system) => {
            const spec = pinnedSpec(id, system, 'x64');
            if (spec !== null) {
                specs.set(spec.url, spec);
            }
        });
    });
    const download: Download = async (downloadOptions) => {
        downloads.push(downloadOptions);
        if (gate.value !== null) {
            await gate.value;
        }
        if (failing.has(downloadOptions.url)) {
            throw new ToolDownloadError('The connection was lost');
        }
        mkdirSync(dirname(downloadOptions.destination), { recursive: true });
        writeFileSync(downloadOptions.destination, contents.get(downloadOptions.url) ?? `file of ${downloadOptions.url}`);
        downloadOptions.onProgress?.({ bytesDone: 50, bytesTotal: 100 });
        return { sha256: corrupt.has(downloadOptions.url) ? 'e'.repeat(64) : (specs.get(downloadOptions.url)?.sha256 ?? 'f'.repeat(64)), bytes: 100 };
    };
    const extract: typeof extractArchive = (_format, file, extractOptions) => {
        const url = readFileSync(file, 'utf-8').replace('file of ', '');
        const spec = specs.get(url);
        [...(spec?.executables ?? []), spec?.entry ?? 'x'].forEach((path) => {
            const full = join(extractOptions.destination, path);
            mkdirSync(dirname(full), { recursive: true });
            writeFileSync(full, `program ${path}`);
        });
        return Promise.resolve();
    };
    const run = vi.fn<RunProgram>(async () => {
        return { ok: true, output: 'ok' };
    });
    const lookups: LatestDependencies = {
        fetchText: () => {return Promise.reject(new Error('not used'))},
        fetchBuffer: () => {return Promise.reject(new Error('not used'))},
        fetchSize: () => {return Promise.reject(new Error('not used'))},
        verifySums: () => {return Promise.resolve(true)}
    };
    const tools = new ProgramTools({
        rootDirectory: root,
        platform,
        arch,
        customPath: (id) => {
            return custom[id] ?? '';
        },
        onState: (state) => {
            states.push(state);
        },
        onUpdateState: (state) => {
            updates.push(state);
        },
        download,
        extract,
        latest: lookups,
        run,
        checkAniCli: () => {
            return check.value;
        }
    });
    const instance = tools as unknown as { lookup: (id: ProgramId) => Promise<{ spec: ToolSpec }>; firstSpec?: unknown };
    instance.lookup = (id) => {
        const found = latest.value[id];
        if (found === undefined) {
            return Promise.reject(new LookupError('no-release', 'There is no release'));
        }
        if (found instanceof Error) {
            return Promise.reject(found);
        }
        specs.set(found.url, found);
        return Promise.resolve({ spec: found });
    };
    return {
        tools,
        root,
        states,
        updates,
        downloads,
        run,
        failing,
        corrupt,
        custom,
        latest,
        gate,
        contents,
        check,
        register: (spec) => {
            specs.set(spec.url, spec);
        }
    };
}

function ffmpegLatest(sha = SHA_A): ToolSpec {
    return ffmpegSpec('linux', LINUX_FFMPEG_ASSET, sha, 70_000_000) as ToolSpec;
}

function writeSelected(context: Setup, id: ProgramId, content: unknown): void {
    mkdirSync(context.root, { recursive: true });
    writeFileSync(join(context.root, `${id}${SELECTED_SUFFIX}`), typeof content === 'string' ? content : JSON.stringify(content));
}

afterEach(() => {
    cleanTempDirs();
});

describe('ProgramTools before anything is installed', () => {
    it('knows the system it is for', () => {
        expect(setup().tools.system).toBe('linux');
        expect(setup({ platform: 'win32' }).tools.system).toBe('win32');
        expect(setup({ platform: 'darwin', arch: 'arm64' }).tools.system).toBeNull();
        expect(setup({ platform: 'linux', arch: 'arm64' }).tools.system).toBeNull();
    });

    it('has every program missing, with the version the app was made with, but ffmpeg, which has none', () => {
        const { tools } = setup();
        PROGRAM_IDS.forEach((id) => {
            const state = tools.stateOf(id);
            expect(state.status).toBe('missing');
            expect(state.id).toBe(id);
            expect(state.error).toBeNull();
            expect(tools.pathOf(id)).toBeNull();
            expect(tools.directoryOf(id)).toBeNull();
            expect(tools.isReady(id)).toBe(false);
        });
        expect(tools.stateOf('ytdlp').version).toBe('2026.08.19');
        expect(tools.stateOf('deno').version).toBe('v2.9.7');
        expect(tools.stateOf('busybox').version).toBe('1.35.0');
        expect(tools.stateOf('curl').version).toBe('8.22.0');
        expect(tools.stateOf('ffmpeg').version).toBeNull();
    });

    it('says the programs are not made for a system they are not made for', () => {
        const { tools } = setup({ platform: 'darwin', arch: 'arm64' });
        expect(tools.stateOf('ytdlp')).toMatchObject({ status: 'error', error: { code: 'UNSUPPORTED_PLATFORM' } });
        expect(tools.status().supported).toBe(false);
    });

    it('gives the shape of the status for the screen: every program, with its state, whether a path of the user replaces it, and its folder', () => {
        const { tools, custom } = setup();
        custom['ytdlp'] = '/usr/bin/yt-dlp';
        const status = tools.status();
        expect(status.supported).toBe(true);
        expect(
            status.programs.map((program) => {
                return [program.id, program.state.status, program.custom, program.directory];
            })
        ).toEqual([
            ['ytdlp', 'missing', true, null],
            ['deno', 'missing', false, null],
            ['ffmpeg', 'missing', false, null],
            ['anicli', 'missing', false, null],
            ['busybox', 'missing', false, null],
            ['curl', 'missing', false, null]
        ]);
    });
});

describe('ProgramTools installing', () => {
    it('installs the version the app was made with, from its address, and gives the path of the file', async () => {
        const { tools, root, downloads, states } = setup();
        const state = await tools.install('ytdlp');
        expect(state).toMatchObject({ id: 'ytdlp', status: 'ready', version: '2026.08.19', percent: 100 });
        expect(downloads).toHaveLength(1);
        expect(downloads[0]).toMatchObject({ url: 'https://github.com/yt-dlp/yt-dlp/releases/download/2026.08.19/yt-dlp_linux', expectedBytes: 40_446_224 });
        expect(tools.pathOf('ytdlp')).toBe(join(root, 'ytdlp', '2026.08.19', 'yt-dlp'));
        expect(tools.directoryOf('ytdlp')).toBe(join(root, 'ytdlp', '2026.08.19'));
        expect(tools.isReady('ytdlp')).toBe(true);
        expect(tools.stateOf('ytdlp')).toMatchObject({ status: 'ready' });
        expect(states.map((entry) => {
            return entry.status;
        })).toEqual(['downloading', 'downloading', 'verifying', 'extracting', 'ready']);
    });

    it('runs the program once, before it takes its place, to see that it works', async () => {
        const { tools, root, run } = setup();
        await tools.install('ytdlp');
        expect(run).toHaveBeenCalledTimes(1);
        expect(run).toHaveBeenCalledWith(join(root, 'ytdlp', 'staging-2026.08.19', 'yt-dlp'), ['--version']);
    });

    it.each([
        ['deno', ['--version'], 'deno'],
        ['curl', ['--version'], 'curl'],
        ['busybox', ['true'], 'busybox']
    ] as const)('checks %s by running it with %j', async (id, args, file) => {
        const { tools, root, run } = setup();
        await tools.install(id);
        const version = pinnedSpec(id, 'linux', 'x64')?.version as string;
        expect(run).toHaveBeenCalledWith(join(root, id, `staging-${version}`, file), [...args]);
    });

    it('does not run again, nor download again, when the program is there', async () => {
        const { tools, downloads, run } = setup();
        await tools.install('deno');
        await tools.install('deno');
        expect(downloads).toHaveLength(1);
        expect(run).toHaveBeenCalledTimes(1);
    });

    it('does not install a program that does not run, and says so', async () => {
        const { tools, root, run } = setup();
        run.mockResolvedValue({ ok: false, output: 'cannot execute binary file' });
        const state = await tools.install('ytdlp');
        expect(state).toMatchObject({ status: 'error', error: { code: 'INVALID', message: 'The program does not run: cannot execute binary file' } });
        expect(tools.isReady('ytdlp')).toBe(false);
        expect(readdirSync(join(root, 'ytdlp'))).toEqual([]);
        expect(tools.stateOf('ytdlp')).toMatchObject({ status: 'error', error: { code: 'INVALID' } });
    });

    it('says the download failed, keeps saying it, and installs on the next try', async () => {
        const { tools, failing, states } = setup();
        failing.add('https://github.com/denoland/deno/releases/download/v2.9.7/deno-x86_64-unknown-linux-gnu.zip');
        const failed = await tools.install('deno');
        expect(failed).toMatchObject({ status: 'error', error: { code: 'DOWNLOAD_FAILED', message: 'The connection was lost' } });
        expect(tools.stateOf('deno')).toMatchObject({ status: 'error', error: { code: 'DOWNLOAD_FAILED' } });
        expect(states.at(-1)).toMatchObject({ id: 'deno', status: 'error' });
        failing.clear();
        const again = await tools.install('deno');
        expect(again.status).toBe('ready');
        expect(tools.stateOf('deno').status).toBe('ready');
        expect(tools.pathOf('deno')).not.toBeNull();
    });

    it('does not take a file that is not the one the app expects', async () => {
        const { tools, register } = setup();
        const spec = pinnedSpec('busybox', 'linux', 'x64') as ToolSpec;
        register({ ...spec, sha256: '0'.repeat(64) });
        const state = await tools.install('busybox');
        expect(state).toMatchObject({ status: 'error', error: { code: 'HASH_MISMATCH' } });
        expect(tools.isReady('busybox')).toBe(false);
    });

    it('installs nothing on a system the programs are not made for', async () => {
        const { tools, downloads } = setup({ platform: 'darwin', arch: 'arm64' });
        expect(await tools.install('ytdlp')).toMatchObject({ status: 'error', error: { code: 'UNSUPPORTED_PLATFORM' } });
        expect(downloads).toEqual([]);
    });

    it('installs the program of Windows with the names of Windows', async () => {
        const { tools, root } = setup({ platform: 'win32' });
        await tools.install('ytdlp');
        await tools.install('busybox');
        expect(tools.pathOf('ytdlp')).toBe(join(root, 'ytdlp', '2026.08.19', 'yt-dlp.exe'));
        expect(tools.pathOf('busybox')).toBe(join(root, 'busybox', 'FRP-6075-g169694ebd', 'busybox.exe'));
    });

    it('gives the path of another file of the same install, like ffprobe beside ffmpeg', async () => {
        const { tools, root, latest } = setup();
        latest.value.ffmpeg = ffmpegLatest();
        await tools.install('ffmpeg');
        expect(tools.pathOf('ffmpeg')).toBe(join(root, 'ffmpeg', ffmpegLatest().version, 'bin', 'ffmpeg'));
        expect(tools.pathOf('ffmpeg', 'bin/ffprobe')).toBe(join(root, 'ffmpeg', ffmpegLatest().version, 'bin', 'ffprobe'));
    });
});

describe('ProgramTools the check of ani-cli', () => {
    const PINNED_COMMIT = '90238a891fbf96291b7dccf8f2fb2fa16638ddb0';

    it('looks at the script with the shell that is installed', async () => {
        const { tools, root, run } = setup();
        await tools.install('busybox');
        run.mockClear();
        await tools.install('anicli');
        expect(run).toHaveBeenCalledTimes(1);
        expect(run).toHaveBeenCalledWith(tools.pathOf('busybox'), ['sh', '-n', join(root, 'anicli', `staging-${PINNED_COMMIT}`, 'ani-cli')]);
    });

    it('also looks at the script with the changes of the app, and leaves no copy of it behind', async () => {
        const context = setup();
        const pinned = pinnedSpec('anicli', 'linux', 'x64') as ToolSpec;
        context.contents.set(pinned.url, aniCliScript('5.2.0'));
        await context.tools.install('busybox');
        context.run.mockClear();
        const checked: string[] = [];
        context.run.mockImplementation(async (_file, args) => {
            checked.push(readFileSync(args[2] as string, 'utf-8'));
            return { ok: true, output: '' };
        });
        const staging = join(context.root, 'anicli', `staging-${PINNED_COMMIT}`);
        expect(await context.tools.install('anicli')).toMatchObject({ status: 'ready' });
        expect(context.run.mock.calls).toEqual([
            [context.tools.pathOf('busybox'), ['sh', '-n', join(staging, 'ani-cli')]],
            [context.tools.pathOf('busybox'), ['sh', '-n', join(staging, PATCHED_CHECK_FILE)]]
        ]);
        expect(checked).toEqual([aniCliScript('5.2.0'), patchAniCli(aniCliScript('5.2.0'))]);
        expect(existsSync(join(context.root, 'anicli', PINNED_COMMIT, PATCHED_CHECK_FILE))).toBe(false);
        expect(readdirSync(join(context.root, 'anicli', PINNED_COMMIT)).sort()).toEqual(['.pullwave-tool.json', 'ani-cli'].sort());
    });

    it('does not install a script the shell does not accept', async () => {
        const { tools, run } = setup();
        await tools.install('busybox');
        run.mockResolvedValue({ ok: false, output: 'syntax error' });
        const state = await tools.install('anicli');
        expect(state).toMatchObject({ status: 'error', error: { code: 'INVALID', message: 'The shell does not accept the script of ani-cli' } });
    });

    it('does not install a script the shell no longer accepts once the app changed it, and removes the changed copy', async () => {
        const context = setup();
        const pinned = pinnedSpec('anicli', 'linux', 'x64') as ToolSpec;
        context.contents.set(pinned.url, aniCliScript('5.2.0'));
        await context.tools.install('busybox');
        context.run.mockImplementation(async (_file, args) => {
            return { ok: !(args[2] as string).endsWith(PATCHED_CHECK_FILE), output: 'syntax error' };
        });
        expect(await context.tools.install('anicli')).toMatchObject({
            status: 'error',
            error: { code: 'INVALID', message: 'The shell does not accept the script of ani-cli with the changes of the app' }
        });
        expect(existsSync(join(context.root, 'anicli', `staging-${PINNED_COMMIT}`))).toBe(false);
    });

    it('installs the script without that check when the shell is not installed yet', async () => {
        const { tools, run } = setup();
        const state = await tools.install('anicli');
        expect(state.status).toBe('ready');
        expect(run).not.toHaveBeenCalled();
    });

    it('does not try the script for real when it is installed, only when it is an update', async () => {
        const context = setup();
        const check = vi.fn<AniCliCheck>(async () => {
            return undefined;
        });
        context.check.value = check;
        await context.tools.install('busybox');
        await context.tools.install('anicli');
        expect(check).not.toHaveBeenCalled();
        expect(context.updates).toEqual([]);
    });
});

describe('ProgramTools updating ani-cli', () => {
    const PINNED_COMMIT = '90238a891fbf96291b7dccf8f2fb2fa16638ddb0';

    function updatable(context: Setup): ToolSpec {
        const spec = aniCliSpec(COMMIT, SHA_A, 32_000);
        context.register(spec);
        context.contents.set(spec.url, aniCliScript('5.2.0'));
        context.latest.value.anicli = spec;
        return spec;
    }

    function steps(context: Setup): Array<[string | undefined, string]> {
        return context.updates.map((state) => {
            return [state.step, state.status];
        });
    }

    async function installed(): Promise<Setup> {
        const context = setup();
        await context.tools.install('busybox');
        await context.tools.install('anicli');
        context.run.mockClear();
        context.states.length = 0;
        return context;
    }

    it('tells each step as it goes: the look at the script, its download, the shell, and the tries for real, then that it is ready', async () => {
        const context = await installed();
        const spec = updatable(context);
        const tried: string[] = [];
        context.check.value = async (scriptPath, onStep) => {
            tried.push(scriptPath);
            onStep('search');
            onStep('episodes');
            onStep('episode');
            return Promise.resolve();
        };
        expect(await context.tools.update('anicli')).toEqual({ ok: true, version: COMMIT });
        expect(steps(context)).toEqual([
            ['compatibility', 'verifying'],
            ['download', 'downloading'],
            ['download', 'downloading'],
            ['download', 'verifying'],
            ['download', 'extracting'],
            ['syntax', 'verifying'],
            ['search', 'verifying'],
            ['episodes', 'verifying'],
            ['episode', 'verifying'],
            ['episode', 'ready']
        ]);
        expect(context.updates[0]).toEqual({ id: 'anicli', step: 'compatibility', status: 'verifying', version: null, bytesDone: 0, bytesTotal: 0, percent: 0, error: null });
        expect(context.updates[5]).toEqual({ id: 'anicli', step: 'syntax', status: 'verifying', version: null, bytesDone: 0, bytesTotal: 0, percent: 100, error: null });
        expect(tried).toEqual([join(context.root, 'anicli', `staging-${COMMIT}`, 'ani-cli')]);
        expect(context.tools.readSelected('anicli')).toEqual({ version: COMMIT, sha256: spec.sha256, sizeBytes: spec.sizeBytes });
        expect(context.tools.pathOf('anicli')).toBe(join(context.root, 'anicli', COMMIT, 'ani-cli'));
    });

    it('checks the new script with the shell, as it is and with the changes of the app, before it tries it', async () => {
        const context = await installed();
        updatable(context);
        const order: string[] = [];
        context.run.mockImplementation(async (_file, args) => {
            order.push(`shell ${String(args[2]).endsWith(PATCHED_CHECK_FILE) ? 'patched' : 'script'}`);
            return { ok: true, output: '' };
        });
        context.check.value = async () => {
            order.push('tried');
            return Promise.resolve();
        };
        expect((await context.tools.update('anicli')).ok).toBe(true);
        expect(order).toEqual(['shell script', 'shell patched', 'tried']);
    });

    it('keeps the script in use, and tells the step it stopped at, when the try for real fails', async () => {
        const context = await installed();
        updatable(context);
        context.check.value = async (_scriptPath, onStep) => {
            onStep('search');
            onStep('episodes');
            return Promise.reject(new Error('The list of the episodes of KAIJU GIRL CARAMELISE has no episode 1 (0 episodes)'));
        };
        const result = await context.tools.update('anicli');
        expect(result).toEqual({ ok: false, reason: 'failed', message: 'The list of the episodes of KAIJU GIRL CARAMELISE has no episode 1 (0 episodes)' });
        expect(context.updates.at(-1)).toMatchObject({
            id: 'anicli',
            step: 'episodes',
            status: 'error',
            error: { code: 'INVALID', message: 'The list of the episodes of KAIJU GIRL CARAMELISE has no episode 1 (0 episodes)' }
        });
        expect(context.tools.readSelected('anicli')).toBeNull();
        expect(context.tools.pathOf('anicli')).toBe(join(context.root, 'anicli', PINNED_COMMIT, 'ani-cli'));
        expect(readdirSync(join(context.root, 'anicli'))).toEqual([PINNED_COMMIT]);
    });

    it('keeps the script in use, and tells it stopped at the shell, when the shell does not accept the new one', async () => {
        const context = await installed();
        updatable(context);
        const check = vi.fn<AniCliCheck>();
        context.check.value = check;
        context.run.mockResolvedValue({ ok: false, output: 'syntax error' });
        expect(await context.tools.update('anicli')).toEqual({ ok: false, reason: 'failed', message: 'The shell does not accept the script of ani-cli' });
        expect(context.updates.at(-1)).toMatchObject({ step: 'syntax', status: 'error' });
        expect(check).not.toHaveBeenCalled();
        expect(context.tools.readSelected('anicli')).toBeNull();
    });

    it('tells it stopped at the look at the script, before downloading anything, when the app cannot use it', async () => {
        const context = await installed();
        context.latest.value.anicli = new LookupError('incompatible', 'This ani-cli cannot be used by the app: the option -S is gone');
        expect(await context.tools.update('anicli')).toEqual({ ok: false, reason: 'lookup', message: 'This ani-cli cannot be used by the app: the option -S is gone', lookup: 'incompatible' });
        expect(context.updates).toEqual([
            { id: 'anicli', step: 'compatibility', status: 'verifying', version: null, bytesDone: 0, bytesTotal: 0, percent: 0, error: null },
            {
                id: 'anicli',
                step: 'compatibility',
                status: 'error',
                version: null,
                bytesDone: 0,
                bytesTotal: 0,
                percent: 0,
                error: { code: 'INVALID', message: 'This ani-cli cannot be used by the app: the option -S is gone' }
            }
        ]);
        expect(context.downloads.map((download) => {
            return download.url;
        })).not.toContain(aniCliSpec(COMMIT, SHA_A, 32_000).url);
    });

    it('tells it stopped at the look at the script when the network fails there', async () => {
        const context = await installed();
        context.latest.value.anicli = new Error('offline');
        expect(await context.tools.update('anicli')).toEqual({ ok: false, reason: 'failed', message: 'offline' });
        expect(context.updates.at(-1)).toMatchObject({ step: 'compatibility', status: 'error', error: { code: 'INVALID', message: 'offline' } });
    });

    it('tells it stopped at the download when the download fails', async () => {
        const context = await installed();
        const spec = updatable(context);
        context.failing.add(spec.url);
        expect(await context.tools.update('anicli')).toEqual({ ok: false, reason: 'failed', message: 'The connection was lost' });
        expect(context.updates.at(-1)).toMatchObject({ step: 'download', status: 'error', error: { code: 'DOWNLOAD_FAILED' } });
    });

    it('ends the steps as ready when the latest is the one in use', async () => {
        const context = await installed();
        context.latest.value.anicli = pinnedSpec('anicli', 'linux', 'x64') as ToolSpec;
        expect(await context.tools.update('anicli')).toEqual({ ok: false, reason: 'current', message: PINNED_COMMIT });
        expect(steps(context)).toEqual([
            ['compatibility', 'verifying'],
            ['compatibility', 'ready']
        ]);
    });

    it('updates with the checks of the script alone where nothing tries it for real', async () => {
        const context = await installed();
        updatable(context);
        expect(await context.tools.update('anicli')).toEqual({ ok: true, version: COMMIT });
        expect(steps(context).map(([step]) => {
            return step;
        })).not.toContain('search');
    });

    it('starts the next update from the first step', async () => {
        const context = await installed();
        context.latest.value.anicli = new Error('offline');
        await context.tools.update('anicli');
        context.updates.length = 0;
        updatable(context);
        await context.tools.update('anicli');
        expect(context.updates[0]).toMatchObject({ step: 'compatibility', status: 'verifying' });
    });

    it('gives no step to the updates of the other programs', async () => {
        const context = setup();
        await context.tools.install('ytdlp');
        const spec = ytdlpSpec('2026.09.01', SHA_A, 41_000_000, 'linux');
        context.register(spec);
        context.latest.value.ytdlp = spec;
        await context.tools.update('ytdlp');
        expect(context.updates.length).toBeGreaterThan(0);
        context.updates.forEach((state) => {
            expect(state.step).toBeUndefined();
        });
    });
});

describe('ProgramTools ffmpeg, which has no version of the app', () => {
    it('looks up the latest on the first install, remembers it, and installs it', async () => {
        const { tools, root, latest, downloads } = setup();
        latest.value.ffmpeg = ffmpegLatest();
        const state = await tools.install('ffmpeg');
        expect(state).toMatchObject({ status: 'ready', version: `latest-${SHA_A.slice(0, 12)}` });
        expect(downloads[0]).toMatchObject({ url: `https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/${LINUX_FFMPEG_ASSET}`, expectedBytes: 70_000_000 });
        expect(JSON.parse(readFileSync(join(root, `ffmpeg${SELECTED_SUFFIX}`), 'utf-8'))).toEqual({ version: `latest-${SHA_A.slice(0, 12)}`, sha256: SHA_A, sizeBytes: 70_000_000, asset: LINUX_FFMPEG_ASSET });
        expect(tools.isReady('ffmpeg')).toBe(true);
    });

    it('does not look it up again once it is installed', async () => {
        const { tools, latest, downloads } = setup();
        latest.value.ffmpeg = ffmpegLatest();
        await tools.install('ffmpeg');
        latest.value.ffmpeg = new Error('offline');
        const state = await tools.install('ffmpeg');
        expect(state.status).toBe('ready');
        expect(downloads).toHaveLength(1);
    });

    it('says why it could not be looked up, with the reason of the failure, and tries again on the next call', async () => {
        const { tools, latest, states } = setup();
        latest.value.ffmpeg = new Error('Request failed (503)');
        const first = await tools.install('ffmpeg');
        expect(first).toMatchObject({ id: 'ffmpeg', status: 'error', error: { code: 'DOWNLOAD_FAILED', message: 'Request failed (503)' } });
        expect(tools.stateOf('ffmpeg')).toMatchObject({ status: 'error', error: { code: 'DOWNLOAD_FAILED' } });
        expect(states.at(-1)).toMatchObject({ id: 'ffmpeg', status: 'error' });
        latest.value.ffmpeg = new LookupError('checksum', 'The list of checksums does not have the build');
        await tools.install('ffmpeg');
        expect(tools.stateOf('ffmpeg')).toMatchObject({ status: 'error', error: { code: 'INVALID', message: 'The list of checksums does not have the build' } });
        latest.value.ffmpeg = ffmpegLatest();
        expect((await tools.install('ffmpeg')).status).toBe('ready');
        expect(tools.stateOf('ffmpeg').status).toBe('ready');
    });

    it('gives what it knows about a failed look-up: what was asked, and the stack of the failure', async () => {
        vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
        const { tools, latest } = setup();
        const failure = new Error('Request failed (503)');
        latest.value.ffmpeg = failure;
        const state = await tools.install('ffmpeg');
        expect(state.error).toEqual({
            code: 'DOWNLOAD_FAILED',
            message: 'Request failed (503)',
            details: { occurredAt: 1_700_000_000_000, errorName: 'Error', stack: failure.stack, operation: 'Looking up the latest version of ffmpeg' }
        });
        vi.restoreAllMocks();
    });

    it('looks the build up again when the download of the one it remembered fails, since the builds are rolling', async () => {
        const { tools, latest, failing, register } = setup();
        latest.value.ffmpeg = ffmpegLatest(SHA_A);
        register(ffmpegLatest(SHA_A));
        failing.add(ffmpegLatest(SHA_A).url);
        expect((await tools.install('ffmpeg')).status).toBe('error');
        const newer = ffmpegSpec('linux', 'ffmpeg-n9.1-latest-linux64-gpl-shared-9.1.tar.xz', SHA_B, 71_000_000) as ToolSpec;
        register(newer);
        latest.value.ffmpeg = newer;
        const state = await tools.install('ffmpeg');
        expect(state).toMatchObject({ status: 'ready', version: `latest-${SHA_B.slice(0, 12)}` });
        expect(tools.readSelected('ffmpeg')?.sha256).toBe(SHA_B);
    });

    it('goes on with the one it remembered when the lookup fails but that one can be downloaded', async () => {
        const { tools, latest, register, root } = setup();
        latest.value.ffmpeg = ffmpegLatest();
        register(ffmpegLatest());
        const spec = ffmpegLatest();
        writeSelected({ root } as Setup, 'ffmpeg', { version: spec.version, sha256: spec.sha256, sizeBytes: spec.sizeBytes, asset: LINUX_FFMPEG_ASSET });
        latest.value.ffmpeg = new Error('offline');
        const state = await tools.install('ffmpeg');
        expect(state).toMatchObject({ status: 'ready', version: spec.version });
    });
});

describe('ProgramTools the version that was chosen', () => {
    it('is the one the app was made with when nothing was chosen', () => {
        expect(setup().tools.chosenSpec('ytdlp')).toEqual(pinnedSpec('ytdlp', 'linux', 'x64'));
    });

    it.each([
        ['ytdlp', ytdlpSpec('2026.09.01', SHA_A, 41_000_000, 'linux'), { version: '2026.09.01', sha256: SHA_A, sizeBytes: 41_000_000 }],
        ['deno', denoSpec('v2.10.0', SHA_A, 42_000_000, 'linux'), { version: 'v2.10.0', sha256: SHA_A, sizeBytes: 42_000_000 }],
        ['anicli', aniCliSpec(COMMIT, SHA_A, 30_000), { version: COMMIT, sha256: SHA_A, sizeBytes: 30_000 }],
        ['ffmpeg', ffmpegLatest(), { version: `latest-${SHA_A.slice(0, 12)}`, sha256: SHA_A, sizeBytes: 70_000_000, asset: LINUX_FFMPEG_ASSET }]
    ] as const)('is the one the file says for %s, with the address built here', (id, expected, selected) => {
        const context = setup();
        writeSelected(context, id, selected);
        expect(context.tools.chosenSpec(id)).toEqual(expected);
        expect(context.tools.readSelected(id)).toEqual(selected);
    });

    it.each([
        ['text that is not JSON', 'not json'],
        ['a list', '[1]'],
        ['null', 'null'],
        ['a version that is a path', { version: '../../x', sha256: SHA_A, sizeBytes: 100 }],
        ['a version that is not one', { version: 'latest', sha256: SHA_A, sizeBytes: 100 }],
        ['a number for the version', { version: 2026, sha256: SHA_A, sizeBytes: 100 }],
        ['a checksum that is not 64 digits', { version: '2026.09.01', sha256: 'abc', sizeBytes: 100 }],
        ['a checksum in capitals', { version: '2026.09.01', sha256: SHA_A.toUpperCase(), sizeBytes: 100 }],
        ['no checksum', { version: '2026.09.01', sizeBytes: 100 }],
        ['a size of zero', { version: '2026.09.01', sha256: SHA_A, sizeBytes: 0 }],
        ['a negative size', { version: '2026.09.01', sha256: SHA_A, sizeBytes: -1 }],
        ['a size that is not a number', { version: '2026.09.01', sha256: SHA_A, sizeBytes: '100' }],
        ['a size that is too big', { version: '2026.09.01', sha256: SHA_A, sizeBytes: 100_000_001 }],
        ['a size that is not finite', '{"version":"2026.09.01","sha256":"' + SHA_A + '","sizeBytes":1e999}']
    ])('is not taken from a file that has %s: the version of the app is used', (_name, content) => {
        const context = setup();
        writeSelected(context, 'ytdlp', content);
        expect(context.tools.readSelected('ytdlp')).toBeNull();
        expect(context.tools.chosenSpec('ytdlp')).toEqual(pinnedSpec('ytdlp', 'linux', 'x64'));
    });

    it.each([['../evil.tar.xz'], ['ffmpeg-master-latest-linux64-gpl-shared.tar.xz'], [5]])('is not taken for ffmpeg with the file name %j', (asset) => {
        const context = setup();
        writeSelected(context, 'ffmpeg', { version: `latest-${SHA_A.slice(0, 12)}`, sha256: SHA_A, sizeBytes: 70_000_000, asset });
        expect(context.tools.readSelected('ffmpeg')).toBeNull();
        expect(context.tools.chosenSpec('ffmpeg')).toBeNull();
    });

    it('is never read for busybox or curl, which stay at their version', () => {
        const context = setup();
        writeSelected(context, 'busybox', { version: '1.36.0', sha256: SHA_A, sizeBytes: 100 });
        expect(context.tools.readSelected('busybox')).toBeNull();
        expect(context.tools.chosenSpec('busybox')).toEqual(pinnedSpec('busybox', 'linux', 'x64'));
    });

    it('is installed from its own folder, so the one of the app is not touched', async () => {
        const context = setup();
        const spec = ytdlpSpec('2026.09.01', SHA_A, 41_000_000, 'linux');
        context.register(spec);
        writeSelected(context, 'ytdlp', { version: spec.version, sha256: spec.sha256, sizeBytes: spec.sizeBytes });
        await context.tools.install('ytdlp');
        expect(context.tools.pathOf('ytdlp')).toBe(join(context.root, 'ytdlp', '2026.09.01', 'yt-dlp'));
        expect(context.downloads[0]?.url).toBe('https://github.com/yt-dlp/yt-dlp/releases/download/2026.09.01/yt-dlp_linux');
    });

    it('falls back to the pinned ani-cli and clears selected json when the selected script on disk is from an older base or provider', async () => {
        const context = setup();
        const legacyCommit = 'd'.repeat(40);
        const legacyFolder = join(context.root, 'anicli', legacyCommit);
        mkdirSync(legacyFolder, { recursive: true });
        writeFileSync(join(legacyFolder, 'ani-cli'), '#!/bin/sh\nversion_number="5.1.8"\nbase_api="https://hianime.at"\n');
        writeSelected(context, 'anicli', { version: legacyCommit, sha256: SHA_A, sizeBytes: 30_000 });

        expect(context.tools.chosenSpec('anicli')).toEqual(pinnedSpec('anicli', 'linux', 'x64'));
        await context.tools.install('anicli');
        expect(context.tools.readSelected('anicli')).toBeNull();
        expect(context.tools.pathOf('anicli')).toBe(join(context.root, 'anicli', '90238a891fbf96291b7dccf8f2fb2fa16638ddb0', 'ani-cli'));
    });

    it('keeps a selected ani-cli on disk when it matches the base provider and version or newer', () => {
        const context = setup();
        const newerFolder = join(context.root, 'anicli', COMMIT);
        mkdirSync(newerFolder, { recursive: true });
        writeFileSync(join(newerFolder, 'ani-cli'), aniCliScript('5.2.1'));
        writeSelected(context, 'anicli', { version: COMMIT, sha256: SHA_A, sizeBytes: 30_000 });

        expect(context.tools.chosenSpec('anicli')).toEqual(aniCliSpec(COMMIT, SHA_A, 30_000));
    });

    it('treats same base version with a different provider as outdated, allows newer versions with a new provider, and keeps scripts without version_number', () => {
        const context = setup();
        const wrongProviderCommit = 'e'.repeat(40);
        const wrongFolder = join(context.root, 'anicli', wrongProviderCommit);
        mkdirSync(wrongFolder, { recursive: true });
        writeFileSync(join(wrongFolder, 'ani-cli'), '#!/bin/sh\nversion_number="5.2.0"\nbase_api="https://hianime.at"\n');
        writeSelected(context, 'anicli', { version: wrongProviderCommit, sha256: SHA_A, sizeBytes: 30_000 });
        expect(context.tools.chosenSpec('anicli')).toEqual(pinnedSpec('anicli', 'linux', 'x64'));

        const futureCommit = 'f'.repeat(40);
        const futureFolder = join(context.root, 'anicli', futureCommit);
        mkdirSync(futureFolder, { recursive: true });
        writeFileSync(join(futureFolder, 'ani-cli'), '#!/bin/sh\nversion_number="5.3.0"\nother_base="https://future.example"\n');
        writeSelected(context, 'anicli', { version: futureCommit, sha256: SHA_A, sizeBytes: 30_000 });
        expect(context.tools.chosenSpec('anicli')).toEqual(aniCliSpec(futureCommit, SHA_A, 30_000));

        const noVersionCommit = '1'.repeat(40);
        const noVersionFolder = join(context.root, 'anicli', noVersionCommit);
        mkdirSync(noVersionFolder, { recursive: true });
        writeFileSync(join(noVersionFolder, 'ani-cli'), '#!/bin/sh\necho custom\n');
        writeSelected(context, 'anicli', { version: noVersionCommit, sha256: SHA_A, sizeBytes: 30_000 });
        expect(context.tools.chosenSpec('anicli')).toEqual(aniCliSpec(noVersionCommit, SHA_A, 30_000));
    });

    it('recovers from a stale anicli-selected.json whose outdated script was missing from disk by falling back to the pinned release', async () => {
        const context = setup();
        const legacyCommit = 'c'.repeat(40);
        const legacySpec = aniCliSpec(legacyCommit, SHA_A, 30_000);
        context.register(legacySpec);
        context.contents.set(legacySpec.url, '#!/bin/sh\nversion_number="5.1.8"\nbase_api="https://hianime.at"\n');
        writeSelected(context, 'anicli', { version: legacyCommit, sha256: SHA_A, sizeBytes: 30_000 });

        const state = await context.tools.install('anicli');

        expect(state.status).toBe('ready');
        expect(context.tools.readSelected('anicli')).toBeNull();
        expect(context.tools.pathOf('anicli')).toBe(join(context.root, 'anicli', '90238a891fbf96291b7dccf8f2fb2fa16638ddb0', 'ani-cli'));
    });
});

describe('ProgramTools getting everything ready when the app opens', () => {
    it('installs every program, never more than two at a time', async () => {
        const context = setup();
        let going = 0;
        let most = 0;
        let release: () => void = () => {return undefined};
        context.gate.value = new Promise<void>((resolve) => {
            release = resolve;
        });
        const original = context.run.getMockImplementation();
        context.run.mockImplementation(async (file, args) => {
            return original ? original(file, args) : { ok: true, output: '' };
        });
        const wrapped = context.tools as unknown as { installer: { install: (...args: unknown[]) => Promise<ToolState> } };
        const install = wrapped.installer.install.bind(wrapped.installer);
        wrapped.installer.install = async (...args) => {
            going += 1;
            most = Math.max(most, going);
            try {
                return await install(...args);
            } finally {
                going -= 1;
            }
        };
        context.latest.value.ffmpeg = ffmpegLatest();
        context.register(ffmpegLatest());
        const preparing = context.tools.prepare();
        await Promise.resolve();
        await new Promise((resolve) => {
            setTimeout(resolve, 10);
        });
        release();
        await preparing;
        expect(most).toBe(PREPARE_CONCURRENCY);
        PROGRAM_IDS.forEach((id) => {
            expect(context.tools.isReady(id)).toBe(true);
        });
    });

    it('leaves out the programs the user gave a path for', async () => {
        const context = setup();
        context.custom['ytdlp'] = '/usr/bin/yt-dlp';
        context.custom['ffmpeg'] = '/usr/bin/ffmpeg';
        await context.tools.prepare();
        expect(context.tools.isReady('ytdlp')).toBe(false);
        expect(context.tools.isReady('ffmpeg')).toBe(false);
        expect(context.tools.isReady('deno')).toBe(true);
        expect(context.tools.isReady('busybox')).toBe(true);
    });

    it('installs only the programs it is asked for', async () => {
        const context = setup();
        await context.tools.prepare(['busybox', 'curl']);
        expect(context.downloads.map((entry) => {
            return entry.url;
        }).sort()).toEqual([
            'https://busybox.net/downloads/binaries/1.35.0-x86_64-linux-musl/busybox',
            'https://github.com/stunnel/static-curl/releases/download/8.22.0/curl-linux-x86_64-musl-8.22.0.tar.xz'
        ]);
    });

    it('goes on with the others when one fails, and says which one failed', async () => {
        const context = setup();
        context.failing.add('https://github.com/denoland/deno/releases/download/v2.9.7/deno-x86_64-unknown-linux-gnu.zip');
        context.latest.value.ffmpeg = ffmpegLatest();
        context.register(ffmpegLatest());
        await context.tools.prepare();
        expect(context.tools.stateOf('deno')).toMatchObject({ status: 'error', error: { code: 'DOWNLOAD_FAILED' } });
        ['ytdlp', 'ffmpeg', 'anicli', 'busybox', 'curl'].forEach((id) => {
            expect(context.tools.isReady(id as ProgramId)).toBe(true);
        });
    });

    it('does nothing on a system the programs are not made for', async () => {
        const context = setup({ platform: 'darwin', arch: 'arm64' });
        await context.tools.prepare();
        expect(context.downloads).toEqual([]);
    });

    it('takes away the versions that are not the chosen one', async () => {
        const context = setup();
        mkdirSync(join(context.root, 'ytdlp', '2025.01.01'), { recursive: true });
        writeFileSync(join(context.root, 'ytdlp', '2025.01.01', 'yt-dlp'), 'old');
        await context.tools.prepare(['ytdlp']);
        expect(readdirSync(join(context.root, 'ytdlp'))).toEqual(['2026.08.19']);
    });

    it('does not fail when a version that is not wanted cannot be deleted', async () => {
        const context = setup();
        await context.tools.install('ytdlp');
        const wrapped = context.tools as unknown as { installer: { removeOthers: () => void } };
        wrapped.installer.removeOthers = () => {
            throw Object.assign(new Error('busy'), { code: 'EBUSY' });
        };
        await expect(context.tools.prepare(['ytdlp'])).resolves.toBeUndefined();
        expect(context.tools.isReady('ytdlp')).toBe(true);
    });
});

describe('ProgramTools reinstalling', () => {
    it('takes away what is installed and installs it again', async () => {
        const context = setup();
        await context.tools.install('curl');
        const file = context.tools.pathOf('curl') as string;
        writeFileSync(file, 'damaged');
        const state = await context.tools.reinstall('curl');
        expect(state.status).toBe('ready');
        expect(context.downloads).toHaveLength(2);
        expect(readFileSync(file, 'utf-8')).toBe('program curl');
    });

    it('installs it when nothing is installed', async () => {
        const context = setup();
        expect((await context.tools.reinstall('deno')).status).toBe('ready');
    });

    it('says why when it cannot be installed again, and the damaged one is gone', async () => {
        const context = setup();
        await context.tools.install('curl');
        context.failing.add('https://github.com/stunnel/static-curl/releases/download/8.22.0/curl-linux-x86_64-musl-8.22.0.tar.xz');
        const state = await context.tools.reinstall('curl');
        expect(state).toMatchObject({ status: 'error', error: { code: 'DOWNLOAD_FAILED' } });
        expect(context.tools.isReady('curl')).toBe(false);
    });
});

describe('ProgramTools the latest versions', () => {
    it('says, for each program, the version that is chosen, the latest one and whether it can be updated', async () => {
        const context = setup();
        context.latest.value.ytdlp = ytdlpSpec('2026.09.01', SHA_A, 41_000_000, 'linux');
        context.latest.value.deno = denoSpec('v2.9.7', SHA_A, 41_596_794, 'linux');
        context.latest.value.ffmpeg = ffmpegLatest();
        context.latest.value.anicli = aniCliSpec(COMMIT, SHA_A, 30_000);
        const versions = await context.tools.check();
        expect(versions['ytdlp']).toEqual({ id: 'ytdlp', current: '2026.08.19', latest: '2026.09.01', updatable: true, base: '2026.08.19', chosen: false, error: null, errorMessage: null });
        expect(versions['deno']).toMatchObject({ current: 'v2.9.7', latest: 'v2.9.7', updatable: false });
        expect(versions['ffmpeg']).toEqual({ id: 'ffmpeg', current: null, latest: `latest-${SHA_A.slice(0, 12)}`, updatable: true, base: null, chosen: false, error: null, errorMessage: null });
        expect(versions['anicli']).toMatchObject({ current: '90238a891fbf96291b7dccf8f2fb2fa16638ddb0', latest: COMMIT, updatable: true });
    });

    it('does not look for a newer busybox or curl: they stay at their version', async () => {
        const versions = await setup().tools.check();
        expect(versions['busybox']).toEqual({ id: 'busybox', current: '1.35.0', latest: null, updatable: false, base: '1.35.0', chosen: false, error: null, errorMessage: null });
        expect(versions['curl']).toMatchObject({ current: '8.22.0', latest: null, updatable: false, error: null });
    });

    it('says the chosen version is not the one of the app when an update was made', async () => {
        const context = setup();
        writeSelected(context, 'ytdlp', { version: '2026.09.01', sha256: SHA_A, sizeBytes: 41_000_000 });
        context.latest.value.ytdlp = ytdlpSpec('2026.09.01', SHA_A, 41_000_000, 'linux');
        const info = (await context.tools.check())['ytdlp'];
        expect(info).toMatchObject({ current: '2026.09.01', latest: '2026.09.01', updatable: false, base: '2026.08.19', chosen: true });
    });

    it('says why the latest is not known, for each program on its own, with the reason and the details', async () => {
        const context = setup();
        context.latest.value.ytdlp = new LookupError('signature', 'The checksums of the release are not signed by the yt-dlp project');
        context.latest.value.deno = new Error('Request failed (503)');
        const versions = await context.tools.check();
        expect(versions['ytdlp']).toMatchObject({ latest: null, updatable: false, error: 'signature', errorMessage: 'The checksums of the release are not signed by the yt-dlp project' });
        expect(versions['deno']).toMatchObject({ latest: null, updatable: false, error: 'failed', errorMessage: 'Request failed (503)' });
        expect(versions['ffmpeg']).toMatchObject({ error: 'no-release' });
    });

    it('does not look for a program the user gave a path for', async () => {
        const context = setup();
        context.custom['ytdlp'] = '/usr/bin/yt-dlp';
        context.latest.value.ytdlp = ytdlpSpec('2026.09.01', SHA_A, 41_000_000, 'linux');
        expect((await context.tools.check())['ytdlp']).toMatchObject({ latest: null, updatable: false, error: null });
    });

    it('knows nothing on a system the programs are not made for', async () => {
        const versions = await setup({ platform: 'darwin', arch: 'arm64' }).tools.check();
        PROGRAM_IDS.forEach((id) => {
            expect(versions[id]).toMatchObject({ current: null, latest: null, updatable: false, error: null });
        });
    });
});

describe('ProgramTools updating', () => {
    function updatable(context: Setup): ToolSpec {
        const spec = ytdlpSpec('2026.09.01', SHA_A, 41_000_000, 'linux');
        context.register(spec);
        context.latest.value.ytdlp = spec;
        return spec;
    }

    it('downloads the latest beside the one that is installed, checks it, and makes it the one that is used', async () => {
        const context = setup();
        await context.tools.install('ytdlp');
        const spec = updatable(context);
        const result = await context.tools.update('ytdlp');
        expect(result).toEqual({ ok: true, version: '2026.09.01' });
        expect(context.tools.pathOf('ytdlp')).toBe(join(context.root, 'ytdlp', '2026.09.01', 'yt-dlp'));
        expect(context.tools.readSelected('ytdlp')).toEqual({ version: spec.version, sha256: spec.sha256, sizeBytes: spec.sizeBytes });
        expect(context.tools.stateOf('ytdlp')).toMatchObject({ status: 'ready', version: '2026.09.01' });
        expect(context.run).toHaveBeenLastCalledWith(join(context.root, 'ytdlp', 'staging-2026.09.01', 'yt-dlp'), ['--version']);
    });

    it('takes the old version away once the new one is the chosen one', async () => {
        const context = setup();
        await context.tools.install('ytdlp');
        updatable(context);
        await context.tools.update('ytdlp');
        expect(readdirSync(join(context.root, 'ytdlp'))).toEqual(['2026.09.01']);
    });

    it('shows the download of the update apart: the program that is installed is not reported as missing meanwhile', async () => {
        const context = setup();
        await context.tools.install('ytdlp');
        context.states.length = 0;
        updatable(context);
        await context.tools.update('ytdlp');
        expect(context.updates.map((state) => {
            return state.status;
        })).toEqual(['downloading', 'downloading', 'verifying', 'extracting', 'ready']);
        expect(context.states.map((state) => {
            return state.status;
        })).toEqual(['ready']);
        expect(context.states[0]).toMatchObject({ id: 'ytdlp', version: '2026.09.01' });
    });

    it('keeps the version that works when the download fails', async () => {
        const context = setup();
        await context.tools.install('ytdlp');
        const spec = updatable(context);
        context.failing.add(spec.url);
        const result = await context.tools.update('ytdlp');
        expect(result).toEqual({ ok: false, reason: 'failed', message: 'The connection was lost' });
        expect(context.tools.pathOf('ytdlp')).toBe(join(context.root, 'ytdlp', '2026.08.19', 'yt-dlp'));
        expect(context.tools.readSelected('ytdlp')).toBeNull();
        expect(context.tools.stateOf('ytdlp').status).toBe('ready');
    });

    it('keeps the version that works when the new one does not run', async () => {
        const context = setup();
        await context.tools.install('ytdlp');
        updatable(context);
        context.run.mockResolvedValue({ ok: false, output: 'segmentation fault' });
        const result = await context.tools.update('ytdlp');
        expect(result).toMatchObject({ ok: false, reason: 'failed', message: 'The program does not run: segmentation fault' });
        expect(context.tools.readSelected('ytdlp')).toBeNull();
        expect(readdirSync(join(context.root, 'ytdlp'))).toEqual(['2026.08.19']);
        expect(context.tools.stateOf('ytdlp').status).toBe('ready');
    });

    it('keeps the version that works when the file is not the one the publisher listed', async () => {
        const context = setup();
        await context.tools.install('ytdlp');
        const spec = updatable(context);
        context.corrupt.add(spec.url);
        const result = await context.tools.update('ytdlp');
        expect(result).toMatchObject({ ok: false, reason: 'failed', message: 'The downloaded file does not match the checksum the app expects' });
        expect(context.tools.readSelected('ytdlp')).toBeNull();
    });

    it('says it is up to date when the latest is the one that is installed', async () => {
        const context = setup();
        await context.tools.install('ytdlp');
        context.latest.value.ytdlp = pinnedSpec('ytdlp', 'linux', 'x64') as ToolSpec;
        expect(await context.tools.update('ytdlp')).toEqual({ ok: false, reason: 'current', message: '2026.08.19' });
        expect(context.downloads).toHaveLength(1);
    });

    it('installs the latest even when it is the chosen one but it is not there (the files were deleted)', async () => {
        const context = setup();
        const spec = updatable(context);
        writeSelected(context, 'ytdlp', { version: spec.version, sha256: spec.sha256, sizeBytes: spec.sizeBytes });
        expect(await context.tools.update('ytdlp')).toEqual({ ok: true, version: '2026.09.01' });
        expect(context.tools.isReady('ytdlp')).toBe(true);
    });

    it('says why the latest is not known, with the reason', async () => {
        const context = setup();
        context.latest.value.ytdlp = new LookupError('signature', 'not signed');
        expect(await context.tools.update('ytdlp')).toEqual({ ok: false, reason: 'lookup', message: 'not signed', lookup: 'signature' });
        context.latest.value.ytdlp = new Error('offline');
        expect(await context.tools.update('ytdlp')).toEqual({ ok: false, reason: 'failed', message: 'offline' });
        expect(context.downloads).toEqual([]);
    });

    it('does not start a second update of the program while one goes on', async () => {
        const context = setup();
        await context.tools.install('ytdlp');
        updatable(context);
        context.gate.value = new Promise<void>((resolve) => {
            setTimeout(resolve, 20);
        });
        const first = context.tools.update('ytdlp');
        const second = await context.tools.update('ytdlp');
        expect(second).toMatchObject({ ok: false, reason: 'busy' });
        expect((await first).ok).toBe(true);
        expect(await context.tools.update('ytdlp')).toMatchObject({ ok: false, reason: 'current' });
    });

    it('does not update a program the user gave a path for, nor busybox and curl, nor on an unsupported system', async () => {
        const context = setup();
        context.custom['ytdlp'] = '/usr/bin/yt-dlp';
        expect(await context.tools.update('ytdlp')).toMatchObject({ ok: false, reason: 'custom' });
        expect(await context.tools.update('busybox')).toMatchObject({ ok: false, reason: 'unsupported' });
        expect(await context.tools.update('curl')).toMatchObject({ ok: false, reason: 'unsupported' });
        expect(await setup({ platform: 'darwin', arch: 'arm64' }).tools.update('ytdlp')).toMatchObject({ ok: false, reason: 'unsupported' });
    });

    it('updates ffmpeg, which has no version of the app, and remembers the file of its release', async () => {
        const context = setup();
        context.latest.value.ffmpeg = ffmpegLatest(SHA_A);
        context.register(ffmpegLatest(SHA_A));
        await context.tools.install('ffmpeg');
        const next = ffmpegSpec('linux', 'ffmpeg-n9.1-latest-linux64-gpl-shared-9.1.tar.xz', SHA_B, 71_000_000) as ToolSpec;
        context.register(next);
        context.latest.value.ffmpeg = next;
        expect(await context.tools.update('ffmpeg')).toEqual({ ok: true, version: `latest-${SHA_B.slice(0, 12)}` });
        expect(context.tools.readSelected('ffmpeg')).toEqual({ version: next.version, sha256: SHA_B, sizeBytes: 71_000_000, asset: 'ffmpeg-n9.1-latest-linux64-gpl-shared-9.1.tar.xz' });
        expect(readdirSync(join(context.root, 'ffmpeg'))).toEqual([next.version]);
    });

    it('does not fail the update when an old version cannot be deleted', async () => {
        const context = setup();
        await context.tools.install('ytdlp');
        updatable(context);
        const wrapped = context.tools as unknown as { installer: { removeOthers: () => void } };
        wrapped.installer.removeOthers = () => {
            throw Object.assign(new Error('busy'), { code: 'EBUSY' });
        };
        expect(await context.tools.update('ytdlp')).toEqual({ ok: true, version: '2026.09.01' });
        expect(context.tools.pathOf('ytdlp')).toBe(join(context.root, 'ytdlp', '2026.09.01', 'yt-dlp'));
    });
});

describe('ProgramTools going back to the version of the app', () => {
    it('forgets what the update chose, and the version of the app is the one used (installed again if it is not there)', async () => {
        const context = setup();
        await context.tools.install('ytdlp');
        const spec = ytdlpSpec('2026.09.01', SHA_A, 41_000_000, 'linux');
        context.register(spec);
        context.latest.value.ytdlp = spec;
        await context.tools.update('ytdlp');
        expect(await context.tools.reset('ytdlp')).toEqual({ ok: true });
        expect(context.tools.readSelected('ytdlp')).toBeNull();
        expect(context.tools.pathOf('ytdlp')).toBe(join(context.root, 'ytdlp', '2026.08.19', 'yt-dlp'));
        expect(readdirSync(join(context.root, 'ytdlp'))).toEqual(['2026.08.19']);
        expect(existsSync(join(context.root, `ytdlp${SELECTED_SUFFIX}`))).toBe(false);
    });

    it('says there is nothing to go back from when no other version was chosen', async () => {
        const context = setup();
        await context.tools.install('ytdlp');
        expect(await context.tools.reset('ytdlp')).toMatchObject({ ok: false, reason: 'none' });
    });

    it('has nothing to go back to for ffmpeg, which has no version of the app', async () => {
        const context = setup();
        context.latest.value.ffmpeg = ffmpegLatest();
        context.register(ffmpegLatest());
        await context.tools.install('ffmpeg');
        expect(await context.tools.reset('ffmpeg')).toMatchObject({ ok: false, reason: 'none' });
        expect(context.tools.isReady('ffmpeg')).toBe(true);
    });

    it('says why when the version of the app cannot be installed again, and keeps nothing chosen', async () => {
        const context = setup();
        const spec = ytdlpSpec('2026.09.01', SHA_A, 41_000_000, 'linux');
        context.register(spec);
        writeSelected(context, 'ytdlp', { version: spec.version, sha256: spec.sha256, sizeBytes: spec.sizeBytes });
        context.failing.add('https://github.com/yt-dlp/yt-dlp/releases/download/2026.08.19/yt-dlp_linux');
        const result = await context.tools.reset('ytdlp');
        expect(result).toEqual({ ok: false, reason: 'failed', message: 'The connection was lost' });
        expect(context.tools.stateOf('ytdlp')).toMatchObject({ status: 'error' });
    });

    it('does nothing for a program the user gave a path for, nor on an unsupported system', async () => {
        const context = setup();
        context.custom['ytdlp'] = '/usr/bin/yt-dlp';
        expect(await context.tools.reset('ytdlp')).toMatchObject({ ok: false, reason: 'custom' });
        expect(await setup({ platform: 'darwin', arch: 'arm64' }).tools.reset('ytdlp')).toMatchObject({ ok: false, reason: 'unsupported' });
    });
});

describe('ProgramTools the root folder', () => {
    it('is the one it was given', () => {
        const context = setup();
        expect(context.tools.rootDirectory).toBe(context.root);
    });

    it('reports cleanup diagnostics to onDiagnostic when tidy encounters a filesystem error', async () => {
        const diagnostics: string[] = [];
        const context = setup();
        await context.tools.install('ytdlp');
        const spy = vi.spyOn(ToolInstaller.prototype, 'removeOthers').mockImplementationOnce(() => {
            throw new Error('EPERM');
        });
        const tools = new ProgramTools({
            rootDirectory: context.root,
            platform: 'linux',
            arch: 'x64',
            onState: () => {
                return undefined;
            },
            onDiagnostic: (message) => {
                diagnostics.push(message);
            }
        });
        try {
            await tools.prepare(['ytdlp']);
        } finally {
            spy.mockRestore();
        }
        expect(diagnostics).toEqual(['Could not remove old versions of ytdlp: EPERM']);
    });
});
