import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync } from 'node:fs';
import { basename, dirname, extname } from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import yauzl from 'yauzl';
import type { AnkiDictionaryEntry, AnkiDictionaryFormat, AnkiDictionaryImportResponse, AnkiDictionaryInfo } from '@shared/anki';
import { INITIAL_RULES, categoryOfTag, deinflect } from './ankiDeinflector';
import { JOURNAL_PRAGMAS } from './sqliteJournal';

const MAX_LOOKUP_LENGTH = 32;
const DEFAULT_LOOKUP_LIMIT = 20;
const MAX_JSON_ENTRY_BYTES = 80 * 1024 * 1024;
const MAX_TOTAL_UNCOMPRESSED_BYTES = 180 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 500;
const MAX_STRUCTURED_DEPTH = 20;
const MAX_MEANING_LENGTH = 1000;
const IN_CLAUSE_CHUNK = 80;

const BLOCK_TAGS = new Set(['div', 'p', 'li', 'br', 'tr', 'h1', 'h2', 'h3', 'h4', 'ul', 'ol']);

const SCHEMA = `
    CREATE TABLE IF NOT EXISTS dictionary (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        format TEXT NOT NULL,
        entries INTEGER NOT NULL DEFAULT 0,
        imported_at INTEGER NOT NULL,
        content_hash TEXT
    );
    CREATE TABLE IF NOT EXISTS dict_entry (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        dictionary_id INTEGER NOT NULL REFERENCES dictionary (id) ON DELETE CASCADE,
        expression TEXT NOT NULL,
        reading TEXT NOT NULL,
        meanings TEXT NOT NULL,
        pos TEXT NOT NULL,
        common INTEGER NOT NULL DEFAULT 0,
        frequency INTEGER,
        pitch TEXT NOT NULL DEFAULT '[]',
        score INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS dict_term (
        text TEXT NOT NULL,
        entry_id INTEGER NOT NULL REFERENCES dict_entry (id) ON DELETE CASCADE,
        PRIMARY KEY (text, entry_id)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS dict_entry_dictionary ON dict_entry (dictionary_id);
    CREATE INDEX IF NOT EXISTS dict_term_entry ON dict_term (entry_id);
`;

interface JmDictForm {
    common?: boolean;
    text?: string;
}

interface JmDictKanaForm {
    common?: boolean;
    text?: string;
    appliesToKanji?: string[];
}

interface JmDictGloss {
    text?: string;
}

interface JmDictSense {
    partOfSpeech?: string[];
    gloss?: JmDictGloss[];
}

interface JmDictWord {
    kanji?: JmDictForm[];
    kana?: JmDictKanaForm[];
    sense?: JmDictSense[];
}

interface JmDictFile {
    words?: JmDictWord[];
}

interface YomitanIndex {
    title?: string;
}

interface ZipContents {
    entries: Map<string, yauzl.Entry>;
    zip: yauzl.ZipFile;
}

interface EntryRow {
    id: number;
    dictionary_name: string;
    expression: string;
    reading: string;
    meanings: string;
    pos: string;
    common: number;
    frequency: number | null;
    pitch: string;
    score: number;
    matched_text: string;
}

interface InsertStatements {
    insertEntry: StatementSync;
    insertTerm: StatementSync;
}

interface PendingYomitanBank {
    rows: unknown[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseJsonArray(raw: string): string[] {
    try {
        const parsed: unknown = JSON.parse(raw);
        if (!Array.isArray(parsed)) {
            return [];
        }
        return parsed.filter((item): item is string => {
            return typeof item === 'string';
        });
    } catch {
        return [];
    }
}

function parsePitchArray(raw: string): number[] {
    try {
        const parsed: unknown = JSON.parse(raw);
        if (!Array.isArray(parsed)) {
            return [];
        }
        return parsed.filter((item): item is number => {
            return typeof item === 'number' && Number.isInteger(item) && item >= 0;
        });
    } catch {
        return [];
    }
}

function extractStructuredText(node: unknown, depth: number = 0): string {
    if (depth > MAX_STRUCTURED_DEPTH) {
        return '';
    }
    if (typeof node === 'string') {
        return node;
    }
    if (Array.isArray(node)) {
        let out = '';
        for (const item of node) {
            const isBlock = isRecord(item) && typeof item.tag === 'string' && BLOCK_TAGS.has(item.tag);
            const part = extractStructuredText(item, depth + 1);
            if (part.length === 0) {
                continue;
            }
            if (isBlock && out.length > 0 && !out.endsWith('\n')) {
                out += '\n';
            }
            out += part;
            if (isBlock && !out.endsWith('\n')) {
                out += '\n';
            }
            if (out.length >= MAX_MEANING_LENGTH) {
                break;
            }
        }
        return out.slice(0, MAX_MEANING_LENGTH);
    }
    if (!isRecord(node)) {
        return '';
    }
    if (node.tag === 'rt' || node.tag === 'rp') {
        return '';
    }
    if (node.tag === 'br') {
        return '\n';
    }
    if (node.type === 'structured-content') {
        return extractStructuredText(node.content, depth + 1);
    }
    if (node.content !== undefined) {
        return extractStructuredText(node.content, depth + 1);
    }
    if (typeof node.text === 'string') {
        return node.text;
    }
    return '';
}

function parseYomitanMeanings(raw: unknown): string[] {
    if (!Array.isArray(raw)) {
        return [];
    }
    const out: string[] = [];
    for (const item of raw) {
        const text = extractStructuredText(item)
            .replace(/[ \t]+/g, ' ')
            .replace(/ *\n */g, '\n')
            .trim()
            .slice(0, MAX_MEANING_LENGTH);
        if (text.length > 0) {
            out.push(text);
        }
    }
    return out;
}

function parseNumericFrequency(value: unknown): number | null {
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
        return Math.round(value);
    }
    if (typeof value === 'string') {
        const match = /^\s*(\d+)/.exec(value);
        if (match !== null) {
            const parsed = Number(match[1]);
            return Number.isFinite(parsed) ? parsed : null;
        }
    }
    return null;
}

function extractFrequency(data: unknown): { value: number | null; reading: string | null } {
    const direct = parseNumericFrequency(data);
    if (direct !== null) {
        return { value: direct, reading: null };
    }
    if (!isRecord(data)) {
        return { value: null, reading: null };
    }
    const reading = typeof data.reading === 'string' && data.reading.trim().length > 0 ? data.reading.trim() : null;
    if (isRecord(data.frequency)) {
        return {
            value: parseNumericFrequency(data.frequency.value) ?? parseNumericFrequency(data.frequency.displayValue),
            reading
        };
    }
    return {
        value: parseNumericFrequency(data.value) ?? parseNumericFrequency(data.frequency) ?? parseNumericFrequency(data.displayValue),
        reading
    };
}

function extractPitchData(data: unknown): { reading: string | null; positions: number[] } {
    if (!isRecord(data) || !Array.isArray(data.pitches)) {
        return { reading: null, positions: [] };
    }
    const reading = typeof data.reading === 'string' && data.reading.trim().length > 0 ? data.reading.trim() : null;
    const positions: number[] = [];
    for (const pitch of data.pitches) {
        if (isRecord(pitch) && typeof pitch.position === 'number' && Number.isInteger(pitch.position) && pitch.position >= 0) {
            if (!positions.includes(pitch.position)) {
                positions.push(pitch.position);
            }
        }
    }
    return { reading, positions };
}

function mergePitch(map: Map<string, number[]>, key: string, positions: readonly number[]): void {
    const existing = map.get(key);
    if (existing === undefined) {
        map.set(key, [...positions]);
        return;
    }
    for (const position of positions) {
        if (!existing.includes(position)) {
            existing.push(position);
        }
    }
}

function setMinFrequency(map: Map<string, number>, key: string, value: number): void {
    const existing = map.get(key);
    if (existing === undefined || value < existing) {
        map.set(key, value);
    }
}

function bankOrder(name: string): number {
    const match = /_(\d+)\.json$/.exec(name);
    return match === null ? 0 : Number(match[1]);
}

function openZip(filePath: string): Promise<ZipContents> {
    return new Promise((resolve, reject) => {
        yauzl.open(filePath, { lazyEntries: true, autoClose: false }, (error, zip) => {
            if (error || !zip) {
                reject(error ?? new Error('Could not open zip archive.'));
                return;
            }
            const entries = new Map<string, yauzl.Entry>();
            zip.on('entry', (entry: yauzl.Entry) => {
                if (entries.size >= MAX_ZIP_ENTRIES) {
                    zip.close();
                    reject(new Error('Zip archive exceeds entry limit.'));
                    return;
                }
                entries.set(entry.fileName, entry);
                zip.readEntry();
            });
            zip.on('end', () => {
                resolve({ entries, zip });
            });
            zip.on('error', (zipError: Error) => {
                zip.close();
                reject(zipError);
            });
            zip.readEntry();
        });
    });
}

function readZipEntry(zip: yauzl.ZipFile, entry: yauzl.Entry, budget: { remaining: number }): Promise<string> {
    const cap = Math.min(MAX_JSON_ENTRY_BYTES, budget.remaining);
    if (cap <= 0 || entry.uncompressedSize > cap) {
        return Promise.reject(new Error('Zip entry exceeds size limit.'));
    }
    return new Promise((resolve, reject) => {
        zip.openReadStream(entry, (error, stream) => {
            if (error || !stream) {
                reject(error ?? new Error('Could not read zip entry.'));
                return;
            }
            const chunks: Buffer[] = [];
            let total = 0;
            stream.on('data', (chunk: Buffer) => {
                total += chunk.byteLength;
                if (total > cap) {
                    stream.destroy(new Error('Zip entry exceeds size limit.'));
                    return;
                }
                chunks.push(chunk);
            });
            stream.on('end', () => {
                budget.remaining -= total;
                resolve(Buffer.concat(chunks).toString('utf-8'));
            });
            stream.on('error', reject);
        });
    });
}

function entryCategoryMask(tags: readonly string[]): number {
    let mask = 0;
    for (const tag of tags) {
        mask |= categoryOfTag(tag);
    }
    return mask;
}

function kanaAppliesTo(kana: JmDictKanaForm, kanji: string | null): boolean {
    const list = kana.appliesToKanji;
    if (!Array.isArray(list) || list.length === 0) {
        return true;
    }
    if (kanji === null) {
        return list.includes('*');
    }
    return list.includes('*') || list.includes(kanji);
}

function parseJmDictWord(word: JmDictWord): { expression: string; reading: string; meanings: string[]; pos: string[]; common: boolean; terms: string[] } | null {
    const kanaList = (Array.isArray(word.kana) ? word.kana : []).filter((item) => {
        return typeof item.text === 'string' && item.text.length > 0;
    });
    const kanjiList = (Array.isArray(word.kanji) ? word.kanji : []).filter((item) => {
        return typeof item.text === 'string' && item.text.length > 0;
    });
    if (kanaList.length === 0) {
        return null;
    }
    const primaryKanji =
        kanjiList.find((item) => {
            return item.common === true;
        }) ??
        kanjiList[0] ??
        null;
    const kanjiText = primaryKanji?.text ?? null;
    const matchingKana = kanaList.filter((item) => {
        return kanaAppliesTo(item, kanjiText);
    });
    const kanaPool = matchingKana.length > 0 ? matchingKana : kanaList;
    const primaryKana =
        kanaPool.find((item) => {
            return item.common === true;
        }) ?? (kanaPool[0] as JmDictKanaForm);
    const reading = primaryKana.text as string;
    const expression = kanjiText ?? reading;
    const meanings: string[] = [];
    const posSet = new Set<string>();
    const senses = Array.isArray(word.sense) ? word.sense : [];
    for (const sense of senses) {
        if (Array.isArray(sense.partOfSpeech)) {
            for (const tag of sense.partOfSpeech) {
                if (typeof tag === 'string' && tag.length > 0) {
                    posSet.add(tag);
                }
            }
        }
        if (Array.isArray(sense.gloss)) {
            for (const gloss of sense.gloss) {
                if (typeof gloss.text === 'string' && gloss.text.trim().length > 0) {
                    meanings.push(gloss.text.trim().slice(0, MAX_MEANING_LENGTH));
                }
            }
        }
    }
    const termSet = new Set<string>();
    for (const kanji of kanjiList) {
        termSet.add(kanji.text as string);
    }
    for (const kana of kanaList) {
        termSet.add(kana.text as string);
    }
    const common =
        kanjiList.some((item) => {
            return item.common === true;
        }) ||
        kanaList.some((item) => {
            return item.common === true;
        });
    return { expression, reading, meanings, pos: [...posSet], common, terms: [...termSet] };
}

function normalizeRuleTags(rules: string): string[] {
    const tags = new Set<string>();
    for (const token of rules.split(/\s+/)) {
        const trimmed = token.trim();
        if (trimmed.length > 0) {
            tags.add(trimmed);
        }
    }
    return [...tags];
}

function dictionaryNameOf(filePath: string): string {
    const ext = extname(filePath);
    const name = ext.length > 0 ? basename(filePath, ext) : basename(filePath);
    return name.trim().length > 0 ? name.trim() : 'Dictionary';
}

function ensureColumn(db: DatabaseSync, table: string, column: string, definition: string): void {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
    if (!columns.some((item) => {
        return item.name === column;
    })) {
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
}

export class AnkiDictionaryDb {
    private readonly db: DatabaseSync;
    private readonly listDictsStmt: StatementSync;
    private readonly deleteDictStmt: StatementSync;
    private readonly countDictsStmt: StatementSync;
    private readonly findHashStmt: StatementSync;
    private mutationQueue: Promise<void> = Promise.resolve();
    private activeMutations = 0;
    private closed = false;
    private shuttingDown = false;

    constructor(dbPath: string) {
        mkdirSync(dirname(dbPath), { recursive: true });
        this.db = new DatabaseSync(dbPath);
        try {
            this.db.exec(`PRAGMA foreign_keys = ON; ${JOURNAL_PRAGMAS}`);
            this.db.exec(SCHEMA);
            ensureColumn(this.db, 'dictionary', 'content_hash', 'TEXT');
            ensureColumn(this.db, 'dict_entry', 'score', 'INTEGER NOT NULL DEFAULT 0');
            this.listDictsStmt = this.db.prepare('SELECT id, name, format, entries, imported_at FROM dictionary ORDER BY imported_at ASC, id ASC');
            this.deleteDictStmt = this.db.prepare('DELETE FROM dictionary WHERE id = ?');
            this.countDictsStmt = this.db.prepare('SELECT COUNT(*) AS count FROM dictionary');
            this.findHashStmt = this.db.prepare('SELECT id FROM dictionary WHERE content_hash = ? LIMIT 1');
        } catch (error) {
            try {
                this.db.close();
            } catch {
                void 0;
            }
            throw error;
        }
    }

    beginShutdown(): void {
        this.shuttingDown = true;
    }

    close(): void {
        if (this.closed) {
            return;
        }
        this.shuttingDown = true;
        this.closed = true;
        try {
            this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
        } catch {
            void 0;
        }
        this.db.close();
    }

    listDictionaries(): AnkiDictionaryInfo[] {
        if (this.closed || this.shuttingDown) {
            return [];
        }
        const rows = this.listDictsStmt.all() as { id: number; name: string; format: AnkiDictionaryFormat; entries: number; imported_at: number }[];
        return rows.map((row) => {
            return {
                id: row.id,
                name: row.name,
                format: row.format,
                entries: row.entries,
                importedAt: row.imported_at
            };
        });
    }

    removeDictionary(id: number): AnkiDictionaryInfo[] {
        if (this.closed || this.shuttingDown) {
            return [];
        }
        this.deleteDictStmt.run(id);
        return this.listDictionaries();
    }

    hasDictionaries(): boolean {
        if (this.closed || this.shuttingDown) {
            return false;
        }
        const row = this.countDictsStmt.get() as { count: number } | undefined;
        return (row?.count ?? 0) > 0;
    }

    lookup(rawText: string, limit: number = DEFAULT_LOOKUP_LIMIT): AnkiDictionaryEntry[] {
        if (this.closed || this.shuttingDown) {
            return [];
        }
        const codePoints = Array.from(rawText.trim()).slice(0, MAX_LOOKUP_LENGTH);
        if (codePoints.length === 0) {
            return [];
        }
        const safeLimit = Math.max(1, Math.min(50, Math.floor(limit)));
        const prefixPlans: { matchLength: number; candidates: { term: string; rules: number; reasons: string[] }[] }[] = [];
        const uniqueTerms = new Set<string>();
        for (let length = codePoints.length; length >= 1; length -= 1) {
            const slice = codePoints.slice(0, length).join('');
            const candidates = deinflect(slice);
            prefixPlans.push({ matchLength: slice.length, candidates });
            for (const candidate of candidates) {
                uniqueTerms.add(candidate.term);
            }
        }
        const rowsByTerm = this.fetchRowsForTerms([...uniqueTerms]);
        const results: AnkiDictionaryEntry[] = [];
        const seenEntryIds = new Set<number>();
        for (const plan of prefixPlans) {
            if (results.length >= safeLimit) {
                break;
            }
            for (const candidate of plan.candidates) {
                if (results.length >= safeLimit) {
                    break;
                }
                const rows = rowsByTerm.get(candidate.term);
                if (rows === undefined) {
                    continue;
                }
                const isExact = candidate.reasons.length === 0 && candidate.rules === INITIAL_RULES;
                for (const row of rows) {
                    if (seenEntryIds.has(row.id)) {
                        continue;
                    }
                    const partsOfSpeech = parseJsonArray(row.pos);
                    if (!isExact && (entryCategoryMask(partsOfSpeech) & candidate.rules) === 0) {
                        continue;
                    }
                    seenEntryIds.add(row.id);
                    results.push({
                        id: row.id,
                        dictionaryName: row.dictionary_name,
                        expression: row.expression,
                        reading: row.reading,
                        meanings: parseJsonArray(row.meanings),
                        partsOfSpeech,
                        common: row.common === 1,
                        frequency: row.frequency,
                        pitch: parsePitchArray(row.pitch),
                        reasons: candidate.reasons,
                        matchLength: plan.matchLength
                    });
                    if (results.length >= safeLimit) {
                        break;
                    }
                }
            }
        }
        return results;
    }

    isBusy(): boolean {
        return this.activeMutations > 0;
    }

    async waitForIdle(): Promise<void> {
        while (this.activeMutations > 0) {
            await this.mutationQueue;
        }
    }

    async importFile(filePath: string): Promise<AnkiDictionaryImportResponse> {
        if (this.closed || this.shuttingDown) {
            return { ok: false, reason: 'unreadable' };
        }
        let result: AnkiDictionaryImportResponse = { ok: false, reason: 'invalid' };
        this.activeMutations += 1;
        const run = async (): Promise<void> => {
            try {
                if (this.closed || this.shuttingDown) {
                    result = { ok: false, reason: 'unreadable' };
                    return;
                }
                result = await this.importFileSerialized(filePath);
            } finally {
                this.activeMutations -= 1;
            }
        };
        const next = this.mutationQueue.then(run, run);
        this.mutationQueue = next;
        await next;
        return result;
    }

    private fetchRowsForTerms(terms: readonly string[]): Map<string, EntryRow[]> {
        const grouped = new Map<string, EntryRow[]>();
        for (let offset = 0; offset < terms.length; offset += IN_CLAUSE_CHUNK) {
            const chunk = terms.slice(offset, offset + IN_CLAUSE_CHUNK);
            const placeholders = chunk
                .map(() => {
                    return '?';
                })
                .join(',');
            const stmt = this.db.prepare(
                `SELECT e.id, d.name AS dictionary_name, e.expression, e.reading, e.meanings, e.pos, e.common, e.frequency, e.pitch, e.score, t.text AS matched_text
                 FROM dict_term t
                 INNER JOIN dict_entry e ON e.id = t.entry_id
                 INNER JOIN dictionary d ON d.id = e.dictionary_id
                 WHERE t.text IN (${placeholders})
                 ORDER BY e.common DESC, COALESCE(e.frequency, 2147483647) ASC, e.score DESC, e.id ASC`
            );
            const rows = stmt.all(...chunk) as unknown as EntryRow[];
            for (const row of rows) {
                const list = grouped.get(row.matched_text);
                if (list === undefined) {
                    grouped.set(row.matched_text, [row]);
                } else {
                    list.push(row);
                }
            }
        }
        return grouped;
    }

    private async importFileSerialized(filePath: string): Promise<AnkiDictionaryImportResponse> {
        let size: number;
        try {
            const stats = lstatSync(filePath);
            if (!stats.isFile() || stats.isSymbolicLink() || stats.size > MAX_JSON_ENTRY_BYTES) {
                return { ok: false, reason: 'unreadable' };
            }
            size = stats.size;
        } catch {
            return { ok: false, reason: 'unreadable' };
        }
        if (size === 0) {
            return { ok: false, reason: 'invalid' };
        }
        const extension = extname(filePath).toLowerCase();
        if (extension === '.json') {
            try {
                const rawBytes = readFileSync(filePath);
                const hash = createHash('sha256').update(rawBytes).digest('hex');
                if (this.hasHash(hash)) {
                    return { ok: false, reason: 'duplicate' };
                }
                return this.importJmDictJson(rawBytes.toString('utf-8'), dictionaryNameOf(filePath), hash);
            } catch {
                return { ok: false, reason: 'unreadable' };
            }
        }
        if (extension === '.zip') {
            return this.importZip(filePath);
        }
        return { ok: false, reason: 'unsupported' };
    }

    private hasHash(hash: string): boolean {
        return this.findHashStmt.get(hash) !== undefined;
    }

    private async importZip(filePath: string): Promise<AnkiDictionaryImportResponse> {
        let hash: string;
        try {
            hash = createHash('sha256').update(readFileSync(filePath)).digest('hex');
        } catch {
            return { ok: false, reason: 'unreadable' };
        }
        if (this.hasHash(hash)) {
            return { ok: false, reason: 'duplicate' };
        }
        let opened: ZipContents;
        try {
            opened = await openZip(filePath);
        } catch {
            return { ok: false, reason: 'unreadable' };
        }
        if (this.closed || this.shuttingDown) {
            opened.zip.close();
            return { ok: false, reason: 'unreadable' };
        }
        const budget = { remaining: MAX_TOTAL_UNCOMPRESSED_BYTES };
        try {
            const names = [...opened.entries.keys()];
            const hasYomitanIndex = opened.entries.has('index.json');
            const termBanks = names
                .filter((name) => {
                    return /^term_bank_\d+\.json$/.test(name);
                })
                .sort((left, right) => {
                    return bankOrder(left) - bankOrder(right);
                });
            if (hasYomitanIndex && termBanks.length > 0) {
                return await this.importYomitanZip(opened, termBanks, filePath, hash, budget);
            }
            const jsonEntryName = names.find((name) => {
                return name.toLowerCase().endsWith('.json') && !name.includes('..');
            });
            if (jsonEntryName !== undefined) {
                const entry = opened.entries.get(jsonEntryName) as yauzl.Entry;
                const raw = await readZipEntry(opened.zip, entry, budget);
                if (this.closed || this.shuttingDown) {
                    return { ok: false, reason: 'unreadable' };
                }
                return this.importJmDictJson(raw, dictionaryNameOf(filePath), hash);
            }
            return { ok: false, reason: 'unsupported' };
        } catch {
            return { ok: false, reason: 'invalid' };
        } finally {
            opened.zip.close();
        }
    }

    private importStatements(): InsertStatements {
        return {
            insertEntry: this.db.prepare(
                `INSERT INTO dict_entry (dictionary_id, expression, reading, meanings, pos, common, frequency, pitch, score)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
            ),
            insertTerm: this.db.prepare('INSERT OR IGNORE INTO dict_term (text, entry_id) VALUES (?, ?)')
        };
    }

    private safeRollback(): void {
        try {
            this.db.exec('ROLLBACK');
        } catch {
            void 0;
        }
    }

    private importJmDictJson(raw: string, name: string, hash: string): AnkiDictionaryImportResponse {
        let parsed: unknown;
        try {
            parsed = JSON.parse(raw);
        } catch {
            return { ok: false, reason: 'invalid' };
        }
        if (!isRecord(parsed) || !Array.isArray((parsed as JmDictFile).words)) {
            return { ok: false, reason: 'invalid' };
        }
        const words = (parsed as JmDictFile).words as JmDictWord[];
        const importedAt = Date.now();
        let entryCount = 0;
        let skipped = 0;
        let inTransaction = false;
        try {
            this.db.exec('BEGIN');
            inTransaction = true;
            const created = this.db
                .prepare('INSERT INTO dictionary (name, format, entries, imported_at, content_hash) VALUES (?, ?, 0, ?, ?)')
                .run(name, 'jmdict-simplified', importedAt, hash);
            const dictionaryId = Number(created.lastInsertRowid);
            const stmts = this.importStatements();
            for (const word of words) {
                const normalized = parseJmDictWord(word);
                if (normalized === null || normalized.meanings.length === 0) {
                    skipped += 1;
                    continue;
                }
                const inserted = stmts.insertEntry.run(
                    dictionaryId,
                    normalized.expression,
                    normalized.reading,
                    JSON.stringify(normalized.meanings),
                    JSON.stringify(normalized.pos),
                    normalized.common ? 1 : 0,
                    null,
                    '[]',
                    0
                );
                const entryId = Number(inserted.lastInsertRowid);
                for (const term of normalized.terms) {
                    stmts.insertTerm.run(term, entryId);
                }
                entryCount += 1;
            }
            this.db.prepare('UPDATE dictionary SET entries = ? WHERE id = ?').run(entryCount, dictionaryId);
            this.db.exec('COMMIT');
            inTransaction = false;
            return {
                ok: true,
                dictionary: { id: dictionaryId, name, format: 'jmdict-simplified', entries: entryCount, importedAt },
                skipped
            };
        } catch {
            if (inTransaction) {
                this.safeRollback();
            }
            return { ok: false, reason: 'invalid' };
        }
    }

    private async importYomitanZip(
        opened: ZipContents,
        termBanks: readonly string[],
        filePath: string,
        hash: string,
        budget: { remaining: number }
    ): Promise<AnkiDictionaryImportResponse> {
        const indexEntry = opened.entries.get('index.json') as yauzl.Entry;
        const indexParsed: unknown = JSON.parse(await readZipEntry(opened.zip, indexEntry, budget));
        const title =
            isRecord(indexParsed) && typeof (indexParsed as YomitanIndex).title === 'string' && ((indexParsed as YomitanIndex).title as string).trim().length > 0
                ? ((indexParsed as YomitanIndex).title as string).trim()
                : dictionaryNameOf(filePath);
        const metaBanks = [...opened.entries.keys()]
            .filter((name) => {
                return /^term_meta_bank_\d+\.json$/.test(name);
            })
            .sort((left, right) => {
                return bankOrder(left) - bankOrder(right);
            });
        const frequencyByReading = new Map<string, number>();
        const frequencyByTerm = new Map<string, number>();
        const pitchByReading = new Map<string, number[]>();
        const pitchByTerm = new Map<string, number[]>();
        for (const metaName of metaBanks) {
            const metaEntry = opened.entries.get(metaName) as yauzl.Entry;
            const parsedMeta: unknown = JSON.parse(await readZipEntry(opened.zip, metaEntry, budget));
            if (!Array.isArray(parsedMeta)) {
                continue;
            }
            for (const row of parsedMeta) {
                if (!Array.isArray(row) || row.length < 3 || typeof row[0] !== 'string' || typeof row[1] !== 'string') {
                    continue;
                }
                const term = row[0];
                const kind = row[1];
                const data = row[2];
                if (kind === 'freq') {
                    const extracted = extractFrequency(data);
                    if (extracted.value !== null) {
                        if (extracted.reading !== null) {
                            setMinFrequency(frequencyByReading, `${term}\0${extracted.reading}`, extracted.value);
                        } else {
                            setMinFrequency(frequencyByTerm, term, extracted.value);
                        }
                    }
                } else if (kind === 'pitch') {
                    const extracted = extractPitchData(data);
                    if (extracted.positions.length > 0) {
                        if (extracted.reading !== null) {
                            mergePitch(pitchByReading, `${term}\0${extracted.reading}`, extracted.positions);
                        } else {
                            mergePitch(pitchByTerm, term, extracted.positions);
                        }
                    }
                }
            }
        }
        const pendingBanks: PendingYomitanBank[] = [];
        for (const bankName of termBanks) {
            if (this.closed || this.shuttingDown) {
                return { ok: false, reason: 'unreadable' };
            }
            const bankEntry = opened.entries.get(bankName) as yauzl.Entry;
            const parsedBank: unknown = JSON.parse(await readZipEntry(opened.zip, bankEntry, budget));
            if (Array.isArray(parsedBank)) {
                pendingBanks.push({ rows: parsedBank });
            }
        }
        if (this.closed || this.shuttingDown) {
            return { ok: false, reason: 'unreadable' };
        }
        const importedAt = Date.now();
        let entryCount = 0;
        let skipped = 0;
        let inTransaction = false;
        try {
            this.db.exec('BEGIN');
            inTransaction = true;
            const created = this.db
                .prepare('INSERT INTO dictionary (name, format, entries, imported_at, content_hash) VALUES (?, ?, 0, ?, ?)')
                .run(title, 'yomitan', importedAt, hash);
            const dictionaryId = Number(created.lastInsertRowid);
            const stmts = this.importStatements();
            for (const bank of pendingBanks) {
                for (const row of bank.rows) {
                    if (!Array.isArray(row) || row.length < 6 || typeof row[0] !== 'string') {
                        skipped += 1;
                        continue;
                    }
                    const expression = row[0].trim();
                    const reading = typeof row[1] === 'string' && row[1].trim().length > 0 ? row[1].trim() : expression;
                    const rules = typeof row[3] === 'string' ? row[3] : '';
                    const score = typeof row[4] === 'number' && Number.isFinite(row[4]) ? Math.round(row[4]) : 0;
                    const meanings = parseYomitanMeanings(row[5]);
                    if (expression.length === 0 || meanings.length === 0) {
                        skipped += 1;
                        continue;
                    }
                    const pos = normalizeRuleTags(rules);
                    const readingKey = `${expression}\0${reading}`;
                    const frequency = frequencyByReading.get(readingKey) ?? frequencyByTerm.get(expression) ?? frequencyByTerm.get(reading) ?? null;
                    const pitch = pitchByReading.get(readingKey) ?? pitchByTerm.get(expression) ?? pitchByTerm.get(reading) ?? [];
                    const inserted = stmts.insertEntry.run(
                        dictionaryId,
                        expression,
                        reading,
                        JSON.stringify(meanings),
                        JSON.stringify(pos),
                        frequency !== null && frequency <= 10000 ? 1 : 0,
                        frequency,
                        JSON.stringify(pitch),
                        score
                    );
                    const entryId = Number(inserted.lastInsertRowid);
                    stmts.insertTerm.run(expression, entryId);
                    if (reading !== expression) {
                        stmts.insertTerm.run(reading, entryId);
                    }
                    entryCount += 1;
                }
            }
            this.db.prepare('UPDATE dictionary SET entries = ? WHERE id = ?').run(entryCount, dictionaryId);
            this.db.exec('COMMIT');
            inTransaction = false;
            return {
                ok: true,
                dictionary: { id: dictionaryId, name: title, format: 'yomitan', entries: entryCount, importedAt },
                skipped
            };
        } catch {
            if (inTransaction) {
                this.safeRollback();
            }
            return { ok: false, reason: 'invalid' };
        }
    }
}
