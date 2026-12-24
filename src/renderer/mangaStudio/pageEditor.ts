import type { LetteredPage, Lettering, PageAnalysis, PageBox } from '@shared/mangaStudio';
import type { Detection } from './pageRegions';
import { clipBox, expandBox, regionsOf } from './pageRegions';
import { findArtLetters } from './artLetters';
import { findText, luminanceOf, type Raster, type Rgb } from './textEraser';
import { artSpaceOf, balloonSpaceOf, fontRangeFor, layoutText, type MeasureText, RIGHT_TO_LEFT_SCRIPT, type TextLayout } from './typesetter';

const FONT_FAMILY = '"Noto Sans", "Segoe UI", sans-serif';
const FONT_WEIGHT = 600;
const MEASURE_SIZE = 100;
const DARK_INK = '#111111';
const LIGHT_INK = '#ffffff';
const MIDDLE_LUMINANCE = 128;
const OUTLINE_SHARE = 0.22;
const PAPER = '#ffffff';
const PAGE_MAX_WIDTH = 1024;
const PAGE_MAX_HEIGHT = 2048;
const CROP_MAX_SIDE = 768;
const CROP_PADDING = 8;
const JPEG_QUALITY = 0.9;

interface TextPaint {
    ink: string;
    outline: string | null;
}

interface Patch {
    area: PageBox;
    mask: Uint8Array;
    colorAt: (position: number) => Rgb;
}

interface PreparedLettering {
    patch: Patch;
    layout: TextLayout;
    paint: TextPaint;
}

export interface PageRestorer {
    restore: (page: ImageBitmap, part: { area: PageBox; mask: Uint8Array }) => Promise<Uint8ClampedArray>;
}

function fontOf(size: number): string {
    return `${String(FONT_WEIGHT)} ${String(size)}px ${FONT_FAMILY}`;
}

function contextOf(width: number, height: number): OffscreenCanvasRenderingContext2D {
    return new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true }) as OffscreenCanvasRenderingContext2D;
}

async function bytesOf(canvas: OffscreenCanvas, options: ImageEncodeOptions): Promise<Uint8Array> {
    return new Uint8Array(await (await canvas.convertToBlob(options)).arrayBuffer());
}

function rasterOf(page: ImageBitmap): Raster {
    const context = contextOf(page.width, page.height);
    context.drawImage(page, 0, 0);
    return context.getImageData(0, 0, page.width, page.height);
}

function pictureOf(page: ImageBitmap, box: PageBox, maxWidth: number, maxHeight: number): Promise<Uint8Array> {
    const width = box.right - box.left;
    const height = box.bottom - box.top;
    const scale = Math.min(1, maxWidth / width, maxHeight / height);
    const context = contextOf(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
    context.drawImage(page, box.left, box.top, width, height, 0, 0, context.canvas.width, context.canvas.height);
    return bytesOf(context.canvas, { type: 'image/jpeg', quality: JPEG_QUALITY });
}

export async function decodePage(image: Uint8Array): Promise<ImageBitmap> {
    const decoded = await createImageBitmap(new Blob([new Uint8Array(image)]));
    const context = contextOf(decoded.width, decoded.height);
    context.fillStyle = PAPER;
    context.fillRect(0, 0, decoded.width, decoded.height);
    context.drawImage(decoded, 0, 0);
    decoded.close();
    return context.canvas.transferToImageBitmap();
}

export async function analyzePage(page: ImageBitmap, detections: readonly Detection[], includeOverArt: boolean): Promise<PageAnalysis> {
    const raster = rasterOf(page);
    const regions = regionsOf(detections, page.width, page.height).flatMap((region) => {
        if (findText(raster, region) !== null) {
            return [region];
        }
        return includeOverArt ? [{ ...region, overArt: true }] : [];
    });
    if (regions.length === 0) {
        return { regions, page: new Uint8Array(), crops: [] };
    }
    const whole: PageBox = { left: 0, top: 0, right: page.width, bottom: page.height };
    const [picture, ...crops] = await Promise.all([
        pictureOf(page, whole, PAGE_MAX_WIDTH, PAGE_MAX_HEIGHT),
        ...regions.map((region) => {
            return pictureOf(page, clipBox(expandBox(region.text, CROP_PADDING), whole), CROP_MAX_SIDE, CROP_MAX_SIDE);
        })
    ]);
    return { regions, page: picture as Uint8Array, crops };
}

function measureWith(context: OffscreenCanvasRenderingContext2D): MeasureText {
    context.font = fontOf(MEASURE_SIZE);
    return (word) => {
        return context.measureText(word).width / MEASURE_SIZE;
    };
}

function prepareInBalloon(raster: Raster, { region, source, text }: Lettering, measure: MeasureText): PreparedLettering | null {
    const erasure = findText(raster, region);
    const layout = erasure === null ? null : layoutText(balloonSpaceOf(raster, region, erasure), text, fontRangeFor(region, source, raster.width), measure);
    if (erasure === null || layout === null) {
        return null;
    }
    const { area, mask, background } = erasure;
    return {
        layout,
        patch: {
            area,
            mask,
            colorAt: () => {
                return background;
            }
        },
        paint: { ink: luminanceOf(...background) >= MIDDLE_LUMINANCE ? DARK_INK : LIGHT_INK, outline: null }
    };
}

async function prepareOverArt(page: ImageBitmap, raster: Raster, { region, source, text }: Lettering, obstacles: readonly PageBox[], measure: MeasureText, restorer: PageRestorer): Promise<PreparedLettering | null> {
    const letters = findArtLetters(raster, region.text, source);
    const space = artSpaceOf(region, obstacles, { left: 0, top: 0, right: raster.width, bottom: raster.height });
    const layout = letters === null ? null : layoutText(space, text, fontRangeFor(region, source, raster.width), measure);
    if (letters === null || layout === null) {
        return null;
    }
    const { area, mask, tone } = letters;
    const drawing = await restorer.restore(page, { area, mask });
    return {
        layout,
        patch: {
            area,
            mask,
            colorAt: (position) => {
                return [drawing[position * 4] as number, drawing[position * 4 + 1] as number, drawing[position * 4 + 2] as number];
            }
        },
        paint: tone === 'dark' ? { ink: DARK_INK, outline: LIGHT_INK } : { ink: LIGHT_INK, outline: DARK_INK }
    };
}

function paintPatch(overlay: ImageData, { area, mask, colorAt }: Patch): void {
    const width = area.right - area.left;
    const data = overlay.data;
    const overlayWidth = overlay.width;
    for (let position = 0; position < mask.length; position += 1) {
        if (mask[position] === 1) {
            const x = area.left + (position % width);
            const y = area.top + Math.floor(position / width);
            const [red, green, blue] = colorAt(position);
            const offset = (y * overlayWidth + x) * 4;
            data[offset] = red;
            data[offset + 1] = green;
            data[offset + 2] = blue;
            data[offset + 3] = 255;
        }
    }
}

function drawLayout(context: OffscreenCanvasRenderingContext2D, { layout, paint }: PreparedLettering): void {
    context.font = fontOf(layout.size);
    context.direction = layout.lines.some(({ text }) => {
        return RIGHT_TO_LEFT_SCRIPT.test(text);
    })
        ? 'rtl'
        : 'ltr';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    if (paint.outline !== null) {
        context.strokeStyle = paint.outline;
        context.lineWidth = layout.size * OUTLINE_SHARE;
        context.lineJoin = 'round';
        layout.lines.forEach((line) => {
            context.strokeText(line.text, line.x, line.y);
        });
    }
    context.fillStyle = paint.ink;
    layout.lines.forEach((line) => {
        context.fillText(line.text, line.x, line.y);
    });
}

function boundsOfOthers(letterings: readonly Lettering[], own: Lettering): PageBox[] {
    return letterings.flatMap((lettering) => {
        return lettering === own ? [] : [lettering.region.bounds];
    });
}

export async function letterPage(page: ImageBitmap, letterings: readonly Lettering[], restorer: PageRestorer | null): Promise<LetteredPage> {
    const raster = rasterOf(page);
    const context = contextOf(page.width, page.height);
    const measure = measureWith(context);
    const prepared: PreparedLettering[] = [];
    for (const lettering of letterings) {
        if (lettering.region.overArt && restorer === null) {
            throw new Error('The drawing restorer is not loaded');
        }
        const ready =
            lettering.region.overArt && restorer !== null
                ? await prepareOverArt(page, raster, lettering, boundsOfOthers(letterings, lettering), measure, restorer)
                : prepareInBalloon(raster, lettering, measure);
        if (ready !== null) {
            prepared.push(ready);
        }
    }
    const kept = letterings.length - prepared.length;
    if (prepared.length === 0) {
        return { overlay: null, kept };
    }
    const overlay = context.createImageData(page.width, page.height);
    prepared.forEach(({ patch }) => {
        paintPatch(overlay, patch);
    });
    context.putImageData(overlay, 0, 0);
    prepared.forEach((lettering) => {
        drawLayout(context, lettering);
    });
    return { overlay: await bytesOf(context.canvas, { type: 'image/png' }), kept };
}
