import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { executableName } from '@main/services/binaryResolver';
import { cleanTempDirs, makeTempDir } from '../../helpers/tempDir';

const RESOURCES = join(__dirname, '../../../resources');
const YTDLP = join(RESOURCES, 'bin', executableName('yt-dlp'));
const PLUGINS = join(RESOURCES, 'ani-scripts', 'plugins');
const HOST = '127.0.0.1';
const PARTS = 24;
const GAP_MS = 100;

interface Asked {
    at: number;
    status: number;
}

describe.skipIf(!existsSync(YTDLP))('the plugin that paces the parts yt-dlp asks for', () => {
    let server: Server;
    let origin: string;
    let partOrigins: string[];
    let asked: Asked[];
    let refuse: (count: number) => boolean;
    let paceFile: string;
    let directory: string;

    beforeEach(async () => {
        asked = [];
        partOrigins = [];
        refuse = () => {
            return false;
        };
        directory = makeTempDir();
        paceFile = join(directory, 'pace.json');
        server = createServer((request, response) => {
            if (request.url?.endsWith('.m3u8')) {
                const parts = Array.from({ length: PARTS }, (_unused, position) => {
                    return `#EXTINF:1,\n${partOrigins[position % partOrigins.length] ?? ''}/${position}.ts`;
                });
                response.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
                response.end(`#EXTM3U\n#EXT-X-TARGETDURATION:1\n${parts.join('\n')}\n#EXT-X-ENDLIST\n`);
                return;
            }
            if (!request.url?.endsWith('.ts')) {
                response.writeHead(404).end();
                return;
            }
            const status = refuse(asked.length + 1) ? 429 : 200;
            asked.push({ at: Date.now(), status });
            response.writeHead(status, status === 429 ? { 'Retry-After': '2' } : {}).end('part');
        });
        await new Promise<void>((resolve) => {
            server.listen(0, HOST, resolve);
        });
        origin = `http://${HOST}:${String((server.address() as AddressInfo).port)}`;
    });

    afterEach(async () => {
        server.closeAllConnections();
        await new Promise((resolve) => {
            server.close(resolve);
        });
        cleanTempDirs();
    });

    function download(name: string, env: NodeJS.ProcessEnv = { PULLWAVE_PACE_FILE: paceFile }): Promise<{ code: number | null; output: string }> {
        const args = ['--ignore-config', '--plugin-dirs', PLUGINS, '--fixup', 'never', '--hls-prefer-native', '--fragment-retries', 'infinite', '-N', '8', '-o', join(directory, name), `${origin}/${name}.m3u8`];
        return new Promise((resolve) => {
            const child = spawn(YTDLP, args, { env: { ...process.env, ...env } });
            let output = '';
            [child.stdout, child.stderr].forEach((stream) => {
                stream.on('data', (chunk: Buffer) => {
                    output += chunk.toString('utf-8');
                });
            });
            child.on('close', (code) => {
                resolve({ code, output });
            });
        });
    }

    function remember(entry: { since: number; next: number; closed: number }): void {
        writeFileSync(paceFile, JSON.stringify({ [HOST]: entry }));
    }

    function secondsTaken(): number {
        return ((asked.at(-1)?.at ?? 0) - (asked[0]?.at ?? 0)) / 1000;
    }

    it('does not slow down a server that never refused', async () => {
        expect(await download('a.mp4')).toMatchObject({ code: 0 });
        expect(asked).toHaveLength(PARTS);
        expect(secondsTaken()).toBeLessThan((PARTS * GAP_MS) / 2000);
        expect(existsSync(paceFile)).toBe(false);
        expect(readFileSync(join(directory, 'a.mp4'), 'utf-8')).toBe('part'.repeat(PARTS));
    }, 20_000);

    it('waits what the server asks for after it refuses, and then keeps the pace', async () => {
        refuse = (count) => {
            return count === 10;
        };
        expect(await download('a.mp4')).toMatchObject({ code: 0 });
        expect(readFileSync(join(directory, 'a.mp4'), 'utf-8')).toBe('part'.repeat(PARTS));
        const refusedAt = asked.find((request) => {
            return request.status === 429;
        })?.at as number;
        const after = asked.filter((request) => {
            return request.at > refusedAt + 300;
        });
        expect(asked).toHaveLength(PARTS + 1);
        expect((after[0]?.at ?? 0) - refusedAt).toBeGreaterThanOrEqual(1900);
        expect((after.at(-1)?.at ?? 0) - (after[0]?.at ?? 0)).toBeGreaterThanOrEqual((after.length - 1) * GAP_MS * 0.9);
    }, 20_000);

    it('shares one pace between the downloads that run together', async () => {
        const now = Date.now() / 1000;
        remember({ since: now, next: now, closed: 0 });
        const results = await Promise.all([download('a.mp4'), download('b.mp4')]);
        expect(results).toMatchObject([{ code: 0 }, { code: 0 }]);
        expect(asked).toHaveLength(PARTS * 2);
        expect(secondsTaken()).toBeGreaterThanOrEqual(((PARTS * 2 - 1) * GAP_MS * 0.9) / 1000);
    }, 20_000);

    it('counts the parts of one playlist together, whatever the addresses they come from', async () => {
        partOrigins = [origin, origin.replace(HOST, 'localhost')];
        const now = Date.now() / 1000;
        remember({ since: now, next: now, closed: 0 });
        expect(await download('a.mp4')).toMatchObject({ code: 0 });
        expect(asked).toHaveLength(PARTS);
        expect(secondsTaken()).toBeGreaterThanOrEqual(((PARTS - 1) * GAP_MS * 0.9) / 1000);
    }, 20_000);

    it('tries a server at full speed again after six hours', async () => {
        const now = Date.now() / 1000;
        remember({ since: now - 6 * 3600 - 1, next: now, closed: 0 });
        expect(await download('a.mp4')).toMatchObject({ code: 0 });
        expect(secondsTaken()).toBeLessThan((PARTS * GAP_MS) / 2000);
    }, 20_000);

    it('never waits for a time that a change of the clock left far ahead', async () => {
        const now = Date.now() / 1000;
        remember({ since: now, next: now + 9000, closed: now + 9000 });
        expect(await download('a.mp4')).toMatchObject({ code: 0 });
        expect(asked).toHaveLength(PARTS);
    }, 20_000);

    it.each<[string, () => NodeJS.ProcessEnv]>([
        ['there is no file to share', () => {
            return { PULLWAVE_PACE_FILE: '' };
        }],
        ['the file cannot be written', () => {
            return { PULLWAVE_PACE_FILE: join(directory, 'missing', 'pace.json') };
        }],
        ['the file is broken', () => {
            writeFileSync(paceFile, '{"127.0');
            return { PULLWAVE_PACE_FILE: paceFile };
        }],
        ['the file holds something else', () => {
            writeFileSync(paceFile, JSON.stringify({ [HOST]: 'x' }));
            return { PULLWAVE_PACE_FILE: paceFile };
        }],
        ['the file is a folder', () => {
            mkdirSync(paceFile);
            return { PULLWAVE_PACE_FILE: paceFile };
        }]
    ])('downloads as before when %s', async (_case, prepare) => {
        const result = await download('a.mp4', prepare());
        expect(result.code).toBe(0);
        expect(result.output).not.toMatch(/Traceback|Error while importing/);
        expect(asked).toHaveLength(PARTS);
    }, 20_000);
});
