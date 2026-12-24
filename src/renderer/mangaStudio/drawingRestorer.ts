import type { PageBox } from '@shared/mangaStudio';
import * as ort from 'onnxruntime-web/wasm';
import { createSession } from './ortRuntime';

export const RESTORER_SIZE = 512;
const CHANNELS = 3;
const SURROUNDINGS = 1.6;

export interface DrawingPart {
    area: PageBox;
    mask: Uint8Array;
}

export function windowAround(area: PageBox, pageWidth: number, pageHeight: number): PageBox {
    const side = Math.max(RESTORER_SIZE, Math.ceil(Math.max(area.right - area.left, area.bottom - area.top) * SURROUNDINGS));
    const width = Math.min(side, pageWidth);
    const height = Math.min(side, pageHeight);
    const left = Math.min(Math.max(0, Math.round((area.left + area.right - width) / 2)), pageWidth - width);
    const top = Math.min(Math.max(0, Math.round((area.top + area.bottom - height) / 2)), pageHeight - height);
    return { left, top, right: left + width, bottom: top + height };
}

function contextOf(width: number, height: number): OffscreenCanvasRenderingContext2D {
    return new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true }) as OffscreenCanvasRenderingContext2D;
}

function maskPicture({ area, mask }: DrawingPart): OffscreenCanvas {
    const context = contextOf(area.right - area.left, area.bottom - area.top);
    const picture = context.createImageData(context.canvas.width, context.canvas.height);
    mask.forEach((masked, position) => {
        picture.data.fill(masked === 1 ? 255 : 0, position * 4, position * 4 + CHANNELS);
        picture.data[position * 4 + CHANNELS] = 255;
    });
    context.putImageData(picture, 0, 0);
    return context.canvas;
}

export class DrawingRestorer {
    private constructor(private readonly session: ort.InferenceSession) {}

    static async load(model: Uint8Array): Promise<DrawingRestorer> {
        return new DrawingRestorer(await createSession(model));
    }

    async restore(page: ImageBitmap, part: DrawingPart): Promise<Uint8ClampedArray> {
        const { area } = part;
        const around = windowAround(area, page.width, page.height);
        const width = around.right - around.left;
        const height = around.bottom - around.top;
        const restored = await this.run(pixelsOfWindow(page, around), maskOfWindow(part, around));
        const result = contextOf(width, height);
        result.drawImage(restored, 0, 0, RESTORER_SIZE, RESTORER_SIZE, 0, 0, width, height);
        return result.getImageData(area.left - around.left, area.top - around.top, area.right - area.left, area.bottom - area.top).data;
    }

    private async run(image: Float32Array, mask: Float32Array): Promise<OffscreenCanvas> {
        const imageTensor = new ort.Tensor('float32', image, [1, CHANNELS, RESTORER_SIZE, RESTORER_SIZE]);
        const maskTensor = new ort.Tensor('float32', mask, [1, 1, RESTORER_SIZE, RESTORER_SIZE]);
        let outputTensor: ort.Tensor | undefined;
        try {
            const output = await this.session.run({ image: imageTensor, mask: maskTensor });
            outputTensor = output['output'];
            const values = outputTensor?.data as Float32Array;
            const context = contextOf(RESTORER_SIZE, RESTORER_SIZE);
            const picture = context.createImageData(RESTORER_SIZE, RESTORER_SIZE);
            const plane = RESTORER_SIZE * RESTORER_SIZE;
            for (let position = 0; position < plane; position += 1) {
                for (let channel = 0; channel < CHANNELS; channel += 1) {
                    picture.data[position * 4 + channel] = (values[channel * plane + position] as number) * 255;
                }
                picture.data[position * 4 + CHANNELS] = 255;
            }
            context.putImageData(picture, 0, 0);
            return context.canvas;
        } finally {
            imageTensor.dispose?.();
            maskTensor.dispose?.();
            outputTensor?.dispose?.();
        }
    }
}

function pixelsOfWindow(page: ImageBitmap, around: PageBox): Float32Array {
    const context = contextOf(RESTORER_SIZE, RESTORER_SIZE);
    context.drawImage(page, around.left, around.top, around.right - around.left, around.bottom - around.top, 0, 0, RESTORER_SIZE, RESTORER_SIZE);
    const { data } = context.getImageData(0, 0, RESTORER_SIZE, RESTORER_SIZE);
    const plane = RESTORER_SIZE * RESTORER_SIZE;
    const input = new Float32Array(plane * CHANNELS);
    for (let position = 0; position < plane; position += 1) {
        for (let channel = 0; channel < CHANNELS; channel += 1) {
            input[channel * plane + position] = (data[position * 4 + channel] as number) / 255;
        }
    }
    return input;
}

function maskOfWindow(part: DrawingPart, around: PageBox): Float32Array {
    const { area } = part;
    const context = contextOf(RESTORER_SIZE, RESTORER_SIZE);
    const scaleX = RESTORER_SIZE / (around.right - around.left);
    const scaleY = RESTORER_SIZE / (around.bottom - around.top);
    context.drawImage(maskPicture(part), (area.left - around.left) * scaleX, (area.top - around.top) * scaleY, (area.right - area.left) * scaleX, (area.bottom - area.top) * scaleY);
    const { data } = context.getImageData(0, 0, RESTORER_SIZE, RESTORER_SIZE);
    return Float32Array.from({ length: RESTORER_SIZE * RESTORER_SIZE }, (_unused, position) => {
        return (data[position * 4] as number) > 0 ? 1 : 0;
    });
}
