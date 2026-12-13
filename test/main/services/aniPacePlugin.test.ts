import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createServer as createSecureServer, type Server as SecureServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { executableName } from '@main/services/binaryResolver';
import { cleanTempDirs, makeTempDir } from '../../helpers/tempDir';

const RESOURCES = join(__dirname, '../../../resources');
const YTDLP = join(RESOURCES, 'bin', executableName('yt-dlp'));
const PLUGINS = join(RESOURCES, 'ani-scripts', 'plugins');
const PLUGIN_FILE = join(PLUGINS, 'pullwave', 'yt_dlp_plugins', 'extractor', 'pullwave_pace.py');
const DRIVER = join(__dirname, '../../fixtures/pace/paceDriver.py');
const HOST = '127.0.0.1';
const PARTS = 24;
const GAP_MS = 100;
const GAP_SECONDS = GAP_MS / 1000;
const CALM_SECONDS = 60;
const RETRY_AFTER_SECONDS = 2;
const IN_CI = process.env.CI === 'true';
const HAS_OPENSSL = spawnSync('openssl', ['version']).status === 0;
const PYTHON = ['python3', 'python'].find((candidate) => {
    return spawnSync(candidate, ['-c', 'import sys; sys.exit(0 if sys.version_info >= (3, 8) else 1)']).status === 0;
});

type Scheme = 'http' | 'https';

interface Asked {
    at: number;
    status: number;
    scheme: Scheme;
}

interface PaceEntry {
    since: number;
    next: number;
    closed: number;
}

interface DownloadResult {
    code: number | null;
    output: string;
}

interface Certificate {
    key: Buffer;
    cert: Buffer;
}

type DriverStep = { advance: number } | { close: string; seconds: number } | { reserve: string; times: number } | { entry: string };

type DriverResult = number[] | PaceEntry | null;

interface DriverOutput {
    start: number;
    results: DriverResult[];
    problems: string[];
}

function makeCertificate(directory: string): Certificate {
    const keyPath = join(directory, 'server.key');
    const certPath = join(directory, 'server.crt');
    const made = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', keyPath, '-out', certPath, '-days', '1', '-subj', `/CN=${HOST}`, '-addext', `subjectAltName=IP:${HOST}`]);
    if (made.status !== 0) {
        throw new Error(made.error?.message ?? made.stderr.toString('utf-8'));
    }
    return { key: readFileSync(keyPath), cert: readFileSync(certPath) };
}

function listen(server: Server | SecureServer): Promise<number> {
    return new Promise((resolve) => {
        server.listen(0, HOST, () => {
            resolve((server.address() as AddressInfo).port);
        });
    });
}

function close(server: Server | SecureServer): Promise<void> {
    server.closeAllConnections();
    return new Promise((resolve) => {
        server.close(() => {
            resolve();
        });
    });
}

function roundTurn(seconds: number): number {
    return Math.round(seconds * 1000) / 1000;
}

function turnsFrom(first: number, count: number): number[] {
    return Array.from({ length: count }, (_unused, position) => {
        return roundTurn(first + position * GAP_SECONDS);
    });
}

function freshEntry(): PaceEntry {
    const now = Date.now() / 1000;
    return { since: now, next: now, closed: now };
}

describe.skipIf(!existsSync(YTDLP))('the plugin that paces the parts yt-dlp asks for', () => {
    let server: Server;
    let origin: string;
    let partOrigins: string[];
    let asked: Asked[];
    let refuse: (count: number) => boolean;
    let paceFile: string;
    let directory: string;
    const running = new Set<ChildProcess>();

    function answer(scheme: Scheme): (request: IncomingMessage, response: ServerResponse) => void {
        return (request, response) => {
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
            asked.push({ at: Date.now(), status, scheme });
            response.writeHead(status, status === 429 ? { 'Retry-After': String(RETRY_AFTER_SECONDS) } : {}).end('part');
        };
    }

    beforeEach(async () => {
        asked = [];
        partOrigins = [];
        refuse = () => {
            return false;
        };
        directory = makeTempDir();
        paceFile = join(directory, 'pace.json');
        server = createServer(answer('http'));
        origin = `http://${HOST}:${String(await listen(server))}`;
    });

    afterEach(async () => {
        running.forEach((child) => {
            child.kill('SIGKILL');
        });
        running.clear();
        await close(server);
        cleanTempDirs();
    });

    function download(name: string, env: NodeJS.ProcessEnv = { PULLWAVE_PACE_FILE: paceFile }, playlistOrigin: string = origin): Promise<DownloadResult> {
        const args = ['--ignore-config', '--no-check-certificates', '--plugin-dirs', PLUGINS, '--fixup', 'never', '--hls-prefer-native', '--fragment-retries', 'infinite', '-N', '8', '-o', join(directory, name), `${playlistOrigin}/${name}.m3u8`];
        return new Promise((resolve) => {
            const child = spawn(YTDLP, args, { env: { ...process.env, ...env } });
            running.add(child);
            let output = '';
            [child.stdout, child.stderr].forEach((stream) => {
                stream.on('data', (chunk: Buffer) => {
                    output += chunk.toString('utf-8');
                });
            });
            child.on('close', (code) => {
                running.delete(child);
                resolve({ code, output });
            });
        });
    }

    function remember(entry: PaceEntry): void {
        writeFileSync(paceFile, JSON.stringify({ [HOST]: entry }));
    }

    function remembered(): Record<string, PaceEntry> {
        return JSON.parse(readFileSync(paceFile, 'utf-8')) as Record<string, PaceEntry>;
    }

    function storedEntry(): PaceEntry {
        const entry = remembered()[HOST];
        if (entry === undefined) {
            throw new Error(`The pace file has no entry for ${HOST}`);
        }
        return entry;
    }

    function refusalTime(): number {
        const refusal = asked.find((request) => {
            return request.status === 429;
        });
        if (refusal === undefined) {
            throw new Error('The server refused no part');
        }
        return refusal.at;
    }

    function askedBetween(from: number, to: number): Asked[] {
        return asked.filter((request) => {
            return request.at > from && request.at < to;
        });
    }

    function secondsTaken(): number {
        return ((asked.at(-1)?.at ?? 0) - (asked[0]?.at ?? 0)) / 1000;
    }

    function expectFullSpeed(): void {
        expect(secondsTaken()).toBeLessThan((PARTS * GAP_MS) / 2000);
    }

    function expectPaced(parts: number): void {
        expect(secondsTaken()).toBeGreaterThanOrEqual(((parts - 1) * GAP_MS * 0.9) / 1000);
    }

    function expectWholeFile(name: string): void {
        expect(readFileSync(join(directory, name), 'utf-8')).toBe('part'.repeat(PARTS));
    }

    function expectPauseKept(refusedAt: number): void {
        expect(askedBetween(refusedAt + 300, refusedAt + RETRY_AFTER_SECONDS * 1000 - 100)).toEqual([]);
        expect(askedBetween(refusedAt + 300, Number.POSITIVE_INFINITY)[0]?.at ?? 0).toBeGreaterThanOrEqual(refusedAt + RETRY_AFTER_SECONDS * 1000 - 100);
    }

    function schemesAsked(): Scheme[] {
        return [
            ...new Set(
                asked.map((request) => {
                    return request.scheme;
                })
            )
        ];
    }

    it('does not slow down a server that never refused', async () => {
        expect(await download('a.mp4')).toMatchObject({ code: 0 });
        expect(asked).toHaveLength(PARTS);
        expectFullSpeed();
        expect(existsSync(paceFile)).toBe(false);
        expectWholeFile('a.mp4');
    }, 20_000);

    it('waits what the server asks for after it refuses, and then keeps the pace', async () => {
        refuse = (count) => {
            return count === 10;
        };
        expect(await download('a.mp4')).toMatchObject({ code: 0 });
        expectWholeFile('a.mp4');
        const refusedAt = refusalTime();
        const after = askedBetween(refusedAt + 300, Number.POSITIVE_INFINITY);
        expect(asked).toHaveLength(PARTS + 1);
        expectPauseKept(refusedAt);
        expect((after.at(-1)?.at ?? 0) - (after[0]?.at ?? 0)).toBeGreaterThanOrEqual((after.length - 1) * GAP_MS * 0.9);
        expect(Object.keys(remembered())).toEqual([HOST]);
        const entry = storedEntry();
        expect(entry.closed * 1000).toBeGreaterThanOrEqual(refusedAt + RETRY_AFTER_SECONDS * 1000 - 300);
        expect(entry.closed * 1000).toBeLessThanOrEqual(refusedAt + RETRY_AFTER_SECONDS * 1000 + 300);
        expect(entry.since).toBeLessThanOrEqual(entry.closed);
        expect(entry.next * 1000).toBeGreaterThanOrEqual((after.at(-1)?.at ?? 0) + GAP_MS - 150);
        expect(entry.next * 1000).toBeLessThanOrEqual((after.at(-1)?.at ?? 0) + GAP_MS + 150);
    }, 20_000);

    it('sends nothing during the pause, also for the parts that were already waiting for their turn', async () => {
        remember(freshEntry());
        refuse = (count) => {
            return count === 5;
        };
        expect(await download('a.mp4')).toMatchObject({ code: 0 });
        expect(asked).toHaveLength(PARTS + 1);
        expectPauseKept(refusalTime());
        expectWholeFile('a.mp4');
    }, 20_000);

    it('shares one pace between the downloads that run together', async () => {
        remember(freshEntry());
        const results = await Promise.all([download('a.mp4'), download('b.mp4')]);
        expect(results).toMatchObject([{ code: 0 }, { code: 0 }]);
        expect(asked).toHaveLength(PARTS * 2);
        expectPaced(PARTS * 2);
        expectWholeFile('a.mp4');
        expectWholeFile('b.mp4');
    }, 20_000);

    it('counts the parts of one playlist together, whatever the addresses they come from', async () => {
        partOrigins = [origin, origin.replace(HOST, 'localhost')];
        remember(freshEntry());
        expect(await download('a.mp4')).toMatchObject({ code: 0 });
        expect(asked).toHaveLength(PARTS);
        expectPaced(PARTS);
        expectWholeFile('a.mp4');
    }, 20_000);

    it('keeps the pace until the calm after a refusal is over', async () => {
        const now = Date.now() / 1000;
        remember({ since: now - CALM_SECONDS, next: now - 54, closed: now - 54 });
        expect(await download('a.mp4')).toMatchObject({ code: 0 });
        expect(asked).toHaveLength(PARTS);
        expectPaced(PARTS);
        expectWholeFile('a.mp4');
    }, 20_000);

    it('goes back to full speed once the calm after a refusal is over', async () => {
        const now = Date.now() / 1000;
        remember({ since: now - CALM_SECONDS - 5, next: now - CALM_SECONDS - 1, closed: now - CALM_SECONDS - 1 });
        expect(await download('a.mp4')).toMatchObject({ code: 0 });
        expect(asked).toHaveLength(PARTS);
        expectFullSpeed();
        expectWholeFile('a.mp4');
    }, 20_000);

    it('goes at full speed with what an older version left in the file hours ago', async () => {
        const now = Date.now() / 1000;
        remember({ since: now - 3 * 3600, next: now - 2 * 3600, closed: now - 3 * 3600 + 10 });
        expect(await download('a.mp4')).toMatchObject({ code: 0 });
        expect(asked).toHaveLength(PARTS);
        expectFullSpeed();
        expectWholeFile('a.mp4');
    }, 20_000);

    it('never waits for a time that a change of the clock left far ahead', async () => {
        const now = Date.now() / 1000;
        remember({ since: now, next: now + 9000, closed: now + 9000 });
        expect(await download('a.mp4')).toMatchObject({ code: 0 });
        expect(asked).toHaveLength(PARTS);
        expectFullSpeed();
        expectWholeFile('a.mp4');
    }, 20_000);

    it('keeps the pace without waiting for a next turn that a change of the clock left far ahead', async () => {
        const now = Date.now() / 1000;
        remember({ since: now, next: now + 9000, closed: now });
        expect(await download('a.mp4')).toMatchObject({ code: 0 });
        expect(asked).toHaveLength(PARTS);
        expectPaced(PARTS);
        expect(secondsTaken()).toBeLessThan((PARTS * GAP_MS * 3) / 1000);
        expectWholeFile('a.mp4');
    }, 20_000);

    it('forgets a refusal written at a time the clock has not reached', async () => {
        const now = Date.now() / 1000;
        remember({ since: now + 3600, next: now, closed: now });
        expect(await download('a.mp4')).toMatchObject({ code: 0 });
        expect(asked).toHaveLength(PARTS);
        expectFullSpeed();
        expectWholeFile('a.mp4');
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
        ['the file holds a list', () => {
            writeFileSync(paceFile, '[]');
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
        expectWholeFile('a.mp4');
    }, 20_000);

    it('downloads to the end when a part is refused and the pace file cannot be written', async () => {
        refuse = (count) => {
            return count === 5;
        };
        const result = await download('a.mp4', { PULLWAVE_PACE_FILE: join(directory, 'missing', 'pace.json') });
        expect(result.code).toBe(0);
        expect(result.output).not.toMatch(/Traceback/);
        expect(asked).toHaveLength(PARTS + 1);
        expectWholeFile('a.mp4');
    }, 20_000);

    it('remembers a refusal in a file that held a list instead of the servers', async () => {
        writeFileSync(paceFile, '[]');
        refuse = (count) => {
            return count === 5;
        };
        expect(await download('a.mp4')).toMatchObject({ code: 0 });
        const refusedAt = refusalTime();
        expect(asked).toHaveLength(PARTS + 1);
        expectPauseKept(refusedAt);
        expect(Object.keys(remembered())).toEqual([HOST]);
        expect(storedEntry().closed * 1000).toBeGreaterThanOrEqual(refusedAt + RETRY_AFTER_SECONDS * 1000 - 300);
        expectWholeFile('a.mp4');
    }, 20_000);

    it('keeps the parts without a scheme of a plain playlist on plain HTTP', async () => {
        partOrigins = [origin.replace('http:', '')];
        expect(await download('a.mp4')).toMatchObject({ code: 0 });
        expect(asked).toHaveLength(PARTS);
        expect(schemesAsked()).toEqual(['http']);
        expectWholeFile('a.mp4');
    }, 20_000);

    describe.skipIf(!HAS_OPENSSL && !IN_CI)('with a playlist served over HTTPS', () => {
        let secureServer: SecureServer;
        let secureOrigin: string;

        beforeEach(async () => {
            secureServer = createSecureServer(makeCertificate(directory), answer('https'));
            secureOrigin = `https://${HOST}:${String(await listen(secureServer))}`;
        });

        afterEach(async () => {
            await close(secureServer);
        });

        it('asks for the parts written without a scheme over HTTPS, like their playlist', async () => {
            partOrigins = [secureOrigin.replace('https:', '')];
            expect(await download('a.mp4', { PULLWAVE_PACE_FILE: paceFile }, secureOrigin)).toMatchObject({ code: 0 });
            expect(asked).toHaveLength(PARTS);
            expect(schemesAsked()).toEqual(['https']);
            expectWholeFile('a.mp4');
        }, 20_000);

        it('gives the parts the scheme of their playlist also when there is no file to share', async () => {
            partOrigins = [secureOrigin.replace('https:', '')];
            expect(await download('a.mp4', { PULLWAVE_PACE_FILE: '' }, secureOrigin)).toMatchObject({ code: 0 });
            expect(asked).toHaveLength(PARTS);
            expect(schemesAsked()).toEqual(['https']);
            expectWholeFile('a.mp4');
        }, 20_000);

        it('leaves the parts that carry their own scheme as they are', async () => {
            partOrigins = [origin];
            expect(await download('a.mp4', { PULLWAVE_PACE_FILE: paceFile }, secureOrigin)).toMatchObject({ code: 0 });
            expect(asked).toHaveLength(PARTS);
            expect(schemesAsked()).toEqual(['http']);
            expectWholeFile('a.mp4');
        }, 20_000);

        it('paces the parts of an HTTPS playlist by the host of the playlist', async () => {
            partOrigins = [secureOrigin.replace('https:', '')];
            remember(freshEntry());
            expect(await download('a.mp4', { PULLWAVE_PACE_FILE: paceFile }, secureOrigin)).toMatchObject({ code: 0 });
            expect(asked).toHaveLength(PARTS);
            expect(schemesAsked()).toEqual(['https']);
            expectPaced(PARTS);
            expectWholeFile('a.mp4');
        }, 20_000);
    });
});

describe.skipIf(PYTHON === undefined && !IN_CI)('the pace the plugin shares, with the clock in the hands of the test', () => {
    const SERVER = 'cdn.example';
    let paceFile: string;

    beforeEach(() => {
        paceFile = join(makeTempDir(), 'pace.json');
    });

    afterEach(() => {
        cleanTempDirs();
    });

    function drive(steps: DriverStep[], clock: 'fake' | 'real' = 'fake', lock: 'whole' | 'byte' = 'whole'): Promise<DriverOutput> {
        return new Promise((resolve, reject) => {
            const child = spawn(PYTHON ?? 'python3', ['-I', '-B', DRIVER]);
            let output = '';
            let errors = '';
            child.stdout.on('data', (chunk: Buffer) => {
                output += chunk.toString('utf-8');
            });
            child.stderr.on('data', (chunk: Buffer) => {
                errors += chunk.toString('utf-8');
            });
            child.on('error', reject);
            child.on('close', (code) => {
                if (code !== 0) {
                    reject(new Error(errors));
                    return;
                }
                resolve(JSON.parse(output) as DriverOutput);
            });
            child.stdin.end(JSON.stringify({ plugin: PLUGIN_FILE, paceFile, clock, lock, steps }));
        });
    }

    it.each([10, 59, 60])('gives the parts that wait one turn each 0.1 s from the end of a pause of %i s', async (seconds) => {
        const output = await drive([
            { close: SERVER, seconds },
            { reserve: SERVER, times: 16 },
            { entry: SERVER }
        ]);
        expect(output.results).toEqual([null, turnsFrom(seconds, 16), { since: 0, closed: seconds, next: roundTurn(seconds + 16 * GAP_SECONDS) }]);
    });

    it('keeps the turns already given when a new refusal comes during the calm', async () => {
        const output = await drive([
            { close: SERVER, seconds: 1 },
            { advance: 1 },
            { reserve: SERVER, times: 16 },
            { advance: 0.2 },
            { close: SERVER, seconds: 1 },
            { entry: SERVER },
            { reserve: SERVER, times: 2 }
        ]);
        expect(output.results).toEqual([null, null, turnsFrom(1, 16), null, null, { since: 0, closed: 2.2, next: 2.6 }, [2.6, 2.7]]);
    });

    it('starts the queue at the end of a new pause that goes past the turns already given', async () => {
        const output = await drive([
            { close: SERVER, seconds: 1 },
            { advance: 1 },
            { reserve: SERVER, times: 2 },
            { close: SERVER, seconds: 5 },
            { reserve: SERVER, times: 2 }
        ]);
        expect(output.results).toEqual([null, null, [1, 1.1], null, [6, 6.1]]);
    });

    it('keeps the longest pause asked for when a shorter one comes after it', async () => {
        const output = await drive([
            { close: SERVER, seconds: 5 },
            { advance: 1 },
            { close: SERVER, seconds: 1 },
            { entry: SERVER },
            { reserve: SERVER, times: 2 }
        ]);
        expect(output.results).toEqual([null, null, null, { since: 0, closed: 5, next: 5 }, [5, 5.1]]);
    });

    it('keeps a server in memory for 60 s after its pause and forgets it then', async () => {
        const output = await drive([
            { close: SERVER, seconds: 10 },
            { advance: 69.9 },
            { entry: SERVER },
            { advance: 0.2 },
            { entry: SERVER },
            { reserve: SERVER, times: 2 }
        ]);
        expect(output.results).toEqual([null, null, { since: 0, closed: 10, next: 10 }, null, null, [70.1, 70.1]]);
    });

    it.each(process.platform === 'win32' ? ['whole', 'byte', 'whole', 'byte', 'whole', 'byte'] : ['whole'])('DIAGNOSTIC race with the %s lock', async (lock) => {
        writeFileSync(paceFile, JSON.stringify({ [SERVER]: freshEntry() }));
        const outputs = await Promise.all(
            Array.from({ length: 3 }, () => {
                return drive([{ reserve: SERVER, times: 150 }], 'real', lock as 'whole' | 'byte');
            })
        );
        const turns = outputs
            .flatMap((output) => {
                const given = output.results[0];
                return Array.isArray(given)
                    ? given.map((turn) => {
                          return { at: output.start + turn, from: output.start };
                      })
                    : [];
            })
            .sort((first, second) => {
                return first.at - second.at;
            });
        const close = turns.slice(1).flatMap((turn, position) => {
            const previous = turns[position];
            return previous !== undefined && turn.at - previous.at < 0.09 ? [{ gap: turn.at - previous.at, at: turn.at - Math.min(...outputs.map((output) => {
                return output.start;
            })), sameProcess: turn.from === previous.from }] : [];
        });
        expect(`PACE-DIAGNOSTIC ${JSON.stringify({ lock, close, problems: outputs.map((output) => {
            return output.problems;
        }) })}`).toBe('');
    }, 30_000);

    it('never gives two downloads that run together the same turn', async () => {
        const PROCESSES = 3;
        const TURNS = 150;
        writeFileSync(paceFile, JSON.stringify({ [SERVER]: freshEntry() }));
        const outputs = await Promise.all(
            Array.from({ length: PROCESSES }, () => {
                return drive([{ reserve: SERVER, times: TURNS }], 'real');
            })
        );
        const turns = outputs
            .flatMap((output) => {
                const given = output.results[0];
                if (!Array.isArray(given)) {
                    throw new Error('The driver gave no turns');
                }
                return given.map((turn) => {
                    return output.start + turn;
                });
            })
            .sort((first, second) => {
                return first - second;
            });
        const gaps = turns.slice(1).map((turn, position) => {
            return turn - (turns[position] ?? turn);
        });
        expect(turns).toHaveLength(PROCESSES * TURNS);
        expect(Math.min(...gaps)).toBeGreaterThan(GAP_SECONDS * 0.9);
    }, 20_000);
});
