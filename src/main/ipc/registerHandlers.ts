import { isAbsolute } from 'node:path';
import { IPC } from '@shared/constants';
import type {
    AppUpdateState,
    BinariesStatus,
    DetectedBrowser,
    DiskSection,
    DiskUsage,
    HistoryEntry,
    Settings,
    TraySupport
} from '@shared/types';
import { readSectionDiskUsage } from '../services/diskUsage';
import { checkBinaries } from '../services/binaryLocator';
import type { BinaryResolver } from '../services/binaryResolver';
import { sanitizeDownloadOptions } from '../services/settingsSanitizer';
import type { RequestExtras } from '../services/ytdlpArgsBuilder';
import type { BrowserCatalog } from '../services/browserCatalog';
import type { AppUpdateService } from '../services/appUpdateService';
import type { HistoryStore } from '../services/historyStore';
import type { QueueManager } from '../services/queueManager';
import type { SettingsStore } from '../services/settingsStore';

export interface IpcMainLike {
    handle: (channel: string, listener: (event: unknown, ...args: unknown[]) => unknown) => void;
}

export interface HandlerDependencies {
    ipcMain: IpcMainLike;
    settingsStore: SettingsStore;
    historyStore: HistoryStore;
    queue: QueueManager;
    resolver: BinaryResolver;
    appUpdates: AppUpdateService;
    refreshTraySupport: () => Promise<TraySupport>;
    browserCatalog: BrowserCatalog;
    onSettingsSaved: (settings: Settings) => void;
    chooseDirectory: (defaultPath?: string) => Promise<string | null>;
    animeFolderLocked?: () => boolean;
    mangaFolderLocked?: () => boolean;
    showItemInFolder: (path: string) => void;
    defaultDownloadDir: string;
}

function asString(value: unknown): string {
    return typeof value === 'string' ? value : '';
}

export function registerHandlers(deps: HandlerDependencies): void {
    const { ipcMain, settingsStore, historyStore, queue } = deps;

    function keepLockedFolders(input: unknown): unknown {
        if (typeof input !== 'object' || input === null) {
            return input;
        }
        const current = settingsStore.get();
        let result: Record<string, unknown> = input as Record<string, unknown>;
        if (deps.animeFolderLocked?.()) {
            result = { ...result, animeDownloadDir: current.animeDownloadDir };
        }
        if (deps.mangaFolderLocked?.()) {
            result = { ...result, mangaDirectory: current.mangaDirectory };
        }
        return result;
    }

    ipcMain.handle(IPC.settingsGet, (): Settings => {
        return settingsStore.get();
    });
    ipcMain.handle(IPC.settingsSave, (_event, input): Settings => {
        const saved = settingsStore.save(keepLockedFolders(input));
        deps.onSettingsSaved(saved);
        return saved;
    });
    ipcMain.handle(IPC.queueAdd, (_event, url, downloadDir, options) => {
        const directory = asString(downloadDir);
        const chosen = sanitizeDownloadOptions(options);
        const extras: RequestExtras = {
            ...(directory.length > 0 && isAbsolute(directory) ? { downloadDir: directory } : {}),
            ...(Object.keys(chosen).length > 0 ? { options: chosen } : {})
        };
        return Object.keys(extras).length > 0 ? queue.add(asString(url), extras) : queue.add(asString(url));
    });
    ipcMain.handle(IPC.queueList, () => {
        return queue.list();
    });
    ipcMain.handle(IPC.queueCancel, (_event, id): void => {
        queue.cancel(asString(id));
    });
    ipcMain.handle(IPC.queuePause, (_event, id): void => {
        queue.pause(asString(id));
    });
    ipcMain.handle(IPC.queueResume, (_event, id): void => {
        queue.resume(asString(id));
    });
    ipcMain.handle(IPC.queueStop, (_event, id): void => {
        queue.stop(asString(id));
    });
    ipcMain.handle(IPC.queueRetry, (_event, id): void => {
        queue.retry(asString(id));
    });
    ipcMain.handle(IPC.queueClearPartials, (_event, id): void => {
        queue.clearPartials(asString(id));
    });
    ipcMain.handle(IPC.queueRemove, (_event, id): void => {
        queue.remove(asString(id));
    });
    ipcMain.handle(IPC.queueClearFinished, (): void => {
        queue.clearFinished();
    });
    ipcMain.handle(IPC.historyList, (): HistoryEntry[] => {
        return historyStore.list();
    });
    ipcMain.handle(IPC.historyClear, (): void => {
        historyStore.clear();
    });
    ipcMain.handle(IPC.binariesCheck, (): Promise<BinariesStatus> => {
        return checkBinaries(settingsStore.get(), deps.resolver);
    });
    ipcMain.handle(IPC.appUpdateGet, (): AppUpdateState => {
        return deps.appUpdates.getState();
    });
    ipcMain.handle(IPC.appUpdateCheck, (): Promise<void> => {
        return deps.appUpdates.check();
    });
    ipcMain.handle(IPC.appUpdateDownload, (): Promise<void> => {
        return deps.appUpdates.download();
    });
    ipcMain.handle(IPC.appUpdateInstall, (): void => {
        deps.appUpdates.install();
    });
    ipcMain.handle(IPC.traySupport, (): Promise<TraySupport> => {
        return deps.refreshTraySupport();
    });
    ipcMain.handle(IPC.browsersList, (_event, refresh): Promise<DetectedBrowser[]> => {
        return deps.browserCatalog.list(refresh === true);
    });
    function resolveStartDirectory(defaultPath: unknown): string | undefined {
        if (typeof defaultPath !== 'string') {
            return undefined;
        }
        if (defaultPath.length === 0) {
            return deps.defaultDownloadDir;
        }
        return isAbsolute(defaultPath) ? defaultPath : undefined;
    }

    ipcMain.handle(IPC.dialogChooseDir, (_event, defaultPath): Promise<string | null> => {
        return deps.chooseDirectory(resolveStartDirectory(defaultPath));
    });
    ipcMain.handle(IPC.shellShowItem, (_event, path): void => {
        const target = asString(path);
        if (target.length > 0) {
            deps.showItemInFolder(target);
        }
    });
    ipcMain.handle(IPC.diskUsage, (_event, section): Promise<DiskUsage | null> => {
        const chosen: DiskSection | null = section === 'anime' || section === 'manga' ? section : null;
        if (chosen === null) {
            return Promise.resolve(null);
        }
        return readSectionDiskUsage(chosen, settingsStore.get(), deps.defaultDownloadDir);
    });
}
