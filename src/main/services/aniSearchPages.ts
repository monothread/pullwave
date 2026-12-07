export const SEARCH_MIN_VARIABLE = 'PULLWAVE_SEARCH_MIN';
export const SEARCH_MORE_MARKER = 'PULLWAVE_SEARCH_MORE';
export const MAX_SEARCH_PAGES = 20;
export const SEARCH_PAGES_NEEDS = ['miruro_curl', 'miruro_base'] as const;

export const ORIGINAL_SEARCH = `miruro_search() {
    _se_page="$(miruro_curl "$miruro_base/search" --get --data-urlencode "q=$1")" || return 1
    printf "%s" "$_se_page" | grep 'items:\\[' | sed 's/.*items:\\[//; s/\\],entityItems:.*//; s/},{id:"/}\\n{id:"/g' |
        sed -nE 's/^\\{id:"([^"]+)".*external_ids:\\{(.*)\\},title:\\{(.*)\\},format:.*/\\1:\\n\\2\\n\\3/
            s/^(.*\\n.*\\n).*english:"([^"]+)".*/\\1\\2/
            s/^(.*\\n.*\\n).*romaji:"([^"]*)".*/\\1\\2/
            s/^(.*)\\n(.*mal:\\["([^"]+)"\\].*\\n)/\\1\\3\\n\\2/
            s/^(.*)\\n.*anilist:\\["([^"]+)"\\].*\\n(.*)$/\\2:\\1\\t\\3/p'
}`;

export const PATCHED_SEARCH = `miruro_search_fetch() {
    if [ -n "\${2:-}" ]; then
        _se_page="$(miruro_curl "$miruro_base/search" --get --data-urlencode "q=$1" --data-urlencode "cursor=$2")" || return 1
    else
        _se_page="$(miruro_curl "$miruro_base/search" --get --data-urlencode "q=$1")" || return 1
    fi
}

miruro_search_results() {
    printf "%s" "$_se_page" | grep 'items:\\[' | sed 's/.*items:\\[//; s/\\],entityItems:.*//; s/},{id:"/}\\n{id:"/g' |
        sed -nE 's/^\\{id:"([^"]+)".*external_ids:\\{(.*)\\},title:\\{(.*)\\},format:.*/\\1:\\n\\2\\n\\3/
            s/^(.*\\n.*\\n)romaji:"(([^"\\\\]|\\\\.)+)",english:"(([^"\\\\]|\\\\.)+)".*/\\1\\4\\t\\2/
            s/^(.*\\n.*\\n).*english:"(([^"\\\\]|\\\\.)+)".*/\\1\\2/
            s/^(.*\\n.*\\n).*romaji:"(([^"\\\\]|\\\\.)*)".*/\\1\\2/
            s/\\\\(["\\\\])/\\1/g
            s/^(.*)\\n(.*mal:\\["([^"]+)"\\].*\\n)/\\1\\3\\n\\2/
            s/^(.*)\\n.*anilist:\\["([^"]+)"\\].*\\n(.*)$/\\2:\\1\\t\\3/p' |
        sed 's/^\\([^\\t]*\\t\\)\\([^\\t]*\\)\\t\\2$/\\1\\2/'
}

miruro_search_next_cursor() {
    printf "%s" "$_se_page" | sed -n 's/.*entityItems://p' | grep 'hasMore:true' | sed -nE 's/.*nextCursor:"([^"]+)".*/\\1/p' | head -n 1
}

miruro_search() {
    miruro_search_fetch "$1" || return 1
    if [ -z "\${${SEARCH_MIN_VARIABLE}:-}" ]; then
        miruro_search_results | cut -f 1,2
        return
    fi
    _pw_page=1
    _pw_total=0
    while :; do
        _pw_found="$(miruro_search_results)"
        [ -z "$_pw_found" ] && break
        printf "%s\\n" "$_pw_found"
        _pw_total=$((_pw_total + $(printf "%s\\n" "$_pw_found" | wc -l | tr -d '[:space:]')))
        _pw_cursor="$(miruro_search_next_cursor)"
        [ -n "$_pw_cursor" ] || break
        if [ "$_pw_total" -ge "$${SEARCH_MIN_VARIABLE}" ] || [ "$_pw_page" -ge ${MAX_SEARCH_PAGES} ]; then
            printf "${SEARCH_MORE_MARKER}\\n" >&2
            break
        fi
        _pw_page=$((_pw_page + 1))
        miruro_search_fetch "$1" "$_pw_cursor" || return 1
    done
}`;

export function patchSearchPages(source: string): string | null {
    return source.includes(ORIGINAL_SEARCH) ? source.replace(ORIGINAL_SEARCH, () => {
        return PATCHED_SEARCH;
    }) : null;
}
