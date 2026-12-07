import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ANIME_GONE, ANIME_ID_VARIABLE, patchAnimeChoice } from '@main/services/aniAnimeChoice';
import { BUSYBOX_APPLETS } from '@main/services/aniCliLocator';
import { mapAniError, parseAnimeChoice, parseMenuLine } from '@main/services/aniOutputParser';
import { patchAniCli } from '@main/services/aniPatches';
import { executableName } from '@main/services/binaryResolver';
import { cleanTempDirs, makeTempDir } from '../../helpers/tempDir';

const RESOURCES = join(__dirname, '../../../resources');
const BUSYBOX = join(RESOURCES, 'bin', 'ani', executableName('busybox'));
const ANI_CLI = join(RESOURCES, 'bin', 'ani', 'ani-cli');
const PLACE = '        [ "$index" -eq "$index" ] 2>/dev/null && result=$(printf "%s" "$anime_list" | sed -n "${index}p")\n';

afterEach(() => {
    cleanTempDirs();
});

describe('patchAnimeChoice', () => {
    it('takes the anime by its id where the script took it by its place', () => {
        const patched = patchAnimeChoice(`nth() {\n}\n${PLACE}`) as string;
        expect(patched).toContain('result=$(printf "%s\\n" "$anime_list" | pullwave_pick_anime)\n');
        expect(patched).not.toContain('sed -n "${index}p")\n');
    });

    it('gives null for a script it does not fit', () => {
        expect(patchAnimeChoice(PLACE.replace('anime_list', 'other_list'))).toBeNull();
        expect(patchAnimeChoice('')).toBeNull();
    });
});

interface Entry {
    show: string;
    romaji: string;
    english: string | null;
}

const SECOND: Entry = { show: 'show-two', romaji: 'Youkoso 2nd Season', english: 'Classroom II' };
const FOURTH: Entry = { show: 'show-four', romaji: 'Youkoso 4th Season', english: 'Classroom "IV"' };
const FIFTH: Entry = { show: 'show-five', romaji: 'Youkoso 5th Season', english: null };

describe.skipIf(!existsSync(BUSYBOX) || process.platform === 'win32')('the ani-cli of the app against a source that changed the order', () => {
    function run(entries: Entry[], args: string[], animeId = ''): { asked: string[]; stderr: string } {
        const directory = makeTempDir();
        const tools = join(directory, 'tools');
        mkdirSync(tools);
        BUSYBOX_APPLETS.forEach((name) => {
            symlinkSync(BUSYBOX, join(tools, name));
        });
        const items = entries.map(({ show, romaji, english }, position) => {
            return `{id:"${show}",external_ids:{mal:["${position + 20}"],anilist:["${position + 10}"]},title:{romaji:${JSON.stringify(romaji)},english:${JSON.stringify(english)},native:"x"},format:"TV"}`;
        });
        const page = join(directory, 'page');
        const log = join(directory, 'log');
        writeFileSync(log, '');
        writeFileSync(page, `items:[${items.join(',')}],entityItems:[],nextCursor:null,hasMore:false 200`);
        writeFileSync(join(tools, 'curl'), `#!/bin/sh\nfor a; do case "$a" in https://*/watch/*) printf '%s\\n' "$a" >>'${log}' ;; esac; done\n/bin/cat '${page}'\n`, { mode: 0o755 });
        const script = join(directory, 'ani-cli');
        writeFileSync(script, patchAniCli(readFileSync(ANI_CLI, 'utf-8')) as string);
        const result = spawnSync(BUSYBOX, ['sh', join(RESOURCES, 'ani-scripts', 'pullwave-run.sh'), script, ...args, 'classroom'], {
            env: { PATH: tools, ANI_CLI_MENU: 'pullwave_menu', ANI_CLI_PLAYER: 'pullwave_noplayer', ANI_CLI_LOG: '0', ANI_CLI_HIST_DIR: directory, ANI_CLI_DOWNLOAD_DIR: directory, ANI_CLI_TMP_DIR: directory, HOME: directory, PULLWAVE_SEARCH_MIN: '1', [ANIME_ID_VARIABLE]: animeId },
            encoding: 'utf-8'
        });
        return {
            asked: readFileSync(log, 'utf-8').split('\n').filter(Boolean).map((url) => {
                return /\/watch\/([^/]+)\//.exec(url)?.[1] ?? url;
            }),
            stderr: result.stderr
        };
    }

    it('opens another anime when it only goes by the place, which is what happened before', () => {
        expect(run([SECOND, FOURTH], ['-S', '2']).asked).toEqual(['show-four']);
        expect(run([FOURTH, SECOND], ['-S', '2']).asked).toEqual(['show-two']);
    });

    it('opens the same anime wherever it is now, the first and the last of the list included', () => {
        expect(run([FOURTH, SECOND, FIFTH], ['-S', '2'], '11:show-four:21').asked).toEqual(['show-four']);
        expect(run([SECOND, FIFTH, FOURTH], ['-S', '2'], '11:show-four:21').asked).toEqual(['show-four']);
    });

    it('knows it by the part of the id that is of the source, as the others can be filled in later', () => {
        expect(run([FOURTH, SECOND], ['-S', '2'], '99:show-four:').asked).toEqual(['show-four']);
    });

    it('opens none, and says so, when the anime is not in the list', () => {
        const { asked, stderr } = run([SECOND, FIFTH], ['-S', '2'], '11:show-four:21');
        expect(asked).toEqual([]);
        expect(stderr).toContain(ANIME_GONE);
        expect(mapAniError(stderr, 1).code).toBe('NOT_MATCHED');
    });

    it('goes by the place with the id of an older source', () => {
        expect(run([SECOND, FOURTH], ['-S', '2'], 'classroom-of-the-elite-iv-3704').asked).toEqual(['show-four']);
    });

    it('lists every anime in the order of the source, with the other title of the ones that have two', () => {
        const listed = run([FOURTH, SECOND, FIFTH], []).stderr.split('\n').flatMap((line) => {
            const menu = parseMenuLine(line);
            return menu === null ? [] : [parseAnimeChoice(menu.choice)];
        });
        expect(listed).toEqual([
            { index: 1, title: 'Classroom "IV"', sourceId: '10:show-four:20', otherTitle: 'Youkoso 4th Season' },
            { index: 2, title: 'Classroom II', sourceId: '11:show-two:21', otherTitle: 'Youkoso 2nd Season' },
            { index: 3, title: 'Youkoso 5th Season', sourceId: '12:show-five:22' }
        ]);
    });
});
