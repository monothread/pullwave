import type { LetteredPage, Lettering, PageAnalysis, StudioReply, StudioTask, StudioValue } from '@shared/mangaStudio';
import type { LoadModel } from '@main/services/manga/mangaModels';
import { MangaStudio, StudioError, type StudioWindowEvents } from '@main/services/manga/mangaStudio';

const MODEL = Uint8Array.from([1]);
const IMAGE = Uint8Array.from([2]);
const RESTORER = Uint8Array.from([7]);
const ANALYSIS: PageAnalysis = { regions: [], page: new Uint8Array(), crops: [] };
const LETTERED: LetteredPage = { overlay: Uint8Array.from([3]), kept: 1 };
const BOX = { left: 1, top: 2, right: 3, bottom: 4 };
const LETTERINGS: Lettering[] = [{ region: { text: BOX, bounds: BOX, inBubble: true, overArt: false }, source: 'はい', text: 'Sim' }];

type Answer = { value: StudioValue } | { message: string } | 'silent';

function answerOf(task: StudioTask): Answer {
    if (task.kind === 'load' || task.kind === 'load-restorer') {
        return { value: null };
    }
    return { value: task.kind === 'analyze' ? ANALYSIS : LETTERED };
}

function setup(answer: (task: StudioTask) => Answer = answerOf, timeoutMs = 1000) {
    const windows: Array<{ tasks: StudioTask[]; events: StudioWindowEvents; close: ReturnType<typeof vi.fn> }> = [];
    const loadDetector = vi.fn<LoadModel>(() => {
        return Promise.resolve(MODEL);
    });
    const loadRestorer = vi.fn<LoadModel>(() => {
        return Promise.resolve(RESTORER);
    });
    const openWindow = vi.fn((events: StudioWindowEvents) => {
        const opened = {
            tasks: [] as StudioTask[],
            events,
            close: vi.fn(() => {
                events.onGone('The page editor was closed');
            })
        };
        windows.push(opened);
        return Promise.resolve({
            send: (task: StudioTask) => {
                opened.tasks.push(task);
                const given = answer(task);
                if (given !== 'silent') {
                    const reply: StudioReply = 'value' in given ? { id: task.id, ok: true, value: given.value } : { id: task.id, ok: false, message: given.message };
                    queueMicrotask(() => {
                        events.onReply(reply);
                    });
                }
            },
            close: opened.close
        });
    });
    return { studio: new MangaStudio({ openWindow, loadDetector, loadRestorer, timeoutMs }), openWindow, loadDetector, loadRestorer, windows };
}

describe('MangaStudio', () => {
    it('opens one window, gives it the model once, and answers each job', async () => {
        const { studio, openWindow, loadDetector, windows } = setup();
        await expect(Promise.all([studio.analyze(IMAGE, false), studio.letter(IMAGE, LETTERINGS)])).resolves.toEqual([ANALYSIS, LETTERED]);
        expect(openWindow).toHaveBeenCalledTimes(1);
        expect(loadDetector).toHaveBeenCalledTimes(1);
        expect(windows[0]?.tasks).toEqual([
            { kind: 'load', detector: MODEL, id: 1 },
            { kind: 'analyze', image: IMAGE, overArt: false, id: 2 },
            { kind: 'letter', image: IMAGE, letterings: LETTERINGS, id: 3 }
        ]);
    });

    it('keeps the window after a job that failed', async () => {
        const { studio, openWindow } = setup((task) => {
            return task.kind === 'analyze' ? { message: 'bad picture' } : answerOf(task);
        });
        await expect(studio.analyze(IMAGE, false)).rejects.toEqual(new StudioError('bad picture'));
        await expect(studio.letter(IMAGE, LETTERINGS)).resolves.toEqual(LETTERED);
        expect(openWindow).toHaveBeenCalledTimes(1);
    });

    it('tries to open again after the model or the window could not be loaded', async () => {
        const { studio, loadDetector, openWindow } = setup();
        loadDetector.mockRejectedValueOnce(new Error('offline'));
        await expect(studio.analyze(IMAGE, false)).rejects.toThrow('offline');
        openWindow.mockRejectedValueOnce(new Error('no window'));
        await expect(studio.analyze(IMAGE, false)).rejects.toThrow('no window');
        await expect(studio.analyze(IMAGE, false)).resolves.toEqual(ANALYSIS);
        expect(loadDetector).toHaveBeenCalledTimes(3);
    });

    it('closes the window that did not accept the model, and opens another for the next job', async () => {
        let loads = 0;
        const { studio, windows } = setup((task) => {
            if (task.kind === 'load') {
                loads += 1;
                return loads === 1 ? { message: 'bad model' } : { value: null };
            }
            return answerOf(task);
        });
        await expect(studio.analyze(IMAGE, false)).rejects.toThrow('bad model');
        expect(windows[0]?.close).toHaveBeenCalledTimes(1);
        await expect(studio.analyze(IMAGE, false)).resolves.toEqual(ANALYSIS);
        expect(windows).toHaveLength(2);
    });

    it('closes the window and fails what was waiting when it stops, and starts over on the next job', async () => {
        let silent = true;
        const { studio, windows } = setup((task) => {
            return task.kind === 'analyze' && silent ? 'silent' : answerOf(task);
        });
        const waiting = studio.analyze(IMAGE, false);
        await vi.waitFor(() => {
            expect(windows[0]?.tasks).toHaveLength(2);
        });
        windows[0]?.events.onGone('The page editor stopped: crashed');
        await expect(waiting).rejects.toEqual(new StudioError('The page editor stopped: crashed'));
        silent = false;
        await expect(studio.analyze(IMAGE, false)).resolves.toEqual(ANALYSIS);
        expect(windows).toHaveLength(2);
        expect(windows[0]?.close).toHaveBeenCalledTimes(1);
    });

    it('is not closed by the late goodbye of an older window', async () => {
        const { studio, windows } = setup();
        await studio.analyze(IMAGE, false);
        studio.close();
        await studio.analyze(IMAGE, false);
        windows[0]?.events.onGone('late');
        await studio.analyze(IMAGE, false);
        expect(windows).toHaveLength(2);
        expect(windows[1]?.close).not.toHaveBeenCalled();
    });

    it('gives up on a window that takes too long', async () => {
        const { studio, windows } = setup((task) => {
            return task.kind === 'analyze' ? 'silent' : answerOf(task);
        }, 20);
        await expect(studio.analyze(IMAGE, false)).rejects.toEqual(new StudioError('The page editor took too long to answer'));
        expect(windows[0]?.close).toHaveBeenCalledTimes(1);
    });

    it('ignores an answer to nothing, and closing what was never opened', () => {
        const { studio, openWindow } = setup();
        expect(() => {
            studio.close();
        }).not.toThrow();
        expect(openWindow).not.toHaveBeenCalled();
    });

    it('fails the job at once, and closes the window, when the studio is closed while it opens', async () => {
        const { studio, windows } = setup(() => {
            return 'silent';
        });
        const job = studio.analyze(IMAGE, false);
        const failed = expect(job).rejects.toEqual(new StudioError('The page editor was closed'));
        await vi.waitFor(() => {
            expect(windows[0]?.tasks).toEqual([{ kind: 'load', detector: MODEL, id: 1 }]);
        });
        studio.close();
        await failed;
        await vi.waitFor(() => {
            expect(windows[0]?.close).toHaveBeenCalled();
        });
    });

    it('fails the job at once, stops the download and opens no window, when the studio is closed while a model is downloaded', async () => {
        const { studio, loadDetector, loadRestorer, openWindow } = setup();
        const signals: AbortSignal[] = [];
        const downloading = (signal: AbortSignal): Promise<never> => {
            signals.push(signal);
            return new Promise((_resolve, reject) => {
                signal.addEventListener('abort', () => {
                    reject(new Error('stopped'));
                });
            });
        };
        loadDetector.mockImplementationOnce(downloading);
        const job = studio.analyze(IMAGE, false);
        studio.close();
        await expect(job).rejects.toEqual(new StudioError('The page editor was closed'));
        expect(signals[0]?.aborted).toBe(true);
        expect(openWindow).not.toHaveBeenCalled();
        loadRestorer.mockImplementationOnce(downloading);
        const over: Lettering[] = [{ region: { text: BOX, bounds: BOX, inBubble: false, overArt: true }, source: 'はい', text: 'Sim' }];
        const lettering = studio.letter(IMAGE, over);
        studio.close();
        await expect(lettering).rejects.toEqual(new StudioError('The page editor was closed'));
        expect(openWindow).not.toHaveBeenCalled();
        await expect(studio.letter(IMAGE, over)).resolves.toEqual(LETTERED);
        expect(openWindow).toHaveBeenCalledTimes(1);
    });

    describe('for the text over the drawing', () => {
        const OVER_ART: Lettering[] = [{ region: { text: BOX, bounds: BOX, inBubble: false, overArt: true }, source: 'はい', text: 'Sim' }];

        it('loads the restorer once for each window, and only when a text needs it', async () => {
            const { studio, loadRestorer, windows } = setup();
            await studio.letter(IMAGE, LETTERINGS);
            expect(loadRestorer).not.toHaveBeenCalled();
            await studio.letter(IMAGE, OVER_ART);
            await studio.letter(IMAGE, OVER_ART);
            expect(loadRestorer).toHaveBeenCalledTimes(1);
            expect(
                windows[0]?.tasks.map((task) => {
                    return task.kind;
                })
            ).toEqual(['load', 'letter', 'load-restorer', 'letter', 'letter']);
            expect(windows[0]?.tasks[2]).toEqual({ kind: 'load-restorer', restorer: RESTORER, id: 3 });
            studio.close();
            await studio.letter(IMAGE, OVER_ART);
            expect(loadRestorer).toHaveBeenCalledTimes(2);
        });

        it('tries again after the restorer could not be downloaded or loaded', async () => {
            let refuses = true;
            const { studio, loadRestorer } = setup((task) => {
                return task.kind === 'load-restorer' && refuses ? { message: 'bad model' } : answerOf(task);
            });
            loadRestorer.mockRejectedValueOnce(new Error('offline'));
            await expect(studio.letter(IMAGE, OVER_ART)).rejects.toThrow('offline');
            await expect(studio.letter(IMAGE, OVER_ART)).rejects.toThrow('bad model');
            refuses = false;
            await expect(studio.letter(IMAGE, OVER_ART)).resolves.toEqual(LETTERED);
        });

        it('gives it longer than the other jobs', async () => {
            const { studio } = setup((task) => {
                return task.kind === 'letter' ? 'silent' : answerOf(task);
            }, 20);
            const settled = vi.fn();
            const job = studio.letter(IMAGE, OVER_ART).catch(settled);
            await new Promise((resolve) => {
                setTimeout(resolve, 80);
            });
            expect(settled).not.toHaveBeenCalled();
            studio.close();
            await job;
            expect(settled).toHaveBeenCalledTimes(1);
        });
    });
});
