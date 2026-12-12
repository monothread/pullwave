import { useEffect, useState } from 'react';
import type { LibraryAnime, SubtitleGenerateManyResponse, SubtitleGenerateSetupRequest } from '@shared/anime';
import { useDownloadedEpisodeIds } from '../hooks/useDownloadedEpisodeIds';
import { useTranslator } from '../i18n/useTranslator';
import { useAnimeStore } from '../store/animeStore';
import { isGenerationInQueue } from '../store/subtitleActivity';
import { countText, type CountKeys } from './countText';
import { SeasonGenerateDialog } from './SeasonGenerateDialog';
import { seasonJobsOf } from './seasonJobs';

const FAILED_KEYS: CountKeys = { one: 'anime.generateSeason.failedOne', many: 'anime.generateSeason.failed' };

interface SeasonGenerationProps {
    anime: LibraryAnime;
}

export function SeasonGeneration({ anime }: SeasonGenerationProps) {
    const t = useTranslator();
    const updates = useAnimeStore((state) => {
        return state.generationUpdates;
    });
    const openSubtitleJobs = useAnimeStore((state) => {
        return state.openSubtitleJobs;
    });
    const playerOpen = useAnimeStore((state) => {
        return state.playing !== null;
    });
    const [generatable, setGeneratable] = useState<number[]>([]);
    const [choosing, setChoosing] = useState(false);
    const [starts, setStarts] = useState(0);
    const episodeIds = useDownloadedEpisodeIds(anime);
    const { active, finished, failedCount } = seasonJobsOf(episodeIds, updates, isGenerationInQueue);

    useEffect(() => {
        let current = true;
        if (episodeIds.length === 0) {
            return undefined;
        }
        void window.api.listGeneratableEpisodes(episodeIds).then((found) => {
            if (current) {
                setGeneratable(found);
            }
        });
        return () => {
            current = false;
        };
    }, [episodeIds, finished.length, playerOpen, starts]);

    async function start(request: SubtitleGenerateSetupRequest): Promise<SubtitleGenerateManyResponse> {
        const response = await window.api.generateAnimeSubtitles({ episodeIds: generatable, ...request });
        if (response.ok) {
            setStarts((count) => {
                return count + 1;
            });
        }
        return response;
    }

    if (episodeIds.length === 0) {
        return null;
    }
    if (active) {
        return (
            <button type="button" className="btn btn--small btn--primary" data-testid="season-generation-progress" onClick={openSubtitleJobs}>
                {t('anime.generateSeason.seeProgress')}
            </button>
        );
    }
    return (
        <>
            {generatable.length > 0 && (
                <button
                    type="button"
                    className="btn btn--small"
                    aria-label={`${t('anime.generateSeason')}: ${anime.title}`}
                    onClick={() => {
                        setChoosing(true);
                    }}
                >
                    {t('anime.generateSeason')}
                </button>
            )}
            {failedCount > 0 && (
                <>
                    <span className="field__warning" role="alert">
                        {countText(t, failedCount, FAILED_KEYS)}
                    </span>
                    <button type="button" className="btn btn--small btn--ghost" onClick={openSubtitleJobs}>
                        {t('anime.generateSeason.seeFailures')}
                    </button>
                </>
            )}
            {choosing && (
                <SeasonGenerateDialog
                    count={generatable.length}
                    onConfirm={start}
                    onClose={() => {
                        setChoosing(false);
                    }}
                />
            )}
        </>
    );
}
