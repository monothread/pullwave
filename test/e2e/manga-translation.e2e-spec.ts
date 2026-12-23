import { expect, test, _electron as electron, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import './display';
import { leaveHome } from './startScreen';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { MangaDb } from '@main/services/manga/mangaDb';
import { fixedDetector, flatRestorer, type FixedDetection } from '../helpers/onnxModel';
import { readZipEntries } from '../helpers/zipEntries';
import { encodePng } from '../helpers/pngImage';
import { BLACK, fillBox, makeRaster, outlineBox, paint, type TestRaster } from '../helpers/raster';

const ROOT = resolve(__dirname, '../..');
const ELECTRON_PATH = createRequire(__filename)('electron') as unknown as string;
const TOKEN = 'fake-token';
const PAGE_WIDTH = 600;
const PAGE_HEIGHT = 840;
const BALLOON = { left: 150, top: 100, right: 450, bottom: 300 };
const TEXT = { left: 220, top: 160, right: 380, bottom: 240 };
const OUTLINE = 4;
const ANSWER = [{ source: '行くぞ', text: 'Vamos embora agora!' }];

interface ChatPart {
    type: string;
    text?: string;
    image_url?: { url: string };
}

interface ChatRequest {
    path: string;
    authorization: string | undefined;
    model: string;
    parts: ChatPart[];
}

interface OverlayPixels {
    width: number;
    height: number;
    outside: number;
    inside: number;
    dark: number;
    center: number[];
}

let workDir: string;
let server: Server;
let baseUrl: string;
let received: ChatRequest[];
let answer: { status: number; content: string };
let held: Array<() => void> | null;
let sourceLanguage: string | null;
let app: ElectronApplication;

function sourceIn(lang: string): Record<string, unknown> {
    return { id: '4242', name: 'Fake Dex', displayName: 'Fake Dex', lang, iconUrl: '/icon', supportsLatest: true, contentWarning: 'SAFE', extension: { pkgName: 'fake.dex', storeIndexUrl: null } };
}

function pagePicture(): TestRaster {
    const raster = makeRaster(PAGE_WIDTH, PAGE_HEIGHT, [120, 160, 200]);
    fillBox(raster, BALLOON, [255, 255, 255]);
    outlineBox(raster, BALLOON, OUTLINE, BLACK);
    fillBox(raster, { left: 240, top: 180, right: 248, bottom: 220 }, BLACK);
    fillBox(raster, { left: 280, top: 180, right: 320, bottom: 188 }, BLACK);
    fillBox(raster, { left: 340, top: 180, right: 348, bottom: 220 }, BLACK);
    return raster;
}

const ART_TEXT = { left: 200, top: 500, right: 280, bottom: 580 };
const ART_LINES = [{ source: '信じたい', text: 'Creia' }];
const RESTORED_SHADE = 0.5;

function artPicture(): TestRaster {
    const raster = makeRaster(PAGE_WIDTH, PAGE_HEIGHT);
    for (let y = 0; y < PAGE_HEIGHT; y += 1) {
        for (let x = 0; x < PAGE_WIDTH; x += 1) {
            paint(raster, x, y, [100 + ((x * 7) % 90), 110 + ((y * 5) % 80), 170]);
        }
    }
    [508, 548].forEach((top) => {
        [208, 248].forEach((left) => {
            fillBox(raster, { left, top, right: left + 24, bottom: top + 5 }, BLACK);
            fillBox(raster, { left: left + 10, top, right: left + 15, bottom: top + 24 }, BLACK);
        });
    });
    return raster;
}

function userData(): string {
    return join(workDir, 'userData');
}

function chapterFolder(): string {
    return join(workDir, 'manga', 'One Piece', 'Chapter 1');
}

function translationFile(folder = chapterFolder()): string {
    return `${folder}.portuguese-brazil.translation`;
}

function translationEntries(): Map<string, Buffer> {
    return new Map(
        readZipEntries(readFileSync(translationFile())).map((entry) => {
            return [entry.name, entry.data];
        })
    );
}

function unfinishedTranslations(): string[] {
    const folder = join(userData(), 'manga', 'translations');
    return existsSync(folder) ? readdirSync(folder) : [];
}

function seedLibrary(pages: number, picture = pagePicture()): void {
    mkdirSync(chapterFolder(), { recursive: true });
    Array.from({ length: pages }, (_unused, index) => {
        return writeFileSync(join(chapterFolder(), `00${String(index + 1)}.png`), encodePng(picture));
    });
    mkdirSync(join(userData(), 'manga'), { recursive: true });
    const db = new MangaDb(join(userData(), 'manga', 'manga.db'));
    const manga = db.upsertManga({ remoteId: 7, sourceId: '4242', title: 'One Piece', thumbnailUrl: null });
    const chapter = db.ensureChapter(manga.id, { remoteId: 101, name: 'Romance Dawn', number: 1, dateUploaded: null, scanlator: null, sourceOrder: 1 });
    db.markDone(chapter.id, chapterFolder(), 100, pages);
    db.close();
}

const BALLOON_FOUND: readonly FixedDetection[] = [
    { label: 0, score: 0.9, box: [BALLOON.left, BALLOON.top, BALLOON.right, BALLOON.bottom] },
    { label: 1, score: 0.9, box: [TEXT.left, TEXT.top, TEXT.right, TEXT.bottom] }
];

async function launch(env: Record<string, string> = {}, found = BALLOON_FOUND): Promise<Page> {
    const detector = join(workDir, 'detector.onnx');
    const restorer = join(workDir, 'restorer.onnx');
    writeFileSync(detector, fixedDetector(found));
    writeFileSync(restorer, flatRestorer(RESTORED_SHADE));
    writeFileSync(
        join(userData(), 'settings.json'),
        JSON.stringify({
            language: 'en',
            checkUpdatesOnStart: false,
            downloadDir: join(workDir, 'downloads'),
            mangaDirectory: join(workDir, 'manga'),
            translateProvider: 'custom',
            translateModel: 'fake-vision',
            translateBaseUrl: `${baseUrl}/v1`,
            animeSubtitles: 'Portuguese'
        })
    );
    writeFileSync(join(userData(), 'llm-tokens.json'), JSON.stringify({ custom: Buffer.from(TOKEN).toString('base64') }));
    app = await electron.launch({
        executablePath: ELECTRON_PATH,
        args: [ROOT, '--no-sandbox', `--user-data-dir=${userData()}`],
        env: {
            ...process.env,
            PULLWAVE_NO_TOOLS: '1',
            PULLWAVE_FAKE_SECRETS: '1',
            PULLWAVE_MANGA_URL: baseUrl,
            PULLWAVE_COVER_FALLBACK_URL: 'http://127.0.0.1:9',
            PULLWAVE_BUBBLE_DETECTOR: detector,
            PULLWAVE_DRAWING_RESTORER: restorer,
            ...env
        }
    });
    const page = await app.firstWindow();
    await page.waitForSelector('.logo');
    await expect(page.getByText('// BOOTING SYSTEMS…')).toBeHidden({ timeout: 60000 });
    await leaveHome(page);
    await page.getByRole('button', { name: 'MANGA', exact: true }).click();
    await page.getByRole('navigation', { name: 'Manga' }).getByRole('button', { name: 'LIBRARY', exact: true }).click();
    return page;
}

async function openChapter(page: Page): Promise<void> {
    await page.getByRole('button', { name: /One Piece/ }).first().click();
    await page.getByRole('button', { name: 'READ: Romance Dawn', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Reader' })).toBeVisible();
    await expect(page.getByAltText('Page 1')).toHaveAttribute('src', 'pullwave-manga://page/1/0');
}

async function translate(page: Page): Promise<void> {
    await page.getByRole('button', { name: 'READER SETTINGS' }).click();
    await page.getByRole('button', { name: 'TRANSLATE: Romance Dawn' }).click();
    const dialog = page.getByRole('dialog', { name: 'Translate this chapter into Portuguese (Brazil)?' });
    await expect(dialog).toContainText('model fake-vision');
    await dialog.getByRole('button', { name: 'TRANSLATE', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Reader' })).toBeHidden();
}

async function backToChapters(page: Page): Promise<void> {
    await page.getByRole('button', { name: '← BACK', exact: true }).click();
}

async function pressSideButton(page: Page, button: 3 | 4): Promise<void> {
    await page.evaluate((pressed) => {
        window.dispatchEvent(new MouseEvent('mouseup', { button: pressed, bubbles: true, cancelable: true }));
    }, button);
}

async function untilTranslated(page: Page): Promise<void> {
    await expect(page.locator('.toast__message', { hasText: 'The chapter was translated.' })).toBeVisible({ timeout: 30000 });
    await expect(page.getByTestId('manga-translation-job')).toHaveCount(0);
}

async function openTranslated(page: Page): Promise<void> {
    await page.getByRole('button', { name: 'READ: Romance Dawn', exact: true }).click();
    await expect(page.getByAltText('Page 1')).toHaveAttribute('src', /translation/);
}

function pixelsOf(page: Page, png: Buffer): Promise<OverlayPixels> {
    return page.evaluate(
        async ({ address, balloon, outline }) => {
            const picture = new Image();
            picture.src = address;
            await picture.decode();
            const canvas = document.createElement('canvas');
            canvas.width = picture.naturalWidth;
            canvas.height = picture.naturalHeight;
            const context = canvas.getContext('2d') as CanvasRenderingContext2D;
            context.drawImage(picture, 0, 0);
            const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
            const found = { width: canvas.width, height: canvas.height, outside: 0, inside: 0, dark: 0, center: [...context.getImageData(243, 200, 1, 1).data] };
            for (let offset = 0; offset < data.length; offset += 4) {
                if (data[offset + 3] === 0) {
                    continue;
                }
                const x = (offset / 4) % canvas.width;
                const y = Math.floor(offset / 4 / canvas.width);
                const isInside = x >= balloon.left + outline && x < balloon.right - outline && y >= balloon.top + outline && y < balloon.bottom - outline;
                found.inside += isInside ? 1 : 0;
                found.outside += isInside ? 0 : 1;
                found.dark += (data[offset] as number) < 100 ? 1 : 0;
            }
            return found;
        },
        { address: `data:image/png;base64,${png.toString('base64')}`, balloon: BALLOON, outline: OUTLINE }
    );
}

test.beforeEach(async () => {
    workDir = mkdtempSync(join(tmpdir(), 'pullwave-manga-translation-'));
    received = [];
    held = null;
    sourceLanguage = null;
    answer = { status: 200, content: JSON.stringify(ANSWER) };
    server = createServer((request, response) => {
        const chunks: Buffer[] = [];
        request.on('data', (chunk: Buffer) => {
            chunks.push(chunk);
        });
        request.on('end', () => {
            if (request.url !== '/v1/chat/completions') {
                response.writeHead(200, { 'Content-Type': 'application/json' });
                response.end(JSON.stringify(sourceLanguage !== null && Buffer.concat(chunks).toString('utf-8').includes('{ sources') ? { data: { sources: { nodes: [sourceIn(sourceLanguage)] } } } : { errors: [{ message: 'not faked' }] }));
                return;
            }
            const body = JSON.parse(Buffer.concat(chunks).toString('utf-8')) as { model: string; messages: Array<{ content: ChatPart[] }> };
            received.push({ path: request.url, authorization: request.headers.authorization, model: body.model, parts: body.messages[1]?.content ?? [] });
            const reply = (): void => {
                response.writeHead(answer.status, { 'Content-Type': 'application/json' });
                response.end(JSON.stringify({ choices: [{ message: { content: answer.content } }] }));
            };
            if (held === null) {
                reply();
            } else {
                held.push(reply);
            }
        });
    });
    await new Promise<void>((resolveStart) => {
        server.listen(0, '127.0.0.1', resolveStart);
    });
    baseUrl = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});

test.afterEach(async () => {
    await app.close();
    server.closeAllConnections();
    await new Promise((resolveStop) => {
        server.close(resolveStop);
    });
    rmSync(workDir, { recursive: true, force: true });
});

test.describe('the translation of a manga chapter', () => {
    test('erases only the letters, writes the translation in the balloon, and goes back to the original', async () => {
        seedLibrary(1);
        const original = readFileSync(join(workDir, 'manga', 'One Piece', 'Chapter 1', '001.png'));
        const page = await launch();
        await openChapter(page);
        await translate(page);
        await untilTranslated(page);

        expect(received).toHaveLength(1);
        const [request] = received as [ChatRequest];
        expect([request.path, request.authorization, request.model]).toEqual(['/v1/chat/completions', `Bearer ${TOKEN}`, 'fake-vision']);
        expect(
            request.parts.map((part) => {
                return part.text ?? part.image_url?.url.slice(0, 27);
            })
        ).toEqual(['Series: One Piece\n\nThe whole page:', 'data:image/jpeg;base64,/9j/', 'Close-up 1 of 1:', 'data:image/jpeg;base64,/9j/']);

        await expect.poll(unfinishedTranslations).toEqual([]);
        const entries = translationEntries();
        expect([...entries.keys()]).toEqual(['0001.png', 'translation.json']);
        const manifest = JSON.parse((entries.get('translation.json') as Buffer).toString('utf-8')) as { complete: boolean; pages: Array<{ index: number; hasOverlay: boolean; kept: number; lines: unknown }> };
        expect(manifest.complete).toBe(true);
        expect(manifest.pages).toHaveLength(1);
        expect(manifest.pages[0]).toMatchObject({ index: 0, hasOverlay: true, kept: 0, lines: ANSWER });

        const pixels = await pixelsOf(page, entries.get('0001.png') as Buffer);
        expect([pixels.width, pixels.height]).toEqual([PAGE_WIDTH, PAGE_HEIGHT]);
        expect(pixels.outside).toBe(0);
        expect(pixels.inside).toBeGreaterThan(1000);
        expect(pixels.dark).toBeGreaterThan(200);
        expect(pixels.center[3]).toBe(255);
        expect(readFileSync(join(chapterFolder(), '001.png')).equals(original)).toBe(true);

        await backToChapters(page);
        await expect(page.getByText('TRANSLATED', { exact: true })).toBeVisible();
        await openTranslated(page);
        const picture = page.getByAltText('Page 1');
        await expect(picture).toHaveAttribute('src', /^pullwave-manga:\/\/translation\/1\/Portuguese%20\(Brazil\)\/0\?v=\d+$/);
        await expect(picture).toHaveCSS('background-image', 'url("pullwave-manga://page/1/0")');
        await expect(picture).toHaveCSS('background-size', 'contain');
        const translated = await picture.boundingBox();
        await expect(page.getByRole('button', { name: 'SHOW ORIGINAL' })).toHaveCount(0);
        await page.getByRole('button', { name: 'READER SETTINGS' }).click();
        await expect(page.getByRole('button', { name: 'SHOW ORIGINAL' })).toBeVisible();
        await page.getByRole('button', { name: 'SHOW ORIGINAL' }).click();
        await expect(picture).toHaveAttribute('src', 'pullwave-manga://page/1/0');
        await expect(picture).toHaveCSS('background-image', 'none');
        expect(await picture.boundingBox()).toEqual(translated);
        await page.getByRole('button', { name: 'SHOW TRANSLATION' }).click();
        await expect(picture).toHaveAttribute('src', /translation/);
    });

    test('closes the hidden window when it is done, and keeps the translation after a restart', { tag: '@windows' }, async () => {
        seedLibrary(1);
        const page = await launch();
        await openChapter(page);
        await translate(page);
        await untilTranslated(page);
        await backToChapters(page);
        await expect
            .poll(() => {
                return app.evaluate(({ BrowserWindow }) => {
                    return BrowserWindow.getAllWindows().length;
                });
            })
            .toBe(1);
        await app.close();
        const again = await launch();
        await again.getByRole('button', { name: /One Piece/ }).first().click();
        await again.getByRole('button', { name: 'READ: Romance Dawn', exact: true }).click();
        await expect(again.getByAltText('Page 1')).toHaveAttribute('src', /translation/);
        expect(received).toHaveLength(1);
    });

    test('cancels, keeps the pages that were done, and continues without asking for them again', async () => {
        seedLibrary(2);
        const page = await launch();
        const coverPages = page.getByTestId('manga-cover-pages');
        await expect(coverPages).toHaveText('2 pages');
        const corner = async (): Promise<number[]> => {
            const badge = await coverPages.boundingBox();
            const cover = await page.locator('.cover-frame > .cover').boundingBox();
            return badge === null || cover === null ? [] : [cover.x + cover.width - badge.x - badge.width, cover.y + cover.height - badge.y - badge.height].map(Math.round);
        };
        await page.mouse.move(0, 0);
        await expect.poll(corner).toEqual([6, 6]);
        await openChapter(page);
        await page.getByRole('button', { name: '← CLOSE' }).click();
        await expect.poll(corner).toEqual([6, 6]);
        await page.getByRole('button', { name: 'READ: Romance Dawn', exact: true }).click();
        held = [];
        await translate(page);
        await expect.poll(() => {
            return held?.length;
        }, { timeout: 30000 }).toBe(1);
        held.shift()?.();
        const jobs = page.getByRole('region', { name: 'TRANSLATING (1)' });
        const card = jobs.getByTestId('manga-translation-job');
        await expect(card.getByRole('heading', { level: 3 })).toHaveText('One Piece · Romance Dawn');
        await expect(card.locator('.job__meta')).toHaveText('50.0%1 of 2 pagesInto Portuguese (Brazil)', { timeout: 30000 });
        await expect(card.getByRole('progressbar', { name: 'Translation of One Piece · Romance Dawn' })).toHaveAttribute('aria-valuenow', '50');
        await backToChapters(page);
        const pages = page.getByRole('progressbar', { name: 'Translation of Romance Dawn', exact: true });
        await expect(pages).toHaveText('1 of 2 pages');
        expect((await pages.boundingBox())?.height).toBe((await page.getByRole('button', { name: 'Mark as read: Romance Dawn' }).boundingBox())?.height);
        await page.getByRole('button', { name: 'READ: Romance Dawn', exact: true }).click();
        const reader = page.getByRole('region', { name: 'Reader' });
        await expect(reader.getByRole('progressbar', { name: 'Translation of Romance Dawn', exact: true })).toHaveText('1 of 2 pages');
        expect((await pages.boundingBox())?.height).toBe((await reader.getByRole('button', { name: 'NEXT CHAPTER' }).boundingBox())?.height);
        await reader.getByRole('button', { name: '← CLOSE' }).click();
        await page.getByRole('navigation').first().getByRole('button').first().click();
        await page.getByRole('button', { name: 'Downloads going on: 1' }).click();
        await page.getByRole('button', { name: 'TRANSLATING: 1 going on' }).click();
        await expect(card).toBeVisible();
        await expect.poll(() => {
            return held?.length;
        }).toBe(1);
        await page.getByRole('button', { name: 'Cancel the translation of One Piece · Romance Dawn' }).click();
        await page.getByRole('dialog', { name: 'Cancel this translation?' }).getByRole('button', { name: 'CANCEL TRANSLATION' }).click();
        await expect(card).toHaveCount(0);
        await backToChapters(page);
        await expect(page.getByRole('button', { name: 'CONTINUE TRANSLATION: Romance Dawn' })).toBeVisible();
        expect([...translationEntries().keys()]).toEqual(['0001.png', 'translation.json']);
        held = null;
        await page.getByRole('button', { name: 'CONTINUE TRANSLATION: Romance Dawn' }).click();
        await page.getByRole('dialog').getByRole('button', { name: 'CONTINUE TRANSLATION', exact: true }).click();
        await untilTranslated(page);
        expect(received).toHaveLength(3);
        expect([...translationEntries().keys()]).toEqual(['0001.png', '0002.png', 'translation.json']);
        expect(unfinishedTranslations()).toEqual([]);
    });

    test('keeps the card with the reason when the model does not answer, and translates when tried again', async () => {
        seedLibrary(1);
        answer = { status: 400, content: 'this model has no eyes' };
        const page = await launch();
        await openChapter(page);
        await translate(page);
        const card = page.getByTestId('manga-translation-job');
        await expect(card.getByRole('alert')).toContainText('this model has no eyes', { timeout: 30000 });
        await expect(card.locator('.badge')).toHaveText(['TRANSLATION', 'FAILED']);
        expect(existsSync(translationFile())).toBe(false);
        answer = { status: 200, content: JSON.stringify(ANSWER) };
        await card.getByRole('button', { name: 'Translate One Piece · Romance Dawn again' }).click();
        await untilTranslated(page);
        expect(existsSync(translationFile())).toBe(true);
        expect(unfinishedTranslations()).toEqual([]);
    });

    test('deletes the translation with the download of the chapter', { tag: '@windows' }, async () => {
        seedLibrary(1);
        const page = await launch();
        await openChapter(page);
        await translate(page);
        await untilTranslated(page);
        await backToChapters(page);
        await page.getByRole('button', { name: 'Remove download: Romance Dawn' }).click();
        await page.getByRole('dialog').getByRole('button', { name: 'REMOVE', exact: true }).click();
        await expect.poll(() => {
            return existsSync(translationFile());
        }).toBe(false);
    });

    test('uses the language and the model set in the manga settings, with a token of their own, and keeps the ones of the anime', async () => {
        seedLibrary(1);
        const page = await launch();
        await page.getByRole('navigation', { name: 'Manga' }).getByRole('button', { name: 'SETTINGS', exact: true }).click();
        const section = page.getByRole('group', { name: 'CHAPTER TRANSLATION (LANGUAGE MODEL)' });
        await expect(section.getByLabel('Provider', { exact: true })).toHaveValue('subtitles');
        await expect(section.getByLabel('Model', { exact: true })).toHaveCount(0);
        await section.getByLabel('Translate the chapters into').selectOption('French');
        await section.getByLabel('Provider', { exact: true }).selectOption('custom');
        await section.getByLabel('Model', { exact: true }).fill('manga-eyes');
        await section.getByLabel('Address (optional)', { exact: true }).fill(`${baseUrl}/v1`);
        await expect(section.getByText('No token is saved for this provider.')).toBeVisible();
        await section.getByLabel('Token (API key)', { exact: true }).fill('manga-token');
        await section.getByRole('button', { name: 'SAVE TOKEN' }).click();
        await expect(section.getByText('A token is saved for this provider.')).toBeVisible();
        await expect.poll(() => {
            return JSON.parse(readFileSync(join(userData(), 'settings.json'), 'utf-8')) as Record<string, unknown>;
        }).toMatchObject({
            mangaTranslationLanguage: 'French',
            mangaTranslateProvider: 'custom',
            mangaTranslateModel: 'manga-eyes',
            mangaTranslateBaseUrl: `${baseUrl}/v1`,
            translateModel: 'fake-vision',
            animeSubtitles: 'Portuguese'
        });
        await section.getByLabel('Provider', { exact: true }).selectOption('openai');
        await expect(section.getByLabel('Model', { exact: true })).toHaveValue('');
        await expect(section.getByLabel('Address (optional)', { exact: true })).toHaveValue('');
        await section.getByLabel('Provider', { exact: true }).selectOption('custom');
        await expect(section.getByLabel('Model', { exact: true })).toHaveValue('manga-eyes');
        await expect(section.getByLabel('Address (optional)', { exact: true })).toHaveValue(`${baseUrl}/v1`);
        const tokens = JSON.parse(readFileSync(join(userData(), 'llm-tokens.json'), 'utf-8')) as Record<string, string>;
        expect(tokens).toEqual({ custom: Buffer.from(TOKEN).toString('base64'), 'manga-custom': Buffer.from('manga-token').toString('base64') });

        await page.getByRole('navigation', { name: 'Manga' }).getByRole('button', { name: 'LIBRARY', exact: true }).click();
        await openChapter(page);
        await page.getByRole('button', { name: 'READER SETTINGS' }).click();
        await page.getByRole('button', { name: 'TRANSLATE: Romance Dawn' }).click();
        const dialog = page.getByRole('dialog', { name: 'Translate this chapter into French?' });
        await expect(dialog).toContainText('model manga-eyes');
        await dialog.getByRole('button', { name: 'TRANSLATE', exact: true }).click();
        await untilTranslated(page);
        expect(
            received.map((request) => {
                return [request.authorization, request.model];
            })
        ).toEqual([['Bearer manga-token', 'manga-eyes']]);
        expect(existsSync(`${chapterFolder()}.french.translation`)).toBe(true);
        expect(existsSync(translationFile())).toBe(false);
    });

    test('leaves the text over the drawing alone until it is turned on, and then rebuilds only what was behind the letters', { tag: '@windows' }, async () => {
        answer = { status: 200, content: JSON.stringify(ART_LINES) };
        seedLibrary(1, artPicture());
        const page = await launch({}, [{ label: 2, score: 0.9, box: [ART_TEXT.left, ART_TEXT.top, ART_TEXT.right, ART_TEXT.bottom] }]);
        await openChapter(page);
        await translate(page);
        await untilTranslated(page);
        expect(received).toHaveLength(0);
        expect([...translationEntries().keys()]).toEqual(['translation.json']);

        await backToChapters(page);
        await page.getByRole('navigation', { name: 'Manga' }).getByRole('button', { name: 'SETTINGS', exact: true }).click();
        await page.getByRole('switch', { name: 'Also translate the text over the drawing' }).check({ force: true });
        await expect.poll(() => {
            return (JSON.parse(readFileSync(join(userData(), 'settings.json'), 'utf-8')) as Record<string, unknown>)['mangaTranslateOverArt'];
        }).toBe(true);
        await page.getByRole('navigation', { name: 'Manga' }).getByRole('button', { name: 'LIBRARY', exact: true }).click();
        await page.getByRole('button', { name: 'TRANSLATE AGAIN: Romance Dawn' }).click();
        await page.getByRole('dialog').getByRole('button', { name: 'TRANSLATE AGAIN', exact: true }).click();
        await expect.poll(() => {
            return received.length;
        }, { timeout: 30000 }).toBe(1);
        await expect.poll(() => {
            return [...translationEntries().keys()];
        }, { timeout: 30000 }).toEqual(['0001.png', 'translation.json']);
        const overlay = translationEntries().get('0001.png') as Buffer;
        const found = await page.evaluate(
            async ({ address, text }) => {
                const picture = new Image();
                picture.src = address;
                await picture.decode();
                const canvas = document.createElement('canvas');
                canvas.width = picture.naturalWidth;
                canvas.height = picture.naturalHeight;
                const context = canvas.getContext('2d') as CanvasRenderingContext2D;
                context.drawImage(picture, 0, 0);
                const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
                const counts = { rebuilt: 0, far: 0 };
                for (let offset = 0; offset < data.length; offset += 4) {
                    const x = (offset / 4) % canvas.width;
                    const y = Math.floor(offset / 4 / canvas.width);
                    const isNear = x > text.left - 60 && x < text.right + 60 && y > text.top - 20 && y < text.bottom + 20;
                    counts.far += data[offset + 3] !== 0 && !isNear ? 1 : 0;
                    counts.rebuilt += data[offset + 3] === 255 && Math.abs((data[offset] as number) - 128) < 2 && Math.abs((data[offset + 2] as number) - 128) < 2 ? 1 : 0;
                }
                return counts;
            },
            { address: `data:image/png;base64,${overlay.toString('base64')}`, text: ART_TEXT }
        );
        expect(found.far).toBe(0);
        expect(found.rebuilt).toBeGreaterThan(300);
    });

    test('translates a whole chapter again, asking for every page, and shows the new text', async () => {
        seedLibrary(2);
        const page = await launch();
        await openChapter(page);
        await translate(page);
        await untilTranslated(page);
        expect(received).toHaveLength(2);
        await backToChapters(page);
        answer = { status: 200, content: JSON.stringify([{ source: '行くぞ', text: 'Outra fala!' }]) };
        await page.getByRole('button', { name: 'TRANSLATE AGAIN: Romance Dawn' }).click();
        const dialog = page.getByRole('dialog', { name: 'Translate this chapter into Portuguese (Brazil)?' });
        await expect(dialog).toContainText('Every page is asked for again');
        await dialog.getByRole('button', { name: 'TRANSLATE AGAIN', exact: true }).click();
        await expect.poll(() => {
            return received.length;
        }, { timeout: 30000 }).toBe(4);
        await expect.poll(() => {
            const manifest = JSON.parse((translationEntries().get('translation.json') as Buffer).toString('utf-8')) as { complete: boolean; pages: Array<{ lines: Array<{ text: string }> }> };
            return [manifest.complete, ...manifest.pages.map(({ lines }) => {
                return lines[0]?.text;
            })];
        }, { timeout: 30000 }).toEqual([true, 'Outra fala!', 'Outra fala!']);
    });

    test.describe('the buttons of the mouse, after the reader was left for another screen', () => {
        const translating = (page: Page): Locator => {
            return page.getByTestId('manga-translation-job');
        };

        async function readSecondPage(page: Page): Promise<void> {
            await openChapter(page);
            await page.keyboard.press('ArrowRight');
            await expect(page.getByText('2 / 3', { exact: true })).toBeVisible();
        }

        async function expectSecondPage(page: Page): Promise<void> {
            await expect(page.getByRole('region', { name: 'Reader' })).toBeVisible();
            await expect(page.getByText('2 / 3', { exact: true })).toBeVisible();
            await expect(page.getByAltText('Page 2')).toBeVisible();
        }

        async function expectOnlyTheReaderAndThenTheChapters(page: Page): Promise<void> {
            await pressSideButton(page, 3);
            await expect(page.getByRole('region', { name: 'Reader' })).toBeHidden();
            await expect(page.getByRole('button', { name: 'READ: Romance Dawn', exact: true })).toBeVisible();
        }

        test.beforeEach(() => {
            held = [];
            seedLibrary(3);
        });

        test('go back from the translations to the page that was being read, and forward to the translations', async () => {
            const page = await launch();
            await readSecondPage(page);
            await translate(page);
            await expect(translating(page)).toBeVisible();
            await pressSideButton(page, 3);
            await expectSecondPage(page);
            await pressSideButton(page, 4);
            await expect(translating(page)).toBeVisible();
            await expect(page.getByRole('region', { name: 'Reader' })).toBeHidden();
            await pressSideButton(page, 3);
            await expectSecondPage(page);
            await expectOnlyTheReaderAndThenTheChapters(page);
        });

        test('go back at once from another section to the page that was being read', async () => {
            const page = await launch();
            await readSecondPage(page);
            await page.getByRole('button', { name: 'ANIME', exact: true }).click();
            await expect(page.getByRole('region', { name: 'Reader' })).toBeHidden();
            await pressSideButton(page, 3);
            await expectSecondPage(page);
            await pressSideButton(page, 4);
            await expect(page.getByRole('navigation', { name: 'Anime' })).toBeVisible();
            await pressSideButton(page, 3);
            await expectSecondPage(page);
            await expectOnlyTheReaderAndThenTheChapters(page);
        });

        test('open the downloads from the top of the window while reading, and go back to the page that was being read', async () => {
            const page = await launch();
            await readSecondPage(page);
            await page.locator('.downloads-indicator > button').click();
            await page.locator('.downloads-indicator__row').nth(2).click();
            await expect(page.getByRole('button', { name: '← BACK', exact: true })).toBeVisible();
            await expect(page.getByRole('region', { name: 'Reader' })).toBeHidden();
            await pressSideButton(page, 3);
            await expectSecondPage(page);
        });

        test('go back to the place that was being read when the pages are in a scroll', async () => {
            const page = await launch();
            await openChapter(page);
            const options = page.getByRole('button', { name: 'READER SETTINGS' });
            await options.click();
            await page.getByLabel('Reading mode').selectOption('webtoon');
            await options.click({ force: true });
            await page.getByAltText('Page 3').scrollIntoViewIfNeeded();
            const place = (): Promise<number> => {
                return page.evaluate(() => {
                    return Math.round((document.querySelector('.app__main') as HTMLElement).scrollTop);
                });
            };
            await page.waitForTimeout(400);
            const before = await place();
            expect(before).toBeGreaterThan(500);
            await translate(page);
            await expect(translating(page)).toBeVisible();
            await pressSideButton(page, 3);
            await expect(page.getByRole('region', { name: 'Reader' })).toBeVisible();
            await expect
                .poll(async () => {
                    return Math.abs((await place()) - before);
                })
                .toBeLessThan(5);
        });
    });

    test('shows the question of TRANSLATE while the reader is in full screen', async () => {
        seedLibrary(2);
        const page = await launch();
        await openChapter(page);
        await expect(page.getByAltText('Page 1')).toBeVisible();
        const stage = await page.getByTestId('reader-stage').boundingBox();
        await page.mouse.dblclick((stage?.x ?? 0) + (stage?.width ?? 0) / 2, (stage?.y ?? 0) + 200);
        await expect.poll(() => {
            return page.evaluate(() => {
                return document.fullscreenElement?.className ?? null;
            });
        }).toContain('app__main');
        await page.mouse.move(400, 2);
        await page.getByRole('button', { name: 'READER SETTINGS' }).click();
        const button = page.getByRole('button', { name: 'TRANSLATE: Romance Dawn' });
        await button.click();
        const confirm = page.getByRole('dialog').getByRole('button', { name: 'TRANSLATE', exact: true });
        await expect(confirm).toHaveCount(1);
        await confirm.click({ timeout: 5000 });
        await untilTranslated(page);
    });

    test('answers the question of TRANSLATE with the space bar', async () => {
        seedLibrary(3);
        const page = await launch();
        await openChapter(page);
        await page.getByRole('button', { name: 'READER SETTINGS' }).click();
        await page.getByRole('button', { name: 'TRANSLATE: Romance Dawn' }).click();
        await page.getByRole('dialog').getByRole('button', { name: 'TRANSLATE', exact: true }).focus();
        await page.keyboard.press('Space');
        await expect(page.getByRole('dialog')).toBeHidden();
        await untilTranslated(page);
        expect(received).toHaveLength(3);
    });

    test('leaves a finished translation as it was when doing it again is cancelled before its first page', async () => {
        seedLibrary(2);
        const page = await launch();
        await openChapter(page);
        await translate(page);
        await untilTranslated(page);
        await backToChapters(page);
        held = [];
        await page.getByRole('button', { name: 'TRANSLATE AGAIN: Romance Dawn' }).click();
        await page.getByRole('dialog').getByRole('button', { name: 'TRANSLATE AGAIN', exact: true }).click();
        await expect.poll(() => {
            return held?.length;
        }, { timeout: 30000 }).toBe(1);
        await page.getByRole('button', { name: 'Cancel the translation of One Piece · Romance Dawn' }).click();
        await page.getByRole('dialog').getByRole('button', { name: 'CANCEL TRANSLATION' }).click();
        await expect(page.getByTestId('manga-translation-job')).toHaveCount(0);
        await backToChapters(page);
        await expect.poll(unfinishedTranslations).toEqual([]);
        const manifest = JSON.parse((translationEntries().get('translation.json') as Buffer).toString('utf-8')) as { complete: boolean };
        expect(manifest.complete).toBe(true);
        await expect(page.getByText('TRANSLATED', { exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: 'TRANSLATE AGAIN: Romance Dawn' })).toBeVisible();
    });

    test('tries a failed translation again in the language of its card', async () => {
        seedLibrary(1);
        answer = { status: 400, content: 'no eyes' };
        const page = await launch();
        await openChapter(page);
        await translate(page);
        const card = page.getByTestId('manga-translation-job');
        await expect(card.getByRole('alert')).toBeVisible({ timeout: 30000 });
        await expect(card).toContainText('Into Portuguese (Brazil)');
        await backToChapters(page);
        await page.getByRole('navigation', { name: 'Manga' }).getByRole('button', { name: 'SETTINGS', exact: true }).click();
        await page.getByLabel('Translate the chapters into').selectOption('French');
        await expect.poll(() => {
            return (JSON.parse(readFileSync(join(userData(), 'settings.json'), 'utf-8')) as Record<string, unknown>)['mangaTranslationLanguage'];
        }).toBe('French');
        answer = { status: 200, content: JSON.stringify(ANSWER) };
        await page.getByRole('button', { name: /^DOWNLOADS \(/ }).click();
        await expect(card).toContainText('Into Portuguese (Brazil)');
        await card.getByRole('button', { name: 'Translate One Piece · Romance Dawn again' }).click();
        await untilTranslated(page);
        expect([existsSync(`${chapterFolder()}.portuguese-brazil.translation`), existsSync(`${chapterFolder()}.french.translation`)]).toEqual([true, false]);
    });

    test('opens the manga chosen in the start screen, not the one left open in the reader', async () => {
        seedLibrary(2);
        const db = new MangaDb(join(userData(), 'manga', 'manga.db'));
        const other = db.upsertManga({ remoteId: 8, sourceId: '4242', title: 'Bleach', thumbnailUrl: null });
        const chapter = db.ensureChapter(other.id, { remoteId: 201, name: 'Ichigo', number: 1, dateUploaded: null, scanlator: null, sourceOrder: 1 });
        db.markDone(chapter.id, chapterFolder(), 100, 2);
        db.recordReading({ sourceId: '4242', mangaRemoteId: 8, title: 'Bleach', thumbnailUrl: null, chapterRemoteId: 201, chapterName: 'Ichigo', chapterNumber: 1, page: 0, pageCount: 2 });
        db.close();
        const page = await launch();
        await openChapter(page);
        await page.locator('#side-nav > button').first().click();
        await page.locator('section.home').waitFor({ state: 'visible' });
        const open = page.locator('section.home').getByRole('button', { name: /OPEN: Bleach$/ });
        if ((await open.count()) === 0) {
            await page.getByRole('button', { name: 'Next highlight' }).click();
        }
        await open.click();
        await expect(page.getByRole('heading', { name: 'Bleach' })).toBeVisible();
    });

    test('offers to translate only when the source is in another language than the one chosen in the settings', async () => {
        sourceLanguage = 'pt-BR';
        seedLibrary(1);
        const page = await launch();
        const translateButton = page.getByRole('button', { name: 'TRANSLATE: Romance Dawn' });
        await page.getByRole('button', { name: /One Piece/ }).first().click();
        await expect(page.getByText('Fake Dex (PT-BR)')).toBeVisible();
        await expect(page.getByRole('button', { name: 'Remove download: Romance Dawn' })).toBeVisible();
        await expect(translateButton).toHaveCount(0);
        await page.getByRole('button', { name: 'READ: Romance Dawn', exact: true }).click();
        await expect(page.getByAltText('Page 1')).toBeVisible();
        await page.getByRole('button', { name: 'READER SETTINGS' }).click();
        await expect(translateButton).toHaveCount(0);
        await page.getByRole('button', { name: 'READER SETTINGS' }).click();
        await page.getByRole('button', { name: '← CLOSE' }).click();
        await page.getByRole('navigation', { name: 'Manga' }).getByRole('button', { name: 'SETTINGS', exact: true }).click();
        await page.getByLabel('Translate the chapters into').selectOption('French');
        await page.getByRole('navigation', { name: 'Manga' }).getByRole('button', { name: 'LIBRARY', exact: true }).click();
        await expect(translateButton).toBeVisible();
    });

    test('follows the chapter when the folder of the manga is moved, and is still shown', { tag: '@windows' }, async () => {
        seedLibrary(1);
        const destination = join(workDir, 'moved');
        mkdirSync(destination);
        const page = await launch({ PULLWAVE_STORAGE_MIGRATE_DIR: destination });
        await openChapter(page);
        await translate(page);
        await untilTranslated(page);
        await backToChapters(page);
        await page.getByRole('navigation', { name: 'Manga' }).getByRole('button', { name: 'SETTINGS', exact: true }).click();
        await page.getByTestId('manga-manage-storage').click();
        await page.getByTestId('storage-migrate-primary').click();
        const moved = join(destination, 'One Piece', 'Chapter 1');
        await expect.poll(() => {
            return existsSync(translationFile(moved)) && !existsSync(chapterFolder());
        }, { timeout: 15000 }).toBe(true);
        expect(existsSync(translationFile())).toBe(false);
        await page.getByRole('button', { name: '← BACK' }).click();
        await page.getByRole('navigation', { name: 'Manga' }).getByRole('button', { name: 'LIBRARY', exact: true }).click();
        await page.getByRole('button', { name: 'READ: Romance Dawn', exact: true }).click();
        await expect(page.getByAltText('Page 1')).toHaveAttribute('src', /translation/);
        await expect(page.getByText('could not be loaded')).toBeHidden();
    });
});
