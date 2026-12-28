// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { SubtitleGenerateManyResponse, SubtitleGenerateSetupRequest, SubtitleGenerateSetupResponse } from '@shared/anime';
import { DEFAULT_SETTINGS } from '@shared/constants';
import { SeasonGenerateDialog } from '@renderer/components/SeasonGenerateDialog';
import { useAppStore } from '@renderer/store/appStore';
import { installMockApi, type MockApiHandle } from '../../helpers/mockApi';

let mock: MockApiHandle;
const initialApp = useAppStore.getState();
const WINDOW = 'Create the subtitles of the season';

beforeEach(() => {
    mock = installMockApi();
    useAppStore.setState({ ...initialApp, settings: { ...DEFAULT_SETTINGS, animeSubtitles: 'German', translateModel: 'chat-model' } });
});

afterEach(() => {
    useAppStore.setState(initialApp, true);
});

function renderDialog(answer: SubtitleGenerateManyResponse = { ok: true, count: 3 }) {
    const onConfirm = vi.fn<(request: SubtitleGenerateSetupRequest) => Promise<SubtitleGenerateManyResponse>>(async () => {
        return answer;
    });
    const onClose = vi.fn();
    render(<SeasonGenerateDialog count={3} onConfirm={onConfirm} onClose={onClose} />);
    return { onConfirm, onClose, user: userEvent.setup() };
}

function dialog(): HTMLElement {
    return screen.getByRole('dialog', { name: WINDOW });
}

function confirmButton(): HTMLElement {
    return within(dialog()).getByRole('button', { name: 'CONFIRM' });
}

function deferred<T>() {
    let resolve: (value: T) => void = () => {
        return undefined;
    };
    const promise = new Promise<T>((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

describe('SeasonGenerateDialog', () => {
    it('is a modal window named after what it does, in the wide size of the window of one episode', async () => {
        renderDialog();
        const window = dialog();
        expect(window).toHaveAttribute('aria-modal', 'true');
        expect(window).toHaveClass('modal', 'modal--wide', 'generate');
        expect(within(window).getByRole('heading', { level: 2 })).toHaveTextContent(WINDOW);
        expect(window).toHaveTextContent('Choose the language spoken in the episodes and the language you want to read. The choice is used for every episode of this season that has no subtitle.');
        await vi.waitFor(() => {
            expect(confirmButton()).toBeEnabled();
        });
    });

    it('has one choice of the spoken language, Japanese at first, and one of the subtitle, the one of the settings at first', async () => {
        renderDialog();
        expect(screen.getByLabelText('Language of the audio')).toHaveValue('Japanese');
        expect(screen.getByLabelText('Language of the subtitle')).toHaveValue('German');
        expect(screen.getByTestId('generate-plan')).toHaveTextContent('The audio is transcribed in Japanese, then the text is translated into German.');
        await vi.waitFor(() => {
            expect(confirmButton()).toBeEnabled();
        });
    });

    it('says what is sent: how many episodes, one at a time, the speech service and the translation when the plan needs it, and that a season costs a lot', async () => {
        const { user } = renderDialog();
        const facts = screen.getByRole('region', { name: 'What will be sent' });
        expect(screen.getByTestId('generate-estimate')).toHaveTextContent('3 episodes, one at a time');
        expect(facts).toHaveTextContent('Speech to text');
        expect(facts).toHaveTextContent('OpenAI (gpt-transcribe) · gpt-transcribe');
        expect(facts).toHaveTextContent('Translation (the text only)');
        expect(facts).toHaveTextContent('ChatGPT (OpenAI) · chat-model');
        expect(facts).toHaveTextContent('Each service charges your account for every episode. A whole season can cost a lot.');

        await user.selectOptions(screen.getByLabelText('Language of the subtitle'), 'Japanese');
        expect(screen.getByTestId('generate-plan')).toHaveTextContent('The audio is transcribed in Japanese.');
        expect(facts).not.toHaveTextContent('Translation (the text only)');
    });

    it('checks the settings for the languages chosen, with the button off and a hint while it checks', async () => {
        const check = deferred<SubtitleGenerateSetupResponse>();
        mock.api.checkSubtitleGenerationSetup.mockReturnValueOnce(check.promise);
        renderDialog();
        expect(mock.api.checkSubtitleGenerationSetup).toHaveBeenCalledTimes(1);
        expect(mock.api.checkSubtitleGenerationSetup).toHaveBeenCalledWith({ audioLanguage: 'Japanese', language: 'German' });
        expect(confirmButton()).toBeDisabled();
        const hint = within(dialog()).getByRole('status');
        expect(hint).toHaveTextContent('Checking the settings…');
        expect(hint).toHaveClass('field__hint');

        check.resolve({ ok: true });
        await vi.waitFor(() => {
            expect(confirmButton()).toBeEnabled();
        });
        expect(within(dialog()).queryByRole('status')).not.toBeInTheDocument();
        expect(within(dialog()).queryByRole('alert')).not.toBeInTheDocument();
    });

    it.each([
        ['no-token', 'There is no token for this service. Add one in the anime settings.'],
        ['no-translation-model', 'No model is set for the translation. Write the name of the model in the anime settings.']
    ] as const)('does not let it start when the settings lack something (%s), and says what', async (reason, message) => {
        mock.api.checkSubtitleGenerationSetup.mockResolvedValue({ ok: false, reason });
        const { user, onConfirm } = renderDialog();
        const alert = await within(dialog()).findByRole('alert');
        expect(alert).toHaveTextContent(message);
        expect(alert).toHaveClass('field__warning');
        expect(confirmButton()).toBeDisabled();
        await user.click(confirmButton());
        expect(onConfirm).not.toHaveBeenCalled();
    });

    it('does not let it start when ffmpeg cannot be started, and says so', async () => {
        mock.api.checkSubtitleGenerationSetup.mockResolvedValue({ ok: false, reason: 'no-ffmpeg' });
        renderDialog();
        expect(await within(dialog()).findByRole('alert')).toHaveTextContent('ffmpeg could not be started. Look at the programs in the downloads settings.');
        expect(confirmButton()).toBeDisabled();
    });

    it('says one episode in the singular', async () => {
        render(<SeasonGenerateDialog count={1} onConfirm={vi.fn()} onClose={vi.fn()} />);
        expect(screen.getByTestId('generate-estimate')).toHaveTextContent(/^1 episode$/);
        await vi.waitFor(() => {
            expect(confirmButton()).toBeEnabled();
        });
    });

    it('checks again when a language changes, and lets it start once the settings can make the subtitle', async () => {
        mock.api.checkSubtitleGenerationSetup.mockResolvedValueOnce({ ok: false, reason: 'no-translation-token' }).mockResolvedValueOnce({ ok: true });
        const { user } = renderDialog();
        expect(await within(dialog()).findByRole('alert')).toHaveTextContent('There is no token for the translation. Add one in the anime settings.');

        await user.selectOptions(screen.getByLabelText('Language of the subtitle'), 'Japanese');

        expect(mock.api.checkSubtitleGenerationSetup).toHaveBeenCalledTimes(2);
        expect(mock.api.checkSubtitleGenerationSetup).toHaveBeenLastCalledWith({ audioLanguage: 'Japanese', language: 'Japanese' });
        await vi.waitFor(() => {
            expect(confirmButton()).toBeEnabled();
        });
        expect(within(dialog()).queryByRole('alert')).not.toBeInTheDocument();
    });

    it('checks again when the spoken language changes', async () => {
        const { user } = renderDialog();
        await user.selectOptions(screen.getByLabelText('Language of the audio'), 'Korean');
        expect(mock.api.checkSubtitleGenerationSetup).toHaveBeenLastCalledWith({ audioLanguage: 'Korean', language: 'German' });
        expect(screen.getByTestId('generate-plan')).toHaveTextContent('The audio is transcribed in Korean, then the text is translated into German.');
    });

    it('does not take the answer of an older check for the languages chosen now', async () => {
        const older = deferred<SubtitleGenerateSetupResponse>();
        mock.api.checkSubtitleGenerationSetup.mockReturnValueOnce(older.promise).mockResolvedValueOnce({ ok: false, reason: 'no-token' });
        const { user } = renderDialog();
        await user.selectOptions(screen.getByLabelText('Language of the subtitle'), 'Japanese');
        expect(await within(dialog()).findByRole('alert')).toHaveTextContent('There is no token for this service. Add one in the anime settings.');
        older.resolve({ ok: true });
        await Promise.resolve();
        expect(confirmButton()).toBeDisabled();
        expect(within(dialog()).getByRole('alert')).toBeInTheDocument();
    });

    it('starts with the languages chosen and closes when the episodes were queued', async () => {
        const { user, onConfirm, onClose } = renderDialog();
        await user.selectOptions(screen.getByLabelText('Language of the audio'), 'Korean');
        await user.selectOptions(screen.getByLabelText('Language of the subtitle'), 'Spanish');
        await vi.waitFor(() => {
            expect(confirmButton()).toBeEnabled();
        });
        await user.click(confirmButton());
        expect(onConfirm).toHaveBeenCalledTimes(1);
        expect(onConfirm).toHaveBeenCalledWith({ audioLanguage: 'Korean', language: 'Spanish' });
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('turns every control off while it starts, and Esc does not close it', async () => {
        const start = deferred<SubtitleGenerateManyResponse>();
        const onConfirm = vi.fn((): Promise<SubtitleGenerateManyResponse> => {
            return start.promise;
        });
        const onClose = vi.fn();
        const user = userEvent.setup();
        render(<SeasonGenerateDialog count={3} onConfirm={onConfirm} onClose={onClose} />);
        await vi.waitFor(() => {
            expect(confirmButton()).toBeEnabled();
        });
        await user.click(confirmButton());
        expect(confirmButton()).toBeDisabled();
        expect(within(dialog()).getByRole('button', { name: 'CANCEL' })).toBeDisabled();
        expect(screen.getByLabelText('Language of the audio')).toBeDisabled();
        expect(screen.getByLabelText('Language of the subtitle')).toBeDisabled();
        await user.keyboard('{Escape}');
        expect(onClose).not.toHaveBeenCalled();
        start.resolve({ ok: true, count: 3 });
        await vi.waitFor(() => {
            expect(onClose).toHaveBeenCalledTimes(1);
        });
    });

    it('stays open and says what is missing when the main process refuses to start, with the controls on again', async () => {
        const { user, onClose } = renderDialog({ ok: false, reason: 'no-address' });
        await vi.waitFor(() => {
            expect(confirmButton()).toBeEnabled();
        });
        await user.click(confirmButton());
        expect(await within(dialog()).findByRole('alert')).toHaveTextContent('This service needs an address. Write it in the anime settings.');
        expect(confirmButton()).toBeDisabled();
        expect(within(dialog()).getByRole('button', { name: 'CANCEL' })).toBeEnabled();
        expect(screen.getByLabelText('Language of the audio')).toBeEnabled();
        expect(onClose).not.toHaveBeenCalled();
    });

    it('closes without starting with CANCEL and with Esc', async () => {
        const { user, onConfirm, onClose } = renderDialog();
        const cancel = within(dialog()).getByRole('button', { name: 'CANCEL' });
        expect(cancel).toHaveClass('btn', 'btn--small', 'btn--ghost');
        expect(confirmButton()).toHaveClass('btn', 'btn--small', 'btn--primary');
        await user.click(cancel);
        expect(onClose).toHaveBeenCalledTimes(1);
        await user.keyboard('{Escape}');
        expect(onClose).toHaveBeenCalledTimes(2);
        expect(onConfirm).not.toHaveBeenCalled();
    });

    it('always sends proofread: true without a toggle for bulk transcribe plans and shows proofreading in sent facts', async () => {
        const start = deferred<SubtitleGenerateManyResponse>();
        const onConfirm = vi.fn((): Promise<SubtitleGenerateManyResponse> => {
            return start.promise;
        });
        const onClose = vi.fn();
        const user = userEvent.setup();
        render(<SeasonGenerateDialog count={3} onConfirm={onConfirm} onClose={onClose} />);
        expect(screen.queryByRole('switch')).not.toBeInTheDocument();
        await user.selectOptions(screen.getByLabelText('Language of the subtitle'), 'Japanese');
        expect(screen.queryByRole('switch')).not.toBeInTheDocument();
        expect(screen.getByText('Proofreading (the text only)')).toBeInTheDocument();
        await vi.waitFor(() => {
            expect(confirmButton()).toBeEnabled();
        });
        await user.click(confirmButton());
        expect(onConfirm).toHaveBeenCalledWith({ audioLanguage: 'Japanese', language: 'Japanese', proofread: true });
        start.resolve({ ok: true, count: 3 });
        await vi.waitFor(() => {
            expect(onClose).toHaveBeenCalledTimes(1);
        });
    });
});
