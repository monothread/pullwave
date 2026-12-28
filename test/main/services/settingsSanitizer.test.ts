import { DEFAULT_SETTINGS, THEME_FAMILIES, THEME_FAMILY_IDS } from '@shared/constants';
import { sanitizeDownloadOptions, sanitizeSettings } from '@main/services/settingsSanitizer';

describe('sanitizeSettings', () => {
    it('returns the defaults for non-object input', () => {
        expect(sanitizeSettings(null)).toEqual(DEFAULT_SETTINGS);
        expect(sanitizeSettings(undefined)).toEqual(DEFAULT_SETTINGS);
        expect(sanitizeSettings('text')).toEqual(DEFAULT_SETTINGS);
    });

    it('returns the defaults for an empty object', () => {
        expect(sanitizeSettings({})).toEqual(DEFAULT_SETTINGS);
    });

    it('keeps valid values', () => {
        const valid = {
            downloadDir: '/data/videos',
            useBrowserCookies: true,
            cookiesBrowser: 'chrome',
            cookiesBrowserDir: '/home/a/.config/google-chrome',
            cookiesProfile: 'Default',
            maxResolution: '1080',
            videoContainer: 'mkv',
            audioOnly: true,
            audioFormat: 'opus',
            maxTitleLength: 120,
            restrictFilenames: true,
            deletePartialsOnFailure: false,
            downloadPlaylist: true,
            writeSubtitles: true,
            subtitleLangs: 'en',
            autoSubtitles: true,
            embedSubtitles: true,
            rateLimit: '2M',
            ytdlpPath: '/opt/yt-dlp',
            ffmpegPath: '/opt/ffmpeg',
            jsRuntime: 'node:/usr/bin/node',
            checkUpdatesOnStart: false,
            closeToTray: true,
            launchAtLogin: true,
            startMinimized: true,
            liveFromStart: true,
            waitForLive: true,
            themeMode: 'light',
            themeFamily: 'nord',
            language: 'ja',
            timeZone: 'Asia/Tokyo',
            verifyLiveEnd: false,
            verifyLiveEndSeconds: 45,
            extraArgs: '--no-mtime',
            animeDownloadDir: '/media/anime',
            animeSubtitles: 'Portuguese',
            animeCheckNewEpisodes: false,
            animeAutoDownloadNew: true,
            animeAutoTranslateNew: true,
            mangaDirectory: '/media/manga',
            mangaFormat: 'folder',
            mangaFlaresolverrUrl: 'http://192.168.0.5:8191',
            mangaFlaresolverrEnabled: true,
            mangaShowAdult: true,
            mangaLanguage: 'pt-BR',
            mangaCheckNewChapters: false,
            mangaAutoDownloadNew: true,
            mangaSiteBrowser: 'firefox',
            mangaTranslationLanguage: 'Korean',
            mangaTranslateProvider: 'gemini',
            mangaTranslateModel: 'vision-x',
            mangaTranslateThinkingLevel: 'low',
            mangaTranslateBaseUrl: 'https://manga.example/v1',
            mangaTranslateSetups: { openai: { model: 'm', thinkingLevel: 'low', baseUrl: '' } },
            mangaTranslateOverArt: true,
            translateProvider: 'anthropic',
            translateModel: 'my-model',
            translateThinkingLevel: 'high',
            translateBaseUrl: 'https://llm.example/v1',
            translateSetups: { custom: { model: '', thinkingLevel: 'default', baseUrl: 'https://own.example/v1' } },
            transcribeProvider: 'custom',
            transcribeModel: 'whisper-large',
            transcribeBaseUrl: 'https://stt.example/v1',
            transcribeBaseUrls: { openai: 'https://proxy.example/v1' },
            anki: {
                enabled: true,
                url: 'http://127.0.0.1:8766',
                deckName: 'Anime',
                modelName: 'CustomMining',
                lookupMode: 'ai',
                targetLanguage: 'Portuguese',
                wordAudioSource: 'voicevox',
                voicevoxDir: '/opt/tts',
                voicevoxStyleId: 3,
                audioPaddingMs: 350,
                audioFormat: 'opus',
                imageFormat: 'webp',
                allowDuplicate: true,
                fieldMap: {
                    expression: 'Word',
                    reading: 'Reading',
                    meaning: 'Gloss',
                    note: 'Note',
                    sentence: 'Sentence',
                    sentenceTranslation: 'Translation',
                    wordAudio: 'WordAudio',
                    sentenceAudio: 'Audio',
                    picture: 'Image',
                    frequency: 'Freq',
                    pitch: 'Pitch',
                    source: 'Source'
                }
            }
        };
        expect(sanitizeSettings(valid)).toEqual(valid);
    });

    it('sanitizes invalid anki settings values back to safe defaults', () => {
        const sanitized = sanitizeSettings({
            anki: {
                url: 'ftp://bad',
                lookupMode: 'invalid',
                audioPaddingMs: 99999,
                audioFormat: 'wav',
                imageFormat: 'png',
                allowDuplicate: 'yes',
                fieldMap: { expression: '  Word  ', reading: 42 }
            }
        });
        expect(sanitized.anki).toEqual({
            enabled: false,
            url: 'http://127.0.0.1:8765',
            deckName: 'Default',
            modelName: 'AnkiMining',
            lookupMode: 'dictionary',
            targetLanguage: 'English',
            wordAudioSource: 'none',
            voicevoxDir: '',
            voicevoxStyleId: 8,
            audioPaddingMs: 2000,
            audioFormat: 'mp3',
            imageFormat: 'jpeg',
            allowDuplicate: false,
            fieldMap: {
                expression: 'Word',
                reading: 'Reading',
                meaning: 'Meaning',
                note: 'Note',
                sentence: 'Sentence',
                sentenceTranslation: 'SentenceTranslation',
                wordAudio: 'SentenceAudio',
                sentenceAudio: 'SentenceAudio',
                picture: 'Picture',
                frequency: 'Frequency',
                pitch: 'Pitch',
                source: 'Source'
            }
        });
    });

    it('keeps what settings of before had for the provider that was chosen, with nothing remembered for the others', () => {
        const before = { translateProvider: 'custom', translateModel: 'm', translateBaseUrl: 'https://own.example/v1', mangaTranslateProvider: 'custom', mangaTranslateModel: 'n', mangaTranslateBaseUrl: 'https://manga.example/v1' };
        expect(sanitizeSettings(before)).toMatchObject({ ...before, translateSetups: {}, mangaTranslateSetups: {}, transcribeBaseUrls: {} });
    });

    it.each([[null], ['x'], [[]], [{ nobody: { model: 'm' } }], [{ openai: null }], [{ openai: { model: 5, thinkingLevel: 'extreme', baseUrl: {} } }]])('remembers nothing for a provider from what is not valid (%j)', (setups) => {
        expect(sanitizeSettings({ translateSetups: setups, mangaTranslateSetups: setups, transcribeBaseUrls: setups })).toMatchObject({ translateSetups: {}, mangaTranslateSetups: {}, transcribeBaseUrls: {} });
    });

    it('cleans what is remembered for a provider', () => {
        expect(sanitizeSettings({ translateSetups: { openai: { model: ' gpt-x ', extra: 1 } } }).translateSetups).toEqual({ openai: { model: 'gpt-x', thinkingLevel: 'default', baseUrl: '' } });
    });

    it('leaves the text over the drawing alone until it is turned on', () => {
        expect(DEFAULT_SETTINGS.mangaTranslateOverArt).toBe(false);
        expect(sanitizeSettings({ mangaTranslateOverArt: 'yes' }).mangaTranslateOverArt).toBe(false);
        expect(sanitizeSettings({ mangaTranslateOverArt: true }).mangaTranslateOverArt).toBe(true);
    });

    it('translates the manga as the subtitles, until something else that exists is chosen', () => {
        const same = { mangaTranslationLanguage: 'subtitles', mangaTranslateProvider: 'subtitles', mangaTranslateModel: '', mangaTranslateThinkingLevel: 'default', mangaTranslateBaseUrl: '' };
        expect(DEFAULT_SETTINGS).toMatchObject(same);
        expect(sanitizeSettings({})).toMatchObject(same);
        expect(sanitizeSettings({ mangaTranslationLanguage: 'Klingon', mangaTranslateProvider: 'nobody', mangaTranslateModel: 5, mangaTranslateThinkingLevel: 'extreme', mangaTranslateBaseUrl: null })).toMatchObject(same);
    });

    it('keeps the manga folder empty and the format a CBZ by default', () => {
        expect(DEFAULT_SETTINGS).toMatchObject({ mangaDirectory: '', mangaFormat: 'cbz' });
        expect(sanitizeSettings({})).toMatchObject({ mangaDirectory: '', mangaFormat: 'cbz' });
    });

    it.each([true, false, 'yes'])('drops the old performance mode setting (%j) a settings file from an earlier version still carries', (performanceMode) => {
        expect(sanitizeSettings({ performanceMode })).toEqual(DEFAULT_SETTINGS);
        expect(sanitizeSettings({ performanceMode })).not.toHaveProperty('performanceMode');
    });

    it('follows the system time zone by default and validates explicit IANA zones', () => {
        expect(DEFAULT_SETTINGS.timeZone).toBe('device');
        expect(sanitizeSettings({}).timeZone).toBe('device');
        expect(sanitizeSettings({ timeZone: 'device' }).timeZone).toBe('device');
        expect(sanitizeSettings({ timeZone: '  Asia/Tokyo  ' }).timeZone).toBe('Asia/Tokyo');
        expect(sanitizeSettings({ timeZone: 'UTC' }).timeZone).toBe('UTC');
    });

    it.each(['Mars/Base', '', '   ', 'UTC+9', 42, null, {}])('falls back to device time zone for invalid value %j', (timeZone) => {
        expect(sanitizeSettings({ timeZone }).timeZone).toBe('device');
    });

    it('does not install the helper for Cloudflare by itself', () => {
        expect(DEFAULT_SETTINGS.mangaFlaresolverrEnabled).toBe(false);
        expect(sanitizeSettings({}).mangaFlaresolverrEnabled).toBe(false);
    });

    it.each([true, false])('keeps the choice of having the helper for Cloudflare (%j)', (mangaFlaresolverrEnabled) => {
        expect(sanitizeSettings({ mangaFlaresolverrEnabled }).mangaFlaresolverrEnabled).toBe(mangaFlaresolverrEnabled);
    });

    it.each(['yes', 1, null, []])('falls back to no helper for the invalid value %j', (mangaFlaresolverrEnabled) => {
        expect(sanitizeSettings({ mangaFlaresolverrEnabled }).mangaFlaresolverrEnabled).toBe(false);
    });

    it('looks for new chapters every hour by default', () => {
        expect(DEFAULT_SETTINGS.mangaCheckNewChapters).toBe(true);
        expect(sanitizeSettings({}).mangaCheckNewChapters).toBe(true);
    });

    it.each([true, false])('keeps the choice of looking for new chapters (%j)', (mangaCheckNewChapters) => {
        expect(sanitizeSettings({ mangaCheckNewChapters }).mangaCheckNewChapters).toBe(mangaCheckNewChapters);
    });

    it.each(['yes', 0, null, []])('falls back to looking for new chapters for the invalid value %j', (mangaCheckNewChapters) => {
        expect(sanitizeSettings({ mangaCheckNewChapters }).mangaCheckNewChapters).toBe(true);
    });

    it('looks for new episodes every 3 hours by default', () => {
        expect(DEFAULT_SETTINGS.animeCheckNewEpisodes).toBe(true);
        expect(sanitizeSettings({}).animeCheckNewEpisodes).toBe(true);
    });

    it.each([true, false])('keeps the choice of looking for new episodes (%j)', (animeCheckNewEpisodes) => {
        expect(sanitizeSettings({ animeCheckNewEpisodes }).animeCheckNewEpisodes).toBe(animeCheckNewEpisodes);
    });

    it.each(['yes', 0, null, []])('falls back to looking for new episodes for the invalid value %j', (animeCheckNewEpisodes) => {
        expect(sanitizeSettings({ animeCheckNewEpisodes }).animeCheckNewEpisodes).toBe(true);
    });

    it('does not download the new episodes by default', () => {
        expect(DEFAULT_SETTINGS.animeAutoDownloadNew).toBe(false);
        expect(sanitizeSettings({}).animeAutoDownloadNew).toBe(false);
    });

    it.each([true, false])('keeps the choice of downloading the new episodes (%j)', (animeAutoDownloadNew) => {
        expect(sanitizeSettings({ animeAutoDownloadNew }).animeAutoDownloadNew).toBe(animeAutoDownloadNew);
    });

    it.each(['yes', 1, null, []])('falls back to not downloading the new episodes for the invalid value %j', (animeAutoDownloadNew) => {
        expect(sanitizeSettings({ animeAutoDownloadNew }).animeAutoDownloadNew).toBe(false);
    });

    it('does not translate the subtitles of the new episodes by default', () => {
        expect(DEFAULT_SETTINGS.animeAutoTranslateNew).toBe(false);
        expect(sanitizeSettings({}).animeAutoTranslateNew).toBe(false);
    });

    it.each([true, false])('keeps the choice of translating the subtitles of the new episodes (%j)', (animeAutoTranslateNew) => {
        expect(sanitizeSettings({ animeAutoTranslateNew }).animeAutoTranslateNew).toBe(animeAutoTranslateNew);
    });

    it.each(['yes', 1, null, [], {}])('falls back to not translating the subtitles of the new episodes for the invalid value %j', (animeAutoTranslateNew) => {
        expect(sanitizeSettings({ animeAutoTranslateNew }).animeAutoTranslateNew).toBe(false);
    });

    it('drops the limit of manga downloads saved by an older version (it is fixed now), touching nothing else', () => {
        const sanitized = sanitizeSettings({ mangaMaxConcurrent: 5 });
        expect(sanitized).toEqual(DEFAULT_SETTINGS);
        expect(Object.keys(sanitized)).not.toContain('mangaMaxConcurrent');
        expect(Object.keys(DEFAULT_SETTINGS)).not.toContain('mangaMaxConcurrent');
    });

    it('does not download the new chapters by default', () => {
        expect(DEFAULT_SETTINGS.mangaAutoDownloadNew).toBe(false);
        expect(sanitizeSettings({}).mangaAutoDownloadNew).toBe(false);
    });

    it.each([true, false])('keeps the choice of downloading the new chapters (%j)', (mangaAutoDownloadNew) => {
        expect(sanitizeSettings({ mangaAutoDownloadNew }).mangaAutoDownloadNew).toBe(mangaAutoDownloadNew);
    });

    it.each(['yes', 1, null, []])('falls back to not downloading the new chapters for the invalid value %j', (mangaAutoDownloadNew) => {
        expect(sanitizeSettings({ mangaAutoDownloadNew }).mangaAutoDownloadNew).toBe(false);
    });

    it('opens the sites of the mangas in the browser of the system by default', () => {
        expect(DEFAULT_SETTINGS.mangaSiteBrowser).toBe('default');
        expect(sanitizeSettings({}).mangaSiteBrowser).toBe('default');
    });

    it.each(['default', 'chrome', 'firefox', 'brave', 'chromium', 'edge', 'opera', 'vivaldi'])('keeps the browser for the sites of the mangas (%s)', (mangaSiteBrowser) => {
        expect(sanitizeSettings({ mangaSiteBrowser }).mangaSiteBrowser).toBe(mangaSiteBrowser);
    });

    it.each(['safari', '', 5, null, [], 'firefox --new-window'])('falls back to the browser of the system for the invalid value %j', (mangaSiteBrowser) => {
        expect(sanitizeSettings({ mangaSiteBrowser }).mangaSiteBrowser).toBe('default');
    });

    it('hides the sources for adults by default', () => {
        expect(DEFAULT_SETTINGS.mangaShowAdult).toBe(false);
        expect(sanitizeSettings({}).mangaShowAdult).toBe(false);
    });

    it.each([true, false])('keeps the choice to show the sources for adults (%j)', (mangaShowAdult) => {
        expect(sanitizeSettings({ mangaShowAdult }).mangaShowAdult).toBe(mangaShowAdult);
    });

    it.each(['yes', 1, null, []])('falls back to hiding the sources for adults for the invalid value %j', (mangaShowAdult) => {
        expect(sanitizeSettings({ mangaShowAdult }).mangaShowAdult).toBe(false);
    });

    it('follows the language of the computer for the manga section by default', () => {
        expect(DEFAULT_SETTINGS.mangaLanguage).toBe('');
        expect(sanitizeSettings({}).mangaLanguage).toBe('');
    });

    it.each(['en', 'pt-BR', 'all', 'all-languages', ''])('keeps the language "%s" of the manga section', (mangaLanguage) => {
        expect(sanitizeSettings({ mangaLanguage }).mangaLanguage).toBe(mangaLanguage);
    });

    it('trims the language of the manga section', () => {
        expect(sanitizeSettings({ mangaLanguage: '  ja ' }).mangaLanguage).toBe('ja');
    });

    it.each([5, null, true, [], {}])('falls back to the language of the computer for the invalid value %j', (mangaLanguage) => {
        expect(sanitizeSettings({ mangaLanguage }).mangaLanguage).toBe('');
    });

    it.each(['cbz', 'folder'])('keeps the manga format "%s"', (mangaFormat) => {
        expect(sanitizeSettings({ mangaFormat }).mangaFormat).toBe(mangaFormat);
    });

    it.each(['zip', 'CBZ', '', 5, null])('falls back to a CBZ for the invalid manga format %j', (mangaFormat) => {
        expect(sanitizeSettings({ mangaFormat }).mangaFormat).toBe('cbz');
    });

    it('has no FlareSolverr of the user by default', () => {
        expect(DEFAULT_SETTINGS.mangaFlaresolverrUrl).toBe('');
        expect(sanitizeSettings({}).mangaFlaresolverrUrl).toBe('');
    });

    it.each([
        ['http://192.168.0.5:8191', 'http://192.168.0.5:8191'],
        ['  https://flare.example/  ', 'https://flare.example'],
        ['http://localhost:8191///', 'http://localhost:8191']
    ])('keeps the address of the FlareSolverr %j as %j', (value, expected) => {
        expect(sanitizeSettings({ mangaFlaresolverrUrl: value }).mangaFlaresolverrUrl).toBe(expected);
    });

    it.each(['flare', 'ftp://host:8191', 'javascript:alert(1)', '', '   ', 5, null])('drops the invalid address of a FlareSolverr %j', (value) => {
        expect(sanitizeSettings({ mangaFlaresolverrUrl: value }).mangaFlaresolverrUrl).toBe('');
    });

    it('keeps the manga folder as text and falls back to an empty one for anything else', () => {
        expect(sanitizeSettings({ mangaDirectory: '/media/manga' }).mangaDirectory).toBe('/media/manga');
        expect(sanitizeSettings({ mangaDirectory: 5 }).mangaDirectory).toBe('');
        expect(sanitizeSettings({ mangaDirectory: null }).mangaDirectory).toBe('');
    });

    it('has no start tab any more, and drops the one an older version saved', () => {
        expect(DEFAULT_SETTINGS).not.toHaveProperty('startTab');
        expect(sanitizeSettings({})).not.toHaveProperty('startTab');
        expect(sanitizeSettings({ startTab: 'anime' })).not.toHaveProperty('startTab');
        expect(sanitizeSettings({ startTab: 'anime' })).toEqual(sanitizeSettings({}));
    });

    it.each(['settings', 'ANIME', 7, null, true])('drops a start tab of %s too', (startTab) => {
        expect(sanitizeSettings({ startTab })).not.toHaveProperty('startTab');
    });

    it('has the anime settings default to the default folder, with no choice of audio or quality', () => {
        expect(DEFAULT_SETTINGS).toMatchObject({ animeDownloadDir: '' });
        expect(sanitizeSettings({})).toMatchObject({ animeDownloadDir: '' });
        expect('animeAudio' in DEFAULT_SETTINGS).toBe(false);
        expect('animeQuality' in DEFAULT_SETTINGS).toBe(false);
    });

    it.each(['best', '1080p', '720p', '480p', '360p', 'worst'])('drops the anime quality "%s" of the settings kept before (the anime always comes in the best one)', (animeQuality) => {
        expect(sanitizeSettings({ animeQuality })).toEqual(sanitizeSettings({}));
        expect(sanitizeSettings({ animeQuality })).not.toHaveProperty('animeQuality');
    });

    it.each(['sub', 'dub', 'both'])('drops the anime audio "%s" of the settings kept before (the app only has the subtitled anime)', (animeAudio) => {
        expect('animeAudio' in sanitizeSettings({ animeAudio })).toBe(false);
        expect(sanitizeSettings({ animeAudio })).toEqual(sanitizeSettings({}));
    });

    it('follows the language of the app for the anime subtitles by default', () => {
        expect(DEFAULT_SETTINGS.animeSubtitles).toBe('auto');
        expect(sanitizeSettings({}).animeSubtitles).toBe('auto');
    });

    it.each(['auto', 'default', 'English', 'Portuguese', 'Spanish', 'French', 'German', 'Italian', 'Russian'])('keeps the anime subtitles "%s"', (animeSubtitles) => {
        expect(sanitizeSettings({ animeSubtitles }).animeSubtitles).toBe(animeSubtitles);
    });

    it.each(['english', 'Klingon', '', 3, null])('falls back to "auto" for the invalid anime subtitles %j', (animeSubtitles) => {
        expect(sanitizeSettings({ animeSubtitles }).animeSubtitles).toBe('auto');
    });

    it('has the translation of subtitles default to ChatGPT, with no model or address, and no language of its own', () => {
        const defaults = { translateProvider: 'openai', translateModel: '', translateThinkingLevel: 'default', translateBaseUrl: '' };
        expect(Object.keys(DEFAULT_SETTINGS)).not.toContain('translateLanguage');
        expect(DEFAULT_SETTINGS).toMatchObject(defaults);
        expect(sanitizeSettings({})).toMatchObject(defaults);
    });

    it.each(['openai', 'anthropic', 'gemini', 'deepseek', 'glm', 'kimi', 'custom'])('keeps the translation provider "%s"', (translateProvider) => {
        expect(sanitizeSettings({ translateProvider }).translateProvider).toBe(translateProvider);
    });

    it.each(['OpenAI', 'mistral', '', 4, null])('falls back to "openai" for the invalid translation provider %j', (translateProvider) => {
        expect(sanitizeSettings({ translateProvider }).translateProvider).toBe('openai');
    });

    it.each(['default', 'low', 'medium', 'high'])('keeps the thinking level "%s" of the translation', (translateThinkingLevel) => {
        expect(sanitizeSettings({ translateThinkingLevel }).translateThinkingLevel).toBe(translateThinkingLevel);
    });

    it.each(['High', 'xhigh', '', 2, null, {}])('falls back to the level of the model for the invalid thinking level %j', (translateThinkingLevel) => {
        expect(sanitizeSettings({ translateThinkingLevel }).translateThinkingLevel).toBe('default');
    });

    it('drops the language of translation older settings files have: the translation follows the anime subtitles now (D-197)', () => {
        const settings = sanitizeSettings({ translateLanguage: 'Korean', animeSubtitles: 'Spanish' });
        expect(Object.keys(settings)).not.toContain('translateLanguage');
        expect(settings.animeSubtitles).toBe('Spanish');
        expect(settings).toEqual({ ...DEFAULT_SETTINGS, animeSubtitles: 'Spanish' });
    });

    it('trims the translation model and address and ignores ones that are not text', () => {
        expect(sanitizeSettings({ translateModel: '  my-model ', translateBaseUrl: ' http://localhost:1234/v1 ' })).toMatchObject({
            translateModel: 'my-model',
            translateBaseUrl: 'http://localhost:1234/v1'
        });
        expect(sanitizeSettings({ translateModel: 5, translateBaseUrl: {} })).toMatchObject({ translateModel: '', translateBaseUrl: '' });
    });

    it('has the speech to text default to OpenAI and whisper-1, with no address', () => {
        const defaults = { transcribeProvider: 'openai', transcribeModel: 'whisper-1', transcribeBaseUrl: '' };
        expect(DEFAULT_SETTINGS).toMatchObject(defaults);
        expect(sanitizeSettings({})).toMatchObject(defaults);
    });

    it('does not keep the language spoken in the audio: it is asked for each time, in the window that makes the subtitle', () => {
        expect(DEFAULT_SETTINGS).not.toHaveProperty('transcribeLanguage');
        expect(sanitizeSettings({ transcribeLanguage: 'English' })).not.toHaveProperty('transcribeLanguage');
    });

    it.each(['openai', 'gemini', 'custom'])('keeps the speech to text provider "%s"', (transcribeProvider) => {
        expect(sanitizeSettings({ transcribeProvider }).transcribeProvider).toBe(transcribeProvider);
    });

    it.each(['anthropic', 'deepseek', 'OpenAI', 'Gemini', '', 4, null])('falls back to "openai" for the speech to text provider %j (only the protocols of OpenAI and Gemini are spoken)', (transcribeProvider) => {
        expect(sanitizeSettings({ transcribeProvider }).transcribeProvider).toBe('openai');
    });

    it('trims the speech to text model and address and ignores ones that are not text', () => {
        expect(sanitizeSettings({ transcribeModel: ' whisper-1 ', transcribeBaseUrl: ' http://localhost:9000/v1 ' })).toMatchObject({
            transcribeModel: 'whisper-1',
            transcribeBaseUrl: 'http://localhost:9000/v1'
        });
        expect(sanitizeSettings({ transcribeModel: 5, transcribeBaseUrl: {} })).toMatchObject({ transcribeModel: 'whisper-1', transcribeBaseUrl: '' });
    });

    it('trims the anime folder and ignores one that is not text', () => {
        expect(sanitizeSettings({ animeDownloadDir: '  /media/anime  ' }).animeDownloadDir).toBe('/media/anime');
        expect(sanitizeSettings({ animeDownloadDir: 5 }).animeDownloadDir).toBe('');
    });

    it.each(['device', 'en', 'pt', 'es', 'zh', 'ja'])('keeps the language "%s"', (language) => {
        expect(sanitizeSettings({ language }).language).toBe(language);
    });

    it.each(['fr', 'PT', '', 42, null])('falls back to "device" for the invalid language %j', (language) => {
        expect(sanitizeSettings({ language }).language).toBe('device');
    });

    it('falls back to defaults for invalid enum values', () => {
        const result = sanitizeSettings({
            cookiesBrowser: 'netscape',
            maxResolution: '99',
            videoContainer: 'avi',
            audioFormat: 'wav'
        });
        expect(result.cookiesBrowser).toBe(DEFAULT_SETTINGS.cookiesBrowser);
        expect(result.maxResolution).toBe(DEFAULT_SETTINGS.maxResolution);
        expect(result.videoContainer).toBe(DEFAULT_SETTINGS.videoContainer);
        expect(result.audioFormat).toBe(DEFAULT_SETTINGS.audioFormat);
    });

    it('falls back to defaults for wrongly typed values', () => {
        const result = sanitizeSettings({
            useBrowserCookies: 'yes',
            checkUpdatesOnStart: 'no',
            closeToTray: 'yes',
            launchAtLogin: 'yes',
            startMinimized: 1,
            liveFromStart: 1,
            waitForLive: 'true',
            cookiesBrowserDir: 7,
            autoSubtitles: 'yes',
            deletePartialsOnFailure: 'no',
            downloadDir: 5,
            maxTitleLength: '80'
        });
        expect(result.useBrowserCookies).toBe(false);
        expect(result.checkUpdatesOnStart).toBe(true);
        expect(result.closeToTray).toBe(false);
        expect(result.launchAtLogin).toBe(false);
        expect(result.startMinimized).toBe(false);
        expect(result.liveFromStart).toBe(false);
        expect(result.waitForLive).toBe(false);
        expect(result.autoSubtitles).toBe(false);
        expect(result.deletePartialsOnFailure).toBe(true);
        expect(result.cookiesBrowserDir).toBe('');
        expect(result.downloadDir).toBe('');
        expect(result.maxTitleLength).toBe(80);
    });

    it('checks the end of live streams for 10 seconds by default', () => {
        expect(DEFAULT_SETTINGS.verifyLiveEnd).toBe(true);
        expect(DEFAULT_SETTINGS.verifyLiveEndSeconds).toBe(10);
        expect(sanitizeSettings({})).toMatchObject({ verifyLiveEnd: true, verifyLiveEndSeconds: 10 });
    });

    it.each([false, true])('keeps verifyLiveEnd %j', (value) => {
        expect(sanitizeSettings({ verifyLiveEnd: value }).verifyLiveEnd).toBe(value);
    });

    it.each(['no', 0, null])('falls back to the default for the invalid verifyLiveEnd %j', (value) => {
        expect(sanitizeSettings({ verifyLiveEnd: value }).verifyLiveEnd).toBe(true);
    });

    it.each([
        [1, 1],
        [30, 30],
        [120, 120],
        [0, 1],
        [-5, 1],
        [500, 120],
        [7.6, 8]
    ])('clamps and rounds verifyLiveEndSeconds %j to %j', (value, expected) => {
        expect(sanitizeSettings({ verifyLiveEndSeconds: value }).verifyLiveEndSeconds).toBe(expected);
    });

    it.each(['20', NaN, Infinity, null, undefined])('falls back to 10 seconds for the invalid verifyLiveEndSeconds %j', (value) => {
        expect(sanitizeSettings({ verifyLiveEndSeconds: value }).verifyLiveEndSeconds).toBe(10);
    });

    it('clamps and rounds numeric values', () => {
        expect(sanitizeSettings({ maxTitleLength: 5 }).maxTitleLength).toBe(20);
        expect(sanitizeSettings({ maxTitleLength: 9999 }).maxTitleLength).toBe(200);
        expect(sanitizeSettings({ maxTitleLength: 80.6 }).maxTitleLength).toBe(81);
    });

    it('drops the maxConcurrent field saved by an older version, touching nothing else', () => {
        expect(Object.keys(DEFAULT_SETTINGS)).not.toContain('maxConcurrent');
        [0, 1, 2, 3, 5, 50, -4, 2.5, NaN, '3', null, undefined].forEach((value) => {
            const sanitized = sanitizeSettings({ maxConcurrent: value });
            expect(sanitized).toEqual(DEFAULT_SETTINGS);
            expect(Object.keys(sanitized)).not.toContain('maxConcurrent');
        });
    });

    it('trims string values', () => {
        expect(sanitizeSettings({ downloadDir: '  /tmp/x  ' }).downloadDir).toBe('/tmp/x');
    });

    it('accepts valid rate limits and rejects invalid ones', () => {
        expect(sanitizeSettings({ rateLimit: '500K' }).rateLimit).toBe('500K');
        expect(sanitizeSettings({ rateLimit: '1.5m' }).rateLimit).toBe('1.5m');
        expect(sanitizeSettings({ rateLimit: '100' }).rateLimit).toBe('100');
        expect(sanitizeSettings({ rateLimit: 'fast' }).rateLimit).toBe('');
        expect(sanitizeSettings({ rateLimit: '1M; rm -rf' }).rateLimit).toBe('');
        expect(sanitizeSettings({ rateLimit: 10 }).rateLimit).toBe('');
    });
});

describe('sanitizeSettings theme', () => {
    it('defaults to following the system, with the default family', () => {
        expect(DEFAULT_SETTINGS).toMatchObject({ themeMode: 'device', themeFamily: 'default' });
        expect(sanitizeSettings({})).toMatchObject({ themeMode: 'device', themeFamily: 'default' });
    });

    it.each(['device', 'dark', 'light'] as const)('keeps the %s mode with the chosen family', (themeMode) => {
        expect(sanitizeSettings({ themeMode, themeFamily: 'dracula' })).toMatchObject({ themeMode, themeFamily: 'dracula' });
    });

    it.each(THEME_FAMILY_IDS)('keeps the %s family', (themeFamily) => {
        expect(sanitizeSettings({ themeMode: 'dark', themeFamily }).themeFamily).toBe(themeFamily);
    });

    it('puts back the default family when it is unknown or the name of a single theme', () => {
        expect(sanitizeSettings({ themeMode: 'dark', themeFamily: 'nord-light' })).toMatchObject({ themeMode: 'dark', themeFamily: 'default' });
        expect(sanitizeSettings({ themeMode: 'light', themeFamily: 3 })).toMatchObject({ themeMode: 'light', themeFamily: 'default' });
    });

    it.each(THEME_FAMILIES)('moves the old saved theme $dark to the dark mode of the $id family', ({ id, dark }) => {
        expect(sanitizeSettings({ theme: dark })).toMatchObject({ themeMode: 'dark', themeFamily: id });
    });

    it.each(THEME_FAMILIES)('moves the old saved theme $light to the light mode of the $id family', ({ id, light }) => {
        expect(sanitizeSettings({ theme: light })).toMatchObject({ themeMode: 'light', themeFamily: id });
    });

    it('moves the old device theme, or an unknown one, to the defaults', () => {
        ['device', 'solarized', 3, 'Tokyo Night', 'tokyo_night', undefined].forEach((theme) => {
            expect(sanitizeSettings({ theme })).toMatchObject({ themeMode: 'device', themeFamily: 'default' });
        });
    });

    it('ignores the old theme once a mode is saved, and does not keep it among the settings', () => {
        const sanitized = sanitizeSettings({ theme: 'nord', themeMode: 'light', themeFamily: 'amoled' });
        expect(sanitized).toMatchObject({ themeMode: 'light', themeFamily: 'amoled' });
        expect(sanitized).not.toHaveProperty('theme');
    });

    it('goes back to the old theme when the saved mode is unknown', () => {
        expect(sanitizeSettings({ theme: 'nord', themeMode: 'auto', themeFamily: 'amoled' })).toMatchObject({ themeMode: 'dark', themeFamily: 'nord' });
    });
});


describe('sanitizeDownloadOptions', () => {
    it.each([null, undefined, 'text', 42, true, []])('returns no options for the non-object input %j', (input) => {
        expect(sanitizeDownloadOptions(input)).toEqual({});
    });

    it('returns no options for an empty object', () => {
        expect(sanitizeDownloadOptions({})).toEqual({});
    });

    it('keeps every valid option', () => {
        const valid = {
            maxResolution: '720',
            videoContainer: 'mkv',
            audioOnly: true,
            audioFormat: 'opus',
            liveFromStart: true,
            waitForLive: false,
            verifyLiveEnd: false,
            verifyLiveEndSeconds: 30
        };
        expect(sanitizeDownloadOptions(valid)).toEqual(valid);
    });

    it('keeps only the options that were given, so the others follow the settings', () => {
        expect(sanitizeDownloadOptions({ maxResolution: 'best' })).toEqual({ maxResolution: 'best' });
        expect(sanitizeDownloadOptions({ audioOnly: false })).toEqual({ audioOnly: false });
    });

    it('drops invalid values', () => {
        expect(
            sanitizeDownloadOptions({
                maxResolution: '99',
                videoContainer: 'avi',
                audioOnly: 'yes',
                audioFormat: 'wav',
                liveFromStart: 1,
                waitForLive: null,
                verifyLiveEnd: 'true',
                verifyLiveEndSeconds: '20'
            })
        ).toEqual({});
        expect(sanitizeDownloadOptions({ verifyLiveEndSeconds: NaN })).toEqual({});
        expect(sanitizeDownloadOptions({ verifyLiveEndSeconds: Infinity })).toEqual({});
        expect(sanitizeDownloadOptions({ maxResolution: 720 })).toEqual({});
    });

    it('drops anything that is not a per-download option, including other settings', () => {
        expect(sanitizeDownloadOptions({ downloadDir: '/etc', extraArgs: '--exec rm', ytdlpPath: '/bin/sh', theme: 'dark', maxResolution: '480' })).toEqual({ maxResolution: '480' });
    });

    it.each([
        [0, 1],
        [-3, 1],
        [500, 120],
        [7.6, 8],
        [10, 10]
    ])('clamps and rounds the seconds %j to %j', (value, expected) => {
        expect(sanitizeDownloadOptions({ verifyLiveEndSeconds: value })).toEqual({ verifyLiveEndSeconds: expected });
    });
});
