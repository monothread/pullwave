// @vitest-environment jsdom
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEFAULT_SETTINGS } from '@shared/constants';
import { MangaMigrateSource } from '@renderer/components/MangaMigrateSource';
import { useAppStore } from '@renderer/store/appStore';
import { useMangaStore } from '@renderer/store/mangaStore';
import { makeChapter, makeChapterRecord, makeDetails, makeLibraryManga, makeSource, makeSummary } from '../../helpers/mangaFixtures';
import { installMockApi, type MockApiHandle } from '../../helpers/mockApi';
import { seeEnd, stubIntersectionObserver, type ObservedEnd } from '../../helpers/intersectionObserver';
import { expectNotFound } from '../../helpers/notFound';

let mock: MockApiHandle;
const initialApp = useAppStore.getState();
const initialManga = useMangaStore.getState();

const MANGA = makeLibraryManga(
    [
        makeChapterRecord({ id: 1, remoteId: 101, number: 1, name: 'One', status: 'done' }),
        makeChapterRecord({ id: 2, remoteId: 102, number: 2, name: 'Two', status: 'idle' }),
        makeChapterRecord({ id: 3, remoteId: 103, number: 3, name: 'Three', status: 'done' })
    ],
    { id: 9, sourceId: '123', remoteId: 7, title: 'One Piece' }
);
const SOURCES = [
    makeSource({ id: '123', name: 'Current Dex', lang: 'en' }),
    makeSource({ id: '200', name: 'Other Dex', lang: 'en' }),
    makeSource({ id: '300', name: 'Third Scans', lang: 'pt' }),
    makeSource({ id: '400', name: 'Adult Site', lang: 'en', contentWarning: 'NSFW' })
];

function chapters(...numbers: number[]) {
    return numbers.map((number) => {
        return makeChapter({ remoteId: 700 + number, number, name: `Chapter ${number}`, sourceOrder: number });
    });
}

function renderPanel(onClose = vi.fn()) {
    render(<MangaMigrateSource manga={MANGA} onClose={onClose} />);
    return onClose;
}

beforeEach(() => {
    mock = installMockApi();
    useAppStore.setState({ ...initialApp, settings: { ...DEFAULT_SETTINGS, mangaLanguage: 'all-languages' } });
    useMangaStore.setState({ ...initialManga, library: [MANGA], browse: { ...initialManga.browse, sources: SOURCES, sourcesStatus: 'ready' } });
    mock.api.manga.library.mockResolvedValue([MANGA]);
    mock.api.manga.list.mockImplementation(async (request: { sourceId: string }) => {
        return { ok: true, value: { items: request.sourceId === '200' ? [makeSummary({ remoteId: 70, sourceId: '200', title: 'One Piece' })] : [makeSummary({ remoteId: 80, sourceId: '300', title: 'One Piece (pt)' })], hasNextPage: false } };
    });
    mock.api.manga.details.mockResolvedValue({ ok: true, value: { details: makeDetails({ remoteId: 70, sourceId: '200' }), chapters: chapters(1, 2, 4) } });
});

describe('MangaMigrateSource', () => {
    it('explains what the move does and starts on all the sources but the one the manga is in and the ones for adults', () => {
        renderPanel();
        expect(screen.getByText(/The chapters you downloaded stay and are matched to the chapters of the new source by their number/)).toBeInTheDocument();
        const options = within(screen.getByLabelText('Search in'))
            .getAllByRole('option')
            .map((option) => {
                return option.textContent;
            });
        expect(options).toEqual(['All sources', 'Other Dex (en)', 'Third Scans (pt)']);
        expect(screen.getByLabelText('Title to look for')).toHaveValue('One Piece');
        expect(screen.getByLabelText('Title to look for')).toHaveAttribute('data-search-field', '');
        expect(screen.getByRole('button', { name: 'MIGRATE' })).toBeDisabled();
    });

    it('lists the sources in alphabetical order, whatever order the server gave them in, and searches them in that order', async () => {
        const user = userEvent.setup();
        useMangaStore.setState({
            browse: {
                ...initialManga.browse,
                sourcesStatus: 'ready',
                sources: [
                    makeSource({ id: '300', name: 'Zeta Scans', lang: 'pt' }),
                    makeSource({ id: '123', name: 'Fake Dex', lang: 'en' }),
                    makeSource({ id: '210', name: 'alpha reader', lang: 'es' }),
                    makeSource({ id: '200', name: 'Other Dex', lang: 'pt' }),
                    makeSource({ id: '201', name: 'Other Dex', lang: 'en' })
                ]
            }
        });
        renderPanel();
        expect(
            within(screen.getByLabelText('Search in'))
                .getAllByRole('option')
                .map((option) => {
                    return option.textContent;
                })
        ).toEqual(['All sources', 'alpha reader (es)', 'Other Dex (en)', 'Other Dex (pt)', 'Zeta Scans (pt)']);
        await user.click(screen.getByRole('button', { name: 'SEARCH' }));
        await vi.waitFor(() => {
            expect(mock.api.manga.list).toHaveBeenCalledTimes(4);
        });
        expect(
            mock.api.manga.list.mock.calls.map((call) => {
                return (call[0] as { sourceId: string }).sourceId;
            })
        ).toEqual(['210', '201', '200', '300']);
    });

    it('offers the sources for adults when the user asked for them', () => {
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, mangaShowAdult: true, mangaLanguage: 'all-languages' } });
        renderPanel();
        expect(within(screen.getByLabelText('Search in')).getAllByRole('option')).toHaveLength(4);
    });

    it('reads the sources when they were not read yet', () => {
        useMangaStore.setState({ browse: { ...initialManga.browse, sources: [], sourcesStatus: 'idle' } });
        mock.api.manga.sources.mockResolvedValue({ ok: true, value: SOURCES });
        renderPanel();
        expect(mock.api.manga.sources).toHaveBeenCalledTimes(1);
    });

    it('says there is no other source to look in', () => {
        useMangaStore.setState({ browse: { ...initialManga.browse, sources: [SOURCES[0]!], sourcesStatus: 'ready' } });
        renderPanel();
        expect(screen.getByText('There is no other source: install another extension first.')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'SEARCH' })).not.toBeInTheDocument();
    });

    it('searches every source one after the other, and lists what each one has', async () => {
        const user = userEvent.setup();
        renderPanel();
        await user.click(screen.getByRole('button', { name: 'SEARCH' }));
        expect(await screen.findAllByTestId('manga-candidate')).toHaveLength(2);
        expect(mock.api.manga.list.mock.calls).toEqual([
            [{ sourceId: '200', kind: 'search', page: 1, query: 'One Piece' }],
            [{ sourceId: '300', kind: 'search', page: 1, query: 'One Piece' }]
        ]);
        const rows = screen.getAllByTestId('manga-candidate');
        expect(rows[0]).toHaveTextContent('One Piece');
        expect(rows[0]).toHaveTextContent('Other Dex · en');
        expect(rows[1]).toHaveTextContent('One Piece (pt)');
        expect(rows[1]).toHaveTextContent('Third Scans · pt');
    });

    it('says which source is being searched and how far it is', async () => {
        const user = userEvent.setup();
        const answers: Array<(value: unknown) => void> = [];
        mock.api.manga.list.mockImplementation(() => {
            return new Promise((resolve) => {
                answers.push(resolve);
            });
        });
        renderPanel();
        await user.click(screen.getByRole('button', { name: 'SEARCH' }));
        const first = await screen.findByRole('status');
        expect(first).toHaveClass('loading-mark', 'loading-mark--centered');
        expect(first).toHaveTextContent('Searching Other Dex… (1/2)');
        expect(first.querySelector('.loading-mark__ring')).toHaveAttribute('aria-hidden', 'true');
        expect(screen.getByRole('button', { name: 'SEARCH' })).toBeDisabled();
        answers[0]!({ ok: true, value: { items: [], hasNextPage: false } });
        const second = await screen.findByRole('status');
        expect(second).toHaveClass('loading-mark', 'loading-mark--centered');
        expect(second).toHaveTextContent('Searching Third Scans… (2/2)');
        answers[1]!({ ok: true, value: { items: [], hasNextPage: false } });
        expect(await screen.findByText('Nothing found in these sources.')).toBeInTheDocument();
        expectNotFound(screen.getByText('Nothing found in these sources.'), 'small');
        expect(screen.getByRole('button', { name: 'SEARCH' })).toBeEnabled();
    });

    it('searches only the source that was picked, with the title that was typed', async () => {
        const user = userEvent.setup();
        renderPanel();
        await user.selectOptions(screen.getByLabelText('Search in'), '300');
        const query = screen.getByLabelText('Title to look for');
        await user.clear(query);
        await user.type(query, 'Wan Pisu{Enter}');
        await screen.findAllByTestId('manga-candidate');
        expect(mock.api.manga.list.mock.calls).toEqual([[{ sourceId: '300', kind: 'search', page: 1, query: 'Wan Pisu' }]]);
    });

    it('does not search for an empty title', async () => {
        const user = userEvent.setup();
        renderPanel();
        await user.clear(screen.getByLabelText('Title to look for'));
        expect(screen.getByRole('button', { name: 'SEARCH' })).toBeDisabled();
    });

    it('skips a source that fails and goes on with the others, showing at most twelve results of each', async () => {
        const user = userEvent.setup();
        const many = Array.from({ length: 20 }, (_value, index) => {
            return makeSummary({ remoteId: 1000 + index, sourceId: '300', title: `Result ${index}` });
        });
        mock.api.manga.list.mockImplementation(async (request: { sourceId: string }) => {
            return request.sourceId === '200' ? { ok: false, error: { code: 'REQUEST_FAILED', message: 'offline' } } : { ok: true, value: { items: many, hasNextPage: true } };
        });
        renderPanel();
        await user.click(screen.getByRole('button', { name: 'SEARCH' }));
        expect(await screen.findAllByTestId('manga-candidate')).toHaveLength(12);
    });

    it('reads the chapters of the one that is picked and shows what the move would do', async () => {
        const user = userEvent.setup();
        renderPanel();
        await user.click(screen.getByRole('button', { name: 'SEARCH' }));
        await user.click(await screen.findByRole('button', { name: 'Pick: One Piece (Other Dex)' }));
        expect(mock.api.manga.details).toHaveBeenCalledWith(70);
        expect(await screen.findByTestId('manga-migration-preview')).toHaveTextContent(
            '2 of the 3 chapters of the library match chapters of the new source. 1 new chapter(s) will be added, 1 downloaded chapter(s) the new source lacks will be kept and 0 chapter(s) not downloaded will be removed.'
        );
        expect(screen.getByRole('button', { name: 'MIGRATE' })).toBeEnabled();
    });

    it('counts the chapters that are not downloaded and the new source lacks as removed', async () => {
        const user = userEvent.setup();
        mock.api.manga.details.mockResolvedValue({ ok: true, value: { details: makeDetails(), chapters: chapters(1, 3) } });
        renderPanel();
        await user.click(screen.getByRole('button', { name: 'SEARCH' }));
        await user.click(await screen.findByRole('button', { name: 'Pick: One Piece (Other Dex)' }));
        expect(await screen.findByTestId('manga-migration-preview')).toHaveTextContent('2 of the 3 chapters of the library match chapters of the new source. 0 new chapter(s) will be added, 0 downloaded chapter(s) the new source lacks will be kept and 1 chapter(s) not downloaded will be removed.');
    });

    it('says the chapters are being read, and why they could not be', async () => {
        const user = userEvent.setup();
        let answer: (value: unknown) => void = () => {return undefined};
        mock.api.manga.details.mockReturnValueOnce(
            new Promise((resolve) => {
                answer = resolve;
            })
        );
        renderPanel();
        await user.click(screen.getByRole('button', { name: 'SEARCH' }));
        await user.click(await screen.findByRole('button', { name: 'Pick: One Piece (Other Dex)' }));
        const reading = screen.getByRole('status');
        expect(reading).toHaveClass('loading-mark', 'loading-mark--centered');
        expect(reading).toHaveTextContent('Reading the chapters…');
        expect(reading.querySelector('.loading-mark__ring')).toHaveAttribute('aria-hidden', 'true');
        expect(screen.getByRole('button', { name: 'MIGRATE' })).toBeDisabled();
        answer({ ok: false, error: { code: 'API_ERROR', message: 'bad' } });
        expect(await screen.findByRole('alert')).toHaveTextContent('The site or the extension reported an error.');
        expect(screen.queryByTestId('manga-migration-preview')).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'MIGRATE' })).toBeDisabled();
    });

    it('moves the manga to the one that was picked, with its chapters and details, and closes', async () => {
        const user = userEvent.setup();
        const moved = makeLibraryManga([], { id: 9, sourceId: '200', remoteId: 70 });
        mock.api.manga.migrateSource.mockResolvedValue({ ok: true, manga: moved, previousTitle: 'One Piece', chapterMoves: [], matched: 2, added: 1, dropped: 0 });
        const onClose = renderPanel();
        await user.click(screen.getByRole('button', { name: 'SEARCH' }));
        await user.click(await screen.findByRole('button', { name: 'Pick: One Piece (Other Dex)' }));
        await user.click(await screen.findByRole('button', { name: 'MIGRATE' }));
        expect(mock.api.manga.migrateSource).toHaveBeenCalledWith({
            mangaId: 9,
            target: { manga: makeSummary({ remoteId: 70, sourceId: '200', title: 'One Piece' }), details: makeDetails({ remoteId: 70, sourceId: '200' }), chapters: chapters(1, 2, 4) }
        });
        await vi.waitFor(() => {
            expect(onClose).toHaveBeenCalledTimes(1);
        });
    });

    it('gives the manga that was picked the title its source gives on its page, which the library will take', async () => {
        const user = userEvent.setup();
        mock.api.manga.details.mockResolvedValue({ ok: true, value: { details: makeDetails({ remoteId: 70, sourceId: '200', title: 'New Title' }), chapters: chapters(1, 2, 4) } });
        mock.api.manga.migrateSource.mockResolvedValue({ ok: true, manga: makeLibraryManga([], { id: 9, sourceId: '200', remoteId: 70, title: 'New Title' }), previousTitle: 'One Piece', chapterMoves: [], matched: 2, added: 1, dropped: 0 });
        renderPanel();
        await user.click(screen.getByRole('button', { name: 'SEARCH' }));
        await user.click(await screen.findByRole('button', { name: 'Pick: One Piece (Other Dex)' }));
        await user.click(await screen.findByRole('button', { name: 'MIGRATE' }));
        expect(mock.api.manga.migrateSource).toHaveBeenCalledWith({
            mangaId: 9,
            target: { manga: makeSummary({ remoteId: 70, sourceId: '200', title: 'New Title' }), details: makeDetails({ remoteId: 70, sourceId: '200', title: 'New Title' }), chapters: chapters(1, 2, 4) }
        });
    });

    it.each([
        ['exists', 'That manga is in the library already.'],
        ['busy', 'The manga is being downloaded or the folder is being moved. Try again when that is done.'],
        ['invalid', 'The manga could not be migrated. Nothing changed.'],
        ['not-found', 'The manga could not be migrated. Nothing changed.'],
        ['same', 'The manga could not be migrated. Nothing changed.']
    ] as const)('says why the move did not happen (%s)', async (reason, message) => {
        const user = userEvent.setup();
        mock.api.manga.migrateSource.mockResolvedValue({ ok: false, reason });
        const onClose = renderPanel();
        await user.click(screen.getByRole('button', { name: 'SEARCH' }));
        await user.click(await screen.findByRole('button', { name: 'Pick: One Piece (Other Dex)' }));
        await user.click(await screen.findByRole('button', { name: 'MIGRATE' }));
        expect(await screen.findByRole('alert')).toHaveTextContent(message);
        expect(screen.getByRole('button', { name: 'MIGRATE' })).toBeEnabled();
        expect(onClose).not.toHaveBeenCalled();
    });

    it('clears an old problem when another manga is picked or a new search is made', async () => {
        const user = userEvent.setup();
        mock.api.manga.migrateSource.mockResolvedValue({ ok: false, reason: 'busy' });
        renderPanel();
        await user.click(screen.getByRole('button', { name: 'SEARCH' }));
        await user.click(await screen.findByRole('button', { name: 'Pick: One Piece (Other Dex)' }));
        await user.click(await screen.findByRole('button', { name: 'MIGRATE' }));
        await screen.findByRole('alert');
        await user.click(screen.getByRole('button', { name: 'Pick: One Piece (pt) (Third Scans)' }));
        await vi.waitFor(() => {
            expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        });
        await user.click(screen.getByRole('button', { name: 'SEARCH' }));
        await vi.waitFor(() => {
            expect(screen.queryByTestId('manga-migration-preview')).not.toBeInTheDocument();
        });
    });

    it('does nothing when the move is asked for before a manga is picked', async () => {
        const user = userEvent.setup();
        renderPanel();
        await user.click(screen.getByRole('button', { name: 'MIGRATE' }));
        expect(mock.api.manga.migrateSource).not.toHaveBeenCalled();
    });

    it('is closed with the button to cancel', async () => {
        const user = userEvent.setup();
        const onClose = renderPanel();
        await user.click(screen.getByRole('button', { name: 'CANCEL' }));
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    describe('as a window', () => {
        it('is a modal dialog named after the move, over the page, with the focus inside it', () => {
            renderPanel();
            const dialog = screen.getByRole('dialog', { name: 'MIGRATE TO ANOTHER SOURCE' });
            expect(dialog).toHaveAttribute('aria-modal', 'true');
            expect(dialog).toHaveClass('modal', 'modal--wide');
            expect(dialog.parentElement).toHaveClass('modal-backdrop');
            expect(dialog.parentElement?.parentElement).toBe(document.body);
            expect(dialog).toContainElement(document.activeElement as HTMLElement);
        });

        it('is closed with Esc and with a click outside of it, but not with a click inside', async () => {
            const user = userEvent.setup();
            const onClose = renderPanel();
            fireEvent.mouseDown(screen.getByRole('dialog'));
            expect(onClose).not.toHaveBeenCalled();
            await user.keyboard('{Escape}');
            expect(onClose).toHaveBeenCalledTimes(1);
            fireEvent.mouseDown(screen.getByRole('dialog').parentElement as HTMLElement);
            expect(onClose).toHaveBeenCalledTimes(2);
        });

        it('cannot be closed while the move is being made', async () => {
            const user = userEvent.setup();
            let finish: (value: unknown) => void = () => {return undefined};
            mock.api.manga.migrateSource.mockReturnValue(
                new Promise((resolve) => {
                    finish = resolve;
                })
            );
            const onClose = renderPanel();
            await user.click(screen.getByRole('button', { name: 'SEARCH' }));
            await user.click(await screen.findByRole('button', { name: 'Pick: One Piece (Other Dex)' }));
            await user.click(await screen.findByRole('button', { name: 'MIGRATE' }));
            expect(screen.getByRole('button', { name: 'CANCEL' })).toBeDisabled();
            expect(screen.getByRole('button', { name: 'MIGRATE' })).toBeDisabled();
            await user.keyboard('{Escape}');
            fireEvent.mouseDown(screen.getByRole('dialog').parentElement as HTMLElement);
            expect(onClose).not.toHaveBeenCalled();
            finish({ ok: false, reason: 'busy' });
            expect(await screen.findByRole('alert')).toBeInTheDocument();
            expect(screen.getByRole('button', { name: 'CANCEL' })).toBeEnabled();
        });
    });

    describe('the language of the settings', () => {
        function sourceOptions(): Array<string | null> {
            return within(screen.getByLabelText('Search in'))
                .getAllByRole('option')
                .map((option) => {
                    return option.textContent;
                });
        }

        const EVERYWHERE = makeSource({ id: '500', name: 'Everywhere', lang: 'all' });

        it('has no field to pick the language: it is a setting of the manga section', () => {
            renderPanel();
            expect(screen.queryByLabelText('Language')).not.toBeInTheDocument();
            expect(screen.getByLabelText('Search in')).toBeInTheDocument();
        });

        it('lists the sources of every language when the settings ask for every language', () => {
            renderPanel();
            expect(sourceOptions()).toEqual(['All sources', 'Other Dex (en)', 'Third Scans (pt)']);
        });

        it('limits the sources to the ones of the language of the settings, plus the ones that read several languages', () => {
            useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, mangaLanguage: 'pt' } });
            useMangaStore.setState({ browse: { ...initialManga.browse, sourcesStatus: 'ready', sources: [...SOURCES, EVERYWHERE] } });
            renderPanel();
            expect(sourceOptions()).toEqual(['All sources', 'Everywhere (all)', 'Third Scans (pt)']);
            expect(screen.getByLabelText('Search in')).toHaveValue('all');
        });

        it('limits the sources to English when the settings are on English', () => {
            useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, mangaLanguage: 'en' } });
            useMangaStore.setState({ browse: { ...initialManga.browse, sourcesStatus: 'ready', sources: [...SOURCES, EVERYWHERE] } });
            renderPanel();
            expect(sourceOptions()).toEqual(['All sources', 'Everywhere (all)', 'Other Dex (en)']);
        });

        it('follows the language of the computer when the settings are on automatic', () => {
            vi.spyOn(navigator, 'language', 'get').mockReturnValue('pt-BR');
            useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, mangaLanguage: '', language: 'en' } });
            renderPanel();
            expect(sourceOptions()).toEqual(['All sources', 'Third Scans (pt)']);
            vi.restoreAllMocks();
        });

        it('falls back to English on automatic when no other source is in the language of the computer', () => {
            vi.spyOn(navigator, 'language', 'get').mockReturnValue('ja-JP');
            useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, mangaLanguage: '', language: 'en' } });
            renderPanel();
            expect(sourceOptions()).toEqual(['All sources', 'Other Dex (en)']);
            vi.restoreAllMocks();
        });

        it('lists every source when the language of the settings has none to move to', () => {
            useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, mangaLanguage: 'ja' } });
            renderPanel();
            expect(sourceOptions()).toEqual(['All sources', 'Other Dex (en)', 'Third Scans (pt)']);
        });

        it('searches only the sources of the language of the settings', async () => {
            const user = userEvent.setup();
            useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, mangaLanguage: 'pt' } });
            renderPanel();
            await user.click(screen.getByRole('button', { name: 'SEARCH' }));
            await screen.findAllByTestId('manga-candidate');
            expect(mock.api.manga.list.mock.calls).toEqual([[{ sourceId: '300', kind: 'search', page: 1, query: 'One Piece' }]]);
            expect(screen.getAllByTestId('manga-candidate')).toHaveLength(1);
        });

        it('searches the one source that was picked inside the language', async () => {
            const user = userEvent.setup();
            useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, mangaLanguage: 'en' } });
            renderPanel();
            await user.selectOptions(screen.getByLabelText('Search in'), '200');
            await user.click(screen.getByRole('button', { name: 'SEARCH' }));
            await screen.findAllByTestId('manga-candidate');
            expect(mock.api.manga.list.mock.calls).toEqual([[{ sourceId: '200', kind: 'search', page: 1, query: 'One Piece' }]]);
        });

        it('lists the sources for adults, in their language, when the user asked for them', () => {
            useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, mangaShowAdult: true, mangaLanguage: 'es' } });
            useMangaStore.setState({ browse: { ...initialManga.browse, sourcesStatus: 'ready', sources: [...SOURCES, makeSource({ id: '600', name: 'Adult Spanish', lang: 'es', contentWarning: 'NSFW' })] } });
            renderPanel();
            expect(sourceOptions()).toEqual(['All sources', 'Adult Spanish (es)']);
        });

        it('keeps the search from being made when there is no other source', () => {
            useMangaStore.setState({ browse: { ...initialManga.browse, sourcesStatus: 'ready', sources: [SOURCES[0]!, SOURCES[3]!] } });
            renderPanel();
            expect(screen.queryByLabelText('Search in')).not.toBeInTheDocument();
            expect(screen.getByText('There is no other source: install another extension first.')).toBeInTheDocument();
        });
    });
});

describe('MangaMigrateSource with many results', () => {
    let observers: ObservedEnd[] = [];

    beforeEach(() => {
        observers = stubIntersectionObserver();
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    const MANY_SOURCES = [
        makeSource({ id: '123', name: 'Current Dex', lang: 'en' }),
        ...Array.from({ length: 6 }, (_unused, index) => {
            return makeSource({ id: String(500 + index), name: `Source ${String(index + 1)}`, lang: 'en' });
        })
    ];

    it('draws the first 60 candidates, and the others when the end of the list comes into view', async () => {
        const user = userEvent.setup();
        useMangaStore.setState({ browse: { ...initialManga.browse, sources: MANY_SOURCES, sourcesStatus: 'ready' } });
        mock.api.manga.list.mockImplementation(async (request: { sourceId: string }) => {
            const items = Array.from({ length: 12 }, (_unused, index) => {
                return makeSummary({ remoteId: Number(request.sourceId) * 100 + index, sourceId: request.sourceId, title: `One Piece ${String(index + 1)}` });
            });
            return { ok: true, value: { items, hasNextPage: false } };
        });
        renderPanel();
        await user.click(screen.getByRole('button', { name: 'SEARCH' }));
        expect(await screen.findAllByTestId('manga-candidate')).toHaveLength(60);
        expect(screen.getByTestId('list-more').tagName).toBe('LI');
        seeEnd(observers);
        expect(screen.getAllByTestId('manga-candidate')).toHaveLength(72);
        expect(screen.queryByTestId('list-more')).not.toBeInTheDocument();
    });
});
