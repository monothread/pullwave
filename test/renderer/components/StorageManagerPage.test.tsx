// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { StorageSnapshot } from '@shared/storage';
import { StorageManagerPage } from '@renderer/components/StorageManagerPage';
import { useStorageStore } from '@renderer/store/storageStore';
import { installMockApi, type MockApiHandle } from '../../helpers/mockApi';

let mock: MockApiHandle;

const ANIME_SNAPSHOT: StorageSnapshot = {
    section: 'anime',
    volumes: [
        {
            id: 'primary',
            section: 'anime',
            label: 'Primary Library',
            rootPath: '/home/user/Downloads/Pullwave Anime',
            createdAt: 1,
            isPrimary: true,
            isDefault: true,
            online: true,
            offlineReason: null,
            deviceId: 100,
            sameDiskAs: [],
            totalBytes: 1000,
            freeBytes: 500,
            sectionBytes: 200,
            othersBytes: 300,
            itemCount: 1
        },
        {
            id: 'usb-1',
            section: 'anime',
            label: 'USB Stick',
            rootPath: '/media/user/USB',
            createdAt: 2,
            isPrimary: false,
            isDefault: false,
            online: false,
            offlineReason: 'marker-missing',
            deviceId: null,
            sameDiskAs: [],
            totalBytes: 0,
            freeBytes: 0,
            sectionBytes: 0,
            othersBytes: 0,
            itemCount: 1
        }
    ],
    items: [
        {
            section: 'anime',
            id: 1,
            title: 'Frieren',
            volumeId: 'primary',
            volumeIds: ['primary'],
            volumeLabel: 'Primary Library',
            folderPath: '/home/user/Downloads/Pullwave Anime/Frieren',
            fileCount: 12,
            sizeBytes: 200,
            status: 'ok',
            hasOfflineFiles: false,
            hasMissingFiles: false,
            isMixedVolumes: false
        },
        {
            section: 'anime',
            id: 2,
            title: 'Lost Show',
            volumeId: 'usb-1',
            volumeIds: ['usb-1'],
            volumeLabel: 'USB Stick',
            folderPath: '/media/user/USB/Lost Show',
            fileCount: 1,
            sizeBytes: 80,
            status: 'offline',
            hasOfflineFiles: true,
            hasMissingFiles: false,
            isMixedVolumes: false
        }
    ]
};

beforeEach(() => {
    mock = installMockApi();
    useStorageStore.setState({
        bySection: {
            anime: { volumes: [], items: [], loading: false, loaded: false, selectedVolumeId: null },
            manga: { volumes: [], items: [], loading: false, loaded: false, selectedVolumeId: null }
        },
        moveProgress: null,
        listenersAttached: false
    });
    mock.api.storage.list.mockImplementation(async (section) => {
        if (section === 'manga') {
            return { section: 'manga', volumes: [], items: [] };
        }
        return ANIME_SNAPSHOT;
    });
});

describe('StorageManagerPage', () => {
    it('renders only anime actions and items when scoped to anime', async () => {
        const user = userEvent.setup();
        render(<StorageManagerPage scope="anime" onBack={vi.fn()} />);

        await waitFor(() => {
            expect(screen.getByTestId('storage-volume-primary')).toBeInTheDocument();
        });
        expect(screen.getByRole('button', { name: 'SCAN ANIME' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'SCAN MANGA' })).not.toBeInTheDocument();
        expect(screen.getByText('Frieren')).toBeInTheDocument();
        expect(screen.getByText(/marker file is missing/i)).toBeInTheDocument();

        await user.click(screen.getByRole('button', { name: 'USB Stick' }));
        expect(screen.getByText('Lost Show')).toBeInTheDocument();
        expect(screen.getByText(/1 file · 80 B · USB Stick/)).toBeInTheDocument();
        expect(screen.getByTestId('storage-reconnect-usb-1')).toBeInTheDocument();
    });

    it('calls addVolume with section and optional label', async () => {
        const user = userEvent.setup();
        mock.api.storage.addVolume.mockResolvedValue({
            ok: true,
            volume: { ...ANIME_SNAPSHOT.volumes[1]!, id: 'disk-2', label: 'Extra SSD', online: true, offlineReason: null },
            reconnected: false,
            existingMarker: false
        });
        render(<StorageManagerPage scope="anime" onBack={vi.fn()} />);
        await waitFor(() => {
            expect(screen.getByTestId('storage-add-volume')).toBeInTheDocument();
        });

        await user.type(screen.getByPlaceholderText('Disk label (optional)'), 'Extra SSD');
        await user.click(screen.getByTestId('storage-add-volume'));

        await waitFor(() => {
            expect(mock.api.storage.addVolume).toHaveBeenCalledWith('anime', 'Extra SSD');
        });
        expect(screen.getByTestId('storage-notice')).toHaveTextContent('Added disk "Extra SSD".');
    });

    it('moves an online item to another online volume', async () => {
        const user = userEvent.setup();
        const onlineSnapshot: StorageSnapshot = {
            section: 'anime',
            volumes: [
                ANIME_SNAPSHOT.volumes[0]!,
                { ...ANIME_SNAPSHOT.volumes[1]!, online: true, offlineReason: null, freeBytes: 900, totalBytes: 1000 }
            ],
            items: [ANIME_SNAPSHOT.items[0]!]
        };
        mock.api.storage.list.mockResolvedValue(onlineSnapshot);
        mock.api.storage.moveItem.mockResolvedValue({ ok: true, section: 'anime', itemId: 1, files: 12, toVolumeId: 'usb-1' });

        render(<StorageManagerPage scope="anime" onBack={vi.fn()} />);
        await waitFor(() => {
            expect(screen.getByTestId('storage-move-anime-1')).toBeInTheDocument();
        });

        await user.click(screen.getByTestId('storage-move-anime-1'));

        await waitFor(() => {
            expect(mock.api.storage.moveItem).toHaveBeenCalledWith('anime', 1, 'usb-1');
        });
        expect(screen.getByTestId('storage-notice')).toHaveTextContent('Moved "Frieren" to "USB Stick" (12 files).');
    });

    it('allows purging lost entries on an offline volume after confirmation', async () => {
        const user = userEvent.setup();
        mock.api.storage.purgeItem.mockResolvedValue({ ok: true });
        render(<StorageManagerPage scope="anime" onBack={vi.fn()} />);

        await waitFor(() => {
            expect(screen.getByTestId('storage-volume-usb-1')).toBeInTheDocument();
        });
        await user.click(screen.getByRole('button', { name: 'USB Stick' }));
        await user.click(screen.getByRole('button', { name: 'Remove Lost Show from library' }));
        await user.click(screen.getByRole('button', { name: 'REMOVE ENTRY' }));

        await waitFor(() => {
            expect(mock.api.storage.purgeItem).toHaveBeenCalledWith('anime', 2);
        });
        expect(screen.getByTestId('storage-notice')).toHaveTextContent('Removed "Lost Show" from library.');
    });

    it('uses cancel label inside inline rename editor', async () => {
        const user = userEvent.setup();
        render(<StorageManagerPage scope="anime" onBack={vi.fn()} />);
        await waitFor(() => {
            expect(screen.getByTestId('storage-volume-primary')).toBeInTheDocument();
        });
        await user.click(screen.getAllByRole('button', { name: 'RENAME' })[0]!);
        expect(screen.getByRole('button', { name: 'CANCEL' })).toBeInTheDocument();
    });

    it('invokes onBack and renders manga title when scoped to manga', async () => {
        const user = userEvent.setup();
        const onBack = vi.fn();
        render(<StorageManagerPage scope="manga" onBack={onBack} />);
        await waitFor(() => {
            expect(screen.getByTestId('storage-manager-page')).toBeInTheDocument();
        });
        expect(screen.getByText('Manga Storage & Disks')).toBeInTheDocument();

        await user.click(screen.getByRole('button', { name: '← BACK' }));
        expect(onBack).toHaveBeenCalledTimes(1);
    });

    it('shows required and free bytes when moving fails with no-space', async () => {
        const user = userEvent.setup();
        const onlineSnapshot: StorageSnapshot = {
            section: 'anime',
            volumes: [
                ANIME_SNAPSHOT.volumes[0]!,
                { ...ANIME_SNAPSHOT.volumes[1]!, online: true, offlineReason: null, freeBytes: 100, totalBytes: 1000 }
            ],
            items: [ANIME_SNAPSHOT.items[0]!]
        };
        mock.api.storage.list.mockResolvedValue(onlineSnapshot);
        mock.api.storage.moveItem.mockResolvedValue({ ok: false, reason: 'no-space', requiredBytes: 500, freeBytes: 100 });

        render(<StorageManagerPage scope="anime" onBack={vi.fn()} />);
        await waitFor(() => {
            expect(screen.getByTestId('storage-move-anime-1')).toBeInTheDocument();
        });

        await user.click(screen.getByTestId('storage-move-anime-1'));
        await waitFor(() => {
            expect(screen.getByTestId('storage-notice')).toHaveTextContent('Not enough free space');
        });
        expect(screen.getByTestId('storage-notice')).toHaveTextContent('100 B / 500 B');
    });

    it('shows mixed-volume items only on volumes that hold their files', async () => {
        const user = userEvent.setup();
        const threeDisks: StorageSnapshot = {
            section: 'anime',
            volumes: [
                ANIME_SNAPSHOT.volumes[0]!,
                { ...ANIME_SNAPSHOT.volumes[1]!, online: true, offlineReason: null, freeBytes: 500, totalBytes: 1000 },
                { ...ANIME_SNAPSHOT.volumes[1]!, id: 'disk-3', label: 'Disk 3', online: true, offlineReason: null, freeBytes: 500, totalBytes: 1000, itemCount: 0 }
            ],
            items: [
                {
                    ...ANIME_SNAPSHOT.items[0]!,
                    volumeId: 'primary',
                    volumeIds: ['primary', 'usb-1'],
                    isMixedVolumes: true
                }
            ]
        };
        mock.api.storage.list.mockResolvedValue(threeDisks);
        render(<StorageManagerPage scope="anime" onBack={vi.fn()} />);

        await waitFor(() => {
            expect(screen.getByText('Frieren')).toBeInTheDocument();
        });
        await user.click(screen.getByRole('button', { name: 'Disk 3' }));
        expect(screen.queryByText('Frieren')).not.toBeInTheDocument();
    });

    it('selects a volume when clicking the card body and renders item count as a badge', async () => {
        const user = userEvent.setup();
        render(<StorageManagerPage scope="anime" onBack={vi.fn()} />);

        await waitFor(() => {
            expect(screen.getByTestId('storage-volume-usb-1')).toBeInTheDocument();
        });

        const primaryCard = screen.getByTestId('storage-volume-primary');
        const usbCard = screen.getByTestId('storage-volume-usb-1');
        expect(within(primaryCard).getByText('1 ANIME')).toBeInTheDocument();
        expect(within(primaryCard).queryByRole('button', { name: '1 ANIME' })).not.toBeInTheDocument();
        expect(within(primaryCard).getByRole('button', { name: 'Primary Library' })).toHaveAttribute('aria-pressed', 'true');
        expect(within(usbCard).getByRole('button', { name: 'USB Stick' })).toHaveAttribute('aria-pressed', 'false');

        await user.click(within(usbCard).getByText('/media/user/USB'));

        expect(within(usbCard).getByRole('button', { name: 'USB Stick' })).toHaveAttribute('aria-pressed', 'true');
        expect(within(primaryCard).getByRole('button', { name: 'Primary Library' })).toHaveAttribute('aria-pressed', 'false');
        expect(screen.getByText('Lost Show')).toBeInTheDocument();
    });

    it('does not change the selected volume when clicking action buttons or renaming on another card', async () => {
        const user = userEvent.setup();
        render(<StorageManagerPage scope="anime" onBack={vi.fn()} />);

        await waitFor(() => {
            expect(screen.getByTestId('storage-volume-usb-1')).toBeInTheDocument();
        });

        const primaryCard = screen.getByTestId('storage-volume-primary');
        const usbCard = screen.getByTestId('storage-volume-usb-1');
        expect(within(primaryCard).getByRole('button', { name: 'Primary Library' })).toHaveAttribute('aria-pressed', 'true');

        await user.click(within(usbCard).getByRole('button', { name: 'RENAME' }));
        expect(within(primaryCard).getByRole('button', { name: 'Primary Library' })).toHaveAttribute('aria-pressed', 'true');
        expect(screen.getByText('Frieren')).toBeInTheDocument();

        const renameInput = within(usbCard).getByRole('textbox', { name: 'RENAME' });
        await user.click(renameInput);
        expect(within(primaryCard).getByRole('button', { name: 'Primary Library' })).toHaveAttribute('aria-pressed', 'true');
    });

    it('rechecks an offline volume from its card and reports when it comes back online or stays offline', async () => {
        const user = userEvent.setup();
        render(<StorageManagerPage scope="anime" onBack={vi.fn()} />);

        await waitFor(() => {
            expect(screen.getByTestId('storage-check-usb-1')).toBeInTheDocument();
        });

        await user.click(screen.getByTestId('storage-check-usb-1'));
        await waitFor(() => {
            expect(screen.getByTestId('storage-notice')).toHaveTextContent('Disk "USB Stick" is still offline.');
        });
        expect(screen.getByTestId('storage-notice')).toHaveTextContent(/marker file is missing/i);

        const backOnlineSnapshot: StorageSnapshot = {
            ...ANIME_SNAPSHOT,
            volumes: [
                ANIME_SNAPSHOT.volumes[0]!,
                { ...ANIME_SNAPSHOT.volumes[1]!, online: true, offlineReason: null, totalBytes: 1000, freeBytes: 500 }
            ]
        };
        mock.api.storage.list.mockResolvedValueOnce(backOnlineSnapshot);
        await user.click(screen.getByTestId('storage-check-usb-1'));
        await waitFor(() => {
            expect(screen.getByTestId('storage-notice')).toHaveTextContent('Disk "USB Stick" is back online.');
        });
        expect(screen.queryByTestId('storage-check-usb-1')).not.toBeInTheDocument();
        expect(screen.queryByTestId('storage-reconnect-usb-1')).not.toBeInTheDocument();
    });
});
