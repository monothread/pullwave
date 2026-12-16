export interface Patches {
    labels: Int32Array;
    sizes: number[];
    touchesEdge: boolean[];
    spans: number[];
}

const STRAIGHT_STEPS = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;
const ALL_STEPS = [...STRAIGHT_STEPS, [1, 1], [1, -1], [-1, 1], [-1, -1]] as const;

export type Steps = 'straight' | 'all';

export function forEachNear(position: number, width: number, height: number, steps: Steps, visit: (near: number) => void): void {
    const x = position % width;
    const y = (position - x) / width;
    (steps === 'all' ? ALL_STEPS : STRAIGHT_STEPS).forEach(([right, down]) => {
        const nearX = x + right;
        const nearY = y + down;
        if (nearX >= 0 && nearY >= 0 && nearX < width && nearY < height) {
            visit(nearY * width + nearX);
        }
    });
}

export function patchesOf(pixels: Uint8Array, wanted: 0 | 1, width: number, height: number): Patches {
    const steps: Steps = wanted === 1 ? 'all' : 'straight';
    const patches: Patches = { labels: new Int32Array(pixels.length).fill(-1), sizes: [], touchesEdge: [], spans: [] };
    const { labels } = patches;
    for (let start = 0; start < pixels.length; start += 1) {
        if (pixels[start] !== wanted || labels[start] !== -1) {
            continue;
        }
        const label = patches.sizes.length;
        const patch = [start];
        labels[start] = label;
        let left = width;
        let right = 0;
        let top = height;
        let bottom = 0;
        for (let next = 0; next < patch.length; next += 1) {
            const position = patch[next] as number;
            const x = position % width;
            const y = (position - x) / width;
            left = Math.min(left, x);
            right = Math.max(right, x);
            top = Math.min(top, y);
            bottom = Math.max(bottom, y);
            forEachNear(position, width, height, steps, (near) => {
                if (pixels[near] === wanted && labels[near] === -1) {
                    labels[near] = label;
                    patch.push(near);
                }
            });
        }
        patches.sizes.push(patch.length);
        patches.touchesEdge.push(left === 0 || top === 0 || right === width - 1 || bottom === height - 1);
        patches.spans.push(Math.max(right - left, bottom - top) + 1);
    }
    return patches;
}

function spreadAlong(pixels: Uint8Array, reach: number, step: number, lineLength: number, lineStarts: readonly number[]): Uint8Array {
    const spread = new Uint8Array(pixels.length);
    lineStarts.forEach((start) => {
        let lastSeen = -Infinity;
        for (let offset = 0; offset < lineLength + reach; offset += 1) {
            if (offset < lineLength && pixels[start + offset * step] === 1) {
                lastSeen = offset;
            }
            const behind = offset - reach;
            if (behind >= 0 && lastSeen >= behind - reach) {
                spread[start + behind * step] = 1;
            }
        }
    });
    return spread;
}

export function spreadPixels(pixels: Uint8Array, width: number, height: number, reach: number): Uint8Array {
    const rows = Array.from({ length: height }, (_unused, y) => {
        return y * width;
    });
    const columns = Array.from({ length: width }, (_unused, x) => {
        return x;
    });
    return spreadAlong(spreadAlong(pixels, reach, 1, width, rows), reach, width, height, columns);
}

export function shrinkPixels(pixels: Uint8Array, width: number, height: number, reach: number): Uint8Array {
    const inverted = pixels.map((pixel) => {
        return pixel === 1 ? 0 : 1;
    });
    return spreadPixels(inverted, width, height, reach).map((pixel) => {
        return pixel === 1 ? 0 : 1;
    });
}
