import type { SubtitleGenerationJob, SubtitleJobs, SubtitleTranslationJob } from '@shared/anime';

export type SubtitleActivity = { kind: 'translation'; job: SubtitleTranslationJob } | { kind: 'generation'; job: SubtitleGenerationJob };

export type SubtitleActivityKind = SubtitleActivity['kind'];

export function isActiveSubtitleJob(job: Pick<SubtitleTranslationJob, 'status'>): boolean {
    return job.status === 'queued' || job.status === 'running';
}

export function isGenerationInQueue(job: Pick<SubtitleGenerationJob, 'status'>): boolean {
    return isActiveSubtitleJob(job) || job.status === 'paused';
}

export function isHeldGeneration(activity: SubtitleActivity): boolean {
    return activity.kind === 'generation' && (activity.job.status === 'paused' || activity.job.status === 'error');
}

export function isShownSubtitleActivity(activity: SubtitleActivity): boolean {
    return isActiveSubtitleJob(activity.job) || isHeldGeneration(activity);
}

function sameActivity(first: SubtitleActivity, second: SubtitleActivity): boolean {
    return first.kind === second.kind && first.job.episodeId === second.job.episodeId;
}

export function upsertSubtitleActivity(list: readonly SubtitleActivity[], activity: SubtitleActivity): SubtitleActivity[] {
    const shown = isShownSubtitleActivity(activity);
    const known = list.some((candidate) => {
        return sameActivity(candidate, activity);
    });
    if (!known) {
        return shown ? [...list, activity] : [...list];
    }
    if (!shown) {
        return list.filter((candidate) => {
            return !sameActivity(candidate, activity);
        });
    }
    return list.map((candidate) => {
        return sameActivity(candidate, activity) ? activity : candidate;
    });
}

export function activitiesOf(jobs: SubtitleJobs): SubtitleActivity[] {
    const translations = jobs.translations.map((job): SubtitleActivity => {
        return { kind: 'translation', job };
    });
    const generations = jobs.generations.map((job): SubtitleActivity => {
        return { kind: 'generation', job };
    });
    return [...translations, ...generations].filter(isShownSubtitleActivity);
}

export function removeGeneration(list: readonly SubtitleActivity[], episodeId: number): SubtitleActivity[] {
    return list.filter((activity) => {
        return activity.kind !== 'generation' || activity.job.episodeId !== episodeId;
    });
}

export function updatesOf<Job extends SubtitleActivity['job']>(jobs: readonly Job[]): Record<number, Job> {
    return Object.fromEntries(
        jobs.map((job) => {
            return [job.episodeId, job];
        })
    );
}

export function withoutEpisodes<Job>(updates: Readonly<Record<number, Job>>, episodeIds: readonly number[]): Record<number, Job> {
    const kept = { ...updates };
    episodeIds.forEach((episodeId) => {
        delete kept[episodeId];
    });
    return kept;
}
