import { createHash } from 'node:crypto';
import type { TranslationLanguage } from '@shared/anime';
import type { LlmError, LlmUserContent } from '@shared/llm';
import type { MangaRecord } from '@shared/manga';
import type { Lettering, PageAnalysis } from '@shared/mangaStudio';
import type { MangaChapterTranslation, MangaTranslateOutcome } from '@shared/mangaTranslation';
import type { LlmAccess } from '../llmAccess';
import { SerialTasks } from '../serialTasks';
import { ModelUnavailableError } from './mangaModels';
import type { LocalPages } from './localPages';
import { createPictureLimit, translatePage, type MangaLine, type PageTranslatorDependencies, type PictureLimit } from './mangaPageTranslator';
import type { MangaStudio } from './mangaStudio';
import type { TranslatedPage } from './mangaTranslationManifest';
import type { MangaTranslationStore, TranslatedChapter } from './mangaTranslationStore';

export interface ChapterSource {
    path: string;
    pageCount: number | null;
    manga: Pick<MangaRecord, 'title' | 'description' | 'genres'>;
}

export interface MangaTranslatorDependencies {
    sourceOf: (chapterId: number) => ChapterSource | null;
    localPages: Pick<LocalPages, 'count' | 'missing' | 'read'>;
    store: Pick<MangaTranslationStore, 'open' | 'openAgain' | 'savePage' | 'complete' | 'close'>;
    studio: Pick<MangaStudio, 'analyze' | 'letter' | 'close'>;
    llm: () => LlmAccess<LlmUserContent>;
    overArt: () => boolean;
    onPageSaved: (translation: MangaChapterTranslation) => void;
    now?: () => number;
    sleep?: PageTranslatorDependencies['sleep'];
}

export interface ChapterTranslationRequest {
    chapterId: number;
    language: TranslationLanguage;
    again: boolean;
}

export type TranslationProgress = (pagesDone: number, pageCount: number, extra: { kept: number }) => void;

interface ChapterPages {
    total: number;
    present: number[];
}

interface ChapterWork {
    chapter: TranslatedChapter;
    source: ChapterSource;
    ask: PageTranslatorDependencies['ask'];
    known: ReadonlyMap<number, TranslatedPage>;
    previousLines: MangaLine[];
    limit: PictureLimit;
    overArt: boolean;
    stopped: AbortSignal;
}

interface SavedPage {
    saved: TranslatedPage;
}

interface AnalyzedPage {
    index: number;
    hash: string;
    image: Uint8Array;
    analysis: PageAnalysis;
}

type PreparedPage = SavedPage | AnalyzedPage;

interface RefusedPage {
    refused: LlmError;
}

interface TranslatedTexts {
    letterings: Lettering[];
    lines: MangaLine[];
}

type Failure = Extract<MangaTranslateOutcome, { ok: false }>;

class TranslationStopped extends Error {
    constructor(readonly failure: Failure) {
        super(failure.reason);
    }
}

const MAX_REFUSED_IN_A_ROW = 3;
const CANCELLED: Failure = { ok: false, reason: 'cancelled' };

async function orStop<T>(work: Promise<T>, failureOf: (error: unknown) => Failure): Promise<T> {
    try {
        return await work;
    } catch (error) {
        throw new TranslationStopped(failureOf(error));
    }
}

function unreadable(): Failure {
    return { ok: false, reason: 'unreadable' };
}

function diskFailure(): Failure {
    return { ok: false, reason: 'disk' };
}

function studioFailure(error: unknown): Failure {
    return { ok: false, reason: error instanceof ModelUnavailableError ? error.model : 'studio' };
}

export function pageHash(image: Uint8Array): string {
    return createHash('sha256').update(image).digest('hex');
}

export class MangaTranslator {
    constructor(private readonly deps: MangaTranslatorDependencies) {}

    async translate({ chapterId, language, again }: ChapterTranslationRequest, onProgress: TranslationProgress, signal: AbortSignal): Promise<MangaTranslateOutcome> {
        const source = this.deps.sourceOf(chapterId);
        if (source === null) {
            return { ok: false, reason: 'missing' };
        }
        const access = this.deps.llm();
        if (!access.ok) {
            return access;
        }
        const chapter: TranslatedChapter = { id: chapterId, path: source.path, language };
        const closeStudio = (): void => {
            this.deps.studio.close();
        };
        signal.addEventListener('abort', closeStudio, { once: true });
        const outcome = await this.outcomeOf(this.translateChapter(chapter, source, again, access.ask, onProgress, signal), signal).finally(() => {
            signal.removeEventListener('abort', closeStudio);
        });
        const isStored = await this.storeBesideChapter(chapter);
        return outcome.ok && !isStored ? diskFailure() : outcome;
    }

    private async outcomeOf(work: Promise<void>, signal: AbortSignal): Promise<MangaTranslateOutcome> {
        try {
            await work;
            return { ok: true };
        } catch (error) {
            if (signal.aborted) {
                return CANCELLED;
            }
            if (error instanceof TranslationStopped) {
                return error.failure;
            }
            throw error;
        }
    }

    private async storeBesideChapter(chapter: TranslatedChapter): Promise<boolean> {
        const path = this.deps.sourceOf(chapter.id)?.path;
        if (path === undefined) {
            return false;
        }
        try {
            await this.deps.store.close({ ...chapter, path });
            return true;
        } catch {
            return false;
        }
    }

    private async translateChapter(chapter: TranslatedChapter, source: ChapterSource, again: boolean, ask: PageTranslatorDependencies['ask'], onProgress: TranslationProgress, signal: AbortSignal): Promise<void> {
        const { store } = this.deps;
        const pages = await orStop(this.pagesOf(source), unreadable);
        const manifest = await orStop(again ? store.openAgain(chapter) : store.open(chapter), diskFailure);
        const known = new Map(
            manifest.pages.map((page) => {
                return [page.index, page];
            })
        );
        const failure = new AbortController();
        const work: ChapterWork = {
            chapter,
            source,
            ask,
            known,
            previousLines: [],
            limit: createPictureLimit(),
            overArt: this.deps.overArt(),
            stopped: AbortSignal.any([signal, failure.signal])
        };
        await this.translatePages(work, pages.present, onProgress, failure);
        if (pages.present.length === pages.total) {
            this.deps.onPageSaved(await this.completed(chapter));
        }
    }

    private async completed(chapter: TranslatedChapter): Promise<MangaChapterTranslation> {
        try {
            return await this.deps.store.complete(chapter);
        } catch (error) {
            if (error instanceof Error && 'code' in error) {
                throw new TranslationStopped(diskFailure());
            }
            throw error;
        }
    }

    private async translatePages(work: ChapterWork, indexes: readonly number[], onProgress: TranslationProgress, failure: AbortController): Promise<void> {
        const studioTasks = new SerialTasks();
        let pagesDone = 0;
        let kept = 0;
        let refusedInARow = 0;
        let refusal: LlmError | null = null;
        const prepare = (position: number): Promise<PreparedPage> | null => {
            const index = indexes[position];
            return index === undefined
                ? null
                : studioTasks.run(() => {
                      return this.preparePage(work, index);
                  });
        };
        const finish = async (page: PreparedPage, texts: TranslatedTexts): Promise<void> => {
            const saved = 'saved' in page ? page.saved : await this.letterAndSave(work, page, texts);
            pagesDone += 1;
            kept += saved.kept;
            onProgress(pagesDone, indexes.length, { kept });
        };
        onProgress(0, indexes.length, { kept });
        try {
            let upcoming = prepare(0);
            for (let position = 0; upcoming !== null; position += 1) {
                const page = await upcoming;
                upcoming = prepare(position + 1);
                const texts = await this.textsOf(work, page);
                work.stopped.throwIfAborted();
                if ('refused' in texts) {
                    refusal ??= texts.refused;
                    refusedInARow += 1;
                    if (refusedInARow === MAX_REFUSED_IN_A_ROW) {
                        break;
                    }
                    continue;
                }
                refusedInARow = 0;
                work.previousLines.push(...texts.lines);
                studioTasks
                    .run(() => {
                        return finish(page, texts);
                    })
                    .catch((error: unknown) => {
                        failure.abort(error);
                    });
            }
        } finally {
            await studioTasks.settled();
        }
        work.stopped.throwIfAborted();
        if (refusal !== null) {
            throw new TranslationStopped({ ok: false, reason: 'failed', error: refusal });
        }
    }

    private async pagesOf({ path, pageCount }: ChapterSource): Promise<ChapterPages> {
        const count = await this.deps.localPages.count(path);
        const total = pageCount ?? count;
        const missing = new Set(total === count ? [] : await this.deps.localPages.missing(path, total));
        const present = Array.from({ length: total }, (_unused, index) => {
            return index;
        }).filter((index) => {
            return !missing.has(index);
        });
        return { total, present };
    }

    private async preparePage({ source, known, overArt, stopped }: ChapterWork, index: number): Promise<PreparedPage> {
        stopped.throwIfAborted();
        const image = await orStop(this.deps.localPages.read(source.path, index), unreadable);
        const hash = pageHash(image);
        const saved = known.get(index);
        if (saved !== undefined && saved.hash === hash && saved.stale !== true) {
            return { saved };
        }
        return { index, hash, image, analysis: await orStop(this.deps.studio.analyze(image, overArt), studioFailure) };
    }

    private async textsOf({ chapter, source, ask, previousLines, limit, stopped }: ChapterWork, page: PreparedPage): Promise<TranslatedTexts | RefusedPage> {
        if ('saved' in page) {
            return { letterings: [], lines: page.saved.lines };
        }
        const { analysis } = page;
        if (analysis.regions.length === 0) {
            return { letterings: [], lines: [] };
        }
        const result = await translatePage({ analysis, language: chapter.language, series: source.manga, previousLines }, { ask, limit, signal: stopped, sleep: this.deps.sleep });
        stopped.throwIfAborted();
        if (!result.ok && result.error.code === 'BAD_RESPONSE') {
            return { refused: result.error };
        }
        if (!result.ok) {
            throw new TranslationStopped({ ok: false, reason: 'failed', error: result.error });
        }
        const letterings: Lettering[] = [];
        analysis.regions.forEach((region, position) => {
            const line = result.lines[position] as MangaLine;
            if (line.text.length > 0) {
                letterings.push({ region, ...line });
            }
        });
        return {
            letterings,
            lines: letterings.map(({ source: original, text }) => {
                return { source: original, text };
            })
        };
    }

    private async letterAndSave({ chapter, stopped }: ChapterWork, { index, hash, image }: AnalyzedPage, { letterings, lines }: TranslatedTexts): Promise<TranslatedPage> {
        const { studio, store } = this.deps;
        stopped.throwIfAborted();
        const lettered = letterings.length === 0 ? { overlay: null, kept: 0 } : await orStop(studio.letter(image, letterings), studioFailure);
        stopped.throwIfAborted();
        const page: TranslatedPage = { index, hash, hasOverlay: lettered.overlay !== null, kept: lettered.kept, savedAt: (this.deps.now ?? Date.now)(), lines };
        this.deps.onPageSaved(await orStop(store.savePage(chapter, page, lettered.overlay), diskFailure));
        return page;
    }
}
