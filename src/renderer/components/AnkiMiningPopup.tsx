import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import {
    pitchLabel,
    type AnkiDictionaryEntry,
    type AnkiLookupMode,
    type AnkiMediaFile,
    type AnkiSettings
} from '@shared/anki';
import { useTranslator } from '../i18n/useTranslator';
import {
    captureVideoFrame,
    createAudioBlobUrl,
    formatSourceLabel,
    segmentSubtitleTokens,
    type ActiveSubtitleSelection
} from './ankiCard';
import { expandHighlightForExpression } from './ankiKnown';

export interface CachedCueMedia {
    key: string;
    picture: { media: AnkiMediaFile; dataUrl: string } | null;
    audio: { media: AnkiMediaFile; mime: string } | null;
    audioError: 'missing' | 'no-ffmpeg' | 'invalid-range' | 'extract-failed' | null;
}

export interface CachedWordAudio {
    key: string;
    result: { media: AnkiMediaFile; mime: string };
}

export const WORD_AUDIO_DEBOUNCE_MS = 500;

interface AnkiMiningPopupProps {
    video: RefObject<HTMLVideoElement | null>;
    episodeId: number;
    animeTitle: string;
    episodeNumber: string;
    selection: ActiveSubtitleSelection;
    generatedSubtitleLabel?: string | null;
    settings: AnkiSettings;
    ankiOffline?: boolean;
    cachedMedia: CachedCueMedia | null;
    onCacheMedia: (media: CachedCueMedia) => void;
    cachedWordAudio?: CachedWordAudio | null;
    onCacheWordAudio?: (audio: CachedWordAudio) => void;
    onHighlightChange: (highlight: [number, number] | null) => void;
    onClose: () => void;
    onSent: (expression: string, surfaceTerm?: string) => void;
}

function parseMeaningLines(text: string): string[] {
    return text
        .split('\n')
        .map((line) => {
            return line.trim();
        })
        .filter((line) => {
            return line.length > 0;
        });
}

function audioErrorKey(reason: 'missing' | 'no-ffmpeg' | 'invalid-range' | 'extract-failed'): 'anki.audio.noFfmpeg' | 'anki.audio.unavailable' {
    return reason === 'no-ffmpeg' ? 'anki.audio.noFfmpeg' : 'anki.audio.unavailable';
}

export function cueMediaKeyOf(episodeId: number, selection: ActiveSubtitleSelection, settings: AnkiSettings): string {
    return `${String(episodeId)}:${selection.cueStart.toFixed(3)}:${selection.cueEnd.toFixed(3)}:${String(settings.audioPaddingMs)}:${settings.audioFormat}:${settings.imageFormat}`;
}

export function AnkiMiningPopup({
    video,
    episodeId,
    animeTitle,
    episodeNumber,
    selection,
    generatedSubtitleLabel = null,
    settings,
    ankiOffline = false,
    cachedMedia,
    onCacheMedia,
    cachedWordAudio = null,
    onCacheWordAudio,
    onHighlightChange,
    onClose,
    onSent
}: AnkiMiningPopupProps) {
    const t = useTranslator();
    const popupRef = useRef<HTMLDivElement | null>(null);
    const sendingRef = useRef(false);
    const expressionManuallyEditedRef = useRef(false);
    const mediaKey = cueMediaKeyOf(episodeId, selection, settings);
    const matchedCache = cachedMedia?.key === mediaKey ? cachedMedia : null;

    const [lookupMode, setLookupMode] = useState<AnkiLookupMode>(settings.lookupMode);
    const [lookupTrigger, setLookupTrigger] = useState(0);
    const [editing, setEditing] = useState(settings.lookupMode === 'manual');
    const [lookupState, setLookupState] = useState<{ key: string; loading: boolean; error: string | null } | null>(null);
    const [sendError, setSendError] = useState<string | null>(null);
    const [dictEntries, setDictEntries] = useState<AnkiDictionaryEntry[]>([]);
    const [hasDictionary, setHasDictionary] = useState(true);
    const [selectedDictIndex, setSelectedDictIndex] = useState(0);
    const [expression, setExpression] = useState(selection.term);
    const [reading, setReading] = useState('');
    const [meaningsText, setMeaningsText] = useState('');
    const [note, setNote] = useState('');
    const [sentenceTranslation, setSentenceTranslation] = useState('');
    const [sentenceTranslationHighlight, setSentenceTranslationHighlight] = useState('');
    const [subtitleWarning, setSubtitleWarning] = useState<string | null>(null);
    const [frequency, setFrequency] = useState('');
    const [pitch, setPitch] = useState('');
    const [source, setSource] = useState(() => {
        return formatSourceLabel(animeTitle, episodeNumber, selection.cueStart);
    });
    const [mediaState, setMediaState] = useState<{
        key: string;
        picture: { media: AnkiMediaFile; dataUrl: string } | null;
        pictureAttempted: boolean;
        audio: { media: AnkiMediaFile; mime: string } | null;
        audioError: 'missing' | 'no-ffmpeg' | 'invalid-range' | 'extract-failed' | null;
        audioLoading: boolean;
    } | null>(() => {
        if (matchedCache === null) {
            return null;
        }
        return {
            key: mediaKey,
            picture: matchedCache.picture,
            pictureAttempted: true,
            audio: matchedCache.audio,
            audioError: matchedCache.audioError,
            audioLoading: false
        };
    });
    const [wordAudioState, setWordAudioState] = useState<{
        key: string;
        result: { media: AnkiMediaFile; mime: string } | null;
        reason: 'disabled' | 'empty' | 'helper-missing' | 'no-token' | 'timeout' | 'failed' | null;
        loading: boolean;
    } | null>(null);
    const [sending, setSending] = useState(false);
    const [includeHighlight, setIncludeHighlight] = useState(selection.highlight);

    const lookupKey = lookupMode === 'manual' ? null : `${lookupMode}:${String(lookupTrigger)}:${settings.targetLanguage}`;
    const loadingLookup = lookupKey !== null && (lookupState?.key !== lookupKey || lookupState.loading);
    const lookupError = lookupKey !== null && lookupState?.key === lookupKey ? lookupState.error : null;

    const picture = matchedCache !== null ? matchedCache.picture : mediaState?.key === mediaKey ? mediaState.picture : null;
    const pictureAttempted = matchedCache !== null ? true : mediaState?.key === mediaKey ? mediaState.pictureAttempted : false;
    const audio = matchedCache !== null ? matchedCache.audio : mediaState?.key === mediaKey ? mediaState.audio : null;
    const audioError = matchedCache !== null ? matchedCache.audioError : mediaState?.key === mediaKey ? mediaState.audioError : null;
    const audioLoading = matchedCache !== null ? false : mediaState?.key === mediaKey ? mediaState.audioLoading : true;

    const wordForTts = (expression.trim() || selection.term).trim();
    const wordAudioKey =
        settings.wordAudioSource === 'none' || wordForTts.length === 0
            ? null
            : `${settings.wordAudioSource}:${settings.voicevoxDir}:${String(settings.voicevoxStyleId)}:${settings.audioFormat}:${wordForTts}`;
    const cachedWordHit = wordAudioKey !== null && cachedWordAudio?.key === wordAudioKey ? cachedWordAudio.result : null;
    const wordAudio =
        wordAudioKey === null
            ? null
            : cachedWordHit !== null
              ? cachedWordHit
              : wordAudioState?.key === wordAudioKey
                ? wordAudioState.result
                : null;
    const wordAudioReason =
        wordAudioKey !== null && cachedWordHit === null && wordAudioState?.key === wordAudioKey ? wordAudioState.reason : null;
    const wordAudioLoading =
        wordAudioKey !== null &&
        cachedWordHit === null &&
        (loadingLookup || wordAudioState?.key !== wordAudioKey || wordAudioState.loading);

    const wordAudioPreviewUrl = useMemo(() => {
        if (wordAudio === null) {
            return null;
        }
        return createAudioBlobUrl(wordAudio.media.data, wordAudio.mime);
    }, [wordAudio]);

    useEffect(() => {
        if (wordAudioPreviewUrl === null) {
            return undefined;
        }
        return () => {
            URL.revokeObjectURL(wordAudioPreviewUrl);
        };
    }, [wordAudioPreviewUrl]);

    useEffect(() => {
        if (wordAudioKey === null || loadingLookup || cachedWordHit !== null) {
            return undefined;
        }
        let active = true;
        const timer = window.setTimeout(() => {
            void window.api.anki
                .synthesizeWordAudio({ text: wordForTts })
                .then((result) => {
                    if (!active) {
                        return;
                    }
                    if (result.ok) {
                        const synthesized = { media: result.media, mime: result.mime };
                        setWordAudioState({ key: wordAudioKey, result: synthesized, reason: null, loading: false });
                        onCacheWordAudio?.({ key: wordAudioKey, result: synthesized });
                    } else {
                        setWordAudioState({ key: wordAudioKey, result: null, reason: result.reason, loading: false });
                    }
                })
                .catch(() => {
                    if (active) {
                        setWordAudioState({ key: wordAudioKey, result: null, reason: 'failed', loading: false });
                    }
                });
        }, WORD_AUDIO_DEBOUNCE_MS);
        return () => {
            active = false;
            window.clearTimeout(timer);
        };
    }, [wordAudioKey, wordForTts, loadingLookup, cachedWordHit, onCacheWordAudio]);

    const audioPreviewUrl = useMemo(() => {
        if (audio === null) {
            return null;
        }
        return createAudioBlobUrl(audio.media.data, audio.mime);
    }, [audio]);

    useEffect(() => {
        if (audioPreviewUrl === null) {
            return undefined;
        }
        return () => {
            URL.revokeObjectURL(audioPreviewUrl);
        };
    }, [audioPreviewUrl]);

    useEffect(() => {
        const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        popupRef.current?.focus();
        return () => {
            previousFocus?.focus();
        };
    }, []);

    useEffect(() => {
        if (matchedCache !== null) {
            return undefined;
        }
        const element = video.current;
        const captured = element === null ? null : captureVideoFrame(element, settings.imageFormat);
        let active = true;
        void Promise.resolve().then(() => {
            if (!active) {
                return;
            }
            setMediaState({
                key: mediaKey,
                picture: captured,
                pictureAttempted: true,
                audio: null,
                audioError: null,
                audioLoading: true
            });
        });
        void window.api.anki
            .extractAudio({
                episodeId,
                startSeconds: selection.cueStart,
                endSeconds: selection.cueEnd,
                paddingMs: settings.audioPaddingMs,
                format: settings.audioFormat
            })
            .then((result) => {
                if (!active) {
                    return;
                }
                if (result.ok) {
                    const extracted = { media: result.media, mime: result.mime };
                    setMediaState({
                        key: mediaKey,
                        picture: captured,
                        pictureAttempted: true,
                        audio: extracted,
                        audioError: null,
                        audioLoading: false
                    });
                    onCacheMedia({ key: mediaKey, picture: captured, audio: extracted, audioError: null });
                } else {
                    setMediaState({
                        key: mediaKey,
                        picture: captured,
                        pictureAttempted: true,
                        audio: null,
                        audioError: result.reason,
                        audioLoading: false
                    });
                    onCacheMedia({ key: mediaKey, picture: captured, audio: null, audioError: result.reason });
                }
            })
            .catch(() => {
                if (!active) {
                    return;
                }
                setMediaState({
                    key: mediaKey,
                    picture: captured,
                    pictureAttempted: true,
                    audio: null,
                    audioError: 'extract-failed',
                    audioLoading: false
                });
                onCacheMedia({ key: mediaKey, picture: captured, audio: null, audioError: 'extract-failed' });
            });
        return () => {
            active = false;
        };
    }, [matchedCache, mediaKey, video, episodeId, selection.cueStart, selection.cueEnd, settings.audioPaddingMs, settings.audioFormat, settings.imageFormat, onCacheMedia]);

    useEffect(() => {
        if (lookupMode === 'manual' || lookupKey === null) {
            return undefined;
        }
        let active = true;
        if (lookupMode === 'dictionary') {
            void window.api.anki
                .lookupDictionary({ text: selection.lookupText, limit: 10 })
                .then((result) => {
                    if (!active) {
                        return;
                    }
                    if (!result.ok) {
                        setSubtitleWarning(null);
                        setLookupState({ key: lookupKey, loading: false, error: t('anki.lookup.unavailable') });
                        setDictEntries([]);
                        return;
                    }
                    setSubtitleWarning(null);
                    setHasDictionary(result.hasDictionary);
                    setDictEntries(result.entries);
                    setSelectedDictIndex(0);
                    const first = result.entries[0];
                    if (first !== undefined) {
                        expressionManuallyEditedRef.current = false;
                        setExpression(first.expression);
                        setReading(first.reading);
                        setMeaningsText(first.meanings.join('\n'));
                        setFrequency(first.frequency === null ? '' : String(first.frequency));
                        setPitch(pitchLabel(first.pitch));
                        setNote('');
                        setSentenceTranslation('');
                        setSentenceTranslationHighlight('');
                        const end = (selection.highlight?.[0] ?? 0) + first.matchLength;
                        const nextHighlight: [number, number] | null =
                            first.matchLength > 0 && selection.highlight !== null && end <= selection.sentence.length
                                ? [selection.highlight[0], end]
                                : selection.highlight;
                        setIncludeHighlight(nextHighlight);
                        onHighlightChange(nextHighlight);
                        setLookupState({ key: lookupKey, loading: false, error: null });
                    } else if (!result.hasDictionary) {
                        setLookupState({ key: lookupKey, loading: false, error: t('anki.lookup.noDictionary') });
                    } else {
                        setLookupState({ key: lookupKey, loading: false, error: t('anki.lookup.noMatch') });
                    }
                })
                .catch(() => {
                    if (active) {
                        setSubtitleWarning(null);
                        setDictEntries([]);
                        setLookupState({ key: lookupKey, loading: false, error: t('anki.lookup.unavailable') });
                    }
                });
        } else {
            void window.api.anki
                .aiLookup({
                    term: selection.term,
                    sentence: selection.sentence,
                    targetLanguage: settings.targetLanguage,
                    ...(generatedSubtitleLabel !== null && generatedSubtitleLabel.length > 0
                        ? {
                              episodeId,
                              cueStart: selection.cueStart,
                              cueEnd: selection.cueEnd,
                              generatedSubtitleLabel
                          }
                        : {})
                })
                .then((result) => {
                    if (!active) {
                        return;
                    }
                    if (!result.ok) {
                        const errorMessage =
                            result.reason === 'no-token' || result.reason === 'no-model' || result.reason === 'no-address'
                                ? t(`anki.lookup.aiGap.${result.reason}`)
                                : result.code !== undefined
                                  ? t(`anki.lookup.aiError.${result.code}`)
                                  : t('anki.lookup.failed');
                        setSubtitleWarning(null);
                        setLookupState({ key: lookupKey, loading: false, error: errorMessage });
                        return;
                    }
                    const resolvedExpression = result.result.expression || selection.term;
                    const expandedHighlight = expandHighlightForExpression(
                        selection.sentence,
                        segmentSubtitleTokens(selection.sentence),
                        selection.highlight,
                        resolvedExpression
                    );
                    setDictEntries([]);
                    expressionManuallyEditedRef.current = false;
                    setExpression(resolvedExpression);
                    setReading(result.result.reading);
                    setMeaningsText(result.result.meanings.join('\n'));
                    setNote(result.result.note);
                    setSentenceTranslation(result.result.sentenceTranslation);
                    setSentenceTranslationHighlight(result.result.sentenceTranslationHighlight);
                    const warningText = result.result.subtitleWarning?.trim() ?? '';
                    setSubtitleWarning(warningText.length > 0 ? warningText : null);
                    setFrequency('');
                    setPitch('');
                    setIncludeHighlight(expandedHighlight);
                    onHighlightChange(expandedHighlight);
                    setLookupState({ key: lookupKey, loading: false, error: null });
                })
                .catch(() => {
                    if (active) {
                        setSubtitleWarning(null);
                        setLookupState({ key: lookupKey, loading: false, error: t('anki.lookup.failed') });
                    }
                });
        }
        return () => {
            active = false;
        };
    }, [lookupMode, lookupKey, selection, settings.targetLanguage, episodeId, generatedSubtitleLabel, t, onHighlightChange]);

    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent): void => {
            if (event.key !== 'Escape' || sendingRef.current) {
                return;
            }
            if (document.querySelector('.modal-backdrop, .player__settings') !== null) {
                return;
            }
            event.stopPropagation();
            onClose();
        };
        window.addEventListener('keydown', onKeyDown, true);
        return () => {
            window.removeEventListener('keydown', onKeyDown, true);
        };
    }, [onClose]);

    function resetLookupFields(): void {
        expressionManuallyEditedRef.current = false;
        setExpression(selection.term);
        setReading('');
        setMeaningsText('');
        setNote('');
        setSentenceTranslation('');
        setSentenceTranslationHighlight('');
        setSubtitleWarning(null);
        setFrequency('');
        setPitch('');
        setDictEntries([]);
        setSelectedDictIndex(0);
        setIncludeHighlight(selection.highlight);
        onHighlightChange(selection.highlight);
    }

    function switchMode(mode: AnkiLookupMode): void {
        if (mode === lookupMode || sending) {
            return;
        }
        setSendError(null);
        if (mode === 'manual') {
            setLookupMode(mode);
            setLookupState(null);
            setSubtitleWarning(null);
            setEditing(true);
            return;
        }
        resetLookupFields();
        setEditing(false);
        setLookupState(null);
        setLookupMode(mode);
        setLookupTrigger((count) => {
            return count + 1;
        });
    }

    function applyDictionaryEntry(entry: AnkiDictionaryEntry, index: number): void {
        expressionManuallyEditedRef.current = false;
        setSelectedDictIndex(index);
        setExpression(entry.expression);
        setReading(entry.reading);
        setMeaningsText(entry.meanings.join('\n'));
        setFrequency(entry.frequency === null ? '' : String(entry.frequency));
        setPitch(pitchLabel(entry.pitch));
        setNote('');
        setSentenceTranslation('');
        setSentenceTranslationHighlight('');
        const end = (selection.highlight?.[0] ?? 0) + entry.matchLength;
        const nextHighlight: [number, number] | null =
            entry.matchLength > 0 && selection.highlight !== null && end <= selection.sentence.length
                ? [selection.highlight[0], end]
                : selection.highlight;
        setIncludeHighlight(nextHighlight);
        onHighlightChange(nextHighlight);
    }

    function handleExpressionChange(value: string): void {
        expressionManuallyEditedRef.current = true;
        setExpression(value);
        const trimmed = value.trim();
        if (trimmed.length === 0) {
            setIncludeHighlight(selection.highlight);
            onHighlightChange(selection.highlight);
            return;
        }
        const preferredStart = selection.highlight?.[0] ?? 0;
        const foundAt = selection.sentence.indexOf(trimmed, preferredStart);
        const fallbackAt = foundAt === -1 ? selection.sentence.indexOf(trimmed) : foundAt;
        const literalHighlight: [number, number] | null =
            fallbackAt === -1 ? selection.highlight : [fallbackAt, fallbackAt + trimmed.length];
        const nextHighlight =
            fallbackAt !== -1
                ? literalHighlight
                : expandHighlightForExpression(selection.sentence, segmentSubtitleTokens(selection.sentence), selection.highlight, trimmed);
        setIncludeHighlight(nextHighlight);
        onHighlightChange(nextHighlight);
    }

    async function sendCard(): Promise<void> {
        if (sendingRef.current || (lookupMode !== 'manual' && loadingLookup) || wordAudioLoading) {
            return;
        }
        sendingRef.current = true;
        setSending(true);
        setSendError(null);
        try {
            const meanings = parseMeaningLines(meaningsText);
            const trimmedNote = note.trim();
            const response = await window.api.anki.addCard({
                expression: expression.trim() || selection.term,
                reading: reading.trim(),
                meanings,
                ...(trimmedNote.length > 0 ? { note: trimmedNote } : {}),
                sentence: selection.sentence,
                highlight: includeHighlight,
                sentenceTranslation: sentenceTranslation.trim(),
                sentenceTranslationHighlight: sentenceTranslationHighlight.trim(),
                frequency: frequency.trim(),
                pitch: pitch.trim(),
                source: source.trim(),
                wordAudio: wordAudio?.media ?? null,
                audio: audio?.media ?? null,
                picture: picture?.media ?? null
            });
            if (!response.ok) {
                const message =
                    response.error.code === 'connection'
                        ? t('anki.error.connection')
                        : response.error.code === 'duplicate'
                          ? t('anki.error.duplicate')
                          : response.error.message;
                setSendError(message);
                return;
            }
            const sentExpression = expression.trim() || selection.term;
            const sentSurface = expressionManuallyEditedRef.current ? undefined : selection.term;
            onSent(sentExpression, sentSurface);
        } catch {
            setSendError(t('anki.error.connection'));
        } finally {
            sendingRef.current = false;
            setSending(false);
        }
    }

    const meaningLines = useMemo(() => {
        return parseMeaningLines(meaningsText);
    }, [meaningsText]);

    const showDictionaryName = useMemo(() => {
        return new Set(dictEntries.map((entry) => {
            return entry.dictionaryName;
        })).size > 1;
    }, [dictEntries]);

    return (
        <div
            ref={popupRef}
            className="player__anki-popup"
            role="dialog"
            aria-modal="true"
            aria-label={t('anki.popup.title')}
            data-testid="anki-mining-popup"
            tabIndex={-1}
            onClick={(event) => {
                event.stopPropagation();
            }}
            onDoubleClick={(event) => {
                event.stopPropagation();
            }}
            onKeyDown={(event) => {
                event.stopPropagation();
            }}
            onKeyUp={(event) => {
                event.stopPropagation();
            }}
        >
            <div className="player__anki-head">
                <div className="player__anki-word-wrap">
                    <span className="player__anki-word">{expression || selection.term}</span>
                    {reading.length > 0 && <span className="player__anki-reading">{reading}</span>}
                </div>
                <button type="button" className="btn btn--small player__anki-close" aria-label={t('anki.popup.close')} disabled={sending} onClick={onClose}>
                    ✕
                </button>
            </div>

            <div className="player__anki-body">
            <div className="player__anki-meta">
                <div className="player__anki-toggle" role="group" aria-label={t('anki.settings.lookupMode')}>
                    {(['dictionary', 'ai', 'manual'] as const).map((mode) => {
                        return (
                            <button
                                key={mode}
                                type="button"
                                aria-pressed={lookupMode === mode}
                                disabled={sending}
                                className={`player__anki-mode${lookupMode === mode ? ' player__anki-mode--active' : ''}`}
                                onClick={() => {
                                    switchMode(mode);
                                }}
                            >
                                {t(`anki.lookupMode.${mode}`)}
                            </button>
                        );
                    })}
                </div>
                {frequency.length > 0 && <span className="player__anki-chip">{`${t('anki.field.frequency')}: ${frequency}`}</span>}
                {pitch.length > 0 && <span className="player__anki-chip">{pitch}</span>}
            </div>

            {ankiOffline && (
                <p className="field__warning player__anki-status" role="status">
                    {t('anki.status.offline')}
                </p>
            )}
            {loadingLookup && <p className="player__anki-status">{t('anki.lookup.loading')}</p>}
            {lookupError !== null && !loadingLookup && (
                <p className="field__warning player__anki-status" role="status">
                    {lookupError}
                </p>
            )}
            {subtitleWarning !== null && !loadingLookup && (
                <p className="field__warning player__anki-status" role="alert" data-testid="anki-subtitle-warning">
                    {`${t('anki.lookup.subtitleWarning')} ${subtitleWarning}`}
                </p>
            )}

            {lookupMode === 'dictionary' && !loadingLookup && hasDictionary && dictEntries.length > 1 && (
                <div className="player__anki-candidates" role="list">
                    {dictEntries.slice(0, 6).map((entry, index) => {
                        return (
                            <div key={entry.id} role="listitem">
                                <button
                                    type="button"
                                    aria-pressed={index === selectedDictIndex}
                                    className={`player__anki-candidate${index === selectedDictIndex ? ' player__anki-candidate--active' : ''}`}
                                    onClick={() => {
                                        applyDictionaryEntry(entry, index);
                                    }}
                                >
                                    <span>{entry.expression}</span>
                                    <span className="player__anki-candidate-reading">{entry.reading}</span>
                                    {showDictionaryName && <span className="player__anki-candidate-reading">{entry.dictionaryName}</span>}
                                </button>
                            </div>
                        );
                    })}
                </div>
            )}

            {!editing && meaningLines.length > 0 && (
                <ol className="player__anki-meanings">
                    {meaningLines.slice(0, 6).map((line, index) => {
                        return <li key={`${String(index)}-${line}`}>{line}</li>;
                    })}
                </ol>
            )}

            {!editing && sentenceTranslation.length > 0 && <p className="player__anki-translation">{sentenceTranslation}</p>}
            {note.length > 0 && <p className="player__anki-note">{note}</p>}

            {editing && (
                <div className="player__anki-fields">
                    <label className="player__anki-field">
                        <span>{t('anki.field.expression')}</span>
                        <input
                            type="text"
                            value={expression}
                            onChange={(event) => {
                                handleExpressionChange(event.target.value);
                            }}
                        />
                    </label>
                    <label className="player__anki-field">
                        <span>{t('anki.field.reading')}</span>
                        <input
                            type="text"
                            value={reading}
                            onChange={(event) => {
                                setReading(event.target.value);
                            }}
                        />
                    </label>
                    <label className="player__anki-field player__anki-field--full">
                        <span>{t('anki.field.meaning')}</span>
                        <textarea
                            rows={3}
                            value={meaningsText}
                            onChange={(event) => {
                                setMeaningsText(event.target.value);
                            }}
                        />
                    </label>
                    <label className="player__anki-field">
                        <span>{t('anki.field.frequency')}</span>
                        <input
                            type="text"
                            value={frequency}
                            onChange={(event) => {
                                setFrequency(event.target.value);
                            }}
                        />
                    </label>
                    <label className="player__anki-field">
                        <span>{t('anki.field.pitch')}</span>
                        <input
                            type="text"
                            value={pitch}
                            onChange={(event) => {
                                setPitch(event.target.value);
                            }}
                        />
                    </label>
                    <label className="player__anki-field player__anki-field--full">
                        <span>{t('anki.field.sentenceTranslation')}</span>
                        <input
                            type="text"
                            value={sentenceTranslation}
                            onChange={(event) => {
                                setSentenceTranslation(event.target.value);
                                setSentenceTranslationHighlight('');
                            }}
                        />
                    </label>
                    <label className="player__anki-field player__anki-field--full">
                        <span>{t('anki.field.source')}</span>
                        <input
                            type="text"
                            value={source}
                            onChange={(event) => {
                                setSource(event.target.value);
                            }}
                        />
                    </label>
                </div>
            )}

            <div className="player__anki-media">
                {picture !== null ? (
                    <img src={picture.dataUrl} alt={t('anki.field.picture')} className="player__anki-thumb" />
                ) : (
                    pictureAttempted && <span className="player__anki-status">{t('anki.picture.unavailable')}</span>
                )}
                <div className="player__anki-audio-wrap">
                    {settings.wordAudioSource !== 'none' && (
                        <div className="player__anki-audio-item">
                            <span className="player__anki-audio-label">{t('anki.field.wordAudio')}</span>
                            {wordAudioLoading && <span className="player__anki-status">{t('anki.audio.extracting')}</span>}
                            {!wordAudioLoading && wordAudioPreviewUrl !== null && (
                                <audio
                                    controls
                                    controlsList="nodownload noplaybackrate"
                                    aria-label={t('anki.field.wordAudio')}
                                    preload="metadata"
                                    src={wordAudioPreviewUrl}
                                    className="player__anki-audio"
                                />
                            )}
                            {!wordAudioLoading && wordAudioPreviewUrl === null && (
                                wordAudioReason === 'no-token' || wordAudioReason === 'helper-missing' ? (
                                    <span className="field__warning player__anki-status" role="alert">
                                        {wordAudioReason === 'no-token' ? t('anki.wordAudio.noOpenAiToken') : t('anki.wordAudio.voicevoxMissing')}
                                    </span>
                                ) : (
                                    <span className="player__anki-status">{t('anki.audio.unavailable')}</span>
                                )
                            )}
                        </div>
                    )}
                    <div className="player__anki-audio-item">
                        {settings.wordAudioSource !== 'none' && <span className="player__anki-audio-label">{t('anki.field.sentenceAudio')}</span>}
                        {audioLoading && <span className="player__anki-status">{t('anki.audio.extracting')}</span>}
                        {!audioLoading && audioPreviewUrl !== null && (
                            <audio
                                controls
                                controlsList="nodownload noplaybackrate"
                                aria-label={t('anki.field.sentenceAudio')}
                                preload="metadata"
                                src={audioPreviewUrl}
                                className="player__anki-audio"
                            />
                        )}
                        {!audioLoading && audioPreviewUrl === null && (
                            <span className="player__anki-status">{t(audioErrorKey(audioError ?? 'extract-failed'))}</span>
                        )}
                    </div>
                </div>
            </div>
            </div>

            {sendError !== null && (
                <p className="field__warning player__anki-status player__anki-send-error" role="alert">
                    {sendError}
                </p>
            )}

            <div className="player__anki-actions">
                <button
                    type="button"
                    className="btn btn--small"
                    disabled={sending}
                    onClick={() => {
                        setEditing((current) => {
                            return !current;
                        });
                    }}
                >
                    {editing ? t('anki.popup.hideFields') : t('anki.popup.editFields')}
                </button>
                <button
                    type="button"
                    className="btn btn--small btn--hot"
                    disabled={sending || (lookupMode !== 'manual' && loadingLookup) || wordAudioLoading}
                    onClick={() => {
                        void sendCard();
                    }}
                >
                    {sending ? t('anki.popup.sending') : t('anki.popup.createCard')}
                </button>
            </div>
        </div>
    );
}
