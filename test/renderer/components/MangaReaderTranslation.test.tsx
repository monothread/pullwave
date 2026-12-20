// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEFAULT_SETTINGS } from '@shared/constants';
import { MangaReader } from '@renderer/components/MangaReader';
import { useAppStore } from '@renderer/store/appStore';
import { useMangaStore } from '@renderer/store/mangaStore';
import { installMockApi, type MockApiHandle } from '../../helpers/mockApi';

const initialApp = useAppStore.getState();
const initialManga = useMangaStore.getState();
const PAGES = ['pullwave-manga://page/8/0', 'pullwave-manga://page/8/1', 'pullwave-manga://page/8/2'];
let mock: MockApiHandle;

beforeEach(() => {
    window.localStorage.clear();
    mock = installMockApi();
    useAppStore.setState({ ...initialApp, settings: { ...DEFAULT_SETTINGS, translateModel: 'eyes' }, toasts: [] });
    useMangaStore.setState({
        ...initialManga,
        reader: { status: 'ready', mangaTitle: 'One Piece', chapters: [{ remoteId: 2, libraryChapterId: 8, name: 'Chapter 2', number: 2 }], index: 0, pages: PAGES, local: true, missing: [], error: null }
    });
});

describe('the question of TRANSLATE over the reader', () => {
    it('is answered with the space bar, without turning the page behind it', async () => {
        const user = userEvent.setup();
        render(<MangaReader />);
        await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
        await user.click(screen.getByRole('button', { name: 'TRANSLATE: Chapter 2' }));
        const confirm = screen.getByRole('button', { name: 'TRANSLATE' });
        act(() => {
            confirm.focus();
        });
        await user.keyboard(' ');
        expect(mock.api.manga.translateChapter.mock.calls).toEqual([[8, false, null]]);
    });

    it('does not turn the page behind it with the arrows', async () => {
        const user = userEvent.setup();
        render(<MangaReader />);
        await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
        await user.click(screen.getByRole('button', { name: 'TRANSLATE: Chapter 2' }));
        fireEvent.keyDown(screen.getByRole('button', { name: 'TRANSLATE' }), { key: 'ArrowRight' });
        expect(screen.getByText('1 / 3')).toBeInTheDocument();
    });

    it('closes alone with Escape', async () => {
        const user = userEvent.setup();
        render(<MangaReader />);
        await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
        await user.click(screen.getByRole('button', { name: 'TRANSLATE: Chapter 2' }));
        await user.keyboard('{Escape}');
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(useMangaStore.getState().reader.status).toBe('ready');
    });
});

it('the toggle of the translation does not say the opposite of what is shown', async () => {
    const user = userEvent.setup();
    useMangaStore.setState({
        translations: [{ chapterId: 8, language: 'English', pages: [{ index: 0, savedAt: 5 }], complete: true }],
        reader: { status: 'ready', mangaTitle: 'One Piece', chapters: [{ remoteId: 2, libraryChapterId: 8, name: 'Chapter 2', number: 2 }], index: 0, pages: ['pullwave-manga://page/8/0'], local: true, missing: [], error: null }
    });
    render(<MangaReader />);
    expect(screen.getByRole('img')).toHaveAttribute('src', 'pullwave-manga://translation/8/English/0?v=5');
    await user.click(screen.getByRole('button', { name: 'READER SETTINGS' }));
    expect(screen.getByRole('button', { name: 'SHOW ORIGINAL' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'SHOW ORIGINAL', pressed: true })).toBeNull();
});
