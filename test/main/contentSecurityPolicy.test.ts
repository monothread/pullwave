import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { VIDEO_THUMBNAIL_SCHEME } from '@shared/constants';

const ROOT = resolve(__dirname, '../..');
const POLICIES = [
    ['the page', 'src/renderer/index.html'],
    ['the main process', 'src/main/index.ts']
] as const;

function imageSources(path: string): string[] {
    const source = readFileSync(resolve(ROOT, path), 'utf8');
    const directive = /img-src ([^;"`]+)/.exec(source);
    return directive === null ? [] : (directive[1] ?? '').trim().split(/\s+/);
}

describe.each(POLICIES)('the content security policy of %s', (_name, path) => {
    it('lets the covers of AniList and the posters of Kitsu be shown', () => {
        const sources = imageSources(path);
        expect(sources).toContain('https://*.anilist.co');
        expect(sources).toContain('https://media.kitsu.app');
    });

    it('keeps the pictures that come from this machine, and nothing open to every host', () => {
        const sources = imageSources(path);
        expect(sources).toContain("'self'");
        expect(sources).toContain('data:');
        expect(sources).toContain('http://127.0.0.1:*');
        expect(sources).not.toContain('*');
        expect(sources).not.toContain('https:');
    });
});

describe('the two content security policies', () => {
    it('allow the same remote hosts for pictures', () => {
        const remote = POLICIES.map(([, path]) => {
            return imageSources(path).filter((source) => {
                return source.startsWith('https://');
            });
        });
        expect(remote[0]).toEqual(remote[1]);
        expect(remote[0]).toEqual(['https://*.anilist.co', 'https://media.kitsu.app']);
    });
});

describe('the pictures of the videos being downloaded', () => {
    it('are let through by both policies: the page names the scheme, the main process its constant', () => {
        expect(VIDEO_THUMBNAIL_SCHEME).toBe('pullwave-thumb');
        expect(imageSources('src/renderer/index.html')).toContain('pullwave-thumb:');
        expect(imageSources('src/main/index.ts')).toContain('${VIDEO_THUMBNAIL_SCHEME}:');
    });
});

describe('the content security policy of the hidden page editor', () => {
    const source = readFileSync(resolve(ROOT, 'src/renderer/mangaStudio.html'), 'utf8');

    it('allows its own code and the WebAssembly of the detector, and nothing from outside', () => {
        const policy = /content="(default-src[^"]+)"/.exec(source)?.[1];
        expect(policy).toBe("default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self' ws://localhost:* http://localhost:*");
    });

    it('is the only one that allows WebAssembly', () => {
        POLICIES.forEach(([, path]) => {
            expect(readFileSync(resolve(ROOT, path), 'utf8')).not.toContain('wasm-unsafe-eval');
        });
    });
});
