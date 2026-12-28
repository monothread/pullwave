import { TRANSLATION_LANGUAGES, type TranscriptionLanguage, type TranslationLanguage } from '@shared/anime';
import { labelIsInLanguage } from '@shared/subtitleLanguage';
import { listSubtitleFiles, type SubtitleFileSystem } from './subtitleFiles';
import { parseVtt, type VttCue } from './vttCues';

const CJK_LANGUAGES: ReadonlySet<string> = new Set(['Japanese', 'Chinese', 'Korean']);
const CJK_CHARACTER = /[\u3040-\u309f\u30a0-\u30ff\u3400-\u9fff\uac00-\ud7af]/;
const LATIN_WORD = /[A-Za-z]{2,}/;
const TIMING_RANGE = /^\s*(?:(\d+):)?(\d{2}):(\d{2})\.(\d{3})\s*-->\s*(?:(\d+):)?(\d{2}):(\d{2})\.(\d{3})/;
const PARTIAL_REFERENCE = /forced|signs/i;
const HTML_TAG = /<[^>]+>/g;
export const MIN_REFERENCE_OVERLAP_SECONDS = 0.1;
const STRONG_OVERLAP_SECONDS = 0.25;
const MIN_OVERLAP_RATIO = 0.35;

const REFERENCE_LANGUAGE_PRIORITY: readonly string[] = ['english', 'portuguese', 'spanish', 'french', 'german', 'italian'];

export interface TimingBounds {
    start: number;
    end: number;
}

export interface ReferenceSubtitle {
    label: string;
    cues: VttCue[];
}

export function isCjkLanguage(language: string): boolean {
    return CJK_LANGUAGES.has(language);
}

export function normalizeCjkPunctuation(text: string): string {
    return text
        .replace(/!\?/g, '！？')
        .replace(/\?!/g, '？！')
        .replace(/\?/g, '？')
        .replace(/!/g, '！')
        .replace(/[ \t]+([、。！？…」』】])/g, '$1')
        .replace(/([「『【])[ \t]+/g, '$1')
        .trim();
}

export function cleanCueText(text: string, cjk: boolean): string {
    return text
        .split(/\r?\n/)
        .map((line) => {
            return cjk ? normalizeCjkPunctuation(line) : line.trim();
        })
        .filter((line) => {
            return line.length > 0;
        })
        .join('\n');
}

export function cleanAssEscapes(text: string): string {
    return text.replace(/(\\+)h/g, (match, slashes: string) => {
        return slashes.length % 2 === 1 ? `${slashes.slice(0, -1)} ` : match;
    });
}

export function isForeignLeakageCue(text: string, language: TranscriptionLanguage): boolean {
    if (!isCjkLanguage(language)) {
        return false;
    }
    const trimmed = text.replace(HTML_TAG, '').trim();
    if (trimmed.length === 0) {
        return false;
    }
    return !CJK_CHARACTER.test(trimmed) && LATIN_WORD.test(trimmed);
}

export function foreignLeakageIndicesOf(texts: readonly string[], language: TranscriptionLanguage): number[] {
    return texts.flatMap((text, index) => {
        return isForeignLeakageCue(text, language) ? [index + 1] : [];
    });
}

export function cleanTranscribedCues(cues: readonly VttCue[], language: TranscriptionLanguage): VttCue[] {
    const cjk = isCjkLanguage(language);
    const cleaned: VttCue[] = [];
    for (const cue of cues) {
        const text = cleanCueText(cue.text, cjk);
        if (text.length === 0) {
            continue;
        }
        cleaned.push({ ...cue, text });
    }
    return cleaned;
}

function secondsOf(hours: string | undefined, minutes: string, seconds: string, millis: string): number {
    return (Number(hours ?? 0) * 60 + Number(minutes)) * 60 + Number(seconds) + Number(millis) / 1000;
}

export function parseTimingBounds(timing: string): TimingBounds | null {
    const match = TIMING_RANGE.exec(timing);
    if (match === null) {
        return null;
    }
    const start = secondsOf(match[1], match[2] as string, match[3] as string, match[4] as string);
    const end = secondsOf(match[5], match[6] as string, match[7] as string, match[8] as string);
    if (end < start) {
        return null;
    }
    return { start, end };
}

function stripMarkup(text: string): string {
    return cleanAssEscapes(text.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
}

function languageMatchTokens(language: string): string[] {
    const lower = language.trim().toLowerCase();
    const base = lower.split(/\s*\(/)[0]?.trim() ?? lower;
    return base.length > 0 ? [lower, base] : [lower];
}

function asKnownTranslationLanguage(language: string): TranslationLanguage | null {
    const lower = language.trim().toLowerCase();
    return (
        TRANSLATION_LANGUAGES.find((candidate) => {
            return candidate.toLowerCase() === lower;
        }) ?? null
    );
}

function isSameLanguageLabel(label: string, targetLanguage: string): boolean {
    const known = asKnownTranslationLanguage(targetLanguage);
    if (known !== null) {
        return labelIsInLanguage(label, known);
    }
    const normalized = label.trim().toLowerCase();
    return languageMatchTokens(targetLanguage).some((token) => {
        return normalized.includes(token);
    });
}

function referencePriorityOf(label: string): number {
    const normalized = label.trim().toLowerCase();
    const index = REFERENCE_LANGUAGE_PRIORITY.findIndex((candidate) => {
        return normalized.includes(candidate);
    });
    return index === -1 ? REFERENCE_LANGUAGE_PRIORITY.length : index;
}

export function findReferenceSubtitle(
    videoPath: string,
    targetLanguage: string,
    files: SubtitleFileSystem
): ReferenceSubtitle | null {
    const candidates = listSubtitleFiles(videoPath, files)
        .filter((file) => {
            return (file.track.kind === 'source' || file.track.kind === 'default') && !isSameLanguageLabel(file.track.label, targetLanguage);
        })
        .sort((first, second) => {
            const firstPartial = PARTIAL_REFERENCE.test(first.track.label) ? 1 : 0;
            const secondPartial = PARTIAL_REFERENCE.test(second.track.label) ? 1 : 0;
            return (
                firstPartial - secondPartial ||
                referencePriorityOf(first.track.label) - referencePriorityOf(second.track.label) ||
                first.track.label.localeCompare(second.track.label)
            );
        });
    for (const candidate of candidates) {
        const raw = files.read(candidate.path);
        if (raw === null) {
            continue;
        }
        const cues = parseVtt(raw).cues
            .map((cue) => {
                return { ...cue, text: stripMarkup(cue.text) };
            })
            .filter((cue) => {
                return cue.text.length > 0 && parseTimingBounds(cue.timing) !== null;
            });
        if (cues.length > 0) {
            return { label: candidate.track.label, cues };
        }
    }
    return null;
}

export function alignReferenceCues(cues: readonly VttCue[], referenceCues: readonly VttCue[]): (string | null)[] {
    const parsedReference = referenceCues
        .flatMap((cue) => {
            const bounds = parseTimingBounds(cue.timing);
            return bounds === null ? [] : [{ start: bounds.start, end: bounds.end, text: stripMarkup(cue.text) }];
        })
        .filter((entry) => {
            return entry.text.length > 0;
        })
        .sort((first, second) => {
            return first.start - second.start || first.end - second.end;
        });
    const assigned: string[][] = cues.map(() => {
        return [];
    });
    if (parsedReference.length === 0) {
        return cues.map(() => {
            return null;
        });
    }
    const parsedTargets = cues.map((cue) => {
        return parseTimingBounds(cue.timing);
    });
    let cursor = 0;
    for (const reference of parsedReference) {
        const refDuration = Math.max(0.001, reference.end - reference.start);
        while (cursor < parsedTargets.length) {
            const target = parsedTargets[cursor];
            if (target === undefined || target === null || target.end > reference.start) {
                break;
            }
            cursor += 1;
        }
        let bestIndex = -1;
        let bestOverlap = 0;
        for (let index = cursor; index < parsedTargets.length; index += 1) {
            const target = parsedTargets[index];
            if (target === undefined || target === null) {
                continue;
            }
            if (target.start >= reference.end) {
                break;
            }
            const overlap = Math.min(target.end, reference.end) - Math.max(target.start, reference.start);
            const targetDuration = Math.max(0.001, target.end - target.start);
            const ratio = overlap / Math.min(targetDuration, refDuration);
            const qualifies = overlap >= STRONG_OVERLAP_SECONDS || (overlap >= MIN_REFERENCE_OVERLAP_SECONDS && ratio >= MIN_OVERLAP_RATIO);
            if (qualifies && overlap > bestOverlap) {
                bestOverlap = overlap;
                bestIndex = index;
            }
        }
        if (bestIndex !== -1) {
            assigned[bestIndex]?.push(reference.text);
        }
    }
    return assigned.map((entries) => {
        return entries.length > 0 ? entries.join(' / ') : null;
    });
}
