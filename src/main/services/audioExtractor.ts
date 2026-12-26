import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SPEECH_PART_SECONDS } from '@shared/anime';
import { openFfmpegLog } from './ffmpegExec';
import type { LogWriter } from './logHub';
import { createLogFeed, isFfmpegStatsLine } from './logFeed';
import { killProcessTree } from './processTree';

const KILL_GRACE_MS = 2_000;

export interface FfmpegResult {
    code: number | null;
    stderr: string;
}

export type FfmpegRunner = (args: string[], signal?: AbortSignal) => Promise<FfmpegResult>;

const MAX_STDERR = 200_000;
const PART_NAME = /^part-\d+\.mp3$/;
const PIECE_NAME = /^piece-\d+\.mp3$/;
const PARTS_LIST = 'parts.csv';
const SPEECH_PCM = 'speech.pcm';
const FROM_START = 'aresample=first_pts=0';
const MONO_MP3 = ['-vn', '-af', FROM_START, '-ac', '1', '-ar', '16000', '-c:a', 'libmp3lame', '-b:a', '32k'];
const VOICE_BAND = 'highpass=f=250,lowpass=f=3500';
const DURATION = /Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/;
const AUDIO_STREAM = /Stream #\d+:\d+.*: Audio:/;

export function createFfmpegRunner(binary: string, openLog: () => LogWriter = openFfmpegLog): FfmpegRunner {
    return (args, signal) => {
        if (signal?.aborted === true) {
            return Promise.resolve({ code: null, stderr: '' });
        }
        return new Promise((resolve) => {
            const log = openLog();
            log.command(binary, args);
            const feed = createLogFeed(log, 'stderr', isFfmpegStatsLine);
            const child = spawn(binary, args, {
                detached: process.platform !== 'win32',
                windowsHide: true
            });
            let stderr = '';
            let ended = false;
            let killTimer: ReturnType<typeof setTimeout> | null = null;
            const clearKillTimer = (): void => {
                if (killTimer !== null) {
                    clearTimeout(killTimer);
                    killTimer = null;
                }
            };
            const onAbort = (): void => {
                killProcessTree(child, process.platform, undefined, 'SIGTERM');
                if (killTimer === null) {
                    killTimer = setTimeout(() => {
                        if (!ended) {
                            killProcessTree(child, process.platform, undefined, 'SIGKILL');
                            killTimer = setTimeout(() => {
                                if (!ended) {
                                    ended = true;
                                    signal?.removeEventListener('abort', onAbort);
                                    resolve({ code: null, stderr });
                                }
                            }, KILL_GRACE_MS);
                        }
                    }, KILL_GRACE_MS);
                }
            };
            signal?.addEventListener('abort', onAbort, { once: true });
            child.stderr.on('data', (chunk: Buffer) => {
                const text = chunk.toString('utf-8');
                stderr = (stderr + text).slice(-MAX_STDERR);
                feed.push(text);
            });
            child.on('error', (error) => {
                clearKillTimer();
                signal?.removeEventListener('abort', onAbort);
                if (!ended) {
                    ended = true;
                    log.failure(`could not start: ${error.message}`);
                }
                resolve({ code: null, stderr: error.message });
            });
            child.on('close', (code, closeSignal) => {
                clearKillTimer();
                signal?.removeEventListener('abort', onAbort);
                if (!ended) {
                    ended = true;
                    feed.flush();
                    log.exit(code, closeSignal);
                }
                resolve({ code, stderr });
            });
        });
    };
}

export interface AudioFiles {
    makeDirectory: () => string;
    list: (directory: string) => string[];
    read: (path: string) => Uint8Array;
    size: (path: string) => number;
    remove: (directory: string) => void;
}

export const defaultAudioFiles: AudioFiles = {
    makeDirectory: () => {
        return mkdtempSync(join(tmpdir(), 'pullwave-audio-'));
    },
    list: (directory) => {
        return readdirSync(directory);
    },
    read: (path) => {
        return readFileSync(path);
    },
    size: (path) => {
        return statSync(path).size;
    },
    remove: (directory) => {
        rmSync(directory, { recursive: true, force: true });
    }
};

export const AUDIO_BYTES_PER_SECOND = 4000;

export type AudioProbe = { ok: true; seconds: number } | { ok: false; reason: 'no-audio' | 'extract-failed' | 'no-ffmpeg' };

export async function probeAudio(videoPath: string, run: FfmpegRunner): Promise<AudioProbe> {
    const result = await run(['-hide_banner', '-nostdin', '-i', videoPath]);
    if (result.code === null) {
        return { ok: false, reason: 'no-ffmpeg' };
    }
    const duration = DURATION.exec(result.stderr);
    if (!duration) {
        return { ok: false, reason: 'extract-failed' };
    }
    if (!AUDIO_STREAM.test(result.stderr)) {
        return { ok: false, reason: 'no-audio' };
    }
    return { ok: true, seconds: Number(duration[1]) * 3600 + Number(duration[2]) * 60 + Number(duration[3]) };
}

export interface ExtractedAudioPart {
    path: string;
    startSeconds: number;
    durationSeconds: number;
}

export type AudioParts = { ok: true; parts: ExtractedAudioPart[] } | { ok: false; reason: 'no-audio' | 'extract-failed' };

export type AudioPieces = { ok: true; paths: string[] } | { ok: false; reason: 'extract-failed' };

export function parseSegmentList(csv: string): Map<string, { startSeconds: number; durationSeconds: number }> {
    const entries = new Map<string, { startSeconds: number; durationSeconds: number }>();
    for (const rawLine of csv.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (line.length === 0) {
            continue;
        }
        const columns = line.split(',');
        if (columns.length < 3) {
            continue;
        }
        const name = (columns[0] as string).trim();
        const start = Number(columns[1]);
        const end = Number(columns[2]);
        if (name.length > 0 && Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end > start) {
            entries.set(name, { startSeconds: start, durationSeconds: end - start });
        }
    }
    return entries;
}

function partsOf(directory: string, names: readonly string[], audio: AudioFiles, partSeconds: number): ExtractedAudioPart[] {
    const listed = audio.list(directory).includes(PARTS_LIST) ? parseSegmentList(Buffer.from(audio.read(join(directory, PARTS_LIST))).toString('utf-8')) : null;
    return names.map((name, index) => {
        const found = listed?.get(name);
        return {
            path: join(directory, name),
            startSeconds: found?.startSeconds ?? index * partSeconds,
            durationSeconds: found?.durationSeconds ?? partSeconds
        };
    });
}

function namesLike(directory: string, pattern: RegExp, audio: AudioFiles): string[] {
    return audio
        .list(directory)
        .filter((name) => {
            return pattern.test(name);
        })
        .sort();
}

export async function extractAudioParts(
    videoPath: string,
    directory: string,
    run: FfmpegRunner,
    audio: AudioFiles,
    signal?: AbortSignal,
    partSeconds: number = SPEECH_PART_SECONDS
): Promise<AudioParts> {
    const result = await run(
        [
            '-hide_banner',
            '-nostdin',
            '-y',
            '-v',
            'error',
            '-i',
            videoPath,
            ...MONO_MP3,
            '-f',
            'segment',
            '-segment_time',
            String(partSeconds),
            '-segment_list',
            join(directory, PARTS_LIST),
            '-segment_list_type',
            'csv',
            '-reset_timestamps',
            '1',
            join(directory, 'part-%03d.mp3')
        ],
        signal
    );
    if (result.code !== 0) {
        return { ok: false, reason: 'extract-failed' };
    }
    const names = namesLike(directory, PART_NAME, audio);
    return names.length === 0 ? { ok: false, reason: 'no-audio' } : { ok: true, parts: partsOf(directory, names, audio, partSeconds) };
}

export type SpeechAudio = { ok: true; pcm: Uint8Array } | { ok: false; reason: 'no-audio' | 'extract-failed' };

export async function decodeSpeechAudio(videoPath: string, directory: string, run: FfmpegRunner, audio: AudioFiles, signal?: AbortSignal): Promise<SpeechAudio> {
    const target = join(directory, SPEECH_PCM);
    const result = await run(
        ['-hide_banner', '-nostdin', '-y', '-v', 'error', '-i', videoPath, '-vn', '-af', `${FROM_START},${VOICE_BAND}`, '-ac', '1', '-ar', '16000', '-f', 's16le', target],
        signal
    );
    if (result.code !== 0) {
        return { ok: false, reason: 'extract-failed' };
    }
    if (!audio.list(directory).includes(SPEECH_PCM)) {
        return { ok: false, reason: 'no-audio' };
    }
    const pcm = audio.read(target);
    return pcm.byteLength === 0 ? { ok: false, reason: 'no-audio' } : { ok: true, pcm };
}

function piecesOutput(directory: string, cutTimes: readonly number[]): string[] {
    if (cutTimes.length === 0) {
        return ['-f', 'mp3', join(directory, 'piece-0000.mp3')];
    }
    const times = cutTimes.map((time) => {
        return time.toFixed(3);
    });
    return ['-f', 'segment', '-segment_times', times.join(','), '-reset_timestamps', '1', join(directory, 'piece-%04d.mp3')];
}

export async function extractAudioPieces(videoPath: string, directory: string, cutTimes: readonly number[], run: FfmpegRunner, audio: AudioFiles, signal?: AbortSignal): Promise<AudioPieces> {
    const result = await run(['-hide_banner', '-nostdin', '-y', '-v', 'error', '-i', videoPath, ...MONO_MP3, ...piecesOutput(directory, cutTimes)], signal);
    if (result.code !== 0) {
        return { ok: false, reason: 'extract-failed' };
    }
    const paths = namesLike(directory, PIECE_NAME, audio).map((name) => {
        return join(directory, name);
    });
    return paths.length === cutTimes.length + 1 ? { ok: true, paths } : { ok: false, reason: 'extract-failed' };
}
