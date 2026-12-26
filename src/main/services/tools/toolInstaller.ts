import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ErrorDetails } from '@shared/errorDetails';
import type { ToolError, ToolErrorCode, ToolId, ToolSpec, ToolState } from '@shared/tools';
import { renameWhenFree } from '../patientRename';
import { describeError } from '../errorDetails';
import { extractArchive } from './archiveExtract';
import { downloadFile, ToolDownloadError } from './toolDownload';

export const MARKER_FILE = '.pullwave-tool.json';
export const DOWNLOAD_SHARE = 85;
const EXTRACT_PERCENT = 90;

export interface ToolInstallerDependencies {
    rootDirectory: string;
    download?: typeof downloadFile;
    extract?: typeof extractArchive;
    onState?: (state: ToolState) => void;
}

export type InstallVerifier = (directory: string) => Promise<void>;

interface Marker {
    id: string;
    version: string;
    sha256: string;
}

class InstallFailure extends Error {
    constructor(
        readonly code: ToolErrorCode,
        message: string
    ) {
        super(message);
    }
}

function messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function isDiskError(error: unknown): boolean {
    const code = (error as { code?: unknown } | null)?.code;
    return code === 'ENOSPC' || code === 'EACCES' || code === 'EPERM' || code === 'EROFS' || code === 'EDQUOT';
}

function isAborted(signal: AbortSignal | undefined): boolean {
    return signal?.aborted === true;
}

export class ToolInstaller {
    private readonly states = new Map<ToolId, ToolState>();
    private readonly running = new Map<ToolId, Promise<ToolState>>();
    private readonly controllers = new Map<ToolId, AbortController>();

    constructor(private readonly deps: ToolInstallerDependencies) {}

    directoryOf(spec: ToolSpec): string {
        return join(this.deps.rootDirectory, spec.id, spec.version);
    }

    pathOf(spec: ToolSpec, relativePath: string): string {
        return join(this.directoryOf(spec), relativePath);
    }

    isReady(spec: ToolSpec): boolean {
        const marker = this.readMarker(spec);
        return marker !== null && marker.version === spec.version && marker.sha256 === spec.sha256 && existsSync(this.pathOf(spec, spec.entry));
    }

    stateOf(spec: ToolSpec): ToolState {
        const current = this.states.get(spec.id);
        if (current !== undefined && current.status !== 'ready' && current.status !== 'missing') {
            return { ...current };
        }
        return this.isReady(spec) ? this.baseState(spec, 'ready', 100) : (current ?? this.baseState(spec, 'missing', 0));
    }

    isBusy(): boolean {
        return this.running.size > 0;
    }

    async shutdown(): Promise<void> {
        for (const controller of this.controllers.values()) {
            controller.abort();
        }
        await Promise.allSettled([...this.running.values()]);
    }

    install(spec: ToolSpec, signal?: AbortSignal, keepOthers = false, verify?: InstallVerifier): Promise<ToolState> {
        const existing = this.running.get(spec.id);
        if (existing !== undefined) {
            return existing;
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
        this.controllers.set(spec.id, controller);
        const job = this.run(spec, controller.signal, keepOthers, verify).finally(() => {
            signal?.removeEventListener('abort', onCallerAbort);
            if (this.controllers.get(spec.id) === controller) {
                this.controllers.delete(spec.id);
            }
            this.running.delete(spec.id);
        });
        this.running.set(spec.id, job);
        return job;
    }

    private async run(spec: ToolSpec, signal: AbortSignal | undefined, keepOthers: boolean, verify?: InstallVerifier): Promise<ToolState> {
        if (this.isReady(spec)) {
            return this.publish(spec, 'ready', 100);
        }
        const folder = join(this.deps.rootDirectory, spec.id);
        const archive = join(folder, `download-${spec.version}.part`);
        const staging = join(folder, `staging-${spec.version}`);
        try {
            await this.fetchArchive(spec, archive, signal);
            await this.unpack(spec, archive, staging, signal, verify);
            await this.complete(spec, staging, folder, keepOthers);
            return this.publish(spec, 'ready', 100);
        } catch (error) {
            try {
                rmSync(staging, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
                rmSync(archive, { force: true, maxRetries: 3, retryDelay: 50 });
            } catch {
                void 0;
            }
            if (signal?.aborted === true) {
                return this.publish(spec, 'missing', 0);
            }
            return this.publish(spec, 'error', 0, this.toToolError(error, spec));
        }
    }

    private async fetchArchive(spec: ToolSpec, archive: string, signal?: AbortSignal): Promise<void> {
        this.publish(spec, 'downloading', 0);
        const download = this.deps.download ?? downloadFile;
        const result = await download({
            url: spec.url,
            destination: archive,
            expectedBytes: spec.sizeBytes,
            signal,
            onProgress: (progress) => {
                const share = progress.bytesTotal > 0 ? progress.bytesDone / progress.bytesTotal : 0;
                this.publish(spec, 'downloading', Math.min(DOWNLOAD_SHARE, Math.floor(share * DOWNLOAD_SHARE)), null, progress.bytesDone, progress.bytesTotal);
            }
        });
        this.publish(spec, 'verifying', DOWNLOAD_SHARE);
        if (result.sha256 !== spec.sha256) {
            throw new InstallFailure('HASH_MISMATCH', 'The downloaded file does not match the checksum the app expects');
        }
    }

    private async unpack(spec: ToolSpec, archive: string, staging: string, signal?: AbortSignal, verify?: InstallVerifier): Promise<void> {
        if (isAborted(signal)) {
            throw new InstallFailure('INVALID', 'Installation cancelled');
        }
        this.publish(spec, 'extracting', EXTRACT_PERCENT);
        rmSync(staging, { recursive: true, force: true });
        if (spec.format === 'raw') {
            const target = join(staging, spec.entry);
            mkdirSync(dirname(target), { recursive: true });
            copyFileSync(archive, target);
        } else {
            const extract = this.deps.extract ?? extractArchive;
            await extract(spec.format, archive, { destination: staging, stripComponents: spec.stripComponents, exclude: spec.exclude, signal });
        }
        if (isAborted(signal)) {
            throw new InstallFailure('INVALID', 'Installation cancelled');
        }
        spec.executables.forEach((relativePath) => {
            const path = join(staging, relativePath);
            if (!existsSync(path)) {
                throw new InstallFailure('INCOMPLETE', `The archive does not have ${relativePath}`);
            }
            if (process.platform !== 'win32') {
                chmodSync(path, 0o755);
            }
        });
        if (!existsSync(join(staging, spec.entry))) {
            throw new InstallFailure('INCOMPLETE', `The archive does not have ${spec.entry}`);
        }
        if (verify !== undefined) {
            try {
                await verify(staging);
            } catch (error) {
                throw new InstallFailure('INVALID', messageOf(error));
            }
        }
        const marker: Marker = { id: spec.id, version: spec.version, sha256: spec.sha256 };
        writeFileSync(join(staging, MARKER_FILE), JSON.stringify(marker), 'utf-8');
    }

    private async complete(spec: ToolSpec, staging: string, folder: string, keepOthers: boolean): Promise<void> {
        const final = this.directoryOf(spec);
        rmSync(final, { recursive: true, force: true });
        await renameWhenFree(staging, final);
        rmSync(join(folder, `download-${spec.version}.part`), { force: true });
        if (!keepOthers) {
            this.removeOthers(spec);
        }
    }

    removeOthers(spec: ToolSpec): void {
        const folder = join(this.deps.rootDirectory, spec.id);
        let entries;
        try {
            entries = readdirSync(folder, { withFileTypes: true });
        } catch {
            return;
        }
        entries.forEach((entry) => {
            if (entry.isDirectory() && entry.name !== spec.version && !entry.name.startsWith('staging-')) {
                rmSync(join(folder, entry.name), { recursive: true, force: true });
            }
        });
    }

    private readMarker(spec: ToolSpec): Marker | null {
        try {
            return JSON.parse(readFileSync(this.pathOf(spec, MARKER_FILE), 'utf-8')) as Marker;
        } catch {
            return null;
        }
    }

    private toToolError(error: unknown, spec: ToolSpec): ToolError {
        const known: Partial<ErrorDetails> = { operation: `Installing ${spec.id} ${spec.version}`, url: spec.url };
        if (error instanceof InstallFailure) {
            return { code: error.code, message: error.message, details: describeError(error, known) };
        }
        if (error instanceof ToolDownloadError) {
            return { code: 'DOWNLOAD_FAILED', message: error.message, details: describeError(error, { ...known, operation: `Downloading ${spec.id} ${spec.version}` }) };
        }
        if (isDiskError(error)) {
            return { code: 'DISK', message: messageOf(error), details: describeError(error, known) };
        }
        return { code: 'EXTRACT_FAILED', message: messageOf(error), details: describeError(error, { ...known, operation: `Unpacking ${spec.id} ${spec.version}` }) };
    }

    private baseState(spec: ToolSpec, status: ToolState['status'], percent: number): ToolState {
        return { id: spec.id, status, version: spec.version, bytesDone: 0, bytesTotal: 0, percent, error: null };
    }

    private publish(spec: ToolSpec, status: ToolState['status'], percent: number, error: ToolError | null = null, bytesDone = 0, bytesTotal = 0): ToolState {
        const state: ToolState = { id: spec.id, status, version: spec.version, bytesDone, bytesTotal, percent, error };
        this.states.set(spec.id, state);
        this.deps.onState?.({ ...state });
        return state;
    }
}
