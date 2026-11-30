import { useEffect, useState, type ReactNode } from 'react';
import { useTranslator } from '../i18n/useTranslator';

export const SPOTLIGHT_ROTATE_MS = 5000;

export interface SpotlightAction {
    label: string;
    ariaLabel?: string;
    onClick: () => void;
}

export interface SpotlightSlide {
    key: string;
    eyebrow: string;
    title: string;
    meta: string;
    art: ReactNode;
    progress: number | null;
    primary: SpotlightAction;
    secondary?: SpotlightAction;
}

interface SpotlightProps {
    slides: readonly SpotlightSlide[];
    label: string;
}

export function slideAfter(index: number, step: number, count: number): number {
    if (count === 0) {
        return 0;
    }
    return (((index + step) % count) + count) % count;
}

function percentOf(progress: number): string {
    return `${String(Math.round(Math.min(1, Math.max(0, progress)) * 100))}%`;
}

interface SlideViewProps {
    slide: SpotlightSlide;
    label: string;
}

function SlideView({ slide, label }: SlideViewProps) {
    return (
        <div className="spotlight__slide hero" role="group" aria-roledescription="slide" aria-label={label}>
            <div className="hero__art">{slide.art}</div>
            <div className="hero__body">
                <span className="hero__eyebrow">{slide.eyebrow}</span>
                <h2 className="hero__title">{slide.title}</h2>
                <p className="hero__meta">{slide.meta}</p>
                {slide.progress !== null && (
                    <span className="hero__progress" aria-hidden="true">
                        <span className="hero__progress-fill" style={{ width: percentOf(slide.progress) }} />
                    </span>
                )}
                <div className="hero__actions">
                    <button type="button" className="btn btn--primary hero__play" aria-label={slide.primary.ariaLabel} onClick={slide.primary.onClick}>
                        {slide.primary.label}
                    </button>
                    {slide.secondary !== undefined && (
                        <button type="button" className="btn hero__more" aria-label={slide.secondary.ariaLabel} onClick={slide.secondary.onClick}>
                            {slide.secondary.label}
                        </button>
                    )}
                </div>
            </div>
        </div>
    );
}

export function Spotlight({ slides, label }: SpotlightProps) {
    const t = useTranslator();
    const [index, setIndex] = useState(0);
    const count = slides.length;
    const current = slides[Math.min(index, Math.max(count - 1, 0))];

    const position = Math.min(index, Math.max(count - 1, 0));

    const goTo = (next: number): void => {
        if (next !== position) {
            setIndex(next);
        }
    };

    useEffect(() => {
        if (count < 2) {
            return undefined;
        }
        const timer = setTimeout(() => {
            setIndex(slideAfter(position, 1, count));
        }, SPOTLIGHT_ROTATE_MS);
        return () => {
            clearTimeout(timer);
        };
    }, [count, position]);

    if (current === undefined) {
        return null;
    }
    return (
        <section className="spotlight" aria-roledescription="carousel" aria-label={label}>
            <div className="spotlight__stage">
                <SlideView key={current.key} slide={current} label={t('spotlight.position', { n: position + 1, total: count })} />
            </div>
            {count > 1 && (
                <div className="spotlight__controls">
                    <button
                        type="button"
                        className="spotlight__arrow"
                        aria-label={t('spotlight.previous')}
                        onClick={() => {
                            goTo(slideAfter(position, -1, count));
                        }}
                    >
                        ‹
                    </button>
                    <div className="spotlight__dots">
                        {slides.map((slide, dot) => {
                            return (
                                <button
                                    key={slide.key}
                                    type="button"
                                    className={`spotlight__dot${dot === position ? ' spotlight__dot--current' : ''}`}
                                    aria-label={t('spotlight.goTo', { n: dot + 1, total: count })}
                                    aria-current={dot === position ? 'true' : undefined}
                                    onClick={() => {
                                        goTo(dot);
                                    }}
                                />
                            );
                        })}
                    </div>
                    <button
                        type="button"
                        className="spotlight__arrow"
                        aria-label={t('spotlight.next')}
                        onClick={() => {
                            goTo(slideAfter(position, 1, count));
                        }}
                    >
                        ›
                    </button>
                </div>
            )}
        </section>
    );
}
