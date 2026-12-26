import { createWriteStream, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ZipFile } from 'yazl';
import { afterEach, describe, expect, it } from 'vitest';
import { AnkiDictionaryDb } from '@main/services/ankiDictionaryDb';

const tempDirs: string[] = [];

function makeTempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'pullwave-dict-test-'));
    tempDirs.push(dir);
    return dir;
}

function writeZip(zipPath: string, files: Record<string, string>): Promise<void> {
    return new Promise((resolve, reject) => {
        const zip = new ZipFile();
        for (const [name, content] of Object.entries(files)) {
            zip.addBuffer(Buffer.from(content, 'utf-8'), name);
        }
        const out = createWriteStream(zipPath);
        out.on('close', resolve);
        out.on('error', reject);
        zip.outputStream.pipe(out);
        zip.end();
    });
}

afterEach(() => {
    while (tempDirs.length > 0) {
        const dir = tempDirs.pop() as string;
        rmSync(dir, { recursive: true, force: true });
    }
});

describe('AnkiDictionaryDb', () => {
    it('imports JMdict-simplified JSON and looks up inflected verbs by longest prefix', async () => {
        const dir = makeTempDir();
        const db = new AnkiDictionaryDb(join(dir, 'dict.sqlite'));
        const jsonPath = join(dir, 'jmdict-pt.json');
        writeFileSync(
            jsonPath,
            JSON.stringify({
                words: [
                    {
                        id: '1',
                        kanji: [{ common: true, text: '食べる' }],
                        kana: [{ common: true, text: 'たべる' }],
                        sense: [{ partOfSpeech: ['v1'], gloss: [{ text: 'comer' }] }]
                    },
                    {
                        id: '2',
                        kanji: [{ common: true, text: '猫' }],
                        kana: [{ common: true, text: 'ねこ' }],
                        sense: [{ partOfSpeech: ['n'], gloss: [{ text: 'gato' }] }]
                    },
                    {
                        id: '3',
                        kanji: [],
                        kana: [],
                        sense: []
                    }
                ]
            })
        );

        const imported = await db.importFile(jsonPath);
        expect(imported.ok).toBe(true);
        if (imported.ok) {
            expect(imported.dictionary.format).toBe('jmdict-simplified');
            expect(imported.dictionary.entries).toBe(2);
            expect(imported.skipped).toBe(1);
        }
        expect(db.hasDictionaries()).toBe(true);

        const results = db.lookup('食べられなかったです');
        expect(results.length).toBe(1);
        expect(results[0]?.expression).toBe('食べる');
        expect(results[0]?.reading).toBe('たべる');
        expect(results[0]?.meanings).toEqual(['comer']);
        expect(results[0]?.matchLength).toBe(8);

        expect(db.lookup('猫が好き')[0]?.expression).toBe('猫');
        expect(db.lookup('猫が好き')[0]?.dictionaryName).toBe('jmdict-pt');
        expect(await db.importFile(jsonPath)).toEqual({ ok: false, reason: 'duplicate' });

        if (imported.ok) {
            expect(db.removeDictionary(imported.dictionary.id)).toEqual([]);
        }
        expect(db.hasDictionaries()).toBe(false);
        db.close();
    });

    it('imports Yomitan zip archives with structured content, frequency, and pitch metadata', async () => {
        const dir = makeTempDir();
        const db = new AnkiDictionaryDb(join(dir, 'dict.sqlite'));
        const zipPath = join(dir, 'jitendex.zip');
        await writeZip(zipPath, {
            'index.json': JSON.stringify({ title: 'TestYomitan' }),
            'term_bank_1.json': JSON.stringify([
                [
                    '歩く',
                    'あるく',
                    'uk',
                    'v5',
                    100,
                    [{ type: 'structured-content', content: [{ tag: 'ruby', content: ['歩', { tag: 'rt', content: 'ある' }, 'く'] }, ': to ', { tag: 'span', content: 'walk' }] }],
                    1,
                    ''
                ]
            ]),
            'term_meta_bank_1.json': JSON.stringify([
                ['歩く', 'freq', { reading: 'あるく', frequency: 780 }],
                ['歩く', 'pitch', { reading: 'あるく', pitches: [{ position: 2 }] }],
                ['歩く', 'pitch', { reading: 'ほく', pitches: [{ position: 1 }] }]
            ])
        });

        const imported = await db.importFile(zipPath);
        expect(imported.ok).toBe(true);
        if (imported.ok) {
            expect(imported.dictionary.name).toBe('TestYomitan');
            expect(imported.dictionary.format).toBe('yomitan');
            expect(imported.dictionary.entries).toBe(1);
        }

        const results = db.lookup('歩いた。');
        expect(results.length).toBe(1);
        expect(results[0]).toMatchObject({
            dictionaryName: 'TestYomitan',
            expression: '歩く',
            reading: 'あるく',
            meanings: ['歩く: to walk'],
            frequency: 780,
            pitch: [2]
        });
        db.close();
    });

    it('rejects unsupported and invalid dictionary files', async () => {
        const dir = makeTempDir();
        const db = new AnkiDictionaryDb(join(dir, 'dict.sqlite'));
        const txtPath = join(dir, 'bad.txt');
        writeFileSync(txtPath, 'hello');
        const badJson = join(dir, 'bad.json');
        writeFileSync(badJson, '{not json');

        expect(await db.importFile(txtPath)).toEqual({ ok: false, reason: 'unsupported' });
        expect(await db.importFile(badJson)).toEqual({ ok: false, reason: 'invalid' });
        expect(await db.importFile(join(dir, 'missing.json'))).toEqual({ ok: false, reason: 'unreadable' });
        db.close();
    });
});
