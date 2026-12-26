import { appendFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, nativeTheme, protocol, safeStorage, screen, session, shell, type Display } from 'electron';
import { MANGA_PAGE_SCHEME, isMangaSupported } from '@shared/manga';
import { STUDIO_SCHEME } from '@shared/mangaStudio';
import { ANIME_MEDIA_SCHEME, ANIME_STREAM_SCHEME, isAnimeSupported } from '@shared/anime';
import { CUT_MEDIA_SCHEME } from '@shared/cut';
import { EXPLORER_MEDIA_SCHEME } from '@shared/explorer';
import { VIDEO_DIALOG_EXTENSIONS } from '@shared/mediaExtensions';
import { IPC, VIDEO_THUMBNAIL_SCHEME } from '@shared/constants';
import { DEFAULT_THEME_CHOICE } from '@shared/themeChoice';
import type { ThemeChoice } from '@shared/types';
import { createAnimeRuntime } from './animeRuntime';
import { registerAnimeHandlers } from './ipc/registerAnimeHandlers';
import { registerAnkiHandlers, type AnkiHandlersHandle } from './ipc/registerAnkiHandlers';
import { registerMangaHandlers } from './ipc/registerMangaHandlers';
import { registerCutHandlers } from './ipc/registerCutHandlers';
import { registerConvertHandlers } from './ipc/registerConvertHandlers';
import { registerMergeHandlers } from './ipc/registerMergeHandlers';
import { registerExplorerHandlers } from './ipc/registerExplorerHandlers';
import { registerProgramHandlers } from './ipc/registerProgramHandlers';
import { ConvertService } from './services/convertService';
import { CutPreview, createCutMediaHandler } from './services/cutPreview';
import { CutService, createFfmpegRunner, createFfprobeRunner } from './services/cutService';
import { MergeService } from './services/mergeService';
import { ExplorerService, createExplorerMediaHandler } from './services/explorerService';
import { ExplorerThumbnails } from './services/explorerThumbnails';
import { FlareSolverrDockerError } from './services/tools/flaresolverrDocker';
import { removeLegacyBinaries } from './services/tools/legacyBinaries';
import { ProgramTools } from './services/tools/programTools';
import { createMangaRuntime } from './mangaRuntime';
import { registerHandlers } from './ipc/registerHandlers';
import { registerStorageHandlers } from './ipc/registerStorageHandlers';
import { animeBaseDirectory } from './services/animeFiles';
import { DEFAULT_MANGA_FOLDER } from './services/manga/mangaFiles';
import { createStorageOperationLock } from './services/storage/operationLock';
import { StorageManager } from './services/storage/storageManager';
import { registerLlmHandlers } from './ipc/registerLlmHandlers';
import { registerLogHandlers, type LogWatchers } from './ipc/registerLogHandlers';
import { processLogs } from './services/logHub';
import { VideoThumbnails } from './services/videoThumbnails';
import { JsonStore } from './services/jsonStore';
import { createLlmAccess } from './services/llmAccess';
import { AnkiDictionaryDb } from './services/ankiDictionaryDb';
import { createVoicevoxToolManager, type VoicevoxToolManager } from './services/ankiVoicevoxTool';
import { createFfmpegRunner as createAudioFfmpegRunner } from './services/audioExtractor';
import { subtitleModelOf } from '@shared/translationModel';
import { LlmTokenStore, type SecretCipher } from './services/llmTokenStore';
import { fetchWithoutTimeLimit } from './services/unlimitedFetch';
import { createDiagnosticLog, type DiagnosticLog } from './services/diagnosticLog';
import { attachWindowDiagnostics } from './services/windowDiagnostics';
import { whenPageSettles } from './services/pageSettled';
import { paintWindowBackground, windowBackground } from './services/windowBackground';
import { AppUpdateService } from './services/appUpdateService';
import { BinaryResolver } from './services/binaryResolver';
import { BrowserCatalog } from './services/browserCatalog';
import { defaultFileProbe, detectBrowsers, type DetectionEnvironment } from './services/browserDetector';
import { listRegisteredBrowsers } from './services/browserRegistry';
import { defaultExecFile } from './services/binaryLocator';
import { Autostart, defaultAutostartFiles } from './services/autostart';
import { createStudioOpener } from './services/electronMangaStudio';
import { createElectronTray } from './services/electronTray';
import { getElectronUpdater } from './services/electronUpdater';
import { findPartialFiles, removeFiles } from './services/partialFiles';
import { applyLanguage, translateMain } from './services/language';
import { HistoryStore } from './services/historyStore';
import { PausedStore } from './services/pausedStore';
import { migrateLegacyUserData } from './services/legacyDataMigration';
import { restartApplication } from './services/relaunch';
import { mergeParts } from './services/partsMerger';
import { salvageRecording } from './services/recordingSalvage';
import { QueueManager } from './services/queueManager';
import { isAutostartLaunch, shouldStartHidden } from './services/startupLaunch';
import { SettingsStore } from './services/settingsStore';
import { launchProgram, openSiteIn } from './services/siteOpener';
import { ignoreStdioErrors } from './services/stdioGuard';
import { checkTraySupport } from './services/trayAvailability';
import { TrayManager } from './services/trayManager';
import { createMediaHandler, defaultMediaFileSystem } from './services/mediaProtocol';
import { createQuitRequester, decideCloseAction, describePending } from './services/windowClose';
import { runYtdlpLiveAware } from './services/liveHlsRunner';

const APP_ID = 'dev.lucas.pullwave';
const STARTUP_UPDATE_CHECK_DELAY_MS = 5000;
const PRODUCTION_CSP =
    `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://*.anilist.co https://media.kitsu.app http://127.0.0.1:* ${MANGA_PAGE_SCHEME}: ${CUT_MEDIA_SCHEME}: ${EXPLORER_MEDIA_SCHEME}: ${VIDEO_THUMBNAIL_SCHEME}:; connect-src 'self' ${ANIME_STREAM_SCHEME}:; media-src 'self' blob: ${ANIME_MEDIA_SCHEME}: ${ANIME_STREAM_SCHEME}: ${CUT_MEDIA_SCHEME}: ${EXPLORER_MEDIA_SCHEME}:`;

protocol.registerSchemesAsPrivileged([
    { scheme: STUDIO_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
    { scheme: MANGA_PAGE_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
    { scheme: CUT_MEDIA_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
    { scheme: EXPLORER_MEDIA_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
    { scheme: VIDEO_THUMBNAIL_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
    ...(isAnimeSupported(process.platform)
        ? [
              { scheme: ANIME_MEDIA_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
              { scheme: ANIME_STREAM_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } }
          ]
        : [])
]);

ignoreStdioErrors();
migrateLegacyUserData(app.getPath('appData'), app.getPath('userData'));

let mainWindow: BrowserWindow | null = null;
let trayManager: TrayManager | null = null;
let requestQuit: (() => Promise<boolean>) | null = null;
let requestRestart: (() => Promise<boolean>) | null = null;
let quitting = false;
let diagnosticLog: DiagnosticLog | null = null;
let logWatchers: LogWatchers | null = null;
let bridgeWarningShown = false;
let forceAbortActive: () => void = () => {
    return undefined;
};
let readThemeChoice: () => ThemeChoice = () => {
    return DEFAULT_THEME_CHOICE;
};

function warnAboutMissingBridge(reason: string): void {
    if (bridgeWarningShown) {
        return;
    }
    bridgeWarningShown = true;
    dialog.showErrorBox('PULLWAVE could not start its interface', `${reason}\n\nDetails were saved to:\n${diagnosticLog?.path ?? 'the diagnostic log'}`);
}

function iconPath(): string {
    return join(app.getAppPath(), 'resources', 'icon.png');
}

function applyContentSecurityPolicy(): void {
    if (process.env.ELECTRON_RENDERER_URL) {
        return;
    }
    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
        callback({ responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [PRODUCTION_CSP] } });
    });
}

function maximizeUnlessTesting(window: BrowserWindow): void {
    if (e2eDisplay() === null && !window.isMaximized()) {
        window.maximize();
    }
}

function showWindow(): void {
    if (!mainWindow || mainWindow.isDestroyed()) {
        return;
    }
    if (mainWindow.isMinimized()) {
        mainWindow.restore();
    }
    maximizeUnlessTesting(mainWindow);
    mainWindow.show();
    mainWindow.focus();
}

function toggleWindow(): void {
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && mainWindow.isFocused()) {
        mainWindow.hide();
        return;
    }
    showWindow();
}

function handleWindowClose(event: Electron.Event): void {
    const action = decideCloseAction({ quitting, canHideToTray: trayManager?.canHideToTray() ?? false });
    if (action === 'allow') {
        return;
    }
    event.preventDefault();
    if (action === 'hide') {
        mainWindow?.hide();
        return;
    }
    void requestQuit?.();
}

function e2eDisplay(): Display | null {
    const wanted = process.env.PULLWAVE_E2E_DISPLAY;
    const primary = screen.getPrimaryDisplay();
    if (wanted === 'primary') {
        return primary;
    }
    if (wanted === 'secondary') {
        return (
            screen.getAllDisplays().find((display) => {
                return display.id !== primary.id;
            }) ?? primary
        );
    }
    return null;
}

function startupDisplay(): Display {
    return e2eDisplay() ?? screen.getPrimaryDisplay();
}

function windowPosition(width: number, height: number): { x: number; y: number } {
    const area = startupDisplay().workArea;
    return { x: area.x + Math.max(0, Math.round((area.width - width) / 2)), y: area.y + Math.max(0, Math.round((area.height - height) / 2)) };
}

function repaintWindowBackground(): void {
    paintWindowBackground(mainWindow, readThemeChoice(), nativeTheme.shouldUseDarkColors);
}

function createWindow(options: { hidden: boolean }): BrowserWindow {
    const window = new BrowserWindow({
        width: 1100,
        height: 780,
        show: !options.hidden,
        ...windowPosition(1100, 780),
        minWidth: 480,
        minHeight: 520,
        backgroundColor: windowBackground(readThemeChoice(), nativeTheme.shouldUseDarkColors),
        title: 'PULLWAVE',
        autoHideMenuBar: true,
        icon: iconPath(),
        webPreferences: {
            preload: join(__dirname, '../preload/index.js'),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true
        }
    });
    window.webContents.setWindowOpenHandler(() => {
        return { action: 'deny' };
    });
    if (!options.hidden) {
        maximizeUnlessTesting(window);
    }
    window.on('close', handleWindowClose);
    window.webContents.on('did-finish-load', () => {
        logWatchers?.stopAll();
    });
    if (diagnosticLog) {
        attachWindowDiagnostics(window.webContents, diagnosticLog, { onBridgeMissing: warnAboutMissingBridge });
    }
    if (process.env.ELECTRON_RENDERER_URL) {
        void window.loadURL(process.env.ELECTRON_RENDERER_URL);
    } else {
        void window.loadFile(join(__dirname, '../renderer/index.html'));
    }
    return window;
}

function sendToRenderer(channel: string, payload?: unknown): void {
    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(channel, payload);
    }
}

type PendingPrompt = 'quit' | 'restart';

async function confirmPending(prompt: PendingPrompt, pending: number): Promise<boolean> {
    const options: Electron.MessageBoxOptions = {
        type: 'warning',
        buttons: [translateMain(`dialog.${prompt}.action`), translateMain('dialog.cancel')],
        defaultId: 1,
        cancelId: 1,
        title: translateMain(`dialog.${prompt}.title`),
        message: describePending(pending),
        detail: translateMain(`dialog.${prompt}.detail`)
    };
    const result = mainWindow && !mainWindow.isDestroyed() ? await dialog.showMessageBox(mainWindow, options) : await dialog.showMessageBox(options);
    return result.response === 0;
}

function scheduleStartupUpdateCheck(appUpdates: AppUpdateService, enabled: boolean): void {
    if (!app.isPackaged || !enabled) {
        return;
    }
    setTimeout(() => {
        void appUpdates.check();
    }, STARTUP_UPDATE_CHECK_DELAY_MS);
}

function createSecretCipher(): SecretCipher {
    if (process.env.PULLWAVE_FAKE_SECRETS === '1') {
        return {
            isAvailable: () => {
                return true;
            },
            encrypt: (text) => {
                return Buffer.from(text, 'utf-8');
            },
            decrypt: (data) => {
                return data.toString('utf-8');
            }
        };
    }
    return {
        isAvailable: () => {
            return safeStorage.isEncryptionAvailable() && !(process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text');
        },
        encrypt: (text) => {
            return safeStorage.encryptString(text);
        },
        decrypt: (data) => {
            return safeStorage.decryptString(data);
        }
    };
}

function createAutostart(): Autostart {
    const customDir = process.env.PULLWAVE_AUTOSTART_DIR;
    return new Autostart({
        platform: process.platform,
        canRegister: app.isPackaged || customDir !== undefined,
        command: process.env.APPIMAGE ?? process.execPath,
        autostartDir: customDir ?? join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'autostart'),
        files: defaultAutostartFiles,
        setLoginItem: (enabled, args) => {
            app.setLoginItemSettings({ openAtLogin: enabled, args });
        }
    });
}

interface BootstrapResult {
    startMinimized: boolean;
    trayReady: Promise<void>;
    prepareManga: () => void;
}

function bootstrap(): BootstrapResult {
    const dataDir = app.getPath('userData');
    const settingsStore = new SettingsStore(join(dataDir, 'settings.json'));
    const initialSettings = settingsStore.get();
    const defaultDownloadsDir = app.getPath('downloads');
    const animeStorage: StorageManager | null = isAnimeSupported(process.platform)
        ? new StorageManager({
              section: 'anime',
              storePath: join(dataDir, 'anime-storage-volumes.json'),
              initialPrimaryDir: animeBaseDirectory(initialSettings, defaultDownloadsDir, process.platform),
              otherRoots: (): string[] => {
                  return mangaStorage === null
                      ? []
                      : mangaStorage.getVolumes().map((volume) => {
                            return volume.rootPath;
                        });
              },
              onDefaultChanged: () => {
                  sendToRenderer(IPC.eventStorageChanged, 'anime');
              },
              onFull: (event) => {
                  sendToRenderer(IPC.eventStorageFull, event);
              },
              platform: process.platform
          })
        : null;
    const mangaStorage: StorageManager | null =
        isMangaSupported(process.platform, process.arch) || Boolean(process.env.PULLWAVE_MANGA_URL)
            ? new StorageManager({
                  section: 'manga',
                  storePath: join(dataDir, 'manga-storage-volumes.json'),
                  initialPrimaryDir: initialSettings.mangaDirectory.length > 0 ? initialSettings.mangaDirectory : join(defaultDownloadsDir, DEFAULT_MANGA_FOLDER),
                  otherRoots: (): string[] => {
                      return animeStorage === null
                          ? []
                          : animeStorage.getVolumes().map((volume) => {
                                return volume.rootPath;
                            });
                  },
                  onDefaultChanged: () => {
                      sendToRenderer(IPC.eventStorageChanged, 'manga');
                  },
                  onFull: (event) => {
                      sendToRenderer(IPC.eventStorageFull, event);
                  },
                  platform: process.platform
              })
            : null;
    const syncStoragePrimary = (): void => {
        const current = settingsStore.get();
        if (animeStorage !== null) {
            animeStorage.syncPrimaryPath(animeBaseDirectory(current, defaultDownloadsDir, process.platform));
        }
        if (mangaStorage !== null) {
            mangaStorage.syncPrimaryPath(current.mangaDirectory.length > 0 ? current.mangaDirectory : join(defaultDownloadsDir, DEFAULT_MANGA_FOLDER));
        }
    };
    syncStoragePrimary();
    const operationLocks = {
        anime: createStorageOperationLock(),
        manga: createStorageOperationLock()
    };
    readThemeChoice = () => {
        return settingsStore.get();
    };
    const historyStore = new HistoryStore(join(dataDir, 'history.json'));
    const pausedStore = new PausedStore(join(dataDir, 'paused.json'));
    const llmTokens = new LlmTokenStore(new JsonStore(join(dataDir, 'llm-tokens.json'), {}), createSecretCipher());
    applyLanguage(settingsStore.get().language, app.getLocale());
    const programs = new ProgramTools({
        rootDirectory: process.env.PULLWAVE_TOOLS_DIR ?? join(dataDir, 'tools'),
        customPath: (id) => {
            const settings = settingsStore.get();
            switch (id) {
                case 'ytdlp':
                case 'deno':
                    return settings.ytdlpPath;
                case 'ffmpeg':
                    return settings.ffmpegPath;
                case 'anicli':
                    return process.env.PULLWAVE_ANI_CLI ?? '';
                default:
                    return '';
            }
        },
        onState: (state) => {
            sendToRenderer(IPC.eventProgramTool, state);
        },
        onUpdateState: (state) => {
            sendToRenderer(IPC.eventProgramUpdate, state);
        },
        checkAniCli: () => {
            return anime?.checkScript ?? null;
        },
        onDiagnostic: (message) => {
            diagnosticLog?.write(message);
        }
    });
    const resolver = new BinaryResolver(programs);
    const videoThumbnails = new VideoThumbnails();
    protocol.handle(VIDEO_THUMBNAIL_SCHEME, (request) => {
        return videoThumbnails.respond(request.url);
    });
    const queue = new QueueManager({
        thumbnails: videoThumbnails,
        getSettings: () => {
            return settingsStore.get();
        },
        defaultDownloadDir: app.getPath('downloads'),
        resolveYtdlpPath: (settings) => {
            return resolver.ytdlp(settings).path;
        },
        resolveFfmpegLocation: (settings) => {
            return resolver.ffmpegLocation(settings);
        },
        salvageRecording: (filePath) => {
            return salvageRecording({ ffmpegBinary: resolver.ffmpeg(settingsStore.get()).path, filePath });
        },
        mergeParts: (paths) => {
            return mergeParts({ ffmpegBinary: resolver.ffmpeg(settingsStore.get()).path, paths });
        },
        findPartialFiles: (finalPath) => {
            return findPartialFiles(finalPath);
        },
        deleteFiles: (paths) => {
            removeFiles(paths);
        },
        startRun: (binary, args, onProgress, onInfo, onWaiting, onPostProcess, onThumbnail, onParts) => {
            return runYtdlpLiveAware({ binary, args, onProgress, onInfo, onWaiting, onPostProcess, onThumbnail, onParts, env: resolver.spawnEnv(), ffmpegBinary: resolver.ffmpeg(settingsStore.get()).path });
        },
        pausedStorage: pausedStore,
        addHistory: (entry) => {
            historyStore.add(entry);
        },
        onJobUpdate: (job) => {
            sendToRenderer(IPC.eventJobUpdate, job);
        },
        onJobRemoved: (id) => {
            sendToRenderer(IPC.eventJobRemoved, id);
        },
        onHistoryChanged: () => {
            sendToRenderer(IPC.eventHistoryChanged);
        }
    });
    const anime = createAnimeRuntime({
        platform: process.platform,
        dataDir,
        programs,
        scriptsDir: join(app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'resources'), 'ani-scripts'),
        defaultDownloadDir: app.getPath('downloads'),
        systemLocale: app.getLocale(),
        resolver,
        getSettings: () => {
            return settingsStore.get();
        },
        getLlmToken: (provider) => {
            return llmTokens.get(provider);
        },
        llmFetch: fetchWithoutTimeLimit,
        speechFetch: fetchWithoutTimeLimit,
        customScriptPath: () => {
            return process.env.PULLWAVE_ANI_CLI ?? '';
        },
        scheduleUrl: process.env.PULLWAVE_ANILIST_URL,
        coverFallbackUrl: process.env.PULLWAVE_COVER_FALLBACK_URL,
        cloudflareSolver: () => {
            return manga === null ? Promise.reject(new FlareSolverrDockerError('DISABLED', 'FlareSolverr is not available on this system')) : manga.solverUrl();
        },
        downloadStartGapMs: process.env.PULLWAVE_ANIME_START_GAP_MS === undefined ? undefined : Number(process.env.PULLWAVE_ANIME_START_GAP_MS),
        checkTimes: Number(process.env.PULLWAVE_ANIME_CHECK_MS) > 0 ? { firstMs: Number(process.env.PULLWAVE_ANIME_CHECK_MS), everyMs: Number(process.env.PULLWAVE_ANIME_CHECK_MS) } : undefined,
        chooseLibraryFolder: async (startAt) => {
            if (process.env.PULLWAVE_IMPORT_DIR) {
                return process.env.PULLWAVE_IMPORT_DIR;
            }
            const options = { defaultPath: startAt, properties: ['openDirectory'] as Array<'openDirectory'> };
            const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
            return result.canceled ? null : (result.filePaths[0] ?? null);
        },
        chooseMigrationFolder: async (startAt) => {
            if (process.env.PULLWAVE_MIGRATE_DIR) {
                return process.env.PULLWAVE_MIGRATE_DIR;
            }
            const options = { defaultPath: startAt, properties: ['openDirectory', 'createDirectory'] as Array<'openDirectory' | 'createDirectory'> };
            const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
            return result.canceled ? null : (result.filePaths[0] ?? null);
        },
        saveAnimeDirectory: (directory) => {
            const previous = settingsStore.get();
            settingsStore.save({ ...previous, animeDownloadDir: directory });
            try {
                syncStoragePrimary();
            } catch (error) {
                settingsStore.save(previous);
                throw error;
            }
        },
        disableAutoTranslate: () => {
            settingsStore.save({ ...settingsStore.get(), animeAutoTranslateNew: false });
        },
        openFolder: (path) => {
            void shell.openPath(path);
        },
        chooseSubtitleFile: async () => {
            const options = {
                properties: ['openFile'] as Array<'openFile'>,
                filters: [{ name: 'Subtitles', extensions: ['vtt', 'srt'] }]
            };
            const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
            return result.canceled ? null : (result.filePaths[0] ?? null);
        },
        storage: animeStorage ?? undefined,
        send: sendToRenderer
    });
    const manga = createMangaRuntime({
        platform: process.platform,
        arch: process.arch,
        dataDir,
        defaultDownloadDir: app.getPath('downloads'),
        getSettings: () => {
            return settingsStore.get();
        },
        send: sendToRenderer,
        openFolder: (path) => {
            void shell.openPath(path);
        },
        openSite: (url, browser) => {
            if (process.env.PULLWAVE_MANGA_OPEN_LOG) {
                appendFileSync(process.env.PULLWAVE_MANGA_OPEN_LOG, `${browser} ${url}\n`);
                return;
            }
            void openSiteIn(url, browser, {
                platform: process.platform,
                env: process.env,
                exists: existsSync,
                launch: launchProgram,
                openDefault: (address) => {
                    void shell.openExternal(address);
                }
            });
        },
        chooseLibraryFolder: async (startAt) => {
            if (process.env.PULLWAVE_MANGA_IMPORT_DIR) {
                return process.env.PULLWAVE_MANGA_IMPORT_DIR;
            }
            const options = { defaultPath: startAt, properties: ['openDirectory'] as Array<'openDirectory'> };
            const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
            return result.canceled ? null : (result.filePaths[0] ?? null);
        },
        chooseMigrationFolder: async (startAt) => {
            if (process.env.PULLWAVE_MANGA_MIGRATE_DIR) {
                return process.env.PULLWAVE_MANGA_MIGRATE_DIR;
            }
            const options = { defaultPath: startAt, properties: ['openDirectory', 'createDirectory'] as Array<'openDirectory' | 'createDirectory'> };
            const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
            return result.canceled ? null : (result.filePaths[0] ?? null);
        },
        saveMangaDirectory: (directory) => {
            const previous = settingsStore.get();
            settingsStore.save({ ...previous, mangaDirectory: directory });
            try {
                syncStoragePrimary();
            } catch (error) {
                settingsStore.save(previous);
                throw error;
            }
        },
        checkTimes: Number(process.env.PULLWAVE_MANGA_CHECK_MS) > 0 ? { firstMs: Number(process.env.PULLWAVE_MANGA_CHECK_MS), everyMs: Number(process.env.PULLWAVE_MANGA_CHECK_MS) } : undefined,
        systemLocale: app.getLocale(),
        getLlmToken: (provider) => {
            return llmTokens.get(provider);
        },
        llmFetch: fetchWithoutTimeLimit,
        openStudioWindow: createStudioOpener(join(__dirname, '..')),
        bubbleDetectorPath: process.env.PULLWAVE_BUBBLE_DETECTOR,
        drawingRestorerPath: process.env.PULLWAVE_DRAWING_RESTORER,
        onDiagnostic: (message) => {
            diagnosticLog?.write(message);
        },
        externalBaseUrl: process.env.PULLWAVE_MANGA_URL ?? null,
        coverFallbackUrl: process.env.PULLWAVE_COVER_FALLBACK_URL,
        storage: mangaStorage ?? undefined
    });
    if (manga) {
        protocol.handle(MANGA_PAGE_SCHEME, (request) => {
            return manga.pageHandler(request);
        });
    }
    if (anime) {
        const handleMedia = createMediaHandler(anime.media, defaultMediaFileSystem);
        protocol.handle(ANIME_MEDIA_SCHEME, (request) => {
            return handleMedia(request);
        });
        protocol.handle(ANIME_STREAM_SCHEME, (request) => {
            return anime.streamHandler(request);
        });
    }
    const pendingDownloads = (): number => {
        return queue.pendingCount() + (anime?.queue.pendingCount() ?? 0) + (manga?.queue.pendingCount() ?? 0);
    };
    const appUpdates = new AppUpdateService(
        getElectronUpdater(),
        { supported: app.isPackaged, currentVersion: app.getVersion() },
        (state) => {
            sendToRenderer(IPC.eventAppUpdateState, state);
        }
    );
    scheduleStartupUpdateCheck(appUpdates, settingsStore.get().checkUpdatesOnStart);

    requestQuit = createQuitRequester({
        pendingCount: pendingDownloads,
        confirm: (pending) => {
            return confirmPending('quit', pending);
        },
        quit: () => {
            app.quit();
        }
    });
    requestRestart = createQuitRequester({
        pendingCount: pendingDownloads,
        confirm: (pending) => {
            return confirmPending('restart', pending);
        },
        quit: () => {
            restartApplication({
                relaunch: (options) => {
                    app.relaunch(options);
                },
                env: process.env,
                argv: process.argv,
                pid: process.pid
            });
            app.quit();
        }
    });
    const manager = new TrayManager({
        checkSupport: () => {
            return checkTraySupport();
        },
        createTray: () => {
            return createElectronTray(iconPath(), {
                show: showWindow,
                toggle: toggleWindow,
                restart: () => {
                    if (pendingDownloads() > 0) {
                        showWindow();
                    }
                    void requestRestart?.();
                },
                quit: () => {
                    if (pendingDownloads() > 0) {
                        showWindow();
                    }
                    void requestQuit?.();
                }
            });
        }
    });
    const browserCatalog = new BrowserCatalog(async () => {
        const environment: DetectionEnvironment = { platform: process.platform, homeDir: app.getPath('home'), env: process.env };
        const applicationDirs = process.env.PULLWAVE_APPLICATION_DIRS?.split(delimiter);
        const registered = await listRegisteredBrowsers(
            { ...environment, applicationDirs },
            { listFiles: defaultFileProbe.listFiles, readText: defaultFileProbe.readText, exec: defaultExecFile }
        );
        return detectBrowsers(environment, defaultFileProbe, registered);
    });
    trayManager = manager;
    const trayReady = manager.sync(settingsStore.get().closeToTray);
    const autostart = createAutostart();
    autostart.sync(settingsStore.get().launchAtLogin);

    let ankiDictionaryDb: AnkiDictionaryDb | null = null;
    try {
        ankiDictionaryDb = new AnkiDictionaryDb(join(dataDir, 'anki', 'dictionaries.sqlite'));
    } catch (error) {
        diagnosticLog?.write(`Could not open Anki dictionary database: ${error instanceof Error ? error.message : String(error)}`);
    }

    let voicevoxTool: VoicevoxToolManager | null = null;
    let ankiHandlers: AnkiHandlersHandle | null = null;
    let shutdownDone = false;
    let shuttingDown = false;
    app.on('before-quit', (event) => {
        quitting = true;
        if (shutdownDone) {
            return;
        }
        if (shuttingDown) {
            event.preventDefault();
            return;
        }
        const endAll = (): Promise<unknown> => {
            cutter.cancel();
            explorerThumbnails.cancelPending();
            explorerThumbnails.cancelPreview();
            anime?.stopBackgroundChecks();
            ankiDictionaryDb?.beginShutdown();
            return Promise.all([
                queue.shutdown(),
                converter.shutdown(),
                merger.shutdown(),
                anime?.queue.shutdown(),
                manga?.shutdown(),
                operationLocks.anime.waitForIdle(),
                operationLocks.manga.waitForIdle(),
                ankiHandlers?.shutdown(),
                voicevoxTool?.shutdown?.(),
                ankiDictionaryDb?.waitForIdle()
            ]);
        };
        if (
            queue.hasRunsToEnd() ||
            converter.hasActiveRun() ||
            merger.hasActiveRun() ||
            anime?.queue.hasRunsToEnd() ||
            manga?.queue.hasRunsToEnd() ||
            manga?.hasProcessesToEnd() ||
            operationLocks.anime.isBusy() ||
            operationLocks.manga.isBusy() ||
            ankiHandlers?.hasActive() ||
            voicevoxTool?.isBusy?.() ||
            ankiDictionaryDb?.isBusy()
        ) {
            event.preventDefault();
            shuttingDown = true;
            void endAll().finally(() => {
                shutdownDone = true;
                app.quit();
            });
            return;
        }
        shutdownDone = true;
        void endAll();
    });

    registerAnimeHandlers(ipcMain, anime ? { ...anime.handlers, operationLock: operationLocks.anime } : null);
    const voicevoxHelperName = process.platform === 'win32' ? 'voicevox_say.exe' : 'voicevox_say';
    const voicevoxHelperPath = join(
        app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'resources'),
        'voicevox-helper',
        voicevoxHelperName
    );
    voicevoxTool = createVoicevoxToolManager({
        rootDirectory: process.env.PULLWAVE_TOOLS_DIR ?? join(dataDir, 'tools'),
        helperPath: voicevoxHelperPath,
        onState: (state) => {
            sendToRenderer(IPC.eventAnkiVoicevoxTool, state);
        }
    });
    forceAbortActive = () => {
        ankiHandlers?.abortActive();
        void voicevoxTool?.shutdown();
    };
    ankiHandlers = registerAnkiHandlers(ipcMain, {
        getSettings: () => {
            return settingsStore.get().anki;
        },
        resolveEpisodePath: (episodeId) => {
            return anime ? anime.media.resolve('episode', episodeId, '') : null;
        },
        getFfmpegRunner: () => {
            const path = resolver.ffmpeg(settingsStore.get()).path;
            return path.length > 0 ? createAudioFfmpegRunner(path) : null;
        },
        getLlmAccess: createLlmAccess({
            getModel: () => {
                return subtitleModelOf(settingsStore.get());
            },
            getToken: (slot) => {
                return llmTokens.get(slot);
            },
            fetchImpl: fetchWithoutTimeLimit
        }),
        getOpenAiToken: () => {
            return llmTokens.get('openai') ?? llmTokens.get('speech-openai');
        },
        voicevoxTool,
        dictionaryDb: ankiDictionaryDb,
        chooseDictionaryFile: async () => {
            const options = {
                properties: ['openFile'] as Array<'openFile'>,
                filters: [
                    { name: 'Dictionaries', extensions: ['zip', 'json'] },
                    { name: 'All files', extensions: ['*'] }
                ]
            };
            const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
            return result.canceled ? null : (result.filePaths[0] ?? null);
        }
    });
    app.on('will-quit', () => {
        ankiHandlers?.abortActive();
        void voicevoxTool?.shutdown();
        try {
            ankiDictionaryDb?.close();
        } catch (error) {
            diagnosticLog?.write(`Could not close Anki dictionary database: ${error instanceof Error ? error.message : String(error)}`);
        }
    });
    registerMangaHandlers(ipcMain, manga ? { ...manga.handlers, operationLock: operationLocks.manga } : null);
    removeLegacyBinaries(dataDir, [settingsStore.get().ytdlpPath, settingsStore.get().ffmpegPath, process.env.PULLWAVE_ANI_CLI ?? ''], (message) => {
        diagnosticLog?.write(message);
    });
    registerProgramHandlers(ipcMain, { programs });
    const cutter = new CutService({
        runFfmpeg: () => {
            return createFfmpegRunner(resolver.ffmpeg(settingsStore.get()).path);
        },
        runFfprobe: () => {
            const path = resolver.ffprobe(settingsStore.get()).path;
            return path.length > 0 ? createFfprobeRunner(path) : null;
        },
        chooseFile: async () => {
            if (process.env.PULLWAVE_CUT_FILE) {
                return process.env.PULLWAVE_CUT_FILE;
            }
            const options = {
                properties: ['openFile'] as Array<'openFile'>,
                filters: [
                    { name: 'Video and audio', extensions: ['mp4', 'm4v', 'mov', 'mkv', 'webm', 'avi', 'flv', 'ts', 'wmv', 'mp3', 'm4a', 'aac', 'opus', 'ogg', 'oga', 'flac', 'wav'] },
                    { name: 'All files', extensions: ['*'] }
                ]
            };
            const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
            return result.canceled ? null : (result.filePaths[0] ?? null);
        },
        outputRoot: () => {
            return settingsStore.get().downloadDir;
        },
        audioFormat: () => {
            return settingsStore.get().audioFormat;
        },
        send: (run) => {
            sendToRenderer(IPC.eventCutProgress, run);
        }
    });
    const cutPreview = new CutPreview({
        runFfmpeg: () => {
            return createFfmpegRunner(resolver.ffmpeg(settingsStore.get()).path);
        },
        directory: join(dataDir, 'cut-preview')
    });
    const handleCutMedia = createCutMediaHandler(cutPreview, defaultMediaFileSystem);
    protocol.handle(CUT_MEDIA_SCHEME, (request) => {
        return handleCutMedia(request);
    });
    const tryAppPath = (name: 'downloads' | 'home' | 'videos' | 'music'): string => {
        try {
            return app.getPath(name);
        } catch {
            return '';
        }
    };
    const converter = new ConvertService({
        runFfmpeg: () => {
            return createFfmpegRunner(resolver.ffmpeg(settingsStore.get()).path);
        },
        chooseFiles: async () => {
            if (process.env.PULLWAVE_CONVERT_FILES) {
                return process.env.PULLWAVE_CONVERT_FILES.split(delimiter).filter((entry) => {
                    return entry.length > 0;
                });
            }
            const options = {
                properties: ['openFile', 'multiSelections'] as Array<'openFile' | 'multiSelections'>,
                filters: [
                    { name: 'Videos', extensions: VIDEO_DIALOG_EXTENSIONS },
                    { name: 'All files', extensions: ['*'] }
                ]
            };
            const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
            return result.canceled ? null : result.filePaths;
        },
        downloadsDir: () => {
            return settingsStore.get().downloadDir || tryAppPath('downloads') || homedir();
        },
        send: (run) => {
            sendToRenderer(IPC.eventConvertProgress, run);
        }
    });
    const merger = new MergeService({
        runFfmpeg: () => {
            return createFfmpegRunner(resolver.ffmpeg(settingsStore.get()).path);
        },
        chooseFiles: async () => {
            if (process.env.PULLWAVE_MERGE_FILES) {
                return process.env.PULLWAVE_MERGE_FILES.split(delimiter).filter((entry) => {
                    return entry.length > 0;
                });
            }
            const options = {
                properties: ['openFile', 'multiSelections'] as Array<'openFile' | 'multiSelections'>,
                filters: [
                    { name: 'Videos', extensions: VIDEO_DIALOG_EXTENSIONS },
                    { name: 'All files', extensions: ['*'] }
                ]
            };
            const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
            return result.canceled ? null : result.filePaths;
        },
        downloadsDir: () => {
            return settingsStore.get().downloadDir || tryAppPath('downloads') || homedir();
        },
        send: (run) => {
            sendToRenderer(IPC.eventMergeProgress, run);
        }
    });
    const explorerThumbnails = new ExplorerThumbnails({
        runFfmpeg: () => {
            return createFfmpegRunner(resolver.ffmpeg(settingsStore.get()).path);
        },
        cacheDirectory: join(dataDir, 'explorer-thumbs'),
        previewDirectory: join(dataDir, 'explorer-preview')
    });
    const explorer = new ExplorerService({
        defaultDirectory: () => {
            const configured = settingsStore.get().downloadDir;
            if (configured.length > 0 && existsSync(configured)) {
                return configured;
            }
            const downloads = tryAppPath('downloads');
            if (downloads.length > 0 && existsSync(downloads)) {
                return downloads;
            }
            return tryAppPath('home') || homedir();
        },
        trashItem: (path) => {
            return shell.trashItem(path);
        },
        openExternal: (path) => {
            return shell.openPath(path);
        },
        thumbnails: explorerThumbnails
    });
    const handleExplorerMedia = createExplorerMediaHandler(explorer, explorerThumbnails, defaultMediaFileSystem);
    protocol.handle(EXPLORER_MEDIA_SCHEME, (request) => {
        return handleExplorerMedia(request);
    });
    app.on('will-quit', () => {
        cutPreview.dispose();
        explorerThumbnails.dispose();
        [manga?.db, anime?.db].forEach((db) => {
            try {
                db?.checkpoint();
            } catch {
                return;
            }
        });
    });
    registerCutHandlers(ipcMain, cutter, cutPreview);
    registerConvertHandlers(ipcMain, converter);
    registerMergeHandlers(ipcMain, merger);
    registerExplorerHandlers(ipcMain, explorer);
    logWatchers = registerLogHandlers(ipcMain, { hub: processLogs, send: sendToRenderer });
    if (process.env.PULLWAVE_NO_TOOLS !== '1') {
        void programs.prepare();
    }
    registerLlmHandlers(ipcMain, {
        tokens: llmTokens,
        onChanged: () => {
            anime?.enforceAutoTranslateSetup();
        }
    });
    anime?.startBackgroundChecks();
    registerHandlers({
        ipcMain,
        settingsStore,
        historyStore,
        queue,
        resolver,
        appUpdates,
        refreshTraySupport: () => {
            return manager.refreshSupport();
        },
        browserCatalog,
        onSettingsSaved: (settings) => {
            syncStoragePrimary();
            applyLanguage(settings.language, app.getLocale());
            repaintWindowBackground();
            autostart.sync(settings.launchAtLogin);
            void manager.sync(settings.closeToTray).then(() => {
                return manager.rebuild();
            });
            void manga?.service.applyHelper();
            anime?.enforceAutoTranslateSetup();
        },
        animeFolderLocked: () => {
            return anime !== null && anime.db.list().length > 0;
        },
        mangaFolderLocked: () => {
            return manga !== null && manga.db.list().length > 0;
        },
        chooseDirectory: async (defaultPath) => {
            const options = {
                ...(defaultPath !== undefined && defaultPath.length > 0 ? { defaultPath } : {}),
                properties: ['openDirectory', 'createDirectory'] as Array<'openDirectory' | 'createDirectory'>
            };
            const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
            return result.canceled ? null : (result.filePaths[0] ?? null);
        },
        showItemInFolder: (path) => {
            shell.showItemInFolder(path);
        },
        defaultDownloadDir: app.getPath('downloads')
    });
    registerStorageHandlers({
        ipcMain,
        storages: { anime: anime ? animeStorage : null, manga: manga ? mangaStorage : null },
        anime,
        manga,
        platform: process.platform,
        operationLocks,
        chooseVolumeFolder: async (section) => {
            if (process.env.PULLWAVE_STORAGE_ADD_DIR) {
                return process.env.PULLWAVE_STORAGE_ADD_DIR;
            }
            const targetStorage = section === 'anime' ? animeStorage : mangaStorage;
            const defaultPath = targetStorage?.defaultDirectory() ?? defaultDownloadsDir;
            const options = { defaultPath, properties: ['openDirectory', 'createDirectory'] as Array<'openDirectory' | 'createDirectory'> };
            const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
            return result.canceled ? null : (result.filePaths[0] ?? null);
        },
        chooseReconnectFolder: async (_section, startAt) => {
            if (process.env.PULLWAVE_STORAGE_RECONNECT_DIR) {
                return process.env.PULLWAVE_STORAGE_RECONNECT_DIR;
            }
            const options = { defaultPath: startAt, properties: ['openDirectory'] as Array<'openDirectory'> };
            const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
            return result.canceled ? null : (result.filePaths[0] ?? null);
        },
        chooseMigrateFolder: async (_section, startAt) => {
            if (process.env.PULLWAVE_STORAGE_MIGRATE_DIR) {
                return process.env.PULLWAVE_STORAGE_MIGRATE_DIR;
            }
            const options = { defaultPath: startAt, properties: ['openDirectory', 'createDirectory'] as Array<'openDirectory' | 'createDirectory'> };
            const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
            return result.canceled ? null : (result.filePaths[0] ?? null);
        },
        savePrimaryDirectory: (section, directory) => {
            const current = settingsStore.get();
            if (section === 'anime') {
                settingsStore.save({ ...current, animeDownloadDir: directory });
                return;
            }
            settingsStore.save({ ...current, mangaDirectory: directory });
        },
        openFolder: (path) => {
            void shell.openPath(path);
        },
        send: sendToRenderer
    });
    return {
        startMinimized: settingsStore.get().startMinimized,
        trayReady,
        prepareManga: () => {
            if (!quitting) {
                manga?.prepare();
            }
        }
    };
}

if (!app.requestSingleInstanceLock()) {
    app.quit();
} else {
    app.on('second-instance', () => {
        showWindow();
    });

    void app.whenReady().then(() => {
        if (process.platform === 'win32') {
            app.setAppUserModelId(APP_ID);
        }
        diagnosticLog = createDiagnosticLog(join(app.getPath('userData'), 'diagnostic.log'));
        applyContentSecurityPolicy();
        const autostart = isAutostartLaunch(process.argv);
        const { startMinimized, trayReady, prepareManga } = bootstrap();
        const hidden = shouldStartHidden({ autostart, startMinimized });
        mainWindow = createWindow({ hidden });
        void whenPageSettles(mainWindow.webContents).then(prepareManga);
        nativeTheme.on('updated', repaintWindowBackground);
        void trayReady.then(() => {
            if (hidden && !trayManager?.canHideToTray()) {
                showWindow();
            }
        });
        app.on('activate', () => {
            if (BrowserWindow.getAllWindows().length === 0) {
                mainWindow = createWindow({ hidden: false });
            }
        });
    });

    app.on('window-all-closed', () => {
        app.quit();
    });

    let forceExitArmed = false;
    const handleSignal = (exitCode: number): void => {
        if (forceExitArmed) {
            forceAbortActive();
            process.exit(exitCode);
        }
        forceExitArmed = true;
        app.quit();
    };
    process.on('SIGINT', () => {
        handleSignal(130);
    });
    process.on('SIGTERM', () => {
        handleSignal(143);
    });
}
