const EPISODE_PATTERN = /^\d+(\.\d+)?$/;
const QUERY_FORBIDDEN = /[^\p{L}\p{N} '.:!,-]/gu;

export const ANIME_QUALITY = 'best';

export interface AniDownloadRequest {
    query: string;
    index: number;
    episode: string;
    sourceId?: string;
    skipServers?: readonly string[];
}

export function sanitizeQuery(query: string): string {
    return query
        .replace(QUERY_FORBIDDEN, ' ')
        .split(/\s+/)
        .map((word) => {
            return word.replace(/^-+/, '');
        })
        .filter((word) => {
            return word.length > 0;
        })
        .join(' ');
}

export function isValidEpisode(episode: string): boolean {
    return EPISODE_PATTERN.test(episode);
}

export function isValidIndex(index: number): boolean {
    return Number.isInteger(index) && index >= 1;
}

export function buildSearchArgs(query: string): string[] {
    return [sanitizeQuery(query)];
}

export function buildEpisodesArgs(query: string, index: number): string[] {
    return ['-S', String(index), sanitizeQuery(query)];
}

export function buildDownloadArgs(request: AniDownloadRequest): string[] {
    return ['-d', '-S', String(request.index), '-e', request.episode, '-q', ANIME_QUALITY, sanitizeQuery(request.query)];
}

export function validateDownloadRequest(request: AniDownloadRequest): string | null {
    if (sanitizeQuery(request.query).length === 0) {
        return 'The anime name is empty.';
    }
    if (!isValidIndex(request.index)) {
        return `Invalid result position: ${request.index}`;
    }
    if (!isValidEpisode(request.episode)) {
        return `Invalid episode: ${request.episode}`;
    }
    return null;
}
