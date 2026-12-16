// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { AUTOSAVE_DELAY_MS } from '@renderer/hooks/useAutoSaveSettings';
import { DEFAULT_SETTINGS, THEME_FAMILY_IDS, THEME_MODES } from '@shared/constants';
import type { DiskSection, DiskUsage } from '@shared/types';
import { SettingsPanel } from '@renderer/components/SettingsPanel';
import { UNSUPPORTED_STATUS, useAnimeStore } from '@renderer/store/animeStore';
import { INITIAL_APP_UPDATE, useAppStore } from '@renderer/store/appStore';
import { useMangaStore } from '@renderer/store/mangaStore';
import { useProgramsStore } from '@renderer/store/programsStore';
import { useUiPrefsStore } from '@renderer/store/uiPrefsStore';
import { makeAnime, makeEpisode, makeStatus } from '../../helpers/animeFixtures';
import { makeChapterRecord, makeLibraryManga, makeMangaStatus, makeSource } from '../../helpers/mangaFixtures';
import { APP_UPDATE_IDLE, installMockApi, makeProgramsStatus, type MockApiHandle } from '../../helpers/mockApi';

let mock: MockApiHandle;
const initial = useAppStore.getState();

beforeEach(() => {
    vi.useFakeTimers();
    mock = installMockApi();
    useAnimeStore.setState({ status: UNSUPPORTED_STATUS, library: [], migration: null });
    useAppStore.setState({ ...initial, settings: DEFAULT_SETTINGS, notice: null, appUpdate: INITIAL_APP_UPDATE, traySupport: null, browsers: null });
    useProgramsStore.setState({ status: makeProgramsStatus(), updates: {}, versions: null, checking: false, working: {}, results: {} });
});

afterEach(() => {
    vi.useRealTimers();
});

async function advance(ms: number): Promise<void> {
    await act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
    });
}

async function flushPromises(): Promise<void> {
    await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
    });
}

function type(label: string, value: string): void {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

describe('SettingsPanel layout', () => {
    it('renders the sections of the whole app with the stored values', () => {
        render(<SettingsPanel scope="global" />);
        ['APPEARANCE & WINDOW', 'APP UPDATES'].forEach((legend) => {
            expect(screen.getByText(legend)).toBeInTheDocument();
        });
        ['OUTPUT', 'QUALITY & FORMAT', 'PLAYLISTS & SUBTITLES', 'LIVE STREAMS', 'BROWSER COOKIES', 'YT-DLP', 'ADVANCED', 'FOLDER & LIBRARY', 'NEW EPISODES', 'FOLDER & FORMAT', 'NEW CHAPTERS'].forEach((legend) => {
            expect(screen.queryByText(legend, { selector: 'legend' })).not.toBeInTheDocument();
        });
        expect(screen.getByLabelText('Light or dark mode')).toHaveValue('device');
        expect(screen.queryByLabelText('Performance mode')).not.toBeInTheDocument();
        expect(screen.getByLabelText('Language')).toHaveValue('device');
        expect(screen.getByLabelText('Time zone')).toHaveValue('device');
        expect(screen.getByLabelText('Keep running in the system tray when the window is closed')).not.toBeChecked();
        expect(screen.getByLabelText('Check for updates on startup')).toBeChecked();
        expect(screen.queryByLabelText('Download folder')).not.toBeInTheDocument();
        expect(screen.queryByLabelText('Anime download folder')).not.toBeInTheDocument();
    });

    it('renders the sections of the video downloader with the stored values', () => {
        render(<SettingsPanel scope="downloads" />);
        ['OUTPUT', 'QUALITY & FORMAT', 'PLAYLISTS & SUBTITLES', 'LIVE STREAMS', 'BROWSER COOKIES', 'Status of the programs', 'ADVANCED'].forEach((legend) => {
            expect(screen.getByText(legend)).toBeInTheDocument();
        });
        ['APPEARANCE & WINDOW', 'APP UPDATES', 'FOLDER & LIBRARY', 'NEW EPISODES', 'FOLDER & FORMAT', 'NEW CHAPTERS'].forEach((legend) => {
            expect(screen.queryByText(legend)).not.toBeInTheDocument();
        });
        expect(screen.queryByLabelText('Light or dark mode')).not.toBeInTheDocument();
        expect(screen.queryByLabelText('Performance mode')).not.toBeInTheDocument();
        expect(screen.queryByLabelText('Language')).not.toBeInTheDocument();
        expect(screen.queryByLabelText('Time zone')).not.toBeInTheDocument();
        expect(screen.queryByLabelText('Check for updates on startup')).not.toBeInTheDocument();
        expect(screen.queryByLabelText('Anime download folder')).not.toBeInTheDocument();
        expect(screen.getByLabelText('Download folder')).toHaveValue('');
        expect(screen.getByLabelText('Max title length (characters)')).toHaveValue(80);
        expect(screen.getByLabelText('Video quality')).toHaveValue('best');
        expect(screen.getByLabelText('Video container')).toHaveValue('mp4');
        expect(screen.getByLabelText('Audio only')).not.toBeChecked();
        expect(screen.getByLabelText('Audio format')).toHaveValue('mp3');
        expect(screen.getByLabelText('Use cookies from my browser')).not.toBeChecked();
        expect(screen.getByLabelText('Browser')).toHaveValue('');
        expect(screen.queryByLabelText('Simultaneous downloads')).not.toBeInTheDocument();
        expect(screen.queryByText('Simultaneous downloads')).not.toBeInTheDocument();
    });

    it('renders the section of the anime with the stored values and nothing else', () => {
        useAnimeStore.setState({ status: makeStatus() });
        render(<SettingsPanel scope="anime" />);
        ['FOLDER & LIBRARY', 'DOWNLOADS', 'NEW EPISODES'].forEach((legend) => {
            expect(screen.getByText(legend, { selector: 'legend' })).toBeInTheDocument();
        });
        ['APPEARANCE & WINDOW', 'APP UPDATES', 'OUTPUT', 'QUALITY & FORMAT', 'PLAYLISTS & SUBTITLES', 'LIVE STREAMS', 'BROWSER COOKIES', 'YT-DLP', 'ADVANCED'].forEach((legend) => {
            expect(screen.queryByText(legend)).not.toBeInTheDocument();
        });
        expect(screen.getByLabelText('Anime download folder')).toHaveValue('');
        expect(screen.queryByLabelText('Anime quality')).not.toBeInTheDocument();
        expect(screen.queryByLabelText('Anime audio')).not.toBeInTheDocument();
        expect(screen.queryByLabelText('Download folder')).not.toBeInTheDocument();
        expect(screen.queryByLabelText('Light or dark mode')).not.toBeInTheDocument();
        expect(screen.queryByLabelText('Time zone')).not.toBeInTheDocument();
    });

    it.each(['global', 'downloads', 'anime'] as const)('has no save button and explains that changes are saved automatically in the %s settings', (scope) => {
        useAnimeStore.setState({ status: makeStatus() });
        render(<SettingsPanel scope={scope} />);
        expect(screen.queryByRole('button', { name: 'SAVE SETTINGS' })).not.toBeInTheDocument();
        expect(screen.getByText('Changes are saved automatically.')).toBeInTheDocument();
    });

    it('lists the resolution options with readable labels', () => {
        render(<SettingsPanel scope="downloads" />);
        const options = Array.from(screen.getByLabelText('Video quality').querySelectorAll('option')).map((option) => {
            return option.textContent;
        });
        expect(options).toEqual(['Best available', 'Up to 2160p', 'Up to 1440p', 'Up to 1080p', 'Up to 720p', 'Up to 480p']);
    });
});

describe('SettingsPanel without the start tab', () => {
    it.each(['global', 'anime', 'manga'] as const)('has no field "Open on" in the %s settings: the app always opens on the home screen', (scope) => {
        render(<SettingsPanel scope={scope} />);
        expect(screen.queryByLabelText('Open on')).not.toBeInTheDocument();
        expect(screen.queryByText('The section the home screen shows first, and where its big button goes when there is nothing to go on with. The app always opens on the home screen.')).not.toBeInTheDocument();
    });
});

describe('SettingsPanel language', () => {
    it('lists "device" and every language named in itself', () => {
        render(<SettingsPanel scope="global" />);
        const select = screen.getByLabelText('Language');
        expect(select).toHaveValue('device');
        const options = Array.from(select.querySelectorAll('option')).map((option) => {
            return [option.getAttribute('value'), option.textContent];
        });
        expect(options).toEqual([
            ['device', 'Device (follows the system)'],
            ['en', 'English'],
            ['pt', 'Português'],
            ['es', 'Español'],
            ['zh', '中文'],
            ['ja', '日本語']
        ]);
        expect(screen.getByText('Device uses the language of your system when it is available, otherwise English.')).toBeInTheDocument();
    });

    it.each(['en', 'pt', 'es', 'zh', 'ja'] as const)('saves right away when the language changes to "%s"', async (language) => {
        render(<SettingsPanel scope="global" />);
        fireEvent.change(screen.getByLabelText('Language'), { target: { value: language } });
        await flushPromises();
        expect(mock.api.saveSettings).toHaveBeenCalledTimes(1);
        expect(mock.api.saveSettings).toHaveBeenCalledWith({ ...DEFAULT_SETTINGS, language });
    });

    it('renders the sections of the whole app in the saved language', () => {
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, language: 'pt' } });
        render(<SettingsPanel scope="global" />);
        ['APARÊNCIA E JANELA', 'ATUALIZAÇÕES DO APLICATIVO'].forEach((legend) => {
            expect(screen.getByText(legend)).toBeInTheDocument();
        });
        expect(screen.getByLabelText('Idioma')).toHaveValue('pt');
        expect(screen.getByLabelText('Fuso horário')).toHaveValue('device');
        expect(screen.getByLabelText('Modo claro ou escuro')).toBeInTheDocument();
        expect(screen.queryByLabelText('Modo desempenho')).not.toBeInTheDocument();
        expect(screen.getByText('As alterações são salvas automaticamente.')).toBeInTheDocument();
    });
});

describe('SettingsPanel time zone', () => {
    it('lists device first and readable IANA time zones with a hint', () => {
        render(<SettingsPanel scope="global" />);
        const select = screen.getByLabelText('Time zone');
        expect(select).toHaveValue('device');
        const options = Array.from(select.querySelectorAll('option'));
        expect(options[0]).toHaveAttribute('value', 'device');
        expect(options[0]).toHaveTextContent('Device (follows the system)');
        expect(within(select).getByRole('option', { name: 'America/Sao Paulo' })).toHaveValue('America/Sao_Paulo');
        expect(within(select).getByRole('option', { name: 'Asia/Tokyo' })).toHaveValue('Asia/Tokyo');
        expect(within(select).getByRole('option', { name: 'UTC' })).toHaveValue('UTC');
        expect(screen.getByText('Device uses the time zone of your system. Applies to dates and times across the app.')).toBeInTheDocument();
    });

    it.each(['Asia/Tokyo', 'America/Sao_Paulo', 'UTC', 'device'])('saves right away when the time zone changes to "%s"', async (timeZone) => {
        if (timeZone === 'device') {
            useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, timeZone: 'UTC' } });
        }
        render(<SettingsPanel scope="global" />);
        fireEvent.change(screen.getByLabelText('Time zone'), { target: { value: timeZone } });
        await flushPromises();
        expect(mock.api.saveSettings).toHaveBeenCalledTimes(1);
        expect(mock.api.saveSettings).toHaveBeenCalledWith({ ...DEFAULT_SETTINGS, timeZone });
    });
});

describe('SettingsPanel language in other scopes', () => {

    it('renders the sections of the video downloader in the saved language', () => {
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, language: 'pt' } });
        render(<SettingsPanel scope="downloads" />);
        ['SAÍDA', 'QUALIDADE E FORMATO', 'PLAYLISTS E LEGENDAS', 'TRANSMISSÕES AO VIVO', 'COOKIES DO NAVEGADOR', 'Status dos programas', 'AVANÇADO'].forEach((legend) => {
            expect(screen.getByText(legend)).toBeInTheDocument();
        });
        expect(screen.getByText('As alterações são salvas automaticamente.')).toBeInTheDocument();
        const resolutions = Array.from(screen.getByLabelText('Qualidade do vídeo').querySelectorAll('option')).map((option) => {
            return option.textContent;
        });
        expect(resolutions).toEqual(['A melhor disponível', 'Até 2160p', 'Até 1440p', 'Até 1080p', 'Até 720p', 'Até 480p']);
    });

    it('translates the browser warning', async () => {
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, language: 'es', useBrowserCookies: true } });
        mock.api.listBrowsers.mockResolvedValue([]);
        render(<SettingsPanel scope="downloads" />);
        await flushPromises();
        expect(screen.getByText('No se encontró ningún navegador con cookies guardadas en este sistema.')).toBeInTheDocument();
    });

    it('translates the tray warning', async () => {
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, language: 'es', closeToTray: true } });
        mock.api.getTraySupport.mockResolvedValue({ available: false, reason: 'Sin bandeja.' });
        render(<SettingsPanel scope="global" />);
        await flushPromises();
        expect(screen.getByText('Sin bandeja.')).toBeInTheDocument();
    });

    it('translates the status of the programs', () => {
        useAppStore.setState({
            settings: { ...DEFAULT_SETTINGS, language: 'ja' },
            binaries: { ytdlp: { found: true, path: '/bin/yt-dlp', version: '2026.08.19', source: 'installed' }, ffmpeg: { found: false, path: '', version: null, source: 'installed' } }
        });
        render(<SettingsPanel scope="downloads" />);
        expect(screen.getByText('バージョン 2026.08.19')).toBeInTheDocument();
    });

    it('translates the app update summary', () => {
        useAppStore.setState({
            settings: { ...DEFAULT_SETTINGS, language: 'ja' },
            appUpdate: { ...INITIAL_APP_UPDATE, status: 'not-available', currentVersion: '0.4.1' }
        });
        render(<SettingsPanel scope="global" />);
        expect(screen.getByText('最新バージョンです（0.4.1）。')).toBeInTheDocument();
    });
});

describe('SettingsPanel auto-save of toggles and selects (immediate)', () => {
    it.each([
        ['Restrict file names (ASCII only)', 'restrictFilenames'],
        ['Audio only', 'audioOnly'],
        ['Use cookies from my browser', 'useBrowserCookies'],
        ['Download whole playlist', 'downloadPlaylist'],
        ['Download subtitles', 'writeSubtitles'],
        ['Include auto-generated subtitles', 'autoSubtitles'],
        ['Embed subtitles in the video', 'embedSubtitles'],
        ['Record live streams from the start', 'liveFromStart'],
        ['Wait for scheduled live streams to start', 'waitForLive']
    ] as const)('saves right away when "%s" is toggled', async (label, key) => {
        render(<SettingsPanel scope="downloads" />);
        fireEvent.click(screen.getByLabelText(label));
        await flushPromises();
        expect(mock.api.saveSettings).toHaveBeenCalledTimes(1);
        expect(mock.api.saveSettings).toHaveBeenCalledWith({ ...DEFAULT_SETTINGS, [key]: true });
    });

    it('saves right away when "Keep running in the system tray when the window is closed" is toggled', async () => {
        render(<SettingsPanel scope="global" />);
        fireEvent.click(screen.getByLabelText('Keep running in the system tray when the window is closed'));
        await flushPromises();
        expect(mock.api.saveSettings).toHaveBeenCalledTimes(1);
        expect(mock.api.saveSettings).toHaveBeenCalledWith({ ...DEFAULT_SETTINGS, closeToTray: true });
    });

    it('has the partial file cleanup on by default and saves right away when it is turned off', async () => {
        render(<SettingsPanel scope="downloads" />);
        const toggle = screen.getByLabelText('Delete partial files when a download fails or is cancelled');
        expect(toggle).toBeChecked();
        expect(screen.getByText('Live recordings are always kept, because they can still be saved. A retry starts over once the partial file is gone.')).toBeInTheDocument();
        fireEvent.click(toggle);
        await flushPromises();
        expect(mock.api.saveSettings).toHaveBeenCalledTimes(1);
        expect(mock.api.saveSettings).toHaveBeenCalledWith({ ...DEFAULT_SETTINGS, deletePartialsOnFailure: false });
    });

    it('saves right away when "Check for updates on startup" is turned off', async () => {
        render(<SettingsPanel scope="global" />);
        fireEvent.click(screen.getByLabelText('Check for updates on startup'));
        await flushPromises();
        expect(mock.api.saveSettings).toHaveBeenCalledWith({ ...DEFAULT_SETTINGS, checkUpdatesOnStart: false });
    });

    it.each([
        ['Video quality', '1080', 'maxResolution'],
        ['Video container', 'webm', 'videoContainer'],
        ['Audio format', 'opus', 'audioFormat']
    ] as const)('saves right away when "%s" changes', async (label, value, key) => {
        render(<SettingsPanel scope="downloads" />);
        fireEvent.change(screen.getByLabelText(label), { target: { value } });
        await flushPromises();
        expect(mock.api.saveSettings).toHaveBeenCalledTimes(1);
        expect(mock.api.saveSettings).toHaveBeenCalledWith({ ...DEFAULT_SETTINGS, [key]: value });
    });

    it('shows the saved status after saving', async () => {
        render(<SettingsPanel scope="downloads" />);
        fireEvent.click(screen.getByLabelText('Audio only'));
        await flushPromises();
        expect(screen.getByText('All changes saved.')).toBeInTheDocument();
    });
});

describe('SettingsPanel auto-save of text and number fields (2 s after typing)', () => {
    it.each([
        ['Download folder', '/media', 'downloadDir', '/media'],
        ['Max title length (characters)', '60', 'maxTitleLength', 60],
        ['Browser profile (optional)', 'Profile 1', 'cookiesProfile', 'Profile 1'],
        ['Subtitle languages', 'fr', 'subtitleLangs', 'fr'],
        ['Speed limit', '2M', 'rateLimit', '2M'],
        ['yt-dlp path', '/opt/yt-dlp', 'ytdlpPath', '/opt/yt-dlp'],
        ['ffmpeg path', '/opt/ffmpeg', 'ffmpegPath', '/opt/ffmpeg'],
        ['JavaScript runtime', 'node', 'jsRuntime', 'node'],
        ['Extra yt-dlp arguments', '--no-mtime', 'extraArgs', '--no-mtime']
    ] as const)('saves "%s" only after the delay', async (label, typed, key, expected) => {
        render(<SettingsPanel scope="downloads" />);
        type(label, typed);
        expect(screen.getByText('Unsaved changes…')).toBeInTheDocument();
        await advance(AUTOSAVE_DELAY_MS - 1);
        expect(mock.api.saveSettings).not.toHaveBeenCalled();
        await advance(1);
        expect(mock.api.saveSettings).toHaveBeenCalledTimes(1);
        expect(mock.api.saveSettings).toHaveBeenCalledWith({ ...DEFAULT_SETTINGS, [key]: expected });
        expect(screen.getByText('All changes saved.')).toBeInTheDocument();
    });

    it('waits for the user to stop typing and saves a single time with the final value', async () => {
        render(<SettingsPanel scope="downloads" />);
        type('Download folder', '/m');
        await advance(1500);
        type('Download folder', '/media');
        await advance(1500);
        expect(mock.api.saveSettings).not.toHaveBeenCalled();
        await advance(500);
        expect(mock.api.saveSettings).toHaveBeenCalledTimes(1);
        expect(mock.api.saveSettings).toHaveBeenCalledWith({ ...DEFAULT_SETTINGS, downloadDir: '/media' });
    });

    it('shows the sanitized value returned by the save', async () => {
        mock.api.saveSettings.mockResolvedValueOnce({ ...DEFAULT_SETTINGS, maxTitleLength: 200 });
        render(<SettingsPanel scope="downloads" />);
        type('Max title length (characters)', '9999');
        expect(screen.getByLabelText('Max title length (characters)')).toHaveValue(9999);
        await advance(AUTOSAVE_DELAY_MS);
        expect(screen.getByLabelText('Max title length (characters)')).toHaveValue(200);
    });

    it('updates the store settings after saving', async () => {
        render(<SettingsPanel scope="downloads" />);
        type('Download folder', '/media');
        await advance(AUTOSAVE_DELAY_MS);
        expect(useAppStore.getState().settings.downloadDir).toBe('/media');
    });

    it('saves pending edits when the panel is closed before the delay ends', () => {
        const { unmount } = render(<SettingsPanel scope="downloads" />);
        type('Download folder', '/media');
        unmount();
        expect(mock.api.saveSettings).toHaveBeenCalledWith({ ...DEFAULT_SETTINGS, downloadDir: '/media' });
    });

    it('shows an error status when saving fails', async () => {
        mock.api.saveSettings.mockRejectedValueOnce(new Error('disk full'));
        render(<SettingsPanel scope="downloads" />);
        fireEvent.click(screen.getByLabelText('Audio only'));
        await flushPromises();
        expect(screen.getByText('Could not save the settings.')).toBeInTheDocument();
    });

    it('keeps every edit when several fields change in a row', async () => {
        render(<SettingsPanel scope="downloads" />);
        fireEvent.click(screen.getByLabelText('Audio only'));
        type('Download folder', '/media');
        fireEvent.change(screen.getByLabelText('Audio format'), { target: { value: 'opus' } });
        await advance(AUTOSAVE_DELAY_MS);
        expect(mock.api.saveSettings).toHaveBeenLastCalledWith({
            ...DEFAULT_SETTINGS,
            audioOnly: true,
            downloadDir: '/media',
            audioFormat: 'opus'
        });
    });
});

describe('SettingsPanel folder chooser', () => {
    it('fills the folder from the directory chooser and saves it right away', async () => {
        mock.api.chooseDirectory.mockResolvedValueOnce('/picked/dir');
        render(<SettingsPanel scope="downloads" />);
        fireEvent.click(screen.getByRole('button', { name: 'BROWSE' }));
        await flushPromises();
        expect(screen.getByLabelText('Download folder')).toHaveValue('/picked/dir');
        expect(mock.api.saveSettings).toHaveBeenCalledWith({ ...DEFAULT_SETTINGS, downloadDir: '/picked/dir' });
    });

    it('keeps the folder unchanged and does not save when the chooser is cancelled', async () => {
        mock.api.chooseDirectory.mockResolvedValueOnce(null);
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, downloadDir: '/keep' } });
        render(<SettingsPanel scope="downloads" />);
        fireEvent.click(screen.getByRole('button', { name: 'BROWSE' }));
        await flushPromises();
        expect(mock.api.chooseDirectory).toHaveBeenCalledTimes(1);
        expect(screen.getByLabelText('Download folder')).toHaveValue('/keep');
        expect(mock.api.saveSettings).not.toHaveBeenCalled();
    });
});

describe('SettingsPanel app updates', () => {
    it('shows the startup update check enabled by default', () => {
        render(<SettingsPanel scope="global" />);
        expect(screen.getByLabelText('Check for updates on startup')).toBeChecked();
    });

    it('shows the app update summary and checks for updates on demand', async () => {
        useAppStore.setState({ appUpdate: { ...APP_UPDATE_IDLE, currentVersion: '0.1.0' } });
        render(<SettingsPanel scope="global" />);
        expect(screen.getByText('Current version: 0.1.0')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'CHECK FOR UPDATES' }));
        await flushPromises();
        expect(mock.api.checkAppUpdate).toHaveBeenCalledTimes(1);
    });

    it.each(['checking', 'downloading'] as const)('disables the check button while %s', (status) => {
        useAppStore.setState({ appUpdate: { ...APP_UPDATE_IDLE, status, version: '0.2.0' } });
        render(<SettingsPanel scope="global" />);
        expect(screen.getByRole('button', { name: 'CHECK FOR UPDATES' })).toBeDisabled();
    });

    it('offers the update action when a new version is available', async () => {
        useAppStore.setState({ appUpdate: { ...APP_UPDATE_IDLE, status: 'available', version: '0.2.0' } });
        render(<SettingsPanel scope="global" />);
        expect(screen.getByText('Version 0.2.0 is available.')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'UPDATE TO 0.2.0' }));
        await flushPromises();
        expect(mock.api.downloadAppUpdate).toHaveBeenCalledTimes(1);
    });
});

describe('SettingsPanel scopes and what they load', () => {
    it.each(['global', 'anime'] as const)('does not look for browsers in the %s settings', async (scope) => {
        useAnimeStore.setState({ status: makeStatus() });
        render(<SettingsPanel scope={scope} />);
        await flushPromises();
        expect(mock.api.listBrowsers).not.toHaveBeenCalled();
    });

    it.each(['downloads', 'anime'] as const)('does not check the system tray in the %s settings', async (scope) => {
        useAnimeStore.setState({ status: makeStatus() });
        render(<SettingsPanel scope={scope} />);
        await flushPromises();
        expect(mock.api.getTraySupport).not.toHaveBeenCalled();
    });

    it('shows the same saved settings in every scope', () => {
        useAnimeStore.setState({ status: makeStatus() });
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, themeMode: 'dark', downloadDir: '/media', animeDownloadDir: '/anime' } });
        const global = render(<SettingsPanel scope="global" />);
        expect(screen.getByLabelText('Light or dark mode')).toHaveValue('dark');
        global.unmount();
        const downloads = render(<SettingsPanel scope="downloads" />);
        expect(screen.getByLabelText('Download folder')).toHaveValue('/media');
        downloads.unmount();
        render(<SettingsPanel scope="anime" />);
        expect(screen.getByLabelText('Anime download folder')).toHaveValue('/anime');
    });

    it('keeps what was edited in one scope when another one is shown next', async () => {
        render(<SettingsPanel scope="downloads" />).unmount();
        const first = render(<SettingsPanel scope="downloads" />);
        type('Download folder', '/media');
        first.unmount();
        expect(mock.api.saveSettings).toHaveBeenCalledWith({ ...DEFAULT_SETTINGS, downloadDir: '/media' });
        await flushPromises();
        render(<SettingsPanel scope="global" />);
        fireEvent.change(screen.getByLabelText('Light or dark mode'), { target: { value: 'dark' } });
        await flushPromises();
        expect(mock.api.saveSettings).toHaveBeenLastCalledWith({ ...DEFAULT_SETTINGS, downloadDir: '/media', themeMode: 'dark' });
    });
});

describe('SettingsPanel browser cookies', () => {
    const ORIGIN = {
        label: 'Brave Origin',
        engine: 'brave' as const,
        dataDir: '/home/a/.config/BraveSoftware/Brave-Origin',
        profiles: [
            { id: 'Default', name: 'Personal' },
            { id: 'Profile 1', name: 'Work' }
        ]
    };
    const FIREFOX = {
        label: 'Firefox',
        engine: 'firefox' as const,
        dataDir: '/home/a/.mozilla/firefox',
        profiles: [{ id: 'abc.default-release', name: 'abc.default-release' }]
    };

    function optionTexts(): Array<string | null> {
        return Array.from(screen.getByLabelText('Browser').querySelectorAll('option')).map((option) => {
            return option.textContent;
        });
    }

    it('loads the detected browsers when opened', async () => {
        render(<SettingsPanel scope="downloads" />);
        await flushPromises();
        expect(mock.api.listBrowsers).toHaveBeenCalledTimes(1);
        expect(mock.api.listBrowsers).toHaveBeenCalledWith(false);
    });

    it('lists only the detected browsers, with a placeholder while none is chosen', async () => {
        mock.api.listBrowsers.mockResolvedValue([FIREFOX, ORIGIN]);
        render(<SettingsPanel scope="downloads" />);
        await flushPromises();
        expect(optionTexts()).toEqual(['Choose a browser…', 'Firefox', 'Brave Origin']);
        expect(screen.getByLabelText('Browser')).toHaveValue('');
    });

    it('selects the saved browser and drops the placeholder', async () => {
        mock.api.listBrowsers.mockResolvedValue([FIREFOX, ORIGIN]);
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, useBrowserCookies: true, cookiesBrowser: 'brave', cookiesBrowserDir: ORIGIN.dataDir } });
        render(<SettingsPanel scope="downloads" />);
        await flushPromises();
        expect(optionTexts()).toEqual(['Firefox', 'Brave Origin']);
        expect(screen.getByLabelText('Browser')).toHaveValue(ORIGIN.dataDir);
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('saves the engine and the folder together, right away, when a browser is chosen', async () => {
        mock.api.listBrowsers.mockResolvedValue([FIREFOX, ORIGIN]);
        render(<SettingsPanel scope="downloads" />);
        await flushPromises();
        fireEvent.change(screen.getByLabelText('Browser'), { target: { value: ORIGIN.dataDir } });
        await flushPromises();
        expect(mock.api.saveSettings).toHaveBeenCalledTimes(1);
        expect(mock.api.saveSettings).toHaveBeenCalledWith({ ...DEFAULT_SETTINGS, cookiesBrowser: 'brave', cookiesBrowserDir: ORIGIN.dataDir, cookiesProfile: '' });
    });

    it('clears the saved profile when another browser is chosen', async () => {
        mock.api.listBrowsers.mockResolvedValue([FIREFOX, ORIGIN]);
        useAppStore.setState({
            settings: { ...DEFAULT_SETTINGS, useBrowserCookies: true, cookiesBrowser: 'brave', cookiesBrowserDir: ORIGIN.dataDir, cookiesProfile: 'Profile 1' }
        });
        render(<SettingsPanel scope="downloads" />);
        await flushPromises();
        fireEvent.change(screen.getByLabelText('Browser'), { target: { value: FIREFOX.dataDir } });
        await flushPromises();
        expect(mock.api.saveSettings).toHaveBeenCalledWith({
            ...DEFAULT_SETTINGS,
            useBrowserCookies: true,
            cookiesBrowser: 'firefox',
            cookiesBrowserDir: FIREFOX.dataDir,
            cookiesProfile: ''
        });
    });

    function profileOptionTexts(): Array<string | null> {
        return Array.from(screen.getByLabelText('Browser profile (optional)').querySelectorAll('option')).map((option) => {
            return option.textContent;
        });
    }

    it('shows the profiles of the chosen browser as a menu, with the names the user gave them', async () => {
        mock.api.listBrowsers.mockResolvedValue([ORIGIN]);
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, cookiesBrowser: 'brave', cookiesBrowserDir: ORIGIN.dataDir } });
        render(<SettingsPanel scope="downloads" />);
        await flushPromises();
        expect(screen.getByLabelText('Browser profile (optional)').tagName).toBe('SELECT');
        expect(profileOptionTexts()).toEqual(['Automatic (most recently used)', 'Personal (Default)', 'Work (Profile 1)']);
        expect(screen.getByLabelText('Browser profile (optional)')).toHaveValue('');
    });

    it('shows a profile whose name is its folder only once', async () => {
        mock.api.listBrowsers.mockResolvedValue([FIREFOX]);
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, cookiesBrowser: 'firefox', cookiesBrowserDir: FIREFOX.dataDir } });
        render(<SettingsPanel scope="downloads" />);
        await flushPromises();
        expect(profileOptionTexts()).toEqual(['Automatic (most recently used)', 'abc.default-release']);
    });

    it('saves the chosen profile right away', async () => {
        mock.api.listBrowsers.mockResolvedValue([ORIGIN]);
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, cookiesBrowser: 'brave', cookiesBrowserDir: ORIGIN.dataDir } });
        render(<SettingsPanel scope="downloads" />);
        await flushPromises();
        fireEvent.change(screen.getByLabelText('Browser profile (optional)'), { target: { value: 'Profile 1' } });
        await flushPromises();
        expect(mock.api.saveSettings).toHaveBeenCalledTimes(1);
        expect(mock.api.saveSettings).toHaveBeenCalledWith({
            ...DEFAULT_SETTINGS,
            cookiesBrowser: 'brave',
            cookiesBrowserDir: ORIGIN.dataDir,
            cookiesProfile: 'Profile 1'
        });
    });

    it('keeps a saved profile that no longer exists in the menu and marks it', async () => {
        mock.api.listBrowsers.mockResolvedValue([ORIGIN]);
        useAppStore.setState({
            settings: { ...DEFAULT_SETTINGS, cookiesBrowser: 'brave', cookiesBrowserDir: ORIGIN.dataDir, cookiesProfile: 'Profile 9' }
        });
        render(<SettingsPanel scope="downloads" />);
        await flushPromises();
        expect(profileOptionTexts()).toEqual(['Automatic (most recently used)', 'Personal (Default)', 'Work (Profile 1)', 'Profile 9 (not found)']);
        expect(screen.getByLabelText('Browser profile (optional)')).toHaveValue('Profile 9');
    });

    it('keeps a text field for the profile while no detected browser is chosen', async () => {
        mock.api.listBrowsers.mockResolvedValue([ORIGIN]);
        render(<SettingsPanel scope="downloads" />);
        await flushPromises();
        expect(screen.getByLabelText('Browser profile (optional)').tagName).toBe('INPUT');
    });

    it('keeps a text field for the profile when the chosen browser reports no profile', async () => {
        mock.api.listBrowsers.mockResolvedValue([{ ...FIREFOX, profiles: [] }]);
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, cookiesBrowser: 'firefox', cookiesBrowserDir: FIREFOX.dataDir } });
        render(<SettingsPanel scope="downloads" />);
        await flushPromises();
        expect(screen.getByLabelText('Browser profile (optional)').tagName).toBe('INPUT');
    });

    it('warns that the saved browser was not found when the cookies are on', async () => {
        mock.api.listBrowsers.mockResolvedValue([FIREFOX]);
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, useBrowserCookies: true, cookiesBrowser: 'brave' } });
        render(<SettingsPanel scope="downloads" />);
        await flushPromises();
        expect(screen.getByRole('alert')).toHaveTextContent('The saved browser (brave) was not found on this system. Choose one of the detected browsers.');
    });

    it('warns when no browser is found at all', async () => {
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, useBrowserCookies: true } });
        render(<SettingsPanel scope="downloads" />);
        await flushPromises();
        expect(screen.getByRole('alert')).toHaveTextContent('No browser with saved cookies was found on this system.');
        expect(optionTexts()).toEqual(['Choose a browser…']);
    });

    it('does not warn while the cookies are off', async () => {
        mock.api.listBrowsers.mockResolvedValue([FIREFOX]);
        render(<SettingsPanel scope="downloads" />);
        await flushPromises();
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('scans again and shows the new browsers when RESCAN BROWSERS is clicked', async () => {
        mock.api.listBrowsers.mockResolvedValueOnce([FIREFOX]).mockResolvedValueOnce([FIREFOX, ORIGIN]);
        render(<SettingsPanel scope="downloads" />);
        await flushPromises();
        expect(optionTexts()).toEqual(['Choose a browser…', 'Firefox']);
        fireEvent.click(screen.getByRole('button', { name: 'RESCAN BROWSERS' }));
        await flushPromises();
        expect(mock.api.listBrowsers).toHaveBeenLastCalledWith(true);
        expect(optionTexts()).toEqual(['Choose a browser…', 'Firefox', 'Brave Origin']);
    });
});

describe('SettingsPanel auto-generated subtitles warning', () => {
    const WARNING =
        'Auto-generated subtitles need a language. Fill in "Subtitle languages" in Settings (e.g. ja), or turn off "Include auto-generated subtitles".';

    it('warns when auto-generated subtitles are on and no language is set', () => {
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, writeSubtitles: true, autoSubtitles: true, subtitleLangs: '' } });
        render(<SettingsPanel scope="downloads" />);
        expect(screen.getByRole('alert')).toHaveTextContent(WARNING);
    });

    it('warns when the language is "all"', () => {
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, writeSubtitles: true, autoSubtitles: true, subtitleLangs: 'all' } });
        render(<SettingsPanel scope="downloads" />);
        expect(screen.getByRole('alert')).toHaveTextContent(WARNING);
    });

    it('does not warn when a language is set', () => {
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, writeSubtitles: true, autoSubtitles: true, subtitleLangs: 'ja' } });
        render(<SettingsPanel scope="downloads" />);
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('does not warn when auto-generated subtitles are off', () => {
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, writeSubtitles: true, autoSubtitles: false, subtitleLangs: '' } });
        render(<SettingsPanel scope="downloads" />);
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('does not warn when subtitles are off', () => {
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, writeSubtitles: false, autoSubtitles: true, subtitleLangs: '' } });
        render(<SettingsPanel scope="downloads" />);
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('shows and hides the warning as the languages field is edited', () => {
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, writeSubtitles: true, autoSubtitles: true, subtitleLangs: '' } });
        render(<SettingsPanel scope="downloads" />);
        expect(screen.getByRole('alert')).toHaveTextContent(WARNING);
        fireEvent.change(screen.getByLabelText('Subtitle languages'), { target: { value: 'ja' } });
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
});

describe('SettingsPanel system tray', () => {
    const TRAY_LABEL = 'Keep running in the system tray when the window is closed';

    it('is off by default and explains how to quit', () => {
        render(<SettingsPanel scope="global" />);
        expect(screen.getByLabelText(TRAY_LABEL)).not.toBeChecked();
        expect(screen.getByText('Downloads keep going in the background. Right-click the tray icon to quit completely.')).toBeInTheDocument();
    });

    it('reflects the stored value', () => {
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, closeToTray: true } });
        render(<SettingsPanel scope="global" />);
        expect(screen.getByLabelText(TRAY_LABEL)).toBeChecked();
    });

    it('checks the tray support when opened and again when the option changes', async () => {
        render(<SettingsPanel scope="global" />);
        await flushPromises();
        expect(mock.api.getTraySupport).toHaveBeenCalledTimes(1);
        fireEvent.click(screen.getByLabelText(TRAY_LABEL));
        await flushPromises();
        expect(mock.api.getTraySupport).toHaveBeenCalledTimes(2);
    });

    it('warns when the option is on and the environment has no tray', async () => {
        mock.api.getTraySupport.mockResolvedValue({ available: false, reason: 'No system tray was detected.' });
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, closeToTray: true } });
        render(<SettingsPanel scope="global" />);
        await flushPromises();
        expect(screen.getByRole('alert')).toHaveTextContent('No system tray was detected.');
    });

    it('does not warn when the option is off, even without a tray', async () => {
        mock.api.getTraySupport.mockResolvedValue({ available: false, reason: 'No system tray was detected.' });
        render(<SettingsPanel scope="global" />);
        await flushPromises();
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('does not warn when a tray is available', async () => {
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, closeToTray: true } });
        render(<SettingsPanel scope="global" />);
        await flushPromises();
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('shows the warning as soon as the option is turned on', async () => {
        mock.api.getTraySupport.mockResolvedValue({ available: false, reason: 'No system tray was detected.' });
        render(<SettingsPanel scope="global" />);
        await flushPromises();
        fireEvent.click(screen.getByLabelText(TRAY_LABEL));
        await flushPromises();
        expect(screen.getByRole('alert')).toHaveTextContent('No system tray was detected.');
    });
});

describe('SettingsPanel start at login', () => {
    const LOGIN_LABEL = 'Start Pullwave when I log in';
    const MINIMIZED_LABEL = 'Start minimized to the system tray';

    beforeEach(() => {
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS } });
    });

    it('are off by default and explain what they do', () => {
        render(<SettingsPanel scope="global" />);
        expect(screen.getByLabelText(LOGIN_LABEL)).not.toBeChecked();
        expect(screen.getByLabelText(MINIMIZED_LABEL)).not.toBeChecked();
        expect(screen.getByText('Opens the app automatically every time you log in to the computer.')).toBeInTheDocument();
        expect(
            screen.getByText('Only when started at login, and only with the tray option above on and a tray available; otherwise the window opens normally.')
        ).toBeInTheDocument();
    });

    it('reflect the stored values', () => {
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, launchAtLogin: true, startMinimized: true } });
        render(<SettingsPanel scope="global" />);
        expect(screen.getByLabelText(LOGIN_LABEL)).toBeChecked();
        expect(screen.getByLabelText(MINIMIZED_LABEL)).toBeChecked();
    });

    it('are not in the settings of the downloads', () => {
        render(<SettingsPanel scope="downloads" />);
        expect(screen.queryByLabelText(LOGIN_LABEL)).not.toBeInTheDocument();
        expect(screen.queryByLabelText(MINIMIZED_LABEL)).not.toBeInTheDocument();
    });

    it('save the choice of starting at login', async () => {
        render(<SettingsPanel scope="global" />);
        fireEvent.click(screen.getByLabelText(LOGIN_LABEL));
        await flushPromises();
        expect(mock.api.saveSettings).toHaveBeenLastCalledWith({ ...DEFAULT_SETTINGS, launchAtLogin: true });
    });

    it('save the choice of starting minimized', async () => {
        render(<SettingsPanel scope="global" />);
        fireEvent.click(screen.getByLabelText(MINIMIZED_LABEL));
        await flushPromises();
        expect(mock.api.saveSettings).toHaveBeenLastCalledWith({ ...DEFAULT_SETTINGS, startMinimized: true });
    });

    it('are translated', () => {
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, language: 'pt' } });
        render(<SettingsPanel scope="global" />);
        expect(screen.getByLabelText('Abrir o Pullwave quando eu fizer login')).toBeInTheDocument();
        expect(screen.getByLabelText('Iniciar minimizado na bandeja do sistema')).toBeInTheDocument();
    });
});

describe('SettingsPanel live streams', () => {
    it('are off by default and explain what they do', () => {
        render(<SettingsPanel scope="downloads" />);
        expect(screen.getByLabelText('Record live streams from the start')).not.toBeChecked();
        expect(screen.getByLabelText('Wait for scheduled live streams to start')).not.toBeChecked();
        expect(screen.getByText(/keeps the past part of the stream available \(DVR\)/)).toBeInTheDocument();
        expect(screen.getByText('Keeps checking every 30 seconds until the stream goes live. Cancel to stop waiting.')).toBeInTheDocument();
    });

    it('double-check the end of a live stream for 10 seconds by default', () => {
        render(<SettingsPanel scope="downloads" />);
        expect(screen.getByLabelText('Double-check that a live stream really ended')).toBeChecked();
        expect(screen.getByLabelText('Seconds to keep checking')).toHaveValue(10);
        expect(screen.getByLabelText('Seconds to keep checking')).toBeEnabled();
        expect(screen.getByLabelText('Seconds to keep checking')).toHaveAttribute('min', '1');
        expect(screen.getByLabelText('Seconds to keep checking')).toHaveAttribute('max', '120');
        expect(screen.getByText('When a live recording stops, keeps looking for the stream for a few seconds. If it comes back, recording continues in a new file of the same download.')).toBeInTheDocument();
        expect(screen.getByText('How long to look for the stream again after it stops (1 to 120).')).toBeInTheDocument();
    });

    it('saves right away when the end check is turned off and then disables its seconds', async () => {
        render(<SettingsPanel scope="downloads" />);
        fireEvent.click(screen.getByLabelText('Double-check that a live stream really ended'));
        await flushPromises();
        expect(mock.api.saveSettings).toHaveBeenCalledTimes(1);
        expect(mock.api.saveSettings).toHaveBeenCalledWith({ ...DEFAULT_SETTINGS, verifyLiveEnd: false });
        expect(screen.getByLabelText('Seconds to keep checking')).toBeDisabled();
    });

    it('saves the seconds two seconds after typing', async () => {
        render(<SettingsPanel scope="downloads" />);
        fireEvent.change(screen.getByLabelText('Seconds to keep checking'), { target: { value: '25' } });
        expect(mock.api.saveSettings).not.toHaveBeenCalled();
        await advance(AUTOSAVE_DELAY_MS);
        expect(mock.api.saveSettings).toHaveBeenCalledTimes(1);
        expect(mock.api.saveSettings).toHaveBeenCalledWith({ ...DEFAULT_SETTINGS, verifyLiveEndSeconds: 25 });
    });

    it('shows the stored end check values', () => {
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, verifyLiveEnd: false, verifyLiveEndSeconds: 45 } });
        render(<SettingsPanel scope="downloads" />);
        expect(screen.getByLabelText('Double-check that a live stream really ended')).not.toBeChecked();
        expect(screen.getByLabelText('Seconds to keep checking')).toHaveValue(45);
        expect(screen.getByLabelText('Seconds to keep checking')).toBeDisabled();
    });

    it('reflect the stored values', () => {
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, liveFromStart: true, waitForLive: true } });
        render(<SettingsPanel scope="downloads" />);
        expect(screen.getByLabelText('Record live streams from the start')).toBeChecked();
        expect(screen.getByLabelText('Wait for scheduled live streams to start')).toBeChecked();
    });
});

describe('SettingsPanel theme', () => {
    function optionsOf(label: string): string[][] {
        const select = screen.getByLabelText(label) as HTMLSelectElement;
        return Array.from(select.options).map((option) => {
            return [option.value, option.textContent ?? ''];
        });
    }

    it('shows two fields, the mode and then the theme, with their hints', () => {
        render(<SettingsPanel scope="global" />);
        const labels = Array.from(screen.getByText('APPEARANCE & WINDOW').closest('fieldset')?.querySelectorAll('select') ?? []).map((select) => {
            return select.getAttribute('aria-label');
        });
        expect(labels).toEqual(['Light or dark mode', 'Theme', 'Language', 'Time zone']);
        expect(screen.getByText('System follows the light or dark mode of your computer and switches as soon as it changes. Saved and restored the next time the app opens.')).toBeInTheDocument();
        expect(screen.getByText('Every theme has a light and a dark version; the mode picks which one is shown.')).toBeInTheDocument();
        expect(screen.queryByLabelText('Dark theme')).not.toBeInTheDocument();
        expect(screen.queryByLabelText('Light theme')).not.toBeInTheDocument();
    });

    it('offers system, dark and light as the modes, system being the default', () => {
        render(<SettingsPanel scope="global" />);
        expect(screen.getByLabelText('Light or dark mode')).toHaveValue('device');
        expect(optionsOf('Light or dark mode')).toEqual([
            ['device', 'System'],
            ['dark', 'Dark'],
            ['light', 'Light']
        ]);
    });

    it('offers every theme once, named without light or dark, default being the default', () => {
        render(<SettingsPanel scope="global" />);
        expect(screen.getByLabelText('Theme')).toHaveValue('default');
        expect(optionsOf('Theme')).toEqual([
            ['cyberpunk', 'Cyberpunk (neon)'],
            ['synthwave', 'Synthwave (neon)'],
            ['terminal', 'Terminal (green)'],
            ['neon-tokyo', 'Neon Tokyo (pink and blue)'],
            ['acid-rain', 'Acid Rain (lime)'],
            ['amber-city', 'Amber City (orange and teal)'],
            ['ultraviolet', 'Ultraviolet (violet)'],
            ['ultramagenta', 'Ultramagenta (magenta)'],
            ['pink-noir', 'Pink Noir (pink)'],
            ['cyber-gold', 'Cyber Gold (yellow)'],
            ['ice-neon', 'Ice Neon (icy cyan)'],
            ['default', 'Default'],
            ['tokyo-night', 'Tokyo Night'],
            ['nord', 'Nord'],
            ['dracula', 'Dracula'],
            ['gruvbox', 'Gruvbox'],
            ['amoled', 'AMOLED'],
            ['high-contrast', 'High contrast'],
            ['sakura', 'Sakura (pink)']
        ]);
        optionsOf('Theme').forEach(([, name]) => {
            expect(name).not.toMatch(/\b(light|dark)\b/i);
        });
    });

    it.each(THEME_MODES)('saves right away when the %s mode is chosen, without touching the theme', async (themeMode) => {
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, themeMode: themeMode === 'dark' ? 'light' : 'dark', themeFamily: 'nord' } });
        render(<SettingsPanel scope="global" />);
        fireEvent.change(screen.getByLabelText('Light or dark mode'), { target: { value: themeMode } });
        await flushPromises();
        expect(mock.api.saveSettings).toHaveBeenCalledTimes(1);
        expect(mock.api.saveSettings).toHaveBeenCalledWith({ ...DEFAULT_SETTINGS, themeMode, themeFamily: 'nord' });
    });

    it.each(THEME_FAMILY_IDS.filter((family) => {
        return family !== 'default';
    }))('saves right away when the %s theme is chosen, without touching the mode', async (themeFamily) => {
        render(<SettingsPanel scope="global" />);
        fireEvent.change(screen.getByLabelText('Theme'), { target: { value: themeFamily } });
        await flushPromises();
        expect(mock.api.saveSettings).toHaveBeenCalledTimes(1);
        expect(mock.api.saveSettings).toHaveBeenCalledWith({ ...DEFAULT_SETTINGS, themeFamily });
    });

    it('reflects the stored mode and theme', () => {
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, themeMode: 'light', themeFamily: 'amoled' } });
        render(<SettingsPanel scope="global" />);
        expect(screen.getByLabelText('Light or dark mode')).toHaveValue('light');
        expect(screen.getByLabelText('Theme')).toHaveValue('amoled');
    });
});

describe('SettingsPanel anime section', () => {
    it('is left out where the section does not exist', () => {
        render(<SettingsPanel scope="anime" />);
        expect(screen.queryByText('FOLDER & LIBRARY')).not.toBeInTheDocument();
        expect(screen.queryByLabelText('Anime download folder')).not.toBeInTheDocument();
    });

    it.each(['global', 'downloads'] as const)('is not in the %s settings, even where it exists', (scope) => {
        useAnimeStore.setState({ status: makeStatus() });
        render(<SettingsPanel scope={scope} />);
        ['FOLDER & LIBRARY', 'NEW EPISODES'].forEach((legend) => {
            expect(screen.queryByText(legend, { selector: 'legend' })).not.toBeInTheDocument();
        });
        expect(screen.queryByLabelText('Anime download folder')).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'UPDATE ANI-CLI' })).not.toBeInTheDocument();
    });

    describe('where it exists', () => {
        beforeEach(() => {
            useAnimeStore.setState({ status: makeStatus() });
        });

        it('shows the stored values', () => {
            useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, animeDownloadDir: '/media/anime' } });
            render(<SettingsPanel scope="anime" />);
            expect(screen.getByLabelText('Anime download folder')).toHaveValue('/media/anime');
            expect(screen.getByLabelText('Anime download folder')).toHaveAttribute('placeholder', 'Default: Downloads/Pullwave Anime');
            expect(screen.queryByLabelText('Anime audio')).not.toBeInTheDocument();
            expect(screen.getByLabelText('Anime subtitles')).toHaveValue('auto');
        });

        describe('the translation of subtitles', () => {
            it('has its own part, after the options of the anime, with the default values', async () => {
                render(<SettingsPanel scope="anime" />);
                await flushPromises();
                expect(screen.getByText('SUBTITLE TRANSLATION (LANGUAGE MODEL)')).toBeInTheDocument();
                expect(screen.getByLabelText('Provider')).toHaveValue('openai');
                expect(screen.getByLabelText('Model')).toHaveValue('');
                expect(screen.getByLabelText('Address (optional)')).toHaveValue('');
                expect(screen.queryByLabelText('Default language')).not.toBeInTheDocument();
                expect(screen.getByLabelText('Token (API key)')).toHaveValue('');
                expect(mock.api.getLlmStatus).toHaveBeenCalledTimes(1);
            });

            it('shows the stored values', async () => {
                useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, translateProvider: 'kimi', translateModel: 'moonshot-x', translateBaseUrl: 'http://x/v1' } });
                render(<SettingsPanel scope="anime" />);
                await flushPromises();
                expect(screen.getByLabelText('Provider')).toHaveValue('kimi');
                expect(screen.getByLabelText('Model')).toHaveValue('moonshot-x');
                expect(screen.getByLabelText('Address (optional)')).toHaveValue('http://x/v1');
            });

            it('is not in the settings of the whole app nor in the ones of the video downloader', async () => {
                useAnimeStore.setState({ status: makeStatus() });
                const { unmount } = render(<SettingsPanel scope="global" />);
                await flushPromises();
                expect(screen.queryByText('SUBTITLE TRANSLATION (LANGUAGE MODEL)')).not.toBeInTheDocument();
                unmount();
                render(<SettingsPanel scope="downloads" />);
                await flushPromises();
                expect(screen.queryByText('SUBTITLE TRANSLATION (LANGUAGE MODEL)')).not.toBeInTheDocument();
                expect(mock.api.getLlmStatus).not.toHaveBeenCalled();
            });

            it('saves the provider right away', async () => {
                render(<SettingsPanel scope="anime" />);
                await flushPromises();
                fireEvent.change(screen.getByLabelText('Provider'), { target: { value: 'gemini' } });
                await advance(AUTOSAVE_DELAY_MS);
                expect(mock.api.saveSettings).toHaveBeenLastCalledWith({ ...DEFAULT_SETTINGS, translateProvider: 'gemini' });
            });

            it('saves the thinking level right away', async () => {
                render(<SettingsPanel scope="anime" />);
                await flushPromises();
                fireEvent.change(screen.getByLabelText('Thinking level'), { target: { value: 'low' } });
                await advance(AUTOSAVE_DELAY_MS);
                expect(mock.api.saveSettings).toHaveBeenLastCalledWith({ ...DEFAULT_SETTINGS, translateThinkingLevel: 'low' });
            });

            it('saves the model and the address after the user stops typing', async () => {
                render(<SettingsPanel scope="anime" />);
                await flushPromises();
                type('Model', 'my-model');
                type('Address (optional)', 'http://localhost:1234/v1');
                await advance(AUTOSAVE_DELAY_MS);
                expect(mock.api.saveSettings).toHaveBeenLastCalledWith({ ...DEFAULT_SETTINGS, translateModel: 'my-model', translateBaseUrl: 'http://localhost:1234/v1' });
            });

            it('has a part for the speech to text with the default values', async () => {
                render(<SettingsPanel scope="anime" />);
                await flushPromises();
                expect(screen.getByText('SUBTITLE CREATION (SPEECH TO TEXT)')).toBeInTheDocument();
                expect(screen.getByLabelText('Speech-to-text service')).toHaveValue('openai');
                expect(screen.getByLabelText('Speech-to-text model')).toHaveValue('gpt-transcribe');
                expect(screen.getByLabelText('Speech-to-text model')).toBeDisabled();
                expect(screen.getByLabelText('Speech-to-text address (optional)')).toHaveValue('');
                expect(screen.queryByLabelText('Language spoken in the audio')).not.toBeInTheDocument();
                expect(screen.getByLabelText('Speech-to-text token (API key)')).toHaveValue('');
            });

            it('shows the stored values of the speech to text', async () => {
                useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, transcribeProvider: 'custom', transcribeModel: 'whisper-large', transcribeBaseUrl: 'http://stt/v1' } });
                render(<SettingsPanel scope="anime" />);
                await flushPromises();
                expect(screen.getByLabelText('Speech-to-text service')).toHaveValue('custom');
                expect(screen.getByLabelText('Speech-to-text model')).toHaveValue('whisper-large');
                expect(screen.getByLabelText('Speech-to-text address (optional)')).toHaveValue('http://stt/v1');
            });

            it('saves the service right away', async () => {
                render(<SettingsPanel scope="anime" />);
                await flushPromises();
                fireEvent.change(screen.getByLabelText('Speech-to-text service'), { target: { value: 'custom' } });
                await advance(AUTOSAVE_DELAY_MS);
                expect(mock.api.saveSettings).toHaveBeenLastCalledWith({ ...DEFAULT_SETTINGS, transcribeProvider: 'custom' });
            });

            it('locks the model to gemini-transcribe-1 when Gemini is chosen and suggests Gemini default address', async () => {
                render(<SettingsPanel scope="anime" />);
                await flushPromises();
                fireEvent.change(screen.getByLabelText('Speech-to-text service'), { target: { value: 'gemini' } });
                await advance(AUTOSAVE_DELAY_MS);
                expect(mock.api.saveSettings).toHaveBeenLastCalledWith({ ...DEFAULT_SETTINGS, transcribeProvider: 'gemini' });
                expect(screen.getByLabelText('Speech-to-text model')).toHaveValue('gemini-transcribe-1');
                expect(screen.getByLabelText('Speech-to-text model')).toBeDisabled();
                expect(screen.getByLabelText('Speech-to-text address (optional)')).toHaveAttribute('placeholder', 'https://generativelanguage.googleapis.com/v1beta');
            });

            it('restores whisper-1 when custom is chosen with an empty stored model', async () => {
                useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, transcribeProvider: 'gemini', transcribeModel: '' } });
                render(<SettingsPanel scope="anime" />);
                await flushPromises();
                fireEvent.change(screen.getByLabelText('Speech-to-text service'), { target: { value: 'custom' } });
                await advance(AUTOSAVE_DELAY_MS);
                expect(mock.api.saveSettings).toHaveBeenLastCalledWith({ ...DEFAULT_SETTINGS, transcribeProvider: 'custom', transcribeModel: 'whisper-1' });
            });

            it('saves the model and the address of the speech to text after the user stops typing', async () => {
                render(<SettingsPanel scope="anime" />);
                await flushPromises();
                type('Speech-to-text model', 'whisper-2');
                type('Speech-to-text address (optional)', 'http://localhost:9000/v1');
                await advance(AUTOSAVE_DELAY_MS);
                expect(mock.api.saveSettings).toHaveBeenLastCalledWith({ ...DEFAULT_SETTINGS, transcribeModel: 'whisper-2', transcribeBaseUrl: 'http://localhost:9000/v1' });
            });

            it('keeps the token of the speech to text out of the settings that are saved', async () => {
                render(<SettingsPanel scope="anime" />);
                await flushPromises();
                type('Speech-to-text token (API key)', 'sk-speech-secret');
                type('Speech-to-text model', 'whisper-2');
                await advance(AUTOSAVE_DELAY_MS);
                expect(JSON.stringify(mock.api.saveSettings.mock.calls)).not.toContain('sk-speech-secret');
                expect(mock.api.setLlmToken).not.toHaveBeenCalled();
            });

            it('keeps the token out of the settings that are saved', async () => {
                render(<SettingsPanel scope="anime" />);
                await flushPromises();
                type('Token (API key)', 'sk-secret');
                type('Model', 'my-model');
                await advance(AUTOSAVE_DELAY_MS);
                expect(JSON.stringify(mock.api.saveSettings.mock.calls)).not.toContain('sk-secret');
                expect(mock.api.setLlmToken).not.toHaveBeenCalled();
            });
        });

        it('lists the subtitles with readable labels, and no quality or audio', () => {
            render(<SettingsPanel scope="anime" />);
            const options = (label: string): Array<string | null> => {
                return Array.from(screen.getByLabelText(label).querySelectorAll('option')).map((option) => {
                    return option.textContent;
                });
            };
            expect(screen.queryByLabelText('Anime quality')).not.toBeInTheDocument();
            expect(screen.queryByLabelText('Anime audio')).not.toBeInTheDocument();
            expect(options('Anime subtitles')).toEqual(['FOLLOW THE APP LANGUAGE', 'WHAT ANI-CLI PICKS', 'English', 'Portuguese', 'Spanish', 'French', 'German', 'Italian', 'Russian']);
        });

        it('saves the language of the subtitles at once', async () => {
            render(<SettingsPanel scope="anime" />);
            fireEvent.change(screen.getByLabelText('Anime subtitles'), { target: { value: 'Portuguese' } });
            await flushPromises();
            expect(mock.api.saveSettings).toHaveBeenLastCalledWith({ ...DEFAULT_SETTINGS, animeSubtitles: 'Portuguese' });
        });

        it('has a switch to look for new episodes every 3 hours, on by default, with its hint, and saves it right away', async () => {
            render(<SettingsPanel scope="anime" />);
            const toggle = screen.getByRole('switch', { name: 'Look for new episodes every 3 hours' });
            expect(toggle).toBeChecked();
            expect(screen.getByText('Asks the source about the anime of the library and adds the new episodes to it. They are not downloaded.')).toBeInTheDocument();
            fireEvent.click(toggle);
            await flushPromises();
            expect(mock.api.saveSettings).toHaveBeenCalledTimes(1);
            expect(mock.api.saveSettings).toHaveBeenCalledWith({ ...DEFAULT_SETTINGS, animeCheckNewEpisodes: false });
        });

        it('shows the stored choice of looking for new episodes', () => {
            useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, animeCheckNewEpisodes: false } });
            render(<SettingsPanel scope="anime" />);
            expect(screen.getByRole('switch', { name: 'Look for new episodes every 3 hours' })).not.toBeChecked();
        });

        it('has a switch to download the new episodes, off by default, with its hint, and saves it right away', async () => {
            render(<SettingsPanel scope="anime" />);
            const toggle = screen.getByRole('switch', { name: 'Download the new episodes found' });
            expect(toggle).not.toBeChecked();
            expect(screen.getByText('The new episodes that the check (every 3 hours, or the button that looks for them) finds are downloaded at once, up to 24 of one anime at a time. Off: they are only added to the library.')).toBeInTheDocument();
            fireEvent.click(toggle);
            await flushPromises();
            expect(mock.api.saveSettings).toHaveBeenCalledTimes(1);
            expect(mock.api.saveSettings).toHaveBeenCalledWith({ ...DEFAULT_SETTINGS, animeAutoDownloadNew: true });
        });

        it('shows the stored choice of downloading the new episodes', () => {
            useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, animeAutoDownloadNew: true } });
            render(<SettingsPanel scope="anime" />);
            expect(screen.getByRole('switch', { name: 'Download the new episodes found' })).toBeChecked();
        });

        describe('the switch that translates the subtitles of the downloaded episodes', () => {
            const NAME = 'Translate the subtitles of the episodes downloaded';
            const HINT = 'Once a downloaded episode is complete, its subtitle is translated in the background into the language of "Anime subtitles" (the language of the app when it is "WHAT ANI-CLI PICKS"; Portuguese is translated into Brazilian Portuguese), if the episode has a subtitle but none in that language. Episodes with no subtitle are left as they are. It uses the token of the translation provider and turns itself off when the provider refuses (no credit left, token not accepted, model not found).';
            const NEEDS_SETUP = 'Save the token and the model of the provider in SUBTITLE TRANSLATION to turn this on.';
            const READY = { ...DEFAULT_SETTINGS, translateProvider: 'openai', translateModel: 'gpt-x' } as const;

            it('is off and cannot be turned on while the provider has no token', async () => {
                useAppStore.setState({ settings: READY });
                render(<SettingsPanel scope="anime" />);
                await flushPromises();
                const toggle = screen.getByRole('switch', { name: NAME });
                expect(toggle).not.toBeChecked();
                expect(toggle).toBeDisabled();
                expect(screen.getByText(NEEDS_SETUP)).toBeInTheDocument();
                expect(screen.queryByText(HINT)).not.toBeInTheDocument();
                expect(mock.api.saveSettings).not.toHaveBeenCalled();
            });

            it('cannot be turned on while the settings have no model, even with the token', async () => {
                mock.api.getLlmStatus.mockResolvedValue({ canStore: true, providers: ['openai'] });
                render(<SettingsPanel scope="anime" />);
                await flushPromises();
                expect(screen.getByRole('switch', { name: NAME })).toBeDisabled();
                expect(screen.getByText(NEEDS_SETUP)).toBeInTheDocument();
            });

            it('cannot be turned on when only another provider has the token', async () => {
                mock.api.getLlmStatus.mockResolvedValue({ canStore: true, providers: ['anthropic', 'speech-openai'] });
                useAppStore.setState({ settings: READY });
                render(<SettingsPanel scope="anime" />);
                await flushPromises();
                expect(screen.getByRole('switch', { name: NAME })).toBeDisabled();
            });

            it('cannot be turned on for a provider of the user that has no address', async () => {
                mock.api.getLlmStatus.mockResolvedValue({ canStore: true, providers: ['custom'] });
                useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, translateProvider: 'custom', translateModel: 'local-x', translateBaseUrl: '' } });
                render(<SettingsPanel scope="anime" />);
                await flushPromises();
                expect(screen.getByRole('switch', { name: NAME })).toBeDisabled();
            });

            it('can be turned on once the provider has its token and its model, shows its hint and saves right away', async () => {
                mock.api.getLlmStatus.mockResolvedValue({ canStore: true, providers: ['openai'] });
                useAppStore.setState({ settings: READY });
                render(<SettingsPanel scope="anime" />);
                await flushPromises();
                const toggle = screen.getByRole('switch', { name: NAME });
                expect(toggle).toBeEnabled();
                expect(toggle).not.toBeChecked();
                expect(screen.getByText(HINT)).toBeInTheDocument();
                expect(screen.queryByText(NEEDS_SETUP)).not.toBeInTheDocument();
                fireEvent.click(toggle);
                await flushPromises();
                expect(mock.api.saveSettings).toHaveBeenCalledTimes(1);
                expect(mock.api.saveSettings).toHaveBeenCalledWith({ ...READY, animeAutoTranslateNew: true });
            });

            it('shows the stored choice and can still be turned off when the token is gone', async () => {
                useAppStore.setState({ settings: { ...READY, animeAutoTranslateNew: true } });
                render(<SettingsPanel scope="anime" />);
                await flushPromises();
                const toggle = screen.getByRole('switch', { name: NAME });
                expect(toggle).toBeChecked();
                expect(toggle).toBeEnabled();
                expect(screen.getByText(NEEDS_SETUP)).toBeInTheDocument();
                fireEvent.click(toggle);
                await flushPromises();
                expect(mock.api.saveSettings).toHaveBeenCalledWith({ ...READY, animeAutoTranslateNew: false });
            });

            it('follows the main process turning it off, without saving it again', async () => {
                mock.api.getLlmStatus.mockResolvedValue({ canStore: true, providers: ['openai'] });
                useAppStore.setState({ settings: { ...READY, animeAutoTranslateNew: true } });
                render(<SettingsPanel scope="anime" />);
                await flushPromises();
                expect(screen.getByRole('switch', { name: NAME })).toBeChecked();
                act(() => {
                    useAppStore.setState({ settings: { ...READY, animeAutoTranslateNew: false } });
                });
                await flushPromises();
                expect(screen.getByRole('switch', { name: NAME })).not.toBeChecked();
                await advance(AUTOSAVE_DELAY_MS * 2);
                expect(mock.api.saveSettings).not.toHaveBeenCalled();
            });

            it('is not turned off by the settings being read again while it stays on', async () => {
                mock.api.getLlmStatus.mockResolvedValue({ canStore: true, providers: ['openai'] });
                useAppStore.setState({ settings: { ...READY, animeAutoTranslateNew: true } });
                render(<SettingsPanel scope="anime" />);
                await flushPromises();
                act(() => {
                    useAppStore.setState({ settings: { ...READY, animeAutoTranslateNew: true, animeSubtitles: 'English' } });
                });
                await flushPromises();
                expect(screen.getByRole('switch', { name: NAME })).toBeChecked();
            });

            it('is not in the manga settings', () => {
                render(<SettingsPanel scope="manga" />);
                expect(screen.queryByRole('switch', { name: NAME })).not.toBeInTheDocument();
            });
        });

        it('has neither switch in the manga settings', () => {
            render(<SettingsPanel scope="manga" />);
            expect(screen.queryByRole('switch', { name: 'Look for new episodes every 3 hours' })).not.toBeInTheDocument();
            expect(screen.queryByRole('switch', { name: 'Download the new episodes found' })).not.toBeInTheDocument();
        });

        it('saves the folder after the user stops typing', async () => {
            render(<SettingsPanel scope="anime" />);
            type('Anime download folder', '/media/anime');
            expect(mock.api.saveSettings).not.toHaveBeenCalled();
            await advance(AUTOSAVE_DELAY_MS);
            expect(mock.api.saveSettings).toHaveBeenCalledWith({ ...DEFAULT_SETTINGS, animeDownloadDir: '/media/anime' });
        });

        it('lets the user pick the folder and saves it', async () => {
            mock.api.chooseDirectory.mockResolvedValue('/picked/anime');
            render(<SettingsPanel scope="anime" />);
            fireEvent.click(screen.getByRole('button', { name: 'BROWSE' }));
            await flushPromises();
            expect(mock.api.chooseDirectory).toHaveBeenCalledTimes(1);
            expect(mock.api.saveSettings).toHaveBeenCalledWith({ ...DEFAULT_SETTINGS, animeDownloadDir: '/picked/anime' });
        });

        it('has the MIGRATE FOLDER button, with what it does as a visible hint', () => {
            render(<SettingsPanel scope="anime" />);
            const button = screen.getByRole('button', { name: 'MIGRATE FOLDER' });
            expect(button).toBeEnabled();
            expect(screen.getByText('Choose a new folder: the app copies all the anime there, checks the copies and then removes the old files')).toHaveClass('field__hint');
        });

        it('has the button that checks the downloaded episodes, with what it does as a visible hint', () => {
            useAnimeStore.setState({ checkingAudio: false });
            render(<SettingsPanel scope="anime" />);

            expect(screen.getByRole('button', { name: 'CHECK DOWNLOADED EPISODES' })).toBeEnabled();
            expect(screen.getByText('Looks at every downloaded episode that was never looked at and lists the ones with a problem (no audio, or the file is not on the disk), so you can download them again')).toHaveClass('field__hint');
        });

        it('checks the downloaded episodes when the button is pressed', async () => {
            useAnimeStore.setState({ checkingAudio: false });
            render(<SettingsPanel scope="anime" />);

            fireEvent.click(screen.getByRole('button', { name: 'CHECK DOWNLOADED EPISODES' }));
            await flushPromises();

            expect(mock.api.checkAnimeAudio).toHaveBeenCalledTimes(1);
            expect(useAnimeStore.getState().audioReport).toEqual({ summary: { checked: 0, withoutAudio: 0, unreadable: 0, unreadableIds: [], missing: 0 }, downloaded: 0, problems: [] });
            useAnimeStore.setState({ audioReport: null });
        });

        it('says it is checking, and cannot be pressed again, while the check goes on', () => {
            useAnimeStore.setState({ checkingAudio: true });
            render(<SettingsPanel scope="anime" />);

            expect(screen.getByRole('button', { name: 'CHECKING…' })).toBeDisabled();
            expect(screen.queryByRole('button', { name: 'CHECK DOWNLOADED EPISODES' })).not.toBeInTheDocument();
            useAnimeStore.setState({ checkingAudio: false });
        });

        it('cannot check the episodes while the folder is being migrated, because the files are moving', () => {
            useAnimeStore.setState({ checkingAudio: false, migration: { done: 1, total: 4 } });
            render(<SettingsPanel scope="anime" />);

            expect(screen.getByRole('button', { name: 'CHECK DOWNLOADED EPISODES' })).toBeDisabled();
        });

        it('leaves the folder free to edit while the library is empty', () => {
            render(<SettingsPanel scope="anime" />);
            expect(screen.getByLabelText('Anime download folder')).toBeEnabled();
            expect(screen.getByRole('button', { name: 'BROWSE' })).toBeEnabled();
            expect(screen.queryByText('With anime in the library, the folder only changes through MIGRATE FOLDER, which moves the files too.')).not.toBeInTheDocument();
        });

        describe('with anime in the library', () => {
            beforeEach(() => {
                useAnimeStore.setState({ library: [makeAnime([makeEpisode({ id: 1, status: 'done' })])] });
                useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, animeDownloadDir: '/media/anime' } });
            });

            it('fixes the folder: it cannot be typed nor browsed, and the hint says to use MIGRATE FOLDER', () => {
                render(<SettingsPanel scope="anime" />);
                expect(screen.getByLabelText('Anime download folder')).toBeDisabled();
                expect(screen.getByLabelText('Anime download folder')).toHaveValue('/media/anime');
                expect(screen.getByRole('button', { name: 'BROWSE' })).toBeDisabled();
                expect(screen.getByText('With anime in the library, the folder only changes through MIGRATE FOLDER, which moves the files too.')).toBeInTheDocument();
                expect(screen.getByRole('button', { name: 'MIGRATE FOLDER' })).toBeEnabled();
            });

            it('keeps the hint out of the row of the folder, so BROWSE lines up with the field and not with the hint', () => {
                render(<SettingsPanel scope="anime" />);
                const row = screen.getByRole('button', { name: 'BROWSE' }).closest<HTMLElement>('.field-row')!;
                expect(within(row).getByLabelText('Anime download folder')).toBeInTheDocument();
                const hint = screen.getByText('With anime in the library, the folder only changes through MIGRATE FOLDER, which moves the files too.');
                expect(hint).toHaveClass('field__hint');
                expect(row).not.toContainElement(hint);
                expect(row.nextElementSibling).toBe(hint);
            });

            it('migrates, then shows and saves the new folder', async () => {
                mock.api.migrateAnimeFolder.mockResolvedValue({ ok: true, episodes: 1, files: 2, destination: '/new/anime' });
                render(<SettingsPanel scope="anime" />);
                fireEvent.click(screen.getByRole('button', { name: 'MIGRATE FOLDER' }));
                await flushPromises();

                expect(mock.api.migrateAnimeFolder).toHaveBeenCalledTimes(1);
                expect(screen.getByLabelText('Anime download folder')).toHaveValue('/new/anime');
                expect(mock.api.saveSettings).toHaveBeenCalledWith({ ...DEFAULT_SETTINGS, animeDownloadDir: '/new/anime' });
                expect(useAppStore.getState().notice).toEqual({ kind: 'info', message: 'MIGRATION DONE: 1 EPISODES MOVED TO /new/anime' });
            });

            it.each([
                ['cancelled', null],
                ['busy', 'A download or a migration is running. Wait for it to finish.'],
                ['same', 'That is already the anime folder.'],
                ['inside', 'Choose a folder that is not inside the current anime folder.'],
                ['conflict', 'The new folder already has files where the anime would be copied. Choose another folder.'],
                ['failed', 'The migration failed. What was copied was removed and nothing changed.']
            ] as const)('keeps the folder when the migration answers %s', async (reason, message) => {
                mock.api.migrateAnimeFolder.mockResolvedValue({ ok: false, reason });
                render(<SettingsPanel scope="anime" />);
                fireEvent.click(screen.getByRole('button', { name: 'MIGRATE FOLDER' }));
                await flushPromises();
                await advance(AUTOSAVE_DELAY_MS);

                expect(screen.getByLabelText('Anime download folder')).toHaveValue('/media/anime');
                expect(mock.api.saveSettings).not.toHaveBeenCalled();
                expect(useAppStore.getState().notice).toEqual(message === null ? null : { kind: 'error', message });
            });

            it('shows how far the migration is and disables the button meanwhile', async () => {
                let finish: (response: { ok: false; reason: 'cancelled' }) => void = () => {
                    return;
                };
                mock.api.migrateAnimeFolder.mockReturnValue(
                    new Promise((resolve) => {
                        finish = resolve;
                    })
                );
                mock.api.getAnimeStatus.mockResolvedValue(makeStatus());
                mock.api.listAnimeLibrary.mockResolvedValue([makeAnime([makeEpisode({ id: 1, status: 'done' })])]);
                await useAnimeStore.getState().init();
                render(<SettingsPanel scope="anime" />);
                fireEvent.click(screen.getByRole('button', { name: 'MIGRATE FOLDER' }));
                await flushPromises();
                expect(screen.getByRole('button', { name: 'MIGRATING 0/0…' })).toBeDisabled();

                act(() => {
                    mock.emitAnimeMigrationProgress({ done: 3, total: 8 });
                });
                expect(screen.getByRole('button', { name: 'MIGRATING 3/8…' })).toBeDisabled();

                await act(async () => {
                    finish({ ok: false, reason: 'cancelled' });
                    await vi.advanceTimersByTimeAsync(0);
                });
                expect(screen.getByRole('button', { name: 'MIGRATE FOLDER' })).toBeEnabled();
            });
        });

        it('keeps the folder when the dialog is cancelled', async () => {
            mock.api.chooseDirectory.mockResolvedValue(null);
            useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, animeDownloadDir: '/keep' } });
            render(<SettingsPanel scope="anime" />);
            fireEvent.click(screen.getByRole('button', { name: 'BROWSE' }));
            await flushPromises();
            await advance(AUTOSAVE_DELAY_MS);
            expect(screen.getByLabelText('Anime download folder')).toHaveValue('/keep');
            expect(mock.api.saveSettings).not.toHaveBeenCalled();
        });
    });
});

describe('SettingsPanel manga section', () => {
    it('shows only the manga settings in the manga scope', () => {
        render(<SettingsPanel scope="manga" />);
        ['FOLDER & FORMAT', 'CHAPTER TRANSLATION (LANGUAGE MODEL)', 'SOURCES', 'NEW CHAPTERS'].forEach((legend) => {
            expect(screen.getByText(legend, { selector: 'legend' })).toBeInTheDocument();
        });
        expect(screen.getByLabelText('Manga folder')).toHaveValue('');
        expect(screen.getByLabelText('Manga folder')).toHaveAttribute('placeholder', 'Empty uses "Pullwave Manga" inside the downloads folder');
        expect(screen.getByLabelText('Format of each chapter')).toHaveValue('cbz');
        expect(screen.getByText('Applies to the chapters downloaded from now on.')).toBeInTheDocument();
        ['APPEARANCE & WINDOW', 'OUTPUT', 'FOLDER & LIBRARY', 'NEW EPISODES'].forEach((legend) => {
            expect(screen.queryByText(legend)).not.toBeInTheDocument();
        });
        expect(screen.queryByLabelText('Download folder')).not.toBeInTheDocument();
        expect(screen.queryByLabelText('Anime download folder')).not.toBeInTheDocument();
    });

    it('shows the extension stores above the status of the programs in the manga scope, with no section for updates', async () => {
        render(<SettingsPanel scope="manga" />);
        const stores = screen.getByText('Extension stores');
        const status = screen.getByRole('group', { name: 'Status of the programs' });
        expect(stores.compareDocumentPosition(status) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(screen.queryByRole('group', { name: 'Updates of the programs' })).not.toBeInTheDocument();
        await flushPromises();
        expect(screen.getByRole('button', { name: 'CHECK NOW' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'CHECK FOR UPDATES' })).not.toBeInTheDocument();
        expect(mock.api.manga.health).toHaveBeenCalledWith(false);
    });

    it('does not show the manga settings in the other scopes', () => {
        (['global', 'downloads', 'anime'] as const).forEach((scope) => {
            const { unmount } = render(<SettingsPanel scope={scope} />);
            expect(screen.queryByRole('group', { name: 'Updates of the programs' })).not.toBeInTheDocument();
            expect(screen.queryByLabelText('Manga folder')).not.toBeInTheDocument();
            expect(screen.queryByLabelText('Format of each chapter')).not.toBeInTheDocument();
            unmount();
        });
    });

    it('has no save button and explains that changes are saved automatically', () => {
        render(<SettingsPanel scope="manga" />);
        expect(screen.queryByRole('button', { name: 'SAVE SETTINGS' })).not.toBeInTheDocument();
        expect(screen.getByText('Changes are saved automatically.')).toBeInTheDocument();
    });

    it('saves the language and the provider of the translation of the chapters right away', async () => {
        render(<SettingsPanel scope="manga" />);
        fireEvent.change(screen.getByLabelText('Translate the chapters into'), { target: { value: 'Korean' } });
        await flushPromises();
        expect(mock.api.saveSettings).toHaveBeenLastCalledWith({ ...DEFAULT_SETTINGS, mangaTranslationLanguage: 'Korean' });
        fireEvent.change(screen.getByLabelText('Provider'), { target: { value: 'gemini' } });
        await flushPromises();
        expect(mock.api.saveSettings).toHaveBeenLastCalledWith({ ...DEFAULT_SETTINGS, mangaTranslationLanguage: 'Korean', mangaTranslateProvider: 'gemini' });
    });

    it('keeps the model and the address of each provider when going from one to another, even what was just typed', async () => {
        render(<SettingsPanel scope="manga" />);
        const choose = async (provider: string): Promise<void> => {
            fireEvent.change(screen.getByLabelText('Provider'), { target: { value: provider } });
            await flushPromises();
        };
        const shown = (): Array<string | undefined> => {
            return ['Model', 'Thinking level', 'Address (optional)'].map((label) => {
                return (screen.getByLabelText(label) as HTMLInputElement).value;
            });
        };
        await choose('custom');
        fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'their-model' } });
        fireEvent.change(screen.getByLabelText('Address (optional)'), { target: { value: 'https://service.example/v1' } });
        await choose('openai');
        expect(shown()).toEqual(['', 'default', '']);
        fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'gpt-x' } });
        fireEvent.change(screen.getByLabelText('Thinking level'), { target: { value: 'low' } });
        await choose('custom');
        expect(shown()).toEqual(['their-model', 'default', 'https://service.example/v1']);
        await choose('subtitles');
        await choose('openai');
        expect(shown()).toEqual(['gpt-x', 'low', '']);
        expect(mock.api.saveSettings).toHaveBeenLastCalledWith({
            ...DEFAULT_SETTINGS,
            mangaTranslateProvider: 'openai',
            mangaTranslateModel: 'gpt-x',
            mangaTranslateThinkingLevel: 'low',
            mangaTranslateSetups: { custom: { model: 'their-model', thinkingLevel: 'default', baseUrl: 'https://service.example/v1' }, openai: { model: 'gpt-x', thinkingLevel: 'low', baseUrl: '' } }
        });
    });

    it('lists the two formats with readable labels', () => {
        render(<SettingsPanel scope="manga" />);
        const options = Array.from(screen.getByLabelText('Format of each chapter').querySelectorAll('option')).map((option) => {
            return [option.getAttribute('value'), option.textContent];
        });
        expect(options).toEqual([
            ['cbz', 'CBZ (one file per chapter)'],
            ['folder', 'Folder of images']
        ]);
    });

    it('saves the format right away', async () => {
        render(<SettingsPanel scope="manga" />);
        fireEvent.change(screen.getByLabelText('Format of each chapter'), { target: { value: 'folder' } });
        await flushPromises();
        expect(mock.api.saveSettings).toHaveBeenCalledWith({ ...DEFAULT_SETTINGS, mangaFormat: 'folder' });
    });

    it('has no field for the number of manga downloads at the same time (it is fixed), in any scope', () => {
        (['manga', 'global', 'downloads'] as const).forEach((scope) => {
            const { unmount } = render(<SettingsPanel scope={scope} />);
            expect(screen.queryByLabelText('Downloads at the same time')).not.toBeInTheDocument();
            expect(screen.queryByText(/Each source still does one chapter at a time/)).not.toBeInTheDocument();
            unmount();
        });
    });

    it('has a field for the address of a FlareSolverr of the user, empty by default, and saves it after the delay', async () => {
        useMangaStore.setState({ status: makeMangaStatus() });
        render(<SettingsPanel scope="global" />);
        const field = screen.getByLabelText('Address of your FlareSolverr');
        expect(field).toHaveValue('');
        expect(field).toHaveAttribute('placeholder', 'http://127.0.0.1:8191');
        expect(screen.getByText('Optional. When filled, the app uses it and does not run FlareSolverr in Docker. Applies when you save.')).toBeInTheDocument();
        type('Address of your FlareSolverr', 'http://192.168.0.5:8191');
        await advance(AUTOSAVE_DELAY_MS);
        expect(mock.api.saveSettings).toHaveBeenCalledTimes(1);
        expect(mock.api.saveSettings).toHaveBeenCalledWith({ ...DEFAULT_SETTINGS, mangaFlaresolverrUrl: 'http://192.168.0.5:8191' });
    });

    it('has a switch for the sources for adults, off by default, with its hint, and saves it right away', async () => {
        render(<SettingsPanel scope="manga" />);
        const toggle = screen.getByRole('switch', { name: 'Show adult (+18) sources' });
        expect(toggle).not.toBeChecked();
        expect(screen.getByText('Off by default. When on, the sources and the extensions made for adults are listed in Browse and in Extensions.')).toBeInTheDocument();
        fireEvent.click(toggle);
        await flushPromises();
        expect(mock.api.saveSettings).toHaveBeenCalledTimes(1);
        expect(mock.api.saveSettings).toHaveBeenCalledWith({ ...DEFAULT_SETTINGS, mangaShowAdult: true });
    });

    it('has a field for the language of the manga section, on automatic by default, with its hint, only in the settings of the manga', () => {
        const { unmount } = render(<SettingsPanel scope="manga" />);
        const field = screen.getByLabelText('Language of the sources');
        expect(field).toHaveValue('');
        expect(screen.getByRole('option', { name: 'Automatic (the language of the computer)' })).toBeInTheDocument();
        expect(screen.getByRole('option', { name: 'All languages' })).toBeInTheDocument();
        expect(
            screen.getByText('The sources, the search, the extensions and the move of a manga to another source are limited to this language. Automatic uses the language of the computer, or English when there is no source in it.')
        ).toBeInTheDocument();
        unmount();
        render(<SettingsPanel scope="downloads" />);
        expect(screen.queryByLabelText('Language of the sources')).not.toBeInTheDocument();
    });

    it('offers the languages of the sources that are loaded in the language field, and saves the choice right away', async () => {
        useMangaStore.setState({
            browse: { ...useMangaStore.getState().browse, sources: [makeSource({ id: '1', lang: 'pt' }), makeSource({ id: '2', lang: 'en' })], sourcesStatus: 'ready' }
        });
        render(<SettingsPanel scope="manga" />);
        expect(
            within(screen.getByLabelText('Language of the sources'))
                .getAllByRole('option')
                .map((option) => {
                    return option.getAttribute('value');
                })
        ).toEqual(['', 'all-languages', 'en', 'pt']);
        fireEvent.change(screen.getByLabelText('Language of the sources'), { target: { value: 'pt' } });
        await flushPromises();
        expect(mock.api.saveSettings).toHaveBeenCalledTimes(1);
        expect(mock.api.saveSettings).toHaveBeenCalledWith({ ...DEFAULT_SETTINGS, mangaLanguage: 'pt' });
        useMangaStore.setState({ browse: useMangaStore.getInitialState().browse });
    });

    it('shows the language that is saved in the language field', () => {
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, mangaLanguage: 'all-languages' } });
        render(<SettingsPanel scope="manga" />);
        expect(screen.getByLabelText('Language of the sources')).toHaveValue('all-languages');
    });

    it('has the stores in the settings of the manga, and the helper for Cloudflare in the global ones, since the anime uses it too', () => {
        useMangaStore.setState({ status: makeMangaStatus() });
        const shown = (['manga', 'global', 'downloads', 'anime'] as const).map((scope) => {
            const { unmount } = render(<SettingsPanel scope={scope} />);
            const found = [screen.queryByText('Extension stores') !== null, screen.queryByText('FlareSolverr (sites protected by Cloudflare)') !== null];
            unmount();
            return found;
        });
        expect(shown).toEqual([[true, false], [false, true], [false, false], [false, false]]);
    });

    it('has no helper for Cloudflare in the global settings where it does not run', () => {
        useMangaStore.setState({ status: makeMangaStatus({ supported: false }) });
        render(<SettingsPanel scope="global" />);
        expect(screen.queryByText('FlareSolverr (sites protected by Cloudflare)')).not.toBeInTheDocument();
    });

    it('saves that the helper for Cloudflare is wanted when it is installed, and that it is not when it is removed', async () => {
        useMangaStore.setState({ status: makeMangaStatus() });
        render(<SettingsPanel scope="global" />);
        fireEvent.click(screen.getByRole('button', { name: 'INSTALL' }));
        await flushPromises();
        expect(mock.api.saveSettings).toHaveBeenCalledWith({ ...DEFAULT_SETTINGS, mangaFlaresolverrEnabled: true });
        expect(mock.api.manga.installHelper).toHaveBeenCalledTimes(1);
    });

    it('does not offer to install the helper while the user has an address of their own', () => {
        useMangaStore.setState({ status: makeMangaStatus() });
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, mangaFlaresolverrUrl: 'http://192.168.0.5:8191' } });
        render(<SettingsPanel scope="global" />);
        expect(screen.queryByRole('button', { name: 'INSTALL' })).not.toBeInTheDocument();
        expect(screen.getByText('You gave the address of your own FlareSolverr, so the app installs and runs none.')).toBeInTheDocument();
    });

    it('has a switch to look for new chapters every hour, on by default, with its hint, and saves it right away', async () => {
        render(<SettingsPanel scope="manga" />);
        const toggle = screen.getByRole('switch', { name: 'Look for new chapters every hour' });
        expect(toggle).toBeChecked();
        expect(screen.getByText('Asks the sources about the mangas of the library and adds the new chapters to it. They are not downloaded.')).toBeInTheDocument();
        fireEvent.click(toggle);
        await flushPromises();
        expect(mock.api.saveSettings).toHaveBeenCalledTimes(1);
        expect(mock.api.saveSettings).toHaveBeenCalledWith({ ...DEFAULT_SETTINGS, mangaCheckNewChapters: false });
    });

    it('has a switch to download the new chapters, off by default, with its hint, and saves it right away', async () => {
        render(<SettingsPanel scope="manga" />);
        const toggle = screen.getByRole('switch', { name: 'Download the new chapters found' });
        expect(toggle).not.toBeChecked();
        expect(screen.getByText('The new chapters that the check (every hour, or the button that looks for them) finds are downloaded at once. Off: they are only added to the library.')).toBeInTheDocument();
        fireEvent.click(toggle);
        await flushPromises();
        expect(mock.api.saveSettings).toHaveBeenCalledTimes(1);
        expect(mock.api.saveSettings).toHaveBeenCalledWith({ ...DEFAULT_SETTINGS, mangaAutoDownloadNew: true });
    });

    describe('the browser for OPEN ON SITE', () => {
        const CHROME = { label: 'Google Chrome', engine: 'chrome' as const, dataDir: '/home/a/.config/google-chrome', profiles: [] };
        const CHROME_WORK = { label: 'Google Chrome (work)', engine: 'chrome' as const, dataDir: '/home/a/.config/google-chrome-work', profiles: [] };
        const FIREFOX_FOUND = { label: 'Firefox', engine: 'firefox' as const, dataDir: '/home/a/.mozilla/firefox', profiles: [] };

        function optionsOf(field: HTMLElement): string[] {
            return within(field)
                .getAllByRole('option')
                .map((option) => {
                    return option.textContent ?? '';
                });
        }

        it('looks for the browsers in the manga settings, and offers the one of the system and one entry for each kind found', async () => {
            mock.api.listBrowsers.mockResolvedValue([CHROME, CHROME_WORK, FIREFOX_FOUND]);
            render(<SettingsPanel scope="manga" />);
            await flushPromises();
            expect(mock.api.listBrowsers).toHaveBeenCalledTimes(1);
            expect(mock.api.listBrowsers).toHaveBeenCalledWith(false);
            const field = screen.getByLabelText('Browser for OPEN ON SITE');
            expect(field).toHaveValue('default');
            expect(optionsOf(field)).toEqual(['The browser of the system', 'Google Chrome', 'Firefox']);
            expect(screen.getByText('Where the page of a manga on its site is opened. If the browser is not found, the one of the system is used.')).toBeInTheDocument();
        });

        it('offers only the one of the system when no browser was found', async () => {
            render(<SettingsPanel scope="manga" />);
            await flushPromises();
            expect(optionsOf(screen.getByLabelText('Browser for OPEN ON SITE'))).toEqual(['The browser of the system']);
        });

        it('saves the browser right away', async () => {
            mock.api.listBrowsers.mockResolvedValue([CHROME, FIREFOX_FOUND]);
            render(<SettingsPanel scope="manga" />);
            await flushPromises();
            fireEvent.change(screen.getByLabelText('Browser for OPEN ON SITE'), { target: { value: 'firefox' } });
            await flushPromises();
            expect(mock.api.saveSettings).toHaveBeenCalledTimes(1);
            expect(mock.api.saveSettings).toHaveBeenCalledWith({ ...DEFAULT_SETTINGS, mangaSiteBrowser: 'firefox' });
        });

        it('keeps showing the browser that is saved when it is no longer found', async () => {
            useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, mangaSiteBrowser: 'vivaldi' } });
            mock.api.listBrowsers.mockResolvedValue([CHROME]);
            render(<SettingsPanel scope="manga" />);
            await flushPromises();
            const field = screen.getByLabelText('Browser for OPEN ON SITE');
            expect(field).toHaveValue('vivaldi');
            expect(optionsOf(field)).toEqual(['The browser of the system', 'Google Chrome', 'vivaldi']);
        });
    });

    it('migrates the folder of the mangas from the settings, and shows the new folder when it worked', async () => {
        mock.api.manga.migrateFolder.mockResolvedValue({ ok: true, chapters: 2, files: 2, destination: '/mnt/manga' });
        render(<SettingsPanel scope="manga" />);
        expect(screen.getByText(/Moves the downloaded chapters to another folder/)).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'MIGRATE FOLDER' }));
        await flushPromises();
        expect(mock.api.manga.migrateFolder).toHaveBeenCalledTimes(1);
        expect(screen.getByLabelText('Manga folder')).toHaveValue('/mnt/manga');
        expect(mock.api.saveSettings).toHaveBeenCalledWith({ ...DEFAULT_SETTINGS, mangaDirectory: '/mnt/manga' });
    });

    it('leaves the folder as it is when the migration did not happen', async () => {
        mock.api.manga.migrateFolder.mockResolvedValue({ ok: false, reason: 'conflict' });
        render(<SettingsPanel scope="manga" />);
        fireEvent.click(screen.getByRole('button', { name: 'MIGRATE FOLDER' }));
        await flushPromises();
        expect(screen.getByLabelText('Manga folder')).toHaveValue('');
        expect(mock.api.saveSettings).not.toHaveBeenCalled();
    });

    it('shows how far the migration is and cannot be started twice', () => {
        useMangaStore.setState({ migration: { done: 3, total: 10 } });
        render(<SettingsPanel scope="manga" />);
        const button = screen.getByRole('button', { name: 'MOVING… 3/10' });
        expect(button).toBeDisabled();
        useMangaStore.setState({ migration: null });
    });

    it('leaves the manga folder free to edit while the library is empty', () => {
        render(<SettingsPanel scope="manga" />);
        expect(screen.getByLabelText('Manga folder')).toBeEnabled();
        expect(screen.getByRole('button', { name: 'BROWSE' })).toBeEnabled();
        expect(screen.getByRole('button', { name: 'MIGRATE FOLDER' })).toBeEnabled();
        expect(screen.queryByText('With mangas in the library, the folder only changes through MIGRATE FOLDER, which moves the files too.')).not.toBeInTheDocument();
    });

    describe('with mangas in the library', () => {
        beforeEach(() => {
            useMangaStore.setState({ library: [makeLibraryManga([makeChapterRecord({ id: 1, status: 'done' })])] });
            useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, mangaDirectory: '/media/manga' } });
        });

        afterEach(() => {
            useMangaStore.setState({ library: [] });
        });

        it('fixes the folder: it cannot be typed nor browsed, and the hint says to use MIGRATE FOLDER', () => {
            render(<SettingsPanel scope="manga" />);
            expect(screen.getByLabelText('Manga folder')).toBeDisabled();
            expect(screen.getByLabelText('Manga folder')).toHaveValue('/media/manga');
            expect(screen.getByRole('button', { name: 'BROWSE' })).toBeDisabled();
            expect(screen.getByText('With mangas in the library, the folder only changes through MIGRATE FOLDER, which moves the files too.')).toBeInTheDocument();
            expect(screen.getByRole('button', { name: 'MIGRATE FOLDER' })).toBeEnabled();
        });

        it('keeps the hint out of the row of the folder, so BROWSE lines up with the field and not with the hint', () => {
            render(<SettingsPanel scope="manga" />);
            const row = screen.getByRole('button', { name: 'BROWSE' }).closest<HTMLElement>('.field-row')!;
            expect(within(row).getByLabelText('Manga folder')).toBeInTheDocument();
            const hint = screen.getByText('With mangas in the library, the folder only changes through MIGRATE FOLDER, which moves the files too.');
            expect(hint).toHaveClass('field__hint');
            expect(row).not.toContainElement(hint);
            expect(row.nextElementSibling).toBe(hint);
        });

        it('does not open the dialog to choose a folder nor save anything', () => {
            render(<SettingsPanel scope="manga" />);
            fireEvent.click(screen.getByRole('button', { name: 'BROWSE' }));
            expect(mock.api.chooseDirectory).not.toHaveBeenCalled();
            expect(mock.api.saveSettings).not.toHaveBeenCalled();
        });

        it('still migrates, then shows and saves the new folder', async () => {
            mock.api.manga.migrateFolder.mockResolvedValue({ ok: true, chapters: 1, files: 1, destination: '/mnt/new-manga' });
            render(<SettingsPanel scope="manga" />);
            fireEvent.click(screen.getByRole('button', { name: 'MIGRATE FOLDER' }));
            await flushPromises();
            expect(mock.api.manga.migrateFolder).toHaveBeenCalledTimes(1);
            expect(screen.getByLabelText('Manga folder')).toHaveValue('/mnt/new-manga');
            expect(screen.getByLabelText('Manga folder')).toBeDisabled();
            expect(mock.api.saveSettings).toHaveBeenCalledWith({ ...DEFAULT_SETTINGS, mangaDirectory: '/mnt/new-manga' });
        });

        it('frees the folder again when the library is emptied', () => {
            const { rerender } = render(<SettingsPanel scope="manga" />);
            expect(screen.getByLabelText('Manga folder')).toBeDisabled();
            act(() => {
                useMangaStore.setState({ library: [] });
            });
            rerender(<SettingsPanel scope="manga" />);
            expect(screen.getByLabelText('Manga folder')).toBeEnabled();
            expect(screen.getByRole('button', { name: 'BROWSE' })).toBeEnabled();
        });
    });

    it('saves the folder only after the delay', async () => {
        render(<SettingsPanel scope="manga" />);
        type('Manga folder', '/media/manga');
        expect(screen.getByText('Unsaved changes…')).toBeInTheDocument();
        await advance(AUTOSAVE_DELAY_MS - 1);
        expect(mock.api.saveSettings).not.toHaveBeenCalled();
        await advance(1);
        expect(mock.api.saveSettings).toHaveBeenCalledTimes(1);
        expect(mock.api.saveSettings).toHaveBeenCalledWith({ ...DEFAULT_SETTINGS, mangaDirectory: '/media/manga' });
    });

    it('fills the folder from the directory chooser and saves it right away', async () => {
        mock.api.chooseDirectory.mockResolvedValueOnce('/picked/manga');
        render(<SettingsPanel scope="manga" />);
        fireEvent.click(screen.getByRole('button', { name: 'BROWSE' }));
        await flushPromises();
        expect(screen.getByLabelText('Manga folder')).toHaveValue('/picked/manga');
        expect(mock.api.saveSettings).toHaveBeenCalledWith({ ...DEFAULT_SETTINGS, mangaDirectory: '/picked/manga' });
    });

    it('keeps the folder when the chooser is cancelled', async () => {
        mock.api.chooseDirectory.mockResolvedValueOnce(null);
        useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, mangaDirectory: '/keep' } });
        render(<SettingsPanel scope="manga" />);
        fireEvent.click(screen.getByRole('button', { name: 'BROWSE' }));
        await flushPromises();
        expect(screen.getByLabelText('Manga folder')).toHaveValue('/keep');
        expect(mock.api.saveSettings).not.toHaveBeenCalled();
    });
});

describe('SettingsPanel status of the programs', () => {
    function blockNames(): string[] {
        return screen.queryAllByTestId(/^program-/).map((row) => {
            return row.getAttribute('data-testid') ?? '';
        });
    }

    it('shows ffmpeg in the settings of the whole app, and only it', () => {
        render(<SettingsPanel scope="global" />);
        expect(screen.getByTestId('programs-block-global')).toBeInTheDocument();
        expect(blockNames()).toEqual(['program-ffmpeg']);
    });

    it('shows yt-dlp and deno in the settings of the video downloader, and no other block of programs', () => {
        render(<SettingsPanel scope="downloads" />);
        expect(screen.getByTestId('programs-block-downloads')).toBeInTheDocument();
        expect(screen.queryByTestId('programs-block-global')).not.toBeInTheDocument();
        expect(blockNames()).toEqual(['program-ytdlp', 'program-deno']);
    });

    it('shows ani-cli, busybox and curl in the settings of the anime, where the section exists', () => {
        useAnimeStore.setState({ status: makeStatus() });
        render(<SettingsPanel scope="anime" />);
        expect(screen.getByTestId('programs-block-anime')).toBeInTheDocument();
        expect(blockNames()).toEqual(['program-anicli', 'program-busybox', 'program-curl']);
    });

    it('leaves the block out of the anime settings where the section does not exist', () => {
        render(<SettingsPanel scope="anime" />);
        expect(screen.queryByTestId('programs-block-anime')).not.toBeInTheDocument();
    });

    it('has no block of programs in the settings of the manga (its server has its own)', () => {
        render(<SettingsPanel scope="manga" />);
        expect(screen.queryByTestId('programs-block-global')).not.toBeInTheDocument();
        expect(screen.queryByTestId('programs-block-downloads')).not.toBeInTheDocument();
        expect(screen.queryByTestId('programs-block-anime')).not.toBeInTheDocument();
    });
});

function diskUsageOf(directory: string, sibling: DiskSection): DiskUsage {
    return {
        directory,
        totalBytes: 1024 ** 3,
        freeBytes: 512 * 1024 ** 2,
        folderBytes: 0,
        sibling: { section: sibling, directory: `/${sibling}`, bytes: 0, placement: 'same-disk' }
    };
}

describe('SettingsPanel disk space', () => {
    it('shows the disk space of the anime in its settings, below the anime panel', async () => {
        useAnimeStore.setState({ status: makeStatus(), library: [] });
        mock.api.getDiskUsage.mockResolvedValue(diskUsageOf('/anime', 'manga'));
        render(<SettingsPanel scope="anime" />);
        await flushPromises();
        expect(screen.getByTestId('disk-usage-anime')).toBeInTheDocument();
        expect(screen.queryByTestId('disk-usage-manga')).not.toBeInTheDocument();
        expect(screen.getByText('Manga folder')).toBeInTheDocument();
        expect(mock.api.getDiskUsage).toHaveBeenCalledWith('anime');
        expect(mock.api.getDiskUsage).toHaveBeenCalledTimes(1);
    });

    it('does not show the disk space of the anime where the section is not supported', async () => {
        render(<SettingsPanel scope="anime" />);
        await flushPromises();
        expect(screen.queryByTestId('disk-usage-anime')).not.toBeInTheDocument();
        expect(mock.api.getDiskUsage).not.toHaveBeenCalled();
    });

    it('shows the disk space of the manga in its settings', async () => {
        mock.api.getDiskUsage.mockResolvedValue(diskUsageOf('/manga', 'anime'));
        render(<SettingsPanel scope="manga" />);
        await flushPromises();
        expect(screen.getByTestId('disk-usage-manga')).toBeInTheDocument();
        expect(screen.queryByTestId('disk-usage-anime')).not.toBeInTheDocument();
        expect(screen.getByText('Anime folder')).toBeInTheDocument();
        expect(mock.api.getDiskUsage).toHaveBeenCalledWith('manga');
        expect(mock.api.getDiskUsage).toHaveBeenCalledTimes(1);
    });

    it.each(['global', 'downloads'] as const)('does not show the disk space in the %s settings', async (scope) => {
        render(<SettingsPanel scope={scope} />);
        await flushPromises();
        expect(screen.queryByTestId('disk-usage-anime')).not.toBeInTheDocument();
        expect(screen.queryByTestId('disk-usage-manga')).not.toBeInTheDocument();
        expect(mock.api.getDiskUsage).not.toHaveBeenCalled();
    });

    describe('reading the disk again', () => {
        beforeEach(() => {
            useAnimeStore.setState({ status: makeStatus(), library: [] });
            useMangaStore.setState({ library: [] });
            mock.api.getDiskUsage.mockResolvedValue(diskUsageOf('/x', 'manga'));
        });

        it('reads the anime disk again when the anime folder changes', async () => {
            render(<SettingsPanel scope="anime" />);
            await flushPromises();
            act(() => {
                useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, animeDownloadDir: '/media/other' } });
            });
            await flushPromises();
            expect(mock.api.getDiskUsage).toHaveBeenCalledTimes(2);
        });

        it('reads the anime disk again when the number of anime changes', async () => {
            render(<SettingsPanel scope="anime" />);
            await flushPromises();
            act(() => {
                useAnimeStore.setState({ library: [makeAnime([makeEpisode({ id: 1, status: 'done' })])] });
            });
            await flushPromises();
            expect(mock.api.getDiskUsage).toHaveBeenCalledTimes(2);
        });

        it('reads the anime disk again when the manga folder changes, because the manga is shown there too', async () => {
            render(<SettingsPanel scope="anime" />);
            await flushPromises();
            act(() => {
                useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, mangaDirectory: '/media/manga-elsewhere' } });
            });
            await flushPromises();
            expect(mock.api.getDiskUsage).toHaveBeenCalledTimes(2);
            expect(mock.api.getDiskUsage).toHaveBeenLastCalledWith('anime');
        });

        it('reads the anime disk again when the number of mangas changes', async () => {
            render(<SettingsPanel scope="anime" />);
            await flushPromises();
            act(() => {
                useMangaStore.setState({ library: [makeLibraryManga([makeChapterRecord({ id: 1, status: 'done' })])] });
            });
            await flushPromises();
            expect(mock.api.getDiskUsage).toHaveBeenCalledTimes(2);
        });

        it('reads the manga disk again when the manga folder or the number of mangas changes', async () => {
            render(<SettingsPanel scope="manga" />);
            await flushPromises();
            act(() => {
                useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, mangaDirectory: '/media/other' } });
            });
            await flushPromises();
            expect(mock.api.getDiskUsage).toHaveBeenCalledTimes(2);
            act(() => {
                useMangaStore.setState({ library: [makeLibraryManga([makeChapterRecord({ id: 1, status: 'done' })])] });
            });
            await flushPromises();
            expect(mock.api.getDiskUsage).toHaveBeenCalledTimes(3);
        });

        it('reads the manga disk again when the anime folder or the number of anime changes, because the anime is shown there too', async () => {
            render(<SettingsPanel scope="manga" />);
            await flushPromises();
            act(() => {
                useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, animeDownloadDir: '/media/anime-elsewhere' } });
            });
            await flushPromises();
            expect(mock.api.getDiskUsage).toHaveBeenCalledTimes(2);
            act(() => {
                useAnimeStore.setState({ library: [makeAnime([makeEpisode({ id: 1, status: 'done' })])] });
            });
            await flushPromises();
            expect(mock.api.getDiskUsage).toHaveBeenCalledTimes(3);
            expect(mock.api.getDiskUsage).toHaveBeenLastCalledWith('manga');
        });
    });

    describe('while the folder is migrated', () => {
        beforeEach(() => {
            useAnimeStore.setState({ status: makeStatus(), library: [] });
            useMangaStore.setState({ library: [] });
            mock.api.getDiskUsage.mockResolvedValue(diskUsageOf('/x', 'manga'));
        });

        afterEach(() => {
            useAnimeStore.setState({ migration: null });
            useMangaStore.setState({ migration: null });
        });

        it('does not read the anime disk during the migration of the anime folder, and reads it when it ends', async () => {
            useAnimeStore.setState({ migration: { done: 3, total: 8 } });
            render(<SettingsPanel scope="anime" />);
            await flushPromises();
            expect(mock.api.getDiskUsage).not.toHaveBeenCalled();
            expect(within(screen.getByTestId('disk-usage-anime')).getByRole('button', { name: 'REFRESH' })).toBeDisabled();
            act(() => {
                useAnimeStore.setState({ migration: null });
            });
            await flushPromises();
            expect(mock.api.getDiskUsage).toHaveBeenCalledTimes(1);
            expect(within(screen.getByTestId('disk-usage-anime')).getByRole('button', { name: 'REFRESH' })).toBeEnabled();
        });

        it('does not read the manga disk during the migration of the manga folder, and reads it when it ends', async () => {
            useMangaStore.setState({ migration: { done: 1, total: 4 } });
            render(<SettingsPanel scope="manga" />);
            await flushPromises();
            expect(mock.api.getDiskUsage).not.toHaveBeenCalled();
            expect(within(screen.getByTestId('disk-usage-manga')).getByRole('button', { name: 'REFRESH' })).toBeDisabled();
            act(() => {
                useMangaStore.setState({ migration: null });
            });
            await flushPromises();
            expect(mock.api.getDiskUsage).toHaveBeenCalledTimes(1);
            expect(within(screen.getByTestId('disk-usage-manga')).getByRole('button', { name: 'REFRESH' })).toBeEnabled();
        });

        it('reads the anime disk after the migration, and again when the new folder is saved', async () => {
            mock.api.migrateAnimeFolder.mockResolvedValue({ ok: true, episodes: 1, files: 2, destination: '/new/anime' });
            mock.api.getAnimeStatus.mockResolvedValue(makeStatus());
            mock.api.listAnimeLibrary.mockResolvedValue([makeAnime([makeEpisode({ id: 1, status: 'done' })])]);
            await useAnimeStore.getState().init();
            render(<SettingsPanel scope="anime" />);
            await flushPromises();
            expect(mock.api.getDiskUsage).toHaveBeenCalledTimes(1);

            fireEvent.click(screen.getByRole('button', { name: 'MIGRATE FOLDER' }));
            await flushPromises();
            expect(mock.api.saveSettings).toHaveBeenCalledWith({ ...DEFAULT_SETTINGS, animeDownloadDir: '/new/anime' });
            expect(mock.api.getDiskUsage).toHaveBeenCalledTimes(3);
            expect(mock.api.getDiskUsage).toHaveBeenLastCalledWith('anime');
        });

        it('reads the manga disk after the migration, and again when the new folder is saved', async () => {
            mock.api.manga.migrateFolder.mockResolvedValue({ ok: true, chapters: 1, files: 1, destination: '/mnt/new-manga' });
            render(<SettingsPanel scope="manga" />);
            await flushPromises();
            expect(mock.api.getDiskUsage).toHaveBeenCalledTimes(1);

            fireEvent.click(screen.getByRole('button', { name: 'MIGRATE FOLDER' }));
            await flushPromises();
            expect(mock.api.saveSettings).toHaveBeenCalledWith({ ...DEFAULT_SETTINGS, mangaDirectory: '/mnt/new-manga' });
            expect(mock.api.getDiskUsage).toHaveBeenCalledTimes(3);
            expect(mock.api.getDiskUsage).toHaveBeenLastCalledWith('manga');
        });
    });
});

describe('SettingsPanel: the volume of the sounds', () => {
    beforeEach(() => {
        useUiPrefsStore.setState({ soundVolume: 1 });
    });

    it('is in the appearance of the whole app, a slider from 0 to 1 that shows the volume kept', () => {
        useUiPrefsStore.setState({ soundVolume: 0.4 });
        render(<SettingsPanel scope="global" />);
        const slider = screen.getByLabelText('Sound volume');
        expect(slider).toHaveAttribute('type', 'range');
        expect(slider).toHaveAttribute('min', '0');
        expect(slider).toHaveAttribute('max', '1');
        expect(slider).toHaveAttribute('step', '0.05');
        expect(slider).toHaveValue('0.4');
        expect(screen.getByText('How loud the short sounds of the navigation and of the events are. The button of the top bar turns them on and off.')).toBeInTheDocument();
    });

    it('changes the volume of the window as it moves, without touching the settings of the app', () => {
        render(<SettingsPanel scope="global" />);
        fireEvent.change(screen.getByLabelText('Sound volume'), { target: { value: '0.25' } });
        expect(useUiPrefsStore.getState().soundVolume).toBe(0.25);
        expect(screen.getByLabelText('Sound volume')).toHaveValue('0.25');
        expect(mock.api.saveSettings).not.toHaveBeenCalled();
    });

    it('is not in the settings of a section', () => {
        render(<SettingsPanel scope="downloads" />);
        expect(screen.queryByLabelText('Sound volume')).not.toBeInTheDocument();
    });
});

function blockTitles(): Array<string | null> {
    return Array.from(document.querySelectorAll('.settings > fieldset > legend')).map((legend) => {
        return legend.textContent;
    });
}

describe('SettingsPanel order of the blocks', () => {
    it('orders the video downloader blocks so the columns end close to each other, the logs last', async () => {
        render(<SettingsPanel scope="downloads" />);
        expect(blockTitles()).toEqual(['OUTPUT', 'PLAYLISTS & SUBTITLES', 'Status of the programs', 'QUALITY & FORMAT', 'ADVANCED', 'LIVE STREAMS', 'BROWSER COOKIES', 'DIAGNOSTICS']);
        await flushPromises();
    });

    it('ends the settings of the whole app with the logs', async () => {
        render(<SettingsPanel scope="global" />);
        expect(blockTitles().at(-1)).toBe('DIAGNOSTICS');
        await flushPromises();
    });

    it('splits the anime settings by subject, orders them so the columns end close to each other, and puts the disk space last, after the logs', async () => {
        useAnimeStore.setState({ status: makeStatus() });
        render(<SettingsPanel scope="anime" />);
        expect(blockTitles()).toEqual([
            'FOLDER & LIBRARY',
            'SUBTITLE TRANSLATION (LANGUAGE MODEL)',
            'SUBTITLE CREATION (SPEECH TO TEXT)',
            'Status of the programs',
            'DOWNLOADS',
            'NEW EPISODES',
            'DIAGNOSTICS',
            'DISK SPACE'
        ]);
        await flushPromises();
    });

    it('puts each anime setting in the block of its subject', async () => {
        useAnimeStore.setState({ status: makeStatus() });
        render(<SettingsPanel scope="anime" />);
        const block = (title: string): HTMLElement => {
            return screen.getByText(title, { selector: 'legend' }).parentElement as HTMLElement;
        };
        expect(within(block('FOLDER & LIBRARY')).getByLabelText('Anime download folder')).toBeInTheDocument();
        expect(within(block('FOLDER & LIBRARY')).getByRole('button', { name: 'MIGRATE FOLDER' })).toBeInTheDocument();
        expect(within(block('FOLDER & LIBRARY')).getByRole('button', { name: 'CHECK DOWNLOADED EPISODES' })).toBeInTheDocument();
        expect(within(block('DOWNLOADS')).getByLabelText('Anime subtitles')).toBeInTheDocument();
        expect(within(block('DOWNLOADS')).getByLabelText('Translate the subtitles of the episodes downloaded')).toBeInTheDocument();
        expect(within(block('NEW EPISODES')).getByLabelText('Look for new episodes every 3 hours')).toBeInTheDocument();
        expect(within(block('NEW EPISODES')).getByLabelText('Download the new episodes found')).toBeInTheDocument();
        expect(within(block('SUBTITLE TRANSLATION (LANGUAGE MODEL)')).getByLabelText('Provider')).toBeInTheDocument();
        expect(within(block('SUBTITLE CREATION (SPEECH TO TEXT)')).getByLabelText('Speech-to-text service')).toBeInTheDocument();
        await flushPromises();
    });

    it('splits the manga settings by subject, orders them so the columns end close to each other, and puts the disk space last', async () => {
        render(<SettingsPanel scope="manga" />);
        expect(blockTitles()).toEqual(['FOLDER & FORMAT', 'NEW CHAPTERS', 'CHAPTER TRANSLATION (LANGUAGE MODEL)', 'SOURCES', 'Extension stores', 'Status of the programs', 'DIAGNOSTICS', 'DISK SPACE']);
        const block = (title: string): HTMLElement => {
            return screen.getByText(title, { selector: 'legend' }).parentElement as HTMLElement;
        };
        expect(within(block('FOLDER & FORMAT')).getByLabelText('Manga folder')).toBeInTheDocument();
        expect(within(block('FOLDER & FORMAT')).getByRole('button', { name: 'MIGRATE FOLDER' })).toBeInTheDocument();
        expect(within(block('FOLDER & FORMAT')).getByLabelText('Format of each chapter')).toBeInTheDocument();
        expect(within(block('SOURCES')).getByLabelText('Show adult (+18) sources')).toBeInTheDocument();
        expect(within(block('SOURCES')).getByLabelText('Language of the sources')).toBeInTheDocument();
        expect(within(block('SOURCES')).getByLabelText('Browser for OPEN ON SITE')).toBeInTheDocument();
        expect(within(block('NEW CHAPTERS')).getByLabelText('Look for new chapters every hour')).toBeInTheDocument();
        expect(within(block('NEW CHAPTERS')).getByLabelText('Download the new chapters found')).toBeInTheDocument();
        await flushPromises();
    });

    it('saves the address of a FlareSolverr typed in its block, 2 s after typing', async () => {
        useMangaStore.setState({ status: makeMangaStatus() });
        render(<SettingsPanel scope="global" />);
        type('Address of your FlareSolverr', 'http://10.0.0.2:8191');
        expect(mock.api.saveSettings).not.toHaveBeenCalled();
        await advance(AUTOSAVE_DELAY_MS);
        expect(mock.api.saveSettings).toHaveBeenCalledTimes(1);
        expect(mock.api.saveSettings).toHaveBeenCalledWith({ ...DEFAULT_SETTINGS, mangaFlaresolverrUrl: 'http://10.0.0.2:8191' });
    });

    it.each<['global' | 'downloads' | 'anime' | 'manga', string]>([
        ['global', 'LOGS — ffmpeg · FlareSolverr'],
        ['downloads', 'LOGS — yt-dlp'],
        ['anime', 'LOGS — ani-cli'],
        ['manga', 'LOGS — Suwayomi']
    ])('opens the logs of the programs of the %s settings', async (scope, heading) => {
        useAnimeStore.setState({ status: makeStatus() });
        render(<SettingsPanel scope={scope} />);
        fireEvent.click(screen.getByRole('button', { name: 'VIEW LOGS' }));
        expect(screen.getByRole('dialog', { name: heading })).toBeInTheDocument();
        await flushPromises();
    });
});
