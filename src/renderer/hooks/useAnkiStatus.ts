import { useEffect, useState } from 'react';
import { ANKI_DEFAULT_MODEL_NAME } from '@shared/anki';

export type AnkiConnectionState = 'disabled' | 'checking' | 'online' | 'offline';

export interface AnkiLiveStatus {
    state: AnkiConnectionState;
    version: number | null;
    decks: string[];
    models: string[];
}

interface KeyedAnkiLiveStatus extends AnkiLiveStatus {
    key: string;
}

const POLL_INTERVAL_MS = 15_000;

const DISABLED_STATUS: AnkiLiveStatus = {
    state: 'disabled',
    version: null,
    decks: [],
    models: []
};

const CHECKING_STATUS: AnkiLiveStatus = {
    state: 'checking',
    version: null,
    decks: [],
    models: []
};

function sameStringList(left: readonly string[], right: readonly string[]): boolean {
    if (left.length !== right.length) {
        return false;
    }
    for (let index = 0; index < left.length; index += 1) {
        if (left[index] !== right[index]) {
            return false;
        }
    }
    return true;
}

export function useAnkiStatus(enabled: boolean, url: string, modelName: string, debounceMs = 0): AnkiLiveStatus {
    const trimmedUrl = url.trim();
    const targetModel = modelName.trim() || ANKI_DEFAULT_MODEL_NAME;
    const queryKey = enabled ? `${trimmedUrl}\n${targetModel}` : null;
    const [status, setStatus] = useState<KeyedAnkiLiveStatus | null>(null);

    useEffect(() => {
        if (queryKey === null) {
            return undefined;
        }
        let active = true;
        let inFlight = false;
        let requestSeq = 0;

        const check = (): void => {
            if (!active || inFlight || document.hidden) {
                return;
            }
            inFlight = true;
            const currentSeq = requestSeq + 1;
            requestSeq = currentSeq;
            void window.api.anki
                .status(trimmedUrl, targetModel)
                .then((response) => {
                    if (!active || currentSeq !== requestSeq) {
                        return;
                    }
                    if (response.ok) {
                        setStatus((prev) => {
                            if (
                                prev !== null &&
                                prev.key === queryKey &&
                                prev.state === 'online' &&
                                prev.version === response.version &&
                                sameStringList(prev.decks, response.decks) &&
                                sameStringList(prev.models, response.models)
                            ) {
                                return prev;
                            }
                            return {
                                key: queryKey,
                                state: 'online',
                                version: response.version,
                                decks: response.decks,
                                models: response.models
                            };
                        });
                    } else {
                        setStatus((prev) => {
                            if (prev !== null && prev.key === queryKey && prev.state === 'offline') {
                                return prev;
                            }
                            return { key: queryKey, state: 'offline', version: null, decks: [], models: [] };
                        });
                    }
                })
                .catch(() => {
                    if (active && currentSeq === requestSeq) {
                        setStatus((prev) => {
                            if (prev !== null && prev.key === queryKey && prev.state === 'offline') {
                                return prev;
                            }
                            return { key: queryKey, state: 'offline', version: null, decks: [], models: [] };
                        });
                    }
                })
                .finally(() => {
                    if (currentSeq === requestSeq) {
                        inFlight = false;
                    }
                });
        };

        const handleVisibilityChange = (): void => {
            if (!document.hidden) {
                check();
            }
        };

        const startTimer =
            debounceMs > 0
                ? window.setTimeout(check, debounceMs)
                : null;
        if (startTimer === null) {
            check();
        }
        const interval = window.setInterval(check, POLL_INTERVAL_MS);
        document.addEventListener('visibilitychange', handleVisibilityChange);
        return () => {
            active = false;
            if (startTimer !== null) {
                window.clearTimeout(startTimer);
            }
            window.clearInterval(interval);
            document.removeEventListener('visibilitychange', handleVisibilityChange);
        };
    }, [queryKey, trimmedUrl, targetModel, debounceMs]);

    if (queryKey === null) {
        return DISABLED_STATUS;
    }
    if (status === null || status.key !== queryKey) {
        return CHECKING_STATUS;
    }
    return status;
}
