import type { TranslationLanguage } from '@shared/anime';
import type { MangaChapterTranslation } from '@shared/mangaTranslation';
import { MAX_LOCAL_PAGES } from './localPages';
import type { MangaLine } from './mangaPageTranslator';

export interface TranslatedPage {
    index: number;
    hash: string;
    hasOverlay: boolean;
    kept: number;
    savedAt: number;
    lines: MangaLine[];
    stale?: boolean;
}

export interface TranslationManifest {
    complete: boolean;
    pages: TranslatedPage[];
}

export const EMPTY_MANIFEST: TranslationManifest = { complete: false, pages: [] };

function isCount(value: unknown): value is number {
    return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isLine(value: unknown): value is MangaLine {
    const line = value as Partial<MangaLine> | null;
    return typeof line === 'object' && line !== null && typeof line.source === 'string' && typeof line.text === 'string';
}

function isTranslatedPage(value: unknown): value is TranslatedPage {
    const page = value as Partial<TranslatedPage> | null;
    return (
        typeof page === 'object' &&
        page !== null &&
        isCount(page.index) &&
        page.index < MAX_LOCAL_PAGES &&
        typeof page.hash === 'string' &&
        typeof page.hasOverlay === 'boolean' &&
        isCount(page.kept) &&
        isCount(page.savedAt) &&
        (page.stale === undefined || typeof page.stale === 'boolean') &&
        Array.isArray(page.lines) &&
        page.lines.every(isLine)
    );
}

function hasRepeatedPages(pages: readonly TranslatedPage[]): boolean {
    const indexes = new Set(
        pages.map((page) => {
            return page.index;
        })
    );
    return indexes.size < pages.length;
}

export function parseManifest(content: string): TranslationManifest | null {
    try {
        const parsed = JSON.parse(content) as Partial<TranslationManifest> | null;
        if (parsed === null || typeof parsed.complete !== 'boolean' || !Array.isArray(parsed.pages) || parsed.pages.length > MAX_LOCAL_PAGES || !parsed.pages.every(isTranslatedPage) || hasRepeatedPages(parsed.pages)) {
            return null;
        }
        return { complete: parsed.complete, pages: parsed.pages };
    } catch {
        return null;
    }
}

export function staleManifest({ pages }: TranslationManifest): TranslationManifest {
    return {
        complete: false,
        pages: pages.map((page) => {
            return { ...page, stale: true };
        })
    };
}

export function withPage(manifest: TranslationManifest, page: TranslatedPage): TranslationManifest {
    const others = manifest.pages.filter((other) => {
        return other.index !== page.index;
    });
    return {
        complete: false,
        pages: [...others, page].sort((first, second) => {
            return first.index - second.index;
        })
    };
}

export function describeTranslation(chapterId: number, language: TranslationLanguage, { complete, pages }: TranslationManifest): MangaChapterTranslation {
    return {
        chapterId,
        language,
        complete,
        pages: pages.flatMap(({ index, savedAt, hasOverlay }) => {
            return hasOverlay ? [{ index, savedAt }] : [];
        })
    };
}
