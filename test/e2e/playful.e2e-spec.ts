import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import './display';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { installedProgramsEnv } from './programs';

const ROOT = resolve(__dirname, '../..');
const ELECTRON_PATH = createRequire(__filename)('electron') as unknown as string;
const FAKE_ANI_CLI = resolve(__dirname, 'fixtures/fake-ani-cli.sh');
const FAKE_YTDLP = resolve(__dirname, 'fixtures/fake-yt-dlp.js');
const DAY_MS = 24 * 60 * 60 * 1000;
const KONAMI = ['ArrowUp', 'ArrowUp', 'ArrowDown', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ArrowLeft', 'ArrowRight', 'b', 'a'];

test.setTimeout(120000);

interface Session {
    app: ElectronApplication;
    page: Page;
    work: string;
}

let session: Session;

async function launch(): Promise<Session> {
    const work = mkdtempSync(join(tmpdir(), 'pullwave-playful-'));
    const userData = join(work, 'user-data');
    mkdirSync(userData, { recursive: true });
    writeFileSync(
        join(userData, 'settings.json'),
        JSON.stringify({ language: 'en', checkUpdatesOnStart: false, verifyLiveEnd: false, ytdlpPath: FAKE_YTDLP, downloadDir: join(work, 'd'), animeDownloadDir: join(work, 'anime') })
    );
    const now = Date.now();
    writeFileSync(
        join(userData, 'history.json'),
        JSON.stringify([
            { id: 'a', url: 'https://x/1', title: 'Today', filePath: join(work, 'a.mp4'), status: 'done', errorTitle: null, finishedAt: now },
            { id: 'b', url: 'https://x/2', title: 'Yesterday', filePath: join(work, 'b.mp4'), status: 'done', errorTitle: null, finishedAt: now - DAY_MS },
            { id: 'c', url: 'https://x/3', title: 'Before', filePath: join(work, 'c.mp4'), status: 'done', errorTitle: null, finishedAt: now - 2 * DAY_MS },
            { id: 'd', url: 'https://x/4', title: 'Failed', filePath: null, status: 'error', errorTitle: 'Video unavailable', finishedAt: now }
        ])
    );
    const app = await electron.launch({
        executablePath: ELECTRON_PATH,
        args: [ROOT, '--no-sandbox', `--user-data-dir=${userData}`],
        env: { ...process.env, ...installedProgramsEnv(work), PULLWAVE_ANI_CLI: FAKE_ANI_CLI, PULLWAVE_ANILIST_URL: 'http://127.0.0.1:9/graphql', PULLWAVE_COVER_FALLBACK_URL: 'http://127.0.0.1:9', FAKE_YTDLP_LOG: join(work, 'y.log') }
    });
    const page = await app.firstWindow();
    await page.waitForSelector('.logo');
    await expect(page.getByText('// BOOTING SYSTEMS…')).toBeHidden({ timeout: 60000 });
    return { app, page, work };
}

test.beforeAll(async () => {
    session = await launch();
});

test.afterAll(async () => {
    await session.app.close();
    rmSync(session.work, { recursive: true, force: true });
});

async function typeKonami(page: Page): Promise<void> {
    for (const key of KONAMI) {
        await page.keyboard.press(key);
    }
}

async function goHome(page: Page): Promise<void> {
    await page.locator('#side-nav > button').first().click();
    await page.locator('section.home').waitFor({ state: 'visible' });
}

test('the home screen shows the week in numbers, with a greeting', async () => {
    const { page } = session;
    await page.locator('section.home').waitFor({ state: 'visible', timeout: 60000 });
    const stats = page.getByRole('region', { name: 'Your week in numbers' });
    await expect(stats).toBeVisible();
    await expect(stats.locator('.stats__greeting')).toHaveText(/^(Good morning|Good afternoon|Good evening|Still up\? The wave never sleeps)$/);
    await expect(stats.locator('.stats__title')).toHaveText('LAST 7 DAYS');
    await expect(stats.locator('dt')).toHaveText(['Downloads', 'Episodes watched', 'Chapters read', 'Days in a row']);
    await expect(stats.locator('[data-stat="downloads"] dd')).toHaveText('3', { timeout: 10000 });
    await expect(stats.locator('[data-stat="watched"] dd')).toHaveText('0');
    await expect(stats.locator('[data-stat="read"] dd')).toHaveText('0');
    await expect(stats.locator('[data-stat="streak"] dd')).toHaveText('3');
    await expect(stats.locator('.count-up')).toHaveCount(0);
    await expect(stats.locator('ul')).toHaveCount(0);
});

test('the wave of the name stands still, dances a few times after five clicks on the name and takes a colour of the theme per bar with the Konami code', async () => {
    const { page } = session;
    await goHome(page);
    const wave = page.locator('.brand__wave');
    const bars = wave.locator('.brand__bar');
    await expect(wave).toHaveClass('brand__wave');
    expect(await bars.first().evaluate((bar) => { return getComputedStyle(bar).animationName; })).toBe('none');
    await page.locator('.brand').click({ clickCount: 5, delay: 40 });
    await expect(wave).toHaveClass(/brand__wave--dance/);
    expect(await bars.first().evaluate((bar) => {
        const style = getComputedStyle(bar);
        return { name: style.animationName, count: style.animationIterationCount };
    })).toEqual({ name: 'bp-wave-dance', count: '3' });
    await expect(wave).not.toHaveClass(/brand__wave--dance/, { timeout: 5000 });
    await typeKonami(page);
    await expect(wave).toHaveClass(/brand__wave--rainbow/);
    const colours = await bars.evaluateAll((items) => {
        return items.map((item) => {
            const style = getComputedStyle(item);
            return [style.backgroundColor, style.backgroundImage, style.filter];
        });
    });
    expect(new Set(colours.map((colour) => { return colour[0]; })).size).toBe(5);
    colours.forEach((colour) => {
        expect(colour.slice(1)).toEqual(['none', 'none']);
    });
    await typeKonami(page);
    await expect(wave).not.toHaveClass(/brand__wave--rainbow/);
});

test('the code shows a notice with no timer over it, and throws no confetti over the window', async () => {
    const { page } = session;
    await goHome(page);
    await expect(page.locator('.toast--info')).toHaveCount(0, { timeout: 10000 });
    await typeKonami(page);
    const toast = page.locator('.toast--info', { hasText: 'Rainbow wave unlocked!' });
    await expect(toast).toBeVisible();
    const timer = await toast.evaluate((element) => {
        const style = getComputedStyle(element, '::before');
        return { content: style.content, name: style.animationName };
    });
    expect(timer).toEqual({ content: 'none', name: 'none' });
    expect(await page.locator('body > canvas').count()).toBe(0);
    await typeKonami(page);
    await expect(page.locator('.brand__wave')).not.toHaveClass(/brand__wave--rainbow/);
});

test('the aurora takes the colour of the section the user is in, and a pill slides to the active section', async () => {
    const { page } = session;
    await goHome(page);
    expect(await page.evaluate(() => { return document.documentElement.dataset.section; })).toBe('home');
    const nav = page.locator('#side-nav');
    await expect(nav.locator('.tab__pill')).toHaveCount(1);
    await expect(nav.locator('[data-section-id="home"] .tab__pill')).toHaveCount(1);
    await nav.locator('[data-section-id="downloads"]').click();
    await page.locator('section.downloads').waitFor({ state: 'visible' });
    expect(await page.evaluate(() => { return document.documentElement.dataset.section; })).toBe('downloads');
    await expect(nav.locator('.tab__pill')).toHaveCount(1);
    await expect(nav.locator('[data-section-id="downloads"] .tab__pill')).toHaveCount(1);
    await expect(nav.locator('[data-section-id="home"] .tab__pill')).toHaveCount(0);
    await expect(page.locator('section.downloads .tabs .tab--active .tab__pill')).toHaveCount(1);
    await nav.locator('[data-section-id="anime"]').click();
    await page.locator('section.anime').waitFor({ state: 'visible' });
    expect(await page.evaluate(() => { return document.documentElement.dataset.section; })).toBe('anime');
    await expect
        .poll(async () => {
            return page.evaluate(() => {
                const paint = (background: string): string => {
                    const probe = document.createElement('span');
                    probe.style.background = background;
                    document.body.appendChild(probe);
                    const painted = getComputedStyle(probe).backgroundColor;
                    probe.remove();
                    return painted;
                };
                return paint('var(--bp-aurora-a)') === paint('color-mix(in srgb, var(--magenta) 28%, transparent)');
            });
        })
        .toBe(true);
});

test('a press sends no ripple and leaves the button as it was', async () => {
    const { page } = session;
    await goHome(page);
    const button = page.locator('.downloads-indicator__button');
    const box = (await button.boundingBox()) as { x: number; y: number; width: number; height: number };
    await page.mouse.move(box.x + 10, box.y + 8);
    await page.mouse.down();
    const pressed = await button.evaluate((element) => {
        return { className: element.className, style: element.getAttribute('style'), animation: getComputedStyle(element).animationName };
    });
    expect(['topbar__button downloads-indicator__button', 'topbar__button downloads-indicator__button downloads-indicator__button--busy']).toContain(pressed.className);
    expect(pressed.style).toBeNull();
    expect(pressed.animation).toBe('none');
    await page.mouse.move(box.x + 400, box.y + 400);
    await page.mouse.up();
});

test('the control that has the focus when it is moved with the keys gets a still ring of its own, and no halo follows it', async () => {
    const { page } = session;
    await goHome(page);
    const nav = page.locator('#side-nav');
    await nav.locator('[data-section-id="downloads"]').focus();
    await page.keyboard.press('ArrowDown');
    const anime = nav.locator('[data-section-id="anime"]');
    await expect(anime).toBeFocused();
    await expect(page.locator('.focus-halo')).toHaveCount(0);
    expect(await anime.evaluate((element) => {
        const style = getComputedStyle(element);
        return { outline: style.outlineStyle, width: style.outlineWidth, animation: style.animationName };
    })).toEqual({ outline: 'solid', width: '3px', animation: 'none' });
});

test('the clock flips: every character of the time is its own element and they read as the time', async () => {
    const { page } = session;
    await goHome(page);
    const clock = page.locator('.topbar__clock');
    const characters = await clock.locator('.flip__char').evaluateAll((items) => {
        return items.map((item) => {
            return item.textContent;
        });
    });
    expect(characters.length).toBeGreaterThanOrEqual(5);
    await expect(clock).toHaveText(characters.join(''));
    await expect(clock).toHaveText(/^\d{2}:\d{2}\s?(AM|PM)?$/);
    expect(await clock.locator('.flip__char').first().evaluate((item) => { return getComputedStyle(item).animationName; })).toBe('none');
});

test('an empty screen of the anime section grows a ring in once above its message, with no picture in its place', async () => {
    const { page } = session;
    await page.locator('#side-nav [data-section-id="anime"]').click();
    await page.locator('section.anime').waitFor({ state: 'visible' });
    await page.getByRole('button', { name: 'LIBRARY', exact: true }).click();
    const empty = page.locator('.anime .empty').first();
    await expect(empty).toBeVisible();
    const ring = await empty.evaluate((element) => {
        const style = getComputedStyle(element, '::before');
        return { image: style.backgroundImage, width: style.width, height: style.height, border: style.borderTopWidth, radius: style.borderTopLeftRadius, animation: style.animationName, times: style.animationIterationCount };
    });
    expect(ring).toEqual({ image: 'none', width: '44px', height: '44px', border: '2px', radius: '50%', animation: 'bp-grow', times: '1' });
});

test('the home screen has the greeting of the hour with no picture beside it, and the wave of the name is forty pixels tall', async () => {
    const { page } = session;
    await goHome(page);
    await expect(page.locator('.stats__greeting')).toBeVisible();
    await expect(page.locator('.stats__who img')).toHaveCount(0);
    const wave = await page.locator('.brand__wave').evaluate((element) => {
        const bar = element.querySelector('.brand__bar') as HTMLElement;
        return { height: element.getBoundingClientRect().height, bar: bar.getBoundingClientRect().width };
    });
    expect(wave).toEqual({ height: 40, bar: 6 });
});

test('the pointer: the arrow everywhere, the hand on what can be pressed, the forbidden sign on what cannot, and the text shape only in fields', async () => {
    const { page } = session;
    const cursors = async (selector: string): Promise<string> => {
        return page.locator(selector).first().evaluate((element) => { return getComputedStyle(element).cursor; });
    };
    expect(await page.evaluate(() => { return getComputedStyle(document.body).cursor; })).toBe('default');
    await goHome(page);
    expect(await cursors('.section-card')).toBe('default');
    expect(await cursors('.section-card .section-card__title span')).toBe('default');
    expect(await cursors('.stats__greeting')).toBe('default');
    expect(await cursors('#side-nav [data-section-id="downloads"]')).toBe('pointer');
    await page.locator('#side-nav [data-section-id="downloads"]').click();
    await page.locator('section.downloads').waitFor({ state: 'visible' });
    await page.getByLabel('Link 1', { exact: true }).fill('');
    expect(await cursors('input[aria-label="Link 1"]')).toBe('text');
    await page.locator('section.downloads .tab--icon').click();
    const toggle = page.locator('label.field--toggle').first();
    await expect(toggle).toBeVisible();
    expect(await toggle.evaluate((element) => { return getComputedStyle(element).cursor; })).toBe('pointer');
    expect(await toggle.locator('.field__hint, .field__label, span').first().evaluate((element) => { return getComputedStyle(element).cursor; })).toBe('pointer');
    await page.locator('#side-nav [data-section-id="anime"]').click();
    await page.getByRole('navigation', { name: 'Anime' }).getByRole('button', { name: 'SEARCH', exact: true }).click();
    const search = page.locator('section.anime').getByRole('button', { name: 'SEARCH', exact: true }).last();
    await expect(search).toBeDisabled();
    expect(await search.evaluate((element) => { return getComputedStyle(element).cursor; })).toBe('not-allowed');
    await page.locator('#side-nav [data-section-id="settings"]').click();
    expect(await cursors('.settings__volume')).toBe('pointer');
});

test('the settings of the whole app have the volume of the sounds, kept in the window', async () => {
    const { page } = session;
    await page.locator('#side-nav [data-section-id="settings"]').click();
    const slider = page.getByLabel('Sound volume');
    await expect(slider).toBeVisible();
    await expect(slider).toHaveAttribute('min', '0');
    await expect(slider).toHaveAttribute('max', '1');
    await expect(slider).toHaveValue('1');
    await slider.evaluate((element) => {
        const input = element as HTMLInputElement;
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        setter?.call(input, '0.5');
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await expect(slider).toHaveValue('0.5');
    expect(await page.evaluate(() => { return window.localStorage.getItem('pullwave-ui-volume'); })).toBe('0.5');
    await expect(page.getByText('How loud the short sounds of the navigation and of the events are. The button of the top bar turns them on and off.')).toBeVisible();
});

test('a change of theme takes effect at once, with no circle over the screen', async () => {
    const { page } = session;
    await page.locator('#side-nav [data-section-id="settings"]').click();
    await page.emulateMedia({ colorScheme: 'light' });
    const select = page.getByLabel('Light or dark mode');
    await expect(select).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await select.selectOption('dark');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    expect(await page.evaluate(() => {
        return { revealing: document.documentElement.classList.contains('vt-theme'), revealX: document.documentElement.style.getPropertyValue('--reveal-x') };
    })).toEqual({ revealing: false, revealX: '' });
    expect(await page.evaluate(() => { return document.documentElement.dataset.themeStyle; })).toBe('flat');
});

test('active download bars and playing player timelines shimmer while reader, paused and hidden player timelines stay still', async () => {
    const { page } = session;
    const heads = await page.evaluate(() => {
        const host = document.createElement('div');
        host.innerHTML = [
            '<div id="probe-download" class="progress"><div class="progress__bar" style="width: 40%"></div></div>',
            '<div id="probe-reader" class="progress reader__progress"><div class="progress__bar" style="width: 100%"></div></div>',
            '<div id="probe-player-playing" class="player__controls" data-playing="true" data-hidden="false"><div class="player__timeline"><div class="progress"><div class="progress__bar" style="width: 100%"></div></div></div></div>',
            '<div id="probe-player-paused" class="player__controls" data-playing="false" data-hidden="false"><div class="player__timeline"><div class="progress"><div class="progress__bar" style="width: 100%"></div></div></div></div>',
            '<div id="probe-player-hidden" class="player__controls" data-playing="true" data-hidden="true"><div class="player__timeline"><div class="progress"><div class="progress__bar" style="width: 100%"></div></div></div></div>'
        ].join('');
        document.body.append(host);
        const headOf = (selector: string) => {
            const style = getComputedStyle(document.querySelector(`${selector} .progress__bar`) as Element, '::before');
            return { content: style.content, animation: style.animationName, playState: style.animationPlayState };
        };
        const result = {
            download: headOf('#probe-download'),
            reader: headOf('#probe-reader'),
            playerPlaying: headOf('#probe-player-playing'),
            playerPaused: headOf('#probe-player-paused'),
            playerHidden: headOf('#probe-player-hidden')
        };
        host.remove();
        return result;
    });
    expect(heads).toEqual({
        download: { content: '""', animation: 'progress-stripes', playState: 'running' },
        reader: { content: '""', animation: 'progress-stripes', playState: 'running' },
        playerPlaying: { content: '""', animation: 'progress-stripes', playState: 'running' },
        playerPaused: { content: '""', animation: 'progress-stripes', playState: 'paused' },
        playerHidden: { content: '""', animation: 'progress-stripes', playState: 'paused' }
    });
});
