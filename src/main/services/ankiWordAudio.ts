import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { isAbsolute, join } from 'node:path';
import { tmpdir } from 'node:os';
import { lstat, mkdtemp, readFile, rm } from 'node:fs/promises';
import {
    ANKI_MAX_DECODED_MEDIA_BYTES,
    ANKI_MAX_VOICEVOX_DIR_LENGTH,
    ANKI_MAX_VOICEVOX_STYLE_ID,
    type AnkiAudioFormat,
    type AnkiWordAudioResponse,
    type AnkiWordAudioSource
} from '@shared/anki';
import type { FfmpegRunner } from './audioExtractor';
import { killProcessTree } from './processTree';

const WIN32_DRIVE_ABSOLUTE = /^[a-zA-Z]:[\\/]/;
const WIN32_UNC_ABSOLUTE = /^\\\\[^\\/]+[\\/][^\\/]+/;

export function isFullyAbsolutePath(rawPath: string, platform: NodeJS.Platform = process.platform): boolean {
    if (rawPath.length === 0) {
        return false;
    }
    if (platform === 'win32') {
        return WIN32_DRIVE_ABSOLUTE.test(rawPath) || WIN32_UNC_ABSOLUTE.test(rawPath);
    }
    return isAbsolute(rawPath);
}

const MAX_WORD_CHARS = 200;
const VOICEVOX_TIMEOUT_MS = 60_000;
const KILL_GRACE_MS = 2_000;
const OPENAI_TTS_TIMEOUT_MS = 20_000;
const OPENAI_TTS_URL = 'https://api.openai.com/v1/audio/speech';
const OPENAI_TTS_MODEL = 'gpt-4o-mini-tts';
const OPENAI_TTS_VOICE = 'alloy';

export type TtsFetch = (
    url: string,
    init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal; redirect?: RequestRedirect }
) => Promise<Response>;

export interface SynthesizeWordAudioOptions {
    text: string;
    source: AnkiWordAudioSource;
    voicevoxDir: string;
    voicevoxHelperPath?: string | null;
    voicevoxStyleId: number;
    format: AnkiAudioFormat;
    getOpenAiToken: () => string | null;
    getFfmpegRunner: () => FfmpegRunner | null;
    fetchImpl?: TtsFetch;
    platform?: NodeJS.Platform;
    newId?: () => string;
    signal?: AbortSignal;
}

function voicevoxBinaryName(platform: NodeJS.Platform): string {
    return platform === 'win32' ? 'voicevox_say.exe' : 'voicevox_say';
}

export async function resolveVoicevoxBinary(directory: string, platform: NodeJS.Platform = process.platform): Promise<string | null> {
    const trimmedDir = directory.trim().slice(0, ANKI_MAX_VOICEVOX_DIR_LENGTH);
    if (!isFullyAbsolutePath(trimmedDir, platform)) {
        return null;
    }
    const helperPath = join(trimmedDir, voicevoxBinaryName(platform));
    try {
        const info = await lstat(helperPath);
        if (!info.isFile() || info.isSymbolicLink()) {
            return null;
        }
        return helperPath;
    } catch {
        return null;
    }
}

function mimeOf(format: AnkiAudioFormat | 'wav'): string {
    if (format === 'opus') {
        return 'audio/ogg; codecs=opus';
    }
    if (format === 'wav') {
        return 'audio/wav';
    }
    return 'audio/mpeg';
}

function ffmpegTranscodeArgs(inputPath: string, outputPath: string, format: AnkiAudioFormat): string[] {
    const codec = format === 'opus' ? ['-c:a', 'libopus', '-b:a', '64k', '-ac', '1'] : ['-c:a', 'libmp3lame', '-b:a', '96k', '-ac', '1'];
    return ['-hide_banner', '-nostdin', '-y', '-v', 'error', '-threads', '2', '-i', inputPath, '-vn', '-sn', '-dn', ...codec, outputPath];
}

function clampStyleId(styleId: number): number {
    if (!Number.isFinite(styleId) || !Number.isInteger(styleId)) {
        return 8;
    }
    return Math.min(ANKI_MAX_VOICEVOX_STYLE_ID, Math.max(0, styleId));
}

function runVoicevoxHelper(
    helperPath: string,
    directory: string,
    styleId: number,
    text: string,
    outputPath: string,
    platform: NodeJS.Platform,
    signal?: AbortSignal
): Promise<'ok' | 'timeout' | 'failed'> {
    return new Promise((resolve) => {
        if (signal?.aborted === true) {
            resolve('failed');
            return;
        }
        let settled = false;
        let killTimer: ReturnType<typeof setTimeout> | null = null;
        let forcedOutcome: 'timeout' | 'failed' | null = null;

        const child = spawn(helperPath, [directory, String(styleId), text, outputPath], {
            cwd: directory,
            detached: platform !== 'win32',
            stdio: ['ignore', 'ignore', 'ignore'],
            windowsHide: true
        });

        const finish = (outcome: 'ok' | 'timeout' | 'failed'): void => {
            if (settled) {
                return;
            }
            settled = true;
            clearTimeout(timer);
            if (killTimer !== null) {
                clearTimeout(killTimer);
            }
            signal?.removeEventListener('abort', onAbort);
            resolve(outcome);
        };

        const terminate = (reason: 'timeout' | 'failed'): void => {
            if (forcedOutcome !== null) {
                return;
            }
            forcedOutcome = reason;
            killProcessTree(child, platform);
            killTimer = setTimeout(() => {
                if (!settled) {
                    killProcessTree(child, platform, undefined, 'SIGKILL');
                    killTimer = setTimeout(() => {
                        finish(reason);
                    }, KILL_GRACE_MS);
                }
            }, KILL_GRACE_MS);
        };

        const onAbort = (): void => {
            terminate('failed');
        };
        const timer = setTimeout(() => {
            terminate('timeout');
        }, VOICEVOX_TIMEOUT_MS);

        signal?.addEventListener('abort', onAbort, { once: true });
        child.on('error', () => {
            finish(forcedOutcome ?? 'failed');
        });
        child.on('close', (code) => {
            finish(forcedOutcome ?? (code === 0 ? 'ok' : 'failed'));
        });
    });
}

async function readFileLimited(filePath: string, maxBytes: number): Promise<Buffer | null> {
    const info = await lstat(filePath);
    if (!info.isFile() || info.isSymbolicLink() || info.size === 0 || info.size > maxBytes) {
        return null;
    }
    return readFile(filePath);
}

async function readResponseBytesLimited(response: Response, maxBytes: number): Promise<Buffer | null> {
    const announced = Number(response.headers.get('content-length') ?? '');
    if (Number.isFinite(announced) && announced > maxBytes) {
        void response.body?.cancel();
        return null;
    }
    const reader = response.body?.getReader();
    if (reader === undefined) {
        const buffer = Buffer.from(await response.arrayBuffer());
        return buffer.byteLength > 0 && buffer.byteLength <= maxBytes ? buffer : null;
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) {
            break;
        }
        total += value.byteLength;
        if (total > maxBytes) {
            await reader.cancel();
            return null;
        }
        chunks.push(value);
    }
    return total > 0 ? Buffer.concat(chunks) : null;
}

async function resolveExternalHelper(helperPath: string | null | undefined, platform: NodeJS.Platform): Promise<string | null> {
    const trimmed = helperPath?.trim() ?? '';
    if (!isFullyAbsolutePath(trimmed, platform)) {
        return null;
    }
    try {
        const info = await lstat(trimmed);
        if (!info.isFile() || info.isSymbolicLink()) {
            return null;
        }
        return trimmed;
    } catch {
        return null;
    }
}

async function synthesizeWithVoicevox(
    text: string,
    directory: string,
    externalHelperPath: string | null | undefined,
    styleId: number,
    format: AnkiAudioFormat,
    getFfmpegRunner: () => FfmpegRunner | null,
    platform: NodeJS.Platform,
    id: string,
    signal?: AbortSignal
): Promise<AnkiWordAudioResponse> {
    const isAborted = (): boolean => {
        return signal?.aborted === true;
    };
    const trimmedDir = directory.trim().slice(0, ANKI_MAX_VOICEVOX_DIR_LENGTH);
    if (!isFullyAbsolutePath(trimmedDir, platform)) {
        return { ok: false, reason: 'helper-missing' };
    }
    try {
        const dirInfo = await lstat(trimmedDir);
        if (!dirInfo.isDirectory() || dirInfo.isSymbolicLink()) {
            return { ok: false, reason: 'helper-missing' };
        }
    } catch {
        return { ok: false, reason: 'helper-missing' };
    }
    const helperPath = (await resolveExternalHelper(externalHelperPath, platform)) ?? (await resolveVoicevoxBinary(trimmedDir, platform));
    if (helperPath === null) {
        return { ok: false, reason: 'helper-missing' };
    }
    const tempDir = await mkdtemp(join(tmpdir(), 'pullwave-tts-'));
    const wavPath = join(tempDir, `pullwave-word-${id}.wav`);
    try {
        const outcome = await runVoicevoxHelper(helperPath, trimmedDir, clampStyleId(styleId), text, wavPath, platform, signal);
        if (outcome === 'timeout') {
            return { ok: false, reason: 'timeout' };
        }
        if (outcome !== 'ok' || isAborted()) {
            return { ok: false, reason: 'failed' };
        }
        const runFfmpeg = getFfmpegRunner();
        if (runFfmpeg !== null) {
            const compressedName = `pullwave-word-${id}.${format}`;
            const compressedPath = join(tempDir, compressedName);
            const result = await runFfmpeg(ffmpegTranscodeArgs(wavPath, compressedPath, format), signal);
            if (isAborted()) {
                return { ok: false, reason: 'failed' };
            }
            if (result.code === 0) {
                const compressedBytes = await readFileLimited(compressedPath, ANKI_MAX_DECODED_MEDIA_BYTES);
                if (compressedBytes !== null) {
                    return {
                        ok: true,
                        media: { filename: compressedName, data: compressedBytes.toString('base64') },
                        mime: mimeOf(format)
                    };
                }
            }
        }
        if (isAborted()) {
            return { ok: false, reason: 'failed' };
        }
        const wavBytes = await readFileLimited(wavPath, ANKI_MAX_DECODED_MEDIA_BYTES);
        if (wavBytes === null) {
            return { ok: false, reason: 'failed' };
        }
        return {
            ok: true,
            media: { filename: `pullwave-word-${id}.wav`, data: wavBytes.toString('base64') },
            mime: mimeOf('wav')
        };
    } catch {
        return { ok: false, reason: 'failed' };
    } finally {
        try {
            await rm(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        } catch {
            void 0;
        }
    }
}

async function synthesizeWithOpenAi(
    text: string,
    format: AnkiAudioFormat,
    token: string | null,
    fetchImpl: TtsFetch,
    id: string,
    signal?: AbortSignal
): Promise<AnkiWordAudioResponse> {
    const cleanToken = token?.trim() ?? '';
    if (cleanToken.length === 0) {
        return { ok: false, reason: 'no-token' };
    }
    const timeout = AbortSignal.timeout(OPENAI_TTS_TIMEOUT_MS);
    const combined = signal === undefined ? timeout : AbortSignal.any([signal, timeout]);
    try {
        const response = await fetchImpl(OPENAI_TTS_URL, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${cleanToken}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                model: OPENAI_TTS_MODEL,
                voice: OPENAI_TTS_VOICE,
                input: text,
                response_format: format
            }),
            redirect: 'error',
            signal: combined
        });
        if (!response.ok) {
            void response.body?.cancel();
            return { ok: false, reason: 'failed' };
        }
        const bytes = await readResponseBytesLimited(response, ANKI_MAX_DECODED_MEDIA_BYTES);
        if (bytes === null) {
            return { ok: false, reason: 'failed' };
        }
        return {
            ok: true,
            media: { filename: `pullwave-word-${id}.${format}`, data: bytes.toString('base64') },
            mime: mimeOf(format)
        };
    } catch (error) {
        if (error instanceof Error && error.name === 'TimeoutError') {
            return { ok: false, reason: 'timeout' };
        }
        return { ok: false, reason: 'failed' };
    }
}

export async function synthesizeWordAudio(options: SynthesizeWordAudioOptions): Promise<AnkiWordAudioResponse> {
    if (options.source === 'none') {
        return { ok: false, reason: 'disabled' };
    }
    const text = options.text.trim().slice(0, MAX_WORD_CHARS);
    if (text.length === 0) {
        return { ok: false, reason: 'empty' };
    }
    const id = (options.newId ?? randomUUID)();
    if (options.source === 'voicevox') {
        return synthesizeWithVoicevox(
            text,
            options.voicevoxDir,
            options.voicevoxHelperPath,
            options.voicevoxStyleId,
            options.format,
            options.getFfmpegRunner,
            options.platform ?? process.platform,
            id,
            options.signal
        );
    }
    return synthesizeWithOpenAi(text, options.format, options.getOpenAiToken(), options.fetchImpl ?? fetch, id, options.signal);
}
