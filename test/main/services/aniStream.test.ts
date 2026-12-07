import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { buildStreamArgs, DEBUG_REFERER_NEEDS, parseStreamOutput, parseSubtitleList, patchDebugReferer } from '@main/services/aniStream';
import { DEBUG_PART, HLS_LINE, VIDEO_LINK_LINE } from '../../helpers/aniCliScripts';
import { BUSYBOX_PATH, busyboxEnv, prepareBusyboxTools } from '../../helpers/busybox';
import { cleanTempDirs, makeTempDir } from '../../helpers/tempDir';

afterEach(() => {
    cleanTempDirs();
});

const ORIGINAL = [
    'miruro_media() {',
    HLS_LINE,
    '}',
    'select_quality() {',
    VIDEO_LINK_LINE,
    '}',
    'case "$player_function" in',
    DEBUG_PART,
    '        android_mpv) android_mpv ;;',
    'esac'
].join('\n');

const PATCHED_BRANCH = [
    '        debug)',
    '            [ -n "$audio_link" ] && [ -n "$master_link" ] && video_link="$master_link"',
    '            _pw_format=hls',
    '            [ "$hls" = 0 ] && _pw_format=file',
    '            printf "All links:\\n%s\\nSelected link:\\n%s\\nAudio:\\n%s\\nSubtitles:\\n%s\\nReferer:\\n%s\\nOrigin:\\n%s\\nFormat:\\n%s\\nSubtitle list:\\n%s\\n" "$links" "$video_link" "$audio_link" "$sub_link" "$refr" "$origin" "$_pw_format" "${pullwave_all_subs:-}"',
    '            ;;'
].join('\n');

describe('patchDebugReferer', () => {
    it('carries the master playlist through hls and adds referer, origin, and subtitle list to debug output', () => {
        const patched = patchDebugReferer(ORIGINAL) as string;
        expect(patched).toContain('_me_hls="1\t$_me_url"');
        expect(patched).toContain('master_link="${hls#*"$_pw_tab"}"');
        expect(patched).toContain(PATCHED_BRANCH);
    });

    it('gives null for a script it does not know', () => {
        expect(patchDebugReferer('nothing here')).toBeNull();
        expect(patchDebugReferer(ORIGINAL.replace('Subtitles', 'Subs'))).toBeNull();
        expect(patchDebugReferer(ORIGINAL.replace(HLS_LINE, ''))).toBeNull();
        expect(patchDebugReferer(ORIGINAL.replace(VIDEO_LINK_LINE, ''))).toBeNull();
    });

    it('gives null for the debug output of ani-cli before it printed the audio track (5.1.4)', () => {
        expect(patchDebugReferer('        debug) printf "All links:\\n%s\\nSelected link:\\n%s\\nSubtitles:\\n%s\\n" "$links" "$video_link" "$sub_link" ;;')).toBeNull();
    });

    it('says what its code reads from the script', () => {
        expect(DEBUG_REFERER_NEEDS).toEqual(['links', 'video_link', 'audio_link', 'sub_link', 'refr', 'origin', 'hls', '_me_url']);
    });
});

describe('buildStreamArgs', () => {
    it('picks the anime and the episode, always in the best quality, without downloading', () => {
        expect(buildStreamArgs('cyberpunk edgerunners', 2, '5')).toEqual(['-S', '2', '-e', '5', '-q', 'best', 'cyberpunk edgerunners']);
    });

    it('cleans the query', () => {
        expect(buildStreamArgs('-d naruto &', 1, '1')).toEqual(['-S', '1', '-e', '1', '-q', 'best', 'd naruto']);
    });
});

describe('parseStreamOutput', () => {
    const LINK = 'https://hls.example.top/v/abc/1080/index.m3u8';

    it('reads the address, the subtitles, the referer, and the origin', () => {
        const output = [
            'Checking dependencies...',
            'miruro links fetched',
            'All links:',
            `1080p Vid >${LINK}`,
            'Selected link:',
            LINK,
            'Subtitles:',
            'https://hls.example.top/v/abc/subs/pt.vtt',
            'Referer:',
            'https://embed.example/',
            'Origin:',
            'https://origin.example'
        ].join('\n');
        expect(parseStreamOutput(output)).toEqual({
            url: LINK,
            subtitleUrl: 'https://hls.example.top/v/abc/subs/pt.vtt',
            referer: 'https://embed.example/',
            origin: 'https://origin.example',
            subtitles: []
        });
    });

    it('reads a stream without subtitles, which are not printed at all', () => {
        const output = ['All links:', `720 >${LINK}`, 'Selected link:', LINK, 'Subtitles:', 'Referer:', 'https://embed.example/'].join('\n');
        expect(parseStreamOutput(output)).toEqual({ url: LINK, subtitleUrl: null, referer: 'https://embed.example/', subtitles: [] });
    });

    it('reads a stream from a script that does not print the referer', () => {
        expect(parseStreamOutput(['Selected link:', LINK, 'Subtitles:', 'https://s/en.vtt'].join('\n'))).toEqual({ url: LINK, subtitleUrl: 'https://s/en.vtt', referer: null, subtitles: [] });
        expect(parseStreamOutput(['Selected link:', LINK, 'Subtitles:'].join('\n'))).toEqual({ url: LINK, subtitleUrl: null, referer: null, subtitles: [] });
    });

    it('ignores spaces around the lines and blank lines', () => {
        expect(parseStreamOutput(`  Selected link:  \n\n  ${LINK}  \n`)).toEqual({ url: LINK, subtitleUrl: null, referer: null, subtitles: [] });
    });

    it('reads every subtitle the source offers, in the order it gives them, besides the one ani-cli picked', () => {
        const output = [
            'Selected link:',
            LINK,
            'Subtitles:',
            'https://s.example/en.vtt',
            'Referer:',
            'https://embed.example/',
            'Origin:',
            'https://embed.example',
            'Subtitle list:',
            '{"lang":"en","label":"Arabic","default":false,"src":"https://s.example/ar.vtt"}',
            '{"lang":"en","label":"English","default":true,"src":"https://s.example/en.vtt"}',
            '{"lang":"en","label":"Portuguese (- Portuguese(Brazil))","default":false,"src":"https://s.example/pt.vtt"}'
        ].join('\n');
        expect(parseStreamOutput(output)).toEqual({
            url: LINK,
            subtitleUrl: 'https://s.example/en.vtt',
            referer: 'https://embed.example/',
            origin: 'https://embed.example',
            subtitles: [
                { label: 'Arabic', src: 'https://s.example/ar.vtt' },
                { label: 'English', src: 'https://s.example/en.vtt' },
                { label: 'Portuguese (- Portuguese(Brazil))', src: 'https://s.example/pt.vtt' }
            ]
        });
    });

    it('has no subtitles in the list when the script did not print one', () => {
        expect(parseStreamOutput(['Selected link:', LINK, 'Subtitles:', 'https://s.example/en.vtt', 'Referer:', 'https://embed.example/', 'Subtitle list:'].join('\n'))?.subtitles).toEqual([]);
    });

    it('gives null when there is no address', () => {
        expect(parseStreamOutput('')).toBeNull();
        expect(parseStreamOutput('No sources found for sub!')).toBeNull();
        expect(parseStreamOutput('Selected link:')).toBeNull();
        expect(parseStreamOutput('Selected link:\nnot an address')).toBeNull();
        expect(parseStreamOutput(`Selected link:\nftp://x/y`)).toBeNull();
    });

    it('does not take an address that follows a different marker', () => {
        expect(parseStreamOutput(`All links:\n720 >${LINK}\nSubtitles:\nhttps://s/en.vtt`)).toBeNull();
    });
});

describe('patchDebugReferer and the subtitles of the source', () => {
    it('prints the list of the subtitles last, and an empty one when the script did not keep it', () => {
        const patched = patchDebugReferer(ORIGINAL) as string;
        expect(patched.indexOf('Referer:')).toBeLessThan(patched.indexOf('Origin:'));
        expect(patched.indexOf('Origin:')).toBeLessThan(patched.indexOf('Subtitle list:'));
        expect(patched).toContain('"${pullwave_all_subs:-}"');
    });
});

describe.skipIf(!existsSync(BUSYBOX_PATH))('patchDebugReferer and the audio of the source', () => {
    const VARIANT = 'https://hls.example.top/v/abc/1080/index.m3u8';
    const MASTER = 'https://hls.example.top/v/abc/master.m3u8';
    const AUDIO = 'https://hls.example.top/v/abc/aud/a0/index.m3u8';

    const printedWith = (audioLink: string): string => {
        const patched = patchDebugReferer(ORIGINAL) as string;
        const tools = prepareBusyboxTools(join(makeTempDir(), 'tools'), ['cut', 'printf']);
        const script = [
            patched.replace('case "$player_function" in', 'run_debug() {\ncase "$player_function" in').replace(/\besac$/, 'esac\n}'),
            `player_function=debug`,
            `_me_url="${MASTER}"`,
            'miruro_media',
            `_result="1080p Vid >${VARIANT}"`,
            `links="1080p Vid >${VARIANT}"`,
            `hls="$_me_hls"`,
            `audio_link="${audioLink}"`,
            'sub_link=""',
            'refr="https://embed.example/"',
            'origin="https://embed.example"',
            'select_quality',
            'run_debug'
        ].join('\n');
        return execFileSync(BUSYBOX_PATH, ['sh', '-c', script], { env: busyboxEnv([tools]), encoding: 'utf-8' });
    };

    it('hands the player the master when the audio is a track of its own, so the audio comes with the picture', () => {
        expect(parseStreamOutput(printedWith(AUDIO))).toEqual({
            url: MASTER,
            subtitleUrl: null,
            referer: 'https://embed.example/',
            origin: 'https://embed.example',
            subtitles: []
        });
    });

    it('still prints the audio track where ani-cli prints it and restores hls to 1', () => {
        expect(printedWith(AUDIO)).toBe(
            `All links:\n1080p Vid >${VARIANT}\nSelected link:\n${MASTER}\nAudio:\n${AUDIO}\nSubtitles:\n\nReferer:\nhttps://embed.example/\nOrigin:\nhttps://embed.example\nFormat:\nhls\nSubtitle list:\n\n`
        );
    });

    it('hands the player the selected link when the audio comes with the picture', () => {
        expect(parseStreamOutput(printedWith(''))).toEqual({
            url: VARIANT,
            subtitleUrl: null,
            referer: 'https://embed.example/',
            origin: 'https://embed.example',
            subtitles: []
        });
    });

    it('keeps the variant in the list of all links, which is what the quality choice reads', () => {
        expect(printedWith(AUDIO)).toContain(`All links:\n1080p Vid >${VARIANT}\n`);
    });
});

describe('the format of a stream', () => {
    const output = (format: string): string => {
        return ['Selected link:', 'https://v.example/1.mp4', 'Referer:', 'https://r.example/', 'Format:', format, 'Subtitle list:'].join('\n');
    };

    it('is told only for a video that is one file', () => {
        expect(parseStreamOutput(output('file'))).toEqual({ url: 'https://v.example/1.mp4', subtitleUrl: null, referer: 'https://r.example/', subtitles: [], isFile: true });
        expect(parseStreamOutput(output('hls'))).toEqual({ url: 'https://v.example/1.mp4', subtitleUrl: null, referer: 'https://r.example/', subtitles: [] });
    });
});

describe('parseSubtitleList', () => {
    const LINK = 'https://hls.example.top/v/abc/1080/index.m3u8';
    const ENGLISH = '{"lang":"en","label":"English","src":"https://s.example/en.vtt","default":true}';
    const PORTUGUESE = '{"lang":"pt","label":"Portuguese - Brazil","src":"https://s.example/pt.vtt"}';
    const printed = (...subtitles: string[]): string => {
        return ['All links:', `1080 >${LINK}`, 'Selected link:', LINK, 'Subtitles:', 'https://s.example/en.vtt', 'Referer:', 'https://embed.example/', 'Subtitle list:', ...subtitles].join('\n');
    };

    it('reads every subtitle the source offers, with the referer and optional origin', () => {
        expect(parseSubtitleList(printed(ENGLISH, PORTUGUESE))).toEqual({
            referer: 'https://embed.example/',
            subtitles: [
                { label: 'English', src: 'https://s.example/en.vtt' },
                { label: 'Portuguese - Brazil', src: 'https://s.example/pt.vtt' }
            ]
        });
        expect(
            parseSubtitleList(
                ['Selected link:', LINK, 'Referer:', 'https://embed.example/', 'Origin:', 'https://origin.example', 'Subtitle list:', ENGLISH].join('\n')
            )
        ).toEqual({
            referer: 'https://embed.example/',
            origin: 'https://origin.example',
            subtitles: [{ label: 'English', src: 'https://s.example/en.vtt' }]
        });
    });

    it('reads a list whose fields come in another order', () => {
        expect(parseSubtitleList(printed('{"src":"https://s.example/es.vtt","default":false,"label":"Spanish"}')).subtitles).toEqual([{ label: 'Spanish', src: 'https://s.example/es.vtt' }]);
    });

    it('puts back the slashes the source escaped', () => {
        expect(parseSubtitleList(printed('{"label":"French","src":"https:\\/\\/s.example\\/fr.vtt"}')).subtitles).toEqual([{ label: 'French', src: 'https://s.example/fr.vtt' }]);
    });

    it('leaves out a line without a label, without an address or with an address that is not http(s)', () => {
        const lines = ['{"src":"https://s.example/a.vtt"}', '{"label":"No address"}', '{"label":"","src":"https://s.example/b.vtt"}', '{"label":"Local","src":"file:///etc/passwd"}', 'not json at all', ENGLISH];
        expect(parseSubtitleList(printed(...lines)).subtitles).toEqual([{ label: 'English', src: 'https://s.example/en.vtt' }]);
    });

    it('gives an empty list when none was printed, or when the script does not print the list at all', () => {
        expect(parseSubtitleList(printed()).subtitles).toEqual([]);
        expect(parseSubtitleList(['Selected link:', LINK, 'Subtitles:', 'Referer:', 'https://embed.example/'].join('\n'))).toEqual({ referer: 'https://embed.example/', subtitles: [] });
        expect(parseSubtitleList('')).toEqual({ referer: null, subtitles: [] });
    });

    it('does not take what comes before the marker for a subtitle, and ignores blank lines and spaces', () => {
        const output = `  ${ENGLISH}  \nSubtitle list:\n\n   ${PORTUGUESE}   \n`;
        expect(parseSubtitleList(output).subtitles).toEqual([{ label: 'Portuguese - Brazil', src: 'https://s.example/pt.vtt' }]);
    });

    it('does not mistake the list for a referer when the referer is empty', () => {
        const output = ['Selected link:', LINK, 'Subtitles:', 'Referer:', 'Origin:', 'Subtitle list:', ENGLISH].join('\n');
        expect(parseSubtitleList(output)).toEqual({ referer: null, subtitles: [{ label: 'English', src: 'https://s.example/en.vtt' }] });
        expect(parseStreamOutput(output)).toEqual({ url: LINK, subtitleUrl: null, referer: null, subtitles: [{ label: 'English', src: 'https://s.example/en.vtt' }] });
    });
});
