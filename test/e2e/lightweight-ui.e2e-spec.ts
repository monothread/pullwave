import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import './display';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { installedProgramsEnv } from './programs';

const ROOT = resolve(__dirname, '../..');
const ELECTRON_PATH = createRequire(__filename)('electron') as unknown as string;
const FAKE_ANI_CLI = resolve(__dirname, 'fixtures/fake-ani-cli.sh');
const FAKE_YTDLP = resolve(__dirname, 'fixtures/fake-yt-dlp.js');

test.setTimeout(120000);

interface Session {
    app: ElectronApplication;
    page: Page;
}

interface ScreenCost {
    attribute: boolean;
    topbarBlur: string;
    sidenavBlur: string;
    auroraAnimation: string;
    auroraBackground: string;
    hasFocusHalo: boolean;
    hasBackdrop: boolean;
    infiniteLoops: number;
    filtered: string[];
}

async function openApp(work: string, userData: string): Promise<Session> {
    const app = await electron.launch({
        executablePath: ELECTRON_PATH,
        args: [ROOT, '--no-sandbox', `--user-data-dir=${userData}`],
        env: {
            ...process.env,
            ...installedProgramsEnv(work),
            PULLWAVE_ANI_CLI: FAKE_ANI_CLI,
            PULLWAVE_ANILIST_URL: 'http://127.0.0.1:9/graphql',
            PULLWAVE_COVER_FALLBACK_URL: 'http://127.0.0.1:9',
            FAKE_YTDLP_LOG: join(work, 'y.log')
        }
    });
    const page = await app.firstWindow();
    await page.waitForSelector('.logo');
    await expect(page.getByText('// BOOTING SYSTEMS…')).toBeHidden({ timeout: 60000 });
    return { app, page };
}

async function costOf(page: Page): Promise<ScreenCost> {
    return page.evaluate(() => {
        const topbar = document.querySelector('.topbar') as HTMLElement;
        const sidenav = document.querySelector('.sidenav') as HTMLElement;
        const aurora = getComputedStyle(document.body, '::before');
        const filtered = Array.from(document.querySelectorAll('body *'))
            .filter((element) => {
                const style = getComputedStyle(element);
                return style.filter !== 'none' || style.backdropFilter !== 'none';
            })
            .map((element) => {
                return element.className.toString();
            });
        return {
            attribute: document.documentElement.hasAttribute('data-performance-mode'),
            topbarBlur: getComputedStyle(topbar).backdropFilter,
            sidenavBlur: getComputedStyle(sidenav).backdropFilter,
            auroraAnimation: aurora.animationName,
            auroraBackground: aurora.backgroundImage,
            hasFocusHalo: document.querySelector('.focus-halo') !== null,
            hasBackdrop: document.querySelector('.backdrop') !== null,
            infiniteLoops: document.getAnimations().filter((animation) => {
                return animation.effect?.getTiming().iterations === Infinity;
            }).length,
            filtered
        };
    });
}

const LIGHT: ScreenCost = {
    attribute: false,
    topbarBlur: 'none',
    sidenavBlur: 'none',
    auroraAnimation: 'none',
    auroraBackground: '',
    hasFocusHalo: false,
    hasBackdrop: false,
    infiniteLoops: 0,
    filtered: []
};

test('the interface is always the light one: no switch for it, no blur, no filter, no loop on any section, and an old setting for it is dropped', async () => {
    const work = mkdtempSync(join(tmpdir(), 'pullwave-light-ui-'));
    const userData = join(work, 'user-data');
    mkdirSync(userData, { recursive: true });
    writeFileSync(
        join(userData, 'settings.json'),
        JSON.stringify({
            language: 'en',
            themeMode: 'dark',
            themeFamily: 'cyberpunk',
            performanceMode: false,
            checkUpdatesOnStart: false,
            verifyLiveEnd: false,
            ytdlpPath: FAKE_YTDLP,
            downloadDir: join(work, 'd'),
            animeDownloadDir: join(work, 'anime')
        })
    );

    const session = await openApp(work, userData);
    try {
        const { page } = session;
        await page.locator('section.home').waitFor({ state: 'visible', timeout: 60000 });

        for (const section of ['home', 'downloads', 'anime', 'settings']) {
            await page.locator(`.sidenav [data-section-id="${section}"]`).click();
            await expect(page.locator('.app__main')).toHaveAttribute('data-section', section);
            const cost = await costOf(page);
            expect({ ...cost, auroraBackground: '' }, section).toEqual(LIGHT);
            expect(cost.auroraBackground, section).toContain('radial-gradient');
        }

        await expect(page.getByLabel('Performance mode')).toHaveCount(0);
        await page.getByLabel('Theme').selectOption('nord');
        await expect
            .poll(() => {
                const saved = JSON.parse(readFileSync(join(userData, 'settings.json'), 'utf-8')) as Record<string, unknown>;
                return { family: saved.themeFamily, hasPerformanceMode: 'performanceMode' in saved };
            })
            .toEqual({ family: 'nord', hasPerformanceMode: false });
        await page.evaluate(() => {
            window.localStorage.setItem('pullwave-performance-mode', 'off');
        });
        await page.reload();
        await page.locator('section.home, section.settings').first().waitFor({ state: 'visible', timeout: 60000 });
        const reloaded = await costOf(page);
        expect({ ...reloaded, auroraBackground: '' }).toEqual(LIGHT);
    } finally {
        await session.app.close();
        rmSync(work, { recursive: true, force: true });
    }
});
