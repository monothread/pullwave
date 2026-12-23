import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import './display';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { STORAGE_MARKER_FILES } from '../../src/shared/storage';
import { installedProgramsEnv } from './programs';
import { leaveHome } from './startScreen';

const ROOT = resolve(__dirname, '../..');
const ELECTRON_PATH = createRequire(__filename)('electron') as unknown as string;

let workDir: string;
let app: ElectronApplication | null = null;

test.beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), 'pullwave-storage-e2e-'));
});

test.afterEach(async () => {
    if (app !== null) {
        await app.close();
        app = null;
    }
    rmSync(workDir, { recursive: true, force: true });
});

async function launchIsolated(env: Record<string, string> = {}): Promise<{ page: Page; userData: string; animeDir: string; mangaDir: string; secondDisk: string }> {
    const userData = join(workDir, 'userData');
    const downloadsDir = join(workDir, 'downloads');
    const animeDir = join(downloadsDir, 'Pullwave Anime');
    const mangaDir = join(downloadsDir, 'Pullwave Manga');
    const secondDisk = join(workDir, 'usb-disk');
    mkdirSync(userData, { recursive: true });
    mkdirSync(animeDir, { recursive: true });
    mkdirSync(mangaDir, { recursive: true });
    mkdirSync(secondDisk, { recursive: true });
    writeFileSync(
        join(userData, 'settings.json'),
        JSON.stringify({
            language: 'en',
            checkUpdatesOnStart: false,
            downloadDir: downloadsDir,
            animeDownloadDir: animeDir,
            mangaDirectory: mangaDir
        })
    );
    app = await electron.launch({
        executablePath: ELECTRON_PATH,
        args: [ROOT, '--no-sandbox', `--user-data-dir=${userData}`],
        env: {
            ...process.env,
            ...installedProgramsEnv(workDir),
            PULLWAVE_STORAGE_ADD_DIR: secondDisk,
            PULLWAVE_MANGA_URL: 'http://127.0.0.1:9',
            PULLWAVE_ANILIST_URL: 'http://127.0.0.1:9/graphql',
            PULLWAVE_COVER_FALLBACK_URL: 'http://127.0.0.1:9',
            ...env
        }
    });
    const page = await app.firstWindow();
    await page.waitForSelector('.logo');
    await expect(page.getByText('// BOOTING SYSTEMS…')).toBeHidden({ timeout: 60000 });
    await leaveHome(page);
    return { page, userData, animeDir, mangaDir, secondDisk };
}

test('opens anime storage manager, adds a disk with anime marker, detects offline removal, and keeps manga independent', async () => {
    const { page, secondDisk } = await launchIsolated();

    await page.getByRole('button', { name: 'ANIME', exact: true }).click();
    await page.locator('main').getByRole('button', { name: 'SETTINGS', exact: true }).click();
    await expect(page.getByTestId('anime-manage-storage')).toBeVisible();
    await page.getByTestId('anime-manage-storage').click();

    await expect(page.getByTestId('storage-manager-page')).toBeVisible();
    await expect(page.getByText('Anime Storage & Disks')).toBeVisible();
    await expect(page.getByRole('button', { name: 'SCAN ANIME' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'SCAN MANGA' })).toBeHidden();
    await expect(page.getByTestId('storage-volume-primary')).toBeVisible();

    await page.getByPlaceholder('Disk label (optional)').fill('Test USB');
    await page.getByTestId('storage-add-volume').click();

    await expect(page.getByTestId('storage-notice')).toContainText('Added disk "Test USB".');
    expect(existsSync(join(secondDisk, STORAGE_MARKER_FILES.anime))).toBe(true);
    expect(existsSync(join(secondDisk, STORAGE_MARKER_FILES.manga))).toBe(false);
    const marker = JSON.parse(readFileSync(join(secondDisk, STORAGE_MARKER_FILES.anime), 'utf-8')) as { volumeId: string; section: string; label: string };
    expect(marker.section).toBe('anime');
    expect(marker.label).toBe('Test USB');

    const addedCard = page.getByTestId(`storage-volume-${marker.volumeId}`);
    await expect(addedCard).toBeVisible();

    const markerRaw = readFileSync(join(secondDisk, STORAGE_MARKER_FILES.anime), 'utf-8');
    rmSync(join(secondDisk, STORAGE_MARKER_FILES.anime));
    await page.getByRole('button', { name: 'REFRESH' }).click();
    await expect(addedCard).toContainText('OFFLINE');
    await expect(addedCard).toContainText(/marker file is missing/i);
    await expect(page.getByTestId(`storage-check-${marker.volumeId}`)).toBeVisible();
    await expect(page.getByTestId(`storage-reconnect-${marker.volumeId}`)).toBeVisible();

    await page.getByTestId(`storage-check-${marker.volumeId}`).click();
    await expect(page.getByTestId('storage-notice')).toContainText('Disk "Test USB" is still offline.');

    writeFileSync(join(secondDisk, STORAGE_MARKER_FILES.anime), markerRaw);
    await page.getByTestId(`storage-check-${marker.volumeId}`).click();
    await expect(page.getByTestId('storage-notice')).toContainText('Disk "Test USB" is back online.');
    await expect(addedCard).toContainText('ONLINE');
    await expect(page.getByTestId(`storage-check-${marker.volumeId}`)).toBeHidden();

    rmSync(join(secondDisk, STORAGE_MARKER_FILES.anime));
    await page.getByRole('button', { name: 'REFRESH' }).click();
    await expect(addedCard).toContainText('OFFLINE');

    await addedCard.getByRole('button', { name: 'Remove disk Test USB' }).click();
    await page.getByRole('button', { name: 'REMOVE DISK', exact: true }).click();
    await expect(page.getByTestId('storage-notice')).toContainText('Removed disk "Test USB"');
    await expect(addedCard).toBeHidden();
});

test('opens manga storage manager independently from anime and returns back to manga settings', async () => {
    const { page } = await launchIsolated();

    await page.getByRole('button', { name: 'MANGA', exact: true }).click();
    await page.locator('main').getByRole('button', { name: 'SETTINGS', exact: true }).click();
    await expect(page.getByTestId('manga-manage-storage')).toBeVisible();
    await page.getByTestId('manga-manage-storage').click();

    await expect(page.getByTestId('storage-manager-page')).toBeVisible();
    await expect(page.getByText('Manga Storage & Disks')).toBeVisible();
    await expect(page.getByRole('button', { name: 'SCAN MANGA' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'SCAN ANIME' })).toBeHidden();
    await expect(page.getByTestId('storage-volume-primary')).toBeVisible();

    await page.getByRole('button', { name: '← BACK' }).click();
    await expect(page.getByTestId('manga-manage-storage')).toBeVisible();
});

test('scans an anime from disk 1, moves it to disk 2 through the UI, and verifies destination file', async () => {
    const { page, animeDir, secondDisk } = await launchIsolated();
    const epDir = join(animeDir, 'Trigun', 'Episode 1');
    mkdirSync(epDir, { recursive: true });
    writeFileSync(join(epDir, 'Trigun Episode 1.mp4'), 'trigun-video-data');
    writeFileSync(
        join(epDir, 'pullwave.json'),
        JSON.stringify({
            version: 1,
            title: 'Trigun',
            query: 'trigun',
            searchIndex: 1,
            audio: 'sub',
            number: '1',
            positionSeconds: 0,
            durationSeconds: 0,
            watched: false
        })
    );

    await page.getByRole('button', { name: 'ANIME', exact: true }).click();
    await page.locator('main').getByRole('button', { name: 'SETTINGS', exact: true }).click();
    await page.getByTestId('anime-manage-storage').click();
    await expect(page.getByTestId('storage-manager-page')).toBeVisible();

    await page.getByPlaceholder('Disk label (optional)').fill('Second Disk');
    await page.getByTestId('storage-add-volume').click();
    await expect(page.getByTestId('storage-notice')).toContainText('Added disk "Second Disk".');

    await page.getByTestId('storage-volume-primary').getByRole('button', { name: 'SCAN ANIME' }).click();
    await expect(page.getByTestId('storage-notice')).toContainText('1 added');

    const secondCard = page.locator('[data-testid^="storage-volume-"]').filter({ hasText: 'Second Disk' });
    await secondCard.getByText(secondDisk).click();
    await expect(secondCard.getByRole('button', { name: 'Second Disk', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('storage-volume-primary').getByText('1 ANIME')).toBeVisible();
    await expect(secondCard.getByText('0 ANIME')).toBeVisible();

    await page.getByTestId('storage-volume-primary').getByText(animeDir).click();
    await expect(page.getByTestId('storage-volume-primary').getByRole('button', { name: 'Primary Library', exact: true })).toHaveAttribute('aria-pressed', 'true');
    const moveBtn = page.locator('[data-testid^="storage-move-anime-"]').first();
    await expect(moveBtn).toBeVisible();
    await moveBtn.click();

    await expect(page.getByTestId('storage-notice')).toContainText('Moved "Trigun" to "Second Disk"');
    expect(existsSync(join(secondDisk, 'Trigun', 'Episode 1', 'Trigun Episode 1.mp4'))).toBe(true);
    expect(existsSync(join(epDir, 'Trigun Episode 1.mp4'))).toBe(false);
});

test('migrates a secondary disk folder through the UI and preserves its volumeId marker', async () => {
    const relocatedDisk = join(workDir, 'usb-relocated');
    mkdirSync(relocatedDisk, { recursive: true });
    const { page, secondDisk } = await launchIsolated({ PULLWAVE_STORAGE_MIGRATE_DIR: relocatedDisk });

    await page.getByRole('button', { name: 'ANIME', exact: true }).click();
    await page.locator('main').getByRole('button', { name: 'SETTINGS', exact: true }).click();
    await page.getByTestId('anime-manage-storage').click();

    await page.getByPlaceholder('Disk label (optional)').fill('Second Disk');
    await page.getByTestId('storage-add-volume').click();
    await expect(page.getByTestId('storage-notice')).toContainText('Added disk "Second Disk".');

    const oldMarker = JSON.parse(readFileSync(join(secondDisk, STORAGE_MARKER_FILES.anime), 'utf-8')) as { volumeId: string };
    const epDir = join(secondDisk, 'Cowboy Bebop', 'Episode 1');
    mkdirSync(epDir, { recursive: true });
    writeFileSync(join(epDir, 'Cowboy Bebop Episode 1.mp4'), 'bebop-data');
    writeFileSync(
        join(epDir, 'pullwave.json'),
        JSON.stringify({
            version: 1,
            title: 'Cowboy Bebop',
            query: 'bebop',
            searchIndex: 1,
            audio: 'sub',
            number: '1',
            positionSeconds: 0,
            durationSeconds: 0,
            watched: false
        })
    );

    await page.getByTestId(`storage-volume-${oldMarker.volumeId}`).getByRole('button', { name: 'SCAN ANIME' }).click();
    await expect(page.getByTestId('storage-notice')).toContainText('1 added');

    await page.getByTestId(`storage-migrate-${oldMarker.volumeId}`).click();
    await expect(page.getByTestId('storage-notice')).toHaveText(`Migrated disk "Second Disk" to "${relocatedDisk}" (2 files).`);

    expect(existsSync(join(relocatedDisk, 'Cowboy Bebop', 'Episode 1', 'Cowboy Bebop Episode 1.mp4'))).toBe(true);
    expect(existsSync(join(epDir, 'Cowboy Bebop Episode 1.mp4'))).toBe(false);
    expect(existsSync(join(secondDisk, STORAGE_MARKER_FILES.anime))).toBe(false);
    const newMarker = JSON.parse(readFileSync(join(relocatedDisk, STORAGE_MARKER_FILES.anime), 'utf-8')) as { volumeId: string };
    expect(newMarker.volumeId).toBe(oldMarker.volumeId);
});
