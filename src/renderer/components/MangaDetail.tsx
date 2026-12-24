import { celebrateLibraryAdd } from '../fx/libraryAdd';
import { useAppTimeZone } from '../hooks/useAppTimeZone';
import { inListOrder, mangaListKey, useListOrder } from '../store/sortPrefsStore';
import { ListOrderSelect } from './ListOrderSelect';
import { IncrementalItems } from './IncrementalItems';
import { useAppLanguage, useTranslator } from '../i18n/useTranslator';
import { formatDate } from './dateFormat';
import { useMangaStore } from '../store/mangaStore';
import { useEffect, useMemo, useState } from 'react';
import { hasChapterFile, type MangaChapterRecord } from '@shared/manga';
import { ConfirmDialog } from './ConfirmDialog';
import { ConfirmButton } from './ConfirmButton';
import { MangaCoverWithPages } from './MangaCoverWithPages';
import { activateFilter, type TermKind } from './mangaFilterSearch';
import { MangaGroupChips } from './MangaGroupChips';
import { MangaMigrateSource } from './MangaMigrateSource';
import { MangaSeriesSettings } from './MangaSeriesSettings';
import { MangaTranslateButton } from './MangaTranslateButton';
import { loadAllProgress, loadLastChapter, progressKey } from './readerPrefs';
import { RowLink } from './RowLink';
import { SETTINGS_ICON } from './TabButton';
import { canDownload, compareChaptersAscending, withLibraryChapters, chapterStatusKey, continueIndex, isNewChapter, isCloudflareError, libraryEntriesByTitle, libraryEntry, mangaErrorReport, mangaStatusKey, otherSourceNames, sourceIsMissing, pagesOf } from './mangaText';
import { MangaErrorNotice } from './MangaErrorNotice';
import { ErrorNotice } from './ErrorNotice';
import { WatchedMark } from './WatchedMark';
import { LoadingMark } from './LoadingMark';

function chapterLabel(name: string, number: number | null): string {
    if (name.length > 0) {
        return name;
    }
    return number === null ? '' : `#${number}`;
}

interface TermButtonProps {
    term: string;
    label: string;
    kind: TermKind;
    searchable: boolean;
    onSearch: (term: string, kind: TermKind) => Promise<void>;
}

function TermButton({ term, label, kind, searchable, onSearch }: TermButtonProps) {
    if (!searchable) {
        return <span className="manga__tag manga__tag--plain">{term}</span>;
    }
    return (
        <button
            type="button"
            className="manga__tag"
            aria-label={label}
            title={label}
            onClick={() => {
                void onSearch(term, kind);
            }}
        >
            {term}
        </button>
    );
}

function formatChapterDate(milliseconds: number | null, language: string, timeZone: string): string {
    return milliseconds === null ? '' : formatDate(milliseconds, language, timeZone);
}

export function MangaDetail() {
    const t = useTranslator();
    const language = useAppLanguage();
    const timeZone = useAppTimeZone();
    const selection = useMangaStore((state) => {
        return state.selection;
    });
    const library = useMangaStore((state) => {
        return state.library;
    });
    const closeManga = useMangaStore((state) => {
        return state.closeManga;
    });
    const downloadMissing = useMangaStore((state) => {
        return state.downloadMissing;
    });
    const downloadChapter = useMangaStore((state) => {
        return state.downloadChapter;
    });
    const addToLibrary = useMangaStore((state) => {
        return state.addToLibrary;
    });
    const addAndCelebrate = async (): Promise<void> => {
        if (await addToLibrary()) {
            celebrateLibraryAdd();
        }
    };
    const openReader = useMangaStore((state) => {
        return state.openReader;
    });
    const removeDownload = useMangaStore((state) => {
        return state.removeDownload;
    });
    const selectionFrom = useMangaStore((state) => {
        return state.selectionFrom;
    });
    const showInLibrary = useMangaStore((state) => {
        return state.showInLibrary;
    });
    const showInSource = useMangaStore((state) => {
        return state.showInSource;
    });
    const openSourceLatest = useMangaStore((state) => {
        return state.openSourceLatest;
    });
    const openFolder = useMangaStore((state) => {
        return state.openFolder;
    });
    const searchByTerm = useMangaStore((state) => {
        return state.searchByTerm;
    });
    const openSite = useMangaStore((state) => {
        return state.openSite;
    });
    const repairChapter = useMangaStore((state) => {
        return state.repairChapter;
    });
    const retryJob = useMangaStore((state) => {
        return state.retryJob;
    });
    const resumeJob = useMangaStore((state) => {
        return state.resumeJob;
    });
    const cancelJob = useMangaStore((state) => {
        return state.cancelJob;
    });
    const refresh = useMangaStore((state) => {
        return state.selectionRefresh;
    });
    const checkNewChapters = useMangaStore((state) => {
        return state.checkNewChapters;
    });
    const checkingNew = useMangaStore((state) => {
        return state.checkingNew;
    });
    const checkRunning = useMangaStore((state) => {
        return state.checkState.running;
    });
    const termFilters = useMangaStore((state) => {
        return state.termFilters;
    });
    const loadTermFilters = useMangaStore((state) => {
        return state.loadTermFilters;
    });
    const sourceId = selection?.manga.sourceId ?? null;
    const hasDetails = selection?.details != null;
    useEffect(() => {
        if (sourceId !== null && hasDetails) {
            void loadTermFilters(sourceId);
        }
    }, [sourceId, hasDetails, loadTermFilters]);
    const sourceInstalled = useMangaStore((state) => {
        return state.browse.sources.some((source) => {
            return source.id === state.selection?.manga.sourceId;
        });
    });

    const readKeys = useMangaStore((state) => {
        return state.readKeys;
    });
    const markRead = useMangaStore((state) => {
        return state.markRead;
    });
    const readerOpen = useMangaStore((state) => {
        return state.reader.status !== 'closed';
    });

    const sources = useMangaStore((state) => {
        return state.browse.sources;
    });
    const sourcesStatus = useMangaStore((state) => {
        return state.browse.sourcesStatus;
    });

    const [migrating, setMigrating] = useState(false);
    const [confirmingDuplicate, setConfirmingDuplicate] = useState(false);
    const [organizing, setOrganizing] = useState(false);
    const [repairingIds, setRepairingIds] = useState<number[]>([]);

    async function repairIncomplete(chapterId: number): Promise<void> {
        setRepairingIds((current) => {
            return [...current, chapterId];
        });
        await repairChapter(chapterId);
        setRepairingIds((current) => {
            return current.filter((id) => {
                return id !== chapterId;
            });
        });
    }
    const progress = useMemo(() => {
        return readerOpen ? {} : loadAllProgress();
    }, [readerOpen]);

    const orderKey = selection === null ? null : mangaListKey(selection.manga.sourceId, selection.manga.remoteId);
    const [chapterOrder] = useListOrder('chapters', orderKey);
    const selectedSourceId = selection?.manga.sourceId ?? null;
    const selectedRemoteId = selection?.manga.remoteId ?? null;
    const saved = useMemo(() => {
        return selectedSourceId === null || selectedRemoteId === null ? null : libraryEntry(library, selectedSourceId, selectedRemoteId);
    }, [library, selectedSourceId, selectedRemoteId]);
    const chaptersByRemoteId = useMemo(() => {
        const map = new Map<number, MangaChapterRecord>();
        if (saved !== null) {
            saved.chapters.forEach((chapter) => {
                map.set(chapter.remoteId, chapter);
            });
        }
        return map;
    }, [saved]);

    if (selection === null) {
        return null;
    }
    const { manga, details, chapters } = selection;
    const currentSource = sources.find((source) => {
        return source.id === manga.sourceId;
    });
    const sourceDisplay = currentSource === undefined ? '' : `${currentSource.name} (${currentSource.lang.toUpperCase()})`;
    const sourceActionLabel =
        currentSource === undefined
            ? ''
            : t(currentSource.supportsLatest ? 'manga.detail.openSourceLatest' : 'manga.detail.openSource', { name: sourceDisplay });
    const sourceGone = sourceIsMissing(sources, sourcesStatus, manga.sourceId);
    const inLibraryPage = selectionFrom === 'library';
    const otherSources = saved === null ? otherSourceNames(libraryEntriesByTitle(library, manga.title, manga.sourceId), sources) : [];
    let missingFromLibrary = 0;
    let toDownload = 0;
    chapters.forEach((chapter) => {
        const state = chaptersByRemoteId.get(chapter.remoteId) ?? null;
        if (state === null) {
            missingFromLibrary += 1;
        }
        if (canDownload(state) || state?.status === 'incomplete') {
            toDownload += 1;
        }
    });
    const shown = details ?? manga;
    const listed = withLibraryChapters(chapters, saved);
    const ordered = [...listed].sort(compareChaptersAscending);
    const fromSource = new Set(
        chapters.map((chapter) => {
            return chapter.remoteId;
        })
    );
    const readable = ordered.map((chapter) => {
        return { remoteId: chapter.remoteId, libraryChapterId: chaptersByRemoteId.get(chapter.remoteId)?.id ?? null, name: chapter.name, number: chapter.number };
    });

    const searchable = (term: string, kind: TermKind): boolean => {
        return termFilters.sourceId === manga.sourceId && termFilters.status === 'ready' && activateFilter(termFilters.filters, term, kind) !== null;
    };

    const readingTitle = saved?.title ?? shown.title;
    const readSet = new Set(readKeys);
    const isRead = (remoteId: number): boolean => {
        return readSet.has(progressKey(readingTitle, remoteId));
    };
    const allRead = readable.length > 0 && readable.every((chapter) => {
        return isRead(chapter.remoteId);
    });
    const lastRemoteId = loadLastChapter(readingTitle);
    const hasStarted = readable.some((chapter) => {
        return isRead(chapter.remoteId) || (progress[progressKey(readingTitle, chapter.remoteId)] ?? 0) > 0 || chapter.remoteId === lastRemoteId;
    });
    const nextIndex = continueIndex(readable, isRead, lastRemoteId);

    return (
        <section className="manga__detail detail-screen" aria-label={shown.title}>
            <div className="queue__toolbar">
                <button type="button" className="btn btn--small btn--ghost" onClick={closeManga}>
                    {t('manga.back')}
                </button>
            </div>
            <header className="history__item manga__head detail-hero">
                {inLibraryPage && saved && (
                    <button
                        type="button"
                        className="btn btn--ghost manga__gear manga__head-gear"
                        aria-label={t('manga.detail.organize')}
                        title={t('manga.detail.organize')}
                        aria-expanded={organizing}
                        onClick={() => {
                            setOrganizing(!organizing);
                        }}
                    >
                        <span aria-hidden="true">{SETTINGS_ICON}</span>
                    </button>
                )}
                <MangaCoverWithPages url={saved?.thumbnailUrl ?? shown.thumbnailUrl} pages={(saved === null ? 0 : pagesOf([saved])) || (shown.pages ?? 0)} />
                <div className="history__main">
                    <h2 className="history__title">{shown.title}</h2>
                    {details?.author && (
                        <span className="history__meta">
                            {`${t('manga.detail.author')}: `}
                            <TermButton term={details.author} kind="author" searchable={searchable(details.author, 'author')} label={t('manga.detail.searchBy', { term: details.author })} onSearch={searchByTerm} />
                        </span>
                    )}
                    {details?.artist && (
                        <span className="history__meta">
                            {`${t('manga.detail.artist')}: `}
                            <TermButton term={details.artist} kind="artist" searchable={searchable(details.artist, 'artist')} label={t('manga.detail.searchBy', { term: details.artist })} onSearch={searchByTerm} />
                        </span>
                    )}
                    {inLibraryPage && saved && currentSource !== undefined && (
                        <span className="history__meta" data-testid="manga-source">
                            {`${t('manga.detail.sourceLabel')}: `}
                            <button
                                type="button"
                                className="manga__tag"
                                aria-label={sourceActionLabel}
                                title={sourceActionLabel}
                                onClick={() => {
                                    openSourceLatest(currentSource.id);
                                }}
                            >
                                {sourceDisplay}
                            </button>
                        </span>
                    )}
                    {inLibraryPage && saved && sourceGone && (
                        <span className="field__warning" data-testid="manga-source-gone">
                            {t('manga.detail.sourceGone', { id: manga.sourceId })}
                        </span>
                    )}
                    {details && <span className="history__meta">{t(mangaStatusKey(details.status))}</span>}
                    {details && details.genres.length > 0 && (
                        <ul className="manga__tags" aria-label={t('manga.detail.genres')}>
                            {details.genres.map((genre) => {
                                return (
                                    <li key={genre}>
                                        <TermButton term={genre} kind="tag" searchable={searchable(genre, 'tag')} label={t('manga.detail.searchBy', { term: genre })} onSearch={searchByTerm} />
                                    </li>
                                );
                            })}
                        </ul>
                    )}
                    {details?.description && <p className="field__hint manga__description">{details.description}</p>}
                    {details?.url && (
                        <div className="job__actions">
                            <button
                                type="button"
                                className="btn btn--small"
                                title={details.url}
                                onClick={() => {
                                    void openSite(details.url!);
                                }}
                            >
                                {t('manga.detail.openSite')}
                            </button>
                        </div>
                    )}
                </div>
            </header>
            {inLibraryPage && saved && organizing && (
                <div className="manga__organize">
                    <section className="panel" aria-label={t('manga.library.groups')}>
                        <span className="section-label">{t('manga.library.groups')}</span>
                        <MangaGroupChips mangaIds={[saved.id]} title={saved.title} />
                    </section>
                    <MangaSeriesSettings key={`${String(saved.id)}-${saved.series ?? ''}-${String(saved.season ?? '')}`} manga={saved} />
                    <div className="job__actions">
                        <button
                            type="button"
                            className="btn btn--small"
                            onClick={() => {
                                setMigrating(true);
                            }}
                        >
                            {t('manga.migrateSource.title')}
                        </button>
                    </div>
                </div>
            )}
            {inLibraryPage && saved && migrating && (
                <MangaMigrateSource
                    manga={saved}
                    onClose={() => {
                        setMigrating(false);
                    }}
                />
            )}
            {selection.status === 'loading' && <LoadingMark label={t('manga.detail.loading')} centered />}
            {selection.status === 'error' && selection.error && (
                <MangaErrorNotice error={selection.error} />
            )}
            {selection.status === 'error' && selection.error && isCloudflareError(selection.error) && <p className="field__hint">{t('manga.source.cloudflareHint')}</p>}
            {selection.status === 'ready' && refresh.loading && <p className="field__hint">{t('manga.detail.refreshing')}</p>}
            {selection.status === 'ready' && refresh.error && (
                <p className="field__warning" role="alert">
                    <ErrorNotice report={mangaErrorReport(t, refresh.error, t('manga.detail.refreshFailed'))} />
                </p>
            )}
            {selection.status === 'ready' && refresh.error && isCloudflareError(refresh.error) && <p className="field__hint">{t('manga.source.cloudflareHint')}</p>}
            {selection.status === 'ready' && chapters.length === 0 && <p className="empty">{t('manga.detail.noChapters')}</p>}
            {selection.status === 'ready' && chapters.length > 0 && (
                <>
                    {inLibraryPage && (
                    <div className="job__actions">
                        <button
                            type="button"
                            className="btn btn--primary"
                            onClick={() => {
                                void openReader(readingTitle, readable, nextIndex, true);
                            }}
                        >
                            {hasStarted ? t('manga.detail.continue') : t('manga.detail.start')}
                        </button>
                        <button
                            type="button"
                            className="btn"
                            onClick={() => {
                                markRead(
                                    readable.map((chapter) => {
                                        return progressKey(readingTitle, chapter.remoteId);
                                    }),
                                    !allRead
                                );
                            }}
                        >
                            {allRead ? t('manga.detail.markAllUnread') : t('manga.detail.markAllRead')}
                        </button>
                    </div>
                    )}
                    <div className="queue__toolbar">
                        <span className="section-label">{t('manga.detail.chapters', { count: listed.length })}</span>
                    </div>
                    <div className="job__actions">
                        {inLibraryPage ? (
                            <>
                                {saved && toDownload > 0 && (
                                    <button
                                        type="button"
                                        className="btn btn--primary"
                                        aria-label={`${t('manga.detail.downloadSeason')}: ${shown.title}`}
                                        onClick={() => {
                                            void downloadMissing(saved.id);
                                        }}
                                    >
                                        {t('manga.detail.downloadSeason')}
                                    </button>
                                )}
                                {saved && sourceGone && (
                                    <button
                                        type="button"
                                        className="btn btn--primary"
                                        onClick={() => {
                                            setMigrating(true);
                                        }}
                                    >
                                        {t('manga.detail.linkSource')}
                                    </button>
                                )}
                                <button type="button" className="btn" disabled={!sourceInstalled} title={sourceInstalled ? undefined : t('manga.detail.sourceMissing')} onClick={() => {
                                    void showInSource();
                                }}>
                                    {t('manga.detail.goToSource')}
                                </button>
                                {saved && (
                                    <button
                                        type="button"
                                        className="btn"
                                        onClick={() => {
                                            void openFolder(saved.id);
                                        }}
                                    >
                                        {t('manga.library.openFolder')}
                                    </button>
                                )}
                                {saved && (
                                    <button
                                        type="button"
                                        className="btn"
                                        disabled={checkingNew !== null || checkRunning}
                                        onClick={() => {
                                            void checkNewChapters(saved.id);
                                        }}
                                    >
                                        {checkingNew === saved.id ? t('manga.detail.refreshWorking') : t('manga.detail.refresh')}
                                    </button>
                                )}
                            </>
                        ) : (
                            <>
                                {saved ? (
                                    <button
                                        type="button"
                                        className="btn btn--primary"
                                        onClick={() => {
                                            void showInLibrary();
                                        }}
                                    >
                                        {t('manga.detail.goToLibrary')}
                                    </button>
                                ) : (
                                    <button
                                        type="button"
                                        className="btn btn--primary"
                                        onClick={() => {
                                            if (otherSources.length > 0) {
                                                setConfirmingDuplicate(true);
                                                return;
                                            }
                                            void addAndCelebrate();
                                        }}
                                    >
                                        {t('manga.detail.add')}
                                    </button>
                                )}
                                {saved && (
                                    <button
                                        type="button"
                                        className="btn"
                                        disabled={missingFromLibrary === 0}
                                        onClick={() => {
                                            void addToLibrary();
                                        }}
                                    >
                                        {t('manga.detail.addMissing', { count: missingFromLibrary })}
                                    </button>
                                )}
                            </>
                        )}
                    </div>
                    {!inLibraryPage && otherSources.length > 0 && <p className="field__hint">{t('manga.detail.inOtherSource', { sources: otherSources.join(', ') })}</p>}
                    {confirmingDuplicate && (
                        <ConfirmDialog
                            title={t('manga.detail.addDuplicate.title')}
                            message={t('manga.detail.addDuplicate.message', { title: shown.title, sources: otherSources.join(', ') })}
                            confirmLabel={t('manga.detail.addDuplicate.confirm')}
                            cancelLabel={t('manga.detail.addDuplicate.cancel')}
                            onConfirm={() => {
                                setConfirmingDuplicate(false);
                                void addAndCelebrate();
                            }}
                            onCancel={() => {
                                setConfirmingDuplicate(false);
                            }}
                        />
                    )}
                    <div className="list-order-bar">
                        <ListOrderSelect kind="chapters" itemKey={mangaListKey(manga.sourceId, manga.remoteId)} />
                    </div>
                    <ul className="episode-cards manga__chapters">
                        <IncrementalItems items={inListOrder(ordered, chapterOrder)} listKey={`manga-chapters:${mangaListKey(manga.sourceId, manga.remoteId)}`} end="li" renderItem={(chapter) => {
                            const state = chaptersByRemoteId.get(chapter.remoteId) ?? null;
                            const label = chapterLabel(chapter.name, chapter.number);
                            const read = isRead(chapter.remoteId);
                            const pageLeftOn = progress[progressKey(readingTitle, chapter.remoteId)] ?? 0;
                            const open = (): void => {
                                void openReader(
                                    readingTitle,
                                    readable,
                                    readable.findIndex((item) => {
                                        return item.remoteId === chapter.remoteId;
                                    })
                                );
                            };
                            return (
                                <li key={chapter.remoteId} className={`history__item row--link${state?.volumeOffline === true ? ' storage__item-card--offline' : ''}${read ? ' history__item--watched' : ''}`} data-testid="manga-chapter">
                                    <div className="history__main">
                                        <span className="history__title">
                                            {read && <WatchedMark label={t('manga.detail.read')} />}
                                            <RowLink label={`${t('manga.reader.read')}: ${label}`} title={label} onClick={open}>
                                                {label}
                                            </RowLink>
                                        </span>
                                        <span className="history__meta">
                                            {[chapter.scanlator, formatChapterDate(chapter.dateUploaded, language, timeZone), pageLeftOn > 0 && !read ? t('manga.detail.leftOn', { page: pageLeftOn + 1 }) : null].filter(Boolean).join(' · ')}
                                        </span>
                                    </div>
                                    <span className="anime__actions">
                                        {state && isNewChapter(state, undefined, timeZone) && <span className="badge badge--new">{t('manga.detail.new')}</span>}
                                        {state?.volumeOffline === true && <span className="badge storage__badge--warn">{t('storage.badge.offline')}</span>}
                                        {state?.fileMissing === true && state.volumeOffline !== true && <span className="badge storage__badge--warn">{t('storage.badge.missing')}</span>}
                                        {state && <span className={`badge badge--${state.status}`}>{t(chapterStatusKey(state.status))}</span>}
                                        {inLibraryPage && (
                                            <button
                                                type="button"
                                                className="btn btn--small"
                                                aria-pressed={read}
                                                aria-label={`${read ? t('manga.detail.markUnread') : t('manga.detail.markRead')}: ${label}`}
                                                onClick={() => {
                                                    markRead([progressKey(readingTitle, chapter.remoteId)], !read);
                                                }}
                                            >
                                                {read ? t('manga.detail.markUnread') : t('manga.detail.markRead')}
                                            </button>
                                        )}
                                        {inLibraryPage && fromSource.has(chapter.remoteId) && canDownload(state) && state?.status !== 'error' && state?.status !== 'cancelled' && (
                                            <button
                                                type="button"
                                                className="btn btn--small"
                                                aria-label={`${t('manga.detail.downloadChapter')}: ${label}`}
                                                onClick={() => {
                                                    void downloadChapter(chapter.remoteId);
                                                }}
                                            >
                                                {t('manga.detail.downloadChapter')}
                                            </button>
                                        )}
                                        {inLibraryPage && state && (state.status === 'error' || state.status === 'cancelled') && (
                                            <button
                                                type="button"
                                                className="btn btn--small btn--primary"
                                                aria-label={`${t('manga.jobs.retry')}: ${label}`}
                                                onClick={() => {
                                                    void retryJob(state.id);
                                                }}
                                            >
                                                {t('manga.jobs.retry')}
                                            </button>
                                        )}
                                        {inLibraryPage && state && state.status === 'paused' && (
                                            <>
                                                <button
                                                    type="button"
                                                    className="btn btn--small btn--primary"
                                                    aria-label={`${t('manga.jobs.resume')}: ${label}`}
                                                    onClick={() => {
                                                        void resumeJob(state.id);
                                                    }}
                                                >
                                                    {t('manga.jobs.resume')}
                                                </button>
                                                <ConfirmButton
                                                    className="btn btn--small btn--hot"
                                                    ariaLabel={`${t('manga.jobs.cancel')}: ${label}`}
                                                    dialog={{ title: t('confirm.jobCancel.title'), message: t('confirm.jobCancel.message'), confirmLabel: t('manga.jobs.cancel'), cancelLabel: t('confirm.back') }}
                                                    onConfirm={() => {
                                                        void cancelJob(state.id);
                                                    }}
                                                >
                                                    {t('manga.jobs.cancel')}
                                                </ConfirmButton>
                                            </>
                                        )}
                                        {inLibraryPage && state && state.status === 'incomplete' && (
                                            <button
                                                type="button"
                                                className="btn btn--small btn--primary"
                                                disabled={repairingIds.includes(state.id)}
                                                aria-label={`${t('manga.jobs.retry')}: ${label}`}
                                                onClick={() => {
                                                    void repairIncomplete(state.id);
                                                }}
                                            >
                                                {t('manga.jobs.retry')}
                                            </button>
                                        )}
                                        {inLibraryPage && state && hasChapterFile(state.status) && <MangaTranslateButton chapterId={state.id} sourceId={manga.sourceId} label={label} canRepeat />}
                                        {inLibraryPage && state && hasChapterFile(state.status) && (
                                            <ConfirmButton
                                                className="btn btn--small btn--ghost"
                                                ariaLabel={`${t('manga.library.removeDownload')}: ${label}`}
                                                dialog={{ title: t('confirm.removeDownload.title', { name: label }), message: t('confirm.removeDownload.message'), confirmLabel: t('manga.remove.confirm') }}
                                                onConfirm={() => {
                                                    void removeDownload(state.id);
                                                }}
                                            >
                                                {t('manga.library.removeDownload')}
                                            </ConfirmButton>
                                        )}
                                    </span>
                                </li>
                            );
                        }} />
                    </ul>
                </>
            )}
        </section>
    );
}
