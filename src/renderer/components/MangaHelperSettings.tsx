import { useState } from 'react';
import { useTranslator } from '../i18n/useTranslator';
import { useMangaStore } from '../store/mangaStore';
import { ConfirmButton } from './ConfirmButton';
import { toolErrorReport } from './mangaText';
import { ErrorNotice } from './ErrorNotice';
import { HelperUpdates } from './HelperUpdates';
import { TextField } from './fields';

interface MangaHelperSettingsProps {
    enabled: boolean;
    external: boolean;
    url: string;
    onEnabledChange: (enabled: boolean) => void;
    onUrlChange: (url: string) => void;
}

export function MangaHelperSettings({ enabled, external, url, onEnabledChange, onUrlChange }: MangaHelperSettingsProps) {
    const t = useTranslator();
    const helper = useMangaStore((state) => {
        return state.status.helper;
    });
    const installHelper = useMangaStore((state) => {
        return state.installHelper;
    });
    const removeHelper = useMangaStore((state) => {
        return state.removeHelper;
    });
    const updating = useMangaStore((state) => {
        return state.updating.helper;
    });
    const [working, setWorking] = useState(false);
    const installing = helper !== null && (helper.status === 'downloading' || helper.status === 'verifying' || helper.status === 'extracting');
    const ready = enabled && (updating || helper?.status === 'ready');

    async function handleInstall(): Promise<void> {
        setWorking(true);
        onEnabledChange(true);
        await installHelper();
        setWorking(false);
    }

    async function handleRemove(): Promise<void> {
        setWorking(true);
        onEnabledChange(false);
        await removeHelper();
        setWorking(false);
    }

    return (
        <fieldset className="panel" aria-label={t('settings.mangaHelper')}>
            <legend>{t('settings.mangaHelper')}</legend>
            <p className="field__warning" data-testid="manga-helper-docker">
                {t('settings.mangaHelper.docker')}
            </p>
            {external ? (
                <p className="field__hint">{t('settings.mangaHelper.external')}</p>
            ) : (
                <>
                    <p className="field__hint">{t(updating ? 'manga.updates.working' : ready ? 'settings.mangaHelper.installed' : 'settings.mangaHelper.notInstalled')}</p>
                    {enabled && helper?.status === 'error' && helper.error && (
                        <p className="field__warning" role="alert">
                            <ErrorNotice report={toolErrorReport(t, helper.error)} />
                        </p>
                    )}
                    {installing && (
                        <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(helper.percent)} aria-label={t('settings.mangaHelper')}>
                            <div className="progress__bar" style={{ width: `${helper.percent}%` }} />
                        </div>
                    )}
                    <div className="job__actions">
                        {!enabled || helper?.status === 'error' ? (
                            <button
                                type="button"
                                className="btn btn--small btn--primary"
                                disabled={working || installing || updating}
                                onClick={() => {
                                    void handleInstall();
                                }}
                            >
                                {working || installing ? t('settings.mangaHelper.working') : t('settings.mangaHelper.install')}
                            </button>
                        ) : null}
                        {enabled && (
                            <ConfirmButton
                                className="btn btn--small btn--hot"
                                disabled={working || installing || updating}
                                dialog={{ title: t('confirm.helperRemove.title'), message: t('confirm.helperRemove.message'), confirmLabel: t('settings.mangaHelper.remove') }}
                                onConfirm={() => {
                                    void handleRemove();
                                }}
                            >
                                {t('settings.mangaHelper.remove')}
                            </ConfirmButton>
                        )}
                    </div>
                    {ready && <HelperUpdates />}
                </>
            )}
            <TextField
                label={t('settings.mangaFlaresolverrUrl')}
                value={url}
                placeholder={t('settings.mangaFlaresolverrUrl.placeholder')}
                hint={t('settings.mangaFlaresolverrUrl.hint')}
                onChange={onUrlChange}
            />
        </fieldset>
    );
}
