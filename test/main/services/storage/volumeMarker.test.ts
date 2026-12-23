import { existsSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { STORAGE_MARKER_FILES, STORAGE_MARKER_VERSION, type VolumeMarker } from '@shared/storage';
import {
    cleanVolumeLabel,
    isValidVolumeId,
    markerPathFor,
    parseVolumeMarker,
    readVolumeMarker,
    removeVolumeMarker,
    writeVolumeMarker
} from '@main/services/storage/volumeMarker';
import { cleanTempDirs, makeTempDir } from '../../../helpers/tempDir';

afterEach(() => {
    cleanTempDirs();
});

describe('volumeMarker', () => {
    it('writes and reads separate anime and manga markers in the same folder without collision', () => {
        const root = makeTempDir();
        const animeMarker: VolumeMarker = {
            version: STORAGE_MARKER_VERSION,
            section: 'anime',
            volumeId: 'anime-1',
            label: 'Anime USB',
            createdAt: 1700000000000
        };
        const mangaMarker: VolumeMarker = {
            version: STORAGE_MARKER_VERSION,
            section: 'manga',
            volumeId: 'manga-1',
            label: 'Manga USB',
            createdAt: 1700000000001
        };
        writeVolumeMarker(root, animeMarker);
        writeVolumeMarker(root, mangaMarker);

        expect(existsSync(markerPathFor(root, 'anime'))).toBe(true);
        expect(existsSync(markerPathFor(root, 'manga'))).toBe(true);
        expect(readVolumeMarker(root, 'anime')).toEqual(animeMarker);
        expect(readVolumeMarker(root, 'manga')).toEqual(mangaMarker);
    });

    it('rejects invalid marker payloads, mismatched sections, and missing files', () => {
        const root = makeTempDir();
        expect(readVolumeMarker(root, 'anime')).toBeNull();

        expect(parseVolumeMarker('not json', 'anime')).toBeNull();
        expect(parseVolumeMarker('null', 'anime')).toBeNull();
        expect(parseVolumeMarker(JSON.stringify({ version: 2, section: 'anime', volumeId: 'a', label: 'x', createdAt: 1 }), 'anime')).toBeNull();
        expect(parseVolumeMarker(JSON.stringify({ version: 1, section: 'manga', volumeId: 'a', label: 'x', createdAt: 1 }), 'anime')).toBeNull();
        expect(parseVolumeMarker(JSON.stringify({ version: 1, section: 'anime', volumeId: '../bad', label: 'x', createdAt: 1 }), 'anime')).toBeNull();
        expect(parseVolumeMarker(JSON.stringify({ version: 1, section: 'anime', volumeId: 'ok', label: 'x', createdAt: 'nope' }), 'anime')).toBeNull();
    });

    it('falls back to volumeId when marker label is blank', () => {
        const parsed = parseVolumeMarker(JSON.stringify({ version: 1, section: 'manga', volumeId: 'vol-abc', label: '   ', createdAt: 42 }), 'manga');
        expect(parsed).toEqual({ version: 1, section: 'manga', volumeId: 'vol-abc', label: 'vol-abc', createdAt: 42 });
    });

    it('ignores symbolic link marker files', () => {
        const root = makeTempDir();
        const target = join(makeTempDir(), 'real.json');
        writeFileSync(target, JSON.stringify({ version: 1, section: 'anime', volumeId: 'vol-1', label: 'Target', createdAt: 1 }));
        symlinkSync(target, join(root, STORAGE_MARKER_FILES.anime));

        expect(readVolumeMarker(root, 'anime')).toBeNull();
    });

    it('validates volume ids and trims labels', () => {
        expect(isValidVolumeId('primary')).toBe(true);
        expect(isValidVolumeId('abc_123-xyz')).toBe(true);
        expect(isValidVolumeId('')).toBe(false);
        expect(isValidVolumeId('../escape')).toBe(false);
        expect(cleanVolumeLabel('  External SSD  ')).toBe('External SSD');
        expect(cleanVolumeLabel('a'.repeat(100)).length).toBe(60);
    });

    it('leaves no temp file behind after writing', () => {
        const root = makeTempDir();
        writeVolumeMarker(root, { version: 1, section: 'anime', volumeId: 'vol-9', label: 'Disk 9', createdAt: 123 });
        const raw = readFileSync(markerPathFor(root, 'anime'), 'utf-8');
        expect(JSON.parse(raw)).toEqual({ version: 1, section: 'anime', volumeId: 'vol-9', label: 'Disk 9', createdAt: 123 });
        expect(existsSync(`${markerPathFor(root, 'anime')}.tmp`)).toBe(false);
    });

    it('removes a regular marker file, ignores symlinks and missing files, and delegates to custom remove', () => {
        const root = makeTempDir();
        writeVolumeMarker(root, { version: 1, section: 'anime', volumeId: 'vol-10', label: 'Disk 10', createdAt: 124 });
        expect(existsSync(markerPathFor(root, 'anime'))).toBe(true);
        removeVolumeMarker(root, 'anime');
        expect(existsSync(markerPathFor(root, 'anime'))).toBe(false);

        removeVolumeMarker(root, 'anime');
        expect(existsSync(markerPathFor(root, 'anime'))).toBe(false);

        const target = join(makeTempDir(), 'real-marker.json');
        writeFileSync(target, 'keep');
        const linkPath = markerPathFor(root, 'manga');
        symlinkSync(target, linkPath);
        removeVolumeMarker(root, 'manga');
        expect(existsSync(target)).toBe(true);
        expect(existsSync(linkPath)).toBe(true);

        const removed: string[] = [];
        const customRemoved = removeVolumeMarker(root, 'anime', {
            remove: (path) => {
                removed.push(path);
                return true;
            }
        });
        expect(customRemoved).toBe(true);
        expect(removed).toEqual([markerPathFor(root, 'anime')]);

        writeVolumeMarker(root, { version: 1, section: 'anime', volumeId: 'vol-keep', label: 'Keep', createdAt: 125 });
        const omittedRemoved = removeVolumeMarker(root, 'anime', {});
        expect(omittedRemoved).toBe(false);
        expect(existsSync(markerPathFor(root, 'anime'))).toBe(true);

        expect(markerPathFor('C:\\Anime', 'anime', 'win32')).toBe(`C:\\Anime\\${STORAGE_MARKER_FILES.anime}`);
    });
});
