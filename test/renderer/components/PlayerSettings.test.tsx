// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react';
import type { Mock } from 'vitest';
import userEvent from '@testing-library/user-event';
import { hasPlayerSettings, PlayerSettings, SUBTITLES_OFF, type SubtitleManagerSetting, type SubtitleOption } from '@renderer/components/PlayerSettings';
import type { SubtitleOffset } from '@renderer/hooks/useSubtitleOffset';
import type { SubtitleStyle } from '@renderer/hooks/useSubtitleStyle';

const OPTIONS: SubtitleOption[] = [
    { id: 'default', label: 'English' },
    { id: 'subtitle-Japanese', label: 'Japanese' }
];

function makeStyle(overrides: Partial<SubtitleStyle> = {}): SubtitleStyle {
    return { scale: 1, resize: vi.fn(), ...overrides };
}

function makeOffset(overrides: Partial<SubtitleOffset> = {}): SubtitleOffset {
    return {
        offset: 0,
        step: vi.fn(() => {
            return 0;
        }),
        reset: vi.fn(),
        ...overrides
    };
}

interface Props {
    open: boolean;
    selected: string | null;
    style: SubtitleStyle;
    offset?: SubtitleOffset;
    onOpenChange: Mock<(open: boolean) => void>;
    onSelectSubtitle: Mock<(id: string | null) => void>;
}

function setup(overrides: Partial<Props> = {}): Props {
    const props: Props = {
        open: true,
        selected: 'default',
        style: makeStyle(),
        offset: makeOffset(),
        onOpenChange: vi.fn<(open: boolean) => void>(),
        onSelectSubtitle: vi.fn<(id: string | null) => void>(),
        ...overrides
    };
    render(
        <PlayerSettings
            open={props.open}
            onOpenChange={props.onOpenChange}
            subtitles={OPTIONS}
            selectedSubtitle={props.selected}
            onSelectSubtitle={props.onSelectSubtitle}
            subtitleStyle={props.style}
            subtitleOffset={props.offset}
        />
    );
    return props;
}

describe('hasPlayerSettings', () => {
    it('is true when there are subtitles to set', () => {
        expect(hasPlayerSettings(OPTIONS)).toBe(true);
    });

    it('is false when there is nothing to set', () => {
        expect(hasPlayerSettings([])).toBe(false);
    });

    it('is true when there is the switch of the next episode, even with no subtitles', () => {
        expect(hasPlayerSettings([], { enabled: true, onToggle: vi.fn() })).toBe(true);
        expect(hasPlayerSettings(OPTIONS, { enabled: false, onToggle: vi.fn() })).toBe(true);
    });
});

const MANAGER: SubtitleManagerSetting = { loaded: true, hasSubtitles: true, checking: false, failure: null, onLoad: vi.fn(), onTranslate: vi.fn(), onGenerate: vi.fn(), onCheck: vi.fn() };

describe('hasPlayerSettings with the window of the subtitles', () => {
    it('is true when there is the window of the subtitles, even with no subtitles and no switch of the next episode', () => {
        expect(hasPlayerSettings([], undefined, MANAGER)).toBe(true);
        expect(hasPlayerSettings(OPTIONS, undefined, MANAGER)).toBe(true);
    });

    it('is still false when there is nothing at all', () => {
        expect(hasPlayerSettings([], undefined, undefined)).toBe(false);
    });
});

describe('PlayerSettings and the way into the window of the subtitles', () => {
    function setupManage(subtitles: SubtitleOption[] = OPTIONS, withWindow = true) {
        const onOpenChange = vi.fn<(open: boolean) => void>();
        const onManageSubtitles = vi.fn<() => void>();
        render(
            <PlayerSettings
                open
                onOpenChange={onOpenChange}
                subtitles={subtitles}
                selectedSubtitle="default"
                onSelectSubtitle={vi.fn()}
                subtitleStyle={makeStyle()}
                autoNext={{ enabled: true, onToggle: vi.fn() }}
                onManageSubtitles={withWindow ? onManageSubtitles : undefined}
            />
        );
        return { onOpenChange, onManageSubtitles };
    }

    it('has a button that opens it, in the panel of the settings, after the other settings', () => {
        setupManage();
        const panel = screen.getByRole('dialog', { name: 'Settings' });
        const button = within(panel).getByRole('button', { name: 'MANAGE SUBTITLES' });
        expect(button).toHaveClass('btn', 'btn--small');
        expect(panel.lastElementChild).toContainElement(button);
        expect(panel.lastElementChild).toHaveClass('player__setting');
    });

    it('closes the panel and opens the window when the button is pressed, once', async () => {
        const user = userEvent.setup();
        const { onOpenChange, onManageSubtitles } = setupManage();
        await user.click(screen.getByRole('button', { name: 'MANAGE SUBTITLES' }));
        expect(onOpenChange.mock.calls).toEqual([[false]]);
        expect(onManageSubtitles).toHaveBeenCalledTimes(1);
    });

    it('has no such button when there is no window to open', () => {
        setupManage(OPTIONS, false);
        expect(screen.queryByRole('button', { name: 'MANAGE SUBTITLES' })).not.toBeInTheDocument();
    });

    it('keeps the menu and the size of the subtitles in the panel, next to the button', () => {
        setupManage();
        const panel = screen.getByRole('dialog', { name: 'Settings' });
        expect(within(panel).getByRole('combobox', { name: 'Subtitles' })).toBeInTheDocument();
        expect(within(panel).getByRole('group', { name: 'Subtitle size' })).toHaveClass('player__size');
        expect(within(panel).getByRole('button', { name: 'Smaller subtitles' })).toHaveClass('player__button');
        expect(within(panel).getByRole('button', { name: 'MANAGE SUBTITLES' })).toBeInTheDocument();
    });

    it('has the button alone, with no menu and no size, when the episode has no subtitle', () => {
        setupManage([]);
        const panel = screen.getByRole('dialog', { name: 'Settings' });
        expect(within(panel).queryByRole('combobox', { name: 'Subtitles' })).not.toBeInTheDocument();
        expect(within(panel).queryByRole('group', { name: 'Subtitle size' })).not.toBeInTheDocument();
        expect(within(panel).getByRole('button', { name: 'MANAGE SUBTITLES' })).toBeInTheDocument();
        expect(within(panel).getByRole('switch', { name: 'Next episode automatically' })).toBeInTheDocument();
    });
});

describe('PlayerSettings', () => {
    it('shows only the gear while closed', () => {
        setup({ open: false });
        expect(screen.getByRole('button', { name: 'Settings' })).toHaveAttribute('aria-expanded', 'false');
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('asks to open and to close with the gear', async () => {
        const user = userEvent.setup();
        const closed = setup({ open: false });
        await user.click(screen.getByRole('button', { name: 'Settings' }));
        expect(closed.onOpenChange).toHaveBeenCalledTimes(1);
        expect(closed.onOpenChange).toHaveBeenCalledWith(true);
    });

    it('asks to close with the gear when it is open, with Escape and with a click outside', async () => {
        const user = userEvent.setup();
        const { onOpenChange } = setup();
        expect(screen.getByRole('button', { name: 'Settings' })).toHaveAttribute('aria-expanded', 'true');
        await user.click(screen.getByRole('button', { name: 'Settings' }));
        expect(onOpenChange).toHaveBeenLastCalledWith(false);
        await user.keyboard('{Escape}');
        expect(onOpenChange).toHaveBeenCalledTimes(2);
        await user.click(document.body);
        expect(onOpenChange).toHaveBeenCalledTimes(3);
        expect(onOpenChange).toHaveBeenLastCalledWith(false);
    });

    it('does not close with other keys or with a click inside the panel', async () => {
        const user = userEvent.setup();
        const { onOpenChange } = setup();
        await user.keyboard('a');
        await user.click(screen.getByText('Subtitle size'));
        expect(onOpenChange).not.toHaveBeenCalled();
    });

    it('does not listen to the keyboard or the mouse while closed', async () => {
        const user = userEvent.setup();
        const { onOpenChange } = setup({ open: false });
        await user.keyboard('{Escape}');
        await user.click(document.body);
        expect(onOpenChange).not.toHaveBeenCalled();
    });

    it('lists the subtitles with the option to turn them off, and tells the choice', async () => {
        const user = userEvent.setup();
        const { onSelectSubtitle } = setup();
        const select = within(screen.getByRole('dialog', { name: 'Settings' })).getByRole('combobox', { name: 'Subtitles' });
        expect(select).toHaveValue('default');
        expect(
            within(select)
                .getAllByRole('option')
                .map((option) => {
                    return [option.getAttribute('value'), option.textContent];
                })
        ).toEqual([
            [SUBTITLES_OFF, 'Off'],
            ['default', 'English'],
            ['subtitle-Japanese', 'Japanese']
        ]);
        await user.selectOptions(select, 'subtitle-Japanese');
        expect(onSelectSubtitle).toHaveBeenLastCalledWith('subtitle-Japanese');
        await user.selectOptions(select, SUBTITLES_OFF);
        expect(onSelectSubtitle).toHaveBeenLastCalledWith(null);
    });

    it('shows "off" when no subtitle is selected', () => {
        setup({ selected: null });
        expect(screen.getByRole('combobox', { name: 'Subtitles' })).toHaveValue(SUBTITLES_OFF);
    });

    it('shows the size and asks for a step bigger or smaller', async () => {
        const user = userEvent.setup();
        const resize = vi.fn();
        setup({ style: makeStyle({ scale: 1.5, resize }) });
        expect(within(screen.getByRole('group', { name: 'Subtitle size' })).getByText('150%')).toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'Larger subtitles' }));
        expect(resize).toHaveBeenLastCalledWith(1);
        await user.click(screen.getByRole('button', { name: 'Smaller subtitles' }));
        expect(resize).toHaveBeenLastCalledWith(-1);
        expect(resize).toHaveBeenCalledTimes(2);
    });

    it('turns off the button of a size that cannot go further', () => {
        setup({ style: makeStyle({ scale: 0.5 }) });
        expect(screen.getByRole('button', { name: 'Smaller subtitles' })).toBeDisabled();
        expect(screen.getByRole('button', { name: 'Larger subtitles' })).toBeEnabled();
    });

    it('turns off the larger button at the largest size', () => {
        setup({ style: makeStyle({ scale: 3 }) });
        expect(screen.getByRole('button', { name: 'Larger subtitles' })).toBeDisabled();
        expect(screen.getByRole('button', { name: 'Smaller subtitles' })).toBeEnabled();
    });

    it('draws the gear as its icon, hidden from the screen readers', () => {
        setup({ open: false });
        const icon = screen.getByRole('button', { name: 'Settings' }).querySelector('.player__icon');
        expect(icon).toHaveClass('player__icon', 'player__icon--settings');
        expect(icon).toHaveAttribute('aria-hidden', 'true');
        expect(icon).toHaveTextContent('⚙');
    });

    it('has no switch of the next episode when the player has none', () => {
        setup();
        expect(screen.queryByRole('switch', { name: 'Next episode automatically' })).not.toBeInTheDocument();
    });

    it('has no color and no background control', () => {
        setup();
        expect(screen.queryByRole('combobox', { name: 'Subtitle color' })).not.toBeInTheDocument();
        expect(screen.queryByRole('combobox', { name: 'Subtitle background' })).not.toBeInTheDocument();
    });

    it('shows the subtitle timing control and delegates earlier, later, and reset clicks', async () => {
        const user = userEvent.setup();
        const step = vi.fn(() => {
            return 0.2;
        });
        const reset = vi.fn();
        setup({ offset: makeOffset({ offset: 0.2, step, reset }) });
        const group = screen.getByRole('group', { name: 'Subtitle timing' });
        expect(within(group).getByText('+0.2s')).toHaveClass('player__time');
        await user.click(within(group).getByRole('button', { name: 'Show subtitles later' }));
        await user.click(within(group).getByRole('button', { name: 'Show subtitles earlier' }));
        await user.click(within(group).getByRole('button', { name: 'Reset subtitle timing' }));
        expect(step.mock.calls).toEqual([[1], [-1]]);
        expect(reset).toHaveBeenCalledTimes(1);
    });

    it('disables the subtitle timing buttons when subtitles are turned off', () => {
        setup({ selected: null, offset: makeOffset({ offset: 0.5 }) });
        const group = screen.getByRole('group', { name: 'Subtitle timing' });
        expect(within(group).getByRole('button', { name: 'Show subtitles earlier' })).toBeDisabled();
        expect(within(group).getByRole('button', { name: 'Show subtitles later' })).toBeDisabled();
        expect(within(group).getByRole('button', { name: 'Reset subtitle timing' })).toBeDisabled();
    });

    it('hides the subtitle timing control when subtitleOffset is not provided', () => {
        setup({ offset: undefined });
        expect(screen.queryByRole('group', { name: 'Subtitle timing' })).not.toBeInTheDocument();
    });
});

describe('PlayerSettings: the next episode that starts by itself', () => {
    function renderWith(enabled: boolean, subtitles: SubtitleOption[] = OPTIONS) {
        const onToggle = vi.fn();
        render(
            <PlayerSettings
                open
                onOpenChange={vi.fn()}
                subtitles={subtitles}
                selectedSubtitle="default"
                onSelectSubtitle={vi.fn()}
                subtitleStyle={makeStyle()}
                autoNext={{ enabled, onToggle }}
            />
        );
        return { onToggle };
    }

    it.each([true, false])('shows the switch first, on or off as it is (%s), with its label', (enabled) => {
        renderWith(enabled);
        const dialog = screen.getByRole('dialog', { name: 'Settings' });
        const toggle = within(dialog).getByRole('switch', { name: 'Next episode automatically' });
        expect(toggle).toHaveClass('player__switch');
        expect(toggle).toHaveProperty('checked', enabled);
        expect(dialog.querySelector('.player__setting')).toHaveTextContent('Next episode automatically');
    });

    it('asks to turn it on or off when it is clicked', async () => {
        const user = userEvent.setup();
        const { onToggle } = renderWith(true);
        await user.click(screen.getByRole('switch', { name: 'Next episode automatically' }));
        expect(onToggle).toHaveBeenCalledTimes(1);
    });

    it('shows only the switch when there are no subtitles', () => {
        render(
            <PlayerSettings
                open
                onOpenChange={vi.fn()}
                subtitles={[]}
                selectedSubtitle="default"
                onSelectSubtitle={vi.fn()}
                subtitleStyle={makeStyle()}
                subtitleOffset={makeOffset()}
                autoNext={{ enabled: true, onToggle: vi.fn() }}
            />
        );
        expect(screen.getByRole('switch', { name: 'Next episode automatically' })).toBeInTheDocument();
        expect(screen.queryByRole('combobox', { name: 'Subtitles' })).not.toBeInTheDocument();
        expect(screen.queryByRole('group', { name: 'Subtitle size' })).not.toBeInTheDocument();
        expect(screen.queryByRole('group', { name: 'Subtitle timing' })).not.toBeInTheDocument();
    });
});

