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
export const ANKI_MAX_MINED_NOTES = 20;
export const ANKI_MAX_MINED_MEDIA_REFS = 20;
export const ANKI_MAX_MINED_EXTRA_FIELDS = 20;
export const ANKI_MEDIA_FILENAME_PATTERN = /^[a-zA-Z0-9_-]+\.(mp3|opus|wav|jpg|jpeg|webp)$/;
export const ANKI_RETRIEVE_MEDIA_PATTERN = /\.(mp3|opus|wav|ogg|m4a|flac|jpg|jpeg|png|webp|gif)$/i;
const NON_BASE64_CHAR = /[^A-Za-z0-9+/]/;
const MAX_MEDIA_SCAN_LENGTH = 65_536;
const MAX_HTML_PLAIN_SCAN_LENGTH = 65_536;

const ANKI_MEDIA_MIME_BY_EXTENSION: Readonly<Record<string, { kind: 'image' | 'audio'; mime: string }>> = {
    mp3: { kind: 'audio', mime: 'audio/mpeg' },
    opus: { kind: 'audio', mime: 'audio/ogg' },
    ogg: { kind: 'audio', mime: 'audio/ogg' },
    wav: { kind: 'audio', mime: 'audio/wav' },
    m4a: { kind: 'audio', mime: 'audio/mp4' },
    flac: { kind: 'audio', mime: 'audio/flac' },
    jpg: { kind: 'image', mime: 'image/jpeg' },
    jpeg: { kind: 'image', mime: 'image/jpeg' },
    png: { kind: 'image', mime: 'image/png' },
    webp: { kind: 'image', mime: 'image/webp' },
    gif: { kind: 'image', mime: 'image/gif' }
};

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

export interface AnkiMinedNoteMediaRef {
    kind: 'image' | 'audio';
    filename: string;
    fieldName: string;
}

export interface AnkiMinedNoteField {
    name: string;
    value: string;
}

export interface AnkiMinedNote {
    noteId: number;
    modelName: string;
    tags: string[];
    expression: string;
    reading: string;
    meaning: string;
    note: string;
    sentence: string;
    sentenceTranslation: string;
    frequency: string;
    pitch: string;
    source: string;
    fields: AnkiMinedNoteField[];
    media: AnkiMinedNoteMediaRef[];
}

export interface AnkiMinedNotesRequest {
    expression: string;
}

export type AnkiMinedNotesResponse =
    | { ok: true; notes: AnkiMinedNote[] }
    | { ok: false; error: AnkiError };

export interface AnkiMediaFileRequest {
    filename: string;
}

export type AnkiMediaFileResponse =
    | { ok: true; filename: string; mime: string; data: string }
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
    minedNotes: (request: AnkiMinedNotesRequest) => Promise<AnkiMinedNotesResponse>;
    mediaFile: (request: AnkiMediaFileRequest) => Promise<AnkiMediaFileResponse>;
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

const HEX_DIGITS = /^[0-9a-fA-F]+$/;
const DECIMAL_DIGITS = /^[0-9]+$/;

const NAMED_HTML_ENTITIES: Readonly<Record<string, string>> = {
    nbsp: ' ',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    amp: '&',
    mdash: '—',
    ndash: '–',
    hellip: '…',
    rsquo: '’',
    lsquo: '‘',
    rdquo: '”',
    ldquo: '“'
};

function isAllowedCodePoint(code: number): boolean {
    if (!Number.isInteger(code) || code <= 0 || code > 0x10ffff) {
        return false;
    }
    if (code >= 0xd800 && code <= 0xdfff) {
        return false;
    }
    if ((code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) || code === 0x7f || (code >= 0x80 && code <= 0x9f)) {
        return false;
    }
    return true;
}

function decodeNumericEntity(entity: string): string | null {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
        const hex = entity.slice(2);
        if (!HEX_DIGITS.test(hex)) {
            return null;
        }
        const code = Number.parseInt(hex, 16);
        return isAllowedCodePoint(code) ? String.fromCodePoint(code) : null;
    }
    if (entity.startsWith('#')) {
        const decimal = entity.slice(1);
        if (!DECIMAL_DIGITS.test(decimal)) {
            return null;
        }
        const code = Number.parseInt(decimal, 10);
        return isAllowedCodePoint(code) ? String.fromCodePoint(code) : null;
    }
    return Object.hasOwn(NAMED_HTML_ENTITIES, entity) ? (NAMED_HTML_ENTITIES[entity] ?? null) : null;
}

function findTagEnd(input: string, start: number): number {
    let quote = '';
    let sawEquals = false;
    for (let index = start; index < input.length; index += 1) {
        const ch = input[index] as string;
        if (quote.length > 0) {
            if (ch === quote) {
                quote = '';
            }
        } else if (sawEquals && (ch === '"' || ch === "'")) {
            quote = ch;
            sawEquals = false;
        } else if (ch === '=') {
            sawEquals = true;
        } else if (ch === '>') {
            return index;
        } else if (!/\s/.test(ch)) {
            sawEquals = false;
        }
    }
    return -1;
}

function tagNameAt(input: string, openIndex: number): { closing: boolean; name: string; end: number } | 'eof' | null {
    let cursor = openIndex + 1;
    if (cursor >= input.length) {
        return 'eof';
    }
    let closing = false;
    if (input[cursor] === '/') {
        closing = true;
        cursor += 1;
        if (cursor >= input.length) {
            return 'eof';
        }
    }
    const nameStart = cursor;
    while (cursor < input.length && /[a-zA-Z0-9]/.test(input[cursor] as string)) {
        cursor += 1;
    }
    if (cursor === nameStart) {
        return null;
    }
    const end = findTagEnd(input, cursor);
    if (end === -1) {
        return 'eof';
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
    let noMoreTagEnds = false;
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
            if (noMoreTagEnds) {
                if (skipDepth === 0) {
                    appendText(ch);
                }
                index += 1;
                continue;
            }
            const tag = tagNameAt(raw, index);
            if (tag === 'eof') {
                noMoreTagEnds = true;
                if (skipDepth === 0) {
                    appendText(ch);
                }
                index += 1;
                continue;
            }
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

export function ankiMediaCacheKey(kind: 'image' | 'audio', filename: string): string {
    return `${kind}\n${filename}`;
}

export function isValidAnkiBase64(data: string): boolean {
    if (data.length === 0 || data.length > ANKI_MAX_MEDIA_BASE64_BYTES || data.length % 4 !== 0) {
        return false;
    }
    const padLength = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
    const body = padLength === 0 ? data : data.slice(0, data.length - padLength);
    return !NON_BASE64_CHAR.test(body);
}

function hasControlOrPathSeparator(value: string): boolean {
    for (let index = 0; index < value.length; index += 1) {
        const code = value.charCodeAt(index);
        if (
            code <= 0x1f ||
            (code >= 0x7f && code <= 0x9f) ||
            code === 0x2f ||
            code === 0x5c ||
            code === 0x3a ||
            (code >= 0x202a && code <= 0x202e) ||
            (code >= 0x2066 && code <= 0x2069)
        ) {
            return true;
        }
    }
    return false;
}

export function isSafeAnkiRetrieveFilename(filename: string): boolean {
    if (filename.length === 0 || filename.length > ANKI_MAX_NAME_LENGTH || filename.trim() !== filename) {
        return false;
    }
    if (filename.startsWith('.') || filename.includes('..') || hasControlOrPathSeparator(filename)) {
        return false;
    }
    return ANKI_RETRIEVE_MEDIA_PATTERN.test(filename);
}

export function ankiMediaInfoOf(filename: string): { kind: 'image' | 'audio'; mime: string } | null {
    if (!isSafeAnkiRetrieveFilename(filename)) {
        return null;
    }
    const dot = filename.lastIndexOf('.');
    if (dot === -1) {
        return null;
    }
    const extension = filename.slice(dot + 1).toLowerCase();
    return Object.hasOwn(ANKI_MEDIA_MIME_BY_EXTENSION, extension) ? ANKI_MEDIA_MIME_BY_EXTENSION[extension] ?? null : null;
}

function decodeEntitiesInAttribute(raw: string): string {
    let output = '';
    let index = 0;
    while (index < raw.length) {
        const ch = raw[index] as string;
        if (ch === '&') {
            const windowEnd = Math.min(raw.length, index + 13);
            const relSemi = raw.slice(index + 1, windowEnd).indexOf(';');
            if (relSemi !== -1) {
                const semiIndex = index + 1 + relSemi;
                const decoded = decodeNumericEntity(raw.slice(index + 1, semiIndex));
                if (decoded !== null) {
                    output += decoded;
                    index = semiIndex + 1;
                    continue;
                }
            }
        }
        output += ch;
        index += 1;
    }
    return output;
}

function readImgSrcAttribute(input: string, start: number, end: number): string | null {
    let cursor = start;
    while (cursor < end) {
        while (cursor < end && /[\s/]/.test(input[cursor] as string)) {
            cursor += 1;
        }
        const nameStart = cursor;
        while (cursor < end && /[a-zA-Z0-9_:-]/.test(input[cursor] as string)) {
            cursor += 1;
        }
        if (cursor === nameStart) {
            cursor += 1;
            continue;
        }
        const attrName = input.slice(nameStart, cursor).toLowerCase();
        while (cursor < end && /\s/.test(input[cursor] as string)) {
            cursor += 1;
        }
        if (cursor >= end || input[cursor] !== '=') {
            continue;
        }
        cursor += 1;
        while (cursor < end && /\s/.test(input[cursor] as string)) {
            cursor += 1;
        }
        if (cursor >= end) {
            return null;
        }
        let value: string;
        const quote = input[cursor] as string;
        if (quote === '"' || quote === "'") {
            const closeQuote = input.indexOf(quote, cursor + 1);
            if (closeQuote === -1 || closeQuote > end) {
                return null;
            }
            value = input.slice(cursor + 1, closeQuote);
            cursor = closeQuote + 1;
        } else {
            const valueStart = cursor;
            while (cursor < end && !/\s/.test(input[cursor] as string)) {
                cursor += 1;
            }
            value = input.slice(valueStart, cursor);
        }
        if (attrName === 'src') {
            return decodeEntitiesInAttribute(value);
        }
    }
    return null;
}

export function extractAnkiMediaRefs(raw: string, fieldName: string): AnkiMinedNoteMediaRef[] {
    if (raw.length === 0) {
        return [];
    }
    const input = raw.length > MAX_MEDIA_SCAN_LENGTH ? raw.slice(0, MAX_MEDIA_SCAN_LENGTH) : raw;
    const refs: AnkiMinedNoteMediaRef[] = [];
    const seen = new Set<string>();
    const pushRef = (rawFilename: string, expectedKind: 'image' | 'audio'): void => {
        if (refs.length >= ANKI_MAX_MINED_MEDIA_REFS) {
            return;
        }
        const trimmed = rawFilename.trim();
        const info = ankiMediaInfoOf(trimmed);
        if (info === null || info.kind !== expectedKind) {
            return;
        }
        const key = ankiMediaCacheKey(expectedKind, trimmed);
        if (seen.has(key)) {
            return;
        }
        seen.add(key);
        refs.push({ kind: expectedKind, filename: trimmed, fieldName });
    };
    let skipTag: 'script' | 'style' | null = null;
    let noMoreTagEnds = false;
    let noMoreCloseBrackets = false;
    let index = 0;
    while (index < input.length && refs.length < ANKI_MAX_MINED_MEDIA_REFS) {
        const ch = input[index] as string;
        if (ch === '<') {
            if (input.startsWith('<!--', index)) {
                const commentEnd = input.indexOf('-->', index + 4);
                index = commentEnd === -1 ? input.length : commentEnd + 3;
                continue;
            }
            if (noMoreTagEnds) {
                index += 1;
                continue;
            }
            const tag = tagNameAt(input, index);
            if (tag === 'eof') {
                noMoreTagEnds = true;
                index += 1;
                continue;
            }
            if (tag === null) {
                index += 1;
                continue;
            }
            if (skipTag !== null) {
                if (tag.closing && tag.name === skipTag) {
                    skipTag = null;
                }
                index = tag.end + 1;
                continue;
            }
            if (!tag.closing && (tag.name === 'script' || tag.name === 'style')) {
                skipTag = tag.name;
            } else if (!tag.closing && tag.name === 'img') {
                const attrStart = index + 1 + tag.name.length;
                const src = readImgSrcAttribute(input, attrStart, tag.end);
                if (src !== null) {
                    pushRef(src, 'image');
                }
            }
            index = tag.end + 1;
            continue;
        }
        if (skipTag === null && !noMoreCloseBrackets && ch === '[' && input.slice(index, index + 7).toLowerCase() === '[sound:') {
            const closeBracket = input.indexOf(']', index + 7);
            if (closeBracket === -1) {
                noMoreCloseBrackets = true;
                index += 7;
                continue;
            }
            pushRef(input.slice(index + 7, closeBracket), 'audio');
            index = closeBracket + 1;
            continue;
        }
        index += 1;
    }
    return refs;
}

const BLOCK_END_TAGS = new Set(['p', 'div', 'li', 'tr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);

export function ankiHtmlToPlainText(raw: string): string {
    if (raw.length === 0) {
        return '';
    }
    const input = raw.length > MAX_HTML_PLAIN_SCAN_LENGTH ? raw.slice(0, MAX_HTML_PLAIN_SCAN_LENGTH) : raw;
    let output = '';
    let skipScriptOrStyle: 'script' | 'style' | null = null;
    let skipRubyDepth = 0;
    let noMoreTagEnds = false;
    let noMoreCloseBrackets = false;
    let index = 0;

    while (index < input.length) {
        const ch = input[index] as string;
        if (ch === '<') {
            if (input.startsWith('<!--', index)) {
                const commentEnd = input.indexOf('-->', index + 4);
                index = commentEnd === -1 ? input.length : commentEnd + 3;
                continue;
            }
            if (noMoreTagEnds) {
                if (skipScriptOrStyle === null && skipRubyDepth === 0) {
                    output += ch;
                }
                index += 1;
                continue;
            }
            const tag = tagNameAt(input, index);
            if (tag === 'eof') {
                noMoreTagEnds = true;
                if (skipScriptOrStyle === null && skipRubyDepth === 0) {
                    output += ch;
                }
                index += 1;
                continue;
            }
            if (tag === null) {
                if (skipScriptOrStyle === null && skipRubyDepth === 0) {
                    output += ch;
                }
                index += 1;
                continue;
            }
            if (skipScriptOrStyle !== null) {
                if (tag.closing && tag.name === skipScriptOrStyle) {
                    skipScriptOrStyle = null;
                }
                index = tag.end + 1;
                continue;
            }
            if (!tag.closing && (tag.name === 'script' || tag.name === 'style')) {
                skipScriptOrStyle = tag.name;
            } else if (tag.name === 'rt' || tag.name === 'rp') {
                if (tag.closing) {
                    if (skipRubyDepth > 0) {
                        skipRubyDepth -= 1;
                    }
                } else {
                    skipRubyDepth += 1;
                }
            } else if (tag.closing && tag.name === 'ruby' && skipRubyDepth > 0) {
                skipRubyDepth = 0;
            } else if (skipRubyDepth === 0) {
                if (tag.name === 'br' || (tag.closing && BLOCK_END_TAGS.has(tag.name))) {
                    output += '\n';
                } else if (!tag.closing && tag.name === 'li') {
                    output += '• ';
                }
            }
            index = tag.end + 1;
            continue;
        }
        if (skipScriptOrStyle !== null || skipRubyDepth > 0) {
            index += 1;
            continue;
        }
        if (!noMoreCloseBrackets && ch === '[' && input.slice(index, index + 7).toLowerCase() === '[sound:') {
            const closeBracket = input.indexOf(']', index + 7);
            if (closeBracket === -1) {
                noMoreCloseBrackets = true;
                output += ch;
                index += 1;
            } else {
                index = closeBracket + 1;
            }
            continue;
        }
        if (ch === '&') {
            const windowEnd = Math.min(input.length, index + 13);
            const semi = input.slice(index + 1, windowEnd).indexOf(';');
            if (semi !== -1) {
                const absSemi = index + 1 + semi;
                const decoded = decodeNumericEntity(input.slice(index + 1, absSemi));
                if (decoded !== null) {
                    output += decoded;
                    index = absSemi + 1;
                    continue;
                }
            }
        }
        output += ch;
        index += 1;
    }

    const cleaned = output
        .replace(/\r\n?/g, '\n')
        .split('\n')
        .map((line) => {
            return line.replace(/[ \t]+/g, ' ').trim();
        })
        .filter((line) => {
            return line.length > 0;
        })
        .join('\n');
    return cleaned.slice(0, ANKI_MAX_TEXT_FIELD_LENGTH);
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
