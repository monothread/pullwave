import type { LlmUserContent } from '@shared/llm';
import type { MangaChapterTranslation, MangaTranslationJob } from '@shared/mangaTranslation';
import type { LlmAccess } from '@main/services/llmAccess';
import { MangaTranslations } from '@main/services/manga/mangaTranslations';
import type { MangaTranslationStore } from '@main/services/manga/mangaTranslationStore';

const TRANSLATION: MangaChapterTranslation = { chapterId: 1, language: 'Spanish', pages: [], complete: true };
const JOB: MangaTranslationJob = { chapterId: 2, language: 'Spanish', status: 'queued', pagesDone: 0, pageCount: 0, kept: 0, download: null, reason: null };
const CHAPTERS = [{ id: 1, path: '/m/1.cbz' }];

interface SetupOptions {
    files?: Record<number, string>;
    running?: number[];
    present?: boolean;
    offline?: number[];
    access?: LlmAccess<LlmUserContent>;
}

function setup({ files = { 1: '/m/1.cbz', 4: '/m/4.cbz' }, running = [], present = true, offline = [], access = { ok: true, ask: vi.fn() } }: SetupOptions = {}) {
    const queue = {
        list: vi.fn(() => {
            return [JOB];
        }),
        has: vi.fn((chapterId: number) => {
            return running.includes(chapterId);
        }),
        start: vi.fn(),
        cancel: vi.fn()
    };
    const store = {
        list: vi.fn(() => {
            return Promise.resolve([TRANSLATION]);
        }),
        remove: vi.fn(),
        removeWork: vi.fn(),
        unfinished: vi.fn<MangaTranslationStore['unfinished']>(() => {
            return [
                { chapterId: 1, language: 'Spanish' },
                { chapterId: 2, language: 'Spanish' },
                { chapterId: 4, language: 'French' }
            ];
        }),
        close: vi.fn<MangaTranslationStore['close']>(() => {
            return Promise.resolve();
        }),
        relink: vi.fn(() => {
            return Promise.resolve(3);
        })
    };
    const hashOf = vi.fn();
    const translations = new MangaTranslations({
        queue,
        store,
        llm: () => {
            return access;
        },
        chapters: () => {
            return CHAPTERS;
        },
        fileOf: (chapterId) => {
            return files[chapterId] ?? null;
        },
        isKnown: (chapterId) => {
            return chapterId !== 2;
        },
        isOffline: (chapterId) => {
            return offline.includes(chapterId);
        },
        pathExists: () => {
            return present;
        },
        hashOf,
        language: () => {
            return 'Spanish';
        }
    });
    return { translations, queue, store, hashOf };
}

describe('MangaTranslations', () => {
    it('lists the translations of the chapters that are on the disk, and what is being translated', async () => {
        const { translations, store } = setup();
        await expect(translations.list()).resolves.toEqual([TRANSLATION]);
        expect(store.list).toHaveBeenCalledWith(CHAPTERS);
        expect(translations.jobs()).toEqual([JOB]);
    });

    it('knows whether one of some chapters is being translated', () => {
        const { translations } = setup({ running: [4] });
        expect(translations.isTranslating([1, 4])).toBe(true);
        expect(translations.isTranslating([1])).toBe(false);
        expect(translations.isTranslating([])).toBe(false);
    });

    it('starts a chapter in the language of the settings', () => {
        const { translations, queue } = setup();
        expect(translations.start(4, false)).toEqual({ ok: true });
        expect(queue.start).toHaveBeenCalledWith({ chapterId: 4, language: 'Spanish', again: false });
        translations.start(4, true);
        expect(queue.start).toHaveBeenLastCalledWith({ chapterId: 4, language: 'Spanish', again: true });
        translations.start(4, false, 'French');
        expect(queue.start).toHaveBeenLastCalledWith({ chapterId: 4, language: 'French', again: false });
    });

    it('does not start a chapter without a file, one that is already going, or without a model', () => {
        const noFile = setup({ files: {} });
        expect(noFile.translations.start(4, false)).toEqual({ ok: false, reason: 'missing' });
        const going = setup({ running: [4] });
        expect(going.translations.start(4, false)).toEqual({ ok: false, reason: 'busy' });
        const noModel = setup({ access: { ok: false, reason: 'no-model' } });
        expect(noModel.translations.start(4, false)).toEqual({ ok: false, reason: 'no-model' });
        [noFile, going, noModel].forEach(({ queue }) => {
            expect(queue.start).not.toHaveBeenCalled();
        });
    });

    it('cancels a chapter and keeps its pages', () => {
        const { translations, queue, store } = setup();
        translations.cancel(4);
        expect(queue.cancel).toHaveBeenCalledWith(4);
        expect(store.remove).not.toHaveBeenCalled();
    });

    it('stops and deletes the chapters it has to forget, with the files beside them', () => {
        const { translations, queue, store } = setup();
        translations.forget([4, 5]);
        expect(queue.cancel.mock.calls).toEqual([[4], [5]]);
        expect(store.remove.mock.calls).toEqual([
            [4, '/m/4.cbz'],
            [5, null]
        ]);
    });

    it('puts beside their chapters what was left in the data of the app, and deletes what belongs to no chapter', async () => {
        const { translations, store } = setup();
        await translations.storeUnfinished();
        expect(store.close.mock.calls).toEqual([[{ id: 1, path: '/m/1.cbz', language: 'Spanish' }], [{ id: 4, path: '/m/4.cbz', language: 'French' }]]);
        expect(store.remove.mock.calls).toEqual([[2, null]]);
    });

    it('keeps in the data of the app what cannot be put beside its chapter: a disk taken out, a chapter being translated, an error', async () => {
        const unplugged = setup({ present: false });
        await unplugged.translations.storeUnfinished();
        expect(unplugged.store.close).not.toHaveBeenCalled();
        expect(unplugged.store.remove.mock.calls).toEqual([[2, null]]);
        const going = setup({ running: [1] });
        await going.translations.storeUnfinished();
        expect(going.store.close.mock.calls).toEqual([[{ id: 4, path: '/m/4.cbz', language: 'French' }]]);
        const failing = setup();
        failing.store.close.mockRejectedValueOnce(new Error('EROFS'));
        await expect(failing.translations.storeUnfinished()).resolves.toBeUndefined();
        expect(failing.store.close).toHaveBeenCalledTimes(2);
    });

    it('keeps work drafts when forgetting only work data without touching translation files', () => {
        const { translations, queue, store } = setup();
        translations.forgetWork([4, 5]);
        expect(queue.cancel.mock.calls).toEqual([[4], [5]]);
        expect(store.removeWork.mock.calls).toEqual([[4], [5]]);
        expect(store.remove).not.toHaveBeenCalled();
    });

    it('preserves unfinished translation drafts when a chapter volume is offline', async () => {
        const { translations, store } = setup({ files: {}, offline: [1, 4] });
        await translations.storeUnfinished();
        expect(store.close).not.toHaveBeenCalled();
        expect(store.remove.mock.calls).toEqual([[2, null]]);
    });

    it('gives back to renamed chapters their translations', async () => {
        const { translations, store, hashOf } = setup();
        await expect(translations.relink()).resolves.toBe(3);
        expect(store.relink).toHaveBeenCalledWith(CHAPTERS, hashOf);
    });
});
