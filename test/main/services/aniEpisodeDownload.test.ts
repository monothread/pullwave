import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import type { AniDownloadProgress, AniRunResult } from '@shared/anime';
import { asDownloadResult, runAniCli, type AniRunHandle, type AniRunOutcome } from '@main/services/aniCliRunner';
import { patchRetryWait } from '@main/services/aniRetryWait';
import { executableName } from '@main/services/binaryResolver';
import { ANI_CLI_PATH, BUSYBOX_PATH, busyboxEnv, prepareBusyboxTools, RESOURCES_DIR, RUNNER_PATH, toShellPath } from '../../helpers/busybox';
import { cleanTempDirs, makeTempDir } from '../../helpers/tempDir';

const YTDLP = join(RESOURCES_DIR, 'bin', executableName('yt-dlp'));
const FFMPEG = join(RESOURCES_DIR, 'bin', executableName('ffmpeg'));
const FFPROBE = join(RESOURCES_DIR, 'bin', executableName('ffprobe'));
const AVAILABLE = [RUNNER_PATH, BUSYBOX_PATH, ANI_CLI_PATH, YTDLP, FFMPEG, FFPROBE].every(existsSync);
const FRAMES = 500;
const TITLE = 'Kaiju Episode 1';

interface RequestRecord {
    name: string;
    mode: string;
    origin: string;
}

interface NavigateGuard {
    rejected: number;
    requests: RequestRecord[];
}

interface ScriptOptions {
    patched?: boolean;
    origin?: string;
}

let hlsDir = '';
let server: Server | null = null;
let baseUrl = '';
let flaky: { name: string; windowMs: number; firstHitAt: number | null } | null = null;
let rejectNavigate: NavigateGuard | null = null;

function serve(request: IncomingMessage, response: ServerResponse): void {
    const name = (request.url ?? '/').split('?')[0]?.slice(1) ?? '';
    if (rejectNavigate !== null) {
        const mode = String(request.headers['sec-fetch-mode'] ?? '');
        const origin = String(request.headers.origin ?? '');
        rejectNavigate.requests.push({ name, mode, origin });
        if (mode.toLowerCase() === 'navigate') {
            rejectNavigate.rejected += 1;
            response.writeHead(403);
            response.end();
            return;
        }
    }
    if (flaky !== null && name === flaky.name) {
        const now = Date.now();
        flaky.firstHitAt = flaky.firstHitAt ?? now;
        if (now - flaky.firstHitAt < flaky.windowMs) {
            response.writeHead(500);
            response.end();
            return;
        }
    }
    const file = join(hlsDir, name);
    if (!existsSync(file)) {
        response.writeHead(404);
        response.end();
        return;
    }
    response.end(readFileSync(file));
}

function downloadFunction(): string {
    const match = /^download\(\) \{\n[\s\S]*?\n\}\n/m.exec(readFileSync(ANI_CLI_PATH, 'utf-8'));
    if (match === null) {
        throw new Error('download() is not in the pinned ani-cli');
    }
    return match[0];
}

function runEnv(): NodeJS.ProcessEnv {
    const home = toShellPath(makeTempDir());
    if (process.platform === 'win32') {
        const folders = [...new Set([dirname(YTDLP), dirname(FFMPEG), dirname(BUSYBOX_PATH)])];
        return busyboxEnv(folders, { HOME: home });
    }
    const tools = makeTempDir();
    symlinkSync(YTDLP, join(tools, 'yt-dlp'));
    symlinkSync(FFMPEG, join(tools, 'ffmpeg'));
    symlinkSync(FFPROBE, join(tools, 'ffprobe'));
    prepareBusyboxTools(tools, ['tr', 'printf', 'sed', 'mv', 'rm']);
    return busyboxEnv([tools], { HOME: home });
}

function script(outDir: string, picture: string, audio: string, options: ScriptOptions = {}): string {
    const file = join(makeTempDir(), 'ani-cli');
    const dir = toShellPath(outDir);
    const fn = downloadFunction();
    const downloadFn = options.patched === true ? patchRetryWait(fn) : fn;
    if (downloadFn === null) {
        throw new Error('patchRetryWait did not match download() in the pinned ani-cli');
    }
    const body = ['#!/bin/sh', `download_dir="${dir}"`, `tmp_dir="${dir}"`, `refr="${baseUrl}/"`, `origin="${options.origin ?? ''}"`, `audio_link="${audio}"`, 'sub_link=""', downloadFn, `download "${picture}" "${TITLE}"`];
    writeFileSync(file, `${body.join('\n')}\n`);
    return file;
}

function start(outDir: string, progress: AniDownloadProgress[], picture = `${baseUrl}/v.m3u8`, audio = `${baseUrl}/a.m3u8`, options: ScriptOptions = {}): AniRunHandle {
    return runAniCli({
        binary: BUSYBOX_PATH,
        args: ['sh', toShellPath(RUNNER_PATH), toShellPath(script(outDir, picture, audio, options))],
        env: runEnv(),
        onProgress: (value) => {
            progress.push(value);
        }
    });
}

function expectCleanCorsDownload(
    result: AniRunResult<AniRunOutcome>,
    outDir: string,
    guard: NavigateGuard,
    expectedOrigin: string,
    expectedResources: readonly string[]
): void {
    expect(result.status).toBe('done');
    const outcome = result.status === 'done' ? result.value : null;
    expect(outcome).toMatchObject({ exitCode: 0, downloadFailed: false, destination: EPISODE(outDir) });
    expect(outcome === null ? null : asDownloadResult(outcome).status).toBe('done');
    expect(readdirSync(outDir)).toEqual([`${TITLE}.mp4`]);
    expect(guard.rejected).toBe(0);
    expect(guard.requests.length).toBeGreaterThan(0);
    expect(
        guard.requests.every((entry) => {
            return entry.mode === 'cors' && entry.origin === expectedOrigin;
        })
    ).toBe(true);
    const requestedNames = new Set(
        guard.requests.map((entry) => {
            return entry.name;
        })
    );
    expectedResources.forEach((name) => {
        expect(requestedNames.has(name)).toBe(true);
    });
}

function streams(file: string): { video: number; audio: number } {
    const count = (kind: 'v' | 'a'): number => {
        const output = execFileSync(FFPROBE, ['-v', 'error', '-select_streams', kind, '-count_packets', '-show_entries', 'stream=nb_read_packets', '-of', 'default=nw=1:nk=1', file], { encoding: 'utf-8' });
        return Number(output.trim() || '0');
    };
    return { video: count('v'), audio: count('a') };
}

const EPISODE = (outDir: string): string => {
    return join(outDir, `${TITLE}.mp4`);
};

describe.skipIf(!AVAILABLE)('the download of an episode whose audio is a track of its own', () => {
    beforeAll(async () => {
        hlsDir = makeTempDir();
        execFileSync(FFMPEG, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=25', '-t', '20', '-c:v', 'mpeg2video', '-f', 'hls', '-hls_time', '4', '-hls_playlist_type', 'vod', join(hlsDir, 'v.m3u8')]);
        execFileSync(FFMPEG, ['-v', 'error', '-f', 'lavfi', '-i', 'sine=f=440', '-t', '20', '-c:a', 'aac', '-f', 'hls', '-hls_time', '4', '-hls_playlist_type', 'vod', join(hlsDir, 'a.m3u8')]);
        server = createServer(serve);
        await new Promise<void>((resolve) => {
            server?.listen(0, '127.0.0.1', resolve);
        });
        baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });

    afterAll(async () => {
        await new Promise<void>((resolve) => {
            server?.close(() => {
                resolve();
            });
        });
        cleanTempDirs();
    });

    afterEach(() => {
        flaky = null;
        rejectNavigate = null;
    });

    it('downloads the picture and the audio with yt-dlp, joins them into the file of the episode and leaves nothing else', async () => {
        const outDir = makeTempDir();
        const progress: AniDownloadProgress[] = [];
        const result = await start(outDir, progress).result;
        expect(result.status).toBe('done');
        const outcome = result.status === 'done' ? result.value : null;
        expect(outcome).toMatchObject({ exitCode: 0, downloadFailed: false, destination: EPISODE(outDir) });
        expect(outcome === null ? null : asDownloadResult(outcome).status).toBe('done');
        expect(streams(EPISODE(outDir))).toMatchObject({ video: FRAMES });
        expect(streams(EPISODE(outDir)).audio).toBeGreaterThan(0);
        expect(readdirSync(outDir)).toEqual([`${TITLE}.mp4`]);
        expect(progress.length).toBeGreaterThan(0);
        expect(progress.at(-1)?.percent).toBe(100);
    }, 60_000);

    it('finishes, without asking anything, when the file of the episode is already there (a try before was stopped)', async () => {
        const outDir = makeTempDir();
        writeFileSync(EPISODE(outDir), 'half of an earlier download');
        const result = await start(outDir, []).result;
        expect(result.status === 'done' && asDownloadResult(result.value).status).toBe('done');
        expect(streams(EPISODE(outDir))).toMatchObject({ video: FRAMES });
    }, 60_000);

    it('asks again for a piece of the picture the server refuses for a while, and the file has the whole picture', async () => {
        flaky = { name: 'v2.ts', windowMs: 1500, firstHitAt: null };
        const outDir = makeTempDir();
        const result = await start(outDir, []).result;
        expect(flaky.firstHitAt).not.toBeNull();
        expect(result.status === 'done' && asDownloadResult(result.value).status).toBe('done');
        expect(streams(EPISODE(outDir))).toMatchObject({ video: FRAMES });
    }, 60_000);

    it('asks again for a piece of the audio the server refuses for a while', async () => {
        flaky = { name: 'a1.ts', windowMs: 1500, firstHitAt: null };
        const outDir = makeTempDir();
        const result = await start(outDir, []).result;
        expect(flaky.firstHitAt).not.toBeNull();
        expect(result.status === 'done' && asDownloadResult(result.value).status).toBe('done');
        expect(streams(EPISODE(outDir)).audio).toBeGreaterThan(0);
    }, 60_000);

    it('says the download failed when the audio cannot be had, leaves no file of the episode and keeps the picture for the next try', async () => {
        const outDir = makeTempDir();
        const result = await start(outDir, [], `${baseUrl}/v.m3u8`, `${baseUrl}/missing.m3u8`).result;
        expect(result.status).toBe('done');
        const outcome = result.status === 'done' ? result.value : null;
        expect(outcome).toMatchObject({ exitCode: 1, downloadFailed: true, destination: join(outDir, `${TITLE}.mp4.video.mp4`) });
        const checked = outcome === null ? null : asDownloadResult(outcome);
        expect(checked?.status).toBe('error');
        expect(checked?.status === 'error' ? checked.error.code : null).toBe('NETWORK');
        expect(existsSync(EPISODE(outDir))).toBe(false);
        expect(readdirSync(outDir)).toEqual([`${TITLE}.mp4.video.mp4`]);
    }, 60_000);

    it('says the download failed, and leaves no file of the episode, when an episode without an audio track of its own cannot be had', async () => {
        const outDir = makeTempDir();
        const result = await start(outDir, [], `${baseUrl}/missing.m3u8`, '').result;
        const outcome = result.status === 'done' ? result.value : null;
        expect(outcome?.downloadFailed).toBe(true);
        const checked = outcome === null ? null : asDownloadResult(outcome);
        expect(checked?.status === 'error' ? checked.error.code : null).toBe('NETWORK');
        expect(existsSync(EPISODE(outDir))).toBe(false);
    }, 60_000);

    it('downloads an episode without an audio track of its own with the yt-dlp of ani-cli, as it is', async () => {
        const outDir = makeTempDir();
        const result = await start(outDir, [], `${baseUrl}/v.m3u8`, '').result;
        const outcome = result.status === 'done' ? result.value : null;
        expect(outcome).toMatchObject({ exitCode: 0, downloadFailed: false, destination: EPISODE(outDir) });
        expect(outcome === null ? null : asDownloadResult(outcome).status).toBe('done');
        expect(streams(EPISODE(outDir))).toMatchObject({ video: FRAMES, audio: 0 });
    }, 60_000);

    it('downloads the picture alone into the file when ffmpeg is given one input', async () => {
        const outDir = makeTempDir();
        const file = join(makeTempDir(), 'ani-cli');
        writeFileSync(file, `#!/bin/sh\nffmpeg -referer "${baseUrl}/" -loglevel error -stats -i "${baseUrl}/v.m3u8" -c copy "${toShellPath(EPISODE(outDir))}"\n`);
        const result = await runAniCli({ binary: BUSYBOX_PATH, args: ['sh', toShellPath(RUNNER_PATH), toShellPath(file)], env: runEnv() }).result;
        expect(result.status === 'done' ? result.value : null).toMatchObject({ exitCode: 0, downloadFailed: false, destination: EPISODE(outDir) });
        expect(streams(EPISODE(outDir))).toMatchObject({ video: FRAMES, audio: 0 });
    }, 60_000);

    it('downloads separate picture and audio tracks from a server that refuses Sec-Fetch-Mode navigate with 403', async () => {
        rejectNavigate = { rejected: 0, requests: [] };
        const outDir = makeTempDir();
        const result = await start(outDir, [], `${baseUrl}/v.m3u8`, `${baseUrl}/a.m3u8`, { origin: baseUrl }).result;
        expectCleanCorsDownload(result, outDir, rejectNavigate, baseUrl, ['v.m3u8', 'v0.ts', 'a.m3u8', 'a0.ts']);
        expect(streams(EPISODE(outDir))).toMatchObject({ video: FRAMES });
        expect(streams(EPISODE(outDir)).audio).toBeGreaterThan(0);
    }, 60_000);

    it('downloads a single-track episode via patched ani-cli from a server that refuses Sec-Fetch-Mode navigate with 403 without falling back', async () => {
        rejectNavigate = { rejected: 0, requests: [] };
        const outDir = makeTempDir();
        const result = await start(outDir, [], `${baseUrl}/v.m3u8`, '', { patched: true, origin: baseUrl }).result;
        expectCleanCorsDownload(result, outDir, rejectNavigate, baseUrl, ['v.m3u8', 'v0.ts']);
        expect(streams(EPISODE(outDir))).toMatchObject({ video: FRAMES, audio: 0 });
    }, 60_000);

    it('rejects unpatched single-track yt-dlp with 403 on Sec-Fetch-Mode navigate before falling back to pullwave_fetch with cors', async () => {
        rejectNavigate = { rejected: 0, requests: [] };
        const outDir = makeTempDir();
        const result = await start(outDir, [], `${baseUrl}/v.m3u8`, '', { patched: false, origin: baseUrl }).result;
        expect(result.status).toBe('done');
        const outcome = result.status === 'done' ? result.value : null;
        expect(outcome).toMatchObject({ exitCode: 0, downloadFailed: false, destination: EPISODE(outDir) });
        expect(streams(EPISODE(outDir))).toMatchObject({ video: FRAMES, audio: 0 });
        expect(rejectNavigate.rejected).toBeGreaterThan(0);
        expect(rejectNavigate.requests).toContainEqual({ name: 'v.m3u8', mode: 'navigate', origin: baseUrl });
        expect(rejectNavigate.requests).toContainEqual({ name: 'v.m3u8', mode: 'cors', origin: baseUrl });
        expect(rejectNavigate.requests).toContainEqual({ name: 'v0.ts', mode: 'cors', origin: baseUrl });
    }, 60_000);
});
