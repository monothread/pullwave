const RETRIES = '--fragment-retries infinite ';
const WAIT = '--retry-sleep http:exp=1:10 --retry-sleep fragment:exp=1:10 ${PULLWAVE_PLUGINS:+--plugin-dirs "$PULLWAVE_PLUGINS"} ';

export function patchRetryWait(source: string): string | null {
    if (!source.includes(RETRIES) || source.includes('--retry-sleep')) {
        return null;
    }
    return source.replace(RETRIES, () => {
        return `${RETRIES}${WAIT}`;
    });
}
