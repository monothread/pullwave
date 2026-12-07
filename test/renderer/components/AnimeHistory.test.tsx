// @vitest-environment jsdom
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AnimeHistoryEntry } from '@shared/anime';
import { DEFAULT_SETTINGS } from '@shared/constants';
import { makeAnime } from '../../helpers/animeFixtures';
import { AnimeHistory } from '@renderer/components/AnimeHistory';
import { INITIAL_SEARCH, useAnimeStore } from '@renderer/store/animeStore';
import { useAppStore } from '@renderer/store/appStore';
import { answerDialog, confirmDialog } from '../../helpers/confirmDialog';
import { installMockApi, type MockApiHandle } from '../../helpers/mockApi';

const initialApp = useAppStore.getState();
const initialAnime = useAnimeStore.getState();
let mock: MockApiHandle;

const OPENED: AnimeHistoryEntry = { id: 1, title: 'Naruto', query: 'naruto', searchIndex: 2, episode: null, openedAt: 1700000000000, watchedAt: null };
const WATCHED: AnimeHistoryEntry = { id: 2, title: 'Bleach', query: 'bleach', searchIndex: 4, episode: '12', openedAt: 1700000001000, watchedAt: 1700000001000 };

beforeEach(() => {
    mock = installMockApi();
    useAppStore.setState({ ...initialApp, settings: DEFAULT_SETTINGS });
    useAnimeStore.setState({ ...initialAnime, view: 'history', returnView: 'history', history: [], library: [], search: INITIAL_SEARCH, selection: null });
});

describe('AnimeHistory', () => {
    it('shows an empty state and nothing else', () => {
        render(<AnimeHistory />);
        expect(screen.getByText('// NOTHING OPENED YET. SEARCH AN ANIME OR PLAY AN EPISODE.')).toBeInTheDocument();
        expect(screen.queryByRole('region', { name: 'Anime history' })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'CLEAR HISTORY' })).not.toBeInTheDocument();
    });

    it('lists the anime in the order of the store with the count, the audio, the last episode and the time', () => {
        useAnimeStore.setState({ history: [WATCHED, OPENED] });
        render(<AnimeHistory />);

        expect(screen.getByRole('region', { name: 'Anime history' })).toBeInTheDocument();
        expect(screen.getByText('HISTORY [2]')).toBeInTheDocument();
        const items = screen.getAllByRole('listitem');
        expect(items).toHaveLength(2);
        expect(within(items[0] as HTMLElement).getByRole('button', { name: 'OPEN: Bleach' })).toHaveAttribute('title', 'Bleach');
        expect(within(items[0] as HTMLElement).getByText(/^EP 12 · /)).toBeInTheDocument();
        expect(within(items[0] as HTMLElement).queryByText(/SUB|DUB/)).not.toBeInTheDocument();
        expect(within(items[0] as HTMLElement).getByText(new RegExp(new Date(WATCHED.openedAt).toLocaleString('en').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))).toBeInTheDocument();
        expect(within(items[1] as HTMLElement).getByText('Naruto')).toBeInTheDocument();
        expect(within(items[1] as HTMLElement).getByText(new RegExp(`^${new Date(OPENED.openedAt).toLocaleString('en').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`))).toBeInTheDocument();
        expect(within(items[1] as HTMLElement).queryByText(/EP /)).not.toBeInTheDocument();
    });

    it('opens an entry in the search with its episodes', async () => {
        const user = userEvent.setup();
        mock.api.listAnimeEpisodes.mockResolvedValue({ ok: true, episodes: ['1', '2'] });
        useAnimeStore.setState({ history: [WATCHED, OPENED] });
        render(<AnimeHistory />);

        await user.click(screen.getByRole('button', { name: 'OPEN: Naruto' }));
        expect(mock.api.listAnimeEpisodes).toHaveBeenCalledWith('naruto', 2, undefined);
        expect(useAnimeStore.getState()).toMatchObject({
            view: 'search',
            selection: { result: { index: 2, title: 'Naruto' }, query: 'naruto', status: 'ready', episodes: ['1', '2'] }
        });
    });

    it('opens an entry that is in the library on its series, and not in the search', async () => {
        const user = userEvent.setup();
        mock.api.listAnimeLibrary.mockResolvedValue([makeAnime([], { id: 7, title: 'Naruto' })]);
        useAnimeStore.setState({ history: [WATCHED, OPENED], library: [makeAnime([], { id: 7, title: 'Naruto' })] });
        render(<AnimeHistory />);

        await user.click(screen.getByRole('button', { name: 'OPEN: Naruto' }));
        expect(mock.api.listAnimeEpisodes).not.toHaveBeenCalled();
        expect(useAnimeStore.getState()).toMatchObject({ view: 'library', returnView: 'library', selection: null, libraryFocus: 7, librarySeries: 'anime-7' });
    });

    it('opens an entry that is not in the library in the search, when the library has other anime', async () => {
        const user = userEvent.setup();
        mock.api.listAnimeEpisodes.mockResolvedValue({ ok: true, episodes: ['1'] });
        useAnimeStore.setState({ history: [OPENED], library: [makeAnime([], { id: 7, title: 'Bleach' })] });
        render(<AnimeHistory />);

        await user.click(screen.getByRole('button', { name: 'OPEN: Naruto' }));
        expect(mock.api.listAnimeEpisodes).toHaveBeenCalledWith('naruto', 2, undefined);
        expect(useAnimeStore.getState()).toMatchObject({ view: 'search', librarySeries: null });
    });

    it('removes one entry', async () => {
        const user = userEvent.setup();
        mock.api.listAnimeHistory.mockResolvedValue([OPENED]);
        useAnimeStore.setState({ history: [WATCHED, OPENED] });
        render(<AnimeHistory />);

        await user.click(screen.getByRole('button', { name: 'REMOVE FROM HISTORY: Bleach' }));
        expect(mock.api.removeAnimeHistory).not.toHaveBeenCalled();
        expect(within(confirmDialog('Remove "Bleach" from the history?')).getByText('Only the entry goes. Nothing is deleted from the disk.')).toBeInTheDocument();
        await answerDialog(user, 'Remove "Bleach" from the history?', 'REMOVE');
        expect(mock.api.removeAnimeHistory).toHaveBeenCalledWith(2);
        expect(useAnimeStore.getState().history).toEqual([OPENED]);
        expect(screen.queryByText('Bleach')).not.toBeInTheDocument();
    });

    it('clears the history and shows the empty state', async () => {
        const user = userEvent.setup();
        useAnimeStore.setState({ history: [WATCHED, OPENED] });
        render(<AnimeHistory />);

        await user.click(screen.getByRole('button', { name: 'CLEAR HISTORY' }));
        expect(mock.api.clearAnimeHistory).not.toHaveBeenCalled();
        expect(within(confirmDialog('Clear the history?')).getByText('Only the list goes. Downloaded files stay on the disk.')).toBeInTheDocument();
        await answerDialog(user, 'Clear the history?', 'CLEAR HISTORY');
        expect(mock.api.clearAnimeHistory).toHaveBeenCalledTimes(1);
        expect(useAnimeStore.getState().history).toEqual([]);
        expect(screen.getByText('// NOTHING OPENED YET. SEARCH AN ANIME OR PLAY AN EPISODE.')).toBeInTheDocument();
    });

    it('keeps the history and the entry when the user keeps them, presses Esc or clicks outside the window', async () => {
        const user = userEvent.setup();
        useAnimeStore.setState({ history: [WATCHED, OPENED] });
        render(<AnimeHistory />);

        await user.click(screen.getByRole('button', { name: 'CLEAR HISTORY' }));
        await answerDialog(user, 'Clear the history?', 'KEEP');
        await user.click(screen.getByRole('button', { name: 'REMOVE FROM HISTORY: Bleach' }));
        await user.keyboard('{Escape}');
        await user.click(screen.getByRole('button', { name: 'CLEAR HISTORY' }));
        fireEvent.mouseDown(document.querySelector('.modal-backdrop') as HTMLElement);
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(mock.api.clearAnimeHistory).not.toHaveBeenCalled();
        expect(mock.api.removeAnimeHistory).not.toHaveBeenCalled();
        expect(useAnimeStore.getState().history).toEqual([WATCHED, OPENED]);
    });
});

describe('AnimeHistory cards with a cover', () => {
    it('lists the anime as cards of a grid, each with a cover and the title as the button that opens it', () => {
        useAnimeStore.setState({ history: [WATCHED, OPENED] });
        render(<AnimeHistory />);

        expect(screen.getByRole('list')).toHaveClass('cover-grid');
        screen.getAllByRole('listitem').forEach((card) => {
            expect(card).toHaveClass('job', 'job--done', 'series', 'cover-card', 'row--link');
            expect(card.firstElementChild).toHaveClass('cover');
            expect(card.querySelector('.series__title .row-link')).not.toBeNull();
        });
    });

    it('has no OPEN button of its own: the card opens by a click on its title, which is stretched over it', () => {
        useAnimeStore.setState({ history: [WATCHED, OPENED] });
        render(<AnimeHistory />);

        expect(screen.queryByText('OPEN', { selector: 'button' })).not.toBeInTheDocument();
        expect(screen.getAllByRole('button', { name: /^OPEN: / })).toHaveLength(2);
        screen.getAllByRole('listitem').forEach((card) => {
            expect(within(card).getAllByRole('button')).toHaveLength(2);
        });
    });

    it('puts what was watched under the title and the button that removes in the actions at the bottom of the card, like the library card', () => {
        useAnimeStore.setState({ history: [WATCHED] });
        render(<AnimeHistory />);

        const [card] = screen.getAllByRole('listitem');
        const body = (card as HTMLElement).querySelector('.cover-card__body') as HTMLElement;
        const head = body.querySelector('.job__head') as HTMLElement;
        const footer = body.querySelector('.cover-card__footer') as HTMLElement;
        expect(body.children).toHaveLength(2);
        expect(body.firstElementChild).toBe(head);
        expect(body.lastElementChild).toBe(footer);
        expect(head.children).toHaveLength(2);
        expect(head.firstElementChild).toHaveClass('series__title');
        expect(head.lastElementChild).toHaveClass('history__meta');
        expect(head.lastElementChild).toHaveTextContent(/^EP 12 · /);
        expect(footer.children).toHaveLength(1);
        expect(footer.firstElementChild).toHaveClass('job__actions', 'library__footer');
        expect(footer.querySelector('.job__badges')).toBeNull();
        expect(within(footer).getByRole('button', { name: 'REMOVE FROM HISTORY: Bleach' })).toBeInTheDocument();
    });

    it('opens an entry by its title, wherever the card is clicked, and removing does not open it', async () => {
        const user = userEvent.setup();
        mock.api.listAnimeEpisodes.mockResolvedValue({ ok: true, episodes: ['1'] });
        useAnimeStore.setState({ history: [OPENED] });
        render(<AnimeHistory />);

        await user.click(screen.getByRole('button', { name: 'REMOVE FROM HISTORY: Naruto' }));
        await answerDialog(user, 'Remove "Naruto" from the history?', 'REMOVE');

        expect(mock.api.removeAnimeHistory).toHaveBeenCalledWith(1);
        expect(mock.api.listAnimeEpisodes).not.toHaveBeenCalled();
    });

    it('looks the cover of each anime up by its title', async () => {
        useAnimeStore.setState({ history: [WATCHED, OPENED] });
        render(<AnimeHistory />);

        await vi.waitFor(() => {
            expect(mock.api.findAnimeCover.mock.calls.map((call) => {
                return call[0];
            }).sort()).toEqual(['Bleach', 'Naruto']);
        });
    });

    it('formats opened timestamps in the configured time zone', () => {
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, language: 'en', timeZone: 'Asia/Tokyo' } });
        useAnimeStore.setState({ history: [WATCHED] });
        render(<AnimeHistory />);

        expect(screen.getByText(`EP 12 · ${new Date(WATCHED.openedAt).toLocaleString('en', { timeZone: 'Asia/Tokyo' })}`)).toBeInTheDocument();
    });
});
