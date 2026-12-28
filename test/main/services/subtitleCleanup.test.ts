import { join } from 'node:path';
import {
    alignReferenceCues,
    cleanAssEscapes,
    cleanTranscribedCues,
    findReferenceSubtitle,
    foreignLeakageIndicesOf,
    isCjkLanguage,
    isForeignLeakageCue,
    normalizeCjkPunctuation,
    parseTimingBounds
} from '@main/services/subtitleCleanup';
import type { SubtitleFileSystem } from '@main/services/subtitleFiles';
import type { VttCue } from '@main/services/vttCues';

const DIR = join('/lib', 'Apothecary');
const VIDEO = join(DIR, 'Apothecary Episode 1.mp4');

function memoryFiles(contents: Record<string, string>): SubtitleFileSystem {
    return {
        list: (directory) => {
            return Object.keys(contents)
                .filter((path) => {
                    return path.startsWith(`${directory}/`) || path.startsWith(`${directory}\\`);
                })
                .map((path) => {
                    return path.slice(directory.length + 1);
                });
        },
        read: (path) => {
            return contents[path] ?? null;
        },
        size: (path) => {
            const text = contents[path];
            return text === undefined ? null : Buffer.byteLength(text);
        },
        write: () => {
            return undefined;
        }
    };
}

describe('isCjkLanguage', () => {
    it.each([
        ['Japanese', true],
        ['Chinese', true],
        ['Korean', true],
        ['English', false],
        ['Portuguese', false],
        ['Portuguese (Brazil)', false],
        ['Spanish', false]
    ] as const)('classifies %s as CJK = %s', (language, expected) => {
        expect(isCjkLanguage(language)).toBe(expected);
    });
});

describe('normalizeCjkPunctuation', () => {
    it('converts ASCII question and exclamation marks to fullwidth and trims stray spaces before CJK punctuation', () => {
        expect(normalizeCjkPunctuation('  ちゃんとご飯食べてる? ')).toBe('ちゃんとご飯食べてる？');
        expect(normalizeCjkPunctuation('まさか人さらい!?')).toBe('まさか人さらい！？');
        expect(normalizeCjkPunctuation('本当?!')).toBe('本当？！');
        expect(normalizeCjkPunctuation('ダメ !')).toBe('ダメ！');
        expect(normalizeCjkPunctuation('「 こんにちは 。」')).toBe('「こんにちは。」');
    });
});

describe('cleanAssEscapes', () => {
    it('replaces unescaped ASS hard-space escapes with spaces and keeps doubled backslashes', () => {
        expect(cleanAssEscapes('Hello\\hworld\\h!')).toBe('Hello world !');
        expect(cleanAssEscapes('\\hstart')).toBe(' start');
        expect(cleanAssEscapes('keep\\\\h')).toBe('keep\\\\h');
    });
});

describe('foreignLeakageIndicesOf', () => {
    it('returns 1-based indices of Latin-only cues in CJK audio ignoring HTML tags', () => {
        expect(foreignLeakageIndicesOf(['こんにちは', 'Where?', '   ', 'OK!', '<span>…</span>'], 'Japanese')).toEqual([2, 4]);
        expect(foreignLeakageIndicesOf(['Hello', 'World'], 'English')).toEqual([]);
    });
});

describe('isForeignLeakageCue', () => {
    it('detects Latin-only words in CJK audio and ignores legitimate CJK lines, empty lines, and non-CJK audio', () => {
        expect(isForeignLeakageCue('Where?', 'Japanese')).toBe(true);
        expect(isForeignLeakageCue('Where？', 'Japanese')).toBe(true);
        expect(isForeignLeakageCue('Thank you for watching.', 'Japanese')).toBe(true);
        expect(isForeignLeakageCue('OK', 'Japanese')).toBe(true);
        expect(isForeignLeakageCue('A', 'Japanese')).toBe(false);
        expect(isForeignLeakageCue('TVを見た', 'Japanese')).toBe(false);
        expect(isForeignLeakageCue('こんにちは', 'Japanese')).toBe(false);
        expect(isForeignLeakageCue('   ', 'Japanese')).toBe(false);
        expect(isForeignLeakageCue('Where?', 'English')).toBe(false);
    });
});

describe('cleanTranscribedCues', () => {
    it('normalizes CJK punctuation, removes blank lines, and drops empty cues while preserving timing and id', () => {
        const cues: VttCue[] = [
            { id: '1', timing: '00:00:01.000 --> 00:00:02.000', text: '  大丈夫?\n\n  うん! ' },
            { id: '2', timing: '00:00:02.000 --> 00:00:03.000', text: '   \n\t  ' },
            { id: null, timing: '00:00:03.000 --> 00:00:04.000', text: 'おしろいは毒。' }
        ];
        expect(cleanTranscribedCues(cues, 'Japanese')).toEqual([
            { id: '1', timing: '00:00:01.000 --> 00:00:02.000', text: '大丈夫？\nうん！' },
            { id: null, timing: '00:00:03.000 --> 00:00:04.000', text: 'おしろいは毒。' }
        ]);
    });

    it('keeps ASCII punctuation intact for non-CJK languages', () => {
        const cues: VttCue[] = [
            { id: null, timing: '00:00:01.000 --> 00:00:02.000', text: '  Are you sure?  ' },
            { id: null, timing: '00:00:02.000 --> 00:00:03.000', text: '' }
        ];
        expect(cleanTranscribedCues(cues, 'English')).toEqual([
            { id: null, timing: '00:00:01.000 --> 00:00:02.000', text: 'Are you sure?' }
        ]);
    });
});

describe('parseTimingBounds', () => {
    it('parses HH:MM:SS.mmm and MM:SS.mmm ranges and rejects invalid or reversed ranges', () => {
        expect(parseTimingBounds('00:01:02.500 --> 00:01:05.750 align:start')).toEqual({ start: 62.5, end: 65.75 });
        expect(parseTimingBounds('02:03.100 --> 02:04.200')).toEqual({ start: 123.1, end: 124.2 });
        expect(parseTimingBounds('00:00:05.000 --> 00:00:04.000')).toBeNull();
        expect(parseTimingBounds('invalid')).toBeNull();
    });
});

describe('findReferenceSubtitle', () => {
    it('prefers English over Portuguese and skips same-language, generated, imported, and translated tracks', () => {
        const files = memoryFiles({
            [VIDEO]: 'v',
            [join(DIR, 'Apothecary Episode 1.generated-Japanese.vtt')]: 'WEBVTT\n\n00:01.000 --> 00:02.000\ngen\n',
            [join(DIR, 'Apothecary Episode 1.subtitle-Japanese.vtt')]: 'WEBVTT\n\n00:01.000 --> 00:02.000\njp\n',
            [join(DIR, 'Apothecary Episode 1.subtitle-French.vtt')]: 'WEBVTT\n\n00:01.000 --> 00:02.000\nfr\n',
            [join(DIR, 'Apothecary Episode 1.subtitle-Portuguese (- Portuguese(Brazil)).vtt')]: 'WEBVTT\n\n00:01.000 --> 00:02.000\npt\n',
            [join(DIR, 'Apothecary Episode 1.subtitle-English.vtt')]: 'WEBVTT\n\n00:01.000 --> 00:02.000\n<b>Hello</b>\n'
        });
        expect(findReferenceSubtitle(VIDEO, 'Japanese', files)).toEqual({
            label: 'English',
            cues: [{ id: null, timing: '00:01.000 --> 00:02.000', text: 'Hello' }]
        });
    });

    it('falls back to Portuguese when English is absent and returns null when no usable reference exists', () => {
        const withPt = memoryFiles({
            [VIDEO]: 'v',
            [join(DIR, 'Apothecary Episode 1.subtitle-Portuguese (- Portuguese(Brazil)).vtt')]: 'WEBVTT\n\n00:01.000 --> 00:02.000\n<b>Oi</b>\n'
        });
        expect(findReferenceSubtitle(VIDEO, 'Japanese', withPt)).toEqual({
            label: 'Portuguese (- Portuguese(Brazil))',
            cues: [{ id: null, timing: '00:01.000 --> 00:02.000', text: 'Oi' }]
        });

        const onlySame = memoryFiles({
            [VIDEO]: 'v',
            [join(DIR, 'Apothecary Episode 1.subtitle-Japanese.vtt')]: 'WEBVTT\n\n00:01.000 --> 00:02.000\njp\n'
        });
        expect(findReferenceSubtitle(VIDEO, 'Japanese', onlySame)).toBeNull();
    });

    it('skips ISO-coded and localized same-language tracks and deprioritizes Forced/Signs tracks', () => {
        const localized = memoryFiles({
            [VIDEO]: 'v',
            [join(DIR, 'Apothecary Episode 1.subtitle-ja.vtt')]: 'WEBVTT\n\n00:01.000 --> 00:02.000\nja\n',
            [join(DIR, 'Apothecary Episode 1.subtitle-日本語.vtt')]: 'WEBVTT\n\n00:01.000 --> 00:02.000\njp\n'
        });
        expect(findReferenceSubtitle(VIDEO, 'Japanese', localized)).toBeNull();

        const forced = memoryFiles({
            [VIDEO]: 'v',
            [join(DIR, 'Apothecary Episode 1.subtitle-English (Forced).vtt')]: 'WEBVTT\n\n00:01.000 --> 00:02.000\nSign\n',
            [join(DIR, 'Apothecary Episode 1.subtitle-Spanish.vtt')]: 'WEBVTT\n\n00:01.000 --> 00:02.000\nHola\n'
        });
        expect(findReferenceSubtitle(VIDEO, 'Japanese', forced)).toEqual({
            label: 'Spanish',
            cues: [{ id: null, timing: '00:01.000 --> 00:02.000', text: 'Hola' }]
        });
    });

    it('skips unreadable or empty reference files', () => {
        const base = memoryFiles({
            [VIDEO]: 'v',
            [join(DIR, 'Apothecary Episode 1.subtitle-English.vtt')]: 'WEBVTT\n\n00:01.000 --> 00:02.000\n<b> </b>\n',
            [join(DIR, 'Apothecary Episode 1.subtitle-French.vtt')]: 'WEBVTT\n\n00:01.000 --> 00:02.000\nBonjour\n'
        });
        expect(findReferenceSubtitle(VIDEO, 'Japanese', base)).toEqual({
            label: 'French',
            cues: [{ id: null, timing: '00:01.000 --> 00:02.000', text: 'Bonjour' }]
        });
    });
});

describe('alignReferenceCues', () => {
    it('assigns each reference cue to the single target cue with the largest overlap and ignores brief scrapes', () => {
        const target: VttCue[] = [
            { id: null, timing: '00:00:01.000 --> 00:00:03.000', text: 'a' },
            { id: null, timing: '00:00:05.000 --> 00:00:06.000', text: 'b' },
            { id: null, timing: '00:00:08.000 --> 00:00:08.350', text: 'c' },
            { id: null, timing: '00:00:10.000 --> 00:00:11.000', text: 'd1' },
            { id: null, timing: '00:00:11.000 --> 00:00:13.000', text: 'd2' },
            { id: null, timing: 'bad', text: 'e' }
        ];
        const reference: VttCue[] = [
            { id: null, timing: '00:00:00.500 --> 00:00:02.000', text: '<b>First</b>\\h\\hline' },
            { id: null, timing: '00:00:02.100 --> 00:00:03.200', text: 'Second' },
            { id: null, timing: '00:00:04.000 --> 00:00:05.150', text: 'PreviousScrape' },
            { id: null, timing: '00:00:05.950 --> 00:00:07.000', text: 'TinyOverlap' },
            { id: null, timing: '00:00:08.050 --> 00:00:08.250', text: 'ShortLine' },
            { id: null, timing: '00:00:10.200 --> 00:00:12.800', text: 'SharedReference' }
        ];
        expect(alignReferenceCues(target, reference)).toEqual(['First line / Second', null, 'ShortLine', null, 'SharedReference', null]);
    });

    it('sorts out-of-order reference cues before aligning', () => {
        const target: VttCue[] = [{ id: null, timing: '00:01:00.000 --> 00:01:03.000', text: 'a' }];
        const reference: VttCue[] = [
            { id: null, timing: '00:23:00.000 --> 00:23:03.000', text: 'Next Episode' },
            { id: null, timing: '00:01:00.000 --> 00:01:03.000', text: 'Hello' }
        ];
        expect(alignReferenceCues(target, reference)).toEqual(['Hello']);
    });

    it('returns all nulls when reference list has no valid cues', () => {
        const target: VttCue[] = [{ id: null, timing: '00:00:01.000 --> 00:00:02.000', text: 'a' }];
        expect(alignReferenceCues(target, [])).toEqual([null]);
    });
});
