import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { MAX_SUBTITLE_BYTES } from '@shared/anime';
import {
    assToWebVtt,
    defaultSubtitleFileSystem,
    DEFAULT_SUBTITLE_LABEL,
    deleteTranslatedSubtitle,
    importedLabel,
    generatedSubtitlePath,
    hasTranslatedSubtitle,
    importedSubtitlePath,
    importSubtitle,
    listSubtitleFiles,
    listSubtitleTracks,
    nameDownloadedSubtitles,
    normalizeDownloadedSubtitles,
    resolveSubtitlePath,
    sourceLabelKey,
    sourceLabelOf,
    sourceSubtitlePath,
    sourceSubtitleToWebVtt,
    subtitleFilesOf,
    toWebVtt,
    translatedSubtitlePath,
    type SubtitleFileSystem
} from '@main/services/subtitleFiles';
import { cleanTempDirs, makeTempDir } from '../../helpers/tempDir';

afterEach(() => {
    cleanTempDirs();
});

const DIR = join('/lib', 'Naruto');
const VIDEO = join(DIR, 'Naruto Episode 1.mp4');

function memory(contents: Record<string, string>): SubtitleFileSystem & { written: Record<string, string> } {
    const written: Record<string, string> = {};
    return {
        written,
        list: (directory) => {
            return Object.keys({ ...contents, ...written })
                .filter((path) => {
                    return path.startsWith(`${directory}/`) || path.startsWith(`${directory}\\`);
                })
                .map((path) => {
                    return path.slice(directory.length + 1);
                });
        },
        read: (path) => {
            return { ...contents, ...written }[path] ?? null;
        },
        size: (path) => {
            const text = { ...contents, ...written }[path];
            return text === undefined ? null : Buffer.byteLength(text);
        },
        write: (path, content) => {
            written[path] = content;
        }
    };
}

const SRT = '1\r\n00:00:01,500 --> 00:00:03,000\r\nHello\r\n\r\n2\r\n00:00:04,5 --> 00:00:06,25\r\nBye\r\n';

describe('listSubtitleTracks', () => {
    it('gives nothing when the episode has no subtitles', () => {
        expect(listSubtitleTracks(VIDEO, memory({ [VIDEO]: 'v' }))).toEqual([]);
    });

    it('gives nothing when the folder cannot be read', () => {
        expect(listSubtitleTracks(join(makeTempDir(), 'missing', 'a.mp4'))).toEqual([]);
    });

    it('lists the default first, then the source ones by name, then the loaded ones', () => {
        const files = memory({
            [join(DIR, 'Naruto Episode 1.vtt')]: 'default',
            [join(DIR, 'Naruto Episode 1.subtitle-Spanish.vtt')]: 'es',
            [join(DIR, 'Naruto Episode 1.subtitle-Japanese.vtt')]: 'ja',
            [join(DIR, 'Naruto Episode 1.import-My file.vtt')]: 'mine'
        });
        expect(listSubtitleTracks(VIDEO, files)).toEqual([
            { id: '', label: DEFAULT_SUBTITLE_LABEL, kind: 'default' },
            { id: 'subtitle-Japanese', label: 'Japanese', kind: 'source' },
            { id: 'subtitle-Spanish', label: 'Spanish', kind: 'source' },
            { id: 'import-My file', label: 'My file', kind: 'imported' }
        ]);
    });

    it('names the default after the source subtitle that is the same text, and shows that one once', () => {
        const files = memory({
            [join(DIR, 'Naruto Episode 1.vtt')]: 'english text',
            [join(DIR, 'Naruto Episode 1.subtitle-English.vtt')]: 'english text',
            [join(DIR, 'Naruto Episode 1.subtitle-Japanese.vtt')]: 'ja'
        });
        expect(listSubtitleTracks(VIDEO, files)).toEqual([
            { id: '', label: 'English', kind: 'default' },
            { id: 'subtitle-Japanese', label: 'Japanese', kind: 'source' }
        ]);
    });

    it('keeps the default as it is when its text cannot be read', () => {
        const files = memory({ [join(DIR, 'Naruto Episode 1.vtt')]: 'x', [join(DIR, 'Naruto Episode 1.subtitle-English.vtt')]: 'x' });
        const unreadable: SubtitleFileSystem = { ...files, read: () => { return null; } };
        expect(listSubtitleTracks(VIDEO, unreadable)).toEqual([
            { id: '', label: DEFAULT_SUBTITLE_LABEL, kind: 'default' },
            { id: 'subtitle-English', label: 'English', kind: 'source' }
        ]);
    });

    it('lists only a source subtitle when there is no default file', () => {
        const files = memory({ [join(DIR, 'Naruto Episode 1.subtitle-Japanese.vtt')]: 'ja' });
        expect(listSubtitleTracks(VIDEO, files)).toEqual([{ id: 'subtitle-Japanese', label: 'Japanese', kind: 'source' }]);
    });

    it('ignores files of other episodes, other extensions and empty names', () => {
        const files = memory({
            [join(DIR, 'Naruto Episode 10.subtitle-English.vtt')]: 'x',
            [join(DIR, 'Naruto Episode 1.5.vtt')]: 'x',
            [join(DIR, 'Naruto Episode 1.subtitle-English.srt')]: 'x',
            [join(DIR, 'Naruto Episode 1.subtitle-.vtt')]: 'x',
            [join(DIR, 'Naruto Episode 1.import-.vtt')]: 'x',
            [join(DIR, 'Naruto Episode 1.other.vtt')]: 'x'
        });
        expect(listSubtitleTracks(VIDEO, files)).toEqual([]);
    });

    it('works with a video that has no extension', () => {
        const path = join(DIR, 'Episode');
        expect(listSubtitleTracks(path, memory({ [join(DIR, 'Episode.subtitle-English.vtt')]: 'x' }))).toEqual([{ id: 'subtitle-English', label: 'English', kind: 'source' }]);
    });

    it('lists what is on the disk by default', () => {
        const dir = makeTempDir();
        writeFileSync(join(dir, 'a.mp4'), 'v');
        writeFileSync(join(dir, 'a.vtt'), 'one');
        writeFileSync(join(dir, 'a.subtitle-Japanese.vtt'), 'two');
        expect(listSubtitleFiles(join(dir, 'a.mp4'))).toEqual([
            { track: { id: '', label: DEFAULT_SUBTITLE_LABEL, kind: 'default' }, path: join(dir, 'a.vtt') },
            { track: { id: 'subtitle-Japanese', label: 'Japanese', kind: 'source' }, path: join(dir, 'a.subtitle-Japanese.vtt') }
        ]);
    });
});

describe('resolveSubtitlePath', () => {
    const files = memory({
        [join(DIR, 'Naruto Episode 1.vtt')]: 'default',
        [join(DIR, 'Naruto Episode 1.subtitle-Japanese.vtt')]: 'ja'
    });

    it('finds the file of a subtitle of the episode', () => {
        expect(resolveSubtitlePath(VIDEO, 'subtitle-Japanese', files)).toBe(join(DIR, 'Naruto Episode 1.subtitle-Japanese.vtt'));
        expect(resolveSubtitlePath(VIDEO, '', files)).toBe(join(DIR, 'Naruto Episode 1.vtt'));
    });

    it('answers with the path of the default even when it is not there, so the file server can say it is missing', () => {
        expect(resolveSubtitlePath(VIDEO, '', memory({}))).toBe(join(DIR, 'Naruto Episode 1.vtt'));
    });

    it('never turns an id into a path', () => {
        expect(resolveSubtitlePath(VIDEO, 'subtitle-Korean', files)).toBeNull();
        expect(resolveSubtitlePath(VIDEO, '../../etc/passwd', files)).toBeNull();
        expect(resolveSubtitlePath(VIDEO, 'subtitle-../x', files)).toBeNull();
    });

    it('reads the disk by default', () => {
        const dir = makeTempDir();
        writeFileSync(join(dir, 'a.subtitle-Japanese.vtt'), 'ja');
        expect(resolveSubtitlePath(join(dir, 'a.mp4'), 'subtitle-Japanese')).toBe(join(dir, 'a.subtitle-Japanese.vtt'));
    });
});

describe('subtitleFilesOf', () => {
    it('lists every subtitle file of the episode and nothing else', () => {
        const files = memory({
            [VIDEO]: 'v',
            [join(DIR, 'Naruto Episode 1.vtt')]: 'a',
            [join(DIR, 'Naruto Episode 1.subtitle-Japanese.vtt')]: 'b',
            [join(DIR, 'Naruto Episode 1.import-mine.vtt')]: 'c',
            [join(DIR, 'Naruto Episode 1.other.vtt')]: 'd',
            [join(DIR, 'Naruto Episode 2.vtt')]: 'e'
        });
        expect(subtitleFilesOf(VIDEO, files)).toEqual([
            join(DIR, 'Naruto Episode 1.vtt'),
            join(DIR, 'Naruto Episode 1.subtitle-Japanese.vtt'),
            join(DIR, 'Naruto Episode 1.import-mine.vtt')
        ]);
    });
});

describe('importedLabel', () => {
    it.each([
        ['Naruto - 01.ja.srt', 'Naruto - 01.ja'],
        ['aula 日本語.vtt', 'aula 日本語'],
        ['a/b:c*.srt', 'a_b_c_'],
        ['legenda.', 'legenda'],
        ['.srt', 'srt'],
        ['...srt', 'subtitle'],
        ['.', 'subtitle'],
        ['', 'subtitle'],
        ['sem extensão', 'sem extensão'],
        [`${'x'.repeat(80)}.srt`, 'x'.repeat(60)]
    ])('turns %s into %s', (fileName, label) => {
        expect(importedLabel(fileName)).toBe(label);
    });
});

describe('importedSubtitlePath', () => {
    it('puts it next to the video, named after the video and the file', () => {
        expect(importedSubtitlePath(VIDEO, 'japonês.srt')).toBe(join(DIR, 'Naruto Episode 1.import-japonês.vtt'));
    });
});

describe('translatedSubtitlePath', () => {
    it('puts it next to the video, named after the video and the language', () => {
        expect(translatedSubtitlePath(VIDEO, 'Português')).toBe(join(DIR, 'Naruto Episode 1.translated-Português.vtt'));
    });

    it('cleans what a file name does not accept from the language', () => {
        expect(translatedSubtitlePath(VIDEO, 'pt/BR:*')).toBe(join(DIR, 'Naruto Episode 1.translated-pt_BR__.vtt'));
    });
});

describe('hasTranslatedSubtitle', () => {
    const SPANISH_FILE = join(DIR, 'Naruto Episode 1.translated-Spanish.vtt');

    it('is true when the translation into the language is next to the video', () => {
        const files = memory({ [VIDEO]: 'v', [SPANISH_FILE]: 'WEBVTT\n' });
        expect(hasTranslatedSubtitle(VIDEO, 'Spanish', files)).toBe(true);
    });

    it('is false when the episode has no subtitle at all', () => {
        expect(hasTranslatedSubtitle(VIDEO, 'Spanish', memory({ [VIDEO]: 'v' }))).toBe(false);
    });

    it('is false for a language the episode has no translation into, even when it has others', () => {
        const files = memory({ [VIDEO]: 'v', [SPANISH_FILE]: 'WEBVTT\n' });
        expect(hasTranslatedSubtitle(VIDEO, 'German', files)).toBe(false);
    });

    it('does not take a subtitle of the same language that is not a translation (the default, the source, an imported or a generated one)', () => {
        const files = memory({
            [VIDEO]: 'v',
            [join(DIR, 'Naruto Episode 1.vtt')]: 'WEBVTT\n',
            [join(DIR, 'Naruto Episode 1.subtitle-Spanish.vtt')]: 'WEBVTT\n',
            [join(DIR, 'Naruto Episode 1.imported-Spanish.vtt')]: 'WEBVTT\n',
            [join(DIR, 'Naruto Episode 1.generated-Spanish.vtt')]: 'WEBVTT\n'
        });
        expect(hasTranslatedSubtitle(VIDEO, 'Spanish', files)).toBe(false);
    });

    it('does not take the translation of another episode', () => {
        const files = memory({ [VIDEO]: 'v', [join(DIR, 'Naruto Episode 2.translated-Spanish.vtt')]: 'WEBVTT\n' });
        expect(hasTranslatedSubtitle(VIDEO, 'Spanish', files)).toBe(false);
    });

    it('looks for the file with the language cleaned the way the file is named', () => {
        const files = memory({ [VIDEO]: 'v', [join(DIR, 'Naruto Episode 1.translated-pt_BR__.vtt')]: 'WEBVTT\n' });
        expect(hasTranslatedSubtitle(VIDEO, 'pt/BR:*', files)).toBe(true);
    });

    it('is true even when the translation has the same text as the default subtitle (which then takes its name in the list)', () => {
        const files = memory({ [VIDEO]: 'v', [join(DIR, 'Naruto Episode 1.vtt')]: 'WEBVTT\n', [SPANISH_FILE]: 'WEBVTT\n' });
        expect(hasTranslatedSubtitle(VIDEO, 'Spanish', files)).toBe(true);
    });

    it('is false when the folder cannot be read', () => {
        const files: SubtitleFileSystem = { ...memory({}), list: () => { return []; } };
        expect(hasTranslatedSubtitle(VIDEO, 'Spanish', files)).toBe(false);
    });

    it('reads the real folder by default', () => {
        const directory = makeTempDir();
        const video = join(directory, 'Naruto Episode 1.mp4');
        expect(hasTranslatedSubtitle(video, 'Spanish')).toBe(false);
        writeFileSync(join(directory, 'Naruto Episode 1.translated-Spanish.vtt'), 'WEBVTT\n');
        expect(hasTranslatedSubtitle(video, 'Spanish')).toBe(true);
        expect(hasTranslatedSubtitle(video, 'German')).toBe(false);
    });
});

describe('generatedSubtitlePath', () => {
    it('puts it next to the video, named after the video and the language that is spoken', () => {
        expect(generatedSubtitlePath(VIDEO, 'Japanese')).toBe(join(DIR, 'Naruto Episode 1.generated-Japanese.vtt'));
    });

    it('cleans what a file name does not accept from the language', () => {
        expect(generatedSubtitlePath(VIDEO, 'ja/JP:*')).toBe(join(DIR, 'Naruto Episode 1.generated-ja_JP__.vtt'));
    });
});

describe('the generated subtitles of an episode', () => {
    const GENERATED = join(DIR, 'Naruto Episode 1.generated-Japanese.vtt');
    const IMPORTED = join(DIR, 'Naruto Episode 1.import-fan.vtt');
    const TRANSLATED = join(DIR, 'Naruto Episode 1.translated-Spanish.vtt');

    it('lists it after the imported ones and before the translated ones', () => {
        const files = memory({
            [VIDEO]: 'v',
            [TRANSLATED]: 'WEBVTT\n\nA',
            [GENERATED]: 'WEBVTT\n\nB',
            [IMPORTED]: 'WEBVTT\n\nC'
        });
        expect(listSubtitleTracks(VIDEO, files)).toEqual([
            { id: 'import-fan', label: 'fan', kind: 'imported' },
            { id: 'generated-Japanese', label: 'Japanese', kind: 'generated' },
            { id: 'translated-Spanish', label: 'Spanish', kind: 'translated' }
        ]);
    });

    it('does not list a file that has the prefix and no language', () => {
        const files = memory({ [VIDEO]: 'v', [join(DIR, 'Naruto Episode 1.generated-.vtt')]: 'WEBVTT\n\nA' });
        expect(listSubtitleTracks(VIDEO, files)).toEqual([]);
    });

    it('finds the file of one by its id', () => {
        const files = memory({ [VIDEO]: 'v', [GENERATED]: 'WEBVTT\n\nA' });
        expect(resolveSubtitlePath(VIDEO, 'generated-Japanese', files)).toBe(GENERATED);
    });

    it('takes it away with the video', () => {
        const files = memory({ [VIDEO]: 'v', [GENERATED]: 'WEBVTT\n\nA' });
        expect(subtitleFilesOf(VIDEO, files)).toEqual([GENERATED]);
    });
});

describe('the translated subtitles of an episode', () => {
    const TRANSLATED = join(DIR, 'Naruto Episode 1.translated-Português.vtt');
    const IMPORTED = join(DIR, 'Naruto Episode 1.import-fan.vtt');
    const SOURCE = join(DIR, 'Naruto Episode 1.subtitle-English.vtt');

    it('lists them last, after the default, source and imported ones', () => {
        const files = memory({
            [VIDEO]: 'v',
            [TRANSLATED]: 'WEBVTT\n\nA',
            [IMPORTED]: 'WEBVTT\n\nB',
            [SOURCE]: 'WEBVTT\n\nC',
            [join(DIR, 'Naruto Episode 1.vtt')]: 'WEBVTT\n\nD'
        });
        expect(listSubtitleTracks(VIDEO, files)).toEqual([
            { id: '', label: DEFAULT_SUBTITLE_LABEL, kind: 'default' },
            { id: 'subtitle-English', label: 'English', kind: 'source' },
            { id: 'import-fan', label: 'fan', kind: 'imported' },
            { id: 'translated-Português', label: 'Português', kind: 'translated' }
        ]);
    });

    it('does not list a file that has the prefix and no language', () => {
        const files = memory({ [VIDEO]: 'v', [join(DIR, 'Naruto Episode 1.translated-.vtt')]: 'WEBVTT\n\nA' });
        expect(listSubtitleTracks(VIDEO, files)).toEqual([]);
    });

    it('finds the file of one by its id', () => {
        const files = memory({ [VIDEO]: 'v', [TRANSLATED]: 'WEBVTT\n\nA' });
        expect(resolveSubtitlePath(VIDEO, 'translated-Português', files)).toBe(TRANSLATED);
    });

    it('takes them away with the video', () => {
        const files = memory({ [VIDEO]: 'v', [TRANSLATED]: 'WEBVTT\n\nA' });
        expect(subtitleFilesOf(VIDEO, files)).toEqual([TRANSLATED]);
    });
});

describe('toWebVtt', () => {
    it('keeps WebVTT as it is, with the line breaks and the byte order mark normalized', () => {
        expect(toWebVtt('﻿WEBVTT\r\n\r\n00:01.000 --> 00:02.000\r\nHi\r\n')).toBe('WEBVTT\n\n00:01.000 --> 00:02.000\nHi\n');
        expect(toWebVtt('WEBVTT')).toBe('WEBVTT');
    });

    it('converts SubRip: the comma of the times becomes a dot and the milliseconds have three digits', () => {
        expect(toWebVtt(SRT)).toBe('WEBVTT\n\n1\n00:00:01.500 --> 00:00:03.000\nHello\n\n2\n00:00:04.500 --> 00:00:06.250\nBye\n');
        expect(toWebVtt('1\n1:02:03.5 --> 1:02:04,25\nShort\n')).toBe('WEBVTT\n\n1\n01:02:03.500 --> 01:02:04.250\nShort\n');
    });

    it('does not touch commas in the text of a cue', () => {
        expect(toWebVtt('1\n00:00:01,000 --> 00:00:02,000\nWell, 00:00:09,123 later\n')).toBe('WEBVTT\n\n1\n00:00:01.000 --> 00:00:02.000\nWell, 00:00:09,123 later\n');
    });

    it('gives null for what is not a subtitle', () => {
        expect(toWebVtt('just some text')).toBeNull();
        expect(toWebVtt('')).toBeNull();
        expect(toWebVtt('WEBVTTX\nnope')).toBeNull();
        expect(toWebVtt('[Script Info]\nDialogue: 0,0:00:01.00,0:00:02.00')).toBeNull();
    });
});

describe('importSubtitle', () => {
    const CHOSEN = join('/home', 'user', 'ja.srt');

    function setup(chosen: string | null, contents: Record<string, string> = { [CHOSEN]: SRT }) {
        const files = memory({ [VIDEO]: 'v', ...contents });
        const chooseFile = vi.fn(async () => {
            return chosen;
        });
        return { files, chooseFile, run: () => { return importSubtitle(VIDEO, { chooseFile, files }); } };
    }

    it('saves the file next to the video as WebVTT and says which subtitle it is', async () => {
        const { files, chooseFile, run } = setup(CHOSEN);
        const target = join(DIR, 'Naruto Episode 1.import-ja.vtt');
        expect(await run()).toEqual({
            ok: true,
            tracks: [{ id: 'import-ja', label: 'ja', kind: 'imported' }],
            imported: { id: 'import-ja', label: 'ja', kind: 'imported' }
        });
        expect(chooseFile).toHaveBeenCalledTimes(1);
        expect(files.written).toEqual({ [target]: 'WEBVTT\n\n1\n00:00:01.500 --> 00:00:03.000\nHello\n\n2\n00:00:04.500 --> 00:00:06.250\nBye\n' });
    });

    it('lists the loaded subtitle with the ones the episode already has', async () => {
        const { run } = setup(CHOSEN, { [CHOSEN]: 'WEBVTT\n', [join(DIR, 'Naruto Episode 1.subtitle-English.vtt')]: 'en' });
        const result = await run();
        expect(result).toMatchObject({ ok: true, imported: { id: 'import-ja' } });
        expect(result.ok && result.tracks.map((track) => { return track.id; })).toEqual(['subtitle-English', 'import-ja']);
    });

    it('replaces a subtitle loaded before with the same file name', async () => {
        const { files, run } = setup(CHOSEN, { [CHOSEN]: SRT, [join(DIR, 'Naruto Episode 1.import-ja.vtt')]: 'old' });
        await run();
        expect(files.written[join(DIR, 'Naruto Episode 1.import-ja.vtt')]).toContain('Hello');
    });

    it('does nothing when the user gives up', async () => {
        const { files, run } = setup(null);
        expect(await run()).toEqual({ ok: false, reason: 'cancelled' });
        expect(files.written).toEqual({});
    });

    it.each(['/home/user/sub.ass', '/home/user/sub.txt', '/home/user/sub'])('refuses %s, which is not a .vtt or .srt', async (chosen) => {
        const { files, run } = setup(chosen, { [chosen]: SRT });
        expect(await run()).toEqual({ ok: false, reason: 'unsupported' });
        expect(files.written).toEqual({});
    });

    it('accepts the extensions in capitals', async () => {
        const chosen = '/home/user/SUB.SRT';
        const { run } = setup(chosen, { [chosen]: SRT });
        expect(await run()).toMatchObject({ ok: true });
    });

    it('refuses a file that is not there or cannot be read', async () => {
        expect(await setup(CHOSEN, {}).run()).toEqual({ ok: false, reason: 'unreadable' });
        const { files, chooseFile } = setup(CHOSEN);
        const noText: SubtitleFileSystem = { ...files, read: () => { return null; } };
        expect(await importSubtitle(VIDEO, { chooseFile, files: noText })).toEqual({ ok: false, reason: 'unreadable' });
    });

    it('refuses a file that is too large, without reading it', async () => {
        const { files, chooseFile } = setup(CHOSEN);
        const read = vi.fn(() => { return 'x'; });
        const big: SubtitleFileSystem = { ...files, size: () => { return MAX_SUBTITLE_BYTES + 1; }, read };
        expect(await importSubtitle(VIDEO, { chooseFile, files: big })).toEqual({ ok: false, reason: 'too-large' });
        expect(read).not.toHaveBeenCalled();
    });

    it('accepts a file of exactly the largest size', async () => {
        const { files, chooseFile } = setup(CHOSEN);
        const limit: SubtitleFileSystem = { ...files, size: () => { return MAX_SUBTITLE_BYTES; } };
        expect(await importSubtitle(VIDEO, { chooseFile, files: limit })).toMatchObject({ ok: true });
    });

    it('refuses a file whose text is not a subtitle', async () => {
        const { files, run } = setup(CHOSEN, { [CHOSEN]: 'not a subtitle at all' });
        expect(await run()).toEqual({ ok: false, reason: 'unsupported' });
        expect(files.written).toEqual({});
    });

    it('says so when the copy cannot be written', async () => {
        const { files, chooseFile } = setup(CHOSEN);
        const readOnly: SubtitleFileSystem = { ...files, write: () => { throw new Error('EACCES'); } };
        expect(await importSubtitle(VIDEO, { chooseFile, files: readOnly })).toEqual({ ok: false, reason: 'unreadable' });
    });

    it('says so when the copy is not found after being written', async () => {
        const { files, chooseFile } = setup(CHOSEN);
        const lost: SubtitleFileSystem = { ...files, write: () => { return undefined; } };
        expect(await importSubtitle(VIDEO, { chooseFile, files: lost })).toEqual({ ok: false, reason: 'unreadable' });
    });

    it('works on the disk by default', async () => {
        const dir = makeTempDir();
        const video = join(dir, 'a.mp4');
        const source = join(dir, 'ja.srt');
        writeFileSync(video, 'v');
        writeFileSync(source, SRT);
        const result = await importSubtitle(video, { chooseFile: async () => { return source; } });
        expect(result).toMatchObject({ ok: true, imported: { id: 'import-ja' } });
        expect(readFileSync(join(dir, 'a.import-ja.vtt'), 'utf-8')).toContain('00:00:01.500 --> 00:00:03.000');
    });
});

describe('defaultSubtitleFileSystem', () => {
    it('reads, measures, lists and writes files, creating the folder it writes into', () => {
        const dir = makeTempDir();
        const file = join(dir, 'nested', 'a.vtt');
        defaultSubtitleFileSystem.write(file, 'text');
        expect(existsSync(file)).toBe(true);
        expect(defaultSubtitleFileSystem.read(file)).toBe('text');
        expect(defaultSubtitleFileSystem.size(file)).toBe(4);
        expect(defaultSubtitleFileSystem.list(join(dir, 'nested'))).toEqual(['a.vtt']);
    });

    it('answers for what is not there', () => {
        const dir = makeTempDir();
        expect(defaultSubtitleFileSystem.read(join(dir, 'missing'))).toBeNull();
        expect(defaultSubtitleFileSystem.size(join(dir, 'missing'))).toBeNull();
        expect(defaultSubtitleFileSystem.size(dir)).toBeNull();
        expect(defaultSubtitleFileSystem.list(join(dir, 'missing'))).toEqual([]);
    });
});

describe('the labels of the subtitles of the source', () => {
    it('turns what a file name does not accept into "_" and drops the spaces at the end, as the patch of ani-cli does', () => {
        expect(sourceLabelOf('English')).toBe('English');
        expect(sourceLabelOf('Portuguese - Brazil (CC)')).toBe('Portuguese - Brazil (CC)');
        expect(sourceLabelOf('English / SDH: 2')).toBe('English _ SDH_ 2');
        expect(sourceLabelOf('English   ')).toBe('English');
        expect(sourceLabelOf('日本語')).toBe('日本語');
        expect(sourceLabelOf('中文（繁体）')).toBe('中文（繁体）');
        expect(sourceLabelOf('Tiếng Việt')).toBe('Tiếng Việt');
        expect(sourceLabelOf('ภาษาไทย')).toBe('ภาษาไทย');
        expect(sourceLabelOf('a.b_c-d')).toBe('a.b_c-d');
    });

    it('tells two labels apart by their name, not by the case nor by how many "_" the same name has', () => {
        expect(sourceLabelKey('English')).toBe(sourceLabelKey('english'));
        expect(sourceLabelKey('中文（繁体）')).not.toBe(sourceLabelKey('中文（简体）'));
        expect(sourceLabelKey('Español')).toBe(sourceLabelKey('ESPAN\u0303OL'));
        expect(sourceLabelKey('English')).not.toBe(sourceLabelKey('Spanish'));
        expect(sourceLabelKey('English  ')).toBe(sourceLabelKey('English'));
    });

    it('names the file after the video, with the prefix of the source and the cleaned label', () => {
        expect(sourceSubtitlePath(VIDEO, 'Portuguese - Brazil')).toBe(join(DIR, 'Naruto Episode 1.subtitle-Portuguese - Brazil.vtt'));
        expect(sourceSubtitlePath(VIDEO, 'a/b')).toBe(join(DIR, 'Naruto Episode 1.subtitle-a_b.vtt'));
        expect(sourceSubtitlePath(VIDEO, '../../x')).toBe(join(DIR, 'Naruto Episode 1.subtitle-.._.._x.vtt'));
    });

    it('is a path that the list of the subtitles of the episode finds again, under the same label', () => {
        const path = sourceSubtitlePath(VIDEO, 'Portuguese - Brazil');
        const files = memory({ [path]: 'WEBVTT' });
        expect(listSubtitleTracks(VIDEO, files)).toEqual([{ id: 'subtitle-Portuguese - Brazil', label: 'Portuguese - Brazil', kind: 'source' }]);
    });
});

describe('deleteTranslatedSubtitle', () => {
    it('deletes an existing translated subtitle and returns the remaining tracks', () => {
        const directory = makeTempDir();
        const video = join(directory, 'Naruto Episode 1.mp4');
        const source = join(directory, 'Naruto Episode 1.subtitle-English.vtt');
        const translated = join(directory, 'Naruto Episode 1.translated-Spanish.vtt');
        writeFileSync(video, 'v');
        writeFileSync(source, 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHi\n');
        writeFileSync(translated, 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHola\n');

        const result = deleteTranslatedSubtitle(video, 'translated-Spanish');
        expect(result).toEqual({ ok: true, tracks: [{ id: 'subtitle-English', label: 'English', kind: 'source' }] });
        expect(existsSync(translated)).toBe(false);
        expect(existsSync(source)).toBe(true);
    });

    it('refuses to delete non-translated tracks and reports not-found when missing', () => {
        const source = join(DIR, 'Naruto Episode 1.subtitle-English.vtt');
        const imported = join(DIR, 'Naruto Episode 1.import-fan.vtt');
        const files = memory({ [VIDEO]: 'v', [source]: 'WEBVTT\n', [imported]: 'WEBVTT\n' });

        expect(deleteTranslatedSubtitle(VIDEO, 'subtitle-English', files)).toEqual({ ok: false, reason: 'not-found' });
        expect(deleteTranslatedSubtitle(VIDEO, 'import-fan', files)).toEqual({ ok: false, reason: 'not-found' });
        expect(deleteTranslatedSubtitle(VIDEO, 'translated-Missing', files)).toEqual({ ok: false, reason: 'not-found' });
    });

    it('returns unreadable when deleting the file throws', () => {
        const translated = join(DIR, 'Naruto Episode 1.translated-Spanish.vtt');
        const files: SubtitleFileSystem = {
            ...memory({ [VIDEO]: 'v', [translated]: 'WEBVTT\n' }),
            remove: () => {
                throw new Error('EACCES');
            }
        };
        expect(deleteTranslatedSubtitle(VIDEO, 'translated-Spanish', files)).toEqual({ ok: false, reason: 'unreadable' });
    });
});

describe('assToWebVtt, sourceSubtitleToWebVtt, and normalizeDownloadedSubtitles', () => {
    const ASS = [
        '[Script Info]',
        'ScriptType: v4.00+',
        '',
        '[Events]',
        'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
        'Dialogue: 0,0:00:01.25,0:00:03.50,Default,,0,0,0,,{\\pos(960,980)\\i1}Hello, world\\NLine 2{\\i0}',
        'Dialogue: 0,0:00:04.00,0:00:05.00,Sign,,0,0,0,,{\\p1}m 0 0 l 100 0 100 100{\\p0}',
        'Dialogue: 0,0:01:02.05,0:01:05.99,Default,,0,0,0,,Spaces\\hkept'
    ].join('\r\n');

    it('converts ASS/SSA events to WebVTT, preserving commas, converting line breaks and stripping override tags and drawings', () => {
        expect(assToWebVtt(ASS)).toBe('WEBVTT\n\n00:00:01.250 --> 00:00:03.500\nHello, world\nLine 2\n\n00:01:02.050 --> 00:01:05.990\nSpaces kept\n');
    });

    it('returns null for invalid or empty ASS input', () => {
        expect(assToWebVtt('not ass')).toBeNull();
        expect(assToWebVtt('[Script Info]\nDialogue: 0,0:00:01.00,0:00:02.00')).toBeNull();
    });

    it('converts VTT, SRT, and ASS via sourceSubtitleToWebVtt', () => {
        expect(sourceSubtitleToWebVtt('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHi\n')).toBe('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHi\n');
        expect(sourceSubtitleToWebVtt('1\n00:00:01,000 --> 00:00:02,000\nHi\n')).toBe('WEBVTT\n\n1\n00:00:01.000 --> 00:00:02.000\nHi\n');
        expect(sourceSubtitleToWebVtt(ASS)).toBe('WEBVTT\n\n00:00:01.250 --> 00:00:03.500\nHello, world\nLine 2\n\n00:01:02.050 --> 00:01:05.990\nSpaces kept\n');
        expect(sourceSubtitleToWebVtt('garbage')).toBeNull();
    });

    it('normalizes downloaded ASS and SRT files on disk to WebVTT while leaving existing WebVTT, unreadable, and oversized files untouched, and deletes what is no subtitle', () => {
        const defaultVtt = join(DIR, 'Naruto Episode 1.vtt');
        const assTrack = join(DIR, 'Naruto Episode 1.subtitle-English.vtt');
        const srtTrack = join(DIR, 'Naruto Episode 1.subtitle-Spanish.vtt');
        const vttTrack = join(DIR, 'Naruto Episode 1.subtitle-Portuguese.vtt');
        const badTrack = join(DIR, 'Naruto Episode 1.subtitle-French.vtt');
        const hugeTrack = join(DIR, 'Naruto Episode 1.subtitle-German.vtt');
        const missingTrack = join(DIR, 'Naruto Episode 1.subtitle-Italian.vtt');
        const baseFiles = memory({
            [VIDEO]: 'v',
            [defaultVtt]: ASS,
            [assTrack]: ASS,
            [srtTrack]: SRT,
            [vttTrack]: 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nOi\n',
            [badTrack]: '<html>403 Forbidden</html>',
            [hugeTrack]: `${ASS}${'a'.repeat(MAX_SUBTITLE_BYTES)}`,
            [missingTrack]: ASS
        });
        const readSpy = vi.fn((path: string) => {
            return path === missingTrack ? null : baseFiles.read(path);
        });
        const remove = vi.fn();
        const files: SubtitleFileSystem & { written: Record<string, string> } = { ...baseFiles, read: readSpy, remove };

        normalizeDownloadedSubtitles(VIDEO, files);

        expect(files.written[defaultVtt]).toBe('WEBVTT\n\n00:00:01.250 --> 00:00:03.500\nHello, world\nLine 2\n\n00:01:02.050 --> 00:01:05.990\nSpaces kept\n');
        expect(files.written[assTrack]).toBe('WEBVTT\n\n00:00:01.250 --> 00:00:03.500\nHello, world\nLine 2\n\n00:01:02.050 --> 00:01:05.990\nSpaces kept\n');
        expect(files.written[srtTrack]).toBe('WEBVTT\n\n1\n00:00:01.500 --> 00:00:03.000\nHello\n\n2\n00:00:04.500 --> 00:00:06.250\nBye\n');
        expect(files.written[vttTrack]).toBeUndefined();
        expect(files.written[badTrack]).toBeUndefined();
        expect(files.written[hugeTrack]).toBeUndefined();
        expect(files.written[missingTrack]).toBeUndefined();
        expect(readSpy).not.toHaveBeenCalledWith(hugeTrack);
        expect(remove.mock.calls).toEqual([[badTrack]]);
    });

    it('handles ASS edge cases: blank line collapse, HTML escaping, case-insensitive headers, custom Format order, 3-digit ms, and invalid timestamps', () => {
        const edge = [
            '  [EVENTS]',
            'format: Text, Start, End, Layer',
            'dialogue: <sigh> & A\\N\\N  \\NB,0:00:01.125,0:00:02.50,0',
            'dialogue: bad,invalid,0:00:03.00,0',
            'dialogue: {\\an8},0:00:03.00,0:00:04.00,0'
        ].join('\n');
        expect(assToWebVtt(edge)).toBe('WEBVTT\n\n00:00:01.125 --> 00:00:02.500\n&lt;sigh> &amp; A\nB\n');
    });
});

describe('subtitles a source sends broken', () => {
    const HEADER = '[Script Info]\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n';

    function timed(text: string): { result: string | null; milliseconds: number } {
        const start = performance.now();
        const result = sourceSubtitleToWebVtt(text);
        return { result, milliseconds: performance.now() - start };
    }

    it.each([
        ['nothing but empty lines', '\n'.repeat(100_000), null],
        ['nothing but spaces', ' '.repeat(100_000), null],
        ['a line of braces that never close', `${HEADER}Dialogue: 0,0:00:01.00,0:00:02.00,D,,0,0,0,,${'{'.repeat(100_000)}`, `WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n${'{'.repeat(100_000)}\n`],
        ['a brace with drawings that never close', `${HEADER}Dialogue: 0,0:00:01.00,0:00:02.00,D,,0,0,0,,{${'\\p1'.repeat(30_000)}`, `WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n{${'\\p1'.repeat(30_000)}\n`]
    ])('are read quickly: %s', (_case, text, expected) => {
        const { result, milliseconds } = timed(text);
        expect(result === expected).toBe(true);
        expect(milliseconds).toBeLessThan(500);
    });

    it('still drops the tags and the drawings of a good one', () => {
        const line = (text: string): string => {
            return `Dialogue: 0,0:00:01.00,0:00:02.00,D,,0,0,0,,${text}\n`;
        };
        expect(sourceSubtitleToWebVtt(`${HEADER}${line('{\\i1}Hi{\\i0} {a}there')}${line('{\\an7\\p1}m 0 0 l 1 1{\\p0}')}`)).toBe('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHi there\n');
    });

    it('do not stop the others when one cannot be written', () => {
        const srt = '1\n00:00:01,000 --> 00:00:02,000\nHi\n';
        const written: string[] = [];
        normalizeDownloadedSubtitles('/a/E.mp4', {
            list: () => {
                return ['E.subtitle-A.vtt', 'E.subtitle-B.vtt'];
            },
            read: () => {
                return srt;
            },
            size: () => {
                return srt.length;
            },
            write: (path) => {
                if (path.includes('subtitle-A')) {
                    throw new Error('EACCES');
                }
                written.push(basename(path));
            }
        });
        expect(written).toEqual(['E.subtitle-B.vtt']);
    });
});

describe('the subtitles of a download on the disk', () => {
    function downloaded(contents: Record<string, string | Buffer>): { directory: string; video: string; names: () => string[]; text: (name: string) => string } {
        const directory = makeTempDir();
        Object.entries(contents).forEach(([name, content]) => {
            writeFileSync(join(directory, name), content);
        });
        return {
            directory,
            video: join(directory, 'E.mp4'),
            names: () => {
                return readdirSync(directory).sort();
            },
            text: (name) => {
                return readFileSync(join(directory, name), 'utf-8');
            }
        };
    }
    const vtt = (text: string): string => {
        return `WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n${text}\n`;
    };

    it('get the names of the list, in any alphabet, and one never takes the place of another', () => {
        const { video, names, text } = downloaded({
            'E.subtitles.tsv': '1\t中文（繁体）\n2\t中文（简体）\n3\tEnglish\n4\tEnglish\n5\tภาษาไทย\n6\tA/B: "C"\n7\tNot saved\nbroken\n',
            ...Object.fromEntries(['traditional', 'simplified', 'full', 'signs', 'thai', 'odd'].map((content, position) => {
                return [`E.subtitle-${String(position + 1)}.vtt`, content];
            })),
            'E.subtitle-9.vtt': 'left by an earlier try',
            'E.import-mine.vtt': 'mine'
        });
        nameDownloadedSubtitles(video);
        expect(names()).toEqual(['E.import-mine.vtt', 'E.subtitle-A_B_ _C_.vtt', 'E.subtitle-English (2).vtt', 'E.subtitle-English.vtt', 'E.subtitle-ภาษาไทย.vtt', 'E.subtitle-中文（简体）.vtt', 'E.subtitle-中文（繁体）.vtt'].sort());
        expect(text('E.subtitle-中文（繁体）.vtt')).toBe('traditional');
        expect(text('E.subtitle-中文（简体）.vtt')).toBe('simplified');
        expect(text('E.subtitle-English.vtt')).toBe('full');
        expect(text('E.subtitle-English (2).vtt')).toBe('signs');
    });

    it('stay as they are without a list', () => {
        const { video, names } = downloaded({ 'E.subtitle-1.vtt': 'x' });
        nameDownloadedSubtitles(video);
        expect(names()).toEqual(['E.subtitle-1.vtt']);
    });

    it('keep their accents when they come in an old encoding, and are left alone when it is not known', () => {
        const srt = '1\n00:00:01,000 --> 00:00:02,000\n';
        const russian = Buffer.concat([Buffer.from(srt), Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2, 0xec, 0xe8, 0xf0, 0xcf, 0xf0])]);
        const { directory, video, text } = downloaded({
            'E.subtitle-Portuguese.vtt': Buffer.from(`${srt}Não é ação, mas está bem\n`, 'latin1'),
            'E.subtitle-French.vtt': Buffer.from(vtt('Déjà vu, mon ami'), 'latin1'),
            'E.subtitle-Russian.vtt': russian
        });
        normalizeDownloadedSubtitles(video);
        expect(text('E.subtitle-Portuguese.vtt')).toBe('WEBVTT\n\n1\n00:00:01.000 --> 00:00:02.000\nNão é ação, mas está bem\n');
        expect(text('E.subtitle-French.vtt')).toBe(vtt('Déjà vu, mon ami'));
        expect(readFileSync(join(directory, 'E.subtitle-Russian.vtt'))).toEqual(russian);
    });

    it('are deleted when they are no subtitle, so they can be looked for again, but never the ones of the user', () => {
        const page = '<html>403 Forbidden</html>';
        const { video, names } = downloaded({ 'E.vtt': page, 'E.subtitle-English.vtt': page, 'E.import-mine.vtt': page, 'E.generated-English.vtt': page, 'E.translated-Portuguese.vtt': page });
        normalizeDownloadedSubtitles(video);
        expect(names()).toEqual(['E.generated-English.vtt', 'E.import-mine.vtt', 'E.translated-Portuguese.vtt']);
    });
});
