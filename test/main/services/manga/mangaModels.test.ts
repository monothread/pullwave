import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ToolState } from '@shared/tools';
import { createModelLoader, MANGA_MODEL_SPECS, ModelUnavailableError, type MangaModel } from '@main/services/manga/mangaModels';
import { cleanTempDirs, makeTempDir } from '../../../helpers/tempDir';

const MODELS: readonly MangaModel[] = ['detector', 'restorer'];
const SIGNAL = new AbortController().signal;
const RAW = { format: 'raw', stripComponents: 0, exclude: [], executables: [] };

function makeInstaller(state: Partial<ToolState>, directory: string) {
    return {
        install: vi.fn(() => {
            return Promise.resolve<ToolState>({ id: 'bubble-detector', status: 'ready', version: '1', bytesDone: 0, bytesTotal: 0, percent: 100, error: null, ...state });
        }),
        pathOf: vi.fn((_spec: unknown, name: string) => {
            return join(directory, name);
        })
    };
}

afterEach(() => {
    cleanTempDirs();
});

describe('the models of the translation of manga', () => {
    it('are pinned to one commit and one checksum', () => {
        expect(MANGA_MODEL_SPECS).toEqual({
            detector: {
                ...RAW,
                id: 'bubble-detector',
                version: '16e8a622f91fabc6b5b65c96d32d1183f8843546',
                url: 'https://huggingface.co/ogkalu/comic-text-and-bubble-detector/resolve/16e8a622f91fabc6b5b65c96d32d1183f8843546/detector-v4-s_int8.onnx',
                sha256: '5fe9e4f576e49d4e7e8b0e029d6d3cdc252abd4694113e1cae120e62c931ea79',
                sizeBytes: 11_120_765,
                entry: 'detector-v4-s_int8.onnx'
            },
            restorer: {
                ...RAW,
                id: 'drawing-restorer',
                version: 'b55497aadbfcb9740e1ed16f008268d71b4f3f79',
                url: 'https://huggingface.co/mayocream/lama-manga-onnx/resolve/b55497aadbfcb9740e1ed16f008268d71b4f3f79/lama-manga.onnx',
                sha256: '4512adab295ee5a5e02ccd1bdf8d45dccbac88309d9cff1532ffd5de876f02a4',
                sizeBytes: 207_482_644,
                entry: 'lama-manga.onnx'
            }
        });
    });

    it.each(MODELS)('are installed and read (%s)', async (model) => {
        const directory = makeTempDir();
        const spec = MANGA_MODEL_SPECS[model];
        writeFileSync(join(directory, spec.entry), model);
        const installer = makeInstaller({}, directory);
        await expect(createModelLoader(model, { installer })(SIGNAL)).resolves.toEqual(Buffer.from(model));
        expect(installer.install).toHaveBeenCalledWith(spec, SIGNAL);
        expect(installer.pathOf).toHaveBeenCalledWith(spec, spec.entry);
    });

    it.each(MODELS)('fail naming the model, with the reason of the installer or their own (%s)', async (model) => {
        const failed = makeInstaller({ status: 'error', error: { code: 'DOWNLOAD_FAILED', message: 'The server answered 500' } }, '/none');
        const error = await createModelLoader(model, { installer: failed })(SIGNAL).catch((reason: unknown) => {
            return reason;
        });
        expect(error).toBeInstanceOf(ModelUnavailableError);
        expect(error).toMatchObject({ model, message: 'The server answered 500' });
        await expect(createModelLoader(model, { installer: makeInstaller({ status: 'missing' }, '/none') })(SIGNAL)).rejects.toThrow(`The ${model} could not be downloaded`);
    });

    it('are read from the given file without installing anything', async () => {
        const customPath = join(makeTempDir(), 'own.onnx');
        writeFileSync(customPath, 'own');
        const installer = makeInstaller({}, '/none');
        await expect(createModelLoader('restorer', { installer, customPath })(SIGNAL)).resolves.toEqual(Buffer.from('own'));
        expect(installer.install).not.toHaveBeenCalled();
    });

    it('are asked for again when the download they were waiting for was the one of a translation that was cancelled, and not when it is their own', async () => {
        const directory = makeTempDir();
        writeFileSync(join(directory, MANGA_MODEL_SPECS.detector.entry), 'detector');
        const installer = makeInstaller({}, directory);
        installer.install.mockResolvedValueOnce({ id: 'bubble-detector', status: 'missing', version: null, bytesDone: 0, bytesTotal: 0, percent: 0, error: null });
        await expect(createModelLoader('detector', { installer })(SIGNAL)).resolves.toEqual(Buffer.from('detector'));
        expect(installer.install).toHaveBeenCalledTimes(2);
        const cancelled = makeInstaller({ status: 'missing' }, directory);
        await expect(createModelLoader('detector', { installer: cancelled })(AbortSignal.abort())).rejects.toThrow('The detector could not be downloaded');
        expect(cancelled.install).toHaveBeenCalledTimes(1);
    });
});
