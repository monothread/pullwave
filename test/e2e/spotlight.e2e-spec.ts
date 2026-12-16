import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import './display';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { installedProgramsEnv } from './programs';

const ROOT = resolve(__dirname, '../..');
const ELECTRON_PATH = createRequire(__filename)('electron') as unknown as string;
const FAKE_ANI_CLI = resolve(__dirname, 'fixtures/fake-ani-cli.sh');
const FAKE_YTDLP = resolve(__dirname, 'fixtures/fake-yt-dlp.js');

const FADE_MS = 300;
const MIDDLE_OF_THE_FADE_MS = 150;

interface OverflowingBox {
    box: string;
    hidden: number;
}

interface FadeSnapshot {
    stageLeft: number;
    stageWidth: number;
    stageOverflowX: string;
    stageOverflowY: string;
    slides: number;
    left: number;
    width: number;
    opacity: number;
    transform: string;
    boxShadow: string;
    animations: string[];
    overflowing: OverflowingBox[];
}

let app: ElectronApplication;
let page: Page;

test.beforeAll(async () => {
    const work = mkdtempSync(join(tmpdir(), 'pullwave-spotlight-'));
    const userData = join(work, 'user-data');
    mkdirSync(userData, { recursive: true });
    writeFileSync(
        join(userData, 'settings.json'),
        JSON.stringify({ language: 'en', checkUpdatesOnStart: false, verifyLiveEnd: false, ytdlpPath: FAKE_YTDLP, downloadDir: join(work, 'd'), animeDownloadDir: join(work, 'anime') })
    );
    app = await electron.launch({
        executablePath: ELECTRON_PATH,
        args: [ROOT, '--no-sandbox', `--user-data-dir=${userData}`],
        env: { ...process.env, ...installedProgramsEnv(work), PULLWAVE_ANI_CLI: FAKE_ANI_CLI, PULLWAVE_ANILIST_URL: 'http://127.0.0.1:9/graphql', PULLWAVE_COVER_FALLBACK_URL: 'http://127.0.0.1:9', FAKE_YTDLP_LOG: join(work, 'y.log') }
    });
    page = await app.firstWindow();
    await page.locator('section.home').waitFor({ state: 'visible', timeout: 60000 });
});

test.afterAll(async () => {
    await app.close();
});

async function drawSlide(): Promise<void> {
    await page.evaluate(() => {
        document.querySelector('[data-e2e="spotlight"]')?.remove();
        const section = document.createElement('section');
        section.className = 'spotlight';
        section.dataset.e2e = 'spotlight';
        section.innerHTML = `<div class="spotlight__stage"><div class="spotlight__slide hero">
                <div class="hero__art"></div>
                <div class="hero__body"><span class="hero__eyebrow">News</span><h2 class="hero__title">Entering</h2><p class="hero__meta">1 new episode</p></div>
            </div></div>`;
        document.querySelector('section.home')?.prepend(section);
    });
}

async function freezeFadeAt(milliseconds: number): Promise<FadeSnapshot> {
    return page.evaluate((at) => {
        const stage = document.querySelector<HTMLElement>('[data-e2e="spotlight"] .spotlight__stage');
        const slide = stage?.querySelector<HTMLElement>('.spotlight__slide');
        if (!stage || !slide) {
            throw new Error('the carousel was not drawn');
        }
        const animations = stage.getAnimations({ subtree: true });
        animations.forEach((animation) => {
            animation.pause();
            animation.currentTime = at;
        });
        const overflowing: OverflowingBox[] = [];
        for (let box: HTMLElement | null = stage.parentElement; box !== null; box = box.parentElement) {
            const hidden = box.scrollWidth - box.clientWidth;
            if (hidden > 0) {
                overflowing.push({ box: `${box.tagName.toLowerCase()}.${box.className}`, hidden });
            }
        }
        const stageRect = stage.getBoundingClientRect();
        const stageStyle = getComputedStyle(stage);
        const rect = slide.getBoundingClientRect();
        const style = getComputedStyle(slide);
        return {
            stageLeft: stageRect.left,
            stageWidth: stageRect.width,
            stageOverflowX: stageStyle.overflowX,
            stageOverflowY: stageStyle.overflowY,
            slides: stage.children.length,
            left: rect.left,
            width: rect.width,
            opacity: Number(style.opacity),
            transform: style.transform,
            boxShadow: style.boxShadow,
            animations: animations.map((animation) => {
                return (animation as CSSAnimation).animationName;
            }),
            overflowing
        };
    }, milliseconds);
}

test.describe('when the carousel shows a new slide', () => {
    test('fades only the new slide in, by its opacity, with no transform and the slide in its place the whole time, while its cover and words come in inside it', async () => {
        await drawSlide();
        const start = await freezeFadeAt(0);
        expect(start.animations).toEqual(['bp-fade-in', 'bp-enter', 'bp-enter']);
        expect(start.slides).toBe(1);
        expect(start.opacity).toBe(0);
        const middle = await freezeFadeAt(MIDDLE_OF_THE_FADE_MS);
        expect(middle.opacity).toBeGreaterThan(0);
        expect(middle.opacity).toBeLessThan(1);
        const end = await freezeFadeAt(FADE_MS);
        expect(end.opacity).toBe(1);
        [start, middle, end].forEach((snapshot) => {
            expect(snapshot.transform).toBe('none');
            expect(snapshot.left).toBeCloseTo(snapshot.stageLeft, 0);
            expect(snapshot.width).toBeCloseTo(snapshot.stageWidth, 0);
        });
    });

    test('shows no horizontal scroll during the fade, in any box around the carousel', async () => {
        await drawSlide();
        expect((await freezeFadeAt(0)).overflowing).toEqual([]);
        expect((await freezeFadeAt(MIDDLE_OF_THE_FADE_MS)).overflowing).toEqual([]);
        expect((await freezeFadeAt(FADE_MS)).overflowing).toEqual([]);
    });
});

test.describe('the stage of the carousel', () => {
    test('cuts only what goes out to the sides, so the glow and the shadow of the slide above and below it stay', async () => {
        await page.evaluate(() => {
            document.documentElement.dataset.theme = 'cyberpunk';
        });
        await drawSlide();
        const fade = await freezeFadeAt(0);
        expect(fade.stageOverflowX).toBe('clip');
        expect(fade.stageOverflowY).toBe('visible');
        expect(fade.boxShadow).not.toBe('none');
    });

    test('is no box that scrolls: it does not become a scroll container', async () => {
        await drawSlide();
        const scrollable = await page.evaluate(() => {
            const stage = document.querySelector<HTMLElement>('[data-e2e="spotlight"] .spotlight__stage');
            if (!stage) {
                throw new Error('the carousel was not drawn');
            }
            stage.scrollLeft = 20;
            return stage.scrollLeft;
        });
        expect(scrollable).toBe(0);
    });
});
