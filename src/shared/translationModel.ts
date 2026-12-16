import { mangaTokenSlot, type LlmTokenSlot, type ThinkingLevel, type TranslationSetup } from './llm';
import { SAME_AS_SUBTITLES } from './mangaTranslation';
import type { Settings } from './types';

export interface TranslationModel extends TranslationSetup {
    thinkingLevel: ThinkingLevel;
    tokenSlot: LlmTokenSlot;
}

export function subtitleModelOf(settings: Settings): TranslationModel {
    return {
        provider: settings.translateProvider,
        model: settings.translateModel,
        baseUrl: settings.translateBaseUrl,
        thinkingLevel: settings.translateThinkingLevel,
        tokenSlot: settings.translateProvider
    };
}

export function mangaModelOf(settings: Settings): TranslationModel {
    const provider = settings.mangaTranslateProvider;
    if (provider === SAME_AS_SUBTITLES) {
        return subtitleModelOf(settings);
    }
    return {
        provider,
        model: settings.mangaTranslateModel,
        baseUrl: settings.mangaTranslateBaseUrl,
        thinkingLevel: settings.mangaTranslateThinkingLevel,
        tokenSlot: mangaTokenSlot(provider)
    };
}
