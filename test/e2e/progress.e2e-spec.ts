import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import './display';
import { leaveHome } from './startScreen';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { installedProgramsEnv } from './programs';
import { THEMES } from '../../src/shared/constants';
import { themeChoiceOf } from '../../src/shared/themeChoice';
import type { ThemeName } from '../../src/shared/types';

const ROOT = resolve(__dirname, '../..');
const ELECTRON_PATH = createRequire(__filename)('electron') as unknown as string;

let workDir: string;
let app: ElectronApplication;
let page: Page;

async function launch(theme: ThemeName): Promise<void> {
    workDir = mkdtempSync(join(tmpdir(), 'pullwave-progress-e2e-'));
    const userData = join(workDir, 'user-data');
    mkdirSync(userData, { recursive: true });
    writeFileSync(join(userData, 'settings.json'), JSON.stringify({ language: 'en', ...themeChoiceOf(theme), checkUpdatesOnStart: false }));
    app = await electron.launch({ executablePath: ELECTRON_PATH, args: [ROOT, '--no-sandbox', `--user-data-dir=${userData}`], env: { ...process.env, ...installedProgramsEnv(workDir) } as Record<string, string> });
    page = await app.firstWindow();
    await page.setViewportSize({ width: 1100, height: 780 });
    await page.waitForSelector('.logo');
    await expect(page.getByText('// BOOTING SYSTEMS…')).toBeHidden({ timeout: 60000 });
    await leaveHome(page);
}

test.afterEach(async () => {
    await app.close();
    rmSync(workDir, { recursive: true, force: true });
});

interface BarProbe {
    animation: string;
    moves: boolean;
    filter: string;
    boxShadow: string;
    glow: boolean;
    overflow: string;
    trackHeight: string;
    trackAnimation: string;
    masks: number;
    layersOver: string[];
}

const BARS = ['plain', 'live', 'verify', 'waiting', 'processing', 'saving', 'merging', 'cloudflare', 'done', 'error'] as const;

interface Probes {
    neon: boolean;
    bars: Record<(typeof BARS)[number], BarProbe>;
    timeline: { filter: string; sliderShadow: string; clip: string; animation: string; buffered: { height: number; trackInside: number } };
    volume: { layers: number; glow: boolean };
    loops: number;
}

async function probeBars(target: Page): Promise<Probes> {
    return target.evaluate(async () => {
        const HTML: Record<string, string> = {
            plain: '<div class="progress"><div class="progress__bar" style="width: 40%"></div></div>',
            live: '<div class="progress progress--live"><div class="progress__bar"></div></div>',
            verify: '<div class="progress progress--verify"><div class="progress__bar" style="width: 40%"></div></div>',
            waiting: '<div class="progress progress--waiting"><div class="progress__bar"></div></div>',
            processing: '<div class="progress progress--processing"><div class="progress__bar"></div></div>',
            saving: '<div class="progress progress--saving"><div class="progress__bar"></div></div>',
            merging: '<div class="progress progress--merging"><div class="progress__bar"></div></div>',
            cloudflare: '<div class="progress progress--cloudflare"><div class="progress__bar"></div></div>',
            done: '<div class="job job--done"><div class="progress"><div class="progress__bar" style="width: 100%"></div></div></div>',
            error: '<div class="job job--error"><div class="progress"><div class="progress__bar" style="width: 60%"></div></div></div>'
        };
        const GLOW: Record<string, string> = { live: '--red', error: '--red', done: '--green', merging: '--green', verify: '--yellow', waiting: '--magenta', processing: '--magenta' };
        const colourOf = (variable: string, share = 55): string => {
            const swatch = document.createElement('span');
            swatch.style.color = share === 100 ? `var(${variable})` : `color-mix(in srgb, var(${variable}) ${String(share)}%, transparent)`;
            document.body.append(swatch);
            const colour = getComputedStyle(swatch).color;
            swatch.remove();
            return colour;
        };
        const layersOf = (shadow: string): number => {
            let depth = 0;
            let layers = shadow === 'none' || shadow === '' ? 0 : 1;
            for (const character of shadow) {
                depth += character === '(' ? 1 : character === ')' ? -1 : 0;
                if (character === ',' && depth === 0) {
                    layers += 1;
                }
            }
            return layers;
        };
        const drawn = (element: Element, pseudo: string): boolean => {
            const content = getComputedStyle(element, pseudo).content;
            return content !== 'none' && content !== 'normal';
        };
        const host = document.createElement('div');
        host.style.cssText = 'position: fixed; left: 20px; top: 20px; width: 400px; z-index: 9999; display: flex; flex-direction: column; gap: 20px';
        document.body.append(host);
        const mounted: Record<string, { track: Element; bar: Element }> = {};
        Object.entries(HTML).forEach(([kind, html]) => {
            const wrapper = document.createElement('div');
            wrapper.innerHTML = html;
            host.append(wrapper);
            mounted[kind] = { track: wrapper.querySelector('.progress')!, bar: wrapper.querySelector('.progress__bar')! };
        });
        const pictureOf = (bar: Element): string => {
            const style = getComputedStyle(bar);
            return `${style.backgroundPosition}|${style.width}|${style.transform}`;
        };
        const before = Object.fromEntries(Object.entries(mounted).map(([kind, { bar }]) => { return [kind, pictureOf(bar)]; }));
        await new Promise((resolve) => {
            setTimeout(resolve, 450);
        });
        const bars = Object.fromEntries(Object.entries(mounted).map(([kind, { track, bar }]) => {
            const style = getComputedStyle(bar);
            return [kind, {
                animation: style.animationName,
                moves: pictureOf(bar) !== before[kind],
                filter: style.filter,
                boxShadow: style.boxShadow,
                glow: style.boxShadow.includes(colourOf(GLOW[kind] ?? '--cyan')),
                overflow: getComputedStyle(track).overflow,
                trackHeight: getComputedStyle(track).height,
                trackAnimation: getComputedStyle(track).animationName,
                masks: layersOf(style.maskImage),
                layersOver: [[bar, '::before'], [bar, '::after'], [track, '::before'], [track, '::after']].filter(([element, pseudo]) => {
                    return drawn(element as Element, pseudo as string);
                }).map(([, pseudo]) => { return pseudo as string; })
            }];
        }));
        const timelineBox = document.createElement('div');
        timelineBox.className = 'player__timeline';
        timelineBox.innerHTML = '<div class="progress"><div class="player__buffered" style="width: 70%"></div><div class="progress__bar" style="width: 40%"></div></div><input type="range" class="player__range player__seek">';
        host.append(timelineBox);
        const timelineStyle = getComputedStyle(timelineBox.querySelector('.progress__bar')!);
        const buffered = timelineBox.querySelector('.player__buffered')!;
        const timeline = {
            filter: timelineStyle.filter,
            sliderShadow: getComputedStyle(timelineBox.querySelector('.player__seek')!).boxShadow,
            clip: timelineStyle.clipPath,
            animation: timelineStyle.animationName,
            buffered: { height: buffered.getBoundingClientRect().height, trackInside: timelineBox.querySelector('.progress')!.clientHeight }
        };
        const input = document.createElement('input');
        input.type = 'range';
        input.className = 'player__range player__volume';
        host.append(input);
        const volumeShadow = getComputedStyle(input).boxShadow;
        const volume = { layers: layersOf(volumeShadow), glow: volumeShadow.includes(colourOf('--cyan', 100)) };
        const loops = document.getAnimations().filter((animation) => {
            return animation.effect?.getTiming().iterations === Infinity;
        }).length;
        host.remove();
        return { neon: document.documentElement.dataset.themeStyle === 'neon', bars, timeline, volume, loops } as unknown as Probes;
    });
}

for (const theme of THEMES) {
    test.describe(`progress bars (${theme} theme)`, () => {
        test.beforeEach(async () => {
            await launch(theme);
        });

        test('every bar stays still inside its track, filtered, masked and covered by nothing, and glows softly in the colour of its state only in a neon theme', async () => {
            const probes = await probeBars(page);
            BARS.forEach((kind) => {
                const bar = probes.bars[kind];
                expect({ ...bar, boxShadow: '', glow: false }, kind).toEqual({
                    animation: 'none',
                    moves: false,
                    filter: 'none',
                    boxShadow: '',
                    glow: false,
                    overflow: 'hidden',
                    trackHeight: '14px',
                    trackAnimation: 'none',
                    masks: 0,
                    layersOver: []
                });
                if (probes.neon) {
                    expect(bar.glow, `${kind} glow`).toBe(true);
                    expect(bar.boxShadow, `${kind} box shadow`).toMatch(/ 0px 0px 8px 0px$/);
                } else {
                    expect(bar.boxShadow, `${kind} box shadow`).toBe('none');
                }
            });
            expect(probes.loops).toBe(0);
        });

        test('the timeline of the player uses the still bar, and the volume keeps its still glow', async () => {
            const probes = await probeBars(page);
            expect(probes.timeline).toEqual({ filter: 'none', sliderShadow: 'none', clip: 'inset(-40px -40px -40px 0px)', animation: 'none', buffered: { height: 12, trackInside: 12 } });
            expect(probes.volume).toEqual({ layers: 3, glow: true });
        });

        test('the bars stay still when the system asks for less motion too (D-130)', async () => {
            await page.emulateMedia({ reducedMotion: 'reduce' });
            const probes = await probeBars(page);
            BARS.forEach((kind) => {
                expect([probes.bars[kind].animation, probes.bars[kind].moves], kind).toEqual(['none', false]);
            });
        });
    });
}
