import { type ChangeEvent, type FormEvent, type KeyboardEvent, useEffect, useId, useRef, useState } from 'react';
import { useTranslator } from '../i18n/useTranslator';

const JUMP_STEP = 10;

interface ReaderPagePickerProps {
    label: string;
    currentPage: number;
    total: number;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onSelectPage: (pageIndex: number) => void;
}

function clampPageIndex(index: number, total: number): number {
    if (total <= 0) {
        return 0;
    }
    return Math.min(Math.max(0, Math.round(index)), total - 1);
}

function parsePageDraft(value: string, total: number): number | null {
    const trimmed = value.trim();
    if (trimmed.length === 0) {
        return null;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
        return null;
    }
    return clampPageIndex(parsed - 1, total);
}

function sliderPercent(oneBasedPage: number, total: number): number {
    if (total <= 1) {
        return 100;
    }
    return Math.round(((oneBasedPage - 1) / (total - 1)) * 100);
}

export function ReaderPagePicker({ label, currentPage, total, open, onOpenChange, onSelectPage }: ReaderPagePickerProps) {
    const t = useTranslator();
    const inputId = useId();
    const triggerRef = useRef<HTMLButtonElement | null>(null);
    const popoverRef = useRef<HTMLDivElement | null>(null);
    const inputRef = useRef<HTMLInputElement | null>(null);
    const onOpenChangeRef = useRef(onOpenChange);
    const sliderDirtyRef = useRef(false);
    const safePage = clampPageIndex(currentPage, total);
    const [draft, setDraft] = useState(String(safePage + 1));
    const [sliderPage, setSliderPage] = useState(safePage + 1);
    const [wasOpen, setWasOpen] = useState(false);

    if (open && !wasOpen) {
        setWasOpen(true);
        setDraft(String(safePage + 1));
        setSliderPage(safePage + 1);
    } else if (!open && wasOpen) {
        setWasOpen(false);
    }

    useEffect(() => {
        onOpenChangeRef.current = onOpenChange;
    }, [onOpenChange]);

    useEffect(() => {
        if (!open) {
            sliderDirtyRef.current = false;
            return undefined;
        }
        inputRef.current?.focus();
        inputRef.current?.select();
        const closeOutside = (event: Event): void => {
            const target = event.target instanceof Node ? event.target : null;
            if (target !== null && (popoverRef.current?.contains(target) === true || triggerRef.current?.contains(target) === true)) {
                return;
            }
            if (target instanceof Element && target.closest('.manga__gear') !== null) {
                sliderDirtyRef.current = false;
                onOpenChangeRef.current(false);
                return;
            }
            event.stopPropagation();
            sliderDirtyRef.current = false;
            onOpenChangeRef.current(false);
        };
        document.addEventListener('click', closeOutside, true);
        return () => {
            document.removeEventListener('click', closeOutside, true);
        };
    }, [open]);

    function closeAndFocus(): void {
        sliderDirtyRef.current = false;
        onOpenChange(false);
        triggerRef.current?.focus();
    }

    function commitDraft(target: number): void {
        sliderDirtyRef.current = false;
        setDraft(String(target + 1));
        setSliderPage(target + 1);
        onSelectPage(target);
    }

    function handleSubmit(event: FormEvent<HTMLFormElement>): void {
        event.preventDefault();
        const target = parsePageDraft(draft, total);
        if (target !== null) {
            commitDraft(target);
        }
        closeAndFocus();
    }

    function handleInputChange(event: ChangeEvent<HTMLInputElement>): void {
        const value = event.target.value;
        sliderDirtyRef.current = false;
        setDraft(value);
        const parsed = parsePageDraft(value, total);
        if (parsed !== null) {
            setSliderPage(parsed + 1);
        }
    }

    function handleSliderChange(event: ChangeEvent<HTMLInputElement>): void {
        const value = Number.parseInt(event.target.value, 10);
        if (Number.isNaN(value)) {
            return;
        }
        const clamped = clampPageIndex(value - 1, total) + 1;
        sliderDirtyRef.current = true;
        setSliderPage(clamped);
        setDraft(String(clamped));
    }

    function commitSlider(): void {
        if (!sliderDirtyRef.current) {
            return;
        }
        commitDraft(clampPageIndex(sliderPage - 1, total));
    }

    function cancelSlider(): void {
        sliderDirtyRef.current = false;
    }

    function handleSliderKeyUp(event: KeyboardEvent<HTMLInputElement>): void {
        if (event.key === 'Escape' || event.key === 'Enter') {
            return;
        }
        commitSlider();
    }

    function handleKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            closeAndFocus();
        }
    }

    function jumpTo(target: number, closeAfter: boolean): void {
        commitDraft(clampPageIndex(target, total));
        if (closeAfter) {
            closeAndFocus();
        }
    }

    return (
        <span className="reader__page-wrap">
            <button
                ref={triggerRef}
                type="button"
                className="reader__page"
                aria-expanded={open}
                aria-haspopup="dialog"
                aria-label={`${label} — ${t('manga.reader.pageSelect')}`}
                title={t('manga.reader.pageSelect')}
                onClick={() => {
                    onOpenChange(!open);
                }}
            >
                <span className="reader__page-text" aria-live="polite">
                    {label}
                </span>
            </button>
            {open && (
                <div
                    ref={popoverRef}
                    className="panel reader__page-picker"
                    role="dialog"
                    aria-modal="false"
                    aria-label={t('manga.reader.pageSelect')}
                    onKeyDown={handleKeyDown}
                >
                    <form className="reader__page-row" noValidate onSubmit={handleSubmit}>
                        <label className="reader__page-label" htmlFor={inputId}>
                            {t('manga.reader.pageInput')}
                        </label>
                        <input
                            ref={inputRef}
                            id={inputId}
                            className="input reader__page-input"
                            type="number"
                            min={1}
                            max={total}
                            value={draft}
                            onChange={handleInputChange}
                        />
                        <span className="reader__page-of">{`/ ${String(total)}`}</span>
                        <button type="submit" className="btn btn--small btn--primary">
                            {t('manga.reader.pageGo')}
                        </button>
                    </form>
                    <div className="reader__page-slider-wrap">
                        <input
                            className="reader__page-slider"
                            type="range"
                            min={1}
                            max={total}
                            value={sliderPage}
                            disabled={total <= 1}
                            aria-label={t('manga.reader.pageSlider')}
                            onChange={handleSliderChange}
                            onPointerUp={commitSlider}
                            onPointerCancel={cancelSlider}
                            onKeyUp={handleSliderKeyUp}
                        />
                        <div className="reader__page-slider-meta">
                            <span>1</span>
                            <span>{t('manga.reader.pagePreview', { page: sliderPage, percent: sliderPercent(sliderPage, total) })}</span>
                            <span>{total}</span>
                        </div>
                    </div>
                    <div className="reader__page-jumps">
                        <button
                            type="button"
                            className="btn btn--small"
                            disabled={safePage <= 0}
                            onClick={() => {
                                jumpTo(0, true);
                            }}
                        >
                            {t('manga.reader.pageFirst')}
                        </button>
                        <button
                            type="button"
                            className="btn btn--small"
                            disabled={safePage <= 0}
                            onClick={() => {
                                jumpTo(safePage - JUMP_STEP, false);
                            }}
                        >
                            {`−${String(JUMP_STEP)}`}
                        </button>
                        <button
                            type="button"
                            className="btn btn--small"
                            disabled={safePage >= total - 1}
                            onClick={() => {
                                jumpTo(safePage + JUMP_STEP, false);
                            }}
                        >
                            {`+${String(JUMP_STEP)}`}
                        </button>
                        <button
                            type="button"
                            className="btn btn--small"
                            disabled={safePage >= total - 1}
                            onClick={() => {
                                jumpTo(total - 1, true);
                            }}
                        >
                            {t('manga.reader.pageLast')}
                        </button>
                    </div>
                </div>
            )}
        </span>
    );
}
