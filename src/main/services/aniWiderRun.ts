import type { AniRunResult } from '@shared/anime';
import { ANIME_GONE } from './aniAnimeChoice';
import type { AniRunHandle, AniRunOutcome } from './aniCliRunner';

function isAnimeGone(result: AniRunResult<AniRunOutcome>): boolean {
    return result.status === 'done' && result.value.exitCode !== 0 && result.value.output.includes(ANIME_GONE);
}

export function runInWiderSearch(launch: () => AniRunHandle, launchWider: () => AniRunHandle): AniRunHandle {
    let cancelled = false;
    let running = launch();

    const run = async (): Promise<AniRunResult<AniRunOutcome>> => {
        const first = await running.result;
        if (!isAnimeGone(first)) {
            return first;
        }
        if (cancelled) {
            return { status: 'cancelled' };
        }
        running = launchWider();
        return running.result;
    };

    return {
        result: run(),
        cancel: (): void => {
            cancelled = true;
            running.cancel();
        }
    };
}
