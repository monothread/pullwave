// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { PICTURE_RETRY_MS, useRetriedPicture } from '@renderer/hooks/useRetriedPicture';

const COVER = 'https://s4.anilist.co/cover/naruto.jpg';
const OTHER = 'https://s4.anilist.co/cover/bleach.jpg';

function setup(url: string | null = COVER) {
    const onBroken = vi.fn();
    const view = renderHook(
        (props: { url: string | null }) => {
            return useRetriedPicture(props.url, onBroken);
        },
        { initialProps: { url } }
    );
    const fail = (): void => {
        act(() => {
            view.result.current.onError();
        });
    };
    const wait = (milliseconds: number): void => {
        act(() => {
            vi.advanceTimersByTime(milliseconds);
        });
    };
    return { ...view, onBroken, fail, wait };
}

beforeEach(() => {
    vi.useFakeTimers();
});

afterEach(() => {
    vi.useRealTimers();
});

describe('useRetriedPicture', () => {
    it('shows the picture from the start, and none without an address', () => {
        expect(setup().result.current.visible).toBe(true);
        expect(setup(null).result.current.visible).toBe(false);
    });

    it('takes the picture off when it fails and puts it back, once, after the wait', () => {
        const { result, fail, wait, onBroken } = setup();
        fail();
        expect(result.current.visible).toBe(false);
        wait(PICTURE_RETRY_MS - 1);
        expect(result.current.visible).toBe(false);
        wait(1);
        expect(result.current.visible).toBe(true);
        expect(onBroken).not.toHaveBeenCalled();
    });

    it('gives up and tells it when the picture fails again', () => {
        const { result, fail, wait, onBroken } = setup();
        fail();
        wait(PICTURE_RETRY_MS);
        fail();
        expect(result.current.visible).toBe(false);
        expect(onBroken).toHaveBeenCalledTimes(1);
        expect(onBroken).toHaveBeenCalledWith();
        wait(PICTURE_RETRY_MS * 4);
        expect(result.current.visible).toBe(false);
        expect(onBroken).toHaveBeenCalledTimes(1);
    });

    it('starts again with another address, and drops the wait of the one before', () => {
        const { result, rerender, fail, wait, onBroken } = setup();
        fail();
        rerender({ url: OTHER });
        expect(result.current.visible).toBe(true);
        wait(PICTURE_RETRY_MS);
        fail();
        expect(result.current.visible).toBe(false);
        expect(onBroken).not.toHaveBeenCalled();
        wait(PICTURE_RETRY_MS);
        expect(result.current.visible).toBe(true);
    });

    it('does nothing when told of a failure without an address', () => {
        const { result, fail, wait, onBroken } = setup(null);
        fail();
        wait(PICTURE_RETRY_MS);
        expect(result.current.visible).toBe(false);
        expect(onBroken).not.toHaveBeenCalled();
    });

    it('leaves no timer behind when it is taken off the page', () => {
        const { unmount, fail } = setup();
        fail();
        expect(vi.getTimerCount()).toBe(1);
        unmount();
        expect(vi.getTimerCount()).toBe(0);
    });
});
