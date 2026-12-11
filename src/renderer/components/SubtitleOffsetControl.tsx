import { useRef } from 'react';
import type { SubtitleOffset } from '../hooks/useSubtitleOffset';
import { useTranslator } from '../i18n/useTranslator';
import { DEFAULT_SUBTITLE_OFFSET, formatSubtitleOffset, MAX_SUBTITLE_OFFSET, MIN_SUBTITLE_OFFSET, stepSubtitleOffset } from './subtitleOffset';

interface SubtitleOffsetControlProps {
    subtitleOffset: SubtitleOffset;
    disabled?: boolean;
    groupClassName: string;
    buttonClassName: string;
    valueClassName: string;
}

export function SubtitleOffsetControl({ subtitleOffset, disabled = false, groupClassName, buttonClassName, valueClassName }: SubtitleOffsetControlProps) {
    const t = useTranslator();
    const earlierRef = useRef<HTMLButtonElement>(null);
    const laterRef = useRef<HTMLButtonElement>(null);

    return (
        <span className={groupClassName} role="group" aria-label={t('anime.player.subtitleTiming')}>
            <button
                ref={earlierRef}
                type="button"
                className={buttonClassName}
                aria-label={t('anime.player.subtitleEarlier')}
                disabled={disabled || subtitleOffset.offset <= MIN_SUBTITLE_OFFSET}
                onClick={() => {
                    const next = stepSubtitleOffset(subtitleOffset.offset, -1);
                    subtitleOffset.step(-1);
                    if (next <= MIN_SUBTITLE_OFFSET) {
                        laterRef.current?.focus();
                    }
                }}
            >
                −
            </button>
            <span className={valueClassName} aria-live="polite">
                {formatSubtitleOffset(subtitleOffset.offset)}
            </span>
            <button
                ref={laterRef}
                type="button"
                className={buttonClassName}
                aria-label={t('anime.player.subtitleLater')}
                disabled={disabled || subtitleOffset.offset >= MAX_SUBTITLE_OFFSET}
                onClick={() => {
                    const next = stepSubtitleOffset(subtitleOffset.offset, 1);
                    subtitleOffset.step(1);
                    if (next >= MAX_SUBTITLE_OFFSET) {
                        earlierRef.current?.focus();
                    }
                }}
            >
                +
            </button>
            <button
                type="button"
                className={buttonClassName}
                aria-label={t('anime.player.subtitleTimingReset')}
                disabled={disabled || subtitleOffset.offset === DEFAULT_SUBTITLE_OFFSET}
                onClick={() => {
                    subtitleOffset.reset();
                    earlierRef.current?.focus();
                }}
            >
                ↺
            </button>
        </span>
    );
}
