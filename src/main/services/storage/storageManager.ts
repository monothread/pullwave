import { randomUUID } from 'node:crypto';
import { accessSync, constants, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync } from 'node:fs';
import { dirname, posix, win32 } from 'node:path';
import {
    STORAGE_DOWNLOAD_MIN_FREE_BYTES,
    STORAGE_MARKER_VERSION,
    STORAGE_SAFETY_MARGIN_BYTES,
    type StorageAddResponse,
    type StorageFullEvent,
    type StorageReconnectResponse,
    type StorageRenameResponse,
    type StorageSection,
    type StorageSetDefaultResponse,
    type StorageVolumeInfo,
    type StorageVolumesFile,
    type StoredVolume,
    type VolumeMarker,
    type VolumeOfflineReason
} from '@shared/storage';
import { isInsideDirectory, pathKey, relativeInsideDirectory, stripWindowsExtendedPrefix } from '../animeFiles';
import { createConcurrencyLimit } from '../concurrencyLimit';
import { folderSize, WALK_CONCURRENCY } from '../diskUsage';
import { writeFileAtomicSync } from './atomicWrite';
import { readSpaceSnapshot, type SpaceSnapshot } from './freeSpace';
import {
    cleanVolumeLabel,
    defaultVolumeMarkerFs,
    isValidVolumeId,
    readVolumeMarker,
    removeVolumeMarker,
    writeVolumeMarker,
    type VolumeMarkerFs
} from './volumeMarker';

export const PRIMARY_VOLUME_ID = 'primary';
export const DEFAULT_PRIMARY_LABEL = 'Primary Library';

export interface VolumeStatus {
    online: boolean;
    offlineReason: VolumeOfflineReason | null;
    deviceId: number | null;
}

export type StorageRelocateCheckFailure = 'not-found' | 'offline' | 'same' | 'inside' | 'overlap' | 'not-writable' | 'conflict' | 'failed';
export type StorageRelocateCheckResult =
    | { ok: true; volume: StoredVolume; newRoot: string }
    | { ok: false; reason: StorageRelocateCheckFailure };

export type StorageRelocateCommitFailure = 'not-found' | 'offline' | 'not-writable' | 'overlap' | 'conflict' | 'failed';
export type StorageRelocateCommitResult =
    | { ok: true; volume: StoredVolume; previousRoot: string }
    | { ok: false; reason: StorageRelocateCommitFailure };

export interface StorageLocation {
    volumeId: string;
    relativePath: string;
}

export interface ResolvedFileLocation {
    path: string | null;
    volumeId: string | null;
    state: 'ok' | 'missing' | 'offline';
}

export interface StorageManagerFs {
    exists: (path: string) => boolean;
    isDirectory: (path: string) => boolean;
    deviceOf: (path: string) => number | null;
    makeDirectory: (path: string) => void;
    isWritable: (path: string) => boolean;
    readSpace: (path: string) => Promise<SpaceSnapshot | null>;
    folderBytes: (path: string, limit?: ReturnType<typeof createConcurrencyLimit>) => Promise<number>;
    marker: VolumeMarkerFs;
}

function pathFor(platform: NodeJS.Platform): typeof posix {
    return platform === 'win32' ? win32 : posix;
}

function makeDeviceOf(platform: NodeJS.Platform): (path: string) => number | null {
    const pathApi = pathFor(platform);
    return (target) => {
        let current = target;
        for (;;) {
            try {
                return statSync(current).dev;
            } catch {
                const parent = pathApi.dirname(current);
                if (parent === current) {
                    return null;
                }
                current = parent;
            }
        }
    };
}

const defaultManagerFs: StorageManagerFs = {
    exists: (path) => {
        return existsSync(path);
    },
    isDirectory: (path) => {
        try {
            return statSync(path).isDirectory();
        } catch {
            return false;
        }
    },
    deviceOf: makeDeviceOf(process.platform),
    makeDirectory: (path) => {
        mkdirSync(path, { recursive: true });
    },
    isWritable: (path) => {
        try {
            accessSync(path, constants.W_OK);
            return true;
        } catch {
            return false;
        }
    },
    readSpace: readSpaceSnapshot,
    folderBytes: (path, limit) => {
        return folderSize(path, limit ?? createConcurrencyLimit(WALK_CONCURRENCY));
    },
    marker: defaultVolumeMarkerFs
};

export interface StorageFallbackChoice {
    volumeId: string;
    rootPath: string;
}

export interface StorageFullDetails {
    volumeId?: string;
    volumeLabel?: string;
    freeBytes?: number | null;
    requiredBytes?: number | null;
}

export type StorageSpaceCheckResult =
    | { ok: true; fallback: StorageFallbackChoice | null }
    | { ok: false; volumeId: string; volumeLabel: string; freeBytes: number | null; requiredBytes: number };

export interface StorageFallbackAdapters {
    volumeIdOfPath: (path: string) => string | null;
    ensureSpace: (targetPath: string, excludedVolumeIds: ReadonlySet<string>) => Promise<StorageFallbackChoice | null>;
    checkSpace: (targetPath: string, excludedVolumeIds: ReadonlySet<string>) => Promise<StorageSpaceCheckResult>;
    fallbackVolume: (failedPath: string, excludedVolumeIds: ReadonlySet<string>) => Promise<StorageFallbackChoice | null>;
    notifyStorageFull: (failedPath: string, details?: StorageFullDetails) => void;
}

export function createStorageFallbackAdapters(storage: StorageManager | undefined): Partial<StorageFallbackAdapters> {
    if (storage === undefined) {
        return {};
    }
    return {
        volumeIdOfPath: (path) => {
            return storage.volumeIdOfPath(path);
        },
        checkSpace: (targetPath, excludedVolumeIds) => {
            return storage.checkDownloadSpace(targetPath, excludedVolumeIds);
        },
        fallbackVolume: async (failedPath, excludedVolumeIds) => {
            const chosen = await storage.switchToFallbackVolume(failedPath, excludedVolumeIds);
            return chosen === null ? null : { volumeId: chosen.volume.id, rootPath: chosen.volume.rootPath };
        },
        notifyStorageFull: (failedPath, details) => {
            void storage.notifyFullForPath(failedPath, details).catch(() => {
                return undefined;
            });
        }
    };
}

export interface StorageFallbackResult {
    volume: StoredVolume;
    previousDefaultId: string;
    freeBytes: number;
    switched: boolean;
}

export interface StorageManagerOptions {
    section: StorageSection;
    storePath: string;
    initialPrimaryDir: string;
    otherRoots?: () => readonly string[];
    onDefaultChanged?: (volumeId: string, previousDefaultId: string) => void;
    onFull?: (event: StorageFullEvent) => void;
    platform?: NodeJS.Platform;
    fs?: StorageManagerFs;
    generateId?: () => string;
    now?: () => number;
}

function normalizePath(target: string, platform: NodeJS.Platform): string {
    return pathKey(target, platform);
}

function isStrictAbsolutePath(target: string, platform: NodeJS.Platform): boolean {
    if (platform === 'win32') {
        return /^[A-Za-z]:[\\/]/.test(target) || /^\\\\[^\\]+[\\/][^\\]+/.test(target) || /^\\\\\?\\([A-Za-z]:\\|UNC\\[^\\]+\\[^\\]+)/i.test(target);
    }
    return posix.isAbsolute(target);
}

function samePath(first: string, second: string, platform: NodeJS.Platform): boolean {
    return normalizePath(first, platform) === normalizePath(second, platform);
}

function errorCodeOf(error: unknown): string {
    return typeof error === 'object' && error !== null && 'code' in error ? String((error as { code: unknown }).code) : '';
}

function isPermissionOrReadOnlyError(error: unknown): boolean {
    const code = errorCodeOf(error);
    return code === 'EACCES' || code === 'EPERM' || code === 'EROFS';
}

function isValidStoredVolume(raw: unknown): raw is StoredVolume {
    if (typeof raw !== 'object' || raw === null) {
        return false;
    }
    const candidate = raw as Record<string, unknown>;
    return (
        isValidVolumeId(candidate.id) &&
        typeof candidate.label === 'string' &&
        typeof candidate.rootPath === 'string' &&
        candidate.rootPath.length > 0 &&
        typeof candidate.createdAt === 'number' &&
        Number.isFinite(candidate.createdAt) &&
        typeof candidate.isPrimary === 'boolean' &&
        typeof candidate.requiresMarker === 'boolean'
    );
}

function parseStoredFileStrict(content: string, section: StorageSection): StorageVolumesFile | null {
    let parsed: unknown;
    try {
        parsed = JSON.parse(content) as unknown;
    } catch {
        return null;
    }
    if (typeof parsed !== 'object' || parsed === null) {
        return null;
    }
    const record = parsed as Record<string, unknown>;
    if (record.version !== 1 || record.section !== section || !Array.isArray(record.volumes)) {
        return null;
    }
    if (!record.volumes.every(isValidStoredVolume)) {
        return null;
    }
    const volumes = record.volumes;
    const seen = new Set<string>();
    const unique = volumes.filter((volume) => {
        if (seen.has(volume.id)) {
            return false;
        }
        seen.add(volume.id);
        return true;
    });
    const defaultId = typeof record.defaultVolumeId === 'string' && seen.has(record.defaultVolumeId) ? record.defaultVolumeId : null;
    return { version: 1, section, defaultVolumeId: defaultId, volumes: unique };
}

function cloneData(data: StorageVolumesFile): StorageVolumesFile {
    return {
        version: data.version,
        section: data.section,
        defaultVolumeId: data.defaultVolumeId,
        volumes: data.volumes.map((volume) => {
            return { ...volume };
        })
    };
}

export class StorageManager {
    readonly section: StorageSection;
    private readonly platform: NodeJS.Platform;
    private readonly fs: StorageManagerFs;
    private readonly generateId: () => string;
    private readonly now: () => number;
    private data: StorageVolumesFile;
    private fallbackChain: Promise<unknown> = Promise.resolve();

    constructor(private readonly options: StorageManagerOptions) {
        this.section = options.section;
        this.platform = options.platform ?? process.platform;
        this.fs = options.fs ?? { ...defaultManagerFs, deviceOf: makeDeviceOf(this.platform) };
        this.generateId = options.generateId ?? randomUUID;
        this.now = options.now ?? Date.now;
        this.data = this.loadOrInit();
    }

    private readStoreFile(): { kind: 'missing' } | { kind: 'ok'; data: StorageVolumesFile } | { kind: 'corrupt' } {
        let content: string;
        try {
            content = readFileSync(this.options.storePath, 'utf-8');
        } catch (error) {
            if (errorCodeOf(error) === 'ENOENT') {
                return { kind: 'missing' };
            }
            throw error;
        }
        const parsed = parseStoredFileStrict(content, this.section);
        if (parsed === null) {
            return { kind: 'corrupt' };
        }
        return { kind: 'ok', data: parsed };
    }

    private readBackupFile(): StorageVolumesFile | null {
        try {
            const content = readFileSync(`${this.options.storePath}.bak`, 'utf-8');
            return parseStoredFileStrict(content, this.section);
        } catch {
            return null;
        }
    }

    private quarantineCorruptStore(): void {
        try {
            renameSync(this.options.storePath, `${this.options.storePath}.corrupt.${this.now()}`);
        } catch {
            return;
        }
    }

    private writeStore(next: StorageVolumesFile): void {
        mkdirSync(dirname(this.options.storePath), { recursive: true });
        writeFileAtomicSync(this.options.storePath, JSON.stringify(next, null, 2), { backup: true });
    }

    private commit(next: StorageVolumesFile): void {
        this.writeStore(next);
        this.data = next;
    }

    private loadOrInit(): StorageVolumesFile {
        const readResult = this.readStoreFile();
        let loaded: StorageVolumesFile;
        if (readResult.kind === 'ok') {
            loaded = readResult.data;
        } else if (readResult.kind === 'corrupt') {
            const backup = this.readBackupFile();
            this.quarantineCorruptStore();
            if (backup === null) {
                throw new Error(`Storage volume registry is corrupt and could not be recovered: ${this.options.storePath}`);
            }
            this.writeStore(backup);
            loaded = backup;
        } else {
            loaded = { version: 1, section: this.section, defaultVolumeId: null, volumes: [] };
        }
        const existingPrimary = loaded.volumes.find((volume) => {
            return volume.isPrimary;
        });
        if (existingPrimary !== undefined) {
            const defaultVolumeId = loaded.defaultVolumeId ?? existingPrimary.id;
            return { ...loaded, defaultVolumeId };
        }
        const primary: StoredVolume = {
            id: PRIMARY_VOLUME_ID,
            label: DEFAULT_PRIMARY_LABEL,
            rootPath: pathFor(this.platform).resolve(this.options.initialPrimaryDir),
            createdAt: this.now(),
            isPrimary: true,
            requiresMarker: false
        };
        const volumes = [
            primary,
            ...loaded.volumes.filter((volume) => {
                return volume.id !== PRIMARY_VOLUME_ID;
            })
        ];
        const next: StorageVolumesFile = {
            version: 1,
            section: this.section,
            defaultVolumeId: loaded.defaultVolumeId ?? primary.id,
            volumes
        };
        this.writeStore(next);
        return next;
    }

    private defaultLabelFor(rootPath: string): string {
        const name = pathFor(this.platform).basename(rootPath).trim();
        const cleaned = cleanVolumeLabel(name);
        return cleaned.length > 0 ? cleaned : rootPath;
    }

    getVolumes(): StoredVolume[] {
        return this.data.volumes.map((volume) => {
            return { ...volume };
        });
    }

    getVolume(volumeId: string): StoredVolume | null {
        const found = this.data.volumes.find((volume) => {
            return volume.id === volumeId;
        });
        return found ? { ...found } : null;
    }

    getPrimaryVolume(): StoredVolume {
        return (
            this.data.volumes.find((volume) => {
                return volume.isPrimary;
            }) ?? this.data.volumes[0]!
        );
    }

    getDefaultVolume(): StoredVolume {
        const byId = this.data.defaultVolumeId === null ? null : this.getVolume(this.data.defaultVolumeId);
        return byId ?? this.getPrimaryVolume();
    }

    getDefaultVolumeId(): string {
        return this.getDefaultVolume().id;
    }

    directoryOf(volume: StoredVolume | string): string | null {
        const resolved = typeof volume === 'string' ? this.getVolume(volume) : volume;
        return resolved === null ? null : resolved.rootPath;
    }

    defaultDirectory(): string {
        return this.getDefaultVolume().rootPath;
    }

    syncPrimaryPath(primaryDir: string): void {
        const index = this.data.volumes.findIndex((volume) => {
            return volume.isPrimary;
        });
        if (index === -1) {
            return;
        }
        const primary = this.data.volumes[index]!;
        const resolved = pathFor(this.platform).resolve(primaryDir);
        if (primary.rootPath === resolved) {
            return;
        }
        const next = cloneData(this.data);
        next.volumes[index] = {
            ...primary,
            rootPath: resolved
        };
        this.commit(next);
    }

    statusOf(volume: StoredVolume | string): VolumeStatus {
        const resolved = typeof volume === 'string' ? this.getVolume(volume) : volume;
        if (resolved === null) {
            return { online: false, offlineReason: 'missing', deviceId: null };
        }
        if (!resolved.requiresMarker) {
            return { online: true, offlineReason: null, deviceId: this.fs.deviceOf(resolved.rootPath) };
        }
        if (!this.fs.isDirectory(resolved.rootPath)) {
            return { online: false, offlineReason: 'missing', deviceId: null };
        }
        const marker = readVolumeMarker(resolved.rootPath, this.section, this.fs.marker);
        if (marker === null) {
            return { online: false, offlineReason: 'marker-missing', deviceId: null };
        }
        if (marker.volumeId !== resolved.id) {
            return { online: false, offlineReason: 'marker-mismatch', deviceId: null };
        }
        return { online: true, offlineReason: null, deviceId: this.fs.deviceOf(resolved.rootPath) };
    }

    isVolumeOnline(volumeId: string): boolean {
        return this.statusOf(volumeId).online;
    }

    checkWriteAllowed(volumeId: string): { ok: true; volume: StoredVolume } | { ok: false; reason: 'not-found' | 'offline' } {
        const volume = this.getVolume(volumeId);
        if (volume === null) {
            return { ok: false, reason: 'not-found' };
        }
        if (!this.statusOf(volume).online) {
            return { ok: false, reason: 'offline' };
        }
        return { ok: true, volume };
    }

    volumeContaining(targetPath: string): StoredVolume | null {
        const resolvedTarget = this.resolveRealOrAbsolute(targetPath);
        const matches = this.data.volumes
            .map((volume) => {
                return { volume, root: this.resolveRealOrAbsolute(volume.rootPath) };
            })
            .filter(({ root }) => {
                return isInsideDirectory(resolvedTarget, root, this.platform);
            });
        if (matches.length === 0) {
            return null;
        }
        matches.sort((first, second) => {
            const firstRoot = this.platform === 'win32' ? stripWindowsExtendedPrefix(first.root) : first.root;
            const secondRoot = this.platform === 'win32' ? stripWindowsExtendedPrefix(second.root) : second.root;
            return secondRoot.length - firstRoot.length;
        });
        return matches[0]!.volume;
    }

    isInsideAnyOnlineVolume(targetPath: string, verifyRealPath = false): boolean {
        return this.data.volumes.some((volume) => {
            if (!this.statusOf(volume).online) {
                return false;
            }
            if (!isInsideDirectory(targetPath, volume.rootPath, this.platform)) {
                return false;
            }
            if (!verifyRealPath) {
                return true;
            }
            try {
                const realParent = realpathSync(volume.rootPath);
                const realChild = realpathSync(targetPath);
                return isInsideDirectory(realChild, realParent, this.platform);
            } catch {
                return false;
            }
        });
    }

    isPathOnOfflineVolume(filePath: string): boolean {
        const volume = this.volumeContaining(filePath);
        return volume !== null && !this.statusOf(volume).online;
    }

    locationOfPath(filePath: string): StorageLocation | null {
        const volume = this.volumeContaining(filePath);
        if (volume === null) {
            return null;
        }
        const relativePath = relativeInsideDirectory(this.resolveRealOrAbsolute(filePath), this.resolveRealOrAbsolute(volume.rootPath), this.platform);
        if (relativePath === null) {
            return null;
        }
        return { volumeId: volume.id, relativePath };
    }

    pathForLocation(volumeId: string, relativePath: string): string | null {
        const volumeDir = this.directoryOf(volumeId);
        if (volumeDir === null) {
            return null;
        }
        const path = pathFor(this.platform);
        if (this.platform === 'win32') {
            if (/^[A-Za-z]:/.test(relativePath) || relativePath.startsWith('\\') || relativePath.startsWith('/') || win32.isAbsolute(relativePath)) {
                return null;
            }
            const normalizedRelative = relativePath.replace(/\\/g, '/');
            const segments = normalizedRelative.split('/').filter((segment) => {
                return segment.length > 0 && segment !== '.';
            });
            if (segments.length === 0 || segments.some((segment) => {
                return segment === '..';
            })) {
                return null;
            }
            const resolved = path.join(volumeDir, ...segments);
            return isInsideDirectory(resolved, volumeDir, this.platform) ? resolved : null;
        }
        if (posix.isAbsolute(relativePath)) {
            return null;
        }
        const segments = relativePath.split('/').filter((segment) => {
            return segment.length > 0 && segment !== '.';
        });
        if (segments.length === 0 || segments.some((segment) => {
            return segment === '..';
        })) {
            return null;
        }
        const resolved = path.join(volumeDir, ...segments);
        return isInsideDirectory(resolved, volumeDir, this.platform) ? resolved : null;
    }

    resolveFilePath(
        record: { volumeId: string | null; relativePath: string | null; filePath: string | null },
        cachedStatuses?: ReadonlyMap<string, VolumeStatus>
    ): ResolvedFileLocation {
        if (record.volumeId !== null && record.relativePath !== null) {
            const volume = this.getVolume(record.volumeId);
            if (volume === null) {
                return { path: record.filePath, volumeId: record.volumeId, state: 'offline' };
            }
            const status = cachedStatuses?.get(volume.id) ?? this.statusOf(volume);
            const resolved = this.pathForLocation(volume.id, record.relativePath);
            if (!status.online) {
                return { path: resolved ?? record.filePath, volumeId: volume.id, state: 'offline' };
            }
            if (resolved === null || !this.fs.exists(resolved)) {
                return { path: resolved ?? record.filePath, volumeId: volume.id, state: 'missing' };
            }
            return { path: resolved, volumeId: volume.id, state: 'ok' };
        }
        if (record.filePath === null) {
            return { path: null, volumeId: null, state: 'missing' };
        }
        const owner = this.volumeContaining(record.filePath);
        if (owner !== null && !(cachedStatuses?.get(owner.id) ?? this.statusOf(owner)).online) {
            return { path: record.filePath, volumeId: owner.id, state: 'offline' };
        }
        return {
            path: record.filePath,
            volumeId: owner?.id ?? null,
            state: this.fs.exists(record.filePath) ? 'ok' : 'missing'
        };
    }

    snapshotStatuses(): Map<string, VolumeStatus> {
        const statuses = new Map<string, VolumeStatus>();
        this.data.volumes.forEach((volume) => {
            statuses.set(volume.id, this.statusOf(volume));
        });
        return statuses;
    }

    private resolveNormalized(targetPath: string): string {
        const cleaned = this.platform === 'win32' ? stripWindowsExtendedPrefix(targetPath) : targetPath;
        return pathFor(this.platform).resolve(cleaned);
    }

    private resolveRealOrAbsolute(targetPath: string): string {
        try {
            const real = realpathSync(targetPath);
            return this.platform === 'win32' ? stripWindowsExtendedPrefix(real) : real;
        } catch {
            return this.resolveNormalized(targetPath);
        }
    }

    private overlapsExisting(rootPath: string, exceptVolumeId?: string): 'duplicate' | 'overlap' | null {
        const resolvedCandidate = this.resolveRealOrAbsolute(rootPath);
        for (const volume of this.data.volumes) {
            if (volume.id === exceptVolumeId) {
                continue;
            }
            const resolvedVolumeRoot = this.resolveRealOrAbsolute(volume.rootPath);
            if (samePath(resolvedCandidate, resolvedVolumeRoot, this.platform)) {
                return 'duplicate';
            }
            if (
                isInsideDirectory(resolvedCandidate, resolvedVolumeRoot, this.platform) ||
                isInsideDirectory(resolvedVolumeRoot, resolvedCandidate, this.platform)
            ) {
                return 'overlap';
            }
        }
        const otherRoots = this.options.otherRoots?.() ?? [];
        for (const otherRoot of otherRoots) {
            const resolvedOther = this.resolveRealOrAbsolute(otherRoot);
            if (
                samePath(resolvedCandidate, resolvedOther, this.platform) ||
                isInsideDirectory(resolvedCandidate, resolvedOther, this.platform) ||
                isInsideDirectory(resolvedOther, resolvedCandidate, this.platform)
            ) {
                return 'overlap';
            }
        }
        return null;
    }

    private validateRelocateTarget(
        volumeId: string,
        chosenPath: string
    ):
        | { ok: true; volume: StoredVolume; newRoot: string; existingDestMarker: VolumeMarker | null }
        | { ok: false; reason: StorageRelocateCheckFailure } {
        const volume = this.getVolume(volumeId);
        if (volume === null) {
            return { ok: false, reason: 'not-found' };
        }
        if (!this.statusOf(volume).online) {
            return { ok: false, reason: 'offline' };
        }
        const trimmed = chosenPath.trim();
        if (trimmed.length === 0 || !isStrictAbsolutePath(trimmed, this.platform)) {
            return { ok: false, reason: 'failed' };
        }
        const newRoot = this.resolveNormalized(trimmed);
        const resolvedNew = this.resolveRealOrAbsolute(newRoot);
        const resolvedCurrent = this.resolveRealOrAbsolute(volume.rootPath);
        if (samePath(resolvedNew, resolvedCurrent, this.platform)) {
            return { ok: false, reason: 'same' };
        }
        if (isInsideDirectory(resolvedNew, resolvedCurrent, this.platform)) {
            return { ok: false, reason: 'inside' };
        }
        if (this.overlapsExisting(newRoot, volumeId) !== null) {
            return { ok: false, reason: 'overlap' };
        }
        if (!this.fs.isDirectory(newRoot)) {
            return { ok: false, reason: 'failed' };
        }
        if (!this.fs.isWritable(newRoot)) {
            return { ok: false, reason: 'not-writable' };
        }
        let existingDestMarker: VolumeMarker | null = null;
        if (volume.requiresMarker) {
            existingDestMarker = readVolumeMarker(newRoot, this.section, this.fs.marker, this.platform);
            if (existingDestMarker !== null && existingDestMarker.volumeId !== volume.id) {
                return { ok: false, reason: 'conflict' };
            }
        }
        return { ok: true, volume, newRoot, existingDestMarker };
    }

    checkRelocateTarget(volumeId: string, chosenPath: string): StorageRelocateCheckResult {
        const checked = this.validateRelocateTarget(volumeId, chosenPath);
        if (!checked.ok) {
            return checked;
        }
        return { ok: true, volume: checked.volume, newRoot: checked.newRoot };
    }

    commitRelocatedVolume(volumeId: string, newRootPath: string): StorageRelocateCommitResult {
        const checked = this.validateRelocateTarget(volumeId, newRootPath);
        if (!checked.ok) {
            return { ok: false, reason: checked.reason === 'same' || checked.reason === 'inside' ? 'failed' : checked.reason };
        }
        const { volume, newRoot, existingDestMarker } = checked;
        const previousRoot = volume.rootPath;
        const index = this.data.volumes.findIndex((entry) => {
            return entry.id === volumeId;
        });
        if (index === -1) {
            return { ok: false, reason: 'not-found' };
        }
        let wroteNewMarker = false;
        if (volume.requiresMarker && existingDestMarker === null) {
            const currentMarker = readVolumeMarker(previousRoot, this.section, this.fs.marker, this.platform) ?? {
                version: STORAGE_MARKER_VERSION,
                section: this.section,
                volumeId: volume.id,
                label: volume.label,
                createdAt: volume.createdAt
            };
            try {
                writeVolumeMarker(newRoot, currentMarker, this.fs.marker, this.platform);
                wroteNewMarker = true;
            } catch (error) {
                return { ok: false, reason: isPermissionOrReadOnlyError(error) ? 'not-writable' : 'failed' };
            }
        }
        const updated: StoredVolume = {
            ...volume,
            rootPath: newRoot
        };
        const next = cloneData(this.data);
        next.volumes[index] = updated;
        try {
            this.commit(next);
        } catch (error) {
            if (wroteNewMarker) {
                removeVolumeMarker(newRoot, this.section, this.fs.marker, this.platform);
            }
            throw error;
        }
        return { ok: true, volume: updated, previousRoot };
    }

    restoreVolumeRoot(volumeId: string, previousRoot: string): void {
        const index = this.data.volumes.findIndex((entry) => {
            return entry.id === volumeId;
        });
        if (index === -1) {
            return;
        }
        const current = this.data.volumes[index];
        if (current === undefined) {
            return;
        }
        const next = cloneData(this.data);
        next.volumes[index] = { ...current, rootPath: previousRoot };
        this.commit(next);
    }

    removeOldMarker(previousRoot: string, volumeId?: string, currentRoot?: string): boolean {
        if (currentRoot !== undefined) {
            const resolvedPrev = this.resolveRealOrAbsolute(previousRoot);
            const resolvedCurr = this.resolveRealOrAbsolute(currentRoot);
            if (samePath(resolvedPrev, resolvedCurr, this.platform)) {
                return false;
            }
        }
        if (volumeId !== undefined) {
            const existing = readVolumeMarker(previousRoot, this.section, this.fs.marker, this.platform);
            if (existing === null || existing.volumeId !== volumeId) {
                return false;
            }
        }
        return removeVolumeMarker(previousRoot, this.section, this.fs.marker, this.platform);
    }

    overlapsNonPrimaryVolume(targetPath: string): boolean {
        const resolvedCandidate = this.resolveRealOrAbsolute(targetPath);
        return this.data.volumes.some((volume) => {
            if (!volume.requiresMarker) {
                return false;
            }
            const resolvedVolumeRoot = this.resolveRealOrAbsolute(volume.rootPath);
            return (
                samePath(resolvedCandidate, resolvedVolumeRoot, this.platform) ||
                isInsideDirectory(resolvedCandidate, resolvedVolumeRoot, this.platform) ||
                isInsideDirectory(resolvedVolumeRoot, resolvedCandidate, this.platform)
            );
        });
    }

    async describeVolume(
        volume: StoredVolume,
        itemCount = 0,
        allStatuses?: ReadonlyMap<string, VolumeStatus>,
        limit?: ReturnType<typeof createConcurrencyLimit>
    ): Promise<StorageVolumeInfo> {
        const status = allStatuses?.get(volume.id) ?? this.statusOf(volume);
        if (!status.online) {
            return {
                id: volume.id,
                section: this.section,
                label: volume.label,
                rootPath: volume.rootPath,
                createdAt: volume.createdAt,
                isPrimary: volume.isPrimary,
                isDefault: this.getDefaultVolumeId() === volume.id,
                online: false,
                offlineReason: status.offlineReason,
                deviceId: null,
                sameDiskAs: [],
                totalBytes: 0,
                freeBytes: 0,
                sectionBytes: 0,
                othersBytes: 0,
                itemCount
            };
        }
        const [space, sectionBytes] = await Promise.all([
            this.fs.readSpace(volume.rootPath),
            this.fs.folderBytes(volume.rootPath, limit)
        ]);
        const sameDiskAs: string[] = [];
        if (status.deviceId !== null && status.deviceId !== 0 && allStatuses !== undefined) {
            allStatuses.forEach((otherStatus, otherId) => {
                if (otherId !== volume.id && otherStatus.deviceId !== null && otherStatus.deviceId !== 0 && otherStatus.deviceId === status.deviceId) {
                    sameDiskAs.push(otherId);
                }
            });
        }
        const totalBytes = space?.totalBytes ?? 0;
        const freeBytes = space?.freeBytes ?? 0;
        const usedBytes = Math.max(0, totalBytes - freeBytes);
        const othersBytes = Math.max(0, usedBytes - sectionBytes);
        return {
            id: volume.id,
            section: this.section,
            label: volume.label,
            rootPath: volume.rootPath,
            createdAt: volume.createdAt,
            isPrimary: volume.isPrimary,
            isDefault: this.getDefaultVolumeId() === volume.id,
            online: true,
            offlineReason: null,
            deviceId: status.deviceId,
            sameDiskAs,
            totalBytes,
            freeBytes,
            sectionBytes,
            othersBytes,
            itemCount
        };
    }

    async listVolumes(
        countsByVolume?: ReadonlyMap<string, number>,
        cachedStatuses?: ReadonlyMap<string, VolumeStatus>
    ): Promise<StorageVolumeInfo[]> {
        const statuses = cachedStatuses ?? this.snapshotStatuses();
        const limit = createConcurrencyLimit(WALK_CONCURRENCY);
        return Promise.all(
            this.data.volumes.map((volume) => {
                return this.describeVolume(volume, countsByVolume?.get(volume.id) ?? 0, statuses, limit);
            })
        );
    }

    async addVolume(chosenPath: string, customLabel?: string): Promise<StorageAddResponse> {
        const trimmed = chosenPath.trim();
        if (trimmed.length === 0 || !isStrictAbsolutePath(trimmed, this.platform)) {
            return { ok: false, reason: 'invalid' };
        }
        const rootPath = pathFor(this.platform).resolve(trimmed);
        if (!this.fs.isDirectory(rootPath)) {
            return { ok: false, reason: 'invalid' };
        }
        if (!this.fs.isWritable(rootPath)) {
            return { ok: false, reason: 'not-writable' };
        }
        const existingMarker = readVolumeMarker(rootPath, this.section, this.fs.marker);
        if (existingMarker !== null) {
            const knownIndex = this.data.volumes.findIndex((volume) => {
                return volume.id === existingMarker.volumeId;
            });
            if (knownIndex !== -1) {
                const known = this.data.volumes[knownIndex]!;
                if (this.statusOf(known).online) {
                    return { ok: false, reason: 'duplicate' };
                }
                const overlap = this.overlapsExisting(rootPath, existingMarker.volumeId);
                if (overlap !== null) {
                    return { ok: false, reason: overlap };
                }
                const nextLabel = cleanVolumeLabel(customLabel ?? '') || known.label;
                if (nextLabel !== existingMarker.label) {
                    try {
                        writeVolumeMarker(rootPath, { ...existingMarker, label: nextLabel }, this.fs.marker);
                    } catch (error) {
                        return { ok: false, reason: isPermissionOrReadOnlyError(error) ? 'not-writable' : 'failed' };
                    }
                }
                const updated: StoredVolume = {
                    ...known,
                    label: nextLabel,
                    rootPath,
                    requiresMarker: true
                };
                const next = cloneData(this.data);
                next.volumes[knownIndex] = updated;
                try {
                    this.commit(next);
                } catch (error) {
                    if (nextLabel !== existingMarker.label) {
                        try {
                            writeVolumeMarker(rootPath, existingMarker, this.fs.marker);
                        } catch {
                            throw error;
                        }
                    }
                    throw error;
                }
                return { ok: true, volume: await this.describeVolume(updated), reconnected: true, existingMarker: true };
            }
            const overlap = this.overlapsExisting(rootPath);
            if (overlap !== null) {
                return { ok: false, reason: overlap };
            }
            const label = cleanVolumeLabel(customLabel ?? '') || existingMarker.label || this.defaultLabelFor(rootPath);
            const volume: StoredVolume = {
                id: existingMarker.volumeId,
                label,
                rootPath,
                createdAt: existingMarker.createdAt,
                isPrimary: false,
                requiresMarker: true
            };
            const next = cloneData(this.data);
            next.volumes.push(volume);
            this.commit(next);
            return { ok: true, volume: await this.describeVolume(volume), reconnected: false, existingMarker: true };
        }
        const overlap = this.overlapsExisting(rootPath);
        if (overlap !== null) {
            return { ok: false, reason: overlap };
        }
        const id = this.generateId();
        const createdAt = this.now();
        const label = cleanVolumeLabel(customLabel ?? '') || this.defaultLabelFor(rootPath);
        const marker: VolumeMarker = {
            version: STORAGE_MARKER_VERSION,
            section: this.section,
            volumeId: id,
            label,
            createdAt
        };
        try {
            writeVolumeMarker(rootPath, marker, this.fs.marker);
        } catch (error) {
            return { ok: false, reason: isPermissionOrReadOnlyError(error) ? 'not-writable' : 'failed' };
        }
        const volume: StoredVolume = {
            id,
            label,
            rootPath,
            createdAt,
            isPrimary: false,
            requiresMarker: true
        };
        const next = cloneData(this.data);
        next.volumes.push(volume);
        this.commit(next);
        return { ok: true, volume: await this.describeVolume(volume), reconnected: false, existingMarker: false };
    }

    async renameVolume(volumeId: string, rawLabel: string): Promise<StorageRenameResponse> {
        const index = this.data.volumes.findIndex((volume) => {
            return volume.id === volumeId;
        });
        if (index === -1) {
            return { ok: false, reason: 'not-found' };
        }
        const label = cleanVolumeLabel(rawLabel);
        if (label.length === 0) {
            return { ok: false, reason: 'invalid' };
        }
        const current = this.data.volumes[index]!;
        const updated: StoredVolume = { ...current, label };
        const needsMarkerUpdate = updated.requiresMarker && this.statusOf(current).online;
        if (needsMarkerUpdate) {
            try {
                writeVolumeMarker(
                    updated.rootPath,
                    {
                        version: STORAGE_MARKER_VERSION,
                        section: this.section,
                        volumeId: updated.id,
                        label,
                        createdAt: updated.createdAt
                    },
                    this.fs.marker
                );
            } catch {
                return { ok: false, reason: 'failed' };
            }
        }
        const next = cloneData(this.data);
        next.volumes[index] = updated;
        try {
            this.commit(next);
        } catch {
            if (needsMarkerUpdate) {
                try {
                    writeVolumeMarker(
                        current.rootPath,
                        {
                            version: STORAGE_MARKER_VERSION,
                            section: this.section,
                            volumeId: current.id,
                            label: current.label,
                            createdAt: current.createdAt
                        },
                        this.fs.marker
                    );
                } catch {
                    return { ok: false, reason: 'failed' };
                }
            }
            return { ok: false, reason: 'failed' };
        }
        return { ok: true, volume: await this.describeVolume(updated) };
    }

    volumeIdOfPath(targetPath: string): string | null {
        return this.volumeContaining(targetPath)?.id ?? null;
    }

    private runFallbackSerialized<T>(task: () => Promise<T>): Promise<T> {
        const next = this.fallbackChain.then(task, task);
        this.fallbackChain = next.then(
            () => {
                return undefined;
            },
            () => {
                return undefined;
            }
        );
        return next;
    }

    private async selectAndPromoteFallback(
        failedVolumeId: string | null,
        excludedVolumeIds: ReadonlySet<string>,
        minFreeBytes: number
    ): Promise<StorageFallbackResult | null> {
        const excludedIds = new Set(excludedVolumeIds);
        if (failedVolumeId !== null) {
            excludedIds.add(failedVolumeId);
        }
        const excludedDeviceIds = new Set<number>();
        excludedIds.forEach((id) => {
            const volume = this.getVolume(id);
            if (volume === null) {
                return;
            }
            const status = this.statusOf(volume);
            if (status.online && status.deviceId !== null && status.deviceId !== 0) {
                excludedDeviceIds.add(status.deviceId);
            }
        });
        const isEligibleDevice = (deviceId: number | null): boolean => {
            return deviceId === null || deviceId === 0 || !excludedDeviceIds.has(deviceId);
        };
        const currentDefault = this.getDefaultVolume();
        if (!excludedIds.has(currentDefault.id)) {
            const defaultStatus = this.statusOf(currentDefault);
            if (defaultStatus.online && this.fs.isWritable(currentDefault.rootPath) && isEligibleDevice(defaultStatus.deviceId)) {
                const defaultSpace = await this.fs.readSpace(currentDefault.rootPath);
                if (defaultSpace !== null && defaultSpace.freeBytes >= minFreeBytes) {
                    return {
                        volume: currentDefault,
                        previousDefaultId: currentDefault.id,
                        freeBytes: defaultSpace.freeBytes,
                        switched: false
                    };
                }
            }
        }
        const candidates = this.data.volumes.flatMap((volume) => {
            if (excludedIds.has(volume.id) || volume.id === currentDefault.id) {
                return [];
            }
            const status = this.statusOf(volume);
            if (!status.online || !isEligibleDevice(status.deviceId) || !this.fs.isWritable(volume.rootPath)) {
                return [];
            }
            return [volume];
        });
        if (candidates.length === 0) {
            return null;
        }
        const measured = await Promise.all(
            candidates.map(async (volume) => {
                const space = await this.fs.readSpace(volume.rootPath);
                return { volume, freeBytes: space?.freeBytes ?? null };
            })
        );
        const eligible = measured.filter((entry): entry is { volume: StoredVolume; freeBytes: number } => {
            return entry.freeBytes !== null && entry.freeBytes >= minFreeBytes;
        });
        if (eligible.length === 0) {
            return null;
        }
        eligible.sort((first, second) => {
            if (second.freeBytes !== first.freeBytes) {
                return second.freeBytes - first.freeBytes;
            }
            return first.volume.createdAt - second.volume.createdAt;
        });
        for (const candidate of eligible) {
            const previousDefaultId = this.getDefaultVolumeId();
            const promoted = this.setDefaultVolume(candidate.volume.id);
            if (!promoted.ok) {
                continue;
            }
            const switched = candidate.volume.id !== previousDefaultId;
            if (switched) {
                try {
                    this.options.onDefaultChanged?.(candidate.volume.id, previousDefaultId);
                } catch {
                    void 0;
                }
            }
            return {
                volume: candidate.volume,
                previousDefaultId,
                freeBytes: candidate.freeBytes,
                switched
            };
        }
        return null;
    }

    checkDownloadSpace(
        targetPath: string,
        excludedVolumeIds: ReadonlySet<string> = new Set(),
        minFreeBytes: number = STORAGE_DOWNLOAD_MIN_FREE_BYTES[this.section]
    ): Promise<StorageSpaceCheckResult> {
        return this.runFallbackSerialized(async () => {
            const targetVolume = this.volumeContaining(targetPath);
            if (targetVolume === null || !this.statusOf(targetVolume).online) {
                return { ok: true, fallback: null };
            }
            const isExcluded = excludedVolumeIds.has(targetVolume.id);
            const space = isExcluded ? null : await this.fs.readSpace(targetVolume.rootPath);
            if (!isExcluded && (space === null || space.freeBytes >= minFreeBytes)) {
                return { ok: true, fallback: null };
            }
            if (this.data.volumes.length > 1) {
                const chosen = await this.selectAndPromoteFallback(targetVolume.id, excludedVolumeIds, minFreeBytes);
                if (chosen !== null) {
                    return {
                        ok: true,
                        fallback: { volumeId: chosen.volume.id, rootPath: chosen.volume.rootPath }
                    };
                }
            }
            const measuredFree = space !== null ? space.freeBytes : ((await this.fs.readSpace(targetVolume.rootPath))?.freeBytes ?? null);
            return {
                ok: false,
                volumeId: targetVolume.id,
                volumeLabel: targetVolume.label,
                freeBytes: measuredFree,
                requiredBytes: minFreeBytes
            };
        });
    }

    async notifyFullForPath(targetPath: string, details: StorageFullDetails = {}): Promise<void> {
        if (this.options.onFull === undefined) {
            return;
        }
        const matchedVolume = details.volumeId !== undefined ? this.getVolume(details.volumeId) : this.volumeContaining(targetPath);
        const volumeId = details.volumeId ?? matchedVolume?.id ?? null;
        const volumeLabel = details.volumeLabel ?? matchedVolume?.label ?? this.getDefaultVolume().label;
        let resolvedFree: number | null = details.freeBytes ?? null;
        if (details.freeBytes === undefined && matchedVolume !== null && this.statusOf(matchedVolume).online) {
            const space = await this.fs.readSpace(matchedVolume.rootPath);
            resolvedFree = space?.freeBytes ?? null;
        }
        const event: StorageFullEvent = {
            section: this.section,
            volumeId,
            volumeLabel,
            freeBytes: resolvedFree,
            requiredBytes: details.requiredBytes === undefined ? STORAGE_DOWNLOAD_MIN_FREE_BYTES[this.section] : details.requiredBytes
        };
        try {
            this.options.onFull(event);
        } catch {
            void 0;
        }
    }

    ensureSpaceOrFallback(
        targetPath: string,
        excludedVolumeIds: ReadonlySet<string> = new Set(),
        minFreeBytes: number = STORAGE_SAFETY_MARGIN_BYTES
    ): Promise<StorageFallbackResult | null> {
        if (this.data.volumes.length <= 1) {
            return Promise.resolve(null);
        }
        return this.runFallbackSerialized(async () => {
            if (this.data.volumes.length <= 1) {
                return null;
            }
            const targetVolume = this.volumeContaining(targetPath);
            if (targetVolume === null || !this.statusOf(targetVolume).online) {
                return null;
            }
            if (!excludedVolumeIds.has(targetVolume.id)) {
                const space = await this.fs.readSpace(targetVolume.rootPath);
                if (space === null || space.freeBytes >= minFreeBytes) {
                    return null;
                }
            }
            return this.selectAndPromoteFallback(targetVolume.id, excludedVolumeIds, minFreeBytes);
        });
    }

    switchToFallbackVolume(
        failedPathOrVolumeId: string,
        excludedVolumeIds: ReadonlySet<string> = new Set(),
        minFreeBytes: number = STORAGE_DOWNLOAD_MIN_FREE_BYTES[this.section]
    ): Promise<StorageFallbackResult | null> {
        if (this.data.volumes.length <= 1) {
            return Promise.resolve(null);
        }
        return this.runFallbackSerialized(async () => {
            if (this.data.volumes.length <= 1) {
                return null;
            }
            const failedVolume = this.getVolume(failedPathOrVolumeId) ?? this.volumeContaining(failedPathOrVolumeId);
            if (failedVolume !== null && !this.statusOf(failedVolume).online) {
                return null;
            }
            return this.selectAndPromoteFallback(failedVolume?.id ?? null, excludedVolumeIds, minFreeBytes);
        });
    }

    setDefaultVolume(volumeId: string): StorageSetDefaultResponse {
        const volume = this.getVolume(volumeId);
        if (volume === null) {
            return { ok: false, reason: 'not-found' };
        }
        if (!this.statusOf(volume).online) {
            return { ok: false, reason: 'offline' };
        }
        const next = cloneData(this.data);
        next.defaultVolumeId = volume.id;
        this.commit(next);
        return { ok: true, volumeId: volume.id };
    }

    async reconnectVolume(volumeId: string, chosenPath: string): Promise<StorageReconnectResponse> {
        const index = this.data.volumes.findIndex((volume) => {
            return volume.id === volumeId;
        });
        if (index === -1) {
            return { ok: false, reason: 'not-found' };
        }
        const trimmed = chosenPath.trim();
        if (trimmed.length === 0 || !isStrictAbsolutePath(trimmed, this.platform)) {
            return { ok: false, reason: 'invalid' };
        }
        const rootPath = pathFor(this.platform).resolve(trimmed);
        if (!this.fs.isDirectory(rootPath)) {
            return { ok: false, reason: 'invalid' };
        }
        if (!this.fs.isWritable(rootPath)) {
            return { ok: false, reason: 'not-writable' };
        }
        const marker = readVolumeMarker(rootPath, this.section, this.fs.marker);
        if (marker === null) {
            return { ok: false, reason: 'no-marker' };
        }
        if (marker.volumeId !== volumeId) {
            return { ok: false, reason: 'mismatch' };
        }
        if (this.overlapsExisting(rootPath, volumeId) !== null) {
            return { ok: false, reason: 'overlap' };
        }
        const updated: StoredVolume = {
            ...this.data.volumes[index]!,
            rootPath
        };
        const next = cloneData(this.data);
        next.volumes[index] = updated;
        this.commit(next);
        return { ok: true, volume: await this.describeVolume(updated), relinkedCount: 0 };
    }

    removeVolumeRecord(volumeId: string): { ok: true } | { ok: false; reason: 'not-found' | 'primary' } {
        const index = this.data.volumes.findIndex((volume) => {
            return volume.id === volumeId;
        });
        if (index === -1) {
            return { ok: false, reason: 'not-found' };
        }
        if (this.data.volumes[index]!.isPrimary) {
            return { ok: false, reason: 'primary' };
        }
        const next = cloneData(this.data);
        next.volumes.splice(index, 1);
        if (next.defaultVolumeId === volumeId) {
            const primary =
                next.volumes.find((volume) => {
                    return volume.isPrimary;
                }) ?? next.volumes[0]!;
            next.defaultVolumeId = primary.id;
        }
        this.commit(next);
        return { ok: true };
    }
}
