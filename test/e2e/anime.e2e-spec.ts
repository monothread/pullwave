import { expect, test, _electron as electron, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import './display';
import { FINISHED_CARD_TIMEOUT } from './finishedCards';
import { leaveHome } from './startScreen';
import { expectNoticesAtBottomRight, expectNoticesHidden, showNotice } from './notices';
import { expectNoSiblingInRing, expectSiblingAfterFolder, makeFolderOnAnotherDisk } from './diskChart';
import { execFileSync, spawnSync } from 'node:child_process';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { installedProgramsEnv } from './programs';
import { scrollToBottom, scrollToTop, scrollUntilDrawn } from './windowedList';
import { systemPromptFor } from '../../src/main/services/subtitleTranslator';
import { THEMES } from '../../src/shared/constants';
import { themeChoiceOf } from '../../src/shared/themeChoice';

const ROOT = resolve(__dirname, '../..');
const ELECTRON_PATH = createRequire(__filename)('electron') as unknown as string;
const FAKE_ANI_CLI = resolve(__dirname, 'fixtures/fake-ani-cli.sh');
const HIDING_PICTURE = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da6364f8cf500f00038601805a347d6b0000000049454e44ae426082', 'hex');
function hiddenSegment(segment: Buffer): Buffer {
    return Buffer.concat([HIDING_PICTURE, segment.subarray(0, 1), segment.subarray(7)]);
}
const EXE = process.platform === 'win32' ? '.exe' : '';
const HAS_ANI_TOOLS = [`busybox${EXE}`, `curl${EXE}`, 'ani-cli'].every((name) => {
    return existsSync(join(ROOT, 'resources', 'bin', 'ani', name));
});

interface Session {
    app: ElectronApplication;
    page: Page;
    userData: string;
    animeDir: string;
    callsLog: string;
}

let session: Session;
let workDir: string;

async function launch(userData: string, settings: Record<string, unknown> = {}, env: Record<string, string> = {}): Promise<Session> {
    const animeDir = join(workDir, 'anime');
    mkdirSync(userData, { recursive: true });
    writeFileSync(
        join(userData, 'settings.json'),
        JSON.stringify({ language: 'en', checkUpdatesOnStart: false, downloadDir: join(workDir, 'downloads'), animeDownloadDir: animeDir, ...settings })
    );
    const app = await electron.launch({
        executablePath: ELECTRON_PATH,
        args: [ROOT, '--no-sandbox', `--user-data-dir=${userData}`],
        env: { ...process.env, ...installedProgramsEnv(workDir), PULLWAVE_ANI_CLI: FAKE_ANI_CLI, PULLWAVE_ANIME_START_GAP_MS: '0', PULLWAVE_IMPORT_DIR: animeDir, PULLWAVE_ANILIST_URL: 'http://127.0.0.1:9/graphql', PULLWAVE_COVER_FALLBACK_URL: 'http://127.0.0.1:9', ...env }
    });
    const page = await app.firstWindow();
    await page.waitForSelector('.logo');
    await expect(page.getByText('// BOOTING SYSTEMS…')).toBeHidden({ timeout: 60000 });
    await leaveHome(page);
    return { app, page, userData, animeDir, callsLog: join(userData, 'anime', 'history', 'calls.log') };
}

function calls(): string[] {
    return readFileSync(session.callsLog, 'utf-8').split('\n').filter((line) => {
        return line.length > 0;
    });
}

async function openAnimeToday(page: Page): Promise<void> {
    await page.getByRole('button', { name: 'ANIME', exact: true }).click();
}

async function openAnimeTab(page: Page): Promise<void> {
    await openAnimeToday(page);
    await page.getByRole('navigation', { name: 'Anime' }).getByRole('button', { name: 'SEARCH', exact: true }).click();
}

async function openAnimeSettings(page: Page): Promise<void> {
    await openAnimeTab(page);
    await page.getByRole('navigation', { name: 'Anime' }).getByRole('button', { name: 'SETTINGS', exact: true }).click();
}

async function showDownloads(page: Page): Promise<void> {
    await page.getByRole('button', { name: /^DOWNLOADS \(\d+\)$/ }).click();
}

async function backFromDownloads(page: Page): Promise<void> {
    await page.getByRole('button', { name: 'BACK' }).click();
}

async function waitForDownloaded(page: Page): Promise<void> {
    await expect(page.locator('.toast').filter({ hasText: 'Download complete: ' }).first()).toBeVisible({ timeout: 20000 });
    await expect(page.getByRole('button', { name: 'DOWNLOADS (0)' })).toBeVisible({ timeout: 20000 });
}

function addDialog(page: Page): Locator {
    return page.getByRole('dialog', { name: 'Add to the library' });
}

async function openAddDialog(page: Page): Promise<Locator> {
    await page.getByRole('button', { name: 'ADD TO LIBRARY', exact: true }).click();
    await expect(addDialog(page)).toBeVisible();
    return addDialog(page);
}

async function confirmAdd(page: Page): Promise<void> {
    if (!(await addDialog(page).isVisible()) && (await page.getByRole('button', { name: 'ADD TO LIBRARY', exact: true }).isVisible())) {
        await openAddDialog(page);
    }
    if (await addDialog(page).isVisible()) {
        await addDialog(page).getByRole('button', { name: 'CONFIRM' }).click();
        await expect(addDialog(page)).toBeHidden();
    }
}

async function downloadFromLibrary(page: Page, episodes: number[], title = 'Fake Anime'): Promise<void> {
    await confirmAdd(page);
    await page.getByRole('button', { name: 'VIEW IN LIBRARY', exact: true }).click();
    await page.getByRole('button', { name: `SHOW EPISODES: ${title}`, exact: true }).click();
    for (const episode of episodes) {
        await page.getByRole('button', { name: `DOWNLOAD: ${title} EP ${episode}`, exact: true }).click();
    }
    await page.getByRole('navigation', { name: 'Anime' }).getByRole('button', { name: 'SEARCH', exact: true }).click();
}

async function answerConfirm(page: Page, title: string, answer: string): Promise<void> {
    await page.getByRole('dialog', { name: title }).getByRole('button', { name: answer, exact: true }).click();
}

async function search(page: Page, query: string): Promise<void> {
    await page.getByLabel('Anime name').fill(query);
    await page.getByLabel('Anime name').press('Enter');
}

async function openFirstResult(page: Page): Promise<void> {
    await search(page, 'fake');
    await page.getByRole('button', { name: 'OPEN: Fake Anime', exact: true }).click();
    await expect(page.getByRole('button', { name: 'EP 3', exact: true })).toBeVisible();
}

test.skip(!['linux', 'win32'].includes(process.platform) || !HAS_ANI_TOOLS, 'the anime section exists on Linux and Windows and needs `npm run fetch-binaries`');

const PLAYER_THEMES = THEMES;

test.beforeEach(async () => {
    workDir = mkdtempSync(join(tmpdir(), 'pullwave-anime-e2e-'));
    session = await launch(join(workDir, 'user-data'));
});

test.afterEach(async () => {
    await session.app.close();
    rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

test('adds the anime tab and opens its search', async () => {
    const { page } = session;
    const sections = page.getByRole('navigation', { name: 'Sections' });
    await expect(sections.getByRole('button')).toHaveText(['HOME', 'VIDEO DOWNLOADER', 'ANIME', 'MANGA', 'SETTINGS (GLOBAL)']);
    await expect(sections.getByRole('button', { name: 'SETTINGS (GLOBAL)' }).locator('svg.section-icon--settings')).toHaveCount(1);
    await openAnimeTab(page);
    await expect(page.getByRole('button', { name: 'ANIME', exact: true })).toHaveAttribute('aria-current', 'page');
    await expect(page.getByLabel('Anime name')).toBeVisible();
    await expect(page.getByLabel('Audio')).toHaveCount(0);
});

test('opens on the schedule, the first tab, with the updates and the search after it', async () => {
    const { page } = session;
    await openAnimeToday(page);
    const subNav = page.getByRole('navigation', { name: 'Anime' });
    await expect(subNav.getByRole('button')).toHaveText(['SCHEDULE', 'UPDATES', 'SEARCH', 'LIBRARY', 'HISTORY', 'DOWNLOADS (0)', '\u2699\uFE0E']);
    await expect(subNav.getByRole('button', { name: 'SCHEDULE', exact: true })).toHaveAttribute('aria-current', 'page');
    await expect(subNav.getByRole('button', { name: 'SEARCH', exact: true })).not.toHaveAttribute('aria-current');
    await expect(page.getByRole('region', { name: 'Anime schedule' })).toBeVisible();
    await expect(page.getByLabel('Anime name')).toHaveCount(0);

    await subNav.getByRole('button', { name: 'SEARCH', exact: true }).click();
    await expect(page.getByLabel('Anime name')).toBeVisible();
    await expect(page.getByRole('region', { name: 'Anime schedule' })).toHaveCount(0);
    await subNav.getByRole('button', { name: 'SCHEDULE', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Anime schedule' })).toBeVisible();
});

test('says that the schedule could not be had when AniList cannot be reached', async () => {
    const { page } = session;
    await openAnimeToday(page);

    await expect(page.getByRole('alert')).toHaveText('Network failure. Check your connection and try again.');
    await expect(page.getByRole('alert')).toHaveAttribute('title', /^AniList could not be reached: /);
    await expect(page.getByText('AIRING [0]')).toBeVisible();
    await expect(page.getByRole('listitem')).toHaveCount(0);
    expect(existsSync(session.callsLog) ? calls() : []).toEqual([]);
});

test.describe('the schedule', () => {
    interface AniListItem {
        id: number;
        title: string;
        episode: number;
        hours: number;
    }

    interface Asked {
        start: number;
        end: number;
        page: number;
        perPage: number;
    }

    const ITEMS: AniListItem[] = [
        { id: 1, title: 'Fake Anime', episode: 2, hours: 2 },
        { id: 2, title: 'Dandadan', episode: 3, hours: 13 },
        { id: 3, title: 'Blue Lock', episode: 5, hours: 30 }
    ];
    const COVER = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

    let aniList: Server;
    let aniListUrl: string;
    let asked: Asked[];

    function answer(items: AniListItem[]): void {
        aniList.removeAllListeners('request');
        aniList.on('request', (request, response) => {
            const chunks: Buffer[] = [];
            request.on('data', (chunk: Buffer) => {
                chunks.push(chunk);
            });
            request.on('end', () => {
                const variables = (JSON.parse(Buffer.concat(chunks).toString('utf8')) as { variables: Asked }).variables;
                asked.push(variables);
                const airingSchedules = items
                    .map((item) => {
                        return { item, airingAt: variables.start + 1 + item.hours * 3600 };
                    })
                    .filter(({ airingAt }) => {
                        return airingAt > variables.start && airingAt < variables.end;
                    })
                    .map(({ item, airingAt }) => {
                        return {
                            episode: item.episode,
                            airingAt,
                            media: { id: item.id, format: 'TV', countryOfOrigin: 'JP', isAdult: false, title: { romaji: item.title, english: null }, synonyms: [], coverImage: { large: COVER } }
                        };
                    });
                response.writeHead(200, { 'Content-Type': 'application/json' });
                response.end(JSON.stringify({ data: { Page: { pageInfo: { hasNextPage: false }, airingSchedules } } }));
            });
        });
    }

    async function openSchedule(items: AniListItem[]): Promise<Page> {
        answer(items);
        await session.app.close();
        session = await launch(join(workDir, 'user-data'), {}, { PULLWAVE_ANILIST_URL: aniListUrl });
        await openAnimeToday(session.page);
        return session.page;
    }

    function localTime(seconds: number, timeZone: string): string {
        return new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(seconds * 1000));
    }

    test.beforeEach(async () => {
        asked = [];
        aniList = createServer();
        await new Promise<void>((resolveListening) => {
            aniList.listen(0, '127.0.0.1', resolveListening);
        });
        aniListUrl = `http://127.0.0.1:${(aniList.address() as AddressInfo).port}/graphql`;
    });

    test.afterEach(async () => {
        aniList.closeAllConnections();
        await new Promise<void>((resolveClosed) => {
            aniList.close(() => {
                resolveClosed();
            });
        });
    });

    test('lists the day of today in the time zone of the machine, with the covers, in the order the episodes air', async () => {
        const page = await openSchedule(ITEMS);

        const items = page.getByRole('region', { name: 'Anime schedule' }).getByRole('listitem');
        await expect(page.getByText('AIRING [2]')).toBeVisible();
        await expect(items.locator('.history__title')).toHaveText(['Fake Anime', 'Dandadan']);
        await expect(items.nth(0).locator('.history__meta')).toContainText('EP 2');
        await expect(items.nth(1).locator('.history__meta')).toContainText('EP 3');
        await expect(items.locator('img')).toHaveCount(2);
        await expect(items.locator('img').first()).toHaveAttribute('src', COVER);
        await expect(page.getByRole('heading').filter({ hasText: / · TODAY$/ })).toHaveCount(1);
        await expect(page.getByLabel('View')).toHaveValue('day');
        await expect(page.getByLabel('Time zone')).toHaveCount(0);
        await expect(page.getByRole('button', { name: /^DOWNLOAD:/ })).toHaveCount(0);

        expect(asked).toHaveLength(1);
        const [day] = asked;
        expect((day?.end ?? 0) - (day?.start ?? 0) - 1).toBeGreaterThanOrEqual(23 * 3600);
        expect((day?.end ?? 0) - (day?.start ?? 0) - 1).toBeLessThanOrEqual(25 * 3600);
        expect(localTime((day?.start ?? 0) + 1, Intl.DateTimeFormat().resolvedOptions().timeZone)).toBe('00:00');
        expect([day?.page, day?.perPage]).toEqual([1, 50]);
    });

    test('shows every anime of the day as a card that can be clicked, with no badge about the source, and asks ani-cli for nothing by itself', async () => {
        const page = await openSchedule(ITEMS);
        const items = page.getByRole('region', { name: 'Anime schedule' }).getByRole('listitem');
        await expect(page.getByText('AIRING [2]')).toBeVisible();

        await expect(items.locator('.badge')).toHaveCount(0);
        await expect(items.nth(0).getByRole('button', { name: 'OPEN: Fake Anime, EP 2', exact: true })).toBeVisible();
        await expect(items.nth(1).getByRole('button', { name: 'OPEN: Dandadan, EP 3', exact: true })).toBeVisible();
        for (const position of [0, 1]) {
            await expect(items.nth(position)).not.toHaveClass(/cover-card--unavailable/);
            await expect(items.nth(position)).not.toHaveAttribute('aria-disabled');
            await expect(items.nth(position)).not.toHaveAttribute('title');
        }
        await page.waitForTimeout(1500);
        expect(existsSync(session.callsLog) ? calls() : []).toEqual([]);
    });

    test('opens on the day, whatever view was picked before: the view is not kept', async () => {
        const first = await openSchedule(ITEMS);
        await first.getByLabel('View').selectOption('week');
        await expect(first.getByText('AIRING [3]')).toBeVisible();

        const second = await openSchedule(ITEMS);

        await expect(second.getByLabel('View')).toHaveValue('day');
        await expect(second.getByText('AIRING [2]')).toBeVisible();
        await expect(second.locator('.schedule__day')).toHaveCount(1);
    });

    test('asks ani-cli about the anime of the week no more than about the ones of the day: about none', async () => {
        const page = await openSchedule(ITEMS);
        await expect(page.getByText('AIRING [2]')).toBeVisible();

        await page.getByLabel('View').selectOption('week');

        await expect(page.getByText('AIRING [3]')).toBeVisible();
        await expect(page.locator('.schedule__day').nth(1).getByRole('button', { name: 'OPEN: Blue Lock, EP 5', exact: true })).toBeVisible();
        await expect(page.locator('.schedule__day .badge')).toHaveCount(0);
        await page.waitForTimeout(1500);
        expect(existsSync(session.callsLog) ? calls() : []).toEqual([]);
    });

    test('shows the week divided by days and goes back to the day', async () => {
        const page = await openSchedule(ITEMS);
        await expect(page.getByText('AIRING [2]')).toBeVisible();

        await page.getByLabel('View').selectOption('week');

        await expect(page.getByText('AIRING [3]')).toBeVisible();
        const days = page.locator('.schedule__day');
        await expect(days).toHaveCount(7);
        await expect(days.nth(0).getByRole('listitem')).toHaveCount(2);
        await expect(days.nth(1).getByRole('listitem')).toHaveCount(1);
        await expect(days.nth(1).locator('.history__title')).toHaveText(['Blue Lock']);
        await expect(days.nth(2).getByText('// NOTHING AIRS.')).toBeVisible();
        await expect(page.getByRole('heading').filter({ hasText: / · TODAY$/ })).toHaveCount(1);
        const week = asked.at(-1);
        expect((week?.end ?? 0) - (week?.start ?? 0) - 1).toBeGreaterThanOrEqual(7 * 23 * 3600);
        expect((week?.end ?? 0) - (week?.start ?? 0) - 1).toBeLessThanOrEqual(7 * 25 * 3600);

        await page.getByLabel('View').selectOption('day');
        await expect(page.locator('.schedule__day')).toHaveCount(1);
        await expect(page.getByText('AIRING [2]')).toBeVisible();
    });

    test('searches the schedule by name, shows the date of the episode and does not ask AniList again', async () => {
        const page = await openSchedule(ITEMS);
        await page.getByLabel('View').selectOption('week');
        await expect(page.getByText('AIRING [3]')).toBeVisible();
        const before = asked.length;
        const field = page.getByRole('textbox', { name: 'Search the schedule' });

        await field.fill('blue');

        await expect(page.getByText('AIRING [1]')).toBeVisible();
        const days = page.locator('.schedule__day');
        await expect(days).toHaveCount(1);
        const items = days.getByRole('listitem');
        await expect(items.locator('.history__title')).toHaveText(['Blue Lock']);
        await expect(items.locator('.history__meta')).toHaveText(/^EP 5 · [A-Z][a-z]{2}, [A-Z][a-z]{2} \d{1,2} · \d{2}:\d{2}( [AP]M)?$/);
        await expect(page.getByRole('button', { name: 'OPEN: Fake Anime, EP 2' })).toHaveCount(0);

        await field.fill('naruto');

        await expect(page.getByText('// NO ANIME MATCHES "naruto".')).toBeVisible();
        await expect(page.getByText('AIRING [0]')).toBeVisible();
        await expect(page.locator('.schedule__day')).toHaveCount(0);

        await field.fill('');

        await expect(page.locator('.schedule__day')).toHaveCount(7);
        await expect(page.getByText('AIRING [3]')).toBeVisible();
        expect(asked).toHaveLength(before);
    });

    test('counts the days in the time zone that is picked in general settings', async () => {
        const page = await openSchedule(ITEMS);
        await expect(page.getByText('AIRING [2]')).toBeVisible();
        await expect(page.getByLabel('Time zone')).toHaveCount(0);
        const before = asked.length;

        await page.getByRole('button', { name: 'SETTINGS (GLOBAL)', exact: true }).click();
        await expect(page.getByLabel('Time zone')).toHaveValue('device');
        await page.getByLabel('Time zone').selectOption('Asia/Tokyo');
        await expect(page.getByLabel('Time zone')).toHaveValue('Asia/Tokyo');
        await expect(page.getByText('All changes saved.')).toBeVisible({ timeout: 6000 });

        await page.getByRole('button', { name: 'ANIME', exact: true }).click();
        await expect.poll(() => {
            return asked.length;
        }).toBe(before + 1);
        const tokyo = asked.at(-1);
        expect(localTime((tokyo?.start ?? 0) + 1, 'Asia/Tokyo')).toBe('00:00');
        await expect(page.locator('.schedule__day')).toHaveCount(1);
        await expect(page.getByText('AIRING [2]')).toBeVisible();
    });

    test('does not ask AniList again when the same day is shown again, and asks when REFRESH is pressed', async () => {
        const page = await openSchedule(ITEMS);
        await expect(page.getByText('AIRING [2]')).toBeVisible();
        expect(asked).toHaveLength(1);
        const subNav = page.getByRole('navigation', { name: 'Anime' });

        await subNav.getByRole('button', { name: 'SEARCH', exact: true }).click();
        await subNav.getByRole('button', { name: 'SCHEDULE', exact: true }).click();
        await expect(page.getByText('AIRING [2]')).toBeVisible();
        expect(asked).toHaveLength(1);

        await page.getByRole('button', { name: 'REFRESH', exact: true }).click();
        await expect.poll(() => {
            return asked.length;
        }).toBe(2);
        await expect(page.getByText('AIRING [2]')).toBeVisible();
    });

    test('serves the day from the week that was listed before, without asking AniList again', async () => {
        const page = await openSchedule(ITEMS);
        await expect(page.getByText('AIRING [2]')).toBeVisible();
        await page.getByLabel('View').selectOption('week');
        await expect(page.getByText('AIRING [3]')).toBeVisible();
        expect(asked).toHaveLength(2);

        await page.getByLabel('View').selectOption('day');

        await expect(page.getByText('AIRING [2]')).toBeVisible();
        await expect(page.locator('.schedule__day')).toHaveCount(1);
        expect(asked).toHaveLength(2);
    });

    test('keeps the listing for a day, so it is there when the app is opened again without asking AniList', async () => {
        const first = await openSchedule(ITEMS);
        await expect(first.getByText('AIRING [2]')).toBeVisible();
        expect(asked).toHaveLength(1);

        const second = await openSchedule(ITEMS);

        await expect(second.getByText('AIRING [2]')).toBeVisible();
        await expect(second.locator('.history__title')).toHaveText(['Fake Anime', 'Dandadan']);
        expect(asked).toHaveLength(1);
    });

    test('goes to the search and looks the anime up when its card is clicked', async () => {
        const page = await openSchedule(ITEMS);
        await expect(page.getByText('AIRING [2]')).toBeVisible();
        expect(existsSync(session.callsLog) ? calls() : []).toEqual([]);

        await page.getByRole('button', { name: 'OPEN: Fake Anime, EP 2', exact: true }).click();

        const subNav = page.getByRole('navigation', { name: 'Anime' });
        await expect(subNav.getByRole('button', { name: 'SEARCH', exact: true })).toHaveAttribute('aria-current', 'page');
        await expect(page.getByLabel('Anime name')).toHaveValue('Fake Anime');
        await expect(page.getByRole('button', { name: 'OPEN: Fake Anime', exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: 'OPEN: Fake Anime 2', exact: true })).toBeVisible();
        expect(calls()).toEqual(['sub | Fake Anime']);
    });

    test('looks the english name up first, then the romaji one, when its card is clicked, and stops at the one that finds the anime', async () => {
        aniList.removeAllListeners('request');
        aniList.on('request', (_request, response) => {
            response.writeHead(200, { 'Content-Type': 'application/json' });
            response.end(
                JSON.stringify({
                    data: {
                        Page: {
                            pageInfo: { hasNextPage: false },
                            airingSchedules: [
                                {
                                    episode: 4,
                                    airingAt: Math.floor(Date.now() / 1000),
                                    media: { id: 9, format: 'TV', countryOfOrigin: 'JP', isAdult: false, title: { romaji: 'Fake Anime', english: 'Nothing zzz' }, synonyms: [], coverImage: { large: null } }
                                }
                            ]
                        }
                    }
                })
            );
        });
        await session.app.close();
        session = await launch(join(workDir, 'user-data'), {}, { PULLWAVE_ANILIST_URL: aniListUrl });
        const { page } = session;
        await openAnimeToday(page);

        await expect(page.getByRole('button', { name: 'OPEN: Nothing zzz, EP 4', exact: true })).toBeVisible();
        expect(existsSync(session.callsLog) ? calls() : []).toEqual([]);

        await page.getByRole('button', { name: 'OPEN: Nothing zzz, EP 4', exact: true }).click();

        await expect(page.getByRole('button', { name: 'OPEN: Fake Anime', exact: true })).toBeVisible();
        await expect(page.getByLabel('Anime name')).toHaveValue('Fake Anime');
        expect(calls()).toEqual(['sub | Nothing zzz', 'sub | Fake Anime']);
    });

    test('says nothing airs when the day is empty', async () => {
        const page = await openSchedule([]);

        await expect(page.getByText('// NOTHING AIRS IN THIS PERIOD.')).toBeVisible();
        await expect(page.getByText('AIRING [0]')).toBeVisible();
        await expect(page.getByRole('listitem')).toHaveCount(0);
    });
});

test('keeps the anime that was opened in the history, opens it again from there and removes it', async () => {
    const { page } = session;
    await openAnimeTab(page);
    const subNav = page.getByRole('navigation', { name: 'Anime' });
    await subNav.getByRole('button', { name: 'HISTORY', exact: true }).click();
    await expect(subNav.getByRole('button', { name: 'HISTORY', exact: true })).toHaveAttribute('aria-current', 'page');
    await expect(page.getByText('// NOTHING OPENED YET. SEARCH AN ANIME OR PLAY AN EPISODE.')).toBeVisible();

    await subNav.getByRole('button', { name: 'SEARCH', exact: true }).click();
    await openFirstResult(page);
    await subNav.getByRole('button', { name: 'HISTORY', exact: true }).click();
    const history = page.getByRole('region', { name: 'Anime history' });
    await expect(history.getByText('HISTORY [1]')).toBeVisible();
    await expect(history.locator('.series__title')).toHaveText(['Fake Anime']);
    await expect(history.locator('.history__meta')).not.toContainText('SUB');

    await history.getByRole('button', { name: 'OPEN: Fake Anime', exact: true }).click();
    await expect(page.getByRole('button', { name: 'EP 3', exact: true })).toBeVisible();

    await subNav.getByRole('button', { name: 'HISTORY', exact: true }).click();
    await history.getByRole('button', { name: 'REMOVE FROM HISTORY: Fake Anime', exact: true }).click();
    await answerConfirm(page, 'Remove "Fake Anime" from the history?', 'REMOVE');
    await expect(page.getByText('// NOTHING OPENED YET. SEARCH AN ANIME OR PLAY AN EPISODE.')).toBeVisible();
});

test('opens an anime of the history on its series in the library when it is there, and goes back to the history with the mouse', async () => {
    const { page } = session;
    const subNav = page.getByRole('navigation', { name: 'Anime' });
    await downloadFirstEpisode(page);
    await subNav.getByRole('button', { name: 'HISTORY', exact: true }).click();
    await page.getByRole('region', { name: 'Anime history' }).getByRole('button', { name: 'OPEN: Fake Anime', exact: true }).click();

    await expect(subNav.getByRole('button', { name: 'LIBRARY', exact: true })).toHaveAttribute('aria-current', 'page');
    await expect(page.getByTestId('series-view')).toBeVisible();
    await expect(page.getByRole('heading', { level: 3, name: 'Fake Anime' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'EP 3', exact: true })).toHaveCount(0);

    await page.evaluate(() => {
        window.dispatchEvent(new MouseEvent('mouseup', { button: 3, bubbles: true, cancelable: true }));
    });
    await expect(subNav.getByRole('button', { name: 'HISTORY', exact: true })).toHaveAttribute('aria-current', 'page');
    await expect(page.getByRole('region', { name: 'Anime history' })).toBeVisible();
});

async function pressSideButton(page: Page, button: 3 | 4): Promise<void> {
    await page.evaluate((which) => {
        window.dispatchEvent(new MouseEvent('mouseup', { button: which, bubbles: true, cancelable: true }));
    }, button);
}

test('the buttons of the mouse go through the home screen, its blocks and the screen of a season, one page each', async () => {
    const { page } = session;
    const subNav = page.getByRole('navigation', { name: 'Anime' });
    const sections = page.getByRole('navigation', { name: 'Sections' });
    await downloadFirstEpisode(page);

    await sections.getByRole('button', { name: 'HOME', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Home' })).toBeVisible();
    await page.getByRole('button', { name: 'UPDATES: ANIME', exact: true }).click();
    await expect(subNav.getByRole('button', { name: 'UPDATES', exact: true })).toHaveAttribute('aria-current', 'page');
    await pressSideButton(page, 3);
    await expect(sections.getByRole('button', { name: 'HOME', exact: true })).toHaveAttribute('aria-current', 'page');
    await expect(page.getByRole('region', { name: 'Home' })).toBeVisible();
    await pressSideButton(page, 4);
    await expect(subNav.getByRole('button', { name: 'UPDATES', exact: true })).toHaveAttribute('aria-current', 'page');

    await subNav.getByRole('button', { name: 'LIBRARY', exact: true }).click();
    await page.getByRole('button', { name: 'OPEN SERIES: Fake Anime', exact: true }).click();
    await expect(page.getByTestId('series-view')).toBeVisible();
    await page.getByRole('button', { name: 'SHOW EPISODES: Fake Anime', exact: true }).click();
    await expect(page.getByTestId('season-view')).toBeVisible();
    await pressSideButton(page, 3);
    await expect(page.getByTestId('series-view')).toBeVisible();
    await expect(page.getByTestId('season-view')).toHaveCount(0);
    await pressSideButton(page, 4);
    await expect(page.getByTestId('season-view')).toBeVisible();
    await pressSideButton(page, 3);
    await pressSideButton(page, 3);
    await expect(page.getByTestId('anime-card')).toHaveCount(1);
});

test('the history of the anime survives closing the app and can be cleared', async () => {
    const { page } = session;
    await openAnimeTab(page);
    await openFirstResult(page);
    await session.app.close();

    session = await launch(join(workDir, 'user-data'));
    const reopened = session.page;
    await openAnimeTab(reopened);
    const subNav = reopened.getByRole('navigation', { name: 'Anime' });
    await subNav.getByRole('button', { name: 'HISTORY', exact: true }).click();
    await expect(reopened.getByRole('region', { name: 'Anime history' }).locator('.series__title')).toHaveText(['Fake Anime']);

    await reopened.getByRole('button', { name: 'CLEAR HISTORY', exact: true }).click();
    await answerConfirm(reopened, 'Clear the history?', 'CLEAR HISTORY');
    await expect(reopened.getByText('// NOTHING OPENED YET. SEARCH AN ANIME OR PLAY AN EPISODE.')).toBeVisible();
});

async function clickOnRow(page: Page, part: Locator): Promise<void> {
    await part.scrollIntoViewIfNeeded();
    const box = await part.boundingBox();
    if (box === null) {
        throw new Error('The part of the row is not on the screen');
    }
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

test('opens an anime from the search by clicking anywhere on its card', async () => {
    const { page } = session;
    await openAnimeTab(page);
    await search(page, 'fake');
    await expect(page.getByText('2 RESULTS')).toBeVisible();
    await expect(page.getByRole('button', { name: 'OPEN', exact: true })).toHaveCount(0);

    const card = page.locator('li.history__item').filter({ hasText: 'Fake Anime 2' });
    const box = await card.boundingBox();
    await page.mouse.click((box?.x ?? 0) + (box?.width ?? 0) - 24, (box?.y ?? 0) + (box?.height ?? 0) / 2);

    await expect(page.getByRole('button', { name: 'EP 3', exact: true })).toBeVisible();
    expect(calls().some((line) => {
        return line.startsWith('sub | -S 2 ');
    })).toBe(true);
});

test('opens a series, shows its episodes and plays one by clicking on the rows, and the buttons of a row do not trigger it', async () => {
    const { page } = session;
    await downloadFirstEpisode(page);
    await page.getByRole('button', { name: 'LIBRARY', exact: true }).click();

    await expect(page.getByRole('button', { name: 'OPEN SERIES', exact: true })).toHaveCount(0);
    await clickOnRow(page, page.getByTestId('anime-card').locator('.badge'));
    await expect(page.getByTestId('series-view')).toBeVisible();

    const season = page.getByTestId('anime-season');
    await expect(page.getByTestId('anime-episode')).toHaveCount(0);
    await expect(season.getByRole('button', { name: /^SHOW EPISODES: / })).toBeVisible();
    await expect(season.locator('.cover')).toHaveCount(1);
    await clickOnRow(page, season.locator('.season__meta'));
    await expect(page.getByTestId('season-view')).toBeVisible();
    await expect(page.getByTestId('series-view')).toHaveCount(0);
    await expect(page.getByTestId('anime-episode')).toHaveCount(3);
    await page.getByRole('button', { name: 'BACK', exact: true }).click();
    await expect(page.getByTestId('season-view')).toHaveCount(0);
    await expect(page.getByTestId('anime-episode')).toHaveCount(0);
    await clickOnRow(page, season.locator('.season__meta'));
    await expect(page.getByTestId('anime-episode')).toHaveCount(3);

    await page.getByRole('button', { name: 'MARK AS WATCHED: Fake Anime EP 1' }).click();
    await expect(page.getByRole('button', { name: 'MARK AS UNWATCHED: Fake Anime EP 1' })).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByTestId('anime-episode')).toHaveCount(3);

    await expect(page.getByRole('button', { name: 'PLAY', exact: true })).toHaveCount(0);
    await clickOnRow(page, page.getByTestId('anime-episode').locator('.history__meta').first());
    await expect(page.getByRole('dialog', { name: 'Fake Anime · EP 1' })).toBeVisible();
});

test('the back and forward buttons of the mouse go through the series of the library in the order it was opened', async () => {
    const { page } = session;
    const pressSideButton = async (button: 3 | 4): Promise<boolean> => {
        return page.evaluate((which) => {
            const event = new MouseEvent('mouseup', { button: which, bubbles: true, cancelable: true });
            window.dispatchEvent(event);
            return event.defaultPrevented;
        }, button);
    };
    const animeBar = page.getByRole('navigation', { name: 'Anime' });
    await downloadFirstEpisode(page);
    await animeBar.getByRole('button', { name: 'LIBRARY', exact: true }).click();
    await expect(page.getByTestId('anime-card')).toHaveCount(1);
    await page.getByRole('button', { name: 'OPEN SERIES: Fake Anime' }).click();
    await expect(page.getByTestId('series-view')).toBeVisible();

    expect(await pressSideButton(3)).toBe(true);
    await expect(page.getByTestId('series-view')).toHaveCount(0);
    await expect(page.getByTestId('anime-card')).toHaveCount(1);
    await expect(animeBar.getByRole('button', { name: 'LIBRARY', exact: true })).toHaveAttribute('aria-current', 'page');

    expect(await pressSideButton(4)).toBe(true);
    await expect(page.getByTestId('series-view')).toBeVisible();
    await expect(page.getByRole('button', { name: 'BACK TO LIBRARY' })).toBeVisible();

    expect(await pressSideButton(3)).toBe(true);
    expect(await pressSideButton(3)).toBe(true);
    await expect(animeBar.getByRole('button', { name: 'SEARCH', exact: true })).toHaveAttribute('aria-current', 'page');
    await expect(page.getByTestId('series-view')).toHaveCount(0);

    expect(await pressSideButton(4)).toBe(true);
    expect(await pressSideButton(4)).toBe(true);
    await expect(page.getByTestId('series-view')).toBeVisible();
    await page.getByRole('button', { name: 'BACK TO LIBRARY' }).click();
    await expect(page.getByTestId('anime-card')).toHaveCount(1);
    expect(await pressSideButton(3)).toBe(true);
    await expect(page.getByTestId('series-view')).toBeVisible();
});

for (const theme of PLAYER_THEMES) {
test(`in fullscreen, in the ${theme} theme, the controls float over the video and go away when the mouse is still, and the part of the timeline already watched is the still bar of a download @resize`, async () => {
    await session.app.close();
    session = await launch(join(workDir, 'user-data'), { ...themeChoiceOf(theme) });
    const { page } = session;
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await downloadFirstEpisode(page);
    await page.getByRole('button', { name: 'LIBRARY', exact: true }).click();
    await page.getByRole('button', { name: 'OPEN SERIES: Fake Anime' }).click();
    await page.getByRole('button', { name: 'SHOW EPISODES: Fake Anime', exact: true }).click();
    await page.getByRole('button', { name: 'PLAY: Fake Anime EP 1' }).click();
    const dialog = page.getByRole('dialog', { name: 'Fake Anime · EP 1' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Fullscreen' }).click();
    await expect.poll(() => {
        return page.evaluate(() => {
            return document.fullscreenElement !== null;
        });
    }).toBe(true);

    const timeline = async (playing: 'true' | 'false') => {
        await page.mouse.move(300, 300);
        await page.mouse.move(320, 320);
        return page.evaluate((state) => {
            const box = document.querySelector('.player__timeline') as HTMLElement;
            const bar = box.querySelector('.progress__bar') as HTMLElement;
            const track = box.querySelector('.progress') as HTMLElement;
            const slider = box.querySelector('.player__seek') as HTMLElement;
            bar.style.transition = 'none';
            bar.style.width = '40%';
            (document.querySelector('.player__controls') as HTMLElement).setAttribute('data-playing', state);
            const barStyle = getComputedStyle(bar);
            const trackStyle = getComputedStyle(track);
            const sliderStyle = getComputedStyle(slider);
            const boxRect = box.getBoundingClientRect();
            const sliderRect = slider.getBoundingClientRect();
            return {
                barWidthRatio: Math.round((bar.getBoundingClientRect().width / (track.getBoundingClientRect().width - 2)) * 100),
                barBackgroundSize: barStyle.backgroundSize,
                barAnimationName: barStyle.animationName,
                barAnimationDuration: barStyle.animationDuration,
                barAnimationPlayState: barStyle.animationPlayState,
                barFilter: barStyle.filter,
                barBoxShadow: barStyle.boxShadow === 'none' ? 'none' : 'glow',
                neon: document.documentElement.dataset.themeStyle === 'neon',
                trackHeight: trackStyle.height,
                trackBorder: trackStyle.borderTopWidth,
                trackStyle: trackStyle.borderTopStyle,
                sliderBackground: sliderStyle.backgroundColor,
                sliderBorder: sliderStyle.borderTopWidth,
                sliderShadow: sliderStyle.boxShadow,
                sliderOverBar: Math.round(sliderRect.width) === Math.round(boxRect.width) && Math.round(sliderRect.height) === Math.round(boxRect.height)
            };
        }, playing);
    };

    const playing = await timeline('true');
    expect(playing).toEqual({
        barWidthRatio: 40,
        barBackgroundSize: '100% 100%',
        barAnimationName: 'none',
        barAnimationDuration: '0s',
        barAnimationPlayState: 'running',
        barFilter: 'none',
        barBoxShadow: playing.neon ? 'glow' : 'none',
        neon: playing.neon,
        trackHeight: '14px',
        trackBorder: '1px',
        trackStyle: 'solid',
        sliderBackground: 'rgba(0, 0, 0, 0)',
        sliderBorder: '0px',
        sliderShadow: 'none',
        sliderOverBar: true
    });

    const paused = await timeline('false');
    expect(paused).toEqual(playing);

    const controls = dialog.locator('.player__controls');
    const floating = await controls.evaluate((element) => {
        const style = getComputedStyle(element);
        return { position: style.position, bottom: style.bottom, backgroundColor: style.backgroundColor, borderTopWidth: style.borderTopWidth };
    });
    expect(floating).toEqual({ position: 'absolute', bottom: '0px', backgroundColor: 'rgba(0, 0, 0, 0)', borderTopWidth: '0px' });
    const video = await dialog.locator('.player__video').boundingBox();
    const stage = await dialog.locator('.player__stage').boundingBox();
    expect(stage!.height - video!.height).toBeGreaterThanOrEqual(0);
    expect(stage!.height - video!.height).toBeLessThanOrEqual(4);

    await expect(controls).toHaveAttribute('data-hidden', 'true', { timeout: 6000 });
    await expect
        .poll(() => {
            return controls.evaluate((element) => {
                const style = getComputedStyle(element);
                return { opacity: style.opacity, pointerEvents: style.pointerEvents, cursor: getComputedStyle(document.querySelector('.player__video') as HTMLElement).cursor };
            });
        })
        .toEqual({ opacity: '0', pointerEvents: 'none', cursor: 'none' });
    await page.mouse.move(340, 340);
    await expect(controls).toHaveAttribute('data-hidden', 'false');
    await expect.poll(() => {
        return controls.evaluate((element) => {
            return getComputedStyle(element).opacity;
        });
    }).toBe('1');
});
}

test('in fullscreen, keeps the subtitle above the controls while they show, back at the bottom when they go, and whole when it is at the top @resize', async () => {
    const FFMPEG = join(ROOT, 'resources', 'bin', `ffmpeg${EXE}`);
    test.skip(!existsSync(FFMPEG), 'needs the bundled ffmpeg to make a video: run `npm run fetch-binaries`');
    const { page, animeDir } = session;
    await downloadFirstEpisode(page);
    const base = join(animeDir, 'Fake Anime', 'Season 1', 'Episode 1', 'Fake Anime Episode 1');
    execFileSync(FFMPEG, ['-hide_banner', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x226688:s=1280x720:r=10:d=20', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', `${base}.mp4`], { stdio: 'pipe' });
    writeFileSync(`${base}.vtt`, 'WEBVTT\n\n00:00:00.000 --> 00:00:10.000\nMMMMMMMM\n\n00:00:10.000 --> 00:00:20.000 line:5%\nMMMMMMMM\n');
    await page.getByRole('button', { name: 'LIBRARY', exact: true }).click();
    await page.getByRole('button', { name: 'OPEN SERIES: Fake Anime' }).click();
    await page.getByRole('button', { name: 'SHOW EPISODES: Fake Anime', exact: true }).click();
    await page.getByRole('button', { name: 'PLAY: Fake Anime EP 1' }).click();
    const dialog = page.getByRole('dialog', { name: 'Fake Anime · EP 1' });
    const controls = dialog.locator('.player__controls');
    await dialog.getByRole('button', { name: 'Fullscreen' }).click();
    await expect.poll(() => {
        return page.evaluate(() => {
            return document.fullscreenElement !== null;
        });
    }).toBe(true);
    const controlsTop = await controls.evaluate((element) => {
        return window.innerHeight - element.getBoundingClientRect().height;
    });
    await page.addStyleTag({ content: '.player__controls > *, .player__center, .player__loading { visibility: hidden !important; }' });

    const subtitleRows = async (): Promise<{ top: number; bottom: number }> => {
        const picture = (await page.screenshot()).toString('base64');
        return page.evaluate(async (encoded) => {
            const bytes = Uint8Array.from(atob(encoded), (letter) => {
                return letter.charCodeAt(0);
            });
            const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
            const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
            const context = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D;
            context.drawImage(bitmap, 0, 0);
            const { data, width, height } = context.getImageData(0, 0, bitmap.width, bitmap.height);
            const rows: number[] = [];
            for (let row = 0; row < height; row += 1) {
                for (let column = 0; column < width; column += 1) {
                    const at = (row * width + column) * 4;
                    if (data[at] === 0xf6 && data[at + 1] === 0xe9 && data[at + 2] === 0xff) {
                        rows.push(row);
                        break;
                    }
                }
            }
            const scale = height / window.innerHeight;
            return { top: (rows[0] ?? -1) / scale, bottom: (rows.at(-1) ?? -1) / scale };
        }, picture);
    };
    const pauseAt = async (seconds: number): Promise<void> => {
        await dialog.locator('video').evaluate(async (video: HTMLVideoElement, second) => {
            video.pause();
            const moved = new Promise<void>((done) => {
                video.addEventListener('seeked', () => {
                    done();
                }, { once: true });
            });
            video.currentTime = second;
            await moved;
        }, seconds);
    };
    const wakeControls = async (): Promise<void> => {
        await page.mouse.move(300, 300);
        await page.mouse.move(320, 320);
        await expect(controls).toHaveAttribute('data-hidden', 'false');
        await page.waitForTimeout(500);
    };

    await pauseAt(5);
    await wakeControls();
    const raised = await subtitleRows();
    expect(raised.top).toBeGreaterThan(controlsTop / 2);
    expect(raised.bottom).toBeLessThanOrEqual(controlsTop);

    await expect(controls).toHaveAttribute('data-hidden', 'true', { timeout: 6000 });
    await page.waitForTimeout(500);
    const resting = await subtitleRows();
    expect(resting.bottom).toBeGreaterThan(controlsTop);
    expect(resting.bottom - resting.top).toBeCloseTo(raised.bottom - raised.top, 0);

    await pauseAt(15);
    await wakeControls();
    const high = await subtitleRows();
    expect(high.top).toBeGreaterThan(0);
    expect(high.bottom).toBeLessThan(controlsTop / 2);
    expect(high.bottom - high.top).toBeCloseTo(resting.bottom - resting.top, 0);
});

test('shows the title of the anime the source picked on its own, not the words searched, when the script lists it', async () => {
    const { page } = session;
    await openAnimeTab(page);
    await search(page, 'loneshown');
    const card = page.getByRole('listitem');
    await expect(card).toHaveCount(1);
    await expect(page.locator('.history__title')).toHaveText(['Picked Anime']);
    await expect(page.getByRole('button', { name: 'OPEN: Picked Anime', exact: true })).toBeVisible();
    await expect(page.getByTestId('anime-result-unconfirmed')).toHaveCount(0);
    await page.getByRole('button', { name: 'OPEN: Picked Anime', exact: true }).click();
    await expect(page.getByRole('button', { name: 'EP 3', exact: true })).toBeVisible();
    await expect(page.getByTestId('anime-result-unconfirmed')).toHaveCount(0);
});

test('says the name could not be confirmed, with no cover, for an anime the source picked on its own and did not name', async () => {
    const { page } = session;
    await openAnimeTab(page);
    await search(page, 'loneunlisted');
    const card = page.getByRole('listitem');
    await expect(card).toHaveCount(1);
    await expect(page.locator('.history__title')).toHaveText(['loneunlisted']);
    await expect(card.getByTestId('anime-result-unconfirmed')).toHaveText('ANIME PICKED BY THE SOURCE: THE NAME COULD NOT BE CONFIRMED');
    await expect(card.locator('.cover')).toHaveText('COVER NOT FOUND');
    await expect(card.locator('img.cover')).toHaveCount(0);
    await page.getByRole('button', { name: 'OPEN: loneunlisted', exact: true }).click();
    await expect(page.getByRole('button', { name: 'EP 3', exact: true })).toBeVisible();
    await expect(page.getByTestId('anime-result-unconfirmed')).toHaveText('ANIME PICKED BY THE SOURCE: THE NAME COULD NOT BE CONFIRMED');
    await expect(page.locator('.anime__detail .series__cover .cover')).toHaveText('COVER NOT FOUND');
});

test('tells two anime that have the same title apart by the id of the source, and keeps each one with its own episodes', async () => {
    const { page } = session;
    await openAnimeTab(page);
    await search(page, 'twin');
    await expect(page.locator('.history__title')).toHaveText(['Twin Anime', 'Twin Anime (season 2)']);

    await page.getByRole('button', { name: 'OPEN: Twin Anime', exact: true }).click();
    await expect(page.getByRole('button', { name: 'EP 3', exact: true })).toBeVisible();
    await confirmAdd(page);
    await expect(page.getByRole('button', { name: 'VIEW IN LIBRARY', exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'BACK', exact: true }).click();
    await expect(page.locator('.history__title')).toHaveText(['Twin Anime', 'Twin Anime (season 2)']);
    await page.getByRole('button', { name: 'OPEN: Twin Anime (season 2)', exact: true }).click();
    await expect(page.getByRole('button', { name: 'EP 2', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'EP 3', exact: true })).toHaveCount(0);
    await confirmAdd(page);
    await expect(page.getByRole('button', { name: 'VIEW IN LIBRARY', exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'LIBRARY', exact: true }).click();
    await expect(page.getByTestId('anime-card')).toHaveCount(2);
    await page.getByRole('button', { name: 'OPEN SERIES: Twin Anime', exact: true }).click();
    await page.getByRole('button', { name: 'SHOW EPISODES: Twin Anime', exact: true }).click();
    await expect(page.getByTestId('anime-episode')).toHaveCount(3);
    await page.getByRole('button', { name: 'LIBRARY', exact: true }).click();
    await page.getByRole('button', { name: 'OPEN SERIES: Twin Anime (season 2)', exact: true }).click();
    await page.getByRole('button', { name: 'SHOW EPISODES: Twin Anime (season 2)', exact: true }).click();
    await expect(page.getByTestId('anime-episode')).toHaveCount(2);
});

function searchMinCalls(userData: string, words: string): string[] {
    return readFileSync(join(userData, 'anime', 'history', 'search-min.log'), 'utf-8')
        .split('\n')
        .filter((line) => {
            return line.endsWith(` ${words}`);
        });
}

test('lists the results past the first page as the list is scrolled to its end, and opens one that is on a later page', async () => {
    const { page, userData } = session;
    await openAnimeTab(page);
    await search(page, 'many');

    await expect(page.getByText('30 RESULTS', { exact: true })).toBeVisible();
    await expect(page.locator('.history__title').first()).toHaveText('Many Anime 1');
    await expect(page.getByRole('button', { name: /LOAD MORE/ })).toHaveCount(0);
    await page.getByTestId('anime-end-of-list').scrollIntoViewIfNeeded();
    await expect(page.getByText('60 RESULTS', { exact: true })).toBeVisible();
    await page.getByTestId('anime-end-of-list').scrollIntoViewIfNeeded();
    await expect(page.getByText('70 RESULTS', { exact: true })).toBeVisible();
    await expect(page.getByTestId('anime-end-of-list')).toHaveCount(0);
    await expect(page.getByTestId('anime-results-limit')).toHaveCount(0);
    await scrollToBottom(page);
    await expect(page.locator('.history__title').last()).toHaveText('Many Anime 70');
    await expect(page.getByTestId('list-window-spacer')).not.toHaveCount(0);
    await expect(page.getByText('Many Anime 1', { exact: true })).toHaveCount(0);
    expect(await page.locator('.history__title').count()).toBeLessThan(70);
    expect(searchMinCalls(userData, 'many')).toEqual(['1 | many', '31 | many', '61 | many']);
    await scrollToTop(page);
    await expect(page.locator('.history__title').first()).toHaveText('Many Anime 1');

    const later = page.getByRole('button', { name: 'OPEN: Many Anime 45', exact: true });
    await scrollUntilDrawn(page, later);
    await later.click();
    await expect(page.getByRole('button', { name: 'EP 3', exact: true })).toBeVisible();
    expect(searchMinCalls(userData, '-S 45 many')).toEqual(['45 | -S 45 many']);
});

test('lists no more than the most results of a search and asks to make it more specific', async () => {
    const { page, userData } = session;
    await openAnimeTab(page);
    await search(page, 'endless');

    await expect(page.getByText('30 RESULTS', { exact: true })).toBeVisible();
    for (const count of [60, 90]) {
        await page.getByTestId('anime-end-of-list').scrollIntoViewIfNeeded();
        await expect(page.getByText(`${String(count)} RESULTS`, { exact: true })).toBeVisible();
    }
    await expect(page.getByTestId('anime-results-limit')).toHaveCount(0);
    await page.getByTestId('anime-end-of-list').scrollIntoViewIfNeeded();

    await expect(page.getByText('120 RESULTS', { exact: true })).toBeVisible();
    await expect(page.getByTestId('anime-results-limit')).toHaveText('Showing the first 120 results. Make the search more specific to see the others.');
    await expect(page.getByTestId('anime-end-of-list')).toHaveCount(0);
    await scrollToBottom(page);
    await expect(page.locator('.history__title').last()).toHaveText('Many Anime 120');
    await expect(page.getByTestId('list-window-spacer')).not.toHaveCount(0);
    expect(await page.locator('.history__title').count()).toBeLessThan(120);
    await page.waitForTimeout(1500);
    expect(searchMinCalls(userData, 'endless')).toEqual(['1 | endless', '31 | endless', '61 | endless', '91 | endless']);
    await expect(page.getByText('120 RESULTS', { exact: true })).toBeVisible();
});

test('searches an anime, lists the results and reports when nothing is found', { tag: '@windows' }, async () => {
    const { page } = session;
    await openAnimeTab(page);
    await search(page, 'fake');
    await expect(page.getByText('2 RESULTS')).toBeVisible();
    await expect(page.locator('.history__title')).toHaveText(['Fake Anime', 'Fake Anime 2']);
    expect(calls()).toEqual(['sub | fake']);

    await search(page, 'zzz');
    const notFound = page.getByTestId('not-found');
    await expect(notFound).toHaveClass('not-found not-found--screen');
    await expect(notFound.locator('.not-found__text')).toHaveText('// NOTHING FOUND.');
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect.poll(() => {
        return notFound.locator('.not-found__cross').evaluate((cross) => {
            return getComputedStyle(cross).transform;
        });
    }).toBe('none');
    await expect.poll(() => {
        return notFound.locator('.not-found__text').evaluate((text) => {
            return getComputedStyle(text).opacity;
        });
    }).toBe('1');
    expect(await notFound.locator('.not-found__lens').evaluate((lens) => {
        return getComputedStyle(lens).animationName;
    })).toBe('none');
    expect(calls()).toEqual(['sub | fake', 'sub | zzz']);
});

test('clears the results when the name is emptied', async () => {
    const { page } = session;
    await openAnimeTab(page);
    await search(page, 'fake');
    await expect(page.getByText('2 RESULTS')).toBeVisible();
    await expect(page.locator('.history__title')).toHaveCount(2);

    await page.getByLabel('Anime name').fill('');

    await expect(page.getByText('2 RESULTS')).toBeHidden();
    await expect(page.locator('.history__title')).toHaveCount(0);
    await expect(page.getByLabel('Anime name')).toHaveValue('');
    await expect(page.getByRole('region', { name: 'Search anime' }).getByRole('button', { name: 'SEARCH', exact: true })).toBeDisabled();
    expect(calls()).toEqual(['sub | fake']);
});

test('clears the message of a search that found nothing when the name is emptied', async () => {
    const { page } = session;
    await openAnimeTab(page);
    await search(page, 'zzz');
    await expect(page.getByTestId('not-found')).toHaveText('// NOTHING FOUND.');
    await page.getByLabel('Anime name').fill('');
    await expect(page.getByTestId('not-found')).toHaveCount(0);
    await expect(page.getByRole('alert')).toHaveCount(0);
});

test('searches the subtitled anime, with no choice of audio', async () => {
    const { page } = session;
    await openAnimeTab(page);
    await expect(page.getByLabel('Audio')).toHaveCount(0);
    await search(page, 'fake');
    await expect(page.getByText('2 RESULTS')).toBeVisible();
    expect(calls()).toEqual(['sub | fake']);
});

test('opens an anime and lists its episodes', { tag: '@windows' }, async () => {
    const { page } = session;
    await openAnimeTab(page);
    await openFirstResult(page);
    await expect(page.getByText('3 EPISODES', { exact: true })).toBeVisible();
    await expect(page.locator('.episode-chip')).toHaveText(['EP 1', 'EP 2', 'EP 3']);
    expect(calls()).toEqual(['sub | fake', 'sub | -S 1 fake']);
    await page.getByRole('button', { name: 'BACK' }).click();
    await expect(page.getByText('2 RESULTS')).toBeVisible();
});

test('lists the episodes from the last one when the user chooses it, and keeps the order when the app opens again', async () => {
    const { page } = session;
    await openAnimeTab(page);
    await openFirstResult(page);
    const order = page.getByRole('combobox', { name: 'Sort by' });
    await expect(order).toHaveValue('asc');
    await order.selectOption('desc');
    await expect(page.locator('.episode-chip')).toHaveText(['EP 3', 'EP 2', 'EP 1']);

    await session.app.close();
    session = await launch(session.userData);
    await openAnimeTab(session.page);
    await openFirstResult(session.page);
    await expect(session.page.getByRole('combobox', { name: 'Sort by' })).toHaveValue('desc');
    await expect(session.page.locator('.episode-chip')).toHaveText(['EP 3', 'EP 2', 'EP 1']);
});

test('announces a finished download with a toast that takes itself away after five seconds', async () => {
    const { page } = session;
    await openAnimeTab(page);
    await openFirstResult(page);
    await downloadFromLibrary(page, [2]);

    const toast = page.locator('.toast').filter({ hasText: 'Download complete: Fake Anime · EP 2' });
    await expect(toast).toBeVisible({ timeout: 20000 });
    await expect(toast).toBeHidden({ timeout: 8000 });
});

test('downloads an episode in the best quality and shows it in the library', { tag: '@windows' }, async () => {
    const { page, animeDir } = session;
    await openAnimeTab(page);
    await openFirstResult(page);
    await downloadFromLibrary(page, [2]);

    await waitForDownloaded(page);
    await showDownloads(page);
    await expect(page.getByTestId('anime-job')).toHaveCount(0, { timeout: FINISHED_CARD_TIMEOUT });
    await expect(page.getByText('// NO DOWNLOADS YET.')).toBeVisible();
    await backFromDownloads(page);
    expect(calls().at(-1)).toBe('sub | -d -S 1 -e 2 -q best fake');

    const video = join(animeDir, 'Fake Anime', 'Season 1', 'Episode 2', 'Fake Anime Episode 2.mp4');
    expect(readFileSync(video, 'utf-8')).toBe('FAKEVIDEO0123456789');
    expect(readFileSync(join(animeDir, 'Fake Anime', 'Season 1', 'Episode 2', 'Fake Anime Episode 2.vtt'), 'utf-8')).toBe('WEBVTT\n');

    await page.getByRole('button', { name: 'LIBRARY', exact: true }).click();
    const card = page.getByTestId('anime-card');
    await expect(card.getByRole('heading')).toHaveText('Fake Anime');
    await expect(card.getByText('1 SEASON')).toBeVisible();
    await card.getByRole('button', { name: 'OPEN SERIES: Fake Anime' }).click();
    await page.getByRole('button', { name: 'SHOW EPISODES: Fake Anime', exact: true }).click();
    await expect(page.getByText('1/3 DOWNLOADED')).toBeVisible();
    await expect(page.getByTestId('anime-episode').locator('.history__meta')).toHaveText(['NOT DOWNLOADED', 'DOWNLOADED · 19 B', 'NOT DOWNLOADED']);
});

test('downloads a whole season, one episode at a time', { tag: '@windows' }, async () => {
    test.slow();
    const { page, animeDir } = session;
    await openAnimeTab(page);
    await openFirstResult(page);
    await downloadFromLibrary(page, [1, 2, 3]);

    await waitForDownloaded(page);
    await expect.poll(() => {
        return ['1', '2', '3'].every((number) => {
            return existsSync(join(animeDir, 'Fake Anime', 'Season 1', `Episode ${number}`, `Fake Anime Episode ${number}.mp4`));
        });
    }, { timeout: 90000 }).toBe(true);
    ['1', '2', '3'].forEach((number) => {
        expect(existsSync(join(animeDir, 'Fake Anime', 'Season 1', `Episode ${number}`, `Fake Anime Episode ${number}.mp4`))).toBe(true);
    });
    expect(
        calls()
            .filter((line) => {
                return line.includes('-d ');
            })
            .sort()
    ).toEqual(['sub | -d -S 1 -e 1 -q best fake', 'sub | -d -S 1 -e 2 -q best fake', 'sub | -d -S 1 -e 3 -q best fake']);
});

test('asks for the subtitles in the language of the app, and in another one when chosen', { tag: '@windows' }, async () => {
    const { page, userData } = session;
    await openAnimeTab(page);
    await openFirstResult(page);
    await downloadFromLibrary(page, [1]);
    await waitForDownloaded(page);
    const labels = (): string[] => {
        return readFileSync(join(userData, 'anime', 'history', 'subtitle-labels.log'), 'utf-8').split('\n').filter((line) => {
            return line.length > 0;
        });
    };
    expect(labels().at(-1)).toBe('English');

    await openAnimeSettings(page);
    await page.getByLabel('Anime subtitles').selectOption('Spanish');
    await expect.poll(() => {
        return (JSON.parse(readFileSync(join(userData, 'settings.json'), 'utf-8')) as Record<string, unknown>).animeSubtitles;
    }).toBe('Spanish');
    await openAnimeTab(page);
    await page.getByRole('button', { name: 'LIBRARY', exact: true }).click();
    await page.getByRole('button', { name: 'REMOVE SERIES: Fake Anime' }).click();
    await answerConfirm(page, 'Remove the series "Fake Anime"?', 'REMOVE');
    await page.getByRole('button', { name: 'SEARCH', exact: true }).first().click();
    await openFirstResult(page);
    await downloadFromLibrary(page, [1]);
    await expect.poll(() => {
        return labels().at(-1);
    }).toBe('Spanish');
});

test('shows the downloads on a screen of their own, with their number on a button, and goes back', async () => {
    const { page } = session;
    await openAnimeTab(page);
    await expect(page.getByRole('button', { name: 'DOWNLOADS (0)' })).toBeVisible();
    await search(page, 'slow');
    await page.getByRole('button', { name: 'OPEN: Fake Anime', exact: true }).click();
    await downloadFromLibrary(page, [1, 2, 3]);

    await showDownloads(page);
    await expect(page.getByTestId('anime-job')).toHaveCount(3);
    await expect(page.getByLabel('Anime name')).toHaveCount(0);
    await expect(page.getByRole('navigation', { name: 'Anime' })).toHaveCount(0);
    await expect(page.getByTestId('anime-job')).toHaveCount(0, { timeout: 30000 });
    await expect(page.getByText('// NO DOWNLOADS YET.')).toBeVisible();
    await backFromDownloads(page);

    await expect(page.getByRole('button', { name: 'OPEN: Fake Anime', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'DOWNLOADS (0)' })).toBeVisible();
    await page.getByRole('button', { name: 'LIBRARY', exact: true }).click();
    await showDownloads(page);
    await backFromDownloads(page);
    await expect(page.getByTestId('anime-card')).toBeVisible();
});

test('pausing a download ends the process and keeps the episode as paused, and resuming starts it again and finishes it', { tag: '@windows' }, async () => {
    const { page, animeDir } = session;
    await openAnimeTab(page);
    await search(page, 'slow');
    await page.getByRole('button', { name: 'OPEN: Fake Anime', exact: true }).click();
    await downloadFromLibrary(page, [1]);

    await showDownloads(page);
    const job = page.getByTestId('anime-job');
    await expect(job.locator('.badge--running')).toHaveText('DOWNLOADING');
    await expect(job.getByText('25.0%')).toBeVisible();
    await expect(job.getByRole('button', { name: 'RESUME' })).toHaveCount(0);
    await job.getByRole('button', { name: 'PAUSE' }).click();

    await expect(job.locator('.badge--paused')).toHaveText('PAUSED');
    await expect(job).toHaveClass(/job--paused/);
    await expect(job.getByText('25.0%')).toBeVisible();
    await expect(job.getByRole('button', { name: 'PAUSE' })).toHaveCount(0);
    await expect(job.getByRole('button', { name: 'CANCEL' })).toBeVisible();
    await page.waitForTimeout(7000);
    const file = join(animeDir, 'Fake Anime', 'Season 1', 'Episode 1', 'Fake Anime Episode 1.mp4');
    expect(existsSync(file)).toBe(false);
    await expect(job.locator('.badge--paused')).toBeVisible();
    await backFromDownloads(page);
    await expect(page.getByRole('button', { name: 'DOWNLOADS (0)' })).toBeVisible();
    await showDownloads(page);

    await job.getByRole('button', { name: 'RESUME' }).click();
    await expect(page.locator('.toast').filter({ hasText: 'Download complete: Fake Anime · EP 1' })).toBeVisible({ timeout: 20000 });
    await expect(page.getByTestId('anime-job')).toHaveCount(0, { timeout: FINISHED_CARD_TIMEOUT });
    expect(existsSync(file)).toBe(true);
    expect(
        calls().filter((line) => {
            return line === 'sub | -d -S 1 -e 1 -q best slow';
        })
    ).toHaveLength(2);
});

test('a paused episode is in the library as paused, with a button to resume it, and survives closing the app', { tag: '@windows' }, async () => {
    const { page } = session;
    await openAnimeTab(page);
    await search(page, 'slow');
    await page.getByRole('button', { name: 'OPEN: Fake Anime', exact: true }).click();
    await downloadFromLibrary(page, [1]);
    await showDownloads(page);
    const job = page.getByTestId('anime-job');
    await expect(job.getByText('25.0%')).toBeVisible();
    await job.getByRole('button', { name: 'PAUSE' }).click();
    await expect(job.locator('.badge--paused')).toHaveText('PAUSED');
    await backFromDownloads(page);
    await page.getByRole('button', { name: 'LIBRARY', exact: true }).click();
    await page.getByRole('button', { name: 'OPEN SERIES: Fake Anime' }).click();
    await page.getByRole('button', { name: 'SHOW EPISODES: Fake Anime', exact: true }).click();
    await expect(page.getByTestId('anime-episode').locator('.history__meta').first()).toHaveText('PAUSED');
    await expect(page.getByRole('button', { name: 'RESUME: Fake Anime EP 1' })).toBeVisible();
    await session.app.close();

    session = await launch(join(workDir, 'user-data'));
    const reopened = session.page;
    await openAnimeTab(reopened);
    await reopened.getByRole('button', { name: 'LIBRARY', exact: true }).click();
    await reopened.getByRole('button', { name: 'OPEN SERIES: Fake Anime' }).click();
    await reopened.getByRole('button', { name: 'SHOW EPISODES: Fake Anime', exact: true }).click();
    await expect(reopened.getByTestId('anime-episode').locator('.history__meta').first()).toHaveText('PAUSED');

    await reopened.getByRole('button', { name: 'RESUME: Fake Anime EP 1' }).click();
    await expect(reopened.locator('.toast').filter({ hasText: 'Download complete: Fake Anime · EP 1' })).toBeVisible({ timeout: 20000 });
    await showDownloads(reopened);
    await expect(reopened.getByTestId('anime-job')).toHaveCount(0, { timeout: FINISHED_CARD_TIMEOUT });
    await backFromDownloads(reopened);
    const openSeries = reopened.getByRole('button', { name: 'OPEN SERIES: Fake Anime' });
    if (await openSeries.isVisible()) {
        await openSeries.click();
    }
    const showEpisodes = reopened.getByRole('button', { name: 'SHOW EPISODES: Fake Anime', exact: true });
    if (await showEpisodes.isVisible()) {
        await showEpisodes.click();
    }
    await expect(reopened.getByTestId('anime-episode').locator('.history__meta').first()).toContainText('DOWNLOADED');
});

test('cancelling a download ends the process: the file is never finished', { tag: '@windows' }, async () => {
    const { page, animeDir } = session;
    await openAnimeTab(page);
    await search(page, 'slow');
    await page.getByRole('button', { name: 'OPEN: Fake Anime', exact: true }).click();
    await downloadFromLibrary(page, [1]);

    await showDownloads(page);
    const job = page.getByTestId('anime-job');
    await expect(job.locator('.badge--running')).toHaveText('DOWNLOADING');
    await expect(job.getByText('25.0%')).toBeVisible();
    await job.getByRole('button', { name: 'CANCEL' }).click();
    await answerConfirm(page, 'Cancel this download?', 'CANCEL');
    await expect(job.locator('.badge--cancelled')).toHaveText('CANCELLED');

    await page.waitForTimeout(7000);
    expect(existsSync(join(animeDir, 'Fake Anime', 'Season 1', 'Episode 1', 'Fake Anime Episode 1.mp4'))).toBe(false);
    expect(existsSync(join(animeDir, 'Fake Anime', 'Season 1', 'Episode 1'))).toBe(false);
    await expect(job.locator('.badge--cancelled')).toBeVisible();
    await backFromDownloads(page);
    await page.getByRole('button', { name: 'LIBRARY', exact: true }).click();
    await page.getByRole('button', { name: 'OPEN SERIES: Fake Anime' }).click();
    await page.getByRole('button', { name: 'SHOW EPISODES: Fake Anime', exact: true }).click();
    await expect(page.getByTestId('anime-episode').locator('.history__meta').first()).toHaveText('CANCELLED');
});

test('shows a bar for the picture and one for the audio of an episode whose audio comes apart, the picture filling first and the audio after it', async () => {
    const { page } = session;
    await openAnimeTab(page);
    await search(page, 'split');
    await page.getByRole('button', { name: 'OPEN: Fake Anime', exact: true }).click();
    await downloadFromLibrary(page, [1]);
    await showDownloads(page);
    const job = page.getByTestId('anime-job');
    const video = job.getByRole('progressbar', { name: 'Download progress: VIDEO' });
    const audio = job.getByRole('progressbar', { name: 'Download progress: AUDIO' });

    await expect(video).toHaveAttribute('aria-valuenow', '40');
    await expect(audio).toHaveAttribute('aria-valuenow', '0');
    await expect(job.getByRole('progressbar', { name: 'Download progress of Fake Anime, episode 1' })).toHaveCount(0);
    await expect(job.getByTestId('job-part')).toHaveText(['VIDEO40.0%', 'AUDIO0.0%']);
    const banner = page.getByTestId('download-hero');
    await expect(banner.locator('.job-part__name')).toHaveCount(2);
    expect(await banner.locator('.job-part__name').evaluateAll((names) => {
        return names.map((name) => {
            return name.getAttribute('data-text');
        });
    })).toEqual(['VIDEO', 'AUDIO']);
    await expect(banner.locator('.download-hero__percent')).toHaveCount(0);

    await expect(audio).toHaveAttribute('aria-valuenow', '30');
    await expect(video).toHaveAttribute('aria-valuenow', '100');
    await expect(job.getByTestId('job-part')).toHaveText(['VIDEO100.0%', 'AUDIO30.0%']);
    await expect(job.locator('.progress__bar')).toHaveCount(2);
    const widths = await job.locator('.job-part .progress__bar').evaluateAll((bars) => {
        return bars.map((bar) => {
            return (bar as HTMLElement).style.width;
        });
    });
    expect(widths).toEqual(['100%', '30%']);

    await backFromDownloads(page);
    await waitForDownloaded(page);
});

test('goes at once from the bars of the picture and the audio to one bar once both are downloaded, shows the joining as a step, and keeps the episode green for five seconds before it leaves', async () => {
    const { page } = session;
    await openAnimeTab(page);
    await search(page, 'split');
    await page.getByRole('button', { name: 'OPEN: Fake Anime', exact: true }).click();
    await downloadFromLibrary(page, [1]);
    await showDownloads(page);
    await page.evaluate(() => {
        const seen: string[] = [];
        (window as unknown as { zipStates: string[] }).zipStates = seen;
        new MutationObserver(() => {
            const job = document.querySelector('[data-testid="anime-job"]');
            const state = job === null ? null : job.querySelector('.zipper') === null ? 'one bar' : 'parts';
            if (state !== null && seen.at(-1) !== state) {
                seen.push(state);
            }
        }).observe(document.body, { subtree: true, childList: true });
    });
    const job = page.getByTestId('anime-job');
    await expect(job.getByRole('progressbar', { name: 'Download progress: AUDIO' })).toHaveAttribute('aria-valuenow', '30');

    await expect(job.getByText('Joining video and audio')).toBeVisible();
    const steps = job.getByRole('list', { name: 'Steps of the download' });
    await expect(steps.getByRole('listitem')).toHaveText(['Download', 'Join']);
    expect(await steps.getByRole('listitem').evaluateAll((items) => {
        return items.map((item) => {
            return item.getAttribute('data-state');
        });
    })).toEqual(['done', 'now']);
    await expect(job.getByRole('progressbar', { name: 'Processing the downloaded file' })).toBeVisible();
    await expect(job.locator('.zipper')).toHaveCount(0);
    const zipStates = await page.evaluate(() => {
        return (window as unknown as { zipStates: string[] }).zipStates;
    });
    expect(zipStates.slice(zipStates.indexOf('parts'))).toEqual(['parts', 'one bar']);
    const banner = page.getByTestId('download-hero');
    await expect(banner.locator('.download-hero__body > .download-hero__bar')).toHaveClass('download-hero__bar progress progress--processing');

    await expect(job).toHaveClass(/job--done/);
    const doneAt = Date.now();
    await expect(job.locator('.badge')).toHaveText('DOWNLOADED');
    await expect(job.getByRole('progressbar', { name: 'Download progress of Fake Anime, episode 1' })).toHaveAttribute('aria-valuenow', '100');
    expect(await steps.getByRole('listitem').evaluateAll((items) => {
        return items.map((item) => {
            return item.getAttribute('data-state');
        });
    })).toEqual(['done', 'done']);
    await expect(banner).toHaveClass('download-hero download-hero--done');
    await expect(banner.locator('.hero__eyebrow')).toHaveText('DOWNLOAD COMPLETE');
    await expect(page.locator('.toast--info .toast__message', { hasText: 'Download complete: Fake Anime · EP 1' })).toBeVisible();
    await expect(job).toHaveCount(0, { timeout: FINISHED_CARD_TIMEOUT });
    expect(Date.now() - doneAt).toBeGreaterThan(4000);
    await expect(banner).toHaveCount(0);
});

test('closing the app cancels a download that is running and deletes the folder of its episode, with the unfinished file', { tag: '@windows' }, async () => {
    const { page, animeDir } = session;
    await openAnimeTab(page);
    await search(page, 'slow');
    await page.getByRole('button', { name: 'OPEN: Fake Anime', exact: true }).click();
    await downloadFromLibrary(page, [1]);
    await showDownloads(page);
    await expect(page.getByTestId('anime-job').getByText('25.0%')).toBeVisible();
    const episodeFolder = join(animeDir, 'Fake Anime', 'Season 1', 'Episode 1');
    expect(existsSync(join(episodeFolder, 'Fake Anime Episode 1.mp4.part'))).toBe(true);

    await session.app.close();

    expect(existsSync(episodeFolder)).toBe(false);
    expect(existsSync(join(animeDir, 'Fake Anime', 'Season 1'))).toBe(true);

    session = await launch(join(workDir, 'user-data'));
    await openAnimeTab(session.page);
    await session.page.getByRole('button', { name: 'LIBRARY', exact: true }).click();
    await session.page.getByRole('button', { name: 'OPEN SERIES: Fake Anime' }).click();
    await session.page.getByRole('button', { name: 'SHOW EPISODES: Fake Anime', exact: true }).click();
    await expect(session.page.getByTestId('anime-episode').locator('.history__meta').first()).toHaveText('CANCELLED');
});

test('closing the app with a paused episode keeps it as paused, with its unfinished file', { tag: '@windows' }, async () => {
    const { page, animeDir } = session;
    await openAnimeTab(page);
    await search(page, 'slow');
    await page.getByRole('button', { name: 'OPEN: Fake Anime', exact: true }).click();
    await downloadFromLibrary(page, [1]);
    await showDownloads(page);
    const job = page.getByTestId('anime-job');
    await expect(job.getByText('25.0%')).toBeVisible();
    await job.getByRole('button', { name: 'PAUSE' }).click();
    await expect(job.locator('.badge--paused')).toHaveText('PAUSED');

    await session.app.close();

    expect(existsSync(join(animeDir, 'Fake Anime', 'Season 1', 'Episode 1', 'Fake Anime Episode 1.mp4.part'))).toBe(true);
    session = await launch(join(workDir, 'user-data'));
    await openAnimeTab(session.page);
    await session.page.getByRole('button', { name: 'LIBRARY', exact: true }).click();
    await session.page.getByRole('button', { name: 'OPEN SERIES: Fake Anime' }).click();
    await session.page.getByRole('button', { name: 'SHOW EPISODES: Fake Anime', exact: true }).click();
    await expect(session.page.getByTestId('anime-episode').locator('.history__meta').first()).toHaveText('PAUSED');
});

test('an episode paused when the app was closed is in the downloads again, and cancelling it from the library deletes its unfinished file', { tag: '@windows' }, async () => {
    const { page, animeDir } = session;
    await openAnimeTab(page);
    await search(page, 'slow');
    await page.getByRole('button', { name: 'OPEN: Fake Anime', exact: true }).click();
    await downloadFromLibrary(page, [1]);
    await showDownloads(page);
    const job = page.getByTestId('anime-job');
    await expect(job.getByText('25.0%')).toBeVisible();
    await job.getByRole('button', { name: 'PAUSE' }).click();
    await expect(job.locator('.badge--paused')).toHaveText('PAUSED');
    await session.app.close();
    const episodeFolder = join(animeDir, 'Fake Anime', 'Season 1', 'Episode 1');
    expect(existsSync(join(episodeFolder, 'Fake Anime Episode 1.mp4.part'))).toBe(true);

    session = await launch(join(workDir, 'user-data'));
    const reopened = session.page;
    await openAnimeTab(reopened);
    await showDownloads(reopened);
    const restored = reopened.getByTestId('anime-job');
    await expect(restored.locator('.badge--paused')).toHaveText('PAUSED');
    await expect(restored.getByRole('button', { name: 'RESUME' })).toBeVisible();
    await expect(restored.getByRole('button', { name: 'CANCEL' })).toBeVisible();
    await backFromDownloads(reopened);

    await reopened.getByRole('button', { name: 'LIBRARY', exact: true }).click();
    await reopened.getByRole('button', { name: 'OPEN SERIES: Fake Anime' }).click();
    await reopened.getByRole('button', { name: 'SHOW EPISODES: Fake Anime', exact: true }).click();
    await reopened.getByRole('button', { name: 'CANCEL: Fake Anime EP 1' }).click();
    await answerConfirm(reopened, 'Cancel this download?', 'CANCEL');
    await expect(reopened.getByTestId('anime-episode').locator('.history__meta').first()).toHaveText('CANCELLED');
    await expect(reopened.getByRole('button', { name: 'CANCEL: Fake Anime EP 1' })).toHaveCount(0);
    expect(existsSync(episodeFolder)).toBe(false);
});

test('shows why a download failed and retries it', async () => {
    const { page } = session;
    await openAnimeTab(page);
    await search(page, 'fail');
    await page.getByRole('button', { name: 'OPEN: Fake Anime', exact: true }).click();
    await downloadFromLibrary(page, [1]);

    await showDownloads(page);
    const job = page.getByTestId('anime-job');
    await expect(job.locator('.badge--error')).toHaveText('FAILED');
    const reason = job.getByRole('alert');
    await expect(reason).toHaveText('No video source was found for this episode.');
    await expect(reason).not.toHaveAttribute('title');
    await reason.getByRole('button', { name: 'No video source was found for this episode.' }).click();
    const details = page.getByRole('dialog', { name: 'ERROR DETAILS' });
    await expect(details.getByTestId('error-message')).toHaveText('No sources found for sub!');
    await expect(details.locator('.error-details__row').filter({ hasText: /^Code/ }).locator('dd')).toHaveText('NO_SOURCES');
    await details.getByRole('button', { name: 'CLOSE' }).click();
    await expect(details).toHaveCount(0);

    await job.getByRole('button', { name: 'RETRY' }).click();
    await expect(job.locator('.badge--error')).toHaveText('FAILED');
    expect(
        calls().filter((line) => {
            return line.includes('-d ');
        })
    ).toHaveLength(2);
});


test('tries an episode again by itself when the connection drops, and finishes it with no failure on the screen', async () => {
    test.slow();
    const { page, animeDir } = session;
    await openAnimeTab(page);
    await search(page, 'flaky');
    await page.getByRole('button', { name: 'OPEN: Fake Anime', exact: true }).click();
    await downloadFromLibrary(page, [1]);

    await showDownloads(page);
    await expect(page.locator('.toast').filter({ hasText: 'Download complete: Fake Anime · EP 1' })).toBeVisible({ timeout: 30000 });
    await expect(page.getByTestId('anime-job')).toHaveCount(0, { timeout: FINISHED_CARD_TIMEOUT });
    await expect(page.getByText('FAILED')).toHaveCount(0);
    expect(existsSync(join(animeDir, 'Fake Anime', 'Season 1', 'Episode 1', 'Fake Anime Episode 1.mp4'))).toBe(true);
    expect(
        calls().filter((line) => {
            return line === 'sub | -d -S 1 -e 1 -q best flaky';
        })
    ).toHaveLength(2);
});

test('tries again every failed download with RETRY FAILED', async () => {
    const { page } = session;
    await openAnimeTab(page);
    await search(page, 'fail');
    await page.getByRole('button', { name: 'OPEN: Fake Anime', exact: true }).click();
    await downloadFromLibrary(page, [1]);

    await showDownloads(page);
    const job = page.getByTestId('anime-job');
    await expect(job.locator('.badge--error')).toHaveText('FAILED');
    const downloadCalls = (): number => {
        return calls().filter((line) => {
            return line.includes('-d ');
        }).length;
    };
    expect(downloadCalls()).toBe(1);

    await page.getByRole('button', { name: 'RETRY FAILED (1)' }).click();

    await expect.poll(downloadCalls).toBe(2);
    await expect(job.locator('.badge--error')).toHaveText('FAILED');
    await expect(page.getByRole('button', { name: 'RETRY FAILED (1)' })).toBeVisible();
});

test('pauses everything at once with PAUSE ALL and goes on with everything with RESUME ALL', async () => {
    test.slow();
    const { page, animeDir } = session;
    await openAnimeTab(page);
    await search(page, 'slow');
    await page.getByRole('button', { name: 'OPEN: Fake Anime', exact: true }).click();
    await downloadFromLibrary(page, [1, 2, 3]);

    await showDownloads(page);
    const jobs = page.getByTestId('anime-job');
    await expect(jobs.locator('.badge--running')).toHaveCount(3);
    await expect(page.getByRole('button', { name: 'RESUME ALL' })).toHaveCount(0);
    await page.getByRole('button', { name: 'PAUSE ALL' }).click();

    await expect(jobs.locator('.badge--paused')).toHaveCount(3);
    await expect(page.getByRole('button', { name: 'PAUSE ALL' })).toHaveCount(0);
    expect(existsSync(join(animeDir, 'Fake Anime', 'Season 1', 'Episode 1', 'Fake Anime Episode 1.mp4'))).toBe(false);
    await page.getByRole('button', { name: 'RESUME ALL' }).click();
    await expect(page.locator('.toast').filter({ hasText: 'Download complete: ' }).first()).toBeVisible({ timeout: 30000 });
    await expect(jobs).toHaveCount(0, { timeout: 30000 });
    for (const episode of [1, 2, 3]) {
        expect(existsSync(join(animeDir, 'Fake Anime', 'Season 1', `Episode ${String(episode)}`, `Fake Anime Episode ${String(episode)}.mp4`))).toBe(true);
    }
});

test('pauses and resumes the downloads of an anime picked in the window of MANAGE, without holding the queue', async () => {
    test.slow();
    const { page, animeDir } = session;
    await openAnimeTab(page);
    await search(page, 'slow');
    await page.getByRole('button', { name: 'OPEN: Fake Anime', exact: true }).click();
    await downloadFromLibrary(page, [1, 2, 3]);

    await showDownloads(page);
    const jobs = page.getByTestId('anime-job');
    await expect(jobs.locator('.badge--running')).toHaveCount(3);
    await page.getByRole('button', { name: 'MANAGE' }).click();
    const manage = page.getByRole('dialog', { name: 'Manage downloads' });
    await expect(manage.getByRole('listitem')).toHaveText(['Fake Anime · 3 downloading · 0 waiting · 0 paused']);
    await expect(manage.getByRole('button', { name: 'PAUSE SELECTED' })).toBeDisabled();
    await manage.getByRole('checkbox', { name: 'Fake Anime' }).check();
    await expect(manage.getByRole('button', { name: 'RESUME SELECTED' })).toBeDisabled();
    await manage.getByRole('button', { name: 'PAUSE SELECTED' }).click();

    await expect(manage.getByRole('listitem')).toHaveText(['Fake Anime · 0 downloading · 0 waiting · 3 paused']);
    await manage.getByRole('button', { name: 'CLOSE' }).click();
    await expect(manage).toHaveCount(0);
    await expect(jobs.locator('.badge--paused')).toHaveCount(3);
    await expect(page.getByText(/The downloads are paused/)).toHaveCount(0);
    expect(existsSync(join(animeDir, 'Fake Anime', 'Season 1', 'Episode 1', 'Fake Anime Episode 1.mp4'))).toBe(false);

    await page.getByRole('button', { name: 'MANAGE' }).click();
    await manage.getByRole('checkbox', { name: 'Select all' }).check();
    await expect(manage.getByRole('button', { name: 'PAUSE SELECTED' })).toBeDisabled();
    await manage.getByRole('button', { name: 'RESUME SELECTED' }).click();
    await manage.getByRole('button', { name: 'CLOSE' }).click();
    await expect(page.locator('.toast').filter({ hasText: 'Download complete: ' }).first()).toBeVisible({ timeout: 30000 });
    await expect(jobs).toHaveCount(0, { timeout: 30000 });
    for (const episode of [1, 2, 3]) {
        expect(existsSync(join(animeDir, 'Fake Anime', 'Season 1', `Episode ${String(episode)}`, `Fake Anime Episode ${String(episode)}.mp4`))).toBe(true);
    }
});

test('cancels the downloads of the anime picked in the window of MANAGE after asking, deleting what they downloaded', async () => {
    const { page, animeDir } = session;
    await openAnimeTab(page);
    await search(page, 'slow');
    await page.getByRole('button', { name: 'OPEN: Fake Anime', exact: true }).click();
    await downloadFromLibrary(page, [1, 2, 3]);

    await showDownloads(page);
    const jobs = page.getByTestId('anime-job');
    await expect(jobs.locator('.badge--running')).toHaveCount(3);
    await page.getByRole('button', { name: 'MANAGE' }).click();
    const manage = page.getByRole('dialog', { name: 'Manage downloads' });
    await expect(manage.getByRole('button', { name: 'CANCEL SELECTED' })).toBeDisabled();
    await manage.getByRole('checkbox', { name: 'Select all' }).check();
    await manage.getByRole('button', { name: 'CANCEL SELECTED' }).click();
    await answerConfirm(page, 'Cancel the downloads of the selected anime?', 'BACK');
    await expect(jobs.locator('.badge--running')).toHaveCount(3);

    await manage.getByRole('button', { name: 'CANCEL SELECTED' }).click();
    await expect(page.getByRole('dialog', { name: 'Cancel the downloads of the selected anime?' }).getByText('Every episode of them that is downloading, waiting or paused stops, and what it downloaded so far is deleted. You can start them again later.')).toBeVisible();
    await answerConfirm(page, 'Cancel the downloads of the selected anime?', 'CANCEL SELECTED');

    await expect(manage.getByText('No downloads to manage.')).toBeVisible();
    await manage.getByRole('button', { name: 'CLOSE' }).click();
    await expect(jobs.locator('.badge--cancelled')).toHaveCount(3);
    await expect(page.getByRole('button', { name: 'MANAGE' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'RETRY FAILED (3)' })).toBeVisible();
    await page.waitForTimeout(7000);
    for (const episode of [1, 2, 3]) {
        expect(existsSync(join(animeDir, 'Fake Anime', 'Season 1', `Episode ${String(episode)}`))).toBe(false);
    }
});

test('keeps the library after the app is restarted', { tag: '@windows' }, async () => {
    const { page, userData } = session;
    await openAnimeTab(page);
    await openFirstResult(page);
    await downloadFromLibrary(page, [1]);
    await waitForDownloaded(page);
    await session.app.close();

    session = await launch(userData);
    await openAnimeTab(session.page);
    await session.page.getByRole('button', { name: 'LIBRARY', exact: true }).click();
    await expect(session.page.getByTestId('anime-card').getByText('1 SEASON')).toBeVisible();
    await session.page.getByRole('button', { name: 'OPEN SERIES: Fake Anime' }).click();
    await expect(session.page.getByText('1/3 DOWNLOADED')).toBeVisible();
    await session.page.getByRole('button', { name: 'BACK TO LIBRARY', exact: true }).click();
    await showDownloads(session.page);
    await expect(session.page.getByTestId('anime-job')).toHaveCount(0, { timeout: FINISHED_CARD_TIMEOUT });
    await expect(session.page.getByText('// NO DOWNLOADS YET.')).toBeVisible();
});

test.describe('player', () => {
    async function downloadEpisode(page: Page): Promise<void> {
        await openAnimeTab(page);
        await openFirstResult(page);
        await downloadFromLibrary(page, [1]);
        await waitForDownloaded(page);
    }

    interface MediaAnswer {
        status: number;
        headers: Record<string, string>;
        body: string;
    }

    async function request(url: string, range?: string): Promise<MediaAnswer> {
        return session.app.evaluate(
            async ({ net }, [target, header]) => {
                const response = await net.fetch(target as string, header ? { headers: { Range: header } } : undefined);
                const headers: Record<string, string> = {};
                response.headers.forEach((value, key) => {
                    headers[key] = value;
                });
                return { status: response.status, headers, body: await response.text() };
            },
            [url, range ?? ''] as const
        );
    }

    test('serves the whole file, the part that is asked for and the subtitles', { tag: '@windows' }, async () => {
        const { page } = session;
        await downloadEpisode(page);

        const whole = await request('pullwave-media://episode/1');
        expect(whole.status).toBe(200);
        expect(whole.headers).toMatchObject({ 'content-type': 'video/mp4', 'content-length': '19', 'accept-ranges': 'bytes' });
        expect(whole.body).toBe('FAKEVIDEO0123456789');

        const part = await request('pullwave-media://episode/1', 'bytes=9-13');
        expect(part.status).toBe(206);
        expect(part.headers).toMatchObject({ 'content-type': 'video/mp4', 'content-length': '5', 'content-range': 'bytes 9-13/19', 'accept-ranges': 'bytes' });
        expect(part.body).toBe('01234');

        const subtitles = await request('pullwave-media://subtitle/1');
        expect(subtitles.status).toBe(200);
        expect(subtitles.headers['content-type']).toBe('text/vtt; charset=utf-8');
        expect(subtitles.body).toBe('WEBVTT\n');
    });

    test('refuses a range past the end and what is not in the library', { tag: '@windows' }, async () => {
        const { page } = session;
        await downloadEpisode(page);

        const past = await request('pullwave-media://episode/1', 'bytes=500-600');
        expect(past.status).toBe(416);
        expect(past.headers['content-range']).toBe('bytes */19');

        const unknown = await request('pullwave-media://episode/99');
        expect(unknown.status).toBe(404);
        expect(unknown.body).toBe('');
        expect((await request('pullwave-media://episode/abc')).status).toBe(404);
    });

    test('opens the video of a downloaded episode in a dialog and closes it', { tag: '@windows' }, async () => {
        const { page } = session;
        await downloadEpisode(page);
        await page.getByRole('button', { name: 'LIBRARY', exact: true }).click();
        await page.getByRole('button', { name: 'OPEN SERIES: Fake Anime' }).click();
        await page.getByRole('button', { name: 'SHOW EPISODES: Fake Anime', exact: true }).click();
        await page.getByRole('button', { name: 'PLAY: Fake Anime EP 1' }).click();

        const dialog = page.getByRole('dialog', { name: 'Fake Anime · EP 1' });
        await expect(dialog).toBeVisible();
        await expect(dialog.locator('video')).toHaveAttribute('src', /^pullwave-media:\/\/episode\/1\?v=\d+$/);
        await expect(dialog.locator('video')).not.toHaveAttribute('controls');
        await expect(dialog.locator('.player__controls')).toBeVisible();
        await expect(dialog.getByRole('button', { name: 'Play' })).toBeVisible();
        await expect(dialog.getByRole('slider', { name: 'Seek' })).toBeVisible();
        await expect(dialog.getByRole('slider', { name: 'Volume' })).toBeVisible();
        await expect(dialog.getByRole('button', { name: 'Fullscreen' })).toBeVisible();
        await expect(dialog.getByRole('alert')).toHaveText('This video could not be played. Its format may not be supported by the app.');

        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
    });
});

async function downloadFirstEpisode(page: Page): Promise<void> {
    await openAnimeTab(page);
    await openFirstResult(page);
    await downloadFromLibrary(page, [1]);
    await waitForDownloaded(page);
}

test('the season starts the first episode, then continues the one left and goes on to the next once it is watched', async () => {
    const { page } = session;
    await openAnimeTab(page);
    await openFirstResult(page);
    await downloadFromLibrary(page, [1, 2]);
    await waitForDownloaded(page);

    await page.getByRole('button', { name: 'LIBRARY', exact: true }).click();
    await page.getByRole('button', { name: 'OPEN SERIES: Fake Anime' }).click();
    await page.getByRole('button', { name: 'SHOW EPISODES: Fake Anime', exact: true }).click();
    const season = page.getByTestId('season-view');
    await expect(season.getByRole('button', { name: 'CONTINUE WATCHING', exact: true })).toHaveCount(0);

    await season.getByRole('button', { name: 'START WATCHING', exact: true }).click();
    const first = page.getByRole('dialog', { name: 'Fake Anime · EP 1' });
    await expect(first).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(first).toBeHidden();

    await expect(season.getByRole('button', { name: 'START WATCHING', exact: true })).toHaveCount(0);
    await season.getByRole('button', { name: 'CONTINUE WATCHING', exact: true }).click();
    await expect(first).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(first).toBeHidden();

    await season.getByRole('button', { name: 'MARK AS WATCHED: Fake Anime EP 1', exact: true }).click();
    await season.getByRole('button', { name: 'CONTINUE WATCHING', exact: true }).click();
    const second = page.getByRole('dialog', { name: 'Fake Anime · EP 2' });
    await expect(second).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(second).toBeHidden();
});

test('an episode cannot be removed: it has no remove button, only the anime and the series can', async () => {
    const { page, animeDir } = session;
    await downloadFirstEpisode(page);
    const video = join(animeDir, 'Fake Anime', 'Season 1', 'Episode 1', 'Fake Anime Episode 1.mp4');
    expect(existsSync(video)).toBe(true);

    await page.getByRole('button', { name: 'LIBRARY', exact: true }).click();
    await page.getByRole('button', { name: 'OPEN SERIES: Fake Anime' }).click();
    await page.getByRole('button', { name: 'SHOW EPISODES: Fake Anime', exact: true }).click();
    await expect(page.getByTestId('anime-episode')).toHaveCount(3);
    await expect(page.getByRole('button', { name: /^REMOVE: / })).toHaveCount(0);
    await expect(page.getByTestId('anime-episode').getByRole('button', { name: /^REMOVE/ })).toHaveCount(0);
    expect(existsSync(video)).toBe(true);
});

test('removes a series with its files and its folder', { tag: '@windows' }, async () => {
    const { page, animeDir } = session;
    await downloadFirstEpisode(page);
    writeFileSync(join(animeDir, 'Fake Anime', 'leftover.part'), 'x');
    expect(existsSync(join(animeDir, 'Fake Anime'))).toBe(true);

    await page.getByRole('button', { name: 'LIBRARY', exact: true }).click();
    await page.getByRole('button', { name: 'OPEN SERIES: Fake Anime' }).click();
    await page.getByRole('button', { name: 'Series options: Fake Anime' }).click();
    await page.getByRole('button', { name: 'REMOVE SERIES: Fake Anime' }).click();
    await answerConfirm(page, 'Remove the series "Fake Anime"?', 'REMOVE');

    await expect(page.getByText('// THE LIBRARY IS EMPTY. SEARCH AN ANIME AND ADD IT TO THE LIBRARY.')).toBeVisible();
    await expect.poll(() => {
        return existsSync(join(animeDir, 'Fake Anime'));
    }).toBe(false);
    expect(existsSync(animeDir)).toBe(true);
});

test.describe('library and folder in sync', () => {
    async function openLibrary(page: Page): Promise<void> {
        await openAnimeTab(page);
        await page.getByRole('button', { name: 'LIBRARY', exact: true }).click();
    }

    test('rebuilds the library from the folder when the library was lost, with the metadata next to the video', { tag: '@windows' }, async () => {
        const { page, userData, animeDir } = session;
        await downloadFirstEpisode(page);
        const metadata = join(animeDir, 'Fake Anime', 'Season 1', 'Episode 1', 'pullwave.json');
        expect(JSON.parse(readFileSync(metadata, 'utf-8'))).toEqual({
            version: 1,
            title: 'Fake Anime',
            query: 'fake',
            searchIndex: 1,
            audio: 'sub',
            number: '1',
            positionSeconds: 0,
            durationSeconds: 0,
            watched: false,
            series: 'Fake Anime',
            season: 1
        });
        await session.app.close();
        ['anime.db', 'anime.db-wal', 'anime.db-shm'].forEach((file) => {
            rmSync(join(userData, 'anime', file), { force: true });
        });

        session = await launch(userData);
        await openLibrary(session.page);
        await expect(session.page.getByText('// THE LIBRARY IS EMPTY. SEARCH AN ANIME AND ADD IT TO THE LIBRARY.')).toBeVisible();
        await session.page.getByRole('button', { name: 'IMPORT LIBRARY' }).click();

        await expect(session.page.locator('.toast__message', { hasText: 'IMPORT DONE' })).toHaveText('IMPORT DONE: 1 ADDED · 0 POINTED TO A NEW PLACE · 0 ALREADY IN THE LIBRARY · 0 NOT RECOGNIZED');
        const card = session.page.getByTestId('anime-card');
        await expect(card.getByRole('heading')).toHaveText('Fake Anime');
        await expect(card.getByText('1 SEASON')).toBeVisible();
        await card.getByRole('button', { name: 'OPEN SERIES: Fake Anime' }).click();
        await expect(session.page.getByText('1/1 DOWNLOADED')).toBeVisible();
        await session.page.getByRole('button', { name: 'BACK TO LIBRARY', exact: true }).click();

        await session.page.getByRole('button', { name: 'IMPORT LIBRARY' }).click();
        await expect(session.page.locator('.toast__message', { hasText: 'IMPORT DONE' })).toHaveText('IMPORT DONE: 0 ADDED · 0 POINTED TO A NEW PLACE · 1 ALREADY IN THE LIBRARY · 0 NOT RECOGNIZED');
        await expect(session.page.getByTestId('anime-card')).toHaveCount(1);
    });

    test('marks an episode whose file is gone, and the import fixes it when the folder was renamed', { tag: '@windows' }, async () => {
        const { page, animeDir } = session;
        await downloadFirstEpisode(page);
        await openLibrary(page);
        await page.getByRole('button', { name: 'OPEN SERIES: Fake Anime' }).click();
        await page.getByRole('button', { name: 'SHOW EPISODES: Fake Anime', exact: true }).click();
        await expect(page.getByRole('img', { name: 'FILE NOT FOUND' })).toHaveCount(0);

        renameSync(join(animeDir, 'Fake Anime'), join(animeDir, 'My Renamed Folder'));
        await page.locator('.tab', { hasText: 'SEARCH' }).click();
        await page.getByRole('button', { name: 'LIBRARY', exact: true }).click();
        await page.getByRole('button', { name: 'OPEN SERIES: Fake Anime' }).click();
        await page.getByRole('button', { name: 'SHOW EPISODES: Fake Anime', exact: true }).click();
        await expect(page.getByRole('img', { name: 'FILE NOT FOUND' })).toHaveCount(1);
        await expect(page.getByRole('button', { name: 'PLAY: Fake Anime EP 1' })).toHaveCount(0);
        await expect(page.getByTestId('anime-episode').first()).not.toHaveClass(/row--link/);

        await page.getByRole('button', { name: 'BACK', exact: true }).click();
        await page.getByRole('button', { name: 'BACK TO LIBRARY', exact: true }).click();
        await page.getByRole('button', { name: 'IMPORT LIBRARY' }).click();
        await expect(page.locator('.toast__message', { hasText: 'IMPORT DONE' })).toHaveText('IMPORT DONE: 0 ADDED · 1 POINTED TO A NEW PLACE · 0 ALREADY IN THE LIBRARY · 0 NOT RECOGNIZED');
        await expect(page.getByTestId('anime-card')).toHaveCount(1);
        await page.getByRole('button', { name: 'OPEN SERIES: Fake Anime' }).click();
        await page.getByRole('button', { name: 'SHOW EPISODES: Fake Anime', exact: true }).click();
        await expect(page.getByRole('img', { name: 'FILE NOT FOUND' })).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'PLAY: Fake Anime EP 1' })).toBeEnabled();
        await expect(page.getByTestId('anime-episode').first()).toHaveClass(/row--link/);
    });

    test('shows the mark and does not offer the player for an episode whose file was removed from the disk', async () => {
        const { page, animeDir } = session;
        await downloadFirstEpisode(page);
        rmSync(join(animeDir, 'Fake Anime', 'Season 1', 'Episode 1', 'Fake Anime Episode 1.mp4'));

        await openLibrary(page);
        await page.getByRole('button', { name: 'OPEN SERIES: Fake Anime' }).click();
        await page.getByRole('button', { name: 'SHOW EPISODES: Fake Anime', exact: true }).click();
        const row = page.getByTestId('anime-episode');
        await expect(row.getByRole('img', { name: 'FILE NOT FOUND' })).toHaveAttribute(
            'title',
            'The file of this episode is not on the disk. Use DOWNLOAD AGAIN to get it back, or IMPORT LIBRARY if you moved it.'
        );
        await expect(row.getByRole('button', { name: 'DOWNLOAD AGAIN: Fake Anime EP 1' })).toBeEnabled();
        await expect(row.getByRole('button', { name: 'PLAY: Fake Anime EP 1' })).toHaveCount(0);
        await row.locator('.history__meta').first().click({ force: true });
        await expect(page.getByRole('dialog')).toHaveCount(0);
    });

    for (const removed of ['the video', 'the whole folder of the episode']) {
        test(`downloads an episode again with DOWNLOAD AGAIN when ${removed} was removed from the disk`, { tag: removed === 'the whole folder of the episode' ? ['@windows'] : [] }, async () => {
            const { page, animeDir } = session;
            await downloadFirstEpisode(page);
            const folder = join(animeDir, 'Fake Anime', 'Season 1', 'Episode 1');
            const video = join(folder, 'Fake Anime Episode 1.mp4');
            rmSync(removed === 'the video' ? video : folder, { recursive: true });
            expect(existsSync(video)).toBe(false);

            await openLibrary(page);
            await page.getByRole('button', { name: 'OPEN SERIES: Fake Anime' }).click();
            await page.getByRole('button', { name: 'SHOW EPISODES: Fake Anime', exact: true }).click();
            const row = page.getByTestId('anime-episode').first();
            await expect(row.getByRole('img', { name: 'FILE NOT FOUND' })).toHaveCount(1);
            await expect(row.getByRole('button', { name: 'RETRY: Fake Anime EP 1' })).toHaveCount(0);

            await row.getByRole('button', { name: 'DOWNLOAD AGAIN: Fake Anime EP 1' }).click();
            await waitForDownloaded(page);

            expect(existsSync(video)).toBe(true);
            await expect(row.getByRole('img', { name: 'FILE NOT FOUND' })).toHaveCount(0);
            await expect(row.getByRole('button', { name: 'DOWNLOAD AGAIN: Fake Anime EP 1' })).toHaveCount(0);
            await expect(row.getByRole('button', { name: 'PLAY: Fake Anime EP 1' })).toBeEnabled();
            await expect(row).toHaveClass(/row--link/);
            await expect(row).not.toHaveClass(/history__item--error/);
        });
    }

    test('downloads a new episode into the folder the anime was renamed to, once the library knows about it', { tag: '@windows' }, async () => {
        const { page, animeDir } = session;
        await downloadFirstEpisode(page);
        renameSync(join(animeDir, 'Fake Anime'), join(animeDir, 'My Renamed Folder'));
        await openLibrary(page);
        await page.getByRole('button', { name: 'IMPORT LIBRARY' }).click();
        await expect(page.locator('.toast__message', { hasText: 'IMPORT DONE' })).toHaveText('IMPORT DONE: 0 ADDED · 1 POINTED TO A NEW PLACE · 0 ALREADY IN THE LIBRARY · 0 NOT RECOGNIZED');
        await page.getByRole('button', { name: 'SEARCH', exact: true }).first().click();

        await openFirstResult(page);
        await downloadFromLibrary(page, [2]);
        await waitForDownloaded(page);

        expect(existsSync(join(animeDir, 'My Renamed Folder', 'Season 1', 'Episode 2', 'Fake Anime Episode 2.mp4'))).toBe(true);
        expect(existsSync(join(animeDir, 'Fake Anime'))).toBe(false);
    });
});

test.describe('the check of the downloaded episodes', () => {
    const FFMPEG = join(ROOT, 'resources', 'bin', `ffmpeg${EXE}`);
    test.skip(!existsSync(FFMPEG), 'needs the real ffmpeg of resources/bin (node scripts/fetch-binaries.mjs)');

    function replaceWithSilentVideo(video: string): void {
        execFileSync(FFMPEG, ['-hide_banner', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=duration=1:size=64x64:rate=10', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-an', video], { stdio: 'pipe' });
    }

    async function downloadSilentEpisode(page: Page, animeDir: string): Promise<string> {
        await downloadFirstEpisode(page);
        const video = join(animeDir, 'Fake Anime', 'Season 1', 'Episode 1', 'Fake Anime Episode 1.mp4');
        replaceWithSilentVideo(video);
        return video;
    }

    test('lists the episodes with a problem from the settings, and downloads them all again', async () => {
        const { page, animeDir } = session;
        const video = await downloadSilentEpisode(page, animeDir);
        const silentSize = statSync(video).size;
        await openAnimeSettings(page);

        await page.getByRole('button', { name: 'CHECK DOWNLOADED EPISODES' }).click();

        const dialog = page.getByRole('dialog', { name: 'Downloaded episodes' });
        await expect(dialog).toBeVisible();
        await expect(dialog.getByTestId('audio-report-summary')).toContainText('COULD NOT BE READ');
        await expect(dialog.getByText('1 EPISODE(S) WITH A PROBLEM:')).toBeVisible();
        await expect(dialog.getByTestId('audio-problem')).toHaveText(['Fake Anime · EP 1 — NO AUDIO']);

        await dialog.getByRole('button', { name: 'DOWNLOAD ALL AGAIN (1)' }).click();

        await expect(dialog).toBeHidden();
        await expect(page.locator('.toast__message', { hasText: 'Queued 1 episode(s) to be downloaded again.' })).toBeVisible();
        await waitForDownloaded(page);
        await expect.poll(() => {
            return existsSync(video) && statSync(video).size !== silentSize;
        }).toBe(true);
    });

    function hiddenVideoAt(path: string): void {
        const segments = mkdtempSync(join(tmpdir(), 'pullwave-hidden-'));
        try {
            execFileSync(
                FFMPEG,
                ['-hide_banner', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=duration=4:size=64x64:rate=10', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-force_key_frames', 'expr:gte(t,n_forced*1)', '-c:a', 'aac', '-f', 'hls', '-hls_time', '1', '-hls_playlist_type', 'vod', '-hls_segment_filename', join(segments, 'seg%d.ts'), join(segments, 'index.m3u8')],
                { stdio: 'pipe' }
            );
            const names = readdirSync(segments)
                .filter((name) => {
                    return /^seg\d+\.ts$/.test(name);
                })
                .sort((first, second) => {
                    return Number(first.replace(/\D/g, '')) - Number(second.replace(/\D/g, ''));
                });
            expect(names).toHaveLength(4);
            mkdirSync(dirname(path), { recursive: true });
            writeFileSync(
                path,
                Buffer.concat(
                    names.map((name) => {
                        return hiddenSegment(readFileSync(join(segments, name)));
                    })
                )
            );
        } finally {
            rmSync(segments, { recursive: true, force: true });
        }
    }

    function describeVideo(path: string): string {
        return spawnSync(FFMPEG, ['-hide_banner', '-i', path], { encoding: 'utf-8' }).stderr;
    }

    function startsAsMp4(path: string): boolean {
        return readFileSync(path).subarray(4, 8).toString('ascii') === 'ftyp';
    }

    test('lists an episode hidden behind pictures as one that could not be read, and repairs it from the window', async () => {
        const { page, animeDir } = session;
        await downloadFirstEpisode(page);
        const video = join(animeDir, 'Fake Anime', 'Season 1', 'Episode 1', 'Fake Anime Episode 1.mp4');
        hiddenVideoAt(video);
        expect(startsAsMp4(video)).toBe(false);
        expect(describeVideo(video)).not.toContain('Video: h264');
        await openAnimeSettings(page);

        await page.getByRole('button', { name: 'CHECK DOWNLOADED EPISODES' }).click();

        const dialog = page.getByRole('dialog', { name: 'Downloaded episodes' });
        await expect(dialog.getByTestId('audio-report-summary')).toContainText('1 COULD NOT BE READ');
        await expect(dialog.getByTestId('audio-problem')).toHaveText(['Fake Anime · EP 1 — COULD NOT BE READ']);
        await expect(dialog.getByRole('button', { name: 'REPAIR (1)' })).toBeEnabled();
        await expect(dialog.getByRole('button', { name: /^DOWNLOAD ALL AGAIN/ })).toHaveCount(0);

        await dialog.getByRole('button', { name: 'REPAIR (1)' }).click();

        await expect(dialog).toBeHidden();
        await expect(page.locator('.toast__message', { hasText: 'repaired' })).toHaveText('1 episode(s) repaired · 0 could not be repaired.');
        expect(startsAsMp4(video)).toBe(true);
        const repaired = describeVideo(video);
        expect(repaired).toContain('Video: h264');
        expect(repaired).toContain('Audio: aac');
        expect(repaired).toMatch(/Duration: 00:00:0[34]\./);
        expect(readdirSync(dirname(video))).not.toContainEqual(expect.stringContaining('.pullwave-repair'));
        await page.getByRole('button', { name: 'CHECK DOWNLOADED EPISODES' }).click();
        await expect(page.getByRole('dialog', { name: 'Downloaded episodes' }).getByRole('status')).toHaveText('No problems found in the downloaded episodes.');
    });

    test('plays the episode right after it was repaired, though the same address could not be played before', async () => {
        const { page, animeDir } = session;
        await downloadFirstEpisode(page);
        hiddenVideoAt(join(animeDir, 'Fake Anime', 'Season 1', 'Episode 1', 'Fake Anime Episode 1.mp4'));
        const play = async (): Promise<Locator> => {
            await page.getByRole('button', { name: 'LIBRARY', exact: true }).click();
            const series = page.getByRole('button', { name: 'OPEN SERIES: Fake Anime' });
            if ((await series.count()) > 0) {
                await series.click();
            }
            const show = page.getByRole('button', { name: 'SHOW EPISODES: Fake Anime', exact: true });
            if ((await show.count()) > 0) {
                await show.click();
            }
            await page.getByRole('button', { name: 'PLAY: Fake Anime EP 1' }).click();
            const dialog = page.getByRole('dialog', { name: 'Fake Anime · EP 1' });
            await expect(dialog).toBeVisible();
            return dialog;
        };

        const before = await play();
        await expect(before.getByRole('alert')).toHaveText('This video could not be played. Its format may not be supported by the app.');
        await page.keyboard.press('Escape');
        await expect(before).toBeHidden();

        await openAnimeSettings(page);
        await page.getByRole('button', { name: 'CHECK DOWNLOADED EPISODES' }).click();
        const report = page.getByRole('dialog', { name: 'Downloaded episodes' });
        await report.getByRole('button', { name: 'REPAIR (1)' }).click();
        await expect(page.locator('.toast__message', { hasText: 'repaired' })).toHaveText('1 episode(s) repaired · 0 could not be repaired.');

        const after = await play();
        await expect(after.getByRole('alert')).toHaveCount(0);
        await expect.poll(() => {
            return after.locator('video').evaluate((element: HTMLVideoElement) => {
                return { duration: Math.round(element.duration), time: element.currentTime > 0.3, error: element.error === null };
            });
        }, { timeout: 20000 }).toEqual({ duration: 4, time: true, error: true });
    });

    test('repairs an episode hidden behind pictures by itself when it is downloaded, so it is never listed', async () => {
        const { page, animeDir, userData } = session;
        const source = join(workDir, 'hidden-source.mp4');
        hiddenVideoAt(source);
        mkdirSync(join(userData, 'anime', 'history'), { recursive: true });
        writeFileSync(join(userData, 'anime', 'history', 'hidden-video'), source);

        await downloadFirstEpisode(page);

        const video = join(animeDir, 'Fake Anime', 'Season 1', 'Episode 1', 'Fake Anime Episode 1.mp4');
        await expect.poll(() => {
            return startsAsMp4(video);
        }, { timeout: 30000 }).toBe(true);
        const repaired = describeVideo(video);
        expect(repaired).toContain('Video: h264');
        expect(repaired).toContain('Audio: aac');
        expect(readdirSync(dirname(video))).not.toContainEqual(expect.stringContaining('.pullwave-repair'));
        await openAnimeSettings(page);
        await page.getByRole('button', { name: 'CHECK DOWNLOADED EPISODES' }).click();
        await expect(page.getByRole('dialog', { name: 'Downloaded episodes' }).getByRole('status')).toHaveText('No problems found in the downloaded episodes.');
    });

    function replaceWithGoodVideo(video: string): void {
        execFileSync(FFMPEG, ['-hide_banner', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=duration=1:size=64x64:rate=10', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', video], { stdio: 'pipe' });
    }

    test('says there is no problem when the downloaded episodes are fine', async () => {
        const { page, animeDir } = session;
        await downloadFirstEpisode(page);
        replaceWithGoodVideo(join(animeDir, 'Fake Anime', 'Season 1', 'Episode 1', 'Fake Anime Episode 1.mp4'));
        await openAnimeSettings(page);

        await page.getByRole('button', { name: 'CHECK DOWNLOADED EPISODES' }).click();

        const dialog = page.getByRole('dialog', { name: 'Downloaded episodes' });
        await expect(dialog.getByRole('status')).toHaveText('No problems found in the downloaded episodes.');
        await expect(dialog.getByTestId('audio-problem')).toHaveCount(0);
        await expect(dialog.getByRole('button', { name: /^DOWNLOAD ALL AGAIN/ })).toHaveCount(0);
        await dialog.getByRole('button', { name: 'CLOSE' }).click();
        await expect(dialog).toBeHidden();
    });

    test('marks the episode in the library, and replaces its video once the user confirms', async () => {
        const { page, animeDir } = session;
        const video = await downloadSilentEpisode(page, animeDir);
        const silentSize = statSync(video).size;
        await openAnimeSettings(page);
        await page.getByRole('button', { name: 'CHECK DOWNLOADED EPISODES' }).click();
        await page.getByRole('dialog', { name: 'Downloaded episodes' }).getByRole('button', { name: 'CLOSE' }).click();

        await page.getByRole('button', { name: 'LIBRARY', exact: true }).click();
        await page.getByRole('button', { name: 'OPEN SERIES: Fake Anime' }).click();
        await page.getByRole('button', { name: 'SHOW EPISODES: Fake Anime', exact: true }).click();
        const row = page.getByTestId('anime-episode').first();
        await expect(row.getByRole('img', { name: 'NO AUDIO' })).toHaveAttribute('title', 'The video of this episode has no audio. Use DOWNLOAD AGAIN to replace it.');
        await expect(row.getByRole('button', { name: 'PLAY: Fake Anime EP 1' })).toBeEnabled();

        await row.getByRole('button', { name: 'DOWNLOAD AGAIN: Fake Anime EP 1' }).click();
        const confirm = page.getByRole('dialog', { name: 'Download again?' });
        await expect(confirm).toBeVisible();
        expect(statSync(video).size).toBe(silentSize);
        await confirm.getByRole('button', { name: 'DOWNLOAD AGAIN' }).click();

        await waitForDownloaded(page);
        await expect.poll(() => {
            return existsSync(video) && statSync(video).size !== silentSize;
        }).toBe(true);
        await expect(row.getByRole('img', { name: 'NO AUDIO' })).toHaveCount(0);
    });
});

interface ThumbPicture {
    width: number;
    height: number;
    red: number;
    green: number;
    blue: number;
    checksum: number;
}

function colourOf(picture: ThumbPicture): 'red' | 'blue' | 'other' {
    if (picture.red > 200 && picture.blue < 60) {
        return 'red';
    }
    if (picture.blue > 200 && picture.red < 60) {
        return 'blue';
    }
    return 'other';
}

async function hoverTimelineAt(page: Page, dialog: Locator, fraction: number): Promise<void> {
    const box = await dialog.getByRole('slider', { name: 'Seek' }).boundingBox();
    expect(box).not.toBeNull();
    const { x, y, width, height } = box as { x: number; y: number; width: number; height: number };
    await page.mouse.move(x + width * fraction, y + height / 2);
}

async function thumbPicture(dialog: Locator): Promise<ThumbPicture> {
    const thumb = dialog.getByRole('tooltip').getByTestId('player-thumb');
    await expect(thumb).toBeVisible({ timeout: 15000 });
    return thumb.evaluate((canvas: HTMLCanvasElement) => {
        const { data } = (canvas.getContext('2d') as CanvasRenderingContext2D).getImageData(0, 0, canvas.width, canvas.height);
        let red = 0;
        let green = 0;
        let blue = 0;
        let checksum = 0;
        data.forEach((value, index) => {
            checksum = (checksum * 31 + value * ((index % 251) + 1)) % 2_147_483_647;
        });
        for (let index = 0; index < data.length; index += 4) {
            red += data[index] ?? 0;
            green += data[index + 1] ?? 0;
            blue += data[index + 2] ?? 0;
        }
        const pixels = data.length / 4;
        return { width: canvas.width, height: canvas.height, red: Math.round(red / pixels), green: Math.round(green / pixels), blue: Math.round(blue / pixels), checksum };
    });
}

test.describe('the preview of the timeline of a downloaded episode', () => {
    const FFMPEG = join(ROOT, 'resources', 'bin', `ffmpeg${EXE}`);
    test.skip(!existsSync(FFMPEG), 'needs the real ffmpeg of resources/bin (node scripts/fetch-binaries.mjs)');

    function replaceWithTwoColours(video: string): void {
        execFileSync(
            FFMPEG,
            ['-hide_banner', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=red:s=160x90:r=10:d=4', '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:r=10:d=4', '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', video],
            { stdio: 'pipe' }
        );
    }

    test('shows above the time under the mouse the frame of that very second of the file', async () => {
        const { page, animeDir } = session;
        await downloadFirstEpisode(page);
        replaceWithTwoColours(join(animeDir, 'Fake Anime', 'Season 1', 'Episode 1', 'Fake Anime Episode 1.mp4'));
        await page.getByRole('button', { name: 'LIBRARY', exact: true }).click();
        await page.getByRole('button', { name: 'OPEN SERIES: Fake Anime' }).click();
        await page.getByRole('button', { name: 'SHOW EPISODES: Fake Anime', exact: true }).click();
        await page.getByRole('button', { name: 'PLAY: Fake Anime EP 1' }).click();
        const dialog = page.getByRole('dialog', { name: 'Fake Anime · EP 1' });
        const seek = dialog.getByRole('slider', { name: 'Seek' });
        await expect.poll(async () => {
            return Number(await seek.getAttribute('max'));
        }, { timeout: 15000 }).toBeGreaterThan(7);
        await dialog.locator('video').evaluate((element: HTMLVideoElement) => {
            element.pause();
        });

        await hoverTimelineAt(page, dialog, 0.3);
        await expect(dialog.getByRole('tooltip')).toHaveText('0:02');
        await expect.poll(async () => {
            return colourOf(await thumbPicture(dialog));
        }, { timeout: 15000 }).toBe('red');
        expect(await thumbPicture(dialog)).toMatchObject({ width: 160, height: 90 });

        await hoverTimelineAt(page, dialog, 0.7);
        await expect(dialog.getByRole('tooltip')).toHaveText('0:05');
        await expect.poll(async () => {
            return colourOf(await thumbPicture(dialog));
        }, { timeout: 15000 }).toBe('blue');
        expect(await thumbPicture(dialog)).toMatchObject({ width: 160, height: 90 });

        await hoverTimelineAt(page, dialog, 0.3);
        await expect.poll(async () => {
            return colourOf(await thumbPicture(dialog));
        }, { timeout: 15000 }).toBe('red');

        await expect(dialog.locator('video')).toHaveCount(1);
        expect(await dialog.locator('video').evaluate((element: HTMLVideoElement) => {
            return element.currentTime;
        })).toBeLessThan(2);

        const box = await seek.boundingBox();
        await page.mouse.move((box?.x ?? 0) + 10, (box?.y ?? 0) - 200);
        await expect(dialog.getByRole('tooltip')).toHaveCount(0);
        await expect(dialog.getByTestId('player-thumb')).toHaveCount(0);
    });
});

test.describe('the next episode that starts by itself, and the icons of the player', () => {
    async function playFirstOfTwo(page: Page): Promise<Locator> {
        await openAnimeTab(page);
        await openFirstResult(page);
        await downloadFromLibrary(page, [1, 2]);
        await waitForDownloaded(page);
        await page.getByRole('button', { name: 'LIBRARY', exact: true }).click();
        await page.getByRole('button', { name: 'OPEN SERIES: Fake Anime' }).click();
        await page.getByRole('button', { name: 'SHOW EPISODES: Fake Anime', exact: true }).click();
        await page.getByRole('button', { name: 'PLAY: Fake Anime EP 1' }).click();
        const dialog = page.getByRole('dialog', { name: 'Fake Anime · EP 1' });
        await expect(dialog).toBeVisible();
        return dialog;
    }

    async function endEpisode(dialog: Locator): Promise<void> {
        await dialog.locator('video').evaluate((video) => {
            video.dispatchEvent(new Event('ended'));
        });
    }

    test('draws the icons of the buttons of the player at the same height, and the buttons at the same width', async () => {
        const { page } = session;
        const dialog = await playFirstOfTwo(page);
        await dialog.getByRole('button', { name: 'Settings' }).waitFor();
        const sizes = await dialog.locator('.player__controls').evaluate((controls) => {
            return Array.from(controls.querySelectorAll<HTMLElement>('.player__icon')).map((icon) => {
                const canvas = document.createElement('canvas');
                const context = canvas.getContext('2d')!;
                const style = getComputedStyle(icon);
                context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
                const ink = context.measureText(icon.textContent ?? '');
                return {
                    height: ink.actualBoundingBoxAscent + ink.actualBoundingBoxDescent,
                    buttonWidth: (icon.parentElement as HTMLElement).getBoundingClientRect().width
                };
            });
        });
        expect(sizes).toHaveLength(4);
        const heights = sizes.map((size) => {
            return size.height;
        });
        expect(Math.max(...heights) - Math.min(...heights)).toBeLessThanOrEqual(2);
        sizes.forEach((size) => {
            expect(size.buttonWidth).toBe(44);
        });
    });

    test('counts down to the next episode when one ends, over the video, and plays it by itself', async () => {
        const { page } = session;
        const dialog = await playFirstOfTwo(page);
        await endEpisode(dialog);
        const panel = dialog.getByRole('region', { name: 'NEXT EPISODE' });
        await expect(panel).toBeVisible();
        await expect(panel).toContainText('Fake Anime · EP 2');
        await expect(panel.getByRole('button', { name: 'PLAY NOW' })).toBeFocused();
        await expect(dialog.locator('.player__stage .player__auto-next')).toHaveCount(1);
        const bar = panel.getByRole('progressbar', { name: 'Time until the next episode starts' });
        await expect.poll(async () => {
            return Number(await bar.getAttribute('aria-valuenow'));
        }).toBeGreaterThan(10);
        await expect(page.getByRole('dialog', { name: 'Fake Anime · EP 2' })).toBeVisible({ timeout: 15000 });
        await expect(page.getByRole('dialog', { name: 'Fake Anime · EP 2' }).locator('video')).toHaveAttribute('src', /^pullwave-media:\/\/episode\/2\?v=\d+$/);
    });

    for (const way of ['by itself when the count is over', 'at once with PLAY NOW']) {
        test(`stays in fullscreen when the next episode starts ${way} @resize`, async () => {
            const { page } = session;
            const fullscreenOf = async (): Promise<string | null> => {
                return page.evaluate(() => {
                    return document.fullscreenElement === null ? null : document.fullscreenElement.className;
                });
            };
            const markOfStage = (): Promise<string> => {
                return page.evaluate(() => {
                    const stage = document.fullscreenElement as HTMLElement & { pullwaveMark?: string };
                    stage.pullwaveMark = stage.pullwaveMark ?? 'same stage';
                    return stage.pullwaveMark;
                });
            };
            const dialog = await playFirstOfTwo(page);
            await dialog.getByRole('button', { name: 'Fullscreen' }).click();
            await expect.poll(fullscreenOf).toBe('player__stage');
            expect(await markOfStage()).toBe('same stage');

            await endEpisode(dialog);
            const panel = dialog.getByRole('region', { name: 'NEXT EPISODE' });
            await expect(panel).toBeVisible();
            if (way.endsWith('PLAY NOW')) {
                await panel.getByRole('button', { name: 'PLAY NOW' }).click();
            }
            const second = page.getByRole('dialog', { name: 'Fake Anime · EP 2' });
            await expect(second).toBeVisible({ timeout: 15000 });
            await expect(second.locator('video')).toHaveAttribute('src', /^pullwave-media:\/\/episode\/2\?v=\d+$/);

            expect(await fullscreenOf()).toBe('player__stage');
            expect(await markOfStage()).toBe('same stage');
            await expect(second.locator('.player__stage').getByRole('button', { name: 'Fullscreen' })).toBeVisible();

            await second.getByRole('button', { name: 'Fullscreen' }).click();
            await expect.poll(fullscreenOf).toBeNull();
        });
    }

    test('plays the next episode at once with PLAY NOW, and stays with CANCEL', async () => {
        const { page } = session;
        const dialog = await playFirstOfTwo(page);
        await endEpisode(dialog);
        await dialog.getByRole('button', { name: 'CANCEL' }).click();
        await expect(dialog.getByRole('region', { name: 'NEXT EPISODE' })).toHaveCount(0);
        await page.waitForTimeout(1500);
        await expect(dialog).toBeVisible();

        await endEpisode(dialog);
        await dialog.getByRole('button', { name: 'PLAY NOW' }).click();
        await expect(page.getByRole('dialog', { name: 'Fake Anime · EP 2' })).toBeVisible();
    });

    test('presses PLAY NOW and CANCEL with the space bar and Enter, and the space bar does not start the episode that ended again', async () => {
        const { page } = session;
        const dialog = await playFirstOfTwo(page);
        await endEpisode(dialog);
        const panel = dialog.getByRole('region', { name: 'NEXT EPISODE' });
        await expect(panel.getByRole('button', { name: 'PLAY NOW' })).toBeFocused();
        await panel.getByRole('button', { name: 'CANCEL' }).focus();
        await page.keyboard.press('Space');
        await expect(panel).toHaveCount(0);
        await expect(dialog).toBeVisible();
        expect(await dialog.locator('video').evaluate((video: HTMLVideoElement) => { return video.paused; })).toBe(true);
        await endEpisode(dialog);
        await expect(panel.getByRole('button', { name: 'PLAY NOW' })).toBeFocused();
        await page.keyboard.press('Space');
        await expect(page.getByRole('dialog', { name: 'Fake Anime · EP 2' })).toBeVisible();
    });

    test('keeps the notices of the downloads at the bottom right of the window while a video plays, with the panel of the next episode shown too', async () => {
        const { page } = session;
        const dialog = await playFirstOfTwo(page);
        await showNotice(page);
        await expectNoticesAtBottomRight(page);
        await endEpisode(dialog);
        await expect(dialog.getByRole('region', { name: 'NEXT EPISODE' })).toBeVisible();
        await expectNoticesAtBottomRight(page);
    });

    test('hides the notices of the downloads while the video is in fullscreen, and shows them at the bottom right again when it leaves it @resize', async () => {
        const { page } = session;
        const fullscreenOf = async (): Promise<string | null> => {
            return page.evaluate(() => {
                return document.fullscreenElement === null ? null : document.fullscreenElement.className;
            });
        };
        const dialog = await playFirstOfTwo(page);
        await showNotice(page);
        await dialog.locator('video').dblclick();
        await expect.poll(fullscreenOf).toBe('player__stage');
        await expectNoticesHidden(page);
        await endEpisode(dialog);
        await expect(dialog.getByRole('region', { name: 'NEXT EPISODE' })).toBeVisible();
        await expectNoticesHidden(page);

        await page.evaluate(() => {
            return document.exitFullscreen();
        });
        await expect.poll(fullscreenOf).toBeNull();
        await expectNoticesAtBottomRight(page);
    });

    test('starts the part watched of the timeline crisp at the start of the bar, with nothing of its glow out on the left and no hard box around it', async () => {
        const { page } = session;
        const dialog = await playFirstOfTwo(page);
        const clip = await dialog.locator('.player__timeline .progress__bar').evaluate((bar) => {
            return getComputedStyle(bar).clipPath;
        });
        expect(clip).toBe('inset(-40px -40px -40px 0px)');
    });

    test('is turned off in the settings of the player, and stays off when the app opens again', async () => {
        const { page } = session;
        const dialog = await playFirstOfTwo(page);
        await dialog.getByRole('button', { name: 'Settings' }).click();
        const toggle = dialog.getByRole('switch', { name: 'Next episode automatically' });
        await expect(toggle).toBeChecked();
        await toggle.click();
        await expect(toggle).not.toBeChecked();
        await dialog.getByRole('button', { name: 'Settings' }).click();
        await endEpisode(dialog);
        await expect(dialog.getByRole('region', { name: 'NEXT EPISODE' })).toHaveCount(0);

        await session.app.close();
        session = await launch(session.userData);
        const reopened = session.page;
        await openAnimeTab(reopened);
        await reopened.getByRole('button', { name: 'LIBRARY', exact: true }).click();
        await reopened.getByRole('button', { name: 'OPEN SERIES: Fake Anime' }).click();
        await reopened.getByRole('button', { name: 'SHOW EPISODES: Fake Anime', exact: true }).click();
        await reopened.getByRole('button', { name: 'PLAY: Fake Anime EP 1' }).click();
        const again = reopened.getByRole('dialog', { name: 'Fake Anime · EP 1' });
        await again.getByRole('button', { name: 'Settings' }).click();
        await expect(again.getByRole('switch', { name: 'Next episode automatically' })).not.toBeChecked();
    });
});

test.describe('series and seasons', () => {
    async function downloadSecondEntry(page: Page, series: string, season: string): Promise<void> {
        await page.getByRole('button', { name: 'OPEN: Fake Anime 2', exact: true }).click();
        await expect(page.getByRole('button', { name: 'EP 3', exact: true })).toBeVisible();
        await openAddDialog(page);
        await page.getByRole('textbox', { name: 'Series' }).fill(series);
        await page.getByRole('spinbutton', { name: 'Order' }).fill(season);
        await downloadFromLibrary(page, [1], 'Fake Anime 2');
        await waitForDownloaded(page);
    }

    test('goes on in the player to the season that comes after (or before) in the series, with the next and the previous episode', async () => {
        const { page } = session;
        await openAnimeTab(page);
        await openFirstResult(page);
        await downloadFromLibrary(page, [1, 2, 3]);
        await waitForDownloaded(page);
        await downloadSecondEntry(page, 'Fake Anime', '2');

        await page.getByRole('button', { name: 'LIBRARY', exact: true }).click();
        await page.getByRole('button', { name: 'OPEN SERIES: Fake Anime' }).click();
        await page.getByRole('button', { name: 'SHOW EPISODES: Fake Anime', exact: true }).click();
        await page.getByRole('button', { name: 'PLAY: Fake Anime EP 3' }).click();

        const last = page.getByRole('dialog', { name: 'Fake Anime · EP 3' });
        await expect(last).toBeVisible();
        await expect(last.locator('video')).toHaveAttribute('src', /^pullwave-media:\/\/episode\/3\?v=\d+$/);
        await expect(last.getByRole('button', { name: 'PREVIOUS EPISODE' })).toBeVisible();
        await last.getByRole('button', { name: 'NEXT EPISODE' }).click();
        const second = page.getByRole('dialog', { name: 'Fake Anime 2 · EP 1' });
        await expect(second).toBeVisible();
        await expect(second.locator('video')).toHaveAttribute('src', /^pullwave-media:\/\/episode\/7\?v=\d+$/);
        await expect(second.getByRole('button', { name: 'NEXT EPISODE' })).toHaveCount(0);

        await second.getByRole('button', { name: 'PREVIOUS EPISODE' }).click();
        await expect(last).toBeVisible();
        await expect(last.locator('video')).toHaveAttribute('src', /^pullwave-media:\/\/episode\/3\?v=\d+$/);
    });

    test('saves each anime in a season folder, suggesting the series, and joins two entries by hand into one card', { tag: '@windows' }, async () => {
        const { page, animeDir } = session;
        await openAnimeTab(page);
        await openFirstResult(page);
        await expect(page.getByRole('textbox', { name: 'Series' })).toHaveCount(0);
        await openAddDialog(page);
        await expect(page.getByRole('textbox', { name: 'Series' })).toHaveValue('Fake Anime');
        await expect(page.getByRole('spinbutton', { name: 'Order' })).toHaveValue('1');
        await downloadFromLibrary(page, [1]);
        await waitForDownloaded(page);
        expect(existsSync(join(animeDir, 'Fake Anime', 'Season 1', 'Episode 1', 'Fake Anime Episode 1.mp4'))).toBe(true);

        await downloadSecondEntry(page, 'Fake Anime', '2');
        expect(existsSync(join(animeDir, 'Fake Anime', 'Season 2', 'Episode 1', 'Fake Anime 2 Episode 1.mp4'))).toBe(true);

        await page.getByRole('button', { name: 'LIBRARY', exact: true }).click();
        const card = page.getByTestId('anime-card');
        await expect(card).toHaveCount(1);
        await expect(card.getByRole('heading', { level: 3 })).toHaveText('Fake Anime');
        await expect(card.getByText('2 SEASONS')).toBeVisible();
        await expect(page.getByText('1 ANIMES')).toBeVisible();
        await expect(card.locator('.season__chip')).toHaveCount(0);
        await expect(card.getByRole('button')).toHaveText(['Fake Anime', 'REMOVE SERIES']);
        await card.getByRole('button', { name: 'OPEN SERIES: Fake Anime' }).click();
        await expect(page.locator('.season__chip')).toHaveText(['SEASON 1', 'SEASON 2']);
        await expect(page.getByTestId('anime-season-cover')).toHaveCount(2);
        await expect(page.getByTestId('anime-season-cover').locator('.cover')).toHaveCount(2);
        await expect(page.getByTestId('anime-season')).toHaveCount(2);
        await expect(page.getByTestId('anime-season').getByRole('heading', { level: 4 })).toHaveText(['Fake Anime', 'Fake Anime 2']);
        await page.getByRole('button', { name: 'BACK TO LIBRARY', exact: true }).click();
        await expect(page.getByTestId('anime-card')).toHaveCount(1);
    });

    test('offers the series that exist, joins them with one click and keeps a single spelling', async () => {
        const { page } = session;
        await openAnimeTab(page);
        await openFirstResult(page);
        await openAddDialog(page);
        await page.getByRole('textbox', { name: 'Series' }).fill('Frieren');
        await downloadFromLibrary(page, [1]);
        await waitForDownloaded(page);

        await page.getByRole('button', { name: 'OPEN: Fake Anime 2', exact: true }).click();
        await openAddDialog(page);
        await expect(page.getByRole('textbox', { name: 'Series' })).toHaveValue('Fake Anime 2');
        await page.getByRole('textbox', { name: 'Series' }).fill('frie');
        await page.getByRole('listbox', { name: 'In the library' }).getByRole('option', { name: 'Frieren' }).click();
        await expect(page.getByRole('textbox', { name: 'Series' })).toHaveValue('Frieren');
        await page.getByRole('textbox', { name: 'Series' }).fill('FRIEREN ');
        await page.getByRole('spinbutton', { name: 'Order' }).fill('2');
        await downloadFromLibrary(page, [1], 'Fake Anime 2');
        await waitForDownloaded(page);

        expect(existsSync(join(session.animeDir, 'Frieren', 'Season 1', 'Episode 1'))).toBe(true);
        expect(existsSync(join(session.animeDir, 'Frieren', 'Season 2', 'Episode 1'))).toBe(true);
        expect(readdirSync(session.animeDir)).toEqual(['Frieren']);
        await page.getByRole('button', { name: 'LIBRARY', exact: true }).click();
        await expect(page.getByTestId('anime-card')).toHaveCount(1);
        await expect(page.getByTestId('anime-card').getByRole('heading', { level: 3 })).toHaveText('Frieren');
    });

    test('shows the name given to a season instead of SEASON N, and orders the seasons by their order, not by their names', async () => {
        const { page } = session;
        await openAnimeTab(page);
        await openFirstResult(page);
        await openAddDialog(page);
        await page.getByRole('textbox', { name: 'Name shown' }).fill('Zebra');
        await downloadFromLibrary(page, [1]);
        await waitForDownloaded(page);
        await page.getByRole('button', { name: 'OPEN: Fake Anime 2', exact: true }).click();
        await openAddDialog(page);
        await page.getByRole('textbox', { name: 'Series' }).fill('Fake Anime');
        await page.getByRole('spinbutton', { name: 'Order' }).fill('2');
        await page.getByRole('textbox', { name: 'Name shown' }).fill('Apple');
        await downloadFromLibrary(page, [1], 'Fake Anime 2');
        await waitForDownloaded(page);

        await page.getByRole('button', { name: 'LIBRARY', exact: true }).click();
        await page.getByRole('button', { name: 'OPEN SERIES: Fake Anime' }).click();
        await expect(page.locator('.season__chip')).toHaveText(['Zebra', 'Apple']);
        await expect(page.getByTestId('anime-season').getByRole('heading', { level: 4 })).toHaveText(['Fake Anime', 'Fake Anime 2']);
        expect(existsSync(join(session.animeDir, 'Fake Anime', 'Season 1', 'Episode 1'))).toBe(true);
        expect(existsSync(join(session.animeDir, 'Fake Anime', 'Season 2', 'Episode 1'))).toBe(true);
        await page.locator('.tab', { hasText: 'SEARCH' }).click();
        await expect(page.getByText('Fake Anime · Apple')).toBeVisible();
    });

    test('suggests the next order and shifts existing seasons up when an occupied order is saved', async () => {
        const { page } = session;
        await openAnimeTab(page);
        await openFirstResult(page);
        await downloadFromLibrary(page, [1]);
        await waitForDownloaded(page);

        await page.getByRole('button', { name: 'OPEN: Fake Anime 2', exact: true }).click();
        const dialog = await openAddDialog(page);
        await dialog.getByRole('textbox', { name: 'Series' }).fill('Fake Anime');
        await expect(dialog.getByRole('spinbutton', { name: 'Order' })).toHaveValue('2');
        await expect(dialog.getByRole('alert')).toHaveCount(0);
        await expect(dialog.getByRole('button', { name: 'CONFIRM' })).toBeEnabled();
        await dialog.getByRole('spinbutton', { name: 'Order' }).fill('1');
        await expect(dialog.getByRole('status')).toHaveText('Order 1 is already used. Existing orders from 1 upward will move up by 1.');
        await expect(dialog.getByRole('alert')).toHaveCount(0);
        await expect(dialog.getByRole('button', { name: 'CONFIRM' })).toBeEnabled();
        await expect(page.getByRole('button', { name: 'VIEW IN LIBRARY', exact: true })).toHaveCount(0);

        await dialog.getByRole('spinbutton', { name: 'Order' }).fill('2');
        await expect(dialog.getByRole('status')).toHaveCount(0);
        await expect(dialog.getByRole('alert')).toHaveCount(0);
        await dialog.getByRole('button', { name: 'CONFIRM' }).click();
        await expect(page.getByRole('button', { name: 'VIEW IN LIBRARY', exact: true })).toBeVisible();
        await expect(dialog).toBeHidden();
        await expect(page.getByRole('textbox', { name: 'Series' })).toHaveCount(0);
        await expect(page.getByText('In the series "Fake Anime", order 2.')).toBeVisible();

        await page.getByRole('button', { name: 'LIBRARY', exact: true }).click();
        await expect(page.getByTestId('anime-card')).toHaveCount(1);
        await expect(page.getByTestId('anime-card').getByText('2 SEASONS')).toBeVisible();
        await page.getByRole('button', { name: 'OPEN SERIES: Fake Anime' }).click();

        await page.getByTestId('anime-season').first().getByRole('button', { name: 'SHOW EPISODES: Fake Anime', exact: true }).click();
        const blocked = page.getByTestId('season-view').getByRole('button', { name: 'REMOVE ANIME: Fake Anime' });
        await expect(blocked).toBeDisabled();
        await expect(blocked).toHaveAttribute('title', 'This anime gives its name to the series. To remove it, remove the whole series.');
        await page.getByRole('button', { name: 'BACK', exact: true }).click();

        await page.getByTestId('anime-season').last().getByRole('button', { name: 'SHOW EPISODES: Fake Anime 2', exact: true }).click();
        await page.getByRole('button', { name: 'EDIT SEASON: Fake Anime 2' }).click();
        const editor = page.getByRole('group', { name: 'EDIT SEASON: Fake Anime 2' });
        await editor.getByRole('spinbutton', { name: 'Order' }).fill('1');
        await expect(editor.getByRole('status')).toHaveText('Order 1 is already used. Existing orders from 1 upward will move up by 1.');
        await editor.getByRole('button', { name: 'SAVE' }).click();
        await expect(editor).toHaveCount(0);
        await expect(page.getByTestId('season-view').getByText('SEASON 1', { exact: true })).toBeVisible();

        await page.getByRole('button', { name: 'BACK', exact: true }).click();
        await expect(page.getByTestId('anime-season').nth(0)).toContainText('Fake Anime 2');
        await expect(page.getByTestId('anime-season').nth(0)).toContainText('SEASON 1');
        await expect(page.getByTestId('anime-season').nth(1)).toContainText('Fake Anime');
        await expect(page.getByTestId('anime-season').nth(1)).toContainText('SEASON 2');

        await page.getByTestId('anime-season').first().getByRole('button', { name: 'SHOW EPISODES: Fake Anime 2', exact: true }).click();
        await page.getByRole('button', { name: 'REMOVE ANIME: Fake Anime 2' }).click();
        await answerConfirm(page, 'Remove "Fake Anime 2"?', 'REMOVE');
        await expect(page.getByTestId('season-view')).toHaveCount(0);
        await expect(page.getByTestId('anime-season')).toHaveCount(1);
        await page.getByRole('button', { name: 'BACK TO LIBRARY', exact: true }).click();
        await expect(page.getByTestId('anime-card')).toHaveCount(1);
        await expect(page.getByTestId('anime-card').getByText('1 SEASON')).toBeVisible();
    });

    test('brings the series back when the library is rebuilt from the folder', async () => {
        const { page, userData } = session;
        await openAnimeTab(page);
        await openFirstResult(page);
        await downloadFromLibrary(page, [1]);
        await waitForDownloaded(page);
        await downloadSecondEntry(page, 'Fake Anime', '2');
        await session.app.close();
        ['anime.db', 'anime.db-wal', 'anime.db-shm'].forEach((file) => {
            rmSync(join(userData, 'anime', file), { force: true });
        });

        session = await launch(userData);
        await openAnimeTab(session.page);
        await session.page.getByRole('button', { name: 'LIBRARY', exact: true }).click();
        await session.page.getByRole('button', { name: 'IMPORT LIBRARY' }).click();
        await expect(session.page.locator('.toast__message', { hasText: 'IMPORT DONE' })).toHaveText('IMPORT DONE: 2 ADDED · 0 POINTED TO A NEW PLACE · 0 ALREADY IN THE LIBRARY · 0 NOT RECOGNIZED');
        const card = session.page.getByTestId('anime-card');
        await expect(card).toHaveCount(1);
        await expect(card.getByText('2 SEASONS')).toBeVisible();
        await card.getByRole('button', { name: 'OPEN SERIES: Fake Anime' }).click();
        await expect(session.page.locator('.season__chip')).toHaveText(['SEASON 1', 'SEASON 2']);
    });
});

test.describe('layout for every size of window @resize', () => {
    async function threeDownloads(page: Page): Promise<void> {
        await openAnimeTab(page);
        await search(page, 'slow');
        await page.getByRole('button', { name: 'OPEN: Fake Anime', exact: true }).click();
        await expect(page.getByRole('button', { name: 'EP 3', exact: true })).toBeVisible();
        await downloadFromLibrary(page, [1, 2, 3]);
        await showDownloads(page);
        await expect(page.getByTestId('anime-job')).toHaveCount(3);
    }

    async function layout(
        page: Page,
        width: number,
        height: number
    ): Promise<{ zoom: string; appMax: string; contentWidth: number; railWidth: number; scrollbar: number; scrollerWidth: number; windowWidth: number; columns: number; overflow: boolean }> {
        await page.setViewportSize({ width, height });
        return page.evaluate(() => {
            const list = document.querySelector('.queue') as HTMLElement;
            const tracks = getComputedStyle(list).gridTemplateColumns;
            return {
                zoom: getComputedStyle(document.documentElement).zoom,
                appMax: getComputedStyle(document.documentElement).getPropertyValue('--app-max').trim(),
                contentWidth: Math.round((document.querySelector('.app__main > section') as HTMLElement).getBoundingClientRect().width),
                railWidth: Math.round((document.querySelector('.sidenav') as HTMLElement).getBoundingClientRect().width),
                scrollbar: (document.querySelector('.app__main') as HTMLElement).offsetWidth - (document.querySelector('.app__main') as HTMLElement).clientWidth,
                scrollerWidth: Math.round((document.querySelector('.app__main') as HTMLElement).getBoundingClientRect().width),
                windowWidth: window.innerWidth,
                columns: getComputedStyle(list).display === 'grid' ? tracks.split(' ').length : 1,
                overflow: document.documentElement.scrollWidth > window.innerWidth
            };
        });
    }

    test('lets the window be as small as 480 pixels wide', async () => {
        const [width, height] = await session.app.evaluate(({ BrowserWindow }) => {
            return BrowserWindow.getAllWindows()[0]?.getMinimumSize() ?? [0, 0];
        });
        expect([width, height]).toEqual([480, 520]);
    });

    test('grows the page with the window: 1400 px up to a 1920x1080 screen, 2400 px on an ultrawide one, magnified a fifth from 1440 lines', async () => {
        const { page } = session;
        await threeDownloads(page);

        const sizes: Array<[number, number, string, number, number]> = [
            [1100, 780, '1000px', 1, 1],
            [1366, 768, '1240px', 2, 1],
            [1920, 1080, '1400px', 2, 1],
            [2560, 1080, '2400px', 3, 1],
            [2560, 1440, '2400px', 3, 1.2],
            [3440, 1440, '2400px', 3, 1.2]
        ];
        for (const [width, height, appMax, columns, zoom] of sizes) {
            const measured = await layout(page, width, height);
            const area = width / zoom - 84;
            const gutter = Math.max(20, (area - parseInt(appMax, 10)) / 2 + 20);
            expect(measured).toMatchObject({ zoom: String(zoom), appMax, columns, railWidth: Math.round(84 * zoom), overflow: false });
            expect(Math.abs(measured.scrollerWidth / zoom - area)).toBeLessThanOrEqual(1);
            expect(Math.abs(measured.contentWidth / zoom - (area - 2 * (gutter + 4) - measured.scrollbar / zoom))).toBeLessThanOrEqual(1);
            expect(measured.contentWidth / zoom).toBeLessThanOrEqual(parseInt(appMax, 10) - 48 + 1);
        }
    });

    test('never needs to scroll sideways, from the smallest window up', async () => {
        const { page } = session;
        await threeDownloads(page);
        for (const [width, height] of [[480, 800], [600, 800], [768, 1024], [1024, 768], [1080, 1850], [1366, 768], [1920, 1080], [2560, 1080], [3440, 1440]]) {
            expect(await layout(page, width as number, height as number)).toMatchObject({ overflow: false });
        }
    });

    test('fits the controls of a narrow window: one column, the button of an episode under the title or next to it, inside the row', async () => {
        const { page } = session;
        await threeDownloads(page);
        await backFromDownloads(page);
        await expect(page.getByRole('button', { name: 'DOWNLOADS (0)' })).toBeVisible({ timeout: 30000 });
        await page.getByRole('button', { name: 'LIBRARY', exact: true }).click();
        await page.getByRole('button', { name: 'OPEN SERIES: Fake Anime' }).click();
        await page.getByRole('button', { name: 'SHOW EPISODES: Fake Anime', exact: true }).click();
        await expect(page.getByRole('button', { name: /^MARK AS/ })).toHaveCount(3);
        await page.setViewportSize({ width: 480, height: 800 });

        const row = page.getByTestId('anime-episode').first();
        const title = await row.locator('.history__main').boundingBox();
        const marked = await row.getByRole('button', { name: /^MARK AS/ }).boundingBox();
        const box = await row.boundingBox();
        const underTitle = (marked?.y ?? 0) >= (title?.y ?? 0) + (title?.height ?? 0);
        const besideTitle = (marked?.x ?? 0) >= (title?.x ?? 0) + (title?.width ?? 0);
        expect(underTitle || besideTitle).toBe(true);
        expect((marked?.x ?? 0) + (marked?.width ?? 0)).toBeLessThanOrEqual((box?.x ?? 0) + (box?.width ?? 0) + 1);
        expect(await page.locator('.app__main .tabs').first().evaluate((tabs) => { return getComputedStyle(tabs).overflowX; })).toBe('auto');
    });
});

test('uses the ani-cli the app installed when none is chosen, and shows it as installed in the settings', { tag: '@windows' }, async () => {
    test.skip(!HAS_ANI_TOOLS, 'needs the real ani-cli: run `node scripts/fetch-binaries.mjs`');
    await session.app.close();
    const userData = join(workDir, 'user-data');
    const script = readFileSync(join(ROOT, 'resources', 'bin', 'ani', 'ani-cli'), 'utf-8');
    const version = /version_number="([^"]*)"/.exec(script)?.[1] as string;

    session = await launch(userData, {}, { PULLWAVE_ANI_CLI: '' });
    const { page } = session;
    const installed = join(workDir, 'tools', 'anicli');
    await expect(page.locator('.logo')).toBeVisible();
    await expect(page.locator('.binary-status .chip')).toHaveCount(0);
    await openAnimeSettings(page);
    const block = page.getByTestId('programs-block-anime');
    await expect(block.getByTestId(/^program-/)).toHaveCount(3);
    await expect(block.getByTestId('program-anicli')).toContainText(`version ${version}`);
    expect(await block.getByTestId('program-anicli').getAttribute('data-testid')).toBe('program-anicli');
    expect(readdirSync(installed).length).toBeGreaterThan(0);
    await expect(block.getByTestId('program-anicli').locator('.badge')).toHaveText('INSTALLED');
    await expect(block.getByTestId('program-busybox').locator('.badge')).toHaveText('INSTALLED');
    await expect(block.getByTestId('program-curl').locator('.badge')).toHaveText('INSTALLED');
    await expect(block.getByTestId('program-busybox')).toContainText('Stays at the version the app was made with.');
});

test('shows the ani-cli the user chose as theirs in the settings, and has no chip at the top', { tag: '@windows' }, async () => {
    const { page } = session;
    await expect(page.locator('.logo')).toBeVisible();
    await expect(page.locator('.binary-status .chip')).toHaveCount(0);

    await openAnimeSettings(page);
    const row = page.getByTestId('program-anicli');
    await expect(row).toContainText(`Using the one you chose in the settings: ${FAKE_ANI_CLI}`);
    await expect(row.locator('.badge')).toHaveText('YOURS');
    await expect(row.getByRole('button')).toHaveCount(0);
});

test('shows the anime settings and saves them', async () => {
    const { page, userData } = session;
    await openAnimeSettings(page);
    await expect(page.locator('.settings legend', { hasText: /^FOLDER & LIBRARY$/ })).toBeVisible();
    await expect(page.getByLabel('Anime quality')).toHaveCount(0);
    await expect(page.getByLabel('Anime audio')).toHaveCount(0);
    await page.getByLabel('Anime subtitles').selectOption('Spanish');
    await expect.poll(() => {
        const saved = JSON.parse(readFileSync(join(userData, 'settings.json'), 'utf-8')) as Record<string, unknown>;
        return [saved.animeSubtitles, 'animeQuality' in saved, 'animeAudio' in saved];
    }).toEqual(['Spanish', false, false]);
});

test.describe('a source behind the check of Cloudflare', () => {
    const CLEARED = 'cf_clearance=solved';
    let asked: unknown[];
    let solver: Server;

    function guardedAniCli(): string {
        const script = join(workDir, 'guarded-ani-cli.sh');
        const log = join(workDir, 'clearance.log').replaceAll('\\', '/');
        writeFileSync(
            script,
            [
                '#!/bin/sh',
                'miruro_base="https://guarded.example"',
                `printf '%s|%s|%s\\n' "\${PULLWAVE_SITE:-}" "\${PULLWAVE_SITE_COOKIE:-}" "\${PULLWAVE_SITE_USER_AGENT:-}" >> "${log}"`,
                `if [ "\${PULLWAVE_SITE_COOKIE:-}" != "${CLEARED}" ]; then`,
                "    printf 'Blocked by cloudflare.\\n' >&2",
                '    exit 1',
                'fi',
                `. "${FAKE_ANI_CLI.replaceAll('\\', '/')}"`,
                ''
            ].join('\n')
        );
        return script;
    }

    function runs(): string[] {
        return readFileSync(join(workDir, 'clearance.log'), 'utf-8').trim().split('\n');
    }

    test.beforeEach(async () => {
        asked = [];
        solver = createServer((request, response) => {
            const chunks: Buffer[] = [];
            request.on('data', (chunk: Buffer) => {
                chunks.push(chunk);
            });
            request.on('end', () => {
                asked.push([request.method, request.url, JSON.parse(Buffer.concat(chunks).toString('utf-8'))]);
                response.setHeader('Content-Type', 'application/json');
                response.end(JSON.stringify({ status: 'ok', solution: { userAgent: 'Browser 1', cookies: [{ name: 'cf_clearance', value: 'solved' }] } }));
            });
        });
        await new Promise<void>((resolve) => {
            solver.listen(0, '127.0.0.1', resolve);
        });
    });

    test.afterEach(async () => {
        await new Promise((resolve) => {
            solver.close(resolve);
        });
    });

    test('asks FlareSolverr once, shows the results, and keeps what it got for the next time the app opens', { tag: '@windows' }, async () => {
        test.slow();
        await session.app.close();
        const userData = join(workDir, 'guarded');
        const settings = { mangaFlaresolverrUrl: `http://127.0.0.1:${String((solver.address() as AddressInfo).port)}` };
        const env = { PULLWAVE_ANI_CLI: guardedAniCli(), PULLWAVE_MANGA_URL: 'http://127.0.0.1:9' };
        const cleared = `https://guarded.example|${CLEARED}|Browser 1`;
        session = await launch(userData, settings, env);
        await openAnimeTab(session.page);
        await search(session.page, 'fake');
        await expect(session.page.getByRole('button', { name: 'OPEN: Fake Anime', exact: true })).toBeVisible();
        expect(runs()).toEqual(['||', cleared]);
        expect(asked).toEqual([['POST', '/v1', { cmd: 'request.get', url: 'https://guarded.example/search', maxTimeout: 60000, returnOnlyCookies: true }]]);

        await session.app.close();
        session = await launch(userData, settings, env);
        await openAnimeTab(session.page);
        await search(session.page, 'fake');
        await expect(session.page.getByRole('button', { name: 'OPEN: Fake Anime', exact: true })).toBeVisible();
        expect(runs()).toEqual(['||', cleared, cleared]);
        expect(asked).toHaveLength(1);
    });

    test('says what is needed when FlareSolverr is not installed', { tag: '@windows' }, async () => {
        await session.app.close();
        session = await launch(join(workDir, 'unhelped'), {}, { PULLWAVE_ANI_CLI: guardedAniCli(), PULLWAVE_MANGA_URL: 'http://127.0.0.1:9' });
        await openAnimeTab(session.page);
        await search(session.page, 'fake');
        await expect(session.page.getByText('It needs Docker running and FlareSolverr installed in SETTINGS (GLOBAL), or the address of a FlareSolverr you already run.')).toBeVisible();
        expect(runs()).toEqual(['||']);
        expect(asked).toEqual([]);
    });
});

test('keeps the results that are not of the search closed, and opens and downloads the right one of them by its id', { tag: '@windows' }, async () => {
    const { page, userData } = session;
    await openAnimeTab(page);
    await search(page, 'mixed');
    await expect(page.getByText('2 RESULTS', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'OPEN: Mixed Blood', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'OPEN: Konketsu no Kizuna 2', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'OPEN: Another Anime', exact: true })).toHaveCount(0);

    await page.getByRole('button', { name: 'OTHER RESULTS (1)', exact: true }).click();
    await page.getByRole('button', { name: 'OPEN: Another Anime', exact: true }).click();
    await downloadFromLibrary(page, [1], 'Another Anime');
    await waitForDownloaded(page);

    const calls = readFileSync(join(userData, 'anime', 'history', 'anime-ids.log'), 'utf-8').trim().split('\n');
    expect(calls).toEqual(['- | mixed', '3:c:3 | -S 3 mixed', '3:c:3 | -d -S 3 -e 1 -q best mixed']);
});

test('downloads the episode from the next server when the first ones refuse it, with no error for the user', { tag: '@windows' }, async () => {
    const script = join(workDir, 'servers-ani-cli.sh');
    const log = join(workDir, 'servers.log');
    writeFileSync(
        script,
        [
            '#!/bin/sh',
            'case " $* " in',
            '    *" -d "*)',
            `        printf '%s\\n' "\${PULLWAVE_SKIP_SERVERS:--}" >> "${log.replaceAll('\\', '/')}"`,
            '        server="1080p A"',
            '        case "${PULLWAVE_SKIP_SERVERS:-}" in',
            '            "1080p A") server="1080p B" ;;',
            '            "1080p A|1080p B") server="1080p C" ;;',
            '        esac',
            `        printf 'PULLWAVE_SERVER\\t%s\\n' "$server" >&2`,
            `        printf '%s\\n' "$server" > "$ANI_CLI_DOWNLOAD_DIR/.pullwave-server"`,
            '        if [ "$server" != "1080p C" ]; then',
            `            printf 'ERROR: unable to download video data: HTTP Error 403: Forbidden\\n' >&2`,
            '            exit 1',
            '        fi',
            '        ;;',
            'esac',
            `. "${FAKE_ANI_CLI.replaceAll('\\', '/')}"`,
            ''
        ].join('\n')
    );
    await session.app.close();
    session = await launch(join(workDir, 'servers'), {}, { PULLWAVE_ANI_CLI: script });
    await openAnimeTab(session.page);
    await downloadFirstEpisode(session.page);

    expect(readFileSync(log, 'utf-8').trim().split('\n')).toEqual(['-', '1080p A', '1080p A|1080p B']);
    const folder = join(session.animeDir, 'Fake Anime', 'Season 1', 'Episode 1');
    expect(readFileSync(join(folder, 'Fake Anime Episode 1.mp4'), 'utf-8')).toBe('FAKEVIDEO0123456789');
    expect(existsSync(join(folder, '.pullwave-server'))).toBe(false);
    await expect(session.page.locator('.toast--error')).toHaveCount(0);
});

test('shows the name of the season on its row all the time, without the pointer on it', async () => {
    const { page } = session;
    await downloadFirstEpisode(page);
    await page.getByRole('button', { name: 'LIBRARY', exact: true }).click();
    await page.getByRole('button', { name: 'OPEN SERIES: Fake Anime' }).click();
    await page.mouse.move(0, 0);

    const title = page.getByTestId('anime-season').locator('.season__title');
    await expect(title).toHaveText('Fake Anime');
    await expect(title).toBeVisible();
    await expect(title).toHaveCSS('opacity', '1');
});

test.describe('only anime inside the anime folder', () => {
    test('does not import a folder that is outside it, and says where the anime have to be', { tag: '@windows' }, async () => {
        const { userData, animeDir } = session;
        const outside = join(workDir, 'outside');
        mkdirSync(join(outside, 'Bleach', 'Episode 1'), { recursive: true });
        writeFileSync(join(outside, 'Bleach', 'Episode 1', 'Bleach Episode 1.mp4'), 'abc');
        await session.app.close();

        session = await launch(userData, {}, { PULLWAVE_IMPORT_DIR: outside });
        await openAnimeTab(session.page);
        await session.page.getByRole('button', { name: 'LIBRARY', exact: true }).click();
        await session.page.getByRole('button', { name: 'IMPORT LIBRARY' }).click();

        const notice = session.page.locator('.toast--error .toast__message');
        await expect(notice).toHaveText(`Only folders inside the anime folder can be imported: ${animeDir}`);
        await expect(session.page.getByText('// THE LIBRARY IS EMPTY. SEARCH AN ANIME AND ADD IT TO THE LIBRARY.')).toBeVisible();
        expect(existsSync(join(outside, 'Bleach', 'Episode 1', 'Bleach Episode 1.mp4'))).toBe(true);
    });

    test('keeps the folder fixed in the settings while there is anime in the library', async () => {
        const { page, animeDir, userData } = session;
        await downloadFirstEpisode(page);
        await openAnimeSettings(page);

        await expect(page.getByLabel('Anime download folder')).toHaveValue(animeDir);
        await expect(page.getByLabel('Anime download folder')).toBeDisabled();
        await expect(page.getByText('With anime in the library, the folder only changes through MIGRATE FOLDER inside MANAGE DISKS & STORAGE, which moves the files too.')).toBeVisible();
        await expect(page.getByRole('button', { name: 'BROWSE' })).toBeDisabled();
        await expect(page.getByTestId('anime-manage-storage')).toBeEnabled();
        await expect(page.getByRole('button', { name: 'MIGRATE FOLDER' })).toHaveCount(0);
        expect((JSON.parse(readFileSync(join(userData, 'settings.json'), 'utf-8')) as Record<string, unknown>).animeDownloadDir).toBe(animeDir);
    });

    test('leaves the folder free to change while the library is empty', async () => {
        const { page } = session;
        await openAnimeSettings(page);
        await expect(page.getByLabel('Anime download folder')).toBeEnabled();
        await expect(page.getByRole('button', { name: 'BROWSE' })).toBeEnabled();
        await expect(page.getByTestId('anime-manage-storage')).toBeEnabled();
        await expect(page.getByRole('button', { name: 'MIGRATE FOLDER' })).toHaveCount(0);
    });
});

test.describe('migrating the folder of the anime', () => {
    async function relaunchToMigrateTo(target: string): Promise<void> {
        const { userData } = session;
        await session.app.close();
        session = await launch(userData, {}, { PULLWAVE_STORAGE_MIGRATE_DIR: target });
    }

    function savedFolder(): unknown {
        return (JSON.parse(readFileSync(join(session.userData, 'settings.json'), 'utf-8')) as Record<string, unknown>).animeDownloadDir;
    }

    test('copies everything to the new folder, checks it, points the library and the settings to it and removes the old files', { tag: '@windows' }, async () => {
        const { animeDir } = session;
        await downloadFirstEpisode(session.page);
        const target = join(workDir, 'migrated');
        mkdirSync(target, { recursive: true });
        await relaunchToMigrateTo(target);
        const { page } = session;

        await openAnimeSettings(page);
        await page.getByTestId('anime-manage-storage').click();
        await page.getByTestId('storage-migrate-primary').click();

        await expect(page.getByTestId('storage-notice')).toHaveText(`Migrated disk "Primary Library" to "${target}" (3 files).`);
        await page.getByRole('button', { name: '← BACK' }).click();
        await expect(page.getByLabel('Anime download folder')).toHaveValue(target);
        await expect.poll(savedFolder).toBe(target);

        const folder = join(target, 'Fake Anime', 'Season 1', 'Episode 1');
        expect(readFileSync(join(folder, 'Fake Anime Episode 1.mp4'), 'utf-8')).toBe('FAKEVIDEO0123456789');
        expect(readFileSync(join(folder, 'Fake Anime Episode 1.vtt'), 'utf-8')).toBe('WEBVTT\n');
        expect(existsSync(join(folder, 'pullwave.json'))).toBe(true);
        expect(existsSync(animeDir)).toBe(false);

        await openAnimeTab(page);
        await page.getByRole('button', { name: 'LIBRARY', exact: true }).click();
        await page.getByRole('button', { name: 'OPEN SERIES: Fake Anime' }).click();
        await page.getByRole('button', { name: 'SHOW EPISODES: Fake Anime', exact: true }).click();
        await expect(page.getByText('1/3 DOWNLOADED')).toBeVisible();
        await expect(page.locator('.missing-mark')).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'PLAY: Fake Anime EP 1' })).toBeEnabled();
    });

    test('downloads the next episodes into the new folder', async () => {
        await downloadFirstEpisode(session.page);
        const target = join(workDir, 'migrated');
        mkdirSync(target, { recursive: true });
        await relaunchToMigrateTo(target);
        const { page } = session;
        await openAnimeSettings(page);
        await page.getByTestId('anime-manage-storage').click();
        await page.getByTestId('storage-migrate-primary').click();
        await expect(page.getByTestId('storage-notice')).toHaveText(`Migrated disk "Primary Library" to "${target}" (3 files).`);
        await page.getByRole('button', { name: '← BACK' }).click();

        await page.getByRole('navigation', { name: 'Anime' }).getByRole('button', { name: 'SEARCH', exact: true }).click();
        await openFirstResult(page);
        await downloadFromLibrary(page, [2]);
        await waitForDownloaded(page);

        expect(existsSync(join(target, 'Fake Anime', 'Season 1', 'Episode 2', 'Fake Anime Episode 2.mp4'))).toBe(true);
        expect(existsSync(session.animeDir)).toBe(false);
    });

    test('says so and changes nothing when the folder chosen is the current one', { tag: '@windows' }, async () => {
        const { animeDir } = session;
        await downloadFirstEpisode(session.page);
        await relaunchToMigrateTo(animeDir);
        const { page } = session;

        await openAnimeSettings(page);
        await page.getByTestId('anime-manage-storage').click();
        await page.getByTestId('storage-migrate-primary').click();

        await expect(page.getByTestId('storage-notice')).toHaveText('Choose a different folder from the current disk location.');
        await page.getByRole('button', { name: '← BACK' }).click();
        await expect(page.getByLabel('Anime download folder')).toHaveValue(animeDir);
        expect(savedFolder()).toBe(animeDir);
        expect(existsSync(join(animeDir, 'Fake Anime', 'Season 1', 'Episode 1', 'Fake Anime Episode 1.mp4'))).toBe(true);
    });

    test('says so and changes nothing when the folder chosen is inside the current one', { tag: '@windows' }, async () => {
        const { animeDir } = session;
        await downloadFirstEpisode(session.page);
        await relaunchToMigrateTo(join(animeDir, 'inner'));
        const { page } = session;

        await openAnimeSettings(page);
        await page.getByTestId('anime-manage-storage').click();
        await page.getByTestId('storage-migrate-primary').click();

        await expect(page.getByTestId('storage-notice')).toHaveText('Choose a folder outside the current disk location.');
        expect(savedFolder()).toBe(animeDir);
        expect(existsSync(join(animeDir, 'inner'))).toBe(false);
    });

    test('says so and keeps both folders as they were when a file of the new folder is in the way', { tag: '@windows' }, async () => {
        const { animeDir } = session;
        await downloadFirstEpisode(session.page);
        const target = join(workDir, 'migrated');
        const inTheWay = join(target, 'Fake Anime', 'Season 1', 'Episode 1', 'Fake Anime Episode 1.mp4');
        mkdirSync(join(inTheWay, '..'), { recursive: true });
        writeFileSync(inTheWay, 'someone else');
        await relaunchToMigrateTo(target);
        const { page } = session;

        await openAnimeSettings(page);
        await page.getByTestId('anime-manage-storage').click();
        await page.getByTestId('storage-migrate-primary').click();

        await expect(page.getByTestId('storage-notice')).toHaveText('A file with the same name already exists on the destination disk.');
        expect(readFileSync(inTheWay, 'utf-8')).toBe('someone else');
        expect(readFileSync(join(animeDir, 'Fake Anime', 'Season 1', 'Episode 1', 'Fake Anime Episode 1.mp4'), 'utf-8')).toBe('FAKEVIDEO0123456789');
        expect(savedFolder()).toBe(animeDir);
    });

    test('only changes the folder when the library is empty', async () => {
        const target = join(workDir, 'migrated');
        mkdirSync(target, { recursive: true });
        await relaunchToMigrateTo(target);
        const { page } = session;

        await openAnimeSettings(page);
        await page.getByTestId('anime-manage-storage').click();
        await page.getByTestId('storage-migrate-primary').click();

        await expect(page.getByTestId('storage-notice')).toHaveText(`Migrated disk "Primary Library" to "${target}" (0 files).`);
        await page.getByRole('button', { name: '← BACK' }).click();
        await expect(page.getByLabel('Anime download folder')).toHaveValue(target);
        await expect.poll(savedFolder).toBe(target);
    });
});

test.describe('covers', () => {
    const COVER = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

    let aniList: Server;
    let aniListUrl: string;
    let fallbackUrl: string;
    let searched: string[];
    let requests: string[][];
    let kitsuAsked: string[];
    let mode: 'ok' | 'error';
    let withoutCover: string[];
    let coverAddress: string;
    let pictureAnswers: number[];
    let picturesAsked: number;

    async function startAniList(port = 0): Promise<void> {
        aniList = createServer((request, response) => {
            if (request.method === 'GET' && request.url === '/cover.gif') {
                const status = pictureAnswers[picturesAsked] ?? 200;
                picturesAsked += 1;
                response.writeHead(status, { 'Content-Type': 'image/gif', 'Cache-Control': 'no-store' }).end(status === 200 ? Buffer.from(COVER.split(',')[1] ?? '', 'base64') : undefined);
                return;
            }
            if (request.method === 'GET') {
                kitsuAsked.push(request.url ?? '');
                response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ data: [] }));
                return;
            }
            const chunks: Buffer[] = [];
            request.on('data', (chunk: Buffer) => {
                chunks.push(chunk);
            });
            request.on('end', () => {
                const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { query: string; variables: Record<string, string> };
                if (!body.query.includes('Page(perPage: 1)')) {
                    response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ data: { Page: { pageInfo: { hasNextPage: false }, airingSchedules: [] } } }));
                    return;
                }
                const names = Object.values(body.variables);
                searched.push(...names);
                requests.push(names);
                if (mode === 'error') {
                    response.writeHead(500).end('{}');
                    return;
                }
                const data = Object.fromEntries(
                    names.map((name, index) => {
                        return [`a${String(index)}`, { media: withoutCover.includes(name) ? [] : [{ coverImage: { large: coverAddress } }] }];
                    })
                );
                response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ data }));
            });
        });
        await new Promise<void>((resolveListening) => {
            aniList.listen(port, '127.0.0.1', resolveListening);
        });
        aniListUrl = `http://127.0.0.1:${(aniList.address() as AddressInfo).port}/graphql`;
        fallbackUrl = `http://127.0.0.1:${(aniList.address() as AddressInfo).port}`;
    }

    async function stopAniList(): Promise<void> {
        aniList.closeAllConnections();
        await new Promise<void>((resolveClosed) => {
            aniList.close(() => {
                resolveClosed();
            });
        });
    }

    async function relaunchWithAniList(): Promise<Page> {
        await session.app.close();
        session = await launch(join(workDir, 'user-data'), {}, { PULLWAVE_ANILIST_URL: aniListUrl, PULLWAVE_COVER_FALLBACK_URL: fallbackUrl });
        return session.page;
    }

    test.beforeEach(async () => {
        searched = [];
        requests = [];
        kitsuAsked = [];
        mode = 'ok';
        withoutCover = ['Fake Anime 2'];
        coverAddress = COVER;
        pictureAnswers = [];
        picturesAsked = 0;
        await startAniList();
        await relaunchWithAniList();
    });

    test.afterEach(async () => {
        await stopAniList().catch(() => {return undefined});
    });

    test('shows the cover of each result, found by its title, and says so when there is none', async () => {
        const { page } = session;
        await openAnimeTab(page);
        await search(page, 'fake');
        await expect(page.getByRole('button', { name: 'OPEN: Fake Anime', exact: true })).toBeVisible();

        const cards = page.getByRole('listitem');
        await expect(cards.nth(0).locator('img.cover')).toHaveAttribute('src', COVER);
        await expect(cards.nth(1).locator('.cover--none')).toHaveText('COVER NOT FOUND');
        await expect(cards.nth(1).locator('img')).toHaveCount(0);
        expect([...searched].sort()).toEqual(['Fake Anime', 'Fake Anime 2']);
        expect(requests.map((names) => {
            return [...names].sort();
        })).toEqual([['Fake Anime', 'Fake Anime 2']]);
        expect(kitsuAsked).toEqual(['/kitsu/anime?filter%5Btext%5D=Fake+Anime+2&page%5Blimit%5D=5&fields%5Banime%5D=canonicalTitle%2Ctitles%2CabbreviatedTitles%2CposterImage']);
    });

    test('asks for the picture of a cover again by itself when it fails while it loads, and shows it', async () => {
        const { page } = session;
        coverAddress = `${fallbackUrl}/cover.gif`;
        pictureAnswers = [503, 200];
        await openAnimeTab(page);
        await search(page, 'fake');

        const card = page.getByRole('listitem').nth(0);
        await expect(card.locator('.cover--none')).toHaveText('COVER NOT FOUND');
        await expect(card.locator('img.cover')).toHaveAttribute('src', coverAddress);
        await expect
            .poll(() => {
                return card.locator('img.cover').evaluate((picture) => {
                    return (picture as HTMLImageElement).naturalWidth;
                });
            })
            .toBe(1);
        expect(picturesAsked).toBe(2);
    });

    test('says there is no cover when its picture fails twice, and does not ask for it again', async () => {
        const { page } = session;
        coverAddress = `${fallbackUrl}/cover.gif`;
        pictureAnswers = [503, 503];
        await openAnimeTab(page);
        await search(page, 'fake');

        await expect
            .poll(() => {
                return picturesAsked;
            })
            .toBe(2);
        await expect(page.getByRole('listitem').nth(0).locator('.cover--none')).toHaveText('COVER NOT FOUND');
        await page.waitForTimeout(3000);
        expect(picturesAsked).toBe(2);
    });

    test('shows the covers in the library and in the history too, without asking for them again', async () => {
        const { page } = session;
        await downloadFirstEpisode(page);
        await expect.poll(() => {
            return searched.includes('Fake Anime') && searched.includes('Fake Anime 2');
        }).toBe(true);
        await page.waitForTimeout(2500);
        const asks = searched.length;

        await page.getByRole('button', { name: 'LIBRARY', exact: true }).click();
        await expect(page.getByTestId('anime-card').locator('img.cover')).toHaveAttribute('src', COVER);
        await page.getByRole('navigation', { name: 'Anime' }).getByRole('button', { name: 'HISTORY', exact: true }).click();
        await expect(page.getByRole('region', { name: 'Anime history' }).locator('img.cover')).toHaveAttribute('src', COVER);
        expect(searched.length).toBe(asks);
    });

    test('keeps the covers on the disk: they are there, without asking, when the app is opened again with no network', async () => {
        const { page } = session;
        await openAnimeTab(page);
        await search(page, 'fake');
        await expect(page.getByRole('listitem').nth(0).locator('img.cover')).toHaveAttribute('src', COVER);
        await expect(page.getByRole('listitem').nth(1).locator('.cover--none')).toHaveText('COVER NOT FOUND');
        const asks = searched.length;
        await stopAniList();

        const reopened = await relaunchWithAniList();
        await openAnimeTab(reopened);
        await search(reopened, 'fake');

        await expect(reopened.getByRole('listitem').nth(0).locator('img.cover')).toHaveAttribute('src', COVER);
        await expect(reopened.getByRole('listitem').nth(1).locator('.cover--none')).toHaveText('COVER NOT FOUND');
        expect(searched.length).toBe(asks);
    });

    test('shows, for a series whose first season has no cover, the cover of the next season on its card, and none in the hero of its screen', async () => {
        const { page } = session;
        withoutCover = ['Fake Anime'];
        await openAnimeTab(page);
        await openFirstResult(page);
        await confirmAdd(page);
        await page.getByRole('button', { name: 'VIEW IN LIBRARY', exact: true }).click();
        await page.getByRole('navigation', { name: 'Anime' }).getByRole('button', { name: 'SEARCH', exact: true }).click();
        await page.getByRole('button', { name: 'OPEN: Fake Anime 2', exact: true }).click();
        await openAddDialog(page);
        await page.getByRole('textbox', { name: 'Series' }).fill('Fake Anime');
        await page.getByRole('spinbutton', { name: 'Order' }).fill('2');
        await addDialog(page).getByRole('button', { name: 'CONFIRM' }).click();
        await expect(addDialog(page)).toBeHidden();

        await page.getByRole('navigation', { name: 'Anime' }).getByRole('button', { name: 'LIBRARY', exact: true }).click();
        const card = page.getByTestId('anime-card');
        await expect(card).toHaveCount(1);
        await expect(card.getByText('2 SEASONS')).toBeVisible();
        await expect(card.locator('img.cover')).toHaveAttribute('src', COVER);
        await expect(card.getByText('COVER NOT FOUND')).toHaveCount(0);
        expect(searched).toContain('Fake Anime');
        expect(searched).toContain('Fake Anime 2');

        await card.getByRole('button', { name: 'OPEN SERIES: Fake Anime' }).click();
        const view = page.getByTestId('series-view');
        await expect(view).toHaveClass(/series--overview/);
        await expect(view.locator('.detail__art')).toHaveCount(0);
        await expect(view.locator('img.cover')).toHaveCount(1);
        const seasons = page.getByTestId('anime-season-cover');
        await expect(seasons).toHaveCount(2);
        await expect(seasons.nth(0).locator('.cover--none')).toHaveText('COVER NOT FOUND');
        await expect(seasons.nth(1).locator('img.cover')).toHaveAttribute('src', COVER);
    });

    test('says the cover was not found when AniList fails, and asks again the next time the card is shown', async () => {
        const { page } = session;
        mode = 'error';
        await openAnimeTab(page);
        await search(page, 'fake');
        await expect(page.getByRole('listitem').nth(0).locator('.cover--none')).toHaveText('COVER NOT FOUND');
        await expect(page.getByRole('listitem').nth(1).locator('.cover--none')).toHaveText('COVER NOT FOUND');

        mode = 'ok';
        const subNav = page.getByRole('navigation', { name: 'Anime' });
        await subNav.getByRole('button', { name: 'LIBRARY', exact: true }).click();
        await subNav.getByRole('button', { name: 'SEARCH', exact: true }).click();

        await expect(page.getByRole('listitem').nth(0).locator('img.cover')).toHaveAttribute('src', COVER, { timeout: 15000 });
    });
});

test.describe('watching without downloading', () => {
    const REFERER = 'https://embed.example/';
    const FFMPEG = join(ROOT, 'resources', 'bin', `ffmpeg${EXE}`);
    test.skip(!existsSync(FFMPEG), 'needs the bundled ffmpeg to make a video: run `npm run fetch-binaries`');

    interface Seen {
        path: string;
        referer: string | undefined;
        origin: string | undefined;
        userAgent: string | undefined;
    }

    let hlsDir: string;
    let server: Server;
    let baseUrl: string;
    let seen: Seen[];

    test.beforeAll(async () => {
        hlsDir = mkdtempSync(join(tmpdir(), 'pullwave-hls-'));
        execFileSync(
            FFMPEG,
            ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=8:size=160x120:rate=10', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=8', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-force_key_frames', 'expr:gte(t,n_forced*2)', '-c:a', 'aac', '-f', 'hls', '-hls_time', '2', '-hls_playlist_type', 'vod', '-hls_segment_filename', join(hlsDir, 'seg%d.ts'), join(hlsDir, 'index.m3u8')]
        );
        execFileSync(FFMPEG, ['-y', '-loglevel', 'error', '-i', join(hlsDir, 'index.m3u8'), '-c', 'copy', '-movflags', '+faststart', join(hlsDir, 'whole.mp4')]);
        writeFileSync(join(hlsDir, 'en.vtt'), 'WEBVTT\n\n00:00.000 --> 00:08.000\nHello from the stream\n');
        writeFileSync(join(hlsDir, 'pt.vtt'), 'WEBVTT\n\n00:00.000 --> 00:08.000\nOla do stream\n');
        writeFileSync(join(hlsDir, 'es.vtt'), 'WEBVTT\n\n00:00.000 --> 00:08.000\nHola del stream\n');
        writeFileSync(join(hlsDir, 'ar.vtt'), 'WEBVTT\n\n00:00.000 --> 00:08.000\nمرحبا من البث\n');
        writeFileSync(join(hlsDir, 'hidden.m3u8'), readFileSync(join(hlsDir, 'index.m3u8'), 'utf-8').replace(/seg(\d+)\.ts/g, 'hseg$1.ts.jpg'));
        readdirSync(hlsDir)
            .filter((name) => {
                return /^seg\d+\.ts$/.test(name);
            })
            .forEach((name) => {
                writeFileSync(join(hlsDir, `h${name}.jpg`), hiddenSegment(readFileSync(join(hlsDir, name))));
            });
        seen = [];
        server = createServer((request, response) => {
            const path = (request.url ?? '/').split('?')[0] ?? '/';
            seen.push({ path, referer: request.headers.referer, origin: request.headers.origin, userAgent: request.headers['user-agent'] });
            const file = join(hlsDir, path.replace(/^\//, ''));
            if (request.headers.referer !== REFERER || !existsSync(file)) {
                response.writeHead(request.headers.referer !== REFERER ? 403 : 404).end();
                return;
            }
            const types: Record<string, string> = { '.m3u8': 'application/vnd.apple.mpegurl', '.ts': 'video/mp2t', '.vtt': 'text/vtt', '.jpg': 'image/jpeg', '.mp4': 'video/mp4' };
            const extension = path.slice(path.lastIndexOf('.'));
            response.writeHead(200, { 'Content-Type': types[extension] ?? 'application/octet-stream' }).end(readFileSync(file));
        });
        await new Promise<void>((resolveListening) => {
            server.listen(0, '127.0.0.1', resolveListening);
        });
        baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });

    test.afterAll(async () => {
        await new Promise<void>((resolveClosed) => {
            server.close(() => {
                resolveClosed();
            });
        });
        rmSync(hlsDir, { recursive: true, force: true });
    });

    test.beforeEach(() => {
        seen.length = 0;
        const history = join(session.userData, 'anime', 'history');
        mkdirSync(history, { recursive: true });
        writeFileSync(join(history, 'stream-url'), `${baseUrl}/index.m3u8`);
        writeFileSync(join(history, 'stream-subtitles'), `${baseUrl}/en.vtt`);
    });

    async function watchEpisode(page: Page, episode: string): Promise<void> {
        await openAnimeTab(page);
        await openFirstResult(page);
        await page.getByRole('button', { name: `EP ${episode}`, exact: true }).click();
    }

    test('plays an episode that the source gives as one file', { tag: '@windows' }, async () => {
        const { page, userData } = session;
        writeFileSync(join(userData, 'anime', 'history', 'stream-url'), `${baseUrl}/whole.mp4`);
        await watchEpisode(page, '1');
        const dialog = page.getByRole('dialog', { name: 'Fake Anime · EP 1' });
        await expect.poll(async () => {
            return dialog.locator('video').evaluate((video: HTMLVideoElement) => {
                return [video.videoWidth, video.videoHeight, video.currentTime > 0.5, video.textTracks.length];
            });
        }, { timeout: 20000 }).toEqual([160, 120, true, 1]);
        await expect(dialog.getByRole('alert')).toHaveCount(0);
        expect(seen.filter((request) => {
            return request.path === '/whole.mp4';
        })[0]).toMatchObject({ referer: REFERER });
    });

    test('plays an episode whose segments are hidden behind a picture', async () => {
        const { page, userData } = session;
        expect(HIDING_PICTURE).toHaveLength(70);
        writeFileSync(join(userData, 'anime', 'history', 'stream-url'), `${baseUrl}/hidden.m3u8`);
        await watchEpisode(page, '1');
        const dialog = page.getByRole('dialog', { name: 'Fake Anime · EP 1' });
        const video = dialog.locator('video');
        await expect(video).toBeVisible();

        await expect.poll(() => {
            return video.evaluate((element: HTMLVideoElement) => {
                return element.currentTime;
            });
        }, { timeout: 30000 }).toBeGreaterThan(0.5);
        await expect(dialog.getByRole('alert')).toHaveCount(0);
        expect(
            seen.some((request) => {
                return request.path.endsWith('.ts.jpg');
            })
        ).toBe(true);
    });

    for (const way of ['by itself when the count is over', 'at once with PLAY NOW']) {
        test(`plays the next episode ${way}, in the same stage, so a viewer in fullscreen stays in it @resize`, async () => {
            const { page } = session;
            const fullscreenOf = async (): Promise<string | null> => {
                return page.evaluate(() => {
                    return document.fullscreenElement === null ? null : document.fullscreenElement.className;
                });
            };
            const markOfStage = (): Promise<string> => {
                return page.evaluate(() => {
                    const stage = document.fullscreenElement as HTMLElement & { pullwaveMark?: string };
                    stage.pullwaveMark = stage.pullwaveMark ?? 'same stage';
                    return stage.pullwaveMark;
                });
            };
            await watchEpisode(page, '1');
            const dialog = page.getByRole('dialog', { name: 'Fake Anime · EP 1' });
            await expect(dialog.locator('video')).toBeVisible();
            await dialog.getByRole('button', { name: 'Fullscreen' }).click();
            await expect.poll(fullscreenOf).toBe('player__stage');
            expect(await markOfStage()).toBe('same stage');

            await dialog.locator('video').evaluate((video) => {
                video.dispatchEvent(new Event('ended'));
            });
            const panel = dialog.getByRole('region', { name: 'NEXT EPISODE' });
            await expect(panel).toBeVisible();
            await expect(panel).toContainText('Fake Anime · EP 2');
            if (way.endsWith('PLAY NOW')) {
                await panel.getByRole('button', { name: 'PLAY NOW' }).click();
            }
            const second = page.getByRole('dialog', { name: 'Fake Anime · EP 2' });
            await expect(second).toBeVisible({ timeout: 20000 });
            await expect(second.locator('video')).toBeVisible();

            expect(await fullscreenOf()).toBe('player__stage');
            expect(await markOfStage()).toBe('same stage');
            await expect(second.locator('.player__stage video')).toHaveCount(1);
            await expect(second.locator('.player__stage').getByRole('button', { name: 'Fullscreen' })).toBeVisible();

            await second.getByRole('button', { name: 'Fullscreen' }).click();
            await expect.poll(fullscreenOf).toBeNull();
        });
    }

    test('offers every language the source lists, shows the one ani-cli picked, and only the one that is chosen', async () => {
        const { page, userData } = session;
        writeFileSync(
            join(userData, 'anime', 'history', 'stream-subtitle-list'),
            [
                `{"lang":"en","label":"Arabic","default":false,"src":"${baseUrl}/ar.vtt"}`,
                `{"lang":"en","label":"English","default":true,"src":"${baseUrl}/en.vtt"}`,
                `{"lang":"en","label":"Portuguese (- Portuguese(Brazil))","default":false,"src":"${baseUrl}/pt.vtt"}`,
                `{"lang":"en","label":"Spanish (- Spanish(Latin America))","default":false,"src":"${baseUrl}/es.vtt"}`
            ].join('\n')
        );
        await watchEpisode(page, '1');
        const dialog = page.getByRole('dialog', { name: 'Fake Anime · EP 1' });
        await expect(dialog.locator('video')).toBeVisible();
        await dialog.getByRole('button', { name: 'Settings' }).click();
        const menu = dialog.getByRole('combobox', { name: 'Subtitles' });

        await expect(menu.locator('option')).toHaveText(['Off', 'English', 'Arabic', 'Portuguese (Brazil)', 'Spanish (Latin America)']);
        await expect(menu).toHaveValue('stream-2');
        const modes = (): Promise<Array<[string, string]>> => {
            return dialog.locator('video').evaluate((video) => {
                return Array.from((video as HTMLVideoElement).textTracks).map((track) => {
                    return [track.label, track.mode] as [string, string];
                });
            });
        };
        const showing = async (): Promise<string[]> => {
            return (await modes())
                .filter(([, mode]) => {
                    return mode === 'showing';
                })
                .map(([label]) => {
                    return label;
                });
        };
        await expect.poll(showing).toEqual(['English']);

        await menu.selectOption({ label: 'Portuguese (Brazil)' });

        await expect(menu).toHaveValue('stream-3');
        await expect.poll(showing).toEqual(['Portuguese (- Portuguese(Brazil))']);
        await expect.poll(() => {
            return seen.some((entry) => {
                return entry.path === '/pt.vtt' && entry.referer === REFERER;
            });
        }).toBe(true);

        await dialog.locator('video').evaluate((video) => {
            const arabic = Array.from((video as HTMLVideoElement).textTracks).find((track) => {
                return track.label === 'Arabic';
            });
            if (arabic) {
                arabic.mode = 'showing';
            }
        });
        await expect.poll(showing).toEqual(['Portuguese (- Portuguese(Brazil))']);

        await menu.selectOption('off');
        await expect.poll(showing).toEqual([]);
        await menu.selectOption({ label: 'Spanish (Latin America)' });
        await expect.poll(showing).toEqual(['Spanish (- Spanish(Latin America))']);
    });

    test('checks a downloaded episode for subtitles the source offers and saves only the ones it does not have', { tag: '@windows' }, async () => {
        const { page, animeDir, userData } = session;
        await downloadFirstEpisode(page);
        const folder = join(animeDir, 'Fake Anime', 'Season 1', 'Episode 1');
        writeFileSync(
            join(userData, 'anime', 'history', 'stream-subtitle-list'),
            [
                `{"lang":"en","label":"English","src":"${baseUrl}/en.vtt","default":true}`,
                `{"lang":"pt","label":"Portuguese","src":"${baseUrl}/pt.vtt"}`,
                `{"lang":"es","label":"Spanish","src":"${baseUrl}/es.vtt"}`
            ].join('\n')
        );
        await page.getByRole('button', { name: 'LIBRARY', exact: true }).click();
        await page.getByRole('button', { name: 'OPEN SERIES: Fake Anime' }).click();
        await page.getByRole('button', { name: 'SHOW EPISODES: Fake Anime', exact: true }).click();
        await page.getByRole('button', { name: 'PLAY: Fake Anime EP 1' }).click();
        const dialog = page.getByRole('dialog', { name: 'Fake Anime · EP 1' });
        await expect(dialog).toBeVisible();
        await expect(dialog.getByRole('combobox', { name: 'Subtitles' })).toHaveCount(0);
        await dialog.getByRole('button', { name: 'Settings' }).click();
        await expect(dialog.getByRole('combobox', { name: 'Subtitles' })).toBeVisible();

        await expect(dialog.getByRole('combobox', { name: 'Subtitle color' })).toHaveCount(0);
        await expect(dialog.getByRole('combobox', { name: 'Subtitle background' })).toHaveCount(0);
        const cueStyle = await page.evaluate(() => {
            const rule = Array.from(document.styleSheets).flatMap((sheet) => {
                return Array.from(sheet.cssRules);
            }).find((candidate) => {
                return candidate instanceof CSSStyleRule && candidate.selectorText === '.player__video::cue';
            });
            const { style } = rule as CSSStyleRule;
            return {
                color: style.getPropertyValue('color'),
                background: style.getPropertyValue('background-color'),
                weight: style.getPropertyValue('font-weight'),
                family: style.getPropertyValue('font-family'),
                shadowLayers: style.getPropertyValue('text-shadow').split(/,\s*(?![^(]*\))/).length
            };
        });
        expect(cueStyle).toEqual({
            color: 'rgb(246, 233, 255)',
            background: 'transparent',
            weight: '700',
            family: 'Verdana, "DejaVu Sans", "Open Sans", sans-serif',
            shadowLayers: 17
        });
        await expect(dialog.locator('video')).toHaveCSS('--subtitle-scale', '1');

        const manager = await openSubtitleManager(dialog);
        await manager.getByRole('button', { name: 'CHECK SUBTITLES' }).click();
        await expect(page.locator('.toast--info .toast__message', { hasText: 'NEW SUBTITLES' })).toHaveText('NEW SUBTITLES ADDED (3): English, Portuguese, Spanish');
        await expect(manager.getByRole('button', { name: 'CHECK SUBTITLES' })).toBeEnabled();
        expect(readFileSync(join(folder, 'Fake Anime Episode 1.subtitle-English.vtt'), 'utf-8')).toContain('Hello from the stream');
        expect(readFileSync(join(folder, 'Fake Anime Episode 1.subtitle-Portuguese.vtt'), 'utf-8')).toContain('Ola do stream');
        expect(readFileSync(join(folder, 'Fake Anime Episode 1.subtitle-Spanish.vtt'), 'utf-8')).toContain('Hola del stream');
        expect(
            seen.filter((entry) => {
                return entry.path.endsWith('.vtt');
            }).map((entry) => {
                return [entry.path, entry.referer];
            })
        ).toEqual([
            ['/en.vtt', REFERER],
            ['/pt.vtt', REFERER],
            ['/es.vtt', REFERER]
        ]);
        await openPlayerSettingsAfter(manager, dialog);
        const options = await dialog.getByRole('combobox', { name: 'Subtitles' }).locator('option').allTextContents();
        expect(options).toEqual(expect.arrayContaining(['English', 'Portuguese', 'Spanish']));

        const asked = seen.length;
        await (await openSubtitleManager(dialog)).getByRole('button', { name: 'CHECK SUBTITLES' }).click();
        await expect(page.locator('.toast--info .toast__message', { hasText: 'NO NEW SUBTITLES' })).toHaveText('NO NEW SUBTITLES: THE SOURCE OFFERS NO OTHERS.');
        expect(
            seen.slice(asked).filter((entry) => {
                return entry.path.endsWith('.vtt');
            })
        ).toEqual([]);
    });

    test('shows the names of the subtitles clean, and keeps the names of their files as the source wrote them', { tag: '@windows' }, async () => {
        const { page, animeDir, userData } = session;
        await downloadFirstEpisode(page);
        const folder = join(animeDir, 'Fake Anime', 'Season 1', 'Episode 1');
        writeFileSync(
            join(userData, 'anime', 'history', 'stream-subtitle-list'),
            [
                `{"lang":"pt","label":"Portuguese (- Portuguese(Brazil))","src":"${baseUrl}/pt.vtt"}`,
                `{"lang":"es","label":"Spanish (- Spanish(Latin America))","src":"${baseUrl}/es.vtt"}`
            ].join('\n')
        );
        await page.getByRole('button', { name: 'LIBRARY', exact: true }).click();
        await page.getByRole('button', { name: 'OPEN SERIES: Fake Anime' }).click();
        await page.getByRole('button', { name: 'SHOW EPISODES: Fake Anime', exact: true }).click();
        await page.getByRole('button', { name: 'PLAY: Fake Anime EP 1' }).click();
        const dialog = page.getByRole('dialog', { name: 'Fake Anime · EP 1' });
        const manager = await openSubtitleManager(dialog);
        await manager.getByRole('button', { name: 'CHECK SUBTITLES' }).click();

        await expect(page.locator('.toast--info .toast__message', { hasText: 'NEW SUBTITLES' })).toHaveText('NEW SUBTITLES ADDED (2): Portuguese (Brazil), Spanish (Latin America)');
        await openPlayerSettingsAfter(manager, dialog);
        const options = await dialog.getByRole('combobox', { name: 'Subtitles' }).locator('option').allTextContents();
        expect(options).toEqual(expect.arrayContaining(['Portuguese (Brazil)', 'Spanish (Latin America)']));
        expect(options.some((name) => {
            return name.includes('(- ');
        })).toBe(false);
        expect(existsSync(join(folder, 'Fake Anime Episode 1.subtitle-Portuguese (- Portuguese(Brazil)).vtt'))).toBe(true);
        expect(existsSync(join(folder, 'Fake Anime Episode 1.subtitle-Spanish (- Spanish(Latin America)).vtt'))).toBe(true);
    });

    test('has the subtitle buttons in a window opened from the gear of the player, not in the header, and the window goes with the stage to fullscreen', async () => {
        const { page } = session;
        await downloadFirstEpisode(page);
        await page.getByRole('button', { name: 'LIBRARY', exact: true }).click();
        await page.getByRole('button', { name: 'OPEN SERIES: Fake Anime' }).click();
        await page.getByRole('button', { name: 'SHOW EPISODES: Fake Anime', exact: true }).click();
        await page.getByRole('button', { name: 'PLAY: Fake Anime EP 1' }).click();
        const dialog = page.getByRole('dialog', { name: 'Fake Anime · EP 1' });
        await expect(dialog).toBeVisible();
        for (const name of ['LOAD SUBTITLE', 'CHECK SUBTITLES', 'TRANSLATE SUBTITLE', 'CREATE SUBTITLE']) {
            await expect(dialog.getByRole('button', { name })).toHaveCount(0);
        }
        await expect(page.getByRole('dialog', { name: 'Manage subtitles' })).toHaveCount(0);

        const manager = await openSubtitleManager(dialog);
        await expect(dialog.getByRole('dialog', { name: 'Settings' })).toHaveCount(0);
        for (const name of ['LOAD SUBTITLE', 'CHECK SUBTITLES']) {
            await expect(manager.getByRole('button', { name })).toBeVisible();
        }
        await expect(manager.getByRole('combobox')).toHaveCount(0);
        await expect(manager.getByRole('group', { name: 'Subtitle size' })).toHaveCount(0);
        const insideStage = await manager.evaluate((element) => {
            return document.querySelector('video')?.parentElement?.contains(element) ?? false;
        });
        expect(insideStage).toBe(true);

        await page.keyboard.press('Escape');
        await expect(manager).toBeHidden();
        await expect(dialog).toBeVisible();

        await expect(dialog.locator('video')).toHaveCSS('--subtitle-scale', '1');
        await dialog.getByRole('button', { name: 'Settings' }).click();
        await dialog.getByRole('button', { name: 'Larger subtitles' }).click();
        await expect(dialog.locator('video')).not.toHaveCSS('--subtitle-scale', '1');
    });

    test('adjusts subtitle timing live with Settings controls and G/H shortcuts, without persisting across sessions', async () => {
        const { page, animeDir } = session;
        await downloadFirstEpisode(page);
        const episodeDir = join(animeDir, 'Fake Anime', 'Season 1', 'Episode 1');
        const videoPath = join(episodeDir, 'Fake Anime Episode 1.mp4');
        execFileSync(FFMPEG, ['-hide_banner', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=duration=8:size=64x64:rate=10', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-an', videoPath], { stdio: 'pipe' });
        const subtitlePath = join(episodeDir, 'Fake Anime Episode 1.vtt');
        const originalVtt = 'WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nFirst line\n\n00:00:05.000 --> 00:00:07.000\nSecond line\n';
        writeFileSync(subtitlePath, originalVtt);

        await page.getByRole('button', { name: 'LIBRARY', exact: true }).click();
        await page.getByRole('button', { name: 'OPEN SERIES: Fake Anime' }).click();
        await page.getByRole('button', { name: 'SHOW EPISODES: Fake Anime', exact: true }).click();
        await page.getByRole('button', { name: 'PLAY: Fake Anime EP 1' }).click();
        const dialog = page.getByRole('dialog', { name: 'Fake Anime · EP 1' });
        await expect(dialog).toBeVisible();

        const readCueTimings = async (): Promise<Array<[number, number]>> => {
            return dialog.locator('video').evaluate((video: HTMLVideoElement) => {
                const active = Array.from(video.textTracks).find((track) => {
                    return track.mode === 'showing';
                });
                if (!active || !active.cues) {
                    return [];
                }
                return Array.from(active.cues).map((cue) => {
                    return [Math.round(cue.startTime * 1000) / 1000, Math.round(cue.endTime * 1000) / 1000];
                });
            });
        };

        await expect.poll(readCueTimings).toEqual([
            [1, 3],
            [5, 7]
        ]);

        await dialog.getByRole('button', { name: 'Settings' }).click();
        const sizeGroup = dialog.getByRole('group', { name: 'Subtitle size' });
        const timing = dialog.getByRole('group', { name: 'Subtitle timing' });
        await expect(timing).toContainText('0.0s');
        await expect(timing.getByRole('button', { name: 'Reset subtitle timing' })).toBeDisabled();

        const smallerBox = await sizeGroup.getByRole('button', { name: 'Smaller subtitles' }).boundingBox();
        const largerBox = await sizeGroup.getByRole('button', { name: 'Larger subtitles' }).boundingBox();
        const resetBox = await timing.getByRole('button', { name: 'Reset subtitle timing' }).boundingBox();
        const earlierBox = await timing.getByRole('button', { name: 'Show subtitles earlier' }).boundingBox();
        const laterBox = await timing.getByRole('button', { name: 'Show subtitles later' }).boundingBox();
        expect(smallerBox).not.toBeNull();
        expect(largerBox).not.toBeNull();
        expect(resetBox).not.toBeNull();
        expect(earlierBox).not.toBeNull();
        expect(laterBox).not.toBeNull();
        expect(resetBox!.x + resetBox!.width).toBeLessThanOrEqual(earlierBox!.x);
        expect(Math.abs(earlierBox!.x - smallerBox!.x)).toBeLessThanOrEqual(1);
        expect(Math.abs(earlierBox!.width - smallerBox!.width)).toBeLessThanOrEqual(1);
        expect(Math.abs(laterBox!.x - largerBox!.x)).toBeLessThanOrEqual(1);
        expect(Math.abs(laterBox!.width - largerBox!.width)).toBeLessThanOrEqual(1);

        await timing.getByRole('button', { name: 'Show subtitles later' }).click();
        await timing.getByRole('button', { name: 'Show subtitles later' }).click();
        await expect(timing).toContainText('+0.2s');
        await expect.poll(readCueTimings).toEqual([
            [1.2, 3.2],
            [5.2, 7.2]
        ]);

        await timing.getByRole('button', { name: 'Show subtitles earlier' }).click();
        await expect(timing).toContainText('+0.1s');
        await expect.poll(readCueTimings).toEqual([
            [1.1, 3.1],
            [5.1, 7.1]
        ]);

        await dialog.getByRole('combobox', { name: 'Subtitles' }).selectOption('off');
        await expect(timing.getByRole('button', { name: 'Show subtitles earlier' })).toBeDisabled();
        await expect(timing.getByRole('button', { name: 'Show subtitles later' })).toBeDisabled();
        await expect(timing.getByRole('button', { name: 'Reset subtitle timing' })).toBeDisabled();
        await dialog.getByRole('combobox', { name: 'Subtitles' }).selectOption('default');
        await expect(timing).toContainText('0.0s');
        await expect.poll(readCueTimings).toEqual([
            [1, 3],
            [5, 7]
        ]);

        await timing.getByRole('button', { name: 'Show subtitles later' }).click();
        await expect(timing).toContainText('+0.1s');
        await timing.getByRole('button', { name: 'Reset subtitle timing' }).click();
        await expect(timing).toContainText('0.0s');
        await expect.poll(readCueTimings).toEqual([
            [1, 3],
            [5, 7]
        ]);

        await dialog.getByRole('button', { name: 'Settings' }).click();

        const readActiveCueTexts = async (): Promise<string[]> => {
            return dialog.locator('video').evaluate((video: HTMLVideoElement) => {
                const active = Array.from(video.textTracks).find((track) => {
                    return track.mode === 'showing';
                });
                if (!active || !active.activeCues) {
                    return [];
                }
                return Array.from(active.activeCues).map((cue) => {
                    return (cue as VTTCue).text;
                });
            });
        };

        await dialog.locator('video').evaluate((video: HTMLVideoElement) => {
            video.pause();
            video.currentTime = 1.05;
        });
        await expect.poll(readActiveCueTexts).toEqual(['First line']);

        await page.keyboard.press('h');
        await page.keyboard.press('h');
        await expect(dialog.getByTestId('player-subtitle-offset')).toHaveText('Subtitles +0.2s');
        await expect.poll(readCueTimings).toEqual([
            [1.2, 3.2],
            [5.2, 7.2]
        ]);
        await expect.poll(readActiveCueTexts).toEqual([]);

        await page.keyboard.press('g');
        await page.keyboard.press('g');
        await page.keyboard.press('g');
        await expect(dialog.getByTestId('player-subtitle-offset')).toHaveText('Subtitles -0.1s');
        await expect.poll(readCueTimings).toEqual([
            [0.9, 2.9],
            [4.9, 6.9]
        ]);
        await expect.poll(readActiveCueTexts).toEqual(['First line']);

        await dialog.getByRole('button', { name: 'CLOSE' }).click();
        await expect(dialog).toBeHidden();
        await page.getByRole('button', { name: 'PLAY: Fake Anime EP 1' }).click();
        await expect(dialog).toBeVisible();
        await expect.poll(readCueTimings).toEqual([
            [1, 3],
            [5, 7]
        ]);
        await dialog.getByRole('button', { name: 'Settings' }).click();
        await expect(dialog.getByRole('group', { name: 'Subtitle timing' })).toContainText('0.0s');
        expect(readFileSync(subtitlePath, 'utf-8')).toBe(originalVtt);
    });

    test('says so when the source offers no subtitles for the episode that was checked', async () => {
        const { page } = session;
        await downloadFirstEpisode(page);
        await page.getByRole('button', { name: 'LIBRARY', exact: true }).click();
        await page.getByRole('button', { name: 'OPEN SERIES: Fake Anime' }).click();
        await page.getByRole('button', { name: 'SHOW EPISODES: Fake Anime', exact: true }).click();
        await page.getByRole('button', { name: 'PLAY: Fake Anime EP 1' }).click();
        const dialog = page.getByRole('dialog', { name: 'Fake Anime · EP 1' });
        const manager = await openSubtitleManager(dialog);
        await manager.getByRole('button', { name: 'CHECK SUBTITLES' }).click();
        const toast = page.locator('.toast--info').filter({ hasText: 'NO NEW SUBTITLES' });
        await expect(toast.locator('.toast__message')).toHaveText('NO NEW SUBTITLES: THE SOURCE OFFERS NO OTHERS.');
        expect(await dialog.locator('.toast').count()).toBe(0);
        await expect(toast).toBeHidden({ timeout: 8000 });
    });

    test('plays the episode without downloading it, through the app', { tag: '@windows' }, async () => {
        const { page, animeDir, userData } = session;
        await watchEpisode(page, '2');

        const dialog = page.getByRole('dialog', { name: 'Fake Anime · EP 2' });
        await expect(dialog).toBeVisible();
        await expect.poll(async () => {
            return dialog.locator('video').evaluate((video: HTMLVideoElement) => {
                return video.readyState >= 3 ? video.duration : 0;
            });
        }, { timeout: 20000 }).toBeGreaterThan(7);

        const played = await dialog.locator('video').evaluate(async (video: HTMLVideoElement) => {
            await new Promise((resolveWaiting) => {
                setTimeout(resolveWaiting, 1500);
            });
            return { time: video.currentTime, width: video.videoWidth, height: video.videoHeight, error: video.error?.code ?? null, tracks: video.textTracks.length };
        });
        expect(played.time).toBeGreaterThan(0.5);
        expect(played).toMatchObject({ width: 160, height: 120, error: null, tracks: 1 });

        expect(seen.length).toBeGreaterThan(2);
        seen.forEach((request) => {
            expect(request.referer).toBe(REFERER);
            expect(request.origin).toBe('https://embed.example');
            expect(request.userAgent).toContain('Chrome/124.0.0.0');
        });
        expect(seen.map((request) => {
            return request.path;
        })).toEqual(expect.arrayContaining(['/index.m3u8', '/seg0.ts', '/en.vtt']));

        expect(readFileSync(join(userData, 'anime', 'history', 'calls.log'), 'utf-8').trim().split('\n').at(-1)).toBe('sub | -S 1 -e 2 -q best fake');
        expect(readFileSync(join(userData, 'anime', 'history', 'players.log'), 'utf-8').trim().split('\n').at(-1)).toBe('debug');
        expect(existsSync(animeDir) ? readdirSync(animeDir) : []).toEqual([]);
    });

    async function waitUntilPlayable(dialog: Locator): Promise<void> {
        await expect.poll(async () => {
            return Number(await dialog.getByRole('slider', { name: 'Seek' }).getAttribute('max'));
        }, { timeout: 20000 }).toBeGreaterThan(5);
        await dialog.locator('video').evaluate((element: HTMLVideoElement) => {
            element.pause();
        });
    }

    for (const playlist of ['index.m3u8', 'hidden.m3u8']) {
        test(`shows above the time under the mouse a frame of that second of the stream (${playlist})`, async () => {
            const { page, userData } = session;
            writeFileSync(join(userData, 'anime', 'history', 'stream-url'), `${baseUrl}/${playlist}`);
            await watchEpisode(page, '1');
            const dialog = page.getByRole('dialog', { name: 'Fake Anime · EP 1' });
            await waitUntilPlayable(dialog);

            await hoverTimelineAt(page, dialog, 0.8);
            await expect(dialog.getByRole('tooltip')).toHaveText(/^0:0[6-7]$/);
            const late = await thumbPicture(dialog);
            expect(late).toMatchObject({ width: 160, height: 120 });
            expect(late.red + late.green + late.blue).toBeGreaterThan(0);
            const lastSegment = playlist === 'index.m3u8' ? '/seg3.ts' : '/hseg3.ts.jpg';
            expect(seen.filter((request) => {
                return request.path === lastSegment;
            }).length).toBeGreaterThan(0);
            expect(seen.every((request) => {
                return request.referer === REFERER;
            })).toBe(true);

            await hoverTimelineAt(page, dialog, 0.1);
            await expect(dialog.getByRole('tooltip')).toHaveText('0:00');
            await expect.poll(async () => {
                return thumbPicture(dialog);
            }, { timeout: 15000 }).not.toEqual(late);

            await expect(dialog.locator('video')).toHaveCount(1);
            await expect(dialog.getByRole('alert')).toHaveCount(0);
        });
    }

    test('seeks in the episode', async () => {
        const { page } = session;
        await watchEpisode(page, '1');
        const video = page.getByRole('dialog').locator('video');
        await expect.poll(async () => {
            return video.evaluate((element: HTMLVideoElement) => {
                return element.readyState;
            });
        }, { timeout: 20000 }).toBeGreaterThanOrEqual(3);

        const seek = page.getByRole('dialog').getByRole('slider', { name: 'Seek' });
        await expect.poll(async () => {
            return Number(await seek.getAttribute('max'));
        }).toBeGreaterThan(5);

        const box = await seek.boundingBox();
        expect(box).not.toBeNull();
        const { x, y, width, height } = box as { x: number; y: number; width: number; height: number };
        await page.mouse.move(x + width / 2, y + height / 2);
        await expect(page.getByRole('dialog').getByRole('tooltip')).toHaveText(/^0:0[3-5]$/);
        await page.mouse.move(x + width / 2, y - 200);
        await expect(page.getByRole('dialog').getByRole('tooltip')).toHaveCount(0);

        await seek.fill('5');
        await expect.poll(() => {
            return seen.some((request) => {
                return request.path === '/seg2.ts' || request.path === '/seg3.ts';
            });
        }).toBe(true);
        await expect.poll(async () => {
            return video.evaluate((element: HTMLVideoElement) => {
                return element.currentTime;
            });
        }, { timeout: 15000 }).toBeGreaterThan(5);

        await expect.poll(async () => {
            return page.getByRole('dialog').locator('.player__timeline .progress__bar').evaluate((element: HTMLElement) => {
                return Number.parseFloat(element.style.width);
            });
        }).toBeGreaterThan(50);
    });

    test('closes with Escape and the stream is no longer served', async () => {
        const { page, app } = session;
        const answer = async (url: string): Promise<{ status: number; type: string | null; body: string }> => {
            return app.evaluate(async ({ net }, target) => {
                const response = await net.fetch(target);
                return { status: response.status, type: response.headers.get('content-type'), body: await response.text() };
            }, url);
        };
        await openAnimeTab(page);
        await openFirstResult(page);
        const opened = await page.evaluate(() => {
            return window.api.openAnimeStream({ query: 'fake', index: 1, episode: '1' });
        });
        expect(opened.ok).toBe(true);
        if (!opened.ok) {
            return;
        }

        const playlist = await answer(opened.stream.url);
        expect(playlist.status).toBe(200);
        expect(playlist.type).toBe('application/vnd.apple.mpegurl');
        expect(playlist.body).toContain('#EXTM3U');
        expect(playlist.body).toContain('pullwave-stream://p/');
        expect(playlist.body).not.toContain('seg0.ts\n');
        expect(opened.stream.subtitleUrl).toMatch(/^pullwave-stream:\/\/p\//);

        const stranger = `pullwave-stream://p/${opened.stream.sessionId}/${Buffer.from('http://127.0.0.2:1/secret').toString('base64url')}`;
        expect((await answer(stranger)).status).toBe(403);

        await page.evaluate((id) => {
            return window.api.closeAnimeStream(id);
        }, opened.stream.sessionId);
        expect((await answer(opened.stream.url)).status).toBe(404);
    });

    test('says why the video could not be found', async () => {
        const { page } = session;
        await openAnimeTab(page);
        await search(page, 'nosource');
        await page.getByRole('button', { name: 'OPEN: Fake Anime', exact: true }).click();
        await page.getByRole('button', { name: 'EP 1', exact: true }).click();

        const alert = page.getByRole('dialog').getByRole('alert');
        await expect(alert).toHaveText('No video source was found for this episode.');
        await expect(alert).not.toHaveAttribute('title');
        await alert.getByRole('button', { name: 'No video source was found for this episode.' }).click();
        const details = page.getByRole('dialog', { name: 'ERROR DETAILS' });
        await expect(details.getByTestId('error-message')).toHaveText('No sources found for sub!');
        await details.getByRole('button', { name: 'CLOSE' }).click();
        await expect(details).toHaveCount(0);
        await page.keyboard.press('Escape');
        await expect(page.getByRole('dialog')).toBeHidden();
    });

    test('sorts the library by the last watched with the anime that was really watched in front, not the one that was only opened or added last', async () => {
        const { page } = session;
        await openAnimeTab(page);
        await search(page, 'fake');
        await page.getByRole('button', { name: 'OPEN: Fake Anime', exact: true }).click();
        await expect(page.getByRole('button', { name: 'EP 3', exact: true })).toBeVisible();
        await confirmAdd(page);
        await expect(page.getByRole('button', { name: 'VIEW IN LIBRARY', exact: true })).toBeVisible();
        await page.getByRole('button', { name: 'BACK', exact: true }).click();
        await page.getByRole('button', { name: 'OPEN: Fake Anime 2', exact: true }).click();
        await expect(page.getByRole('button', { name: 'EP 3', exact: true })).toBeVisible();
        await confirmAdd(page);
        await expect(page.getByRole('button', { name: 'VIEW IN LIBRARY', exact: true })).toBeVisible();

        await page.getByRole('button', { name: 'BACK', exact: true }).click();
        await page.getByRole('button', { name: 'OPEN: Fake Anime', exact: true }).click();
        await page.getByRole('button', { name: 'EP 1', exact: true }).click();
        await expect(page.getByRole('dialog', { name: 'Fake Anime · EP 1' }).locator('video')).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(page.getByRole('dialog')).toBeHidden();
        await page.getByRole('button', { name: 'BACK', exact: true }).click();
        await page.getByRole('button', { name: 'OPEN: Fake Anime 2', exact: true }).click();
        await expect(page.getByRole('button', { name: 'EP 3', exact: true })).toBeVisible();

        await page.getByRole('navigation', { name: 'Anime' }).getByRole('button', { name: 'LIBRARY', exact: true }).click();
        await page.getByRole('combobox', { name: 'Sort by' }).selectOption('last');
        await expect(page.getByRole('combobox', { name: 'Sort by' })).toHaveValue('last');
        const cards = page.getByTestId('anime-card');
        await expect(cards).toHaveCount(2);
        await expect(cards.nth(0)).toHaveAttribute('aria-label', 'Fake Anime');
        await expect(cards.nth(1)).toHaveAttribute('aria-label', 'Fake Anime 2');
    });

    async function expectTheTimeOverTheMouse(page: Page): Promise<void> {
        await watchEpisode(page, '1');
        const dialog = page.getByRole('dialog', { name: 'Fake Anime · EP 1' });
        await expect(dialog.locator('video')).toBeVisible();
        const seek = dialog.getByRole('slider', { name: 'Seek' });
        await expect.poll(async () => {
            return Number(await seek.getAttribute('max'));
        }).toBeGreaterThan(5);
        const zoom = Number(await page.evaluate(() => {
            return getComputedStyle(document.documentElement).zoom;
        }));
        type Box = { x: number; y: number; width: number; height: number };
        const measure = async (): Promise<{ bar: Box; line: Box }> => {
            return {
                bar: (await seek.boundingBox()) as Box,
                line: (await dialog.locator('.player__timeline').boundingBox()) as Box
            };
        };
        const tooltip = dialog.getByRole('tooltip');
        const first = (await measure()).bar;
        await page.mouse.move(first.x + first.width / 2, first.y + first.height / 2);
        await expect(tooltip).toBeVisible();
        expect(await tooltip.evaluate((element) => { return element.parentElement?.className; })).toBe('player__timeline');

        for (const fraction of [0.05, 0.25, 0.5, 0.75, 0.95]) {
            await expect(async () => {
                const { bar } = await measure();
                const mouseX = bar.x + bar.width * fraction;
                await page.mouse.move(mouseX, bar.y + bar.height / 2);
                await expect(tooltip).toHaveText(/^0:0\d$/, { timeout: 1000 });
                const tip = (await tooltip.boundingBox()) as Box;
                const { line } = await measure();
                expect(Math.abs(tip.x + tip.width / 2 - mouseX)).toBeLessThanOrEqual(1.5);
                expect(Math.abs(tip.y + tip.height - (line.y - 6 * zoom))).toBeLessThanOrEqual(1.5);
            }).toPass({ timeout: 8000 });
        }
    }

    test('puts the time under the mouse right above the timeline, centered on the mouse, wherever it is on the bar', async () => {
        await expectTheTimeOverTheMouse(session.page);
    });

    test('puts the time under the mouse over the mouse also when the interface is magnified on a wide screen, and not further to the right the further it goes @resize', async () => {
        await session.page.setViewportSize({ width: 3440, height: 1400 });
        expect(await session.page.evaluate(() => { return getComputedStyle(document.documentElement).zoom; })).toBe('1.2');
        await expectTheTimeOverTheMouse(session.page);
    });

    test('closes the player with Escape while it plays', async () => {
        const { page } = session;
        await watchEpisode(page, '1');
        await expect(page.getByRole('dialog')).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(page.getByRole('dialog')).toBeHidden();
        await expect(page.getByRole('button', { name: 'EP 1', exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: 'ADD TO LIBRARY', exact: true })).toBeVisible();
    });
});

test.describe('library of the search', () => {
    async function addToLibrary(page: Page): Promise<void> {
        await openAnimeTab(page);
        await openFirstResult(page);
        await openAddDialog(page);
        await addDialog(page).getByRole('button', { name: 'CONFIRM' }).click();
        await expect(page.getByRole('button', { name: 'VIEW IN LIBRARY', exact: true })).toBeVisible();
    }

    test('adds an anime to the library without downloading anything, and offers to view it there instead', async () => {
        const { page, animeDir } = session;
        await openAnimeTab(page);
        await openFirstResult(page);
        await expect(page.getByRole('button', { name: 'DOWNLOAD SELECTED (1)' })).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'SELECT ALL' })).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'WATCH', exact: true })).toHaveCount(0);
        await expect(page.getByRole('textbox', { name: 'Series' })).toHaveCount(0);
        const dialog = await openAddDialog(page);
        await expect(dialog.getByRole('textbox', { name: 'Series' })).toHaveValue('Fake Anime');
        await dialog.getByRole('button', { name: 'CONFIRM' }).click();
        await expect(page.locator('.toast__message')).toHaveText('Added to the library: Fake Anime (3 episodes).');
        await expect(page.getByRole('button', { name: 'ADD TO LIBRARY', exact: true })).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'VIEW IN LIBRARY', exact: true })).toBeVisible();
        await expect(page.getByRole('textbox', { name: 'Series' })).toHaveCount(0);
        await expect(page.getByText('In the series "Fake Anime", order 1.')).toBeVisible();
        await page.getByRole('button', { name: 'BACK' }).click();
        await expect(page.getByRole('button', { name: 'VIEW IN LIBRARY: Fake Anime' })).toBeVisible();
        expect(
            calls().filter((line) => {
                return line.includes('-d ');
            })
        ).toEqual([]);
        expect(existsSync(join(animeDir, 'Fake Anime'))).toBe(false);
        await showDownloads(page);
        await expect(page.getByText('// NO DOWNLOADS YET.')).toBeVisible();
    });

    test('adds the episodes that came out after the anime was added with one button, which is gone once the library has them all', async () => {
        const { page, userData } = session;
        await addToLibrary(page);
        await expect(page.getByRole('button', { name: /^ADD NEW EPISODES/ })).toHaveCount(0);

        const history = join(userData, 'anime', 'history');
        writeFileSync(join(history, 'more-episodes'), '');
        await page.getByRole('button', { name: 'BACK' }).click();
        await page.getByRole('button', { name: 'OPEN: Fake Anime', exact: true }).click();
        await expect(page.getByRole('button', { name: 'EP 4', exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: 'ADD TO LIBRARY', exact: true })).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'VIEW IN LIBRARY', exact: true })).toBeVisible();

        await page.getByRole('button', { name: 'ADD NEW EPISODES (1)', exact: true }).click();
        await expect(page.locator('.toast__message')).toHaveText('Added to the library: Fake Anime (4 episodes).');
        await expect(page.getByRole('button', { name: /^ADD NEW EPISODES/ })).toHaveCount(0);
        expect(
            calls().filter((line) => {
                return line.includes('-d ');
            })
        ).toEqual([]);

        await page.getByRole('button', { name: 'VIEW IN LIBRARY', exact: true }).click();
        await page.getByRole('button', { name: 'SHOW EPISODES: Fake Anime', exact: true }).click();
        await expect(page.getByText('0/4 DOWNLOADED')).toBeVisible();
        await expect(page.getByTestId('anime-episode').locator('.history__meta')).toHaveText(['NOT DOWNLOADED', 'NOT DOWNLOADED', 'NOT DOWNLOADED', 'NOT DOWNLOADED']);
    });

    test('shows the episodes that were added as not downloaded, each with its own button to download it', async () => {
        const { page } = session;
        await addToLibrary(page);
        await page.getByRole('button', { name: 'VIEW IN LIBRARY', exact: true }).click();
        await expect(page.getByTestId('anime-episode')).toHaveCount(0);
        await page.getByRole('button', { name: 'SHOW EPISODES: Fake Anime', exact: true }).click();

        await expect(page.getByText('0/3 DOWNLOADED')).toBeVisible();
        await expect(page.getByTestId('anime-episode').locator('.history__meta')).toHaveText(['NOT DOWNLOADED', 'NOT DOWNLOADED', 'NOT DOWNLOADED']);
        await expect(page.getByRole('button', { name: 'DOWNLOAD: Fake Anime EP 2', exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: /^REMOVE: / })).toHaveCount(0);

        await page.getByRole('button', { name: 'DOWNLOAD: Fake Anime EP 2', exact: true }).click();
        await expect(page.locator('.toast').filter({ hasText: 'Download complete: Fake Anime · EP 2' })).toBeVisible({ timeout: 20000 });
        await expect(page.getByTestId('anime-episode').locator('.history__meta').nth(1)).toHaveText('DOWNLOADED · 19 B');
        await expect(page.getByText('1/3 DOWNLOADED')).toBeVisible();
        await expect(page.getByRole('button', { name: 'DOWNLOAD: Fake Anime EP 2', exact: true })).toHaveCount(0);
    });

    test('downloads everything that is missing from the screen of the series, telling each one that finishes', async () => {
        test.slow();
        const { page, animeDir } = session;
        await addToLibrary(page);
        await page.getByRole('button', { name: 'VIEW IN LIBRARY', exact: true }).click();
        await expect(page.getByRole('button', { name: 'DOWNLOAD ALL: Fake Anime' })).toBeVisible();
        await expect(page.getByRole('button', { name: 'OPEN FOLDER: Fake Anime' })).toHaveCount(0);

        await page.getByRole('button', { name: 'DOWNLOAD ALL: Fake Anime' }).click();
        const toasts = page.locator('.toast').filter({ hasText: 'Download complete: ' });
        await expect(toasts.first()).toBeVisible({ timeout: 60000 });
        await expect(page.getByText('3/3 DOWNLOADED')).toBeVisible({ timeout: 90000 });
        await expect(toasts).toHaveCount(0, { timeout: 15000 });
        ['1', '2', '3'].forEach((number) => {
            expect(existsSync(join(animeDir, 'Fake Anime', 'Season 1', `Episode ${number}`, `Fake Anime Episode ${number}.mp4`))).toBe(true);
        });
        await expect(page.getByRole('button', { name: 'DOWNLOAD ALL: Fake Anime' })).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'OPEN FOLDER: Fake Anime' })).toBeVisible();
        await showDownloads(page);
        await expect(page.getByTestId('anime-job')).toHaveCount(0, { timeout: FINISHED_CARD_TIMEOUT });
    });

    test('downloads only the episodes of one season, from the button of its row, leaving the other seasons of the series alone', async () => {
        test.slow();
        const { page, animeDir } = session;
        await openAnimeTab(page);
        await openFirstResult(page);
        await page.getByRole('button', { name: 'ADD TO LIBRARY', exact: true }).click();
        await page.getByRole('button', { name: 'CONFIRM' }).click();
        await page.getByRole('button', { name: 'BACK' }).click();
        await page.getByRole('button', { name: 'OPEN: Fake Anime 2', exact: true }).click();
        await openAddDialog(page);
        await page.getByRole('textbox', { name: 'Series' }).fill('Fake Anime');
        await page.getByRole('spinbutton', { name: 'Order' }).fill('2');
        await page.getByRole('button', { name: 'CONFIRM' }).click();
        await page.getByRole('button', { name: 'VIEW IN LIBRARY', exact: true }).click();

        await expect(page.getByTestId('anime-season')).toHaveCount(2);
        await expect(page.getByRole('button', { name: 'DOWNLOAD SEASON: Fake Anime', exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: 'DOWNLOAD SEASON: Fake Anime 2', exact: true })).toBeVisible();
        await page.getByRole('button', { name: 'DOWNLOAD SEASON: Fake Anime 2', exact: true }).click();

        const toasts = page.locator('.toast').filter({ hasText: 'Download complete: Fake Anime 2 · EP ' });
        await expect(toasts.first()).toBeVisible({ timeout: 60000 });
        await expect(page.getByText('3/3 DOWNLOADED')).toBeVisible({ timeout: 90000 });
        await expect(page.getByTestId('anime-episode')).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'DOWNLOAD SEASON: Fake Anime 2', exact: true })).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'DOWNLOAD SEASON: Fake Anime', exact: true })).toBeVisible();
        ['1', '2', '3'].forEach((number) => {
            expect(existsSync(join(animeDir, 'Fake Anime', 'Season 2', `Episode ${number}`, `Fake Anime 2 Episode ${number}.mp4`))).toBe(true);
        });
        expect(existsSync(join(animeDir, 'Fake Anime', 'Season 1'))).toBe(false);
        expect(
            calls()
                .filter((line) => {
                    return line.includes('-d ');
                })
                .sort()
        ).toEqual(['sub | -d -S 2 -e 1 -q best fake', 'sub | -d -S 2 -e 2 -q best fake', 'sub | -d -S 2 -e 3 -q best fake']);
        await expect(page.getByRole('button', { name: 'DOWNLOAD ALL: Fake Anime', exact: true })).toBeVisible();
    });

    test('downloads again, with DOWNLOAD ALL, the episode whose download failed', async () => {
        const { page } = session;
        await openAnimeTab(page);
        await search(page, 'fail');
        await page.getByRole('button', { name: 'OPEN: Fake Anime', exact: true }).click();
        await downloadFromLibrary(page, [1]);
        await showDownloads(page);
        await expect(page.getByTestId('anime-job').locator('.badge--error')).toHaveText('FAILED');
        await backFromDownloads(page);
        await page.getByRole('button', { name: 'LIBRARY', exact: true }).click();
        await page.getByRole('button', { name: 'OPEN SERIES: Fake Anime' }).click();

        await page.getByRole('button', { name: 'DOWNLOAD ALL: Fake Anime' }).click();
        await expect
            .poll(() => {
                return calls().filter((line) => {
                    return line.includes('-d -S 1 -e 1');
                }).length;
            })
            .toBe(2);
    });

    test('renames the series from its screen, and the screen goes on with the series under the new name', async () => {
        const { page } = session;
        await addToLibrary(page);
        await page.getByRole('button', { name: 'VIEW IN LIBRARY', exact: true }).click();

        const badges = page.getByTestId('series-view').locator('> .job__head > .job__badges');
        await expect(badges.locator('> *').last().getByRole('button', { name: 'Series options: Fake Anime' })).toBeVisible();
        await page.getByRole('button', { name: 'Series options: Fake Anime' }).click();
        await expect(page.getByRole('group', { name: 'Series options: Fake Anime' }).getByRole('button')).toHaveText(['RENAME SERIES', 'REMOVE SERIES']);
        await page.getByRole('button', { name: 'RENAME SERIES: Fake Anime' }).click();

        await page.getByRole('textbox', { name: 'Series name' }).fill('Frieren');
        await page.getByRole('button', { name: 'SAVE' }).click();
        await expect(page.getByTestId('series-view').getByRole('heading', { level: 3 })).toHaveText('Frieren');
        await expect(page.getByRole('textbox', { name: 'Series name' })).toHaveCount(0);
        await expect(page.getByTestId('anime-season').getByRole('heading', { level: 4 })).toHaveText(['Fake Anime']);

        await page.getByRole('button', { name: 'BACK TO LIBRARY', exact: true }).click();
        await expect(page.getByTestId('anime-card').getByRole('heading', { level: 3 })).toHaveText('Frieren');
        await page.locator('.tab', { hasText: 'SEARCH' }).click();
        await openFirstResult(page);
        await expect(page.getByText('In the series "Frieren", order 1.')).toBeVisible();
    });

    test('refuses a series name that is empty, and keeps the series as it was', async () => {
        const { page } = session;
        await addToLibrary(page);
        await page.getByRole('button', { name: 'VIEW IN LIBRARY', exact: true }).click();
        await page.getByRole('button', { name: 'Series options: Fake Anime' }).click();
        await page.getByRole('button', { name: 'RENAME SERIES: Fake Anime' }).click();
        await page.getByRole('textbox', { name: 'Series name' }).fill('   ');
        await page.getByRole('button', { name: 'SAVE' }).click();

        await expect(page.getByRole('alert')).toHaveText('Give a series name of up to 100 characters.');
        await page.getByRole('button', { name: 'CANCEL' }).click();
        await expect(page.getByTestId('series-view').getByRole('heading', { level: 3 })).toHaveText('Fake Anime');
    });

    test('goes to the anime in the search with GO TO SOURCE, and removes the whole series from the gear', async () => {
        const { page } = session;
        await addToLibrary(page);
        await page.getByRole('button', { name: 'VIEW IN LIBRARY', exact: true }).click();
        await expect(page.getByRole('button', { name: 'GET MORE EPISODES' })).toHaveCount(0);

        await page.getByRole('button', { name: 'GO TO SOURCE: Fake Anime' }).click();
        await expect(page.getByRole('button', { name: 'EP 3', exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: 'VIEW IN LIBRARY', exact: true })).toBeVisible();

        await page.getByRole('button', { name: 'VIEW IN LIBRARY', exact: true }).click();
        await page.getByRole('button', { name: 'Series options: Fake Anime' }).click();
        await page.getByRole('button', { name: 'REMOVE SERIES: Fake Anime' }).click();
        await expect(page.getByRole('dialog', { name: 'Remove the series "Fake Anime"?' })).toContainText('their downloaded episodes are deleted from the disk too.');
        await answerConfirm(page, 'Remove the series "Fake Anime"?', 'REMOVE');
        await expect(page.getByText('// THE LIBRARY IS EMPTY. SEARCH AN ANIME AND ADD IT TO THE LIBRARY.')).toBeVisible();
    });
});

async function openSubtitleManager(player: Locator): Promise<Locator> {
    const gear = player.getByRole('button', { name: 'Settings' });
    if ((await gear.getAttribute('aria-expanded')) !== 'true') {
        await gear.click();
    }
    await player.getByRole('button', { name: 'MANAGE SUBTITLES' }).click();
    const manager = player.page().getByRole('dialog', { name: 'Manage subtitles' });
    await expect(manager).toBeVisible();
    return manager;
}

async function openPlayerSettingsAfter(manager: Locator, player: Locator): Promise<void> {
    await manager.getByRole('button', { name: 'CLOSE' }).click();
    await expect(manager).toBeHidden();
    const gear = player.getByRole('button', { name: 'Settings' });
    if ((await gear.getAttribute('aria-expanded')) !== 'true') {
        await gear.click();
    }
}

test.describe('translating subtitles with a language model', () => {
    const TOKEN = 'sk-e2e-token';
    const ENGLISH_SUBTITLE = 'WEBVTT\n\n1\n00:00:01.000 --> 00:00:03.000\nHello there\n\n2\n00:00:04.000 --> 00:00:06.000\nSee you\n';
    const SPANISH_SUBTITLE = 'WEBVTT\n\n1\n00:00:01.000 --> 00:00:03.000\nES: Hello there\n\n2\n00:00:04.000 --> 00:00:06.000\nES: See you\n';

    interface LlmRequest {
        method: string | undefined;
        path: string;
        authorization: string | undefined;
        contentType: string | undefined;
        body: { model: string; messages: Array<{ role: string; content: string }>; reasoning_effort?: string };
    }

    let server: Server;
    let baseUrl: string;
    let received: LlmRequest[];
    let answerWith: number;
    let refusal: string;
    let hold: boolean;
    let held: Array<() => void>;

    test.beforeAll(async () => {
        received = [];
        server = createServer((request, response) => {
            const chunks: Buffer[] = [];
            request.on('data', (chunk: Buffer) => {
                chunks.push(chunk);
            });
            request.on('end', () => {
                const body = JSON.parse(Buffer.concat(chunks).toString('utf-8')) as LlmRequest['body'];
                received.push({ method: request.method, path: request.url ?? '', authorization: request.headers.authorization, contentType: request.headers['content-type'], body });
                const answer = (): void => {
                    if (answerWith !== 200) {
                        response.writeHead(answerWith, { 'Content-Type': 'text/plain' }).end(refusal);
                        return;
                    }
                    const items = JSON.parse(body.messages[1]?.content ?? '[]') as Array<{ i: number; source: string }>;
                    const translated = items.map((item) => {
                        return { i: item.i, text: `ES: ${item.source}` };
                    });
                    response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(translated) } }] }));
                };
                if (hold) {
                    held.push(answer);
                    return;
                }
                answer();
            });
        });
        await new Promise<void>((resolveListening) => {
            server.listen(0, '127.0.0.1', resolveListening);
        });
        baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });

    test.afterAll(async () => {
        server.closeAllConnections();
        await new Promise<void>((resolveClosed) => {
            server.close(() => {
                resolveClosed();
            });
        });
    });

    test.beforeEach(async () => {
        received.length = 0;
        answerWith = 200;
        refusal = 'the provider says no';
        hold = false;
        held = [];
        const { userData } = session;
        await session.app.close();
        session = await launch(userData, { translateProvider: 'custom', translateModel: 'fake-model', translateBaseUrl: `${baseUrl}/v1`, animeSubtitles: 'Spanish' }, { PULLWAVE_FAKE_SECRETS: '1' });
    });

    function episodeFolder(episode: number): string {
        return join(session.animeDir, 'Fake Anime', 'Season 1', `Episode ${episode}`);
    }

    function translatedFile(episode: number): string {
        return join(episodeFolder(episode), `Fake Anime Episode ${episode}.translated-Spanish.vtt`);
    }

    async function downloadWithSubtitles(page: Page, episodes: number[]): Promise<void> {
        await openAnimeTab(page);
        await openFirstResult(page);
        await downloadFromLibrary(page, episodes);
        await waitForDownloaded(page);
        episodes.forEach((episode) => {
            writeFileSync(join(episodeFolder(episode), `Fake Anime Episode ${episode}.subtitle-English.vtt`), ENGLISH_SUBTITLE);
        });
    }

    async function showEpisodes(page: Page): Promise<void> {
        await page.getByRole('button', { name: 'LIBRARY', exact: true }).click();
        await page.getByRole('button', { name: 'OPEN SERIES: Fake Anime' }).click();
        await page.getByRole('button', { name: 'SHOW EPISODES: Fake Anime', exact: true }).click();
    }

    async function openPlayer(page: Page): Promise<Locator> {
        await showEpisodes(page);
        await page.getByRole('button', { name: 'PLAY: Fake Anime EP 1' }).click();
        const dialog = page.getByRole('dialog', { name: 'Fake Anime · EP 1' });
        await expect(dialog).toBeVisible();
        return dialog;
    }

    async function expectNothingToTranslate(page: Page): Promise<void> {
        await page.waitForTimeout(1000);
        await expect(page.getByRole('button', { name: 'TRANSLATE SUBTITLES: Fake Anime' })).toHaveCount(0);
        await expect(page.getByText(/already has it in/)).toHaveCount(0);
    }

    async function confirmSeasonTranslation(page: Page): Promise<void> {
        await page.getByRole('button', { name: 'TRANSLATE SUBTITLES: Fake Anime' }).click();
        await answerConfirm(page, 'Translate the subtitles?', 'CONFIRM');
    }

    async function saveToken(page: Page): Promise<void> {
        await openAnimeSettings(page);
        await expect(page.getByLabel('Provider', { exact: true })).toHaveValue('custom');
        await expect(page.getByLabel('Model', { exact: true })).toHaveValue('fake-model');
        await expect(page.getByLabel('Address (optional)', { exact: true })).toHaveValue(`${baseUrl}/v1`);
        await expect(page.getByLabel('Default language', { exact: true })).toHaveCount(0);
        await expect(page.getByText('No token is saved for this provider.')).toBeVisible();
        await expect(page.getByLabel('Token (API key)', { exact: true })).toHaveAttribute('type', 'password');
        await page.getByLabel('Token (API key)', { exact: true }).fill(TOKEN);
        await page.getByRole('button', { name: 'SAVE TOKEN' }).click();
        await expect(page.getByText('A token is saved for this provider.')).toBeVisible();
    }

    async function mediaRequest(url: string): Promise<{ status: number; headers: Record<string, string>; body: string }> {
        return session.app.evaluate(async ({ net }, target) => {
            const response = await net.fetch(target);
            const headers: Record<string, string> = {};
            response.headers.forEach((value, key) => {
                headers[key] = value;
            });
            return { status: response.status, headers, body: await response.text() };
        }, url);
    }

    test('keeps the token in the main process, encrypted apart from the settings, and never shows it again', async () => {
        const { page, userData } = session;
        await saveToken(page);
        await expect(page.getByLabel('Token (API key)', { exact: true })).toHaveValue('');
        await expect(page.getByRole('button', { name: 'REMOVE TOKEN' })).toBeVisible();
        const tokens = JSON.parse(readFileSync(join(userData, 'llm-tokens.json'), 'utf-8')) as Record<string, string>;
        expect(Object.keys(tokens)).toEqual(['custom']);
        expect(Buffer.from(tokens.custom as string, 'base64').toString('utf-8')).toBe(TOKEN);
        await expect.poll(() => {
            return readFileSync(join(userData, 'settings.json'), 'utf-8');
        }).not.toContain(TOKEN);

        await page.getByRole('button', { name: 'REMOVE TOKEN' }).click();
        await answerConfirm(page, 'Remove the token?', 'REMOVE TOKEN');
        await expect(page.getByText('No token is saved for this provider.')).toBeVisible();
        expect(JSON.parse(readFileSync(join(userData, 'llm-tokens.json'), 'utf-8'))).toEqual({});
    });

    test('shows the cost before it starts, translates the English subtitle and offers the result in the player', async () => {
        const { page } = session;
        await saveToken(page);
        await downloadWithSubtitles(page, [1]);
        const dialog = await openPlayer(page);
        await (await openSubtitleManager(dialog)).getByRole('button', { name: 'TRANSLATE SUBTITLE' }).click();
        const translate = page.getByRole('dialog', { name: 'Translate a subtitle' });
        await expect(translate).toBeVisible();
        await expect(translate.getByText('Provider: Other (OpenAI-compatible) · Model: fake-model')).toBeVisible();
        await expect(translate.getByLabel('Translate into')).toHaveValue('Spanish');
        await expect(translate.getByLabel('Translate from')).toHaveValue('auto');
        await expect(translate.getByText('2 lines, 1 requests, about 631 tokens of your account.')).toBeVisible();
        expect(received).toEqual([]);

        await translate.getByRole('button', { name: 'TRANSLATE', exact: true }).click();
        await expect(translate).toBeHidden();
        await expect(page.locator('.toast--info .toast__message', { hasText: 'SUBTITLE TRANSLATED' })).toHaveText('SUBTITLE TRANSLATED INTO Spanish.');

        expect(received).toHaveLength(1);
        const [sent] = received as [LlmRequest];
        expect({ method: sent.method, path: sent.path, authorization: sent.authorization, contentType: sent.contentType, model: sent.body.model }).toEqual({
            method: 'POST',
            path: '/v1/chat/completions',
            authorization: `Bearer ${TOKEN}`,
            contentType: 'application/json',
            model: 'fake-model'
        });
        expect(sent.body).not.toHaveProperty('reasoning_effort');
        expect(sent.body.messages.map((message) => {
            return message.role;
        })).toEqual(['system', 'user']);
        expect(sent.body.messages[0]?.content).toContain('Translate each string into Spanish.');
        expect(sent.body.messages[1]?.content).toBe('["Hello there","See you"]');
        expect(readFileSync(translatedFile(1), 'utf-8')).toBe(SPANISH_SUBTITLE);
        expect(readFileSync(join(episodeFolder(1), 'Fake Anime Episode 1.subtitle-English.vtt'), 'utf-8')).toBe(ENGLISH_SUBTITLE);

        await openPlayerSettingsAfter(page.getByRole('dialog', { name: 'Manage subtitles' }), dialog);
        const menu = dialog.getByRole('combobox', { name: 'Subtitles' });
        await expect(menu).toHaveValue('translated-Spanish');
        expect(await menu.locator('option').allTextContents()).toEqual(expect.arrayContaining(['English', 'Spanish']));
        const served = await mediaRequest('pullwave-media://subtitle/1/translated-Spanish');
        expect(served.status).toBe(200);
        expect(served.headers['content-type']).toBe('text/vtt; charset=utf-8');
        expect(served.body).toBe(SPANISH_SUBTITLE);
    });

    test('deletes a translated subtitle from the subtitle manager, removes its file and clears the active track', async () => {
        const { page } = session;
        await saveToken(page);
        await downloadWithSubtitles(page, [1]);
        const dialog = await openPlayer(page);
        await (await openSubtitleManager(dialog)).getByRole('button', { name: 'TRANSLATE SUBTITLE' }).click();
        const translate = page.getByRole('dialog', { name: 'Translate a subtitle' });
        await translate.getByRole('button', { name: 'TRANSLATE', exact: true }).click();
        await expect(translate).toBeHidden();
        await expect(page.locator('.toast--info .toast__message', { hasText: 'SUBTITLE TRANSLATED' })).toHaveText('SUBTITLE TRANSLATED INTO Spanish.');
        expect(existsSync(translatedFile(1))).toBe(true);

        const manager = page.getByRole('dialog', { name: 'Manage subtitles' });
        await expect(manager.getByRole('button', { name: 'DELETE Spanish', exact: true })).toBeVisible();
        await manager.getByRole('button', { name: 'DELETE Spanish', exact: true }).click();
        await answerConfirm(page, 'Delete translated subtitle', 'DELETE');
        await expect(page.locator('.toast--info .toast__message', { hasText: 'TRANSLATED SUBTITLE DELETED.' })).toBeVisible();
        await expect(manager.getByRole('button', { name: 'DELETE Spanish', exact: true })).toHaveCount(0);

        expect(existsSync(translatedFile(1))).toBe(false);
        expect(existsSync(join(episodeFolder(1), 'Fake Anime Episode 1.subtitle-English.vtt'))).toBe(true);

        await openPlayerSettingsAfter(manager, dialog);
        const menu = dialog.getByRole('combobox', { name: 'Subtitles' });
        expect(await menu.locator('option').allTextContents()).not.toContain('Spanish');
        expect(await menu.inputValue()).not.toBe('translated-Spanish');
        const served = await mediaRequest('pullwave-media://subtitle/1/translated-Spanish');
        expect(served.status).toBe(404);
    });

    test('says the settings have no token, and asks the provider for nothing', async () => {
        const { page } = session;
        await downloadWithSubtitles(page, [1]);
        const dialog = await openPlayer(page);
        await (await openSubtitleManager(dialog)).getByRole('button', { name: 'TRANSLATE SUBTITLE' }).click();
        const translate = page.getByRole('dialog', { name: 'Translate a subtitle' });
        await expect(translate.getByText('2 lines, 1 requests, about 631 tokens of your account.')).toBeVisible();
        await translate.getByRole('button', { name: 'TRANSLATE', exact: true }).click();
        await expect(translate.getByRole('alert')).toHaveText('There is no token for this provider. Add one in the anime settings.');
        await expect(translate.getByRole('button', { name: 'TRANSLATE', exact: true })).toBeEnabled();
        expect(received).toEqual([]);
        expect(existsSync(translatedFile(1))).toBe(false);
    });

    test('says what went wrong when the provider does not accept the token, and saves nothing', async () => {
        const { page } = session;
        answerWith = 401;
        await saveToken(page);
        await downloadWithSubtitles(page, [1]);
        const dialog = await openPlayer(page);
        await (await openSubtitleManager(dialog)).getByRole('button', { name: 'TRANSLATE SUBTITLE' }).click();
        const translate = page.getByRole('dialog', { name: 'Translate a subtitle' });
        await expect(translate.getByText('2 lines, 1 requests, about 631 tokens of your account.')).toBeVisible();
        await translate.getByRole('button', { name: 'TRANSLATE', exact: true }).click();
        await expect(translate.getByRole('alert')).toHaveText('The translation failed. The provider did not accept the token. Check it in the anime settings.');
        expect(received).toHaveLength(1);
        expect(received[0]?.authorization).toBe(`Bearer ${TOKEN}`);
        expect(existsSync(translatedFile(1))).toBe(false);
        await expect(page.locator('.toast--info', { hasText: 'SUBTITLE TRANSLATED' })).toHaveCount(0);
    });

    async function chooseThinkingLevel(page: Page, level: string): Promise<void> {
        await page.getByLabel('Thinking level', { exact: true }).selectOption(level);
        await expect.poll(() => {
            return (JSON.parse(readFileSync(join(session.userData, 'settings.json'), 'utf-8')) as { translateThinkingLevel: string }).translateThinkingLevel;
        }).toBe(level);
    }

    test('asks the model for the thinking level chosen in the settings', async () => {
        const { page } = session;
        await saveToken(page);
        await expect(page.getByLabel('Thinking level', { exact: true })).toHaveValue('default');
        expect(await page.getByLabel('Thinking level', { exact: true }).locator('option').allTextContents()).toEqual(['Model default', 'Low', 'Medium', 'High']);
        await chooseThinkingLevel(page, 'low');
        await downloadWithSubtitles(page, [1]);
        const dialog = await openPlayer(page);
        await (await openSubtitleManager(dialog)).getByRole('button', { name: 'TRANSLATE SUBTITLE' }).click();
        const translate = page.getByRole('dialog', { name: 'Translate a subtitle' });
        await translate.getByRole('button', { name: 'TRANSLATE', exact: true }).click();
        await expect(translate).toBeHidden();
        await expect(page.locator('.toast--info .toast__message', { hasText: 'SUBTITLE TRANSLATED' })).toHaveText('SUBTITLE TRANSLATED INTO Spanish.');
        expect(received.map(({ body }) => {
            return [body.model, body.reasoning_effort];
        })).toEqual([['fake-model', 'low']]);
        expect(readFileSync(translatedFile(1), 'utf-8')).toBe(SPANISH_SUBTITLE);
    });

    test('says the model does not accept the thinking level, and saves nothing', async () => {
        const { page } = session;
        answerWith = 400;
        refusal = 'Unrecognized request argument supplied: reasoning_effort';
        await saveToken(page);
        await chooseThinkingLevel(page, 'high');
        await downloadWithSubtitles(page, [1]);
        const dialog = await openPlayer(page);
        await (await openSubtitleManager(dialog)).getByRole('button', { name: 'TRANSLATE SUBTITLE' }).click();
        const translate = page.getByRole('dialog', { name: 'Translate a subtitle' });
        await translate.getByRole('button', { name: 'TRANSLATE', exact: true }).click();
        await expect(translate.getByRole('alert')).toHaveText('The translation failed. The model does not accept this thinking level. Choose another one, or "Model default", in the anime settings.');
        expect(received.map(({ body }) => {
            return body.reasoning_effort;
        })).toEqual(['high']);
        expect(existsSync(translatedFile(1))).toBe(false);
    });

    test('shows the progress and stops when the user cancels, without saving anything', async () => {
        const { page } = session;
        hold = true;
        await saveToken(page);
        await downloadWithSubtitles(page, [1]);
        const dialog = await openPlayer(page);
        await (await openSubtitleManager(dialog)).getByRole('button', { name: 'TRANSLATE SUBTITLE' }).click();
        const translate = page.getByRole('dialog', { name: 'Translate a subtitle' });
        await expect(translate.getByText('2 lines, 1 requests, about 631 tokens of your account.')).toBeVisible();
        await translate.getByRole('button', { name: 'TRANSLATE', exact: true }).click();
        await expect(translate.getByText('Translated 0 of 2 lines…')).toBeVisible();
        await expect(translate.getByRole('button', { name: 'CLOSE' })).toBeDisabled();
        await expect.poll(() => {
            return received.length;
        }).toBe(1);

        await translate.getByRole('button', { name: 'CANCEL TRANSLATION' }).click();
        await answerConfirm(page, 'Cancel the translation?', 'CANCEL TRANSLATION');
        await expect(translate.getByRole('button', { name: 'TRANSLATE', exact: true })).toBeEnabled();
        await expect(translate.getByRole('alert')).toHaveCount(0);
        expect(existsSync(translatedFile(1))).toBe(false);
        await translate.getByRole('button', { name: 'CLOSE' }).click();
        await expect(translate).toBeHidden();
    });

    test('translates the subtitles of a whole season, only after the user confirms', async () => {
        const { page } = session;
        await saveToken(page);
        await downloadWithSubtitles(page, [1, 2]);
        await showEpisodes(page);
        await page.getByRole('button', { name: 'TRANSLATE SUBTITLES: Fake Anime' }).click();
        const asking = page.getByRole('dialog', { name: 'Translate the subtitles?' });
        await expect(asking).toContainText('Translate the subtitles of 2 episodes into Spanish with your account? Each episode is a request to the provider, and the cost is yours.');
        expect(received).toEqual([]);

        await answerConfirm(page, 'Translate the subtitles?', 'CANCEL');
        await expect(asking).toBeHidden();
        await expect(page.getByRole('button', { name: 'TRANSLATE SUBTITLES: Fake Anime' })).toBeVisible();
        expect(received).toEqual([]);

        await confirmSeasonTranslation(page);
        await expect.poll(() => {
            return existsSync(translatedFile(1)) && existsSync(translatedFile(2));
        }, { timeout: 20000 }).toBe(true);
        expect(readFileSync(translatedFile(1), 'utf-8')).toBe(SPANISH_SUBTITLE);
        expect(readFileSync(translatedFile(2), 'utf-8')).toBe(SPANISH_SUBTITLE);
        expect(received).toHaveLength(2);
        expect(received.map((request) => {
            return [request.path, request.authorization, request.body.messages[1]?.content];
        })).toEqual([
            ['/v1/chat/completions', `Bearer ${TOKEN}`, '["Hello there","See you"]'],
            ['/v1/chat/completions', `Bearer ${TOKEN}`, '["Hello there","See you"]']
        ]);
        await expectNothingToTranslate(page);
        await expect(page.getByRole('alert')).toHaveCount(0);
    });

    test('lists the subtitles being translated in the arrow of the top bar, opens their screen with a bar for each, and cancels them there', async () => {
        const { page } = session;
        hold = true;
        await saveToken(page);
        await downloadWithSubtitles(page, [1, 2]);
        await showEpisodes(page);
        await confirmSeasonTranslation(page);
        await expect.poll(() => {
            return received.length;
        }).toBe(1);

        const arrow = page.getByRole('button', { name: 'Downloads going on: 2' });
        await expect(arrow).toBeVisible();
        await arrow.click();
        await expect(page.getByRole('button', { name: 'TRANSLATING: 2 going on' })).toHaveText('TRANSLATING2');
        await page.getByRole('button', { name: 'TRANSLATING: 2 going on' }).click();

        const screenOfSubtitles = page.getByRole('region', { name: 'TRANSLATING (2)' });
        await expect(screenOfSubtitles).toBeVisible();
        const cards = screenOfSubtitles.getByTestId('anime-subtitle-job');
        await expect(cards).toHaveCount(2);
        await expect(cards.nth(0).getByRole('heading', { level: 3 })).toHaveText('Fake Anime · EP 1');
        await expect(cards.nth(0).locator('.badge')).toHaveText(['TRANSLATION', 'IN PROGRESS']);
        const bar = cards.nth(0).getByRole('progressbar', { name: 'Progress of the subtitle of Fake Anime · EP 1' });
        await expect(bar).toHaveAttribute('aria-valuemin', '0');
        await expect(bar).toHaveAttribute('aria-valuemax', '100');
        await expect(bar).toHaveAttribute('aria-valuenow', '0');
        await expect(cards.nth(0).locator('.job__meta')).toHaveText('0.0%Into Spanish');
        await expect(cards.nth(1).getByRole('heading', { level: 3 })).toHaveText('Fake Anime · EP 2');
        await expect(cards.nth(1).locator('.badge')).toHaveText(['TRANSLATION', 'WAITING']);

        await page.getByRole('button', { name: 'Cancel the subtitle of Fake Anime · EP 2' }).click();
        await answerConfirm(page, 'Cancel this subtitle?', 'CANCEL');
        await expect(page.getByRole('region', { name: 'TRANSLATING (1)' })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Downloads going on: 1' })).toBeVisible();

        await page.getByRole('button', { name: 'Cancel the subtitle of Fake Anime · EP 1' }).click();
        await answerConfirm(page, 'Cancel this subtitle?', 'CANCEL');
        await expect(page.getByText('// NO SUBTITLE IS BEING TRANSLATED OR CREATED.')).toBeVisible();
        await expect(page.getByRole('button', { name: 'Downloads going on: 0' })).toBeVisible();
        expect(received).toHaveLength(1);
        expect(existsSync(translatedFile(1))).toBe(false);
        expect(existsSync(translatedFile(2))).toBe(false);

        await page.getByRole('button', { name: 'BACK', exact: true }).click();
        await expect(page.getByRole('navigation', { name: 'Anime' }).getByRole('button', { name: 'LIBRARY', exact: true })).toHaveAttribute('aria-current', 'page');
    });

    function shownTracks(player: Locator): Promise<string[]> {
        return player.locator('video').evaluate((video: HTMLVideoElement) => {
            return Array.from(video.textTracks)
                .filter((track) => {
                    return track.mode === 'showing';
                })
                .map((track) => {
                    return track.id;
                });
        });
    }

    async function expectShown(player: Locator, tracks: string[]): Promise<void> {
        await expect
            .poll(() => {
                return shownTracks(player);
            })
            .toEqual(tracks);
    }

    test('opens an episode with the subtitle in the language of the anime subtitles showing, and keeps the one the viewer chooses the next time', async () => {
        const { page } = session;
        await downloadWithSubtitles(page, [1]);
        writeFileSync(translatedFile(1), SPANISH_SUBTITLE);
        const dialog = await openPlayer(page);
        const menu = dialog.getByRole('combobox', { name: 'Subtitles' });

        await expectShown(dialog, ['translated-Spanish']);
        await dialog.getByRole('button', { name: 'Settings' }).click();
        await expect(menu).toHaveValue('translated-Spanish');
        await expect(menu.locator('option')).toHaveText(['Off', 'Default', 'English', 'Spanish']);

        await menu.selectOption({ label: 'English' });
        await expectShown(dialog, ['subtitle-English']);
        await dialog.getByRole('button', { name: 'CLOSE', exact: true }).click();
        await expect(dialog).toBeHidden();
        await page.getByRole('button', { name: 'PLAY: Fake Anime EP 1' }).click();

        await expectShown(dialog, ['subtitle-English']);
        expect(received).toEqual([]);
    });

    test('opens an episode with the full subtitle when the one that came as the default has only the forced lines', async () => {
        const { page } = session;
        await downloadWithSubtitles(page, [1]);
        const base = join(episodeFolder(1), 'Fake Anime Episode 1');
        const forced = 'WEBVTT\n\n1\n00:00:01.000 --> 00:00:03.000\nLetrero\n';
        writeFileSync(`${base}.vtt`, forced);
        writeFileSync(`${base}.subtitle-Spanish (Forced).vtt`, forced);
        writeFileSync(`${base}.subtitle-Spanish.vtt`, SPANISH_SUBTITLE);
        const dialog = await openPlayer(page);

        await expectShown(dialog, ['subtitle-Spanish']);
        await dialog.getByRole('button', { name: 'Settings' }).click();
        const menu = dialog.getByRole('combobox', { name: 'Subtitles' });
        await expect(menu.locator('option')).toHaveText(['Off', 'Spanish · Forced', 'English', 'Spanish']);
        await expect(menu).toHaveValue('subtitle-Spanish');
    });

    test('shows in the open player the subtitle whose translation ends, and again at the opening when it is made once more after being deleted', async () => {
        const { page } = session;
        await saveToken(page);
        await downloadWithSubtitles(page, [1]);
        await showEpisodes(page);
        hold = true;
        await confirmSeasonTranslation(page);
        await expect.poll(() => {
            return held.length;
        }).toBe(1);
        await page.getByRole('button', { name: 'PLAY: Fake Anime EP 1' }).click();
        const dialog = page.getByRole('dialog', { name: 'Fake Anime · EP 1' });
        await expectShown(dialog, ['default']);

        hold = false;
        held[0]?.();
        await expectShown(dialog, ['translated-Spanish']);
        expect(readFileSync(translatedFile(1), 'utf-8')).toBe(SPANISH_SUBTITLE);

        const manager = await openSubtitleManager(dialog);
        await manager.getByRole('button', { name: 'DELETE Spanish', exact: true }).click();
        await answerConfirm(page, 'Delete translated subtitle', 'DELETE');
        await expectShown(dialog, ['default']);
        expect(existsSync(translatedFile(1))).toBe(false);
        await manager.getByRole('button', { name: 'CLOSE' }).click();
        await dialog.getByRole('button', { name: 'CLOSE', exact: true }).click();
        await expect(dialog).toBeHidden();

        await confirmSeasonTranslation(page);
        await expect.poll(() => {
            return existsSync(translatedFile(1));
        }).toBe(true);
        await page.getByRole('button', { name: 'PLAY: Fake Anime EP 1' }).click();
        await expectShown(dialog, ['translated-Spanish']);
        expect(received).toHaveLength(2);
    });

    const OLD_SPANISH_SUBTITLE = 'WEBVTT\n\n1\n00:00:01.000 --> 00:00:03.000\nHola de antes\n';

    test('translates again in the player an episode that has the subtitle in the language already, and replaces it', async () => {
        const { page } = session;
        await saveToken(page);
        await downloadWithSubtitles(page, [1]);
        writeFileSync(translatedFile(1), OLD_SPANISH_SUBTITLE);
        const dialog = await openPlayer(page);
        await (await openSubtitleManager(dialog)).getByRole('button', { name: 'TRANSLATE SUBTITLE' }).click();
        const translate = page.getByRole('dialog', { name: 'Translate a subtitle' });
        await expect(translate.getByLabel('Translate into')).toHaveValue('Spanish');
        await expect(translate.getByTestId('translate-replace-note')).toHaveText('This episode already has the subtitle in this language. Translating again replaces it.');
        await expect(translate.getByText('2 lines, 1 requests, about 631 tokens of your account.')).toBeVisible();
        expect(readFileSync(translatedFile(1), 'utf-8')).toBe(OLD_SPANISH_SUBTITLE);
        await translate.getByRole('button', { name: 'TRANSLATE', exact: true }).click();

        await expect(translate).toBeHidden();
        await expect(page.locator('.toast--info .toast__message', { hasText: 'SUBTITLE TRANSLATED' })).toHaveText('SUBTITLE TRANSLATED INTO Spanish.');
        expect(received).toHaveLength(1);
        expect(received.map((request) => {
            return [request.path, request.authorization, request.body.messages[1]?.content];
        })).toEqual([['/v1/chat/completions', `Bearer ${TOKEN}`, '["Hello there","See you"]']]);
        expect(readFileSync(translatedFile(1), 'utf-8')).toBe(SPANISH_SUBTITLE);
    });

    test('names in the player the subtitles a source names "Language - Variant", and still skips the language for the translation', async () => {
        const { page } = session;
        await saveToken(page);
        await downloadWithSubtitles(page, [1]);
        ['English - Forced', 'Portuguese - Brazilian (SDH)', 'Spanish - Latin American'].forEach((label) => {
            writeFileSync(join(episodeFolder(1), `Fake Anime Episode 1.subtitle-${label}.vtt`), ENGLISH_SUBTITLE.replace('Hello there', label));
        });
        await showEpisodes(page);
        await expectNothingToTranslate(page);

        await page.getByRole('button', { name: 'PLAY: Fake Anime EP 1' }).click();
        const dialog = page.getByRole('dialog', { name: 'Fake Anime · EP 1' });
        await expect(dialog).toBeVisible();
        await dialog.getByRole('button', { name: 'Settings' }).click();
        const menu = dialog.getByRole('combobox', { name: 'Subtitles' });
        await expect(menu.locator('option')).toHaveText(['Off', 'Default', 'English', 'English · Forced', 'Portuguese (Brazil) · SDH', 'Spanish (Latin America)']);
        await menu.selectOption({ label: 'Portuguese (Brazil) · SDH' });
        await expect(menu).toHaveValue('subtitle-Portuguese - Brazilian (SDH)');
        expect(received).toEqual([]);
    });

    test('translates only the episodes of a season that do not have the subtitle in the language yet, and offers nothing once all have it', async () => {
        const { page } = session;
        await saveToken(page);
        await downloadWithSubtitles(page, [1, 2]);
        writeFileSync(translatedFile(1), OLD_SPANISH_SUBTITLE);
        await showEpisodes(page);
        await page.getByRole('button', { name: 'TRANSLATE SUBTITLES: Fake Anime' }).click();
        await expect(page.getByRole('dialog', { name: 'Translate the subtitles?' })).toContainText('Translate the subtitles of 1 episode into Spanish with your account? It is a request to the provider, and the cost is yours.');
        await answerConfirm(page, 'Translate the subtitles?', 'CONFIRM');

        await expect.poll(() => {
            return existsSync(translatedFile(2));
        }, { timeout: 20000 }).toBe(true);
        expect(readFileSync(translatedFile(2), 'utf-8')).toBe(SPANISH_SUBTITLE);
        expect(readFileSync(translatedFile(1), 'utf-8')).toBe(OLD_SPANISH_SUBTITLE);
        expect(received).toHaveLength(1);
        expect(received.map((request) => {
            return [request.path, request.authorization, request.body.messages[1]?.content];
        })).toEqual([['/v1/chat/completions', `Bearer ${TOKEN}`, '["Hello there","See you"]']]);
        await expectNothingToTranslate(page);
        await expect(page.getByRole('alert')).toHaveCount(0);
    });

    test('shows nothing for a season whose episodes all have the subtitle in the language of the anime subtitles, and offers it again once that language changes', async () => {
        const { page } = session;
        await saveToken(page);
        await downloadWithSubtitles(page, [1, 2]);
        writeFileSync(translatedFile(1), OLD_SPANISH_SUBTITLE);
        writeFileSync(join(episodeFolder(2), 'Fake Anime Episode 2.subtitle-Spanish (- Spanish(Latin America)).vtt'), OLD_SPANISH_SUBTITLE);
        await showEpisodes(page);

        await expectNothingToTranslate(page);
        expect(received).toEqual([]);
        expect(readFileSync(translatedFile(1), 'utf-8')).toBe(OLD_SPANISH_SUBTITLE);
        expect(existsSync(translatedFile(2))).toBe(false);

        await page.getByRole('navigation', { name: 'Anime' }).getByRole('button', { name: 'SETTINGS', exact: true }).click();
        await page.getByLabel('Anime subtitles', { exact: true }).selectOption('German');
        await expect.poll(() => {
            return (JSON.parse(readFileSync(join(session.userData, 'settings.json'), 'utf-8')) as { animeSubtitles: string }).animeSubtitles;
        }).toBe('German');
        await showEpisodes(page);
        await page.getByRole('button', { name: 'TRANSLATE SUBTITLES: Fake Anime' }).click();
        await expect(page.getByRole('dialog', { name: 'Translate the subtitles?' })).toContainText('Translate the subtitles of 2 episodes into German with your account?');
        await answerConfirm(page, 'Translate the subtitles?', 'CANCEL');
        expect(received).toEqual([]);
    });

    test('has only SEE PROGRESS while a season is translated, also when that screen is opened and closed, and STOP ALL there stops everything', async () => {
        const { page } = session;
        hold = true;
        await saveToken(page);
        await downloadWithSubtitles(page, [1, 2]);
        await showEpisodes(page);
        await confirmSeasonTranslation(page);
        const seeProgress = page.getByRole('button', { name: 'SEE PROGRESS', exact: true });
        await expect(seeProgress).toBeVisible();
        await expect(page.getByText(/Translating subtitles/)).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'STOP', exact: true })).toHaveCount(0);

        await seeProgress.click();
        await expect(page.getByRole('region', { name: 'TRANSLATING (2)' })).toBeVisible();
        await page.getByRole('button', { name: 'BACK', exact: true }).click();

        await expect(seeProgress).toBeVisible({ timeout: 1000 });
        expect(await page.getByRole('button', { name: 'TRANSLATE SUBTITLES: Fake Anime' }).count()).toBe(0);
        expect(received).toHaveLength(1);

        await seeProgress.click();
        await page.getByRole('button', { name: 'STOP ALL', exact: true }).click();
        const stopAll = page.getByRole('dialog', { name: 'Stop all the subtitles?' });
        await expect(stopAll).toContainText('Every subtitle being translated or created, and the ones waiting, is cancelled and nothing of it is saved.');
        await answerConfirm(page, 'Stop all the subtitles?', 'BACK');
        await expect(page.getByRole('region', { name: 'TRANSLATING (2)' })).toBeVisible();

        await page.getByRole('button', { name: 'STOP ALL', exact: true }).click();
        await answerConfirm(page, 'Stop all the subtitles?', 'STOP ALL');
        await expect(page.getByText('// NO SUBTITLE IS BEING TRANSLATED OR CREATED.')).toBeVisible();
        await expect(page.getByRole('button', { name: 'Downloads going on: 0' })).toBeVisible();
        expect(received).toHaveLength(1);
        expect(existsSync(translatedFile(1))).toBe(false);
        expect(existsSync(translatedFile(2))).toBe(false);

        await page.getByRole('button', { name: 'BACK', exact: true }).click();
        await expect(page.getByRole('button', { name: 'TRANSLATE SUBTITLES: Fake Anime' })).toBeVisible();
    });
});

test.describe('creating the subtitle of an episode from its audio', () => {
    const SPEECH_TOKEN = 'sk-e2e-speech';
    const TRANSLATION_TOKEN = 'sk-e2e-translation';
    const FFMPEG = join(ROOT, 'resources', 'bin', `ffmpeg${EXE}`);
    test.skip(!existsSync(FFMPEG), 'needs the bundled ffmpeg to make a video: run `npm run fetch-binaries`');

    interface SpeechRequest {
        method: string | undefined;
        path: string;
        authorization: string | undefined;
        contentType: string | undefined;
        form: string;
        fileStart: number[];
    }

    interface ChatRequest {
        path: string;
        authorization: string | undefined;
        body: { model: string; messages: Array<{ role: string; content: string }> };
    }

    interface GeminiRequest {
        path: string;
        key: string | undefined;
        body: {
            model: string;
            input: Array<{ type: string; mime_type: string; data: string }>;
            generation_config?: {
                transcription_config?: {
                    language_codes?: string[];
                    mode?: {
                        type?: string;
                        diarization_mode?: string;
                        timestamp_granularities?: string[];
                    };
                };
            };
        };
    }

    const FIRST_PART = 'WEBVTT\n\n00:01.000 --> 00:03.000\nPart one\n';
    const SECOND_PART = 'WEBVTT\n\n00:02.000 --> 00:04.000\nPart two\n';
    const TRANSCRIBED = /^WEBVTT\n\n00:00:01\.000 --> 00:00:03\.000\nPart one\n\n00:10:02\.\d{3} --> 00:10:04\.\d{3}\nPart two\n$/;
    const TRANSLATED = /^WEBVTT\n\n00:00:01\.000 --> 00:00:03\.000\nES: Part one\n\n00:10:02\.\d{3} --> 00:10:04\.\d{3}\nES: Part two\n$/;
    const AUDIO_TEXT = /^11 min · about 2\.5 MiB · 2 requests$/;

    let server: Server;
    let baseUrl: string;
    let received: SpeechRequest[];
    let chats: ChatRequest[];
    let geminis: GeminiRequest[];
    let answerWith: number;
    let refuseTranslations: boolean;
    let noTimestamps: boolean;
    let hold: boolean;
    let holdChat: boolean;
    let held: Array<() => void> = [];

    function releaseHeld(): void {
        hold = false;
        held.splice(0).forEach((answer) => {
            answer();
        });
    }

    test.beforeAll(async () => {
        received = [];
        chats = [];
        geminis = [];
        server = createServer((request, response) => {
            const chunks: Buffer[] = [];
            request.on('data', (chunk: Buffer) => {
                chunks.push(chunk);
            });
            request.on('end', () => {
                const body = Buffer.concat(chunks);
                const path = request.url ?? '';
                if (path === '/v1beta/interactions') {
                    geminis.push({ path, key: request.headers['x-goog-api-key'] as string | undefined, body: JSON.parse(body.toString('utf-8')) as GeminiRequest['body'] });
                    const partNumber = geminis.length;
                    const start = partNumber === 1 ? '1.0s' : '2.0s';
                    const end = partNumber === 1 ? '3.0s' : '4.0s';
                    response.writeHead(200, { 'Content-Type': 'application/json' }).end(
                        JSON.stringify({
                            status: 'completed',
                            outputs: [
                                {
                                    annotations: [
                                        { type: 'word_info', text: `Parte${partNumber}`, start_offset: start, end_offset: end, speaker: `spk_${partNumber - 1}` }
                                    ]
                                }
                            ]
                        })
                    );
                    return;
                }
                if (path === '/v1/chat/completions') {
                    const parsed = JSON.parse(body.toString('utf-8')) as ChatRequest['body'];
                    chats.push({ path, authorization: request.headers.authorization, body: parsed });
                    if (holdChat) {
                        return;
                    }
                    const items = JSON.parse(parsed.messages[1]?.content ?? '[]') as Array<{ i: number; source: string }>;
                    const translated = items.map((item) => {
                        return { i: item.i, text: `ES: ${item.source}` };
                    });
                    response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(translated) } }] }));
                    return;
                }
                const form = body.toString('latin1');
                const marker = 'Content-Type: audio/mpeg\r\n\r\n';
                const fileStart = form.indexOf(marker);
                received.push({
                    method: request.method,
                    path,
                    authorization: request.headers.authorization,
                    contentType: request.headers['content-type'],
                    form: fileStart === -1 ? form : form.slice(0, fileStart + marker.length) + form.slice(form.indexOf('\r\n--', fileStart)),
                    fileStart: fileStart === -1 ? [] : [...body.subarray(fileStart + marker.length, fileStart + marker.length + 3)]
                });
                if (hold) {
                    held.push(() => {
                        answerSpeech(response, path, form);
                    });
                    return;
                }
                answerSpeech(response, path, form);
            });
        });
        function answerSpeech(response: ServerResponse, path: string, form: string): void {
            const piece = /name="response_format"\r\n\r\njson/.test(form) ? /filename="piece-(\d+)\.mp3"/.exec(form) : null;
            if (piece !== null) {
                response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ text: `Line ${piece[1]}`, usage: { type: 'duration', seconds: 3 } }));
                return;
            }
            if (noTimestamps) {
                const translations = path === '/v1/audio/translations';
                const message = translations
                    ? { error: { message: 'Invalid URL (POST /v1/audio/translations)', type: 'invalid_request_error' } }
                    : { error: { message: "response_format 'vtt' is not compatible with model 'gpt-transcribe-api-ev3'. Use 'json' or 'text' instead.", type: 'invalid_request_error', param: 'response_format', code: 'unsupported_value' } };
                response.writeHead(translations ? 404 : 400, { 'Content-Type': 'application/json' }).end(JSON.stringify(message));
                return;
            }
            if (answerWith !== 200 || (refuseTranslations && path === '/v1/audio/translations')) {
                response.writeHead(answerWith === 200 ? 400 : answerWith, { 'Content-Type': 'text/plain' }).end('the service says no');
                return;
            }
            const answered = received.filter((entry) => {
                return entry.path === path;
            }).length;
            response.writeHead(200, { 'Content-Type': 'text/vtt' }).end(answered === 1 ? FIRST_PART : SECOND_PART);
        }
        await new Promise<void>((resolveListening) => {
            server.listen(0, '127.0.0.1', resolveListening);
        });
        baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });

    test.afterAll(async () => {
        server.closeAllConnections();
        await new Promise<void>((resolveClosed) => {
            server.close(() => {
                resolveClosed();
            });
        });
    });

    test.beforeEach(async () => {
        received.length = 0;
        chats.length = 0;
        geminis.length = 0;
        answerWith = 200;
        refuseTranslations = false;
        noTimestamps = false;
        hold = false;
        holdChat = false;
        held = [];
        await relaunch();
    });

    async function relaunch(extra: Record<string, string> = {}): Promise<void> {
        const { userData } = session;
        await session.app.close();
        session = await launch(
            userData,
            {
                transcribeProvider: 'custom',
                transcribeModel: 'whisper-1',
                transcribeBaseUrl: `${baseUrl}/v1`,
                translateProvider: 'custom',
                translateModel: 'fake-model',
                translateBaseUrl: `${baseUrl}/v1`,
                animeSubtitles: 'Spanish',
                ...extra
            },
            { PULLWAVE_FAKE_SECRETS: '1' }
        );
    }

    function episodeFolder(episode = 1): string {
        return join(session.animeDir, 'Fake Anime', 'Season 1', `Episode ${episode}`);
    }

    function generatedFile(language: string, episode = 1): string {
        return join(episodeFolder(episode), `Fake Anime Episode ${episode}.generated-${language}.vtt`);
    }

    function writeSpokenPcm(filePath: string): void {
        const sampleRate = 16000;
        const totalSamples = sampleRate * 10;
        const pcm = Buffer.alloc(totalSamples * 2);
        for (let index = 0; index < totalSamples; index += 1) {
            const time = index / sampleRate;
            const sample = time % 3 >= 1 ? Math.round(0.25 * Math.sin(2 * Math.PI * 1000 * time) * 32767) : 0;
            pcm.writeInt16LE(sample, index * 2);
        }
        writeFileSync(filePath, pcm);
    }

    async function downloadWithoutSubtitle(page: Page, withAudio = true, lines = false): Promise<void> {
        await openAnimeTab(page);
        await openFirstResult(page);
        await downloadFromLibrary(page, [1]);
        await waitForDownloaded(page);
        encodeWithoutSubtitle(1, withAudio, lines);
    }

    async function downloadSeasonWithoutSubtitles(page: Page, episodes: number[]): Promise<void> {
        await openAnimeTab(page);
        await openFirstResult(page);
        await downloadFromLibrary(page, episodes);
        await expect(page.getByRole('button', { name: 'DOWNLOADS (0)' })).toBeVisible({ timeout: 20000 });
        await expect.poll(() => {
            return episodes.every((episode) => {
                return existsSync(episodeFolder(episode));
            });
        }, { timeout: 20000 }).toBe(true);
        episodes.forEach((episode) => {
            encodeWithoutSubtitle(episode, true, false);
        });
    }

    function encodeWithoutSubtitle(episode: number, withAudio: boolean, lines: boolean): void {
        const video = readdirSync(episodeFolder(episode)).find((name) => {
            return name.endsWith('.mp4');
        }) as string;
        const target = join(episodeFolder(episode), video);
        const silent = ['-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono', '-t', '650', '-c:a', 'aac'];
        const pcmPath = join(workDir, 'spoken.pcm');
        try {
            let input: string[];
            if (!withAudio) {
                input = ['-f', 'lavfi', '-i', 'testsrc=duration=2:size=64x64:rate=5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p'];
            } else if (lines) {
                writeSpokenPcm(pcmPath);
                input = ['-f', 's16le', '-ar', '16000', '-ac', '1', '-i', pcmPath, '-c:a', 'libmp3lame', '-b:a', '64k'];
            } else {
                input = silent;
            }
            const encoded = spawnSync(FFMPEG, ['-nostdin', '-y', '-loglevel', 'info', ...input, target], {
                encoding: 'utf-8',
                stdio: ['ignore', 'ignore', 'pipe'],
                timeout: 30_000
            });
            if (encoded.error || encoded.status !== 0) {
                const detail = encoded.error ? encoded.error.message : `exit ${String(encoded.status)}`;
                throw new Error(`ffmpeg failed (${detail}): ${encoded.stderr}`);
            }
        } finally {
            rmSync(pcmPath, { force: true });
        }
        readdirSync(episodeFolder(episode)).filter((name) => {
            return name.endsWith('.vtt');
        }).forEach((name) => {
            rmSync(join(episodeFolder(episode), name));
        });
    }

    async function openPlayer(page: Page): Promise<Locator> {
        await page.getByRole('button', { name: 'LIBRARY', exact: true }).click();
        await page.getByRole('button', { name: 'OPEN SERIES: Fake Anime' }).click();
        await page.getByRole('button', { name: 'SHOW EPISODES: Fake Anime', exact: true }).click();
        await page.getByRole('button', { name: 'PLAY: Fake Anime EP 1' }).click();
        const dialog = page.getByRole('dialog', { name: 'Fake Anime · EP 1' });
        await expect(dialog).toBeVisible();
        return dialog;
    }

    async function saveTokens(page: Page, translation = false): Promise<void> {
        await openAnimeSettings(page);
        await expect(page.getByLabel('Speech-to-text service', { exact: true })).toHaveValue('custom');
        await expect(page.getByLabel('Speech-to-text model', { exact: true })).toHaveValue('whisper-1');
        await expect(page.getByLabel('Speech-to-text address (optional)', { exact: true })).toHaveValue(`${baseUrl}/v1`);
        await expect(page.getByLabel('Language spoken in the audio', { exact: true })).toHaveCount(0);
        await expect(page.getByText('No token is saved for this service.')).toBeVisible();
        await expect(page.getByLabel('Speech-to-text token (API key)', { exact: true })).toHaveAttribute('type', 'password');
        await page.getByLabel('Speech-to-text token (API key)', { exact: true }).fill(SPEECH_TOKEN);
        await page.getByRole('button', { name: 'SAVE SPEECH TOKEN' }).click();
        await expect(page.getByText('A token is saved for this service.')).toBeVisible();
        if (translation) {
            await page.getByLabel('Token (API key)', { exact: true }).fill(TRANSLATION_TOKEN);
            await page.getByRole('button', { name: 'SAVE TOKEN' }).click();
            await expect(page.getByText('A token is saved for this provider.')).toBeVisible();
        }
    }

    async function openGenerateDialog(page: Page, audio: string, subtitle: string, audioText: RegExp = AUDIO_TEXT): Promise<{ player: Locator; create: Locator }> {
        const player = await openPlayer(page);
        const manager = await openSubtitleManager(player);
        await expect(manager.getByRole('button', { name: 'TRANSLATE SUBTITLE' })).toHaveCount(0);
        await manager.getByRole('button', { name: 'CREATE SUBTITLE' }).click();
        const create = page.getByRole('dialog', { name: 'Create a subtitle' });
        await expect(create).toBeVisible();
        await create.getByLabel('Language of the audio', { exact: true }).selectOption(audio);
        await create.getByLabel('Language of the subtitle', { exact: true }).selectOption(subtitle);
        await expect(create.getByText(audioText)).toBeVisible();
        return { player, create };
    }

    test('keeps the token of the speech to text apart from the one of the translation, encrypted, and never shows it again', async () => {
        const { page, userData } = session;
        await saveTokens(page);
        await expect(page.getByLabel('Speech-to-text token (API key)', { exact: true })).toHaveValue('');
        await expect(page.getByRole('button', { name: 'REMOVE SPEECH TOKEN' })).toBeVisible();
        await expect(page.getByText('No token is saved for this provider.')).toBeVisible();
        const tokens = JSON.parse(readFileSync(join(userData, 'llm-tokens.json'), 'utf-8')) as Record<string, string>;
        expect(Object.keys(tokens)).toEqual(['speech-custom']);
        expect(Buffer.from(tokens['speech-custom'] as string, 'base64').toString('utf-8')).toBe(SPEECH_TOKEN);
        await expect.poll(() => {
            return readFileSync(join(userData, 'settings.json'), 'utf-8');
        }).not.toContain(SPEECH_TOKEN);
    });

    test('asks for the two languages, says what will be sent before it starts, and transcribes the audio in parts when the subtitle is in the language that is spoken', { tag: '@windows' }, async () => {
        const { page } = session;
        await saveTokens(page);
        await downloadWithoutSubtitle(page);
        const { player, create } = await openGenerateDialog(page, 'Japanese', 'Japanese');
        await expect(create.getByTestId('generate-plan')).toHaveText('The audio is transcribed in Japanese.');
        const facts = create.getByRole('region', { name: 'What will be sent' });
        await expect(facts.getByText('Only the audio of the episode is sent, never the video.')).toBeVisible();
        await expect(facts.getByText('Other (OpenAI-compatible) · whisper-1')).toBeVisible();
        await expect(facts.getByText('Translation (the text only)')).toHaveCount(0);
        expect(received).toEqual([]);

        await create.getByRole('button', { name: 'CREATE', exact: true }).click();
        await expect(create).toBeHidden({ timeout: 60000 });
        await expect(page.locator('.toast--info .toast__message', { hasText: 'SUBTITLE CREATED' })).toHaveText('SUBTITLE CREATED IN Japanese.');

        expect(received).toHaveLength(2);
        received.forEach((request, index) => {
            expect({ method: request.method, path: request.path, authorization: request.authorization }).toEqual({
                method: 'POST',
                path: '/v1/audio/transcriptions',
                authorization: `Bearer ${SPEECH_TOKEN}`
            });
            expect(request.contentType?.startsWith('multipart/form-data; boundary=')).toBe(true);
            expect(request.form).toContain('name="model"\r\n\r\nwhisper-1');
            expect(request.form).toContain('name="language"\r\n\r\nja');
            expect(request.form).toContain('name="response_format"\r\n\r\nvtt');
            expect(request.form).toContain(`name="file"; filename="part-${index}.mp3"`);
            expect(request.fileStart[0] === 0x49 || request.fileStart[0] === 0xff).toBe(true);
        });
        expect(chats).toEqual([]);
        const written = readFileSync(generatedFile('Japanese'), 'utf-8');
        expect(written).toMatch(TRANSCRIBED);

        const manager = session.page.getByRole('dialog', { name: 'Manage subtitles' });
        await expect(manager.getByRole('button', { name: 'TRANSLATE SUBTITLE' })).toBeVisible();
        await expect(manager.getByRole('button', { name: 'CREATE SUBTITLE' })).toBeVisible();
        await openPlayerSettingsAfter(manager, player);
        await expect(player.getByRole('combobox', { name: 'Subtitles' })).toHaveValue('generated-Japanese');
        const served = await session.app.evaluate(async ({ net }, target) => {
            const response = await net.fetch(target);
            const headers: Record<string, string> = {};
            response.headers.forEach((value, key) => {
                headers[key] = value;
            });
            return { status: response.status, headers, body: await response.text() };
        }, 'pullwave-media://subtitle/1/generated-Japanese');
        expect(served.status).toBe(200);
        expect(served.headers['content-type']).toBe('text/vtt; charset=utf-8');
        expect(served.body).toBe(written);
    });

    test('has the audio translated into English at once by the speech service, without using the language model, and saves only the subtitle in English', async () => {
        const { page } = session;
        await saveTokens(page);
        await downloadWithoutSubtitle(page);
        const { create } = await openGenerateDialog(page, 'Japanese', 'English');
        await expect(create.getByTestId('generate-plan')).toHaveText('The audio, spoken in Japanese, is written in English at once by the speech service.');
        await expect(create.getByRole('region', { name: 'What will be sent' }).getByText('Translation (the text only)')).toHaveCount(0);
        await create.getByRole('button', { name: 'CREATE', exact: true }).click();
        await expect(create).toBeHidden({ timeout: 60000 });
        await expect(page.locator('.toast--info .toast__message', { hasText: 'SUBTITLE CREATED' })).toHaveText('SUBTITLE CREATED IN English.');

        expect(
            received.map((request) => {
                return request.path;
            })
        ).toEqual(['/v1/audio/translations', '/v1/audio/translations']);
        received.forEach((request) => {
            expect(request.authorization).toBe(`Bearer ${SPEECH_TOKEN}`);
            expect(request.form).toContain('name="model"\r\n\r\nwhisper-1');
            expect(request.form).toContain('name="response_format"\r\n\r\nvtt');
            expect(request.form).not.toContain('name="language"');
        });
        expect(chats).toEqual([]);
        expect(readFileSync(generatedFile('English'), 'utf-8')).toMatch(TRANSCRIBED);
        expect(existsSync(generatedFile('Japanese'))).toBe(false);
    });

    test('transcribes the audio and has the language model translate the text for any other language, saving only the subtitle in that language', async () => {
        const { page } = session;
        await saveTokens(page, true);
        await downloadWithoutSubtitle(page);
        const { create } = await openGenerateDialog(page, 'Japanese', 'Spanish');
        await expect(create.getByTestId('generate-plan')).toHaveText('The audio is transcribed in Japanese, then the text is translated into Spanish.');
        const facts = create.getByRole('region', { name: 'What will be sent' });
        await expect(facts.getByText('Translation (the text only)')).toBeVisible();
        await expect(facts.getByText('Other (OpenAI-compatible) · fake-model')).toBeVisible();
        await create.getByRole('button', { name: 'CREATE', exact: true }).click();
        await expect(create).toBeHidden({ timeout: 60000 });
        await expect(page.locator('.toast--info .toast__message', { hasText: 'SUBTITLE CREATED' })).toHaveText('SUBTITLE CREATED IN Spanish.');

        expect(
            received.map((request) => {
                return [request.path, request.authorization];
            })
        ).toEqual([
            ['/v1/audio/transcriptions', `Bearer ${SPEECH_TOKEN}`],
            ['/v1/audio/transcriptions', `Bearer ${SPEECH_TOKEN}`]
        ]);
        expect(received[0]?.form).toContain('name="language"\r\n\r\nja');
        expect(chats).toHaveLength(1);
        expect(chats[0]?.path).toBe('/v1/chat/completions');
        expect(chats[0]?.authorization).toBe(`Bearer ${TRANSLATION_TOKEN}`);
        expect(chats[0]?.body.model).toBe('fake-model');
        expect(chats[0]?.body.messages[0]?.content).toContain('Translate each string into Spanish.');
        expect(chats[0]?.body.messages[1]?.content).toBe('["Part one","Part two"]');
        expect(readFileSync(generatedFile('Spanish'), 'utf-8')).toMatch(TRANSLATED);
        expect(existsSync(generatedFile('Japanese'))).toBe(false);
    });

    async function launchWithOpenAi(): Promise<Page> {
        const { userData } = session;
        await session.app.close();
        session = await launch(
            userData,
            {
                transcribeProvider: 'openai',
                transcribeModel: 'whisper-1',
                transcribeBaseUrl: `${baseUrl}/v1`,
                translateProvider: 'custom',
                translateModel: 'fake-model',
                translateBaseUrl: `${baseUrl}/v1`,
                animeSubtitles: 'Spanish'
            },
            { PULLWAVE_FAKE_SECRETS: '1' }
        );
        const { page } = session;
        await openAnimeSettings(page);
        await expect(page.getByLabel('Speech-to-text service', { exact: true })).toHaveValue('openai');
        await expect(page.getByLabel('Speech-to-text service', { exact: true }).locator('option:checked')).toHaveText('OpenAI (gpt-transcribe)');
        await expect(page.getByLabel('Speech-to-text model', { exact: true })).toHaveValue('gpt-transcribe');
        await expect(page.getByLabel('Speech-to-text model', { exact: true })).toBeDisabled();
        await expect(page.getByText('With OpenAI the model is always gpt-transcribe: the audio is cut at its pauses and each piece is transcribed with what was said before it, so the times of the lines come from the cuts. With Gemini the model is always gemini-transcribe-1: it transcribes the audio with word-level timestamps and speaker separation, paired with the translation service when needed. With "Other", the model has to give the times of the lines in WebVTT, such as whisper-1.')).toBeVisible();
        await page.getByLabel('Speech-to-text token (API key)', { exact: true }).fill(SPEECH_TOKEN);
        await page.getByRole('button', { name: 'SAVE SPEECH TOKEN' }).click();
        await expect(page.getByText('A token is saved for this service.')).toBeVisible();
        await page.getByLabel('Token (API key)', { exact: true }).fill(TRANSLATION_TOKEN);
        await page.getByRole('button', { name: 'SAVE TOKEN' }).click();
        await expect(page.getByText('A token is saved for this provider.')).toBeVisible();
        const tokens = JSON.parse(readFileSync(join(userData, 'llm-tokens.json'), 'utf-8')) as Record<string, string>;
        expect(Object.keys(tokens).sort()).toEqual(['custom', 'speech-openai']);
        return page;
    }

    const LINES_AUDIO_TEXT = /^1 min · about 39\.1 KiB · 3 requests$/;
    const LINES_TIMES = ['00:00:00.750 --> 00:00:03.000', '00:00:03.750 --> 00:00:06.000', '00:00:06.750 --> 00:00:09.000'];

    function linesVtt(prefix: string): string {
        return `WEBVTT\n\n${LINES_TIMES.map((timing, index) => {
            return `${timing}\n${prefix}Line ${index}`;
        }).join('\n\n')}\n`;
    }

    function expectPiecesAsked(): void {
        expect(received).toHaveLength(3);
        const names = received.map((request) => {
            return /filename="(piece-\d+\.mp3)"/.exec(request.form)?.[1];
        });
        expect([...names].sort()).toEqual(['piece-0.mp3', 'piece-1.mp3', 'piece-2.mp3']);
        received.forEach((request) => {
            expect({ method: request.method, path: request.path, authorization: request.authorization }).toEqual({
                method: 'POST',
                path: '/v1/audio/transcriptions',
                authorization: `Bearer ${SPEECH_TOKEN}`
            });
            expect(request.contentType?.startsWith('multipart/form-data; boundary=')).toBe(true);
            expect(request.form).toContain('name="model"\r\n\r\ngpt-transcribe');
            expect(request.form).toContain('name="language"\r\n\r\nja');
            expect(request.form).toContain('name="response_format"\r\n\r\njson');
            expect(request.form).toContain('name="prompt"\r\n\r\nFake Anime\r\n');
            expect(request.fileStart[0] === 0x49 || request.fileStart[0] === 0xff).toBe(true);
        });
    }

    test('with OpenAI, cuts the audio at its pauses, asks gpt-transcribe for the text of each piece with the name of the series, and saves the lines with the times of their speech, never translating audio spoken in the language of the subtitle', { tag: '@windows' }, async () => {
        test.slow();
        const page = await launchWithOpenAi();
        await downloadWithoutSubtitle(page, true, true);
        const { player, create } = await openGenerateDialog(page, 'Japanese', 'Japanese', LINES_AUDIO_TEXT);
        await expect(create.getByTestId('generate-plan')).toHaveText('The audio is transcribed in Japanese.');
        const facts = create.getByRole('region', { name: 'What will be sent' });
        await expect(facts.getByText('OpenAI (gpt-transcribe) · gpt-transcribe')).toBeVisible();
        await expect(facts.getByText('Translation (the text only)')).toHaveCount(0);
        expect(received).toEqual([]);

        await create.getByRole('button', { name: 'CREATE', exact: true }).click();
        await expect(create).toBeHidden({ timeout: 30000 });
        await expect(page.locator('.toast--info .toast__message', { hasText: 'SUBTITLE CREATED' })).toHaveText('SUBTITLE CREATED IN Japanese.');
        expectPiecesAsked();
        expect(chats).toEqual([]);
        expect(readFileSync(generatedFile('Japanese'), 'utf-8')).toBe(linesVtt(''));
        await openPlayerSettingsAfter(player.page().getByRole('dialog', { name: 'Manage subtitles' }), player);
        await expect(player.getByRole('combobox', { name: 'Subtitles' })).toHaveValue('generated-Japanese');
    });

    test('with OpenAI, transcribes the audio and has the language model translate it even into English, telling it the lines were heard from the audio of the series', async () => {
        const page = await launchWithOpenAi();
        await downloadWithoutSubtitle(page, true, true);
        const { create } = await openGenerateDialog(page, 'Japanese', 'English', LINES_AUDIO_TEXT);
        await expect(create.getByTestId('generate-plan')).toHaveText('The audio is transcribed in Japanese, then the text is translated into English.');
        const facts = create.getByRole('region', { name: 'What will be sent' });
        await expect(facts.getByText('Translation (the text only)')).toBeVisible();
        await expect(facts.getByText('Other (OpenAI-compatible) · fake-model')).toBeVisible();

        await create.getByRole('button', { name: 'CREATE', exact: true }).click();
        await expect(create).toBeHidden({ timeout: 30000 });
        await expect(page.locator('.toast--info .toast__message', { hasText: 'SUBTITLE CREATED' })).toHaveText('SUBTITLE CREATED IN English.');
        expectPiecesAsked();
        expect(chats).toHaveLength(1);
        expect(chats[0]?.path).toBe('/v1/chat/completions');
        expect(chats[0]?.authorization).toBe(`Bearer ${TRANSLATION_TOKEN}`);
        expect(chats[0]?.body).toEqual({
            model: 'fake-model',
            messages: [
                { role: 'system', content: systemPromptFor('English', { title: 'Fake Anime' }) },
                { role: 'user', content: '[{"i":1,"source":"Line 0"},{"i":2,"source":"Line 1"},{"i":3,"source":"Line 2"}]' }
            ]
        });
        expect(readFileSync(generatedFile('English'), 'utf-8')).toBe(linesVtt('ES: '));
        expect(existsSync(generatedFile('Japanese'))).toBe(false);
    });

    test('uses Gemini locked to gemini-transcribe-1 via Interactions API and translates the transcript with speaker turns', async () => {
        const { userData } = session;
        await session.app.close();
        session = await launch(
            userData,
            {
                transcribeProvider: 'gemini',
                transcribeModel: 'legacy-model-ignored',
                transcribeBaseUrl: `${baseUrl}/v1beta`,
                translateProvider: 'custom',
                translateModel: 'fake-model',
                translateBaseUrl: `${baseUrl}/v1`,
                animeSubtitles: 'Portuguese'
            },
            { PULLWAVE_FAKE_SECRETS: '1' }
        );
        const { page } = session;
        await openAnimeSettings(page);
        await expect(page.getByLabel('Speech-to-text service', { exact: true })).toHaveValue('gemini');
        await expect(page.getByLabel('Speech-to-text model', { exact: true })).toHaveValue('gemini-transcribe-1');
        await expect(page.getByLabel('Speech-to-text model', { exact: true })).toBeDisabled();
        await page.getByLabel('Speech-to-text token (API key)', { exact: true }).fill('gem-key');
        await page.getByRole('button', { name: 'SAVE SPEECH TOKEN' }).click();
        await expect(page.getByText('A token is saved for this service.')).toBeVisible();
        await page.getByLabel('Token (API key)', { exact: true }).fill(TRANSLATION_TOKEN);
        await page.getByRole('button', { name: 'SAVE TOKEN' }).click();
        await expect(page.getByText('A token is saved for this provider.')).toBeVisible();
        const tokens = JSON.parse(readFileSync(join(userData, 'llm-tokens.json'), 'utf-8')) as Record<string, string>;
        expect(Object.keys(tokens).sort()).toEqual(['custom', 'speech-gemini']);

        await downloadWithoutSubtitle(page);
        const { create } = await openGenerateDialog(page, 'Japanese', 'Portuguese (Brazil)', AUDIO_TEXT);
        await expect(create.getByTestId('generate-plan')).toHaveText('The audio is transcribed in Japanese, then the text is translated into Portuguese (Brazil).');
        const facts = create.getByRole('region', { name: 'What will be sent' });
        await expect(facts.getByText('Gemini (gemini-transcribe-1) · gemini-transcribe-1')).toBeVisible();
        await expect(facts.getByText('Translation (the text only)')).toBeVisible();
        expect(geminis).toEqual([]);

        await create.getByRole('button', { name: 'CREATE', exact: true }).click();
        await expect(create).toBeHidden({ timeout: 60000 });
        await expect(page.locator('.toast--info .toast__message', { hasText: 'SUBTITLE CREATED' })).toHaveText('SUBTITLE CREATED IN Portuguese (Brazil).');

        expect(geminis).toHaveLength(2);
        geminis.forEach((request) => {
            expect(request.path).toBe('/v1beta/interactions');
            expect(request.key).toBe('gem-key');
            expect(request.body.model).toBe('gemini-transcribe-1');
            expect(request.body.generation_config?.transcription_config).toEqual({
                language_codes: ['ja-JP'],
                mode: {
                    type: 'verbatim',
                    diarization_mode: 'speaker',
                    timestamp_granularities: ['word']
                }
            });
            const audio = request.body.input[0];
            expect(audio?.type).toBe('audio');
            expect(audio?.mime_type).toBe('audio/mp3');
            const first = Buffer.from(audio?.data ?? '', 'base64')[0];
            expect(first === 0x49 || first === 0xff).toBe(true);
        });
        expect(received).toEqual([]);
        expect(chats).toHaveLength(1);
        expect(chats[0]?.body.messages[0]?.content).toContain('1: p1_spk_0, 2: p2_spk_1');
        expect(chats[0]?.body.messages[1]?.content).toBe('["Parte1","Parte2"]');
        expect(readFileSync(generatedFile('Portuguese (Brazil)'), 'utf-8')).toMatch(
            /^WEBVTT\n\n00:00:00\.800 --> 00:00:02\.400\nES: Parte1\n\n00:10:01\.\d{3} --> 00:10:03\.\d{3}\nES: Parte2\n$/
        );
        expect(existsSync(generatedFile('Japanese'))).toBe(false);
    });

    test('shows the steps, the parts sent and the time while it goes on, and warns when the service refuses to translate the audio at once', async () => {
        const { page } = session;
        refuseTranslations = true;
        holdChat = true;
        await saveTokens(page, true);
        await downloadWithoutSubtitle(page);
        const { create } = await openGenerateDialog(page, 'Japanese', 'English');
        await create.getByRole('button', { name: 'CREATE', exact: true }).click();
        const progress = create.getByRole('region', { name: 'Progress' });
        await expect(progress).toBeVisible();
        await expect(create.getByLabel('Language of the audio', { exact: true })).toBeDisabled();
        await expect(create.getByRole('button', { name: 'CLOSE' })).toBeDisabled();
        await expect(progress.getByRole('progressbar', { name: 'Progress of the subtitle' })).toBeVisible();

        await expect(create.getByText('The service does not translate the audio directly, so it is being transcribed first and the text translated afterwards.')).toBeVisible({ timeout: 60000 });
        await expect(progress.getByText('Taking the audio out of the video')).toBeVisible();
        await expect(progress.getByText('Translating the text into English')).toBeVisible();
        await expect(create.getByRole('region', { name: 'What will be sent' }).getByText('Translation (the text only)')).toBeVisible();
        await expect(progress.getByText(/Elapsed time: \d\d:\d\d/)).toBeVisible();
        await expect(progress.getByText(/Line 0 of 2/)).toBeVisible({ timeout: 60000 });
        await expect(progress.getByText(/\(Done\)/)).toHaveCount(2);
        expect(
            received.map((request) => {
                return request.path;
            })
        ).toEqual(['/v1/audio/translations', '/v1/audio/transcriptions', '/v1/audio/transcriptions']);

        await create.getByRole('button', { name: 'CANCEL', exact: true }).click();
        await answerConfirm(page, 'Cancel the subtitle?', 'CANCEL');
        await expect(create.getByRole('button', { name: 'CREATE', exact: true })).toBeEnabled();
        await expect(create.getByRole('alert')).toHaveCount(0);
        expect(existsSync(generatedFile('English'))).toBe(false);
    });

    test('says the settings have no token for the speech to text, and sends nothing', async () => {
        const { page } = session;
        await downloadWithoutSubtitle(page);
        const { create } = await openGenerateDialog(page, 'Japanese', 'Japanese');
        await create.getByRole('button', { name: 'CREATE', exact: true }).click();
        await expect(create.getByRole('alert')).toHaveText('There is no token for this service. Add one in the anime settings.');
        await expect(create.getByRole('button', { name: 'CREATE', exact: true })).toBeEnabled();
        expect(received).toEqual([]);
        expect(existsSync(generatedFile('Japanese'))).toBe(false);
    });

    test('says the translation has no token before anything is sent, when the subtitle has to be translated afterwards', async () => {
        const { page } = session;
        await saveTokens(page);
        await downloadWithoutSubtitle(page);
        const { create } = await openGenerateDialog(page, 'Japanese', 'Spanish');
        await create.getByRole('button', { name: 'CREATE', exact: true }).click();
        await expect(create.getByRole('alert')).toHaveText('There is no token for the translation. Add one in the anime settings.');
        expect(received).toEqual([]);
        expect(chats).toEqual([]);
        expect(existsSync(generatedFile('Spanish'))).toBe(false);
    });

    test('says what went wrong when the service does not accept the token, stops at the first part and saves nothing', async () => {
        const { page } = session;
        answerWith = 401;
        await saveTokens(page);
        await downloadWithoutSubtitle(page);
        const { create } = await openGenerateDialog(page, 'Japanese', 'Japanese');
        await create.getByRole('button', { name: 'CREATE', exact: true }).click();
        await expect(create.getByRole('alert')).toHaveText('The subtitle could not be created. The provider did not accept the token. Check it in the anime settings.');
        expect(received).toHaveLength(1);
        expect(existsSync(generatedFile('Japanese'))).toBe(false);
        await expect(create.getByRole('region', { name: 'Progress' })).toHaveCount(0);
        await expect(page.locator('.toast--info', { hasText: 'SUBTITLE CREATED' })).toHaveCount(0);
    });

    test('says a model that gives no times of the lines (gpt-transcribe) cannot create a subtitle, and which ones can, saving nothing', async () => {
        const { page } = session;
        noTimestamps = true;
        await saveTokens(page);
        await downloadWithoutSubtitle(page);
        const { create } = await openGenerateDialog(page, 'Japanese', 'Japanese');
        await create.getByRole('button', { name: 'CREATE', exact: true }).click();
        await expect(create.getByRole('alert')).toHaveText('The subtitle could not be created. This model does not give the times of the lines, which a subtitle needs (gpt-transcribe and the gpt-4o transcription models only write the text). With "Other", use a model that writes WebVTT, such as whisper-1; or choose OpenAI (which cuts the audio at its pauses) or Gemini in the anime settings.');
        expect(
            received.map((request) => {
                return request.path;
            })
        ).toEqual(['/v1/audio/transcriptions']);
        expect(existsSync(generatedFile('Japanese'))).toBe(false);
    });

    test('goes on as a transcription when the model has no endpoint of translations, and then says it gives no times of the lines', async () => {
        const { page } = session;
        noTimestamps = true;
        await saveTokens(page, true);
        await downloadWithoutSubtitle(page);
        const { create } = await openGenerateDialog(page, 'Japanese', 'English');
        await create.getByRole('button', { name: 'CREATE', exact: true }).click();
        await expect(create.getByRole('alert')).toHaveText('The subtitle could not be created. This model does not give the times of the lines, which a subtitle needs (gpt-transcribe and the gpt-4o transcription models only write the text). With "Other", use a model that writes WebVTT, such as whisper-1; or choose OpenAI (which cuts the audio at its pauses) or Gemini in the anime settings.', { timeout: 60000 });
        expect(
            received.map((request) => {
                return request.path;
            })
        ).toEqual(['/v1/audio/translations', '/v1/audio/transcriptions']);
        expect(existsSync(generatedFile('English'))).toBe(false);
    });

    test('shows the parts that were sent and stops when the user cancels, without saving anything', async () => {
        const { page } = session;
        hold = true;
        await saveTokens(page);
        await downloadWithoutSubtitle(page);
        const { create } = await openGenerateDialog(page, 'Japanese', 'Japanese');
        await create.getByRole('button', { name: 'CREATE', exact: true }).click();
        await expect(create.getByText(/Part 0 of 2 · 0 B of .* sent/)).toBeVisible({ timeout: 30000 });
        await expect(create.getByRole('button', { name: 'CLOSE' })).toBeDisabled();
        await expect.poll(() => {
            return received.length;
        }).toBe(1);

        await create.getByRole('button', { name: 'CANCEL', exact: true }).click();
        await answerConfirm(page, 'Cancel the subtitle?', 'CANCEL');
        await expect(create.getByRole('button', { name: 'CREATE', exact: true })).toBeEnabled();
        await expect(create.getByRole('alert')).toHaveCount(0);
        expect(existsSync(generatedFile('Japanese'))).toBe(false);
        await create.getByRole('button', { name: 'CLOSE' }).click();
        await expect(create).toBeHidden();
    });

    async function showSeason(page: Page): Promise<Locator> {
        await page.getByRole('button', { name: 'LIBRARY', exact: true }).click();
        await page.getByRole('button', { name: 'OPEN SERIES: Fake Anime' }).click();
        await page.getByRole('button', { name: 'SHOW EPISODES: Fake Anime', exact: true }).click();
        return page.getByTestId('season-view');
    }

    async function openSeasonWindow(page: Page): Promise<Locator> {
        const season = await showSeason(page);
        await season.getByRole('button', { name: 'CREATE SUBTITLES: Fake Anime', exact: true }).click();
        const window = page.getByRole('dialog', { name: 'Create the subtitles of the season' });
        await expect(window).toBeVisible();
        return window;
    }

    async function startSeason(page: Page): Promise<void> {
        const window = await openSeasonWindow(page);
        await window.getByLabel('Language of the audio', { exact: true }).selectOption('Japanese');
        await window.getByLabel('Language of the subtitle', { exact: true }).selectOption('Japanese');
        await window.getByRole('button', { name: 'CONFIRM', exact: true }).click();
        await expect(window).toBeHidden();
    }

    function card(page: Page, episode: number): Locator {
        return page.getByTestId('anime-subtitle-job').filter({ has: page.getByRole('heading', { name: `Fake Anime · EP ${episode}`, exact: true }) });
    }

    test('creates the subtitles of every episode of a season that has none, with the languages chosen once, and offers nothing once all have one', async () => {
        const { page } = session;
        await saveTokens(page);
        await downloadSeasonWithoutSubtitles(page, [1, 2]);
        const window = await openSeasonWindow(page);
        await expect(window).toContainText('Choose the language spoken in the episodes and the language you want to read. The choice is used for every episode of this season that has no subtitle.');
        await expect(window.getByTestId('generate-estimate')).toHaveText('2 episodes, one at a time');
        await expect(window).toContainText('Each service charges your account for every episode. A whole season can cost a lot.');
        await expect(window.getByLabel('Language of the subtitle', { exact: true })).toHaveValue('Spanish');
        await window.getByRole('button', { name: 'CANCEL', exact: true }).click();
        await expect(window).toBeHidden();
        expect(received).toEqual([]);

        await startSeason(page);
        await expect.poll(() => {
            return existsSync(generatedFile('Japanese', 1)) && existsSync(generatedFile('Japanese', 2));
        }, { timeout: 20000 }).toBe(true);
        expect(readFileSync(generatedFile('Japanese', 1), 'utf-8')).toMatch(TRANSCRIBED);
        expect(readFileSync(generatedFile('Japanese', 2), 'utf-8')).toMatch(/^WEBVTT\n\n00:00:02\.000 --> 00:00:04\.000\nPart two\n\n00:10:02\.\d{3} --> 00:10:04\.\d{3}\nPart two\n$/);
        expect(received.map((request) => {
            return [request.method, request.path, request.authorization];
        })).toEqual([
            ['POST', '/v1/audio/transcriptions', `Bearer ${SPEECH_TOKEN}`],
            ['POST', '/v1/audio/transcriptions', `Bearer ${SPEECH_TOKEN}`],
            ['POST', '/v1/audio/transcriptions', `Bearer ${SPEECH_TOKEN}`],
            ['POST', '/v1/audio/transcriptions', `Bearer ${SPEECH_TOKEN}`]
        ]);
        expect(chats).toEqual([]);
        const season = page.getByTestId('season-view');
        await expect(season.getByRole('button', { name: 'CREATE SUBTITLES: Fake Anime', exact: true })).toHaveCount(0);
        await expect(season.getByRole('button', { name: 'SEE PROGRESS', exact: true })).toHaveCount(0);
        await expect(page.getByRole('alert')).toHaveCount(0);
    });

    test('does not let a season start while the settings lack the token, says what is missing, and sends nothing', async () => {
        const { page } = session;
        await downloadSeasonWithoutSubtitles(page, [1, 2]);
        const window = await openSeasonWindow(page);
        await expect(window.getByRole('alert')).toHaveText('There is no token for this service. Add one in the anime settings.');
        await expect(window.getByRole('button', { name: 'CONFIRM', exact: true })).toBeDisabled();
        await window.getByLabel('Language of the subtitle', { exact: true }).selectOption('Japanese');
        await expect(window.getByRole('alert')).toHaveText('There is no token for this service. Add one in the anime settings.');
        await expect(window.getByRole('button', { name: 'CONFIRM', exact: true })).toBeDisabled();
        expect(received).toEqual([]);
        expect(existsSync(generatedFile('Japanese', 1))).toBe(false);
    });

    test('pauses the rest of the season when the account has no credit, leaves the card as failed with the reason, and continues and tries again from the list', async () => {
        const { page } = session;
        answerWith = 402;
        await saveTokens(page);
        await downloadSeasonWithoutSubtitles(page, [1, 2]);
        await startSeason(page);

        const seeProgress = page.getByTestId('season-view').getByRole('button', { name: 'SEE PROGRESS', exact: true });
        await expect(seeProgress).toBeVisible();
        await expect(card(page, 2).getByText('PAUSED', { exact: true })).toHaveCount(0);
        await seeProgress.click();
        const failed = card(page, 1);
        const paused = card(page, 2);
        await expect(failed).toHaveClass(/job--error/);
        await expect(failed.getByText('FAILED', { exact: true })).toBeVisible();
        await expect(failed).toContainText('The subtitle could not be created. The account has no credit or quota left.');
        await expect(paused).toHaveClass(/job--paused/);
        await expect(paused).toContainText('Paused because a service refused the account. Fix it in the anime settings and continue.');
        await expect(page.getByRole('button', { name: 'CONTINUE ALL', exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Downloads going on: 0' })).toBeVisible();
        expect(received).toHaveLength(1);
        expect(existsSync(generatedFile('Japanese', 1))).toBe(false);
        expect(existsSync(generatedFile('Japanese', 2))).toBe(false);

        answerWith = 200;
        await paused.getByRole('button', { name: 'Continue the subtitle of Fake Anime · EP 2', exact: true }).click();
        await expect.poll(() => {
            return existsSync(generatedFile('Japanese', 2));
        }, { timeout: 20000 }).toBe(true);
        await expect(paused).toHaveCount(0);
        await expect(failed).toBeVisible();
        await expect(page.getByRole('button', { name: 'CONTINUE ALL', exact: true })).toHaveCount(0);

        await failed.getByRole('button', { name: 'Try the subtitle of Fake Anime · EP 1 again', exact: true }).click();
        await expect.poll(() => {
            return existsSync(generatedFile('Japanese', 1));
        }, { timeout: 20000 }).toBe(true);
        await expect(page.getByText('// NO SUBTITLE IS BEING TRANSLATED OR CREATED.')).toBeVisible();
        expect(received).toHaveLength(5);
    });

    test('removes a failed card from the list, and the season offers the episode again', async () => {
        const { page } = session;
        answerWith = 401;
        await saveTokens(page);
        await downloadSeasonWithoutSubtitles(page, [1]);
        await startSeason(page);
        const season = page.getByTestId('season-view');
        await expect(season.getByRole('alert')).toHaveText('1 episode did not get a subtitle.');
        await expect(season.getByRole('button', { name: 'CREATE SUBTITLES: Fake Anime', exact: true })).toBeVisible();
        await season.getByRole('button', { name: 'SEE WHY', exact: true }).click();
        const failed = card(page, 1);
        await expect(failed).toContainText('The subtitle could not be created.');
        await failed.getByRole('button', { name: 'Remove the failed subtitle of Fake Anime · EP 1', exact: true }).click();
        await expect(page.getByText('// NO SUBTITLE IS BEING TRANSLATED OR CREATED.')).toBeVisible();
        await page.getByRole('button', { name: 'BACK', exact: true }).click();
        await expect(page.getByTestId('season-view').getByRole('alert')).toHaveCount(0);
        await expect(page.getByTestId('season-view').getByRole('button', { name: 'CREATE SUBTITLES: Fake Anime', exact: true })).toBeVisible();
        expect(received).toHaveLength(1);
    });

    test('does not let a subtitle be loaded into an episode whose subtitle is being created, and lets it again after STOP ALL', async () => {
        const { page } = session;
        hold = true;
        await saveTokens(page);
        await downloadSeasonWithoutSubtitles(page, [1]);
        await startSeason(page);
        await expect(page.getByTestId('season-view').getByRole('button', { name: 'SEE PROGRESS', exact: true })).toBeVisible();
        await page.getByRole('button', { name: 'PLAY: Fake Anime EP 1' }).click();
        const player = page.getByRole('dialog', { name: 'Fake Anime · EP 1' });
        const manager = await openSubtitleManager(player);
        await expect(manager.getByRole('button', { name: 'LOAD SUBTITLE', exact: true })).toBeDisabled();
        await expect(manager.getByTestId('subtitle-load-blocked')).toHaveText('The subtitle of this episode is being created. Wait for it to end to load another one.');
        await manager.getByRole('button', { name: 'CLOSE', exact: true }).click();
        await expect(manager).toBeHidden();
        await player.getByRole('button', { name: 'CLOSE', exact: true }).click();
        await expect(player).toBeHidden();

        await page.getByTestId('season-view').getByRole('button', { name: 'SEE PROGRESS', exact: true }).click();
        await page.getByRole('button', { name: 'STOP ALL', exact: true }).click();
        await answerConfirm(page, 'Stop all the subtitles?', 'STOP ALL');
        await expect(page.getByText('// NO SUBTITLE IS BEING TRANSLATED OR CREATED.')).toBeVisible();
        await page.getByRole('button', { name: 'BACK', exact: true }).click();
        await page.getByRole('button', { name: 'PLAY: Fake Anime EP 1' }).click();
        const reopened = await openSubtitleManager(page.getByRole('dialog', { name: 'Fake Anime · EP 1' }));
        await expect(reopened.getByRole('button', { name: 'LOAD SUBTITLE', exact: true })).toBeEnabled();
        await expect(reopened.getByTestId('subtitle-load-blocked')).toHaveCount(0);
    });

    test('does not let a season, nor one episode, start while ffmpeg cannot be started, says so, and sends nothing', async () => {
        await saveTokens(session.page);
        await downloadSeasonWithoutSubtitles(session.page, [1, 2]);
        await relaunch({ ffmpegPath: join(workDir, 'no-ffmpeg', `ffmpeg${EXE}`) });
        const { page } = session;
        await openAnimeTab(page);
        const window = await openSeasonWindow(page);
        await expect(window.getByRole('alert')).toHaveText('There is no token for the translation. Add one in the anime settings.');
        await window.getByLabel('Language of the subtitle', { exact: true }).selectOption('Japanese');
        await expect(window.getByRole('alert')).toHaveText('ffmpeg could not be started. Look at the programs in the downloads settings.');
        await expect(window.getByRole('button', { name: 'CONFIRM', exact: true })).toBeDisabled();
        await window.getByRole('button', { name: 'CANCEL', exact: true }).click();

        await page.getByRole('button', { name: 'PLAY: Fake Anime EP 1' }).click();
        const manager = await openSubtitleManager(page.getByRole('dialog', { name: 'Fake Anime · EP 1' }));
        await manager.getByRole('button', { name: 'CREATE SUBTITLE' }).click();
        const create = page.getByRole('dialog', { name: 'Create a subtitle' });
        await expect(create.getByTestId('generate-estimate')).toHaveText('ffmpeg could not be started. Look at the programs in the downloads settings.');
        await expect(create.getByRole('button', { name: 'CREATE', exact: true })).toBeDisabled();
        expect(received).toEqual([]);
        expect(existsSync(generatedFile('Japanese', 1))).toBe(false);
    });

    test('turns CREATE off in the window of one episode whose subtitle waits in the queue of the season, and leads to the list of the subtitles', async () => {
        const { page } = session;
        hold = true;
        await saveTokens(page);
        await downloadSeasonWithoutSubtitles(page, [1, 2]);
        await startSeason(page);
        await page.getByRole('button', { name: 'PLAY: Fake Anime EP 2' }).click();
        const player = page.getByRole('dialog', { name: 'Fake Anime · EP 2' });
        await (await openSubtitleManager(player)).getByRole('button', { name: 'CREATE SUBTITLE' }).click();
        const create = page.getByRole('dialog', { name: 'Create a subtitle' });
        await expect(create.getByTestId('generate-queued')).toHaveText('This episode is already in the queue of subtitle creation.');
        await expect(create.getByRole('button', { name: 'CREATE', exact: true })).toBeDisabled();

        await create.getByRole('button', { name: 'SEE PROGRESS', exact: true }).click();
        await expect(player).toBeHidden();
        await expect(card(page, 1)).toHaveClass(/job--running/);
        await expect(card(page, 2)).toHaveClass(/job--queued/);
        expect(received).toHaveLength(1);
    });

    test('says in the window of one episode that its subtitle is paused when the account was refused for another one, and continues it there', async () => {
        const { page } = session;
        hold = true;
        await saveTokens(page);
        await downloadSeasonWithoutSubtitles(page, [1, 2]);
        writeFileSync(join(episodeFolder(2), 'Fake Anime Episode 2.vtt'), 'WEBVTT\n\n00:01.000 --> 00:02.000\nHi\n');
        const window = await openSeasonWindow(page);
        await expect(window.getByTestId('generate-estimate')).toHaveText('1 episode');
        await window.getByLabel('Language of the subtitle', { exact: true }).selectOption('Japanese');
        await window.getByRole('button', { name: 'CONFIRM', exact: true }).click();
        await expect(window).toBeHidden();
        await expect.poll(() => {
            return received.length;
        }).toBe(1);

        await page.getByRole('button', { name: 'PLAY: Fake Anime EP 2' }).click();
        const player = page.getByRole('dialog', { name: 'Fake Anime · EP 2' });
        await (await openSubtitleManager(player)).getByRole('button', { name: 'CREATE SUBTITLE' }).click();
        const create = page.getByRole('dialog', { name: 'Create a subtitle' });
        await create.getByLabel('Language of the audio', { exact: true }).selectOption('Japanese');
        await create.getByLabel('Language of the subtitle', { exact: true }).selectOption('Japanese');
        await create.getByRole('button', { name: 'CREATE', exact: true }).click();
        await expect(create.getByText('Waiting for its turn…')).toBeVisible();

        answerWith = 402;
        releaseHeld();
        await expect(create.getByTestId('generate-paused')).toHaveText('Paused because a service refused the account. Fix it in the anime settings and continue.');
        await expect(create.getByRole('button', { name: 'CANCEL', exact: true })).toBeEnabled();

        answerWith = 200;
        await create.getByRole('button', { name: 'CONTINUE', exact: true }).click();
        await expect.poll(() => {
            return existsSync(generatedFile('Japanese', 2));
        }, { timeout: 20000 }).toBe(true);
        await expect(create).toBeHidden();
        expect(existsSync(generatedFile('Japanese', 1))).toBe(false);
        expect(received).toHaveLength(3);
    });

    test('says the video has no audio, and keeps CREATE off', async () => {
        const { page } = session;
        await saveTokens(page);
        await downloadWithoutSubtitle(page, false);
        const player = await openPlayer(page);
        await (await openSubtitleManager(player)).getByRole('button', { name: 'CREATE SUBTITLE' }).click();
        const create = page.getByRole('dialog', { name: 'Create a subtitle' });
        await expect(create.getByText('This video has no audio to transcribe.')).toBeVisible();
        await expect(create.getByRole('button', { name: 'CREATE', exact: true })).toBeDisabled();
        expect(received).toEqual([]);
    });
});

test.describe('the look for new episodes', () => {
    const CHECK_EVERY_MS = '1500';

    function historyFolder(): string {
        return join(session.userData, 'anime', 'history');
    }

    function episodeListings(): number {
        return existsSync(session.callsLog)
            ? calls().filter((line) => {
                  return line === 'sub | -S 1 fake';
              }).length
            : 0;
    }

    function savedSettings(): Record<string, unknown> {
        return JSON.parse(readFileSync(join(session.userData, 'settings.json'), 'utf-8')) as Record<string, unknown>;
    }

    async function relaunch(settings: Record<string, unknown>, env: Record<string, string>): Promise<Page> {
        await session.app.close();
        session = await launch(join(workDir, 'user-data'), settings, env);
        return session.page;
    }

    async function addFakeAnime(page: Page): Promise<void> {
        await openAnimeTab(page);
        await openFirstResult(page);
        await confirmAdd(page);
        await expect(page.getByRole('button', { name: 'VIEW IN LIBRARY', exact: true })).toBeVisible();
    }

    async function openUpdates(page: Page): Promise<void> {
        await page.getByRole('navigation', { name: 'Anime' }).getByRole('button', { name: 'UPDATES', exact: true }).click();
        await expect(page.getByRole('region', { name: 'UPDATES' })).toBeVisible();
    }

    async function waitForTheFirstReading(): Promise<void> {
        const before = episodeListings();
        await expect.poll(episodeListings, { timeout: 20000 }).toBeGreaterThan(before);
    }

    function sourceGetsAFourthEpisode(): void {
        writeFileSync(join(historyFolder(), 'stream-url'), 'https://cdn.example/index.m3u8');
        writeFileSync(join(historyFolder(), 'more-episodes'), '');
    }

    const EMPTY = 'No new episodes yet. The check that runs every 3 hours, and the buttons that look for new episodes, list here what they find.';

    test('reads the search up to the place an anime was saved at when it looks for its new episodes, so one past the first page is found', async () => {
        const page = await relaunch({}, { PULLWAVE_ANIME_CHECK_MS: CHECK_EVERY_MS });
        await openAnimeTab(page);
        await search(page, 'many');
        await expect(page.getByText('30 RESULTS', { exact: true })).toBeVisible();
        await page.getByTestId('anime-end-of-list').scrollIntoViewIfNeeded();
        await expect(page.getByText('60 RESULTS', { exact: true })).toBeVisible();
        await page.getByRole('button', { name: 'OPEN: Many Anime 45', exact: true }).click();
        await expect(page.getByRole('button', { name: 'EP 3', exact: true })).toBeVisible();
        await confirmAdd(page);
        await expect(page.getByRole('button', { name: 'VIEW IN LIBRARY', exact: true })).toBeVisible();

        await expect.poll(() => {
            return searchMinCalls(session.userData, 'many').filter((line) => {
                return line.startsWith('45 |');
            }).length;
        }, { timeout: 20000 }).toBeGreaterThan(0);
        await expect.poll(() => {
            return searchMinCalls(session.userData, '-S 45 many').length;
        }, { timeout: 20000 }).toBeGreaterThan(1);
        expect(searchMinCalls(session.userData, 'many')).toContain('45 | many');
        expect(new Set(searchMinCalls(session.userData, '-S 45 many'))).toEqual(new Set(['45 | -S 45 many']));
    });

    test('finds the episode the source got after the anime was added, puts it in the library without downloading it, lists it and tells the screen', async () => {
        const page = await relaunch({}, { PULLWAVE_ANIME_CHECK_MS: CHECK_EVERY_MS });
        await addFakeAnime(page);
        await waitForTheFirstReading();
        await openUpdates(page);
        await expect(page.getByText(EMPTY)).toBeVisible();
        await expect(page.getByTestId('anime-update')).toHaveCount(0);
        await expect(page.locator('.toast').filter({ hasText: 'new episode(s) added to the library' })).toHaveCount(0);

        sourceGetsAFourthEpisode();

        await expect(page.locator('.toast').filter({ hasText: '1 new episode(s) added to the library: Fake Anime' }).first()).toBeVisible({ timeout: 20000 });
        const update = page.getByTestId('anime-update');
        await expect(update).toHaveCount(1);
        await expect(update.getByRole('button', { name: 'SHOW EPISODES: Fake Anime EP 4', exact: true })).toBeVisible();
        await expect(update.locator('.history__meta')).toHaveText(/^EP 4 · Found at \d{1,2}:\d{2}( [AP]M)?$/);
        await expect(update.locator('.badge')).toHaveText(['AUTOMATIC', 'NOT DOWNLOADED']);
        await expect(page.getByTestId('anime-update-day')).toHaveAttribute('aria-label', 'Today');
        await expect(page.getByTestId('anime-update-day').locator('ul.cover-grid')).toHaveCount(1);
        await expect(update).toHaveClass(/\bcover-card\b/);
        await expect(update.locator('.cover-card__body > .job__head .history__meta')).toHaveText(/^EP 4 · Found at /);
        await expect(update.locator('.cover-card__footer .job__badges .badge')).toHaveText(['AUTOMATIC', 'NOT DOWNLOADED']);
        expect(
            calls().filter((line) => {
                return line.includes('-d ');
            })
        ).toEqual([]);
        expect(existsSync(join(session.animeDir, 'Fake Anime'))).toBe(false);
        await expect(page.getByRole('button', { name: 'DOWNLOADS (0)' })).toBeVisible();
    });

    test('says on the card of the anime in the library, and on the episode, that it is new', async () => {
        const page = await relaunch({}, { PULLWAVE_ANIME_CHECK_MS: CHECK_EVERY_MS });
        await addFakeAnime(page);
        await waitForTheFirstReading();
        sourceGetsAFourthEpisode();
        await expect(page.locator('.toast').filter({ hasText: '1 new episode(s) added to the library: Fake Anime' }).first()).toBeVisible({ timeout: 20000 });

        await page.getByRole('navigation', { name: 'Anime' }).getByRole('button', { name: 'LIBRARY', exact: true }).click();

        await expect(page.getByTestId('anime-card').getByTestId('anime-new-episodes')).toHaveText('NEW EPISODE');
        await page.getByRole('button', { name: 'OPEN SERIES: Fake Anime', exact: true }).click();
        await expect(page.getByTestId('anime-season').getByTestId('anime-new-episodes')).toHaveText('NEW EPISODE');
        await page.getByRole('button', { name: 'SHOW EPISODES: Fake Anime', exact: true }).click();
        await expect(page.getByText('0/4 DOWNLOADED')).toBeVisible();
        const rows = page.getByTestId('anime-episode');
        await expect(rows).toHaveCount(4);
        await expect(page.getByTestId('anime-episode-new')).toHaveCount(1);
        await expect(rows.nth(3).getByTestId('anime-episode-new')).toHaveText('NEW');
        await expect(rows.nth(3).locator('.history__meta')).toHaveText('NOT DOWNLOADED');
    });

    test('opens the anime in the library when its name is clicked in the updates', async () => {
        const page = await relaunch({}, { PULLWAVE_ANIME_CHECK_MS: CHECK_EVERY_MS });
        await addFakeAnime(page);
        await waitForTheFirstReading();
        sourceGetsAFourthEpisode();
        await openUpdates(page);
        await expect(page.getByTestId('anime-update')).toHaveCount(1, { timeout: 20000 });

        await page.getByRole('button', { name: 'SHOW EPISODES: Fake Anime EP 4', exact: true }).click();

        await expect(page.getByRole('navigation', { name: 'Anime' }).getByRole('button', { name: 'LIBRARY', exact: true })).toHaveAttribute('aria-current', 'page');
        await expect(page.getByRole('button', { name: 'SHOW EPISODES: Fake Anime', exact: true })).toBeVisible();
    });

    test('downloads the new episode by itself when the setting asks for it, and the list shows it as downloaded', async () => {
        const page = await relaunch({ animeAutoDownloadNew: true }, { PULLWAVE_ANIME_CHECK_MS: CHECK_EVERY_MS });
        await addFakeAnime(page);
        await waitForTheFirstReading();
        expect(
            calls().filter((line) => {
                return line.includes('-d ');
            })
        ).toEqual([]);

        sourceGetsAFourthEpisode();

        await waitForDownloaded(page);
        expect(
            calls().filter((line) => {
                return line.includes('-d ');
            })
        ).toEqual(['sub | -d -S 1 -e 4 -q best fake']);
        expect(readFileSync(join(session.animeDir, 'Fake Anime', 'Season 1', 'Episode 4', 'Fake Anime Episode 4.mp4'), 'utf-8')).toBe('FAKEVIDEO0123456789');
        await openUpdates(page);
        await expect(page.getByTestId('anime-update')).toHaveCount(1);
        await expect(page.getByTestId('anime-update').locator('.badge')).toHaveText(['AUTOMATIC', 'DOWNLOADED']);
    });

    test('schedules hourly auto-retry when a new-episode download fails, restores it across restarts and lets the user stop retries', async () => {
        const page = await relaunch({ animeCheckNewEpisodes: false, animeAutoDownloadNew: true }, {});
        await openAnimeTab(page);
        await search(page, 'blocked');
        await page.getByRole('button', { name: 'OPEN: Fake Anime', exact: true }).click();
        await expect(page.getByRole('button', { name: 'EP 3', exact: true })).toBeVisible();
        await confirmAdd(page);
        await expect(page.getByRole('button', { name: 'VIEW IN LIBRARY', exact: true })).toBeVisible();

        await openUpdates(page);
        await page.getByRole('button', { name: 'LOOK FOR NEW EPISODES', exact: true }).click();
        await expect(page.locator('.toast').filter({ hasText: 'No new episodes.' }).first()).toBeVisible();

        sourceGetsAFourthEpisode();
        await page.getByRole('button', { name: 'LOOK FOR NEW EPISODES', exact: true }).click();
        await expect(page.getByTestId('anime-update')).toHaveCount(1);

        await expect(page.getByRole('button', { name: 'DOWNLOADS (1)', exact: true })).toBeVisible({ timeout: 20000 });
        await page.getByRole('button', { name: 'DOWNLOADS (1)', exact: true }).click();
        const card = page.getByTestId('anime-job');
        await expect(card).toHaveCount(1);
        await expect(card.getByText('FAILED', { exact: true })).toBeVisible({ timeout: 20000 });
        await expect(card.getByTestId('anime-job-auto-retry')).toHaveText(/^Next automatic retry at .+ \(1\/24\)$/);
        await expect(card.getByRole('button', { name: 'STOP RETRIES', exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: 'CLEAR FAILED', exact: true })).toHaveCount(0);

        const reopened = await relaunch({ animeCheckNewEpisodes: false, animeAutoDownloadNew: true }, {});
        await openAnimeTab(reopened);
        await expect(reopened.getByRole('button', { name: 'DOWNLOADS (1)', exact: true })).toBeVisible();
        await reopened.getByRole('button', { name: 'DOWNLOADS (1)', exact: true }).click();
        const restored = reopened.getByTestId('anime-job');
        await expect(restored).toHaveCount(1);
        await expect(restored.getByRole('heading', { name: 'Fake Anime · EP 4' })).toBeVisible();
        await expect(restored.getByText('FAILED', { exact: true })).toBeVisible();
        await expect(restored.getByTestId('anime-job-auto-retry')).toHaveText(/^Next automatic retry at .+ \(1\/24\)$/);
        await restored.getByRole('button', { name: 'STOP RETRIES', exact: true }).click();

        await expect(restored.getByTestId('anime-job-auto-retry')).toHaveCount(0);
        await expect(restored.getByRole('button', { name: 'STOP RETRIES', exact: true })).toHaveCount(0);
        await expect(reopened.getByRole('button', { name: 'CLEAR FAILED', exact: true })).toBeVisible();
    });

    test('does not add a new episode to the library or schedule auto-retry when it has no source yet', async () => {
        const page = await relaunch({ animeCheckNewEpisodes: false, animeAutoDownloadNew: true }, {});
        await openAnimeTab(page);
        await search(page, 'nosource');
        await page.getByRole('button', { name: 'OPEN: Fake Anime', exact: true }).click();
        await expect(page.getByRole('button', { name: 'EP 3', exact: true })).toBeVisible();
        await confirmAdd(page);
        await expect(page.getByRole('button', { name: 'VIEW IN LIBRARY', exact: true })).toBeVisible();

        await openUpdates(page);
        await page.getByRole('button', { name: 'LOOK FOR NEW EPISODES', exact: true }).click();
        await expect(page.locator('.toast').filter({ hasText: 'No new episodes.' }).first()).toBeVisible();
        await expect(page.getByRole('button', { name: 'LOOK FOR NEW EPISODES', exact: true })).toBeEnabled();

        sourceGetsAFourthEpisode();
        await page.getByRole('button', { name: 'LOOK FOR NEW EPISODES', exact: true }).click();
        await expect.poll(() => {
            return calls().filter((line) => {
                return line === 'sub | -S 1 -e 4 -q best nosource';
            }).length;
        }).toBe(1);
        expect(readFileSync(join(historyFolder(), 'players.log'), 'utf-8')).toContain('debug');
        await expect(page.locator('.toast').filter({ hasText: 'No new episodes.' }).first()).toBeVisible();
        await expect(page.getByRole('button', { name: 'LOOK FOR NEW EPISODES', exact: true })).toBeEnabled();
        await expect(page.getByTestId('anime-update')).toHaveCount(0);
        await expect(page.getByText(EMPTY)).toBeVisible();
        await expect(page.getByRole('button', { name: 'DOWNLOADS (0)' })).toBeVisible();
        expect(
            calls().filter((line) => {
                return line.includes('-d ');
            })
        ).toEqual([]);

        await page.getByRole('navigation', { name: 'Anime' }).getByRole('button', { name: 'LIBRARY', exact: true }).click();
        await page.getByRole('button', { name: 'OPEN SERIES: Fake Anime', exact: true }).click();
        await page.getByRole('button', { name: 'SHOW EPISODES: Fake Anime', exact: true }).click();
        await expect(page.getByText('0/3 DOWNLOADED')).toBeVisible();
        await expect(page.getByTestId('anime-episode')).toHaveCount(3);
    });

    test('does not look by itself when the setting is off, and the button looks anyway, as a manual look', async () => {
        const page = await relaunch({ animeCheckNewEpisodes: false }, { PULLWAVE_ANIME_CHECK_MS: '700' });
        await addFakeAnime(page);
        const before = episodeListings();
        await page.waitForTimeout(3000);
        expect(episodeListings()).toBe(before);

        await openUpdates(page);
        await page.getByRole('button', { name: 'LOOK FOR NEW EPISODES', exact: true }).click();
        await expect.poll(episodeListings).toBe(before + 1);
        await expect(page.getByRole('button', { name: 'LOOK FOR NEW EPISODES', exact: true })).toBeEnabled();
        await expect(page.getByText(EMPTY)).toBeVisible();
        await expect(page.locator('.toast').filter({ hasText: 'No new episodes.' }).first()).toBeVisible();

        sourceGetsAFourthEpisode();
        await page.getByRole('button', { name: 'LOOK FOR NEW EPISODES', exact: true }).click();

        await expect(page.getByTestId('anime-update')).toHaveCount(1);
        await expect(page.getByTestId('anime-update').locator('.badge')).toHaveText(['MANUAL', 'NOT DOWNLOADED']);
        await expect(page.getByTestId('anime-update').getByRole('button', { name: 'SHOW EPISODES: Fake Anime EP 4', exact: true })).toBeVisible();
    });

    test('puts first in the library sorted by the last episode added the anime whose episode arrived last, not the one added last', async () => {
        const page = await relaunch({ animeCheckNewEpisodes: false }, {});
        await addFakeAnime(page);
        await openUpdates(page);
        await page.getByRole('button', { name: 'LOOK FOR NEW EPISODES', exact: true }).click();
        await expect(page.getByRole('button', { name: 'LOOK FOR NEW EPISODES', exact: true })).toBeEnabled();
        sourceGetsAFourthEpisode();
        await page.getByRole('button', { name: 'LOOK FOR NEW EPISODES', exact: true }).click();
        await expect(page.getByTestId('anime-update')).toHaveCount(1);

        await openAnimeTab(page);
        await page.getByRole('button', { name: 'BACK', exact: true }).click();
        await search(page, 'fake');
        await page.getByRole('button', { name: 'OPEN: Fake Anime 2', exact: true }).click();
        await expect(page.getByRole('button', { name: 'EP 3', exact: true })).toBeVisible();
        await confirmAdd(page);
        await expect(page.getByRole('button', { name: 'VIEW IN LIBRARY', exact: true })).toBeVisible();

        await page.getByRole('navigation', { name: 'Anime' }).getByRole('button', { name: 'LIBRARY', exact: true }).click();
        const order = page.getByRole('combobox', { name: 'Sort by' });
        const cards = page.getByTestId('anime-card');
        await expect(order).toHaveValue('recent');
        await expect(cards).toHaveCount(2);
        await expect(cards.nth(0)).toHaveAttribute('aria-label', 'Fake Anime 2');
        await expect(cards.nth(1)).toHaveAttribute('aria-label', 'Fake Anime');

        await expect(order.locator('option', { hasText: 'Last episode added' })).toHaveAttribute('value', 'arrival');
        await order.selectOption('arrival');
        await expect(order).toHaveValue('arrival');
        await expect(cards.nth(0)).toHaveAttribute('aria-label', 'Fake Anime');
        await expect(cards.nth(1)).toHaveAttribute('aria-label', 'Fake Anime 2');
    });

    test('clears the list after asking, leaving the episode in the library', async () => {
        const page = await relaunch({ animeCheckNewEpisodes: false }, {});
        await addFakeAnime(page);
        await openUpdates(page);
        await page.getByRole('button', { name: 'LOOK FOR NEW EPISODES', exact: true }).click();
        await expect(page.getByRole('button', { name: 'LOOK FOR NEW EPISODES', exact: true })).toBeEnabled();
        sourceGetsAFourthEpisode();
        await page.getByRole('button', { name: 'LOOK FOR NEW EPISODES', exact: true }).click();
        await expect(page.getByTestId('anime-update')).toHaveCount(1);

        await page.getByRole('button', { name: 'CLEAR LIST', exact: true }).click();
        await answerConfirm(page, 'Clear the list of new episodes?', 'KEEP');
        await expect(page.getByTestId('anime-update')).toHaveCount(1);
        await page.getByRole('button', { name: 'CLEAR LIST', exact: true }).click();
        await expect(page.getByRole('dialog', { name: 'Clear the list of new episodes?' })).toContainText('Only the list goes. Nothing is removed from the library or from the disk.');
        await answerConfirm(page, 'Clear the list of new episodes?', 'CLEAR LIST');

        await expect(page.getByTestId('anime-update')).toHaveCount(0);
        await expect(page.getByText(EMPTY)).toBeVisible();
        await expect(page.getByRole('button', { name: 'CLEAR LIST', exact: true })).toHaveCount(0);
        await page.getByRole('navigation', { name: 'Anime' }).getByRole('button', { name: 'LIBRARY', exact: true }).click();
        await page.getByRole('button', { name: 'OPEN SERIES: Fake Anime', exact: true }).click();
        await page.getByRole('button', { name: 'SHOW EPISODES: Fake Anime', exact: true }).click();
        await expect(page.getByText('0/4 DOWNLOADED')).toBeVisible();
    });

    test('keeps the list when the app is opened again', async () => {
        const page = await relaunch({ animeCheckNewEpisodes: false }, {});
        await addFakeAnime(page);
        await openUpdates(page);
        await page.getByRole('button', { name: 'LOOK FOR NEW EPISODES', exact: true }).click();
        await expect(page.getByRole('button', { name: 'LOOK FOR NEW EPISODES', exact: true })).toBeEnabled();
        sourceGetsAFourthEpisode();
        await page.getByRole('button', { name: 'LOOK FOR NEW EPISODES', exact: true }).click();
        await expect(page.getByTestId('anime-update')).toHaveCount(1);

        const reopened = await relaunch({ animeCheckNewEpisodes: false }, {});
        await openAnimeToday(reopened);
        await openUpdates(reopened);

        await expect(reopened.getByTestId('anime-update')).toHaveCount(1);
        await expect(reopened.getByRole('button', { name: 'SHOW EPISODES: Fake Anime EP 4', exact: true })).toBeVisible();
    });

    test('says there is nothing new, and does not list anything, when the source has no episode the library lacks', async () => {
        const page = await relaunch({ animeCheckNewEpisodes: false }, {});
        await addFakeAnime(page);
        const before = episodeListings();
        await openUpdates(page);
        await page.getByRole('button', { name: 'LOOK FOR NEW EPISODES', exact: true }).click();
        await expect.poll(episodeListings).toBe(before + 1);
        await expect(page.locator('.toast').filter({ hasText: 'No new episodes.' }).first()).toBeVisible();
        await expect(page.getByRole('button', { name: 'LOOK FOR NEW EPISODES', exact: true })).toBeEnabled();

        await page.getByRole('button', { name: 'LOOK FOR NEW EPISODES', exact: true }).click();

        await expect.poll(episodeListings).toBe(before + 2);
        await expect(page.getByRole('button', { name: 'LOOK FOR NEW EPISODES', exact: true })).toBeEnabled();
        await expect(page.getByTestId('anime-update')).toHaveCount(0);
        await expect(page.getByText(EMPTY)).toBeVisible();
    });

    test('has the two options in the settings of the anime, the first on and the second off, and saves them at once', async () => {
        const { page } = session;
        await openAnimeSettings(page);
        const look = page.getByRole('switch', { name: 'Look for new episodes every 3 hours' });
        const download = page.getByRole('switch', { name: 'Download the new episodes found' });
        await expect(look).toBeChecked();
        await expect(download).not.toBeChecked();
        await expect(page.getByText('Asks the source about the anime of the library and adds the new episodes to it. They are not downloaded.')).toBeVisible();
        await expect(page.getByText('The new episodes that the check (every 3 hours, or the button that looks for them) finds are downloaded at once, up to 24 of one anime at a time. Off: they are only added to the library.')).toBeVisible();

        await look.click();
        await download.click();

        await expect.poll(() => {
            return [savedSettings().animeCheckNewEpisodes, savedSettings().animeAutoDownloadNew];
        }).toEqual([false, true]);
        await expect(look).not.toBeChecked();
        await expect(download).toBeChecked();
    });

    test('shows the options the settings had when the app is opened again', async () => {
        const page = await relaunch({ animeCheckNewEpisodes: false, animeAutoDownloadNew: true }, {});
        await openAnimeSettings(page);

        await expect(page.getByRole('switch', { name: 'Look for new episodes every 3 hours' })).not.toBeChecked();
        await expect(page.getByRole('switch', { name: 'Download the new episodes found' })).toBeChecked();
    });

    test('blocks the button while the automatic look goes on, saying how far it is and which anime it asks about, and gives it back when it ends', async () => {
        const page = await relaunch({}, { PULLWAVE_ANIME_CHECK_MS: CHECK_EVERY_MS });
        await openAnimeTab(page);
        await search(page, 'fake turtle');
        await page.getByRole('button', { name: 'OPEN: Fake Anime', exact: true }).click();
        await expect(page.getByRole('button', { name: 'EP 3', exact: true })).toBeVisible({ timeout: 15000 });
        await confirmAdd(page);
        await openUpdates(page);

        const button = page.getByRole('button', { name: /^AUTOMATIC LOOK… \d\/1$/ });
        await expect(button).toBeDisabled({ timeout: 30000 });
        await expect(button).toHaveAttribute('title', 'The automatic look is going on. Wait for it to end.');
        await expect(page.getByTestId('anime-check-current')).toHaveText(/^Now: Fake Anime( 2)?$/);
        await expect(page.getByTestId('anime-check-current')).toHaveAttribute('role', 'status');

        await expect(page.getByRole('button', { name: 'LOOK FOR NEW EPISODES', exact: true })).toBeEnabled({ timeout: 30000 });
        await expect(page.getByTestId('anime-check-current')).toHaveCount(0);
    });

    interface FakeAniList {
        url: string;
        searched: () => string[];
        refreshes: () => number;
        close: () => Promise<void>;
    }

    async function startAniList(status: string): Promise<FakeAniList> {
        const searched: string[] = [];
        let refreshes = 0;
        const server = createServer((request, response) => {
            const chunks: Buffer[] = [];
            request.on('data', (chunk: Buffer) => {
                chunks.push(chunk);
            });
            request.on('end', () => {
                const { query, variables } = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { query: string; variables: Record<string, unknown> };
                const data: Record<string, unknown> = {};
                if (query.includes('SEARCH_MATCH')) {
                    Object.entries(variables).forEach(([key, value]) => {
                        searched.push(String(value));
                        data[`m${key.slice(1)}`] = {
                            media: value === 'Fake Anime' ? [{ id: 900, status, title: { romaji: 'Fake Anime', english: 'Fake Anime', native: null }, synonyms: [] }] : []
                        };
                    });
                } else if (query.includes('id_in')) {
                    refreshes += 1;
                    data.Page = {
                        media: (variables.ids as number[]).map((id) => {
                            return { id, status };
                        })
                    };
                } else {
                    data.Page = { pageInfo: { hasNextPage: false }, airingSchedules: [] };
                    data.Media = null;
                }
                response.writeHead(200, { 'Content-Type': 'application/json' });
                response.end(JSON.stringify({ data }));
            });
        });
        await new Promise<void>((resolveListening) => {
            server.listen(0, '127.0.0.1', resolveListening);
        });
        return {
            url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/graphql`,
            searched: () => {
                return [...searched];
            },
            refreshes: () => {
                return refreshes;
            },
            close: () => {
                server.closeAllConnections();
                return new Promise<void>((resolveClosed) => {
                    server.close(() => {
                        resolveClosed();
                    });
                });
            }
        };
    }

    async function openFakeAnimeSeason(page: Page): Promise<void> {
        await page.getByRole('navigation', { name: 'Anime' }).getByRole('button', { name: 'LIBRARY', exact: true }).click();
        await page.getByRole('button', { name: 'OPEN SERIES: Fake Anime', exact: true }).click();
    }

    test('learns from AniList that the anime ended, marks it complete and stops asking the source about it', async () => {
        const aniList = await startAniList('FINISHED');
        try {
            const page = await relaunch({}, { PULLWAVE_ANIME_CHECK_MS: CHECK_EVERY_MS, PULLWAVE_ANILIST_URL: aniList.url });
            await addFakeAnime(page);
            await expect.poll(() => {
                return aniList.searched();
            }, { timeout: 20000 }).toContain('Fake Anime');

            await openFakeAnimeSeason(page);

            await expect(page.getByTestId('anime-season').getByTestId('anime-complete')).toHaveText('COMPLETE', { timeout: 20000 });
            const asked = episodeListings();
            await page.waitForTimeout(4500);
            expect(episodeListings()).toBe(asked);
            expect(aniList.refreshes()).toBe(0);
        } finally {
            await aniList.close();
        }
    });

    test('keeps looking at an anime that AniList says is still going on, and asks AniList about it again', async () => {
        const aniList = await startAniList('RELEASING');
        try {
            const page = await relaunch({}, { PULLWAVE_ANIME_CHECK_MS: CHECK_EVERY_MS, PULLWAVE_ANILIST_URL: aniList.url });
            await addFakeAnime(page);
            await expect.poll(() => {
                return aniList.searched();
            }, { timeout: 20000 }).toContain('Fake Anime');
            const asked = episodeListings();

            await expect.poll(episodeListings, { timeout: 20000 }).toBeGreaterThan(asked);

            await openFakeAnimeSeason(page);
            await expect(page.getByTestId('anime-season')).toBeVisible();
            await expect(page.getByTestId('anime-complete')).toHaveCount(0);
        } finally {
            await aniList.close();
        }
    });

    test('looks at the anime that have no status when AniList cannot be reached, as before', async () => {
        const page = await relaunch({}, { PULLWAVE_ANIME_CHECK_MS: CHECK_EVERY_MS });
        await addFakeAnime(page);
        const asked = episodeListings();

        await expect.poll(episodeListings, { timeout: 20000 }).toBeGreaterThan(asked);

        await openFakeAnimeSeason(page);
        await expect(page.getByTestId('anime-complete')).toHaveCount(0);
    });

    test('follows what the user says about the releases: complete stops the look for that anime, ongoing brings it back', async () => {
        const page = await relaunch({}, { PULLWAVE_ANIME_CHECK_MS: CHECK_EVERY_MS });
        await addFakeAnime(page);
        await openFakeAnimeSeason(page);
        await page.getByRole('button', { name: 'SHOW EPISODES: Fake Anime', exact: true }).click();
        const releases = page.getByRole('combobox', { name: 'Releases' });
        await expect(releases).toHaveValue('auto');
        await expect(releases.locator('option')).toHaveText(['AUTOMATIC · AniList has nothing sure about it', 'COMPLETE · no more episodes', 'ONGOING · still has episodes to come']);

        await releases.selectOption('complete');

        await expect(releases).toHaveValue('complete');
        await page.getByRole('button', { name: 'BACK' }).click();
        await expect(page.getByTestId('anime-season').getByTestId('anime-complete')).toHaveText('COMPLETE');
        const asked = episodeListings();
        await page.waitForTimeout(4500);
        expect(episodeListings()).toBe(asked);

        await page.getByRole('button', { name: 'SHOW EPISODES: Fake Anime', exact: true }).click();
        await page.getByRole('combobox', { name: 'Releases' }).selectOption('ongoing');
        await expect(page.getByRole('combobox', { name: 'Releases' })).toHaveValue('ongoing');

        await expect.poll(episodeListings, { timeout: 20000 }).toBeGreaterThan(asked);
        await page.getByRole('button', { name: 'BACK' }).click();
        await expect(page.getByTestId('anime-complete')).toHaveCount(0);
    });

    test('keeps what the user said about the releases when the app is opened again', async () => {
        const page = await relaunch({ animeCheckNewEpisodes: false }, {});
        await addFakeAnime(page);
        await openFakeAnimeSeason(page);
        await page.getByRole('button', { name: 'SHOW EPISODES: Fake Anime', exact: true }).click();
        await page.getByRole('combobox', { name: 'Releases' }).selectOption('complete');
        await expect(page.getByRole('combobox', { name: 'Releases' })).toHaveValue('complete');

        const reopened = await relaunch({ animeCheckNewEpisodes: false }, {});
        await openAnimeToday(reopened);
        await openFakeAnimeSeason(reopened);

        await expect(reopened.getByTestId('anime-season').getByTestId('anime-complete')).toHaveText('COMPLETE');
    });

    async function openAnimeLibrary(page: Page): Promise<void> {
        await page.getByRole('navigation', { name: 'Anime' }).getByRole('button', { name: 'LIBRARY', exact: true }).click();
    }

    function filterChips(complete: number, ongoing: number): Array<string | RegExp> {
        return ['ALL (1)', /^NEW \(\d+\)$/, `ONGOING (${String(ongoing)})`, `COMPLETE (${String(complete)})`];
    }

    test('filters the library by the releases: the anime AniList says ended are COMPLETE, and none is ONGOING', async () => {
        const aniList = await startAniList('FINISHED');
        try {
            const page = await relaunch({}, { PULLWAVE_ANIME_CHECK_MS: CHECK_EVERY_MS, PULLWAVE_ANILIST_URL: aniList.url });
            await addFakeAnime(page);
            await expect.poll(() => {
                return aniList.searched();
            }, { timeout: 20000 }).toContain('Fake Anime');
            await openAnimeLibrary(page);

            const chips = page.getByRole('group', { name: 'Show' });
            await expect(chips.getByRole('button')).toHaveText(filterChips(1, 0), { timeout: 20000 });
            await expect(chips.getByRole('button', { name: 'COMPLETE (1)' })).toHaveAttribute('title', 'With every season over: AniList says it ended, or you set it as complete');
            await expect(chips.getByRole('button', { name: 'ONGOING (0)' })).toHaveAttribute('title', 'Still coming out, or AniList does not know yet');

            await chips.getByRole('button', { name: 'COMPLETE (1)' }).click();
            await expect(chips.getByRole('button', { name: 'COMPLETE (1)' })).toHaveAttribute('aria-pressed', 'true');
            await expect(page.getByTestId('anime-card')).toHaveCount(1);
            await expect(page.getByTestId('anime-card')).toHaveAttribute('aria-label', 'Fake Anime');

            await chips.getByRole('button', { name: 'ONGOING (0)' }).click();
            await expect(chips.getByRole('button', { name: 'ONGOING (0)' })).toHaveAttribute('aria-pressed', 'true');
            await expect(chips.getByRole('button', { name: 'COMPLETE (1)' })).toHaveAttribute('aria-pressed', 'false');
            await expect(page.getByTestId('anime-card')).toHaveCount(0);
            await expect(page.getByText('Nothing ongoing in the library.')).toHaveClass('empty');
        } finally {
            await aniList.close();
        }
    });

    test('puts in ONGOING the anime AniList says nothing sure about, and moves it to COMPLETE when the user says it is complete', async () => {
        const page = await relaunch({ animeCheckNewEpisodes: false }, {});
        await addFakeAnime(page);
        await openAnimeLibrary(page);
        const chips = page.getByRole('group', { name: 'Show' });
        await expect(chips.getByRole('button')).toHaveText(filterChips(0, 1));

        await chips.getByRole('button', { name: 'ONGOING (1)' }).click();
        await expect(page.getByTestId('anime-card')).toHaveCount(1);
        await expect(page.getByTestId('anime-card')).toHaveAttribute('aria-label', 'Fake Anime');
        await chips.getByRole('button', { name: 'COMPLETE (0)' }).click();
        await expect(page.getByTestId('anime-card')).toHaveCount(0);
        await expect(page.getByText('Nothing complete in the library.')).toHaveClass('empty');

        await chips.getByRole('button', { name: 'ALL (1)' }).click();
        await openFakeAnimeSeason(page);
        await page.getByRole('button', { name: 'SHOW EPISODES: Fake Anime', exact: true }).click();
        await page.getByRole('combobox', { name: 'Releases' }).selectOption('complete');
        await expect(page.getByRole('combobox', { name: 'Releases' })).toHaveValue('complete');
        await page.getByRole('button', { name: 'BACK', exact: true }).click();
        await page.getByRole('button', { name: 'BACK TO LIBRARY' }).click();

        await expect(chips.getByRole('button')).toHaveText(filterChips(1, 0));
        await chips.getByRole('button', { name: 'COMPLETE (1)' }).click();
        await expect(page.getByTestId('anime-card')).toHaveCount(1);
        await expect(page.getByTestId('anime-card')).toHaveAttribute('aria-label', 'Fake Anime');
    });

    test('does not show the availability of the anime of the schedule in the source any more', async () => {
        const { page } = session;
        await openAnimeToday(page);

        await expect(page.getByText('AVAILABLE', { exact: true })).toHaveCount(0);
        await expect(page.getByText('NOT AVAILABLE', { exact: true })).toHaveCount(0);
        await expect(page.getByText('CHECKING…', { exact: true })).toHaveCount(0);
    });

    test.describe('translating the subtitles of the downloaded episodes', () => {
        const TOKEN = 'sk-e2e-auto';
        const ENGLISH_SUBTITLE = 'WEBVTT\n\n1\n00:00:01.000 --> 00:00:03.000\nHello there\n\n2\n00:00:04.000 --> 00:00:06.000\nSee you\n';
        const SPANISH_SUBTITLE = 'WEBVTT\n\n1\n00:00:01.000 --> 00:00:03.000\nES: Hello there\n\n2\n00:00:04.000 --> 00:00:06.000\nES: See you\n';
        const SWITCH = 'Translate the subtitles of the episodes downloaded';
        const HINT = 'Once a downloaded episode is complete, its subtitle is translated in the background into the language of "Anime subtitles" (the language of the app when it is "WHAT ANI-CLI PICKS"; Portuguese is translated into Brazilian Portuguese), if the episode has a subtitle but none in that language. Episodes with no subtitle are left as they are. It uses the token of the translation provider and turns itself off when the provider refuses (no credit left, token not accepted, model not found).';
        const NEEDS_SETUP = 'Save the token and the model of the provider in SUBTITLE TRANSLATION to turn this on.';

        interface LlmRequest {
            method: string | undefined;
            path: string;
            authorization: string | undefined;
            contentType: string | undefined;
            body: { model: string; messages: Array<{ role: string; content: string }> };
        }

        let server: Server;
        let baseUrl: string;
        let received: LlmRequest[];
        let answerWith: number;

        test.beforeAll(async () => {
            received = [];
            server = createServer((request, response) => {
                const chunks: Buffer[] = [];
                request.on('data', (chunk: Buffer) => {
                    chunks.push(chunk);
                });
                request.on('end', () => {
                    const body = JSON.parse(Buffer.concat(chunks).toString('utf-8')) as LlmRequest['body'];
                    received.push({ method: request.method, path: request.url ?? '', authorization: request.headers.authorization, contentType: request.headers['content-type'], body });
                    if (answerWith !== 200) {
                        response.writeHead(answerWith, { 'Content-Type': 'text/plain' }).end('the provider says no');
                        return;
                    }
                    const items = JSON.parse(body.messages[1]?.content ?? '[]') as Array<{ i: number; source: string }>;
                    const translated = items.map((item) => {
                        return { i: item.i, text: `ES: ${item.source}` };
                    });
                    response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(translated) } }] }));
                });
            });
            await new Promise<void>((resolveListening) => {
                server.listen(0, '127.0.0.1', resolveListening);
            });
            baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        });

        test.afterAll(async () => {
            server.closeAllConnections();
            await new Promise<void>((resolveClosed) => {
                server.close(() => {
                    resolveClosed();
                });
            });
        });

        test.beforeEach(() => {
            received.length = 0;
            answerWith = 200;
        });

        function providerSettings(): Record<string, unknown> {
            return { translateProvider: 'custom', translateModel: 'fake-model', translateBaseUrl: `${baseUrl}/v1`, animeCheckNewEpisodes: false, animeAutoDownloadNew: true };
        }

        async function relaunchWithProvider(settings: Record<string, unknown>, withToken = true): Promise<Page> {
            await session.app.close();
            const userData = join(workDir, 'user-data');
            mkdirSync(userData, { recursive: true });
            writeFileSync(join(userData, 'llm-tokens.json'), JSON.stringify(withToken ? { custom: Buffer.from(TOKEN, 'utf-8').toString('base64') } : {}));
            session = await launch(userData, { ...providerSettings(), ...settings }, { PULLWAVE_FAKE_SECRETS: '1' });
            return session.page;
        }

        function sourceHasEnglishSubtitles(): void {
            mkdirSync(historyFolder(), { recursive: true });
            writeFileSync(join(historyFolder(), 'download-subtitle'), ENGLISH_SUBTITLE);
        }

        function episodeFile(name: string): string {
            return join(session.animeDir, 'Fake Anime', 'Season 1', 'Episode 4', `Fake Anime Episode 4.${name}`);
        }

        async function findAndDownloadTheFourthEpisode(page: Page): Promise<void> {
            await addFakeAnime(page);
            await openUpdates(page);
            await page.getByRole('button', { name: 'LOOK FOR NEW EPISODES', exact: true }).click();
            await expect(page.getByRole('button', { name: 'LOOK FOR NEW EPISODES', exact: true })).toBeEnabled();
            sourceGetsAFourthEpisode();
            await page.getByRole('button', { name: 'LOOK FOR NEW EPISODES', exact: true }).click();
            await waitForDownloaded(page);
            expect(
                calls().filter((line) => {
                    return line.includes('-d ');
                })
            ).toEqual(['sub | -d -S 1 -e 4 -q best fake']);
        }

        test('is off by default, and nothing is translated then', async () => {
            const page = await relaunchWithProvider({});
            sourceHasEnglishSubtitles();

            await findAndDownloadTheFourthEpisode(page);
            await page.waitForTimeout(1500);

            expect(received).toEqual([]);
            expect(existsSync(episodeFile('translated-Spanish.vtt'))).toBe(false);
            expect(readFileSync(episodeFile('subtitle-English.vtt'), 'utf-8')).toBe(ENGLISH_SUBTITLE);
            await openAnimeSettings(page);
            await expect(page.getByRole('switch', { name: SWITCH })).not.toBeChecked();
            await expect(page.getByRole('switch', { name: SWITCH })).toBeEnabled();
        });

        test('cannot be turned on until the token is saved, saves it at once, and turns itself off when the token is removed', async () => {
            const page = await relaunchWithProvider({}, false);
            await openAnimeSettings(page);
            const toggle = page.getByRole('switch', { name: SWITCH });
            await expect(toggle).not.toBeChecked();
            await expect(toggle).toBeDisabled();
            await expect(page.getByText(NEEDS_SETUP)).toBeVisible();
            await expect(page.getByText(HINT)).toHaveCount(0);

            await page.getByLabel('Token (API key)', { exact: true }).fill(TOKEN);
            await page.getByRole('button', { name: 'SAVE TOKEN' }).click();
            await expect(page.getByText('A token is saved for this provider.')).toBeVisible();
            await expect(toggle).toBeEnabled();
            await expect(page.getByText(HINT)).toBeVisible();
            await expect(page.getByText(NEEDS_SETUP)).toHaveCount(0);

            await toggle.click();
            await expect(toggle).toBeChecked();
            await expect.poll(() => {
                return savedSettings().animeAutoTranslateNew;
            }).toBe(true);

            await page.getByRole('button', { name: 'REMOVE TOKEN' }).click();
            await answerConfirm(page, 'Remove the token?', 'REMOVE TOKEN');

            await expect(page.locator('.toast').filter({ hasText: 'The automatic subtitle translation was turned off: the token or the model of the translation provider is missing.' })).toBeVisible();
            await expect.poll(() => {
                return savedSettings().animeAutoTranslateNew;
            }).toBe(false);
            await expect(toggle).not.toBeChecked();
            await expect(toggle).toBeDisabled();
            await expect(page.getByText(NEEDS_SETUP)).toBeVisible();
            expect(received).toEqual([]);
        });

        test('cannot be turned on while the settings have no model', async () => {
            const page = await relaunchWithProvider({ translateModel: '' });
            await openAnimeSettings(page);

            await expect(page.getByText('A token is saved for this provider.')).toBeVisible();
            await expect(page.getByRole('switch', { name: SWITCH })).toBeDisabled();
            await expect(page.getByText(NEEDS_SETUP)).toBeVisible();
        });

        test('translates the English subtitle of the new episode the look downloaded into the language of the anime subtitles, with the provider of the settings', async () => {
            const page = await relaunchWithProvider({ animeAutoTranslateNew: true, animeSubtitles: 'Spanish' });
            sourceHasEnglishSubtitles();

            await findAndDownloadTheFourthEpisode(page);

            await expect.poll(() => {
                return existsSync(episodeFile('translated-Spanish.vtt'));
            }, { timeout: 15000 }).toBe(true);
            expect(readFileSync(episodeFile('translated-Spanish.vtt'), 'utf-8')).toBe(SPANISH_SUBTITLE);
            expect(received).toHaveLength(1);
            expect(received[0]).toMatchObject({
                method: 'POST',
                path: '/v1/chat/completions',
                authorization: `Bearer ${TOKEN}`,
                contentType: 'application/json',
                body: { model: 'fake-model' }
            });
            expect(received[0]?.body.messages).toHaveLength(2);
            expect(received[0]?.body.messages[0]?.role).toBe('system');
            expect(received[0]?.body.messages[0]?.content).toContain('Spanish');
            expect(received[0]?.body.messages[1]).toEqual({ role: 'user', content: JSON.stringify(['Hello there', 'See you']) });
            expect(savedSettings().animeAutoTranslateNew).toBe(true);
        });

        test('translates into the language of the app when the anime subtitles are what ani-cli picks', async () => {
            const page = await relaunchWithProvider({ animeAutoTranslateNew: true, animeSubtitles: 'default' });
            sourceHasEnglishSubtitles();
            writeFileSync(join(historyFolder(), 'download-subtitle-label'), 'Spanish');
            writeFileSync(join(historyFolder(), 'download-subtitle-is-default'), '');

            await findAndDownloadTheFourthEpisode(page);

            await expect.poll(() => {
                return existsSync(episodeFile('translated-English.vtt'));
            }, { timeout: 15000 }).toBe(true);
            expect(received).toHaveLength(1);
            expect(received[0]?.body.messages[0]?.content).toContain('English');
        });

        test('leaves the episode that has a subtitle in that language already', async () => {
            const page = await relaunchWithProvider({ animeAutoTranslateNew: true, animeSubtitles: 'English' });
            sourceHasEnglishSubtitles();

            await findAndDownloadTheFourthEpisode(page);
            await page.waitForTimeout(1500);

            expect(received).toEqual([]);
            expect(existsSync(episodeFile('translated-English.vtt'))).toBe(false);
            expect(savedSettings().animeAutoTranslateNew).toBe(true);
        });

        test('leaves the episode whose subtitle of the source names the language in that language, as the file name writes it, and asks the provider nothing', async () => {
            const page = await relaunchWithProvider({ animeAutoTranslateNew: true, animeSubtitles: 'Spanish' });
            sourceHasEnglishSubtitles();
            writeFileSync(join(historyFolder(), 'download-subtitle-label'), 'Español');

            await findAndDownloadTheFourthEpisode(page);
            await page.waitForTimeout(1500);

            expect(readdirSync(join(session.animeDir, 'Fake Anime', 'Season 1', 'Episode 4')).filter((name) => {
                return /^Fake Anime Episode 4\.subtitle-Espa_+ol\.vtt$/.test(name);
            })).toHaveLength(1);
            expect(received).toEqual([]);
            expect(existsSync(episodeFile('translated-Spanish.vtt'))).toBe(false);
            expect(savedSettings().animeAutoTranslateNew).toBe(true);
        });

        test('leaves the episode that has no subtitle to start from', async () => {
            const page = await relaunchWithProvider({ animeAutoTranslateNew: true, animeSubtitles: 'Spanish' });

            await findAndDownloadTheFourthEpisode(page);
            await page.waitForTimeout(1500);

            expect(received).toEqual([]);
            expect(existsSync(episodeFile('translated-Spanish.vtt'))).toBe(false);
            expect(existsSync(episodeFile('generated-Spanish.vtt'))).toBe(false);
            expect(savedSettings().animeAutoTranslateNew).toBe(true);
        });

        test('translates a single episode the user downloaded manually when the target subtitle is missing', async () => {
            const page = await relaunchWithProvider({ animeAutoTranslateNew: true, animeSubtitles: 'Spanish' });
            sourceHasEnglishSubtitles();
            await openAnimeTab(page);
            await openFirstResult(page);

            await downloadFromLibrary(page, [1]);
            await waitForDownloaded(page);

            const translated = join(session.animeDir, 'Fake Anime', 'Season 1', 'Episode 1', 'Fake Anime Episode 1.translated-Spanish.vtt');
            await expect.poll(() => {
                return existsSync(translated);
            }, { timeout: 15000 }).toBe(true);
            expect(readFileSync(translated, 'utf-8')).toBe(SPANISH_SUBTITLE);
            expect(received).toHaveLength(1);
            expect(received[0]?.body.messages[0]?.content).toContain('Spanish');
            expect(received[0]?.body.messages[1]).toEqual({ role: 'user', content: JSON.stringify(['Hello there', 'See you']) });
        });

        test('translates every episode when the user downloads a whole season manually', async () => {
            const page = await relaunchWithProvider({ animeAutoTranslateNew: true, animeSubtitles: 'Spanish' });
            sourceHasEnglishSubtitles();
            await openAnimeTab(page);
            await openFirstResult(page);
            await confirmAdd(page);
            await page.getByRole('button', { name: 'VIEW IN LIBRARY', exact: true }).click();
            await page.getByRole('button', { name: 'DOWNLOAD SEASON: Fake Anime', exact: true }).click();

            const translatedPaths = [1, 2, 3].map((number) => {
                return join(session.animeDir, 'Fake Anime', 'Season 1', `Episode ${number}`, `Fake Anime Episode ${number}.translated-Spanish.vtt`);
            });
            await expect.poll(() => {
                return translatedPaths.every((path) => {
                    return existsSync(path);
                });
            }, { timeout: 20000 }).toBe(true);
            translatedPaths.forEach((path) => {
                expect(readFileSync(path, 'utf-8')).toBe(SPANISH_SUBTITLE);
            });
            expect(received).toHaveLength(3);
            expect(savedSettings().animeAutoTranslateNew).toBe(true);
        });

        test('leaves a manually downloaded episode that already has the target subtitle', async () => {
            const page = await relaunchWithProvider({ animeAutoTranslateNew: true, animeSubtitles: 'English' });
            sourceHasEnglishSubtitles();
            await openAnimeTab(page);
            await openFirstResult(page);

            await downloadFromLibrary(page, [1]);
            await waitForDownloaded(page);
            await page.waitForTimeout(1500);

            expect(received).toEqual([]);
            expect(existsSync(join(session.animeDir, 'Fake Anime', 'Season 1', 'Episode 1', 'Fake Anime Episode 1.translated-English.vtt'))).toBe(false);
        });

        test('turns itself off and says so when the provider has no credit left', async () => {
            answerWith = 402;
            const page = await relaunchWithProvider({ animeAutoTranslateNew: true, animeSubtitles: 'Spanish' });
            sourceHasEnglishSubtitles();

            await findAndDownloadTheFourthEpisode(page);

            await expect(page.locator('.toast').filter({ hasText: 'The automatic subtitle translation was turned off: the translation provider has no credit left.' })).toBeVisible({ timeout: 15000 });
            await expect.poll(() => {
                return savedSettings().animeAutoTranslateNew;
            }).toBe(false);
            expect(received).toHaveLength(1);
            expect(received[0]).toMatchObject({ method: 'POST', path: '/v1/chat/completions', authorization: `Bearer ${TOKEN}` });
            expect(existsSync(episodeFile('translated-Spanish.vtt'))).toBe(false);
            await openAnimeSettings(page);
            await expect(page.getByRole('switch', { name: SWITCH })).not.toBeChecked();
            await expect(page.getByRole('switch', { name: SWITCH })).toBeEnabled();
        });

        test('turns itself off when the provider does not accept the token', async () => {
            answerWith = 401;
            const page = await relaunchWithProvider({ animeAutoTranslateNew: true, animeSubtitles: 'Spanish' });
            sourceHasEnglishSubtitles();

            await findAndDownloadTheFourthEpisode(page);

            await expect(page.locator('.toast').filter({ hasText: 'The automatic subtitle translation was turned off: the translation provider did not accept the token.' })).toBeVisible({ timeout: 15000 });
            await expect.poll(() => {
                return savedSettings().animeAutoTranslateNew;
            }).toBe(false);
        });
    });
});

function mangaFolderOf(directory: string): string {
    return join(directory, 'manga');
}

async function relaunchWithSettings(settings: Record<string, unknown>): Promise<void> {
    const { userData } = session;
    await session.app.close();
    session = await launch(userData, settings);
}

test.describe('the disk space of the anime', () => {
    test('shows the disk space, what the anime folder takes and what the manga folder takes, with the numbers counting up', { tag: '@windows' }, async () => {
        const { animeDir } = session;
        const mangaDir = mangaFolderOf(workDir);
        mkdirSync(join(animeDir, 'Some Show'), { recursive: true });
        mkdirSync(join(mangaDir, 'One Piece'), { recursive: true });
        writeFileSync(join(animeDir, 'Some Show', 'ep1.mp4'), Buffer.alloc(3 * 1024 * 1024));
        writeFileSync(join(animeDir, 'ep2.mp4'), Buffer.alloc(1024 * 1024));
        writeFileSync(join(mangaDir, 'One Piece', 'Chapter 1.cbz'), Buffer.alloc(2 * 1024 * 1024));
        await relaunchWithSettings({ mangaDirectory: mangaDir });
        const { page } = session;
        await openAnimeSettings(page);
        const chart = page.getByTestId('disk-usage-anime');
        await expect(chart.getByText('DISK SPACE')).toBeVisible();
        await expect(chart.getByTestId('disk-folder')).toHaveText('4.0 MiB', { timeout: 10000 });
        await expect(chart.getByTestId('disk-sibling')).toHaveText('2.0 MiB', { timeout: 10000 });
        await expect(chart.getByText('This folder')).toBeVisible();
        await expect(chart.getByText('Manga folder')).toBeVisible();
        await expect(chart.getByText('Anime folder')).toHaveCount(0);
        await expect(chart.getByText('Other files')).toBeVisible();
        await expect(chart.getByText('Free', { exact: true })).toBeVisible();
        await expect(chart.getByTestId('disk-sibling-note')).toHaveCount(0);
        await expect(chart.getByTestId('disk-percent')).toHaveText(/^\d+%$/);
        await expect(chart.getByTestId('disk-free')).toHaveText(/^\d+(\.\d)? (GiB|TiB|MiB)$/);
        await expect(chart.getByTestId('disk-others')).toHaveText(/^\d+(\.\d)? (B|KiB|MiB|GiB|TiB)$/);
        await expect(chart.locator('.disk__segment--folder')).toHaveAttribute('stroke-dasharray', /^\d+(\.\d+)? \d+(\.\d+)?$/);
        await expect(chart.locator('.disk__segment--sibling')).toHaveAttribute('stroke-dasharray', /^\d+(\.\d+)? \d+(\.\d+)?$/);
        await expectSiblingAfterFolder(chart);
        await expect(chart.getByRole('img')).toHaveAttribute('aria-label', /^Disk space of the folder: 4\.0 MiB in the folder, Manga folder 2\.0 MiB, .* in other files, .* free of .*$/);
        await expect(page.getByTestId('disk-usage-manga')).toHaveCount(0);

        writeFileSync(join(animeDir, 'ep3.mp4'), Buffer.alloc(2 * 1024 * 1024));
        writeFileSync(join(mangaDir, 'One Piece', 'Chapter 2.cbz'), Buffer.alloc(1024 * 1024));
        await chart.getByRole('button', { name: 'REFRESH' }).click();
        await expect(chart.getByTestId('disk-folder')).toHaveText('6.0 MiB', { timeout: 10000 });
        await expect(chart.getByTestId('disk-sibling')).toHaveText('3.0 MiB', { timeout: 10000 });
    });

    test('shows the manga folder as empty when it has no files yet', async () => {
        await relaunchWithSettings({ mangaDirectory: mangaFolderOf(workDir) });
        await openAnimeSettings(session.page);
        const chart = session.page.getByTestId('disk-usage-anime');
        await expect(chart.getByText('Manga folder')).toBeVisible({ timeout: 10000 });
        await expect(chart.getByTestId('disk-sibling')).toHaveText('0 B');
        await expect(chart.locator('.disk__segment--sibling')).toHaveAttribute('stroke-dasharray', '0 100');
        await expect(chart.getByTestId('disk-sibling-note')).toHaveCount(0);
    });

    test('warns that the folders overlap and counts the files once when the manga folder is inside the anime folder', { tag: '@windows' }, async () => {
        const { animeDir } = session;
        const inside = join(animeDir, 'manga');
        mkdirSync(inside, { recursive: true });
        writeFileSync(join(animeDir, 'ep1.mp4'), Buffer.alloc(3 * 1024 * 1024));
        writeFileSync(join(inside, 'Chapter 1.cbz'), Buffer.alloc(1024 * 1024));
        await relaunchWithSettings({ mangaDirectory: inside });
        const chart = session.page.getByTestId('disk-usage-anime');
        await openAnimeSettings(session.page);
        await expect(chart.getByTestId('disk-folder')).toHaveText('4.0 MiB', { timeout: 10000 });
        await expect(chart.getByTestId('disk-sibling')).toHaveText('1.0 MiB', { timeout: 10000 });
        await expect(chart.getByTestId('disk-sibling-note')).toHaveText('The folders overlap, so these files are counted only once.');
        await expectNoSiblingInRing(chart);
    });

    test('warns that the folders overlap when both sections use the same folder', async () => {
        const { animeDir } = session;
        mkdirSync(animeDir, { recursive: true });
        writeFileSync(join(animeDir, 'ep1.mp4'), Buffer.alloc(2 * 1024 * 1024));
        await relaunchWithSettings({ mangaDirectory: animeDir });
        const chart = session.page.getByTestId('disk-usage-anime');
        await openAnimeSettings(session.page);
        await expect(chart.getByTestId('disk-folder')).toHaveText('2.0 MiB', { timeout: 10000 });
        await expect(chart.getByTestId('disk-sibling')).toHaveText('2.0 MiB', { timeout: 10000 });
        await expect(chart.getByTestId('disk-sibling-note')).toHaveText('The folders overlap, so these files are counted only once.');
        await expectNoSiblingInRing(chart);
    });

    test('warns that the manga folder is on another disk and leaves it out of the ring', { tag: '@windows' }, async () => {
        const otherDisk = makeFolderOnAnotherDisk(workDir);
        if (otherDisk === null) {
            test.skip(true, 'needs another disk to put the manga folder on (Linux has /dev/shm)');
            return;
        }
        try {
            const mangaDir = join(otherDisk, 'manga');
            mkdirSync(mangaDir, { recursive: true });
            mkdirSync(session.animeDir, { recursive: true });
            writeFileSync(join(mangaDir, 'Chapter 1.cbz'), Buffer.alloc(2 * 1024 * 1024));
            writeFileSync(join(session.animeDir, 'ep1.mp4'), Buffer.alloc(1024 * 1024));
            await relaunchWithSettings({ mangaDirectory: mangaDir });
            const chart = session.page.getByTestId('disk-usage-anime');
            await openAnimeSettings(session.page);
            await expect(chart.getByTestId('disk-folder')).toHaveText('1.0 MiB', { timeout: 10000 });
            await expect(chart.getByTestId('disk-sibling')).toHaveText('2.0 MiB', { timeout: 10000 });
            await expect(chart.getByTestId('disk-sibling-note')).toHaveText('On another disk, so it is not part of the ring.');
            await expectNoSiblingInRing(chart);
        } finally {
            rmSync(otherDisk, { recursive: true, force: true });
        }
    });

    test('measures the new folder, and still shows the manga folder, once the anime folder is migrated', async () => {
        const mangaDir = mangaFolderOf(workDir);
        mkdirSync(mangaDir, { recursive: true });
        writeFileSync(join(mangaDir, 'Chapter 1.cbz'), Buffer.alloc(2 * 1024 * 1024));
        await relaunchWithSettings({ mangaDirectory: mangaDir });
        await downloadFirstEpisode(session.page);
        const target = join(workDir, 'migrated');
        mkdirSync(target, { recursive: true });
        writeFileSync(join(target, 'extra.bin'), Buffer.alloc(1024 * 1024));
        const { userData } = session;
        await session.app.close();
        session = await launch(userData, { mangaDirectory: mangaDir }, { PULLWAVE_STORAGE_MIGRATE_DIR: target });
        const { page } = session;

        await openAnimeSettings(page);
        const chart = page.getByTestId('disk-usage-anime');
        await expect(chart.getByTestId('disk-folder')).toHaveText(/^\d+(\.\d)? (B|KiB)$/, { timeout: 10000 });
        await page.getByTestId('anime-manage-storage').click();
        await page.getByTestId('storage-migrate-primary').click();
        await expect(page.getByTestId('storage-notice')).toHaveText(`Migrated disk "Primary Library" to "${target}" (3 files).`);
        await page.getByRole('button', { name: '← BACK' }).click();

        await expect(chart.getByTestId('disk-folder')).toHaveText('1.0 MiB', { timeout: 10000 });
        await expect(chart.getByTestId('disk-sibling')).toHaveText('2.0 MiB');
        await expect(chart.getByRole('button', { name: 'REFRESH' })).toBeEnabled();
        expect(existsSync(session.animeDir)).toBe(false);
    });
});
