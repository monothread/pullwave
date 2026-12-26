import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ANKI_DEFAULT_DECK_NAME, ANKI_DEFAULT_FIELD_MAP, ANKI_MAX_NAME_LENGTH, normalizeAnkiExpression } from '@shared/anki';
import { createKnownWordMatcher, EMPTY_KNOWN_MATCHER, type KnownWordMatcher } from '../components/ankiKnown';
import { useAppStore } from '../store/appStore';

interface KnownWordsState {
    key: string;
    loaded: boolean;
    baseWords: readonly string[];
    addedWords: readonly string[];
    version: number;
}

export function useAnkiKnownWords(
    enabled: boolean,
    online: boolean,
    url: string,
    deckName: string,
    expressionField: string
): { knownMatcher: KnownWordMatcher; addKnownWord: (expression: string) => void } {
    const trimmedUrl = url.trim();
    const targetDeck = (deckName.trim() || ANKI_DEFAULT_DECK_NAME).slice(0, ANKI_MAX_NAME_LENGTH);
    const targetField = (expressionField.trim() || ANKI_DEFAULT_FIELD_MAP.expression).slice(0, ANKI_MAX_NAME_LENGTH);
    const syncKey = enabled ? `${trimmedUrl}\n${targetDeck}\n${targetField}` : null;
    const [state, setState] = useState<KnownWordsState | null>(null);
    const seqRef = useRef(0);
    const loadedKeyRef = useRef<string | null>(null);

    useEffect(() => {
        return useAppStore.subscribe((next, prev) => {
            if (prev.settings.anki.enabled && !next.settings.anki.enabled) {
                seqRef.current += 1;
                loadedKeyRef.current = null;
                setState(null);
            }
        });
    }, []);

    useEffect(() => {
        if (syncKey === null || !online || loadedKeyRef.current === syncKey) {
            return undefined;
        }
        let active = true;
        const currentSeq = seqRef.current + 1;
        seqRef.current = currentSeq;
        void window.api.anki
            .knownWords()
            .then((response) => {
                if (!active || seqRef.current !== currentSeq || !response.ok) {
                    return;
                }
                if (response.deckName !== targetDeck || response.fieldName !== targetField) {
                    return;
                }
                loadedKeyRef.current = syncKey;
                setState((prev) => {
                    const preserved = prev?.key === syncKey ? prev.addedWords : [];
                    return {
                        key: syncKey,
                        loaded: true,
                        baseWords: response.words,
                        addedWords: preserved,
                        version: (prev?.version ?? 0) + 1
                    };
                });
            })
            .catch(() => {
                return undefined;
            });
        return () => {
            active = false;
        };
    }, [syncKey, online, targetDeck, targetField]);

    const addKnownWord = useCallback(
        (expression: string): void => {
            if (syncKey === null) {
                return;
            }
            const normalized = normalizeAnkiExpression(expression);
            if (normalized.length === 0) {
                return;
            }
            setState((prev) => {
                if (prev === null || prev.key !== syncKey) {
                    return {
                        key: syncKey,
                        loaded: false,
                        baseWords: [],
                        addedWords: [normalized],
                        version: (prev?.version ?? 0) + 1
                    };
                }
                if (prev.addedWords.includes(normalized) || prev.baseWords.includes(normalized)) {
                    return prev;
                }
                return {
                    ...prev,
                    addedWords: [...prev.addedWords, normalized],
                    version: prev.version + 1
                };
            });
        },
        [syncKey]
    );

    const knownMatcher = useMemo(() => {
        if (syncKey === null || state === null || state.key !== syncKey) {
            return EMPTY_KNOWN_MATCHER;
        }
        if (state.addedWords.length === 0) {
            return createKnownWordMatcher(state.baseWords, state.version, true);
        }
        return createKnownWordMatcher([...state.baseWords, ...state.addedWords], state.version, true);
    }, [syncKey, state]);

    return { knownMatcher, addKnownWord };
}
