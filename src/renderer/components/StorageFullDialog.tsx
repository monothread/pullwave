import { useTranslator } from '../i18n/useTranslator';
import { useAnimeStore } from '../store/animeStore';
import { useAppStore } from '../store/appStore';
import { useMangaStore } from '../store/mangaStore';
import { useStorageStore } from '../store/storageStore';
import { ConfirmDialog } from './ConfirmDialog';
import { formatBytes } from './jobStatus';

export function StorageFullDialog() {
    const t = useTranslator();
    const storageFull = useStorageStore((state) => {
        return state.storageFull;
    });
    const dismissStorageFull = useStorageStore((state) => {
        return state.dismissStorageFull;
    });
    const setTab = useAppStore((state) => {
        return state.setTab;
    });
    const openAnimeStorage = useAnimeStore((state) => {
        return state.openStorage;
    });
    const openMangaStorage = useMangaStore((state) => {
        return state.openStorage;
    });

    if (storageFull === null) {
        return null;
    }

    const message =
        storageFull.freeBytes !== null && storageFull.requiredBytes !== null
            ? t(storageFull.section === 'anime' ? 'storage.full.messageAnime' : 'storage.full.messageManga', {
                  label: storageFull.volumeLabel,
                  free: formatBytes(storageFull.freeBytes),
                  min: formatBytes(storageFull.requiredBytes)
              })
            : t('storage.full.messageUnknown', { label: storageFull.volumeLabel });

    return (
        <ConfirmDialog
            title={t('storage.full.title')}
            message={message}
            confirmLabel={t('settings.storage.manage')}
            cancelLabel={t('storage.full.close')}
            onConfirm={() => {
                const { section } = storageFull;
                dismissStorageFull();
                if (section === 'anime') {
                    if (!useAnimeStore.getState().status.supported) {
                        return;
                    }
                    setTab('anime');
                    openAnimeStorage();
                } else {
                    if (!useMangaStore.getState().status.supported) {
                        return;
                    }
                    setTab('manga');
                    openMangaStorage();
                }
            }}
            onCancel={() => {
                dismissStorageFull();
            }}
        />
    );
}
