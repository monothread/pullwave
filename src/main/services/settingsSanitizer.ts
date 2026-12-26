import {
    AUDIO_FORMATS,
    BROWSERS,
    SITE_BROWSERS,
    DEFAULT_SETTINGS,
    LANGUAGE_SETTINGS,
    MAX_LIVE_END_CHECK_SECONDS,
    MAX_TITLE_LENGTH,
    MIN_LIVE_END_CHECK_SECONDS,
    MIN_TITLE_LENGTH,
    RESOLUTIONS,
    VIDEO_CONTAINERS
} from '@shared/constants';
import { isFullyAbsolutePath } from './ankiWordAudio';
import {
    ANKI_AUDIO_FORMATS,
    ANKI_FIELD_KEYS,
    ANKI_IMAGE_FORMATS,
    ANKI_LOOKUP_MODES,
    ANKI_MAX_AUDIO_PADDING_MS,
    ANKI_MAX_NAME_LENGTH,
    ANKI_MAX_VOICEVOX_DIR_LENGTH,
    ANKI_MAX_VOICEVOX_STYLE_ID,
    ANKI_MIN_AUDIO_PADDING_MS,
    ANKI_TARGET_LANGUAGES,
    ANKI_WORD_AUDIO_SOURCES,
    DEFAULT_ANKI_SETTINGS,
    validateAnkiConnectUrl,
    type AnkiFieldMap,
    type AnkiSettings
} from '@shared/anki';
import { ANIME_SUBTITLE_SETTINGS } from '@shared/anime';
import { LLM_PROVIDER_IDS, SPEECH_PROVIDER_IDS, THINKING_LEVELS } from '@shared/llm';
import { MANGA_OUTPUT_FORMATS } from '@shared/manga';
import { MANGA_PROVIDER_SETTINGS, MANGA_TRANSLATION_SETTINGS } from '@shared/mangaTranslation';
import { EMPTY_SETUP, isEmptySetup, type ProviderSetup, type ProviderSetups, type SpeechAddresses } from '@shared/providerSetups';
import { sanitizeThemeChoice } from '@shared/themeChoice';
import { DEVICE_TIME_ZONE, isValidTimeZone } from '@shared/timezone';
import type { DownloadOptions, Settings } from '@shared/types';

const RATE_LIMIT_PATTERN = /^\d+(\.\d+)?[KkMmGg]?$/;

function pickEnum<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
    return allowed.find((candidate) => {
        return candidate === value;
    }) ?? fallback;
}

function pickBoolean(value: unknown, fallback: boolean): boolean {
    return typeof value === 'boolean' ? value : fallback;
}

function pickString(value: unknown, fallback: string): string {
    return typeof value === 'string' ? value.trim() : fallback;
}

function pickHttpAddress(value: unknown): string {
    if (typeof value !== 'string') {
        return '';
    }
    const trimmed = value.trim();
    try {
        const protocol = new URL(trimmed).protocol;
        return protocol === 'http:' || protocol === 'https:' ? trimmed.replace(/\/+$/, '') : '';
    } catch {
        return '';
    }
}

function pickClampedInteger(value: unknown, min: number, max: number, fallback: number): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        return fallback;
    }
    return Math.min(max, Math.max(min, Math.round(value)));
}

function pickRateLimit(value: unknown): string {
    const candidate = pickString(value, '');
    return RATE_LIMIT_PATTERN.test(candidate) ? candidate : '';
}

function pickTimeZone(value: unknown, fallback: string): string {
    if (typeof value !== 'string') {
        return fallback;
    }
    const trimmed = value.trim();
    if (trimmed === DEVICE_TIME_ZONE || isValidTimeZone(trimmed)) {
        return trimmed;
    }
    return fallback;
}

function asRecord(value: unknown): Record<string, unknown> {
    return (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
}

function pickSetup(value: unknown): ProviderSetup {
    const raw = asRecord(value);
    return {
        model: pickString(raw.model, EMPTY_SETUP.model),
        thinkingLevel: pickEnum(raw.thinkingLevel, THINKING_LEVELS, EMPTY_SETUP.thinkingLevel),
        baseUrl: pickString(raw.baseUrl, EMPTY_SETUP.baseUrl)
    };
}

function pickSetups(value: unknown): ProviderSetups {
    const raw = asRecord(value);
    const setups: ProviderSetups = {};
    LLM_PROVIDER_IDS.forEach((provider) => {
        const setup = pickSetup(raw[provider]);
        if (!isEmptySetup(setup)) {
            setups[provider] = setup;
        }
    });
    return setups;
}

function pickSpeechAddresses(value: unknown): SpeechAddresses {
    const raw = asRecord(value);
    const addresses: SpeechAddresses = {};
    SPEECH_PROVIDER_IDS.forEach((provider) => {
        const address = pickString(raw[provider], '');
        if (address.length > 0) {
            addresses[provider] = address;
        }
    });
    return addresses;
}

function pickAnkiFieldMap(value: unknown): AnkiFieldMap {
    const raw = asRecord(value);
    const map = { ...DEFAULT_ANKI_SETTINGS.fieldMap };
    ANKI_FIELD_KEYS.forEach((key) => {
        if (typeof raw[key] === 'string') {
            map[key] = raw[key].trim().slice(0, ANKI_MAX_NAME_LENGTH);
        }
    });
    if (map.expression.length === 0) {
        map.expression = DEFAULT_ANKI_SETTINGS.fieldMap.expression;
    }
    return map;
}

function pickAnkiSettings(value: unknown): AnkiSettings {
    const raw = asRecord(value);
    const url = validateAnkiConnectUrl(raw.url);
    return {
        enabled: pickBoolean(raw.enabled, DEFAULT_ANKI_SETTINGS.enabled),
        url: url ?? DEFAULT_ANKI_SETTINGS.url,
        deckName: pickString(raw.deckName, DEFAULT_ANKI_SETTINGS.deckName).slice(0, ANKI_MAX_NAME_LENGTH),
        modelName: pickString(raw.modelName, DEFAULT_ANKI_SETTINGS.modelName).slice(0, ANKI_MAX_NAME_LENGTH),
        lookupMode: pickEnum(raw.lookupMode, ANKI_LOOKUP_MODES, DEFAULT_ANKI_SETTINGS.lookupMode),
        targetLanguage: pickEnum(raw.targetLanguage, ANKI_TARGET_LANGUAGES, DEFAULT_ANKI_SETTINGS.targetLanguage),
        wordAudioSource: pickEnum(raw.wordAudioSource, ANKI_WORD_AUDIO_SOURCES, DEFAULT_ANKI_SETTINGS.wordAudioSource),
        voicevoxDir: (() => {
            const dir = pickString(raw.voicevoxDir, DEFAULT_ANKI_SETTINGS.voicevoxDir).slice(0, ANKI_MAX_VOICEVOX_DIR_LENGTH);
            return isFullyAbsolutePath(dir) ? dir : '';
        })(),
        voicevoxStyleId: pickClampedInteger(raw.voicevoxStyleId, 0, ANKI_MAX_VOICEVOX_STYLE_ID, DEFAULT_ANKI_SETTINGS.voicevoxStyleId),
        audioPaddingMs: pickClampedInteger(raw.audioPaddingMs, ANKI_MIN_AUDIO_PADDING_MS, ANKI_MAX_AUDIO_PADDING_MS, DEFAULT_ANKI_SETTINGS.audioPaddingMs),
        audioFormat: pickEnum(raw.audioFormat, ANKI_AUDIO_FORMATS, DEFAULT_ANKI_SETTINGS.audioFormat),
        imageFormat: pickEnum(raw.imageFormat, ANKI_IMAGE_FORMATS, DEFAULT_ANKI_SETTINGS.imageFormat),
        allowDuplicate: pickBoolean(raw.allowDuplicate, DEFAULT_ANKI_SETTINGS.allowDuplicate),
        fieldMap: pickAnkiFieldMap(raw.fieldMap)
    };
}

export function sanitizeSettings(input: unknown): Settings {
    const raw = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
    const defaults = DEFAULT_SETTINGS;
    return {
        downloadDir: pickString(raw.downloadDir, defaults.downloadDir),
        useBrowserCookies: pickBoolean(raw.useBrowserCookies, defaults.useBrowserCookies),
        cookiesBrowser: pickEnum(raw.cookiesBrowser, BROWSERS, defaults.cookiesBrowser),
        cookiesBrowserDir: pickString(raw.cookiesBrowserDir, defaults.cookiesBrowserDir),
        cookiesProfile: pickString(raw.cookiesProfile, defaults.cookiesProfile),
        maxResolution: pickEnum(raw.maxResolution, RESOLUTIONS, defaults.maxResolution),
        videoContainer: pickEnum(raw.videoContainer, VIDEO_CONTAINERS, defaults.videoContainer),
        audioOnly: pickBoolean(raw.audioOnly, defaults.audioOnly),
        audioFormat: pickEnum(raw.audioFormat, AUDIO_FORMATS, defaults.audioFormat),
        maxTitleLength: pickClampedInteger(raw.maxTitleLength, MIN_TITLE_LENGTH, MAX_TITLE_LENGTH, defaults.maxTitleLength),
        deletePartialsOnFailure: pickBoolean(raw.deletePartialsOnFailure, defaults.deletePartialsOnFailure),
        restrictFilenames: pickBoolean(raw.restrictFilenames, defaults.restrictFilenames),
        downloadPlaylist: pickBoolean(raw.downloadPlaylist, defaults.downloadPlaylist),
        writeSubtitles: pickBoolean(raw.writeSubtitles, defaults.writeSubtitles),
        subtitleLangs: pickString(raw.subtitleLangs, defaults.subtitleLangs),
        autoSubtitles: pickBoolean(raw.autoSubtitles, defaults.autoSubtitles),
        embedSubtitles: pickBoolean(raw.embedSubtitles, defaults.embedSubtitles),
        rateLimit: pickRateLimit(raw.rateLimit),
        ytdlpPath: pickString(raw.ytdlpPath, defaults.ytdlpPath),
        ffmpegPath: pickString(raw.ffmpegPath, defaults.ffmpegPath),
        jsRuntime: pickString(raw.jsRuntime, defaults.jsRuntime),
        checkUpdatesOnStart: pickBoolean(raw.checkUpdatesOnStart, defaults.checkUpdatesOnStart),
        closeToTray: pickBoolean(raw.closeToTray, defaults.closeToTray),
        launchAtLogin: pickBoolean(raw.launchAtLogin, defaults.launchAtLogin),
        startMinimized: pickBoolean(raw.startMinimized, defaults.startMinimized),
        liveFromStart: pickBoolean(raw.liveFromStart, defaults.liveFromStart),
        waitForLive: pickBoolean(raw.waitForLive, defaults.waitForLive),
        verifyLiveEnd: pickBoolean(raw.verifyLiveEnd, defaults.verifyLiveEnd),
        verifyLiveEndSeconds: pickClampedInteger(raw.verifyLiveEndSeconds, MIN_LIVE_END_CHECK_SECONDS, MAX_LIVE_END_CHECK_SECONDS, defaults.verifyLiveEndSeconds),
        ...sanitizeThemeChoice(raw),
        language: pickEnum(raw.language, LANGUAGE_SETTINGS, defaults.language),
        timeZone: pickTimeZone(raw.timeZone, defaults.timeZone),
        extraArgs: pickString(raw.extraArgs, defaults.extraArgs),
        animeDownloadDir: pickString(raw.animeDownloadDir, defaults.animeDownloadDir),
        animeSubtitles: pickEnum(raw.animeSubtitles, ANIME_SUBTITLE_SETTINGS, defaults.animeSubtitles),
        animeCheckNewEpisodes: pickBoolean(raw.animeCheckNewEpisodes, defaults.animeCheckNewEpisodes),
        animeAutoDownloadNew: pickBoolean(raw.animeAutoDownloadNew, defaults.animeAutoDownloadNew),
        animeAutoTranslateNew: pickBoolean(raw.animeAutoTranslateNew, defaults.animeAutoTranslateNew),
        mangaDirectory: pickString(raw.mangaDirectory, defaults.mangaDirectory),
        mangaFormat: pickEnum(raw.mangaFormat, MANGA_OUTPUT_FORMATS, defaults.mangaFormat),
        mangaFlaresolverrUrl: pickHttpAddress(raw.mangaFlaresolverrUrl),
        mangaFlaresolverrEnabled: pickBoolean(raw.mangaFlaresolverrEnabled, defaults.mangaFlaresolverrEnabled),
        mangaShowAdult: pickBoolean(raw.mangaShowAdult, defaults.mangaShowAdult),
        mangaLanguage: pickString(raw.mangaLanguage, defaults.mangaLanguage),
        mangaCheckNewChapters: pickBoolean(raw.mangaCheckNewChapters, defaults.mangaCheckNewChapters),
        mangaAutoDownloadNew: pickBoolean(raw.mangaAutoDownloadNew, defaults.mangaAutoDownloadNew),
        mangaSiteBrowser: pickEnum(raw.mangaSiteBrowser, SITE_BROWSERS, defaults.mangaSiteBrowser),
        mangaTranslationLanguage: pickEnum(raw.mangaTranslationLanguage, MANGA_TRANSLATION_SETTINGS, defaults.mangaTranslationLanguage),
        mangaTranslateProvider: pickEnum(raw.mangaTranslateProvider, MANGA_PROVIDER_SETTINGS, defaults.mangaTranslateProvider),
        mangaTranslateModel: pickString(raw.mangaTranslateModel, defaults.mangaTranslateModel),
        mangaTranslateThinkingLevel: pickEnum(raw.mangaTranslateThinkingLevel, THINKING_LEVELS, defaults.mangaTranslateThinkingLevel),
        mangaTranslateBaseUrl: pickString(raw.mangaTranslateBaseUrl, defaults.mangaTranslateBaseUrl),
        mangaTranslateSetups: pickSetups(raw.mangaTranslateSetups),
        mangaTranslateOverArt: pickBoolean(raw.mangaTranslateOverArt, defaults.mangaTranslateOverArt),
        translateProvider: pickEnum(raw.translateProvider, LLM_PROVIDER_IDS, defaults.translateProvider),
        translateModel: pickString(raw.translateModel, defaults.translateModel),
        translateThinkingLevel: pickEnum(raw.translateThinkingLevel, THINKING_LEVELS, defaults.translateThinkingLevel),
        translateBaseUrl: pickString(raw.translateBaseUrl, defaults.translateBaseUrl),
        translateSetups: pickSetups(raw.translateSetups),
        transcribeProvider: pickEnum(raw.transcribeProvider, SPEECH_PROVIDER_IDS, defaults.transcribeProvider),
        transcribeModel: pickString(raw.transcribeModel, defaults.transcribeModel),
        transcribeBaseUrl: pickString(raw.transcribeBaseUrl, defaults.transcribeBaseUrl),
        transcribeBaseUrls: pickSpeechAddresses(raw.transcribeBaseUrls),
        anki: pickAnkiSettings(raw.anki)
    };
}

const OPTION_KEYS = ['maxResolution', 'videoContainer', 'audioOnly', 'audioFormat', 'liveFromStart', 'waitForLive', 'verifyLiveEnd', 'verifyLiveEndSeconds'] as const;

function isOneOf(allowed: readonly string[], value: unknown): boolean {
    return typeof value === 'string' && allowed.includes(value);
}

function isOptionValid(key: (typeof OPTION_KEYS)[number], value: unknown): boolean {
    switch (key) {
        case 'maxResolution':
            return isOneOf(RESOLUTIONS, value);
        case 'videoContainer':
            return isOneOf(VIDEO_CONTAINERS, value);
        case 'audioFormat':
            return isOneOf(AUDIO_FORMATS, value);
        case 'verifyLiveEndSeconds':
            return typeof value === 'number' && Number.isFinite(value);
        default:
            return typeof value === 'boolean';
    }
}

export function sanitizeDownloadOptions(input: unknown): DownloadOptions {
    if (typeof input !== 'object' || input === null) {
        return {};
    }
    const raw = input as Record<string, unknown>;
    const options: Record<string, unknown> = {};
    OPTION_KEYS.forEach((key) => {
        if (!(key in raw) || !isOptionValid(key, raw[key])) {
            return;
        }
        options[key] = key === 'verifyLiveEndSeconds' ? pickClampedInteger(raw[key], MIN_LIVE_END_CHECK_SECONDS, MAX_LIVE_END_CHECK_SECONDS, DEFAULT_SETTINGS.verifyLiveEndSeconds) : raw[key];
    });
    return options as DownloadOptions;
}
