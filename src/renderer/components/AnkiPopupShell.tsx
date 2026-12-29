import {
    useEffect,
    useRef,
    useState,
    type CSSProperties,
    type MouseEvent as ReactMouseEvent,
    type PointerEvent as ReactPointerEvent,
    type ReactNode
} from 'react';

export interface AnkiPopupPosition {
    x: number;
    y: number;
}

interface PopupDragOrigin {
    pointerId: number;
    zoom: number;
    startClientX: number;
    startClientY: number;
    startLeft: number;
    startTop: number;
    popupWidth: number;
    popupHeight: number;
    containerWidth: number;
    containerHeight: number;
}

interface AnkiPopupShellProps {
    ariaLabel: string;
    testId: string;
    position?: AnkiPopupPosition | null;
    onPositionChange?: (position: AnkiPopupPosition | null) => void;
    isEscapeDisabled?: () => boolean;
    onClose: () => void;
    header: ReactNode;
    children: ReactNode;
}

type PopupStyleWithVars = CSSProperties & {
    '--anki-controls-reserve'?: string;
};

const INTERACTIVE_HEADER_TARGET = 'button, a, input, textarea, select';

function clampFraction(value: number): number {
    return Math.min(1, Math.max(0, value));
}

function formatFraction(fraction: number): string {
    return String(Number(clampFraction(fraction).toFixed(4)));
}

function currentUiZoom(): number {
    const raw = getComputedStyle(document.documentElement).getPropertyValue('--ui-zoom');
    const parsed = Number.parseFloat(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
}

function controlsReserveOf(containerEl: HTMLElement, zoom: number): number {
    const controls = containerEl.querySelector('.player__controls');
    if (!(controls instanceof HTMLElement)) {
        return 0;
    }
    const height = controls.offsetHeight > 0 ? controls.offsetHeight : controls.getBoundingClientRect().height / zoom;
    return Math.max(0, Math.round(height));
}

function containerBoundsOf(containerEl: HTMLElement, zoom: number): {
    originLeft: number;
    originTop: number;
    width: number;
    usableHeight: number;
    controlsReserve: number;
} {
    const rect = containerEl.getBoundingClientRect();
    const hasClientSize = containerEl.clientWidth > 0 || containerEl.clientHeight > 0;
    const width = hasClientSize ? containerEl.clientWidth : rect.width / zoom;
    const height = hasClientSize ? containerEl.clientHeight : rect.height / zoom;
    const controlsReserve = controlsReserveOf(containerEl, zoom);
    return {
        originLeft: rect.left / zoom + containerEl.clientLeft,
        originTop: rect.top / zoom + containerEl.clientTop,
        width,
        usableHeight: Math.max(0, height - controlsReserve),
        controlsReserve
    };
}

function popupContainerOf(popupEl: HTMLElement | null): HTMLElement | null {
    if (popupEl === null) {
        return null;
    }
    return popupEl.offsetParent instanceof HTMLElement ? popupEl.offsetParent : popupEl.parentElement;
}

function popupPositionStyle(position: AnkiPopupPosition | null, controlsReserve: number | null): PopupStyleWithVars | undefined {
    const reserveVar = controlsReserve === null ? undefined : `${String(controlsReserve)}px`;
    if (position === null) {
        return reserveVar === undefined ? undefined : { '--anki-controls-reserve': reserveVar };
    }
    const clampedX = clampFraction(position.x);
    const clampedY = clampFraction(position.y);
    const leftPercent = `${String(Number((clampedX * 100).toFixed(4)))}%`;
    const topPercent = `${String(Number((clampedY * 100).toFixed(4)))}%`;
    const y = formatFraction(clampedY);
    const reserve = reserveVar ?? 'var(--player-controls-height, 46px)';
    return {
        ...(reserveVar === undefined ? {} : { '--anki-controls-reserve': reserveVar }),
        left: leftPercent,
        top: `calc(${y} * (100% - ${reserve}))`,
        transform: `translate(-${leftPercent}, -${topPercent})`
    };
}

function computeDraggedPopupPosition(origin: PopupDragOrigin, clientX: number, clientY: number): AnkiPopupPosition {
    const maxLeft = Math.max(0, origin.containerWidth - origin.popupWidth);
    const maxTop = Math.max(0, origin.containerHeight - origin.popupHeight);
    const nextLeft = origin.startLeft + (clientX - origin.startClientX) / origin.zoom;
    const nextTop = origin.startTop + (clientY - origin.startClientY) / origin.zoom;
    const clampedLeft = Math.min(maxLeft, Math.max(0, nextLeft));
    const clampedTop = Math.min(maxTop, Math.max(0, nextTop));
    return {
        x: maxLeft > 0 ? clampedLeft / maxLeft : 0,
        y: maxTop > 0 ? clampedTop / maxTop : 0
    };
}

function isInteractiveHeaderTarget(target: EventTarget | null): boolean {
    return target instanceof Element && target.closest(INTERACTIVE_HEADER_TARGET) !== null;
}

function trySetPointerCapture(element: HTMLElement, pointerId: number): void {
    try {
        if (typeof element.setPointerCapture === 'function') {
            element.setPointerCapture(pointerId);
        }
    } catch {
        return undefined;
    }
}

function tryReleasePointerCapture(element: HTMLElement, pointerId: number): void {
    try {
        if (typeof element.releasePointerCapture === 'function' && element.hasPointerCapture?.(pointerId)) {
            element.releasePointerCapture(pointerId);
        }
    } catch {
        return undefined;
    }
}

export function AnkiPopupShell({
    ariaLabel,
    testId,
    position,
    onPositionChange,
    isEscapeDisabled,
    onClose,
    header,
    children
}: AnkiPopupShellProps) {
    const popupRef = useRef<HTMLDivElement | null>(null);
    const dragRef = useRef<PopupDragOrigin | null>(null);
    const dragCleanupRef = useRef<(() => void) | null>(null);
    const dragCancelRef = useRef<(() => void) | null>(null);
    const lastDraggedPositionRef = useRef<AnkiPopupPosition | null>(null);
    const isEscapeDisabledRef = useRef(isEscapeDisabled);
    const [dragging, setDragging] = useState(false);
    const [dragPosition, setDragPosition] = useState<AnkiPopupPosition | null>(null);
    const [localPosition, setLocalPosition] = useState<AnkiPopupPosition | null>(null);
    const [controlsReserve, setControlsReserve] = useState<number | null>(null);
    const isControlledPosition = position !== undefined;
    const isControlledPositionRef = useRef(isControlledPosition);
    const onPositionChangeRef = useRef(onPositionChange);
    const resolvedPosition = isControlledPosition ? position : localPosition;
    const activePosition = dragging && dragPosition !== null ? dragPosition : resolvedPosition;

    useEffect(() => {
        isEscapeDisabledRef.current = isEscapeDisabled;
    }, [isEscapeDisabled]);

    useEffect(() => {
        isControlledPositionRef.current = isControlledPosition;
        onPositionChangeRef.current = onPositionChange;
    }, [isControlledPosition, onPositionChange]);

    useEffect(() => {
        const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        popupRef.current?.focus();
        return () => {
            if (previousFocus !== null && previousFocus.isConnected) {
                previousFocus.focus();
            }
        };
    }, []);

    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent): void => {
            if (event.key !== 'Escape') {
                return;
            }
            if (dragRef.current !== null) {
                event.preventDefault();
                event.stopPropagation();
                dragCancelRef.current?.();
                return;
            }
            if (isEscapeDisabledRef.current?.() === true) {
                return;
            }
            if (document.querySelector('.modal-backdrop, .player__settings, .player__subtitle-overlay[data-dragging="true"]') !== null) {
                return;
            }
            event.stopPropagation();
            onClose();
        };
        window.addEventListener('keydown', onKeyDown, true);
        return () => {
            window.removeEventListener('keydown', onKeyDown, true);
        };
    }, [onClose]);

    useEffect(() => {
        const containerEl = popupContainerOf(popupRef.current);
        let active = true;
        const syncReserve = (event?: Event): void => {
            if (active && containerEl !== null) {
                const zoom = currentUiZoom();
                const origin = dragRef.current;
                if (origin !== null && (event?.type === 'fullscreenchange' || zoom !== origin.zoom)) {
                    dragCancelRef.current?.();
                } else if (origin !== null && event?.type === 'resize') {
                    const bounds = containerBoundsOf(containerEl, zoom);
                    origin.containerWidth = bounds.width;
                    origin.containerHeight = bounds.usableHeight;
                }
                const next = controlsReserveOf(containerEl, zoom);
                setControlsReserve((current) => {
                    return current === next ? current : next;
                });
            }
        };
        if (containerEl !== null) {
            void Promise.resolve().then(() => {
                syncReserve();
            });
        }
        window.addEventListener('resize', syncReserve);
        document.addEventListener('fullscreenchange', syncReserve);
        let observer: ResizeObserver | null = null;
        const controls = containerEl?.querySelector('.player__controls');
        if (typeof ResizeObserver === 'function' && controls instanceof HTMLElement) {
            observer = new ResizeObserver(() => {
                syncReserve();
            });
            observer.observe(controls);
        }
        return () => {
            active = false;
            window.removeEventListener('resize', syncReserve);
            document.removeEventListener('fullscreenchange', syncReserve);
            observer?.disconnect();
            dragCleanupRef.current?.();
        };
    }, []);

    function handleHeaderPointerDown(event: ReactPointerEvent<HTMLDivElement>): void {
        if (event.isPrimary === false || event.button !== 0 || isInteractiveHeaderTarget(event.target)) {
            return;
        }
        const popupEl = popupRef.current;
        const headerEl = event.currentTarget;
        const containerEl = popupContainerOf(popupEl);
        if (popupEl === null || containerEl === null) {
            return;
        }
        event.stopPropagation();
        event.preventDefault();
        dragCleanupRef.current?.();
        dragRef.current = null;
        lastDraggedPositionRef.current = null;
        setDragging(false);
        setDragPosition(null);
        const zoom = currentUiZoom();
        const popupRect = popupEl.getBoundingClientRect();
        const bounds = containerBoundsOf(containerEl, zoom);
        const popupWidth = popupEl.offsetWidth > 0 ? popupEl.offsetWidth : popupRect.width / zoom;
        const popupHeight = popupEl.offsetHeight > 0 ? popupEl.offsetHeight : popupRect.height / zoom;
        setControlsReserve((current) => {
            return current === bounds.controlsReserve ? current : bounds.controlsReserve;
        });
        dragRef.current = {
            pointerId: event.pointerId,
            zoom,
            startClientX: event.clientX,
            startClientY: event.clientY,
            startLeft: popupRect.left / zoom - bounds.originLeft,
            startTop: popupRect.top / zoom - bounds.originTop,
            popupWidth,
            popupHeight,
            containerWidth: bounds.width,
            containerHeight: bounds.usableHeight
        };
        lastDraggedPositionRef.current = null;
        let hasMoved = false;

        trySetPointerCapture(headerEl, event.pointerId);

        const cleanup = (): void => {
            window.removeEventListener('pointermove', onPointerMove);
            window.removeEventListener('pointerup', onPointerUp);
            window.removeEventListener('pointercancel', onPointerCancel);
            window.removeEventListener('blur', onWindowBlur);
            headerEl.removeEventListener('lostpointercapture', onLostPointerCapture);
            tryReleasePointerCapture(headerEl, event.pointerId);
            dragCleanupRef.current = null;
            dragCancelRef.current = null;
        };
        const finishDrag = (commit: boolean): void => {
            const committed = lastDraggedPositionRef.current;
            const didMove = hasMoved;
            cleanup();
            dragRef.current = null;
            lastDraggedPositionRef.current = null;
            if (didMove) {
                setDragPosition(null);
                setDragging(false);
            }
            if (commit && committed !== null) {
                if (!isControlledPositionRef.current) {
                    setLocalPosition(committed);
                }
                onPositionChangeRef.current?.(committed);
            }
        };
        const onPointerMove = (moveEvent: PointerEvent): void => {
            const origin = dragRef.current;
            if (origin === null || moveEvent.pointerId !== origin.pointerId) {
                return;
            }
            const next = computeDraggedPopupPosition(origin, moveEvent.clientX, moveEvent.clientY);
            lastDraggedPositionRef.current = next;
            if (!hasMoved) {
                hasMoved = true;
                setDragging(true);
            }
            setDragPosition(next);
        };
        const onPointerUp = (upEvent: PointerEvent): void => {
            const origin = dragRef.current;
            if (origin === null || upEvent.pointerId !== origin.pointerId) {
                return;
            }
            finishDrag(true);
        };
        const onPointerCancel = (cancelEvent: PointerEvent): void => {
            const origin = dragRef.current;
            if (origin === null || cancelEvent.pointerId !== origin.pointerId) {
                return;
            }
            finishDrag(false);
        };
        const onWindowBlur = (): void => {
            if (dragRef.current !== null) {
                finishDrag(false);
            }
        };
        const onLostPointerCapture = (lostEvent: PointerEvent): void => {
            const origin = dragRef.current;
            if (origin === null || lostEvent.pointerId !== origin.pointerId) {
                return;
            }
            finishDrag(false);
        };
        dragCleanupRef.current = cleanup;
        dragCancelRef.current = () => {
            finishDrag(false);
        };
        window.addEventListener('pointermove', onPointerMove);
        window.addEventListener('pointerup', onPointerUp);
        window.addEventListener('pointercancel', onPointerCancel);
        window.addEventListener('blur', onWindowBlur);
        headerEl.addEventListener('lostpointercapture', onLostPointerCapture);
    }

    function handleHeaderDoubleClick(event: ReactMouseEvent<HTMLDivElement>): void {
        if (isInteractiveHeaderTarget(event.target)) {
            return;
        }
        event.stopPropagation();
        if (!isControlledPositionRef.current) {
            setLocalPosition(null);
        }
        onPositionChangeRef.current?.(null);
    }

    return (
        <div
            ref={popupRef}
            className={`player__anki-popup${activePosition !== null ? ' player__anki-popup--positioned' : ''}${dragging ? ' player__anki-popup--dragging' : ''}`}
            style={popupPositionStyle(activePosition, controlsReserve)}
            role="dialog"
            aria-label={ariaLabel}
            data-testid={testId}
            tabIndex={-1}
            onClick={(event) => {
                event.stopPropagation();
            }}
            onDoubleClick={(event) => {
                event.stopPropagation();
            }}
            onKeyDown={(event) => {
                event.stopPropagation();
            }}
            onKeyUp={(event) => {
                event.stopPropagation();
            }}
        >
            <div
                className="player__anki-head"
                data-testid={`${testId}-header`}
                onPointerDown={handleHeaderPointerDown}
                onDoubleClick={handleHeaderDoubleClick}
            >
                {header}
            </div>
            {children}
        </div>
    );
}
