import { useEffect } from 'react';
import { useRetriedPicture } from '../hooks/useRetriedPicture';
import { useTranslator } from '../i18n/useTranslator';
import { coverKey, useAnimeStore } from '../store/animeStore';

interface AnimeCoverProps {
    title: string;
    url?: string | null;
    onBroken?: () => void;
}

export function AnimeCover({ title, url, onBroken }: AnimeCoverProps) {
    const t = useTranslator();
    const loadCover = useAnimeStore((state) => {
        return state.loadCover;
    });
    const found = useAnimeStore((state) => {
        return state.covers[coverKey(title)];
    });
    const lookUp = url === undefined;

    useEffect(() => {
        if (lookUp) {
            void loadCover(title);
        }
    }, [lookUp, loadCover, title]);

    const source = lookUp ? (found?.status === 'found' ? found.url : null) : url;
    const picture = useRetriedPicture(source, onBroken);
    if (source !== null && picture.visible) {
        return (
            <img
                className="cover"
                src={source}
                alt=""
                loading="lazy"
                width={90}
                height={128}
                onError={picture.onError}
            />
        );
    }
    const settled = lookUp ? found !== undefined : true;
    return <span className="cover cover--none">{settled ? t('anime.cover.none') : ''}</span>;
}
