// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StorageFullDialog } from '@renderer/components/StorageFullDialog';
import { useAnimeStore } from '@renderer/store/animeStore';
import { useAppStore } from '@renderer/store/appStore';
import { useMangaStore } from '@renderer/store/mangaStore';
import { useStorageStore } from '@renderer/store/storageStore';
import { makeStatus } from '../../helpers/animeFixtures';
import { makeMangaStatus } from '../../helpers/mangaFixtures';

const initialAnimeStatus = useAnimeStore.getState().status;
const initialMangaStatus = useMangaStore.getState().status;

beforeEach(() => {
    useStorageStore.setState({ storageFull: null });
    useAppStore.setState({ tab: 'home' });
    useAnimeStore.setState({ status: makeStatus({ supported: true }) });
    useMangaStore.setState({ status: makeMangaStatus({ supported: true }) });
});

afterEach(() => {
    useAnimeStore.setState({ status: initialAnimeStatus });
    useMangaStore.setState({ status: initialMangaStatus });
});

describe('StorageFullDialog', () => {
    it('renders nothing when storageFull is null', () => {
        render(<StorageFullDialog />);
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('opens anime Manage Disks & Storage and dismisses when clicking the primary button', async () => {
        const user = userEvent.setup();
        const openAnimeStorage = vi.fn();
        const originalOpen = useAnimeStore.getState().openStorage;
        useAnimeStore.setState({ openStorage: openAnimeStorage });
        try {
            act(() => {
                useStorageStore.setState({
                    storageFull: {
                        section: 'anime',
                        volumeId: 'primary',
                        volumeLabel: 'Primary Library',
                        freeBytes: 10 * 1024 * 1024,
                        requiredBytes: 100 * 1024 * 1024
                    }
                });
            });
            render(<StorageFullDialog />);

            expect(screen.getByRole('dialog')).toBeInTheDocument();
            expect(screen.getByText('Not enough disk space')).toBeInTheDocument();
            expect(screen.getByText(/Primary Library/)).toHaveTextContent('10.0 MiB free, minimum 100.0 MiB');

            await user.click(screen.getByRole('button', { name: 'MANAGE DISKS & STORAGE' }));

            expect(useAppStore.getState().tab).toBe('anime');
            expect(openAnimeStorage).toHaveBeenCalledTimes(1);
            expect(useStorageStore.getState().storageFull).toBeNull();
        } finally {
            useAnimeStore.setState({ openStorage: originalOpen });
        }
    });

    it('opens manga Manage Disks & Storage and supports unknown free bytes', async () => {
        const user = userEvent.setup();
        const openMangaStorage = vi.fn();
        const originalOpen = useMangaStore.getState().openStorage;
        useMangaStore.setState({ openStorage: openMangaStorage });
        try {
            act(() => {
                useStorageStore.setState({
                    storageFull: {
                        section: 'manga',
                        volumeId: 'primary',
                        volumeLabel: 'Manga Disk',
                        freeBytes: 1024,
                        requiredBytes: null
                    }
                });
            });
            render(<StorageFullDialog />);

            expect(screen.getByText('The disk "Manga Disk" ran out of space. Add a new disk to continue.')).toBeInTheDocument();

            await user.click(screen.getByRole('button', { name: 'MANAGE DISKS & STORAGE' }));

            expect(useAppStore.getState().tab).toBe('manga');
            expect(openMangaStorage).toHaveBeenCalledTimes(1);
            expect(useStorageStore.getState().storageFull).toBeNull();
        } finally {
            useMangaStore.setState({ openStorage: originalOpen });
        }
    });

    it('renders manga known bytes message and dismisses without navigating when clicking CLOSE', async () => {
        const user = userEvent.setup();
        useStorageStore.setState({
            storageFull: {
                section: 'manga',
                volumeId: 'primary',
                volumeLabel: 'Manga Disk',
                freeBytes: 5 * 1024 * 1024,
                requiredBytes: 50 * 1024 * 1024
            }
        });
        render(<StorageFullDialog />);

        expect(screen.getByText(/Manga Disk/)).toHaveTextContent('5.0 MiB free, minimum 50.0 MiB');

        await user.click(screen.getByRole('button', { name: 'CLOSE' }));

        expect(useAppStore.getState().tab).toBe('home');
        expect(useStorageStore.getState().storageFull).toBeNull();
    });

    it('does not switch to an unsupported section when confirming', async () => {
        const user = userEvent.setup();
        const openAnimeStorage = vi.fn();
        const originalOpen = useAnimeStore.getState().openStorage;
        useAnimeStore.setState({ status: makeStatus({ supported: false }), openStorage: openAnimeStorage });
        try {
            useStorageStore.setState({
                storageFull: {
                    section: 'anime',
                    volumeId: 'primary',
                    volumeLabel: 'Primary Library',
                    freeBytes: 1,
                    requiredBytes: 100 * 1024 * 1024
                }
            });
            render(<StorageFullDialog />);

            await user.click(screen.getByRole('button', { name: 'MANAGE DISKS & STORAGE' }));

            expect(useAppStore.getState().tab).toBe('home');
            expect(openAnimeStorage).not.toHaveBeenCalled();
            expect(useStorageStore.getState().storageFull).toBeNull();
        } finally {
            useAnimeStore.setState({ openStorage: originalOpen });
        }
    });
});
