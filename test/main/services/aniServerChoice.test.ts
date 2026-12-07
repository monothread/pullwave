import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { patchAniCli } from '@main/services/aniPatches';
import { patchServerChoice, SERVER_FILE, SERVER_FUNCTIONS } from '@main/services/aniServerChoice';
import { executableName } from '@main/services/binaryResolver';
import { cleanTempDirs, makeTempDir } from '../../helpers/tempDir';

const ANI = join(__dirname, '../../../resources/bin/ani');
const BUSYBOX = join(ANI, executableName('busybox'));
const LINKS = ['1080p Vid >https://a/1|r|o|1||s', '1080p HD 1 >https://b/1|r|o|1||s', '720p Vid >https://a/2|r|o|1||s'];
const LEFTOVERS = ['E.mp4.part', 'E.mp4.ytdl', 'E.mp4.part-Frag3.part', 'E.mp4.video.mp4', 'E.mp4.audio.mp4.part'];

afterEach(() => {
    cleanTempDirs();
});

describe('patchServerChoice', () => {
    it.skipIf(!existsSync(BUSYBOX))('fits the ani-cli that ships with the app, which is still valid shell with every change', () => {
        const source = readFileSync(join(ANI, 'ani-cli'), 'utf-8');
        const patched = patchServerChoice(source) as string;
        expect(patched).toContain('    pullwave_choose_server\n    select_quality "$quality"\n');
        expect(patched.match(/^ {4}pullwave_use_server "\$\{_result%% >\*\}"$/gm)).toHaveLength(1);
        const file = join(makeTempDir(), 'ani-cli');
        writeFileSync(file, patchAniCli(source) as string);
        expect(readFileSync(file, 'utf-8')).toContain('pullwave_choose_server() {');
        execFileSync(BUSYBOX, ['sh', '-n', file]);
    });

    it('gives null for a script it does not fit', () => {
        expect(patchServerChoice('get_video_link() {\n}')).toBeNull();
        expect(patchServerChoice('')).toBeNull();
    });
});

describe.skipIf(!existsSync(BUSYBOX))('the choice of the server, run by the shell that ships with the app', () => {
    interface Run {
        chosen: string;
        told: string;
        status: number | null;
        files: string[];
    }

    function choose(folder: string, skipped = '', player = 'download'): Run {
        const directory = makeTempDir();
        const tools = join(directory, 'tools');
        mkdirSync(tools);
        if (process.platform !== 'win32') {
            ['cat', 'rm', 'head'].forEach((name) => {
                symlinkSync(BUSYBOX, join(tools, name));
            });
        }
        const file = join(directory, 'choose.sh');
        writeFileSync(
            file,
            [
                'die() { printf "%s\\n" "$1" >&2; exit 1; }',
                SERVER_FUNCTIONS,
                `player_function=${player}`,
                `download_dir="${folder.replaceAll('\\', '/')}"`,
                `links="$LINKS"`,
                'pullwave_choose_server',
                '_result="$(printf "%s\\n" "$links" | head -n 1)"',
                'pullwave_use_server "${_result%% >*}"',
                'printf "%s" "${_result%% >*}"'
            ].join('\n')
        );
        const result = spawnSync(BUSYBOX, ['sh', file], { env: { LINKS: LINKS.join('\n'), PULLWAVE_SKIP_SERVERS: skipped, PATH: tools, ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) }, encoding: 'utf-8' });
        return { chosen: result.stdout, told: result.stderr, status: result.status, files: readdirSync(folder).sort() };
    }

    function folderWith(server: string | null): string {
        const folder = makeTempDir();
        [...LEFTOVERS, 'E.import-mine.vtt'].forEach((name) => {
            writeFileSync(join(folder, name), 'x');
        });
        if (server !== null) {
            writeFileSync(join(folder, SERVER_FILE), `${server}\n`);
        }
        return folder;
    }

    it('takes the first one, tells which, and remembers it', () => {
        const folder = makeTempDir();
        expect(choose(folder)).toEqual({ chosen: '1080p Vid', told: 'PULLWAVE_SERVER\t1080p Vid\n', status: 0, files: [SERVER_FILE] });
        expect(readFileSync(join(folder, SERVER_FILE), 'utf-8')).toBe('1080p Vid\n');
    });

    it('leaves out the ones that failed: first the others of the same resolution, then a lower one', () => {
        expect(choose(makeTempDir(), '1080p Vid').chosen).toBe('1080p HD 1');
        expect(choose(makeTempDir(), '1080p Vid|1080p HD 1').chosen).toBe('720p Vid');
    });

    it('says so when none is left', () => {
        expect(choose(makeTempDir(), '1080p Vid|1080p HD 1|720p Vid')).toMatchObject({ chosen: '', told: 'No server left!\n', status: 1 });
    });

    it('goes on with the server a paused download had, and keeps what was downloaded', () => {
        expect(choose(folderWith('1080p HD 1'))).toMatchObject({ chosen: '1080p HD 1', files: [SERVER_FILE, ...LEFTOVERS, 'E.import-mine.vtt'].sort() });
    });

    it.each([
        ['is not listed any more', '1080p Gone', '', '1080p Vid'],
        ['failed', '1080p Vid', '1080p Vid', '1080p HD 1'],
        ['is not known', null, '', '1080p Vid']
    ])('starts over, so two videos are never joined in one file, when the server of what was downloaded %s', (_case, before, skipped, expected) => {
        expect(choose(folderWith(before), skipped)).toMatchObject({ chosen: expected, files: [SERVER_FILE, 'E.import-mine.vtt'].sort() });
    });

    it('touches no file when the episode is only watched', () => {
        expect(choose(folderWith(null), '', 'debug').files).toEqual([...LEFTOVERS, 'E.import-mine.vtt'].sort());
    });
});
