import { existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { TranslationLanguage } from '@shared/anime';
import { renameWhenFree } from '../patientRename';
import { languageOfSlug, languageSlug, overlayFileName, TRANSLATION_MANIFEST_FILE } from './mangaTranslationFiles';
import { parseManifest, withPage, type TranslatedPage, type TranslationManifest } from './mangaTranslationManifest';

export interface TranslationWorkKey {
    chapterId: number;
    language: TranslationLanguage;
}

const FOLDER_REMOVAL = { recursive: true, force: true, maxRetries: 3, retryDelay: 50 } as const;

function namesIn(directory: string): string[] {
    return existsSync(directory) ? readdirSync(directory) : [];
}

export class MangaTranslationWork {
    constructor(private readonly root: string) {}

    list(): TranslationWorkKey[] {
        return namesIn(this.root).flatMap((folder) => {
            if (!/^\d{1,15}$/.test(folder)) {
                return [];
            }
            const chapterId = Number(folder);
            return namesIn(join(this.root, folder)).flatMap((slug) => {
                const language = languageOfSlug(slug);
                return language === null ? [] : [{ chapterId, language }];
            });
        });
    }

    read(key: TranslationWorkKey): TranslationManifest | null {
        const path = join(this.directoryOf(key), TRANSLATION_MANIFEST_FILE);
        return existsSync(path) ? parseManifest(readFileSync(path, 'utf-8')) : null;
    }

    async write(key: TranslationWorkKey, manifest: TranslationManifest): Promise<void> {
        const path = join(this.directoryOf(key), TRANSLATION_MANIFEST_FILE);
        mkdirSync(this.directoryOf(key), { recursive: true });
        await writeFile(`${path}.tmp`, JSON.stringify(manifest), 'utf-8');
        await renameWhenFree(`${path}.tmp`, path);
    }

    overlayPath(key: TranslationWorkKey, index: number): string {
        return join(this.directoryOf(key), overlayFileName(index));
    }

    async writeOverlay(key: TranslationWorkKey, index: number, overlay: Uint8Array): Promise<void> {
        const path = this.overlayPath(key, index);
        mkdirSync(this.directoryOf(key), { recursive: true });
        await writeFile(`${path}.tmp`, overlay);
        await renameWhenFree(`${path}.tmp`, path);
    }

    async savePage(key: TranslationWorkKey, manifest: TranslationManifest, page: TranslatedPage, overlay: Uint8Array | null): Promise<void> {
        if (overlay === null) {
            rmSync(this.overlayPath(key, page.index), { force: true });
        } else {
            await this.writeOverlay(key, page.index, overlay);
        }
        await this.write(key, withPage(manifest, page));
    }

    remove(key: TranslationWorkKey): void {
        rmSync(join(this.directoryOf(key), TRANSLATION_MANIFEST_FILE), { force: true });
        rmSync(this.directoryOf(key), FOLDER_REMOVAL);
        const folder = join(this.root, String(key.chapterId));
        if (existsSync(folder) && readdirSync(folder).length === 0) {
            rmdirSync(folder);
        }
    }

    removeChapter(chapterId: number): void {
        this.list().forEach((key) => {
            if (key.chapterId === chapterId) {
                this.remove(key);
            }
        });
        rmSync(join(this.root, String(chapterId)), FOLDER_REMOVAL);
    }

    private directoryOf({ chapterId, language }: TranslationWorkKey): string {
        return join(this.root, String(chapterId), languageSlug(language));
    }
}
