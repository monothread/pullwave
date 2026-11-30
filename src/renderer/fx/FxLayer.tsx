import { useEffect } from 'react';
import { useTranslator } from '../i18n/useTranslator';
import { playUiSound } from '../sound/uiSound';
import { useAppStore } from '../store/appStore';
import { useUiPrefsStore } from '../store/uiPrefsStore';
import { useFxStore } from './fxStore';
import { RUMBLE_DONE, rumbleGamepads } from './gamepadRumble';
import { isKonamiComplete, nextKonamiPosition } from './konami';

function soundsOn(): boolean {
    return useUiPrefsStore.getState().sounds;
}

export function FxLayer() {
    const t = useTranslator();
    const celebrations = useFxStore((state) => {
        return state.celebrations;
    });
    const failures = useFxStore((state) => {
        return state.failures;
    });

    useEffect(() => {
        if (celebrations === 0) {
            return;
        }
        rumbleGamepads(RUMBLE_DONE);
        if (soundsOn()) {
            playUiSound('done');
        }
    }, [celebrations]);

    useEffect(() => {
        if (failures > 0 && soundsOn()) {
            playUiSound('error');
        }
    }, [failures]);

    useEffect(() => {
        let position = 0;
        const onKeyDown = (event: KeyboardEvent): void => {
            if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLSelectElement) {
                return;
            }
            position = nextKonamiPosition(position, event.key);
            if (!isKonamiComplete(position)) {
                return;
            }
            position = 0;
            const on = useFxStore.getState().toggleRainbow();
            useFxStore.getState().dance();
            if (on) {
                useAppStore.getState().pushToast(t('fx.konami'));
            }
        };
        window.addEventListener('keydown', onKeyDown);
        return () => {
            window.removeEventListener('keydown', onKeyDown);
        };
    }, [t]);

    return null;
}
