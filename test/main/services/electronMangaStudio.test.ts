import { join } from 'node:path';
import type { StudioTask } from '@shared/mangaStudio';
import { createStudioOpener } from '@main/services/electronMangaStudio';

const { ipcMain, windows, loading, FakeWindow, studioSession } = vi.hoisted(() => {
    const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
    const ipc = {
        on: (channel: string, listener: (...args: unknown[]) => void) => {
            listeners.set(channel, (listeners.get(channel) ?? new Set()).add(listener));
        },
        off: (channel: string, listener: (...args: unknown[]) => void) => {
            listeners.get(channel)?.delete(listener);
        },
        emit: (channel: string, ...args: unknown[]) => {
            [...(listeners.get(channel) ?? [])].forEach((listener) => {
                listener(...args);
            });
        },
        count: () => {
            return [...listeners.values()].reduce((total, group) => {
                return total + group.size;
            }, 0);
        }
    };
    const studioSession = {
        handled: false,
        protocol: {
            isProtocolHandled: vi.fn((): boolean => {
                return studioSession.handled;
            }),
            handle: vi.fn<(scheme: string, handler: (request: Request) => Promise<Response>) => void>(() => {
                studioSession.handled = true;
            })
        },
        webRequest: { onHeadersReceived: vi.fn() },
        setPermissionRequestHandler: vi.fn(),
        setPermissionCheckHandler: vi.fn()
    };
    const opened: Array<InstanceType<typeof Fake>> = [];
    const pageLoading = { fail: false };
    class Fake {
        readonly handlers = new Map<string, (...args: unknown[]) => void>();
        readonly webContents: {
            handlers: Map<string, (...args: unknown[]) => void>;
            once: (name: string, listener: (...args: unknown[]) => void) => void;
            on: ReturnType<typeof vi.fn>;
            session: typeof studioSession;
            setWindowOpenHandler: ReturnType<typeof vi.fn>;
            send: ReturnType<typeof vi.fn>;
            goneListeners: Array<(...args: unknown[]) => void>;
        };
        destroyed = false;
        readonly closedListeners: Array<() => void> = [];
        readonly loadURL = vi.fn(() => {
            return pageLoading.fail ? Promise.reject(new Error('no page')) : Promise.resolve();
        });
        constructor(readonly options: unknown) {
            const goneListeners: Array<(...args: unknown[]) => void> = [];
            this.webContents = {
                handlers: new Map(),
                goneListeners,
                once: (name, listener) => {
                    if (name === 'render-process-gone') {
                        goneListeners.push(listener);
                    }
                },
                on: vi.fn(),
                session: studioSession,
                setWindowOpenHandler: vi.fn(),
                send: vi.fn()
            };
            opened.push(this);
        }
        once(name: string, listener: () => void): void {
            if (name === 'closed') {
                this.closedListeners.push(listener);
            }
        }
        isDestroyed(): boolean {
            return this.destroyed;
        }
        destroy(): void {
            this.destroyed = true;
            this.closedListeners.splice(0).forEach((listener) => {
                listener();
            });
        }
    }
    return { ipcMain: ipc, windows: opened, loading: pageLoading, FakeWindow: Fake, studioSession };
});

vi.mock('electron', () => {
    return { BrowserWindow: FakeWindow, ipcMain };
});

const OUT = join('/app', 'out');
const TASK: StudioTask = { kind: 'analyze', image: Uint8Array.from([1]), overArt: false, id: 4 };

function events() {
    return { onReply: vi.fn(), onGone: vi.fn() };
}

async function openReady(given = events()) {
    const opening = createStudioOpener(OUT)(given);
    const window = windows.at(-1) as InstanceType<typeof FakeWindow>;
    ipcMain.emit('manga-studio:ready', { sender: window.webContents });
    return { studio: await opening, window, given };
}

beforeEach(() => {
    windows.length = 0;
    loading.fail = false;
    studioSession.handled = false;
    vi.clearAllMocks();
    vi.stubEnv('ELECTRON_RENDERER_URL', '');
});

afterEach(() => {
    windows.forEach((window) => {
        window.destroy();
    });
    vi.unstubAllEnvs();
    vi.useRealTimers();
});

describe('createStudioOpener', () => {
    it('opens a hidden, isolated window with its own page and session', async () => {
        const { window } = await openReady();
        expect(window.options).toEqual({
            show: false,
            skipTaskbar: true,
            webPreferences: {
                preload: join(OUT, 'preload/mangaStudio.js'),
                partition: 'manga-studio',
                contextIsolation: true,
                nodeIntegration: false,
                sandbox: true,
                backgroundThrottling: false
            }
        });
        expect(window.loadURL).toHaveBeenCalledWith('pullwave-studio://app/mangaStudio.html');
        const denied = window.webContents.setWindowOpenHandler.mock.calls[0]?.[0] as () => unknown;
        expect(denied()).toEqual({ action: 'deny' });
    });

    it('uses the development server when there is one', async () => {
        vi.stubEnv('ELECTRON_RENDERER_URL', 'http://localhost:5173');
        const { window } = await openReady();
        expect(window.loadURL).toHaveBeenCalledWith('http://localhost:5173/mangaStudio.html');
        expect(studioSession.protocol.handle).not.toHaveBeenCalled();
        const addHeaders = studioSession.webRequest.onHeadersReceived.mock.calls[0]?.[0] as (details: { responseHeaders: Record<string, string[]> }, callback: (answer: unknown) => void) => void;
        const answer = vi.fn();
        addHeaders({ responseHeaders: { etag: ['1'] } }, answer);
        expect(answer).toHaveBeenCalledWith({ responseHeaders: { etag: ['1'], 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' } });
    });

    it('stays on its page and grants nothing', async () => {
        const { window } = await openReady();
        const [event, navigate] = window.webContents.on.mock.calls[0] as [string, (details: { url: string; preventDefault: () => void }) => void];
        expect(event).toBe('will-navigate');
        const away = { url: 'http://example.com/', preventDefault: vi.fn() };
        navigate(away);
        expect(away.preventDefault).toHaveBeenCalledTimes(1);
        const reload = { url: 'pullwave-studio://app/mangaStudio.html', preventDefault: vi.fn() };
        navigate(reload);
        expect(reload.preventDefault).not.toHaveBeenCalled();
        const request = studioSession.setPermissionRequestHandler.mock.calls[0]?.[0] as (contents: null, permission: string, callback: (isGranted: boolean) => void) => void;
        const answer = vi.fn();
        request(null, 'media', answer);
        expect(answer).toHaveBeenCalledWith(false);
        const check = studioSession.setPermissionCheckHandler.mock.calls[0]?.[0] as () => boolean;
        expect(check()).toBe(false);
    });

    it('serves its page from its own address, set once for every window', async () => {
        await openReady();
        await openReady();
        expect(studioSession.protocol.handle).toHaveBeenCalledTimes(1);
        const [scheme, serve] = studioSession.protocol.handle.mock.calls[0] as [string, (request: Request) => Promise<Response>];
        expect(scheme).toBe('pullwave-studio');
        expect((await serve(new Request('pullwave-studio://app/index.html'))).status).toBe(404);
        expect(studioSession.webRequest.onHeadersReceived).not.toHaveBeenCalled();
    });

    it('sends the jobs and takes only the answers of its own window', async () => {
        const { studio, window, given } = await openReady();
        studio.send(TASK);
        expect(window.webContents.send).toHaveBeenCalledWith('manga-studio:task', TASK);
        const reply = { id: 4, ok: true, value: null };
        ipcMain.emit('manga-studio:reply', { sender: {} }, reply);
        expect(given.onReply).not.toHaveBeenCalled();
        ipcMain.emit('manga-studio:reply', { sender: window.webContents }, reply);
        expect(given.onReply).toHaveBeenCalledWith(reply);
    });

    it('waits for its own window to be ready', async () => {
        const settled = vi.fn();
        const opening = createStudioOpener(OUT)(events()).then(settled);
        ipcMain.emit('manga-studio:ready', { sender: {} });
        await Promise.resolve();
        expect(settled).not.toHaveBeenCalled();
        ipcMain.emit('manga-studio:ready', { sender: windows[0]?.webContents });
        await opening;
        expect(settled).toHaveBeenCalledTimes(1);
    });

    it('closes the window once, leaving no listener behind', async () => {
        const { studio, window, given } = await openReady();
        studio.close();
        studio.close();
        expect(window.destroyed).toBe(true);
        expect(given.onGone).toHaveBeenCalledTimes(1);
        expect(given.onGone).toHaveBeenCalledWith('The page editor was closed');
        expect(ipcMain.count()).toBe(0);
    });

    it('tells when the process of the window ends', async () => {
        const { window, given } = await openReady();
        window.webContents.goneListeners.forEach((listener) => {
            listener({}, { reason: 'oom' });
        });
        expect(given.onGone).toHaveBeenCalledWith('The page editor stopped: oom');
    });

    it('fails, and destroys the window, when the page does not load, ends, closes or never gets ready', async () => {
        loading.fail = true;
        await expect(createStudioOpener(OUT)(events())).rejects.toThrow('no page');
        expect(windows[0]?.destroyed).toBe(true);
        loading.fail = false;
        const crashed = createStudioOpener(OUT)(events());
        windows[1]?.webContents.goneListeners.forEach((listener) => {
            listener({}, { reason: 'crashed' });
        });
        await expect(crashed).rejects.toThrow('The page editor stopped: crashed');
        const closed = createStudioOpener(OUT)(events());
        windows[2]?.destroy();
        await expect(closed).rejects.toThrow('The page editor was closed');
        vi.useFakeTimers();
        const late = expect(createStudioOpener(OUT)(events())).rejects.toThrow('The page editor did not start');
        await vi.advanceTimersByTimeAsync(60_000);
        await late;
        expect(windows[3]?.destroyed).toBe(true);
        expect(ipcMain.count()).toBe(0);
    });
});
