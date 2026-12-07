export const SERVER_FILE = '.pullwave-server';
export const SKIP_SERVERS_VARIABLE = 'PULLWAVE_SKIP_SERVERS';
export const SERVER_MARKER = 'PULLWAVE_SERVER';

const SELECTION = '    select_quality "$quality"\n';
const SELECTED = '    video_link=$(printf "%s" "$_result" | cut -d ">" -f 2)\n';
const FUNCTION_ANCHOR = /^select_quality\(\) \{/m;

export const SERVER_FUNCTIONS = `pullwave_choose_server() {
    _pw_last=""
    [ "$player_function" = download ] && _pw_last="$(cat "$download_dir/${SERVER_FILE}" 2>/dev/null)"
    _pw_left=""
    while IFS= read -r _pw_link; do
        _pw_server="\${_pw_link%% >*}"
        case "|\${${SKIP_SERVERS_VARIABLE}:-}|" in
            *"|$_pw_server|"*) continue ;;
        esac
        if [ "$_pw_server" = "$_pw_last" ]; then
            links="$_pw_link"
            return 0
        fi
        _pw_left="$_pw_left$_pw_link
"
    done <<PULLWAVE_LINKS
$links
PULLWAVE_LINKS
    [ -n "$_pw_left" ] || die "No server left!"
    links="\${_pw_left%?}"
}

pullwave_use_server() {
    printf '${SERVER_MARKER}\\t%s\\n' "$1" >&2
    [ "$player_function" = download ] || return 0
    [ "$(cat "$download_dir/${SERVER_FILE}" 2>/dev/null)" = "$1" ] && return 0
    rm -f "$download_dir"/*.part "$download_dir"/*.ytdl "$download_dir"/*.part-Frag* "$download_dir"/*.mp4.video.mp4 "$download_dir"/*.mp4.audio.mp4 "$download_dir"/*.mp4.joined.mp4
    printf '%s\\n' "$1" >"$download_dir/${SERVER_FILE}"
}

`;

export function patchServerChoice(source: string): string | null {
    if (!source.includes(SELECTION) || !source.includes(SELECTED) || !FUNCTION_ANCHOR.test(source)) {
        return null;
    }
    return source
        .replace(SELECTION, () => {
            return `    pullwave_choose_server\n${SELECTION}`;
        })
        .replace(SELECTED, () => {
            return `${SELECTED}    pullwave_use_server "\${_result%% >*}"\n`;
        })
        .replace(FUNCTION_ANCHOR, (anchor) => {
            return `${SERVER_FUNCTIONS}${anchor}`;
        });
}
