import { describe, expect, it } from 'vitest';
import {
    ANKI_BACK_TEMPLATE,
    ANKI_CARD_CSS,
    ANKI_DEFAULT_FIELD_MAP,
    ANKI_FRONT_TEMPLATE,
    ANKI_MAX_MEANINGS,
    DEFAULT_ANKI_SETTINGS,
    ankiHtmlToPlainText,
    ankiMediaCacheKey,
    ankiMediaInfoOf,
    buildAnkiMiningModel,
    buildAnkiNote,
    escapeAnkiHtml,
    extractAnkiMediaRefs,
    formatAnkiMeanings,
    formatAnkiNote,
    highlightAnkiSentence,
    highlightSubstringInHtml,
    isSafeAnkiRetrieveFilename,
    isValidAnkiBase64,
    normalizeAnkiExpression,
    pitchLabel,
    pitchPattern,
    splitMoras,
    validateAnkiConnectUrl
} from '@shared/anki';

describe('shared anki helpers', () => {
    it('builds the default AnkiMining model with all eleven unique fields in order', () => {
        const model = buildAnkiMiningModel();

        expect(model).toEqual({
            modelName: 'AnkiMining',
            inOrderFields: ['Expression', 'Reading', 'Meaning', 'Note', 'Sentence', 'SentenceTranslation', 'SentenceAudio', 'Picture', 'Frequency', 'Pitch', 'Source'],
            css: ANKI_CARD_CSS,
            isCloze: false,
            cardTemplates: [
                {
                    Name: 'Recognition',
                    Front: ANKI_FRONT_TEMPLATE,
                    Back: ANKI_BACK_TEMPLATE
                }
            ]
        });
    });

    it('falls back to the default model name when given a blank name', () => {
        expect(buildAnkiMiningModel('   ').modelName).toBe('AnkiMining');
        expect(buildAnkiMiningModel('CustomModel').modelName).toBe('CustomModel');
    });

    it('splits Japanese readings into moras keeping small kana attached', () => {
        expect(splitMoras('きょう')).toEqual(['きょ', 'う']);
        expect(splitMoras('ちょっと')).toEqual(['ちょ', 'っ', 'と']);
        expect(splitMoras('コーヒー')).toEqual(['コ', 'ー', 'ヒ', 'ー']);
    });

    it('computes pitch accent patterns for heiban, atamadaka, and nakadaka', () => {
        expect(pitchPattern(4, 0)).toEqual([false, true, true, true]);
        expect(pitchPattern(4, 1)).toEqual([true, false, false, false]);
        expect(pitchPattern(4, 2)).toEqual([false, true, false, false]);
        expect(pitchLabel([])).toBe('');
        expect(pitchLabel([1, 0])).toBe('[1], [0]');
    });

    it('uses custom fieldMap names in buildAnkiMiningModel templates and rejects non-loopback URLs', () => {
        const model = buildAnkiMiningModel('MyModel', {
            ...ANKI_DEFAULT_FIELD_MAP,
            expression: 'Word',
            sentenceAudio: 'Audio',
            picture: 'Image'
        });
        expect(model.inOrderFields).toContain('Word');
        expect(model.inOrderFields).toContain('Audio');
        expect(model.cardTemplates[0]?.Front).toContain('{{Word}}');
        expect(model.cardTemplates[0]?.Back).toContain('{{Audio}}');
        expect(model.cardTemplates[0]?.Back).toContain('{{Image}}');

        expect(validateAnkiConnectUrl('http://127.0.0.1:8765/')).toBe('http://127.0.0.1:8765');
        expect(validateAnkiConnectUrl('http://localhost:8765')).toBe('http://localhost:8765');
        expect(validateAnkiConnectUrl('http://169.254.169.254/latest')).toBeNull();
        expect(validateAnkiConnectUrl('http://user:pass@127.0.0.1:8765')).toBeNull();
        expect(validateAnkiConnectUrl('file:///etc/passwd')).toBeNull();
    });

    it('escapes HTML including single quotes and converts newlines to br tags', () => {
        expect(escapeAnkiHtml('<a>"b"\'c\'&d</a>')).toBe('&lt;a&gt;&quot;b&quot;&#39;c&#39;&amp;d&lt;/a&gt;');
        expect(highlightAnkiSentence('猫が\n好き', [0, 1])).toBe('<b>猫</b>が<br>好き');
        expect(highlightAnkiSentence('猫が好き', [2, 4])).toBe('猫が<b>好き</b>');
        expect(highlightAnkiSentence('A&B <猫> です', [5, 6])).toBe('A&amp;B &lt;<b>猫</b>&gt; です');
        expect(highlightAnkiSentence('猫が好き', null)).toBe('猫が好き');
        expect(highlightAnkiSentence('猫が好き', [2, 2])).toBe('猫が好き');
        expect(highlightAnkiSentence('猫が好き', [0, 9])).toBe('猫が好き');
    });

    it('formats meanings as plain text for one sense and ordered list capped at max meanings', () => {
        expect(formatAnkiMeanings([])).toBe('');
        expect(formatAnkiMeanings(['  ', ''])).toBe('');
        expect(formatAnkiMeanings(['<b>cat</b>'])).toBe('&lt;b&gt;cat&lt;/b&gt;');
        const many = Array.from({ length: 12 }, (_item, index) => {
            return `sense ${String(index + 1)}`;
        });
        const formatted = formatAnkiMeanings(many);
        expect(formatted.startsWith('<ol>')).toBe(true);
        expect(formatted.endsWith('</ol>')).toBe(true);
        expect(formatted.match(/<li>/g)?.length).toBe(ANKI_MAX_MEANINGS);
        expect(formatted).toContain('<li>sense 8</li>');
        expect(formatted).not.toContain('sense 9');
    });

    it('highlights translated sentence substrings safely including Unicode case folding', () => {
        expect(highlightSubstringInHtml('Ah, se você não quer abrir mão da <Shera>, né.', 'abrir mão')).toBe(
            'Ah, se você não quer <b>abrir mão</b> da &lt;Shera&gt;, né.'
        );
        expect(highlightSubstringInHtml('İsland and cats', 'CATS')).toBe('İsland and <b>cats</b>');
        expect(highlightSubstringInHtml('Sem match aqui', 'inexistente')).toBe('Sem match aqui');
    });

    it('includes a distinct wordAudio placeholder in buildAnkiMiningModel when mapped separately', () => {
        const model = buildAnkiMiningModel('TwoAudioModel', {
            ...ANKI_DEFAULT_FIELD_MAP,
            wordAudio: 'WordAudio',
            sentenceAudio: 'SentenceAudio'
        });
        expect(model.inOrderFields).toContain('WordAudio');
        expect(model.inOrderFields).toContain('SentenceAudio');
        const back = model.cardTemplates[0]?.Back ?? '';
        expect(back.indexOf('{{WordAudio}}')).toBeGreaterThanOrEqual(0);
        expect(back.indexOf('{{WordAudio}}')).toBeLessThan(back.indexOf('{{SentenceAudio}}'));
    });

    it('omits a duplicate note placeholder in buildAnkiMiningModel when note shares the meaning field', () => {
        const model = buildAnkiMiningModel('MergedNoteModel', {
            ...ANKI_DEFAULT_FIELD_MAP,
            note: 'Meaning'
        });
        const back = model.cardTemplates[0]?.Back ?? '';
        expect(back.match(/\{\{Meaning\}\}/g)).toEqual(['{{Meaning}}']);
        expect(back).not.toContain('class="note"');
    });

    it('builds an Anki note with wordAudio before sentenceAudio and highlighted sentence translation', () => {
        const note = buildAnkiNote(
            {
                ...DEFAULT_ANKI_SETTINGS,
                deckName: 'Anime',
                modelName: 'AnkiMining',
                fieldMap: { ...DEFAULT_ANKI_SETTINGS.fieldMap, frequency: '' }
            },
            {
                expression: '猫',
                reading: 'ねこ',
                meanings: ['cat', 'feline'],
                note: 'noun\n<b>common</b>',
                sentence: '私は猫が好きです',
                highlight: [2, 3],
                sentenceTranslation: 'I like cats',
                sentenceTranslationHighlight: 'cats',
                frequency: '500',
                pitch: '[1]',
                source: 'Show - Ep 01 @ 01:20',
                wordAudio: { filename: 'w.mp3', data: 'V09S' },
                audio: { filename: 'a.mp3', data: 'QUJD' },
                picture: { filename: 'p.jpg', data: 'REVG' }
            }
        );

        expect(note).toEqual({
            deckName: 'Anime',
            modelName: 'AnkiMining',
            fields: {
                Expression: '猫',
                Reading: 'ねこ',
                Meaning: '<ol><li>cat</li><li>feline</li></ol>',
                Note: 'noun<br>&lt;b&gt;common&lt;/b&gt;',
                Sentence: '私は<b>猫</b>が好きです',
                SentenceTranslation: 'I like <b>cats</b>',
                SentenceAudio: '',
                Picture: '',
                Pitch: '[1]',
                Source: 'Show - Ep 01 @ 01:20'
            },
            tags: ['anki-mining'],
            audio: [
                { filename: 'w.mp3', data: 'V09S', fields: ['SentenceAudio'] },
                { filename: 'a.mp3', data: 'QUJD', fields: ['SentenceAudio'] }
            ],
            picture: [{ filename: 'p.jpg', data: 'REVG', fields: ['Picture'] }]
        });
    });

    it('formats notes escaping HTML and converting newlines to br tags', () => {
        expect(formatAnkiNote('   ')).toBe('');
        expect(formatAnkiNote('  line 1\n<line 2>  ')).toBe('line 1<br>&lt;line 2&gt;');
    });

    it('drops unsafe media filenames and avoids overwriting mapped text fields with empty media placeholders', () => {
        const note = buildAnkiNote(
            {
                ...DEFAULT_ANKI_SETTINGS,
                fieldMap: { ...DEFAULT_ANKI_SETTINGS.fieldMap, sentenceAudio: 'Expression' }
            },
            {
                expression: '猫',
                reading: 'ねこ',
                meanings: ['cat'],
                sentence: '猫',
                highlight: [0, 1],
                sentenceTranslation: '',
                sentenceTranslationHighlight: '',
                frequency: '',
                pitch: '',
                source: 'Ep 01',
                wordAudio: null,
                audio: { filename: '../evil.mp3', data: 'QUJD' },
                picture: null
            }
        );
        expect(note.fields.Expression).toBe('猫');
        expect(note.audio).toEqual([]);
    });

    it('preserves first non-empty text field on collision and handles prototype field names safely', () => {
        const note = buildAnkiNote(
            {
                ...DEFAULT_ANKI_SETTINGS,
                fieldMap: {
                    ...DEFAULT_ANKI_SETTINGS.fieldMap,
                    expression: 'toString',
                    reading: 'toString'
                }
            },
            {
                expression: '猫',
                reading: 'ねこ',
                meanings: ['cat'],
                sentence: '猫',
                highlight: [0, 1],
                sentenceTranslation: '',
                sentenceTranslationHighlight: '',
                frequency: '',
                pitch: '',
                source: 'Ep 01',
                wordAudio: null,
                audio: null,
                picture: null
            }
        );
        expect(Object.hasOwn(note.fields, 'toString')).toBe(true);
        expect(note.fields.toString).toBe('猫');
    });

    it('normalizes Anki expression fields linearly including nested or unclosed markup and numeric entities', () => {
        expect(normalizeAnkiExpression('<ruby>猫<rt>ねこ</rt><rp>(</rp></ruby>')).toBe('猫');
        expect(normalizeAnkiExpression('<ruby>猫<rt>ねこ</ruby>')).toBe('猫');
        expect(normalizeAnkiExpression('<rt><rt>x</rt>y</rt>猫')).toBe('猫');
        expect(normalizeAnkiExpression('<b>手放す</b>[てばなす]&nbsp;')).toBe('手放す');
        expect(normalizeAnkiExpression('猫<!-- hidden -->犬')).toBe('猫犬');
        expect(normalizeAnkiExpression('猫<br>犬')).toBe('猫 犬');
        expect(normalizeAnkiExpression('<span title="a>b">猫</span>')).toBe('猫');
        expect(normalizeAnkiExpression('&#x732B;&#65;')).toBe('猫A');
        expect(normalizeAnkiExpression('   ')).toBe('');
        expect(normalizeAnkiExpression('a'.repeat(64))).toBe('a'.repeat(64));
        expect(normalizeAnkiExpression('a'.repeat(65))).toBe('');
        expect(normalizeAnkiExpression('A &amp; B&#x27;s')).toBe("A & B's");
        expect(normalizeAnkiExpression(`猫${'<rt>'.repeat(500)}`)).toBe('猫');
        expect(normalizeAnkiExpression(`猫${'['.repeat(500)}`)).toBe('');
    });

    it('validates retrieveMediaFile filenames, MIME types, base64, media refs, and linear-time HTML stripping', () => {
        expect(isSafeAnkiRetrieveFilename('pullwave-123.mp3')).toBe(true);
        expect(isSafeAnkiRetrieveFilename('rec.01_test.webp')).toBe(true);
        expect(isSafeAnkiRetrieveFilename('日本語.png')).toBe(true);
        expect(isSafeAnkiRetrieveFilename('audio (1).mp3')).toBe(true);
        expect(isSafeAnkiRetrieveFilename('')).toBe(false);
        expect(isSafeAnkiRetrieveFilename(' leading.mp3')).toBe(false);
        expect(isSafeAnkiRetrieveFilename('.hidden.mp3')).toBe(false);
        expect(isSafeAnkiRetrieveFilename('../secret.mp3')).toBe(false);
        expect(isSafeAnkiRetrieveFilename('a..b.mp3')).toBe(false);
        expect(isSafeAnkiRetrieveFilename('dir/file.mp3')).toBe(false);
        expect(isSafeAnkiRetrieveFilename('dir\\file.mp3')).toBe(false);
        expect(isSafeAnkiRetrieveFilename('C:foo.mp3')).toBe(false);
        expect(isSafeAnkiRetrieveFilename('foo\x80.mp3')).toBe(false);
        expect(isSafeAnkiRetrieveFilename('foo\u202e3pm.exe.mp3')).toBe(false);
        expect(isSafeAnkiRetrieveFilename('evil.exe')).toBe(false);
        expect(isSafeAnkiRetrieveFilename('https://example.com/a.jpg')).toBe(false);
        expect(isSafeAnkiRetrieveFilename(`${'a'.repeat(200)}.mp3`)).toBe(false);

        expect(isValidAnkiBase64('QUJD')).toBe(true);
        expect(isValidAnkiBase64('QQ==')).toBe(true);
        expect(isValidAnkiBase64('')).toBe(false);
        expect(isValidAnkiBase64('not-base64!')).toBe(false);
        expect(isValidAnkiBase64('AAA')).toBe(false);
        expect(ankiMediaCacheKey('image', 'a.webp')).toBe('image\na.webp');

        expect(ankiMediaInfoOf('pic.JPG')).toEqual({ kind: 'image', mime: 'image/jpeg' });
        expect(ankiMediaInfoOf('pic.png')).toEqual({ kind: 'image', mime: 'image/png' });
        expect(ankiMediaInfoOf('clip.opus')).toEqual({ kind: 'audio', mime: 'audio/ogg' });
        expect(ankiMediaInfoOf('clip.m4a')).toEqual({ kind: 'audio', mime: 'audio/mp4' });
        expect(ankiMediaInfoOf('../clip.mp3')).toBeNull();

        expect(
            extractAnkiMediaRefs(
                '<!-- [sound:commented.mp3] --><script>[sound:js.mp3]<img src="fake.png"></script>[sound:word.mp3] [SOUND:upper.MP3] [sound:../bad.mp3] [sound:pic.jpg] <img v-bind:src="skip.jpg" data-src="lazy.jpg" alt="a > b" src="real.webp"> <img src=\'a&amp;b.webp\'> <img src=unquoted.png>',
                'SentenceAudio'
            )
        ).toEqual([
            { kind: 'audio', filename: 'word.mp3', fieldName: 'SentenceAudio' },
            { kind: 'audio', filename: 'upper.MP3', fieldName: 'SentenceAudio' },
            { kind: 'image', filename: 'real.webp', fieldName: 'SentenceAudio' },
            { kind: 'image', filename: 'a&b.webp', fieldName: 'SentenceAudio' },
            { kind: 'image', filename: 'unquoted.png', fieldName: 'SentenceAudio' }
        ]);

        expect(
            ankiHtmlToPlainText(
                '<style>.x{}</style><scr<script></script>ipt>alert(1)</script ><ruby>猫<rt>ねこ</rt ></ruby>が<b>好き</b><br>[sound:a.mp3]<img alt="a > b" src="b.jpg"><ol><li>cat</li><li>feline &amp; pet &mdash; &#x732B; &#xD800; &#127; &#128;</li></ol>'
            )
        ).toBe('ipt>alert(1)猫が好き\n• cat\n• feline & pet — 猫 &#xD800; &#127; &#128;');
        expect(ankiHtmlToPlainText("x <y don't worry<br>line2<rt>kana</rt>")).toBe('x line2');
        expect(ankiHtmlToPlainText('before<script>secret()')).toBe('before');
        expect(ankiHtmlToPlainText('before<style>.hidden{display:none}')).toBe('before');
        expect(ankiHtmlToPlainText('<ruby>漢<rp>(</rp><rt>かん</ruby>字')).toBe('漢字');
        expect(normalizeAnkiExpression('&#65abc;')).toBe('&#65abc;');

        const manyMedia = Array.from({ length: 25 }, (_item, index) => {
            return `<img src="img_${String(index)}.png">`;
        }).join('');
        expect(extractAnkiMediaRefs(manyMedia, 'Picture')).toHaveLength(20);
        expect(extractAnkiMediaRefs(`[img]`, 'Picture')).toEqual([]);
        expect(extractAnkiMediaRefs(`<img src="${'&'.repeat(100)}&#65;.png">`, 'Picture')).toEqual([
            { kind: 'image', filename: `${'&'.repeat(100)}A.png`, fieldName: 'Picture' }
        ]);

        expect(isValidAnkiBase64('A===')).toBe(false);
        expect(isValidAnkiBase64('AA=A')).toBe(false);
        expect(isValidAnkiBase64('A'.repeat(16 * 1024 * 1024 + 4))).toBe(false);
        expect(isSafeAnkiRetrieveFilename('test\u2066.png')).toBe(false);
        expect(isSafeAnkiRetrieveFilename('test\u2069.png')).toBe(false);

        expect(extractAnkiMediaRefs('[sound:'.repeat(20_000), 'Audio')).toEqual([]);
        expect(extractAnkiMediaRefs(`${'< '.repeat(20_000)}>`, 'Audio')).toEqual([]);
        expect(ankiHtmlToPlainText('<img '.repeat(20_000))).toHaveLength(4000);
        expect(ankiHtmlToPlainText(`${'< '.repeat(20_000)}>`)).toHaveLength(4000);
        expect(ankiHtmlToPlainText('&'.repeat(20_000))).toHaveLength(4000);
        expect(ankiHtmlToPlainText(`${'&'.repeat(20_000)};`)).toHaveLength(4000);
    });
});
