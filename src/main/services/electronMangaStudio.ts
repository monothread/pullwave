import { join } from 'node:path';
import { BrowserWindow, ipcMain, type IpcMainEvent, type Session } from 'electron';
import { STUDIO_READY_CHANNEL, STUDIO_REPLY_CHANNEL, STUDIO_SCHEME, STUDIO_TASK_CHANNEL, type StudioReply } from '@shared/mangaStudio';
import { createStudioFileHandler, ISOLATION_HEADERS, STUDIO_PAGE } from './manga/mangaStudioFiles';
import type { OpenStudioWindow, StudioWindowEvents } from './manga/mangaStudio';

const PARTITION = 'manga-studio';
const READY_TIMEOUT_MS = 60_000;

function createStudioWindow(outputDirectory: string): BrowserWindow {
    return new BrowserWindow({
        show: false,
        skipTaskbar: true,
        webPreferences: {
            preload: join(outputDirectory, 'preload/mangaStudio.js'),
            partition: PARTITION,
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            backgroundThrottling: false
        }
    });
}

function isolateDevelopmentServer(studioSession: Session): void {
    studioSession.webRequest.onHeadersReceived((details, callback) => {
        callback({ responseHeaders: { ...details.responseHeaders, ...ISOLATION_HEADERS } });
    });
}

function servePageFiles(studioSession: Session, outputDirectory: string): void {
    if (!studioSession.protocol.isProtocolHandled(STUDIO_SCHEME)) {
        studioSession.protocol.handle(STUDIO_SCHEME, createStudioFileHandler(join(outputDirectory, 'renderer')));
    }
}

function confineTo(window: BrowserWindow, address: string): void {
    const contents = window.webContents;
    contents.setWindowOpenHandler(() => {
        return { action: 'deny' };
    });
    contents.on('will-navigate', (event) => {
        if (event.url !== address) {
            event.preventDefault();
        }
    });
    contents.session.setPermissionRequestHandler((_contents, _permission, callback) => {
        callback(false);
    });
    contents.session.setPermissionCheckHandler(() => {
        return false;
    });
}

function loadStudioPage(window: BrowserWindow, outputDirectory: string): Promise<void> {
    const studioSession = window.webContents.session;
    const developmentServer = process.env.ELECTRON_RENDERER_URL;
    const address = `${developmentServer || `${STUDIO_SCHEME}://app`}/${STUDIO_PAGE}`;
    confineTo(window, address);
    if (developmentServer) {
        isolateDevelopmentServer(studioSession);
    } else {
        servePageFiles(studioSession, outputDirectory);
    }
    return window.loadURL(address);
}

function waitUntilReady(window: BrowserWindow): Promise<void> {
    const contents = window.webContents;
    return new Promise((resolve, reject) => {
        const finish = (settle: () => void): void => {
            clearTimeout(timer);
            ipcMain.off(STUDIO_READY_CHANNEL, handleReady);
            settle();
        };
        const fail = (message: string): void => {
            finish(() => {
                reject(new Error(message));
            });
        };
        const handleReady = (event: IpcMainEvent): void => {
            if (event.sender === contents) {
                finish(resolve);
            }
        };
        const timer = setTimeout(() => {
            fail('The page editor did not start');
        }, READY_TIMEOUT_MS);
        ipcMain.on(STUDIO_READY_CHANNEL, handleReady);
        contents.once('render-process-gone', (_event, details) => {
            fail(`The page editor stopped: ${details.reason}`);
        });
        window.once('closed', () => {
            fail('The page editor was closed');
        });
    });
}

function forwardEvents(window: BrowserWindow, events: StudioWindowEvents): void {
    const contents = window.webContents;
    const handleReply = (event: IpcMainEvent, reply: StudioReply): void => {
        if (event.sender === contents) {
            events.onReply(reply);
        }
    };
    ipcMain.on(STUDIO_REPLY_CHANNEL, handleReply);
    contents.once('render-process-gone', (_event, details) => {
        events.onGone(`The page editor stopped: ${details.reason}`);
    });
    window.once('closed', () => {
        ipcMain.off(STUDIO_REPLY_CHANNEL, handleReply);
        events.onGone('The page editor was closed');
    });
}

function destroyWindow(window: BrowserWindow): void {
    if (!window.isDestroyed()) {
        window.destroy();
    }
}

export function createStudioOpener(outputDirectory: string): OpenStudioWindow {
    return async (events) => {
        const window = createStudioWindow(outputDirectory);
        forwardEvents(window, events);
        try {
            await Promise.all([waitUntilReady(window), loadStudioPage(window, outputDirectory)]);
        } catch (error) {
            destroyWindow(window);
            throw error;
        }
        return {
            send: (task) => {
                window.webContents.send(STUDIO_TASK_CHANNEL, task);
            },
            close: () => {
                destroyWindow(window);
            }
        };
    };
}
