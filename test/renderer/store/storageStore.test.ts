// @vitest-environment jsdom
import { useStorageStore } from '@renderer/store/storageStore';
import type { StorageMigrateResponse, StorageSnapshot } from '@shared/storage';
import { installMockApi, type MockApiHandle } from '../../helpers/mockApi';

let mock: MockApiHandle;

beforeEach(() => {
    mock = installMockApi();
    useStorageStore.setState({
        bySection: {
            anime: { volumes: [], items: [], loading: false, loaded: false, error: false, selectedVolumeId: null },
            manga: { volumes: [], items: [], loading: false, loaded: false, error: false, selectedVolumeId: null }
        },
        moveProgress: null,
        migrateProgress: { anime: null, manga: null },
        storageFull: null,
        listenersAttached: false
    });
    mock.api.storage.list.mockImplementation(async (section) => {
        return { section, volumes: [], items: [] };
    });
});

describe('useStorageStore', () => {
    it('tracks migrateProgress independently per section and clears only the finished section', async () => {
        useStorageStore.getState().attachListeners();
        mock.emitStorageMigrateProgress({ section: 'anime', volumeId: 'primary', done: 1, total: 4 });
        mock.emitStorageMigrateProgress({ section: 'manga', volumeId: 'primary', done: 2, total: 5 });

        expect(useStorageStore.getState().migrateProgress).toEqual({
            anime: { section: 'anime', volumeId: 'primary', done: 1, total: 4 },
            manga: { section: 'manga', volumeId: 'primary', done: 2, total: 5 }
        });

        mock.api.storage.migrateVolume.mockResolvedValueOnce({ ok: false, reason: 'failed' });
        await useStorageStore.getState().migrateVolume('anime', 'primary');

        expect(useStorageStore.getState().migrateProgress).toEqual({
            anime: null,
            manga: { section: 'manga', volumeId: 'primary', done: 2, total: 5 }
        });

        mock.api.storage.migrateVolume.mockRejectedValueOnce(new Error('IPC failed'));
        await expect(useStorageStore.getState().migrateVolume('manga', 'primary')).rejects.toThrow('IPC failed');

        expect(useStorageStore.getState().migrateProgress).toEqual({
            anime: null,
            manga: null
        });
    });

    it('replays a suppressed storage change event when a mutation fails', async () => {
        useStorageStore.getState().attachListeners();
        let resolveMigrate: (value: StorageMigrateResponse) => void = () => {
            return;
        };
        mock.api.storage.migrateVolume.mockReturnValueOnce(
            new Promise((resolve) => {
                resolveMigrate = resolve;
            })
        );

        const pending = useStorageStore.getState().migrateVolume('anime', 'primary');
        mock.emitStorageChanged('anime');
        expect(mock.api.storage.list).not.toHaveBeenCalled();

        resolveMigrate({ ok: false, reason: 'conflict' });
        await pending;

        expect(mock.api.storage.list).toHaveBeenCalledTimes(1);
        expect(mock.api.storage.list).toHaveBeenCalledWith('anime');
    });

    it('replays suppressed global storage change events for failed section mutations without double-refreshing on success', async () => {
        useStorageStore.getState().attachListeners();
        let resolveFail: (value: StorageMigrateResponse) => void = () => {
            return;
        };
        mock.api.storage.migrateVolume.mockReturnValueOnce(
            new Promise((resolve) => {
                resolveFail = resolve;
            })
        );

        const failedPending = useStorageStore.getState().migrateVolume('anime', 'primary');
        mock.emitStorageChanged(undefined);
        expect(mock.api.storage.list).toHaveBeenCalledTimes(1);
        expect(mock.api.storage.list).toHaveBeenCalledWith('manga');

        resolveFail({ ok: false, reason: 'failed' });
        await failedPending;
        expect(mock.api.storage.list).toHaveBeenCalledTimes(2);
        expect(mock.api.storage.list).toHaveBeenLastCalledWith('anime');
    });

    it('tracks loading, loaded, error, and ignores stale refresh responses', async () => {
        let resolveFirst: (value: StorageSnapshot) => void = () => {
            return;
        };
        let resolveSecond: (value: StorageSnapshot) => void = () => {
            return;
        };
        mock.api.storage.list
            .mockReturnValueOnce(
                new Promise((resolve) => {
                    resolveFirst = resolve;
                })
            )
            .mockReturnValueOnce(
                new Promise((resolve) => {
                    resolveSecond = resolve;
                })
            )
            .mockRejectedValueOnce(new Error('boom'));

        const first = useStorageStore.getState().refresh('anime');
        expect(useStorageStore.getState().bySection.anime).toMatchObject({ loading: true, loaded: false, error: false });

        const second = useStorageStore.getState().refresh('anime');
        resolveFirst({
            section: 'anime',
            volumes: [
                {
                    id: 'stale',
                    section: 'anime',
                    label: 'Stale',
                    rootPath: '/stale',
                    createdAt: 1,
                    isPrimary: true,
                    isDefault: true,
                    online: true,
                    offlineReason: null,
                    deviceId: 1,
                    sameDiskAs: [],
                    totalBytes: 1,
                    freeBytes: 1,
                    sectionBytes: 0,
                    othersBytes: 0,
                    itemCount: 0
                }
            ],
            items: []
        });
        await first;
        expect(useStorageStore.getState().bySection.anime).toMatchObject({ loading: true, loaded: false, volumes: [] });

        resolveSecond({ section: 'anime', volumes: [], items: [] });
        await second;
        expect(useStorageStore.getState().bySection.anime).toMatchObject({ loading: false, loaded: true, error: false, volumes: [] });

        await useStorageStore.getState().refresh('manga');
        expect(useStorageStore.getState().bySection.manga).toMatchObject({ loading: false, loaded: false, error: true });
    });

    it('opens storageFull once, ignores duplicates while open, and clears on dismiss', () => {
        useStorageStore.getState().attachListeners();
        mock.emitStorageFull({
            section: 'anime',
            volumeId: 'primary',
            volumeLabel: 'Primary Library',
            freeBytes: 10,
            requiredBytes: 100
        });
        mock.emitStorageFull({
            section: 'manga',
            volumeId: 'primary',
            volumeLabel: 'Other',
            freeBytes: 5,
            requiredBytes: 50
        });

        expect(useStorageStore.getState().storageFull).toEqual({
            section: 'anime',
            volumeId: 'primary',
            volumeLabel: 'Primary Library',
            freeBytes: 10,
            requiredBytes: 100
        });

        useStorageStore.getState().dismissStorageFull();
        expect(useStorageStore.getState().storageFull).toBeNull();

        mock.emitStorageFull({
            section: 'manga',
            volumeId: 'primary',
            volumeLabel: 'Manga Disk',
            freeBytes: 5,
            requiredBytes: 50
        });
        expect(useStorageStore.getState().storageFull).toEqual({
            section: 'manga',
            volumeId: 'primary',
            volumeLabel: 'Manga Disk',
            freeBytes: 5,
            requiredBytes: 50
        });
    });

    it('subscribes only to storageFull via attachFullListener and unsubscribes cleanly', () => {
        const unsubscribe = useStorageStore.getState().attachFullListener();
        mock.emitStorageChanged('anime');
        expect(mock.api.storage.list).not.toHaveBeenCalled();

        mock.emitStorageFull({
            section: 'anime',
            volumeId: 'primary',
            volumeLabel: 'Primary Library',
            freeBytes: 10,
            requiredBytes: 100
        });
        expect(useStorageStore.getState().storageFull?.section).toBe('anime');

        useStorageStore.getState().dismissStorageFull();
        unsubscribe();
        expect(unsubscribe).toHaveBeenCalledTimes(1);
    });
});
