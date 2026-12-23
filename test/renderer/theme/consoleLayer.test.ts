import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { keyframesOf, mediaStyleOf, readStylesheet, styleOf, type CssRule } from '../../helpers/cssRules';

const sheet = readStylesheet('console.css');
const MAIN_SOURCE = readFileSync(resolve(__dirname, '../../../src/renderer/main.tsx'), 'utf-8');
const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';
const VERY_NARROW = '(max-width: 520px)';

const BOXES = ['.panel', '.url-input', '.job', '.history__item', '.cover-card', '.app__main > *', '.settings > .panel', '.history__list > .history__item', '.cover-grid > .cover-card', '.series-menu__panel', '.toast'];

const SIZE_PROPERTIES = ['height', 'min-height', 'max-height', 'padding', 'padding-block', 'padding-top', 'padding-bottom', 'font-size', 'line-height', 'border', 'border-width', '--control-height'];

function topLevel(): CssRule[] {
    return sheet.rules.filter((rule) => {
        return rule.media === null;
    });
}

function animationName(value: string): string {
    return value.split(' ')[0] ?? '';
}

describe('the console layer: where it is loaded', () => {
    it('is loaded after the other style sheets, so it is the last word on shapes and movement', () => {
        const order = ['cyberpunk.css', 'themes.css', 'responsive.css', 'console.css'].map((file) => {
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

describe('the console layer: tokens', () => {
    it('defines its tokens from the variables of the themes', () => {
        expect(styleOf(sheet, ':root')).toEqual({
            '--bp-radius': '14px',
            '--bp-radius-small': '10px',
            '--bp-radius-pill': '999px',
            '--bp-ease-spring': 'cubic-bezier(0.34, 1.56, 0.64, 1)',
            '--bp-ease-out': 'cubic-bezier(0.22, 1, 0.36, 1)',
            '--bp-accent-gradient': 'linear-gradient(120deg, var(--cyan), var(--magenta))',
            '--bp-focus': 'var(--yellow)',
            '--bp-shadow': '0 10px 28px -14px rgba(0, 0, 0, 0.65)',
            '--bp-shadow-hover': '0 18px 40px -16px color-mix(in srgb, var(--cyan) 55%, transparent)',
            '--bp-ring': '0 0 0 1px color-mix(in srgb, var(--cyan) 55%, transparent)',
            '--bp-aurora-opacity': '0.55',
            '--bp-aurora-a': 'color-mix(in srgb, var(--cyan) 22%, transparent)',
            '--bp-aurora-b': 'color-mix(in srgb, var(--magenta) 20%, transparent)',
            '--bp-aurora-c': 'color-mix(in srgb, var(--yellow) 10%, transparent)',
            '--bp-surface': 'color-mix(in srgb, var(--panel) 92%, transparent)'
        });
    });

    it('writes no colour of its own: every colour comes from the theme (only white and black are mixed in)', () => {
        expect(sheet.text).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
        const colours = [...sheet.text.matchAll(/rgba?\(([^)]*)\)/g)].map((match) => {
            return (match[1] ?? '').split(',').slice(0, 3).map((channel) => {
                return channel.trim();
            }).join(',');
        });
        expect(colours.length).toBeGreaterThan(0);
        colours.forEach((colour) => {
            expect(['255,255,255', '0,0,0', '31,36,48']).toContain(colour);
        });
    });

    it('keeps the cut corners of the neon themes by barely rounding their boxes', () => {
        expect(styleOf(sheet, ":root[data-theme-style='neon']")).toEqual({ '--bp-radius': '3px', '--bp-radius-small': '2px', '--bp-aurora-opacity': '0.8' });
    });

    it('gives every light theme, by its scheme and not by its name, soft shadows and a pale aurora', () => {
        expect(styleOf(sheet, ":root[data-theme-scheme='light']")).toEqual({
            '--bp-shadow': '0 10px 26px -16px rgba(31, 36, 48, 0.35)',
            '--bp-shadow-hover': '0 16px 34px -18px color-mix(in srgb, var(--cyan) 60%, transparent)',
            '--bp-aurora-opacity': '0.35'
        });
        ['light', 'sakura', 'neon-tokyo-light'].forEach((theme) => {
            expect(styleOf(sheet, `:root[data-theme='${theme}']`), theme).toEqual({});
        });
    });

    it('does not give the soft shadows and the pale aurora of the light themes to Sakura Dark, which is dark like the others', () => {
        expect(styleOf(sheet, ":root[data-theme='sakura-dark']")).toEqual({});
        expect(styleOf(sheet, ":root[data-theme='dark']")).toEqual({});
    });

    it.each(['amoled', 'amoled-light'])('keeps the screen plain in %s: no aurora and no soft shadows', (theme) => {
        expect(styleOf(sheet, `:root[data-theme='${theme}']`)).toEqual({ '--bp-aurora-opacity': '0', '--bp-shadow': 'none', '--bp-shadow-hover': 'none' });
    });

    it.each(['high-contrast', 'high-contrast-light'])('keeps %s plain too, with a ring in the colour of the text', (theme) => {
        expect(styleOf(sheet, `:root[data-theme='${theme}']`)).toEqual({ '--bp-aurora-opacity': '0', '--bp-shadow': 'none', '--bp-shadow-hover': 'none', '--bp-ring': '0 0 0 2px var(--text)' });
    });
});

describe('the console layer: the aurora', () => {
    it('lies still under everything, as big as the window, does not take the mouse and uses the opacity of the theme', () => {
        expect(styleOf(sheet, 'body::before')).toEqual({
            content: "''",
            position: 'fixed',
            inset: '0',
            'z-index': '-1',
            'pointer-events': 'none',
            opacity: 'var(--bp-aurora-opacity)',
            background:
                'radial-gradient(38% 32% at 18% 22%, var(--bp-aurora-a) 0%, transparent 70%), radial-gradient(34% 30% at 82% 30%, var(--bp-aurora-b) 0%, transparent 70%), radial-gradient(30% 26% at 55% 88%, var(--bp-aurora-c) 0%, transparent 70%)'
        });
    });

    it('does not touch the scanlines of the neon themes, which stay in body::after', () => {
        expect(styleOf(sheet, 'body::after')).toEqual({});
    });
});

describe('the console layer: the top bar and the navigation', () => {
    it('draws five still bars of different heights for the wave of the name', () => {
        expect(styleOf(sheet, '.brand__bar')).toEqual({
            width: '4px',
            height: '100%',
            'border-radius': 'var(--bp-radius-pill)',
            background: 'var(--bp-accent-gradient)',
            'box-shadow': 'var(--glow)',
            'transform-origin': '50% 50%'
        });
        expect([1, 2, 3, 4, 5].map((index) => {
            return styleOf(sheet, `.brand__bar:nth-child(${index})`);
        })).toEqual([{ transform: 'scaleY(0.45)' }, { transform: 'scaleY(0.85)' }, { transform: 'scaleY(1)' }, { transform: 'scaleY(0.65)' }, { transform: 'scaleY(0.35)' }]);
    });

    it('shows the clock with digits of one width so it does not jump', () => {
        expect(styleOf(sheet, '.topbar__clock')).toMatchObject({ 'font-variant-numeric': 'tabular-nums', 'white-space': 'nowrap' });
    });

    it('leaves the menu of the sections to bp-shell.css: it has no rule of the old bar of sections', () => {
        expect(sheet.rules.filter((rule) => {
            return rule.selector.includes('.tabs--main') && !rule.selector.includes(':not(.tabs--main)');
        })).toEqual([]);
    });

    it('draws the pictures of the sections, with no filter, and moves them with a transform', () => {
        expect(styleOf(sheet, '.tab__decoration')).toEqual({ display: 'inline-flex', flex: 'none', transition: 'transform 0.35s var(--bp-ease-spring)' });
        expect(styleOf(sheet, '.tab__decoration .section-icon')).toEqual({ display: 'block' });
        expect(keyframesOf(sheet, 'bp-hop')).toBeUndefined();
    });

    it('hides the wave of the name on a very narrow window', () => {
        expect(mediaStyleOf(sheet, VERY_NARROW, '.brand__wave')).toEqual({ display: 'none' });
    });

    it('draws the line under the active tab of a section, and leaves the gear of a section with its own line', () => {
        expect(styleOf(sheet, '.tabs:not(.tabs--main) .tab--active')).toEqual({ 'border-bottom-color': 'transparent' });
        expect(styleOf(sheet, '.tabs:not(.tabs--main) .tab--icon::after')).toEqual({ display: 'none' });
        expect(styleOf(sheet, '.tabs:not(.tabs--main) .tab--icon.tab--active')).toEqual({ 'border-bottom-color': 'var(--magenta)' });
    });
});

describe('the console layer: what it must not do', () => {
    it.each(BOXES)('never leaves a transform on %s, a box that can hold a window', (selector) => {
        sheet.rules
            .filter((rule) => {
                const rest = rule.selector.slice(selector.length);
                return rule.selector.startsWith(selector) && (rest === '' || (rest.startsWith(':') && !rest.startsWith('::') && !/\s/.test(rest)));
            })
            .forEach((rule) => {
                expect(rule.declarations.transform, `${rule.selector} ${rule.media ?? ''}`).toBeUndefined();
                expect(rule.declarations.translate, rule.selector).toBeUndefined();
                expect(rule.declarations.filter, rule.selector).toBeUndefined();
                expect(rule.declarations['will-change'], rule.selector).toBeUndefined();
            });
    });

    it('animates the boxes only with a movement that leaves nothing behind (backwards fill, ending with no transform)', () => {
        const boxAnimations = topLevel()
            .filter((rule) => {
                return BOXES.includes(rule.selector) && rule.declarations.animation !== undefined;
            })
            .map((rule) => {
                return [rule.selector, rule.declarations.animation ?? ''];
            });
        expect(boxAnimations).toEqual([
            ['.app__main > *', 'bp-fade-in 0.2s ease-out backwards'],
            ['.toast', 'bp-toast-in 0.3s var(--bp-ease-out) backwards']
        ]);
        expect(keyframesOf(sheet, 'bp-fade-in')?.body).not.toContain('transform');
        expect(keyframesOf(sheet, 'bp-rise')).toBeUndefined();
        expect(keyframesOf(sheet, 'bp-toast-in')?.body.replace(/\s+/g, ' ')).toContain('to { opacity: 1; transform: none; }');
    });

    it('does not change the size of a field or of a button', () => {
        sheet.rules
            .filter((rule) => {
                return /(^|[\s,>])\.(btn|input)(?![-_\w])/.test(rule.selector) && !rule.selector.includes('::');
            })
            .forEach((rule) => {
                SIZE_PROPERTIES.forEach((property) => {
                    expect(rule.declarations[property], `${rule.selector} sets ${property}`).toBeUndefined();
                });
            });
        expect(sheet.text).not.toContain('--control-height');
    });

    it('positions only the main button, and sweeps a light over it once, by a transform, only while it is pointed at and can be pressed', () => {
        expect(styleOf(sheet, '.btn').position).toBeUndefined();
        expect(styleOf(sheet, '.btn--primary')).toMatchObject({ position: 'relative', overflow: 'hidden' });
        expect(styleOf(sheet, '.btn--primary::after')).toEqual({});
        expect(styleOf(sheet, '.btn--primary:disabled::after')).toEqual({});
        expect(styleOf(sheet, '.btn--primary:hover:not(:disabled)::after')).toEqual({
            content: "''",
            position: 'absolute',
            inset: '0',
            'pointer-events': 'none',
            background: 'linear-gradient(110deg, transparent 35%, rgba(255, 255, 255, 0.45) 50%, transparent 65%)',
            opacity: '0',
            animation: 'bp-sweep 0.6s var(--bp-ease-out)'
        });
    });

    it('puts the ring of an empty screen only on the screens, not inside a player, the reader or a window', () => {
        const ring = sheet.rules.filter((rule) => {
            return rule.selector.startsWith('.empty') && rule.media === null;
        });
        expect(ring.map((rule) => {
            return rule.selector;
        })).toEqual(['.empty:not(:is(.player, .reader, .modal) .empty)::before']);
    });

    it('grows the ring of an empty screen in once', () => {
        expect(styleOf(sheet, '.empty:not(:is(.player, .reader, .modal) .empty)::before').animation).toBe('bp-grow 0.4s var(--bp-ease-spring) backwards');
    });

    it('puts no light of its own over a tile, which has one only while a cover of a grid is pointed at (bp-library.css), and keeps the tile rounded', () => {
        expect(styleOf(sheet, '.cover-card::before')).toEqual({});
        expect(styleOf(sheet, '.cover-card:hover::before')).toEqual({});
        expect(styleOf(sheet, '.cover-card')).toEqual({ position: 'relative', 'border-radius': 'var(--bp-radius)' });
    });
});

describe('the console layer: focus', () => {
    it('gives every control that can take the focus a thick, still ring', () => {
        ['.btn:focus-visible', '.tab:focus-visible', '.episode-chip:focus-visible', '.player__button:focus-visible'].forEach((selector) => {
            expect(styleOf(sheet, selector)).toEqual({
                outline: '3px solid var(--bp-focus)',
                'outline-offset': '3px',
                'box-shadow': '0 0 0 6px color-mix(in srgb, var(--bp-focus) 25%, transparent)'
            });
        });
    });

    it('rings a card that opens when its link has the focus', () => {
        expect(styleOf(sheet, '.row--link:has(.row-link:focus-visible)')).toMatchObject({ outline: '3px solid var(--bp-focus)', 'outline-offset': '3px' });
    });
});

describe('the console layer: movement', () => {
    const animated = topLevel()
        .filter((rule) => {
            const value = rule.declarations.animation;
            return value !== undefined && value !== 'none';
        })
        .map((rule) => {
            return [rule.selector, rule.declarations.animation ?? ''] as const;
        });

    it('has only short animations that play once, and the spinner of the disk as its only loop', () => {
        expect(animated).toEqual([
            ['.app__main > *', 'bp-fade-in 0.2s ease-out backwards'],
            ['.btn--primary:hover:not(:disabled)::after', 'bp-sweep 0.6s var(--bp-ease-out)'],
            ['.empty:not(:is(.player, .reader, .modal) .empty)::before', 'bp-grow 0.4s var(--bp-ease-spring) backwards'],
            ['.toast', 'bp-toast-in 0.3s var(--bp-ease-out) backwards'],
            ['.modal-backdrop', 'bp-fade-in 0.15s ease-out backwards'],
            ['.modal', 'bp-pop 0.22s var(--bp-ease-out) backwards'],
            ['.disk__spinner', 'bp-disk-spin 0.8s linear infinite']
        ]);
    });

    it('blurs nothing, filters nothing and masks nothing', () => {
        sheet.rules.forEach((rule) => {
            ['backdrop-filter', '-webkit-backdrop-filter', 'filter', 'mask', 'mask-image', '-webkit-mask', '-webkit-mask-image'].forEach((property) => {
                expect(rule.declarations[property], `${rule.selector} sets ${property}`).toBeUndefined();
            });
        });
    });

    it.each(animated)('defines the keyframes %s uses', (_selector, animation) => {
        expect(keyframesOf(sheet, animationName(animation))).toBeDefined();
    });

    it('keeps every animation and transition on whatever the system says about motion: it has no rule for less motion (D-130)', () => {
        expect(sheet.text).not.toContain('prefers-reduced-motion');
        expect(sheet.rules.filter((rule) => {
            return rule.media?.includes(REDUCED_MOTION) === true;
        })).toEqual([]);
    });

    it('defines every keyframes it names once, and names only its own (bp-) keyframes', () => {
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
        expect(names.sort()).toEqual(['bp-disk-spin', 'bp-enter', 'bp-fade-in', 'bp-grow', 'bp-pop', 'bp-sweep', 'bp-toast-in']);
    });

    it.each([
        ['bp-enter', 'from { opacity: 0; transform: translateY(14px); } to { opacity: 1; transform: none; }'],
        ['bp-grow', 'from { opacity: 0; transform: scale(0.5); } to { opacity: 1; transform: none; }'],
        ['bp-sweep', 'from { opacity: 1; transform: translateX(-100%); } to { opacity: 1; transform: translateX(100%); }']
    ])('moves %s, shared by the screens, only by its opacity and its transform', (name, body) => {
        expect(keyframesOf(sheet, name)?.body.replace(/\s+/g, ' ').trim()).toBe(body);
    });
});

describe('the console layer: the disk space', () => {
    it('shows the body and the items of the legend at once, with no entrance', () => {
        expect(styleOf(sheet, '.disk__body')).toEqual({ display: 'flex', 'flex-wrap': 'wrap', 'align-items': 'center', gap: '24px 32px' });
        expect(styleOf(sheet, '.disk__item').animation).toBeUndefined();
        [2, 3, 4].forEach((index) => {
            expect(styleOf(sheet, `.disk__item:nth-child(${index})`)).toEqual({});
        });
    });

    it('keeps the folder segment and the loading text still', () => {
        expect(styleOf(sheet, '.disk__segment--folder')).toEqual({});
        expect(styleOf(sheet, '.disk__loading')).toEqual({ display: 'flex', 'align-items': 'center', gap: '10px' });
    });

    it('draws the ring with the stroke of the segments and the colours of the theme', () => {
        expect(styleOf(sheet, '.disk__track')).toMatchObject({ fill: 'none', stroke: 'color-mix(in srgb, var(--text) 10%, transparent)' });
        expect(styleOf(sheet, '.disk__segment--others')).toMatchObject({ stroke: 'color-mix(in srgb, var(--muted) 80%, var(--yellow))' });
    });

    it('draws the folder of the other section with a warm colour made of the red and the yellow of the theme', () => {
        expect(styleOf(sheet, '.disk')).toEqual({ '--disk-sibling': 'color-mix(in srgb, var(--red) 45%, var(--yellow))' });
        expect(styleOf(sheet, '.storage')).toMatchObject({ '--disk-sibling': 'color-mix(in srgb, var(--red) 45%, var(--yellow))' });
        expect(styleOf(sheet, '.disk__segment--sibling')).toEqual({ stroke: 'var(--disk-sibling)' });
        expect(styleOf(sheet, '.disk__item--sibling .disk__swatch')).toEqual({
            background: 'var(--disk-sibling)',
            'box-shadow': '0 0 8px color-mix(in srgb, var(--disk-sibling) 70%, transparent)'
        });
    });

    it.each(['synthwave', 'synthwave-light', 'amber-city', 'amber-city-light', 'pink-noir', 'pink-noir-light', 'cyber-gold', 'cyber-gold-light', 'sakura', 'sakura-dark'])('uses the green of the %s theme for the folder of the other section, because its cyan or magenta is warm', (theme) => {
        expect(styleOf(sheet, `:root[data-theme='${theme}'] .disk`)).toEqual({ '--disk-sibling': 'var(--green)' });
        expect(styleOf(sheet, `:root[data-theme='${theme}'] .storage`)).toEqual({ '--disk-sibling': 'var(--green)' });
    });

    it('does not change the colour of the folder of the other section in the other themes', () => {
        const overridden = topLevel()
            .filter((rule) => {
                return rule.declarations['--disk-sibling'] !== undefined;
            })
            .map((rule) => {
                return rule.selector;
            });
        expect(overridden.sort()).toEqual([
            '.disk',
            '.storage',
            ...['synthwave', 'synthwave-light', 'amber-city', 'amber-city-light', 'pink-noir', 'pink-noir-light', 'cyber-gold', 'cyber-gold-light', 'sakura', 'sakura-dark'].flatMap((theme) => {
                return [`:root[data-theme='${theme}'] .disk`, `:root[data-theme='${theme}'] .storage`];
            })
        ].sort());
    });

    it('lights the part of the ring of the line of the legend that is pointed at, and dims the others', () => {
        expect(styleOf(sheet, '.disk__segment')).toMatchObject({ transition: 'opacity 0.25s ease, stroke-width 0.25s ease' });
        expect(styleOf(sheet, '.disk__body:has(.disk__item:hover) .disk__segment')).toEqual({ opacity: '0.25' });
        [
            '.disk__body:has(.disk__item--folder:hover) .disk__segment--folder',
            '.disk__body:has(.disk__item--sibling:hover) .disk__segment--sibling',
            '.disk__body:has(.disk__item--others:hover) .disk__segment--others'
        ].forEach((selector) => {
            expect(styleOf(sheet, selector)).toEqual({ opacity: '1', 'stroke-width': '15' });
        });
    });

    it('puts the note about the folder of the other section under its line', () => {
        expect(styleOf(sheet, '.disk__note')).toEqual({
            'grid-column': '2 / -1',
            'font-size': '0.75rem',
            color: 'var(--yellow)'
        });
    });

    it('shows a spinner next to the text while the disk is read', () => {
        expect(styleOf(sheet, '.disk__loading')).toMatchObject({ display: 'flex', 'align-items': 'center', gap: '10px' });
        expect(styleOf(sheet, '.disk__spinner')).toMatchObject({
            width: '14px',
            height: '14px',
            'border-top-color': 'var(--cyan)',
            'border-right-color': 'var(--magenta)',
            animation: 'bp-disk-spin 0.8s linear infinite'
        });
        expect(keyframesOf(sheet, 'bp-disk-spin')?.body.replace(/\s+/g, ' ')).toContain('to { transform: rotate(360deg); }');
    });
});
