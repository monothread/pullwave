import type { WebContents } from 'electron';

export type LoadingContents = Pick<WebContents, 'on' | 'once'>;

export function whenPageSettles(contents: LoadingContents): Promise<void> {
    return new Promise((resolve) => {
        contents.once('did-finish-load', () => {
            resolve();
        });
        contents.once('render-process-gone', () => {
            resolve();
        });
        contents.on('did-fail-load', (_event, _errorCode, _errorDescription, _validatedUrl, isMainFrame) => {
            if (isMainFrame) {
                resolve();
            }
        });
    });
}
