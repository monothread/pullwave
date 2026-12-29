import { DEFAULT_SETTINGS } from '@shared/constants';
import type { AnkiApi } from '@shared/anki';
import type { AnimeAddResponse, AnimeAudioCheckResponse, AnimeRepairResponse, AnimeCheckResponse, AnimeCheckState, AnimeNewEpisodes, AutoTranslateOffReason, AnimeUpdateEntry, AnimeRenameSeriesResponse, AnimeCoverUpdate, AnimeHistoryEntry, AnimeImportResponse, AnimeSubtitleCheckResponse, AnimeSubtitleDeleteResponse, AnimeMigrationProgress, AnimeMigrationResponse, AnimeSeriesResponse, AnimeJob, AnimeScheduleResponse, AnimeSubtitleImportResponse, AnimeSubtitleTrack, LibraryAnime, SubtitleEstimateResponse, SubtitleGenerateEstimateResponse, SubtitleGenerateManyResponse, SubtitleGenerateResponse, SubtitleGenerateSetupResponse, SubtitleGenerationJob, SubtitleJobs, SubtitleTranslatableResponse, SubtitleTranslateResponse, SubtitleTranslationJob } from '@shared/anime';
import type { ConvertChooseResponse, ConvertProbeResponse, ConvertRun, ConvertStartResponse } from '@shared/convert';
import type { CutChooseResponse, CutPreviewResponse, CutRun, CutStartResponse } from '@shared/cut';
import type {
    ExplorerCreateFolderResponse,
    ExplorerListResponse,
    ExplorerOpenExternalResponse,
    ExplorerOpenFolderResponse,
    ExplorerPreviewResponse,
    ExplorerRenameResponse,
    ExplorerTrashResponse
} from '@shared/explorer';
import type { LlmStatus } from '@shared/llm';
import type { LogLine, LogSource } from '@shared/logs';
import type { LibraryManga, MangaApi, MangaCheckState, MangaCloudflareActivity, MangaJob, MangaMigrationProgress, MangaNewChapters, MangaServerStatus } from '@shared/manga';
import type { MangaChapterTranslation, MangaTranslateStart, MangaTranslationJob } from '@shared/mangaTranslation';
import type { MergeChooseResponse, MergeProbeResponse, MergeRun, MergeStartResponse } from '@shared/merge';
import type { StorageApi, StorageFullEvent, StorageMigrateProgress, StorageMoveProgress, StorageSection } from '@shared/storage';
import type { ProgramInfo, ProgramResetResult, ProgramUpdateResult, ProgramVersions, ProgramsStatus } from '@shared/programs';
import { PROGRAM_IDS, type ProgramId, type ToolState } from '@shared/tools';
import type { AppUpdateState, CyberApi, DownloadJob } from '@shared/types';

export type MockAnkiApi = { [K in keyof AnkiApi]: ReturnType<typeof vi.fn> };
export type MockMangaApi = { [K in keyof MangaApi]: ReturnType<typeof vi.fn> };
export type MockProgramsApi = { [K in keyof CyberApi['programs']]: ReturnType<typeof vi.fn> };
export type MockCutApi = { [K in keyof CyberApi['cut']]: ReturnType<typeof vi.fn> };
export type MockConvertApi = { [K in keyof CyberApi['convert']]: ReturnType<typeof vi.fn> };
export type MockMergeApi = { [K in keyof CyberApi['merge']]: ReturnType<typeof vi.fn> };
export type MockExplorerApi = { [K in keyof CyberApi['explorer']]: ReturnType<typeof vi.fn> };
export type MockLogsApi = { [K in keyof CyberApi['logs']]: ReturnType<typeof vi.fn> };
export type MockStorageApi = { [K in keyof StorageApi]: ReturnType<typeof vi.fn> };

export function makeProgramInfo(id: ProgramId, overrides: Partial<ProgramInfo> = {}): ProgramInfo {
    return { id, state: { id, status: 'ready', version: '1.0.0', bytesDone: 0, bytesTotal: 0, percent: 100, error: null }, custom: false, directory: `/tools/${id}/1.0.0`, ...overrides };
}

export function makeProgramsStatus(overrides: Partial<ProgramsStatus> = {}): ProgramsStatus {
    return {
        supported: true,
        programs: PROGRAM_IDS.map((id) => {
            return makeProgramInfo(id);
        }),
        ...overrides
    };
}

export function makeProgramVersions(overrides: Partial<ProgramVersions> = {}): ProgramVersions {
    const versions = {} as ProgramVersions;
    PROGRAM_IDS.forEach((id) => {
        versions[id] = { id, current: '1.0.0', latest: '1.0.0', updatable: false, base: '1.0.0', chosen: false, error: null, errorMessage: null };
    });
    return { ...versions, ...overrides };
}

export interface MockApiHandle {
    api: { [K in Exclude<keyof CyberApi, 'anki' | 'manga' | 'storage' | 'programs' | 'cut' | 'convert' | 'merge' | 'explorer' | 'logs'>]: ReturnType<typeof vi.fn> } & {
        anki: MockAnkiApi;
        manga: MockMangaApi;
        storage: MockStorageApi;
        programs: MockProgramsApi;
        cut: MockCutApi;
        convert: MockConvertApi;
        merge: MockMergeApi;
        explorer: MockExplorerApi;
        logs: MockLogsApi;
    };
    emitCutProgress: (run: CutRun) => void;
    emitConvertProgress: (run: ConvertRun) => void;
    emitMergeProgress: (run: MergeRun) => void;
    emitLogLines: (source: LogSource, lines: LogLine[]) => void;
    emitProgramTool: (state: ToolState) => void;
    emitProgramUpdate: (state: ToolState) => void;
    emitMangaTool: (state: ToolState) => void;
    emitMangaServer: (status: MangaServerStatus) => void;
    emitMangaCloudflare: (active: MangaCloudflareActivity[]) => void;
    emitMangaJob: (job: MangaJob) => void;
    emitMangaJobs: (jobs: MangaJob[]) => void;
    emitMangaQueueHeld: (held: boolean) => void;
    emitMangaTranslationJob: (job: MangaTranslationJob) => void;
    emitMangaTranslation: (translation: MangaChapterTranslation) => void;
    emitMangaTranslationsChanged: () => void;
    emitMangaLibraryChanged: () => void;
    emitMangaLibraryEntryChanged: (mangaId: number) => void;
    emitMangaMigration: (progress: MangaMigrationProgress) => void;
    emitMangaNewChapters: (news: MangaNewChapters) => void;
    emitMangaCheckState: (state: MangaCheckState) => void;
    emitJobUpdate: (job: DownloadJob) => void;
    emitJobRemoved: (id: string) => void;
    emitHistoryChanged: () => void;
    emitStorageMoveProgress: (progress: StorageMoveProgress) => void;
    emitStorageMigrateProgress: (progress: StorageMigrateProgress) => void;
    emitStorageFull: (event: StorageFullEvent) => void;
    emitStorageChanged: (section?: StorageSection) => void;
    emitAppUpdateState: (state: AppUpdateState) => void;
    emitAnimeJob: (job: AnimeJob) => void;
    emitAnimeJobs: (jobs: AnimeJob[]) => void;
    emitAnimeQueueHeld: (held: boolean) => void;
    emitAnimeLibraryChanged: () => void;
    emitAnimeLibraryEntryChanged: (animeId: number) => void;
    emitAnimeMigrationProgress: (progress: AnimeMigrationProgress) => void;
    emitAnimeCover: (update: AnimeCoverUpdate) => void;
    emitAnimeNewEpisodes: (news: AnimeNewEpisodes) => void;
    emitAnimeAutoTranslateOff: (reason: AutoTranslateOffReason) => void;
    emitAnimeCheckState: (state: AnimeCheckState) => void;
    emitSubtitleTranslation: (job: SubtitleTranslationJob) => void;
    emitSubtitleGeneration: (job: SubtitleGenerationJob) => void;
    unsubscribers: Array<ReturnType<typeof vi.fn>>;
}

export const APP_UPDATE_IDLE: AppUpdateState = { status: 'idle', currentVersion: '0.1.0', version: null, percent: 0, message: null };

export function createMockApi(): MockApiHandle {
    const jobListeners: Array<(job: DownloadJob) => void> = [];
    const removedListeners: Array<(id: string) => void> = [];
    const historyListeners: Array<() => void> = [];
    const appUpdateListeners: Array<(state: AppUpdateState) => void> = [];
    const animeJobListeners: Array<(job: AnimeJob) => void> = [];
    const animeJobsListeners: Array<(jobs: AnimeJob[]) => void> = [];
    const animeQueueHeldListeners: Array<(held: boolean) => void> = [];
    const animeLibraryListeners: Array<() => void> = [];
    const animeLibraryEntryListeners: Array<(animeId: number) => void> = [];
    const animeMigrationListeners: Array<(progress: AnimeMigrationProgress) => void> = [];
    const animeCoverListeners: Array<(update: AnimeCoverUpdate) => void> = [];
    const animeNewEpisodesListeners: Array<(news: AnimeNewEpisodes) => void> = [];
    const animeAutoTranslateOffListeners: Array<(reason: AutoTranslateOffReason) => void> = [];
    const animeCheckStateListeners: Array<(state: AnimeCheckState) => void> = [];
    const subtitleTranslationListeners: Array<(job: SubtitleTranslationJob) => void> = [];
    const subtitleGenerationListeners: Array<(job: SubtitleGenerationJob) => void> = [];
    const programToolListeners: Array<(state: ToolState) => void> = [];
    const cutListeners: Array<(run: CutRun) => void> = [];
    const convertListeners: Array<(run: ConvertRun) => void> = [];
    const mergeListeners: Array<(run: MergeRun) => void> = [];
    const storageMoveListeners: Array<(progress: StorageMoveProgress) => void> = [];
    const storageMigrateListeners: Array<(progress: StorageMigrateProgress) => void> = [];
    const storageFullListeners: Array<(event: StorageFullEvent) => void> = [];
    const storageChangedListeners: Array<(section?: StorageSection) => void> = [];
    const logListeners: Array<{ source: LogSource; listener: (lines: LogLine[]) => void }> = [];
    const programUpdateListeners: Array<(state: ToolState) => void> = [];
    const mangaToolListeners: Array<(state: ToolState) => void> = [];
    const mangaServerListeners: Array<(status: MangaServerStatus) => void> = [];
    const mangaCloudflareListeners: Array<(active: MangaCloudflareActivity[]) => void> = [];
    const mangaJobListeners: Array<(job: MangaJob) => void> = [];
    const mangaJobsListeners: Array<(jobs: MangaJob[]) => void> = [];
    const mangaQueueHeldListeners: Array<(held: boolean) => void> = [];
    const mangaTranslationJobListeners: Array<(job: MangaTranslationJob) => void> = [];
    const mangaTranslationListeners: Array<(translation: MangaChapterTranslation) => void> = [];
    const mangaTranslationsChangedListeners: Array<() => void> = [];
    const mangaLibraryListeners: Array<() => void> = [];
    const mangaLibraryEntryListeners: Array<(mangaId: number) => void> = [];
    const mangaMigrationListeners: Array<(progress: MangaMigrationProgress) => void> = [];
    const mangaNewChaptersListeners: Array<(news: MangaNewChapters) => void> = [];
    const mangaCheckStateListeners: Array<(state: MangaCheckState) => void> = [];
    const unsubscribers: Array<ReturnType<typeof vi.fn>> = [];

    function subscribe<T>(listeners: T[], listener: T): () => void {
        listeners.push(listener);
        const unsubscribe = vi.fn();
        unsubscribers.push(unsubscribe);
        return unsubscribe;
    }

    const cut: MockCutApi = {
        choose: vi.fn(async (): Promise<CutChooseResponse> => {
            return { ok: false, reason: 'cancelled' };
        }),
        probe: vi.fn(async (): Promise<CutChooseResponse> => {
            return { ok: false, reason: 'unreadable' };
        }),
        pathForFile: vi.fn((file: File): string => {
            return `/dropped/${file.name}`;
        }),
        start: vi.fn(async (): Promise<CutStartResponse> => {
            return { ok: false, reason: 'invalid' };
        }),
        cancel: vi.fn(async () => {
            return undefined;
        }),
        current: vi.fn(async (): Promise<CutRun | null> => {
            return null;
        }),
        onProgress: vi.fn((listener: (run: CutRun) => void) => {
            return subscribe(cutListeners, listener);
        }),
        thumbnail: vi.fn(async (): Promise<string | null> => {
            return null;
        }),
        preview: vi.fn(async (): Promise<CutPreviewResponse> => {
            return { ok: false, reason: 'failed' };
        }),
        clear: vi.fn(async () => {
            return undefined;
        })
    };

    const convert: MockConvertApi = {
        choose: vi.fn(async (): Promise<ConvertChooseResponse> => {
            return { ok: false, reason: 'cancelled' };
        }),
        probe: vi.fn(async (): Promise<ConvertProbeResponse> => {
            return { ok: false, reason: 'unreadable' };
        }),
        pathForFile: vi.fn((file: File): string => {
            return `/dropped/${file.name}`;
        }),
        start: vi.fn(async (): Promise<ConvertStartResponse> => {
            return { ok: false, reason: 'invalid' };
        }),
        cancel: vi.fn(async () => {
            return undefined;
        }),
        current: vi.fn(async (): Promise<ConvertRun | null> => {
            return null;
        }),
        onProgress: vi.fn((listener: (run: ConvertRun) => void) => {
            return subscribe(convertListeners, listener);
        }),
        clear: vi.fn(async () => {
            return undefined;
        })
    };

    const merge: MockMergeApi = {
        choose: vi.fn(async (): Promise<MergeChooseResponse> => {
            return { ok: false, reason: 'cancelled' };
        }),
        probe: vi.fn(async (): Promise<MergeProbeResponse> => {
            return { ok: false, reason: 'unreadable' };
        }),
        pathForFile: vi.fn((file: File): string => {
            return `/dropped/${file.name}`;
        }),
        start: vi.fn(async (): Promise<MergeStartResponse> => {
            return { ok: false, reason: 'invalid' };
        }),
        cancel: vi.fn(async () => {
            return undefined;
        }),
        current: vi.fn(async (): Promise<MergeRun | null> => {
            return null;
        }),
        onProgress: vi.fn((listener: (run: MergeRun) => void) => {
            return subscribe(mergeListeners, listener);
        }),
        clear: vi.fn(async () => {
            return undefined;
        })
    };

    const explorer: MockExplorerApi = {
        list: vi.fn(async (directory?: string): Promise<ExplorerListResponse> => {
            const target = directory ?? '/downloads';
            return {
                ok: true,
                listing: {
                    directory: target,
                    parent: target === '/downloads' ? null : '/downloads',
                    breadcrumbs: [{ name: 'downloads', path: target }],
                    entries: [],
                    roots: [{ id: 'downloads', label: 'downloads', path: '/downloads', kind: 'downloads' }]
                }
            };
        }),
        openFolder: vi.fn(async (): Promise<ExplorerOpenFolderResponse> => {
            return { ok: true };
        }),
        createFolder: vi.fn(async (parentDir: string, name: string): Promise<ExplorerCreateFolderResponse> => {
            return { ok: true, path: `${parentDir}/${name}` };
        }),
        rename: vi.fn(async (path: string, newName: string): Promise<ExplorerRenameResponse> => {
            const slash = path.lastIndexOf('/');
            const dir = slash >= 0 ? path.slice(0, slash) : '';
            return { ok: true, path: `${dir}/${newName}`, name: newName };
        }),
        trash: vi.fn(async (): Promise<ExplorerTrashResponse> => {
            return { ok: true };
        }),
        openExternal: vi.fn(async (): Promise<ExplorerOpenExternalResponse> => {
            return { ok: true };
        }),
        preview: vi.fn(async (): Promise<ExplorerPreviewResponse> => {
            return { ok: false, reason: 'failed' };
        }),
        cancelPreview: vi.fn(async () => {
            return undefined;
        })
    };

    const logs: MockLogsApi = {
        snapshot: vi.fn(async (): Promise<LogLine[]> => {
            return [];
        }),
        clear: vi.fn(async () => {
            return undefined;
        }),
        watch: vi.fn((source: LogSource, listener: (lines: LogLine[]) => void) => {
            const entry = { source, listener };
            logListeners.push(entry);
            const unsubscribe = vi.fn(() => {
                logListeners.splice(logListeners.indexOf(entry), 1);
            });
            unsubscribers.push(unsubscribe);
            return unsubscribe;
        })
    };

    const programs: MockProgramsApi = {
        status: vi.fn(async (): Promise<ProgramsStatus> => {
            return makeProgramsStatus();
        }),
        install: vi.fn(async (id: ProgramId): Promise<ToolState> => {
            return makeProgramInfo(id).state;
        }),
        reinstall: vi.fn(async (id: ProgramId): Promise<ToolState> => {
            return makeProgramInfo(id).state;
        }),
        check: vi.fn(async (): Promise<ProgramVersions> => {
            return makeProgramVersions();
        }),
        update: vi.fn(async (): Promise<ProgramUpdateResult> => {
            return { ok: true, version: '1.0.1' };
        }),
        reset: vi.fn(async (): Promise<ProgramResetResult> => {
            return { ok: true };
        }),
        onToolState: vi.fn((listener: (state: ToolState) => void) => {
            return subscribe(programToolListeners, listener);
        }),
        onUpdateState: vi.fn((listener: (state: ToolState) => void) => {
            return subscribe(programUpdateListeners, listener);
        })
    };

    const manga: MockMangaApi = {
        status: vi.fn(async () => {
            return { supported: false, tool: null, helper: null, helperProblem: null, helperExternal: false, server: 'stopped', serverError: null };
        }),
        install: vi.fn(async () => {
            return null;
        }),
        stores: vi.fn(async () => {
            return { ok: true, value: [] };
        }),
        addStore: vi.fn(async (indexUrl: string) => {
            return { ok: true, value: { indexUrl, name: indexUrl } };
        }),
        removeStore: vi.fn(async () => {
            return { ok: true, value: null };
        }),
        extensions: vi.fn(async () => {
            return { ok: true, value: [] };
        }),
        updateAllExtensions: vi.fn(async () => {
            return { ok: true, value: 0 };
        }),
        installHelper: vi.fn(async () => {
            return undefined;
        }),
        removeHelper: vi.fn(async () => {
            return undefined;
        }),
        changeExtension: vi.fn(async () => {
            return { ok: true, value: null };
        }),
        sources: vi.fn(async () => {
            return { ok: true, value: [] };
        }),
        readPages: vi.fn(async () => {
            return { ok: true, value: { pages: [], local: false, missing: [] } };
        }),
        sourceFilters: vi.fn(async () => {
            return { ok: true, value: [] };
        }),
        sourcePreferences: vi.fn(async () => {
            return { ok: true, value: [] };
        }),
        setSourcePreference: vi.fn(async () => {
            return { ok: true, value: [] };
        }),
        list: vi.fn(async () => {
            return { ok: true, value: { items: [], hasNextPage: false } };
        }),
        details: vi.fn(async () => {
            return { ok: false, error: { code: 'NOT_FOUND', message: 'not set up' } };
        }),
        addToLibrary: vi.fn(async () => {
            return null;
        }),
        download: vi.fn(async () => {
            return null;
        }),
        downloadMissing: vi.fn(async () => {return undefined}),
        library: vi.fn(async () => {
            return [];
        }),
        libraryEntry: vi.fn(async (): Promise<LibraryManga | null> => {
            return null;
        }),
        jobs: vi.fn(async () => {
            return [];
        }),
        cancel: vi.fn(async () => {return undefined}),
        retry: vi.fn(async () => {
            return undefined;
        }),
        stopAutoRetry: vi.fn(async () => {
            return undefined;
        }),
        repairChapter: vi.fn(async () => {
            return { ok: true, value: { missing: [] } };
        }),
        pause: vi.fn(async () => {return undefined}),
        resume: vi.fn(async () => {return undefined}),
        pauseAll: vi.fn(async () => {
            return undefined;
        }),
        resumeAll: vi.fn(async () => {
            return undefined;
        }),
        pauseMangas: vi.fn(async () => {
            return undefined;
        }),
        resumeMangas: vi.fn(async () => {
            return undefined;
        }),
        cancelMangas: vi.fn(async () => {
            return undefined;
        }),
        queueHeld: vi.fn(async () => {
            return false;
        }),
        clearFinished: vi.fn(async () => {return undefined}),
        removeDownload: vi.fn(async () => {return undefined}),
        removeManga: vi.fn(async () => {return undefined}),
        openFolder: vi.fn(async () => {return undefined}),
        openSite: vi.fn(async () => {return undefined}),
        updates: vi.fn(async () => {
            return [];
        }),
        clearUpdates: vi.fn(async () => {return undefined}),
        checkNewChapters: vi.fn(async () => {
            return { ok: true, count: 0, titles: [], failed: 0, skipped: 0 };
        }),
        checkState: vi.fn(async () => {
            return { running: false, origin: null, done: 0, total: 0, current: null } as MangaCheckState;
        }),
        recordReading: vi.fn(async () => {
            return null;
        }),
        readingHistory: vi.fn(async () => {
            return [];
        }),
        removeReading: vi.fn(async () => {return undefined}),
        clearReading: vi.fn(async () => {return undefined}),
        checkToolUpdates: vi.fn(async () => {
            return { flaresolverr: null };
        }),
        updateHelper: vi.fn(async () => {
            return { ok: false, reason: 'not-installed', message: null };
        }),
        health: vi.fn(async () => {
            return { server: { state: 'healthy', version: 'v1.0.0', message: null, external: false }, helper: null };
        }),
        restartPrograms: vi.fn(async () => {
            return { server: { state: 'healthy', version: 'v1.0.0', message: null, external: false }, helper: null };
        }),
        setSeries: vi.fn(async () => {
            return { ok: true };
        }),
        renameSeries: vi.fn(async () => {
            return { ok: true };
        }),
        groups: vi.fn(async () => {
            return [];
        }),
        createGroup: vi.fn(async (name: string) => {
            return { ok: true, group: { id: 1, name } };
        }),
        renameGroup: vi.fn(async (groupId: number, name: string) => {
            return { ok: true, group: { id: groupId, name } };
        }),
        deleteGroup: vi.fn(async () => {return undefined}),
        moveGroup: vi.fn(async () => {return undefined}),
        setGroupMembers: vi.fn(async () => {return undefined}),
        migrateSource: vi.fn(async () => {
            return { ok: false, reason: 'invalid' };
        }),
        retitle: vi.fn(async () => {
            return { ok: false, reason: 'invalid' };
        }),
        chaptersByIds: vi.fn(async () => {
            return { ok: true, value: [] };
        }),
        migrateFolder: vi.fn(async () => {
            return { ok: false, reason: 'cancelled' };
        }),
        importLibrary: vi.fn(async () => {
            return { ok: false, reason: 'cancelled' };
        }),
        onMigrationProgress: vi.fn((listener: (progress: MangaMigrationProgress) => void) => {
            return subscribe(mangaMigrationListeners, listener);
        }),
        onNewChapters: vi.fn((listener: (news: MangaNewChapters) => void) => {
            return subscribe(mangaNewChaptersListeners, listener);
        }),
        onCheckState: vi.fn((listener: (state: MangaCheckState) => void) => {
            return subscribe(mangaCheckStateListeners, listener);
        }),
        onToolState: vi.fn((listener: (state: ToolState) => void) => {
            return subscribe(mangaToolListeners, listener);
        }),
        onServerStatus: vi.fn((listener: (status: MangaServerStatus) => void) => {
            return subscribe(mangaServerListeners, listener);
        }),
        onCloudflareActivity: vi.fn((listener: (active: MangaCloudflareActivity[]) => void) => {
            return subscribe(mangaCloudflareListeners, listener);
        }),
        onJobUpdate: vi.fn((listener: (job: MangaJob) => void) => {
            return subscribe(mangaJobListeners, listener);
        }),
        onJobsUpdate: vi.fn((listener: (jobs: MangaJob[]) => void) => {
            return subscribe(mangaJobsListeners, listener);
        }),
        onQueueHeld: vi.fn((listener: (held: boolean) => void) => {
            return subscribe(mangaQueueHeldListeners, listener);
        }),
        translateChapter: vi.fn(async (): Promise<MangaTranslateStart> => {
            return { ok: true };
        }),
        cancelTranslation: vi.fn(async () => {
            return undefined;
        }),
        translationJobs: vi.fn(async (): Promise<MangaTranslationJob[]> => {
            return [];
        }),
        translations: vi.fn(async (): Promise<MangaChapterTranslation[]> => {
            return [];
        }),
        onTranslationJob: vi.fn((listener: (job: MangaTranslationJob) => void) => {
            return subscribe(mangaTranslationJobListeners, listener);
        }),
        onTranslation: vi.fn((listener: (translation: MangaChapterTranslation) => void) => {
            return subscribe(mangaTranslationListeners, listener);
        }),
        onTranslationsChanged: vi.fn((listener: () => void) => {
            return subscribe(mangaTranslationsChangedListeners, listener);
        }),
        onLibraryChanged: vi.fn((listener: () => void) => {
            return subscribe(mangaLibraryListeners, listener);
        }),
        onLibraryEntryChanged: vi.fn((listener: (mangaId: number) => void) => {
            return subscribe(mangaLibraryEntryListeners, listener);
        })
    };

    const storage: MockStorageApi = {
        list: vi.fn(async (section) => {
            return { section, volumes: [], items: [] };
        }),
        addVolume: vi.fn(async () => {
            return { ok: false, reason: 'cancelled' };
        }),
        renameVolume: vi.fn(async () => {
            return { ok: false, reason: 'not-found' };
        }),
        setDefaultVolume: vi.fn(async () => {
            return { ok: false, reason: 'not-found' };
        }),
        reconnectVolume: vi.fn(async () => {
            return { ok: false, reason: 'cancelled' };
        }),
        migrateVolume: vi.fn(async () => {
            return { ok: false, reason: 'cancelled' };
        }),
        removeVolume: vi.fn(async () => {
            return { ok: false, reason: 'not-found' };
        }),
        openVolumeFolder: vi.fn(async () => {
            return undefined;
        }),
        importFromVolume: vi.fn(async () => {
            return { ok: false, reason: 'not-found' };
        }),
        moveItem: vi.fn(async () => {
            return { ok: false, reason: 'not-found' };
        }),
        purgeItem: vi.fn(async () => {
            return { ok: false, reason: 'not-found' };
        }),
        onMoveProgress: vi.fn((listener: (progress: StorageMoveProgress) => void) => {
            return subscribe(storageMoveListeners, listener);
        }),
        onMigrateProgress: vi.fn((listener: (progress: StorageMigrateProgress) => void) => {
            return subscribe(storageMigrateListeners, listener);
        }),
        onFull: vi.fn((listener: (event: StorageFullEvent) => void) => {
            return subscribe(storageFullListeners, listener);
        }),
        onChanged: vi.fn((listener: (section?: StorageSection) => void) => {
            return subscribe(storageChangedListeners, listener);
        })
    };

    const anki: MockAnkiApi = {
        status: vi.fn(async () => {
            return { ok: true, version: 6, decks: ['Default'], models: ['AnkiMining'], hasDefaultModel: true };
        }),
        modelFields: vi.fn(async () => {
            return { ok: true, fields: [] };
        }),
        ensureModel: vi.fn(async () => {
            return { ok: true, created: false };
        }),
        extractAudio: vi.fn(async () => {
            return { ok: false, reason: 'missing' };
        }),
        synthesizeWordAudio: vi.fn(async () => {
            return { ok: false, reason: 'disabled' };
        }),
        voicevoxStatus: vi.fn(async () => {
            return {
                configured: false,
                supported: true,
                state: { id: 'voicevox', status: 'missing', version: null, bytesDone: 0, bytesTotal: 0, percent: 0, error: null }
            };
        }),
        installVoicevox: vi.fn(async () => {
            return {
                configured: false,
                supported: true,
                state: { id: 'voicevox', status: 'missing', version: null, bytesDone: 0, bytesTotal: 0, percent: 0, error: null }
            };
        }),
        onVoicevoxState: vi.fn(() => {
            return () => {
                return undefined;
            };
        }),
        addCard: vi.fn(async () => {
            return { ok: true, noteId: 1 };
        }),
        knownWords: vi.fn(async () => {
            return { ok: true, deckName: 'Default', fieldName: 'Expression', words: [] };
        }),
        minedNotes: vi.fn(async () => {
            return { ok: true, notes: [] };
        }),
        mediaFile: vi.fn(async () => {
            return { ok: false, error: { code: 'api', message: 'Not found' } };
        }),
        aiLookup: vi.fn(async () => {
            return { ok: false, reason: 'no-token' };
        }),
        listDictionaries: vi.fn(async () => {
            return [];
        }),
        importDictionary: vi.fn(async () => {
            return { ok: false, reason: 'cancelled' };
        }),
        removeDictionary: vi.fn(async () => {
            return [];
        }),
        lookupDictionary: vi.fn(async () => {
            return { ok: true, entries: [], hasDictionary: false };
        })
    };

    const api: MockApiHandle['api'] = {
        anki,
        manga,
        storage,
        programs,
        cut,
        convert,
        merge,
        explorer,
        logs,
        getSettings: vi.fn(async () => {
            return DEFAULT_SETTINGS;
        }),
        saveSettings: vi.fn(async (settings) => {
            return settings;
        }),
        addDownload: vi.fn(async () => {
            return { ok: true, job: null, message: null };
        }),
        listJobs: vi.fn(async () => {
            return [];
        }),
        cancelJob: vi.fn(async () => {
            return undefined;
        }),
        pauseJob: vi.fn(async () => {
            return undefined;
        }),
        resumeJob: vi.fn(async () => {
            return undefined;
        }),
        stopJob: vi.fn(async () => {
            return undefined;
        }),
        retryJob: vi.fn(async () => {
            return undefined;
        }),
        clearPartialFiles: vi.fn(async () => {
            return undefined;
        }),
        removeJob: vi.fn(async () => {
            return undefined;
        }),
        clearFinished: vi.fn(async () => {
            return undefined;
        }),
        listHistory: vi.fn(async () => {
            return [];
        }),
        clearHistory: vi.fn(async () => {
            return undefined;
        }),
        checkBinaries: vi.fn(async () => {
            return {
                ytdlp: { found: true, path: '/app/bin/yt-dlp', version: '2026.08.19', source: 'installed' },
                ffmpeg: { found: true, path: '/app/bin/ffmpeg', version: '7.0', source: 'installed' }
            };
        }),
        getAppUpdateState: vi.fn(async () => {
            return APP_UPDATE_IDLE;
        }),
        checkAppUpdate: vi.fn(async () => {
            return undefined;
        }),
        downloadAppUpdate: vi.fn(async () => {
            return undefined;
        }),
        installAppUpdate: vi.fn(async () => {
            return undefined;
        }),
        getTraySupport: vi.fn(async () => {
            return { available: true, reason: null };
        }),
        listBrowsers: vi.fn(async () => {
            return [];
        }),
        chooseDirectory: vi.fn<(defaultPath?: string) => Promise<string | null>>(async () => {
            return null;
        }),
        showItemInFolder: vi.fn(async () => {
            return undefined;
        }),
        getDiskUsage: vi.fn(async () => {
            return null;
        }),
        getAnimeStatus: vi.fn(async () => {
            return { supported: false, available: false, aniCli: null };
        }),
        searchAnime: vi.fn(async () => {
            return { ok: true, results: [] };
        }),
        listAnimeEpisodes: vi.fn(async () => {
            return { ok: true, episodes: [] };
        }),
        downloadAnime: vi.fn(async (): Promise<{ ok: false; message: string }> => {
            return { ok: false, message: 'not mocked' };
        }),
        listAnimeLibrary: vi.fn(async (): Promise<LibraryAnime[]> => {
            return [];
        }),
        getAnimeLibraryEntry: vi.fn(async (): Promise<LibraryAnime | null> => {
            return null;
        }),
        listAnimeHistory: vi.fn(async (): Promise<AnimeHistoryEntry[]> => {
            return [];
        }),
        recordAnimeHistory: vi.fn(async () => {
            return undefined;
        }),
        removeAnimeHistory: vi.fn(async () => {
            return undefined;
        }),
        clearAnimeHistory: vi.fn(async () => {
            return undefined;
        }),
        listAnimeJobs: vi.fn(async (): Promise<AnimeJob[]> => {
            return [];
        }),
        cancelAnimeJob: vi.fn(async () => {
            return undefined;
        }),
        pauseAnimeJob: vi.fn(async () => {
            return undefined;
        }),
        resumeAnimeJob: vi.fn(async () => {
            return undefined;
        }),
        retryAnimeJob: vi.fn(async () => {
            return undefined;
        }),
        stopAnimeAutoRetry: vi.fn(async () => {
            return undefined;
        }),
        redownloadAnimeEpisode: vi.fn(async () => {
            return undefined;
        }),
        redownloadAnimeEpisodes: vi.fn(async () => {
            return undefined;
        }),
        clearFinishedAnimeJobs: vi.fn(async () => {
            return undefined;
        }),
        pauseAllAnimeJobs: vi.fn(async () => {
            return undefined;
        }),
        resumeAllAnimeJobs: vi.fn(async () => {
            return undefined;
        }),
        animeQueueHeld: vi.fn(async () => {
            return false;
        }),
        pauseAnimes: vi.fn(async () => {
            return undefined;
        }),
        resumeAnimes: vi.fn(async () => {
            return undefined;
        }),
        cancelAnimes: vi.fn(async () => {
            return undefined;
        }),
        removeAnimeEpisode: vi.fn(async () => {
            return undefined;
        }),
        removeAnime: vi.fn(async () => {
            return undefined;
        }),
        openAnimeFolder: vi.fn(async () => {
            return undefined;
        }),
        openAnimeSeriesFolder: vi.fn(async () => {
            return undefined;
        }),
        addAnimeToLibrary: vi.fn(async (): Promise<AnimeAddResponse> => {
            return { ok: false, reason: 'invalid' };
        }),
        downloadMissingAnime: vi.fn(async () => {
            return undefined;
        }),
        renameAnimeSeries: vi.fn(async (): Promise<AnimeRenameSeriesResponse> => {
            return { ok: true };
        }),
        setAnimeSeries: vi.fn(async (): Promise<AnimeSeriesResponse> => {
            return { ok: true };
        }),
        importAnimeLibrary: vi.fn(async (): Promise<AnimeImportResponse> => {
            return { ok: false, reason: 'cancelled' };
        }),
        repairAnimeEpisodes: vi.fn(async (): Promise<AnimeRepairResponse> => {
            return { ok: true, repaired: 0, failed: 0, skipped: 0 };
        }),
        checkAnimeAudio: vi.fn(async (): Promise<AnimeAudioCheckResponse> => {
            return { ok: true, checked: 0, withoutAudio: 0, unreadable: 0, unreadableIds: [], missing: 0 };
        }),
        migrateAnimeFolder: vi.fn(async (): Promise<AnimeMigrationResponse> => {
            return { ok: false, reason: 'cancelled' };
        }),
        saveAnimeProgress: vi.fn(async () => {
            return undefined;
        }),
        listAnimeSubtitles: vi.fn(async (): Promise<AnimeSubtitleTrack[]> => {
            return [];
        }),
        checkAnimeSubtitles: vi.fn(async (): Promise<AnimeSubtitleCheckResponse> => {
            return { ok: true, added: [], tracks: [] };
        }),
        importAnimeSubtitle: vi.fn(async (): Promise<AnimeSubtitleImportResponse> => {
            return { ok: false, reason: 'cancelled' };
        }),
        deleteAnimeSubtitle: vi.fn(async (): Promise<AnimeSubtitleDeleteResponse> => {
            return { ok: true, tracks: [] };
        }),
        translateAnimeSubtitle: vi.fn(async (): Promise<SubtitleTranslateResponse> => {
            return { ok: false, reason: 'missing' };
        }),
        estimateAnimeSubtitleTranslation: vi.fn(async (): Promise<SubtitleEstimateResponse> => {
            return { ok: false, reason: 'missing' };
        }),
        translateAnimeSubtitles: vi.fn(async (): Promise<number> => {
            return 0;
        }),
        listTranslatableEpisodes: vi.fn(async (episodeIds: number[]): Promise<SubtitleTranslatableResponse> => {
            return { language: 'German', episodeIds: [...episodeIds] };
        }),
        cancelAnimeSubtitleTranslation: vi.fn(async () => {
            return undefined;
        }),
        generateAnimeSubtitle: vi.fn(async (): Promise<SubtitleGenerateResponse> => {
            return { ok: false, reason: 'missing' };
        }),
        estimateAnimeSubtitleGeneration: vi.fn(async (): Promise<SubtitleGenerateEstimateResponse> => {
            return { ok: false, reason: 'missing' };
        }),
        cancelAnimeSubtitleGeneration: vi.fn(async () => {
            return undefined;
        }),
        generateAnimeSubtitles: vi.fn(async (): Promise<SubtitleGenerateManyResponse> => {
            return { ok: true, count: 0 };
        }),
        listGeneratableEpisodes: vi.fn(async (): Promise<number[]> => {
            return [];
        }),
        checkSubtitleGenerationSetup: vi.fn(async (): Promise<SubtitleGenerateSetupResponse> => {
            return { ok: true };
        }),
        resumeAnimeSubtitleGeneration: vi.fn(async () => {
            return undefined;
        }),
        retryAnimeSubtitleGeneration: vi.fn(async (): Promise<SubtitleGenerateResponse> => {
            return { ok: false, reason: 'missing' };
        }),
        dismissAnimeSubtitleGeneration: vi.fn(async () => {
            return undefined;
        }),
        listSubtitleJobs: vi.fn(async (): Promise<SubtitleJobs> => {
            return { translations: [], generations: [] };
        }),
        getLlmStatus: vi.fn(async (): Promise<LlmStatus> => {
            return { canStore: true, providers: [] };
        }),
        setLlmToken: vi.fn(async (): Promise<boolean> => {
            return true;
        }),
        clearLlmToken: vi.fn(async () => {
            return undefined;
        }),
        openAnimeStream: vi.fn(async (): Promise<{ ok: true; stream: { sessionId: string; url: string; subtitleUrl: string | null } }> => {
            return { ok: true, stream: { sessionId: 's1', url: 'pullwave-stream://p/s1/abc', subtitleUrl: null } };
        }),
        closeAnimeStream: vi.fn(async () => {
            return undefined;
        }),
        findAnimeCover: vi.fn(async (): Promise<string | null> => {
            return null;
        }),
        listAnimeSchedule: vi.fn(async (): Promise<AnimeScheduleResponse> => {
            return { ok: true, entries: [] };
        }),
        listAnimeUpdates: vi.fn(async (): Promise<AnimeUpdateEntry[]> => {
            return [];
        }),
        clearAnimeUpdates: vi.fn(async (): Promise<void> => {
            return undefined;
        }),
        checkNewAnimeEpisodes: vi.fn(async (): Promise<AnimeCheckResponse> => {
            return { ok: true, count: 0, titles: [], failed: 0, skipped: 0 };
        }),
        setAnimeAiring: vi.fn(async (): Promise<void> => {
            return undefined;
        }),
        getAnimeCheckState: vi.fn(async (): Promise<AnimeCheckState> => {
            return { running: false, origin: null, done: 0, total: 0, current: null };
        }),
        onAnimeNewEpisodes: vi.fn((listener: (news: AnimeNewEpisodes) => void) => {
            return subscribe(animeNewEpisodesListeners, listener);
        }),
        onAnimeAutoTranslateOff: vi.fn((listener: (reason: AutoTranslateOffReason) => void) => {
            return subscribe(animeAutoTranslateOffListeners, listener);
        }),
        onAnimeCheckState: vi.fn((listener: (state: AnimeCheckState) => void) => {
            return subscribe(animeCheckStateListeners, listener);
        }),
        onAnimeJobUpdate: vi.fn((listener: (job: AnimeJob) => void) => {
            return subscribe(animeJobListeners, listener);
        }),
        onAnimeJobsUpdate: vi.fn((listener: (jobs: AnimeJob[]) => void) => {
            return subscribe(animeJobsListeners, listener);
        }),
        onAnimeQueueHeld: vi.fn((listener: (held: boolean) => void) => {
            return subscribe(animeQueueHeldListeners, listener);
        }),
        onAnimeLibraryChanged: vi.fn((listener: () => void) => {
            return subscribe(animeLibraryListeners, listener);
        }),
        onAnimeLibraryEntryChanged: vi.fn((listener: (animeId: number) => void) => {
            return subscribe(animeLibraryEntryListeners, listener);
        }),
        onAnimeMigrationProgress: vi.fn((listener: (progress: AnimeMigrationProgress) => void) => {
            return subscribe(animeMigrationListeners, listener);
        }),
        onSubtitleTranslationUpdate: vi.fn((listener: (job: SubtitleTranslationJob) => void) => {
            return subscribe(subtitleTranslationListeners, listener);
        }),
        onSubtitleGenerationUpdate: vi.fn((listener: (job: SubtitleGenerationJob) => void) => {
            return subscribe(subtitleGenerationListeners, listener);
        }),
        onAnimeCoverUpdate: vi.fn((listener: (update: AnimeCoverUpdate) => void) => {
            return subscribe(animeCoverListeners, listener);
        }),
        onJobUpdate: vi.fn((listener: (job: DownloadJob) => void) => {
            return subscribe(jobListeners, listener);
        }),
        onJobRemoved: vi.fn((listener: (id: string) => void) => {
            return subscribe(removedListeners, listener);
        }),
        onAppUpdateState: vi.fn((listener: (state: AppUpdateState) => void) => {
            return subscribe(appUpdateListeners, listener);
        }),
        onHistoryChanged: vi.fn((listener: () => void) => {
            return subscribe(historyListeners, listener);
        })
    };

    return {
        api,
        unsubscribers,
        emitCutProgress: (run) => {
            cutListeners.forEach((listener) => {
                listener(run);
            });
        },
        emitConvertProgress: (run) => {
            convertListeners.forEach((listener) => {
                listener(run);
            });
        },
        emitMergeProgress: (run) => {
            mergeListeners.forEach((listener) => {
                listener(run);
            });
        },
        emitLogLines: (source, lines) => {
            logListeners
                .filter((entry) => {
                    return entry.source === source;
                })
                .forEach((entry) => {
                    entry.listener(lines);
                });
        },
        emitProgramTool: (state) => {
            programToolListeners.forEach((listener) => {
                listener(state);
            });
        },
        emitProgramUpdate: (state) => {
            programUpdateListeners.forEach((listener) => {
                listener(state);
            });
        },
        emitMangaTool: (state) => {
            mangaToolListeners.forEach((listener) => {
                listener(state);
            });
        },
        emitMangaServer: (status) => {
            mangaServerListeners.forEach((listener) => {
                listener(status);
            });
        },
        emitMangaCloudflare: (active) => {
            mangaCloudflareListeners.forEach((listener) => {
                listener(active);
            });
        },
        emitMangaTranslationJob: (job) => {
            mangaTranslationJobListeners.forEach((listener) => {
                listener(job);
            });
        },
        emitMangaTranslation: (translation) => {
            mangaTranslationListeners.forEach((listener) => {
                listener(translation);
            });
        },
        emitMangaTranslationsChanged: () => {
            mangaTranslationsChangedListeners.forEach((listener) => {
                listener();
            });
        },
        emitMangaQueueHeld: (held) => {
            mangaQueueHeldListeners.forEach((listener) => {
                listener(held);
            });
        },
        emitMangaJob: (job) => {
            mangaJobListeners.forEach((listener) => {
                listener(job);
            });
        },
        emitMangaJobs: (jobs) => {
            mangaJobsListeners.forEach((listener) => {
                listener(jobs);
            });
        },
        emitMangaLibraryEntryChanged: (mangaId: number) => {
            mangaLibraryEntryListeners.forEach((listener) => {
                listener(mangaId);
            });
        },
        emitMangaLibraryChanged: () => {
            mangaLibraryListeners.forEach((listener) => {
                listener();
            });
        },
        emitMangaMigration: (progress) => {
            mangaMigrationListeners.forEach((listener) => {
                listener(progress);
            });
        },
        emitMangaNewChapters: (news) => {
            mangaNewChaptersListeners.forEach((listener) => {
                listener(news);
            });
        },
        emitMangaCheckState: (state) => {
            mangaCheckStateListeners.forEach((listener) => {
                listener(state);
            });
        },
        emitJobUpdate: (job) => {
            jobListeners.forEach((listener) => {
                listener(job);
            });
        },
        emitJobRemoved: (id) => {
            removedListeners.forEach((listener) => {
                listener(id);
            });
        },
        emitAnimeJob: (job) => {
            animeJobListeners.forEach((listener) => {
                listener(job);
            });
        },
        emitAnimeJobs: (jobs) => {
            animeJobsListeners.forEach((listener) => {
                listener(jobs);
            });
        },
        emitAnimeQueueHeld: (held) => {
            animeQueueHeldListeners.forEach((listener) => {
                listener(held);
            });
        },
        emitAnimeMigrationProgress: (progress) => {
            animeMigrationListeners.forEach((listener) => {
                listener(progress);
            });
        },
        emitSubtitleGeneration: (job) => {
            subtitleGenerationListeners.forEach((listener) => {
                listener(job);
            });
        },
        emitSubtitleTranslation: (job) => {
            subtitleTranslationListeners.forEach((listener) => {
                listener(job);
            });
        },
        emitAnimeAutoTranslateOff: (reason) => {
            animeAutoTranslateOffListeners.forEach((listener) => {
                listener(reason);
            });
        },
        emitAnimeNewEpisodes: (news) => {
            animeNewEpisodesListeners.forEach((listener) => {
                listener(news);
            });
        },
        emitAnimeCheckState: (state) => {
            animeCheckStateListeners.forEach((listener) => {
                listener(state);
            });
        },
        emitAnimeCover: (update) => {
            animeCoverListeners.forEach((listener) => {
                listener(update);
            });
        },
        emitAnimeLibraryEntryChanged: (animeId: number) => {
            animeLibraryEntryListeners.forEach((listener) => {
                listener(animeId);
            });
        },
        emitAnimeLibraryChanged: () => {
            animeLibraryListeners.forEach((listener) => {
                listener();
            });
        },
        emitAppUpdateState: (state) => {
            appUpdateListeners.forEach((listener) => {
                listener(state);
            });
        },
        emitHistoryChanged: () => {
            historyListeners.forEach((listener) => {
                listener();
            });
        },
        emitStorageMoveProgress: (progress) => {
            storageMoveListeners.forEach((listener) => {
                listener(progress);
            });
        },
        emitStorageMigrateProgress: (progress) => {
            storageMigrateListeners.forEach((listener) => {
                listener(progress);
            });
        },
        emitStorageFull: (event) => {
            storageFullListeners.forEach((listener) => {
                listener(event);
            });
        },
        emitStorageChanged: (section?: StorageSection) => {
            storageChangedListeners.forEach((listener) => {
                listener(section);
            });
        }
    };
}

export function installMockApi(): MockApiHandle {
    const handle = createMockApi();
    Object.defineProperty(window, 'api', { value: handle.api, configurable: true, writable: true });
    return handle;
}

export function makeJob(overrides: Partial<DownloadJob> = {}): DownloadJob {
    return {
        id: 'job-1',
        url: 'https://example.com/v',
        status: 'running',
        title: 'Some Video',
        percent: 42.5,
        speed: '1.5MiB/s',
        eta: '00:10',
        filePath: null,
        error: null,
        createdAt: 1,
        live: false,
        elapsedSeconds: 0,
        downloadedBytes: 0,
        hasPartial: false,
        customized: false,
        waitingForLive: false,
        endCheck: null,
        merging: false,
        saving: false,
        postProcess: null,
        postProcessSteps: [],
        thumbnail: null,
        parts: null,
        ...overrides
    };
}
