import { isMangaTranslationActive, translationPercent, type MangaTranslationJob, type MangaTranslationStatus } from '@shared/mangaTranslation';

const JOB: MangaTranslationJob = { chapterId: 1, language: 'Spanish', status: 'queued', pagesDone: 0, pageCount: 0, kept: 0, download: null, reason: null };

describe('isMangaTranslationActive', () => {
    it.each<[MangaTranslationStatus, boolean]>([
        ['queued', true],
        ['running', true],
        ['done', false],
        ['error', false],
        ['cancelled', false]
    ])('of a job that is %s is %s', (status, active) => {
        expect(isMangaTranslationActive({ ...JOB, status })).toBe(active);
    });

    it('is false without a job', () => {
        expect(isMangaTranslationActive(undefined)).toBe(false);
    });
});

describe('translationPercent', () => {
    it('is the share of the pages that are done, and zero before they are counted', () => {
        expect(translationPercent({ pagesDone: 0, pageCount: 0 })).toBe(0);
        expect(translationPercent({ pagesDone: 12, pageCount: 38 })).toBe(32);
        expect(translationPercent({ pagesDone: 38, pageCount: 38 })).toBe(100);
    });
});
