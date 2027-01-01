import { mediaStyleOf, readStylesheet, styleOf } from '../../helpers/cssRules';

const cyberpunk = readStylesheet('cyberpunk.css');
const shell = readStylesheet('bp-shell.css');

describe('the room above the page', () => {
    it('is a variable of the page: 16 pixels, and 18 in the shell of the console', () => {
        expect(styleOf(cyberpunk, '.app__main')).toMatchObject({ '--main-pad-top': '16px', padding: 'var(--main-pad-top) 4px 24px' });
        expect(styleOf(shell, '.app > .app__main')).toMatchObject({ '--main-pad-top': '18px', 'padding-top': 'var(--main-pad-top)' });
    });
});

describe('the bar of the reader', () => {
    it('reaches up over the whole room above the page, whatever it is, so nothing of the pages shows above it', () => {
        expect(styleOf(cyberpunk, '.reader__bar')).toMatchObject({
            position: 'sticky',
            top: 'calc(-1 * var(--main-pad-top, 16px))',
            'margin-top': 'calc(-1 * var(--main-pad-top, 16px))',
            padding: '22px 0 8px',
            background: 'var(--bg)',
            transition: 'opacity 0.25s ease'
        });
    });

    it('fades out and lets clicks pass through when hidden in fullscreen', () => {
        expect(styleOf(cyberpunk, ".reader__bar[data-hidden='true']")).toEqual({
            opacity: '0',
            'pointer-events': 'none'
        });
    });
});

describe('a page of the reader whose picture is on its way', () => {
    it('takes no room, whatever the scale: its rule is stronger than the ones of the scales', () => {
        expect(styleOf(cyberpunk, '.reader__img.reader__img--pending')).toEqual({
            position: 'absolute',
            top: '0',
            left: '0',
            width: '1px',
            height: '1px',
            'max-width': '1px',
            'max-height': '1px',
            overflow: 'hidden',
            opacity: '0',
            'pointer-events': 'none'
        });
        expect(styleOf(cyberpunk, '.reader__img--pending')).toEqual({});
    });

    it('waits inside the slot of its page, which is the box of the page while it is on its way and leaves no box once it arrived', () => {
        expect(styleOf(cyberpunk, '.reader__slot')).toEqual({ display: 'contents' });
        expect(styleOf(cyberpunk, '.reader__slot--pending')).toEqual({ position: 'relative', display: 'block', width: '100%' });
    });

    it('waits inside the pages, which hold it in their box', () => {
        expect(styleOf(cyberpunk, '.reader__stage')).toMatchObject({ position: 'relative' });
        expect(styleOf(cyberpunk, '.reader__scroll')).toMatchObject({ position: 'relative' });
    });
});

describe('the background of the reader', () => {
    const stylesheets = ['cyberpunk.css', 'themes.css', 'responsive.css', 'console.css', 'bp-shell.css', 'bp-home.css', 'bp-library.css', 'bp-downloads.css', 'bp-fun.css'];

    it('follows the background of the theme behind the pages in single and scroll modes', () => {
        expect(styleOf(cyberpunk, '.reader__stage')).toMatchObject({ background: 'var(--bg)' });
        expect(styleOf(cyberpunk, '.reader__scroll')).toMatchObject({ background: 'var(--bg)' });
    });

    it('has no rule overriding the background with a fixed reader color in any stylesheet', () => {
        const overrides: string[] = [];
        stylesheets.forEach((name) => {
            readStylesheet(name).rules.forEach((rule) => {
                if (/\.reader--(dark|black|gray|white)\b/.test(rule.selector)) {
                    overrides.push(`${name}: ${rule.selector}`);
                }
                const setsBackground = 'background' in rule.declarations || 'background-color' in rule.declarations;
                const targetsStageOrScroll = /\.reader__(stage|scroll)\b/.test(rule.selector);
                const isBaseRule = name === 'cyberpunk.css' && (rule.selector === '.reader__stage' || rule.selector === '.reader__scroll') && rule.declarations['background'] === 'var(--bg)';
                if (setsBackground && targetsStageOrScroll && !isBaseRule) {
                    overrides.push(`${name}: ${rule.selector}`);
                }
            });
        });
        expect(overrides).toEqual([]);
    });

    it('paints the loading placeholder with the panel color so muted text keeps readable contrast', () => {
        expect(styleOf(cyberpunk, '.reader__loading-page')).toMatchObject({ color: 'var(--muted)', background: 'var(--panel)' });
    });
});

describe('the column of the webtoon', () => {
    it('is at most 938 pixels wide (the room of the reader on a screen 1080 wide standing up), in the middle, with its border inside and no gap between the pages', () => {
        expect(styleOf(cyberpunk, '.reader__scroll--webtoon')).toEqual({
            gap: '0',
            padding: '0',
            width: 'min(100%, 938px)',
            'margin-inline': 'auto',
            'box-sizing': 'border-box'
        });
    });
});

describe('the reader in fullscreen', () => {
    it('puts the background of the theme behind the pages of the area in fullscreen', () => {
        expect(styleOf(cyberpunk, '.app__main:fullscreen')).toEqual({ background: 'var(--bg)' });
    });

    it('hides the cursor across the fullscreen area and all descendants when the reader is idle and no modal is open', () => {
        expect(styleOf(cyberpunk, ".app__main:fullscreen:has(> .reader[data-cursor-hidden='true']):not(:has(> .modal-backdrop))")).toEqual({ cursor: 'none' });
        expect(styleOf(cyberpunk, ".app__main:fullscreen:has(> .reader[data-cursor-hidden='true']):not(:has(> .modal-backdrop)) *")).toEqual({ cursor: 'none' });
    });

    it('has no !important cursor declaration in any theme stylesheet', () => {
        const stylesheets = ['cyberpunk.css', 'themes.css', 'responsive.css', 'console.css', 'bp-shell.css', 'bp-home.css', 'bp-library.css', 'bp-downloads.css', 'bp-fun.css'];
        const importantCursor: string[] = [];
        stylesheets.forEach((name) => {
            readStylesheet(name).rules.forEach((rule) => {
                const cursor = rule.declarations['cursor'];
                if (cursor !== undefined && cursor.includes('!important')) {
                    importantCursor.push(`${name}: ${rule.selector}`);
                }
            });
        });
        expect(importantCursor).toEqual([]);
    });

    describe('on a screen standing up', () => {
        const PORTRAIT = '@media (orientation: portrait)';

        it('takes away the room on the sides of the page in both the scroll modes and the single or spread stage', () => {
            expect(mediaStyleOf(cyberpunk, PORTRAIT, '.app__main:fullscreen:has(.reader__scroll, .reader__stage)')).toEqual({ 'padding-inline': '0' });
        });

        it('keeps the room on the sides of the page when the reader is not open', () => {
            expect(mediaStyleOf(cyberpunk, PORTRAIT, '.app__main:fullscreen')).toEqual({});
        });

        it('keeps 12 pixels on the sides of the bar of the reader in the scroll modes and the single or spread stage', () => {
            expect(mediaStyleOf(cyberpunk, PORTRAIT, '.app__main:fullscreen:has(.reader__scroll, .reader__stage) .reader__bar')).toEqual({ 'padding-inline': '12px' });
        });

        it('takes away the padding and the border on the sides of the pages column and stage', () => {
            expect(mediaStyleOf(cyberpunk, PORTRAIT, '.app__main:fullscreen :is(.reader__scroll, .reader__stage)')).toEqual({ 'padding-inline': '0', 'border-inline-width': '0' });
        });

        it('lets the webtoon grow past its cap of 938 pixels, to the whole width', () => {
            expect(mediaStyleOf(cyberpunk, PORTRAIT, '.app__main:fullscreen .reader__scroll--webtoon')).toEqual({ width: '100%' });
        });

        it('has no other rule in that media query', () => {
            const selectors = cyberpunk.rules
                .filter((rule) => {
                    return rule.media === PORTRAIT;
                })
                .map((rule) => {
                    return rule.selector;
                });
            expect(selectors).toEqual([
                '.app__main:fullscreen:has(.reader__scroll, .reader__stage)',
                '.app__main:fullscreen:has(.reader__scroll, .reader__stage) .reader__bar',
                '.app__main:fullscreen :is(.reader__scroll, .reader__stage)',
                '.app__main:fullscreen .reader__scroll--webtoon'
            ]);
        });

        it('leaves the page, the stage and the webtoon as they are out of fullscreen and lying down (no rule of the fullscreen at the top of the sheet)', () => {
            expect(styleOf(cyberpunk, '.app__main:fullscreen :is(.reader__scroll, .reader__stage)')).toEqual({});
            expect(styleOf(cyberpunk, '.app__main:fullscreen .reader__scroll')).toEqual({});
            expect(styleOf(cyberpunk, '.app__main:fullscreen .reader__stage')).toEqual({});
            expect(styleOf(cyberpunk, '.app__main:fullscreen .reader__scroll--webtoon')).toEqual({});
            expect(styleOf(cyberpunk, '.app__main:fullscreen:has(.reader__scroll, .reader__stage)')).toEqual({});
            expect(styleOf(cyberpunk, '.app__main:fullscreen:has(.reader__scroll, .reader__stage) .reader__bar')).toEqual({});
            expect(styleOf(cyberpunk, '.reader__scroll--webtoon')).toMatchObject({ width: 'min(100%, 938px)' });
        });
    });
});

describe('two pages side by side in the reader', () => {
    it('lays the pair out as a row as wide as the stage, the pages in the middle and four pixels apart', () => {
        expect(styleOf(cyberpunk, '.reader__spread')).toEqual({ display: 'flex', 'align-items': 'center', 'justify-content': 'center', gap: '4px', width: '100%' });
    });

    it('reverses the row when the reading goes from the right, so the first page is on the right', () => {
        expect(styleOf(cyberpunk, ".reader__spread[data-direction='rtl']")).toEqual({ 'flex-direction': 'row-reverse' });
    });

    it('lets the pages of a pair shrink to half of the row, and their blocks of loading too', () => {
        expect(styleOf(cyberpunk, '.reader__spread--pair .reader__img')).toEqual({ 'min-width': '0' });
        expect(styleOf(cyberpunk, '.reader__spread--pair .reader__slot--pending')).toEqual({ flex: '1 1 0', width: 'auto', 'min-width': '0' });
    });

    it('gives each page of a pair half of the row, less its half of the gap, in every scale', () => {
        expect(styleOf(cyberpunk, '.reader__stage--width .reader__spread--pair .reader__img')).toEqual({ width: 'calc(50% - 2px)', 'max-width': 'none' });
        expect(styleOf(cyberpunk, '.reader__stage--height .reader__spread--pair .reader__img')).toEqual({ 'max-width': 'calc(50% - 2px)' });
        expect(styleOf(cyberpunk, '.reader__stage--screen .reader__spread--pair .reader__img')).toEqual({ 'max-width': 'calc(50% - 2px)' });
        expect(styleOf(cyberpunk, '.reader__stage--original .reader__spread--pair .reader__img')).toEqual({ 'max-width': 'calc(50% - 2px)' });
    });

    it('has no rule for the page that is alone: it is like the page of the single page mode', () => {
        const rules = cyberpunk.rules.filter((rule) => {
            return rule.selector.includes('reader__spread--single');
        });
        expect(rules).toEqual([]);
    });

    it('has rules stronger than the ones of the scales, and after them', () => {
        const order = cyberpunk.rules.map((rule) => {
            return rule.selector;
        });
        expect(order.indexOf('.reader__stage--width .reader__spread--pair .reader__img')).toBeGreaterThan(order.indexOf('.reader__stage--width .reader__img'));
        expect(order.indexOf('.reader__stage--height .reader__spread--pair .reader__img')).toBeGreaterThan(order.indexOf('.reader__stage--height .reader__img'));
        expect(order.indexOf('.reader__stage--original .reader__spread--pair .reader__img')).toBeGreaterThan(order.indexOf('.reader__stage--original .reader__img'));
    });
});

describe('the pages of the reader at their own size', () => {
    it('does not override overflow on the room so clipping from the stage applies', () => {
        expect(styleOf(cyberpunk, '.reader__stage--original')).toEqual({});
    });

    it('keeps smaller pages at their own size and scales wider pages down to fit the width', () => {
        expect(styleOf(cyberpunk, '.reader__stage--original .reader__img')).toEqual({ 'max-width': '100%', width: 'auto', height: 'auto', 'object-fit': 'contain' });
    });
});

describe('the transition zone in the single page mode', () => {
    it('fills the width of the stage without a double border and sets no background override', () => {
        expect(styleOf(cyberpunk, '.reader__stage > .reader__zone')).toEqual({
            width: '100%',
            'min-height': 'calc(40vh / var(--ui-zoom, 1))',
            border: '0'
        });
        expect(styleOf(cyberpunk, '.reader__zone')).toMatchObject({ border: '1px dashed var(--line)' });
        expect(styleOf(cyberpunk, '.reader__zone')).not.toHaveProperty('background');
        expect(styleOf(cyberpunk, '.reader__zone')).not.toHaveProperty('background-color');
    });
});

describe('overflow of the reader stage', () => {
    it('clips horizontal overflow so page-turn slide animations do not open a horizontal scrollbar', () => {
        expect(styleOf(cyberpunk, '.reader__stage')).toMatchObject({ 'overflow-x': 'clip' });
    });
});
