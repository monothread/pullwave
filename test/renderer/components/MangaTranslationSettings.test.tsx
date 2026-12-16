// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { TRANSLATION_LANGUAGES } from '@shared/anime';
import { DEFAULT_SETTINGS } from '@shared/constants';
import type { Settings } from '@shared/types';
import { MangaTranslationSettings } from '@renderer/components/MangaTranslationSettings';
import { INITIAL_LLM_STATUS, useAppStore } from '@renderer/store/appStore';
import { installMockApi, type MockApiHandle } from '../../helpers/mockApi';

let mock: MockApiHandle;

beforeEach(() => {
    mock = installMockApi();
    useAppStore.setState({ llmStatus: INITIAL_LLM_STATUS, settings: DEFAULT_SETTINGS });
});

async function renderSettings(overrides: Partial<Settings> = {}) {
    const change = vi.fn();
    const edit = vi.fn();
    const changeMany = vi.fn();
    render(<MangaTranslationSettings draft={{ ...DEFAULT_SETTINGS, animeSubtitles: 'Portuguese', translateProvider: 'openai', translateModel: 'model-x', ...overrides }} change={change} edit={edit} changeMany={changeMany} />);
    await vi.waitFor(() => {
        expect(mock.api.getLlmStatus).toHaveBeenCalled();
    });
    return { change, edit, changeMany };
}

function optionsOf(label: string): Array<[string, string | null]> {
    return Array.from(screen.getByLabelText(label).querySelectorAll('option')).map((option) => {
        return [option.value, option.textContent];
    });
}

describe('MangaTranslationSettings', () => {
    it('offers the language of the subtitles, said by its name, and then every language', async () => {
        const { change } = await renderSettings();
        expect(screen.getByLabelText('Translate the chapters into')).toHaveValue('subtitles');
        expect(optionsOf('Translate the chapters into')).toEqual([
            ['subtitles', 'Same as the anime subtitles (Portuguese (Brazil))'],
            ...TRANSLATION_LANGUAGES.map((language) => {
                return [language, language];
            })
        ]);
        fireEvent.change(screen.getByLabelText('Translate the chapters into'), { target: { value: 'Spanish' } });
        expect(change.mock.calls).toEqual([['mangaTranslationLanguage', 'Spanish']]);
    });

    it('uses the model of the subtitles at first, saying which one, and asks for nothing more', async () => {
        const { changeMany } = await renderSettings();
        expect(screen.getByLabelText('Provider')).toHaveValue('subtitles');
        expect(optionsOf('Provider')).toEqual([
            ['subtitles', 'Same as the anime subtitles (ChatGPT (OpenAI), model-x)'],
            ['openai', 'ChatGPT (OpenAI)'],
            ['anthropic', 'Claude (Anthropic)'],
            ['gemini', 'Gemini (Google)'],
            ['deepseek', 'DeepSeek'],
            ['glm', 'GLM (Zhipu)'],
            ['kimi', 'Kimi (Moonshot)'],
            ['custom', 'Other (OpenAI-compatible)']
        ]);
        ['Model', 'Thinking level', 'Address (optional)', 'Token (API key)'].forEach((label) => {
            expect(screen.queryByLabelText(label)).not.toBeInTheDocument();
        });
        expect(screen.getByText('The model has to accept images: it reads the balloons from the page.')).toBeInTheDocument();
        fireEvent.change(screen.getByLabelText('Provider'), { target: { value: 'gemini' } });
        expect(changeMany.mock.calls).toEqual([[{ mangaTranslateProvider: 'gemini', mangaTranslateModel: '', mangaTranslateThinkingLevel: 'default', mangaTranslateBaseUrl: '', mangaTranslateSetups: {} }]]);
    });

    it('turns on the text over the drawing, saying that the drawing is made up and what is downloaded', async () => {
        const { change } = await renderSettings();
        const toggle = screen.getByRole('switch', { name: 'Also translate the text over the drawing' });
        expect(toggle).not.toBeChecked();
        expect(screen.getByText(/it is made up, not recovered.*a model of 207 MB is downloaded/)).toBeInTheDocument();
        fireEvent.click(toggle);
        expect(change.mock.calls).toEqual([['mangaTranslateOverArt', true]]);
    });

    it('names only the provider while the subtitles have no model', async () => {
        await renderSettings({ translateModel: '' });
        expect(optionsOf('Provider')[0]).toEqual(['subtitles', 'Same as the anime subtitles (ChatGPT (OpenAI))']);
    });

    it('has the same fields as the anime for a model of its own, and never changes the ones of the anime', async () => {
        const { change, edit } = await renderSettings({ mangaTranslateProvider: 'gemini', mangaTranslateModel: 'vision-x', mangaTranslateThinkingLevel: 'low', mangaTranslateBaseUrl: 'http://x/v1' });
        expect(screen.getByLabelText('Model')).toHaveValue('vision-x');
        expect(screen.getByLabelText('Thinking level')).toHaveValue('low');
        expect(screen.getByLabelText('Address (optional)')).toHaveValue('http://x/v1');
        expect(screen.getByLabelText('Address (optional)')).toHaveAttribute('placeholder', 'https://generativelanguage.googleapis.com/v1beta');
        fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'vision-y' } });
        fireEvent.change(screen.getByLabelText('Address (optional)'), { target: { value: '' } });
        fireEvent.change(screen.getByLabelText('Thinking level'), { target: { value: 'high' } });
        expect(edit.mock.calls).toEqual([
            ['mangaTranslateModel', 'vision-y'],
            ['mangaTranslateBaseUrl', '']
        ]);
        expect(change.mock.calls).toEqual([['mangaTranslateThinkingLevel', 'high']]);
    });

    it.each([
        ['gemini', 'gemini'],
        ['custom', 'manga-custom']
    ] as const)('saves the token of %s in the slot %s', async (mangaTranslateProvider, slot) => {
        const user = userEvent.setup();
        mock.api.getLlmStatus.mockResolvedValue({ canStore: true, providers: ['custom'] });
        await renderSettings({ mangaTranslateProvider });
        expect(screen.getByText('No token is saved for this provider.')).toBeInTheDocument();
        await user.type(screen.getByLabelText('Token (API key)'), 'fake-token');
        await user.click(screen.getByRole('button', { name: 'SAVE TOKEN' }));
        expect(mock.api.setLlmToken).toHaveBeenCalledWith(slot, 'fake-token');
    });

    it('says that a token cannot be kept here only when one would be needed', async () => {
        mock.api.getLlmStatus.mockResolvedValue({ canStore: false, providers: [] });
        await renderSettings({ mangaTranslateProvider: 'gemini' });
        expect(await screen.findByRole('alert')).toHaveTextContent('This system has no keyring to keep the token safely');
    });

    it('says nothing about the keyring while it uses the model of the subtitles', async () => {
        mock.api.getLlmStatus.mockResolvedValue({ canStore: false, providers: [] });
        await renderSettings();
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
});
