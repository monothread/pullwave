// @vitest-environment jsdom
import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEFAULT_SETTINGS } from '@shared/constants';
import { ReaderPagePicker } from '@renderer/components/ReaderPagePicker';
import { useAppStore } from '@renderer/store/appStore';

const initialApp = useAppStore.getState();

beforeEach(() => {
    useAppStore.setState({ ...initialApp, settings: DEFAULT_SETTINGS });
});

interface HarnessProps {
    initialPage?: number;
    total?: number;
    onSelectPage?: (page: number) => void;
}

function Harness({ initialPage = 0, total = 250, onSelectPage }: HarnessProps) {
    const [page, setPage] = useState(initialPage);
    const [open, setOpen] = useState(false);
    return (
        <div>
            <button type="button">Outside button</button>
            <ReaderPagePicker
                label={`${String(page + 1)} / ${String(total)}`}
                currentPage={page}
                total={total}
                open={open}
                onOpenChange={(next) => {
                    setOpen(next);
                }}
                onSelectPage={(target) => {
                    onSelectPage?.(target);
                    setPage(target);
                }}
            />
        </div>
    );
}

describe('ReaderPagePicker', () => {
    it('renders the current page indicator as a dialog trigger with accessible attributes', () => {
        render(<Harness initialPage={4} total={250} />);
        const trigger = screen.getByRole('button', { name: '5 / 250 — Go to page' });
        expect(trigger).toHaveClass('reader__page');
        expect(trigger).not.toHaveAttribute('aria-live');
        expect(trigger).toHaveAttribute('aria-expanded', 'false');
        expect(trigger).toHaveAttribute('aria-haspopup', 'dialog');
        const text = trigger.querySelector('.reader__page-text');
        expect(text).toHaveTextContent('5 / 250');
        expect(text).toHaveAttribute('aria-live', 'polite');
        expect(screen.queryByRole('dialog', { name: 'Go to page' })).not.toBeInTheDocument();
    });

    it('opens the popover with focused numeric input, slider, and quick jump buttons', async () => {
        const user = userEvent.setup();
        render(<Harness initialPage={9} total={250} />);
        await user.click(screen.getByRole('button', { name: '10 / 250 — Go to page' }));
        const dialog = screen.getByRole('dialog', { name: 'Go to page' });
        expect(dialog).toBeInTheDocument();
        expect(dialog).toHaveAttribute('aria-modal', 'false');
        const input = screen.getByLabelText('Page');
        expect(input).toHaveValue(10);
        expect(input).toHaveFocus();
        expect(screen.getByLabelText('Select page')).toHaveValue('10');
        expect(screen.getByText('Page 10 (4%)')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'GO' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'START' })).toBeEnabled();
        expect(screen.getByRole('button', { name: '−10' })).toBeEnabled();
        expect(screen.getByRole('button', { name: '+10' })).toBeEnabled();
        expect(screen.getByRole('button', { name: 'END' })).toBeEnabled();
    });

    it('submits valid numbers, clamps out-of-range and scientific values through GO, and ignores empty input', async () => {
        const user = userEvent.setup();
        const onSelectPage = vi.fn();
        render(<Harness initialPage={0} total={120} onSelectPage={onSelectPage} />);

        await user.click(screen.getByRole('button', { name: '1 / 120 — Go to page' }));
        await user.clear(screen.getByLabelText('Page'));
        await user.type(screen.getByLabelText('Page'), '42');
        await user.click(screen.getByRole('button', { name: 'GO' }));
        expect(onSelectPage).toHaveBeenLastCalledWith(41);
        expect(screen.queryByRole('dialog', { name: 'Go to page' })).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: '42 / 120 — Go to page' })).toHaveFocus();

        await user.click(screen.getByRole('button', { name: '42 / 120 — Go to page' }));
        fireEvent.change(screen.getByLabelText('Page'), { target: { value: '999' } });
        await user.click(screen.getByRole('button', { name: 'GO' }));
        expect(onSelectPage).toHaveBeenLastCalledWith(119);

        await user.click(screen.getByRole('button', { name: '120 / 120 — Go to page' }));
        fireEvent.change(screen.getByLabelText('Page'), { target: { value: '0' } });
        await user.click(screen.getByRole('button', { name: 'GO' }));
        expect(onSelectPage).toHaveBeenLastCalledWith(0);

        await user.click(screen.getByRole('button', { name: '1 / 120 — Go to page' }));
        fireEvent.change(screen.getByLabelText('Page'), { target: { value: '1e2' } });
        await user.click(screen.getByRole('button', { name: 'GO' }));
        expect(onSelectPage).toHaveBeenLastCalledWith(99);

        await user.click(screen.getByRole('button', { name: '100 / 120 — Go to page' }));
        fireEvent.change(screen.getByLabelText('Page'), { target: { value: '1e25' } });
        await user.click(screen.getByRole('button', { name: 'GO' }));
        expect(onSelectPage).toHaveBeenLastCalledWith(119);

        onSelectPage.mockClear();
        await user.click(screen.getByRole('button', { name: '120 / 120 — Go to page' }));
        await user.clear(screen.getByLabelText('Page'));
        expect(screen.getByLabelText('Select page')).toHaveValue('120');
        await user.click(screen.getByRole('button', { name: 'GO' }));
        expect(onSelectPage).not.toHaveBeenCalled();
    });

    it('updates only the preview while dragging, commits on pointer/key release without stealing focus, and ignores cancelled drags', async () => {
        const user = userEvent.setup();
        const onSelectPage = vi.fn();
        render(<Harness initialPage={0} total={201} onSelectPage={onSelectPage} />);

        await user.click(screen.getByRole('button', { name: '1 / 201 — Go to page' }));
        const slider = screen.getByLabelText('Select page');
        slider.focus();
        fireEvent.change(slider, { target: { value: '101' } });
        expect(onSelectPage).not.toHaveBeenCalled();
        expect(screen.getByLabelText('Page')).toHaveValue(101);
        expect(screen.getByText('Page 101 (50%)')).toBeInTheDocument();

        fireEvent.pointerUp(slider);
        expect(onSelectPage).toHaveBeenCalledTimes(1);
        expect(onSelectPage).toHaveBeenLastCalledWith(100);
        expect(slider).toHaveFocus();
        expect(screen.getByRole('dialog', { name: 'Go to page' })).toBeInTheDocument();

        fireEvent.pointerUp(slider);
        expect(onSelectPage).toHaveBeenCalledTimes(1);

        fireEvent.change(slider, { target: { value: '120' } });
        fireEvent.pointerCancel(slider);
        fireEvent.keyUp(slider, { key: 'Shift' });
        expect(onSelectPage).toHaveBeenCalledTimes(1);

        fireEvent.change(slider, { target: { value: '151' } });
        fireEvent.keyUp(slider, { key: 'Escape' });
        fireEvent.keyUp(slider, { key: 'Enter' });
        expect(onSelectPage).toHaveBeenCalledTimes(1);
        fireEvent.keyUp(slider, { key: 'ArrowRight' });
        expect(onSelectPage).toHaveBeenCalledTimes(2);
        expect(onSelectPage).toHaveBeenLastCalledWith(150);
        expect(slider).toHaveFocus();
    });

    it('handles quick jump buttons without stealing focus from relative jump buttons', async () => {
        const user = userEvent.setup();
        const onSelectPage = vi.fn();
        render(<Harness initialPage={5} total={25} onSelectPage={onSelectPage} />);

        await user.click(screen.getByRole('button', { name: '6 / 25 — Go to page' }));
        const forward = screen.getByRole('button', { name: '+10' });
        await user.click(forward);
        expect(onSelectPage).toHaveBeenLastCalledWith(15);
        expect(forward).toHaveFocus();
        expect(screen.getByRole('dialog', { name: 'Go to page' })).toBeInTheDocument();
        expect(screen.getByLabelText('Page')).toHaveValue(16);

        const back = screen.getByRole('button', { name: '−10' });
        await user.click(back);
        expect(onSelectPage).toHaveBeenLastCalledWith(5);
        expect(back).toHaveFocus();
        expect(screen.getByLabelText('Page')).toHaveValue(6);

        await user.click(screen.getByRole('button', { name: 'END' }));
        expect(onSelectPage).toHaveBeenLastCalledWith(24);
        expect(screen.queryByRole('dialog', { name: 'Go to page' })).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: '25 / 25 — Go to page' })).toHaveFocus();

        await user.click(screen.getByRole('button', { name: '25 / 25 — Go to page' }));
        expect(screen.getByRole('button', { name: '+10' })).toBeDisabled();
        expect(screen.getByRole('button', { name: 'END' })).toBeDisabled();

        await user.click(screen.getByRole('button', { name: 'START' }));
        expect(onSelectPage).toHaveBeenLastCalledWith(0);
        expect(screen.queryByRole('dialog', { name: 'Go to page' })).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: '1 / 25 — Go to page' })).toHaveFocus();
    });

    it('disables the slider and quick jump buttons when the chapter has only one page', async () => {
        const user = userEvent.setup();
        render(<Harness initialPage={0} total={1} />);
        await user.click(screen.getByRole('button', { name: '1 / 1 — Go to page' }));
        expect(screen.getByLabelText('Select page')).toBeDisabled();
        expect(screen.getByText('Page 1 (100%)')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'START' })).toBeDisabled();
        expect(screen.getByRole('button', { name: '−10' })).toBeDisabled();
        expect(screen.getByRole('button', { name: '+10' })).toBeDisabled();
        expect(screen.getByRole('button', { name: 'END' })).toBeDisabled();
    });

    it('closes on Escape and outside click without committing an uncommitted slider preview', async () => {
        const user = userEvent.setup();
        const onSelectPage = vi.fn();
        render(<Harness initialPage={3} total={100} onSelectPage={onSelectPage} />);

        const trigger = screen.getByRole('button', { name: '4 / 100 — Go to page' });
        await user.click(trigger);
        fireEvent.change(screen.getByLabelText('Select page'), { target: { value: '80' } });
        fireEvent.keyDown(screen.getByRole('dialog', { name: 'Go to page' }), { key: 'Escape' });
        expect(onSelectPage).not.toHaveBeenCalled();
        expect(screen.queryByRole('dialog', { name: 'Go to page' })).not.toBeInTheDocument();
        expect(trigger).toHaveFocus();

        await user.click(trigger);
        expect(screen.getByLabelText('Page')).toHaveValue(4);
        fireEvent.change(screen.getByLabelText('Select page'), { target: { value: '60' } });
        await user.click(screen.getByRole('button', { name: 'Outside button' }));
        expect(onSelectPage).not.toHaveBeenCalled();
        expect(screen.queryByRole('dialog', { name: 'Go to page' })).not.toBeInTheDocument();
    });

    it('translates labels into the configured app language', async () => {
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, language: 'pt' } });
        const user = userEvent.setup();
        render(<Harness initialPage={0} total={10} />);
        await user.click(screen.getByRole('button', { name: '1 / 10 — Ir para a página' }));
        expect(screen.getByRole('dialog', { name: 'Ir para a página' })).toBeInTheDocument();
        expect(screen.getByLabelText('Página')).toBeInTheDocument();
        expect(screen.getByLabelText('Selecionar página')).toBeInTheDocument();
        expect(screen.getByText('Página 1 (0%)')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'IR' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'INÍCIO' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'FIM' })).toBeInTheDocument();
    });
});
