import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { isFullyAbsolutePath, synthesizeWordAudio } from '@main/services/ankiWordAudio';

describe('ankiWordAudio', () => {
    it('returns disabled or empty cleanly without invoking helpers', async () => {
        expect(
            await synthesizeWordAudio({
                text: '猫',
                source: 'none',
                voicevoxDir: '',
                voicevoxStyleId: 8,
                format: 'mp3',
                getOpenAiToken: () => {
                    return null;
                },
                getFfmpegRunner: () => {
                    return null;
                }
            })
        ).toEqual({ ok: false, reason: 'disabled' });

        expect(
            await synthesizeWordAudio({
                text: '   ',
                source: 'openai-tts',
                voicevoxDir: '',
                voicevoxStyleId: 8,
                format: 'mp3',
                getOpenAiToken: () => {
                    return 'key';
                },
                getFfmpegRunner: () => {
                    return null;
                }
            })
        ).toEqual({ ok: false, reason: 'empty' });
    });

    it('reports helper-missing when voicevox directory is missing, relative, or a symlink', async () => {
        expect(
            await synthesizeWordAudio({
                text: '猫',
                source: 'voicevox',
                voicevoxDir: '/nonexistent/voicevox-dir',
                voicevoxStyleId: 8,
                format: 'mp3',
                getOpenAiToken: () => {
                    return null;
                },
                getFfmpegRunner: () => {
                    return null;
                }
            })
        ).toEqual({ ok: false, reason: 'helper-missing' });

        expect(
            await synthesizeWordAudio({
                text: '猫',
                source: 'voicevox',
                voicevoxDir: 'relative/voicevox-dir',
                voicevoxStyleId: 8,
                format: 'mp3',
                getOpenAiToken: () => {
                    return null;
                },
                getFfmpegRunner: () => {
                    return null;
                }
            })
        ).toEqual({ ok: false, reason: 'helper-missing' });

        const root = mkdtempSync(join(tmpdir(), 'pullwave-vv-test-'));
        const linkPath = join(root, 'tts-link');
        try {
            symlinkSync(root, linkPath);
            expect(
                await synthesizeWordAudio({
                    text: '猫',
                    source: 'voicevox',
                    voicevoxDir: linkPath,
                    voicevoxStyleId: 8,
                    format: 'mp3',
                    getOpenAiToken: () => {
                        return null;
                    },
                    getFfmpegRunner: () => {
                        return null;
                    }
                })
            ).toEqual({ ok: false, reason: 'helper-missing' });
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });

    it('synthesizes audio via OpenAI TTS when token is available and reports missing token', async () => {
        expect(
            await synthesizeWordAudio({
                text: '猫',
                source: 'openai-tts',
                voicevoxDir: '',
                voicevoxStyleId: 8,
                format: 'mp3',
                getOpenAiToken: () => {
                    return null;
                },
                getFfmpegRunner: () => {
                    return null;
                }
            })
        ).toEqual({ ok: false, reason: 'no-token' });

        const fetchImpl = vi.fn(async () => {
            return new Response(new Uint8Array([9, 8, 7]), { status: 200, headers: { 'Content-Type': 'audio/mpeg' } });
        });
        const result = await synthesizeWordAudio({
            text: '猫',
            source: 'openai-tts',
            voicevoxDir: '',
            voicevoxStyleId: 8,
            format: 'mp3',
            getOpenAiToken: () => {
                return '  sk-test  ';
            },
            getFfmpegRunner: () => {
                return null;
            },
            fetchImpl,
            newId: () => {
                return 'w1';
            }
        });

        expect(result).toEqual({
            ok: true,
            media: { filename: 'pullwave-word-w1.mp3', data: Buffer.from([9, 8, 7]).toString('base64') },
            mime: 'audio/mpeg'
        });
        expect(fetchImpl).toHaveBeenCalledTimes(1);
        expect(fetchImpl).toHaveBeenCalledWith('https://api.openai.com/v1/audio/speech', {
            method: 'POST',
            redirect: 'error',
            headers: {
                Authorization: 'Bearer sk-test',
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                model: 'gpt-4o-mini-tts',
                voice: 'alloy',
                input: '猫',
                response_format: 'mp3'
            }),
            signal: expect.any(AbortSignal)
        });
    });

    it('returns failed on HTTP error or oversized OpenAI TTS response', async () => {
        expect(
            await synthesizeWordAudio({
                text: '猫',
                source: 'openai-tts',
                voicevoxDir: '',
                voicevoxStyleId: 8,
                format: 'mp3',
                getOpenAiToken: () => {
                    return 'sk-test';
                },
                getFfmpegRunner: () => {
                    return null;
                },
                fetchImpl: vi.fn(async () => {
                    return new Response('nope', { status: 500 });
                })
            })
        ).toEqual({ ok: false, reason: 'failed' });
    });

    it('rejects Windows drive-relative root paths in isFullyAbsolutePath', () => {
        expect(isFullyAbsolutePath('C:\\voicevox', 'win32')).toBe(true);
        expect(isFullyAbsolutePath('D:/voicevox', 'win32')).toBe(true);
        expect(isFullyAbsolutePath('\\\\server\\share\\vv', 'win32')).toBe(true);
        expect(isFullyAbsolutePath('\\voicevox', 'win32')).toBe(false);
        expect(isFullyAbsolutePath('/voicevox', 'win32')).toBe(false);
        expect(isFullyAbsolutePath('/opt/voicevox', 'linux')).toBe(true);
        expect(isFullyAbsolutePath('opt/voicevox', 'linux')).toBe(false);
    });

    it('uses an external bundled voicevoxHelperPath when valid and rejects symlinked helpers or directories', async () => {
        const root = mkdtempSync(join(tmpdir(), 'pullwave-vv-ext-'));
        const helper = join(root, 'fake-helper.sh');
        const link = join(root, 'link-helper.sh');
        const dirLink = join(root, 'dir-link');
        try {
            writeFileSync(helper, '#!/usr/bin/env bash\nprintf "RIFFfake" > "$4"\n');
            chmodSync(helper, 0o755);
            symlinkSync(helper, link);
            symlinkSync(root, dirLink);

            const blockedDir = await synthesizeWordAudio({
                text: '猫',
                source: 'voicevox',
                voicevoxDir: dirLink,
                voicevoxHelperPath: helper,
                voicevoxStyleId: 8,
                format: 'mp3',
                platform: 'linux',
                getOpenAiToken: () => {
                    return null;
                },
                getFfmpegRunner: () => {
                    return null;
                }
            });
            expect(blockedDir).toEqual({ ok: false, reason: 'helper-missing' });

            const blocked = await synthesizeWordAudio({
                text: '猫',
                source: 'voicevox',
                voicevoxDir: root,
                voicevoxHelperPath: link,
                voicevoxStyleId: 8,
                format: 'mp3',
                platform: 'linux',
                getOpenAiToken: () => {
                    return null;
                },
                getFfmpegRunner: () => {
                    return null;
                }
            });
            expect(blocked).toEqual({ ok: false, reason: 'helper-missing' });

            if (process.platform !== 'win32') {
                const ok = await synthesizeWordAudio({
                    text: '猫',
                    source: 'voicevox',
                    voicevoxDir: root,
                    voicevoxHelperPath: helper,
                    voicevoxStyleId: 8,
                    format: 'mp3',
                    platform: 'linux',
                    newId: () => {
                        return 'ext1';
                    },
                    getOpenAiToken: () => {
                        return null;
                    },
                    getFfmpegRunner: () => {
                        return null;
                    }
                });
                expect(ok).toEqual({
                    ok: true,
                    media: { filename: 'pullwave-word-ext1.wav', data: Buffer.from('RIFFfake').toString('base64') },
                    mime: 'audio/wav'
                });
            }
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });
});
