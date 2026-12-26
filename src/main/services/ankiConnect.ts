import {
    ANKI_DEFAULT_CONNECT_URL,
    ANKI_DEFAULT_DECK_NAME,
    ANKI_DEFAULT_FIELD_MAP,
    ANKI_DEFAULT_MODEL_NAME,
    buildAnkiMiningModel,
    normalizeAnkiExpression,
    validateAnkiConnectUrl,
    type AnkiAddCardResponse,
    type AnkiCreateModel,
    type AnkiEnsureModelResponse,
    type AnkiError,
    type AnkiFieldMap,
    type AnkiKnownWordsResponse,
    type AnkiModelFieldsResponse,
    type AnkiNote,
    type AnkiStatusResponse
} from '@shared/anki';

const API_VERSION = 6;
const REQUEST_TIMEOUT_MS = 5000;
const WRITE_TIMEOUT_MS = 15000;
const RETRY_DELAY_MS = 200;
const DEFAULT_RETRIES = 1;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const SIZE_LIMIT_ERROR = 'Response body exceeds size limit.';
const NOTES_INFO_BATCH_SIZE = 100;
const MAX_KNOWN_NOTE_IDS = 20_000;
const READ_ONLY_ACTIONS = new Set(['version', 'deckNames', 'modelNames', 'modelFieldNames', 'findNotes', 'notesInfo']);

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
            if (batch.length === 0) {
                continue;
            }
            const info = await this.call('notesInfo', { notes: batch });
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
                const text = extractFieldText(entry, targetField);
                if (text.length > 0) {
                    words.add(text);
                }
            }
        }
        return { ok: true, deckName: targetDeck, fieldName: targetField, words: [...words] };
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

    private async call(action: string, params: unknown): Promise<AnkiCallResult<unknown>> {
        if (this.url === null) {
            return { ok: false, error: { code: 'api', message: 'AnkiConnect URL must be a local loopback HTTP/HTTPS address.' } };
        }
        const isReadOnly = READ_ONLY_ACTIONS.has(action);
        const maxAttempts = isReadOnly ? this.retries : 0;
        const timeoutMs = isReadOnly ? this.timeoutMs : this.writeTimeoutMs;
        const body = JSON.stringify(params === null ? { action, version: API_VERSION } : { action, version: API_VERSION, params });
        let lastError: AnkiError = { code: 'connection', message: `Cannot reach AnkiConnect at ${this.url}.` };
        for (let attempt = 0; attempt <= maxAttempts; attempt += 1) {
            if (attempt > 0) {
                await this.sleep(this.delayMs);
            }
            const outcome = await this.callOnce(this.url, body, timeoutMs);
            if (outcome.ok || outcome.error.code !== 'connection' || outcome.timedOut) {
                return outcome.ok ? { ok: true, value: outcome.value } : { ok: false, error: outcome.error };
            }
            lastError = outcome.error;
        }
        return { ok: false, error: lastError };
    }

    private async callOnce(
        url: string,
        body: string,
        timeoutMs: number
    ): Promise<{ ok: true; value: unknown } | { ok: false; error: AnkiError; timedOut: boolean }> {
        let response: Response;
        try {
            response = await this.fetchImpl(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body,
                redirect: 'error',
                signal: AbortSignal.timeout(timeoutMs)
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
            rawText = await readResponseTextLimited(response, MAX_RESPONSE_BYTES);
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
