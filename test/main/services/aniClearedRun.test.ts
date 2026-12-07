import type { AniError, AniRunResult } from '@shared/anime';
import type { AniRunHandle, AniRunOutcome } from '@main/services/aniCliRunner';
import { runPastCloudflare } from '@main/services/aniClearedRun';

function ended(output: string, exitCode = 1): AniRunResult<AniRunOutcome> {
    return { status: 'done', value: { exitCode, output, menuChoices: [], destination: null, moreResults: false, downloadFailed: false, server: null } };
}

const BLOCKED = ended('Blocked by cloudflare. Try installing curl-impersonate\nNo sources found for sub!\n');
const FOUND = ended('found', 0);

function setup(results: Array<AniRunResult<AniRunOutcome> | Promise<AniRunResult<AniRunOutcome>>>, renewed: Promise<AniError | null> = Promise.resolve(null)) {
    const cancels = results.map(() => {
        return vi.fn();
    });
    let launched = 0;
    const launch = vi.fn((): AniRunHandle => {
        const position = launched;
        launched += 1;
        return { result: Promise.resolve(results[position] as AniRunResult<AniRunOutcome>), cancel: cancels[position] as () => void };
    });
    const renew = vi.fn(() => {
        return renewed;
    });
    return { handle: runPastCloudflare({ launch, renew }), launch, renew, cancels };
}

describe('runPastCloudflare', () => {
    it.each([
        ['that worked', FOUND],
        ['that failed for another reason', ended('No results found!')],
        ['that worked although it printed the words', ended('Blocked by cloudflare.', 0)],
        ['that could not start', { status: 'error', error: { code: 'BINARY_MISSING', raw: 'ENOENT' } } as const],
        ['that was cancelled', { status: 'cancelled' } as const]
    ])('gives the result of a run %s, without renewing', async (_case, result) => {
        const { handle, launch, renew } = setup([result]);
        expect(await handle.result).toEqual(result);
        expect(launch).toHaveBeenCalledTimes(1);
        expect(renew).not.toHaveBeenCalled();
    });

    it('renews and runs again when the source blocked the run', async () => {
        const { handle, launch, renew } = setup([BLOCKED, FOUND]);
        expect(await handle.result).toEqual(FOUND);
        expect(launch).toHaveBeenCalledTimes(2);
        expect(renew).toHaveBeenCalledTimes(1);
    });

    it('runs again only once, even when it is blocked again', async () => {
        const { handle, launch, renew } = setup([BLOCKED, BLOCKED]);
        expect(await handle.result).toEqual(BLOCKED);
        expect(launch).toHaveBeenCalledTimes(2);
        expect(renew).toHaveBeenCalledTimes(1);
    });

    it('says why it could not renew, and does not run again', async () => {
        const error: AniError = { code: 'HELPER_MISSING', raw: 'no docker' };
        const { handle, launch } = setup([BLOCKED], Promise.resolve(error));
        expect(await handle.result).toEqual({ status: 'error', error });
        expect(launch).toHaveBeenCalledTimes(1);
    });

    it('ends at once when it is cancelled while it renews, and does not run again', async () => {
        const { handle, launch, renew } = setup([BLOCKED], new Promise(() => {
            return undefined;
        }));
        await vi.waitFor(() => {
            expect(renew).toHaveBeenCalledTimes(1);
        });
        handle.cancel();
        expect(await handle.result).toEqual({ status: 'cancelled' });
        expect(launch).toHaveBeenCalledTimes(1);
    });

    it('does not run again when it was cancelled just as the blocked run ended', async () => {
        const { handle, launch } = setup([BLOCKED]);
        handle.cancel();
        expect(await handle.result).toEqual({ status: 'cancelled' });
        expect(launch).toHaveBeenCalledTimes(1);
    });

    it('cancels the run that is going on', async () => {
        const { handle, launch, cancels } = setup([BLOCKED, new Promise<AniRunResult<AniRunOutcome>>(() => {
            return undefined;
        })]);
        await vi.waitFor(() => {
            expect(launch).toHaveBeenCalledTimes(2);
        });
        handle.cancel();
        expect(cancels[0]).not.toHaveBeenCalled();
        expect(cancels[1]).toHaveBeenCalledTimes(1);
    });
});
