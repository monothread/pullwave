import { execFileSync } from 'node:child_process';
import { closeSync, mkdirSync, open, openSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MangaTranslationStore, type TranslatedChapter } from '@main/services/manga/mangaTranslationStore';
import { MangaTranslationWork } from '@main/services/manga/mangaTranslationWork';
import { cleanTempDirs, makeTempDir } from '../helpers/tempDir';

const FILE_THREADS = 4;
const uncaught: Error[] = [];
let others: NodeJS.UncaughtExceptionListener[] = [];

function remember(error: Error): void {
    uncaught.push(error);
}

function pause(milliseconds: number): Promise<void> {
    return new Promise((resolve) => {
        setTimeout(resolve, milliseconds);
    });
}

function occupyFileThreads(dir: string): () => void {
    const pipes = Array.from({ length: FILE_THREADS }, (_unused, index) => {
        const pipe = join(dir, `slow-${String(index)}`);
        execFileSync('mkfifo', [pipe]);
        open(pipe, 'r', (_error, descriptor) => {
            closeSync(descriptor);
        });
        return pipe;
    });
    return () => {
        pipes.forEach((pipe) => {
            closeSync(openSync(pipe, 'w'));
        });
    };
}

beforeEach(() => {
    others = process.listeners('uncaughtException');
    process.removeAllListeners('uncaughtException');
    process.on('uncaughtException', remember);
});

afterEach(() => {
    process.removeAllListeners('uncaughtException');
    others.forEach((listener) => {
        process.on('uncaughtException', listener);
    });
    cleanTempDirs();
});

describe.skipIf(process.platform === 'win32')('deleting a chapter while its translation is stored and the disk is slow', () => {
    it('throws nothing outside of every catch', async () => {
        const dir = makeTempDir();
        const folder = join(dir, 'One Piece');
        mkdirSync(folder);
        const store = new MangaTranslationStore(new MangaTranslationWork(join(dir, 'translations')));
        const chapter: TranslatedChapter = { id: 1, path: join(folder, 'Chapter 1.cbz'), language: 'Portuguese (Brazil)' };
        writeFileSync(chapter.path, 'original');
        for (let index = 0; index < 20; index += 1) {
            await store.savePage(chapter, { index, hash: 'h', hasOverlay: true, kept: 0, savedAt: 1, lines: [] }, Buffer.from([1]));
        }
        const release = occupyFileThreads(dir);
        const closing = store.close(chapter).catch((error: unknown) => {
            return error;
        });
        await pause(50);
        store.remove(1, chapter.path);
        release();
        await closing;
        await pause(50);
        expect(uncaught).toHaveLength(0);
    });
});
