import { ORIGINAL_SEARCH } from '@main/services/aniSearchPages';

export const SELECTION_LINES = [
    `                _me_sub=$(printf "%s\\n" "$_me_prov" | sed 's/} *, *{/}\\n{/g' |`,
    `                    grep -E 'language:"en(-[^"]+|g)?"|language:"[Ee]nglish"|label:"[Ee]nglish' | sed -n '1h;/[,{]default:true[,}]/h;$!d;x;s/.*file:"\\([^"]*\\)".*/\\1/p')`,
    `                if [ -z "$_me_sub" ]; then`,
    `                    _me_var=$(printf "%s\\n" "$_me_prov" | sed -n 's/.*subtitles:\\([a-z]\\)[,}].*/\\1/p' | head -n 1)`,
    `                    [ -n "$_me_var" ] && _me_sub=$(printf "%s\\n" "$_me_hoisted" | grep -o "$_me_var"'\\[[0-9]*\\]={language:"en[^;]*' |`,
    `                        sed -n '1h;/[,{]default:true[,}]/h;$!d;x;s/.*file:"\\([^"]*\\)".*/\\1/p')`,
    `                fi`
].join('\n');

export const HLS_LINE = '                                    _me_hls=1';

export const LINK_PRINT_LINES = [
    `                                    printf '%s %s %s|%s|%s|%s|%s|%s\\n' "\${_me_line%% *}" "$_me_name" \\`,
    `                                        "\${_me_line#* }" "$_me_refr" "$_me_origin" "$_me_hls" "$_m3u8_audio" "$_me_sub"`
].join('\n');

export const READ_FIELDS_LINES = `    IFS='|' read -r _result refr origin hls audio_link sub_link <<EOF\n$_result\nEOF`;
export const VIDEO_LINK_LINE = '    video_link=$(printf "%s" "$_result" | cut -d ">" -f 2)';

export const SELECTION_PART = [
    'miruro_media() {',
    '    _me_hoisted="x"',
    '    _me_prov="x"',
    SELECTION_LINES,
    '                                    _me_url="https://example.org/master.m3u8"',
    HLS_LINE,
    LINK_PRINT_LINES,
    '}',
    'select_quality() {',
    READ_FIELDS_LINES,
    VIDEO_LINK_LINE,
    '}'
].join('\n');

export const SORT_PARTS = [
    'miruro_m3u8() {',
    '        sed "$_m3u8_abs" | sort -n -r -s)"',
    '}',
    'sort_media() {',
    '    links=$(printf "%s\\n" "$_me_links" | sort -n -r -s)',
    '}'
].join('\n');

export const SUBTITLE_SAVE_LINE =
    '    [ -n "$sub_link" ] && $curl_exe -fsSL -A "$agent" -e "$refr" ${origin:+-H "Origin: $origin"} --max-time 10 "$sub_link" -o "$download_dir/$_name.vtt"';
export const YTDLP_LINE =
    '    { [ -z "$audio_link" ] || ! command -v "ffmpeg" >/dev/null; } && command -v "yt-dlp" >/dev/null && yt-dlp --referer "$refr" ${origin:+--add-header "Origin: $origin"} "$1" --no-skip-unavailable-fragments --fragment-retries infinite -N 16 -P "$download_dir" -P "temp:$tmp_dir" -o "$_name.mp4" $3 && return 0';
export const FFMPEG_LINE =
    '    ffmpeg $_extpicky -referer "$refr" -headers "$_origin_hdr" -loglevel error -stats -i "$1" ${audio_link:+-extension_picky 0 -referer "$refr" -headers "$_origin_hdr" -i "$audio_link"} -c copy "$download_dir/$_name.mp4" $3';
export const EMBED_SUBTITLE_LINE_V521 =
    '    [ -f "$_vtt" ] && command -v "ffmpeg" >/dev/null && ffmpeg -y -loglevel error -i "$download_dir/$_name.mp4" -i "$_vtt" -map 0 -map -0:s -map 1 -c copy -c:s mov_text "$_subbed" && mv "$_subbed" "$download_dir/$_name.mp4" && rm "$_vtt"';

export const ALL_SUBTITLES_PART = ['download() {', '    _name="$(printf "%s" "$2")"', SUBTITLE_SAVE_LINE, YTDLP_LINE, FFMPEG_LINE, '}'].join('\n');
export const MENU_PART = `    _line=$(printf "%s" "$_stdin" | cut -f 1,3 | tr '\\t' ' ' | menu "$_prompt" "$_multi_flag" "$menu_extra_flags" | cut -d " " -f 1)`;
export const SINGLE_RESULT_PART = '    [ "$_line_count" -eq 1 ] && printf "%s" "$_stdin" | cut -f 2,3 && return 0';
export const SEARCH_PART = ORIGINAL_SEARCH;
export const DEBUG_PART =
    '        debug) printf "All links:\\n%s\\nSelected link:\\n%s\\nAudio:\\n%s\\nSubtitles:\\n%s\\n" "$links" "$video_link" "$audio_link" "$sub_link" ;;';
export const NEEDS_PART = [
    'menu() {',
    '    true',
    '}',
    'nth() {',
    '    true',
    '}',
    'die() {',
    '    exit 1',
    '}',
    'miruro_curl() {',
    '    true',
    '}',
    '    links="$(printf x)"',
    'agent="Mozilla/5.0"',
    'curl_exe=$(dep_ch_failover "curl") || die "Program curl not found"'
].join('\n');
export const PROVIDER_LINE = 'miruro_base="https://miruro.cx"';
export const ENVIRONMENT_PART = [
    'mode="${ANI_CLI_MODE:-sub}"',
    'download_dir="${ANI_CLI_DOWNLOAD_DIR:-.}"',
    'tmp_dir="${ANI_CLI_TMP_DIR:-.}"',
    'log_episode="${ANI_CLI_LOG:-1}"',
    'player_function="${ANI_CLI_PLAYER:-mpv}"',
    'menu_program="${ANI_CLI_MENU:-fzf}"',
    'hist_dir="${ANI_CLI_HIST_DIR:-$HOME/.local/state/ani-cli}"'
].join('\n');
export const OPTIONS_PART = [
    'while [ $# -gt 0 ]; do',
    '    case "$1" in',
    '        -q | --quality)',
    '            shift ;;',
    '        -S | --select-nth)',
    '            shift ;;',
    '        -d | --download)',
    '            shift ;;',
    '        -e | --episode | -r | --range)',
    '            shift ;;',
    '    esac',
    'done'
].join('\n');
export const PROMPTS_PART = ['result=$(printf x | nth "Select anime: ")', 'ep_no=$(printf x | nth "Select episode: ")'].join('\n');
export const MESSAGES_PART = ['die "No results found!"', 'die "Episode not released!"', 'die "Blocked by cloudflare."'].join('\n');

export function aniCliScript(version: string, extra = ''): string {
    return [
        '#!/bin/sh',
        `version_number="${version}"`,
        PROVIDER_LINE,
        NEEDS_PART,
        ENVIRONMENT_PART,
        SELECTION_PART,
        ALL_SUBTITLES_PART,
        DEBUG_PART,
        MENU_PART,
        SINGLE_RESULT_PART,
        SEARCH_PART,
        OPTIONS_PART,
        PROMPTS_PART,
        MESSAGES_PART,
        extra
    ].join('\n');
}

export function aniCliScriptWithout(version: string, ...parts: string[]): string {
    return parts.reduce((text, part) => {
        return text.replace(part, '# changed upstream');
    }, aniCliScript(version));
}
