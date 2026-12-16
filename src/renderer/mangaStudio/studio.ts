import type { MangaStudioBridge, StudioTask, StudioValue } from '@shared/mangaStudio';
import type { Detection } from './pageRegions';
import { analyzePage, decodePage, letterPage, type PageRestorer } from './pageEditor';

export interface PageDetector {
    detect: (page: ImageBitmap) => Promise<Detection[]>;
}

export interface StudioModels {
    loadDetector: (model: Uint8Array) => Promise<PageDetector>;
    loadRestorer: (model: Uint8Array) => Promise<PageRestorer>;
}

async function withPage<T>(image: Uint8Array, work: (page: ImageBitmap) => Promise<T>): Promise<T> {
    const page = await decodePage(image);
    try {
        return await work(page);
    } finally {
        page.close();
    }
}

export function startStudio(bridge: MangaStudioBridge, models: StudioModels): void {
    let detector: PageDetector | null = null;
    let restorer: PageRestorer | null = null;

    async function perform(task: StudioTask): Promise<StudioValue> {
        switch (task.kind) {
            case 'load':
                detector = await models.loadDetector(task.detector);
                return null;
            case 'load-restorer':
                restorer = await models.loadRestorer(task.restorer);
                return null;
            case 'analyze':
                return withPage(task.image, async (page) => {
                    if (detector === null) {
                        throw new Error('The balloon detector is not loaded');
                    }
                    return analyzePage(page, await detector.detect(page), task.overArt);
                });
            case 'letter':
                return withPage(task.image, (page) => {
                    return letterPage(page, task.letterings, restorer);
                });
        }
    }

    bridge.onTask((task) => {
        perform(task).then(
            (value) => {
                bridge.reply({ id: task.id, ok: true, value });
            },
            (error: unknown) => {
                bridge.reply({ id: task.id, ok: false, message: error instanceof Error ? error.message : String(error) });
            }
        );
    });
    bridge.ready();
}
