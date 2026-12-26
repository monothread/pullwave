import { randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import {
    ANKI_MAX_AUDIO_PADDING_MS,
    ANKI_MIN_AUDIO_PADDING_MS,
    type AnkiAudioExtractResponse,
    type AnkiAudioFormat
} from '@shared/anki';
import { formatMillisecondsArg } from '@shared/cut';
import { defaultAudioFiles, type AudioFiles, type FfmpegRunner } from './audioExtractor';

const MAX_CLIP_SECONDS = 30;

export interface ExtractAnkiAudioOptions {
    videoPath: string;
    startSeconds: number;
    endSeconds: number;
    paddingMs: number;
    format: AnkiAudioFormat;
    run: FfmpegRunner;
    files?: AudioFiles;
    newId?: () => string;
    signal?: AbortSignal;
}

function codecArgsOf(format: AnkiAudioFormat): { args: string[]; mime: string; extension: string } {
    if (format === 'opus') {
        return { args: ['-c:a', 'libopus', '-b:a', '96k', '-ac', '1'], mime: 'audio/ogg; codecs=opus', extension: 'opus' };
    }
    return { args: ['-c:a', 'libmp3lame', '-b:a', '128k', '-ac', '1'], mime: 'audio/mpeg', extension: 'mp3' };
}

function toBase64(bytes: Uint8Array): string {
    if (Buffer.isBuffer(bytes)) {
        return bytes.toString('base64');
    }
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
}

export function buildAnkiAudioArgs(
    videoPath: string,
    outputPath: string,
    startSeconds: number,
    endSeconds: number,
    paddingMs: number,
    format: AnkiAudioFormat
): string[] | null {
    if (!Number.isFinite(startSeconds) || !Number.isFinite(endSeconds) || !Number.isFinite(paddingMs)) {
        return null;
    }
    if (startSeconds < 0 || endSeconds <= startSeconds) {
        return null;
    }
    const clampedPaddingMs = Math.min(ANKI_MAX_AUDIO_PADDING_MS, Math.max(ANKI_MIN_AUDIO_PADDING_MS, paddingMs));
    const padSeconds = clampedPaddingMs / 1000;
    const clippedStart = Math.max(0, startSeconds - padSeconds);
    const clippedEnd = endSeconds + padSeconds;
    const duration = Math.min(MAX_CLIP_SECONDS, clippedEnd - clippedStart);
    if (duration <= 0) {
        return null;
    }
    const codec = codecArgsOf(format);
    return [
        '-hide_banner',
        '-nostdin',
        '-y',
        '-v',
        'error',
        '-threads',
        '2',
        '-ss',
        formatMillisecondsArg(Math.round(clippedStart * 1000)),
        '-i',
        videoPath,
        '-t',
        formatMillisecondsArg(Math.round(duration * 1000)),
        '-vn',
        '-sn',
        '-dn',
        ...codec.args,
        outputPath
    ];
}

export async function extractAnkiAudio(options: ExtractAnkiAudioOptions): Promise<AnkiAudioExtractResponse> {
    const isAborted = (): boolean => {
        return options.signal?.aborted === true;
    };
    if (isAborted()) {
        return { ok: false, reason: 'extract-failed' };
    }
    const codec = codecArgsOf(options.format);
    const filename = `pullwave-${(options.newId ?? randomUUID)()}.${codec.extension}`;
    const previewArgs = buildAnkiAudioArgs(options.videoPath, filename, options.startSeconds, options.endSeconds, options.paddingMs, options.format);
    if (previewArgs === null) {
        return { ok: false, reason: 'invalid-range' };
    }
    const files = options.files ?? defaultAudioFiles;
    const directory = files.makeDirectory();
    const outputPath = join(directory, filename);
    const args = buildAnkiAudioArgs(options.videoPath, outputPath, options.startSeconds, options.endSeconds, options.paddingMs, options.format) as string[];
    try {
        const result = await options.run(args, options.signal);
        if (isAborted()) {
            return { ok: false, reason: 'extract-failed' };
        }
        if (result.code === null) {
            return { ok: false, reason: 'no-ffmpeg' };
        }
        if (result.code !== 0) {
            return { ok: false, reason: 'extract-failed' };
        }
        const bytes = options.files === undefined ? await readFile(outputPath) : files.read(outputPath);
        if (bytes.byteLength === 0) {
            return { ok: false, reason: 'extract-failed' };
        }
        return {
            ok: true,
            media: { filename, data: toBase64(bytes) },
            mime: codec.mime
        };
    } catch {
        return { ok: false, reason: 'extract-failed' };
    } finally {
        try {
            if (options.files === undefined) {
                await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
            } else {
                files.remove(directory);
            }
        } catch {
            void 0;
        }
    }
}
