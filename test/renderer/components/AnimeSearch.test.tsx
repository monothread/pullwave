// @vitest-environment jsdom
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AnimeSearchResult } from '@shared/anime';
import { DEFAULT_SETTINGS } from '@shared/constants';
import { AnimeSearch, OTHERS_THAT_END_A_SEARCH } from '@renderer/components/AnimeSearch';
import { INITIAL_SEARCH, UNSUPPORTED_STATUS, useAnimeStore } from '@renderer/store/animeStore';
import { useAppStore } from '@renderer/store/appStore';
import { DEFAULT_SORT_PREFS, SORT_PREFS_STORAGE_KEY, useSortPrefsStore } from '@renderer/store/sortPrefsStore';
import { makeAnime, makeEpisode } from '../../helpers/animeFixtures';
import { installMockApi, type MockApiHandle } from '../../helpers/mockApi';
import { openErrorDialog } from '../../helpers/errorDialog';
import { seeEnd, stubIntersectionObserver, type ObservedEnd } from '../../helpers/intersectionObserver';
import * as blockWindow from '@renderer/hooks/useBlockWindow';
import { expectNotFound } from '../../helpers/notFound';

let mock: MockApiHandle;
const initialApp = useAppStore.getState();
const initialAnime = useAnimeStore.getState();

const RESULTS: AnimeSearchResult[] = [
    { index: 1, title: 'Cyberpunk: Edgerunners' },
    { index: 2, title: 'Cyberpunk: Edgerunners 2' }
];

const RECENT_EVERYWHERE = { all: 'recent', news: 'recent', complete: 'recent', ongoing: 'recent' } as const;

beforeEach(() => {
    mock = installMockApi();
    useAppStore.setState({ ...initialApp, settings: DEFAULT_SETTINGS, notice: null });
    useAnimeStore.setState({ ...initialAnime, status: UNSUPPORTED_STATUS, jobs: [], library: [], search: INITIAL_SEARCH, selection: null, playing: null, streaming: null });
    useSortPrefsStore.setState({ library: { ...DEFAULT_SORT_PREFS.library }, list: { ...DEFAULT_SORT_PREFS.list } });
    window.localStorage.removeItem(SORT_PREFS_STORAGE_KEY);
});

describe('AnimeSearch form', () => {
    it('starts with an empty form and a disabled button', () => {
        render(<AnimeSearch />);
        expect(screen.getByLabelText('Anime name')).toHaveValue('');
        expect(screen.getByLabelText('Anime name')).toHaveAttribute('data-search-field', '');
        expect(screen.getByLabelText('Anime name')).toHaveAttribute('placeholder', 'Search an anime…');
        expect(screen.queryByLabelText('Audio')).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'SEARCH' })).toBeDisabled();
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('offers no choice of audio: the anime are the subtitled ones', () => {
        render(<AnimeSearch />);
        expect(screen.queryByLabelText('Audio')).not.toBeInTheDocument();
        expect(screen.queryByRole('option', { name: 'DUBBED' })).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'SEARCH' })).toBeInTheDocument();
    });

    it('searches when the form is submitted', async () => {
        const user = userEvent.setup();
        mock.api.searchAnime.mockResolvedValue({ ok: true, results: RESULTS, hasNextPage: false, limited: false });
        render(<AnimeSearch />);

        await user.type(screen.getByLabelText('Anime name'), 'cyberpunk');
        await user.click(screen.getByRole('button', { name: 'SEARCH' }));

        expect(mock.api.searchAnime).toHaveBeenCalledTimes(1);
        expect(mock.api.searchAnime).toHaveBeenCalledWith('cyberpunk');
        expect(await screen.findByText('2 RESULTS')).toBeInTheDocument();
    });

    it('clears the results when the name is emptied', async () => {
        const user = userEvent.setup();
        mock.api.searchAnime.mockResolvedValue({ ok: true, results: RESULTS });
        render(<AnimeSearch />);

        await user.type(screen.getByLabelText('Anime name'), 'cyberpunk{Enter}');
        expect(await screen.findByText('2 RESULTS')).toBeInTheDocument();

        await user.clear(screen.getByLabelText('Anime name'));

        expect(screen.queryByText('2 RESULTS')).not.toBeInTheDocument();
        expect(screen.queryAllByRole('listitem')).toHaveLength(0);
        expect(screen.getByLabelText('Anime name')).toHaveValue('');
        expect(screen.getByRole('button', { name: 'SEARCH' })).toBeDisabled();
    });

    it('searches with Enter', async () => {
        const user = userEvent.setup();
        mock.api.searchAnime.mockResolvedValue({ ok: true, results: [] });
        render(<AnimeSearch />);
        await user.type(screen.getByLabelText('Anime name'), 'naruto{Enter}');
        expect(mock.api.searchAnime).toHaveBeenCalledWith('naruto');
    });

    it('disables the button and says so while searching', async () => {
        const user = userEvent.setup();
        mock.api.searchAnime.mockReturnValue(
            new Promise(() => {
                return undefined;
            })
        );
        render(<AnimeSearch />);
        await user.type(screen.getByLabelText('Anime name'), 'naruto');
        await user.click(screen.getByRole('button', { name: 'SEARCH' }));
        expect(screen.getByRole('button', { name: 'SEARCHING…' })).toBeDisabled();
    });
});

describe('AnimeSearch results', () => {
    it('lists the results', () => {
        useAnimeStore.setState({ search: { ...INITIAL_SEARCH, status: 'done', results: RESULTS, searchedQuery: 'cyberpunk' } });
        render(<AnimeSearch />);
        expect(screen.getByText('2 RESULTS')).toBeInTheDocument();
        const open = screen.getByRole('button', { name: 'OPEN: Cyberpunk: Edgerunners 2' });
        expect(open).toHaveAttribute('title', 'Cyberpunk: Edgerunners 2');
        expect(open).toHaveTextContent('Cyberpunk: Edgerunners 2');
        expect(open).toHaveClass('row-link');
        expect(screen.getByText('Cyberpunk: Edgerunners')).toBeInTheDocument();
    });

    it('opens a result from its card: the title is the button and the card is a link row, with no OPEN button of its own', () => {
        useAnimeStore.setState({ search: { ...INITIAL_SEARCH, status: 'done', results: RESULTS, searchedQuery: 'cyberpunk' } });
        render(<AnimeSearch />);
        screen.getAllByRole('listitem').forEach((card) => {
            expect(card).toHaveClass('history__item', 'row--link');
        });
        expect(screen.queryByText('OPEN')).not.toBeInTheDocument();
        expect(screen.getAllByRole('button', { name: /^OPEN: / })).toHaveLength(RESULTS.length);
    });

    it('has a button to the library on the results that are in the library, and only on them', async () => {
        const user = userEvent.setup();
        const showInLibrary = vi.fn();
        useAnimeStore.setState({
            search: { ...INITIAL_SEARCH, status: 'done', results: RESULTS, searchedQuery: 'cyberpunk' },
            library: [
                makeAnime([makeEpisode({ id: 1 })], { id: 4, title: 'Cyberpunk: Edgerunners' }),
                makeAnime([makeEpisode({ id: 2 })], { id: 5, title: 'Bleach' })
            ],
            showInLibrary
        });
        render(<AnimeSearch />);

        expect(screen.getAllByRole('button', { name: /^VIEW IN LIBRARY/ })).toHaveLength(1);
        expect(screen.queryByRole('button', { name: 'VIEW IN LIBRARY: Cyberpunk: Edgerunners 2' })).not.toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'VIEW IN LIBRARY: Cyberpunk: Edgerunners' }));
        expect(showInLibrary).toHaveBeenCalledTimes(1);
        expect(showInLibrary).toHaveBeenCalledWith(4);
    });

    it('tags a result with the name it is shown with in its series when it has one', () => {
        useAnimeStore.setState({
            search: { ...INITIAL_SEARCH, status: 'done', results: RESULTS, searchedQuery: 'cyberpunk' },
            library: [makeAnime([], { id: 1, title: 'Cyberpunk: Edgerunners', series: 'Cyberpunk', season: 1, seasonName: 'Final Cut' })]
        });
        render(<AnimeSearch />);
        expect(screen.getByText('Cyberpunk · Final Cut')).toHaveClass('history__meta');
    });

    it('tags a result that is in the library with its series and season, and no other', () => {
        useAnimeStore.setState({
            search: { ...INITIAL_SEARCH, status: 'done', results: RESULTS, searchedQuery: 'cyberpunk' },
            library: [
                makeAnime([], { id: 1, title: 'Cyberpunk: Edgerunners', series: 'Cyberpunk', season: 1 }),
                makeAnime([], { id: 2, title: 'Bleach', series: 'Cyberpunk', season: 2 })
            ]
        });
        render(<AnimeSearch />);
        expect(screen.getAllByText(/SEASON|Final/)).toHaveLength(1);
        expect(screen.getByText('Cyberpunk · SEASON 1')).toHaveClass('history__meta');
    });

    it('says when nothing was found', () => {
        useAnimeStore.setState({ search: { ...INITIAL_SEARCH, status: 'done', results: [] } });
        render(<AnimeSearch />);
        expect(screen.getByText('// NOTHING FOUND.')).toBeInTheDocument();
        expectNotFound(screen.getByText('// NOTHING FOUND.'), 'screen');
    });

    it('shows a search ani-cli ended with "no results" as a search that found nothing, not as an error', () => {
        useAnimeStore.setState({ search: { ...INITIAL_SEARCH, query: 'zzz', status: 'error', error: { code: 'NO_RESULTS', raw: 'No results found!' }, searchedQuery: 'zzz' } });
        render(<AnimeSearch />);
        expectNotFound(screen.getByText('// NOTHING FOUND.'), 'screen');
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        expect(screen.queryByText('Nothing was found for this search.')).not.toBeInTheDocument();
    });

    it('shows nothing of a search that found nothing while it runs, nor before any search', () => {
        useAnimeStore.setState({ search: { ...INITIAL_SEARCH, query: 'zzz', status: 'searching' } });
        const { unmount } = render(<AnimeSearch />);
        expect(screen.queryByTestId('not-found')).not.toBeInTheDocument();
        unmount();
        useAnimeStore.setState({ search: INITIAL_SEARCH });
        render(<AnimeSearch />);
        expect(screen.queryByTestId('not-found')).not.toBeInTheDocument();
    });

    it('explains an error, and opens the window with the raw text when it is clicked', async () => {
        const user = userEvent.setup();
        useAnimeStore.setState({ search: { ...INITIAL_SEARCH, status: 'error', error: { code: 'BLOCKED', raw: 'Blocked by cloudflare.' } } });
        render(<AnimeSearch />);
        const alert = screen.getByRole('alert');
        expect(screen.queryByTestId('not-found')).not.toBeInTheDocument();
        expect(alert).toHaveTextContent('The source blocked the request. Try again later.');
        expect(alert).not.toHaveAttribute('title');
        const dialog = await openErrorDialog(user, 'The source blocked the request. Try again later.');
        expect(within(dialog).getByTestId('error-message')).toHaveTextContent('Blocked by cloudflare.');
        expect(within(dialog).getByText('BLOCKED')).toBeInTheDocument();
    });

    it('opens a result and shows its episodes', async () => {
        const user = userEvent.setup();
        mock.api.listAnimeEpisodes.mockResolvedValue({ ok: true, episodes: ['1', '2', '3'] });
        useAnimeStore.setState({ search: { ...INITIAL_SEARCH, status: 'done', results: RESULTS, searchedQuery: 'cyberpunk' } });
        render(<AnimeSearch />);

        await user.click(screen.getByRole('button', { name: 'OPEN: Cyberpunk: Edgerunners 2' }));

        expect(mock.api.listAnimeEpisodes).toHaveBeenCalledWith('cyberpunk', 2, undefined);
        expect(await screen.findByText('3 EPISODES', { selector: '.section-label' })).toBeInTheDocument();
        expect(screen.queryByLabelText('Anime name')).not.toBeInTheDocument();
    });
});

describe('AnimeSearch the next results', () => {
    type Observed = { callback: IntersectionObserverCallback; target: Element | null; disconnected: boolean };
    let observers: Observed[] = [];
    const THIRD: AnimeSearchResult = { index: 3, title: 'Cyberpunk: Edgerunners 3' };

    beforeEach(() => {
        observers = [];
        vi.stubGlobal(
            'IntersectionObserver',
            class {
                private readonly record: Observed;
                constructor(callback: IntersectionObserverCallback) {
                    this.record = { callback, target: null, disconnected: false };
                    observers.push(this.record);
                }
                observe(target: Element): void {
                    this.record.target = target;
                }
                disconnect(): void {
                    this.record.disconnected = true;
                }
                unobserve(): void {
                    return undefined;
                }
            }
        );
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    function reachTheEnd(): void {
        const live = observers.filter((observer) => {
            return !observer.disconnected && observer.target !== null;
        });
        act(() => {
            live.at(-1)!.callback([{ isIntersecting: true, target: live.at(-1)!.target! } as IntersectionObserverEntry], {} as IntersectionObserver);
        });
    }

    function listed(overrides: Partial<ReturnType<typeof useAnimeStore.getState>['search']> = {}): void {
        useAnimeStore.setState({ search: { ...INITIAL_SEARCH, query: 'cyberpunk', status: 'done', results: RESULTS, searchedQuery: 'cyberpunk', hasNextPage: true, ...overrides } });
    }

    describe('with results that are not of the search', () => {
        const OTHER: AnimeSearchResult = { index: 3, title: 'Cyber City Oedo 808', sourceId: '3:oedo:3' };
        const MANY_OTHERS: AnimeSearchResult[] = Array.from({ length: OTHERS_THAT_END_A_SEARCH }, (_unused, position) => {
            return position === 0 ? OTHER : { index: position + 3, title: `Another ${position}` };
        });
        const toggle = (name: string): HTMLElement => {
            return screen.getByRole('button', { name });
        };

        it('keeps them closed, with how many they are, and loads no more pages of them', () => {
            listed({ results: [...RESULTS, ...MANY_OTHERS] });
            render(<AnimeSearch />);
            expect(screen.getByText('2 RESULTS')).toBeInTheDocument();
            expect(toggle('OTHER RESULTS (10+)')).toHaveAttribute('aria-expanded', 'false');
            expect(screen.queryByRole('button', { name: 'OPEN: Cyber City Oedo 808' })).not.toBeInTheDocument();
            expect(screen.queryByTestId('anime-end-of-list')).not.toBeInTheDocument();
        });

        it('opens and closes them, and goes on loading while they are open', async () => {
            const user = userEvent.setup();
            listed({ results: [...RESULTS, ...MANY_OTHERS] });
            render(<AnimeSearch />);
            await user.click(toggle('OTHER RESULTS (10+)'));
            expect(toggle('OTHER RESULTS (10+)')).toHaveAttribute('aria-expanded', 'true');
            expect(toggle('OPEN: Cyber City Oedo 808')).toBeInTheDocument();
            expect(screen.getByTestId('anime-end-of-list')).toBeInTheDocument();
            await user.click(toggle('OTHER RESULTS (10+)'));
            expect(screen.queryByRole('button', { name: 'OPEN: Cyber City Oedo 808' })).not.toBeInTheDocument();
        });

        it('opens the anime that was clicked, by its own place and id', async () => {
            const user = userEvent.setup();
            mock.api.listAnimeEpisodes.mockResolvedValue({ ok: true, episodes: ['1'] });
            listed({ results: [...RESULTS, OTHER], hasNextPage: false });
            render(<AnimeSearch />);
            await user.click(toggle('OTHER RESULTS (1)'));
            await user.click(toggle('OPEN: Cyber City Oedo 808'));
            expect(mock.api.listAnimeEpisodes).toHaveBeenCalledWith('cyberpunk', 3, '3:oedo:3');
        });

        it.each<[string, AnimeSearchResult[], string]>([
            ['only a few at the end are not of the search', [...RESULTS, ...MANY_OTHERS.slice(1)], 'OTHER RESULTS (9+)'],
            ['the last one is of the search', [RESULTS[0] as AnimeSearchResult, ...MANY_OTHERS, RESULTS[1] as AnimeSearchResult], 'OTHER RESULTS (10+)']
        ])('goes on loading by itself while %s', (_case, results, button) => {
            listed({ results });
            render(<AnimeSearch />);
            expect(toggle(button)).toBeInTheDocument();
            expect(screen.getByTestId('anime-end-of-list')).toBeInTheDocument();
        });

        it('starts closed again in another search, and says the limit only with everything open', async () => {
            const user = userEvent.setup();
            listed({ results: [...RESULTS, OTHER], hasNextPage: false, limited: true });
            render(<AnimeSearch />);
            expect(screen.queryByTestId('anime-results-limit')).not.toBeInTheDocument();
            await user.click(toggle('OTHER RESULTS (1)'));
            expect(screen.getByTestId('anime-results-limit')).toBeInTheDocument();
            act(() => {
                listed({ results: [...RESULTS, OTHER], hasNextPage: false, searchedQuery: 'edgerunners' });
            });
            expect(toggle('OTHER RESULTS (1)')).toHaveAttribute('aria-expanded', 'false');
        });
    });

    it('has no end of the list to watch when the source has no more results', () => {
        listed({ hasNextPage: false });
        render(<AnimeSearch />);
        expect(screen.queryByTestId('anime-end-of-list')).not.toBeInTheDocument();
        expect(observers.filter((observer) => { return observer.target !== null; })).toEqual([]);
    });

    it('watches the end of the list, with no button to ask for more, when the source has more', () => {
        listed();
        render(<AnimeSearch />);
        const end = screen.getByTestId('anime-end-of-list');
        expect(end).toHaveClass('manga__more');
        expect(within(end).queryByText('LOADING…')).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'LOAD MORE' })).not.toBeInTheDocument();
        expect(observers.at(-1)?.target).toBe(end);
        expect(mock.api.searchAnime).not.toHaveBeenCalled();
    });

    it('asks for the results after the ones listed when the end is reached, and adds them to the list', async () => {
        listed();
        mock.api.searchAnime.mockResolvedValue({ ok: true, results: [...RESULTS, THIRD], hasNextPage: false, limited: false });
        render(<AnimeSearch />);
        expect(screen.getByText('2 RESULTS')).toBeInTheDocument();

        reachTheEnd();

        expect(await screen.findByText('3 RESULTS')).toBeInTheDocument();
        expect(mock.api.searchAnime).toHaveBeenCalledTimes(1);
        expect(mock.api.searchAnime).toHaveBeenCalledWith('cyberpunk', 2);
        expect(screen.getByRole('button', { name: 'OPEN: Cyberpunk: Edgerunners 3' })).toBeInTheDocument();
        expect(screen.queryByTestId('anime-end-of-list')).not.toBeInTheDocument();
    });

    it('goes on watching the end while the source has more, and asks again from the new last position', async () => {
        listed();
        mock.api.searchAnime.mockResolvedValueOnce({ ok: true, results: [...RESULTS, THIRD], hasNextPage: true, limited: false });
        mock.api.searchAnime.mockResolvedValueOnce({ ok: true, results: [...RESULTS, THIRD, { index: 4, title: 'Cyberpunk: Edgerunners 4' }], hasNextPage: false, limited: false });
        render(<AnimeSearch />);

        reachTheEnd();
        expect(await screen.findByText('3 RESULTS')).toBeInTheDocument();
        await waitFor(() => {
            expect(observers.filter((observer) => { return !observer.disconnected && observer.target !== null; }).at(-1)?.target).toBe(screen.getByTestId('anime-end-of-list'));
        });
        reachTheEnd();

        expect(await screen.findByText('4 RESULTS')).toBeInTheDocument();
        expect(mock.api.searchAnime.mock.calls).toEqual([
            ['cyberpunk', 2],
            ['cyberpunk', 3]
        ]);
    });

    it('says it is loading at the end of the list while the next results come', async () => {
        let answer: (value: unknown) => void = () => {
            return undefined;
        };
        listed();
        mock.api.searchAnime.mockReturnValue(
            new Promise((resolve) => {
                answer = resolve;
            })
        );
        render(<AnimeSearch />);

        reachTheEnd();

        const loading = await within(screen.getByTestId('anime-end-of-list')).findByRole('status');
        expect(loading).toHaveClass('loading-mark');
        expect(loading).not.toHaveClass('loading-mark--centered');
        expect(loading).toHaveTextContent('LOADING…');
        expect(loading.querySelector('.loading-mark__ring')).toHaveAttribute('aria-hidden', 'true');
        answer({ ok: true, results: [...RESULTS, THIRD], hasNextPage: false, limited: false });
        await waitFor(() => {
            expect(screen.queryByTestId('anime-end-of-list')).not.toBeInTheDocument();
        });
    });

    it('is not asked for twice while one is on its way', async () => {
        listed();
        mock.api.searchAnime.mockReturnValue(new Promise(() => { return undefined; }));
        render(<AnimeSearch />);

        reachTheEnd();
        await within(screen.getByTestId('anime-end-of-list')).findByText('LOADING…');
        const watching = observers.filter((observer) => { return !observer.disconnected && observer.target !== null; });

        expect(watching).toEqual([]);
        expect(mock.api.searchAnime).toHaveBeenCalledTimes(1);
    });

    it('asks to make the search more specific, and watches nothing, when the list reached the most it lists', () => {
        listed({ hasNextPage: false, limited: true });
        render(<AnimeSearch />);

        expect(screen.getByTestId('anime-results-limit')).toHaveTextContent('Showing the first 2 results. Make the search more specific to see the others.');
        expect(screen.getByTestId('anime-results-limit')).toHaveClass('empty');
        expect(screen.queryByTestId('anime-end-of-list')).not.toBeInTheDocument();
    });

    it('says nothing about a limit when the list is not limited', () => {
        listed({ hasNextPage: true, limited: false });
        render(<AnimeSearch />);
        expect(screen.queryByTestId('anime-results-limit')).not.toBeInTheDocument();
    });

    it('shows the limit once the last results that fit arrive', async () => {
        listed();
        mock.api.searchAnime.mockResolvedValue({ ok: true, results: [...RESULTS, THIRD], hasNextPage: false, limited: true });
        render(<AnimeSearch />);

        reachTheEnd();

        expect(await screen.findByTestId('anime-results-limit')).toHaveTextContent('Showing the first 3 results. Make the search more specific to see the others.');
        expect(screen.getByText('3 RESULTS')).toBeInTheDocument();
    });

    it('keeps the results and explains the error when the next ones cannot be loaded', async () => {
        listed();
        mock.api.searchAnime.mockResolvedValue({ ok: false, error: { code: 'BLOCKED', raw: 'Blocked by cloudflare.' } });
        render(<AnimeSearch />);

        reachTheEnd();

        expect(await screen.findByRole('alert')).toHaveTextContent('The source blocked the request. Try again later.');
        expect(screen.getByText('2 RESULTS')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'OPEN: Cyberpunk: Edgerunners 2' })).toBeInTheDocument();
        expect(screen.queryByTestId('anime-end-of-list')).not.toBeInTheDocument();
        expect(mock.api.searchAnime).toHaveBeenCalledTimes(1);
    });

    it('asks again from the start, with the first results only, when the search is made again', async () => {
        const user = userEvent.setup();
        listed();
        mock.api.searchAnime.mockResolvedValue({ ok: true, results: [THIRD], hasNextPage: false, limited: false });
        render(<AnimeSearch />);

        await user.click(screen.getByRole('button', { name: 'SEARCH' }));

        expect(await screen.findByText('1 RESULTS')).toBeInTheDocument();
        expect(mock.api.searchAnime).toHaveBeenCalledTimes(1);
        expect(mock.api.searchAnime).toHaveBeenCalledWith('cyberpunk');
        expect(screen.queryByTestId('anime-end-of-list')).not.toBeInTheDocument();
    });
});

describe('AnimeDetail', () => {
    function open(episodes: string[], overrides: Partial<NonNullable<ReturnType<typeof useAnimeStore.getState>['selection']>> = {}): void {
        useAnimeStore.setState({
            search: { ...INITIAL_SEARCH, status: 'done', results: RESULTS, searchedQuery: 'cyberpunk' },
            selection: { result: RESULTS[0] as AnimeSearchResult, query: 'cyberpunk', status: 'ready', episodes, error: null, ...overrides }
        });
    }

    it('shows the cover of the anime at the top of its screen, looked up by its title', async () => {
        mock.api.findAnimeCover.mockResolvedValue('https://s4.anilist.co/cover/edgerunners.jpg');
        open(['1', '2']);
        const { container } = render(<AnimeSearch />);

        await waitFor(() => {
            expect(container.querySelector('.anime__detail .series__cover img.cover')).toHaveAttribute('src', 'https://s4.anilist.co/cover/edgerunners.jpg');
        });
        expect(mock.api.findAnimeCover).toHaveBeenCalledWith('Cyberpunk: Edgerunners');
    });

    it('does not look the cover up, and says the name is not confirmed, on the screen of an anime ani-cli picked on its own', () => {
        const unconfirmed: AnimeSearchResult = { index: 1, title: 'The Cold Sato-san is Only Sweet to Me', unconfirmed: true };
        useAnimeStore.setState({
            search: { ...INITIAL_SEARCH, status: 'done', results: [unconfirmed], searchedQuery: unconfirmed.title },
            selection: { result: unconfirmed, query: unconfirmed.title, status: 'ready', episodes: ['1', '2'], error: null }
        });
        const { container } = render(<AnimeSearch />);

        expect(screen.getByTestId('anime-result-unconfirmed')).toHaveTextContent('ANIME PICKED BY THE SOURCE: THE NAME COULD NOT BE CONFIRMED');
        expect(container.querySelector('.anime__detail .series__cover img.cover')).toBeNull();
        expect(within(container.querySelector('.series__cover') as HTMLElement).getByText('COVER NOT FOUND')).toBeInTheDocument();
        expect(mock.api.findAnimeCover).not.toHaveBeenCalled();
    });

    it('says nothing about the name on the screen of an anime whose title the source gave', () => {
        open(['1', '2']);
        render(<AnimeSearch />);

        expect(screen.queryByTestId('anime-result-unconfirmed')).toBeNull();
    });

    it('asks for the cover by the title of the library when the anime is in it, as its card does', async () => {
        mock.api.findAnimeCover.mockResolvedValue(null);
        open(['1', '2']);
        useAnimeStore.setState({ library: [makeAnime([makeEpisode({ id: 1, number: '1' })], { id: 7, title: 'Cyberpunk: Edgerunners', searchIndex: 1 })] });
        render(<AnimeSearch />);

        expect(await screen.findAllByText('COVER NOT FOUND')).not.toHaveLength(0);
        expect(mock.api.findAnimeCover).toHaveBeenCalledWith('Cyberpunk: Edgerunners');
    });

    it('says it is loading, and cannot add the anime until its episodes are known', () => {
        open([], { status: 'loading' });
        render(<AnimeSearch />);
        expect(screen.getByText('LOADING EPISODES…')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /DOWNLOAD/ })).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'ADD TO LIBRARY' })).toBeDisabled();
    });

    it('explains why the episodes could not be loaded, and cannot add the anime', () => {
        open([], { status: 'error', error: { code: 'NETWORK', raw: 'curl exit 6' } });
        render(<AnimeSearch />);
        const alert = screen.getByRole('alert');
        expect(alert).toHaveTextContent('Network failure. Check your connection and try again.');
        expect(alert).toHaveAttribute('title', 'curl exit 6');
        expect(screen.getByRole('button', { name: 'ADD TO LIBRARY' })).toBeDisabled();
    });

    it('goes back to the results', async () => {
        const user = userEvent.setup();
        open(['1', '2']);
        render(<AnimeSearch />);
        await user.click(screen.getByRole('button', { name: 'BACK' }));
        expect(useAnimeStore.getState().selection).toBeNull();
    });

    it('shows one button per episode and the title, with a hint that a click watches it', () => {
        open(['1', '2', '3']);
        render(<AnimeSearch />);
        expect(screen.getByRole('region', { name: 'Cyberpunk: Edgerunners' })).toBeInTheDocument();
        expect(
            screen.getAllByRole('button', { name: /^EP \d+$/ }).map((button) => {
                return button.textContent;
            })
        ).toEqual(['EP 1', 'EP 2', 'EP 3']);
        expect(screen.getByText('3 EPISODES')).toBeInTheDocument();
        expect(screen.getByText('Click an episode to watch it. Nothing is downloaded: for that, add the anime to the library.')).toHaveClass('field__hint');
        expect(screen.getByRole('button', { name: 'ADD TO LIBRARY' })).toBeEnabled();
    });

    it('has no buttons to pick episodes, to watch the pick or to download it: an episode is watched by clicking on it', () => {
        open(['1', '2', '3']);
        render(<AnimeSearch />);
        ['SELECT ALL', 'CLEAR SELECTION', 'WATCH'].forEach((name) => {
            expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
        });
        expect(screen.queryByRole('button', { name: /^DOWNLOAD SELECTED/ })).not.toBeInTheDocument();
        screen.getAllByRole('button', { name: /^EP \d+$/ }).forEach((chip) => {
            expect(chip).not.toHaveAttribute('aria-pressed');
        });
        expect(screen.getAllByRole('button').map((button) => {
            return button.textContent;
        })).toEqual(['BACK', 'ADD TO LIBRARY', 'EP 1', 'EP 2', 'EP 3']);
    });

    it('has no separate button for the whole season', () => {
        open(['1', '2', '3']);
        render(<AnimeSearch />);
        expect(screen.queryByRole('button', { name: /WHOLE SEASON/ })).not.toBeInTheDocument();
    });

    describe('watching an episode by clicking on it', () => {
        it('opens the player with the episode that was clicked, without downloading it or adding it to the library', async () => {
            const user = userEvent.setup();
            mock.api.openAnimeStream.mockReturnValue(
                new Promise(() => {
                    return undefined;
                })
            );
            open(['1', '2', '3']);
            render(<AnimeSearch />);

            await user.click(screen.getByRole('button', { name: 'EP 2' }));

            expect(mock.api.openAnimeStream).toHaveBeenCalledTimes(1);
            expect(mock.api.openAnimeStream).toHaveBeenCalledWith({ query: 'cyberpunk', index: 1, episode: '2' });
            expect(useAnimeStore.getState().streaming).toMatchObject({ episode: '2', status: 'loading' });
            expect(mock.api.downloadAnime).not.toHaveBeenCalled();
            expect(mock.api.addAnimeToLibrary).not.toHaveBeenCalled();
            expect(mock.api.downloadMissingAnime).not.toHaveBeenCalled();
        });

        it('opens the one that was clicked, whichever it is, and does not keep a selection', async () => {
            const user = userEvent.setup();
            mock.api.openAnimeStream.mockReturnValue(
                new Promise(() => {
                    return undefined;
                })
            );
            open(['1', '2']);
            render(<AnimeSearch />);

            await user.click(screen.getByRole('button', { name: 'EP 1' }));
            await user.click(screen.getByRole('button', { name: 'EP 2' }));

            expect(mock.api.openAnimeStream.mock.calls.map(([request]) => {
                return request.episode;
            })).toEqual(['1', '2']);
            expect(screen.getByRole('button', { name: 'EP 1' })).not.toHaveAttribute('aria-pressed');
        });

        it('also opens an episode that is in the library, whether it is downloaded or not', async () => {
            const user = userEvent.setup();
            mock.api.openAnimeStream.mockReturnValue(
                new Promise(() => {
                    return undefined;
                })
            );
            open(['1', '2']);
            useAnimeStore.setState({
                library: [makeAnime([makeEpisode({ id: 1, number: '1' }), makeEpisode({ id: 2, number: '2', status: 'idle', filePath: null, sizeBytes: null })], { id: 4, title: 'Cyberpunk: Edgerunners' })]
            });
            render(<AnimeSearch />);

            await user.click(screen.getByRole('button', { name: 'EP 1' }));
            await user.click(screen.getByRole('button', { name: 'EP 2' }));

            expect(mock.api.openAnimeStream).toHaveBeenCalledTimes(2);
        });
    });

    it('marks the episodes that are downloaded for this audio, and no other', () => {
        open(['1', '2', '3', '4']);
        useAnimeStore.setState({
            library: [
                makeAnime(
                    [makeEpisode({ id: 1, number: '1' }), makeEpisode({ id: 2, number: '2', status: 'error' }), makeEpisode({ id: 4, number: '4', status: 'idle', filePath: null, sizeBytes: null })],
                    { title: 'Cyberpunk: Edgerunners' }
                ),
                makeAnime([makeEpisode({ id: 3, number: '3' })], { id: 2, title: 'Cyberpunk: Edgerunners' })
            ]
        });
        render(<AnimeSearch />);

        expect(screen.getByRole('button', { name: 'EP 1' })).toHaveClass('episode-chip--done');
        expect(screen.getByRole('button', { name: 'EP 1' })).toHaveAttribute('title', 'IN LIBRARY');
        expect(screen.getByRole('button', { name: 'EP 2' })).not.toHaveClass('episode-chip--done');
        expect(screen.getByRole('button', { name: 'EP 2' })).not.toHaveAttribute('title');
        expect(screen.getByRole('button', { name: 'EP 3' })).not.toHaveClass('episode-chip--done');
        expect(screen.getByRole('button', { name: 'EP 4' })).not.toHaveClass('episode-chip--done');
    });

    describe('the order of the episodes', () => {
        function chips(): string[] {
            return Array.from(document.querySelectorAll('.episode-chip')).map((chip) => {
                return chip.textContent ?? '';
            });
        }

        it('has the field of the order beside the count, from the first episode by default', () => {
            open(['1', '2', '3']);
            render(<AnimeSearch />);
            const order = screen.getByRole('combobox', { name: 'Sort by' });
            expect(order).toHaveValue('asc');
            expect(order.closest('.queue__toolbar')).toHaveTextContent('3 EPISODES');
            expect(chips()).toEqual(['EP 1', 'EP 2', 'EP 3']);
        });

        it('lists the episodes from the last one when the user chooses it, keeps the choice, and plays the one clicked', async () => {
            const user = userEvent.setup();
            open(['1', '2', '3']);
            render(<AnimeSearch />);
            await user.selectOptions(screen.getByRole('combobox', { name: 'Sort by' }), 'desc');
            expect(chips()).toEqual(['EP 3', 'EP 2', 'EP 1']);
            expect(useSortPrefsStore.getState().list).toEqual({ chapters: {}, episodes: { 'sub|Cyberpunk: Edgerunners': 'desc' } });
            expect(JSON.parse(window.localStorage.getItem(SORT_PREFS_STORAGE_KEY) ?? 'null')).toEqual({
                library: { anime: RECENT_EVERYWHERE, manga: {} },
                list: { chapters: {}, episodes: { 'sub|Cyberpunk: Edgerunners': 'desc' } }
            });
            await user.click(screen.getByRole('button', { name: 'EP 3' }));
            expect(mock.api.openAnimeStream).toHaveBeenCalledWith({ query: 'cyberpunk', index: 1, episode: '3' });
        });

        it('starts from the last episode when that is the order kept for this anime', () => {
            useSortPrefsStore.setState({ list: { chapters: {}, episodes: { 'sub|Cyberpunk: Edgerunners': 'desc' } } });
            open(['1', '2', '3']);
            render(<AnimeSearch />);
            expect(screen.getByRole('combobox', { name: 'Sort by' })).toHaveValue('desc');
            expect(chips()).toEqual(['EP 3', 'EP 2', 'EP 1']);
        });

        it('starts from the first episode when the order kept is the one of another anime, or one kept for the dubbed one before', () => {
            useSortPrefsStore.setState({ list: { chapters: {}, episodes: { 'sub|Cyberpunk: Edgerunners 2': 'desc', 'dub|Cyberpunk: Edgerunners': 'desc' } } });
            open(['1', '2', '3']);
            render(<AnimeSearch />);
            expect(screen.getByRole('combobox', { name: 'Sort by' })).toHaveValue('asc');
            expect(chips()).toEqual(['EP 1', 'EP 2', 'EP 3']);
        });

        it('follows the order kept for the anime before the dubbed ones were taken out', () => {
            useSortPrefsStore.setState({ list: { chapters: {}, episodes: { 'sub|Cyberpunk: Edgerunners': 'desc' } } });
            open(['1', '2', '3']);
            render(<AnimeSearch />);
            expect(screen.getByRole('combobox', { name: 'Sort by' })).toHaveValue('desc');
            expect(chips()).toEqual(['EP 3', 'EP 2', 'EP 1']);
        });
    });

    it('has a button to the library, instead of the one that adds, when the anime is in the library', async () => {
        const user = userEvent.setup();
        const showInLibrary = vi.fn();
        open(['1', '2']);
        useAnimeStore.setState({ library: [makeAnime([makeEpisode({ id: 1, number: '1' })], { id: 4, title: 'Cyberpunk: Edgerunners' })], showInLibrary });
        render(<AnimeSearch />);

        expect(screen.queryByRole('button', { name: 'ADD TO LIBRARY' })).not.toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'VIEW IN LIBRARY' }));
        expect(showInLibrary).toHaveBeenCalledTimes(1);
        expect(showInLibrary).toHaveBeenCalledWith(4);
    });

    it('has the button to the library even when no episode of the anime was downloaded, because it is in the library from the moment it is added', () => {
        open(['1', '2']);
        useAnimeStore.setState({
            library: [makeAnime([makeEpisode({ id: 1, number: '1', status: 'idle', filePath: null, sizeBytes: null })], { id: 4, title: 'Cyberpunk: Edgerunners' })]
        });
        render(<AnimeSearch />);
        expect(screen.getByRole('button', { name: 'VIEW IN LIBRARY' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'ADD TO LIBRARY' })).not.toBeInTheDocument();
    });

    it('offers to add the anime when only another anime is in the library', () => {
        open(['1']);
        useAnimeStore.setState({
            library: [makeAnime([makeEpisode({ id: 2 })], { id: 5, title: 'Cyberpunk: Edgerunners 2' })]
        });
        render(<AnimeSearch />);
        expect(screen.queryByRole('button', { name: 'VIEW IN LIBRARY' })).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'ADD TO LIBRARY' })).toBeEnabled();
    });

    it('goes to the library with that anime open when the button is used', async () => {
        const user = userEvent.setup();
        open(['1']);
        useAnimeStore.setState({ library: [makeAnime([makeEpisode({ id: 1, number: '1' })], { id: 4, title: 'Cyberpunk: Edgerunners' })] });
        render(<AnimeSearch />);
        await user.click(screen.getByRole('button', { name: 'VIEW IN LIBRARY' }));
        expect(useAnimeStore.getState()).toMatchObject({ view: 'library', selection: null, libraryFocus: 4 });
    });

    describe('episodes that the source has and the library does not', () => {
        const IN_LIBRARY = makeAnime([makeEpisode({ id: 1, number: '1' }), makeEpisode({ id: 2, number: '2', status: 'idle', filePath: null, sizeBytes: null })], {
            id: 4,
            title: 'Cyberpunk: Edgerunners'
        });

        it('offers one button that adds the new episodes, with how many they are, beside the one that views the anime in the library', () => {
            open(['1', '2', '3', '4']);
            useAnimeStore.setState({ library: [IN_LIBRARY] });
            render(<AnimeSearch />);

            expect(screen.getByRole('button', { name: 'ADD NEW EPISODES (2)' })).toBeEnabled();
            expect(screen.getByRole('button', { name: 'VIEW IN LIBRARY' })).toBeInTheDocument();
            expect(screen.queryByRole('button', { name: 'ADD TO LIBRARY' })).not.toBeInTheDocument();
            expect(screen.getAllByRole('button').map((button) => {
                return button.textContent;
            })).toEqual(['BACK', 'ADD NEW EPISODES (2)', 'VIEW IN LIBRARY', 'EP 1', 'EP 2', 'EP 3', 'EP 4']);
        });

        it('adds the episodes of the opened anime without asking for a series, as the library has it already', async () => {
            const user = userEvent.setup();
            const addToLibrary = vi.fn().mockResolvedValue(true);
            open(['1', '2', '3']);
            useAnimeStore.setState({ library: [IN_LIBRARY], addToLibrary });
            render(<AnimeSearch />);

            await user.click(screen.getByRole('button', { name: 'ADD NEW EPISODES (1)' }));

            expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
            expect(addToLibrary).toHaveBeenCalledTimes(1);
            expect(addToLibrary).toHaveBeenCalledWith(null);
        });

        it('sends the request of the anime that is in the library, with no series, once the button is used', async () => {
            const user = userEvent.setup();
            mock.api.addAnimeToLibrary.mockResolvedValue({ ok: true, anime: IN_LIBRARY });
            open(['1', '2', '3']);
            useAnimeStore.setState({ library: [IN_LIBRARY] });
            render(<AnimeSearch />);

            await user.click(screen.getByRole('button', { name: 'ADD NEW EPISODES (1)' }));

            expect(mock.api.addAnimeToLibrary).toHaveBeenCalledTimes(1);
            expect(mock.api.addAnimeToLibrary).toHaveBeenCalledWith({
                title: 'Cyberpunk: Edgerunners',
                query: 'cyberpunk',
                index: RESULTS[0]?.index,
                episodes: ['1', '2', '3'],
                series: null,
                season: null,
                seasonName: null
            });
        });

        it('does not offer it when the library has every episode of the source, downloaded or not', () => {
            open(['1', '2']);
            useAnimeStore.setState({ library: [IN_LIBRARY] });
            render(<AnimeSearch />);
            expect(screen.queryByRole('button', { name: /^ADD NEW EPISODES/ })).not.toBeInTheDocument();
            expect(screen.getByRole('button', { name: 'VIEW IN LIBRARY' })).toBeInTheDocument();
        });

        it('does not offer it when the anime is not in the library', () => {
            open(['1', '2', '3']);
            useAnimeStore.setState({ library: [makeAnime([makeEpisode({ id: 2, number: '1' })], { id: 5, title: 'Cyberpunk: Edgerunners 2' })] });
            render(<AnimeSearch />);
            expect(screen.queryByRole('button', { name: /^ADD NEW EPISODES/ })).not.toBeInTheDocument();
            expect(screen.getByRole('button', { name: 'ADD TO LIBRARY' })).toBeEnabled();
        });

        it('does not offer it while the episodes are loading or when they failed', () => {
            open([], { status: 'loading' });
            useAnimeStore.setState({ library: [IN_LIBRARY] });
            const { unmount } = render(<AnimeSearch />);
            expect(screen.queryByRole('button', { name: /^ADD NEW EPISODES/ })).not.toBeInTheDocument();
            unmount();

            open([], { status: 'error', error: { code: 'NETWORK', raw: 'curl exit 6' } });
            render(<AnimeSearch />);
            expect(screen.queryByRole('button', { name: /^ADD NEW EPISODES/ })).not.toBeInTheDocument();
        });
    });

    describe('series and season', () => {
        async function openDialog(user: ReturnType<typeof userEvent.setup>): Promise<ReturnType<typeof within>> {
            await user.click(screen.getByRole('button', { name: 'ADD TO LIBRARY' }));
            return within(screen.getByRole('dialog', { name: 'Add to the library' }));
        }

        it('does not show the fields of the series on the page of an anime that is not in the library yet: they are asked when it is added', () => {
            open(['1']);
            render(<AnimeSearch />);
            expect(screen.queryByRole('textbox', { name: 'Series' })).not.toBeInTheDocument();
            expect(screen.queryByRole('spinbutton', { name: 'Order' })).not.toBeInTheDocument();
            expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        });

        it('opens a window that explains the series and the order, and that the series cannot change afterwards', async () => {
            const user = userEvent.setup();
            open(['1']);
            render(<AnimeSearch />);
            const dialog = await openDialog(user);

            expect(dialog.getByRole('heading', { name: 'Add to the library' })).toBeInTheDocument();
            expect(screen.getByRole('dialog')).toHaveAttribute('aria-modal', 'true');
            expect(dialog.getByText('Adds the anime and all its episodes to the library. Nothing is downloaded.')).toBeInTheDocument();
            expect(dialog.getByText('Series: the group the anime belongs to, such as all the seasons of the same show.')).toBeInTheDocument();
            expect(dialog.getByText('Order: the place of this season in the series (1, 2, 3…). Each order is used once per series.')).toBeInTheDocument();
            expect(dialog.getByText('The series cannot be changed after adding.')).toBeInTheDocument();
            expect(dialog.getByRole('button', { name: 'CONFIRM' })).toBeEnabled();
            expect(dialog.getByRole('button', { name: 'CANCEL' })).toBeEnabled();
            expect(mock.api.addAnimeToLibrary).not.toHaveBeenCalled();
        });

        it('suggests the series and the season from the title', async () => {
            const user = userEvent.setup();
            useAnimeStore.setState({
                search: { ...INITIAL_SEARCH, status: 'done', results: RESULTS, searchedQuery: 'cyberpunk' },
                selection: { result: { index: 3, title: 'Frieren: Beyond Journey\'s End Season 2' }, query: 'frieren', status: 'ready', episodes: ['1'], error: null }
            });
            render(<AnimeSearch />);
            const dialog = await openDialog(user);
            expect(dialog.getByRole('textbox', { name: 'Series' })).toHaveValue('Frieren: Beyond Journey\'s End');
            expect(dialog.getByRole('spinbutton', { name: 'Order' })).toHaveValue(2);
        });

        it.each([
            ['CANCEL', async (user: ReturnType<typeof userEvent.setup>) => { await user.click(screen.getByRole('button', { name: 'CANCEL' })); }],
            ['Escape', async (user: ReturnType<typeof userEvent.setup>) => { await user.keyboard('{Escape}'); }]
        ] as const)('closes the window without adding anything with %s', async (_label, close) => {
            const user = userEvent.setup();
            open(['1']);
            render(<AnimeSearch />);
            await openDialog(user);
            await close(user);

            expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
            expect(mock.api.addAnimeToLibrary).not.toHaveBeenCalled();
            expect(screen.getByRole('button', { name: 'ADD TO LIBRARY' })).toBeInTheDocument();
        });

        it('does not offer to change the series of an anime that is in the library: it shows the one it has, as text', () => {
            open(['1']);
            useAnimeStore.setState({
                library: [makeAnime([makeEpisode({ id: 1 })], { id: 4, title: 'Cyberpunk: Edgerunners', series: 'Cyberpunk', season: 5, seasonName: 'The Fifth' })]
            });
            render(<AnimeSearch />);
            expect(screen.queryByRole('textbox', { name: 'Series' })).not.toBeInTheDocument();
            expect(screen.queryByRole('spinbutton', { name: 'Order' })).not.toBeInTheDocument();
            expect(screen.queryByRole('textbox', { name: 'Name shown' })).not.toBeInTheDocument();
            expect(screen.getByTestId('anime-series-info')).toHaveTextContent('In the series "Cyberpunk", order 5.');
        });

        it('shows nothing about a series for an anime in the library that is on its own', () => {
            open(['1']);
            useAnimeStore.setState({ library: [makeAnime([makeEpisode({ id: 1 })], { id: 4, title: 'Cyberpunk: Edgerunners' })] });
            render(<AnimeSearch />);
            expect(screen.queryByRole('textbox', { name: 'Series' })).not.toBeInTheDocument();
            expect(screen.queryByTestId('anime-series-info')).not.toBeInTheDocument();
        });

        it('starts with no name, and says in its hint what is shown instead', async () => {
            const user = userEvent.setup();
            open(['1']);
            render(<AnimeSearch />);
            const dialog = await openDialog(user);
            const name = dialog.getByRole('textbox', { name: 'Name shown' });
            expect(name).toHaveValue('');
            expect(name).toHaveAttribute('placeholder', 'Shown instead of "SEASON 1" (optional)');
        });

        it('does not take more of a name than can be kept', async () => {
            const user = userEvent.setup();
            open(['1']);
            render(<AnimeSearch />);
            const dialog = await openDialog(user);
            await user.type(dialog.getByRole('textbox', { name: 'Name shown' }), 'a'.repeat(70));
            expect(dialog.getByRole('textbox', { name: 'Name shown' })).toHaveValue('a'.repeat(60));
        });

        it('offers the series of the library, once each, matching what is typed', async () => {
            const user = userEvent.setup();
            open(['1']);
            useAnimeStore.setState({
                library: [
                    makeAnime([], { id: 1, title: 'Bleach', series: 'Bleach', season: 1 }),
                    makeAnime([], { id: 2, title: 'Frieren 2', series: 'Frieren', season: 2 }),
                    makeAnime([], { id: 3, title: 'Frieren', series: 'frieren', season: 1 })
                ]
            });
            render(<AnimeSearch />);
            const dialog = await openDialog(user);
            const field = dialog.getByRole('textbox', { name: 'Series' });
            expect(field).toHaveValue('Cyberpunk: Edgerunners');
            expect(screen.queryByRole('listbox')).not.toBeInTheDocument();

            await user.clear(field);
            expect(
                within(screen.getByRole('listbox', { name: 'In the library' }))
                    .getAllByRole('option')
                    .map((option) => {
                        return option.textContent;
                    })
            ).toEqual(['Bleach', 'Frieren']);
            await user.type(field, 'fri');
            expect(within(screen.getByRole('listbox', { name: 'In the library' })).getAllByRole('option')).toHaveLength(1);
        });

        it('puts the series that is picked in the field, and keeps a new name when none is picked', async () => {
            const user = userEvent.setup();
            open(['1']);
            useAnimeStore.setState({ library: [makeAnime([], { id: 2, title: 'Frieren', series: 'Frieren', season: 1 })] });
            render(<AnimeSearch />);
            const dialog = await openDialog(user);
            const field = dialog.getByRole('textbox', { name: 'Series' });

            await user.clear(field);
            await user.click(screen.getByRole('option', { name: 'Frieren' }));
            expect(field).toHaveValue('Frieren');
            expect(screen.queryByRole('listbox')).not.toBeInTheDocument();

            await user.clear(field);
            await user.type(field, 'Brand new');
            expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
            expect(field).toHaveValue('Brand new');
        });

        it('offers nothing when the library has no series', async () => {
            const user = userEvent.setup();
            open(['1']);
            render(<AnimeSearch />);
            const dialog = await openDialog(user);
            await user.click(dialog.getByRole('textbox', { name: 'Series' }));
            expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
        });

        it('adds the anime to the library with all its episodes, under the series and the season that were typed, once it is confirmed', async () => {
            const user = userEvent.setup();
            const added = makeAnime(
                [makeEpisode({ id: 1, number: '1', status: 'idle', filePath: null, sizeBytes: null }), makeEpisode({ id: 2, number: '2', status: 'idle', filePath: null, sizeBytes: null })],
                { id: 4, title: 'Cyberpunk: Edgerunners', series: 'Cyberpunk', season: 3, seasonName: 'The Third' }
            );
            mock.api.addAnimeToLibrary.mockResolvedValue({ ok: true, anime: added });
            mock.api.listAnimeLibrary.mockResolvedValue([added]);
            open(['1', '2']);
            render(<AnimeSearch />);
            const dialog = await openDialog(user);

            await user.clear(dialog.getByRole('textbox', { name: 'Series' }));
            await user.type(dialog.getByRole('textbox', { name: 'Series' }), 'Cyberpunk');
            await user.clear(dialog.getByRole('spinbutton', { name: 'Order' }));
            await user.type(dialog.getByRole('spinbutton', { name: 'Order' }), '3');
            await user.type(dialog.getByRole('textbox', { name: 'Name shown' }), 'The Third');
            expect(mock.api.addAnimeToLibrary).not.toHaveBeenCalled();
            await user.click(dialog.getByRole('button', { name: 'CONFIRM' }));

            expect(mock.api.addAnimeToLibrary).toHaveBeenCalledTimes(1);
            expect(mock.api.addAnimeToLibrary).toHaveBeenCalledWith({
                title: 'Cyberpunk: Edgerunners',
                query: 'cyberpunk',
                index: 1,
                episodes: ['1', '2'],
                series: 'Cyberpunk',
                season: 3,
                seasonName: 'The Third'
            });
            expect(mock.api.downloadAnime).not.toHaveBeenCalled();
            expect(await screen.findByRole('button', { name: 'VIEW IN LIBRARY' })).toBeInTheDocument();
            expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
            expect(useAppStore.getState().notice).toEqual({ kind: 'info', message: 'Added to the library: Cyberpunk: Edgerunners (2 episodes).' });
            expect(screen.queryByRole('textbox', { name: 'Series' })).not.toBeInTheDocument();
            expect(screen.getByTestId('anime-series-info')).toHaveTextContent('In the series "Cyberpunk", order 3.');
            expect(screen.queryByRole('button', { name: 'ADD TO LIBRARY' })).not.toBeInTheDocument();
        });

        it('adds the anime on its own when the series is left empty', async () => {
            const user = userEvent.setup();
            mock.api.addAnimeToLibrary.mockResolvedValue({ ok: true, anime: makeAnime([makeEpisode({ id: 1, status: 'idle' })], { title: 'Cyberpunk: Edgerunners' }) });
            open(['1']);
            render(<AnimeSearch />);
            const dialog = await openDialog(user);
            await user.clear(dialog.getByRole('textbox', { name: 'Series' }));
            await user.click(dialog.getByRole('button', { name: 'CONFIRM' }));
            expect(mock.api.addAnimeToLibrary).toHaveBeenCalledWith({
                title: 'Cyberpunk: Edgerunners',
                query: 'cyberpunk',
                index: 1,
                episodes: ['1'],
                series: null,
                season: null,
                seasonName: null
            });
        });

        describe('an order that the series already uses', () => {
            const IN_SERIES = [
                makeAnime([], { id: 1, title: 'Frieren', series: 'Frieren', season: 1 }),
                makeAnime([], { id: 2, title: 'Frieren 2', series: 'frieren', season: 3 }),
                makeAnime([], { id: 3, title: 'Bleach', series: 'Bleach', season: 7 })
            ];

            it('warns that existing orders will shift up by 1 and still allows confirming', async () => {
                const user = userEvent.setup();
                mock.api.addAnimeToLibrary.mockResolvedValue({ ok: true, anime: makeAnime([makeEpisode({ id: 1, status: 'idle' })], { title: 'Cyberpunk: Edgerunners', series: 'Frieren', season: 3 }) });
                open(['1']);
                useAnimeStore.setState({ library: IN_SERIES });
                render(<AnimeSearch />);
                const dialog = await openDialog(user);
                await user.clear(dialog.getByRole('textbox', { name: 'Series' }));
                await user.type(dialog.getByRole('textbox', { name: 'Series' }), 'FRIEREN');
                await user.clear(dialog.getByRole('spinbutton', { name: 'Order' }));
                await user.type(dialog.getByRole('spinbutton', { name: 'Order' }), '3');

                expect(dialog.getByRole('status')).toHaveTextContent('Order 3 is already used. Existing orders from 3 upward will move up by 1.');
                expect(dialog.queryByRole('alert')).not.toBeInTheDocument();
                expect(dialog.getByRole('button', { name: 'CONFIRM' })).toBeEnabled();
                await user.click(dialog.getByRole('button', { name: 'CONFIRM' }));
                expect(mock.api.addAnimeToLibrary).toHaveBeenCalledWith({
                    title: 'Cyberpunk: Edgerunners',
                    query: 'cyberpunk',
                    index: 1,
                    episodes: ['1'],
                    series: 'FRIEREN',
                    season: 3,
                    seasonName: null
                });
            });

            it('clears the shift notice once a free order is chosen', async () => {
                const user = userEvent.setup();
                mock.api.addAnimeToLibrary.mockResolvedValue({ ok: true, anime: makeAnime([makeEpisode({ id: 1, status: 'idle' })], { title: 'Cyberpunk: Edgerunners', series: 'Frieren', season: 4 }) });
                open(['1']);
                useAnimeStore.setState({ library: IN_SERIES });
                render(<AnimeSearch />);
                const dialog = await openDialog(user);
                await user.clear(dialog.getByRole('textbox', { name: 'Series' }));
                await user.type(dialog.getByRole('textbox', { name: 'Series' }), 'Frieren');
                await user.clear(dialog.getByRole('spinbutton', { name: 'Order' }));
                await user.type(dialog.getByRole('spinbutton', { name: 'Order' }), '1');
                expect(dialog.getByRole('status')).toHaveTextContent('Order 1 is already used. Existing orders from 1 upward will move up by 1.');
                expect(dialog.getByRole('button', { name: 'CONFIRM' })).toBeEnabled();

                await user.clear(dialog.getByRole('spinbutton', { name: 'Order' }));
                await user.type(dialog.getByRole('spinbutton', { name: 'Order' }), '4');

                expect(dialog.queryByRole('status')).not.toBeInTheDocument();
                expect(dialog.queryByRole('alert')).not.toBeInTheDocument();
                expect(dialog.getByRole('button', { name: 'CONFIRM' })).toBeEnabled();
                await user.click(dialog.getByRole('button', { name: 'CONFIRM' }));
                expect(mock.api.addAnimeToLibrary).toHaveBeenCalledWith(expect.objectContaining({ series: 'Frieren', season: 4 }));
            });

            it('only counts the orders of the same series', async () => {
                const user = userEvent.setup();
                open(['1']);
                useAnimeStore.setState({ library: IN_SERIES });
                render(<AnimeSearch />);
                const dialog = await openDialog(user);
                await user.clear(dialog.getByRole('textbox', { name: 'Series' }));
                await user.type(dialog.getByRole('textbox', { name: 'Series' }), 'Frieren');
                await user.clear(dialog.getByRole('spinbutton', { name: 'Order' }));
                await user.type(dialog.getByRole('spinbutton', { name: 'Order' }), '7');
                expect(dialog.queryByRole('alert')).not.toBeInTheDocument();

                await user.clear(dialog.getByRole('textbox', { name: 'Series' }));
                await user.type(dialog.getByRole('textbox', { name: 'Series' }), 'Bleach');
                await user.clear(dialog.getByRole('spinbutton', { name: 'Order' }));
                await user.type(dialog.getByRole('spinbutton', { name: 'Order' }), '1');
                expect(dialog.queryByRole('alert')).not.toBeInTheDocument();
                expect(dialog.getByRole('button', { name: 'CONFIRM' })).toBeEnabled();
            });

            it('is put in the field already as the next one, when the series typed uses the order that is there, so the anime can be confirmed', async () => {
                const user = userEvent.setup();
                mock.api.addAnimeToLibrary.mockResolvedValue({ ok: true, anime: makeAnime([makeEpisode({ id: 1, status: 'idle' })], { title: 'Cyberpunk: Edgerunners', series: 'Frieren', season: 4 }) });
                open(['1']);
                useAnimeStore.setState({ library: IN_SERIES });
                render(<AnimeSearch />);
                const dialog = await openDialog(user);
                expect(dialog.getByRole('spinbutton', { name: 'Order' })).toHaveValue(1);

                await user.clear(dialog.getByRole('textbox', { name: 'Series' }));
                await user.type(dialog.getByRole('textbox', { name: 'Series' }), 'Frieren');

                expect(dialog.getByRole('spinbutton', { name: 'Order' })).toHaveValue(4);
                expect(dialog.queryByRole('alert')).not.toBeInTheDocument();
                expect(dialog.getByRole('button', { name: 'CONFIRM' })).toBeEnabled();
                await user.click(dialog.getByRole('button', { name: 'CONFIRM' }));
                expect(mock.api.addAnimeToLibrary).toHaveBeenCalledWith({
                    title: 'Cyberpunk: Edgerunners',
                    query: 'cyberpunk',
                    index: 1,
                    episodes: ['1'],
                    series: 'Frieren',
                    season: 4,
                    seasonName: null
                });
            });

            it('is put in the field as the next one when the series is picked from the ones of the library', async () => {
                const user = userEvent.setup();
                open(['1']);
                useAnimeStore.setState({ library: IN_SERIES });
                render(<AnimeSearch />);
                const dialog = await openDialog(user);
                await user.clear(dialog.getByRole('textbox', { name: 'Series' }));

                await user.click(screen.getByRole('option', { name: 'Frieren' }));

                expect(dialog.getByRole('textbox', { name: 'Series' })).toHaveValue('Frieren');
                expect(dialog.getByRole('spinbutton', { name: 'Order' })).toHaveValue(4);
                expect(dialog.queryByRole('alert')).not.toBeInTheDocument();
            });

            it('is left as it is when the series typed does not use the order that is there', async () => {
                const user = userEvent.setup();
                open(['1']);
                useAnimeStore.setState({ library: [makeAnime([], { id: 5, title: 'Naruto Season 2', series: 'Naruto', season: 2 })] });
                render(<AnimeSearch />);
                const dialog = await openDialog(user);

                await user.clear(dialog.getByRole('textbox', { name: 'Series' }));
                await user.type(dialog.getByRole('textbox', { name: 'Series' }), 'Naruto');

                expect(dialog.getByRole('spinbutton', { name: 'Order' })).toHaveValue(1);
                expect(dialog.queryByRole('alert')).not.toBeInTheDocument();
            });

            it('is left as it was typed when the name of the series goes on to one that no series has', async () => {
                const user = userEvent.setup();
                open(['1']);
                useAnimeStore.setState({ library: IN_SERIES });
                render(<AnimeSearch />);
                const dialog = await openDialog(user);
                await user.clear(dialog.getByRole('textbox', { name: 'Series' }));
                await user.type(dialog.getByRole('textbox', { name: 'Series' }), 'Frieren');
                await user.clear(dialog.getByRole('spinbutton', { name: 'Order' }));
                await user.type(dialog.getByRole('spinbutton', { name: 'Order' }), '2');

                await user.type(dialog.getByRole('textbox', { name: 'Series' }), ' 2');

                expect(dialog.getByRole('textbox', { name: 'Series' })).toHaveValue('Frieren 2');
                expect(dialog.getByRole('spinbutton', { name: 'Order' })).toHaveValue(2);
                expect(dialog.queryByRole('alert')).not.toBeInTheDocument();
            });

            it('starts as the next one when the title suggests a series that uses the order it suggests', async () => {
                const user = userEvent.setup();
                useAnimeStore.setState({
                    search: { ...INITIAL_SEARCH, status: 'done', results: RESULTS, searchedQuery: 'frieren' },
                    selection: { result: { index: 3, title: 'Frieren: Beyond Journey\'s End Season 2' }, query: 'frieren', status: 'ready', episodes: ['1'], error: null },
                    library: [
                        makeAnime([], { id: 1, title: 'Frieren: Beyond Journey\'s End', series: 'Frieren: Beyond Journey\'s End', season: 1 }),
                        makeAnime([], { id: 2, title: 'Frieren: Beyond Journey\'s End 2', series: 'Frieren: Beyond Journey\'s End', season: 2 })
                    ]
                });
                render(<AnimeSearch />);

                const dialog = await openDialog(user);

                expect(dialog.getByRole('textbox', { name: 'Series' })).toHaveValue('Frieren: Beyond Journey\'s End');
                expect(dialog.getByRole('spinbutton', { name: 'Order' })).toHaveValue(3);
                expect(dialog.queryByRole('alert')).not.toBeInTheDocument();
            });

            it('is not checked when the anime stays on its own', async () => {
                const user = userEvent.setup();
                open(['1']);
                useAnimeStore.setState({ library: IN_SERIES });
                render(<AnimeSearch />);
                const dialog = await openDialog(user);
                await user.clear(dialog.getByRole('textbox', { name: 'Series' }));
                expect(dialog.queryByRole('alert')).not.toBeInTheDocument();
                expect(dialog.getByRole('button', { name: 'CONFIRM' })).toBeEnabled();
            });
        });

        it('says so when the season typed is not valid, adds nothing and keeps the window open', async () => {
            const user = userEvent.setup();
            open(['1']);
            render(<AnimeSearch />);
            const dialog = await openDialog(user);
            await user.clear(dialog.getByRole('spinbutton', { name: 'Order' }));
            await user.type(dialog.getByRole('spinbutton', { name: 'Order' }), '0');
            await user.click(dialog.getByRole('button', { name: 'CONFIRM' }));
            expect(mock.api.addAnimeToLibrary).not.toHaveBeenCalled();
            expect(useAppStore.getState().notice).toEqual({ kind: 'error', message: 'Give a series name (up to 100 characters), an order from 1 to 99 and a name of up to 60 characters.' });
            expect(screen.getByRole('dialog')).toBeInTheDocument();
        });

        it('says why shifting failed when it would exceed 99, adds nothing and keeps the window open to change it', async () => {
            const user = userEvent.setup();
            mock.api.addAnimeToLibrary.mockResolvedValue({ ok: false, reason: 'season-overflow' });
            open(['1']);
            render(<AnimeSearch />);
            const dialog = await openDialog(user);
            await user.click(dialog.getByRole('button', { name: 'CONFIRM' }));
            expect(mock.api.addAnimeToLibrary).toHaveBeenCalledWith({
                title: 'Cyberpunk: Edgerunners',
                query: 'cyberpunk',
                index: 1,
                episodes: ['1'],
                series: 'Cyberpunk: Edgerunners',
                season: 1,
                seasonName: null
            });
            expect(useAppStore.getState().notice).toEqual({ kind: 'error', message: 'Cannot shift orders because one would exceed 99.' });
            expect(mock.api.listAnimeLibrary).not.toHaveBeenCalled();
            expect(screen.getByRole('dialog')).toBeInTheDocument();
            expect(dialog.getByRole('button', { name: 'CONFIRM' })).toBeEnabled();
            expect(useAnimeStore.getState().library).toEqual([]);
        });

        it.each([
            ['busy', 'The anime folder is being migrated. Try again when it is done.'],
            ['invalid', 'The anime could not be added to the library.']
        ] as const)('says why the anime could not be added when the app answers %s', async (reason, message) => {
            const user = userEvent.setup();
            mock.api.addAnimeToLibrary.mockResolvedValue({ ok: false, reason });
            open(['1']);
            render(<AnimeSearch />);
            const dialog = await openDialog(user);
            await user.click(dialog.getByRole('button', { name: 'CONFIRM' }));
            expect(useAppStore.getState().notice).toEqual({ kind: 'error', message });
        });
    });

    it('does not mark anything when the anime is not in the library', () => {
        open(['1']);
        render(<AnimeSearch />);
        expect(screen.getByRole('button', { name: 'EP 1' })).not.toHaveClass('episode-chip--done');
    });
});

describe('AnimeSearch cards with a cover', () => {
    function showResults(library: ReturnType<typeof makeAnime>[] = []): void {
        useAnimeStore.setState({ search: { ...INITIAL_SEARCH, status: 'done', results: RESULTS, searchedQuery: 'cyberpunk' }, library });
    }

    it('lists the results as cards of a grid, each with a cover', () => {
        showResults();
        render(<AnimeSearch />);

        const list = screen.getByRole('list');
        expect(list).toHaveClass('cover-grid');
        const cards = screen.getAllByRole('listitem');
        expect(cards).toHaveLength(2);
        cards.forEach((card) => {
            expect(card).toHaveClass('history__item', 'cover-card', 'row--link');
            expect(card.querySelector('.cover')).not.toBeNull();
            expect(card.firstElementChild).toHaveClass('cover');
        });
    });

    it('does not look a cover up, nor tell the name is confirmed, for a result ani-cli picked on its own', () => {
        useAnimeStore.setState({
            search: { ...INITIAL_SEARCH, status: 'done', results: [{ index: 1, title: 'The Cold Sato-san is Only Sweet to Me', unconfirmed: true }], searchedQuery: 'The Cold Sato-san is Only Sweet to Me' }
        });
        render(<AnimeSearch />);

        const card = screen.getByRole('listitem');
        expect(within(card).getByTestId('anime-result-unconfirmed')).toHaveTextContent('ANIME PICKED BY THE SOURCE: THE NAME COULD NOT BE CONFIRMED');
        expect(within(card).getByText('COVER NOT FOUND')).toBeInTheDocument();
        expect(card.querySelector('img.cover')).toBeNull();
        expect(mock.api.findAnimeCover).not.toHaveBeenCalled();
    });

    it('says nothing about the name for the results whose title the source gave, and looks their cover up', () => {
        showResults();
        render(<AnimeSearch />);

        expect(screen.queryByTestId('anime-result-unconfirmed')).toBeNull();
        expect(mock.api.findAnimeCover).toHaveBeenCalledWith('Cyberpunk: Edgerunners');
    });

    it('looks the cover of each result up by its title', async () => {
        mock.api.findAnimeCover.mockImplementation(async (title: string) => {
            return title === 'Cyberpunk: Edgerunners' ? 'https://s4.anilist.co/cyberpunk.jpg' : null;
        });
        showResults();
        render(<AnimeSearch />);

        await waitFor(() => {
            expect(mock.api.findAnimeCover.mock.calls.map((call) => {
                return call[0];
            }).sort()).toEqual(['Cyberpunk: Edgerunners', 'Cyberpunk: Edgerunners 2']);
        });
        const [first, second] = screen.getAllByRole('listitem');
        await waitFor(() => {
            expect(first?.querySelector('img')).toHaveAttribute('src', 'https://s4.anilist.co/cyberpunk.jpg');
        });
        expect(within(second as HTMLElement).getByText('COVER NOT FOUND')).toBeInTheDocument();
    });

    it('puts the series and the button to the library at the bottom of the card, the series just above the button', () => {
        showResults([makeAnime([makeEpisode({ id: 1 })], { id: 4, title: 'Cyberpunk: Edgerunners', series: 'Cyberpunk', season: 1 })]);
        render(<AnimeSearch />);

        const [card] = screen.getAllByRole('listitem');
        const main = (card as HTMLElement).querySelector('.history__main') as HTMLElement;
        const footer = main.querySelector('.cover-card__footer') as HTMLElement;
        expect(main.lastElementChild).toBe(footer);
        expect(footer.children).toHaveLength(2);
        expect(footer.firstElementChild).toHaveTextContent('Cyberpunk · SEASON 1');
        expect(footer.firstElementChild).toHaveClass('history__meta');
        expect(footer.lastElementChild).toBe(within(footer).getByRole('button', { name: 'VIEW IN LIBRARY: Cyberpunk: Edgerunners' }));
        expect(main.firstElementChild).toHaveClass('history__title');
    });

    it('keeps the button alone in the footer when the anime is in the library but not in a series', () => {
        showResults([makeAnime([makeEpisode({ id: 1 })], { id: 4, title: 'Cyberpunk: Edgerunners' })]);
        render(<AnimeSearch />);

        const [card] = screen.getAllByRole('listitem');
        const footer = (card as HTMLElement).querySelector('.cover-card__footer') as HTMLElement;
        expect(footer.children).toHaveLength(1);
        expect(footer.firstElementChild).toBe(within(footer).getByRole('button', { name: 'VIEW IN LIBRARY: Cyberpunk: Edgerunners' }));
    });

    it('keeps the series and the button when the anime is in a series, whether or not an episode of it was downloaded', () => {
        showResults([makeAnime([makeEpisode({ id: 1, status: 'idle', filePath: null, sizeBytes: null })], { id: 4, title: 'Cyberpunk: Edgerunners', series: 'Cyberpunk', season: 1 })]);
        render(<AnimeSearch />);

        const [card] = screen.getAllByRole('listitem');
        const footer = (card as HTMLElement).querySelector('.cover-card__footer') as HTMLElement;
        expect(footer.children).toHaveLength(2);
        expect(footer.firstElementChild).toHaveTextContent('Cyberpunk · SEASON 1');
        expect(within(card as HTMLElement).getByRole('button', { name: 'VIEW IN LIBRARY: Cyberpunk: Edgerunners' })).toBeInTheDocument();
    });

    it('has no footer on a result that is not in the library, so its card is the same size as the others', () => {
        showResults();
        render(<AnimeSearch />);

        screen.getAllByRole('listitem').forEach((card) => {
            expect(card.querySelector('.cover-card__footer')).toBeNull();
            expect(within(card).getAllByRole('button')).toHaveLength(1);
        });
    });

    it('gives a card in the library and one that is not the same parts: the cover and the title, then the footer only where there is something for it', () => {
        showResults([makeAnime([makeEpisode({ id: 1 })], { id: 4, title: 'Cyberpunk: Edgerunners', series: 'Cyberpunk', season: 1 })]);
        render(<AnimeSearch />);

        const [inLibrary, other] = screen.getAllByRole('listitem') as [HTMLElement, HTMLElement];
        expect(inLibrary.firstElementChild).toHaveClass('cover');
        expect(other.firstElementChild).toHaveClass('cover');
        expect(inLibrary.querySelector('.history__main > .history__title')).not.toBeNull();
        expect(other.querySelector('.history__main > .history__title')).not.toBeNull();
        expect(inLibrary.querySelector('.cover-card__footer')).not.toBeNull();
        expect(other.querySelector('.cover-card__footer')).toBeNull();
    });
});

describe('AnimeDetail: the page of an anime', () => {
    it('shows the page of the anime as a detail screen with its cover, and no blurred cover behind the whole screen', async () => {
        mock.api.findAnimeCover.mockResolvedValue('https://s4.anilist.co/cover/edgerunners.jpg');
        useAnimeStore.setState({
            search: { ...INITIAL_SEARCH, status: 'done', results: RESULTS, searchedQuery: 'cyberpunk' },
            selection: { result: RESULTS[0] as AnimeSearchResult, query: 'cyberpunk', status: 'ready', episodes: ['1'], error: null }
        });
        const { container } = render(<AnimeSearch />);
        await waitFor(() => {
            expect(container.querySelector('.anime__detail img.cover')).toHaveAttribute('src', 'https://s4.anilist.co/cover/edgerunners.jpg');
        });
        expect(container.querySelector('.anime__detail')).toHaveClass('detail-screen');
        expect(document.querySelector('.backdrop')).toBeNull();
    });
});

describe('AnimeSearch with long lists', () => {
    let observers: ObservedEnd[] = [];

    beforeEach(() => {
        observers = stubIntersectionObserver();
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('draws the results by blocks of the grid, kept for the search that was made', () => {
        const hook = vi.spyOn(blockWindow, 'useBlockWindow');
        useAnimeStore.setState({ search: { ...INITIAL_SEARCH, query: 'cyberpunk', status: 'done', results: RESULTS, searchedQuery: 'cyberpunk', hasNextPage: false } });
        render(<AnimeSearch />);
        expect(hook).toHaveBeenLastCalledWith(RESULTS, 'anime-search:cyberpunk', 4);
        const grid = document.querySelector('ul.cover-grid');
        expect(grid).not.toBeNull();
        expect(Array.from(grid!.querySelectorAll('.history__title')).map((title) => {
            return title.textContent;
        })).toEqual(
            RESULTS.map((result) => {
                return result.title;
            })
        );
    });

    it('draws the first 60 episodes of an anime that was found, and the others when the end of the grid comes into view', () => {
        const episodes = Array.from({ length: 70 }, (_unused, index) => {
            return String(index + 1);
        });
        useAnimeStore.setState({
            search: { ...INITIAL_SEARCH, status: 'done', results: RESULTS, searchedQuery: 'cyberpunk' },
            selection: { result: RESULTS[0] as AnimeSearchResult, query: 'cyberpunk', status: 'ready', episodes, error: null }
        });
        render(<AnimeSearch />);
        const chips = (): Array<string | null> => {
            return screen.getAllByRole('button', { name: /^EP \d+$/ }).map((button) => {
                return button.textContent;
            });
        };
        expect(screen.getByText('70 EPISODES')).toBeInTheDocument();
        expect(chips()).toEqual(
            episodes.slice(0, 60).map((number) => {
                return `EP ${number}`;
            })
        );
        expect(screen.getByTestId('list-more').tagName).toBe('DIV');
        seeEnd(observers);
        expect(chips()).toEqual(
            episodes.map((number) => {
                return `EP ${number}`;
            })
        );
        expect(screen.queryByTestId('list-more')).not.toBeInTheDocument();
    });
});
