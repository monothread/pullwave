import * as ort from 'onnxruntime-web/wasm';
import { createSession } from './ortRuntime';
import type { Detection } from './pageRegions';
import { isCutByTile, tilesOf, type PageTile } from './pageRegions';

export const INPUT_SIZE = 640;
const CHANNELS = 3;

export class BubbleDetector {
    private constructor(private readonly session: ort.InferenceSession) {}

    static async load(model: Uint8Array): Promise<BubbleDetector> {
        return new BubbleDetector(await createSession(model));
    }

    async detect(page: ImageBitmap): Promise<Detection[]> {
        const detections: Detection[] = [];
        for (const tile of tilesOf(page.width, page.height)) {
            detections.push(...(await this.detectIn(page, tile)));
        }
        return detections;
    }

    private async detectIn(page: ImageBitmap, tile: PageTile): Promise<Detection[]> {
        const imagesTensor = new ort.Tensor('float32', inputOf(page, tile), [1, CHANNELS, INPUT_SIZE, INPUT_SIZE]);
        const sizesTensor = new ort.Tensor('int64', BigInt64Array.from([BigInt(page.width), BigInt(tile.height)]), [1, 2]);
        let labelsTensor: ort.Tensor | undefined;
        let scoresTensor: ort.Tensor | undefined;
        let boxesTensor: ort.Tensor | undefined;
        try {
            const output = await this.session.run({ images: imagesTensor, orig_target_sizes: sizesTensor });
            labelsTensor = output['labels'];
            scoresTensor = output['scores'];
            boxesTensor = output['boxes'];
            const labels = labelsTensor?.data as BigInt64Array;
            const scores = scoresTensor?.data as Float32Array;
            const boxes = boxesTensor?.data as Float32Array;
            return Array.from(scores, (score, index): Detection => {
                const [left = 0, top = 0, right = 0, bottom = 0] = boxes.subarray(index * 4, index * 4 + 4);
                return { label: Number(labels[index]), score, box: { left, top: top + tile.top, right, bottom: bottom + tile.top } };
            }).filter((detection) => {
                return !isCutByTile(detection.box, tile, page.height);
            });
        } finally {
            imagesTensor.dispose?.();
            sizesTensor.dispose?.();
            labelsTensor?.dispose?.();
            scoresTensor?.dispose?.();
            boxesTensor?.dispose?.();
        }
    }
}

function inputOf(page: ImageBitmap, tile: PageTile): Float32Array {
    const canvas = new OffscreenCanvas(INPUT_SIZE, INPUT_SIZE);
    const context = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D;
    context.drawImage(page, 0, tile.top, page.width, tile.height, 0, 0, INPUT_SIZE, INPUT_SIZE);
    const pixels = context.getImageData(0, 0, INPUT_SIZE, INPUT_SIZE).data;
    const plane = INPUT_SIZE * INPUT_SIZE;
    const input = new Float32Array(plane * CHANNELS);
    for (let position = 0; position < plane; position += 1) {
        for (let channel = 0; channel < CHANNELS; channel += 1) {
            input[channel * plane + position] = (pixels[position * 4 + channel] as number) / 255;
        }
    }
    return input;
}
