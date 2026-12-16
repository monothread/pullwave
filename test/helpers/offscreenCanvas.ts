import { makeRaster, type TestRaster } from './raster';

export interface DrawnText {
    text: string;
    x: number;
    y: number;
    font: string;
    fillStyle: string;
    direction: string;
}

export interface CanvasLog {
    texts: DrawnText[];
    outlines: DrawnText[];
    encoded: Array<{ type: string; quality?: number; width: number; height: number }>;
    painted: ImageData[];
    closed: number;
    filled: Array<{ left: number; top: number; width: number; height: number; fillStyle: string }>;
}

export type FakePage = ImageBitmap & { raster: TestRaster };

export function fakePage(raster: TestRaster, log?: CanvasLog): FakePage {
    return {
        raster,
        width: raster.width,
        height: raster.height,
        close: () => {
            if (log !== undefined) {
                log.closed += 1;
            }
        }
    } as FakePage;
}

function sampled(page: FakePage, from: readonly number[], to: TestRaster): void {
    const [left = 0, top = 0, width = page.width, height = page.height] = from;
    for (let y = 0; y < to.height; y += 1) {
        for (let x = 0; x < to.width; x += 1) {
            const sourceX = left + Math.floor((x * width) / to.width);
            const sourceY = top + Math.floor((y * height) / to.height);
            const offset = (sourceY * page.width + sourceX) * 4;
            to.data.set(page.raster.data.slice(offset, offset + 4), (y * to.width + x) * 4);
        }
    }
}

export function installOffscreenCanvas(): CanvasLog {
    const log: CanvasLog = { texts: [], outlines: [], encoded: [], painted: [], closed: 0, filled: [] };
    class FakeContext {
        font = '';
        fillStyle = '';
        strokeStyle = '';
        lineWidth = 0;
        lineJoin = '';
        textAlign = '';
        textBaseline = '';
        direction = '';
        readonly raster: TestRaster;
        constructor(readonly canvas: { width: number; height: number }) {
            this.raster = makeRaster(canvas.width, canvas.height);
        }
        drawImage(page: FakePage, ...box: number[]): void {
            sampled(page, box.length > 2 ? box.slice(0, 4) : [], this.raster);
        }
        fillRect(left: number, top: number, width: number, height: number): void {
            log.filled.push({ left, top, width, height, fillStyle: this.fillStyle });
        }
        getImageData(): TestRaster {
            return this.raster;
        }
        createImageData(width: number, height: number): TestRaster {
            return { data: new Uint8ClampedArray(width * height * 4), width, height };
        }
        putImageData(image: ImageData): void {
            log.painted.push(image);
        }
        measureText(text: string): { width: number } {
            return { width: [...text].length * 50 };
        }
        strokeText(text: string, x: number, y: number): void {
            log.outlines.push({ text, x, y, font: this.font, fillStyle: this.strokeStyle, direction: this.direction });
        }
        fillText(text: string, x: number, y: number): void {
            log.texts.push({ text, x, y, font: this.font, fillStyle: this.fillStyle, direction: this.direction });
        }
    }
    class FakeOffscreenCanvas {
        constructor(
            readonly width: number,
            readonly height: number
        ) {}
        private context: FakeContext | null = null;
        getContext(): FakeContext {
            this.context ??= new FakeContext(this);
            return this.context;
        }
        transferToImageBitmap(): FakePage {
            return fakePage(this.getContext().raster, log);
        }
        convertToBlob(options: { type: string; quality?: number }): Promise<Blob> {
            log.encoded.push({ ...options, width: this.width, height: this.height });
            return Promise.resolve(new Blob([`${options.type} ${String(this.width)}x${String(this.height)}`]));
        }
    }
    vi.stubGlobal('OffscreenCanvas', FakeOffscreenCanvas);
    return log;
}
