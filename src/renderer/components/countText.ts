import type { MessageKey, MessageParams, Translator } from '@shared/i18n';

export interface CountKeys {
    one: MessageKey;
    many: MessageKey;
}

export function countText(t: Translator, count: number, keys: CountKeys, params: MessageParams = {}): string {
    if (count === 1) {
        return t(keys.one, params);
    }
    return t(keys.many, { ...params, count });
}
