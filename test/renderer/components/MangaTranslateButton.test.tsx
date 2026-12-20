// @vitest-environment jsdom
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEFAULT_SETTINGS } from '@shared/constants';
import type { MangaChapterTranslation, MangaTranslationJob } from '@shared/mangaTranslation';
import { MangaTranslateButton } from '@renderer/components/MangaTranslateButton';
import { useAppStore } from '@renderer/store/appStore';
import { useMangaStore } from '@renderer/store/mangaStore';
import { makeMangaStatus, makeSource } from '../../helpers/mangaFixtures';
import { installMockApi, type MockApiHandle } from '../../helpers/mockApi';

let mock: MockApiHandle;
const initialApp = useAppStore.getState();
const initialManga = useMangaStore.getState();
const JOB: MangaTranslationJob = { chapterId: 8, language: 'Spanish', status: 'running', pagesDone: 2, pageCount: 9, kept: 0, download: null, reason: null };
const TRANSLATION: MangaChapterTranslation = { chapterId: 8, language: 'Spanish', pages: [{ index: 0, savedAt: 1 }], complete: true };

function show(sourceId: string | null = '123'): void {
    render(<MangaTranslateButton chapterId={8} sourceId={sourceId} label="Chapter 2" />);
}

function setSources(lang: string, sourcesStatus: 'idle' | 'loading' | 'ready' | 'error' = 'ready'): void {
    useMangaStore.setState((state) => {
        return { browse: { ...state.browse, sourcesStatus, sources: [makeSource({ id: '123', lang }), makeSource({ id: '456', lang: 'es' })] } };
    });
}

beforeEach(() => {
    mock = installMockApi();
    useAppStore.setState({ ...initialApp, settings: { ...DEFAULT_SETTINGS, animeSubtitles: 'Spanish', translateProvider: 'gemini', translateModel: 'vision-x' }, toasts: [] });
    useMangaStore.setState({ ...initialManga, status: makeMangaStatus() });
    setSources('ja');
});

describe('MangaTranslateButton', () => {
    it('says where the pages go before it translates, and does nothing when the user goes back', async () => {
        const user = userEvent.setup();
        show();
        await user.click(screen.getByRole('button', { name: 'TRANSLATE: Chapter 2' }));
        const dialog = screen.getByRole('dialog', { name: 'Translate this chapter into Spanish?' });
        expect(dialog).toHaveTextContent('The pages with text are sent to Gemini (Google), model vision-x, which may charge for them.');
        await user.click(within(dialog).getByRole('button', { name: 'BACK' }));
        expect(mock.api.manga.translateChapter).not.toHaveBeenCalled();
        await user.click(screen.getByRole('button', { name: 'TRANSLATE: Chapter 2' }));
        await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'TRANSLATE' }));
        expect(mock.api.manga.translateChapter).toHaveBeenCalledTimes(1);
        expect(mock.api.manga.translateChapter).toHaveBeenCalledWith(8, false, null);
    });

    it('uses the language and the model chosen for the manga, when there are', async () => {
        const user = userEvent.setup();
        useAppStore.setState({ settings: { ...useAppStore.getState().settings, mangaTranslationLanguage: 'French', mangaTranslateProvider: 'anthropic', mangaTranslateModel: 'eyes-1' } });
        useMangaStore.setState({ translations: [TRANSLATION] });
        show();
        await user.click(screen.getByRole('button', { name: 'TRANSLATE: Chapter 2' }));
        expect(screen.getByRole('dialog', { name: 'Translate this chapter into French?' })).toHaveTextContent('sent to Claude (Anthropic), model eyes-1, which');
    });

    it('shows a dash when no model is set', async () => {
        const user = userEvent.setup();
        useAppStore.setState({ settings: { ...useAppStore.getState().settings, translateModel: '' } });
        show();
        await user.click(screen.getByRole('button', { name: 'TRANSLATE: Chapter 2' }));
        expect(screen.getByRole('dialog')).toHaveTextContent('Gemini (Google), model —, which');
    });

    it('is only a card with the pages done while the chapter is being translated, with nothing to press', () => {
        useMangaStore.setState({ translationJobs: [{ ...JOB, chapterId: 7, pagesDone: 1 }, JOB] });
        show();
        const card = screen.getByRole('progressbar', { name: 'Translation of Chapter 2' });
        expect(card).toHaveTextContent(/^2 of 9 pages$/);
        expect(card).toHaveClass('btn', 'btn--small', 'translation-card');
        expect(card).toHaveAttribute('aria-valuenow', '22');
        expect(card).toHaveAttribute('aria-valuetext', '2 of 9 pages');
        expect(card.querySelector('.translation-card__bar')).toHaveStyle({ width: '22%' });
        expect(screen.queryByRole('button')).not.toBeInTheDocument();
    });

    it('says the chapter waits while its pages are not counted', () => {
        useMangaStore.setState({ translationJobs: [{ ...JOB, status: 'queued', pagesDone: 0, pageCount: 0 }] });
        show();
        expect(screen.getByRole('progressbar', { name: 'Translation of Chapter 2' })).toHaveTextContent(/^WAITING$/);
    });

    it('hides the progress card when showProgress is false while keeping buttons when idle', () => {
        useMangaStore.setState({ translationJobs: [JOB] });
        const { rerender } = render(<MangaTranslateButton chapterId={8} sourceId="123" label="Chapter 2" showProgress={false} />);
        expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
        expect(screen.queryByRole('button')).not.toBeInTheDocument();

        useMangaStore.setState({ translationJobs: [] });
        rerender(<MangaTranslateButton chapterId={8} sourceId="123" label="Chapter 2" showProgress={false} />);
        expect(screen.getByRole('button', { name: 'TRANSLATE: Chapter 2' })).toBeInTheDocument();
    });

    it('offers to translate again a chapter whose translation failed', () => {
        useMangaStore.setState({ translationJobs: [{ ...JOB, status: 'error', reason: 'disk' }] });
        show();
        expect(screen.getByRole('button', { name: 'TRANSLATE: Chapter 2' })).toBeInTheDocument();
    });

    it('offers to continue a translation that is not complete', () => {
        useMangaStore.setState({ translations: [{ ...TRANSLATION, complete: false }] });
        show();
        expect(screen.getByRole('button', { name: 'CONTINUE TRANSLATION: Chapter 2' })).toBeInTheDocument();
    });

    it('only says it is translated once it is complete', () => {
        useMangaStore.setState({ translations: [TRANSLATION] });
        show();
        expect(screen.getByText('TRANSLATED')).toBeInTheDocument();
        expect(screen.queryByRole('button')).not.toBeInTheDocument();
    });

    it('offers to translate when there is only a translation into another language', () => {
        useMangaStore.setState({ translations: [{ ...TRANSLATION, language: 'French' }] });
        show();
        expect(screen.getByRole('button', { name: 'TRANSLATE: Chapter 2' })).toBeInTheDocument();
    });

    describe('translating again', () => {
        function showRepeatable(): void {
            render(<MangaTranslateButton chapterId={8} sourceId="123" label="Chapter 2" canRepeat />);
        }

        it('is offered beside what is translated, warning that everything is asked for and charged again', async () => {
            const user = userEvent.setup();
            useMangaStore.setState({ translations: [TRANSLATION] });
            showRepeatable();
            expect(screen.getByText('TRANSLATED')).toBeInTheDocument();
            await user.click(screen.getByRole('button', { name: 'TRANSLATE AGAIN: Chapter 2' }));
            expect(screen.getByRole('dialog')).toHaveTextContent('Every page is asked for again, and the provider may charge for them again. The translation you have stays until each page is replaced. The pages with text are sent to Gemini (Google)');
            await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'TRANSLATE AGAIN' }));
            expect(mock.api.manga.translateChapter.mock.calls).toEqual([[8, true, null]]);
        });

        it('is not offered for a chapter that is not complete, nor when the source is in the same language', () => {
            useMangaStore.setState({ translations: [{ ...TRANSLATION, complete: false }] });
            showRepeatable();
            expect(screen.queryByRole('button', { name: /AGAIN/ })).not.toBeInTheDocument();
            act(() => {
                setSources('es');
                useMangaStore.setState({ translations: [TRANSLATION] });
            });
            expect(screen.getByText('TRANSLATED')).toBeInTheDocument();
            expect(screen.queryByRole('button')).not.toBeInTheDocument();
        });
    });

    describe('depending on the language of the source', () => {
        const button = (): HTMLElement | null => {
            return screen.queryByRole('button', { name: /TRANSLAT/ });
        };

        it.each(['es', 'es-419'])('is not there when the source is already in the language of the translation (%s)', (lang) => {
            setSources(lang);
            show();
            expect(button()).not.toBeInTheDocument();
        });

        it('comes and goes with the language chosen in the settings', () => {
            setSources('es');
            show();
            expect(button()).not.toBeInTheDocument();
            act(() => {
                useAppStore.setState({ settings: { ...useAppStore.getState().settings, mangaTranslationLanguage: 'French' } });
            });
            expect(button()).toBeInTheDocument();
        });

        it('does not offer to continue either, but still says what is translated and how far it is', () => {
            setSources('es');
            useMangaStore.setState({ translations: [{ ...TRANSLATION, complete: false }] });
            show();
            expect(button()).not.toBeInTheDocument();
            act(() => {
                useMangaStore.setState({ translations: [TRANSLATION] });
            });
            expect(screen.getByText('TRANSLATED')).toBeInTheDocument();
            act(() => {
                useMangaStore.setState({ translationJobs: [JOB] });
            });
            expect(screen.getByRole('progressbar')).toBeInTheDocument();
        });

        it.each([
            ['the source has many languages', 'all', '123'],
            ['the source is not installed', 'ja', '999'],
            ['the chapter was imported without a source', 'ja', 'local'],
            ['nothing tells the source', 'ja', null]
        ])('is there when the language cannot be known: %s', (_name, lang, sourceId) => {
            setSources(lang);
            show(sourceId);
            expect(button()).toBeInTheDocument();
        });

        it('waits for the sources, which it asks for when no one did, and is there if they cannot be read', async () => {
            useMangaStore.setState((state) => {
                return { browse: { ...state.browse, sources: [], sourcesStatus: 'idle' } };
            });
            mock.api.manga.sources.mockResolvedValue({ ok: false, error: { code: 'REQUEST_FAILED', message: 'down' } });
            show();
            expect(button()).not.toBeInTheDocument();
            expect(mock.api.manga.sources).toHaveBeenCalledTimes(1);
            expect(await screen.findByRole('button', { name: 'TRANSLATE: Chapter 2' })).toBeInTheDocument();
        });

        it('is there when the program that lists the sources does not start', () => {
            useMangaStore.setState((state) => {
                return { status: makeMangaStatus({ server: 'error' }), browse: { ...state.browse, sources: [], sourcesStatus: 'idle' } };
            });
            show();
            expect(button()).toBeInTheDocument();
            expect(mock.api.manga.sources).not.toHaveBeenCalled();
        });
    });
});
