import { type RefObject, useLayoutEffect } from 'react';
import { chapterStartScrollTop, restingBarBottom } from '../components/chapterZones';

const JUMP_EAGER_RADIUS = 2;
export const JUMP_ANCHOR_KEEP_MS = 2000;
export const JUMP_ANCHOR_MAX_MS = 8000;
const BAR_CLEARANCE_PX = 8;
const RELEASE_EVENTS = ['wheel', 'touchstart', 'mousedown', 'keydown'] as const;
const PICKER_SELECTOR = '.reader__page-picker, .reader__page';

export interface JumpAnchor {
    page: number;
    seq: number;
}

export function isInJumpWindow(index: number, anchorPage: number | null): boolean {
    if (anchorPage === null) {
        return false;
    }
    return index >= anchorPage - JUMP_EAGER_RADIUS && index <= anchorPage + JUMP_EAGER_RADIUS;
}

export function alignPageToBar(scroller: HTMLElement, bar: HTMLElement | null, container: HTMLElement, target: number): void {
    const element = container.querySelector<HTMLElement>(`[data-page="${String(target)}"]`);
    if (element === null) {
        return;
    }
    const wanted = restingBarBottom(scroller.getBoundingClientRect().top, bar?.getBoundingClientRect() ?? null) + BAR_CLEARANCE_PX;
    scroller.scrollTop = chapterStartScrollTop(scroller.scrollTop, element.getBoundingClientRect().top, wanted);
}

interface UseJumpAnchorOptions {
    anchor: JumpAnchor | null;
    area: () => HTMLElement;
    bar: () => HTMLElement | null;
    container: RefObject<HTMLElement | null>;
    enabled: boolean;
    anchoringRef: RefObject<boolean>;
    onRelease: () => void;
}

export function useJumpAnchor({ anchor, area, bar, container, enabled, anchoringRef, onRelease }: UseJumpAnchorOptions): void {
    useLayoutEffect(() => {
        const scrollEl = container.current;
        if (!enabled || anchor === null || scrollEl === null) {
            anchoringRef.current = false;
            return undefined;
        }
        const scroller = area();
        anchoringRef.current = true;
        const align = (): void => {
            alignPageToBar(scroller, bar(), scrollEl, anchor.page);
        };
        let idleTimer: number | null = null;
        let maxTimer: number | null = null;
        let active = true;
        const release = (): void => {
            if (!active) {
                return;
            }
            active = false;
            anchoringRef.current = false;
            if (idleTimer !== null) {
                window.clearTimeout(idleTimer);
                idleTimer = null;
            }
            if (maxTimer !== null) {
                window.clearTimeout(maxTimer);
                maxTimer = null;
            }
            onRelease();
        };
        const resetIdleTimer = (): void => {
            if (idleTimer !== null) {
                window.clearTimeout(idleTimer);
            }
            idleTimer = window.setTimeout(release, JUMP_ANCHOR_KEEP_MS);
        };
        align();
        resetIdleTimer();
        maxTimer = window.setTimeout(release, JUMP_ANCHOR_MAX_MS);
        let observer: ResizeObserver | null = null;
        if (typeof ResizeObserver !== 'undefined') {
            observer = new ResizeObserver(() => {
                if (!active) {
                    return;
                }
                align();
                resetIdleTimer();
            });
            observer.observe(scrollEl);
        }
        const onInteraction = (event: Event): void => {
            if ((event.type === 'mousedown' || event.type === 'keydown') && event.target instanceof Element && event.target.closest(PICKER_SELECTOR) !== null) {
                return;
            }
            release();
        };
        RELEASE_EVENTS.forEach((name) => {
            window.addEventListener(name, onInteraction, { passive: true });
        });
        return () => {
            active = false;
            anchoringRef.current = false;
            observer?.disconnect();
            if (idleTimer !== null) {
                window.clearTimeout(idleTimer);
            }
            if (maxTimer !== null) {
                window.clearTimeout(maxTimer);
            }
            RELEASE_EVENTS.forEach((name) => {
                window.removeEventListener(name, onInteraction);
            });
        };
    }, [anchor, area, bar, container, enabled, anchoringRef, onRelease]);
}
