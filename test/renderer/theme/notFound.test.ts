import { readStylesheet, styleOf } from '../../helpers/cssRules';

const cyberpunk = readStylesheet('cyberpunk.css');
const consoleLayer = readStylesheet('console.css');

describe('the lens of a search that found nothing (D-197)', () => {
    it('lays the lens over the words, quiet and centred, as the empty screens are', () => {
        expect(styleOf(cyberpunk, '.not-found')).toMatchObject({ display: 'flex', 'flex-direction': 'column', 'align-items': 'center', gap: '14px', padding: '32px 0', color: 'var(--muted)', 'text-align': 'center', 'letter-spacing': '2px' });
        expect(styleOf(cyberpunk, '.not-found__stage')).toEqual({ position: 'relative', width: '168px', height: '92px' });
    });

    it('shows the lens, the rows and the cross at once and keeps them still, with no loop', () => {
        ['.not-found__lens', '.not-found__rows span', '.not-found__cross', '.not-found__text', '.not-found--small .not-found__lens', '.not-found--tiny .not-found__lens'].forEach((selector) => {
            expect(styleOf(cyberpunk, selector).animation, selector).toBeUndefined();
            expect(styleOf(cyberpunk, selector)['animation-name'], selector).toBeUndefined();
        });
        expect(cyberpunk.atRules.filter((block) => { return block.prelude.startsWith('@keyframes not-found'); })).toEqual([]);
    });

    it('draws the red cross whole and the words in full, from the start', () => {
        expect(styleOf(cyberpunk, '.not-found__cross')).toEqual({ stroke: 'var(--red)', 'stroke-width': '5', 'stroke-linecap': 'round' });
        expect(styleOf(cyberpunk, '.not-found__text')).toEqual({ position: 'relative', margin: '0' });
        expect(cyberpunk.rules.filter((rule) => { return rule.selector.includes('not-found__burst'); })).toEqual([]);
    });

    it('draws a smaller lens beside the words in a window, and only the lens in a dropdown', () => {
        expect(styleOf(cyberpunk, '.not-found--small')).toMatchObject({ 'flex-direction': 'row', padding: '16px 0' });
        expect(styleOf(cyberpunk, '.not-found--small .not-found__lens')).toEqual({ width: '32px', height: '32px', margin: '-18px 0 0 -16px' });
        expect(styleOf(cyberpunk, '.not-found--tiny .not-found__rows')).toEqual({ display: 'none' });
        expect(styleOf(cyberpunk, '.not-found--tiny .not-found__lens')).toEqual({ width: '18px', height: '18px', margin: '-9px 0 0 -9px' });
        expect(styleOf(cyberpunk, '.logs__screen > .not-found')).toEqual({ margin: 'auto' });
    });

    it('makes the lens and the cross glow in no theme: nothing in it is filtered', () => {
        expect(styleOf(cyberpunk, '.not-found')['--not-found-lens-glow']).toBeUndefined();
        expect(styleOf(cyberpunk, '.not-found__lens svg')).toEqual({ display: 'block', width: '100%', height: '100%', overflow: 'visible' });
        expect(styleOf(consoleLayer, ":root[data-theme-style='flat'] .not-found")).toEqual({});
    });

    it('keeps the ring of the empty screens away from it, and has no version for reduced motion', () => {
        expect(cyberpunk.rules.some((rule) => { return rule.selector.includes('.not-found') && rule.selector.includes('.empty'); })).toBe(false);
        [cyberpunk, consoleLayer].forEach((sheet) => {
            expect(sheet.rules.some((rule) => { return rule.media?.includes('prefers-reduced-motion') === true && rule.selector.includes('not-found'); })).toBe(false);
        });
    });
});
