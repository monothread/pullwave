import { createHash, randomBytes } from 'node:crypto';
import { closeSync, fsyncSync, lstatSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { dirname } from 'node:path';
import { createReadStream } from 'node:fs';

const RETRY_CODES: ReadonlySet<string> = new Set(['EPERM', 'EACCES', 'EBUSY']);
const IGNORED_DIR_FSYNC_CODES: ReadonlySet<string> = new Set(['EPERM', 'EISDIR', 'EINVAL', 'EBADF', 'ENOTSUP', 'EOPNOTSUPP']);
const RETRY_COUNT = 5;

function sleepSync(milliseconds: number): void {
    const buffer = new SharedArrayBuffer(4);
    const view = new Int32Array(buffer);
    Atomics.wait(view, 0, 0, milliseconds);
}

function errorCodeOf(error: unknown): string {
    return typeof error === 'object' && error !== null && 'code' in error ? String((error as { code: unknown }).code) : '';
}

function shortTempPath(filePath: string): string {
    return `${filePath}.${randomBytes(3).toString('hex')}.tmp`;
}

export function fsyncDirectory(directoryPath: string): void {
    let fd: number | null = null;
    try {
        fd = openSync(directoryPath, 'r');
        fsyncSync(fd);
    } catch (error) {
        const code = errorCodeOf(error);
        if (!IGNORED_DIR_FSYNC_CODES.has(code)) {
            if (code === 'EIO' || code === 'ENOSPC') {
                throw error;
            }
        }
    } finally {
        if (fd !== null) {
            try {
                closeSync(fd);
            } catch {
                void 0;
            }
        }
    }
}

export function assertNotSymlink(filePath: string): void {
    try {
        if (lstatSync(filePath).isSymbolicLink()) {
            throw new Error(`Refusing to write through a symbolic link: ${filePath}`);
        }
    } catch (error) {
        if (errorCodeOf(error) !== 'ENOENT') {
            throw error;
        }
    }
}

export function renameWithRetrySync(from: string, to: string): void {
    let lastError: unknown;
    for (let attempt = 0; attempt <= RETRY_COUNT; attempt += 1) {
        try {
            renameSync(from, to);
            return;
        } catch (error) {
            lastError = error;
            if (!RETRY_CODES.has(errorCodeOf(error)) || attempt === RETRY_COUNT) {
                throw error;
            }
            sleepSync(20 * (attempt + 1));
        }
    }
    throw lastError;
}

function writeRawTempAtomicSync(filePath: string, content: string): void {
    assertNotSymlink(filePath);
    const tempPath = shortTempPath(filePath);
    assertNotSymlink(tempPath);
    let fd: number | null = null;
    try {
        fd = openSync(tempPath, 'wx', 0o600);
        writeFileSync(fd, content, 'utf-8');
        fsyncSync(fd);
        closeSync(fd);
        fd = null;
        renameWithRetrySync(tempPath, filePath);
        fsyncDirectory(dirname(filePath));
    } catch (error) {
        if (fd !== null) {
            try {
                closeSync(fd);
            } catch {
                void 0;
            }
        }
        try {
            rmSync(tempPath, { force: true });
        } catch {
            throw error;
        }
        throw error;
    }
}

export function writeFileAtomicSync(filePath: string, content: string, options: { backup?: boolean } = {}): void {
    assertNotSymlink(filePath);
    if (options.backup === true) {
        let existing: string | null = null;
        try {
            existing = readFileSync(filePath, 'utf-8');
        } catch (error) {
            if (errorCodeOf(error) !== 'ENOENT') {
                throw error;
            }
        }
        if (existing !== null) {
            writeRawTempAtomicSync(`${filePath}.bak`, existing);
        }
    }
    writeRawTempAtomicSync(filePath, content);
}

export async function sha256OfFile(filePath: string): Promise<string> {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    for await (const chunk of stream) {
        hash.update(chunk as Uint8Array);
    }
    return hash.digest('hex');
}

export async function copyFileDurable(
    from: string,
    to: string,
    onTempPath?: (tempPath: string | null) => void
): Promise<{ bytes: number; sha256: string }> {
    assertNotSymlink(to);
    const tempPath = shortTempPath(to);
    assertNotSymlink(tempPath);
    onTempPath?.(tempPath);
    const sourceHash = createHash('sha256');
    let bytes = 0;
    let destinationHandle: Awaited<ReturnType<typeof open>> | null = null;
    try {
        destinationHandle = await open(tempPath, 'wx', 0o644);
        const readStream = createReadStream(from);
        for await (const chunk of readStream) {
            const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            let offset = 0;
            while (offset < buffer.length) {
                const { bytesWritten } = await destinationHandle.write(buffer, offset, buffer.length - offset);
                offset += bytesWritten;
            }
            bytes += buffer.length;
            sourceHash.update(buffer);
        }
        await destinationHandle.sync();
        await destinationHandle.close();
        destinationHandle = null;
        const expectedHash = sourceHash.digest('hex');
        const actualHash = await sha256OfFile(tempPath);
        if (actualHash !== expectedHash) {
            throw new Error(`Checksum mismatch after copying ${from} to ${to}`);
        }
        renameWithRetrySync(tempPath, to);
        onTempPath?.(null);
        fsyncDirectory(dirname(to));
        return { bytes, sha256: expectedHash };
    } catch (error) {
        if (destinationHandle !== null) {
            try {
                await destinationHandle.close();
            } catch {
                void 0;
            }
        }
        onTempPath?.(null);
        try {
            rmSync(tempPath, { force: true });
        } catch {
            throw error;
        }
        throw error;
    }
}
