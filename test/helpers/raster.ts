import type { PageBox } from '@shared/mangaStudio';

export type Color = readonly [number, number, number];

export interface TestRaster {
    data: Uint8ClampedArray;
    width: number;
    height: number;
}

export const WHITE: Color = [255, 255, 255];
export const BLACK: Color = [0, 0, 0];

export function makeRaster(width: number, height: number, color: Color = WHITE): TestRaster {
    const raster: TestRaster = { data: new Uint8ClampedArray(width * height * 4), width, height };
    fillBox(raster, { left: 0, top: 0, right: width, bottom: height }, color);
    return raster;
}

export function paint(raster: TestRaster, x: number, y: number, color: Color): void {
    raster.data.set([...color, 255], (y * raster.width + x) * 4);
}

export function fillBox(raster: TestRaster, box: PageBox, color: Color): void {
    for (let y = box.top; y < box.bottom; y += 1) {
        for (let x = box.left; x < box.right; x += 1) {
            paint(raster, x, y, color);
        }
    }
}

export function outlineBox(raster: TestRaster, box: PageBox, thickness: number, color: Color): void {
    fillBox(raster, { ...box, bottom: box.top + thickness }, color);
    fillBox(raster, { ...box, top: box.bottom - thickness }, color);
    fillBox(raster, { ...box, right: box.left + thickness }, color);
    fillBox(raster, { ...box, left: box.right - thickness }, color);
}

export function colorAt(raster: TestRaster, x: number, y: number): number[] {
    const offset = (y * raster.width + x) * 4;
    return [...raster.data.slice(offset, offset + 3)];
}
