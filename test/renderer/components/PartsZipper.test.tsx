// @vitest-environment jsdom
import { render } from '@testing-library/react';
import { createTranslator } from '@shared/i18n';
import type { DownloadPart } from '@shared/types';
import { PartsZipper } from '@renderer/components/PartsZipper';

const t = createTranslator('en');
const PARTS: DownloadPart[] = [
    { kind: 'video', percent: 100 },
    { kind: 'audio', percent: 40 }
];

function zipperOf(container: HTMLElement): HTMLElement {
    return container.querySelector<HTMLElement>('.zipper') as HTMLElement;
}

describe('PartsZipper', () => {
    it('shows the bar of each part with what it says to a screen reader, and nothing of a joining animation', () => {
        const { container } = render(<PartsZipper parts={PARTS} t={t} />);
        const box = zipperOf(container);
        expect(box.className).toBe('zipper');
        expect(box.getAttribute('data-testid')).toBe('parts-zipper');
        expect(box.getAttribute('data-zip')).toBeNull();
        expect(box.getAttribute('style')).toBeNull();
        expect(box.querySelectorAll('.job-part')).toHaveLength(2);
        expect(Array.from(box.querySelectorAll('.job-part [role="progressbar"]')).map((bar) => {
            return [bar.getAttribute('aria-label'), bar.getAttribute('aria-valuenow')];
        })).toEqual([['Download progress: VIDEO', '100'], ['Download progress: AUDIO', '40']]);
        expect(box.querySelector('.zipper__joined')).toBeNull();
        expect(box.querySelector('.zipper__pull')).toBeNull();
    });

    it('draws the bars of the banner in its own look, with its flow, and their words drawn', () => {
        const { container } = render(<PartsZipper parts={PARTS} t={t} barClassName="download-hero__bar" drawn />);
        expect(Array.from(container.querySelectorAll<HTMLElement>('.job-part [role="progressbar"]')).map((bar) => {
            return [bar.className, (bar.firstElementChild as HTMLElement).style.animationDuration];
        })).toEqual([['progress download-hero__bar', ''], ['progress download-hero__bar', '']]);
        expect(Array.from(container.querySelectorAll('.job-part__name')).map((name) => {
            return name.getAttribute('data-text');
        })).toEqual(['VIDEO', 'AUDIO']);
        expect(container.querySelector('.zipper__joined')).toBeNull();
    });

    it('draws the plain bars of the parts with no words drawn when it is not on the banner', () => {
        const { container } = render(<PartsZipper parts={PARTS} t={t} />);
        expect(Array.from(container.querySelectorAll<HTMLElement>('.job-part [role="progressbar"]')).map((bar) => {
            return [bar.className, (bar.firstElementChild as HTMLElement).style.animationDuration];
        })).toEqual([['progress', ''], ['progress', '']]);
        expect(Array.from(container.querySelectorAll('.job-part__name')).map((name) => {
            return name.getAttribute('data-text');
        })).toEqual([null, null]);
    });
});
