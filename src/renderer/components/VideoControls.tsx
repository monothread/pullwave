import { useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { useFullscreenIdle } from '../hooks/useFullscreenIdle';
import { useHighSubtitle } from '../hooks/useHighSubtitle';
import { useSubtitleOffset } from '../hooks/useSubtitleOffset';
import { useSubtitleStyle } from '../hooks/useSubtitleStyle';
import { useSeekPreview } from '../hooks/useSeekPreview';
import { useVideoBuffer } from '../hooks/useVideoBuffer';
import { useTranslator } from '../i18n/useTranslator';
import { useStorageStore } from '../store/storageStore';
import { seekHover, type SeekHover } from './seekHover';
import { hasPlayerSettings, PlayerSettings, type AutoNextSetting, type SubtitleManagerSetting, type SubtitleOption } from './PlayerSettings';
import { SubtitleManagerDialog } from './SubtitleManagerDialog';
import { clamp, SEEK_STEP_SECONDS, shortcutOf, skipFlashOf, VOLUME_STEP, type PlayerShortcut, type SkipFlashDirection } from './playerShortcuts';
import { atRangeEnd, mediaTimeOf, outsideRange, rangeLength, timeInRange, type PlaybackRange } from './playbackRange';
import { PlayerIcon, type PlayerIconName } from './PlayerIcon';
import { previewSecondOf, type SeekPreviewSource } from './seekPreview';
import { SeekPreviewThumb } from './SeekPreviewThumb';
import { formatSubtitleOffset } from './subtitleOffset';

export type { SubtitleOption } from './PlayerSettings';

interface VideoControlsProps {
    video: RefObject<HTMLVideoElement | null>;
    subtitles: readonly SubtitleOption[];
    selectedSubtitle: string | null;
    onSelectSubtitle: (id: string | null) => void;
    hideNativeSubtitle?: boolean;
    overlayOpen?: boolean;
    range?: PlaybackRange;
    precision?: 'seconds' | 'milliseconds';
    seekStepSeconds?: number;
    autoNext?: AutoNextSetting;
    subtitleManager?: SubtitleManagerSetting;
    preview?: SeekPreviewSource;
}

interface PlaybackState {
    paused: boolean;
    currentTime: number;
    duration: number;
    volume: number;
    muted: boolean;
}

const INITIAL_STATE: PlaybackState = { paused: true, currentTime: 0, duration: 0, volume: 1, muted: false };
const DOUBLE_CLICK_WAIT_MS = 250;
const SYNC_EVENTS = ['play', 'pause', 'timeupdate', 'durationchange', 'loadedmetadata', 'volumechange', 'seeked', 'ended'];

function formatHms(totalSeconds: number): string {
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const rest = String(totalSeconds % 60).padStart(2, '0');
    if (hours > 0) {
        return `${hours}:${String(minutes).padStart(2, '0')}:${rest}`;
    }
    return `${minutes}:${rest}`;
}

export function formatClock(seconds: number): string {
    if (!Number.isFinite(seconds) || seconds < 0) {
        return '0:00';
    }
    return formatHms(Math.floor(seconds));
}

export function formatClockWithMilliseconds(seconds: number): string {
    if (!Number.isFinite(seconds) || seconds < 0) {
        return '0:00.000';
    }
    const totalMs = Math.round(seconds * 1000);
    const ms = String(totalMs % 1000).padStart(3, '0');
    return `${formatHms(Math.floor(totalMs / 1000))}.${ms}`;
}

interface CenterFlash {
    kind: 'play' | 'pause';
    id: number;
}

interface VolumeBubble {
    percent: number;
    id: number;
}

interface SkipFlash extends SkipFlashDirection {
    seconds: number;
    id: number;
}

interface OffsetBubble {
    trackId: string | null;
    offset: number;
    id: number;
}

function volumeIconOf(silent: boolean, volume: number): PlayerIconName {
    if (silent) {
        return 'mute';
    }
    return volume < 0.5 ? 'volume-low' : 'volume';
}

function readState(element: HTMLVideoElement): PlaybackState {
    return {
        paused: element.paused,
        currentTime: element.currentTime,
        duration: Number.isFinite(element.duration) ? element.duration : 0,
        volume: element.volume,
        muted: element.muted
    };
}

function setCurrentTime(element: HTMLMediaElement, seconds: number): void {
    element.currentTime = seconds;
}

function setVolume(element: HTMLVideoElement, value: number): void {
    element.volume = value;
    element.muted = value === 0;
}

function toggleMuted(element: HTMLVideoElement): void {
    element.muted = !element.muted;
}

function togglePlayback(element: HTMLVideoElement): void {
    if (element.paused) {
        void element.play().catch(() => {
            return undefined;
        });
    } else {
        element.pause();
    }
}

function steppedVolume(value: number): number {
    return Math.round(clamp(value, 0, 1) * 100) / 100;
}

type MediaShortcut = Exclude<PlayerShortcut, 'subtitle-earlier' | 'subtitle-later'>;

function runShortcut(element: HTMLVideoElement, shortcut: MediaShortcut, range: PlaybackRange | undefined, seekStepSeconds: number): void {
    const duration = Number.isFinite(element.duration) ? element.duration : 0;
    const first = range?.start ?? 0;
    const last = range?.end ?? duration;
    const volume = element.muted ? 0 : element.volume;
    switch (shortcut) {
        case 'toggle-play':
            togglePlayback(element);
            return;
        case 'seek-forward':
            setCurrentTime(element, clamp(element.currentTime + seekStepSeconds, first, last));
            return;
        case 'seek-backward':
            setCurrentTime(element, clamp(element.currentTime - seekStepSeconds, first, last));
            return;
        case 'volume-up':
            setVolume(element, steppedVolume(volume + VOLUME_STEP));
            return;
        case 'volume-down':
            setVolume(element, steppedVolume(volume - VOLUME_STEP));
            return;
    }
}

function toggleStageFullscreen(element: HTMLVideoElement): void {
    const stage = element.parentElement;
    if (!stage) {
        return;
    }
    if (document.fullscreenElement) {
        void document.exitFullscreen();
    } else {
        void stage.requestFullscreen();
    }
}

function setTrackMode(track: TextTrack, mode: TextTrackMode): void {
    track.mode = mode;
}

function progressStyle(percent: number): CSSProperties {
    return { '--progress': `${percent}%` } as CSSProperties;
}

export function useRangeLimits(media: RefObject<HTMLMediaElement | null>, range: PlaybackRange | undefined, onRangeEnd?: () => void): void {
    const start = range?.start;
    const end = range?.end;
    const onRangeEndRef = useRef(onRangeEnd);
    useEffect(() => {
        onRangeEndRef.current = onRangeEnd;
    }, [onRangeEnd]);
    useEffect(() => {
        const element = media.current;
        if (!element || start === undefined || end === undefined) {
            return undefined;
        }
        const part: PlaybackRange = { start, end };
        const toStart = (): void => {
            setCurrentTime(element, start);
        };
        const onTimeUpdate = (): void => {
            if (!element.paused && atRangeEnd(element.currentTime, part)) {
                element.pause();
                setCurrentTime(element, end);
                onRangeEndRef.current?.();
            }
        };
        const onPlay = (): void => {
            if (outsideRange(element.currentTime, part)) {
                toStart();
            }
        };
        if (element.readyState >= 1) {
            toStart();
        }
        element.addEventListener('loadedmetadata', toStart);
        element.addEventListener('timeupdate', onTimeUpdate);
        element.addEventListener('play', onPlay);
        return () => {
            element.removeEventListener('loadedmetadata', toStart);
            element.removeEventListener('timeupdate', onTimeUpdate);
            element.removeEventListener('play', onPlay);
        };
    }, [media, start, end]);
}

export function VideoControls({ video, subtitles, selectedSubtitle, onSelectSubtitle, hideNativeSubtitle = false, overlayOpen = false, range, precision = 'seconds', seekStepSeconds = SEEK_STEP_SECONDS, autoNext, subtitleManager, preview }: VideoControlsProps) {
    const t = useTranslator();
    const [state, setState] = useState<PlaybackState>(INITIAL_STATE);
    const subtitleStyle = useSubtitleStyle(video);
    const subtitleOffset = useSubtitleOffset(video, selectedSubtitle);
    const highSubtitle = useHighSubtitle(video, selectedSubtitle);
    const [settingsOpen, setSettingsOpen] = useState(false);
    const [managerOpen, setManagerOpen] = useState(false);
    const [hover, setHover] = useState<SeekHover | null>(null);
    const [skip, setSkip] = useState<SkipFlash | null>(null);
    const [centerFlash, setCenterFlash] = useState<CenterFlash | null>(null);
    const [volumeBubble, setVolumeBubble] = useState<VolumeBubble | null>(null);
    const [offsetBubble, setOffsetBubble] = useState<OffsetBubble | null>(null);
    const bubbleCount = useRef(0);
    const { loading, bufferedPercent } = useVideoBuffer(video);
    const storageFullOpen = useStorageStore((state) => {
        return state.storageFull !== null;
    });
    const hidden = useFullscreenIdle(video) && !settingsOpen && !overlayOpen && !storageFullOpen;
    useRangeLimits(video, range);

    useEffect(() => {
        const element = video.current;
        if (!element) {
            return undefined;
        }
        const sync = (): void => {
            setState(readState(element));
        };
        SYNC_EVENTS.forEach((name) => {
            element.addEventListener(name, sync);
        });
        sync();
        return () => {
            SYNC_EVENTS.forEach((name) => {
                element.removeEventListener(name, sync);
            });
        };
    }, [video]);

    useEffect(() => {
        const element = video.current;
        if (!element) {
            return undefined;
        }
        let count = 0;
        const flash = (kind: CenterFlash['kind']) => {
            return (): void => {
                if (kind === 'pause' && element.ended) {
                    return;
                }
                count += 1;
                setCenterFlash({ kind, id: count });
            };
        };
        const onPlay = flash('play');
        const onPause = flash('pause');
        element.addEventListener('play', onPlay);
        element.addEventListener('pause', onPause);
        return () => {
            element.removeEventListener('play', onPlay);
            element.removeEventListener('pause', onPause);
        };
    }, [video]);

    useEffect(() => {
        const element = video.current;
        if (!element) {
            return undefined;
        }
        let pending: ReturnType<typeof setTimeout> | null = null;
        const cancelPending = (): void => {
            if (pending !== null) {
                clearTimeout(pending);
                pending = null;
            }
        };
        const onClick = (): void => {
            cancelPending();
            pending = setTimeout(() => {
                pending = null;
                togglePlayback(element);
            }, DOUBLE_CLICK_WAIT_MS);
        };
        const onDoubleClick = (): void => {
            cancelPending();
            toggleStageFullscreen(element);
        };
        element.addEventListener('click', onClick);
        element.addEventListener('dblclick', onDoubleClick);
        return () => {
            cancelPending();
            element.removeEventListener('click', onClick);
            element.removeEventListener('dblclick', onDoubleClick);
        };
    }, [video]);

    const rangeRef = useRef(range);
    const seekStepSecondsRef = useRef(seekStepSeconds);
    const selectedSubtitleRef = useRef(selectedSubtitle);
    const hasSubtitlesRef = useRef(subtitles.length > 0);
    useEffect(() => {
        rangeRef.current = range;
        seekStepSecondsRef.current = seekStepSeconds;
        selectedSubtitleRef.current = selectedSubtitle;
        hasSubtitlesRef.current = subtitles.length > 0;
    }, [range, seekStepSeconds, selectedSubtitle, subtitles.length]);

    const stepSubtitleOffset = subtitleOffset.step;

    useEffect(() => {
        const element = video.current;
        if (!element) {
            return undefined;
        }
        let skipCount = 0;
        let offsetCount = 0;
        const showVolume = (percent: number): void => {
            bubbleCount.current += 1;
            setVolumeBubble({ percent: Math.round(percent), id: bubbleCount.current });
        };
        const onKeyDown = (event: globalThis.KeyboardEvent): void => {
            const shortcut = shortcutOf(event);
            if (shortcut === null) {
                return;
            }
            if (shortcut === 'subtitle-earlier' || shortcut === 'subtitle-later') {
                const trackId = selectedSubtitleRef.current;
                if (!hasSubtitlesRef.current || trackId === null) {
                    return;
                }
                event.preventDefault();
                const next = stepSubtitleOffset(shortcut === 'subtitle-later' ? 1 : -1);
                offsetCount += 1;
                setOffsetBubble({ trackId, offset: next, id: offsetCount });
                return;
            }
            event.preventDefault();
            runShortcut(element, shortcut, rangeRef.current, seekStepSecondsRef.current);
            const flash = skipFlashOf(shortcut);
            if (flash !== null) {
                skipCount += 1;
                setSkip({ ...flash, seconds: seekStepSecondsRef.current, id: skipCount });
            }
            if (shortcut === 'volume-up' || shortcut === 'volume-down') {
                showVolume((element.muted ? 0 : element.volume) * 100);
            }
        };
        const onKeyUp = (event: globalThis.KeyboardEvent): void => {
            if (event.key === ' ' && shortcutOf(event) !== null) {
                event.preventDefault();
            }
        };
        window.addEventListener('keydown', onKeyDown);
        window.addEventListener('keyup', onKeyUp);
        return () => {
            window.removeEventListener('keydown', onKeyDown);
            window.removeEventListener('keyup', onKeyUp);
        };
    }, [video, stepSubtitleOffset]);

    useEffect(() => {
        const element = video.current;
        if (!element) {
            return undefined;
        }
        const apply = (): void => {
            const activeMode: TextTrackMode = hideNativeSubtitle ? 'hidden' : 'showing';
            Array.from(element.textTracks).forEach((track) => {
                const wanted: TextTrackMode = track.id === selectedSubtitle ? activeMode : 'disabled';
                if (track.mode !== wanted) {
                    setTrackMode(track, wanted);
                }
            });
        };
        apply();
        element.textTracks.addEventListener('change', apply);
        element.textTracks.addEventListener('addtrack', apply);
        return () => {
            element.textTracks.removeEventListener('change', apply);
            element.textTracks.removeEventListener('addtrack', apply);
        };
    }, [video, selectedSubtitle, hideNativeSubtitle]);

    function togglePlay(): void {
        if (video.current) {
            togglePlayback(video.current);
        }
    }

    function seekTo(seconds: number): void {
        const element = video.current;
        if (element) {
            setCurrentTime(element, range === undefined ? seconds : mediaTimeOf(seconds, range));
        }
    }

    function showVolume(percent: number): void {
        bubbleCount.current += 1;
        setVolumeBubble({ percent: Math.round(percent), id: bubbleCount.current });
    }

    function changeVolume(value: number): void {
        const element = video.current;
        if (element) {
            setVolume(element, value);
            showVolume(value * 100);
        }
    }

    function toggleMute(): void {
        const element = video.current;
        if (element) {
            toggleMuted(element);
        }
    }

    function toggleFullscreen(): void {
        if (video.current) {
            toggleStageFullscreen(video.current);
        }
    }

    function hoverTimeline(input: HTMLInputElement, clientX: number): void {
        setHover(seekHover(clientX, input.getBoundingClientRect(), duration));
    }

    const silent = state.muted || state.volume === 0;
    const duration = range === undefined ? state.duration : rangeLength(range);
    const currentTime = range === undefined ? state.currentTime : timeInRange(state.currentTime, range);
    const seekPercent = duration > 0 ? (currentTime / duration) * 100 : 0;
    const volumePercent = silent ? 0 : state.volume * 100;
    const showClock = precision === 'milliseconds' ? formatClockWithMilliseconds : formatClock;
    const previewSecond = hover === null || preview === undefined ? null : previewSecondOf(range === undefined ? hover.time : mediaTimeOf(hover.time, range), state.duration);
    const previewFrame = useSeekPreview(preview, previewSecond);

    return (
        <>
            {loading && (
                <div className="player__loading" role="status" aria-label={t('anime.player.loading')}>
                    <span className="player__spinner" aria-hidden="true" />
                </div>
            )}
            {skip !== null && (
                <span
                    key={skip.id}
                    className={`player__skip player__skip--${skip.direction}`}
                    aria-hidden="true"
                    data-testid="player-skip"
                    onAnimationEnd={() => {
                        setSkip(null);
                    }}
                >
                    {skip.direction === 'forward' ? `${String(skip.seconds)}s ❯❯` : `❮❮ ${String(skip.seconds)}s`}
                </span>
            )}
            {centerFlash !== null && (
                <span
                    key={centerFlash.id}
                    className={`player__center player__center--${centerFlash.kind}`}
                    aria-hidden="true"
                    data-testid="player-center"
                    onAnimationEnd={() => {
                        setCenterFlash(null);
                    }}
                >
                    {centerFlash.kind === 'play' ? '▶' : '❚❚'}
                </span>
            )}
            {offsetBubble !== null && offsetBubble.trackId === selectedSubtitle && (
                <span
                    key={offsetBubble.id}
                    className="player__subtitle-offset"
                    aria-hidden="true"
                    data-testid="player-subtitle-offset"
                    onAnimationEnd={() => {
                        setOffsetBubble(null);
                    }}
                >
                    {t('anime.player.subtitleOffsetOsd', { offset: formatSubtitleOffset(offsetBubble.offset) })}
                </span>
            )}
            <div className="player__controls" data-playing={!state.paused} data-hidden={hidden} data-high-subtitle={highSubtitle}>
                <button
                    type="button"
                    className="player__button"
                    aria-label={state.paused ? t('anime.player.play') : t('anime.player.pause')}
                    onClick={togglePlay}
                >
                    <PlayerIcon name={state.paused ? 'play' : 'pause'} />
                </button>
                <span className="player__time">{showClock(currentTime)}</span>
                <div className="player__timeline">
                    <div className="progress" aria-hidden="true">
                        {range === undefined && <div className="player__buffered" style={{ width: `${String(bufferedPercent)}%` }} />}
                        <div className="progress__bar" style={{ width: `${seekPercent}%` }} />
                    </div>
                    <input
                        type="range"
                        className="player__range player__seek"
                        aria-label={t('anime.player.seek')}
                        min={0}
                        max={duration}
                        step="any"
                        value={Math.min(currentTime, duration)}
                        onMouseMove={(event) => {
                            hoverTimeline(event.currentTarget, event.clientX);
                        }}
                        onMouseLeave={() => {
                            setHover(null);
                        }}
                        onChange={(event) => {
                            seekTo(Number(event.target.value));
                        }}
                    />
                    {hover !== null && (
                        <span className="player__hover" role="tooltip" style={{ left: `${String(hover.fraction * 100)}%` }}>
                            {previewFrame !== null && <SeekPreviewThumb frame={previewFrame} />}
                            {showClock(hover.time)}
                        </span>
                    )}
                </div>
                <span className="player__time">{showClock(duration)}</span>
                <button
                    type="button"
                    className="player__button"
                    aria-label={silent ? t('anime.player.unmute') : t('anime.player.mute')}
                    onClick={toggleMute}
                >
                    <PlayerIcon name={volumeIconOf(silent, state.volume)} />
                </button>
                <span className="player__volume-wrap">
                {volumeBubble !== null && (
                    <span
                        key={volumeBubble.id}
                        className="player__volume-bubble"
                        aria-hidden="true"
                        data-testid="player-volume-bubble"
                        onAnimationEnd={() => {
                            setVolumeBubble(null);
                        }}
                    >
                        {`${String(volumeBubble.percent)}%`}
                    </span>
                )}
                <input
                    type="range"
                    className="player__range player__volume"
                    aria-label={t('anime.player.volume')}
                    min={0}
                    max={1}
                    step={0.05}
                    value={silent ? 0 : state.volume}
                    style={progressStyle(volumePercent)}
                    onChange={(event) => {
                        changeVolume(Number(event.target.value));
                    }}
                />
                </span>
                {hasPlayerSettings(subtitles, autoNext, subtitleManager) && (
                    <PlayerSettings
                        open={settingsOpen}
                        onOpenChange={setSettingsOpen}
                        subtitles={subtitles}
                        selectedSubtitle={selectedSubtitle}
                        onSelectSubtitle={onSelectSubtitle}
                        subtitleStyle={subtitleStyle}
                        subtitleOffset={subtitleOffset}
                        autoNext={autoNext}
                        onManageSubtitles={
                            subtitleManager === undefined
                                ? undefined
                                : () => {
                                    setManagerOpen(true);
                                }
                        }
                    />
                )}
                <button type="button" className="player__button" aria-label={t('anime.player.fullscreen')} onClick={toggleFullscreen}>
                    <PlayerIcon name="fullscreen" />
                </button>
            </div>
            {managerOpen && subtitleManager !== undefined && (
                <SubtitleManagerDialog
                    manager={subtitleManager}
                    onClose={() => {
                        setManagerOpen(false);
                    }}
                />
            )}
        </>
    );
}
