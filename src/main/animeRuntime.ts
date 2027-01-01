import { existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isAnimeSupported, MAX_SUBTITLE_BYTES, type AnimeScheduleRequest, type AutoTranslateOffReason, type SubtitleGenerateResponse, type SubtitleTranslateResponse, type TranslationLanguage } from '@shared/anime';
import { IPC } from '@shared/constants';
import { resolveLanguage } from '@shared/i18n';
import { SPEECH_PART_SECONDS, SPEECH_PROVIDERS, speechCutsAtPauses, speechModelOf, speechTokenSlot, speechTranslatesTo, translationSetupGap, type LlmTokenSlot } from '@shared/llm';
import { subtitleModelOf } from '@shared/translationModel';
import { hasFullSubtitleIn } from '@shared/subtitleLanguage';
import type { Settings } from '@shared/types';
import type { AnimeHandlerDependencies } from './ipc/registerAnimeHandlers';
import { AniClearance, type SiteClearance } from './services/aniClearance';
import { AniCliLocator, type AniPrograms, type AniTools } from './services/aniCliLocator';
import { SERVER_FILE } from './services/aniServerChoice';
import { AniCliService } from './services/aniCliService';
import { subtitleLabels } from './services/aniSubtitles';
import { AnimeDb } from './services/animeDb';
import { AnimeCoverService } from './services/animeCovers';
import { fallbackProviders } from './services/covers/coverChain';
import { loadSchedule, SCHEDULE_CACHE_MS } from './services/animeSchedule';
import { AnimeDownloadQueue, START_GAP_MS } from './services/animeDownloadQueue';
import { AnimeAiringService } from './services/animeAiring';
import { AnimeSubtitleContextService, type AnimeSubtitleContext } from './services/animeSubtitleContext';
import { AnimeUpdateChecker } from './services/animeUpdateChecker';
import { AutoSubtitleTranslator, isAccountRefusal } from './services/autoSubtitles';
import { translationTargetOf } from '@shared/subtitleTarget';
import { JsonStore } from './services/jsonStore';
import { animeBaseDirectory, isInsideDirectory, removeDirectories, removeEmptyDirectories } from './services/animeFiles';
import { migrateAnimeFolder, type MigrationFileSystem } from './services/animeMigration';
import { executableName, type BinaryResolver } from './services/binaryResolver';
import type { AniCliCheck, ProgramTools } from './services/tools/programTools';
import { probeAniCli } from './services/aniUpdateProbe';
import type { MediaSource } from './services/mediaProtocol';
import { createStreamHandler, resolveOriginHeader, STREAM_USER_AGENT, StreamSessions } from './services/streamProxy';
import { isSameFile, moveFilesVideoLast, removeDownloadLeftovers, removeFiles } from './services/partialFiles';
import { createStorageFallbackAdapters, type StorageManager } from './services/storage/storageManager';
import { FileStateCache, type FileStateRecord } from './services/storage/fileStateCache';
import { refreshEpisodeMetadata } from './services/episodeMetadata';
import { importLibrary } from './services/libraryImport';
import { scanLibraryFolder, type ScanFileSystem } from './services/libraryScan';
import { createFfmpegRunner, type AudioFiles, type FfmpegRunner } from './services/audioExtractor';
import { checkLibraryAudio, videoHasAudio } from './services/audioCheck';
import { repairLibraryEpisodes } from './services/episodeRepair';
import { repairImageHeader } from './services/imageHeaderRepair';
import { createLlmAccess } from './services/llmAccess';
import type { LlmFetch } from './services/llmProviders';
import { transcribeWithGeminiTranscribe } from './services/geminiTranscribe';
import { transcribeTextWithSpeechService, transcribeWithSpeechService } from './services/speechProviders';
import { estimateSubtitleGeneration, generateEpisodeSubtitle, generationSetupGap, type SpeechAccess } from './services/subtitleGeneration';
import { SubtitleGenerationQueue } from './services/subtitleGenerationQueue';
import { decodeSubtitle, readLimited } from './services/subtitleText';
import { checkSubtitles } from './services/subtitleCheck';
import { canBeTranslated, estimateSubtitleTranslation, translateEpisodeSubtitle } from './services/subtitleTranslation';
import { createTranslatedBatches } from './services/subtitleTranslator';
import { SubtitleTranslationQueue } from './services/subtitleTranslationQueue';
import { defaultSubtitleFileSystem, deleteTranslatedSubtitle, importSubtitle, listSubtitleFiles, listSubtitleTracks, nameDownloadedSubtitles, normalizeDownloadedSubtitles, resolveSubtitlePath, type SubtitleFileSystem } from './services/subtitleFiles';

export const REMOVE_RETRY_MS = 500;
export const CLEARANCE_FILE = 'site-clearance.json';

export interface AnimeRuntimeOptions {
    platform: NodeJS.Platform;
    dataDir: string;
    scriptsDir: string;
    programs: Pick<ProgramTools, 'pathOf'>;
    defaultDownloadDir: string;
    resolver: BinaryResolver;
    getSettings: () => Settings;
    systemLocale: string;
    customScriptPath?: () => string;
    remover?: { files: (paths: string[]) => void; folders: (paths: string[]) => void; emptyFolders?: (paths: string[]) => void };
    removeRetryMs?: number;
    chooseLibraryFolder?: (startAt: string) => Promise<string | null>;
    scanFiles?: ScanFileSystem;
    chooseMigrationFolder?: (startAt: string) => Promise<string | null>;
    saveAnimeDirectory?: (directory: string) => void;
    disableAutoTranslate?: () => void;
    migrationFiles?: MigrationFileSystem;
    openFolder?: (path: string) => void;
    chooseSubtitleFile?: () => Promise<string | null>;
    subtitleFiles?: SubtitleFileSystem;
    fetchSubtitleText?: (url: string, referer: string | null, origin?: string | null) => Promise<string | null>;
    getLlmToken?: (slot: LlmTokenSlot) => string | null;
    llmFetch?: LlmFetch;
    speechFetch?: LlmFetch;
    contextFetch?: typeof fetch;
    runFfmpeg?: FfmpegRunner;
    audioFiles?: AudioFiles;
    translationSleep?: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
    scheduleUrl?: string;
    coverFallbackUrl?: string;
    cloudflareSolver?: () => Promise<string>;
    downloadStartGapMs?: number;
    checkTimes?: { firstMs: number; everyMs: number };
    storage?: StorageManager;
    send: (channel: string, payload?: unknown) => void;
}

export interface AnimeRuntime {
    db: AnimeDb;
    queue: AnimeDownloadQueue;
    handlers: AnimeHandlerDependencies;
    media: MediaSource;
    streamHandler: (request: Request) => Promise<Response>;
    startBackgroundChecks: () => void;
    stopBackgroundChecks: () => void;
    enforceAutoTranslateSetup: () => void;
    invalidateFileStates: () => void;
    checkScript: AniCliCheck;
}

function fileSize(path: string): number | null {
    try {
        const stats = statSync(path);
        return stats.isFile() ? stats.size : null;
    } catch {
        return null;
    }
}

export const SUBTITLE_FETCH_TIMEOUT_MS = 10000;

export async function fetchSubtitleText(
    url: string,
    referer: string | null,
    timeoutMs: number = SUBTITLE_FETCH_TIMEOUT_MS,
    origin: string | null = null
): Promise<string | null> {
    try {
        const headers: Record<string, string> = { 'User-Agent': STREAM_USER_AGENT };
        if (referer !== null) {
            headers.Referer = referer;
        }
        const resolvedOrigin = resolveOriginHeader(referer, origin);
        if (resolvedOrigin !== null) {
            headers.Origin = resolvedOrigin;
        }
        const response = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
        const bytes = response.ok ? await readLimited(response, MAX_SUBTITLE_BYTES) : null;
        return bytes === null ? null : decodeSubtitle(bytes);
    } catch {
        return null;
    }
}

function removeAgainLater(paths: string[], remove: (paths: string[]) => void, milliseconds: number): void {
    setTimeout(() => {
        const left = paths.filter((path) => {
            return existsSync(path);
        });
        if (left.length > 0) {
            remove(left);
        }
    }, milliseconds).unref();
}

export function createAnimeRuntime(options: AnimeRuntimeOptions): AnimeRuntime | null {
    if (!isAnimeSupported(options.platform)) {
        return null;
    }
    const animeDir = join(options.dataDir, 'anime');
    const db = new AnimeDb(join(animeDir, 'anime.db'));
    db.failInterrupted();
    const fileStateCache = new FileStateCache(options.storage, (path) => {
        return existsSync(path);
    });
    const backfillLocations = (): void => {
        const storage = options.storage;
        if (storage === undefined) {
            return;
        }
        const updates = db.episodeLocationsWithoutVolume().flatMap((row) => {
            if (row.filePath === null) {
                return [];
            }
            const location = storage.locationOfPath(row.filePath);
            return location === null ? [] : [{ episodeId: row.episodeId, volumeId: location.volumeId, relativePath: location.relativePath }];
        });
        db.setEpisodeLocations(updates);
    };
    const recordEpisodeLocation = (episodeId: number, filePath: string): void => {
        const storage = options.storage;
        if (storage === undefined) {
            return;
        }
        const location = storage.locationOfPath(filePath);
        if (location !== null) {
            db.setEpisodeLocations([{ episodeId, volumeId: location.volumeId, relativePath: location.relativePath }]);
        }
    };
    backfillLocations();
    const isOfflinePath = (path: string): boolean => {
        return options.storage?.isPathOnOfflineVolume(path) ?? false;
    };
    const isEpisodeOffline = (episodeId: number): boolean => {
        if (options.storage === undefined) {
            return false;
        }
        const episode = db.getEpisode(episodeId);
        if (episode === null || episode.filePath === null) {
            return false;
        }
        const stored = db.getEpisodeLocation(episodeId);
        return (
            options.storage.resolveFilePath(
                { volumeId: stored?.volumeId ?? null, relativePath: stored?.relativePath ?? null, filePath: episode.filePath }
            ).state === 'offline'
        );
    };
    const canWriteAnimePath = (path: string): boolean => {
        return !isOfflinePath(path);
    };
    const defaultAnimeBase = (): string => {
        return options.storage?.defaultDirectory() ?? animeBaseDirectory(options.getSettings(), options.defaultDownloadDir, options.platform);
    };
    const installed: AniPrograms = {
        anicli: () => {
            return options.programs.pathOf('anicli');
        },
        busybox: () => {
            return options.programs.pathOf('busybox');
        },
        curl: () => {
            return options.programs.pathOf('curl');
        }
    };
    const locator = new AniCliLocator({ scriptsDir: options.scriptsDir, dataDir: animeDir }, installed, undefined, options.platform);
    const customScriptPath = options.customScriptPath ?? ((): string => {
        return '';
    });
    const aniSubtitleLabels = (): string[] => {
        const settings = options.getSettings();
        return subtitleLabels(settings.animeSubtitles, resolveLanguage(settings.language, options.systemLocale));
    };
    const aniTools = (): AniTools => {
        const settings = options.getSettings();
        return {
            ytdlp: options.resolver.ytdlp(settings),
            ffmpeg: options.resolver.ffmpeg(settings),
            deno: options.programs.pathOf('deno'),
            ffprobe: options.programs.pathOf('ffmpeg', `bin/${executableName('ffprobe', options.platform)}`)
        };
    };
    const clearance =
        options.cloudflareSolver === undefined
            ? undefined
            : new AniClearance({ solverUrl: options.cloudflareSolver, store: new JsonStore<SiteClearance | null>(join(animeDir, CLEARANCE_FILE), null) });
    const service = new AniCliService({ locator, customScriptPath, subtitleLabels: aniSubtitleLabels, tools: aniTools, clearance });
    let syncedProvider: string | null = null;
    const currentProvider = (): string | null => {
        const provider = locator.readProvider(customScriptPath());
        if (provider !== null && provider !== syncedProvider) {
            syncedProvider = provider;
            queue.discardPartials(db.animeOfOtherProvider(provider));
            db.invalidateOtherProvider(provider);
        }
        return provider;
    };
    const checkScript: AniCliCheck = (scriptPath, onStep) => {
        const probeLocator = new AniCliLocator(
            { scriptsDir: options.scriptsDir, dataDir: join(animeDir, 'update-check') },
            {
                ...installed,
                anicli: () => {
                    return scriptPath;
                }
            },
            undefined,
            options.platform
        );
        const probeService = new AniCliService({
            locator: probeLocator,
            customScriptPath: () => {
                return '';
            },
            subtitleLabels: aniSubtitleLabels,
            tools: aniTools,
            clearance
        });
        return probeAniCli(probeService, onStep);
    };
    let migrating = false;
    const refreshMetadata = (episodeId: number): void => {
        if (isEpisodeOffline(episodeId)) {
            return;
        }
        const episode = db.getEpisode(episodeId);
        if (episode?.filePath !== null && episode?.filePath !== undefined && isOfflinePath(episode.filePath)) {
            return;
        }
        refreshEpisodeMetadata(db, episodeId, options.subtitleFiles ?? defaultSubtitleFileSystem, options.platform);
    };
    const refreshSeriesMetadata = (animeIds: readonly number[]): void => {
        animeIds.forEach((animeId) => {
            db.getLibraryAnime(animeId)?.episodes.forEach((episode) => {
                if (episode.status === 'done') {
                    refreshMetadata(episode.id);
                }
            });
        });
    };
    const queue = new AnimeDownloadQueue({
        db,
        sourceProvider: currentProvider,
        search: (query, atLeast, signal) => {
            return service.search(query, atLeast, signal);
        },
        download: (request) => {
            return service.download(request);
        },
        getSettings: options.getSettings,
        defaultDownloadDir: options.defaultDownloadDir,
        platform: options.platform,
        ensureDirectory: (path) => {
            mkdirSync(path, { recursive: true });
        },
        fileSize,
        directoryExists: (path) => {
            return existsSync(path);
        },
        removeDirectory: (path) => {
            rmSync(path, { recursive: true, force: true });
        },
        removeFile: (path) => {
            rmSync(path, { force: true });
        },
        removePartials: removeDownloadLeftovers,
        startGapMs: options.downloadStartGapMs ?? START_GAP_MS,
        moveFiles: moveFilesVideoLast,
        isSameFile,
        onEpisodeDownloaded: (episodeId) => {
            fileStateCache.invalidate(episodeId);
            const episode = db.getEpisode(episodeId);
            const subtitleFiles = options.subtitleFiles ?? defaultSubtitleFileSystem;
            if (episode?.filePath) {
                removeFiles([join(dirname(episode.filePath), SERVER_FILE)]);
                nameDownloadedSubtitles(episode.filePath, subtitleFiles, options.platform);
                normalizeDownloadedSubtitles(episode.filePath, subtitleFiles, options.platform);
            }
            refreshEpisodeMetadata(db, episodeId, subtitleFiles, options.platform);
            void autoTranslation.episodeDownloaded(episodeId);
        },
        hasAudio: (path) => {
            return videoHasAudio(path, runFfmpeg);
        },
        repairVideo: (path) => {
            return repairImageHeader(path, runFfmpeg);
        },
        onJobUpdate: (job) => {
            options.send(IPC.eventAnimeJob, job);
        },
        onJobsUpdate: (jobs) => {
            options.send(IPC.eventAnimeJobs, jobs);
        },
        onLibraryChanged: () => {
            options.send(IPC.eventAnimeLibrary);
        },
        onLibraryEntryChanged: (animeId) => {
            options.send(IPC.eventAnimeLibraryEntry, animeId);
        },
        onSeriesShifted: refreshSeriesMetadata,
        onHeldChange: (held) => {
            options.send(IPC.eventAnimeQueueHeld, held);
        },
        canAutoRetry: () => {
            return !migrating;
        },
        baseDirectory: defaultAnimeBase,
        canWriteTo: canWriteAnimePath,
        isVolumeOffline: isOfflinePath,
        ...createStorageFallbackAdapters(options.storage),
        resolveLocation: (filePath) => {
            return options.storage?.locationOfPath(filePath) ?? null;
        },
        onEpisodeLocationSaved: recordEpisodeLocation
    });
    currentProvider();
    queue.restore();
    const downloadedFile = (episodeId: number): string | null => {
        const episode = db.getEpisode(episodeId);
        if (!episode || episode.status !== 'done' || episode.filePath === null) {
            return null;
        }
        if (options.storage !== undefined) {
            const stored = db.getEpisodeLocation(episodeId);
            const resolved = options.storage.resolveFilePath(
                { volumeId: stored?.volumeId ?? null, relativePath: stored?.relativePath ?? null, filePath: episode.filePath }
            );
            return resolved.state === 'offline' ? null : resolved.path;
        }
        return episode.filePath;
    };
    const subtitleContext = new AnimeSubtitleContextService({
        url: options.scheduleUrl,
        fetchFn: options.contextFetch
    });
    const seriesTitleOf = (episodeId: number): string | null => {
        const episode = db.getEpisode(episodeId);
        const anime = episode === null ? null : db.getAnime(episode.animeId);
        return anime === null ? null : (anime.series ?? anime.title);
    };
    const resolveSeriesContextOf = (episodeId: number): ((signal?: AbortSignal) => Promise<AnimeSubtitleContext | null>) => {
        return (signal) => {
            const episode = db.getEpisode(episodeId);
            const anime = episode === null ? null : db.getAnime(episode.animeId);
            if (anime === null) {
                return Promise.resolve(null);
            }
            return subtitleContext.resolve({ title: anime.series ?? anime.title, anilistId: db.getAnilistId(anime.id) }, signal);
        };
    };
    const llmAccess = createLlmAccess({
        getModel: () => {
            return subtitleModelOf(options.getSettings());
        },
        getToken: options.getLlmToken,
        fetchImpl: options.llmFetch
    });
    const translatedBatches = createTranslatedBatches();
    const translations = new SubtitleTranslationQueue({
        run: (request, onProgress, signal): Promise<SubtitleTranslateResponse> => {
            const filePath = downloadedFile(request.episodeId);
            if (filePath === null) {
                return Promise.resolve({ ok: false, reason: 'missing' });
            }
            return translateEpisodeSubtitle(
                filePath,
                { ...request, title: seriesTitleOf(request.episodeId) },
                {
                    llm: llmAccess,
                    files: options.subtitleFiles,
                    sleep: options.translationSleep,
                    batches: translatedBatches,
                    resolveSeriesContext: resolveSeriesContextOf(request.episodeId)
                },
                onProgress,
                signal
            );
        },
        onJobUpdate: (job) => {
            options.send(IPC.eventSubtitleTranslation, job);
        }
    });
    const translationTarget = (): TranslationLanguage => {
        const settings = options.getSettings();
        return translationTargetOf(settings.animeSubtitles, resolveLanguage(settings.language, options.systemLocale));
    };
    const autoTranslation = new AutoSubtitleTranslator({
        isEnabled: () => {
            return options.getSettings().animeAutoTranslateNew;
        },
        setupGap: () => {
            const settings = options.getSettings();
            const hasToken = (options.getLlmToken?.(settings.translateProvider) ?? null) !== null;
            return translationSetupGap({ provider: settings.translateProvider, model: settings.translateModel, baseUrl: settings.translateBaseUrl }, hasToken);
        },
        target: translationTarget,
        tracks: (episodeId) => {
            const filePath = downloadedFile(episodeId);
            return filePath === null ? null : listSubtitleTracks(filePath, options.subtitleFiles);
        },
        translate: (request) => {
            return translations.enqueue(request);
        },
        cancel: (episodeId) => {
            translations.cancel(episodeId);
        },
        turnOff: (reason: AutoTranslateOffReason) => {
            options.disableAutoTranslate?.();
            options.send(IPC.eventAnimeAutoTranslateOff, reason);
        }
    });
    const speechAccess = (): SpeechAccess => {
        const settings = options.getSettings();
        const token = options.getLlmToken?.(speechTokenSlot(settings.transcribeProvider)) ?? null;
        if (token === null) {
            return { ok: false, reason: 'no-token' };
        }
        const model = speechModelOf(settings.transcribeProvider, settings.transcribeModel);
        if (model.length === 0) {
            return { ok: false, reason: 'no-model' };
        }
        if (settings.transcribeBaseUrl.length === 0 && SPEECH_PROVIDERS[settings.transcribeProvider].defaultBaseUrl.length === 0) {
            return { ok: false, reason: 'no-address' };
        }
        return {
            ok: true,
            translatesTo: speechTranslatesTo(settings.transcribeProvider),
            cutsAtPauses: speechCutsAtPauses(settings.transcribeProvider),
            partSeconds: SPEECH_PART_SECONDS,
            ask: (input) => {
                if (settings.transcribeProvider === 'gemini') {
                    return transcribeWithGeminiTranscribe(
                        {
                            baseUrl: settings.transcribeBaseUrl,
                            model,
                            token,
                            languageCode: input.languageCode,
                            audio: input.audio,
                            maxSeconds: input.durationSeconds ?? SPEECH_PART_SECONDS,
                            signal: input.signal
                        },
                        options.speechFetch
                    );
                }
                if (speechCutsAtPauses(settings.transcribeProvider)) {
                    return transcribeTextWithSpeechService({
                        provider: settings.transcribeProvider,
                        baseUrl: settings.transcribeBaseUrl,
                        model,
                        token,
                        language: input.languageCode,
                        prompt: input.prompt ?? '',
                        audio: input.audio,
                        fileName: input.fileName,
                        signal: input.signal
                    }, options.speechFetch);
                }
                return transcribeWithSpeechService({
                    provider: settings.transcribeProvider,
                    baseUrl: settings.transcribeBaseUrl,
                    model,
                    token,
                    task: input.task,
                    language: input.languageCode,
                    audio: input.audio,
                    fileName: input.fileName,
                    prompt: input.prompt,
                    signal: input.signal
                }, options.speechFetch);
            }
        };
    };
    const runFfmpeg: FfmpegRunner = (args, signal) => {
        return (options.runFfmpeg ?? createFfmpegRunner(options.resolver.ffmpeg(options.getSettings()).path))(args, signal);
    };
    const ffmpegStarts = async (): Promise<boolean> => {
        const result = await runFfmpeg(['-hide_banner', '-version']);
        return result.code !== null;
    };
    const generations = new SubtitleGenerationQueue({
        run: (request, onProgress, signal): Promise<SubtitleGenerateResponse> => {
            const filePath = downloadedFile(request.episodeId);
            if (filePath === null) {
                return Promise.resolve({ ok: false, reason: 'missing' });
            }
            return generateEpisodeSubtitle(
                filePath,
                { ...request, title: seriesTitleOf(request.episodeId) },
                {
                    speech: speechAccess,
                    translation: llmAccess,
                    proofread: llmAccess,
                    ffmpeg: runFfmpeg,
                    audio: options.audioFiles,
                    files: options.subtitleFiles,
                    sleep: options.translationSleep,
                    batches: translatedBatches,
                    resolveSeriesContext: resolveSeriesContextOf(request.episodeId)
                },
                onProgress,
                signal
            );
        },
        onJobUpdate: (job) => {
            options.send(IPC.eventSubtitleGeneration, job);
        },
        stopsQueue: (response) => {
            return !response.ok && response.reason === 'failed' && isAccountRefusal(response.error.code);
        },
        keepsFailures: true
    });
    const media: MediaSource = {
        resolve: (kind, episodeId, trackId) => {
            const filePath = downloadedFile(episodeId);
            if (filePath === null) {
                return null;
            }
            return kind === 'episode' ? filePath : resolveSubtitlePath(filePath, trackId, options.subtitleFiles);
        }
    };
    let checkingAudio = false;
    let repairing = false;
    const airing = new AnimeAiringService({
        db,
        url: options.scheduleUrl,
        onChange: () => {
            options.send(IPC.eventAnimeLibrary);
        }
    });
    const lastCheck = new JsonStore<{ lastCheckAt: number | null }>(join(animeDir, 'update-check.json'), { lastCheckAt: null });
    const checker = new AnimeUpdateChecker({
        db,
        lastCheck: {
            read: () => {
                const stored = lastCheck.read().lastCheckAt;
                return typeof stored === 'number' ? stored : null;
            },
            write: (time) => {
                lastCheck.write({ lastCheckAt: time });
            }
        },
        search: (query, atLeast) => {
            return service.search(query, atLeast);
        },
        episodes: (query, index, sourceId) => {
            return service.episodes(query, index, sourceId);
        },
        resolveStream: (request) => {
            return service.resolveStream(request);
        },
        sourceProvider: currentProvider,
        isEnabled: () => {
            return options.getSettings().animeCheckNewEpisodes;
        },
        autoDownload: () => {
            return options.getSettings().animeAutoDownloadNew;
        },
        download: (animeId, episodes) => {
            if (!migrating) {
                queue.downloadEpisodes(animeId, episodes);
            }
        },
        onNewEpisodes: (news) => {
            options.send(IPC.eventAnimeNewEpisodes, news);
        },
        onLibraryChanged: () => {
            options.send(IPC.eventAnimeLibrary);
        },
        onProgress: (state) => {
            options.send(IPC.eventAnimeCheckState, state);
        },
        beforeCheck: () => {
            return airing.sync();
        },
        firstDelayMs: options.checkTimes?.firstMs,
        intervalMs: options.checkTimes?.everyMs
    });
    const streams = new StreamSessions();
    const covers = new AnimeCoverService({
        url: options.scheduleUrl,
        fallbacks: fallbackProviders('anime', { baseUrl: options.coverFallbackUrl }),
        store: {
            get: (key) => {
                return db.getCover(key);
            },
            save: (key, url) => {
                db.saveCover(key, url);
            }
        },
        onChange: (title, url) => {
            options.send(IPC.eventAnimeCover, { title, url });
        }
    });
    const listSchedule = (request: AnimeScheduleRequest): ReturnType<typeof loadSchedule> => {
        return loadSchedule(request, {
            url: options.scheduleUrl,
            cache: {
                find: (from, to) => {
                    return db.findScheduleCache(from, to, Date.now() - SCHEDULE_CACHE_MS);
                },
                save: (from, to, entries) => {
                    db.saveScheduleCache(from, to, entries, Date.now() - SCHEDULE_CACHE_MS);
                }
            }
        });
    };
    return {
        db,
        queue,
        media,
        streamHandler: createStreamHandler(streams),
        startBackgroundChecks: () => {
            checker.start();
        },
        stopBackgroundChecks: () => {
            checker.stop();
        },
        enforceAutoTranslateSetup: () => {
            autoTranslation.enforceSetup();
        },
        invalidateFileStates: () => {
            fileStateCache.invalidateAll();
        },
        checkScript,
        handlers: {
            service,
            covers,
            updates: checker,
            schedule: {
                list: listSchedule
            },
            streams,
            sourceProvider: currentProvider,
            queue,
            db,
            removeFiles: (paths) => {
                const remove = options.remover?.files ?? removeFiles;
                remove(paths);
                removeAgainLater(paths, remove, options.removeRetryMs ?? REMOVE_RETRY_MS);
            },
            removeFolders: (paths) => {
                const remove = options.remover?.folders ?? removeDirectories;
                remove(paths);
                removeAgainLater(paths, remove, options.removeRetryMs ?? REMOVE_RETRY_MS);
            },
            removeEmptyFolders: (paths) => {
                const remove = options.remover?.emptyFolders ?? removeEmptyDirectories;
                remove(paths);
                removeAgainLater(paths, remove, options.removeRetryMs ?? REMOVE_RETRY_MS);
            },
            fileExists: (path) => {
                return fileSize(path) !== null;
            },
            refreshMetadata,
            checkAudio: async () => {
                if (checkingAudio) {
                    return { ok: false, reason: 'busy' };
                }
                checkingAudio = true;
                try {
                    const offlineFiles = new Set<string>();
                    db.list().forEach((entry) => {
                        entry.episodes.forEach((episode) => {
                            if (episode.filePath !== null && isEpisodeOffline(episode.id)) {
                                offlineFiles.add(episode.filePath);
                            }
                        });
                    });
                    const summary = await checkLibraryAudio(db, {
                        fileSize: (path) => {
                            return offlineFiles.has(path) || isOfflinePath(path) ? null : fileSize(path);
                        },
                        hasAudio: (path) => {
                            return videoHasAudio(path, runFfmpeg);
                        }
                    });
                    return { ok: true, ...summary };
                } finally {
                    checkingAudio = false;
                }
            },
            repairEpisodes: async (episodeIds) => {
                if (repairing) {
                    return { ok: false, reason: 'busy' };
                }
                repairing = true;
                try {
                    const onlineIds = episodeIds.filter((episodeId) => {
                        return !isEpisodeOffline(episodeId);
                    });
                    const summary = await repairLibraryEpisodes(db, onlineIds, {
                        fileSize: (path) => {
                            return isOfflinePath(path) ? null : fileSize(path);
                        },
                        repair: (path) => {
                            return repairImageHeader(path, runFfmpeg);
                        },
                        hasAudio: (path) => {
                            return videoHasAudio(path, runFfmpeg);
                        }
                    });
                    return { ok: true, ...summary };
                } finally {
                    repairing = false;
                }
            },
            importLibrary: async () => {
                const startAt = defaultAnimeBase();
                const chosen = await (options.chooseLibraryFolder?.(startAt) ?? Promise.resolve(null));
                if (chosen === null) {
                    return { ok: false, reason: 'cancelled' };
                }
                const allowed =
                    options.storage !== undefined
                        ? options.storage.isInsideAnyOnlineVolume(chosen, options.scanFiles === undefined)
                        : isInsideDirectory(chosen, startAt, options.platform);
                if (!allowed) {
                    return { ok: false, reason: 'outside', folder: startAt };
                }
                const summary = importLibrary(db, scanLibraryFolder(chosen, options.scanFiles), {
                    fileSize,
                    isVolumeOffline: isOfflinePath,
                    isEpisodeOffline,
                    onEpisodeSaved: (episodeId) => {
                        const episode = db.getEpisode(episodeId);
                        if (episode?.filePath !== null && episode?.filePath !== undefined) {
                            recordEpisodeLocation(episodeId, episode.filePath);
                        }
                        refreshEpisodeMetadata(db, episodeId, options.subtitleFiles ?? defaultSubtitleFileSystem, options.platform);
                    }
                });
                syncedProvider = null;
                currentProvider();
                return { ok: true, ...summary };
            },
            migrateFolder: async () => {
                const currentDirectory = animeBaseDirectory(options.getSettings(), options.defaultDownloadDir, options.platform);
                migrating = true;
                try {
                    const chosen = await (options.chooseMigrationFolder?.(currentDirectory) ?? Promise.resolve(null));
                    if (chosen === null) {
                        return { ok: false, reason: 'cancelled' };
                    }
                    if (options.storage?.overlapsNonPrimaryVolume(chosen) === true) {
                        return { ok: false, reason: 'conflict' };
                    }
                    if (queue.pendingCount() > 0) {
                        return { ok: false, reason: 'busy' };
                    }
                    const outcome = await migrateAnimeFolder({
                        db,
                        files: options.migrationFiles,
                        shouldInclude: (episode) => {
                            if (episode.filePath === null) {
                                return false;
                            }
                            if (isEpisodeOffline(episode.id) || isOfflinePath(episode.filePath)) {
                                return false;
                            }
                            if (options.storage === undefined) {
                                return true;
                            }
                            const stored = db.getEpisodeLocation(episode.id);
                            if (stored?.volumeId !== null && stored?.volumeId !== undefined) {
                                const currentOwner = options.storage.volumeContaining(currentDirectory);
                                if (currentOwner !== null && stored.volumeId !== currentOwner.id) {
                                    return false;
                                }
                            }
                            return isInsideDirectory(episode.filePath, currentDirectory, options.platform);
                        },
                        platform: options.platform,
                        currentDirectory,
                        newDirectory: chosen,
                        saveDirectory: (directory) => {
                            options.saveAnimeDirectory?.(directory);
                        },
                        onProgress: (progress) => {
                            options.send(IPC.eventAnimeMigration, progress);
                        }
                    });
                    if (outcome.ok) {
                        const storage = options.storage;
                        if (storage !== undefined) {
                            const updated = db.episodeLocations().flatMap((row) => {
                                if (row.filePath === null || !isInsideDirectory(row.filePath, chosen, options.platform)) {
                                    return [];
                                }
                                const location = storage.locationOfPath(row.filePath);
                                return location === null ? [] : [{ episodeId: row.episodeId, volumeId: location.volumeId, relativePath: location.relativePath }];
                            });
                            db.setEpisodeLocations(updated);
                        }
                    }
                    return outcome.ok ? { ...outcome, destination: chosen } : outcome;
                } finally {
                    migrating = false;
                }
            },
            isFileOffline: isOfflinePath,
            isEpisodeOffline,
            resolveEpisodeState: (episode) => {
                if (episode.status !== 'done') {
                    return { fileMissing: false, volumeOffline: false };
                }
                const stored = options.storage === undefined ? null : db.getEpisodeLocation(episode.id);
                return fileStateCache.resolve({
                    id: episode.id,
                    filePath: episode.filePath,
                    volumeId: stored?.volumeId ?? null,
                    relativePath: stored?.relativePath ?? null
                });
            },
            resolveLibraryEpisodeStates: (library) => {
                const locations = options.storage === undefined ? null : new Map(
                    db.episodeLocations().map((location) => {
                        return [location.episodeId, location];
                    })
                );
                const records: FileStateRecord[] = [];
                library.forEach((anime) => {
                    anime.episodes.forEach((episode) => {
                        if (episode.status !== 'done') {
                            return;
                        }
                        const stored = locations?.get(episode.id) ?? null;
                        records.push({
                            id: episode.id,
                            filePath: episode.filePath,
                            volumeId: stored?.volumeId ?? null,
                            relativePath: stored?.relativePath ?? null
                        });
                    });
                });
                return fileStateCache.resolveMany(records);
            },
            resolveAnimeEpisodeStates: (anime) => {
                const locations = options.storage === undefined ? null : new Map(
                    db.episodeLocationsOfAnime(anime.id).map((location) => {
                        return [location.episodeId, location];
                    })
                );
                const records: FileStateRecord[] = [];
                anime.episodes.forEach((episode) => {
                    if (episode.status !== 'done') {
                        return;
                    }
                    const stored = locations?.get(episode.id) ?? null;
                    records.push({
                        id: episode.id,
                        filePath: episode.filePath,
                        volumeId: stored?.volumeId ?? null,
                        relativePath: stored?.relativePath ?? null
                    });
                });
                return fileStateCache.resolveMany(records);
            },
            invalidateFileStates: (episodeIds) => {
                if (episodeIds === undefined) {
                    fileStateCache.invalidateAll();
                    return;
                }
                episodeIds.forEach((episodeId) => {
                    fileStateCache.invalidate(episodeId);
                });
            },
            openFolder: (path) => {
                options.openFolder?.(path);
            },
            platform: options.platform,
            baseDirectory: defaultAnimeBase,
            onLibraryChanged: () => {
                options.send(IPC.eventAnimeLibrary);
            },
            subtitles: {
                generate: (request) => {
                    return generations.enqueue(request);
                },
                generatable: (episodeIds, missingSubtitleLanguage) => {
                    return episodeIds.filter((episodeId) => {
                        const filePath = downloadedFile(episodeId);
                        if (filePath === null || generations.has(episodeId) || fileSize(filePath) === null) {
                            return false;
                        }
                        const listed = listSubtitleFiles(filePath, options.subtitleFiles);
                        if (missingSubtitleLanguage === undefined) {
                            return listed.length === 0;
                        }
                        return !hasFullSubtitleIn(
                            listed.map((file) => {
                                return file.track;
                            }),
                            missingSubtitleLanguage
                        );
                    });
                },
                generationSetup: async (request) => {
                    const gap = generationSetupGap(request, { speech: speechAccess, translation: llmAccess });
                    if (gap !== null) {
                        return { ok: false, reason: gap };
                    }
                    return (await ffmpegStarts()) ? { ok: true } : { ok: false, reason: 'no-ffmpeg' };
                },
                estimateGeneration: async (episodeId) => {
                    const filePath = downloadedFile(episodeId);
                    if (filePath === null) {
                        return { ok: false, reason: 'missing' };
                    }
                    const settings = options.getSettings();
                    return estimateSubtitleGeneration(filePath, runFfmpeg, {
                        cutsAtPauses: speechCutsAtPauses(settings.transcribeProvider),
                        partSeconds: SPEECH_PART_SECONDS,
                        audio: options.audioFiles
                    });
                },
                cancelGeneration: (episodeId) => {
                    generations.cancel(episodeId);
                },
                resumeGeneration: (episodeId) => {
                    generations.resume(episodeId);
                },
                retryGeneration: (episodeId) => {
                    return generations.retry(episodeId);
                },
                dismissGeneration: (episodeId) => {
                    generations.dismiss(episodeId);
                },
                forgetGenerations: (episodeIds) => {
                    generations.forget(episodeIds);
                },
                jobs: () => {
                    return { translations: translations.list(), generations: generations.list() };
                },
                translate: (request) => {
                    return translations.enqueue(request);
                },
                translatable: (episodeIds) => {
                    const language = translationTarget();
                    return {
                        language,
                        episodeIds: episodeIds.filter((episodeId) => {
                            const filePath = downloadedFile(episodeId);
                            return filePath !== null && canBeTranslated(filePath, language, options.subtitleFiles);
                        })
                    };
                },
                estimate: (request) => {
                    const filePath = downloadedFile(request.episodeId);
                    return Promise.resolve(filePath === null ? { ok: false, reason: 'missing' } : estimateSubtitleTranslation(filePath, request, options.subtitleFiles));
                },
                cancelTranslation: (episodeId) => {
                    translations.cancel(episodeId);
                },
                list: (episodeId) => {
                    const filePath = downloadedFile(episodeId);
                    return filePath === null ? [] : listSubtitleTracks(filePath, options.subtitleFiles);
                },
                import: async (episodeId) => {
                    if (generations.has(episodeId)) {
                        return { ok: false, reason: 'busy' };
                    }
                    const filePath = downloadedFile(episodeId);
                    if (filePath === null) {
                        return { ok: false, reason: 'missing' };
                    }
                    return importSubtitle(filePath, {
                        chooseFile: options.chooseSubtitleFile ?? ((): Promise<string | null> => {
                            return Promise.resolve(null);
                        }),
                        files: options.subtitleFiles
                    });
                },
                deleteTranslated: (episodeId, trackId) => {
                    const filePath = downloadedFile(episodeId);
                    return filePath === null ? { ok: false, reason: 'missing' } : deleteTranslatedSubtitle(filePath, trackId, options.subtitleFiles);
                },
                check: async (episodeId) => {
                    currentProvider();
                    const episode = db.getEpisode(episodeId);
                    const anime = episode ? db.getAnime(episode.animeId) : null;
                    if (!episode || !anime || isEpisodeOffline(episodeId) || (episode.filePath !== null && isOfflinePath(episode.filePath))) {
                        return { ok: false, reason: 'missing' };
                    }
                    return checkSubtitles(anime, episode, {
                        resolveSubtitles: (request) => {
                            return service.resolveSubtitles(request);
                        },
                        search: (query, atLeast) => {
                            return service.search(query, atLeast);
                        },
                        anilistId: () => {
                            return db.uniqueAnilistId(anime.id);
                        },
                        saveSource: (found) => {
                            return db.saveSource(anime.id, found, currentProvider());
                        },
                        fetchText: options.fetchSubtitleText ?? ((url, referer, origin) => {
                            return fetchSubtitleText(url, referer, SUBTITLE_FETCH_TIMEOUT_MS, origin ?? null);
                        }),
                        files: options.subtitleFiles
                    });
                }
            }
        }
    };
}
