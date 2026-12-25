import { useEffect } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { MessageKey } from '@shared/i18n';
import type { CutRun, CutSegmentState, CutSegmentStatus } from '@shared/cut';
import { useTranslator } from '../i18n/useTranslator';
import { useAppStore } from '../store/appStore';
import { useCutStore, type CutThumbnail } from '../store/cutStore';
import { ConfirmButton } from './ConfirmButton';
import { CutPreviewPlayer, previewFailureKey } from './CutPreviewPlayer';
import { checkRow, formatClock, problemKey, segmentsToCut } from './cutText';
import { TextField, ToggleField } from './fields';
import { LoadingMark } from './LoadingMark';
import { PercentProgressBar, useFileDrop } from './mediaToolHelpers';

const STATUS_KEYS: Record<CutSegmentStatus, MessageKey> = {
    waiting: 'cut.status.waiting',
    cutting: 'cut.status.cutting',
    done: 'cut.status.done',
    error: 'cut.status.error',
    cancelled: 'cut.status.cancelled'
};

const CHOOSE_ERROR_KEYS = {
    unreadable: 'cut.error.unreadable',
    'no-ffmpeg': 'cut.error.no-ffmpeg',
    dropped: 'cut.error.dropped'
} as const satisfies Record<string, MessageKey>;

const STATUS_BADGES: Record<CutSegmentStatus, string> = {
    waiting: 'badge--waiting',
    cutting: 'badge--running',
    done: 'badge--done',
    error: 'badge--error',
    cancelled: 'badge--cancelled'
};

interface PartRowProps {
    state: CutSegmentState;
    number: number;
}

function PartRow({ state, number }: PartRowProps) {
    const t = useTranslator();
    const title = t('cut.part', { number, start: formatClock(state.segment.start), end: formatClock(state.segment.end) });
    return (
        <li className="cut__part" data-testid="cut-part">
            <div className="cut__part-head">
                <span className="cut__part-title">{title}</span>
                <span className={`badge ${STATUS_BADGES[state.status]}`}>{t(STATUS_KEYS[state.status])}</span>
            </div>
            {state.status === 'cutting' && <PercentProgressBar percent={state.percent} label={t('cut.progressLabel', { number })} />}
            {state.status === 'waiting' && (
                <div className="progress progress--waiting" role="progressbar" aria-label={t('cut.waitingLabel', { number })}>
                    <div className="progress__bar" />
                </div>
            )}
            {state.status === 'error' && state.error !== null && (
                <p className="field__warning" role="alert">
                    {state.error}
                </p>
            )}
        </li>
    );
}

function summary(run: CutRun, t: ReturnType<typeof useTranslator>): string {
    const done = run.segments.filter((part) => {
        return part.status === 'done';
    }).length;
    const failed = run.segments.filter((part) => {
        return part.status === 'error';
    }).length;
    if (run.status === 'running') {
        return t('cut.run.progress', { done, total: run.segments.length });
    }
    if (run.status === 'cancelled') {
        return t('cut.run.cancelled', { done, total: run.segments.length });
    }
    return failed > 0 ? t('cut.run.failed', { done, failed }) : t('cut.run.done', { count: done });
}

interface CutThumbProps {
    thumbnail: CutThumbnail | null;
    kind: 'video' | 'audio';
}

function CutThumb({ thumbnail, kind }: CutThumbProps) {
    const t = useTranslator();
    if (thumbnail?.status === 'ready') {
        return <img className="cut__thumb" src={thumbnail.url} alt={t('cut.thumbnail')} data-testid="cut-thumb" />;
    }
    const loading = thumbnail?.status === 'loading';
    return (
        <span className={`cut__thumb cut__thumb--empty${loading ? ' cut__thumb--loading' : ''}`} data-testid="cut-thumb" aria-hidden="true">
            {!loading && (kind === 'audio' ? '♫' : '▶')}
        </span>
    );
}

export interface CutPanelProps {
    skipInit?: boolean;
}

export function CutPanel({ skipInit = false }: CutPanelProps) {
    const t = useTranslator();
    const downloadDir = useAppStore((state) => {
        return state.settings.downloadDir;
    });
    const audioFormat = useAppStore((state) => {
        return state.settings.audioFormat;
    });
    const { media, choosing, chooseError, rows, audioOnly, starting, startError, cancelling, run, thumbnail, audioPreview } = useCutStore(
        useShallow((state) => {
            return {
                media: state.media,
                choosing: state.choosing,
                chooseError: state.chooseError,
                rows: state.rows,
                audioOnly: state.audioOnly,
                starting: state.starting,
                startError: state.startError,
                cancelling: state.cancelling,
                run: state.run,
                thumbnail: state.thumbnail,
                audioPreview: state.preview?.mode === 'audio' ? state.preview : null
            };
        })
    );
    const init = useCutStore((state) => {
        return state.init;
    });
    const choose = useCutStore((state) => {
        return state.choose;
    });
    const addRow = useCutStore((state) => {
        return state.addRow;
    });
    const updateRow = useCutStore((state) => {
        return state.updateRow;
    });
    const removeRow = useCutStore((state) => {
        return state.removeRow;
    });
    const setAudioOnly = useCutStore((state) => {
        return state.setAudioOnly;
    });
    const start = useCutStore((state) => {
        return state.start;
    });
    const cancel = useCutStore((state) => {
        return state.cancel;
    });
    const openPath = useCutStore((state) => {
        return state.openPath;
    });
    const rejectDrop = useCutStore((state) => {
        return state.rejectDrop;
    });
    const openPreview = useCutStore((state) => {
        return state.openPreview;
    });
    const closePreview = useCutStore((state) => {
        return state.closePreview;
    });
    const clear = useCutStore((state) => {
        return state.clear;
    });

    useEffect(() => {
        return () => {
            if (useCutStore.getState().preview?.mode === 'audio') {
                useCutStore.getState().closePreview();
            }
        };
    }, []);

    useEffect(() => {
        if (skipInit) {
            return;
        }
        let unsubscribe: (() => void) | null = null;
        let stopped = false;
        void init().then((stop) => {
            if (stopped) {
                stop();
                return;
            }
            unsubscribe = stop;
        });
        return () => {
            stopped = true;
            unsubscribe?.();
        };
    }, [init, skipInit]);

    const running = run?.status === 'running';
    const busy = choosing || starting || running;

    const { dragging, onDragEnter, onDragOver, onDragLeave, onDrop } = useFileDrop(busy, (files) => {
        const file = files[0];
        if (file === undefined) {
            return;
        }
        const path = window.api.cut.pathForFile(file);
        if (path === '') {
            rejectDrop();
            return;
        }
        void openPath(path);
    });
    const segments = media === null ? null : segmentsToCut(rows, media.durationSeconds);
    const firstFile = run?.segments.find((part) => {
        return part.outputPath !== null;
    })?.outputPath;

    return (
        <section
            className={`cut panel${dragging ? ' cut--dragging' : ''}`}
            aria-label={t('cut.aria')}
            onDragEnter={onDragEnter}
            onDragOver={onDragOver}
            onDragLeave={onDragLeave}
            onDrop={onDrop}
        >
            {dragging && (
                <div className={`cut__drop${busy ? ' cut__drop--busy' : ''}`} data-testid="cut-drop" aria-hidden="true">
                    {t(busy ? 'cut.drop.busy' : 'cut.drop.overlay')}
                </div>
            )}
            <p className="section-label">{t('cut.title')}</p>
            <p className="field__hint">{t('cut.hint')}</p>
            <p className="field__hint">{t('cut.drop.hint')}</p>
            <div className="cut__file">
                <button type="button" className="btn btn--primary" disabled={busy} onClick={() => { void choose(); }}>
                    {media === null ? t('cut.choose') : t('cut.change')}
                </button>
                {choosing && <LoadingMark label={t('cut.reading')} />}
                {media !== null && !choosing && (
                    <>
                        <CutThumb thumbnail={thumbnail} kind={media.kind} />
                        <strong className="cut__name" title={media.path}>
                            {media.name + media.extension}
                        </strong>
                        <span className="badge badge--done">{t(media.kind === 'video' ? 'cut.kind.video' : 'cut.kind.audio')}</span>
                        <span className="history__meta">{t('cut.duration', { duration: formatClock(media.durationSeconds) })}</span>
                        <ConfirmButton
                            className="btn btn--small btn--hot cut__clear"
                            disabled={busy}
                            dialog={{ title: t('cut.clear.title'), message: t('cut.clear.message'), confirmLabel: t('cut.clear.confirm') }}
                            onConfirm={() => {
                                void clear();
                            }}
                        >
                            {t('cut.clear')}
                        </ConfirmButton>
                    </>
                )}
            </div>
            {chooseError !== null && !choosing && (
                <p className="field__warning" role="alert">
                    {t(CHOOSE_ERROR_KEYS[chooseError])}
                </p>
            )}
            {media !== null && (
                <>
                    <p className="section-label">{t('cut.segments')}</p>
                    <ul className="cut__segments">
                        {rows.map((row, index) => {
                            const checked = checkRow(row, media.durationSeconds);
                            const number = index + 1;
                            const rowPreview = audioPreview?.rowId === row.id ? audioPreview : null;
                            const audioActive = rowPreview !== null && rowPreview.status !== 'failed';
                            const audioBusy = rowPreview !== null && (rowPreview.status === 'loading' || rowPreview.status === 'converting');
                            const previewLabel = t(audioActive ? 'cut.segment.stop' : 'cut.segment.play', { number });
                            return (
                                <li key={row.id} className="cut__segment" data-testid="cut-segment">
                                    <TextField
                                        label={t('cut.segment.start', { number })}
                                        value={row.start}
                                        placeholder={t('cut.placeholder')}
                                        disabled={busy}
                                        onChange={(start) => {
                                            updateRow(row.id, { start });
                                        }}
                                    />
                                    <TextField
                                        label={t('cut.segment.end', { number })}
                                        value={row.end}
                                        placeholder={t('cut.placeholder')}
                                        disabled={busy}
                                        onChange={(end) => {
                                            updateRow(row.id, { end });
                                        }}
                                    />
                                    <button
                                        type="button"
                                        className="btn btn--small cut__play"
                                        disabled={!audioActive && checked.segment === null}
                                        aria-label={previewLabel}
                                        title={previewLabel}
                                        aria-busy={audioBusy || undefined}
                                        onClick={() => {
                                            if (audioActive) {
                                                closePreview();
                                                return;
                                            }
                                            void openPreview(row.id);
                                        }}
                                    >
                                        {audioActive ? '■' : '▶'}
                                    </button>
                                    <span className="cut__length">{checked.segment === null ? '' : t('cut.segment.length', { length: formatClock(checked.segment.end - checked.segment.start) })}</span>
                                    <button
                                        type="button"
                                        className="btn btn--small"
                                        disabled={busy}
                                        aria-label={t('cut.segment.remove', { number })}
                                        onClick={() => {
                                            removeRow(row.id);
                                        }}
                                    >
                                        ✕
                                    </button>
                                    {checked.problem !== null && (
                                        <p className="field__warning cut__problem" role="alert">
                                            {t(problemKey(checked.problem), { duration: formatClock(media.durationSeconds) })}
                                        </p>
                                    )}
                                    {rowPreview?.status === 'converting' && (
                                        <div className="cut__problem">
                                            <LoadingMark label={t('cut.preview.converting')} />
                                        </div>
                                    )}
                                    {rowPreview?.status === 'failed' && (
                                        <p className="field__warning cut__problem" role="alert">
                                            {t(previewFailureKey(rowPreview.error))}
                                        </p>
                                    )}
                                </li>
                            );
                        })}
                    </ul>
                    <div className="cut__actions">
                        <button type="button" className="btn btn--small" disabled={busy} onClick={addRow}>
                            {t('cut.segment.add')}
                        </button>
                    </div>
                    {media.kind === 'video' && (
                        <ToggleField label={t('cut.audioOnly')} checked={audioOnly} hint={t('cut.audioOnly.hint', { format: audioFormat })} onChange={setAudioOnly} />
                    )}
                    <p className="field__hint">{t('cut.output', { folder: `${downloadDir}/${media.name} - cuts` })}</p>
                    {startError !== null && (
                        <p className="field__warning" role="alert">
                            {t(`cut.start.error.${startError}`)}
                        </p>
                    )}
                    <div className="cut__actions">
                        <button type="button" className="btn btn--primary" disabled={busy || segments === null} onClick={() => { void start(); }}>
                            {t('cut.start')}
                        </button>
                        {starting && <LoadingMark label={t('cut.starting')} />}
                        {running && !cancelling && (
                            <button type="button" className="btn btn--hot" onClick={() => { void cancel(); }}>
                                {t('cut.cancel')}
                            </button>
                        )}
                        {running && cancelling && <LoadingMark label={t('cut.cancelling')} />}
                    </div>
                </>
            )}
            {run !== null && (
                <>
                    <p className="section-label" role="status">
                        {summary(run, t)}
                    </p>
                    <ul className="cut__parts">
                        {run.segments.map((state, index) => {
                            return <PartRow key={index} state={state} number={index + 1} />;
                        })}
                    </ul>
                    {run.status !== 'running' && firstFile != null && (
                        <div className="cut__actions">
                            <button
                                type="button"
                                className="btn btn--small"
                                onClick={() => {
                                    void window.api.showItemInFolder(firstFile);
                                }}
                            >
                                {t('cut.run.openFolder')}
                            </button>
                        </div>
                    )}
                </>
            )}
            <CutPreviewPlayer />
        </section>
    );
}
