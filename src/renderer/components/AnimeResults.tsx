import type { AnimeSearchResult } from '@shared/anime';
import { useTranslator } from '../i18n/useTranslator';
import { useAnimeStore } from '../store/animeStore';
import { AnimeCover } from './AnimeCover';
import { libraryEntry, seasonLabel } from './animeText';
import { RowLink } from './RowLink';
import { WindowedList } from './WindowedList';

interface AnimeResultsProps {
    results: AnimeSearchResult[];
    listKey: string;
}

export function AnimeResults({ results, listKey }: AnimeResultsProps) {
    const t = useTranslator();
    const openResult = useAnimeStore((state) => {
        return state.openResult;
    });
    const library = useAnimeStore((state) => {
        return state.library;
    });
    const showInLibrary = useAnimeStore((state) => {
        return state.showInLibrary;
    });

    return (
        <WindowedList
            as="ul"
            className="cover-grid"
            items={results}
            listKey={listKey}
            renderItem={(result) => {
                const saved = libraryEntry(library, result.title);
                const joined = saved;
                const inSeries = joined?.series != null && joined.season !== null;
                return (
                    <li key={result.index} className="history__item cover-card row--link">
                        {result.unconfirmed === true ? <AnimeCover title={result.title} url={null} /> : <AnimeCover title={result.title} />}
                        <div className="history__main">
                            <span className="history__title">
                                <RowLink
                                    label={`${t('anime.open')}: ${result.title}`}
                                    title={result.title}
                                    onClick={() => {
                                        void openResult(result);
                                    }}
                                >
                                    {result.title}
                                </RowLink>
                            </span>
                            {result.unconfirmed === true && (
                                <span className="history__meta" data-testid="anime-result-unconfirmed">
                                    {t('anime.result.unconfirmed')}
                                </span>
                            )}
                            {(saved || inSeries) && (
                                <div className="cover-card__footer">
                                    {joined?.series != null && joined.season !== null && (
                                        <span className="history__meta">{t('anime.series.tag', { series: joined.series, label: seasonLabel(joined, t) })}</span>
                                    )}
                                    {saved && (
                                        <button
                                            type="button"
                                            className="btn btn--small btn--ghost cover-card__action"
                                            aria-label={`${t('anime.library.view')}: ${result.title}`}
                                            onClick={() => {
                                                showInLibrary(saved.id);
                                            }}
                                        >
                                            {t('anime.library.view')}
                                        </button>
                                    )}
                                </div>
                            )}
                        </div>
                    </li>
                );
            }}
        />
    );
}
