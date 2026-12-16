import { LLM_PROVIDERS, type LlmCompletionResult, type LlmError, type LlmProtocol, type LlmProviderId, type LlmUserContent, type LlmUserPart, type ThinkingLevel } from '@shared/llm';

const MAX_RAW_LENGTH = 500;
const ANTHROPIC_VERSION = '2023-06-01';
const ANTHROPIC_MAX_TOKENS = 8192;
const QUOTA_HINT = /quota|billing|credit|balance|insufficient/i;
const THINKING_HINT = /reasoning[_. ]effort|thinking[_ ]?(?:level|config|budget)|effort parameter|output_config/i;
const INVALID_KEY_HINT = /api key not valid|invalid api key|invalid x-api-key|unauthorized/i;

export interface LlmRequest {
    provider: LlmProviderId;
    baseUrl: string;
    model: string;
    thinkingLevel: ThinkingLevel;
    token: string;
    system: string;
    user: LlmUserContent;
    signal?: AbortSignal;
}

export type LlmFetch = (url: string, init: RequestInit) => Promise<Response>;

interface PreparedRequest {
    url: string;
    headers: Record<string, string>;
    body: unknown;
}

function joinUrl(base: string, path: string): string {
    return `${base.replace(/\/+$/, '')}${path}`;
}

type ChosenThinkingLevel = Exclude<ThinkingLevel, 'default'>;

function chosenThinkingLevel({ thinkingLevel }: LlmRequest): ChosenThinkingLevel | undefined {
    return thinkingLevel === 'default' ? undefined : thinkingLevel;
}

function contentOf(user: LlmUserContent, convert: (part: LlmUserPart) => unknown): unknown {
    return typeof user === 'string' ? user : user.map(convert);
}

function openAiPart(part: LlmUserPart): unknown {
    return part.type === 'text' ? part : { type: 'image_url', image_url: { url: `data:${part.mime};base64,${part.base64}` } };
}

function anthropicPart(part: LlmUserPart): unknown {
    return part.type === 'text' ? part : { type: 'image', source: { type: 'base64', media_type: part.mime, data: part.base64 } };
}

function geminiPart(part: LlmUserPart): unknown {
    return part.type === 'text' ? { text: part.text } : { inlineData: { mimeType: part.mime, data: part.base64 } };
}

function openAiRequest(request: LlmRequest, base: string): PreparedRequest {
    return {
        url: joinUrl(base, '/chat/completions'),
        headers: { Authorization: `Bearer ${request.token}` },
        body: {
            model: request.model,
            messages: [
                { role: 'system', content: request.system },
                { role: 'user', content: contentOf(request.user, openAiPart) }
            ],
            reasoning_effort: chosenThinkingLevel(request)
        }
    };
}

function anthropicRequest(request: LlmRequest, base: string): PreparedRequest {
    const effort = chosenThinkingLevel(request);
    return {
        url: joinUrl(base, '/messages'),
        headers: { 'x-api-key': request.token, 'anthropic-version': ANTHROPIC_VERSION },
        body: {
            model: request.model,
            max_tokens: ANTHROPIC_MAX_TOKENS,
            system: request.system,
            messages: [{ role: 'user', content: contentOf(request.user, anthropicPart) }],
            output_config: effort === undefined ? undefined : { effort }
        }
    };
}

function geminiRequest(request: LlmRequest, base: string): PreparedRequest {
    const thinkingLevel = chosenThinkingLevel(request);
    return {
        url: joinUrl(base, `/models/${encodeURIComponent(request.model)}:generateContent`),
        headers: { 'x-goog-api-key': request.token },
        body: {
            systemInstruction: { parts: [{ text: request.system }] },
            contents: [{ role: 'user', parts: typeof request.user === 'string' ? [{ text: request.user }] : request.user.map(geminiPart) }],
            generationConfig: {
                responseMimeType: 'application/json',
                thinkingConfig: thinkingLevel === undefined ? undefined : { thinkingLevel }
            }
        }
    };
}

const BUILDERS: Record<LlmProtocol, (request: LlmRequest, base: string) => PreparedRequest> = {
    openai: openAiRequest,
    anthropic: anthropicRequest,
    gemini: geminiRequest
};

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null;
}

function textsOf(parts: unknown, key: string): string | null {
    if (!Array.isArray(parts)) {
        return null;
    }
    const texts = parts
        .filter((part): part is Record<string, unknown> => {
            return isRecord(part) && typeof part[key] === 'string';
        })
        .map((part) => {
            return part[key] as string;
        });
    return texts.length > 0 ? texts.join('') : null;
}

function openAiText(body: unknown): string | null {
    if (!isRecord(body) || !Array.isArray(body.choices) || !isRecord(body.choices[0]) || !isRecord(body.choices[0].message)) {
        return null;
    }
    const content = body.choices[0].message.content;
    return typeof content === 'string' ? content : null;
}

function anthropicText(body: unknown): string | null {
    return isRecord(body) ? textsOf(body.content, 'text') : null;
}

function geminiText(body: unknown): string | null {
    if (!isRecord(body) || !Array.isArray(body.candidates) || !isRecord(body.candidates[0]) || !isRecord(body.candidates[0].content)) {
        return null;
    }
    const parts = body.candidates[0].content.parts;
    if (!Array.isArray(parts)) {
        return null;
    }
    const visible = parts.filter((part) => {
        return isRecord(part) && part.thought !== true;
    });
    return textsOf(visible, 'text');
}

const READERS: Record<LlmProtocol, (body: unknown) => string | null> = {
    openai: openAiText,
    anthropic: anthropicText,
    gemini: geminiText
};

function retryAfterOf(response: Response): number | undefined {
    const seconds = Number(response.headers.get('retry-after'));
    return Number.isFinite(seconds) && seconds > 0 ? seconds : undefined;
}

const ADDRESS_CREDENTIALS = /\/\/[^\s/@]{1,500}@/g;

export function errorOf(code: LlmError['code'], raw: string, token: string, retryAfterSeconds?: number): LlmError {
    const withoutToken = token.length > 0 ? raw.split(token).join('[token]') : raw;
    const clean = withoutToken.replace(ADDRESS_CREDENTIALS, '//[hidden]@').slice(0, MAX_RAW_LENGTH);
    return retryAfterSeconds === undefined ? { code, raw: clean } : { code, raw: clean, retryAfterSeconds };
}

const OVERLOADED_STATUSES: ReadonlySet<number> = new Set([503, 529]);

export function failureOf(response: Response, text: string, token: string): LlmError {
    const { status } = response;
    if (status === 401 || status === 403 || INVALID_KEY_HINT.test(text)) {
        return errorOf('INVALID_TOKEN', text, token);
    }
    if (status === 402 || (status === 429 && QUOTA_HINT.test(text))) {
        return errorOf('QUOTA_EXCEEDED', text, token);
    }
    if (status === 429) {
        return errorOf('RATE_LIMITED', text, token, retryAfterOf(response));
    }
    if (OVERLOADED_STATUSES.has(status)) {
        return errorOf('RATE_LIMITED', `HTTP ${status}: ${text}`, token, retryAfterOf(response));
    }
    if (status === 404) {
        return errorOf('MODEL_NOT_FOUND', text, token);
    }
    return errorOf('BAD_RESPONSE', `HTTP ${status}: ${text}`, token);
}

function rejectsThinkingLevel(request: LlmRequest, status: number, text: string): boolean {
    return chosenThinkingLevel(request) !== undefined && (status === 400 || status === 422) && THINKING_HINT.test(text) && !INVALID_KEY_HINT.test(text);
}

function completionFailureOf(request: LlmRequest, response: Response, text: string): LlmError {
    if (rejectsThinkingLevel(request, response.status, text)) {
        return errorOf('THINKING_LEVEL', `HTTP ${response.status}: ${text}`, request.token);
    }
    return failureOf(response, text, request.token);
}

function parseJson(text: string): unknown {
    try {
        return JSON.parse(text) as unknown;
    } catch {
        return null;
    }
}

export async function completeWithLlm(request: LlmRequest, fetchImpl: LlmFetch = fetch): Promise<LlmCompletionResult> {
    const info = LLM_PROVIDERS[request.provider];
    const base = request.baseUrl.length > 0 ? request.baseUrl : info.defaultBaseUrl;
    const prepared = BUILDERS[info.protocol](request, base);
    try {
        const response = await fetchImpl(prepared.url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...prepared.headers },
            body: JSON.stringify(prepared.body),
            signal: request.signal
        });
        const text = await response.text();
        if (!response.ok) {
            return { ok: false, error: completionFailureOf(request, response, text) };
        }
        const answer = READERS[info.protocol](parseJson(text));
        if (answer === null) {
            return { ok: false, error: errorOf('BAD_RESPONSE', `The answer has no text: ${text}`, request.token) };
        }
        return { ok: true, text: answer };
    } catch (error) {
        if (request.signal?.aborted === true) {
            return { ok: false, error: { code: 'CANCELLED', raw: 'The translation was cancelled.' } };
        }
        return { ok: false, error: errorOf('NETWORK', error instanceof Error ? error.message : String(error), request.token) };
    }
}
