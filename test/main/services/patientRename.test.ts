import { rename } from 'node:fs/promises';
import { renameWhenFree } from '@main/services/patientRename';

vi.mock('node:fs/promises', () => {
    return { rename: vi.fn() };
});

const renaming = vi.mocked(rename);

function refusal(code: string): Error {
    return Object.assign(new Error(code), { code });
}

beforeEach(() => {
    renaming.mockReset();
});

describe('renameWhenFree', () => {
    it('renames once when nothing holds the file', async () => {
        await renameWhenFree('/a', '/b');
        expect(renaming.mock.calls).toEqual([['/a', '/b']]);
    });

    it.each(['EPERM', 'EACCES', 'EBUSY'])('tries again while the file is held (%s)', async (code) => {
        renaming.mockRejectedValueOnce(refusal(code)).mockRejectedValueOnce(refusal(code));
        await renameWhenFree('/a', '/b');
        expect(renaming).toHaveBeenCalledTimes(3);
    });

    it('gives up after five times, with the reason', async () => {
        renaming.mockRejectedValue(refusal('EBUSY'));
        await expect(renameWhenFree('/a', '/b')).rejects.toThrow('EBUSY');
        expect(renaming).toHaveBeenCalledTimes(5);
    });

    it('does not insist on another problem', async () => {
        renaming.mockRejectedValue(refusal('ENOSPC'));
        await expect(renameWhenFree('/a', '/b')).rejects.toThrow('ENOSPC');
        expect(renaming).toHaveBeenCalledTimes(1);
    });
});
