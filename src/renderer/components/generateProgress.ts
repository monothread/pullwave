import type { SubtitleGeneratePlan, SubtitleGenerationJob, SubtitleGenerationPhase } from '@shared/anime';

export type GenerateStepId = 'extract' | 'send' | 'translate' | 'proofread' | 'save';
export type GenerateStepState = 'pending' | 'active' | 'done' | 'failed';

const STEPS: Record<SubtitleGeneratePlan, readonly GenerateStepId[]> = {
    transcribe: ['extract', 'send', 'save'],
    direct: ['extract', 'send', 'save'],
    'transcribe-translate': ['extract', 'send', 'translate', 'save']
};

const PROOFREAD_STEPS: readonly GenerateStepId[] = ['extract', 'send', 'proofread', 'save'];

const WEIGHTS: Record<SubtitleGeneratePlan, Record<GenerateStepId, number>> = {
    transcribe: { extract: 10, send: 80, translate: 0, proofread: 0, save: 10 },
    direct: { extract: 10, send: 80, translate: 0, proofread: 0, save: 10 },
    'transcribe-translate': { extract: 5, send: 50, translate: 40, proofread: 0, save: 5 }
};

const PROOFREAD_WEIGHTS: Record<GenerateStepId, number> = {
    extract: 5,
    send: 60,
    translate: 0,
    proofread: 30,
    save: 5
};

const PHASE_STEPS: Record<SubtitleGenerationPhase, GenerateStepId> = {
    extracting: 'extract',
    sending: 'send',
    translating: 'translate',
    proofreading: 'proofread',
    saving: 'save'
};

export function stepOfPhase(phase: SubtitleGenerationPhase): GenerateStepId {
    return PHASE_STEPS[phase];
}

export function stepsOf(plan: SubtitleGeneratePlan, proofread = false): readonly GenerateStepId[] {
    return plan === 'transcribe' && proofread ? PROOFREAD_STEPS : STEPS[plan];
}

export function stepStatesOf(plan: SubtitleGeneratePlan, phase: SubtitleGenerationPhase | undefined, proofread = false, proofreadFailed = false): Array<{ id: GenerateStepId; state: GenerateStepState }> {
    const steps = stepsOf(plan, proofread || phase === 'proofreading');
    const active = phase === undefined ? -1 : steps.indexOf(PHASE_STEPS[phase]);
    return steps.map((id, index) => {
        if (active === -1 || index > active) {
            return { id, state: 'pending' };
        }
        if (index === active) {
            return { id, state: 'active' };
        }
        return { id, state: id === 'proofread' && proofreadFailed ? 'failed' : 'done' };
    });
}

export function overallPercent(plan: SubtitleGeneratePlan, job: Pick<SubtitleGenerationJob, 'phase' | 'done' | 'total' | 'proofread' | 'proofreadFailed'>): number {
    const proofread = job.proofread === true || job.phase === 'proofreading';
    const weights = plan === 'transcribe' && proofread ? PROOFREAD_WEIGHTS : WEIGHTS[plan];
    let percent = 0;
    stepStatesOf(plan, job.phase, proofread, job.proofreadFailed === true).forEach((step) => {
        if (step.state === 'done' || step.state === 'failed') {
            percent += weights[step.id];
        } else if (step.state === 'active' && job.total > 0) {
            percent += weights[step.id] * Math.min(1, job.done / job.total);
        }
    });
    return Math.round(percent);
}
