import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_SETTINGS } from '@shared/constants';
import type { LlmCompletionResult, LlmUserContent } from '@shared/llm';
import type { PageAnalysis, PageRegion } from '@shared/mangaStudio';
import { chooseSubtitleProvider } from '@shared/providerSetups';
import { MangaTranslationStore } from '@main/services/manga/mangaTranslationStore';
import { MangaTranslationWork } from '@main/services/manga/mangaTranslationWork';
import { MangaTranslator } from '@main/services/manga/mangaTranslator';
import { translatePage } from '@main/services/manga/mangaPageTranslator';
import { closeMangaRuntimes, openMangaRuntime } from '../../../helpers/mangaRuntimes';
import { cleanTempDirs, makeTempDir } from '../../../helpers/tempDir';

const BOX = { left: 0, top: 0, right: 10, bottom: 10 };
const REGION: PageRegion = { text: BOX, bounds: BOX, inBubble: true, overArt: false };
const SERIES = { title: 'T', description: null, genres: [] };

function analysisOf(count: number): PageAnalysis {
    return {
        regions: Array.from({ length: count }, () => {
            return REGION;
        }),
        page: Buffer.from('page'),
        crops: Array.from({ length: count }, () => {
            return Buffer.from('crop');
        })
    };
}

function picturesIn(user: LlmUserContent): number {
    return (typeof user === 'string' ? [] : user).filter((part) => {
        return part.type === 'image';
    }).length;
}

function limitedTo(most: number) {
    return vi.fn((_system: string, user: LlmUserContent): Promise<LlmCompletionResult> => {
        const sent = picturesIn(user);
        if (sent > most) {
            return Promise.resolve({ ok: false, error: { code: 'BAD_RESPONSE', raw: `HTTP 400: At most ${String(most)} image(s) may be provided in one request.` } });
        }
        return Promise.resolve({
            ok: true,
            text: JSON.stringify(
                Array.from({ length: sent - 1 }, (_unused, index) => {
                    return { source: `s${String(index)}`, text: index === 0 ? '' : `t${String(index)}` };
                })
            )
        });
    });
}

afterEach(async () => {
    await closeMangaRuntimes();
    cleanTempDirs();
});

describe('the parts of the translation together', () => {
    it('keeps the setup of a provider where only the thinking level was chosen', () => {
        expect(chooseSubtitleProvider({ ...DEFAULT_SETTINGS, translateThinkingLevel: 'high' }, 'gemini').translateSetups).toEqual({ openai: { model: '', thinkingLevel: 'high', baseUrl: '' } });
    });

    it('does not tell the next part of a page the lines that have no translation', async () => {
        const ask = limitedTo(3);
        await translatePage({ analysis: analysisOf(4), language: 'Spanish', series: SERIES, previousLines: [] }, { ask });
        const [intro] = ask.mock.calls[2]?.[1] as Exclude<LlmUserContent, string>;
        expect(intro).toEqual({ type: 'text', text: 'Series: T\n\nLines already translated, for continuity only:\n"s1" -> "t1"\n\nThe whole page:' });
    });

    it('is refused for the number of pictures only once in a chapter', async () => {
        const ask = limitedTo(3);
        const root = makeTempDir();
        const path = join(root, 'Chapter 1.cbz');
        const translator = new MangaTranslator({
            sourceOf: () => {
                return { path, pageCount: null, manga: SERIES };
            },
            localPages: {
                count: () => {
                    return Promise.resolve(2);
                },
                missing: () => {
                    return Promise.resolve([]);
                },
                read: (_path, index) => {
                    return Promise.resolve(Buffer.from(String(index)));
                }
            },
            store: new MangaTranslationStore(new MangaTranslationWork(join(root, 'work'))),
            studio: {
                analyze: () => {
                    return Promise.resolve(analysisOf(4));
                },
                letter: () => {
                    return Promise.resolve({ overlay: null, kept: 0 });
                },
            close: () => {
                return undefined;
            }
            },
            llm: () => {
                return { ok: true, ask };
            },
            overArt: () => {
                return false;
            },
            onPageSaved: vi.fn()
        });
        await expect(translator.translate({ chapterId: 1, language: 'Spanish', again: false }, vi.fn(), new AbortController().signal)).resolves.toEqual({ ok: true });
        expect(
            ask.mock.calls.map(([, user]) => {
                return picturesIn(user);
            })
        ).toEqual([5, 3, 3, 3, 3]);
    });

    it('does not take the translation of a chapter that is there for another with the same pages', async () => {
        const root = makeTempDir();
        const folder = join(root, 'manga');
        mkdirSync(folder);
        const first = { id: 1, path: join(folder, 'Chapter 1.cbz'), language: 'Spanish' as const };
        const copy = { id: 2, path: join(folder, 'Copy.cbz') };
        writeFileSync(first.path, 'x');
        writeFileSync(copy.path, 'x');
        const store = new MangaTranslationStore(new MangaTranslationWork(join(root, 'work')));
        await store.savePage(first, { index: 0, hash: 'h', hasOverlay: true, kept: 0, savedAt: 1, lines: [] }, Buffer.from('o'));
        await store.close(first);
        await expect(
            store.relink([first, copy], () => {
                return Promise.resolve('h');
            })
        ).resolves.toBe(0);
        expect(readdirSync(folder).sort()).toEqual(['Chapter 1.cbz', 'Chapter 1.cbz.spanish.translation', 'Copy.cbz']);
    });

    it('leaves the translation of an incomplete chapter incomplete, with each page at its place', async () => {
        const root = makeTempDir();
        const detector = join(root, 'detector.onnx');
        writeFileSync(detector, 'model');
        const runtime = openMangaRuntime({
            platform: process.platform,
            arch: process.arch,
            dataDir: join(root, 'userData'),
            defaultDownloadDir: root,
            openFolder: vi.fn(),
            getSettings: () => {
                return { ...DEFAULT_SETTINGS, mangaDirectory: root, translateModel: 'm' };
            },
            systemLocale: 'pt-BR',
            send: vi.fn(),
            externalBaseUrl: 'http://127.0.0.1:1',
            getLlmToken: () => {
                return 'k';
            },
            llmFetch: () => {
                return Promise.resolve(new Response(JSON.stringify({ choices: [{ message: { content: '[{"source":"a","text":"b"}]' } }] })));
            },
            bubbleDetectorPath: detector,
            openStudioWindow: (events) => {
                return Promise.resolve({
                    send: (task) => {
                        queueMicrotask(() => {
                            events.onReply({ id: task.id, ok: true, value: task.kind === 'load' ? null : task.kind === 'analyze' ? analysisOf(1) : { overlay: Uint8Array.from([1]), kept: 0 } });
                        });
                    },
                    close: vi.fn()
                });
            }
        });
        if (runtime === null) {
            throw new Error('no runtime');
        }
        const folder = join(root, 'Chapter 1');
        mkdirSync(folder);
        writeFileSync(join(folder, '001.png'), 'one');
        writeFileSync(join(folder, '003.png'), 'three');
        const manga = runtime.db.upsertManga({ remoteId: 7, sourceId: '123', title: 'One Piece', thumbnailUrl: null });
        const chapter = runtime.db.ensureChapter(manga.id, { remoteId: 1, name: 'Chapter 1', number: 1, dateUploaded: null, scanlator: null, sourceOrder: 1 });
        runtime.db.markIncomplete(chapter.id, folder, 10, 3);
        runtime.handlers.translations.start(chapter.id, false);
        await vi.waitFor(async () => {
            expect(runtime.handlers.translations.jobs()).toEqual([]);
            expect(await runtime.handlers.translations.list()).toEqual([
                {
                    chapterId: chapter.id,
                    language: 'Portuguese (Brazil)',
                    complete: false,
                    pages: [
                        { index: 0, savedAt: expect.any(Number) as number },
                        { index: 2, savedAt: expect.any(Number) as number }
                    ]
                }
            ]);
        });
        await runtime.shutdown();
    });
});
