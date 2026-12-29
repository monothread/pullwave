import { useEffect, useMemo, useRef, useState } from 'react';
import { ankiMediaCacheKey, type AnkiMinedNote, type AnkiMinedNoteMediaRef } from '@shared/anki';
import { useTranslator } from '../i18n/useTranslator';
import { createAudioBlobUrl } from './ankiCard';
import { AnkiPopupShell, type AnkiPopupPosition } from './AnkiPopupShell';

interface AnkiMinedCardPopupProps {
    expression: string;
    ankiOffline?: boolean;
    position?: AnkiPopupPosition | null;
    onPositionChange?: (position: AnkiPopupPosition | null) => void;
    onMineAgain: () => void;
    onClose: () => void;
}

interface LoadedMediaEntry {
    url: string | null;
    isBlobUrl: boolean;
}

type MediaLookupEntry = LoadedMediaEntry | 'missing';

interface NotesState {
    key: string;
    loading: boolean;
    notes: AnkiMinedNote[];
    error: 'offline' | 'failed' | null;
}

const MAX_CONCURRENT_MEDIA_FETCHES = 3;

function revokeLoadedMediaUrls(cache: Readonly<Record<string, MediaLookupEntry>>): void {
    for (const entry of Object.values(cache)) {
        if (entry !== 'missing' && entry.isBlobUrl && entry.url !== null) {
            URL.revokeObjectURL(entry.url);
        }
    }
}

export function AnkiMinedCardPopup({
    expression,
    ankiOffline = false,
    position,
    onPositionChange,
    onMineAgain,
    onClose
}: AnkiMinedCardPopupProps) {
    const t = useTranslator();
    const [notesState, setNotesState] = useState<NotesState>({ key: expression, loading: true, notes: [], error: null });
    const [selectedIndex, setSelectedIndex] = useState(0);
    const [mediaCache, setMediaCache] = useState<Readonly<Record<string, MediaLookupEntry>>>({});
    const mountedRef = useRef(true);
    const mediaCacheRef = useRef<Readonly<Record<string, MediaLookupEntry>>>({});
    const inFlightMediaRef = useRef<Set<string>>(new Set());
    const expressionRef = useRef(expression);
    const expressionEpochRef = useRef(0);
    const noteEpochRef = useRef(0);

    useEffect(() => {
        mediaCacheRef.current = mediaCache;
    }, [mediaCache]);

    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            revokeLoadedMediaUrls(mediaCacheRef.current);
        };
    }, []);

    useEffect(() => {
        if (expressionRef.current !== expression) {
            expressionRef.current = expression;
            expressionEpochRef.current += 1;
            noteEpochRef.current += 1;
            revokeLoadedMediaUrls(mediaCacheRef.current);
            inFlightMediaRef.current.clear();
            mediaCacheRef.current = {};
        }
        let active = true;
        void Promise.resolve().then(() => {
            if (active) {
                setMediaCache((current) => {
                    return Object.keys(current).length === 0 ? current : {};
                });
            }
        });
        void window.api.anki
            .minedNotes({ expression })
            .then((response) => {
                if (!active) {
                    return;
                }
                if (!response.ok) {
                    setNotesState({
                        key: expression,
                        loading: false,
                        notes: [],
                        error: response.error.code === 'connection' ? 'offline' : 'failed'
                    });
                    return;
                }
                setSelectedIndex(0);
                setMediaCache((current) => {
                    return Object.keys(current).length === 0 ? current : {};
                });
                setNotesState({ key: expression, loading: false, notes: response.notes, error: null });
            })
            .catch(() => {
                if (active) {
                    setNotesState({ key: expression, loading: false, notes: [], error: 'offline' });
                }
            });
        return () => {
            active = false;
        };
    }, [expression]);

    const loading = notesState.key !== expression || notesState.loading;
    const notes = notesState.key === expression ? notesState.notes : [];
    const error = notesState.key === expression ? notesState.error : null;
    const safeIndex = notes.length === 0 ? 0 : Math.min(selectedIndex, notes.length - 1);
    const activeNote = notes[safeIndex] ?? null;

    useEffect(() => {
        noteEpochRef.current += 1;
        if (activeNote === null || activeNote.media.length === 0) {
            return;
        }
        const pending: AnkiMinedNoteMediaRef[] = [];
        for (const ref of activeNote.media) {
            const key = ankiMediaCacheKey(ref.kind, ref.filename);
            if (!inFlightMediaRef.current.has(key) && !Object.hasOwn(mediaCacheRef.current, key)) {
                inFlightMediaRef.current.add(key);
                pending.push(ref);
            }
        }
        if (pending.length === 0) {
            return;
        }
        const fetchEpoch = expressionEpochRef.current;
        const fetchNoteEpoch = noteEpochRef.current;
        let nextIndex = 0;
        const workerCount = Math.min(MAX_CONCURRENT_MEDIA_FETCHES, pending.length);
        const runWorker = async (): Promise<void> => {
            while (
                nextIndex < pending.length &&
                mountedRef.current &&
                expressionEpochRef.current === fetchEpoch &&
                noteEpochRef.current === fetchNoteEpoch
            ) {
                const ref = pending[nextIndex] as AnkiMinedNoteMediaRef;
                nextIndex += 1;
                const key = ankiMediaCacheKey(ref.kind, ref.filename);
                try {
                    const response = await window.api.anki.mediaFile({ filename: ref.filename });
                    if (mountedRef.current && expressionEpochRef.current === fetchEpoch) {
                        const existing = Object.hasOwn(mediaCacheRef.current, key) ? mediaCacheRef.current[key] : undefined;
                        if (existing !== undefined && existing !== 'missing' && existing.isBlobUrl && existing.url !== null) {
                            URL.revokeObjectURL(existing.url);
                        }
                        const value: MediaLookupEntry = response.ok
                            ? ref.kind === 'audio'
                                ? {
                                      url: createAudioBlobUrl(response.data, response.mime),
                                      isBlobUrl: true
                                  }
                                : {
                                      url: `data:${response.mime};base64,${response.data}`,
                                      isBlobUrl: false
                                  }
                            : 'missing';
                        mediaCacheRef.current = { ...mediaCacheRef.current, [key]: value };
                        setMediaCache(mediaCacheRef.current);
                    }
                } catch {
                    if (mountedRef.current && expressionEpochRef.current === fetchEpoch) {
                        const existing = Object.hasOwn(mediaCacheRef.current, key) ? mediaCacheRef.current[key] : undefined;
                        if (existing !== undefined && existing !== 'missing' && existing.isBlobUrl && existing.url !== null) {
                            URL.revokeObjectURL(existing.url);
                        }
                        mediaCacheRef.current = { ...mediaCacheRef.current, [key]: 'missing' };
                        setMediaCache(mediaCacheRef.current);
                    }
                } finally {
                    if (expressionEpochRef.current === fetchEpoch) {
                        inFlightMediaRef.current.delete(key);
                    }
                }
            }
            if (expressionEpochRef.current === fetchEpoch && nextIndex < pending.length) {
                for (let remaining = nextIndex; remaining < pending.length; remaining += 1) {
                    const skipped = pending[remaining] as AnkiMinedNoteMediaRef;
                    inFlightMediaRef.current.delete(ankiMediaCacheKey(skipped.kind, skipped.filename));
                }
            }
        };
        for (let worker = 0; worker < workerCount; worker += 1) {
            void runWorker();
        }
    }, [activeNote, expression]);

    const imageMedia = useMemo(() => {
        if (activeNote === null) {
            return [];
        }
        return activeNote.media
            .filter((ref) => {
                return ref.kind === 'image';
            })
            .map((ref) => {
                const key = ankiMediaCacheKey(ref.kind, ref.filename);
                return { ref, entry: Object.hasOwn(mediaCache, key) ? (mediaCache[key] ?? null) : null };
            });
    }, [activeNote, mediaCache]);

    const audioMedia = useMemo(() => {
        if (activeNote === null) {
            return [];
        }
        return activeNote.media
            .filter((ref) => {
                return ref.kind === 'audio';
            })
            .map((ref) => {
                const key = ankiMediaCacheKey(ref.kind, ref.filename);
                const entry = Object.hasOwn(mediaCache, key) ? (mediaCache[key] ?? null) : null;
                const url = entry !== null && entry !== 'missing' ? entry.url : null;
                return { ref, entry, url };
            });
    }, [activeNote, mediaCache]);

    const header = (
        <>
            <div className="player__anki-word-wrap">
                <span className="player__anki-word">{activeNote?.expression || expression}</span>
                {activeNote !== null && activeNote.reading.length > 0 && (
                    <span className="player__anki-reading">{activeNote.reading}</span>
                )}
                <span className="player__anki-status-badge player__anki-mined-badge">{t('anki.mined.badge')}</span>
            </div>
            <button
                type="button"
                className="btn btn--small player__anki-close"
                aria-label={t('anki.popup.close')}
                onClick={onClose}
            >
                ✕
            </button>
        </>
    );

    const hasMeta =
        activeNote !== null &&
        (activeNote.frequency.length > 0 || activeNote.pitch.length > 0 || activeNote.modelName.length > 0 || notes.length > 1);

    return (
        <AnkiPopupShell
            ariaLabel={t('anki.mined.title')}
            testId="anki-mined-popup"
            position={position}
            onPositionChange={onPositionChange}
            onClose={onClose}
            header={header}
        >
            <div className="player__anki-body">
                {hasMeta && activeNote !== null && (
                    <div className="player__anki-meta">
                        {notes.length > 1 && (
                            <div className="player__anki-pager" role="group" aria-label={t('anki.mined.pager')}>
                                <button
                                    type="button"
                                    className="btn btn--small"
                                    aria-label={t('anki.mined.previous')}
                                    disabled={safeIndex <= 0}
                                    onClick={() => {
                                        setSelectedIndex((current) => {
                                            return Math.max(0, current - 1);
                                        });
                                    }}
                                >
                                    ‹
                                </button>
                                <span
                                    className="player__anki-chip"
                                    role="status"
                                    aria-live="polite"
                                    data-testid="anki-mined-counter"
                                >
                                    {t('anki.mined.counter', { current: safeIndex + 1, total: notes.length })}
                                </span>
                                <button
                                    type="button"
                                    className="btn btn--small"
                                    aria-label={t('anki.mined.next')}
                                    disabled={safeIndex >= notes.length - 1}
                                    onClick={() => {
                                        setSelectedIndex((current) => {
                                            return Math.min(notes.length - 1, current + 1);
                                        });
                                    }}
                                >
                                    ›
                                </button>
                            </div>
                        )}
                        {activeNote.frequency.length > 0 && (
                            <span className="player__anki-chip">{`${t('anki.field.frequency')}: ${activeNote.frequency}`}</span>
                        )}
                        {activeNote.pitch.length > 0 && <span className="player__anki-chip">{activeNote.pitch}</span>}
                        {activeNote.modelName.length > 0 && <span className="player__anki-chip">{activeNote.modelName}</span>}
                    </div>
                )}

                {loading && (
                    <p className="player__anki-status" role="status">
                        {t('anki.mined.loading')}
                    </p>
                )}

                {!loading && (error === 'offline' || (error === null && ankiOffline && activeNote === null)) && (
                    <p className="field__warning player__anki-status" role="status">
                        {t('anki.mined.offline')}
                    </p>
                )}

                {!loading && error === 'failed' && (
                    <p className="field__warning player__anki-status" role="status">
                        {t('anki.mined.loadFailed')}
                    </p>
                )}

                {!loading && error === null && !ankiOffline && activeNote === null && (
                    <p className="field__warning player__anki-status" role="status">
                        {t('anki.mined.notFound')}
                    </p>
                )}

                {!loading && activeNote !== null && (
                    <>
                        {activeNote.sentence.length > 0 && (
                            <p className="player__anki-translation" data-testid="anki-mined-sentence">
                                {activeNote.sentence}
                            </p>
                        )}
                        {activeNote.sentenceTranslation.length > 0 && (
                            <p className="player__anki-status" data-testid="anki-mined-sentence-translation">
                                {activeNote.sentenceTranslation}
                            </p>
                        )}
                        {activeNote.meaning.length > 0 && (
                            <p className="player__anki-mined-text" data-testid="anki-mined-meaning">
                                {activeNote.meaning}
                            </p>
                        )}
                        {activeNote.note.length > 0 && (
                            <p className="player__anki-note" data-testid="anki-mined-note">
                                {activeNote.note}
                            </p>
                        )}
                        {activeNote.fields.map((field) => {
                            return (
                                <div key={field.name} className="player__anki-mined-field">
                                    <span className="player__anki-audio-label">{field.name}</span>
                                    <span className="player__anki-mined-text">{field.value}</span>
                                </div>
                            );
                        })}
                        {(imageMedia.length > 0 || audioMedia.length > 0) && (
                            <div className="player__anki-media">
                                {imageMedia.map(({ ref, entry }) => {
                                    if (entry === null) {
                                        return (
                                            <div key={ref.filename} className="player__anki-image-item">
                                                <span className="player__anki-audio-label">{ref.fieldName}</span>
                                                <span className="player__anki-status">{t('anki.mined.mediaLoading')}</span>
                                            </div>
                                        );
                                    }
                                    if (entry === 'missing' || entry.url === null) {
                                        return (
                                            <div key={ref.filename} className="player__anki-image-item">
                                                <span className="player__anki-audio-label">{ref.fieldName}</span>
                                                <span className="player__anki-status">{t('anki.mined.mediaUnavailable')}</span>
                                            </div>
                                        );
                                    }
                                    return (
                                        <img
                                            key={ref.filename}
                                            src={entry.url}
                                            alt={ref.fieldName}
                                            className="player__anki-thumb"
                                        />
                                    );
                                })}
                                {audioMedia.length > 0 && (
                                    <div className="player__anki-audio-wrap">
                                        {audioMedia.map(({ ref, entry, url }) => {
                                            return (
                                                <div key={ref.filename} className="player__anki-audio-item">
                                                    <span className="player__anki-audio-label">{ref.fieldName}</span>
                                                    {entry === null && (
                                                        <span className="player__anki-status">{t('anki.mined.mediaLoading')}</span>
                                                    )}
                                                    {entry !== null && entry !== 'missing' && url !== null && (
                                                        <audio
                                                            controls
                                                            controlsList="nodownload noplaybackrate"
                                                            aria-label={ref.fieldName}
                                                            preload="metadata"
                                                            src={url}
                                                            className="player__anki-audio"
                                                        />
                                                    )}
                                                    {(entry === 'missing' || (entry !== null && url === null)) && (
                                                        <span className="player__anki-status">{t('anki.mined.mediaUnavailable')}</span>
                                                    )}
                                                </div>
                                            );
                                        })}
                                    </div>
                                )}
                            </div>
                        )}
                        {activeNote.source.length > 0 && (
                            <span className="player__anki-status" data-testid="anki-mined-source">
                                {activeNote.source}
                            </span>
                        )}
                        {activeNote.tags.length > 0 && (
                            <div className="player__anki-meta" role="list" aria-label={t('anki.mined.tags')}>
                                {activeNote.tags.map((tag) => {
                                    return (
                                        <span key={tag} role="listitem" className="player__anki-chip">
                                            {tag}
                                        </span>
                                    );
                                })}
                            </div>
                        )}
                    </>
                )}
            </div>

            <div className="player__anki-actions player__anki-actions--single">
                <button type="button" className="btn btn--small btn--hot" onClick={onMineAgain}>
                    {t('anki.mined.mineAgain')}
                </button>
            </div>
        </AnkiPopupShell>
    );
}
