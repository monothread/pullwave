import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createStudioFileHandler, studioFileOf } from '@main/services/manga/mangaStudioFiles';
import { cleanTempDirs, makeTempDir } from '../../../helpers/tempDir';

afterEach(() => {
    cleanTempDirs();
});

describe('studioFileOf', () => {
    it('knows the page, its code and its WebAssembly', () => {
        expect(studioFileOf('pullwave-studio://app/mangaStudio.html')).toEqual({ parts: ['mangaStudio.html'], type: 'text/html' });
        expect(studioFileOf('pullwave-studio://app/assets/mangaStudio-Ab_1.js')).toEqual({ parts: ['assets', 'mangaStudio-Ab_1.js'], type: 'text/javascript' });
        expect(studioFileOf('pullwave-studio://app/assets/ort-x.wasm')).toEqual({ parts: ['assets', 'ort-x.wasm'], type: 'application/wasm' });
    });

    it.each([
        'pullwave-studio://app/index.html',
        'pullwave-studio://app/assets/../../main/index.js',
        'pullwave-studio://app/assets/..%2F..%2Fmain%2Findex.js',
        'pullwave-studio://app/assets/style.css',
        'pullwave-studio://other/mangaStudio.html',
        'file:///mangaStudio.html',
        'nope'
    ])('refuses anything else (%s)', (url) => {
        expect(studioFileOf(url)).toBeNull();
    });
});

describe('createStudioFileHandler', () => {
    it('serves the files with the headers that let the page use more than one core', async () => {
        const directory = makeTempDir();
        mkdirSync(join(directory, 'assets'));
        writeFileSync(join(directory, 'assets', 'a.js'), 'code');
        const response = await createStudioFileHandler(directory)(new Request('pullwave-studio://app/assets/a.js'));
        expect(response.status).toBe(200);
        expect(Object.fromEntries(response.headers)).toEqual({
            'content-type': 'text/javascript',
            'content-security-policy': "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'",
            'cross-origin-embedder-policy': 'require-corp',
            'cross-origin-opener-policy': 'same-origin',
            'x-content-type-options': 'nosniff'
        });
        await expect(response.text()).resolves.toBe('code');
    });

    it('answers 404 to what is not there and to what it does not serve', async () => {
        const handle = createStudioFileHandler(makeTempDir());
        expect((await handle(new Request('pullwave-studio://app/assets/a.js'))).status).toBe(404);
        expect((await handle(new Request('pullwave-studio://app/index.html'))).status).toBe(404);
    });
});
