// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { MangaToolUpdateResult, MangaToolVersions } from '@shared/manga';
import { HelperUpdates } from '@renderer/components/HelperUpdates';
import { useMangaStore } from '@renderer/store/mangaStore';
import { openErrorDialog } from '../../helpers/errorDialog';
import { installMockApi, type MockApiHandle } from '../../helpers/mockApi';

let mock: MockApiHandle;
const initialManga = useMangaStore.getState();

beforeEach(() => {
    mock = installMockApi();
    useMangaStore.setState({ ...initialManga });
});

function versions(flaresolverr: MangaToolVersions['flaresolverr'] = { current: 'v3.5.2', latest: 'v3.6.0', error: null, updatable: true }): MangaToolVersions {
    return { flaresolverr };
}

function show(toolVersions: MangaToolVersions | null, extra: Partial<typeof initialManga> = {}): void {
    useMangaStore.setState({ ...initialManga, toolVersions, ...extra });
}

const helper = () => {
    return screen.getByTestId('helper-updates');
};

describe('HelperUpdates', () => {
    it('looks for updates with the button', async () => {
        const user = userEvent.setup();
        show(null);
        render(<HelperUpdates />);
        expect(screen.getByText('Updating takes the latest release of FlareSolverr (from GitHub) and switches to it at once.')).toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'CHECK FOR UPDATES' }));
        expect(mock.api.manga.checkToolUpdates).toHaveBeenCalledTimes(1);
        expect(mock.api.manga.checkToolUpdates).toHaveBeenCalledWith();
    });

    it('disables the check while it is looking', () => {
        show(null, { toolsChecking: true });
        render(<HelperUpdates />);
        expect(screen.getByRole('button', { name: 'LOOKING…' })).toBeDisabled();
    });

    it('shows the latest version of the helper and offers to update it', () => {
        show(versions());
        render(<HelperUpdates />);
        expect(within(helper()).getByText('Latest: v3.6.0')).toBeInTheDocument();
        expect(within(helper()).getByRole('button', { name: 'UPDATE TO v3.6.0' })).toBeEnabled();
    });

    it('offers no update when the latest is the one in use', () => {
        show(versions({ current: 'v3.6.0', latest: 'v3.6.0', error: null, updatable: false }));
        render(<HelperUpdates />);
        expect(screen.queryByRole('button', { name: /^UPDATE TO/ })).not.toBeInTheDocument();
        expect(within(helper()).getByText('Latest: v3.6.0')).toBeInTheDocument();
    });

    it('updates the helper with its button', async () => {
        const user = userEvent.setup();
        mock.api.manga.checkToolUpdates.mockResolvedValue(versions());
        show(versions());
        render(<HelperUpdates />);
        await user.click(within(helper()).getByRole('button', { name: 'UPDATE TO v3.6.0' }));
        expect(mock.api.manga.updateHelper).toHaveBeenCalledTimes(1);
        expect(mock.api.manga.updateHelper).toHaveBeenCalledWith();
    });

    it('disables the button of the helper while it updates', () => {
        show(versions(), { updating: { helper: true } });
        render(<HelperUpdates />);
        expect(within(helper()).getByRole('button', { name: 'UPDATING…' })).toBeDisabled();
    });

    it('offers no update of the helper when the app runs none', () => {
        show(versions(null));
        render(<HelperUpdates />);
        expect(within(helper()).queryByRole('button', { name: /^UPDATE TO/ })).not.toBeInTheDocument();
        expect(within(helper()).queryByText(/^Latest:/)).not.toBeInTheDocument();
    });

    it('says why the latest version could not be found', () => {
        show(versions({ current: 'v3.5.2', latest: null, error: 'timeout', updatable: false }));
        render(<HelperUpdates />);
        expect(within(helper()).getByRole('alert')).toHaveTextContent('Could not look for the latest version: timeout');
        expect(screen.queryByText(/^Latest:/)).not.toBeInTheDocument();
    });

    it.each<[MangaToolUpdateResult, string]>([
        [{ ok: true, version: 'v3.6.0' }, 'Updated to v3.6.0.'],
        [{ ok: false, reason: 'current', message: null }, 'Already on the latest version.'],
        [{ ok: false, reason: 'busy', message: null }, 'Another update is going on.'],
        [{ ok: false, reason: 'not-installed', message: null }, 'FlareSolverr is not installed.'],
        [{ ok: false, reason: 'unsupported', message: null }, 'There is no program for this system in the latest release.'],
        [{ ok: false, reason: 'failed', message: 'manifest unknown' }, 'The update failed. Nothing changed.']
    ])('says how the update of the helper went: %j', async (result, text) => {
        const user = userEvent.setup();
        show(versions(), { updateResults: { helper: result } });
        render(<HelperUpdates />);
        const line = within(helper()).getByText(text);
        if (result.ok) {
            expect(line).not.toHaveAttribute('role');
            expect(line).not.toHaveAttribute('title');
            return;
        }
        const alert = line.closest('[role="alert"]');
        expect(alert).toHaveClass('field__warning');
        expect(alert).not.toHaveAttribute('title');
        if (result.message === null) {
            expect(line).toBe(alert);
            expect(within(helper()).queryByRole('button', { name: text })).not.toBeInTheDocument();
            return;
        }
        expect(line).toHaveAttribute('title', 'Click to see the technical error');
        const dialog = await openErrorDialog(user, text);
        expect(within(dialog).getByTestId('error-message')).toHaveTextContent(result.message);
    });
});
