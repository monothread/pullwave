import { readStylesheet, styleOf } from '../../helpers/cssRules';

const cyberpunk = readStylesheet('cyberpunk.css');
const consoleLayer = readStylesheet('console.css');
const funLayer = readStylesheet('bp-fun.css');
const library = readStylesheet('bp-library.css');

describe('the end of a list drawn a part at a time', () => {
    it('takes a line of the grid of its own, with no mark of a list item', () => {
        expect(styleOf(cyberpunk, '.list-more')).toEqual({ 'min-height': '1px', 'grid-column': '1 / -1', 'list-style': 'none' });
    });
});

describe('the spacer of a block of a long list that is not drawn', () => {
    it('takes a line of the grid of its own, with no mark, margin or padding', () => {
        expect(styleOf(cyberpunk, '.list-window__spacer')).toEqual({ 'grid-column': '1 / -1', 'list-style': 'none', margin: '0', padding: '0' });
    });
});

describe('a card of a long list drawn again after its block left the screen', () => {
    it('has nothing to replay: no rule of any sheet animates a card, an item of a list or a cover, or blurs a cover that loads', () => {
        [cyberpunk, consoleLayer, funLayer].forEach((sheet) => {
            expect(sheet.rules.filter((rule) => {
                return /cover-card|history__item|img\.cover|cover--loading/.test(rule.selector) && (rule.declarations.animation !== undefined || rule.declarations.filter !== undefined);
            }).map((rule) => {
                return rule.selector;
            })).toEqual([]);
        });
    });

    it('is animated by the sheet of the library only while it is pointed at, so a card that comes back does not play', () => {
        expect(library.rules.filter((rule) => {
            return rule.declarations.animation !== undefined;
        }).map((rule) => {
            return rule.selector;
        })).toEqual(['.cover-grid > .cover-card:hover::before']);
    });

    it('needs no rule of its own, since a card drawn again looks the same as one drawn for the first time', () => {
        [cyberpunk, consoleLayer, funLayer].forEach((sheet) => {
            expect(sheet.rules.filter((rule) => { return rule.selector.includes('data-window-back'); })).toEqual([]);
        });
    });
});
