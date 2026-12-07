import type { AniError, AniRunResult } from '@shared/anime';
import type { AniRunHandle, AniRunOutcome } from './aniCliRunner';

const BLOCKED_OUTPUT = /blocked by cloudflare/i;

export interface ClearedRunOptions {
    launch: () => AniRunHandle;
    renew: () => Promise<AniError | null>;
}

function wasBlocked(result: AniRunResult<AniRunOutcome>): boolean {
    return result.status === 'done' && result.value.exitCode !== 0 && BLOCKED_OUTPUT.test(result.value.output);
}

export function runPastCloudflare({ launch, renew }: ClearedRunOptions): AniRunHandle {
    const cancellation = new AbortController();
    const cancelled = new Promise<'cancelled'>((resolve) => {
        cancellation.signal.addEventListener('abort', () => {
            resolve('cancelled');
        }, { once: true });
    });
    let running = launch();

    const run = async (): Promise<AniRunResult<AniRunOutcome>> => {
        const first = await running.result;
        if (!wasBlocked(first)) {
            return first;
        }
        const problem = await Promise.race([cancelled, renew()]);
        if (problem === 'cancelled' || cancellation.signal.aborted) {
            return { status: 'cancelled' };
        }
        if (problem !== null) {
            return { status: 'error', error: problem };
        }
        running = launch();
        return running.result;
    };

    return {
        result: run(),
        cancel: (): void => {
            cancellation.abort();
            running.cancel();
        }
    };
}
