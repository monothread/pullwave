import { expect, test, _electron as electron, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import './display';
import { leaveHome } from './startScreen';
import { expectNoticesAtBottomRight, expectNoticesHidden, showNotice } from './notices';
import { expectNoSiblingInRing, expectSiblingAfterFolder, makeFolderOnAnotherDisk } from './diskChart';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readZipEntries } from '../helpers/zipEntries';

const ROOT = resolve(__dirname, '../..');
const ELECTRON_PATH = createRequire(__filename)('electron') as unknown as string;

const STORE_URL = 'https://store.example/index.min.json';
const EXTENSION_PKG = 'eu.kanade.tachiyomi.extension.en.fakedex';
const SOURCE_ID = '4242';
const OTHER_SOURCE_ID = '5252';
const ENDLESS_PAGES = 40;
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const COVER = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

interface RecordedRequest {
    method: string;
    path: string;
    contentType: string | undefined;
    query: string | null;
    variables: Record<string, unknown> | null;
}

class FakeSuwayomi {
    readonly requests: RecordedRequest[] = [];
    stores: Array<{ name: string; indexUrl: string }> = [];
    installed = false;
    failingChapters = new Set<number>();
    imageDelayMs = 0;
    pagesArePicture = false;
    pageWidth: number | null = null;
    pageHeight: number | null = null;
    heldPages = new Set<string>();
    private pageReleases: Array<() => void> = [];
    pageTotal = 3;
    failTimes = new Map<string, number>();
    adult = false;
    hasUpdate = false;
    updateAfterRefresh = false;
    otherSource = false;
    otherSourceFirst = false;
    otherChapters = [1, 2, 3];
    otherDetailsTitle = 'One Piece';
    detailsTitle = 'One Piece';
    keptChapters: Array<{ id: number; name: string; chapterNumber: number; uploadDate: string; scanlator: null; sourceOrder: number }> = [];
    laterChapters: number[] = [];
    mangaStatus = 'ONGOING';
    supportsLatest = true;
    genresById = new Map<number, string[]>();
    unlistedChapters = new Set<number>();
    extensionLib = '1.4';
    failDetails = false;
    readonly listedDescriptions = new Map<number, string>();
    openedChapterPages: number[] = [];
    pagedList = false;
    endlessList = false;
    private server: Server | null = null;

    get url(): string {
        return `http://127.0.0.1:${(this.server!.address() as AddressInfo).port}`;
    }

    async start(): Promise<void> {
        this.server = createServer((request, response) => {
            void this.handle(request, response);
        });
        await new Promise<void>((resolveStart) => {
            this.server!.listen(0, '127.0.0.1', resolveStart);
        });
    }

    async stop(): Promise<void> {
        this.releasePages();
        await new Promise<void>((resolveStop) => {
            this.server?.close(() => {
                resolveStop();
            });
            this.server?.closeAllConnections();
        });
    }

    releasePages(): void {
        this.heldPages.clear();
        const pending = this.pageReleases;
        this.pageReleases = [];
        pending.forEach((release) => {
            release();
        });
    }

    graphqlRequests(contains: string): RecordedRequest[] {
        return this.requests.filter((item) => {
            return item.query?.includes(contains) === true;
        });
    }

    private extension(): Record<string, unknown> {
        return {
            pkgName: EXTENSION_PKG,
            name: 'Tachiyomi: Fake Dex',
            lang: 'en',
            versionName: '1.0.0',
            isInstalled: this.installed,
            hasUpdate: this.hasUpdate,
            isObsolete: false,
            iconUrl: null,
            contentWarning: this.adult ? 'NSFW' : 'SAFE',
            storeIndexUrl: STORE_URL,
            extensionLib: this.extensionLib
        };
    }

    private manga(id: number, title: string): Record<string, unknown> {
        return { id, sourceId: id >= 70 && id < 80 ? OTHER_SOURCE_ID : SOURCE_ID, title, thumbnailUrl: `/api/v1/manga/${id}/thumbnail`, description: this.listedDescriptions.get(id) ?? null, chapters: { nodes: [] } };
    }

    private answer(query: string, variables: Record<string, unknown>): unknown {
        if (this.failDetails && query.includes('fetchMangaAndChapters')) {
            throw new Error('Cloudflare protection is on');
        }
        if (query.includes('aboutServer')) {
            return { aboutServer: { version: 'v9.9.9-fake' } };
        }
        if (query.includes('addExtensionStore')) {
            const store = { name: 'Fake Store', indexUrl: String(variables['indexUrl']) };
            this.stores.push(store);
            return { addExtensionStore: { extensionStore: store } };
        }
        if (query.includes('removeExtensionStore')) {
            this.stores = this.stores.filter((store) => {
                return store.indexUrl !== variables['indexUrl'];
            });
            return { removeExtensionStore: { extensionStore: null } };
        }
        if (query.includes('extensionStores')) {
            return { extensionStores: { nodes: this.stores } };
        }
        if (query.includes('fetchExtensions')) {
            if (this.updateAfterRefresh) {
                this.hasUpdate = true;
            }
            return { fetchExtensions: { extensions: this.stores.length > 0 ? [this.extension()] : [] } };
        }
        if (query.includes('updateExtensions')) {
            this.hasUpdate = false;
            return { updateExtensions: { extensions: [this.extension()] } };
        }
        if (query.includes('updateExtension')) {
            this.installed = (variables['patch'] as Record<string, boolean>)['install'] === true || ((variables['patch'] as Record<string, boolean>)['uninstall'] !== true && this.installed);
            return { updateExtension: { extension: this.extension() } };
        }
        if (query.trim().startsWith('{ extensions')) {
            return { extensions: { nodes: this.stores.length > 0 ? [this.extension()] : [] } };
        }
        if (query.trim().startsWith('{ sources')) {
            const local = { id: '0', name: 'Local source', displayName: 'Local source', lang: 'localsourcelang', iconUrl: '', supportsLatest: false, contentWarning: 'SAFE', extension: { pkgName: 'local' } };
            const site = { id: SOURCE_ID, name: 'Fake Dex', displayName: 'Fake Dex', lang: 'en', iconUrl: '/icon', supportsLatest: this.supportsLatest, contentWarning: this.adult ? 'NSFW' : 'SAFE', extension: { pkgName: EXTENSION_PKG, storeIndexUrl: STORE_URL } };
            const other = { ...site, id: OTHER_SOURCE_ID, name: 'Other Dex', displayName: 'Other Dex' };
            return { sources: { nodes: this.installed ? (this.otherSource && this.otherSourceFirst ? [local, other, site] : [local, site, ...(this.otherSource ? [other] : [])]) : [local] } };
        }
        if (query.includes('{ filters {')) {
            return {
                source: {
                    filters: [
                        { __typename: 'CheckBoxFilter', name: 'Has chapters', checkValue: false },
                        { __typename: 'TriStateFilter', name: 'Action', triValue: 'IGNORE' },
                        { __typename: 'SortFilter', name: 'Sort', sortOptions: ['Name', 'Date'], sortValue: { index: 0, ascending: true } },
                        { __typename: 'GroupFilter', name: 'Genre', filters: [{ __typename: 'TriStateFilter', name: 'Drama', triValue: 'IGNORE' }] }
                    ]
                }
            };
        }
        if (query.includes('fetchSourceManga') && this.endlessList && variables['source'] !== OTHER_SOURCE_ID) {
            const page = Number(variables['page']);
            return {
                fetchSourceManga: {
                    hasNextPage: page < ENDLESS_PAGES,
                    mangas: Array.from({ length: 30 }, (_unused, index) => {
                        const id = 1000 + (page - 1) * 30 + index;
                        return this.manga(id, id % 7 === 0 ? `Endless ${String(id)} with a title so long that it takes three lines of the card to be read whole` : `Endless ${String(id)}`);
                    })
                }
            };
        }
        if (query.includes('fetchSourceManga') && this.pagedList && variables['source'] !== OTHER_SOURCE_ID) {
            const second = Number(variables['page']) === 2;
            const ids = second ? [112, 113, 114] : Array.from({ length: 12 }, (_unused, index) => {return 100 + index});
            return {
                fetchSourceManga: {
                    hasNextPage: !second,
                    mangas: ids.map((id) => {
                        return this.manga(id, `Title ${id}`);
                    })
                }
            };
        }
        if (query.includes('fetchSourceManga')) {
            const all = variables['source'] === OTHER_SOURCE_ID ? [this.manga(70, 'One Piece')] : [this.manga(7, 'One Piece'), this.manga(8, 'Bleach')];
            const text = String(variables['query'] ?? '').toLowerCase();
            const mangas = variables['type'] === 'SEARCH' ? all.filter((item) => {return String(item['title']).toLowerCase().includes(text)}) : all;
            return { fetchSourceManga: { hasNextPage: false, mangas } };
        }
        if (query.includes('chapters(filter')) {
            const wanted = new Set(variables['ids'] as number[]);
            return {
                chapters: {
                    nodes: this.keptChapters.filter((chapter) => {
                        return wanted.has(chapter.id);
                    })
                }
            };
        }
        if (query.includes('fetchMangaAndChapters')) {
            const id = Number(variables['id']);
            if (id === 70) {
                return {
                    fetchMangaAndChapters: {
                        manga: { ...this.manga(70, this.otherDetailsTitle), realUrl: 'https://other.example/manga/70', author: 'Oda', artist: null, description: 'Pirates', genre: ['Action'], status: 'ONGOING' },
                        chapters: this.otherChapters.map((number) => {
                            return { id: 700 + number, name: `Ch. ${number}`, chapterNumber: number, uploadDate: '1700000000000', scanlator: null, sourceOrder: number };
                        })
                    }
                };
            }
            return {
                fetchMangaAndChapters: {
                    manga: { ...this.manga(id, id === 7 ? this.detailsTitle : 'Bleach'), realUrl: `https://dex.example/manga/${id}`, author: 'Oda', artist: null, description: 'Pirates', genre: this.genresById.get(id) ?? ['Action'], status: this.mangaStatus,
                        chapters: {
                            nodes: this.openedChapterPages.map((pageCount) => {
                                return { pageCount };
                            })
                        } },
                    chapters: [
                        { id: 101, name: 'Romance Dawn', chapterNumber: 1, uploadDate: '1700000000000', scanlator: 'Group A', sourceOrder: 1 },
                        { id: 102, name: 'The Great Race', chapterNumber: 2, uploadDate: '1700100000000', scanlator: null, sourceOrder: 2 },
                        ...this.laterChapters.map((chapterId, index) => {
                            return { id: chapterId, name: `Chapter ${index + 3}`, chapterNumber: index + 3, uploadDate: String(Date.now()), scanlator: null, sourceOrder: index + 3 };
                        })
                    ].filter((chapter) => {
                        return !this.unlistedChapters.has(chapter.id);
                    })
                }
            };
        }
        if (query.includes('fetchChapterPages')) {
            const chapterId = Number(variables['chapterId']);
            if (this.failingChapters.has(chapterId)) {
                throw new Error('The source could not give the pages');
            }
            return { fetchChapterPages: { pages: Array.from({ length: this.pageTotal }, (_unused, page) => {return `/api/v1/chapter/${chapterId}/page/${page}`}) } };
        }
        throw new Error(`Unexpected query: ${query.slice(0, 60)}`);
    }

    private async handle(request: IncomingMessage, response: import('node:http').ServerResponse): Promise<void> {
        const chunks: Buffer[] = [];
        for await (const chunk of request) {
            chunks.push(chunk as Buffer);
        }
        const path = request.url ?? '';
        const contentType = request.headers['content-type'];
        if (request.method === 'POST' && path === '/api/graphql') {
            const body = JSON.parse(Buffer.concat(chunks).toString('utf-8')) as { query: string; variables: Record<string, unknown> };
            this.requests.push({ method: 'POST', path, contentType, query: body.query, variables: body.variables });
            let payload: unknown;
            try {
                payload = { data: this.answer(body.query, body.variables) };
            } catch (error) {
                payload = { errors: [{ message: (error as Error).message }] };
            }
            response.writeHead(200, { 'Content-Type': 'application/json' });
            response.end(JSON.stringify(payload));
            return;
        }
        this.requests.push({ method: request.method ?? 'GET', path, contentType, query: null, variables: null });
        if (this.imageDelayMs > 0) {
            await new Promise((resolveWait) => {
                setTimeout(resolveWait, this.imageDelayMs);
            });
        }
        if (this.heldPages.has(path)) {
            await new Promise<void>((resolveHold) => {
                this.pageReleases.push(resolveHold);
            });
        }
        const failures = this.failTimes.get(path) ?? 0;
        if (failures > 0) {
            this.failTimes.set(path, failures - 1);
            response.writeHead(500);
            response.end();
            return;
        }
        const isCover = path.endsWith('/thumbnail') || path.endsWith('/icon');
        if (!isCover && this.pagesArePicture && this.pageWidth !== null) {
            response.writeHead(200, { 'Content-Type': 'image/svg+xml' });
            response.end(`<svg xmlns="http://www.w3.org/2000/svg" width="${String(this.pageWidth)}" height="${String(this.pageHeight ?? 300)}"><rect width="100%" height="100%" fill="#888"/></svg>`);
            return;
        }
        const picture = isCover || this.pagesArePicture;
        response.writeHead(200, { 'Content-Type': picture ? 'image/png' : 'image/jpeg' });
        response.end(picture ? COVER : JPEG);
    }
}

interface Session {
    app: ElectronApplication;
    page: Page;
    userData: string;
}

interface WebtoonColumnLayout {
    roomWidth: number;
    columnWidth: number;
    columnInnerWidth: number;
    leftGap: number;
    rightGap: number;
    pageWidths: number[];
}

interface ReadingSpot {
    page: number;
    share: number;
}

interface FullscreenReaderLayout {
    areaWidth: number;
    areaClientWidth: number;
    areaPaddingLeft: number;
    areaPaddingRight: number;
    columnLeft: number;
    columnWidth: number;
    columnBorderLeft: number;
    columnBorderRight: number;
    columnPaddingLeft: number;
    columnPaddingRight: number;
    pageWidths: number[];
    barLeft: number;
    barWidth: number;
    barPaddingLeft: number;
    barPaddingRight: number;
}

let workDir: string;
let fake: FakeSuwayomi;
let session: Session;

function mangaFolder(): string {
    return join(workDir, 'manga');
}

async function launch(settings: Record<string, unknown> = {}, env: Record<string, string> = {}): Promise<Session> {
    const userData = join(workDir, 'userData');
    mkdirSync(userData, { recursive: true });
    writeFileSync(
        join(userData, 'settings.json'),
        JSON.stringify({ language: 'en', checkUpdatesOnStart: false, downloadDir: join(workDir, 'downloads'), mangaDirectory: mangaFolder(), ...settings })
    );
    const app = await electron.launch({
        executablePath: ELECTRON_PATH,
        args: [ROOT, '--no-sandbox', `--user-data-dir=${userData}`],
        env: { ...process.env, PULLWAVE_NO_TOOLS: '1', PULLWAVE_MANGA_URL: fake.url, PULLWAVE_COVER_FALLBACK_URL: 'http://127.0.0.1:9', ...env }
    });
    const page = await app.firstWindow();
    await page.waitForSelector('.logo');
    await expect(page.getByText('// BOOTING SYSTEMS…')).toBeHidden({ timeout: 60000 });
    await leaveHome(page);
    return { app, page, userData };
}

async function makeTheWindowTall(page: Page): Promise<void> {
    await page.setViewportSize({ width: 1080, height: 1850 });
}

async function openManga(page: Page): Promise<void> {
    await page.getByRole('button', { name: 'MANGA', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Manga' })).toBeVisible();
}

async function downloadSeason(page: Page, title = 'One Piece'): Promise<void> {
    await page.getByRole('button', { name: `DOWNLOAD SEASON: ${title}` }).click();
}

async function goTo(page: Page, view: 'BROWSE' | 'UPDATES' | 'LIBRARY' | 'HISTORY' | 'EXTENSIONS' | 'SETTINGS'): Promise<void> {
    await page.getByRole('navigation', { name: 'Manga' }).getByRole('button', { name: view, exact: true }).click();
}

async function addStore(page: Page): Promise<void> {
    await goTo(page, 'SETTINGS');
    await page.getByLabel('Address of a store (index.min.json)').fill(STORE_URL);
    await page.getByRole('button', { name: 'ADD', exact: true }).click();
    await expect(page.getByText('Fake Store')).toBeVisible();
}

async function installExtension(page: Page): Promise<void> {
    await addStore(page);
    await goTo(page, 'EXTENSIONS');
    await expect(page.getByText('No extension is installed. Turn off "Installed only" to see the ones you can install.')).toBeVisible();
    await page.getByRole('switch', { name: 'Installed only' }).uncheck();
    await page.getByRole('button', { name: 'INSTALL: Tachiyomi: Fake Dex' }).click();
    await expect(page.getByText('INSTALLED', { exact: true })).toBeVisible();
}

async function openSource(page: Page): Promise<void> {
    await goTo(page, 'BROWSE');
    const popular = page.getByRole('button', { name: 'POPULAR: Fake Dex', exact: true });
    if (await popular.isVisible()) {
        await popular.click();
    }
}

async function backToSources(page: Page): Promise<void> {
    const back = page.getByRole('button', { name: '← SOURCES' });
    if (await back.isVisible()) {
        await back.click();
    }
}

async function openOnePiece(page: Page): Promise<void> {
    await openSource(page);
    await page.getByRole('button', { name: 'Open: One Piece' }).click();
    await expect(page.getByRole('button', { name: 'READ: Romance Dawn', exact: true })).toBeVisible();
}

async function openOnePieceInLibrary(page: Page): Promise<void> {
    await openOnePiece(page);
    await page.getByRole('button', { name: 'ADD TO LIBRARY' }).click();
    await goTo(page, 'LIBRARY');
    await page.getByTestId('manga-entry').getByRole('button', { name: 'Open: One Piece' }).click();
    await expect(page.getByRole('button', { name: 'READ: Romance Dawn', exact: true })).toBeVisible();
}

async function openOrganize(page: Page): Promise<void> {
    const gear = page.getByRole('button', { name: 'Groups, series and source' });
    if ((await gear.getAttribute('aria-expanded')) !== 'true') {
        await gear.click();
    }
}

async function answerConfirm(page: Page, title: string | RegExp, answer: string): Promise<void> {
    await page.getByRole('dialog', { name: title }).getByRole('button', { name: answer, exact: true }).click();
}

async function waitForDownloaded(page: Page): Promise<void> {
    await expect(page.locator('.toast').filter({ hasText: 'Download complete: ' }).first()).toBeVisible({ timeout: 20000 });
    await expect(page.getByRole('button', { name: 'DOWNLOADS (0)' })).toBeVisible({ timeout: 20000 });
}

test.beforeEach(async () => {
    workDir = mkdtempSync(join(tmpdir(), 'pullwave-manga-e2e-'));
    fake = new FakeSuwayomi();
    await fake.start();
});

test.afterEach(async () => {
    await session?.app.close();
    await fake.stop();
    rmSync(workDir, { recursive: true, force: true });
});

test.describe('manga section', () => {
    test('has a MANGA tab that opens on the browse with no source yet', async () => {
        session = await launch();
        await openManga(session.page);
        await expect(session.page.getByRole('button', { name: 'MANGA', exact: true })).toHaveAttribute('aria-current', 'page');
        await expect(session.page.getByRole('navigation', { name: 'Manga' }).getByRole('button', { name: 'BROWSE', exact: true })).toHaveAttribute('aria-current', 'page');
        await expect(session.page.getByText('No source yet. Add a store and install an extension in EXTENSIONS.')).toBeVisible();
        await expect(session.page.getByText('PREPARING THE MANGA SERVER')).toHaveCount(0);
    });

    test('lists only the installed extensions at first and remembers the choices after the app is closed', async () => {
        session = await launch();
        await openManga(session.page);
        await addStore(session.page);
        await goTo(session.page, 'EXTENSIONS');
        const installedOnly = session.page.getByRole('switch', { name: 'Installed only' });
        await expect(installedOnly).toBeChecked();
        await expect(installedOnly).toHaveAttribute('type', 'checkbox');
        await installedOnly.uncheck();
        await session.app.close();
        session = await launch();
        await openManga(session.page);
        await goTo(session.page, 'EXTENSIONS');
        await expect(session.page.getByRole('switch', { name: 'Installed only' })).not.toBeChecked();
        await expect(session.page.getByTestId('manga-extension')).toContainText('Tachiyomi: Fake Dex');
    });

    test('keeps the switch "Installed only" level with the fields beside it', async () => {
        session = await launch();
        await openManga(session.page);
        await addStore(session.page);
        await goTo(session.page, 'EXTENSIONS');
        const centre = async (locator: Locator): Promise<number> => {
            const box = (await locator.boundingBox())!;
            return box.y + box.height / 2;
        };
        const row = session.page.locator('.manga__extensions .field-row').first();
        const filter = await centre(row.getByLabel('Filter extensions', { exact: true }));
        const switchCentre = await centre(row.getByRole('switch', { name: 'Installed only' }));
        expect(Math.abs(switchCentre - filter)).toBeLessThanOrEqual(1.5);
        await expect(row.getByLabel('Language', { exact: true })).toHaveCount(0);
        const refresh = await centre(row.getByRole('button').first());
        expect(Math.abs(switchCentre - refresh)).toBeLessThanOrEqual(1.5);
    });

    test('hides the extensions and the sources for adults until the setting is turned on', async () => {
        fake.adult = true;
        session = await launch();
        await openManga(session.page);
        await addStore(session.page);
        await goTo(session.page, 'EXTENSIONS');
        await session.page.getByRole('switch', { name: 'Installed only' }).uncheck();
        await expect(session.page.getByText('No extension found.')).toBeVisible();
        await expect(session.page.getByTestId('not-found').filter({ hasText: 'No extension found.' })).toHaveClass('not-found not-found--screen');
        await expect(session.page.getByTestId('manga-extension')).toHaveCount(0);
        await session.page.getByRole('navigation', { name: 'Manga' }).getByRole('button', { name: 'SETTINGS', exact: true }).click();
        const adult = session.page.getByRole('switch', { name: 'Show adult (+18) sources' });
        await expect(adult).not.toBeChecked();
        await adult.check();
        await expect.poll(() => {
            return JSON.parse(readFileSync(join(session!.userData, 'settings.json'), 'utf8')) as { mangaShowAdult?: boolean };
        }).toMatchObject({ mangaShowAdult: true });
        await goTo(session.page, 'EXTENSIONS');
        await expect(session.page.getByTestId('manga-extension')).toContainText('Tachiyomi: Fake Dex');
        await expect(session.page.getByTestId('manga-extension')).toContainText('18+');
        await session.page.getByRole('button', { name: 'INSTALL: Tachiyomi: Fake Dex' }).click();
        await expect(session.page.getByText('INSTALLED', { exact: true })).toBeVisible();
        await goTo(session.page, 'BROWSE');
        await expect(session.page.getByTestId('manga-source')).toContainText('Fake Dex');
        await session.page.getByRole('navigation', { name: 'Manga' }).getByRole('button', { name: 'SETTINGS', exact: true }).click();
        await session.page.getByRole('switch', { name: 'Show adult (+18) sources' }).uncheck();
        await goTo(session.page, 'BROWSE');
        await expect(session.page.getByTestId('manga-source')).toHaveCount(0);
    });

    test('keeps the stores in the settings, and sends the address of a store to the server', async () => {
        session = await launch();
        await openManga(session.page);
        await goTo(session.page, 'EXTENSIONS');
        await expect(session.page.getByText('No store yet. Add one in the manga SETTINGS to see its extensions.')).toBeVisible();
        await expect(session.page.getByLabel('Address of a store (index.min.json)')).toHaveCount(0);
        await session.page.getByRole('button', { name: 'OPEN SETTINGS' }).click();
        await expect(session.page.getByText('Extension stores')).toBeVisible();
        await session.page.getByLabel('Address of a store (index.min.json)').fill(STORE_URL);
        await session.page.getByRole('button', { name: 'ADD', exact: true }).click();
        await expect(session.page.getByTestId('manga-store')).toContainText('Fake Store');
        await expect(session.page.getByTestId('manga-store')).toContainText(STORE_URL);
        expect(fake.graphqlRequests('addExtensionStore')[0]?.variables).toEqual({ indexUrl: STORE_URL });
        await session.page.getByRole('button', { name: 'REMOVE: Fake Store' }).click();
        const ask = session.page.getByRole('dialog', { name: 'Remove the store "Fake Store"?' });
        await expect(ask).toBeVisible();
        await expect(ask).toContainText('The store leaves the list and its extensions are not offered any more.');
        await ask.getByRole('button', { name: 'KEEP' }).click();
        await expect(ask).toBeHidden();
        await expect(session.page.getByTestId('manga-store')).toHaveCount(1);
        expect(fake.graphqlRequests('removeExtensionStore')).toHaveLength(0);
        await session.page.getByRole('button', { name: 'REMOVE: Fake Store' }).click();
        await ask.getByRole('button', { name: 'REMOVE', exact: true }).click();
        await expect(session.page.getByTestId('manga-store')).toHaveCount(0);
        expect(fake.graphqlRequests('removeExtensionStore')[0]?.variables).toEqual({ indexUrl: STORE_URL });
    });

    test('keeps the long address of a store inside its line of the settings, at any width of the window', async () => {
        const longUrl = 'https://raw.githubusercontent.com/keiyoushi/extensions/repo/index.min.json?a-very-long-query-that-has-no-place-to-break-at-all';
        fake.stores = [{ name: 'Fake Store', indexUrl: longUrl }];
        session = await launch();
        await openManga(session.page);
        await session.page.getByRole('navigation', { name: 'Manga' }).getByRole('button', { name: 'SETTINGS', exact: true }).click();
        const store = session.page.getByTestId('manga-store');
        await expect(store).toContainText(longUrl);
        for (const width of [480, 1366]) {
            await session.page.setViewportSize({ width, height: 900 });
            const fit = await store.evaluate((item) => {
                const meta = item.querySelector('.history__meta') as HTMLElement;
                const box = item.getBoundingClientRect();
                return {
                    itemOverflows: item.scrollWidth > item.clientWidth,
                    metaInside: meta.getBoundingClientRect().right <= box.right + 0.5,
                    pageOverflows: document.documentElement.scrollWidth > window.innerWidth
                };
            });
            expect(fit, String(width)).toEqual({ itemOverflows: false, metaInside: true, pageOverflows: false });
        }
    });

    test('says in the settings how the server is doing, and offers no update when the app runs no helper', async () => {
        session = await launch();
        await openManga(session.page);
        await goTo(session.page, 'SETTINGS');
        const status = session.page.getByRole('group', { name: 'Status of the programs' });
        const server = status.getByTestId('manga-health-server');
        await expect(server).toContainText('Suwayomi-Server');
        await expect(server).toContainText('v9.9.9-fake');
        await expect(server).toContainText('HEALTHY');
        expect(fake.graphqlRequests('aboutServer').length).toBeGreaterThanOrEqual(1);
        expect(fake.graphqlRequests('aboutServer')[0]?.path).toBe('/api/graphql');
        await expect(status.getByTestId('manga-health-helper')).toContainText('FlareSolverr');
        await expect(status.getByTestId('manga-health-helper')).toContainText('Not in use: it is not installed, or you run your own.');
        const before = fake.graphqlRequests('aboutServer').length;
        await status.getByRole('button', { name: 'CHECK NOW' }).click();
        await expect(status.getByRole('button', { name: 'CHECK NOW' })).toBeEnabled();
        expect(fake.graphqlRequests('aboutServer').length).toBe(before + 1);
        await expect(session.page.getByRole('group', { name: 'Updates of the programs' })).toHaveCount(0);
        await expect(status.getByRole('button', { name: 'CHECK FOR UPDATES' })).toHaveCount(0);
        await expect(status).not.toContainText('Updating takes the latest release of FlareSolverr');
        await expect(server.getByRole('button')).toHaveCount(0);
        await expect(server).not.toContainText('Latest:');
        await expect(status.getByRole('button', { name: /^UPDATE TO|RESTART NOW|USE THE ONE OF THE APP/ })).toHaveCount(0);
    });

    test('restarts the programs from their status after asking, and shows how they are doing afterwards', async () => {
        session = await launch();
        await openManga(session.page);
        await goTo(session.page, 'SETTINGS');
        const status = session.page.getByRole('group', { name: 'Status of the programs' });
        await expect(status.getByTestId('manga-health-server')).toContainText('HEALTHY');
        const before = fake.graphqlRequests('aboutServer').length;

        await status.getByRole('button', { name: 'RESTART PROGRAMS' }).click();
        const ask = session.page.getByRole('dialog', { name: 'Restart Suwayomi-Server and FlareSolverr?' });
        await expect(ask.getByText('Both are stopped and started again. A chapter that is downloading fails and is tried again by itself (up to 3 times). Use it when the sources or the downloads hang.')).toBeVisible();
        await ask.getByRole('button', { name: 'BACK', exact: true }).click();
        await expect(ask).toBeHidden();
        expect(fake.graphqlRequests('aboutServer').length).toBe(before);

        await status.getByRole('button', { name: 'RESTART PROGRAMS' }).click();
        await ask.getByRole('button', { name: 'RESTART PROGRAMS', exact: true }).click();
        await expect(ask).toBeHidden();
        await expect(status.getByRole('button', { name: 'RESTART PROGRAMS' })).toBeEnabled();
        await expect(status.getByTestId('manga-health-server')).toContainText('v9.9.9-fake');
        await expect(status.getByTestId('manga-health-server')).toContainText('HEALTHY');
        expect(fake.graphqlRequests('aboutServer').length).toBe(before + 1);
    });

    test('lines up BROWSE with the field of the folder even with the hint under it, and keeps DOWNLOADS (N) off the line under the tabs', async () => {
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        await session.page.getByRole('button', { name: '← BACK' }).click();
        await goTo(session.page, 'SETTINGS');
        const hint = session.page.getByText('With mangas in the library, the folder only changes through MIGRATE FOLDER inside MANAGE DISKS & STORAGE, which moves the files too.');
        await expect(hint).toBeVisible();

        const field = (await session.page.getByLabel('Manga folder').boundingBox())!;
        const browse = (await session.page.getByRole('region', { name: 'Settings' }).getByRole('button', { name: 'BROWSE' }).boundingBox())!;
        const hintBox = (await hint.boundingBox())!;
        expect(Math.abs(browse.y - field.y)).toBeLessThanOrEqual(1);
        expect(Math.abs(browse.y + browse.height - (field.y + field.height))).toBeLessThanOrEqual(1);
        expect(hintBox.y).toBeGreaterThanOrEqual(field.y + field.height);

        const bar = (await session.page.locator('.anime__bar').boundingBox())!;
        const downloads = (await session.page.getByRole('button', { name: /^DOWNLOADS \(\d+\)$/ }).boundingBox())!;
        expect(downloads.y - bar.y).toBeGreaterThanOrEqual(3);
        expect(bar.y + bar.height - (downloads.y + downloads.height)).toBeGreaterThanOrEqual(3);
    });

    test('only adds to the library and reads one chapter on the page of the browse: no way to start reading or to mark as read', async () => {
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePiece(session.page);
        await expect(session.page.getByRole('button', { name: 'ADD TO LIBRARY' })).toBeVisible();
        await expect(session.page.getByRole('button', { name: 'READ: Romance Dawn', exact: true })).toBeVisible();
        await expect(session.page.getByRole('button', { name: 'START READING' })).toHaveCount(0);
        await expect(session.page.getByRole('button', { name: 'CONTINUE READING' })).toHaveCount(0);
        await expect(session.page.getByRole('button', { name: /^MARK ALL AS/ })).toHaveCount(0);
        await expect(session.page.getByRole('button', { name: /^Mark as/ })).toHaveCount(0);
    });

    test('explains what extensions are, updates all that have an update and marks the ones the server cannot run', async () => {
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await goTo(session.page, 'EXTENSIONS');
        const about = session.page.getByRole('region', { name: 'WHAT ARE EXTENSIONS?' });
        await expect(about).toContainText('you alone are responsible for installing them');
        await expect(about).toContainText('The authors of Pullwave take no responsibility');
        await expect(session.page.getByRole('button', { name: /UPDATE ALL/ })).toHaveCount(0);
        fake.hasUpdate = true;
        await session.page.getByRole('button', { name: 'REFRESH LIST' }).click();
        await session.page.getByRole('button', { name: 'UPDATE ALL (1)' }).click();
        await expect(session.page.getByRole('button', { name: /UPDATE ALL/ })).toHaveCount(0);
        const updates = fake.graphqlRequests('updateExtensions(');
        expect(updates).toHaveLength(1);
        expect(updates[0]?.variables).toEqual({ ids: [EXTENSION_PKG] });
        expect(updates[0]?.path).toBe('/api/graphql');
        fake.extensionLib = '1.2';
        await session.page.getByRole('button', { name: 'REFRESH LIST' }).click();
        await expect(session.page.getByText('INCOMPATIBLE')).toHaveAttribute('title', 'Made for version 1.2 of the extension library, which the server does not support.');
        await expect(session.page.getByRole('button', { name: 'UNINSTALL: Tachiyomi: Fake Dex' })).toBeVisible();
    });

    test('refreshes installed extensions on startup so updates are already ready to click', async () => {
        fake.stores = [{ name: 'Fake Store', indexUrl: STORE_URL }];
        fake.installed = true;
        fake.updateAfterRefresh = true;
        session = await launch();
        await expect.poll(() => {
            return fake.graphqlRequests('fetchExtensions').length;
        }).toBe(1);
        await openManga(session.page);
        await goTo(session.page, 'EXTENSIONS');
        await expect(session.page.getByRole('button', { name: 'UPDATE ALL (1)' })).toBeVisible();
        await expect(session.page.getByRole('button', { name: 'UPDATE: Tachiyomi: Fake Dex' })).toBeVisible();
        await session.page.getByRole('button', { name: 'UPDATE ALL (1)' }).click();
        await expect(session.page.getByRole('button', { name: /UPDATE ALL/ })).toHaveCount(0);
        const updates = fake.graphqlRequests('updateExtensions(');
        expect(updates).toHaveLength(1);
        expect(updates[0]?.variables).toEqual({ ids: [EXTENSION_PKG] });
    });

    test('says which store a source comes from', async () => {
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await goTo(session.page, 'BROWSE');
        await expect(session.page.getByTestId('manga-source')).toContainText('Store: Fake Store');
    });

    test('keeps one language for the whole manga section, in its settings, with a switch beside SEARCH to search every language', async () => {
        fake.otherSource = true;
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        const nav = session.page.getByRole('navigation', { name: 'Manga' });

        await goTo(session.page, 'SETTINGS');
        const language = session.page.getByLabel('Language of the sources');
        await expect(language).toHaveValue('');
        await expect(language.locator('option')).toHaveText(['Automatic (the language of the computer)', 'All languages', 'English']);
        await language.selectOption('en');
        await expect.poll(() => {
            return JSON.parse(readFileSync(join(session!.userData, 'settings.json'), 'utf8')) as { mangaLanguage?: string };
        }).toMatchObject({ mangaLanguage: 'en' });

        await goTo(session.page, 'BROWSE');
        await expect(session.page.getByLabel('Language', { exact: true })).toHaveCount(0);
        await expect(session.page.getByTestId('manga-source-group')).toHaveCount(1);
        await nav.getByRole('button', { name: 'SEARCH', exact: true }).click();
        await expect(session.page.getByLabel('Language', { exact: true })).toHaveCount(0);

        const everyLanguage = session.page.getByRole('switch', { name: 'Search every language' });
        await expect(everyLanguage).not.toBeChecked();
        const button = session.page.getByRole('button', { name: 'SEARCH', exact: true }).last();
        const buttonBox = (await button.boundingBox())!;
        const switchBox = (await everyLanguage.boundingBox())!;
        expect(switchBox.x).toBeGreaterThan(buttonBox.x + buttonBox.width - 1);
        await session.page.getByLabel('Manga name').fill('one piece');
        await button.click();
        await expect(session.page.getByText('"one piece": found in 2 of 2 sources')).toBeVisible();
        await everyLanguage.check();
        await button.click();
        await expect(session.page.getByText('"one piece": found in 2 of 2 sources')).toBeVisible();

        await goTo(session.page, 'EXTENSIONS');
        await expect(session.page.getByLabel('Language', { exact: true })).toHaveCount(0);
        await goTo(session.page, 'SETTINGS');
        await session.page.getByLabel('Language of the sources').selectOption('all-languages');
        await expect.poll(() => {
            return JSON.parse(readFileSync(join(session!.userData, 'settings.json'), 'utf8')) as { mangaLanguage?: string };
        }).toMatchObject({ mangaLanguage: 'all-languages' });
    });

    test('searches a manga in all the sources at once, says which ones have it, and keeps the results when the tab is left', async () => {
        fake.otherSource = true;
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await goTo(session.page, 'BROWSE');
        await session.page.getByRole('navigation', { name: 'Manga' }).getByRole('button', { name: 'SEARCH', exact: true }).click();
        await expect(session.page.getByRole('navigation', { name: 'Manga' }).getByRole('button', { name: 'SEARCH', exact: true })).toHaveAttribute('aria-current', 'page');
        await expect(session.page.getByRole('button', { name: 'SEARCH', exact: true }).last()).toBeDisabled();

        await session.page.getByLabel('Manga name').fill('bleach');
        await session.page.getByLabel('Manga name').press('Enter');
        await expect(session.page.getByText('"bleach": found in 1 of 2 sources')).toBeVisible();
        const groups = session.page.getByTestId('manga-search-source');
        await expect(groups).toHaveCount(2);
        await expect(groups.nth(0).locator('h3')).toHaveText('Fake Dex (EN) Found: 1');
        await expect(groups.nth(0).getByRole('button', { name: 'Open: Bleach' })).toBeVisible();
        await expect(groups.nth(1).locator('h3')).toHaveText('Other Dex (EN) Not found');
        await expect(groups.nth(1).getByRole('listitem')).toHaveCount(0);
        const searches = (): ReturnType<FakeSuwayomi['graphqlRequests']> => {
            return fake.graphqlRequests('fetchSourceManga').filter((item) => {return item.variables?.['type'] === 'SEARCH'});
        };
        expect(searches().map((item) => {return [item.variables?.['source'], item.variables?.['query']]})).toEqual([[SOURCE_ID, 'bleach'], [OTHER_SOURCE_ID, 'bleach']]);

        await session.page.getByLabel('Manga name').fill('one piece');
        await session.page.getByRole('button', { name: 'SEARCH', exact: true }).last().click();
        await expect(session.page.getByText('"one piece": found in 2 of 2 sources')).toBeVisible();
        await expect(groups.nth(0).locator('h3')).toHaveText('Fake Dex (EN) Found: 1');
        await expect(groups.nth(1).locator('h3')).toHaveText('Other Dex (EN) Found: 1');

        await goTo(session.page, 'LIBRARY');
        await session.page.getByRole('navigation', { name: 'Manga' }).getByRole('button', { name: 'SEARCH', exact: true }).click();
        await expect(session.page.getByLabel('Manga name')).toHaveValue('one piece');
        await expect(session.page.getByText('"one piece": found in 2 of 2 sources')).toBeVisible();

        await groups.nth(1).getByRole('button', { name: 'Open: One Piece' }).click();
        await expect(session.page.getByRole('button', { name: 'READ: Ch. 1', exact: true })).toBeVisible();
        await session.page.getByRole('button', { name: '← BACK' }).click();
        await expect(groups).toHaveCount(2);
        await expect(session.page.getByLabel('Manga name')).toHaveValue('one piece');
    });

    test('loads the next pages of the lists at the end of the scroll, also after the page of a manga was opened and closed, in the popular, the latest and the search', async () => {
        fake.pagedList = true;
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await goTo(session.page, 'BROWSE');
        for (const mode of ['POPULAR', 'LATEST']) {
            await goTo(session.page, 'BROWSE');
            await backToSources(session.page);
            await session.page.getByRole('button', { name: `${mode}: Fake Dex`, exact: true }).click();
            await expect(session.page.getByText('Results: 12')).toBeVisible();
            await session.page.getByRole('button', { name: 'Open: Title 100' }).click();
            await expect(session.page.getByRole('button', { name: '← BACK' })).toBeVisible();
            await session.page.getByRole('button', { name: '← BACK' }).click();
            await expect(session.page.getByText('Results: 12')).toBeVisible();
            await session.page.getByTestId('manga-end-of-list').scrollIntoViewIfNeeded();
            await expect(session.page.getByText('Results: 15')).toBeVisible();
            await expect(session.page.getByRole('button', { name: 'Open: Title 114' })).toBeVisible();
        }
        await goTo(session.page, 'BROWSE');
        await backToSources(session.page);
        await session.page.getByRole('button', { name: 'POPULAR: Fake Dex', exact: true }).click();
        await expect(session.page.getByText('Results: 12')).toBeVisible();
        await session.page.getByRole('button', { name: 'SEARCH', exact: true }).last().click();
        await session.page.getByLabel('Manga name').fill('Title');
        await session.page.keyboard.press('Enter');
        await expect(session.page.getByText('Results: 12')).toBeVisible();
        await session.page.getByRole('button', { name: 'Open: Title 100' }).click();
        await session.page.getByRole('button', { name: '← BACK' }).click();
        await session.page.getByTestId('manga-end-of-list').scrollIntoViewIfNeeded();
        await expect(session.page.getByText('Results: 15')).toBeVisible();
    });

    test('keeps working when Page Down is held on a list of a source that has many pages', async () => {
        fake.endlessList = true;
        session = await launch();
        const errors: string[] = [];
        session.page.on('pageerror', (error) => {
            errors.push(error.message);
        });
        await openManga(session.page);
        await installExtension(session.page);
        await goTo(session.page, 'BROWSE');
        await backToSources(session.page);
        await session.page.getByRole('button', { name: 'POPULAR: Fake Dex', exact: true }).click();
        await expect(session.page.getByText('Results: 30')).toBeVisible();
        await session.page.getByRole('button', { name: 'Open: Endless 1000' }).focus();
        for (let press = 0; press < 400; press += 1) {
            await session.page.keyboard.press('PageDown');
            await session.page.waitForTimeout(30);
        }
        expect(errors).toEqual([]);
        await expect(session.page.getByText(/^Results: \d+$/)).toBeVisible();
        const results = Number((await session.page.getByText(/^Results: \d+$/).textContent())?.replace('Results: ', ''));
        expect(results).toBeGreaterThan(30);
        await expect(session.page.getByRole('region', { name: 'Manga' })).toBeVisible();
    });

    test('draws the covers on the screen, as they were, after the list was scrolled far down and quickly back up', async () => {
        fake.endlessList = true;
        fake.imageDelayMs = 400;
        session = await launch();
        await session.page.setViewportSize({ width: 3440, height: 1368 });
        await openManga(session.page);
        await installExtension(session.page);
        await goTo(session.page, 'BROWSE');
        await backToSources(session.page);
        await session.page.getByRole('button', { name: 'POPULAR: Fake Dex', exact: true }).click();
        await expect(session.page.getByText('Results: 30')).toBeVisible();
        const grid = session.page.locator('ul.cover-grid');
        expect(await grid.locator('.cover-card').first().evaluate((card) => {
            return getComputedStyle(card).animationName;
        })).toBe('none');
        await grid.hover();
        expect(await session.page.evaluate(() => {
            return getComputedStyle(document.documentElement).zoom;
        })).toBe('1.2');
        for (let turn = 0; turn < 200 && Number((await session.page.getByText(/^Results: \d+$/).textContent())?.replace('Results: ', '')) < 420; turn += 1) {
            await session.page.mouse.wheel(0, 1200);
            await session.page.waitForTimeout(40);
        }
        const screenful = async (): Promise<{ found: string[]; scrollTop: number }> => {
            return session.page.evaluate(() => {
                const main = document.querySelector('.app__main')!;
                const box = main.getBoundingClientRect();
                const x = document.querySelector('ul.cover-grid')!.getBoundingClientRect().left + 40;
                const found: string[] = [];
                for (let y = box.top + 20; y < box.bottom; y += 60) {
                    const element = document.elementFromPoint(x, y);
                    const card = element?.closest<HTMLElement>('.cover-card') ?? null;
                    if (element?.closest('.list-window__spacer') !== null) {
                        found.push('spacer');
                    } else if (card === null) {
                        found.push('other');
                    } else {
                        const entrances = card.getAnimations({ subtree: true }).filter((animation) => {
                            return animation instanceof CSSAnimation && ['bp-rise', 'bp-cover-focus'].includes(animation.animationName);
                        });
                        const settled = getComputedStyle(card).opacity === '1' && entrances.length === 0;
                        found.push(settled ? 'card' : 'card coming in');
                    }
                }
                return { found, scrollTop: main.scrollTop };
            });
        };
        const blanks: Array<{ found: string[]; scrollTop: number }> = [];
        await session.page.waitForTimeout(1500);
        const deep = await screenful();
        expect(deep.scrollTop).toBeGreaterThan(10000);
        if (deep.found.some((item) => {
            return item !== 'card' && item !== 'other';
        })) {
            blanks.push(deep);
        }
        for (let burst = 0; burst < 12; burst += 1) {
            for (let turn = 0; turn < 4; turn += 1) {
                await session.page.mouse.wheel(0, -500);
                await session.page.waitForTimeout(16);
            }
            await session.page.waitForTimeout(100);
            const seen = await screenful();
            if (seen.found.includes('spacer') || seen.found.includes('card coming in')) {
                blanks.push(seen);
            }
        }
        for (const share of [0.85, 0.6, 1]) {
            await session.page.evaluate((part) => {
                const main = document.querySelector('.app__main')!;
                main.scrollTop = (main.scrollHeight - main.clientHeight) * part;
            }, share);
            await session.page.waitForTimeout(400);
            const seen = await screenful();
            if (seen.found.includes('spacer')) {
                blanks.push(seen);
            }
        }
        expect(blanks).toEqual([]);
    });

    test('clears the results of the search of all the sources and of the search of a source when the name is erased', async () => {
        fake.otherSource = true;
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await goTo(session.page, 'BROWSE');
        await session.page.getByRole('navigation', { name: 'Manga' }).getByRole('button', { name: 'SEARCH', exact: true }).click();
        const name = session.page.getByLabel('Manga name');
        await name.fill('bleach');
        await name.press('Enter');
        await expect(session.page.getByText('"bleach": found in 1 of 2 sources')).toBeVisible();
        await expect(session.page.getByTestId('manga-search-source')).toHaveCount(2);
        await name.fill('');
        await expect(session.page.getByTestId('manga-search-source')).toHaveCount(0);
        await expect(session.page.getByText('"bleach": found in 1 of 2 sources')).toHaveCount(0);
        await expect(session.page.getByRole('button', { name: 'Open: Bleach' })).toHaveCount(0);
        await expect(session.page.getByRole('button', { name: 'SEARCH', exact: true }).last()).toBeDisabled();

        await goTo(session.page, 'BROWSE');
        await backToSources(session.page);
        await session.page.getByRole('button', { name: 'POPULAR: Fake Dex', exact: true }).click();
        await session.page.getByRole('button', { name: 'SEARCH', exact: true }).last().click();
        await name.fill('bleach');
        await name.press('Enter');
        await expect(session.page.getByRole('button', { name: 'Open: Bleach' })).toBeVisible();
        await expect(session.page.getByRole('button', { name: 'Open: One Piece' })).toHaveCount(0);
        await name.fill('');
        await expect(session.page.getByRole('button', { name: 'Open: Bleach' })).toHaveCount(0);
        await expect(session.page.getByRole('button', { name: 'Open: One Piece' })).toHaveCount(0);
    });

    test('lists the sources by name and has a search to find one', async () => {
        fake.otherSource = true;
        fake.otherSourceFirst = true;
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await goTo(session.page, 'BROWSE');
        const names = session.page.getByTestId('manga-source').locator('.row-link__text');
        await expect(names).toHaveText(['Fake Dex', 'Other Dex']);
        await expect(session.page.getByText('Sources: 2')).toBeVisible();

        const search = session.page.getByLabel('Search sources');
        await search.fill('other');
        await expect(names).toHaveText(['Other Dex']);
        await expect(session.page.getByText('Sources: 1')).toBeVisible();
        await search.fill('zzz');
        await expect(session.page.getByTestId('manga-source')).toHaveCount(0);
        await expect(session.page.getByText('No source matches that name.')).toBeVisible();
        await expect(session.page.getByTestId('not-found').filter({ hasText: 'No source matches that name.' })).toHaveClass('not-found not-found--screen');
        await expect(session.page.getByText('Sources: 0')).toBeVisible();

        await search.fill('  FAKE ');
        await expect(names).toHaveText(['Fake Dex']);
        await session.page.getByRole('button', { name: 'Open: Fake Dex' }).click();
        await expect(session.page.getByRole('button', { name: '← SOURCES' })).toBeVisible();
    });

    test('installs the helper for Cloudflare from the global settings, with the warning that Docker is needed, and not from the ones of the manga', async () => {
        session = await launch();
        await openManga(session.page);
        await goTo(session.page, 'SETTINGS');
        await expect(session.page.getByLabel('Manga folder')).toBeVisible();
        await expect(session.page.getByTestId('manga-helper-docker')).toHaveCount(0);
        await session.page.getByRole('button', { name: 'SETTINGS (GLOBAL)', exact: true }).click();
        await expect(session.page.getByTestId('manga-helper-docker')).toContainText('Docker must be installed and running.');
        await expect(session.page.getByText('Not installed. The anime section and the manga sites protected by Cloudflare need it.')).toBeVisible();
        await session.page.getByRole('button', { name: 'INSTALL', exact: true }).click();
        await expect.poll(() => {
            return JSON.parse(readFileSync(join(session!.userData, 'settings.json'), 'utf8')) as { mangaFlaresolverrEnabled?: boolean };
        }).toMatchObject({ mangaFlaresolverrEnabled: true });
        await expect(session.page.getByRole('button', { name: 'REMOVE', exact: true })).toBeVisible();
    });

    test('adds a store, installs an extension and finds its source', async () => {
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        const added = fake.graphqlRequests('addExtensionStore');
        expect(added).toHaveLength(1);
        expect(added[0]).toMatchObject({ method: 'POST', path: '/api/graphql', contentType: 'application/json', variables: { indexUrl: STORE_URL } });
        const installs = fake.graphqlRequests('updateExtension(');
        expect(installs).toHaveLength(1);
        expect(installs[0]?.variables).toEqual({ id: EXTENSION_PKG, patch: { install: true } });
        await goTo(session.page, 'BROWSE');
        await expect(session.page.getByTestId('manga-source')).toHaveCount(1);
        await expect(session.page.getByTestId('manga-source')).toContainText('Fake Dex');
        await expect(session.page.getByTestId('manga-source-group').locator('h3')).toHaveText('EN');
        await expect(session.page.getByRole('button', { name: 'LATEST: Fake Dex' })).toBeVisible();
        await session.page.getByRole('button', { name: 'POPULAR: Fake Dex', exact: true }).click();
        await expect(session.page.getByRole('heading', { name: 'Fake Dex' })).toBeVisible();
        await expect(session.page.getByRole('button', { name: 'Open: One Piece' })).toBeVisible();
        await expect(session.page.getByRole('button', { name: 'Open: Bleach' })).toBeVisible();
        await expect(session.page.getByText('Results: 2')).toBeVisible();
        await session.page.getByRole('button', { name: '← SOURCES' }).click();
        await expect(session.page.getByTestId('manga-source')).toHaveCount(1);
    });

    test('shows the covers the server gives', async () => {
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openSource(session.page);
        const cover = session.page.locator('img.cover').first();
        await expect(cover).toBeVisible();
        await expect.poll(() => {return cover.evaluate((image: HTMLImageElement) => {return image.complete && image.naturalWidth > 0})}).toBe(true);
        expect(fake.requests.some((item) => {return item.method === 'GET' && item.path === '/api/v1/manga/7/thumbnail'})).toBe(true);
    });

    test('shows how many pages a manga of a source has, from the list or once it was opened, without asking the source for more', async () => {
        fake.listedDescriptions.set(8, 'Pages: 110');
        fake.openedChapterPages = [20, 31];
        session = await launch();
        const { page } = session;
        await openManga(page);
        await installExtension(page);
        await openSource(page);
        const cardOf = (title: string): Locator => {
            return page.locator('.cover-card').filter({ has: page.getByRole('button', { name: `Open: ${title}` }) });
        };
        const bleach = cardOf('Bleach');
        await expect(bleach.getByTestId('manga-cover-pages')).toHaveText('110 pages');
        await expect(cardOf('One Piece')).toBeVisible();
        await expect(cardOf('One Piece').getByTestId('manga-cover-pages')).toHaveCount(0);
        await page.mouse.move(0, 0);
        await expect
            .poll(async () => {
                const badge = await bleach.getByTestId('manga-cover-pages').boundingBox();
                const cover = await bleach.locator('.cover').boundingBox();
                return badge === null || cover === null ? [] : [cover.x + cover.width - badge.x - badge.width, cover.y + cover.height - badge.y - badge.height].map(Math.round);
            })
            .toEqual([6, 6]);

        await page.getByRole('button', { name: 'Open: One Piece' }).click();
        await expect(page.getByTestId('manga-cover-pages')).toHaveText('51 pages');
        await page.getByRole('button', { name: /BACK/ }).first().click();
        await expect(cardOf('One Piece').getByTestId('manga-cover-pages')).toHaveText('51 pages');
        expect(fake.graphqlRequests('fetchChapterPages')).toHaveLength(0);
        expect(fake.graphqlRequests('fetchMangaAndChapters')).toHaveLength(1);
    });

    test('searches a source', async () => {
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openSource(session.page);
        await expect(session.page.getByRole('button', { name: 'Open: Bleach' })).toBeVisible();
        await session.page.getByRole('button', { name: 'SEARCH', exact: true }).last().click();
        await session.page.getByLabel('Manga name').fill('bleach');
        await session.page.keyboard.press('Enter');
        await expect(session.page.getByRole('button', { name: 'Open: One Piece' })).toHaveCount(0);
        await expect(session.page.getByRole('button', { name: 'Open: Bleach' })).toBeVisible();
        const searches = fake.graphqlRequests('fetchSourceManga').filter((item) => {return item.variables?.['type'] === 'SEARCH'});
        expect(searches).toHaveLength(1);
        expect(searches[0]?.variables).toEqual({ source: SOURCE_ID, type: 'SEARCH', page: 1, query: 'bleach',
            filters: [
                { position: 0, checkBoxState: false },
                { position: 1, triState: 'IGNORE' },
                { position: 2, sortState: { index: 0, ascending: true } },
                { position: 3, groupChange: { position: 0, triState: 'IGNORE' } }
            ]
        });
    });

    test('sets the filters of a search and sends them with it', async () => {
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openSource(session.page);
        await session.page.getByRole('button', { name: 'SEARCH', exact: true }).last().click();
        await session.page.getByRole('button', { name: 'FILTERS', exact: true }).click();
        await session.page.getByRole('switch', { name: 'Has chapters' }).check();
        await session.page.getByRole('checkbox', { name: 'Action', exact: true }).click();
        await session.page.getByRole('combobox', { name: 'Sort' }).click();
        await expect(session.page.getByRole('option')).toHaveText(['Name', 'Date']);
        await session.page.getByRole('combobox', { name: 'Sort' }).fill('da');
        await expect(session.page.getByRole('option')).toHaveText(['Date']);
        await session.page.getByRole('option', { name: 'Date' }).click();
        await expect(session.page.getByRole('combobox', { name: 'Sort' })).toHaveValue('Date');
        await session.page.getByRole('combobox', { name: 'Genre' }).fill('dra');
        await session.page.getByRole('option', { name: 'Drama' }).click();
        await session.page.getByRole('button', { name: 'Drama: Only with this' }).click();
        await session.page.getByRole('button', { name: 'APPLY' }).click();
        await expect(session.page.getByRole('button', { name: 'Open: One Piece' })).toBeVisible();
        const searches = fake.graphqlRequests('fetchSourceManga').filter((item) => {return item.variables?.['type'] === 'SEARCH'});
        expect(searches).toHaveLength(1);
        expect(searches[0]?.variables).toEqual({
            source: SOURCE_ID,
            type: 'SEARCH',
            page: 1,
            query: '',
            filters: [
                { position: 0, checkBoxState: true },
                { position: 1, triState: 'INCLUDE' },
                { position: 2, sortState: { index: 1, ascending: true } },
                { position: 3, groupChange: { position: 0, triState: 'EXCLUDE' } }
            ]
        });
        await session.page.getByRole('button', { name: 'RESET' }).click();
        await expect(session.page.getByRole('switch', { name: 'Has chapters' })).not.toBeChecked();
        await expect(session.page.getByRole('checkbox', { name: 'Action', exact: true })).toHaveAttribute('aria-checked', 'false');
    });

    test('reads a chapter from the source: pages, keys, modes and the page it was left on', async () => {
        fake.pagesArePicture = true;
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePiece(session.page);
        await session.page.getByRole('button', { name: 'READ: Romance Dawn', exact: true }).click();
        const reader = session.page.getByRole('region', { name: 'Reader' });
        await expect(reader).toBeVisible();
        await expect(reader.getByText('One Piece · Romance Dawn')).toBeVisible();
        await expect(reader.getByText('1 / 3')).toBeVisible();
        const image = reader.getByRole('img');
        await expect(image).toHaveAttribute('src', `${fake.url}/api/v1/chapter/101/page/0`);
        await expect.poll(() => {return image.evaluate((element: HTMLImageElement) => {return element.complete && element.naturalWidth > 0})}).toBe(true);
        await session.page.keyboard.press('ArrowRight');
        await expect(reader.getByText('2 / 3')).toBeVisible();
        await expect(image).toHaveAttribute('src', `${fake.url}/api/v1/chapter/101/page/1`);
        await reader.getByRole('button', { name: 'READER SETTINGS' }).click();
        await reader.getByLabel('Reading mode').selectOption('vertical');
        await reader.getByRole('button', { name: 'READER SETTINGS' }).click({ force: true });
        await expect(reader.getByRole('img')).toHaveCount(3);
        await reader.getByRole('button', { name: 'NEXT CHAPTER', exact: true }).click();
        await expect(reader.getByText('One Piece · The Great Race')).toBeVisible();
        await expect(reader.getByRole('img')).toHaveCount(3);
        await expect(reader.getByRole('button', { name: 'NEXT CHAPTER' })).toBeDisabled();
        await session.page.keyboard.press('Escape');
        await expect(reader).toHaveCount(0);
        await expect(session.page.getByRole('button', { name: 'READ: Romance Dawn', exact: true })).toBeVisible();
        await expect(session.page.getByRole('checkbox')).toHaveCount(0);
        await session.page.getByRole('button', { name: 'READ: Romance Dawn', exact: true }).click();
        await expect(session.page.getByRole('region', { name: 'Reader' }).getByRole('img')).toHaveCount(3);
    });

    test('jumps to a specific page from the reader page indicator popover', async () => {
        fake.pagesArePicture = true;
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePiece(session.page);
        await session.page.getByRole('button', { name: 'READ: Romance Dawn', exact: true }).click();
        const reader = session.page.getByRole('region', { name: 'Reader' });
        await expect(reader.getByText('1 / 3')).toBeVisible();

        await reader.getByRole('button', { name: '1 / 3 — Go to page' }).click();
        const dialog = reader.getByRole('dialog', { name: 'Go to page' });
        await expect(dialog).toBeVisible();
        await session.page.keyboard.press('Escape');
        await expect(dialog).toHaveCount(0);
        await expect(reader).toBeVisible();

        await reader.getByRole('button', { name: '1 / 3 — Go to page' }).click();
        await dialog.getByLabel('Page', { exact: true }).fill('999');
        await dialog.getByRole('button', { name: 'GO' }).click();
        await expect(reader.getByText('3 / 3')).toBeVisible();
        await expect(reader.getByRole('img')).toHaveAttribute('src', `${fake.url}/api/v1/chapter/101/page/2`);

        await reader.getByRole('button', { name: '3 / 3 — Go to page' }).click();
        await dialog.getByRole('button', { name: 'START' }).click();
        await expect(reader.getByText('1 / 3')).toBeVisible();
        await expect(reader.getByRole('img')).toHaveAttribute('src', `${fake.url}/api/v1/chapter/101/page/0`);
    });

    test('shows two pages side by side when the option is on, the first on the side the direction says, and turns two at a time', async () => {
        fake.pagesArePicture = true;
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePiece(session.page);
        await session.page.getByRole('button', { name: 'READ: Romance Dawn', exact: true }).click();
        const reader = session.page.getByRole('region', { name: 'Reader' });
        await expect(reader.getByText('1 / 3')).toBeVisible();
        await expect(reader.getByTestId('reader-spread')).toHaveCount(0);

        await reader.getByRole('button', { name: 'READER SETTINGS' }).click();
        await expect(reader.getByRole('switch', { name: 'Two pages side by side' })).not.toBeChecked();
        await reader.getByRole('switch', { name: 'Two pages side by side' }).check();
        await reader.getByRole('button', { name: 'READER SETTINGS' }).click({ force: true });
        const spread = reader.getByTestId('reader-spread');
        await expect(spread).toHaveClass(/reader__spread--pair/);
        await expect(spread).toHaveAttribute('data-direction', 'ltr');
        await expect(reader.getByText('1–2 / 3')).toBeVisible();
        const pictures = spread.getByRole('img');
        await expect(pictures).toHaveCount(2);
        await expect(pictures.nth(0)).toHaveAttribute('src', `${fake.url}/api/v1/chapter/101/page/0`);
        await expect(pictures.nth(1)).toHaveAttribute('src', `${fake.url}/api/v1/chapter/101/page/1`);
        await expect.poll(() => {
            return pictures.evaluateAll((images) => {
                return images.every((image) => {
                    return (image as HTMLImageElement).complete && (image as HTMLImageElement).naturalWidth > 0;
                });
            });
        }).toBe(true);
        const lefts = async (): Promise<number[]> => {
            return pictures.evaluateAll((images) => {
                return images.map((image) => {
                    return image.getBoundingClientRect().left;
                });
            });
        };
        const [firstLeft = 0, secondLeft = 0] = await lefts();
        expect(firstLeft).toBeLessThan(secondLeft);

        await reader.getByRole('button', { name: 'READER SETTINGS' }).click();
        await reader.getByLabel('Reading direction').selectOption('rtl');
        await reader.getByRole('button', { name: 'READER SETTINGS' }).click({ force: true });
        await expect(spread).toHaveAttribute('data-direction', 'rtl');
        await expect(pictures.nth(0)).toHaveAttribute('src', `${fake.url}/api/v1/chapter/101/page/0`);
        const [rtlFirstLeft = 0, rtlSecondLeft = 0] = await lefts();
        expect(rtlFirstLeft).toBeGreaterThan(rtlSecondLeft);

        await session.page.keyboard.press('ArrowLeft');
        await expect(reader.getByText('3 / 3')).toBeVisible();
        await expect(spread).toHaveClass(/reader__spread--single/);
        await expect(spread.getByRole('img')).toHaveCount(1);
        await expect(spread.getByRole('img')).toHaveAttribute('src', `${fake.url}/api/v1/chapter/101/page/2`);
        await session.page.keyboard.press('ArrowRight');
        await expect(reader.getByText('1–2 / 3')).toBeVisible();

        await session.page.keyboard.press('Escape');
        await expect(reader).toHaveCount(0);
        await session.page.getByRole('button', { name: 'READ: Romance Dawn', exact: true }).click();
        await expect(session.page.getByRole('region', { name: 'Reader' }).getByTestId('reader-spread')).toHaveAttribute('data-direction', 'rtl');
        await expect(session.page.getByRole('region', { name: 'Reader' }).getByRole('img')).toHaveCount(2);
    });

    test('shows the progress of the chapter, lets the user jump to a chapter and tries again only the page that failed', async () => {
        fake.pagesArePicture = true;
        fake.failTimes.set('/api/v1/chapter/101/page/1', 2);
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePiece(session.page);
        await session.page.getByRole('button', { name: 'READ: Romance Dawn', exact: true }).click();
        const reader = session.page.getByRole('region', { name: 'Reader' });
        const bar = reader.getByRole('progressbar', { name: 'Reading progress' });
        await expect(bar).toHaveAttribute('aria-valuenow', '33');
        await expect(bar.locator('.progress__bar')).toHaveCSS('filter', 'none');
        await session.page.keyboard.press('ArrowRight');
        await expect(reader.getByText('2 / 3')).toBeVisible();
        await expect(bar).toHaveAttribute('aria-valuenow', '67');
        await expect(reader.getByRole('alert')).toHaveText('Page 2 could not be loaded.');
        const image = reader.getByRole('img');
        await expect.poll(async () => {
            if (await reader.getByRole('button', { name: 'TRY AGAIN' }).isVisible()) {
                await reader.getByRole('button', { name: 'TRY AGAIN' }).click();
            }
            return image.evaluate((element: HTMLImageElement) => {return element.complete && element.naturalWidth > 0}).catch(() => {return false});
        }, { timeout: 15000 }).toBe(true);
        expect(fake.requests.filter((item) => {return item.path === '/api/v1/chapter/101/page/1'}).length).toBeGreaterThanOrEqual(3);
        expect(fake.requests.filter((item) => {return item.path === '/api/v1/chapter/101/page/0'})).toHaveLength(1);
        const chapters = reader.getByLabel('Go to chapter');
        await expect(chapters).toHaveValue('0');
        await chapters.selectOption('1');
        await expect(reader.getByText('One Piece · The Great Race')).toBeVisible();
        await expect(chapters).toHaveValue('1');
    });

    test('follows the scroll in the progress bar of the scroll modes, and the page in the single page mode', async () => {
        fake.pagesArePicture = true;
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePiece(session.page);
        await session.page.getByRole('button', { name: 'READ: Romance Dawn', exact: true }).click();
        const reader = session.page.getByRole('region', { name: 'Reader' });
        const bar = reader.getByRole('progressbar', { name: 'Reading progress' });
        await expect(bar).toHaveAttribute('aria-valuenow', '33');
        await reader.getByRole('button', { name: 'READER SETTINGS' }).click();
        await reader.getByLabel('Reading mode').selectOption('webtoon');
        await reader.getByRole('button', { name: 'READER SETTINGS' }).click({ force: true });
        const area = session.page.locator('.app__main');
        await expect(reader.getByRole('img')).toHaveCount(3);
        await expect(reader.locator('.reader__loading-page')).toHaveCount(0);
        await expect.poll(() => {return area.evaluate((element) => {return element.scrollHeight - element.clientHeight})}).toBeGreaterThan(1500);
        await expect(bar).toHaveAttribute('aria-valuenow', '0');

        const half = await reader.getByTestId('reader-scroll').evaluate((element) => {
            const box = element.getBoundingClientRect();
            const areaBox = (element.closest('.app__main') as HTMLElement).getBoundingClientRect();
            return Math.round((box.height - areaBox.height) / 2);
        });
        await area.evaluate((element, top) => {
            element.scrollTop = element.scrollTop + top;
        }, half);
        await expect.poll(async () => {return Number(await bar.getAttribute('aria-valuenow'))}).toBeGreaterThanOrEqual(45);
        expect(Number(await bar.getAttribute('aria-valuenow'))).toBeLessThanOrEqual(55);

        await area.evaluate((element) => {
            element.scrollTop = element.scrollHeight;
        });
        await expect(bar).toHaveAttribute('aria-valuenow', '100');
        await expect(bar.locator('.progress__bar')).toHaveAttribute('style', /width: 100%/);

        await reader.getByRole('button', { name: 'READER SETTINGS' }).click();
        await reader.getByLabel('Reading mode').selectOption('single');
        await expect(bar).toHaveAttribute('aria-valuenow', /^(33|67|100)$/);
    });

    test('does not pull back the progress bar when tall webtoon pages below finish loading', async () => {
        fake.pagesArePicture = true;
        fake.pageWidth = 800;
        fake.pageHeight = 3200;
        fake.pageTotal = 6;
        for (let page = 1; page < fake.pageTotal; page += 1) {
            fake.heldPages.add(`/api/v1/chapter/101/page/${String(page)}`);
        }
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePiece(session.page);
        await session.page.getByRole('button', { name: 'READ: Romance Dawn', exact: true }).click();
        const reader = session.page.getByRole('region', { name: 'Reader' });
        const bar = reader.getByRole('progressbar', { name: 'Reading progress' });
        await reader.getByRole('button', { name: 'READER SETTINGS' }).click();
        await reader.getByLabel('Reading mode').selectOption('webtoon');
        await reader.getByRole('button', { name: 'READER SETTINGS' }).click({ force: true });

        await expect(reader.locator('[data-testid="reader-slot-0"] img[data-page="0"]')).toBeVisible();
        const area = session.page.locator('.app__main');
        await area.evaluate((element) => {
            element.scrollTop += 1800;
        });
        await expect.poll(async () => {
            return Number(await bar.getAttribute('aria-valuenow'));
        }).toBeGreaterThan(5);
        const beforeLoad = Number(await bar.getAttribute('aria-valuenow'));
        const widthBefore = await bar.locator('.progress__bar').getAttribute('style');
        const heightBefore = await reader.getByTestId('reader-scroll').evaluate((element) => {
            return element.getBoundingClientRect().height;
        });

        fake.releasePages();
        await expect.poll(async () => {
            return reader.getByTestId('reader-scroll').evaluate((element) => {
                return element.getBoundingClientRect().height;
            });
        }).toBeGreaterThan(heightBefore + 2000);
        await session.page.evaluate(async () => {
            await new Promise<void>((resolveFrame) => {
                requestAnimationFrame(() => {
                    requestAnimationFrame(() => {
                        resolveFrame();
                    });
                });
            });
        });
        const afterLoad = Number(await bar.getAttribute('aria-valuenow'));
        expect(afterLoad).toBe(beforeLoad);
        expect(await bar.locator('.progress__bar').getAttribute('style')).toBe(widthBefore);

        await area.evaluate((element) => {
            element.scrollTop = element.scrollHeight;
        });
        await expect(bar).toHaveAttribute('aria-valuenow', '100');
        await expect(bar.locator('.progress__bar')).toHaveAttribute('style', /width: 100%/);
    });

    test('goes back to the top with a gliding motion that the user can interrupt', async () => {
        fake.pagesArePicture = true;
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePiece(session.page);
        await session.page.getByRole('button', { name: 'READ: Romance Dawn', exact: true }).click();
        const reader = session.page.getByRole('region', { name: 'Reader' });
        await reader.getByRole('button', { name: 'READER SETTINGS' }).click();
        await reader.getByLabel('Reading mode').selectOption('webtoon');
        await reader.getByRole('button', { name: 'READER SETTINGS' }).click({ force: true });
        const area = session.page.locator('.app__main');
        await expect(reader.getByRole('img')).toHaveCount(3);
        await expect(reader.locator('.reader__loading-page')).toHaveCount(0);
        await expect.poll(() => {return area.evaluate((element) => {return element.scrollHeight - element.clientHeight})}).toBeGreaterThan(1500);
        await expect.poll(() => {return area.evaluate((element) => {return element.scrollTop})}).toBeGreaterThan(100);
        const chapterTop = await area.evaluate((element) => {return element.scrollTop});
        await area.evaluate((element) => {
            element.scrollTop = 1500;
        });
        const start = await area.evaluate((element) => {return element.scrollTop});
        expect(start).toBeGreaterThan(1000);
        await expect(session.page.getByRole('button', { name: 'Back to the top' })).toBeVisible();

        const samples = await session.page.evaluate(async () => {
            const element = document.querySelector('.app__main') as HTMLElement;
            const button = document.querySelector('.reader__top') as HTMLElement;
            const seen: number[] = [element.scrollTop];
            button.click();
            const began = performance.now();
            await new Promise<void>((resolve) => {
                const frame = (): void => {
                    seen.push(element.scrollTop);
                    if (element.scrollTop <= 0 || performance.now() - began > 3000) {
                        resolve();
                        return;
                    }
                    requestAnimationFrame(frame);
                };
                requestAnimationFrame(frame);
            });
            return seen;
        });
        expect(Math.abs(samples.at(-1)! - chapterTop)).toBeLessThanOrEqual(1);
        expect(samples.length).toBeGreaterThan(15);
        for (let index = 1; index < samples.length; index += 1) {
            expect(samples[index]!).toBeLessThanOrEqual(samples[index - 1]!);
        }
        const biggestStep = Math.max(
            ...samples.slice(1).map((value, index) => {
                return samples[index]! - value;
            })
        );
        expect(biggestStep).toBeLessThan((start - chapterTop) / 3);

        await session.page.waitForTimeout(1000);
        await area.evaluate((element) => {
            element.scrollTop = 1500;
        });
        await expect.poll(() => {return area.evaluate((element) => {return element.scrollTop})}).toBeGreaterThan(1000);
        await expect(session.page.getByRole('button', { name: 'Back to the top' })).toBeVisible();
        await session.page.getByRole('button', { name: 'Back to the top' }).click();
        await expect.poll(() => {return area.evaluate((element) => {return element.scrollTop})}).toBeLessThan(1400);
        await area.dispatchEvent('wheel');
        const stopped = await area.evaluate((element) => {return element.scrollTop});
        await session.page.waitForTimeout(500);
        expect(await area.evaluate((element) => {return element.scrollTop})).toBe(stopped);
        expect(stopped).toBeGreaterThan(chapterTop);
    });

    test('grows the bar of a download with each page, never back, with no transition, animation or filter', async () => {
        fake.imageDelayMs = 350;
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        await downloadSeason(session.page);
        await session.page.getByRole('button', { name: /^DOWNLOADS \(\d+\)$/ }).click();
        const bar = session.page.getByTestId('manga-job').first().locator('.progress__bar');
        await expect(bar).toBeVisible();
        await expect(bar).not.toHaveClass(/progress__bar--smooth/);
        await expect(bar).toHaveCSS('transition-duration', '0s');
        await expect(bar).toHaveCSS('animation-name', 'none');
        await expect(bar).toHaveCSS('filter', 'none');
        await expect(bar).toHaveCSS('box-shadow', 'none');
        await expect(session.page.locator('.progress').first()).toHaveCSS('overflow', 'hidden');

        const widths = await session.page.evaluate(async () => {
            const element = document.querySelector('[data-testid="manga-job"] .progress__bar') as HTMLElement | null;
            const seen: number[] = [];
            const began = performance.now();
            await new Promise<void>((resolve) => {
                const frame = (): void => {
                    const current = document.querySelector('[data-testid="manga-job"] .progress__bar') as HTMLElement | null;
                    if (current !== null) {
                        seen.push(current.getBoundingClientRect().width);
                    }
                    if (performance.now() - began > 1500 || (element === null && current === null)) {
                        resolve();
                        return;
                    }
                    requestAnimationFrame(frame);
                };
                requestAnimationFrame(frame);
            });
            return seen;
        });
        const distinct = new Set(
            widths.map((width) => {
                return Math.round(width);
            })
        );
        expect(distinct.size).toBeGreaterThan(1);
        expect(widths.every((width, index) => {
            return index === 0 || width >= widths[index - 1]! - 0.5;
        })).toBe(true);
        await expect(session.page.locator('.toast').filter({ hasText: 'Download complete: ' }).first()).toBeVisible({ timeout: 20000 });
    });

    test('lets the bar of a chapter with fast pages glide to the end before it leaves the downloads', async () => {
        fake.imageDelayMs = 40;
        fake.pageTotal = 20;
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        await downloadSeason(session.page);
        await session.page.getByRole('button', { name: /^DOWNLOADS \(\d+\)$/ }).click();
        const fills = await session.page.evaluate(async () => {
            const seen: number[] = [];
            const title = document.querySelector('[data-testid="manga-job"] .job__title')?.textContent ?? '';
            await new Promise<void>((resolve) => {
                const began = performance.now();
                const frame = (): void => {
                    const job = Array.from(document.querySelectorAll('[data-testid="manga-job"]')).find((candidate) => {
                        return candidate.querySelector('.job__title')?.textContent === title;
                    });
                    const bar = job?.querySelector('.progress__bar') as HTMLElement | null | undefined;
                    if (bar && bar.parentElement) {
                        seen.push((bar.getBoundingClientRect().width / bar.parentElement.getBoundingClientRect().width) * 100);
                    }
                    if (!job || performance.now() - began > 5000) {
                        resolve();
                        return;
                    }
                    requestAnimationFrame(frame);
                };
                requestAnimationFrame(frame);
            });
            return seen;
        });
        expect(fills.length).toBeGreaterThan(20);
        expect(fills.every((fill, index) => {return index === 0 || fill >= fills[index - 1]! - 0.01})).toBe(true);
        expect(fills.at(-1)).toBeGreaterThan(99.5);
    });

    test('shows the speed of the chapter being downloaded and the time it still needs, with the graph of the speed', async () => {
        fake.imageDelayMs = 300;
        fake.pageTotal = 10;
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        await downloadSeason(session.page);
        await session.page.getByRole('button', { name: /^DOWNLOADS \(\d+\)$/ }).click();
        const hero = session.page.getByTestId('download-hero');
        const values = hero.locator('.download-hero__value');
        await expect(hero).toBeVisible();
        await expect(values.nth(0)).toHaveAttribute('data-text', /^\d+ B\/s$/, { timeout: 5000 });
        await expect(values.nth(1)).toHaveAttribute('data-text', /^00:0\d$/);
        await expect(hero.locator('.speed-graph')).toBeVisible();
        const speed = (await values.nth(0).getAttribute('data-text')) ?? '';
        await expect(session.page.getByTestId('manga-job').first()).not.toContainText(speed);
        await expect(session.page.locator('.toast').filter({ hasText: 'Download complete: ' }).first()).toBeVisible({ timeout: 20000 });
    });

    test('keeps the settings in view wherever the chapter is, goes back to the top, and scrolls by itself', async () => {
        fake.pagesArePicture = true;
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePiece(session.page);
        await session.page.getByRole('button', { name: 'READ: Romance Dawn', exact: true }).click();
        const reader = session.page.getByRole('region', { name: 'Reader' });
        await expect(reader.getByRole('button', { name: 'AUTO SCROLL' })).toBeDisabled();
        await reader.getByRole('button', { name: 'READER SETTINGS' }).click();
        await reader.getByLabel('Reading mode').selectOption('webtoon');
        await reader.getByRole('button', { name: 'READER SETTINGS' }).click({ force: true });
        const area = session.page.locator('.app__main');
        await expect(reader.getByRole('img')).toHaveCount(3);
        await expect(reader.locator('.reader__loading-page')).toHaveCount(0);
        await expect.poll(() => {return area.evaluate((element) => {return element.scrollHeight - element.clientHeight})}).toBeGreaterThan(1500);
        await expect.poll(() => {return area.evaluate((element) => {return element.scrollTop})}).toBeGreaterThan(100);
        const chapterTop = await area.evaluate((element) => {return element.scrollTop});
        await expect(session.page.getByRole('button', { name: 'Back to the top' })).toHaveCount(0);

        await area.evaluate((element) => {
            element.scrollTop = 1200;
        });
        await expect(session.page.getByRole('button', { name: 'Back to the top' })).toBeVisible();
        await reader.getByRole('button', { name: 'READER SETTINGS' }).click();
        await expect(reader.getByLabel('Reading mode')).toBeInViewport();
        await expect(reader.getByLabel('Auto scroll speed (pixels per second)')).toHaveValue('80');
        await reader.getByRole('button', { name: 'READER SETTINGS' }).click();
        await expect(reader.getByLabel('Reading mode')).toHaveCount(0);

        const before = await area.evaluate((element) => {return element.scrollTop});
        await reader.getByRole('button', { name: 'AUTO SCROLL' }).click();
        await expect.poll(() => {return area.evaluate((element) => {return element.scrollTop})}).toBeGreaterThan(before + 40);
        await reader.getByRole('button', { name: 'STOP SCROLL' }).click();
        const stopped = await area.evaluate((element) => {return element.scrollTop});
        await session.page.waitForTimeout(400);
        expect(await area.evaluate((element) => {return element.scrollTop})).toBe(stopped);

        await session.page.getByRole('button', { name: 'Back to the top' }).click();
        await expect.poll(() => {return area.evaluate((element) => {return Math.round(element.scrollTop)})}).toBe(chapterTop);
        await expect(session.page.getByRole('button', { name: 'Back to the top' })).toHaveCount(0);
    });

    test('reads a downloaded chapter from its file, with no request to the server for the pages', async () => {
        fake.pagesArePicture = true;
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        await downloadSeason(session.page);
        await waitForDownloaded(session.page);
        const before = fake.requests.filter((item) => {return item.path.startsWith('/api/v1/chapter/101/page/')}).length;
        await session.page.getByRole('button', { name: 'READ: Romance Dawn', exact: true }).click();
        const reader = session.page.getByRole('region', { name: 'Reader' });
        await expect(reader.getByText('1 / 3')).toBeVisible();
        const image = reader.getByRole('img');
        const source = await image.getAttribute('src');
        expect(source).toMatch(/^pullwave-manga:\/\/page\/\d+\/0$/);
        await expect.poll(() => {return image.evaluate((element: HTMLImageElement) => {return element.complete && element.naturalWidth > 0})}).toBe(true);
        await session.page.keyboard.press('ArrowRight');
        await expect(reader.getByText('2 / 3')).toBeVisible();
        await expect.poll(() => {return image.evaluate((element: HTMLImageElement) => {return element.complete && element.naturalWidth > 0})}).toBe(true);
        expect(fake.requests.filter((item) => {return item.path.startsWith('/api/v1/chapter/101/page/')})).toHaveLength(before);
    });

    test('downloads a chapter into a CBZ with the pages in order and the ComicInfo', async () => {
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePiece(session.page);
        await expect(session.page.getByText(/^Author:/)).toHaveText('Author: Oda');
        await expect(session.page.getByText('Chapters (2)')).toBeVisible();
        await expect(session.page.getByTestId('manga-chapter')).toContainText(['Romance Dawn', 'The Great Race']);
        await expect(session.page.getByRole('checkbox')).toHaveCount(0);
        await expect(session.page.getByRole('button', { name: /^DOWNLOAD (SELECTED|MISSING)/ })).toHaveCount(0);
        await session.page.getByRole('button', { name: 'ADD TO LIBRARY' }).click();
        await goTo(session.page, 'LIBRARY');
        await session.page.getByTestId('manga-entry').getByRole('button', { name: 'Open: One Piece' }).click();
        await downloadSeason(session.page);
        await waitForDownloaded(session.page);

        const file = join(mangaFolder(), 'One Piece', 'Chapter 1.cbz');
        await expect.poll(() => {return existsSync(file)}).toBe(true);
        await expect.poll(() => {return readdirSync(join(mangaFolder(), 'One Piece')).sort()}).toEqual(['Chapter 1.cbz', 'Chapter 2.cbz', 'pullwave.json']);
        const entries = readZipEntries(readFileSync(file));
        expect(entries.map((entry) => {return entry.name})).toEqual(['001.jpg', '002.jpg', '003.jpg', 'ComicInfo.xml']);
        expect([...entries[0]!.data]).toEqual([...JPEG]);
        const info = entries[3]!.data.toString('utf-8');
        expect(info).toContain('<Series>One Piece</Series>');
        expect(info).toContain('<Title>Romance Dawn</Title>');
        expect(info).toContain('<Number>1</Number>');
        expect(info).toContain('<Writer>Oda</Writer>');
        expect(info).toContain('<PageCount>3</PageCount>');
        expect(readdirSync(join(mangaFolder(), 'One Piece')).sort()).toEqual(['Chapter 1.cbz', 'Chapter 2.cbz', 'pullwave.json']);

        const pages = fake.graphqlRequests('fetchChapterPages');
        expect(pages).toHaveLength(2);
        expect(pages[0]?.variables).toEqual({ chapterId: 101 });
        expect(pages[1]?.variables).toEqual({ chapterId: 102 });
        expect(fake.requests.filter((item) => {return item.path.startsWith('/api/v1/chapter/101/page/')}).map((item) => {return item.path})).toEqual([
            '/api/v1/chapter/101/page/0',
            '/api/v1/chapter/101/page/1',
            '/api/v1/chapter/101/page/2'
        ]);
    });

    test('downloads one chapter from its own row in the library, and the rest with the button of the season', async () => {
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        const first = session.page.getByTestId('manga-chapter').filter({ hasText: 'Romance Dawn' });
        const second = session.page.getByTestId('manga-chapter').filter({ hasText: 'The Great Race' });
        await expect(first.getByRole('button', { name: 'DOWNLOAD: Romance Dawn' })).toBeVisible();
        await expect(second.getByRole('button', { name: 'DOWNLOAD: The Great Race' })).toHaveClass(/btn--small/);

        await second.getByRole('button', { name: 'DOWNLOAD: The Great Race' }).click();
        await expect(session.page.locator('.toast').filter({ hasText: '1 chapter(s) queued.' })).toBeVisible();
        await expect(second.getByText('Downloaded')).toBeVisible({ timeout: 20000 });
        await expect(second.getByRole('button', { name: /^DOWNLOAD:/ })).toHaveCount(0);
        await expect.poll(() => {return readdirSync(join(mangaFolder(), 'One Piece')).sort()}).toEqual(['Chapter 2.cbz', 'pullwave.json']);
        expect(
            fake.graphqlRequests('fetchChapterPages').map((item) => {
                return item.variables?.['chapterId'];
            })
        ).toEqual([102]);
        await expect(first.getByText('Not downloaded')).toBeVisible();
        await expect(first.getByRole('button', { name: 'DOWNLOAD: Romance Dawn' })).toBeVisible();

        await downloadSeason(session.page);
        await expect.poll(() => {return readdirSync(join(mangaFolder(), 'One Piece')).sort()}).toEqual(['Chapter 1.cbz', 'Chapter 2.cbz', 'pullwave.json']);
        await expect(session.page.getByRole('button', { name: /^DOWNLOAD:/ })).toHaveCount(0);
    });

    test('keeps the downloaded chapter in the library, with its state in the manga', async () => {
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        await downloadSeason(session.page);
        await waitForDownloaded(session.page);
        await expect(session.page.locator('.badge--done', { hasText: 'Downloaded' })).toHaveCount(2);
        await expect(session.page.getByRole('button', { name: /^DOWNLOAD SEASON/ })).toHaveCount(0);

        await session.page.getByRole('button', { name: '← BACK' }).click();
        const entry = session.page.getByTestId('manga-entry');
        await expect(entry.getByRole('heading', { name: 'One Piece' })).toBeVisible();
        await expect(entry.getByText('2 of 2 downloaded')).toBeVisible();
        await expect(entry.getByRole('button', { name: 'DOWNLOAD SEASON' })).toHaveCount(0);

        await goTo(session.page, 'BROWSE');
        await expect(session.page.getByText('IN LIBRARY')).toBeVisible();
    });

    test('goes from the source to the library and from the library to the source, and adds the chapters the library lacks', async () => {
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePiece(session.page);
        await expect(session.page.getByRole('button', { name: 'GO TO LIBRARY' })).toHaveCount(0);
        await session.page.getByRole('button', { name: 'ADD TO LIBRARY' }).click();
        await expect(session.page.getByRole('button', { name: 'GO TO LIBRARY' })).toBeVisible();
        await expect(session.page.getByRole('button', { name: 'ADD MISSING CHAPTERS (0)' })).toBeDisabled();
        await session.page.getByRole('button', { name: 'GO TO LIBRARY' }).click();
        await expect(session.page.getByRole('button', { name: 'READ: Romance Dawn', exact: true })).toBeVisible();
        await expect(session.page.getByRole('navigation', { name: 'Manga' }).getByRole('button', { name: 'LIBRARY', exact: true })).toHaveAttribute('aria-current', 'page');
        await session.page.getByRole('button', { name: 'GO TO SOURCE' }).click();
        await expect(session.page.getByRole('button', { name: 'READ: Romance Dawn', exact: true })).toBeVisible();
        await expect(session.page.getByRole('checkbox')).toHaveCount(0);
        await expect(session.page.getByRole('navigation', { name: 'Manga' }).getByRole('button', { name: 'BROWSE', exact: true })).toHaveAttribute('aria-current', 'page');
    });

    test('searches the source by a genre as a filter, and only shows as text the author the source has no filter for', async () => {
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePiece(session.page);
        await session.page.getByRole('button', { name: 'Search by: Action', exact: true }).click();
        await expect(session.page.getByRole('button', { name: 'Open: One Piece' })).toBeVisible();
        const searches = (): ReturnType<FakeSuwayomi['graphqlRequests']> => {
            return fake.graphqlRequests('fetchSourceManga').filter((item) => {return item.variables?.['type'] === 'SEARCH'});
        };
        expect(searches()).toHaveLength(1);
        expect(searches()[0]?.variables).toEqual({
            source: SOURCE_ID,
            type: 'SEARCH',
            page: 1,
            query: '',
            filters: [
                { position: 0, checkBoxState: false },
                { position: 1, triState: 'INCLUDE' },
                { position: 2, sortState: { index: 0, ascending: true } },
                { position: 3, groupChange: { position: 0, triState: 'IGNORE' } }
            ]
        });
        const filtersToggle = session.page.getByRole('button', { name: 'FILTERS', exact: true });
        await expect(filtersToggle).toHaveAttribute('aria-expanded', 'false');
        await expect(session.page.getByRole('checkbox', { name: 'Action', exact: true })).toHaveCount(0);
        await filtersToggle.click();
        await expect(session.page.getByRole('button', { name: 'HIDE FILTERS', exact: true })).toHaveAttribute('aria-expanded', 'true');
        await expect(session.page.getByRole('checkbox', { name: 'Action', exact: true })).toHaveAttribute('aria-checked', 'true');

        await session.page.getByRole('button', { name: 'Open: One Piece' }).click();
        await expect(session.page.getByRole('button', { name: 'Search by: Action', exact: true })).toBeVisible();
        await expect(session.page.getByRole('button', { name: 'Search by: Oda', exact: true })).toHaveCount(0);
        await expect(session.page.getByText(/^Author:/).locator('.manga__tag--plain')).toHaveText('Oda');
        expect(searches()).toHaveLength(1);
    });

    test('adds a manga to the library with all its chapters, and downloads what is missing from the page of the manga', async () => {
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePiece(session.page);
        await session.page.getByRole('button', { name: 'ADD TO LIBRARY' }).click();
        await goTo(session.page, 'LIBRARY');
        await expect(session.page.getByText('0 of 2 downloaded')).toBeVisible();
        expect(existsSync(join(mangaFolder(), 'One Piece'))).toBe(false);

        await session.page.getByRole('button', { name: 'Open: One Piece' }).click();
        await downloadSeason(session.page);
        await expect(session.page.getByRole('button', { name: 'DOWNLOADS (0)' })).toBeVisible({ timeout: 30000 });
        await session.page.getByRole('button', { name: '← BACK' }).click();
        await expect(session.page.getByText('2 of 2 downloaded')).toBeVisible({ timeout: 30000 });
        const order = fake.graphqlRequests('fetchChapterPages').map((item) => {return item.variables?.['chapterId']});
        expect(order).toEqual([101, 102]);
        expect(readdirSync(join(mangaFolder(), 'One Piece')).sort()).toEqual(['Chapter 1.cbz', 'Chapter 2.cbz', 'pullwave.json']);
    });

    test('opens the page of a manga on the site of its source', async () => {
        const log = join(workDir, 'opened.log');
        session = await launch({}, { PULLWAVE_MANGA_OPEN_LOG: log });
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePiece(session.page);
        const button = session.page.getByRole('button', { name: 'OPEN SITE' });
        await expect(button).toHaveAttribute('title', 'https://dex.example/manga/7');
        await button.click();
        await expect.poll(() => {return existsSync(log) ? readFileSync(log, 'utf-8') : ''}).toBe('default https://dex.example/manga/7\n');
    });

    test('leaves the manga folder free while the library is empty, and fixes it, directing to MANAGE DISKS & STORAGE, once there is a manga', async () => {
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await goTo(session.page, 'SETTINGS');
        await expect(session.page.getByLabel('Manga folder')).toBeEnabled();
        await expect(session.page.getByRole('region', { name: 'Settings' }).getByRole('button', { name: 'BROWSE' })).toBeEnabled();
        await expect(session.page.getByTestId('manga-manage-storage')).toBeEnabled();
        await expect(session.page.getByRole('button', { name: 'MIGRATE FOLDER' })).toHaveCount(0);
        await expect(session.page.getByText('With mangas in the library, the folder only changes through MIGRATE FOLDER inside MANAGE DISKS & STORAGE, which moves the files too.')).toHaveCount(0);

        await openOnePieceInLibrary(session.page);
        await goTo(session.page, 'SETTINGS');
        await expect(session.page.getByLabel('Manga folder')).toBeDisabled();
        await expect(session.page.getByRole('region', { name: 'Settings' }).getByRole('button', { name: 'BROWSE' })).toBeDisabled();
        await expect(session.page.getByText('With mangas in the library, the folder only changes through MIGRATE FOLDER inside MANAGE DISKS & STORAGE, which moves the files too.')).toBeVisible();
        await expect(session.page.getByTestId('manga-manage-storage')).toBeEnabled();
        await expect(session.page.getByRole('button', { name: 'MIGRATE FOLDER' })).toHaveCount(0);
        const saved = JSON.parse(readFileSync(join(session.userData, 'settings.json'), 'utf-8')) as Record<string, unknown>;
        expect(saved['mangaDirectory']).toBe(mangaFolder());
    });

    test('moves the downloaded chapters to another folder, checks them and points the library to them', async () => {
        const target = join(workDir, 'moved');
        mkdirSync(target, { recursive: true });
        session = await launch({}, { PULLWAVE_STORAGE_MIGRATE_DIR: target });
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        await downloadSeason(session.page);
        await waitForDownloaded(session.page);
        const oldFile = join(mangaFolder(), 'One Piece', 'Chapter 1.cbz');
        await expect.poll(() => {return existsSync(oldFile)}).toBe(true);
        const original = readFileSync(oldFile);

        await goTo(session.page, 'SETTINGS');
        await session.page.getByTestId('manga-manage-storage').click();
        await session.page.getByTestId('storage-migrate-primary').click();
        await expect(session.page.getByTestId('storage-notice')).toHaveText(`Migrated disk "Primary Library" to "${target}" (2 files).`);
        await session.page.getByRole('button', { name: '← BACK' }).click();
        await expect(session.page.getByLabel('Manga folder')).toHaveValue(target);

        const newFile = join(target, 'One Piece', 'Chapter 1.cbz');
        expect(readFileSync(newFile).equals(original)).toBe(true);
        expect(existsSync(oldFile)).toBe(false);
        expect(existsSync(mangaFolder())).toBe(false);
        const saved = JSON.parse(readFileSync(join(session.userData, 'settings.json'), 'utf-8')) as Record<string, unknown>;
        expect(saved['mangaDirectory']).toBe(target);

        await goTo(session.page, 'LIBRARY');
        await expect(session.page.locator('.badge--done', { hasText: 'Downloaded' })).toHaveCount(2);
        await session.page.getByRole('button', { name: 'Remove download: Romance Dawn' }).click();
        await answerConfirm(session.page, 'Remove the download of "Romance Dawn"?', 'REMOVE');
        await expect.poll(() => {return existsSync(newFile)}).toBe(false);
        await downloadSeason(session.page);
        await waitForDownloaded(session.page);
        await expect.poll(() => {return readdirSync(join(target, 'One Piece')).sort()}).toEqual(['Chapter 1.cbz', 'Chapter 2.cbz', 'pullwave.json']);
    });

    test('looks for new chapters by itself and adds them to the library without downloading them', async () => {
        session = await launch({}, { PULLWAVE_MANGA_CHECK_MS: '1500' });
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePiece(session.page);
        await session.page.getByRole('button', { name: 'ADD TO LIBRARY' }).click();
        await goTo(session.page, 'LIBRARY');
        await expect(session.page.getByText('0 of 2 downloaded')).toBeVisible();

        fake.laterChapters = [103, 104];
        await expect(session.page.getByText('0 of 4 downloaded')).toBeVisible({ timeout: 20000 });
        await expect(session.page.getByTestId('manga-entry').getByTestId('manga-new-chapters')).toHaveText('2 NEW CHAPTERS');
        await expect(session.page.locator('.toast').filter({ hasText: '2 new chapter(s) added to the library: One Piece' }).first()).toBeVisible();
        expect(existsSync(join(mangaFolder(), 'One Piece'))).toBe(false);
        expect(fake.graphqlRequests('fetchChapterPages')).toHaveLength(0);
    });

    test('does not look for new chapters when the setting is off', async () => {
        session = await launch({ mangaCheckNewChapters: false }, { PULLWAVE_MANGA_CHECK_MS: '700' });
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePiece(session.page);
        await session.page.getByRole('button', { name: 'ADD TO LIBRARY' }).click();
        fake.laterChapters = [103];
        const before = fake.graphqlRequests('fetchMangaAndChapters').length;
        await session.page.waitForTimeout(3000);
        expect(fake.graphqlRequests('fetchMangaAndChapters')).toHaveLength(before);
        await goTo(session.page, 'LIBRARY');
        await expect(session.page.getByText('0 of 2 downloaded')).toBeVisible();
    });

    for (const status of ['COMPLETED', 'CANCELLED']) {
        test(`does not look by itself for new chapters of a manga the source says is ${status.toLowerCase()}`, async () => {
            fake.mangaStatus = status;
            session = await launch({}, { PULLWAVE_MANGA_CHECK_MS: '700' });
            await openManga(session.page);
            await installExtension(session.page);
            await openOnePiece(session.page);
            await session.page.getByRole('button', { name: 'ADD TO LIBRARY' }).click();
            fake.laterChapters = [103];
            const before = fake.graphqlRequests('fetchMangaAndChapters').length;
            await session.page.waitForTimeout(3000);
            expect(fake.graphqlRequests('fetchMangaAndChapters')).toHaveLength(before);
            await goTo(session.page, 'LIBRARY');
            await expect(session.page.getByText('0 of 2 downloaded')).toBeVisible();
            await goTo(session.page, 'UPDATES');
            await expect(session.page.getByText('No new chapters yet.')).toBeVisible();
        });
    }

    test('stops looking by itself for new chapters of a manga once the source says it ended', async () => {
        session = await launch({}, { PULLWAVE_MANGA_CHECK_MS: '1500' });
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePiece(session.page);
        await session.page.getByRole('button', { name: 'ADD TO LIBRARY' }).click();

        fake.mangaStatus = 'COMPLETED';
        fake.laterChapters = [103];
        await expect(session.page.locator('.toast').filter({ hasText: '1 new chapter(s) added to the library: One Piece' }).first()).toBeVisible({ timeout: 20000 });
        await goTo(session.page, 'LIBRARY');
        await expect(session.page.getByText('0 of 3 downloaded')).toBeVisible();

        fake.laterChapters = [103, 104];
        const before = fake.graphqlRequests('fetchMangaAndChapters').length;
        await session.page.waitForTimeout(4000);
        expect(fake.graphqlRequests('fetchMangaAndChapters')).toHaveLength(before);
        await expect(session.page.getByText('0 of 3 downloaded')).toBeVisible();
    });

    test('looks for new chapters of a complete manga when the user asks from UPDATES, and follows the status the source gives then', async () => {
        fake.mangaStatus = 'COMPLETED';
        session = await launch({}, { PULLWAVE_MANGA_CHECK_MS: '1500' });
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePiece(session.page);
        await session.page.getByRole('button', { name: 'ADD TO LIBRARY' }).click();
        fake.laterChapters = [103, 104];

        await goTo(session.page, 'UPDATES');
        const before = fake.graphqlRequests('fetchMangaAndChapters').length;
        await session.page.getByRole('button', { name: 'LOOK FOR NEW CHAPTERS' }).click();
        await expect(session.page.locator('.toast').filter({ hasText: '2 new chapter(s) added to the library: One Piece' }).first()).toBeVisible();
        expect(fake.graphqlRequests('fetchMangaAndChapters')).toHaveLength(before + 1);
        await expect(session.page.getByTestId('manga-update')).toHaveCount(2);
        await expect(session.page.getByTestId('manga-update').first().getByText('MANUAL')).toBeVisible();

        fake.mangaStatus = 'ONGOING';
        await session.page.getByRole('button', { name: 'LOOK FOR NEW CHAPTERS' }).click();
        await expect(session.page.locator('.toast').filter({ hasText: 'No new chapters.' }).first()).toBeVisible();
        fake.laterChapters = [103, 104, 105];
        await expect(session.page.getByTestId('manga-update')).toHaveCount(3, { timeout: 20000 });
        await expect(session.page.getByTestId('manga-update').first().getByText('AUTOMATIC')).toBeVisible();
    });

    test('looks for new chapters of a cancelled manga from its own page', async () => {
        fake.mangaStatus = 'CANCELLED';
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        await expect(session.page.getByText('Cancelled', { exact: true })).toBeVisible();
        fake.laterChapters = [103];
        await session.page.getByRole('button', { name: 'LOOK FOR NEW CHAPTERS' }).click();
        await expect(session.page.locator('.toast').filter({ hasText: '1 new chapter(s) added to the library: One Piece' }).first()).toBeVisible();
        await goTo(session.page, 'UPDATES');
        await expect(session.page.getByTestId('manga-update')).toHaveCount(1);
        await expect(session.page.getByTestId('manga-update').first().getByText('MANUAL')).toBeVisible();
    });

    test('has no way to hide a group: the tab of a group stays with all its mangas', async () => {
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openSource(session.page);
        await session.page.getByRole('button', { name: 'Open: One Piece' }).click();
        await session.page.getByRole('button', { name: 'ADD TO LIBRARY' }).click();
        await goTo(session.page, 'LIBRARY');
        await session.page.getByRole('button', { name: 'MANAGE GROUPS' }).click();
        await session.page.getByLabel('Name of the group').fill('Mangas');
        await session.page.getByRole('button', { name: 'CREATE', exact: true }).click();
        await expect(session.page.getByTestId('manga-group')).toHaveCount(1);
        await expect(session.page.getByRole('button', { name: 'HIDE: Mangas' })).toHaveCount(0);
        await expect(session.page.getByRole('button', { name: 'SHOW: Mangas' })).toHaveCount(0);
        await expect(session.page.getByTestId('manga-group').getByText('HIDDEN')).toHaveCount(0);
        await expect(session.page.getByText(/hidden group/)).toHaveCount(0);
    });

    test('hides the mangas of an adult source from the library, the history and the updates while the setting is off, and shows them when it is on', async () => {
        fake.adult = true;
        session = await launch();
        await openManga(session.page);
        await addStore(session.page);
        const settings = session.page.getByRole('navigation', { name: 'Manga' }).getByRole('button', { name: 'SETTINGS', exact: true });
        await settings.click();
        await session.page.getByRole('switch', { name: 'Show adult (+18) sources' }).check();
        await goTo(session.page, 'EXTENSIONS');
        await session.page.getByRole('switch', { name: 'Installed only' }).uncheck();
        await session.page.getByRole('button', { name: 'INSTALL: Tachiyomi: Fake Dex' }).click();
        await expect(session.page.getByText('INSTALLED', { exact: true })).toBeVisible();
        await goTo(session.page, 'BROWSE');
        await session.page.getByTestId('manga-source').click();
        await session.page.getByRole('button', { name: 'Open: One Piece' }).click();
        await session.page.getByRole('button', { name: 'ADD TO LIBRARY' }).click();
        await goTo(session.page, 'LIBRARY');
        await expect(session.page.getByTestId('manga-entry').getByRole('heading', { name: 'One Piece' })).toBeVisible();

        await settings.click();
        await session.page.getByRole('switch', { name: 'Show adult (+18) sources' }).uncheck();
        await goTo(session.page, 'LIBRARY');
        await expect(session.page.getByTestId('manga-entry')).toHaveCount(0);
        await goTo(session.page, 'HISTORY');
        await expect(session.page.getByTestId('manga-history-entry')).toHaveCount(0);
        await goTo(session.page, 'UPDATES');
        await expect(session.page.getByTestId('manga-update')).toHaveCount(0);

        await settings.click();
        await session.page.getByRole('switch', { name: 'Show adult (+18) sources' }).check();
        await goTo(session.page, 'LIBRARY');
        await expect(session.page.getByTestId('manga-entry').getByRole('heading', { name: 'One Piece' })).toBeVisible();
    });

    test('keeps seasons together in a series and mangas in groups, which are made and used from the library', async () => {
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openSource(session.page);
        await session.page.getByRole('button', { name: 'Open: One Piece' }).click();
        await session.page.getByRole('button', { name: 'ADD TO LIBRARY' }).click();
        await session.page.getByRole('button', { name: '← BACK' }).click();
        await session.page.getByRole('button', { name: 'Open: Bleach' }).click();
        await session.page.getByRole('button', { name: 'ADD TO LIBRARY' }).click();
        await goTo(session.page, 'LIBRARY');
        await expect(session.page.getByText('Library (2)')).toBeVisible();

        await session.page.getByRole('button', { name: 'MANAGE GROUPS' }).click();
        await session.page.getByLabel('Name of the group').fill('Mangas');
        await session.page.getByRole('button', { name: 'CREATE', exact: true }).click();
        await session.page.getByLabel('Name of the group').fill('Favorites');
        await session.page.getByRole('button', { name: 'CREATE', exact: true }).click();
        await expect(session.page.getByTestId('manga-group')).toHaveCount(2);
        await session.page.getByRole('button', { name: 'MANAGE GROUPS' }).click();

        await session.page.getByTestId('manga-entry').filter({ hasText: 'One Piece' }).getByRole('button', { name: 'Open: One Piece' }).click();
        await openOrganize(session.page);
        await session.page.getByRole('button', { name: 'Mangas', exact: true }).click();
        await session.page.getByRole('button', { name: 'Favorites', exact: true }).click();
        await expect(session.page.getByRole('button', { name: 'Mangas', exact: true })).toHaveAttribute('aria-pressed', 'true');
        await session.page.getByLabel('Series', { exact: true }).fill('Pirates');
        await session.page.getByRole('button', { name: 'SAVE SERIES' }).click();
        await expect(session.page.getByText('In the series "Pirates", order 1.')).toBeVisible();
        await session.page.getByRole('button', { name: '← BACK' }).click();
        await expect(session.page.getByTestId('manga-entry')).toHaveCount(1);
        await session.page.getByTestId('manga-entry').getByRole('button', { name: 'Open: Bleach' }).click();
        await openOrganize(session.page);
        await session.page.getByLabel('Series', { exact: true }).fill('pirates');
        await session.page.getByLabel('Order').fill('2');
        await session.page.getByRole('button', { name: 'SAVE SERIES' }).click();
        await expect(session.page.getByText('In the series "Pirates", order 2.')).toBeVisible();
        await expect(session.page.getByRole('button', { name: 'Mangas', exact: true })).toHaveAttribute('aria-pressed', 'true');
        await expect(session.page.getByRole('button', { name: 'Favorites', exact: true })).toHaveAttribute('aria-pressed', 'true');
        await session.page.getByRole('button', { name: '← BACK' }).click();

        const tabs = session.page.getByRole('navigation', { name: 'Groups' });
        await expect(tabs.getByRole('button', { name: 'ALL', exact: true })).toHaveCount(0);
        await expect(tabs.getByRole('button')).toHaveText(['Mangas', 'Favorites']);
        await expect(tabs.getByRole('button', { name: 'Mangas' })).toHaveAttribute('aria-current', 'page');
        await expect(session.page.getByTestId('manga-series')).toHaveCount(1);
        await expect(session.page.getByTestId('manga-entry')).toHaveCount(0);
        await expect(session.page.getByText('2 SEASONS')).toBeVisible();
        await tabs.getByRole('button', { name: 'Favorites' }).click();
        await expect(session.page.getByTestId('manga-series')).toHaveCount(1);
        await session.page.getByRole('button', { name: 'Open series: Pirates' }).click();
        await expect(session.page.getByTestId('manga-season')).toHaveCount(2);
        await expect(session.page.getByTestId('manga-season').first()).toContainText('SEASON 1');
        await expect(session.page.getByTestId('manga-series-cover')).toHaveCount(0);
        await expect(session.page.getByTestId('manga-season').first()).toHaveClass(/cover-card/);
        await expect(session.page.getByTestId('manga-season-cover')).toHaveCount(2);
        await expect(session.page.getByTestId('manga-season').first().getByTestId('manga-season-cover').locator('.cover')).toHaveCount(1);
        await expect(session.page.getByRole('button', { name: 'Mangas', exact: true })).toHaveCount(0);
        await session.page.getByRole('button', { name: 'Series options: Pirates' }).click();
        await expect(session.page.getByRole('button', { name: 'Mangas', exact: true })).toHaveAttribute('aria-pressed', 'true');
        await session.page.keyboard.press('Escape');
        await session.page.getByRole('button', { name: 'BACK TO LIBRARY' }).click();

        await session.page.getByRole('button', { name: 'MANAGE GROUPS' }).click();
        await session.page.getByRole('button', { name: 'DELETE: Favorites' }).click();
        await expect(session.page.getByRole('dialog', { name: 'Delete the group "Favorites"?' })).toBeVisible();
        await session.page.getByRole('dialog').getByRole('button', { name: 'DELETE', exact: true }).click();
        await expect(session.page.getByTestId('manga-group')).toHaveCount(1);
        await expect(session.page.getByTestId('manga-series')).toHaveCount(1);
    });

    test('keeps the groups and the series after the app is closed and opened again', async () => {
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        await openOrganize(session.page);
        await session.page.getByLabel('Series', { exact: true }).fill('Pirates');
        await session.page.getByRole('button', { name: 'SAVE SERIES' }).click();
        await expect(session.page.getByText('In the series "Pirates", order 1.')).toBeVisible();
        await session.page.getByRole('button', { name: '← BACK' }).click();
        await session.page.getByRole('button', { name: 'MANAGE GROUPS' }).click();
        await session.page.getByLabel('Name of the group').fill('Mangas');
        await session.page.getByRole('button', { name: 'CREATE', exact: true }).click();
        await expect(session.page.getByTestId('manga-group')).toHaveCount(1);
        await session.app.close();

        session = await launch();
        await openManga(session.page);
        await goTo(session.page, 'LIBRARY');
        await expect(session.page.getByTestId('manga-series')).toContainText('Pirates');
        await expect(session.page.getByRole('navigation', { name: 'Groups' }).getByRole('button', { name: 'Mangas' })).toBeVisible();
    });

    test('puts the groups in the order the user chooses with the arrows, and the tabs of the library follow it, even after the app is closed', async () => {
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        await session.page.getByRole('button', { name: '← BACK' }).click();
        await session.page.getByRole('button', { name: 'MANAGE GROUPS' }).click();
        for (const name of ['Zeta', 'Alpha', 'Mid']) {
            await session.page.getByLabel('Name of the group').fill(name);
            await session.page.getByRole('button', { name: 'CREATE', exact: true }).click();
        }
        const rows = session.page.getByTestId('manga-group').locator('.history__title');
        const tabs = session.page.getByRole('navigation', { name: 'Groups' }).getByRole('button');
        await expect(rows).toHaveText(['Zeta', 'Alpha', 'Mid']);
        await expect(tabs).toHaveText(['ALL', 'Zeta', 'Alpha', 'Mid']);
        await expect(session.page.getByRole('button', { name: 'Move up (towards the left tab): Zeta' })).toBeDisabled();
        await expect(session.page.getByRole('button', { name: 'Move down (towards the right tab): Mid' })).toBeDisabled();

        await session.page.getByRole('button', { name: 'Move up (towards the left tab): Mid' }).click();
        await expect(rows).toHaveText(['Zeta', 'Mid', 'Alpha']);
        await expect(tabs).toHaveText(['ALL', 'Zeta', 'Mid', 'Alpha']);
        await session.page.getByRole('button', { name: 'Move up (towards the left tab): Mid' }).click();
        await expect(rows).toHaveText(['Mid', 'Zeta', 'Alpha']);
        await expect(tabs).toHaveText(['ALL', 'Mid', 'Zeta', 'Alpha']);
        await session.page.getByRole('button', { name: 'Move down (towards the right tab): Zeta' }).click();
        await expect(rows).toHaveText(['Mid', 'Alpha', 'Zeta']);
        await expect(tabs).toHaveText(['ALL', 'Mid', 'Alpha', 'Zeta']);
        await expect(session.page.getByRole('button', { name: 'Move up (towards the left tab): Mid' })).toBeDisabled();
        await expect(session.page.getByRole('button', { name: 'Move down (towards the right tab): Zeta' })).toBeDisabled();

        await session.app.close();
        session = await launch();
        await openManga(session.page);
        await goTo(session.page, 'LIBRARY');
        await expect(session.page.getByRole('navigation', { name: 'Groups' }).getByRole('button')).toHaveText(['ALL', 'Mid', 'Alpha', 'Zeta']);
        await session.page.getByRole('button', { name: 'MANAGE GROUPS' }).click();
        await expect(session.page.getByTestId('manga-group').locator('.history__title')).toHaveText(['Mid', 'Alpha', 'Zeta']);
    });

    test('goes back and forward through the series and the groups with the buttons of the mouse', async () => {
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        await openOrganize(session.page);
        await session.page.getByLabel('Series', { exact: true }).fill('Pirates');
        await session.page.getByRole('button', { name: 'SAVE SERIES' }).click();
        await expect(session.page.getByText('In the series "Pirates", order 1.')).toBeVisible();
        await session.page.getByRole('button', { name: '← BACK' }).click();
        await session.page.getByRole('button', { name: 'Open series: Pirates' }).click();
        await expect(session.page.getByTestId('manga-series-view')).toBeVisible();
        await session.page.getByRole('button', { name: 'Open: One Piece' }).click();
        await expect(session.page.getByRole('button', { name: 'READ: Romance Dawn', exact: true })).toBeVisible();
        await session.page.evaluate(() => {
            window.dispatchEvent(new MouseEvent('mouseup', { button: 3, bubbles: true, cancelable: true }));
        });
        await expect(session.page.getByTestId('manga-series-view')).toBeVisible();
        await session.page.evaluate(() => {
            window.dispatchEvent(new MouseEvent('mouseup', { button: 3, bubbles: true, cancelable: true }));
        });
        await expect(session.page.getByTestId('manga-series')).toBeVisible();
        await session.page.evaluate(() => {
            window.dispatchEvent(new MouseEvent('mouseup', { button: 4, bubbles: true, cancelable: true }));
        });
        await expect(session.page.getByTestId('manga-series-view')).toBeVisible();
    });

    test('moves a manga to the same manga in another source, keeping what was downloaded and matching the chapters by number', async () => {
        fake.otherSource = true;
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        await downloadSeason(session.page);
        await waitForDownloaded(session.page);
        const file = join(mangaFolder(), 'One Piece', 'Chapter 1.cbz');
        await expect.poll(() => {return existsSync(file)}).toBe(true);

        await openOrganize(session.page);
        await session.page.getByRole('button', { name: 'MIGRATE TO ANOTHER SOURCE' }).click();
        const dialog = session.page.getByRole('dialog', { name: 'MIGRATE TO ANOTHER SOURCE' });
        await expect(dialog).toBeVisible();
        await expect(dialog.getByLabel('Language')).toHaveCount(0);
        await expect(dialog.getByLabel('Search in').locator('option')).toHaveText(['All sources', 'Other Dex (en)']);
        await expect(dialog.getByLabel('Search in').locator('option')).toHaveText(['All sources', 'Other Dex (en)']);
        await session.page.getByRole('button', { name: 'SEARCH', exact: true }).last().click();
        await session.page.getByRole('button', { name: 'Pick: One Piece (Other Dex)' }).click();
        await expect(session.page.getByTestId('manga-migration-preview')).toHaveText(
            '2 of the 2 chapters of the library match chapters of the new source. 1 new chapter(s) will be added, 0 downloaded chapter(s) the new source lacks will be kept and 0 chapter(s) not downloaded will be removed.'
        );
        await session.page.getByRole('button', { name: 'MIGRATE', exact: true }).click();
        await expect(session.page.locator('.toast').filter({ hasText: 'Migrated: 2 chapter(s) matched, 1 added, 0 removed.' }).first()).toBeVisible();
        await expect(session.page.getByRole('dialog')).toHaveCount(0);

        await expect(session.page.getByTestId('manga-chapter')).toHaveCount(3);
        await expect(session.page.getByTestId('manga-chapter').filter({ hasText: 'Ch. 1' }).locator('.badge--done')).toBeVisible();
        await expect(session.page.getByTestId('manga-chapter').filter({ hasText: 'Ch. 2' }).locator('.badge--done')).toBeVisible();
        await expect(session.page.getByTestId('manga-chapter').filter({ hasText: 'Ch. 3' }).locator('.badge--done')).toHaveCount(0);
        await expect(session.page.getByRole('button', { name: 'OPEN SITE' })).toHaveAttribute('title', 'https://other.example/manga/70');
        expect(existsSync(file)).toBe(true);
        await session.page.getByRole('button', { name: '← BACK' }).click();
        await expect(session.page.getByText('2 of 3 downloaded')).toBeVisible();
        await expect(session.page.getByTestId('manga-entry').getByRole('heading', { name: 'Open: One Piece' })).toBeVisible();

        await session.page.getByRole('button', { name: 'Open: One Piece', exact: true }).click();
        await downloadSeason(session.page);
        await waitForDownloaded(session.page);
        await expect.poll(() => {return readdirSync(join(mangaFolder(), 'One Piece')).sort()}).toEqual(['Chapter 1.cbz', 'Chapter 2.cbz', 'Chapter 3.cbz', 'pullwave.json']);
        expect(fake.graphqlRequests('fetchChapterPages').map((item) => {return item.variables?.['chapterId']})).toEqual([101, 102, 703]);
    });

    test('gives a manga moved to another source the title of the new source, moving its folder and what was read', async () => {
        fake.otherSource = true;
        fake.otherDetailsTitle = 'New Title';
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        await downloadSeason(session.page);
        await waitForDownloaded(session.page);
        await session.page.getByRole('button', { name: 'Mark as read: Romance Dawn' }).click();
        await expect.poll(() => {return existsSync(join(mangaFolder(), 'One Piece', 'Chapter 2.cbz'))}).toBe(true);

        await openOrganize(session.page);
        await session.page.getByRole('button', { name: 'MIGRATE TO ANOTHER SOURCE' }).click();
        await session.page.getByRole('button', { name: 'SEARCH', exact: true }).last().click();
        await session.page.getByRole('button', { name: 'Pick: One Piece (Other Dex)' }).click();
        await expect(session.page.getByTestId('manga-migration-preview')).toBeVisible();
        await session.page.getByRole('button', { name: 'MIGRATE', exact: true }).click();
        await expect(session.page.locator('.toast').filter({ hasText: 'Migrated: 2 chapter(s) matched, 1 added, 0 removed.' }).first()).toBeVisible();

        await expect(session.page.getByRole('heading', { name: 'New Title', exact: true })).toBeVisible();
        await expect(session.page.getByTestId('manga-chapter')).toHaveCount(3);
        await expect(session.page.getByRole('button', { name: 'Mark as not read: Ch. 1' })).toHaveAttribute('aria-pressed', 'true');
        await expect(session.page.getByRole('button', { name: 'Mark as read: Ch. 2' })).toHaveAttribute('aria-pressed', 'false');
        await expect(session.page.getByRole('button', { name: 'Mark as read: Ch. 3' })).toHaveAttribute('aria-pressed', 'false');
        const readKeys = await session.page.evaluate(() => {
            return JSON.parse(window.localStorage.getItem('pullwave.manga.read') ?? '[]') as string[];
        });
        expect(readKeys).toEqual(['New Title|701']);
        expect(readdirSync(mangaFolder())).toEqual(['New Title']);
        expect(readdirSync(join(mangaFolder(), 'New Title')).sort()).toEqual(['Chapter 1.cbz', 'Chapter 2.cbz', 'pullwave.json']);

        await downloadSeason(session.page, 'New Title');
        await waitForDownloaded(session.page);
        await expect.poll(() => {return readdirSync(join(mangaFolder(), 'New Title')).sort()}).toEqual(['Chapter 1.cbz', 'Chapter 2.cbz', 'Chapter 3.cbz', 'pullwave.json']);
        expect(readdirSync(mangaFolder())).toEqual(['New Title']);
        await session.page.getByRole('button', { name: '← BACK' }).click();
        await expect(session.page.getByTestId('manga-entry').getByRole('heading', { name: 'Open: New Title' })).toBeVisible();
        await expect(session.page.getByText('3 of 3 downloaded')).toBeVisible();
    });

    test('takes the title of the source for a library manga whose chapters were read under it, joining what was read under both titles', async () => {
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        await downloadSeason(session.page);
        await waitForDownloaded(session.page);
        await expect.poll(() => {return readdirSync(join(mangaFolder(), 'One Piece')).sort()}).toEqual(['Chapter 1.cbz', 'Chapter 2.cbz', 'pullwave.json']);
        await session.page.evaluate(() => {
            window.localStorage.setItem('pullwave.manga.read', JSON.stringify(['One Piece|101', 'New Title|101', 'New Title|102']));
        });
        await session.app.close();

        fake.detailsTitle = 'New Title';
        session = await launch();
        await openManga(session.page);
        await goTo(session.page, 'LIBRARY');
        await session.page.getByTestId('manga-entry').getByRole('button', { name: 'Open: One Piece' }).click();

        await expect(session.page.getByRole('heading', { name: 'New Title', exact: true })).toBeVisible();
        await expect(session.page.getByRole('button', { name: 'Mark as not read: Romance Dawn' })).toHaveAttribute('aria-pressed', 'true');
        await expect(session.page.getByRole('button', { name: 'Mark as not read: The Great Race' })).toHaveAttribute('aria-pressed', 'true');
        await expect
            .poll(() => {
                return session.page.evaluate(() => {
                    return JSON.parse(window.localStorage.getItem('pullwave.manga.read') ?? '[]') as string[];
                });
            })
            .toEqual(['New Title|101', 'New Title|102']);
        await expect.poll(() => {return readdirSync(mangaFolder())}).toEqual(['New Title']);
        expect(readdirSync(join(mangaFolder(), 'New Title')).sort()).toEqual(['Chapter 1.cbz', 'Chapter 2.cbz', 'pullwave.json']);
        await session.page.getByRole('button', { name: '← BACK' }).click();
        await expect(session.page.getByTestId('manga-entry').getByRole('heading', { name: 'Open: New Title' })).toBeVisible();
        await expect(session.page.getByText('2 of 2 downloaded')).toBeVisible();
    });

    test('marks again as read the chapters read before the manga got new chapter ids, matching them by number and keeping the old marks', async () => {
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        await session.page.evaluate(() => {
            window.localStorage.setItem('pullwave.manga.read', JSON.stringify(['One Piece|9002', 'One Piece|9005']));
        });
        await session.app.close();

        fake.keptChapters = [
            { id: 9002, name: 'Old 2', chapterNumber: 2, uploadDate: '1700000000000', scanlator: null, sourceOrder: 2 },
            { id: 9005, name: 'Old 5', chapterNumber: 5, uploadDate: '1700000000000', scanlator: null, sourceOrder: 5 }
        ];
        session = await launch();
        await openManga(session.page);
        await goTo(session.page, 'LIBRARY');
        await session.page.getByTestId('manga-entry').getByRole('button', { name: 'Open: One Piece' }).click();

        await expect(session.page.getByRole('button', { name: 'Mark as not read: The Great Race' })).toHaveAttribute('aria-pressed', 'true');
        await expect(session.page.getByRole('button', { name: 'Mark as read: Romance Dawn' })).toHaveAttribute('aria-pressed', 'false');
        await expect
            .poll(() => {
                return session.page.evaluate(() => {
                    return JSON.parse(window.localStorage.getItem('pullwave.manga.read') ?? '[]') as string[];
                });
            })
            .toEqual(['One Piece|9002', 'One Piece|9005', 'One Piece|102']);
        expect(fake.graphqlRequests('chapters(filter').map((item) => {return item.variables?.['ids']})).toEqual([[9002, 9005]]);
    });

    test('says a manga is in the library from another source, and asks before adding it again', async () => {
        fake.otherSource = true;
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);

        await goTo(session.page, 'BROWSE');
        await session.page.getByRole('button', { name: '← SOURCES' }).click();
        await session.page.getByRole('button', { name: 'Open: Other Dex' }).click();
        const popular = session.page.getByRole('button', { name: 'POPULAR: Other Dex', exact: true });
        if (await popular.isVisible()) {
            await popular.click();
        }
        await expect(session.page.getByText('IN LIBRARY (OTHER SOURCE)')).toBeVisible();
        await expect(session.page.getByText('IN LIBRARY', { exact: true })).toHaveCount(0);
        await session.page.getByRole('button', { name: 'Open: One Piece' }).click();
        await expect(session.page.getByText('Already in your library from: Fake Dex.')).toBeVisible();
        await expect(session.page.getByRole('button', { name: 'GO TO LIBRARY' })).toHaveCount(0);

        await session.page.getByRole('button', { name: 'ADD TO LIBRARY' }).click();
        const dialog = session.page.getByRole('dialog', { name: 'ALREADY IN YOUR LIBRARY' });
        await expect(dialog).toContainText('"One Piece" is already in your library from Fake Dex. Add it from this source too?');
        await dialog.getByRole('button', { name: 'CANCEL' }).click();
        await expect(dialog).toHaveCount(0);
        await expect(session.page.getByRole('button', { name: 'GO TO LIBRARY' })).toHaveCount(0);

        await session.page.getByRole('button', { name: 'ADD TO LIBRARY' }).click();
        await dialog.getByRole('button', { name: 'ADD ANYWAY' }).click();
        await expect(session.page.getByRole('button', { name: 'GO TO LIBRARY' })).toBeVisible();
        await goTo(session.page, 'LIBRARY');
        await expect(session.page.getByTestId('manga-entry')).toHaveCount(2);
    });

    test('makes a folder of images when the setting says so', async () => {
        session = await launch({ mangaFormat: 'folder' });
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        await downloadSeason(session.page);
        await waitForDownloaded(session.page);
        const folder = join(mangaFolder(), 'One Piece', 'Chapter 2');
        await expect.poll(() => {return existsSync(folder)}).toBe(true);
        expect(readdirSync(folder).sort()).toEqual(['001.jpg', '002.jpg', '003.jpg', 'ComicInfo.xml']);
    });

    test('changes the format in the settings of the section', async () => {
        session = await launch();
        await openManga(session.page);
        await session.page.getByRole('navigation', { name: 'Manga' }).getByRole('button', { name: 'SETTINGS' }).click();
        await expect(session.page.getByLabel('Manga folder')).toHaveValue(mangaFolder());
        await session.page.getByLabel('Format of each chapter').selectOption('folder');
        await expect(session.page.getByText('All changes saved.')).toBeVisible();
        const saved = JSON.parse(readFileSync(join(session.userData, 'settings.json'), 'utf-8')) as Record<string, unknown>;
        expect(saved['mangaFormat']).toBe('folder');
        expect(saved['mangaDirectory']).toBe(mangaFolder());
    });

    test('has no setting for the number of downloads at the same time, which is fixed', async () => {
        session = await launch();
        await openManga(session.page);
        await session.page.getByRole('navigation', { name: 'Manga' }).getByRole('button', { name: 'SETTINGS' }).click();
        await expect(session.page.getByLabel('Format of each chapter')).toBeVisible();
        await expect(session.page.getByLabel('Downloads at the same time')).toHaveCount(0);
    });

    test('shows the source of the manga in its card and on its page, with the language', async () => {
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        await session.page.getByRole('button', { name: '← BACK' }).click();
        const badge = session.page.getByTestId('manga-entry').getByTestId('manga-source-name');
        await expect(badge).toHaveText('Fake Dex · EN');
        await session.page.getByRole('button', { name: 'Open: One Piece' }).click();
        await expect(session.page.getByTestId('manga-source')).toHaveText('Source: Fake Dex (EN)');
        await expect(session.page.getByRole('button', { name: 'LINK SOURCE' })).toHaveCount(0);
    });

    test('opens the latest listing of an installed source when clicking its source on a library manga page', async () => {
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        const sourceRow = session.page.getByTestId('manga-source');
        await expect(sourceRow).toHaveText('Source: Fake Dex (EN)');
        const sourceButton = sourceRow.getByRole('button', { name: 'Open latest from Fake Dex (EN)' });
        await expect(sourceButton).toHaveAttribute('title', 'Open latest from Fake Dex (EN)');
        await sourceButton.click();
        await expect(session.page.getByRole('heading', { name: 'Fake Dex' })).toBeVisible();
        await expect(session.page.getByRole('button', { name: 'LATEST' })).toHaveAttribute('aria-current', 'page');
        await expect(session.page.getByText('Results: 2')).toBeVisible();
        await expect(session.page.getByRole('button', { name: 'Open: One Piece' })).toBeVisible();
        await expect(session.page.getByRole('button', { name: 'Open: Bleach' })).toBeVisible();
        const latestRequests = fake.graphqlRequests('fetchSourceManga').filter((request) => {
            return request.variables?.['source'] === SOURCE_ID && request.variables?.['type'] === 'LATEST';
        });
        expect(latestRequests).toHaveLength(1);
    });

    test('falls back to popular when clicking a library manga source that does not support latest', async () => {
        fake.supportsLatest = false;
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        const sourceButton = session.page.getByTestId('manga-source').getByRole('button', { name: 'Open Fake Dex (EN)' });
        await expect(sourceButton).toHaveAttribute('title', 'Open Fake Dex (EN)');
        await sourceButton.click();
        await expect(session.page.getByRole('heading', { name: 'Fake Dex' })).toBeVisible();
        await expect(session.page.getByRole('button', { name: 'POPULAR' })).toHaveAttribute('aria-current', 'page');
        await expect(session.page.getByRole('button', { name: 'LATEST' })).toHaveCount(0);
    });

    test('filters library mangas by categories with OR/AND and resets the filter', async () => {
        fake.genresById.set(7, ['Comedy', 'Romance', 'School Life', 'Shounen']);
        fake.genresById.set(8, ['Action', 'Shounen']);
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePiece(session.page);
        await session.page.getByRole('button', { name: 'ADD TO LIBRARY' }).click();
        await session.page.getByRole('button', { name: '← BACK' }).click();
        await session.page.getByRole('button', { name: 'Open: Bleach' }).click();
        await session.page.getByRole('button', { name: 'ADD TO LIBRARY' }).click();
        await goTo(session.page, 'LIBRARY');

        await expect(session.page.getByTestId('manga-entry')).toHaveCount(2);
        await expect(session.page.getByRole('button', { name: 'Reset category filter' })).toHaveCount(0);

        await session.page.getByRole('button', { name: 'CATEGORIES' }).click();
        const dialog = session.page.getByRole('dialog', { name: 'Filter by categories' });
        await expect(dialog.getByRole('button', { name: 'Comedy' })).toBeVisible();
        await expect(dialog.getByRole('button', { name: 'Action' })).toBeVisible();
        await dialog.getByRole('button', { name: 'Comedy' }).click();
        await dialog.getByRole('button', { name: 'APPLY' }).click();

        await expect(dialog).toHaveCount(0);
        await expect(session.page.getByTestId('manga-entry')).toHaveCount(1);
        await expect(session.page.getByTestId('manga-entry').getByRole('heading', { name: 'One Piece' })).toBeVisible();
        await expect(session.page.getByRole('button', { name: 'Reset category filter' })).toBeVisible();
        await expect(session.page.getByRole('button', { name: 'CATEGORIES (1)' })).toBeVisible();

        await session.page.getByRole('button', { name: 'CATEGORIES (1)' }).click();
        await dialog.getByRole('button', { name: 'Action' }).click();
        await dialog.getByRole('button', { name: 'APPLY' }).click();
        await expect(session.page.getByTestId('manga-entry')).toHaveCount(2);
        await expect(session.page.getByRole('button', { name: 'CATEGORIES (2)' })).toBeVisible();

        await session.page.getByRole('button', { name: 'CATEGORIES (2)' }).click();
        await dialog.getByRole('button', { name: 'Action' }).click();
        await dialog.getByRole('button', { name: 'Romance' }).click();
        await dialog.getByRole('button', { name: 'AND (all)' }).click();
        await dialog.getByRole('button', { name: 'APPLY' }).click();

        await expect(session.page.getByTestId('manga-entry')).toHaveCount(1);
        await expect(session.page.getByTestId('manga-entry').getByRole('heading', { name: 'One Piece' })).toBeVisible();

        await session.page.getByRole('button', { name: 'Reset category filter' }).click();
        await expect(session.page.getByRole('button', { name: 'Reset category filter' })).toHaveCount(0);
        await expect(session.page.getByRole('button', { name: 'CATEGORIES' })).toBeVisible();
        await expect(session.page.getByTestId('manga-entry')).toHaveCount(2);
    });

    test('pauses everything at once and goes on with everything', async () => {
        fake.imageDelayMs = 400;
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        await downloadSeason(session.page);
        await session.page.getByRole('button', { name: /^DOWNLOADS \(\d+\)$/ }).click();
        await session.page.getByRole('button', { name: 'PAUSE ALL' }).click();
        const jobs = session.page.getByTestId('manga-job');
        await expect(jobs.getByText('Paused', { exact: true })).toHaveCount(2);
        await expect(session.page.getByRole('button', { name: 'PAUSE ALL' })).toHaveCount(0);
        expect(existsSync(join(mangaFolder(), 'One Piece', 'Chapter 1.cbz'))).toBe(false);
        await session.page.getByRole('button', { name: 'RESUME ALL' }).click();
        await expect(session.page.locator('.toast').filter({ hasText: 'Download complete: ' }).first()).toBeVisible({ timeout: 20000 });
        await expect.poll(() => {return readdirSync(join(mangaFolder(), 'One Piece')).sort()}).toEqual(['Chapter 1.cbz', 'Chapter 2.cbz', 'pullwave.json']);
    });

    test('downloads three chapters of a source at once, and PAUSE ALL keeps the one that waits waiting until RESUME ALL', async () => {
        fake.imageDelayMs = 400;
        fake.laterChapters = [103, 104];
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        await downloadSeason(session.page);
        await session.page.getByRole('button', { name: /^DOWNLOADS \(\d+\)$/ }).click();
        const jobs = session.page.getByTestId('manga-job');
        await expect(jobs.getByText('Downloading', { exact: true })).toHaveCount(3);
        await expect(jobs.filter({ hasText: 'Chapter 4' }).getByText('Waiting', { exact: true })).toBeVisible();

        await session.page.getByRole('button', { name: 'PAUSE ALL' }).click();
        await expect(jobs.getByText('Paused', { exact: true })).toHaveCount(3);
        await expect(jobs.filter({ hasText: 'Chapter 4' }).getByText('Waiting', { exact: true })).toBeVisible();
        await expect(session.page.getByText('The downloads are paused: the chapters that wait start with RESUME ALL.')).toBeVisible();
        await expect(session.page.getByRole('button', { name: 'PAUSE ALL' })).toHaveCount(0);

        await session.page.getByRole('button', { name: 'RESUME ALL' }).click();
        await expect(session.page.getByText(/The downloads are paused/)).toHaveCount(0);
        await expect.poll(() => {return readdirSync(join(mangaFolder(), 'One Piece')).sort()}, { timeout: 20000 }).toEqual(['Chapter 1.cbz', 'Chapter 2.cbz', 'Chapter 3.cbz', 'Chapter 4.cbz', 'pullwave.json']);
    });

    test('pauses and resumes the downloads of a manga picked in the window of MANAGE, without holding the queue', async () => {
        fake.imageDelayMs = 400;
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        await downloadSeason(session.page);
        await session.page.getByRole('button', { name: /^DOWNLOADS \(\d+\)$/ }).click();
        const jobs = session.page.getByTestId('manga-job');
        await expect(jobs.getByText('Downloading', { exact: true })).toHaveCount(2);

        await session.page.getByRole('button', { name: 'MANAGE' }).click();
        const manage = session.page.getByRole('dialog', { name: 'Manage downloads' });
        await expect(manage.getByRole('listitem')).toHaveText(['One Piece · 2 downloading · 0 waiting · 0 paused']);
        await expect(manage.getByRole('button', { name: 'PAUSE SELECTED' })).toBeDisabled();
        await manage.getByRole('checkbox', { name: 'One Piece' }).check();
        await expect(manage.getByRole('button', { name: 'RESUME SELECTED' })).toBeDisabled();
        await manage.getByRole('button', { name: 'PAUSE SELECTED' }).click();

        await expect(manage.getByRole('listitem')).toHaveText(['One Piece · 0 downloading · 0 waiting · 2 paused']);
        await manage.getByRole('button', { name: 'CLOSE' }).click();
        await expect(manage).toHaveCount(0);
        await expect(jobs.getByText('Paused', { exact: true })).toHaveCount(2);
        await expect(session.page.getByText(/The downloads are paused/)).toHaveCount(0);
        expect(existsSync(join(mangaFolder(), 'One Piece', 'Chapter 1.cbz'))).toBe(false);

        await session.page.getByRole('button', { name: 'MANAGE' }).click();
        await manage.getByRole('checkbox', { name: 'Select all' }).check();
        await expect(manage.getByRole('button', { name: 'PAUSE SELECTED' })).toBeDisabled();
        await manage.getByRole('button', { name: 'RESUME SELECTED' }).click();
        await manage.getByRole('button', { name: 'CLOSE' }).click();
        await expect(session.page.locator('.toast').filter({ hasText: 'Download complete: ' }).first()).toBeVisible({ timeout: 20000 });
        await expect.poll(() => {return readdirSync(join(mangaFolder(), 'One Piece')).sort()}, { timeout: 20000 }).toEqual(['Chapter 1.cbz', 'Chapter 2.cbz', 'pullwave.json']);
    });

    test('cancels the downloads of the mangas picked in the window of MANAGE after asking, deleting their pages', async () => {
        fake.imageDelayMs = 4000;
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        await downloadSeason(session.page);
        await session.page.getByRole('button', { name: /^DOWNLOADS \(\d+\)$/ }).click();
        const jobs = session.page.getByTestId('manga-job');
        await expect(jobs.getByText('Downloading', { exact: true })).toHaveCount(2);

        await session.page.getByRole('button', { name: 'MANAGE' }).click();
        const manage = session.page.getByRole('dialog', { name: 'Manage downloads' });
        await expect(manage.getByRole('button', { name: 'CANCEL SELECTED' })).toBeDisabled();
        await manage.getByRole('checkbox', { name: 'Select all' }).check();
        await manage.getByRole('button', { name: 'CANCEL SELECTED' }).click();
        await answerConfirm(session.page, 'Cancel the downloads of the selected mangas?', 'BACK');
        await expect(jobs.getByText('Downloading', { exact: true })).toHaveCount(2);

        await manage.getByRole('button', { name: 'CANCEL SELECTED' }).click();
        await expect(session.page.getByRole('dialog', { name: 'Cancel the downloads of the selected mangas?' }).getByText('Every chapter of them that is downloading, waiting or paused stops. You can start them again later.')).toBeVisible();
        await answerConfirm(session.page, 'Cancel the downloads of the selected mangas?', 'CANCEL SELECTED');

        await expect(manage.getByText('No downloads to manage.')).toBeVisible();
        await manage.getByRole('button', { name: 'CLOSE' }).click();
        await expect(jobs.getByText('Cancelled', { exact: true })).toHaveCount(2);
        await expect(jobs.getByRole('button', { name: 'RETRY' })).toHaveCount(2);
        await expect(session.page.getByRole('button', { name: 'MANAGE' })).toHaveCount(0);
        await expect.poll(() => {
            return existsSync(join(mangaFolder(), 'One Piece')) ? readdirSync(join(mangaFolder(), 'One Piece')) : [];
        }).toEqual([]);
    });

    test('tries a chapter whose pages the server cannot give three times, then shows why and lets it be retried', async () => {
        fake.failingChapters.add(101);
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        await downloadSeason(session.page);
        await session.page.getByRole('button', { name: /^DOWNLOADS \(\d+\)$/ }).click();
        const job = session.page.getByTestId('manga-job').filter({ hasText: 'Romance Dawn' });
        await expect(job.getByText('Failed', { exact: true })).toBeVisible({ timeout: 20000 });
        await expect(job.getByRole('alert')).toHaveText('The site or the extension reported an error.');
        const failure = job.getByRole('alert').getByRole('button', { name: 'The site or the extension reported an error.' });
        await expect(failure).toHaveAttribute('title', 'Click to see the technical error');
        await failure.click();
        const dialog = session.page.getByRole('dialog', { name: 'ERROR DETAILS' });
        await expect(dialog).toBeVisible();
        await expect(dialog.getByTestId('error-message')).toContainText('The source could not give the pages');
        await expect(dialog.locator('.error-details__row').filter({ hasText: /^Code/ }).locator('dd')).toHaveText('API_ERROR');
        await expect(dialog.locator('.error-details__row').filter({ hasText: 'What was being done' }).locator('dd')).toHaveText('GraphQL fetchChapterPages');
        await expect(dialog.locator('.error-details__row').filter({ hasText: 'Address' }).locator('dd')).toHaveText(/\/api\/graphql$/);
        await expect(dialog.locator('.error-details__row').filter({ hasText: 'HTTP status' }).locator('dd')).toHaveText('200');
        await expect(dialog.getByTestId('error-stack')).toBeVisible();
        await dialog.getByRole('button', { name: 'COPY' }).click();
        await expect(session.page.locator('.toast').filter({ hasText: 'Technical error copied.' })).toBeVisible();
        const copied = await session.app.evaluate(({ clipboard }) => {
            return clipboard.readText();
        });
        expect(copied).toContain('The source could not give the pages');
        expect(copied).not.toContain('API_ERROR');
        await expect(dialog).toBeVisible();
        await dialog.getByRole('button', { name: 'CLOSE' }).click();
        await expect(dialog).toHaveCount(0);
        expect(
            fake.graphqlRequests('fetchChapterPages').filter((item) => {
                return item.variables?.['chapterId'] === 101;
            })
        ).toHaveLength(3);
        expect(existsSync(join(mangaFolder(), 'One Piece', 'Chapter 1.cbz'))).toBe(false);

        fake.failingChapters.clear();
        await job.getByRole('button', { name: 'RETRY' }).click();
        await expect(session.page.locator('.toast').filter({ hasText: 'Download complete: ' }).first()).toBeVisible({ timeout: 20000 });
        await expect.poll(() => {return existsSync(join(mangaFolder(), 'One Piece', 'Chapter 1.cbz'))}).toBe(true);
    });

    test('pauses a download and goes on from where it was', async () => {
        fake.imageDelayMs = 400;
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        await downloadSeason(session.page);
        await session.page.getByRole('button', { name: /^DOWNLOADS \(\d+\)$/ }).click();
        const job = session.page.getByTestId('manga-job').filter({ hasText: 'Romance Dawn' });
        await job.getByRole('button', { name: 'PAUSE' }).click();
        await expect(job.getByText('Paused', { exact: true })).toBeVisible();
        expect(existsSync(join(mangaFolder(), 'One Piece', 'Chapter 1.cbz'))).toBe(false);
        await job.getByRole('button', { name: 'RESUME' }).click();
        await expect(session.page.locator('.toast').filter({ hasText: 'Download complete: ' }).first()).toBeVisible({ timeout: 20000 });
        await expect.poll(() => {return existsSync(join(mangaFolder(), 'One Piece', 'Chapter 1.cbz'))}).toBe(true);
        await expect.poll(() => {return readdirSync(join(mangaFolder(), 'One Piece')).sort()}).toEqual(['Chapter 1.cbz', 'Chapter 2.cbz', 'pullwave.json']);
    });

    test('keeps the paused chapters when the app is closed, and goes on with them at the same place', async () => {
        fake.imageDelayMs = 400;
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        await downloadSeason(session.page);
        await session.page.getByRole('button', { name: /^DOWNLOADS \(\d+\)$/ }).click();
        await session.page.getByRole('button', { name: 'PAUSE ALL' }).click();
        await expect(session.page.getByTestId('manga-job').getByText('Paused', { exact: true })).toHaveCount(2);
        await session.app.close();

        session = await launch();
        await openManga(session.page);
        await goTo(session.page, 'LIBRARY');
        await session.page.getByRole('button', { name: /^DOWNLOADS \(\d+\)$/ }).click();
        const jobs = session.page.getByTestId('manga-job');
        await expect(jobs.getByText('Paused', { exact: true })).toHaveCount(2);
        await expect(jobs.getByRole('button', { name: 'CANCEL' })).toHaveCount(2);
        await session.page.getByRole('button', { name: 'RESUME ALL' }).click();
        await expect(session.page.locator('.toast').filter({ hasText: 'Download complete: ' }).first()).toBeVisible({ timeout: 20000 });
        await expect.poll(() => {return readdirSync(join(mangaFolder(), 'One Piece')).sort()}, { timeout: 20000 }).toEqual(['Chapter 1.cbz', 'Chapter 2.cbz', 'pullwave.json']);
    });

    test('cancels from the library a chapter that was paused when the app was closed, deleting its pages', async () => {
        fake.imageDelayMs = 400;
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        await downloadSeason(session.page);
        await session.page.getByRole('button', { name: /^DOWNLOADS \(\d+\)$/ }).click();
        await session.page.getByRole('button', { name: 'PAUSE ALL' }).click();
        await expect(session.page.getByTestId('manga-job').getByText('Paused', { exact: true })).toHaveCount(2);
        await session.app.close();

        session = await launch();
        await openManga(session.page);
        await goTo(session.page, 'LIBRARY');
        await session.page.getByTestId('manga-entry').getByRole('button', { name: 'Open: One Piece' }).click();
        const row = session.page.getByTestId('manga-chapter').filter({ hasText: 'Romance Dawn' });
        await expect(row.getByText('Paused', { exact: true })).toBeVisible();
        await expect(row.getByRole('button', { name: 'RESUME: Romance Dawn' })).toBeVisible();
        await row.getByRole('button', { name: 'CANCEL: Romance Dawn' }).click();
        await answerConfirm(session.page, 'Cancel this download?', 'CANCEL');
        await expect(row.getByRole('button', { name: 'RETRY: Romance Dawn' })).toBeVisible();
        await expect(row.getByRole('button', { name: 'RESUME: Romance Dawn' })).toHaveCount(0);
        await expect.poll(() => {
            return readdirSync(join(mangaFolder(), 'One Piece')).filter((name) => {
                return name.startsWith('Chapter 1');
            });
        }).toEqual([]);
    });

    test('removes the download of a chapter, which stays as not downloaded, and a manga with its folder', async () => {
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        await downloadSeason(session.page);
        await expect(session.page.getByRole('button', { name: 'DOWNLOADS (0)' })).toBeVisible({ timeout: 30000 });
        await session.page.getByRole('button', { name: '← BACK' }).click();
        await expect(session.page.getByText('2 of 2 downloaded')).toBeVisible({ timeout: 30000 });
        await session.page.getByRole('button', { name: 'Open: One Piece' }).click();
        await session.page.getByRole('button', { name: 'Remove download: Romance Dawn' }).click();
        await answerConfirm(session.page, 'Remove the download of "Romance Dawn"?', 'REMOVE');
        await expect.poll(() => {return existsSync(join(mangaFolder(), 'One Piece', 'Chapter 1.cbz'))}).toBe(false);
        const first = session.page.getByTestId('manga-chapter').filter({ hasText: 'Romance Dawn' });
        await expect(first.getByText('Not downloaded')).toBeVisible();
        await expect(first.getByRole('button', { name: /^Remove download/ })).toHaveCount(0);
        await session.page.getByRole('button', { name: '← BACK' }).click();
        await expect(session.page.getByText('1 of 2 downloaded')).toBeVisible();
        await expect.poll(() => {return existsSync(join(mangaFolder(), 'One Piece', 'Chapter 1.cbz'))}).toBe(false);
        expect(existsSync(join(mangaFolder(), 'One Piece', 'Chapter 2.cbz'))).toBe(true);

        await session.page.getByRole('button', { name: 'REMOVE: One Piece' }).click();
        await expect(session.page.getByRole('dialog', { name: 'Remove "One Piece"?' })).toBeVisible();
        await session.page.getByRole('dialog').getByRole('button', { name: 'REMOVE', exact: true }).click();
        await expect(session.page.getByText('Your library is empty.')).toBeVisible();
        await expect.poll(() => {return existsSync(join(mangaFolder(), 'One Piece'))}).toBe(false);
    });

    test('remembers the chapter and the page where the reading stopped, marks chapters as read, and starts every page at the top', async () => {
        fake.pagesArePicture = true;
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        await expect(session.page.getByRole('button', { name: 'START READING' })).toBeVisible();
        await session.page.getByRole('button', { name: 'READ: The Great Race', exact: true }).click();
        const reader = session.page.getByRole('region', { name: 'Reader' });
        await session.page.keyboard.press('ArrowRight');
        await expect(reader.getByText('2 / 3')).toBeVisible();
        await session.page.keyboard.press('Escape');
        await expect(reader).toHaveCount(0);

        await expect.poll(() => {return session.page.locator('.app__main').evaluate((element) => {return element.scrollTop})}).toBe(0);
        await expect(session.page.getByTestId('manga-chapter').filter({ hasText: 'The Great Race' })).toContainText('left on page 2');
        await session.page.getByRole('button', { name: 'CONTINUE READING' }).click();
        await expect(reader.getByText('One Piece · The Great Race')).toBeVisible();
        await expect(reader.getByText('2 / 3')).toBeVisible();
        await session.page.keyboard.press('ArrowRight');
        await expect(reader.getByText('3 / 3')).toBeVisible();
        await session.page.keyboard.press('Escape');
        const great = session.page.getByTestId('manga-chapter').filter({ hasText: 'The Great Race' });
        await expect(great.getByRole('img', { name: 'Read' })).toHaveText('✓Read');
        await expect(great).toHaveClass(/history__item--watched/);
        await expect(great.getByRole('button', { name: 'Mark as not read: The Great Race' })).toHaveAttribute('aria-pressed', 'true');

        await session.page.getByRole('button', { name: 'Mark as read: Romance Dawn' }).click();
        await expect(session.page.getByRole('button', { name: 'MARK ALL AS NOT READ' })).toBeVisible();
        await session.page.getByRole('button', { name: 'MARK ALL AS NOT READ' }).click();
        await expect(session.page.getByRole('img', { name: 'Read' })).toHaveCount(0);

        await session.page.getByRole('button', { name: 'MARK ALL AS READ' }).click();
        await session.app.close();
        session = await launch();
        await openManga(session.page);
        await goTo(session.page, 'LIBRARY');
        await session.page.getByRole('button', { name: 'Open: One Piece', exact: true }).click();
        await expect(session.page.getByRole('img', { name: 'Read' })).toHaveCount(2);
    });

    test('stamps a chapter read to its end in the scroll once, and not again at the start of the next chapter', async () => {
        fake.pagesArePicture = true;
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        await session.page.getByRole('button', { name: 'READ: Romance Dawn', exact: true }).click();
        const reader = session.page.getByRole('region', { name: 'Reader' });
        await reader.getByRole('button', { name: 'READER SETTINGS' }).click();
        await reader.getByLabel('Reading mode').selectOption('vertical');
        await reader.getByRole('button', { name: 'READER SETTINGS' }).click({ force: true });
        const stamp = session.page.getByTestId('reader-complete');
        await expect(stamp).toHaveCount(0);
        await reader.getByTestId('reader-zone-end').scrollIntoViewIfNeeded();
        await expect(stamp).toHaveText('CHAPTER COMPLETE');
        await expect(stamp).toHaveCount(1);
        await reader.getByTestId('reader-zone-end').getByRole('button', { name: 'GO TO THE NEXT CHAPTER' }).click();
        await expect(reader.getByText('One Piece · The Great Race')).toBeVisible();
        await expect(reader.getByText('1 / 3')).toBeVisible();
        await session.page.waitForTimeout(1000);
        await expect(stamp).toHaveCount(0);
    });

    test('continues in the chapter the manga was last read in, on the page it was left on, even when the chapter is marked as read', async () => {
        fake.pagesArePicture = true;
        fake.pageTotal = 10;
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        const reader = session.page.getByRole('region', { name: 'Reader' });
        const row = session.page.getByRole('button', { name: 'READ: Romance Dawn', exact: true });
        const openedChapter = reader.getByText(/One Piece · /);

        await session.page.getByRole('button', { name: 'Mark as read: Romance Dawn' }).click();
        await row.click();
        await expect(reader.getByText('1 / 10')).toBeVisible();
        await session.page.keyboard.press('ArrowRight');
        await session.page.keyboard.press('ArrowRight');
        await expect(reader.getByText('3 / 10')).toBeVisible();
        await session.page.keyboard.press('Escape');

        await row.click();
        await expect(reader.getByText('3 / 10')).toBeVisible();
        await expect(openedChapter).toHaveText('One Piece · Romance Dawn');
        await session.page.keyboard.press('Escape');
        await session.page.getByRole('button', { name: 'CONTINUE READING' }).click();
        await expect(openedChapter).toHaveText('One Piece · Romance Dawn');
        await expect(reader.getByText('3 / 10')).toBeVisible();

        await session.page.keyboard.press('End');
        await expect(reader.getByText('10 / 10')).toBeVisible();
        await session.page.keyboard.press('Escape');
        await session.page.getByRole('button', { name: 'CONTINUE READING' }).click();
        await expect(openedChapter).toHaveText('One Piece · Romance Dawn');
        await expect(reader.getByText('10 / 10')).toBeVisible();
        await session.page.keyboard.press('Escape');
        await row.click();
        await expect(reader.getByText('1 / 10')).toBeVisible();

        await session.page.keyboard.press('Escape');
        await session.page.getByRole('button', { name: 'READ: The Great Race', exact: true }).click();
        await session.page.keyboard.press('ArrowRight');
        await expect(reader.getByText('2 / 10')).toBeVisible();
        await session.page.keyboard.press('Escape');
        await session.page.getByRole('button', { name: 'CONTINUE READING' }).click();
        await expect(openedChapter).toHaveText('One Piece · The Great Race');
        await expect(reader.getByText('2 / 10')).toBeVisible();
    });

    test('holds the place of every page with a block that says it is loading, and gives it to the picture when it arrives', async () => {
        fake.pagesArePicture = true;
        fake.imageDelayMs = 1200;
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        await session.page.getByRole('button', { name: 'READ: Romance Dawn', exact: true }).click();
        const reader = session.page.getByRole('region', { name: 'Reader' });
        await reader.getByRole('button', { name: 'READER SETTINGS' }).click();
        await reader.getByLabel('Reading mode').selectOption('webtoon');
        await reader.getByRole('button', { name: 'READER SETTINGS' }).click({ force: true });

        const blocks = reader.locator('.reader__loading-page');
        await expect(blocks).toHaveCount(3);
        await expect(blocks.nth(0)).toHaveText('Loading page 1…');
        await expect(blocks.nth(2)).toHaveText('Loading page 3…');
        await expect(reader.locator('.reader__img--pending')).toHaveCount(3);
        const box = await blocks.nth(0).boundingBox();
        expect(box!.height).toBeGreaterThan(300);

        const pictures = reader.locator('.reader__img--pending');
        for (const index of [0, 1, 2]) {
            const blockBox = await blocks.nth(index).boundingBox();
            const pictureBox = await pictures.nth(index).boundingBox();
            expect(Math.abs(pictureBox!.y - blockBox!.y)).toBeLessThanOrEqual(1);
        }

        await expect(blocks).toHaveCount(0, { timeout: 15000 });
        await expect(reader.locator('.reader__img--pending')).toHaveCount(0);
        await expect(reader.locator('img[data-page]')).toHaveCount(3);
    });

    test('switches the chapter by itself when the user scrolls through the zone between chapters, in both directions', async () => {
        fake.pagesArePicture = true;
        fake.pageTotal = 4;
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        const reader = session.page.getByRole('region', { name: 'Reader' });
        const area = session.page.locator('.app__main');
        const title = reader.locator('.reader__title');
        await session.page.getByRole('button', { name: 'READ: Romance Dawn', exact: true }).click();
        await reader.getByRole('button', { name: 'READER SETTINGS' }).click();
        await reader.getByLabel('Reading mode').selectOption('webtoon');
        await reader.getByRole('button', { name: 'READER SETTINGS' }).click({ force: true });
        await expect(reader.getByRole('img')).toHaveCount(4);
        await expect(reader.locator('img[data-page="0"]')).toHaveCount(1);
        await expect(title).toHaveText('One Piece · Romance Dawn');

        const bar = session.page.locator('.reader__bar');
        const firstPage = reader.getByRole('img').first();
        await expect.poll(async () => {
            const top = (await firstPage.boundingBox())!.y;
            const barBottom = (await bar.boundingBox())!.y + (await bar.boundingBox())!.height;
            return top >= barBottom - 1 && top <= barBottom + 24;
        }).toBe(true);
        const startZone = reader.getByTestId('reader-zone-start');
        const zoneAboveBar = async (): Promise<boolean> => {
            const zone = (await startZone.boundingBox())!;
            const barBox = (await bar.boundingBox())!;
            return zone.y + zone.height <= barBox.y + barBox.height + 1;
        };
        expect(await zoneAboveBar()).toBe(true);

        await area.evaluate((element) => {element.scrollTop = element.scrollHeight});
        await expect(reader.getByTestId('reader-zone-end')).toBeInViewport();
        await expect(reader.getByTestId('reader-zone-end').getByText('The Great Race', { exact: true })).toBeVisible();
        await expect(title).toHaveText('One Piece · The Great Race', { timeout: 10000 });
        await expect(reader.getByRole('img')).toHaveCount(4);
        expect(fake.graphqlRequests('fetchChapterPages').map((item) => {return item.variables?.['chapterId']})).toEqual([101, 102]);
        await expect.poll(zoneAboveBar).toBe(true);

        await area.evaluate((element) => {element.scrollTop = 0});
        await expect(title).toHaveText('One Piece · Romance Dawn', { timeout: 10000 });
        await expect(reader.getByText('4 / 4')).toBeVisible();
        await expect(reader.getByTestId('reader-zone-end')).not.toBeInViewport();
    });

    async function openWebtoon(): Promise<{ reader: Locator; area: Locator; title: Locator }> {
        fake.pagesArePicture = true;
        fake.pageTotal = 4;
        session = await launch();
        await makeTheWindowTall(session.page);
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        const reader = session.page.getByRole('region', { name: 'Reader' });
        await session.page.getByRole('button', { name: 'READ: Romance Dawn', exact: true }).click();
        await reader.getByRole('button', { name: 'READER SETTINGS' }).click();
        await reader.getByLabel('Reading mode').selectOption('webtoon');
        await reader.getByRole('button', { name: 'READER SETTINGS' }).click({ force: true });
        await expect(reader.getByRole('img')).toHaveCount(4);
        return { reader, area: session.page.locator('.app__main'), title: reader.locator('.reader__title') };
    }

    async function webtoonColumnLayout(reader: Locator): Promise<WebtoonColumnLayout> {
        return reader.getByTestId('reader-scroll').evaluate((column): WebtoonColumnLayout => {
            const room = column.parentElement!.getBoundingClientRect();
            const box = column.getBoundingClientRect();
            const pages = Array.from(column.querySelectorAll('img[data-page]'));
            return {
                roomWidth: room.width,
                columnWidth: box.width,
                columnInnerWidth: column.clientWidth,
                leftGap: box.left - room.left,
                rightGap: room.right - box.right,
                pageWidths: pages.map((page) => {
                    return page.getBoundingClientRect().width;
                })
            };
        });
    }

    test('keeps the webtoon in a column of at most 938 pixels in the middle, standing up and lying down, and as wide as the room when there is less', async () => {
        const { reader } = await openWebtoon();
        const column = reader.getByTestId('reader-scroll');
        await expect(column).toHaveClass(/reader__scroll--webtoon/);

        const standing = await webtoonColumnLayout(reader);
        expect(standing.roomWidth).toBe(938);
        expect(standing.columnWidth).toBe(938);
        expect(standing.columnWidth).toBe(await reader.locator('.reader__bar').evaluate((bar) => { return bar.getBoundingClientRect().width; }));
        expect(standing.columnInnerWidth).toBe(936);
        expect(standing.leftGap).toBe(0);
        expect(standing.rightGap).toBe(0);
        expect(standing.pageWidths).toEqual([936, 936, 936, 936]);

        await session.page.setViewportSize({ width: 1920, height: 1080 });
        await expect
            .poll(async () => {
                return (await webtoonColumnLayout(reader)).roomWidth;
            })
            .toBeGreaterThan(standing.roomWidth);
        const lying = await webtoonColumnLayout(reader);
        expect(lying.columnWidth).toBe(938);
        expect(lying.columnInnerWidth).toBe(936);
        expect(Math.abs(lying.leftGap - lying.rightGap)).toBeLessThanOrEqual(1);
        expect(lying.leftGap).toBeGreaterThan(0);
        expect(lying.pageWidths).toEqual([936, 936, 936, 936]);

        await session.page.setViewportSize({ width: 700, height: 1080 });
        await expect
            .poll(async () => {
                return (await webtoonColumnLayout(reader)).roomWidth;
            })
            .toBeLessThan(938);
        const narrow = await webtoonColumnLayout(reader);
        expect(narrow.columnWidth).toBe(narrow.roomWidth);
        expect(narrow.leftGap).toBe(0);
        expect(narrow.rightGap).toBe(0);
        expect(narrow.pageWidths).toEqual(Array.from({ length: 4 }, () => {
            return narrow.columnInnerWidth;
        }));
        expect(narrow.columnInnerWidth).toBe(narrow.roomWidth - 2);

        await session.page.setViewportSize({ width: 1920, height: 1080 });
        await reader.getByRole('button', { name: 'READER SETTINGS' }).click();
        await reader.getByLabel('Reading mode').selectOption('vertical');
        await reader.getByRole('button', { name: 'READER SETTINGS' }).click({ force: true });
        await expect(column).toHaveClass(/reader__scroll--vertical/);
        const vertical = await webtoonColumnLayout(reader);
        expect(vertical.roomWidth).toBe(lying.roomWidth);
        expect(vertical.columnWidth).toBe(vertical.roomWidth);
        expect(vertical.leftGap).toBe(0);
        expect(vertical.rightGap).toBe(0);
    });

    async function fullscreenReaderLayout(reader: Locator): Promise<FullscreenReaderLayout> {
        return reader.getByTestId('reader-scroll').evaluate((column): FullscreenReaderLayout => {
            const area = column.closest('.app__main')!;
            const bar = area.querySelector('.reader__bar')!;
            const areaBox = area.getBoundingClientRect();
            const areaStyle = getComputedStyle(area);
            const columnBox = column.getBoundingClientRect();
            const columnStyle = getComputedStyle(column);
            const barBox = bar.getBoundingClientRect();
            const barStyle = getComputedStyle(bar);
            return {
                areaWidth: areaBox.width,
                areaClientWidth: area.clientWidth,
                areaPaddingLeft: parseFloat(areaStyle.paddingLeft),
                areaPaddingRight: parseFloat(areaStyle.paddingRight),
                columnLeft: columnBox.left - areaBox.left,
                columnWidth: columnBox.width,
                columnBorderLeft: parseFloat(columnStyle.borderLeftWidth),
                columnBorderRight: parseFloat(columnStyle.borderRightWidth),
                columnPaddingLeft: parseFloat(columnStyle.paddingLeft),
                columnPaddingRight: parseFloat(columnStyle.paddingRight),
                pageWidths: Array.from(column.querySelectorAll('img[data-page]')).map((page) => {
                    return page.getBoundingClientRect().width;
                }),
                barLeft: barBox.left - areaBox.left,
                barWidth: barBox.width,
                barPaddingLeft: parseFloat(barStyle.paddingLeft),
                barPaddingRight: parseFloat(barStyle.paddingRight)
            };
        });
    }

    test('fills the whole width with the pages of the webtoon and of the vertical scroll in fullscreen on a screen standing up, and keeps the room and the cap lying down', async () => {
        const { reader, area } = await openWebtoon();
        const column = reader.getByTestId('reader-scroll');
        await reader.getByRole('img').nth(1).dblclick();
        await expect(column).toHaveAttribute('data-fullscreen', 'true');

        await expect.poll(async () => {
            return (await fullscreenReaderLayout(reader)).columnWidth;
        }).toBe(1070);
        const webtoon = await fullscreenReaderLayout(reader);
        expect(webtoon).toEqual({
            areaWidth: 1080,
            areaClientWidth: 1070,
            areaPaddingLeft: 0,
            areaPaddingRight: 0,
            columnLeft: 0,
            columnWidth: 1070,
            columnBorderLeft: 0,
            columnBorderRight: 0,
            columnPaddingLeft: 0,
            columnPaddingRight: 0,
            pageWidths: [1070, 1070, 1070, 1070],
            barLeft: 0,
            barWidth: 1070,
            barPaddingLeft: 12,
            barPaddingRight: 12
        });

        await reader.getByRole('button', { name: 'READER SETTINGS' }).click();
        await reader.getByLabel('Reading mode').selectOption('vertical');
        await reader.getByRole('button', { name: 'READER SETTINGS' }).click({ force: true });
        await expect(column).toHaveClass(/reader__scroll--vertical/);
        await expect(column).toHaveAttribute('data-fullscreen', 'true');
        const vertical = await fullscreenReaderLayout(reader);
        expect(vertical).toEqual(webtoon);

        await reader.getByRole('button', { name: 'READER SETTINGS' }).click();
        await reader.getByLabel('Reading mode').selectOption('webtoon');
        await reader.getByRole('button', { name: 'READER SETTINGS' }).click({ force: true });
        await expect(column).toHaveClass(/reader__scroll--webtoon/);
        await session.page.setViewportSize({ width: 1920, height: 1080 });
        await expect.poll(async () => {
            return (await fullscreenReaderLayout(reader)).areaWidth;
        }).toBe(1920);
        await expect(column).toHaveAttribute('data-fullscreen', 'true');
        const lying = await fullscreenReaderLayout(reader);
        expect(lying.areaPaddingLeft).toBe(284);
        expect(lying.areaPaddingRight).toBe(284);
        expect(lying.columnWidth).toBe(938);
        expect(lying.columnBorderLeft).toBe(1);
        expect(lying.columnBorderRight).toBe(1);
        expect(lying.pageWidths).toEqual([936, 936, 936, 936]);
        expect(lying.barPaddingLeft).toBe(0);
        expect(lying.barPaddingRight).toBe(0);
        const room = lying.areaClientWidth - lying.areaPaddingLeft - lying.areaPaddingRight;
        expect(Math.abs(lying.columnLeft - (lying.areaPaddingLeft + (room - lying.columnWidth) / 2))).toBeLessThanOrEqual(1);

        await makeTheWindowTall(session.page);
        await column.dblclick();
        await expect(column).toHaveAttribute('data-fullscreen', 'false');
        await expect.poll(async () => {
            return (await webtoonColumnLayout(reader)).columnWidth;
        }).toBe(938);
        const out = await webtoonColumnLayout(reader);
        expect(out).toEqual({ roomWidth: 938, columnWidth: 938, columnInnerWidth: 936, leftGap: 0, rightGap: 0, pageWidths: [936, 936, 936, 936] });
        expect(await area.evaluate((element) => {
            return getComputedStyle(element).paddingLeft;
        })).toBe('24px');
    });

    async function twoFrames(): Promise<void> {
        await session.page.evaluate(async () => {
            for (let frame = 0; frame < 2; frame += 1) {
                await new Promise<number>((resolve) => {
                    return requestAnimationFrame(resolve);
                });
            }
        });
    }

    async function readingSpot(area: Locator): Promise<ReadingSpot | null> {
        return area.evaluate((element): ReadingSpot | null => {
            const middle = element.getBoundingClientRect().top + element.clientHeight / 2;
            const page = Array.from(element.querySelectorAll<HTMLElement>('img[data-page]')).find((picture) => {
                return picture.getBoundingClientRect().bottom > middle;
            });
            if (page === undefined) {
                return null;
            }
            const box = page.getBoundingClientRect();
            return { page: Number(page.dataset['page']), share: Math.round(((middle - box.top) / box.height) * 100) / 100 };
        });
    }

    for (const mode of ['webtoon', 'vertical'] as const) {
        test(`keeps the same reading spot when the ${mode} reader goes in and out of fullscreen`, async () => {
            const { reader, area } = await openWebtoon();
            const column = reader.getByTestId('reader-scroll');
            await reader.getByRole('button', { name: 'READER SETTINGS' }).click();
            await reader.getByLabel('Reading mode').selectOption(mode);
            await reader.getByRole('button', { name: 'READER SETTINGS' }).click({ force: true });
            await expect(column).toHaveClass(new RegExp(`reader__scroll--${mode}`));
            await area.evaluate((element) => {
                const third = element.querySelector<HTMLElement>('img[data-page="2"]')!.getBoundingClientRect();
                element.scrollTop += third.top + third.height * 0.4 - (element.getBoundingClientRect().top + element.clientHeight / 2);
            });
            const before = { page: 2, share: 0.4 };
            expect(await readingSpot(area)).toEqual(before);

            const enter = async (spot: ReadingSpot): Promise<void> => {
                await column.dblclick();
                await expect(column).toHaveAttribute('data-fullscreen', 'true');
                await expect.poll(async () => {
                    return (await fullscreenReaderLayout(reader)).columnWidth;
                }).toBe(1070);
                await expect.poll(async () => {
                    return readingSpot(area);
                }).toEqual(spot);
            };
            const leave = async (how: () => Promise<void>, spot: ReadingSpot): Promise<void> => {
                await how();
                await expect(column).toHaveAttribute('data-fullscreen', 'false');
                await expect.poll(async () => {
                    return (await webtoonColumnLayout(reader)).columnWidth;
                }).toBe(938);
                await expect.poll(async () => {
                    return readingSpot(area);
                }).toEqual(spot);
            };

            await enter(before);
            await leave(async () => {
                await column.dblclick();
            }, before);
            await enter(before);
            await area.evaluate((element) => {
                window.dispatchEvent(new WheelEvent('wheel'));
                const fourth = element.querySelector<HTMLElement>('img[data-page="3"]')!.getBoundingClientRect();
                element.scrollTop += fourth.top + fourth.height * 0.25 - (element.getBoundingClientRect().top + element.clientHeight / 2);
            });
            const moved = { page: 3, share: 0.25 };
            await expect.poll(async () => {
                return readingSpot(area);
            }).toEqual(moved);
            await twoFrames();
            await leave(async () => {
                await session.page.keyboard.press('Escape');
            }, moved);
            await expect(reader).toBeVisible();
        });
    }

    for (const mode of ['webtoon', 'vertical'] as const) {
        test(`keeps the same reading spot when the window changes the width of the ${mode} reader`, async () => {
            const { reader, area } = await openWebtoon();
            const column = reader.getByTestId('reader-scroll');
            await reader.getByRole('button', { name: 'READER SETTINGS' }).click();
            await reader.getByLabel('Reading mode').selectOption(mode);
            await reader.getByRole('button', { name: 'READER SETTINGS' }).click({ force: true });
            await expect(column).toHaveClass(new RegExp(`reader__scroll--${mode}`));
            await session.page.setViewportSize({ width: 1920, height: 1080 });
            await expect.poll(async () => {
                return (await webtoonColumnLayout(reader)).roomWidth;
            }).toBeGreaterThan(938);
            await area.evaluate((element) => {
                window.dispatchEvent(new WheelEvent('wheel'));
                const third = element.querySelector<HTMLElement>('img[data-page="2"]')!.getBoundingClientRect();
                element.scrollTop += third.top + third.height * 0.4 - (element.getBoundingClientRect().top + element.clientHeight / 2);
            });
            const spot = { page: 2, share: 0.4 };
            await expect.poll(async () => {
                return readingSpot(area);
            }).toEqual(spot);
            await twoFrames();
            const sizes = [
                { width: 700, height: 1080 },
                { width: 1920, height: 1080 },
                { width: 1366, height: 900 },
                { width: 1080, height: 1850 }
            ];
            for (const size of sizes) {
                await session.page.setViewportSize(size);
                await expect.poll(async () => {
                    return readingSpot(area);
                }).toEqual(spot);
            }
        });
    }

    test('puts the reader in fullscreen with a double click on the pages, and leaves it with another or with Escape, without closing the reader', async () => {
        const { reader } = await openWebtoon();
        const fullscreenOf = async (): Promise<string | null> => {
            return session.page.evaluate(() => {
                return document.fullscreenElement === null ? null : document.fullscreenElement.className;
            });
        };
        await reader.getByRole('img').nth(1).dblclick();
        await expect.poll(fullscreenOf).toContain('app__main');
        await expect(reader.getByTestId('reader-scroll')).toHaveAttribute('data-fullscreen', 'true');
        await expect(reader.locator('.reader__bar')).toBeVisible();
        await reader.getByRole('button', { name: 'NEXT CHAPTER', exact: true }).click();
        await expect(reader.locator('.reader__title')).toHaveText('One Piece · The Great Race');
        await expect(reader.locator('.reader__loading-page[data-page="0"]')).toHaveCount(0);
        await expect(reader.locator('img[data-page="0"]')).toBeVisible();
        await expect.poll(fullscreenOf).toContain('app__main');
        await expect(reader.getByTestId('reader-scroll')).toHaveAttribute('data-fullscreen', 'true');

        await reader.getByTestId('reader-scroll').dblclick();
        await expect.poll(fullscreenOf).toBeNull();
        await expect(reader.getByTestId('reader-scroll')).toHaveAttribute('data-fullscreen', 'false');

        await reader.getByRole('img').nth(0).dblclick();
        await expect.poll(fullscreenOf).toContain('app__main');
        await session.page.keyboard.press('Escape');
        await expect.poll(fullscreenOf).toBeNull();
        await expect(reader).toBeVisible();
        await expect(reader.getByTestId('reader-scroll')).toHaveAttribute('data-fullscreen', 'false');

        await session.page.waitForTimeout(700);
        await session.page.keyboard.press('Escape');
        await expect(reader).toHaveCount(0);
    });

    test('hides the top bar after 5 seconds in fullscreen, shows it on hover, and hides it again after leaving', async () => {
        const { reader } = await openWebtoon();
        const bar = reader.locator('.reader__bar');
        await expect(bar).toHaveAttribute('data-hidden', 'false');

        await session.page.mouse.move(400, 500);
        await reader.getByRole('img').nth(1).dblclick();
        await expect(reader.getByTestId('reader-scroll')).toHaveAttribute('data-fullscreen', 'true');
        await expect(bar).toHaveAttribute('data-hidden', 'false');

        await expect(bar).toHaveAttribute('data-hidden', 'true', { timeout: 8000 });
        await expect
            .poll(() => {
                return bar.evaluate((element) => {
                    const style = getComputedStyle(element);
                    return { opacity: style.opacity, pointerEvents: style.pointerEvents };
                });
            })
            .toEqual({ opacity: '0', pointerEvents: 'none' });

        await session.page.mouse.move(420, 520);
        await expect(bar).toHaveAttribute('data-hidden', 'true');

        await session.page.mouse.move(420, 16);
        await expect(bar).toHaveAttribute('data-hidden', 'false');
        await expect
            .poll(() => {
                return bar.evaluate((element) => {
                    const style = getComputedStyle(element);
                    return { opacity: style.opacity, pointerEvents: style.pointerEvents };
                });
            })
            .toEqual({ opacity: '1', pointerEvents: 'auto' });

        await session.page.mouse.move(420, 520);
        await expect(bar).toHaveAttribute('data-hidden', 'true', { timeout: 8000 });

        await session.page.keyboard.press('Escape');
        await expect(reader.getByTestId('reader-scroll')).toHaveAttribute('data-fullscreen', 'false');
        await expect(bar).toHaveAttribute('data-hidden', 'false');
        await expect
            .poll(() => {
                return bar.evaluate((element) => {
                    return getComputedStyle(element).opacity;
                });
            })
            .toBe('1');
    });

    test('hides the cursor after 5 seconds in fullscreen, keeps it visible while hovering the bar, shows it again when moving the mouse anywhere, and restores it when leaving fullscreen', async () => {
        const { reader } = await openWebtoon();
        const bar = reader.locator('.reader__bar');
        const cursorsOf = async (): Promise<{ area: string; scroll: string; button: string }> => {
            return reader.evaluate((element) => {
                const area = element.closest('.app__main');
                const scroll = element.querySelector('.reader__scroll');
                const button = element.querySelector('.reader__auto');
                if (area === null || scroll === null || button === null) {
                    throw new Error('Expected .app__main, .reader__scroll, and .reader__auto to be present');
                }
                return {
                    area: getComputedStyle(area).cursor,
                    scroll: getComputedStyle(scroll).cursor,
                    button: getComputedStyle(button).cursor
                };
            });
        };

        await expect(reader).toHaveAttribute('data-cursor-hidden', 'false');
        expect(await cursorsOf()).toEqual({ area: 'default', scroll: 'default', button: 'pointer' });

        await session.page.mouse.move(400, 500);
        await reader.getByRole('img').nth(1).dblclick();
        await expect(reader.getByTestId('reader-scroll')).toHaveAttribute('data-fullscreen', 'true');
        await expect(reader).toHaveAttribute('data-cursor-hidden', 'false');

        await session.page.waitForTimeout(3500);
        await expect(reader).toHaveAttribute('data-cursor-hidden', 'false');

        await expect(reader).toHaveAttribute('data-cursor-hidden', 'true', { timeout: 5000 });
        await expect(bar).toHaveAttribute('data-hidden', 'true');
        await expect.poll(cursorsOf).toEqual({ area: 'none', scroll: 'none', button: 'none' });

        await session.page.mouse.move(420, 520);
        await expect(reader).toHaveAttribute('data-cursor-hidden', 'false');
        await expect(bar).toHaveAttribute('data-hidden', 'true');
        expect(await cursorsOf()).toEqual({ area: 'default', scroll: 'default', button: 'pointer' });

        await session.page.waitForTimeout(3500);
        await expect(reader).toHaveAttribute('data-cursor-hidden', 'false');

        await expect(reader).toHaveAttribute('data-cursor-hidden', 'true', { timeout: 5000 });
        await expect.poll(cursorsOf).toEqual({ area: 'none', scroll: 'none', button: 'none' });

        await session.page.mouse.move(420, 16);
        await expect(bar).toHaveAttribute('data-hidden', 'false');
        await expect(reader).toHaveAttribute('data-cursor-hidden', 'false');
        await session.page.waitForTimeout(5500);
        await expect(bar).toHaveAttribute('data-hidden', 'false');
        await expect(reader).toHaveAttribute('data-cursor-hidden', 'false');

        await session.page.keyboard.press('Escape');
        await expect(reader.getByTestId('reader-scroll')).toHaveAttribute('data-fullscreen', 'false');
        await expect(reader).toHaveAttribute('data-cursor-hidden', 'false');
        await expect.poll(cursorsOf).toEqual({ area: 'default', scroll: 'default', button: 'pointer' });
    });

    test('keeps the notices at the bottom right of the window over the reader, hides them while the reader is in fullscreen, and shows them there again when it leaves it', async () => {
        const { reader } = await openWebtoon();
        const { page } = session;
        const fullscreenOf = async (): Promise<string | null> => {
            return page.evaluate(() => {
                return document.fullscreenElement === null ? null : document.fullscreenElement.className;
            });
        };
        await showNotice(page);
        await expectNoticesAtBottomRight(page);

        await reader.getByRole('img').nth(1).dblclick();
        await expect.poll(fullscreenOf).toContain('app__main');
        await expectNoticesHidden(page);

        await reader.getByRole('img').nth(1).dblclick();
        await expect.poll(fullscreenOf).toBeNull();
        await expectNoticesAtBottomRight(page);
    });

    test('puts the reader in fullscreen with a double click in the strip in the middle, one page at a time, and not on the sides, where a click turns the page', async () => {
        fake.pagesArePicture = true;
        session = await launch();
        await makeTheWindowTall(session.page);
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        await session.page.getByRole('button', { name: 'READ: Romance Dawn', exact: true }).click();
        const reader = session.page.getByRole('region', { name: 'Reader' });
        const stage = reader.getByTestId('reader-stage');
        await expect(stage).toBeVisible();
        const fullscreenOf = async (): Promise<string | null> => {
            return session.page.evaluate(() => {
                return document.fullscreenElement === null ? null : document.fullscreenElement.className;
            });
        };
        const box = (await stage.boundingBox()) as { width: number; height: number };
        await stage.dblclick({ position: { x: box.width * 0.05, y: 60 } });
        await session.page.waitForTimeout(500);
        expect(await fullscreenOf()).toBeNull();
        await reader.getByRole('button', { name: 'READER SETTINGS' }).click();
        await reader.getByLabel('Reading direction').selectOption('ltr');
        await reader.getByRole('button', { name: 'READER SETTINGS' }).click();
        const before = await reader.locator('.reader__page').textContent();
        await stage.click({ position: { x: box.width * 0.5, y: 60 } });
        await expect(reader.locator('.reader__page')).toHaveText(before ?? '');
        await stage.dblclick({ position: { x: box.width * 0.5, y: 60 } });
        await expect.poll(fullscreenOf).toContain('app__main');
        await stage.dblclick({ position: { x: box.width * 0.5, y: 60 } });
        await expect.poll(fullscreenOf).toBeNull();
        await expect(reader).toBeVisible();
    });

    test('fills the whole width in fullscreen standing up when the pages are turned one or two at a time, and keeps the room lying down', async () => {
        fake.pagesArePicture = true;
        fake.pageWidth = 800;
        fake.pageHeight = 1600;
        session = await launch();
        await makeTheWindowTall(session.page);
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        await session.page.getByRole('button', { name: 'READ: Romance Dawn', exact: true }).click();
        const reader = session.page.getByRole('region', { name: 'Reader' });
        const stage = reader.getByTestId('reader-stage');
        await expect(reader.getByText('1 / 3')).toBeVisible();
        const box = (await stage.boundingBox()) as { width: number };
        await stage.dblclick({ position: { x: box.width * 0.5, y: 80 } });
        await expect.poll(() => {
            return session.page.evaluate(() => {
                return document.fullscreenElement === null ? null : document.fullscreenElement.className;
            });
        }).toContain('app__main');
        await expect(reader.getByText('1 / 3')).toBeVisible();
        await expect(reader.locator('.reader__loading-page')).toHaveCount(0);

        const stageLayout = async () => {
            return stage.evaluate((element) => {
                const area = element.closest('.app__main')!;
                const bar = area.querySelector('.reader__bar')!;
                const areaBox = area.getBoundingClientRect();
                const stageBox = element.getBoundingClientRect();
                return {
                    portrait: matchMedia('(orientation: portrait)').matches,
                    areaWidth: areaBox.width,
                    areaClientWidth: area.clientWidth,
                    areaPaddingLeft: getComputedStyle(area).paddingLeft,
                    areaPaddingRight: getComputedStyle(area).paddingRight,
                    barPaddingLeft: getComputedStyle(bar).paddingLeft,
                    barPaddingRight: getComputedStyle(bar).paddingRight,
                    stageLeft: stageBox.left - areaBox.left,
                    stageWidth: stageBox.width,
                    stageBorderLeft: getComputedStyle(element).borderLeftWidth,
                    stageBorderRight: getComputedStyle(element).borderRightWidth,
                    stagePaddingLeft: getComputedStyle(element).paddingLeft,
                    stagePaddingRight: getComputedStyle(element).paddingRight,
                    pageWidths: Array.from(element.querySelectorAll('img[data-page]')).map((page) => {
                        return page.getBoundingClientRect().width;
                    })
                };
            });
        };

        await expect.poll(async () => {
            return (await stageLayout()).stageWidth;
        }).toBe(1070);
        expect(await stageLayout()).toEqual({
            portrait: true,
            areaWidth: 1080,
            areaClientWidth: 1070,
            areaPaddingLeft: '0px',
            areaPaddingRight: '0px',
            barPaddingLeft: '12px',
            barPaddingRight: '12px',
            stageLeft: 0,
            stageWidth: 1070,
            stageBorderLeft: '0px',
            stageBorderRight: '0px',
            stagePaddingLeft: '0px',
            stagePaddingRight: '0px',
            pageWidths: [1070]
        });

        await reader.getByRole('button', { name: 'READER SETTINGS' }).click();
        await reader.getByRole('switch', { name: 'Two pages side by side' }).check();
        await reader.getByRole('button', { name: 'READER SETTINGS' }).click();
        await expect(reader.getByText('1–2 / 3')).toBeVisible();
        await expect(reader.locator('.reader__loading-page')).toHaveCount(0);
        await expect.poll(async () => {
            return (await stageLayout()).stageWidth;
        }).toBe(1080);
        expect(await stageLayout()).toEqual({
            portrait: true,
            areaWidth: 1080,
            areaClientWidth: 1080,
            areaPaddingLeft: '0px',
            areaPaddingRight: '0px',
            barPaddingLeft: '12px',
            barPaddingRight: '12px',
            stageLeft: 0,
            stageWidth: 1080,
            stageBorderLeft: '0px',
            stageBorderRight: '0px',
            stagePaddingLeft: '0px',
            stagePaddingRight: '0px',
            pageWidths: [538, 538]
        });

        await reader.getByRole('button', { name: 'READER SETTINGS' }).click();
        await reader.getByRole('switch', { name: 'Two pages side by side' }).uncheck();
        await reader.getByRole('button', { name: 'READER SETTINGS' }).click();
        await session.page.setViewportSize({ width: 1920, height: 1080 });
        await expect.poll(async () => {
            return (await stageLayout()).areaWidth;
        }).toBe(1920);
        const lying = await stageLayout();
        expect(lying.portrait).toBe(false);
        expect(lying.areaPaddingLeft).toBe('284px');
        expect(lying.areaPaddingRight).toBe('284px');
        expect(lying.barPaddingLeft).toBe('0px');
        expect(lying.barPaddingRight).toBe('0px');
        expect(lying.stageBorderLeft).toBe('1px');
        expect(lying.stageBorderRight).toBe('1px');
        expect(lying.stagePaddingLeft).toBe('8px');
        expect(lying.stagePaddingRight).toBe('8px');
    });

    test('does not show a horizontal scrollbar while turning pages in fullscreen standing up', async () => {
        fake.pagesArePicture = true;
        fake.pageWidth = 800;
        fake.pageHeight = 1600;
        session = await launch();
        await makeTheWindowTall(session.page);
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        await session.page.getByRole('button', { name: 'READ: Romance Dawn', exact: true }).click();
        const reader = session.page.getByRole('region', { name: 'Reader' });
        const stage = reader.getByTestId('reader-stage');
        await expect(reader.getByText('1 / 3')).toBeVisible();
        await expect(reader.locator('.reader__loading-page')).toHaveCount(0);
        const box = (await stage.boundingBox()) as { width: number };
        await stage.dblclick({ position: { x: box.width * 0.5, y: 80 } });
        await expect.poll(() => {
            return session.page.evaluate(() => {
                return document.fullscreenElement === null ? null : document.fullscreenElement.className;
            });
        }).toContain('app__main');

        const turnAndMeasure = async (key: 'ArrowRight' | 'ArrowLeft', expectedLabel: string) => {
            const watch = stage.evaluate(async (element) => {
                const area = element.closest('.app__main')!;
                let maxOverflow = 0;
                let sawHorizontalSlide = false;
                let sawTurnAnimation = false;
                const sample = (): void => {
                    const overflow = area.scrollWidth - area.clientWidth;
                    if (overflow > maxOverflow) {
                        maxOverflow = overflow;
                    }
                    element.querySelectorAll<HTMLElement>('img[data-page]').forEach((img) => {
                        const transform = getComputedStyle(img).transform;
                        if (transform !== 'none' && transform !== 'matrix(1, 0, 0, 1, 0, 0)') {
                            sawHorizontalSlide = true;
                        }
                    });
                };
                const onStart = (event: Event): void => {
                    if (event instanceof AnimationEvent && event.animationName === 'bp-page-turn') {
                        sawTurnAnimation = true;
                        sample();
                    }
                };
                element.addEventListener('animationstart', onStart, true);
                const deadline = performance.now() + 600;
                while (performance.now() < deadline) {
                    sample();
                    await new Promise<number>((resolve) => {
                        return requestAnimationFrame(resolve);
                    });
                }
                element.removeEventListener('animationstart', onStart, true);
                return { maxOverflow, sawHorizontalSlide, sawTurnAnimation };
            });
            await session.page.keyboard.press(key);
            await expect(reader.getByText(expectedLabel)).toBeVisible();
            await expect(reader.locator('.reader__loading-page')).toHaveCount(0);
            return watch;
        };

        const singleForward = await turnAndMeasure('ArrowRight', '2 / 3');
        expect(singleForward).toEqual({ maxOverflow: 0, sawHorizontalSlide: true, sawTurnAnimation: true });

        const singleBack = await turnAndMeasure('ArrowLeft', '1 / 3');
        expect(singleBack).toEqual({ maxOverflow: 0, sawHorizontalSlide: true, sawTurnAnimation: true });

        await reader.getByRole('button', { name: 'READER SETTINGS' }).click();
        await reader.getByRole('switch', { name: 'Two pages side by side' }).check();
        await reader.getByRole('button', { name: 'READER SETTINGS' }).click();
        await expect(reader.getByText('1–2 / 3')).toBeVisible();
        await expect(reader.locator('.reader__loading-page')).toHaveCount(0);

        const spreadForward = await turnAndMeasure('ArrowRight', '3 / 3');
        expect(spreadForward).toEqual({ maxOverflow: 0, sawHorizontalSlide: true, sawTurnAnimation: true });

        const spreadBack = await turnAndMeasure('ArrowLeft', '1–2 / 3');
        expect(spreadBack).toEqual({ maxOverflow: 0, sawHorizontalSlide: true, sawTurnAnimation: true });
    });

    test('turns two pages only in the corners, and the strip in the middle puts the reader in fullscreen', async () => {
        fake.pagesArePicture = true;
        session = await launch();
        await makeTheWindowTall(session.page);
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        await session.page.getByRole('button', { name: 'READ: Romance Dawn', exact: true }).click();
        const reader = session.page.getByRole('region', { name: 'Reader' });
        await reader.getByRole('button', { name: 'READER SETTINGS' }).click();
        await reader.getByRole('switch', { name: 'Two pages side by side' }).check();
        await reader.getByRole('button', { name: 'READER SETTINGS' }).click();
        const stage = reader.getByTestId('reader-stage');
        const loadingPages = reader.locator('.reader__loading-page');
        await expect(reader.getByText('1–2 / 3')).toBeVisible();
        await expect(loadingPages).toHaveCount(0);
        const box = (await stage.boundingBox()) as { width: number };
        await stage.click({ position: { x: box.width * 0.32, y: 80 } });
        await stage.click({ position: { x: box.width * 0.68, y: 80 } });
        await expect(reader.getByText('1–2 / 3')).toBeVisible();
        await stage.click({ position: { x: box.width * 0.95, y: 80 } });
        await expect(reader.getByText('3 / 3')).toBeVisible();
        await expect(loadingPages).toHaveCount(0);
        await stage.click({ position: { x: box.width * 0.05, y: 80 } });
        await expect(reader.getByText('1–2 / 3')).toBeVisible();
        await stage.dblclick({ position: { x: box.width * 0.5, y: 80 } });
        await expect.poll(() => {
            return session.page.evaluate(() => {
                return document.fullscreenElement === null ? null : document.fullscreenElement.className;
            });
        }).toContain('app__main');
        await expect(reader.getByText('1–2 / 3')).toBeVisible();
    });

    test('closes the settings of the reader with a click outside them, and that click does nothing else', async () => {
        fake.pagesArePicture = true;
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        await session.page.getByRole('button', { name: 'READ: Romance Dawn', exact: true }).click();
        const reader = session.page.getByRole('region', { name: 'Reader' });
        const stage = reader.getByTestId('reader-stage');
        await expect(reader.getByText('1 / 3')).toBeVisible();
        const box = (await stage.boundingBox()) as { width: number; height: number };
        const low = box.height * 0.6;
        await reader.getByRole('button', { name: 'READER SETTINGS' }).click();
        await expect(reader.getByLabel('Reading mode')).toBeVisible();
        await expect(reader.getByLabel('Background')).toHaveCount(0);
        await reader.getByLabel('Page size').selectOption('height');
        await expect(reader.getByLabel('Reading mode')).toBeVisible();
        await stage.click({ position: { x: box.width * 0.95, y: low } });
        await expect(reader.getByLabel('Reading mode')).toHaveCount(0);
        await expect(reader.getByText('1 / 3')).toBeVisible();
        await stage.click({ position: { x: box.width * 0.95, y: low } });
        await expect(reader.getByText('2 / 3')).toBeVisible();
        await reader.getByRole('button', { name: 'READER SETTINGS' }).click();
        await session.page.keyboard.press('Escape');
        await expect(reader.getByLabel('Reading mode')).toHaveCount(0);
        await expect(reader).toBeVisible();
    });

    test('paints the reader stage and scroll area with the active theme background, ignoring legacy stored background', async () => {
        fake.pagesArePicture = true;
        session = await launch({ themeFamily: 'default', themeMode: 'dark' });
        await session.page.evaluate(() => {
            window.localStorage.setItem('pullwave.manga.reader', JSON.stringify({ mode: 'single', background: 'white' }));
            window.localStorage.setItem('pullwave.manga.readerByManga', JSON.stringify({ 'One Piece': { mode: 'single', background: 'gray' } }));
        });
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        await session.page.getByRole('button', { name: 'READ: Romance Dawn', exact: true }).click();
        const reader = session.page.getByRole('region', { name: 'Reader' });
        const stage = reader.getByTestId('reader-stage');
        await expect(stage).toBeVisible();
        await expect.poll(async () => {
            return stage.evaluate((element) => {
                return getComputedStyle(element).backgroundColor;
            });
        }).toBe('rgb(22, 24, 29)');
        await reader.getByRole('button', { name: 'READER SETTINGS' }).click();
        await reader.getByLabel('Reading mode').selectOption('webtoon');
        await reader.getByRole('button', { name: 'READER SETTINGS' }).click();
        const scroll = reader.getByTestId('reader-scroll');
        await expect(scroll).toBeVisible();
        await expect.poll(async () => {
            return scroll.evaluate((element) => {
                return getComputedStyle(element).backgroundColor;
            });
        }).toBe('rgb(22, 24, 29)');
        await session.page.getByRole('button', { name: 'SETTINGS (GLOBAL)', exact: true }).click();
        await session.page.getByLabel('Light or dark mode').selectOption('light');
        await session.page.getByRole('button', { name: 'MANGA', exact: true }).click();
        await expect(scroll).toBeVisible();
        await expect.poll(async () => {
            return scroll.evaluate((element) => {
                return getComputedStyle(element).backgroundColor;
            });
        }).toBe('rgb(243, 244, 247)');
        await reader.getByRole('button', { name: 'READER SETTINGS' }).click();
        await reader.getByLabel('Reading mode').selectOption('single');
        await reader.getByRole('button', { name: 'READER SETTINGS' }).click();
        await expect(stage).toBeVisible();
        await expect.poll(async () => {
            return stage.evaluate((element) => {
                return getComputedStyle(element).backgroundColor;
            });
        }).toBe('rgb(243, 244, 247)');
    });

    test('keeps what was set for each manga: a manga in the webtoon mode stays so after the reader is opened for the same manga again', async () => {
        fake.pagesArePicture = true;
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        await session.page.getByRole('button', { name: 'READ: Romance Dawn', exact: true }).click();
        const reader = session.page.getByRole('region', { name: 'Reader' });
        await reader.getByRole('button', { name: 'READER SETTINGS' }).click();
        await reader.getByLabel('Reading mode').selectOption('webtoon');
        await reader.getByRole('button', { name: 'READER SETTINGS' }).click();
        await expect(reader.getByTestId('reader-scroll')).toBeVisible();
        const stored = await session.page.evaluate(() => {
            return JSON.parse(window.localStorage.getItem('pullwave.manga.readerByManga') ?? '{}') as Record<string, { mode: string }>;
        });
        expect(Object.keys(stored)).toEqual(['One Piece']);
        expect(stored['One Piece']?.mode).toBe('webtoon');
        await session.page.evaluate(() => {
            const all = JSON.parse(window.localStorage.getItem('pullwave.manga.readerByManga') ?? '{}') as Record<string, unknown>;
            all['Naruto'] = { mode: 'single' };
            window.localStorage.setItem('pullwave.manga.readerByManga', JSON.stringify(all));
        });
        await session.page.keyboard.press('Escape');
        await expect(reader).toHaveCount(0);
        await session.page.getByRole('button', { name: 'READ: Romance Dawn', exact: true }).click();
        await expect(session.page.getByRole('region', { name: 'Reader' }).getByTestId('reader-scroll')).toBeVisible();
        await expect(session.page.getByRole('region', { name: 'Reader' }).getByTestId('reader-stage')).toHaveCount(0);
    });

    test('keeps the bar of the reader flush with the top of the page while the chapter is scrolled, so nothing of the pages shows above it', async () => {
        const { area } = await openWebtoon();
        const gapAboveBar = async (): Promise<number> => {
            return session.page.evaluate(() => {
                const main = document.querySelector('.app__main')!.getBoundingClientRect();
                const bar = document.querySelector('.reader__bar')!.getBoundingClientRect();
                return bar.top - main.top;
            });
        };
        await area.evaluate((element) => {
            element.scrollTop = 900;
        });
        await expect.poll(gapAboveBar).toBeLessThanOrEqual(0);
        await area.evaluate((element) => {
            element.scrollTop = element.scrollTop + 600;
        });
        await expect.poll(gapAboveBar).toBeLessThanOrEqual(0);
    });

    for (const { mode, scale } of [
        { mode: 'single', scale: 'width' },
        { mode: 'single', scale: 'original' },
        { mode: 'vertical', scale: 'width' },
        { mode: 'webtoon', scale: 'width' }
    ] as const) {
        test(`does not make the page scroll while the pictures of the pages are on their way (${mode}, ${scale})`, async () => {
            fake.pagesArePicture = true;
            fake.imageDelayMs = 4000;
            session = await launch();
            await openManga(session.page);
            await installExtension(session.page);
            await openOnePieceInLibrary(session.page);
            await session.page.evaluate(({ chosenMode, chosenScale }) => {
                window.localStorage.setItem('pullwave.manga.reader', JSON.stringify({ mode: chosenMode, scale: chosenScale }));
            }, { chosenMode: mode, chosenScale: scale });
            await session.page.getByRole('button', { name: 'READ: Romance Dawn', exact: true }).click();
            const reader = session.page.getByRole('region', { name: 'Reader' });
            await expect(reader.locator('.reader__loading-page').first()).toBeVisible();
            const pending = await session.page.evaluate(() => {
                const main = document.querySelector('.app__main')!;
                return {
                    overflowsSideways: main.scrollWidth > main.clientWidth,
                    pictures: Array.from(document.querySelectorAll('.reader__img--pending')).map((picture) => {
                        const box = picture.getBoundingClientRect();
                        return { width: box.width, height: box.height };
                    })
                };
            });
            expect(pending.overflowsSideways).toBe(false);
            expect(pending.pictures.length).toBeGreaterThan(0);
            pending.pictures.forEach((picture) => {
                expect(picture).toEqual({ width: 1, height: 1 });
            });
            await expect(reader.locator('.reader__loading-page')).toHaveCount(0, { timeout: 15000 });
        });
    }

    for (const mode of ['single', 'vertical'] as const) {
        const placeOfFirstPage = async (page: Page): Promise<{ leftGap: number; rightGap: number; scrollable: number; mainScrollable: number; roomInnerWidth: number; pictureWidth: number; pictureHeight: number }> => {
            return page.evaluate(() => {
                const room = document.querySelector<HTMLElement>('.reader__stage--original')!;
                const main = room.closest<HTMLElement>('.app__main')!;
                const picture = room.querySelector('.reader__img')!.getBoundingClientRect();
                const box = room.getBoundingClientRect();
                const style = getComputedStyle(room);
                const inner = (side: 'left' | 'right'): number => {
                    return parseFloat(style.getPropertyValue(`border-${side}-width`)) + parseFloat(style.getPropertyValue(`padding-${side}`));
                };
                const roomInnerWidth = Math.round(box.width - inner('left') - inner('right'));
                return {
                    leftGap: Math.round(picture.left - (box.left + inner('left'))),
                    rightGap: Math.round(box.right - inner('right') - (room.offsetWidth - room.clientWidth - parseFloat(style.borderLeftWidth) - parseFloat(style.borderRightWidth)) - picture.right),
                    scrollable: room.scrollWidth - room.clientWidth,
                    mainScrollable: main.scrollWidth - main.clientWidth,
                    roomInnerWidth,
                    pictureWidth: Math.round(picture.width),
                    pictureHeight: Math.round(picture.height)
                };
            });
        };

        const openAtOwnSize = async (pageWidth: number, pageHeight: number | null = null, twoPages = false): Promise<Page> => {
            fake.pagesArePicture = true;
            fake.pageWidth = pageWidth;
            fake.pageHeight = pageHeight;
            session = await launch();
            await openManga(session.page);
            await installExtension(session.page);
            await openOnePiece(session.page);
            await session.page.evaluate(({ chosenMode, chosenTwoPages }) => {
                window.localStorage.setItem('pullwave.manga.reader', JSON.stringify({ mode: chosenMode, scale: 'original', twoPages: chosenTwoPages }));
            }, { chosenMode: mode, chosenTwoPages: twoPages });
            await session.page.getByRole('button', { name: 'READ: Romance Dawn', exact: true }).click();
            const picture = session.page.getByRole('region', { name: 'Reader' }).getByRole('img').first();
            await expect.poll(() => {
                return picture.evaluate((element: HTMLImageElement) => {
                    return element.complete ? element.naturalWidth : 0;
                });
            }).toBe(pageWidth);
            return session.page;
        };

        test(`puts a page at its own size narrower than the room in the middle of it (${mode})`, async () => {
            const page = await openAtOwnSize(400);
            const place = await placeOfFirstPage(page);
            expect(place.scrollable).toBe(0);
            expect(place.mainScrollable).toBe(0);
            expect(place.pictureWidth).toBe(400);
            expect(place.leftGap).toBeGreaterThan(100);
            expect(Math.abs(place.leftGap - place.rightGap)).toBeLessThanOrEqual(1);
        });

        test(`shrinks a page at its own size wider than the room to fit its width without horizontal scrolling (${mode})`, async () => {
            const page = await openAtOwnSize(4000, 2000);
            const place = await placeOfFirstPage(page);
            expect(place.scrollable).toBe(0);
            expect(place.mainScrollable).toBe(0);
            expect(place.leftGap).toBe(0);
            expect(place.rightGap).toBe(0);
            expect(place.pictureWidth).toBe(place.roomInnerWidth);
            expect(Math.abs(place.pictureHeight - Math.round((place.roomInnerWidth / 4000) * 2000))).toBeLessThanOrEqual(1);
        });

        if (mode === 'single') {
            test('shrinks a pair of wide pages at original size to fit side by side without horizontal scrolling', async () => {
                const page = await openAtOwnSize(4000, 2000, true);
                const result = await page.evaluate(() => {
                    const room = document.querySelector<HTMLElement>('.reader__stage--original')!;
                    const main = room.closest<HTMLElement>('.app__main')!;
                    const style = getComputedStyle(room);
                    const innerWidth = room.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
                    const widths = Array.from(room.querySelectorAll('img[data-page]')).map((img) => {
                        return Math.round(img.getBoundingClientRect().width);
                    });
                    return {
                        scrollable: room.scrollWidth - room.clientWidth,
                        mainScrollable: main.scrollWidth - main.clientWidth,
                        expectedEach: Math.round((innerWidth - 4) / 2),
                        widths
                    };
                });
                expect(result.scrollable).toBe(0);
                expect(result.mainScrollable).toBe(0);
                expect(result.widths).toHaveLength(2);
                result.widths.forEach((width) => {
                    expect(Math.abs(width - result.expectedEach)).toBeLessThanOrEqual(1);
                });
            });
        }
    }

    test('does not switch the chapter when the user scrolls back before the moment of the zone is over, nor while the zone is only crossed', async () => {
        const { reader, area, title } = await openWebtoon();
        await area.evaluate((element) => {
            element.scrollTop = element.scrollHeight;
            window.setTimeout(() => {
                element.scrollTop = element.scrollTop - 600;
            }, 150);
        });
        await session.page.waitForTimeout(1500);
        await expect(title).toHaveText('One Piece · Romance Dawn');
        await expect(reader.getByRole('img')).toHaveCount(4);
        await area.evaluate((element) => {
            element.scrollTop = element.scrollHeight - element.clientHeight - 150;
        });
        const bar = reader.getByTestId('reader-zone-end').getByRole('progressbar');
        await expect.poll(async () => {return Number(await bar.getAttribute('aria-valuenow'))}).toBeGreaterThan(30);
        expect(Number(await bar.getAttribute('aria-valuenow'))).toBeLessThan(100);
        await session.page.waitForTimeout(1000);
        await expect(title).toHaveText('One Piece · Romance Dawn');
    });

    test('switches the chapter with the button of the zone, and only that way when the setting is off', async () => {
        const { reader, area, title } = await openWebtoon();
        await reader.getByRole('button', { name: 'READER SETTINGS' }).click();
        const toggle = reader.getByRole('switch', { name: 'Switch chapter automatically' });
        await expect(toggle).toBeChecked();
        await toggle.uncheck();
        await reader.getByRole('button', { name: 'READER SETTINGS' }).click();
        await area.evaluate((element) => {
            element.scrollTop = element.scrollHeight;
        });
        await expect(reader.getByTestId('reader-zone-end')).toBeInViewport();
        await expect(reader.getByTestId('reader-zone-end').getByRole('progressbar')).toHaveCount(0);
        await session.page.waitForTimeout(1500);
        await expect(title).toHaveText('One Piece · Romance Dawn');
        await reader.getByRole('button', { name: 'GO TO THE NEXT CHAPTER' }).click();
        await expect(title).toHaveText('One Piece · The Great Race');
        await expect(reader.getByText('1 / 4')).toBeVisible();
        await area.evaluate((element) => {
            element.scrollTop = 0;
        });
        await session.page.waitForTimeout(1500);
        await expect(title).toHaveText('One Piece · The Great Race');
        await reader.getByRole('button', { name: 'GO TO THE PREVIOUS CHAPTER' }).click();
        await expect(title).toHaveText('One Piece · Romance Dawn');
        await expect(reader.getByText('4 / 4')).toBeVisible();
        await session.app.close();
        session = await launch();
        await openManga(session.page);
        await goTo(session.page, 'LIBRARY');
        await session.page.getByRole('button', { name: 'Open: One Piece', exact: true }).click();
        await session.page.getByRole('button', { name: 'READ: Romance Dawn', exact: true }).click();
        const again = session.page.getByRole('region', { name: 'Reader' });
        await again.getByRole('button', { name: 'READER SETTINGS' }).click();
        await expect(again.getByRole('switch', { name: 'Switch chapter automatically' })).not.toBeChecked();
    });

    test('says there is no chapter before the first one nor after the last one, and does not switch there', async () => {
        const { reader, area, title } = await openWebtoon();
        await expect(reader.getByTestId('reader-zone-start')).toContainText('This is the first chapter.');
        await expect(reader.getByTestId('reader-zone-start').getByRole('button')).toHaveCount(0);
        await area.evaluate((element) => {
            element.scrollTop = 0;
        });
        await session.page.waitForTimeout(1500);
        await expect(title).toHaveText('One Piece · Romance Dawn');
        await reader.getByRole('button', { name: 'NEXT CHAPTER', exact: true }).click();
        await expect(title).toHaveText('One Piece · The Great Race');
        await expect(reader.getByTestId('reader-zone-end')).toContainText('This is the last chapter.');
        await area.evaluate((element) => {
            element.scrollTop = element.scrollHeight;
        });
        await session.page.waitForTimeout(1500);
        await expect(title).toHaveText('One Piece · The Great Race');
        await expect(reader.getByRole('img')).toHaveCount(4);
    });

    test('shows no zones mid-chapter in single page mode, and does not switch the chapter when the mode changes in the middle of it', async () => {
        const { reader, area, title } = await openWebtoon();
        await reader.getByRole('button', { name: 'READER SETTINGS' }).click();
        await reader.getByLabel('Reading mode').selectOption('single');
        await reader.getByRole('button', { name: 'READER SETTINGS' }).click();
        await expect(reader.getByTestId('reader-zone-start')).toHaveCount(0);
        await expect(reader.getByTestId('reader-zone-end')).toHaveCount(0);
        await session.page.keyboard.press('ArrowRight');
        await expect(reader.getByText('2 / 4')).toBeVisible();
        await reader.getByRole('button', { name: 'READER SETTINGS' }).click();
        await reader.getByLabel('Reading mode').selectOption('vertical');
        await reader.getByRole('button', { name: 'READER SETTINGS' }).click({ force: true });
        await session.page.waitForTimeout(1500);
        await expect(title).toHaveText('One Piece · Romance Dawn');
        await expect(reader.getByTestId('reader-zone-start')).toHaveCount(1);
        await area.evaluate((element) => {
            element.scrollTop = element.scrollTop + 10;
        });
        await expect(title).toHaveText('One Piece · Romance Dawn');
    });

    test('shows a transition zone at the ends in single page mode and opens adjacent chapters at the matching page', async () => {
        fake.pagesArePicture = true;
        fake.pageTotal = 4;
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        await session.page.getByRole('button', { name: 'READ: Romance Dawn', exact: true }).click();
        const reader = session.page.getByRole('region', { name: 'Reader' });
        const title = reader.locator('.reader__title');
        const stage = reader.getByTestId('reader-stage');
        const stamp = session.page.getByTestId('reader-complete');
        await expect(reader.getByText('1 / 4')).toBeVisible();
        await expect(reader.getByTestId('reader-zone-start')).toHaveCount(0);
        await expect(reader.getByTestId('reader-zone-end')).toHaveCount(0);

        await session.page.keyboard.press('End');
        await expect(reader.getByText('4 / 4')).toBeVisible();
        await session.page.keyboard.press('ArrowRight');
        const endZone = reader.getByTestId('reader-zone-end');
        await expect(endZone).toBeVisible();
        await expect(endZone.getByText('The Great Race', { exact: true })).toBeVisible();
        await expect(endZone.getByRole('progressbar')).toHaveCount(0);
        await expect(endZone.locator('.reader__zone-arrow')).toHaveText('→');
        await expect(endZone.getByText('Advance again to go to the next chapter, or go back to stay.')).toBeVisible();
        await expect(title).toHaveText('One Piece · Romance Dawn');

        await session.page.keyboard.press('ArrowRight');
        await expect(title).toHaveText('One Piece · The Great Race');
        await expect(reader.getByText('1 / 4')).toBeVisible();
        await expect(reader.getByTestId('reader-zone-end')).toHaveCount(0);

        await session.page.keyboard.press('ArrowLeft');
        const startZone = reader.getByTestId('reader-zone-start');
        await expect(startZone).toBeVisible();
        await expect(startZone.getByText('Romance Dawn', { exact: true })).toBeVisible();
        await expect(startZone.getByRole('progressbar')).toHaveCount(0);
        await expect(startZone.locator('.reader__zone-arrow')).toHaveText('←');
        await expect(startZone.getByText('Go back again to go to the previous chapter, or advance to stay.')).toBeVisible();
        await expect(title).toHaveText('One Piece · The Great Race');

        await session.page.keyboard.press('ArrowLeft');
        await expect(title).toHaveText('One Piece · Romance Dawn');
        await expect(reader.getByText('4 / 4')).toBeVisible();
        await expect(stamp).toHaveCount(0);

        const box = (await stage.boundingBox()) as { width: number; height: number };
        const clickY = Math.min(box.height * 0.6, 300);
        await stage.click({ position: { x: box.width * 0.9, y: clickY } });
        await expect(endZone).toBeVisible();
        const zoneBox = (await stage.boundingBox()) as { width: number; height: number };
        await stage.click({ position: { x: zoneBox.width * 0.1, y: Math.min(zoneBox.height * 0.5, 200) } });
        await expect(endZone).toHaveCount(0);
        await expect(reader.getByText('4 / 4')).toBeVisible();

        await reader.getByRole('button', { name: 'READER SETTINGS' }).click();
        await reader.getByRole('switch', { name: 'Switch chapter automatically' }).uncheck();
        await reader.getByRole('button', { name: 'READER SETTINGS' }).click();
        await session.page.keyboard.press('ArrowRight');
        await expect(endZone).toBeVisible();
        await expect(endZone.getByText('Advance again to go to the next chapter, or go back to stay.')).toHaveCount(0);
        await session.page.keyboard.press('ArrowRight');
        await expect(title).toHaveText('One Piece · Romance Dawn');
        await expect(endZone).toBeVisible();
        await endZone.getByRole('button', { name: 'GO TO THE NEXT CHAPTER' }).click();
        await expect(title).toHaveText('One Piece · The Great Race');
        await expect(reader.getByText('1 / 4')).toBeVisible();
        await expect(endZone).toHaveCount(0);
    });

    test('goes back to where the chapter starts, not to the zone above it, and does not take the user to the previous chapter by doing so', async () => {
        const { reader, area, title } = await openWebtoon();
        await reader.getByRole('button', { name: 'NEXT CHAPTER', exact: true }).click();
        await expect(title).toHaveText('One Piece · The Great Race');
        const bar = session.page.locator('.reader__bar');
        const firstPage = reader.getByRole('img').first();
        const underTheBar = async (): Promise<boolean> => {
            const top = (await firstPage.boundingBox())!.y;
            const barBox = (await bar.boundingBox())!;
            return Math.abs(top - (barBox.y + barBox.height)) <= 12;
        };
        await expect.poll(underTheBar).toBe(true);
        await expect(session.page.getByRole('button', { name: 'Back to the top' })).toHaveCount(0);
        await area.evaluate((element) => {
            element.scrollTop = element.scrollTop + 1200;
        });
        await session.page.getByRole('button', { name: 'Back to the top' }).click();
        await expect.poll(underTheBar).toBe(true);
        await session.page.waitForTimeout(1200);
        await expect(title).toHaveText('One Piece · The Great Race');
        await expect(session.page.getByRole('button', { name: 'Back to the top' })).toHaveCount(0);
    });

    test('goes on with the auto scroll into the next chapter, and stops at the end of the last one', async () => {
        const { reader, title } = await openWebtoon();
        await reader.getByRole('button', { name: 'READER SETTINGS' }).click();
        await reader.getByLabel('Auto scroll speed (pixels per second)').fill('600');
        await reader.getByRole('button', { name: 'READER SETTINGS' }).click();
        await session.page.getByRole('button', { name: 'AUTO SCROLL' }).click();
        await expect(title).toHaveText('One Piece · The Great Race', { timeout: 40000 });
        await expect(session.page.getByRole('button', { name: 'STOP SCROLL' })).toBeVisible();
        await expect(reader.getByTestId('reader-zone-end')).toContainText('This is the last chapter.', { timeout: 20000 });
        await expect(session.page.getByRole('button', { name: 'AUTO SCROLL' })).toBeVisible({ timeout: 40000 });
        await expect(title).toHaveText('One Piece · The Great Race');
    });

    test('keeps the groups, the series and the source of a manga of the library behind a gear in its head', async () => {
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        await expect(session.page.getByLabel('Series', { exact: true })).toHaveCount(0);
        const gear = session.page.getByRole('button', { name: 'Groups, series and source' });
        await gear.click();
        await expect(session.page.getByLabel('Series', { exact: true })).toBeVisible();
        await expect(session.page.getByRole('button', { name: 'MIGRATE TO ANOTHER SOURCE' })).toBeVisible();
        await gear.click();
        await expect(session.page.getByLabel('Series', { exact: true })).toHaveCount(0);
    });

    test('lets the space between the pages be made zero in the vertical scroll, and fits the pages to the width at first', async () => {
        fake.pagesArePicture = true;
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePiece(session.page);
        await session.page.getByRole('button', { name: 'READ: Romance Dawn', exact: true }).click();
        const reader = session.page.getByRole('region', { name: 'Reader' });
        await reader.getByRole('button', { name: 'READER SETTINGS' }).click();
        await expect(reader.getByLabel('Page size')).toHaveValue('width');
        await reader.getByLabel('Reading mode').selectOption('vertical');
        await expect(reader.getByTestId('reader-scroll')).toHaveCSS('row-gap', '8px');
        await reader.getByLabel('Space between pages (pixels)').fill('0');
        await expect(reader.getByTestId('reader-scroll')).toHaveCSS('row-gap', '0px');
        await expect(reader.locator('.reader__float')).toContainText('AUTO SCROLL');
    });

    test('keeps the library, with its covers, after the app is closed and opened again', async () => {
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePiece(session.page);
        await session.page.getByRole('button', { name: 'ADD TO LIBRARY' }).click();
        await session.app.close();

        session = await launch();
        await openManga(session.page);
        await goTo(session.page, 'LIBRARY');
        const entry = session.page.getByTestId('manga-entry');
        await expect(entry.getByRole('heading', { name: 'One Piece' })).toBeVisible();
        await expect(entry.getByText('0 of 2 downloaded')).toBeVisible();
        await expect(entry.locator('img.cover')).toBeVisible();
        await expect(entry.locator('img.cover')).toHaveAttribute('src', /^pullwave-manga:\/\/cover\/\d+\?v=[0-9a-f]{12}$/);
    });

    test('keeps the cover of a manga of the library in the data folder and shows it from there', async () => {
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePiece(session.page);
        await session.page.getByRole('button', { name: 'ADD TO LIBRARY' }).click();
        await goTo(session.page, 'LIBRARY');
        const cover = session.page.getByTestId('manga-entry').locator('img.cover');
        await expect(cover).toHaveAttribute('src', /^pullwave-manga:\/\/cover\/\d+\?v=[0-9a-f]{12}$/);
        await expect.poll(async () => {
            return cover.evaluate((image: HTMLImageElement) => {
                return image.complete && image.naturalWidth > 0;
            });
        }).toBe(true);
        const kept = readdirSync(join(session.userData, 'manga', 'covers'));
        expect(kept).toHaveLength(1);
        expect(readFileSync(join(session.userData, 'manga', 'covers', kept[0]!)).subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
        expect(fake.requests.filter((item) => {return item.path === '/api/v1/manga/7/thumbnail'}).length).toBeGreaterThan(0);
    });

    test('keeps listing a chapter of the library that the source stops listing, in its place, and counts it', async () => {
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePiece(session.page);
        await session.page.getByRole('button', { name: 'ADD TO LIBRARY' }).click();
        fake.unlistedChapters = new Set([101]);
        await goTo(session.page, 'LIBRARY');
        await session.page.getByTestId('manga-entry').getByRole('button', { name: 'Open: One Piece' }).click();
        await expect(session.page.getByRole('button', { name: 'READ: The Great Race', exact: true })).toBeVisible();
        await expect(session.page.getByText('LOADING CHAPTERS…')).toHaveCount(0);
        await expect(session.page.getByText('Chapters (2)')).toBeVisible();
        await expect(session.page.getByTestId('manga-chapter')).toContainText(['Romance Dawn', 'The Great Race']);
        await expect(session.page.getByRole('button', { name: 'READ: Romance Dawn', exact: true })).toBeVisible();
        fake.unlistedChapters = new Set();
    });

    test('opens a manga of the library with its saved chapters even when the source cannot be reached', async () => {
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePiece(session.page);
        await session.page.getByRole('button', { name: 'ADD TO LIBRARY' }).click();
        fake.failDetails = true;
        await goTo(session.page, 'LIBRARY');
        await session.page.getByTestId('manga-entry').getByRole('button', { name: 'Open: One Piece' }).click();
        await expect(session.page.getByRole('button', { name: 'READ: Romance Dawn', exact: true })).toBeVisible();
        await expect(session.page.getByRole('heading', { name: 'One Piece' })).toBeVisible();
        await expect(session.page.getByText(/^Author:/)).toHaveText('Author: Oda');
        await expect(session.page.getByRole('alert').filter({ hasText: 'Could not reach the source. Showing what is saved.' })).toBeVisible();
        await expect(session.page.getByText(/This site is protected by Cloudflare/)).toBeVisible();
        await expect(session.page.getByText('LOADING CHAPTERS…')).toHaveCount(0);
        await expect(session.page.getByTestId('manga-chapter')).toHaveCount(2);
        fake.failDetails = false;
    });

    test('marks the mangas whose extension was uninstalled, and does not look for new chapters in them, saying how many it left out', async () => {
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePiece(session.page);
        await session.page.getByRole('button', { name: 'ADD TO LIBRARY' }).click();
        await goTo(session.page, 'LIBRARY');
        const entry = session.page.getByTestId('manga-entry');
        await expect(entry).toHaveCount(1);
        await expect(entry.getByTestId('manga-source-missing')).toHaveCount(0);

        await goTo(session.page, 'EXTENSIONS');
        await session.page.getByRole('button', { name: 'UNINSTALL: Tachiyomi: Fake Dex' }).click();
        await answerConfirm(session.page, 'Uninstall "Tachiyomi: Fake Dex"?', 'UNINSTALL');
        await expect(session.page.getByRole('button', { name: 'INSTALL: Tachiyomi: Fake Dex' })).toBeVisible();
        await goTo(session.page, 'LIBRARY');
        await expect(entry.getByRole('heading', { name: 'One Piece' })).toBeVisible();
        await expect(entry.getByTestId('manga-source-missing')).toHaveText('SOURCE NOT INSTALLED');
        await expect(entry.getByTestId('manga-source-missing')).toHaveAttribute('title', 'The extension of this source is not installed.');

        const before = fake.graphqlRequests('fetchMangaAndChapters').length;
        await goTo(session.page, 'UPDATES');
        await session.page.getByRole('button', { name: 'LOOK FOR NEW CHAPTERS' }).click();
        await expect(session.page.locator('.toast').filter({ hasText: 'No new chapters.' }).first()).toBeVisible();
        await expect(session.page.locator('.toast').filter({ hasText: '1 manga(s) were not looked at: the extension of their source is not installed.' }).first()).toBeVisible();
        expect(fake.graphqlRequests('fetchMangaAndChapters')).toHaveLength(before);

        await goTo(session.page, 'LIBRARY');
        await entry.getByRole('button', { name: 'Open: One Piece' }).click();
        await expect(session.page.getByRole('button', { name: 'GO TO SOURCE' })).toBeDisabled();
        const afterOpening = fake.graphqlRequests('fetchMangaAndChapters').length;
        const skipped = session.page.locator('.toast').filter({ hasText: '1 manga(s) were not looked at' });
        await expect(skipped).toHaveCount(0, { timeout: 10000 });
        await session.page.getByRole('button', { name: 'LOOK FOR NEW CHAPTERS' }).click();
        await expect(skipped).toHaveCount(1);
        expect(fake.graphqlRequests('fetchMangaAndChapters')).toHaveLength(afterOpening);

        await expect(session.page.getByTestId('manga-source-gone')).toHaveText('Source: 4242. Its extension is not installed, so there is no source to read or update this manga from.');
        await expect(session.page.getByTestId('manga-source')).toHaveCount(0);
        await session.page.getByRole('button', { name: 'LINK SOURCE' }).click();
        const linking = session.page.getByRole('dialog', { name: 'MIGRATE TO ANOTHER SOURCE' });
        await expect(linking.getByText('There is no other source: install another extension first.')).toBeVisible();
        await linking.getByRole('button', { name: 'CANCEL' }).click();
        await expect(session.page.getByRole('dialog')).toHaveCount(0);

        await session.page.getByRole('button', { name: '← BACK' }).click();
        await goTo(session.page, 'EXTENSIONS');
        await session.page.getByRole('button', { name: 'INSTALL: Tachiyomi: Fake Dex' }).click();
        await expect(session.page.getByRole('button', { name: 'UNINSTALL: Tachiyomi: Fake Dex' })).toBeVisible();
        await goTo(session.page, 'LIBRARY');
        await expect(session.page.getByTestId('manga-entry').getByRole('heading', { name: 'One Piece' })).toBeVisible();
        await expect(session.page.getByTestId('manga-source-missing')).toHaveCount(0);
    });

    test('lists in UPDATES the chapters that arrive, how they came, and opens the manga in the library from there', async () => {
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePiece(session.page);
        await session.page.getByRole('button', { name: 'ADD TO LIBRARY' }).click();
        await goTo(session.page, 'UPDATES');
        await expect(session.page.getByText('No new chapters yet.')).toBeVisible();
        fake.laterChapters = [103, 104];
        await session.page.getByRole('button', { name: 'LOOK FOR NEW CHAPTERS' }).click();
        await expect(session.page.getByTestId('manga-update')).toHaveCount(2);
        await expect(session.page.getByTestId('manga-update-day').first()).toHaveAccessibleName('Today');
        await expect(session.page.getByTestId('manga-update').first()).toContainText('One Piece');
        await expect(session.page.getByTestId('manga-update').first().getByText('MANUAL')).toBeVisible();
        await expect(session.page.getByTestId('manga-update').first().getByText('Not downloaded')).toBeVisible();
        await expect(session.page.getByTestId('manga-update-day').first().locator('ul.cover-grid')).toHaveCount(1);
        await expect(session.page.getByTestId('manga-update').first()).toHaveClass(/\bcover-card\b/);
        await expect(session.page.getByTestId('manga-update').first().locator('.cover-card__body > .job__head .history__meta')).toHaveText(/^#?\S.* · Found at /);
        await expect(session.page.getByTestId('manga-update').first().locator('.cover-card__footer .job__badges .badge')).toHaveText(['MANUAL', 'Not downloaded']);
        await expect(session.page.locator('.toast').filter({ hasText: '2 new chapter(s) added to the library: One Piece' }).first()).toBeVisible();
        await session.page.getByRole('button', { name: 'LOOK FOR NEW CHAPTERS' }).click();
        await expect(session.page.locator('.toast').filter({ hasText: 'No new chapters.' }).first()).toBeVisible();
        await expect(session.page.getByTestId('manga-update')).toHaveCount(2);

        await session.page.getByTestId('manga-update').first().getByRole('button', { name: /^Open: One Piece/ }).click();
        await expect(session.page.getByRole('button', { name: 'READ: Romance Dawn', exact: true })).toBeVisible();
        await expect(session.page.getByRole('navigation', { name: 'Manga' }).getByRole('button', { name: 'LIBRARY', exact: true })).toHaveAttribute('aria-current', 'page');

        await goTo(session.page, 'UPDATES');
        await expect(session.page.getByTestId('manga-update')).toHaveCount(2);
        await session.page.getByRole('button', { name: 'CLEAR LIST' }).click();
        await session.page.getByRole('dialog').getByRole('button', { name: 'REMOVE', exact: true }).click();
        await expect(session.page.getByTestId('manga-update')).toHaveCount(0);
        await goTo(session.page, 'LIBRARY');
        await session.page.getByRole('button', { name: '← BACK' }).click();
        await expect(session.page.getByText('0 of 4 downloaded')).toBeVisible();
    });

    test('looks for the new chapters of one manga from its own page', async () => {
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        fake.laterChapters = [103];
        await session.page.getByRole('button', { name: 'LOOK FOR NEW CHAPTERS' }).click();
        await expect(session.page.locator('.toast').filter({ hasText: '1 new chapter(s) added to the library: One Piece' }).first()).toBeVisible();
        await goTo(session.page, 'UPDATES');
        await expect(session.page.getByTestId('manga-update')).toHaveCount(1);
        await expect(session.page.getByTestId('manga-update').first().getByText('MANUAL')).toBeVisible();
    });

    test('downloads the new chapters the check finds when the setting is on', async () => {
        session = await launch({ mangaAutoDownloadNew: true });
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        fake.laterChapters = [103];
        await session.page.getByRole('button', { name: 'LOOK FOR NEW CHAPTERS' }).click();
        await expect.poll(() => {return fake.graphqlRequests('fetchChapterPages').length}, { timeout: 30000 }).toBeGreaterThan(0);
        await expect.poll(() => {return existsSync(join(mangaFolder(), 'One Piece'))}, { timeout: 30000 }).toBe(true);
    });

    test('keeps a history of reading that goes back to the manga in the library, and can be cleared', async () => {
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        await session.page.getByRole('button', { name: 'START READING' }).click();
        const reader = session.page.getByRole('region', { name: 'Reader' });
        await expect(reader.getByText('1 / 3')).toBeVisible();
        await session.page.keyboard.press('ArrowRight');
        await expect(reader.getByText('2 / 3')).toBeVisible();
        await session.page.waitForTimeout(1200);
        await session.page.keyboard.press('Escape');
        await goTo(session.page, 'HISTORY');
        const entry = session.page.getByTestId('manga-history-entry');
        await expect(entry).toHaveCount(1);
        await expect(entry).toContainText('One Piece');
        await expect(entry).toContainText('Romance Dawn · page 2 of 3');
        await expect(entry.getByText('IN THE LIBRARY')).toBeVisible();
        await expect(session.page.getByTestId('manga-history-day').locator('ul.cover-grid')).toHaveCount(1);
        await expect(entry).toHaveClass(/\bcover-card\b/);
        await expect(entry.locator('.cover-card__body > .job__head .history__meta')).toHaveText('Romance Dawn · page 2 of 3');
        await expect(entry.locator('.cover-card__footer .job__badges')).toHaveText('IN THE LIBRARY');
        await expect(entry.locator('.cover-card__footer .job__actions').getByRole('button', { name: 'Remove from the history: One Piece' })).toBeVisible();
        await entry.getByRole('button', { name: 'Open: One Piece' }).click();
        await expect(session.page.getByRole('button', { name: 'READ: Romance Dawn', exact: true })).toBeVisible();
        await expect(session.page.getByRole('navigation', { name: 'Manga' }).getByRole('button', { name: 'LIBRARY', exact: true })).toHaveAttribute('aria-current', 'page');
        await expect(session.page.getByRole('button', { name: 'CONTINUE READING' })).toBeVisible();

        await goTo(session.page, 'HISTORY');
        await session.page.getByRole('button', { name: 'CLEAR HISTORY' }).click();
        await session.page.getByRole('dialog').getByRole('button', { name: 'REMOVE', exact: true }).click();
        await expect(session.page.getByTestId('manga-history-entry')).toHaveCount(0);
        await expect(session.page.getByText('Nothing read yet.')).toBeVisible();
    });

    test('names the series after the manga when its name is left empty, and taking that manga out of the series keeps it, with its files, and ends the series', async () => {
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        await downloadSeason(session.page);
        await waitForDownloaded(session.page);
        const file = join(mangaFolder(), 'One Piece', 'Chapter 1.cbz');
        await expect.poll(() => {return existsSync(file)}).toBe(true);
        await openOrganize(session.page);
        await expect(session.page.getByLabel('Series', { exact: true })).toHaveAttribute('placeholder', 'Empty: "One Piece", the name of the manga');
        await session.page.getByRole('button', { name: 'SAVE SERIES' }).click();
        await expect(session.page.getByText('In the series "One Piece", order 1.')).toBeVisible();
        await session.page.getByRole('button', { name: '← BACK' }).click();
        await session.page.getByRole('button', { name: 'Open series: One Piece' }).click();
        const leave = session.page.getByRole('button', { name: 'REMOVE FROM SERIES: One Piece' });
        await expect(leave).toBeEnabled();
        await expect(session.page.getByRole('button', { name: 'REMOVE: One Piece' })).toHaveCount(0);
        await leave.click();
        await expect(session.page.getByRole('dialog', { name: 'Take "One Piece" out of the series?' })).toBeVisible();
        await answerConfirm(session.page, 'Take "One Piece" out of the series?', 'REMOVE FROM SERIES');
        await expect(session.page.getByRole('dialog')).toHaveCount(0);

        await expect(session.page.getByTestId('manga-series-view')).toHaveCount(0);
        await expect(session.page.getByTestId('manga-series')).toHaveCount(0);
        const entry = session.page.getByTestId('manga-entry');
        await expect(entry).toHaveCount(1);
        await expect(entry.getByRole('heading', { name: 'One Piece' })).toBeVisible();
        await expect(entry.getByText('2 of 2 downloaded')).toBeVisible();
        expect(existsSync(file)).toBe(true);
        await entry.getByRole('button', { name: 'Open: One Piece' }).click();
        await openOrganize(session.page);
        await expect(session.page.getByText(/^In the series/)).toHaveCount(0);
    });

    test('takes one manga out of a series with two seasons: it stays in the library by itself and the series goes on with the other one', async () => {
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openSource(session.page);
        await session.page.getByRole('button', { name: 'Open: One Piece' }).click();
        await session.page.getByRole('button', { name: 'ADD TO LIBRARY' }).click();
        await session.page.getByRole('button', { name: '← BACK' }).click();
        await session.page.getByRole('button', { name: 'Open: Bleach' }).click();
        await session.page.getByRole('button', { name: 'ADD TO LIBRARY' }).click();
        await goTo(session.page, 'LIBRARY');
        for (const [title, order] of [['One Piece', '1'], ['Bleach', '2']]) {
            await session.page.getByTestId('manga-entry').filter({ hasText: title! }).getByRole('button', { name: `Open: ${title!}` }).click();
            await openOrganize(session.page);
            await session.page.getByLabel('Series', { exact: true }).fill('Pirates');
            await session.page.getByLabel('Order').fill(order!);
            await session.page.getByRole('button', { name: 'SAVE SERIES' }).click();
            await expect(session.page.getByText(`In the series "Pirates", order ${order!}.`)).toBeVisible();
            await session.page.getByRole('button', { name: '← BACK' }).click();
        }
        await expect(session.page.getByTestId('manga-series')).toHaveCount(1);
        await expect(session.page.getByText('2 SEASONS')).toBeVisible();

        await session.page.getByRole('button', { name: 'Open series: Pirates' }).click();
        await expect(session.page.getByTestId('manga-season')).toHaveCount(2);
        await session.page.getByRole('button', { name: 'REMOVE FROM SERIES: Bleach' }).click();
        await answerConfirm(session.page, 'Take "Bleach" out of the series?', 'REMOVE FROM SERIES');
        await expect(session.page.getByTestId('manga-season')).toHaveCount(1);
        await expect(session.page.getByTestId('manga-season')).toContainText('One Piece');
        await session.page.getByRole('button', { name: 'BACK TO LIBRARY' }).click();
        await expect(session.page.getByTestId('manga-series')).toHaveCount(1);
        await expect(session.page.getByText('1 SEASON', { exact: true })).toBeVisible();
        await expect(session.page.getByTestId('manga-entry')).toHaveCount(1);
        await expect(session.page.getByTestId('manga-entry').getByRole('heading', { name: 'Bleach' })).toBeVisible();
        await expect(session.page.getByText('Library (2)')).toBeVisible();
    });

    test('does not let an order that the series has be used, and offers the next one', async () => {
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openSource(session.page);
        await session.page.getByRole('button', { name: 'Open: One Piece' }).click();
        await session.page.getByRole('button', { name: 'ADD TO LIBRARY' }).click();
        await session.page.getByRole('button', { name: '← BACK' }).click();
        await session.page.getByRole('button', { name: 'Open: Bleach' }).click();
        await session.page.getByRole('button', { name: 'ADD TO LIBRARY' }).click();
        await goTo(session.page, 'LIBRARY');
        await session.page.getByTestId('manga-entry').filter({ hasText: 'One Piece' }).getByRole('button', { name: 'Open: One Piece' }).click();
        await openOrganize(session.page);
        await session.page.getByLabel('Series', { exact: true }).fill('Pirates');
        await session.page.getByRole('button', { name: 'SAVE SERIES' }).click();
        await expect(session.page.getByText('In the series "Pirates", order 1.')).toBeVisible();
        await session.page.getByRole('button', { name: '← BACK' }).click();
        await session.page.getByTestId('manga-entry').getByRole('button', { name: 'Open: Bleach' }).click();
        await openOrganize(session.page);
        await session.page.getByLabel('Series', { exact: true }).fill('pirates');
        await expect(session.page.getByLabel('Order')).toHaveValue('2');
        await expect(session.page.getByRole('alert')).toHaveCount(0);
        await expect(session.page.getByRole('button', { name: 'SAVE SERIES' })).toBeEnabled();
        await session.page.getByLabel('Order').fill('1');
        await expect(session.page.getByRole('alert')).toContainText('Order 1 is already used by another manga of the series. The next free one is 2.');
        await expect(session.page.getByRole('button', { name: 'SAVE SERIES' })).toBeDisabled();
        await session.page.getByLabel('Order').fill('2');
        await expect(session.page.getByRole('button', { name: 'SAVE SERIES' })).toBeEnabled();
    });

    test('says in the tabs where the mangas that match the search are, only while the user searches', async () => {
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openSource(session.page);
        await session.page.getByRole('button', { name: 'Open: One Piece' }).click();
        await session.page.getByRole('button', { name: 'ADD TO LIBRARY' }).click();
        await session.page.getByRole('button', { name: '← BACK' }).click();
        await session.page.getByRole('button', { name: 'Open: Bleach' }).click();
        await session.page.getByRole('button', { name: 'ADD TO LIBRARY' }).click();
        await goTo(session.page, 'LIBRARY');
        await session.page.getByRole('button', { name: 'MANAGE GROUPS' }).click();
        for (const name of ['Mangas', 'Favorites']) {
            await session.page.getByLabel('Name of the group').fill(name);
            await session.page.getByRole('button', { name: 'CREATE', exact: true }).click();
        }
        await session.page.getByRole('button', { name: 'MANAGE GROUPS' }).click();
        await session.page.getByTestId('manga-entry').filter({ hasText: 'One Piece' }).getByRole('button', { name: 'Open: One Piece' }).click();
        await openOrganize(session.page);
        await session.page.getByRole('button', { name: 'Favorites', exact: true }).click();
        await expect(session.page.getByRole('button', { name: 'Favorites', exact: true })).toHaveAttribute('aria-pressed', 'true');
        await session.page.getByRole('button', { name: '← BACK' }).click();

        const tabs = session.page.getByRole('navigation', { name: 'Groups' });
        const search = session.page.getByLabel('Search the library');
        await expect(tabs.getByRole('button')).toHaveText(['ALL', 'Mangas', 'Favorites']);
        await expect(tabs.locator('.badge')).toHaveCount(0);

        await search.fill('one piece');
        await expect(tabs.locator('.badge')).toHaveCount(1);
        await expect(tabs.getByRole('button', { name: /Favorites/ }).locator('.badge')).toHaveText('1');
        await expect(tabs.getByRole('button', { name: /Favorites/ }).locator('.badge')).toHaveAttribute('aria-label', '1 match(es) for the search');
        await expect(session.page.getByText('// NO MANGA IN THE LIBRARY MATCHES THIS SEARCH.')).toBeVisible();

        await search.fill('bleach');
        await expect(tabs.locator('.badge')).toHaveCount(1);
        await expect(tabs.getByRole('button', { name: /ALL/ }).locator('.badge')).toHaveText('1');
        await expect(session.page.getByTestId('manga-entry').getByRole('heading', { name: 'Bleach' })).toBeVisible();

        await search.fill('');
        await expect(tabs.locator('.badge')).toHaveCount(0);
        await expect(tabs.getByRole('button')).toHaveText(['ALL', 'Mangas', 'Favorites']);
    });

    test('goes on to the season that comes after (or before) in the series when the chapters of a season end', async () => {
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openSource(session.page);
        await session.page.getByRole('button', { name: 'Open: One Piece' }).click();
        await session.page.getByRole('button', { name: 'ADD TO LIBRARY' }).click();
        await session.page.getByRole('button', { name: '← BACK' }).click();
        await session.page.getByRole('button', { name: 'Open: Bleach' }).click();
        await session.page.getByRole('button', { name: 'ADD TO LIBRARY' }).click();
        await goTo(session.page, 'LIBRARY');
        await session.page.getByTestId('manga-entry').filter({ hasText: 'One Piece' }).getByRole('button', { name: 'Open: One Piece' }).click();
        await openOrganize(session.page);
        await session.page.getByLabel('Series', { exact: true }).fill('Pirates');
        await session.page.getByRole('button', { name: 'SAVE SERIES' }).click();
        await expect(session.page.getByText('In the series "Pirates", order 1.')).toBeVisible();
        await session.page.getByRole('button', { name: '← BACK' }).click();
        await session.page.getByTestId('manga-entry').getByRole('button', { name: 'Open: Bleach' }).click();
        await openOrganize(session.page);
        await session.page.getByLabel('Series', { exact: true }).fill('pirates');
        await session.page.getByLabel('Order').fill('2');
        await session.page.getByRole('button', { name: 'SAVE SERIES' }).click();
        await expect(session.page.getByText('In the series "Pirates", order 2.')).toBeVisible();

        await session.page.getByRole('button', { name: 'READ: Romance Dawn', exact: true }).click();
        const reader = session.page.getByRole('region', { name: 'Reader' });
        const previous = reader.getByRole('button', { name: 'PREVIOUS CHAPTER', exact: true });
        const next = reader.getByRole('button', { name: 'NEXT CHAPTER', exact: true });
        await expect(reader.getByText('Bleach · Romance Dawn')).toBeVisible();
        await expect(previous).toBeEnabled();
        await reader.getByRole('button', { name: 'READER SETTINGS' }).click();
        await reader.getByLabel('Reading mode').selectOption('webtoon');
        await reader.getByRole('button', { name: 'READER SETTINGS' }).click({ force: true });
        await expect(reader.getByTestId('reader-zone-start')).toContainText('The Great Race');
        await expect(reader.getByTestId('reader-zone-start')).not.toContainText('This is the first chapter.');
        await previous.click();
        await expect(reader.getByText('One Piece · The Great Race')).toBeVisible();
        await expect(next).toBeEnabled();
        await expect(reader.getByTestId('reader-zone-end')).toContainText('Romance Dawn');
        await expect(reader.getByTestId('reader-zone-end')).not.toContainText('This is the last chapter.');

        await next.click();
        await expect(reader.getByText('Bleach · Romance Dawn')).toBeVisible();
        await next.click();
        await expect(reader.getByText('Bleach · The Great Race')).toBeVisible();
        await expect(next).toBeDisabled();
        await expect(reader.getByTestId('reader-zone-end')).toContainText('This is the last chapter.');

        await previous.click();
        await previous.click();
        await previous.click();
        await expect(reader.getByText('One Piece · Romance Dawn')).toBeVisible();
        await expect(previous).toBeDisabled();
    });

    test('has the tabs gathered in one list on a very narrow window', async () => {
        session = await launch();
        await openManga(session.page);
        await session.app.evaluate(({ BrowserWindow }) => {
            const win = BrowserWindow.getAllWindows()[0]!;
            win.unmaximize();
            win.setSize(480, 700);
        });
        const menu = session.page.getByRole('combobox', { name: 'Manga' });
        await expect(menu).toBeVisible();
        await expect(session.page.getByRole('navigation', { name: 'Manga' }).getByRole('button', { name: 'LIBRARY', exact: true })).toBeHidden();
        await expect(session.page.getByRole('button', { name: 'DOWNLOADS (0)' })).toBeVisible();
        await menu.selectOption('history');
        await expect(session.page.getByText('Nothing read yet.')).toBeVisible();
        await expect(menu).toHaveValue('history');
    });
});

test.describe('manga chapters that lack pages', () => {
    const MISSING_PAGE = '/api/v1/chapter/101/page/1';
    const FAILS_FOR_GOOD = 1000;

    function pageRequests(path: string): number {
        return fake.requests.filter((item) => {
            return item.path === path;
        }).length;
    }

    async function waitForIncomplete(page: Page): Promise<void> {
        await expect(page.locator('.toast').filter({ hasText: 'Download finished without 1 page(s): One Piece · Romance Dawn' })).toBeVisible({ timeout: 25000 });
        await expect(page.getByRole('button', { name: 'DOWNLOADS (0)' })).toBeVisible({ timeout: 20000 });
    }

    test('finishes the chapter without the page that fails, marks it as incomplete, and downloads the missing page with RETRY', async () => {
        test.setTimeout(60000);
        fake.failTimes.set(MISSING_PAGE, FAILS_FOR_GOOD);
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        await downloadSeason(session.page);
        await waitForIncomplete(session.page);

        expect(pageRequests(MISSING_PAGE)).toBe(3);
        expect(pageRequests('/api/v1/chapter/101/page/0')).toBe(1);
        expect(pageRequests('/api/v1/chapter/101/page/2')).toBe(1);
        expect(
            fake.graphqlRequests('fetchChapterPages').filter((item) => {
                return item.variables?.['chapterId'] === 101;
            })
        ).toHaveLength(1);
        const file = join(mangaFolder(), 'One Piece', 'Chapter 1.cbz');
        await expect.poll(() => {return readdirSync(join(mangaFolder(), 'One Piece')).sort()}).toEqual(['Chapter 1.cbz', 'Chapter 2.cbz', 'pullwave.json']);
        const entries = readZipEntries(readFileSync(file));
        expect(entries.map((entry) => {return entry.name})).toEqual(['001.jpg', '003.jpg', 'ComicInfo.xml']);
        expect(entries[2]!.data.toString('utf-8')).toContain('<PageCount>2</PageCount>');

        const first = session.page.getByTestId('manga-chapter').filter({ hasText: 'Romance Dawn' });
        const second = session.page.getByTestId('manga-chapter').filter({ hasText: 'The Great Race' });
        await expect(first.getByText('Incomplete', { exact: true })).toHaveClass(/badge--incomplete/);
        await expect(first.getByText('Incomplete', { exact: true })).toHaveCSS('color', 'rgb(161, 92, 7)');
        await expect(first.getByText('Downloaded', { exact: true })).toHaveCount(0);
        await expect(second.getByText('Downloaded', { exact: true })).toBeVisible();
        await expect(second.getByRole('button', { name: /^RETRY/ })).toHaveCount(0);

        await first.getByRole('button', { name: 'RETRY: Romance Dawn' }).click();
        await expect(session.page.locator('.toast').filter({ hasText: 'Could not download the missing pages: The server answered 500 for a page' })).toBeVisible({ timeout: 15000 });
        await expect(first.getByText('Incomplete', { exact: true })).toBeVisible();
        await expect(first.getByRole('button', { name: 'RETRY: Romance Dawn' })).toBeEnabled();
        expect(readZipEntries(readFileSync(file)).map((entry) => {return entry.name})).toEqual(['001.jpg', '003.jpg', 'ComicInfo.xml']);

        fake.failTimes.clear();
        const before = pageRequests(MISSING_PAGE);
        await first.getByRole('button', { name: 'RETRY: Romance Dawn' }).click();
        await expect(session.page.locator('.toast').filter({ hasText: 'The missing pages were downloaded.' })).toBeVisible({ timeout: 15000 });
        await expect(first.getByText('Downloaded', { exact: true })).toBeVisible();
        await expect(first.getByText('Incomplete', { exact: true })).toHaveCount(0);
        await expect(first.getByRole('button', { name: /^RETRY/ })).toHaveCount(0);
        expect(pageRequests(MISSING_PAGE)).toBe(before + 1);
        expect(pageRequests('/api/v1/chapter/101/page/0')).toBe(1);
        const repaired = readZipEntries(readFileSync(file));
        expect(repaired.map((entry) => {return entry.name})).toEqual(['001.jpg', '002.jpg', '003.jpg', 'ComicInfo.xml']);
        expect([...repaired[1]!.data]).toEqual([...JPEG]);
        expect(repaired[3]!.data.toString('utf-8')).toContain('<PageCount>3</PageCount>');
        expect(readdirSync(join(mangaFolder(), 'One Piece')).sort()).toEqual(['Chapter 1.cbz', 'Chapter 2.cbz', 'pullwave.json']);
    });

    test('warns at the missing page of the reader and downloads it from there', async () => {
        test.setTimeout(60000);
        fake.pagesArePicture = true;
        fake.failTimes.set(MISSING_PAGE, FAILS_FOR_GOOD);
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        await downloadSeason(session.page);
        await waitForIncomplete(session.page);

        await session.page.getByRole('button', { name: 'READ: Romance Dawn', exact: true }).click();
        const reader = session.page.getByRole('region', { name: 'Reader' });
        await expect(reader.getByText('1 / 3')).toBeVisible();
        await expect(reader.getByRole('img')).toHaveCount(1);
        await session.page.keyboard.press('ArrowRight');
        await expect(reader.getByText('2 / 3')).toBeVisible();
        await expect(reader.getByRole('alert')).toHaveText('Page 2 was not downloaded.');
        await expect(reader.getByRole('button', { name: 'TRY AGAIN' })).toHaveCount(0);

        await reader.getByRole('button', { name: 'DOWNLOAD PAGE' }).click();
        await expect(reader.getByRole('alert')).toHaveText(['Page 2 was not downloaded.', 'The page could not be downloaded. Try again.'], { timeout: 15000 });
        await expect(reader.getByRole('button', { name: 'DOWNLOAD PAGE' })).toBeEnabled();

        fake.failTimes.clear();
        await reader.getByRole('button', { name: 'DOWNLOAD PAGE' }).click();
        const image = reader.getByRole('img');
        await expect(image).toHaveCount(1, { timeout: 15000 });
        await expect.poll(() => {
            return image.evaluate((element: HTMLImageElement) => {return element.complete && element.naturalWidth > 0}).catch(() => {return false});
        }).toBe(true);
        await expect(reader.getByRole('alert')).toHaveCount(0);
        expect(pageRequests('/api/v1/chapter/101/page/0')).toBe(1);
        expect(pageRequests(MISSING_PAGE)).toBe(7);
        const file = join(mangaFolder(), 'One Piece', 'Chapter 1.cbz');
        expect(readZipEntries(readFileSync(file)).map((entry) => {return entry.name})).toEqual(['001.png', '002.png', '003.png', 'ComicInfo.xml']);

        await reader.getByRole('button', { name: '← CLOSE' }).click();
        const first = session.page.getByTestId('manga-chapter').filter({ hasText: 'Romance Dawn' });
        await expect(first.getByText('Downloaded', { exact: true })).toBeVisible();
        await expect(first.getByText('Incomplete', { exact: true })).toHaveCount(0);
    });

    test('downloads the pages incomplete chapters lack with the button that downloads what is missing of the season', async () => {
        test.setTimeout(60000);
        fake.failTimes.set(MISSING_PAGE, FAILS_FOR_GOOD);
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        await downloadSeason(session.page);
        await waitForIncomplete(session.page);
        const first = session.page.getByTestId('manga-chapter').filter({ hasText: 'Romance Dawn' });
        await expect(first.getByText('Incomplete', { exact: true })).toBeVisible();

        fake.failTimes.clear();
        await downloadSeason(session.page);
        await expect(first.getByText('Downloaded', { exact: true })).toBeVisible({ timeout: 15000 });
        await expect(first.getByText('Incomplete', { exact: true })).toHaveCount(0);
        const file = join(mangaFolder(), 'One Piece', 'Chapter 1.cbz');
        expect(readZipEntries(readFileSync(file)).map((entry) => {return entry.name})).toEqual(['001.jpg', '002.jpg', '003.jpg', 'ComicInfo.xml']);
        expect(readdirSync(join(mangaFolder(), 'One Piece')).sort()).toEqual(['Chapter 1.cbz', 'Chapter 2.cbz', 'pullwave.json']);
        expect(pageRequests('/api/v1/chapter/102/page/0')).toBe(1);
    });
});

test.describe('manga: the orders kept, the cover behind the page and what to go on with', () => {
    test('offers the extensions on the block of the manga of the home screen, the browse once an extension gives a source, and the updates once the library has a manga', async () => {
        session = await launch();
        const homeButton = session.page.getByRole('button', { name: 'HOME', exact: true });
        const mangaCard = session.page.getByRole('region', { name: 'Home' }).locator('.section-card--manga');
        await homeButton.click();
        await expect(mangaCard.getByRole('button')).toHaveText(['EXTENSIONS', 'LIBRARY']);
        await mangaCard.getByRole('button', { name: 'EXTENSIONS: MANGA' }).click();
        await expect(session.page.getByRole('navigation', { name: 'Manga' }).getByRole('button', { name: 'EXTENSIONS', exact: true })).toHaveAttribute('aria-current', 'page');

        await installExtension(session.page);
        await openSource(session.page);
        await homeButton.click();
        await expect(mangaCard.getByRole('button')).toHaveText(['BROWSE', 'LIBRARY']);
        await mangaCard.getByRole('button', { name: 'BROWSE: MANGA' }).click();
        await expect(session.page.getByRole('navigation', { name: 'Manga' }).getByRole('button', { name: 'BROWSE', exact: true })).toHaveAttribute('aria-current', 'page');

        await openOnePieceInLibrary(session.page);
        await homeButton.click();
        await expect(mangaCard.getByRole('button')).toHaveText(['UPDATES', 'LIBRARY']);
    });

    test('keeps the order of the chapters of each manga and of each filter of the library when the app opens again', async () => {
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        const chapterNames = session.page.getByTestId('manga-chapter').locator('.row-link');
        await expect(chapterNames).toHaveText(['Romance Dawn', 'The Great Race']);
        await session.page.getByRole('combobox', { name: 'Sort by' }).selectOption('desc');
        await expect(chapterNames).toHaveText(['The Great Race', 'Romance Dawn']);
        await session.page.getByRole('button', { name: '← BACK', exact: true }).click();
        await goTo(session.page, 'LIBRARY');
        await session.page.getByRole('combobox', { name: 'Sort by' }).selectOption('za');
        await expect(session.page.getByRole('combobox', { name: 'Sort by' })).toHaveValue('za');
        await expect(session.page.getByRole('option', { name: 'Z–A' })).toHaveCount(1);
        const libraryOrder = session.page.getByRole('combobox', { name: 'Sort by' });
        await session.page.getByRole('button', { name: /^NEW \(/ }).click();
        await expect(libraryOrder).toHaveValue('recent');
        await libraryOrder.selectOption('az');
        await session.page.getByRole('button', { name: /^ALL \(/ }).click();
        await expect(libraryOrder).toHaveValue('za');

        await session.app.close();
        session = await launch();
        await openManga(session.page);
        await goTo(session.page, 'LIBRARY');
        await expect(session.page.getByRole('combobox', { name: 'Sort by' })).toHaveValue('za');
        await session.page.getByRole('button', { name: /^NEW \(/ }).click();
        await expect(session.page.getByRole('combobox', { name: 'Sort by' })).toHaveValue('az');
        await session.page.getByRole('button', { name: /^ALL \(/ }).click();
        await expect(session.page.getByRole('combobox', { name: 'Sort by' })).toHaveValue('za');
        await session.page.getByTestId('manga-entry').getByRole('button', { name: 'Open: One Piece' }).click();
        await expect(session.page.getByRole('combobox', { name: 'Sort by' })).toHaveValue('desc');
        await expect(session.page.getByTestId('manga-chapter').locator('.row-link')).toHaveText(['The Great Race', 'Romance Dawn']);
    });

    test('puts the manga just read first in the library sorted by last read, every time one is read', async () => {
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openSource(session.page);
        await session.page.getByRole('button', { name: 'Open: One Piece' }).click();
        await session.page.getByRole('button', { name: 'ADD TO LIBRARY' }).click();
        await session.page.getByRole('button', { name: '← BACK' }).click();
        await session.page.getByRole('button', { name: 'Open: Bleach' }).click();
        await session.page.getByRole('button', { name: 'ADD TO LIBRARY' }).click();
        await goTo(session.page, 'LIBRARY');
        const libraryOrder = session.page.getByRole('combobox', { name: 'Sort by' });
        await libraryOrder.selectOption('last');
        await expect(libraryOrder).toHaveValue('last');
        const titles = session.page.getByTestId('manga-entry').locator('.row-link');
        await expect(titles).toHaveText(['Bleach', 'One Piece']);
        const reader = session.page.getByRole('region', { name: 'Reader' });
        const readFromLibrary = async (title: string): Promise<void> => {
            await session.page.getByTestId('manga-entry').getByRole('button', { name: `Open: ${title}` }).click();
            await session.page.getByRole('button', { name: 'READ: Romance Dawn', exact: true }).click();
            await expect(reader.getByText(`${title} · Romance Dawn`)).toBeVisible();
            await session.page.keyboard.press('Escape');
            await expect(reader).toHaveCount(0);
            await session.page.getByRole('button', { name: '← BACK', exact: true }).click();
        };

        await readFromLibrary('One Piece');
        await expect(titles).toHaveText(['One Piece', 'Bleach']);
        await readFromLibrary('Bleach');
        await expect(titles).toHaveText(['Bleach', 'One Piece']);
        await readFromLibrary('One Piece');
        await expect(titles).toHaveText(['One Piece', 'Bleach']);
        await expect(libraryOrder).toHaveValue('last');
    });

    test('puts first in the library sorted by the last chapter added the manga whose chapter arrived last, not the one added last', async () => {
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        fake.laterChapters = [103];
        await session.page.getByRole('button', { name: 'LOOK FOR NEW CHAPTERS' }).click();
        await expect(session.page.locator('.toast').filter({ hasText: '1 new chapter(s) added to the library: One Piece' }).first()).toBeVisible();
        await session.page.getByRole('button', { name: '← BACK', exact: true }).click();
        await openSource(session.page);
        await session.page.getByRole('button', { name: 'Open: Bleach' }).click();
        await session.page.getByRole('button', { name: 'ADD TO LIBRARY' }).click();
        await goTo(session.page, 'LIBRARY');
        const libraryOrder = session.page.getByRole('combobox', { name: 'Sort by' });
        const titles = session.page.getByTestId('manga-entry').locator('.row-link');
        await expect(libraryOrder).toHaveValue('recent');
        await expect(titles).toHaveText(['Bleach', 'One Piece']);

        await expect(libraryOrder.locator('option', { hasText: 'Last chapter added' })).toHaveAttribute('value', 'arrival');
        await libraryOrder.selectOption('arrival');
        await expect(libraryOrder).toHaveValue('arrival');
        await expect(titles).toHaveText(['One Piece', 'Bleach']);

        fake.laterChapters = [103, 104];
        await session.page.getByTestId('manga-entry').getByRole('button', { name: 'Open: Bleach' }).click();
        await session.page.getByRole('button', { name: 'LOOK FOR NEW CHAPTERS' }).click();
        await expect(session.page.locator('.toast').filter({ hasText: 'new chapter(s) added to the library: Bleach' }).first()).toBeVisible();
        await session.page.getByRole('button', { name: '← BACK', exact: true }).click();
        await expect(titles).toHaveText(['Bleach', 'One Piece']);
        await expect(libraryOrder).toHaveValue('arrival');
    });

    test('counts on each installed extension the mangas of the library, and opens a manga of it in the library from the window of its cards', async () => {
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        const extension = session.page.getByTestId('manga-extension').filter({ hasText: 'Tachiyomi: Fake Dex' });
        const count = extension.getByRole('button', { name: '0 manga(s) in the library: Tachiyomi: Fake Dex' });
        await expect(count).toHaveText('0');
        await expect(count).toBeDisabled();

        await openSource(session.page);
        await session.page.getByRole('button', { name: 'Open: One Piece' }).click();
        await session.page.getByRole('button', { name: 'ADD TO LIBRARY' }).click();
        await session.page.getByRole('button', { name: '← BACK' }).click();
        await session.page.getByRole('button', { name: 'Open: Bleach' }).click();
        await session.page.getByRole('button', { name: 'ADD TO LIBRARY' }).click();
        await goTo(session.page, 'EXTENSIONS');
        const filled = extension.getByRole('button', { name: '2 manga(s) in the library: Tachiyomi: Fake Dex' });
        await expect(filled).toHaveText('2');
        await expect(filled).toBeEnabled();
        await expect(filled).toHaveAttribute('title', '2 manga(s) in the library');
        await expect(filled.locator('xpath=following-sibling::*[1]')).toHaveText('INSTALLED');

        await filled.click();
        const dialog = session.page.getByRole('dialog', { name: 'Manga of Tachiyomi: Fake Dex in the library' });
        await expect(dialog).toBeVisible();
        await expect(dialog.getByTestId('manga-entry').getByRole('heading', { level: 3 })).toHaveText(['Bleach', 'One Piece']);
        await expect(dialog.getByTestId('manga-entry').first().getByText('0 of 2 downloaded')).toBeVisible();
        await expect(dialog.getByTestId('manga-source-name').first()).toHaveText('Fake Dex · EN');
        await dialog.getByRole('button', { name: 'CLOSE' }).click();
        await expect(dialog).toHaveCount(0);

        await filled.click();
        await session.page.keyboard.press('Escape');
        await expect(dialog).toHaveCount(0);

        await filled.click();
        await dialog.getByRole('button', { name: 'Open: Bleach' }).click();
        await expect(dialog).toHaveCount(0);
        await expect(session.page.getByRole('navigation', { name: 'Manga' }).getByRole('button', { name: 'LIBRARY', exact: true })).toHaveAttribute('aria-current', 'page');
        const page = session.page.getByRole('region', { name: 'Bleach' });
        await expect(page.getByRole('heading', { level: 2 })).toHaveText('Bleach');
        await expect(page.getByRole('button', { name: 'READ: Romance Dawn', exact: true })).toBeVisible();
        await page.getByRole('button', { name: '← BACK', exact: true }).click();
        await expect(session.page.getByTestId('manga-entry').getByRole('heading', { level: 3 })).toHaveText(['Bleach', 'One Piece']);
    });

    test('makes the window of the mangas of an extension as wide as the app, with more columns on wider screens and no sideways scroll, even with the edge card under the mouse', async () => {
        fake.pagedList = true;
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openSource(session.page);
        for (let id = 100; id < 112; id += 1) {
            await session.page.getByRole('button', { name: `Open: Title ${id}`, exact: true }).click();
            await session.page.getByRole('button', { name: 'ADD TO LIBRARY' }).click();
            await expect(session.page.getByRole('button', { name: 'GO TO LIBRARY' })).toBeVisible();
            await session.page.getByRole('button', { name: '← BACK' }).click();
        }
        await goTo(session.page, 'EXTENSIONS');
        const count = session.page.getByRole('button', { name: '12 manga(s) in the library: Tachiyomi: Fake Dex' });
        const dialog = session.page.getByRole('dialog', { name: 'Manga of Tachiyomi: Fake Dex in the library' });

        const sizes = [
            { width: 700, height: 600, modalWidth: 668, columns: 4 },
            { width: 1100, height: 780, modalWidth: 1000, columns: 4 },
            { width: 1920, height: 1080, modalWidth: 1400, columns: 7 },
            { width: 3440, height: 1440, modalWidth: 2880, columns: 12 }
        ];
        for (const size of sizes) {
            await session.page.setViewportSize({ width: size.width, height: size.height });
            await count.click();
            await expect(dialog.getByTestId('manga-entry')).toHaveCount(12);
            await expect(dialog.getByRole('button', { name: 'Open: Bleach' }).first()).toBeFocused();
            const edgeCover = await session.page.evaluate((columns) => {
                const cards = Array.from(document.querySelectorAll('.modal__grid .cover-card'));
                const box = cards[columns - 1]!.querySelector('.cover')!.getBoundingClientRect();
                return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
            }, size.columns);
            await session.page.mouse.move(edgeCover.x, edgeCover.y);
            await expect
                .poll(async () => {
                    return session.page.evaluate(() => {
                        const modal = document.querySelector('.modal')!;
                        const grid = document.querySelector('.modal__grid')!;
                        const firstRowTop = grid.querySelector('.cover-card')!.getBoundingClientRect().top;
                        return {
                            modalWidth: Math.round(modal.getBoundingClientRect().width),
                            modalSideways: modal.scrollWidth - modal.clientWidth,
                            gridSideways: grid.scrollWidth - grid.clientWidth,
                            columns: Array.from(grid.querySelectorAll('.cover-card')).filter((card) => {
                                return Math.abs(card.getBoundingClientRect().top - firstRowTop) < 2;
                            }).length
                        };
                    });
                })
                .toEqual({ modalWidth: size.modalWidth, modalSideways: 0, gridSideways: 0, columns: size.columns });
            await session.page.keyboard.press('Escape');
            await expect(dialog).toHaveCount(0);
        }
    });

    test('keeps the order of the library for each tab of groups, even after the app is closed and opened again', async () => {
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        await session.page.getByRole('button', { name: '← BACK', exact: true }).click();
        await session.page.getByRole('button', { name: 'MANAGE GROUPS' }).click();
        for (const name of ['Mangas', 'Manhwas']) {
            await session.page.getByLabel('Name of the group').fill(name);
            await session.page.getByRole('button', { name: 'CREATE', exact: true }).click();
        }
        const tabs = session.page.getByRole('navigation', { name: 'Groups' });
        const order = session.page.getByRole('combobox', { name: 'Sort by' });
        await expect(tabs.getByRole('button')).toHaveText(['ALL', 'Mangas', 'Manhwas']);

        await order.selectOption('za');
        await tabs.getByRole('button', { name: 'Mangas', exact: true }).click();
        await expect(order).toHaveValue('recent');
        await order.selectOption('az');
        await tabs.getByRole('button', { name: 'Manhwas', exact: true }).click();
        await expect(order).toHaveValue('recent');
        await tabs.getByRole('button', { name: 'ALL', exact: true }).click();
        await expect(order).toHaveValue('za');
        await tabs.getByRole('button', { name: 'Mangas', exact: true }).click();
        await expect(order).toHaveValue('az');

        await session.app.close();
        session = await launch();
        await openManga(session.page);
        await goTo(session.page, 'LIBRARY');
        const reopenedTabs = session.page.getByRole('navigation', { name: 'Groups' });
        const reopenedOrder = session.page.getByRole('combobox', { name: 'Sort by' });
        await expect(reopenedOrder).toHaveValue('za');
        await reopenedTabs.getByRole('button', { name: 'Mangas', exact: true }).click();
        await expect(reopenedOrder).toHaveValue('az');
        await reopenedTabs.getByRole('button', { name: 'Manhwas', exact: true }).click();
        await expect(reopenedOrder).toHaveValue('recent');
    });

    test('puts no blurred cover behind the page of a manga, also when the user comes back to it from the settings', async () => {
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        await expect(session.page.locator('.manga__head.detail-hero .cover')).toBeVisible();
        await expect(session.page.locator('.backdrop')).toHaveCount(0);

        await session.page.getByRole('button', { name: 'SETTINGS (GLOBAL)', exact: true }).click();
        await openManga(session.page);
        await expect(session.page.getByRole('button', { name: 'READ: Romance Dawn', exact: true })).toBeVisible();
        await expect(session.page.locator('.backdrop')).toHaveCount(0);
    });

    test('offers the next chapter on the home screen once a chapter was read to its last page, and nothing to go on with once the last one was', async () => {
        fake.pagesArePicture = true;
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        const reader = session.page.getByRole('region', { name: 'Reader' });
        await session.page.getByRole('button', { name: 'READ: Romance Dawn', exact: true }).click();
        await expect(reader.getByText('1 / 3')).toBeVisible();
        await session.page.keyboard.press('End');
        await expect(reader.getByText('3 / 3')).toBeVisible();
        await session.page.waitForTimeout(1200);
        await session.page.keyboard.press('Escape');
        await expect(reader).toHaveCount(0);

        await session.page.getByRole('button', { name: 'HOME', exact: true }).click();
        const highlights = session.page.getByRole('region', { name: 'Highlights' });
        await expect(highlights.getByRole('heading', { level: 2 }).first()).toHaveText('One Piece');
        await expect(highlights.getByText('CONTINUE READING')).toBeVisible();
        await expect(highlights.getByText('The Great Race', { exact: true })).toBeVisible();

        await highlights.getByRole('button', { name: '▶ OPEN: One Piece' }).click();
        await session.page.getByRole('button', { name: 'READ: The Great Race', exact: true }).click();
        await expect(reader.getByText('1 / 3')).toBeVisible();
        await session.page.keyboard.press('End');
        await expect(reader.getByText('3 / 3')).toBeVisible();
        await session.page.waitForTimeout(1200);
        await session.page.keyboard.press('Escape');
        await expect(reader).toHaveCount(0);

        await session.page.getByRole('button', { name: 'HOME', exact: true }).click();
        const home = session.page.getByRole('region', { name: 'Home' });
        await expect(home).toBeVisible();
        await expect(home.getByText('CONTINUE READING')).toHaveCount(0);
        await expect(home.getByText('The Great Race', { exact: true })).toHaveCount(0);
    });

    function animeFolder(): string {
        return join(workDir, 'anime');
    }

    test('shows the disk space, what the manga folder takes and what the anime folder takes, with the numbers counting up', async () => {
        mkdirSync(join(mangaFolder(), 'One Piece'), { recursive: true });
        mkdirSync(join(animeFolder(), 'Some Show'), { recursive: true });
        writeFileSync(join(mangaFolder(), 'One Piece', 'Chapter 1.cbz'), Buffer.alloc(2 * 1024 * 1024));
        writeFileSync(join(mangaFolder(), 'extra.bin'), Buffer.alloc(1024 * 1024));
        writeFileSync(join(animeFolder(), 'Some Show', 'ep1.mp4'), Buffer.alloc(5 * 1024 * 1024));
        session = await launch({ animeDownloadDir: animeFolder() });
        await openManga(session.page);
        await goTo(session.page, 'SETTINGS');
        const chart = session.page.getByTestId('disk-usage-manga');
        await expect(chart.getByText('DISK SPACE')).toBeVisible();
        await expect(chart.getByTestId('disk-folder')).toHaveText('3.0 MiB', { timeout: 10000 });
        await expect(chart.getByTestId('disk-sibling')).toHaveText('5.0 MiB', { timeout: 10000 });
        await expect(chart.getByText('This folder')).toBeVisible();
        await expect(chart.getByText('Anime folder')).toBeVisible();
        await expect(chart.getByText('Manga folder')).toHaveCount(0);
        await expect(chart.getByText('Other files')).toBeVisible();
        await expect(chart.getByText('Free', { exact: true })).toBeVisible();
        await expect(chart.getByTestId('disk-sibling-note')).toHaveCount(0);
        await expect(chart.getByTestId('disk-percent')).toHaveText(/^\d+%$/);
        await expect(chart.getByTestId('disk-free')).toHaveText(/^\d+(\.\d)? (GiB|TiB|MiB)$/);
        await expect(chart.getByTestId('disk-others')).toHaveText(/^\d+(\.\d)? (B|KiB|MiB|GiB|TiB)$/);
        await expect(chart.locator('.disk__segment--folder')).toHaveAttribute('stroke-dasharray', /^\d+(\.\d+)? \d+(\.\d+)?$/);
        await expect(chart.locator('.disk__segment--sibling')).toHaveAttribute('stroke-dasharray', /^\d+(\.\d+)? \d+(\.\d+)?$/);
        await expectSiblingAfterFolder(chart);
        await expect(chart.getByRole('img')).toHaveAttribute('aria-label', /^Disk space of the folder: 3\.0 MiB in the folder, Anime folder 5\.0 MiB, .* in other files, .* free of .*$/);
        await expect(session.page.getByTestId('disk-usage-anime')).toHaveCount(0);

        writeFileSync(join(mangaFolder(), 'more.bin'), Buffer.alloc(1024 * 1024));
        writeFileSync(join(animeFolder(), 'ep2.mp4'), Buffer.alloc(1024 * 1024));
        await chart.getByRole('button', { name: 'REFRESH' }).click();
        await expect(chart.getByTestId('disk-folder')).toHaveText('4.0 MiB', { timeout: 10000 });
        await expect(chart.getByTestId('disk-sibling')).toHaveText('6.0 MiB', { timeout: 10000 });
    });

    test('shows the anime folder as empty when it has no files yet', async () => {
        session = await launch({ animeDownloadDir: animeFolder() });
        await openManga(session.page);
        await goTo(session.page, 'SETTINGS');
        const chart = session.page.getByTestId('disk-usage-manga');
        await expect(chart.getByText('Anime folder')).toBeVisible({ timeout: 10000 });
        await expect(chart.getByTestId('disk-sibling')).toHaveText('0 B');
        await expect(chart.locator('.disk__segment--sibling')).toHaveAttribute('stroke-dasharray', '0 100');
        await expect(chart.getByTestId('disk-sibling-note')).toHaveCount(0);
    });

    test('warns that the folders overlap and counts the files once when the anime folder is inside the manga folder', async () => {
        const inside = join(mangaFolder(), 'anime');
        mkdirSync(inside, { recursive: true });
        writeFileSync(join(mangaFolder(), 'Chapter 1.cbz'), Buffer.alloc(3 * 1024 * 1024));
        writeFileSync(join(inside, 'ep1.mp4'), Buffer.alloc(1024 * 1024));
        session = await launch({ animeDownloadDir: inside });
        await openManga(session.page);
        await goTo(session.page, 'SETTINGS');
        const chart = session.page.getByTestId('disk-usage-manga');
        await expect(chart.getByTestId('disk-folder')).toHaveText('4.0 MiB', { timeout: 10000 });
        await expect(chart.getByTestId('disk-sibling')).toHaveText('1.0 MiB', { timeout: 10000 });
        await expect(chart.getByTestId('disk-sibling-note')).toHaveText('The folders overlap, so these files are counted only once.');
        await expectNoSiblingInRing(chart);
    });

    test('warns that the folders overlap when both sections use the same folder', async () => {
        mkdirSync(mangaFolder(), { recursive: true });
        writeFileSync(join(mangaFolder(), 'Chapter 1.cbz'), Buffer.alloc(2 * 1024 * 1024));
        session = await launch({ animeDownloadDir: mangaFolder() });
        await openManga(session.page);
        await goTo(session.page, 'SETTINGS');
        const chart = session.page.getByTestId('disk-usage-manga');
        await expect(chart.getByTestId('disk-folder')).toHaveText('2.0 MiB', { timeout: 10000 });
        await expect(chart.getByTestId('disk-sibling')).toHaveText('2.0 MiB', { timeout: 10000 });
        await expect(chart.getByTestId('disk-sibling-note')).toHaveText('The folders overlap, so these files are counted only once.');
        await expectNoSiblingInRing(chart);
    });

    test('warns that the anime folder is on another disk and leaves it out of the ring', async () => {
        const otherDisk = makeFolderOnAnotherDisk(workDir);
        if (otherDisk === null) {
            test.skip(true, 'needs another disk to put the anime folder on (Linux has /dev/shm)');
            return;
        }
        try {
            const animeDir = join(otherDisk, 'anime');
            mkdirSync(animeDir, { recursive: true });
            mkdirSync(mangaFolder(), { recursive: true });
            writeFileSync(join(animeDir, 'ep1.mp4'), Buffer.alloc(2 * 1024 * 1024));
            writeFileSync(join(mangaFolder(), 'Chapter 1.cbz'), Buffer.alloc(1024 * 1024));
            session = await launch({ animeDownloadDir: animeDir });
            await openManga(session.page);
            await goTo(session.page, 'SETTINGS');
            const chart = session.page.getByTestId('disk-usage-manga');
            await expect(chart.getByTestId('disk-folder')).toHaveText('1.0 MiB', { timeout: 10000 });
            await expect(chart.getByTestId('disk-sibling')).toHaveText('2.0 MiB', { timeout: 10000 });
            await expect(chart.getByTestId('disk-sibling-note')).toHaveText('On another disk, so it is not part of the ring.');
            await expectNoSiblingInRing(chart);
        } finally {
            rmSync(otherDisk, { recursive: true, force: true });
        }
    });

    test('measures the new folder, and still shows the anime folder, once the manga folder is migrated', async () => {
        const target = join(workDir, 'moved');
        mkdirSync(target, { recursive: true });
        mkdirSync(animeFolder(), { recursive: true });
        writeFileSync(join(target, 'extra.bin'), Buffer.alloc(1024 * 1024));
        writeFileSync(join(animeFolder(), 'ep1.mp4'), Buffer.alloc(2 * 1024 * 1024));
        session = await launch({ animeDownloadDir: animeFolder() }, { PULLWAVE_STORAGE_MIGRATE_DIR: target });
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        await downloadSeason(session.page);
        await waitForDownloaded(session.page);

        await goTo(session.page, 'SETTINGS');
        const chart = session.page.getByTestId('disk-usage-manga');
        await expect(chart.getByTestId('disk-folder')).toHaveText(/^\d+(\.\d)? (B|KiB)$/, { timeout: 10000 });
        await session.page.getByTestId('manga-manage-storage').click();
        await session.page.getByTestId('storage-migrate-primary').click();
        await expect(session.page.getByTestId('storage-notice')).toHaveText(`Migrated disk "Primary Library" to "${target}" (2 files).`);
        await session.page.getByRole('button', { name: '← BACK' }).click();
        await expect(session.page.getByLabel('Manga folder')).toHaveValue(target);

        await expect(chart.getByTestId('disk-folder')).toHaveText(/^1\.\d MiB$/, { timeout: 10000 });
        await expect(chart.getByTestId('disk-sibling')).toHaveText('2.0 MiB');
        await expect(chart.getByRole('button', { name: 'REFRESH' })).toBeEnabled();
        expect(existsSync(mangaFolder())).toBe(false);
    });

    test('writes pullwave.json next to downloaded chapters, imports a manga folder into a fresh library and rejects folders outside the manga folder', async () => {
        session = await launch();
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePieceInLibrary(session.page);
        await downloadSeason(session.page);
        await waitForDownloaded(session.page);

        const metadataPath = join(mangaFolder(), 'One Piece', 'pullwave.json');
        expect(existsSync(metadataPath)).toBe(true);
        const metadata = JSON.parse(readFileSync(metadataPath, 'utf-8')) as { version: number; title: string; sourceId: string; remoteId: number };
        expect(metadata).toMatchObject({ version: 1, title: 'One Piece', sourceId: SOURCE_ID, remoteId: 7 });

        await session.app.close();
        rmSync(join(workDir, 'userData'), { recursive: true, force: true });

        session = await launch({}, { PULLWAVE_MANGA_IMPORT_DIR: mangaFolder() });
        await openManga(session.page);
        await goTo(session.page, 'LIBRARY');
        await session.page.getByRole('button', { name: 'IMPORT LIBRARY', exact: true }).click();
        await expect(session.page.locator('.toast--info .toast__message', { hasText: 'IMPORT DONE:' })).toHaveText(
            'IMPORT DONE: 2 ADDED · 0 POINTED TO A NEW PLACE · 0 ALREADY IN THE LIBRARY · 0 NOT RECOGNIZED'
        );

        await session.page.getByTestId('manga-entry').getByRole('button', { name: 'Open: One Piece' }).click();
        await expect(session.page.getByRole('button', { name: 'READ: Romance Dawn', exact: true })).toBeVisible();
        await expect(session.page.getByRole('button', { name: 'READ: The Great Race', exact: true })).toBeVisible();
        await session.page.getByRole('button', { name: 'READ: Romance Dawn', exact: true }).click();
        const reader = session.page.getByRole('region', { name: 'Reader' });
        await expect(reader.getByText('1 / 3')).toBeVisible();
        await session.page.keyboard.press('Escape');
        await expect(reader).toHaveCount(0);

        await session.app.close();
        rmSync(join(workDir, 'userData'), { recursive: true, force: true });
        rmSync(metadataPath, { force: true });

        session = await launch({}, { PULLWAVE_MANGA_IMPORT_DIR: mangaFolder() });
        await openManga(session.page);
        await goTo(session.page, 'LIBRARY');
        await session.page.getByRole('button', { name: 'IMPORT LIBRARY', exact: true }).click();
        await expect(session.page.locator('.toast--info .toast__message', { hasText: 'IMPORT DONE:' })).toHaveText(
            'IMPORT DONE: 2 ADDED · 0 POINTED TO A NEW PLACE · 0 ALREADY IN THE LIBRARY · 0 NOT RECOGNIZED'
        );
        await session.page.getByTestId('manga-entry').getByRole('button', { name: 'Open: One Piece' }).click();
        await session.page.getByRole('button', { name: 'READ: Romance Dawn', exact: true }).click();
        const localReader = session.page.getByRole('region', { name: 'Reader' });
        await expect(localReader.getByText('1 / 3')).toBeVisible();
        await session.page.keyboard.press('Escape');
        await expect(localReader).toHaveCount(0);

        const outside = join(workDir, 'outside');
        mkdirSync(outside, { recursive: true });
        await session.app.close();
        session = await launch({}, { PULLWAVE_MANGA_IMPORT_DIR: outside });
        await openManga(session.page);
        await goTo(session.page, 'LIBRARY');
        await session.page.getByRole('button', { name: 'IMPORT LIBRARY', exact: true }).click();
        await expect(session.page.locator('.toast--error .toast__message', { hasText: 'Only folders inside the manga folder can be imported:' })).toContainText(mangaFolder());
    });

    test('persists a failed auto-downloaded new chapter in Downloads across restart and stops automatic retries on demand', async () => {
        session = await launch({ mangaAutoDownloadNew: true }, { PULLWAVE_MANGA_CHECK_MS: '1000' });
        await openManga(session.page);
        await installExtension(session.page);
        await openOnePiece(session.page);
        await session.page.getByRole('button', { name: 'ADD TO LIBRARY' }).click();

        fake.failingChapters.add(103);
        fake.laterChapters = [103];

        await expect(session.page.getByRole('button', { name: 'DOWNLOADS (1)' })).toBeVisible({ timeout: 20000 });
        await session.page.getByRole('button', { name: 'DOWNLOADS (1)' }).click();

        const job = session.page.getByTestId('manga-job');
        await expect(job).toHaveCount(1);
        await expect(job.getByRole('heading', { name: 'One Piece · Chapter 3' })).toBeVisible();
        await expect(job.getByText('Failed')).toBeVisible({ timeout: 15000 });
        await expect(job.getByTestId('manga-job-auto-retry')).toHaveText(/^Next automatic retry at .+ \(1\/24\)$/);
        await expect(job.getByRole('button', { name: 'STOP RETRIES' })).toBeVisible();
        await expect(session.page.getByRole('button', { name: 'CLEAR FAILED' })).toHaveCount(0);

        await session.app.close();
        session = await launch({ mangaAutoDownloadNew: true });
        await openManga(session.page);
        await expect(session.page.getByRole('button', { name: 'DOWNLOADS (1)' })).toBeVisible({ timeout: 20000 });
        await session.page.getByRole('button', { name: 'DOWNLOADS (1)' }).click();

        const restored = session.page.getByTestId('manga-job');
        await expect(restored).toHaveCount(1);
        await expect(restored.getByRole('heading', { name: 'One Piece · Chapter 3' })).toBeVisible();
        await expect(restored.getByTestId('manga-job-auto-retry')).toHaveText(/^Next automatic retry at .+ \(1\/24\)$/);
        await restored.getByRole('button', { name: 'STOP RETRIES' }).click();

        await expect(restored.getByTestId('manga-job-auto-retry')).toHaveCount(0);
        await expect(restored.getByRole('button', { name: 'STOP RETRIES' })).toHaveCount(0);
        await expect(session.page.getByRole('button', { name: 'CLEAR FAILED' })).toBeVisible();
        await session.page.getByRole('button', { name: 'BACK' }).click();
        await expect(session.page.getByRole('button', { name: 'DOWNLOADS (0)' })).toBeVisible();
    });
});
