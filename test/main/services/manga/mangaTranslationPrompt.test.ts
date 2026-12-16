import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LlmUserContent } from '@shared/llm';
import type { PageAnalysis } from '@shared/mangaStudio';
import { writeCbz } from '@main/services/manga/cbzWriter';
import { LocalPages } from '@main/services/manga/localPages';
import { MangaTranslationStore } from '@main/services/manga/mangaTranslationStore';
import { MangaTranslationWork } from '@main/services/manga/mangaTranslationWork';
import { MangaTranslator, pageHash } from '@main/services/manga/mangaTranslator';
import { cleanTempDirs, makeTempDir } from '../../../helpers/tempDir';

const BOX = { left: 0, top: 0, right: 10, bottom: 10 };
const ANALYSIS: PageAnalysis = { regions: [{ text: BOX, bounds: BOX, inBubble: true, overArt: false }], page: new Uint8Array(1), crops: [new Uint8Array(1)] };

afterEach(() => {
    cleanTempDirs();
});

describe('the lines of a .translation file made by someone else', () => {
    it('do not make the paid question to the model grow without a limit', async () => {
        const folder = join(makeTempDir(), 'chapter');
        mkdirSync(folder);
        writeFileSync(join(folder, '001.png'), 'first');
        writeFileSync(join(folder, '002.png'), 'second');
        const line = 'word '.repeat(200_000);
        const saved = { index: 0, hash: pageHash(Buffer.from('first')), hasOverlay: false, kept: 0, savedAt: 1, lines: [{ source: 'a', text: line }] };
        await writeCbz(`${folder}.english.translation`, [], [{ name: 'translation.json', content: JSON.stringify({ complete: false, pages: [saved] }) }]);
        const questions: number[] = [];
        const ask = (_system: string, user: LlmUserContent): Promise<{ ok: true; text: string }> => {
            questions.push(JSON.stringify(user).length);
            return Promise.resolve({ ok: true, text: '[{"source":"a","text":"b"}]' });
        };
        const translator = new MangaTranslator({
            sourceOf: () => {
                return { path: folder, pageCount: null, manga: { title: 't', description: null, genres: [] } };
            },
            localPages: new LocalPages(),
            store: new MangaTranslationStore(new MangaTranslationWork(join(makeTempDir(), 'work'))),
            studio: {
                analyze: () => {
                    return Promise.resolve(ANALYSIS);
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
            onPageSaved: () => {
                return undefined;
            }
        });
        await translator.translate({ chapterId: 1, language: 'English', again: false }, vi.fn(), new AbortController().signal);
        expect(questions).toHaveLength(1);
        expect(questions[0]).toBeLessThan(50_000);
    });
});
