import { describe, expect, it, vi } from 'vitest';
import { buildAnkiAudioArgs, extractAnkiAudio } from '@main/services/ankiAudio';
import type { AudioFiles, FfmpegRunner } from '@main/services/audioExtractor';

function fakeFiles(bytes: Uint8Array): AudioFiles {
    return {
        makeDirectory: vi.fn(() => {
            return '/tmp/anki-test';
        }),
        list: vi.fn(() => {
            return [];
        }),
        read: vi.fn(() => {
            return bytes;
        }),
        size: vi.fn(() => {
            return bytes.byteLength;
        }),
        remove: vi.fn()
    };
}

describe('ankiAudio', () => {
    it('builds ffmpeg args with clamped start padding and mp3/opus codecs', () => {
        const mp3 = buildAnkiAudioArgs('/video.mp4', '/out.mp3', 0.1, 2.5, 300, 'mp3');
        expect(mp3).toEqual([
            '-hide_banner',
            '-nostdin',
            '-y',
            '-v',
            'error',
            '-threads',
            '2',
            '-ss',
            '0',
            '-i',
            '/video.mp4',
            '-t',
            '2.8',
            '-vn',
            '-sn',
            '-dn',
            '-c:a',
            'libmp3lame',
            '-b:a',
            '128k',
            '-ac',
            '1',
            '/out.mp3'
        ]);

        const opus = buildAnkiAudioArgs('/video.mp4', '/out.opus', 10, 12, 200, 'opus');
        expect(opus).toContain('libopus');
        expect(opus).toContain('9.8');
        expect(opus).toContain('2.4');

        const clamped = buildAnkiAudioArgs('/video.mp4', '/out.mp3', 100, 102, 60000, 'mp3');
        expect(clamped).toContain('98');
        expect(clamped).toContain('6');
    });

    it('rejects invalid time ranges', () => {
        expect(buildAnkiAudioArgs('/video.mp4', '/out.mp3', -1, 2, 0, 'mp3')).toBeNull();
        expect(buildAnkiAudioArgs('/video.mp4', '/out.mp3', 5, 5, 0, 'mp3')).toBeNull();
        expect(buildAnkiAudioArgs('/video.mp4', '/out.mp3', 5, 3, 0, 'mp3')).toBeNull();
    });

    it('extracts audio to base64 and cleans up the temporary directory', async () => {
        const files = fakeFiles(new Uint8Array([1, 2, 3, 4]));
        const run = vi.fn<FfmpegRunner>(async () => {
            return { code: 0, stderr: '' };
        });

        const result = await extractAnkiAudio({
            videoPath: '/anime/ep1.mp4',
            startSeconds: 10,
            endSeconds: 12,
            paddingMs: 200,
            format: 'mp3',
            run,
            files,
            newId: () => {
                return 'clip-1';
            }
        });

        expect(result).toEqual({
            ok: true,
            media: { filename: 'pullwave-clip-1.mp3', data: Buffer.from([1, 2, 3, 4]).toString('base64') },
            mime: 'audio/mpeg'
        });
        expect(files.remove).toHaveBeenCalledWith('/tmp/anki-test');
    });

    it('handles missing ffmpeg, non-zero exit codes, and invalid ranges', async () => {
        const files = fakeFiles(new Uint8Array([1, 2]));
        const missing = await extractAnkiAudio({
            videoPath: '/anime/ep1.mp4',
            startSeconds: 1,
            endSeconds: 2,
            paddingMs: 0,
            format: 'mp3',
            run: async () => {
                return { code: null, stderr: '' };
            },
            files
        });
        expect(missing).toEqual({ ok: false, reason: 'no-ffmpeg' });

        const failed = await extractAnkiAudio({
            videoPath: '/anime/ep1.mp4',
            startSeconds: 1,
            endSeconds: 2,
            paddingMs: 0,
            format: 'mp3',
            run: async () => {
                return { code: 1, stderr: 'err' };
            },
            files
        });
        expect(failed).toEqual({ ok: false, reason: 'extract-failed' });

        const invalid = await extractAnkiAudio({
            videoPath: '/anime/ep1.mp4',
            startSeconds: 2,
            endSeconds: 1,
            paddingMs: 0,
            format: 'mp3',
            run: async () => {
                return { code: 0, stderr: '' };
            },
            files
        });
        expect(invalid).toEqual({ ok: false, reason: 'invalid-range' });
        expect(files.makeDirectory).toHaveBeenCalledTimes(2);
    });
});
