import type { ErrorDetails } from '@shared/errorDetails';
import type { AniDownloadProgress, AniError, AniErrorCode, AniPartStart, AnimeSearchResult } from '@shared/anime';
import type { DownloadPartKind } from '@shared/types';
import { OTHER_TITLE_MARKER, SOURCE_ID_MARKER } from './aniMenuIds';
import { SERVER_MARKER } from './aniServerChoice';
import { SEARCH_MORE_MARKER } from './aniSearchPages';
import { describeError } from './errorDetails';

export const MENU_PREFIX = 'PULLWAVE_MENU';
export const ANIME_PROMPT = 'Select anime:';
export const EPISODE_PROMPT = 'Select episode:';

const RAW_LIMIT = 4000;
const USELESS_ADVICE = / Try installing curl-impersonate/g;
const ANSI_PATTERN = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*[A-Za-z]`, 'g');
const PROGRESS_PATTERN = /^\[download\]\s+(\d+(?:\.\d+)?)%\s+of\s+~?\s*(\d+(?:\.\d+)?)([KMGT]?i?B)(?:\s+in\s+\S+)?(?:\s+at\s+(\S+(?:\s\S+)?\/s))?(?:\s+ETA\s+(\S+))?/;
const DESTINATION_PATTERN = /^\[download\] Destination: (.+)$/;
const UNITS: Record<string, number> = {
    B: 1,
    KiB: 1024,
    MiB: 1024 ** 2,
    GiB: 1024 ** 3,
    TiB: 1024 ** 4
};

interface ErrorRule {
    code: AniErrorCode;
    patterns: RegExp[];
}

const ERROR_RULES: ErrorRule[] = [
    { code: 'TOO_MANY_REQUESTS', patterns: [/too many requests \(http 429\)/i, /request failed: http 429/i] },
    { code: 'NOT_MATCHED', patterns: [/the anime is not in the list/i] },
    { code: 'NO_SERVERS', patterns: [/no server left/i] },
    { code: 'NO_RESULTS', patterns: [/no results found/i] },
    { code: 'BLOCKED', patterns: [/blocked by cloudflare/i] },
    { code: 'EPISODE_NOT_RELEASED', patterns: [/episode not released/i] },
    { code: 'NO_SOURCES', patterns: [/no sources found/i, /no valid sources/i] },
    { code: 'INVALID_SELECTION', patterns: [/invalid (anime|episode) selection/i, /invalid episode/i, /invalid range/i, /out of range/i] },
    { code: 'BINARY_MISSING', patterns: [/program \S+ not found/i, /neither yt-dlp nor ffmpeg found/i, /no player found/i] },
    {
        code: 'NETWORK',
        patterns: [/connection error/i, /request failed: http/i, /curl exit/i, /could not resolve/i, /timed out/i, /network is unreachable/i, /http error 5\d\d/i]
    }
];

export function stripAnsi(text: string): string {
    return text.replace(ANSI_PATTERN, '').replace(/\r/g, '');
}

function truncateRaw(text: string): string {
    const trimmed = text.trim();
    return trimmed.length > RAW_LIMIT ? trimmed.slice(-RAW_LIMIT) : trimmed;
}

export function mapAniError(output: string, exitCode: number | null, known: Partial<ErrorDetails> = {}): AniError {
    const raw = truncateRaw(stripAnsi(output).replace(USELESS_ADVICE, ''));
    const details: ErrorDetails = { occurredAt: Date.now(), ...(exitCode === null ? {} : { exitCode }), ...known };
    const matchedRule = ERROR_RULES.find((rule) => {
        return rule.patterns.some((pattern) => {
            return pattern.test(raw);
        });
    });
    if (matchedRule) {
        return { code: matchedRule.code, raw, details };
    }
    return { code: 'UNKNOWN', raw: raw.length > 0 ? raw : `ani-cli exited with code ${exitCode ?? 'unknown'}`, details };
}

export function mapAniSpawnError(error: NodeJS.ErrnoException, known: Partial<ErrorDetails> = {}): AniError {
    return { code: error.code === 'ENOENT' ? 'BINARY_MISSING' : 'UNKNOWN', raw: error.message, details: describeError(error, known) };
}

export function isSearchMoreLine(line: string): boolean {
    return stripAnsi(line).trim() === SEARCH_MORE_MARKER;
}

export function parseMenuLine(line: string): { prompt: string; choice: string } | null {
    const [prefix, prompt, ...rest] = line.split('\t');
    if (prefix !== MENU_PREFIX || prompt === undefined || rest.length === 0) {
        return null;
    }
    return { prompt: prompt.trim(), choice: rest.join('\t') };
}

export function parseAnimeChoice(choice: string): AnimeSearchResult | null {
    const match = /^(\d+) (.+)$/.exec(choice.trim());
    if (!match) {
        return null;
    }
    const rest = (match[2] ?? '').trim();
    const marked = new RegExp(`^${SOURCE_ID_MARKER}(\\S+) (.+)$`).exec(rest);
    if (marked) {
        const [title = '', otherTitle] = (marked[2] as string).split(OTHER_TITLE_MARKER);
        return { index: Number(match[1]), title: title.trim(), sourceId: marked[1] as string, ...(otherTitle === undefined ? {} : { otherTitle }) };
    }
    return { index: Number(match[1]), title: rest };
}

export function parseProgressLine(line: string): AniDownloadProgress | null {
    const match = PROGRESS_PATTERN.exec(stripAnsi(line).trim());
    if (!match) {
        return null;
    }
    const unit = UNITS[match[3] ?? ''];
    const size = Number(match[2]);
    return {
        percent: Number(match[1]),
        totalBytes: unit === undefined ? null : Math.round(size * unit),
        speed: match[4] ?? null,
        eta: match[5] ?? null
    };
}

export const PART_MARKER = 'PULLWAVE_PART';
const PART_KINDS: readonly DownloadPartKind[] = ['video', 'audio', 'other'];

function toPartKind(value: string): DownloadPartKind | null {
    return PART_KINDS.find((kind) => {
        return kind === value;
    }) ?? null;
}

export function parsePartLine(line: string): AniPartStart | null {
    const [marker, indexText = '', kindsText = '', ...rest] = stripAnsi(line).trim().split('\t');
    if (marker !== PART_MARKER || rest.length > 0 || !/^\d+$/.test(indexText)) {
        return null;
    }
    const kinds = kindsText.split(',').map(toPartKind);
    const index = Number(indexText);
    if (kinds.length < 2 || index >= kinds.length || kinds.includes(null)) {
        return null;
    }
    return {
        kinds: kinds.filter((kind): kind is DownloadPartKind => {
            return kind !== null;
        }),
        index
    };
}

export const JOIN_MARKER = 'PULLWAVE_JOIN';

export function isJoinLine(line: string): boolean {
    return stripAnsi(line).trim() === JOIN_MARKER;
}

export const DOWNLOAD_FAILED_MARKER = 'PULLWAVE_DOWNLOAD_FAILED';

export function parseServerLine(line: string): string | null {
    const [marker, server] = line.split('\t');
    return marker === SERVER_MARKER && server !== undefined && server.length > 0 ? server : null;
}

export function isDownloadFailedLine(line: string): boolean {
    return stripAnsi(line).trim() === DOWNLOAD_FAILED_MARKER;
}

export function parseDestinationLine(line: string): string | null {
    const match = DESTINATION_PATTERN.exec(stripAnsi(line).trim());
    return match?.[1] ?? null;
}
