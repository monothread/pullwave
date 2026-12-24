import { rmSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { TranslationLanguage } from '@shared/anime';
import type { MangaChapterTranslation } from '@shared/mangaTranslation';
import { renameWhenFree } from '../patientRename';
import { SerialTasks } from '../serialTasks';
import { writeCbz } from './cbzWriter';
import { readCbzEntry } from './localPages';
import { overlayFileName, parseTranslationFileName, translationFilePath, translationFilePaths, translationStem, TRANSLATION_MANIFEST_FILE, type ChapterLocation } from './mangaTranslationFiles';
import { describeTranslation, EMPTY_MANIFEST, parseManifest, staleManifest, type TranslatedPage, type TranslationManifest } from './mangaTranslationManifest';
import type { MangaTranslationWork, TranslationWorkKey } from './mangaTranslationWork';

interface KnownFile {
    modified: number;
    manifest: TranslationManifest | null;
}

export interface TranslatedChapter extends ChapterLocation {
    language: TranslationLanguage;
}

export type PageHasher = (chapter: ChapterLocation, index: number) => Promise<string | null>;

function keyOf({ id, language }: TranslatedChapter): TranslationWorkKey {
    return { chapterId: id, language };
}

function workName(key: TranslationWorkKey): string {
    return `${String(key.chapterId)}/${key.language}`;
}

function isSystemError(error: unknown): boolean {
    return error instanceof Error && 'errno' in error;
}

function isMissing(error: unknown): boolean {
    return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

function quietly(remove: () => void): void {
    try {
        remove();
    } catch {
        return;
    }
}

async function namesIn(folder: string): Promise<string[]> {
    try {
        return await readdir(folder);
    } catch {
        return [];
    }
}

function byFolder(chapters: readonly ChapterLocation[]): Map<string, Map<string, ChapterLocation>> {
    const folders = new Map<string, Map<string, ChapterLocation>>();
    chapters.forEach((chapter) => {
        const folder = dirname(chapter.path);
        const inFolder = folders.get(folder) ?? new Map<string, ChapterLocation>();
        folders.set(folder, inFolder.set(translationStem(basename(chapter.path)), chapter));
    });
    return folders;
}

const MAX_CACHED_MANIFESTS = 200;

export class MangaTranslationStore {
    private readonly files = new Map<string, KnownFile>();
    private readonly moves = new SerialTasks();
    private readonly redoing = new Set<string>();
    private readonly removals = new Map<number, number>();
    private readonly workRemovals = new Map<number, number>();

    constructor(private readonly work: MangaTranslationWork) {}

    async open(chapter: TranslatedChapter): Promise<TranslationManifest> {
        const manifest = await this.takeUp(chapter);
        return this.redoing.has(workName(keyOf(chapter))) ? staleManifest(manifest) : manifest;
    }

    openAgain(chapter: TranslatedChapter): Promise<TranslationManifest> {
        this.redoing.add(workName(keyOf(chapter)));
        return this.open(chapter);
    }

    async savePage(chapter: TranslatedChapter, page: TranslatedPage, overlay: Uint8Array | null): Promise<MangaChapterTranslation> {
        const key = keyOf(chapter);
        const manifest = this.work.read(key) ?? EMPTY_MANIFEST;
        const isFirstAgain = this.redoing.delete(workName(key));
        await this.work.savePage(key, isFirstAgain ? staleManifest(manifest) : manifest, page, overlay);
        return this.describeWork(chapter);
    }

    async complete(chapter: TranslatedChapter): Promise<MangaChapterTranslation> {
        const key = keyOf(chapter);
        await this.work.write(key, { ...(this.work.read(key) ?? EMPTY_MANIFEST), complete: true });
        return this.describeWork(chapter);
    }

    close(chapter: TranslatedChapter): Promise<void> {
        return this.moveUnlessRemoved(chapter, async () => {
            const key = keyOf(chapter);
            const manifest = this.work.read(key);
            if (manifest === null) {
                this.work.remove(key);
                return;
            }
            const overlays = manifest.pages
                .filter((page) => {
                    return page.hasOverlay;
                })
                .map((page) => {
                    return { name: overlayFileName(page.index), path: this.work.overlayPath(key, page.index) };
                });
            await writeCbz(translationFilePath(chapter.path, chapter.language), overlays, [{ name: TRANSLATION_MANIFEST_FILE, content: JSON.stringify(manifest) }]);
            quietly(() => {
                this.work.remove(key);
            });
        });
    }

    async list(chapters: readonly ChapterLocation[]): Promise<MangaChapterTranslation[]> {
        const started = new Map<string, MangaChapterTranslation>();
        const known = new Set(
            chapters.map((chapter) => {
                return chapter.id;
            })
        );
        this.work.list().forEach((key) => {
            const manifest = known.has(key.chapterId) ? this.work.read(key) : null;
            if (manifest !== null) {
                started.set(workName(key), describeTranslation(key.chapterId, key.language, manifest));
            }
        });
        const saved: MangaChapterTranslation[] = [];
        for (const [folder, inFolder] of byFolder(chapters)) {
            for (const name of await namesIn(folder)) {
                const parsed = parseTranslationFileName(name);
                const chapter = parsed === null ? undefined : inFolder.get(parsed.stem);
                if (parsed === null || chapter === undefined || started.has(workName({ chapterId: chapter.id, language: parsed.language }))) {
                    continue;
                }
                const manifest = await this.readFileIfPossible(join(folder, name));
                if (manifest !== null) {
                    saved.push(describeTranslation(chapter.id, parsed.language, manifest));
                }
            }
        }
        return [...started.values(), ...saved];
    }

    async overlay(chapter: TranslatedChapter, index: number): Promise<Buffer> {
        try {
            return await readFile(this.work.overlayPath(keyOf(chapter), index));
        } catch {
            return readCbzEntry(translationFilePath(chapter.path, chapter.language), overlayFileName(index));
        }
    }

    remove(chapterId: number, path: string | null): void {
        this.removals.set(chapterId, (this.removals.get(chapterId) ?? 0) + 1);
        this.discard(chapterId, path);
    }

    removeWork(chapterId: number): void {
        this.workRemovals.set(chapterId, (this.workRemovals.get(chapterId) ?? 0) + 1);
        quietly(() => {
            this.work.removeChapter(chapterId);
        });
    }

    unfinished(): TranslationWorkKey[] {
        return this.work.list();
    }

    async relink(chapters: readonly ChapterLocation[], hashOf: PageHasher): Promise<number> {
        let relinked = 0;
        for (const [folder, inFolder] of byFolder(chapters)) {
            const names = await namesIn(folder);
            const present = new Set(names);
            const chapterStems = new Set(names.map(translationStem));
            for (const name of names) {
                const parsed = parseTranslationFileName(name);
                if (parsed === null || chapterStems.has(parsed.stem)) {
                    continue;
                }
                const manifest = await this.readFileIfPossible(join(folder, name));
                const candidates = [...inFolder.values()].filter((chapter) => {
                    return present.has(basename(chapter.path)) && !present.has(basename(translationFilePath(chapter.path, parsed.language)));
                });
                const owner = manifest === null ? null : await this.ownerOf(manifest, candidates, hashOf);
                const target = owner === null ? null : translationFilePath(owner.path, parsed.language);
                if (target !== null && (await this.renameIfPossible(join(folder, name), target))) {
                    present.delete(name);
                    present.add(basename(target));
                    relinked += 1;
                }
            }
        }
        return relinked;
    }

    private takeUp(chapter: TranslatedChapter): Promise<TranslationManifest> {
        return this.moveUnlessRemoved(chapter, async () => {
            const key = keyOf(chapter);
            const started = this.work.read(key);
            if (started !== null) {
                return started;
            }
            const path = translationFilePath(chapter.path, chapter.language);
            const manifest = await this.readFile(path);
            if (manifest === null) {
                return EMPTY_MANIFEST;
            }
            if (!(await this.unpackOverlays(key, path, manifest))) {
                this.work.remove(key);
                return EMPTY_MANIFEST;
            }
            await this.work.write(key, manifest);
            return manifest;
        });
    }

    private async ownerOf(manifest: TranslationManifest, candidates: readonly ChapterLocation[], hashOf: PageHasher): Promise<ChapterLocation | null> {
        if (manifest.pages.length === 0) {
            return null;
        }
        for (const chapter of candidates) {
            let isSame = true;
            for (const page of manifest.pages) {
                if ((await hashOf(chapter, page.index)) !== page.hash) {
                    isSame = false;
                    break;
                }
            }
            if (isSame) {
                return chapter;
            }
        }
        return null;
    }

    private async unpackOverlays(key: TranslationWorkKey, path: string, manifest: TranslationManifest): Promise<boolean> {
        let allowance = (await stat(path)).size;
        for (const page of manifest.pages) {
            if (!page.hasOverlay) {
                continue;
            }
            const overlay = await this.readOverlay(path, page.index);
            allowance -= overlay?.length ?? 0;
            if (overlay === null || allowance < 0) {
                return false;
            }
            await this.work.writeOverlay(key, page.index, overlay);
        }
        return true;
    }

    private describeWork(chapter: TranslatedChapter): MangaChapterTranslation {
        return describeTranslation(chapter.id, chapter.language, this.work.read(keyOf(chapter)) ?? EMPTY_MANIFEST);
    }

    private async readFile(path: string): Promise<TranslationManifest | null> {
        try {
            const { mtimeMs } = await stat(path);
            const known = this.files.get(path);
            if (known?.modified === mtimeMs) {
                this.files.delete(path);
                this.files.set(path, known);
                return known.manifest;
            }
            const manifest = parseManifest((await readCbzEntry(path, TRANSLATION_MANIFEST_FILE)).toString('utf-8'));
            this.files.delete(path);
            this.files.set(path, { modified: mtimeMs, manifest });
            if (this.files.size > MAX_CACHED_MANIFESTS) {
                const oldestKey = this.files.keys().next().value;
                if (oldestKey !== undefined) {
                    this.files.delete(oldestKey);
                }
            }
            return manifest;
        } catch (error) {
            this.files.delete(path);
            if (isSystemError(error) && !isMissing(error)) {
                throw error;
            }
            return null;
        }
    }

    private async readFileIfPossible(path: string): Promise<TranslationManifest | null> {
        try {
            return await this.readFile(path);
        } catch {
            return null;
        }
    }

    private async readOverlay(path: string, index: number): Promise<Buffer | null> {
        try {
            return await readCbzEntry(path, overlayFileName(index));
        } catch (error) {
            if (isSystemError(error)) {
                throw error;
            }
            return null;
        }
    }

    private async renameIfPossible(from: string, to: string): Promise<boolean> {
        try {
            await renameWhenFree(from, to);
            return true;
        } catch {
            return false;
        }
    }

    private moveUnlessRemoved<T>(chapter: TranslatedChapter, move: () => Promise<T>): Promise<T> {
        return this.moves.run(async () => {
            const before = this.removals.get(chapter.id);
            const beforeWork = this.workRemovals.get(chapter.id);
            try {
                return await move();
            } finally {
                if (this.removals.get(chapter.id) !== before) {
                    this.discard(chapter.id, chapter.path);
                } else if (this.workRemovals.get(chapter.id) !== beforeWork) {
                    quietly(() => {
                        this.work.removeChapter(chapter.id);
                    });
                }
            }
        });
    }

    private discard(chapterId: number, path: string | null): void {
        quietly(() => {
            this.work.removeChapter(chapterId);
        });
        (path === null ? [] : translationFilePaths(path)).forEach((file) => {
            this.files.delete(file);
            quietly(() => {
                rmSync(file, { force: true });
            });
        });
    }
}
