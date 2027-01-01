// @vitest-environment jsdom
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AnimeAiring } from '@shared/anime';
import { DEFAULT_SETTINGS } from '@shared/constants';
import { AnimeLibrary } from '@renderer/components/AnimeLibrary';
import { INITIAL_SEARCH, UNSUPPORTED_STATUS, useAnimeStore } from '@renderer/store/animeStore';
import { useAppStore } from '@renderer/store/appStore';
import { DEFAULT_SORT_PREFS, SORT_PREFS_STORAGE_KEY, useSortPrefsStore } from '@renderer/store/sortPrefsStore';
import { makeAnime, makeEpisode } from '../../helpers/animeFixtures';
import { makeAnimeHistory } from '../../helpers/homeFixtures';
import { installMockApi, type MockApiHandle } from '../../helpers/mockApi';
import { openErrorDialog } from '../../helpers/errorDialog';
import { answerDialog, confirmDialog } from '../../helpers/confirmDialog';
import { seeEnd, stubIntersectionObserver, type ObservedEnd } from '../../helpers/intersectionObserver';
import { expectNotFound } from '../../helpers/notFound';

let mock: MockApiHandle;
const initialApp = useAppStore.getState();
const initialAnime = useAnimeStore.getState();

beforeEach(() => {
    mock = installMockApi();
    useAppStore.setState({ ...initialApp, settings: DEFAULT_SETTINGS });
    useAnimeStore.setState({ ...initialAnime, status: UNSUPPORTED_STATUS, jobs: [], library: [], search: INITIAL_SEARCH, selection: null, playing: null });
    useSortPrefsStore.setState({ library: DEFAULT_SORT_PREFS.library, list: DEFAULT_SORT_PREFS.list });
    window.localStorage.removeItem(SORT_PREFS_STORAGE_KEY);
});

const LIBRARY = [
    makeAnime(
        [
            makeEpisode({ id: 1, number: '1', sizeBytes: 2 * 1024 ** 2 }),
            makeEpisode({ id: 2, number: '2', sizeBytes: 3 * 1024 ** 2, positionSeconds: 600, durationSeconds: 1440 }),
            makeEpisode({ id: 3, number: '3', sizeBytes: 1024, watched: true, positionSeconds: 1400, durationSeconds: 1440 }),
            makeEpisode({ id: 4, number: '4', status: 'error', sizeBytes: null, filePath: null, error: { code: 'NO_SOURCES', raw: 'No sources found for sub!' } }),
            makeEpisode({ id: 5, number: '5', status: 'cancelled', sizeBytes: null, filePath: null }),
            makeEpisode({ id: 6, number: '6', status: 'queued', sizeBytes: null, filePath: null })
        ],
        { id: 10, title: 'Naruto' }
    ),
    makeAnime([], { id: 11, title: 'Naruto' })
];

describe('AnimeLibrary', () => {
    it('shows an empty state, with a way to import a folder', () => {
        render(<AnimeLibrary />);
        expect(screen.getByText('// THE LIBRARY IS EMPTY. SEARCH AN ANIME AND ADD IT TO THE LIBRARY.')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'IMPORT LIBRARY' })).toBeInTheDocument();
        expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    });

    describe('series', () => {
        const SERIES_LIBRARY = [
            makeAnime([makeEpisode({ id: 1, number: '1' }), makeEpisode({ id: 2, number: '2', status: 'queued', filePath: null })], { id: 40, title: 'Frieren Season 2', series: 'Frieren', season: 2 }),
            makeAnime([makeEpisode({ id: 3, number: '1', filePath: '/lib/Frieren/Season 1/Episode 1/a.mp4' })], { id: 41, title: 'Frieren', series: 'Frieren', season: 1 }),
            makeAnime([makeEpisode({ id: 4, number: '1' })], { id: 42, title: 'Naruto' })
        ];

        it('joins the seasons of a series in one card, in order, and leaves the others on their own', () => {
            useAnimeStore.setState({ library: SERIES_LIBRARY });
            render(<AnimeLibrary />);

            const [series, alone] = screen.getAllByTestId('anime-card');
            expect(within(series as HTMLElement).getByRole('heading', { level: 3, name: 'Frieren' })).toBeInTheDocument();
            expect(within(series as HTMLElement).getByText('2 SEASONS')).toBeInTheDocument();
            expect(within(series as HTMLElement).queryByTestId('series-row')).not.toBeInTheDocument();
            expect(within(alone as HTMLElement).getByRole('heading', { level: 3, name: 'Naruto' })).toBeInTheDocument();
            expect(within(alone as HTMLElement).getByText('1 SEASON')).toBeInTheDocument();
            expect(within(alone as HTMLElement).getByRole('button', { name: 'OPEN SERIES: Naruto' })).toBeInTheDocument();
            expect(screen.queryByTestId('anime-season')).not.toBeInTheDocument();
            expect(within(series as HTMLElement).getByRole('button', { name: 'OPEN SERIES: Frieren' })).toBeInTheDocument();
            expect(screen.getByText('2 ANIMES')).toBeInTheDocument();
        });

        it('gives an anime on its own and a series the same card: the cover, the name, and at the bottom the number of seasons and the remove button', () => {
            useAnimeStore.setState({ library: SERIES_LIBRARY });
            render(<AnimeLibrary />);
            screen.getAllByTestId('anime-card').forEach((card) => {
                expect(card).toHaveClass('library__card', 'cover-card');
                expect(card.parentElement).toHaveClass('cover-grid');
                expect(card.querySelector('.cover')).not.toBeNull();
                expect(card.querySelector('header.job__head')).not.toBeNull();
                expect(card.querySelector('header.job__head .badge')).toBeNull();
                expect(card.querySelector('.library__body')).toBeNull();
                expect(within(card).getAllByRole('button')).toHaveLength(2);
                const footer = card.querySelector('.cover-card__footer') as HTMLElement;
                expect(footer.querySelector('.job__badges .badge')).not.toBeNull();
                expect(footer.querySelector('.library__footer')).not.toBeNull();
                expect(footer.firstElementChild).toHaveClass('job__badges');
                expect(footer.lastElementChild).toHaveClass('library__footer');
            });
            expect(screen.queryByTestId('anime-episode')).not.toBeInTheDocument();
        });

        it('only counts the seasons of a series on its card, however many there are', () => {
            const many = Array.from({ length: 8 }, (_unused, index) => {
                return makeAnime([makeEpisode({ id: 100 + index })], { id: 100 + index, title: `Big ${index + 1}`, series: 'Big', season: index + 1 });
            });
            useAnimeStore.setState({ library: many });
            render(<AnimeLibrary />);
            const [card] = screen.getAllByTestId('anime-card');
            expect(screen.getAllByTestId('anime-card')).toHaveLength(1);
            expect(within(card as HTMLElement).getByText('8 SEASONS')).toBeInTheDocument();
            expect(screen.queryByRole('list', { name: 'Seasons of Big' })).not.toBeInTheDocument();
        });

        it('shows no cover of its own in the hero of the series, only each season with its own cover on its card', async () => {
            const user = userEvent.setup();
            mock.api.findAnimeCover.mockResolvedValue('https://s4.anilist.co/cover/frieren.jpg');
            useAnimeStore.setState({ library: SERIES_LIBRARY });
            render(<AnimeLibrary />);

            await user.click(screen.getByRole('button', { name: 'OPEN SERIES: Frieren' }));

            const view = screen.getByTestId('series-view');
            expect(view).toHaveClass('job', 'job--done', 'series', 'detail', 'series--overview');
            expect(view.querySelector('.series__cover')).toBeNull();
            expect(view.querySelector('.detail__art')).toBeNull();
            await waitFor(() => {
                expect(view.querySelectorAll('img.cover')).toHaveLength(2);
            });
            const seasons = Array.from(view.querySelectorAll('img.cover'));
            expect(seasons).toHaveLength(2);
            seasons.forEach((cover) => {
                expect(cover).toHaveAttribute('src', 'https://s4.anilist.co/cover/frieren.jpg');
                expect(cover.closest('[data-testid="anime-season-cover"]')).not.toBeNull();
            });
            expect(view.querySelector('.cover--none')).toBeNull();
        });

        it('shows the cover of each season in its row, looked up by the title of that season', async () => {
            const user = userEvent.setup();
            mock.api.findAnimeCover.mockImplementation(async (title: string) => {
                return title === 'Frieren Season 2' ? 'https://s4.anilist.co/cover/frieren-2.jpg' : title === 'Frieren' ? 'https://s4.anilist.co/cover/frieren.jpg' : null;
            });
            useAnimeStore.setState({ library: SERIES_LIBRARY });
            render(<AnimeLibrary />);

            await user.click(screen.getByRole('button', { name: 'OPEN SERIES: Frieren' }));

            const rows = screen.getAllByTestId('anime-season');
            const covers = rows.map((row) => {
                return within(row).getByTestId('anime-season-cover');
            });
            expect(covers).toHaveLength(2);
            await waitFor(() => {
                expect(covers[0]!.querySelector('img.cover')).toHaveAttribute('src', 'https://s4.anilist.co/cover/frieren.jpg');
                expect(covers[1]!.querySelector('img.cover')).toHaveAttribute('src', 'https://s4.anilist.co/cover/frieren-2.jpg');
            });
            expect(mock.api.findAnimeCover).toHaveBeenCalledWith('Frieren');
            expect(mock.api.findAnimeCover).toHaveBeenCalledWith('Frieren Season 2');
        });

        it('says there is no cover in the row of a season that has none, without affecting the other seasons', async () => {
            const user = userEvent.setup();
            mock.api.findAnimeCover.mockImplementation(async (title: string) => {
                return title === 'Frieren' ? 'https://s4.anilist.co/cover/frieren.jpg' : null;
            });
            useAnimeStore.setState({ library: SERIES_LIBRARY });
            render(<AnimeLibrary />);

            await user.click(screen.getByRole('button', { name: 'OPEN SERIES: Frieren' }));

            const covers = screen.getAllByTestId('anime-season-cover');
            await waitFor(() => {
                expect(covers[1]!.querySelector('.cover--none')).toHaveTextContent('COVER NOT FOUND');
            });
            expect(covers[0]!.querySelector('img.cover')).toHaveAttribute('src', 'https://s4.anilist.co/cover/frieren.jpg');
        });

        describe('the cover of a series that has seasons without a cover', () => {
            const FRIEREN_ONE = 'https://s4.anilist.co/cover/frieren.jpg';
            const FRIEREN_TWO = 'https://s4.anilist.co/cover/frieren-2.jpg';

            beforeEach(() => {
                useAnimeStore.setState({ covers: {} });
            });

            it('shows on the card the cover of the first season, without looking the other seasons up', async () => {
                mock.api.findAnimeCover.mockImplementation(async (title: string) => {
                    return title === 'Frieren' ? FRIEREN_ONE : title === 'Frieren Season 2' ? FRIEREN_TWO : null;
                });
                useAnimeStore.setState({ library: SERIES_LIBRARY });
                render(<AnimeLibrary />);

                const [series] = screen.getAllByTestId('anime-card');
                await waitFor(() => {
                    expect((series as HTMLElement).querySelector('img.cover')).toHaveAttribute('src', FRIEREN_ONE);
                });
                expect(mock.api.findAnimeCover).not.toHaveBeenCalledWith('Frieren Season 2');
            });

            it('shows on the card the cover of the next season when the first has none', async () => {
                mock.api.findAnimeCover.mockImplementation(async (title: string) => {
                    return title === 'Frieren Season 2' ? FRIEREN_TWO : null;
                });
                useAnimeStore.setState({ library: SERIES_LIBRARY });
                render(<AnimeLibrary />);

                const [series] = screen.getAllByTestId('anime-card');
                await waitFor(() => {
                    expect((series as HTMLElement).querySelector('img.cover')).toHaveAttribute('src', FRIEREN_TWO);
                });
                expect(mock.api.findAnimeCover).toHaveBeenCalledWith('Frieren');
                expect(mock.api.findAnimeCover).toHaveBeenCalledWith('Frieren Season 2');
                expect(within(series as HTMLElement).queryByText('COVER NOT FOUND')).not.toBeInTheDocument();
            });

            it('says on the card the cover was not found when none of the seasons has one', async () => {
                mock.api.findAnimeCover.mockResolvedValue(null);
                useAnimeStore.setState({ library: SERIES_LIBRARY });
                render(<AnimeLibrary />);

                const [series] = screen.getAllByTestId('anime-card');
                await waitFor(() => {
                    expect(within(series as HTMLElement).getByText('COVER NOT FOUND')).toHaveClass('cover', 'cover--none');
                });
                expect((series as HTMLElement).querySelector('img')).toBeNull();
            });

            it('shows the cover of the next season on its own card, with no cover in the hero of the series', async () => {
                const user = userEvent.setup();
                mock.api.findAnimeCover.mockImplementation(async (title: string) => {
                    return title === 'Frieren Season 2' ? FRIEREN_TWO : null;
                });
                useAnimeStore.setState({ library: SERIES_LIBRARY });
                render(<AnimeLibrary />);

                await user.click(screen.getByRole('button', { name: 'OPEN SERIES: Frieren' }));

                const view = screen.getByTestId('series-view');
                const seasons = screen.getAllByTestId('anime-season-cover');
                await waitFor(() => {
                    expect(seasons[1]!.querySelector('img.cover')).toHaveAttribute('src', FRIEREN_TWO);
                });
                expect(view.querySelector(':scope > .detail__art')).toBeNull();
                expect(seasons[0]!.querySelector('.cover--none')).toHaveTextContent('COVER NOT FOUND');
                expect(document.querySelector('.backdrop')).toBeNull();
            });

            it('shows the cover of the first season on its card once it turns up', async () => {
                const user = userEvent.setup();
                mock.api.findAnimeCover.mockImplementation(async (title: string) => {
                    return title === 'Frieren Season 2' ? FRIEREN_TWO : null;
                });
                useAnimeStore.setState({ library: SERIES_LIBRARY });
                render(<AnimeLibrary />);
                await user.click(screen.getByRole('button', { name: 'OPEN SERIES: Frieren' }));
                const view = screen.getByTestId('series-view');
                const seasons = screen.getAllByTestId('anime-season-cover');
                await waitFor(() => {
                    expect(seasons[1]!.querySelector('img.cover')).toHaveAttribute('src', FRIEREN_TWO);
                });

                act(() => {
                    useAnimeStore.setState({ covers: { ...useAnimeStore.getState().covers, frieren: { status: 'found', url: FRIEREN_ONE } } });
                });

                await waitFor(() => {
                    expect(seasons[0]!.querySelector('img.cover')).toHaveAttribute('src', FRIEREN_ONE);
                });
                expect(view.querySelector(':scope > .detail__art')).toBeNull();
            });

            it('has no cover in the hero of the series when none of the seasons has one', async () => {
                const user = userEvent.setup();
                mock.api.findAnimeCover.mockResolvedValue(null);
                useAnimeStore.setState({ library: SERIES_LIBRARY });
                render(<AnimeLibrary />);

                await user.click(screen.getByRole('button', { name: 'OPEN SERIES: Frieren' }));

                const view = screen.getByTestId('series-view');
                const seasons = screen.getAllByTestId('anime-season-cover');
                await waitFor(() => {
                    expect(seasons[0]!.querySelector('.cover--none')).toHaveTextContent('COVER NOT FOUND');
                    expect(seasons[1]!.querySelector('.cover--none')).toHaveTextContent('COVER NOT FOUND');
                });
                expect(view.querySelector(':scope > .detail__art')).toBeNull();
                expect(view.querySelectorAll('.cover--none')).toHaveLength(2);
            });
        });

        it('opens the screen of a series, with every season and a way back to the cards', async () => {
            const user = userEvent.setup();
            useAnimeStore.setState({ library: SERIES_LIBRARY });
            render(<AnimeLibrary />);

            expect(useAnimeStore.getState().librarySeries).toBeNull();
            await user.click(screen.getByRole('button', { name: 'OPEN SERIES: Frieren' }));
            expect(useAnimeStore.getState().librarySeries).toBe('series-frieren');
            expect(screen.getByTestId('series-view')).toBeInTheDocument();
            expect(screen.getAllByTestId('anime-season')).toHaveLength(2);
            expect(screen.queryByRole('textbox', { name: 'Search the library' })).not.toBeInTheDocument();
            expect(screen.queryByTestId('anime-card')).not.toBeInTheDocument();
            expect(screen.getByRole('heading', { level: 3, name: 'Frieren' })).toBeInTheDocument();

            await user.click(screen.getByRole('button', { name: 'BACK TO LIBRARY' }));
            expect(useAnimeStore.getState().librarySeries).toBeNull();
            expect(screen.queryByTestId('series-view')).not.toBeInTheDocument();
            expect(screen.getAllByTestId('anime-card')).toHaveLength(2);
            expect(screen.getByRole('textbox', { name: 'Search the library' })).toBeInTheDocument();
            expect(screen.getByRole('textbox', { name: 'Search the library' })).toHaveAttribute('data-search-field', '');
        });

        it('opens and closes the screen of the series as the store says, as when the buttons of the mouse go back and forward', () => {
            useAnimeStore.setState({ library: SERIES_LIBRARY });
            render(<AnimeLibrary />);
            expect(screen.queryByTestId('series-view')).not.toBeInTheDocument();

            act(() => {
                useAnimeStore.setState({ librarySeries: 'series-frieren' });
            });
            expect(screen.getByTestId('series-view')).toBeInTheDocument();
            expect(screen.getByRole('heading', { level: 3, name: 'Frieren' })).toBeInTheDocument();

            act(() => {
                useAnimeStore.setState({ librarySeries: null });
            });
            expect(screen.queryByTestId('series-view')).not.toBeInTheDocument();
            expect(screen.getAllByTestId('anime-card')).toHaveLength(2);
        });

        it('forgets the anime that was in view when the screen of the series is closed', async () => {
            const user = userEvent.setup();
            Element.prototype.scrollIntoView = vi.fn();
            useAnimeStore.setState({ library: SERIES_LIBRARY, libraryFocus: 40, librarySeries: 'series-frieren' });
            render(<AnimeLibrary />);
            await user.click(screen.getByRole('button', { name: 'BACK TO LIBRARY' }));
            expect(useAnimeStore.getState()).toMatchObject({ libraryFocus: null, librarySeries: null });
        });

        it('opens the screen of an anime on its own from its card, where there is no season to edit because it has no series to order it in', async () => {
            const user = userEvent.setup();
            useAnimeStore.setState({ library: SERIES_LIBRARY });
            render(<AnimeLibrary />);
            await user.click(screen.getByRole('button', { name: 'OPEN SERIES: Naruto' }));
            expect(screen.getByRole('button', { name: 'BACK TO LIBRARY' })).toBeInTheDocument();
            expect(screen.queryByRole('button', { name: 'EDIT SEASON: Naruto' })).not.toBeInTheDocument();
            expect(screen.queryByRole('button', { name: 'EDIT SERIES: Naruto' })).not.toBeInTheDocument();
            expect(screen.queryByTestId('anime-episode')).not.toBeInTheDocument();
            await user.click(screen.getByRole('button', { name: /^SHOW EPISODES: / }));
            expect(screen.getAllByTestId('anime-episode')).toHaveLength(1);
            expect(screen.getByTestId('season-view')).toBeInTheDocument();
            expect(screen.queryByRole('button', { name: 'EDIT SEASON: Naruto' })).not.toBeInTheDocument();
            await user.click(screen.getByRole('button', { name: 'BACK' }));
            expect(screen.getByTestId('series-view')).toBeInTheDocument();
            await user.click(screen.getByRole('button', { name: 'BACK TO LIBRARY' }));
            expect(screen.getAllByTestId('anime-card')).toHaveLength(2);
        });

        it('goes back to the cards when what was open is gone (the series was removed)', async () => {
            const user = userEvent.setup();
            useAnimeStore.setState({ library: SERIES_LIBRARY });
            render(<AnimeLibrary />);
            await user.click(screen.getByRole('button', { name: 'OPEN SERIES: Frieren' }));
            act(() => {
                useAnimeStore.setState({ library: [SERIES_LIBRARY[2] as (typeof SERIES_LIBRARY)[number]] });
            });
            expect(screen.queryByTestId('series-view')).not.toBeInTheDocument();
            expect(screen.getAllByTestId('anime-card')).toHaveLength(1);
        });

        it('counts a series as one anime, however many seasons it has', () => {
            const three = [
                makeAnime([], { id: 50, title: 'Bleach', series: 'Bleach', season: 1 }),
                makeAnime([], { id: 51, title: 'Bleach: Arc', series: 'Bleach', season: 2 }),
                makeAnime([], { id: 52, title: 'Bleach: Another Arc', series: 'Bleach', season: 3 }),
                makeAnime([], { id: 53, title: 'Naruto' }),
                makeAnime([], { id: 54, title: 'One Piece', series: 'One Piece', season: 1 })
            ];
            useAnimeStore.setState({ library: three });
            render(<AnimeLibrary />);
            expect(screen.getByText('3 ANIMES')).toBeInTheDocument();
            expect(screen.getAllByTestId('anime-card')).toHaveLength(3);
        });

        it('counts what the search leaves, a series as one', async () => {
            const user = userEvent.setup();
            useAnimeStore.setState({ library: SERIES_LIBRARY });
            render(<AnimeLibrary />);
            await user.type(screen.getByRole('textbox', { name: 'Search the library' }), 'frieren');
            expect(screen.getByText('1 ANIMES')).toBeInTheDocument();
        });

        it('shows the name given to a season on its chip, and the number of its place when it has none', async () => {
            const user = userEvent.setup();
            useAnimeStore.setState({
                library: [
                    makeAnime([], { id: 60, title: 'Bleach', series: 'Bleach', season: 1 }),
                    makeAnime([], { id: 61, title: 'Bleach: Thousand-Year Blood War Arc', series: 'Bleach', season: 2, seasonName: 'Blood War' })
                ]
            });
            render(<AnimeLibrary />);
            await user.click(screen.getByRole('button', { name: 'OPEN SERIES: Bleach' }));
            const chips = screen.getAllByTestId('anime-season').map((season) => {
                return season.querySelector('.season__chip');
            });
            expect(chips.map((chip) => { return chip?.textContent; })).toEqual(['SEASON 1', 'Blood War']);
            expect(screen.getAllByRole('heading', { level: 4 })[1]).toHaveTextContent('Bleach: Thousand-Year Blood War Arc');
        });

        it('puts the seasons in the order of their place and not of their names', async () => {
            const user = userEvent.setup();
            useAnimeStore.setState({
                library: [
                    makeAnime([], { id: 70, title: 'C', series: 'Series', season: 1, seasonName: 'Zebra' }),
                    makeAnime([], { id: 71, title: 'B', series: 'Series', season: 3, seasonName: 'Apple' }),
                    makeAnime([], { id: 72, title: 'A', series: 'Series', season: 2, seasonName: 'Mango' })
                ]
            });
            render(<AnimeLibrary />);
            await user.click(screen.getByRole('button', { name: 'OPEN SERIES: Series' }));
            expect(screen.getAllByTestId('anime-season').map((season) => { return season.querySelector('.season__chip')?.textContent; })).toEqual(['Zebra', 'Mango', 'Apple']);
        });

        it('lists the cards in alphabetical order: a series by its name and an anime on its own by its title', () => {
            useAnimeStore.setState({
                library: [
                    makeAnime([], { id: 80, title: 'Zero no Tsukaima' }),
                    makeAnime([], { id: 81, title: 'Bleach: Arc', series: 'Bleach', season: 2 }),
                    makeAnime([], { id: 82, title: 'cowboy bebop' }),
                    makeAnime([], { id: 83, title: 'Bleach', series: 'Bleach', season: 1 }),
                    makeAnime([], { id: 84, title: 'Árvore' }),
                    makeAnime([], { id: 85, title: 'Attack on Titan Season 2', series: 'Attack on Titan', season: 2 }),
                    makeAnime([], { id: 86, title: 'Attack on Titan', series: 'Attack on Titan', season: 1 })
                ]
            });
            render(<AnimeLibrary />);
            expect(screen.getAllByRole('heading', { level: 3 }).map((heading) => { return heading.textContent; })).toEqual(['Árvore', 'Attack on Titan', 'Bleach', 'cowboy bebop', 'Zero no Tsukaima']);
        });

        it('has the episodes of each season on the screen of the season, and the folder is on the screen of the series, not on a season', async () => {
            const user = userEvent.setup();
            useAnimeStore.setState({ library: SERIES_LIBRARY });
            render(<AnimeLibrary />);
            await user.click(screen.getByRole('button', { name: 'OPEN SERIES: Frieren' }));
            const [first, second] = screen.getAllByTestId('anime-season');

            expect(within(second as HTMLElement).queryByRole('button', { name: 'OPEN FOLDER: Frieren Season 2' })).not.toBeInTheDocument();
            await user.click(within(second as HTMLElement).getByRole('button', { name: /^SHOW EPISODES: / }));
            const secondView = screen.getByTestId('season-view');
            expect(secondView).toHaveAccessibleName('Frieren Season 2');
            expect(within(secondView).queryByRole('button', { name: /^OPEN FOLDER/ })).not.toBeInTheDocument();
            expect(within(secondView).getAllByTestId('anime-episode')).toHaveLength(2);
            await user.click(within(secondView).getByRole('button', { name: 'BACK' }));
            expect(screen.queryByTestId('season-view')).not.toBeInTheDocument();

            expect(within(screen.getAllByTestId('anime-season')[0] as HTMLElement).queryByRole('button', { name: /^OPEN FOLDER/ })).not.toBeInTheDocument();
            await user.click(within(screen.getAllByTestId('anime-season')[0] as HTMLElement).getByRole('button', { name: /^SHOW EPISODES: / }));
            expect(screen.getByTestId('season-view')).toHaveAccessibleName('Frieren');
            expect(within(screen.getByTestId('season-view')).getAllByTestId('anime-episode')).toHaveLength(1);
            expect(first).not.toBeNull();
            expect(mock.api.openAnimeFolder).not.toHaveBeenCalled();
        });

        it('lists the episodes of the season from the first, or from the last when the user chooses it, and keeps the choice for that anime', async () => {
            const user = userEvent.setup();
            const anime = makeAnime([makeEpisode({ id: 1, number: '1' }), makeEpisode({ id: 2, number: '2' }), makeEpisode({ id: 3, number: '3' })], { id: 1, title: 'Naruto' });
            useAnimeStore.setState({ library: [anime] });
            render(<AnimeLibrary />);
            await user.click(screen.getByRole('button', { name: 'OPEN SERIES: Naruto' }));
            await user.click(screen.getByRole('button', { name: /^SHOW EPISODES: / }));
            const view = screen.getByTestId('season-view');
            const episodes = (): string[] => {
                return within(view).getAllByTestId('anime-episode').map((row) => {
                    return row.textContent?.match(/EP \d+/)?.[0] ?? '';
                });
            };
            const order = within(view).getByRole('combobox', { name: 'Sort by' });
            expect(order).toHaveValue('asc');
            expect(order.closest('.list-order-bar')?.nextElementSibling).toHaveClass('episode-cards');
            expect(episodes()).toEqual(['EP 1', 'EP 2', 'EP 3']);
            await user.selectOptions(order, 'desc');
            expect(episodes()).toEqual(['EP 3', 'EP 2', 'EP 1']);
            expect(useSortPrefsStore.getState().list).toEqual({ chapters: {}, episodes: { 'sub|Naruto': 'desc' } });
        });

        it('starts the episodes of the season from the last one when that is the order kept for that anime', async () => {
            const user = userEvent.setup();
            useSortPrefsStore.setState({ list: { chapters: {}, episodes: { 'sub|Naruto': 'desc' } } });
            useAnimeStore.setState({ library: [makeAnime([makeEpisode({ id: 1, number: '1' }), makeEpisode({ id: 2, number: '2' })], { id: 1, title: 'Naruto' })] });
            render(<AnimeLibrary />);
            await user.click(screen.getByRole('button', { name: 'OPEN SERIES: Naruto' }));
            await user.click(screen.getByRole('button', { name: /^SHOW EPISODES: / }));
            expect(screen.getAllByTestId('anime-episode').map((row) => {
                return row.textContent?.match(/EP \d+/)?.[0] ?? '';
            })).toEqual(['EP 2', 'EP 1']);
        });

        it('keeps the order of the episodes of each anime on its own: another anime starts from the first one', async () => {
            const user = userEvent.setup();
            useSortPrefsStore.setState({ list: { chapters: {}, episodes: { 'sub|Naruto': 'desc' } } });
            const episodes = [makeEpisode({ id: 1, number: '1' }), makeEpisode({ id: 2, number: '2' })];
            useAnimeStore.setState({
                library: [
                    makeAnime(episodes, { id: 1, title: 'Naruto' }),
                    makeAnime(episodes, { id: 2, title: 'Bleach' })
                ]
            });
            render(<AnimeLibrary />);
            const shown = (): string[] => {
                return within(screen.getByTestId('season-view')).getAllByTestId('anime-episode').map((row) => {
                    return row.textContent?.match(/EP \d+/)?.[0] ?? '';
                });
            };
            for (const [title, expected] of [
                ['Naruto', ['EP 2', 'EP 1']],
                ['Bleach', ['EP 1', 'EP 2']]
            ] as const) {
                await user.click(screen.getByRole('button', { name: `OPEN SERIES: ${title}` }));
                await user.click(screen.getByRole('button', { name: /^SHOW EPISODES: / }));
                expect(shown()).toEqual(expected);
                await user.click(screen.getByRole('button', { name: 'BACK' }));
                await user.click(screen.getByRole('button', { name: 'BACK TO LIBRARY' }));
            }
        });

        it('keeps the secondary buttons and the editor of a season inside it, and the main ones on its row', async () => {
            const user = userEvent.setup();
            useAnimeStore.setState({ library: SERIES_LIBRARY });
            render(<AnimeLibrary />);
            await user.click(screen.getByRole('button', { name: 'OPEN SERIES: Frieren' }));
            const [first] = screen.getAllByTestId('anime-season');
            expect(within(first as HTMLElement).getByRole('button', { name: 'GO TO SOURCE: Frieren' })).toBeInTheDocument();
            expect(within(first as HTMLElement).getByRole('button', { name: /^SHOW EPISODES: / })).toBeInTheDocument();
            expect(within(first as HTMLElement).queryByRole('button', { name: /^EDIT SEASON/ })).not.toBeInTheDocument();
            expect(within(first as HTMLElement).queryByRole('button', { name: /^REMOVE ANIME/ })).not.toBeInTheDocument();
            expect(within(first as HTMLElement).queryByRole('button', { name: /^GET MORE EPISODES/ })).not.toBeInTheDocument();
            await user.click(within(first as HTMLElement).getByRole('button', { name: /^SHOW EPISODES: / }));
            const view = screen.getByTestId('season-view');
            expect(within(view).getByRole('button', { name: 'EDIT SEASON: Frieren' })).toBeInTheDocument();
            expect(within(view).getByRole('button', { name: 'REMOVE ANIME: Frieren' })).toBeInTheDocument();
            expect(within(view).getByRole('button', { name: 'GO TO SOURCE: Frieren' })).toBeInTheDocument();
        });

        it('opens the screen of the series, with the season in view and every season closed, when it comes from the search', () => {
            const scrollIntoView = vi.fn();
            Element.prototype.scrollIntoView = scrollIntoView;
            useAnimeStore.setState({ library: SERIES_LIBRARY, libraryFocus: 40, librarySeries: 'series-frieren' });
            render(<AnimeLibrary />);
            expect(screen.getByTestId('series-view')).toBeInTheDocument();
            expect(screen.getAllByTestId('anime-season')).toHaveLength(2);
            expect(screen.queryByTestId('anime-episode')).not.toBeInTheDocument();
            screen.getAllByRole('button', { name: /^SHOW EPISODES: / }).forEach((button) => {
                expect(button).not.toHaveAttribute('aria-expanded');
            });
            expect(screen.queryByTestId('season-view')).not.toBeInTheDocument();
            expect(scrollIntoView).toHaveBeenCalledTimes(1);
        });

        it('finds a series by its name, and a season by its title', async () => {
            const user = userEvent.setup();
            useAnimeStore.setState({ library: SERIES_LIBRARY });
            render(<AnimeLibrary />);
            const field = screen.getByRole('textbox', { name: 'Search the library' });

            await user.type(field, 'frieren');
            expect(screen.getAllByTestId('anime-card')).toHaveLength(1);
            expect(screen.getByText('2 SEASONS')).toBeInTheDocument();

            await user.clear(field);
            await user.type(field, 'season 2');
            expect(screen.getAllByTestId('anime-card')).toHaveLength(1);
            expect(screen.getByRole('heading', { level: 3 })).toHaveTextContent('Frieren');
        });

        async function openSeasonEditor(user: ReturnType<typeof userEvent.setup>, season = 1): Promise<HTMLElement> {
            await user.click(screen.getByRole('button', { name: 'OPEN SERIES: Frieren' }));
            const seasons = screen.getAllByTestId('anime-season');
            const chosen = seasons[season - 1] as HTMLElement;
            await user.click(within(chosen).getByRole('button', { name: /^SHOW EPISODES: / }));
            const view = screen.getByTestId('season-view');
            await user.click(within(view).getByRole('button', { name: /^EDIT SEASON: / }));
            return within(view).getByRole('group', { name: /^EDIT SEASON: / });
        }

        it('edits the season of an anime in a series: it starts with the order and the name it has, and saves them', async () => {
            const user = userEvent.setup();
            const setSeries = vi.fn(async () => {
                return { ok: true as const };
            });
            useAnimeStore.setState({ library: SERIES_LIBRARY, setSeries });
            render(<AnimeLibrary />);

            const editor = await openSeasonEditor(user, 2);
            expect(within(editor).getByRole('spinbutton', { name: 'Order' })).toHaveValue(2);
            expect(within(editor).getByRole('textbox', { name: 'Name shown' })).toHaveValue('');
            expect(within(editor).getByRole('textbox', { name: 'Name shown' })).toHaveAttribute('placeholder', 'Shown instead of "SEASON 2" (optional)');

            await user.clear(within(editor).getByRole('spinbutton', { name: 'Order' }));
            await user.type(within(editor).getByRole('spinbutton', { name: 'Order' }), '3');
            await user.type(within(editor).getByRole('textbox', { name: 'Name shown' }), '  The  Second ');
            await user.click(within(editor).getByRole('button', { name: 'SAVE' }));

            expect(setSeries).toHaveBeenCalledTimes(1);
            expect(setSeries).toHaveBeenCalledWith(40, 'Frieren', 3, 'The Second');
            expect(screen.queryByRole('group', { name: /^EDIT SEASON: / })).not.toBeInTheDocument();
        });

        it('puts the name shown above the order', async () => {
            const user = userEvent.setup();
            useAnimeStore.setState({ library: SERIES_LIBRARY });
            render(<AnimeLibrary />);
            const editor = await openSeasonEditor(user, 2);
            const name = within(editor).getByRole('textbox', { name: 'Name shown' });
            const order = within(editor).getByRole('spinbutton', { name: 'Order' });
            expect(name.compareDocumentPosition(order) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
            expect(order.compareDocumentPosition(name) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
        });

        it('starts the name shown with the one the season has', async () => {
            const user = userEvent.setup();
            const setSeries = vi.fn(async () => {
                return { ok: true as const };
            });
            const named = [
                makeAnime([makeEpisode({ id: 90 })], { id: 90, title: 'Bleach', series: 'Bleach', season: 1, seasonName: 'The Start' }),
                makeAnime([makeEpisode({ id: 91 })], { id: 91, title: 'Bleach 2', series: 'Bleach', season: 2 })
            ];
            useAnimeStore.setState({ library: named, setSeries });
            render(<AnimeLibrary />);
            await user.click(screen.getByRole('button', { name: 'OPEN SERIES: Bleach' }));
            await user.click(within(screen.getAllByTestId('anime-season')[0] as HTMLElement).getByRole('button', { name: /^SHOW EPISODES: / }));
            await user.click(screen.getByRole('button', { name: 'EDIT SEASON: Bleach' }));
            const editor = screen.getByRole('group', { name: 'EDIT SEASON: Bleach' });
            expect(within(editor).getByRole('textbox', { name: 'Name shown' })).toHaveValue('The Start');

            await user.clear(within(editor).getByRole('textbox', { name: 'Name shown' }));
            await user.type(within(editor).getByRole('textbox', { name: 'Name shown' }), 'The Beginning');
            await user.click(within(editor).getByRole('button', { name: 'SAVE' }));
            expect(setSeries).toHaveBeenCalledWith(90, 'Bleach', 1, 'The Beginning');
        });

        it('saves no name when the field is left empty, and keeps the series the anime has', async () => {
            const user = userEvent.setup();
            const setSeries = vi.fn(async () => {
                return { ok: true as const };
            });
            useAnimeStore.setState({ library: SERIES_LIBRARY, setSeries });
            render(<AnimeLibrary />);
            const editor = await openSeasonEditor(user, 2);
            await user.click(within(editor).getByRole('button', { name: 'SAVE' }));
            expect(setSeries).toHaveBeenCalledWith(40, 'Frieren', 2, null);
        });

        it('cannot change the series of the anime, nor take it out of it: the editor has no field for the series and no button to leave', async () => {
            const user = userEvent.setup();
            useAnimeStore.setState({ library: SERIES_LIBRARY });
            render(<AnimeLibrary />);
            const editor = await openSeasonEditor(user, 2);
            expect(within(editor).queryByRole('textbox', { name: 'Series' })).not.toBeInTheDocument();
            expect(within(editor).queryByRole('listbox')).not.toBeInTheDocument();
            expect(within(editor).queryByRole('button', { name: 'REMOVE FROM SERIES' })).not.toBeInTheDocument();
            expect(
                within(editor)
                    .getAllByRole('button')
                    .map((button) => {
                        return button.textContent;
                    })
            ).toEqual(['SAVE', 'CANCEL']);
        });

        it('shows a shift notice when editing to an order used by another season, excludes its own order, and keeps SAVE enabled', async () => {
            const user = userEvent.setup();
            const setSeries = vi.fn(async () => {
                return { ok: true as const };
            });
            useAnimeStore.setState({ library: SERIES_LIBRARY, setSeries });
            render(<AnimeLibrary />);
            const editor = await openSeasonEditor(user, 2);
            expect(within(editor).queryByRole('status')).not.toBeInTheDocument();
            expect(within(editor).queryByRole('alert')).not.toBeInTheDocument();
            await user.clear(within(editor).getByRole('spinbutton', { name: 'Order' }));
            await user.type(within(editor).getByRole('spinbutton', { name: 'Order' }), '1');
            expect(within(editor).getByRole('status')).toHaveTextContent('Order 1 is already used. Existing orders from 1 upward will move up by 1.');
            expect(within(editor).queryByRole('alert')).not.toBeInTheDocument();
            expect(within(editor).getByRole('button', { name: 'SAVE' })).toBeEnabled();
            await user.clear(within(editor).getByRole('spinbutton', { name: 'Order' }));
            await user.type(within(editor).getByRole('spinbutton', { name: 'Order' }), '2');
            expect(within(editor).queryByRole('status')).not.toBeInTheDocument();
            await user.clear(within(editor).getByRole('spinbutton', { name: 'Order' }));
            await user.type(within(editor).getByRole('spinbutton', { name: 'Order' }), '1');
            await user.click(within(editor).getByRole('button', { name: 'SAVE' }));
            expect(setSeries).toHaveBeenCalledWith(40, 'Frieren', 1, null);
            expect(screen.queryByRole('group', { name: /^EDIT SEASON: / })).not.toBeInTheDocument();
        });

        it('blocks SAVE client-side when shifting would push a season past 99 and clears stale alerts on edit', async () => {
            const user = userEvent.setup();
            const setSeries = vi.fn();
            const fullLibrary = [
                ...SERIES_LIBRARY,
                makeAnime([makeEpisode({ id: 99 })], { id: 99, title: 'Frieren Final', series: 'Frieren', season: 99 })
            ];
            useAnimeStore.setState({ library: fullLibrary, setSeries });
            render(<AnimeLibrary />);
            const editor = await openSeasonEditor(user, 2);
            await user.clear(within(editor).getByRole('spinbutton', { name: 'Order' }));
            await user.type(within(editor).getByRole('spinbutton', { name: 'Order' }), '100');
            await user.click(within(editor).getByRole('button', { name: 'SAVE' }));
            expect(within(editor).getByRole('alert')).toHaveTextContent('Give an order from 1 to 99 and a name of up to 60 characters.');

            await user.clear(within(editor).getByRole('spinbutton', { name: 'Order' }));
            await user.type(within(editor).getByRole('spinbutton', { name: 'Order' }), '1');
            expect(within(editor).getAllByRole('alert')).toHaveLength(1);
            expect(within(editor).getByRole('alert')).toHaveTextContent('Cannot shift orders because one would exceed 99.');
            expect(within(editor).queryByRole('status')).not.toBeInTheDocument();
            expect(within(editor).getByRole('button', { name: 'SAVE' })).toBeDisabled();
            expect(setSeries).not.toHaveBeenCalled();
        });

        it('says why the order was refused when shifting would overflow, and keeps the editor open', async () => {
            const user = userEvent.setup();
            const setSeries = vi.fn(async () => {
                return { ok: false as const, reason: 'season-overflow' as const };
            });
            useAnimeStore.setState({ library: SERIES_LIBRARY, setSeries });
            render(<AnimeLibrary />);
            const editor = await openSeasonEditor(user, 2);
            await user.click(within(editor).getByRole('button', { name: 'SAVE' }));
            expect(setSeries).toHaveBeenCalledWith(40, 'Frieren', 2, null);
            expect(screen.getByRole('alert')).toHaveTextContent('Cannot shift orders because one would exceed 99.');
            expect(within(editor).getByRole('button', { name: 'SAVE' })).toBeEnabled();
            expect(screen.getByRole('group', { name: 'EDIT SEASON: Frieren Season 2' })).toBeInTheDocument();
        });

        it('says what was refused when the app answers that it was invalid, and keeps the editor open', async () => {
            const user = userEvent.setup();
            const setSeries = vi.fn(async () => {
                return { ok: false as const, reason: 'invalid' as const };
            });
            useAnimeStore.setState({ library: SERIES_LIBRARY, setSeries });
            render(<AnimeLibrary />);
            const editor = await openSeasonEditor(user, 2);
            await user.click(within(editor).getByRole('button', { name: 'SAVE' }));
            expect(screen.getByRole('alert')).toHaveTextContent('Give an order from 1 to 99 and a name of up to 60 characters.');
            expect(screen.getByRole('group', { name: 'EDIT SEASON: Frieren Season 2' })).toBeInTheDocument();
        });

        it('says so, without asking the app, when the order cannot be used', async () => {
            const user = userEvent.setup();
            const setSeries = vi.fn();
            useAnimeStore.setState({ library: SERIES_LIBRARY, setSeries });
            render(<AnimeLibrary />);
            const editor = await openSeasonEditor(user, 2);
            await user.clear(within(editor).getByRole('spinbutton', { name: 'Order' }));
            await user.type(within(editor).getByRole('spinbutton', { name: 'Order' }), '100');
            await user.click(within(editor).getByRole('button', { name: 'SAVE' }));
            expect(screen.getByRole('alert')).toHaveTextContent('Give an order from 1 to 99 and a name of up to 60 characters.');
            expect(setSeries).not.toHaveBeenCalled();
        });

        it('closes the editor without changing anything', async () => {
            const user = userEvent.setup();
            const setSeries = vi.fn();
            useAnimeStore.setState({ library: SERIES_LIBRARY, setSeries });
            render(<AnimeLibrary />);
            const editor = await openSeasonEditor(user, 2);
            await user.click(within(editor).getByRole('button', { name: 'CANCEL' }));
            expect(screen.queryByRole('group', { name: /^EDIT SEASON: / })).not.toBeInTheDocument();
            expect(setSeries).not.toHaveBeenCalled();
        });

        it('removes the whole series from its card, after the confirmation', async () => {
            const user = userEvent.setup();
            const removeAnime = vi.fn(async () => {
                return undefined;
            });
            useAnimeStore.setState({ library: SERIES_LIBRARY, removeAnime });
            render(<AnimeLibrary />);
            await user.click(screen.getByRole('button', { name: 'REMOVE SERIES: Frieren' }));
            expect(removeAnime).not.toHaveBeenCalled();
            await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'REMOVE' }));
            await vi.waitFor(() => {
                expect(removeAnime.mock.calls).toEqual([[41], [40]]);
            });
        });

        it('removes one season, or the whole series from the gear of its screen, after the confirmation', async () => {
            const user = userEvent.setup();
            const removeAnime = vi.fn(async () => {
                return undefined;
            });
            useAnimeStore.setState({ library: SERIES_LIBRARY, removeAnime });
            render(<AnimeLibrary />);

            await user.click(screen.getByRole('button', { name: 'OPEN SERIES: Frieren' }));
            await user.click(within(screen.getAllByTestId('anime-season')[1] as HTMLElement).getByRole('button', { name: /^SHOW EPISODES: / }));
            await user.click(screen.getByRole('button', { name: 'REMOVE ANIME: Frieren Season 2' }));
            await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'REMOVE' }));
            expect(removeAnime.mock.calls).toEqual([[40]]);
            await user.click(screen.getByRole('button', { name: 'BACK' }));

            await user.click(screen.getByRole('button', { name: 'Series options: Frieren' }));
            await user.click(screen.getByRole('button', { name: 'REMOVE SERIES: Frieren' }));
            expect(removeAnime).toHaveBeenCalledTimes(1);
            await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'REMOVE' }));
            await vi.waitFor(() => {
                expect(removeAnime.mock.calls).toEqual([[40], [41], [40]]);
            });
        });

    });

    describe('importing a folder', () => {
        it('asks for the import from the empty library and from one that has animes', async () => {
            const user = userEvent.setup();
            const importLibrary = vi.fn(async () => {
                return undefined;
            });
            useAnimeStore.setState({ importLibrary });
            const { unmount } = render(<AnimeLibrary />);
            await user.click(screen.getByRole('button', { name: 'IMPORT LIBRARY' }));
            expect(importLibrary).toHaveBeenCalledTimes(1);
            unmount();

            useAnimeStore.setState({ library: LIBRARY, importLibrary });
            render(<AnimeLibrary />);
            expect(screen.getByRole('button', { name: 'IMPORT LIBRARY' })).toHaveAttribute('title', 'Choose a folder of anime and add what is in it to the library');
            await user.click(screen.getByRole('button', { name: 'IMPORT LIBRARY' }));
            expect(importLibrary).toHaveBeenCalledTimes(2);
        });

        it('shows what the import added and says what it did', async () => {
            const user = userEvent.setup();
            mock.api.importAnimeLibrary.mockResolvedValue({ ok: true, added: 1, relinked: 0, skipped: 0, ignored: 0 });
            mock.api.listAnimeLibrary.mockResolvedValue([makeAnime([makeEpisode({ id: 1 })], { id: 20, title: 'Bleach' })]);
            render(<AnimeLibrary />);
            await user.click(screen.getByRole('button', { name: 'IMPORT LIBRARY' }));
            expect(await screen.findByRole('heading', { name: 'Bleach' })).toBeInTheDocument();
            expect(useAppStore.getState().notice).toEqual({ kind: 'info', message: 'IMPORT DONE: 1 ADDED · 0 POINTED TO A NEW PLACE · 0 ALREADY IN THE LIBRARY · 0 NOT RECOGNIZED' });
        });
    });

    describe('an episode whose file is gone', () => {
        const GONE = makeAnime([makeEpisode({ id: 1, number: '1', fileMissing: true }), makeEpisode({ id: 2, number: '2' })], { id: 30 });

        it('is marked, and cannot be played, while the others can', async () => {
            const user = userEvent.setup();
            useAnimeStore.setState({ library: [GONE] });
            render(<AnimeLibrary />);
            await user.click(screen.getByRole('button', { name: 'OPEN SERIES: Naruto' }));
            await user.click(screen.getByRole('button', { name: /^SHOW EPISODES: / }));
            const [gone, fine] = screen.getAllByTestId('anime-episode');

            const mark = within(gone as HTMLElement).getByRole('img', { name: 'FILE NOT FOUND' });
            expect(mark).toHaveClass('missing-mark');
            expect(mark).toHaveAttribute('title', 'The file of this episode is not on the disk. Use DOWNLOAD AGAIN to get it back, or IMPORT LIBRARY if you moved it.');
            expect(gone).toHaveClass('history__item--error');
            expect(within(gone as HTMLElement).queryByRole('button', { name: 'PLAY: Naruto EP 1' })).not.toBeInTheDocument();
            expect(gone).not.toHaveClass('row--link');

            expect(within(fine as HTMLElement).queryByRole('img', { name: 'FILE NOT FOUND' })).not.toBeInTheDocument();
            expect(fine).not.toHaveClass('history__item--error');
            expect(within(fine as HTMLElement).getByRole('button', { name: 'PLAY: Naruto EP 2' })).toBeEnabled();
            expect(fine).toHaveClass('row--link');
        });

        it('offers DOWNLOAD AGAIN on the row of the episode whose file is gone, and on no other row', async () => {
            const user = userEvent.setup();
            useAnimeStore.setState({ library: [GONE] });
            render(<AnimeLibrary />);
            await user.click(screen.getByRole('button', { name: 'OPEN SERIES: Naruto' }));
            await user.click(screen.getByRole('button', { name: /^SHOW EPISODES: / }));
            const [gone, fine] = screen.getAllByTestId('anime-episode');

            const button = within(gone as HTMLElement).getByRole('button', { name: 'DOWNLOAD AGAIN: Naruto EP 1' });
            expect(button).toBeEnabled();
            expect(button).toHaveTextContent('DOWNLOAD AGAIN');
            expect(button).toHaveClass('btn', 'btn--small', 'btn--primary');
            expect(within(fine as HTMLElement).queryByRole('button', { name: /^DOWNLOAD AGAIN: / })).not.toBeInTheDocument();
            expect(screen.getAllByRole('button', { name: /^DOWNLOAD AGAIN: / })).toHaveLength(1);
        });

        it('asks the main process to download the episode again, without retrying a job or playing it', async () => {
            const user = userEvent.setup();
            const play = vi.fn();
            useAnimeStore.setState({ library: [GONE], play });
            render(<AnimeLibrary />);
            await user.click(screen.getByRole('button', { name: 'OPEN SERIES: Naruto' }));
            await user.click(screen.getByRole('button', { name: /^SHOW EPISODES: / }));

            await user.click(screen.getByRole('button', { name: 'DOWNLOAD AGAIN: Naruto EP 1' }));

            expect(mock.api.redownloadAnimeEpisode).toHaveBeenCalledTimes(1);
            expect(mock.api.redownloadAnimeEpisode).toHaveBeenCalledWith(1);
            expect(mock.api.retryAnimeJob).not.toHaveBeenCalled();
            expect(play).not.toHaveBeenCalled();
        });

        it('keeps MARK AS WATCHED on the row, next to DOWNLOAD AGAIN', async () => {
            const user = userEvent.setup();
            useAnimeStore.setState({ library: [GONE] });
            render(<AnimeLibrary />);
            await user.click(screen.getByRole('button', { name: 'OPEN SERIES: Naruto' }));
            await user.click(screen.getByRole('button', { name: /^SHOW EPISODES: / }));
            const [gone] = screen.getAllByTestId('anime-episode');

            expect(within(gone as HTMLElement).getByRole('button', { name: 'MARK AS WATCHED: Naruto EP 1' })).toBeEnabled();
            expect(within(gone as HTMLElement).getByRole('button', { name: 'DOWNLOAD AGAIN: Naruto EP 1' })).toBeEnabled();
        });

        it('does not start the player', async () => {
            const user = userEvent.setup();
            useAnimeStore.setState({ library: [GONE] });
            render(<AnimeLibrary />);
            await user.click(screen.getByRole('button', { name: 'OPEN SERIES: Naruto' }));
            await user.click(screen.getByRole('button', { name: /^SHOW EPISODES: / }));
            expect(screen.queryByRole('button', { name: 'PLAY: Naruto EP 1' })).not.toBeInTheDocument();
            await user.click(screen.getByText('EP 1'));
            expect(useAnimeStore.getState().playing).toBeNull();
        });
    });

    describe('an episode whose video has no audio', () => {
        const SILENT = makeAnime([makeEpisode({ id: 1, number: '1', noAudio: true }), makeEpisode({ id: 2, number: '2' })], { id: 31 });

        async function openEpisodes(library: typeof SILENT[]) {
            const user = userEvent.setup();
            useAnimeStore.setState({ library });
            render(<AnimeLibrary />);
            await user.click(screen.getByRole('button', { name: 'OPEN SERIES: Naruto' }));
            await user.click(screen.getByRole('button', { name: /^SHOW EPISODES: / }));
            return { user, rows: screen.getAllByTestId('anime-episode') };
        }

        it('is marked, and can still be played because its file is there, while the others have no mark', async () => {
            const { rows } = await openEpisodes([SILENT]);
            const [silent, fine] = rows;

            const mark = within(silent as HTMLElement).getByRole('img', { name: 'NO AUDIO' });
            expect(mark).toHaveClass('missing-mark');
            expect(mark).toHaveAttribute('title', 'The video of this episode has no audio. Use DOWNLOAD AGAIN to replace it.');
            expect(silent).toHaveClass('history__item--error');
            expect(silent).toHaveClass('row--link');
            expect(within(silent as HTMLElement).getByRole('button', { name: 'PLAY: Naruto EP 1' })).toBeEnabled();

            expect(within(fine as HTMLElement).queryByRole('img', { name: 'NO AUDIO' })).not.toBeInTheDocument();
            expect(fine).not.toHaveClass('history__item--error');
            expect(within(fine as HTMLElement).queryByRole('button', { name: /^DOWNLOAD AGAIN: / })).not.toBeInTheDocument();
        });

        it('offers DOWNLOAD AGAIN only on its row, and asks before it replaces the video', async () => {
            const { user, rows } = await openEpisodes([SILENT]);
            const [silent] = rows;
            expect(screen.getAllByRole('button', { name: /^DOWNLOAD AGAIN: / })).toHaveLength(1);

            await user.click(within(silent as HTMLElement).getByRole('button', { name: 'DOWNLOAD AGAIN: Naruto EP 1' }));

            expect(mock.api.redownloadAnimeEpisode).not.toHaveBeenCalled();
            expect(within(confirmDialog('Download again?')).getByText('The video of this episode has no audio. The episode is downloaded again, and the old video is only deleted when the new one is complete. If the source gives the same video, it will still have no audio.')).toBeInTheDocument();
        });

        it('downloads the episode again once the user confirms', async () => {
            const { user, rows } = await openEpisodes([SILENT]);
            await user.click(within(rows[0] as HTMLElement).getByRole('button', { name: 'DOWNLOAD AGAIN: Naruto EP 1' }));

            await answerDialog(user, 'Download again?', 'DOWNLOAD AGAIN');

            expect(mock.api.redownloadAnimeEpisode).toHaveBeenCalledTimes(1);
            expect(mock.api.redownloadAnimeEpisode).toHaveBeenCalledWith(1);
            expect(mock.api.retryAnimeJob).not.toHaveBeenCalled();
            expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        });

        it('keeps the video when the user goes back', async () => {
            const { user, rows } = await openEpisodes([SILENT]);
            await user.click(within(rows[0] as HTMLElement).getByRole('button', { name: 'DOWNLOAD AGAIN: Naruto EP 1' }));

            await answerDialog(user, 'Download again?', 'BACK');

            expect(mock.api.redownloadAnimeEpisode).not.toHaveBeenCalled();
            expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        });

        it('shows only the mark of the missing file, and downloads at once without asking, when the file is gone too', async () => {
            const both = makeAnime([makeEpisode({ id: 1, number: '1', noAudio: true, fileMissing: true })], { id: 32 });
            const { user, rows } = await openEpisodes([both]);
            const [row] = rows;

            expect(within(row as HTMLElement).getByRole('img', { name: 'FILE NOT FOUND' })).toBeInTheDocument();
            expect(within(row as HTMLElement).queryByRole('img', { name: 'NO AUDIO' })).not.toBeInTheDocument();
            expect(screen.getAllByRole('button', { name: /^DOWNLOAD AGAIN: / })).toHaveLength(1);

            await user.click(within(row as HTMLElement).getByRole('button', { name: 'DOWNLOAD AGAIN: Naruto EP 1' }));

            expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
            expect(mock.api.redownloadAnimeEpisode).toHaveBeenCalledWith(1);
        });

        it('does not mark an episode that is not downloaded, whatever its mark says', async () => {
            const waiting = makeAnime([makeEpisode({ id: 1, number: '1', status: 'error', filePath: null, noAudio: true })], { id: 33 });
            const { rows } = await openEpisodes([waiting]);

            expect(within(rows[0] as HTMLElement).queryByRole('img', { name: 'NO AUDIO' })).not.toBeInTheDocument();
            expect(within(rows[0] as HTMLElement).queryByRole('button', { name: /^DOWNLOAD AGAIN: / })).not.toBeInTheDocument();
            expect(rows[0]).toHaveClass('history__item--error');
            expect(within(rows[0] as HTMLElement).getByRole('button', { name: 'RETRY: Naruto EP 1' })).toBeInTheDocument();
        });
    });

    describe('searching the library', () => {
        const MANY = [
            makeAnime([makeEpisode({ id: 1 })], { id: 1, title: 'Naruto' }),
            makeAnime([makeEpisode({ id: 2 })], { id: 2, title: 'Naruto' }),
            makeAnime([makeEpisode({ id: 3 })], { id: 3, title: 'Pokémon' }),
            makeAnime([makeEpisode({ id: 4 })], { id: 4, title: 'Cyberpunk: Edgerunners' })
        ];

        function titles(): Array<string | null> {
            return screen.getAllByRole('heading', { level: 3 }).map((heading) => {
                return heading.textContent;
            });
        }

        it('has a search field above the animes', () => {
            useAnimeStore.setState({ library: MANY });
            render(<AnimeLibrary />);
            const field = screen.getByRole('textbox', { name: 'Search the library' });
            expect(field).toHaveValue('');
            expect(field).toHaveAttribute('placeholder', 'Search your animes…');
            expect(screen.getByText('4 ANIMES')).toBeInTheDocument();
            expect(titles()).toEqual(['Cyberpunk: Edgerunners', 'Naruto', 'Naruto', 'Pokémon']);
        });

        it('has none while the library is empty', () => {
            render(<AnimeLibrary />);
            expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
        });

        it('shows only the animes that match, and counts them', async () => {
            const user = userEvent.setup();
            useAnimeStore.setState({ library: MANY });
            render(<AnimeLibrary />);

            await user.type(screen.getByRole('textbox', { name: 'Search the library' }), 'naru');
            expect(titles()).toEqual(['Naruto', 'Naruto']);
            expect(screen.getByText('2 ANIMES')).toBeInTheDocument();
            expect(screen.getAllByTestId('anime-card')).toHaveLength(2);
        });

        it('does not mind the case or the accents', async () => {
            const user = userEvent.setup();
            useAnimeStore.setState({ library: MANY });
            render(<AnimeLibrary />);

            await user.type(screen.getByRole('textbox', { name: 'Search the library' }), 'POKEMON');
            expect(titles()).toEqual(['Pokémon']);
            expect(screen.getByText('1 ANIMES')).toBeInTheDocument();
        });

        it('says when nothing matches, and shows everything again when the search is cleared', async () => {
            const user = userEvent.setup();
            useAnimeStore.setState({ library: MANY });
            render(<AnimeLibrary />);
            const field = screen.getByRole('textbox', { name: 'Search the library' });

            await user.type(field, 'bleach');
            expect(screen.getByText('// NO ANIME IN THE LIBRARY MATCHES THIS SEARCH.')).toBeInTheDocument();
            expectNotFound(screen.getByText('// NO ANIME IN THE LIBRARY MATCHES THIS SEARCH.'), 'screen');
            expect(screen.queryByTestId('anime-card')).not.toBeInTheDocument();
            expect(screen.getByText('0 ANIMES')).toBeInTheDocument();
            expect(field).toBeInTheDocument();

            await user.clear(field);
            expect(screen.queryByText('// NO ANIME IN THE LIBRARY MATCHES THIS SEARCH.')).not.toBeInTheDocument();
            expect(titles()).toHaveLength(4);
        });

        it('keeps the buttons of the animes that are shown working', async () => {
            const user = userEvent.setup();
            useAnimeStore.setState({ library: MANY });
            render(<AnimeLibrary />);
            await user.type(screen.getByRole('textbox', { name: 'Search the library' }), 'cyber');
            await user.click(screen.getByRole('button', { name: 'OPEN SERIES: Cyberpunk: Edgerunners' }));
            await user.click(screen.getByRole('button', { name: 'OPEN FOLDER: Cyberpunk: Edgerunners' }));
            expect(mock.api.openAnimeSeriesFolder).toHaveBeenCalledWith(4);
            expect(mock.api.openAnimeFolder).not.toHaveBeenCalled();
        });

    });

    it('lists the animes as cards with how many seasons they have, and their audio and progress on the screen of the series', async () => {
        const user = userEvent.setup();
        useAnimeStore.setState({ library: LIBRARY });
        render(<AnimeLibrary />);

        expect(screen.getByText('2 ANIMES')).toBeInTheDocument();
        const [subbed, dubbed] = screen.getAllByTestId('anime-card');
        expect(within(subbed as HTMLElement).getByRole('heading', { name: 'Naruto' })).toBeInTheDocument();
        expect(within(subbed as HTMLElement).getByText('1 SEASON')).toBeInTheDocument();
        expect(within(dubbed as HTMLElement).getByText('1 SEASON')).toBeInTheDocument();
        expect(screen.queryByText('3/6 DOWNLOADED')).not.toBeInTheDocument();
        expect(screen.queryByTestId('anime-episode')).not.toBeInTheDocument();

        await user.click(within(subbed as HTMLElement).getByRole('button', { name: 'OPEN SERIES: Naruto' }));
        expect(screen.queryByText('SUBTITLED')).not.toBeInTheDocument();
        expect(screen.getByText('3/6 DOWNLOADED')).toBeInTheDocument();
    });

    it('has a button on each anime that opens it in the search, where its source is', async () => {
        const user = userEvent.setup();
        const openLibraryAnime = vi.fn(async () => {
            return undefined;
        });
        useAnimeStore.setState({ library: LIBRARY, openLibraryAnime });
        render(<AnimeLibrary />);

        await user.click(screen.getAllByRole('button', { name: 'OPEN SERIES: Naruto' })[1] as HTMLElement);
        await user.click(screen.getByRole('button', { name: 'GO TO SOURCE: Naruto' }));
        expect(openLibraryAnime).toHaveBeenCalledTimes(1);
        expect(openLibraryAnime).toHaveBeenCalledWith(LIBRARY[1]);
        expect(screen.queryByRole('button', { name: /^GET MORE EPISODES/ })).not.toBeInTheDocument();
    });

    it('shows the anime in the search with its episodes when the button is used', async () => {
        const user = userEvent.setup();
        mock.api.listAnimeEpisodes.mockResolvedValue({ ok: true, episodes: ['1', '2'] });
        useAnimeStore.setState({ library: [LIBRARY[0] as (typeof LIBRARY)[number]], view: 'library' });
        render(<AnimeLibrary />);
        await user.click(screen.getByRole('button', { name: 'OPEN SERIES: Naruto' }));
        await user.click(screen.getByRole('button', { name: 'GO TO SOURCE: Naruto' }));

        expect(useAnimeStore.getState().view).toBe('search');
        expect(mock.api.listAnimeEpisodes).toHaveBeenCalledWith('naruto', 1, undefined);
        expect(useAnimeStore.getState().selection).toMatchObject({ result: { index: 1, title: 'Naruto' }, status: 'ready', episodes: ['1', '2'] });
    });

    describe('coming from the search', () => {
        afterEach(() => {
            vi.restoreAllMocks();
        });

        it('opens the screen of the anime that was looked at, in view and closed, even when it is the only season', () => {
            const scrollIntoView = vi.fn();
            Element.prototype.scrollIntoView = scrollIntoView;
            useAnimeStore.setState({ library: LIBRARY, libraryFocus: 10, librarySeries: 'anime-10' });
            render(<AnimeLibrary />);

            expect(screen.getByTestId('series-view')).toBeInTheDocument();
            expect(screen.getByRole('heading', { level: 3, name: 'Naruto' })).toBeInTheDocument();
            expect(screen.queryByTestId('anime-episode')).not.toBeInTheDocument();
            expect(screen.getByRole('button', { name: /^SHOW EPISODES: / })).not.toHaveAttribute('aria-expanded');
            expect(screen.queryByTestId('season-view')).not.toBeInTheDocument();
            expect(screen.getByRole('button', { name: 'BACK TO LIBRARY' })).toBeInTheDocument();
            expect(scrollIntoView).toHaveBeenCalledTimes(1);
            expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center' });
        });

        it('keeps every anime closed when none was looked at', () => {
            const scrollIntoView = vi.fn();
            Element.prototype.scrollIntoView = scrollIntoView;
            useAnimeStore.setState({ library: LIBRARY, libraryFocus: null });
            render(<AnimeLibrary />);
            expect(screen.queryByTestId('anime-episode')).not.toBeInTheDocument();
            expect(scrollIntoView).not.toHaveBeenCalled();
        });

        it('works where the browser cannot scroll an element into view', () => {
            Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
            useAnimeStore.setState({ library: LIBRARY, libraryFocus: 10 });
            expect(() => {
                render(<AnimeLibrary />);
            }).not.toThrow();
            expect(screen.queryByTestId('anime-episode')).not.toBeInTheDocument();
        });
    });

    describe('marking an episode as watched', () => {
        function open(): void {
            useAnimeStore.setState({ library: [LIBRARY[0] as (typeof LIBRARY)[number]] });
        }

        it('offers to mark a downloaded episode as watched, and to undo it when it is', async () => {
            const user = userEvent.setup();
            const setWatched = vi.fn(async () => {
                return undefined;
            });
            open();
            useAnimeStore.setState({ setWatched });
            render(<AnimeLibrary />);
            await user.click(screen.getByRole('button', { name: 'OPEN SERIES: Naruto' }));
            await user.click(screen.getByRole('button', { name: /^SHOW EPISODES: / }));

            const unwatched = screen.getByRole('button', { name: 'MARK AS WATCHED: Naruto EP 1' });
            expect(unwatched).toHaveAttribute('aria-pressed', 'false');
            await user.click(unwatched);
            expect(setWatched).toHaveBeenLastCalledWith(1, true);

            const watched = screen.getByRole('button', { name: 'MARK AS UNWATCHED: Naruto EP 3' });
            expect(watched).toHaveAttribute('aria-pressed', 'true');
            await user.click(watched);
            expect(setWatched).toHaveBeenLastCalledWith(3, false);
            expect(setWatched).toHaveBeenCalledTimes(2);
        });

        it('has the button only on downloaded episodes', async () => {
            const user = userEvent.setup();
            open();
            render(<AnimeLibrary />);
            await user.click(screen.getByRole('button', { name: 'OPEN SERIES: Naruto' }));
            await user.click(screen.getByRole('button', { name: /^SHOW EPISODES: / }));
            expect(screen.getAllByRole('button', { name: /^MARK AS (UN)?WATCHED/ })).toHaveLength(3);
            ['4', '5', '6'].forEach((number) => {
                expect(screen.queryByRole('button', { name: new RegExp(`MARK AS (UN)?WATCHED: Naruto EP ${number}$`) })).not.toBeInTheDocument();
            });
        });

        it('saves the mark and shows the episode as watched', async () => {
            const user = userEvent.setup();
            open();
            const episode = makeEpisode({ id: 1, number: '1', sizeBytes: 2 * 1024 ** 2, watched: true });
            mock.api.listAnimeLibrary.mockResolvedValue([makeAnime([episode], { id: 10, title: 'Naruto' })]);
            render(<AnimeLibrary />);
            await user.click(screen.getByRole('button', { name: 'OPEN SERIES: Naruto' }));
            await user.click(screen.getByRole('button', { name: /^SHOW EPISODES: / }));
            await user.click(screen.getByRole('button', { name: 'MARK AS WATCHED: Naruto EP 1' }));

            expect(mock.api.saveAnimeProgress).toHaveBeenCalledWith({ episodeId: 1, positionSeconds: 0, durationSeconds: 0, watched: true });
            expect(await screen.findByRole('button', { name: 'MARK AS UNWATCHED: Naruto EP 1' })).toBeInTheDocument();
            expect(screen.getByRole('img', { name: 'WATCHED' })).toBeInTheDocument();
            expect(screen.getByTestId('anime-episode')).toHaveClass('history__item--watched');
        });
    });

    describe('the folder of the videos', () => {
        it('opens the folder of the series, from its screen, through an anime of it that has an episode downloaded', async () => {
            const user = userEvent.setup();
            useAnimeStore.setState({ library: LIBRARY });
            render(<AnimeLibrary />);

            await user.click(screen.getAllByRole('button', { name: 'OPEN SERIES: Naruto' })[0] as HTMLElement);
            const buttons = screen.getAllByRole('button', { name: 'OPEN FOLDER: Naruto' });
            expect(buttons).toHaveLength(1);
            await user.click(buttons[0] as HTMLElement);
            expect(mock.api.openAnimeSeriesFolder).toHaveBeenCalledTimes(1);
            expect(mock.api.openAnimeSeriesFolder).toHaveBeenCalledWith(10);
            expect(mock.api.openAnimeFolder).not.toHaveBeenCalled();
            expect(mock.api.showItemInFolder).not.toHaveBeenCalled();
        });

        it('uses the first season that has something downloaded, whatever the ones before it have', async () => {
            const user = userEvent.setup();
            useAnimeStore.setState({
                library: [
                    makeAnime([makeEpisode({ id: 1, status: 'idle', filePath: null })], { id: 20, title: 'Bleach', series: 'Bleach', season: 1 }),
                    makeAnime([makeEpisode({ id: 2 })], { id: 21, title: 'Bleach 2', series: 'Bleach', season: 2 }),
                    makeAnime([makeEpisode({ id: 3 })], { id: 22, title: 'Bleach 3', series: 'Bleach', season: 3 })
                ]
            });
            render(<AnimeLibrary />);
            await user.click(screen.getByRole('button', { name: 'OPEN SERIES: Bleach' }));
            await user.click(screen.getByRole('button', { name: 'OPEN FOLDER: Bleach' }));
            expect(mock.api.openAnimeSeriesFolder).toHaveBeenCalledWith(21);
        });

        it('is on the row of the series, to the left of the gear and not in a season', async () => {
            const user = userEvent.setup();
            useAnimeStore.setState({ library: LIBRARY });
            render(<AnimeLibrary />);
            await user.click(screen.getAllByRole('button', { name: 'OPEN SERIES: Naruto' })[0] as HTMLElement);
            const badges = screen.getByTestId('series-view').querySelector('header.job__head .job__badges') as HTMLElement;
            const folder = within(badges).getByRole('button', { name: 'OPEN FOLDER: Naruto' });
            const gear = within(badges).getByRole('button', { name: 'Series options: Naruto' });
            expect(folder.compareDocumentPosition(gear) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
            expect(within(screen.getByTestId('anime-season')).queryByRole('button', { name: /^OPEN FOLDER/ })).not.toBeInTheDocument();
        });

        it('is not offered when nothing is downloaded', async () => {
            const user = userEvent.setup();
            useAnimeStore.setState({
                library: [makeAnime([makeEpisode({ id: 1, status: 'error', filePath: null }), makeEpisode({ id: 2, status: 'queued', filePath: null })], { id: 12 })]
            });
            render(<AnimeLibrary />);
            await user.click(screen.getByRole('button', { name: 'OPEN SERIES: Naruto' }));
            expect(screen.queryByRole('button', { name: /OPEN FOLDER/ })).not.toBeInTheDocument();
        });
    });

    it('shows the episodes on the screen of the season, and goes back to the series from it', async () => {
        const user = userEvent.setup();
        useAnimeStore.setState({ library: [LIBRARY[0] as (typeof LIBRARY)[number]] });
        render(<AnimeLibrary />);

        expect(screen.queryByTestId('anime-episode')).not.toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'OPEN SERIES: Naruto' }));
        expect(screen.queryByTestId('anime-episode')).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'SHOW EPISODES: Naruto' })).not.toHaveAttribute('aria-expanded');

        await user.click(screen.getByRole('button', { name: 'SHOW EPISODES: Naruto' }));
        expect(screen.getByTestId('season-view')).toBeInTheDocument();
        expect(screen.getAllByTestId('anime-episode')).toHaveLength(6);
        expect(screen.queryByTestId('series-view')).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /^SHOW EPISODES: / })).not.toBeInTheDocument();

        await user.click(screen.getByRole('button', { name: 'BACK' }));
        expect(screen.queryByTestId('anime-episode')).not.toBeInTheDocument();
        expect(screen.queryByTestId('season-view')).not.toBeInTheDocument();
        expect(screen.getByTestId('series-view')).toBeInTheDocument();
    });

    describe('episodes', () => {
        async function expand() {
            const user = userEvent.setup();
            useAnimeStore.setState({ library: [LIBRARY[0] as (typeof LIBRARY)[number]] });
            render(<AnimeLibrary />);
            await user.click(screen.getByRole('button', { name: 'OPEN SERIES: Naruto' }));
            await user.click(screen.getByRole('button', { name: /^SHOW EPISODES: / }));
            return { user, rows: screen.getAllByTestId('anime-episode') };
        }

        it('describes each episode: status, size and where it stopped', async () => {
            const { rows } = await expand();
            const meta = rows.map((row) => {
                return row.querySelector('.history__meta')?.textContent;
            });
            expect(meta).toEqual([
                'DOWNLOADED · 2.0 MiB',
                'DOWNLOADED · 3.0 MiB · RESUME 10:00',
                'DOWNLOADED · 1.0 KiB',
                'FAILED',
                'CANCELLED',
                'QUEUED'
            ]);
            expect(rows[3]).toHaveClass('history__item--error');
            expect(rows[0]).not.toHaveClass('history__item--error');
        });

        it('marks only the watched episode with the seal of a ✓ and the word, not in its description', async () => {
            const { rows } = await expand();
            const watched = within(rows[2] as HTMLElement).getByRole('img', { name: 'WATCHED' });
            expect(watched).toHaveClass('watched-mark');
            expect(watched).toHaveTextContent('✓WATCHED');
            expect(watched).toHaveAttribute('title', 'WATCHED');
            expect(rows[2]).toHaveClass('history__item--watched');
            expect(rows[2]?.querySelector('.history__meta')?.textContent).not.toContain('WATCHED');
            expect(screen.getAllByRole('img', { name: 'WATCHED' })).toHaveLength(1);
            [0, 1, 3, 4, 5].forEach((position) => {
                expect(rows[position]).not.toHaveClass('history__item--watched');
                expect(within(rows[position] as HTMLElement).queryByRole('img', { name: 'WATCHED' })).not.toBeInTheDocument();
            });
        });

        it('explains why an episode failed', async () => {
            const { rows, user } = await expand();
            const reason = within(rows[3] as HTMLElement).getByRole('button', { name: 'No video source was found for this episode.' });
            expect(reason).toHaveAttribute('title', 'Click to see the technical error');
            const dialog = await openErrorDialog(user, 'No video source was found for this episode.');
            expect(within(dialog).getByTestId('error-message')).toHaveTextContent('No sources found for sub!');
            expect(within(dialog).getByText('NO_SOURCES')).toBeInTheDocument();
        });

        it('plays a downloaded episode', async () => {
            const { user } = await expand();
            await user.click(screen.getByRole('button', { name: 'PLAY: Naruto EP 2' }));
            expect(useAnimeStore.getState().playing).toEqual({ animeId: 10, episodeId: 2 });
        });

        it('has no button to show the file of an episode, which is what the button of the anime is for', async () => {
            const { user } = await expand();
            expect(screen.queryByRole('button', { name: /^SHOW FILE/ })).not.toBeInTheDocument();
            expect(screen.queryByRole('button', { name: 'OPEN FOLDER: Naruto' })).not.toBeInTheDocument();
            await user.click(screen.getByRole('button', { name: 'BACK' }));
            expect(screen.getAllByRole('button', { name: 'OPEN FOLDER: Naruto' })).toHaveLength(1);
        });

        it('does not offer to play anything that is not downloaded', async () => {
            const { rows } = await expand();
            [3, 4, 5].forEach((position) => {
                expect(within(rows[position] as HTMLElement).queryByRole('button', { name: /^PLAY/ })).not.toBeInTheDocument();
            });
        });

        it('retries a failed or cancelled episode', async () => {
            const { user } = await expand();
            await user.click(screen.getByRole('button', { name: 'RETRY: Naruto EP 4' }));
            await user.click(screen.getByRole('button', { name: 'RETRY: Naruto EP 5' }));
            expect(mock.api.retryAnimeJob.mock.calls).toEqual([[4], [5]]);
            expect(screen.queryByRole('button', { name: 'RETRY: Naruto EP 6' })).not.toBeInTheDocument();
            expect(screen.queryByRole('button', { name: 'RETRY: Naruto EP 1' })).not.toBeInTheDocument();
        });

        it('has no button to remove an episode: an anime leaves the library whole, with its series', async () => {
            const { rows } = await expand();
            rows.forEach((row, index) => {
                expect(within(row).queryByRole('button', { name: new RegExp(`^REMOVE: Naruto EP ${index + 1}$`) })).not.toBeInTheDocument();
                expect(within(row).queryByRole('button', { name: /^REMOVE/ })).not.toBeInTheDocument();
            });
            expect(screen.queryByRole('button', { name: /^REMOVE: / })).not.toBeInTheDocument();
            expect(screen.queryByRole('button', { name: 'CONFIRM' })).not.toBeInTheDocument();
            expect(mock.api.removeAnimeEpisode).not.toHaveBeenCalled();
        });

    });

    it('removes an anime that is not the one that names its series, asking first', async () => {
        const user = userEvent.setup();
        const library = [
            makeAnime([makeEpisode({ id: 1 })], { id: 10, title: 'Naruto', series: 'Naruto', season: 1 }),
            makeAnime([makeEpisode({ id: 2 })], { id: 11, title: 'Naruto Shippuden', series: 'Naruto', season: 2 })
        ];
        useAnimeStore.setState({ library });
        render(<AnimeLibrary />);

        await user.click(screen.getByRole('button', { name: 'OPEN SERIES: Naruto' }));
        await user.click(within(screen.getAllByTestId('anime-season')[1] as HTMLElement).getByRole('button', { name: /^SHOW EPISODES: / }));
        await user.click(screen.getByRole('button', { name: 'REMOVE ANIME: Naruto Shippuden' }));
        expect(mock.api.removeAnime).not.toHaveBeenCalled();
        await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'REMOVE' }));
        expect(mock.api.removeAnime).toHaveBeenCalledWith(11);
    });

    describe('continue watching', () => {
        const FIRST = makeEpisode({ id: 1, number: '1' });
        const SECOND = makeEpisode({ id: 2, number: '2' });
        const THIRD = makeEpisode({ id: 3, number: '3' });

        async function openSeason(library: ReturnType<typeof makeAnime>[], series: string) {
            const user = userEvent.setup();
            useAnimeStore.setState({ library });
            render(<AnimeLibrary />);
            await user.click(screen.getByRole('button', { name: `OPEN SERIES: ${series}` }));
            await user.click(screen.getAllByRole('button', { name: /^SHOW EPISODES: / })[0] as HTMLElement);
            return { user, view: screen.getByTestId('season-view') };
        }

        it('offers START WATCHING on the first downloaded episode when nothing was watched, and plays it', async () => {
            const anime = makeAnime([{ ...FIRST, status: 'queued' }, SECOND, THIRD], { id: 10, title: 'Naruto' });
            useAnimeStore.setState({ history: [] });
            const { user, view } = await openSeason([anime], 'Naruto');
            expect(within(view).queryByRole('button', { name: 'CONTINUE WATCHING' })).not.toBeInTheDocument();
            await user.click(within(view).getByRole('button', { name: 'START WATCHING' }));
            expect(useAnimeStore.getState().playing).toEqual({ animeId: 10, episodeId: 2 });
            expect(mock.api.recordAnimeHistory).toHaveBeenCalledWith({ title: 'Naruto', query: 'naruto', index: 1, episode: '2' });
        });

        it('offers CONTINUE WATCHING on the episode last opened, while it is not over', async () => {
            const anime = makeAnime([{ ...FIRST, watched: true }, { ...SECOND, positionSeconds: 300, durationSeconds: 1200 }, THIRD], { id: 10, title: 'Naruto' });
            useAnimeStore.setState({ history: [makeAnimeHistory({ title: 'Naruto', episode: '2' })] });
            const { user, view } = await openSeason([anime], 'Naruto');
            expect(within(view).queryByRole('button', { name: 'START WATCHING' })).not.toBeInTheDocument();
            await user.click(within(view).getByRole('button', { name: 'CONTINUE WATCHING' }));
            expect(useAnimeStore.getState().playing).toEqual({ animeId: 10, episodeId: 2 });
        });

        it('continues with the next episode when the last one opened was watched', async () => {
            const anime = makeAnime([FIRST, { ...SECOND, watched: true }, THIRD], { id: 10, title: 'Naruto' });
            useAnimeStore.setState({ history: [makeAnimeHistory({ title: 'Naruto', episode: '2' })] });
            const { user, view } = await openSeason([anime], 'Naruto');
            await user.click(within(view).getByRole('button', { name: 'CONTINUE WATCHING' }));
            expect(useAnimeStore.getState().playing).toEqual({ animeId: 10, episodeId: 3 });
        });

        it('continues in the next season of the series when the season is over', async () => {
            const seasonOne = makeAnime([{ ...FIRST, watched: true }], { id: 40, title: 'Frieren', series: 'Frieren', season: 1 });
            const seasonTwo = makeAnime([makeEpisode({ id: 7, number: '1' })], { id: 41, title: 'Frieren Season 2', series: 'Frieren', season: 2 });
            useAnimeStore.setState({ history: [makeAnimeHistory({ title: 'Frieren', episode: '1' })] });
            const { user, view } = await openSeason([seasonOne, seasonTwo], 'Frieren');
            expect(view).toHaveAccessibleName('Frieren');
            await user.click(within(view).getByRole('button', { name: 'CONTINUE WATCHING' }));
            expect(useAnimeStore.getState().playing).toEqual({ animeId: 41, episodeId: 7 });
        });

        it('says CONTINUE WATCHING when an episode was watched, even without history', async () => {
            const anime = makeAnime([{ ...FIRST, watched: true }, SECOND], { id: 10, title: 'Naruto' });
            useAnimeStore.setState({ history: [] });
            const { user, view } = await openSeason([anime], 'Naruto');
            await user.click(within(view).getByRole('button', { name: 'CONTINUE WATCHING' }));
            expect(useAnimeStore.getState().playing).toEqual({ animeId: 10, episodeId: 2 });
        });

        it('has no button when there is no downloaded episode left to watch', async () => {
            const anime = makeAnime([{ ...FIRST, watched: true }, { ...SECOND, fileMissing: true }, { ...THIRD, status: 'error' }], { id: 10, title: 'Naruto' });
            useAnimeStore.setState({ history: [makeAnimeHistory({ title: 'Naruto', episode: '1' })] });
            const { view } = await openSeason([anime], 'Naruto');
            expect(within(view).queryByRole('button', { name: 'CONTINUE WATCHING' })).not.toBeInTheDocument();
            expect(within(view).queryByRole('button', { name: 'START WATCHING' })).not.toBeInTheDocument();
        });
    });

    describe('rows and cards that open by clicking on them', () => {
        it('opens a series from its card: the name is the button, the card is a link row and the only other button is REMOVE SERIES', async () => {
            const user = userEvent.setup();
            useAnimeStore.setState({ library: [LIBRARY[0] as (typeof LIBRARY)[number]] });
            render(<AnimeLibrary />);
            const card = screen.getByTestId('anime-card');
            expect(card).toHaveClass('row--link');
            const open = within(card).getByRole('button', { name: 'OPEN SERIES: Naruto' });
            expect(open).toHaveClass('row-link');
            expect(open).toHaveAttribute('title', 'Naruto');
            expect(open).toHaveTextContent('Naruto');
            expect(within(card).queryByText('OPEN SERIES')).not.toBeInTheDocument();
            expect(within(card).getByRole('button', { name: 'REMOVE SERIES: Naruto' })).toBeInTheDocument();
            expect(within(card).getAllByRole('button')).toHaveLength(2);

            await user.click(open);
            expect(screen.getByTestId('series-view')).toBeInTheDocument();
        });

        it('opens the screen of a season from its card, with no SHOW EPISODES button of its own', async () => {
            const user = userEvent.setup();
            useAnimeStore.setState({ library: [LIBRARY[0] as (typeof LIBRARY)[number]] });
            render(<AnimeLibrary />);
            await user.click(screen.getByRole('button', { name: 'OPEN SERIES: Naruto' }));
            const season = screen.getByTestId('anime-season');
            expect(season).toHaveClass('row--link');
            expect(season).toHaveClass('cover-card');
            expect(season.parentElement).toHaveClass('cover-grid');
            expect(within(season).queryByText('SHOW EPISODES')).not.toBeInTheDocument();
            expect(within(season).queryByText('HIDE EPISODES')).not.toBeInTheDocument();

            const toggle = within(season).getByRole('button', { name: 'SHOW EPISODES: Naruto' });
            expect(toggle).toHaveClass('row-link');
            expect(toggle).toHaveTextContent('Naruto');
            expect(screen.queryByTestId('season-view')).not.toBeInTheDocument();
            expect(screen.queryByTestId('anime-episode')).not.toBeInTheDocument();

            await user.click(toggle);
            const view = screen.getByTestId('season-view');
            expect(within(view).getAllByTestId('anime-episode')).toHaveLength(6);
            expect(view.querySelector('.episode-cards')).toContainElement(within(view).getAllByTestId('anime-episode')[0] as HTMLElement);
            expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
            expect(screen.queryByTestId('anime-season')).not.toBeInTheDocument();

            await user.click(within(view).getByRole('button', { name: 'BACK' }));
            expect(screen.queryByTestId('season-view')).not.toBeInTheDocument();
            expect(screen.getByRole('button', { name: 'SHOW EPISODES: Naruto' })).toBeInTheDocument();
            expect(screen.queryByTestId('anime-episode')).not.toBeInTheDocument();
        });

        it('puts the chip of the season alone on its line, with no audio, and the progress at the bottom', async () => {
            const user = userEvent.setup();
            useAnimeStore.setState({ library: [makeAnime([makeEpisode({ id: 1 })], { id: 10, title: 'Naruto' })] });
            render(<AnimeLibrary />);
            await user.click(screen.getByRole('button', { name: 'OPEN SERIES: Naruto' }));
            const season = screen.getByTestId('anime-season');
            const top = season.querySelector('.season-card__top') as HTMLElement;
            expect(Array.from(top.children).map((child) => {
                return child.textContent;
            })).toEqual(['SEASON 1']);
            expect(top.firstElementChild).toHaveClass('season__chip');
            expect(top.querySelector('.badge')).toBeNull();
            expect(within(season.querySelector('.cover-card__footer') as HTMLElement).getByText('1/1 DOWNLOADED')).toBeInTheDocument();
        });

        it('shows on the screen of a season its name, the series it is of, its season and its progress, with the buttons of the season', async () => {
            const user = userEvent.setup();
            useAnimeStore.setState({
                library: [
                    makeAnime([makeEpisode({ id: 1 })], { id: 41, title: 'Frieren', series: 'Frieren', season: 1 }),
                    makeAnime([makeEpisode({ id: 2 }), makeEpisode({ id: 3, number: '2', status: 'idle', filePath: null, sizeBytes: null })], { id: 40, title: 'Frieren Season 2', series: 'Frieren', season: 2 })
                ]
            });
            render(<AnimeLibrary />);
            await user.click(screen.getByRole('button', { name: 'OPEN SERIES: Frieren' }));
            await user.click(within(screen.getAllByTestId('anime-season')[1] as HTMLElement).getByRole('button', { name: /^SHOW EPISODES: / }));

            const view = screen.getByTestId('season-view');
            expect(within(view).getByRole('heading', { level: 3, name: 'Frieren Season 2' })).toBeInTheDocument();
            expect(within(view).getByText('Frieren')).toHaveClass('section-label');
            expect(view.querySelector('.season__chip')).toHaveTextContent('SEASON 2');
            expect(within(view).queryByText(/SUBTITLED|DUBBED/)).not.toBeInTheDocument();
            expect(within(view).getByText('1/2 DOWNLOADED')).toBeInTheDocument();
            expect(within(view).getByRole('button', { name: 'GO TO SOURCE: Frieren Season 2' })).toBeInTheDocument();
            expect(within(view).getByRole('button', { name: 'EDIT SEASON: Frieren Season 2' })).toBeInTheDocument();
        });

        it('keeps GO TO SOURCE on the row of a season without opening it', async () => {
            const user = userEvent.setup();
            const openLibraryAnime = vi.fn();
            useAnimeStore.setState({ library: [LIBRARY[0] as (typeof LIBRARY)[number]], openLibraryAnime });
            render(<AnimeLibrary />);
            await user.click(screen.getByRole('button', { name: 'OPEN SERIES: Naruto' }));
            await user.click(screen.getByRole('button', { name: /^SHOW EPISODES: / }));
            await user.click(screen.getByRole('button', { name: 'GO TO SOURCE: Naruto' }));
            expect(openLibraryAnime).toHaveBeenCalledTimes(1);
            expect(openLibraryAnime).toHaveBeenCalledWith(LIBRARY[0]);
            expect(screen.getAllByTestId('anime-episode')).toHaveLength(6);
        });

        it('plays a downloaded episode from its row, and only that kind of episode has a link row', async () => {
            const user = userEvent.setup();
            const play = vi.fn();
            useAnimeStore.setState({ library: [LIBRARY[0] as (typeof LIBRARY)[number]], play });
            render(<AnimeLibrary />);
            await user.click(screen.getByRole('button', { name: 'OPEN SERIES: Naruto' }));
            await user.click(screen.getByRole('button', { name: /^SHOW EPISODES: / }));
            const rows = screen.getAllByTestId('anime-episode');

            [0, 1, 2].forEach((index) => {
                expect(rows[index]).toHaveClass('row--link');
                expect(within(rows[index] as HTMLElement).getByRole('button', { name: `PLAY: Naruto EP ${index + 1}` })).toHaveClass('row-link');
                expect(within(rows[index] as HTMLElement).queryByText('PLAY')).not.toBeInTheDocument();
            });
            [3, 4, 5].forEach((index) => {
                expect(rows[index]).not.toHaveClass('row--link');
                expect(within(rows[index] as HTMLElement).queryByRole('button', { name: /^PLAY: / })).not.toBeInTheDocument();
            });

            await user.click(within(rows[1] as HTMLElement).getByRole('button', { name: 'PLAY: Naruto EP 2' }));
            expect(play).toHaveBeenCalledTimes(1);
            expect(play).toHaveBeenCalledWith(10, 2);
        });

        it('keeps MARK WATCHED and RETRY on the row of an episode without playing it', async () => {
            const user = userEvent.setup();
            const play = vi.fn();
            useAnimeStore.setState({ library: [LIBRARY[0] as (typeof LIBRARY)[number]], play });
            render(<AnimeLibrary />);
            await user.click(screen.getByRole('button', { name: 'OPEN SERIES: Naruto' }));
            await user.click(screen.getByRole('button', { name: /^SHOW EPISODES: / }));
            await user.click(screen.getByRole('button', { name: 'RETRY: Naruto EP 4' }));
            expect(mock.api.retryAnimeJob).toHaveBeenCalledWith(4);
            await user.click(screen.getByRole('button', { name: 'MARK AS WATCHED: Naruto EP 1' }));
            expect(mock.api.saveAnimeProgress).toHaveBeenCalledTimes(1);
            expect(play).not.toHaveBeenCalled();
        });
    });
});


describe('AnimeLibrary paused episodes', () => {
    const PAUSED_LIBRARY = [
        makeAnime(
            [
                makeEpisode({ id: 1, number: '1', status: 'paused', sizeBytes: null, filePath: null }),
                makeEpisode({ id: 2, number: '2', status: 'downloading', sizeBytes: null, filePath: null }),
                makeEpisode({ id: 3, number: '3', status: 'done' })
            ],
            { id: 10, title: 'Naruto' }
        )
    ];

    async function openSeries() {
        const user = userEvent.setup();
        useAnimeStore.setState({ library: PAUSED_LIBRARY });
        render(<AnimeLibrary />);
        await user.click(screen.getByRole('button', { name: 'OPEN SERIES: Naruto' }));
        await user.click(screen.getByRole('button', { name: /^SHOW EPISODES: / }));
        return { user, rows: screen.getAllByTestId('anime-episode') };
    }

    it('says an episode is paused', async () => {
        const { rows } = await openSeries();

        expect(rows[0]?.querySelector('.history__meta')?.textContent).toBe('PAUSED');
        expect(rows[0]).not.toHaveClass('history__item--error');
    });

    it('offers RESUME for a paused episode, and resumes it by its id', async () => {
        const { user } = await openSeries();

        await user.click(screen.getByRole('button', { name: 'RESUME: Naruto EP 1' }));

        expect(mock.api.resumeAnimeJob).toHaveBeenCalledTimes(1);
        expect(mock.api.resumeAnimeJob).toHaveBeenCalledWith(1);
    });

    it('does not offer RESUME for an episode that is downloading or downloaded, nor RETRY for a paused one', async () => {
        await openSeries();

        expect(screen.queryByRole('button', { name: 'RESUME: Naruto EP 2' })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'RESUME: Naruto EP 3' })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'RETRY: Naruto EP 1' })).not.toBeInTheDocument();
    });

    it('offers CANCEL for a paused episode only, and cancels it by its id', async () => {
        const { user } = await openSeries();

        expect(screen.getAllByRole('button', { name: /^CANCEL: / }).map((button) => {
            return button.getAttribute('aria-label');
        })).toEqual(['CANCEL: Naruto EP 1']);
        await user.click(screen.getByRole('button', { name: 'CANCEL: Naruto EP 1' }));
        expect(mock.api.cancelAnimeJob).not.toHaveBeenCalled();
        await user.click(within(screen.getByRole('dialog', { name: 'Cancel this download?' })).getByRole('button', { name: 'CANCEL' }));

        expect(mock.api.cancelAnimeJob).toHaveBeenCalledTimes(1);
        expect(mock.api.cancelAnimeJob).toHaveBeenCalledWith(1);
    });

    it('has no button to remove a paused episode either', async () => {
        const { rows } = await openSeries();

        expect(within(rows[0] as HTMLElement).queryByRole('button', { name: /^REMOVE/ })).not.toBeInTheDocument();
    });

});


describe('AnimeLibrary anime that cannot be removed alone', () => {
    async function openSeries(library: ReturnType<typeof makeAnime>[], name: string) {
        const user = userEvent.setup();
        useAnimeStore.setState({ library });
        render(<AnimeLibrary />);
        await user.click(screen.getByRole('button', { name: `OPEN SERIES: ${name}` }));
        return user;
    }

    it('turns off REMOVE ANIME for the anime that gives its name to the series, and says why', async () => {
        const user = await openSeries(
            [
                makeAnime([makeEpisode({ id: 1 })], { id: 41, title: 'Frieren', series: 'Frieren', season: 1 }),
                makeAnime([makeEpisode({ id: 2 })], { id: 40, title: 'Frieren Season 2', series: 'Frieren', season: 2 })
            ],
            'Frieren'
        );
        const [first] = screen.getAllByTestId('anime-season');
        await user.click(within(first as HTMLElement).getByRole('button', { name: /^SHOW EPISODES: / }));

        const firstView = screen.getByTestId('season-view');
        const blocked = within(firstView).getByRole('button', { name: 'REMOVE ANIME: Frieren' });
        expect(blocked).toBeDisabled();
        expect(blocked).toHaveAttribute('title', 'This anime gives its name to the series. To remove it, remove the whole series.');
        await user.click(blocked);
        expect(within(firstView).queryByRole('button', { name: 'CONFIRM' })).not.toBeInTheDocument();
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(mock.api.removeAnime).not.toHaveBeenCalled();
        await user.click(within(firstView).getByRole('button', { name: 'BACK' }));

        await user.click(within(screen.getAllByTestId('anime-season')[1] as HTMLElement).getByRole('button', { name: /^SHOW EPISODES: / }));
        const secondView = screen.getByTestId('season-view');
        expect(within(secondView).getByRole('button', { name: 'REMOVE ANIME: Frieren Season 2' })).toBeEnabled();
        expect(within(secondView).getByRole('button', { name: 'REMOVE ANIME: Frieren Season 2' })).not.toHaveAttribute('title');
    });

    it('compares the title with the name of the series without the case, the accents or the spaces', async () => {
        const user = await openSeries(
            [
                makeAnime([makeEpisode({ id: 1 })], { id: 50, title: '  pokémon   JOURNEYS', series: 'Pokemon Journeys', season: 1 }),
                makeAnime([makeEpisode({ id: 2 })], { id: 51, title: 'Pokemon Journeys 2', series: 'Pokemon Journeys', season: 2 })
            ],
            'Pokemon Journeys'
        );
        const [first] = screen.getAllByTestId('anime-season');
        await user.click(within(first as HTMLElement).getByRole('button', { name: /^SHOW EPISODES: / }));
        expect(screen.getByRole('button', { name: /^REMOVE ANIME: / })).toBeDisabled();
        await user.click(screen.getByRole('button', { name: 'BACK' }));
        await user.click(within(screen.getAllByTestId('anime-season')[1] as HTMLElement).getByRole('button', { name: /^SHOW EPISODES: / }));
        expect(screen.getByRole('button', { name: /^REMOVE ANIME: / })).toBeEnabled();
    });

    it('turns it off for an anime on its own too, whose series is its title', async () => {
        const user = await openSeries([makeAnime([makeEpisode({ id: 1 })], { id: 10, title: 'Naruto' })], 'Naruto');
        await user.click(screen.getByRole('button', { name: /^SHOW EPISODES: / }));
        expect(screen.getByRole('button', { name: 'REMOVE ANIME: Naruto' })).toBeDisabled();
        await user.click(screen.getByRole('button', { name: 'BACK' }));
        await user.click(screen.getByRole('button', { name: 'Series options: Naruto' }));
        await user.click(screen.getByRole('button', { name: 'REMOVE SERIES: Naruto' }));
        await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'REMOVE' }));
        await vi.waitFor(() => {
            expect(mock.api.removeAnime).toHaveBeenCalledWith(10);
        });
    });

    it('lets the series be removed whole even though it holds an anime that cannot be removed alone', async () => {
        await openSeries(
            [
                makeAnime([makeEpisode({ id: 1 })], { id: 41, title: 'Frieren', series: 'Frieren', season: 1 }),
                makeAnime([makeEpisode({ id: 2 })], { id: 40, title: 'Frieren Season 2', series: 'Frieren', season: 2 })
            ],
            'Frieren'
        );
        const user = userEvent.setup();
        await user.click(screen.getByRole('button', { name: 'Series options: Frieren' }));
        await user.click(screen.getByRole('button', { name: 'REMOVE SERIES: Frieren' }));
        await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'REMOVE' }));
        await vi.waitFor(() => {
            expect(mock.api.removeAnime.mock.calls).toEqual([[41], [40]]);
        });
    });
});

describe('AnimeLibrary the gear of a series', () => {
    const LIBRARY_OF_SERIES = [
        makeAnime([makeEpisode({ id: 1 })], { id: 41, title: 'Frieren', series: 'Frieren', season: 1 }),
        makeAnime([makeEpisode({ id: 2 })], { id: 40, title: 'Frieren Season 2', series: 'Frieren', season: 2 })
    ];

    async function openSeries() {
        const user = userEvent.setup();
        useAnimeStore.setState({ library: LIBRARY_OF_SERIES });
        render(<AnimeLibrary />);
        await user.click(screen.getByRole('button', { name: 'OPEN SERIES: Frieren' }));
        return user;
    }

    function row(): HTMLElement {
        return screen.getByTestId('series-view').querySelector('header.job__head .job__badges') as HTMLElement;
    }

    it('is the last element on the right of the row of the series', async () => {
        await openSeries();
        const last = row().lastElementChild as HTMLElement;
        expect(last).toHaveClass('series-menu');
        expect(within(last).getByRole('button', { name: 'Series options: Frieren' })).toBeInTheDocument();
        expect(within(last).getByRole('button', { name: 'Series options: Frieren' })).toHaveClass('series-menu__button');
        expect(within(last).getByRole('button', { name: 'Series options: Frieren' })).toHaveAttribute('title', 'Series options');
    });

    it('is a gear, and is closed at first: renaming and removing are not on the row', async () => {
        await openSeries();
        const gear = screen.getByRole('button', { name: 'Series options: Frieren' });
        expect(gear).toHaveTextContent('⚙');
        expect(gear).toHaveAttribute('aria-expanded', 'false');
        expect(gear).toHaveAttribute('aria-haspopup', 'true');
        expect(within(row()).queryByRole('button', { name: 'RENAME SERIES: Frieren' })).not.toBeInTheDocument();
        expect(within(row()).queryByRole('button', { name: 'REMOVE SERIES: Frieren' })).not.toBeInTheDocument();
        expect(screen.queryByRole('group', { name: 'Series options: Frieren' })).not.toBeInTheDocument();
    });

    it('opens with renaming and removing inside it, and closes when the gear is used again', async () => {
        const user = await openSeries();
        const gear = screen.getByRole('button', { name: 'Series options: Frieren' });

        await user.click(gear);
        expect(gear).toHaveAttribute('aria-expanded', 'true');
        const panel = screen.getByRole('group', { name: 'Series options: Frieren' });
        expect(panel).toHaveClass('series-menu__panel');
        expect(within(panel).getByRole('button', { name: 'RENAME SERIES: Frieren' })).toBeInTheDocument();
        expect(within(panel).getByRole('button', { name: 'REMOVE SERIES: Frieren' })).toBeInTheDocument();

        await user.click(gear);
        expect(gear).toHaveAttribute('aria-expanded', 'false');
        expect(screen.queryByRole('group', { name: 'Series options: Frieren' })).not.toBeInTheDocument();
    });

    it('closes with Escape, and with a click anywhere else, but not with a click inside it', async () => {
        const user = await openSeries();
        await user.click(screen.getByRole('button', { name: 'Series options: Frieren' }));
        await user.keyboard('{Escape}');
        expect(screen.queryByRole('group', { name: 'Series options: Frieren' })).not.toBeInTheDocument();

        await user.click(screen.getByRole('button', { name: 'Series options: Frieren' }));
        await user.click(screen.getByRole('group', { name: 'Series options: Frieren' }));
        expect(screen.getByRole('group', { name: 'Series options: Frieren' })).toBeInTheDocument();
        await user.click(document.body);
        expect(screen.queryByRole('group', { name: 'Series options: Frieren' })).not.toBeInTheDocument();
    });

    it('stays out of the way of other keys: only Escape closes it', async () => {
        const user = await openSeries();
        await user.click(screen.getByRole('button', { name: 'Series options: Frieren' }));
        await user.keyboard('a');
        expect(screen.getByRole('group', { name: 'Series options: Frieren' })).toBeInTheDocument();
    });

    it('closes when RENAME SERIES is used, and the editor opens on the screen', async () => {
        const user = await openSeries();
        await user.click(screen.getByRole('button', { name: 'Series options: Frieren' }));
        await user.click(screen.getByRole('button', { name: 'RENAME SERIES: Frieren' }));
        expect(screen.queryByRole('group', { name: 'Series options: Frieren' })).not.toBeInTheDocument();
        expect(screen.getByRole('group', { name: 'RENAME SERIES: Frieren' })).toBeInTheDocument();
    });

    it('asks in a window before the series is removed, closing the gear, and removes it only after REMOVE', async () => {
        const removeAnime = vi.fn(async () => {
            return undefined;
        });
        const user = await openSeries();
        useAnimeStore.setState({ removeAnime });
        await user.click(screen.getByRole('button', { name: 'Series options: Frieren' }));
        await user.click(screen.getByRole('button', { name: 'REMOVE SERIES: Frieren' }));

        const dialog = screen.getByRole('dialog', { name: 'Remove the series "Frieren"?' });
        expect(within(dialog).getByText('Every anime of the series leaves the library and their downloaded episodes are deleted from the disk too.')).toBeInTheDocument();
        expect(screen.queryByRole('group', { name: 'Series options: Frieren' })).not.toBeInTheDocument();
        expect(removeAnime).not.toHaveBeenCalled();

        await user.click(within(dialog).getByRole('button', { name: 'KEEP' }));
        expect(removeAnime).not.toHaveBeenCalled();
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('does not put the gear on the card of the series: the card keeps its own remove button', () => {
        useAnimeStore.setState({ library: LIBRARY_OF_SERIES });
        render(<AnimeLibrary />);
        const card = screen.getByTestId('anime-card');
        expect(within(card).queryByRole('button', { name: /^Series options/ })).not.toBeInTheDocument();
        expect(within(card).getByRole('button', { name: 'REMOVE SERIES: Frieren' })).toBeInTheDocument();
        expect(within(card).queryByRole('button', { name: /^RENAME SERIES/ })).not.toBeInTheDocument();
    });
});

describe('AnimeLibrary renaming a series', () => {
    const LIBRARY_OF_SERIES = [
        makeAnime([makeEpisode({ id: 1 })], { id: 41, title: 'Frieren', series: 'Frieren', season: 1 }),
        makeAnime([makeEpisode({ id: 2 })], { id: 40, title: 'Frieren Season 2', series: 'Frieren', season: 2 })
    ];

    async function openEditor(library = LIBRARY_OF_SERIES, name = 'Frieren') {
        const user = userEvent.setup();
        useAnimeStore.setState({ library });
        render(<AnimeLibrary />);
        await user.click(screen.getByRole('button', { name: `OPEN SERIES: ${name}` }));
        await user.click(screen.getByRole('button', { name: `Series options: ${name}` }));
        await user.click(screen.getByRole('button', { name: `RENAME SERIES: ${name}` }));
        return { user, editor: screen.getByRole('group', { name: `RENAME SERIES: ${name}` }) };
    }

    it('starts with the name the series has, and has only a field, SAVE and CANCEL', async () => {
        const { editor } = await openEditor();
        expect(within(editor).getByRole('textbox', { name: 'Series name' })).toHaveValue('Frieren');
        expect(
            within(editor)
                .getAllByRole('button')
                .map((button) => {
                    return button.textContent;
                })
        ).toEqual(['SAVE', 'CANCEL']);
    });

    it('renames the series for every anime in it at once, and goes on with the series under its new name', async () => {
        const renamed = LIBRARY_OF_SERIES.map((anime) => {
            return { ...anime, series: 'Sousou no Frieren' };
        });
        mock.api.renameAnimeSeries.mockResolvedValue({ ok: true });
        mock.api.listAnimeLibrary.mockResolvedValue(renamed);
        const { user, editor } = await openEditor();

        await user.clear(within(editor).getByRole('textbox', { name: 'Series name' }));
        await user.type(within(editor).getByRole('textbox', { name: 'Series name' }), '  Sousou   no Frieren ');
        await user.click(within(editor).getByRole('button', { name: 'SAVE' }));

        expect(mock.api.renameAnimeSeries).toHaveBeenCalledTimes(1);
        expect(mock.api.renameAnimeSeries).toHaveBeenCalledWith([41, 40], 'Sousou no Frieren');
        expect(await screen.findByRole('heading', { level: 3, name: 'Sousou no Frieren' })).toBeInTheDocument();
        expect(screen.getByTestId('series-view')).toBeInTheDocument();
        expect(screen.getAllByTestId('anime-season')).toHaveLength(2);
        expect(screen.queryByRole('group', { name: /^RENAME SERIES/ })).not.toBeInTheDocument();
        expect(useAnimeStore.getState().library.map((anime) => {
            return anime.series;
        })).toEqual(['Sousou no Frieren', 'Sousou no Frieren']);
    });

    it('goes on with the series of an anime that was on its own, which gets its name', async () => {
        const alone = [makeAnime([makeEpisode({ id: 1 })], { id: 10, title: 'Naruto' })];
        mock.api.renameAnimeSeries.mockResolvedValue({ ok: true });
        mock.api.listAnimeLibrary.mockResolvedValue([{ ...(alone[0] as (typeof alone)[number]), series: 'Naruto Classic', season: 1 }]);
        const { user, editor } = await openEditor(alone, 'Naruto');

        await user.clear(within(editor).getByRole('textbox', { name: 'Series name' }));
        await user.type(within(editor).getByRole('textbox', { name: 'Series name' }), 'Naruto Classic');
        await user.click(within(editor).getByRole('button', { name: 'SAVE' }));

        expect(mock.api.renameAnimeSeries).toHaveBeenCalledWith([10], 'Naruto Classic');
        expect(await screen.findByRole('heading', { level: 3, name: 'Naruto Classic' })).toBeInTheDocument();
        expect(screen.getByTestId('series-view')).toBeInTheDocument();
    });

    it('goes on with the series that the new name joined when it is the name of another one, written in another case', async () => {
        const other = makeAnime([makeEpisode({ id: 9 })], { id: 99, title: 'Journey Side', series: 'Journeys', season: 3 });
        const joined = [
            ...LIBRARY_OF_SERIES.map((anime) => {
                return { ...anime, series: 'Journeys' };
            }),
            other
        ];
        mock.api.renameAnimeSeries.mockResolvedValue({ ok: true });
        mock.api.listAnimeLibrary.mockResolvedValue(joined);
        const { user, editor } = await openEditor([...LIBRARY_OF_SERIES, other]);

        await user.clear(within(editor).getByRole('textbox', { name: 'Series name' }));
        await user.type(within(editor).getByRole('textbox', { name: 'Series name' }), 'JOURNEYS');
        await user.click(within(editor).getByRole('button', { name: 'SAVE' }));

        expect(await screen.findByRole('heading', { level: 3, name: 'Journeys' })).toBeInTheDocument();
        expect(screen.getByTestId('series-view')).toBeInTheDocument();
    });

    it('refuses a season the other series already has, saying which anime, which order and the next one, and keeps the editor open', async () => {
        mock.api.renameAnimeSeries.mockResolvedValue({ ok: false, reason: 'season-taken', anime: 'Frieren', season: 1, suggested: 4 });
        const { user, editor } = await openEditor();

        await user.clear(within(editor).getByRole('textbox', { name: 'Series name' }));
        await user.type(within(editor).getByRole('textbox', { name: 'Series name' }), 'Journeys');
        await user.click(within(editor).getByRole('button', { name: 'SAVE' }));

        expect(screen.getByRole('alert')).toHaveTextContent('Order 1 of "Frieren" is already used in "Journeys". Change its order to 4, the next one of that series, and try again.');
        expect(screen.getByRole('group', { name: 'RENAME SERIES: Frieren' })).toBeInTheDocument();
        expect(screen.getByRole('heading', { level: 3, name: 'Frieren' })).toBeInTheDocument();
        expect(useAnimeStore.getState().library.map((anime) => {
            return anime.series;
        })).toEqual(['Frieren', 'Frieren']);
    });

    it('says the name cannot be used when the app answers that it is invalid, and keeps the editor open', async () => {
        mock.api.renameAnimeSeries.mockResolvedValue({ ok: false, reason: 'invalid' });
        const { user, editor } = await openEditor();
        await user.click(within(editor).getByRole('button', { name: 'SAVE' }));
        expect(screen.getByRole('alert')).toHaveTextContent('Give a series name of up to 100 characters.');
        expect(screen.getByRole('group', { name: 'RENAME SERIES: Frieren' })).toBeInTheDocument();
    });

    it('says so, without asking the app, when the name is empty or too long', async () => {
        const { user, editor } = await openEditor();
        const field = within(editor).getByRole('textbox', { name: 'Series name' });
        await user.clear(field);
        await user.click(within(editor).getByRole('button', { name: 'SAVE' }));
        expect(screen.getByRole('alert')).toHaveTextContent('Give a series name of up to 100 characters.');

        await user.click(field);
        await user.paste('a'.repeat(101));
        await user.click(within(editor).getByRole('button', { name: 'SAVE' }));
        expect(screen.getByRole('alert')).toHaveTextContent('Give a series name of up to 100 characters.');
        expect(mock.api.renameAnimeSeries).not.toHaveBeenCalled();
    });

    it('closes the editor without renaming anything', async () => {
        const { user, editor } = await openEditor();
        await user.clear(within(editor).getByRole('textbox', { name: 'Series name' }));
        await user.type(within(editor).getByRole('textbox', { name: 'Series name' }), 'Something else');
        await user.click(within(editor).getByRole('button', { name: 'CANCEL' }));
        expect(screen.queryByRole('group', { name: 'RENAME SERIES: Frieren' })).not.toBeInTheDocument();
        expect(mock.api.renameAnimeSeries).not.toHaveBeenCalled();
        expect(screen.getByRole('heading', { level: 3, name: 'Frieren' })).toBeInTheDocument();
    });
});

describe('AnimeLibrary downloading the episodes of a series', () => {
    const MISSING = [
        makeAnime([makeEpisode({ id: 1, number: '1' }), makeEpisode({ id: 2, number: '2', status: 'idle', filePath: null, sizeBytes: null })], { id: 41, title: 'Frieren', series: 'Frieren', season: 1 }),
        makeAnime([makeEpisode({ id: 3, number: '1' })], { id: 40, title: 'Frieren Season 2', series: 'Frieren', season: 2 })
    ];

    async function openSeries(library: typeof MISSING, name = 'Frieren') {
        const user = userEvent.setup();
        useAnimeStore.setState({ library });
        render(<AnimeLibrary />);
        await user.click(screen.getByRole('button', { name: `OPEN SERIES: ${name}` }));
        return user;
    }

    it('has DOWNLOAD ALL on the screen of the series, to the left of how many seasons it has, when an episode is not downloaded', async () => {
        await openSeries(MISSING);
        const badges = screen.getByTestId('series-view').querySelector('header.job__head .job__badges') as HTMLElement;
        const button = within(badges).getByRole('button', { name: 'DOWNLOAD ALL: Frieren' });
        expect(button).toHaveTextContent('DOWNLOAD ALL');
        expect(badges.firstElementChild).toBe(button);
        expect(button.nextElementSibling).toHaveTextContent('2 SEASONS');
    });

    it('does not put DOWNLOAD ALL on the card of the series', () => {
        useAnimeStore.setState({ library: MISSING });
        render(<AnimeLibrary />);
        const card = screen.getByTestId('anime-card');
        expect(within(card).queryByRole('button', { name: /^DOWNLOAD ALL/ })).not.toBeInTheDocument();
        expect(within(card).getAllByRole('button')).toHaveLength(2);
    });

    it('queues what is missing in every season of the series without an extra library read', async () => {
        const user = await openSeries(MISSING);
        mock.api.listAnimeLibrary.mockClear();

        await user.click(screen.getByRole('button', { name: 'DOWNLOAD ALL: Frieren' }));

        expect(mock.api.downloadMissingAnime).toHaveBeenCalledTimes(1);
        expect(mock.api.downloadMissingAnime).toHaveBeenCalledWith([41, 40]);
        expect(mock.api.listAnimeLibrary).not.toHaveBeenCalled();
    });

    it.each(['idle', 'error', 'cancelled', 'paused'] as const)('is there when the only episode that is not downloaded is %s, so it is tried again', async (status) => {
        const library = [makeAnime([makeEpisode({ id: 1, number: '1' }), makeEpisode({ id: 2, number: '2', status, filePath: null, sizeBytes: null })], { id: 41, title: 'Frieren', series: 'Frieren', season: 1 })];
        const user = await openSeries(library);
        await user.click(screen.getByRole('button', { name: 'DOWNLOAD ALL: Frieren' }));
        expect(mock.api.downloadMissingAnime).toHaveBeenCalledWith([41]);
    });

    it.each(['done', 'queued', 'downloading'] as const)('is not there when every episode is %s', async (status) => {
        const library = [makeAnime([makeEpisode({ id: 1, number: '1', status }), makeEpisode({ id: 2, number: '2', status })], { id: 41, title: 'Frieren', series: 'Frieren', season: 1 })];
        await openSeries(library);
        expect(screen.queryByRole('button', { name: /^DOWNLOAD ALL/ })).not.toBeInTheDocument();
    });

    it('is there when some episodes are downloaded or on their way and another one failed', async () => {
        const library = [
            makeAnime(
                [makeEpisode({ id: 1, number: '1' }), makeEpisode({ id: 2, number: '2', status: 'queued', filePath: null }), makeEpisode({ id: 3, number: '3', status: 'error', filePath: null, sizeBytes: null })],
                { id: 41, title: 'Frieren', series: 'Frieren', season: 1 }
            )
        ];
        await openSeries(library);
        expect(screen.getByRole('button', { name: 'DOWNLOAD ALL: Frieren' })).toBeInTheDocument();
    });

    it('is not there for an anime without episodes', async () => {
        await openSeries([makeAnime([], { id: 41, title: 'Frieren', series: 'Frieren', season: 1 })]);
        expect(screen.queryByRole('button', { name: /^DOWNLOAD ALL/ })).not.toBeInTheDocument();
    });

    it('goes away once everything is downloaded', async () => {
        await openSeries(MISSING);
        expect(screen.getByRole('button', { name: 'DOWNLOAD ALL: Frieren' })).toBeInTheDocument();
        act(() => {
            useAnimeStore.setState({
                library: MISSING.map((anime) => {
                    return { ...anime, episodes: anime.episodes.map((episode) => { return { ...episode, status: 'done' as const }; }) };
                })
            });
        });
        expect(screen.queryByRole('button', { name: /^DOWNLOAD ALL/ })).not.toBeInTheDocument();
    });
});

describe('AnimeLibrary downloading the episodes of one season', () => {
    const SEASONS = [
        makeAnime([makeEpisode({ id: 1, number: '1' }), makeEpisode({ id: 2, number: '2', status: 'idle', filePath: null, sizeBytes: null })], { id: 41, title: 'Frieren', series: 'Frieren', season: 1 }),
        makeAnime([makeEpisode({ id: 3, number: '1', status: 'error', filePath: null, sizeBytes: null })], { id: 40, title: 'Frieren Season 2', series: 'Frieren', season: 2 }),
        makeAnime([makeEpisode({ id: 4, number: '1' })], { id: 42, title: 'Frieren Season 3', series: 'Frieren', season: 3 })
    ];

    async function openSeries(library: typeof SEASONS = SEASONS) {
        const user = userEvent.setup();
        useAnimeStore.setState({ library });
        render(<AnimeLibrary />);
        await user.click(screen.getByRole('button', { name: 'OPEN SERIES: Frieren' }));
        return user;
    }

    function season(title: string): HTMLElement {
        return screen
            .getAllByTestId('anime-season')
            .find((candidate) => {
                return within(candidate).queryByRole('heading', { level: 4, name: title }) !== null;
            }) as HTMLElement;
    }

    it('has a DOWNLOAD SEASON button on the row of each season that has something to download, with the other buttons of the row, and none on the one that is complete', async () => {
        await openSeries();

        const first = season('Frieren');
        const button = within(first).getByRole('button', { name: 'DOWNLOAD SEASON: Frieren' });
        expect(button).toHaveTextContent('DOWNLOAD SEASON');
        expect(first.querySelector('.cover-card__footer')).toContainElement(button);
        expect(within(first.querySelector('.library__footer') as HTMLElement).getAllByRole('button').map((action) => {
            return action.textContent;
        })).toEqual(['DOWNLOAD SEASON', 'GO TO SOURCE']);
        expect(within(season('Frieren Season 2')).getByRole('button', { name: 'DOWNLOAD SEASON: Frieren Season 2' })).toBeInTheDocument();
        expect(within(season('Frieren Season 3')).queryByRole('button', { name: /^DOWNLOAD SEASON/ })).not.toBeInTheDocument();
        expect(within(season('Frieren Season 3')).getAllByRole('button').map((action) => {
            return action.textContent;
        })).toEqual(['Frieren Season 3', 'GO TO SOURCE']);
    });

    it('queues only the episodes of that season, by the id of the anime, without an extra library read', async () => {
        const user = await openSeries();
        mock.api.listAnimeLibrary.mockClear();

        await user.click(screen.getByRole('button', { name: 'DOWNLOAD SEASON: Frieren Season 2' }));

        expect(mock.api.downloadMissingAnime).toHaveBeenCalledTimes(1);
        expect(mock.api.downloadMissingAnime).toHaveBeenCalledWith([40]);
        expect(mock.api.listAnimeLibrary).not.toHaveBeenCalled();
    });

    it('does not open or close the season, and works with the season closed', async () => {
        const user = await openSeries();
        mock.api.listAnimeLibrary.mockResolvedValue(SEASONS);

        await user.click(screen.getByRole('button', { name: 'DOWNLOAD SEASON: Frieren' }));

        expect(mock.api.downloadMissingAnime).toHaveBeenCalledWith([41]);
        expect(screen.queryByTestId('anime-episode')).not.toBeInTheDocument();
        expect(within(season('Frieren')).getByRole('button', { name: 'SHOW EPISODES: Frieren' })).not.toHaveAttribute('aria-expanded');
        expect(screen.queryByTestId('season-view')).not.toBeInTheDocument();
    });

    it('is on the only season of a series too, next to DOWNLOAD ALL of the series, with names that tell them apart', async () => {
        const user = userEvent.setup();
        useAnimeStore.setState({ library: [SEASONS[0] as (typeof SEASONS)[number]] });
        render(<AnimeLibrary />);
        await user.click(screen.getByRole('button', { name: 'OPEN SERIES: Frieren' }));

        expect(screen.getByRole('button', { name: 'DOWNLOAD ALL: Frieren' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'DOWNLOAD SEASON: Frieren' })).toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'DOWNLOAD SEASON: Frieren' }));
        expect(mock.api.downloadMissingAnime).toHaveBeenCalledWith([41]);
    });

    it.each(['idle', 'error', 'cancelled', 'paused'] as const)('is there when the only episode that is not downloaded is %s', async (status) => {
        await openSeries([makeAnime([makeEpisode({ id: 1, number: '1' }), makeEpisode({ id: 2, number: '2', status, filePath: null, sizeBytes: null })], { id: 41, title: 'Frieren', series: 'Frieren', season: 1 })]);
        expect(screen.getByRole('button', { name: 'DOWNLOAD SEASON: Frieren' })).toBeInTheDocument();
    });

    it.each(['done', 'queued', 'downloading'] as const)('is not there when every episode is %s', async (status) => {
        await openSeries([makeAnime([makeEpisode({ id: 1, number: '1', status }), makeEpisode({ id: 2, number: '2', status })], { id: 41, title: 'Frieren', series: 'Frieren', season: 1 })]);
        expect(screen.queryByRole('button', { name: /^DOWNLOAD SEASON/ })).not.toBeInTheDocument();
    });

    it('is not there for an anime without episodes', async () => {
        await openSeries([makeAnime([], { id: 41, title: 'Frieren', series: 'Frieren', season: 1 })]);
        expect(screen.queryByRole('button', { name: /^DOWNLOAD SEASON/ })).not.toBeInTheDocument();
    });

    it('goes away from a season once everything in it is downloaded', async () => {
        await openSeries();
        expect(screen.getByRole('button', { name: 'DOWNLOAD SEASON: Frieren Season 2' })).toBeInTheDocument();
        act(() => {
            useAnimeStore.setState({
                library: SEASONS.map((anime) => {
                    return anime.id === 40 ? { ...anime, episodes: anime.episodes.map((episode) => { return { ...episode, status: 'done' as const }; }) } : anime;
                })
            });
        });
        expect(screen.queryByRole('button', { name: 'DOWNLOAD SEASON: Frieren Season 2' })).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'DOWNLOAD SEASON: Frieren' })).toBeInTheDocument();
    });
});

describe('AnimeLibrary episodes that are not downloaded', () => {
    const IDLE = makeAnime(
        [
            makeEpisode({ id: 1, number: '1' }),
            makeEpisode({ id: 2, number: '2', status: 'idle', filePath: null, sizeBytes: null }),
            makeEpisode({ id: 3, number: '3', status: 'idle', filePath: null, sizeBytes: null })
        ],
        { id: 10, title: 'Naruto' }
    );

    async function openSeries() {
        const user = userEvent.setup();
        useAnimeStore.setState({ library: [IDLE] });
        render(<AnimeLibrary />);
        await user.click(screen.getByRole('button', { name: 'OPEN SERIES: Naruto' }));
        await user.click(screen.getByRole('button', { name: /^SHOW EPISODES: / }));
        return { user, rows: screen.getAllByTestId('anime-episode') };
    }

    it('says they are not downloaded, which is not an error', async () => {
        const { rows } = await openSeries();
        expect(rows[1]?.querySelector('.history__meta')?.textContent).toBe('NOT DOWNLOADED');
        expect(rows[1]).not.toHaveClass('history__item--error');
        expect(rows[1]).not.toHaveClass('row--link');
        expect(within(rows[1] as HTMLElement).queryByRole('button', { name: /^PLAY/ })).not.toBeInTheDocument();
    });

    it('counts only the downloaded ones in the progress of the anime', async () => {
        const { user } = await openSeries();
        expect(within(screen.getByTestId('season-view')).getByText('1/3 DOWNLOADED')).toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'BACK' }));
        expect(within(screen.getByTestId('anime-season')).getByText('1/3 DOWNLOADED')).toBeInTheDocument();
    });

    it('has a DOWNLOAD button on each one, which queues that episode by its id', async () => {
        const { user } = await openSeries();
        await user.click(screen.getByRole('button', { name: 'DOWNLOAD: Naruto EP 3' }));
        expect(mock.api.retryAnimeJob).toHaveBeenCalledTimes(1);
        expect(mock.api.retryAnimeJob).toHaveBeenCalledWith(3);
    });

    it('has the button only on the ones that are not downloaded, and not RETRY or RESUME', async () => {
        await openSeries();
        expect(screen.queryByRole('button', { name: 'DOWNLOAD: Naruto EP 1' })).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'DOWNLOAD: Naruto EP 2' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /^RETRY: / })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /^RESUME: / })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /^MARK AS (UN)?WATCHED: Naruto EP 2$/ })).not.toBeInTheDocument();
    });

    it('has no button to remove one from the library', async () => {
        const { rows } = await openSeries();
        expect(within(rows[1] as HTMLElement).queryByRole('button', { name: /^REMOVE/ })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /^REMOVE: / })).not.toBeInTheDocument();
    });

});

describe('AnimeLibrary translating the subtitles of a season', () => {
    async function openSeason(library: ReturnType<typeof makeAnime>[]) {
        const user = userEvent.setup();
        useAnimeStore.setState({ library });
        render(<AnimeLibrary />);
        await user.click(screen.getByRole('button', { name: 'OPEN SERIES: Naruto' }));
        return user;
    }

    const DOWNLOADED = makeAnime([makeEpisode({ id: 1, number: '1' }), makeEpisode({ id: 2, number: '2' }), makeEpisode({ id: 3, number: '3', status: 'queued', filePath: null })], { id: 10, title: 'Naruto' });

    it('is only in the panel of the season, once its episodes are shown', async () => {
        const user = await openSeason([DOWNLOADED]);
        expect(screen.queryByRole('button', { name: 'TRANSLATE SUBTITLES: Naruto' })).not.toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'SHOW EPISODES: Naruto' }));
        const view = screen.getByTestId('season-view');
        expect(view.querySelector('.job__actions')).toContainElement(within(view).getByRole('button', { name: 'TRANSLATE SUBTITLES: Naruto' }));
        await user.click(screen.getByRole('button', { name: 'BACK' }));
        expect(screen.queryByRole('button', { name: 'TRANSLATE SUBTITLES: Naruto' })).not.toBeInTheDocument();
    });

    it('asks first, and then queues the downloaded episodes of that season in the language the main process says', async () => {
        mock.api.listTranslatableEpisodes.mockResolvedValue({ language: 'French', episodeIds: [1, 2] });
        const user = await openSeason([DOWNLOADED]);
        await user.click(screen.getByRole('button', { name: 'SHOW EPISODES: Naruto' }));
        await user.click(await screen.findByRole('button', { name: 'TRANSLATE SUBTITLES: Naruto' }));
        const dialog = screen.getByRole('dialog', { name: 'Translate the subtitles?' });
        expect(dialog).toHaveTextContent('Translate the subtitles of 2 episodes into French with your account? Each episode is a request to the provider, and the cost is yours.');
        expect(mock.api.translateAnimeSubtitles).not.toHaveBeenCalled();
        await user.click(within(dialog).getByRole('button', { name: 'CONFIRM' }));
        expect(mock.api.translateAnimeSubtitles).toHaveBeenCalledTimes(1);
        expect(mock.api.translateAnimeSubtitles).toHaveBeenCalledWith({ episodeIds: [1, 2], language: 'French' });
    });

    it('says there is nothing to translate in a season with no downloaded episode', async () => {
        const user = await openSeason([makeAnime([makeEpisode({ id: 3, number: '3', status: 'queued', filePath: null })], { id: 10, title: 'Naruto' })]);
        await user.click(screen.getByRole('button', { name: 'SHOW EPISODES: Naruto' }));
        expect(screen.getByText('This season has no downloaded episode to translate.')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'TRANSLATE SUBTITLES: Naruto' })).not.toBeInTheDocument();
    });
});

describe('AnimeLibrary creating the subtitles of a season', () => {
    async function openSeason(library: ReturnType<typeof makeAnime>[]) {
        const user = userEvent.setup();
        useAnimeStore.setState({ library });
        render(<AnimeLibrary />);
        await user.click(screen.getByRole('button', { name: 'OPEN SERIES: Naruto' }));
        await user.click(screen.getByRole('button', { name: 'SHOW EPISODES: Naruto' }));
        return user;
    }

    const DOWNLOADED = makeAnime([makeEpisode({ id: 1, number: '1' }), makeEpisode({ id: 2, number: '2' }), makeEpisode({ id: 3, number: '3', status: 'queued', filePath: null })], { id: 10, title: 'Naruto' });

    it('is in the actions of the season, right after the button that translates them, while an episode has no subtitle', async () => {
        mock.api.listGeneratableEpisodes.mockResolvedValue([2]);
        await openSeason([DOWNLOADED]);
        const view = screen.getByTestId('season-view');
        const create = await within(view).findByRole('button', { name: 'CREATE SUBTITLES: Naruto' });
        const translate = within(view).getByRole('button', { name: 'TRANSLATE SUBTITLES: Naruto' });
        expect(view.querySelector('.job__actions')).toContainElement(create);
        expect(translate.compareDocumentPosition(create) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(mock.api.listGeneratableEpisodes).toHaveBeenCalledWith([1, 2]);
    });

    it('is not there when every downloaded episode of the season has a subtitle', async () => {
        await openSeason([DOWNLOADED]);
        await vi.waitFor(() => {
            expect(mock.api.listGeneratableEpisodes).toHaveBeenCalledWith([1, 2]);
        });
        expect(screen.queryByRole('button', { name: 'CREATE SUBTITLES: Naruto' })).not.toBeInTheDocument();
    });

    it('queues the episodes without a subtitle with the languages chosen in its window', async () => {
        mock.api.listGeneratableEpisodes.mockResolvedValue([1, 2]);
        const user = await openSeason([DOWNLOADED]);
        await user.click(await screen.findByRole('button', { name: 'CREATE SUBTITLES: Naruto' }));
        const dialog = screen.getByRole('dialog', { name: 'Create the subtitles of the season' });
        await user.selectOptions(within(dialog).getByLabelText('Language of the audio'), 'English');
        await vi.waitFor(() => {
            expect(within(dialog).getByRole('button', { name: 'CONFIRM' })).toBeEnabled();
        });
        await user.click(within(dialog).getByRole('button', { name: 'CONFIRM' }));
        expect(mock.api.generateAnimeSubtitles).toHaveBeenCalledTimes(1);
        expect(mock.api.generateAnimeSubtitles).toHaveBeenCalledWith({ episodeIds: [1, 2], audioLanguage: 'English', language: 'English', proofread: true });
    });
});

describe('AnimeLibrary episodes that the check for new episodes put in the library', () => {
    const NOON = new Date(2026, 9, 7, 12, 0, 0).getTime();
    const DAY = 24 * 60 * 60 * 1000;

    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(NOON);
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    function idle(id: number, number: string, addedAt: number | null) {
        return makeEpisode({ id, number, status: 'idle', filePath: null, sizeBytes: null, addedAt });
    }

    const NARUTO = makeAnime([idle(1, '1', null), idle(2, '2', NOON - 1000)], { id: 10, title: 'Naruto' });

    it('says on the card of the anime that one episode is new, today', () => {
        useAnimeStore.setState({ library: [NARUTO] });
        render(<AnimeLibrary />);

        const card = screen.getByTestId('anime-card');
        expect(within(card).getByTestId('anime-new-episodes')).toHaveTextContent('NEW EPISODE');
        expect(within(card).getByTestId('anime-new-episodes')).toHaveClass('badge', 'badge--new');
    });

    it('says how many are new when there are several', () => {
        const frieren = makeAnime([idle(1, '1', NOON - 1000), idle(2, '2', NOON - 2000), idle(3, '3', null)], { id: 11, title: 'Frieren' });
        useAnimeStore.setState({ library: [frieren] });
        render(<AnimeLibrary />);

        expect(screen.getByTestId('anime-new-episodes')).toHaveTextContent('2 NEW EPISODES');
    });

    it('adds up the new episodes of all the seasons on the card of the series, and shows each season its own', async () => {
        const user = userEvent.setup();
        const first = makeAnime([idle(1, '1', NOON - 1000)], { id: 40, title: 'Frieren', series: 'Frieren', season: 1 });
        const second = makeAnime([idle(2, '1', NOON - 1000), idle(3, '2', NOON - 2000), idle(4, '3', null)], { id: 41, title: 'Frieren Season 2', series: 'Frieren', season: 2 });
        useAnimeStore.setState({ library: [first, second] });
        render(<AnimeLibrary />);

        expect(within(screen.getByTestId('anime-card')).getByTestId('anime-new-episodes')).toHaveTextContent('3 NEW EPISODES');
        await user.click(screen.getByRole('button', { name: 'OPEN SERIES: Frieren' }));

        const seasons = screen.getAllByTestId('anime-season');
        expect(within(seasons[0] as HTMLElement).getByTestId('anime-new-episodes')).toHaveTextContent('NEW EPISODE');
        expect(within(seasons[1] as HTMLElement).getByTestId('anime-new-episodes')).toHaveTextContent('2 NEW EPISODES');
    });

    it('says nothing when the episodes came with the library or arrived before today', () => {
        const old = makeAnime([idle(1, '1', null), idle(2, '2', NOON - DAY), idle(3, '3', NOON - 5 * DAY)], { id: 12, title: 'Bleach' });
        useAnimeStore.setState({ library: [old] });
        render(<AnimeLibrary />);

        expect(screen.queryByTestId('anime-new-episodes')).not.toBeInTheDocument();
    });

    it('marks the new episodes of a season with NEW, and only them', async () => {
        const user = userEvent.setup();
        useAnimeStore.setState({ library: [NARUTO] });
        render(<AnimeLibrary />);
        await user.click(screen.getByRole('button', { name: 'OPEN SERIES: Naruto' }));
        await user.click(screen.getByRole('button', { name: /^SHOW EPISODES: / }));

        const rows = screen.getAllByTestId('anime-episode');

        expect(rows).toHaveLength(2);
        expect(within(rows[0] as HTMLElement).queryByTestId('anime-episode-new')).not.toBeInTheDocument();
        expect(within(rows[1] as HTMLElement).getByTestId('anime-episode-new')).toHaveTextContent('NEW');
    });

    it('determines new episodes for series, seasons and episode rows in the configured time zone', async () => {
        const user = userEvent.setup();
        const now = Date.UTC(2026, 9, 7, 16, 0, 0);
        const arrived = Date.UTC(2026, 9, 7, 14, 30, 0);
        vi.setSystemTime(now);
        const series = makeAnime([idle(1, '1', arrived)], { id: 15, title: 'Frieren', series: 'Frieren', season: 1 });
        useAnimeStore.setState({ library: [series] });
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, timeZone: 'Asia/Tokyo' } });

        const { unmount } = render(<AnimeLibrary />);
        expect(screen.queryByTestId('anime-new-episodes')).not.toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'OPEN SERIES: Frieren' }));
        expect(screen.queryByTestId('anime-new-episodes')).not.toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: /^SHOW EPISODES: / }));
        expect(screen.queryByTestId('anime-episode-new')).not.toBeInTheDocument();
        unmount();

        useAnimeStore.setState({ library: [series], librarySeries: null, librarySeason: null });
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, timeZone: 'UTC' } });
        render(<AnimeLibrary />);
        expect(screen.getByTestId('anime-new-episodes')).toHaveTextContent('NEW EPISODE');
        await user.click(screen.getByRole('button', { name: 'OPEN SERIES: Frieren' }));
        expect(screen.getByTestId('anime-new-episodes')).toHaveTextContent('NEW EPISODE');
        await user.click(screen.getByRole('button', { name: /^SHOW EPISODES: / }));
        expect(screen.getByTestId('anime-episode-new')).toHaveTextContent('NEW');
    });
});

describe('AnimeLibrary the releases of an anime', () => {
    const ENDED = { status: 'finished', override: null, complete: true } as const;
    const GOING = { status: 'ongoing', override: null, complete: false } as const;
    const UNKNOWN = { status: null, override: null, complete: false } as const;

    function season(airing: { status: 'finished' | 'ongoing' | null; override: 'complete' | 'ongoing' | null; complete: boolean }) {
        return makeAnime([makeEpisode({ id: 1, number: '1' })], { id: 10, title: 'Naruto', series: 'Naruto', season: 1, airing });
    }

    async function openSeason(airing: Parameters<typeof season>[0]) {
        const user = userEvent.setup();
        useAnimeStore.setState({ library: [season(airing)] });
        render(<AnimeLibrary />);
        await user.click(screen.getByRole('button', { name: 'OPEN SERIES: Naruto' }));
        return user;
    }

    it('marks the season as complete on its card when its releases are over', async () => {
        await openSeason(ENDED);

        const badge = within(screen.getByTestId('anime-season')).getByTestId('anime-complete');
        expect(badge).toHaveTextContent('COMPLETE');
        expect(badge).toHaveClass('badge', 'badge--done');
        expect(badge).toHaveAttribute('title', 'The releases are over: it is not looked at for new episodes.');
    });

    it.each([
        ['AniList says it is going on', GOING],
        ['AniList has nothing sure about it', UNKNOWN]
    ])('marks nothing when %s', async (_label, airing) => {
        await openSeason(airing);

        expect(screen.queryByTestId('anime-complete')).not.toBeInTheDocument();
    });

    it('marks the season as complete when the user says so, whatever AniList says', async () => {
        await openSeason({ status: 'ongoing', override: 'complete', complete: true });

        expect(screen.getByTestId('anime-complete')).toBeInTheDocument();
    });

    it('does not mark the season when the user says it is going on, whatever AniList says', async () => {
        await openSeason({ status: 'finished', override: 'ongoing', complete: false });

        expect(screen.queryByTestId('anime-complete')).not.toBeInTheDocument();
    });

    it.each([
        ['AniList says it ended', ENDED, 'AUTOMATIC · AniList says it ended'],
        ['AniList says it is not over', GOING, 'AUTOMATIC · AniList says it is not over'],
        ['AniList has nothing sure about it', UNKNOWN, 'AUTOMATIC · AniList has nothing sure about it']
    ])('offers the releases on the screen of the season, following AniList: %s', async (_label, airing, automatic) => {
        const user = await openSeason(airing);
        await user.click(screen.getByRole('button', { name: /^SHOW EPISODES: / }));

        const select = screen.getByRole('combobox', { name: 'Releases' });
        expect(select).toHaveValue('auto');
        expect(
            within(select)
                .getAllByRole('option')
                .map((option) => {
                    return option.textContent;
                })
        ).toEqual([automatic, 'COMPLETE · no more episodes', 'ONGOING · still has episodes to come']);
        expect(screen.getByText('An anime that is complete is not looked at for new episodes. By default this follows AniList; choose another option if it is wrong.')).toBeInTheDocument();
    });

    it('shows what the user chose', async () => {
        const user = await openSeason({ status: 'finished', override: 'ongoing', complete: false });
        await user.click(screen.getByRole('button', { name: /^SHOW EPISODES: / }));

        expect(screen.getByRole('combobox', { name: 'Releases' })).toHaveValue('ongoing');
    });

    it.each([
        ['complete', 'complete'],
        ['ongoing', 'ongoing'],
        ['auto', null]
    ] as const)('says %s to the main process when it is chosen', async (choice, expected) => {
        const user = await openSeason(choice === 'auto' ? { status: 'finished', override: 'ongoing', complete: false } : UNKNOWN);
        await user.click(screen.getByRole('button', { name: /^SHOW EPISODES: / }));

        await user.selectOptions(screen.getByRole('combobox', { name: 'Releases' }), choice);

        expect(mock.api.setAnimeAiring).toHaveBeenCalledTimes(1);
        expect(mock.api.setAnimeAiring).toHaveBeenCalledWith(10, expected);
    });

    it('reads the library again after the choice, so the season shows it', async () => {
        const user = await openSeason(UNKNOWN);
        mock.api.listAnimeLibrary.mockResolvedValue([season({ status: null, override: 'complete', complete: true })]);
        await user.click(screen.getByRole('button', { name: /^SHOW EPISODES: / }));

        await user.selectOptions(screen.getByRole('combobox', { name: 'Releases' }), 'complete');

        await vi.waitFor(() => {
            expect(screen.getByRole('combobox', { name: 'Releases' })).toHaveValue('complete');
        });
    });
});

const RECENT_EVERYWHERE = { all: 'recent', news: 'recent', complete: 'recent', ongoing: 'recent' } as const;

describe('AnimeLibrary: the highlights, the filters and the order', () => {
    const DAY = 24 * 60 * 60 * 1000;
    const SOLO = makeAnime([makeEpisode({ id: 1, number: '1', addedAt: Date.now() - DAY })], { id: 1, title: 'Solo', createdAt: 5 });
    const SEASON_ONE = makeAnime([makeEpisode({ id: 2, animeId: 2 })], { id: 2, title: 'Saga', series: 'Saga', season: 1, createdAt: 9 });
    const SEASON_TWO = makeAnime([makeEpisode({ id: 3, animeId: 3 })], { id: 3, title: 'Saga 2', series: 'Saga', season: 2, createdAt: 1 });
    const OLD = makeAnime([makeEpisode({ id: 4, animeId: 4, addedAt: Date.now() - 30 * DAY })], { id: 4, title: 'Alpha Old', createdAt: 2 });

    beforeEach(() => {
        useAnimeStore.setState({ library: [SOLO, SEASON_ONE, SEASON_TWO, OLD], librarySeries: null, history: [] });
    });

    function cardNames(): string[] {
        return screen.getAllByTestId('anime-card').map((card) => {
            return card.getAttribute('aria-label') ?? '';
        });
    }

    it('shows the highlights over the grid: the series with news of the last seven days', () => {
        render(<AnimeLibrary />);
        const highlights = screen.getByRole('region', { name: 'Highlights of the library' });
        expect(within(highlights).getByRole('heading', { level: 2 })).toHaveTextContent('Solo');
        expect(within(highlights).getByText('1 new episode')).toBeInTheDocument();
    });

    it('shows the titles added last first, and by name when asked', async () => {
        render(<AnimeLibrary />);
        expect(cardNames()).toEqual(['Saga', 'Solo', 'Alpha Old']);
        await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Sort by' }), 'az');
        expect(cardNames()).toEqual(['Alpha Old', 'Saga', 'Solo']);
    });

    it('shows first the title whose episode arrived last when asked, then the ones with no arrival as the ones added last', async () => {
        render(<AnimeLibrary />);
        await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Sort by' }), 'arrival');
        expect(screen.getByRole('combobox', { name: 'Sort by' })).toHaveValue('arrival');
        expect(screen.getByRole('option', { name: 'Last episode added' })).toHaveProperty('selected', true);
        expect(cardNames()).toEqual(['Solo', 'Alpha Old', 'Saga']);
        expect(useSortPrefsStore.getState().library.anime).toEqual({ ...RECENT_EVERYWHERE, all: 'arrival' });
    });

    it('shows the titles by name from Z when asked', async () => {
        render(<AnimeLibrary />);
        await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Sort by' }), 'za');
        expect(cardNames()).toEqual(['Solo', 'Saga', 'Alpha Old']);
    });

    it('keeps the order chosen, for the next time the library opens and for the next time the app opens', async () => {
        const { unmount } = render(<AnimeLibrary />);
        await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Sort by' }), 'za');
        expect(useSortPrefsStore.getState().library).toEqual({ anime: { ...RECENT_EVERYWHERE, all: 'za' }, manga: {} });
        expect(JSON.parse(window.localStorage.getItem(SORT_PREFS_STORAGE_KEY) ?? 'null')).toEqual({
            library: { anime: { ...RECENT_EVERYWHERE, all: 'za' }, manga: {} },
            list: { chapters: {}, episodes: {} }
        });
        unmount();
        render(<AnimeLibrary />);
        expect(screen.getByRole('combobox', { name: 'Sort by' })).toHaveValue('za');
        expect(cardNames()).toEqual(['Solo', 'Saga', 'Alpha Old']);
    });

    it('starts with the order kept', () => {
        useSortPrefsStore.setState({ library: { anime: { ...RECENT_EVERYWHERE, all: 'az' }, manga: {} } });
        render(<AnimeLibrary />);
        expect(screen.getByRole('combobox', { name: 'Sort by' })).toHaveValue('az');
        expect(cardNames()).toEqual(['Alpha Old', 'Saga', 'Solo']);
    });

    it('keeps the order of each filter on its own: choosing a filter shows the order it was left with', async () => {
        render(<AnimeLibrary />);
        const order = (): HTMLElement => {
            return screen.getByRole('combobox', { name: 'Sort by' });
        };
        await userEvent.selectOptions(order(), 'za');
        await userEvent.click(screen.getByRole('button', { name: 'NEW (1)' }));
        expect(order()).toHaveValue('recent');
        await userEvent.selectOptions(order(), 'last');
        expect(useSortPrefsStore.getState().library.anime).toEqual({ ...RECENT_EVERYWHERE, all: 'za', news: 'last' });
        await userEvent.click(screen.getByRole('button', { name: 'ALL (3)' }));
        expect(order()).toHaveValue('za');
        expect(cardNames()).toEqual(['Solo', 'Saga', 'Alpha Old']);
        await userEvent.click(screen.getByRole('button', { name: 'NEW (1)' }));
        expect(order()).toHaveValue('last');
    });

    it('does not change the order of the filters of the manga library', async () => {
        render(<AnimeLibrary />);
        await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Sort by' }), 'az');
        expect(useSortPrefsStore.getState().library.manga).toEqual({});
    });

    it('shows the titles watched last first, then the ones never watched as the ones added last', async () => {
        useAnimeStore.setState({ history: [makeAnimeHistory({ title: 'Alpha Old', openedAt: 50, watchedAt: 50 }), makeAnimeHistory({ title: 'Saga 2', openedAt: 20, watchedAt: 20 })] });
        render(<AnimeLibrary />);
        await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Sort by' }), 'last');
        expect(cardNames()).toEqual(['Alpha Old', 'Saga', 'Solo']);
    });

    it('does not put in front of the ones watched the titles that were only opened or added, however recently', async () => {
        useAnimeStore.setState({
            history: [
                makeAnimeHistory({ id: 1, title: 'Solo', episode: null, openedAt: 900, watchedAt: null }),
                makeAnimeHistory({ id: 2, title: 'Saga 2', episode: null, openedAt: 800, watchedAt: null }),
                makeAnimeHistory({ id: 3, title: 'Alpha Old', episode: '4', openedAt: 700, watchedAt: 30 }),
                makeAnimeHistory({ id: 4, title: 'Saga', episode: '2', openedAt: 100, watchedAt: 60 })
            ]
        });
        render(<AnimeLibrary />);
        await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Sort by' }), 'last');
        expect(cardNames()).toEqual(['Saga', 'Alpha Old', 'Solo']);
    });

    it('goes by the moment an episode was watched, not by the last time the anime was opened', async () => {
        useAnimeStore.setState({
            history: [
                makeAnimeHistory({ id: 1, title: 'Alpha Old', episode: '4', openedAt: 900, watchedAt: 10 }),
                makeAnimeHistory({ id: 2, title: 'Solo', episode: '1', openedAt: 100, watchedAt: 100 })
            ]
        });
        render(<AnimeLibrary />);
        await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Sort by' }), 'last');
        expect(cardNames()).toEqual(['Solo', 'Alpha Old', 'Saga']);
    });

    it('keeps only the titles with something new in the last seven days with NEW, and all of them again with ALL', async () => {
        render(<AnimeLibrary />);
        expect(screen.getByRole('button', { name: 'ALL (3)' })).toHaveAttribute('aria-pressed', 'true');
        await userEvent.click(screen.getByRole('button', { name: 'NEW (1)' }));
        expect(cardNames()).toEqual(['Solo']);
        expect(screen.getByText('1 ANIMES')).toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: 'ALL (3)' }));
        expect(cardNames()).toEqual(['Saga', 'Solo', 'Alpha Old']);
    });

    it('says when nothing is new in the last seven days', async () => {
        useAnimeStore.setState({ library: [SEASON_ONE, OLD] });
        render(<AnimeLibrary />);
        await userEvent.click(screen.getByRole('button', { name: 'NEW (0)' }));
        expect(screen.getByText('Nothing new in the last 7 days.')).toHaveClass('empty');
        expect(screen.queryAllByTestId('anime-card')).toEqual([]);
    });

    describe('the chips COMPLETE and ONGOING', () => {
        const FINISHED = { status: 'finished', override: null, complete: true } as const;
        const RELEASING = { status: 'ongoing', override: null, complete: false } as const;
        const UNKNOWN = { status: null, override: null, complete: false } as const;
        const SET_COMPLETE = { status: 'ongoing', override: 'complete', complete: true } as const;
        const SET_ONGOING = { status: 'finished', override: 'ongoing', complete: false } as const;

        const solo = (airing: AnimeAiring) => {
            return makeAnime([makeEpisode({ id: 1, number: '1', addedAt: Date.now() - DAY })], { id: 1, title: 'Solo', createdAt: 5, airing });
        };
        const saga = (first: AnimeAiring, second: AnimeAiring) => {
            return [
                makeAnime([makeEpisode({ id: 2, animeId: 2 })], { id: 2, title: 'Saga', series: 'Saga', season: 1, createdAt: 9, airing: first }),
                makeAnime([makeEpisode({ id: 3, animeId: 3 })], { id: 3, title: 'Saga 2', series: 'Saga', season: 2, createdAt: 1, airing: second })
            ];
        };
        const old = (airing: AnimeAiring) => {
            return makeAnime([makeEpisode({ id: 4, animeId: 4, addedAt: Date.now() - 30 * DAY })], { id: 4, title: 'Alpha Old', createdAt: 2, airing });
        };

        it('has the chips ONGOING and COMPLETE, in this order, next to ALL and NEW, with how many titles each keeps and what it stands for', () => {
            useAnimeStore.setState({ library: [solo(FINISHED), ...saga(FINISHED, RELEASING), old(UNKNOWN)] });
            render(<AnimeLibrary />);

            const chips = screen.getByRole('group', { name: 'Show' });
            expect(
                within(chips)
                    .getAllByRole('button')
                    .map((chip) => {
                        return chip.textContent;
                    })
            ).toEqual(['ALL (3)', 'NEW (1)', 'ONGOING (2)', 'COMPLETE (1)']);
            expect(within(chips).getByRole('button', { name: 'COMPLETE (1)' })).toHaveAttribute('title', 'With every season over: AniList says it ended, or you set it as complete');
            expect(within(chips).getByRole('button', { name: 'ONGOING (2)' })).toHaveAttribute('title', 'Still coming out, or AniList does not know yet');
            expect(within(chips).getByRole('button', { name: 'COMPLETE (1)' })).toHaveAttribute('aria-pressed', 'false');
            expect(within(chips).getByRole('button', { name: 'ONGOING (2)' })).toHaveAttribute('aria-pressed', 'false');
        });

        it('keeps only the titles whose releases are over with COMPLETE', async () => {
            useAnimeStore.setState({ library: [solo(FINISHED), ...saga(FINISHED, RELEASING), old(UNKNOWN)] });
            render(<AnimeLibrary />);

            await userEvent.click(screen.getByRole('button', { name: 'COMPLETE (1)' }));

            expect(screen.getByRole('button', { name: 'COMPLETE (1)' })).toHaveAttribute('aria-pressed', 'true');
            expect(screen.getByRole('button', { name: 'ALL (3)' })).toHaveAttribute('aria-pressed', 'false');
            expect(cardNames()).toEqual(['Solo']);
            expect(screen.getByText('1 ANIMES')).toBeInTheDocument();
        });

        it('keeps the ones still coming out and the ones AniList knows nothing about with ONGOING', async () => {
            useAnimeStore.setState({ library: [solo(FINISHED), ...saga(FINISHED, RELEASING), old(UNKNOWN)] });
            render(<AnimeLibrary />);

            await userEvent.click(screen.getByRole('button', { name: 'ONGOING (2)' }));

            expect(screen.getByRole('button', { name: 'ONGOING (2)' })).toHaveAttribute('aria-pressed', 'true');
            expect(cardNames()).toEqual(['Saga', 'Alpha Old']);
            expect(screen.getByText('2 ANIMES')).toBeInTheDocument();

            await userEvent.click(screen.getByRole('button', { name: 'ALL (3)' }));
            expect(cardNames()).toEqual(['Saga', 'Solo', 'Alpha Old']);
        });

        it('counts a series as complete only when every one of its seasons is', async () => {
            useAnimeStore.setState({ library: [solo(UNKNOWN), ...saga(FINISHED, FINISHED), old(UNKNOWN)] });
            render(<AnimeLibrary />);

            await userEvent.click(screen.getByRole('button', { name: 'COMPLETE (1)' }));
            expect(cardNames()).toEqual(['Saga']);

            await userEvent.click(screen.getByRole('button', { name: 'ONGOING (2)' }));
            expect(cardNames()).toEqual(['Solo', 'Alpha Old']);
        });

        it('puts a series with one season still coming out, or without an answer, with the ongoing ones', async () => {
            useAnimeStore.setState({ library: saga(FINISHED, UNKNOWN) });
            render(<AnimeLibrary />);

            expect(screen.getByRole('button', { name: 'COMPLETE (0)' })).toBeInTheDocument();
            await userEvent.click(screen.getByRole('button', { name: 'ONGOING (1)' }));
            expect(cardNames()).toEqual(['Saga']);
        });

        it('follows what the user said about the releases over what AniList says', async () => {
            useAnimeStore.setState({ library: [solo(SET_COMPLETE), ...saga(SET_ONGOING, FINISHED), old(SET_ONGOING)] });
            render(<AnimeLibrary />);

            await userEvent.click(screen.getByRole('button', { name: 'COMPLETE (1)' }));
            expect(cardNames()).toEqual(['Solo']);

            await userEvent.click(screen.getByRole('button', { name: 'ONGOING (2)' }));
            expect(cardNames()).toEqual(['Saga', 'Alpha Old']);
        });

        it('counts only the titles the search found', async () => {
            useAnimeStore.setState({ library: [solo(FINISHED), ...saga(FINISHED, RELEASING), old(UNKNOWN)] });
            render(<AnimeLibrary />);

            await userEvent.type(screen.getByLabelText('Search the library'), 'sol');

            expect(screen.getByRole('button', { name: 'ALL (1)' })).toBeInTheDocument();
            expect(screen.getByRole('button', { name: 'COMPLETE (1)' })).toBeInTheDocument();
            expect(screen.getByRole('button', { name: 'ONGOING (0)' })).toBeInTheDocument();
        });

        it('says there is no complete anime when none is', async () => {
            useAnimeStore.setState({ library: [solo(RELEASING), old(UNKNOWN)] });
            render(<AnimeLibrary />);

            await userEvent.click(screen.getByRole('button', { name: 'COMPLETE (0)' }));

            expect(screen.getByText('Nothing complete in the library.')).toHaveClass('empty');
            expect(screen.queryAllByTestId('anime-card')).toEqual([]);
        });

        it('says there is no ongoing anime when all of them are complete', async () => {
            useAnimeStore.setState({ library: [solo(FINISHED), old(SET_COMPLETE)] });
            render(<AnimeLibrary />);

            await userEvent.click(screen.getByRole('button', { name: 'ONGOING (0)' }));

            expect(screen.getByText('Nothing ongoing in the library.')).toHaveClass('empty');
            expect(screen.queryAllByTestId('anime-card')).toEqual([]);
        });
    });

    it('hides the highlights while a search is typed, and keeps the filters', async () => {
        render(<AnimeLibrary />);
        await userEvent.type(screen.getByLabelText('Search the library'), 'sol');
        expect(screen.queryByRole('region', { name: 'Highlights of the library' })).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'ALL (1)' })).toBeInTheDocument();
        expect(cardNames()).toEqual(['Solo']);
    });

    it('shows no cover in the hero of a series and the cover big on the screen of a season', async () => {
        useAnimeStore.setState({ covers: { saga: { status: 'found', url: 'https://img/saga.jpg' } }, librarySeries: 'series-saga' });
        const { container } = render(<AnimeLibrary />);
        const view = screen.getByTestId('series-view');
        expect(view).toHaveClass('job', 'series', 'detail', 'series--overview');
        expect(view.querySelector(':scope > .detail__art')).toBeNull();
        await userEvent.click(within(container).getAllByRole('button', { name: /^SHOW EPISODES/ })[0] as HTMLElement);
        const seasonView = screen.getByTestId('season-view');
        expect(seasonView.querySelector('.series.detail > .detail__art img.cover')).toHaveAttribute('src', 'https://img/saga.jpg');
        expect(seasonView.querySelector('.series.detail')).not.toHaveClass('series--overview');
        expect(document.querySelector('.backdrop')).toBeNull();
    });
});

describe('AnimeLibrary with long lists', () => {
    let observers: ObservedEnd[] = [];

    beforeEach(() => {
        observers = stubIntersectionObserver();
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    function numbered(count: number, text: string): string[] {
        return Array.from({ length: count }, (_unused, index) => {
            return `${text} ${String(index + 1).padStart(2, '0')}`;
        });
    }

    it('draws the first 60 anime of a big library, and the others when the end of the grid comes into view', () => {
        useAnimeStore.setState({
            library: numbered(70, 'Anime').map((title, index) => {
                return makeAnime([], { id: 100 + index, title });
            })
        });
        render(<AnimeLibrary />);
        const cards = (): number => {
            return screen.getAllByTestId('anime-card').length;
        };
        expect(cards()).toBe(60);
        expect(screen.getByTestId('list-more').tagName).toBe('DIV');
        seeEnd(observers);
        expect(cards()).toBe(70);
        expect(screen.queryByTestId('list-more')).not.toBeInTheDocument();
    });

    it('draws the first 60 episodes of an anime, and the others when the end of the list comes into view', async () => {
        const user = userEvent.setup();
        const episodes = Array.from({ length: 70 }, (_unused, index) => {
            return makeEpisode({ id: 1000 + index, number: String(index + 1) });
        });
        useAnimeStore.setState({ library: [makeAnime(episodes, { id: 50, title: 'One Piece' })] });
        render(<AnimeLibrary />);
        await user.click(screen.getByRole('button', { name: 'OPEN SERIES: One Piece' }));
        await user.click(screen.getByRole('button', { name: /^SHOW EPISODES: / }));
        expect(screen.getAllByTestId('anime-episode')).toHaveLength(60);
        expect(screen.getByTestId('list-more').tagName).toBe('LI');
        seeEnd(observers);
        expect(screen.getAllByTestId('anime-episode')).toHaveLength(70);
        expect(screen.queryByTestId('list-more')).not.toBeInTheDocument();
    });
});
