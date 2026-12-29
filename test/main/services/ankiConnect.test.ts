import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_ANKI_SETTINGS, buildAnkiNote } from '@shared/anki';
import { AnkiClient, type AnkiFetch } from '@main/services/ankiConnect';

function jsonResponse(body: unknown, status: number = 200): Response {
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

describe('AnkiClient', () => {
    it('fetches status including version, decks, models, and default model presence', async () => {
        const fetchImpl = vi.fn<AnkiFetch>(async (_url, init) => {
            const request = JSON.parse(init.body) as { action: string };
            if (request.action === 'version') {
                return jsonResponse({ result: 6, error: null });
            }
            if (request.action === 'deckNames') {
                return jsonResponse({ result: ['Default', 'Anime'], error: null });
            }
            return jsonResponse({ result: ['Basic', 'AnkiMining'], error: null });
        });
        const client = new AnkiClient('http://127.0.0.1:8765/', { fetchImpl, retries: 0 });

        const status = await client.status('AnkiMining');

        expect(status).toEqual({
            ok: true,
            version: 6,
            decks: ['Default', 'Anime'],
            models: ['Basic', 'AnkiMining'],
            hasDefaultModel: true
        });
    });

    it('creates the default model only when it is missing', async () => {
        const actions: string[] = [];
        const fetchImpl = vi.fn<AnkiFetch>(async (_url, init) => {
            const request = JSON.parse(init.body) as { action: string };
            actions.push(request.action);
            if (request.action === 'modelNames') {
                return jsonResponse({ result: ['Basic'], error: null });
            }
            return jsonResponse({ result: {}, error: null });
        });
        const client = new AnkiClient('http://127.0.0.1:8765', { fetchImpl, retries: 0 });

        expect(await client.ensureModel('AnkiMining')).toEqual({ ok: true, created: true });
        expect(actions).toEqual(['modelNames', 'createModel']);

        actions.length = 0;
        fetchImpl.mockImplementationOnce(async () => {
            return jsonResponse({ result: ['AnkiMining'], error: null });
        });
        expect(await client.ensureModel('AnkiMining')).toEqual({ ok: true, created: false });
        expect(actions).toEqual([]);
    });

    it('retries connection errors and succeeds when AnkiConnect starts responding', async () => {
        const sleep = vi.fn(async () => {
            return undefined;
        });
        const fetchImpl = vi
            .fn<AnkiFetch>()
            .mockRejectedValueOnce(new Error('ECONNREFUSED'))
            .mockResolvedValueOnce(jsonResponse({ result: 6, error: null }));
        const client = new AnkiClient('http://127.0.0.1:8765', { fetchImpl, retries: 1, delayMs: 5, sleep });

        expect(await client.version()).toEqual({ ok: true, value: 6 });
        expect(fetchImpl).toHaveBeenCalledTimes(2);
        expect(sleep).toHaveBeenCalledWith(5);
    });

    it('adds a note and classifies duplicate errors without retrying API errors', async () => {
        const note = buildAnkiNote(DEFAULT_ANKI_SETTINGS, {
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
        });
        const fetchImpl = vi
            .fn<AnkiFetch>()
            .mockResolvedValueOnce(jsonResponse({ result: 123456, error: null }))
            .mockResolvedValueOnce(jsonResponse({ result: null, error: 'cannot create note because it is a duplicate' }))
            .mockResolvedValueOnce(jsonResponse({ result: null, error: null }));
        const client = new AnkiClient('http://127.0.0.1:8765', { fetchImpl, retries: 2 });

        expect(await client.addNote(note, false)).toEqual({ ok: true, noteId: 123456 });
        expect(await client.addNote(note, false)).toEqual({
            ok: false,
            error: { code: 'duplicate', message: 'cannot create note because it is a duplicate' }
        });
        expect(await client.addNote(note, false)).toEqual({
            ok: false,
            error: { code: 'duplicate', message: 'The note could not be added (likely a duplicate).' }
        });
        expect(fetchImpl).toHaveBeenCalledTimes(3);
    });

    it('returns http and invalid-response errors cleanly', async () => {
        const fetchImpl = vi
            .fn<AnkiFetch>()
            .mockResolvedValueOnce(new Response('oops', { status: 500 }))
            .mockResolvedValueOnce(new Response('not-json', { status: 200 }))
            .mockResolvedValueOnce(jsonResponse(['unexpected']));
        const client = new AnkiClient('http://127.0.0.1:8765', { fetchImpl, retries: 0 });

        expect(await client.version()).toEqual({ ok: false, error: { code: 'http', message: 'HTTP 500' } });
        expect(await client.version()).toEqual({ ok: false, error: { code: 'invalid-response', message: 'Response is not valid JSON.' } });
        expect(await client.deckNames()).toEqual({ ok: false, error: { code: 'invalid-response', message: 'Response envelope is not an object.' } });
    });

    it('reads model field names and rejects non-loopback URLs and write retries', async () => {
        const fetchImpl = vi.fn<AnkiFetch>(async () => {
            return jsonResponse({ result: ['Expression', 'Reading'], error: null });
        });
        const client = new AnkiClient('http://127.0.0.1:8765', { fetchImpl, retries: 0 });
        expect(await client.modelFieldNames('AnkiMining')).toEqual({ ok: true, fields: ['Expression', 'Reading'] });

        const remoteClient = new AnkiClient('http://example.com:8765', { fetchImpl, retries: 0 });
        expect(await remoteClient.version()).toEqual({
            ok: false,
            error: { code: 'api', message: 'AnkiConnect URL must be a local loopback HTTP/HTTPS address.' }
        });

        const failingWrite = vi.fn<AnkiFetch>(async () => {
            throw new Error('ECONNRESET');
        });
        const writeClient = new AnkiClient('http://127.0.0.1:8765', { fetchImpl: failingWrite, retries: 3 });
        const note = buildAnkiNote(DEFAULT_ANKI_SETTINGS, {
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
        });
        expect((await writeClient.addNote(note, false)).ok).toBe(false);
        expect(failingWrite).toHaveBeenCalledTimes(1);
    });

    it('fetches known words from the configured deck in batches and normalizes HTML, ruby, and brackets', async () => {
        const ids = Array.from({ length: 105 }, (_item, index) => {
            return index + 1;
        });
        const fetchImpl = vi.fn<AnkiFetch>(async (_url, init) => {
            const payload = JSON.parse(init.body) as { action: string; params?: { query?: string; notes?: number[] } };
            if (payload.action === 'findNotes') {
                expect(payload.params?.query).toBe('deck:"Anime \\"JP\\""');
                return jsonResponse({ result: ids, error: null });
            }
            if (payload.action === 'notesInfo') {
                const notes = (payload.params?.notes ?? []).map((id) => {
                    if (id === 1) {
                        return { fields: { Expression: { value: '<ruby>猫<rt>ねこ</rt></ruby>' } } };
                    }
                    if (id === 2) {
                        return { fields: { Expression: { value: '<b>食べる</b>[たべる]' } } };
                    }
                    if (id === 105) {
                        return { fields: { Expression: { value: '解決' } } };
                    }
                    return { fields: { Expression: { value: '猫' } } };
                });
                return jsonResponse({ result: notes, error: null });
            }
            return jsonResponse({ result: null, error: 'unexpected action' });
        });
        const client = new AnkiClient('http://127.0.0.1:8765', { fetchImpl, retries: 0 });
        expect(await client.knownWords('Anime "JP"', 'Expression')).toEqual({
            ok: true,
            deckName: 'Anime "JP"',
            fieldName: 'Expression',
            words: ['猫', '食べる', '解決']
        });
        expect(fetchImpl).toHaveBeenCalledTimes(3);
    });

    it('splits oversized notesInfo batches, cancels rejected bodies, and skips single oversized or prototype fields', async () => {
        const cancelSpy = vi.fn(async () => {
            return undefined;
        });
        const fetchImpl = vi.fn<AnkiFetch>(async (_url, init) => {
            const payload = JSON.parse(init.body) as { action: string; params?: { notes?: number[] } };
            if (payload.action === 'findNotes') {
                return jsonResponse({ result: [1, 2, 3], error: null });
            }
            const notes = payload.params?.notes ?? [];
            if (notes.length > 1) {
                const body = new ReadableStream({
                    cancel: cancelSpy
                });
                return new Response(body, { status: 200, headers: { 'content-length': String(3 * 1024 * 1024) } });
            }
            if (notes[0] === 3) {
                return new Response('x', { status: 200, headers: { 'content-length': String(3 * 1024 * 1024) } });
            }
            const word = notes[0] === 1 ? '猫' : '犬';
            return jsonResponse({ result: [{ fields: { Expression: { value: word } } }], error: null });
        });
        const client = new AnkiClient('http://127.0.0.1:8765', { fetchImpl, retries: 0 });
        expect(await client.knownWords('Default', 'Expression')).toEqual({
            ok: true,
            deckName: 'Default',
            fieldName: 'Expression',
            words: ['猫', '犬']
        });
        expect(cancelSpy).toHaveBeenCalledTimes(1);

        const protoFetch = vi.fn<AnkiFetch>(async (_url, init) => {
            const payload = JSON.parse(init.body) as { action: string };
            if (payload.action === 'findNotes') {
                return jsonResponse({ result: [1], error: null });
            }
            return jsonResponse({ result: [{ fields: {} }], error: null });
        });
        const protoClient = new AnkiClient('http://127.0.0.1:8765', { fetchImpl: protoFetch, retries: 0 });
        expect(await protoClient.knownWords('Default', 'toString')).toEqual({
            ok: true,
            deckName: 'Default',
            fieldName: 'toString',
            words: []
        });
    });

    it('finds exact mined notes sorted newest-first, ignores substring false positives, and extracts extra fields, tags, and media refs', async () => {
        const queries: string[] = [];
        const fetchImpl = vi.fn<AnkiFetch>(async (_url, init) => {
            const request = JSON.parse(init.body) as { action: string; params?: { query?: string; notes?: number[] } };
            if (request.action === 'findNotes') {
                queries.push(request.params?.query ?? '');
                return jsonResponse({ result: [10, 30, 20], error: null });
            }
            if (request.action === 'notesInfo') {
                return jsonResponse({
                    result: [
                        {
                            noteId: 30,
                            modelName: 'AnkiMining',
                            tags: ['anime', ''],
                            fields: {
                                Expression: { value: '<ruby>食<rt>た</rt></ruby>べる' },
                                Reading: { value: 'たべる' },
                                Meaning: { value: '<ol><li>to eat</li><li>to consume</li></ol>' },
                                Note: { value: 'ichidan' },
                                Sentence: { value: 'パンを<b>食べる</b>。' },
                                SentenceTranslation: { value: 'Eat bread.' },
                                SentenceAudio: { value: '[sound:line30.mp3][sound:word30.mp3]' },
                                Picture: { value: '<img src="frame30.webp">' },
                                Frequency: { value: '120' },
                                Pitch: { value: '[2]' },
                                Source: { value: 'Show - Ep 1 @ 0:12' },
                                ExtraHint: { value: '<div>common</div>' }
                            }
                        },
                        {
                            noteId: 20,
                            modelName: 'AnkiMining',
                            tags: ['other'],
                            fields: {
                                Expression: { value: '食べるもの' },
                                Reading: { value: 'たべるもの' }
                            }
                        },
                        {
                            noteId: 10,
                            modelName: 'Custom',
                            tags: [],
                            fields: {
                                Expression: { value: '食べる' },
                                Reading: { value: 'たべる' },
                                Meaning: { value: 'eat' }
                            }
                        }
                    ],
                    error: null
                });
            }
            return jsonResponse({ result: null, error: null });
        });
        const client = new AnkiClient('http://127.0.0.1:8765', { fetchImpl, retries: 0 });
        const result = await client.minedNotes('食べる', {
            deckName: 'Anime "JP"',
            fieldMap: DEFAULT_ANKI_SETTINGS.fieldMap
        });

        expect(queries).toEqual(['deck:"Anime \\"JP\\"" "Expression:*食べる*"']);
        expect(result).toEqual({
            ok: true,
            notes: [
                {
                    noteId: 30,
                    modelName: 'AnkiMining',
                    tags: ['anime'],
                    expression: '食べる',
                    reading: 'たべる',
                    meaning: '• to eat\n• to consume',
                    note: 'ichidan',
                    sentence: 'パンを食べる。',
                    sentenceTranslation: 'Eat bread.',
                    frequency: '120',
                    pitch: '[2]',
                    source: 'Show - Ep 1 @ 0:12',
                    fields: [{ name: 'ExtraHint', value: 'common' }],
                    media: [
                        { kind: 'audio', filename: 'line30.mp3', fieldName: 'SentenceAudio' },
                        { kind: 'audio', filename: 'word30.mp3', fieldName: 'SentenceAudio' },
                        { kind: 'image', filename: 'frame30.webp', fieldName: 'Picture' }
                    ]
                },
                {
                    noteId: 10,
                    modelName: 'Custom',
                    tags: [],
                    expression: '食べる',
                    reading: 'たべる',
                    meaning: 'eat',
                    note: '',
                    sentence: '',
                    sentenceTranslation: '',
                    frequency: '',
                    pitch: '',
                    source: '',
                    fields: [],
                    media: []
                }
            ]
        });

        expect(await client.minedNotes('   ', DEFAULT_ANKI_SETTINGS)).toEqual({ ok: true, notes: [] });
    });

    it('retrieves validated Anki media files and rejects unsafe filenames or missing files', async () => {
        const fetchImpl = vi.fn<AnkiFetch>(async (_url, init) => {
            const request = JSON.parse(init.body) as { action: string; params?: { filename?: string } };
            if (request.params?.filename === 'ok.mp3') {
                return jsonResponse({ result: 'QUJD', error: null });
            }
            return jsonResponse({ result: false, error: null });
        });
        const client = new AnkiClient('http://127.0.0.1:8765', { fetchImpl, retries: 0 });

        expect(await client.retrieveMediaFile('../secret.mp3')).toEqual({
            ok: false,
            error: { code: 'api', message: 'Invalid Anki media filename.' }
        });
        expect(fetchImpl).not.toHaveBeenCalled();

        expect(await client.retrieveMediaFile('ok.mp3')).toEqual({
            ok: true,
            filename: 'ok.mp3',
            mime: 'audio/mpeg',
            data: 'QUJD'
        });
        expect(await client.retrieveMediaFile('missing.webp')).toEqual({
            ok: false,
            error: { code: 'api', message: 'Media file not found in Anki.' }
        });
    });

    it('falls back to deck scan on ruby/wildcard misses, chunks oversized notesInfo batches, deduplicates note===meaning, and rejects invalid base64', async () => {
        const queries: string[] = [];
        const fetchImpl = vi.fn<AnkiFetch>(async (_url, init) => {
            const request = JSON.parse(init.body) as { action: string; params?: { query?: string; notes?: number[]; filename?: string } };
            if (request.action === 'findNotes') {
                const query = request.params?.query ?? '';
                queries.push(query);
                if (query.includes('*食べる*')) {
                    return jsonResponse({ result: [], error: null });
                }
                return jsonResponse({ result: [1, 2], error: null });
            }
            if (request.action === 'notesInfo') {
                const ids = request.params?.notes ?? [];
                if (ids.length === 2) {
                    return jsonResponse({ result: 'x'.repeat(2 * 1024 * 1024 + 10), error: null });
                }
                if (ids[0] === 2) {
                    return jsonResponse({
                        result: [
                            {
                                noteId: 2,
                                modelName: 'Shared',
                                tags: [],
                                fields: {
                                    Expression: { value: '<ruby>食<rt>た</rt></ruby>べる' },
                                    Meaning: { value: 'eat' }
                                }
                            }
                        ],
                        error: null
                    });
                }
                return jsonResponse({ result: [], error: null });
            }
            if (request.action === 'retrieveMediaFile') {
                if (request.params?.filename === 'bad.mp3') {
                    return jsonResponse({ result: 'not-base64!', error: null });
                }
                return jsonResponse({ result: 'A'.repeat(16 * 1024 * 1024), error: null });
            }
            return jsonResponse({ result: null, error: null });
        });
        const client = new AnkiClient('http://127.0.0.1:8765', { fetchImpl, retries: 0 });
        const result = await client.minedNotes('食べる', {
            deckName: 'Default',
            fieldMap: { ...DEFAULT_ANKI_SETTINGS.fieldMap, expression: '   ', note: 'Meaning' }
        });
        expect(queries).toEqual(['deck:"Default" "Expression:*食べる*"', 'deck:"Default"']);
        expect(result).toEqual({
            ok: true,
            notes: [
                {
                    noteId: 2,
                    modelName: 'Shared',
                    tags: [],
                    expression: '食べる',
                    reading: '',
                    meaning: 'eat',
                    note: '',
                    sentence: '',
                    sentenceTranslation: '',
                    frequency: '',
                    pitch: '',
                    source: '',
                    fields: [],
                    media: []
                }
            ]
        });

        expect(await client.retrieveMediaFile('bad.mp3')).toEqual({
            ok: false,
            error: { code: 'invalid-response', message: 'Invalid media base64 payload.' }
        });
        const exactMax = await client.retrieveMediaFile('big.webp');
        expect(exactMax.ok).toBe(true);
        if (exactMax.ok) {
            expect(exactMax.data.length).toBe(16 * 1024 * 1024);
        }

        const wildcardFetch = vi.fn<AnkiFetch>(async (_url, init) => {
            const request = JSON.parse(init.body) as { action: string; params?: { query?: string } };
            if (request.action === 'findNotes') {
                expect(request.params?.query).toBe('deck:"Default"');
                return jsonResponse({ result: [], error: null });
            }
            return jsonResponse({ result: [], error: null });
        });
        const wildcardClient = new AnkiClient('http://127.0.0.1:8765', { fetchImpl: wildcardFetch, retries: 0 });
        expect(await wildcardClient.minedNotes('foo_bar', DEFAULT_ANKI_SETTINGS)).toEqual({ ok: true, notes: [] });

        const manyIds = Array.from({ length: 520 }, (_item, index) => {
            return index + 1;
        });
        const fallbackFetch = vi.fn<AnkiFetch>(async (_url, init) => {
            const request = JSON.parse(init.body) as { action: string; params?: { notes?: number[] } };
            if (request.action === 'findNotes') {
                return jsonResponse({ result: [...manyIds, 1, 1], error: null });
            }
            if (request.action === 'notesInfo') {
                const notes = (request.params?.notes ?? []).map((id) => {
                    return {
                        noteId: id,
                        modelName: 'AnkiMining',
                        tags: [],
                        fields: {
                            Expression: { value: id === 1 ? '一' : `一${String(id)}` }
                        }
                    };
                });
                return jsonResponse({ result: notes, error: null });
            }
            return jsonResponse({ result: null, error: null });
        });
        const fallbackClient = new AnkiClient('http://127.0.0.1:8765', { fetchImpl: fallbackFetch, retries: 0 });
        const fallbackResult = await fallbackClient.minedNotes('一', DEFAULT_ANKI_SETTINGS);
        expect(fallbackResult.ok).toBe(true);
        if (fallbackResult.ok) {
            expect(fallbackResult.notes.map((note) => {
                return note.noteId;
            })).toEqual([1]);
        }

        const abortController = new AbortController();
        let retryAttempts = 0;
        const retryFetch = vi.fn<AnkiFetch>(async () => {
            retryAttempts += 1;
            throw new TypeError('connection refused');
        });
        const retryClient = new AnkiClient('http://127.0.0.1:8765', {
            fetchImpl: retryFetch,
            retries: 2,
            delayMs: 5,
            sleep: async () => {
                abortController.abort();
            }
        });
        const retryResult = await retryClient.minedNotes('猫', DEFAULT_ANKI_SETTINGS, abortController.signal);
        expect(retryResult).toEqual({
            ok: false,
            error: { code: 'connection', message: 'connection refused' }
        });
        expect(retryAttempts).toBe(1);

        const oversizedFetch = vi.fn<AnkiFetch>(async () => {
            return jsonResponse({ result: 'A'.repeat(16 * 1024 * 1024 + 4), error: null });
        });
        const oversizedClient = new AnkiClient('http://127.0.0.1:8765', { fetchImpl: oversizedFetch, retries: 0 });
        expect(await oversizedClient.retrieveMediaFile('huge.webp')).toEqual({
            ok: false,
            error: { code: 'invalid-response', message: 'Response body exceeds size limit.' }
        });

        const starWildcardFetch = vi.fn<AnkiFetch>(async (_url, init) => {
            const request = JSON.parse(init.body) as { action: string; params?: { query?: string } };
            expect(request.params?.query).toBe('deck:"Default"');
            return jsonResponse({ result: [], error: null });
        });
        const starWildcardClient = new AnkiClient('http://127.0.0.1:8765', { fetchImpl: starWildcardFetch, retries: 0 });
        expect(await starWildcardClient.minedNotes('a*b', DEFAULT_ANKI_SETTINGS)).toEqual({ ok: true, notes: [] });
    });
});
