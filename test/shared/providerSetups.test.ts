import { DEFAULT_SETTINGS } from '@shared/constants';
import { LLM_PROVIDER_IDS, LLM_PROVIDERS } from '@shared/llm';
import { chooseMangaProvider, chooseSpeechProvider, chooseSubtitleProvider } from '@shared/providerSetups';
import { mangaModelOf, subtitleModelOf } from '@shared/translationModel';
import type { Settings } from '@shared/types';

const SERVICE = 'https://service.example/v1';

const SUBTITLES: Settings = { ...DEFAULT_SETTINGS, translateProvider: 'custom', translateModel: 'their-model', translateThinkingLevel: 'high', translateBaseUrl: SERVICE };
const MANGA: Settings = { ...DEFAULT_SETTINGS, mangaTranslateProvider: 'custom', mangaTranslateModel: 'their-model', mangaTranslateThinkingLevel: 'high', mangaTranslateBaseUrl: SERVICE };

describe('chooseSubtitleProvider', () => {
    const choose = (settings: Settings, provider: Settings['translateProvider']): Settings => {
        return { ...settings, ...chooseSubtitleProvider(settings, provider) };
    };

    it('starts empty on a provider that was never set up, and keeps what the other had', () => {
        expect(chooseSubtitleProvider(SUBTITLES, 'openai')).toEqual({
            translateProvider: 'openai',
            translateModel: '',
            translateThinkingLevel: 'default',
            translateBaseUrl: '',
            translateSetups: { custom: { model: 'their-model', thinkingLevel: 'high', baseUrl: SERVICE } }
        });
    });

    it('gives each provider back its own model, level and address', () => {
        const openai = { ...choose(SUBTITLES, 'openai'), translateModel: 'gpt-x', translateThinkingLevel: 'low' as const };
        const back = choose(openai, 'custom');
        expect(subtitleModelOf(back)).toEqual(subtitleModelOf(SUBTITLES));
        expect(subtitleModelOf(choose(back, 'openai'))).toEqual({ provider: 'openai', model: 'gpt-x', thinkingLevel: 'low', baseUrl: '', tokenSlot: 'openai' });
    });

    it('never sends the token of a provider to the address that was set for another', () => {
        LLM_PROVIDER_IDS.filter((provider) => {
            return provider !== 'custom';
        }).forEach((provider) => {
            const model = subtitleModelOf(choose(SUBTITLES, provider));
            expect({ slot: model.tokenSlot, address: model.baseUrl || LLM_PROVIDERS[provider].defaultBaseUrl }).toEqual({ slot: provider, address: LLM_PROVIDERS[provider].defaultBaseUrl });
        });
    });

    it('changes nothing when the same provider is chosen, and forgets one that was cleared', () => {
        expect(subtitleModelOf(choose(SUBTITLES, 'custom'))).toEqual(subtitleModelOf(SUBTITLES));
        const cleared = { ...choose(choose(SUBTITLES, 'openai'), 'custom'), translateModel: '', translateThinkingLevel: 'default' as const, translateBaseUrl: '' };
        expect(choose(cleared, 'openai').translateSetups).toEqual({});
    });
});

describe('chooseMangaProvider', () => {
    const choose = (settings: Settings, provider: Settings['mangaTranslateProvider']): Settings => {
        return { ...settings, ...chooseMangaProvider(settings, provider) };
    };

    it('keeps each provider apart, also through the model of the subtitles', () => {
        const same = choose(MANGA, 'subtitles');
        expect(same).toMatchObject({ mangaTranslateProvider: 'subtitles', mangaTranslateModel: '', mangaTranslateBaseUrl: '' });
        const openai = { ...choose(same, 'openai'), mangaTranslateModel: 'gpt-x' };
        expect(mangaModelOf(openai)).toEqual({ provider: 'openai', model: 'gpt-x', thinkingLevel: 'default', baseUrl: '', tokenSlot: 'openai' });
        expect(mangaModelOf(choose(openai, 'custom'))).toEqual(mangaModelOf(MANGA));
    });

    it('never sends the token of a provider to the address that was set for another', () => {
        expect(mangaModelOf(choose(MANGA, 'openai'))).toMatchObject({ tokenSlot: 'openai', baseUrl: '' });
    });

    it('does not touch what the anime has', () => {
        expect(Object.keys(chooseMangaProvider({ ...MANGA, ...SUBTITLES }, 'openai')).sort()).toEqual(['mangaTranslateBaseUrl', 'mangaTranslateModel', 'mangaTranslateProvider', 'mangaTranslateSetups', 'mangaTranslateThinkingLevel']);
    });
});

describe('chooseSpeechProvider', () => {
    it('gives each service back its own address', () => {
        const custom: Settings = { ...DEFAULT_SETTINGS, transcribeProvider: 'custom', transcribeBaseUrl: SERVICE };
        const openai = chooseSpeechProvider(custom, 'openai');
        expect(openai).toEqual({ transcribeProvider: 'openai', transcribeBaseUrl: '', transcribeBaseUrls: { custom: SERVICE } });
        expect(chooseSpeechProvider({ ...custom, ...openai }, 'custom')).toEqual({ transcribeProvider: 'custom', transcribeBaseUrl: SERVICE, transcribeBaseUrls: { custom: SERVICE } });
    });

    it('forgets an address that was cleared', () => {
        expect(chooseSpeechProvider({ ...DEFAULT_SETTINGS, transcribeProvider: 'custom', transcribeBaseUrls: { custom: SERVICE } }, 'openai')).toEqual({ transcribeProvider: 'openai', transcribeBaseUrl: '', transcribeBaseUrls: {} });
    });
});
