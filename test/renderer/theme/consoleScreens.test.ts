import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { keyframesOf, mediaStyleOf, readStylesheet, styleOf, type Stylesheet } from '../../helpers/cssRules';

const SHEETS = ['bp-shell.css', 'bp-home.css', 'bp-library.css', 'bp-downloads.css'] as const;
const sheets: Record<(typeof SHEETS)[number], Stylesheet> = {
    'bp-shell.css': readStylesheet('bp-shell.css'),
    'bp-home.css': readStylesheet('bp-home.css'),
    'bp-library.css': readStylesheet('bp-library.css'),
    'bp-downloads.css': readStylesheet('bp-downloads.css')
};
const base = readStylesheet('console.css');
const shell = sheets['bp-shell.css'];
const home = sheets['bp-home.css'];
const library = sheets['bp-library.css'];
const downloads = sheets['bp-downloads.css'];
const MAIN_SOURCE = readFileSync(resolve(__dirname, '../../../src/renderer/main.tsx'), 'utf-8');
const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';
const DOCK = '(max-width: 760px)';

const BOXES = ['.app__main', '.home', '.hero', '.spotlight', '.spotlight__slide', '.section-cards', '.section-card', '.library-controls', '.series.detail', '.manga__head.detail-hero', '.download-hero', '.cover-grid > .cover-card', '.sidenav'];

function keyframesNamed(name: string): boolean {
    return [base, ...Object.values(sheets)].some((sheet) => {
        return keyframesOf(sheet, name) !== undefined;
    });
}

describe('the screens of the console interface: where they are loaded', () => {
    it('are loaded after console.css, in this order', () => {
        const order = ['console.css', ...SHEETS].map((file) => {
            return MAIN_SOURCE.indexOf(`import './theme/${file}';`);
        });
        order.forEach((position) => {
            expect(position).toBeGreaterThan(-1);
        });
        expect([...order].sort((a, b) => {
            return a - b;
        })).toEqual(order);
    });
});

describe.each(SHEETS)('%s', (file) => {
    const sheet = sheets[file];
    const animated = sheet.rules
        .filter((rule) => {
            const value = rule.declarations.animation;
            return rule.media === null && value !== undefined && value !== 'none';
        })
        .map((rule) => {
            return [rule.selector, rule.declarations.animation ?? ''] as const;
        });

    it('writes no colour of its own (only black, white and the variables of the themes)', () => {
        expect(sheet.text).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
        [...sheet.text.matchAll(/rgba?\(([^)]*)\)/g)].forEach((match) => {
            const channels = (match[1] ?? '').split(',').slice(0, 3).map((channel) => {
                return channel.trim();
            }).join(',');
            expect(['0,0,0', '255,255,255']).toContain(channels);
        });
    });

    it('does not change the size of a field or of a button', () => {
        sheet.rules
            .filter((rule) => {
                return /(^|[\s,>])\.(btn|input)(?![-_\w])/.test(rule.selector) && !rule.selector.includes('::');
            })
            .forEach((rule) => {
                ['height', 'min-height', 'padding-top', 'padding-bottom', 'padding-block', 'font-size', 'line-height', 'border-width'].forEach((property) => {
                    expect(rule.declarations[property], `${rule.selector} sets ${property}`).toBeUndefined();
                });
            });
        expect(sheet.text).not.toContain('--control-height');
    });

    it('has no animation that runs forever', () => {
        animated.forEach(([selector, animation]) => {
            expect(animation, selector).not.toContain('infinite');
        });
    });

    it('blurs nothing, filters nothing and masks nothing', () => {
        sheet.rules.forEach((rule) => {
            ['backdrop-filter', '-webkit-backdrop-filter', 'filter', 'mask', 'mask-image', '-webkit-mask', '-webkit-mask-image'].forEach((property) => {
                expect(rule.declarations[property], `${rule.selector} sets ${property}`).toBeUndefined();
            });
        });
    });

    it.each(animated)('defines the keyframes that %s uses', (_selector, animation) => {
        expect(keyframesNamed(animation.split(' ')[0] ?? '')).toBe(true);
    });

    it('keeps every animation and transition on whatever the system says about motion: it has no rule for less motion (D-130)', () => {
        expect(sheet.text).not.toContain('prefers-reduced-motion');
        expect(sheet.rules.filter((rule) => {
            return rule.media?.includes(REDUCED_MOTION) === true;
        })).toEqual([]);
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

    it('names only its own (bp-) keyframes, once each', () => {
        const names = sheet.atRules
            .filter((block) => {
                return block.prelude.startsWith('@keyframes');
            })
            .map((block) => {
                return block.prelude.replace('@keyframes ', '');
            });
        expect(new Set(names).size).toBe(names.length);
        names.forEach((name) => {
            expect(name).toMatch(/^bp-/);
        });
    });

    it('moves its keyframes only by their opacity and their transform', () => {
        sheet.atRules
            .filter((block) => {
                return block.prelude.startsWith('@keyframes');
            })
            .forEach((block) => {
                const properties = [...block.body.matchAll(/([a-z-]+)\s*:/g)].map((match) => {
                    return match[1];
                });
                expect(properties.length, block.prelude).toBeGreaterThan(0);
                expect(properties.filter((property) => {
                    return property !== 'opacity' && property !== 'transform';
                }), block.prelude).toEqual([]);
            });
    });

    it('plays every animation once: none of them runs forever', () => {
        sheet.rules.forEach((rule) => {
            expect(rule.declarations.animation ?? '', rule.selector).not.toContain('infinite');
            expect(rule.declarations['animation-iteration-count'], rule.selector).toBeUndefined();
        });
    });
});

describe('bp-shell.css', () => {
    it('lays the screen out as a grid: the top bar, the banner, the rail of the menu and the page', () => {
        expect(styleOf(shell, ':root')).toEqual({ '--rail': '84px', '--rail-open': '340px' });
        expect(styleOf(shell, '.app')).toMatchObject({ display: 'grid', 'grid-template-columns': 'var(--rail) minmax(0, 1fr)', 'grid-template-rows': 'auto auto minmax(0, 1fr)', padding: '0' });
        expect(styleOf(shell, '.app > .app__header')).toEqual({ 'grid-area': 'header', margin: '0' });
        expect(styleOf(shell, '.app > .sidenav')).toEqual({ 'grid-area': 'rail', margin: '0' });
        expect(styleOf(shell, '.app > .app__main')).toEqual({ '--main-pad-top': '18px', 'grid-area': 'main', 'padding-top': 'var(--main-pad-top)' });
    });

    it('opens the menu over the page, never wider than the window', () => {
        expect(styleOf(shell, '.sidenav--open')).toMatchObject({ width: 'min(var(--rail-open), calc(100vw / var(--ui-zoom) - 40px))' });
        expect(styleOf(shell, '.sidenav:not(.sidenav--open) .tab__label')).toMatchObject({ position: 'absolute', width: '1px', height: '1px', overflow: 'hidden', 'clip-path': 'inset(50%)' });
        expect(styleOf(shell, '.sidenav--open .tab__label')).toMatchObject({ 'min-width': '0', overflow: 'hidden', 'text-overflow': 'ellipsis' });
        expect(styleOf(shell, '.sidenav--open .tab--icon::after')).toEqual({});
    });

    it('slides the names of the sections in one after the other when the menu opens, and none when it is closed', () => {
        expect(styleOf(shell, '.sidenav--open .tab')).toEqual({ '--bp-tab-order': 'sibling-index()' });
        expect(styleOf(shell, '.sidenav--open .tab__label')).toEqual({
            'min-width': '0',
            overflow: 'hidden',
            'text-overflow': 'ellipsis',
            animation: 'bp-label-in 0.3s var(--bp-ease-out) backwards',
            'animation-delay': 'calc(var(--bp-tab-order) * 30ms)'
        });
        expect(styleOf(shell, '.sidenav:not(.sidenav--open) .tab__label').animation).toBeUndefined();
        expect(shell.atRules.find((block) => { return block.prelude === '@property --bp-tab-order'; })?.body.trim()).toBe("syntax: '<integer>'; inherits: true; initial-value: 0;");
        expect(keyframesOf(shell, 'bp-label-in')?.body.replace(/\s+/g, ' ').trim()).toBe('from { opacity: 0; transform: translateX(-10px); } to { opacity: 1; transform: none; }');
    });

    it('grows the count of the downloads in when it shows up', () => {
        expect(styleOf(shell, '.downloads-indicator__count').animation).toBe('bp-grow 0.35s var(--bp-ease-spring) backwards');
    });

    it('puts the drawn gear of the settings at the bottom of the menu, turning it when pointed at or chosen, and at its place in the dock', () => {
        expect(styleOf(shell, '.sidenav .tab:last-child')).toEqual({ 'margin-top': 'auto' });
        expect(styleOf(shell, '.sidenav .section-icon--settings')).toEqual({ transition: 'transform 0.6s var(--bp-ease-spring)' });
        expect(styleOf(shell, '.sidenav .tab:hover .section-icon--settings')).toEqual({ transform: 'rotate(90deg)' });
        expect(styleOf(shell, '.sidenav .tab--active .section-icon--settings')).toEqual({ transform: 'rotate(90deg)' });
        expect(mediaStyleOf(shell, DOCK, '.sidenav .tab:last-child')).toEqual({ 'margin-top': '0' });
        expect(styleOf(shell, '.sidenav .tab--icon')).toEqual({});
        expect(styleOf(shell, '.sidenav__scrim')).toMatchObject({ position: 'fixed', inset: '0', 'z-index': '55' });
    });

    it('turns the menu into a dock at the bottom on a narrow window, with no menu button and no shade', () => {
        expect(mediaStyleOf(shell, DOCK, '.app')).toMatchObject({ 'grid-template-columns': 'minmax(0, 1fr)', 'grid-template-rows': 'auto auto minmax(0, 1fr) auto' });
        expect(mediaStyleOf(shell, DOCK, '.topbar__menu')).toEqual({ display: 'none' });
        expect(mediaStyleOf(shell, DOCK, '.sidenav')).toMatchObject({ 'flex-direction': 'row', width: 'auto', 'border-top': '1px solid var(--line)' });
        expect(mediaStyleOf(shell, DOCK, '.sidenav__scrim')).toEqual({ display: 'none' });
    });

    it('puts the menu and the name together at the start of the top bar', () => {
        expect(styleOf(shell, '.topbar__start')).toEqual({ display: 'flex', 'align-items': 'center', gap: 'inherit', 'min-width': '0' });
    });

    it('centers the search in the window with room, on one line from 1000 px: three columns, the start and the end never less than their content', () => {
        const WIDE = '(min-width: 1000px)';
        expect(mediaStyleOf(shell, WIDE, '.topbar')).toEqual({
            display: 'grid',
            'grid-template-columns': 'minmax(max-content, 1fr) minmax(160px, 560px) minmax(max-content, 1fr)',
            'padding-inline': '24px'
        });
        expect(mediaStyleOf(shell, WIDE, '.topbar .global-search')).toEqual({ width: '100%' });
        expect(mediaStyleOf(shell, WIDE, '.topbar__end')).toEqual({ 'justify-self': 'end' });
    });

    it('wraps the top bar and sends the search to a line of its own only under 1000 px', () => {
        expect(mediaStyleOf(shell, '(max-width: 999px)', '.topbar')).toEqual({ 'flex-wrap': 'wrap', 'row-gap': '10px' });
        expect(mediaStyleOf(shell, '(max-width: 999px)', '.global-search')).toEqual({ order: '10', flex: '1 1 100%', 'max-width': 'none' });
        expect(shell.rules.some((rule) => { return rule.media?.includes('1100px') === true || rule.media?.includes('1101px') === true; })).toBe(false);
    });

    it('keeps the player over the shell, under the windows (200) and the notices (250)', () => {
        expect(styleOf(shell, '.player')).toEqual({ 'z-index': '150' });
        expect(Number(styleOf(shell, '.sidenav')['z-index'])).toBeLessThan(150);
        expect(Number(styleOf(shell, '.topbar')['z-index'])).toBeLessThan(150);
    });

    it('has no blurred cover behind the screen', () => {
        expect(shell.rules.filter((rule) => {
            return /\.backdrop(?![-_\w])|\.backdrop__/.test(rule.selector);
        })).toEqual([]);
    });

    it('has no view transition between pages', () => {
        expect(shell.rules.filter((rule) => {
            return rule.selector.includes('view-transition') || rule.selector.includes('.vt-') || rule.declarations['view-transition-name'] !== undefined;
        })).toEqual([]);
    });
});

describe('bp-home.css', () => {
    it('paints the hero with still gradients of the theme in its own layer, with no picture blurred behind it', () => {
        expect(styleOf(home, '.hero')).toMatchObject({
            position: 'relative',
            isolation: 'isolate',
            overflow: 'hidden',
            background:
                'radial-gradient(60% 120% at 85% 20%, color-mix(in srgb, var(--magenta) 24%, transparent) 0%, transparent 70%), radial-gradient(50% 100% at 10% 100%, color-mix(in srgb, var(--cyan) 20%, transparent) 0%, transparent 70%), var(--panel)'
        });
        expect(styleOf(home, '.hero::before')).toEqual({});
        expect(styleOf(home, '.hero::after')).toEqual({});
        expect(styleOf(home, '.hero--welcome')).toEqual({ 'grid-template-columns': 'minmax(0, 1fr)' });
    });

    it.each(['high-contrast', 'high-contrast-light', 'amoled', 'amoled-light'])('paints the hero plain in %s', (theme) => {
        expect(styleOf(home, `:root[data-theme='${theme}'] .hero`)).toEqual({ background: 'var(--panel)' });
    });

    it('shows one slide in its cell and fades the new one in once, with no slide out of the old one', () => {
        expect(styleOf(home, '.spotlight__stage')).toEqual({ display: 'grid', 'overflow-x': 'clip' });
        expect(styleOf(home, '.spotlight__stage > .spotlight__slide')).toEqual({ 'grid-area': '1 / 1', 'align-items': 'center', animation: 'bp-fade-in 0.3s ease-out backwards' });
        ['.spotlight__slide--entering', '.spotlight__slide--leaving', '.spotlight__slide--forward', '.spotlight__slide--back'].forEach((selector) => {
            expect(styleOf(home, selector)).toEqual({});
        });
        expect(keyframesOf(base, 'bp-fade-in')?.body.replace(/\s+/g, ' ')).toContain('from { opacity: 0; }');
    });

    it('brings the cover of a new slide in and then its words, as one block, inside a slide that stays in its place', () => {
        expect(styleOf(home, '.spotlight__slide .hero__art')).toEqual({ animation: 'bp-enter 0.4s var(--bp-ease-out) backwards' });
        expect(styleOf(home, '.spotlight__slide .hero__body')).toEqual({ animation: 'bp-enter 0.4s var(--bp-ease-out) backwards', 'animation-delay': '80ms' });
        expect(styleOf(home, '.spotlight__slide .hero__body > *')).toEqual({});
    });

    it('brings the blocks of the home in one after the other, the blocks of the sections after the ones above them', () => {
        expect(styleOf(home, '.home > :not(.section-cards)')).toEqual({ animation: 'bp-enter 0.42s var(--bp-ease-out) backwards', 'animation-delay': 'calc((sibling-index() - 1) * 60ms)' });
        expect(styleOf(home, '.section-cards > *')).toEqual({ animation: 'bp-enter 0.42s var(--bp-ease-out) backwards', 'animation-delay': 'calc((sibling-index() + 1) * 60ms)' });
    });

    it('draws the dot of the slide shown as a long pill, stretched by a transform and never by its width', () => {
        expect(styleOf(home, '.spotlight__dot--current')).toEqual({ width: '28px', background: 'var(--bp-accent-gradient)', 'box-shadow': 'var(--glow)', animation: 'bp-dot-stretch 0.3s var(--bp-ease-spring)' });
        expect(styleOf(home, '.spotlight__dot')).toMatchObject({ width: '10px', height: '10px', transition: 'background 0.2s' });
        expect(keyframesOf(home, 'bp-dot-stretch')?.body.replace(/\s+/g, ' ').trim()).toBe('from { transform: scaleX(0.36); } to { transform: none; }');
    });

    it('lays the blocks of the sections out as a grid that wraps, the busy one lit on its edge', () => {
        expect(styleOf(home, '.section-cards')).toEqual({ display: 'grid', 'grid-template-columns': 'repeat(auto-fit, minmax(240px, 1fr))', gap: '18px', margin: '0', padding: '0', 'list-style': 'none' });
        expect(styleOf(home, '.section-card--busy')).toEqual({ 'border-color': 'color-mix(in srgb, var(--magenta) 55%, var(--line))' });
        expect(styleOf(home, '.section-card__actions')).toMatchObject({ 'margin-top': 'auto', 'flex-wrap': 'wrap' });
    });

    it('keeps the home in one column on an ultrawide page, as wide as the page: no grid, no column for the blocks, no taller hero', () => {
        const inContainer = home.rules.filter((rule) => {
            return rule.media?.startsWith('@container') === true;
        });
        expect(inContainer).toEqual([]);
        expect(styleOf(home, '.home')).toEqual({ display: 'flex', 'flex-direction': 'column', gap: '28px', 'padding-bottom': '12px' });
        expect(styleOf(home, '.hero')).toMatchObject({ display: 'grid', 'min-height': '280px' });
        expect(styleOf(home, '.section-cards')).toMatchObject({ display: 'grid', 'grid-template-columns': 'repeat(auto-fit, minmax(240px, 1fr))' });
    });

    it('grows the hero with the height of a screen turned to stand up, and puts the blocks of the sections one on each row', () => {
        const TALL = '(orientation: portrait) and (min-height: 1200px)';
        expect(mediaStyleOf(home, TALL, '.home')).toEqual({ gap: '40px' });
        expect(mediaStyleOf(home, TALL, '.hero')).toEqual({ 'min-height': 'clamp(280px, 24vh, 480px)', padding: '36px 40px' });
        expect(mediaStyleOf(home, TALL, '.hero__art .cover')).toEqual({ width: '200px' });
        expect(mediaStyleOf(home, TALL, '.hero__title')).toEqual({ 'font-size': '42px' });
        expect(mediaStyleOf(home, TALL, '.section-cards')).toEqual({ 'grid-template-columns': 'minmax(0, 1fr)', gap: '24px' });
        expect(mediaStyleOf(home, TALL, '.section-card')).toEqual({ padding: '28px 30px 26px' });
    });

    it('draws the chips of a library as pills, the one chosen lit, and keeps their words on one line', () => {
        expect(styleOf(home, '.chip-toggle')).toMatchObject({ 'border-radius': 'var(--bp-radius-pill)', 'white-space': 'nowrap' });
        expect(styleOf(home, '.chip-toggle--on')).toEqual({ 'border-color': 'var(--cyan)', background: 'var(--tint-cyan)', color: 'var(--cyan)', 'box-shadow': 'var(--glow)' });
        expect(mediaStyleOf(home, DOCK, '.library-controls__sort')).toEqual({ 'min-width': '0', flex: '1 1 100%' });
    });

    it('puts the order of a list of chapters or episodes at the right, over the list or at the end of its bar', () => {
        expect(styleOf(home, '.list-order-bar')).toEqual({ display: 'flex', 'justify-content': 'flex-end' });
        expect(styleOf(home, '.queue__toolbar .list-order')).toEqual({ 'margin-left': 'auto' });
    });
});

describe('bp-library.css', () => {
    it('makes the grid of covers a grid of tiles of the same width', () => {
        expect(styleOf(library, '.cover-grid')).toEqual({ 'grid-template-columns': 'repeat(auto-fill, minmax(176px, 1fr))', gap: '26px 20px' });
        expect(mediaStyleOf(library, DOCK, '.cover-grid')).toEqual({ 'grid-template-columns': 'repeat(auto-fill, minmax(140px, 1fr))', gap: '20px 14px' });
        expect(styleOf(library, '.cover-grid > .cover-card')).toEqual({ padding: '0 0 4px', background: 'transparent', 'border-color': 'transparent', 'box-shadow': 'none' });
    });

    it('passes a glint once over the cover pointed at, as tall as the cover, that never leaves it and does not take the mouse', () => {
        expect(styleOf(library, '.cover-grid > .cover-card:hover::before')).toEqual({
            content: "''",
            position: 'absolute',
            top: '0',
            left: '0',
            'z-index': '1',
            width: '30%',
            'aspect-ratio': '1 / 5',
            opacity: '0',
            'pointer-events': 'none',
            background: 'linear-gradient(90deg, transparent, rgba(255, 255, 255, 0.3) 50%, transparent)',
            animation: 'bp-cover-glint 0.6s var(--bp-ease-out)'
        });
        expect(styleOf(library, '.cover-grid > .cover-card::before')).toEqual({});
        expect(keyframesOf(library, 'bp-cover-glint')?.body.replace(/\s+/g, ' ').trim()).toBe(
            'from { opacity: 0; transform: translate(0, -4px) scaleY(1.04); } 30% { opacity: 1; } to { opacity: 0; transform: translate(233%, -4px) scaleY(1.04); }'
        );
    });

    it('gives the page of one title its cover on the left and the long lists the whole width', () => {
        expect(styleOf(library, '.series.detail')).toMatchObject({ display: 'grid', 'grid-template-columns': '170px minmax(0, 1fr)' });
        ['.series.detail > .episode-cards', '.series.detail > .cover-grid', '.series.detail > .series-editor', '.series.detail > .series-rename'].forEach((selector) => {
            expect(styleOf(library, selector)).toEqual({ 'grid-column': '1 / -1' });
        });
        expect(mediaStyleOf(library, DOCK, '.series.detail')).toMatchObject({ 'grid-template-columns': '96px minmax(0, 1fr)' });
    });

    it('gives the page of a series, which has no cover of its own, one column of the whole width', () => {
        expect(styleOf(library, '.series.detail.series--overview')).toEqual({ 'grid-template-columns': 'minmax(0, 1fr)' });
        expect(styleOf(library, '.series.detail.series--overview > *')).toEqual({ 'grid-column': '1 / -1' });
    });

    it('lets the audio of a season go under its chip when the tile is narrow', () => {
        expect(styleOf(library, '.season-card__top')).toEqual({ 'flex-wrap': 'wrap', 'row-gap': '6px' });
    });

    it('makes the tiles of the covers bigger on an ultrawide page', () => {
        expect(mediaStyleOf(library, '@container main (min-width: 1700px)', '.cover-grid')).toEqual({ 'grid-template-columns': 'repeat(auto-fill, minmax(200px, 1fr))' });
    });

    it('makes what is still to be watched or read stand out: a cyan top edge and a bold name', () => {
        expect(styleOf(library, '.episode-cards > .history__item')).toEqual({ 'border-top-color': 'var(--cyan)' });
        expect(styleOf(library, '.episode-cards > .history__item:not(.history__item--watched) .history__title')).toEqual({ 'font-weight': '700' });
    });

    it('makes what was watched or read quieter: a green edge, a tint of the green, a grey name of normal weight', () => {
        expect(styleOf(library, '.episode-cards > .history__item--watched')).toEqual({ 'border-top-color': 'var(--green)', background: 'color-mix(in srgb, var(--green) 9%, var(--panel))' });
        expect(styleOf(library, '.episode-cards > .history__item--watched .history__title')).toEqual({ color: 'var(--muted)', 'font-weight': '400' });
    });

    it('keeps the red edge of a card that failed over the state of what was watched', () => {
        const order = library.rules.map((rule) => {
            return rule.selector;
        });
        expect(styleOf(library, '.episode-cards > .history__item--error')).toEqual({ 'border-top-color': 'var(--red)' });
        expect(order.indexOf('.episode-cards > .history__item--error')).toBeGreaterThan(order.indexOf('.episode-cards > .history__item--watched'));
        expect(order.indexOf('.episode-cards > .history__item--watched')).toBeGreaterThan(order.indexOf('.episode-cards > .history__item'));
    });

    it('drops a long name of a card under the seal of the watched instead of squeezing it, and takes the margin off the seal in a card', () => {
        expect(styleOf(library, '.episode-cards .history__title')).toEqual({ 'flex-wrap': 'wrap', 'row-gap': '6px' });
        expect(styleOf(library, '.episode-cards .watched-mark')).toEqual({ 'margin-right': '0' });
    });
});

describe('the seal of what was watched or read (cyberpunk.css)', () => {
    const cyberpunk = readStylesheet('cyberpunk.css');

    it('is a solid green pill that is not shrunk, with the ✓ and the word in capitals on the colour of the screen', () => {
        expect(styleOf(cyberpunk, '.watched-mark')).toEqual({
            display: 'inline-flex',
            flex: 'none',
            'align-items': 'center',
            'justify-content': 'center',
            gap: '5px',
            'min-height': '22px',
            'margin-right': '8px',
            padding: '2px 10px 2px 7px',
            'border-radius': '999px',
            background: 'var(--green)',
            color: 'var(--bg)',
            'box-shadow': 'var(--glow-green)',
            'font-size': '11px',
            'font-weight': '800',
            'letter-spacing': '1px',
            'line-height': '1',
            'text-transform': 'uppercase',
            'white-space': 'nowrap',
            'vertical-align': 'middle'
        });
    });

    it('draws the ✓ bigger than the word', () => {
        expect(styleOf(cyberpunk, '.watched-mark__check')).toEqual({ 'font-size': '14px', 'font-weight': '900' });
    });
});

describe('bp-downloads.css', () => {
    it('shows the picture of the file chosen in the cutter as a small 16:9 tile, a still glow while it is made, and the mark of its kind without one', () => {
        expect(styleOf(downloads, '.cut__thumb')).toMatchObject({ flex: 'none', width: '96px', 'aspect-ratio': '16 / 9', 'object-fit': 'cover', 'border-radius': 'var(--bp-radius-small)' });
        expect(styleOf(downloads, '.cut__thumb--empty')).toEqual({ display: 'grid', 'place-items': 'center', color: 'var(--cyan)', 'font-size': '28px', 'text-shadow': 'var(--text-glow)' });
        expect(styleOf(downloads, '.cut__thumb--loading')).toEqual({
            background: 'linear-gradient(100deg, transparent 30%, color-mix(in srgb, var(--cyan) 22%, transparent) 50%, transparent 70%) 0 0 / 200% 100%, color-mix(in srgb, var(--panel) 80%, black)'
        });
        expect(downloads.atRules.filter((rule) => { return rule.prelude.startsWith('@keyframes'); })).toEqual([]);
    });

    it('lets the play of a part grow under the mouse without changing its colours, so the glyph never melts into its background', () => {
        expect(styleOf(downloads, '.cut__play')).toEqual({ 'min-width': '40px', 'margin-bottom': '2px', transition: 'transform 0.25s var(--bp-ease-spring)' });
        expect(styleOf(downloads, '.cut__play:not(:disabled):hover')).toEqual({ transform: 'scale(1.08)' });
    });

    it('keeps the place of the player of a part while it is opened or converted', () => {
        expect(styleOf(downloads, '.cut-preview__wait')).toEqual({ display: 'grid', flex: '1', 'min-height': '240px', 'place-items': 'center', border: '1px solid var(--line)', background: 'black' });
    });

    it('draws the words of the banner from their data-text', () => {
        expect(styleOf(downloads, '.drawn::before')).toEqual({ content: 'attr(data-text)' });
    });

    it('lays the download going on out as cover, body and graph, and stacks it on a narrow window', () => {
        expect(styleOf(downloads, '.download-hero')).toMatchObject({ display: 'grid', 'grid-template-columns': '110px minmax(0, 1fr) minmax(200px, 320px)' });
        expect(mediaStyleOf(downloads, '(max-width: 1000px)', '.download-hero')).toEqual({ 'grid-template-columns': '90px minmax(0, 1fr)' });
        expect(mediaStyleOf(downloads, '(max-width: 520px)', '.download-hero')).toEqual({ 'grid-template-columns': 'minmax(0, 1fr)', padding: '16px' });
        expect(mediaStyleOf(downloads, '(max-width: 520px)', '.download-hero__art')).toEqual({ display: 'none' });
    });

    it('gives the picture of a video a wide box (16:9) and a wider column, filled without stretching it, also on a narrow window', () => {
        expect(styleOf(downloads, '.download-hero--wide')).toEqual({ 'grid-template-columns': '196px minmax(0, 1fr) minmax(200px, 320px)' });
        expect(styleOf(downloads, '.download-hero--wide .download-hero__art')).toEqual({ width: '196px', 'aspect-ratio': '16 / 9' });
        expect(styleOf(downloads, '.download-hero__thumbnail')).toEqual({ display: 'block', 'object-fit': 'cover' });
        expect(styleOf(downloads, '.download-hero__art .tile__generated')).toEqual({
            display: 'flex',
            'align-items': 'center',
            'justify-content': 'center',
            height: '100%',
            color: 'var(--cyan)',
            background: 'color-mix(in srgb, var(--cyan) 12%, var(--panel))'
        });
        expect(styleOf(downloads, '.download-hero__art .tile__generated svg')).toEqual({ width: '40%', height: 'auto' });
        expect(mediaStyleOf(downloads, '(max-width: 1000px)', '.download-hero--wide')).toEqual({ 'grid-template-columns': '160px minmax(0, 1fr)' });
        expect(mediaStyleOf(downloads, '(max-width: 1000px)', '.download-hero--wide .download-hero__art')).toEqual({ width: '160px' });
        expect(mediaStyleOf(downloads, '(max-width: 520px)', '.download-hero--wide')).toEqual({ 'grid-template-columns': 'minmax(0, 1fr)', padding: '16px' });
    });

    it('sweeps a green light once over the banner of a download that ended, and none over one going on', () => {
        expect(styleOf(downloads, '.download-hero--done::after')).toEqual({
            content: "''",
            position: 'absolute',
            inset: '0',
            'pointer-events': 'none',
            background: 'linear-gradient(100deg, transparent 30%, color-mix(in srgb, var(--green) 35%, transparent) 50%, transparent 70%)',
            opacity: '0',
            animation: 'bp-sweep 0.9s var(--bp-ease-out)'
        });
        expect(styleOf(downloads, '.download-hero')).toMatchObject({ position: 'relative', overflow: 'hidden' });
        expect(styleOf(downloads, '.download-hero::after')).toEqual({});
    });

    it('draws the line of the graph in the colour of the theme, the same width at any size', () => {
        expect(styleOf(downloads, '.speed-graph__line')).toEqual({ stroke: 'var(--cyan)', 'stroke-width': '2', 'vector-effect': 'non-scaling-stroke' });
    });
});
