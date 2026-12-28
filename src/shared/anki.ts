import { ANIME_SUBTITLE_LANGUAGES } from './anime';
import type { ToolState } from './tools';

export const ANKI_FIELD_KEYS = [
    'expression',
    'reading',
    'meaning',
    'note',
    'sentence',
    'sentenceTranslation',
    'wordAudio',
    'sentenceAudio',
    'picture',
    'frequency',
    'pitch',
    'source'
] as const;
export type AnkiFieldKey = (typeof ANKI_FIELD_KEYS)[number];

export type AnkiFieldMap = Record<AnkiFieldKey, string>;

export const ANKI_DEFAULT_FIELD_MAP: AnkiFieldMap = {
    expression: 'Expression',
    reading: 'Reading',
    meaning: 'Meaning',
    note: 'Note',
    sentence: 'Sentence',
    sentenceTranslation: 'SentenceTranslation',
    wordAudio: 'SentenceAudio',
    sentenceAudio: 'SentenceAudio',
    picture: 'Picture',
    frequency: 'Frequency',
    pitch: 'Pitch',
    source: 'Source'
};

export const ANKI_LOOKUP_MODES = ['dictionary', 'ai', 'manual'] as const;
export type AnkiLookupMode = (typeof ANKI_LOOKUP_MODES)[number];

export const ANKI_WORD_AUDIO_SOURCES = ['none', 'voicevox', 'openai-tts'] as const;
export type AnkiWordAudioSource = (typeof ANKI_WORD_AUDIO_SOURCES)[number];

export const ANKI_AUDIO_FORMATS = ['mp3', 'opus'] as const;
export type AnkiAudioFormat = (typeof ANKI_AUDIO_FORMATS)[number];

export const ANKI_IMAGE_FORMATS = ['jpeg', 'webp'] as const;
export type AnkiImageFormat = (typeof ANKI_IMAGE_FORMATS)[number];

export const ANKI_TARGET_LANGUAGES = ANIME_SUBTITLE_LANGUAGES;
export type AnkiTargetLanguage = (typeof ANKI_TARGET_LANGUAGES)[number];

export const ANKI_DEFAULT_CONNECT_URL = 'http://127.0.0.1:8765';
export const ANKI_DEFAULT_DECK_NAME = 'Default';
export const ANKI_DEFAULT_MODEL_NAME = 'AnkiMining';
export const ANKI_DEFAULT_TAG = 'anki-mining';
export const ANKI_DEFAULT_AUDIO_PADDING_MS = 200;
export const ANKI_MIN_AUDIO_PADDING_MS = 0;
export const ANKI_MAX_AUDIO_PADDING_MS = 2000;
export const ANKI_DEFAULT_VOICEVOX_STYLE_ID = 8;
export const ANKI_MAX_VOICEVOX_STYLE_ID = 1000;
export const ANKI_MAX_VOICEVOX_DIR_LENGTH = 500;
export const ANKI_MAX_MEANINGS = 8;
export const ANKI_MAX_URL_LENGTH = 200;
export const ANKI_MAX_NAME_LENGTH = 200;
export const ANKI_MAX_TEXT_FIELD_LENGTH = 4000;
export const ANKI_MAX_MEDIA_BASE64_BYTES = 16 * 1024 * 1024;
export const ANKI_MAX_DECODED_MEDIA_BYTES = 12 * 1024 * 1024;
export const ANKI_MAX_TAGS = 20;
export const ANKI_MEDIA_FILENAME_PATTERN = /^[a-zA-Z0-9_-]+\.(mp3|opus|wav|jpg|jpeg|webp)$/;

export const ANKI_CARD_CSS = [
    ".card { font-family: 'Noto Sans CJK JP', 'Yu Gothic UI', 'Yu Gothic', 'Meiryo', sans-serif; font-size: 20px; text-align: center; }",
    '.expression { font-size: 40px; margin-bottom: 12px; }',
    '.sentence { font-size: 24px; margin: 12px 0; }',
    '.sentence-translation { font-size: 18px; color: #555; max-width: 700px; margin: 10px auto; }',
    '.reading { font-size: 22px; color: #777; }',
    '.meaning { max-width: 700px; margin: 12px auto; text-align: left; }',
    '.note { font-size: 16px; color: #666; max-width: 700px; margin: 10px auto; text-align: left; }',
    '.meta { font-size: 14px; color: #999; }',
    'img { max-width: 100%; }',
    'b { color: #d33; }'
].join('\n');

export const ANKI_FRONT_TEMPLATE = '<div class="expression">{{Expression}}</div>\n<div class="sentence">{{Sentence}}</div>';

export const ANKI_BACK_TEMPLATE = [
    '{{FrontSide}}',
    '<hr id="answer">',
    '<div class="reading">{{Reading}}</div>',
    '{{SentenceAudio}}',
    '<div class="sentence-translation">{{SentenceTranslation}}</div>',
    '<div class="meaning">{{Meaning}}</div>',
    '<div class="note">{{Note}}</div>',
    '{{Picture}}',
    '<div class="meta">{{Frequency}} {{Pitch}} {{Source}}</div>'
].join('\n');

export interface AnkiSettings {
    enabled: boolean;
    url: string;
    deckName: string;
    modelName: string;
    lookupMode: AnkiLookupMode;
    targetLanguage: AnkiTargetLanguage;
    wordAudioSource: AnkiWordAudioSource;
    voicevoxDir: string;
    voicevoxStyleId: number;
    audioPaddingMs: number;
    audioFormat: AnkiAudioFormat;
    imageFormat: AnkiImageFormat;
    allowDuplicate: boolean;
    fieldMap: AnkiFieldMap;
}

export const DEFAULT_ANKI_SETTINGS: AnkiSettings = {
    enabled: false,
    url: ANKI_DEFAULT_CONNECT_URL,
    deckName: ANKI_DEFAULT_DECK_NAME,
    modelName: ANKI_DEFAULT_MODEL_NAME,
    lookupMode: 'dictionary',
    targetLanguage: 'English',
    wordAudioSource: 'none',
    voicevoxDir: '',
    voicevoxStyleId: ANKI_DEFAULT_VOICEVOX_STYLE_ID,
    audioPaddingMs: ANKI_DEFAULT_AUDIO_PADDING_MS,
    audioFormat: 'mp3',
    imageFormat: 'jpeg',
    allowDuplicate: false,
    fieldMap: { ...ANKI_DEFAULT_FIELD_MAP }
};

export interface AnkiCardTemplate {
    Name: string;
    Front: string;
    Back: string;
}

export interface AnkiCreateModel {
    modelName: string;
    inOrderFields: string[];
    css: string;
    isCloze: boolean;
    cardTemplates: AnkiCardTemplate[];
}

export interface AnkiMediaFile {
    filename: string;
    data: string;
}

export interface AnkiNoteMedia {
    filename: string;
    data: string;
    fields: string[];
}

export interface AnkiNote {
    deckName: string;
    modelName: string;
    fields: Record<string, string>;
    tags: string[];
    audio: AnkiNoteMedia[];
    picture: AnkiNoteMedia[];
}

export type AnkiErrorCode = 'connection' | 'http' | 'invalid-response' | 'duplicate' | 'api';

export interface AnkiError {
    code: AnkiErrorCode;
    message: string;
}

export type AnkiStatusResponse =
    | { ok: true; version: number; decks: string[]; models: string[]; hasDefaultModel: boolean }
    | { ok: false; error: AnkiError };

export type AnkiModelFieldsResponse = { ok: true; fields: string[] } | { ok: false; error: AnkiError };

export type AnkiEnsureModelResponse = { ok: true; created: boolean } | { ok: false; error: AnkiError };

export interface AnkiCardDraft {
    expression: string;
    reading: string;
    meanings: string[];
    note?: string;
    sentence: string;
    highlight: [number, number] | null;
    sentenceTranslation: string;
    sentenceTranslationHighlight: string;
    frequency: string;
    pitch: string;
    source: string;
    wordAudio: AnkiMediaFile | null;
    audio: AnkiMediaFile | null;
    picture: AnkiMediaFile | null;
    tags?: string[];
}

export type AnkiAddCardResponse = { ok: true; noteId: number } | { ok: false; error: AnkiError };

export type AnkiKnownWordsResponse =
    | { ok: true; deckName: string; fieldName: string; words: string[] }
    | { ok: false; error: AnkiError };

export type AnkiAudioExtractRequest = {
    episodeId: number;
    startSeconds: number;
    endSeconds: number;
    paddingMs: number;
    format: AnkiAudioFormat;
};

export type AnkiAudioExtractResponse =
    | { ok: true; media: AnkiMediaFile; mime: string }
    | { ok: false; reason: 'missing' | 'no-ffmpeg' | 'invalid-range' | 'extract-failed' };

export type AnkiWordAudioRequest = {
    text: string;
    source?: AnkiWordAudioSource;
    voicevoxDir?: string;
    voicevoxStyleId?: number;
    format?: AnkiAudioFormat;
};

export type AnkiWordAudioResponse =
    | { ok: true; media: AnkiMediaFile; mime: string }
    | { ok: false; reason: 'disabled' | 'empty' | 'helper-missing' | 'no-token' | 'timeout' | 'failed' };

export type AnkiDictionaryFormat = 'jmdict-simplified' | 'yomitan';

export interface AnkiDictionaryInfo {
    id: number;
    name: string;
    format: AnkiDictionaryFormat;
    entries: number;
    importedAt: number;
}

export interface AnkiDictionaryEntry {
    id: number;
    dictionaryName: string;
    expression: string;
    reading: string;
    meanings: string[];
    partsOfSpeech: string[];
    common: boolean;
    frequency: number | null;
    pitch: number[];
    reasons: string[];
    matchLength: number;
}

export type AnkiDictionaryImportResponse =
    | { ok: true; dictionary: AnkiDictionaryInfo; skipped: number }
    | { ok: false; reason: 'cancelled' | 'unsupported' | 'unreadable' | 'invalid' | 'duplicate' };

export interface AnkiDictionaryLookupRequest {
    text: string;
    limit?: number;
}

export type AnkiDictionaryLookupResponse =
    | { ok: true; entries: AnkiDictionaryEntry[]; hasDictionary: boolean }
    | { ok: false; reason: 'invalid' | 'unavailable' };

export interface AnkiAiLookupRequest {
    term: string;
    sentence: string;
    targetLanguage: string;
    episodeId?: number;
    cueStart?: number;
    cueEnd?: number;
    generatedSubtitleLabel?: string;
}

export interface AnkiAiLookupResult {
    expression: string;
    reading: string;
    meanings: string[];
    note: string;
    sentenceTranslation: string;
    sentenceTranslationHighlight: string;
    subtitleWarning?: string;
}

export type AnkiAiLookupFailureCode = 'INVALID_TOKEN' | 'RATE_LIMITED' | 'QUOTA_EXCEEDED' | 'MODEL_NOT_FOUND' | 'THINKING_LEVEL' | 'NETWORK' | 'BAD_RESPONSE' | 'CANCELLED' | 'NO_TIMESTAMPS' | 'INVALID_JSON';

export type AnkiAiLookupResponse =
    | { ok: true; result: AnkiAiLookupResult }
    | { ok: false; reason: 'no-token' | 'no-model' | 'no-address' | 'invalid' | 'failed'; code?: AnkiAiLookupFailureCode };

export interface AnkiVoicevoxStatus {
    configured: boolean;
    supported: boolean;
    customReady?: boolean;
    state: ToolState;
}

export interface AnkiApi {
    status: (url?: string, modelName?: string) => Promise<AnkiStatusResponse>;
    modelFields: (modelName: string, url?: string) => Promise<AnkiModelFieldsResponse>;
    ensureModel: (modelName?: string, url?: string, fieldMap?: AnkiFieldMap) => Promise<AnkiEnsureModelResponse>;
    extractAudio: (request: AnkiAudioExtractRequest) => Promise<AnkiAudioExtractResponse>;
    synthesizeWordAudio: (request: AnkiWordAudioRequest) => Promise<AnkiWordAudioResponse>;
    voicevoxStatus: () => Promise<AnkiVoicevoxStatus>;
    installVoicevox: () => Promise<AnkiVoicevoxStatus>;
    onVoicevoxState: (listener: (state: ToolState) => void) => () => void;
    addCard: (draft: AnkiCardDraft) => Promise<AnkiAddCardResponse>;
    knownWords: () => Promise<AnkiKnownWordsResponse>;
    aiLookup: (request: AnkiAiLookupRequest) => Promise<AnkiAiLookupResponse>;
    listDictionaries: () => Promise<AnkiDictionaryInfo[]>;
    importDictionary: () => Promise<AnkiDictionaryImportResponse>;
    removeDictionary: (id: number) => Promise<AnkiDictionaryInfo[]>;
    lookupDictionary: (request: AnkiDictionaryLookupRequest) => Promise<AnkiDictionaryLookupResponse>;
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export function validateAnkiConnectUrl(raw: unknown): string | null {
    if (typeof raw !== 'string') {
        return null;
    }
    const trimmed = raw.trim().slice(0, ANKI_MAX_URL_LENGTH);
    if (trimmed.length === 0) {
        return null;
    }
    let parsed: URL;
    try {
        parsed = new URL(trimmed);
    } catch {
        return null;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return null;
    }
    if (parsed.username.length > 0 || parsed.password.length > 0) {
        return null;
    }
    if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
        return null;
    }
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
}

const SMALL_KANA = new Set('ゃゅょぁぃぅぇぉゎャュョァィゥェォヮ');

export function splitMoras(reading: string): string[] {
    const moras: string[] = [];
    for (const character of reading) {
        const last = moras.length - 1;
        if (SMALL_KANA.has(character) && last >= 0) {
            moras[last] = `${moras[last] ?? ''}${character}`;
        } else {
            moras.push(character);
        }
    }
    return moras;
}

export function pitchPattern(moraCount: number, position: number): boolean[] {
    const pattern: boolean[] = [];
    for (let index = 0; index < moraCount; index += 1) {
        const mora = index + 1;
        if (position === 0) {
            pattern.push(index > 0);
        } else if (position === 1) {
            pattern.push(index === 0);
        } else {
            pattern.push(index > 0 && mora <= position);
        }
    }
    return pattern;
}

export function pitchLabel(positions: readonly number[]): string {
    return positions
        .map((position) => {
            return `[${String(position)}]`;
        })
        .join(', ');
}

export function escapeAnkiHtml(text: string): string {
    return text
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#39;');
}

const FAST_CLEAN_PATTERN = /[<&[\s]/;
const MAX_KNOWN_WORD_LENGTH = 64;
const MAX_SCAN_INPUT_LENGTH = 4096;

function decodeNumericEntity(entity: string): string | null {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
        const code = Number.parseInt(entity.slice(2), 16);
        if (Number.isInteger(code) && code > 0 && code <= 0x10ffff) {
            return String.fromCodePoint(code);
        }
        return null;
    }
    if (entity.startsWith('#')) {
        const code = Number.parseInt(entity.slice(1), 10);
        if (Number.isInteger(code) && code > 0 && code <= 0x10ffff) {
            return String.fromCodePoint(code);
        }
        return null;
    }
    if (entity === 'nbsp') {
        return ' ';
    }
    if (entity === 'lt') {
        return '<';
    }
    if (entity === 'gt') {
        return '>';
    }
    if (entity === 'quot') {
        return '"';
    }
    if (entity === 'apos') {
        return "'";
    }
    if (entity === 'amp') {
        return '&';
    }
    return null;
}

function findTagEnd(input: string, start: number): number {
    let quote = '';
    for (let index = start; index < input.length; index += 1) {
        const ch = input[index] as string;
        if (quote.length > 0) {
            if (ch === quote) {
                quote = '';
            }
        } else if (ch === '"' || ch === "'") {
            quote = ch;
        } else if (ch === '>') {
            return index;
        }
    }
    return -1;
}

function tagNameAt(input: string, openIndex: number): { closing: boolean; name: string; end: number } | null {
    const end = findTagEnd(input, openIndex + 1);
    if (end === -1) {
        return null;
    }
    let cursor = openIndex + 1;
    let closing = false;
    if (input[cursor] === '/') {
        closing = true;
        cursor += 1;
    }
    const nameStart = cursor;
    while (cursor < end && /[a-zA-Z0-9]/.test(input[cursor] as string)) {
        cursor += 1;
    }
    if (cursor === nameStart) {
        return null;
    }
    return { closing, name: input.slice(nameStart, cursor).toLowerCase(), end };
}

export function normalizeAnkiExpression(raw: string): string {
    if (raw.length === 0) {
        return '';
    }
    if (raw.length <= MAX_KNOWN_WORD_LENGTH && !FAST_CLEAN_PATTERN.test(raw)) {
        return raw;
    }
    const limit = Math.min(raw.length, MAX_SCAN_INPUT_LENGTH);
    let output = '';
    let skipDepth = 0;
    let lastWasSpace = true;
    let index = 0;

    const appendText = (chunk: string): void => {
        for (let pos = 0; pos < chunk.length; pos += 1) {
            const ch = chunk[pos] as string;
            if (/\s/.test(ch)) {
                if (!lastWasSpace && output.length > 0) {
                    output += ' ';
                    lastWasSpace = true;
                }
            } else {
                output += ch;
                lastWasSpace = false;
            }
            if (output.length > MAX_KNOWN_WORD_LENGTH + 1) {
                return;
            }
        }
    };

    while (index < limit) {
        const ch = raw[index] as string;
        if (ch === '<') {
            if (raw.startsWith('<!--', index)) {
                const commentEnd = raw.indexOf('-->', index + 4);
                index = commentEnd === -1 ? limit : commentEnd + 3;
                continue;
            }
            const tag = tagNameAt(raw, index);
            if (tag === null) {
                if (skipDepth === 0) {
                    appendText(ch);
                }
                index += 1;
                continue;
            }
            if (tag.name === 'rt' || tag.name === 'rp') {
                if (tag.closing) {
                    if (skipDepth > 0) {
                        skipDepth -= 1;
                    }
                } else {
                    skipDepth += 1;
                }
            } else if (tag.closing && tag.name === 'ruby' && skipDepth > 0) {
                skipDepth = 0;
            } else if (skipDepth === 0 && (tag.name === 'br' || tag.name === 'div' || tag.name === 'p')) {
                appendText(' ');
            }
            index = tag.end + 1;
            continue;
        }
        if (skipDepth > 0) {
            index += 1;
            continue;
        }
        if (ch === '[') {
            const close = raw.indexOf(']', index + 1);
            if (close !== -1 && close < limit) {
                index = close + 1;
                continue;
            }
            appendText(ch);
            index += 1;
            continue;
        }
        if (ch === '&') {
            const semi = raw.indexOf(';', index + 1);
            if (semi !== -1 && semi - index <= 12) {
                const decoded = decodeNumericEntity(raw.slice(index + 1, semi));
                if (decoded !== null) {
                    appendText(decoded);
                    index = semi + 1;
                    continue;
                }
            }
        }
        appendText(ch);
        index += 1;
        if (output.length > MAX_KNOWN_WORD_LENGTH + 1) {
            return '';
        }
    }
    const trimmed = output.trim();
    if (trimmed.length === 0 || trimmed.length > MAX_KNOWN_WORD_LENGTH) {
        return '';
    }
    return trimmed;
}

function escapeAnkiMultiline(text: string): string {
    return escapeAnkiHtml(text.replace(/\r\n?/g, '\n')).replaceAll('\n', '<br>');
}

export function formatAnkiMeanings(meanings: readonly string[]): string {
    const cleaned = meanings
        .map((item) => {
            return item.trim();
        })
        .filter((item) => {
            return item.length > 0;
        })
        .slice(0, ANKI_MAX_MEANINGS);
    if (cleaned.length === 0) {
        return '';
    }
    if (cleaned.length === 1) {
        return escapeAnkiMultiline(cleaned[0] as string);
    }
    const items = cleaned
        .map((meaning) => {
            return `<li>${escapeAnkiMultiline(meaning)}</li>`;
        })
        .join('');
    return `<ol>${items}</ol>`;
}

export function formatAnkiNote(note: string): string {
    const trimmed = note.trim();
    return trimmed.length === 0 ? '' : escapeAnkiMultiline(trimmed);
}

export function highlightAnkiSentence(sentence: string, highlight: readonly [number, number] | null): string {
    if (highlight === null) {
        return escapeAnkiMultiline(sentence);
    }
    const [start, end] = highlight;
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start >= end || end > sentence.length) {
        return escapeAnkiMultiline(sentence);
    }
    return `${escapeAnkiMultiline(sentence.slice(0, start))}<b>${escapeAnkiMultiline(sentence.slice(start, end))}</b>${escapeAnkiMultiline(sentence.slice(end))}`;
}

export function highlightSubstringInHtml(text: string, target: string): string {
    const needle = target.trim();
    if (needle.length === 0) {
        return escapeAnkiMultiline(text);
    }
    const exactIndex = text.indexOf(needle);
    if (exactIndex !== -1) {
        return highlightAnkiSentence(text, [exactIndex, exactIndex + needle.length]);
    }
    const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = new RegExp(escaped, 'iu').exec(text);
    if (match === null || match[0].length === 0) {
        return escapeAnkiMultiline(text);
    }
    return highlightAnkiSentence(text, [match.index, match.index + match[0].length]);
}

function fieldPlaceholder(name: string): string {
    const trimmed = name.trim();
    return trimmed.length > 0 ? `{{${trimmed}}}` : '';
}

export function buildAnkiMiningModel(
    modelName: string = ANKI_DEFAULT_MODEL_NAME,
    fieldMap: AnkiFieldMap = ANKI_DEFAULT_FIELD_MAP
): AnkiCreateModel {
    const trimmed = modelName.trim();
    const inOrderFields: string[] = [];
    for (const key of ANKI_FIELD_KEYS) {
        const name = fieldMap[key].trim();
        if (name.length > 0 && !inOrderFields.includes(name)) {
            inOrderFields.push(name);
        }
    }
    const fields =
        inOrderFields.length > 0
            ? inOrderFields
            : [
                  ...new Set(
                      ANKI_FIELD_KEYS.map((key) => {
                          return ANKI_DEFAULT_FIELD_MAP[key];
                      })
                  )
              ];
    const effectiveName = (key: AnkiFieldKey): string => {
        return inOrderFields.length > 0 ? fieldMap[key] : ANKI_DEFAULT_FIELD_MAP[key];
    };
    const wordAudioName = effectiveName('wordAudio').trim();
    const sentenceAudioName = effectiveName('sentenceAudio').trim();
    const distinctWordAudio = wordAudioName.length > 0 && wordAudioName !== sentenceAudioName ? fieldPlaceholder(wordAudioName) : '';
    const frontParts = [
        `<div class="expression">${fieldPlaceholder(effectiveName('expression'))}</div>`,
        `<div class="sentence">${fieldPlaceholder(effectiveName('sentence'))}</div>`
    ].filter((line) => {
        return !line.includes('><');
    });
    const noteName = effectiveName('note').trim();
    const meaningName = effectiveName('meaning').trim();
    const distinctNote = noteName.length > 0 && noteName !== meaningName ? `<div class="note">${fieldPlaceholder(noteName)}</div>` : '';
    const backParts = [
        '{{FrontSide}}',
        '<hr id="answer">',
        effectiveName('reading').trim().length > 0 ? `<div class="reading">${fieldPlaceholder(effectiveName('reading'))}</div>` : '',
        distinctWordAudio,
        fieldPlaceholder(sentenceAudioName),
        effectiveName('sentenceTranslation').trim().length > 0
            ? `<div class="sentence-translation">${fieldPlaceholder(effectiveName('sentenceTranslation'))}</div>`
            : '',
        meaningName.length > 0 ? `<div class="meaning">${fieldPlaceholder(meaningName)}</div>` : '',
        distinctNote,
        fieldPlaceholder(effectiveName('picture')),
        `<div class="meta">${[effectiveName('frequency'), effectiveName('pitch'), effectiveName('source')]
            .map(fieldPlaceholder)
            .filter((part) => {
                return part.length > 0;
            })
            .join(' ')}</div>`
    ].filter((line) => {
        return line.length > 0 && line !== '<div class="meta"></div>';
    });
    return {
        modelName: trimmed.length > 0 ? trimmed : ANKI_DEFAULT_MODEL_NAME,
        inOrderFields: fields,
        css: ANKI_CARD_CSS,
        isCloze: false,
        cardTemplates: [
            {
                Name: 'Recognition',
                Front: frontParts.join('\n'),
                Back: backParts.join('\n')
            }
        ]
    };
}

function isSafeMediaFilename(filename: string): boolean {
    return ANKI_MEDIA_FILENAME_PATTERN.test(filename);
}

function noteMediaFor(media: AnkiMediaFile | null, targetField: string): AnkiNoteMedia[] {
    const trimmedField = targetField.trim();
    if (media === null || trimmedField.length === 0 || !isSafeMediaFilename(media.filename)) {
        return [];
    }
    return [{ filename: media.filename, data: media.data, fields: [trimmedField] }];
}

export function buildAnkiNote(settings: AnkiSettings, draft: AnkiCardDraft): AnkiNote {
    const fields: Record<string, string> = {};
    const values: Record<AnkiFieldKey, string> = {
        expression: escapeAnkiHtml(draft.expression),
        reading: escapeAnkiHtml(draft.reading),
        meaning: formatAnkiMeanings(draft.meanings),
        note: formatAnkiNote(draft.note ?? ''),
        sentence: highlightAnkiSentence(draft.sentence, draft.highlight),
        sentenceTranslation: highlightSubstringInHtml(draft.sentenceTranslation, draft.sentenceTranslationHighlight),
        wordAudio: '',
        sentenceAudio: '',
        picture: '',
        frequency: escapeAnkiHtml(draft.frequency),
        pitch: escapeAnkiHtml(draft.pitch),
        source: escapeAnkiHtml(draft.source)
    };
    ANKI_FIELD_KEYS.forEach((key) => {
        const target = settings.fieldMap[key].trim();
        if (target.length === 0) {
            return;
        }
        const value = values[key];
        const exists = Object.hasOwn(fields, target);
        if (exists && (key === 'wordAudio' || key === 'sentenceAudio' || key === 'picture')) {
            return;
        }
        if (exists && (value.length === 0 || fields[target] !== '')) {
            return;
        }
        fields[target] = value;
    });
    const tags =
        draft.tags && draft.tags.length > 0
            ? [
                  ...new Set(
                      draft.tags
                          .map((tag) => {
                              return tag.trim();
                          })
                          .filter((tag) => {
                              return tag.length > 0;
                          })
                  )
              ]
            : [ANKI_DEFAULT_TAG];
    return {
        deckName: settings.deckName.trim().length > 0 ? settings.deckName.trim() : ANKI_DEFAULT_DECK_NAME,
        modelName: settings.modelName.trim().length > 0 ? settings.modelName.trim() : ANKI_DEFAULT_MODEL_NAME,
        fields,
        tags,
        audio: [...noteMediaFor(draft.wordAudio, settings.fieldMap.wordAudio), ...noteMediaFor(draft.audio, settings.fieldMap.sentenceAudio)],
        picture: noteMediaFor(draft.picture, settings.fieldMap.picture)
    };
}
