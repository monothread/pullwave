import {
    ANKI_AUDIO_FORMATS,
    ANKI_DEFAULT_DECK_NAME,
    ANKI_DEFAULT_FIELD_MAP,
    ANKI_FIELD_KEYS,
    ANKI_MAX_AUDIO_PADDING_MS,
    ANKI_MAX_MEANINGS,
    ANKI_MAX_MINED_MEDIA_REFS,
    ANKI_MAX_MINED_NOTES,
    ANKI_MAX_MEDIA_BASE64_BYTES,
    ANKI_MAX_NAME_LENGTH,
    ANKI_MAX_TAGS,
    ANKI_MAX_TEXT_FIELD_LENGTH,
    ANKI_MEDIA_FILENAME_PATTERN,
    ANKI_MIN_AUDIO_PADDING_MS,
    ANKI_TARGET_LANGUAGES,
    buildAnkiNote,
    formatAnkiNote,
    isSafeAnkiRetrieveFilename,
    normalizeAnkiExpression,
    validateAnkiConnectUrl,
    type AnkiAddCardResponse,
    type AnkiAiLookupRequest,
    type AnkiAiLookupResponse,
    type AnkiAudioExtractRequest,
    type AnkiAudioExtractResponse,
    type AnkiAudioFormat,
    type AnkiCardDraft,
    type AnkiDictionaryImportResponse,
    type AnkiDictionaryInfo,
    type AnkiDictionaryLookupResponse,
    type AnkiFieldMap,
    type AnkiKnownWordsResponse,
    type AnkiMediaFile,
    type AnkiMediaFileResponse,
    type AnkiMinedNotesResponse,
    type AnkiSettings,
    type AnkiVoicevoxStatus,
    type AnkiWordAudioResponse
} from '@shared/anki';
import { IPC } from '@shared/constants';
import type { LlmUserContent } from '@shared/llm';
import { lookupAnkiTermWithAi, type AnkiAiLookupReference } from '../services/ankiAiLookup';
import { alignReferenceCues, findReferenceSubtitle, MIN_REFERENCE_OVERLAP_SECONDS } from '../services/subtitleCleanup';
import { defaultSubtitleFileSystem, type SubtitleFileSystem } from '../services/subtitleFiles';
import { formatVttTime } from '../services/vttCues';
import { extractAnkiAudio } from '../services/ankiAudio';
import { synthesizeWordAudio, resolveVoicevoxBinary } from '../services/ankiWordAudio';
import type { VoicevoxToolManager } from '../services/ankiVoicevoxTool';
import { AnkiClient } from '../services/ankiConnect';
import type { AnkiDictionaryDb } from '../services/ankiDictionaryDb';
import type { FfmpegRunner } from '../services/audioExtractor';
import type { LlmAccess } from '../services/llmAccess';
import type { IpcMainLike } from './registerHandlers';

const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;
const LOOPBACK_URL_ERROR = 'AnkiConnect URL must be a local loopback HTTP/HTTPS address.';
const SHUTDOWN_ERROR = 'Application is shutting down.';

export interface AnkiHandlerDependencies {
    getSettings: () => AnkiSettings;
    resolveEpisodePath: (episodeId: number) => string | null;
    getFfmpegRunner: () => FfmpegRunner | null;
    getLlmAccess: () => LlmAccess<LlmUserContent>;
    getOpenAiToken?: () => string | null;
    voicevoxTool?: VoicevoxToolManager | null;
    dictionaryDb: Pick<AnkiDictionaryDb, 'listDictionaries' | 'removeDictionary' | 'importFile' | 'lookup' | 'hasDictionaries'> | null;
    chooseDictionaryFile: () => Promise<string | null>;
    subtitleFiles?: SubtitleFileSystem;
    createClient?: (url: string) => AnkiClient;
}

function asRecord(value: unknown): Record<string, unknown> | null {
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function asString(value: unknown): string {
    return typeof value === 'string' ? value : '';
}

function clampedString(value: unknown, maxLength: number): string {
    return asString(value).slice(0, maxLength);
}

function resolveValidatedUrl(value: unknown, fallback: string): string | null {
    if (value === undefined || value === null || (typeof value === 'string' && value.trim().length === 0)) {
        return validateAnkiConnectUrl(fallback);
    }
    return validateAnkiConnectUrl(value);
}

function asMediaFile(value: unknown): AnkiMediaFile | null {
    const raw = asRecord(value);
    if (raw === null) {
        return null;
    }
    const filename = asString(raw.filename).trim();
    const rawData = asString(raw.data);
    if (!ANKI_MEDIA_FILENAME_PATTERN.test(filename) || rawData.length > ANKI_MAX_MEDIA_BASE64_BYTES * 1.1) {
        return null;
    }
    const data = rawData.replace(/\s+/g, '');
    if (data.length === 0 || data.length > ANKI_MAX_MEDIA_BASE64_BYTES || data.length % 4 !== 0 || !BASE64_PATTERN.test(data)) {
        return null;
    }
    return { filename, data };
}

function asHighlight(value: unknown): [number, number] | null {
    if (!Array.isArray(value) || value.length !== 2) {
        return null;
    }
    const start = value[0];
    const end = value[1];
    return typeof start === 'number' && typeof end === 'number' && Number.isInteger(start) && Number.isInteger(end) && start >= 0 && start < end
        ? [start, end]
        : null;
}

function asFieldMapOverride(value: unknown, fallback: AnkiFieldMap): AnkiFieldMap {
    const raw = asRecord(value);
    if (raw === null) {
        return fallback;
    }
    const map = { ...fallback };
    for (const key of ANKI_FIELD_KEYS) {
        if (typeof raw[key] === 'string') {
            map[key] = raw[key].trim().slice(0, ANKI_MAX_NAME_LENGTH);
        }
    }
    if (map.expression.length === 0) {
        map.expression = ANKI_DEFAULT_FIELD_MAP.expression;
    }
    return map;
}

function asCardDraft(value: unknown): AnkiCardDraft | null {
    const raw = asRecord(value);
    if (raw === null) {
        return null;
    }
    const meanings = Array.isArray(raw.meanings)
        ? raw.meanings
              .filter((item): item is string => {
                  return typeof item === 'string';
              })
              .map((item) => {
                  return item.slice(0, ANKI_MAX_TEXT_FIELD_LENGTH);
              })
              .slice(0, ANKI_MAX_MEANINGS)
        : [];
    const tags = Array.isArray(raw.tags)
        ? [
              ...new Set(
                  raw.tags
                      .filter((item): item is string => {
                          return typeof item === 'string';
                      })
                      .map((item) => {
                          return item.trim().slice(0, ANKI_MAX_NAME_LENGTH);
                      })
                      .filter((item) => {
                          return item.length > 0;
                      })
              )
          ].slice(0, ANKI_MAX_TAGS)
        : undefined;
    const note = clampedString(raw.note, ANKI_MAX_TEXT_FIELD_LENGTH);
    return {
        expression: clampedString(raw.expression, ANKI_MAX_TEXT_FIELD_LENGTH),
        reading: clampedString(raw.reading, ANKI_MAX_TEXT_FIELD_LENGTH),
        meanings,
        ...(note.length > 0 ? { note } : {}),
        sentence: clampedString(raw.sentence, ANKI_MAX_TEXT_FIELD_LENGTH),
        highlight: asHighlight(raw.highlight),
        sentenceTranslation: clampedString(raw.sentenceTranslation, ANKI_MAX_TEXT_FIELD_LENGTH),
        sentenceTranslationHighlight: clampedString(raw.sentenceTranslationHighlight, 400),
        frequency: clampedString(raw.frequency, ANKI_MAX_NAME_LENGTH),
        pitch: clampedString(raw.pitch, ANKI_MAX_NAME_LENGTH),
        source: clampedString(raw.source, ANKI_MAX_NAME_LENGTH),
        wordAudio: asMediaFile(raw.wordAudio),
        audio: asMediaFile(raw.audio),
        picture: asMediaFile(raw.picture),
        ...(tags !== undefined ? { tags } : {})
    };
}

function asAudioFormat(value: unknown, fallback: AnkiAudioFormat): AnkiAudioFormat {
    return (
        ANKI_AUDIO_FORMATS.find((format) => {
            return format === value;
        }) ?? fallback
    );
}

function asAudioRequest(value: unknown, fallback: AnkiSettings): AnkiAudioExtractRequest | null {
    const raw = asRecord(value);
    if (raw === null) {
        return null;
    }
    const episodeId = raw.episodeId;
    const startSeconds = raw.startSeconds;
    const endSeconds = raw.endSeconds;
    if (
        typeof episodeId !== 'number' ||
        !Number.isInteger(episodeId) ||
        episodeId < 1 ||
        typeof startSeconds !== 'number' ||
        !Number.isFinite(startSeconds) ||
        startSeconds < 0 ||
        typeof endSeconds !== 'number' ||
        !Number.isFinite(endSeconds) ||
        endSeconds <= startSeconds
    ) {
        return null;
    }
    const rawPadding = typeof raw.paddingMs === 'number' && Number.isFinite(raw.paddingMs) ? raw.paddingMs : fallback.audioPaddingMs;
    const paddingMs = Math.min(ANKI_MAX_AUDIO_PADDING_MS, Math.max(ANKI_MIN_AUDIO_PADDING_MS, Math.round(rawPadding)));
    return {
        episodeId,
        startSeconds,
        endSeconds,
        paddingMs,
        format: asAudioFormat(raw.format, fallback.audioFormat)
    };
}

function asAiRequest(value: unknown): AnkiAiLookupRequest | null {
    const raw = asRecord(value);
    if (raw === null) {
        return null;
    }
    const term = asString(raw.term).trim().slice(0, 200);
    const sentence = asString(raw.sentence).trim().slice(0, 1000);
    const targetLanguage = asString(raw.targetLanguage).trim();
    if (term.length === 0 || sentence.length === 0) {
        return null;
    }
    if (!(ANKI_TARGET_LANGUAGES as readonly string[]).includes(targetLanguage)) {
        return null;
    }
    const episodeId = typeof raw.episodeId === 'number' && Number.isInteger(raw.episodeId) && raw.episodeId > 0 ? raw.episodeId : undefined;
    const cueStart = typeof raw.cueStart === 'number' && Number.isFinite(raw.cueStart) && raw.cueStart >= 0 ? raw.cueStart : undefined;
    const cueEnd = typeof raw.cueEnd === 'number' && Number.isFinite(raw.cueEnd) && raw.cueEnd >= 0 ? raw.cueEnd : undefined;
    const rawLabel = asString(raw.generatedSubtitleLabel).trim().slice(0, 100);
    const generatedSubtitleLabel = rawLabel.length > 0 ? rawLabel : undefined;
    return {
        term,
        sentence,
        targetLanguage,
        ...(episodeId !== undefined ? { episodeId } : {}),
        ...(cueStart !== undefined ? { cueStart } : {}),
        ...(cueEnd !== undefined ? { cueEnd } : {}),
        ...(generatedSubtitleLabel !== undefined ? { generatedSubtitleLabel } : {})
    };
}

function resolveAiLookupReference(request: AnkiAiLookupRequest, dependencies: AnkiHandlerDependencies): AnkiAiLookupReference | null {
    if (
        request.generatedSubtitleLabel === undefined ||
        request.episodeId === undefined ||
        request.cueStart === undefined ||
        request.cueEnd === undefined ||
        request.cueEnd - request.cueStart < MIN_REFERENCE_OVERLAP_SECONDS
    ) {
        return null;
    }
    const videoPath = dependencies.resolveEpisodePath(request.episodeId);
    if (videoPath === null) {
        return null;
    }
    try {
        const files = dependencies.subtitleFiles ?? defaultSubtitleFileSystem;
        const reference = findReferenceSubtitle(videoPath, request.generatedSubtitleLabel, files);
        if (reference === null) {
            return null;
        }
        const aligned = alignReferenceCues(
            [{ id: null, timing: `${formatVttTime(request.cueStart)} --> ${formatVttTime(request.cueEnd)}`, text: request.sentence }],
            reference.cues
        )[0];
        if (aligned === undefined || aligned === null || aligned.trim().length === 0) {
            return null;
        }
        return { label: reference.label, text: aligned };
    } catch {
        return null;
    }
}

function filterNoteToModelFields(note: ReturnType<typeof buildAnkiNote>, modelFields: readonly string[]): ReturnType<typeof buildAnkiNote> {
    const allowed = new Set(modelFields);
    const fields: Record<string, string> = {};
    for (const [name, value] of Object.entries(note.fields)) {
        if (allowed.has(name)) {
            fields[name] = value;
        }
    }
    const audio = note.audio
        .map((item) => {
            return {
                ...item,
                fields: item.fields.filter((field) => {
                    return allowed.has(field);
                })
            };
        })
        .filter((item) => {
            return item.fields.length > 0;
        });
    const picture = note.picture
        .map((item) => {
            return {
                ...item,
                fields: item.fields.filter((field) => {
                    return allowed.has(field);
                })
            };
        })
        .filter((item) => {
            return item.fields.length > 0;
        });
    return { ...note, fields, audio, picture };
}

export interface AnkiHandlersHandle {
    abortActive: () => void;
    hasActive: () => boolean;
    shutdown: () => Promise<void>;
}

export function registerAnkiHandlers(ipcMain: IpcMainLike, dependencies: AnkiHandlerDependencies): AnkiHandlersHandle {
    const makeClient =
        dependencies.createClient ??
        ((url: string): AnkiClient => {
            return new AnkiClient(url);
        });
    let activeAudioController: AbortController | null = null;
    let activeWordAudioController: AbortController | null = null;
    let activeAiController: AbortController | null = null;
    let activeVoicevoxController: AbortController | null = null;
    const activeMinedControllers = new Set<AbortController>();
    const allowedMediaFilenames = new Set<string>();
    const MAX_ALLOWED_MEDIA_FILENAMES = ANKI_MAX_MINED_NOTES * ANKI_MAX_MINED_MEDIA_REFS;
    let activeVoicevoxInstall: Promise<AnkiVoicevoxStatus> | null = null;
    let shuttingDown = false;
    const inFlight = new Set<Promise<unknown>>();
    const KNOWN_CACHE_TTL_MS = 60_000;
    const MAX_KNOWN_CACHE_ENTRIES = 5;
    let knownCacheGeneration = 0;
    const knownWordsCache = new Map<string, { fetchedAt: number; deckName: string; fieldName: string; words: Set<string> }>();
    const knownWordsInFlight = new Map<string, Promise<AnkiKnownWordsResponse>>();

    const track = <T>(promise: Promise<T>): Promise<T> => {
        inFlight.add(promise);
        void promise.finally(() => {
            inFlight.delete(promise);
        });
        return promise;
    };

    const abortActive = (): void => {
        activeAudioController?.abort();
        activeWordAudioController?.abort();
        activeAiController?.abort();
        activeVoicevoxController?.abort();
        for (const controller of activeMinedControllers) {
            controller.abort();
        }
        activeMinedControllers.clear();
    };

    ipcMain.handle(IPC.ankiStatus, async (_event, url?: unknown, modelName?: unknown) => {
        if (shuttingDown) {
            return { ok: false, error: { code: 'api', message: SHUTDOWN_ERROR } };
        }
        const settings = dependencies.getSettings();
        const targetUrl = resolveValidatedUrl(url, settings.url);
        if (targetUrl === null) {
            return { ok: false, error: { code: 'api', message: LOOPBACK_URL_ERROR } };
        }
        const targetModel = clampedString(modelName, ANKI_MAX_NAME_LENGTH).trim() || settings.modelName;
        return track(makeClient(targetUrl).status(targetModel));
    });

    ipcMain.handle(IPC.ankiModelFields, async (_event, modelName?: unknown, url?: unknown) => {
        if (shuttingDown) {
            return { ok: false, error: { code: 'api', message: SHUTDOWN_ERROR } };
        }
        const name = clampedString(modelName, ANKI_MAX_NAME_LENGTH).trim();
        if (name.length === 0) {
            return { ok: false, error: { code: 'api', message: 'Model name is required.' } };
        }
        const targetUrl = resolveValidatedUrl(url, dependencies.getSettings().url);
        if (targetUrl === null) {
            return { ok: false, error: { code: 'api', message: LOOPBACK_URL_ERROR } };
        }
        return track(makeClient(targetUrl).modelFieldNames(name));
    });

    ipcMain.handle(IPC.ankiEnsureModel, async (_event, modelName?: unknown, url?: unknown, rawFieldMap?: unknown) => {
        if (shuttingDown) {
            return { ok: false, error: { code: 'api', message: SHUTDOWN_ERROR } };
        }
        const settings = dependencies.getSettings();
        const targetUrl = resolveValidatedUrl(url, settings.url);
        if (targetUrl === null) {
            return { ok: false, error: { code: 'api', message: LOOPBACK_URL_ERROR } };
        }
        const name = clampedString(modelName, ANKI_MAX_NAME_LENGTH).trim();
        const fieldMap = asFieldMapOverride(rawFieldMap, settings.fieldMap);
        return track(makeClient(targetUrl).ensureModel(name.length > 0 ? name : settings.modelName, fieldMap));
    });

    ipcMain.handle(IPC.ankiExtractAudio, async (_event, request?: unknown): Promise<AnkiAudioExtractResponse> => {
        if (shuttingDown) {
            return { ok: false, reason: 'extract-failed' };
        }
        const parsed = asAudioRequest(request, dependencies.getSettings());
        if (parsed === null) {
            return { ok: false, reason: 'invalid-range' };
        }
        const videoPath = dependencies.resolveEpisodePath(parsed.episodeId);
        if (videoPath === null) {
            return { ok: false, reason: 'missing' };
        }
        const run = dependencies.getFfmpegRunner();
        if (run === null) {
            return { ok: false, reason: 'no-ffmpeg' };
        }
        activeAudioController?.abort();
        const controller = new AbortController();
        activeAudioController = controller;
        return track(
            extractAnkiAudio({
                videoPath,
                startSeconds: parsed.startSeconds,
                endSeconds: parsed.endSeconds,
                paddingMs: parsed.paddingMs,
                format: parsed.format,
                run,
                signal: controller.signal
            }).finally(() => {
                if (activeAudioController === controller) {
                    activeAudioController = null;
                }
            })
        );
    });

    ipcMain.handle(IPC.ankiWordAudio, async (_event, rawRequest?: unknown): Promise<AnkiWordAudioResponse> => {
        if (shuttingDown) {
            return { ok: false, reason: 'failed' };
        }
        const raw = asRecord(rawRequest);
        if (raw === null || typeof raw.text !== 'string') {
            return { ok: false, reason: 'empty' };
        }
        const text = raw.text.trim();
        if (text.length === 0) {
            return { ok: false, reason: 'empty' };
        }
        const settings = dependencies.getSettings();
        if (settings.wordAudioSource === 'none') {
            return { ok: false, reason: 'disabled' };
        }
        activeWordAudioController?.abort();
        const controller = new AbortController();
        activeWordAudioController = controller;
        const managedDir = dependencies.voicevoxTool?.resolveDirectory() ?? null;
        const voicevoxDir = managedDir ?? settings.voicevoxDir;
        const voicevoxHelperPath = managedDir !== null ? (dependencies.voicevoxTool?.resolveHelperPath?.() ?? null) : null;
        return track(
            synthesizeWordAudio({
                text,
                source: settings.wordAudioSource,
                voicevoxDir,
                voicevoxHelperPath,
                voicevoxStyleId: settings.voicevoxStyleId,
                format: settings.audioFormat,
                getOpenAiToken:
                    dependencies.getOpenAiToken ??
                    (() => {
                        return null;
                    }),
                getFfmpegRunner: dependencies.getFfmpegRunner,
                signal: controller.signal
            }).finally(() => {
                if (activeWordAudioController === controller) {
                    activeWordAudioController = null;
                }
            })
        );
    });

    ipcMain.handle(IPC.ankiVoicevoxStatus, async (): Promise<AnkiVoicevoxStatus> => {
        const settings = dependencies.getSettings();
        const customReady = (await resolveVoicevoxBinary(settings.voicevoxDir)) !== null;
        if (dependencies.voicevoxTool === null || dependencies.voicevoxTool === undefined) {
            return {
                configured: false,
                supported: false,
                customReady,
                state: { id: 'voicevox', status: 'missing', version: null, bytesDone: 0, bytesTotal: 0, percent: 0, error: null }
            };
        }
        return { ...dependencies.voicevoxTool.status(), customReady };
    });

    ipcMain.handle(IPC.ankiVoicevoxInstall, async (): Promise<AnkiVoicevoxStatus> => {
        if (shuttingDown) {
            return {
                configured: false,
                supported: false,
                customReady: false,
                state: {
                    id: 'voicevox',
                    status: 'error',
                    version: null,
                    bytesDone: 0,
                    bytesTotal: 0,
                    percent: 0,
                    error: { code: 'INVALID', message: SHUTDOWN_ERROR }
                }
            };
        }
        if (dependencies.voicevoxTool === null || dependencies.voicevoxTool === undefined) {
            return {
                configured: false,
                supported: false,
                customReady: false,
                state: {
                    id: 'voicevox',
                    status: 'error',
                    version: null,
                    bytesDone: 0,
                    bytesTotal: 0,
                    percent: 0,
                    error: { code: 'INVALID', message: 'VOICEVOX tool manager is unavailable.' }
                }
            };
        }
        if (activeVoicevoxInstall !== null) {
            return activeVoicevoxInstall;
        }
        const controller = new AbortController();
        activeVoicevoxController = controller;
        const job = track(
            dependencies.voicevoxTool.install(controller.signal).finally(() => {
                if (activeVoicevoxController === controller) {
                    activeVoicevoxController = null;
                }
                if (activeVoicevoxInstall === job) {
                    activeVoicevoxInstall = null;
                }
            })
        );
        activeVoicevoxInstall = job;
        return job;
    });

    ipcMain.handle(IPC.ankiAddCard, async (_event, rawDraft?: unknown): Promise<AnkiAddCardResponse> => {
        if (shuttingDown) {
            return { ok: false, error: { code: 'api', message: SHUTDOWN_ERROR } };
        }
        const draft = asCardDraft(rawDraft);
        if (draft === null) {
            return { ok: false, error: { code: 'api', message: 'Invalid card payload.' } };
        }
        const settings = dependencies.getSettings();
        const targetUrl = validateAnkiConnectUrl(settings.url);
        if (targetUrl === null) {
            return { ok: false, error: { code: 'api', message: LOOPBACK_URL_ERROR } };
        }
        const run = async (): Promise<AnkiAddCardResponse> => {
            const client = makeClient(targetUrl);
            const built = buildAnkiNote(settings, draft);
            const modelFields = await client.modelFieldNames(built.modelName);
            if (!modelFields.ok) {
                return modelFields;
            }
            if (shuttingDown) {
                return { ok: false, error: { code: 'api', message: SHUTDOWN_ERROR } };
            }
            const filtered = filterNoteToModelFields(built, modelFields.fields);
            const noteField = settings.fieldMap.note.trim();
            const meaningField = settings.fieldMap.meaning.trim();
            const formattedNote = formatAnkiNote(draft.note ?? '');
            const needsNoteFallback =
                formattedNote.length > 0 &&
                noteField.length > 0 &&
                meaningField.length > 0 &&
                Object.hasOwn(filtered.fields, meaningField) &&
                (noteField === meaningField || !Object.hasOwn(filtered.fields, noteField));
            if (needsNoteFallback) {
                const existingMeaning = filtered.fields[meaningField] ?? '';
                filtered.fields[meaningField] = existingMeaning.length > 0 ? `${existingMeaning}<div class="note">${formattedNote}</div>` : formattedNote;
            }
            if (Object.keys(filtered.fields).length === 0) {
                return { ok: false, error: { code: 'api', message: `None of the mapped fields exist in note type "${built.modelName}".` } };
            }
            const result = await client.addNote(filtered, settings.allowDuplicate);
            if (result.ok) {
                knownCacheGeneration += 1;
                const cacheKey = `${targetUrl}\n${built.deckName}\n${settings.fieldMap.expression.trim() || ANKI_DEFAULT_FIELD_MAP.expression}`;
                const cached = knownWordsCache.get(cacheKey);
                const normalized = normalizeAnkiExpression(draft.expression);
                if (cached !== undefined && normalized.length > 0) {
                    cached.words.add(normalized);
                }
            }
            return result;
        };
        return track(run());
    });

    ipcMain.handle(IPC.ankiKnownWords, async (): Promise<AnkiKnownWordsResponse> => {
        if (shuttingDown) {
            return { ok: false, error: { code: 'api', message: SHUTDOWN_ERROR } };
        }
        const settings = dependencies.getSettings();
        const targetUrl = validateAnkiConnectUrl(settings.url);
        if (targetUrl === null) {
            return { ok: false, error: { code: 'api', message: LOOPBACK_URL_ERROR } };
        }
        const deckName = (settings.deckName.trim() || ANKI_DEFAULT_DECK_NAME).slice(0, ANKI_MAX_NAME_LENGTH);
        const fieldName = (settings.fieldMap.expression.trim() || ANKI_DEFAULT_FIELD_MAP.expression).slice(0, ANKI_MAX_NAME_LENGTH);
        const cacheKey = `${targetUrl}\n${deckName}\n${fieldName}`;
        const cached = knownWordsCache.get(cacheKey);
        const now = Date.now();
        if (cached !== undefined && now - cached.fetchedAt < KNOWN_CACHE_TTL_MS) {
            return { ok: true, deckName: cached.deckName, fieldName: cached.fieldName, words: [...cached.words] };
        }
        const existing = knownWordsInFlight.get(cacheKey);
        if (existing !== undefined) {
            return existing;
        }
        const generationAtStart = knownCacheGeneration;
        const job = track(
            makeClient(targetUrl)
                .knownWords(deckName, fieldName)
                .then((response) => {
                    if (response.ok && generationAtStart === knownCacheGeneration) {
                        if (knownWordsCache.size >= MAX_KNOWN_CACHE_ENTRIES && !knownWordsCache.has(cacheKey)) {
                            const oldestKey = knownWordsCache.keys().next().value;
                            if (oldestKey !== undefined) {
                                knownWordsCache.delete(oldestKey);
                            }
                        }
                        knownWordsCache.set(cacheKey, {
                            fetchedAt: now,
                            deckName: response.deckName,
                            fieldName: response.fieldName,
                            words: new Set(response.words)
                        });
                    }
                    return response;
                })
                .finally(() => {
                    if (knownWordsInFlight.get(cacheKey) === job) {
                        knownWordsInFlight.delete(cacheKey);
                    }
                })
        );
        knownWordsInFlight.set(cacheKey, job);
        return job;
    });

    ipcMain.handle(IPC.ankiMinedNotes, async (_event, rawRequest?: unknown): Promise<AnkiMinedNotesResponse> => {
        if (shuttingDown) {
            return { ok: false, error: { code: 'api', message: SHUTDOWN_ERROR } };
        }
        const request = asRecord(rawRequest);
        if (request === null) {
            return { ok: false, error: { code: 'api', message: 'Invalid mined notes request.' } };
        }
        const expression = request.expression;
        if (typeof expression !== 'string') {
            return { ok: false, error: { code: 'api', message: 'Invalid mined notes request.' } };
        }
        const boundedExpression = expression.slice(0, ANKI_MAX_TEXT_FIELD_LENGTH);
        if (boundedExpression.trim().length === 0) {
            return { ok: true, notes: [] };
        }
        const settings = dependencies.getSettings();
        const targetUrl = validateAnkiConnectUrl(settings.url);
        if (targetUrl === null) {
            return { ok: false, error: { code: 'api', message: LOOPBACK_URL_ERROR } };
        }
        const controller = new AbortController();
        activeMinedControllers.add(controller);
        return track(
            makeClient(targetUrl)
                .minedNotes(boundedExpression, settings, controller.signal)
                .then((response) => {
                    if (response.ok) {
                        for (const note of response.notes) {
                            for (const ref of note.media) {
                                if (allowedMediaFilenames.size >= MAX_ALLOWED_MEDIA_FILENAMES && !allowedMediaFilenames.has(ref.filename)) {
                                    const oldest = allowedMediaFilenames.values().next().value;
                                    if (oldest !== undefined) {
                                        allowedMediaFilenames.delete(oldest);
                                    }
                                }
                                allowedMediaFilenames.add(ref.filename);
                            }
                        }
                    }
                    return response;
                })
                .finally(() => {
                    activeMinedControllers.delete(controller);
                })
        );
    });

    ipcMain.handle(IPC.ankiMediaFile, async (_event, rawRequest?: unknown): Promise<AnkiMediaFileResponse> => {
        if (shuttingDown) {
            return { ok: false, error: { code: 'api', message: SHUTDOWN_ERROR } };
        }
        const request = asRecord(rawRequest);
        if (request === null) {
            return { ok: false, error: { code: 'api', message: 'Invalid media file request.' } };
        }
        const filename = request.filename;
        if (typeof filename !== 'string' || !isSafeAnkiRetrieveFilename(filename)) {
            return { ok: false, error: { code: 'api', message: 'Invalid Anki media filename.' } };
        }
        if (!allowedMediaFilenames.has(filename)) {
            return { ok: false, error: { code: 'api', message: 'Media file not associated with a mined card.' } };
        }
        const settings = dependencies.getSettings();
        const targetUrl = validateAnkiConnectUrl(settings.url);
        if (targetUrl === null) {
            return { ok: false, error: { code: 'api', message: LOOPBACK_URL_ERROR } };
        }
        const controller = new AbortController();
        activeMinedControllers.add(controller);
        return track(
            makeClient(targetUrl)
                .retrieveMediaFile(filename, controller.signal)
                .finally(() => {
                    activeMinedControllers.delete(controller);
                })
        );
    });

    ipcMain.handle(IPC.ankiAiLookup, async (_event, rawRequest?: unknown): Promise<AnkiAiLookupResponse> => {
        if (shuttingDown) {
            return { ok: false, reason: 'failed' };
        }
        const request = asAiRequest(rawRequest);
        if (request === null) {
            return { ok: false, reason: 'invalid' };
        }
        const reference = resolveAiLookupReference(request, dependencies);
        activeAiController?.abort();
        const controller = new AbortController();
        activeAiController = controller;
        return track(
            lookupAnkiTermWithAi(request, dependencies.getLlmAccess, controller.signal, reference).finally(() => {
                if (activeAiController === controller) {
                    activeAiController = null;
                }
            })
        );
    });

    ipcMain.handle(IPC.ankiDictList, (): AnkiDictionaryInfo[] => {
        if (shuttingDown || dependencies.dictionaryDb === null) {
            return [];
        }
        try {
            return dependencies.dictionaryDb.listDictionaries();
        } catch {
            return [];
        }
    });

    ipcMain.handle(IPC.ankiDictImport, async (): Promise<AnkiDictionaryImportResponse> => {
        if (shuttingDown || dependencies.dictionaryDb === null) {
            return { ok: false, reason: 'unreadable' };
        }
        const dictionaryDb = dependencies.dictionaryDb;
        const chosen = await dependencies.chooseDictionaryFile();
        if (shuttingDown || chosen === null) {
            return { ok: false, reason: shuttingDown ? 'unreadable' : 'cancelled' };
        }
        const run = async (): Promise<AnkiDictionaryImportResponse> => {
            try {
                return await dictionaryDb.importFile(chosen);
            } catch {
                return { ok: false, reason: 'invalid' };
            }
        };
        return track(run());
    });

    ipcMain.handle(IPC.ankiDictRemove, (_event, id?: unknown): AnkiDictionaryInfo[] => {
        if (shuttingDown || dependencies.dictionaryDb === null) {
            return [];
        }
        try {
            if (typeof id === 'number' && Number.isInteger(id) && id >= 1) {
                return dependencies.dictionaryDb.removeDictionary(id);
            }
            return dependencies.dictionaryDb.listDictionaries();
        } catch {
            return [];
        }
    });

    ipcMain.handle(IPC.ankiDictLookup, (_event, rawRequest?: unknown): AnkiDictionaryLookupResponse => {
        const raw = asRecord(rawRequest);
        if (raw === null || typeof raw.text !== 'string') {
            return { ok: false, reason: 'invalid' };
        }
        if (shuttingDown || dependencies.dictionaryDb === null) {
            return { ok: false, reason: 'unavailable' };
        }
        const limit = typeof raw.limit === 'number' && Number.isFinite(raw.limit) ? raw.limit : undefined;
        try {
            const entries = dependencies.dictionaryDb.lookup(raw.text.slice(0, 128), limit);
            const hasDictionary = entries.length > 0 ? true : dependencies.dictionaryDb.hasDictionaries();
            return { ok: true, entries, hasDictionary };
        } catch {
            return { ok: false, reason: 'unavailable' };
        }
    });

    return {
        abortActive,
        hasActive: (): boolean => {
            return inFlight.size > 0;
        },
        shutdown: async (): Promise<void> => {
            shuttingDown = true;
            abortActive();
            while (inFlight.size > 0) {
                await Promise.allSettled([...inFlight]);
            }
        }
    };
}
