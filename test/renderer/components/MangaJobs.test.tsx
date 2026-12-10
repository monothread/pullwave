// @vitest-environment jsdom
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEFAULT_SETTINGS } from '@shared/constants';
import type { MangaErrorCode } from '@shared/manga';
import { formatShortTime } from '@renderer/components/dateFormat';
import { MangaJobs } from '@renderer/components/MangaJobs';
import { useAppStore } from '@renderer/store/appStore';
import { useMangaStore } from '@renderer/store/mangaStore';
import { makeLibraryManga, makeMangaJob, makeSource } from '../../helpers/mangaFixtures';
import { answerDialog, confirmDialog } from '../../helpers/confirmDialog';
import { installMockApi, type MockApiHandle } from '../../helpers/mockApi';
import { seeEnd, stubCardObserver, stubIntersectionObserver, type ObservedEnd } from '../../helpers/intersectionObserver';

let mock: MockApiHandle;
const initialApp = useAppStore.getState();
const initialManga = useMangaStore.getState();

beforeEach(() => {
    mock = installMockApi();
    useAppStore.setState({ ...initialApp, settings: DEFAULT_SETTINGS });
    useMangaStore.setState({ ...initialManga, jobs: [], queueHeld: false });
});

describe('MangaJobs', () => {
    it('says there are no downloads', () => {
        render(<MangaJobs />);
        expect(screen.getByText('No downloads going on.')).toBeInTheDocument();
        expect(screen.queryByTestId('manga-job')).not.toBeInTheDocument();
    });

    it('does not list the downloads of the adult sources while they are not listed, and lists them when they are', () => {
        useMangaStore.setState({
            jobs: [makeMangaJob({ chapterId: 1, sourceId: 'safe', mangaTitle: 'Safe Manga' }), makeMangaJob({ chapterId: 2, sourceId: 'adult', mangaTitle: 'Adult Manga' })],
            browse: { ...initialManga.browse, sources: [makeSource({ id: 'safe', contentWarning: 'SAFE' }), makeSource({ id: 'adult', contentWarning: 'NSFW' })], sourcesStatus: 'ready' }
        });
        const { unmount } = render(<MangaJobs />);
        expect(screen.getAllByTestId('manga-job')).toHaveLength(1);
        expect(screen.getByRole('heading', { name: 'Safe Manga · Romance Dawn' })).toBeInTheDocument();
        expect(screen.queryByText('Adult Manga · Romance Dawn')).not.toBeInTheDocument();
        expect(screen.getByText('DOWNLOADS (1)', { selector: '.section-label' })).toBeInTheDocument();
        unmount();
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, mangaShowAdult: true } });
        render(<MangaJobs />);
        expect(screen.getAllByTestId('manga-job')).toHaveLength(2);
        expect(screen.getByText('DOWNLOADS (2)', { selector: '.section-label' })).toBeInTheDocument();
    });

    it('shows the title, the progress and the pages of a running download', () => {
        useMangaStore.setState({ jobs: [makeMangaJob({ percent: 42.5, pagesDone: 17, pageCount: 40 })] });
        render(<MangaJobs />);
        const job = screen.getByTestId('manga-job');
        expect(job).toHaveClass('job', 'job--running');
        expect(within(job).getByRole('heading', { name: 'One Piece · Romance Dawn' })).toBeInTheDocument();
        expect(within(job).getByText('Downloading')).toHaveClass('badge--running');
        const bar = within(job).getByRole('progressbar', { name: 'One Piece · Romance Dawn' });
        expect(bar).toHaveAttribute('aria-valuenow', '43');
        expect(bar.firstElementChild).toHaveStyle({ width: '42.5%' });
        expect(within(job).getByText('42.5%')).toBeInTheDocument();
        expect(within(job).getByText('17 of 40 pages')).toBeInTheDocument();
        expect(screen.getByText('DOWNLOADS (1)', { selector: '.section-label' })).toBeInTheDocument();
    });

    describe('the bar of a download', () => {
        function width(): number {
            const bar = screen.getByRole('progressbar').firstElementChild as HTMLElement;
            return parseFloat(bar.style.width);
        }

        it('has the plain bar, with no class that changes how its width moves', () => {
            useMangaStore.setState({ jobs: [makeMangaJob({ percent: 10 })] });
            render(<MangaJobs />);
            const bar = screen.getByRole('progressbar');
            expect(bar).toHaveClass('progress');
            expect(bar.firstElementChild).toHaveClass('progress__bar');
            expect(bar.firstElementChild).not.toHaveClass('progress__bar--smooth');
        });

        it('takes the new page at once and says the real value to the screen readers', () => {
            useMangaStore.setState({ jobs: [makeMangaJob({ percent: 10, pagesDone: 4, pageCount: 40 })] });
            render(<MangaJobs />);
            expect(width()).toBe(10);
            act(() => {
                useMangaStore.setState({ jobs: [makeMangaJob({ percent: 60, pagesDone: 24, pageCount: 40 })] });
            });
            expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '60');
            expect(screen.getByText('60.0%')).toBeInTheDocument();
            expect(width()).toBe(60);
        });
    });

    it('leaves the pages out until the number of pages is known', () => {
        useMangaStore.setState({ jobs: [makeMangaJob({ status: 'queued', percent: 0, pagesDone: 0, pageCount: 0 })] });
        render(<MangaJobs />);
        expect(screen.getByTestId('manga-job').querySelector('.job__meta')?.textContent).toBe('0.0%');
        expect(screen.getByText('Waiting')).toHaveClass('badge--queued');
    });

    it('orders the downloads: running, paused, waiting, failed, cancelled, done', () => {
        useMangaStore.setState({
            jobs: (['done', 'cancelled', 'error', 'queued', 'paused', 'running'] as const).map((status, index) => {
                return makeMangaJob({ chapterId: index + 1, chapterName: status, status });
            })
        });
        render(<MangaJobs />);
        expect(
            screen.getAllByTestId('manga-job').map((job) => {
                return within(job).getByRole('heading').textContent;
            })
        ).toEqual(['One Piece · running', 'One Piece · paused', 'One Piece · queued', 'One Piece · error', 'One Piece · cancelled', 'One Piece · done']);
    });

    it.each([
        ['REQUEST_FAILED', 'The request to the manga server failed.'],
        ['EMPTY_CHAPTER', 'The chapter has no pages.'],
        ['IMAGE', 'A page is not a valid image.'],
        ['DISK', 'The chapter could not be saved on the disk.']
    ] as Array<[MangaErrorCode, string]>)('explains a failure %s, with the details a hover away', (code, text) => {
        useMangaStore.setState({ jobs: [makeMangaJob({ status: 'error', error: { code, message: 'raw detail' } })] });
        render(<MangaJobs />);
        const alert = screen.getByRole('alert');
        expect(alert).toHaveTextContent(text);
        expect(within(alert).getByRole('button')).toHaveAttribute('title', 'Click to see the technical error');
    });

    it('pauses and cancels a running download', async () => {
        const user = userEvent.setup();
        useMangaStore.setState({ jobs: [makeMangaJob({ chapterId: 5, status: 'running' })] });
        render(<MangaJobs />);
        expect(screen.queryByRole('button', { name: 'RESUME' })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'RETRY' })).not.toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'PAUSE' }));
        await user.click(screen.getByRole('button', { name: 'CANCEL' }));
        expect(mock.api.manga.cancel).not.toHaveBeenCalled();
        expect(within(confirmDialog('Cancel this download?')).getByText('The download stops. You can start it again later.')).toBeInTheDocument();
        await answerDialog(user, 'Cancel this download?', 'CANCEL');
        expect(mock.api.manga.pause).toHaveBeenCalledWith(5);
        expect(mock.api.manga.cancel).toHaveBeenCalledWith(5);
    });

    it('resumes and cancels a paused download', async () => {
        const user = userEvent.setup();
        useMangaStore.setState({ jobs: [makeMangaJob({ chapterId: 6, status: 'paused' })] });
        render(<MangaJobs />);
        expect(screen.queryByRole('button', { name: 'PAUSE' })).not.toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'RESUME' }));
        await user.click(screen.getByRole('button', { name: 'CANCEL' }));
        await answerDialog(user, 'Cancel this download?', 'CANCEL');
        expect(mock.api.manga.resume).toHaveBeenCalledWith(6);
        expect(mock.api.manga.cancel).toHaveBeenCalledWith(6);
    });

    it.each(['running', 'queued'] as const)('offers PAUSE ALL when a download is %s, and not RESUME ALL', async (status) => {
        const user = userEvent.setup();
        useMangaStore.setState({ jobs: [makeMangaJob({ chapterId: 5, status })] });
        render(<MangaJobs />);
        expect(screen.queryByRole('button', { name: 'RESUME ALL' })).not.toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'PAUSE ALL' }));
        expect(mock.api.manga.pauseAll).toHaveBeenCalledTimes(1);
        expect(mock.api.manga.resumeAll).not.toHaveBeenCalled();
    });

    it.each(['running', 'queued', 'paused'] as const)('offers MANAGE when a download is %s, and it opens the window to pick the mangas', async (status) => {
        const user = userEvent.setup();
        useMangaStore.setState({ jobs: [makeMangaJob({ chapterId: 5, mangaId: 2, mangaTitle: 'Bleach', status })] });
        render(<MangaJobs />);
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

        await user.click(screen.getByRole('button', { name: 'MANAGE' }));

        const dialog = confirmDialog('Manage downloads');
        expect(within(dialog).getByRole('checkbox', { name: 'Bleach' })).not.toBeChecked();
        await user.click(within(dialog).getByRole('button', { name: 'CLOSE' }));
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('does not offer MANAGE when every download is over', () => {
        useMangaStore.setState({ jobs: [makeMangaJob({ chapterId: 1, status: 'done' }), makeMangaJob({ chapterId: 2, status: 'error' }), makeMangaJob({ chapterId: 3, status: 'cancelled' })] });
        render(<MangaJobs />);
        expect(screen.queryByRole('button', { name: 'MANAGE' })).not.toBeInTheDocument();
    });

    it('offers RESUME ALL when a download is paused, and not PAUSE ALL', async () => {
        const user = userEvent.setup();
        useMangaStore.setState({ jobs: [makeMangaJob({ chapterId: 6, status: 'paused' })] });
        render(<MangaJobs />);
        expect(screen.queryByRole('button', { name: 'PAUSE ALL' })).not.toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'RESUME ALL' }));
        expect(mock.api.manga.resumeAll).toHaveBeenCalledTimes(1);
        expect(mock.api.manga.pauseAll).not.toHaveBeenCalled();
    });

    it('offers RESUME ALL and not PAUSE ALL in a held queue where the downloads wait, and says they start with it', async () => {
        const user = userEvent.setup();
        useMangaStore.setState({ queueHeld: true, jobs: [makeMangaJob({ chapterId: 5, status: 'queued' })] });
        render(<MangaJobs />);
        expect(screen.queryByRole('button', { name: 'PAUSE ALL' })).not.toBeInTheDocument();
        expect(screen.getByText('The downloads are paused: the chapters that wait start with RESUME ALL.')).toBeInTheDocument();
        expect(screen.getByText('Waiting')).toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'RESUME ALL' }));
        expect(mock.api.manga.resumeAll).toHaveBeenCalledTimes(1);
    });

    it('offers PAUSE ALL in a held queue for a download resumed by itself, and RESUME ALL too', () => {
        useMangaStore.setState({ queueHeld: true, jobs: [makeMangaJob({ chapterId: 1, status: 'running' }), makeMangaJob({ chapterId: 2, status: 'queued' })] });
        render(<MangaJobs />);
        expect(screen.getByRole('button', { name: 'PAUSE ALL' })).toBeEnabled();
        expect(screen.getByRole('button', { name: 'RESUME ALL' })).toBeEnabled();
    });

    it('offers RESUME ALL in a held queue without downloads that wait, and does not say anything about them', () => {
        useMangaStore.setState({ queueHeld: true, jobs: [makeMangaJob({ chapterId: 1, status: 'error' })] });
        render(<MangaJobs />);
        expect(screen.getByRole('button', { name: 'RESUME ALL' })).toBeEnabled();
        expect(screen.queryByRole('button', { name: 'PAUSE ALL' })).not.toBeInTheDocument();
        expect(screen.queryByText(/The downloads are paused/)).not.toBeInTheDocument();
    });

    it('does not say the downloads are paused when the queue is not held', () => {
        useMangaStore.setState({ jobs: [makeMangaJob({ chapterId: 1, status: 'queued' })] });
        render(<MangaJobs />);
        expect(screen.queryByText(/The downloads are paused/)).not.toBeInTheDocument();
    });

    it('offers both when some are going on and some are paused', () => {
        useMangaStore.setState({ jobs: [makeMangaJob({ chapterId: 1, status: 'running' }), makeMangaJob({ chapterId: 2, status: 'paused' })] });
        render(<MangaJobs />);
        expect(screen.getByRole('button', { name: 'PAUSE ALL' })).toBeEnabled();
        expect(screen.getByRole('button', { name: 'RESUME ALL' })).toBeEnabled();
    });

    it.each(['done', 'error', 'cancelled'] as const)('offers neither when the only download is %s', (status) => {
        useMangaStore.setState({ jobs: [makeMangaJob({ chapterId: 1, status })] });
        render(<MangaJobs />);
        expect(screen.queryByRole('button', { name: 'PAUSE ALL' })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'RESUME ALL' })).not.toBeInTheDocument();
    });

    it('can only cancel a download that waits', async () => {
        const user = userEvent.setup();
        useMangaStore.setState({ jobs: [makeMangaJob({ chapterId: 7, status: 'queued' })] });
        render(<MangaJobs />);
        expect(screen.queryByRole('button', { name: 'PAUSE' })).not.toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'CANCEL' }));
        await answerDialog(user, 'Cancel this download?', 'CANCEL');
        expect(mock.api.manga.cancel).toHaveBeenCalledWith(7);
    });

    it('keeps the download when the user goes back or presses Esc', async () => {
        const user = userEvent.setup();
        useMangaStore.setState({ jobs: [makeMangaJob({ chapterId: 7, status: 'queued' })] });
        render(<MangaJobs />);
        await user.click(screen.getByRole('button', { name: 'CANCEL' }));
        await answerDialog(user, 'Cancel this download?', 'BACK');
        await user.click(screen.getByRole('button', { name: 'CANCEL' }));
        await user.keyboard('{Escape}');
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(mock.api.manga.cancel).not.toHaveBeenCalled();
    });

    it.each(['error', 'cancelled'] as const)('retries a download that is %s, and has nothing else to offer', async (status) => {
        const user = userEvent.setup();
        useMangaStore.setState({ jobs: [makeMangaJob({ chapterId: 8, status })] });
        render(<MangaJobs />);
        expect(screen.queryByRole('button', { name: 'CANCEL' })).not.toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'RETRY' }));
        expect(mock.api.manga.retry).toHaveBeenCalledWith(8);
    });

    it('clears the downloads that are over only when there are some', async () => {
        const user = userEvent.setup();
        useMangaStore.setState({ jobs: [makeMangaJob({ chapterId: 1, status: 'running' })] });
        const { rerender } = render(<MangaJobs />);
        expect(screen.queryByRole('button', { name: 'CLEAR FAILED' })).not.toBeInTheDocument();
        useMangaStore.setState({ jobs: [makeMangaJob({ chapterId: 1, status: 'running' }), makeMangaJob({ chapterId: 2, status: 'error' })] });
        rerender(<MangaJobs />);
        await user.click(screen.getByRole('button', { name: 'CLEAR FAILED' }));
        expect(mock.api.manga.clearFinished).not.toHaveBeenCalled();
        expect(within(confirmDialog('Clear the failed ones?')).getByText('Only the list goes. Files already saved stay on the disk.')).toBeInTheDocument();
        await answerDialog(user, 'Clear the failed ones?', 'CLEAR FAILED');
        expect(mock.api.manga.clearFinished).toHaveBeenCalledTimes(1);
        expect(useMangaStore.getState().jobs.map((job) => {
            return job.chapterId;
        })).toEqual([1]);
    });
});

describe('MangaJobs clearing the failed ones', () => {
    it.each(['error', 'cancelled'] as const)('offers CLEAR FAILED for a download that is %s, and no button called CLEAR FINISHED', (status) => {
        useMangaStore.setState({ jobs: [makeMangaJob({ chapterId: 3, status })] });
        render(<MangaJobs />);
        expect(screen.getByRole('button', { name: 'CLEAR FAILED' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'CLEAR FINISHED' })).not.toBeInTheDocument();
    });

    it('asks to clear the failed ones, and keeps the list when the answer is to go back', async () => {
        const user = userEvent.setup();
        useMangaStore.setState({ jobs: [makeMangaJob({ chapterId: 3, status: 'cancelled' })] });
        render(<MangaJobs />);
        await user.click(screen.getByRole('button', { name: 'CLEAR FAILED' }));
        await answerDialog(user, 'Clear the failed ones?', 'KEEP');
        expect(mock.api.manga.clearFinished).not.toHaveBeenCalled();
        expect(useMangaStore.getState().jobs.map((job) => {
            return job.chapterId;
        })).toEqual([3]);
    });

    it('shows the next automatic retry time and STOP RETRIES only for failed downloads with automatic retries, and hides CLEAR FAILED when nothing else is finished', async () => {
        const user = userEvent.setup();
        const nextAt = Date.UTC(2026, 5, 10, 15, 30);
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, language: 'en', timeZone: 'UTC' } });
        useMangaStore.setState({
            jobs: [
                makeMangaJob({
                    chapterId: 11,
                    chapterName: 'Auto Chapter',
                    status: 'error',
                    error: { code: 'REQUEST_FAILED', message: 'timeout' },
                    autoRetry: { nextAt, attempt: 2, max: 24 }
                })
            ]
        });
        const { rerender } = render(<MangaJobs />);
        const expectedTime = formatShortTime(nextAt, 'en', 'UTC');
        expect(screen.getByTestId('manga-job-auto-retry')).toHaveTextContent(`Next automatic retry at ${expectedTime} (2/24)`);
        expect(screen.queryByRole('button', { name: 'CLEAR FAILED' })).not.toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'STOP RETRIES' }));
        expect(mock.api.manga.stopAutoRetry).toHaveBeenCalledWith(11);

        act(() => {
            useMangaStore.setState({
                jobs: [
                    makeMangaJob({ chapterId: 12, chapterName: 'Manual Failed', status: 'error', error: { code: 'REQUEST_FAILED', message: 'timeout' } }),
                    makeMangaJob({ chapterId: 13, chapterName: 'Manual Cancelled', status: 'cancelled' })
                ]
            });
        });
        rerender(<MangaJobs />);
        expect(screen.queryByTestId('manga-job-auto-retry')).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'STOP RETRIES' })).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'CLEAR FAILED' })).toBeInTheDocument();
    });

    it('shows the held notice when the queue is paused and an automatic retry is pending', () => {
        useMangaStore.setState({
            queueHeld: true,
            jobs: [
                makeMangaJob({
                    chapterId: 14,
                    status: 'error',
                    error: { code: 'REQUEST_FAILED', message: 'timeout' },
                    autoRetry: { nextAt: Date.UTC(2026, 5, 10, 16, 0), attempt: 1, max: 24 }
                })
            ]
        });
        render(<MangaJobs />);
        expect(screen.getByText('The downloads are paused: the chapters that wait start with RESUME ALL.')).toBeInTheDocument();
    });
});

describe('MangaJobs trying the failed ones again', () => {
    it('counts the downloads that failed or were cancelled on a button that tries them all again', async () => {
        const user = userEvent.setup();
        useMangaStore.setState({
            jobs: [
                makeMangaJob({ chapterId: 1, status: 'error' }),
                makeMangaJob({ chapterId: 2, status: 'cancelled' }),
                makeMangaJob({ chapterId: 3, status: 'running' }),
                makeMangaJob({ chapterId: 4, status: 'queued' })
            ]
        });
        render(<MangaJobs />);
        await user.click(screen.getByRole('button', { name: 'RETRY FAILED (2)' }));
        expect(mock.api.manga.retry.mock.calls).toEqual([[1], [2]]);
    });

    it('has no such button when nothing failed', () => {
        useMangaStore.setState({ jobs: [makeMangaJob({ chapterId: 3, status: 'running' }), makeMangaJob({ chapterId: 4, status: 'paused' })] });
        render(<MangaJobs />);
        expect(screen.queryByRole('button', { name: /RETRY FAILED/ })).not.toBeInTheDocument();
    });
});

describe('MangaJobs: the chapter downloading', () => {
    function heroValues(hero: HTMLElement): Array<string | null> {
        return [...hero.querySelectorAll('.download-hero__value')].map((element) => {
            return element.getAttribute('data-text');
        });
    }

    it('shows the running chapter big at the top, with the pages and the cover of the manga of the library', () => {
        useMangaStore.setState({
            jobs: [makeMangaJob({ chapterId: 1, mangaId: 4, status: 'running', mangaTitle: 'One Piece', chapterName: 'Romance Dawn', pagesDone: 5, pageCount: 20, percent: 25 }), makeMangaJob({ chapterId: 2, status: 'queued' })],
            library: [{ ...makeLibraryManga([], { id: 4, thumbnailUrl: 'https://img/op.jpg' }) }]
        });
        render(<MangaJobs />);
        const hero = screen.getByTestId('download-hero');
        expect(hero.querySelector('.download-hero__title')).toHaveAttribute('data-text', 'One Piece');
        expect(hero.querySelector('.download-hero__detail')).toHaveAttribute('data-text', 'Romance Dawn · 5 of 20 pages');
        expect(hero.querySelector('.download-hero__art img')).toHaveAttribute('src', 'https://img/op.jpg');
        expect(hero.querySelector('.speed-graph')).toBeNull();
        expect(heroValues(hero)).toEqual(['—', '—']);
        expect(hero.querySelector('.download-hero__next')).toHaveTextContent('UP NEXT: 1');
    });

    it('shows the speed and the time left of the running chapter, with the graph of the speed', () => {
        useMangaStore.setState({ jobs: [makeMangaJob({ status: 'running', bytesPerSecond: 1.4 * 1024 * 1024, etaSeconds: 192 })], library: [] });
        render(<MangaJobs />);
        const hero = screen.getByTestId('download-hero');
        expect(heroValues(hero)).toEqual(['1.4 MiB/s', '03:12']);
        expect(within(hero).getByRole('img', { name: 'Speed of the last minute', hidden: true })).toBeInTheDocument();
    });

    it('writes a time left of more than an hour with the hours, and a slow speed in bytes', () => {
        useMangaStore.setState({ jobs: [makeMangaJob({ status: 'running', bytesPerSecond: 512, etaSeconds: 3849.6 })], library: [] });
        render(<MangaJobs />);
        expect(heroValues(screen.getByTestId('download-hero'))).toEqual(['512 B/s', '1:04:09']);
    });

    it('shows the speed alone while the time left is not known', () => {
        useMangaStore.setState({ jobs: [makeMangaJob({ status: 'running', bytesPerSecond: 0, etaSeconds: null })], library: [] });
        render(<MangaJobs />);
        expect(heroValues(screen.getByTestId('download-hero'))).toEqual(['0 B/s', '—']);
    });

    it('shows the speed and the time left only at the top, not on the card of the chapter', () => {
        useMangaStore.setState({ jobs: [makeMangaJob({ status: 'running', bytesPerSecond: 2048, etaSeconds: 30 })], library: [] });
        render(<MangaJobs />);
        const card = screen.getByTestId('manga-job');
        expect(within(card).queryByText('2.0 KiB/s')).not.toBeInTheDocument();
        expect(within(card).queryByText('00:30')).not.toBeInTheDocument();
        expect(heroValues(screen.getByTestId('download-hero'))).toEqual(['2.0 KiB/s', '00:30']);
    });

    it('says only the chapter while its pages are not known, and draws no cover when the manga is not in the library', () => {
        useMangaStore.setState({ jobs: [makeMangaJob({ status: 'running', chapterName: 'Romance Dawn', pageCount: 0 })], library: [] });
        render(<MangaJobs />);
        const hero = screen.getByTestId('download-hero');
        expect(hero.querySelector('.download-hero__detail')).toHaveAttribute('data-text', 'Romance Dawn');
        expect(hero.querySelector('.download-hero__art .cover--none')).not.toBeNull();
    });

    it('has no banner while no chapter downloads', () => {
        useMangaStore.setState({ jobs: [makeMangaJob({ status: 'queued' })] });
        render(<MangaJobs />);
        expect(screen.queryByTestId('download-hero')).not.toBeInTheDocument();
    });
});

describe('MangaJobs with a long queue', () => {
    let observers: ObservedEnd[] = [];

    beforeEach(() => {
        observers = stubIntersectionObserver();
        useMangaStore.setState({
            jobs: Array.from({ length: 70 }, (_unused, index) => {
                return makeMangaJob({ chapterId: index + 1, status: 'queued', chapterName: `Chapter ${String(index + 1)}` });
            })
        });
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    function headings(): Array<string | null> {
        return screen.getAllByTestId('manga-job').map((job) => {
            return within(job).getByRole('heading', { level: 3 }).textContent;
        });
    }

    it('draws the first 60 downloads, counts all of them, and draws the others when the end of the list comes into view', () => {
        render(<MangaJobs />);
        expect(headings()).toEqual(
            Array.from({ length: 60 }, (_unused, index) => {
                return `One Piece · Chapter ${String(index + 1)}`;
            })
        );
        expect(screen.getByText('DOWNLOADS (70)', { selector: '.section-label' })).toBeInTheDocument();
        expect(screen.getByTestId('list-more')).toBeInTheDocument();
        seeEnd(observers);
        expect(headings()).toEqual(
            Array.from({ length: 70 }, (_unused, index) => {
                return `One Piece · Chapter ${String(index + 1)}`;
            })
        );
        expect(screen.queryByTestId('list-more')).not.toBeInTheDocument();
    });
});

describe('MangaJobs cards out of sight', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('watches no card, since no card has an animation that would have to wait while it is out of sight', () => {
        const watched = stubCardObserver();
        useMangaStore.setState({
            jobs: [makeMangaJob({ chapterId: 1, chapterName: 'Chapter 1', status: 'running' }), makeMangaJob({ chapterId: 2, chapterName: 'Chapter 2', status: 'queued' })]
        });
        render(<MangaJobs />);
        const cards = screen.getAllByTestId('manga-job');
        expect(watched.targets.filter((target) => {
            return cards.includes(target as HTMLElement);
        })).toEqual([]);
        cards.forEach((card) => {
            expect(card).not.toHaveAttribute('data-offscreen');
        });
    });
});
