import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { keyframesOf, readStylesheet, styleOf } from '../../helpers/cssRules';

const sheet = readStylesheet('bp-fun.css');
const others = ['cyberpunk.css', 'console.css', 'bp-shell.css', 'bp-home.css', 'bp-library.css', 'bp-downloads.css'].map((file) => {
    return readStylesheet(file);
});
const consoleSheet = readStylesheet('console.css');
const MAIN_SOURCE = readFileSync(resolve(__dirname, '../../../src/renderer/main.tsx'), 'utf-8');
const BOXES = ['.panel', '.url-input', '.job', '.history__item', '.cover-card', '.app__main > *', '.settings > .panel', '.series-menu__panel', '.toast', '.home', '.hero', '.spotlight', '.section-card', '.download-hero', '.stats', '.error-banner'];

function keyframesNamed(name: string): boolean {
    return [sheet, ...others].some((candidate) => {
        return keyframesOf(candidate, name) !== undefined;
    });
}

function animationNames(value: string): string[] {
    return value
        .split(',')
        .map((part) => {
            return part.trim().split(' ')[0] ?? '';
        })
        .filter((name) => {
            return name !== 'none' && name !== '';
        });
}

describe('bp-fun.css: where it is loaded', () => {
    it('is the last style sheet, after the screens of the console interface', () => {
        const order = ['console.css', 'bp-shell.css', 'bp-home.css', 'bp-library.css', 'bp-downloads.css', 'bp-fun.css'].map((file) => {
            return MAIN_SOURCE.indexOf(`import './theme/${file}';`);
        });
        order.forEach((position) => {
            expect(position).toBeGreaterThan(-1);
        });
        expect([...order].sort((a, b) => { return a - b; })).toEqual(order);
    });
});

describe('bp-fun.css: the rules of the project', () => {
    it('writes no colour of its own (only black, white and the variables of the themes)', () => {
        expect(sheet.text).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
        [...sheet.text.matchAll(/rgba?\(([^)]*)\)/g)].forEach((match) => {
            const channels = (match[1] ?? '').split(',').slice(0, 3).map((channel) => { return channel.trim(); }).join(',');
            expect(['0,0,0', '255,255,255']).toContain(channels);
        });
    });

    it('keeps every animation on whatever the system says about motion: no rule for less motion (D-130)', () => {
        expect(sheet.text).not.toContain('prefers-reduced-motion');
        expect(sheet.rules.filter((rule) => { return rule.media?.includes('prefers-reduced-motion') === true; })).toEqual([]);
        expect(
            sheet.rules.filter((rule) => { return rule.media !== null; }).map((rule) => { return rule.media; })
        ).toEqual([]);
    });

    it('names only its own (bp-) keyframes, once each', () => {
        const names = sheet.atRules.filter((block) => { return block.prelude.startsWith('@keyframes'); }).map((block) => { return block.prelude.replace('@keyframes ', ''); });
        expect(names.sort()).toEqual(['bp-bubble', 'bp-center', 'bp-complete', 'bp-icon-drop', 'bp-icon-hop', 'bp-icon-page', 'bp-icon-pulse', 'bp-page-turn', 'bp-resumed', 'bp-skip', 'bp-wave-dance']);
        expect(new Set(names).size).toBe(names.length);
        names.forEach((name) => {
            expect(name).toMatch(/^bp-/);
        });
    });

    it('defines the keyframes that every animation uses', () => {
        const used = sheet.rules.flatMap((rule) => {
            return [rule.declarations.animation, rule.declarations['animation-name']].flatMap((value) => {
                return value === undefined ? [] : animationNames(value);
            });
        });
        expect(used.length).toBe(16);
        used.forEach((name) => {
            expect(keyframesNamed(name), name).toBe(true);
        });
    });

    it('plays every animation a set number of times: none of them runs forever', () => {
        sheet.rules.forEach((rule) => {
            expect(rule.declarations.animation ?? '', rule.selector).not.toContain('infinite');
            expect(rule.declarations['animation-iteration-count'], rule.selector).toBeUndefined();
        });
    });

    it('blurs nothing, filters nothing and masks nothing, in its rules or in its keyframes', () => {
        sheet.rules.forEach((rule) => {
            ['backdrop-filter', '-webkit-backdrop-filter', 'filter', 'mask', 'mask-image', '-webkit-mask', '-webkit-mask-image'].forEach((property) => {
                expect(rule.declarations[property], `${rule.selector} sets ${property}`).toBeUndefined();
            });
        });
        sheet.atRules.filter((block) => { return block.prelude.startsWith('@keyframes'); }).forEach((block) => {
            expect(block.body, block.prelude).not.toMatch(/filter|mask/);
        });
    });

    it.each(BOXES)('never leaves a transform on %s', (selector) => {
        sheet.rules
            .filter((rule) => {
                const rest = rule.selector.slice(selector.length);
                return rule.selector.startsWith(selector) && (rest === '' || (rest.startsWith(':') && !rest.startsWith('::') && !/\s/.test(rest)));
            })
            .forEach((rule) => {
                expect(rule.declarations.transform, rule.selector).toBeUndefined();
                expect(rule.declarations.translate, rule.selector).toBeUndefined();
                expect(rule.declarations.filter, rule.selector).toBeUndefined();
            });
    });

    it('does not change the size of a field or of a button', () => {
        sheet.rules
            .filter((rule) => { return /(^|[\s,>])\.(btn|input)(?![-_\w])/.test(rule.selector) && !rule.selector.includes('::'); })
            .forEach((rule) => {
                ['height', 'min-height', 'padding', 'padding-top', 'padding-bottom', 'padding-block', 'font-size', 'line-height', 'border-width'].forEach((property) => {
                    expect(rule.declarations[property], `${rule.selector} sets ${property}`).toBeUndefined();
                });
            });
        expect(sheet.text).not.toContain('--control-height');
    });
});

describe('bp-fun.css: tokens and the colour of the sections', () => {
    it('has three durations of motion', () => {
        expect(styleOf(sheet, ':root')).toMatchObject({ '--bp-dur-fast': '0.15s', '--bp-dur-base': '0.3s', '--bp-dur-slow': '0.6s' });
    });

    it('registers the three lights of the aurora as colours, with no blend between sections', () => {
        ['--bp-aurora-a', '--bp-aurora-b', '--bp-aurora-c'].forEach((name) => {
            const block = sheet.atRules.find((candidate) => { return candidate.prelude === `@property ${name}`; });
            expect(block?.body.replace(/\s+/g, ' ')).toContain("syntax: '<color>'");
        });
        expect(styleOf(sheet, ':root')).toEqual({ '--bp-dur-fast': '0.15s', '--bp-dur-base': '0.3s', '--bp-dur-slow': '0.6s' });
    });

    it('lights the aurora in the colours of each section', () => {
        expect(styleOf(sheet, ":root[data-section='downloads']")).toEqual({ '--bp-aurora-a': 'color-mix(in srgb, var(--cyan) 30%, transparent)', '--bp-aurora-b': 'color-mix(in srgb, var(--cyan) 14%, transparent)' });
        expect(styleOf(sheet, ":root[data-section='anime']")).toEqual({ '--bp-aurora-a': 'color-mix(in srgb, var(--magenta) 28%, transparent)', '--bp-aurora-b': 'color-mix(in srgb, var(--cyan) 14%, transparent)' });
        expect(styleOf(sheet, ":root[data-section='manga']")).toEqual({ '--bp-aurora-a': 'color-mix(in srgb, var(--yellow) 24%, transparent)', '--bp-aurora-c': 'color-mix(in srgb, var(--green) 20%, transparent)' });
    });
});

describe('bp-fun.css: the wave of the name', () => {
    it('stays still whether the app is idle, busy or in a rush', () => {
        ['idle', 'busy', 'rush'].forEach((level) => {
            expect(styleOf(sheet, `.brand__wave--${level} .brand__bar`), level).toEqual({});
        });
        expect(sheet.rules.filter((rule) => { return rule.selector.startsWith('.brand__wave') && rule.declarations['animation-delay'] !== undefined; })).toEqual([]);
    });

    it('dances three times, by a transform only, and paints each bar in a colour of the theme in the secret mode', () => {
        expect(styleOf(sheet, '.brand__wave--dance .brand__bar')).toEqual({ animation: 'bp-wave-dance 0.45s var(--bp-ease-spring) 3' });
        expect(keyframesOf(sheet, 'bp-wave-dance')?.body.replace(/\s+/g, ' ').trim()).toBe('0%, 100% { transform: scaleY(0.4) translateY(0); } 50% { transform: scaleY(1.1) translateY(-3px); }');
        expect(styleOf(sheet, '.brand__wave--rainbow .brand__bar')).toEqual({});
        expect([1, 2, 3, 4, 5].map((index) => {
            return styleOf(sheet, `.brand__wave--rainbow .brand__bar:nth-child(${index})`);
        })).toEqual([{ background: 'var(--red)' }, { background: 'var(--yellow)' }, { background: 'var(--green)' }, { background: 'var(--cyan)' }, { background: 'var(--magenta)' }]);
        expect(keyframesOf(sheet, 'bp-hue')).toBeUndefined();
    });

    it('is clickable', () => {
        expect(styleOf(sheet, '.brand')).toEqual({ cursor: 'pointer' });
    });
});

describe('bp-fun.css: the bars and the notices', () => {
    it('puts no comet at the head of a bar: the bar is only positioned', () => {
        expect(styleOf(sheet, '.progress__bar')).toEqual({ position: 'relative' });
        expect(sheet.rules.filter((rule) => { return rule.selector.includes('progress__bar') && rule.selector.includes('::'); })).toEqual([]);
        expect(sheet.rules.filter((rule) => { return rule.selector.includes('reader__progress'); })).toEqual([]);
    });

    it('keeps the bar of a download that is done inside its track, with no flash, and its badge with no stamp', () => {
        expect(styleOf(sheet, '.job--done .progress')).toEqual({});
        expect(styleOf(sheet, '.badge--done')).toEqual({});
    });

    it('gives the notice no timer and the error no shake', () => {
        expect(styleOf(sheet, '.toast--info::before')).toEqual({});
        expect(styleOf(sheet, '.error-banner')).toEqual({});
    });
});

describe('bp-fun.css: the pictures', () => {
    it('marks a cover that is looked for with a still band of light', () => {
        expect(styleOf(sheet, '.cover--none:empty')).toEqual({
            'background-image': 'linear-gradient(100deg, transparent 30%, color-mix(in srgb, var(--cyan) 18%, transparent) 50%, transparent 70%)',
            'background-size': '250% 100%'
        });
    });

    it('shows a cover sharp as soon as it is there, with no blur and no focus effect', () => {
        expect(styleOf(sheet, '.cover--loading')).toEqual({});
        expect(styleOf(sheet, 'img.cover:not(.cover--loading)')).toEqual({});
    });

    it.each([
        ['home', 'bp-icon-hop 0.5s var(--bp-ease-out)'],
        ['downloads', 'bp-icon-drop 0.5s var(--bp-ease-out)'],
        ['anime', 'bp-icon-pulse 0.5s var(--bp-ease-out)'],
        ['manga', 'bp-icon-page 0.5s var(--bp-ease-out)']
    ])('gives the picture of %s its own short trick, played once when pointed at and when chosen', (section, animation) => {
        expect(styleOf(sheet, `.sidenav .tab:hover .section-icon--${section}`)).toEqual({ animation });
        expect(styleOf(sheet, `.sidenav .tab--active .section-icon--${section}`)).toEqual({ animation });
    });

    it('moves the pictures of the menu with transforms and opacity only', () => {
        ['bp-icon-hop', 'bp-icon-drop', 'bp-icon-pulse', 'bp-icon-page'].forEach((name) => {
            const body = keyframesOf(sheet, name)?.body.replace(/\s+/g, ' ') ?? '';
            const properties = [...body.matchAll(/([a-z-]+):/g)].map((match) => { return match[1]; });
            expect(properties.length, name).toBeGreaterThan(0);
            properties.forEach((property) => {
                expect(['transform', 'opacity'], `${name} ${String(property)}`).toContain(property);
            });
        });
    });
});

describe('bp-fun.css: the presses', () => {
    it('sends no ripple from a press', () => {
        expect(sheet.atRules.filter((candidate) => { return candidate.prelude.startsWith('@property --bp-ripple'); })).toEqual([]);
        expect(styleOf(sheet, '.is-rippling')).toEqual({});
    });

    it('does not fill what takes something away while it is held', () => {
        expect(styleOf(sheet, "[data-hold='confirm']:active:not(:disabled)")).toEqual({});
    });
});

describe('bp-fun.css: the tiles, the carousel and the tabs', () => {
    it('neither leans a tile toward the pointer nor lights it where the pointer is', () => {
        expect(styleOf(sheet, '.cover-grid > .cover-card:hover > .cover')).toEqual({});
        expect(styleOf(sheet, '.cover-grid > .cover-card::after')).toEqual({});
        expect(styleOf(sheet, '.cover-grid > .cover-card:hover::after')).toEqual({});
        expect(sheet.text).not.toMatch(/--tilt-|--glare-/);
    });

    it('does not move the cover of a slide with the pointer', () => {
        expect(styleOf(sheet, '.spotlight__stage')).toEqual({});
        expect(styleOf(sheet, '.spotlight__slide .hero__art')).toEqual({});
        expect(sheet.text).not.toMatch(/--px|--py/);
    });

    it('does not fill the current dot over the five seconds of the slide', () => {
        expect(styleOf(sheet, '.spotlight__dot--current')).toEqual({});
        expect(styleOf(sheet, '.spotlight__dot--current::after')).toEqual({});
    });

    it('draws a still pill behind the active tab, in the tab, and no pulse on the item of the menu', () => {
        expect(styleOf(sheet, '.tab')).toEqual({ isolation: 'isolate' });
        expect(styleOf(sheet, '.tab__pill')).toEqual({
            position: 'absolute',
            inset: '0',
            'z-index': '-1',
            'border-radius': 'inherit',
            background: 'color-mix(in srgb, var(--cyan) 13%, transparent)',
            'box-shadow': 'inset 0 0 0 1px color-mix(in srgb, var(--cyan) 38%, transparent)'
        });
        expect(styleOf(sheet, '.tab--pulse')).toEqual({});
    });
});

describe('bp-fun.css: the halo, the clock, the week and the empty screens', () => {
    it('has no halo that follows the focus', () => {
        expect(styleOf(sheet, '.app > .focus-halo')).toEqual({});
        expect(styleOf(sheet, '.focus-halo')).toEqual({});
    });

    it('keeps the characters of the clock and their spaces still', () => {
        expect(styleOf(sheet, '.flip__char')).toEqual({ display: 'inline-block', 'white-space': 'pre' });
    });

    it('draws the numbers of the week with digits of one width, and has no achievements', () => {
        expect(styleOf(sheet, '.stats__number')).toMatchObject({ display: 'flex', 'flex-direction': 'column-reverse' });
        expect(styleOf(sheet, '.stats__number dd')).toMatchObject({ 'font-variant-numeric': 'tabular-nums' });
        expect(sheet.text).not.toContain('stats__badge');
        expect(keyframesOf(sheet, 'bp-badge-pop')).toBeUndefined();
    });
});

describe('bp-fun.css: the player and the settings', () => {
    it('flashes a seek over the video, on the side it went to', () => {
        expect(styleOf(sheet, '.player__skip')).toMatchObject({ position: 'absolute', 'pointer-events': 'none', animation: 'bp-skip 0.65s var(--bp-ease-out) forwards' });
        expect(styleOf(sheet, '.player__skip--forward')).toEqual({ right: '14%' });
        expect(styleOf(sheet, '.player__skip--backward')).toEqual({ left: '14%' });
    });

    it('swaps the icons of the buttons at once and gives the sliders a springy thumb', () => {
        expect(styleOf(sheet, '.player__button .player__icon')).toEqual({});
        expect(styleOf(sheet, '.player__range::-webkit-slider-thumb')).toEqual({ transition: 'transform 0.2s var(--bp-ease-spring)' });
        expect(styleOf(sheet, '.player__range:active::-webkit-slider-thumb')).toEqual({ transform: 'scale(1.4)' });
    });

    it('draws the ring of the next episode in the corner of its panel, emptying as the time passes', () => {
        expect(styleOf(sheet, '.player__auto-next-ring')).toMatchObject({ position: 'absolute', width: '34px', height: '34px', transform: 'rotate(-90deg)' });
        expect(styleOf(sheet, '.player__auto-next-ring-fill')).toMatchObject({ stroke: 'var(--magenta)', transition: 'stroke-dashoffset 0.1s linear' });
        expect(styleOf(sheet, '.player__auto-next-title')).toEqual({ 'padding-right': '44px' });
    });

    it('styles the slider of the volume of the sounds', () => {
        expect(styleOf(sheet, '.settings__volume')).toEqual({ width: '100%', 'max-width': '320px', 'accent-color': 'var(--magenta)' });
    });

    it('changes the theme at once, with no circle over the screen', () => {
        expect(sheet.rules.filter((rule) => { return rule.selector.includes('view-transition') || rule.selector.includes('.vt-'); })).toEqual([]);
        expect(keyframesOf(sheet, 'bp-reveal')).toBeUndefined();
    });
});

describe('bp-fun.css: the player', () => {
    it('opens at once on a dark screen that blurs nothing behind it', () => {
        expect(styleOf(sheet, '.player')).toEqual({ background: 'rgba(0, 0, 0, 0.9)' });
        expect(styleOf(sheet, '.player__box')).toEqual({});
        expect(keyframesOf(consoleSheet, 'bp-rise')).toBeUndefined();
    });

    it('slides the bar down and out when it hides, with the fade it already had', () => {
        expect(styleOf(sheet, '.player__controls')).toEqual({ transition: 'opacity 0.25s ease, transform 0.3s var(--bp-ease-out)' });
        expect(styleOf(sheet, ".player__controls[data-hidden='true']")).toEqual({ transform: 'translateY(16px)' });
    });

    it('lifts the subtitle over the controls only in fullscreen, while they show and no line is at the top, by a transform only', () => {
        const cyberpunk = readStylesheet('cyberpunk.css');
        expect(styleOf(cyberpunk, '.player__video::-webkit-media-text-track-container')).toEqual({ transition: 'transform 0.25s ease' });
        expect(styleOf(cyberpunk, ".player__stage:fullscreen:has(.player__controls[data-hidden='false'][data-high-subtitle='false']) .player__video::-webkit-media-text-track-container")).toEqual({
            transform: 'translateY(calc(-1 * var(--player-controls-height)))'
        });
    });

    it('pops a round mark in the middle of the video, over it and out of the way of the mouse', () => {
        expect(styleOf(sheet, '.player__center')).toMatchObject({ position: 'absolute', top: '50%', left: '50%', 'border-radius': '50%', 'pointer-events': 'none', animation: 'bp-center 0.6s var(--bp-ease-out) forwards' });
    });

    it('shows the volume in a bubble over the slider, which goes away by itself', () => {
        expect(styleOf(sheet, '.player__volume-wrap')).toEqual({ position: 'relative', display: 'inline-flex', 'align-items': 'center' });
        expect(styleOf(sheet, '.player__volume-bubble')).toMatchObject({ position: 'absolute', 'pointer-events': 'none', 'font-variant-numeric': 'tabular-nums', animation: 'bp-bubble 1s var(--bp-ease-out) forwards' });
        expect(styleOf(sheet, '.player__icon--volume-low')).toEqual({ 'font-size': '1em' });
    });

    it('draws what is loaded as a lighter stretch under the part watched, which the mouse goes through', () => {
        expect(styleOf(sheet, '.player__timeline .progress')).toEqual({ position: 'relative' });
        expect(styleOf(sheet, '.player__buffered')).toEqual({
            position: 'absolute',
            top: '0',
            bottom: '0',
            left: '0',
            background: 'color-mix(in srgb, var(--text) 22%, transparent)',
            'pointer-events': 'none',
            transition: 'width 0.3s ease'
        });
    });

    it('opens the settings at once, every line with it', () => {
        ['.player__settings', '.player__settings > *', '.player__settings > :nth-child(2)', '.player__settings > :nth-child(3)', '.player__settings > :nth-child(n + 4)'].forEach((selector) => {
            expect(styleOf(sheet, selector), selector).toEqual({});
        });
    });

    it('says where the episode picked up for four seconds and then is gone', () => {
        expect(styleOf(sheet, '.player__resumed')).toMatchObject({ position: 'absolute', 'pointer-events': 'none', animation: 'bp-resumed 4s var(--bp-ease-out) forwards' });
    });

    it('shows the subtitle timing offset badge briefly over the video, out of the way of the mouse', () => {
        expect(styleOf(sheet, '.player__subtitle-offset')).toMatchObject({
            position: 'absolute',
            top: '12px',
            right: '12px',
            'white-space': 'nowrap',
            'pointer-events': 'none',
            'font-variant-numeric': 'tabular-nums',
            animation: 'bp-resumed 1.2s var(--bp-ease-out) forwards'
        });
    });

    it('shows the panel of the next episode at once on the colour of the panels, with the cover beside the name', () => {
        expect(styleOf(sheet, '.player__auto-next')).toEqual({ background: 'var(--panel)' });
        expect(styleOf(sheet, '.player__auto-next--cover')).toEqual({ 'min-height': '96px', 'padding-left': '84px' });
        expect(styleOf(sheet, '.player__auto-next-cover')).toMatchObject({ position: 'absolute', width: '56px', height: '80px', overflow: 'hidden' });
        expect(styleOf(sheet, '.player__auto-next-cover .cover')).toMatchObject({ width: '100%', height: '100%', 'object-fit': 'cover' });
    });
});

describe('bp-fun.css: the reader', () => {
    it('brings a page turned one at a time in from the side the reading goes to', () => {
        expect(styleOf(sheet, '.reader__stage[data-turn] .reader__img:not(.reader__img--pending)')).toEqual({ '--turn-from': '24px', animation: 'bp-page-turn 0.22s var(--bp-ease-out) backwards' });
        ['.reader__stage[data-turn=\'forward\'][data-direction=\'rtl\'] .reader__img:not(.reader__img--pending)', '.reader__stage[data-turn=\'back\'][data-direction=\'ltr\'] .reader__img:not(.reader__img--pending)'].forEach((selector) => {
            expect(styleOf(sheet, selector), selector).toEqual({ '--turn-from': '-24px' });
        });
        expect(keyframesOf(sheet, 'bp-page-turn')?.body.replace(/\s+/g, ' ')).toContain('from { opacity: 0; transform: translateX(var(--turn-from)); }');
        expect(keyframesOf(sheet, 'bp-page-turn')?.body.replace(/\s+/g, ' ')).toContain('to { opacity: 1; transform: none; }');
    });

    it('shows the first page and the pages of the scroll at once, with no fade', () => {
        expect(styleOf(sheet, '.reader__stage:not([data-turn]) .reader__img:not(.reader__img--pending)')).toEqual({});
        expect(styleOf(sheet, '.reader__scroll .reader__img:not(.reader__img--pending)')).toEqual({});
        expect(keyframesOf(sheet, 'bp-reader-fade')).toBeUndefined();
    });

    it('marks the block of a page that is loading with a still band of light, and makes the page that was brought to glow once', () => {
        expect(styleOf(sheet, '.reader__loading-page')).toEqual({
            'background-image': 'linear-gradient(100deg, transparent 30%, color-mix(in srgb, var(--cyan) 14%, transparent) 50%, transparent 70%)',
            'background-size': '250% 100%'
        });
        expect(styleOf(sheet, '.reader__scroll .reader__img.reader__img--restored:not(.reader__img--pending)')).toEqual({});
    });

    it('changes the number of the page at once and changes the background softly', () => {
        expect(styleOf(sheet, '.reader__page-text')).toEqual({ display: 'inline-block' });
        expect(styleOf(sheet, '.reader__stage')).toEqual({ transition: 'background 0.4s ease' });
        expect(styleOf(sheet, '.reader__scroll')).toEqual({ transition: 'background 0.4s ease' });
    });

    it('opens the settings at once, every field with it', () => {
        ['.reader__settings', '.reader__settings > .field:nth-child(2)', '.reader__settings > .field:nth-child(n + 5)'].forEach((selector) => {
            expect(styleOf(sheet, selector), selector).toEqual({});
        });
    });

    it('shows a still arrow in the zone between chapters, and a bar that does not shine when it is nearly full', () => {
        expect(styleOf(sheet, '.reader__zone-arrow')).toEqual({ color: 'var(--cyan)', 'font-size': '26px', 'line-height': '1' });
        expect(styleOf(sheet, '.reader__zone--start .reader__zone-arrow')).toEqual({});
        expect(styleOf(sheet, ".reader__zone-bar[data-full='true'] .progress__bar")).toEqual({});
        expect(keyframesOf(sheet, 'bp-zone-full')).toBeUndefined();
    });

    it('shows still chevrons on the button of the auto scroll, with the speed beside them', () => {
        expect(styleOf(sheet, '.reader__auto-flow > span:not(.reader__auto-speed)')).toEqual({ 'font-size': '10px' });
        expect(styleOf(sheet, '.reader__auto-flow > :nth-child(2)')).toEqual({});
        expect(styleOf(sheet, '.reader__auto-flow > :nth-child(3)')).toEqual({});
        expect(styleOf(sheet, '.reader__auto-speed')).toMatchObject({ 'font-variant-numeric': 'tabular-nums' });
    });

    it('shows the button back to the top at once, with a ring that fills as the chapter is read', () => {
        expect(styleOf(sheet, '.reader__top')).toEqual({});
        expect(styleOf(sheet, '.reader__top-ring')).toMatchObject({ position: 'absolute', transform: 'rotate(-90deg)', 'pointer-events': 'none' });
        expect(styleOf(sheet, '.reader__top-ring-fill')).toMatchObject({ stroke: 'var(--magenta)', transition: 'stroke-dashoffset 0.15s linear' });
    });

    it('stamps a chapter that was read to its end, over the page and out of the way of the mouse', () => {
        expect(styleOf(sheet, '.reader__complete')).toMatchObject({ position: 'fixed', top: '42%', left: '50%', 'pointer-events': 'none', animation: 'bp-complete 2.2s var(--bp-ease-out) forwards' });
    });

    it('slides the top bar up and out when it hides in fullscreen, with the fade it already had', () => {
        expect(styleOf(sheet, '.reader__bar')).toEqual({ transition: 'opacity 0.25s ease, transform 0.3s var(--bp-ease-out)' });
        expect(styleOf(sheet, ".reader__bar[data-hidden='true']")).toEqual({ transform: 'translateY(-16px)' });
    });
});

describe('bp-fun.css: the pointer', () => {
    it('makes the arrow the shape of the whole window, the windows that open over the app included', () => {
        expect(styleOf(sheet, 'body')).toEqual({ cursor: 'default' });
        expect(styleOf(sheet, '.app')).toEqual({});
    });

    it('gives the hand to what can be pressed', () => {
        expect(styleOf(sheet, "button, summary, select, [role='button'], [role='option'], [role='tab'], input[type='checkbox'], input[type='radio'], input[type='range'], input[type='color']")).toEqual({});
        ['button', 'summary', 'select', "[role='button']", "[role='option']", "[role='tab']", "input[type='checkbox']", "input[type='radio']", "input[type='range']", "input[type='color']"].forEach((selector) => {
            expect(styleOf(sheet, selector), selector).toEqual({ cursor: 'pointer' });
        });
    });

    it('gives the hand to the whole line of an on/off setting', () => {
        ["label:has(> input[type='checkbox'])", "label:has(> input[type='radio'])", 'label:has(input.switch)', '.toggle'].forEach((selector) => {
            expect(styleOf(sheet, selector), selector).toEqual({ cursor: 'pointer' });
        });
    });

    it('says a disabled control cannot be pressed, and keeps the busy shape for what is working', () => {
        ['button:disabled', 'select:disabled', 'input:disabled', '.btn:disabled', '.player__button:disabled', 'label:has(> input:disabled)', 'label:has(input.switch:disabled)'].forEach((selector) => {
            expect(styleOf(sheet, selector), selector).toEqual({ cursor: 'not-allowed' });
        });
        expect(styleOf(sheet, ".btn[aria-busy='true']")).toEqual({ cursor: 'progress' });
        expect(styleOf(sheet, "button[aria-busy='true']")).toEqual({ cursor: 'progress' });
    });

    it('keeps the text shape for the fields that take text and for the text that is meant to be copied', () => {
        expect(styleOf(sheet, 'textarea:not(:disabled)')).toEqual({ cursor: 'text' });
        expect(styleOf(sheet, '.error-details__text')).toEqual({ cursor: 'text' });
        expect(styleOf(sheet, '.error-details dd')).toEqual({ cursor: 'text' });
        const field = sheet.rules.find((rule) => {
            return rule.selector.startsWith("input:not([type='checkbox'])");
        });
        expect(field?.declarations).toEqual({ cursor: 'text' });
        ["[type='checkbox']", "[type='radio']", "[type='range']", "[type='color']", "[type='button']", "[type='submit']", ':disabled'].forEach((part) => {
            expect(field?.selector, part).toContain(`:not(${part.startsWith(':') ? part : `[${part.slice(1, -1)}]`})`);
        });
    });

    it('does not use the pointer of the system for the shapes it has no say in: it sets only the shapes and never an image', () => {
        expect(sheet.text).not.toMatch(/cursor:\s*url\(/);
    });
});

describe('bp-fun.css: the wave of the name', () => {
    it('is forty pixels tall, with bars of six', () => {
        expect(styleOf(sheet, '.brand__wave')).toEqual({ height: '40px', gap: '4px' });
        expect(styleOf(sheet, '.brand__bar')).toEqual({ width: '6px' });
    });
});

describe('bp-fun.css: the pictures of the menu stay in their boxes', () => {
    it('never grow the picture of a section by more than a tenth, and never with a spring that overshoots', () => {
        ['bp-icon-hop', 'bp-icon-drop', 'bp-icon-pulse', 'bp-icon-page'].forEach((name) => {
            const body = keyframesOf(sheet, name)?.body ?? '';
            [...body.matchAll(/scale\(([0-9.]+)\)/g)].forEach((match) => {
                expect(Number(match[1]), name).toBeLessThanOrEqual(1.1);
            });
        });
        ['home', 'downloads', 'anime', 'manga'].forEach((section) => {
            expect(styleOf(sheet, `.sidenav .tab:hover .section-icon--${section}`).animation, section).toContain('var(--bp-ease-');
        });
        expect(styleOf(sheet, '.sidenav .tab:hover .section-icon--anime').animation).not.toContain('spring');
    });
});

describe('bp-fun.css: what was in the way of something else', () => {
    it('cuts the part watched of the timeline only at the start of the bar, so its glow does not spill out on the left and fades out softly on the other sides', () => {
        expect(styleOf(sheet, '.player__timeline .progress__bar')).toEqual({ 'clip-path': 'inset(-40px -40px -40px 0)' });
    });

    it('hides the notices while something is in fullscreen (the video or the reader)', () => {
        expect(styleOf(sheet, 'body:has(:fullscreen) .toasts')).toEqual({ display: 'none' });
    });

    it('never moves the notices away from the bottom right: no sheet places them anywhere else, over the player, the reader or anything', () => {
        const toastRules = [sheet, ...others].flatMap((candidate) => {
            return candidate.rules.filter((rule) => {
                return /\.toasts\b/.test(rule.selector);
            });
        });
        expect(toastRules.map((rule) => {
            return { selector: rule.selector, declarations: rule.declarations, media: rule.media };
        })).toEqual([
            { selector: 'body:has(:fullscreen) .toasts', declarations: { display: 'none' }, media: null },
            {
                selector: '.toasts',
                declarations: { position: 'fixed', right: '20px', bottom: '20px', 'max-width': '480px', display: 'flex', 'flex-direction': 'column-reverse', 'align-items': 'flex-end', gap: '8px', 'z-index': '250' },
                media: null
            },
            { selector: '.app > .toasts', declarations: { margin: '0' }, media: null }
        ]);
    });
});
