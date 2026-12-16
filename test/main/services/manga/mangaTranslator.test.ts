import { createHash } from 'node:crypto';
import type { TranslationLanguage } from '@shared/anime';
import type { LlmCompletionResult, LlmUserContent } from '@shared/llm';
import type { MangaChapterTranslation } from '@shared/mangaTranslation';
import type { LetteredPage, PageAnalysis, PageRegion } from '@shared/mangaStudio';
import type { LlmAccess } from '@main/services/llmAccess';
import { ModelUnavailableError } from '@main/services/manga/mangaModels';
import { mangaSystemPrompt, pageContent, type PageTranslatorDependencies } from '@main/services/manga/mangaPageTranslator';
import type { MangaStudio } from '@main/services/manga/mangaStudio';
import type { TranslatedPage, TranslationManifest } from '@main/services/manga/mangaTranslationManifest';
import type { MangaTranslationStore } from '@main/services/manga/mangaTranslationStore';
import { MangaTranslator, type ChapterSource } from '@main/services/manga/mangaTranslator';
import { defer, type Deferred } from '../../../helpers/defer';

const LANGUAGE: TranslationLanguage = 'Portuguese (Brazil)';
const BOX = { left: 0, top: 0, right: 10, bottom: 10 };
const REGION: PageRegion = { text: BOX, bounds: BOX, inBubble: true, overArt: false };
const ANALYSIS: PageAnalysis = { regions: [REGION, REGION], page: Buffer.from('page'), crops: [Buffer.from('a'), Buffer.from('b')] };
const NO_TEXT: PageAnalysis = { regions: [], page: new Uint8Array(), crops: [] };
const OVERLAY = Uint8Array.from([9]);
const SOURCE: ChapterSource = { path: '/m/Chapter 1.cbz', pageCount: null, manga: { title: 'One Piece', description: 'Pirates', genres: ['Action'] } };
const ANSWER: LlmCompletionResult = { ok: true, text: '[{"source":"行くぞ","text":"Vamos!"},{"source":"ドン","text":""}]' };
const CHAPTER = { id: 3, path: '/m/Chapter 1.cbz', language: LANGUAGE };
const PARTLY: MangaChapterTranslation = { chapterId: 3, language: LANGUAGE, complete: false, pages: [] };
const COMPLETE: MangaChapterTranslation = { ...PARTLY, complete: true };
const LINE = { source: '行くぞ', text: 'Vamos!' };

function hash(text: string): string {
    return createHash('sha256').update(text).digest('hex');
}

interface SetupOptions {
    source?: ChapterSource | null;
    pages?: number;
    missing?: number[];
    manifest?: TranslationManifest;
    analysis?: PageAnalysis;
    lettered?: LetteredPage;
    answer?: LlmCompletionResult;
    access?: LlmAccess<LlmUserContent>;
    overArt?: boolean;
}

function setup({ source = SOURCE, pages = 2, missing = [], manifest = { complete: false, pages: [] }, analysis = ANALYSIS, lettered = { overlay: OVERLAY, kept: 0 }, answer = ANSWER, access, overArt = false }: SetupOptions = {}) {
    const ask = vi.fn<PageTranslatorDependencies['ask']>(() => {
        return Promise.resolve(answer);
    });
    const localPages = {
        count: vi.fn(() => {
            return Promise.resolve(pages);
        }),
        missing: vi.fn(() => {
            return Promise.resolve(missing);
        }),
        read: vi.fn((_path: string, index: number) => {
            return Promise.resolve(Buffer.from(`image-${String(index)}`));
        })
    };
    const store = {
        open: vi.fn<MangaTranslationStore['open']>(() => {
            return Promise.resolve(manifest);
        }),
        openAgain: vi.fn<MangaTranslationStore['openAgain']>(() => {
            return Promise.resolve({
                complete: false,
                pages: manifest.pages.map((page) => {
                    return { ...page, hash: '' };
                })
            });
        }),
        savePage: vi.fn<MangaTranslationStore['savePage']>(() => {
            return Promise.resolve(PARTLY);
        }),
        complete: vi.fn<MangaTranslationStore['complete']>(() => {
            return Promise.resolve(COMPLETE);
        }),
        close: vi.fn<MangaTranslationStore['close']>(() => {
            return Promise.resolve();
        })
    };
    const studio = {
        analyze: vi.fn<MangaStudio['analyze']>(() => {
            return Promise.resolve(analysis);
        }),
        letter: vi.fn<MangaStudio['letter']>(() => {
            return Promise.resolve(lettered);
        }),
        close: vi.fn()
    };
    const sourceOf = vi.fn((): ChapterSource | null => {
        return source;
    });
    const onPageSaved = vi.fn();
    const onProgress = vi.fn();
    const controller = new AbortController();
    const translator = new MangaTranslator({
        sourceOf,
        localPages,
        store,
        studio,
        llm: () => {
            return access ?? { ok: true, ask };
        },
        overArt: () => {
            return overArt;
        },
        onPageSaved,
        now: () => {
            return 500;
        }
    });
    const run = (again = false) => {
        return translator.translate({ chapterId: 3, language: LANGUAGE, again }, onProgress, controller.signal);
    };
    return { run, sourceOf, ask, localPages, store, studio, onPageSaved, onProgress, controller };
}

describe('MangaTranslator', () => {
    it('reads, translates, letters and saves each page, and completes the chapter', async () => {
        const context = setup();
        await expect(context.run()).resolves.toEqual({ ok: true });
        expect(context.localPages.read.mock.calls).toEqual([
            ['/m/Chapter 1.cbz', 0],
            ['/m/Chapter 1.cbz', 1]
        ]);
        expect(context.studio.analyze.mock.calls).toEqual([
            [Buffer.from('image-0'), false],
            [Buffer.from('image-1'), false]
        ]);
        expect(context.studio.letter).toHaveBeenNthCalledWith(1, Buffer.from('image-0'), [{ region: REGION, ...LINE }]);
        expect(context.store.savePage.mock.calls).toEqual([
            [CHAPTER, { index: 0, hash: hash('image-0'), hasOverlay: true, kept: 0, savedAt: 500, lines: [LINE] }, OVERLAY],
            [CHAPTER, { index: 1, hash: hash('image-1'), hasOverlay: true, kept: 0, savedAt: 500, lines: [LINE] }, OVERLAY]
        ]);
        expect(context.store.open).toHaveBeenCalledWith(CHAPTER);
        expect(context.store.complete).toHaveBeenCalledWith(CHAPTER);
        expect(context.store.close).toHaveBeenCalledTimes(1);
        expect(context.store.close).toHaveBeenCalledWith(CHAPTER);
        expect(context.onPageSaved.mock.calls).toEqual([[PARTLY], [PARTLY], [COMPLETE]]);
        expect(context.onProgress.mock.calls).toEqual([
            [0, 2, { kept: 0 }],
            [1, 2, { kept: 0 }],
            [2, 2, { kept: 0 }]
        ]);
    });

    it('gives the model the series and the lines of the pages before', async () => {
        const context = setup();
        await context.run();
        const request = { analysis: ANALYSIS, language: LANGUAGE, series: SOURCE.manga };
        expect(context.ask).toHaveBeenNthCalledWith(1, mangaSystemPrompt(LANGUAGE), pageContent({ ...request, previousLines: [] }), expect.any(AbortSignal));
        expect(context.ask).toHaveBeenNthCalledWith(2, mangaSystemPrompt(LANGUAGE), pageContent({ ...request, previousLines: [LINE] }), expect.any(AbortSignal));
    });

    it('asks nothing for a page without text, and saves that it was seen', async () => {
        const context = setup({ pages: 1, analysis: NO_TEXT });
        await expect(context.run()).resolves.toEqual({ ok: true });
        expect(context.ask).not.toHaveBeenCalled();
        expect(context.studio.letter).not.toHaveBeenCalled();
        expect(context.store.savePage).toHaveBeenCalledWith(CHAPTER, { index: 0, hash: hash('image-0'), hasOverlay: false, kept: 0, savedAt: 500, lines: [] }, null);
    });

    it('letters nothing when every text should stay as it is', async () => {
        const context = setup({ pages: 1, answer: { ok: true, text: '[{"source":"ドン","text":""},{"source":"バン","text":""}]' } });
        await expect(context.run()).resolves.toEqual({ ok: true });
        expect(context.studio.letter).not.toHaveBeenCalled();
        expect(context.store.savePage.mock.calls[0]?.[1].lines).toEqual([]);
    });

    it('counts the balloons that kept the original text', async () => {
        const context = setup({ lettered: { overlay: null, kept: 2 } });
        await context.run();
        expect(context.onProgress).toHaveBeenLastCalledWith(2, 2, { kept: 4 });
        expect(context.store.savePage.mock.calls[0]?.[1]).toEqual({ index: 0, hash: hash('image-0'), hasOverlay: false, kept: 2, savedAt: 500, lines: [LINE] });
    });

    it('does not pay again for a page it already translated, unless the picture changed', async () => {
        const done: TranslatedPage = { index: 0, hash: hash('image-0'), hasOverlay: true, kept: 1, savedAt: 1, lines: [{ source: 'はい', text: 'Sim' }] };
        const context = setup({ manifest: { complete: false, pages: [done, { ...done, index: 1, hash: 'old' }] } });
        await expect(context.run()).resolves.toEqual({ ok: true });
        expect(context.ask).toHaveBeenCalledTimes(1);
        expect(context.ask).toHaveBeenCalledWith(
            mangaSystemPrompt(LANGUAGE),
            pageContent({ analysis: ANALYSIS, language: LANGUAGE, series: SOURCE.manga, previousLines: done.lines }),
            expect.any(AbortSignal)
        );
        expect(context.store.savePage).toHaveBeenCalledTimes(1);
        expect(context.store.savePage.mock.calls[0]?.[1].index).toBe(1);
        expect(context.onProgress).toHaveBeenLastCalledWith(2, 2, { kept: 1 });
    });

    it('asks for every page again when told to, even the ones that are done', async () => {
        const done: TranslatedPage = { index: 0, hash: hash('image-0'), hasOverlay: true, kept: 0, savedAt: 1, lines: [] };
        const context = setup({ manifest: { complete: true, pages: [done, { ...done, index: 1, hash: hash('image-1') }] } });
        await expect(context.run(true)).resolves.toEqual({ ok: true });
        expect(context.store.openAgain).toHaveBeenCalledWith(CHAPTER);
        expect(context.store.open).not.toHaveBeenCalled();
        expect(context.ask).toHaveBeenCalledTimes(2);
        expect(context.store.savePage).toHaveBeenCalledTimes(2);
    });

    it('looks for the text over the drawing only when the settings say so, and names the model that could not be downloaded', async () => {
        const context = setup({ pages: 1, overArt: true });
        context.studio.letter.mockRejectedValue(new ModelUnavailableError('restorer', 'offline'));
        await expect(context.run()).resolves.toEqual({ ok: false, reason: 'restorer' });
        expect(context.studio.analyze).toHaveBeenCalledWith(Buffer.from('image-0'), true);
    });

    it('skips the pages that were not downloaded, and leaves the chapter incomplete', async () => {
        const context = setup({ source: { ...SOURCE, pageCount: 3 }, pages: 2, missing: [1] });
        await expect(context.run()).resolves.toEqual({ ok: true });
        expect(context.localPages.missing).toHaveBeenCalledWith('/m/Chapter 1.cbz', 3);
        expect(
            context.localPages.read.mock.calls.map(([, index]) => {
                return index;
            })
        ).toEqual([0, 2]);
        expect(context.store.complete).not.toHaveBeenCalled();
    });

    it('says when the chapter has no file or the model is not set up', async () => {
        await expect(setup({ source: null }).run()).resolves.toEqual({ ok: false, reason: 'missing' });
        await expect(setup({ access: { ok: false, reason: 'no-token' } }).run()).resolves.toEqual({ ok: false, reason: 'no-token' });
    });

    it('stops with the error of the model, keeping the pages before', async () => {
        const context = setup();
        context.ask.mockResolvedValueOnce(ANSWER).mockResolvedValueOnce({ ok: false, error: { code: 'QUOTA_EXCEEDED', raw: 'no credit' } });
        await expect(context.run()).resolves.toEqual({ ok: false, reason: 'failed', error: { code: 'QUOTA_EXCEEDED', raw: 'no credit' } });
        expect(context.store.savePage).toHaveBeenCalledTimes(1);
        expect(context.store.complete).not.toHaveBeenCalled();
    });

    it('names what failed: the files, the detector, the editor or the disk', async () => {
        const noCount = setup();
        noCount.localPages.count.mockRejectedValue(new Error('bad zip'));
        await expect(noCount.run()).resolves.toEqual({ ok: false, reason: 'unreadable' });
        const noPage = setup();
        noPage.localPages.read.mockRejectedValue(new Error('bad entry'));
        await expect(noPage.run()).resolves.toEqual({ ok: false, reason: 'unreadable' });
        const noDetector = setup();
        noDetector.studio.analyze.mockRejectedValue(new ModelUnavailableError('detector', 'offline'));
        await expect(noDetector.run()).resolves.toEqual({ ok: false, reason: 'detector' });
        const noStudio = setup();
        noStudio.studio.letter.mockRejectedValue(new Error('crashed'));
        await expect(noStudio.run()).resolves.toEqual({ ok: false, reason: 'studio' });
        const noDisk = setup();
        noDisk.store.savePage.mockRejectedValue(new Error('ENOSPC'));
        await expect(noDisk.run()).resolves.toEqual({ ok: false, reason: 'disk' });
        const noOpen = setup();
        noOpen.store.open.mockRejectedValue(new Error('EACCES'));
        await expect(noOpen.run()).resolves.toEqual({ ok: false, reason: 'disk' });
    });

    it('stores beside the chapter what was done, also after a failure or a cancellation, without hiding why it stopped', async () => {
        const failed = setup({ answer: { ok: false, error: { code: 'INVALID_TOKEN', raw: 'no' } } });
        await expect(failed.run()).resolves.toEqual({ ok: false, reason: 'failed', error: { code: 'INVALID_TOKEN', raw: 'no' } });
        expect(failed.store.close).toHaveBeenCalledWith(CHAPTER);
        const cancelled = setup();
        cancelled.controller.abort();
        await expect(cancelled.run()).resolves.toEqual({ ok: false, reason: 'cancelled' });
        expect(cancelled.store.close).toHaveBeenCalledWith(CHAPTER);
    });

    it('says the disk failed when the translation could not be stored beside the chapter', async () => {
        const refused = setup();
        refused.store.close.mockRejectedValue(new Error('EROFS'));
        await expect(refused.run()).resolves.toEqual({ ok: false, reason: 'disk' });
        const gone = setup();
        gone.sourceOf.mockReturnValueOnce(SOURCE).mockReturnValue(null);
        await expect(gone.run()).resolves.toEqual({ ok: false, reason: 'disk' });
        expect(gone.store.close).not.toHaveBeenCalled();
    });

    it('stores it beside the chapter where the chapter is at the end', async () => {
        const context = setup();
        context.sourceOf.mockReturnValueOnce(SOURCE).mockReturnValue({ ...SOURCE, path: '/new/Chapter 1.cbz' });
        await context.run();
        expect(context.store.close).toHaveBeenCalledWith({ ...CHAPTER, path: '/new/Chapter 1.cbz' });
    });

    it('saves nothing more once it is cancelled, whatever was going on', async () => {
        const context = setup();
        context.studio.letter.mockImplementation(() => {
            context.controller.abort();
            return Promise.resolve({ overlay: OVERLAY, kept: 0 });
        });
        await expect(context.run()).resolves.toEqual({ ok: false, reason: 'cancelled' });
        expect(context.store.savePage).not.toHaveBeenCalled();
        const failing = setup();
        failing.studio.analyze.mockImplementation(() => {
            failing.controller.abort();
            return Promise.reject(new Error('closed'));
        });
        await expect(failing.run()).resolves.toEqual({ ok: false, reason: 'cancelled' });
    });

    it('does not hide an error of its own', async () => {
        const context = setup();
        context.store.complete.mockImplementation(() => {
            throw new Error('bug');
        });
        await expect(context.run()).rejects.toThrow('bug');
    });

    describe('while the model answers', () => {
        type Answer = Deferred<LlmCompletionResult>;

        function setupSlow(pages: number) {
            const context = setup({ pages });
            const events: string[] = [];
            const answers: Answer[] = [];
            const letterings: Array<Deferred<LetteredPage>> = [];
            context.studio.analyze.mockImplementation((image) => {
                events.push(`analyze ${Buffer.from(image).toString()}`);
                return Promise.resolve(ANALYSIS);
            });
            context.studio.letter.mockImplementation((image) => {
                events.push(`letter ${Buffer.from(image).toString()}`);
                const lettering = defer<LetteredPage>();
                letterings.push(lettering);
                return lettering.promise;
            });
            context.ask.mockImplementation(() => {
                events.push(`ask ${String(answers.length)}`);
                const answer = defer<LlmCompletionResult>();
                answers.push(answer);
                return answer.promise;
            });
            const until = async (expected: string[]): Promise<void> => {
                await vi.waitFor(() => {
                    expect(events).toEqual(expected);
                });
                await new Promise((resolve) => {
                    setTimeout(resolve, 5);
                });
                expect(events).toEqual(expected);
            };
            const answer = (index: number, result: LlmCompletionResult = ANSWER): void => {
                (answers[index] as Answer).resolve(result);
            };
            const finishLettering = (index: number): void => {
                letterings[index]?.resolve({ overlay: OVERLAY, kept: 1 });
            };
            return { ...context, until, answer, finishLettering, letterings };
        }

        const ONE_ASKED = ['analyze image-0', 'ask 0', 'analyze image-1'];
        const TWO_ASKED = [...ONE_ASKED, 'letter image-0', 'ask 1'];

        it('letters the page before and gets the next one ready, with one question and one local job at a time', async () => {
            const { run, until, answer, finishLettering, onProgress } = setupSlow(3);
            const outcome = run();
            await until(ONE_ASKED);
            answer(0);
            await until(TWO_ASKED);
            finishLettering(0);
            await until([...TWO_ASKED, 'analyze image-2']);
            expect(onProgress).toHaveBeenLastCalledWith(1, 3, { kept: 1 });
            answer(1);
            await until([...TWO_ASKED, 'analyze image-2', 'letter image-1', 'ask 2']);
            answer(2);
            finishLettering(1);
            await until([...TWO_ASKED, 'analyze image-2', 'letter image-1', 'ask 2', 'letter image-2']);
            expect(onProgress).toHaveBeenLastCalledWith(2, 3, { kept: 2 });
            finishLettering(2);
            await expect(outcome).resolves.toEqual({ ok: true });
            expect(onProgress).toHaveBeenLastCalledWith(3, 3, { kept: 3 });
        });

        it('does not get more than one page ahead of the lettering', async () => {
            const { run, until, answer, finishLettering, controller } = setupSlow(4);
            const outcome = run();
            await until(ONE_ASKED);
            answer(0);
            await until(TWO_ASKED);
            answer(1);
            await until(TWO_ASKED);
            controller.abort();
            finishLettering(0);
            await expect(outcome).resolves.toEqual({ ok: false, reason: 'cancelled' });
        });

        it('tells the model the lines of the page before, even while that page is still being lettered', async () => {
            const { run, until, answer, finishLettering, ask, controller } = setupSlow(2);
            const outcome = run();
            await until(ONE_ASKED);
            answer(0);
            await until(TWO_ASKED);
            expect(ask.mock.calls[1]?.[1]).toEqual(pageContent({ analysis: ANALYSIS, language: LANGUAGE, series: SOURCE.manga, previousLines: [LINE] }));
            controller.abort();
            finishLettering(0);
            answer(1);
            await outcome;
        });

        it('saves the page being lettered when the model refuses the next one', async () => {
            const { run, until, answer, finishLettering, store } = setupSlow(3);
            const settled = vi.fn();
            const outcome = run().finally(settled);
            await until(ONE_ASKED);
            answer(0);
            await until(TWO_ASKED);
            answer(1, { ok: false, error: { code: 'QUOTA_EXCEEDED', raw: 'no credit' } });
            await until(TWO_ASKED);
            expect(settled).not.toHaveBeenCalled();
            finishLettering(0);
            await expect(outcome).resolves.toEqual({ ok: false, reason: 'failed', error: { code: 'QUOTA_EXCEEDED', raw: 'no credit' } });
            expect(
                store.savePage.mock.calls.map(([, page]) => {
                    return page.index;
                })
            ).toEqual([0]);
            expect(store.savePage.mock.invocationCallOrder[0]).toBeLessThan(store.close.mock.invocationCallOrder[0] as number);
        });

        it('keeps the page that was asked for when the next one cannot be read', async () => {
            const { run, until, answer, finishLettering, localPages, store } = setupSlow(2);
            localPages.read.mockResolvedValueOnce(Buffer.from('image-0')).mockRejectedValueOnce(new Error('bad entry'));
            const outcome = run();
            await until(['analyze image-0', 'ask 0']);
            answer(0);
            await until(['analyze image-0', 'ask 0', 'letter image-0']);
            finishLettering(0);
            await expect(outcome).resolves.toEqual({ ok: false, reason: 'unreadable' });
            expect(store.savePage).toHaveBeenCalledTimes(1);
        });

        it('drops the question in course when the lettering fails, and says why', async () => {
            const { run, until, answer, letterings, ask, store } = setupSlow(3);
            const outcome = run();
            await until(ONE_ASKED);
            answer(0);
            await until(TWO_ASKED);
            const signal = ask.mock.calls[1]?.[2] as AbortSignal;
            expect(signal.aborted).toBe(false);
            letterings[0]?.reject(new Error('crashed'));
            await vi.waitFor(() => {
                expect(signal.aborted).toBe(true);
            });
            answer(1, { ok: false, error: { code: 'CANCELLED', raw: 'cancelled' } });
            await expect(outcome).resolves.toEqual({ ok: false, reason: 'studio' });
            expect(store.savePage).not.toHaveBeenCalled();
            expect(store.complete).not.toHaveBeenCalled();
        });

        it('passes the cancellation on to the question in course', async () => {
            const { run, until, answer, ask, controller } = setupSlow(1);
            const outcome = run();
            await until(['analyze image-0', 'ask 0']);
            const signal = ask.mock.calls[0]?.[2] as AbortSignal;
            expect(signal.aborted).toBe(false);
            controller.abort();
            expect(signal.aborted).toBe(true);
            answer(0, { ok: false, error: { code: 'CANCELLED', raw: 'cancelled' } });
            await expect(outcome).resolves.toEqual({ ok: false, reason: 'cancelled' });
        });
    });
});
