import { useEffect } from 'react';
import { LOCAL_MANGA_SOURCE_ID } from '@shared/manga';
import { isWrittenIn } from '@shared/subtitleTarget';
import { useMangaStore } from '../store/mangaStore';
import { useMangaTranslationTarget } from './useMangaTranslationTarget';

export function useNeedsTranslation(sourceId: string | null): boolean {
    const target = useMangaTranslationTarget();
    const sourceLanguage = useMangaStore((state) => {
        return state.browse.sources.find((source) => {
            return source.id === sourceId;
        })?.lang;
    });
    const sourcesStatus = useMangaStore((state) => {
        return state.browse.sourcesStatus;
    });
    const server = useMangaStore((state) => {
        return state.status.server;
    });
    const loadSources = useMangaStore((state) => {
        return state.loadSources;
    });
    useEffect(() => {
        if (server === 'running' && sourcesStatus === 'idle' && useMangaStore.getState().browse.sourcesStatus === 'idle') {
            void loadSources();
        }
    }, [server, sourcesStatus, loadSources]);

    if (sourceLanguage !== undefined) {
        return !isWrittenIn(sourceLanguage, target);
    }
    const cannotBeKnown = sourceId === null || sourceId === LOCAL_MANGA_SOURCE_ID || server === 'error';
    return cannotBeKnown || sourcesStatus === 'ready' || sourcesStatus === 'error';
}
