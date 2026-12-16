import type { TranslationModel } from '@shared/translationModel';
import type { LlmFetch } from '@main/services/llmProviders';
import { createLlmAccess } from '@main/services/llmAccess';

const MODEL: TranslationModel = { provider: 'openai', model: 'model-x', baseUrl: '', thinkingLevel: 'low', tokenSlot: 'openai' };

function setup(patch: Partial<TranslationModel> = {}, token: string | null = 'sk-secret') {
    const fetchImpl = vi.fn<LlmFetch>(() => {
        return Promise.resolve(new Response(JSON.stringify({ choices: [{ message: { content: 'Olá' } }] }), { status: 200 }));
    });
    const getToken = vi.fn(() => {
        return token;
    });
    const access = createLlmAccess({
        getModel: () => {
            return { ...MODEL, ...patch };
        },
        getToken,
        fetchImpl
    });
    return { access, fetchImpl, getToken };
}

describe('createLlmAccess', () => {
    it('says what is missing in the setup, the token first', () => {
        expect(setup({ model: '' }, null).access()).toEqual({ ok: false, reason: 'no-token' });
        expect(setup({ model: '' }).access()).toEqual({ ok: false, reason: 'no-model' });
        expect(setup({ provider: 'custom' }).access()).toEqual({ ok: false, reason: 'no-address' });
    });

    it('has no token where no one gives one', () => {
        const access = createLlmAccess({
            getModel: () => {
                return MODEL;
            }
        });
        expect(access()).toEqual({ ok: false, reason: 'no-token' });
    });

    it('asks the provider of the model, with the token of its slot and the content it is given', async () => {
        const { access, fetchImpl, getToken } = setup({ provider: 'custom', baseUrl: 'http://localhost:1234/v1', tokenSlot: 'manga-custom' });
        const ready = access();
        if (!ready.ok) {
            throw new Error(ready.reason);
        }
        const { signal } = new AbortController();
        await expect(ready.ask('system', [{ type: 'text', text: 'Hi' }], signal)).resolves.toEqual({ ok: true, text: 'Olá' });
        expect(getToken.mock.calls).toEqual([['manga-custom']]);
        expect(fetchImpl).toHaveBeenCalledTimes(1);
        expect(fetchImpl).toHaveBeenCalledWith('http://localhost:1234/v1/chat/completions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer sk-secret' },
            body: JSON.stringify({
                model: 'model-x',
                messages: [
                    { role: 'system', content: 'system' },
                    { role: 'user', content: [{ type: 'text', text: 'Hi' }] }
                ],
                reasoning_effort: 'low'
            }),
            signal
        });
    });
});
