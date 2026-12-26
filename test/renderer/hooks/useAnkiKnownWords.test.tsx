// @vitest-environment jsdom
import { StrictMode, type ReactNode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '@shared/constants';
import type { AnkiKnownWordsResponse } from '@shared/anki';
import { useAppStore } from '@renderer/store/appStore';
import { segmentSubtitleTokens } from '@renderer/components/ankiCard';
import { useAnkiKnownWords } from '@renderer/hooks/useAnkiKnownWords';

function installKnownWordsMock(knownWords: ReturnType<typeof vi.fn<() => Promise<AnkiKnownWordsResponse>>>): void {
    Object.defineProperty(window, 'api', {
        configurable: true,
        value: { anki: { knownWords } }
    });
}

function strictWrapper({ children }: { children: ReactNode }) {
    return <StrictMode>{children}</StrictMode>;
}

describe('useAnkiKnownWords', () => {
    it('updates cleanly under React StrictMode and does not re-fetch on transient online flaps', async () => {
        const knownWords = vi.fn<() => Promise<AnkiKnownWordsResponse>>(async () => {
            return { ok: true, deckName: 'Default', fieldName: 'Expression', words: ['猫'] };
        });
        installKnownWordsMock(knownWords);
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, anki: { ...DEFAULT_SETTINGS.anki, enabled: true } } });

        const { result, rerender } = renderHook(
            ({ enabled, online, deckName }) => {
                return useAnkiKnownWords(enabled, online, 'http://127.0.0.1:8765', deckName, 'Expression');
            },
            { initialProps: { enabled: true, online: false, deckName: 'Default' }, wrapper: strictWrapper }
        );
        expect(knownWords).not.toHaveBeenCalled();

        rerender({ enabled: true, online: true, deckName: 'Default' });
        await waitFor(() => {
            expect(result.current.knownMatcher.size).toBe(1);
        });
        const beforeAdd = result.current.knownMatcher;
        const callsAfterLoad = knownWords.mock.calls.length;

        act(() => {
            result.current.addKnownWord('犬');
        });
        expect(result.current.knownMatcher).not.toBe(beforeAdd);
        expect(result.current.knownMatcher.size).toBe(2);
        expect(result.current.knownMatcher.version).toBeGreaterThan(beforeAdd.version);

        rerender({ enabled: true, online: false, deckName: 'Default' });
        rerender({ enabled: true, online: true, deckName: 'Default' });
        await act(async () => {
            await Promise.resolve();
        });
        expect(knownWords).toHaveBeenCalledTimes(callsAfterLoad);

        act(() => {
            useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, anki: { ...DEFAULT_SETTINGS.anki, enabled: false } } });
        });
        rerender({ enabled: false, online: true, deckName: 'Default' });
        expect(result.current.knownMatcher.size).toBe(0);
    });

    it('preserves words added while initial fetch is pending and ignores mismatched deck responses', async () => {
        let resolveFetch: (value: AnkiKnownWordsResponse) => void = () => {
            return undefined;
        };
        const knownWords = vi.fn<() => Promise<AnkiKnownWordsResponse>>(() => {
            return new Promise((resolve) => {
                resolveFetch = resolve;
            });
        });
        installKnownWordsMock(knownWords);
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, anki: { ...DEFAULT_SETTINGS.anki, enabled: true } } });

        const { result } = renderHook(() => {
            return useAnkiKnownWords(true, true, 'http://127.0.0.1:8765', 'Anime', 'Word');
        });

        act(() => {
            result.current.addKnownWord('<ruby>犬<rt>いぬ</rt></ruby>');
        });
        expect(result.current.knownMatcher.size).toBe(1);

        await act(async () => {
            resolveFetch({ ok: true, deckName: 'Anime', fieldName: 'Word', words: ['猫'] });
            await Promise.resolve();
        });
        expect(result.current.knownMatcher.size).toBe(2);
        const tokens = segmentSubtitleTokens('犬と猫');
        const flags = result.current.knownMatcher.matchTokens('犬と猫', tokens);
        expect(flags[0]).toBe(true);
        expect(flags[2]).toBe(true);

        const mismatch = vi.fn<() => Promise<AnkiKnownWordsResponse>>(async () => {
            return { ok: true, deckName: 'OldDeck', fieldName: 'Word', words: ['鳥'] };
        });
        installKnownWordsMock(mismatch);
        const second = renderHook(() => {
            return useAnkiKnownWords(true, true, 'http://127.0.0.1:8765', 'NewDeck', 'Word');
        });
        await act(async () => {
            await Promise.resolve();
        });
        expect(second.result.current.knownMatcher.size).toBe(0);
    });
});
