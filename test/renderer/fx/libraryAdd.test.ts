// @vitest-environment jsdom
const { playUiSoundMock } = vi.hoisted(() => {
    return { playUiSoundMock: vi.fn() };
});
vi.mock('@renderer/sound/uiSound', () => {
    return { playUiSound: playUiSoundMock, setUiSoundVolume: vi.fn() };
});

import { useFxStore } from '@renderer/fx/fxStore';
import { celebrateLibraryAdd } from '@renderer/fx/libraryAdd';
import { useUiPrefsStore } from '@renderer/store/uiPrefsStore';

beforeEach(() => {
    playUiSoundMock.mockReset();
    useFxStore.setState({ celebrations: 0, failures: 0, dances: 0, rainbow: false });
    useUiPrefsStore.setState({ sounds: true });
    document.body.innerHTML = '';
});

describe('celebrateLibraryAdd', () => {
    it('plays the sound of an addition and makes the wave of the name dance once', () => {
        celebrateLibraryAdd();
        expect(playUiSoundMock.mock.calls).toEqual([['add']]);
        expect(useFxStore.getState()).toMatchObject({ dances: 1, celebrations: 0, failures: 0, rainbow: false });
    });

    it('still dances, quietly, while the sounds are off', () => {
        useUiPrefsStore.setState({ sounds: false });
        celebrateLibraryAdd();
        expect(playUiSoundMock).not.toHaveBeenCalled();
        expect(useFxStore.getState()).toMatchObject({ dances: 1, celebrations: 0, failures: 0, rainbow: false });
    });

    it('dances once more for every addition', () => {
        celebrateLibraryAdd();
        celebrateLibraryAdd();
        expect(playUiSoundMock.mock.calls).toEqual([['add'], ['add']]);
        expect(useFxStore.getState().dances).toBe(2);
    });

    it('puts nothing on the page: no cover flies to the menu', () => {
        document.body.innerHTML = '<nav class="sidenav"><button data-section-id="anime">ANIME</button></nav><div class="detail__art"><img class="cover" src="x.png" alt="" /></div>';
        const before = document.body.innerHTML;
        celebrateLibraryAdd();
        expect(document.body.innerHTML).toBe(before);
        expect(document.querySelector('.sidenav [data-section-id="anime"]')).not.toHaveClass('tab--pulse');
    });
});
