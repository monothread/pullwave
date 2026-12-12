import { useMemo } from 'react';
import type { LibraryAnime } from '@shared/anime';

const SEPARATOR = ',';

function downloadedKeyOf(anime: LibraryAnime): string {
    const ids: number[] = [];
    anime.episodes.forEach((episode) => {
        if (episode.status === 'done') {
            ids.push(episode.id);
        }
    });
    return ids.join(SEPARATOR);
}

export function useDownloadedEpisodeIds(anime: LibraryAnime): number[] {
    const key = downloadedKeyOf(anime);
    return useMemo(() => {
        return key.length === 0 ? [] : key.split(SEPARATOR).map(Number);
    }, [key]);
}
