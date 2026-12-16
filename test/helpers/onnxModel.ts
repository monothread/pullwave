export interface FixedDetection {
    label: number;
    score: number;
    box: readonly [number, number, number, number];
}

const FLOAT = 1;
const INT64 = 7;
const VARINT = 0;
const BYTES = 2;

function varint(value: number): Buffer {
    const bytes: number[] = [];
    let rest = value;
    while (rest > 127) {
        bytes.push((rest % 128) + 128);
        rest = Math.floor(rest / 128);
    }
    bytes.push(rest);
    return Buffer.from(bytes);
}

function number(field: number, value: number): Buffer {
    return Buffer.concat([varint(field * 8 + VARINT), varint(value)]);
}

function bytes(field: number, value: Buffer | string): Buffer {
    const content = Buffer.from(value as string);
    return Buffer.concat([varint(field * 8 + BYTES), varint(content.length), content]);
}

function message(field: number, ...parts: Buffer[]): Buffer {
    return bytes(field, Buffer.concat(parts));
}

function valueInfo(field: number, name: string, type: number, dims: ReadonlyArray<number | string>): Buffer {
    const shape = dims.map((dim) => {
        return message(1, typeof dim === 'number' ? number(1, dim) : bytes(2, dim));
    });
    return message(field, bytes(1, name), message(2, message(1, number(1, type), message(2, ...shape))));
}

function tensor(name: string, type: number, dims: readonly number[], data: Float32Array | BigInt64Array): Buffer {
    return message(
        5,
        ...dims.map((dim) => {
            return number(1, dim);
        }),
        number(2, type),
        bytes(8, name),
        bytes(9, Buffer.from(data.buffer))
    );
}

function node(operation: string, inputs: readonly string[], output: string): Buffer {
    return message(
        1,
        ...inputs.map((input) => {
            return bytes(1, input);
        }),
        bytes(2, output),
        bytes(4, operation)
    );
}

function copyNode(from: string, to: string): Buffer {
    return node('Identity', [from], to);
}

function modelOf(graph: Buffer): Buffer {
    return Buffer.concat([number(1, 8), graph, message(8, bytes(1, ''), number(2, 16))]);
}

export function fixedDetector(detections: readonly FixedDetection[]): Buffer {
    const count = detections.length;
    const labels = BigInt64Array.from(
        detections.map(({ label }) => {
            return BigInt(label);
        })
    );
    const scores = Float32Array.from(
        detections.map(({ score }) => {
            return score;
        })
    );
    const boxes = Float32Array.from(
        detections.flatMap(({ box }) => {
            return [...box];
        })
    );
    const graph = message(
        7,
        copyNode('known_labels', 'labels'),
        copyNode('known_boxes', 'boxes'),
        copyNode('known_scores', 'scores'),
        bytes(2, 'fixed'),
        tensor('known_labels', INT64, [1, count], labels),
        tensor('known_boxes', FLOAT, [1, count, 4], boxes),
        tensor('known_scores', FLOAT, [1, count], scores),
        valueInfo(11, 'images', FLOAT, ['N', 3, 640, 640]),
        valueInfo(11, 'orig_target_sizes', INT64, ['N', 2]),
        valueInfo(12, 'labels', INT64, [1, count]),
        valueInfo(12, 'boxes', FLOAT, [1, count, 4]),
        valueInfo(12, 'scores', FLOAT, [1, count])
    );
    return modelOf(graph);
}

export function flatRestorer(shade: number): Buffer {
    const size = 512;
    return modelOf(
        message(
            7,
            node('Mul', ['image', 'nothing'], 'blank'),
            node('Add', ['blank', 'shade'], 'output'),
            bytes(2, 'flat'),
            tensor('nothing', FLOAT, [1], Float32Array.from([0])),
            tensor('shade', FLOAT, [1], Float32Array.from([shade])),
            valueInfo(11, 'image', FLOAT, ['N', 3, size, size]),
            valueInfo(11, 'mask', FLOAT, ['N', 1, size, size]),
            valueInfo(12, 'output', FLOAT, ['N', 3, size, size])
        )
    );
}
