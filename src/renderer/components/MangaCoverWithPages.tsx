import { useAppLanguage, useTranslator } from '../i18n/useTranslator';
import { MangaCover } from './MangaCover';

interface MangaCoverWithPagesProps {
    url: string | null;
    pages: number;
}

export function MangaCoverWithPages({ url, pages }: MangaCoverWithPagesProps) {
    const t = useTranslator();
    const language = useAppLanguage();
    if (pages === 0) {
        return <MangaCover url={url} />;
    }
    return (
        <span className="cover-frame">
            <MangaCover url={url} />
            <span className="cover-frame__pages" data-testid="manga-cover-pages">
                {t(pages === 1 ? 'manga.cover.page' : 'manga.cover.pages', { count: new Intl.NumberFormat(language).format(pages) })}
            </span>
        </span>
    );
}
