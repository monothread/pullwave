import type { LibraryManga, MangaSummary } from '@shared/manga';
import { useTranslator } from '../i18n/useTranslator';
import { MangaCoverWithPages } from './MangaCoverWithPages';
import { libraryEntriesByTitle, libraryEntry } from './mangaText';
import { RowLink } from './RowLink';

interface MangaResultCardProps {
    item: MangaSummary;
    library: readonly LibraryManga[];
    onOpen: (item: MangaSummary) => void;
}

export function MangaResultCard({ item, library, onOpen }: MangaResultCardProps) {
    const t = useTranslator();
    const saved = libraryEntry(library, item.sourceId, item.remoteId);
    const inOtherSource = saved === null && libraryEntriesByTitle(library, item.title, item.sourceId).length > 0;
    return (
        <li className="history__item cover-card row--link">
            <MangaCoverWithPages url={item.thumbnailUrl} pages={item.pages ?? 0} />
            <div className="history__main">
                <span className="history__title">
                    <RowLink
                        label={`${t('manga.browse.open')}: ${item.title}`}
                        title={item.title}
                        onClick={() => {
                            onOpen(item);
                        }}
                    >
                        {item.title}
                    </RowLink>
                </span>
                {saved && (
                    <div className="cover-card__footer">
                        <span className="badge badge--done">{t('manga.browse.inLibrary')}</span>
                    </div>
                )}
                {inOtherSource && (
                    <div className="cover-card__footer">
                        <span className="badge badge--done">{t('manga.browse.inLibraryOther')}</span>
                    </div>
                )}
            </div>
        </li>
    );
}
