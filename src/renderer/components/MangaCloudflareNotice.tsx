import { useEffect, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useSteadyFlag } from '../hooks/useSteadyFlag';
import { useTranslator } from '../i18n/useTranslator';
import { useMangaStore } from '../store/mangaStore';
import { checksForSource, sourceScope } from './mangaText';

export const CLOUDFLARE_SHOW_AFTER_MS = 1500;
export const CLOUDFLARE_HIDE_AFTER_MS = 1000;

export function MangaCloudflareNotice() {
    const hasChecks = useMangaStore((state) => {
        return state.cloudflare.length > 0;
    });
    const [mounted, setMounted] = useState(hasChecks);
    if (hasChecks && !mounted) {
        setMounted(true);
    }
    if (!hasChecks && !mounted) {
        return null;
    }
    return (
        <ActiveCloudflareNotice
            onIdle={() => {
                setMounted(false);
            }}
        />
    );
}

function ActiveCloudflareNotice({ onIdle }: { onIdle: () => void }) {
    const t = useTranslator();
    const checks = useMangaStore((state) => {
        return state.cloudflare;
    });
    const library = useMangaStore((state) => {
        return state.library;
    });
    const scopeInput = useMangaStore(
        useShallow((state) => {
            return {
                view: state.view,
                browse: state.browse,
                sourceSettings: state.sourceSettings,
                selection: state.selection,
                selectionRefresh: state.selectionRefresh,
                reader: state.reader
            };
        })
    );
    const mine = checksForSource(checks, sourceScope(scopeInput), library, scopeInput.selection?.details?.url ?? null);
    const hosts = [
        ...new Set(
            mine
                .map((check) => {
                    return check.host;
                })
                .filter((host) => {
                    return host.length > 0;
                })
        )
    ].join(', ');
    const [said, setSaid] = useState('');
    if (mine.length > 0 && said !== hosts) {
        setSaid(hosts);
    }
    const shown = useSteadyFlag(mine.length > 0, CLOUDFLARE_SHOW_AFTER_MS, CLOUDFLARE_HIDE_AFTER_MS);
    useEffect(() => {
        if (checks.length === 0 && !shown) {
            onIdle();
        }
    }, [checks.length, shown, onIdle]);
    if (!shown) {
        return null;
    }
    return (
        <section className="panel manga__cloudflare" role="status" aria-live="polite" data-testid="manga-cloudflare">
            <p className="job__meta">{said.length > 0 ? t('manga.cloudflare.working', { hosts: said }) : t('manga.cloudflare.workingAny')}</p>
            <div className="progress progress--cloudflare" role="progressbar" aria-label={t('manga.cloudflare.workingAny')}>
                <div className="progress__bar" />
            </div>
        </section>
    );
}
