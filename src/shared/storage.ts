export const STORAGE_MARKER_FILES = {
    anime: '.pullwave-anime-library.json',
    manga: '.pullwave-manga-library.json'
} as const;
export const STORAGE_MARKER_VERSION = 1;
export const STORAGE_SAFETY_MARGIN_BYTES = 10 * 1024 * 1024;
export const STORAGE_DOWNLOAD_MIN_FREE_BYTES: Record<StorageSection, number> = {
    anime: 100 * 1024 * 1024,
    manga: 50 * 1024 * 1024
};
export const MAX_VOLUME_LABEL_LENGTH = 60;

export const STORAGE_SECTIONS = ['anime', 'manga'] as const;
export type StorageSection = (typeof STORAGE_SECTIONS)[number];

export interface VolumeMarker {
    version: typeof STORAGE_MARKER_VERSION;
    section: StorageSection;
    volumeId: string;
    label: string;
    createdAt: number;
}

export interface StoredVolume {
    id: string;
    label: string;
    rootPath: string;
    createdAt: number;
    isPrimary: boolean;
    requiresMarker: boolean;
}

export interface StorageVolumesFile {
    version: 1;
    section: StorageSection;
    defaultVolumeId: string | null;
    volumes: StoredVolume[];
}

export type VolumeOfflineReason = 'missing' | 'marker-missing' | 'marker-mismatch';

export interface StorageVolumeInfo {
    id: string;
    section: StorageSection;
    label: string;
    rootPath: string;
    createdAt: number;
    isPrimary: boolean;
    isDefault: boolean;
    online: boolean;
    offlineReason: VolumeOfflineReason | null;
    deviceId: number | null;
    sameDiskAs: string[];
    totalBytes: number;
    freeBytes: number;
    sectionBytes: number;
    othersBytes: number;
    itemCount: number;
}

export type StorageItemStatus = 'ok' | 'missing' | 'offline';

export interface StorageItemSummary {
    section: StorageSection;
    id: number;
    title: string;
    volumeId: string | null;
    volumeIds: string[];
    volumeLabel: string | null;
    folderPath: string | null;
    fileCount: number;
    sizeBytes: number;
    status: StorageItemStatus;
    hasOfflineFiles: boolean;
    hasMissingFiles: boolean;
    isMixedVolumes: boolean;
}

export interface StorageSnapshot {
    section: StorageSection;
    volumes: StorageVolumeInfo[];
    items: StorageItemSummary[];
}

export type StorageAddFailure = 'cancelled' | 'invalid' | 'duplicate' | 'overlap' | 'not-writable' | 'failed';

export type StorageAddResponse =
    | { ok: true; volume: StorageVolumeInfo; reconnected: boolean; existingMarker: boolean }
    | { ok: false; reason: StorageAddFailure };

export type StorageRenameResponse = { ok: true; volume: StorageVolumeInfo } | { ok: false; reason: 'invalid' | 'not-found' | 'failed' };

export type StorageSetDefaultResponse = { ok: true; volumeId: string } | { ok: false; reason: 'not-found' | 'offline' };

export type StorageReconnectFailure = 'cancelled' | 'not-found' | 'invalid' | 'not-writable' | 'no-marker' | 'mismatch' | 'overlap' | 'failed';

export type StorageReconnectResponse =
    | { ok: true; volume: StorageVolumeInfo; relinkedCount: number }
    | { ok: false; reason: StorageReconnectFailure };

export type StorageRemoveResponse =
    | { ok: true; removedCount: number }
    | { ok: false; reason: 'not-found' | 'primary' | 'busy' | 'not-empty'; itemCount?: number };

export interface StorageMoveProgress {
    section: StorageSection;
    itemId: number;
    itemTitle: string;
    fromVolumeId: string | null;
    toVolumeId: string;
    done: number;
    total: number;
}

export type StorageMoveFailure =
    | 'not-found'
    | 'same-volume'
    | 'target-offline'
    | 'source-offline'
    | 'busy'
    | 'no-space'
    | 'conflict'
    | 'failed';

export type StorageMoveResponse =
    | { ok: true; section: StorageSection; itemId: number; files: number; toVolumeId: string }
    | { ok: false; reason: StorageMoveFailure; requiredBytes?: number; freeBytes?: number };

export interface StorageImportResponse {
    ok: true;
    section: StorageSection;
    added: number;
    relinked: number;
    skipped: number;
    ignored: number;
}

export type StorageImportResult =
    | StorageImportResponse
    | { ok: false; reason: 'not-found' | 'offline' | 'busy' | 'unsupported' };

export interface StorageMigrateProgress {
    section: StorageSection;
    volumeId: string;
    done: number;
    total: number;
}

export type StorageMigrateFailure =
    | 'cancelled'
    | 'not-found'
    | 'offline'
    | 'busy'
    | 'same'
    | 'inside'
    | 'overlap'
    | 'conflict'
    | 'not-writable'
    | 'no-space'
    | 'failed';

export type StorageMigrateResponse =
    | { ok: true; section: StorageSection; volume: StorageVolumeInfo; count: number; files: number; destination: string }
    | { ok: false; reason: StorageMigrateFailure };

export interface StorageFullEvent {
    section: StorageSection;
    volumeId: string | null;
    volumeLabel: string;
    freeBytes: number | null;
    requiredBytes: number | null;
}

export interface StoragePurgeItemResponse {
    ok: boolean;
    reason?: 'not-found' | 'busy';
}

export interface StorageApi {
    list: (section: StorageSection) => Promise<StorageSnapshot>;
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
    onMoveProgress: (listener: (progress: StorageMoveProgress) => void) => () => void;
    onMigrateProgress: (listener: (progress: StorageMigrateProgress) => void) => () => void;
    onChanged: (listener: (section?: StorageSection) => void) => () => void;
    onFull: (listener: (event: StorageFullEvent) => void) => () => void;
}
