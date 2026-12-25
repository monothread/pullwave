import { useEffect, useRef } from 'react';
import type { CutPreviewFailure } from '@shared/cut';
import type { MessageKey } from '@shared/i18n';
import { useTranslator } from '../i18n/useTranslator';
import { isModalPreview, useCutStore, type CutPreviewState } from '../store/cutStore';
import { formatClock } from './cutText';
import { LoadingMark } from './LoadingMark';
import { useRangeLimits, VideoControls } from './VideoControls';

export const PREVIEW_FAILURE_KEYS: Record<Exclude<CutPreviewFailure, 'cancelled'>, MessageKey> = {
    'no-file': 'cut.preview.error.no-file',
    invalid: 'cut.preview.error.invalid',
    'no-ffmpeg': 'cut.preview.error.no-ffmpeg',
    failed: 'cut.preview.error.failed'
};

export function previewFailureKey(error: CutPreviewFailure | null): MessageKey {
    return error === null || error === 'cancelled' ? 'cut.preview.error.failed' : PREVIEW_FAILURE_KEYS[error];
}

const NO_SUBTITLES: readonly never[] = [];

function ignoreSubtitle(): void {
    return undefined;
}

interface AudioPreviewProps {
    url: string;
    start: number;
    end: number;
    converted: boolean;
}

function AudioPreview({ url, start, end, converted }: AudioPreviewProps) {
    const audio = useRef<HTMLAudioElement | null>(null);
    const convertPreview = useCutStore((state) => {
        return state.convertPreview;
    });
    const failPreview = useCutStore((state) => {
        return state.failPreview;
    });
    const closePreview = useCutStore((state) => {
        return state.closePreview;
    });
    useRangeLimits(audio, { start, end }, closePreview);
    return (
        <audio
            ref={audio}
            src={url}
            autoPlay
            hidden
            data-testid="cut-preview-audio"
            onEnded={closePreview}
            onError={() => {
                if (converted) {
                    failPreview('failed');
                    return;
                }
                void convertPreview();
            }}
        />
    );
}

interface PreviewStageProps {
    preview: CutPreviewState;
    poster: string | undefined;
}

function PreviewStage({ preview, poster }: PreviewStageProps) {
    const t = useTranslator();
    const convertPreview = useCutStore((state) => {
        return state.convertPreview;
    });
    const video = useRef<HTMLVideoElement | null>(null);
    if (preview.status === 'failed') {
        return (
            <p className="field__warning" role="alert">
                {t(previewFailureKey(preview.error))}
            </p>
        );
    }
    if (preview.status !== 'ready' || preview.url === null) {
        return (
            <div className="cut-preview__wait">
                <LoadingMark label={t(preview.status === 'converting' ? 'cut.preview.converting' : 'cut.preview.loading')} />
            </div>
        );
    }
    return (
        <div className="player__stage">
            <video
                key={preview.url}
                ref={video}
                className="player__video"
                src={preview.url}
                poster={poster}
                autoPlay
                data-testid="cut-preview-video"
                onError={() => {
                    void convertPreview();
                }}
            />
            <VideoControls video={video} subtitles={NO_SUBTITLES} selectedSubtitle={null} onSelectSubtitle={ignoreSubtitle} range={{ start: preview.start, end: preview.end }} precision="milliseconds" />
        </div>
    );
}

export function CutPreviewPlayer() {
    const t = useTranslator();
    const preview = useCutStore((state) => {
        return state.preview;
    });
    const thumbnail = useCutStore((state) => {
        return state.thumbnail;
    });
    const closePreview = useCutStore((state) => {
        return state.closePreview;
    });
    const modalOpen = isModalPreview(preview);

    useEffect(() => {
        if (!modalOpen) {
            return undefined;
        }
        const onKeyDown = (event: KeyboardEvent): void => {
            if (event.key === 'Escape') {
                closePreview();
            }
        };
        window.addEventListener('keydown', onKeyDown);
        return () => {
            window.removeEventListener('keydown', onKeyDown);
        };
    }, [modalOpen, closePreview]);

    if (preview === null) {
        return null;
    }
    if (preview.mode === 'audio') {
        if (preview.status !== 'ready' || preview.url === null) {
            return null;
        }
        return <AudioPreview key={`${preview.url}:${String(preview.rowId)}`} url={preview.url} start={preview.start} end={preview.end} converted={preview.converted} />;
    }
    const title = t('cut.preview.title', { number: preview.number, start: formatClock(preview.segment.start), end: formatClock(preview.segment.end) });
    const poster = thumbnail?.status === 'ready' ? thumbnail.url : undefined;
    return (
        <div className="player cut-preview" role="dialog" aria-modal="true" aria-label={title}>
            <div className="player__box">
                <header className="job__head">
                    <h2 className="player__title">{title}</h2>
                    <span className="anime__actions">
                        {preview.converted && <span className="badge badge--waiting">{t('cut.preview.convertedBadge')}</span>}
                        <button type="button" className="btn btn--small btn--hot" autoFocus onClick={closePreview}>
                            {t('cut.preview.close')}
                        </button>
                    </span>
                </header>
                <PreviewStage preview={preview} poster={poster} />
            </div>
        </div>
    );
}
