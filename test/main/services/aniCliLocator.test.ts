import { execFile } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { createServer as createHttpsServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { rootCertificates } from 'node:tls';
import { promisify } from 'node:util';
import { patchAniCli } from '@main/services/aniPatches';
import { DEBUG_PART, HLS_LINE, SELECTION_LINES, VIDEO_LINK_LINE } from '../../helpers/aniCliScripts';
import { BUSYBOX_PATH, CURL_PATH, prepareBusyboxTools } from '../../helpers/busybox';
import {
    AniCliLocator,
    ANI_CLI_COMMAND,
    ANI_MENU_COMMAND,
    ANI_PLAYER_COMMAND,
    ANI_RUNNER_SCRIPT,
    CA_BUNDLE_FILE,
    defaultRootCertificates,
    formatCaBundle,
    WINDOWS_SYSTEM_VARIABLES,
    BUSYBOX_APPLETS,
    type AniLocations,
    type AniPrograms,
    type AniTools,
    type AniToolsFs
} from '@main/services/aniCliLocator';
import { cleanTempDirs, makeTempDir } from '../../helpers/tempDir';
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const SCRIPT = '/data/tools/anicli/abc/ani-cli';
const BUSYBOX = '/data/tools/busybox/1.35/busybox';
const CURL = '/data/tools/curl/8.0/curl';

const FULL: AniPrograms = {
    anicli: () => {
        return SCRIPT;
    },
    busybox: () => {
        return BUSYBOX;
    },
    curl: () => {
        return CURL;
    }
};

const NONE: AniPrograms = {
    anicli: () => {
        return null;
    },
    busybox: () => {
        return null;
    },
    curl: () => {
        return null;
    }
};

function newLinuxLocator(locations: AniLocations, fs?: AniToolsFs, programs: AniPrograms = FULL): AniCliLocator {
    return new AniCliLocator(locations, programs, fs, 'linux');
}

const LOCATIONS: AniLocations = {
    scriptsDir: '/app/resources/ani-scripts',
    dataDir: '/data/anime'
};

const TOOLS: AniTools = {
    ytdlp: { path: '/data/tools/ytdlp/1/yt-dlp', source: 'installed' },
    ffmpeg: { path: '/data/tools/ffmpeg/b/bin/ffmpeg', source: 'installed' },
    deno: '/data/tools/deno/2/deno',
    ffprobe: '/data/tools/ffmpeg/b/bin/ffprobe'
};

interface FakeFs {
    fs: AniToolsFs;
    links: Map<string, string>;
    directories: string[];
    removed: string[];
    texts: Map<string, string>;
    writes: Array<[string, string]>;
}

function makeFs(existing: string[] = [], links: Record<string, string> = {}, texts: Record<string, string> = {}): FakeFs {
    const textMap = new Map<string, string>(Object.entries(texts));
    const writes: Array<[string, string]> = [];
    const linkMap = new Map<string, string>(Object.entries(links));
    const directories: string[] = [];
    const removed: string[] = [];
    const fs: AniToolsFs = {
        exists: (path) => {
            return existing.includes(path);
        },
        mkdir: (path) => {
            directories.push(path);
        },
        symlink: (target, path) => {
            linkMap.set(path, target);
        },
        readlink: (path) => {
            return linkMap.get(path) ?? null;
        },
        remove: (path) => {
            removed.push(path);
            linkMap.delete(path);
        },
        readText: (path) => {
            return textMap.get(path) ?? null;
        },
        writeText: (path, content) => {
            writes.push([path, content]);
            textMap.set(path, content);
        }
    };
    return { fs, links: linkMap, directories, removed, texts: textMap, writes };
}

afterEach(() => {
    cleanTempDirs();
});

describe('AniCliLocator paths', () => {
    const locator = newLinuxLocator(LOCATIONS, makeFs().fs);

    it('derives every path from the locations and the installed programs', () => {
        expect(locator.toolsDir).toBe('/data/anime/tools');
        expect(locator.historyDir).toBe('/data/anime/history');
        expect(locator.caBundlePath).toBe(`/data/anime/${CA_BUNDLE_FILE}`);
        expect(locator.runnerPath).toBe('/app/resources/ani-scripts/pullwave-run.sh');
        expect(locator.busyboxPath).toBe(BUSYBOX);
        expect(locator.curlPath).toBe(CURL);
    });

    it('gives empty paths for the programs that are not installed', () => {
        const empty = newLinuxLocator(LOCATIONS, makeFs().fs, NONE);
        expect(empty.busyboxPath).toBe('');
        expect(empty.curlPath).toBe('');
    });
});

describe('AniCliLocator.script', () => {
    it('prefers the custom path from the settings', () => {
        expect(newLinuxLocator(LOCATIONS, makeFs().fs).script('/opt/ani-cli')).toEqual({ path: '/opt/ani-cli', source: 'custom' });
    });

    it('uses the script the app installed', () => {
        expect(newLinuxLocator(LOCATIONS, makeFs().fs).script('')).toEqual({ path: SCRIPT, source: 'installed' });
    });

    it('never falls back to a copy installed on the system', () => {
        expect(newLinuxLocator(LOCATIONS, makeFs().fs, NONE).script('')).toBeNull();
    });
});

describe('AniCliLocator.isReady', () => {
    it('is ready when the script, the shell and curl are there', () => {
        expect(newLinuxLocator(LOCATIONS, makeFs().fs).isReady('')).toBe(true);
    });

    it('is ready with a script the user chose once the shell and curl are there', () => {
        const withoutScript: AniPrograms = { ...FULL, anicli: NONE.anicli };
        expect(newLinuxLocator(LOCATIONS, makeFs().fs, withoutScript).isReady('')).toBe(false);
        expect(newLinuxLocator(LOCATIONS, makeFs().fs, withoutScript).isReady('/opt/ani-cli')).toBe(true);
    });

    it('is not ready while the shell or curl is missing', () => {
        expect(newLinuxLocator(LOCATIONS, makeFs().fs, { ...FULL, busybox: NONE.busybox }).isReady('')).toBe(false);
        expect(newLinuxLocator(LOCATIONS, makeFs().fs, { ...FULL, curl: NONE.curl }).isReady('')).toBe(false);
        expect(newLinuxLocator(LOCATIONS, makeFs().fs, NONE).isReady('')).toBe(false);
    });
});

describe('AniCliLocator.info', () => {
    it('tells which copy is used and its version', () => {
        const locator = newLinuxLocator(LOCATIONS, makeFs([SCRIPT], {}, { [SCRIPT]: '#!/bin/sh\nversion_number="5.1.4"\n' }).fs);
        expect(locator.info('')).toEqual({ found: true, path: SCRIPT, version: '5.1.4', source: 'installed' });
    });

    it('has no version when the script says none or cannot be read', () => {
        expect(newLinuxLocator(LOCATIONS, makeFs([SCRIPT], {}, { [SCRIPT]: 'no version here' }).fs).info('').version).toBeNull();
        expect(newLinuxLocator(LOCATIONS, makeFs([SCRIPT]).fs).info('')).toMatchObject({ found: true, version: null });
    });

    it('describes the script the user chose', () => {
        const locator = newLinuxLocator(LOCATIONS, makeFs(['/opt/ani-cli'], {}, { '/opt/ani-cli': 'version_number="1.2.3"' }).fs);
        expect(locator.info('/opt/ani-cli')).toEqual({ found: true, path: '/opt/ani-cli', version: '1.2.3', source: 'custom' });
        expect(locator.info('/opt/missing')).toEqual({ found: false, path: '/opt/missing', version: null, source: 'custom' });
    });

    it('says it was not found while the script is not installed', () => {
        expect(newLinuxLocator(LOCATIONS, makeFs().fs, NONE).info('')).toEqual({ found: false, path: '', version: null, source: 'installed' });
    });
});

describe('AniCliLocator.prepareTools', () => {
    it('creates the folders and one link per tool', () => {
        const { fs, links, directories } = makeFs();
        newLinuxLocator(LOCATIONS, fs).prepareTools(TOOLS);

        expect(directories).toEqual(['/data/anime/tools', '/data/anime/history']);
        const expected: Record<string, string> = {};
        BUSYBOX_APPLETS.forEach((name) => {
            expected[`/data/anime/tools/${name}`] = BUSYBOX;
        });
        expected['/data/anime/tools/curl'] = CURL;
        expected['/data/anime/tools/yt-dlp'] = '/data/tools/ytdlp/1/yt-dlp';
        expected['/data/anime/tools/ffmpeg'] = '/data/tools/ffmpeg/b/bin/ffmpeg';
        expected['/data/anime/tools/ffprobe'] = '/data/tools/ffmpeg/b/bin/ffprobe';
        expected['/data/anime/tools/deno'] = '/data/tools/deno/2/deno';
        expect(Object.fromEntries(links)).toEqual(expected);
    });

    it('links the yt-dlp and ffmpeg that were chosen, whatever their source', () => {
        const { fs, links } = makeFs();
        newLinuxLocator(LOCATIONS, fs).prepareTools({
            ytdlp: { path: '/opt/yt-dlp', source: 'custom' },
            ffmpeg: { path: '/opt/ffmpeg', source: 'custom' },
            deno: null,
            ffprobe: null
        });
        expect(links.get('/data/anime/tools/yt-dlp')).toBe('/opt/yt-dlp');
        expect(links.get('/data/anime/tools/ffmpeg')).toBe('/opt/ffmpeg');
    });

    it('does not link a tool that is not installed yet', () => {
        const { fs, links } = makeFs();
        newLinuxLocator(LOCATIONS, fs).prepareTools({
            ytdlp: { path: '', source: 'installed' },
            ffmpeg: { path: '', source: 'installed' },
            deno: null,
            ffprobe: null
        });
        ['yt-dlp', 'ffmpeg', 'ffprobe', 'deno'].forEach((name) => {
            expect(links.has(`/data/anime/tools/${name}`)).toBe(false);
        });
        expect(links.has('/data/anime/tools/curl')).toBe(true);
    });

    it('keeps links that already point at the right place', () => {
        const { fs, removed } = makeFs([], { '/data/anime/tools/curl': CURL });
        newLinuxLocator(LOCATIONS, fs).prepareTools(TOOLS);
        expect(removed).not.toContain('/data/anime/tools/curl');
    });

    it('replaces links that point somewhere else', () => {
        const { fs, links, removed } = makeFs([], { '/data/anime/tools/yt-dlp': '/old/yt-dlp' });
        newLinuxLocator(LOCATIONS, fs).prepareTools(TOOLS);
        expect(removed).toContain('/data/anime/tools/yt-dlp');
        expect(links.get('/data/anime/tools/yt-dlp')).toBe('/data/tools/ytdlp/1/yt-dlp');
    });

    it.skipIf(process.platform === 'win32')('creates real links on the file system and is safe to repeat', () => {
        const root = makeTempDir();
        mkdirSync(join(root, 'bin'), { recursive: true });
        writeFileSync(join(root, 'bin', 'yt-dlp'), '');
        const busybox = join(root, 'bin', 'busybox');
        const locator = new AniCliLocator({ scriptsDir: join(root, 'scripts'), dataDir: join(root, 'data') }, { ...FULL, busybox: () => {
            return busybox;
        } });
        const tools: AniTools = { ytdlp: { path: join(root, 'bin', 'yt-dlp'), source: 'installed' }, ffmpeg: { path: '', source: 'installed' }, deno: null, ffprobe: null };

        locator.prepareTools(tools);
        locator.prepareTools(tools);

        expect(lstatSync(join(root, 'data', 'tools', 'sed')).isSymbolicLink()).toBe(true);
        expect(readlinkSync(join(root, 'data', 'tools', 'sed'))).toBe(busybox);
        expect(readlinkSync(join(root, 'data', 'tools', 'yt-dlp'))).toBe(join(root, 'bin', 'yt-dlp'));
        expect(existsSync(join(root, 'data', 'history'))).toBe(true);
        expect(existsSync(join(root, 'data', CA_BUNDLE_FILE))).toBe(false);
    });

    it('writes the CA bundle on Windows once, skips redundant writes, and recreates it if removed', () => {
        const existing: string[] = [];
        const base = makeFs(existing);
        const fs: AniToolsFs = {
            ...base.fs,
            writeText: (path, content) => {
                base.fs.writeText(path, content);
                if (!existing.includes(path)) {
                    existing.push(path);
                }
            }
        };
        const certs = vi.fn(() => {
            return ['-----BEGIN CERTIFICATE-----\nAAA\n-----END CERTIFICATE-----', '  -----BEGIN CERTIFICATE-----\nBBB\n-----END CERTIFICATE-----  '];
        });
        const windows = new AniCliLocator({ scriptsDir: 'C:\\app\\s', dataDir: 'C:\\data\\anime' }, FULL, fs, 'win32', certs);
        const bundlePath = 'C:\\data\\anime\\ca-bundle.pem';
        const expected = '-----BEGIN CERTIFICATE-----\nAAA\n-----END CERTIFICATE-----\n-----BEGIN CERTIFICATE-----\nBBB\n-----END CERTIFICATE-----\n';

        windows.prepareTools(TOOLS);
        windows.prepareTools(TOOLS);

        expect(base.directories).toEqual(['C:\\data\\anime\\history', 'C:\\data\\anime', 'C:\\data\\anime\\history']);
        expect(base.links.size).toBe(0);
        expect(base.writes).toEqual([[bundlePath, expected]]);
        expect(certs).toHaveBeenCalledTimes(1);

        existing.length = 0;
        base.texts.delete(bundlePath);
        windows.prepareTools(TOOLS);
        expect(base.writes).toEqual([
            [bundlePath, expected],
            [bundlePath, expected]
        ]);
    });

    it('skips writing the CA bundle on Windows when no root certificates are available', () => {
        const { fs, writes } = makeFs();
        const windows = new AniCliLocator({ scriptsDir: 'C:\\app\\s', dataDir: 'C:\\data\\anime' }, FULL, fs, 'win32', () => {
            return ['   '];
        });
        windows.prepareTools(TOOLS);
        expect(writes).toEqual([]);
    });
});

describe('AniCliLocator.env player', () => {
    const locator = newLinuxLocator(LOCATIONS, makeFs().fs);

    it('plays nothing by default', () => {
        expect(locator.env({ downloadDir: '.', subtitleLabels: [] }, {}).ANI_CLI_PLAYER).toBe('pullwave_noplayer');
    });

    it('can ask ani-cli to print the address instead', () => {
        expect(locator.env({ downloadDir: '.', subtitleLabels: [], player: 'debug' }, {}).ANI_CLI_PLAYER).toBe('debug');
    });
});

describe('AniCliLocator.env search', () => {
    const locator = newLinuxLocator(LOCATIONS, makeFs().fs);

    it('tells ani-cli how many results to read at least, as text', () => {
        expect(locator.env({ downloadDir: '.', subtitleLabels: [], searchMin: 45 }, {}).PULLWAVE_SEARCH_MIN).toBe('45');
        expect(locator.env({ downloadDir: '.', subtitleLabels: [], searchMin: 1 }, {}).PULLWAVE_SEARCH_MIN).toBe('1');
    });

    it('leaves the variable out when no number of results is asked for, so only the first page is read', () => {
        const env = locator.env({ downloadDir: '.', subtitleLabels: [] }, { PULLWAVE_SEARCH_MIN: '99' });
        expect(env).not.toHaveProperty('PULLWAVE_SEARCH_MIN');
    });
});

describe('AniCliLocator.env subtitles', () => {
    const locator = newLinuxLocator(LOCATIONS, makeFs().fs);

    it('joins the languages with a bar, in order', () => {
        expect(locator.env({ downloadDir: '.', subtitleLabels: ['Spanish'] }, {}).PULLWAVE_SUB_LABELS).toBe('Spanish');
        expect(locator.env({ downloadDir: '.', subtitleLabels: ['Spanish', 'English'] }, {}).PULLWAVE_SUB_LABELS).toBe('Spanish|English');
    });

    it('leaves the variable empty when ani-cli should choose', () => {
        expect(locator.env({ downloadDir: '.', subtitleLabels: [] }, {}).PULLWAVE_SUB_LABELS).toBe('');
    });
});

describe('AniCliLocator.withPatches', () => {
    const ORIGINAL = ['# header', 'miruro_media() {', SELECTION_LINES, '}'].join('\n');
    const installed = { path: SCRIPT, source: 'installed' as const };
    const checksumOf = (text: string): string => {
        return createHash('sha256').update(text).digest('hex').slice(0, 16);
    };
    const PATCHED = patchAniCli(ORIGINAL) as string;
    const PATCHED_PATH = `/data/anime/ani-cli.${checksumOf(PATCHED)}.patched`;

    it('saves a patched copy next to the tools, named by what it holds, and uses it', () => {
        const { fs, writes, directories } = makeFs([], {}, { [installed.path]: ORIGINAL });
        const result = newLinuxLocator(LOCATIONS, fs).withPatches(installed);

        expect(result).toEqual({ path: PATCHED_PATH, source: 'installed' });
        expect(writes).toHaveLength(1);
        expect(writes[0]).toEqual([PATCHED_PATH, PATCHED]);
        expect(writes[0]?.[1]).toContain('pullwave_pick_subtitle "$_pw_prov_subs"');
        expect(directories).toEqual(['/data/anime']);
    });

    it('learns the site the script reads the anime from, also for a script it does not patch and a script the user chose', () => {
        const script = '#!/bin/sh\nmiruro_base="https://Miruro.cx"\n# nothing to patch';
        const { fs } = makeFs([], {}, { [installed.path]: script });
        const locator = newLinuxLocator(LOCATIONS, fs);
        expect(locator.provider).toBeNull();
        locator.withPatches(installed);
        expect(locator.provider).toBe('miruro.cx');
        const chosen = makeFs([], {}, { '/home/me/ani-cli': 'allanime_api="https://api.allanime.day"' });
        const other = newLinuxLocator(LOCATIONS, chosen.fs);
        other.withPatches({ path: '/home/me/ani-cli', source: 'custom' });
        expect(other.provider).toBe('api.allanime.day');
    });

    it('reads the provider directly from disk before the first run via readProvider', () => {
        const { fs } = makeFs([], {}, { [installed.path]: '#!/bin/sh\nmiruro_base="https://miruro.cx"' });
        const locator = newLinuxLocator(LOCATIONS, fs);
        expect(locator.readProvider('')).toBe('miruro.cx');
        expect(locator.provider).toBe('miruro.cx');
    });

    it('does not know the site of a script that does not say it, and keeps what it knew when the script cannot be read', () => {
        const { fs } = makeFs([], {}, { [installed.path]: 'miruro_base="https://miruro.cx"' });
        const locator = newLinuxLocator(LOCATIONS, fs);
        locator.withPatches(installed);
        locator.withPatches({ path: '/missing/ani-cli', source: 'installed' });
        expect(locator.provider).toBe('miruro.cx');
        const bare = makeFs([], {}, { [installed.path]: '#!/bin/sh\necho hi' });
        const second = newLinuxLocator(LOCATIONS, bare.fs);
        second.withPatches(installed);
        expect(second.provider).toBeNull();
    });

    it('also patches the debug output of the script', () => {
        const debug = ['x', HLS_LINE, VIDEO_LINK_LINE, DEBUG_PART].join('\n');
        const { fs, writes } = makeFs([], {}, { [installed.path]: debug });
        newLinuxLocator(LOCATIONS, fs).withPatches(installed);
        expect(writes[0]?.[1]).toContain('Referer:');
        expect(writes[0]?.[1]).toContain('Origin:');
    });

    it('does not write the copy again when it is already up to date', () => {
        const first = makeFs([], {}, { [installed.path]: ORIGINAL });
        const locator = newLinuxLocator(LOCATIONS, first.fs);
        locator.withPatches(installed);
        locator.withPatches(installed);
        expect(first.writes).toHaveLength(1);
    });

    it('writes the copy again when the file of its name does not hold it', () => {
        const { fs, writes } = makeFs([], {}, { [installed.path]: ORIGINAL, [PATCHED_PATH]: 'damaged copy' });
        newLinuxLocator(LOCATIONS, fs).withPatches(installed);
        expect(writes).toEqual([[PATCHED_PATH, PATCHED]]);
    });

    it('never writes over the copy a run started with: a new script goes to a file of its own, and the old one goes once the new one is used', () => {
        const NEWER = `${ORIGINAL}\n# a newer ani-cli`;
        const newerPath = `/data/anime/ani-cli.${checksumOf(patchAniCli(NEWER) as string)}.patched`;
        const { fs, writes, removed, texts } = makeFs([PATCHED_PATH], {}, { [installed.path]: ORIGINAL });
        const locator = newLinuxLocator(LOCATIONS, fs);
        expect(locator.withPatches(installed).path).toBe(PATCHED_PATH);
        texts.set(installed.path, NEWER);
        expect(locator.withPatches(installed).path).toBe(newerPath);
        expect(newerPath).not.toBe(PATCHED_PATH);
        expect(writes.map(([path]) => {
            return path;
        })).toEqual([PATCHED_PATH, newerPath]);
        expect(texts.get(PATCHED_PATH)).toBe(PATCHED);
        expect(removed).toEqual([PATCHED_PATH]);
    });

    it('removes the copy earlier versions of the app kept under one name', () => {
        const { fs, removed } = makeFs(['/data/anime/ani-cli.patched'], {}, { [installed.path]: ORIGINAL });
        newLinuxLocator(LOCATIONS, fs).withPatches(installed);
        expect(removed).toEqual(['/data/anime/ani-cli.patched']);
    });

    it('goes on when an old copy cannot be removed (in use on Windows)', () => {
        const { fs } = makeFs(['/data/anime/ani-cli.patched'], {}, { [installed.path]: ORIGINAL });
        fs.remove = () => {
            throw Object.assign(new Error('busy'), { code: 'EBUSY' });
        };
        expect(newLinuxLocator(LOCATIONS, fs).withPatches(installed)).toEqual({ path: PATCHED_PATH, source: 'installed' });
    });

    it('never changes a script the user chose', () => {
        const custom = { path: '/opt/ani-cli', source: 'custom' as const };
        const { fs, writes } = makeFs([], {}, { [custom.path]: ORIGINAL });
        expect(newLinuxLocator(LOCATIONS, fs).withPatches(custom)).toBe(custom);
        expect(writes).toEqual([]);
    });

    it('uses the script as it is when it cannot be read', () => {
        const { fs, writes } = makeFs();
        expect(newLinuxLocator(LOCATIONS, fs).withPatches(installed)).toBe(installed);
        expect(writes).toEqual([]);
    });

    it('uses the script as it is when it is a version it cannot patch', () => {
        const { fs, writes } = makeFs([], {}, { [installed.path]: 'a different script' });
        expect(newLinuxLocator(LOCATIONS, fs).withPatches(installed)).toBe(installed);
        expect(writes).toEqual([]);
    });

    it('reads and writes real files', () => {
        const root = makeTempDir();
        const script = join(root, 'ani-cli');
        writeFileSync(script, ORIGINAL);
        const locator = new AniCliLocator({ scriptsDir: join(root, 's'), dataDir: join(root, 'data') }, FULL);

        const result = locator.withPatches({ path: script, source: 'installed' });

        expect(result.path).toBe(join(root, 'data', `ani-cli.${checksumOf(PATCHED)}.patched`));
        expect(readFileSync(result.path, 'utf-8')).toContain('pullwave_pick_subtitle() {');
        expect(locator.withPatches({ path: join(root, 'missing'), source: 'installed' }).path).toBe(join(root, 'missing'));
    });
});

describe('AniCliLocator.prepareTools on the real file system of Windows', () => {
    it.skipIf(process.platform !== 'win32')('makes no links, creates the history folder and CA bundle, and can be repeated', () => {
        const root = makeTempDir();
        const locator = new AniCliLocator({ scriptsDir: join(root, 's'), dataDir: join(root, 'data') }, FULL);
        const tools: AniTools = { ytdlp: { path: join(root, 'bin', 'yt-dlp.exe'), source: 'installed' }, ffmpeg: { path: '', source: 'installed' }, deno: null, ffprobe: null };

        locator.prepareTools(tools);
        locator.prepareTools(tools);

        expect(existsSync(join(root, 'data', 'history'))).toBe(true);
        expect(existsSync(join(root, 'data', 'tools'))).toBe(false);
        expect(existsSync(join(root, 'data', CA_BUNDLE_FILE))).toBe(true);
        expect(readFileSync(join(root, 'data', CA_BUNDLE_FILE), 'utf-8')).toContain('-----BEGIN CERTIFICATE-----');
    });
});

describe('AniCliLocator.command', () => {
    it('runs the script with the busybox the app installed', () => {
        const locator = newLinuxLocator(LOCATIONS, makeFs().fs);
        expect(locator.command({ path: SCRIPT, source: 'installed' })).toEqual({
            binary: BUSYBOX,
            args: ['sh', '/app/resources/ani-scripts/pullwave-run.sh', SCRIPT]
        });
    });

    it('uses forward slashes for the script on Windows', () => {
        const programs: AniPrograms = { ...FULL, busybox: () => {
            return 'C:\\data\\tools\\busybox\\busybox.exe';
        } };
        const locator = new AniCliLocator({ scriptsDir: 'C:\\app\\ani-scripts', dataDir: 'C:\\data\\anime' }, programs, makeFs().fs, 'win32');
        expect(locator.command({ path: 'C:\\data\\tools\\anicli\\ani-cli', source: 'installed' })).toEqual({
            binary: 'C:\\data\\tools\\busybox\\busybox.exe',
            args: ['sh', 'C:/app/ani-scripts/pullwave-run.sh', 'C:/data/tools/anicli/ani-cli']
        });
    });
});

describe('AniCliLocator.env', () => {
    const locator = newLinuxLocator(LOCATIONS, makeFs().fs);

    it('builds an isolated environment', () => {
        expect(locator.env({ downloadDir: '/home/me/Anime', subtitleLabels: ['Portuguese', 'English'] }, { PATH: '/usr/bin', HOME: '/home/me', LANG: 'pt_BR.UTF-8', SECRET: 'x' })).toEqual({
            PATH: '/data/anime/tools',
            ANI_CLI_MENU: ANI_MENU_COMMAND,
            ANI_CLI_PLAYER: ANI_PLAYER_COMMAND,
            ANI_CLI_LOG: '0',
            ANI_CLI_MODE: 'sub',
            ANI_CLI_HIST_DIR: '/data/anime/history',
            ANI_CLI_DOWNLOAD_DIR: '/home/me/Anime',
            ANI_CLI_TMP_DIR: '/home/me/Anime',
            PULLWAVE_SUB_LABELS: 'Portuguese|English',
            HOME: '/home/me',
            LANG: 'pt_BR.UTF-8'
        });
    });

    it('gives ani-cli what got past the check of the site, and nothing while there is none', () => {
        const clearance = { host: 'miruro.cx', cookie: 'cf_clearance=abc', userAgent: 'Browser 1' };
        expect(locator.env({ downloadDir: '.', subtitleLabels: [], clearance }, {})).toMatchObject({
            PULLWAVE_SITE: 'https://miruro.cx',
            PULLWAVE_SITE_COOKIE: 'cf_clearance=abc',
            PULLWAVE_SITE_USER_AGENT: 'Browser 1'
        });
        const without = locator.env({ downloadDir: '.', subtitleLabels: [], clearance: null }, { PULLWAVE_SITE: 'https://leak.example', PULLWAVE_SITE_COOKIE: 'leak', PULLWAVE_SITE_USER_AGENT: 'leak' });
        ['PULLWAVE_SITE', 'PULLWAVE_SITE_COOKIE', 'PULLWAVE_SITE_USER_AGENT'].forEach((name) => {
            expect(without).not.toHaveProperty(name);
        });
    });

    it('passes on only the variables ani-cli and yt-dlp need', () => {
        const env = locator.env({ downloadDir: '.', subtitleLabels: [] }, { HOME: '/h', LC_ALL: 'C', TMPDIR: '/t', PATH: '/usr/bin', DISPLAY: ':0' });
        expect(env.HOME).toBe('/h');
        expect(env.LC_ALL).toBe('C');
        expect(env.TMPDIR).toBe('/t');
        expect(env.LANG).toBeUndefined();
        expect(env.DISPLAY).toBeUndefined();
        expect(env.PATH).toBe('/data/anime/tools');
    });

    it('sets the audio mode', () => {
        expect(locator.env({ downloadDir: '.', subtitleLabels: [] }, {}).ANI_CLI_MODE).toBe('sub');
    });

    it('puts the folders of the tools on Path on Windows, once each, and passes the variables Windows programs need', () => {
        const programs: AniPrograms = {
            anicli: FULL.anicli,
            busybox: () => {
                return 'C:\\t\\busybox\\busybox.exe';
            },
            curl: () => {
                return 'C:\\t\\curl\\bin\\curl.exe';
            }
        };
        const windows = new AniCliLocator({ scriptsDir: 'C:\\app\\s', dataDir: 'C:\\data\\anime' }, programs, makeFs().fs, 'win32');
        const tools: AniTools = {
            ytdlp: { path: 'C:\\t\\ytdlp\\yt-dlp.exe', source: 'installed' },
            ffmpeg: { path: 'C:\\t\\ffmpeg\\bin\\ffmpeg.exe', source: 'installed' },
            deno: 'C:\\t\\ytdlp\\deno.exe',
            ffprobe: null
        };
        const env = windows.env({ downloadDir: 'C:\\Anime', subtitleLabels: [], tools }, { SystemRoot: 'C:\\Windows', Path: 'C:\\leak', SECRET: 'x' });
        expect(env.Path).toBe('C:\\t\\ytdlp;C:\\t\\ffmpeg\\bin;C:\\t\\busybox;C:\\t\\curl\\bin');
        expect(env.PATH).toBeUndefined();
        expect(env.SystemRoot).toBe('C:\\Windows');
        expect(env.SECRET).toBeUndefined();
        expect(env.ANI_CLI_DOWNLOAD_DIR).toBe('C:/Anime');
        expect(env.ANI_CLI_TMP_DIR).toBe('C:/Anime');
        expect(env.CURL_CA_BUNDLE).toBe('C:\\data\\anime\\ca-bundle.pem');
    });

    it('gives the plugins of the app and the file of the pace to the yt-dlp the app installed, and not to one the user chose', () => {
        const tools: AniTools = { ytdlp: { path: '/t/yt-dlp', source: 'installed' }, ffmpeg: { path: '/t/ffmpeg', source: 'installed' }, deno: null, ffprobe: null };
        expect(locator.env({ downloadDir: '.', subtitleLabels: [], tools }, {})).toMatchObject({
            PULLWAVE_PLUGINS: `${LOCATIONS.scriptsDir}/plugins`,
            PULLWAVE_PACE_FILE: '/data/anime/pace.json'
        });
        const windows = new AniCliLocator({ scriptsDir: 'C:\\my app\\s', dataDir: 'C:\\data\\anime' }, FULL, makeFs().fs, 'win32');
        expect(windows.env({ downloadDir: '.', subtitleLabels: [], tools }, {})).toMatchObject({ PULLWAVE_PLUGINS: 'C:/my app/s/plugins', PULLWAVE_PACE_FILE: 'C:/data/anime/pace.json' });

        const custom = locator.env({ downloadDir: '.', subtitleLabels: [], tools: { ...tools, ytdlp: { path: '/usr/bin/yt-dlp', source: 'custom' } } }, {});
        expect(custom).not.toHaveProperty('PULLWAVE_PLUGINS');
        expect(custom).not.toHaveProperty('PULLWAVE_PACE_FILE');
    });

    it('keeps the pieces yt-dlp downloads beside the file, in the folder of the downloads', () => {
        expect(locator.env({ downloadDir: '/home/me/Anime/One Piece', subtitleLabels: [] }, {}).ANI_CLI_TMP_DIR).toBe('/home/me/Anime/One Piece');
    });
});

describe('constants', () => {
    it('names the tools ani-cli looks for', () => {
        expect(ANI_CLI_COMMAND).toBe('ani-cli');
        expect(ANI_MENU_COMMAND).toBe('pullwave_menu');
        expect(ANI_PLAYER_COMMAND).toBe('pullwave_noplayer');
        expect(ANI_RUNNER_SCRIPT).toBe('pullwave-run.sh');
    });

    it('lists what a Windows program needs from the system', () => {
        expect(WINDOWS_SYSTEM_VARIABLES).toEqual(['SystemRoot', 'windir', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'ProgramData', 'PATHEXT', 'COMSPEC', 'HOMEDRIVE', 'HOMEPATH']);
    });

    it('reads the provider from the active script and returns the cached value when missing or unreadable', () => {
        const missing = newLinuxLocator(LOCATIONS, makeFs().fs, NONE);
        expect(missing.readProvider('')).toBeNull();

        const unreadable = newLinuxLocator(LOCATIONS, makeFs([SCRIPT]).fs, FULL);
        expect(unreadable.readProvider('')).toBeNull();

        const readable = newLinuxLocator(LOCATIONS, makeFs([SCRIPT], {}, { [SCRIPT]: 'miruro_base="https://miruro.cx"\n' }).fs, FULL);
        expect(readable.readProvider('')).toBe('miruro.cx');
        expect(readable.provider).toBe('miruro.cx');
    });
});

describe('CA bundle helpers', () => {
    it('returns the bundled root certificates without blank entries', () => {
        const certificates = defaultRootCertificates();
        expect(certificates.length).toBeGreaterThanOrEqual(rootCertificates.length);
        const first = rootCertificates[0];
        expect(first).toBeDefined();
        expect(certificates).toContain((first ?? '').trim());
    });

    it('formats PEM certificates into a single bundle and returns empty for blank inputs', () => {
        expect(formatCaBundle([])).toBe('');
        expect(formatCaBundle(['  ', '\n'])).toBe('');
        expect(formatCaBundle(['  CERT-A\n', '', 'CERT-B  '])).toBe('CERT-A\nCERT-B\n');
    });
});

const execFileAsync = promisify(execFile);

function derLength(length: number): Buffer {
    if (length < 0x80) {
        return Buffer.from([length]);
    }
    const bytes: number[] = [];
    for (let value = length; value > 0; value >>= 8) {
        bytes.unshift(value & 0xff);
    }
    return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derElement(tag: number, ...parts: Buffer[]): Buffer {
    const body = Buffer.concat(parts);
    return Buffer.concat([Buffer.from([tag]), derLength(body.length), body]);
}

function derInteger(bytes: Buffer): Buffer {
    const needsLead = ((bytes[0] ?? 0) & 0x80) !== 0;
    return derElement(0x02, needsLead ? Buffer.concat([Buffer.from([0]), bytes]) : bytes);
}

function derOid(parts: readonly [number, number, ...number[]]): Buffer {
    const encoded: number[] = [parts[0] * 40 + parts[1]];
    parts.slice(2).forEach((part) => {
        let value = part;
        const group = [value & 0x7f];
        value >>= 7;
        while (value > 0) {
            group.unshift((value & 0x7f) | 0x80);
            value >>= 7;
        }
        encoded.push(...group);
    });
    return derElement(0x06, Buffer.from(encoded));
}

function createLoopbackCertificate(): { key: string; cert: string } {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const spki = publicKey.export({ type: 'spki', format: 'der' });
    const sha256WithRsa = derElement(0x30, derOid([1, 2, 840, 113549, 1, 1, 11]), Buffer.from([0x05, 0x00]));
    const subject = derElement(0x30, derElement(0x31, derElement(0x30, derOid([2, 5, 4, 3]), derElement(0x0c, Buffer.from('127.0.0.1')))));
    const validity = derElement(0x30, derElement(0x17, Buffer.from('250101000000Z')), derElement(0x17, Buffer.from('350101000000Z')));
    const basicConstraints = derElement(0x30, derOid([2, 5, 29, 19]), Buffer.from([0x01, 0x01, 0xff]), derElement(0x04, derElement(0x30, Buffer.from([0x01, 0x01, 0xff]))));
    const subjectAltName = derElement(0x30, derOid([2, 5, 29, 17]), derElement(0x04, derElement(0x30, derElement(0x87, Buffer.from([127, 0, 0, 1])))));
    const tbs = derElement(
        0x30,
        derElement(0xa0, derInteger(Buffer.from([2]))),
        derInteger(Buffer.from([1])),
        sha256WithRsa,
        subject,
        validity,
        subject,
        spki,
        derElement(0xa3, derElement(0x30, basicConstraints, subjectAltName))
    );
    const signature = sign('sha256', tbs, privateKey);
    const certificateDer = derElement(0x30, tbs, sha256WithRsa, derElement(0x03, Buffer.from([0]), signature));
    const base64Lines = certificateDer.toString('base64').match(/.{1,64}/g) ?? [];
    return {
        key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
        cert: `-----BEGIN CERTIFICATE-----\n${base64Lines.join('\n')}\n-----END CERTIFICATE-----\n`
    };
}

describe.skipIf(!existsSync(BUSYBOX_PATH) || !existsSync(CURL_PATH))('bundled curl HTTPS verification with CURL_CA_BUNDLE', () => {
    it('fails with exit 60 without a matching CA bundle and succeeds with the generated bundle', async () => {
        const { key, cert } = createLoopbackCertificate();
        const server = createHttpsServer({ key, cert }, (_request, response) => {
            response.writeHead(200, { 'Content-Type': 'text/plain' });
            response.end('HTTPS-OK');
        });
        await new Promise<void>((resolve) => {
            server.listen(0, '127.0.0.1', resolve);
        });
        try {
            const url = `https://127.0.0.1:${String((server.address() as AddressInfo).port)}/`;
            await expect(execFileAsync(CURL_PATH, ['-fsS', url])).rejects.toMatchObject({ code: 60 });

            const root = makeTempDir();
            const dataDir = join(root, 'data');
            const tools: AniTools = { ytdlp: { path: '', source: 'installed' }, ffmpeg: { path: '', source: 'installed' }, deno: null, ffprobe: null };
            const programs: AniPrograms = {
                anicli: () => {
                    return join(root, 'ani-cli');
                },
                busybox: () => {
                    return BUSYBOX_PATH;
                },
                curl: () => {
                    return CURL_PATH;
                }
            };
            const locator = new AniCliLocator(
                { scriptsDir: join(root, 'scripts'), dataDir },
                programs,
                undefined,
                process.platform,
                () => {
                    return [cert];
                }
            );
            locator.prepareTools(tools);
            const env = locator.env({ downloadDir: root, subtitleLabels: [], tools });
            if (process.platform !== 'win32') {
                prepareBusyboxTools(locator.toolsDir);
                writeFileSync(locator.caBundlePath, formatCaBundle([cert]));
                env.CURL_CA_BUNDLE = locator.caBundlePath;
            }
            const { stdout } = await execFileAsync(BUSYBOX_PATH, ['sh', '-c', `curl -fsS "${url}"`], { env });
            expect(stdout).toBe('HTTPS-OK');
        } finally {
            await new Promise<void>((resolve) => {
                server.close(() => {
                    resolve();
                });
            });
        }
    });
});
