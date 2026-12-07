import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { patchServerOrder, SORT_LINKS_FUNCTION } from '@main/services/aniServerOrder';
import { executableName } from '@main/services/binaryResolver';
import { SORT_PARTS } from '../../helpers/aniCliScripts';
import { cleanTempDirs, makeTempDir } from '../../helpers/tempDir';

const ANI = join(__dirname, '../../../resources/bin/ani');
const BUSYBOX = join(ANI, executableName('busybox'));

afterEach(() => {
    cleanTempDirs();
});

describe('patchServerOrder', () => {
    it('sorts both lists of links its own way', () => {
        const patched = patchServerOrder(SORT_PARTS) as string;
        expect(patched).not.toContain('sort -n -r -s');
        expect(patched.match(/\| pullwave_sort_links\)/g)).toHaveLength(2);
        expect(patched.indexOf('pullwave_sort_links() {')).toBeLessThan(patched.indexOf('miruro_m3u8() {'));
    });

    it('gives null when a place it changes is not the one it knows', () => {
        expect(patchServerOrder(SORT_PARTS.replace('miruro_m3u8() {', 'other() {'))).toBeNull();
        expect(patchServerOrder(SORT_PARTS.replace('sort -n -r -s)', 'sort)'))).toBeNull();
        expect(patchServerOrder('')).toBeNull();
    });

    it.skipIf(!existsSync(BUSYBOX))('fits the ani-cli that ships with the app', () => {
        expect(patchServerOrder(readFileSync(join(ANI, 'ani-cli'), 'utf-8'))).not.toBeNull();
    });

    it.skipIf(!existsSync(BUSYBOX))('puts the highest resolution first, and the last server of the source first between equals, whatever the busybox', () => {
        const directory = makeTempDir();
        const tools = join(directory, 'tools');
        mkdirSync(tools);
        if (process.platform !== 'win32') {
            ['nl', 'sort', 'cut', 'sed'].forEach((name) => {
                symlinkSync(BUSYBOX, join(tools, name));
            });
        }
        const file = join(directory, 'sort.sh');
        writeFileSync(file, `${SORT_LINKS_FUNCTION}printf '%s\\n' "$LINKS" | pullwave_sort_links\n`);
        const links = ['default D >u', '720p A >u', '1080p B >u|x y', '360p C >u', '4K F >u', '1080p E >u', '2160p G >u', '1080p A >u'];
        const sorted = execFileSync(BUSYBOX, ['sh', file], { env: { LINKS: links.join('\n'), PATH: tools, ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) }, encoding: 'utf-8' });
        expect(sorted.trim().split('\n')).toEqual(['2160p G >u', '2160p F >u', '1080p A >u', '1080p E >u', '1080p B >u|x y', '720p A >u', '360p C >u', 'default D >u']);
    });
});
