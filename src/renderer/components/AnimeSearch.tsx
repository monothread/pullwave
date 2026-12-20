import { useMemo, useState } from 'react';
import { groupSearchResults } from '@shared/animeSearchMatch';
import { useInfiniteScroll } from '../hooks/useInfiniteScroll';
import { useTranslator } from '../i18n/useTranslator';
import { useAnimeStore } from '../store/animeStore';
import { animeErrorReport } from './animeText';
import { AnimeDetail } from './AnimeDetail';
import { AnimeResults } from './AnimeResults';
import { TextField } from './fields';
import { ErrorNotice } from './ErrorNotice';
import { NotFound } from './NotFound';
import { LoadingMark } from './LoadingMark';

export const OTHERS_THAT_END_A_SEARCH = 10;

export function AnimeSearch() {
    const t = useTranslator();
    const search = useAnimeStore((state) => {
        return state.search;
    });
    const selection = useAnimeStore((state) => {
        return state.selection;
    });
    const setQuery = useAnimeStore((state) => {
        return state.setQuery;
    });
    const runSearch = useAnimeStore((state) => {
        return state.runSearch;
    });
    const loadMoreSearch = useAnimeStore((state) => {
        return state.loadMoreSearch;
    });
    const [openedQuery, setOpenedQuery] = useState<string | null>(null);
    const { matching, others } = useMemo(() => {
        return groupSearchResults(search.searchedQuery, search.results);
    }, [search.searchedQuery, search.results]);
    const showsOthers = others.length > 0 && openedQuery === search.searchedQuery;
    const othersAtTheEnd = search.results.length - 1 - search.results.findLastIndex((result) => {
        return result === matching.at(-1);
    });
    const wantsMore = search.hasNextPage && (showsOthers || othersAtTheEnd < OTHERS_THAT_END_A_SEARCH);
    const endOfList = useInfiniteScroll(
        () => {
            void loadMoreSearch();
        },
        search.status === 'done' && wantsMore && !search.loadingMore,
        search.results.length
    );

    if (selection) {
        return <AnimeDetail />;
    }
    const searching = search.status === 'searching';
    const nothingFound = search.error?.code === 'NO_RESULTS';

    return (
        <section className="anime__search" aria-label={t('anime.search.aria')}>
            <form
                className="field-row"
                onSubmit={(event) => {
                    event.preventDefault();
                    void runSearch();
                }}
            >
                <TextField search label={t('anime.search.label')} value={search.query} placeholder={t('anime.search.placeholder')} onChange={setQuery} />
                <button type="submit" className="btn btn--primary" disabled={searching || search.query.trim().length === 0}>
                    {searching ? t('anime.search.searching') : t('anime.search.button')}
                </button>
            </form>
            {search.error !== null && !nothingFound && (
                <p className="field__warning" role="alert">
                    <ErrorNotice report={animeErrorReport(t, search.error)} />
                </p>
            )}
            {(nothingFound || (search.status === 'done' && search.results.length === 0)) && <NotFound text={t('anime.results.none')} />}
            {search.status === 'done' && search.results.length > 0 && (
                <>
                    <span className="section-label">{t('anime.results.label', { count: matching.length })}</span>
                    <AnimeResults results={matching} listKey={`anime-search:${search.searchedQuery}`} />
                    {others.length > 0 && (
                        <button
                            type="button"
                            className="btn btn--ghost"
                            aria-expanded={showsOthers}
                            onClick={() => {
                                setOpenedQuery(showsOthers ? null : search.searchedQuery);
                            }}
                        >
                            {t('anime.results.others', { count: search.hasNextPage ? `${others.length}+` : others.length })}
                        </button>
                    )}
                    {showsOthers && <AnimeResults results={others} listKey={`anime-search-others:${search.searchedQuery}`} />}
                    {wantsMore && (
                        <div ref={endOfList} className="manga__more" data-testid="anime-end-of-list">
                            {search.loadingMore && <LoadingMark label={t('anime.results.loading')} />}
                        </div>
                    )}
                    {search.limited && (others.length === 0 || showsOthers) && (
                        <p className="empty" data-testid="anime-results-limit">
                            {t('anime.results.limit', { count: search.results.length })}
                        </p>
                    )}
                </>
            )}
        </section>
    );
}
