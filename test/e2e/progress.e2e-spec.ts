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
    pseudoAnimation: string;
    animatedProperties: string[];
}

const BARS = ['plain', 'live', 'verify', 'waiting', 'processing', 'saving', 'merging', 'cloudflare', 'done', 'error', 'paused', 'cancelled'] as const;
const SHIMMER_BARS = new Set<string>(['verify']);
const STRIPE_BARS = new Set<string>(['plain', 'live', 'waiting', 'processing', 'saving', 'merging', 'cloudflare']);
const IGNORED_KEYFRAME_KEYS = ['offset', 'computedOffset', 'easing', 'composite'];

interface TimelineProbe {
    filter: string;
    sliderShadow: string;
    clip: string;
    animation: string;
    layersOver: string[];
    pseudoAnimation: string;
    animatedProperties: string[];
    buffered: { height: number; trackInside: number };
}

interface Probes {
    neon: boolean;
    bars: Record<(typeof BARS)[number], BarProbe>;
    reader: { animation: string; layersOver: string[] };
    timeline: TimelineProbe;
    timelinePaused: { animation: string; layersOver: string[]; pseudoAnimation: string; animatedProperties: string[] };
    timelineHidden: { animation: string; layersOver: string[]; pseudoAnimation: string; animatedProperties: string[] };
    volume: { layers: number; glow: boolean };
    loops: number;
}

async function probeBars(target: Page): Promise<Probes> {
    return target.evaluate(async (ignoredKeys) => {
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
            error: '<div class="job job--error"><div class="progress"><div class="progress__bar" style="width: 60%"></div></div></div>',
            paused: '<div class="job job--paused"><div class="progress"><div class="progress__bar" style="width: 50%"></div></div></div>',
            cancelled: '<div class="job job--cancelled"><div class="progress"><div class="progress__bar" style="width: 50%"></div></div></div>'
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
        const animatedPropertiesFor = (element: Element): string[] => {
            const properties = document.getAnimations().flatMap((animation) => {
                const effect = animation.effect;
                if (!(animation instanceof CSSAnimation) || !(effect instanceof KeyframeEffect) || effect.target !== element) {
                    return [];
                }
                return effect.getKeyframes().flatMap((keyframe) => {
                    return Object.keys(keyframe).filter((key) => {
                        return !ignoredKeys.includes(key);
                    });
                });
            });
            return [...new Set(properties)].sort();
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
            const layersOver = [[bar, '::before'], [bar, '::after'], [track, '::before'], [track, '::after']]
                .filter(([element, pseudo]) => {
                    return drawn(element as Element, pseudo as string);
                })
                .map(([, pseudo]) => {
                    return pseudo as string;
                });
            const pseudo = layersOver[0];
            const pseudoAnimation = pseudo === undefined ? 'none' : getComputedStyle(bar, pseudo).animationName;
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
                layersOver,
                pseudoAnimation,
                animatedProperties: animatedPropertiesFor(bar)
            }];
        }));
        const readerBox = document.createElement('div');
        readerBox.innerHTML = '<div class="progress reader__progress"><div class="progress__bar" style="width: 60%"></div></div>';
        host.append(readerBox);
        const readerBar = readerBox.querySelector('.progress__bar')!;
        const reader = {
            animation: getComputedStyle(readerBar).animationName,
            layersOver: ['::before', '::after'].filter((pseudo) => {
                return drawn(readerBar, pseudo);
            })
        };
        const mountTimeline = (playing: boolean, hidden: boolean): HTMLElement => {
            const controls = document.createElement('div');
            controls.className = 'player__controls';
            controls.dataset.playing = String(playing);
            controls.dataset.hidden = String(hidden);
            controls.innerHTML = '<div class="player__timeline"><div class="progress"><div class="player__buffered" style="width: 70%"></div><div class="progress__bar" style="width: 40%"></div></div><input type="range" class="player__range player__seek"></div>';
            host.append(controls);
            return controls;
        };
        const timelineControls = mountTimeline(true, false);
        const timelineBar = timelineControls.querySelector('.progress__bar')!;
        const timelineStyle = getComputedStyle(timelineBar);
        const buffered = timelineControls.querySelector('.player__buffered')!;
        const timelineLayers = ['::before', '::after'].filter((pseudo) => {
            return drawn(timelineBar, pseudo);
        });
        const timeline = {
            filter: timelineStyle.filter,
            sliderShadow: getComputedStyle(timelineControls.querySelector('.player__seek')!).boxShadow,
            clip: timelineStyle.clipPath,
            animation: timelineStyle.animationName,
            layersOver: timelineLayers,
            pseudoAnimation: timelineLayers[0] === undefined ? 'none' : getComputedStyle(timelineBar, timelineLayers[0]).animationName,
            animatedProperties: animatedPropertiesFor(timelineBar),
            buffered: { height: buffered.getBoundingClientRect().height, trackInside: timelineControls.querySelector('.progress')!.clientHeight }
        };
        const probeStillTimeline = (playing: boolean, hidden: boolean) => {
            const controls = mountTimeline(playing, hidden);
            const bar = controls.querySelector('.progress__bar')!;
            const layersOver = ['::before', '::after'].filter((pseudo) => {
                return drawn(bar, pseudo);
            });
            return {
                animation: getComputedStyle(bar).animationName,
                layersOver,
                pseudoAnimation: layersOver[0] === undefined ? 'none' : getComputedStyle(bar, layersOver[0]).animationName,
                playState: layersOver[0] === undefined ? 'none' : getComputedStyle(bar, layersOver[0]).animationPlayState,
                animatedProperties: animatedPropertiesFor(bar)
            };
        };
        const timelinePaused = probeStillTimeline(false, false);
        const timelineHidden = probeStillTimeline(true, true);
        const input = document.createElement('input');
        input.type = 'range';
        input.className = 'player__range player__volume';
        host.append(input);
        const volumeShadow = getComputedStyle(input).boxShadow;
        const volume = { layers: layersOf(volumeShadow), glow: volumeShadow.includes(colourOf('--cyan', 100)) };
        const loops = document.getAnimations().filter((animation) => {
            return animation.effect?.getTiming().iterations === Infinity && animation.playState === 'running';
        }).length;
        host.remove();
        return { neon: document.documentElement.dataset.themeStyle === 'neon', bars, reader, timeline, timelinePaused, timelineHidden, volume, loops } as unknown as Probes;
    }, IGNORED_KEYFRAME_KEYS);
}

for (const theme of THEMES) {
    test.describe(`progress bars (${theme} theme)`, () => {
        test.beforeEach(async () => {
            await launch(theme);
        });

        test('every active bar animates only on the GPU compositor inside its track, while done, error, paused and cancelled bars stay still', async () => {
            const probes = await probeBars(page);
            BARS.forEach((kind) => {
                const bar = probes.bars[kind];
                const expectedLayers = SHIMMER_BARS.has(kind) ? ['::after'] : STRIPE_BARS.has(kind) || kind === 'paused' || kind === 'cancelled' ? ['::before'] : [];
                const expectedPseudoAnimation = SHIMMER_BARS.has(kind) ? 'progress-shimmer' : STRIPE_BARS.has(kind) ? 'progress-stripes' : 'none';
                const expectedProperties = SHIMMER_BARS.has(kind) ? ['opacity', 'transform'] : STRIPE_BARS.has(kind) ? ['transform'] : [];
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
                    layersOver: expectedLayers,
                    pseudoAnimation: expectedPseudoAnimation,
                    animatedProperties: expectedProperties
                });
                if (probes.neon) {
                    expect(bar.glow, `${kind} glow`).toBe(true);
                    expect(bar.boxShadow, `${kind} box shadow`).toMatch(/ 0px 0px 8px 0px$/);
                } else {
                    expect(bar.boxShadow, `${kind} box shadow`).toBe('none');
                }
            });
            expect(probes.loops).toBe(SHIMMER_BARS.size + STRIPE_BARS.size + 2);
        });

        test('the reader bar and playing player timeline slide, paused and hidden timelines pause, and the volume keeps its still glow', async () => {
            const probes = await probeBars(page);
            expect(probes.reader).toEqual({ animation: 'none', layersOver: ['::before'] });
            expect(probes.timeline).toEqual({
                filter: 'none',
                sliderShadow: 'none',
                clip: 'inset(-40px -40px -40px 0px)',
                animation: 'none',
                layersOver: ['::before'],
                pseudoAnimation: 'progress-stripes',
                animatedProperties: ['transform'],
                buffered: { height: 12, trackInside: 12 }
            });
            expect(probes.timelinePaused).toEqual({ animation: 'none', layersOver: ['::before'], pseudoAnimation: 'progress-stripes', playState: 'paused', animatedProperties: ['transform'] });
            expect(probes.timelineHidden).toEqual({ animation: 'none', layersOver: ['::before'], pseudoAnimation: 'progress-stripes', playState: 'paused', animatedProperties: ['transform'] });
            expect(probes.volume).toEqual({ layers: 3, glow: true });
        });

        test('every bar stops animating when the system asks for less motion', async () => {
            await page.emulateMedia({ reducedMotion: 'reduce' });
            const probes = await probeBars(page);
            expect(probes.loops).toBe(0);
            expect([probes.timeline.layersOver, probes.timeline.pseudoAnimation]).toEqual([['::before'], 'none']);
            BARS.forEach((kind) => {
                const expectedLayers = STRIPE_BARS.has(kind) || kind === 'paused' || kind === 'cancelled' ? ['::before'] : [];
                expect([probes.bars[kind].animation, probes.bars[kind].moves, probes.bars[kind].pseudoAnimation, probes.bars[kind].layersOver], kind).toEqual(['none', false, 'none', expectedLayers]);
            });
        });
    });
}
