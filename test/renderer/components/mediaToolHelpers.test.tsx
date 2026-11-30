// @vitest-environment jsdom
import { act, render, renderHook, screen } from '@testing-library/react';
import type { DragEvent } from 'react';
import { carriesFiles, PercentProgressBar, useFileDrop } from '@renderer/components/mediaToolHelpers';

interface FakeDrag {
    event: DragEvent<HTMLElement>;
    preventDefault: ReturnType<typeof vi.fn>;
    dataTransfer: { types: string[]; files: File[]; dropEffect: string };
}

function fakeDrag(types: string[], files: File[] = [], relatedTarget: Node | null = null, currentTarget: HTMLElement = document.createElement('div')): FakeDrag {
    const preventDefault = vi.fn();
    const dataTransfer = { types, files, dropEffect: 'move' };
    const event = { preventDefault, dataTransfer, relatedTarget, currentTarget } as unknown as DragEvent<HTMLElement>;
    return { event, preventDefault, dataTransfer };
}

const FILE = new File(['a'], 'a.mp4', { type: 'video/mp4' });

describe('PercentProgressBar', () => {
    it('draws the track and the bar as wide as the percent, with the rounded value and the label for a screen reader', () => {
        render(<PercentProgressBar percent={42.6} label="Cutting part 1" />);
        const bar = screen.getByRole('progressbar', { name: 'Cutting part 1' });
        expect(bar.className).toBe('progress');
        expect([bar.getAttribute('aria-valuemin'), bar.getAttribute('aria-valuemax'), bar.getAttribute('aria-valuenow')]).toEqual(['0', '100', '43']);
        const fill = bar.firstElementChild as HTMLElement;
        expect(fill.className).toBe('progress__bar');
        expect(fill.getAttribute('style')).toBe('width: 42.6%;');
    });

    it('takes a new percent at once, with no smoothing of its own', () => {
        const { rerender } = render(<PercentProgressBar percent={10} label="Converting" />);
        rerender(<PercentProgressBar percent={80} label="Converting" />);
        const bar = screen.getByRole('progressbar', { name: 'Converting' });
        expect(bar.getAttribute('aria-valuenow')).toBe('80');
        expect((bar.firstElementChild as HTMLElement).style.width).toBe('80%');
    });
});

describe('carriesFiles', () => {
    it('is true only when what is dragged has files', () => {
        expect(carriesFiles({ dataTransfer: { types: ['Files'] } })).toBe(true);
        expect(carriesFiles({ dataTransfer: { types: ['text/plain', 'Files'] } })).toBe(true);
        expect(carriesFiles({ dataTransfer: { types: ['text/plain'] } })).toBe(false);
        expect(carriesFiles({ dataTransfer: null })).toBe(false);
    });
});

describe('useFileDrop', () => {
    it('starts with nothing dragged over it', () => {
        const { result } = renderHook(() => {
            return useFileDrop(false, vi.fn());
        });
        expect(result.current.dragging).toBe(false);
    });

    it('marks a drag of files that comes in, and ignores a drag of anything else', () => {
        const { result } = renderHook(() => {
            return useFileDrop(false, vi.fn());
        });
        const text = fakeDrag(['text/plain']);
        act(() => {
            result.current.onDragEnter(text.event);
        });
        expect(text.preventDefault).not.toHaveBeenCalled();
        expect(result.current.dragging).toBe(false);
        const files = fakeDrag(['Files']);
        act(() => {
            result.current.onDragEnter(files.event);
        });
        expect(files.preventDefault).toHaveBeenCalledTimes(1);
        expect(result.current.dragging).toBe(true);
    });

    it.each([
        [false, 'copy'],
        [true, 'none']
    ])('says a drop is a copy, or none while busy (busy %s gives %s)', (busy, effect) => {
        const { result } = renderHook(() => {
            return useFileDrop(busy, vi.fn());
        });
        const files = fakeDrag(['Files']);
        act(() => {
            result.current.onDragOver(files.event);
        });
        expect(files.preventDefault).toHaveBeenCalledTimes(1);
        expect(files.dataTransfer.dropEffect).toBe(effect);
        const text = fakeDrag(['text/plain']);
        act(() => {
            result.current.onDragOver(text.event);
        });
        expect(text.preventDefault).not.toHaveBeenCalled();
        expect(text.dataTransfer.dropEffect).toBe('move');
    });

    it('stops marking the drag when it leaves the box, and not when it goes into a child of the box', () => {
        const { result } = renderHook(() => {
            return useFileDrop(false, vi.fn());
        });
        const box = document.createElement('div');
        const child = document.createElement('span');
        box.append(child);
        act(() => {
            result.current.onDragEnter(fakeDrag(['Files']).event);
        });
        act(() => {
            result.current.onDragLeave(fakeDrag(['Files'], [], child, box).event);
        });
        expect(result.current.dragging).toBe(true);
        act(() => {
            result.current.onDragLeave(fakeDrag(['text/plain'], [], null, box).event);
        });
        expect(result.current.dragging).toBe(true);
        act(() => {
            result.current.onDragLeave(fakeDrag(['Files'], [], null, box).event);
        });
        expect(result.current.dragging).toBe(false);
    });

    it('hands the files dropped over and stops marking the drag', () => {
        const onFiles = vi.fn();
        const { result } = renderHook(() => {
            return useFileDrop(false, onFiles);
        });
        act(() => {
            result.current.onDragEnter(fakeDrag(['Files']).event);
        });
        const drop = fakeDrag(['Files'], [FILE]);
        act(() => {
            result.current.onDrop(drop.event);
        });
        expect(drop.preventDefault).toHaveBeenCalledTimes(1);
        expect(onFiles.mock.calls).toEqual([[[FILE]]]);
        expect(result.current.dragging).toBe(false);
    });

    it('takes no files while busy, nor a drop with no files, nor a drop of anything else', () => {
        const onFiles = vi.fn();
        const { result, rerender } = renderHook(
            ({ busy }: { busy: boolean }) => {
                return useFileDrop(busy, onFiles);
            },
            { initialProps: { busy: true } }
        );
        const busyDrop = fakeDrag(['Files'], [FILE]);
        act(() => {
            result.current.onDrop(busyDrop.event);
        });
        expect(busyDrop.preventDefault).toHaveBeenCalledTimes(1);
        rerender({ busy: false });
        const empty = fakeDrag(['Files'], []);
        act(() => {
            result.current.onDrop(empty.event);
        });
        expect(empty.preventDefault).toHaveBeenCalledTimes(1);
        const text = fakeDrag(['text/plain'], [FILE]);
        act(() => {
            result.current.onDrop(text.event);
        });
        expect(text.preventDefault).not.toHaveBeenCalled();
        expect(onFiles).not.toHaveBeenCalled();
    });

    it('keeps files dropped outside a box from opening in the window while it is used, and lets go of the window when it is gone', () => {
        const add = vi.spyOn(window, 'addEventListener');
        const remove = vi.spyOn(window, 'removeEventListener');
        const { unmount } = renderHook(() => {
            return useFileDrop(false, vi.fn());
        });
        const files = new Event('dragover', { cancelable: true });
        Object.defineProperty(files, 'dataTransfer', { value: { types: ['Files'] } });
        window.dispatchEvent(files);
        expect(files.defaultPrevented).toBe(true);
        const text = new Event('drop', { cancelable: true });
        Object.defineProperty(text, 'dataTransfer', { value: { types: ['text/plain'] } });
        window.dispatchEvent(text);
        expect(text.defaultPrevented).toBe(false);
        const added = add.mock.calls.filter(([type]) => {
            return type === 'dragover' || type === 'drop';
        });
        expect(added.map(([type]) => {
            return type;
        })).toEqual(['dragover', 'drop']);
        unmount();
        expect(remove.mock.calls.filter(([type]) => {
            return type === 'dragover' || type === 'drop';
        })).toEqual(added);
        add.mockRestore();
        remove.mockRestore();
    });
});
