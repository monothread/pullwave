import { create } from 'zustand';
import type {
    StorageAddResponse,
    StorageFullEvent,
    StorageImportResult,
    StorageItemSummary,
    StorageMigrateProgress,
    StorageMigrateResponse,
    StorageMoveProgress,
    StorageMoveResponse,
    StoragePurgeItemResponse,
    StorageReconnectResponse,
    StorageRemoveResponse,
    StorageRenameResponse,
    StorageSection,
    StorageSetDefaultResponse,
    StorageVolumeInfo
} from '@shared/storage';

export interface StorageSectionState {
    volumes: StorageVolumeInfo[];
    items: StorageItemSummary[];
    loading: boolean;
    loaded: boolean;
    error: boolean;
    selectedVolumeId: string | null;
}

const EMPTY_SECTION: StorageSectionState = {
    volumes: [],
    items: [],
    loading: false,
    loaded: false,
    error: false,
    selectedVolumeId: null
};

export interface StorageState {
    bySection: Record<StorageSection, StorageSectionState>;
    moveProgress: StorageMoveProgress | null;
    migrateProgress: Record<StorageSection, StorageMigrateProgress | null>;
    storageFull: StorageFullEvent | null;
    listenersAttached: boolean;
    refresh: (section: StorageSection) => Promise<void>;
    attachListeners: () => void;
    attachFullListener: () => () => void;
    dismissStorageFull: () => void;
    selectVolume: (section: StorageSection, volumeId: string | null) => void;
    addVolume: (section: StorageSection, label?: string) => Promise<StorageAddResponse>;
    renameVolume: (section: StorageSection, volumeId: string, label: string) => Promise<StorageRenameResponse>;
    setDefaultVolume: (section: StorageSection, volumeId: string) => Promise<StorageSetDefaultResponse>;
    reconnectVolume: (section: StorageSection, volumeId: string) => Promise<StorageReconnectResponse>;
    migrateVolume: (section: StorageSection, volumeId: string) => Promise<StorageMigrateResponse>;
    removeVolume: (section: StorageSection, volumeId: string, purgeItems: boolean) => Promise<StorageRemoveResponse>;
    openVolumeFolder: (section: StorageSection, volumeId: string) => Promise<void>;
    importFromVolume: (section: StorageSection, volumeId: string) => Promise<StorageImportResult>;
    moveItem: (section: StorageSection, itemId: number, targetVolumeId: string) => Promise<StorageMoveResponse>;
    purgeItem: (section: StorageSection, itemId: number) => Promise<StoragePurgeItemResponse>;
}

export const useStorageStore = create<StorageState>((set, get) => {
    const refreshSeq: Record<StorageSection, number> = { anime: 0, manga: 0 };
    const suppressNextEvent: Record<StorageSection, number> = { anime: 0, manga: 0 };
    const missedEvent: Record<StorageSection, boolean> = { anime: false, manga: false };

    const updateSection = (section: StorageSection, patch: Partial<StorageSectionState>): void => {
        set((state) => {
            return {
                bySection: {
                    ...state.bySection,
                    [section]: { ...state.bySection[section], ...patch }
                }
            };
        });
    };

    const runMutation = async <T extends { ok: boolean }>(
        section: StorageSection,
        action: () => Promise<T>,
        onSuccess?: (result: T) => void
    ): Promise<T> => {
        suppressNextEvent[section] += 1;
        let succeeded = false;
        try {
            const result = await action();
            if (result.ok) {
                succeeded = true;
                onSuccess?.(result);
                await get().refresh(section);
            }
            return result;
        } finally {
            suppressNextEvent[section] = Math.max(0, suppressNextEvent[section] - 1);
            if (!succeeded && suppressNextEvent[section] === 0 && missedEvent[section]) {
                missedEvent[section] = false;
                void get().refresh(section);
            } else if (succeeded && suppressNextEvent[section] === 0) {
                missedEvent[section] = false;
            }
        }
    };

    return {
        bySection: {
            anime: { ...EMPTY_SECTION },
            manga: { ...EMPTY_SECTION }
        },
        moveProgress: null,
        migrateProgress: { anime: null, manga: null },
        storageFull: null,
        listenersAttached: false,

        refresh: async (section) => {
            const seq = refreshSeq[section] + 1;
            refreshSeq[section] = seq;
            updateSection(section, { loading: true, error: false });
            try {
                const snapshot = await window.api.storage.list(section);
                if (refreshSeq[section] !== seq) {
                    return;
                }
                const currentSelected = get().bySection[section].selectedVolumeId;
                const stillExists =
                    currentSelected !== null &&
                    snapshot.volumes.some((volume) => {
                        return volume.id === currentSelected;
                    });
                const nextSelected = stillExists ? currentSelected : (snapshot.volumes[0]?.id ?? null);
                updateSection(section, {
                    volumes: snapshot.volumes,
                    items: snapshot.items,
                    selectedVolumeId: nextSelected,
                    loaded: true,
                    error: false
                });
            } catch {
                if (refreshSeq[section] === seq) {
                    updateSection(section, { error: true });
                }
            } finally {
                if (refreshSeq[section] === seq) {
                    updateSection(section, { loading: false });
                }
            }
        },

        attachListeners: () => {
            if (get().listenersAttached) {
                return;
            }
            set({ listenersAttached: true });
            window.api.storage.onMoveProgress((progress) => {
                set({ moveProgress: progress });
            });
            window.api.storage.onMigrateProgress((progress) => {
                set((state) => {
                    return {
                        migrateProgress: {
                            ...state.migrateProgress,
                            [progress.section]: progress
                        }
                    };
                });
            });
            window.api.storage.onFull((event) => {
                if (get().storageFull !== null) {
                    return;
                }
                set({ storageFull: event });
            });
            window.api.storage.onChanged((section) => {
                if (section === 'anime' || section === 'manga') {
                    if (suppressNextEvent[section] > 0) {
                        missedEvent[section] = true;
                        return;
                    }
                    void get().refresh(section);
                    return;
                }
                if (suppressNextEvent.anime > 0) {
                    missedEvent.anime = true;
                } else {
                    void get().refresh('anime');
                }
                if (suppressNextEvent.manga > 0) {
                    missedEvent.manga = true;
                } else {
                    void get().refresh('manga');
                }
            });
        },

        attachFullListener: () => {
            return window.api.storage.onFull((event) => {
                if (get().storageFull !== null) {
                    return;
                }
                set({ storageFull: event });
            });
        },

        dismissStorageFull: () => {
            set({ storageFull: null });
        },

        selectVolume: (section, volumeId) => {
            updateSection(section, { selectedVolumeId: volumeId });
        },

        addVolume: async (section, label) => {
            return runMutation(
                section,
                () => {
                    return window.api.storage.addVolume(section, label);
                },
                (result) => {
                    if (result.ok) {
                        updateSection(section, { selectedVolumeId: result.volume.id });
                    }
                }
            );
        },

        renameVolume: async (section, volumeId, label) => {
            return runMutation(section, () => {
                return window.api.storage.renameVolume(section, volumeId, label);
            });
        },

        setDefaultVolume: async (section, volumeId) => {
            return runMutation(section, () => {
                return window.api.storage.setDefaultVolume(section, volumeId);
            });
        },

        reconnectVolume: async (section, volumeId) => {
            return runMutation(section, () => {
                return window.api.storage.reconnectVolume(section, volumeId);
            });
        },

        migrateVolume: async (section, volumeId) => {
            try {
                return await runMutation(section, () => {
                    return window.api.storage.migrateVolume(section, volumeId);
                });
            } finally {
                set((state) => {
                    return {
                        migrateProgress: {
                            ...state.migrateProgress,
                            [section]: null
                        }
                    };
                });
            }
        },

        removeVolume: async (section, volumeId, purgeItems) => {
            return runMutation(section, () => {
                return window.api.storage.removeVolume(section, volumeId, purgeItems);
            });
        },

        openVolumeFolder: async (section, volumeId) => {
            await window.api.storage.openVolumeFolder(section, volumeId);
        },

        importFromVolume: async (section, volumeId) => {
            return runMutation(section, () => {
                return window.api.storage.importFromVolume(section, volumeId);
            });
        },

        moveItem: async (section, itemId, targetVolumeId) => {
            try {
                return await runMutation(section, () => {
                    return window.api.storage.moveItem(section, itemId, targetVolumeId);
                });
            } finally {
                set({ moveProgress: null });
            }
        },

        purgeItem: async (section, itemId) => {
            return runMutation(section, () => {
                return window.api.storage.purgeItem(section, itemId);
            });
        }
    };
});
