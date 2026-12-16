import type { PageAnalysis, PageRegion } from '@shared/mangaStudio';
import type { LlmCompletionResult } from '@shared/llm';
import { MangaTranslationStore } from '@main/services/manga/mangaTranslationStore';
import { MangaTranslationWork } from '@main/services/manga/mangaTranslationWork';
import { MangaTranslator } from '@main/services/manga/mangaTranslator';
import { join } from 'node:path';
import { cleanTempDirs, makeTempDir } from '../../../helpers/tempDir';

const BOX = { left: 0, top: 0, right: 10, bottom: 10 };
const REGION: PageRegion = { text: BOX, bounds: BOX, inBubble: true, overArt: false };

afterEach(cleanTempDirs);

function translatorWith(answerFor: (page: string, closeUps: number) => LlmCompletionResult, closeUps: number) {
    const root = makeTempDir();
    const path = join(root, 'Chapter 1.cbz');
    const store = new MangaTranslationStore(new MangaTranslationWork(join(root, 'work')));
    const translator = new MangaTranslator({
        sourceOf: () => {
            return { path, pageCount: null, manga: { title: 'T', description: null, genres: [] } };
        },
        localPages: {
            count: () => {
                return Promise.resolve(5);
            },
            missing: () => {
                return Promise.resolve([]);
            },
            read: (_path, index) => {
                return Promise.resolve(Buffer.from(`page-${String(index)}`));
            }
        },
        store,
        studio: {
            analyze: (image): Promise<PageAnalysis> => {
                return Promise.resolve({ regions: Array.from({ length: closeUps }, () => {
                    return REGION;
                }), page: image, crops: Array.from({ length: closeUps }, () => {
                    return Buffer.from('c');
                }) });
            },
            letter: () => {
                return Promise.resolve({ overlay: Uint8Array.from([1]), kept: 0 });
            },
            close: () => {
                return undefined;
            }
        },
        llm: () => {
            return {
                ok: true,
                ask: (_system, user) => {
                    const pictures = (typeof user === 'string' ? [] : user).flatMap((part) => {
                        return part.type === 'image' ? [Buffer.from(part.base64, 'base64').toString('utf-8')] : [];
                    });
                    return Promise.resolve(answerFor(pictures[0] ?? '', pictures.length - 1));
                }
            };
        },
        overArt: () => {
            return false;
        },
        onPageSaved: () => {
            return undefined;
        }
    });
    const run = () => {
        return translator.translate({ chapterId: 1, language: 'Spanish', again: false }, vi.fn(), new AbortController().signal);
    };
    const pages = async () => {
        return (await store.list([{ id: 1, path }])).flatMap((translation) => {
            return translation.pages.map((page) => {
                return page.index;
            });
        });
    };
    return { run, pages, path };
}

function linesOf(count: number): LlmCompletionResult {
    return { ok: true, text: JSON.stringify(Array.from({ length: count }, () => {
        return { source: 's', text: 't' };
    })) };
}

describe('a page the model does not translate', () => {
    it('reaches the pages after one the model always refuses', async () => {
        const { run, pages } = translatorWith((page, count) => {
            return page === 'page-1' ? { ok: false, error: { code: 'BAD_RESPONSE', raw: 'The answer has no text: {"promptFeedback":{"blockReason":"PROHIBITED_CONTENT"}}' } } : linesOf(count);
        }, 2);
        await run();
        await run();
        await run();
        expect(await pages()).toEqual([0, 2, 3, 4]);
    });

    it('gets through a page where the model miscounts only when there are many close-ups, as the subtitles do', async () => {
        const { run, pages } = translatorWith((_page, count) => {
            return linesOf(count > 10 ? count - 1 : count);
        }, 12);
        await expect(run()).resolves.toEqual({ ok: true });
        expect(await pages()).toEqual([0, 1, 2, 3, 4]);
    });

    it('is told at the end, leaves the chapter incomplete, and is the only one asked for again', async () => {
        const asked: string[] = [];
        const answers = { isRefused: true };
        const { run, pages } = translatorWith((page, count) => {
            asked.push(page);
            return page === 'page-1' && answers.isRefused ? { ok: false, error: { code: 'BAD_RESPONSE', raw: 'PROHIBITED_CONTENT' } } : linesOf(count);
        }, 1);
        await expect(run()).resolves.toEqual({ ok: false, reason: 'failed', error: { code: 'BAD_RESPONSE', raw: 'PROHIBITED_CONTENT' } });
        expect(asked).toEqual(['page-0', 'page-1', 'page-2', 'page-3', 'page-4']);
        asked.length = 0;
        answers.isRefused = false;
        await expect(run()).resolves.toEqual({ ok: true });
        expect(asked).toEqual(['page-1']);
        expect(await pages()).toEqual([0, 1, 2, 3, 4]);
    });

    it('stops after three refused in a row, as the next ones would be too', async () => {
        const asked: string[] = [];
        const { run } = translatorWith((page) => {
            asked.push(page);
            return { ok: false, error: { code: 'BAD_RESPONSE', raw: 'PROHIBITED_CONTENT' } };
        }, 1);
        await expect(run()).resolves.toMatchObject({ ok: false, reason: 'failed' });
        expect(asked).toEqual(['page-0', 'page-1', 'page-2']);
    });

    it('is not asked for in halves when the model refuses instead of miscounting', async () => {
        const asked: number[] = [];
        const { run } = translatorWith((_page, count) => {
            asked.push(count);
            return { ok: true, text: 'I cannot help with that.' };
        }, 8);
        await run();
        expect(new Set(asked)).toEqual(new Set([8]));
    });
});
