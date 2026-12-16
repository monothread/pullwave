import { existsSync, mkdirSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { IpcMain } from 'electron';
import { IPC } from '@shared/constants';
import type { PageAnalysis } from '@shared/mangaStudio';
import { registerMangaHandlers } from '@main/ipc/registerMangaHandlers';
import type { LlmFetch } from '@main/services/llmProviders';
import type { OpenStudioWindow } from '@main/services/manga/mangaStudio';
import { ToolInstaller } from '@main/services/tools/toolInstaller';
import { MANGA_MODEL_SPECS } from '@main/services/manga/mangaModels';
import { writeCbz } from '@main/services/manga/cbzWriter';
import type { MangaTranslations } from '@main/services/manga/mangaTranslations';
import { DEFAULT_SETTINGS } from '@shared/constants';
import type { MangaTranslationJob } from '@shared/mangaTranslation';
import { closeMangaRuntimes, openMangaRuntime } from '../../../helpers/mangaRuntimes';
import { cleanTempDirs, makeTempDir } from '../../../helpers/tempDir';

const locks = vi.hoisted(() => {
    return { removing: new Map<string, number>(), renaming: new Map<string, number>() };
});

vi.mock('node:fs', async (importOriginal) => {
    const real = await importOriginal<typeof import('node:fs')>();
    const { join: joinPath, basename: baseOf } = await import('node:path');
    const refuse = (held: Map<string, number>, path: string, code: string): void => {
        const left = held.get(baseOf(path)) ?? 0;
        if (left > 0) {
            held.set(baseOf(path), left - 1);
            throw Object.assign(new Error(`${code}: operation not permitted, '${path}'`), { code });
        }
    };
    const removeLikeWindows = (path: string): void => {
        if (!real.existsSync(path)) {
            return;
        }
        if (!real.statSync(path).isDirectory()) {
            refuse(locks.removing, path, 'EBUSY');
            real.rmSync(path);
            return;
        }
        real.readdirSync(path)
            .sort()
            .forEach((name) => {
                removeLikeWindows(joinPath(path, name));
            });
        real.rmdirSync(path);
    };
    const patched = {
        ...real,
        rmSync: (path: string): void => {
            removeLikeWindows(path);
        },
        renameSync: (from: string, to: string): void => {
            refuse(locks.renaming, from, 'EPERM');
            refuse(locks.renaming, to, 'EPERM');
            real.renameSync(from, to);
        }
    };
    return { ...patched, default: patched };
});

vi.mock('node:fs/promises', async (importOriginal) => {
    const real = await importOriginal<typeof import('node:fs/promises')>();
    const { renameSync } = await import('node:fs');
    const patched = {
        ...real,
        rename: (from: string, to: string): Promise<void> => {
            return Promise.resolve().then(() => {
                renameSync(from, to);
            });
        }
    };
    return { ...patched, default: patched };
});

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9]);
const BOX = { left: 1, top: 2, right: 30, bottom: 40 };
const ANALYSIS: PageAnalysis = { regions: [{ text: BOX, bounds: BOX, inBubble: true, overArt: false }], page: Buffer.from('page'), crops: [Buffer.from('crop')] };
const openStudioWindow: OpenStudioWindow = (events) => {
    return Promise.resolve({
        send: (task) => {
            const value = task.kind === 'analyze' ? ANALYSIS : task.kind === 'letter' ? { overlay: PNG, kept: 0 } : null;
            queueMicrotask(() => {
                events.onReply({ id: task.id, ok: true, value });
            });
        },
        close: () => {
            return undefined;
        }
    });
};

type Handler = (event: unknown, ...args: unknown[]) => unknown;

async function setup(chapterCount = 1) {
    const dir = makeTempDir();
    const base = join(dir, 'manga');
    const folder = join(base, 'One Piece');
    mkdirSync(folder, { recursive: true });
    const detector = join(dir, 'detector.onnx');
    writeFileSync(detector, 'model');
    const jobs: MangaTranslationJob[] = [];
    const channels: string[] = [];
    const llmFetch = vi.fn<LlmFetch>(() => {
        return Promise.resolve(new Response(JSON.stringify({ choices: [{ message: { content: '[{"source":"はい","text":"Sim"}]' } }] }), { status: 200 }));
    });
    const runtime = openMangaRuntime({
        platform: process.platform === 'win32' ? 'win32' : 'linux',
        arch: 'x64',
        dataDir: join(dir, 'userData'),
        defaultDownloadDir: dir,
        externalBaseUrl: 'http://127.0.0.1:9',
        fetchImpl: vi.fn<typeof fetch>(() => {
            return Promise.reject(new Error('offline'));
        }),
        getSettings: () => {
            return { ...DEFAULT_SETTINGS, mangaDirectory: base, translateProvider: 'openai', translateModel: 'vision-x', mangaTranslationLanguage: 'Korean' };
        },
        getLlmToken: () => {
            return 'token';
        },
        llmFetch,
        openStudioWindow,
        bubbleDetectorPath: detector,
        chooseLibraryFolder: () => {
            return Promise.resolve(base);
        },
        send: (channel, payload) => {
            channels.push(channel);
            if (channel === IPC.eventMangaTranslationJob) {
                jobs.push(payload as MangaTranslationJob);
            }
        },
        openFolder: () => {
            return undefined;
        }
    }) as NonNullable<ReturnType<typeof openMangaRuntime>>;
    const page = join(dir, '001.png');
    writeFileSync(page, PNG);
    const manga = runtime.db.upsertManga({ remoteId: 7, sourceId: '123', title: 'One Piece', thumbnailUrl: null });
    const chapters: Array<{ id: number; path: string }> = [];
    for (let number = 1; number <= chapterCount; number += 1) {
        const path = join(folder, `Chapter ${String(number)}.cbz`);
        await writeCbz(path, [
            { name: '001.png', path: page },
            { name: '002.png', path: page }
        ]);
        const { id } = runtime.db.ensureChapter(manga.id, { remoteId: number, name: `Chapter ${String(number)}`, number, dateUploaded: null, scanlator: null, sourceOrder: number });
        runtime.db.markDone(id, path, 10, 2);
        chapters.push({ id, path });
    }
    const handlers = new Map<string, Handler>();
    registerMangaHandlers(
        {
            handle: (channel: string, handler: Handler) => {
                handlers.set(channel, handler);
            }
        } as unknown as IpcMain,
        runtime.handlers
    );
    const call = async (channel: string, ...args: unknown[]): Promise<unknown> => {
        return (handlers.get(channel) as Handler)({}, ...args);
    };
    const translate = async (id: number): Promise<MangaTranslationJob> => {
        const before = jobs.length;
        runtime.handlers.translations.start(id, false);
        await vi.waitFor(() => {
            expect(jobs.slice(before).at(-1)?.status).toMatch(/done|error/);
            expect(runtime.handlers.translations.isTranslating([id])).toBe(false);
        });
        return jobs.at(-1) as MangaTranslationJob;
    };
    return { runtime, dir, folder, manga, chapters, jobs, channels, llmFetch, call, translate };
}

afterEach(async () => {
    locks.removing.clear();
    locks.renaming.clear();
    await closeMangaRuntimes();
    cleanTempDirs();
});

describe('files that Windows holds for a moment', () => {
    it('translates again a chapter whose work folder could not be deleted at the first try', async () => {
        const { translate, chapters, folder, runtime, dir } = await setup();
        const [chapter] = chapters as [{ id: number; path: string }];
        locks.removing.set('0002.png', 1);
        await translate(chapter.id);
        expect(readdirSync(folder)).toContain('Chapter 1.cbz.korean.translation');
        const attempts = [await translate(chapter.id), await translate(chapter.id)];
        await (runtime.handlers.translations as MangaTranslations).storeUnfinished();
        expect({
            statuses: attempts.map((job) => {
                return job.status;
            }),
            leftInAppData: readdirSync(join(dir, 'userData', 'manga', 'translations'))
        }).toEqual({ statuses: ['done', 'done'], leftInAppData: [] });
    });

    it('does not say that the translation failed when only the copy in the data of the app could not be deleted', async () => {
        const { translate, chapters } = await setup();
        locks.removing.set('0002.png', 1);
        expect(await translate((chapters[0] as { id: number }).id)).toMatchObject({ status: 'done', reason: null });
    });

    it('goes on with the chapter when the list of its pages is held once', async () => {
        const { translate, chapters } = await setup();
        locks.renaming.set('translation.json', 1);
        expect(await translate((chapters[0] as { id: number }).id)).toMatchObject({ status: 'done', pagesDone: 2 });
    });

    it('removes a download whose translation is held', async () => {
        const { translate, chapters, call, runtime } = await setup();
        const [chapter] = chapters as [{ id: number; path: string }];
        await translate(chapter.id);
        locks.removing.set(`${basename(chapter.path)}.korean.translation`, 1);
        await call(IPC.mangaRemoveDownload, chapter.id).catch((error: unknown) => {
            return error;
        });
        expect({ file: existsSync(chapter.path), status: runtime.db.getChapter(chapter.id)?.status }).toEqual({ file: false, status: 'idle' });
    });

    it('removes a manga although one of its translations is held, which is left there', async () => {
        const { translate, chapters, call, runtime, manga, folder } = await setup(2);
        const [first, second] = chapters as [{ id: number; path: string }, { id: number; path: string }];
        await translate(first.id);
        await translate(second.id);
        locks.removing.set('Chapter 1.cbz.korean.translation', 1);
        await call(IPC.mangaRemoveManga, manga.id).catch((error: unknown) => {
            return error;
        });
        const isInLibrary = runtime.db.getManga(manga.id) !== null;
        expect({ isInLibrary, files: readdirSync(folder).sort() }).toEqual({ isInLibrary: false, files: ['Chapter 1.cbz.korean.translation'] });
    });

    it.each([0, 1, 9])('tells the result of an import when the rename of a translation is refused %i times', async (times) => {
        const { translate, chapters, call, folder, runtime, channels } = await setup();
        const [chapter] = chapters as [{ id: number; path: string }];
        await translate(chapter.id);
        renameSync(chapter.path, join(folder, 'My chapter 1.cbz'));
        locks.renaming.set('Chapter 1.cbz.korean.translation', times);
        channels.length = 0;
        const answer = await call(IPC.mangaImportLibrary).catch((error: unknown) => {
            return String(error).slice(0, 12);
        });
        const isSaved = runtime.db.list().some((manga) => {
            return manga.chapters.some((known) => {
                return known.filePath === join(folder, 'My chapter 1.cbz');
            });
        });
        expect({ isSaved, answer, isListRefreshed: channels.includes(IPC.eventMangaLibrary) }).toEqual({
            isSaved: true,
            answer: { ok: true, added: 1, relinked: 0, skipped: 0, ignored: 0 },
            isListRefreshed: true
        });
    });

    it('does not download the model again when its folder was held once', async () => {
        const root = join(makeTempDir(), 'tools');
        const spec = MANGA_MODEL_SPECS.restorer;
        const download = vi.fn((request: { destination: string }) => {
            mkdirSync(join(request.destination, '..'), { recursive: true });
            writeFileSync(request.destination, 'model');
            return Promise.resolve({ sha256: spec.sha256, bytes: spec.sizeBytes });
        });
        const installer = new ToolInstaller({ rootDirectory: root, download: download as never });
        locks.renaming.set(`staging-${spec.version}`, 1);
        const first = await installer.install(spec);
        const second = await installer.install(spec);
        expect([first.status, first.error?.code, second.status, download.mock.calls.length]).toEqual(['ready', undefined, 'ready', 1]);
    });
});
