import {
    ANKI_DEFAULT_CONNECT_URL,
    ANKI_DEFAULT_DECK_NAME,
    ANKI_DEFAULT_FIELD_MAP,
    ANKI_DEFAULT_MODEL_NAME,
    ANKI_MAX_MEDIA_BASE64_BYTES,
    ANKI_MAX_MINED_EXTRA_FIELDS,
    ANKI_MAX_MINED_MEDIA_REFS,
    ANKI_MAX_MINED_NOTES,
    ANKI_MAX_NAME_LENGTH,
    ankiHtmlToPlainText,
    ankiMediaCacheKey,
    ankiMediaInfoOf,
    buildAnkiMiningModel,
    extractAnkiMediaRefs,
    isValidAnkiBase64,
    normalizeAnkiExpression,
    validateAnkiConnectUrl,
    type AnkiAddCardResponse,
    type AnkiCreateModel,
    type AnkiEnsureModelResponse,
    type AnkiError,
    type AnkiFieldMap,
    type AnkiKnownWordsResponse,
    type AnkiMediaFileResponse,
    type AnkiMinedNote,
    type AnkiMinedNoteField,
    type AnkiMinedNoteMediaRef,
    type AnkiMinedNotesResponse,
    type AnkiModelFieldsResponse,
    type AnkiNote,
    type AnkiSettings,
    type AnkiStatusResponse
} from '@shared/anki';

const API_VERSION = 6;
const REQUEST_TIMEOUT_MS = 5000;
const WRITE_TIMEOUT_MS = 15000;
const RETRY_DELAY_MS = 200;
const DEFAULT_RETRIES = 1;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MEDIA_ENVELOPE_OVERHEAD_BYTES = 1024;
const SIZE_LIMIT_ERROR = 'Response body exceeds size limit.';
const NOTES_INFO_BATCH_SIZE = 100;
const MINED_NOTES_BATCH_SIZE = 20;
const MAX_MINED_NOTE_CANDIDATES = 500;
const MAX_MINED_NOTES = ANKI_MAX_MINED_NOTES;
const MAX_KNOWN_NOTE_IDS = 20_000;
const READ_ONLY_ACTIONS = new Set(['version', 'deckNames', 'modelNames', 'modelFieldNames', 'findNotes', 'notesInfo', 'retrieveMediaFile']);

export type AnkiFetch = (
    url: string,
    init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal; redirect?: RequestRedirect }
) => Promise<Response>;

export interface AnkiClientOptions {
    fetchImpl?: AnkiFetch;
    timeoutMs?: number;
    writeTimeoutMs?: number;
    retries?: number;
    delayMs?: number;
    sleep?: (ms: number) => Promise<void>;
}

type AnkiCallResult<T> = { ok: true; value: T } | { ok: false; error: AnkiError };

interface AnkiEnvelope {
    result?: unknown;
    error?: unknown;
}

function defaultSleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
        setTimeout(resolve, ms);
    });
}

function classifyApiError(message: string): AnkiError {
    if (message.toLowerCase().includes('duplicate')) {
        return { code: 'duplicate', message };
    }
    return { code: 'api', message };
}

function noteParams(note: AnkiNote, allowDuplicate: boolean): Record<string, unknown> {
    const params: Record<string, unknown> = {
        deckName: note.deckName,
        modelName: note.modelName,
        fields: note.fields,
        tags: note.tags,
        options: { allowDuplicate, duplicateScope: 'deck' }
    };
    if (note.audio.length > 0) {
        params.audio = note.audio;
    }
    if (note.picture.length > 0) {
        params.picture = note.picture;
    }
    return params;
}

function escapeAnkiQueryValue(value: string): string {
    return value.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
}

function isNumberArray(value: unknown): value is number[] {
    return Array.isArray(value) && value.every((item) => {
        return typeof item === 'number' && Number.isInteger(item);
    });
}

function extractFieldText(entry: unknown, fieldName: string): string {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
        return '';
    }
    const fields = (entry as { fields?: unknown }).fields;
    if (fields === null || typeof fields !== 'object' || Array.isArray(fields)) {
        return '';
    }
    if (!Object.hasOwn(fields, fieldName)) {
        return '';
    }
    const field = (fields as Record<string, unknown>)[fieldName];
    if (field === null || typeof field !== 'object' || Array.isArray(field)) {
        return '';
    }
    const value = (field as { value?: unknown }).value;
    return typeof value === 'string' ? normalizeAnkiExpression(value) : '';
}

function extractRawFieldMap(entry: unknown): Array<[string, string]> {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
        return [];
    }
    const fields = (entry as { fields?: unknown }).fields;
    if (fields === null || typeof fields !== 'object' || Array.isArray(fields)) {
        return [];
    }
    const pairs: Array<[string, string]> = [];
    for (const [name, rawField] of Object.entries(fields)) {
        if (rawField === null || typeof rawField !== 'object' || Array.isArray(rawField)) {
            continue;
        }
        const value = (rawField as { value?: unknown }).value;
        if (typeof value === 'string') {
            pairs.push([name, value]);
        }
    }
    return pairs;
}

function buildMinedNote(entry: unknown, targetExpression: string, fieldMap: AnkiFieldMap): AnkiMinedNote | null {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
        return null;
    }
    const record = entry as { noteId?: unknown; modelName?: unknown; tags?: unknown };
    const noteId = typeof record.noteId === 'number' && Number.isInteger(record.noteId) ? record.noteId : null;
    if (noteId === null) {
        return null;
    }
    const rawEntries = extractRawFieldMap(entry);
    const byName = new Map<string, string>(rawEntries);
    const expressionField = fieldMap.expression.trim() || ANKI_DEFAULT_FIELD_MAP.expression;
    const rawExpression = byName.get(expressionField) ?? '';
    if (normalizeAnkiExpression(rawExpression) !== targetExpression) {
        return null;
    }
    const mappedNames = new Set<string>([expressionField]);
    const readMapped = (key: keyof AnkiFieldMap): string => {
        const name = fieldMap[key].trim();
        if (name.length === 0) {
            return '';
        }
        mappedNames.add(name);
        return ankiHtmlToPlainText(byName.get(name) ?? '');
    };
    const expression = readMapped('expression') || targetExpression;
    const reading = readMapped('reading');
    const meaning = readMapped('meaning');
    const noteFieldName = fieldMap.note.trim();
    const meaningFieldName = fieldMap.meaning.trim();
    const note = noteFieldName.length > 0 && noteFieldName === meaningFieldName ? '' : readMapped('note');
    const sentence = readMapped('sentence');
    const sentenceTranslation = readMapped('sentenceTranslation');
    const frequency = readMapped('frequency');
    const pitch = readMapped('pitch');
    const source = readMapped('source');
    if (fieldMap.wordAudio.trim().length > 0) {
        mappedNames.add(fieldMap.wordAudio.trim());
    }
    if (fieldMap.sentenceAudio.trim().length > 0) {
        mappedNames.add(fieldMap.sentenceAudio.trim());
    }
    if (fieldMap.picture.trim().length > 0) {
        mappedNames.add(fieldMap.picture.trim());
    }
    const extraFields: AnkiMinedNoteField[] = [];
    const media: AnkiMinedNoteMediaRef[] = [];
    const seenMedia = new Set<string>();
    for (const [name, rawValue] of rawEntries) {
        if (media.length < ANKI_MAX_MINED_MEDIA_REFS) {
            for (const ref of extractAnkiMediaRefs(rawValue, name)) {
                const key = ankiMediaCacheKey(ref.kind, ref.filename);
                if (!seenMedia.has(key)) {
                    seenMedia.add(key);
                    media.push(ref);
                    if (media.length >= ANKI_MAX_MINED_MEDIA_REFS) {
                        break;
                    }
                }
            }
        }
        if (!mappedNames.has(name) && extraFields.length < ANKI_MAX_MINED_EXTRA_FIELDS) {
            const plain = ankiHtmlToPlainText(rawValue);
            if (plain.length > 0) {
                extraFields.push({ name, value: plain });
            }
        }
    }
    const tags = Array.isArray(record.tags)
        ? record.tags
              .filter((tag): tag is string => {
                  return typeof tag === 'string' && tag.trim().length > 0;
              })
              .map((tag) => {
                  return tag.trim();
              })
        : [];
    return {
        noteId,
        modelName: typeof record.modelName === 'string' ? record.modelName : '',
        tags,
        expression,
        reading,
        meaning,
        note,
        sentence,
        sentenceTranslation,
        frequency,
        pitch,
        source,
        fields: extraFields,
        media
    };
}

function hasAnkiWildcardChar(value: string): boolean {
    return value.includes('*') || value.includes('_');
}

function buildAbortSignal(timeoutMs: number, externalSignal?: AbortSignal): AbortSignal {
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    if (externalSignal === undefined) {
        return timeoutSignal;
    }
    return AbortSignal.any([timeoutSignal, externalSignal]);
}

function isStringArray(value: unknown): value is string[] {
    return Array.isArray(value) && value.every((item) => {
        return typeof item === 'string';
    });
}

async function readResponseTextLimited(response: Response, maxBytes: number): Promise<string | null> {
    const contentLength = Number(response.headers.get('content-length') ?? '');
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
        await response.body?.cancel();
        return null;
    }
    const reader = response.body?.getReader();
    if (reader === undefined) {
        const text = await response.text();
        return Buffer.byteLength(text, 'utf-8') <= maxBytes ? text : null;
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) {
            break;
        }
        total += value.byteLength;
        if (total > maxBytes) {
            await reader.cancel();
            return null;
        }
        chunks.push(value);
    }
    return Buffer.concat(chunks).toString('utf-8');
}

export class AnkiClient {
    private readonly url: string | null;
    private readonly fetchImpl: AnkiFetch;
    private readonly timeoutMs: number;
    private readonly writeTimeoutMs: number;
    private readonly retries: number;
    private readonly delayMs: number;
    private readonly sleep: (ms: number) => Promise<void>;

    constructor(url: string = ANKI_DEFAULT_CONNECT_URL, options: AnkiClientOptions = {}) {
        this.url = validateAnkiConnectUrl(url);
        this.fetchImpl = options.fetchImpl ?? fetch;
        this.timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
        this.writeTimeoutMs = options.writeTimeoutMs ?? WRITE_TIMEOUT_MS;
        this.retries = options.retries ?? DEFAULT_RETRIES;
        this.delayMs = options.delayMs ?? RETRY_DELAY_MS;
        this.sleep = options.sleep ?? defaultSleep;
    }

    async version(): Promise<AnkiCallResult<number>> {
        const result = await this.call('version', null);
        if (!result.ok) {
            return result;
        }
        if (typeof result.value !== 'number' || !Number.isFinite(result.value)) {
            return { ok: false, error: { code: 'invalid-response', message: 'Unexpected AnkiConnect version response.' } };
        }
        return { ok: true, value: result.value };
    }

    async deckNames(): Promise<AnkiCallResult<string[]>> {
        return this.callStringList('deckNames', null);
    }

    async modelNames(): Promise<AnkiCallResult<string[]>> {
        return this.callStringList('modelNames', null);
    }

    async modelFieldNames(modelName: string): Promise<AnkiModelFieldsResponse> {
        const result = await this.callStringList('modelFieldNames', { modelName });
        return result.ok ? { ok: true, fields: result.value } : result;
    }

    async createModel(model: AnkiCreateModel): Promise<AnkiCallResult<null>> {
        const result = await this.call('createModel', model);
        return result.ok ? { ok: true, value: null } : result;
    }

    async ensureModel(modelName: string = ANKI_DEFAULT_MODEL_NAME, fieldMap: AnkiFieldMap = ANKI_DEFAULT_FIELD_MAP): Promise<AnkiEnsureModelResponse> {
        const target = modelName.trim().length > 0 ? modelName.trim() : ANKI_DEFAULT_MODEL_NAME;
        const models = await this.modelNames();
        if (!models.ok) {
            return models;
        }
        if (models.value.includes(target)) {
            return { ok: true, created: false };
        }
        const created = await this.createModel(buildAnkiMiningModel(target, fieldMap));
        return created.ok ? { ok: true, created: true } : created;
    }

    async status(modelName: string = ANKI_DEFAULT_MODEL_NAME): Promise<AnkiStatusResponse> {
        const version = await this.version();
        if (!version.ok) {
            return version;
        }
        const [decks, models] = await Promise.all([this.deckNames(), this.modelNames()]);
        if (!decks.ok) {
            return decks;
        }
        if (!models.ok) {
            return models;
        }
        return {
            ok: true,
            version: version.value,
            decks: decks.value,
            models: models.value,
            hasDefaultModel: models.value.includes(modelName)
        };
    }

    async addNote(note: AnkiNote, allowDuplicate: boolean): Promise<AnkiAddCardResponse> {
        const result = await this.call('addNote', { note: noteParams(note, allowDuplicate) });
        if (!result.ok) {
            return result;
        }
        if (result.value === null || result.value === undefined) {
            return { ok: false, error: { code: 'duplicate', message: 'The note could not be added (likely a duplicate).' } };
        }
        if (typeof result.value !== 'number' || !Number.isFinite(result.value)) {
            return { ok: false, error: { code: 'invalid-response', message: 'Unexpected AnkiConnect note ID response.' } };
        }
        return { ok: true, noteId: result.value };
    }

    async knownWords(
        deckName: string = ANKI_DEFAULT_DECK_NAME,
        fieldName: string = ANKI_DEFAULT_FIELD_MAP.expression
    ): Promise<AnkiKnownWordsResponse> {
        const targetDeck = deckName.trim().length > 0 ? deckName.trim() : ANKI_DEFAULT_DECK_NAME;
        const targetField = fieldName.trim().length > 0 ? fieldName.trim() : ANKI_DEFAULT_FIELD_MAP.expression;
        const found = await this.call('findNotes', { query: `deck:"${escapeAnkiQueryValue(targetDeck)}"` });
        if (!found.ok) {
            return found;
        }
        if (!isNumberArray(found.value)) {
            return { ok: false, error: { code: 'invalid-response', message: 'Unexpected findNotes response.' } };
        }
        const ids = found.value.slice(0, MAX_KNOWN_NOTE_IDS);
        const words = new Set<string>();
        const stack: number[][] = [];
        for (let offset = ids.length; offset > 0; offset -= NOTES_INFO_BATCH_SIZE) {
            const start = Math.max(0, offset - NOTES_INFO_BATCH_SIZE);
            stack.push(ids.slice(start, offset));
        }
        while (stack.length > 0) {
            const batch = stack.pop() as number[];
            const entriesResult = await this.fetchNotesInfoChunked(batch);
            if (!entriesResult.ok) {
                return entriesResult;
            }
            for (const entry of entriesResult.value) {
                const text = extractFieldText(entry, targetField);
                if (text.length > 0) {
                    words.add(text);
                }
            }
        }
        return { ok: true, deckName: targetDeck, fieldName: targetField, words: [...words] };
    }

    async minedNotes(
        expression: string,
        settings: Pick<AnkiSettings, 'deckName' | 'fieldMap'>,
        signal?: AbortSignal
    ): Promise<AnkiMinedNotesResponse> {
        const targetExpression = normalizeAnkiExpression(expression);
        if (targetExpression.length === 0) {
            return { ok: true, notes: [] };
        }
        const targetDeck = (settings.deckName.trim() || ANKI_DEFAULT_DECK_NAME).slice(0, ANKI_MAX_NAME_LENGTH);
        const targetField = (settings.fieldMap.expression.trim() || ANKI_DEFAULT_FIELD_MAP.expression).slice(0, ANKI_MAX_NAME_LENGTH);
        const deckQuery = `deck:"${escapeAnkiQueryValue(targetDeck)}"`;
        const canUseWildcardQuery = !hasAnkiWildcardChar(targetExpression);
        const primaryQuery = canUseWildcardQuery
            ? `${deckQuery} "${escapeAnkiQueryValue(targetField)}:*${escapeAnkiQueryValue(targetExpression)}*"`
            : deckQuery;
        const primaryFound = await this.call('findNotes', { query: primaryQuery }, MAX_RESPONSE_BYTES, signal);
        if (!primaryFound.ok) {
            return primaryFound;
        }
        if (!isNumberArray(primaryFound.value)) {
            return { ok: false, error: { code: 'invalid-response', message: 'Unexpected findNotes response.' } };
        }
        const primaryResult = await this.collectMinedNotes(primaryFound.value, targetExpression, settings.fieldMap, signal);
        if (!primaryResult.ok) {
            return primaryResult;
        }
        if (primaryResult.value.notes.length > 0 || !canUseWildcardQuery) {
            return { ok: true, notes: primaryResult.value.notes };
        }
        const fallbackFound = await this.call('findNotes', { query: deckQuery }, MAX_RESPONSE_BYTES, signal);
        if (!fallbackFound.ok) {
            return fallbackFound;
        }
        if (!isNumberArray(fallbackFound.value)) {
            return { ok: false, error: { code: 'invalid-response', message: 'Unexpected findNotes response.' } };
        }
        const remainingIds = fallbackFound.value.filter((id) => {
            return !primaryResult.value.checkedIds.has(id);
        });
        const fallbackResult = await this.collectMinedNotes(remainingIds, targetExpression, settings.fieldMap, signal);
        if (!fallbackResult.ok) {
            return fallbackResult;
        }
        return { ok: true, notes: fallbackResult.value.notes };
    }

    private async collectMinedNotes(
        rawIds: readonly number[],
        targetExpression: string,
        fieldMap: AnkiFieldMap,
        signal?: AbortSignal
    ): Promise<AnkiCallResult<{ notes: AnkiMinedNote[]; checkedIds: Set<number> }>> {
        const uniqueIds = [...new Set(rawIds)];
        const candidateIds = uniqueIds
            .sort((left, right) => {
                return right - left;
            })
            .slice(0, MAX_MINED_NOTE_CANDIDATES);
        const checkedIds = new Set<number>();
        const matched: AnkiMinedNote[] = [];
        for (let offset = 0; offset < candidateIds.length && matched.length < MAX_MINED_NOTES; offset += MINED_NOTES_BATCH_SIZE) {
            const batch = candidateIds.slice(offset, offset + MINED_NOTES_BATCH_SIZE);
            for (const id of batch) {
                checkedIds.add(id);
            }
            const entriesResult = await this.fetchNotesInfoChunked(batch, signal);
            if (!entriesResult.ok) {
                return entriesResult;
            }
            for (const entry of entriesResult.value) {
                const parsed = buildMinedNote(entry, targetExpression, fieldMap);
                if (parsed !== null) {
                    matched.push(parsed);
                }
            }
        }
        matched.sort((left, right) => {
            return right.noteId - left.noteId;
        });
        return { ok: true, value: { notes: matched.slice(0, MAX_MINED_NOTES), checkedIds } };
    }

    private async fetchNotesInfoChunked(initialBatch: number[], signal?: AbortSignal): Promise<AnkiCallResult<unknown[]>> {
        const collected: unknown[] = [];
        const stack: number[][] = [initialBatch];
        while (stack.length > 0) {
            const batch = stack.pop() as number[];
            if (batch.length === 0) {
                continue;
            }
            const info = await this.call('notesInfo', { notes: batch }, MAX_RESPONSE_BYTES, signal);
            if (!info.ok) {
                if (info.error.code === 'invalid-response' && info.error.message === SIZE_LIMIT_ERROR && batch.length > 1) {
                    const chunkSize = batch.length >= 8 ? Math.max(1, Math.floor(batch.length / 4)) : Math.floor(batch.length / 2);
                    for (let end = batch.length; end > 0; end -= chunkSize) {
                        const start = Math.max(0, end - chunkSize);
                        stack.push(batch.slice(start, end));
                    }
                    continue;
                }
                if (info.error.code === 'invalid-response' && info.error.message === SIZE_LIMIT_ERROR && batch.length === 1) {
                    continue;
                }
                return info;
            }
            if (!Array.isArray(info.value)) {
                return { ok: false, error: { code: 'invalid-response', message: 'Unexpected notesInfo response.' } };
            }
            for (const entry of info.value) {
                collected.push(entry);
            }
        }
        return { ok: true, value: collected };
    }

    async retrieveMediaFile(filename: string, signal?: AbortSignal): Promise<AnkiMediaFileResponse> {
        const mediaInfo = ankiMediaInfoOf(filename);
        if (mediaInfo === null) {
            return { ok: false, error: { code: 'api', message: 'Invalid Anki media filename.' } };
        }
        const result = await this.call(
            'retrieveMediaFile',
            { filename },
            ANKI_MAX_MEDIA_BASE64_BYTES + MEDIA_ENVELOPE_OVERHEAD_BYTES,
            signal
        );
        if (!result.ok) {
            return result;
        }
        if (typeof result.value !== 'string' || result.value.length === 0) {
            return { ok: false, error: { code: 'api', message: 'Media file not found in Anki.' } };
        }
        if (result.value.length > ANKI_MAX_MEDIA_BASE64_BYTES) {
            return { ok: false, error: { code: 'invalid-response', message: SIZE_LIMIT_ERROR } };
        }
        if (!isValidAnkiBase64(result.value)) {
            return { ok: false, error: { code: 'invalid-response', message: 'Invalid media base64 payload.' } };
        }
        return { ok: true, filename, mime: mediaInfo.mime, data: result.value };
    }

    private async callStringList(action: string, params: unknown): Promise<AnkiCallResult<string[]>> {
        const result = await this.call(action, params);
        if (!result.ok) {
            return result;
        }
        if (!isStringArray(result.value)) {
            return { ok: false, error: { code: 'invalid-response', message: `Unexpected ${action} response.` } };
        }
        return { ok: true, value: result.value };
    }

    private async call(
        action: string,
        params: unknown,
        maxBytes: number = MAX_RESPONSE_BYTES,
        signal?: AbortSignal
    ): Promise<AnkiCallResult<unknown>> {
        if (this.url === null) {
            return { ok: false, error: { code: 'api', message: 'AnkiConnect URL must be a local loopback HTTP/HTTPS address.' } };
        }
        const isReadOnly = READ_ONLY_ACTIONS.has(action);
        const maxAttempts = isReadOnly ? this.retries : 0;
        const timeoutMs = isReadOnly ? this.timeoutMs : this.writeTimeoutMs;
        const body = JSON.stringify(params === null ? { action, version: API_VERSION } : { action, version: API_VERSION, params });
        const isAborted = (): boolean => {
            return signal?.aborted === true;
        };
        let lastError: AnkiError = { code: 'connection', message: `Cannot reach AnkiConnect at ${this.url}.` };
        for (let attempt = 0; attempt <= maxAttempts; attempt += 1) {
            if (isAborted()) {
                return { ok: false, error: lastError };
            }
            if (attempt > 0) {
                await this.sleep(this.delayMs);
                if (isAborted()) {
                    return { ok: false, error: lastError };
                }
            }
            const outcome = await this.callOnce(this.url, body, timeoutMs, maxBytes, signal);
            if (outcome.ok || outcome.error.code !== 'connection' || outcome.timedOut || isAborted()) {
                return outcome.ok ? { ok: true, value: outcome.value } : { ok: false, error: outcome.error };
            }
            lastError = outcome.error;
        }
        return { ok: false, error: lastError };
    }

    private async callOnce(
        url: string,
        body: string,
        timeoutMs: number,
        maxBytes: number = MAX_RESPONSE_BYTES,
        externalSignal?: AbortSignal
    ): Promise<{ ok: true; value: unknown } | { ok: false; error: AnkiError; timedOut: boolean }> {
        let response: Response;
        try {
            response = await this.fetchImpl(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body,
                redirect: 'error',
                signal: buildAbortSignal(timeoutMs, externalSignal)
            });
        } catch (error) {
            const timedOut = error instanceof Error && error.name === 'TimeoutError';
            const message = error instanceof Error ? error.message : String(error);
            return { ok: false, error: { code: 'connection', message }, timedOut };
        }
        if (response.status >= 300 && response.status < 400) {
            return { ok: false, error: { code: 'http', message: `Unexpected redirect HTTP ${String(response.status)}` }, timedOut: false };
        }
        if (!response.ok) {
            return { ok: false, error: { code: 'http', message: `HTTP ${String(response.status)}` }, timedOut: false };
        }
        let rawText: string | null;
        try {
            rawText = await readResponseTextLimited(response, maxBytes);
        } catch {
            return { ok: false, error: { code: 'invalid-response', message: 'Response body could not be read.' }, timedOut: false };
        }
        if (rawText === null) {
            return { ok: false, error: { code: 'invalid-response', message: SIZE_LIMIT_ERROR }, timedOut: false };
        }
        let parsed: unknown;
        try {
            parsed = JSON.parse(rawText);
        } catch {
            return { ok: false, error: { code: 'invalid-response', message: 'Response is not valid JSON.' }, timedOut: false };
        }
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return { ok: false, error: { code: 'invalid-response', message: 'Response envelope is not an object.' }, timedOut: false };
        }
        const envelope = parsed as AnkiEnvelope;
        if (typeof envelope.error === 'string' && envelope.error.length > 0) {
            return { ok: false, error: classifyApiError(envelope.error), timedOut: false };
        }
        return { ok: true, value: envelope.result ?? null };
    }
}
