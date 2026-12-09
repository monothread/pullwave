import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { patchAniCli } from '@main/services/aniPatches';
import { patchRetryWait } from '@main/services/aniRetryWait';

const ANI_CLI = join(__dirname, '../../../resources/bin/ani/ani-cli');
const DOWNLOAD = 'yt-dlp --referer "$refr" ${origin:+--add-header "Origin: $origin"} "$1" --no-skip-unavailable-fragments --fragment-retries infinite -N 16 -P "$download_dir"';

describe('patchRetryWait', () => {
    it('makes yt-dlp wait longer each time before it asks for a refused part again, send Sec-Fetch-Mode cors, and keep the pace of the app', () => {
        expect(patchRetryWait(DOWNLOAD)).toBe(
            'yt-dlp --referer "$refr" ${origin:+--add-header "Origin: $origin"} "$1" --no-skip-unavailable-fragments --fragment-retries infinite --add-header "Sec-Fetch-Mode: cors" --retry-sleep http:exp=1:10 --retry-sleep fragment:exp=1:10 ${PULLWAVE_PLUGINS:+--plugin-dirs "$PULLWAVE_PLUGINS"} -N 16 -P "$download_dir"'
        );
    });

    it('injects only the missing flags when upstream already provides --retry-sleep', () => {
        const withSleep = DOWNLOAD.replace('--fragment-retries infinite ', '--fragment-retries infinite --retry-sleep http:exp=1:5 ');
        expect(patchRetryWait(withSleep)).toBe(
            'yt-dlp --referer "$refr" ${origin:+--add-header "Origin: $origin"} "$1" --no-skip-unavailable-fragments --fragment-retries infinite --add-header "Sec-Fetch-Mode: cors" ${PULLWAVE_PLUGINS:+--plugin-dirs "$PULLWAVE_PLUGINS"} --retry-sleep http:exp=1:5 -N 16 -P "$download_dir"'
        );
    });

    it('gives null when the download is not the one it knows or already has all injected flags', () => {
        expect(patchRetryWait('')).toBeNull();
        expect(patchRetryWait(DOWNLOAD.replace('infinite', '10'))).toBeNull();
        expect(patchRetryWait(patchRetryWait(DOWNLOAD) as string)).toBeNull();
    });

    it.skipIf(!existsSync(ANI_CLI))('is part of the ani-cli that ships with the app', () => {
        const patched = patchAniCli(readFileSync(ANI_CLI, 'utf-8')) as string;
        expect(patched.match(/--fragment-retries infinite --add-header "Sec-Fetch-Mode: cors" --retry-sleep http:exp=1:10 --retry-sleep fragment:exp=1:10 \$\{PULLWAVE_PLUGINS:\+--plugin-dirs "\$PULLWAVE_PLUGINS"\} -N 16 /g)).toHaveLength(1);
    });
});
