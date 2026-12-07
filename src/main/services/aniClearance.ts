import type { AniError } from '@shared/anime';
import { describeError } from './errorDetails';
import { FlareSolverrDockerError } from './tools/flaresolverrDocker';

export const CLEARANCE_COOKIE = 'cf_clearance';
export const SOLVER_MAX_TIMEOUT_MS = 60_000;
export const SOLVER_REQUEST_TIMEOUT_MS = 90_000;

export interface SiteClearance {
    host: string;
    cookie: string;
    userAgent: string;
}

export interface ClearanceStore {
    read: () => SiteClearance | null;
    write: (clearance: SiteClearance) => void;
}

export interface AniClearanceDependencies {
    solverUrl: () => Promise<string>;
    store: ClearanceStore;
    fetchImpl?: typeof fetch;
}

interface SolverAnswer {
    message?: unknown;
    solution?: { userAgent?: unknown; cookies?: Array<{ name?: unknown; value?: unknown }> };
}

function isHeaderText(value: unknown): value is string {
    return typeof value === 'string' && /^[\x20-\x7e]+$/.test(value);
}

function isClearance(value: SiteClearance | null): value is SiteClearance {
    return typeof value === 'object' && value !== null && isHeaderText(value.host) && isHeaderText(value.cookie) && isHeaderText(value.userAgent);
}

function clearanceOf(host: string, answer: SolverAnswer): SiteClearance {
    const value = answer.solution?.cookies?.find((cookie) => {
        return cookie.name === CLEARANCE_COOKIE;
    })?.value;
    const userAgent = answer.solution?.userAgent;
    if (!isHeaderText(value) || !isHeaderText(userAgent)) {
        throw new Error(`FlareSolverr did not get past the check of ${host}: ${typeof answer.message === 'string' ? answer.message : 'no reason given'}`);
    }
    return { host, cookie: `${CLEARANCE_COOKIE}=${value}`, userAgent };
}

function toAniError(error: unknown, host: string): AniError {
    const isHelperMissing = error instanceof FlareSolverrDockerError && (error.code === 'NO_DOCKER' || error.code === 'DISABLED');
    return {
        code: isHelperMissing ? 'HELPER_MISSING' : 'HELPER_FAILED',
        raw: error instanceof Error ? error.message : String(error),
        details: describeError(error, { operation: `Getting past the Cloudflare check of ${host}` })
    };
}

export class AniClearance {
    private readonly solving = new Map<string, Promise<AniError | null>>();

    constructor(private readonly deps: AniClearanceDependencies) {}

    current(host: string | null): SiteClearance | null {
        const stored = this.deps.store.read();
        return isClearance(stored) && stored.host === host ? stored : null;
    }

    renew(host: string, refused: SiteClearance | null): Promise<AniError | null> {
        if (this.current(host)?.cookie !== refused?.cookie) {
            return Promise.resolve(null);
        }
        const running = this.solving.get(host);
        if (running !== undefined) {
            return running;
        }
        const solving = this.solve(host).finally(() => {
            this.solving.delete(host);
        });
        this.solving.set(host, solving);
        return solving;
    }

    private async solve(host: string): Promise<AniError | null> {
        try {
            const response = await (this.deps.fetchImpl ?? fetch)(`${(await this.deps.solverUrl()).replace(/\/+$/, '')}/v1`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ cmd: 'request.get', url: `https://${host}/search`, maxTimeout: SOLVER_MAX_TIMEOUT_MS, returnOnlyCookies: true }),
                signal: AbortSignal.timeout(SOLVER_REQUEST_TIMEOUT_MS)
            });
            this.deps.store.write(clearanceOf(host, (await response.json()) as SolverAnswer));
            return null;
        } catch (error) {
            return toAniError(error, host);
        }
    }
}
