// @vitest-environment jsdom
import { useStorageStore } from '@renderer/store/storageStore';
import type { StorageMigrateResponse } from '@shared/storage';
import { installMockApi, type MockApiHandle } from '../../helpers/mockApi';

let mock: MockApiHandle;

beforeEach(() => {
    mock = installMockApi();
    useStorageStore.setState({
        bySection: {
            anime: { volumes: [], items: [], loading: false, loaded: false, selectedVolumeId: null },
            manga: { volumes: [], items: [], loading: false, loaded: false, selectedVolumeId: null }
        },
        moveProgress: null,
        migrateProgress: { anime: null, manga: null },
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
});
