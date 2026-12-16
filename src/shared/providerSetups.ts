import type { LlmProviderId, SpeechProviderId, ThinkingLevel } from './llm';
import { SAME_AS_SUBTITLES, type MangaProviderSetting } from './mangaTranslation';
import type { Settings } from './types';

export interface ProviderSetup {
    model: string;
    thinkingLevel: ThinkingLevel;
    baseUrl: string;
}

export type ProviderSetups = Partial<Record<LlmProviderId, ProviderSetup>>;
export type SpeechAddresses = Partial<Record<SpeechProviderId, string>>;

export const EMPTY_SETUP: ProviderSetup = { model: '', thinkingLevel: 'default', baseUrl: '' };

export function isEmptySetup({ model, thinkingLevel, baseUrl }: ProviderSetup): boolean {
    return model.length === 0 && thinkingLevel === EMPTY_SETUP.thinkingLevel && baseUrl.length === 0;
}

function withoutKey<Key extends string, Value>(entries: Partial<Record<Key, Value>>, key: Key): Partial<Record<Key, Value>> {
    const rest = { ...entries };
    delete rest[key];
    return rest;
}

function keepSetup(setups: ProviderSetups, provider: LlmProviderId, setup: ProviderSetup): ProviderSetups {
    return isEmptySetup(setup) ? withoutKey(setups, provider) : { ...setups, [provider]: setup };
}

export function chooseSubtitleProvider(settings: Settings, provider: LlmProviderId): Partial<Settings> {
    const translateSetups = keepSetup(settings.translateSetups, settings.translateProvider, {
        model: settings.translateModel,
        thinkingLevel: settings.translateThinkingLevel,
        baseUrl: settings.translateBaseUrl
    });
    const { model, thinkingLevel, baseUrl } = translateSetups[provider] ?? EMPTY_SETUP;
    return { translateProvider: provider, translateModel: model, translateThinkingLevel: thinkingLevel, translateBaseUrl: baseUrl, translateSetups };
}

export function chooseMangaProvider(settings: Settings, provider: MangaProviderSetting): Partial<Settings> {
    const current = settings.mangaTranslateProvider;
    const mangaTranslateSetups =
        current === SAME_AS_SUBTITLES
            ? settings.mangaTranslateSetups
            : keepSetup(settings.mangaTranslateSetups, current, {
                  model: settings.mangaTranslateModel,
                  thinkingLevel: settings.mangaTranslateThinkingLevel,
                  baseUrl: settings.mangaTranslateBaseUrl
              });
    const { model, thinkingLevel, baseUrl } = (provider === SAME_AS_SUBTITLES ? undefined : mangaTranslateSetups[provider]) ?? EMPTY_SETUP;
    return { mangaTranslateProvider: provider, mangaTranslateModel: model, mangaTranslateThinkingLevel: thinkingLevel, mangaTranslateBaseUrl: baseUrl, mangaTranslateSetups };
}

export function chooseSpeechProvider(settings: Settings, provider: SpeechProviderId): Partial<Settings> {
    const { transcribeProvider: current, transcribeBaseUrl: address } = settings;
    const transcribeBaseUrls = address.length === 0 ? withoutKey(settings.transcribeBaseUrls, current) : { ...settings.transcribeBaseUrls, [current]: address };
    return { transcribeProvider: provider, transcribeBaseUrl: transcribeBaseUrls[provider] ?? '', transcribeBaseUrls };
}
