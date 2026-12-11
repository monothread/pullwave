import { request as requestHttp, type IncomingMessage, type RequestOptions } from 'node:http';
import { request as requestHttps } from 'node:https';
import { buffer } from 'node:stream/consumers';
import type { LlmFetch } from './llmProviders';

const KEEP_ALIVE_MS = 30_000;
const STATUSES_WITH_NO_BODY: readonly number[] = [204, 205, 304];

function send(url: URL, options: RequestOptions, body: Buffer): Promise<IncomingMessage> {
    return new Promise((resolve, reject) => {
        const start = url.protocol === 'https:' ? requestHttps : requestHttp;
        const outgoing = start(url, options, resolve);
        outgoing.on('socket', (socket) => {
            socket.setKeepAlive(true, KEEP_ALIVE_MS);
        });
        outgoing.on('error', reject);
        outgoing.end(body);
    });
}

function headersOf({ rawHeaders }: IncomingMessage): Headers {
    const headers = new Headers();
    for (let index = 0; index + 1 < rawHeaders.length; index += 2) {
        headers.append(rawHeaders[index] as string, rawHeaders[index + 1] as string);
    }
    return headers;
}

// The fetch of Node gives up after 300 s without an answer, and the one of Electron drops the request when a network interface changes on Linux.
export const fetchWithoutTimeLimit: LlmFetch = async (url, init) => {
    const request = new Request(url, init);
    const body = Buffer.from(await request.arrayBuffer());
    const incoming = await send(
        new URL(url),
        {
            method: request.method,
            headers: { ...Object.fromEntries(request.headers), 'accept-encoding': 'identity', 'content-length': body.byteLength },
            signal: init.signal ?? undefined,
            agent: false
        },
        body
    );
    const answer = await buffer(incoming);
    const status = incoming.statusCode as number;
    return new Response(STATUSES_WITH_NO_BODY.includes(status) ? null : new Uint8Array(answer), { status, headers: headersOf(incoming) });
};
