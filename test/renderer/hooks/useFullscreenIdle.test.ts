// @vitest-environment jsdom
import { createRef, type RefObject } from 'react';
import { act, renderHook } from '@testing-library/react';
import { CONTROLS_IDLE_MS, useAreaIdle, useFullscreenIdle } from '@renderer/hooks/useFullscreenIdle';

interface Harness {
    stage: HTMLDivElement;
    ref: RefObject<HTMLVideoElement | null>;
}

function makeHarness(): Harness {
    const stage = document.createElement('div');
    const video = document.createElement('video');
    stage.appendChild(video);
    document.body.appendChild(stage);
    const ref = createRef<HTMLVideoElement>();
    (ref as { current: HTMLVideoElement | null }).current = video;
    return { stage, ref };
}

function setFullscreenElement(element: Element | null): void {
    Object.defineProperty(document, 'fullscreenElement', { value: element, configurable: true });
    act(() => {
        document.dispatchEvent(new Event('fullscreenchange'));
    });
}

function moveMouse(stage: HTMLElement): void {
    act(() => {
        stage.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
    });
}

function advance(ms: number): void {
    act(() => {
        vi.advanceTimersByTime(ms);
    });
}

beforeEach(() => {
    vi.useFakeTimers();
});

afterEach(() => {
    Object.defineProperty(document, 'fullscreenElement', { value: null, configurable: true });
    document.body.innerHTML = '';
    vi.useRealTimers();
});

describe('useFullscreenIdle', () => {
    it('waits 3 seconds', () => {
        expect(CONTROLS_IDLE_MS).toBe(3000);
    });

    it('keeps the controls visible outside of fullscreen, however long the mouse stands still', () => {
        const { stage, ref } = makeHarness();
        const { result } = renderHook(() => {
            return useFullscreenIdle(ref);
        });
        moveMouse(stage);
        advance(CONTROLS_IDLE_MS * 3);
        expect(result.current).toBe(false);
    });

    it('hides the controls after 3 seconds without mouse movement in fullscreen', () => {
        const { stage, ref } = makeHarness();
        const { result } = renderHook(() => {
            return useFullscreenIdle(ref);
        });
        setFullscreenElement(stage);

        advance(CONTROLS_IDLE_MS - 1);
        expect(result.current).toBe(false);
        advance(1);
        expect(result.current).toBe(true);
    });

    it('shows the controls again when the mouse moves and hides them after another 3 seconds', () => {
        const { stage, ref } = makeHarness();
        const { result } = renderHook(() => {
            return useFullscreenIdle(ref);
        });
        setFullscreenElement(stage);
        advance(CONTROLS_IDLE_MS);
        expect(result.current).toBe(true);

        moveMouse(stage);
        expect(result.current).toBe(false);
        advance(CONTROLS_IDLE_MS - 1);
        expect(result.current).toBe(false);
        advance(1);
        expect(result.current).toBe(true);
    });

    it('restarts the countdown on every mouse movement', () => {
        const { stage, ref } = makeHarness();
        const { result } = renderHook(() => {
            return useFullscreenIdle(ref);
        });
        setFullscreenElement(stage);

        advance(2000);
        moveMouse(stage);
        advance(2000);
        expect(result.current).toBe(false);
        advance(1000);
        expect(result.current).toBe(true);
    });

    it('shows the controls and stops counting when fullscreen ends', () => {
        const { stage, ref } = makeHarness();
        const { result } = renderHook(() => {
            return useFullscreenIdle(ref);
        });
        setFullscreenElement(stage);
        advance(CONTROLS_IDLE_MS);
        expect(result.current).toBe(true);

        setFullscreenElement(null);
        expect(result.current).toBe(false);
        moveMouse(stage);
        advance(CONTROLS_IDLE_MS * 2);
        expect(result.current).toBe(false);
    });

    it('cancels a countdown in progress when fullscreen ends', () => {
        const { stage, ref } = makeHarness();
        const { result } = renderHook(() => {
            return useFullscreenIdle(ref);
        });
        setFullscreenElement(stage);
        advance(1000);
        setFullscreenElement(null);
        advance(CONTROLS_IDLE_MS);
        expect(result.current).toBe(false);
    });

    it('ignores another element in fullscreen', () => {
        const { ref } = makeHarness();
        const other = document.createElement('div');
        document.body.appendChild(other);
        const { result } = renderHook(() => {
            return useFullscreenIdle(ref);
        });
        setFullscreenElement(other);
        advance(CONTROLS_IDLE_MS * 2);
        expect(result.current).toBe(false);
    });

    it('starts the countdown when the page is already in fullscreen with the stage', () => {
        const { stage, ref } = makeHarness();
        Object.defineProperty(document, 'fullscreenElement', { value: stage, configurable: true });
        const { result } = renderHook(() => {
            return useFullscreenIdle(ref);
        });
        expect(result.current).toBe(false);
        advance(CONTROLS_IDLE_MS);
        expect(result.current).toBe(true);
    });

    it('does nothing when the video is gone', () => {
        const { ref } = makeHarness();
        (ref as { current: HTMLVideoElement | null }).current = null;
        const add = vi.spyOn(document, 'addEventListener');
        const { result } = renderHook(() => {
            return useFullscreenIdle(ref);
        });
        expect(result.current).toBe(false);
        expect(add).not.toHaveBeenCalled();
    });

    it('resets the countdown without adding duplicate listeners when fullscreenchange fires again on the same stage', () => {
        const { stage, ref } = makeHarness();
        const addStage = vi.spyOn(stage, 'addEventListener');
        const removeStage = vi.spyOn(stage, 'removeEventListener');
        const { result, unmount } = renderHook(() => {
            return useFullscreenIdle(ref);
        });
        setFullscreenElement(stage);
        advance(2000);
        setFullscreenElement(stage);
        advance(2000);
        expect(result.current).toBe(false);
        advance(1000);
        expect(result.current).toBe(true);
        unmount();
        expect(removeStage.mock.calls).toEqual(addStage.mock.calls);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('stops listening and counting when it is removed', () => {
        const { stage, ref } = makeHarness();
        const removeDocument = vi.spyOn(document, 'removeEventListener');
        const removeStage = vi.spyOn(stage, 'removeEventListener');
        const { unmount } = renderHook(() => {
            return useFullscreenIdle(ref);
        });
        setFullscreenElement(stage);
        removeStage.mockClear();
        unmount();

        expect(removeDocument).toHaveBeenCalledWith('fullscreenchange', expect.any(Function));
        expect(removeStage).toHaveBeenCalledWith('mousemove', expect.any(Function));
        expect(vi.getTimerCount()).toBe(0);
    });
});

describe('useAreaIdle', () => {
    function makeArea(): { area: HTMLDivElement; child: HTMLDivElement; getArea: () => HTMLElement } {
        const area = document.createElement('div');
        const child = document.createElement('div');
        area.appendChild(child);
        document.body.appendChild(area);
        const getArea = (): HTMLElement => {
            return area;
        };
        return { area, child, getArea };
    }

    it('stays visible and attaches no listeners while inactive', () => {
        const { area, getArea } = makeArea();
        const addArea = vi.spyOn(area, 'addEventListener');
        const { result } = renderHook(() => {
            return useAreaIdle(getArea, false, 5000);
        });
        advance(15000);
        expect(result.current).toBe(false);
        expect(addArea).not.toHaveBeenCalled();
    });

    it('hides after the specified delay, shows on mouse movement, and hides again after another full delay', () => {
        const { area, getArea } = makeArea();
        const { result } = renderHook(() => {
            return useAreaIdle(getArea, true, 5000);
        });
        advance(4999);
        expect(result.current).toBe(false);
        advance(1);
        expect(result.current).toBe(true);

        moveMouse(area);
        expect(result.current).toBe(false);
        advance(4999);
        expect(result.current).toBe(false);
        advance(1);
        expect(result.current).toBe(true);
    });

    it('hides after CONTROLS_IDLE_MS when passed explicitly', () => {
        const { getArea } = makeArea();
        const { result } = renderHook(() => {
            return useAreaIdle(getArea, true, CONTROLS_IDLE_MS);
        });
        advance(CONTROLS_IDLE_MS - 1);
        expect(result.current).toBe(false);
        advance(1);
        expect(result.current).toBe(true);
    });

    it('restarts the countdown on mouse movement including bubbled events from nested children', () => {
        const { child, getArea } = makeArea();
        const { result } = renderHook(() => {
            return useAreaIdle(getArea, true, 5000);
        });
        advance(3000);
        moveMouse(child);
        advance(3000);
        expect(result.current).toBe(false);
        advance(2000);
        expect(result.current).toBe(true);
    });

    it('does not recreate timers on every mousemove while already visible', () => {
        const { area, getArea } = makeArea();
        const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
        const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');
        const { result } = renderHook(() => {
            return useAreaIdle(getArea, true, 5000);
        });
        expect(setTimeoutSpy).toHaveBeenCalledTimes(1);

        advance(100);
        moveMouse(area);
        advance(100);
        moveMouse(area);
        advance(100);
        moveMouse(area);
        expect(setTimeoutSpy).toHaveBeenCalledTimes(1);
        expect(clearTimeoutSpy).toHaveBeenCalledTimes(0);

        advance(4999);
        expect(result.current).toBe(false);
        advance(1);
        expect(result.current).toBe(true);
    });

    it('cancels an in-flight countdown when deactivated mid-wait', () => {
        const { area, getArea } = makeArea();
        const removeArea = vi.spyOn(area, 'removeEventListener');
        const { result, rerender } = renderHook(
            ({ active }: { active: boolean }) => {
                return useAreaIdle(getArea, active, 5000);
            },
            { initialProps: { active: true } }
        );
        advance(2000);
        expect(vi.getTimerCount()).toBe(1);

        rerender({ active: false });
        expect(result.current).toBe(false);
        expect(removeArea).toHaveBeenCalledWith('mousemove', expect.any(Function));
        expect(vi.getTimerCount()).toBe(0);
        advance(10000);
        expect(result.current).toBe(false);
    });

    it('shows immediately, removes exact listeners, clears timers when deactivated, and starts fresh when reactivated', () => {
        const { area, getArea } = makeArea();
        const addArea = vi.spyOn(area, 'addEventListener');
        const removeArea = vi.spyOn(area, 'removeEventListener');
        const { result, rerender } = renderHook(
            ({ active }: { active: boolean }) => {
                return useAreaIdle(getArea, active, 5000);
            },
            { initialProps: { active: true } }
        );
        advance(5000);
        expect(result.current).toBe(true);

        rerender({ active: false });
        expect(result.current).toBe(false);
        expect(addArea).toHaveBeenCalledTimes(2);
        expect(removeArea.mock.calls).toEqual(addArea.mock.calls);
        expect(vi.getTimerCount()).toBe(0);
        advance(10000);
        expect(result.current).toBe(false);

        rerender({ active: true });
        expect(result.current).toBe(false);
        advance(4999);
        expect(result.current).toBe(false);
        advance(1);
        expect(result.current).toBe(true);
    });

    it('moves listeners to the new element and resets the countdown when the area getter changes while active', () => {
        const first = makeArea();
        const second = makeArea();
        const addFirst = vi.spyOn(first.area, 'addEventListener');
        const removeFirst = vi.spyOn(first.area, 'removeEventListener');
        const addSecond = vi.spyOn(second.area, 'addEventListener');
        const removeSecond = vi.spyOn(second.area, 'removeEventListener');
        const { result, rerender, unmount } = renderHook(
            ({ getArea }: { getArea: () => HTMLElement }) => {
                return useAreaIdle(getArea, true, 5000);
            },
            { initialProps: { getArea: first.getArea } }
        );
        advance(4000);

        rerender({ getArea: second.getArea });
        expect(removeFirst.mock.calls).toEqual(addFirst.mock.calls);
        expect(addSecond).toHaveBeenCalledTimes(2);

        advance(3000);
        moveMouse(first.area);
        advance(1999);
        expect(result.current).toBe(false);
        advance(1);
        expect(result.current).toBe(true);

        moveMouse(second.area);
        expect(result.current).toBe(false);
        unmount();
        expect(removeSecond.mock.calls).toEqual(addSecond.mock.calls);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('resets the countdown and replaces listeners cleanly when delayMs changes while active', () => {
        const { area, getArea } = makeArea();
        const addArea = vi.spyOn(area, 'addEventListener');
        const removeArea = vi.spyOn(area, 'removeEventListener');
        const { result, rerender, unmount } = renderHook(
            ({ delayMs }: { delayMs: number }) => {
                return useAreaIdle(getArea, true, delayMs);
            },
            { initialProps: { delayMs: 5000 } }
        );
        advance(4000);
        expect(result.current).toBe(false);

        rerender({ delayMs: 2000 });
        expect(result.current).toBe(false);
        expect(addArea).toHaveBeenCalledTimes(4);
        expect(removeArea).toHaveBeenCalledTimes(2);
        advance(1999);
        expect(result.current).toBe(false);
        advance(1);
        expect(result.current).toBe(true);

        rerender({ delayMs: 5000 });
        expect(result.current).toBe(false);
        advance(4999);
        expect(result.current).toBe(false);
        advance(1);
        expect(result.current).toBe(true);

        unmount();
        expect(removeArea.mock.calls).toEqual(addArea.mock.calls);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('keeps visible while dragging the vertical scrollbar and restarts the countdown on mouseup or blur', () => {
        const { area, child, getArea } = makeArea();
        Object.defineProperty(area, 'scrollHeight', { value: 2000, configurable: true });
        Object.defineProperty(area, 'clientHeight', { value: 600, configurable: true });
        Object.defineProperty(area, 'clientWidth', { value: 1000, configurable: true });
        Object.defineProperty(area, 'offsetWidth', { value: 1014, configurable: true });
        Object.defineProperty(area, 'clientLeft', { value: 0, configurable: true });
        vi.spyOn(area, 'getBoundingClientRect').mockReturnValue({
            left: 0,
            top: 0,
            right: 1014,
            bottom: 600,
            width: 1014,
            height: 600,
            x: 0,
            y: 0,
            toJSON: () => {
                return {};
            }
        });
        const { result } = renderHook(() => {
            return useAreaIdle(getArea, true, 5000);
        });

        act(() => {
            area.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 1007 }));
        });
        advance(15000);
        expect(result.current).toBe(false);

        act(() => {
            window.dispatchEvent(new MouseEvent('mouseup'));
        });
        advance(4999);
        expect(result.current).toBe(false);
        advance(1);
        expect(result.current).toBe(true);

        act(() => {
            area.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 1007 }));
        });
        expect(result.current).toBe(false);
        advance(10000);
        expect(result.current).toBe(false);
        act(() => {
            window.dispatchEvent(new Event('blur'));
        });
        advance(4999);
        expect(result.current).toBe(false);
        advance(1);
        expect(result.current).toBe(true);

        moveMouse(child);
        act(() => {
            area.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 500 }));
        });
        advance(5000);
        expect(result.current).toBe(true);
    });

    it('removes the exact registered listeners and clears pending timers on unmount', () => {
        const { area, getArea } = makeArea();
        const addArea = vi.spyOn(area, 'addEventListener');
        const removeArea = vi.spyOn(area, 'removeEventListener');
        const addWindow = vi.spyOn(window, 'addEventListener');
        const removeWindow = vi.spyOn(window, 'removeEventListener');
        const { unmount } = renderHook(() => {
            return useAreaIdle(getArea, true, 5000);
        });
        unmount();

        expect(addArea).toHaveBeenCalledTimes(2);
        expect(removeArea.mock.calls).toEqual(addArea.mock.calls);
        expect(addWindow).toHaveBeenCalledTimes(2);
        expect(removeWindow.mock.calls).toEqual(addWindow.mock.calls);
        expect(vi.getTimerCount()).toBe(0);
    });
});
