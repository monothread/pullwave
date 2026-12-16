import type { MangaStudioBridge } from '@shared/mangaStudio';
import { BubbleDetector } from './bubbleDetector';
import { DrawingRestorer } from './drawingRestorer';
import { startStudio } from './studio';

declare global {
    interface Window {
        mangaStudio: MangaStudioBridge;
    }
}

const isWorkerOfRuntime = typeof window === 'undefined';

if (!isWorkerOfRuntime) {
    startStudio(window.mangaStudio, {
        loadDetector: (model) => {
            return BubbleDetector.load(model);
        },
        loadRestorer: (model) => {
            return DrawingRestorer.load(model);
        }
    });
}
