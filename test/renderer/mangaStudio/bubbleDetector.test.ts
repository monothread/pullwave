import { BubbleDetector, INPUT_SIZE } from '@renderer/mangaStudio/bubbleDetector';
import { fakePage, installOffscreenCanvas } from '../../helpers/offscreenCanvas';
import { makeRaster } from '../../helpers/raster';

interface FakeTensor {
    type: string;
    data: Float32Array | BigInt64Array;
    dims: number[];
}

const { runtime } = vi.hoisted(() => {
    return { runtime: { env: { wasm: {} as { numThreads?: number; wasmPaths?: { wasm: string } } }, create: vi.fn(), run: vi.fn() } };
});

vi.mock('onnxruntime-web/ort-wasm-simd-threaded.wasm?url', () => {
    return { default: './assets/ort.wasm' };
});

vi.mock('onnxruntime-web/wasm', () => {
    return {
        env: runtime.env,
        InferenceSession: { create: runtime.create },
        Tensor: class {
            constructor(
                readonly type: string,
                readonly data: Float32Array | BigInt64Array,
                readonly dims: number[]
            ) {}
        }
    };
});

const MODEL = Uint8Array.from([1, 2]);

function found(boxes: number[][]) {
    return {
        labels: { data: BigInt64Array.from(boxes.map(() => {
            return 1n;
        })) },
        scores: { data: Float32Array.from(boxes.map(() => {
            return 0.5;
        })) },
        boxes: { data: Float32Array.from(boxes.flat()) }
    };
}

function feeds(call: number): { images: FakeTensor; orig_target_sizes: FakeTensor } {
    return runtime.run.mock.calls[call]?.[0] as { images: FakeTensor; orig_target_sizes: FakeTensor };
}

beforeEach(() => {
    installOffscreenCanvas();
    vi.stubGlobal('document', { baseURI: 'file:///app/out/renderer/mangaStudio.html' });
    runtime.create.mockReset().mockResolvedValue({ run: runtime.run });
    runtime.run.mockReset().mockResolvedValue(found([[10, 20, 30, 40]]));
});

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('BubbleDetector', () => {
    it('loads the model on one thread of the processor, with the runtime that comes with the app', async () => {
        await BubbleDetector.load(MODEL);
        expect(runtime.env.wasm).toEqual({ numThreads: 1, wasmPaths: { wasm: 'file:///app/out/renderer/assets/ort.wasm' } });
        expect(runtime.create).toHaveBeenCalledWith(MODEL, { executionProviders: ['wasm'] });
    });

    it('gives the model the page as planes from 0 to 1, with its size, and reads what it found', async () => {
        const detector = await BubbleDetector.load(MODEL);
        const detections = await detector.detect(fakePage(makeRaster(100, 140, [255, 51, 0])));
        expect(detections).toEqual([{ label: 1, score: 0.5, box: { left: 10, top: 20, right: 30, bottom: 40 } }]);
        const { images, orig_target_sizes: size } = feeds(0);
        const plane = INPUT_SIZE * INPUT_SIZE;
        expect({ type: images.type, dims: images.dims, length: images.data.length }).toEqual({ type: 'float32', dims: [1, 3, 640, 640], length: plane * 3 });
        expect([images.data[0], images.data[plane], images.data[plane * 2]]).toEqual([1, Math.fround(0.2), 0]);
        expect({ type: size.type, dims: size.dims, data: [...size.data] }).toEqual({ type: 'int64', dims: [1, 2], data: [100n, 140n] });
    });

    it('looks at a tall strip in parts, puts the boxes back in place and drops the ones a part cut', async () => {
        runtime.run
            .mockResolvedValueOnce(
                found([
                    [0, 10, 20, 30],
                    [0, 100, 20, 140]
                ])
            )
            .mockResolvedValueOnce(found([[0, 50, 20, 70]]))
            .mockResolvedValueOnce(found([[0, 100, 20, 140]]));
        const detector = await BubbleDetector.load(MODEL);
        const detections = await detector.detect(fakePage(makeRaster(100, 300)));
        expect(
            detections.map(({ box }) => {
                return [box.top, box.bottom];
            })
        ).toEqual([
            [10, 30],
            [148, 168],
            [260, 300]
        ]);
        expect([...feeds(1).orig_target_sizes.data]).toEqual([100n, 140n]);
    });
});
