import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MAX_SEARCH_PAGES, ORIGINAL_SEARCH, PATCHED_SEARCH, patchSearchPages, SEARCH_MIN_VARIABLE, SEARCH_MORE_MARKER, SEARCH_PAGES_NEEDS } from '@main/services/aniSearchPages';
import { patchAniCli, patchReport } from '@main/services/aniPatches';
import { ANI_CLI_PATH, BUSYBOX_PATH, busyboxEnv, prepareBusyboxTools, toShellPath } from '../../helpers/busybox';
import { cleanTempDirs, makeTempDir } from '../../helpers/tempDir';

afterEach(() => {
    cleanTempDirs();
});

const BUNDLED = ANI_CLI_PATH;

describe('the constants', () => {
    it('names the variable the app sets, the line the script prints and the most pages it reads', () => {
        expect(SEARCH_MIN_VARIABLE).toBe('PULLWAVE_SEARCH_MIN');
        expect(SEARCH_MORE_MARKER).toBe('PULLWAVE_SEARCH_MORE');
        expect(MAX_SEARCH_PAGES).toBe(20);
    });
});

describe('patchSearchPages', () => {
    it('replaces the search of the script with the one that goes on to the next pages', () => {
        const source = `before\n${ORIGINAL_SEARCH}\nafter`;
        const patched = patchSearchPages(source) as string;
        expect(patched).toBe(`before\n${PATCHED_SEARCH}\nafter`);
        expect(patched).not.toContain(ORIGINAL_SEARCH);
        expect(patched).toContain('miruro_search_fetch() {');
        expect(patched).toContain('miruro_search_results() {');
        expect(patched).toContain('miruro_search_next_cursor() {');
        expect(patched).toContain('"${PULLWAVE_SEARCH_MIN:-}"');
        expect(patched).toContain('printf "PULLWAVE_SEARCH_MORE\\n" >&2');
        expect(patched).toContain('[ "$_pw_page" -ge 20 ]');
    });

    it('does not fit a script whose search changed, or one that has none', () => {
        expect(patchSearchPages(ORIGINAL_SEARCH.replace('entityItems:', 'otherItems:'))).toBeNull();
        expect(patchSearchPages(ORIGINAL_SEARCH.replace('miruro_search()', 'miruro_find()'))).toBeNull();
        expect(patchSearchPages('')).toBeNull();
        expect(patchSearchPages('a different script')).toBeNull();
    });

    it('does not fit a script that already has it, so it is not changed twice', () => {
        const patched = patchSearchPages(ORIGINAL_SEARCH) as string;
        expect(patchSearchPages(patched)).toBeNull();
        expect(patchAniCli(patched)).toBeNull();
    });

    it('is part of the changes of the app, and is reported on its own', () => {
        expect(patchReport(ORIGINAL_SEARCH)).toEqual({ subtitleSelection: false, allSubtitles: false, debugReferer: false, menuIds: false, singleResult: false, searchPages: true });
        expect(patchReport('')).toMatchObject({ searchPages: false });
        expect(patchAniCli(ORIGINAL_SEARCH)).toBe(PATCHED_SEARCH);
    });

    it('says what its code reads from the script', () => {
        expect(SEARCH_PAGES_NEEDS).toEqual(['miruro_curl', 'miruro_base']);
    });

    it('fits the script of ani-cli that comes with the app, when it is there', () => {
        if (existsSync(BUNDLED)) {
            const script = readFileSync(BUNDLED, 'utf-8');
            expect(patchReport(script).searchPages).toBe(true);
            expect(patchSearchPages(script)).toContain('miruro_search_next_cursor() {');
        }
    });
});

interface Page {
    titles: Array<{ id: string; anilist: string; mal: string; title: string }>;
    nextCursor: string | null;
    hasMore?: boolean;
    cloudflare?: boolean;
}

function entryOf(title: string, number: number): { id: string; anilist: string; mal: string; title: string } {
    return { id: `m${String(number)}`, anilist: String(100 + number), mal: String(200 + number), title };
}

function pageHtml(page: Page): string {
    if (page.cloudflare === true) {
        return 'CLOUDFLARE';
    }
    const items = page.titles
        .map((item) => {
            return `{id:"${item.id}",external_ids:{mal:["${item.mal}"],anilist:["${item.anilist}"]},title:{romaji:"${item.title}",english:"${item.title}"},format:"TV"}`;
        })
        .join(',');
    const cursor = page.nextCursor === null ? 'null' : `"${page.nextCursor}"`;
    const hasMore = page.hasMore ?? page.nextCursor !== null;
    return `<script>items:[${items}],entityItems:[],nextCursor:${cursor},hasMore:${String(hasMore)},limit:24</script>`;
}

interface Run {
    stdout: string;
    stderr: string;
    status: number | null;
    fetched: string[];
}

function runSearch(script: string, pages: (page: number) => Page, env: Record<string, string> = {}): Run {
    const dir = makeTempDir();
    const tools = prepareBusyboxTools(join(dir, 'tools'));
    const dirPath = toShellPath(dir);
    writeFileSync(join(dir, 'search.sh'), `${script}\n`);
    const log = join(dir, 'log.txt');
    const logPath = toShellPath(log);
    const stand = [
        `miruro_base='https://miruro.example'`,
        `die() { printf '%s\\n' "$*" >&2; exit 1; }`,
        `miruro_curl() {`,
        `    _cursor=""`,
        `    for _arg; do`,
        `        case "$_arg" in cursor=*) _cursor="\${_arg#cursor=}" ;; esac`,
        `    done`,
        `    if [ -n "$_cursor" ]; then`,
        `        printf '%s?cursor=%s\\n' "$1" "$_cursor" >> '${logPath}'`,
        `        _n="\${_cursor#cur_}"`,
        `    else`,
        `        printf '%s\\n' "$1" >> '${logPath}'`,
        `        _n=1`,
        `    fi`,
        `    _body="$(cat "${dirPath}/page$_n.html")"`,
        `    if [ "$_body" = "CLOUDFLARE" ]; then die "Blocked by cloudflare."; fi`,
        `    printf '%s' "$_body"`,
        `}`,
        `. '${toShellPath(join(dir, 'search.sh'))}'`,
        `miruro_search "$1"`
    ].join('\n');
    writeFileSync(join(dir, 'stand.sh'), stand);
    for (let number = 1; number <= 30; number += 1) {
        writeFileSync(join(dir, `page${String(number)}.html`), pageHtml(pages(number)));
    }
    const result = spawnSync(BUSYBOX_PATH, ['sh', toShellPath(join(dir, 'stand.sh')), 'a'], { env: busyboxEnv([tools], env), encoding: 'utf-8' });
    const fetched = existsSync(log) ? readFileSync(log, 'utf-8').split('\n').filter(Boolean) : [];
    return { stdout: result.stdout, stderr: result.stderr, status: result.status, fetched };
}

const ADDRESS = 'https://miruro.example/search';

function lines(...entries: Array<{ id: string; anilist: string; mal: string; title: string }>): string {
    return entries
        .map((entry) => {
            return `${entry.anilist}:${entry.id}:${entry.mal}\t${entry.title}\n`;
        })
        .join('');
}

describe.skipIf(!existsSync(BUSYBOX_PATH))('the search of the patched script, run against pages of the source', () => {
    const original = ORIGINAL_SEARCH;
    const patched = PATCHED_SEARCH;
    const a1 = entryOf('A One', 1);
    const a2 = entryOf('A Two', 2);
    const b1 = entryOf('B One', 3);
    const b2 = entryOf('B Two', 4);
    const c1 = entryOf('C One', 5);
    it('keeps the whole title when it has quotes or slashes in it', () => {
        const quoted = ['\\"Deji\\" Meets Girl', 'A \\\\ B', 'Plain'].map(entryOf);
        const run = runSearch(patched, () => {
            return { titles: quoted, nextCursor: null };
        });
        expect(run.stdout).toBe('100:m0:200\t"Deji" Meets Girl\n101:m1:201\tA \\ B\n102:m2:202\tPlain\n');
    });

    const three = (page: number): Page => {
        if (page === 1) {
            return { titles: [a1, a2], nextCursor: 'cur_2' };
        }
        if (page === 2) {
            return { titles: [b1, b2], nextCursor: 'cur_3' };
        }
        return page === 3 ? { titles: [c1], nextCursor: null } : { titles: [], nextCursor: null };
    };

    it('reads the first page only, as before, when it is not asked for more', () => {
        const run = runSearch(patched, three);
        expect(run.status).toBe(0);
        expect(run.stdout).toBe(lines(a1, a2));
        expect(run.stderr).toBe('');
        expect(run.fetched).toEqual([ADDRESS]);
    });

    it('gives what the original search gives when it is not asked for more, byte for byte', () => {
        const before = runSearch(original, three);
        const after = runSearch(patched, three);
        expect(after.stdout).toBe(before.stdout);
        expect(after.stderr).toBe(before.stderr);
        expect(after.status).toBe(before.status);
        expect(after.fetched).toEqual(before.fetched);
    });

    it('adds the other title of an anime only to the lists the app asks for', () => {
        const twoTitles = (): Page => {
            return { titles: [{ ...a1, title: 'Romaji",english:"The \\"English\\" One",native:"' }, a2], nextCursor: null };
        };
        expect(runSearch(patched, twoTitles, { PULLWAVE_SEARCH_MIN: '1' }).stdout).toBe('101:m1:201\tThe "English" One\tRomaji\n102:m2:202\tA Two\n');
        expect(runSearch(patched, twoTitles).stdout).toBe('101:m1:201\tThe "English" One\n102:m2:202\tA Two\n');
    });

    it('stops at the first page when it already has the results asked for, and says there are more', () => {
        const run = runSearch(patched, three, { PULLWAVE_SEARCH_MIN: '2' });
        expect(run.status).toBe(0);
        expect(run.stdout).toBe(lines(a1, a2));
        expect(run.stderr).toBe('PULLWAVE_SEARCH_MORE\n');
        expect(run.fetched).toEqual([ADDRESS]);
    });

    it('goes on to the next pages by cursor until it has the results asked for, as one list in order', () => {
        const run = runSearch(patched, three, { PULLWAVE_SEARCH_MIN: '3' });
        expect(run.status).toBe(0);
        expect(run.stdout).toBe(lines(a1, a2, b1, b2));
        expect(run.stderr).toBe('PULLWAVE_SEARCH_MORE\n');
        expect(run.fetched).toEqual([ADDRESS, `${ADDRESS}?cursor=cur_2`]);
    });

    it('does not say there are more when the last page it read has no cursor', () => {
        const run = runSearch(patched, three, { PULLWAVE_SEARCH_MIN: '5' });
        expect(run.status).toBe(0);
        expect(run.stdout).toBe(lines(a1, a2, b1, b2, c1));
        expect(run.stderr).toBe('');
        expect(run.fetched).toEqual([ADDRESS, `${ADDRESS}?cursor=cur_2`, `${ADDRESS}?cursor=cur_3`]);
    });

    it('stops when hasMore is false even if a nextCursor string is present', () => {
        const run = runSearch(
            patched,
            () => {
                return { titles: [a1], nextCursor: 'cur_2', hasMore: false };
            },
            { PULLWAVE_SEARCH_MIN: '5' }
        );
        expect(run.stdout).toBe(lines(a1));
        expect(run.stderr).toBe('');
        expect(run.fetched).toEqual([ADDRESS]);
    });

    it('stops at a page without results even if a cursor is still given', () => {
        const run = runSearch(
            patched,
            (page) => {
                return page === 1 ? { titles: [a1], nextCursor: 'cur_2' } : { titles: [], nextCursor: 'cur_3' };
            },
            { PULLWAVE_SEARCH_MIN: '10' }
        );
        expect(run.stdout).toBe(lines(a1));
        expect(run.stderr).toBe('');
        expect(run.fetched).toEqual([ADDRESS, `${ADDRESS}?cursor=cur_2`]);
    });

    it('prints nothing for a search without results, so the script says there were none', () => {
        const run = runSearch(
            patched,
            () => {
                return { titles: [], nextCursor: null };
            },
            { PULLWAVE_SEARCH_MIN: '1' }
        );
        expect(run.stdout).toBe('');
        expect(run.stderr).toBe('');
        expect(run.status).toBe(0);
        expect(run.fetched).toEqual([ADDRESS]);
    });

    it('never reads more pages than the limit, however many results are asked for and however many pages the source has', () => {
        const run = runSearch(
            patched,
            (page) => {
                return { titles: [entryOf(`Page${String(page)} Result`, page)], nextCursor: `cur_${String(page + 1)}` };
            },
            { PULLWAVE_SEARCH_MIN: '1000' }
        );
        expect(run.status).toBe(0);
        expect(run.fetched).toHaveLength(MAX_SEARCH_PAGES);
        expect(run.fetched[MAX_SEARCH_PAGES - 1]).toBe(`${ADDRESS}?cursor=cur_${String(MAX_SEARCH_PAGES)}`);
        expect(run.stdout.split('\n').filter(Boolean)).toHaveLength(MAX_SEARCH_PAGES);
        expect(run.stderr).toBe('PULLWAVE_SEARCH_MORE\n');
    });

    it('ends with the message of ani-cli when the source blocks it, on the first page or on a later one', () => {
        const first = runSearch(
            patched,
            () => {
                return { titles: [], nextCursor: null, cloudflare: true };
            },
            { PULLWAVE_SEARCH_MIN: '3' }
        );
        expect(first.status).toBe(1);
        expect(first.stdout).toBe('');
        expect(first.stderr).toBe('Blocked by cloudflare.\n');

        const later = runSearch(
            patched,
            (page) => {
                return page === 1 ? { titles: [a1], nextCursor: 'cur_2' } : { titles: [], nextCursor: null, cloudflare: true };
            },
            { PULLWAVE_SEARCH_MIN: '3' }
        );
        expect(later.status).toBe(1);
        expect(later.stderr).toBe('Blocked by cloudflare.\n');
    });

    it('ignores hasMore or nextCursor appearing before entityItems', () => {
        const dir = makeTempDir();
        const tools = prepareBusyboxTools(join(dir, 'tools'));
        writeFileSync(join(dir, 'search.sh'), `${patched}\n`);
        const body =
            '<script>other:{nextCursor:"wrong",hasMore:true},items:[{id:"m1",external_ids:{mal:["201"],anilist:["101"]},title:{romaji:"A One",english:"A One"},format:"TV"}],entityItems:[],nextCursor:null,hasMore:false,limit:24</script>';
        const check = spawnSync(BUSYBOX_PATH, ['sh', '-c', `. '${toShellPath(join(dir, 'search.sh'))}'\n_se_page='${body}'\nmiruro_search_next_cursor`], { env: busyboxEnv([tools]), encoding: 'utf-8' });
        expect(check.status).toBe(0);
        expect(check.stdout).toBe('');
    });

    describe.skipIf(!existsSync(BUNDLED))('in the script that comes with the app', () => {
        it('has the same search function, patched, that these tests run', () => {
            const script = patchSearchPages(readFileSync(BUNDLED, 'utf-8')) as string;
            expect(script).toContain(PATCHED_SEARCH);
            expect(script.indexOf('miruro_search() {')).toBe(script.lastIndexOf('miruro_search() {'));
        });

        it('is a script the shell accepts after the change', () => {
            const dir = makeTempDir();
            const file = join(dir, 'ani-cli');
            writeFileSync(file, patchSearchPages(readFileSync(BUNDLED, 'utf-8')) as string);
            const checked = spawnSync(BUSYBOX_PATH, ['sh', '-n', toShellPath(file)], { env: busyboxEnv([]), encoding: 'utf-8' });
            expect(checked.stderr).toBe('');
            expect(checked.status).toBe(0);
        });
    });
});
