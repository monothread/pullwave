export const ANIME_ID_VARIABLE = 'PULLWAVE_ANIME_ID';
export const ANIME_GONE = 'The anime is not in the list!';

const BY_PLACE = 'result=$(printf "%s" "$anime_list" | sed -n "${index}p")\n';
const BY_ID = 'result=$(printf "%s\\n" "$anime_list" | pullwave_pick_anime)\n';
const FUNCTION_ANCHOR = /^nth\(\) \{/m;

export const PICK_ANIME_FUNCTION = `pullwave_pick_anime() {
    case "\${${ANIME_ID_VARIABLE}:-}" in
        *:?*:*) ;;
        *)
            sed -n "\${index}p"
            return
            ;;
    esac
    _pw_wanted="\${${ANIME_ID_VARIABLE}#*:}"
    _pw_wanted="\${_pw_wanted%%:*}"
    while IFS= read -r _pw_anime; do
        _pw_show="\${_pw_anime#*:}"
        if [ "\${_pw_show%%:*}" = "$_pw_wanted" ]; then
            printf "%s\\n" "$_pw_anime"
            return 0
        fi
    done
    die "${ANIME_GONE}"
}

`;

export function patchAnimeChoice(source: string): string | null {
    if (!source.includes(BY_PLACE) || !FUNCTION_ANCHOR.test(source)) {
        return null;
    }
    return source
        .replace(BY_PLACE, () => {
            return BY_ID;
        })
        .replace(FUNCTION_ANCHOR, (anchor) => {
            return `${PICK_ANIME_FUNCTION}${anchor}`;
        });
}
