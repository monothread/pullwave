import type { AniRunResult } from '@shared/anime';
import { ANIME_GONE } from '@main/services/aniAnimeChoice';
import type { AniRunHandle, AniRunOutcome } from '@main/services/aniCliRunner';
import { runInWiderSearch } from '@main/services/aniWiderRun';

function ended(output: string, exitCode = 1): AniRunResult<AniRunOutcome> {
    return { status: 'done', value: { exitCode, output, menuChoices: [], destination: null, moreResults: false, downloadFailed: false, server: null } };
}

const GONE = ended(`${ANIME_GONE}\nInvalid anime selection\n`);
const FOUND = ended('found', 0);

function runOf(result: AniRunResult<AniRunOutcome> | Promise<AniRunResult<AniRunOutcome>>) {
    const cancel = vi.fn();
    const launch = vi.fn((): AniRunHandle => {
        return { result: Promise.resolve(result), cancel };
    });
    return { launch, cancel };
}

describe('runInWiderSearch', () => {
    it.each<[string, AniRunResult<AniRunOutcome>]>([
        ['worked', FOUND],
        ['worked although it printed the words', ended(ANIME_GONE, 0)],
        ['failed for another reason', ended('No sources found for sub!')],
        ['could not start', { status: 'error', error: { code: 'BINARY_MISSING', raw: 'ENOENT' } }],
        ['was cancelled', { status: 'cancelled' }]
    ])('gives the result of a run that %s, without another search', async (_case, result) => {
        const wider = runOf(FOUND);
        expect(await runInWiderSearch(runOf(result).launch, wider.launch).result).toEqual(result);
        expect(wider.launch).not.toHaveBeenCalled();
    });

    it('looks for the anime in the whole search when it is not in the first results, once', async () => {
        const first = runOf(GONE);
        const wider = runOf(GONE);
        expect(await runInWiderSearch(first.launch, wider.launch).result).toEqual(GONE);
        expect(first.launch).toHaveBeenCalledTimes(1);
        expect(wider.launch).toHaveBeenCalledTimes(1);
        expect(await runInWiderSearch(runOf(GONE).launch, runOf(FOUND).launch).result).toEqual(FOUND);
    });

    it('cancels the run that is going on, and starts no other after it', async () => {
        const first = runOf(GONE);
        const wider = runOf(FOUND);
        const handle = runInWiderSearch(first.launch, wider.launch);
        handle.cancel();
        expect(await handle.result).toEqual({ status: 'cancelled' });
        expect(first.cancel).toHaveBeenCalledTimes(1);
        expect(wider.launch).not.toHaveBeenCalled();

        const pending = runOf(new Promise(() => {
            return undefined;
        }));
        const second = runInWiderSearch(runOf(GONE).launch, pending.launch);
        await vi.waitFor(() => {
            expect(pending.launch).toHaveBeenCalledTimes(1);
        });
        second.cancel();
        expect(pending.cancel).toHaveBeenCalledTimes(1);
    });
});
