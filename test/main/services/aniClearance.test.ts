import { AniClearance, type AniClearanceDependencies, type ClearanceStore, type SiteClearance } from '@main/services/aniClearance';
import { FlareSolverrDockerError } from '@main/services/tools/flaresolverrDocker';

const HOST = 'miruro.cx';
const OLD: SiteClearance = { host: HOST, cookie: 'cf_clearance=old', userAgent: 'Browser 0' };
const SOLVED: SiteClearance = { host: HOST, cookie: 'cf_clearance=new', userAgent: 'Browser 1' };

function solution(value: unknown = 'new', userAgent: unknown = 'Browser 1'): unknown {
    return { status: 'ok', message: 'Challenge solved!', solution: { userAgent, cookies: [{ name: 'theme', value: 'dark' }, { name: 'cf_clearance', value }] } };
}

function setup(stored: unknown = null, answers: unknown[] = [solution()], overrides: Partial<AniClearanceDependencies> = {}) {
    let kept = stored as SiteClearance | null;
    const write = vi.fn((clearance: SiteClearance) => {
        kept = clearance;
    });
    const store: ClearanceStore = {
        read: () => {
            return kept;
        },
        write
    };
    const fetchImpl = vi.fn<typeof fetch>();
    answers.forEach((answer) => {
        fetchImpl.mockResolvedValueOnce(new Response(JSON.stringify(answer)));
    });
    const solverUrl = vi.fn(async () => {
        return 'http://127.0.0.1:8191';
    });
    return { clearance: new AniClearance({ solverUrl, store, fetchImpl, ...overrides }), fetchImpl, solverUrl, write };
}

describe('AniClearance.current', () => {
    it('gives what is kept for the site, and nothing for another site or no site', () => {
        const { clearance } = setup(OLD);
        expect(clearance.current(HOST)).toEqual(OLD);
        expect(clearance.current('other.example')).toBeNull();
        expect(clearance.current(null)).toBeNull();
    });

    it.each([null, {}, [], 'text', 7, { ...OLD, cookie: '' }, { ...OLD, cookie: 'a\nb' }, { ...OLD, userAgent: 5 }])('ignores a file that holds %j', (stored) => {
        expect(setup(stored).clearance.current(HOST)).toBeNull();
    });
});

describe('AniClearance.renew', () => {
    it('asks FlareSolverr for the cookie of the site and keeps it with the browser it was given to', async () => {
        const { clearance, fetchImpl, write } = setup(OLD);
        expect(await clearance.renew(HOST, OLD)).toBeNull();
        expect(fetchImpl).toHaveBeenCalledTimes(1);
        const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
        expect(url).toBe('http://127.0.0.1:8191/v1');
        expect(init).toMatchObject({ method: 'POST', headers: { 'Content-Type': 'application/json' } });
        expect(JSON.parse(String(init.body))).toEqual({ cmd: 'request.get', url: 'https://miruro.cx/search', maxTimeout: 60000, returnOnlyCookies: true });
        expect(write.mock.calls).toEqual([[SOLVED]]);
        expect(clearance.current(HOST)).toEqual(SOLVED);
    });

    it('accepts an address of FlareSolverr that ends with a slash', async () => {
        const { clearance, fetchImpl } = setup(null, [solution()], {
            solverUrl: () => {
                return Promise.resolve('http://nas:8191/');
            }
        });
        await clearance.renew(HOST, null);
        expect(fetchImpl.mock.calls[0]?.[0]).toBe('http://nas:8191/v1');
    });

    it('asks once for the requests that were blocked together', async () => {
        const { clearance, fetchImpl } = setup();
        expect(await Promise.all([clearance.renew(HOST, null), clearance.renew(HOST, null)])).toEqual([null, null]);
        expect(fetchImpl).toHaveBeenCalledTimes(1);
    });

    it('does not ask when another request already got a newer cookie', async () => {
        const { clearance, fetchImpl } = setup(SOLVED);
        expect(await clearance.renew(HOST, OLD)).toBeNull();
        expect(await clearance.renew(HOST, null)).toBeNull();
        expect(fetchImpl).not.toHaveBeenCalled();
    });

    it('asks again when the new cookie is refused too', async () => {
        const { clearance, fetchImpl } = setup(null, [solution(), solution('newer')]);
        await clearance.renew(HOST, null);
        await clearance.renew(HOST, SOLVED);
        expect(fetchImpl).toHaveBeenCalledTimes(2);
        expect(clearance.current(HOST)?.cookie).toBe('cf_clearance=newer');
    });

    it.each([
        ['DISABLED', 'HELPER_MISSING'],
        ['NO_DOCKER', 'HELPER_MISSING'],
        ['PULL_FAILED', 'HELPER_FAILED'],
        ['START_FAILED', 'HELPER_FAILED']
    ] as const)('turns the failure %s of FlareSolverr into %s', async (code, expected) => {
        const { clearance, fetchImpl, write } = setup(null, [], {
            solverUrl: () => {
                return Promise.reject(new FlareSolverrDockerError(code, 'the reason'));
            }
        });
        expect(await clearance.renew(HOST, null)).toMatchObject({ code: expected, raw: 'the reason', details: { operation: 'Getting past the Cloudflare check of miruro.cx' } });
        expect(fetchImpl).not.toHaveBeenCalled();
        expect(write).not.toHaveBeenCalled();
    });

    it.each([
        ['an error of FlareSolverr', { status: 'error', message: 'Timeout after 60 seconds.' }, 'Timeout after 60 seconds.'],
        ['an answer without the cookie', { message: 'Challenge not detected!', solution: { userAgent: 'Browser 1', cookies: [] } }, 'Challenge not detected!'],
        ['a cookie that does not fit a header', { ...(solution('a\r\nb') as object), message: 'odd' }, 'odd'],
        ['an answer without the browser', { ...(solution('new', null) as object), message: undefined }, 'no reason given']
    ])('says FlareSolverr failed with %s, and tries again the next time', async (_case, answer, reason) => {
        const { clearance, fetchImpl, write } = setup(null, [answer, solution()]);
        expect(await clearance.renew(HOST, null)).toMatchObject({ code: 'HELPER_FAILED', raw: `FlareSolverr did not get past the check of miruro.cx: ${reason}` });
        expect(write).not.toHaveBeenCalled();
        expect(await clearance.renew(HOST, null)).toBeNull();
        expect(fetchImpl).toHaveBeenCalledTimes(2);
    });

    it('says FlareSolverr failed when it does not answer', async () => {
        const { clearance, fetchImpl } = setup(null, []);
        fetchImpl.mockRejectedValue(new Error('fetch failed'));
        expect(await clearance.renew(HOST, null)).toMatchObject({ code: 'HELPER_FAILED', raw: 'fetch failed' });
    });
});
