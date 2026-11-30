import { useMemo } from 'react';
import type { Translator } from '@shared/i18n';
import { AnimeCover } from '../components/AnimeCover';
import { MangaCover } from '../components/MangaCover';
import { useTranslator } from '../i18n/useTranslator';
import type { SpotlightSlide } from './Spotlight';
import { runPrimary, showAnimeDetails } from './spotlightActions';
import type { SpotlightItem } from './spotlightData';

function newsText(item: SpotlightItem & { reason: 'news' }, t: Translator): string {
    if (item.kind === 'anime') {
        return item.count === 1 ? t('spotlight.newEpisode') : t('spotlight.newEpisodes', { count: item.count });
    }
    return item.count === 1 ? t('spotlight.newChapter') : t('spotlight.newChapters', { count: item.count });
}

export function toSlide(item: SpotlightItem, t: Translator): SpotlightSlide {
    const primary = (label: string) => {
        return {
            label,
            ariaLabel: `${label}: ${item.title}`,
            onClick: () => {
                runPrimary(item);
            }
        };
    };
    if (item.kind === 'anime') {
        const art = <AnimeCover title={item.coverTitle} />;
        if (item.reason === 'continue') {
            const details = t('spotlight.details');
            return {
                key: item.key,
                eyebrow: t('home.hero.continueWatching'),
                title: item.title,
                meta: t('home.hero.episode', { episode: item.episode }),
                art,
                progress: item.progress,
                primary: primary(t('home.hero.play')),
                secondary: {
                    label: details,
                    ariaLabel: `${details}: ${item.title}`,
                    onClick: () => {
                        showAnimeDetails(item.animeId);
                    }
                }
            };
        }
        return { key: item.key, eyebrow: t('spotlight.news'), title: item.title, meta: newsText(item, t), art, progress: null, primary: primary(t('spotlight.view')) };
    }
    const art = <MangaCover url={item.coverUrl} />;
    if (item.reason === 'continue') {
        const { entry } = item;
        return {
            key: item.key,
            eyebrow: t('home.hero.continueReading'),
            title: item.title,
            meta: entry.pageCount > 0 ? `${entry.chapterName} · ${t('spotlight.page', { page: entry.page + 1, total: entry.pageCount })}` : entry.chapterName,
            art,
            progress: item.progress,
            primary: primary(t('spotlight.open'))
        };
    }
    return { key: item.key, eyebrow: t('spotlight.news'), title: item.title, meta: newsText(item, t), art, progress: null, primary: primary(t('spotlight.view')) };
}

export function useSpotlightSlides(items: readonly SpotlightItem[]): SpotlightSlide[] {
    const t = useTranslator();
    return useMemo(() => {
        return items.map((item) => {
            return toSlide(item, t);
        });
    }, [items, t]);
}
