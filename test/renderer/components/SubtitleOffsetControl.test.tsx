// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SubtitleOffsetControl } from '@renderer/components/SubtitleOffsetControl';
import { MAX_SUBTITLE_OFFSET, MIN_SUBTITLE_OFFSET } from '@renderer/components/subtitleOffset';
import type { SubtitleOffset } from '@renderer/hooks/useSubtitleOffset';

function setup(offset: number, disabled = false) {
    const step = vi.fn<(direction: 1 | -1) => number>(() => {
        return offset;
    });
    const reset = vi.fn<() => void>();
    const subtitleOffset: SubtitleOffset = { offset, step, reset };
    const view = render(
        <SubtitleOffsetControl
            subtitleOffset={subtitleOffset}
            disabled={disabled}
            groupClassName="the-group"
            buttonClassName="the-button"
            valueClassName="the-value"
        />
    );
    return { step, reset, ...view };
}

describe('SubtitleOffsetControl', () => {
    it('renders reset on the left followed by earlier, polite live value, and later controls in the given classes', () => {
        setup(0.2);
        const group = screen.getByRole('group', { name: 'Subtitle timing' });
        expect(group).toHaveClass('the-group');
        expect(
            Array.from(group.children).map((child) => {
                return [child.tagName, child.className, child.textContent];
            })
        ).toEqual([
            ['BUTTON', 'the-button', '↺'],
            ['BUTTON', 'the-button', '−'],
            ['SPAN', 'the-value', '+0.2s'],
            ['BUTTON', 'the-button', '+']
        ]);
        expect(screen.getByText('+0.2s')).toHaveAttribute('aria-live', 'polite');
        expect(screen.getByRole('button', { name: 'Show subtitles earlier' })).toBeEnabled();
        expect(screen.getByRole('button', { name: 'Show subtitles later' })).toBeEnabled();
        expect(screen.getByRole('button', { name: 'Reset subtitle timing' })).toBeEnabled();
    });

    it('renders negative non-boundary offsets with all buttons enabled', () => {
        setup(-0.4);
        expect(screen.getByRole('group', { name: 'Subtitle timing' })).toHaveTextContent('-0.4s');
        expect(screen.getByRole('button', { name: 'Show subtitles earlier' })).toBeEnabled();
        expect(screen.getByRole('button', { name: 'Show subtitles later' })).toBeEnabled();
        expect(screen.getByRole('button', { name: 'Reset subtitle timing' })).toBeEnabled();
    });

    it('steps earlier, steps later, and resets on click while keeping focus inside the control', async () => {
        const user = userEvent.setup();
        const { step, reset } = setup(0.3);
        await user.click(screen.getByRole('button', { name: 'Show subtitles earlier' }));
        await user.click(screen.getByRole('button', { name: 'Show subtitles later' }));
        await user.click(screen.getByRole('button', { name: 'Reset subtitle timing' }));
        expect(step.mock.calls).toEqual([[-1], [1]]);
        expect(reset).toHaveBeenCalledTimes(1);
        expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Show subtitles earlier' }));
    });

    it('moves focus to the opposite step button when reaching a limit', async () => {
        const user = userEvent.setup();
        const first = setup(MIN_SUBTITLE_OFFSET + 0.1);
        await user.click(screen.getByRole('button', { name: 'Show subtitles earlier' }));
        expect(first.step.mock.calls).toEqual([[-1]]);
        expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Show subtitles later' }));
        first.unmount();

        const second = setup(MAX_SUBTITLE_OFFSET - 0.1);
        await user.click(screen.getByRole('button', { name: 'Show subtitles later' }));
        expect(second.step.mock.calls).toEqual([[1]]);
        expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Show subtitles earlier' }));
    });

    it('disables reset when the offset is zero', async () => {
        const user = userEvent.setup();
        const { reset } = setup(0);
        expect(screen.getByRole('group', { name: 'Subtitle timing' })).toHaveTextContent('0.0s');
        const resetButton = screen.getByRole('button', { name: 'Reset subtitle timing' });
        expect(resetButton).toBeDisabled();
        await user.click(resetButton);
        expect(reset).not.toHaveBeenCalled();
    });

    it('disables earlier at the minimum limit and later at the maximum limit without calling step', async () => {
        const user = userEvent.setup();
        const atMin = setup(MIN_SUBTITLE_OFFSET);
        expect(screen.getByRole('group', { name: 'Subtitle timing' })).toHaveTextContent('-60.0s');
        const earlierAtMin = screen.getByRole('button', { name: 'Show subtitles earlier' });
        expect(earlierAtMin).toBeDisabled();
        expect(screen.getByRole('button', { name: 'Show subtitles later' })).toBeEnabled();
        expect(screen.getByRole('button', { name: 'Reset subtitle timing' })).toBeEnabled();
        await user.click(earlierAtMin);
        expect(atMin.step).not.toHaveBeenCalled();
        atMin.unmount();

        const atMax = setup(MAX_SUBTITLE_OFFSET);
        expect(screen.getByRole('group', { name: 'Subtitle timing' })).toHaveTextContent('+60.0s');
        const laterAtMax = screen.getByRole('button', { name: 'Show subtitles later' });
        expect(laterAtMax).toBeDisabled();
        expect(screen.getByRole('button', { name: 'Show subtitles earlier' })).toBeEnabled();
        expect(screen.getByRole('button', { name: 'Reset subtitle timing' })).toBeEnabled();
        await user.click(laterAtMax);
        expect(atMax.step).not.toHaveBeenCalled();
    });

    it('disables all buttons when disabled is true', async () => {
        const user = userEvent.setup();
        const { step, reset } = setup(0.5, true);
        const earlier = screen.getByRole('button', { name: 'Show subtitles earlier' });
        const later = screen.getByRole('button', { name: 'Show subtitles later' });
        const resetButton = screen.getByRole('button', { name: 'Reset subtitle timing' });
        expect(earlier).toBeDisabled();
        expect(later).toBeDisabled();
        expect(resetButton).toBeDisabled();
        await user.click(earlier);
        await user.click(later);
        await user.click(resetButton);
        expect(step).not.toHaveBeenCalled();
        expect(reset).not.toHaveBeenCalled();
    });
});
