import { execFile, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { promisify } from 'node:util';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ANIME_SUBTITLE_LANGUAGES, ANIME_SUBTITLE_SETTINGS } from '@shared/anime';
import {
    ALL_SUBTITLES_NEEDS,
    patchAllSubtitles,
    patchSubtitleSelection,
    SAVE_SUBTITLES_FUNCTION,
    SUBTITLE_LABELS_VARIABLE,
    SUBTITLE_PICK_FUNCTION,
    SUBTITLE_SELECTION_NEEDS,
    subtitleLabels
} from '@main/services/aniSubtitles';
import {
    ALL_SUBTITLES_PART,
    EMBED_SUBTITLE_LINE_V521,
    LINK_PRINT_LINES,
    READ_FIELDS_LINES,
    SELECTION_LINES,
    SUBTITLE_SAVE_LINE
} from '../../helpers/aniCliScripts';
import { ANI_CLI_PATH, BUSYBOX_PATH, busyboxEnv, CURL_PATH, prepareBusyboxTools, toShellPath } from '../../helpers/busybox';
import { cleanTempDirs, makeTempDir } from '../../helpers/tempDir';

const BUSYBOX = BUSYBOX_PATH;
const REAL_SCRIPT = ANI_CLI_PATH;
const HAS_TOOLS = existsSync(BUSYBOX) && existsSync(REAL_SCRIPT);

afterEach(() => {
    cleanTempDirs();
});

describe('constants', () => {
    it('lists the subtitle settings', () => {
        expect(ANIME_SUBTITLE_LANGUAGES).toEqual(['English', 'Portuguese', 'Spanish', 'French', 'German', 'Italian', 'Russian']);
        expect(ANIME_SUBTITLE_SETTINGS).toEqual(['auto', 'default', 'English', 'Portuguese', 'Spanish', 'French', 'German', 'Italian', 'Russian']);
        expect(SUBTITLE_LABELS_VARIABLE).toBe('PULLWAVE_SUB_LABELS');
    });
});

describe('subtitleLabels', () => {
    it('leaves ani-cli alone for "default"', () => {
        expect(subtitleLabels('default', 'pt')).toEqual([]);
    });

    it.each([
        ['en', ['English']],
        ['pt', ['Portuguese', 'English']],
        ['es', ['Spanish', 'English']],
        ['zh', ['English']],
        ['ja', ['English']]
    ] as const)('follows the language of the app (%s) for "auto"', (language, labels) => {
        expect(subtitleLabels('auto', language)).toEqual(labels);
    });

    it.each(ANIME_SUBTITLE_LANGUAGES)('takes just %s when it is chosen', (language) => {
        expect(subtitleLabels(language, 'pt')).toEqual([language]);
    });
});

describe('patchSubtitleSelection', () => {
    const original = ['something before', '', 'miruro_media() {', '    _x=1', SELECTION_LINES, '    links=2', '}'].join('\n');

    it('swaps the selection for the functions and defines them before miruro_media', () => {
        const patched = patchSubtitleSelection(original) as string;
        expect(patched).toContain('pullwave_extract_subtitles "$_me_prov" "$_me_hoisted"');
        expect(patched).toContain('pullwave_pick_subtitle "$_pw_prov_subs"');
        expect(patched.indexOf('pullwave_extract_subtitles() {')).toBeLessThan(patched.indexOf('miruro_media() {'));
        expect(patched).toContain(SUBTITLE_PICK_FUNCTION);
        expect(patched.startsWith('something before\n')).toBe(true);
        expect(patched.endsWith('    links=2\n}')).toBe(true);
    });

    it('gives null when the selection is not the one it knows', () => {
        expect(patchSubtitleSelection(original.replace('default:true', 'default:false'))).toBeNull();
        expect(patchSubtitleSelection('nothing here')).toBeNull();
    });

    it('gives null when the function it goes before is missing', () => {
        expect(patchSubtitleSelection(original.replace('miruro_media() {', 'other_name() {'))).toBeNull();
    });

    describe.skipIf(!HAS_TOOLS)('with the ani-cli that ships with the app', () => {
        it('patches it and the result is still valid shell', () => {
            const patched = patchSubtitleSelection(readFileSync(REAL_SCRIPT, 'utf-8')) as string;
            expect(patched).not.toBeNull();
            const file = join(makeTempDir(), 'ani-cli');
            writeFileSync(file, patched);
            execFileSync(BUSYBOX, ['sh', '-n', file]);
        });
    });

    describe.skipIf(!HAS_TOOLS)('the functions, run by the shell that ships with the app', () => {
        const inlineProv = `{provider:"hop",subtitles:[{language:"jpn",label:"Japanese",file:"https://s/ja.vtt",format:"vtt",default:true},{language:"eng",label:"English",file:"https://s/en.vtt",format:"vtt",default:false},{language:"fre",label:"French",file:"https://s/fr.vtt",format:"vtt",default:false},{language:"por",label:"Portuguese (Brazil)",file:"https://s/pt.vtt",format:"vtt",default:false},{language:"spa",label:"Spanish",file:"https://s/es.vtt",format:"vtt",default:false}]}`;
        const hoistedProv = '{provider:"bee",subtitles:d,servers:[]}';
        const hoistedChunk =
            'd[0]={language:"en",label:"English",file:"https://s/hoisted-en.vtt",format:"vtt",default:true};d[1]={language:"po",label:"Portuguese",file:"https://s/hoisted-pt.vtt",format:"vtt",default:false};';
        const noDefaultNonEnglish = '{provider:"hop",subtitles:[{language:"fre",label:"French",file:"https://s/fr.vtt",format:"vtt",default:false}]}';

        function toolsDirectory(): string {
            const directory = join(makeTempDir(), 'tools');
            mkdirSync(directory);
            if (process.platform !== 'win32') {
                ['sed', 'grep', 'head'].forEach((name) => {
                    symlinkSync(BUSYBOX, join(directory, name));
                });
            }
            return directory;
        }

        function pick(prov: string, labels: string, hoisted = ''): string {
            const directory = makeTempDir();
            const file = join(directory, 'pick.sh');
            writeFileSync(file, `${SUBTITLE_PICK_FUNCTION}\n_subs="$(pullwave_extract_subtitles "$PROV" "$HOISTED")"\npullwave_pick_subtitle "$_subs"\n`);
            return execFileSync(BUSYBOX, ['sh', file], {
                env: {
                    PROV: prov,
                    HOISTED: hoisted,
                    [SUBTITLE_LABELS_VARIABLE]: labels,
                    PATH: toolsDirectory(),
                    ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {})
                },
                encoding: 'utf-8'
            });
        }

        it('takes the first language that exists, in the order given', () => {
            expect(pick(inlineProv, 'Portuguese|English')).toBe('https://s/pt.vtt');
            expect(pick(inlineProv, 'Russian|Spanish|English')).toBe('https://s/es.vtt');
        });

        const offering = (...subtitles: string[]): string => {
            return `{provider:"hop",subtitles:[${subtitles
                .map((subtitle, position) => {
                    return `{${subtitle},file:"https://s/${String(position + 1)}.vtt",default:false}`;
                })
                .join(',')}]}`;
        };

        it.each([
            ['its own name', 'Portuguese|English', ['label:"English"', 'label:"Português (Brasil)"'], 2],
            ['a code with its country', 'Portuguese|English', ['language:"en-US"', 'language:"pt-BR"'], 2],
            ['a code of three letters', 'Portuguese|English', ['language:"eng"', 'language:"por"'], 2],
            ['the one of Brazil before the one of Portugal', 'Portuguese', ['label:"Portuguese (Portugal)"', 'label:"Portuguese (Brazil)"'], 2],
            ['the code of Brazil before the one of Portugal', 'Portuguese', ['language:"pt-PT"', 'language:"pt-BR"'], 2],
            ['Spanish by its own name', 'Spanish', ['label:"English"', 'label:"Español"'], 2],
            ['French by its own name', 'French', ['label:"English"', 'label:"Français"'], 2],
            ['German by its own name', 'German', ['label:"English"', 'label:"Deutsch"'], 2],
            ['Italian by its code', 'Italian', ['language:"en"', 'language:"it"'], 2],
            ['Russian by its own name', 'Russian', ['label:"English"', 'label:"Русский"'], 2],
            ['no code inside another word', 'Italian|English', ['label:"Title signs"', 'label:"English"'], 2]
        ])('knows a language by %s', (_case, labels, subtitles, expected) => {
            expect(pick(offering(...subtitles), labels)).toBe(`https://s/${String(expected)}.vtt`);
        });

        it.each([
            ['the first of the list', '{label:"Portuguese - Brazilian (Forced)",file:"https://s/forced.vtt",default:false},{label:"Portuguese - Brazilian",file:"https://s/full.vtt",default:false}', 'Portuguese'],
            ['the default of the source', '{label:"Portuguese - Brazilian",file:"https://s/full.vtt",default:false},{label:"Portuguese - Brazilian (Forced)",file:"https://s/forced.vtt",default:true}', 'Portuguese'],
            ['the only one of Brazil', '{label:"Portuguese (Brazil) (Forced)",file:"https://s/forced.vtt",default:true},{label:"Portuguese (Portugal)",file:"https://s/full.vtt",default:false}', 'Portuguese'],
            ['one with only the signs and songs', '{label:"English (Signs & Songs)",file:"https://s/signs.vtt",default:true},{label:"English",file:"https://s/full.vtt",default:false}', 'English'],
            ['the English taken when the language is missing', '{label:"English (Forced)",file:"https://s/forced.vtt",default:true},{label:"English",file:"https://s/full.vtt",default:false}', 'Portuguese']
        ])('takes the full subtitle instead of the partial one that is %s', (_case, subtitles, labels) => {
            expect(pick(`{provider:"hop",subtitles:[${subtitles}]}`, labels)).toBe('https://s/full.vtt');
        });

        it('takes the partial subtitle of the language when there is no full one in it', () => {
            const onlyForced = '{provider:"hop",subtitles:[{label:"English",file:"https://s/en.vtt",default:true},{label:"Portuguese (Brazil) (Forced)",file:"https://s/forced.vtt",default:false}]}';
            expect(pick(onlyForced, 'Portuguese|English')).toBe('https://s/forced.vtt');
        });

        it('ignores the case of the language', () => {
            expect(pick(inlineProv, 'portuguese')).toBe('https://s/pt.vtt');
        });

        it('prefers English over a non-English track marked default when no preferred language matches', () => {
            expect(pick(inlineProv, 'Russian')).toBe('https://s/en.vtt');
            expect(pick(inlineProv, '')).toBe('https://s/en.vtt');
        });

        it('extracts subtitles from hoisted arrays too', () => {
            expect(pick(hoistedProv, 'Portuguese|English', hoistedChunk)).toBe('https://s/hoisted-pt.vtt');
            expect(pick(hoistedProv, '', hoistedChunk)).toBe('https://s/hoisted-en.vtt');
        });

        it('gives nothing when no language matches, there is no English track, and none is default', () => {
            expect(pick(noDefaultNonEnglish, 'Russian')).toBe('');
            expect(pick(noDefaultNonEnglish, '')).toBe('');
        });

        it('gives nothing for a source without subtitles', () => {
            expect(pick('{provider:"sun",subtitles:[]}', 'English')).toBe('');
        });

        it('handles bracketed subtitle labels and trailing arrays without truncating the subtitle list', () => {
            const bracketed =
                '{provider:"hop",subtitles:[{language:"eng",label:"English [CC]",file:"https://s/en-cc.vtt",format:"vtt"},{language:"eng",label:"English (Signs & Songs [choom])",file:"https://s/en-signs.vtt",format:"vtt"},{language:"por",label:"Portuguese (Brazil)",file:"https://s/pt.vtt",format:"vtt",default:true}],tracks:[{kind:"thumbnails"}]}';
            expect(pick(bracketed, 'Portuguese')).toBe('https://s/pt.vtt');
            expect(pick(bracketed, 'Signs')).toBe('https://s/en-signs.vtt');
            expect(pick(bracketed, 'English')).toBe('https://s/en-cc.vtt');
        });

        it('anchors hoisted array variables and splits comma-separated hoisted objects cleanly', () => {
            const prov = '{provider:"bee",subtitles:a,servers:[]}';
            const hoisted =
                'ba[0]={language:"en",label:"Wrong English",file:"https://s/wrong.vtt",default:true};a[0]={language:"en-US",file:"https://s/en-us.vtt",default:false},a[1]={language:"pt",label:"Portuguese",file:"https://s/pt.vtt",default:true}';
            expect(pick(prov, 'Portuguese', hoisted)).toBe('https://s/pt.vtt');
            expect(pick(prov, '', hoisted)).toBe('https://s/en-us.vtt');
        });

        it('matches ISO English language codes when label is absent', () => {
            const isoOnly =
                '{provider:"sun",subtitles:[{language:"pt",file:"https://s/pt.vtt",default:false},{language:"en",file:"https://s/en.vtt",default:false}]}';
            const engOnly =
                '{provider:"sun",subtitles:[{language:"fr",file:"https://s/fr.vtt",default:false},{language:"eng",file:"https://s/eng.vtt",default:false}]}';
            expect(pick(isoOnly, '')).toBe('https://s/en.vtt');
            expect(pick(engOnly, '')).toBe('https://s/eng.vtt');
        });
    });
});

describe('patchAllSubtitles', () => {
    const original = ['something before', '', 'miruro_media() {', LINK_PRINT_LINES, '}', 'select_quality() {', READ_FIELDS_LINES, '}', ALL_SUBTITLES_PART].join('\n');

    it('keeps the encoded subtitle list per link, decodes it in select_quality, and saves all subtitles in download', () => {
        const patched = patchAllSubtitles(original) as string;
        expect(patched).toContain('"${_pw_subs_b64:-}" "$_me_sub"');
        expect(patched).toContain('pullwave_all_subs="$(pullwave_decode_subs "${_pw_subs_b64:-}")"');
        expect(patched).toContain('    pullwave_save_subtitles "$download_dir/$_name" "$sub_link"\n');
        expect(patched).not.toContain(SUBTITLE_SAVE_LINE);
        expect(patched.indexOf('pullwave_save_subtitles() {')).toBeLessThan(patched.indexOf('miruro_media() {'));
        expect(patched).toContain(SAVE_SUBTITLES_FUNCTION);
        expect(patched.startsWith('something before\n')).toBe(true);
    });

    it('replaces the 5.2.1 mov_text embedding step so subtitles stay separate in .vtt files', () => {
        const v521 = [
            'miruro_media() {',
            LINK_PRINT_LINES,
            '}',
            'select_quality() {',
            READ_FIELDS_LINES,
            '}',
            'download() {',
            EMBED_SUBTITLE_LINE_V521,
            '    [ -f "$_vtt" ] && mv "$_vtt" "$download_dir/$_name.vtt"',
            '}'
        ].join('\n');
        const patched = patchAllSubtitles(v521) as string;
        expect(patched).not.toContain('mov_text');
        expect(patched).toContain('    pullwave_save_subtitles "$download_dir/$_name" "$sub_link"\n    [ -f "$_vtt" ] && mv "$_vtt" "$download_dir/$_name.vtt"');
    });

    it('says what its code reads from the script', () => {
        expect(ALL_SUBTITLES_NEEDS).toEqual(['curl_exe', 'agent', 'refr', 'origin', 'download_dir', '_name', 'sub_link']);
        expect(SUBTITLE_SELECTION_NEEDS).toEqual(['_me_prov', '_me_hoisted', '_me_sub']);
    });

    it('gives null when a place it changes is not the one it knows', () => {
        expect(patchAllSubtitles(original.replace(LINK_PRINT_LINES, '    true'))).toBeNull();
        expect(patchAllSubtitles(original.replace(READ_FIELDS_LINES, '    true'))).toBeNull();
        expect(patchAllSubtitles(original.replace(SUBTITLE_SAVE_LINE, '    true'))).toBeNull();
        expect(patchAllSubtitles(original.replace('miruro_media() {', 'other_name() {'))).toBeNull();
        expect(patchAllSubtitles(`${original}\n    ffmpeg -i in.mp4 -c:s mov_text out.mp4\n`)).toBeNull();
        expect(patchAllSubtitles('nothing here')).toBeNull();
    });

    describe.skipIf(!HAS_TOOLS)('with the ani-cli that ships with the app', () => {
        it('patches it and the result is still valid shell', () => {
            const patched = patchAllSubtitles(readFileSync(REAL_SCRIPT, 'utf-8')) as string;
            expect(patched).not.toBeNull();
            const file = join(makeTempDir(), 'ani-cli');
            writeFileSync(file, patched);
            execFileSync(BUSYBOX, ['sh', '-n', file]);
        });
    });

    describe.skipIf(!HAS_TOOLS)('the function, run by the shell that ships with the app', () => {
        const subs = [
            '{"label":"English","src":"https://s/en.vtt","default":true}',
            '{"label":"Japanese","src":"https://s/ja.vtt","default":false}',
            '{"label":"Portuguese (- Portuguese(Brazil))","src":"https://s/pt.vtt","default":false}',
            '{"label":"No source","default":false}'
        ].join('\n');

        function save(source: string, chosen = ''): { target: string; printed: string[]; list: string | null } {
            const directory = makeTempDir();
            const tools = join(directory, 'tools');
            mkdirSync(tools);
            if (process.platform !== 'win32') {
                ['sed', 'base64', 'tr'].forEach((name) => {
                    symlinkSync(BUSYBOX, join(tools, name));
                });
            }
            const file = join(directory, 'save.sh');
            const target = join(directory, 'Naruto Episode 1').replaceAll('\\', '/');
            writeFileSync(
                file,
                [
                    SAVE_SUBTITLES_FUNCTION,
                    'curl_exe=echo',
                    'agent=ua',
                    'refr=https://ref.example/',
                    'origin=https://ref.example',
                    'b64="$(printf "%s" "$SUBS" | base64 | tr -d \'\\r\\n\')"',
                    'pullwave_all_subs="$(pullwave_decode_subs "$b64")"',
                    `pullwave_save_subtitles "${target}" "${chosen}"`,
                    'echo "rc=$?"'
                ].join('\n')
            );
            const output = execFileSync(BUSYBOX, ['sh', file], {
                env: { SUBS: source, PATH: tools, ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) },
                encoding: 'utf-8'
            });
            const list = `${target}.subtitles.tsv`;
            return { target, printed: output.trim().split('\n'), list: existsSync(list) ? readFileSync(list, 'utf-8') : null };
        }

        const FLAGS = '-gfsSL -Z --parallel-immediate --parallel-max 16 --remove-on-error --max-filesize 5242880 --max-time 10 --retry 3 --retry-delay 1 --retry-all-errors --retry-max-time 10 -A ua -e https://ref.example/ -H Origin: https://ref.example';

        it('asks at once for the chosen subtitle and every one that has a source, numbered, with a list of what each one is, and succeeds', () => {
            const { target, printed, list } = save(subs, 'https://s/pt.vtt');
            expect(printed).toEqual([
                `${FLAGS} -o ${target}.vtt https://s/pt.vtt -o ${target}.subtitle-1.vtt https://s/en.vtt -o ${target}.subtitle-2.vtt https://s/ja.vtt -o ${target}.subtitle-3.vtt https://s/pt.vtt`,
                'rc=0'
            ]);
            expect(list).toBe('1\tEnglish\n2\tJapanese\n3\tPortuguese (- Portuguese(Brazil))\n');
        });

        it('leaves the chosen one out when there is none, and keeps any alphabet in the list', () => {
            const { target, printed, list } = save('{"label":"中文（繁体）","src":"https://s/zh.vtt"}');
            expect(printed).toEqual([`${FLAGS} -o ${target}.subtitle-1.vtt https://s/zh.vtt`, 'rc=0']);
            expect(list).toBe('1\t中文（繁体）\n');
        });

        it.skipIf(!existsSync(CURL_PATH))('gets what failed the first time, and leaves nothing of what broke halfway, with the curl of the app', async () => {
            const directory = makeTempDir();
            prepareBusyboxTools(directory, ['sed', 'base64', 'tr']);
            const asked: Record<string, number> = {};
            const server = createServer((request, response) => {
                const name = String(request.url);
                asked[name] = (asked[name] ?? 0) + 1;
                if (name === '/cut[1].vtt') {
                    response.writeHead(200, { 'Content-Length': '1000' });
                    response.write('WEBVTT half', () => {
                        response.destroy();
                    });
                    return;
                }
                response.writeHead(asked[name] === 1 ? 503 : 200);
                response.end(asked[name] === 1 ? 'busy' : 'WEBVTT');
            });
            await new Promise<void>((resolve) => {
                server.listen(0, '127.0.0.1', resolve);
            });
            const origin = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
            const file = join(directory, 'save.sh');
            const list = `{"label":"English","src":"${origin}/en.vtt"}\n{"label":"Cut","src":"${origin}/cut[1].vtt"}`;
            writeFileSync(file, [SAVE_SUBTITLES_FUNCTION, `curl_exe="${toShellPath(CURL_PATH)}"`, `pullwave_all_subs='${list}'`, `pullwave_save_subtitles "${toShellPath(directory)}/Episode 1" ""`].join('\n'));
            try {
                await promisify(execFile)(BUSYBOX, ['sh', toShellPath(file)], { env: busyboxEnv([directory]) });
            } finally {
                server.close();
            }
            expect(asked).toEqual({ '/en.vtt': 2, '/cut[1].vtt': 4 });
            expect(readFileSync(join(directory, 'Episode 1.subtitle-1.vtt'), 'utf-8')).toBe('WEBVTT');
            expect(existsSync(join(directory, 'Episode 1.subtitle-2.vtt'))).toBe(false);
        });

        it('saves nothing for a source without subtitles', () => {
            expect(save('')).toMatchObject({ printed: ['rc=0'], list: null });
        });
    });
});
