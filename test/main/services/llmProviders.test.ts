import { completeWithLlm, type LlmFetch, type LlmRequest } from '@main/services/llmProviders';

interface Call {
    url: string;
    init: RequestInit;
}

function respond(status: number, body: unknown, headers: Record<string, string> = {}): Response {
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });
}

function fakeFetch(response: Response | Error): { fetchImpl: LlmFetch; calls: Call[] } {
    const calls: Call[] = [];
    const fetchImpl: LlmFetch = (url, init) => {
        calls.push({ url, init });
        return response instanceof Error ? Promise.reject(response) : Promise.resolve(response);
    };
    return { fetchImpl, calls };
}

const BASE: LlmRequest = {
    provider: 'openai',
    baseUrl: '',
    model: 'model-x',
    thinkingLevel: 'default',
    token: 'sk-secret',
    system: 'You translate.',
    user: 'Hello'
};

function bodyOf(call: Call): unknown {
    return JSON.parse(call.init.body as string);
}

describe('completeWithLlm: the requests', () => {
    it('asks an OpenAI-compatible provider with a bearer token and the chat messages', async () => {
        const { fetchImpl, calls } = fakeFetch(respond(200, { choices: [{ message: { content: 'Olá' } }] }));
        const result = await completeWithLlm(BASE, fetchImpl);
        expect(result).toEqual({ ok: true, text: 'Olá' });
        expect(calls).toHaveLength(1);
        expect(calls[0]?.url).toBe('https://api.openai.com/v1/chat/completions');
        expect(calls[0]?.init.method).toBe('POST');
        expect(calls[0]?.init.headers).toEqual({ 'Content-Type': 'application/json', Authorization: 'Bearer sk-secret' });
        expect(bodyOf(calls[0] as Call)).toEqual({
            model: 'model-x',
            messages: [
                { role: 'system', content: 'You translate.' },
                { role: 'user', content: 'Hello' }
            ]
        });
    });

    it.each([
        ['deepseek', 'https://api.deepseek.com/chat/completions'],
        ['glm', 'https://open.bigmodel.cn/api/paas/v4/chat/completions'],
        ['kimi', 'https://api.moonshot.ai/v1/chat/completions']
    ] as const)('uses the address of %s with the OpenAI protocol', async (provider, url) => {
        const { fetchImpl, calls } = fakeFetch(respond(200, { choices: [{ message: { content: 'ok' } }] }));
        await completeWithLlm({ ...BASE, provider }, fetchImpl);
        expect(calls[0]?.url).toBe(url);
    });

    it('uses the address the user chose, without doubling the slash', async () => {
        const { fetchImpl, calls } = fakeFetch(respond(200, { choices: [{ message: { content: 'ok' } }] }));
        await completeWithLlm({ ...BASE, provider: 'custom', baseUrl: 'http://localhost:11434/v1/' }, fetchImpl);
        expect(calls[0]?.url).toBe('http://localhost:11434/v1/chat/completions');
    });

    it('asks Anthropic with its key header, version and the system apart', async () => {
        const { fetchImpl, calls } = fakeFetch(respond(200, { content: [{ type: 'text', text: 'Olá ' }, { type: 'text', text: 'mundo' }] }));
        const result = await completeWithLlm({ ...BASE, provider: 'anthropic' }, fetchImpl);
        expect(result).toEqual({ ok: true, text: 'Olá mundo' });
        expect(calls[0]?.url).toBe('https://api.anthropic.com/v1/messages');
        expect(calls[0]?.init.headers).toEqual({
            'Content-Type': 'application/json',
            'x-api-key': 'sk-secret',
            'anthropic-version': '2023-06-01'
        });
        expect(bodyOf(calls[0] as Call)).toEqual({
            model: 'model-x',
            max_tokens: 8192,
            system: 'You translate.',
            messages: [{ role: 'user', content: 'Hello' }]
        });
    });

    it('asks Gemini with its key header and the model in the address, ignoring thought parts', async () => {
        const { fetchImpl, calls } = fakeFetch(
            respond(200, {
                candidates: [
                    {
                        content: {
                            parts: [
                                { thought: true, text: 'Internal reasoning about pronouns' },
                                { text: 'Olá' },
                                { text: '!' }
                            ]
                        }
                    }
                ]
            })
        );
        const result = await completeWithLlm({ ...BASE, provider: 'gemini', model: 'gem ini' }, fetchImpl);
        expect(result).toEqual({ ok: true, text: 'Olá!' });
        expect(calls[0]?.url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gem%20ini:generateContent');
        expect(calls[0]?.init.headers).toEqual({ 'Content-Type': 'application/json', 'x-goog-api-key': 'sk-secret' });
        expect(bodyOf(calls[0] as Call)).toEqual({
            systemInstruction: { parts: [{ text: 'You translate.' }] },
            contents: [{ role: 'user', parts: [{ text: 'Hello' }] }],
            generationConfig: { responseMimeType: 'application/json' }
        });
    });

    it('treats Gemini answers that contain only thought parts as BAD_RESPONSE', async () => {
        const { fetchImpl } = fakeFetch(
            respond(200, {
                candidates: [{ content: { parts: [{ thought: true, text: 'Only thinking' }] } }]
            })
        );
        const result = await completeWithLlm({ ...BASE, provider: 'gemini' }, fetchImpl);
        expect(result).toEqual({
            ok: false,
            error: {
                code: 'BAD_RESPONSE',
                raw: 'The answer has no text: {"candidates":[{"content":{"parts":[{"thought":true,"text":"Only thinking"}]}}]}'
            }
        });
    });
});

describe('completeWithLlm: the pictures', () => {
    const user: LlmRequest['user'] = [
        { type: 'text', text: 'The page:' },
        { type: 'image', mime: 'image/jpeg', base64: 'QUJD' }
    ];

    it('sends them to an OpenAI-compatible provider as data addresses', async () => {
        const { fetchImpl, calls } = fakeFetch(respond(200, { choices: [{ message: { content: 'Olá' } }] }));
        await expect(completeWithLlm({ ...BASE, user }, fetchImpl)).resolves.toEqual({ ok: true, text: 'Olá' });
        expect(bodyOf(calls[0] as Call)).toEqual({
            model: 'model-x',
            messages: [
                { role: 'system', content: 'You translate.' },
                {
                    role: 'user',
                    content: [
                        { type: 'text', text: 'The page:' },
                        { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,QUJD' } }
                    ]
                }
            ]
        });
    });

    it('sends them to Anthropic as base64 sources', async () => {
        const { fetchImpl, calls } = fakeFetch(respond(200, { content: [{ type: 'text', text: 'Olá' }] }));
        await expect(completeWithLlm({ ...BASE, provider: 'anthropic', user }, fetchImpl)).resolves.toEqual({ ok: true, text: 'Olá' });
        expect(bodyOf(calls[0] as Call)).toEqual({
            model: 'model-x',
            max_tokens: 8192,
            system: 'You translate.',
            messages: [
                {
                    role: 'user',
                    content: [
                        { type: 'text', text: 'The page:' },
                        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'QUJD' } }
                    ]
                }
            ]
        });
    });

    it('sends them to Gemini as inline data', async () => {
        const { fetchImpl, calls } = fakeFetch(respond(200, { candidates: [{ content: { parts: [{ text: 'Olá' }] } }] }));
        await expect(completeWithLlm({ ...BASE, provider: 'gemini', user }, fetchImpl)).resolves.toEqual({ ok: true, text: 'Olá' });
        expect(bodyOf(calls[0] as Call)).toEqual({
            systemInstruction: { parts: [{ text: 'You translate.' }] },
            contents: [{ role: 'user', parts: [{ text: 'The page:' }, { inlineData: { mimeType: 'image/jpeg', data: 'QUJD' } }] }],
            generationConfig: { responseMimeType: 'application/json' }
        });
    });
});

describe('completeWithLlm: the thinking level', () => {
    const MESSAGES = [
        { role: 'system', content: 'You translate.' },
        { role: 'user', content: 'Hello' }
    ];
    const LEVELS = ['low', 'medium', 'high'] as const;
    const OPENAI_PROTOCOL = ['openai', 'deepseek', 'glm', 'kimi', 'custom'] as const;
    const OPENAI_CASES = OPENAI_PROTOCOL.flatMap((provider) => {
        return LEVELS.map((thinkingLevel) => {
            return { provider, thinkingLevel };
        });
    });

    it.each(OPENAI_CASES)('asks $provider for the $thinkingLevel level as the effort of the reasoning', async ({ provider, thinkingLevel }) => {
        const { fetchImpl, calls } = fakeFetch(respond(200, { choices: [{ message: { content: 'ok' } }] }));
        await completeWithLlm({ ...BASE, provider, thinkingLevel }, fetchImpl);
        expect(bodyOf(calls[0] as Call)).toEqual({ model: 'model-x', messages: MESSAGES, reasoning_effort: thinkingLevel });
    });

    it.each(OPENAI_PROTOCOL)('sends %s no level when it is the one of the model', async (provider) => {
        const { fetchImpl, calls } = fakeFetch(respond(200, { choices: [{ message: { content: 'ok' } }] }));
        await completeWithLlm({ ...BASE, provider }, fetchImpl);
        expect(bodyOf(calls[0] as Call)).toEqual({ model: 'model-x', messages: MESSAGES });
    });

    it.each(LEVELS)('asks Anthropic for the %s level as the effort of the answer', async (thinkingLevel) => {
        const { fetchImpl, calls } = fakeFetch(respond(200, { content: [{ type: 'text', text: 'ok' }] }));
        await completeWithLlm({ ...BASE, provider: 'anthropic', thinkingLevel }, fetchImpl);
        expect(bodyOf(calls[0] as Call)).toEqual({
            model: 'model-x',
            max_tokens: 8192,
            system: 'You translate.',
            messages: [{ role: 'user', content: 'Hello' }],
            output_config: { effort: thinkingLevel }
        });
    });

    it.each(LEVELS)('asks Gemini for the %s level in the configuration of the thinking', async (thinkingLevel) => {
        const { fetchImpl, calls } = fakeFetch(respond(200, { candidates: [{ content: { parts: [{ text: 'ok' }] } }] }));
        await completeWithLlm({ ...BASE, provider: 'gemini', thinkingLevel }, fetchImpl);
        expect(bodyOf(calls[0] as Call)).toEqual({
            systemInstruction: { parts: [{ text: 'You translate.' }] },
            contents: [{ role: 'user', parts: [{ text: 'Hello' }] }],
            generationConfig: { responseMimeType: 'application/json', thinkingConfig: { thinkingLevel } }
        });
    });

    it.each([
        [400, 'Unrecognized request argument supplied: reasoning_effort'],
        [400, 'Thinking level is not supported for this model.'],
        [422, 'This model does not support the effort parameter.'],
        [400, 'Invalid JSON payload received. Unknown name "thinkingLevel"'],
        [400, 'thinking_level is not supported'],
        [400, 'output_config: Extra inputs are not permitted']
    ])('says the model does not accept the level on %i: %s', async (status, text) => {
        expect(await completeWithLlm({ ...BASE, thinkingLevel: 'low' }, fakeFetch(respond(status, text)).fetchImpl)).toEqual({
            ok: false,
            error: { code: 'THINKING_LEVEL', raw: `HTTP ${status}: ${text}` }
        });
    });

    it('does not give back the token when the model does not accept the level', async () => {
        expect(await completeWithLlm({ ...BASE, thinkingLevel: 'low' }, fakeFetch(respond(400, 'sk-secret: unknown reasoning_effort')).fetchImpl)).toEqual({
            ok: false,
            error: { code: 'THINKING_LEVEL', raw: 'HTTP 400: [token]: unknown reasoning_effort' }
        });
    });

    it.each([
        ['no level was asked for', 'default', 400, 'unknown reasoning_effort', { code: 'BAD_RESPONSE', raw: 'HTTP 400: unknown reasoning_effort' }],
        ['the refusal is about something else', 'low', 400, 'bad request', { code: 'BAD_RESPONSE', raw: 'HTTP 400: bad request' }],
        ['the provider itself failed', 'low', 500, 'reasoning crashed', { code: 'BAD_RESPONSE', raw: 'HTTP 500: reasoning crashed' }],
        ['the token is the problem', 'low', 400, 'API key not valid.', { code: 'INVALID_TOKEN', raw: 'API key not valid.' }],
        ['the token is the problem and the answer names the level too', 'low', 400, 'invalid api key, reasoning_effort ignored', { code: 'INVALID_TOKEN', raw: 'invalid api key, reasoning_effort ignored' }],
        ['the name of the model has the word', 'low', 400, 'Invalid model: kimi-thinking-preview', { code: 'BAD_RESPONSE', raw: 'HTTP 400: Invalid model: kimi-thinking-preview' }]
    ] as const)('does not blame the level when %s', async (_name, thinkingLevel, status, text, error) => {
        expect(await completeWithLlm({ ...BASE, thinkingLevel }, fakeFetch(respond(status, text)).fetchImpl)).toEqual({ ok: false, error });
    });
});

describe('completeWithLlm: the answers that are not a text', () => {
    async function errorOf(response: Response | Error, request: LlmRequest = BASE) {
        const result = await completeWithLlm(request, fakeFetch(response).fetchImpl);
        if (result.ok) {
            throw new Error('expected an error');
        }
        return result.error;
    }

    it.each([401, 403])('says the token is not accepted on %i', async (status) => {
        expect(await errorOf(respond(status, 'nope'))).toEqual({ code: 'INVALID_TOKEN', raw: 'nope' });
    });

    it('says the token is not accepted when Gemini calls the key not valid', async () => {
        expect(await errorOf(respond(400, 'API key not valid. Please pass a valid API key.'), { ...BASE, provider: 'gemini' })).toEqual({
            code: 'INVALID_TOKEN',
            raw: 'API key not valid. Please pass a valid API key.'
        });
    });

    it('says the credit is over on 402', async () => {
        expect(await errorOf(respond(402, 'Insufficient Balance'))).toEqual({ code: 'QUOTA_EXCEEDED', raw: 'Insufficient Balance' });
    });

    it('says the credit is over on a 429 that talks about the quota', async () => {
        expect(await errorOf(respond(429, 'You exceeded your current quota'))).toEqual({
            code: 'QUOTA_EXCEEDED',
            raw: 'You exceeded your current quota'
        });
    });

    it('says to wait on a 429, with how long the provider asked', async () => {
        expect(await errorOf(respond(429, 'slow down', { 'retry-after': '7' }))).toEqual({
            code: 'RATE_LIMITED',
            raw: 'slow down',
            retryAfterSeconds: 7
        });
    });

    it('says to wait on a 429 without a usable retry-after', async () => {
        expect(await errorOf(respond(429, 'slow down', { 'retry-after': 'soon' }))).toEqual({ code: 'RATE_LIMITED', raw: 'slow down' });
        expect(await errorOf(respond(429, 'slow down'))).toEqual({ code: 'RATE_LIMITED', raw: 'slow down' });
    });

    it('says to wait on a 503, when the model is overloaded, with how long the provider asked', async () => {
        expect(await errorOf(respond(503, 'overloaded', { 'retry-after': '9' }))).toEqual({ code: 'RATE_LIMITED', raw: 'HTTP 503: overloaded', retryAfterSeconds: 9 });
        expect(await errorOf(respond(503, 'overloaded'))).toEqual({ code: 'RATE_LIMITED', raw: 'HTTP 503: overloaded' });
        expect(await errorOf(respond(529, 'overloaded_error'))).toEqual({ code: 'RATE_LIMITED', raw: 'HTTP 529: overloaded_error' });
    });

    it('hides the name and the password of an address in what it says', async () => {
        expect(await errorOf(respond(400, 'could not reach http://me:my-password@host/v1'))).toEqual({ code: 'BAD_RESPONSE', raw: 'HTTP 400: could not reach http://[hidden]@host/v1' });
    });

    it('says the model is not there on 404', async () => {
        expect(await errorOf(respond(404, 'no such model'))).toEqual({ code: 'MODEL_NOT_FOUND', raw: 'no such model' });
    });

    it('keeps the status and the text of any other failure', async () => {
        expect(await errorOf(respond(500, 'boom'))).toEqual({ code: 'BAD_RESPONSE', raw: 'HTTP 500: boom' });
    });

    it('never gives back the token, and cuts a long text', async () => {
        const error = await errorOf(respond(500, `sk-secret ${'x'.repeat(800)}`));
        expect(error.raw).not.toContain('sk-secret');
        expect(error.raw.startsWith('HTTP 500: [token] ')).toBe(true);
        expect(error.raw).toHaveLength(500);
    });

    it('says the answer has no text when it is not what the protocol gives', async () => {
        expect(await errorOf(respond(200, { choices: [] }))).toEqual({ code: 'BAD_RESPONSE', raw: 'The answer has no text: {"choices":[]}' });
        expect(await errorOf(respond(200, 'not json'))).toEqual({ code: 'BAD_RESPONSE', raw: 'The answer has no text: not json' });
        expect(await errorOf(respond(200, { content: [{ type: 'tool_use' }] }), { ...BASE, provider: 'anthropic' })).toEqual({
            code: 'BAD_RESPONSE',
            raw: 'The answer has no text: {"content":[{"type":"tool_use"}]}'
        });
        expect(await errorOf(respond(200, { candidates: [{ content: {} }] }), { ...BASE, provider: 'gemini' })).toEqual({
            code: 'BAD_RESPONSE',
            raw: 'The answer has no text: {"candidates":[{"content":{}}]}'
        });
        expect(await errorOf(respond(200, { candidates: [{}] }), { ...BASE, provider: 'gemini' })).toEqual({
            code: 'BAD_RESPONSE',
            raw: 'The answer has no text: {"candidates":[{}]}'
        });
        expect(await errorOf(respond(200, { choices: [{ message: { content: null } }] }))).toEqual({
            code: 'BAD_RESPONSE',
            raw: 'The answer has no text: {"choices":[{"message":{"content":null}}]}'
        });
    });

    it('says the provider could not be reached, without the token', async () => {
        expect(await errorOf(new Error('connect ECONNREFUSED sk-secret'))).toEqual({ code: 'NETWORK', raw: 'connect ECONNREFUSED [token]' });
        expect(await errorOf(new Error('')).then((error) => {
            return error.code;
        })).toBe('NETWORK');
    });

    it('says it was cancelled when the user aborted', async () => {
        const controller = new AbortController();
        controller.abort();
        expect(await errorOf(new Error('aborted'), { ...BASE, signal: controller.signal })).toEqual({
            code: 'CANCELLED',
            raw: 'The translation was cancelled.'
        });
    });
});

describe('completeWithLlm: the signal', () => {
    it('passes a signal to the request, which follows the one of the user', async () => {
        const controller = new AbortController();
        const { fetchImpl, calls } = fakeFetch(respond(200, { choices: [{ message: { content: 'ok' } }] }));
        await completeWithLlm({ ...BASE, signal: controller.signal }, fetchImpl);
        expect(calls[0]?.init.signal).toBe(controller.signal);
    });

    it('sets no limit of time of its own', async () => {
        const timeout = vi.spyOn(AbortSignal, 'timeout');
        const { fetchImpl, calls } = fakeFetch(respond(200, { choices: [{ message: { content: 'ok' } }] }));
        await completeWithLlm(BASE, fetchImpl);
        expect(calls[0]?.init.signal).toBeUndefined();
        expect(timeout).not.toHaveBeenCalled();
        timeout.mockRestore();
    });

    it('waits for the provider until the user cancels', async () => {
        const controller = new AbortController();
        const never: LlmFetch = (_url, init) => {
            return new Promise<Response>((_resolve, reject) => {
                (init.signal as AbortSignal).addEventListener('abort', () => {
                    reject(new Error('aborted'));
                });
            });
        };
        const pending = completeWithLlm({ ...BASE, signal: controller.signal }, never);
        controller.abort();
        expect(await pending).toEqual({ ok: false, error: { code: 'CANCELLED', raw: 'The translation was cancelled.' } });
    });
});
