import { EventEmitter } from 'node:events';
import { whenPageSettles, type LoadingContents } from '@main/services/pageSettled';

const PAGE = 'http://localhost:5173/';

function setup() {
    const emitter = new EventEmitter();
    const settled = vi.fn();
    void whenPageSettles(emitter as unknown as LoadingContents).then(settled);
    return { emitter, settled };
}

async function flush(): Promise<void> {
    await new Promise((resolve) => {
        setImmediate(resolve);
    });
}

describe('whenPageSettles', () => {
    it('waits while the page is loading', async () => {
        const { settled } = setup();
        await flush();
        expect(settled).not.toHaveBeenCalled();
    });

    it('is over when the page finishes loading', async () => {
        const { emitter, settled } = setup();
        emitter.emit('did-finish-load');
        await flush();
        expect(settled).toHaveBeenCalledTimes(1);
        expect(settled).toHaveBeenCalledWith(undefined);
    });

    it('is over when the page cannot be loaded, so what waits for it still starts', async () => {
        const { emitter, settled } = setup();
        emitter.emit('did-fail-load', {}, -102, 'ERR_CONNECTION_REFUSED', PAGE, true);
        await flush();
        expect(settled).toHaveBeenCalledTimes(1);
    });

    it('goes on waiting when only a frame inside the page fails', async () => {
        const { emitter, settled } = setup();
        emitter.emit('did-fail-load', {}, -102, 'ERR_CONNECTION_REFUSED', PAGE, false);
        await flush();
        expect(settled).not.toHaveBeenCalled();
        emitter.emit('did-finish-load');
        await flush();
        expect(settled).toHaveBeenCalledTimes(1);
    });

    it('is over when the process of the page is gone', async () => {
        const { emitter, settled } = setup();
        emitter.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 5 });
        await flush();
        expect(settled).toHaveBeenCalledTimes(1);
    });

    it('is over only once, however many times the page is loaded again', async () => {
        const { emitter, settled } = setup();
        emitter.emit('did-finish-load');
        emitter.emit('did-finish-load');
        emitter.emit('did-fail-load', {}, -3, 'ERR_ABORTED', PAGE, true);
        await flush();
        expect(settled).toHaveBeenCalledTimes(1);
    });
});
