import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    VOICEVOX_CORE_VERSION,
    VOICEVOX_DOWNLOADERS,
    VOICEVOX_VOICE_MODEL,
    createVoicevoxToolManager,
    type RunVoicevoxDownloaderOptions
} from '@main/services/ankiVoicevoxTool';
import type { ToolState } from '@shared/tools';
import type { DownloadOptions, DownloadResult } from '@main/services/tools/toolDownload';
import { MARKER_FILE } from '@main/services/tools/toolInstaller';

const tempDirs: string[] = [];

function makeTempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'pullwave-vv-mgr-'));
    tempDirs.push(dir);
    return dir;
}

function populateCore(outputDir: string, platform: 'linux' | 'win32'): void {
    const libName = platform === 'win32' ? 'voicevox_core.dll' : 'libvoicevox_core.so';
    const ortName = platform === 'win32' ? 'voicevox_onnxruntime.dll' : 'libvoicevox_onnxruntime.so.1.17.3';
    mkdirSync(join(outputDir, 'models', 'vvms'), { recursive: true });
    writeFileSync(join(outputDir, 'models', 'vvms', VOICEVOX_VOICE_MODEL), 'vvm');
    mkdirSync(join(outputDir, 'dict', 'open_jtalk_dic_utf_8-1.11'), { recursive: true });
    writeFileSync(join(outputDir, 'dict', 'open_jtalk_dic_utf_8-1.11', 'sys.dic'), 'dic');
    mkdirSync(join(outputDir, 'c_api', 'lib'), { recursive: true });
    writeFileSync(join(outputDir, 'c_api', 'lib', libName), 'core');
    mkdirSync(join(outputDir, 'onnxruntime', 'lib'), { recursive: true });
    writeFileSync(join(outputDir, 'onnxruntime', 'lib', ortName), 'ort');
}

afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
        rmSync(dir, { recursive: true, force: true });
    }
});

describe('ankiVoicevoxTool', () => {
    it('pins the verified official VOICEVOX 0.17.0 downloader assets for Linux and Windows x64', () => {
        expect(VOICEVOX_DOWNLOADERS).toEqual({
            linux: {
                filename: 'download-linux-x64',
                url: `https://github.com/VOICEVOX/voicevox_core/releases/download/${VOICEVOX_CORE_VERSION}/download-linux-x64`,
                sha256: '3615f2bba7ff3d4396c02dffb7ce594fde8100dbaf757869bf32d0517d34dc03',
                sizeBytes: 6_800_864
            },
            win32: {
                filename: 'download-windows-x64.exe',
                url: `https://github.com/VOICEVOX/voicevox_core/releases/download/${VOICEVOX_CORE_VERSION}/download-windows-x64.exe`,
                sha256: '4f0ae2758f3149f084cc91556065009553bf81010f58498c89acb6e2289546b6',
                sizeBytes: 6_825_928
            }
        });
    });

    it('reports unsupported platforms cleanly without attempting downloads', async () => {
        const root = makeTempDir();
        const download = vi.fn<(options: DownloadOptions) => Promise<DownloadResult>>();
        const manager = createVoicevoxToolManager({
            rootDirectory: root,
            platform: 'darwin',
            arch: 'arm64',
            download
        });
        expect(manager.status()).toEqual({
            configured: false,
            supported: false,
            state: {
                id: 'voicevox',
                status: 'missing',
                version: VOICEVOX_CORE_VERSION,
                bytesDone: 0,
                bytesTotal: 0,
                percent: 0,
                error: null
            }
        });
        expect(manager.resolveDirectory()).toBeNull();
        expect(await manager.install()).toEqual({
            configured: false,
            supported: false,
            state: {
                id: 'voicevox',
                status: 'error',
                version: VOICEVOX_CORE_VERSION,
                bytesDone: 0,
                bytesTotal: 0,
                percent: 0,
                error: { code: 'UNSUPPORTED_PLATFORM', message: 'VOICEVOX is only supported on Linux and Windows x64.' }
            }
        });
        expect(download).not.toHaveBeenCalled();

        const armLinux = createVoicevoxToolManager({ rootDirectory: root, platform: 'linux', arch: 'arm64' });
        expect(armLinux.status().supported).toBe(false);
    });

    it('downloads, verifies, runs the official downloader, shares concurrent installs, and marks ready', async () => {
        const root = makeTempDir();
        const helperPath = join(root, 'voicevox_say');
        writeFileSync(helperPath, 'helper');
        const states: ToolState[] = [];
        const download = vi.fn(async (options: DownloadOptions): Promise<DownloadResult> => {
            mkdirSync(join(root, 'voicevox'), { recursive: true });
            writeFileSync(options.destination, 'binary');
            options.onProgress?.({ bytesDone: VOICEVOX_DOWNLOADERS.linux.sizeBytes, bytesTotal: VOICEVOX_DOWNLOADERS.linux.sizeBytes });
            return { sha256: VOICEVOX_DOWNLOADERS.linux.sha256, bytes: VOICEVOX_DOWNLOADERS.linux.sizeBytes };
        });
        const runDownloader = vi.fn(async (options: RunVoicevoxDownloaderOptions): Promise<void> => {
            populateCore(options.outputDir, options.platform);
        });

        const manager = createVoicevoxToolManager({
            rootDirectory: root,
            helperPath,
            platform: 'linux',
            arch: 'x64',
            download,
            runDownloader,
            onState: (state) => {
                states.push(state);
            }
        });

        expect(manager.status()).toEqual({
            configured: true,
            supported: true,
            state: {
                id: 'voicevox',
                status: 'missing',
                version: VOICEVOX_CORE_VERSION,
                bytesDone: 0,
                bytesTotal: 0,
                percent: 0,
                error: null
            }
        });
        expect(manager.resolveHelperPath()).toBe(helperPath);

        const first = manager.install();
        const second = manager.install();
        const [firstResult, secondResult] = await Promise.all([first, second]);

        expect(download).toHaveBeenCalledTimes(1);
        expect(runDownloader).toHaveBeenCalledTimes(1);
        expect(firstResult).toEqual({
            configured: true,
            supported: true,
            state: {
                id: 'voicevox',
                status: 'ready',
                version: VOICEVOX_CORE_VERSION,
                bytesDone: 0,
                bytesTotal: 0,
                percent: 100,
                error: null
            }
        });
        expect(secondResult).toEqual(firstResult);
        expect(
            states.map((state) => {
                return state.status;
            })
        ).toEqual(['downloading', 'downloading', 'verifying', 'extracting', 'ready']);

        const coreDir = join(root, 'voicevox', `core-${VOICEVOX_CORE_VERSION}`);
        expect(manager.resolveDirectory()).toBe(coreDir);
        expect(manager.status().state.status).toBe('ready');
        expect(existsSync(join(root, 'voicevox', VOICEVOX_DOWNLOADERS.linux.filename))).toBe(false);
        expect(JSON.parse(readFileSync(join(coreDir, MARKER_FILE), 'utf-8'))).toEqual({
            id: 'voicevox',
            version: VOICEVOX_CORE_VERSION,
            sha256: VOICEVOX_DOWNLOADERS.linux.sha256
        });

        await manager.install();
        expect(download).toHaveBeenCalledTimes(1);
    });

    it('rejects checksum mismatches, rejects incomplete core folders, and cancels cleanly on shutdown', async () => {
        const root = makeTempDir();
        const badChecksum = createVoicevoxToolManager({
            rootDirectory: root,
            platform: 'linux',
            arch: 'x64',
            download: async (options) => {
                writeFileSync(options.destination, 'tampered');
                return { sha256: '0'.repeat(64), bytes: 8 };
            }
        });
        const mismatch = await badChecksum.install();
        expect(mismatch.state.status).toBe('error');
        expect(mismatch.state.error?.code).toBe('HASH_MISMATCH');
        expect(existsSync(join(root, 'voicevox', `${VOICEVOX_DOWNLOADERS.linux.filename}.part`))).toBe(false);

        const incomplete = createVoicevoxToolManager({
            rootDirectory: root,
            platform: 'linux',
            arch: 'x64',
            download: async (options) => {
                writeFileSync(options.destination, 'bin');
                return { sha256: VOICEVOX_DOWNLOADERS.linux.sha256, bytes: 3 };
            },
            runDownloader: async () => {
                return undefined;
            }
        });
        const incompleteResult = await incomplete.install();
        expect(incompleteResult.state.status).toBe('error');
        expect(incompleteResult.state.error?.code).toBe('INCOMPLETE');

        let sawAbort = false;
        let downloaderStarted = false;
        const cancellable = createVoicevoxToolManager({
            rootDirectory: root,
            platform: 'linux',
            arch: 'x64',
            download: async (options) => {
                writeFileSync(options.destination, 'bin');
                return { sha256: VOICEVOX_DOWNLOADERS.linux.sha256, bytes: 3 };
            },
            runDownloader: async (options) => {
                downloaderStarted = true;
                await new Promise<void>((resolve) => {
                    options.signal?.addEventListener('abort', () => {
                        sawAbort = true;
                        resolve();
                    });
                });
            }
        });
        const pending = cancellable.install();
        await vi.waitFor(() => {
            expect(downloaderStarted).toBe(true);
        });
        await cancellable.shutdown();
        const cancelled = await pending;
        expect(sawAbort).toBe(true);
        expect(cancellable.isBusy()).toBe(false);
        expect(cancelled.state.status).toBe('missing');

        const missingHelper = createVoicevoxToolManager({
            rootDirectory: root,
            helperPath: join(root, 'does-not-exist'),
            platform: 'linux',
            arch: 'x64'
        });
        expect(missingHelper.status()).toEqual({
            configured: false,
            supported: true,
            state: {
                id: 'voicevox',
                status: 'error',
                version: VOICEVOX_CORE_VERSION,
                bytesDone: 0,
                bytesTotal: 0,
                percent: 0,
                error: { code: 'INCOMPLETE', message: 'Bundled VOICEVOX helper binary is missing.' }
            }
        });
        expect(missingHelper.resolveHelperPath()).toBeNull();
    });

    it('rejects empty onnxruntime/lib or missing sys.dic in hasValidCoreFiles', async () => {
        const root = makeTempDir();
        const noRuntime = createVoicevoxToolManager({
            rootDirectory: root,
            platform: 'linux',
            arch: 'x64',
            download: async (options) => {
                writeFileSync(options.destination, 'bin');
                return { sha256: VOICEVOX_DOWNLOADERS.linux.sha256, bytes: 3 };
            },
            runDownloader: async (options) => {
                populateCore(options.outputDir, options.platform);
                rmSync(join(options.outputDir, 'onnxruntime', 'lib', 'libvoicevox_onnxruntime.so.1.17.3'));
            }
        });
        expect((await noRuntime.install()).state.error?.code).toBe('INCOMPLETE');

        const noDictFile = createVoicevoxToolManager({
            rootDirectory: root,
            platform: 'linux',
            arch: 'x64',
            download: async (options) => {
                writeFileSync(options.destination, 'bin');
                return { sha256: VOICEVOX_DOWNLOADERS.linux.sha256, bytes: 3 };
            },
            runDownloader: async (options) => {
                populateCore(options.outputDir, options.platform);
                rmSync(join(options.outputDir, 'dict', 'open_jtalk_dic_utf_8-1.11', 'sys.dic'));
            }
        });
        expect((await noDictFile.install()).state.error?.code).toBe('INCOMPLETE');
    });
});
