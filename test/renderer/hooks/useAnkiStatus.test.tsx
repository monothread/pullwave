// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnkiStatusResponse } from '@shared/anki';
import { useAnkiStatus } from '@renderer/hooks/useAnkiStatus';

function installStatusMock(status: ReturnType<typeof vi.fn<() => Promise<AnkiStatusResponse>>>): void {
    Object.defineProperty(window, 'api', {
        configurable: true,
        value: { anki: { status } }
    });
}

describe('useAnkiStatus', () => {
    beforeEach(() => {
        Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('returns a stable disabled result without polling when disabled and switches to checking when enabled', async () => {
        let resolveStatus: (value: AnkiStatusResponse) => void = () => {
            return undefined;
        };
        const status = vi.fn<() => Promise<AnkiStatusResponse>>(() => {
            return new Promise((resolve) => {
                resolveStatus = resolve;
            });
        });
        installStatusMock(status);

        const { result, rerender } = renderHook(
            ({ enabled, url, model }) => {
                return useAnkiStatus(enabled, url, model);
            },
            { initialProps: { enabled: false, url: 'http://127.0.0.1:8765', model: 'AnkiMining' } }
        );
        const firstDisabled = result.current;
        rerender({ enabled: false, url: 'http://127.0.0.1:8765', model: 'AnkiMining' });
        expect(result.current).toBe(firstDisabled);
        expect(result.current.state).toBe('disabled');
        expect(status).not.toHaveBeenCalled();

        rerender({ enabled: true, url: 'http://127.0.0.1:8765', model: 'AnkiMining' });
        expect(result.current.state).toBe('checking');
        expect(status).toHaveBeenCalledTimes(1);

        await act(async () => {
            resolveStatus({ ok: true, version: 6, decks: ['Default'], models: ['AnkiMining'], hasDefaultModel: true });
            await Promise.resolve();
        });
        expect(result.current).toMatchObject({ state: 'online', version: 6, decks: ['Default'], models: ['AnkiMining'] });
    });

    it('resets to checking on URL change and handles rejections as offline', async () => {
        const status = vi
            .fn<() => Promise<AnkiStatusResponse>>()
            .mockResolvedValueOnce({ ok: true, version: 6, decks: ['Default'], models: ['AnkiMining'], hasDefaultModel: true })
            .mockRejectedValueOnce(new Error('boom'));
        installStatusMock(status);

        const { result, rerender } = renderHook(
            ({ url }) => {
                return useAnkiStatus(true, url, 'AnkiMining');
            },
            { initialProps: { url: 'http://127.0.0.1:8765' } }
        );

        await waitFor(() => {
            expect(result.current.state).toBe('online');
        });

        rerender({ url: 'http://127.0.0.1:8766' });
        expect(result.current.state).toBe('checking');
        await waitFor(() => {
            expect(result.current.state).toBe('offline');
        });
    });

    it('debounces initial checks and pauses polling while the document is hidden', async () => {
        vi.useFakeTimers();
        const status = vi.fn<() => Promise<AnkiStatusResponse>>(async () => {
            return { ok: true, version: 6, decks: ['Default'], models: ['AnkiMining'], hasDefaultModel: true };
        });
        installStatusMock(status);

        const { rerender, unmount } = renderHook(
            ({ url }) => {
                return useAnkiStatus(true, url, 'AnkiMining', 400);
            },
            { initialProps: { url: 'http://127.0.0.1:876' } }
        );

        expect(status).not.toHaveBeenCalled();
        rerender({ url: 'http://127.0.0.1:8765' });
        await act(async () => {
            vi.advanceTimersByTime(399);
        });
        expect(status).not.toHaveBeenCalled();

        await act(async () => {
            vi.advanceTimersByTime(1);
            await Promise.resolve();
        });
        expect(status).toHaveBeenCalledTimes(1);
        expect(status).toHaveBeenLastCalledWith('http://127.0.0.1:8765', 'AnkiMining');

        Object.defineProperty(document, 'hidden', { configurable: true, value: true });
        await act(async () => {
            vi.advanceTimersByTime(15_000);
            await Promise.resolve();
        });
        expect(status).toHaveBeenCalledTimes(1);

        Object.defineProperty(document, 'hidden', { configurable: true, value: false });
        await act(async () => {
            document.dispatchEvent(new Event('visibilitychange'));
            await Promise.resolve();
        });
        expect(status).toHaveBeenCalledTimes(2);

        unmount();
        await act(async () => {
            vi.advanceTimersByTime(30_000);
        });
        expect(status).toHaveBeenCalledTimes(2);
    });

    it('skips overlapping poll calls while a previous request is still in flight', async () => {
        vi.useFakeTimers();
        let resolveFirst: (value: AnkiStatusResponse) => void = () => {
            return undefined;
        };
        const status = vi.fn<() => Promise<AnkiStatusResponse>>(() => {
            return new Promise((resolve) => {
                resolveFirst = resolve;
            });
        });
        installStatusMock(status);

        renderHook(() => {
            return useAnkiStatus(true, 'http://127.0.0.1:8765', 'AnkiMining');
        });
        expect(status).toHaveBeenCalledTimes(1);

        await act(async () => {
            vi.advanceTimersByTime(15_000);
        });
        expect(status).toHaveBeenCalledTimes(1);

        await act(async () => {
            resolveFirst({ ok: true, version: 6, decks: ['Default'], models: ['AnkiMining'], hasDefaultModel: true });
            await Promise.resolve();
        });

        await act(async () => {
            vi.advanceTimersByTime(15_000);
            await Promise.resolve();
        });
        expect(status).toHaveBeenCalledTimes(2);
    });
});
