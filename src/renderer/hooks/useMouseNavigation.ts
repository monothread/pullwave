import { useEffect } from 'react';
import type { MangaListKind } from '@shared/manga';
import { useAnimeStore, type AnimeBrowseView, type AnimeSelection, type AnimeView } from '../store/animeStore';
import { useAppStore, type DownloadsView, type Tab, type ToolsMode } from '../store/appStore';
import { useMangaStore, type MangaBrowseView, type MangaReaderState, type MangaSelection, type MangaView } from '../store/mangaStore';
import { isModalPreview, useCutStore } from '../store/cutStore';
import { useExplorerStore } from '../store/explorerStore';
import { activeGroup } from '../components/mangaText';
import { isBatchingNavigation, onNavigationBatchEnd } from '../navigation/navigationBatch';
import { MAX_NAVIGATION_ENTRIES, NavigationHistory } from './navigationHistory';
import { isScrollRestoring, restoreScroll } from './scrollRestoration';

export const MOUSE_BACK_BUTTON = 3;
export const MOUSE_FORWARD_BUTTON = 4;

export interface MangaPage {
    view: MangaView;
    previousView: MangaBrowseView;
    sourceId: string | null;
    mode: MangaListKind;
    settingsOpen: boolean;
    selection: MangaSelection | null;
    selectionFrom: 'browse' | 'search' | 'library';
    librarySeries: string | null;
    libraryGroup: number | null;
    reader: MangaReaderState | null;
}

export interface NavigationSnapshot {
    tab: Tab;
    downloadsView: DownloadsView;
    toolsMode: ToolsMode;
    view: AnimeView;
    returnView: AnimeBrowseView;
    selection: AnimeSelection | null;
    libraryFocus: number | null;
    librarySeries: string | null;
    librarySeason: number | null;
    manga: MangaPage;
}

export function snapshotKey(snapshot: NavigationSnapshot): string {
    const selection = snapshot.selection === null ? '' : String(snapshot.selection.result.index);
    const { manga } = snapshot;
    const mangaKey = [manga.view, manga.previousView, manga.sourceId ?? '', manga.mode, manga.settingsOpen, manga.selection?.manga.remoteId ?? '', manga.selectionFrom, manga.librarySeries ?? '', manga.libraryGroup ?? ''].join(':');
    return [snapshot.tab, snapshot.downloadsView, snapshot.toolsMode, snapshot.view, snapshot.returnView, selection, snapshot.libraryFocus ?? '', snapshot.librarySeries ?? '', snapshot.librarySeason ?? '', mangaKey].join('|');
}

function isReaderShown(): boolean {
    return useAppStore.getState().tab === 'manga' && useMangaStore.getState().reader.status !== 'closed';
}

function readMangaPage(): MangaPage {
    const { view, previousView, browse, sourceSettings, selection, selectionFrom, librarySeries, libraryGroup, reader } = useMangaStore.getState();
    return { view, previousView, sourceId: browse.sourceId, mode: browse.mode, settingsOpen: sourceSettings.open, selection, selectionFrom, librarySeries, libraryGroup, reader: isReaderShown() ? reader : null };
}

function readSnapshot(): NavigationSnapshot {
    const { view, returnView, selection, libraryFocus, librarySeries, librarySeason } = useAnimeStore.getState();
    const { tab, downloadsView, toolsMode } = useAppStore.getState();
    return { tab, downloadsView, toolsMode, view, returnView, selection, libraryFocus, librarySeries, librarySeason, manga: readMangaPage() };
}

function showMangaPage(page: MangaPage): void {
    const manga = useMangaStore.getState();
    if (manga.browse.sourceId !== page.sourceId) {
        if (page.sourceId === null) {
            manga.closeSource();
        } else {
            manga.openSource(page.sourceId, page.mode);
        }
    } else if (page.sourceId !== null && manga.browse.mode !== page.mode) {
        manga.setMode(page.mode);
    }
    const groupChanged = activeGroup(manga.library, manga.groups, manga.libraryGroup) !== activeGroup(manga.library, manga.groups, page.libraryGroup);
    useMangaStore.setState({
        view: page.view,
        previousView: page.previousView,
        selection: page.selection,
        selectionFrom: page.selectionFrom,
        librarySeries: page.librarySeries,
        libraryGroup: page.libraryGroup,
        ...(groupChanged ? { libraryGenres: [], libraryGenreMode: 'or' as const } : {})
    });
    if (page.settingsOpen && !manga.sourceSettings.open) {
        void manga.openSourceSettings();
    } else if (!page.settingsOpen && manga.sourceSettings.open) {
        manga.closeSourceSettings();
    }
    if (page.view === 'library') {
        void manga.refreshLibrary();
    }
}

function showReader(page: MangaReaderState | null): void {
    const { reader, openReader, closeReader } = useMangaStore.getState();
    const isOpen = reader.status !== 'closed';
    if (page === null) {
        if (isOpen) {
            closeReader();
        }
        return;
    }
    if (isOpen && reader.chapters === page.chapters && reader.index === page.index) {
        const kept: MangaReaderState = { ...reader, resume: true };
        delete kept.entry;
        useMangaStore.setState({ reader: kept });
        return;
    }
    void openReader(page.mangaTitle, page.chapters, page.index, true, undefined, page.manga ?? undefined);
}

function showSnapshot(snapshot: NavigationSnapshot): void {
    useAppStore.getState().setTab(snapshot.tab);
    useAppStore.getState().setDownloadsView(snapshot.downloadsView);
    useAppStore.getState().setToolsMode(snapshot.toolsMode);
    useAnimeStore.setState({
        view: snapshot.view,
        returnView: snapshot.returnView,
        selection: snapshot.selection,
        libraryFocus: snapshot.libraryFocus,
        librarySeries: snapshot.librarySeries,
        librarySeason: snapshot.librarySeason
    });
    if (snapshot.view === 'library') {
        void useAnimeStore.getState().refreshLibrary();
    }
    showMangaPage(snapshot.manga);
    if (snapshot.tab === 'manga') {
        showReader(snapshot.manga.reader);
    }
}

function closePlayers(): boolean {
    if (isReaderShown()) {
        useMangaStore.getState().closeReader();
        return true;
    }
    const { playing, streaming, closePlayer, closeStream } = useAnimeStore.getState();
    if (playing !== null) {
        closePlayer();
        return true;
    }
    if (streaming !== null) {
        closeStream();
        return true;
    }
    const { preview, closePreview } = useCutStore.getState();
    if (isModalPreview(preview)) {
        closePreview();
        return true;
    }
    const { playing: explorerPlaying, closePlayer: closeExplorerPlayer } = useExplorerStore.getState();
    if (explorerPlaying !== null) {
        closeExplorerPlayer();
        return true;
    }
    return false;
}

function isPlayerOpen(): boolean {
    const { playing, streaming } = useAnimeStore.getState();
    return (
        playing !== null ||
        streaming !== null ||
        isModalPreview(useCutStore.getState().preview) ||
        useExplorerStore.getState().playing !== null
    );
}

function isExplorerVisible(): boolean {
    const { tab, downloadsView } = useAppStore.getState();
    return tab === 'downloads' && downloadsView === 'explorer';
}

function navigateExplorer(direction: 'back' | 'forward'): boolean {
    if (!isExplorerVisible()) {
        return false;
    }
    const explorer = useExplorerStore.getState();
    if (direction === 'back') {
        if (explorer.historyIndex > 0) {
            void explorer.goBack();
            return true;
        }
        return false;
    }
    if (explorer.historyIndex >= 0 && explorer.historyIndex < explorer.history.length - 1) {
        void explorer.goForward();
        return true;
    }
    return false;
}

function scrollArea(): HTMLElement | null {
    return document.querySelector<HTMLElement>('.app__main');
}

function sameSnapshot(first: NavigationSnapshot, second: NavigationSnapshot): boolean {
    return (
        first.tab === second.tab &&
        first.downloadsView === second.downloadsView &&
        first.toolsMode === second.toolsMode &&
        first.view === second.view &&
        first.returnView === second.returnView &&
        first.selection === second.selection &&
        first.libraryFocus === second.libraryFocus &&
        first.librarySeries === second.librarySeries &&
        first.librarySeason === second.librarySeason &&
        first.manga.view === second.manga.view &&
        first.manga.previousView === second.manga.previousView &&
        first.manga.sourceId === second.manga.sourceId &&
        first.manga.mode === second.manga.mode &&
        first.manga.settingsOpen === second.manga.settingsOpen &&
        first.manga.selection === second.manga.selection &&
        first.manga.selectionFrom === second.manga.selectionFrom &&
        first.manga.librarySeries === second.manga.librarySeries &&
        first.manga.libraryGroup === second.manga.libraryGroup &&
        first.manga.reader === second.manga.reader
    );
}

export function useMouseNavigation(): void {
    useEffect(() => {
        const history = new NavigationHistory<NavigationSnapshot>(MAX_NAVIGATION_ENTRIES, snapshotKey);
        let showing = false;
        let returnedToReader = false;
        let cachedArea: HTMLElement | null = null;
        let lastSnapshot: NavigationSnapshot | null = null;
        const getScrollArea = (): HTMLElement | null => {
            if (cachedArea === null || !cachedArea.isConnected) {
                cachedArea = scrollArea();
            }
            return cachedArea;
        };
        const rememberScroll = (area: HTMLElement | null): void => {
            if (area !== null && !isScrollRestoring()) {
                history.rememberScroll(area.scrollTop);
            }
        };
        let batched = false;
        const record = (): void => {
            if (showing) {
                return;
            }
            returnedToReader &&= isReaderShown();
            const snapshot = readSnapshot();
            if (isBatchingNavigation()) {
                if (!batched) {
                    batched = true;
                    rememberScroll(getScrollArea());
                }
                return;
            }
            if (lastSnapshot !== null && sameSnapshot(lastSnapshot, snapshot)) {
                return;
            }
            lastSnapshot = snapshot;
            rememberScroll(getScrollArea());
            history.record(snapshot);
        };
        const recordBatch = (): void => {
            if (batched) {
                batched = false;
                const snapshot = readSnapshot();
                const leftReader = snapshot.tab === 'manga' && snapshot.manga.reader === null && history.current()?.manga.reader != null;
                lastSnapshot = snapshot;
                history.record(snapshot, leftReader);
            }
        };
        const go = (move: () => NavigationSnapshot | null): void => {
            const area = getScrollArea();
            rememberScroll(area);
            const snapshot = move();
            if (snapshot === null) {
                return;
            }
            lastSnapshot = snapshot;
            showing = true;
            try {
                showSnapshot(snapshot);
            } finally {
                showing = false;
            }
            returnedToReader = isReaderShown();
            if (area !== null) {
                restoreScroll(area, history.currentScroll());
            }
        };
        const onMouseUp = (event: MouseEvent): void => {
            if (event.button === MOUSE_BACK_BUTTON) {
                event.preventDefault();
                if (!closePlayers() && !navigateExplorer('back')) {
                    go(() => {
                        return history.back();
                    });
                }
            } else if (event.button === MOUSE_FORWARD_BUTTON) {
                event.preventDefault();
                const isReaderOnTop = isReaderShown() && !returnedToReader;
                if (!isReaderOnTop && !isPlayerOpen() && !navigateExplorer('forward')) {
                    go(() => {
                        return history.forward();
                    });
                }
            }
        };
        record();
        const unsubscribeApp = useAppStore.subscribe(record);
        const unsubscribeAnime = useAnimeStore.subscribe(record);
        const unsubscribeManga = useMangaStore.subscribe(record);
        const unsubscribeBatch = onNavigationBatchEnd(recordBatch);
        window.addEventListener('mouseup', onMouseUp);
        return () => {
            unsubscribeBatch();
            unsubscribeApp();
            unsubscribeAnime();
            unsubscribeManga();
            window.removeEventListener('mouseup', onMouseUp);
        };
    }, []);
}
