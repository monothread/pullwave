import { lstatSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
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
    }
};

export function cleanVolumeLabel(raw: string): string {
    return raw.trim().slice(0, MAX_VOLUME_LABEL_LENGTH).trim();
}

export function isValidVolumeId(value: unknown): value is string {
    return typeof value === 'string' && VOLUME_ID_PATTERN.test(value);
}

export function markerPathFor(rootPath: string, section: StorageSection): string {
    return join(rootPath, STORAGE_MARKER_FILES[section]);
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
    fs: Pick<VolumeMarkerFs, 'read'> = defaultVolumeMarkerFs
): VolumeMarker | null {
    const raw = fs.read(markerPathFor(rootPath, section));
    if (raw === null) {
        return null;
    }
    return parseVolumeMarker(raw, section);
}

export function writeVolumeMarker(
    rootPath: string,
    marker: VolumeMarker,
    fs: Pick<VolumeMarkerFs, 'writeAtomic'> = defaultVolumeMarkerFs
): void {
    if (fs === defaultVolumeMarkerFs) {
        mkdirSync(rootPath, { recursive: true });
    }
    fs.writeAtomic(markerPathFor(rootPath, marker.section), `${JSON.stringify(marker, null, 2)}\n`);
}
