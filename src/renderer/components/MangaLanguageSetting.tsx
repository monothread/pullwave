import { useMemo } from 'react';
import type { LanguageCode } from '@shared/types';
import { useAppLanguage, useTranslator } from '../i18n/useTranslator';
import { useAppStore } from '../store/appStore';
import { useMangaStore } from '../store/mangaStore';
import { SelectField } from './fields';
import { SEVERAL_LANGUAGES, sourceLanguages } from './mangaSearchSources';
import { ALL_LANGUAGES, listedSources } from './mangaText';

const displayNamesCache = new Map<LanguageCode, Intl.DisplayNames | null>();

function displayNamesFor(appLanguage: LanguageCode): Intl.DisplayNames | null {
    const cached = displayNamesCache.get(appLanguage);
    if (cached !== undefined) {
        return cached;
    }
    let created: Intl.DisplayNames | null;
    try {
        created = new Intl.DisplayNames([appLanguage], { type: 'language', languageDisplay: 'standard', fallback: 'none' });
    } catch {
        created = null;
    }
    displayNamesCache.set(appLanguage, created);
    return created;
}

function capitalizeFirst(text: string, appLanguage: LanguageCode): string {
    return `${text.charAt(0).toLocaleUpperCase(appLanguage)}${text.slice(1)}`;
}

export function mangaLanguageName(code: string, appLanguage: LanguageCode): string {
    const names = displayNamesFor(appLanguage);
    if (names === null) {
        return code.toUpperCase();
    }
    try {
        const resolved = names.of(code.replaceAll('_', '-'));
        if (resolved === undefined || resolved.length === 0) {
            return code.toUpperCase();
        }
        return capitalizeFirst(resolved, appLanguage);
    } catch {
        return code.toUpperCase();
    }
}

export function mangaLanguageOptions(saved: string, loadedLanguages: readonly string[]): string[] {
    const languages = [...loadedLanguages];
    if (saved !== '' && saved !== ALL_LANGUAGES && !languages.includes(saved)) {
        languages.push(saved);
    }
    return ['', ALL_LANGUAGES, ...languages];
}

interface MangaLanguageSettingProps {
    value: string;
    onChange: (value: string) => void;
}

export function MangaLanguageSetting({ value, onChange }: MangaLanguageSettingProps) {
    const t = useTranslator();
    const appLanguage = useAppLanguage();
    const sources = useMangaStore((state) => {
        return state.browse.sources;
    });
    const showAdult = useAppStore((state) => {
        return state.settings.mangaShowAdult;
    });
    const options = useMemo(() => {
        return mangaLanguageOptions(value, sourceLanguages(listedSources(sources, showAdult)));
    }, [value, sources, showAdult]);
    return (
        <SelectField
            label={t('settings.mangaLanguage')}
            value={value}
            options={options}
            formatOption={(option) => {
                if (option === '') {
                    return t('settings.mangaLanguage.auto');
                }
                if (option === ALL_LANGUAGES) {
                    return t('manga.sources.allLanguages');
                }
                if (option === SEVERAL_LANGUAGES) {
                    return t('manga.sources.multiLanguage');
                }
                return mangaLanguageName(option, appLanguage);
            }}
            hint={t('settings.mangaLanguage.hint')}
            onChange={onChange}
        />
    );
}
