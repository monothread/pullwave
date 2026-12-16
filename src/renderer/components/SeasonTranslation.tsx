import { useEffect, useState } from 'react';
import type { LibraryAnime, SubtitleTranslatableResponse, SubtitleTranslationJob } from '@shared/anime';
import { useDownloadedEpisodeIds } from '../hooks/useDownloadedEpisodeIds';
import { useTranslationTarget } from '../hooks/useTranslationTarget';
import { useTranslator } from '../i18n/useTranslator';
import { useAnimeStore } from '../store/animeStore';
import { useAppStore } from '../store/appStore';
import { ConfirmButton } from './ConfirmButton';
import { countText, type CountKeys } from './countText';
import { seasonJobsOf } from './seasonJobs';

interface SeasonTranslationProps {
    anime: LibraryAnime;
}

const CONFIRM_KEYS: CountKeys = { one: 'anime.translateSeason.confirmOne', many: 'anime.translateSeason.confirm' };
const FAILED_KEYS: CountKeys = { one: 'anime.translateSeason.failedOne', many: 'anime.translateSeason.failed' };
const SKIPPED_KEYS: CountKeys = { one: 'anime.translateSeason.skippedOne', many: 'anime.translateSeason.skipped' };

const ACTIVE = new Set<SubtitleTranslationJob['status']>(['queued', 'running']);

function isActive(job: SubtitleTranslationJob): boolean {
    return ACTIVE.has(job.status);
}

export function SeasonTranslation({ anime }: SeasonTranslationProps) {
    const t = useTranslator();
    const animeSubtitles = useAppStore((state) => {
        return state.settings.animeSubtitles;
    });
    const appLanguage = useAppStore((state) => {
        return state.settings.language;
    });
    const translationTarget = useTranslationTarget();
    const updates = useAnimeStore((state) => {
        return state.translationUpdates;
    });
    const forgetTranslationUpdates = useAnimeStore((state) => {
        return state.forgetTranslationUpdates;
    });
    const openSubtitleJobs = useAnimeStore((state) => {
        return state.openSubtitleJobs;
    });
    const playerOpen = useAnimeStore((state) => {
        return state.playing !== null;
    });
    const [translatable, setTranslatable] = useState<SubtitleTranslatableResponse | null>(null);
    const episodeIds = useDownloadedEpisodeIds(anime);
    const { active, finished, failedCount } = seasonJobsOf(episodeIds, updates, isActive);
    const skipped = finished.filter((job) => {
        return job.status === 'skipped';
    });
    const skippedLanguage = skipped[0]?.language ?? translatable?.language ?? translationTarget;

    useEffect(() => {
        let current = true;
        if (episodeIds.length === 0) {
            return undefined;
        }
        void window.api.listTranslatableEpisodes(episodeIds).then((found) => {
            if (current) {
                setTranslatable(found);
            }
        });
        return () => {
            current = false;
        };
    }, [episodeIds, animeSubtitles, appLanguage, finished.length, playerOpen]);

    async function start(found: SubtitleTranslatableResponse): Promise<void> {
        forgetTranslationUpdates(episodeIds);
        await window.api.translateAnimeSubtitles({ episodeIds: found.episodeIds, language: found.language });
    }

    if (episodeIds.length === 0) {
        return <p className="field__hint">{t('anime.translateSeason.none')}</p>;
    }
    if (active) {
        return (
            <button type="button" className="btn btn--small btn--primary" data-testid="season-translation-progress" onClick={openSubtitleJobs}>
                {t('anime.translateSeason.seeProgress')}
            </button>
        );
    }
    if (translatable === null) {
        return null;
    }
    return (
        <>
            {translatable.episodeIds.length > 0 && (
                <ConfirmButton
                    className="btn btn--small"
                    ariaLabel={`${t('anime.translateSeason')}: ${anime.title}`}
                    dialog={{
                        title: t('confirm.translateSeason.title'),
                        message: countText(t, translatable.episodeIds.length, CONFIRM_KEYS, { language: translatable.language }),
                        confirmLabel: t('anime.translateSeason.start'),
                        cancelLabel: t('anime.translateSeason.cancel')
                    }}
                    onConfirm={() => {
                        void start(translatable);
                    }}
                >
                    {t('anime.translateSeason')}
                </ConfirmButton>
            )}
            {failedCount > 0 && (
                <span className="field__warning" role="alert">
                    {countText(t, failedCount, FAILED_KEYS)}
                </span>
            )}
            {skipped.length > 0 && (
                <span className="field__hint" role="status" data-testid="season-translation-skipped">
                    {countText(t, skipped.length, SKIPPED_KEYS, { language: skippedLanguage })}
                </span>
            )}
        </>
    );
}
