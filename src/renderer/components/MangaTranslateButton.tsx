import { mangaModelOf } from '@shared/translationModel';
import { useChapterTranslation } from '../hooks/useChapterTranslation';
import { useMangaTranslationTarget } from '../hooks/useMangaTranslationTarget';
import { useNeedsTranslation } from '../hooks/useNeedsTranslation';
import { useTranslator } from '../i18n/useTranslator';
import { useAppStore } from '../store/appStore';
import { useMangaStore } from '../store/mangaStore';
import { ChapterTranslationProgress } from './ChapterTranslationProgress';
import { ConfirmButton } from './ConfirmButton';
import { providerName } from './translateText';

interface MangaTranslateButtonProps {
    chapterId: number;
    sourceId: string | null;
    label: string;
    canRepeat?: boolean;
    showProgress?: boolean;
}

export function MangaTranslateButton({ chapterId, sourceId, label, canRepeat = false, showProgress = true }: MangaTranslateButtonProps) {
    const t = useTranslator();
    const language = useMangaTranslationTarget();
    const settings = useAppStore((state) => {
        return state.settings;
    });
    const { provider, model } = mangaModelOf(settings);
    const translateChapter = useMangaStore((state) => {
        return state.translateChapter;
    });
    const { job, translation } = useChapterTranslation(chapterId);
    const needsTranslation = useNeedsTranslation(sourceId);

    if (job !== undefined) {
        return showProgress ? <ChapterTranslationProgress job={job} label={label} /> : null;
    }
    const isComplete = translation?.complete === true;
    const isOffered = needsTranslation && (!isComplete || canRepeat);
    const badge = isComplete ? <span className="badge badge--done">{t('manga.translate.translated')}</span> : null;
    if (!isOffered) {
        return badge;
    }
    const action = t(isComplete ? 'manga.translate.again' : translation === undefined ? 'manga.translate.start' : 'manga.translate.continue');
    const message = t('manga.translate.confirm.message', { provider: providerName(provider, t), model: model.length > 0 ? model : '—' });
    return (
        <>
            {badge}
            <ConfirmButton
                className="btn btn--small"
                ariaLabel={`${action}: ${label}`}
                dialog={{
                    title: t('manga.translate.confirm.title', { language }),
                    message: isComplete ? `${t('manga.translate.again.message')} ${message}` : message,
                    confirmLabel: action,
                    cancelLabel: t('confirm.back')
                }}
                onConfirm={() => {
                    void translateChapter(chapterId, isComplete);
                }}
            >
                {action}
            </ConfirmButton>
        </>
    );
}
