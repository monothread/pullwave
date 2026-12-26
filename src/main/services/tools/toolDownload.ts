import { createHash } from 'node:crypto';
import { createWriteStream, rmSync, type WriteStream } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';

export const IDLE_TIMEOUT_MS = 30_000;
export const SIZE_TOLERANCE = 1.1;
export const PROGRESS_INTERVAL_MS = 100;

export class ToolDownloadError extends Error {}

export interface DownloadProgress {
    bytesDone: number;
    bytesTotal: number;
}

export interface DownloadOptions {
    url: string;
    destination: string;
    expectedBytes: number;
    onProgress?: (progress: DownloadProgress) => void;
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
    idleTimeoutMs?: number;
}

export interface DownloadResult {
    sha256: string;
    bytes: number;
}

function ignore(): void {
    return undefined;
}

function writeChunk(stream: WriteStream, chunk: Uint8Array): Promise<void> {
    return new Promise((resolve, reject) => {
        stream.write(chunk, (error) => {
            if (error === null || error === undefined) {
                resolve();
            } else {
                reject(error);
            }
        });
    });
}

function endStream(stream: WriteStream): Promise<void> {
    return new Promise((resolve, reject) => {
        stream.end((error?: Error | null) => {
            if (error === null || error === undefined) {
                resolve();
            } else {
                reject(error);
            }
        });
    });
}

export async function downloadFile(options: DownloadOptions): Promise<DownloadResult> {
    const { url, destination, expectedBytes, onProgress, signal, fetchImpl = fetch, idleTimeoutMs = IDLE_TIMEOUT_MS } = options;
    if (!url.startsWith('https://')) {
        throw new ToolDownloadError('Only https addresses can be downloaded');
    }
    await mkdir(dirname(destination), { recursive: true });
    const idle = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const restartTimer = (): void => {
        clearTimeout(timer);
        timer = setTimeout(() => {
            idle.abort();
        }, idleTimeoutMs);
    };
    const combined = signal === undefined ? idle.signal : AbortSignal.any([signal, idle.signal]);
    const hash = createHash('sha256');
    let file: WriteStream | null = null;
    try {
        restartTimer();
        const response = await fetchImpl(url, { signal: combined, redirect: 'follow' });
        if (!response.ok || response.body === null) {
            throw new ToolDownloadError(`The server answered ${response.status}`);
        }
        if (response.url.length > 0 && !response.url.startsWith('https://')) {
            throw new ToolDownloadError('Only https addresses can be downloaded');
        }
        const output = createWriteStream(destination);
        output.on('error', ignore);
        file = output;
        const headerLength = Number(response.headers.get('content-length'));
        const bytesTotal = Number.isFinite(headerLength) && headerLength > 0 ? headerLength : expectedBytes;
        const limit = Math.ceil(expectedBytes * SIZE_TOLERANCE);
        let bytesDone = 0;
        let lastProgressAt: number | null = null;
        let lastReportedBytes = 0;
        const reader = response.body.getReader();
        for (;;) {
            const { done, value } = await reader.read();
            if (done) {
                break;
            }
            restartTimer();
            bytesDone += value.byteLength;
            if (bytesDone > limit) {
                await reader.cancel();
                throw new ToolDownloadError('The download is larger than expected');
            }
            hash.update(value);
            await writeChunk(output, value);
            const now = Date.now();
            if (onProgress !== undefined && (lastProgressAt === null || now - lastProgressAt >= PROGRESS_INTERVAL_MS)) {
                lastProgressAt = now;
                lastReportedBytes = bytesDone;
                onProgress({ bytesDone, bytesTotal });
            }
        }
        if (onProgress !== undefined && bytesDone !== lastReportedBytes) {
            onProgress({ bytesDone, bytesTotal });
        }
        await endStream(output);
        return { sha256: hash.digest('hex'), bytes: bytesDone };
    } catch (error) {
        file?.destroy();
        try {
            rmSync(destination, { force: true, maxRetries: 3, retryDelay: 50 });
        } catch {
            void 0;
        }
        if (error instanceof ToolDownloadError) {
            throw error;
        }
        if (signal?.aborted === true) {
            throw error;
        }
        throw new ToolDownloadError(idle.signal.aborted ? 'The download stopped receiving data' : error instanceof Error ? error.message : String(error));
    } finally {
        clearTimeout(timer);
    }
}
