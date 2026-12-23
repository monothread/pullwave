import { checkFreeSpace, readSpaceSnapshot } from '@main/services/storage/freeSpace';
import { cleanTempDirs, makeTempDir } from '../../../helpers/tempDir';

afterEach(() => {
    cleanTempDirs();
});

describe('freeSpace', () => {
    it('reads total and free space from an existing ancestor directory', async () => {
        const dir = makeTempDir();
        const space = await readSpaceSnapshot(`${dir}/nested/missing/folder`);
        expect(space).not.toBeNull();
        expect(space!.totalBytes).toBeGreaterThan(0);
        expect(space!.freeBytes).toBeGreaterThanOrEqual(0);
    });

    it('returns ok when free space covers required bytes plus margin', async () => {
        const result = await checkFreeSpace(
            '/fake',
            1000,
            async () => {
                return { totalBytes: 5000, freeBytes: 2500 };
            },
            500
        );
        expect(result).toEqual({ ok: true, freeBytes: 2500, totalBytes: 5000 });
    });

    it('returns insufficient when free space is below required bytes plus margin', async () => {
        const result = await checkFreeSpace(
            '/fake',
            1000,
            async () => {
                return { totalBytes: 5000, freeBytes: 1200 };
            },
            500
        );
        expect(result).toEqual({ ok: false, requiredBytes: 1500, freeBytes: 1200 });
    });

    it('returns null when readSpace fails', async () => {
        const result = await checkFreeSpace('/fake', 100, async () => {
            return null;
        });
        expect(result).toBeNull();
    });
});
