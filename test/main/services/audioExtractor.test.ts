import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LogHub, processLogs } from '@main/services/logHub';
import { createFakeLogWriter } from '../../helpers/fakeLogWriter';
import { AUDIO_BYTES_PER_SECOND, createFfmpegRunner, decodeSpeechAudio, defaultAudioFiles, extractAudioParts, extractAudioPieces, parseSegmentList, probeAudio, type AudioFiles, type FfmpegResult, type FfmpegRunner } from '@main/services/audioExtractor';
import { cleanTempDirs, makeTempDir } from '../../helpers/tempDir';

afterEach(() => {
    cleanTempDirs();
});

const VIDEO = join('/lib', 'Naruto', 'Naruto Episode 1.mp4');

const WITH_AUDIO = [
    "Input #0, matroska,webm, from '/lib/Naruto/Naruto Episode 1.mp4':",
    '  Duration: 00:24:03.52, start: 0.000000, bitrate: 3500 kb/s',
    '  Stream #0:0: Video: h264 (High), yuv420p, 1920x1080, 23.98 fps',
    '  Stream #0:1(jpn): Audio: aac (LC), 48000 Hz, stereo, fltp',
    'At least one output file must be specified'
].join('\n');

function runner(result: FfmpegResult): ReturnType<typeof vi.fn<FfmpegRunner>> {
    return vi.fn<FfmpegRunner>(async () => {
        return result;
    });
}

describe('AUDIO_BYTES_PER_SECOND', () => {
    it('is what mono MP3 of 32 kbps takes', () => {
        expect(AUDIO_BYTES_PER_SECOND).toBe(32_000 / 8);
    });
});

describe('probeAudio', () => {
    it('reads how long the audio is from what ffmpeg says, asking it only to open the video', async () => {
        const run = runner({ code: 1, stderr: WITH_AUDIO });
        expect(await probeAudio(VIDEO, run)).toEqual({ ok: true, seconds: 24 * 60 + 3.52 });
        expect(run).toHaveBeenCalledTimes(1);
        expect(run).toHaveBeenCalledWith(['-hide_banner', '-nostdin', '-i', VIDEO]);
    });

    it('reads hours too', async () => {
        const stderr = WITH_AUDIO.replace('00:24:03.52', '02:00:00.00');
        expect(await probeAudio(VIDEO, runner({ code: 1, stderr }))).toEqual({ ok: true, seconds: 7200 });
    });

    it('says there is no audio when the video has no audio stream', async () => {
        const stderr = WITH_AUDIO.replace(/.*Audio:.*\n/, '');
        expect(await probeAudio(VIDEO, runner({ code: 1, stderr }))).toEqual({ ok: false, reason: 'no-audio' });
    });

    it('says it failed when ffmpeg could not be run', async () => {
        expect(await probeAudio(VIDEO, runner({ code: null, stderr: 'spawn ffmpeg ENOENT' }))).toEqual({ ok: false, reason: 'extract-failed' });
    });

    it.each([
        ['the duration is not known', WITH_AUDIO.replace('00:24:03.52', 'N/A')],
        ['it is not a video', 'x.mp4: Invalid data found when processing input']
    ])('says it failed when %s', async (_name, stderr) => {
        expect(await probeAudio(VIDEO, runner({ code: 1, stderr }))).toEqual({ ok: false, reason: 'extract-failed' });
    });
});

describe('extractAudioParts', () => {
    const DIRECTORY = join('/tmp', 'work');

    function audioFiles(names: string[]): AudioFiles {
        return {
            makeDirectory: vi.fn(() => {
                return DIRECTORY;
            }),
            list: vi.fn(() => {
                return names;
            }),
            read: vi.fn(() => {
                return new Uint8Array();
            }),
            size: vi.fn(() => {
                return 0;
            }),
            remove: vi.fn()
        };
    }

    it('asks ffmpeg for mono 16 kHz MP3 parts of ten minutes and gives their paths in order', async () => {
        const run = runner({ code: 0, stderr: '' });
        const files = audioFiles(['part-001.mp3', 'notes.txt', 'part-000.mp3', 'part-002.mp3', 'part-x.mp3']);
        expect(await extractAudioParts(VIDEO, DIRECTORY, run, files)).toEqual({
            ok: true,
            parts: [
                { path: join(DIRECTORY, 'part-000.mp3'), startSeconds: 0, durationSeconds: 600 },
                { path: join(DIRECTORY, 'part-001.mp3'), startSeconds: 600, durationSeconds: 600 },
                { path: join(DIRECTORY, 'part-002.mp3'), startSeconds: 1200, durationSeconds: 600 }
            ]
        });
        expect(run).toHaveBeenCalledTimes(1);
        expect(run).toHaveBeenCalledWith(
            [
                '-hide_banner',
                '-nostdin',
                '-y',
                '-v',
                'error',
                '-i',
                VIDEO,
                '-vn',
                '-af',
                'aresample=first_pts=0',
                '-ac',
                '1',
                '-ar',
                '16000',
                '-c:a',
                'libmp3lame',
                '-b:a',
                '32k',
                '-f',
                'segment',
                '-segment_time',
                '600',
                '-segment_list',
                join(DIRECTORY, 'parts.csv'),
                '-segment_list_type',
                'csv',
                '-reset_timestamps',
                '1',
                join(DIRECTORY, 'part-%03d.mp3')
            ],
            undefined
        );
        expect(files.list).toHaveBeenCalledWith(DIRECTORY);
    });

    it('asks ffmpeg for mono 16 kHz MP3 parts of the requested length and reads exact segment timings from parts.csv', async () => {
        const run = runner({ code: 0, stderr: '' });
        const csv = 'part-000.mp3,0.000000,90.036000\npart-001.mp3,90.036000,132.500000\n';
        const files: AudioFiles = {
            ...audioFiles(['part-000.mp3', 'part-001.mp3', 'parts.csv']),
            read: vi.fn((path: string) => {
                return path.endsWith('parts.csv') ? new Uint8Array(Buffer.from(csv, 'utf-8')) : new Uint8Array();
            })
        };
        expect(await extractAudioParts(VIDEO, DIRECTORY, run, files, undefined, 90)).toEqual({
            ok: true,
            parts: [
                { path: join(DIRECTORY, 'part-000.mp3'), startSeconds: 0, durationSeconds: 90.036 },
                { path: join(DIRECTORY, 'part-001.mp3'), startSeconds: 90.036, durationSeconds: 42.464 }
            ]
        });
        expect(run).toHaveBeenCalledWith(
            [
                '-hide_banner',
                '-nostdin',
                '-y',
                '-v',
                'error',
                '-i',
                VIDEO,
                '-vn',
                '-af',
                'aresample=first_pts=0',
                '-ac',
                '1',
                '-ar',
                '16000',
                '-c:a',
                'libmp3lame',
                '-b:a',
                '32k',
                '-f',
                'segment',
                '-segment_time',
                '90',
                '-segment_list',
                join(DIRECTORY, 'parts.csv'),
                '-segment_list_type',
                'csv',
                '-reset_timestamps',
                '1',
                join(DIRECTORY, 'part-%03d.mp3')
            ],
            undefined
        );
        expect(Array.from(parseSegmentList('bad\npart-000.mp3,1.5,4.0\npart-001.mp3,4.0,4.0\n').entries())).toEqual([
            ['part-000.mp3', { startSeconds: 1.5, durationSeconds: 2.5 }]
        ]);
    });

    it('passes the signal to ffmpeg', async () => {
        const run = runner({ code: 0, stderr: '' });
        const controller = new AbortController();
        await extractAudioParts(VIDEO, DIRECTORY, run, audioFiles(['part-000.mp3']), controller.signal);
        expect(run.mock.calls[0]?.[1]).toBe(controller.signal);
    });

    it('says it failed when ffmpeg ends with an error or could not be run, without looking at the folder', async () => {
        const files = audioFiles(['part-000.mp3']);
        expect(await extractAudioParts(VIDEO, DIRECTORY, runner({ code: 1, stderr: 'boom' }), files)).toEqual({ ok: false, reason: 'extract-failed' });
        expect(await extractAudioParts(VIDEO, DIRECTORY, runner({ code: null, stderr: 'ENOENT' }), files)).toEqual({ ok: false, reason: 'extract-failed' });
        expect(files.list).not.toHaveBeenCalled();
    });

    it('says there is no audio when ffmpeg made no part', async () => {
        expect(await extractAudioParts(VIDEO, DIRECTORY, runner({ code: 0, stderr: '' }), audioFiles(['notes.txt']))).toEqual({ ok: false, reason: 'no-audio' });
    });
});

describe('cutting the audio at its pauses', () => {
    const DIRECTORY = join('/tmp', 'work');
    const PCM = new Uint8Array([1, 2, 3, 4]);

    function folder(names: string[], pcm: Uint8Array = PCM): AudioFiles {
        return {
            makeDirectory: vi.fn(() => {
                return DIRECTORY;
            }),
            list: vi.fn(() => {
                return names;
            }),
            read: vi.fn(() => {
                return pcm;
            }),
            size: vi.fn(() => {
                return 0;
            }),
            remove: vi.fn()
        };
    }

    describe('decodeSpeechAudio', () => {
        const DECODE = ['-hide_banner', '-nostdin', '-y', '-v', 'error', '-i', VIDEO, '-vn', '-af', 'aresample=first_pts=0,highpass=f=250,lowpass=f=3500', '-ac', '1', '-ar', '16000', '-f', 's16le', join(DIRECTORY, 'speech.pcm')];

        it('asks ffmpeg for the audio in the band of the voice as mono 16-bit PCM at 16 kHz, and reads it', async () => {
            const run = runner({ code: 0, stderr: '' });
            const files = folder(['speech.pcm']);
            const controller = new AbortController();
            expect(await decodeSpeechAudio(VIDEO, DIRECTORY, run, files, controller.signal)).toEqual({ ok: true, pcm: PCM });
            expect(run.mock.calls).toEqual([[DECODE, controller.signal]]);
            expect(files.list).toHaveBeenCalledWith(DIRECTORY);
            expect(files.read).toHaveBeenCalledWith(join(DIRECTORY, 'speech.pcm'));
        });

        it('says it failed when ffmpeg ends with an error or could not be run, without reading anything', async () => {
            const files = folder(['speech.pcm']);
            expect(await decodeSpeechAudio(VIDEO, DIRECTORY, runner({ code: 1, stderr: 'boom' }), files)).toEqual({ ok: false, reason: 'extract-failed' });
            expect(await decodeSpeechAudio(VIDEO, DIRECTORY, runner({ code: null, stderr: 'ENOENT' }), files)).toEqual({ ok: false, reason: 'extract-failed' });
            expect(files.read).not.toHaveBeenCalled();
        });

        it('says there is no audio when ffmpeg wrote no file', async () => {
            const files = folder(['notes.txt']);
            expect(await decodeSpeechAudio(VIDEO, DIRECTORY, runner({ code: 0, stderr: '' }), files)).toEqual({ ok: false, reason: 'no-audio' });
            expect(files.read).not.toHaveBeenCalled();
        });

        it('says there is no audio when the file it wrote is empty', async () => {
            expect(await decodeSpeechAudio(VIDEO, DIRECTORY, runner({ code: 0, stderr: '' }), folder(['speech.pcm'], new Uint8Array(0)))).toEqual({ ok: false, reason: 'no-audio' });
        });
    });

    describe('extractAudioPieces', () => {
        const MP3 = ['-hide_banner', '-nostdin', '-y', '-v', 'error', '-i', VIDEO, '-vn', '-af', 'aresample=first_pts=0', '-ac', '1', '-ar', '16000', '-c:a', 'libmp3lame', '-b:a', '32k'];

        it('asks ffmpeg for mono 16 kHz MP3 pieces cut at the times, to the millisecond, and gives their paths in order', async () => {
            const run = runner({ code: 0, stderr: '' });
            const files = folder(['piece-0002.mp3', 'speech.pcm', 'piece-0000.mp3', 'piece-0001.mp3', 'part-000.mp3', 'piece-x.mp3']);
            const controller = new AbortController();
            expect(await extractAudioPieces(VIDEO, DIRECTORY, [3.5, 7.12345], run, files, controller.signal)).toEqual({
                ok: true,
                paths: [join(DIRECTORY, 'piece-0000.mp3'), join(DIRECTORY, 'piece-0001.mp3'), join(DIRECTORY, 'piece-0002.mp3')]
            });
            expect(run.mock.calls).toEqual([[[...MP3, '-f', 'segment', '-segment_times', '3.500,7.123', '-reset_timestamps', '1', join(DIRECTORY, 'piece-%04d.mp3')], controller.signal]]);
            expect(files.list).toHaveBeenCalledWith(DIRECTORY);
        });

        it('writes a single piece, with no segment muxer, when there is no time to cut at', async () => {
            const run = runner({ code: 0, stderr: '' });
            expect(await extractAudioPieces(VIDEO, DIRECTORY, [], run, folder(['piece-0000.mp3']))).toEqual({ ok: true, paths: [join(DIRECTORY, 'piece-0000.mp3')] });
            expect(run.mock.calls).toEqual([[[...MP3, '-f', 'mp3', join(DIRECTORY, 'piece-0000.mp3')], undefined]]);
        });

        it('says it failed when ffmpeg ends with an error or could not be run, without looking at the folder', async () => {
            const files = folder(['piece-0000.mp3', 'piece-0001.mp3']);
            expect(await extractAudioPieces(VIDEO, DIRECTORY, [3.5], runner({ code: 1, stderr: 'boom' }), files)).toEqual({ ok: false, reason: 'extract-failed' });
            expect(await extractAudioPieces(VIDEO, DIRECTORY, [3.5], runner({ code: null, stderr: 'ENOENT' }), files)).toEqual({ ok: false, reason: 'extract-failed' });
            expect(files.list).not.toHaveBeenCalled();
        });

        it.each([
            ['fewer', ['piece-0000.mp3']],
            ['more', ['piece-0000.mp3', 'piece-0001.mp3', 'piece-0002.mp3']],
            ['no', []]
        ])('says it failed when ffmpeg made %s pieces than there are cuts plus one', async (_name, names) => {
            expect(await extractAudioPieces(VIDEO, DIRECTORY, [3.5], runner({ code: 0, stderr: '' }), folder(names))).toEqual({ ok: false, reason: 'extract-failed' });
        });
    });
});

describe('createFfmpegRunner', () => {
    const NODE = process.execPath;
    const RUN = (run: FfmpegRunner, args: string[], signal?: AbortSignal): Promise<FfmpegResult> => {
        return run(args, signal);
    };

    it('writes the command, each line of the error output (the statistics as progress) and the code to its own log of each run', async () => {
        const writers = [createFakeLogWriter(), createFakeLogWriter()];
        let opened = 0;
        const openLog = vi.fn(() => {
            const writer = writers[opened]?.writer;
            opened += 1;
            if (writer === undefined) {
                throw new Error('Too many runs');
            }
            return writer;
        });
        const args = ['-e', "process.stderr.write('Input #0\\nframe=1 fps=0\\rframe=2 fps=0\\nlast'); process.exit(2)"];
        await RUN(createFfmpegRunner(NODE, openLog), args);
        await RUN(createFfmpegRunner(NODE, openLog), ['-e', '']);
        expect(openLog).toHaveBeenCalledTimes(2);
        expect(writers[0]?.calls).toEqual([
            { method: 'command', program: NODE, args },
            { method: 'line', stream: 'stderr', text: 'Input #0' },
            { method: 'progress', stream: 'stderr', text: 'frame=1 fps=0' },
            { method: 'progress', stream: 'stderr', text: 'frame=2 fps=0' },
            { method: 'line', stream: 'stderr', text: 'last' },
            { method: 'exit', code: 2, signal: null }
        ]);
        expect(writers[1]?.calls).toEqual([
            { method: 'command', program: NODE, args: ['-e', ''] },
            { method: 'exit', code: 0, signal: null }
        ]);
    });

    it('writes the signal that ended an aborted run', async () => {
        const { writer, calls } = createFakeLogWriter();
        const controller = new AbortController();
        setTimeout(() => {
            controller.abort();
        }, 100);
        await RUN(createFfmpegRunner(NODE, () => {
            return writer;
        }), ['-e', 'setInterval(() => undefined, 1000)'], controller.signal);
        expect(calls.at(-1)).toEqual({ method: 'exit', code: null, signal: 'SIGTERM' });
    });

    it('writes why a program that is not there could not be started, and no end after it', async () => {
        const { writer, calls } = createFakeLogWriter();
        const missing = join(makeTempDir(), 'no-such-ffmpeg');
        await RUN(createFfmpegRunner(missing, () => {
            return writer;
        }), ['-version']);
        expect(calls).toEqual([
            { method: 'command', program: missing, args: ['-version'] },
            { method: 'failure', message: `could not start: spawn ${missing} ENOENT` }
        ]);
    });

    it('writes to the log of ffmpeg of the app by default', async () => {
        const hub = new LogHub({
            now: () => {
                return 1;
            }
        });
        const open = vi.spyOn(processLogs, 'open').mockImplementation((source) => {
            return hub.open(source);
        });
        await RUN(createFfmpegRunner(NODE), ['-e', "process.stderr.write('hi')"]);
        expect(open).toHaveBeenCalledWith('ffmpeg');
        expect(hub.snapshot('ffmpeg')).toEqual([
            { id: 1, at: 1, stream: 'command', text: `${NODE} -e process.stderr.write('hi')` },
            { id: 2, at: 1, stream: 'stderr', text: 'hi' },
            { id: 3, at: 1, stream: 'event', text: 'exited with code 0' }
        ]);
        open.mockRestore();
    });

    it('runs the program with the arguments and gives its exit code and what it wrote to stderr', async () => {
        const run = createFfmpegRunner(process.execPath);
        expect(await run(['-e', "process.stderr.write('hello'); process.exit(3)"])).toEqual({ code: 3, stderr: 'hello' });
    });

    it('gives code 0 for a program that ends well', async () => {
        const run = createFfmpegRunner(process.execPath);
        expect(await run(['-e', "process.stderr.write('ok')"])).toEqual({ code: 0, stderr: 'ok' });
    });

    it('keeps only the end of a very long output', async () => {
        const run = createFfmpegRunner(process.execPath);
        const result = await run(['-e', "process.stderr.write('a'.repeat(300000) + 'END')"]);
        expect(result.stderr).toHaveLength(200000);
        expect(result.stderr.endsWith('aaEND')).toBe(true);
    });

    it('says it could not run a program that is not there', async () => {
        const run = createFfmpegRunner(join(makeTempDir(), 'no-such-ffmpeg'));
        const result = await run(['-version']);
        expect(result.code).toBeNull();
        expect(result.stderr).toContain('ENOENT');
    });

    it('ends the program when the signal is aborted', async () => {
        const run = createFfmpegRunner(process.execPath);
        const controller = new AbortController();
        const pending = run(['-e', 'setTimeout(() => undefined, 60000)'], controller.signal);
        setTimeout(() => {
            controller.abort();
        }, 100);
        expect((await pending).code).toBeNull();
    });

    it('returns immediately without spawning when the signal is already aborted', async () => {
        const openLog = vi.fn();
        const run = createFfmpegRunner(process.execPath, openLog);
        const marker = join(makeTempDir(), 'spawned.txt');
        const controller = new AbortController();
        controller.abort();
        const result = await run(['-e', `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran')`], controller.signal);
        expect(result).toEqual({ code: null, stderr: '' });
        expect(openLog).not.toHaveBeenCalled();
        expect(existsSync(marker)).toBe(false);
    });
});

describe('defaultAudioFiles', () => {
    it('makes a folder, lists and reads what is in it, and removes it with everything in it', () => {
        const directory = defaultAudioFiles.makeDirectory();
        expect(existsSync(directory)).toBe(true);
        expect(directory).toContain('pullwave-audio-');
        mkdirSync(join(directory, 'inner'));
        writeFileSync(join(directory, 'part-000.mp3'), Buffer.from([1, 2, 3]));
        expect(defaultAudioFiles.list(directory).sort()).toEqual(['inner', 'part-000.mp3']);
        expect(new Uint8Array(defaultAudioFiles.read(join(directory, 'part-000.mp3')))).toEqual(new Uint8Array([1, 2, 3]));
        expect(defaultAudioFiles.size(join(directory, 'part-000.mp3'))).toBe(3);
        expect(readFileSync(join(directory, 'part-000.mp3'))).toEqual(Buffer.from([1, 2, 3]));
        defaultAudioFiles.remove(directory);
        expect(existsSync(directory)).toBe(false);
    });

    it('does not fail to remove a folder that is not there', () => {
        const directory = join(makeTempDir(), 'gone');
        expect(() => {
            defaultAudioFiles.remove(directory);
        }).not.toThrow();
    });
});
