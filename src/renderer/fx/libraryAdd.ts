import { playUiSound } from '../sound/uiSound';
import { useUiPrefsStore } from '../store/uiPrefsStore';
import { useFxStore } from './fxStore';

export function celebrateLibraryAdd(): void {
    if (useUiPrefsStore.getState().sounds) {
        playUiSound('add');
    }
    useFxStore.getState().dance();
}
