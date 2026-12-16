import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { STUDIO_SCHEME } from '@shared/mangaStudio';

export const STUDIO_PAGE = 'mangaStudio.html';
export const ISOLATION_HEADERS = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' } as const;

const CONTENT_SECURITY_POLICY = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'";

const TYPES: Readonly<Record<string, string>> = { html: 'text/html', js: 'text/javascript', wasm: 'application/wasm' };
const ASSET = /^\/assets\/([\w.-]+\.(js|wasm))$/;

interface StudioFile {
    parts: string[];
    type: string;
}

export function studioFileOf(url: string): StudioFile | null {
    if (!URL.canParse(url)) {
        return null;
    }
    const { protocol, hostname, pathname } = new URL(url);
    if (protocol !== `${STUDIO_SCHEME}:` || hostname !== 'app') {
        return null;
    }
    if (pathname === `/${STUDIO_PAGE}`) {
        return { parts: [STUDIO_PAGE], type: TYPES['html'] as string };
    }
    const [, name, extension] = ASSET.exec(pathname) ?? [];
    return name === undefined || extension === undefined ? null : { parts: ['assets', name], type: TYPES[extension] as string };
}

export function createStudioFileHandler(directory: string): (request: Request) => Promise<Response> {
    return async (request) => {
        const file = studioFileOf(request.url);
        if (file === null) {
            return new Response(null, { status: 404 });
        }
        try {
            const bytes = await readFile(join(directory, ...file.parts));
            return new Response(new Uint8Array(bytes), { status: 200, headers: { 'Content-Type': file.type, 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': CONTENT_SECURITY_POLICY, ...ISOLATION_HEADERS } });
        } catch {
            return new Response(null, { status: 404 });
        }
    };
}
