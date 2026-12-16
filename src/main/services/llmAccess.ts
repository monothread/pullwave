import { translationSetupGap, type LlmCompletionResult, type LlmTokenSlot, type LlmUserContent, type TranslationSetupGap } from '@shared/llm';
import type { TranslationModel } from '@shared/translationModel';
import { completeWithLlm, type LlmFetch } from './llmProviders';

export type LlmAccess<User = string> =
    | { ok: true; ask: (system: string, user: User, signal?: AbortSignal) => Promise<LlmCompletionResult> }
    | { ok: false; reason: TranslationSetupGap };

export interface LlmAccessDependencies {
    getModel: () => TranslationModel;
    getToken?: (slot: LlmTokenSlot) => string | null;
    fetchImpl?: LlmFetch;
}

export function createLlmAccess({ getModel, getToken, fetchImpl }: LlmAccessDependencies): () => LlmAccess<LlmUserContent> {
    return () => {
        const { tokenSlot, ...setup } = getModel();
        const token = getToken?.(tokenSlot) ?? null;
        if (token === null) {
            return { ok: false, reason: 'no-token' };
        }
        const gap = translationSetupGap(setup, true);
        if (gap !== null) {
            return { ok: false, reason: gap };
        }
        return {
            ok: true,
            ask: (system, user, signal) => {
                return completeWithLlm({ ...setup, token, system, user, signal }, fetchImpl);
            }
        };
    };
}
