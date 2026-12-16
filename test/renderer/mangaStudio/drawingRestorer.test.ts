import { DrawingRestorer, windowAround } from '@renderer/mangaStudio/drawingRestorer';
import { threadCount } from '@renderer/mangaStudio/ortRuntime';

const { runtime } = vi.hoisted(() => {
    return { runtime: { create: vi.fn() } };
});

vi.mock('onnxruntime-web/ort-wasm-simd-threaded.wasm?url', () => {
    return { default: './assets/ort.wasm' };
});

vi.mock('onnxruntime-web/wasm', () => {
    return { env: { wasm: {} }, InferenceSession: { create: runtime.create }, Tensor: class {} };
});

describe('threadCount', () => {
    it.each([
        [true, 8, 4],
        [true, 32, 4],
        [true, 4, 2],
        [true, 2, 1],
        [true, 1, 1],
        [false, 8, 1]
    ])('with isolation %s and %i cores uses %i threads', (isIsolated, cores, threads) => {
        expect(threadCount(isIsolated, cores)).toBe(threads);
    });
});

describe('windowAround', () => {
    it('is the size the model wants, around the text', () => {
        expect(windowAround({ left: 500, top: 600, right: 600, bottom: 800 }, 1200, 1700)).toEqual({ left: 294, top: 444, right: 806, bottom: 956 });
    });

    it('stays inside the page', () => {
        expect(windowAround({ left: 0, top: 1600, right: 100, bottom: 1700 }, 1200, 1700)).toEqual({ left: 0, top: 1188, right: 512, bottom: 1700 });
    });

    it('grows for a large text, and is never larger than the page', () => {
        expect(windowAround({ left: 100, top: 100, right: 600, bottom: 200 }, 1200, 1700)).toEqual({ left: 0, top: 0, right: 800, bottom: 800 });
        expect(windowAround({ left: 10, top: 10, right: 60, bottom: 60 }, 300, 400)).toEqual({ left: 0, top: 0, right: 300, bottom: 400 });
    });
});

describe('DrawingRestorer', () => {
    it('loads the model on the processor', async () => {
        vi.stubGlobal('document', { baseURI: 'pullwave-studio://app/mangaStudio.html' });
        const model = Uint8Array.from([1]);
        runtime.create.mockResolvedValue({});
        await expect(DrawingRestorer.load(model)).resolves.toBeInstanceOf(DrawingRestorer);
        expect(runtime.create).toHaveBeenCalledWith(model, { executionProviders: ['wasm'] });
        vi.unstubAllGlobals();
    });
});
