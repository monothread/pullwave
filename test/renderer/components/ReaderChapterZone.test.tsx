// @vitest-environment jsdom
import { createRef } from 'react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEFAULT_SETTINGS } from '@shared/constants';
import { ReaderChapterZone } from '@renderer/components/ReaderChapterZone';
import { useAppStore } from '@renderer/store/appStore';

const initialApp = useAppStore.getState();

beforeEach(() => {
    useAppStore.setState({ ...initialApp, settings: DEFAULT_SETTINGS });
});

function zone(props: Partial<React.ComponentProps<typeof ReaderChapterZone>> = {}) {
    const onGo = vi.fn();
    const zoneRef = createRef<HTMLDivElement>();
    const view = render(<ReaderChapterZone edge="end" title="The Great Race" progress={0.4} automatic height={468} onGo={onGo} zoneRef={zoneRef} {...props} />);
    return { ...view, onGo, zoneRef };
}

describe('ReaderChapterZone the zone at the end', () => {
    it('says which chapter comes next, with a bar that shows how far the user is and a hint', () => {
        const { zoneRef } = zone();
        const region = screen.getByRole('region', { name: 'NEXT CHAPTER' });
        expect(region.className).toBe('reader__zone');
        expect(region).toHaveAttribute('data-testid', 'reader-zone-end');
        expect(region).toHaveStyle({ height: '468px' });
        expect(zoneRef.current).toBe(region);
        expect(within(region).getByText('The Great Race')).toBeInTheDocument();
        const bar = within(region).getByRole('progressbar', { name: 'Going to the other chapter' });
        expect(bar).toHaveAttribute('aria-valuenow', '40');
        expect(bar.firstElementChild).toHaveStyle({ width: '40%' });
        expect(bar.firstElementChild).toHaveClass('progress__bar');
        expect(within(region).getByText('Keep scrolling to go to the next chapter, or scroll back up to stay.')).toBeInTheDocument();
    });

    it('has a button that goes at once, which is the only way when the chapter does not switch by itself', async () => {
        const user = userEvent.setup();
        const { onGo, unmount } = zone();
        await user.click(screen.getByRole('button', { name: 'GO TO THE NEXT CHAPTER' }));
        expect(onGo).toHaveBeenCalledTimes(1);
        unmount();
        const manual = zone({ automatic: false });
        expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
        expect(screen.queryByText(/Keep scrolling/)).not.toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'GO TO THE NEXT CHAPTER' }));
        expect(manual.onGo).toHaveBeenCalledTimes(1);
    });

    it('rounds the progress for the screen readers and fills the bar with the exact one', () => {
        zone({ progress: 0.666 });
        const bar = screen.getByRole('progressbar');
        expect(bar).toHaveAttribute('aria-valuenow', '67');
        expect(bar.firstElementChild).toHaveStyle({ width: '66.60000000000001%' });
    });

    it('only says there is no next chapter when there is none, with no bar and no button', () => {
        zone({ title: null });
        expect(screen.getByText('This is the last chapter.')).toBeInTheDocument();
        expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
        expect(screen.queryByRole('button')).not.toBeInTheDocument();
    });
});

describe('ReaderChapterZone the zone at the start', () => {
    it('says which chapter comes before, and has its own hint and button', async () => {
        const user = userEvent.setup();
        const { onGo } = zone({ edge: 'start', title: 'Romance Dawn', progress: 1 });
        const region = screen.getByRole('region', { name: 'PREVIOUS CHAPTER' });
        expect(region.className).toBe('reader__zone');
        expect(region).toHaveAttribute('data-testid', 'reader-zone-start');
        expect(within(region).getByText('Romance Dawn')).toBeInTheDocument();
        expect(within(region).getByText('Keep scrolling up to go to the previous chapter, or scroll back down to stay.')).toBeInTheDocument();
        expect(within(region).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '100');
        await user.click(screen.getByRole('button', { name: 'GO TO THE PREVIOUS CHAPTER' }));
        expect(onGo).toHaveBeenCalledTimes(1);
    });

    it('only says there is no previous chapter when there is none', () => {
        zone({ edge: 'start', title: null });
        expect(screen.getByText('This is the first chapter.')).toBeInTheDocument();
        expect(screen.queryByRole('button')).not.toBeInTheDocument();
    });
});

describe('ReaderChapterZone in the language of the app', () => {
    it('speaks Portuguese', () => {
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, language: 'pt' } });
        zone();
        expect(screen.getByRole('region', { name: 'PRÓXIMO CAPÍTULO' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'IR PARA O PRÓXIMO CAPÍTULO' })).toBeInTheDocument();
    });
});

describe('ReaderChapterZone: the arrow and the shine', () => {
    it('beckons with an arrow down at the end and up at the start, hidden from the screen readers', () => {
        const { unmount } = zone();
        const down = screen.getByRole('region', { name: 'NEXT CHAPTER' }).querySelector('.reader__zone-arrow') as HTMLElement;
        expect(down).toHaveTextContent('↓');
        expect(down).toHaveAttribute('aria-hidden', 'true');
        unmount();
        zone({ edge: 'start' });
        const up = screen.getByRole('region', { name: 'PREVIOUS CHAPTER' }).querySelector('.reader__zone-arrow') as HTMLElement;
        expect(up).toHaveTextContent('↑');
        expect(up).toHaveAttribute('aria-hidden', 'true');
    });

    it('has no arrow where there is no chapter on the other side', () => {
        zone({ title: null });
        expect(document.querySelector('.reader__zone-arrow')).toBeNull();
    });

    it('fills the bar to the progress through the zone, with no mark of a shine when it is nearly full', () => {
        const { rerender, zoneRef } = zone({ progress: 0.94 });
        expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '94');
        expect(screen.getByRole('progressbar')).not.toHaveAttribute('data-full');
        rerender(<ReaderChapterZone edge="end" title="The Great Race" progress={1} automatic height={468} onGo={vi.fn()} zoneRef={zoneRef} />);
        expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '100');
        expect((screen.getByRole('progressbar').firstElementChild as HTMLElement).style.width).toBe('100%');
        expect(screen.getByRole('progressbar')).not.toHaveAttribute('data-full');
    });
});

describe('ReaderChapterZone in single page mode', () => {
    it('shows the next chapter with a horizontal arrow, no progress bar, no inline height and its page hint', async () => {
        const user = userEvent.setup();
        const { onGo } = zone({ mode: 'page', direction: 'ltr', height: undefined, zoneRef: undefined });
        const region = screen.getByRole('region', { name: 'NEXT CHAPTER' });
        expect(region).not.toHaveAttribute('style');
        expect(within(region).getByText('The Great Race')).toBeInTheDocument();
        const arrow = region.querySelector('.reader__zone-arrow') as HTMLElement;
        expect(arrow).toHaveTextContent('→');
        expect(arrow).toHaveAttribute('aria-hidden', 'true');
        expect(within(region).queryByRole('progressbar')).not.toBeInTheDocument();
        expect(within(region).getByText('Advance again to go to the next chapter, or go back to stay.')).toBeInTheDocument();
        await user.click(within(region).getByRole('button', { name: 'GO TO THE NEXT CHAPTER' }));
        expect(onGo).toHaveBeenCalledTimes(1);
    });

    it('shows the previous chapter with the arrow and hint matching the reading direction', () => {
        const { unmount } = zone({ edge: 'start', title: 'Romance Dawn', mode: 'page', direction: 'ltr', height: undefined, zoneRef: undefined });
        const startLtrArrow = screen.getByRole('region', { name: 'PREVIOUS CHAPTER' }).querySelector('.reader__zone-arrow') as HTMLElement;
        expect(startLtrArrow).toHaveTextContent('←');
        expect(startLtrArrow).toHaveAttribute('aria-hidden', 'true');
        expect(screen.getByText('Go back again to go to the previous chapter, or advance to stay.')).toBeInTheDocument();
        unmount();
        const { unmount: unmountRtlNext } = zone({ edge: 'end', mode: 'page', direction: 'rtl', height: undefined, zoneRef: undefined });
        expect(screen.getByRole('region', { name: 'NEXT CHAPTER' }).querySelector('.reader__zone-arrow')).toHaveTextContent('←');
        expect(screen.getByText('Advance again to go to the next chapter, or go back to stay.')).toBeInTheDocument();
        unmountRtlNext();
        zone({ edge: 'start', title: 'Romance Dawn', mode: 'page', direction: 'rtl', height: undefined, zoneRef: undefined });
        expect(screen.getByRole('region', { name: 'PREVIOUS CHAPTER' }).querySelector('.reader__zone-arrow')).toHaveTextContent('→');
        expect(screen.getByText('Go back again to go to the previous chapter, or advance to stay.')).toBeInTheDocument();
    });

    it('hides the page hint when automatic switching is off, and keeps only the button', async () => {
        const user = userEvent.setup();
        const { onGo, unmount } = zone({ mode: 'page', automatic: false, height: undefined, zoneRef: undefined });
        expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
        expect(screen.queryByText('Advance again to go to the next chapter, or go back to stay.')).not.toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'GO TO THE NEXT CHAPTER' }));
        expect(onGo).toHaveBeenCalledTimes(1);
        unmount();
        const previous = zone({ edge: 'start', title: 'Romance Dawn', mode: 'page', automatic: false, height: undefined, zoneRef: undefined });
        expect(screen.queryByText('Go back again to go to the previous chapter, or advance to stay.')).not.toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'GO TO THE PREVIOUS CHAPTER' }));
        expect(previous.onGo).toHaveBeenCalledTimes(1);
    });

    it('shows only the end message when there is no neighbouring chapter', () => {
        const { unmount } = zone({ edge: 'end', title: null, mode: 'page', height: undefined, zoneRef: undefined });
        expect(screen.getByText('This is the last chapter.')).toBeInTheDocument();
        expect(screen.queryByRole('button')).not.toBeInTheDocument();
        unmount();
        zone({ edge: 'start', title: null, mode: 'page', height: undefined, zoneRef: undefined });
        expect(screen.getByText('This is the first chapter.')).toBeInTheDocument();
        expect(screen.queryByRole('button')).not.toBeInTheDocument();
    });

    it('renders the Portuguese page hints', () => {
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, language: 'pt' } });
        const { unmount } = zone({ mode: 'page', height: undefined, zoneRef: undefined });
        expect(screen.getByText('Avance novamente para ir ao próximo capítulo, ou volte para ficar.')).toBeInTheDocument();
        unmount();
        zone({ edge: 'start', title: 'Romance Dawn', mode: 'page', height: undefined, zoneRef: undefined });
        expect(screen.getByText('Volte novamente para ir ao capítulo anterior, ou avance para ficar.')).toBeInTheDocument();
    });
});
