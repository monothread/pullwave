import { MAX_SEARCH_RESULTS, type AniCliInfo, type AniRunResult, type AnimeSearchListing, type AnimeSearchResult } from '@shared/anime';
import type { ResolvedBinary } from './binaryResolver';
import type { AniClearance, SiteClearance } from './aniClearance';
import { runPastCloudflare } from './aniClearedRun';
import { AniCliLocator, type AniEnvOptions, type AniTools } from './aniCliLocator';
import {
    buildDownloadArgs,
    buildEpisodesArgs,
    buildSearchArgs,
    sanitizeQuery,
    validateDownloadRequest,
    type AniDownloadRequest
} from './aniArgsBuilder';
import { buildStreamArgs, parseStreamOutput, parseSubtitleList, type ResolvedStream, type ResolvedSubtitles } from './aniStream';
import { tellResultsApart } from '@shared/animeSource';
import { ANIME_PROMPT, EPISODE_PROMPT, mapAniError, parseAnimeChoice } from './aniOutputParser';
import { runInWiderSearch } from './aniWiderRun';
import { asDownloadResult, runAniCli, type AniRunHandle, type AniRunOptions, type AniRunOutcome, type MenuChoice } from './aniCliRunner';

export interface AniServiceDependencies {
    locator: AniCliLocator;
    customScriptPath: () => string;
    tools: () => AniTools;
    subtitleLabels?: () => readonly string[];
    clearance?: Pick<AniClearance, 'current' | 'renew'>;
    run?: (options: AniRunOptions) => AniRunHandle;
}

export interface AniDownloadOptions extends AniDownloadRequest {
    downloadDir: string;
    onProgress?: AniRunOptions['onProgress'];
    onPart?: AniRunOptions['onPart'];
    onJoin?: AniRunOptions['onJoin'];
    onDestination?: AniRunOptions['onDestination'];
    onServer?: AniRunOptions['onServer'];
}

export type AniStreamOptions = AniDownloadRequest;

export interface AniDownloadHandle {
    result: Promise<AniRunResult<{ filePath: string | null }>>;
    cancel: () => void;
}

type AniRunScope = Pick<AniEnvOptions, 'player' | 'searchMin' | 'skipServers' | 'sourceId'>;

function doNothing(): void {
    return undefined;
}

const SINGLE_EPISODE = '1';
const FIRST_RESULT = 1;
const MISSING_SCRIPT = 'ani-cli is not installed.';

function choicesFor(outcome: AniRunOutcome, prompt: string): string[] {
    return outcome.menuChoices
        .filter((entry: MenuChoice) => {
            return entry.prompt === prompt;
        })
        .map((entry) => {
            return entry.choice;
        });
}

function listingOf(results: AnimeSearchResult[], moreResults: boolean): AnimeSearchListing {
    const limited = results.length > MAX_SEARCH_RESULTS || (results.length === MAX_SEARCH_RESULTS && moreResults);
    return { results: results.slice(0, MAX_SEARCH_RESULTS), hasNextPage: moreResults && !limited, limited };
}

function failure<T>(raw: string): AniRunResult<T> {
    return { status: 'error', error: { code: 'UNKNOWN', raw } };
}

async function resultUntil(handle: AniRunHandle, signal: AbortSignal | undefined): Promise<AniRunResult<AniRunOutcome>> {
    if (signal?.aborted === true) {
        handle.cancel();
    }
    signal?.addEventListener('abort', handle.cancel, { once: true });
    try {
        return await handle.result;
    } finally {
        signal?.removeEventListener('abort', handle.cancel);
    }
}

export class AniCliService {
    private readonly run: (options: AniRunOptions) => AniRunHandle;

    constructor(private readonly deps: AniServiceDependencies) {
        this.run = deps.run ?? runAniCli;
    }

    info(): AniCliInfo {
        return this.deps.locator.info(this.deps.customScriptPath());
    }

    isAvailable(): boolean {
        return this.deps.locator.isReady(this.deps.customScriptPath());
    }

    private start(args: string[], downloadDir: string, extra: Partial<AniRunOptions> = {}, scope: AniRunScope = {}): AniRunHandle | null {
        const script: ResolvedBinary | null = this.deps.locator.script(this.deps.customScriptPath());
        if (script === null) {
            return null;
        }
        const tools = this.deps.tools();
        this.deps.locator.prepareTools(tools);
        const command = this.deps.locator.command(this.deps.locator.withPatches(script));
        const launch = (clearance: SiteClearance | null, searchMin: number | undefined): AniRunHandle => {
            return this.run({
                binary: command.binary,
                args: [...command.args, ...args],
                env: this.deps.locator.env({ downloadDir, subtitleLabels: this.deps.subtitleLabels?.() ?? [], tools, clearance, ...scope, searchMin }),
                ...extra
            });
        };
        const site = this.deps.locator.provider;
        const { clearance } = this.deps;
        const launchCleared = (searchMin: number | undefined): AniRunHandle => {
            if (clearance === undefined || site === null) {
                return launch(null, searchMin);
            }
            let used: SiteClearance | null = null;
            return runPastCloudflare({
                launch: () => {
                    used = clearance.current(site);
                    return launch(used, searchMin);
                },
                renew: () => {
                    return clearance.renew(site, used);
                }
            });
        };
        if (scope.sourceId === undefined) {
            return launchCleared(scope.searchMin);
        }
        return runInWiderSearch(
            () => {
                return launchCleared(scope.searchMin);
            },
            () => {
                return launchCleared(MAX_SEARCH_RESULTS);
            }
        );
    }

    get provider(): string | null {
        return this.deps.locator.provider;
    }

    async search(query: string, atLeast = FIRST_RESULT, signal?: AbortSignal): Promise<AniRunResult<AnimeSearchResult[]>> {
        const listing = await this.searchListing(query, atLeast, signal);
        return listing.status === 'done' ? { status: 'done', value: listing.value.results } : listing;
    }

    async searchListing(query: string, atLeast = FIRST_RESULT, signal?: AbortSignal): Promise<AniRunResult<AnimeSearchListing>> {
        if (sanitizeQuery(query).length === 0) {
            return failure('The search is empty.');
        }
        const handle = this.start(buildSearchArgs(query), '.', { expectMenuExit: true }, { searchMin: Math.min(Math.max(FIRST_RESULT, Math.floor(atLeast)), MAX_SEARCH_RESULTS) });
        if (handle === null) {
            return failure(MISSING_SCRIPT);
        }
        const outcome = await resultUntil(handle, signal);
        if (outcome.status !== 'done') {
            return outcome;
        }
        const results = choicesFor(outcome.value, ANIME_PROMPT)
            .map(parseAnimeChoice)
            .filter((entry): entry is AnimeSearchResult => {
                return entry !== null;
            });
        if (results.length > 0) {
            return { status: 'done', value: listingOf(tellResultsApart(results), outcome.value.moreResults) };
        }
        if (choicesFor(outcome.value, EPISODE_PROMPT).length > 0 || outcome.value.exitCode === 0) {
            return { status: 'done', value: { results: [{ index: 1, title: sanitizeQuery(query), unconfirmed: true }], hasNextPage: false, limited: false } };
        }
        return { status: 'error', error: mapAniError(outcome.value.output, outcome.value.exitCode, { operation: 'Searching for the anime with ani-cli' }) };
    }

    async episodes(query: string, index: number, sourceId?: string): Promise<AniRunResult<string[]>> {
        const handle = this.start(buildEpisodesArgs(query, index), '.', { expectMenuExit: true }, { searchMin: index, sourceId });
        if (handle === null) {
            return failure(MISSING_SCRIPT);
        }
        const outcome = await handle.result;
        if (outcome.status !== 'done') {
            return outcome;
        }
        const episodes = choicesFor(outcome.value, EPISODE_PROMPT);
        if (episodes.length > 0) {
            return { status: 'done', value: episodes };
        }
        if (outcome.value.exitCode === 0) {
            return this.singleEpisode(query, index, sourceId);
        }
        return { status: 'error', error: mapAniError(outcome.value.output, outcome.value.exitCode, { operation: 'Listing the episodes of an anime with ani-cli' }) };
    }

    private async singleEpisode(query: string, index: number, sourceId: string | undefined): Promise<AniRunResult<string[]>> {
        const handle = this.start([...buildEpisodesArgs(query, index).slice(0, 2), '-e', SINGLE_EPISODE, sanitizeQuery(query)], '.', {}, { searchMin: index, sourceId });
        if (handle === null) {
            return failure(MISSING_SCRIPT);
        }
        const outcome = await handle.result;
        if (outcome.status !== 'done') {
            return outcome;
        }
        if (outcome.value.exitCode === 0) {
            return { status: 'done', value: [SINGLE_EPISODE] };
        }
        return { status: 'error', error: mapAniError(outcome.value.output, outcome.value.exitCode, { operation: 'Listing the episodes of an anime with ani-cli' }) };
    }

    private async askAboutEpisode<T>(request: AniStreamOptions, parse: (output: string, server: string | null) => T | null): Promise<AniRunResult<T>> {
        const invalid = validateDownloadRequest(request);
        if (invalid !== null) {
            return failure(invalid);
        }
        const handle = this.start(buildStreamArgs(request.query, request.index, request.episode), '.', {}, { player: 'debug', searchMin: request.index, skipServers: request.skipServers, sourceId: request.sourceId });
        if (handle === null) {
            return failure(MISSING_SCRIPT);
        }
        const outcome = await handle.result;
        if (outcome.status !== 'done') {
            return outcome;
        }
        const answer = outcome.value.exitCode === 0 ? parse(outcome.value.output, outcome.value.server) : null;
        if (answer === null) {
            return { status: 'error', error: mapAniError(outcome.value.output, outcome.value.exitCode, { operation: 'Asking ani-cli for the stream of an episode' }) };
        }
        return { status: 'done', value: answer };
    }

    async resolveStream(request: AniStreamOptions): Promise<AniRunResult<ResolvedStream>> {
        return this.askAboutEpisode(request, (output, server) => {
            const stream = parseStreamOutput(output);
            return stream === null || server === null ? stream : { ...stream, server };
        });
    }

    async resolveSubtitles(request: AniStreamOptions): Promise<AniRunResult<ResolvedSubtitles>> {
        return this.askAboutEpisode(request, (output) => {
            return parseStreamOutput(output) === null ? null : parseSubtitleList(output);
        });
    }

    download(options: AniDownloadOptions): AniDownloadHandle {
        const invalid = validateDownloadRequest(options);
        if (invalid !== null) {
            return { result: Promise.resolve(failure(invalid)), cancel: doNothing };
        }
        const handle = this.start(
            buildDownloadArgs(options),
            options.downloadDir,
            {
                onProgress: options.onProgress,
                onPart: options.onPart,
                onJoin: options.onJoin,
                onDestination: options.onDestination,
                onServer: options.onServer
            },
            { searchMin: options.index, skipServers: options.skipServers, sourceId: options.sourceId }
        );
        if (handle === null) {
            return { result: Promise.resolve(failure(MISSING_SCRIPT)), cancel: doNothing };
        }
        const result = handle.result.then((outcome): AniRunResult<{ filePath: string | null }> => {
            if (outcome.status !== 'done') {
                return outcome;
            }
            const checked = asDownloadResult(outcome.value);
            if (checked.status !== 'done') {
                return checked;
            }
            return { status: 'done', value: { filePath: checked.value.destination } };
        });
        return { result, cancel: handle.cancel };
    }
}
