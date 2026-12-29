// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnkiMediaFileResponse, AnkiMinedNote } from '@shared/anki';
import { AnkiMinedCardPopup } from '@renderer/components/AnkiMinedCardPopup';

const FIRST_NOTE: AnkiMinedNote = {
    noteId: 20,
    modelName: 'AnkiMining',
    tags: ['anime', 'jlpt'],
    expression: '食べる',
    reading: 'たべる',
    meaning: 'to eat',
    note: 'ichidan verb',
    sentence: 'パンを食べる。',
    sentenceTranslation: 'I eat bread.',
    frequency: '120',
    pitch: '[2]',
    source: 'Show - Ep 1 @ 0:12',
    fields: [{ name: 'Hint', value: 'everyday word' }],
    media: [
        { kind: 'image', filename: 'frame20.webp', fieldName: 'Picture' },
        { kind: 'audio', filename: 'clip20.mp3', fieldName: 'SentenceAudio' }
    ]
};

const SECOND_NOTE: AnkiMinedNote = {
    noteId: 10,
    modelName: 'Custom',
    tags: [],
    expression: '食べる',
    reading: 'たべる',
    meaning: 'to consume',
    note: '',
    sentence: 'ご飯を食べる。',
    sentenceTranslation: '',
    frequency: '',
    pitch: '',
    source: 'Other - Ep 2 @ 1:05',
    fields: [],
    media: [
        { kind: 'image', filename: 'missing.webp', fieldName: 'MissingPic' },
        { kind: 'audio', filename: 'missing.mp3', fieldName: 'Audio' }
    ]
};

describe('AnkiMinedCardPopup', () => {
    let urlCounter = 0;
    const createObjectURL = vi.fn(() => {
        urlCounter += 1;
        return `blob:anki-mined-audio-${String(urlCounter)}`;
    });
    const revokeObjectURL = vi.fn();

    beforeEach(() => {
        urlCounter = 0;
        vi.clearAllMocks();
        Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL });
        Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL });
    });

    function installApi(
        minedNotes: ReturnType<typeof vi.fn>,
        mediaFile: ReturnType<typeof vi.fn>
    ): void {
        Object.defineProperty(window, 'api', {
            configurable: true,
            value: { anki: { minedNotes, mediaFile } }
        });
    }

    it('renders fields, tags, media, 1/N navigation with ARIA labels, caches blob URLs across unrelated updates, revokes on unmount, and handles Mine again', async () => {
        let resolveImage: (response: AnkiMediaFileResponse) => void = () => {
            return undefined;
        };
        const minedNotes = vi.fn(async () => {
            return { ok: true as const, notes: [FIRST_NOTE, SECOND_NOTE] };
        });
        const mediaFile = vi.fn(async (request: { filename: string }): Promise<AnkiMediaFileResponse> => {
            if (request.filename === 'frame20.webp') {
                return new Promise<AnkiMediaFileResponse>((resolve) => {
                    resolveImage = resolve;
                });
            }
            if (request.filename === 'clip20.mp3') {
                return { ok: true, filename: 'clip20.mp3', mime: 'audio/mpeg', data: 'QUJD' };
            }
            return { ok: false, error: { code: 'api', message: 'Missing' } };
        });
        installApi(minedNotes, mediaFile);
        const onMineAgain = vi.fn();
        const onClose = vi.fn();

        const { unmount } = render(
            <AnkiMinedCardPopup
                expression="食べる"
                onMineAgain={onMineAgain}
                onClose={onClose}
            />
        );

        const loadingStatus = screen.getByRole('status');
        expect(loadingStatus).toHaveTextContent('Loading mined card…');

        await waitFor(() => {
            expect(screen.getByTestId('anki-mined-sentence')).toHaveTextContent('パンを食べる。');
        });
        expect(screen.getByRole('dialog', { name: 'Mined Anki card' })).not.toHaveAttribute('aria-modal');
        expect(minedNotes).toHaveBeenCalledWith({ expression: '食べる' });
        expect(screen.getByText('Already mined')).toBeInTheDocument();
        expect(screen.getByRole('group', { name: 'Card navigation' })).toBeInTheDocument();
        expect(screen.getByTestId('anki-mined-counter')).toHaveTextContent('1 / 2');
        expect(screen.getByTestId('anki-mined-counter')).toHaveAttribute('aria-live', 'polite');
        expect(screen.getByRole('button', { name: 'Previous card' })).toBeDisabled();
        expect(screen.getAllByText('Loading media…')).toHaveLength(2);
        expect(screen.queryByText('Extracting audio…')).toBeNull();

        const audio = await screen.findByLabelText('SentenceAudio');
        expect(audio).toHaveAttribute('src', 'blob:anki-mined-audio-1');
        expect(createObjectURL).toHaveBeenCalledTimes(1);

        act(() => {
            resolveImage({ ok: true, filename: 'frame20.webp', mime: 'image/webp', data: 'V0VC' });
        });
        const img = await screen.findByRole('img', { name: 'Picture' });
        expect(img).toHaveAttribute('src', 'data:image/webp;base64,V0VC');
        expect(audio).toHaveAttribute('src', 'blob:anki-mined-audio-1');
        expect(createObjectURL).toHaveBeenCalledTimes(1);
        expect(revokeObjectURL).not.toHaveBeenCalled();

        const tagsList = screen.getByRole('list', { name: 'Tags' });
        expect(within(tagsList).getAllByRole('listitem').map((item) => {
            return item.textContent;
        })).toEqual(['anime', 'jlpt']);

        fireEvent.click(screen.getByRole('button', { name: 'Next card' }));
        expect(screen.getByTestId('anki-mined-counter')).toHaveTextContent('2 / 2');
        expect(screen.getByRole('button', { name: 'Next card' })).toBeDisabled();
        expect(screen.getByTestId('anki-mined-sentence')).toHaveTextContent('ご飯を食べる。');
        await waitFor(() => {
            expect(screen.getAllByText('Media unavailable')).toHaveLength(2);
        });
        expect(screen.getByText('MissingPic')).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'Previous card' }));
        expect(screen.getByTestId('anki-mined-counter')).toHaveTextContent('1 / 2');
        expect(await screen.findByLabelText('SentenceAudio')).toHaveAttribute('src', 'blob:anki-mined-audio-1');
        expect(createObjectURL).toHaveBeenCalledTimes(1);
        expect(mediaFile).toHaveBeenCalledTimes(4);

        fireEvent.click(screen.getByRole('button', { name: 'Mine again' }));
        expect(onMineAgain).toHaveBeenCalledTimes(1);

        fireEvent.keyDown(window, { key: 'Escape' });
        expect(onClose).toHaveBeenCalledTimes(1);

        unmount();
        expect(revokeObjectURL).toHaveBeenCalledTimes(1);
        expect(revokeObjectURL).toHaveBeenCalledWith('blob:anki-mined-audio-1');
    });

    it('resolves in-flight media cleanly after switching cards and shows fallback when audio base64 is invalid', async () => {
        let resolveFirstMedia: (response: AnkiMediaFileResponse) => void = () => {
            return undefined;
        };
        const minedNotes = vi.fn(async () => {
            return {
                ok: true as const,
                notes: [
                    { ...FIRST_NOTE, media: [{ kind: 'audio' as const, filename: 'slow.mp3', fieldName: 'SlowAudio' }] },
                    { ...SECOND_NOTE, media: [{ kind: 'audio' as const, filename: 'bad.mp3', fieldName: 'BadAudio' }] }
                ]
            };
        });
        const mediaFile = vi.fn(async (request: { filename: string }): Promise<AnkiMediaFileResponse> => {
            if (request.filename === 'slow.mp3') {
                return new Promise<AnkiMediaFileResponse>((resolve) => {
                    resolveFirstMedia = resolve;
                });
            }
            return { ok: true, filename: 'bad.mp3', mime: 'audio/mpeg', data: 'not-base64!' };
        });
        installApi(minedNotes, mediaFile);

        render(<AnkiMinedCardPopup expression="食べる" onMineAgain={vi.fn()} onClose={vi.fn()} />);
        await waitFor(() => {
            expect(screen.getByTestId('anki-mined-sentence')).toHaveTextContent('パンを食べる。');
        });
        expect(screen.getByText('Loading media…')).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'Next card' }));
        expect(await screen.findByText('Media unavailable')).toBeInTheDocument();

        act(() => {
            resolveFirstMedia({ ok: true, filename: 'slow.mp3', mime: 'audio/mpeg', data: 'QUJD' });
        });

        fireEvent.click(screen.getByRole('button', { name: 'Previous card' }));
        expect(await screen.findByLabelText('SlowAudio')).toHaveAttribute('src', 'blob:anki-mined-audio-1');
    });

    it('shows offline, API error, rejection, and not-found notices and hides pager for a single note', async () => {
        const minedNotes = vi
            .fn()
            .mockResolvedValueOnce({ ok: false as const, error: { code: 'connection' as const, message: 'down' } })
            .mockResolvedValueOnce({ ok: false as const, error: { code: 'api' as const, message: 'bad' } })
            .mockResolvedValueOnce({ ok: true as const, notes: [] })
            .mockRejectedValueOnce(new Error('network'))
            .mockResolvedValueOnce({ ok: true as const, notes: [{ ...FIRST_NOTE, media: [] }] });
        const mediaFile = vi.fn();
        installApi(minedNotes, mediaFile);
        const onMineAgain = vi.fn();

        const first = render(<AnkiMinedCardPopup expression="猫" onMineAgain={onMineAgain} onClose={vi.fn()} />);
        expect(await screen.findByText('Anki is offline. You can still mine this word again.')).toBeInTheDocument();
        first.unmount();

        const second = render(<AnkiMinedCardPopup expression="猫" onMineAgain={onMineAgain} onClose={vi.fn()} />);
        expect(await screen.findByText('Could not load the mined card from Anki.')).toBeInTheDocument();
        second.unmount();

        const third = render(<AnkiMinedCardPopup expression="猫" onMineAgain={onMineAgain} onClose={vi.fn()} />);
        expect(await screen.findByText('No matching card was found in the selected deck.')).toBeInTheDocument();
        third.unmount();

        const fourth = render(<AnkiMinedCardPopup expression="猫" onMineAgain={onMineAgain} onClose={vi.fn()} />);
        expect(await screen.findByText('Anki is offline. You can still mine this word again.')).toBeInTheDocument();
        fourth.unmount();

        render(<AnkiMinedCardPopup expression="食べる" ankiOffline onMineAgain={onMineAgain} onClose={vi.fn()} />);
        expect(await screen.findByTestId('anki-mined-sentence')).toHaveTextContent('パンを食べる。');
        expect(screen.queryByRole('group', { name: 'Card navigation' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Mine again' }));
        expect(onMineAgain).toHaveBeenCalledTimes(1);
    });

    it('ignores stale media responses across A to B to A expression switches and shows offline fallback when notes are empty', async () => {
        const resolvers: Array<(response: AnkiMediaFileResponse) => void> = [];
        const minedNotes = vi.fn(async (request: { expression: string }) => {
            if (request.expression === 'B') {
                return { ok: true as const, notes: [] };
            }
            return {
                ok: true as const,
                notes: [
                    {
                        ...FIRST_NOTE,
                        expression: 'A',
                        media: [{ kind: 'audio' as const, filename: 'a.mp3', fieldName: 'AudioA' }]
                    }
                ]
            };
        });
        const mediaFile = vi.fn(async (): Promise<AnkiMediaFileResponse> => {
            return new Promise<AnkiMediaFileResponse>((resolve) => {
                resolvers.push(resolve);
            });
        });
        installApi(minedNotes, mediaFile);

        const { rerender } = render(<AnkiMinedCardPopup expression="A" ankiOffline onMineAgain={vi.fn()} onClose={vi.fn()} />);
        await waitFor(() => {
            expect(mediaFile).toHaveBeenCalledTimes(1);
        });

        rerender(<AnkiMinedCardPopup expression="B" ankiOffline onMineAgain={vi.fn()} onClose={vi.fn()} />);
        expect(await screen.findByText('Anki is offline. You can still mine this word again.')).toBeInTheDocument();

        rerender(<AnkiMinedCardPopup expression="A" ankiOffline onMineAgain={vi.fn()} onClose={vi.fn()} />);
        await waitFor(() => {
            expect(mediaFile).toHaveBeenCalledTimes(2);
        });

        act(() => {
            resolvers[1]?.({ ok: true, filename: 'a.mp3', mime: 'audio/mpeg', data: 'QUJD' });
        });
        expect(await screen.findByLabelText('AudioA')).toHaveAttribute('src', 'blob:anki-mined-audio-1');

        act(() => {
            resolvers[0]?.({ ok: false, error: { code: 'api', message: 'stale' } });
        });
        expect(screen.getByLabelText('AudioA')).toHaveAttribute('src', 'blob:anki-mined-audio-1');
        expect(revokeObjectURL).not.toHaveBeenCalled();
    });
});
