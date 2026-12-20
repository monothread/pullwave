import { useTranslator } from '../i18n/useTranslator';
import type { MessageKey } from '@shared/i18n';
import type { ReaderDirection } from './readerPrefs';

export type ChapterZoneEdge = 'start' | 'end';
export type ChapterZoneMode = 'scroll' | 'page';

interface ReaderChapterZoneProps {
    edge: ChapterZoneEdge;
    title: string | null;
    progress: number;
    automatic: boolean;
    height?: number;
    mode?: ChapterZoneMode;
    direction?: ReaderDirection;
    onGo: () => void;
    zoneRef?: React.RefObject<HTMLDivElement | null>;
}

function zoneArrow(edge: ChapterZoneEdge, mode: ChapterZoneMode, direction: ReaderDirection): string {
    if (mode === 'scroll') {
        return edge === 'end' ? '↓' : '↑';
    }
    if (direction === 'rtl') {
        return edge === 'end' ? '←' : '→';
    }
    return edge === 'end' ? '→' : '←';
}

function zoneHintKey(edge: ChapterZoneEdge, mode: ChapterZoneMode): MessageKey {
    if (mode === 'page') {
        return edge === 'end' ? 'manga.reader.zone.pageNextHint' : 'manga.reader.zone.pagePreviousHint';
    }
    return edge === 'end' ? 'manga.reader.zone.keepNext' : 'manga.reader.zone.keepPrevious';
}

export function ReaderChapterZone({ edge, title, progress, automatic, height, mode = 'scroll', direction = 'ltr', onGo, zoneRef }: ReaderChapterZoneProps) {
    const t = useTranslator();
    const label = edge === 'end' ? t('manga.reader.zone.next') : t('manga.reader.zone.previous');
    const isPage = mode === 'page';
    return (
        <div
            ref={zoneRef}
            className="reader__zone"
            style={height === undefined ? undefined : { height: `${String(height)}px` }}
            data-testid={`reader-zone-${edge}`}
            aria-label={label}
            role="region"
        >
            {title === null ? (
                <p className="reader__zone-none">{edge === 'end' ? t('manga.reader.zone.noNext') : t('manga.reader.zone.noPrevious')}</p>
            ) : (
                <>
                    <span className="reader__zone-arrow" aria-hidden="true">
                        {zoneArrow(edge, mode, direction)}
                    </span>
                    <span className="reader__zone-label">{label}</span>
                    <strong className="reader__zone-title">{title}</strong>
                    {automatic && (
                        <>
                            {!isPage && (
                                <div
                                    className="progress reader__zone-bar"
                                    role="progressbar"
                                    aria-label={t('manga.reader.zone.progress')}
                                    aria-valuemin={0}
                                    aria-valuemax={100}
                                    aria-valuenow={Math.round(progress * 100)}
                                >
                                    <div className="progress__bar" style={{ width: `${String(progress * 100)}%` }} />
                                </div>
                            )}
                            <span className="reader__zone-hint">{t(zoneHintKey(edge, mode))}</span>
                        </>
                    )}
                    <button type="button" className="btn btn--small btn--primary" onClick={onGo}>
                        {edge === 'end' ? t('manga.reader.zone.goNext') : t('manga.reader.zone.goPrevious')}
                    </button>
                </>
            )}
        </div>
    );
}
