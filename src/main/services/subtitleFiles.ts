import { isUtf8 } from 'node:buffer';
import { lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { basename, dirname, extname, join, posix, win32 } from 'node:path';
import { MAX_SUBTITLE_BYTES, type AnimeSubtitleDeleteResponse, type AnimeSubtitleImportResponse, type AnimeSubtitleTrack } from '@shared/anime';
import { writeFileAtomicSync } from './storage/atomicWrite';
import { decodeSubtitle } from './subtitleText';

export const SOURCE_SUBTITLE_PREFIX = 'subtitle-';
export const IMPORTED_SUBTITLE_PREFIX = 'import-';
export const GENERATED_SUBTITLE_PREFIX = 'generated-';
export const TRANSLATED_SUBTITLE_PREFIX = 'translated-';
export const DEFAULT_SUBTITLE_LABEL = 'Default';
const MAX_LABEL_LENGTH = 60;
const SUBTITLE_EXTENSIONS = ['.vtt', '.srt'];
const SRT_TIMING = /\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}\s*-->\s*\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}/;
const SRT_STAMP = /(\d{1,2}):(\d{2}:\d{2})[,.](\d{1,3})/g;
const ASS_HEADER = /^[ \t]*\[(?:Script Info|Events)\][ \t]*$/im;
const ASS_TIME = /^(\d+):(\d{2}):(\d{2})[.:](\d{2,3})$/;
const ASS_DRAWING = /\\p[1-9]/;
const UNSAFE_SOURCE_LABEL_CHARACTERS = /[^\p{L}\p{M}\p{N} ._()（）-]/gu;
const LISTED_SUBTITLE = /^(\d+)\t(.+)$/;
const NUMBERED_SUBTITLE = /\.subtitle-\d+\.vtt$/;
const UNSAFE_LABEL_CHARACTERS = /[^\p{L}\p{N} ._()-]/gu;

export interface SubtitleFileSystem {
    list: (directory: string) => string[];
    read: (path: string) => string | null;
    size: (path: string) => number | null;
    write: (path: string, content: string) => void;
    remove?: (path: string) => void;
    readBytes?: (path: string) => Uint8Array | null;
    rename?: (from: string, to: string) => void;
}

export const defaultSubtitleFileSystem: SubtitleFileSystem = {
    list: (directory) => {
        try {
            return readdirSync(directory);
        } catch {
            return [];
        }
    },
    read: (path) => {
        try {
            const stats = lstatSync(path);
            if (!stats.isFile() || stats.isSymbolicLink() || stats.size > MAX_SUBTITLE_BYTES) {
                return null;
            }
            return readFileSync(path, 'utf-8');
        } catch {
            return null;
        }
    },
    size: (path) => {
        try {
            const stats = lstatSync(path);
            return stats.isFile() && !stats.isSymbolicLink() ? stats.size : null;
        } catch {
            return null;
        }
    },
    write: (path, content) => {
        mkdirSync(dirname(path), { recursive: true });
        writeFileAtomicSync(path, content);
    },
    remove: (path) => {
        rmSync(path, { force: true });
    },
    readBytes: (path) => {
        try {
            const stats = lstatSync(path);
            if (!stats.isFile() || stats.isSymbolicLink() || stats.size > MAX_SUBTITLE_BYTES) {
                return null;
            }
            return readFileSync(path);
        } catch {
            return null;
        }
    },
    rename: (from, to) => {
        renameSync(from, to);
    }
};

export interface SubtitleFile {
    track: AnimeSubtitleTrack;
    path: string;
}

function pathFor(platform: NodeJS.Platform): typeof posix {
    return platform === 'win32' ? win32 : posix;
}

function baseNameOf(videoPath: string, platform: NodeJS.Platform = process.platform): string {
    const path = pathFor(platform);
    const name = path.basename(videoPath);
    const extension = path.extname(name);
    return extension.length > 0 ? name.slice(0, -extension.length) : name;
}

function trackOf(middle: string): AnimeSubtitleTrack | null {
    if (middle.startsWith(SOURCE_SUBTITLE_PREFIX) && middle.length > SOURCE_SUBTITLE_PREFIX.length) {
        return { id: middle, label: middle.slice(SOURCE_SUBTITLE_PREFIX.length), kind: 'source' };
    }
    if (middle.startsWith(IMPORTED_SUBTITLE_PREFIX) && middle.length > IMPORTED_SUBTITLE_PREFIX.length) {
        return { id: middle, label: middle.slice(IMPORTED_SUBTITLE_PREFIX.length), kind: 'imported' };
    }
    if (middle.startsWith(GENERATED_SUBTITLE_PREFIX) && middle.length > GENERATED_SUBTITLE_PREFIX.length) {
        return { id: middle, label: middle.slice(GENERATED_SUBTITLE_PREFIX.length), kind: 'generated' };
    }
    if (middle.startsWith(TRANSLATED_SUBTITLE_PREFIX) && middle.length > TRANSLATED_SUBTITLE_PREFIX.length) {
        return { id: middle, label: middle.slice(TRANSLATED_SUBTITLE_PREFIX.length), kind: 'translated' };
    }
    return null;
}

const KIND_ORDER = { default: 0, source: 1, imported: 2, generated: 3, translated: 4 } as const;

function isCaseInsensitive(platform: NodeJS.Platform): boolean {
    return platform === 'win32' || platform === 'darwin';
}

function fileNameKey(name: string, platform: NodeJS.Platform): string {
    return isCaseInsensitive(platform) ? name.toLowerCase() : name;
}

export function listSubtitleFiles(
    videoPath: string,
    files: SubtitleFileSystem = defaultSubtitleFileSystem,
    platform: NodeJS.Platform = process.platform
): SubtitleFile[] {
    const path = pathFor(platform);
    const directory = path.dirname(videoPath);
    const base = baseNameOf(videoPath, platform);
    const basePrefix = fileNameKey(`${base}.`, platform);
    const names = files.list(directory);
    const others: SubtitleFile[] = [];
    names.forEach((name) => {
        const nameKey = fileNameKey(name, platform);
        if (!nameKey.startsWith(basePrefix) || !nameKey.endsWith('.vtt')) {
            return;
        }
        const track = trackOf(name.slice(base.length + 1, -'.vtt'.length));
        if (track !== null) {
            others.push({ track, path: path.join(directory, name) });
        }
    });
    others.sort((first, second) => {
        return KIND_ORDER[first.track.kind] - KIND_ORDER[second.track.kind] || first.track.label.localeCompare(second.track.label);
    });
    const defaultName = `${base}.vtt`;
    const defaultKey = fileNameKey(defaultName, platform);
    const matchedDefault = names.find((name) => {
        return fileNameKey(name, platform) === defaultKey;
    });
    if (matchedDefault === undefined) {
        return others;
    }
    const defaultPath = path.join(directory, matchedDefault);
    const defaultText = files.read(defaultPath);
    const same = others.findIndex((other) => {
        return defaultText !== null && files.read(other.path) === defaultText;
    });
    const label = same === -1 ? DEFAULT_SUBTITLE_LABEL : (others[same] as SubtitleFile).track.label;
    const rest = others.filter((_other, index) => {
        return index !== same;
    });
    return [{ track: { id: '', label, kind: 'default' }, path: defaultPath }, ...rest];
}

export function listSubtitleTracks(videoPath: string, files: SubtitleFileSystem = defaultSubtitleFileSystem): AnimeSubtitleTrack[] {
    return listSubtitleFiles(videoPath, files).map((file) => {
        return file.track;
    });
}

export function resolveSubtitlePath(videoPath: string, trackId: string, files: SubtitleFileSystem = defaultSubtitleFileSystem): string | null {
    const found = listSubtitleFiles(videoPath, files).find((file) => {
        return file.track.id === trackId;
    });
    if (found) {
        return found.path;
    }
    return trackId === '' ? join(dirname(videoPath), `${baseNameOf(videoPath)}.vtt`) : null;
}

export function subtitleFilesOf(
    videoPath: string,
    files: SubtitleFileSystem = defaultSubtitleFileSystem,
    platform: NodeJS.Platform = process.platform
): string[] {
    const path = pathFor(platform);
    const directory = path.dirname(videoPath);
    const base = baseNameOf(videoPath, platform);
    const defaultKey = fileNameKey(`${base}.vtt`, platform);
    const basePrefix = fileNameKey(`${base}.`, platform);
    return files.list(directory).filter((name) => {
        const nameKey = fileNameKey(name, platform);
        return (
            nameKey === defaultKey ||
            (nameKey.startsWith(basePrefix) && nameKey.endsWith('.vtt') && trackOf(name.slice(base.length + 1, -'.vtt'.length)) !== null)
        );
    }).map((name) => {
        return path.join(directory, name);
    });
}

export function importedLabel(fileName: string): string {
    const extension = extname(fileName);
    const name = extension.length > 0 ? fileName.slice(0, -extension.length) : fileName;
    const cleaned = name.replace(UNSAFE_LABEL_CHARACTERS, '_').trim().slice(0, MAX_LABEL_LENGTH).replace(/^[. ]+|[. ]+$/g, '');
    return cleaned.length > 0 ? cleaned : 'subtitle';
}

export function sourceLabelOf(label: string): string {
    return label.normalize('NFC').replace(UNSAFE_SOURCE_LABEL_CHARACTERS, '_').slice(0, MAX_LABEL_LENGTH).replace(/ +$/, '');
}

export function sourceLabelKey(label: string): string {
    return sourceLabelOf(label).replace(/_+/g, '_').toLowerCase();
}

export function sourceSubtitlePath(videoPath: string, label: string): string {
    return join(dirname(videoPath), `${baseNameOf(videoPath)}.${SOURCE_SUBTITLE_PREFIX}${sourceLabelOf(label)}.vtt`);
}

export function importedSubtitlePath(videoPath: string, fileName: string): string {
    return join(dirname(videoPath), `${baseNameOf(videoPath)}.${IMPORTED_SUBTITLE_PREFIX}${importedLabel(fileName)}.vtt`);
}

export function generatedSubtitlePath(videoPath: string, language: string): string {
    return join(dirname(videoPath), `${baseNameOf(videoPath)}.${GENERATED_SUBTITLE_PREFIX}${importedLabel(language)}.vtt`);
}

export function translatedSubtitlePath(videoPath: string, language: string): string {
    return join(dirname(videoPath), `${baseNameOf(videoPath)}.${TRANSLATED_SUBTITLE_PREFIX}${importedLabel(language)}.vtt`);
}

export function hasTranslatedSubtitle(
    videoPath: string,
    language: string,
    files: SubtitleFileSystem = defaultSubtitleFileSystem,
    platform: NodeJS.Platform = process.platform
): boolean {
    const path = pathFor(platform);
    const target = translatedSubtitlePath(videoPath, language);
    const wantedKey = fileNameKey(path.basename(target), platform);
    return files.list(path.dirname(target)).some((name) => {
        return fileNameKey(name, platform) === wantedKey;
    });
}

export function toWebVtt(text: string): string | null {
    const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    if (/^WEBVTT(\s|$)/.test(normalized)) {
        return normalized;
    }
    if (!SRT_TIMING.test(normalized)) {
        return null;
    }
    const converted = normalized
        .split('\n')
        .map((line) => {
            return line.includes('-->') ? line.replace(SRT_STAMP, (_match, hours: string, rest: string, millis: string) => {
                return `${hours.padStart(2, '0')}:${rest}.${millis.padEnd(3, '0')}`;
            }) : line;
        })
        .join('\n');
    return `WEBVTT\n\n${converted.trim()}\n`;
}

function assTimestampToVtt(raw: string): string | null {
    const match = ASS_TIME.exec(raw.trim());
    if (match === null) {
        return null;
    }
    const hours = (match[1] as string).padStart(2, '0');
    const minutes = match[2] as string;
    const seconds = match[3] as string;
    const fraction = (match[4] as string).length === 2 ? `${match[4] as string}0` : (match[4] as string);
    return `${hours}:${minutes}:${seconds}.${fraction}`;
}

function splitAssFields(payload: string, columnCount: number, textIndex: number): string[] | null {
    if (textIndex !== columnCount - 1) {
        const parts = payload.split(',');
        return parts.length >= columnCount ? parts : null;
    }
    const parts: string[] = [];
    let offset = 0;
    for (let column = 0; column < textIndex; column += 1) {
        const comma = payload.indexOf(',', offset);
        if (comma === -1) {
            return null;
        }
        parts.push(payload.slice(offset, comma));
        offset = comma + 1;
    }
    parts.push(payload.slice(offset));
    return parts;
}

function withoutAssTags(raw: string): string | null {
    let kept = '';
    let offset = 0;
    let open = raw.indexOf('{');
    while (open !== -1) {
        const close = raw.indexOf('}', open);
        if (close === -1) {
            break;
        }
        if (ASS_DRAWING.test(raw.slice(open, close))) {
            return null;
        }
        kept += raw.slice(offset, open);
        offset = close + 1;
        open = raw.indexOf('{', offset);
    }
    return kept + raw.slice(offset);
}

function cleanAssDialogue(raw: string): string | null {
    const spoken = withoutAssTags(raw);
    if (spoken === null) {
        return null;
    }
    const cleaned = spoken
        .replace(/\\[Nn]/g, '\n')
        .replace(/\\h/g, ' ')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/(\n[ \t]*)+/g, '\n')
        .trim();
    return cleaned.length > 0 ? cleaned : null;
}

export function assToWebVtt(text: string): string | null {
    const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    if (!ASS_HEADER.test(normalized)) {
        return null;
    }
    let inEvents = false;
    let columnCount = 10;
    let startIndex = 1;
    let endIndex = 2;
    let textIndex = 9;
    const cues: string[] = [];
    for (const rawLine of normalized.split('\n')) {
        const line = rawLine.trim();
        if (line.startsWith('[')) {
            inEvents = line.toLowerCase() === '[events]';
            continue;
        }
        if (inEvents && /^format:/i.test(line)) {
            const fields = line
                .slice('Format:'.length)
                .split(',')
                .map((field) => {
                    return field.trim().toLowerCase();
                });
            const foundStart = fields.indexOf('start');
            const foundEnd = fields.indexOf('end');
            const foundText = fields.indexOf('text');
            if (foundStart !== -1 && foundEnd !== -1 && foundText !== -1) {
                columnCount = fields.length;
                startIndex = foundStart;
                endIndex = foundEnd;
                textIndex = foundText;
            }
            continue;
        }
        if (!/^dialogue:/i.test(line)) {
            continue;
        }
        const fields = splitAssFields(line.slice('Dialogue:'.length), columnCount, textIndex);
        if (fields === null) {
            continue;
        }
        const start = assTimestampToVtt(fields[startIndex] ?? '');
        const end = assTimestampToVtt(fields[endIndex] ?? '');
        const body = cleanAssDialogue(fields[textIndex] ?? '');
        if (start !== null && end !== null && body !== null) {
            cues.push(`${start} --> ${end}\n${body}`);
        }
    }
    return cues.length > 0 ? `WEBVTT\n\n${cues.join('\n\n')}\n` : null;
}

export function sourceSubtitleToWebVtt(text: string): string | null {
    return toWebVtt(text) ?? assToWebVtt(text);
}

function tryChange(change: () => void): void {
    try {
        change();
    } catch {
        return;
    }
}

function freeLabel(label: string, taken: Set<string>): string {
    let free = sourceLabelOf(label);
    for (let copy = 2; taken.has(sourceLabelKey(free)); copy += 1) {
        free = `${sourceLabelOf(label)} (${String(copy)})`;
    }
    taken.add(sourceLabelKey(free));
    return free;
}

export function nameDownloadedSubtitles(
    videoPath: string,
    files: SubtitleFileSystem = defaultSubtitleFileSystem,
    platform: NodeJS.Platform = process.platform
): void {
    const pathApi = pathFor(platform);
    const directory = pathApi.dirname(videoPath);
    const baseName = baseNameOf(videoPath, platform);
    const base = pathApi.join(directory, baseName);
    const list = files.read(`${base}.subtitles.tsv`);
    if (list === null) {
        return;
    }
    const savedByKey = new Map<string, string>();
    files.list(directory).forEach((name) => {
        savedByKey.set(fileNameKey(name, platform), name);
    });
    const taken = new Set<string>();
    list.split('\n').forEach((line) => {
        const [, number, label] = LISTED_SUBTITLE.exec(line.trimEnd()) ?? [];
        const fileName = `${baseName}.${SOURCE_SUBTITLE_PREFIX}${number ?? ''}.vtt`;
        const fileKey = fileNameKey(fileName, platform);
        const actualName = savedByKey.get(fileKey);
        if (label !== undefined && actualName !== undefined) {
            savedByKey.delete(fileKey);
            tryChange(() => {
                files.rename?.(pathApi.join(directory, actualName), sourceSubtitlePath(videoPath, freeLabel(label, taken)));
            });
        }
    });
    const basePrefixKey = fileNameKey(`${baseName}.`, platform);
    const leftovers = [...savedByKey.values()].filter((name) => {
        return fileNameKey(name, platform).startsWith(basePrefixKey) && NUMBERED_SUBTITLE.test(name);
    });
    [`${baseName}.subtitles.tsv`, ...leftovers].forEach((name) => {
        tryChange(() => {
            files.remove?.(pathApi.join(directory, name));
        });
    });
}

function readSubtitle(path: string, files: SubtitleFileSystem): { text: string | null; isUtf8: boolean } | null {
    if (files.readBytes === undefined) {
        const text = files.read(path);
        return text === null ? null : { text, isUtf8: true };
    }
    const bytes = files.readBytes(path);
    return bytes === null ? null : { text: decodeSubtitle(bytes), isUtf8: isUtf8(bytes) };
}

export function normalizeDownloadedSubtitles(
    videoPath: string,
    files: SubtitleFileSystem = defaultSubtitleFileSystem,
    platform: NodeJS.Platform = process.platform
): void {
    const pathApi = pathFor(platform);
    const base = baseNameOf(videoPath, platform);
    const defaultKey = fileNameKey(`${base}.vtt`, platform);
    const sourcePrefixKey = fileNameKey(`${base}.${SOURCE_SUBTITLE_PREFIX}`, platform);
    const downloaded = subtitleFilesOf(videoPath, files, platform).filter((filePath) => {
        const nameKey = fileNameKey(pathApi.basename(filePath), platform);
        return nameKey === defaultKey || nameKey.startsWith(sourcePrefixKey);
    });
    downloaded.forEach((path) => {
        const size = files.size(path);
        if (size !== null && size > MAX_SUBTITLE_BYTES) {
            return;
        }
        const subtitle = readSubtitle(path, files);
        if (subtitle === null || subtitle.text === null) {
            return;
        }
        const stripped = subtitle.text.replace(/^\uFEFF/, '');
        if (subtitle.isUtf8 && /^WEBVTT(\s|$)/.test(stripped)) {
            return;
        }
        const converted = sourceSubtitleToWebVtt(stripped);
        tryChange(() => {
            if (converted === null) {
                files.remove?.(path);
            } else {
                files.write(path, converted);
            }
        });
    });
}

export interface SubtitleImportDependencies {
    chooseFile: () => Promise<string | null>;
    files?: SubtitleFileSystem;
}

export async function importSubtitle(videoPath: string, dependencies: SubtitleImportDependencies): Promise<AnimeSubtitleImportResponse> {
    const files = dependencies.files ?? defaultSubtitleFileSystem;
    const chosen = await dependencies.chooseFile();
    if (chosen === null) {
        return { ok: false, reason: 'cancelled' };
    }
    if (!SUBTITLE_EXTENSIONS.includes(extname(chosen).toLowerCase())) {
        return { ok: false, reason: 'unsupported' };
    }
    const size = files.size(chosen);
    if (size === null) {
        return { ok: false, reason: 'unreadable' };
    }
    if (size > MAX_SUBTITLE_BYTES) {
        return { ok: false, reason: 'too-large' };
    }
    const text = files.read(chosen);
    if (text === null) {
        return { ok: false, reason: 'unreadable' };
    }
    const vtt = toWebVtt(text);
    if (vtt === null) {
        return { ok: false, reason: 'unsupported' };
    }
    const target = importedSubtitlePath(videoPath, basename(chosen));
    try {
        files.write(target, vtt);
    } catch {
        return { ok: false, reason: 'unreadable' };
    }
    const tracks = listSubtitleFiles(videoPath, files);
    const targetKey = fileNameKey(target, process.platform);
    const imported = tracks.find((file) => {
        return fileNameKey(file.path, process.platform) === targetKey;
    });
    if (!imported) {
        return { ok: false, reason: 'unreadable' };
    }
    return {
        ok: true,
        tracks: tracks.map((file) => {
            return file.track;
        }),
        imported: imported.track
    };
}

export function deleteTranslatedSubtitle(
    videoPath: string,
    trackId: string,
    files: SubtitleFileSystem = defaultSubtitleFileSystem
): AnimeSubtitleDeleteResponse {
    if (!trackId.startsWith(TRANSLATED_SUBTITLE_PREFIX)) {
        return { ok: false, reason: 'not-found' };
    }
    const found = listSubtitleFiles(videoPath, files).find((file) => {
        return file.track.id === trackId && file.track.kind === 'translated';
    });
    if (found === undefined) {
        return { ok: false, reason: 'not-found' };
    }
    const remove = files.remove ?? ((target: string): void => {
        rmSync(target, { force: true });
    });
    try {
        remove(found.path);
    } catch {
        return { ok: false, reason: 'unreadable' };
    }
    return { ok: true, tracks: listSubtitleTracks(videoPath, files) };
}
