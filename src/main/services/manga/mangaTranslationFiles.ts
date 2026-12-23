import { createHash } from 'node:crypto';
import { TRANSLATION_LANGUAGES, type TranslationLanguage } from '@shared/anime';

export const TRANSLATION_EXTENSION = '.translation';
export const TRANSLATION_MANIFEST_FILE = 'translation.json';

export interface ChapterLocation {
    id: number;
    path: string;
}

export interface TranslationFileName {
    stem: string;
    language: TranslationLanguage;
}

export function languageSlug(language: TranslationLanguage): string {
    return language.toLowerCase().replace(/[^a-z]+/g, '-').replace(/-$/, '');
}

const LANGUAGE_OF_SLUG = new Map(
    TRANSLATION_LANGUAGES.map((language) => {
        return [languageSlug(language), language];
    })
);

export function languageOfSlug(slug: string): TranslationLanguage | null {
    return LANGUAGE_OF_SLUG.get(slug) ?? null;
}

const MAX_FILE_NAME_BYTES = 255;
const TEMPORARY_SUFFIX = '.tmp';
const SHORT_HASH_LENGTH = 12;
const MAX_STEM_BYTES =
    MAX_FILE_NAME_BYTES -
    Math.max(
        ...TRANSLATION_LANGUAGES.map((language) => {
            return `.${languageSlug(language)}${TRANSLATION_EXTENSION}${TEMPORARY_SUFFIX}`.length;
        })
    );

function startOf(text: string, maxBytes: number): string {
    let bytes = 0;
    let start = '';
    for (const character of text) {
        bytes += Buffer.byteLength(character);
        if (bytes > maxBytes) {
            break;
        }
        start += character;
    }
    return start;
}

export function translationStem(chapterFile: string): string {
    if (Buffer.byteLength(chapterFile) <= MAX_STEM_BYTES) {
        return chapterFile;
    }
    const suffix = `~${createHash('sha256').update(chapterFile).digest('hex').slice(0, SHORT_HASH_LENGTH)}`;
    return `${startOf(chapterFile, MAX_STEM_BYTES - suffix.length)}${suffix}`;
}

function nameStart(path: string, platform: NodeJS.Platform = process.platform): number {
    const isWindowsPath = platform === 'win32' || /^[A-Za-z]:\\/.test(path) || path.startsWith('\\\\');
    return isWindowsPath ? Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1 : path.lastIndexOf('/') + 1;
}

export function translationFilePath(
    chapterPath: string,
    language: TranslationLanguage,
    platform: NodeJS.Platform = process.platform
): string {
    const start = nameStart(chapterPath, platform);
    return `${chapterPath.slice(0, start)}${translationStem(chapterPath.slice(start))}.${languageSlug(language)}${TRANSLATION_EXTENSION}`;
}

export function translationFilePaths(chapterPath: string, platform: NodeJS.Platform = process.platform): string[] {
    return TRANSLATION_LANGUAGES.map((language) => {
        return translationFilePath(chapterPath, language, platform);
    });
}

export function parseTranslationFileName(name: string): TranslationFileName | null {
    if (!name.endsWith(TRANSLATION_EXTENSION)) {
        return null;
    }
    const stem = name.slice(0, -TRANSLATION_EXTENSION.length);
    const separator = stem.lastIndexOf('.');
    const language = languageOfSlug(stem.slice(separator + 1));
    return separator <= 0 || language === null ? null : { stem: stem.slice(0, separator), language };
}

export function overlayFileName(index: number): string {
    return `${String(index + 1).padStart(4, '0')}.png`;
}
