import { create } from 'zustand';
import type { CutChooseFailure, CutChooseResponse, CutMedia, CutPreviewFailure, CutRun, CutSegment, CutStartFailure } from '@shared/cut';
import { checkRow, segmentsToCut, type SegmentRow } from '../components/cutText';

export type CutThumbnail = { status: 'loading' } | { status: 'ready'; url: string } | { status: 'none' };

export type CutPreviewMode = 'player' | 'audio';

export interface CutPreviewState {
    rowId: number;
    number: number;
    mode: CutPreviewMode;
    segment: CutSegment;
    status: 'loading' | 'converting' | 'ready' | 'failed';
    url: string | null;
    start: number;
    end: number;
    converted: boolean;
    error: CutPreviewFailure | null;
}

export function isModalPreview(preview: CutPreviewState | null): boolean {
    return preview !== null && preview.mode === 'player';
}

export interface CutState {
    media: CutMedia | null;
    choosing: boolean;
    chooseError: Exclude<CutChooseFailure, 'cancelled'> | 'dropped' | null;
    rows: SegmentRow[];
    audioOnly: boolean;
    starting: boolean;
    startError: CutStartFailure | null;
    cancelling: boolean;
    run: CutRun | null;
    thumbnail: CutThumbnail | null;
    preview: CutPreviewState | null;
    init: () => Promise<() => void>;
    choose: () => Promise<void>;
    openPath: (path: string) => Promise<void>;
    rejectDrop: () => void;
    addRow: () => void;
    updateRow: (id: number, changes: Partial<Pick<SegmentRow, 'start' | 'end'>>) => void;
    removeRow: (id: number) => void;
    setAudioOnly: (value: boolean) => void;
    start: () => Promise<void>;
    cancel: () => Promise<void>;
    openPreview: (rowId: number) => Promise<void>;
    convertPreview: () => Promise<void>;
    failPreview: (error: CutPreviewFailure) => void;
    closePreview: () => void;
    clear: () => Promise<void>;
}

let nextRowId = 1;

function newRow(): SegmentRow {
    const row = { id: nextRowId, start: '', end: '' };
    nextRowId += 1;
    return row;
}

export const useCutStore = create<CutState>((set, get) => {
    async function readFile(read: () => Promise<CutChooseResponse>): Promise<void> {
        if (get().choosing) {
            return;
        }
        set({ choosing: true, chooseError: null });
        const response = await read();
        if (!response.ok) {
            set({ choosing: false, chooseError: response.reason === 'cancelled' ? get().chooseError : response.reason });
            return;
        }
        set({
            choosing: false,
            media: response.media,
            chooseError: null,
            startError: null,
            run: null,
            rows: [newRow()],
            audioOnly: false,
            preview: null,
            thumbnail: { status: 'loading' }
        });
        const url = await window.api.cut.thumbnail();
        if (get().media === response.media) {
            set({ thumbnail: url === null ? { status: 'none' } : { status: 'ready', url } });
        }
    }

    async function loadPreview(preview: CutPreviewState, convert: boolean): Promise<void> {
        const response = await window.api.cut.preview({ segment: preview.segment, convert });
        if (get().preview !== preview) {
            return;
        }
        if (response.ok) {
            set({ preview: { ...preview, status: 'ready', url: response.url, start: response.start, end: response.end, converted: response.converted, error: null } });
            return;
        }
        if (response.reason !== 'cancelled') {
            set({ preview: { ...preview, status: 'failed', error: response.reason } });
        }
    }

    return {
        media: null,
        choosing: false,
        chooseError: null,
        rows: [newRow()],
        audioOnly: false,
        starting: false,
        startError: null,
        cancelling: false,
        run: null,
        thumbnail: null,
        preview: null,

        init: async () => {
            const unsubscribe = window.api.cut.onProgress((run) => {
                set((state) => {
                    return { run, cancelling: run.status === 'running' ? state.cancelling : false };
                });
            });
            const current = await window.api.cut.current();
            if (current !== null) {
                set({ run: current });
            }
            return unsubscribe;
        },

        choose: async () => {
            await readFile(() => {
                return window.api.cut.choose();
            });
        },

        openPath: async (path) => {
            if (get().run?.status === 'running' || get().starting) {
                return;
            }
            await readFile(() => {
                return window.api.cut.probe(path);
            });
        },

        rejectDrop: () => {
            if (!get().choosing) {
                set({ chooseError: 'dropped' });
            }
        },

        addRow: () => {
            set((state) => {
                return { rows: [...state.rows, newRow()] };
            });
        },

        updateRow: (id, changes) => {
            set((state) => {
                const stopPreview = state.preview?.rowId === id && state.preview.mode === 'audio';
                return {
                    startError: null,
                    preview: stopPreview ? null : state.preview,
                    rows: state.rows.map((row) => {
                        return row.id === id ? { ...row, ...changes } : row;
                    })
                };
            });
        },

        removeRow: (id) => {
            set((state) => {
                const rows = state.rows.filter((row) => {
                    return row.id !== id;
                });
                if (state.preview?.rowId === id) {
                    return {
                        rows: rows.length > 0 ? rows : [newRow()],
                        preview: null
                    };
                }
                const nextIndex =
                    state.preview === null
                        ? -1
                        : rows.findIndex((row) => {
                            return row.id === state.preview?.rowId;
                        });
                const preview = state.preview !== null && nextIndex >= 0 ? { ...state.preview, number: nextIndex + 1 } : state.preview;
                return {
                    rows: rows.length > 0 ? rows : [newRow()],
                    preview
                };
            });
        },

        setAudioOnly: (audioOnly) => {
            set({ audioOnly });
        },

        start: async () => {
            const { media, rows, audioOnly, starting } = get();
            if (media === null || starting) {
                return;
            }
            const segments = segmentsToCut(rows, media.durationSeconds);
            if (segments === null) {
                return;
            }
            set({ starting: true, startError: null, cancelling: false });
            const response = await window.api.cut.start({ path: media.path, segments, audioOnly: audioOnly && media.kind === 'video' });
            if (response.ok) {
                set({ starting: false, run: response.run });
                return;
            }
            set({ starting: false, startError: response.reason });
        },

        cancel: async () => {
            if (get().run?.status !== 'running' || get().cancelling) {
                return;
            }
            set({ cancelling: true });
            await window.api.cut.cancel();
        },

        openPreview: async (rowId) => {
            const { media, rows } = get();
            const index = rows.findIndex((row) => {
                return row.id === rowId;
            });
            const row = rows[index];
            const segment = media === null || row === undefined ? null : checkRow(row, media.durationSeconds).segment;
            if (media === null || segment === null) {
                return;
            }
            const mode: CutPreviewMode = media.kind === 'audio' ? 'audio' : 'player';
            const preview: CutPreviewState = { rowId, number: index + 1, mode, segment, status: 'loading', url: null, start: segment.start, end: segment.end, converted: false, error: null };
            set({ preview });
            await loadPreview(preview, false);
        },

        convertPreview: async () => {
            const preview = get().preview;
            if (preview === null || preview.converted || preview.status === 'converting') {
                return;
            }
            const converting: CutPreviewState = { ...preview, status: 'converting', url: null };
            set({ preview: converting });
            await loadPreview(converting, true);
        },

        failPreview: (error) => {
            const preview = get().preview;
            if (preview === null) {
                return;
            }
            set({ preview: { ...preview, status: 'failed', url: null, error } });
        },

        closePreview: () => {
            set({ preview: null });
        },

        clear: async () => {
            if (get().run?.status === 'running' || get().starting || get().choosing) {
                return;
            }
            set({ media: null, rows: [newRow()], audioOnly: false, chooseError: null, startError: null, run: null, thumbnail: null, preview: null });
            await window.api.cut.clear();
        }
    };
});
