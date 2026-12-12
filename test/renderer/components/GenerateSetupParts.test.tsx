// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEFAULT_SETTINGS } from '@shared/constants';
import { createTranslator } from '@shared/i18n';
import { GenerateLanguages, SentFacts } from '@renderer/components/GenerateSetupParts';

const t = createTranslator('en');

function optionValues(label: string): string[] {
    return within(screen.getByLabelText(label))
        .getAllByRole('option')
        .map((option) => {
            return (option as HTMLOptionElement).value;
        });
}

describe('GenerateLanguages', () => {
    function renderLanguages(disabled = false) {
        const onAudioLanguage = vi.fn();
        const onLanguage = vi.fn();
        render(<GenerateLanguages audioLanguage="Korean" language="Spanish" plan="transcribe-translate" disabled={disabled} onAudioLanguage={onAudioLanguage} onLanguage={onLanguage} t={t} />);
        return { onAudioLanguage, onLanguage };
    }

    it('shows the two languages chosen, with every language offered, and the plan they make', () => {
        renderLanguages();
        expect(screen.getByLabelText('Language of the audio')).toHaveValue('Korean');
        expect(screen.getByLabelText('Language of the subtitle')).toHaveValue('Spanish');
        expect(optionValues('Language of the audio')).toEqual(['Japanese', 'English', 'Chinese', 'Korean', 'Spanish', 'Portuguese', 'French', 'German', 'Italian', 'Russian', 'Arabic', 'Turkish', 'Indonesian']);
        expect(optionValues('Language of the subtitle')).toEqual(['Portuguese (Brazil)', 'Portuguese', 'Spanish', 'English', 'French', 'German', 'Italian', 'Russian', 'Japanese', 'Chinese', 'Korean', 'Arabic', 'Turkish', 'Indonesian']);
        expect(screen.getByTestId('generate-plan')).toHaveTextContent('The audio is transcribed in Korean, then the text is translated into Spanish.');
        expect(screen.getByTestId('generate-plan')).toHaveClass('generate__plan');
        expect(document.querySelector('.generate__languages .generate__arrow')).toHaveAttribute('aria-hidden', 'true');
    });

    it('tells each choice apart', async () => {
        const user = userEvent.setup();
        const { onAudioLanguage, onLanguage } = renderLanguages();
        await user.selectOptions(screen.getByLabelText('Language of the audio'), 'English');
        expect(onAudioLanguage).toHaveBeenCalledTimes(1);
        expect(onAudioLanguage).toHaveBeenCalledWith('English');
        expect(onLanguage).not.toHaveBeenCalled();
        await user.selectOptions(screen.getByLabelText('Language of the subtitle'), 'German');
        expect(onLanguage).toHaveBeenCalledTimes(1);
        expect(onLanguage).toHaveBeenCalledWith('German');
    });

    it('turns both choices off when it is told to', () => {
        renderLanguages(true);
        expect(screen.getByLabelText('Language of the audio')).toBeDisabled();
        expect(screen.getByLabelText('Language of the subtitle')).toBeDisabled();
    });
});

describe('SentFacts', () => {
    it('says what is sent: the audio as given, the speech service, the translation and the cost given', () => {
        render(<SentFacts audio="12 episodes" cost="It costs." translating settings={{ ...DEFAULT_SETTINGS, translateModel: 'chat-model' }} t={t} />);
        const region = screen.getByRole('region', { name: 'What will be sent' });
        expect(region).toHaveClass('generate__card');
        expect(region).toHaveTextContent('Only the audio of the episode is sent, never the video.');
        expect(screen.getByTestId('generate-estimate')).toHaveTextContent('12 episodes');
        expect(
            Array.from(region.querySelectorAll('dt, dd')).map((item) => {
                return item.textContent;
            })
        ).toEqual(['Audio', '12 episodes', 'Speech to text', 'OpenAI (gpt-transcribe) · gpt-transcribe', 'Translation (the text only)', 'ChatGPT (OpenAI) · chat-model']);
        expect(within(region).getByText('It costs.')).toHaveClass('modal__hint');
    });

    it('leaves out the translation when the plan has none, and marks a model that is not set', () => {
        render(<SentFacts audio="1 min" cost="Cost." translating={false} settings={{ ...DEFAULT_SETTINGS, transcribeProvider: 'custom', transcribeModel: '' }} t={t} />);
        const region = screen.getByRole('region', { name: 'What will be sent' });
        expect(
            Array.from(region.querySelectorAll('dt, dd')).map((item) => {
                return item.textContent;
            })
        ).toEqual(['Audio', '1 min', 'Speech to text', 'Other (OpenAI-compatible) · —']);
    });

    it('marks a translation model that is not set', () => {
        render(<SentFacts audio="1 min" cost="Cost." translating settings={DEFAULT_SETTINGS} t={t} />);
        expect(screen.getByRole('region', { name: 'What will be sent' })).toHaveTextContent('ChatGPT (OpenAI) · —');
    });
});
