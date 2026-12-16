import type { MangaStudioBridge, StudioReply, StudioTask } from '@shared/mangaStudio';
import type { PageRestorer } from '@renderer/mangaStudio/pageEditor';
import { startStudio, type PageDetector } from '@renderer/mangaStudio/studio';
import { fakePage, installOffscreenCanvas, type CanvasLog } from '../../helpers/offscreenCanvas';
import { makeRaster } from '../../helpers/raster';

const IMAGE = Uint8Array.from([1]);
const MODEL = Uint8Array.from([2]);

const RESTORER: PageRestorer = { restore: vi.fn() };

let log: CanvasLog;

function setup(detector: PageDetector = { detect: vi.fn(() => {
    return Promise.resolve([]);
}) }) {
    const replies: StudioReply[] = [];
    const listeners: Array<(task: StudioTask) => void> = [];
    const order: string[] = [];
    const bridge: MangaStudioBridge = {
        ready: () => {
            order.push('ready');
        },
        reply: (reply) => {
            replies.push(reply);
        },
        onTask: (listener) => {
            order.push('listening');
            listeners.push(listener);
        }
    };
    const load = vi.fn(() => {
        return Promise.resolve(detector);
    });
    const loadRestorer = vi.fn(() => {
        return Promise.resolve(RESTORER);
    });
    startStudio(bridge, { loadDetector: load, loadRestorer });
    const ask = async (task: StudioTask): Promise<StudioReply | undefined> => {
        const before = replies.length;
        listeners[0]?.(task);
        await vi.waitFor(() => {
            expect(replies.length).toBe(before + 1);
        });
        return replies.at(-1);
    };
    return { ask, load, loadRestorer, order, detector };
}

beforeEach(() => {
    log = installOffscreenCanvas();
    vi.stubGlobal(
        'createImageBitmap',
        vi.fn(() => {
            return Promise.resolve(fakePage(makeRaster(20, 30), log));
        })
    );
});

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('startStudio', () => {
    it('listens before it says it is ready', () => {
        expect(setup().order).toEqual(['listening', 'ready']);
    });

    it('loads the model and then finds the texts of a page, letting the picture go', async () => {
        const { ask, load, detector } = setup();
        await expect(ask({ kind: 'load', detector: MODEL, id: 1 })).resolves.toEqual({ id: 1, ok: true, value: null });
        expect(load).toHaveBeenCalledWith(MODEL);
        await expect(ask({ kind: 'analyze', image: IMAGE, overArt: false, id: 2 })).resolves.toEqual({ id: 2, ok: true, value: { regions: [], page: new Uint8Array(), crops: [] } });
        expect(detector.detect).toHaveBeenCalledTimes(1);
        expect(log.closed).toBe(2);
    });

    it('letters a page', async () => {
        const { ask } = setup();
        await expect(ask({ kind: 'letter', image: IMAGE, letterings: [], id: 3 })).resolves.toEqual({ id: 3, ok: true, value: { overlay: null, kept: 0 } });
        expect(log.closed).toBe(2);
    });

    it('loads the restorer apart, and says when a text needs it and it is not there', async () => {
        const { ask, loadRestorer } = setup();
        const box = { left: 2, top: 2, right: 18, bottom: 28 };
        const letterings = [{ region: { text: box, bounds: box, inBubble: false, overArt: true }, source: 'は', text: 'Sim' }];
        await expect(ask({ kind: 'letter', image: IMAGE, letterings, id: 1 })).resolves.toEqual({ id: 1, ok: false, message: 'The drawing restorer is not loaded' });
        await expect(ask({ kind: 'load-restorer', restorer: MODEL, id: 2 })).resolves.toEqual({ id: 2, ok: true, value: null });
        expect(loadRestorer).toHaveBeenCalledWith(MODEL);
        await expect(ask({ kind: 'letter', image: IMAGE, letterings, id: 3 })).resolves.toEqual({ id: 3, ok: true, value: { overlay: null, kept: 1 } });
    });

    it('says why a job failed, and still lets the picture go', async () => {
        const { ask } = setup();
        await expect(ask({ kind: 'analyze', image: IMAGE, overArt: false, id: 4 })).resolves.toEqual({ id: 4, ok: false, message: 'The balloon detector is not loaded' });
        expect(log.closed).toBe(2);
        const strange = setup({
            detect: () => {
                return Promise.reject('odd');
            }
        });
        await strange.ask({ kind: 'load', detector: MODEL, id: 5 });
        await expect(strange.ask({ kind: 'analyze', image: IMAGE, overArt: false, id: 6 })).resolves.toEqual({ id: 6, ok: false, message: 'odd' });
    });
});
