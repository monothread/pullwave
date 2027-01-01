import { useEffect, useState, type RefObject } from 'react';

export const CONTROLS_IDLE_MS = 3000;

function isScrollbarMouseDown(event: MouseEvent, element: HTMLElement): boolean {
    if (event.target !== element || element.scrollHeight <= element.clientHeight) {
        return false;
    }
    const rect = element.getBoundingClientRect();
    const scale = element.offsetWidth > 0 ? rect.width / element.offsetWidth : 1;
    const scrollbarLeft = rect.left + (element.clientLeft + element.clientWidth) * scale;
    return event.clientX >= scrollbarLeft;
}

function attachIdleTracker(element: HTMLElement, delayMs: number, onIdleChange: (idle: boolean) => void): () => void {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let idle = false;
    let holdingScrollbar = false;
    let lastMoveAt = Date.now();

    const clearTimer = (): void => {
        if (timer !== null) {
            clearTimeout(timer);
            timer = null;
        }
    };

    const schedule = (waitMs: number): void => {
        timer = setTimeout(() => {
            const remaining = delayMs - (Date.now() - lastMoveAt);
            if (remaining > 0) {
                schedule(remaining);
                return;
            }
            timer = null;
            idle = true;
            onIdleChange(true);
        }, waitMs);
    };

    const wake = (): void => {
        lastMoveAt = Date.now();
        if (idle) {
            idle = false;
            onIdleChange(false);
        }
    };

    const onMouseMove = (): void => {
        wake();
        if (!holdingScrollbar && timer === null) {
            schedule(delayMs);
        }
    };

    const onMouseDown = (event: MouseEvent): void => {
        if (!isScrollbarMouseDown(event, element)) {
            return;
        }
        holdingScrollbar = true;
        clearTimer();
        wake();
    };

    const onDragEnd = (): void => {
        if (!holdingScrollbar) {
            return;
        }
        holdingScrollbar = false;
        lastMoveAt = Date.now();
        if (timer === null) {
            schedule(delayMs);
        }
    };

    onIdleChange(false);
    element.addEventListener('mousemove', onMouseMove);
    element.addEventListener('mousedown', onMouseDown);
    window.addEventListener('mouseup', onDragEnd);
    window.addEventListener('blur', onDragEnd);
    schedule(delayMs);
    return () => {
        element.removeEventListener('mousemove', onMouseMove);
        element.removeEventListener('mousedown', onMouseDown);
        window.removeEventListener('mouseup', onDragEnd);
        window.removeEventListener('blur', onDragEnd);
        clearTimer();
    };
}

export function useFullscreenIdle(video: RefObject<HTMLVideoElement | null>): boolean {
    const [hidden, setHidden] = useState(false);

    useEffect(() => {
        const stage = video.current?.parentElement;
        if (!stage) {
            return undefined;
        }
        let stopTracking: (() => void) | null = null;
        const stop = (): void => {
            if (stopTracking !== null) {
                stopTracking();
                stopTracking = null;
            }
        };
        const onFullscreenChange = (): void => {
            stop();
            if (document.fullscreenElement === stage) {
                stopTracking = attachIdleTracker(stage, CONTROLS_IDLE_MS, setHidden);
            } else {
                setHidden(false);
            }
        };
        document.addEventListener('fullscreenchange', onFullscreenChange);
        onFullscreenChange();
        return () => {
            document.removeEventListener('fullscreenchange', onFullscreenChange);
            stop();
        };
    }, [video]);

    return hidden;
}

export function useAreaIdle(area: () => HTMLElement, active: boolean, delayMs: number): boolean {
    const [hidden, setHidden] = useState(false);

    if (!active && hidden) {
        setHidden(false);
    }

    useEffect(() => {
        if (!active) {
            return undefined;
        }
        return attachIdleTracker(area(), delayMs, setHidden);
    }, [area, active, delayMs]);

    return active && hidden;
}
