import type { TranslationLanguage } from '@shared/anime';
import type { LlmUserContent } from '@shared/llm';
import type { MangaChapterTranslation, MangaTranslateStart, MangaTranslationJob } from '@shared/mangaTranslation';
import type { LlmAccess } from '../llmAccess';
import type { ChapterLocation } from './mangaTranslationFiles';
import type { MangaTranslationQueue } from './mangaTranslationQueue';
import type { MangaTranslationStore, PageHasher } from './mangaTranslationStore';

export interface MangaTranslationsDependencies {
    queue: Pick<MangaTranslationQueue, 'list' | 'has' | 'start' | 'cancel'>;
    store: Pick<MangaTranslationStore, 'list' | 'remove' | 'unfinished' | 'close' | 'relink'>;
    llm: () => LlmAccess<LlmUserContent>;
    chapters: () => ChapterLocation[];
    fileOf: (chapterId: number) => string | null;
    isKnown: (chapterId: number) => boolean;
    pathExists: (path: string) => boolean;
    hashOf: PageHasher;
    language: () => TranslationLanguage;
}

export class MangaTranslations {
    constructor(private readonly deps: MangaTranslationsDependencies) {}

    list(): Promise<MangaChapterTranslation[]> {
        return this.deps.store.list(this.deps.chapters());
    }

    jobs(): MangaTranslationJob[] {
        return this.deps.queue.list();
    }

    isTranslating(chapterIds: readonly number[]): boolean {
        return chapterIds.some((chapterId) => {
            return this.deps.queue.has(chapterId);
        });
    }

    start(chapterId: number, again: boolean, language: TranslationLanguage | null = null): MangaTranslateStart {
        if (this.deps.fileOf(chapterId) === null) {
            return { ok: false, reason: 'missing' };
        }
        if (this.deps.queue.has(chapterId)) {
            return { ok: false, reason: 'busy' };
        }
        const access = this.deps.llm();
        if (!access.ok) {
            return access;
        }
        this.deps.queue.start({ chapterId, language: language ?? this.deps.language(), again });
        return { ok: true };
    }

    cancel(chapterId: number): void {
        this.deps.queue.cancel(chapterId);
    }

    forget(chapterIds: readonly number[]): void {
        chapterIds.forEach((chapterId) => {
            this.deps.queue.cancel(chapterId);
            this.deps.store.remove(chapterId, this.deps.fileOf(chapterId));
        });
    }

    async storeUnfinished(): Promise<void> {
        for (const { chapterId, language } of this.deps.store.unfinished()) {
            try {
                await this.storeOrRemove(chapterId, language);
            } catch {
                continue;
            }
        }
    }

    private async storeOrRemove(chapterId: number, language: TranslationLanguage): Promise<void> {
        const path = this.deps.fileOf(chapterId);
        if (!this.deps.isKnown(chapterId) || path === null) {
            this.deps.store.remove(chapterId, null);
            return;
        }
        if (this.deps.pathExists(path) && !this.deps.queue.has(chapterId)) {
            await this.deps.store.close({ id: chapterId, path, language });
        }
    }

    relink(): Promise<number> {
        return this.deps.store.relink(this.deps.chapters(), this.deps.hashOf);
    }
}
