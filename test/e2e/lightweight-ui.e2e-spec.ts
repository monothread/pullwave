import { expect, test, _electron as electron, type ElectronApplication, type Locator, type Page } from '@playwright/test';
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

interface PlayedAnimation {
    name: string;
    target: string;
    delay: number;
    iterations: number;
    properties: string[];
}

const COMPUTED_KEYS = ['offset', 'computedOffset', 'easing', 'composite'];

async function animationsAfter(page: Page, trigger: string | null, scope: string): Promise<PlayedAnimation[]> {
    return page.evaluate(
        ({ trigger: selector, scope: root, ignored }) => {
            if (selector !== null) {
                (document.querySelector(selector) as HTMLElement).click();
            }
            return new Promise<PlayedAnimation[]>((resolvePlayed) => {
                requestAnimationFrame(() => {
                    const played = document.getAnimations().flatMap((animation) => {
                        const effect = animation.effect;
                        if (!(animation instanceof CSSAnimation) || !(effect instanceof KeyframeEffect) || effect.target?.closest(root) == null) {
                            return [];
                        }
                        const properties = effect.getKeyframes().flatMap((keyframe) => {
                            return Object.keys(keyframe).filter((key) => {
                                return !ignored.includes(key);
                            });
                        });
                        return [
                            {
                                name: animation.animationName,
                                target: `${effect.target.classList.item(0) ?? ''}${effect.pseudoElement ?? ''}`,
                                delay: effect.getTiming().delay ?? 0,
                                iterations: effect.getTiming().iterations ?? 1,
                                properties: [...new Set(properties)].sort()
                            }
                        ];
                    });
                    resolvePlayed(played);
                });
            });
        },
        { trigger, scope, ignored: COMPUTED_KEYS }
    );
}

async function waitForStillness(page: Page): Promise<void> {
    await expect
        .poll(() => {
            return page.evaluate(() => {
                return document.getAnimations().filter((animation) => {
                    return animation.playState === 'running';
                }).length;
            });
        })
        .toBe(0);
}

async function drawEffects(page: Page): Promise<void> {
    await page.evaluate(() => {
        const box = document.createElement('section');
        box.className = 'effects';
        box.dataset.e2e = 'effects';
        box.innerHTML = `<div class="spotlight__dots"><button class="spotlight__dot"></button><button class="spotlight__dot spotlight__dot--current"></button></div>
            <section class="download-hero download-hero--done"><div class="download-hero__body">Episode 1</div></section>
            <span class="downloads-indicator__count">1</span>
            <ul class="cover-grid"><li class="job job--done series cover-card row--link"><span class="cover cover--none">No cover</span></li></ul>`;
        document.querySelector('section.home')?.prepend(box);
    });
}

async function whilePointedAt(page: Page, target: Locator, check: () => Promise<void>): Promise<void> {
    await expect(async () => {
        await page.mouse.move(2, 2);
        await target.hover();
        await check();
    }).toPass({ timeout: 30000 });
}

function entering(target: string, delay: number): PlayedAnimation {
    return { name: 'bp-enter', target, delay, iterations: 1, properties: ['opacity', 'transform'] };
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

test('the effects of the home, the menu and the main button play once, only by their opacity and transform, and leave nothing moving', async () => {
    const work = mkdtempSync(join(tmpdir(), 'pullwave-light-effects-'));
    const userData = join(work, 'user-data');
    mkdirSync(userData, { recursive: true });
    writeFileSync(
        join(userData, 'settings.json'),
        JSON.stringify({
            language: 'en',
            themeMode: 'dark',
            themeFamily: 'cyberpunk',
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
        await page.locator('.sidenav [data-section-id="downloads"]').click();
        await expect(page.locator('.app__main')).toHaveAttribute('data-section', 'downloads');
        await page.mouse.move(2, 2);
        await waitForStillness(page);

        const sections = await page.locator('.sidenav .tab').count();
        const cards = sections - 2;
        const home = await animationsAfter(page, '.sidenav [data-section-id="home"]', '.home');
        expect(home).toEqual([
            { name: 'bp-fade-in', target: 'home', delay: 0, iterations: 1, properties: ['opacity'] },
            entering('hero', 0),
            entering('stats', 60),
            ...Array.from({ length: cards }, (_, index) => {
                return entering('section-card', 120 + index * 60);
            })
        ]);
        await waitForStillness(page);

        const menu = await animationsAfter(page, '.topbar__menu', '.sidenav');
        expect(menu).toEqual(
            Array.from({ length: sections }, (_, index) => {
                return { name: 'bp-label-in', target: 'tab__label', delay: (index + 1) * 30, iterations: 1, properties: ['opacity', 'transform'] };
            })
        );
        await page.keyboard.press('Escape');
        await waitForStillness(page);

        const primary = page.locator('.section-cards .btn--primary').first();
        const light = async (): Promise<string> => {
            return primary.evaluate((element) => {
                return getComputedStyle(element, '::after').content;
            });
        };
        expect(await light()).toBe('none');
        await whilePointedAt(page, primary, async () => {
            expect(await light()).toBe('""');
            expect(await animationsAfter(page, null, '.section-cards')).toEqual([{ name: 'bp-sweep', target: 'btn::after', delay: 0, iterations: 1, properties: ['opacity', 'transform'] }]);
            await waitForStillness(page);
            expect(
                await primary.evaluate((element) => {
                    return element.scrollWidth - element.clientWidth;
                })
            ).toBe(0);
        });
        await page.mouse.move(2, 2);
        expect(await light()).toBe('none');

        await drawEffects(page);
        expect(await animationsAfter(page, null, '[data-e2e="effects"]')).toEqual([
            { name: 'bp-enter', target: 'effects', delay: 0, iterations: 1, properties: ['opacity', 'transform'] },
            { name: 'bp-dot-stretch', target: 'spotlight__dot', delay: 0, iterations: 1, properties: ['transform'] },
            { name: 'bp-sweep', target: 'download-hero::after', delay: 0, iterations: 1, properties: ['opacity', 'transform'] },
            { name: 'bp-grow', target: 'downloads-indicator__count', delay: 0, iterations: 1, properties: ['opacity', 'transform'] }
        ]);
        await waitForStillness(page);
        await whilePointedAt(page, page.locator('[data-e2e="effects"] .cover'), async () => {
            expect(await animationsAfter(page, null, '[data-e2e="effects"]')).toEqual([{ name: 'bp-cover-glint', target: 'job::before', delay: 0, iterations: 1, properties: ['opacity', 'transform'] }]);
            await waitForStillness(page);
            expect(
                await page.locator('[data-e2e="effects"] .cover-card').evaluate((card) => {
                    const glint = getComputedStyle(card, '::before');
                    const cover = card.querySelector('.cover') as HTMLElement;
                    return { opacity: glint.opacity, events: glint.pointerEvents, sameHeight: Math.abs(parseFloat(glint.height) - cover.offsetHeight) < 1 };
                })
            ).toEqual({ opacity: '0', events: 'none', sameHeight: true });
        });
    } finally {
        await session.app.close();
        rmSync(work, { recursive: true, force: true });
    }
});
