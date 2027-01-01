import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { AnimeJob } from '@shared/anime';
import { DEFAULT_SETTINGS, IPC } from '@shared/constants';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { CLEARANCE_FILE, createAnimeRuntime, fetchSubtitleText, REMOVE_RETRY_MS, SUBTITLE_FETCH_TIMEOUT_MS, type AnimeRuntime, type AnimeRuntimeOptions } from '@main/animeRuntime';
import { DatabaseSync } from 'node:sqlite';
import { AnimeDb } from '@main/services/animeDb';
import { BinaryResolver } from '@main/services/binaryResolver';
import type { AudioFiles, FfmpegRunner } from '@main/services/audioExtractor';
import type { LlmFetch } from '@main/services/llmProviders';
import { cleanTempDirs, makeTempDir } from '../helpers/tempDir';
import { pcmOf, silence, tone } from '../helpers/speechPcm';
import { PROMPT_TOKENS, systemPromptFor } from '@main/services/subtitleTranslator';

const opened: AnimeRuntime[] = [];

function open(given: AnimeRuntimeOptions): AnimeRuntime | null {
    const runtime = createAnimeRuntime({ downloadStartGapMs: 0, ...given });
    if (runtime) {
        opened.push(runtime);
    }
    return runtime;
}

afterEach(() => {
    opened.splice(0).forEach((runtime) => {
        runtime.db.close();
    });
    cleanTempDirs();
});

const NO_PROGRAMS = {
    pathOf: () => {
        return null;
    },
    expectedPathOf: () => {
        return null;
    }
};

function options(overrides: Partial<AnimeRuntimeOptions> = {}) {
    const root = makeTempDir();
    const send = vi.fn();
    const base: AnimeRuntimeOptions = {
        platform: process.platform,
        dataDir: join(root, 'data'),
        scriptsDir: join(root, 'resources', 'ani-scripts'),
        defaultDownloadDir: join(root, 'Downloads'),
        systemLocale: 'en-US',
        programs: NO_PROGRAMS,
        resolver: new BinaryResolver(NO_PROGRAMS),
        getSettings: () => {
            return DEFAULT_SETTINGS;
        },
        scheduleUrl: 'http://127.0.0.1:1/graphql',
        coverFallbackUrl: 'http://127.0.0.1:1',
        send
    };
    return { root, send, options: { ...base, ...overrides } };
}

async function flush(): Promise<void> {
    await new Promise((resolve) => {
        setTimeout(resolve, 20);
    });
}

describe('createAnimeRuntime', () => {
    it('does not exist where the section is not available', () => {
        expect(open(options({ platform: 'darwin' }).options)).toBeNull();
        expect(open(options({ platform: 'freebsd' }).options)).toBeNull();
    });

    it('exists on Linux and on Windows', () => {
        expect(open(options({ platform: 'linux' }).options)).not.toBeNull();
        expect(open(options({ platform: 'win32' }).options)).not.toBeNull();
    });

    it('creates the library under the data folder', () => {
        const { root, options: given } = options();
        const runtime = open(given);
        expect(runtime).not.toBeNull();
        expect(existsSync(join(root, 'data', 'anime', 'anime.db'))).toBe(true);
        expect(runtime?.db.list()).toEqual([]);
    });

    it('fails what was left unfinished by the previous run', () => {
        const { root, options: given } = options();
        const path = join(root, 'data', 'anime', 'anime.db');
        const previous = new AnimeDb(path);
        const episode = previous.ensureEpisode(previous.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 1 }).id, '1');
        previous.close();

        const runtime = open(given);
        expect(runtime?.db.getEpisode(episode.id)).toMatchObject({ status: 'error', error: { code: 'UNKNOWN' } });
    });

    it('shows again in the downloads the episodes that were paused, which can be cancelled', () => {
        const { root, options: given } = options();
        const path = join(root, 'data', 'anime', 'anime.db');
        const previous = new AnimeDb(path);
        const anime = previous.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 1 });
        const episode = previous.ensureEpisode(anime.id, '1');
        previous.markPaused(episode.id);
        previous.close();

        const runtime = open(given);
        expect(runtime?.queue.list()).toEqual([
            { episodeId: episode.id, animeId: anime.id, animeTitle: 'Naruto', episode: '1', status: 'paused', percent: 0, speed: '', eta: '', error: null, parts: null, postProcess: null, postProcessSteps: [] }
        ]);
        runtime?.queue.cancel(episode.id);
        expect(runtime?.db.getEpisode(episode.id)?.status).toBe('cancelled');
    });

    it('restores failed auto-retry episodes on startup, defers retries while migrating and emits updates when stopped', async () => {
        const { root, send, options: given } = options();
        const path = join(root, 'data', 'anime', 'anime.db');
        const previous = new AnimeDb(path);
        const anime = previous.upsertAnime({ title: 'Heavy Knight', query: 'heavy knight', searchIndex: 1 });
        const episode = previous.ensureEpisode(anime.id, '24');
        previous.enableAutoRetry(episode.id);
        const nextAt = Date.now() + 3_600_000;
        previous.scheduleAutoRetry(episode.id, 1, nextAt);
        previous.markFailed(episode.id, 'error', { code: 'NETWORK', raw: 'offline' });
        previous.close();

        const runtime = open(given);
        expect(runtime?.queue.list()).toEqual([
            {
                episodeId: episode.id,
                animeId: anime.id,
                animeTitle: 'Heavy Knight',
                episode: '24',
                status: 'error',
                percent: 0,
                speed: '',
                eta: '',
                error: { code: 'NETWORK', raw: 'offline' },
                parts: null,
                postProcess: null,
                postProcessSteps: [],
                autoRetry: { nextAt, attempt: 1, max: 24 }
            }
        ]);

        runtime?.queue.stopAutoRetry(episode.id);
        expect(runtime?.queue.list()[0]?.autoRetry).toBeUndefined();
        expect(runtime?.db.getAutoRetry(episode.id)).toBeNull();
        expect(send).toHaveBeenCalledWith(IPC.eventAnimeJob, {
            episodeId: episode.id,
            animeId: anime.id,
            animeTitle: 'Heavy Knight',
            episode: '24',
            status: 'error',
            percent: 0,
            speed: '',
            eta: '',
            error: { code: 'NETWORK', raw: 'offline' },
            parts: null,
            postProcess: null,
            postProcessSteps: []
        });

        let releasePicker: (value: string | null) => void = () => {
            return undefined;
        };
        const migrationSetup = options({
            chooseMigrationFolder: () => {
                return new Promise<string | null>((resolve) => {
                    releasePicker = resolve;
                });
            }
        });
        const migrationDb = new AnimeDb(join(migrationSetup.root, 'data', 'anime', 'anime.db'));
        const migratingAnime = migrationDb.upsertAnime({ title: 'Heavy Knight', query: 'heavy knight', searchIndex: 1 });
        const dueEpisode = migrationDb.ensureEpisode(migratingAnime.id, '24');
        migrationDb.enableAutoRetry(dueEpisode.id);
        migrationDb.scheduleAutoRetry(dueEpisode.id, 1, Date.now() + 40);
        migrationDb.markFailed(dueEpisode.id, 'error', { code: 'NETWORK', raw: 'offline' });
        migrationDb.close();

        const migrationRuntime = open(migrationSetup.options);
        const migrating = migrationRuntime?.handlers.migrateFolder();
        await new Promise((resolve) => {
            setTimeout(resolve, 80);
        });
        expect(migrationRuntime?.queue.pendingCount()).toBe(0);
        expect(migrationRuntime?.queue.list()[0]?.status).toBe('error');
        expect((migrationRuntime?.db.getAutoRetry(dueEpisode.id)?.nextRetryAt ?? 0) > Date.now()).toBe(true);
        releasePicker(null);
        expect(await migrating).toEqual({ ok: false, reason: 'cancelled' });
        await migrationRuntime?.queue.shutdown(0);
    });

    it('throws away the half of a download that came from another source, which would be joined to the new one, and nothing else', () => {
        const { root, options: given } = options();
        const previous = new AnimeDb(join(root, 'data', 'anime', 'anime.db'));
        const add = (title: string, provider: string): string => {
            const anime = previous.upsertAnime({ title, query: title, searchIndex: 1, sourceId: `${title}-1`, sourceProvider: provider });
            previous.markPaused(previous.ensureEpisode(anime.id, '1').id);
            const folder = join(root, 'Downloads', 'Pullwave Anime', title, 'Episode 1');
            mkdirSync(folder, { recursive: true });
            [`${title} Episode 1.mp4.part`, `${title} Episode 1.mp4.ytdl`, `${title} Episode 1.mp4.part-Frag7.part`, `${title} Episode 1.mp4.video.mp4`, `${title} Episode 1.mp4.audio.mp4.part`, `${title} Episode 1.import-mine.vtt`].forEach((name) => {
                writeFileSync(join(folder, name), 'x');
            });
            return folder;
        };
        const old = add('Naruto', 'hianime.at');
        const current = add('Bleach', 'miruro.cx');
        previous.close();
        const script = join(root, 'ani-cli');
        writeFileSync(script, 'miruro_base="https://miruro.cx"\n');

        const runtime = open({ ...given, customScriptPath: () => { return script; } });

        expect(readdirSync(old)).toEqual(['Naruto Episode 1.import-mine.vtt']);
        expect(readdirSync(current)).toHaveLength(6);
        expect(runtime?.queue.list().map((job) => {
            return [job.animeTitle, job.status];
        })).toEqual([['Naruto', 'paused'], ['Bleach', 'paused']]);
    });

    it('serves the video and the subtitles of a downloaded episode only', () => {
        const runtime = open(options().options);
        const db = runtime?.db as AnimeDb;
        const anime = db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 1 });
        const done = db.ensureEpisode(anime.id, '1');
        const waiting = db.ensureEpisode(anime.id, '2');
        db.markDone(done.id, '/lib/Naruto/Naruto Episode 1.mp4', 10);

        expect(runtime?.media.resolve('episode', done.id, '')).toBe('/lib/Naruto/Naruto Episode 1.mp4');
        expect(runtime?.media.resolve('subtitle', done.id, '')).toBe(join('/lib/Naruto', 'Naruto Episode 1.vtt'));
        expect(runtime?.media.resolve('episode', waiting.id, '')).toBeNull();
        expect(runtime?.media.resolve('episode', 99, '')).toBeNull();
    });

    describe('subtitles', () => {
        function downloaded(extraFiles: Record<string, string> = {}) {
            const { root, options: given } = options();
            const folder = join(root, 'lib', 'Naruto');
            mkdirSync(folder, { recursive: true });
            const video = join(folder, 'Naruto Episode 1.mp4');
            writeFileSync(video, 'v');
            Object.entries(extraFiles).forEach(([name, text]) => {
                writeFileSync(join(folder, name), text);
            });
            return { root, folder, video, given };
        }

        function addEpisode(runtime: AnimeRuntime | null, video: string, number = '1') {
            const db = runtime?.db as AnimeDb;
            const anime = db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 1 });
            const episode = db.ensureEpisode(anime.id, number);
            db.markDone(episode.id, video, 1);
            return episode;
        }

        it('serves the subtitle of the episode that was asked for, and no file outside of them', () => {
            const { folder, video, given } = downloaded({ 'Naruto Episode 1.vtt': 'a', 'Naruto Episode 1.subtitle-Japanese.vtt': 'ja' });
            const runtime = open(given);
            const episode = addEpisode(runtime, video);
            expect(runtime?.media.resolve('subtitle', episode.id, '')).toBe(join(folder, 'Naruto Episode 1.vtt'));
            expect(runtime?.media.resolve('subtitle', episode.id, 'subtitle-Japanese')).toBe(join(folder, 'Naruto Episode 1.subtitle-Japanese.vtt'));
            expect(runtime?.media.resolve('subtitle', episode.id, 'subtitle-Korean')).toBeNull();
            expect(runtime?.media.resolve('subtitle', episode.id, '../Naruto Episode 1')).toBeNull();
            expect(runtime?.media.resolve('episode', episode.id, 'subtitle-Japanese')).toBe(video);
        });

        it('lists the subtitles of a downloaded episode', () => {
            const { video, given } = downloaded({ 'Naruto Episode 1.vtt': 'a', 'Naruto Episode 1.subtitle-Japanese.vtt': 'ja' });
            const runtime = open(given);
            const episode = addEpisode(runtime, video);
            expect(runtime?.handlers.subtitles.list(episode.id)).toEqual([
                { id: '', label: 'Default', kind: 'default' },
                { id: 'subtitle-Japanese', label: 'Japanese', kind: 'source' }
            ]);
        });

        it('lists nothing for an episode that is not downloaded or does not exist', () => {
            const { given } = downloaded();
            const runtime = open(given);
            const db = runtime?.db as AnimeDb;
            const waiting = db.ensureEpisode(db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 1 }).id, '2');
            expect(runtime?.handlers.subtitles.list(waiting.id)).toEqual([]);
            expect(runtime?.handlers.subtitles.list(99)).toEqual([]);
        });

        it('loads the file the user chooses next to the video', async () => {
            const { root, folder, video, given } = downloaded();
            const source = join(root, 'ja.srt');
            writeFileSync(source, '1\n00:00:01,000 --> 00:00:02,000\nHi\n');
            const chooseSubtitleFile = vi.fn(async () => {
                return source;
            });
            const runtime = open({ ...given, chooseSubtitleFile });
            const episode = addEpisode(runtime, video);

            expect(await runtime?.handlers.subtitles.import(episode.id)).toEqual({
                ok: true,
                tracks: [{ id: 'import-ja', label: 'ja', kind: 'imported' }],
                imported: { id: 'import-ja', label: 'ja', kind: 'imported' }
            });
            expect(chooseSubtitleFile).toHaveBeenCalledTimes(1);
            expect(readFileSync(join(folder, 'Naruto Episode 1.import-ja.vtt'), 'utf-8')).toBe('WEBVTT\n\n1\n00:00:01.000 --> 00:00:02.000\nHi\n');
        });

        it('says an episode is missing when it is not downloaded or does not exist, without asking the source', async () => {
            const { given } = downloaded();
            const runtime = open(given);
            const db = runtime?.db as AnimeDb;
            const waiting = db.ensureEpisode(db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 1 }).id, '2');
            expect(await runtime?.handlers.subtitles.check(waiting.id)).toEqual({ ok: false, reason: 'missing' });
            expect(await runtime?.handlers.subtitles.check(99)).toEqual({ ok: false, reason: 'missing' });
        });

        it('does not load anything when no file picker is given, and for an episode that is not downloaded', async () => {
            const { folder, video, given } = downloaded();
            const runtime = open(given);
            const episode = addEpisode(runtime, video);
            expect(await runtime?.handlers.subtitles.import(episode.id)).toEqual({ ok: false, reason: 'cancelled' });
            expect(await runtime?.handlers.subtitles.import(99)).toEqual({ ok: false, reason: 'missing' });
            expect(existsSync(join(folder, 'Naruto Episode 1.import-ja.vtt'))).toBe(false);
        });

        describe('translating with a language model', () => {
            const SOURCE = 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHi\n';
            const TRANSLATED = 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHola\n';

            function openAiAnswer(): Response {
                return new Response(JSON.stringify({ choices: [{ message: { content: '[{"i":1,"text":"Hola"}]' } }] }), { status: 200 });
            }

            function translating(settings: Partial<typeof DEFAULT_SETTINGS>, token: string | null, llmFetch: LlmFetch = vi.fn(async () => {
                return openAiAnswer();
            })) {
                const downloadedFiles = downloaded({ 'Naruto Episode 1.vtt': SOURCE });
                const getLlmToken = vi.fn(() => {
                    return token;
                });
                const runtime = open({
                    ...downloadedFiles.given,
                    getSettings: () => {
                        return { ...DEFAULT_SETTINGS, translateModel: 'model-1', ...settings };
                    },
                    getLlmToken,
                    llmFetch
                });
                return { ...downloadedFiles, runtime, episode: addEpisode(runtime, downloadedFiles.video), getLlmToken, llmFetch, send: downloadedFiles.given.send as ReturnType<typeof vi.fn> };
            }

            it('translates the subtitle with the provider, model and token of the settings and saves it next to the video', async () => {
                const llmFetch = vi.fn(async () => {
                    return openAiAnswer();
                });
                const { runtime, episode, folder, getLlmToken } = translating({ translateProvider: 'openai' }, 'sk-1', llmFetch);
                expect(await runtime?.handlers.subtitles.translate({ episodeId: episode.id, trackId: null, language: 'Spanish' })).toEqual({
                    ok: true,
                    tracks: [
                        { id: '', label: 'Default', kind: 'default' },
                        { id: 'translated-Spanish', label: 'Spanish', kind: 'translated' }
                    ],
                    translated: { id: 'translated-Spanish', label: 'Spanish', kind: 'translated' }
                });
                expect(readFileSync(join(folder, 'Naruto Episode 1.translated-Spanish.vtt'), 'utf-8')).toBe(TRANSLATED);
                expect(getLlmToken).toHaveBeenCalledWith('openai');
                expect(llmFetch).toHaveBeenCalledTimes(1);
                const [url, init] = llmFetch.mock.calls[0] as unknown as [string, RequestInit];
                expect(url).toBe('https://api.openai.com/v1/chat/completions');
                expect(init.headers).toEqual({ 'Content-Type': 'application/json', Authorization: 'Bearer sk-1' });
                expect(JSON.parse(init.body as string)).toMatchObject({ model: 'model-1', messages: [{ role: 'system' }, { role: 'user', content: '[{"i":1,"source":"Hi"}]' }] });
            });

            it('tells the screen how it goes, from the line to the end', async () => {
                const { runtime, episode, send } = translating({}, 'sk-1');
                await runtime?.handlers.subtitles.translate({ episodeId: episode.id, trackId: null, language: 'Spanish' });
                const job = { episodeId: episode.id, language: 'Spanish', reason: null };
                expect(send.mock.calls.filter((call) => {
                    return call[0] === IPC.eventSubtitleTranslation;
                })).toEqual([
                    [IPC.eventSubtitleTranslation, { ...job, status: 'queued', done: 0, total: 0 }],
                    [IPC.eventSubtitleTranslation, { ...job, status: 'running', done: 0, total: 0 }],
                    [IPC.eventSubtitleTranslation, { ...job, status: 'running', done: 0, total: 1 }],
                    [IPC.eventSubtitleTranslation, { ...job, status: 'running', done: 1, total: 1 }],
                    [IPC.eventSubtitleTranslation, { ...job, status: 'done', done: 1, total: 1 }]
                ]);
            });

            it('answers the language of the anime subtitles and which episodes can be translated into it: downloaded, with a subtitle to start from and none in it', () => {
                const { runtime, episode, folder } = translating({ animeSubtitles: 'Spanish' }, 'sk-1');
                const db = runtime?.db as AnimeDb;
                const waiting = db.ensureEpisode(episode.animeId, '2');
                expect(runtime?.handlers.subtitles.translatable([episode.id, waiting.id, 99])).toEqual({ language: 'Spanish', episodeIds: [episode.id] });

                writeFileSync(join(folder, 'Naruto Episode 1.subtitle-Spanish.vtt'), SOURCE);
                expect(runtime?.handlers.subtitles.translatable([episode.id])).toEqual({ language: 'Spanish', episodeIds: [] });
            });

            it('follows the anime subtitles of the settings when they change, and the language of the app when they follow it or leave it to ani-cli', () => {
                const settings = { ...DEFAULT_SETTINGS, translateModel: 'model-1', animeSubtitles: 'Spanish' as const };
                const downloadedFiles = downloaded({ 'Naruto Episode 1.vtt': SOURCE, 'Naruto Episode 1.subtitle-Spanish.vtt': SOURCE });
                const runtime = open({
                    ...downloadedFiles.given,
                    getSettings: () => {
                        return settings;
                    }
                });
                const episode = addEpisode(runtime, downloadedFiles.video);
                expect(runtime?.handlers.subtitles.translatable([episode.id])).toEqual({ language: 'Spanish', episodeIds: [] });

                Object.assign(settings, { animeSubtitles: 'German' });
                expect(runtime?.handlers.subtitles.translatable([episode.id])).toEqual({ language: 'German', episodeIds: [episode.id] });

                Object.assign(settings, { animeSubtitles: 'Portuguese' });
                expect(runtime?.handlers.subtitles.translatable([episode.id])).toEqual({ language: 'Portuguese (Brazil)', episodeIds: [episode.id] });

                Object.assign(settings, { animeSubtitles: 'auto', language: 'pt' });
                expect(runtime?.handlers.subtitles.translatable([episode.id])).toEqual({ language: 'Portuguese (Brazil)', episodeIds: [episode.id] });

                Object.assign(settings, { animeSubtitles: 'default', language: 'ja' });
                expect(runtime?.handlers.subtitles.translatable([episode.id])).toEqual({ language: 'Japanese', episodeIds: [episode.id] });

                Object.assign(settings, { animeSubtitles: 'default', language: 'en' });
                expect(runtime?.handlers.subtitles.translatable([episode.id])).toEqual({ language: 'English', episodeIds: [episode.id] });
            });

            it('lists the translation while it waits for the provider, and nothing once it ended', async () => {
                let release: () => void = () => {
                    return undefined;
                };
                const llmFetch = vi.fn((): Promise<Response> => {
                    return new Promise((resolve) => {
                        release = () => {
                            resolve(openAiAnswer());
                        };
                    });
                });
                const { runtime, episode } = translating({}, 'sk-1', llmFetch);
                expect(runtime?.handlers.subtitles.jobs()).toEqual({ translations: [], generations: [] });

                const answer = runtime?.handlers.subtitles.translate({ episodeId: episode.id, trackId: null, language: 'Spanish' });
                await vi.waitFor(() => {
                    expect(llmFetch).toHaveBeenCalledTimes(1);
                });

                expect(runtime?.handlers.subtitles.jobs()).toEqual({
                    translations: [{ episodeId: episode.id, language: 'Spanish', status: 'running', done: 0, total: 1, reason: null }],
                    generations: []
                });
                release();
                await answer;
                expect(runtime?.handlers.subtitles.jobs()).toEqual({ translations: [], generations: [] });
            });

            describe('when the episode has the subtitle in that language already', () => {
                const OLD = 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHola de antes\n';

                function withTranslation() {
                    const llmFetch = vi.fn(async () => {
                        return openAiAnswer();
                    });
                    const getLlmToken = vi.fn(() => {
                        return 'sk-1';
                    });
                    const { folder, video, given } = downloaded({ 'Naruto Episode 1.vtt': SOURCE, 'Naruto Episode 1.translated-Spanish.vtt': OLD });
                    const runtime = open({ ...given, getSettings: () => { return { ...DEFAULT_SETTINGS, translateModel: 'model-1' }; }, getLlmToken, llmFetch });
                    return { runtime, episode: addEpisode(runtime, video), folder, llmFetch, getLlmToken, send: given.send as ReturnType<typeof vi.fn> };
                }

                it('skips it: it asks the provider for nothing, and the file it has is not touched', async () => {
                    const { runtime, episode, folder, llmFetch, getLlmToken } = withTranslation();
                    expect(await runtime?.handlers.subtitles.translate({ episodeId: episode.id, trackId: null, language: 'Spanish' })).toEqual({ ok: false, reason: 'exists' });
                    expect(llmFetch).not.toHaveBeenCalled();
                    expect(getLlmToken).not.toHaveBeenCalled();
                    expect(readFileSync(join(folder, 'Naruto Episode 1.translated-Spanish.vtt'), 'utf-8')).toBe(OLD);
                });

                it('tells the screen the episode was skipped, with the reason', async () => {
                    const { runtime, episode, send } = withTranslation();
                    await runtime?.handlers.subtitles.translate({ episodeId: episode.id, trackId: null, language: 'Spanish' });
                    const job = { episodeId: episode.id, language: 'Spanish', done: 0, total: 0 };
                    expect(send.mock.calls.filter((call) => {
                        return call[0] === IPC.eventSubtitleTranslation;
                    })).toEqual([
                        [IPC.eventSubtitleTranslation, { ...job, status: 'queued', reason: null }],
                        [IPC.eventSubtitleTranslation, { ...job, status: 'running', reason: null }],
                        [IPC.eventSubtitleTranslation, { ...job, status: 'skipped', reason: 'exists' }]
                    ]);
                });

                it('replaces it when the request says to: the provider is asked and the file is written again', async () => {
                    const { runtime, episode, folder, llmFetch, send } = withTranslation();
                    expect(await runtime?.handlers.subtitles.translate({ episodeId: episode.id, trackId: null, language: 'Spanish', replace: true })).toMatchObject({ ok: true, translated: { id: 'translated-Spanish' } });
                    expect(llmFetch).toHaveBeenCalledTimes(1);
                    expect(readFileSync(join(folder, 'Naruto Episode 1.translated-Spanish.vtt'), 'utf-8')).toBe('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHola\n');
                    const statuses = send.mock.calls.filter((call) => {
                        return call[0] === IPC.eventSubtitleTranslation;
                    }).map((call) => {
                        return (call[1] as { status: string }).status;
                    });
                    expect(statuses[statuses.length - 1]).toBe('done');
                    expect(statuses).not.toContain('skipped');
                });

                it('still translates it into a language the episode does not have', async () => {
                    const { runtime, episode, folder, llmFetch } = withTranslation();
                    expect(await runtime?.handlers.subtitles.translate({ episodeId: episode.id, trackId: null, language: 'German' })).toMatchObject({ ok: true, translated: { id: 'translated-German' } });
                    expect(llmFetch).toHaveBeenCalledTimes(1);
                    expect(readFileSync(join(folder, 'Naruto Episode 1.translated-Spanish.vtt'), 'utf-8')).toBe(OLD);
                    expect(existsSync(join(folder, 'Naruto Episode 1.translated-German.vtt'))).toBe(true);
                });
            });

            it.each([
                ['default', undefined],
                ['low', 'low'],
                ['medium', 'medium'],
                ['high', 'high']
            ] as const)('asks the model for the thinking level of the settings (%s)', async (translateThinkingLevel, effort) => {
                const llmFetch = vi.fn(async () => {
                    return openAiAnswer();
                });
                const { runtime, episode } = translating({ translateThinkingLevel }, 'sk-1', llmFetch);
                await runtime?.handlers.subtitles.translate({ episodeId: episode.id, trackId: null, language: 'Spanish' });
                const [, init] = llmFetch.mock.calls[0] as unknown as [string, RequestInit];
                expect((JSON.parse(init.body as string) as { reasoning_effort?: string }).reasoning_effort).toBe(effort);
            });

            it('uses the address of the settings instead of the one of the provider', async () => {
                const llmFetch = vi.fn(async () => {
                    return openAiAnswer();
                });
                const { runtime, episode } = translating({ translateProvider: 'custom', translateBaseUrl: 'http://localhost:1234/v1' }, 'k', llmFetch);
                await runtime?.handlers.subtitles.translate({ episodeId: episode.id, trackId: null, language: 'Spanish' });
                expect((llmFetch.mock.calls[0] as unknown as [string])[0]).toBe('http://localhost:1234/v1/chat/completions');
            });

            it.each([
                ['has no token', {}, null, 'no-token'],
                ['has no model', { translateModel: '' }, 'sk-1', 'no-model'],
                ['is a provider of one\'s own with no address', { translateProvider: 'custom' as const, translateBaseUrl: '' }, 'sk-1', 'no-address']
            ] as const)('says the settings lack something when the provider %s, and asks nothing', async (_name, settings, token, reason) => {
                const llmFetch = vi.fn(async () => {
                    return openAiAnswer();
                });
                const { runtime, episode, folder } = translating(settings, token, llmFetch);
                expect(await runtime?.handlers.subtitles.translate({ episodeId: episode.id, trackId: null, language: 'Spanish' })).toEqual({ ok: false, reason });
                expect(llmFetch).not.toHaveBeenCalled();
                expect(existsSync(join(folder, 'Naruto Episode 1.translated-Spanish.vtt'))).toBe(false);
            });

            it('says there is no token when no way to get one is given', async () => {
                const { given, video } = downloaded({ 'Naruto Episode 1.vtt': SOURCE });
                const runtime = open({ ...given, getSettings: () => { return { ...DEFAULT_SETTINGS, translateModel: 'model-1' }; } });
                const episode = addEpisode(runtime, video);
                expect(await runtime?.handlers.subtitles.translate({ episodeId: episode.id, trackId: null, language: 'Spanish' })).toEqual({ ok: false, reason: 'no-token' });
            });

            it('gives what the provider said when it fails', async () => {
                const llmFetch = vi.fn(async () => {
                    return new Response('bad key', { status: 401 });
                });
                const { runtime, episode, folder } = translating({}, 'sk-1', llmFetch);
                expect(await runtime?.handlers.subtitles.translate({ episodeId: episode.id, trackId: null, language: 'Spanish' })).toEqual({
                    ok: false,
                    reason: 'failed',
                    error: { code: 'INVALID_TOKEN', raw: 'bad key' }
                });
                expect(existsSync(join(folder, 'Naruto Episode 1.translated-Spanish.vtt'))).toBe(false);
            });

            it('says an episode is missing when it is not downloaded or does not exist, without asking the model', async () => {
                const llmFetch = vi.fn(async () => {
                    return openAiAnswer();
                });
                const { runtime } = translating({}, 'sk-1', llmFetch);
                const db = runtime?.db as AnimeDb;
                const waiting = db.ensureEpisode(db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 1 }).id, '2');
                expect(await runtime?.handlers.subtitles.translate({ episodeId: waiting.id, trackId: null, language: 'Spanish' })).toEqual({ ok: false, reason: 'missing' });
                expect(await runtime?.handlers.subtitles.translate({ episodeId: 99, trackId: null, language: 'Spanish' })).toEqual({ ok: false, reason: 'missing' });
                expect(llmFetch).not.toHaveBeenCalled();
            });

            it('says an episode that is being translated is busy', async () => {
                let release: (response: Response) => void = () => {
                    return undefined;
                };
                let markStarted: () => void = () => {
                    return undefined;
                };
                const started = new Promise<void>((resolve) => {
                    markStarted = resolve;
                });
                const llmFetch = vi.fn(() => {
                    markStarted();
                    return new Promise<Response>((resolve) => {
                        release = resolve;
                    });
                });
                const { runtime, episode } = translating({}, 'sk-1', llmFetch);
                const first = runtime?.handlers.subtitles.translate({ episodeId: episode.id, trackId: null, language: 'Spanish' });
                expect(await runtime?.handlers.subtitles.translate({ episodeId: episode.id, trackId: null, language: 'German' })).toEqual({ ok: false, reason: 'busy' });
                await started;
                release(openAiAnswer());
                expect(await first).toMatchObject({ ok: true });
            });

            it('cancels the translation of an episode, and the request to the provider with it', async () => {
                let markStarted: () => void = () => {
                    return undefined;
                };
                const started = new Promise<void>((resolve) => {
                    markStarted = resolve;
                });
                const llmFetch = vi.fn((_url: string, init: RequestInit) => {
                    markStarted();
                    return new Promise<Response>((_resolve, reject) => {
                        (init.signal as AbortSignal).addEventListener('abort', () => {
                            reject(new Error('aborted'));
                        });
                    });
                });
                const { runtime, episode, folder, send } = translating({}, 'sk-1', llmFetch);
                const answer = runtime?.handlers.subtitles.translate({ episodeId: episode.id, trackId: null, language: 'Spanish' });
                await started;
                runtime?.handlers.subtitles.cancelTranslation(episode.id);
                expect(await answer).toEqual({ ok: false, reason: 'cancelled' });
                expect(llmFetch).toHaveBeenCalledTimes(1);
                expect(existsSync(join(folder, 'Naruto Episode 1.translated-Spanish.vtt'))).toBe(false);
                expect(send.mock.calls.at(-1)).toEqual([IPC.eventSubtitleTranslation, { episodeId: episode.id, language: 'Spanish', status: 'cancelled', done: 0, total: 1, reason: 'cancelled' }]);
            });

            it('cancels all the translations when no episode is given', async () => {
                let markStarted: () => void = () => {
                    return undefined;
                };
                const started = new Promise<void>((resolve) => {
                    markStarted = resolve;
                });
                const llmFetch = vi.fn((_url: string, init: RequestInit) => {
                    markStarted();
                    return new Promise<Response>((_resolve, reject) => {
                        (init.signal as AbortSignal).addEventListener('abort', () => {
                            reject(new Error('aborted'));
                        });
                    });
                });
                const { runtime, episode } = translating({}, 'sk-1', llmFetch);
                const answer = runtime?.handlers.subtitles.translate({ episodeId: episode.id, trackId: null, language: 'Spanish' });
                await started;
                runtime?.handlers.subtitles.cancelTranslation(null);
                expect(await answer).toEqual({ ok: false, reason: 'cancelled' });
                expect(llmFetch).toHaveBeenCalledTimes(1);
            });

            it('enriches subtitle translation prompts with AniList context by stored anilistId and falls back to title search when absent', async () => {
                const anilistMedia = {
                    title: { romaji: 'Naruto', english: 'Naruto', native: 'ナルト' },
                    synonyms: [],
                    description: 'A young ninja seeks recognition.',
                    characters: { nodes: [{ name: { full: 'Naruto Uzumaki', native: 'うずまきナルト' } }] }
                };
                const llmFetchById = vi.fn(async () => {
                    return openAiAnswer();
                });
                const contextFetchById = vi.fn<typeof fetch>(async () => {
                    return new Response(JSON.stringify({ data: { Media: anilistMedia } }), { status: 200 });
                });
                const firstDownload = downloaded({ 'Naruto Episode 1.vtt': SOURCE });
                const runtimeById = open({
                    ...firstDownload.given,
                    getSettings: () => {
                        return { ...DEFAULT_SETTINGS, translateProvider: 'openai', translateModel: 'model-1' };
                    },
                    getLlmToken: () => {
                        return 'sk-1';
                    },
                    llmFetch: llmFetchById,
                    contextFetch: contextFetchById
                });
                const epById = addEpisode(runtimeById, firstDownload.video);
                runtimeById?.db.saveAiring(epById.animeId, 20, 'finished');
                expect(await runtimeById?.handlers.subtitles.translate({ episodeId: epById.id, trackId: null, language: 'Spanish' })).toEqual({
                    ok: true,
                    tracks: [
                        { id: '', label: 'Default', kind: 'default' },
                        { id: 'translated-Spanish', label: 'Spanish', kind: 'translated' }
                    ],
                    translated: { id: 'translated-Spanish', label: 'Spanish', kind: 'translated' }
                });
                expect(contextFetchById).toHaveBeenCalledTimes(1);
                expect(JSON.parse((contextFetchById.mock.calls[0]?.[1] as RequestInit).body as string)).toMatchObject({ variables: { id: 20 } });
                const byIdBody = JSON.parse((llmFetchById.mock.calls[0] as unknown as [string, RequestInit])[1].body as string) as { messages: Array<{ role: string; content: string }> };
                expect(byIdBody.messages[0]?.content).toContain('Series: Naruto (ナルト)\nPremise: A young ninja seeks recognition.\nCharacters: Naruto Uzumaki (うずまきナルト)');

                const llmFetchByTitle = vi.fn(async () => {
                    return openAiAnswer();
                });
                const contextFetchByTitle = vi.fn<typeof fetch>(async () => {
                    return new Response(JSON.stringify({ data: { Page: { media: [anilistMedia] } } }), { status: 200 });
                });
                const secondDownload = downloaded({ 'Naruto Episode 1.vtt': SOURCE });
                const runtimeByTitle = open({
                    ...secondDownload.given,
                    getSettings: () => {
                        return { ...DEFAULT_SETTINGS, translateProvider: 'openai', translateModel: 'model-1' };
                    },
                    getLlmToken: () => {
                        return 'sk-1';
                    },
                    llmFetch: llmFetchByTitle,
                    contextFetch: contextFetchByTitle
                });
                const epByTitle = addEpisode(runtimeByTitle, secondDownload.video);
                expect(await runtimeByTitle?.handlers.subtitles.translate({ episodeId: epByTitle.id, trackId: null, language: 'Spanish' })).toEqual({
                    ok: true,
                    tracks: [
                        { id: '', label: 'Default', kind: 'default' },
                        { id: 'translated-Spanish', label: 'Spanish', kind: 'translated' }
                    ],
                    translated: { id: 'translated-Spanish', label: 'Spanish', kind: 'translated' }
                });
                expect(contextFetchByTitle).toHaveBeenCalledTimes(1);
                expect(JSON.parse((contextFetchByTitle.mock.calls[0]?.[1] as RequestInit).body as string)).toMatchObject({ variables: { search: 'Naruto' } });
                const byTitleBody = JSON.parse((llmFetchByTitle.mock.calls[0] as unknown as [string, RequestInit])[1].body as string) as { messages: Array<{ role: string; content: string }> };
                expect(byTitleBody.messages[0]?.content).toContain('Series: Naruto (ナルト)\nPremise: A young ninja seeks recognition.\nCharacters: Naruto Uzumaki (うずまきナルト)');
            });

            it('says what translating would take, without asking the model', async () => {
                const llmFetch = vi.fn(async () => {
                    return openAiAnswer();
                });
                const { runtime, episode } = translating({}, 'sk-1', llmFetch);
                expect(await runtime?.handlers.subtitles.estimate({ episodeId: episode.id, trackId: null })).toEqual({ ok: true, cues: 1, batches: 1, approxTokens: 2 * 1 + PROMPT_TOKENS });
                expect(llmFetch).not.toHaveBeenCalled();
            });

            it('says an episode is missing for the estimate when it is not downloaded or does not exist', async () => {
                const { runtime } = translating({}, 'sk-1');
                const db = runtime?.db as AnimeDb;
                const waiting = db.ensureEpisode(db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 1 }).id, '2');
                expect(await runtime?.handlers.subtitles.estimate({ episodeId: waiting.id, trackId: null })).toEqual({ ok: false, reason: 'missing' });
                expect(await runtime?.handlers.subtitles.estimate({ episodeId: 99, trackId: null })).toEqual({ ok: false, reason: 'missing' });
            });
        });

        describe('making the subtitle from the audio', () => {
            const PROBE = '  Duration: 00:25:00.00, start: 0.000000\n  Stream #0:1(jpn): Audio: aac (LC), 48000 Hz, stereo';
            const PART_VTT = 'WEBVTT\n\n00:01.000 --> 00:02.000\nこんにちは\n';
            const GENERATED = 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nこんにちは\n';
            const OTHER_SERVICE = { transcribeProvider: 'custom', transcribeBaseUrl: 'https://speech.example/v1' } as const;

            function speechAnswer(): Response {
                return new Response(PART_VTT, { status: 200 });
            }

            function fakeFfmpeg(probe = PROBE): ReturnType<typeof vi.fn<FfmpegRunner>> {
                return vi.fn<FfmpegRunner>(async (args) => {
                    return args.includes('-vn') ? { code: 0, stderr: '' } : { code: 1, stderr: probe };
                });
            }

            function fakeAudio(): AudioFiles & { removed: string[] } {
                const removed: string[] = [];
                return {
                    removed,
                    makeDirectory: () => {
                        return join('/tmp', 'audio-work');
                    },
                    list: () => {
                        return ['part-000.mp3'];
                    },
                    read: () => {
                        return new Uint8Array([1, 2, 3]);
                    },
                    size: () => {
                        return 3;
                    },
                    remove: (directory) => {
                        removed.push(directory);
                    }
                };
            }

            function generating(settings: Partial<typeof DEFAULT_SETTINGS>, token: string | null, speechFetch: LlmFetch = vi.fn(async () => {
                return speechAnswer();
            }), ffmpeg = fakeFfmpeg(), audioOverrides: Partial<AudioFiles> = {}) {
                const downloadedFiles = downloaded();
                const getLlmToken = vi.fn(() => {
                    return token;
                });
                const audio = { ...fakeAudio(), ...audioOverrides };
                const runtime = open({
                    ...downloadedFiles.given,
                    getSettings: () => {
                        return { ...DEFAULT_SETTINGS, ...OTHER_SERVICE, ...settings };
                    },
                    getLlmToken,
                    speechFetch,
                    runFfmpeg: ffmpeg,
                    audioFiles: audio
                });
                return { ...downloadedFiles, runtime, episode: addEpisode(runtime, downloadedFiles.video), getLlmToken, speechFetch, ffmpeg, audio, send: downloadedFiles.given.send as ReturnType<typeof vi.fn> };
            }

            async function expectCancelled(started: Pick<ReturnType<typeof generating>, 'runtime' | 'episode'>, speechFetch: ReturnType<typeof pendingFetch>): Promise<void> {
                const answer = started.runtime?.handlers.subtitles.generate({ episodeId: started.episode.id, audioLanguage: 'Japanese', language: 'Japanese' });
                await vi.waitFor(() => {
                    expect(speechFetch).toHaveBeenCalled();
                });
                started.runtime?.handlers.subtitles.cancelGeneration(started.episode.id);
                expect(await answer).toEqual({ ok: false, reason: 'cancelled' });
                speechFetch.mock.calls.forEach(([, init]) => {
                    expect((init.signal as AbortSignal).aborted).toBe(true);
                });
            }

            function pendingFetch() {
                return vi.fn((_url: string, init: RequestInit) => {
                    return new Promise<Response>((_resolve, reject) => {
                        (init.signal as AbortSignal).addEventListener('abort', () => {
                            reject(new Error('aborted'));
                        });
                    });
                });
            }

            it('makes the subtitle with the service, model and token of the settings and saves it next to the video', async () => {
                const speechFetch = vi.fn(async () => {
                    return speechAnswer();
                });
                const { runtime, episode, folder, getLlmToken, ffmpeg, audio, video } = generating({}, 'sk-speech', speechFetch);
                expect(await runtime?.handlers.subtitles.generate({ episodeId: episode.id, audioLanguage: 'Japanese', language: 'Japanese' })).toEqual({
                    ok: true,
                    tracks: [{ id: 'generated-Japanese', label: 'Japanese', kind: 'generated' }],
                    generated: { id: 'generated-Japanese', label: 'Japanese', kind: 'generated' }
                });
                expect(readFileSync(join(folder, 'Naruto Episode 1.generated-Japanese.vtt'), 'utf-8')).toBe(GENERATED);
                expect(getLlmToken).toHaveBeenCalledWith('speech-custom');
                expect(ffmpeg).toHaveBeenCalledTimes(1);
                expect(ffmpeg.mock.calls[0]?.[0]).toContain(video);
                expect(audio.removed).toEqual([join('/tmp', 'audio-work')]);
                expect(speechFetch).toHaveBeenCalledTimes(1);
                const [url, init] = speechFetch.mock.calls[0] as unknown as [string, RequestInit];
                expect(url).toBe('https://speech.example/v1/audio/transcriptions');
                expect(init.method).toBe('POST');
                expect(init.headers).toEqual({ Authorization: 'Bearer sk-speech' });
                const form = init.body as FormData;
                expect([form.get('model'), form.get('language'), form.get('response_format')]).toEqual(['whisper-1', 'ja', 'vtt']);
                const file = form.get('file') as File;
                expect(file.name).toBe('part-0.mp3');
                expect(new Uint8Array(await file.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
            });

            it('tells the screen how it goes, from the audio taken out to the saving, with the phase, the plan and the bytes sent', async () => {
                const { runtime, episode, send } = generating({}, 'sk-speech');
                await runtime?.handlers.subtitles.generate({ episodeId: episode.id, audioLanguage: 'Japanese', language: 'Japanese' });
                const job = { episodeId: episode.id, language: 'Japanese', reason: null };
                const sent = { plan: 'transcribe', sentBytes: 3, totalBytes: 3 };
                expect(send.mock.calls.filter((call) => {
                    return call[0] === IPC.eventSubtitleGeneration;
                })).toEqual([
                    [IPC.eventSubtitleGeneration, { ...job, status: 'queued', done: 0, total: 0 }],
                    [IPC.eventSubtitleGeneration, { ...job, status: 'running', done: 0, total: 0 }],
                    [IPC.eventSubtitleGeneration, { ...job, status: 'running', done: 0, total: 1, phase: 'extracting', plan: 'transcribe' }],
                    [IPC.eventSubtitleGeneration, { ...job, status: 'running', done: 0, total: 1, phase: 'sending', plan: 'transcribe', sentBytes: 0, totalBytes: 3 }],
                    [IPC.eventSubtitleGeneration, { ...job, status: 'running', done: 1, total: 1, phase: 'sending', ...sent }],
                    [IPC.eventSubtitleGeneration, { ...job, status: 'running', done: 0, total: 1, phase: 'saving', ...sent }],
                    [IPC.eventSubtitleGeneration, { ...job, status: 'done', done: 0, total: 1, phase: 'saving', ...sent }]
                ]);
            });

            it('has the audio translated into English at once by the service, when the subtitle is wanted in English, without using the language model', async () => {
                const speechFetch = vi.fn(async () => {
                    return speechAnswer();
                });
                const { runtime, episode, folder, getLlmToken } = generating({}, 'sk-speech', speechFetch);
                const handlers = runtime?.handlers.subtitles;
                expect(await handlers?.generate({ episodeId: episode.id, audioLanguage: 'Japanese', language: 'English' })).toMatchObject({ ok: true, generated: { id: 'generated-English' } });
                expect((speechFetch.mock.calls[0] as unknown as [string])[0]).toBe('https://speech.example/v1/audio/translations');
                expect(((speechFetch.mock.calls[0] as unknown as [string, RequestInit])[1].body as FormData).has('language')).toBe(false);
                expect(existsSync(join(folder, 'Naruto Episode 1.generated-English.vtt'))).toBe(true);
                expect(getLlmToken).toHaveBeenCalledTimes(1);
                expect(getLlmToken).toHaveBeenCalledWith('speech-custom');
            });

            it('transcribes the audio and has the language model of the settings translate the text, when the subtitle is wanted in another language', async () => {
                const speechFetch = vi.fn(async () => {
                    return speechAnswer();
                });
                const llmFetch = vi.fn(async () => {
                    return new Response(JSON.stringify({ choices: [{ message: { content: '[{"i":1,"text":"Hola"}]' } }] }), { status: 200 });
                });
                const tokens: Record<string, string | null> = { 'speech-custom': 'sk-speech', openai: 'sk-translate' };
                const downloadedFiles = downloaded();
                const getLlmToken = vi.fn((slot: string) => {
                    return tokens[slot] ?? null;
                });
                const runtime = open({
                    ...downloadedFiles.given,
                    getSettings: () => {
                        return { ...DEFAULT_SETTINGS, ...OTHER_SERVICE, translateProvider: 'openai', translateModel: 'chat-model', translateThinkingLevel: 'high' };
                    },
                    getLlmToken,
                    speechFetch,
                    llmFetch,
                    runFfmpeg: fakeFfmpeg(),
                    audioFiles: fakeAudio()
                });
                const episode = addEpisode(runtime, downloadedFiles.video);
                expect(await runtime?.handlers.subtitles.generate({ episodeId: episode.id, audioLanguage: 'Japanese', language: 'Spanish' })).toMatchObject({ ok: true, generated: { id: 'generated-Spanish' } });
                expect(((speechFetch.mock.calls[0] as unknown as [string, RequestInit])[1].body as FormData).get('language')).toBe('ja');
                expect((speechFetch.mock.calls[0] as unknown as [string])[0]).toBe('https://speech.example/v1/audio/transcriptions');
                expect(llmFetch).toHaveBeenCalledTimes(1);
                const [url, init] = llmFetch.mock.calls[0] as unknown as [string, RequestInit];
                expect(url).toBe('https://api.openai.com/v1/chat/completions');
                expect(init.headers).toEqual({ 'Content-Type': 'application/json', Authorization: 'Bearer sk-translate' });
                expect(JSON.parse(init.body as string)).toMatchObject({ model: 'chat-model', reasoning_effort: 'high', messages: [{ role: 'system' }, { role: 'user', content: '[{"i":1,"source":"こんにちは"}]' }] });
                expect([...((speechFetch.mock.calls[0] as unknown as [string, RequestInit])[1].body as FormData).keys()]).toEqual(['file', 'model', 'language', 'response_format', 'prompt']);
                expect(readFileSync(join(downloadedFiles.folder, 'Naruto Episode 1.generated-Spanish.vtt'), 'utf-8')).toBe('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHola\n');
                expect(existsSync(join(downloadedFiles.folder, 'Naruto Episode 1.generated-Japanese.vtt'))).toBe(false);
            });

            it.each([
                ['has no token', {}, null, 'no-translation-token'],
                ['has no model', { translateModel: '' }, 'sk-translate', 'no-translation-model'],
                ['is a provider of one\'s own with no address', { translateProvider: 'custom' as const, translateBaseUrl: '' }, 'sk-translate', 'no-translation-address']
            ] as const)('says the translation lacks something when its provider %s, before taking the audio out or sending it', async (_name, settings, translateToken, reason) => {
                const speechFetch = vi.fn(async () => {
                    return speechAnswer();
                });
                const downloadedFiles = downloaded();
                const ffmpeg = fakeFfmpeg();
                const runtime = open({
                    ...downloadedFiles.given,
                    getSettings: () => {
                        return { ...DEFAULT_SETTINGS, translateModel: 'chat-model', ...settings };
                    },
                    getLlmToken: (slot) => {
                        return slot === 'speech-openai' ? 'sk-speech' : translateToken;
                    },
                    speechFetch,
                    runFfmpeg: ffmpeg,
                    audioFiles: fakeAudio()
                });
                const episode = addEpisode(runtime, downloadedFiles.video);
                expect(await runtime?.handlers.subtitles.generate({ episodeId: episode.id, audioLanguage: 'Japanese', language: 'Spanish' })).toEqual({ ok: false, reason });
                expect(ffmpeg).not.toHaveBeenCalled();
                expect(speechFetch).not.toHaveBeenCalled();
            });

            it('tells the service the language that is spoken and names the subtitle after it', async () => {
                const speechFetch = vi.fn(async () => {
                    return speechAnswer();
                });
                const { runtime, episode, folder } = generating({}, 'sk-speech', speechFetch);
                await runtime?.handlers.subtitles.generate({ episodeId: episode.id, audioLanguage: 'English', language: 'English' });
                expect(((speechFetch.mock.calls[0] as unknown as [string, RequestInit])[1].body as FormData).get('language')).toBe('en');
                expect(existsSync(join(folder, 'Naruto Episode 1.generated-English.vtt'))).toBe(true);
            });

            it('uses the address of the settings, and the token of the service of its own, for a service that is not OpenAI', async () => {
                const speechFetch = vi.fn(async () => {
                    return speechAnswer();
                });
                const { runtime, episode, getLlmToken } = generating({ transcribeProvider: 'custom', transcribeBaseUrl: 'http://localhost:9000/v1' }, 'k', speechFetch);
                await runtime?.handlers.subtitles.generate({ episodeId: episode.id, audioLanguage: 'Japanese', language: 'Japanese' });
                expect(getLlmToken).toHaveBeenCalledWith('speech-custom');
                expect((speechFetch.mock.calls[0] as unknown as [string])[0]).toBe('http://localhost:9000/v1/audio/transcriptions');
            });

            it.each([
                ['has no token', {}, null, 'no-token'],
                ['has no model', { transcribeModel: '' }, 'sk-speech', 'no-model'],
                ['is a service of one\'s own with no address', { transcribeProvider: 'custom' as const, transcribeBaseUrl: '' }, 'sk-speech', 'no-address']
            ] as const)('says the settings lack something when the service %s, and takes no audio out', async (_name, settings, token, reason) => {
                const speechFetch = vi.fn(async () => {
                    return speechAnswer();
                });
                const { runtime, episode, folder, ffmpeg } = generating(settings, token, speechFetch);
                expect(await runtime?.handlers.subtitles.generate({ episodeId: episode.id, audioLanguage: 'Japanese', language: 'Japanese' })).toEqual({ ok: false, reason });
                expect(ffmpeg).not.toHaveBeenCalled();
                expect(speechFetch).not.toHaveBeenCalled();
                expect(existsSync(join(folder, 'Naruto Episode 1.generated-Japanese.vtt'))).toBe(false);
            });

            it('says there is no token when no way to get one is given', async () => {
                const { given, video } = downloaded();
                const runtime = open({ ...given, runFfmpeg: fakeFfmpeg(), audioFiles: fakeAudio() });
                const episode = addEpisode(runtime, video);
                expect(await runtime?.handlers.subtitles.generate({ episodeId: episode.id, audioLanguage: 'Japanese', language: 'Japanese' })).toEqual({ ok: false, reason: 'no-token' });
            });

            it('gives what the service said when it fails, and saves nothing', async () => {
                const speechFetch = vi.fn(async () => {
                    return new Response('bad key', { status: 401 });
                });
                const { runtime, episode, folder, audio } = generating({}, 'sk-speech', speechFetch);
                expect(await runtime?.handlers.subtitles.generate({ episodeId: episode.id, audioLanguage: 'Japanese', language: 'Japanese' })).toEqual({
                    ok: false,
                    reason: 'failed',
                    error: { code: 'INVALID_TOKEN', raw: 'bad key' }
                });
                expect(existsSync(join(folder, 'Naruto Episode 1.generated-Japanese.vtt'))).toBe(false);
                expect(audio.removed).toEqual([join('/tmp', 'audio-work')]);
            });

            it('says an episode is missing when it is not downloaded or does not exist, without taking audio out', async () => {
                const { runtime, ffmpeg } = generating({}, 'sk-speech');
                const db = runtime?.db as AnimeDb;
                const waiting = db.ensureEpisode(db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 1 }).id, '2');
                expect(await runtime?.handlers.subtitles.generate({ episodeId: waiting.id, audioLanguage: 'Japanese', language: 'Japanese' })).toEqual({ ok: false, reason: 'missing' });
                expect(await runtime?.handlers.subtitles.generate({ episodeId: 99, audioLanguage: 'Japanese', language: 'Japanese' })).toEqual({ ok: false, reason: 'missing' });
                expect(ffmpeg).not.toHaveBeenCalled();
            });

            it('says an episode that is being worked on is busy', async () => {
                let release: (response: Response) => void = () => {
                    return undefined;
                };
                const speechFetch = vi.fn(() => {
                    return new Promise<Response>((resolve) => {
                        release = resolve;
                    });
                });
                const { runtime, episode } = generating({}, 'sk-speech', speechFetch);
                const first = runtime?.handlers.subtitles.generate({ episodeId: episode.id, audioLanguage: 'Japanese', language: 'Japanese' });
                await vi.waitFor(() => {
                    expect(speechFetch).toHaveBeenCalledTimes(1);
                });
                expect(await runtime?.handlers.subtitles.generate({ episodeId: episode.id, audioLanguage: 'English', language: 'English' })).toEqual({ ok: false, reason: 'busy' });
                release(speechAnswer());
                expect(await first).toMatchObject({ ok: true });
            });

            it('cancels the subtitle of an episode, and the request to the service with it', async () => {
                const speechFetch = vi.fn((_url: string, init: RequestInit) => {
                    return new Promise<Response>((_resolve, reject) => {
                        (init.signal as AbortSignal).addEventListener('abort', () => {
                            reject(new Error('aborted'));
                        });
                    });
                });
                const { runtime, episode, folder, send, audio } = generating({}, 'sk-speech', speechFetch);
                const answer = runtime?.handlers.subtitles.generate({ episodeId: episode.id, audioLanguage: 'Japanese', language: 'Japanese' });
                await vi.waitFor(() => {
                    expect(speechFetch).toHaveBeenCalledTimes(1);
                });
                runtime?.handlers.subtitles.cancelGeneration(episode.id);
                expect(await answer).toEqual({ ok: false, reason: 'cancelled' });
                expect(existsSync(join(folder, 'Naruto Episode 1.generated-Japanese.vtt'))).toBe(false);
                expect(audio.removed).toEqual([join('/tmp', 'audio-work')]);
                expect(send.mock.calls.at(-1)).toEqual([IPC.eventSubtitleGeneration, { episodeId: episode.id, language: 'Japanese', status: 'cancelled', done: 0, total: 1, reason: 'cancelled', phase: 'sending', plan: 'transcribe', sentBytes: 0, totalBytes: 3 }]);
            });

            function secondEpisode(started: ReturnType<typeof generating>, extraFiles: Record<string, string> = {}) {
                const video = join(started.folder, 'Naruto Episode 2.mp4');
                writeFileSync(video, 'v');
                Object.entries(extraFiles).forEach(([name, text]) => {
                    writeFileSync(join(started.folder, name), text);
                });
                return addEpisode(started.runtime, video, '2');
            }

            function answersInTurn(...responses: Array<() => Response>) {
                return vi.fn(async () => {
                    return (responses.shift() ?? speechAnswer)();
                });
            }

            function refused(): Response {
                return new Response('no credit', { status: 402 });
            }

            function generationsSent(send: ReturnType<typeof vi.fn>): unknown[] {
                return send.mock.calls
                    .filter(([channel]) => {
                        return channel === IPC.eventSubtitleGeneration;
                    })
                    .map(([, job]) => {
                        return job;
                    });
            }

            it('lists for a season only the downloaded episodes that have no subtitle at all and no job in the line', async () => {
                const speechFetch = pendingFetch();
                const started = generating({}, 'sk-speech', speechFetch);
                const withSubtitle = secondEpisode(started, { 'Naruto Episode 2.import-ja.vtt': 'WEBVTT\n' });
                const db = started.runtime?.db as AnimeDb;
                const waiting = db.ensureEpisode(db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 1 }).id, '3');
                const subtitles = started.runtime?.handlers.subtitles;

                expect(subtitles?.generatable([started.episode.id, withSubtitle.id, waiting.id, 99])).toEqual([started.episode.id]);
                const answer = subtitles?.generate({ episodeId: started.episode.id, audioLanguage: 'Japanese', language: 'Japanese' });
                expect(subtitles?.generatable([started.episode.id])).toEqual([]);
                subtitles?.cancelGeneration(started.episode.id);
                expect(await answer).toEqual({ ok: false, reason: 'cancelled' });
                expect(subtitles?.generatable([started.episode.id])).toEqual([started.episode.id]);
            });

            it('lists episodes missing a full subtitle in the requested language while skipping partial and ambiguous labels', () => {
                const started = generating({}, 'sk-speech');
                const withEnglish = secondEpisode(started, { 'Naruto Episode 2.subtitle-English.vtt': 'WEBVTT\n' });
                const db = started.runtime?.db as AnimeDb;
                const animeId = db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 1 }).id;

                const makeWithSubs = (number: string, files: Record<string, string>) => {
                    const ep = db.ensureEpisode(animeId, number);
                    const video = join(started.folder, `Naruto Episode ${number}.mp4`);
                    writeFileSync(video, 'video');
                    db.markDone(ep.id, video, 5);
                    for (const [name, content] of Object.entries(files)) {
                        writeFileSync(join(started.folder, name), content);
                    }
                    return ep;
                };

                const withGeneratedJa = makeWithSubs('3', { 'Naruto Episode 3.generated-Japanese.vtt': 'WEBVTT\n' });
                const withPartialJa = makeWithSubs('4', { 'Naruto Episode 4.subtitle-Japanese (Forced).vtt': 'WEBVTT\n' });
                const withFromJa = makeWithSubs('5', { 'Naruto Episode 5.subtitle-English (from Japanese).vtt': 'WEBVTT\n' });
                const withSuffixJa = makeWithSubs('6', { 'Naruto Episode 6.import-Naruto.ja.vtt': 'WEBVTT\n' });
                const subtitles = started.runtime?.handlers.subtitles;
                const allIds = [started.episode.id, withEnglish.id, withGeneratedJa.id, withPartialJa.id, withFromJa.id, withSuffixJa.id];

                expect(subtitles?.generatable(allIds)).toEqual([started.episode.id]);
                expect(subtitles?.generatable(allIds, 'Japanese')).toEqual([started.episode.id, withEnglish.id, withPartialJa.id, withFromJa.id]);
            });

            it('does not list for a season a downloaded episode whose video is no longer on the disk', () => {
                const started = generating({}, 'sk-speech');
                const second = secondEpisode(started);
                rmSync(join(started.folder, 'Naruto Episode 2.mp4'));
                expect(started.runtime?.handlers.subtitles.generatable([started.episode.id, second.id])).toEqual([started.episode.id]);
            });

            it('forgets the paused and the failed subtitles of episodes that leave the library, telling the screen', async () => {
                const started = generating({}, 'sk-speech', answersInTurn(refused));
                const second = secondEpisode(started);
                const subtitles = started.runtime?.handlers.subtitles;
                const first = subtitles?.generate({ episodeId: started.episode.id, audioLanguage: 'Japanese', language: 'Japanese' });
                const waiting = subtitles?.generate({ episodeId: second.id, audioLanguage: 'Japanese', language: 'Japanese' });
                await first;

                subtitles?.forgetGenerations([started.episode.id, second.id]);

                expect(await waiting).toEqual({ ok: false, reason: 'cancelled' });
                expect(subtitles?.jobs().generations).toEqual([]);
                expect(generationsSent(started.send).slice(-2)).toEqual([
                    { episodeId: started.episode.id, language: 'Japanese', status: 'cancelled', done: 0, total: 1, reason: 'cancelled', phase: 'sending', plan: 'transcribe', sentBytes: 0, totalBytes: 3 },
                    { episodeId: second.id, language: 'Japanese', status: 'cancelled', done: 0, total: 0, reason: 'cancelled' }
                ]);
            });

            it.each([
                ['is ready for a subtitle in the spoken language', {}, 'sk-speech', 'Japanese', { ok: true }],
                ['has no token for the speech service', {}, null, 'Japanese', { ok: false, reason: 'no-token' }],
                ['has no address for a speech service of its own', { transcribeBaseUrl: '' }, 'sk-speech', 'Japanese', { ok: false, reason: 'no-address' }],
                ['has no model for the translation the plan needs', { translateModel: '' }, 'sk-speech', 'Spanish', { ok: false, reason: 'no-translation-model' }],
                ['has a model for the translation the plan needs', { translateModel: 'chat-model' }, 'sk-speech', 'Spanish', { ok: true }]
            ] as const)('checks the settings before a season starts when the setup %s, without taking audio out or sending it', async (_name, settings, token, language, answer) => {
                const { runtime, ffmpeg, speechFetch } = generating(settings, token);
                expect(await runtime?.handlers.subtitles.generationSetup({ audioLanguage: 'Japanese', language })).toEqual(answer);
                expect(ffmpeg.mock.calls.filter(([args]) => {
                    return !args.includes('-version');
                })).toEqual([]);
                expect(speechFetch).not.toHaveBeenCalled();
            });

            it('asks ffmpeg only for its version, once the other settings are ready', async () => {
                const ready = generating({}, 'sk-speech');
                await ready.runtime?.handlers.subtitles.generationSetup({ audioLanguage: 'Japanese', language: 'Japanese' });
                expect(ready.ffmpeg).toHaveBeenCalledTimes(1);
                expect(ready.ffmpeg).toHaveBeenCalledWith(['-hide_banner', '-version'], undefined);

                const lacking = generating({}, null);
                await lacking.runtime?.handlers.subtitles.generationSetup({ audioLanguage: 'Japanese', language: 'Japanese' });
                expect(lacking.ffmpeg).not.toHaveBeenCalled();
            });

            it('says ffmpeg is missing before a season starts when it cannot be started', async () => {
                const missing = vi.fn<FfmpegRunner>(async () => {
                    return { code: null, stderr: 'spawn ffmpeg ENOENT' };
                });
                const { runtime, speechFetch } = generating({}, 'sk-speech', undefined, missing);
                expect(await runtime?.handlers.subtitles.generationSetup({ audioLanguage: 'Japanese', language: 'Japanese' })).toEqual({ ok: false, reason: 'no-ffmpeg' });
                expect(speechFetch).not.toHaveBeenCalled();
            });

            it('says ffmpeg is missing when the audio of an episode is measured and it cannot be started', async () => {
                const missing = vi.fn<FfmpegRunner>(async () => {
                    return { code: null, stderr: 'spawn ffmpeg ENOENT' };
                });
                const { runtime, episode } = generating({}, 'sk-speech', undefined, missing);
                expect(await runtime?.handlers.subtitles.estimateGeneration(episode.id)).toEqual({ ok: false, reason: 'no-ffmpeg' });
            });

            it('pauses the episodes that wait when the account is refused, keeps the failure, and lets each of them go on again', async () => {
                const speechFetch = answersInTurn(refused);
                const started = generating({}, 'sk-speech', speechFetch);
                const second = secondEpisode(started);
                const subtitles = started.runtime?.handlers.subtitles;
                const first = subtitles?.generate({ episodeId: started.episode.id, audioLanguage: 'Japanese', language: 'Japanese' });
                const waiting = subtitles?.generate({ episodeId: second.id, audioLanguage: 'Japanese', language: 'Japanese' });

                expect(await first).toEqual({ ok: false, reason: 'failed', error: { code: 'QUOTA_EXCEEDED', raw: 'no credit' } });
                expect(speechFetch).toHaveBeenCalledTimes(1);
                expect(subtitles?.jobs().generations).toEqual([
                    { episodeId: second.id, language: 'Japanese', status: 'paused', done: 0, total: 0, reason: null },
                    { episodeId: started.episode.id, language: 'Japanese', status: 'error', done: 0, total: 1, reason: 'QUOTA_EXCEEDED: no credit', phase: 'sending', plan: 'transcribe', sentBytes: 0, totalBytes: 3 }
                ]);
                expect(generationsSent(started.send).at(-1)).toEqual({ episodeId: second.id, language: 'Japanese', status: 'paused', done: 0, total: 0, reason: null });
                expect(subtitles?.generatable([started.episode.id, second.id])).toEqual([started.episode.id]);

                subtitles?.resumeGeneration(second.id);
                expect(await waiting).toEqual({ ok: true, tracks: [{ id: 'generated-Japanese', label: 'Japanese', kind: 'generated' }], generated: { id: 'generated-Japanese', label: 'Japanese', kind: 'generated' } });
                expect(existsSync(join(started.folder, 'Naruto Episode 2.generated-Japanese.vtt'))).toBe(true);

                expect(await subtitles?.retryGeneration(started.episode.id)).toEqual({ ok: true, tracks: [{ id: 'generated-Japanese', label: 'Japanese', kind: 'generated' }], generated: { id: 'generated-Japanese', label: 'Japanese', kind: 'generated' } });
                expect(readFileSync(join(started.folder, 'Naruto Episode 1.generated-Japanese.vtt'), 'utf-8')).toBe(GENERATED);
                expect(subtitles?.jobs().generations).toEqual([]);
                expect(subtitles?.retryGeneration(started.episode.id)).toBeNull();
            });

            it('goes on with the next episode after a failure that is not of the account, and keeps that failure until it is dismissed', async () => {
                const serverError = (): Response => {
                    return new Response('broken', { status: 500 });
                };
                const speechFetch = answersInTurn(serverError);
                const started = generating({}, 'sk-speech', speechFetch);
                const second = secondEpisode(started);
                const subtitles = started.runtime?.handlers.subtitles;
                const first = subtitles?.generate({ episodeId: started.episode.id, audioLanguage: 'Japanese', language: 'Japanese' });
                const next = subtitles?.generate({ episodeId: second.id, audioLanguage: 'Japanese', language: 'Japanese' });

                expect(await first).toEqual({ ok: false, reason: 'failed', error: { code: 'BAD_RESPONSE', raw: 'HTTP 500: broken' } });
                expect(await next).toEqual({ ok: true, tracks: [{ id: 'generated-Japanese', label: 'Japanese', kind: 'generated' }], generated: { id: 'generated-Japanese', label: 'Japanese', kind: 'generated' } });
                expect(speechFetch).toHaveBeenCalledTimes(2);
                expect(subtitles?.jobs().generations).toEqual([
                    { episodeId: started.episode.id, language: 'Japanese', status: 'error', done: 0, total: 1, reason: 'BAD_RESPONSE: HTTP 500: broken', phase: 'sending', plan: 'transcribe', sentBytes: 0, totalBytes: 3 }
                ]);
                subtitles?.dismissGeneration(started.episode.id);
                expect(subtitles?.jobs().generations).toEqual([]);
                expect(subtitles?.retryGeneration(started.episode.id)).toBeNull();
            });

            it('goes on with the next episode after a failure of that episode only, which is not of the service', async () => {
                const started = generating({}, 'sk-speech');
                const second = secondEpisode(started);
                const subtitles = started.runtime?.handlers.subtitles;
                const first = subtitles?.generate({ episodeId: 99, audioLanguage: 'Japanese', language: 'Japanese' });
                const next = subtitles?.generate({ episodeId: second.id, audioLanguage: 'Japanese', language: 'Japanese' });

                expect(await first).toEqual({ ok: false, reason: 'missing' });
                expect(await next).toEqual({ ok: true, tracks: [{ id: 'generated-Japanese', label: 'Japanese', kind: 'generated' }], generated: { id: 'generated-Japanese', label: 'Japanese', kind: 'generated' } });
                expect(subtitles?.jobs().generations).toEqual([{ episodeId: 99, language: 'Japanese', status: 'error', done: 0, total: 0, reason: 'missing' }]);
            });

            it('cancels the paused episodes with the rest', async () => {
                const started = generating({}, 'sk-speech', answersInTurn(refused));
                const second = secondEpisode(started);
                const subtitles = started.runtime?.handlers.subtitles;
                const first = subtitles?.generate({ episodeId: started.episode.id, audioLanguage: 'Japanese', language: 'Japanese' });
                const waiting = subtitles?.generate({ episodeId: second.id, audioLanguage: 'Japanese', language: 'Japanese' });
                await first;
                subtitles?.cancelGeneration(second.id);
                expect(await waiting).toEqual({ ok: false, reason: 'cancelled' });
                expect(existsSync(join(started.folder, 'Naruto Episode 2.generated-Japanese.vtt'))).toBe(false);
            });

            it('refuses to load a subtitle into an episode whose subtitle is being made, without opening the picker', async () => {
                const speechFetch = pendingFetch();
                const downloadedFiles = downloaded();
                const chooseSubtitleFile = vi.fn(async () => {
                    return null;
                });
                const runtime = open({
                    ...downloadedFiles.given,
                    getSettings: () => {
                        return { ...DEFAULT_SETTINGS, ...OTHER_SERVICE };
                    },
                    getLlmToken: () => {
                        return 'sk-speech';
                    },
                    speechFetch,
                    runFfmpeg: fakeFfmpeg(),
                    audioFiles: fakeAudio(),
                    chooseSubtitleFile
                });
                const episode = addEpisode(runtime, downloadedFiles.video);
                const answer = runtime?.handlers.subtitles.generate({ episodeId: episode.id, audioLanguage: 'Japanese', language: 'Japanese' });

                expect(await runtime?.handlers.subtitles.import(episode.id)).toEqual({ ok: false, reason: 'busy' });
                expect(chooseSubtitleFile).not.toHaveBeenCalled();
                runtime?.handlers.subtitles.cancelGeneration(episode.id);
                await answer;
                expect(await runtime?.handlers.subtitles.import(episode.id)).toEqual({ ok: false, reason: 'cancelled' });
                expect(chooseSubtitleFile).toHaveBeenCalledTimes(1);
            });

            it('says how long the audio is and in how many parts it goes, without asking the service', async () => {
                const speechFetch = vi.fn(async () => {
                    return speechAnswer();
                });
                const { runtime, episode, ffmpeg } = generating({}, 'sk-speech', speechFetch);
                expect(await runtime?.handlers.subtitles.estimateGeneration(episode.id)).toEqual({ ok: true, seconds: 1500, parts: 3, approxBytes: 6_000_000 });
                expect(ffmpeg).toHaveBeenCalledTimes(1);
                expect(speechFetch).not.toHaveBeenCalled();
            });

            it('says there is no audio for the estimate when the video has none', async () => {
                const { runtime, episode } = generating({}, 'sk-speech', undefined, fakeFfmpeg('  Duration: 00:25:00.00, start: 0.0\n  Stream #0:0: Video: h264'));
                expect(await runtime?.handlers.subtitles.estimateGeneration(episode.id)).toEqual({ ok: false, reason: 'no-audio' });
            });

            it('says an episode is missing for the estimate when it is not downloaded or does not exist', async () => {
                const { runtime, ffmpeg } = generating({}, 'sk-speech');
                const db = runtime?.db as AnimeDb;
                const waiting = db.ensureEpisode(db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 1 }).id, '2');
                expect(await runtime?.handlers.subtitles.estimateGeneration(waiting.id)).toEqual({ ok: false, reason: 'missing' });
                expect(await runtime?.handlers.subtitles.estimateGeneration(99)).toEqual({ ok: false, reason: 'missing' });
                expect(ffmpeg).not.toHaveBeenCalled();
            });

            describe('with OpenAI as the speech service, cutting the audio at its pauses', () => {
                const WORK = join('/tmp', 'audio-work');
                const SPEECH = pcmOf([silence(1), tone(2), silence(1), tone(2), silence(1)]);
                const TEXTS: Record<string, string> = { 'piece-0.mp3': 'こんにちは', 'piece-1.mp3': 'またね' };
                const CUT = 'WEBVTT\n\n00:00:00.750 --> 00:00:03.200\nこんにちは\n\n00:00:03.750 --> 00:00:06.200\nまたね\n';

                function piecesAudio(): AudioFiles & { removed: string[] } {
                    const removed: string[] = [];
                    return {
                        removed,
                        makeDirectory: () => {
                            return WORK;
                        },
                        list: () => {
                            return ['speech.pcm', 'piece-0000.mp3', 'piece-0001.mp3'];
                        },
                        read: (path) => {
                            return path.endsWith('speech.pcm') ? SPEECH : new Uint8Array([path.endsWith('0000.mp3') ? 0 : 1]);
                        },
                        size: () => {
                            return 4;
                        },
                        remove: (directory) => {
                            removed.push(directory);
                        }
                    };
                }

                function textAnswers(): ReturnType<typeof vi.fn<LlmFetch>> {
                    return vi.fn<LlmFetch>(async (_url, init) => {
                        const file = (init?.body as FormData).get('file') as File;
                        return new Response(JSON.stringify({ text: TEXTS[file.name] ?? '' }), { status: 200 });
                    });
                }

                function cutting(settings: Partial<typeof DEFAULT_SETTINGS>, tokens: Record<string, string>, speechFetch = textAnswers(), llmFetch?: LlmFetch) {
                    const downloadedFiles = downloaded();
                    const getLlmToken = vi.fn((slot: string) => {
                        return tokens[slot] ?? null;
                    });
                    const audio = piecesAudio();
                    const ffmpeg = fakeFfmpeg();
                    const runtime = open({
                        ...downloadedFiles.given,
                        getSettings: () => {
                            return { ...DEFAULT_SETTINGS, transcribeProvider: 'openai', transcribeModel: 'whisper-1', transcribeBaseUrl: '', ...settings };
                        },
                        getLlmToken,
                        speechFetch,
                        llmFetch,
                        runFfmpeg: ffmpeg,
                        audioFiles: audio
                    });
                    return { ...downloadedFiles, runtime, episode: addEpisode(runtime, downloadedFiles.video), getLlmToken, speechFetch, ffmpeg, audio };
                }

                function formOf(speechFetch: ReturnType<typeof vi.fn<LlmFetch>>, fileName: string): FormData {
                    const call = speechFetch.mock.calls.find((entry) => {
                        return ((entry[1]?.body as FormData).get('file') as File).name === fileName;
                    });
                    return call?.[1]?.body as FormData;
                }

                it('cuts the audio at its pauses, asks gpt-transcribe for the text of each piece whatever model the settings have, and saves the lines with the times of the cuts', async () => {
                    const { runtime, episode, folder, video, getLlmToken, speechFetch, ffmpeg, audio } = cutting({}, { 'speech-openai': 'sk-speech' });
                    expect(await runtime?.handlers.subtitles.generate({ episodeId: episode.id, audioLanguage: 'Japanese', language: 'Japanese' })).toEqual({
                        ok: true,
                        tracks: [{ id: 'generated-Japanese', label: 'Japanese', kind: 'generated' }],
                        generated: { id: 'generated-Japanese', label: 'Japanese', kind: 'generated' }
                    });
                    expect(readFileSync(join(folder, 'Naruto Episode 1.generated-Japanese.vtt'), 'utf-8')).toBe(CUT);
                    expect(getLlmToken.mock.calls).toEqual([['speech-openai']]);
                    expect(ffmpeg.mock.calls.map((call) => {
                        return call[0];
                    })).toEqual([
                        ['-hide_banner', '-nostdin', '-y', '-v', 'error', '-i', video, '-vn', '-af', 'aresample=first_pts=0,highpass=f=250,lowpass=f=3500', '-ac', '1', '-ar', '16000', '-f', 's16le', join(WORK, 'speech.pcm')],
                        ['-hide_banner', '-nostdin', '-y', '-v', 'error', '-i', video, '-vn', '-af', 'aresample=first_pts=0', '-ac', '1', '-ar', '16000', '-c:a', 'libmp3lame', '-b:a', '32k', '-f', 'segment', '-segment_times', '3.500', '-reset_timestamps', '1', join(WORK, 'piece-%04d.mp3')]
                    ]);
                    expect(audio.removed).toEqual([WORK]);
                    expect(speechFetch).toHaveBeenCalledTimes(2);
                    for (const [url, init] of speechFetch.mock.calls) {
                        expect(url).toBe('https://api.openai.com/v1/audio/transcriptions');
                        expect(init?.method).toBe('POST');
                        expect(init?.headers).toEqual({ Authorization: 'Bearer sk-speech' });
                    }
                    for (const [fileName, byte] of [['piece-0.mp3', 0], ['piece-1.mp3', 1]] as const) {
                        const form = formOf(speechFetch, fileName);
                        expect([form.get('model'), form.get('language'), form.get('response_format'), form.get('prompt')]).toEqual(['gpt-transcribe', 'ja', 'json', 'Naruto']);
                        expect(new Uint8Array(await (form.get('file') as File).arrayBuffer())).toEqual(new Uint8Array([byte]));
                    }
                });

                it('needs no model in the settings', async () => {
                    const { runtime, episode, speechFetch } = cutting({ transcribeModel: '' }, { 'speech-openai': 'sk-speech' });
                    expect(await runtime?.handlers.subtitles.generate({ episodeId: episode.id, audioLanguage: 'Japanese', language: 'Japanese' })).toMatchObject({ ok: true });
                    expect(formOf(speechFetch, 'piece-0.mp3').get('model')).toBe('gpt-transcribe');
                });

                it('tells the service the name the user gave the series, instead of the title of the anime', async () => {
                    const { runtime, episode, speechFetch } = cutting({}, { 'speech-openai': 'sk-speech' });
                    (runtime?.db as AnimeDb).setSeries(episode.animeId, 'Naruto Classic', 1);
                    await runtime?.handlers.subtitles.generate({ episodeId: episode.id, audioLanguage: 'Japanese', language: 'Japanese' });
                    expect([formOf(speechFetch, 'piece-0.mp3').get('prompt'), formOf(speechFetch, 'piece-1.mp3').get('prompt')]).toEqual(['Naruto Classic', 'Naruto Classic']);
                });

                it.each(['English', 'Spanish'] as const)('transcribes and has the language model translate the text into %s, telling it the lines were heard from the audio of the series, never asking for the translations of the service', async (language) => {
                    const llmFetch = vi.fn<LlmFetch>(async () => {
                        return new Response(JSON.stringify({ choices: [{ message: { content: '[{"i":1,"text":"Hello"},{"i":2,"text":"Bye"}]' } }] }), { status: 200 });
                    });
                    const { runtime, episode, folder, speechFetch } = cutting({ translateProvider: 'openai', translateModel: 'chat-model' }, { 'speech-openai': 'sk-speech', openai: 'sk-translate' }, textAnswers(), llmFetch);
                    expect(await runtime?.handlers.subtitles.generate({ episodeId: episode.id, audioLanguage: 'Japanese', language })).toMatchObject({ ok: true, generated: { id: `generated-${language}` } });
                    expect(speechFetch.mock.calls.map((call) => {
                        return call[0];
                    })).toEqual(['https://api.openai.com/v1/audio/transcriptions', 'https://api.openai.com/v1/audio/transcriptions']);
                    expect(llmFetch).toHaveBeenCalledTimes(1);
                    const [url, init] = llmFetch.mock.calls[0] as [string, RequestInit];
                    expect(url).toBe('https://api.openai.com/v1/chat/completions');
                    expect(JSON.parse(init.body as string)).toEqual({
                        model: 'chat-model',
                        messages: [
                            { role: 'system', content: systemPromptFor(language, { title: 'Naruto' }) },
                            { role: 'user', content: '[{"i":1,"source":"こんにちは"},{"i":2,"source":"またね"}]' }
                        ]
                    });
                    expect(readFileSync(join(folder, `Naruto Episode 1.generated-${language}.vtt`), 'utf-8')).toBe('WEBVTT\n\n00:00:00.750 --> 00:00:03.200\nHello\n\n00:00:03.750 --> 00:00:06.200\nBye\n');
                });

                it('only transcribes, with no language model, when the audio is spoken in the language of the subtitle', async () => {
                    const llmFetch = vi.fn<LlmFetch>();
                    const { runtime, episode, getLlmToken } = cutting({ translateProvider: 'openai', translateModel: 'chat-model' }, { 'speech-openai': 'sk-speech', openai: 'sk-translate' }, textAnswers(), llmFetch);
                    expect(await runtime?.handlers.subtitles.generate({ episodeId: episode.id, audioLanguage: 'Japanese', language: 'Japanese' })).toMatchObject({ ok: true });
                    expect(llmFetch).not.toHaveBeenCalled();
                    expect(getLlmToken.mock.calls).toEqual([['speech-openai']]);
                });

                it('cancels the requests to OpenAI when the user cancels the subtitle', async () => {
                    const speechFetch = pendingFetch();
                    await expectCancelled(cutting({}, { 'speech-openai': 'sk-speech' }, speechFetch), speechFetch);
                });

                it('says how many requests the audio goes in, one for each piece, decoding it without asking the service', async () => {
                    const { runtime, episode, video, speechFetch, ffmpeg, audio } = cutting({}, { 'speech-openai': 'sk-speech' });
                    expect(await runtime?.handlers.subtitles.estimateGeneration(episode.id)).toEqual({ ok: true, seconds: 1500, parts: 2, approxBytes: 6_000_000 });
                    expect(ffmpeg.mock.calls.map((call) => {
                        return call[0];
                    })).toEqual([
                        ['-hide_banner', '-nostdin', '-i', video],
                        ['-hide_banner', '-nostdin', '-y', '-v', 'error', '-i', video, '-vn', '-af', 'aresample=first_pts=0,highpass=f=250,lowpass=f=3500', '-ac', '1', '-ar', '16000', '-f', 's16le', join(WORK, 'speech.pcm')]
                    ]);
                    expect(audio.removed).toEqual([WORK]);
                    expect(speechFetch).not.toHaveBeenCalled();
                });
            });

            describe('with Gemini as the speech service', () => {
                function geminiTranscribeAnswer(): Response {
                    return new Response(
                        JSON.stringify({
                            status: 'completed',
                            outputs: [
                                {
                                    annotations: [
                                        { type: 'word_info', text: 'おはよう。', start_offset: '1.0s', end_offset: '1.8s', speaker: 'spk_0' },
                                        { type: 'word_info', text: 'ただいま。', start_offset: '2.5s', end_offset: '3.2s', speaker: 'spk_1' }
                                    ]
                                }
                            ]
                        }),
                        { status: 200 }
                    );
                }

                it('always uses gemini-transcribe-1 via the Interactions API regardless of stored model and only transcribes when languages match', async () => {
                    const speechFetch = vi.fn(async () => {
                        return geminiTranscribeAnswer();
                    });
                    const { runtime, episode, folder, getLlmToken, ffmpeg } = generating({ transcribeProvider: 'gemini', transcribeModel: 'old-model-ignored', transcribeBaseUrl: '' }, 'gem-key', speechFetch);
                    expect(await runtime?.handlers.subtitles.generate({ episodeId: episode.id, audioLanguage: 'Japanese', language: 'Japanese' })).toEqual({
                        ok: true,
                        tracks: [{ id: 'generated-Japanese', label: 'Japanese', kind: 'generated' }],
                        generated: { id: 'generated-Japanese', label: 'Japanese', kind: 'generated' }
                    });
                    expect(readFileSync(join(folder, 'Naruto Episode 1.generated-Japanese.vtt'), 'utf-8')).toBe(
                        'WEBVTT\n\n00:00:00.800 --> 00:00:01.800\nおはよう。\n\n00:00:02.300 --> 00:00:03.300\nただいま。\n'
                    );
                    expect(getLlmToken).toHaveBeenCalledTimes(1);
                    expect(getLlmToken).toHaveBeenCalledWith('speech-gemini');
                    expect(speechFetch).toHaveBeenCalledTimes(1);
                    const [url, init] = speechFetch.mock.calls[0] as unknown as [string, RequestInit];
                    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/interactions');
                    expect(init.headers).toEqual({ 'Content-Type': 'application/json', 'x-goog-api-key': 'gem-key' });
                    expect(JSON.parse(init.body as string)).toEqual({
                        model: 'gemini-transcribe-1',
                        input: [{ type: 'audio', mime_type: 'audio/mp3', data: Buffer.from([1, 2, 3]).toString('base64') }],
                        generation_config: {
                            transcription_config: {
                                language_codes: ['ja-JP'],
                                mode: {
                                    type: 'verbatim',
                                    diarization_mode: 'speaker',
                                    timestamp_granularities: ['word']
                                }
                            }
                        }
                    });
                    const ffmpegArgs = ffmpeg.mock.calls[0]?.[0] ?? [];
                    expect(ffmpegArgs.slice(ffmpegArgs.indexOf('-segment_time')).slice(0, 2)).toEqual(['-segment_time', '600']);
                });

                it('uses the address of the settings instead of the default Gemini address', async () => {
                    const speechFetch = vi.fn(async () => {
                        return geminiTranscribeAnswer();
                    });
                    const { runtime, episode } = generating({ transcribeProvider: 'gemini', transcribeModel: '', transcribeBaseUrl: 'http://localhost:9000/v1beta' }, 'gem-key', speechFetch);
                    await runtime?.handlers.subtitles.generate({ episodeId: episode.id, audioLanguage: 'Japanese', language: 'Japanese' });
                    expect((speechFetch.mock.calls[0] as unknown as [string])[0]).toBe('http://localhost:9000/v1beta/interactions');
                });

                it('says no-token when Gemini has no speech token, and takes no audio out', async () => {
                    const speechFetch = vi.fn(async () => {
                        return geminiTranscribeAnswer();
                    });
                    const { runtime, episode, ffmpeg } = generating({ transcribeProvider: 'gemini', transcribeModel: '', transcribeBaseUrl: '' }, null, speechFetch);
                    expect(await runtime?.handlers.subtitles.generate({ episodeId: episode.id, audioLanguage: 'Japanese', language: 'Japanese' })).toEqual({ ok: false, reason: 'no-token' });
                    expect(ffmpeg).not.toHaveBeenCalled();
                    expect(speechFetch).not.toHaveBeenCalled();
                });

                it('requires the translation service when Gemini generates a subtitle in another language', async () => {
                    const speechFetch = vi.fn(async () => {
                        return geminiTranscribeAnswer();
                    });
                    const { runtime, episode, ffmpeg } = generating({ transcribeProvider: 'gemini', transcribeModel: '', transcribeBaseUrl: '' }, 'gem-key', speechFetch);
                    expect(await runtime?.handlers.subtitles.generate({ episodeId: episode.id, audioLanguage: 'Japanese', language: 'Spanish' })).toEqual({ ok: false, reason: 'no-translation-model' });
                    expect(ffmpeg).not.toHaveBeenCalled();
                    expect(speechFetch).not.toHaveBeenCalled();
                });

                it('gives what Gemini said when it refuses the key, and saves nothing', async () => {
                    const speechFetch = vi.fn(async () => {
                        return new Response('API key not valid', { status: 400 });
                    });
                    const { runtime, episode, folder } = generating({ transcribeProvider: 'gemini', transcribeModel: '', transcribeBaseUrl: '' }, 'gem-key', speechFetch);
                    expect(await runtime?.handlers.subtitles.generate({ episodeId: episode.id, audioLanguage: 'Japanese', language: 'Japanese' })).toEqual({
                        ok: false,
                        reason: 'failed',
                        error: { code: 'INVALID_TOKEN', raw: 'API key not valid' }
                    });
                    expect(existsSync(join(folder, 'Naruto Episode 1.generated-Japanese.vtt'))).toBe(false);
                });

                it('estimates 10-minute parts for Gemini regardless of stored model', async () => {
                    const { video, given } = downloaded();
                    const runtime = open({
                        ...given,
                        getSettings: () => {
                            return { ...DEFAULT_SETTINGS, transcribeProvider: 'gemini', transcribeModel: 'old-model-ignored' };
                        },
                        runFfmpeg: vi.fn(async () => {
                            return { code: 1, stderr: PROBE };
                        })
                    });
                    const episode = addEpisode(runtime, video);
                    expect(await runtime?.handlers.subtitles.estimateGeneration(episode.id)).toEqual({ ok: true, seconds: 1500, parts: 3, approxBytes: 6_000_000 });
                });

                it('routes Gemini through the Interactions API, forwards speaker turns and AniList context to the translation LLM, and reports transcribe-translate phases', async () => {
                    const speechFetch = vi.fn(async () => {
                        return geminiTranscribeAnswer();
                    });
                    const llmFetch = vi.fn(async () => {
                        return new Response(JSON.stringify({ choices: [{ message: { content: '[{"i":1,"text":"Bom dia."},{"i":2,"text":"Voltei."}]' } }] }), { status: 200 });
                    });
                    const contextFetch = vi.fn<typeof fetch>(async () => {
                        return new Response(
                            JSON.stringify({
                                data: {
                                    Media: {
                                        title: { romaji: 'Naruto', english: 'Naruto', native: 'ナルト' },
                                        description: 'A young ninja seeks recognition.',
                                        characters: { nodes: [{ gender: 'Male', name: { full: 'Naruto Uzumaki', native: 'うずまきナルト' } }] }
                                    }
                                }
                            }),
                            { status: 200 }
                        );
                    });
                    const { video, folder, given } = downloaded();
                    const send = vi.fn();
                    const runtime = open({
                        ...given,
                        send,
                        getSettings: () => {
                            return {
                                ...DEFAULT_SETTINGS,
                                transcribeProvider: 'gemini',
                                transcribeModel: 'ignored-legacy-model',
                                translateProvider: 'openai',
                                translateModel: 'gpt-4o-mini'
                            };
                        },
                        getLlmToken: (slot) => {
                            return slot === 'speech-gemini' ? 'gem-key' : slot === 'openai' ? 'llm-key' : null;
                        },
                        runFfmpeg: vi.fn(async () => {
                            return { code: 0, stderr: '' };
                        }),
                        audioFiles: {
                            makeDirectory: () => {
                                return '/work';
                            },
                            list: () => {
                                return ['part-000.mp3'];
                            },
                            read: () => {
                                return new Uint8Array([1, 2, 3]);
                            },
                            size: () => {
                                return 3;
                            },
                            remove: vi.fn()
                        },
                        speechFetch,
                        llmFetch,
                        contextFetch
                    });
                    const episode = addEpisode(runtime, video);
                    runtime?.db.saveAiring(episode.animeId, 20, 'finished');
                    const result = await runtime?.handlers.subtitles.generate({ episodeId: episode.id, audioLanguage: 'Japanese', language: 'Portuguese (Brazil)' });
                    expect(result).toEqual({
                        ok: true,
                        tracks: [{ id: 'generated-Portuguese (Brazil)', label: 'Portuguese (Brazil)', kind: 'generated' }],
                        generated: { id: 'generated-Portuguese (Brazil)', label: 'Portuguese (Brazil)', kind: 'generated' }
                    });
                    expect((speechFetch.mock.calls[0] as unknown as [string])[0]).toBe('https://generativelanguage.googleapis.com/v1beta/interactions');
                    const speechBody = JSON.parse((speechFetch.mock.calls[0] as unknown as [string, RequestInit])[1].body as string) as { model: string };
                    expect(speechBody.model).toBe('gemini-transcribe-1');
                    expect(contextFetch).toHaveBeenCalledTimes(1);
                    const llmBody = JSON.parse((llmFetch.mock.calls[0] as unknown as [string, RequestInit])[1].body as string) as { messages: Array<{ role: string; content: string }> };
                    expect(llmBody.messages[0]?.content).toContain('Series: Naruto (ナルト)\nPremise: A young ninja seeks recognition.\nCharacters: Naruto Uzumaki (うずまきナルト, Male)');
                    expect(llmBody.messages[0]?.content).toContain('1: spk_0, 2: spk_1');
                    expect(readFileSync(join(folder, 'Naruto Episode 1.generated-Portuguese (Brazil).vtt'), 'utf-8')).toBe(
                        'WEBVTT\n\n00:00:00.800 --> 00:00:01.800\nBom dia.\n\n00:00:02.300 --> 00:00:03.300\nVoltei.\n'
                    );
                    const phases = send.mock.calls
                        .filter((call) => {
                            return call[0] === IPC.eventSubtitleGeneration && (call[1] as { phase?: string }).phase !== undefined;
                        })
                        .map((call) => {
                            const job = call[1] as { phase: string; plan: string };
                            return [job.phase, job.plan];
                        });
                    expect(phases).toEqual([
                        ['extracting', 'transcribe-translate'],
                        ['sending', 'transcribe-translate'],
                        ['sending', 'transcribe-translate'],
                        ['translating', 'transcribe-translate'],
                        ['translating', 'transcribe-translate'],
                        ['translating', 'transcribe-translate'],
                        ['saving', 'transcribe-translate'],
                        ['saving', 'transcribe-translate']
                    ]);
                });

                it('retries a 503 high-demand response from Gemini and succeeds', async () => {
                    let calls = 0;
                    const speechFetch = vi.fn(async () => {
                        calls += 1;
                        return calls === 1 ? new Response('high demand', { status: 503, headers: { 'retry-after': '0.001' } }) : geminiTranscribeAnswer();
                    });
                    const { runtime, episode } = generating({ transcribeProvider: 'gemini', transcribeModel: '', transcribeBaseUrl: '' }, 'gem-key', speechFetch);
                    expect(await runtime?.handlers.subtitles.generate({ episodeId: episode.id, audioLanguage: 'Japanese', language: 'Japanese' })).toEqual({
                        ok: true,
                        tracks: [{ id: 'generated-Japanese', label: 'Japanese', kind: 'generated' }],
                        generated: { id: 'generated-Japanese', label: 'Japanese', kind: 'generated' }
                    });
                    expect(speechFetch).toHaveBeenCalledTimes(2);
                });

                it('cancels the request to Gemini when the user cancels the subtitle', async () => {
                    const speechFetch = pendingFetch();
                    await expectCancelled(generating({ transcribeProvider: 'gemini', transcribeModel: '', transcribeBaseUrl: '' }, 'gem-key', speechFetch), speechFetch);
                });

                it('drops the words Gemini puts after the end of the part', async () => {
                    const speechFetch = vi.fn(async () => {
                        return new Response(
                            JSON.stringify({
                                status: 'completed',
                                word_info: [
                                    { text: 'はい。', start_offset: '1s', end_offset: '2s' },
                                    { text: '幻。', start_offset: '20s', end_offset: '21s' }
                                ]
                            }),
                            { status: 200 }
                        );
                    });
                    const list = Buffer.from('part-000.mp3,0.000000,10.000000\n', 'utf-8');
                    const { runtime, episode, folder } = generating({ transcribeProvider: 'gemini', transcribeModel: '', transcribeBaseUrl: '' }, 'gem-key', speechFetch, fakeFfmpeg(), {
                        list: () => {
                            return ['part-000.mp3', 'parts.csv'];
                        },
                        read: (path) => {
                            return path.endsWith('parts.csv') ? new Uint8Array(list) : new Uint8Array([1, 2, 3]);
                        }
                    });
                    expect(await runtime?.handlers.subtitles.generate({ episodeId: episode.id, audioLanguage: 'Japanese', language: 'Japanese' })).toEqual({
                        ok: true,
                        tracks: [{ id: 'generated-Japanese', label: 'Japanese', kind: 'generated' }],
                        generated: { id: 'generated-Japanese', label: 'Japanese', kind: 'generated' }
                    });
                    expect(readFileSync(join(folder, 'Naruto Episode 1.generated-Japanese.vtt'), 'utf-8')).toBe('WEBVTT\n\n00:00:00.800 --> 00:00:02.000\nはい。\n');
                });

                it('surfaces Gemini BAD_RESPONSE when the Interactions payload lacks word timestamps', async () => {
                    const speechFetch = vi.fn(async () => {
                        return new Response(JSON.stringify({ status: 'completed', output_text: 'no timestamps' }), { status: 200 });
                    });
                    const { runtime, episode } = generating({ transcribeProvider: 'gemini', transcribeModel: '', transcribeBaseUrl: '' }, 'gem-key', speechFetch);
                    expect(await runtime?.handlers.subtitles.generate({ episodeId: episode.id, audioLanguage: 'Japanese', language: 'Japanese' })).toEqual({
                        ok: false,
                        reason: 'failed',
                        error: {
                            code: 'BAD_RESPONSE',
                            raw: 'The answer does not contain word timestamps: {"status":"completed","output_text":"no timestamps"}'
                        }
                    });
                    expect(speechFetch).toHaveBeenCalledTimes(2);
                });
            });

            it.skipIf(process.platform === 'win32')('runs the ffmpeg of the settings when no other way to run it is given', async () => {
                const { root, video, given } = downloaded();
                const script = join(root, 'fake-ffmpeg.sh');
                writeFileSync(script, `#!/bin/sh\necho "${PROBE.replace(/\n/g, '\\n')}" >&2\nexit 1\n`, { mode: 0o755 });
                const runtime = open({ ...given, getSettings: () => { return { ...DEFAULT_SETTINGS, ...OTHER_SERVICE, ffmpegPath: script }; } });
                const episode = addEpisode(runtime, video);
                expect(await runtime?.handlers.subtitles.estimateGeneration(episode.id)).toEqual({ ok: true, seconds: 1500, parts: 3, approxBytes: 6_000_000 });
            });
        });
    });

    it('does not serve a downloaded episode that has no file recorded', () => {
        const runtime = open(options().options);
        const db = runtime?.db as AnimeDb;
        const episode = db.ensureEpisode(db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 1 }).id, '1');
        db.markFailed(episode.id, 'error', null);
        expect(runtime?.media.resolve('episode', episode.id, '')).toBeNull();
    });

    it('tells the screen when the library changes', () => {
        const { send, options: given } = options();
        open(given)?.handlers.onLibraryChanged();
        expect(send).toHaveBeenCalledWith(IPC.eventAnimeLibrary);
    });

    it('deletes files for the handlers', () => {
        const { root, options: given } = options();
        const runtime = open(given);
        const video = join(root, 'a.mp4');
        writeFileSync(video, 'x');
        runtime?.handlers.removeFiles([video, join(root, 'missing.vtt')]);
        expect(existsSync(video)).toBe(false);
    });

    it('has a stream handler that refuses what it was not asked to open', async () => {
        const { options: given } = options();
        const runtime = open(given);
        expect((await (runtime?.streamHandler as (request: Request) => Promise<Response>)(new Request('pullwave-stream://p/unknown/abc'))).status).toBe(404);

        const stream = runtime?.handlers.streams.create({ url: 'http://127.0.0.1:1/a.m3u8', subtitleUrl: null, referer: null, subtitles: [] });
        expect(stream?.url).toMatch(/^pullwave-stream:\/\/p\//);
        runtime?.handlers.streams.close(stream?.sessionId ?? '');
        expect((await (runtime?.streamHandler as (request: Request) => Promise<Response>)(new Request(stream?.url ?? ''))).status).toBe(404);
    });

    it('removes folders and tells where the anime go, for the handlers', () => {
        const { root, options: given } = options();
        const runtime = open(given);
        const folder = join(root, 'Downloads', 'Pullwave Anime', 'Naruto');
        mkdirSync(join(folder, 'nested'), { recursive: true });
        writeFileSync(join(folder, 'a.part'), 'x');

        runtime?.handlers.removeFolders([folder]);

        expect(existsSync(folder)).toBe(false);
        expect(runtime?.handlers.baseDirectory()).toBe(join(root, 'Downloads', 'Pullwave Anime'));
    });

    it('removes the folder of an episode for the handlers only when it is empty', () => {
        const { root, options: given } = options();
        const runtime = open(given);
        const empty = join(root, 'Naruto', 'Episode 1');
        const full = join(root, 'Naruto', 'Episode 2');
        mkdirSync(empty, { recursive: true });
        mkdirSync(full, { recursive: true });
        writeFileSync(join(full, 'a.vtt'), 'x');

        runtime?.handlers.removeEmptyFolders([empty, full, join(root, 'Naruto', 'Episode 3')]);

        expect(existsSync(empty)).toBe(false);
        expect(existsSync(join(full, 'a.vtt'))).toBe(true);
    });

    it('opens folders through the function it was given, and does nothing without one', () => {
        const openFolder = vi.fn();
        open({ ...options().options, openFolder })?.handlers.openFolder('/lib/Naruto');
        expect(openFolder).toHaveBeenCalledTimes(1);
        expect(openFolder).toHaveBeenCalledWith('/lib/Naruto');
        expect(() => {
            open(options().options)?.handlers.openFolder('/lib/Naruto');
        }).not.toThrow();
    });

    describe('importing a folder of anime', () => {
        function folderOfAnime(root: string): string {
            const folder = join(root, 'Downloads', 'Pullwave Anime', 'backup');
            mkdirSync(join(folder, 'Naruto', 'Episode 1'), { recursive: true });
            mkdirSync(join(folder, 'Naruto', 'Episode 2'), { recursive: true });
            writeFileSync(join(folder, 'Naruto', 'Episode 1', 'Naruto Episode 1.mp4'), 'abc');
            writeFileSync(join(folder, 'Naruto', 'Episode 2', 'Naruto Episode 2.mp4'), 'abcdef');
            writeFileSync(
                join(folder, 'Naruto', 'Episode 2', 'pullwave.json'),
                JSON.stringify({ version: 1, title: 'Naruto', query: 'naruto', searchIndex: 2, number: '2', positionSeconds: 50, durationSeconds: 100, watched: true })
            );
            return folder;
        }

        it('adds what is in the folder the user chose, starting at the folder of the anime', async () => {
            const { root, options: given } = options();
            const folder = folderOfAnime(root);
            const chooseLibraryFolder = vi.fn(async () => {
                return folder;
            });
            const runtime = open({ ...given, chooseLibraryFolder });

            expect(await runtime?.handlers.importLibrary()).toEqual({ ok: true, added: 2, relinked: 0, skipped: 0, ignored: 0 });
            expect(chooseLibraryFolder).toHaveBeenCalledTimes(1);
            expect(chooseLibraryFolder).toHaveBeenCalledWith(join(root, 'Downloads', 'Pullwave Anime'));
            const list = runtime?.db.list() ?? [];
            expect(
                list.map((anime) => {
                    return [anime.title, anime.searchIndex, anime.episodes.length];
                })
            ).toEqual([['Naruto', 2, 2]]);
            expect(list[0]?.episodes.find((episode) => {
                return episode.number === '2';
            })).toMatchObject({ number: '2', status: 'done', sizeBytes: 6, positionSeconds: 50, watched: true });
        });

        it('does not bring back the place an anime had in the search of another source', async () => {
            const { root, options: given } = options();
            const folder = folderOfAnime(root);
            const script = join(root, 'ani-cli');
            writeFileSync(script, 'miruro_base="https://miruro.cx"\n');
            const runtime = open({ ...given, customScriptPath: () => { return script; }, chooseLibraryFolder: async () => { return folder; } });
            await runtime?.handlers.importLibrary();
            expect(runtime?.db.list().map((anime) => {
                return [anime.title, anime.searchIndex];
            })).toEqual([['Naruto', 0]]);
        });

        it('writes the metadata of what it added, so the next time they are known exactly', async () => {
            const { root, options: given } = options();
            const folder = folderOfAnime(root);
            const runtime = open({ ...given, chooseLibraryFolder: async () => { return folder; } });
            await runtime?.handlers.importLibrary();
            expect(JSON.parse(readFileSync(join(folder, 'Naruto', 'Episode 1', 'pullwave.json'), 'utf-8'))).toEqual({
                version: 1,
                title: 'Naruto',
                query: 'Naruto',
                searchIndex: 0,
                audio: 'sub',
                number: '1',
                positionSeconds: 0,
                durationSeconds: 0,
                watched: false
            });
        });

        it('accepts the folder of the anime itself', async () => {
            const { root, options: given } = options();
            const folder = join(root, 'Downloads', 'Pullwave Anime');
            mkdirSync(join(folder, 'Naruto', 'Episode 1'), { recursive: true });
            writeFileSync(join(folder, 'Naruto', 'Episode 1', 'Naruto Episode 1.mp4'), 'abc');
            const runtime = open({ ...given, chooseLibraryFolder: async () => { return folder; } });
            expect(await runtime?.handlers.importLibrary()).toEqual({ ok: true, added: 1, relinked: 0, skipped: 0, ignored: 0 });
        });

        it('accepts a folder inside the anime folder of the settings', async () => {
            const { root, options: given } = options();
            const base = join(root, 'media');
            mkdirSync(join(base, 'Naruto', 'Episode 1'), { recursive: true });
            writeFileSync(join(base, 'Naruto', 'Episode 1', 'Naruto Episode 1.mp4'), 'abc');
            const runtime = open({
                ...given,
                getSettings: () => {
                    return { ...DEFAULT_SETTINGS, animeDownloadDir: base };
                },
                chooseLibraryFolder: async () => {
                    return join(base, 'Naruto');
                }
            });
            expect(await runtime?.handlers.importLibrary()).toEqual({ ok: true, added: 1, relinked: 0, skipped: 0, ignored: 0 });
        });

        it('refuses a folder that is outside the anime folder and adds nothing', async () => {
            const { root, options: given } = options();
            const outside = join(root, 'backup');
            mkdirSync(join(outside, 'Naruto', 'Episode 1'), { recursive: true });
            writeFileSync(join(outside, 'Naruto', 'Episode 1', 'Naruto Episode 1.mp4'), 'abc');
            const runtime = open({ ...given, chooseLibraryFolder: async () => { return outside; } });

            expect(await runtime?.handlers.importLibrary()).toEqual({ ok: false, reason: 'outside', folder: join(root, 'Downloads', 'Pullwave Anime') });
            expect(runtime?.db.list()).toEqual([]);
        });

        it('refuses a folder beside the anime folder whose name starts the same', async () => {
            const { root, options: given } = options();
            const beside = join(root, 'Downloads', 'Pullwave Anime Old');
            mkdirSync(join(beside, 'Naruto', 'Episode 1'), { recursive: true });
            writeFileSync(join(beside, 'Naruto', 'Episode 1', 'Naruto Episode 1.mp4'), 'abc');
            const runtime = open({ ...given, chooseLibraryFolder: async () => { return beside; } });
            expect(await runtime?.handlers.importLibrary()).toEqual({ ok: false, reason: 'outside', folder: join(root, 'Downloads', 'Pullwave Anime') });
            expect(runtime?.db.list()).toEqual([]);
        });

        it('refuses the folder above the anime folder', async () => {
            const { root, options: given } = options();
            const runtime = open({ ...given, chooseLibraryFolder: async () => { return join(root, 'Downloads'); } });
            expect(await runtime?.handlers.importLibrary()).toEqual({ ok: false, reason: 'outside', folder: join(root, 'Downloads', 'Pullwave Anime') });
        });

        it('does nothing when the user gives up or there is no way to ask', async () => {
            const { root, options: given } = options();
            folderOfAnime(root);
            const cancelled = open({ ...given, chooseLibraryFolder: async () => { return null; } });
            expect(await cancelled?.handlers.importLibrary()).toEqual({ ok: false, reason: 'cancelled' });
            expect(cancelled?.db.list()).toEqual([]);
            expect(await open(options().options)?.handlers.importLibrary()).toEqual({ ok: false, reason: 'cancelled' });
        });

        it('says which episodes have lost their file and refreshes the metadata when the progress is saved', () => {
            const { root, options: given } = options();
            const runtime = open(given);
            const folder = join(root, 'Naruto', 'Episode 1');
            mkdirSync(folder, { recursive: true });
            const video = join(folder, 'Naruto Episode 1.mp4');
            writeFileSync(video, 'x');
            const anime = (runtime?.db as AnimeDb).upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 1 });
            const episode = (runtime?.db as AnimeDb).ensureEpisode(anime.id, '1');
            (runtime?.db as AnimeDb).markDone(episode.id, video, 1);

            expect(runtime?.handlers.fileExists(video)).toBe(true);
            expect(runtime?.handlers.fileExists(join(folder, 'gone.mp4'))).toBe(false);
            runtime?.handlers.refreshMetadata(episode.id);
            expect(JSON.parse(readFileSync(join(folder, 'pullwave.json'), 'utf-8'))).toMatchObject({ title: 'Naruto', searchIndex: 1, number: '1' });
        });

        it('refreshes sidecar metadata for done episodes of shifted anime and skips non-done episodes', () => {
            const { root, options: given } = options();
            const runtime = open(given);
            const db = runtime?.db as AnimeDb;
            const folder = join(root, 'Frieren', 'Season 1', 'Episode 1');
            mkdirSync(folder, { recursive: true });
            const video = join(folder, 'Frieren Episode 1.mp4');
            writeFileSync(video, 'x');
            const first = db.upsertAnime({ title: 'Frieren', query: 'frieren', searchIndex: 1 });
            db.setSeries(first.id, 'Frieren', 1);
            const doneEpisode = db.ensureEpisode(first.id, '1');
            db.markDone(doneEpisode.id, video, 1);
            db.registerEpisodes(first.id, ['2']);

            const added = runtime?.queue.addToLibrary({ title: 'Frieren OVA', query: 'frieren ova', index: 2, episodes: ['1'], series: 'Frieren', season: 1, seasonName: 'OVA' });
            expect(added).toMatchObject({ ok: true, anime: { series: 'Frieren', season: 1, seasonName: 'OVA' } });
            expect(JSON.parse(readFileSync(join(folder, 'pullwave.json'), 'utf-8'))).toMatchObject({ title: 'Frieren', series: 'Frieren', season: 2, number: '1' });
        });
    });

    describe('checking the audio of the downloaded episodes', () => {
        const VIDEO_AND_AUDIO = 'Duration: 00:23:40.04, start: 0.000000, bitrate: 4477 kb/s\n  Stream #0:0(und): Video: h264, 1920x1080\n  Stream #0:1(jpn): Audio: aac (LC), 48000 Hz, stereo';
        const VIDEO_ONLY = 'Duration: 00:23:40.04, start: 0.000000, bitrate: 4477 kb/s\n  Stream #0:0(und): Video: h264, 1920x1080';

        function withFiles(names: string[], ffmpeg: FfmpegRunner) {
            const { root, options: given } = options();
            const runtime = open({ ...given, runFfmpeg: ffmpeg });
            const db = runtime?.db as AnimeDb;
            const anime = db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 1 });
            const paths = names.map((name, index) => {
                const path = join(root, `${name}.mp4`);
                writeFileSync(path, 'video');
                db.markDone(db.ensureEpisode(anime.id, String(index + 1)).id, path, 5);
                return path;
            });
            return { runtime, db, paths, root, anime };
        }

        function answering(byPath: Record<string, string | null>) {
            return vi.fn<FfmpegRunner>(async (args) => {
                const stderr = byPath[args[3] as string];
                return stderr === null || stderr === undefined ? { code: null, stderr: '' } : { code: 1, stderr };
            });
        }

        it('looks at every downloaded episode with ffmpeg, marks the ones with no audio and says what it found', async () => {
            const answers: Record<string, string | null> = {};
            const probe = answering(answers);
            const { runtime, db, paths } = withFiles(['one', 'two'], probe);
            answers[paths[0] as string] = VIDEO_ONLY;
            answers[paths[1] as string] = VIDEO_AND_AUDIO;

            expect(await runtime?.handlers.checkAudio()).toEqual({ ok: true, checked: 2, withoutAudio: 1, unreadable: 0, unreadableIds: [], missing: 0 });

            expect(probe.mock.calls).toEqual([
                [['-hide_banner', '-nostdin', '-i', paths[0]], undefined],
                [['-hide_banner', '-nostdin', '-i', paths[1]], undefined]
            ]);
            expect(db.getEpisode(1)).toMatchObject({ noAudio: true });
            expect(db.getEpisode(2)).toMatchObject({ noAudio: false });
            expect(db.episodesToCheckAudio()).toEqual([]);
        });

        it('counts the episodes whose file is not there and the videos ffmpeg could not read, and leaves them to be looked at later', async () => {
            const answers: Record<string, string | null> = {};
            const probe = answering(answers);
            const { runtime, db, paths } = withFiles(['one', 'two', 'three'], probe);
            rmSync(paths[0] as string);
            answers[paths[1] as string] = null;
            answers[paths[2] as string] = VIDEO_AND_AUDIO;

            expect(await runtime?.handlers.checkAudio()).toEqual({ ok: true, checked: 1, withoutAudio: 0, unreadable: 1, unreadableIds: [2], missing: 1 });

            expect(probe).toHaveBeenCalledTimes(2);
            expect(
                db.episodesToCheckAudio().map((episode) => {
                    return episode.filePath;
                })
            ).toEqual([paths[0], paths[1]]);
            expect(db.getEpisode(3)).toMatchObject({ noAudio: false });
        });

        it('does not start a second check while one is going on, and accepts another once it ends', async () => {
            let release: (result: { code: number; stderr: string }) => void = () => {
                return undefined;
            };
            const probe = vi.fn<FfmpegRunner>(() => {
                return new Promise((resolve) => {
                    release = resolve;
                });
            });
            const { runtime } = withFiles(['one'], probe);

            const first = runtime?.handlers.checkAudio();
            await flush();
            expect(await runtime?.handlers.checkAudio()).toEqual({ ok: false, reason: 'busy' });
            release({ code: 1, stderr: VIDEO_AND_AUDIO });

            expect(await first).toEqual({ ok: true, checked: 1, withoutAudio: 0, unreadable: 0, unreadableIds: [], missing: 0 });
            expect(await runtime?.handlers.checkAudio()).toEqual({ ok: true, checked: 0, withoutAudio: 0, unreadable: 0, unreadableIds: [], missing: 0 });
            expect(probe).toHaveBeenCalledTimes(1);
        });

        it('lets another check start after one that failed', async () => {
            const probe = vi.fn<FfmpegRunner>(async () => {
                return { code: 1, stderr: VIDEO_AND_AUDIO };
            });
            const { runtime } = withFiles(['one'], probe);
            probe.mockRejectedValueOnce(new Error('spawn ffmpeg ENOENT'));

            expect(await runtime?.handlers.checkAudio()).toEqual({ ok: true, checked: 0, withoutAudio: 0, unreadable: 1, unreadableIds: [1], missing: 0 });
            expect(await runtime?.handlers.checkAudio()).toEqual({ ok: true, checked: 1, withoutAudio: 0, unreadable: 0, unreadableIds: [], missing: 0 });
        });

        describe('repairing the videos that are hidden behind a picture', () => {
            const chunk = (type: string, size: number): Buffer => {
                const head = Buffer.alloc(8);
                head.writeUInt32BE(size, 0);
                head.write(type, 4, 'ascii');
                return Buffer.concat([head, Buffer.alloc(size, 7), Buffer.alloc(4, 0xcd)]);
            };
            const PICTURE = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', 13), chunk('IDAT', 13), chunk('IEND', 0)]);
            const SEGMENTS = [1, 2, 3].map((fill) => {
                return Buffer.concat([Buffer.from([0x47]), Buffer.alloc(999, fill)]);
            });
            const VIDEO = Buffer.concat(SEGMENTS);
            const HIDDEN = Buffer.concat(
                SEGMENTS.map((segment) => {
                    return Buffer.concat([PICTURE, segment]);
                })
            );

            function copying() {
                return vi.fn<FfmpegRunner>(async (args) => {
                    if (args.includes('-f')) {
                        writeFileSync(args[args.length - 1] as string, readFileSync(args[args.indexOf('-i') + 1] as string));
                        return { code: 0, stderr: '' };
                    }
                    return { code: 1, stderr: VIDEO_AND_AUDIO };
                });
            }

            it('takes the pictures out of the file of each episode it is asked for, saves the new size and looks at the audio again', async () => {
                const { runtime, db, paths } = withFiles(['one', 'two'], copying());
                writeFileSync(paths[0] as string, HIDDEN);

                expect(await runtime?.handlers.repairEpisodes([1, 2])).toEqual({ ok: true, repaired: 1, failed: 0, skipped: 1 });

                expect(readFileSync(paths[0] as string)).toEqual(VIDEO);
                expect(readFileSync(paths[1] as string, 'utf-8')).toBe('video');
                expect(db.getEpisode(1)).toMatchObject({ status: 'done', filePath: paths[0], sizeBytes: VIDEO.length, noAudio: false });
                expect(db.getEpisode(2)).toMatchObject({ sizeBytes: 5 });
                expect(db.episodesToCheckAudio().map((episode) => { return episode.id; })).toEqual([2]);
            });

            it('says how many could not be repaired, and leaves their files as they were', async () => {
                const failing = vi.fn<FfmpegRunner>(async () => {
                    return { code: 1, stderr: 'Invalid data found when processing input' };
                });
                const { runtime, db, paths } = withFiles(['one'], failing);
                writeFileSync(paths[0] as string, HIDDEN);

                expect(await runtime?.handlers.repairEpisodes([1])).toEqual({ ok: true, repaired: 0, failed: 1, skipped: 0 });

                expect(readFileSync(paths[0] as string)).toEqual(HIDDEN);
                expect(db.getEpisode(1)).toMatchObject({ sizeBytes: 5 });
            });

            it('does not start a second repair while one is going on, and lets another one start after it', async () => {
                let release: () => void = () => {
                    return undefined;
                };
                const held = new Promise<void>((resolve) => {
                    release = resolve;
                });
                const slow = vi.fn<FfmpegRunner>(async (args) => {
                    if (args.includes('-f')) {
                        await held;
                        writeFileSync(args[args.length - 1] as string, readFileSync(args[args.indexOf('-i') + 1] as string));
                        return { code: 0, stderr: '' };
                    }
                    return { code: 1, stderr: VIDEO_AND_AUDIO };
                });
                const { runtime, paths } = withFiles(['one'], slow);
                writeFileSync(paths[0] as string, HIDDEN);

                const first = runtime?.handlers.repairEpisodes([1]);
                await new Promise((resolve) => {
                    setImmediate(resolve);
                });
                expect(await runtime?.handlers.repairEpisodes([1])).toEqual({ ok: false, reason: 'busy' });

                release();
                expect(await first).toEqual({ ok: true, repaired: 1, failed: 0, skipped: 0 });
                expect(await runtime?.handlers.repairEpisodes([1])).toEqual({ ok: true, repaired: 0, failed: 0, skipped: 1 });
            });

            it('lets another repair start after one that failed', async () => {
                const broken = vi.fn<FfmpegRunner>(async () => {
                    throw new Error('spawn ffmpeg ENOENT');
                });
                const { runtime, paths } = withFiles(['one'], broken);
                writeFileSync(paths[0] as string, HIDDEN);

                expect(await runtime?.handlers.repairEpisodes([1])).toEqual({ ok: true, repaired: 0, failed: 1, skipped: 0 });
                expect(await runtime?.handlers.repairEpisodes([1])).toEqual({ ok: true, repaired: 0, failed: 1, skipped: 0 });
            });
        });

        it('keeps the video of an episode with no audio, and what is beside it, when the new download cannot be made', async () => {
            const { runtime, db, paths, root } = withFiles(['one'], answering({}));
            const subtitle = join(root, 'one.vtt');
            writeFileSync(subtitle, 'WEBVTT');
            db.markAudioChecked(1, paths[0] as string, false);

            runtime?.queue.redownload(1);
            await flush();

            await vi.waitFor(() => {
                expect(runtime?.queue.list()).toMatchObject([{ episodeId: 1, status: 'error' }]);
            });
            expect(existsSync(paths[0] as string)).toBe(true);
            expect(existsSync(subtitle)).toBe(true);
            expect(db.getEpisode(1)).toMatchObject({ status: 'done', filePath: paths[0], noAudio: true });
        });
    });

    describe('migrating the folder of the anime', () => {
        function libraryWithOneEpisode(runtime: AnimeRuntime | null, root: string): { episodeId: number; video: string } {
            const folder = join(root, 'Downloads', 'Pullwave Anime', 'Naruto', 'Episode 1');
            mkdirSync(folder, { recursive: true });
            const video = join(folder, 'Naruto Episode 1.mp4');
            writeFileSync(video, 'abc');
            const db = runtime?.db as AnimeDb;
            const anime = db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 1 });
            const episode = db.ensureEpisode(anime.id, '1');
            db.markDone(episode.id, video, 3);
            return { episodeId: episode.id, video };
        }

        it('asks for the new folder starting at the current one, moves the anime there and saves it in the settings', async () => {
            const { root, send, options: given } = options();
            const destination = join(root, 'elsewhere');
            const chooseMigrationFolder = vi.fn(async () => {
                return destination;
            });
            const saveAnimeDirectory = vi.fn();
            const runtime = open({ ...given, chooseMigrationFolder, saveAnimeDirectory });
            const { episodeId } = libraryWithOneEpisode(runtime, root);

            const result = await runtime?.handlers.migrateFolder();

            expect(result).toEqual({ ok: true, episodes: 1, files: 1, destination });
            expect(chooseMigrationFolder).toHaveBeenCalledTimes(1);
            expect(chooseMigrationFolder).toHaveBeenCalledWith(join(root, 'Downloads', 'Pullwave Anime'));
            expect(saveAnimeDirectory).toHaveBeenCalledTimes(1);
            expect(saveAnimeDirectory).toHaveBeenCalledWith(destination);
            expect(runtime?.db.getEpisode(episodeId)?.filePath).toBe(join(destination, 'Naruto', 'Episode 1', 'Naruto Episode 1.mp4'));
            expect(readFileSync(join(destination, 'Naruto', 'Episode 1', 'Naruto Episode 1.mp4'), 'utf-8')).toBe('abc');
            expect(existsSync(join(root, 'Downloads', 'Pullwave Anime'))).toBe(false);
            expect(send).toHaveBeenCalledWith(IPC.eventAnimeMigration, { done: 0, total: 1 });
            expect(send).toHaveBeenCalledWith(IPC.eventAnimeMigration, { done: 1, total: 1 });
        });

        it('starts at the folder of the settings when it is not the default one', async () => {
            const { root, options: given } = options();
            const current = join(root, 'media');
            const chooseMigrationFolder = vi.fn(async () => {
                return null;
            });
            const runtime = open({
                ...given,
                getSettings: () => {
                    return { ...DEFAULT_SETTINGS, animeDownloadDir: current };
                },
                chooseMigrationFolder
            });
            await runtime?.handlers.migrateFolder();
            expect(chooseMigrationFolder).toHaveBeenCalledWith(current);
        });

        it('does nothing when the user gives up or there is no way to ask', async () => {
            const { root, send, options: given } = options();
            const saveAnimeDirectory = vi.fn();
            const cancelled = open({ ...given, saveAnimeDirectory, chooseMigrationFolder: async () => { return null; } });
            const { video, episodeId } = libraryWithOneEpisode(cancelled, root);

            expect(await cancelled?.handlers.migrateFolder()).toEqual({ ok: false, reason: 'cancelled' });
            expect(cancelled?.db.getEpisode(episodeId)?.filePath).toBe(video);
            expect(existsSync(video)).toBe(true);
            expect(saveAnimeDirectory).not.toHaveBeenCalled();
            expect(send).not.toHaveBeenCalled();
            expect(await open(options().options)?.handlers.migrateFolder()).toEqual({ ok: false, reason: 'cancelled' });
        });

        it('says why a folder was not accepted, changing nothing', async () => {
            const { root, options: given } = options();
            const saveAnimeDirectory = vi.fn();
            const current = join(root, 'Downloads', 'Pullwave Anime');
            const runtime = open({ ...given, saveAnimeDirectory, chooseMigrationFolder: async () => { return current; } });
            const { video } = libraryWithOneEpisode(runtime, root);

            expect(await runtime?.handlers.migrateFolder()).toEqual({ ok: false, reason: 'same' });
            expect(existsSync(video)).toBe(true);
            expect(saveAnimeDirectory).not.toHaveBeenCalled();
        });

        it('uses the way of copying given, and so can fail without changing anything', async () => {
            const { root, options: given } = options();
            const saveAnimeDirectory = vi.fn();
            const destination = join(root, 'elsewhere');
            const runtime = open({
                ...given,
                saveAnimeDirectory,
                chooseMigrationFolder: async () => {
                    return destination;
                },
                migrationFiles: {
                    size: (path) => {
                        return existsSync(path) ? 3 : null;
                    },
                    exists: existsSync,
                    makeDirectory: (path) => {
                        mkdirSync(path, { recursive: true });
                    },
                    copy: async () => {
                        throw new Error('disk full');
                    },
                    removeFile: () => {
                        return undefined;
                    },
                    removeEmptyDirectory: () => {
                        return undefined;
                    }
                }
            });
            const { video, episodeId } = libraryWithOneEpisode(runtime, root);

            expect(await runtime?.handlers.migrateFolder()).toEqual({ ok: false, reason: 'failed' });
            expect(runtime?.db.getEpisode(episodeId)?.filePath).toBe(video);
            expect(saveAnimeDirectory).not.toHaveBeenCalled();
        });

        it('copes with there being no way to save the setting', async () => {
            const { root, options: given } = options();
            const destination = join(root, 'elsewhere');
            const runtime = open({ ...given, chooseMigrationFolder: async () => { return destination; } });
            libraryWithOneEpisode(runtime, root);
            expect(await runtime?.handlers.migrateFolder()).toEqual({ ok: true, episodes: 1, files: 1, destination });
        });
    });

    it('uses the anime folder of the settings', () => {
        const { options: given } = options({ getSettings: () => { return { ...DEFAULT_SETTINGS, animeDownloadDir: '/media/anime' }; } });
        expect(open(given)?.handlers.baseDirectory()).toBe('/media/anime');
    });

    describe('removing again what could not be removed at once', () => {
        afterEach(() => {
            vi.useRealTimers();
        });

        it('tries again for what is still there after a moment, but not before', () => {
            vi.useFakeTimers();
            const { root, options: given } = options({ removeRetryMs: 500 });
            const video = join(root, 'a.mp4');
            writeFileSync(video, 'x');
            const files = vi.fn();
            const runtime = open({ ...given, remover: { files, folders: vi.fn() } });

            runtime?.handlers.removeFiles([video, join(root, 'gone.vtt')]);
            expect(files.mock.calls).toEqual([[[video, join(root, 'gone.vtt')]]]);
            vi.advanceTimersByTime(499);
            expect(files).toHaveBeenCalledTimes(1);
            vi.advanceTimersByTime(1);
            expect(files.mock.calls[1]).toEqual([[video]]);
        });

        it('does not try again when everything is gone', () => {
            vi.useFakeTimers();
            const { root, options: given } = options({ removeRetryMs: 500 });
            const files = vi.fn();
            open({ ...given, remover: { files, folders: vi.fn() } })?.handlers.removeFiles([join(root, 'gone.mp4')]);
            vi.advanceTimersByTime(1000);
            expect(files).toHaveBeenCalledTimes(1);
        });

        it('does the same for folders', () => {
            vi.useFakeTimers();
            const { root, options: given } = options({ removeRetryMs: 100 });
            const folder = join(root, 'Naruto');
            mkdirSync(folder);
            const folders = vi.fn();
            open({ ...given, remover: { files: vi.fn(), folders } })?.handlers.removeFolders([folder]);
            vi.advanceTimersByTime(100);
            expect(folders.mock.calls).toEqual([[[folder]], [[folder]]]);
        });

        it('does the same for the folders of the episodes', () => {
            vi.useFakeTimers();
            const { root, options: given } = options({ removeRetryMs: 100 });
            const folder = join(root, 'Naruto', 'Episode 1');
            mkdirSync(folder, { recursive: true });
            const emptyFolders = vi.fn();
            open({ ...given, remover: { files: vi.fn(), folders: vi.fn(), emptyFolders } })?.handlers.removeEmptyFolders([folder]);
            vi.advanceTimersByTime(100);
            expect(emptyFolders.mock.calls).toEqual([[[folder]], [[folder]]]);
        });

        it('waits 500 ms by default', () => {
            vi.useFakeTimers();
            const { root, options: given } = options();
            const video = join(root, 'a.mp4');
            writeFileSync(video, 'x');
            const files = vi.fn();
            open({ ...given, remover: { files, folders: vi.fn() } })?.handlers.removeFiles([video]);
            vi.advanceTimersByTime(REMOVE_RETRY_MS - 1);
            expect(files).toHaveBeenCalledTimes(1);
            vi.advanceTimersByTime(1);
            expect(files).toHaveBeenCalledTimes(2);
        });

        it('really removes with the default removers', () => {
            const { root, options: given } = options({ removeRetryMs: 10 });
            const video = join(root, 'a.mp4');
            writeFileSync(video, 'x');
            open(given)?.handlers.removeFiles([video]);
            expect(existsSync(video)).toBe(false);
        });
    });

    it('wires the queue to the folders, the screen and ani-cli', async () => {
        const { root, send, options: given } = options();
        mkdirSync(join(root, 'resources', 'bin'), { recursive: true });
        const runtime = open(given);

        runtime?.queue.enqueue({ title: 'Naruto', query: 'naruto', index: 1, episodes: ['1'] });
        await flush();

        expect(existsSync(join(root, 'Downloads', 'Pullwave Anime', 'Naruto'))).toBe(true);
        const jobs = send.mock.calls.flatMap(([channel, payload]) => {
            if (channel === IPC.eventAnimeJobs) {
                return (payload as AnimeJob[]).map((job) => {
                    return job.status;
                });
            }
            if (channel === IPC.eventAnimeJob) {
                return [(payload as AnimeJob).status];
            }
            return [];
        });
        expect(jobs).toEqual(['queued', 'running', 'queued', 'running', 'queued', 'running', 'error']);
        expect(runtime?.db.getEpisode(1)).toMatchObject({
            status: 'error',
            error: { code: 'UNKNOWN', raw: 'ani-cli is not installed.' }
        });
        expect(send).toHaveBeenCalledWith(IPC.eventAnimeLibrary);
    });

    it('tells the screen when the queue is held and let go', () => {
        const { options: given, send } = options();
        const runtime = open(given);

        runtime?.queue.pauseAll();
        runtime?.queue.resumeAll();

        expect(
            send.mock.calls.filter(([channel]) => {
                return channel === IPC.eventAnimeQueueHeld;
            })
        ).toEqual([
            [IPC.eventAnimeQueueHeld, true],
            [IPC.eventAnimeQueueHeld, false]
        ]);
    });
});

describe('fetchSubtitleText', () => {
    let server: Server;
    let origin = '';
    let lastHeaders: IncomingHttpHeaders = {};

    beforeEach(async () => {
        lastHeaders = {};
        server = createServer((request, response) => {
            lastHeaders = request.headers;
            if (request.url === '/ok.vtt') {
                response.writeHead(200, { 'Content-Type': 'text/vtt' });
                response.end('WEBVTT\n');
            } else if (request.url === '/slow.vtt') {
                return;
            } else {
                response.writeHead(404);
                response.end('nope');
            }
        });
        await new Promise<void>((resolve) => {
            server.listen(0, '127.0.0.1', resolve);
        });
        origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });

    afterEach(async () => {
        server.closeAllConnections();
        await new Promise<void>((resolve) => {
            server.close(() => {
                resolve();
            });
        });
    });

    it('reads the text, asking the way a browser does and with the site the source expects', async () => {
        expect(await fetchSubtitleText(`${origin}/ok.vtt`, 'https://embed.example/path')).toBe('WEBVTT\n');
        expect(lastHeaders['user-agent']).toMatch(/^Mozilla\/5\.0 .*Chrome\//);
        expect(lastHeaders.referer).toBe('https://embed.example/path');
        expect(lastHeaders.origin).toBe('https://embed.example');
    });

    it('sends an explicit Origin header when provided and omits Origin for invalid or non-HTTP referers', async () => {
        expect(await fetchSubtitleText(`${origin}/ok.vtt`, 'https://embed.example/path', SUBTITLE_FETCH_TIMEOUT_MS, 'https://krussdomi.com/')).toBe('WEBVTT\n');
        expect(lastHeaders.referer).toBe('https://embed.example/path');
        expect(lastHeaders.origin).toBe('https://krussdomi.com');

        expect(await fetchSubtitleText(`${origin}/ok.vtt`, 'data:text/plain,bad')).toBe('WEBVTT\n');
        expect(lastHeaders.origin).toBeUndefined();

        expect(await fetchSubtitleText(`${origin}/ok.vtt`, 'https://embed.example/', SUBTITLE_FETCH_TIMEOUT_MS, '')).toBe('WEBVTT\n');
        expect(lastHeaders.origin).toBe('https://embed.example');
    });

    it('asks without a referer when the source gave none', async () => {
        expect(await fetchSubtitleText(`${origin}/ok.vtt`, null)).toBe('WEBVTT\n');
        expect(lastHeaders.referer).toBeUndefined();
        expect(lastHeaders.origin).toBeUndefined();
    });

    it('gives null for an answer that is not a success, for an address that does not answer and for one that is not an address', async () => {
        expect(await fetchSubtitleText(`${origin}/missing.vtt`, null)).toBeNull();
        expect(await fetchSubtitleText('http://127.0.0.1:1/x.vtt', null)).toBeNull();
        expect(await fetchSubtitleText('not an address', null)).toBeNull();
    });

    it('waits ten seconds for a subtitle by default', () => {
        expect(SUBTITLE_FETCH_TIMEOUT_MS).toBe(10000);
    });

    it('gives up on an address that never answers, after the time it is given', async () => {
        const started = Date.now();
        expect(await fetchSubtitleText(`${origin}/slow.vtt`, null, 100)).toBeNull();
        expect(Date.now() - started).toBeLessThan(3000);
    });
});


describe.skipIf(process.platform === 'win32')('createAnimeRuntime the try of a new ani-cli', () => {
    const DEBUG_OUTPUT = [
        'All links:',
        '1080 >https://cdn.example/1080/index.m3u8',
        'Selected link:',
        'https://cdn.example/1080/index.m3u8',
        'Audio:',
        '',
        'Subtitles:',
        'https://cdn.example/en.vtt',
        'Referer:',
        'https://site.example/',
        'Subtitle list:',
        '{"label":"English","src":"https://cdn.example/en.vtt"}'
    ].join('\\n');

    function fakeAniCli(debugOutput: string): string {
        return [
            '#!/bin/sh',
            'episode=""',
            'select=""',
            'while [ $# -gt 0 ]; do',
            '    case "$1" in',
            '        -e) episode="$2"; shift ;;',
            '        -S) select="$2"; shift ;;',
            '    esac',
            '    shift',
            'done',
            'if [ -n "$episode" ]; then',
            `    printf '${debugOutput}\\n'`,
            '    exit 0',
            'fi',
            'if [ -n "$select" ]; then',
            '    printf "1\\n2\\n" | "$ANI_CLI_MENU" "Select episode: "',
            '    exit 1',
            'fi',
            'printf "1 pwid:kaiju-no-8 Kaiju No. 8\\n2 pwid:kaiju-girl-caramelise-19901 KAIJU GIRL CARAMELISE\\n" | "$ANI_CLI_MENU" "Select anime: "',
            'exit 1'
        ].join('\n');
    }

    function prepare(debugOutput: string): { given: AnimeRuntimeOptions; root: string; script: string } {
        const { root, options: given } = options({ platform: 'linux' });
        const scriptsDir = join(root, 'resources', 'ani-scripts');
        mkdirSync(scriptsDir, { recursive: true });
        writeFileSync(join(scriptsDir, 'pullwave-run.sh'), readFileSync(join(process.cwd(), 'resources', 'ani-scripts', 'pullwave-run.sh'), 'utf-8'));
        const busybox = join(root, 'busybox');
        writeFileSync(busybox, '#!/bin/sh\nshift\nexec /bin/sh "$@"\n', { mode: 0o755 });
        const script = join(root, 'new-ani-cli');
        writeFileSync(script, fakeAniCli(debugOutput));
        const programs = {
            pathOf: (id: string) => {
                return id === 'busybox' ? busybox : id === 'curl' ? join(root, 'curl') : null;
            },
            expectedPathOf: () => {
                return null;
            }
        };
        return { given: { ...given, scriptsDir, programs, resolver: new BinaryResolver(programs) }, root, script };
    }

    it('searches, lists the episodes and asks for the stream with the new script, telling each step', async () => {
        const { given, script } = prepare(DEBUG_OUTPUT);
        const runtime = open(given) as AnimeRuntime;
        const steps: string[] = [];
        await expect(
            runtime.checkScript(script, (step) => {
                steps.push(step);
            })
        ).resolves.toBeUndefined();
        expect(steps).toEqual(['search', 'episodes', 'episode']);
    });

    it('gets past the check of Cloudflare with the solver it is given, and keeps the answer beside the library', async () => {
        const { given, root, script } = prepare(DEBUG_OUTPUT);
        const asked: string[] = [];
        const solver = createServer((request, response) => {
            asked.push(`${String(request.method)} ${String(request.url)}`);
            response.end(JSON.stringify({ solution: { userAgent: 'Browser 1', cookies: [{ name: 'cf_clearance', value: 'solved' }] } }));
        });
        await new Promise<void>((resolve) => {
            solver.listen(0, '127.0.0.1', resolve);
        });
        const guard = 'miruro_base="https://guarded.example"\nif [ "${PULLWAVE_SITE_COOKIE:-}" != "cf_clearance=solved" ]; then\n    printf "Blocked by cloudflare.\\n" >&2\n    exit 1\nfi\n';
        writeFileSync(script, `${guard}${fakeAniCli(DEBUG_OUTPUT)}`);
        const cloudflareSolver = vi.fn(() => {
            return Promise.resolve(`http://127.0.0.1:${String((solver.address() as AddressInfo).port)}`);
        });
        const runtime = open({ ...given, cloudflareSolver }) as AnimeRuntime;
        try {
            await expect(
                runtime.checkScript(script, () => {
                    return undefined;
                })
            ).resolves.toBeUndefined();
        } finally {
            solver.close();
        }
        expect(asked).toEqual(['POST /v1']);
        expect(cloudflareSolver).toHaveBeenCalledTimes(1);
        expect(JSON.parse(readFileSync(join(root, 'data', 'anime', CLEARANCE_FILE), 'utf-8'))).toEqual({ host: 'guarded.example', cookie: 'cf_clearance=solved', userAgent: 'Browser 1' });
    });

    it('keeps everything of the try in a folder of its own, away from the script in use', async () => {
        const { given, root, script } = prepare(DEBUG_OUTPUT);
        const runtime = open(given) as AnimeRuntime;
        await runtime.checkScript(script, () => {
            return undefined;
        });
        expect(existsSync(join(root, 'data', 'anime', 'update-check', 'tools', 'busybox'))).toBe(false);
        expect(existsSync(join(root, 'data', 'anime', 'update-check', 'tools', 'sed'))).toBe(true);
        expect(existsSync(join(root, 'data', 'anime', 'update-check', 'history'))).toBe(true);
        expect(existsSync(join(root, 'data', 'anime', 'tools'))).toBe(false);
        expect(readdirSync(join(root, 'data', 'anime')).filter((name) => {
            return name.startsWith('ani-cli');
        })).toEqual([]);
    });

    it('fails, at the step of the episode, when the new script does not give what the app needs of the stream', async () => {
        const { given, script } = prepare(DEBUG_OUTPUT.replace('Referer:\\nhttps://site.example/\\n', ''));
        const runtime = open(given) as AnimeRuntime;
        await expect(
            runtime.checkScript(script, () => {
                return undefined;
            })
        ).rejects.toMatchObject({ step: 'episode', message: 'The stream of the episode came without the site it expects the request from' });
    });
});

describe('createAnimeRuntime schedule', () => {
    let server: Server;
    let origin: string;
    let bodies: Array<{ query: string; variables: { start: number; end: number; page: number; perPage: number } }>;

    function item(id: number, title: string, episode: number, airingAt: number): unknown {
        return {
            episode,
            airingAt,
            media: { id, format: 'TV', countryOfOrigin: 'JP', isAdult: false, title: { romaji: title, english: 'English name' }, synonyms: ['Other name'], coverImage: { large: 'https://s4.anilist.co/cover.jpg' } }
        };
    }

    beforeEach(async () => {
        bodies = [];
        server = createServer((request, response) => {
            const chunks: Buffer[] = [];
            request.on('data', (chunk: Buffer) => {
                chunks.push(chunk);
            });
            request.on('end', () => {
                bodies.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
                response.writeHead(200, { 'Content-Type': 'application/json' });
                response.end(JSON.stringify({ data: { Page: { pageInfo: { hasNextPage: false }, airingSchedules: [item(1, 'Sousou no Frieren', 12, 1_700_040_000), item(2, 'Dandadan', 3, 1_700_050_000)] } } }));
            });
        });
        await new Promise<void>((resolve) => {
            server.listen(0, '127.0.0.1', resolve);
        });
        origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });

    afterEach(async () => {
        server.closeAllConnections();
        await new Promise<void>((resolve) => {
            server.close(() => {
                resolve();
            });
        });
    });

    it('asks for the stretch at the address it was given and lists what airs, with the names and the cover', async () => {
        const { send, options: given } = options({ scheduleUrl: origin });
        const runtime = open(given) as AnimeRuntime;

        const response = await runtime.handlers.schedule.list({ from: 1_700_000_000, to: 1_700_604_800, refresh: false });

        expect(bodies).toHaveLength(1);
        expect(bodies[0]?.variables).toEqual({ start: 1_700_000_000 - 1, end: 1_700_604_800, page: 1, perPage: 50 });
        expect(response).toEqual({
            ok: true,
            entries: [
                { anilistId: 1, title: 'English name', english: 'English name', romaji: 'Sousou no Frieren', names: ['English name', 'Sousou no Frieren', 'Other name'], episode: 12, airingAt: 1_700_040_000, coverUrl: 'https://s4.anilist.co/cover.jpg' },
                { anilistId: 2, title: 'English name', english: 'English name', romaji: 'Dandadan', names: ['English name', 'Dandadan', 'Other name'], episode: 3, airingAt: 1_700_050_000, coverUrl: 'https://s4.anilist.co/cover.jpg' }
            ]
        });
        expect(send).not.toHaveBeenCalled();
    });

    it('keeps what AniList said for a day, and answers the same day from it without asking again', async () => {
        const { options: given } = options({ scheduleUrl: origin });
        const runtime = open(given) as AnimeRuntime;
        const request = { from: 1_700_000_000, to: 1_700_086_400, refresh: false };

        const first = await runtime.handlers.schedule.list(request);
        const second = await runtime.handlers.schedule.list(request);

        expect(bodies).toHaveLength(1);
        expect(second).toEqual(first);
        expect(first.ok && first.entries).toHaveLength(2);
    });

    it('answers a shorter stretch from a longer one that was kept, with only what airs inside it', async () => {
        const { options: given } = options({ scheduleUrl: origin });
        const runtime = open(given) as AnimeRuntime;

        await runtime.handlers.schedule.list({ from: 1_700_000_000, to: 1_700_604_800, refresh: false });
        const day = await runtime.handlers.schedule.list({ from: 1_700_000_000, to: 1_700_043_000, refresh: false });

        expect(bodies).toHaveLength(1);
        expect(day.ok && day.entries.map((entry) => {
            return entry.anilistId;
        })).toEqual([1]);
    });

    it('asks AniList again when it is asked to refresh, and keeps the new answer', async () => {
        const { options: given } = options({ scheduleUrl: origin });
        const runtime = open(given) as AnimeRuntime;

        await runtime.handlers.schedule.list({ from: 1_700_000_000, to: 1_700_086_400, refresh: false });
        await runtime.handlers.schedule.list({ from: 1_700_000_000, to: 1_700_086_400, refresh: true });
        await runtime.handlers.schedule.list({ from: 1_700_000_000, to: 1_700_086_400, refresh: false });

        expect(bodies).toHaveLength(2);
    });

    it('keeps the listing in the library file, so it is still there when the app is opened again', async () => {
        const { options: given } = options({ scheduleUrl: origin });
        const first = open(given) as AnimeRuntime;
        await first.handlers.schedule.list({ from: 1_700_000_000, to: 1_700_086_400, refresh: false });
        first.db.close();
        opened.splice(opened.indexOf(first), 1);

        const second = open(given) as AnimeRuntime;
        const again = await second.handlers.schedule.list({ from: 1_700_000_000, to: 1_700_086_400, refresh: false });

        expect(bodies).toHaveLength(1);
        expect(again.ok && again.entries).toHaveLength(2);
    });

    it('does not keep a failure: the next time asks again', async () => {
        const { options: given } = options({ scheduleUrl: 'http://127.0.0.1:1/graphql' });
        const runtime = open(given) as AnimeRuntime;

        const failed = await runtime.handlers.schedule.list({ from: 1_700_000_000, to: 1_700_086_400, refresh: false });

        expect(failed.ok).toBe(false);
        expect(runtime.db.findScheduleCache(1_700_000_000, 1_700_086_400, 0)).toBeNull();
    });

    it('fails with a network error when the schedule cannot be reached', async () => {
        const { options: given } = options({ scheduleUrl: origin });
        const runtime = open(given) as AnimeRuntime;
        server.closeAllConnections();
        await new Promise<void>((resolve) => {
            server.close(() => {
                resolve();
            });
        });

        const response = await runtime.handlers.schedule.list({ from: 1_700_000_000, to: 1_700_086_400, refresh: false });

        expect(response.ok).toBe(false);
        expect(response.ok ? '' : response.error.code).toBe('NETWORK');
        expect(response.ok ? '' : response.error.raw).toContain('AniList could not be reached:');
        server = createServer();
        await new Promise<void>((resolve) => {
            server.listen(0, '127.0.0.1', resolve);
        });
    });
});

describe('createAnimeRuntime new episodes', () => {
    const NARUTO = { title: 'Naruto', query: 'naruto', searchIndex: 1 } as const;
    const BLEACH = { title: 'Bleach', query: 'bleach', searchIndex: 2 } as const;

    it('does nothing by itself when the runtime is created', async () => {
        const { send, options: given } = options({ checkTimes: { firstMs: 1, everyMs: 1 } });
        const runtime = open(given) as AnimeRuntime;
        runtime.db.upsertAnime(NARUTO);
        await flush();

        expect(send).not.toHaveBeenCalled();
    });

    it('starts the hourly look when asked, and stays quiet where nothing is new, and can be ended', async () => {
        const { send, options: given } = options({ checkTimes: { firstMs: 1, everyMs: 60_000 } });
        const runtime = open(given) as AnimeRuntime;

        expect(() => {
            runtime.startBackgroundChecks();
        }).not.toThrow();
        await flush();
        expect(() => {
            runtime.stopBackgroundChecks();
        }).not.toThrow();

        expect(
            send.mock.calls.map(([channel, state]) => {
                return [channel, state];
            })
        ).toEqual([
            [IPC.eventAnimeCheckState, { running: true, origin: 'auto', done: 0, total: 0, current: null }],
            [IPC.eventAnimeCheckState, { running: false, origin: null, done: 0, total: 0, current: null }]
        ]);
    });

    it('asks about every anime of the library when the user asks, one right after the other, and counts the ones ani-cli could not be run for', async () => {
        const { send, options: given } = options();
        const runtime = open(given) as AnimeRuntime;
        runtime.db.upsertAnime(NARUTO);
        runtime.db.upsertAnime(BLEACH);

        const response = await runtime.handlers.updates.checkNow('manual');

        expect(response).toEqual({ ok: true, count: 0, titles: [], failed: 2, skipped: 0 });
        expect(
            send.mock.calls.map(([channel]) => {
                return channel;
            })
        ).toEqual([IPC.eventAnimeCheckState, IPC.eventAnimeCheckState, IPC.eventAnimeCheckState, IPC.eventAnimeCheckState]);
    });

    it('does not run the hourly check when it is turned off in the settings, and still runs the one the user asks for', async () => {
        const { options: given } = options({
            getSettings: () => {
                return { ...DEFAULT_SETTINGS, animeCheckNewEpisodes: false };
            }
        });
        const runtime = open(given) as AnimeRuntime;
        runtime.db.upsertAnime(NARUTO);

        expect(await runtime.handlers.updates.checkNow('auto')).toEqual({ ok: true, count: 0, titles: [], failed: 0, skipped: 0 });
        expect(await runtime.handlers.updates.checkNow('manual')).toEqual({ ok: true, count: 0, titles: [], failed: 1, skipped: 0 });
    });

    it('runs the hourly check when it is turned on', async () => {
        const { options: given } = options({
            getSettings: () => {
                return { ...DEFAULT_SETTINGS, animeCheckNewEpisodes: true };
            }
        });
        const runtime = open(given) as AnimeRuntime;
        runtime.db.upsertAnime(NARUTO);

        expect(await runtime.handlers.updates.checkNow('auto')).toEqual({ ok: true, count: 0, titles: [], failed: 1, skipped: 0 });
    });

    it('tells the screen when the check begins, each time it moves on to another anime and when it ends', async () => {
        const { send, options: given } = options();
        const runtime = open(given) as AnimeRuntime;
        runtime.db.upsertAnime(NARUTO);
        runtime.db.upsertAnime(BLEACH);

        await runtime.handlers.updates.checkNow('manual');

        const states = send.mock.calls
            .filter(([channel]) => {
                return channel === IPC.eventAnimeCheckState;
            })
            .map(([, state]) => {
                return state;
            });
        expect(states).toEqual([
            { running: true, origin: 'manual', done: 0, total: 0, current: null },
            { running: true, origin: 'manual', done: 0, total: 2, current: 'Bleach' },
            { running: true, origin: 'manual', done: 1, total: 2, current: 'Naruto' },
            { running: false, origin: null, done: 0, total: 0, current: null }
        ]);
        expect(runtime.handlers.updates.state()).toEqual({ running: false, origin: null, done: 0, total: 0, current: null });
    });

    it('tells the screen only that the check began and ended when the library is empty', async () => {
        const { send, options: given } = options();
        const runtime = open(given) as AnimeRuntime;

        await runtime.handlers.updates.checkNow('manual');

        expect(send.mock.calls).toEqual([
            [IPC.eventAnimeCheckState, { running: true, origin: 'manual', done: 0, total: 0, current: null }],
            [IPC.eventAnimeCheckState, { running: false, origin: null, done: 0, total: 0, current: null }]
        ]);
    });

    describe('the last look, kept in the data folder', () => {
        function checkStates(send: ReturnType<typeof vi.fn>): unknown[] {
            return send.mock.calls
                .filter(([channel]) => {
                    return channel === IPC.eventAnimeCheckState;
                })
                .map(([, state]) => {
                    return state;
                });
        }

        function writeLastCheck(root: string, content: string): void {
            mkdirSync(join(root, 'data', 'anime'), { recursive: true });
            writeFileSync(join(root, 'data', 'anime', 'update-check.json'), content);
        }

        it('looks soon after the app opens when no look was kept', async () => {
            const { send, options: given } = options({ checkTimes: { firstMs: 20, everyMs: 60_000 } });
            const runtime = open(given) as AnimeRuntime;
            runtime.db.upsertAnime(NARUTO);

            runtime.startBackgroundChecks();

            await vi.waitFor(() => {
                expect(checkStates(send)).toContainEqual({ running: true, origin: 'auto', done: 0, total: 1, current: 'Naruto' });
            });
            runtime.stopBackgroundChecks();
        });

        it('does not look when the app is opened again less than the interval after the last look', async () => {
            const { root, send, options: given } = options({ checkTimes: { firstMs: 20, everyMs: 60_000 } });
            writeLastCheck(root, JSON.stringify({ lastCheckAt: Date.now() }));
            const runtime = open(given) as AnimeRuntime;
            runtime.db.upsertAnime(NARUTO);

            runtime.startBackgroundChecks();
            await new Promise((resolve) => {
                setTimeout(resolve, 200);
            });

            expect(checkStates(send)).toEqual([]);
            runtime.stopBackgroundChecks();
        });

        it.each([
            ['is not valid JSON', 'not json'],
            ['has no time', JSON.stringify({})],
            ['has a time that is not a number', JSON.stringify({ lastCheckAt: 'yesterday' })],
            ['has a time of the future', JSON.stringify({ lastCheckAt: Date.now() + 10 * 24 * 60 * 60 * 1000 })]
        ])('looks soon after the app opens when the file of the last look %s', async (_label, content) => {
            const { root, send, options: given } = options({ checkTimes: { firstMs: 20, everyMs: 60_000 } });
            writeLastCheck(root, content);
            const runtime = open(given) as AnimeRuntime;
            runtime.db.upsertAnime(NARUTO);

            runtime.startBackgroundChecks();

            await vi.waitFor(() => {
                expect(checkStates(send)).toContainEqual({ running: true, origin: 'auto', done: 0, total: 1, current: 'Naruto' });
            });
            runtime.stopBackgroundChecks();
        });

        it('does not keep the time of a look in which ani-cli could not be run', async () => {
            const { root, options: given } = options({ checkTimes: { firstMs: 20, everyMs: 60_000 } });
            const runtime = open(given) as AnimeRuntime;
            runtime.db.upsertAnime(NARUTO);

            await runtime.handlers.updates.checkNow('auto');

            expect(existsSync(join(root, 'data', 'anime', 'update-check.json'))).toBe(false);
        });
    });

    it('says an anime that is not in the library is not', async () => {
        const runtime = open(options().options) as AnimeRuntime;

        expect(await runtime.handlers.updates.checkAnime(999)).toEqual({ ok: false, error: { code: 'NOT_FOUND', message: 'The anime is not in the library.' } });
    });

    it('says why one anime could not be asked about when ani-cli is not installed', async () => {
        const runtime = open(options().options) as AnimeRuntime;
        const anime = runtime.db.upsertAnime(NARUTO);

        expect(await runtime.handlers.updates.checkAnime(anime.id)).toEqual({ ok: false, error: { code: 'UNKNOWN', message: 'ani-cli is not installed.' } });
    });

    it('lists and clears the updates of the library file', () => {
        const runtime = open(options().options) as AnimeRuntime;
        const anime = runtime.db.upsertAnime(NARUTO);
        runtime.db.registerEpisodesBaseline(anime.id, ['1']);
        runtime.db.registerNewEpisodes(anime.id, ['1', '2'], 'auto');

        expect(runtime.db.updates()).toHaveLength(1);
        runtime.db.clearUpdates();
        expect(runtime.db.updates()).toEqual([]);
    });
});

describe('createAnimeRuntime covers', () => {
    let server: Server;
    let origin: string;
    let searches: string[];
    let cover: string;
    let fallbackRequests: string[];
    let kitsuResults: unknown[];
    let aniListRequests: string[][];

    beforeEach(async () => {
        searches = [];
        fallbackRequests = [];
        kitsuResults = [];
        aniListRequests = [];
        cover = 'https://s4.anilist.co/cover/naruto.jpg';
        server = createServer((request, response) => {
            if (request.method === 'GET') {
                fallbackRequests.push(request.url ?? '');
                response.writeHead(200, { 'Content-Type': 'application/json' });
                response.end(JSON.stringify({ data: request.url?.startsWith('/kitsu/') === true ? kitsuResults : [] }));
                return;
            }
            const chunks: Buffer[] = [];
            request.on('data', (chunk: Buffer) => {
                chunks.push(chunk);
            });
            request.on('end', () => {
                const names = Object.values((JSON.parse(Buffer.concat(chunks).toString('utf8')) as { variables: Record<string, string> }).variables);
                searches.push(...names);
                aniListRequests.push(names);
                const data = Object.fromEntries(
                    names.map((name, index) => {
                        return [`a${String(index)}`, { media: name.includes('Unknown') ? [] : [{ coverImage: { large: cover } }] }];
                    })
                );
                response.writeHead(200, { 'Content-Type': 'application/json' });
                response.end(JSON.stringify({ data }));
            });
        });
        await new Promise<void>((resolve) => {
            server.listen(0, '127.0.0.1', resolve);
        });
        origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });

    afterEach(async () => {
        server.closeAllConnections();
        await new Promise<void>((resolve) => {
            server.close(() => {
                resolve();
            });
        });
    });

    it('looks the cover up at the address it was given and keeps it in the library file', async () => {
        const { options: given } = options({ scheduleUrl: origin });
        const runtime = open(given) as AnimeRuntime;

        expect(await runtime.handlers.covers.find('Naruto')).toBe(cover);

        expect(searches).toEqual(['Naruto']);
        expect(runtime.db.getCover('naruto')).toEqual({ url: cover, checkedAt: expect.any(Number) });
    });

    it('asks AniList for the covers asked for together in one request', async () => {
        const { options: given } = options({ scheduleUrl: origin, coverFallbackUrl: origin });
        const runtime = open(given) as AnimeRuntime;

        await expect(Promise.all([runtime.handlers.covers.find('Naruto'), runtime.handlers.covers.find('Bleach'), runtime.handlers.covers.find('Frieren')])).resolves.toEqual([cover, cover, cover]);

        expect(aniListRequests).toEqual([['Naruto', 'Bleach', 'Frieren']]);
        expect(fallbackRequests).toEqual([]);
    });

    it('keeps that a title has no cover, once Kitsu has none either', async () => {
        const { options: given } = options({ scheduleUrl: origin, coverFallbackUrl: origin });
        const runtime = open(given) as AnimeRuntime;

        expect(await runtime.handlers.covers.find('Unknown anime')).toBeNull();

        expect(searches).toEqual(['Unknown anime']);
        expect(fallbackRequests).toEqual(['/kitsu/anime?filter%5Btext%5D=Unknown+anime&page%5Blimit%5D=5&fields%5Banime%5D=canonicalTitle%2Ctitles%2CabbreviatedTitles%2CposterImage']);
        expect(runtime.db.getCover('unknown anime')).toEqual({ url: null, checkedAt: expect.any(Number) });
    });

    it('takes the cover from Kitsu, at the address given for the fallbacks, when AniList has none, and keeps it', async () => {
        kitsuResults = [{ id: '1', type: 'anime', attributes: { canonicalTitle: 'Unknown anime', posterImage: { large: 'https://media.kitsu.io/unknown.jpg' } } }];
        const { options: given } = options({ scheduleUrl: origin, coverFallbackUrl: origin });
        const runtime = open(given) as AnimeRuntime;

        expect(await runtime.handlers.covers.find('Unknown anime')).toBe('https://media.kitsu.io/unknown.jpg');

        expect(searches).toEqual(['Unknown anime']);
        expect(fallbackRequests).toEqual(['/kitsu/anime?filter%5Btext%5D=Unknown+anime&page%5Blimit%5D=5&fields%5Banime%5D=canonicalTitle%2Ctitles%2CabbreviatedTitles%2CposterImage']);
        expect(runtime.db.getCover('unknown anime')).toEqual({ url: 'https://media.kitsu.io/unknown.jpg', checkedAt: expect.any(Number) });
    });

    it('starts with the covers that were kept, without asking AniList again, when the app is opened again the same day', async () => {
        const { options: given } = options({ scheduleUrl: origin });
        const first = open(given) as AnimeRuntime;
        await first.handlers.covers.find('Naruto');
        first.db.close();
        opened.splice(opened.indexOf(first), 1);

        const second = open(given) as AnimeRuntime;

        expect(await second.handlers.covers.find('Naruto')).toBe(cover);
        expect(searches).toEqual(['Naruto']);
    });

    it('checks a cover kept on an earlier day once, and tells the screen when AniList gives another address', async () => {
        const { send, options: given } = options({ scheduleUrl: origin });
        const previous = new AnimeDb(join(given.dataDir, 'anime', 'anime.db'));
        previous.saveCover('naruto', 'https://s4.anilist.co/cover/old.jpg');
        previous.close();
        const longAgo = new DatabaseSync(join(given.dataDir, 'anime', 'anime.db'));
        longAgo.prepare('UPDATE anime_cover SET checked_at = ?').run(Date.now() - 3 * 24 * 60 * 60 * 1000);
        longAgo.close();
        const runtime = open(given) as AnimeRuntime;

        expect(await runtime.handlers.covers.find('Naruto')).toBe('https://s4.anilist.co/cover/old.jpg');

        await vi.waitFor(() => {
            expect(send).toHaveBeenCalledWith(IPC.eventAnimeCover, { title: 'Naruto', url: cover });
        });
        expect(send).toHaveBeenCalledTimes(1);
        expect(runtime.db.getCover('naruto')?.url).toBe(cover);
        expect(await runtime.handlers.covers.find('Naruto')).toBe(cover);
        expect(searches).toEqual(['Naruto']);
    });

    it('keeps the cover it has, and says nothing, when AniList gives the same address', async () => {
        const { send, options: given } = options({ scheduleUrl: origin });
        const previous = new AnimeDb(join(given.dataDir, 'anime', 'anime.db'));
        previous.saveCover('naruto', cover);
        previous.close();
        const longAgo = new DatabaseSync(join(given.dataDir, 'anime', 'anime.db'));
        longAgo.prepare('UPDATE anime_cover SET checked_at = ?').run(Date.now() - 3 * 24 * 60 * 60 * 1000);
        longAgo.close();
        const runtime = open(given) as AnimeRuntime;

        await runtime.handlers.covers.find('Naruto');

        await vi.waitFor(() => {
            expect(searches).toEqual(['Naruto']);
        });
        await vi.waitFor(() => {
            expect(runtime.db.getCover('naruto')?.checkedAt).toBeGreaterThan(Date.now() - 60_000);
        });
        expect(send).not.toHaveBeenCalled();
    });

    it('fails, and keeps nothing, when neither AniList nor Kitsu can be reached', async () => {
        const { options: given } = options({ scheduleUrl: 'http://127.0.0.1:1/graphql' });
        const runtime = open(given) as AnimeRuntime;

        await expect(runtime.handlers.covers.find('Naruto')).rejects.toThrow('AniList could not be reached:');

        expect(runtime.db.getCover('naruto')).toBeNull();
    });
});

describe('createAnimeRuntime automatic translation of downloaded episodes', () => {
    const FAKE_ANI_CLI = resolve(__dirname, '../e2e/fixtures/fake-ani-cli.sh');
    const ANI_SCRIPTS = resolve(__dirname, '../../resources/ani-scripts');
    const ENGLISH_VTT = 'WEBVTT\n\n1\n00:00:01.000 --> 00:00:02.000\nHello there\n';

    function withSettings(settings: Partial<typeof DEFAULT_SETTINGS>, token: string | null) {
        const disableAutoTranslate = vi.fn();
        const getLlmToken = vi.fn(() => {
            return token;
        });
        const { send, options: given } = options({
            getSettings: () => {
                return { ...DEFAULT_SETTINGS, ...settings };
            },
            getLlmToken,
            disableAutoTranslate
        });
        const runtime = open(given) as AnimeRuntime;
        return { runtime, send, disableAutoTranslate, getLlmToken };
    }

    function withFakeDownload(settings: Partial<typeof DEFAULT_SETTINGS>, subtitleLabel = 'English') {
        const calls: Array<{ url: string; body: { model: string; messages: Array<{ role: string; content: string }> } }> = [];
        const llmFetch: LlmFetch = vi.fn(async (url, init) => {
            const body = JSON.parse(String(init?.body)) as { model: string; messages: Array<{ role: string; content: string }> };
            calls.push({ url: String(url), body });
            const items = JSON.parse(body.messages[1]?.content ?? '[]') as Array<{ i: number; source: string }>;
            const translated = items.map((item) => {
                return { i: item.i, text: `T: ${item.source}` };
            });
            return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(translated) } }] }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' }
            });
        });
        const { root, send, options: base } = options();
        const busybox = join(root, 'busybox');
        writeFileSync(
            busybox,
            '#!/bin/sh\ncmd=${0##*/}\nif [ "$cmd" = busybox ]; then\n  shift\n  exec /bin/sh "$@"\nfi\nPATH=/usr/bin:/bin exec "$cmd" "$@"\n',
            { mode: 0o755 }
        );
        const programs = {
            pathOf: (id: string) => {
                return id === 'busybox' ? busybox : id === 'curl' ? join(root, 'curl') : null;
            },
            expectedPathOf: () => {
                return null;
            }
        };
        const given: AnimeRuntimeOptions = {
            ...base,
            scriptsDir: ANI_SCRIPTS,
            programs,
            resolver: new BinaryResolver(programs),
            customScriptPath: () => {
                return FAKE_ANI_CLI;
            },
            getSettings: () => {
                return { ...DEFAULT_SETTINGS, translateProvider: 'openai', translateModel: 'gpt-x', animeSubtitles: 'Spanish', animeAutoTranslateNew: true, ...settings };
            },
            getLlmToken: () => {
                return 'sk-test';
            },
            llmFetch
        };
        const historyDir = join(root, 'data', 'anime', 'history');
        mkdirSync(historyDir, { recursive: true });
        writeFileSync(join(historyDir, 'download-subtitle'), ENGLISH_VTT);
        writeFileSync(join(historyDir, 'download-subtitle-label'), subtitleLabel);
        const runtime = open(given) as AnimeRuntime;
        return { root, runtime, send, calls };
    }

    it('turns it off and tells the screen when it is on and the provider has no token', () => {
        const { runtime, send, disableAutoTranslate, getLlmToken } = withSettings({ animeAutoTranslateNew: true, translateProvider: 'anthropic', translateModel: 'claude-x' }, null);

        runtime.enforceAutoTranslateSetup();

        expect(getLlmToken).toHaveBeenCalledWith('anthropic');
        expect(disableAutoTranslate).toHaveBeenCalledTimes(1);
        expect(disableAutoTranslate).toHaveBeenCalledWith();
        expect(send.mock.calls).toEqual([[IPC.eventAnimeAutoTranslateOff, 'setup']]);
    });

    it('turns it off when the settings have no model', () => {
        const { runtime, send, disableAutoTranslate } = withSettings({ animeAutoTranslateNew: true, translateModel: '' }, 'sk-1');

        runtime.enforceAutoTranslateSetup();

        expect(disableAutoTranslate).toHaveBeenCalledTimes(1);
        expect(send.mock.calls).toEqual([[IPC.eventAnimeAutoTranslateOff, 'setup']]);
    });

    it('turns it off for a provider of the user that has no address', () => {
        const { runtime, send } = withSettings({ animeAutoTranslateNew: true, translateProvider: 'custom', translateModel: 'local-x', translateBaseUrl: '' }, 'sk-1');

        runtime.enforceAutoTranslateSetup();

        expect(send.mock.calls).toEqual([[IPC.eventAnimeAutoTranslateOff, 'setup']]);
    });

    it('leaves it on when the provider has its token and its model', () => {
        const { runtime, send, disableAutoTranslate } = withSettings({ animeAutoTranslateNew: true, translateModel: 'gpt-x' }, 'sk-1');

        runtime.enforceAutoTranslateSetup();

        expect(disableAutoTranslate).not.toHaveBeenCalled();
        expect(send).not.toHaveBeenCalled();
    });

    it('does nothing while it is off', () => {
        const { runtime, send, disableAutoTranslate } = withSettings({ animeAutoTranslateNew: false }, null);

        runtime.enforceAutoTranslateSetup();

        expect(disableAutoTranslate).not.toHaveBeenCalled();
        expect(send).not.toHaveBeenCalled();
    });

    it('still tells the screen when there is no way to save the setting', () => {
        const getLlmToken = vi.fn(() => {
            return null;
        });
        const { send, options: given } = options({
            getSettings: () => {
                return { ...DEFAULT_SETTINGS, animeAutoTranslateNew: true, translateModel: 'gpt-x' };
            },
            getLlmToken
        });
        const runtime = open(given) as AnimeRuntime;

        runtime.enforceAutoTranslateSetup();

        expect(send.mock.calls).toEqual([[IPC.eventAnimeAutoTranslateOff, 'setup']]);
    });

    function addFakeEpisodes(runtime: AnimeRuntime, episodes: string[]): { animeId: number; episodeIds: number[] } {
        const added = runtime.queue.addToLibrary({ title: 'Fake Anime', query: 'fake', index: 1, episodes, series: null, season: null, seasonName: null });
        if (!added.ok) {
            throw new Error(`Could not add Fake Anime: ${added.reason}`);
        }
        return {
            animeId: added.anime.id,
            episodeIds: added.anime.episodes.map((episode) => {
                return episode.id;
            })
        };
    }

    it.runIf(process.platform === 'linux')('translates a single episode downloaded manually when the target subtitle is missing', async () => {
        const { root, runtime, send, calls } = withFakeDownload({});
        const { episodeIds } = addFakeEpisodes(runtime, ['1', '2']);
        const firstId = episodeIds[0];
        if (firstId === undefined) {
            throw new Error('Expected episode 1 to exist');
        }

        runtime.queue.retry(firstId);

        const translatedPath = join(root, 'Downloads', 'Pullwave Anime', 'Fake Anime', 'Episode 1', 'Fake Anime Episode 1.translated-Spanish.vtt');
        await vi.waitFor(() => {
            expect(existsSync(translatedPath)).toBe(true);
        }, { timeout: 10000 });
        expect(readFileSync(translatedPath, 'utf-8')).toBe('WEBVTT\n\n1\n00:00:01.000 --> 00:00:02.000\nT: Hello there\n');
        expect(calls).toHaveLength(1);
        expect(calls[0]?.body.model).toBe('gpt-x');
        expect(calls[0]?.body.messages[0]?.content).toContain('Spanish');
        expect(calls[0]?.body.messages[1]?.content).toBe(JSON.stringify([{ i: 1, source: 'Hello there' }]));
        expect(send).toHaveBeenCalledWith(IPC.eventSubtitleTranslation, { episodeId: firstId, language: 'Spanish', status: 'done', done: 1, total: 1, reason: null });
    });

    it.runIf(process.platform === 'linux')('forgets the server of an episode once it is downloaded', async () => {
        const { root, runtime } = withFakeDownload({ animeAutoTranslateNew: false });
        const { episodeIds } = addFakeEpisodes(runtime, ['1']);
        const folder = join(root, 'Downloads', 'Pullwave Anime', 'Fake Anime', 'Episode 1');
        mkdirSync(folder, { recursive: true });
        writeFileSync(join(folder, '.pullwave-server'), '1080p Vid\n');

        runtime.queue.retry(episodeIds[0] as number);

        await vi.waitFor(() => {
            expect(runtime.db.getEpisode(episodeIds[0] as number)?.status).toBe('done');
        }, { timeout: 10000 });
        expect(existsSync(join(folder, 'Fake Anime Episode 1.mp4'))).toBe(true);
        expect(existsSync(join(folder, '.pullwave-server'))).toBe(false);
    });

    it.runIf(process.platform === 'linux')('translates every episode downloaded when downloading a full season manually', async () => {
        const { root, runtime, calls } = withFakeDownload({});
        const { animeId } = addFakeEpisodes(runtime, ['1', '2']);

        runtime.queue.downloadMissing([animeId]);

        const firstTranslated = join(root, 'Downloads', 'Pullwave Anime', 'Fake Anime', 'Episode 1', 'Fake Anime Episode 1.translated-Spanish.vtt');
        const secondTranslated = join(root, 'Downloads', 'Pullwave Anime', 'Fake Anime', 'Episode 2', 'Fake Anime Episode 2.translated-Spanish.vtt');
        await vi.waitFor(() => {
            expect(existsSync(firstTranslated)).toBe(true);
            expect(existsSync(secondTranslated)).toBe(true);
        }, { timeout: 10000 });
        expect(readFileSync(firstTranslated, 'utf-8')).toBe('WEBVTT\n\n1\n00:00:01.000 --> 00:00:02.000\nT: Hello there\n');
        expect(readFileSync(secondTranslated, 'utf-8')).toBe('WEBVTT\n\n1\n00:00:01.000 --> 00:00:02.000\nT: Hello there\n');
        expect(calls).toHaveLength(2);
    });

    it.runIf(process.platform === 'linux')('does not translate a manually downloaded episode that already has the target subtitle', async () => {
        const { root, runtime, calls } = withFakeDownload({ animeSubtitles: 'Spanish' }, 'Spanish');
        const { episodeIds } = addFakeEpisodes(runtime, ['1']);
        const firstId = episodeIds[0];
        if (firstId === undefined) {
            throw new Error('Expected episode 1 to exist');
        }

        runtime.queue.retry(firstId);

        await vi.waitFor(() => {
            expect(runtime.db.getEpisode(firstId)?.status).toBe('done');
        }, { timeout: 10000 });
        await flush();

        expect(calls).toEqual([]);
        expect(existsSync(join(root, 'Downloads', 'Pullwave Anime', 'Fake Anime', 'Episode 1', 'Fake Anime Episode 1.translated-Spanish.vtt'))).toBe(false);
    });

    it.runIf(process.platform === 'linux')('does not translate a manually downloaded episode while the setting is off', async () => {
        const { root, runtime, calls } = withFakeDownload({ animeAutoTranslateNew: false });
        const { episodeIds } = addFakeEpisodes(runtime, ['1']);
        const firstId = episodeIds[0];
        if (firstId === undefined) {
            throw new Error('Expected episode 1 to exist');
        }

        runtime.queue.retry(firstId);

        await vi.waitFor(() => {
            expect(runtime.db.getEpisode(firstId)?.status).toBe('done');
        }, { timeout: 10000 });
        await flush();

        expect(calls).toEqual([]);
        expect(existsSync(join(root, 'Downloads', 'Pullwave Anime', 'Fake Anime', 'Episode 1', 'Fake Anime Episode 1.translated-Spanish.vtt'))).toBe(false);
    });

    it.runIf(process.platform === 'linux')('detects provider switches on startup and at runtime, invalidating stale search indices', () => {
        const { root, options: base } = options({ platform: 'linux' });
        const scriptA = join(root, 'ani-cli-a');
        const scriptB = join(root, 'ani-cli-b');
        writeFileSync(scriptA, '#!/bin/sh\nbase_api="https://hianime.at"\n');
        writeFileSync(scriptB, '#!/bin/sh\nmiruro_base="https://miruro.cx"\n');
        let activeScript = scriptA;
        const runtime = open({
            ...base,
            programs: {
                pathOf: (id) => {
                    return id === 'anicli' ? activeScript : null;
                }
            }
        }) as AnimeRuntime;
        const anime = runtime.db.upsertAnime({ title: 'Naruto', query: 'naruto', searchIndex: 3, sourceId: 'naruto-1', sourceProvider: 'hianime.at' });
        runtime.db.recordHistory({ title: 'Naruto', query: 'naruto', index: 3, episode: '1' }, 'hianime.at');

        expect(runtime.handlers.sourceProvider?.()).toBe('hianime.at');
        expect(runtime.db.getAnime(anime.id)?.searchIndex).toBe(3);

        activeScript = scriptB;
        expect(runtime.handlers.sourceProvider?.()).toBe('miruro.cx');
        expect(runtime.db.getAnime(anime.id)?.searchIndex).toBe(0);
        expect(runtime.db.listHistory()[0]?.searchIndex).toBe(0);
    });

    it.runIf(process.platform === 'linux')('normalizes downloaded ASS subtitles to WebVTT on episode completion', async () => {
        const { root, options: base } = options({ platform: 'linux' });
        const scriptsDir = join(root, 'resources', 'ani-scripts');
        mkdirSync(scriptsDir, { recursive: true });
        writeFileSync(join(scriptsDir, 'pullwave-run.sh'), readFileSync(join(process.cwd(), 'resources', 'ani-scripts', 'pullwave-run.sh'), 'utf-8'));
        const busybox = join(root, 'busybox');
        writeFileSync(busybox, '#!/bin/sh\nshift\nexec /bin/sh "$@"\n', { mode: 0o755 });
        const script = join(root, 'ani-cli');
        writeFileSync(
            script,
            [
                '#!/bin/sh',
                'mkdir -p "$ANI_CLI_DOWNLOAD_DIR"',
                'printf "MP4" > "$ANI_CLI_DOWNLOAD_DIR/Fake Anime Episode 1.mp4"',
                'printf "[Script Info]\\n[Events]\\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\\nDialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,Hi\\n" > "$ANI_CLI_DOWNLOAD_DIR/Fake Anime Episode 1.vtt"',
                'printf "[download] Destination: %s\\n" "$ANI_CLI_DOWNLOAD_DIR/Fake Anime Episode 1.mp4"'
            ].join('\n'),
            { mode: 0o755 }
        );
        const programs = {
            pathOf: (id: string) => {
                if (id === 'anicli') {
                    return script;
                }
                if (id === 'busybox') {
                    return busybox;
                }
                if (id === 'curl') {
                    return join(root, 'curl');
                }
                return null;
            },
            expectedPathOf: () => {
                return null;
            }
        };
        const runtime = open({ ...base, scriptsDir, programs, resolver: new BinaryResolver(programs) }) as AnimeRuntime;
        const anime = runtime.db.upsertAnime({ title: 'Fake Anime', query: 'fake', searchIndex: 1 });
        const episode = runtime.db.ensureEpisode(anime.id, '1');
        runtime.queue.retry(episode.id);

        const vttPath = join(root, 'Downloads', 'Pullwave Anime', 'Fake Anime', 'Episode 1', 'Fake Anime Episode 1.vtt');
        await vi.waitFor(() => {
            expect(runtime.db.getEpisode(episode.id)?.status).toBe('done');
        }, { timeout: 10000 });
        expect(readFileSync(vttPath, 'utf-8')).toBe('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHi\n');
    });

    it.runIf(process.platform === 'linux')('forwards origin and updates anime source when checking subtitles through runtime', async () => {
        const { root, options: base } = options({ platform: 'linux' });
        const scriptsDir = join(root, 'resources', 'ani-scripts');
        mkdirSync(scriptsDir, { recursive: true });
        writeFileSync(join(scriptsDir, 'pullwave-run.sh'), readFileSync(join(process.cwd(), 'resources', 'ani-scripts', 'pullwave-run.sh'), 'utf-8'));
        const busybox = join(root, 'busybox');
        writeFileSync(busybox, '#!/bin/sh\nshift\nexec /bin/sh "$@"\n', { mode: 0o755 });
        const script = join(root, 'ani-cli');
        writeFileSync(
            script,
            [
                '#!/bin/sh',
                'miruro_base="https://miruro.cx"',
                'episode=""',
                'while [ $# -gt 0 ]; do',
                '    case "$1" in -e) episode="$2"; shift ;; esac',
                '    shift',
                'done',
                'if [ -n "$episode" ]; then',
                '    printf "All links:\\n1080 >https://cdn.example/1080.m3u8\\nSelected link:\\nhttps://cdn.example/1080.m3u8\\nAudio:\\n\\nSubtitles:\\nhttps://s.example/en.vtt\\nReferer:\\nhttps://krussdomi.com/\\nOrigin:\\nhttps://krussdomi.com\\nSubtitle list:\\n{\\"label\\":\\"English\\",\\"src\\":\\"https://s.example/en.vtt\\"}\\n"',
                '    exit 0',
                'fi',
                'printf "1 pwid:120377:miruro:42310 Cyberpunk\\n" | "$ANI_CLI_MENU" "Select anime: "',
                'exit 1'
            ].join('\n'),
            { mode: 0o755 }
        );
        const programs = {
            pathOf: (id: string) => {
                if (id === 'anicli') {
                    return script;
                }
                if (id === 'busybox') {
                    return busybox;
                }
                if (id === 'curl') {
                    return join(root, 'curl');
                }
                return null;
            },
            expectedPathOf: () => {
                return null;
            }
        };
        const fetchSubtitle = vi.fn(async () => {
            return 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHello\n';
        });
        const runtime = open({
            ...base,
            scriptsDir,
            programs,
            resolver: new BinaryResolver(programs),
            fetchSubtitleText: fetchSubtitle
        }) as AnimeRuntime;
        const videoDir = join(root, 'Downloads', 'Pullwave Anime', 'Cyberpunk', 'Episode 1');
        mkdirSync(videoDir, { recursive: true });
        const videoPath = join(videoDir, 'Cyberpunk Episode 1.mp4');
        writeFileSync(videoPath, 'MP4');
        const anime = runtime.db.upsertAnime({ title: 'Cyberpunk', query: 'cyberpunk', searchIndex: 0 });
        const episode = runtime.db.ensureEpisode(anime.id, '1');
        runtime.db.markDone(episode.id, videoPath, 3);

        const response = await runtime.handlers.subtitles.check(episode.id);

        expect(response).toMatchObject({ ok: true, added: ['English'] });
        expect(fetchSubtitle).toHaveBeenCalledWith('https://s.example/en.vtt', 'https://krussdomi.com/', 'https://krussdomi.com');
        expect(runtime.db.getAnime(anime.id)).toMatchObject({ searchIndex: 1, sourceId: '120377:miruro:42310' });
    });
});
