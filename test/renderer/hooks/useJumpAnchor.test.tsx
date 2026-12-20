// @vitest-environment jsdom
import { useRef } from 'react';
import { act, render } from '@testing-library/react';
import {
    alignPageToBar,
    isInJumpWindow,
    JUMP_ANCHOR_KEEP_MS,
    JUMP_ANCHOR_MAX_MS,
    type JumpAnchor,
    useJumpAnchor
} from '@renderer/hooks/useJumpAnchor';

class FakeResizeObserver implements ResizeObserver {
    static instances: FakeResizeObserver[] = [];
    callback: ResizeObserverCallback;
    target: Element | null = null;
    disconnected = false;

    constructor(callback: ResizeObserverCallback) {
        this.callback = callback;
        FakeResizeObserver.instances.push(this);
    }

    observe(target: Element): void {
        this.target = target;
    }

    disconnect(): void {
        this.disconnected = true;
    }

    unobserve(): void {
        return undefined;
    }

    trigger(): void {
        this.callback([], this);
    }
}

function makeLayout(scrollerTop: number, barBottom: number, pageTop: number) {
    const scroller = document.createElement('div');
    scroller.scrollTop = 100;
    vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue({ top: scrollerTop, bottom: scrollerTop + 800, left: 0, right: 800, width: 800, height: 800, x: 0, y: scrollerTop, toJSON: () => { return {}; } });

    const bar = document.createElement('header');
    vi.spyOn(bar, 'getBoundingClientRect').mockReturnValue({ top: scrollerTop, bottom: barBottom, left: 0, right: 800, width: 800, height: barBottom - scrollerTop, x: 0, y: scrollerTop, toJSON: () => { return {}; } });

    const container = document.createElement('div');
    const page = document.createElement('div');
    page.dataset['page'] = '24';
    let currentPageTop = pageTop;
    vi.spyOn(page, 'getBoundingClientRect').mockImplementation(() => {
        return { top: currentPageTop, bottom: currentPageTop + 500, left: 0, right: 800, width: 800, height: 500, x: 0, y: currentPageTop, toJSON: () => { return {}; } };
    });
    container.append(page);

    return {
        scroller,
        bar,
        container,
        setPageTop: (next: number): void => {
            currentPageTop = next;
        }
    };
}

describe('isInJumpWindow', () => {
    it('returns false when there is no active anchor', () => {
        expect(isInJumpWindow(0, null)).toBe(false);
        expect(isInJumpWindow(24, null)).toBe(false);
    });

    it('includes two pages before and after the target page only', () => {
        expect(isInJumpWindow(21, 24)).toBe(false);
        expect(isInJumpWindow(22, 24)).toBe(true);
        expect(isInJumpWindow(23, 24)).toBe(true);
        expect(isInJumpWindow(24, 24)).toBe(true);
        expect(isInJumpWindow(25, 24)).toBe(true);
        expect(isInJumpWindow(26, 24)).toBe(true);
        expect(isInJumpWindow(27, 24)).toBe(false);
    });
});

describe('alignPageToBar', () => {
    it('scrolls so the target page sits below the resting bar plus clearance', () => {
        const { scroller, bar, container } = makeLayout(20, 80, 420);
        alignPageToBar(scroller, bar, container, 24);
        expect(scroller.scrollTop).toBe(432);
    });

    it('aligns to the scroller top plus clearance when the bar is absent', () => {
        const { scroller, container } = makeLayout(20, 80, 420);
        alignPageToBar(scroller, null, container, 24);
        expect(scroller.scrollTop).toBe(492);
    });

    it('leaves scrollTop unchanged when the target page is missing', () => {
        const { scroller, bar, container } = makeLayout(0, 60, 400);
        alignPageToBar(scroller, bar, container, 99);
        expect(scroller.scrollTop).toBe(100);
    });
});

describe('useJumpAnchor', () => {
    beforeEach(() => {
        FakeResizeObserver.instances = [];
        vi.useFakeTimers();
        vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    function mountHook(options: {
        anchor: JumpAnchor | null;
        enabled?: boolean;
        onRelease: () => void;
        layout: ReturnType<typeof makeLayout>;
        containerValue?: HTMLElement | null;
    }) {
        const anchoringRef = { current: false };
        function Host(props: { anchor: JumpAnchor | null; enabled: boolean }) {
            const containerRef = useRef<HTMLElement | null>(options.containerValue === undefined ? options.layout.container : options.containerValue);
            useJumpAnchor({
                anchor: props.anchor,
                area: () => {
                    return options.layout.scroller;
                },
                bar: () => {
                    return options.layout.bar;
                },
                container: containerRef,
                enabled: props.enabled,
                anchoringRef,
                onRelease: options.onRelease
            });
            return null;
        }
        const view = render(<Host anchor={options.anchor} enabled={options.enabled ?? true} />);
        return {
            ...view,
            anchoringRef,
            updateProps: (anchor: JumpAnchor | null, enabled = true): void => {
                view.rerender(<Host anchor={anchor} enabled={enabled} />);
            }
        };
    }

    it('aligns immediately, resets idle timeout on ResizeObserver, and releases after idle timeout', () => {
        const layout = makeLayout(0, 60, 400);
        const onRelease = vi.fn();
        const { anchoringRef } = mountHook({ anchor: { page: 24, seq: 1 }, onRelease, layout });

        expect(anchoringRef.current).toBe(true);
        expect(layout.scroller.scrollTop).toBe(432);
        const observer = FakeResizeObserver.instances[0];
        expect(observer).toBeDefined();
        expect(observer?.target).toBe(layout.container);

        act(() => {
            vi.advanceTimersByTime(JUMP_ANCHOR_KEEP_MS - 100);
            layout.setPageTop(600);
            observer?.trigger();
            vi.advanceTimersByTime(200);
        });
        expect(onRelease).not.toHaveBeenCalled();
        expect(layout.scroller.scrollTop).toBe(964);

        act(() => {
            vi.advanceTimersByTime(JUMP_ANCHOR_KEEP_MS - 200);
        });
        expect(onRelease).toHaveBeenCalledTimes(1);
        expect(anchoringRef.current).toBe(false);

        act(() => {
            observer?.trigger();
        });
        expect(layout.scroller.scrollTop).toBe(964);
    });

    it('stops anchoring at the max timeout even when the container keeps resizing', () => {
        const layout = makeLayout(0, 60, 400);
        const onRelease = vi.fn();
        const { anchoringRef } = mountHook({ anchor: { page: 24, seq: 1 }, onRelease, layout });

        const observer = FakeResizeObserver.instances[0];
        for (let elapsed = 0; elapsed < JUMP_ANCHOR_MAX_MS; elapsed += 1000) {
            act(() => {
                vi.advanceTimersByTime(1000);
                observer?.trigger();
            });
        }
        expect(onRelease).toHaveBeenCalledTimes(1);
        expect(anchoringRef.current).toBe(false);
    });

    it.each(['wheel', 'touchstart', 'mousedown', 'keydown'] as const)('releases once on %s and ignores subsequent events', (eventName) => {
        const layout = makeLayout(0, 60, 400);
        const onRelease = vi.fn();
        const { anchoringRef } = mountHook({ anchor: { page: 24, seq: 1 }, onRelease, layout });

        act(() => {
            window.dispatchEvent(new Event(eventName));
            window.dispatchEvent(new Event('keydown'));
            vi.advanceTimersByTime(JUMP_ANCHOR_MAX_MS);
        });
        expect(onRelease).toHaveBeenCalledTimes(1);
        expect(anchoringRef.current).toBe(false);
    });

    it('ignores mousedown and keydown inside the page picker and its trigger', () => {
        const layout = makeLayout(0, 60, 400);
        const onRelease = vi.fn();
        const picker = document.createElement('div');
        picker.className = 'reader__page-picker';
        const pickerButton = document.createElement('button');
        picker.append(pickerButton);
        const trigger = document.createElement('button');
        trigger.className = 'reader__page';
        document.body.append(picker, trigger);
        try {
            const { anchoringRef } = mountHook({ anchor: { page: 24, seq: 1 }, onRelease, layout });
            act(() => {
                pickerButton.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
                pickerButton.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
                trigger.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
            });
            expect(onRelease).not.toHaveBeenCalled();
            expect(anchoringRef.current).toBe(true);

            act(() => {
                window.dispatchEvent(new Event('wheel'));
            });
            expect(onRelease).toHaveBeenCalledTimes(1);
            expect(anchoringRef.current).toBe(false);
        } finally {
            picker.remove();
            trigger.remove();
        }
    });

    it('replaces an active anchor cleanly and resets when disabled or missing container', () => {
        const layout = makeLayout(0, 60, 400);
        const onRelease = vi.fn();
        const mounted = mountHook({ anchor: { page: 24, seq: 1 }, onRelease, layout });
        const firstObserver = FakeResizeObserver.instances[0];

        mounted.updateProps({ page: 24, seq: 2 }, true);
        expect(firstObserver?.disconnected).toBe(true);
        expect(FakeResizeObserver.instances).toHaveLength(2);
        expect(mounted.anchoringRef.current).toBe(true);

        mounted.updateProps({ page: 24, seq: 2 }, false);
        expect(FakeResizeObserver.instances[1]?.disconnected).toBe(true);
        expect(mounted.anchoringRef.current).toBe(false);

        const noContainer = mountHook({ anchor: { page: 24, seq: 3 }, onRelease, layout, containerValue: null });
        expect(noContainer.anchoringRef.current).toBe(false);
        expect(FakeResizeObserver.instances).toHaveLength(2);
    });

    it('cleans up observers, timers, and listeners on unmount', () => {
        const layout = makeLayout(0, 60, 400);
        const onRelease = vi.fn();
        const { unmount, anchoringRef } = mountHook({ anchor: { page: 24, seq: 1 }, onRelease, layout });

        unmount();
        expect(anchoringRef.current).toBe(false);
        expect(FakeResizeObserver.instances[0]?.disconnected).toBe(true);
        act(() => {
            window.dispatchEvent(new Event('wheel'));
            vi.advanceTimersByTime(JUMP_ANCHOR_MAX_MS);
        });
        expect(onRelease).not.toHaveBeenCalled();
    });

    it('still aligns and releases cleanly when ResizeObserver is unavailable', () => {
        vi.stubGlobal('ResizeObserver', undefined);
        const layout = makeLayout(0, 60, 400);
        const onRelease = vi.fn();
        const { anchoringRef } = mountHook({ anchor: { page: 24, seq: 1 }, onRelease, layout });

        expect(anchoringRef.current).toBe(true);
        expect(layout.scroller.scrollTop).toBe(432);
        act(() => {
            vi.advanceTimersByTime(JUMP_ANCHOR_KEEP_MS);
        });
        expect(onRelease).toHaveBeenCalledTimes(1);
        expect(anchoringRef.current).toBe(false);
    });
});
