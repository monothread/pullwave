import { useEffect, useRef, useState } from 'react';
import type { LibraryAnime, SubtitleGenerateManyResponse } from '@shared/anime';
import { useDownloadedEpisodeIds } from '../hooks/useDownloadedEpisodeIds';
import { useTranslator } from '../i18n/useTranslator';
import { useAnimeStore } from '../store/animeStore';
import { useAppStore } from '../store/appStore';
import { isGenerationInQueue } from '../store/subtitleActivity';
import { ConfirmButton } from './ConfirmButton';
import { countText, type CountKeys } from './countText';
import { seasonJobsOf } from './seasonJobs';
import { generateFailureText } from './translateText';

const CONFIRM_KEYS: CountKeys = { one: 'anime.generateJapanese.confirmOne', many: 'anime.generateJapanese.confirm' };

type SetupFailure = Extract<SubtitleGenerateManyResponse, { ok: false }>;

interface SeasonJapaneseGenerationProps {
    anime: LibraryAnime;
}

export function SeasonJapaneseGeneration({ anime }: SeasonJapaneseGenerationProps) {
    const t = useTranslator();
    const ankiEnabled = useAppStore((state) => {
        return state.settings.anki.enabled;
    });
    const updates = useAnimeStore((state) => {
        return state.generationUpdates;
    });
    const playerOpen = useAnimeStore((state) => {
        return state.playing !== null;
    });
    const episodeIds = useDownloadedEpisodeIds(anime);
    const episodeKey = `${String(anime.id)}:${episodeIds.join(',')}`;
    const latestKeyRef = useRef(episodeKey);
    const mountedRef = useRef(true);
    useEffect(() => {
        latestKeyRef.current = episodeKey;
    }, [episodeKey]);
    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);

    const [generatableState, setGeneratableState] = useState<{ key: string; ids: number[] } | null>(null);
    const [startingKey, setStartingKey] = useState<string | null>(null);
    const [failureState, setFailureState] = useState<{ key: string; failure: SetupFailure } | null>(null);
    const [starts, setStarts] = useState(0);
    const { active, finished } = seasonJobsOf(episodeIds, updates, isGenerationInQueue);

    useEffect(() => {
        let current = true;
        if (!ankiEnabled || episodeIds.length === 0) {
            return undefined;
        }
        void window.api
            .listGeneratableEpisodes(episodeIds, 'Japanese')
            .then((found) => {
                if (current) {
                    setGeneratableState({ key: episodeKey, ids: found });
                }
            })
            .catch(() => {
                if (current) {
                    setGeneratableState({ key: episodeKey, ids: [] });
                }
            });
        return () => {
            current = false;
        };
    }, [ankiEnabled, episodeIds, episodeKey, finished.length, playerOpen, starts]);

    const generatable = generatableState?.key === episodeKey ? generatableState.ids : [];
    const starting = startingKey === episodeKey;
    const setupFailure = failureState?.key === episodeKey ? failureState.failure : null;

    async function start(targetIds: readonly number[], targetKey: string): Promise<void> {
        setStartingKey(targetKey);
        try {
            const response = await window.api.generateAnimeSubtitles({
                episodeIds: [...targetIds],
                audioLanguage: 'Japanese',
                language: 'Japanese',
                missingSubtitleLanguage: 'Japanese',
                proofread: true
            });
            if (!mountedRef.current || latestKeyRef.current !== targetKey) {
                return;
            }
            if (!response.ok) {
                setFailureState({ key: targetKey, failure: response });
                return;
            }
            setFailureState(null);
            setStarts((count) => {
                return count + 1;
            });
        } catch {
            if (mountedRef.current && latestKeyRef.current === targetKey) {
                setFailureState({ key: targetKey, failure: { ok: false, reason: 'missing' } });
            }
        } finally {
            if (mountedRef.current) {
                setStartingKey((current) => {
                    return current === targetKey ? null : current;
                });
            }
        }
    }

    if (!ankiEnabled || episodeIds.length === 0 || active || generatable.length === 0) {
        return null;
    }

    const pendingIds = generatable;
    const pendingKey = episodeKey;

    return (
        <>
            <ConfirmButton
                className="btn btn--small"
                ariaLabel={`${t('anime.generateJapanese')}: ${anime.title}`}
                disabled={starting}
                dialog={{
                    title: t('confirm.generateJapanese.title'),
                    message: countText(t, pendingIds.length, CONFIRM_KEYS),
                    confirmLabel: t('anime.generateSeason.start'),
                    cancelLabel: t('anime.generateSeason.cancel')
                }}
                onConfirm={() => {
                    void start(pendingIds, pendingKey);
                }}
            >
                {t('anime.generateJapanese')}
            </ConfirmButton>
            {setupFailure !== null && (
                <span className="field__warning" role="alert">
                    {generateFailureText(setupFailure, t)}
                </span>
            )}
        </>
    );
}
