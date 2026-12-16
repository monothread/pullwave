// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { DEFAULT_SETTINGS } from '@shared/constants';
import { usePreferredSubtitleLanguage } from '@renderer/hooks/usePreferredSubtitleLanguage';
import { useAppStore } from '@renderer/store/appStore';

const initial = useAppStore.getState();

beforeEach(() => {
    useAppStore.setState({ ...initial, settings: DEFAULT_SETTINGS });
});

describe('usePreferredSubtitleLanguage', () => {
    it('gives the language of the anime subtitles, whatever the language of the app', () => {
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, animeSubtitles: 'Portuguese', language: 'en' } });
        const { result } = renderHook(() => {
            return usePreferredSubtitleLanguage();
        });
        expect(result.current).toBe('Portuguese (Brazil)');
    });

    it('gives none when the anime subtitles leave the choice to ani-cli', () => {
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, animeSubtitles: 'default', language: 'pt' } });
        const { result } = renderHook(() => {
            return usePreferredSubtitleLanguage();
        });
        expect(result.current).toBeNull();
    });

    it('follows the settings when the anime subtitles or the language of the app change', () => {
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, animeSubtitles: 'auto', language: 'es' } });
        const { result } = renderHook(() => {
            return usePreferredSubtitleLanguage();
        });
        expect(result.current).toBe('Spanish');
        act(() => {
            useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, animeSubtitles: 'auto', language: 'ja' } });
        });
        expect(result.current).toBe('English');
        act(() => {
            useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, animeSubtitles: 'German', language: 'ja' } });
        });
        expect(result.current).toBe('German');
    });
});
