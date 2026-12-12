import type { SubtitleGenerationJob, SubtitleTranslationJob } from '@shared/anime';
import { activitiesOf, isActiveSubtitleJob, isGenerationInQueue, isHeldGeneration, isShownSubtitleActivity, removeGeneration, updatesOf, upsertSubtitleActivity, withoutEpisodes, type SubtitleActivity } from '@renderer/store/subtitleActivity';

function translation(episodeId: number, change: Partial<SubtitleTranslationJob> = {}): SubtitleActivity {
    return { kind: 'translation', job: { episodeId, language: 'Spanish', status: 'running', done: 1, total: 4, reason: null, ...change } };
}

function generation(episodeId: number, change: Partial<SubtitleGenerationJob> = {}): SubtitleActivity {
    return { kind: 'generation', job: { episodeId, language: 'Korean', status: 'running', done: 0, total: 3, reason: null, phase: 'sending', plan: 'transcribe-translate', ...change } };
}

describe('isActiveSubtitleJob', () => {
    it.each(['queued', 'running'] as const)('takes a job that is %s as one that goes on', (status) => {
        expect(isActiveSubtitleJob({ status })).toBe(true);
    });

    it.each(['paused', 'done', 'error', 'cancelled', 'skipped'] as const)('takes a job that is %s as one that does not go on', (status) => {
        expect(isActiveSubtitleJob({ status })).toBe(false);
    });
});

describe('isGenerationInQueue', () => {
    it.each(['queued', 'running', 'paused'] as const)('takes a job that is %s as one still in the line', (status) => {
        expect(isGenerationInQueue({ status })).toBe(true);
    });

    it.each(['done', 'error', 'cancelled', 'skipped'] as const)('takes a job that is %s as one out of the line', (status) => {
        expect(isGenerationInQueue({ status })).toBe(false);
    });
});

describe('isHeldGeneration and isShownSubtitleActivity', () => {
    it.each(['paused', 'error'] as const)('holds a subtitle made from the audio that is %s and shows it', (status) => {
        expect(isHeldGeneration(generation(1, { status }))).toBe(true);
        expect(isShownSubtitleActivity(generation(1, { status }))).toBe(true);
    });

    it.each(['paused', 'error'] as const)('does not hold or show a translation that is %s', (status) => {
        expect(isHeldGeneration(translation(1, { status }))).toBe(false);
        expect(isShownSubtitleActivity(translation(1, { status }))).toBe(false);
    });

    it.each(['queued', 'running'] as const)('shows every job that is %s without holding it', (status) => {
        expect(isHeldGeneration(generation(1, { status }))).toBe(false);
        expect(isShownSubtitleActivity(generation(1, { status }))).toBe(true);
        expect(isShownSubtitleActivity(translation(1, { status }))).toBe(true);
    });

    it.each(['done', 'cancelled', 'skipped'] as const)('shows no job that is %s', (status) => {
        expect(isShownSubtitleActivity(generation(1, { status }))).toBe(false);
        expect(isShownSubtitleActivity(translation(1, { status }))).toBe(false);
    });
});

describe('upsertSubtitleActivity', () => {
    it('adds a new job that goes on at the end', () => {
        expect(upsertSubtitleActivity([translation(1)], generation(2))).toEqual([translation(1), generation(2)]);
    });

    it('does not add a job it did not know that ended already', () => {
        expect(upsertSubtitleActivity([translation(1)], translation(2, { status: 'done' }))).toEqual([translation(1)]);
    });

    it('puts the new state of a job in its place', () => {
        const list = [translation(1), translation(2), generation(3)];
        expect(upsertSubtitleActivity(list, translation(2, { done: 3 }))).toEqual([translation(1), translation(2, { done: 3 }), generation(3)]);
    });

    it.each(['done', 'error', 'cancelled', 'skipped'] as const)('takes a translation out when it is %s', (status) => {
        expect(upsertSubtitleActivity([translation(1), generation(1)], translation(1, { status }))).toEqual([generation(1)]);
    });

    it.each(['done', 'cancelled', 'skipped'] as const)('takes a subtitle made from the audio out when it is %s', (status) => {
        expect(upsertSubtitleActivity([translation(1), generation(1)], generation(1, { status }))).toEqual([translation(1)]);
    });

    it.each(['paused', 'error'] as const)('keeps a subtitle made from the audio in its place when it is %s, and adds it when it is new', (status) => {
        expect(upsertSubtitleActivity([generation(1), generation(2)], generation(1, { status }))).toEqual([generation(1, { status }), generation(2)]);
        expect(upsertSubtitleActivity([translation(1)], generation(2, { status }))).toEqual([translation(1), generation(2, { status })]);
    });

    it('tells apart the translation and the making of the subtitle of the same episode', () => {
        expect(upsertSubtitleActivity([translation(1)], generation(1))).toEqual([translation(1), generation(1)]);
        expect(upsertSubtitleActivity([translation(1), generation(1)], generation(1, { phase: 'saving' }))).toEqual([translation(1), generation(1, { phase: 'saving' })]);
    });

    it('does not change the list it was given', () => {
        const list = [translation(1)];
        upsertSubtitleActivity(list, translation(1, { status: 'done' }));
        upsertSubtitleActivity(list, generation(2));
        expect(list).toEqual([translation(1)]);
    });
});

describe('activitiesOf', () => {
    it('keeps the translations first, then the subtitles made from the audio', () => {
        expect(
            activitiesOf({
                translations: [translation(1).job as SubtitleTranslationJob, translation(2, { status: 'queued' }).job as SubtitleTranslationJob],
                generations: [generation(3).job as SubtitleGenerationJob]
            })
        ).toEqual([translation(1), translation(2, { status: 'queued' }), generation(3)]);
    });

    it('leaves out the jobs that ended', () => {
        expect(
            activitiesOf({
                translations: [translation(1, { status: 'done' }).job as SubtitleTranslationJob],
                generations: [generation(3, { status: 'cancelled' }).job as SubtitleGenerationJob]
            })
        ).toEqual([]);
    });

    it('is empty when nothing goes on', () => {
        expect(activitiesOf({ translations: [], generations: [] })).toEqual([]);
    });

    it('keeps the subtitles made from the audio that are paused or failed, but not the translations that failed', () => {
        expect(
            activitiesOf({
                translations: [translation(1, { status: 'error' }).job as SubtitleTranslationJob],
                generations: [generation(3, { status: 'paused' }).job as SubtitleGenerationJob, generation(4, { status: 'error' }).job as SubtitleGenerationJob]
            })
        ).toEqual([generation(3, { status: 'paused' }), generation(4, { status: 'error' })]);
    });
});

describe('removeGeneration', () => {
    it('takes out only the subtitle made from the audio of the episode', () => {
        const list = [translation(1), generation(1), generation(2)];
        expect(removeGeneration(list, 1)).toEqual([translation(1), generation(2)]);
        expect(list).toEqual([translation(1), generation(1), generation(2)]);
    });

    it('leaves the list as it is when the episode has no such subtitle', () => {
        expect(removeGeneration([translation(1), generation(2)], 9)).toEqual([translation(1), generation(2)]);
    });
});

describe('updatesOf', () => {
    it('keeps the last state of each episode by its id', () => {
        const first = generation(1).job as SubtitleGenerationJob;
        const second = generation(2, { status: 'error' }).job as SubtitleGenerationJob;
        expect(updatesOf([first, second])).toEqual({ 1: first, 2: second });
        expect(updatesOf([])).toEqual({});
    });
});

describe('withoutEpisodes', () => {
    it('leaves out the episodes given, without changing what it was given', () => {
        const first = translation(1).job as SubtitleTranslationJob;
        const second = translation(2).job as SubtitleTranslationJob;
        const updates = { 1: first, 2: second };
        expect(withoutEpisodes(updates, [1, 9])).toEqual({ 2: second });
        expect(withoutEpisodes(updates, [])).toEqual({ 1: first, 2: second });
        expect(updates).toEqual({ 1: first, 2: second });
    });
});
