// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import type { LibraryAnime } from '@shared/anime';
import { useDownloadedEpisodeIds } from '@renderer/hooks/useDownloadedEpisodeIds';
import { makeAnime, makeEpisode } from '../../helpers/animeFixtures';

function render(anime: LibraryAnime) {
    return renderHook(
        (props: { anime: LibraryAnime }) => {
            return useDownloadedEpisodeIds(props.anime);
        },
        { initialProps: { anime } }
    );
}

describe('useDownloadedEpisodeIds', () => {
    it('gives the ids of the downloaded episodes, in the order of the season', () => {
        const anime = makeAnime([
            makeEpisode({ id: 7, number: '1' }),
            makeEpisode({ id: 3, number: '2', status: 'queued', filePath: null }),
            makeEpisode({ id: 5, number: '3' }),
            makeEpisode({ id: 9, number: '4', status: 'error', filePath: null })
        ]);
        expect(render(anime).result.current).toEqual([7, 5]);
    });

    it('is empty when no episode is downloaded', () => {
        expect(render(makeAnime([makeEpisode({ id: 3, status: 'queued', filePath: null })])).result.current).toEqual([]);
        expect(render(makeAnime([])).result.current).toEqual([]);
    });

    it('keeps the same list while the downloaded episodes stay the same, and gives a new one when they change', () => {
        const first = makeAnime([makeEpisode({ id: 1, number: '1' }), makeEpisode({ id: 2, number: '2', status: 'queued', filePath: null })]);
        const { result, rerender } = render(first);
        const before = result.current;
        rerender({ anime: makeAnime([makeEpisode({ id: 1, number: '1' }), makeEpisode({ id: 2, number: '2', status: 'error', filePath: null })]) });
        expect(result.current).toBe(before);
        rerender({ anime: makeAnime([makeEpisode({ id: 1, number: '1' }), makeEpisode({ id: 2, number: '2' })]) });
        expect(result.current).toEqual([1, 2]);
        expect(result.current).not.toBe(before);
    });
});
