import type { MessageKey, Translator } from '@shared/i18n/core';
import type { LlmErrorCode } from '@shared/llm';
import type { MangaTranslationFailure } from '@shared/mangaTranslation';
import { llmErrorText } from './translateText';

const FAILURE_KEYS: Record<MangaTranslationFailure, MessageKey> = {
    missing: 'manga.translate.error.missing',
    unreadable: 'manga.translate.error.unreadable',
    detector: 'manga.translate.error.detector',
    restorer: 'manga.translate.error.restorer',
    studio: 'manga.translate.error.studio',
    disk: 'manga.translate.error.disk',
    busy: 'manga.translate.error.busy',
    moving: 'manga.translate.error.moving',
    cancelled: 'manga.translate.error.cancelled',
    'no-token': 'manga.translate.error.no-token',
    'no-model': 'manga.translate.error.no-model',
    'no-address': 'manga.translate.error.no-address'
};

const UNUSABLE_ANSWER: LlmErrorCode = 'BAD_RESPONSE';

function isFailure(reason: string): reason is MangaTranslationFailure {
    return Object.hasOwn(FAILURE_KEYS, reason);
}

export function mangaTranslationFailureText(reason: string, t: Translator): string {
    if (isFailure(reason)) {
        return t(FAILURE_KEYS[reason]);
    }
    const code = reason.split(':', 1)[0] ?? reason;
    const detail = reason.slice(code.length + 1).trim();
    if (code === UNUSABLE_ANSWER) {
        return t('manga.translate.error.answer', { detail });
    }
    return t('manga.translate.error.failed', { reason: llmErrorText(code, t) ?? reason });
}
