export const STUDIO_TASK_CHANNEL = 'manga-studio:task';
export const STUDIO_REPLY_CHANNEL = 'manga-studio:reply';
export const STUDIO_READY_CHANNEL = 'manga-studio:ready';

export const STUDIO_SCHEME = 'pullwave-studio';

export interface PageBox {
    left: number;
    top: number;
    right: number;
    bottom: number;
}

export interface PageRegion {
    text: PageBox;
    bounds: PageBox;
    inBubble: boolean;
    overArt: boolean;
}

export interface PageAnalysis {
    regions: PageRegion[];
    page: Uint8Array;
    crops: Uint8Array[];
}

export interface Lettering {
    region: PageRegion;
    source: string;
    text: string;
}

export interface LetteredPage {
    overlay: Uint8Array | null;
    kept: number;
}

export type StudioJob =
    | { kind: 'load'; detector: Uint8Array }
    | { kind: 'load-restorer'; restorer: Uint8Array }
    | { kind: 'analyze'; image: Uint8Array; overArt: boolean }
    | { kind: 'letter'; image: Uint8Array; letterings: Lettering[] };

export type StudioTask = StudioJob & { id: number };

export type StudioValue = PageAnalysis | LetteredPage | null;

export type StudioReply = { id: number; ok: true; value: StudioValue } | { id: number; ok: false; message: string };

export interface MangaStudioBridge {
    ready: () => void;
    reply: (reply: StudioReply) => void;
    onTask: (listener: (task: StudioTask) => void) => void;
}
