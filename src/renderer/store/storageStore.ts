import { create } from 'zustand';
import type {
    StorageAddResponse,
    StorageImportResult,
    StorageItemSummary,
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
    selectedVolumeId: string | null;
}

const EMPTY_SECTION: StorageSectionState = {
    volumes: [],
    items: [],
    loading: false,
    loaded: false,
    selectedVolumeId: null
};

export interface StorageState {
    bySection: Record<StorageSection, StorageSectionState>;
    moveProgress: StorageMoveProgress | null;
    listenersAttached: boolean;
    refresh: (section: StorageSection) => Promise<void>;
    attachListeners: () => void;
    selectVolume: (section: StorageSection, volumeId: string | null) => void;
    addVolume: (section: StorageSection, label?: string) => Promise<StorageAddResponse>;
    renameVolume: (section: StorageSection, volumeId: string, label: string) => Promise<StorageRenameResponse>;
    setDefaultVolume: (section: StorageSection, volumeId: string) => Promise<StorageSetDefaultResponse>;
    reconnectVolume: (section: StorageSection, volumeId: string) => Promise<StorageReconnectResponse>;
    removeVolume: (section: StorageSection, volumeId: string, purgeItems: boolean) => Promise<StorageRemoveResponse>;
    openVolumeFolder: (section: StorageSection, volumeId: string) => Promise<void>;
    importFromVolume: (section: StorageSection, volumeId: string) => Promise<StorageImportResult>;
    moveItem: (section: StorageSection, itemId: number, targetVolumeId: string) => Promise<StorageMoveResponse>;
    purgeItem: (section: StorageSection, itemId: number) => Promise<StoragePurgeItemResponse>;
}

export const useStorageStore = create<StorageState>((set, get) => {
    const refreshSeq: Record<StorageSection, number> = { anime: 0, manga: 0 };
    const suppressNextEvent: Record<StorageSection, number> = { anime: 0, manga: 0 };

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
        try {
            const result = await action();
            if (result.ok) {
                onSuccess?.(result);
                await get().refresh(section);
            }
            return result;
        } finally {
            suppressNextEvent[section] = Math.max(0, suppressNextEvent[section] - 1);
        }
    };

    return {
        bySection: {
            anime: { ...EMPTY_SECTION },
            manga: { ...EMPTY_SECTION }
        },
        moveProgress: null,
        listenersAttached: false,

        refresh: async (section) => {
            const seq = refreshSeq[section] + 1;
            refreshSeq[section] = seq;
            updateSection(section, { loading: true });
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
                    loaded: true
                });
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
            window.api.storage.onChanged((section) => {
                if (section === 'anime' || section === 'manga') {
                    if (suppressNextEvent[section] > 0) {
                        return;
                    }
                    void get().refresh(section);
                    return;
                }
                if (suppressNextEvent.anime === 0) {
                    void get().refresh('anime');
                }
                if (suppressNextEvent.manga === 0) {
                    void get().refresh('manga');
                }
            });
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
