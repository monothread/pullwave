import { rename } from 'node:fs/promises';
import { setTimeout as pause } from 'node:timers/promises';

const HELD_CODES: ReadonlySet<unknown> = new Set(['EPERM', 'EACCES', 'EBUSY']);
const RETRY_DELAYS_MS = [40, 80, 160, 320];

function isHeld(error: unknown): boolean {
    return error instanceof Error && 'code' in error && HELD_CODES.has(error.code);
}

export async function renameWhenFree(from: string, to: string): Promise<void> {
    for (const delay of RETRY_DELAYS_MS) {
        try {
            await rename(from, to);
            return;
        } catch (error) {
            if (!isHeld(error)) {
                throw error;
            }
            await pause(delay);
        }
    }
    await rename(from, to);
}
