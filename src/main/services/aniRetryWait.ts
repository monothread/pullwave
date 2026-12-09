const RETRIES = '--fragment-retries infinite ';
const CORS_HEADER = '--add-header "Sec-Fetch-Mode: cors"';
const RETRY_WAIT = '--retry-sleep http:exp=1:10 --retry-sleep fragment:exp=1:10';
const PLUGINS = '${PULLWAVE_PLUGINS:+--plugin-dirs "$PULLWAVE_PLUGINS"}';

const ADDITIONS: ReadonlyArray<{ check: string; flag: string }> = [
    { check: 'Sec-Fetch-Mode:', flag: CORS_HEADER },
    { check: '--retry-sleep', flag: RETRY_WAIT },
    { check: 'PULLWAVE_PLUGINS', flag: PLUGINS }
];

export function patchRetryWait(source: string): string | null {
    if (!source.includes(RETRIES)) {
        return null;
    }
    const missing = ADDITIONS.filter((addition) => {
        return !source.includes(addition.check);
    }).map((addition) => {
        return addition.flag;
    });
    if (missing.length === 0) {
        return null;
    }
    return source.replace(RETRIES, () => {
        return `${RETRIES}${missing.join(' ')} `;
    });
}
