import { lstatSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { posix, win32 } from 'node:path';
import {
    MAX_VOLUME_LABEL_LENGTH,
    STORAGE_MARKER_FILES,
    STORAGE_MARKER_VERSION,
    type StorageSection,
    type VolumeMarker
} from '@shared/storage';
import { writeFileAtomicSync } from './atomicWrite';

const MAX_MARKER_BYTES = 16 * 1024;
const VOLUME_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,80}$/;

export interface VolumeMarkerFs {
    read: (path: string) => string | null;
    writeAtomic: (path: string, content: string) => void;
    remove?: (path: string) => boolean | void;
}

export const defaultVolumeMarkerFs: VolumeMarkerFs = {
    read: (path) => {
        try {
            const stats = lstatSync(path);
            if (!stats.isFile() || stats.isSymbolicLink() || stats.size > MAX_MARKER_BYTES) {
                return null;
            }
            return readFileSync(path, 'utf-8');
        } catch {
            return null;
        }
    },
    writeAtomic: (path, content) => {
        writeFileAtomicSync(path, content);
    },
    remove: (path) => {
        try {
            const stats = lstatSync(path);
            if (!stats.isFile() || stats.isSymbolicLink()) {
                return false;
            }
            rmSync(path, { force: true });
            return true;
        } catch (error) {
            const code = typeof error === 'object' && error !== null && 'code' in error ? String((error as { code: unknown }).code) : '';
            return code === 'ENOENT';
        }
    }
};

export function cleanVolumeLabel(raw: string): string {
    return raw.trim().slice(0, MAX_VOLUME_LABEL_LENGTH).trim();
}

export function isValidVolumeId(value: unknown): value is string {
    return typeof value === 'string' && VOLUME_ID_PATTERN.test(value);
}

export function markerPathFor(rootPath: string, section: StorageSection, platform: NodeJS.Platform = process.platform): string {
    const pathApi = platform === 'win32' ? win32 : posix;
    return pathApi.join(rootPath, STORAGE_MARKER_FILES[section]);
}

export function parseVolumeMarker(raw: string, expectedSection: StorageSection): VolumeMarker | null {
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        return null;
    }
    if (typeof parsed !== 'object' || parsed === null) {
        return null;
    }
    const { version, section, volumeId, label, createdAt } = parsed as Record<string, unknown>;
    if (
        version !== STORAGE_MARKER_VERSION ||
        section !== expectedSection ||
        !isValidVolumeId(volumeId) ||
        typeof label !== 'string' ||
        typeof createdAt !== 'number' ||
        !Number.isFinite(createdAt)
    ) {
        return null;
    }
    const cleanedLabel = cleanVolumeLabel(label);
    return {
        version: STORAGE_MARKER_VERSION,
        section: expectedSection,
        volumeId,
        label: cleanedLabel.length > 0 ? cleanedLabel : volumeId,
        createdAt
    };
}

export function readVolumeMarker(
    rootPath: string,
    section: StorageSection,
    fs: Pick<VolumeMarkerFs, 'read'> = defaultVolumeMarkerFs,
    platform: NodeJS.Platform = process.platform
): VolumeMarker | null {
    const raw = fs.read(markerPathFor(rootPath, section, platform));
    if (raw === null) {
        return null;
    }
    return parseVolumeMarker(raw, section);
}

export function writeVolumeMarker(
    rootPath: string,
    marker: VolumeMarker,
    fs: Pick<VolumeMarkerFs, 'writeAtomic'> = defaultVolumeMarkerFs,
    platform: NodeJS.Platform = process.platform
): void {
    if (fs === defaultVolumeMarkerFs) {
        mkdirSync(rootPath, { recursive: true });
    }
    fs.writeAtomic(markerPathFor(rootPath, marker.section, platform), `${JSON.stringify(marker, null, 2)}\n`);
}

export function removeVolumeMarker(
    rootPath: string,
    section: StorageSection,
    fs: Pick<VolumeMarkerFs, 'remove'> = defaultVolumeMarkerFs,
    platform: NodeJS.Platform = process.platform
): boolean {
    const target = markerPathFor(rootPath, section, platform);
    if (fs.remove !== undefined) {
        const result = fs.remove(target);
        return result !== false;
    }
    if (fs === defaultVolumeMarkerFs) {
        return defaultVolumeMarkerFs.remove?.(target) !== false;
    }
    return false;
}
