import { IncrementalItems } from './IncrementalItems';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { AnimeAiringOverride, AnimeEpisodeRecord, LibraryAnime } from '@shared/anime';
import type { MessageKey, Translator } from '@shared/i18n';
import { useTranslator } from '../i18n/useTranslator';
import { useAnimeStore } from '../store/animeStore';
import { animeErrorReport, animeStatusKey, downloadedCount, foldText, groupLibrary, isNewEpisode, newEpisodeCount, resumePosition, seasonContinueTarget, seasonLabel, type LibraryGroup } from './animeText';
import { AnimeCover } from './AnimeCover';
import { SeriesCover } from './SeriesCover';
import { AnimeRemove } from './AnimeRemove';
import { ConfirmButton } from './ConfirmButton';
import { cleanSeasonName, cleanSeriesName, foldSeries, isValidSeason, MAX_SEASON, MAX_SEASON_NAME_LENGTH, sameSeries, willShiftSeasons } from '@shared/series';
import { NumberField, SelectField, TextField } from './fields';
import { formatBytes, formatDuration } from './jobStatus';
import { RowLink } from './RowLink';
import { SeasonGeneration } from './SeasonGeneration';
import { SeasonJapaneseGeneration } from './SeasonJapaneseGeneration';
import { SeasonTranslation } from './SeasonTranslation';
import { SeriesMenu } from './SeriesMenu';
import { ErrorNotice } from './ErrorNotice';
import { LibraryCard } from '../library/LibraryCard';
import { LibraryControls } from '../library/LibraryControls';
import { AnimeLibrarySpotlight } from '../library/LibrarySpotlights';
import { animeGroupComplete, animeLastArrival, animeLastSeen, animeNews, sortGroups, type LibraryFilter } from '../spotlight/spotlightData';
import { animeListKey, inListOrder, useAnimeLibrarySort, useListOrder } from '../store/sortPrefsStore';
import { ListOrderSelect } from './ListOrderSelect';
import { WatchedMark } from './WatchedMark';
import { useAppTimeZone } from '../hooks/useAppTimeZone';
import { NotFound } from './NotFound';


function NewEpisodesBadge({ count, t }: { count: number; t: Translator }) {
    return (
        <span className="badge badge--new" data-testid="anime-new-episodes">
            {count === 1 ? t('anime.library.newEpisode') : t('anime.library.newEpisodes', { count })}
        </span>
    );
}

interface EpisodeRowProps {
    anime: LibraryAnime;
    episode: AnimeEpisodeRecord;
    t: Translator;
}

function episodeMeta(episode: AnimeEpisodeRecord, t: Translator): string {
    const parts: string[] = [t(animeStatusKey(episode.status))];
    if (episode.sizeBytes !== null) {
        parts.push(formatBytes(episode.sizeBytes));
    }
    const resume = resumePosition(episode);
    if (!episode.watched && resume !== null) {
        parts.push(t('anime.resume', { time: formatDuration(resume) }));
    }
    return parts.join(' · ');
}

function EpisodeRow({ anime, episode, t }: EpisodeRowProps) {
    const timeZone = useAppTimeZone();
    const play = useAnimeStore((state) => {
        return state.play;
    });
    const retryJob = useAnimeStore((state) => {
        return state.retryJob;
    });
    const redownloadEpisode = useAnimeStore((state) => {
        return state.redownloadEpisode;
    });
    const resumeJob = useAnimeStore((state) => {
        return state.resumeJob;
    });
    const cancelJob = useAnimeStore((state) => {
        return state.cancelJob;
    });
    const setWatched = useAnimeStore((state) => {
        return state.setWatched;
    });
    const label = t('anime.episode', { number: episode.number });
    const openable = episode.status === 'done' && !episode.fileMissing && episode.volumeOffline !== true;
    const silent = episode.status === 'done' && !episode.fileMissing && episode.volumeOffline !== true && episode.noAudio;

    return (
        <li
            className={`history__item${episode.status === 'error' || episode.fileMissing || silent ? ' history__item--error' : ''}${episode.volumeOffline === true ? ' storage__item-card--offline' : ''}${episode.watched ? ' history__item--watched' : ''}${openable ? ' row--link' : ''}`}
            data-testid="anime-episode"
        >
            <div className="history__main">
                <span className="history__title">
                    {episode.watched && <WatchedMark label={t('anime.watched')} />}
                    {openable ? (
                        <RowLink
                            label={`${t('anime.play')}: ${anime.title} ${label}`}
                            onClick={() => {
                                play(anime.id, episode.id);
                            }}
                        >
                            {label}
                        </RowLink>
                    ) : (
                        label
                    )}
                    {isNewEpisode(episode, undefined, timeZone) && (
                        <span className="badge badge--new" data-testid="anime-episode-new">
                            {t('anime.episode.new')}
                        </span>
                    )}
                    {episode.volumeOffline === true && (
                        <span className="badge storage__badge--warn" data-testid="anime-episode-offline" title={t('storage.offline.hint')}>
                            {t('storage.badge.offline')}
                        </span>
                    )}
                    {episode.fileMissing && episode.volumeOffline !== true && (
                        <span className="missing-mark" role="img" aria-label={t('anime.fileMissing')} title={t('anime.fileMissing.hint')}>
                            !
                        </span>
                    )}
                    {silent && (
                        <span className="missing-mark" role="img" aria-label={t('anime.noAudio')} title={t('anime.noAudio.hint')}>
                            !
                        </span>
                    )}
                </span>
                <span className="history__meta">{episodeMeta(episode, t)}</span>
                {episode.error && (
                    <span className="history__meta">
                        <ErrorNotice report={animeErrorReport(t, episode.error)} />
                    </span>
                )}
            </div>
            <span className="anime__actions">
                {episode.status === 'done' && episode.fileMissing && (
                    <button
                        type="button"
                        className="btn btn--small btn--primary"
                        aria-label={`${t('anime.fileMissing.redownload')}: ${anime.title} ${label}`}
                        onClick={() => {
                            void redownloadEpisode(episode.id);
                        }}
                    >
                        {t('anime.fileMissing.redownload')}
                    </button>
                )}
                {silent && (
                    <ConfirmButton
                        className="btn btn--small btn--primary"
                        ariaLabel={`${t('anime.fileMissing.redownload')}: ${anime.title} ${label}`}
                        dialog={{ title: t('anime.noAudio.redownload.title'), message: t('anime.noAudio.redownload.message'), confirmLabel: t('anime.fileMissing.redownload'), cancelLabel: t('confirm.back') }}
                        onConfirm={() => {
                            void redownloadEpisode(episode.id);
                        }}
                    >
                        {t('anime.fileMissing.redownload')}
                    </ConfirmButton>
                )}
                {episode.status === 'done' && (
                    <>
                        <button
                            type="button"
                            className="btn btn--small"
                            aria-pressed={episode.watched}
                            aria-label={`${t(episode.watched ? 'anime.markUnwatched' : 'anime.markWatched')}: ${anime.title} ${label}`}
                            onClick={() => {
                                void setWatched(episode.id, !episode.watched);
                            }}
                        >
                            {t(episode.watched ? 'anime.markUnwatched' : 'anime.markWatched')}
                        </button>
                    </>
                )}
                {episode.status === 'paused' && (
                    <>
                        <button
                            type="button"
                            className="btn btn--small btn--primary"
                            aria-label={`${t('anime.job.resume')}: ${anime.title} ${label}`}
                            onClick={() => {
                                void resumeJob(episode.id);
                            }}
                        >
                            {t('anime.job.resume')}
                        </button>
                        <ConfirmButton
                            className="btn btn--small btn--hot"
                            ariaLabel={`${t('anime.job.cancel')}: ${anime.title} ${label}`}
                            dialog={{ title: t('confirm.jobCancel.title'), message: t('confirm.jobCancel.message'), confirmLabel: t('anime.job.cancel'), cancelLabel: t('confirm.back') }}
                            onConfirm={() => {
                                void cancelJob(episode.id);
                            }}
                        >
                            {t('anime.job.cancel')}
                        </ConfirmButton>
                    </>
                )}
                {episode.status === 'idle' && (
                    <button
                        type="button"
                        className="btn btn--small btn--primary"
                        aria-label={`${t('anime.episode.download')}: ${anime.title} ${label}`}
                        onClick={() => {
                            void retryJob(episode.id);
                        }}
                    >
                        {t('anime.episode.download')}
                    </button>
                )}
                {(episode.status === 'error' || episode.status === 'cancelled') && (
                    <button
                        type="button"
                        className="btn btn--small"
                        aria-label={`${t('anime.job.retry')}: ${anime.title} ${label}`}
                        onClick={() => {
                            void retryJob(episode.id);
                        }}
                    >
                        {t('anime.job.retry')}
                    </button>
                )}
            </span>
        </li>
    );
}

function SeasonEditor({ anime, series, otherOrders, t, onClose }: { anime: LibraryAnime; series: string; otherOrders: readonly number[]; t: Translator; onClose: () => void }) {
    const setSeries = useAnimeStore((state) => {
        return state.setSeries;
    });
    const [season, setSeason] = useState(anime.season ?? 1);
    const [seasonName, setSeasonName] = useState(anime.seasonName ?? '');
    const [problem, setProblem] = useState<string | null>(null);
    const { shifts, overflow } = willShiftSeasons(otherOrders, season);
    const overflowMessage = t('anime.series.error.overflow', { max: MAX_SEASON });

    async function save(): Promise<void> {
        const name = cleanSeasonName(seasonName);
        if (!isValidSeason(season) || name === undefined) {
            setProblem(t('anime.season.error.invalid'));
            return;
        }
        if (overflow) {
            setProblem(overflowMessage);
            return;
        }
        const response = await setSeries(anime.id, series, season, name);
        if (response.ok) {
            onClose();
            return;
        }
        setProblem(response.reason === 'season-overflow' ? overflowMessage : t('anime.season.error.invalid'));
    }

    return (
        <div className="series-editor" role="group" aria-label={`${t('anime.season.edit')}: ${anime.title}`}>
            <div className="field-row series-name" title={t('anime.series.nameHint')}>
                <TextField
                    label={t('anime.season.name')}
                    value={seasonName}
                    placeholder={t('anime.season.namePlaceholder', { number: season })}
                    onChange={(value) => {
                        setSeasonName(value.slice(0, MAX_SEASON_NAME_LENGTH));
                        setProblem(null);
                    }}
                />
            </div>
            <div className="field-row series-fields">
                <NumberField
                    label={t('anime.season.label')}
                    value={season}
                    min={1}
                    max={MAX_SEASON}
                    onChange={(value) => {
                        setSeason(value);
                        setProblem(null);
                    }}
                />
            </div>
            {overflow && (
                <p className="field__warning" role="alert">
                    {overflowMessage}
                </p>
            )}
            {shifts && !overflow && (
                <p className="field__hint" role="status">
                    {t('anime.series.notice.shift', { order: season })}
                </p>
            )}
            {problem !== null && !(overflow && problem === overflowMessage) && (
                <p className="field__warning" role="alert">
                    {problem}
                </p>
            )}
            <div className="job__actions">
                <button
                    type="button"
                    className="btn btn--small btn--primary"
                    disabled={overflow}
                    onClick={() => {
                        void save();
                    }}
                >
                    {t('anime.series.save')}
                </button>
                <button type="button" className="btn btn--small btn--ghost" onClick={onClose}>
                    {t('anime.series.cancel')}
                </button>
            </div>
        </div>
    );
}

function DownloadSeasonButton({ anime, t }: { anime: LibraryAnime; t: Translator }) {
    const downloadMissing = useAnimeStore((state) => {
        return state.downloadMissing;
    });
    if (!hasMissingInAnime(anime)) {
        return null;
    }
    return (
        <button
            type="button"
            className="btn btn--small"
            aria-label={`${t('anime.season.downloadAll')}: ${anime.title}`}
            onClick={() => {
                void downloadMissing([anime.id]);
            }}
        >
            {t('anime.season.downloadAll')}
        </button>
    );
}

function SourceButton({ anime, t }: { anime: LibraryAnime; t: Translator }) {
    const openLibraryAnime = useAnimeStore((state) => {
        return state.openLibraryAnime;
    });
    return (
        <button
            type="button"
            className="btn btn--small btn--primary"
            aria-label={`${t('anime.library.source')}: ${anime.title}`}
            onClick={() => {
                void openLibraryAnime(anime);
            }}
        >
            {t('anime.library.source')}
        </button>
    );
}

function seasonProgress(anime: LibraryAnime, t: Translator): string {
    return t('anime.library.progress', { done: downloadedCount(anime), total: anime.episodes.length });
}

function SeasonCard({ anime, t, onOpen }: { anime: LibraryAnime; t: Translator; onOpen: () => void }) {
    const timeZone = useAppTimeZone();
    const focused = useAnimeStore((state) => {
        return state.libraryFocus === anime.id;
    });
    const card = useRef<HTMLElement | null>(null);
    const newCount = newEpisodeCount(anime, undefined, timeZone);

    useEffect(() => {
        if (focused) {
            card.current?.scrollIntoView?.({ block: 'center' });
        }
    }, [focused]);

    return (
        <section ref={card} className="series__season season-card cover-card row--link" data-testid="anime-season">
            <span className="season__cover" data-testid="anime-season-cover">
                <AnimeCover title={anime.title} />
            </span>
            <div className="cover-card__body">
                <div className="season-card__top">
                    <span className="season__chip" title={seasonLabel(anime, t)}>
                        {seasonLabel(anime, t)}
                    </span>
                </div>
                <h4 className="season__title">
                    <RowLink label={`${t('anime.library.show')}: ${anime.title}`} title={anime.title} onClick={onOpen}>
                        {anime.title}
                    </RowLink>
                </h4>
                <div className="cover-card__footer">
                    <span className="job__badges">
                        <span className="season__meta">{seasonProgress(anime, t)}</span>
                        {anime.airing.complete && (
                            <span className="badge badge--done" data-testid="anime-complete" title={t('anime.airing.badge.hint')}>
                                {t('anime.airing.badge')}
                            </span>
                        )}
                        {newCount > 0 && <NewEpisodesBadge count={newCount} t={t} />}
                    </span>
                    <div className="job__actions library__footer">
                        <DownloadSeasonButton anime={anime} t={t} />
                        <SourceButton anime={anime} t={t} />
                    </div>
                </div>
            </div>
        </section>
    );
}

const NO_MATCH_MESSAGES: Record<LibraryFilter, MessageKey> = {
    all: 'anime.library.search.none',
    news: 'library.filter.noNews',
    complete: 'library.filter.noComplete',
    ongoing: 'library.filter.noOngoing'
};

type AiringChoice = 'auto' | AnimeAiringOverride;
const AIRING_CHOICES: readonly AiringChoice[] = ['auto', 'complete', 'ongoing'];

function AiringField({ anime, t }: { anime: LibraryAnime; t: Translator }) {
    const setAiring = useAnimeStore((state) => {
        return state.setAiring;
    });
    const automatic = t(anime.airing.status === null ? 'anime.airing.auto.unknown' : anime.airing.status === 'finished' ? 'anime.airing.auto.finished' : 'anime.airing.auto.ongoing');
    const labels: Record<AiringChoice, string> = { auto: automatic, complete: t('anime.airing.complete'), ongoing: t('anime.airing.ongoing') };
    return (
        <SelectField
            label={t('anime.airing.label')}
            value={anime.airing.override ?? 'auto'}
            options={AIRING_CHOICES}
            formatOption={(choice) => {
                return labels[choice];
            }}
            hint={t('anime.airing.hint')}
            onChange={(choice) => {
                void setAiring(anime.id, choice === 'auto' ? null : choice);
            }}
        />
    );
}

function ContinueWatchingButton({ anime, t }: { anime: LibraryAnime; t: Translator }) {
    const library = useAnimeStore((state) => {
        return state.library;
    });
    const history = useAnimeStore((state) => {
        return state.history;
    });
    const play = useAnimeStore((state) => {
        return state.play;
    });
    const target = seasonContinueTarget(library, anime, history);
    if (target === null) {
        return null;
    }
    const { playable } = target;
    return (
        <button
            type="button"
            className="btn btn--small btn--primary"
            onClick={() => {
                play(playable.anime.id, playable.episode.id);
            }}
        >
            {t(target.started ? 'anime.season.continue' : 'anime.season.start')}
        </button>
    );
}

function SeasonView({ anime, seriesName, otherOrders, t, onBack }: { anime: LibraryAnime; seriesName: string; otherOrders: readonly number[]; t: Translator; onBack: () => void }) {
    const removeAnime = useAnimeStore((state) => {
        return state.removeAnime;
    });
    const [editing, setEditing] = useState(false);
    const orderKey = animeListKey(anime.title);
    const [episodeOrder] = useListOrder('episodes', orderKey);

    const edit = anime.series !== null && (
        <button
            type="button"
            className="btn btn--small"
            aria-expanded={editing}
            aria-label={`${t('anime.season.edit')}: ${anime.title}`}
            onClick={() => {
                setEditing(!editing);
            }}
        >
            {t('anime.season.edit')}
        </button>
    );

    return (
        <section className="library__view" aria-label={anime.title} data-testid="season-view">
            <div className="queue__toolbar">
                <button type="button" className="btn btn--small btn--ghost" onClick={onBack}>
                    {t('anime.back')}
                </button>
                <span className="section-label">{seriesName}</span>
            </div>
            <article className="job job--done series detail">
                <div className="detail__art">
                    <AnimeCover title={anime.title} />
                </div>
                <header className="job__head">
                    <h3 className="series__title" title={anime.title}>
                        {anime.title}
                    </h3>
                    <span className="job__badges">
                        <span className="season__chip" title={seasonLabel(anime, t)}>
                            {seasonLabel(anime, t)}
                        </span>
                        <span className="season__meta">{seasonProgress(anime, t)}</span>
                        <DownloadSeasonButton anime={anime} t={t} />
                        <SourceButton anime={anime} t={t} />
                    </span>
                </header>
                <AiringField anime={anime} t={t} />
                <div className="job__actions">
                    <ContinueWatchingButton anime={anime} t={t} />
                    {edit}
                    <SeasonTranslation anime={anime} />
                    <SeasonGeneration anime={anime} />
                    <SeasonJapaneseGeneration anime={anime} />
                    <AnimeRemove
                        label={t('anime.remove.anime')}
                        ariaLabel={`${t('anime.remove.anime')}: ${anime.title}`}
                        title={t('confirm.animeRemove.title', { name: anime.title })}
                        message={t('confirm.animeRemove.message')}
                        blocked={sameSeries(anime.title, seriesName) ? t('anime.remove.blocked') : undefined}
                        onRemove={() => {
                            void removeAnime(anime.id);
                        }}
                    />
                </div>
                {editing && anime.series !== null && (
                    <SeasonEditor
                        anime={anime}
                        series={anime.series}
                        otherOrders={otherOrders}
                        t={t}
                        onClose={() => {
                            setEditing(false);
                        }}
                    />
                )}
                <div className="list-order-bar">
                    <ListOrderSelect kind="episodes" itemKey={orderKey} />
                </div>
                <ul className="episode-cards">
                    <IncrementalItems items={inListOrder(anime.episodes, episodeOrder)} listKey={`anime-episodes:${String(anime.id)}`} end="li" renderItem={(episode) => {
                        return <EpisodeRow key={episode.id} anime={anime} episode={episode} t={t} />;
                    }} />
                </ul>
            </article>
        </section>
    );
}

function seasonsText(group: LibraryGroup, t: Translator): string {
    return group.entries.length === 1 ? t('anime.series.seasonOne') : t('anime.series.seasons', { count: group.entries.length });
}

function hasMissingInAnime(anime: LibraryAnime): boolean {
    return anime.episodes.some((episode) => {
        return episode.status !== 'done' && episode.status !== 'queued' && episode.status !== 'downloading';
    });
}

function hasMissingEpisodes(group: LibraryGroup): boolean {
    return group.entries.some(hasMissingInAnime);
}

function newEpisodesOf(group: LibraryGroup, timeZone: string): number {
    return group.entries.reduce((total, anime) => {
        return total + newEpisodeCount(anime, undefined, timeZone);
    }, 0);
}

function seasonTitles(group: LibraryGroup): string[] {
    return group.entries.map((anime) => {
        return anime.title;
    });
}

function SeriesCard({ group, t, onOpen }: { group: LibraryGroup; t: Translator; onOpen: () => void }) {
    const timeZone = useAppTimeZone();
    const removeAnime = useAnimeStore((state) => {
        return state.removeAnime;
    });
    const name = group.series;
    const newCount = newEpisodesOf(group, timeZone);

    return (
        <LibraryCard
            as="article"
            className="library__card"
            testId="anime-card"
            ariaLabel={name}
            cover={<SeriesCover titles={seasonTitles(group)} name={name} />}
            title={name}
            openLabel={`${t('anime.series.open')}: ${name}`}
            onOpen={onOpen}
            badges={
                <>
                    <span className="badge">{seasonsText(group, t)}</span>
                    {newCount > 0 && <NewEpisodesBadge count={newCount} t={t} />}
                </>
            }
            actions={
                <AnimeRemove
                    label={t('anime.series.remove')}
                    ariaLabel={`${t('anime.series.remove')}: ${name}`}
                    title={t('confirm.animeSeriesRemove.title', { name })}
                    message={t('confirm.animeSeriesRemove.message')}
                    onRemove={() => {
                        void group.entries.reduce(async (previous, anime) => {
                            await previous;
                            await removeAnime(anime.id);
                        }, Promise.resolve());
                    }}
                />
            }
        />
    );
}

function SeriesRename({ group, t, onClose, onRenamed }: { group: LibraryGroup; t: Translator; onClose: () => void; onRenamed: (name: string) => void }) {
    const renameSeries = useAnimeStore((state) => {
        return state.renameSeries;
    });
    const [name, setName] = useState(group.series);
    const [problem, setProblem] = useState<string | null>(null);

    async function save(): Promise<void> {
        const cleaned = cleanSeriesName(name);
        if (cleaned === null) {
            setProblem(t('anime.series.error.name'));
            return;
        }
        const response = await renameSeries(
            group.entries.map((anime) => {
                return anime.id;
            }),
            cleaned
        );
        if (response.ok) {
            onRenamed(cleaned);
            return;
        }
        setProblem(
            response.reason === 'season-taken'
                ? t('anime.series.error.renameTaken', { order: response.season, anime: response.anime, series: cleaned, suggested: response.suggested })
                : t('anime.series.error.name')
        );
    }

    return (
        <div className="series-editor" role="group" aria-label={`${t('anime.series.rename')}: ${group.series}`}>
            <TextField label={t('anime.series.rename.label')} value={name} onChange={setName} />
            {problem !== null && (
                <p className="field__warning" role="alert">
                    {problem}
                </p>
            )}
            <div className="job__actions">
                <button
                    type="button"
                    className="btn btn--small btn--primary"
                    onClick={() => {
                        void save();
                    }}
                >
                    {t('anime.series.save')}
                </button>
                <button type="button" className="btn btn--small btn--ghost" onClick={onClose}>
                    {t('anime.series.cancel')}
                </button>
            </div>
        </div>
    );
}

function SeriesView({ group, t, onBack, onRenamed }: { group: LibraryGroup; t: Translator; onBack: () => void; onRenamed: (name: string) => void }) {
    const removeAnime = useAnimeStore((state) => {
        return state.removeAnime;
    });
    const downloadMissing = useAnimeStore((state) => {
        return state.downloadMissing;
    });
    const [renaming, setRenaming] = useState(false);
    const openSeasonId = useAnimeStore((state) => {
        return state.librarySeason;
    });
    const showSeason = useAnimeStore((state) => {
        return state.openSeason;
    });
    const hideSeason = useAnimeStore((state) => {
        return state.closeSeason;
    });
    const name = group.series;
    const openSeason = group.entries.find((anime) => {
        return anime.id === openSeasonId;
    });
    const downloaded = group.entries.find((anime) => {
        return downloadedCount(anime) > 0;
    });
    if (openSeason) {
        const otherOrders = group.entries.flatMap((entry) => {
            return entry.id !== openSeason.id && entry.season !== null ? [entry.season] : [];
        });
        return (
            <SeasonView
                anime={openSeason}
                seriesName={name}
                otherOrders={otherOrders}
                t={t}
                onBack={() => {
                    hideSeason();
                }}
            />
        );
    }
    return (
        <section className="library__view" aria-label={name}>
            <div className="queue__toolbar">
                <button type="button" className="btn btn--small btn--ghost" onClick={onBack}>
                    {t('anime.library.back')}
                </button>
                <span className="section-label">{name}</span>
            </div>
            <article className="job job--done series detail series--overview" data-testid="series-view">
                <header className="job__head">
                    <h3 className="series__title" title={name}>
                        {name}
                    </h3>
                    <span className="job__badges">
                        {hasMissingEpisodes(group) && (
                            <button
                                type="button"
                                className="btn btn--small btn--primary"
                                aria-label={`${t('anime.series.downloadAll')}: ${name}`}
                                onClick={() => {
                                    void downloadMissing(
                                        group.entries.map((anime) => {
                                            return anime.id;
                                        })
                                    );
                                }}
                            >
                                {t('anime.series.downloadAll')}
                            </button>
                        )}
                        <span className="badge">{seasonsText(group, t)}</span>
                        {downloaded && (
                            <button
                                type="button"
                                className="btn btn--small"
                                aria-label={`${t('anime.openFolder')}: ${name}`}
                                onClick={() => {
                                    void window.api.openAnimeSeriesFolder(downloaded.id);
                                }}
                            >
                                {t('anime.openFolder')}
                            </button>
                        )}
                        <SeriesMenu
                            name={name}
                            onRename={() => {
                                setRenaming(true);
                            }}
                            confirmation={{ title: t('confirm.animeSeriesRemove.title', { name }), message: t('confirm.animeSeriesRemove.message'), confirmLabel: t('manga.remove.confirm'), cancelLabel: t('manga.remove.cancel') }}
                            onRemove={() => {
                                void group.entries.reduce(async (previous, anime) => {
                                    await previous;
                                    await removeAnime(anime.id);
                                }, Promise.resolve());
                            }}
                        />
                    </span>
                </header>
                {renaming && (
                    <SeriesRename
                        group={group}
                        t={t}
                        onClose={() => {
                            setRenaming(false);
                        }}
                        onRenamed={(renamed) => {
                            setRenaming(false);
                            onRenamed(renamed);
                        }}
                    />
                )}
                <div className="cover-grid season-grid">
                    {group.entries.map((anime) => {
                        return (
                            <SeasonCard
                                key={anime.id}
                                anime={anime}
                                t={t}
                                onOpen={() => {
                                    showSeason(anime.id);
                                }}
                            />
                        );
                    })}
                </div>
            </article>
        </section>
    );
}

export function AnimeLibrary() {
    const t = useTranslator();
    const library = useAnimeStore((state) => {
        return state.library;
    });
    const importLibrary = useAnimeStore((state) => {
        return state.importLibrary;
    });
    const history = useAnimeStore((state) => {
        return state.history;
    });
    const [search, setSearch] = useState('');
    const [filter, setFilter] = useState<LibraryFilter>('all');
    const [sort, setSort] = useAnimeLibrarySort(filter);
    const [openedAt] = useState(() => {
        return Date.now();
    });
    const openKey = useAnimeStore((state) => {
        return state.librarySeries;
    });
    const openSeries = useAnimeStore((state) => {
        return state.openSeries;
    });
    const closeSeries = useAnimeStore((state) => {
        return state.closeSeries;
    });

    const allGroups = useMemo(() => {
        return groupLibrary(library);
    }, [library]);
    const openGroup = useMemo(() => {
        return openKey === null
            ? undefined
            : allGroups.find((group) => {
                  return group.key === openKey;
              });
    }, [allGroups, openKey]);
    const visibleGroups = useMemo(() => {
        const trimmed = search.trim();
        if (trimmed.length === 0) {
            return allGroups;
        }
        const folded = foldText(trimmed);
        const shown = library.filter((anime) => {
            return foldText(anime.title).includes(folded) || (anime.series !== null && foldText(anime.series).includes(folded));
        });
        return groupLibrary(shown);
    }, [allGroups, library, search]);
    const filtered = useMemo(() => {
        const news: LibraryGroup[] = [];
        const ongoing: LibraryGroup[] = [];
        const complete: LibraryGroup[] = [];
        visibleGroups.forEach((group) => {
            if (animeNews(group.entries, openedAt).count > 0) {
                news.push(group);
            }
            if (animeGroupComplete(group.entries)) {
                complete.push(group);
            } else {
                ongoing.push(group);
            }
        });
        const byFilter: Record<LibraryFilter, LibraryGroup[]> = {
            all: visibleGroups,
            news,
            ongoing,
            complete
        };
        return {
            counts: {
                all: visibleGroups.length,
                news: news.length,
                ongoing: ongoing.length,
                complete: complete.length
            },
            active: byFilter[filter]
        };
    }, [visibleGroups, filter, openedAt]);
    const counts = filtered.counts;
    const lastSeenByKey = useMemo(() => {
        const map = new Map<string, number>();
        if (sort !== 'last') {
            return map;
        }
        visibleGroups.forEach((group) => {
            map.set(group.key, animeLastSeen(group.entries, history));
        });
        return map;
    }, [visibleGroups, history, sort]);
    const groups = useMemo(() => {
        const lastSeenOf = (group: LibraryGroup): number => {
            return lastSeenByKey.get(group.key) ?? 0;
        };
        const lastArrivalOf = (group: LibraryGroup): number => {
            return animeLastArrival(group.entries);
        };
        return sortGroups(filtered.active, sort, lastSeenOf, lastArrivalOf);
    }, [filtered.active, sort, lastSeenByKey]);

    const importButton = (
        <button
            type="button"
            className="btn"
            title={t('anime.import.hint')}
            onClick={() => {
                void importLibrary();
            }}
        >
            {t('anime.import.button')}
        </button>
    );
    if (library.length === 0) {
        return (
            <section className="queue" aria-label={t('anime.library.aria')}>
                <div className="field-row">{importButton}</div>
                <p className="empty">{t('anime.library.empty')}</p>
            </section>
        );
    }
    if (openGroup) {
        return (
            <SeriesView
                group={openGroup}
                t={t}
                onBack={closeSeries}
                onRenamed={(renamed) => {
                    openSeries(`series-${foldSeries(renamed)}`);
                }}
            />
        );
    }
    const searching = search.trim().length > 0;
    return (
        <section className="queue library" aria-label={t('anime.library.aria')}>
            {!searching && <AnimeLibrarySpotlight />}
            <div className="field-row">
                <TextField search label={t('anime.library.search.label')} value={search} placeholder={t('anime.library.search.placeholder')} onChange={setSearch} />
                {importButton}
            </div>
            <LibraryControls
                kind="anime"
                filter={filter}
                sort={sort}
                allCount={counts.all}
                newsCount={counts.news}
                completeCount={counts.complete}
                ongoingCount={counts.ongoing}
                onFilter={setFilter}
                onSort={setSort}
            />
            <span className="section-label">{t('anime.library.label', { count: groups.length })}</span>
            {visibleGroups.length === 0 && <NotFound text={t('anime.library.search.none')} />}
            {visibleGroups.length > 0 && groups.length === 0 && <p className="empty">{t(NO_MATCH_MESSAGES[filter])}</p>}
            <div className="cover-grid">
                <IncrementalItems items={groups} listKey="anime-library" end="div" renderItem={(group) => {
                    return (
                        <SeriesCard
                            key={group.key}
                            group={group}
                            t={t}
                            onOpen={() => {
                                openSeries(group.key);
                            }}
                        />
                    );
                }} />
            </div>
        </section>
    );
}
