import { MAX_SUBTITLE_BYTES, type AnimeSubtitleSetting } from '@shared/anime';
import { SUBTITLE_FALLBACK_LABEL, SUBTITLE_LABEL_OF_LANGUAGE } from '@shared/subtitleTarget';
import type { LanguageCode } from '@shared/types';

export const SUBTITLE_LABELS_VARIABLE = 'PULLWAVE_SUB_LABELS';

export function subtitleLabels(setting: AnimeSubtitleSetting, language: LanguageCode): string[] {
    if (setting === 'default') {
        return [];
    }
    if (setting === 'auto') {
        return [...new Set([SUBTITLE_LABEL_OF_LANGUAGE[language], SUBTITLE_FALLBACK_LABEL])];
    }
    return [setting];
}

const FUNCTION_ANCHOR = 'miruro_media() {';

const ORIGINAL_SELECTION = [
    `                _me_sub=$(printf "%s\\n" "$_me_prov" | sed 's/} *, *{/}\\n{/g' |`,
    `                    grep -E 'language:"en(-[^"]+|g)?"|language:"[Ee]nglish"|label:"[Ee]nglish' | sed -n '1h;/[,{]default:true[,}]/h;$!d;x;s/.*file:"\\([^"]*\\)".*/\\1/p')`,
    `                if [ -z "$_me_sub" ]; then`,
    `                    _me_var=$(printf "%s\\n" "$_me_prov" | sed -n 's/.*subtitles:\\([a-z]\\)[,}].*/\\1/p' | head -n 1)`,
    `                    [ -n "$_me_var" ] && _me_sub=$(printf "%s\\n" "$_me_hoisted" | grep -o "$_me_var"'\\[[0-9]*\\]={language:"en[^;]*' |`,
    `                        sed -n '1h;/[,{]default:true[,}]/h;$!d;x;s/.*file:"\\([^"]*\\)".*/\\1/p')`,
    `                fi`
].join('\n');

const PATCHED_SELECTION = [
    '                _pw_prov_subs="$(pullwave_extract_subtitles "$_me_prov" "$_me_hoisted")"',
    '                _me_sub="$(pullwave_pick_subtitle "$_pw_prov_subs")"',
    '                _pw_subs_b64=""',
    '                [ -n "$_pw_prov_subs" ] && _pw_subs_b64="$(printf "%s\\n" "$_pw_prov_subs" | base64 | tr -d \'\\r\\n\')"'
].join('\n');

export const SUBTITLE_PICK_FUNCTION = `pullwave_extract_subtitles() {
    _pw_raw="$(printf "%s\\n" "$1" | sed -n 's/.*subtitles:\\[ *{/{/p' | sed 's/} *\\].*/}/; s/} *, *{/}\\n{/g')"
    if [ -z "$_pw_raw" ]; then
        _pw_var="$(printf "%s\\n" "$1" | sed -nE 's/.*subtitles:([A-Za-z_][A-Za-z0-9_]*)[,}].*/\\1/p' | head -n 1)"
        if [ -n "$_pw_var" ]; then
            _pw_raw="$(printf "%s\\n" "$2" | grep -Eo "(^|[;,({[:space:]])\${_pw_var}\\[[0-9]+\\]=[{][^}]*[}]")"
        fi
    fi
    printf "%s\\n" "$_pw_raw" | while IFS= read -r _pw_item; do
        _pw_file="$(printf "%s" "$_pw_item" | sed -nE 's/.*file:"(https?:\\/\\/[^"]+)".*/\\1/p')"
        [ -n "$_pw_file" ] || continue
        _pw_label="$(printf "%s" "$_pw_item" | sed -nE 's/.*label:"([^"]+)".*/\\1/p')"
        [ -n "$_pw_label" ] || _pw_label="$(printf "%s" "$_pw_item" | sed -nE 's/.*language:"([^"]+)".*/\\1/p')"
        [ -n "$_pw_label" ] || _pw_label="Default"
        case "$_pw_item" in
            *default:true*) _pw_def="true" ;;
            *) _pw_def="false" ;;
        esac
        printf '{"label":"%s","src":"%s","default":%s}\\n' "$_pw_label" "$_pw_file" "$_pw_def"
    done
}

pullwave_language() {
    _pw_first='no first choice'
    case "$1" in
        [Pp]ortuguese) _pw_names='portuguese|portugu[^"]{1,3}s|brasil|brazil'; _pw_codes='pt|por|pob'; _pw_first='brasil|brazil' ;;
        [Ss]panish) _pw_names='spanish|espa[^"]{1,2}ol|castellano|latino'; _pw_codes='es|spa' ;;
        [Ff]rench) _pw_names='french|fran[^"]{1,2}ais'; _pw_codes='fr|fre|fra' ;;
        [Gg]erman) _pw_names='german|deutsch'; _pw_codes='de|ger|deu' ;;
        [Ii]talian) _pw_names='italian'; _pw_codes='it|ita' ;;
        [Rr]ussian) _pw_names='russian|Русский|русский'; _pw_codes='ru|rus' ;;
        [Ee]nglish) _pw_names='english'; _pw_codes='en|eng' ;;
        *) _pw_names="$1"; _pw_codes='no code' ;;
    esac
}

pullwave_full_subtitles() {
    _pw_full="$(printf "%s\\n" "$1" | grep -Eiv '"label":"[^"]*(forced|signs)')"
    printf "%s\\n" "\${_pw_full:-$1}"
}

pullwave_pick_subtitle() {
    _subs="$1"
    [ -n "$_subs" ] || return 0
    _pick=""
    _old_ifs="$IFS"
    IFS='|'
    for _label in $${SUBTITLE_LABELS_VARIABLE}; do
        pullwave_language "$_label"
        _matches="$(printf "%s\\n" "$_subs" | grep -Ei "\\"label\\":\\"([^\\"]*($_pw_names)|($_pw_codes)([-_][a-z0-9]{2,4})?\\")")"
        _matches="$(pullwave_full_subtitles "$_matches")"
        _pw_preferred="$(printf "%s\\n" "$_matches" | grep -Ei "\\"label\\":\\"([^\\"]*($_pw_first)|(pt|por)[-_]br\\")")"
        [ -n "$_pw_preferred" ] && _matches="$_pw_preferred"
        _pick="$(printf "%s\\n" "$_matches" | grep -m 1 '"default":true')"
        [ -n "$_pick" ] || _pick="$(printf "%s\\n" "$_matches" | head -n 1)"
        [ -n "$_pick" ] && break
    done
    IFS="$_old_ifs"
    if [ -z "$_pick" ]; then
        _matches="$(printf "%s\\n" "$_subs" | grep -Ei '"label":"([^"]*english|(en(-[^"]+)?|eng)")')"
        _matches="$(pullwave_full_subtitles "$_matches")"
        _pick="$(printf "%s\\n" "$_matches" | grep -m 1 '"default":true')"
        [ -n "$_pick" ] || _pick="$(printf "%s\\n" "$_matches" | head -n 1)"
    fi
    [ -n "$_pick" ] || _pick="$(printf "%s\\n" "$_subs" | grep -m 1 '"default":true')"
    printf "%s" "$_pick" | sed -nE 's|.*"src":"([^"]*)".*|\\1|p'
}

`;

const FUNCTION_ANCHOR_PATTERN = /^miruro_media\(\) \{/m;

function insertBeforeMediaFunction(source: string, injected: string): string {
    return source.replace(FUNCTION_ANCHOR_PATTERN, () => {
        return `${injected}${FUNCTION_ANCHOR}`;
    });
}

export function patchSubtitleSelection(source: string): string | null {
    if (!source.includes(ORIGINAL_SELECTION) || !FUNCTION_ANCHOR_PATTERN.test(source)) {
        return null;
    }
    return insertBeforeMediaFunction(
        source.replace(ORIGINAL_SELECTION, () => {
            return PATCHED_SELECTION;
        }),
        SUBTITLE_PICK_FUNCTION
    );
}

const LINK_PRINT_ANCHOR = [
    `                                    printf '%s %s %s|%s|%s|%s|%s|%s\\n' "\${_me_line%% *}" "$_me_name" \\`,
    `                                        "\${_me_line#* }" "$_me_refr" "$_me_origin" "$_me_hls" "$_m3u8_audio" "$_me_sub"`
].join('\n');

const LINK_PRINT_PATCHED = [
    `                                    printf '%s %s %s|%s|%s|%s|%s|%s|%s\\n' "\${_me_line%% *}" "$_me_name" \\`,
    `                                        "\${_me_line#* }" "$_me_refr" "$_me_origin" "$_me_hls" "$_m3u8_audio" "\${_pw_subs_b64:-}" "$_me_sub"`
].join('\n');

const READ_FIELDS_ANCHOR = `    IFS='|' read -r _result refr origin hls audio_link sub_link <<EOF\n$_result\nEOF`;
const READ_FIELDS_PATCHED = `    IFS='|' read -r _result refr origin hls audio_link _pw_subs_b64 sub_link <<EOF\n$_result\nEOF\n    pullwave_all_subs="$(pullwave_decode_subs "\${_pw_subs_b64:-}")"`;

const SAVE_ANCHOR_V520 =
    '    [ -n "$sub_link" ] && $curl_exe -fsSL -A "$agent" -e "$refr" ${origin:+-H "Origin: $origin"} --max-time 10 "$sub_link" -o "$download_dir/$_name.vtt"\n';
const PARALLEL_FLAGS = `-gfsSL -Z --parallel-immediate --parallel-max 16 --remove-on-error --max-filesize ${MAX_SUBTITLE_BYTES} --max-time 10 --retry 3 --retry-delay 1 --retry-all-errors --retry-max-time 10`;
const EMBED_ANCHOR_V521 =
    '    [ -f "$_vtt" ] && command -v "ffmpeg" >/dev/null && ffmpeg -y -loglevel error -i "$download_dir/$_name.mp4" -i "$_vtt" -map 0 -map -0:s -map 1 -c copy -c:s mov_text "$_subbed" && mv "$_subbed" "$download_dir/$_name.mp4" && rm "$_vtt"\n';
const SAVE_CALL = '    pullwave_save_subtitles "$download_dir/$_name" "$sub_link"\n';

export const SUBTITLE_SELECTION_NEEDS = ['_me_prov', '_me_hoisted', '_me_sub'] as const;
export const ALL_SUBTITLES_NEEDS = ['curl_exe', 'agent', 'refr', 'origin', 'download_dir', '_name', 'sub_link'] as const;

export const SAVE_SUBTITLES_FUNCTION = `pullwave_decode_subs() {
    [ -n "$1" ] || return 0
    printf "%s" "$1" | base64 -d 2>/dev/null || true
}

pullwave_save_subtitles() {
    _pw_target="$1"
    _pw_chosen="$2"
    _pw_number=0
    _pw_list="$_pw_target.subtitles.tsv"
    set --
    [ -n "$_pw_chosen" ] && set -- -o "$_pw_target.vtt" "$_pw_chosen"
    while IFS= read -r _line; do
        _src="$(printf "%s" "$_line" | sed -nE 's|.*"src":"([^"]*)".*|\\1|p')"
        _label="$(printf "%s" "$_line" | sed -nE 's|.*"label":"([^"]*)".*|\\1|p')"
        [ -n "$_src" ] && [ -n "$_label" ] || continue
        _pw_number=$((_pw_number + 1))
        [ "$_pw_number" -eq 1 ] && : >"$_pw_list"
        printf '%s\\t%s\\n' "$_pw_number" "$_label" >>"$_pw_list"
        set -- "$@" -o "$_pw_target.subtitle-$_pw_number.vtt" "$_src"
    done <<PULLWAVE_SUBTITLES
\${pullwave_all_subs:-}
PULLWAVE_SUBTITLES
    [ $# -gt 0 ] && $curl_exe ${PARALLEL_FLAGS} -A "$agent" -e "$refr" \${origin:+-H "Origin: $origin"} "$@"
    return 0
}

`;

function patchDownloadSubtitles(source: string): string | null {
    if (source.includes(EMBED_ANCHOR_V521)) {
        return source.replace(EMBED_ANCHOR_V521, () => {
            return SAVE_CALL;
        });
    }
    if (source.includes('mov_text')) {
        return null;
    }
    if (source.includes(SAVE_ANCHOR_V520)) {
        return source.replace(SAVE_ANCHOR_V520, () => {
            return SAVE_CALL;
        });
    }
    return null;
}

export function patchAllSubtitles(source: string): string | null {
    if (!source.includes(LINK_PRINT_ANCHOR) || !source.includes(READ_FIELDS_ANCHOR) || !FUNCTION_ANCHOR_PATTERN.test(source)) {
        return null;
    }
    const withDownload = patchDownloadSubtitles(source);
    if (withDownload === null) {
        return null;
    }
    return insertBeforeMediaFunction(
        withDownload
            .replace(LINK_PRINT_ANCHOR, () => {
                return LINK_PRINT_PATCHED;
            })
            .replace(READ_FIELDS_ANCHOR, () => {
                return READ_FIELDS_PATCHED;
            }),
        SAVE_SUBTITLES_FUNCTION
    );
}
