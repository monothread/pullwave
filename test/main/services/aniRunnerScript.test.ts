import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isJoinLine, parsePartLine } from '@main/services/aniOutputParser';
import { BUSYBOX_PATH, busyboxEnv, RUNNER_PATH, toShellPath } from '../../helpers/busybox';
import { cleanTempDirs, makeTempDir } from '../../helpers/tempDir';

interface Run {
    status: number | null;
    stdout: string;
    stderr: string;
    ytdlpCalls: string[][];
    ffmpegCalls: string[][];
    files: string[];
}

function fakeProgram(directory: string, name: string, makes: 'after-o' | 'last', failWord: string): void {
    const file = join(directory, name);
    const target = makes === 'after-o' ? 'prev=""; for a; do [ "$prev" = "-o" ] && out="$a"; prev="$a"; done' : makes === 'last' ? 'for a; do out="$a"; done' : 'out=""';
    writeFileSync(
        file,
        [
            '#!/bin/sh',
            `{ printf '%s\\n' "$@"; printf '\\n'; } >> "${toShellPath(join(directory, `${name}.calls`))}"`,
            target,
            `case "$*" in *${failWord}*) exit 1 ;; esac`,
            '[ -n "$out" ] && printf made > "$out"',
            `printf '${name} ran\\n' >&2`,
            'exit 0'
        ].join('\n')
    );
    chmodSync(file, 0o755);
}

function readCalls(directory: string, name: string): string[][] {
    const file = join(directory, `${name}.calls`);
    if (!existsSync(file)) {
        return [];
    }
    return readFileSync(file, 'utf-8')
        .split('\n\n')
        .filter((call) => {
            return call.length > 0;
        })
        .map((call) => {
            return call.split('\n').filter((line) => {
                return line.length > 0;
            });
        });
}

function scriptEnv(directory: string, extraEnv: Record<string, string> = {}): NodeJS.ProcessEnv {
    const folders = process.platform === 'win32' ? [directory] : [directory, '/usr/bin', '/bin'];
    return busyboxEnv(folders, extraEnv);
}

function runScript(shell: string[], body: string, extraEnv: Record<string, string> = {}): Run {
    const directory = makeTempDir();
    const out = makeTempDir();
    fakeProgram(directory, 'yt-dlp', 'after-o', 'fail');
    fakeProgram(directory, 'ffmpeg', 'last', 'nojoin');
    const script = join(directory, 'ani-cli');
    writeFileSync(script, `#!/bin/sh\nOUT="${toShellPath(out)}"\n${body}\n`);
    const [command, ...args] = shell;
    const result = spawnSync(command as string, [...args, toShellPath(RUNNER_PATH), toShellPath(script)], { env: scriptEnv(directory, extraEnv), encoding: 'utf-8' });
    return {
        status: result.status,
        stdout: result.stdout,
        stderr: result.stderr,
        ytdlpCalls: readCalls(directory, 'yt-dlp'),
        ffmpegCalls: readCalls(directory, 'ffmpeg'),
        files: readdirSync(out).sort()
    };
}

const PICTURE = 'https://cdn.example/1080/index.m3u8';
const AUDIO = 'https://cdn.example/aud/a0/index.m3u8';
const download = (picture: string, audio: string): string => {
    return `ffmpeg -extension_picky 0 -referer "https://site.example/" -loglevel error -stats -i "${picture}" -extension_picky 0 -referer "https://site.example/" -i "${audio}" -c copy "$OUT/Reborn Episode 5.mp4"`;
};
interface FetchOptions {
    referer?: string;
    header?: string;
    fragments?: string;
    plugins?: string;
}

const FETCH = (address: string, file: string, options: FetchOptions = {}): string[] => {
    return [
        ...(options.plugins === undefined ? [] : ['--plugin-dirs', options.plugins]),
        '--referer',
        options.referer ?? 'https://site.example/',
        '--add-header',
        'Sec-Fetch-Mode: cors',
        ...(options.header === undefined ? [] : ['--add-header', options.header]),
        address,
        '--no-skip-unavailable-fragments',
        '--fragment-retries',
        'infinite',
        '--retries',
        '20',
        '--retry-sleep',
        'http:exp=1:10',
        '--retry-sleep',
        'fragment:exp=1:10',
        '-N',
        options.fragments ?? '16',
        '-o',
        file
    ];
};

const SHELLS: Array<[string, string[]]> = [];
if (process.platform !== 'win32') {
    SHELLS.push(['the shell of the system', ['sh']]);
}
if (existsSync(BUSYBOX_PATH)) {
    SHELLS.push(['the busybox of the app', [BUSYBOX_PATH, 'sh']]);
}

const RUN_SHELLS: Array<[string, string[]]> = SHELLS.length > 0 ? SHELLS : [['the busybox of the app', [BUSYBOX_PATH, 'sh']]];

afterEach(() => {
    cleanTempDirs();
});

describe.skipIf(SHELLS.length === 0).each(RUN_SHELLS)('pullwave-run.sh, run by %s', (_name, shell) => {
    describe('the menu', () => {
        it('reports every choice with its prompt on stderr, and fails so ani-cli stops after listing', () => {
            const run = runScript(shell, 'printf "1 Naruto\\n2 Bleach\\n" | pullwave_menu -i "Select anime: " || printf "menu failed\\n"');
            expect(run.stderr).toBe('PULLWAVE_MENU\tSelect anime: \t1 Naruto\nPULLWAVE_MENU\tSelect anime: \t2 Bleach\n');
            expect(run.stdout).toBe('menu failed\n');
        });
    });

    describe('the player and tput', () => {
        it('do nothing and succeed', () => {
            const run = runScript(shell, 'pullwave_noplayer x && tput cuu1 && printf "ok\\n"');
            expect(run.stdout).toBe('ok\n');
            expect(run.stderr).toBe('');
        });
    });

    describe('ffmpeg', () => {
        it('downloads the picture and the audio with yt-dlp, joins them with ffmpeg, and then tells the file of the episode', () => {
            const run = runScript(shell, `${download(PICTURE, AUDIO)}\nprintf 'exit %s\\n' "$?"`);
            const file = run.ytdlpCalls[0]?.at(-1)?.replace(/\.video\.mp4$/, '') as string;
            expect(file.endsWith('/Reborn Episode 5.mp4')).toBe(true);
            expect(run.ytdlpCalls).toEqual([FETCH(PICTURE, `${file}.video.mp4`), FETCH(AUDIO, `${file}.audio.mp4`)]);
            expect(run.ffmpegCalls).toEqual([
                ['-nostdin', '-y', '-loglevel', 'error', '-i', `${file}.video.mp4`, '-i', `${file}.audio.mp4`, '-map', '0:v:0', '-map', '1:a:0', '-c', 'copy', '-movflags', '+faststart', '-f', 'mp4', `${file}.joined.mp4`]
            ]);
            expect(run.stdout).toBe(`PULLWAVE_PART\t0\tvideo,audio\nPULLWAVE_PART\t1\tvideo,audio\nPULLWAVE_JOIN\n[download] Destination: ${file}\nexit 0\n`);
            expect(run.stderr).toBe('yt-dlp ran\nyt-dlp ran\nffmpeg ran\n');
            expect(run.files).toEqual(['Reborn Episode 5.mp4']);
        });

        it('tells the app which part starts before each one, on stdout with the progress, in lines its own parser reads', () => {
            const run = runScript(shell, download(PICTURE, AUDIO));
            const parts = run.stdout
                .split('\n')
                .map((line) => {
                    return parsePartLine(line);
                })
                .filter((part) => {
                    return part !== null;
                });
            expect(parts).toEqual([
                { kinds: ['video', 'audio'], index: 0 },
                { kinds: ['video', 'audio'], index: 1 }
            ]);
        });

        it('tells the app once, after both parts and before ffmpeg joins them, in a line its own parser reads', () => {
            const run = runScript(shell, download(PICTURE, AUDIO));
            const lines = run.stdout.split('\n');
            expect(lines.filter((line) => {
                return isJoinLine(line);
            })).toEqual(['PULLWAVE_JOIN']);
            expect(lines.indexOf('PULLWAVE_JOIN')).toBe(lines.indexOf('PULLWAVE_PART\t1\tvideo,audio') + 1);
            expect(lines.indexOf('PULLWAVE_JOIN')).toBeLessThan(lines.findIndex((line) => {
                return line.startsWith('[download] Destination: ');
            }));
        });

        it('does not tell of a joining when a part could not be downloaded, since nothing is joined', () => {
            const run = runScript(shell, download(PICTURE, 'https://cdn.example/fail.m3u8'));
            expect(run.stdout.split('\n').some((line) => {
                return isJoinLine(line);
            })).toBe(false);
            expect(run.ffmpegCalls).toEqual([]);
        });

        it('downloads the picture alone into the file when there is no audio track', () => {
            const run = runScript(shell, 'ffmpeg -referer "https://site.example/" -loglevel error -stats -i "https://cdn.example/v.m3u8" -c copy "$OUT/Episode 1.mp4"');
            const file = run.ytdlpCalls[0]?.at(-1) as string;
            expect(file.endsWith('/Episode 1.mp4')).toBe(true);
            expect(run.ytdlpCalls).toEqual([FETCH('https://cdn.example/v.m3u8', file)]);
            expect(run.ffmpegCalls).toEqual([]);
            expect(run.stdout).toBe(`[download] Destination: ${file}\n`);
            expect(run.stderr).toBe('yt-dlp ran\n');
            expect(run.files).toEqual(['Episode 1.mp4']);
        });

        it('says the download failed when the audio cannot be had, keeps the picture for the next try and makes no file of the episode', () => {
            const run = runScript(shell, `${download(PICTURE, 'https://cdn.example/fail.m3u8')}\nprintf 'exit %s\\n' "$?"`);
            expect(run.ytdlpCalls).toHaveLength(2);
            expect(run.ffmpegCalls).toEqual([]);
            expect(run.stdout).toBe('PULLWAVE_PART\t0\tvideo,audio\nPULLWAVE_PART\t1\tvideo,audio\nexit 1\n');
            expect(run.stderr).toBe('yt-dlp ran\nPULLWAVE_DOWNLOAD_FAILED\n');
            expect(run.files).toEqual(['Reborn Episode 5.mp4.video.mp4']);
        });

        it('says the download failed when the picture cannot be had, and asks nothing else', () => {
            const run = runScript(shell, `${download('https://cdn.example/fail.m3u8', AUDIO)}\nprintf 'exit %s\\n' "$?"`);
            expect(run.ytdlpCalls).toHaveLength(1);
            expect(run.ffmpegCalls).toEqual([]);
            expect(run.stdout).toBe('PULLWAVE_PART\t0\tvideo,audio\nexit 1\n');
            expect(run.stderr).toBe('PULLWAVE_DOWNLOAD_FAILED\n');
            expect(run.files).toEqual([]);
        });

        it('says the download failed when the two cannot be joined, and leaves no half-joined file', () => {
            const run = runScript(shell, `${download(PICTURE, AUDIO).replace('Reborn Episode 5.mp4', 'nojoin Episode 5.mp4')}\nprintf 'exit %s\\n' "$?"`);
            expect(run.ytdlpCalls).toHaveLength(2);
            expect(run.ffmpegCalls).toHaveLength(1);
            expect(run.stdout).toBe('PULLWAVE_PART\t0\tvideo,audio\nPULLWAVE_PART\t1\tvideo,audio\nPULLWAVE_JOIN\nexit 1\n');
            expect(run.stderr).toBe('yt-dlp ran\nyt-dlp ran\nPULLWAVE_DOWNLOAD_FAILED\n');
            expect(run.files).toEqual(['nojoin Episode 5.mp4.audio.mp4', 'nojoin Episode 5.mp4.video.mp4']);
        });

        it('forwards -headers to yt-dlp as --add-header for both picture and audio when present and honours PULLWAVE_FRAGMENTS', () => {
            const cmd = `ffmpeg -extension_picky 0 -referer "https://krussdomi.com/" -headers "Origin: https://krussdomi.com" -loglevel error -stats -i "${PICTURE}" -extension_picky 0 -referer "https://krussdomi.com/" -headers "Origin: https://krussdomi.com" -i "${AUDIO}" -c copy "$OUT/Reborn Episode 5.mp4"`;
            const run = runScript(shell, `${cmd}\nprintf 'exit %s\\n' "$?"`);
            const file = run.ytdlpCalls[0]?.at(-1)?.replace(/\.video\.mp4$/, '') as string;
            expect(run.ytdlpCalls).toEqual([
                FETCH(PICTURE, `${file}.video.mp4`, { referer: 'https://krussdomi.com/', header: 'Origin: https://krussdomi.com' }),
                FETCH(AUDIO, `${file}.audio.mp4`, { referer: 'https://krussdomi.com/', header: 'Origin: https://krussdomi.com' })
            ]);
            expect(run.files).toEqual(['Reborn Episode 5.mp4']);

            const singleWithHeader = runScript(shell, `ffmpeg -extension_picky 0 -referer "https://krussdomi.com/" -headers "Origin: https://krussdomi.com" -loglevel error -stats -i "${PICTURE}" -c copy "$OUT/Single Episode 1.mp4"`);
            const singleFile = singleWithHeader.ytdlpCalls[0]?.at(-1) as string;
            expect(singleWithHeader.ytdlpCalls).toEqual([FETCH(PICTURE, singleFile, { referer: 'https://krussdomi.com/', header: 'Origin: https://krussdomi.com' })]);
            expect(singleWithHeader.ffmpegCalls).toEqual([]);
            expect(singleWithHeader.stdout).toBe(`[download] Destination: ${singleFile}\n`);
            expect(singleWithHeader.files).toEqual(['Single Episode 1.mp4']);

            const emptyHeader = runScript(shell, `ffmpeg -extension_picky 0 -referer "https://site.example/" -headers "" -loglevel error -stats -i "${PICTURE}" -c copy "$OUT/Empty Header.mp4"`);
            const emptyHeaderFile = emptyHeader.ytdlpCalls[0]?.at(-1) as string;
            expect(emptyHeader.ytdlpCalls).toEqual([FETCH(PICTURE, emptyHeaderFile)]);
            expect(emptyHeader.ffmpegCalls).toEqual([]);
            expect(emptyHeader.files).toEqual(['Empty Header.mp4']);

            const custom = runScript(shell, `${download(PICTURE, AUDIO)}`, { PULLWAVE_FRAGMENTS: '8' });
            const customFile = custom.ytdlpCalls[0]?.at(-1)?.replace(/\.video\.mp4$/, '') as string;
            expect(custom.ytdlpCalls).toEqual([FETCH(PICTURE, `${customFile}.video.mp4`, { fragments: '8' }), FETCH(AUDIO, `${customFile}.audio.mp4`, { fragments: '8' })]);
        });

        it('gives yt-dlp the plugins of the app, also from a folder with spaces', () => {
            const plugins = '/opt/my app/plugins';
            const run = runScript(shell, download(PICTURE, AUDIO), { PULLWAVE_PLUGINS: plugins });
            const file = run.ytdlpCalls[0]?.at(-1)?.replace(/\.video\.mp4$/, '') as string;
            expect(run.ytdlpCalls).toEqual([
                FETCH(PICTURE, `${file}.video.mp4`, { plugins }),
                FETCH(AUDIO, `${file}.audio.mp4`, { plugins })
            ]);
            const withHeaders = runScript(shell, `ffmpeg -referer "https://site.example/" -headers "Origin: https://a.example" -stats -i "${PICTURE}" -c copy "$OUT/a.mp4"`, { PULLWAVE_PLUGINS: plugins });
            const withHeadersFile = withHeaders.ytdlpCalls[0]?.at(-1) as string;
            expect(withHeaders.ytdlpCalls).toEqual([FETCH(PICTURE, withHeadersFile, { header: 'Origin: https://a.example', plugins })]);
        });

        it('leaves every other call of ffmpeg as it is', () => {
            const run = runScript(shell, 'ffmpeg -i "in.mkv" -map 0:v -c copy "$OUT/out.mp4"');
            expect(run.ffmpegCalls).toEqual([['-i', 'in.mkv', '-map', '0:v', '-c', 'copy', `${run.ffmpegCalls[0]?.at(-1) ?? ''}`]]);
            expect(run.ffmpegCalls[0]?.at(-1)?.endsWith('/out.mp4')).toBe(true);
            expect(run.ytdlpCalls).toEqual([]);
            expect(run.stdout).toBe('');
            expect(run.stderr).toBe('ffmpeg ran\n');
        });

        it('is found by command -v, as ani-cli looks for it', () => {
            expect(runScript(shell, 'command -v ffmpeg').stdout).toBe('ffmpeg\n');
        });
    });

    describe('curl', () => {
        const CLEARED = { PULLWAVE_SITE: 'https://site.example', PULLWAVE_SITE_COOKIE: 'cf_clearance=a.b-c', PULLWAVE_SITE_USER_AGENT: 'Browser 1 (X11; Linux)' };
        const PAGE = ['-sL', '-A', 'agent', 'https://site.example/search', '--data-urlencode', 'q=one piece'];
        const COOKIE_ARGS = ['-A', 'Browser 1 (X11; Linux)', '-b', 'cf_clearance=a.b-c'];
        const FAILS_TO_CONNECT = "printf 'page'\nexit 7";
        const onlyWithoutIpv4 = (exitCode: number): string => {
            return `case " $* " in *" -4 "*) printf ' 000'; exit ${exitCode} ;; esac\nprintf 'page 200'\nexit 0`;
        };

        function runCurl(args: readonly string[], env: Record<string, string>, answer: string = FAILS_TO_CONNECT): { stdout: string; calls: string[][] } {
            const directory = makeTempDir();
            writeFileSync(join(directory, 'curl'), `#!/bin/sh\n{ printf '%s\\n' "$@"; printf '\\n'; } >> "${toShellPath(join(directory, 'curl.calls'))}"\n${answer}\n`, { mode: 0o755 });
            const script = join(directory, 'ani-cli');
            const quoted = args.map((arg) => {
                return `'${arg}'`;
            });
            writeFileSync(script, `curl ${quoted.join(' ')}\nprintf '|exit %s' "$?"\n`);
            const [command, ...shellArgs] = shell;
            const result = spawnSync(command as string, [...shellArgs, toShellPath(RUNNER_PATH), toShellPath(script)], { env: scriptEnv(directory, env), encoding: 'utf-8' });
            return { stdout: result.stdout, calls: readCalls(directory, 'curl') };
        }

        it('asks the site over IPv4 with the cookie and the browser that got past its check, after the ones of ani-cli so they win', () => {
            expect(runCurl(PAGE, CLEARED, "printf 'page'\nexit 0")).toEqual({ stdout: 'page|exit 0', calls: [['-4', ...PAGE, ...COOKIE_ARGS]] });
        });

        it('keeps the blank lines at the end of what the site answers', () => {
            expect(runCurl(PAGE, CLEARED, "printf 'page\\n\\n'\nexit 0")).toEqual({ stdout: 'page\n\n|exit 0', calls: [['-4', ...PAGE, ...COOKIE_ARGS]] });
        });

        it('keeps every bar of what the site answers', () => {
            expect(runCurl(PAGE, CLEARED, "printf 'One | Two |'\nexit 0")).toEqual({ stdout: 'One | Two ||exit 0', calls: [['-4', ...PAGE, ...COOKIE_ARGS]] });
        });

        it('keeps every bar of what the site answers with an error, and its exit', () => {
            expect(runCurl(PAGE, CLEARED, "printf 'One | Two'\nexit 22")).toEqual({ stdout: 'One | Two|exit 22', calls: [['-4', ...PAGE, ...COOKIE_ARGS]] });
        });

        it.each([16, 22, 60, 76])('does not ask again when curl fails over IPv4 with exit %s', (exitCode) => {
            expect(runCurl(PAGE, CLEARED, `printf 'refused'\nexit ${exitCode}`)).toEqual({ stdout: `refused|exit ${exitCode}`, calls: [['-4', ...PAGE, ...COOKIE_ARGS]] });
        });

        it.each([
            ['cannot find an IPv4 address of the site', 6],
            ['cannot connect over IPv4', 7]
        ])('asks the site again without IPv4, dropping the first answer, when curl %s', (_case, exitCode) => {
            expect(runCurl(PAGE, CLEARED, onlyWithoutIpv4(exitCode))).toEqual({ stdout: 'page 200|exit 0', calls: [['-4', ...PAGE, ...COOKIE_ARGS], [...PAGE, ...COOKIE_ARGS]] });
        });

        it('gives the second answer and its exit when the site cannot be reached either way', () => {
            const firstAndSecond = `case " $* " in *" -4 "*) printf 'first'; exit 6 ;; esac\nprintf 'second'\nexit 7`;
            expect(runCurl(PAGE, CLEARED, firstAndSecond)).toEqual({ stdout: 'second|exit 7', calls: [['-4', ...PAGE, ...COOKIE_ARGS], [...PAGE, ...COOKIE_ARGS]] });
        });

        it('asks the site again without IPv4 also when ani-cli wants the HTTP code', () => {
            const withCode = [...PAGE, '-w', ' %{http_code}'];
            expect(runCurl(withCode, CLEARED, onlyWithoutIpv4(7))).toEqual({ stdout: 'page 200|exit 0', calls: [['-4', ...withCode, ...COOKIE_ARGS], [...withCode, ...COOKIE_ARGS]] });
        });

        it.each([
            ['nothing got past the check yet', PAGE, {}],
            ['it goes to a video server, even with the site as its referer', ['-H', 'Referer: https://site.example/', 'https://cdn.example/master.m3u8'], CLEARED],
            ['it goes to a subtitle server with the site as its referer', ['-fsSL', '-e', 'https://site.example/watch/1', 'https://subs.example/en.vtt'], CLEARED],
            ['it goes to the site and to another server at once', ['https://site.example/en.vtt', 'https://subs.example/pt.vtt'], CLEARED],
            ['it goes to a host that only starts like the site', ['https://site.example.evil/search'], CLEARED]
        ])('leaves a request as it is when %s', (_case, args, env) => {
            expect(runCurl(args, env)).toEqual({ stdout: 'page|exit 7', calls: [args] });
        });

        describe('when the source says there are too many requests', () => {
            const answering = (codes: string[]): { stdout: string; stderr: string; asked: number } => {
                const directory = makeTempDir();
                const calls = join(directory, 'calls');
                const callsPath = toShellPath(calls);
                writeFileSync(calls, '');
                const answers = codes.map((code, position) => {
                    return `${position + 1}) printf 'a page ${code}' ;;`;
                });
                writeFileSync(join(directory, 'curl'), `#!/bin/sh\necho x >>"${callsPath}"\ncase "$(grep -c x "${callsPath}")" in\n${answers.join('\n')}\nesac\nexit 3\n`, { mode: 0o755 });
                const script = join(directory, 'ani-cli');
                writeFileSync(script, 'page="$(curl -sL -w " %{http_code}" https://cdn.example/a.m3u8 2>/dev/null)"\nprintf "%s|%s" "$page" "$?"\n');
                const [command, ...shellArgs] = shell;
                const { stdout, stderr } = spawnSync(command as string, [...shellArgs, toShellPath(RUNNER_PATH), toShellPath(script)], { env: scriptEnv(directory, { PULLWAVE_TOO_MANY_WAIT: '0' }), encoding: 'utf-8' });
                return { stdout, stderr, asked: readFileSync(calls, 'utf-8').split('\n').length - 1 };
            };

            it('waits and asks again, so a good server is not left out', () => {
                expect(answering(['429', '429', '200'])).toEqual({ stdout: 'a page 200|3', stderr: '', asked: 3 });
            });

            it('gives up after five and says so, even where ani-cli hides the errors', () => {
                expect(answering(['429', '429', '429', '429', '429', '200'])).toEqual({ stdout: 'a page 429|3', stderr: 'Too many requests (HTTP 429)\n', asked: 5 });
            });

            it('asks only once for any other answer', () => {
                expect(answering(['403', '200'])).toEqual({ stdout: 'a page 403|3', stderr: '', asked: 1 });
            });
        });

        it('is found by command -v, as ani-cli looks for it', () => {
            expect(runScript(shell, 'command -v curl').stdout).toBe('curl\n');
        });
    });
});
