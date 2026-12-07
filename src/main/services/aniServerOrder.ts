const VARIANTS_SORT = 'sed "$_m3u8_abs" | sort -n -r -s)"';
const LINKS_SORT = '"$_me_links" | sort -n -r -s)';
const FUNCTION_ANCHOR = /^miruro_m3u8\(\) \{/m;

export const SORT_LINKS_FUNCTION = `pullwave_sort_links() {
    sed 's/^4[Kk] /2160p /' | nl -w 1 | sort -t "$(printf '\\t')" -k2,2nr -k1,1nr | cut -f 2-
}

`;

export function patchServerOrder(source: string): string | null {
    if (!source.includes(VARIANTS_SORT) || !source.includes(LINKS_SORT) || !FUNCTION_ANCHOR.test(source)) {
        return null;
    }
    const [variants, links] = [VARIANTS_SORT, LINKS_SORT].map((line) => {
        return line.replace('sort -n -r -s', 'pullwave_sort_links');
    }) as [string, string];
    return source
        .replace(VARIANTS_SORT, () => {
            return variants;
        })
        .replace(LINKS_SORT, () => {
            return links;
        })
        .replace(FUNCTION_ANCHOR, (anchor) => {
            return `${SORT_LINKS_FUNCTION}${anchor}`;
        });
}
