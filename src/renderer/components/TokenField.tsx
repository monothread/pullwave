import { useState } from 'react';
import type { LlmStatus, LlmTokenSlot } from '@shared/llm';
import { useTranslator } from '../i18n/useTranslator';
import { ConfirmButton } from './ConfirmButton';

interface TokenTexts {
    label: string;
    saved: string;
    none: string;
    save: string;
    clear: string;
}

interface TokenFieldProps {
    slot: LlmTokenSlot;
    inputId: string;
    texts: TokenTexts;
    status: LlmStatus;
    onChanged: () => Promise<void>;
}

export function TokenField({ slot, inputId, texts, status, onChanged }: TokenFieldProps) {
    const t = useTranslator();
    const [token, setToken] = useState('');
    const [failed, setFailed] = useState(false);
    const hasToken = status.providers.includes(slot);

    async function saveToken(): Promise<void> {
        const saved = await window.api.setLlmToken(slot, token);
        setFailed(!saved);
        if (saved) {
            setToken('');
            await onChanged();
        }
    }

    async function clearToken(): Promise<void> {
        await window.api.clearLlmToken(slot);
        await onChanged();
    }

    return (
        <div className="field">
            <label className="field__label" htmlFor={inputId}>
                {texts.label}
            </label>
            <p className="update-status" aria-live="polite">
                {hasToken ? texts.saved : texts.none}
            </p>
            <div className="field-row">
                <input
                    id={inputId}
                    className="input"
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    value={token}
                    disabled={!status.canStore}
                    onChange={(event) => {
                        setToken(event.target.value);
                    }}
                />
                <button
                    type="button"
                    className="btn btn--small btn--primary"
                    disabled={!status.canStore || token.trim().length === 0}
                    onClick={() => {
                        void saveToken();
                    }}
                >
                    {texts.save}
                </button>
                {hasToken && (
                    <ConfirmButton
                        className="btn btn--small"
                        dialog={{ title: t('confirm.tokenRemove.title'), message: t('confirm.tokenRemove.message'), confirmLabel: texts.clear }}
                        onConfirm={() => {
                            void clearToken();
                        }}
                    >
                        {texts.clear}
                    </ConfirmButton>
                )}
            </div>
            {failed && (
                <p className="field__warning" role="alert">
                    {t('settings.translate.token.failed')}
                </p>
            )}
        </div>
    );
}
