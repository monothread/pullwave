import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
import { MAX_LOCAL_PAGES } from '@main/services/manga/localPages';
import { parseManifest } from '@main/services/manga/mangaTranslationManifest';
import { MangaTranslationStore, type TranslatedChapter } from '@main/services/manga/mangaTranslationStore';
import { MangaTranslationWork } from '@main/services/manga/mangaTranslationWork';
import { cleanTempDirs, makeTempDir } from '../../../helpers/tempDir';

const MEGABYTE = 1024 * 1024;

interface HostileEntry {
    name: string;
    content: Buffer;
    flags?: number;
    method?: number;
    declaredSize?: number;
    alsoNamed?: string[];
}

function hostileZip(entries: readonly HostileEntry[]): Buffer {
    const locals: Buffer[] = [];
    const centrals: Buffer[] = [];
    let offset = 0;
    let count = 0;
    entries.forEach(({ name, content, flags = 0, method = 8, declaredSize = content.length, alsoNamed = [] }) => {
        const data = deflateRawSync(content, { level: 9 });
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(flags, 6);
        local.writeUInt16LE(method, 8);
        local.writeUInt32LE(crc32(content), 14);
        local.writeUInt32LE(data.length, 18);
        local.writeUInt32LE(declaredSize, 22);
        local.writeUInt16LE(Buffer.byteLength(name), 26);
        locals.push(local, Buffer.from(name), data);
        [name, ...alsoNamed].forEach((shown) => {
            const central = Buffer.alloc(46);
            central.writeUInt32LE(0x02014b50, 0);
            central.writeUInt16LE(20, 4);
            central.writeUInt16LE(20, 6);
            central.writeUInt16LE(flags, 8);
            central.writeUInt16LE(method, 10);
            central.writeUInt32LE(crc32(content), 16);
            central.writeUInt32LE(data.length, 20);
            central.writeUInt32LE(declaredSize, 24);
            central.writeUInt16LE(Buffer.byteLength(shown), 28);
            central.writeUInt32LE(offset, 42);
            centrals.push(central, Buffer.from(shown));
            count += 1;
        });
        offset += 30 + Buffer.byteLength(name) + data.length;
    });
    const directory = Buffer.concat(centrals);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(count, 8);
    end.writeUInt16LE(count, 10);
    end.writeUInt32LE(directory.length, 12);
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, directory, end]);
}

function manifestOf(pageCount: number, line = ''): Buffer {
    const pages = Array.from({ length: pageCount }, (_unused, index) => {
        return { index, hash: 'h', hasOverlay: true, kept: 0, savedAt: 1, lines: [{ source: line, text: line }] };
    });
    return Buffer.from(JSON.stringify({ complete: true, pages }));
}

function setup(zip: Buffer) {
    const folder = join(makeTempDir(), 'manga');
    const workRoot = join(makeTempDir(), 'translations');
    mkdirSync(folder);
    const chapter: TranslatedChapter = { id: 1, path: join(folder, 'a.cbz'), language: 'English' };
    writeFileSync(chapter.path, 'original');
    writeFileSync(`${chapter.path}.english.translation`, zip);
    return { store: new MangaTranslationStore(new MangaTranslationWork(workRoot)), chapter, workRoot, folder };
}

afterEach(() => {
    cleanTempDirs();
});

describe('a .translation file made by someone else', () => {
    const manifest = manifestOf(1);

    it.each([
        ['encrypted', hostileZip([{ name: 'translation.json', content: manifest, flags: 1 }])],
        ['strongly encrypted', hostileZip([{ name: 'translation.json', content: manifest, flags: 0x41 }])],
        ['of unknown compression', hostileZip([{ name: 'translation.json', content: manifest, method: 99 }])],
        ['larger than declared', hostileZip([{ name: 'translation.json', content: manifest, declaredSize: 10 }])],
        ['smaller than declared', hostileZip([{ name: 'translation.json', content: manifest, declaredSize: 1000 }])],
        ['declared huge', hostileZip([{ name: 'translation.json', content: manifest, declaredSize: 0xfffffff0 }])],
        ['with a path that leaves the folder', hostileZip([{ name: '../../evil', content: manifest }, { name: 'translation.json', content: manifest }])],
        ['with an absolute path', hostileZip([{ name: '/tmp/evil', content: manifest }, { name: 'translation.json', content: manifest }])],
        ['cut', hostileZip([{ name: 'translation.json', content: manifest }]).subarray(0, 60)],
        ['with JSON of another shape', hostileZip([{ name: 'translation.json', content: Buffer.from('{"complete":true,"pages":[{"index":-1}]}') }])],
        ['with __proto__', hostileZip([{ name: 'translation.json', content: Buffer.from('{"__proto__":{"complete":true,"pages":[]}}') }])]
    ])('is ignored when it is %s', async (_name, zip) => {
        const { store, chapter, workRoot } = setup(zip);
        await expect(store.list([chapter])).resolves.toEqual([]);
        await expect(store.open(chapter)).resolves.toEqual({ complete: false, pages: [] });
        expect(() => {
            return readdirSync(workRoot);
        }).toThrow('ENOENT');
    });

    it('is not unpacked when its pictures take more than the file itself', async () => {
        const pageCount = 6;
        const names = Array.from({ length: pageCount }, (_unused, index) => {
            return `${String(index + 1).padStart(4, '0')}.png`;
        });
        const zip = hostileZip([{ name: 'translation.json', content: manifestOf(pageCount) }, { name: names[0] as string, content: Buffer.alloc(50 * MEGABYTE), alsoNamed: names.slice(1) }]);
        const { store, chapter, workRoot } = setup(zip);
        await expect(store.open(chapter)).resolves.toEqual({ complete: false, pages: [] });
        expect(existsSync(join(workRoot, '1'))).toBe(false);
    });

    it.each([
        ['repeated', [0, 1, 0]],
        ['beyond the most a chapter can have', [MAX_LOCAL_PAGES]]
    ])('is ignored when its pages are %s', async (_name, indexes) => {
        const pages = indexes.map((index) => {
            return { index, hash: '', hasOverlay: true, kept: 0, savedAt: 0, lines: [] };
        });
        const { store, chapter } = setup(hostileZip([{ name: 'translation.json', content: Buffer.from(JSON.stringify({ complete: true, pages })) }]));
        await expect(store.list([chapter])).resolves.toEqual([]);
    });

    it('is ignored when it lists more pages than a chapter can have', () => {
        const page = { index: 0, hash: '', hasOverlay: true, kept: 0, savedAt: 0, lines: [] };
        expect(parseManifest(JSON.stringify({ complete: true, pages: new Array(MAX_LOCAL_PAGES + 1).fill(page) }))).toBeNull();
    });

    it('leaves the chapter alone', () => {
        const { chapter } = setup(hostileZip([{ name: 'translation.json', content: manifest }]));
        expect(readFileSync(chapter.path, 'utf-8')).toBe('original');
    });
});
