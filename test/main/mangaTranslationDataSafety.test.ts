import { chmodSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { DEFAULT_SETTINGS, IPC } from '@shared/constants';
import type { MangaTranslationJob } from '@shared/mangaTranslation';
import type { PageAnalysis, StudioTask, StudioValue } from '@shared/mangaStudio';
import type { Settings } from '@shared/types';
import { registerMangaHandlers } from '@main/ipc/registerMangaHandlers';
import type { IpcMainLike } from '@main/ipc/registerHandlers';
import type { MangaRuntime } from '@main/mangaRuntime';
import { writeCbz } from '@main/services/manga/cbzWriter';
import { chapterOutputPath } from '@main/services/manga/mangaFiles';
import type { LlmFetch } from '@main/services/llmProviders';
import type { OpenStudioWindow } from '@main/services/manga/mangaStudio';
import type { TranslatedPage } from '@main/services/manga/mangaTranslationManifest';
import { MangaTranslationStore, type TranslatedChapter } from '@main/services/manga/mangaTranslationStore';
import { MangaTranslationWork } from '@main/services/manga/mangaTranslationWork';
import type { ToolInstallerDependencies } from '@main/services/tools/toolInstaller';
import { closeMangaRuntimes, openMangaRuntime } from '../helpers/mangaRuntimes';
import { cleanTempDirs, makeTempDir } from '../helpers/tempDir';
import { defer } from '../helpers/defer';

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9]);
const OVERLAY = Buffer.from([1, 2, 3]);
const BOX = { left: 1, top: 2, right: 30, bottom: 40 };
const ANALYSIS: PageAnalysis = { regions: [{ text: BOX, bounds: BOX, inBubble: true, overArt: false }], page: Buffer.from('page'), crops: [Buffer.from('crop')] };
const GOOD_ANSWER = '[{"source":"a","text":"b"}]';
const SUFFIX = '.portuguese-brazil.translation';

function answer(content: string, status = 200): Promise<Response> {
    return Promise.resolve(new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status }));
}

interface AppOptions {
    detector?: boolean;
    isEditorSilent?: boolean;
    download?: ToolInstallerDependencies['download'];
    chooseLibraryFolder?: () => Promise<string>;
}

function startApp({ detector = true, isEditorSilent = false, download, chooseLibraryFolder }: AppOptions = {}) {
    const dir = makeTempDir();
    const detectorPath = join(dir, 'detector.onnx');
    writeFileSync(detectorPath, 'model');
    const jobs: MangaTranslationJob[] = [];
    const tasks: string[] = [];
    const handlers = new Map<string, Parameters<IpcMainLike['handle']>[1]>();
    const llmFetch = vi.fn<LlmFetch>(() => {
        return answer(GOOD_ANSWER);
    });
    const valueOf = (task: StudioTask): StudioValue => {
        return task.kind === 'load' || task.kind === 'load-restorer' ? null : task.kind === 'analyze' ? ANALYSIS : { overlay: OVERLAY, kept: 0 };
    };
    const openStudioWindow: OpenStudioWindow = (events) => {
        return Promise.resolve({
            send: (task) => {
                tasks.push(task.kind);
                if (isEditorSilent && task.kind === 'analyze') {
                    return;
                }
                queueMicrotask(() => {
                    events.onReply({ id: task.id, ok: true, value: valueOf(task) });
                });
            },
            close: () => {
                return undefined;
            }
        });
    };
    const base = join(dir, 'library');
    const settings: Settings = { ...DEFAULT_SETTINGS, translateProvider: 'openai', translateModel: 'vision-x', mangaTranslationLanguage: 'Portuguese (Brazil)', mangaDirectory: base };
    const runtime = openMangaRuntime({
        platform: 'linux',
        arch: 'x64',
        dataDir: join(dir, 'userData'),
        defaultDownloadDir: dir,
        getSettings: () => {
            return settings;
        },
        send: (channel, payload) => {
            if (channel === IPC.eventMangaTranslationJob) {
                jobs.push(payload as MangaTranslationJob);
            }
        },
        openFolder: () => {
            return undefined;
        },
        externalBaseUrl: 'http://127.0.0.1:9',
        fetchImpl: () => {
            return Promise.reject(new Error('offline'));
        },
        getLlmToken: () => {
            return 'placeholder';
        },
        llmFetch,
        openStudioWindow,
        bubbleDetectorPath: detector ? detectorPath : undefined,
        toolDependencies: { download },
        chooseLibraryFolder
    }) as MangaRuntime;
    registerMangaHandlers(
        {
            handle: (channel, listener) => {
                handlers.set(channel, listener);
            }
        },
        runtime.handlers
    );
    const call = (channel: string, ...args: unknown[]): unknown => {
        return handlers.get(channel)?.({} as never, ...args);
    };
    const folder = join(base, 'One Piece');
    mkdirSync(folder, { recursive: true });
    const manga = runtime.db.upsertManga({ remoteId: 7, sourceId: '123', title: 'One Piece', thumbnailUrl: null });
    const addChapter = async (remoteId: number, fileName: string, pages = 1) => {
        const picture = join(dir, 'page.png');
        writeFileSync(picture, PNG);
        const path = join(folder, fileName);
        await writeCbz(
            path,
            Array.from({ length: pages }, (_unused, index) => {
                return { name: `${String(index + 1).padStart(3, '0')}.png`, path: picture };
            })
        );
        const chapter = runtime.db.ensureChapter(manga.id, { remoteId, name: `Chapter ${String(remoteId)}`, number: remoteId, dateUploaded: null, scanlator: null, sourceOrder: remoteId });
        runtime.db.markDone(chapter.id, path, 10, pages);
        return { id: chapter.id, path };
    };
    const ended = async (chapterId: number): Promise<MangaTranslationJob> => {
        await vi.waitFor(() => {
            expect(jobs.at(-1)?.chapterId).toBe(chapterId);
            expect(['done', 'error', 'cancelled']).toContain(jobs.at(-1)?.status);
        });
        return jobs.at(-1) as MangaTranslationJob;
    };
    return { dir, base, folder, runtime, jobs, tasks, call, llmFetch, addChapter, ended, manga };
}

function page(index: number, hash = `hash-${String(index)}`): TranslatedPage {
    return { index, hash, hasOverlay: true, kept: 0, savedAt: 100 + index, lines: [] };
}

function makeStore() {
    const dir = makeTempDir();
    const workRoot = join(dir, 'translations');
    const folder = join(dir, 'One Piece');
    mkdirSync(folder);
    const chapter: TranslatedChapter = { id: 1, path: join(folder, 'Chapter 1.cbz'), language: 'Portuguese (Brazil)' };
    writeFileSync(chapter.path, 'original');
    return { workRoot, folder, chapter, store: new MangaTranslationStore(new MangaTranslationWork(workRoot)) };
}

afterEach(async () => {
    await closeMangaRuntimes();
    cleanTempDirs();
});

describe.skipIf(process.platform === 'win32')('a chapter with a long file name', () => {
    const LONG = `${'a'.repeat(226)}.cbz`;

    it.each([
        ['given by the user', LONG],
        ['given by the app to a chapter with a long Japanese name and no number', basename(chapterOutputPath('/m', { name: '話'.repeat(75), number: null }, 'cbz', 'linux'))]
    ])('can be deleted, even when it was never translated, %s', async (_name, fileName) => {
        const { addChapter, call, runtime } = startApp();
        const chapter = await addChapter(1, fileName);
        expect(() => {
            call(IPC.mangaRemoveDownload, chapter.id);
        }).not.toThrow();
        expect(existsSync(chapter.path)).toBe(false);
        expect(runtime.db.getChapter(chapter.id)?.status).toBe('idle');
    });

    it('does not keep its manga in the library forever', async () => {
        const { addChapter, call, runtime, manga } = startApp();
        await addChapter(1, LONG);
        expect(() => {
            call(IPC.mangaRemoveManga, manga.id);
        }).not.toThrow();
        expect(runtime.db.getManga(manga.id)).toBeNull();
    });

    it('is translated to the end', async () => {
        const { addChapter, call, ended, llmFetch } = startApp();
        const chapter = await addChapter(1, LONG);
        call(IPC.mangaTranslateStart, chapter.id, false);
        const job = await ended(chapter.id);
        expect(llmFetch).toHaveBeenCalledTimes(1);
        expect({ status: job.status, reason: job.reason }).toEqual({ status: 'done', reason: null });
    });
});

describe('cancelling while a model is downloaded', () => {
    it('ends the job without waiting for the rest of the download', async () => {
        const download = defer<{ sha256: string; bytes: number }>();
        const signals: Array<AbortSignal | undefined> = [];
        const app = startApp({
            detector: false,
            download: (options) => {
                signals.push(options.signal);
                options.onProgress?.({ bytesDone: 10, bytesTotal: 100 });
                return download.promise;
            }
        });
        const first = await app.addChapter(1, 'Chapter 1.cbz');
        app.call(IPC.mangaTranslateStart, first.id, false);
        await vi.waitFor(() => {
            expect(app.jobs.at(-1)?.download).toBe(8);
        });
        app.call(IPC.mangaTranslateCancel, first.id);
        await new Promise((resolve) => {
            setTimeout(resolve, 300);
        });
        const seen = {
            status: (app.call(IPC.mangaTranslationJobs) as MangaTranslationJob[]).map((job) => {
                return job.status;
            }),
            moveFolder: await app.call(IPC.mangaMigrateFolder),
            rename: await app.call(IPC.mangaRetitle, { mangaId: app.manga.id, title: 'One Piece 2' }),
            canStopDownload: signals[0] !== undefined
        };
        download.reject(new Error('end'));
        await app.ended(first.id);
        expect(seen).toMatchObject({ status: [], moveFolder: { reason: 'cancelled' }, rename: { ok: true }, canStopDownload: true });
    });
});

describe('cancelling while the page editor does not answer', () => {
    it('ends the job without waiting for the time limit of the editor', async () => {
        const app = startApp({ isEditorSilent: true });
        const chapter = await app.addChapter(1, 'Chapter 1.cbz');
        app.call(IPC.mangaTranslateStart, chapter.id, false);
        await vi.waitFor(() => {
            expect(app.tasks.at(-1)).toBe('analyze');
        });
        app.call(IPC.mangaTranslateCancel, chapter.id);
        await new Promise((resolve) => {
            setTimeout(resolve, 300);
        });
        const left = app.call(IPC.mangaTranslationJobs) as MangaTranslationJob[];
        await app.runtime.shutdown();
        expect(left).toEqual([]);
    });
});

describe('a finished translation', () => {
    it('is still finished when translating it again fails before any page, and trying again does it all', async () => {
        const app = startApp();
        const chapter = await app.addChapter(1, 'Chapter 1.cbz', 3);
        app.call(IPC.mangaTranslateStart, chapter.id, false);
        await app.ended(chapter.id);
        app.jobs.splice(0);
        app.llmFetch.mockImplementation(() => {
            return answer('', 401);
        });
        app.call(IPC.mangaTranslateStart, chapter.id, true);
        expect((await app.ended(chapter.id)).status).toBe('error');
        const [translation] = await app.runtime.handlers.translations.list();
        expect(translation).toMatchObject({ complete: true, pages: [{ index: 0 }, { index: 1 }, { index: 2 }] });
        app.llmFetch.mockClear();
        app.llmFetch.mockImplementation(() => {
            return answer(GOOD_ANSWER);
        });
        app.jobs.splice(0);
        app.call(IPC.mangaTranslateStart, chapter.id, false);
        await app.ended(chapter.id);
        expect(app.llmFetch).toHaveBeenCalledTimes(3);
    });

    it('is found again by its pages after translating it again was cut short', async () => {
        const { store, folder, chapter } = makeStore();
        await store.savePage(chapter, page(0), OVERLAY);
        await store.complete(chapter);
        await store.close(chapter);
        await store.openAgain(chapter);
        await store.close(chapter);
        const renamed = { id: 1, path: join(folder, 'Renamed.cbz') };
        renameSync(chapter.path, renamed.path);
        const relinked = await store.relink([renamed], (_chapter, index) => {
            return Promise.resolve(`hash-${String(index)}`);
        });
        expect(relinked).toBe(1);
    });

    it.skipIf(process.platform === 'win32')('is not replaced by one page when its file could not be read for a moment', async () => {
        const { store, workRoot, folder, chapter } = makeStore();
        for (const index of [0, 1, 2]) {
            await store.savePage(chapter, page(index), OVERLAY);
        }
        await store.complete(chapter);
        await store.close(chapter);
        const sidecar = join(folder, `Chapter 1.cbz${SUFFIX}`);
        const later = new MangaTranslationStore(new MangaTranslationWork(workRoot));
        chmodSync(sidecar, 0o000);
        const opened = await later.open(chapter).catch(() => {
            return null;
        });
        chmodSync(sidecar, 0o644);
        if (opened !== null) {
            await later.savePage(chapter, page(0), OVERLAY);
            await later.close(chapter);
        }
        const [left] = await later.list([chapter]);
        expect(left?.pages).toHaveLength(3);
    });
});

describe('a full disk', () => {
    it('is named when it fills up on the last write', async () => {
        const app = startApp();
        const chapter = await app.addChapter(1, 'Chapter 1.cbz');
        const original = MangaTranslationWork.prototype.write;
        const write = vi.spyOn(MangaTranslationWork.prototype, 'write').mockImplementation(function writeUntilComplete(this: MangaTranslationWork, key, manifest) {
            if (manifest.complete) {
                throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
            }
            return original.call(this, key, manifest);
        });
        app.call(IPC.mangaTranslateStart, chapter.id, false);
        const job = await app.ended(chapter.id);
        write.mockRestore();
        expect({ reason: job.reason, beside: existsSync(`${chapter.path}${SUFFIX}`) }).toEqual({ reason: 'disk', beside: true });
    });
});

describe('deleting a chapter', () => {
    it('leaves nothing beside it while its translation is being stored', async () => {
        const { store, folder, chapter } = makeStore();
        await store.savePage(chapter, page(0), OVERLAY);
        const left: string[] = [];
        for (let turns = 0; turns < 60; turns += 1) {
            writeFileSync(chapter.path, 'original');
            await store.savePage(chapter, page(0), OVERLAY);
            const closing = store.close(chapter);
            for (let turn = 0; turn < turns; turn += 1) {
                await new Promise((resolve) => {
                    setImmediate(resolve);
                });
            }
            store.remove(1, chapter.path);
            rmSync(chapter.path);
            await closing.catch(() => {
                return undefined;
            });
            left.push(...readdirSync(folder));
            readdirSync(folder).forEach((name) => {
                rmSync(join(folder, name));
            });
        }
        expect(left).toEqual([]);
    });

    it('leaves nothing in the data of the app while a finished translation is taken up again', async () => {
        const { store, chapter } = makeStore();
        let left = 0;
        for (let turns = 0; turns < 60; turns += 1) {
            for (const index of [0, 1, 2]) {
                await store.savePage(chapter, page(index), OVERLAY);
            }
            await store.complete(chapter);
            await store.close(chapter);
            const opening = store.open(chapter);
            for (let turn = 0; turn < turns; turn += 1) {
                await new Promise((resolve) => {
                    setImmediate(resolve);
                });
            }
            store.remove(1, chapter.path);
            await opening.catch(() => {
                return undefined;
            });
            left += store.unfinished().length;
            store.remove(1, chapter.path);
        }
        expect(left).toBe(0);
    });

    it('leaves nothing in the data of the app while a page is being saved', async () => {
        const { store, chapter } = makeStore();
        await store.savePage(chapter, page(0), OVERLAY);
        const saving = store.savePage(chapter, page(1), OVERLAY);
        store.remove(1, chapter.path);
        await saving.catch(() => {
            return undefined;
        });
        expect(store.unfinished()).toEqual([]);
    });
});

describe('importing the library', () => {
    it.skipIf(process.platform === 'win32').each([
        ['with nothing to rename', false],
        ['when a translation cannot be renamed', true]
    ])('answers from a read-only folder, %s', async (_name, hasTranslation) => {
        const holder = { base: '' };
        const app = startApp({
            chooseLibraryFolder: () => {
                return Promise.resolve(holder.base);
            }
        });
        holder.base = app.base;
        const chapter = await app.addChapter(1, 'Chapter 1.cbz');
        if (hasTranslation) {
            app.call(IPC.mangaTranslateStart, chapter.id, false);
            await app.ended(chapter.id);
        }
        renameSync(chapter.path, join(app.folder, 'Chapter 01.cbz'));
        chmodSync(app.folder, 0o555);
        const response = await Promise.resolve(app.call(IPC.mangaImportLibrary)).catch((error: unknown) => {
            return String(error);
        });
        chmodSync(app.folder, 0o755);
        expect(response).toMatchObject({ ok: true });
    });
});

describe('starting after a crash', () => {
    function workOf(app: ReturnType<typeof startApp>, chapterId: number): string {
        return join(app.dir, 'userData', 'manga', 'translations', String(chapterId), 'portuguese-brazil');
    }

    it('finishes the file that was being written beside the chapter', async () => {
        const app = startApp();
        const chapter = await app.addChapter(1, 'Chapter 1.cbz');
        mkdirSync(workOf(app, chapter.id), { recursive: true });
        writeFileSync(join(workOf(app, chapter.id), '0001.png'), OVERLAY);
        writeFileSync(join(workOf(app, chapter.id), 'translation.json'), JSON.stringify({ complete: true, pages: [page(0)] }));
        writeFileSync(`${chapter.path}${SUFFIX}.tmp`, 'cut short');
        app.runtime.prepare();
        await vi.waitFor(() => {
            expect(readdirSync(app.folder).sort()).toEqual(['Chapter 1.cbz', `Chapter 1.cbz${SUFFIX}`]);
        });
        await app.runtime.shutdown();
    });

    it('deletes the copies of a translation that was being taken up again', async () => {
        const app = startApp();
        const chapter = await app.addChapter(1, 'Chapter 1.cbz');
        mkdirSync(workOf(app, chapter.id), { recursive: true });
        writeFileSync(join(workOf(app, chapter.id), '0001.png'), OVERLAY);
        app.runtime.prepare();
        await new Promise((resolve) => {
            setTimeout(resolve, 300);
        });
        const isLeft = existsSync(workOf(app, chapter.id));
        await app.runtime.shutdown();
        expect(isLeft).toBe(false);
    });
});
