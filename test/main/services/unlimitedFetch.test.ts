import { createServer, type IncomingHttpHeaders, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { buffer } from 'node:stream/consumers';
import { completeWithLlm, type LlmRequest } from '@main/services/llmProviders';
import { fetchWithoutTimeLimit } from '@main/services/unlimitedFetch';

interface Received {
    method: string | undefined;
    url: string | undefined;
    headers: IncomingHttpHeaders;
    body: Buffer;
}

type Answer = (request: IncomingMessage, response: ServerResponse) => void;

const servers: Server[] = [];

async function serve(answer: Answer): Promise<{ base: string; received: Received[]; closed: Promise<void> }> {
    const received: Received[] = [];
    let markClosed: () => void = () => {
        return undefined;
    };
    const closed = new Promise<void>((resolve) => {
        markClosed = resolve;
    });
    const server = createServer((request, response) => {
        response.on('close', markClosed);
        void buffer(request).then((body) => {
            received.push({ method: request.method, url: request.url, headers: request.headers, body });
            answer(request, response);
        }, () => {
            return undefined;
        });
    });
    servers.push(server);
    await new Promise<void>((resolve) => {
        server.listen(0, '127.0.0.1', resolve);
    });
    return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, received, closed };
}

async function until(condition: () => boolean): Promise<void> {
    await vi.waitFor(() => {
        expect(condition()).toBe(true);
    });
}

const silent: Answer = () => {
    return undefined;
};

afterEach(async () => {
    await Promise.all(
        servers.splice(0).map((server) => {
            server.closeAllConnections();
            return new Promise((resolve) => {
                server.close(resolve);
            });
        })
    );
});

describe('fetchWithoutTimeLimit', () => {
    it('sends the method, the headers and the text, and gives back the status, the headers and the text of the answer', async () => {
        const { base, received } = await serve((_request, response) => {
            response.writeHead(429, { 'Content-Type': 'text/plain; charset=utf-8', 'Retry-After': '7' }).end('devagar, 日本');
        });
        const response = await fetchWithoutTimeLimit(`${base}/v1/chat?x=1`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer secret' },
            body: '{"text":"olá, こんにちは"}'
        });
        expect([response.status, response.ok, response.headers.get('retry-after'), response.headers.get('content-type'), await response.text()]).toEqual([429, false, '7', 'text/plain; charset=utf-8', 'devagar, 日本']);
        expect(received.map(({ method, url, headers, body }) => {
            return [method, url, headers['content-type'], headers.authorization, headers['accept-encoding'], headers['content-length'], body.toString('utf-8')];
        })).toEqual([['POST', '/v1/chat?x=1', 'application/json', 'Bearer secret', 'identity', String(Buffer.byteLength('{"text":"olá, こんにちは"}')), '{"text":"olá, こんにちは"}']]);
    });

    it('uploads a form with a file, byte by byte', async () => {
        const { base, received } = await serve((_request, response) => {
            response.end('ok');
        });
        const audio = Uint8Array.from({ length: 300_000 }, (_unused, index) => {
            return index % 256;
        });
        const form = new FormData();
        form.append('file', new Blob([audio], { type: 'audio/mpeg' }), 'part-0.mp3');
        form.append('model', 'whisper-1');
        const response = await fetchWithoutTimeLimit(base, { method: 'POST', headers: { Authorization: 'Bearer secret' }, body: form });
        expect(await response.text()).toBe('ok');
        const [sent] = received as [Received];
        const read = await new Response(new Uint8Array(sent.body), { headers: { 'content-type': sent.headers['content-type'] as string } }).formData();
        const file = read.get('file') as File;
        expect([file.name, file.type, read.get('model')]).toEqual(['part-0.mp3', 'audio/mpeg', 'whisper-1']);
        expect(Buffer.from(await file.arrayBuffer()).equals(Buffer.from(audio))).toBe(true);
    });

    it.each([204, 205, 304])('accepts an answer with no body (%i)', async (status) => {
        const { base } = await serve((_request, response) => {
            response.writeHead(status).end();
        });
        const response = await fetchWithoutTimeLimit(base, { method: 'POST', body: '{}' });
        expect([response.status, await response.text()]).toEqual([status, '']);
    });

    it.each([301, 302, 307, 308])('does not follow a redirect (%i), so the token does not go to another address', async (status) => {
        const other = await serve((_request, response) => {
            response.end('stolen');
        });
        const { base } = await serve((_request, response) => {
            response.writeHead(status, { Location: `${other.base.replace('127.0.0.1', 'localhost')}/elsewhere` }).end();
        });
        const response = await fetchWithoutTimeLimit(base, { method: 'POST', headers: { 'x-goog-api-key': 'secret' }, body: '{}' });
        expect([response.status, response.ok]).toEqual([status, false]);
        expect(other.received).toEqual([]);
    });

    it('lets many requests to the same address wait at once', async () => {
        const { base, received } = await serve((request, response) => {
            if (request.url === '/last') {
                response.end('answered');
            }
        });
        const controller = new AbortController();
        const waiting = Array.from({ length: 8 }, () => {
            return fetchWithoutTimeLimit(`${base}/waiting`, { method: 'POST', body: '{}', signal: controller.signal });
        });
        await until(() => {
            return received.length === 8;
        });
        expect(await (await fetchWithoutTimeLimit(`${base}/last`, { method: 'POST', body: '{}' })).text()).toBe('answered');
        controller.abort();
        expect((await Promise.allSettled(waiting)).map(({ status }) => {
            return status;
        })).toEqual(Array.from({ length: 8 }, () => {
            return 'rejected';
        }));
    });

    it('rejects when nothing answers at the address', async () => {
        const { base } = await serve(silent);
        await Promise.all(servers.splice(0).map((server) => {
            return new Promise((resolve) => {
                server.close(resolve);
            });
        }));
        await expect(fetchWithoutTimeLimit(base, { method: 'POST', body: '{}' })).rejects.toMatchObject({ code: 'ECONNREFUSED' });
    });

    it('rejects when the connection is cut in the middle of the answer', async () => {
        const { base } = await serve((request, response) => {
            response.writeHead(200, { 'Content-Length': '5000' });
            response.write('{"choices":[', () => {
                request.socket.destroy();
            });
        });
        await expect(fetchWithoutTimeLimit(base, { method: 'POST', body: '{}' })).rejects.toThrow('aborted');
    });
});

describe('fetchWithoutTimeLimit: cancelling a request to a language model', () => {
    function requestTo(base: string, signal: AbortSignal): LlmRequest {
        return { provider: 'custom', baseUrl: base, model: 'm', thinkingLevel: 'default', token: 'secret', system: 's', user: 'u', signal };
    }

    const CANCELLED = { ok: false, error: { code: 'CANCELLED', raw: 'The translation was cancelled.' } };

    it('does not even send it when it was cancelled before', async () => {
        const { base, received } = await serve(silent);
        const controller = new AbortController();
        controller.abort();
        expect(await completeWithLlm(requestTo(base, controller.signal), fetchWithoutTimeLimit)).toEqual(CANCELLED);
        expect(received).toEqual([]);
    });

    it('drops the connection while the answer has not come', async () => {
        const { base, received, closed } = await serve(silent);
        const controller = new AbortController();
        const pending = completeWithLlm(requestTo(base, controller.signal), fetchWithoutTimeLimit);
        await until(() => {
            return received.length === 1;
        });
        controller.abort();
        expect(await pending).toEqual(CANCELLED);
        await closed;
    });

    it('drops the connection in the middle of the answer', async () => {
        let answering = false;
        const { base, closed } = await serve((_request, response) => {
            response.writeHead(200);
            response.write('{"choices":[', () => {
                answering = true;
            });
        });
        const controller = new AbortController();
        const pending = completeWithLlm(requestTo(base, controller.signal), fetchWithoutTimeLimit);
        await until(() => {
            return answering;
        });
        controller.abort();
        expect(await pending).toEqual(CANCELLED);
        await closed;
    });
});
