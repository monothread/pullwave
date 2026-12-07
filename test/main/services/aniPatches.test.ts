import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PATCH_NAMES, PATCHES, patchAniCli, patchReport, type PatchReport } from '@main/services/aniPatches';
import {
    ALL_SUBTITLES_PART,
    DEBUG_PART,
    EMBED_SUBTITLE_LINE_V521,
    HLS_LINE,
    LINK_PRINT_LINES,
    MENU_PART,
    READ_FIELDS_LINES,
    SEARCH_PART,
    SELECTION_LINES,
    SELECTION_PART,
    SINGLE_RESULT_PART,
    SORT_PARTS,
    SUBTITLE_SAVE_LINE,
    VIDEO_LINK_LINE
} from '../../helpers/aniCliScripts';
import { ANI_CLI_PATH, BUSYBOX_PATH, busyboxEnv, prepareBusyboxTools, toShellPath } from '../../helpers/busybox';
import { cleanTempDirs, makeTempDir } from '../../helpers/tempDir';

afterEach(() => {
    cleanTempDirs();
});

function runBusybox(script: string): string {
    const tools = prepareBusyboxTools(join(makeTempDir(), 'tools'));
    return execFileSync(BUSYBOX_PATH, ['sh', '-c', script], { env: busyboxEnv([tools]), encoding: 'utf-8' });
}

const SUBTITLES = ['# header', 'miruro_media() {', SELECTION_LINES, '}'].join('\n');
const ALL_SUBTITLES = ['# header', 'miruro_media() {', LINK_PRINT_LINES, '}', 'select_quality() {', READ_FIELDS_LINES, '}', ALL_SUBTITLES_PART].join('\n');
const DEBUG = [HLS_LINE, VIDEO_LINK_LINE, DEBUG_PART].join('\n');
const MENU = MENU_PART;
const SINGLE_RESULT = SINGLE_RESULT_PART;
const NONE: PatchReport = { subtitleSelection: false, allSubtitles: false, debugReferer: false, menuIds: false, singleResult: false, searchPages: false };

function only(...names: Array<keyof PatchReport>): PatchReport {
    return names.reduce((report, name) => {
        return { ...report, [name]: true };
    }, NONE);
}

const PATCHED_DEBUG = [
    'debug)',
    '            [ -n "$audio_link" ] && [ -n "$master_link" ] && video_link="$master_link"',
    '            _pw_format=hls',
    '            [ "$hls" = 0 ] && _pw_format=file',
    '            printf "All links:\\n%s\\nSelected link:\\n%s\\nAudio:\\n%s\\nSubtitles:\\n%s\\nReferer:\\n%s\\nOrigin:\\n%s\\nFormat:\\n%s\\nSubtitle list:\\n%s\\n" "$links" "$video_link" "$audio_link" "$sub_link" "$refr" "$origin" "$_pw_format" "${pullwave_all_subs:-}"',
    '            ;;'
].join('\n');

describe('PATCHES', () => {
    it('lists every change in the order they are made', () => {
        expect(PATCH_NAMES).toEqual(['subtitleSelection', 'allSubtitles', 'debugReferer', 'menuIds', 'singleResult', 'searchPages']);
    });

    it('says what the code of each change reads from the script', () => {
        expect(PATCHES.subtitleSelection.needs).toEqual(['_me_prov', '_me_hoisted', '_me_sub']);
        expect(PATCHES.allSubtitles.needs).toEqual(['curl_exe', 'agent', 'refr', 'origin', 'download_dir', '_name', 'sub_link']);
        expect(PATCHES.debugReferer.needs).toEqual(['links', 'video_link', 'audio_link', 'sub_link', 'refr', 'origin', 'hls', '_me_url']);
        expect(PATCHES.menuIds.needs).toEqual(['menu']);
        expect(PATCHES.singleResult.needs).toEqual(['nth']);
        expect(PATCHES.searchPages.needs).toEqual(['miruro_curl', 'miruro_base']);
    });

    it('makes each change with its own function, which gives null for a script it does not fit', () => {
        PATCH_NAMES.forEach((name) => {
            expect(PATCHES[name].apply('a different script')).toBeNull();
        });
        expect(PATCHES.subtitleSelection.apply(SUBTITLES)).toContain('pullwave_pick_subtitle "$_pw_prov_subs"');
        expect(PATCHES.allSubtitles.apply(ALL_SUBTITLES)).toContain('pullwave_save_subtitles "$download_dir/$_name" "$sub_link"');
        expect(PATCHES.debugReferer.apply(DEBUG)).toContain(PATCHED_DEBUG);
        expect(PATCHES.menuIds.apply(MENU)).toContain('cut -f 1,2,3');
        expect(PATCHES.singleResult.apply(SINGLE_RESULT)).toContain('[ "$1" != "Select anime: " ]');
        expect(PATCHES.searchPages.apply(SEARCH_PART)).toContain('miruro_search_fetch()');
    });
});

describe('patchAniCli', () => {
    it('applies both changes when both fit', () => {
        const patched = patchAniCli(`${SELECTION_PART}\n${DEBUG_PART}`) as string;
        expect(patched).toContain('pullwave_pick_subtitle "$_pw_prov_subs"');
        expect(patched).toContain(PATCHED_DEBUG);
    });

    it('makes the debug output print the master when the audio is a track of its own, with the referer, origin and every subtitle', () => {
        const patched = patchAniCli(DEBUG) as string;
        expect(patched).toContain(PATCHED_DEBUG);
        expect(patched).toContain('"${pullwave_all_subs:-}"');
    });

    it('applies the one that fits when the other does not', () => {
        expect(patchAniCli(SUBTITLES)).toContain('pullwave_pick_subtitle "$_pw_prov_subs"');
        expect(patchAniCli(SUBTITLES)).not.toContain('Referer:');
        expect(patchAniCli(DEBUG)).toContain('Referer:\\n%s\\nOrigin:\\n%s\\n');
        expect(patchAniCli(DEBUG)).not.toContain('pullwave_pick_subtitle');
    });

    it('saves all the subtitles together with the one ani-cli picked, and removes mov_text muxing in 5.2.1', () => {
        const patched = patchAniCli(`${SELECTION_PART}\n${ALL_SUBTITLES_PART}`) as string;
        expect(patched).toContain('    pullwave_save_subtitles "$download_dir/$_name" "$sub_link"\n');
        expect(patched).not.toContain(SUBTITLE_SAVE_LINE);
        expect(patched).toContain('pullwave_all_subs=');
        expect(patched).toContain('pullwave_pick_subtitle "$_pw_prov_subs"');

        const v521 = `${SELECTION_PART}\ndownload() {\n${EMBED_SUBTITLE_LINE_V521}\n    [ -f "$_vtt" ] && mv "$_vtt" "$download_dir/$_name.vtt"\n}`;
        const patched521 = patchAniCli(v521) as string;
        expect(patched521).not.toContain('mov_text');
        expect(patched521).toContain('pullwave_save_subtitles "$download_dir/$_name" "$sub_link"');
        expect(patched521).toContain('[ -f "$_vtt" ] && mv "$_vtt" "$download_dir/$_name.vtt"');
    });

    it('also fixes the order of the servers where that fits, without needing it', () => {
        expect(patchAniCli(SORT_PARTS)).toContain('pullwave_sort_links() {');
        expect(PATCH_NAMES).not.toContain('serverOrder');
    });

    it('gives null when nothing fits', () => {
        expect(patchAniCli('a different script')).toBeNull();
        expect(patchAniCli('')).toBeNull();
    });
});

describe.skipIf(!existsSync(BUSYBOX_PATH))('the debug output, run by the shell', () => {
    function runDebug(audioLink: string): string {
        const script = [
            'links="1080p Vid >https://cdn.example/1080/index.m3u8|https://site.example/|https://site.example|1|https://cdn.example/aud/a0/index.m3u8|https://cdn.example/en.vtt"',
            'video_link="https://cdn.example/1080/index.m3u8"',
            `audio_link="${audioLink}"`,
            'sub_link="https://cdn.example/en.vtt"',
            'refr="https://site.example/"',
            'origin="https://site.example"',
            'master_link="https://cdn.example/master.m3u8"',
            'pullwave_all_subs=\'{"src":"https://cdn.example/en.vtt","label":"English"}\'',
            'case debug in',
            `        ${PATCHED_DEBUG}`,
            'esac'
        ].join('\n');
        return runBusybox(script);
    }

    it('prints the master as the selected link when the source gives the audio as a track of its own', () => {
        expect(runDebug('https://cdn.example/aud/a0/index.m3u8')).toBe(
            [
                'All links:',
                '1080p Vid >https://cdn.example/1080/index.m3u8|https://site.example/|https://site.example|1|https://cdn.example/aud/a0/index.m3u8|https://cdn.example/en.vtt',
                'Selected link:',
                'https://cdn.example/master.m3u8',
                'Audio:',
                'https://cdn.example/aud/a0/index.m3u8',
                'Subtitles:',
                'https://cdn.example/en.vtt',
                'Referer:',
                'https://site.example/',
                'Origin:',
                'https://site.example',
                'Format:',
                'hls',
                'Subtitle list:',
                '{"src":"https://cdn.example/en.vtt","label":"English"}',
                ''
            ].join('\n')
        );
    });

    it('prints the selected picture as it is when the audio comes with it', () => {
        const output = runDebug('');
        expect(output).toContain('Selected link:\nhttps://cdn.example/1080/index.m3u8\nAudio:\n\nSubtitles:');
        expect(output).not.toContain('master.m3u8');
    });
});

describe('patchReport', () => {
    it('says which of the changes fit a script', () => {
        expect(patchReport(`${SELECTION_PART}\n${ALL_SUBTITLES_PART}\n${DEBUG_PART}`)).toEqual(only('subtitleSelection', 'allSubtitles', 'debugReferer'));
    });

    it('says the choice of the subtitle language does not fit when that line changed, and the others still do', () => {
        const changed = SELECTION_PART.replace('language:"en', 'lang:"en');
        expect(changed).not.toBe(SELECTION_PART);
        expect(patchReport(`${changed}\n${ALL_SUBTITLES_PART}\n${DEBUG_PART}`)).toEqual(only('allSubtitles', 'debugReferer'));
    });

    it('says the saving of every subtitle does not fit without its lines or without the function it hooks into', () => {
        expect(patchReport(`${SELECTION_PART}\n${DEBUG_PART}`)).toEqual(only('subtitleSelection', 'debugReferer'));
        expect(patchReport(`${SELECTION_PART}\n${ALL_SUBTITLES_PART.replace(SUBTITLE_SAVE_LINE, '    true')}`)).toEqual(only('subtitleSelection'));
    });

    it('says the address of the stream does not fit when its line changed', () => {
        expect(patchReport(`${SELECTION_PART}\n${ALL_SUBTITLES_PART}\n${DEBUG_PART.replace('Subtitles:', 'Subs:')}`)).toEqual(only('subtitleSelection', 'allSubtitles'));
        expect(patchReport(DEBUG_PART)).toEqual(NONE);
    });

    it('says none of them fit a script it knows nothing about, even an empty one', () => {
        expect(patchReport('a different script')).toEqual(NONE);
        expect(patchReport('')).toEqual(NONE);
    });

    it('agrees with what patchAniCli does: it gives null exactly when none fit', () => {
        ['', SUBTITLES, ALL_SUBTITLES, DEBUG, MENU, SINGLE_RESULT, SEARCH_PART, `${SELECTION_PART}\n${DEBUG_PART}`].forEach((script) => {
            const report = patchReport(script);
            expect(patchAniCli(script) === null).toBe(
                Object.values(report).every((fits) => {
                    return !fits;
                })
            );
        });
    });
});

describe('the id of the source in the lists of the menu', () => {
    it('lets the id through, between the number and the title, when that part of the script fits', () => {
        const patched = patchAniCli(MENU) as string;
        expect(patched).toContain(`cut -f 1,2,3,4 | sed -E 's/^([^\\t]*\\t[^\\t]*\\t[^\\t]*)\\t([^\\t])/\\1 pwalso:\\2/; s/^([^\\t]*)\\t([^\\t]*)\\t/\\1 pwid:\\2 /' | tr '\\t' ' ' | menu "$_prompt"`);
        expect(patched).not.toContain('cut -f 1,3');
        expect(patchReport(MENU)).toEqual(only('menuIds'));
    });

    it('is applied with the others, each on its own', () => {
        const patched = patchAniCli(`${SELECTION_PART}\n${DEBUG_PART}\n${MENU}`) as string;
        expect(patched).toContain('pullwave_pick_subtitle "$_pw_prov_subs"');
        expect(patched).toContain('Referer:\\n%s\\nOrigin:\\n%s\\n');
        expect(patched).toContain('cut -f 1,2,3');
    });

    it('does not fit a script whose line changed', () => {
        expect(patchReport(MENU.replace('cut -f 1,3', 'cut -f 1,4')).menuIds).toBe(false);
        expect(patchAniCli(MENU.replace('cut -f 1,3', 'cut -f 1,4'))).toBeNull();
    });

    it.skipIf(!existsSync(BUSYBOX_PATH))('gives every line of the list with its id marked, also the last one that has no new line after it', () => {
        const patched = patchAniCli(MENU) as string;
        const pipeline = /\| (cut -f 1,2,3,4 \| sed -E '[^']*' \| tr '\\t' ' ')/.exec(patched)?.[1] as string;
        const list = '1\\t18897:abc123:18897\\tNisekoi: False Love\\n2\\t20876:def456:28979\\tNisekoi: False Love\\n3\\t21:xyz789:21\\tOne Piece\\tWan Pisu';
        const output = runBusybox(`printf '${list}' | ${pipeline}`);
        expect(output).toBe('1 pwid:18897:abc123:18897 Nisekoi: False Love\n2 pwid:20876:def456:28979 Nisekoi: False Love\n3 pwid:21:xyz789:21 One Piece pwalso:Wan Pisu\n');
    });

    it.skipIf(!existsSync(BUSYBOX_PATH))('leaves a list that has a single column, like the episodes, as it is', () => {
        const pipeline = /\| (cut -f 1,2,3,4 \| sed -E '[^']*' \| tr '\\t' ' ')/.exec(patchAniCli(MENU) as string)?.[1] as string;
        expect(runBusybox(`printf '1\\n2\\n3' | ${pipeline}`)).toBe('1\n2\n3\n');
    });
});

describe('the lone result shown in the menu', () => {
    const SHOWN = '[ "$_line_count" -eq 1 ] && [ "$1" != "Select anime: " ] && printf "%s" "$_stdin" | cut -f 2,3 && return 0';

    it('stops the shortcut of a single line only for the list of the anime, when that part of the script fits', () => {
        const patched = patchAniCli(SINGLE_RESULT) as string;
        expect(patched).toContain(SHOWN);
        expect(patched).not.toBe(SINGLE_RESULT);
        expect(patchReport(SINGLE_RESULT)).toEqual(only('singleResult'));
    });

    it('is applied with the others, each on its own', () => {
        const patched = patchAniCli(`${SELECTION_PART}\n${DEBUG_PART}\n${MENU}\n${SINGLE_RESULT}`) as string;
        expect(patched).toContain('pullwave_pick_subtitle "$_pw_prov_subs"');
        expect(patched).toContain('Referer:\\n%s\\nOrigin:\\n%s\\n');
        expect(patched).toContain('cut -f 1,2,3');
        expect(patched).toContain(SHOWN);
    });

    it('does not fit a script whose line changed', () => {
        const changed = SINGLE_RESULT.replace('-eq 1', '-le 1');
        expect(patchReport(changed).singleResult).toBe(false);
        expect(patchAniCli(changed)).toBeNull();
    });
});

describe.skipIf(!existsSync(ANI_CLI_PATH))('the script of ani-cli the app pins', () => {
    const bundled = ANI_CLI_PATH;

    it('fits every change of the app', () => {
        expect(patchReport(readFileSync(bundled, 'utf-8'))).toEqual({ subtitleSelection: true, allSubtitles: true, debugReferer: true, menuIds: true, singleResult: true, searchPages: true });
    });

    it.skipIf(!existsSync(BUSYBOX_PATH))('stays a script the shell accepts once it is changed', () => {
        const patched = patchAniCli(readFileSync(bundled, 'utf-8')) as string;
        const file = join(makeTempDir(), 'ani-cli');
        writeFileSync(file, patched);
        expect(() => {
            execFileSync(BUSYBOX_PATH, ['sh', '-n', toShellPath(file)], { env: busyboxEnv([]) });
        }).not.toThrow();
    });

    describe.skipIf(!existsSync(BUSYBOX_PATH))('in its function nth', () => {
        function runNth(prompt: string, list: string): string {
            const patched = patchAniCli(readFileSync(bundled, 'utf-8')) as string;
            const start = patched.indexOf('nth() {');
            const nth = patched.slice(start, patched.indexOf('\n}\n', start) + 3);
            const script = `menu() { printf 'MENU:%s\\n' "$1" >&2; cat >&2; return 1; }\n${nth}\nprintf '${list}' | nth '${prompt}' 2>&1 || true`;
            return runBusybox(script);
        }

        it('hands a single anime to the menu, so its title is told', () => {
            expect(runNth('Select anime: ', '1\\t18897:abc:18897\\tNisekoi: False Love')).toBe('MENU:Select anime: \n1 pwid:18897:abc:18897 Nisekoi: False Love\n');
        });

        it('still hands several anime to the menu', () => {
            expect(runNth('Select anime: ', '1\\ta\\tOne\\n2\\tb\\tTwo')).toBe('MENU:Select anime: \n1 pwid:a One\n2 pwid:b Two\n');
        });

        it('still picks a single episode by itself, without the menu', () => {
            expect(runNth('Select episode: ', '1\\tep-1-id\\tEpisode 1')).toBe('ep-1-id\tEpisode 1\n');
        });
    });
});
