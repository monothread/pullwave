import { readFile } from 'node:fs/promises';
import type { ToolSpec } from '@shared/tools';
import type { ToolInstaller } from '../tools/toolInstaller';

const DETECTOR_COMMIT = '16e8a622f91fabc6b5b65c96d32d1183f8843546';
const DETECTOR_FILE = 'detector-v4-s_int8.onnx';
const RESTORER_COMMIT = 'b55497aadbfcb9740e1ed16f008268d71b4f3f79';
const RESTORER_FILE = 'lama-manga.onnx';
const RAW_MODEL = { format: 'raw', stripComponents: 0, exclude: [], executables: [] } as const;

export type MangaModel = 'detector' | 'restorer';

export const MANGA_MODEL_SPECS: Record<MangaModel, ToolSpec> = {
    detector: {
        id: 'bubble-detector',
        version: DETECTOR_COMMIT,
        url: `https://huggingface.co/ogkalu/comic-text-and-bubble-detector/resolve/${DETECTOR_COMMIT}/${DETECTOR_FILE}`,
        sha256: '5fe9e4f576e49d4e7e8b0e029d6d3cdc252abd4694113e1cae120e62c931ea79',
        sizeBytes: 11_120_765,
        entry: DETECTOR_FILE,
        ...RAW_MODEL
    },
    restorer: {
        id: 'drawing-restorer',
        version: RESTORER_COMMIT,
        url: `https://huggingface.co/mayocream/lama-manga-onnx/resolve/${RESTORER_COMMIT}/${RESTORER_FILE}`,
        sha256: '4512adab295ee5a5e02ccd1bdf8d45dccbac88309d9cff1532ffd5de876f02a4',
        sizeBytes: 207_482_644,
        entry: RESTORER_FILE,
        ...RAW_MODEL
    }
};

export class ModelUnavailableError extends Error {
    constructor(
        readonly model: MangaModel,
        message: string
    ) {
        super(message);
    }
}

export type LoadModel = (signal: AbortSignal) => Promise<Uint8Array>;

export interface MangaModelDependencies {
    installer: Pick<ToolInstaller, 'install' | 'pathOf'>;
    customPath?: string;
}

export function createModelLoader(model: MangaModel, { installer, customPath }: MangaModelDependencies): LoadModel {
    const spec = MANGA_MODEL_SPECS[model];
    return async (signal) => {
        if (customPath !== undefined) {
            return readFile(customPath);
        }
        let state = await installer.install(spec, signal);
        if (state.status === 'missing' && !signal.aborted) {
            state = await installer.install(spec, signal);
        }
        if (state.status !== 'ready') {
            throw new ModelUnavailableError(model, state.error?.message ?? `The ${model} could not be downloaded`);
        }
        return readFile(installer.pathOf(spec, spec.entry));
    };
}
