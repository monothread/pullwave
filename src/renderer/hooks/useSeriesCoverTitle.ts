import { useCallback, useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { coverKey, useAnimeStore, type AnimeCoverState } from '../store/animeStore';

export function pickSeriesCoverTitle(titles: readonly string[], covers: Readonly<Record<string, AnimeCoverState>>, broken: ReadonlySet<string>): PickedSeriesCover {
    for (const title of titles) {
        const key = coverKey(title);
        const state = covers[key];
        if (!broken.has(key) && (state === undefined || state.status === 'found')) {
            return { title, exhausted: false };
        }
    }
    return { title: titles[0] ?? null, exhausted: titles.length > 0 };
}

export interface PickedSeriesCover {
    title: string | null;
    exhausted: boolean;
}

export interface SeriesCoverTitle extends PickedSeriesCover {
    markBroken: (title: string) => void;
}

export function useSeriesCoverTitle(titles: readonly string[]): SeriesCoverTitle {
    const keys = useMemo(() => {
        return titles.map(coverKey);
    }, [titles]);
    const relevantCovers = useAnimeStore(
        useShallow((state) => {
            const picked: Record<string, AnimeCoverState | undefined> = {};
            keys.forEach((key) => {
                picked[key] = state.covers[key];
            });
            return picked;
        })
    );
    const [broken, setBroken] = useState<ReadonlySet<string>>(new Set());
    const markBroken = useCallback((title: string): void => {
        setBroken((current) => {
            const key = coverKey(title);
            if (current.has(key)) {
                return current;
            }
            return new Set(current).add(key);
        });
    }, []);
    const picked = useMemo(() => {
        const coversMap: Record<string, AnimeCoverState> = {};
        keys.forEach((key) => {
            const entry = relevantCovers[key];
            if (entry !== undefined) {
                coversMap[key] = entry;
            }
        });
        return pickSeriesCoverTitle(titles, coversMap, broken);
    }, [titles, keys, relevantCovers, broken]);
    return { ...picked, markBroken };
}
