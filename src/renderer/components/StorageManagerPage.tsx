import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import type { MessageKey } from '@shared/i18n';
import {
    MAX_VOLUME_LABEL_LENGTH,
    type StorageAddFailure,
    type StorageImportResult,
    type StorageItemSummary,
    type StorageMigrateFailure,
    type StorageMoveFailure,
    type StorageReconnectFailure,
    type StorageRemoveResponse,
    type StorageSection,
    type StorageVolumeInfo
} from '@shared/storage';
import { useTranslator } from '../i18n/useTranslator';
import { useAppStore } from '../store/appStore';
import { useStorageStore } from '../store/storageStore';
import { ConfirmButton } from './ConfirmButton';
import { IncrementalItems } from './IncrementalItems';
import { LoadingMark } from './LoadingMark';
import { formatBytes } from './jobStatus';

interface StorageManagerPageProps {
    scope: StorageSection;
    onBack: () => void;
}

interface NoticeState {
    kind: 'ok' | 'error';
    text: string;
}

const ADD_ERRORS: Record<Exclude<StorageAddFailure, 'cancelled'>, MessageKey> = {
    invalid: 'storage.error.invalid',
    duplicate: 'storage.error.duplicate',
    overlap: 'storage.error.overlap',
    'not-writable': 'storage.error.notWritable',
    failed: 'storage.error.failed'
};

const RECONNECT_ERRORS: Record<Exclude<StorageReconnectFailure, 'cancelled'>, MessageKey> = {
    'not-found': 'storage.error.notFound',
    invalid: 'storage.error.invalid',
    'not-writable': 'storage.error.notWritable',
    'no-marker': 'storage.error.noMarker',
    mismatch: 'storage.error.mismatch',
    overlap: 'storage.error.overlap',
    failed: 'storage.error.failed'
};

const MOVE_ERRORS: Record<StorageMoveFailure, MessageKey> = {
    'not-found': 'storage.error.notFound',
    'same-volume': 'storage.error.sameVolume',
    'target-offline': 'storage.error.targetOffline',
    'source-offline': 'storage.error.sourceOffline',
    busy: 'storage.error.busy',
    'no-space': 'storage.error.noSpace',
    conflict: 'storage.error.conflict',
    failed: 'storage.error.failed'
};

const MIGRATE_ERRORS: Record<Exclude<StorageMigrateFailure, 'cancelled'>, MessageKey> = {
    'not-found': 'storage.error.notFound',
    offline: 'storage.error.targetOffline',
    busy: 'storage.error.busy',
    same: 'storage.error.sameFolder',
    inside: 'storage.error.insideFolder',
    overlap: 'storage.error.overlap',
    conflict: 'storage.error.conflict',
    'not-writable': 'storage.error.notWritable',
    'no-space': 'storage.error.noSpace',
    failed: 'storage.error.failed'
};

function clampPercent(value: number): number {
    return Math.min(100, Math.max(0, value));
}

function offlineReasonKey(reason: StorageVolumeInfo['offlineReason']): MessageKey {
    if (reason === 'marker-missing') {
        return 'storage.offline.markerMissing';
    }
    if (reason === 'marker-mismatch') {
        return 'storage.offline.markerMismatch';
    }
    return 'storage.offline.missing';
}

function itemStatusKey(status: StorageItemSummary['status']): MessageKey {
    if (status === 'offline') {
        return 'storage.badge.offline';
    }
    if (status === 'missing') {
        return 'storage.badge.missing';
    }
    return 'storage.badge.ok';
}

function removeErrorKey(result: Extract<StorageRemoveResponse, { ok: false }>): MessageKey {
    if (result.reason === 'busy') {
        return 'storage.error.busy';
    }
    if (result.reason === 'not-found') {
        return 'storage.error.notFound';
    }
    return 'storage.error.removeFailed';
}

function importErrorKey(result: Extract<StorageImportResult, { ok: false }>): MessageKey {
    if (result.reason === 'busy') {
        return 'storage.error.busy';
    }
    if (result.reason === 'offline') {
        return 'storage.error.targetOffline';
    }
    if (result.reason === 'not-found') {
        return 'storage.error.notFound';
    }
    return 'storage.error.failed';
}

function VolumeBar({ volume, scope }: { volume: StorageVolumeInfo; scope: StorageSection }) {
    const t = useTranslator();
    if (!volume.online || volume.totalBytes <= 0) {
        return null;
    }
    const sectionPct = clampPercent((volume.sectionBytes / volume.totalBytes) * 100);
    const othersPct = clampPercent((volume.othersBytes / volume.totalBytes) * 100);
    const segClass = scope === 'anime' ? 'storage__seg--anime' : 'storage__seg--manga';
    const dotClass = scope === 'anime' ? 'storage__dot--anime' : 'storage__dot--manga';
    const legendKey: MessageKey = scope === 'anime' ? 'storage.legend.anime' : 'storage.legend.manga';
    return (
        <div className="storage__meter">
            <div className="storage__bar" role="img" aria-label={t('storage.bar.aria', { label: volume.label })}>
                {sectionPct > 0 && <span className={`storage__seg ${segClass}`} style={{ width: `${sectionPct}%` }} />}
                {othersPct > 0 && <span className="storage__seg storage__seg--others" style={{ width: `${othersPct}%` }} />}
            </div>
            <div className="storage__legend">
                <span>
                    <i className={`storage__dot ${dotClass}`} aria-hidden="true" />
                    {t(legendKey)}: {formatBytes(volume.sectionBytes)}
                </span>
                <span>
                    <i className="storage__dot storage__dot--others" aria-hidden="true" />
                    {t('storage.legend.others')}: {formatBytes(volume.othersBytes)}
                </span>
                <span>
                    <i className="storage__dot storage__dot--free" aria-hidden="true" />
                    {t('storage.legend.free')}: {formatBytes(volume.freeBytes)} / {formatBytes(volume.totalBytes)}
                </span>
            </div>
        </div>
    );
}

interface ItemRowProps {
    item: StorageItemSummary;
    targetVolumes: readonly StorageVolumeInfo[];
    busy: boolean;
    onMove: (item: StorageItemSummary, targetVolumeId: string) => Promise<void>;
    onPurge: (item: StorageItemSummary) => Promise<void>;
}

const StorageItemRow = memo(function StorageItemRow({ item, targetVolumes, busy, onMove, onPurge }: ItemRowProps) {
    const t = useTranslator();
    const candidates = useMemo(() => {
        return targetVolumes.filter((volume) => {
            return volume.online && (item.isMixedVolumes || volume.id !== item.volumeId);
        });
    }, [targetVolumes, item.isMixedVolumes, item.volumeId]);
    const [targetId, setTargetId] = useState(candidates[0]?.id ?? '');
    const selectedTarget = candidates.some((candidate) => {
        return candidate.id === targetId;
    })
        ? targetId
        : (candidates[0]?.id ?? '');
    const canMove = !busy && !item.hasOfflineFiles && candidates.length > 0 && selectedTarget.length > 0;
    const metaKey: MessageKey = item.fileCount === 1 ? 'storage.item.metaOne' : 'storage.item.meta';
    return (
        <li className="storage__item" data-testid={`storage-item-${item.section}-${item.id}`}>
            <div className="storage__item-main">
                <div className="storage__item-title">
                    <strong>{item.title}</strong>
                    <span className={`badge${item.status === 'ok' ? '' : ' storage__badge--warn'}`}>{t(itemStatusKey(item.status))}</span>
                    {item.isMixedVolumes && <span className="badge storage__badge--warn">{t('storage.badge.mixed')}</span>}
                </div>
                <span className="field__hint">
                    {t(metaKey, {
                        count: item.fileCount,
                        size: formatBytes(item.sizeBytes),
                        volume: item.volumeLabel ?? t('storage.item.unknownVolume')
                    })}
                </span>
            </div>
            <div className="storage__item-actions">
                {candidates.length > 0 && (
                    <>
                        <select
                            className="input storage__select"
                            aria-label={t('storage.move.targetAria', { title: item.title })}
                            value={selectedTarget}
                            disabled={busy || item.hasOfflineFiles}
                            onChange={(event) => {
                                setTargetId(event.target.value);
                            }}
                        >
                            {candidates.map((candidate) => {
                                return (
                                    <option key={candidate.id} value={candidate.id}>
                                        {candidate.label} ({formatBytes(candidate.freeBytes)})
                                    </option>
                                );
                            })}
                        </select>
                        <button
                            type="button"
                            className="btn btn--small btn--primary"
                            data-testid={`storage-move-${item.section}-${item.id}`}
                            disabled={!canMove}
                            onClick={() => {
                                void onMove(item, selectedTarget);
                            }}
                        >
                            {t('storage.move.action')}
                        </button>
                    </>
                )}
                <ConfirmButton
                    className="btn btn--small"
                    disabled={busy}
                    ariaLabel={t('storage.purge.aria', { title: item.title })}
                    dialog={{
                        title: t('storage.purge.title'),
                        message: item.hasOfflineFiles
                            ? t('storage.purge.offlineMessage', { title: item.title })
                            : t('storage.purge.message', { title: item.title }),
                        confirmLabel: t('storage.purge.confirm'),
                        cancelLabel: t('storage.rename.cancel')
                    }}
                    onConfirm={() => {
                        void onPurge(item);
                    }}
                >
                    {t('storage.purge.action')}
                </ConfirmButton>
            </div>
        </li>
    );
});

export function StorageManagerPage(props: StorageManagerPageProps) {
    return <StorageManagerPageContent key={props.scope} {...props} />;
}

function StorageManagerPageContent({ scope, onBack }: StorageManagerPageProps) {
    const t = useTranslator();
    const sectionState = useStorageStore((state) => {
        return state.bySection[scope];
    });
    const moveProgress = useStorageStore((state) => {
        return state.moveProgress;
    });
    const migrateProgress = useStorageStore((state) => {
        return state.migrateProgress[scope];
    });
    const refreshSettings = useAppStore((state) => {
        return state.refreshSettings;
    });
    const refresh = useStorageStore((state) => {
        return state.refresh;
    });
    const attachListeners = useStorageStore((state) => {
        return state.attachListeners;
    });
    const selectVolume = useStorageStore((state) => {
        return state.selectVolume;
    });
    const addVolume = useStorageStore((state) => {
        return state.addVolume;
    });
    const renameVolume = useStorageStore((state) => {
        return state.renameVolume;
    });
    const setDefaultVolume = useStorageStore((state) => {
        return state.setDefaultVolume;
    });
    const reconnectVolume = useStorageStore((state) => {
        return state.reconnectVolume;
    });
    const migrateVolume = useStorageStore((state) => {
        return state.migrateVolume;
    });
    const removeVolume = useStorageStore((state) => {
        return state.removeVolume;
    });
    const openVolumeFolder = useStorageStore((state) => {
        return state.openVolumeFolder;
    });
    const importFromVolume = useStorageStore((state) => {
        return state.importFromVolume;
    });
    const moveItem = useStorageStore((state) => {
        return state.moveItem;
    });
    const purgeItem = useStorageStore((state) => {
        return state.purgeItem;
    });

    const { volumes, items, loading, loaded, error, selectedVolumeId } = sectionState;
    const showInitialLoading = !loaded && !error;
    const showInitialError = error && !loaded && !loading;
    const [newLabel, setNewLabel] = useState('');
    const [renamingId, setRenamingId] = useState<string | null>(null);
    const [renameDraft, setRenameDraft] = useState('');
    const [notice, setNotice] = useState<NoticeState | null>(null);
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        attachListeners();
        void refresh(scope);
    }, [attachListeners, refresh, scope]);

    const activeVolume = useMemo(() => {
        if (selectedVolumeId === null) {
            return volumes[0] ?? null;
        }
        return (
            volumes.find((volume) => {
                return volume.id === selectedVolumeId;
            }) ??
            volumes[0] ??
            null
        );
    }, [volumes, selectedVolumeId]);

    const filteredItems = useMemo(() => {
        return items.filter((item) => {
            if (item.section !== scope) {
                return false;
            }
            if (activeVolume !== null && !item.volumeIds.includes(activeVolume.id)) {
                return false;
            }
            return true;
        });
    }, [items, scope, activeVolume]);

    const volumeLabelById = useMemo(() => {
        const map = new Map<string, string>();
        volumes.forEach((volume) => {
            map.set(volume.id, volume.label);
        });
        return map;
    }, [volumes]);

    const activeProgress = moveProgress !== null && moveProgress.section === scope ? moveProgress : null;
    const activeMigrate = migrateProgress;
    const isWorking = busy || activeProgress !== null || activeMigrate !== null;
    const progressPercent = activeProgress !== null && activeProgress.total > 0 ? clampPercent((activeProgress.done / activeProgress.total) * 100) : 0;
    const migratePercent = activeMigrate !== null && activeMigrate.total > 0 ? clampPercent((activeMigrate.done / activeMigrate.total) * 100) : 0;

    async function handleAddVolume(): Promise<void> {
        setBusy(true);
        setNotice(null);
        try {
            const result = await addVolume(scope, newLabel.trim().length > 0 ? newLabel.trim() : undefined);
            if (!result.ok) {
                if (result.reason !== 'cancelled') {
                    setNotice({ kind: 'error', text: t(ADD_ERRORS[result.reason]) });
                }
                return;
            }
            setNewLabel('');
            setNotice({
                kind: 'ok',
                text: result.reconnected
                    ? t('storage.notice.reconnected', { label: result.volume.label })
                    : t('storage.notice.added', { label: result.volume.label })
            });
        } finally {
            setBusy(false);
        }
    }

    async function handleRenameSubmit(volumeId: string): Promise<void> {
        setBusy(true);
        setNotice(null);
        try {
            const result = await renameVolume(scope, volumeId, renameDraft);
            if (!result.ok) {
                const key: MessageKey =
                    result.reason === 'failed'
                        ? 'storage.error.failed'
                        : result.reason === 'not-found'
                          ? 'storage.error.notFound'
                          : 'storage.error.renameInvalid';
                setNotice({ kind: 'error', text: t(key) });
                return;
            }
            setRenamingId(null);
            setRenameDraft('');
            setNotice({ kind: 'ok', text: t('storage.notice.renamed', { label: result.volume.label }) });
        } finally {
            setBusy(false);
        }
    }

    async function handleSetDefault(volume: StorageVolumeInfo): Promise<void> {
        setBusy(true);
        setNotice(null);
        try {
            const result = await setDefaultVolume(scope, volume.id);
            if (!result.ok) {
                setNotice({ kind: 'error', text: t(result.reason === 'offline' ? 'storage.error.targetOffline' : 'storage.error.notFound') });
                return;
            }
            setNotice({ kind: 'ok', text: t('storage.notice.defaultSet', { label: volume.label }) });
        } finally {
            setBusy(false);
        }
    }

    async function handleCheckVolume(volume: StorageVolumeInfo): Promise<void> {
        setBusy(true);
        setNotice(null);
        try {
            await refresh(scope);
            const currentSection = useStorageStore.getState().bySection[scope];
            if (currentSection.error) {
                setNotice({ kind: 'error', text: t('storage.error.failed') });
                return;
            }
            const updated = currentSection.volumes.find((entry) => {
                return entry.id === volume.id;
            });
            if (updated?.online === true) {
                setNotice({ kind: 'ok', text: t('storage.notice.backOnline', { label: updated.label }) });
                return;
            }
            const reason = t(offlineReasonKey(updated?.offlineReason ?? volume.offlineReason));
            setNotice({ kind: 'error', text: t('storage.notice.stillOffline', { label: volume.label, reason }) });
        } finally {
            setBusy(false);
        }
    }

    async function handleMigrateVolume(volume: StorageVolumeInfo): Promise<void> {
        setBusy(true);
        setNotice(null);
        try {
            const result = await migrateVolume(scope, volume.id);
            if (!result.ok) {
                if (result.reason !== 'cancelled') {
                    setNotice({ kind: 'error', text: t(MIGRATE_ERRORS[result.reason]) });
                }
                return;
            }
            if (volume.isPrimary) {
                await refreshSettings();
            }
            setNotice({
                kind: 'ok',
                text: t('storage.notice.migrated', {
                    label: result.volume.label,
                    destination: result.destination,
                    files: result.files
                })
            });
        } finally {
            setBusy(false);
        }
    }

    async function handleReconnect(volume: StorageVolumeInfo): Promise<void> {
        setBusy(true);
        setNotice(null);
        try {
            const result = await reconnectVolume(scope, volume.id);
            if (!result.ok) {
                if (result.reason !== 'cancelled') {
                    setNotice({ kind: 'error', text: t(RECONNECT_ERRORS[result.reason]) });
                }
                return;
            }
            setNotice({
                kind: 'ok',
                text: t(scope === 'anime' ? 'storage.notice.reconnectedAnime' : 'storage.notice.reconnectedManga', {
                    label: result.volume.label,
                    count: result.relinkedCount
                })
            });
        } finally {
            setBusy(false);
        }
    }

    async function handleRemoveVolume(volume: StorageVolumeInfo): Promise<void> {
        setBusy(true);
        setNotice(null);
        try {
            const result = await removeVolume(scope, volume.id, volume.itemCount > 0);
            if (!result.ok) {
                if (result.reason === 'not-empty') {
                    void refresh(scope);
                }
                setNotice({ kind: 'error', text: t(removeErrorKey(result)) });
                return;
            }
            setNotice({
                kind: 'ok',
                text: t(scope === 'anime' ? 'storage.notice.removedAnime' : 'storage.notice.removedManga', {
                    label: volume.label,
                    count: result.removedCount
                })
            });
        } finally {
            setBusy(false);
        }
    }

    async function handleImport(volume: StorageVolumeInfo): Promise<void> {
        setBusy(true);
        setNotice(null);
        try {
            const result = await importFromVolume(scope, volume.id);
            if (!result.ok) {
                setNotice({ kind: 'error', text: t(importErrorKey(result)) });
                return;
            }
            setNotice({
                kind: 'ok',
                text: t('storage.notice.imported', {
                    added: result.added,
                    relinked: result.relinked,
                    skipped: result.skipped
                })
            });
        } finally {
            setBusy(false);
        }
    }

    const handleMoveItem = useCallback(async (item: StorageItemSummary, targetVolumeId: string): Promise<void> => {
        setBusy(true);
        setNotice(null);
        try {
            const result = await moveItem(scope, item.id, targetVolumeId);
            if (!result.ok) {
                const text =
                    result.reason === 'no-space' && result.requiredBytes !== undefined && result.freeBytes !== undefined
                        ? `${t(MOVE_ERRORS[result.reason])} (${formatBytes(result.freeBytes)} / ${formatBytes(result.requiredBytes)})`
                        : t(MOVE_ERRORS[result.reason]);
                setNotice({ kind: 'error', text });
                return;
            }
            setNotice({
                kind: 'ok',
                text: t(result.files === 1 ? 'storage.notice.movedOne' : 'storage.notice.moved', {
                    title: item.title,
                    label: volumeLabelById.get(result.toVolumeId) ?? result.toVolumeId,
                    files: result.files
                })
            });
        } finally {
            setBusy(false);
        }
    }, [moveItem, scope, t, volumeLabelById]);

    const handlePurgeItem = useCallback(async (item: StorageItemSummary): Promise<void> => {
        setBusy(true);
        setNotice(null);
        try {
            const result = await purgeItem(scope, item.id);
            if (!result.ok) {
                setNotice({ kind: 'error', text: t(result.reason === 'busy' ? 'storage.error.busy' : 'storage.error.notFound') });
                return;
            }
            setNotice({ kind: 'ok', text: t('storage.notice.purged', { title: item.title }) });
        } finally {
            setBusy(false);
        }
    }, [purgeItem, scope, t]);

    const titleKey: MessageKey = scope === 'anime' ? 'storage.title.anime' : 'storage.title.manga';
    const descriptionKey: MessageKey = scope === 'anime' ? 'storage.description.anime' : 'storage.description.manga';
    const scanKey: MessageKey = scope === 'anime' ? 'storage.action.importAnime' : 'storage.action.importManga';
    const countKey: MessageKey = scope === 'anime' ? 'storage.volume.animeCount' : 'storage.volume.mangaCount';
    const emptyItemsKey: MessageKey = scope === 'anime' ? 'storage.items.emptyAnime' : 'storage.items.emptyManga';
    const removeWithItemsKey: MessageKey = scope === 'anime' ? 'storage.remove.withAnimeMessage' : 'storage.remove.withMangaMessage';

    return (
        <section className="storage" aria-label={t(titleKey)} data-testid="storage-manager-page">
            <div className="queue__toolbar storage__toolbar">
                <button type="button" className="btn btn--small btn--ghost" onClick={onBack}>
                    {t('storage.back')}
                </button>
                <h2 className="storage__heading">{t(titleKey)}</h2>
                {loading && !showInitialLoading && <LoadingMark label={t('storage.loading')} />}
                <button
                    type="button"
                    className="btn btn--small"
                    data-testid="storage-refresh"
                    disabled={loading || isWorking}
                    onClick={() => {
                        setNotice(null);
                        void refresh(scope);
                    }}
                >
                    {t('settings.disk.refresh')}
                </button>
            </div>

            <p className="field__hint">{t(descriptionKey)}</p>

            <fieldset className="panel">
                <legend>{t('storage.add.legend')}</legend>
                <div className="field-row">
                    <input
                        type="text"
                        className="input storage__input"
                        aria-label={t('storage.add.labelPlaceholder')}
                        placeholder={t('storage.add.labelPlaceholder')}
                        maxLength={MAX_VOLUME_LABEL_LENGTH}
                        value={newLabel}
                        disabled={isWorking}
                        onChange={(event) => {
                            setNewLabel(event.target.value);
                        }}
                    />
                    <button
                        type="button"
                        className="btn btn--small btn--primary"
                        data-testid="storage-add-volume"
                        disabled={isWorking}
                        onClick={() => {
                            void handleAddVolume();
                        }}
                    >
                        {t('storage.add.button')}
                    </button>
                </div>
                <span className="field__hint">{t('storage.add.hint')}</span>
            </fieldset>

            {notice !== null && (
                <p
                    className={`storage__notice${notice.kind === 'error' ? ' storage__notice--error' : ''}`}
                    role="status"
                    data-testid="storage-notice"
                >
                    {notice.text}
                </p>
            )}

            {activeProgress !== null && (
                <div className="panel storage__progress" data-testid="storage-move-progress">
                    <strong>
                        {t('storage.move.running', {
                            title: activeProgress.itemTitle,
                            done: activeProgress.done,
                            total: activeProgress.total
                        })}
                    </strong>
                    <div
                        className="progress"
                        role="progressbar"
                        aria-valuemin={0}
                        aria-valuemax={Math.max(1, activeProgress.total)}
                        aria-valuenow={activeProgress.done}
                    >
                        <div className="progress__bar" style={{ width: `${progressPercent}%` }} />
                    </div>
                </div>
            )}

            {activeMigrate !== null && (
                <div className="panel storage__progress" data-testid="storage-migrate-progress">
                    <strong>
                        {t('storage.migrate.running', {
                            label: volumeLabelById.get(activeMigrate.volumeId) ?? activeMigrate.volumeId,
                            done: activeMigrate.done,
                            total: activeMigrate.total
                        })}
                    </strong>
                    <div
                        className="progress"
                        role="progressbar"
                        aria-valuemin={0}
                        aria-valuemax={Math.max(1, activeMigrate.total)}
                        aria-valuenow={activeMigrate.done}
                    >
                        <div className="progress__bar" style={{ width: `${migratePercent}%` }} />
                    </div>
                </div>
            )}

            {error && !loading && (
                <p className="storage__notice storage__notice--error" role="alert" data-testid="storage-load-error">
                    {t('storage.error.failed')}
                </p>
            )}

            {showInitialLoading ? (
                <LoadingMark label={t('storage.loading')} centered />
            ) : showInitialError ? null : (
                <>
                    <div className="storage__volumes">
                {volumes.map((volume) => {
                    const selected = activeVolume?.id === volume.id;
                    const isRenaming = renamingId === volume.id;
                    return (
                        <article
                            key={volume.id}
                            className={`panel storage__volume${selected ? ' storage__volume--selected' : ''}${volume.online ? '' : ' storage__volume--offline'}`}
                            data-testid={`storage-volume-${volume.id}`}
                            onClick={(event) => {
                                if (isRenaming) {
                                    return;
                                }
                                if (event.target instanceof Element && event.target.closest('button, input, select, a, textarea, [role="dialog"]') !== null) {
                                    return;
                                }
                                const selection = window.getSelection();
                                if (selection !== null && selection.toString().length > 0) {
                                    return;
                                }
                                selectVolume(scope, volume.id);
                            }}
                        >
                            <div className="storage__volume-head">
                                <div className="storage__volume-title">
                                    {isRenaming ? (
                                        <div className="field-row">
                                            <input
                                                type="text"
                                                className="input storage__input"
                                                aria-label={t('storage.action.rename')}
                                                maxLength={MAX_VOLUME_LABEL_LENGTH}
                                                disabled={isWorking}
                                                value={renameDraft}
                                                onChange={(event) => {
                                                    setRenameDraft(event.target.value);
                                                }}
                                            />
                                            <button
                                                type="button"
                                                className="btn btn--small btn--primary"
                                                disabled={isWorking}
                                                onClick={() => {
                                                    void handleRenameSubmit(volume.id);
                                                }}
                                            >
                                                {t('storage.rename.save')}
                                            </button>
                                            <button
                                                type="button"
                                                className="btn btn--small"
                                                disabled={isWorking}
                                                onClick={() => {
                                                    setRenamingId(null);
                                                }}
                                            >
                                                {t('storage.rename.cancel')}
                                            </button>
                                        </div>
                                    ) : (
                                        <button
                                            type="button"
                                            className="storage__volume-select"
                                            aria-pressed={selected}
                                            onClick={() => {
                                                selectVolume(scope, volume.id);
                                            }}
                                        >
                                            <strong>{volume.label}</strong>
                                        </button>
                                    )}
                                    {volume.isPrimary && <span className="badge">{t('storage.badge.primary')}</span>}
                                    {volume.isDefault && <span className="badge badge--new">{t('storage.badge.default')}</span>}
                                    <span className={`badge${volume.online ? '' : ' storage__badge--warn'}`}>
                                        {t(volume.online ? 'storage.badge.online' : 'storage.badge.offline')}
                                    </span>
                                    <span className="badge">{t(countKey, { count: volume.itemCount })}</span>
                                    {volume.sameDiskAs.length > 0 && (
                                        <span className="badge storage__badge--warn" title={t('storage.sameDisk.hint')}>
                                            {t('storage.badge.sameDisk')}
                                        </span>
                                    )}
                                </div>
                                <span className="field__hint storage__path">{volume.rootPath}</span>
                            </div>

                            {volume.online ? (
                                <VolumeBar volume={volume} scope={scope} />
                            ) : (
                                <p className="field__warning">{t(offlineReasonKey(volume.offlineReason))}</p>
                            )}

                            <div className="storage__volume-actions">
                                {volume.online && !volume.isDefault && (
                                    <button
                                        type="button"
                                        className="btn btn--small btn--primary"
                                        disabled={isWorking}
                                        data-testid={`storage-default-${volume.id}`}
                                        onClick={() => {
                                            void handleSetDefault(volume);
                                        }}
                                    >
                                        {t('storage.action.setDefault')}
                                    </button>
                                )}
                                {volume.online && (
                                    <>
                                        <button
                                            type="button"
                                            className="btn btn--small"
                                            disabled={isWorking}
                                            onClick={() => {
                                                void handleImport(volume);
                                            }}
                                        >
                                            {t(scanKey)}
                                        </button>
                                        <button
                                            type="button"
                                            className="btn btn--small"
                                            disabled={isWorking}
                                            data-testid={`storage-migrate-${volume.id}`}
                                            onClick={() => {
                                                void handleMigrateVolume(volume);
                                            }}
                                        >
                                            {t('storage.action.migrate')}
                                        </button>
                                        <button
                                            type="button"
                                            className="btn btn--small"
                                            onClick={() => {
                                                void openVolumeFolder(scope, volume.id);
                                            }}
                                        >
                                            {t('storage.action.openFolder')}
                                        </button>
                                    </>
                                )}
                                {!volume.online && (
                                    <>
                                        <button
                                            type="button"
                                            className="btn btn--small btn--primary"
                                            disabled={loading || isWorking}
                                            data-testid={`storage-check-${volume.id}`}
                                            onClick={() => {
                                                void handleCheckVolume(volume);
                                            }}
                                        >
                                            {t('settings.disk.refresh')}
                                        </button>
                                        <button
                                            type="button"
                                            className="btn btn--small"
                                            disabled={isWorking}
                                            data-testid={`storage-reconnect-${volume.id}`}
                                            onClick={() => {
                                                void handleReconnect(volume);
                                            }}
                                        >
                                            {t('storage.action.reconnect')}
                                        </button>
                                    </>
                                )}
                                <button
                                    type="button"
                                    className="btn btn--small"
                                    disabled={isWorking}
                                    onClick={() => {
                                        setRenamingId(volume.id);
                                        setRenameDraft(volume.label);
                                    }}
                                >
                                    {t('storage.action.rename')}
                                </button>
                                {!volume.isPrimary && (
                                    <ConfirmButton
                                        className="btn btn--small"
                                        disabled={isWorking}
                                        ariaLabel={t('storage.remove.aria', { label: volume.label })}
                                        dialog={{
                                            title: t('storage.remove.title'),
                                            message:
                                                volume.itemCount > 0
                                                    ? t(removeWithItemsKey, {
                                                          label: volume.label,
                                                          count: volume.itemCount
                                                      })
                                                    : t('storage.remove.emptyMessage', { label: volume.label }),
                                            confirmLabel: volume.itemCount > 0 ? t('storage.remove.confirmPurge') : t('storage.remove.confirm'),
                                            cancelLabel: t('storage.rename.cancel')
                                        }}
                                        onConfirm={() => {
                                            void handleRemoveVolume(volume);
                                        }}
                                    >
                                        {t('storage.action.remove')}
                                    </ConfirmButton>
                                )}
                            </div>
                        </article>
                    );
                })}
            </div>

            <fieldset className="panel">
                <legend>
                    {activeVolume === null
                        ? t('storage.items.title')
                        : t('storage.items.volumeTitle', { label: activeVolume.label })}
                </legend>
                {filteredItems.length === 0 ? (
                    <p className="field__hint">{t(emptyItemsKey)}</p>
                ) : (
                    <ul className="storage__items">
                        <IncrementalItems
                            items={filteredItems}
                            listKey={`${scope}-${activeVolume?.id ?? 'all'}`}
                            end="li"
                            renderItem={(item) => {
                                return (
                                    <StorageItemRow
                                        key={`${item.section}-${item.id}`}
                                        item={item}
                                        targetVolumes={volumes}
                                        busy={isWorking}
                                        onMove={handleMoveItem}
                                        onPurge={handlePurgeItem}
                                    />
                                );
                            }}
                        />
                    </ul>
                )}
            </fieldset>
                </>
            )}
        </section>
    );
}
