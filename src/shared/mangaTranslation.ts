import { TRANSLATION_LANGUAGES, type TranslationLanguage } from './anime';
import { LLM_PROVIDER_IDS, type LlmError, type TranslationSetupGap } from './llm';
import { MANGA_PAGE_SCHEME } from './manga';

export const SAME_AS_SUBTITLES = 'subtitles';
export const MANGA_TRANSLATION_SETTINGS = [SAME_AS_SUBTITLES, ...TRANSLATION_LANGUAGES] as const;
export type MangaTranslationSetting = (typeof MANGA_TRANSLATION_SETTINGS)[number];

export const MANGA_PROVIDER_SETTINGS = [SAME_AS_SUBTITLES, ...LLM_PROVIDER_IDS] as const;
export type MangaProviderSetting = (typeof MANGA_PROVIDER_SETTINGS)[number];

export type MangaTranslationStatus = 'queued' | 'running' | 'done' | 'error' | 'cancelled';

export type MangaTranslationFailure = 'missing' | 'unreadable' | 'detector' | 'restorer' | 'studio' | 'disk' | 'busy' | 'moving' | 'cancelled' | TranslationSetupGap;

export interface MangaTranslationJob {
    chapterId: number;
    language: TranslationLanguage;
    status: MangaTranslationStatus;
    pagesDone: number;
    pageCount: number;
    kept: number;
    download: number | null;
    reason: string | null;
}

export interface MangaTranslatedPage {
    index: number;
    savedAt: number;
}

export interface MangaChapterTranslation {
    chapterId: number;
    language: TranslationLanguage;
    pages: MangaTranslatedPage[];
    complete: boolean;
}

export type MangaTranslateOutcome = { ok: true } | { ok: false; reason: MangaTranslationFailure } | { ok: false; reason: 'failed'; error: LlmError };

export type MangaTranslateStart = { ok: true } | { ok: false; reason: 'missing' | 'busy' | 'moving' | TranslationSetupGap };

export function isMangaTranslationActive(job: MangaTranslationJob | undefined): boolean {
    return job?.status === 'queued' || job?.status === 'running';
}

export function translationPercent({ pagesDone, pageCount }: Pick<MangaTranslationJob, 'pagesDone' | 'pageCount'>): number {
    return pageCount === 0 ? 0 : Math.round((pagesDone / pageCount) * 100);
}

export function translatedPageUrl(chapterId: number, language: TranslationLanguage, page: MangaTranslatedPage): string {
    return `${MANGA_PAGE_SCHEME}://translation/${String(chapterId)}/${encodeURIComponent(language)}/${String(page.index)}?v=${String(page.savedAt)}`;
}
