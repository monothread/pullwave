import type { MessageKey } from '@shared/i18n';
import type { MangaToolUpdateResult } from '@shared/manga';
import { useTranslator } from '../i18n/useTranslator';
import { useMangaStore } from '../store/mangaStore';
import { ErrorNotice } from './ErrorNotice';
import { plainErrorReport } from './errorReport';

function resultKey(result: MangaToolUpdateResult): MessageKey {
    if (result.ok) {
        return 'manga.updates.done';
    }
    switch (result.reason) {
        case 'current':
            return 'manga.updates.current';
        case 'busy':
            return 'manga.updates.busy';
        case 'not-installed':
            return 'manga.updates.helperMissing';
        case 'unsupported':
            return 'manga.updates.unsupported';
        default:
            return 'manga.updates.failed';
    }
}

export function HelperUpdates() {
    const t = useTranslator();
    const info = useMangaStore((state) => {
        return state.toolVersions?.flaresolverr ?? null;
    });
    const checking = useMangaStore((state) => {
        return state.toolsChecking;
    });
    const result = useMangaStore((state) => {
        return state.updateResults.helper;
    });
    const updating = useMangaStore((state) => {
        return state.updating.helper;
    });
    const checkToolUpdates = useMangaStore((state) => {
        return state.checkToolUpdates;
    });
    const updateHelper = useMangaStore((state) => {
        return state.updateHelper;
    });

    return (
        <div className="field" data-testid="helper-updates">
            {info?.latest && <span className="history__meta">{t('manga.updates.latest', { version: info.latest })}</span>}
            {info?.error && (
                <span className="history__meta" role="alert">
                    {t('manga.updates.lookupFailed', { message: info.error })}
                </span>
            )}
            {result && (
                <span className={`history__meta${result.ok ? '' : ' field__warning'}`} role={result.ok ? undefined : 'alert'}>
                    {result.ok ? t(resultKey(result), { version: result.version }) : <ErrorNotice report={plainErrorReport(t(resultKey(result), { version: '' }), result.message ?? '')} />}
                </span>
            )}
            <div className="job__actions">
                <button
                    type="button"
                    className="btn btn--small"
                    disabled={checking}
                    onClick={() => {
                        void checkToolUpdates();
                    }}
                >
                    {checking ? t('manga.updates.checking') : t('manga.updates.check')}
                </button>
                {info?.updatable && (
                    <button
                        type="button"
                        className="btn btn--small btn--primary"
                        disabled={updating}
                        onClick={() => {
                            void updateHelper();
                        }}
                    >
                        {updating ? t('manga.updates.working') : t('manga.updates.update', { version: info.latest ?? '' })}
                    </button>
                )}
            </div>
            <span className="field__hint">{t('manga.updates.hint')}</span>
        </div>
    );
}
