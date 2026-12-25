import { spawn } from 'node:child_process';
import { constants as osConstants, cpus, setPriority } from 'node:os';
import { mkdir, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { MAX_CUT_SEGMENTS, isValidCutSegment, normalizeCutSegment, segmentDurationMs, type CutChooseResponse, type CutMedia, type CutRequest, type CutRun, type CutSegment, type CutSegmentState, type CutStartResponse } from '@shared/cut';
import type { AudioFormat } from '@shared/types';
import { openFfmpegLog } from './ffmpegExec';
import type { LogWriter } from './logHub';
import { createLogFeed, isFfmpegStatsLine } from './logFeed';
import { buildCutArgs, buildFfprobeArgs, freePath, mediaOf, outputFormat, parseFfprobeProbe, parseMediaProbe, parseProgressSeconds, partFileName, safeName } from './cutArgs';

export interface FfmpegOutcome {
    code: number | null;
    output: string;
}

export interface FfmpegRun {
    args: string[];
    signal: AbortSignal;
    onOutput?: (chunk: string) => void;
}

export type RunFfmpeg = (run: FfmpegRun) => Promise<FfmpegOutcome>;

const MAX_OUTPUT = 20_000;
export const MAX_PROBE_OUTPUT = 2 * 1024 * 1024;
export const PROGRESS_INTERVAL_MS = 250;

export function createFfmpegRunner(binary: string, openLog: () => LogWriter = openFfmpegLog): RunFfmpeg {
    return ({ args, signal, onOutput }) => {
        return new Promise((resolve) => {
            const log = openLog();
            log.command(binary, args);
            const feed = createLogFeed(log, 'stderr', isFfmpegStatsLine);
            const child = spawn(binary, args, { windowsHide: true });
            let output = '';
            let ended = false;
            if (child.pid !== undefined) {
                try {
                    setPriority(child.pid, osConstants.priority.PRIORITY_BELOW_NORMAL);
                } catch {
                    // The system did not let the priority change: it runs as it is.
                }
            }
            const onAbort = (): void => {
                child.kill();
            };
            if (signal.aborted) {
                onAbort();
            }
            signal.addEventListener('abort', onAbort, { once: true });
            child.stderr.on('data', (chunk: Buffer) => {
                const text = chunk.toString('utf-8');
                output = (output + text).slice(-MAX_OUTPUT);
                feed.push(text);
                onOutput?.(text);
            });
            child.on('error', (error) => {
                signal.removeEventListener('abort', onAbort);
                if (!ended) {
                    ended = true;
                    log.failure(`could not start: ${error.message}`);
                }
                resolve({ code: null, output: error.message });
            });
            child.on('close', (code, closeSignal) => {
                signal.removeEventListener('abort', onAbort);
                if (!ended) {
                    ended = true;
                    feed.flush();
                    log.exit(code, closeSignal);
                }
                resolve({ code, output });
            });
        });
    };
}

export interface FfprobeOutcome {
    code: number | null;
    stdout: string;
}

export type RunFfprobe = (args: string[], signal: AbortSignal) => Promise<FfprobeOutcome>;

export function createFfprobeRunner(binary: string, openLog: () => LogWriter = openFfmpegLog): RunFfprobe {
    return (args, signal) => {
        return new Promise((resolve) => {
            const log = openLog();
            log.command(binary, args);
            const child = spawn(binary, args, { windowsHide: true });
            const feed = createLogFeed(log, 'stderr', isFfmpegStatsLine);
            const stdoutChunks: Buffer[] = [];
            let stdoutBytes = 0;
            let stdoutOverflow = false;
            let ended = false;
            const onAbort = (): void => {
                child.kill();
            };
            if (signal.aborted) {
                onAbort();
            }
            signal.addEventListener('abort', onAbort, { once: true });
            child.stdout.on('data', (chunk: Buffer) => {
                if (stdoutOverflow) {
                    return;
                }
                stdoutBytes += chunk.length;
                if (stdoutBytes > MAX_PROBE_OUTPUT) {
                    stdoutOverflow = true;
                    stdoutChunks.length = 0;
                    return;
                }
                stdoutChunks.push(chunk);
            });
            child.stderr.on('data', (chunk: Buffer) => {
                feed.push(chunk.toString('utf-8'));
            });
            child.on('error', (error) => {
                signal.removeEventListener('abort', onAbort);
                if (!ended) {
                    ended = true;
                    log.failure(`could not start: ${error.message}`);
                }
                resolve({ code: null, stdout: '' });
            });
            child.on('close', (code, closeSignal) => {
                signal.removeEventListener('abort', onAbort);
                if (!ended) {
                    ended = true;
                    feed.flush();
                    log.exit(code, closeSignal);
                }
                resolve({ code, stdout: stdoutOverflow ? '' : Buffer.concat(stdoutChunks).toString('utf-8') });
            });
        });
    };
}

export interface CutServiceDependencies {
    runFfmpeg: () => RunFfmpeg | null;
    runFfprobe?: () => RunFfprobe | null;
    chooseFile: () => Promise<string | null>;
    outputRoot: () => string;
    audioFormat: () => AudioFormat;
    send: (run: CutRun) => void;
    threads?: () => number;
    now?: () => number;
    listDirectory?: (directory: string) => Promise<string[]>;
    makeDirectory?: (directory: string) => Promise<void>;
}

function defaultThreads(): number {
    return Math.max(1, cpus().length - 1);
}

function lastLine(output: string): string {
    const lines = output
        .split(/\r|\n/)
        .map((line) => {
            return line.trim();
        })
        .filter((line) => {
            return line.length > 0 && !line.startsWith('size=') && !line.includes('time=');
        });
    return lines.at(-1) ?? '';
}

function validSegments(segments: unknown, durationSeconds: number): segments is CutSegment[] {
    return (
        Array.isArray(segments) &&
        segments.length > 0 &&
        segments.length <= MAX_CUT_SEGMENTS &&
        segments.every((segment: unknown) => {
            return isValidCutSegment(segment, durationSeconds);
        })
    );
}

export class CutService {
    private run: CutRun | null = null;
    private controller: AbortController | null = null;
    private nextId = 1;

    constructor(private readonly deps: CutServiceDependencies) {}

    current(): CutRun | null {
        return this.run;
    }

    private async probeWithFfprobe(path: string): Promise<CutMedia | null> {
        const runFfprobe = this.deps.runFfprobe?.() ?? null;
        if (runFfprobe === null) {
            return null;
        }
        const probeOutcome = await runFfprobe(buildFfprobeArgs(path), new AbortController().signal);
        if (probeOutcome.code !== 0) {
            return null;
        }
        const probed = parseFfprobeProbe(probeOutcome.stdout);
        return probed === null ? null : mediaOf(path, probed);
    }

    async probe(path: string): Promise<CutChooseResponse> {
        const probed = await this.probeWithFfprobe(path);
        if (probed !== null) {
            return { ok: true, media: probed };
        }
        const runFfmpeg = this.deps.runFfmpeg();
        if (runFfmpeg === null) {
            return { ok: false, reason: 'no-ffmpeg' };
        }
        const outcome = await runFfmpeg({ args: ['-hide_banner', '-nostdin', '-i', path], signal: new AbortController().signal });
        if (outcome.code === null) {
            return { ok: false, reason: 'no-ffmpeg' };
        }
        const probe = parseMediaProbe(outcome.output);
        return probe === null ? { ok: false, reason: 'unreadable' } : { ok: true, media: mediaOf(path, probe) };
    }

    async choose(): Promise<CutChooseResponse> {
        const path = await this.deps.chooseFile();
        return path === null ? { ok: false, reason: 'cancelled' } : this.probe(path);
    }

    async start(request: CutRequest): Promise<CutStartResponse> {
        if (this.run?.status === 'running') {
            return { ok: false, reason: 'busy' };
        }
        const runFfmpeg = this.deps.runFfmpeg();
        if (runFfmpeg === null) {
            return { ok: false, reason: 'no-ffmpeg' };
        }
        if (typeof request?.path !== 'string' || request.path.length === 0) {
            return { ok: false, reason: 'invalid' };
        }
        const probed = await this.probe(request.path);
        if (!probed.ok) {
            return { ok: false, reason: probed.reason === 'no-ffmpeg' ? 'no-ffmpeg' : 'unreadable' };
        }
        const media = probed.media;
        if (!validSegments(request.segments, media.durationSeconds)) {
            return { ok: false, reason: 'invalid' };
        }
        const audioOnly = request.audioOnly === true && media.kind === 'video';
        const directory = join(this.deps.outputRoot(), `${safeName(media.name)} - cuts`);
        try {
            await (this.deps.makeDirectory ?? defaultMakeDirectory)(directory);
        } catch {
            return { ok: false, reason: 'folder' };
        }
        const taken = new Set(await (this.deps.listDirectory ?? defaultListDirectory)(directory).catch(() => { return []; }));
        const controller = new AbortController();
        this.controller = controller;
        const run: CutRun = {
            id: this.nextId,
            mediaName: media.name,
            outputDirectory: directory,
            audioOnly,
            status: 'running',
            segments: request.segments.map((segment): CutSegmentState => {
                return { segment: normalizeCutSegment(segment), status: 'waiting', percent: 0, outputPath: null, error: null };
            })
        };
        this.nextId += 1;
        this.run = run;
        this.publish();
        const begun = structuredClone(run);
        void this.cutAll(media, audioOnly, directory, taken, controller, runFfmpeg);
        return { ok: true, run: begun };
    }

    cancel(): void {
        this.controller?.abort();
    }

    private publish(): void {
        if (this.run !== null) {
            this.deps.send(structuredClone(this.run));
        }
    }

    private async cutAll(media: CutMedia, audioOnly: boolean, directory: string, taken: Set<string>, controller: AbortController, runFfmpeg: RunFfmpeg): Promise<void> {
        const run = this.run;
        if (run === null) {
            return;
        }
        const format = outputFormat(media, audioOnly, this.deps.audioFormat());
        const threads = (this.deps.threads ?? defaultThreads)();
        for (let index = 0; index < run.segments.length; index += 1) {
            const state = run.segments[index]!;
            if (controller.signal.aborted) {
                state.status = 'cancelled';
                continue;
            }
            const name = partFileName(safeName(media.name), index, run.segments.length, state.segment.start, state.segment.end, format.extension);
            const output = freePath(join(directory, name), (candidate) => {
                return taken.has(candidate);
            });
            taken.add(output);
            state.status = 'cutting';
            this.publish();
            await this.cutOne(state, { input: media.path, output, start: state.segment.start, end: state.segment.end, format, threads }, controller.signal, runFfmpeg);
            this.publish();
        }
        run.status = controller.signal.aborted ? 'cancelled' : 'done';
        this.publish();
        if (this.controller === controller) {
            this.controller = null;
        }
    }

    private async cutOne(state: CutSegmentState, command: Parameters<typeof buildCutArgs>[0], signal: AbortSignal, runFfmpeg: RunFfmpeg): Promise<void> {
        const length = segmentDurationMs(command) / 1000;
        const now = this.deps.now ?? Date.now;
        let lastSent = 0;
        const outcome = await runFfmpeg({
            args: buildCutArgs(command),
            signal,
            onOutput: (chunk) => {
                const seconds = parseProgressSeconds(chunk);
                if (seconds === null) {
                    return;
                }
                const percent = Math.min(99, Math.max(0, Math.floor((seconds / length) * 100)));
                const moment = now();
                if (percent !== state.percent && moment - lastSent >= PROGRESS_INTERVAL_MS) {
                    state.percent = percent;
                    lastSent = moment;
                    this.publish();
                }
            }
        });
        if (signal.aborted) {
            state.status = 'cancelled';
            state.percent = 0;
            await removeQuietly(command.output);
            return;
        }
        if (outcome.code === 0) {
            state.status = 'done';
            state.percent = 100;
            state.outputPath = command.output;
            return;
        }
        state.status = 'error';
        state.error = lastLine(outcome.output) || (outcome.code === null ? 'ffmpeg could not be started' : `ffmpeg ended with code ${outcome.code}`);
        await removeQuietly(command.output);
    }
}

async function defaultMakeDirectory(directory: string): Promise<void> {
    await mkdir(directory, { recursive: true });
}

async function defaultListDirectory(directory: string): Promise<string[]> {
    return (await readdir(directory)).map((name) => {
        return join(directory, name);
    });
}

async function removeQuietly(path: string): Promise<void> {
    await rm(path, { force: true }).catch(() => {
        // Nothing to remove, or it could not be: the file is left as it is.
    });
}
