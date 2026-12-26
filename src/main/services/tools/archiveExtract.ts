import { spawn } from 'node:child_process';
import { chmodSync, createWriteStream } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import * as tar from 'tar';
import yauzl from 'yauzl';
import type { ArchiveFormat } from '@shared/tools';
import { killProcessTree } from '../processTree';

export class ArchiveError extends Error {}

export interface ExtractOptions {
    destination: string;
    stripComponents: number;
    exclude: readonly string[];
    signal?: AbortSignal;
}

export function stripPath(path: string, components: number): string | null {
    const parts = path.replace(/\\/g, '/').split('/').filter((part) => {
        return part.length > 0 && part !== '.';
    });
    const rest = parts.slice(components);
    return rest.length > 0 ? rest.join('/') : null;
}

export function isExcluded(strippedPath: string, exclude: readonly string[]): boolean {
    return exclude.some((folder) => {
        return strippedPath === folder || strippedPath.startsWith(`${folder}/`);
    });
}

export function safeTarget(destination: string, strippedPath: string): string {
    const root = resolve(destination);
    const target = resolve(root, strippedPath);
    if (target !== root && !target.startsWith(root + sep)) {
        throw new ArchiveError(`The archive has a path outside its folder: ${strippedPath}`);
    }
    return target;
}

async function extractTarGz(file: string, options: ExtractOptions): Promise<void> {
    if (options.signal?.aborted === true) {
        throw new ArchiveError('Extraction cancelled');
    }
    await mkdir(options.destination, { recursive: true });
    await tar.x({
        file,
        cwd: options.destination,
        strip: options.stripComponents,
        filter: (path) => {
            if (options.signal?.aborted === true) {
                throw new ArchiveError('Extraction cancelled');
            }
            const stripped = stripPath(path, options.stripComponents);
            return stripped !== null && !isExcluded(stripped, options.exclude);
        }
    });
}

function systemTar(platform: NodeJS.Platform): string {
    return platform === 'win32' ? join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
}

const TAR_TIMEOUT_MS = 300_000;
const TAR_KILL_GRACE_MS = 2_000;

export type RunTar = (command: string, args: string[], signal?: AbortSignal) => Promise<void>;

function defaultRunTar(command: string, args: string[], signal?: AbortSignal): Promise<void> {
    if (signal?.aborted === true) {
        return Promise.reject(new ArchiveError('Extraction cancelled'));
    }
    return new Promise((resolveRun, reject) => {
        const child = spawn(command, args, {
            detached: process.platform !== 'win32',
            stdio: ['ignore', 'ignore', 'pipe'],
            windowsHide: true
        });
        let stderr = '';
        let settled = false;
        let killTimer: ReturnType<typeof setTimeout> | null = null;
        let forcedError: ArchiveError | null = null;

        const finish = (error: ArchiveError | null): void => {
            if (settled) {
                return;
            }
            settled = true;
            clearTimeout(timeout);
            if (killTimer !== null) {
                clearTimeout(killTimer);
            }
            signal?.removeEventListener('abort', onAbort);
            if (error === null) {
                resolveRun();
            } else {
                reject(error);
            }
        };

        const terminate = (error: ArchiveError): void => {
            if (forcedError !== null) {
                return;
            }
            forcedError = error;
            killProcessTree(child, process.platform, undefined, 'SIGTERM');
            killTimer = setTimeout(() => {
                if (!settled) {
                    killProcessTree(child, process.platform, undefined, 'SIGKILL');
                    killTimer = setTimeout(() => {
                        finish(error);
                    }, TAR_KILL_GRACE_MS);
                }
            }, TAR_KILL_GRACE_MS);
        };

        const onAbort = (): void => {
            terminate(new ArchiveError('Extraction cancelled'));
        };
        const timeout = setTimeout(() => {
            terminate(new ArchiveError('tar timed out while unpacking the archive'));
        }, TAR_TIMEOUT_MS);

        signal?.addEventListener('abort', onAbort, { once: true });
        child.stderr.on('data', (chunk: Buffer) => {
            stderr = (stderr + chunk.toString('utf-8')).slice(-8000);
        });
        child.on('error', (error) => {
            const missing = (error as { code?: unknown }).code === 'ENOENT';
            finish(
                forcedError ??
                    new ArchiveError(
                        missing
                            ? 'The tar program of the system was not found, and it is needed to unpack this file'
                            : `tar could not unpack the file (it needs to know xz): ${stderr.trim() || error.message}`
                    )
            );
        });
        child.on('close', (code) => {
            if (forcedError !== null) {
                finish(forcedError);
                return;
            }
            if (code === 0) {
                finish(null);
                return;
            }
            finish(new ArchiveError(`tar could not unpack the file (it needs to know xz): ${stderr.trim() || `exit code ${String(code)}`}`));
        });
    });
}

async function extractTarXz(file: string, options: ExtractOptions, run: RunTar, platform: NodeJS.Platform): Promise<void> {
    await mkdir(options.destination, { recursive: true });
    const args = ['-xJf', file, '-C', options.destination, `--strip-components=${String(options.stripComponents)}`];
    if (options.signal === undefined) {
        await run(systemTar(platform), args);
    } else {
        await run(systemTar(platform), args, options.signal);
    }
    for (const folder of options.exclude) {
        await rm(safeTarget(options.destination, folder), { recursive: true, force: true });
    }
}

const MODE_TYPE_MASK = 0o170000;
const MODE_SYMLINK = 0o120000;
const MODE_DIRECTORY = 0o040000;

function openZip(file: string): Promise<yauzl.ZipFile> {
    return new Promise((resolveOpen, reject) => {
        yauzl.open(file, { lazyEntries: true, autoClose: true }, (error, zip) => {
            if (error !== null || zip === undefined) {
                reject(error ?? new ArchiveError('The archive could not be opened'));
                return;
            }
            resolveOpen(zip);
        });
    });
}

function openEntry(zip: yauzl.ZipFile, entry: yauzl.Entry): Promise<NodeJS.ReadableStream> {
    return new Promise((resolveOpen, reject) => {
        zip.openReadStream(entry, (error, stream) => {
            if (error !== null || stream === undefined) {
                reject(error ?? new ArchiveError('An entry of the archive could not be read'));
                return;
            }
            resolveOpen(stream);
        });
    });
}

async function writeZipEntry(zip: yauzl.ZipFile, entry: yauzl.Entry, target: string): Promise<void> {
    const mode = entry.externalFileAttributes >>> 16;
    const kind = mode & MODE_TYPE_MASK;
    if (kind === MODE_SYMLINK) {
        return;
    }
    if (entry.fileName.endsWith('/') || kind === MODE_DIRECTORY) {
        await mkdir(target, { recursive: true });
        return;
    }
    await mkdir(dirname(target), { recursive: true });
    await pipeline(await openEntry(zip, entry), createWriteStream(target));
    if ((mode & 0o111) !== 0) {
        chmodSync(target, 0o755);
    }
}

async function extractZip(file: string, options: ExtractOptions): Promise<void> {
    await mkdir(options.destination, { recursive: true });
    const zip = await openZip(file);
    await new Promise<void>((resolveAll, reject) => {
        let failed = false;
        const fail = (error: unknown): void => {
            failed = true;
            zip.close();
            reject(error);
        };
        zip.on('error', fail);
        zip.on('end', () => {
            if (!failed) {
                resolveAll();
            }
        });
        zip.on('entry', (entry: yauzl.Entry) => {
            if (options.signal?.aborted === true) {
                fail(new ArchiveError('Extraction cancelled'));
                return;
            }
            const stripped = stripPath(entry.fileName, options.stripComponents);
            if (stripped === null || isExcluded(stripped, options.exclude)) {
                zip.readEntry();
                return;
            }
            let target: string;
            try {
                target = safeTarget(options.destination, stripped);
            } catch (error) {
                fail(error);
                return;
            }
            writeZipEntry(zip, entry, target).then(
                () => {
                    zip.readEntry();
                },
                (error: unknown) => {
                    fail(error);
                }
            );
        });
        zip.readEntry();
    });
}

export async function extractArchive(format: ArchiveFormat, file: string, options: ExtractOptions, run: RunTar = defaultRunTar, platform: NodeJS.Platform = process.platform): Promise<void> {
    if (format === 'tar.gz') {
        await extractTarGz(file, options);
        return;
    }
    if (format === 'tar.xz') {
        await extractTarXz(file, options, run, platform);
        return;
    }
    if (format === 'raw') {
        throw new ArchiveError('A file that is not packed has nothing to unpack');
    }
    await extractZip(file, options);
}
