import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TranslatedPage } from '@main/services/manga/mangaTranslationManifest';
import { MangaTranslationStore, type TranslatedChapter } from '@main/services/manga/mangaTranslationStore';
import { MangaTranslationWork } from '@main/services/manga/mangaTranslationWork';
import { cleanTempDirs, makeTempDir } from '../../../helpers/tempDir';
import { readZipEntries } from '../../../helpers/zipEntries';

const OVERLAY = Buffer.from([1, 2, 3]);
const SIDECAR = 'Chapter 1.cbz.portuguese-brazil.translation';

function page(index: number, patch: Partial<TranslatedPage> = {}): TranslatedPage {
    return { index, hash: `hash-${String(index)}`, hasOverlay: true, kept: 0, savedAt: 100 + index, lines: [{ source: 'はい', text: 'Sim' }], ...patch };
}

function setup() {
    const dir = makeTempDir();
    const workRoot = join(dir, 'data', 'translations');
    const folder = join(dir, 'manga', 'One Piece');
    mkdirSync(folder, { recursive: true });
    const chapter: TranslatedChapter = { id: 1, path: join(folder, 'Chapter 1.cbz'), language: 'Portuguese (Brazil)' };
    writeFileSync(chapter.path, 'original');
    return { store: new MangaTranslationStore(new MangaTranslationWork(workRoot)), workRoot, folder, chapter };
}

async function translated(store: MangaTranslationStore, chapter: TranslatedChapter, pages = [page(0), page(1, { hasOverlay: false, lines: [] })]): Promise<void> {
    await store.open(chapter);
    for (const item of pages) {
        await store.savePage(chapter, item, item.hasOverlay ? OVERLAY : null);
    }
    await store.complete(chapter);
    await store.close(chapter);
}

afterEach(() => {
    cleanTempDirs();
});

describe('MangaTranslationStore while a chapter is translated', () => {
    it('keeps the pages in the data of the app, tells what is done, and shows them', async () => {
        const { store, workRoot, folder, chapter } = setup();
        await expect(store.open(chapter)).resolves.toEqual({ complete: false, pages: [] });
        expect(existsSync(workRoot)).toBe(false);
        await expect(store.savePage(chapter, page(0), OVERLAY)).resolves.toEqual({ chapterId: 1, language: chapter.language, complete: false, pages: [{ index: 0, savedAt: 100 }] });
        expect(readdirSync(join(workRoot, '1', 'portuguese-brazil')).sort()).toEqual(['0001.png', 'translation.json']);
        expect(readdirSync(folder)).toEqual(['Chapter 1.cbz']);
        await expect(store.overlay(chapter, 0)).resolves.toEqual(OVERLAY);
        await expect(store.list([chapter])).resolves.toEqual([{ chapterId: 1, language: chapter.language, complete: false, pages: [{ index: 0, savedAt: 100 }] }]);
        expect(store.unfinished()).toEqual([{ chapterId: 1, language: chapter.language }]);
    });

    it('drops the picture of a page that no longer has one', async () => {
        const { store, workRoot, chapter } = setup();
        await store.savePage(chapter, page(0), OVERLAY);
        await store.savePage(chapter, page(0, { hasOverlay: false }), null);
        expect(readdirSync(join(workRoot, '1', 'portuguese-brazil'))).toEqual(['translation.json']);
    });
});

describe('MangaTranslationStore beside the chapter', () => {
    it('becomes one file beside the chapter, which is left as it was, and nothing stays in the data of the app', async () => {
        const { store, workRoot, folder, chapter } = setup();
        await translated(store, chapter);
        expect(readdirSync(folder).sort()).toEqual(['Chapter 1.cbz', SIDECAR]);
        expect(readFileSync(chapter.path, 'utf-8')).toBe('original');
        expect(readdirSync(workRoot)).toEqual([]);
        expect(store.unfinished()).toEqual([]);
        const entries = readZipEntries(readFileSync(join(folder, SIDECAR)));
        expect(
            entries.map((entry) => {
                return entry.name;
            })
        ).toEqual(['0001.png', 'translation.json']);
        expect(entries[0]?.data).toEqual(OVERLAY);
    });

    it('is found by the name of the chapter, whatever its number is, as after installing the app again', async () => {
        const { store, chapter } = setup();
        await translated(store, chapter);
        const reinstalled = new MangaTranslationStore(new MangaTranslationWork(join(makeTempDir(), 'translations')));
        const renumbered = { ...chapter, id: 77 };
        await expect(reinstalled.list([renumbered])).resolves.toEqual([{ chapterId: 77, language: chapter.language, complete: true, pages: [{ index: 0, savedAt: 100 }] }]);
        await expect(reinstalled.overlay(renumbered, 0)).resolves.toEqual(OVERLAY);
        await expect(reinstalled.overlay(renumbered, 1)).rejects.toThrow('The page is not in the file');
    });

    it('is taken up again to continue, keeping the file until the new one is ready', async () => {
        const { store, folder, chapter } = setup();
        await translated(store, chapter, [page(0)]);
        const before = readFileSync(join(folder, SIDECAR));
        await expect(store.open(chapter)).resolves.toEqual({ complete: true, pages: [page(0)] });
        await store.savePage(chapter, page(1), OVERLAY);
        expect(readFileSync(join(folder, SIDECAR))).toEqual(before);
        await store.close(chapter);
        await expect(store.list([chapter])).resolves.toEqual([
            {
                chapterId: 1,
                language: chapter.language,
                complete: false,
                pages: [
                    { index: 0, savedAt: 100 },
                    { index: 1, savedAt: 101 }
                ]
            }
        ]);
    });

    it('can be taken up to do it all again, still showing each page until it is replaced, and what was not replaced is still to be done', async () => {
        const { store, chapter } = setup();
        await translated(store, chapter, [page(0), page(1)]);
        await expect(store.openAgain(chapter)).resolves.toEqual({ complete: false, pages: [page(0, { stale: true }), page(1, { stale: true })] });
        await expect(store.list([chapter])).resolves.toMatchObject([{ complete: true }]);
        await store.savePage(chapter, page(0, { savedAt: 900 }), OVERLAY);
        await store.close(chapter);
        expect((await store.list([chapter]))[0]).toEqual({
            chapterId: 1,
            language: chapter.language,
            complete: false,
            pages: [
                { index: 0, savedAt: 900 },
                { index: 1, savedAt: 101 }
            ]
        });
        await expect(store.open(chapter)).resolves.toEqual({ complete: false, pages: [page(0, { savedAt: 900 }), page(1, { stale: true })] });
    });

    it('has nothing to do again where nothing was translated', async () => {
        const { store, workRoot, chapter } = setup();
        await expect(store.openAgain(chapter)).resolves.toEqual({ complete: false, pages: [] });
        expect(existsSync(workRoot)).toBe(false);
    });

    it('keeps one file for each language', async () => {
        const { store, folder, chapter } = setup();
        const spanish: TranslatedChapter = { ...chapter, language: 'Spanish' };
        await translated(store, chapter);
        await translated(store, spanish);
        expect(readdirSync(folder).sort()).toEqual(['Chapter 1.cbz', SIDECAR, 'Chapter 1.cbz.spanish.translation']);
        const languages = (await store.list([chapter])).map((translation) => {
            return translation.language;
        });
        expect(languages.sort()).toEqual(['Portuguese (Brazil)', 'Spanish']);
    });

    it('stays in the data of the app when it cannot be written beside the chapter, as with a disk that was taken out', async () => {
        const { store, workRoot, folder, chapter } = setup();
        await store.savePage(chapter, page(0), OVERLAY);
        rmSync(folder, { recursive: true });
        await expect(store.close(chapter)).rejects.toThrow('ENOENT');
        expect(readdirSync(join(workRoot, '1', 'portuguese-brazil')).sort()).toEqual(['0001.png', 'translation.json']);
        mkdirSync(folder);
        await store.close(chapter);
        expect(readdirSync(folder)).toEqual([SIDECAR]);
    });

    it('closes nothing when nothing was done', async () => {
        const { store, folder, chapter } = setup();
        await store.close(chapter);
        expect(readdirSync(folder)).toEqual(['Chapter 1.cbz']);
    });

    it('ignores a file that is not a translation, one without its chapter, and a folder that is not there', async () => {
        const { store, folder, chapter } = setup();
        writeFileSync(join(folder, SIDECAR), 'not a zip');
        writeFileSync(join(folder, 'Chapter 9.cbz.spanish.translation'), 'x');
        await expect(store.list([chapter, { id: 2, path: '/nowhere/Chapter 2.cbz' }])).resolves.toEqual([]);
        await expect(store.open(chapter)).resolves.toEqual({ complete: false, pages: [] });
    });

    it('reads a file again once it changed', async () => {
        const { store, chapter } = setup();
        await translated(store, chapter, [page(0)]);
        expect((await store.list([chapter]))[0]?.pages).toEqual([{ index: 0, savedAt: 100 }]);
        await store.open(chapter);
        await store.savePage(chapter, page(0, { savedAt: 900 }), OVERLAY);
        await store.close(chapter);
        expect((await store.list([chapter]))[0]?.pages).toEqual([{ index: 0, savedAt: 900 }]);
    });
});

describe('MangaTranslationStore removing', () => {
    it('deletes every language of the chapter, beside it and in the data of the app, and nothing else', async () => {
        const { store, workRoot, folder, chapter } = setup();
        const other: TranslatedChapter = { ...chapter, id: 2, path: join(folder, 'Chapter 10.cbz') };
        await translated(store, chapter);
        await translated(store, other);
        await store.savePage({ ...chapter, language: 'French' }, page(0), OVERLAY);
        store.remove(1, chapter.path);
        expect(readdirSync(folder).sort()).toEqual(['Chapter 1.cbz', 'Chapter 10.cbz.portuguese-brazil.translation']);
        expect(existsSync(join(workRoot, '1'))).toBe(false);
    });

    it('deletes only what is in the data of the app when the chapter has no file', async () => {
        const { store, workRoot, chapter } = setup();
        await store.savePage(chapter, page(0), OVERLAY);
        store.remove(1, null);
        expect(readdirSync(workRoot)).toEqual([]);
    });
});

describe('MangaTranslationStore giving a translation back to a chapter that was renamed', () => {
    const hashes = vi.fn((chapter: { path: string }, index: number) => {
        return Promise.resolve(chapter.path.endsWith('Renamed.cbz') ? `hash-${String(index)}` : 'credits');
    });

    async function renamed() {
        const context = setup();
        await translated(context.store, context.chapter);
        const path = join(context.folder, 'Renamed.cbz');
        renameSync(context.chapter.path, path);
        return { ...context, chapter: { ...context.chapter, path } };
    }

    it('finds it by its pages and renames the translation with it', async () => {
        const { store, folder, chapter } = await renamed();
        const other = { id: 5, path: join(folder, 'Chapter 2.cbz') };
        writeFileSync(other.path, 'other');
        await expect(store.relink([other, chapter], hashes)).resolves.toBe(1);
        expect(readdirSync(folder).sort()).toEqual(['Chapter 2.cbz', 'Renamed.cbz', 'Renamed.cbz.portuguese-brazil.translation']);
        expect(await store.list([chapter])).toHaveLength(1);
    });

    it('asks for every page to be the same, not only the first', async () => {
        const { store, folder, chapter } = await renamed();
        const onlyFirst = (_chapter: unknown, index: number): Promise<string | null> => {
            return Promise.resolve(index === 0 ? 'hash-0' : null);
        };
        await expect(store.relink([chapter], onlyFirst)).resolves.toBe(0);
        expect(readdirSync(folder)).toContain(SIDECAR);
    });

    it('never takes the place of a translation the chapter already has, and leaves alone the ones that have their chapter', async () => {
        const { store, folder, chapter } = await renamed();
        await translated(store, chapter);
        const own = readFileSync(join(folder, 'Renamed.cbz.portuguese-brazil.translation'));
        await expect(store.relink([chapter], hashes)).resolves.toBe(0);
        expect(readFileSync(join(folder, 'Renamed.cbz.portuguese-brazil.translation'))).toEqual(own);
        expect(readdirSync(folder)).toContain(SIDECAR);
    });

    it('does not guess with a translation that has no page or cannot be read', async () => {
        const { store, folder, chapter } = await renamed();
        writeFileSync(join(folder, SIDECAR), 'broken');
        await expect(store.relink([chapter], hashes)).resolves.toBe(0);
    });
});
