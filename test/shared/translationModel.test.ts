import { DEFAULT_SETTINGS } from '@shared/constants';
import { LLM_PROVIDER_IDS } from '@shared/llm';
import { mangaModelOf, subtitleModelOf } from '@shared/translationModel';
import type { Settings } from '@shared/types';

const SETTINGS: Settings = {
    ...DEFAULT_SETTINGS,
    translateProvider: 'anthropic',
    translateModel: 'for-anime',
    translateBaseUrl: 'https://anime.example',
    translateThinkingLevel: 'high',
    mangaTranslateModel: 'for-manga',
    mangaTranslateBaseUrl: 'https://manga.example',
    mangaTranslateThinkingLevel: 'low'
};

describe('the model of the subtitles', () => {
    it('is the one of the anime settings', () => {
        expect(subtitleModelOf(SETTINGS)).toEqual({ provider: 'anthropic', model: 'for-anime', baseUrl: 'https://anime.example', thinkingLevel: 'high', tokenSlot: 'anthropic' });
    });
});

describe('the model of the manga', () => {
    it('is the one of the subtitles until another is chosen, whatever else is written', () => {
        expect(DEFAULT_SETTINGS.mangaTranslateProvider).toBe('subtitles');
        expect(mangaModelOf(SETTINGS)).toEqual(subtitleModelOf(SETTINGS));
    });

    it('is its own, with the token the provider already has, once a provider is chosen', () => {
        LLM_PROVIDER_IDS.filter((provider) => {
            return provider !== 'custom';
        }).forEach((provider) => {
            expect(mangaModelOf({ ...SETTINGS, mangaTranslateProvider: provider })).toEqual({ provider, model: 'for-manga', baseUrl: 'https://manga.example', thinkingLevel: 'low', tokenSlot: provider });
        });
    });

    it('has a token apart for an address of the user, so the token of one service never goes to another', () => {
        expect(mangaModelOf({ ...SETTINGS, mangaTranslateProvider: 'custom' }).tokenSlot).toBe('manga-custom');
        expect(subtitleModelOf({ ...SETTINGS, translateProvider: 'custom' }).tokenSlot).toBe('custom');
    });
});
