import { spawn } from 'node:child_process';
import { chmodSync, lstatSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { AnkiVoicevoxStatus } from '@shared/anki';
import type { ToolError, ToolErrorCode, ToolState } from '@shared/tools';
import { renameWhenFree } from './patientRename';
import { killProcessTree } from './processTree';
import { programPlatform, type ProgramPlatform } from './tools/programSpecs';
import { downloadFile, ToolDownloadError } from './tools/toolDownload';
import { MARKER_FILE } from './tools/toolInstaller';

export const VOICEVOX_CORE_VERSION = '0.17.0';
export const VOICEVOX_VOICE_MODEL = '0.vvm';
export const VOICEVOX_DOWNLOADER_URL = `https://github.com/VOICEVOX/voicevox_core/releases/download/${VOICEVOX_CORE_VERSION}`;

const DOWNLOAD_SHARE = 35;
const EXTRACT_PERCENT = 45;
const DOWNLOADER_TIMEOUT_MS = 10 * 60_000;
const KILL_GRACE_MS = 2_000;

export interface VoicevoxDownloaderSpec {
    filename: string;
    url: string;
    sha256: string;
    sizeBytes: number;
}

export const VOICEVOX_DOWNLOADERS: Record<ProgramPlatform, VoicevoxDownloaderSpec> = {
    linux: {
        filename: 'download-linux-x64',
        url: `${VOICEVOX_DOWNLOADER_URL}/download-linux-x64`,
        sha256: '3615f2bba7ff3d4396c02dffb7ce594fde8100dbaf757869bf32d0517d34dc03',
        sizeBytes: 6_800_864
    },
    win32: {
        filename: 'download-windows-x64.exe',
        url: `${VOICEVOX_DOWNLOADER_URL}/download-windows-x64.exe`,
        sha256: '4f0ae2758f3149f084cc91556065009553bf81010f58498c89acb6e2289546b6',
        sizeBytes: 6_825_928
    }
};

export interface RunVoicevoxDownloaderOptions {
    binaryPath: string;
    outputDir: string;
    platform: ProgramPlatform;
    cwd: string;
    signal?: AbortSignal;
}

export type RunVoicevoxDownloader = (options: RunVoicevoxDownloaderOptions) => Promise<void>;

interface Marker {
    id: 'voicevox';
    version: string;
    sha256: string;
}

class VoicevoxInstallError extends Error {
    constructor(
        readonly code: ToolErrorCode,
        message: string
    ) {
        super(message);
    }
}

function coreLibraryName(platform: ProgramPlatform): string {
    return platform === 'win32' ? 'voicevox_core.dll' : 'libvoicevox_core.so';
}

function isRegularFile(path: string): boolean {
    try {
        const info = lstatSync(path);
        return info.isFile() && !info.isSymbolicLink() && info.size > 0;
    } catch {
        return false;
    }
}

function isRealDirectory(path: string): boolean {
    try {
        const info = lstatSync(path);
        return info.isDirectory() && !info.isSymbolicLink();
    } catch {
        return false;
    }
}

function isAborted(signal: AbortSignal | undefined): boolean {
    return signal?.aborted === true;
}

function safeRemove(path: string, recursive: boolean): void {
    try {
        rmSync(path, { recursive, force: true, maxRetries: 3, retryDelay: 50 });
    } catch {
        void 0;
    }
}

function hasRuntimeLibrary(directory: string, platform: ProgramPlatform): boolean {
    if (!isRealDirectory(directory)) {
        return false;
    }
    const prefix = platform === 'win32' ? 'voicevox_onnxruntime.dll' : 'libvoicevox_onnxruntime.so';
    try {
        const entries = readdirSync(directory);
        return entries.some((name) => {
            if (name !== prefix && !name.startsWith(`${prefix}.`)) {
                return false;
            }
            return isRegularFile(join(directory, name));
        });
    } catch {
        return false;
    }
}

function hasValidCoreFiles(directory: string, platform: ProgramPlatform): boolean {
    return (
        isRealDirectory(directory) &&
        isRegularFile(join(directory, 'models', 'vvms', VOICEVOX_VOICE_MODEL)) &&
        isRegularFile(join(directory, 'dict', 'open_jtalk_dic_utf_8-1.11', 'sys.dic')) &&
        isRegularFile(join(directory, 'c_api', 'lib', coreLibraryName(platform))) &&
        hasRuntimeLibrary(join(directory, 'onnxruntime', 'lib'), platform)
    );
}

function defaultRunDownloader(options: RunVoicevoxDownloaderOptions): Promise<void> {
    const osArg = options.platform === 'linux' ? 'linux' : 'windows';
    const args = [
        '--os',
        osArg,
        '-o',
        options.outputDir,
        '--only',
        'c-api',
        'onnxruntime',
        'dict',
        'models',
        '--models-pattern',
        VOICEVOX_VOICE_MODEL
    ];
    return new Promise((resolve, reject) => {
        if (options.signal?.aborted === true) {
            reject(new VoicevoxInstallError('INVALID', 'Installation cancelled.'));
            return;
        }
        let settled = false;
        let killTimer: ReturnType<typeof setTimeout> | null = null;
        let forcedError: VoicevoxInstallError | null = null;
        const stderrChunks: Buffer[] = [];
        let stderrBytes = 0;
        const MAX_STDERR_BYTES = 8192;

        const child = spawn(options.binaryPath, args, {
            cwd: options.cwd,
            detached: process.platform !== 'win32',
            stdio: ['pipe', 'ignore', 'pipe'],
            windowsHide: true
        });

        const finish = (error: VoicevoxInstallError | null): void => {
            if (settled) {
                return;
            }
            settled = true;
            clearTimeout(timeout);
            if (killTimer !== null) {
                clearTimeout(killTimer);
            }
            options.signal?.removeEventListener('abort', onAbort);
            if (error === null) {
                resolve();
            } else {
                reject(error);
            }
        };

        const terminate = (error: VoicevoxInstallError): void => {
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
                    }, KILL_GRACE_MS);
                }
            }, KILL_GRACE_MS);
        };

        const onAbort = (): void => {
            terminate(new VoicevoxInstallError('INVALID', 'Installation cancelled.'));
        };

        const timeout = setTimeout(() => {
            terminate(new VoicevoxInstallError('DOWNLOAD_FAILED', 'VOICEVOX download timed out.'));
        }, DOWNLOADER_TIMEOUT_MS);

        options.signal?.addEventListener('abort', onAbort, { once: true });

        child.stdin?.on('error', () => {
            return undefined;
        });
        child.stdin?.end('y\ny\ny\ny\ny\n');

        child.stderr?.on('data', (chunk: Buffer) => {
            stderrChunks.push(chunk);
            stderrBytes += chunk.byteLength;
            while (stderrBytes > MAX_STDERR_BYTES && stderrChunks.length > 1) {
                const dropped = stderrChunks.shift();
                stderrBytes -= dropped?.byteLength ?? 0;
            }
        });
        child.on('error', (error) => {
            finish(forcedError ?? new VoicevoxInstallError('EXTRACT_FAILED', error.message));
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
            const combined = Buffer.concat(stderrChunks);
            const tail = combined.byteLength > MAX_STDERR_BYTES ? combined.subarray(combined.byteLength - MAX_STDERR_BYTES) : combined;
            const detail = tail.toString('utf-8').trim();
            finish(new VoicevoxInstallError('DOWNLOAD_FAILED', detail.length > 0 ? detail : `VOICEVOX downloader exited with code ${String(code)}.`));
        });
    });
}

function baseState(status: ToolState['status'], percent: number, error: ToolError | null = null, bytesDone: number = 0, bytesTotal: number = 0): ToolState {
    return {
        id: 'voicevox',
        status,
        version: VOICEVOX_CORE_VERSION,
        bytesDone,
        bytesTotal,
        percent,
        error
    };
}

function toToolError(error: unknown): ToolError {
    if (error instanceof VoicevoxInstallError) {
        return { code: error.code, message: error.message };
    }
    if (error instanceof ToolDownloadError) {
        return { code: 'DOWNLOAD_FAILED', message: error.message };
    }
    return { code: 'EXTRACT_FAILED', message: error instanceof Error ? error.message : String(error) };
}

export interface VoicevoxToolManager {
    status: () => AnkiVoicevoxStatus;
    install: (signal?: AbortSignal) => Promise<AnkiVoicevoxStatus>;
    resolveDirectory: () => string | null;
    resolveHelperPath: () => string | null;
    isBusy: () => boolean;
    shutdown: () => Promise<void>;
}

export interface VoicevoxToolOptions {
    rootDirectory: string;
    helperPath?: string | null;
    onState?: (state: ToolState) => void;
    platform?: NodeJS.Platform;
    arch?: string;
    download?: typeof downloadFile;
    runDownloader?: RunVoicevoxDownloader;
}

export function createVoicevoxToolManager(options: VoicevoxToolOptions): VoicevoxToolManager {
    const plat = programPlatform(options.platform ?? process.platform, options.arch ?? process.arch);
    const downloaderSpec = plat === null ? null : VOICEVOX_DOWNLOADERS[plat];
    const voicevoxRoot = join(options.rootDirectory, 'voicevox');
    const coreDir = join(voicevoxRoot, `core-${VOICEVOX_CORE_VERSION}`);
    const stagingDir = join(voicevoxRoot, `staging-${VOICEVOX_CORE_VERSION}`);
    const markerPath = join(coreDir, MARKER_FILE);
    const downloadImpl = options.download ?? downloadFile;
    const runDownloader = options.runDownloader ?? defaultRunDownloader;

    let currentState: ToolState | null = null;
    let activeJob: Promise<AnkiVoicevoxStatus> | null = null;
    let activeController: AbortController | null = null;

    const publish = (state: ToolState): ToolState => {
        currentState = state;
        options.onState?.(state);
        return state;
    };

    const helperRequired = options.helperPath !== undefined;

    const resolveHelperPath = (): string | null => {
        const candidate = options.helperPath?.trim() ?? '';
        if (candidate.length === 0 || !isRegularFile(candidate)) {
            return null;
        }
        return candidate;
    };

    const isReady = (): boolean => {
        if (plat === null || downloaderSpec === null) {
            return false;
        }
        if (helperRequired && resolveHelperPath() === null) {
            return false;
        }
        if (!isRealDirectory(coreDir) || !isRegularFile(markerPath)) {
            return false;
        }
        try {
            const parsed = JSON.parse(readFileSync(markerPath, 'utf-8')) as Partial<Marker>;
            if (parsed.id !== 'voicevox' || parsed.version !== VOICEVOX_CORE_VERSION || parsed.sha256 !== downloaderSpec.sha256) {
                return false;
            }
        } catch {
            return false;
        }
        return hasValidCoreFiles(coreDir, plat);
    };

    const status = (): AnkiVoicevoxStatus => {
        if (plat === null || downloaderSpec === null) {
            return { configured: false, supported: false, state: baseState('missing', 0) };
        }
        if (helperRequired && resolveHelperPath() === null) {
            return {
                configured: false,
                supported: true,
                state: baseState('error', 0, {
                    code: 'INCOMPLETE',
                    message: 'Bundled VOICEVOX helper binary is missing.'
                })
            };
        }
        if (activeJob !== null && currentState !== null) {
            return { configured: true, supported: true, state: { ...currentState } };
        }
        if (isReady()) {
            return { configured: true, supported: true, state: baseState('ready', 100) };
        }
        if (currentState !== null && currentState.status === 'error') {
            return { configured: true, supported: true, state: { ...currentState } };
        }
        return { configured: true, supported: true, state: baseState('missing', 0) };
    };

    const runInstall = async (signal: AbortSignal): Promise<AnkiVoicevoxStatus> => {
        if (plat === null || downloaderSpec === null) {
            return {
                configured: false,
                supported: false,
                state: baseState('error', 0, {
                    code: 'UNSUPPORTED_PLATFORM',
                    message: 'VOICEVOX is only supported on Linux and Windows x64.'
                })
            };
        }
        if (helperRequired && resolveHelperPath() === null) {
            return {
                configured: false,
                supported: true,
                state: publish(
                    baseState('error', 0, {
                        code: 'INCOMPLETE',
                        message: 'Bundled VOICEVOX helper binary is missing.'
                    })
                )
            };
        }
        if (isReady()) {
            return { configured: true, supported: true, state: publish(baseState('ready', 100)) };
        }
        const partPath = join(voicevoxRoot, `${downloaderSpec.filename}.part`);
        const binaryPath = join(voicevoxRoot, downloaderSpec.filename);
        const backupDir = join(voicevoxRoot, `backup-${VOICEVOX_CORE_VERSION}`);
        try {
            await mkdir(voicevoxRoot, { recursive: true });
            publish(baseState('downloading', 0, null, 0, downloaderSpec.sizeBytes));
            const downloaded = await downloadImpl({
                url: downloaderSpec.url,
                destination: partPath,
                expectedBytes: downloaderSpec.sizeBytes,
                signal,
                onProgress: (progress) => {
                    const ratio = progress.bytesTotal > 0 ? progress.bytesDone / progress.bytesTotal : 0;
                    const percent = Math.min(DOWNLOAD_SHARE, Math.floor(ratio * DOWNLOAD_SHARE));
                    publish(baseState('downloading', percent, null, progress.bytesDone, progress.bytesTotal));
                }
            });
            publish(baseState('verifying', DOWNLOAD_SHARE));
            if (downloaded.sha256 !== downloaderSpec.sha256) {
                throw new VoicevoxInstallError('HASH_MISMATCH', 'The downloaded VOICEVOX installer did not match the expected checksum.');
            }
            if (isAborted(signal)) {
                throw new VoicevoxInstallError('INVALID', 'Installation cancelled.');
            }
            safeRemove(binaryPath, false);
            await renameWhenFree(partPath, binaryPath);
            if (process.platform !== 'win32') {
                chmodSync(binaryPath, 0o755);
            }
            if (isAborted(signal)) {
                throw new VoicevoxInstallError('INVALID', 'Installation cancelled.');
            }
            publish(baseState('extracting', EXTRACT_PERCENT));
            safeRemove(stagingDir, true);
            await mkdir(stagingDir, { recursive: true });
            if (isAborted(signal)) {
                throw new VoicevoxInstallError('INVALID', 'Installation cancelled.');
            }
            await runDownloader({
                binaryPath,
                outputDir: stagingDir,
                platform: plat,
                cwd: voicevoxRoot,
                signal
            });
            if (isAborted(signal)) {
                throw new VoicevoxInstallError('INVALID', 'Installation cancelled.');
            }
            if (!hasValidCoreFiles(stagingDir, plat)) {
                throw new VoicevoxInstallError('INCOMPLETE', 'The VOICEVOX download did not include all required files.');
            }
            const marker: Marker = {
                id: 'voicevox',
                version: VOICEVOX_CORE_VERSION,
                sha256: downloaderSpec.sha256
            };
            writeFileSync(join(stagingDir, MARKER_FILE), JSON.stringify(marker), 'utf-8');
            if (isAborted(signal)) {
                throw new VoicevoxInstallError('INVALID', 'Installation cancelled.');
            }
            safeRemove(backupDir, true);
            let backedUp = false;
            if (isRealDirectory(coreDir)) {
                await renameWhenFree(coreDir, backupDir);
                backedUp = true;
            }
            try {
                await renameWhenFree(stagingDir, coreDir);
            } catch (renameError) {
                if (backedUp) {
                    try {
                        await renameWhenFree(backupDir, coreDir);
                    } catch {
                        void 0;
                    }
                }
                throw renameError;
            }
            if (backedUp) {
                safeRemove(backupDir, true);
            }
            safeRemove(binaryPath, false);
            return { configured: true, supported: true, state: publish(baseState('ready', 100)) };
        } catch (error) {
            safeRemove(partPath, false);
            safeRemove(binaryPath, false);
            safeRemove(stagingDir, true);
            if (isAborted(signal)) {
                return { configured: true, supported: true, state: publish(baseState('missing', 0)) };
            }
            return { configured: true, supported: true, state: publish(baseState('error', 0, toToolError(error))) };
        }
    };

    const install = (signal?: AbortSignal): Promise<AnkiVoicevoxStatus> => {
        if (plat === null || downloaderSpec === null) {
            return Promise.resolve({
                configured: false,
                supported: false,
                state: baseState('error', 0, {
                    code: 'UNSUPPORTED_PLATFORM',
                    message: 'VOICEVOX is only supported on Linux and Windows x64.'
                })
            });
        }
        if (activeJob !== null) {
            return activeJob;
        }
        const controller = new AbortController();
        const onCallerAbort = (): void => {
            controller.abort();
        };
        if (signal?.aborted === true) {
            controller.abort();
        } else {
            signal?.addEventListener('abort', onCallerAbort, { once: true });
        }
        activeController = controller;
        const job = runInstall(controller.signal).finally(() => {
            signal?.removeEventListener('abort', onCallerAbort);
            if (activeController === controller) {
                activeController = null;
            }
            if (activeJob === job) {
                activeJob = null;
            }
        });
        activeJob = job;
        return job;
    };

    const resolveDirectory = (): string | null => {
        return isReady() ? coreDir : null;
    };

    const isBusy = (): boolean => {
        return activeJob !== null;
    };

    const shutdown = async (): Promise<void> => {
        activeController?.abort();
        if (activeJob !== null) {
            await Promise.allSettled([activeJob]);
        }
    };

    return { status, install, resolveDirectory, resolveHelperPath, isBusy, shutdown };
}
