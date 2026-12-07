import { ANIME_QUALITY, sanitizeQuery } from './aniArgsBuilder';

export interface ResolvedStream {
    url: string;
    subtitleUrl: string | null;
    referer: string | null;
    origin?: string | null;
    subtitles: SourceSubtitle[];
    isFile?: true;
    server?: string;
}

const HLS_FLAG_ANCHOR = '                                    _me_hls=1';
const HLS_FLAG_PATCHED = '                                    _me_hls="1\t$_me_url"';
const VIDEO_LINK_ANCHOR = '    video_link=$(printf "%s" "$_result" | cut -d ">" -f 2)';
const VIDEO_LINK_PATCHED = [
    '    video_link=$(printf "%s" "$_result" | cut -d ">" -f 2)',
    '    _pw_tab="$(printf \'\\t\')"',
    '    case "$hls" in',
    '        *"$_pw_tab"*) master_link="${hls#*"$_pw_tab"}"; hls="${hls%%"$_pw_tab"*}" ;;',
    '        *) master_link="" ;;',
    '    esac'
].join('\n');

const ORIGINAL_DEBUG_OUTPUT =
    'debug) printf "All links:\\n%s\\nSelected link:\\n%s\\nAudio:\\n%s\\nSubtitles:\\n%s\\n" "$links" "$video_link" "$audio_link" "$sub_link" ;;';
const SUBTITLE_LIST_MARKER = 'Subtitle list:';
const FORMAT_MARKER = 'Format:';
const PATCHED_DEBUG_OUTPUT = `debug)
            [ -n "$audio_link" ] && [ -n "$master_link" ] && video_link="$master_link"
            _pw_format=hls
            [ "$hls" = 0 ] && _pw_format=file
            printf "All links:\\n%s\\nSelected link:\\n%s\\nAudio:\\n%s\\nSubtitles:\\n%s\\nReferer:\\n%s\\nOrigin:\\n%s\\n${FORMAT_MARKER}\\n%s\\n${SUBTITLE_LIST_MARKER}\\n%s\\n" "$links" "$video_link" "$audio_link" "$sub_link" "$refr" "$origin" "$_pw_format" "\${pullwave_all_subs:-}"
            ;;`;

export const DEBUG_REFERER_NEEDS = ['links', 'video_link', 'audio_link', 'sub_link', 'refr', 'origin', 'hls', '_me_url'] as const;

export function patchDebugReferer(source: string): string | null {
    if (!source.includes(ORIGINAL_DEBUG_OUTPUT) || !source.includes(HLS_FLAG_ANCHOR) || !source.includes(VIDEO_LINK_ANCHOR)) {
        return null;
    }
    return source
        .replace(HLS_FLAG_ANCHOR, () => {
            return HLS_FLAG_PATCHED;
        })
        .replace(VIDEO_LINK_ANCHOR, () => {
            return VIDEO_LINK_PATCHED;
        })
        .replace(ORIGINAL_DEBUG_OUTPUT, () => {
            return PATCHED_DEBUG_OUTPUT;
        });
}

export interface SourceSubtitle {
    label: string;
    src: string;
}

export interface ResolvedSubtitles {
    referer: string | null;
    origin?: string | null;
    subtitles: SourceSubtitle[];
}

function fieldOf(line: string, name: string): string | null {
    const found = new RegExp(`"${name}":"([^"]*)"`).exec(line);
    return found?.[1] ?? null;
}

export function parseSubtitleList(output: string): ResolvedSubtitles {
    const lines = output
        .split('\n')
        .map((line) => {
            return line.trim();
        })
        .filter((line) => {
            return line.length > 0;
        });
    const marker = lines.indexOf(SUBTITLE_LIST_MARKER);
    const subtitles = (marker === -1 ? [] : lines.slice(marker + 1)).flatMap((line) => {
        const label = fieldOf(line, 'label');
        const src = fieldOf(line, 'src')?.replace(/\\\//g, '/') ?? null;
        return label !== null && label.length > 0 && src !== null && /^https?:\/\//.test(src) ? [{ label, src }] : [];
    });
    const origin = valueAfter(lines, 'Origin:');
    return { referer: valueAfter(lines, 'Referer:'), ...(origin === null ? {} : { origin }), subtitles };
}

export function buildStreamArgs(query: string, index: number, episode: string): string[] {
    return ['-S', String(index), '-e', episode, '-q', ANIME_QUALITY, sanitizeQuery(query)];
}

function valueAfter(lines: readonly string[], marker: string): string | null {
    const position = lines.indexOf(marker);
    const next = position === -1 ? undefined : lines[position + 1];
    return next !== undefined && /^https?:\/\//.test(next) ? next : null;
}

export function parseStreamOutput(output: string): ResolvedStream | null {
    const lines = output
        .split('\n')
        .map((line) => {
            return line.trim();
        })
        .filter((line) => {
            return line.length > 0;
        });
    const url = valueAfter(lines, 'Selected link:');
    if (url === null) {
        return null;
    }
    const origin = valueAfter(lines, 'Origin:');
    return {
        url,
        subtitleUrl: valueAfter(lines, 'Subtitles:'),
        referer: valueAfter(lines, 'Referer:'),
        ...(origin === null ? {} : { origin }),
        subtitles: parseSubtitleList(output).subtitles,
        ...(lines[lines.indexOf(FORMAT_MARKER) + 1] === 'file' ? { isFile: true } : {})
    };
}
