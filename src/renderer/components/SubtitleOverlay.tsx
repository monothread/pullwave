import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent, type RefObject } from 'react';
import { buildSelectionForRange, segmentSubtitleTokens, stripVttTags, type ActiveSubtitleSelection } from './ankiCard';
import { EMPTY_KNOWN_MATCHER, type KnownWordMatcher, type MatchedTokenSpan } from './ankiKnown';

interface CueLine {
    text: string;
    startTime: number;
    endTime: number;
    isTop: boolean;
}

interface ParsedRow {
    offset: number;
    text: string;
    tokens: ReturnType<typeof segmentSubtitleTokens>;
}

interface ParsedCueLine extends CueLine {
    rows: ParsedRow[];
}

interface DragState {
    lineIndex: number;
    line: CueLine;
    anchorStart: number;
    anchorEnd: number;
    currentStart: number;
    currentEnd: number;
}

interface SubtitleOverlayProps {
    video: RefObject<HTMLVideoElement | null>;
    selectedSubtitle: string | null;
    activeHighlight: [number, number] | null;
    activeSentence: string | null;
    knownMatcher?: KnownWordMatcher;
    onSelect: (selection: ActiveSubtitleSelection) => void;
}

const MIDDLE_PERCENT = 50;

function isCueAtTop(cue: VTTCue): boolean {
    if (cue.line === 'auto') {
        return false;
    }
    return cue.snapToLines ? cue.line >= 0 : cue.line < MIDDLE_PERCENT;
}

function readActiveCueLines(video: HTMLVideoElement, selectedSubtitle: string | null): CueLine[] {
    if (selectedSubtitle === null) {
        return [];
    }
    const track = Array.from(video.textTracks).find((candidate) => {
        return candidate.id === selectedSubtitle;
    });
    if (!track?.activeCues) {
        return [];
    }
    const lines: CueLine[] = [];
    for (const cue of Array.from(track.activeCues)) {
        const vtt = cue as VTTCue;
        const text = stripVttTags(vtt.text ?? '');
        if (text.length === 0) {
            continue;
        }
        lines.push({
            text,
            startTime: vtt.startTime,
            endTime: vtt.endTime,
            isTop: isCueAtTop(vtt)
        });
    }
    return lines;
}

function sameCueLines(left: readonly CueLine[], right: readonly CueLine[]): boolean {
    if (left.length !== right.length) {
        return false;
    }
    for (let index = 0; index < left.length; index += 1) {
        const a = left[index] as CueLine;
        const b = right[index] as CueLine;
        if (a.text !== b.text || a.startTime !== b.startTime || a.endTime !== b.endTime || a.isTop !== b.isTop) {
            return false;
        }
    }
    return true;
}

function stopMouse(event: MouseEvent<HTMLElement>): void {
    event.stopPropagation();
}

function copySelectedText(text: string): void {
    if (text.length === 0) {
        return;
    }
    if (typeof navigator === 'undefined' || typeof navigator.clipboard?.writeText !== 'function') {
        return;
    }
    void navigator.clipboard.writeText(text).catch(() => {
        return undefined;
    });
}

function liveCueTiming(video: HTMLVideoElement | null, selectedSubtitle: string | null, fallback: CueLine): { startTime: number; endTime: number } {
    if (video === null || selectedSubtitle === null) {
        return { startTime: fallback.startTime, endTime: fallback.endTime };
    }
    const active = readActiveCueLines(video, selectedSubtitle).filter((item) => {
        return item.text === fallback.text;
    });
    if (active.length === 0) {
        return { startTime: fallback.startTime, endTime: fallback.endTime };
    }
    const closest = active.reduce((best, item) => {
        return Math.abs(item.startTime - fallback.startTime) < Math.abs(best.startTime - fallback.startTime) ? item : best;
    });
    return { startTime: closest.startTime, endTime: closest.endTime };
}

function tokenBoundsAtPoint(clientX: number, clientY: number, expectedLineIndex: number): { start: number; end: number } | null {
    if (typeof document.elementFromPoint !== 'function') {
        return null;
    }
    const hit = document.elementFromPoint(clientX, clientY);
    const tokenEl = hit?.closest('[data-token-start][data-token-end][data-line-index]');
    if (tokenEl === null || tokenEl === undefined) {
        return null;
    }
    const lineAttr = Number(tokenEl.getAttribute('data-line-index'));
    if (!Number.isInteger(lineAttr) || lineAttr !== expectedLineIndex) {
        return null;
    }
    const start = Number(tokenEl.getAttribute('data-token-start'));
    const end = Number(tokenEl.getAttribute('data-token-end'));
    if (!Number.isInteger(start) || !Number.isInteger(end) || end <= start) {
        return null;
    }
    return { start, end };
}

function findContainingMinedExpression(
    line: ParsedCueLine | undefined,
    lineSpans: ReadonlyArray<ReadonlyArray<MatchedTokenSpan | null>> | undefined,
    start: number,
    end: number
): string | null {
    if (line === undefined || lineSpans === undefined || end <= start) {
        return null;
    }
    let matchedRowIndex: number | null = null;
    let matchedSpan: MatchedTokenSpan | null = null;
    for (let rowIndex = 0; rowIndex < line.rows.length; rowIndex += 1) {
        const row = line.rows[rowIndex] as ParsedRow;
        const rowSpans = lineSpans[rowIndex];
        if (rowSpans === undefined) {
            continue;
        }
        for (let tokenIndex = 0; tokenIndex < row.tokens.length; tokenIndex += 1) {
            const token = row.tokens[tokenIndex] as ParsedRow['tokens'][number];
            const absStart = row.offset + token.start;
            const absEnd = row.offset + token.end;
            if (absStart < end && absEnd > start) {
                const span = rowSpans[tokenIndex] ?? null;
                if (span === null) {
                    return null;
                }
                if (matchedSpan === null) {
                    matchedSpan = span;
                    matchedRowIndex = rowIndex;
                } else if (matchedRowIndex !== rowIndex || matchedSpan.spanId !== span.spanId) {
                    return null;
                }
            }
        }
    }
    return matchedSpan !== null ? matchedSpan.expression : null;
}

export const SubtitleOverlay = memo(function SubtitleOverlay({
    video,
    selectedSubtitle,
    activeHighlight,
    activeSentence,
    knownMatcher = EMPTY_KNOWN_MATCHER,
    onSelect
}: SubtitleOverlayProps) {
    const [lines, setLines] = useState<CueLine[]>([]);
    const [drag, setDrag] = useState<DragState | null>(null);
    const dragRef = useRef<DragState | null>(null);
    const suppressClickRef = useRef(false);
    const suppressClickTimerRef = useRef<number | null>(null);
    const knownMatcherRef = useRef(knownMatcher);
    const parsedRef = useRef<ParsedCueLine[]>([]);
    const minedSpansRef = useRef<Array<Array<Array<MatchedTokenSpan | null>>>>([]);

    useLayoutEffect(() => {
        knownMatcherRef.current = knownMatcher;
    }, [knownMatcher]);

    useEffect(() => {
        return () => {
            if (suppressClickTimerRef.current !== null) {
                window.clearTimeout(suppressClickTimerRef.current);
                suppressClickTimerRef.current = null;
            }
        };
    }, []);

    useEffect(() => {
        const element = video.current;
        if (!element) {
            return undefined;
        }
        const update = (): void => {
            const next = readActiveCueLines(element, selectedSubtitle);
            setLines((current) => {
                return sameCueLines(current, next) ? current : next;
            });
        };
        update();
        element.addEventListener('cuechange', update, true);
        element.addEventListener('load', update, true);
        element.textTracks.addEventListener('change', update);
        element.textTracks.addEventListener('addtrack', update);
        return () => {
            element.removeEventListener('cuechange', update, true);
            element.removeEventListener('load', update, true);
            element.textTracks.removeEventListener('change', update);
            element.textTracks.removeEventListener('addtrack', update);
        };
    }, [video, selectedSubtitle]);

    const selectToken = useCallback(
        (lineIndex: number, line: CueLine, start: number, end: number): void => {
            const timing = liveCueTiming(video.current, selectedSubtitle, line);
            const selection = buildSelectionForRange(line.text, start, end, timing.startTime, timing.endTime);
            if (selection !== null) {
                video.current?.pause();
                copySelectedText(selection.term);
                const exactMined = knownMatcherRef.current.matchExpression(line.text.slice(start, end));
                if (exactMined !== null) {
                    onSelect({ ...selection, minedExpression: exactMined });
                    return;
                }
                const liveLine = parsedRef.current[lineIndex];
                const isSameCue = liveLine !== undefined && liveLine.text === line.text;
                const parentMined = isSameCue
                    ? findContainingMinedExpression(liveLine, minedSpansRef.current[lineIndex], start, end)
                    : null;
                onSelect(parentMined !== null ? { ...selection, parentMinedExpression: parentMined } : selection);
            }
        },
        [video, selectedSubtitle, onSelect]
    );

    const isDragging = drag !== null;

    useEffect(() => {
        if (!isDragging) {
            return undefined;
        }
        const onPointerMove = (event: globalThis.PointerEvent): void => {
            const active = dragRef.current;
            if (active === null) {
                return;
            }
            const bounds = tokenBoundsAtPoint(event.clientX, event.clientY, active.lineIndex);
            if (bounds === null) {
                return;
            }
            if (bounds.start === active.currentStart && bounds.end === active.currentEnd) {
                return;
            }
            const next: DragState = {
                ...active,
                currentStart: bounds.start,
                currentEnd: bounds.end
            };
            dragRef.current = next;
            setDrag(next);
        };
        const scheduleSuppressClear = (shouldSuppress: boolean): void => {
            if (suppressClickTimerRef.current !== null) {
                window.clearTimeout(suppressClickTimerRef.current);
                suppressClickTimerRef.current = null;
            }
            suppressClickRef.current = shouldSuppress;
            if (shouldSuppress) {
                suppressClickTimerRef.current = window.setTimeout(() => {
                    suppressClickTimerRef.current = null;
                    suppressClickRef.current = false;
                }, 0);
            }
        };
        const finishDrag = (event: globalThis.PointerEvent): void => {
            const active = dragRef.current;
            dragRef.current = null;
            setDrag(null);
            if (active === null) {
                return;
            }
            const releasedOnToken = event.target instanceof Element && event.target.closest('[data-token-start]') !== null;
            scheduleSuppressClear(releasedOnToken);
            const start = Math.min(active.anchorStart, active.currentStart);
            const end = Math.max(active.anchorEnd, active.currentEnd);
            selectToken(active.lineIndex, active.line, start, end);
        };
        const cancelDrag = (): void => {
            const wasDragging = dragRef.current !== null;
            dragRef.current = null;
            setDrag(null);
            scheduleSuppressClear(wasDragging);
        };
        const onKeyDown = (event: globalThis.KeyboardEvent): void => {
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                event.stopImmediatePropagation();
                cancelDrag();
            }
        };
        window.addEventListener('pointermove', onPointerMove);
        window.addEventListener('pointerup', finishDrag);
        window.addEventListener('pointercancel', cancelDrag);
        window.addEventListener('keydown', onKeyDown, true);
        return () => {
            window.removeEventListener('pointermove', onPointerMove);
            window.removeEventListener('pointerup', finishDrag);
            window.removeEventListener('pointercancel', cancelDrag);
            window.removeEventListener('keydown', onKeyDown, true);
        };
    }, [isDragging, selectToken]);

    const parsed = useMemo(() => {
        return lines.map((line) => {
            const rows: { offset: number; text: string; tokens: ReturnType<typeof segmentSubtitleTokens> }[] = [];
            let offset = 0;
            for (const part of line.text.split('\n')) {
                rows.push({
                    offset,
                    text: part,
                    tokens: segmentSubtitleTokens(part)
                });
                offset += part.length + 1;
            }
            return { ...line, rows };
        });
    }, [lines]);

    const minedSpans = useMemo(() => {
        return parsed.map((line) => {
            return line.rows.map((row) => {
                return knownMatcher.matchTokenSpans(row.text, row.tokens);
            });
        });
    }, [parsed, knownMatcher]);

    useLayoutEffect(() => {
        parsedRef.current = parsed;
        minedSpansRef.current = minedSpans;
    }, [parsed, minedSpans]);

    if (selectedSubtitle === null || parsed.length === 0) {
        return null;
    }

    function startDrag(
        lineIndex: number,
        line: CueLine,
        start: number,
        end: number,
        event: PointerEvent<HTMLSpanElement>
    ): void {
        if (event.button !== 0) {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        if (suppressClickTimerRef.current !== null) {
            window.clearTimeout(suppressClickTimerRef.current);
            suppressClickTimerRef.current = null;
        }
        suppressClickRef.current = false;
        const next: DragState = {
            lineIndex,
            line,
            anchorStart: start,
            anchorEnd: end,
            currentStart: start,
            currentEnd: end
        };
        dragRef.current = next;
        setDrag(next);
    }

    function onTokenKeyDown(
        lineIndex: number,
        line: CueLine,
        start: number,
        end: number,
        event: KeyboardEvent<HTMLSpanElement>
    ): void {
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            event.stopPropagation();
            selectToken(lineIndex, line, start, end);
        }
    }

    const renderCueGroup = (group: typeof parsed, top: boolean) => {
        if (group.length === 0) {
            return null;
        }
        return (
            <div
                className={`player__subtitle-overlay${top ? ' player__subtitle-overlay--top' : ''}`}
                data-testid={top && bottomIndices.length > 0 ? 'subtitle-overlay-top' : 'subtitle-overlay'}
                data-dragging={isDragging ? 'true' : undefined}
                onClick={stopMouse}
                onDoubleClick={stopMouse}
            >
                {group.map((line) => {
                    const lineIndex = parsed.indexOf(line);
                    const isSameSentence = activeSentence === line.text;
                    const dragRange: [number, number] | null =
                        drag !== null && drag.lineIndex === lineIndex
                            ? [Math.min(drag.anchorStart, drag.currentStart), Math.max(drag.anchorEnd, drag.currentEnd)]
                            : null;
                    return (
                        <div key={`${String(lineIndex)}-${line.text}`} className="player__subtitle-cue">
                            {line.rows.map((row, rowIndex) => {
                                const rowSpans = minedSpans[lineIndex]?.[rowIndex];
                                return (
                                    <div key={`${String(rowIndex)}-${String(row.offset)}`} className="player__subtitle-line">
                                        {row.tokens.map((token, tokenIndex) => {
                                            const absStart = row.offset + token.start;
                                            const absEnd = row.offset + token.end;
                                            const minedSpan = rowSpans?.[tokenIndex] ?? null;
                                            const mined = minedSpan !== null;
                                            const highlighted =
                                                dragRange !== null
                                                    ? absStart < dragRange[1] && absEnd > dragRange[0]
                                                    : isSameSentence &&
                                                      activeHighlight !== null &&
                                                      absStart < activeHighlight[1] &&
                                                      absEnd > activeHighlight[0];
                                            if (!token.isWordLike) {
                                                return (
                                                    <span
                                                        key={`${String(absStart)}-${token.text}`}
                                                        data-line-index={lineIndex}
                                                        data-token-start={absStart}
                                                        data-token-end={absEnd}
                                                        className={`player__subtitle-token player__subtitle-token--punct${highlighted ? ' player__subtitle-token--selected' : ''}`}
                                                    >
                                                        {token.text}
                                                    </span>
                                                );
                                            }
                                            return (
                                                <span
                                                    key={`${String(absStart)}-${token.text}`}
                                                    data-line-index={lineIndex}
                                                    data-token-start={absStart}
                                                    data-token-end={absEnd}
                                                    role="button"
                                                    tabIndex={0}
                                                    className={`player__subtitle-token${mined ? ' player__subtitle-token--mined' : ''}${highlighted ? ' player__subtitle-token--selected' : ''}`}
                                                    onPointerDown={(event) => {
                                                        startDrag(lineIndex, line, absStart, absEnd, event);
                                                    }}
                                                    onKeyDown={(event) => {
                                                        onTokenKeyDown(lineIndex, line, absStart, absEnd, event);
                                                    }}
                                                    onClick={(event) => {
                                                        event.stopPropagation();
                                                        if (suppressClickRef.current) {
                                                            if (suppressClickTimerRef.current !== null) {
            window.clearTimeout(suppressClickTimerRef.current);
            suppressClickTimerRef.current = null;
        }
        suppressClickRef.current = false;
                                                            return;
                                                        }
                                                        selectToken(lineIndex, line, absStart, absEnd);
                                                    }}
                                                >
                                                    {token.text}
                                                </span>
                                            );
                                        })}
                                    </div>
                                );
                            })}
                        </div>
                    );
                })}
            </div>
        );
    };

    const topIndices = parsed.filter((line) => {
        return line.isTop;
    });
    const bottomIndices = parsed.filter((line) => {
        return !line.isTop;
    });

    return (
        <>
            {renderCueGroup(topIndices, true)}
            {renderCueGroup(bottomIndices, false)}
        </>
    );
});
