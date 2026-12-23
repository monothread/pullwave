import { existsSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { copyFileDurable, sha256OfFile, writeFileAtomicSync } from '@main/services/storage/atomicWrite';
import { cleanTempDirs, makeTempDir } from '../../../helpers/tempDir';

afterEach(() => {
    cleanTempDirs();
});

describe('atomicWrite', () => {
    it('writes atomically, creates a backup on overwrite, and leaves no temp files', () => {
        const dir = makeTempDir();
        const target = join(dir, 'registry.json');

        writeFileAtomicSync(target, '{"v":1}', { backup: true });
        expect(readFileSync(target, 'utf-8')).toBe('{"v":1}');
        expect(existsSync(`${target}.bak`)).toBe(false);

        writeFileAtomicSync(target, '{"v":2}', { backup: true });
        expect(readFileSync(target, 'utf-8')).toBe('{"v":2}');
        expect(readFileSync(`${target}.bak`, 'utf-8')).toBe('{"v":1}');
        expect(readdirSync(dir).sort()).toEqual(['registry.json', 'registry.json.bak']);
    });

    it('refuses to write through a symbolic link', () => {
        const dir = makeTempDir();
        const real = join(dir, 'real.json');
        const link = join(dir, 'link.json');
        writeFileSync(real, 'original');
        symlinkSync(real, link);

        expect(() => {
            writeFileAtomicSync(link, 'tampered');
        }).toThrow(/symbolic link/i);
        expect(readFileSync(real, 'utf-8')).toBe('original');
    });

    it('copies a file durably with sha256 verification and leaves no temp file', async () => {
        const dir = makeTempDir();
        const source = join(dir, 'source.bin');
        const destination = join(dir, 'destination.bin');
        writeFileSync(source, 'durable-payload-123456789');

        const result = await copyFileDurable(source, destination);
        expect(result.bytes).toBe(25);
        expect(result.sha256).toBe(await sha256OfFile(source));
        expect(readFileSync(destination, 'utf-8')).toBe('durable-payload-123456789');
        expect(readdirSync(dir).sort()).toEqual(['destination.bin', 'source.bin']);
    });

    it('refuses durable copy through a symlink destination', async () => {
        const dir = makeTempDir();
        const source = join(dir, 'source.bin');
        const real = join(dir, 'real.bin');
        const link = join(dir, 'link.bin');
        writeFileSync(source, 'new');
        writeFileSync(real, 'old');
        symlinkSync(real, link);

        await expect(copyFileDurable(source, link)).rejects.toThrow(/symbolic link/i);
        expect(readFileSync(real, 'utf-8')).toBe('old');
    });

    it('cleans up temporary files when writeFileAtomicSync fails on a directory target', () => {
        const dir = makeTempDir();
        const folderTarget = join(dir, 'folder');
        writeFileSync(join(dir, 'keep.txt'), 'ok');
        expect(() => {
            writeFileAtomicSync(dir, 'cannot-overwrite-dir');
        }).toThrow();
        expect(existsSync(folderTarget)).toBe(false);
        expect(readdirSync(dir)).toEqual(['keep.txt']);
    });
});
