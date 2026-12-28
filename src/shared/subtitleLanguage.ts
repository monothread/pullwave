import type { AnimeSubtitleTrack, TranslationLanguage } from './anime';

const PORTUGUESE_NAMES = ['portuguese', 'português', 'brazil', 'brasil', 'brasileiro'];

const NAMES: Record<TranslationLanguage, readonly string[]> = {
    'Portuguese (Brazil)': PORTUGUESE_NAMES,
    Portuguese: PORTUGUESE_NAMES,
    Spanish: ['spanish', 'español', 'castellano', 'castilian', 'latino', 'latinoamérica'],
    English: ['english', 'inglés', 'anglais', 'englisch'],
    French: ['french', 'français'],
    German: ['german', 'deutsch'],
    Italian: ['italian', 'italiano'],
    Russian: ['russian', 'русский'],
    Japanese: ['japanese', '日本語'],
    Chinese: ['chinese', 'mandarin', 'cantonese', '中文', '简体', '繁體', '繁体'],
    Korean: ['korean', '한국어'],
    Arabic: ['arabic', 'العربية'],
    Turkish: ['turkish', 'türkçe'],
    Indonesian: ['indonesian', 'indonesia', 'bahasa']
};

const PORTUGUESE_CODES = ['pt', 'por', 'pob'];

const CODES: Record<TranslationLanguage, readonly string[]> = {
    'Portuguese (Brazil)': PORTUGUESE_CODES,
    Portuguese: PORTUGUESE_CODES,
    Spanish: ['es', 'spa'],
    English: ['en', 'eng'],
    French: ['fr', 'fre', 'fra'],
    German: ['de', 'ger', 'deu'],
    Italian: ['it', 'ita'],
    Russian: ['ru', 'rus'],
    Japanese: ['ja', 'jp', 'jpn'],
    Chinese: ['zh', 'chi', 'zho', 'chs', 'cht'],
    Korean: ['ko', 'kor'],
    Arabic: ['ar', 'ara'],
    Turkish: ['tr', 'tur'],
    Indonesian: ['id', 'ind']
};

const CODE_LABEL = /^([a-z]{2,3})(?:[-_ ][a-z0-9]{2,4})?$/;
const TAG_TAIL = '(?:(?:[-_. ]+(?:forced|sdh|cc|signs|songs|v\\d+))|(?:\\s*\\([^()]*\\)))*';
const REGION_TAIL = '(?:[-_](?:[a-z]{2}|[0-9]{3}|hans|hant|latn))?';
const CODE_LABEL_WITH_TAGS = new RegExp(`^([a-z]{2,3})(?:[-_ ](?:[a-z0-9]{2,4}|forced|sdh|cc|signs|songs))?${TAG_TAIL}$`);
const DELIMITED_CODE = new RegExp(`(?:[._\\-]|\\()([a-z]{2,3})(?:\\)|${REGION_TAIL}|_)${TAG_TAIL}$`);

const PARTIAL_SUBTITLE = /forced|signs/i;

const MIN_ASCII_LETTERS = 3;

function asciiLabelKey(label: string): string {
    return label.replace(/[^A-Za-z0-9 ._()-]/g, '_').replace(/ +$/, '').replace(/_+/g, '_').toLowerCase();
}

function withoutAccents(text: string): string {
    return text.normalize('NFD').replace(/\p{Mn}/gu, '');
}

function asciiLetters(text: string): number {
    return (text.match(/[a-z]/g) ?? []).length;
}

function formsOf(name: string): string[] {
    const forms = new Set([name, withoutAccents(name)]);
    const fileForm = asciiLabelKey(name);
    if (asciiLetters(fileForm) >= MIN_ASCII_LETTERS) {
        forms.add(fileForm);
    }
    return [...forms];
}

const FORMS = new Map<TranslationLanguage, readonly string[]>();

function formsOfLanguage(language: TranslationLanguage): readonly string[] {
    let forms = FORMS.get(language);
    if (forms === undefined) {
        forms = NAMES[language].flatMap(formsOf);
        FORMS.set(language, forms);
    }
    return forms;
}

function labelMatchesForms(lower: string, plain: string, fileForm: string, language: TranslationLanguage): boolean {
    return formsOfLanguage(language).some((form) => {
        return lower.includes(form) || plain.includes(form) || fileForm.includes(form);
    });
}

export function labelIsInLanguage(label: string, language: TranslationLanguage): boolean {
    const lower = label.trim().toLowerCase();
    const plain = withoutAccents(lower);
    const fileForm = asciiLabelKey(lower);
    if (labelMatchesForms(lower, plain, fileForm, language)) {
        return true;
    }
    const code = CODE_LABEL.exec(plain)?.[1];
    return code !== undefined && CODES[language].includes(code);
}

export function findSubtitleIn(tracks: readonly AnimeSubtitleTrack[], language: TranslationLanguage): AnimeSubtitleTrack | undefined {
    let partial: AnimeSubtitleTrack | undefined;
    for (const track of tracks) {
        if (labelIsInLanguage(track.label, language)) {
            if (!PARTIAL_SUBTITLE.test(track.label)) {
                return track;
            }
            partial ??= track;
        }
    }
    return partial;
}

const FROM_OR_AUDIO_HINT = /\b(?:from|audio|dub|dubbed)\b/i;
const SUFFIX_CODE = /\.([a-z]{2,3})$/;

function hasLanguageSuffix(plain: string, language: TranslationLanguage): boolean {
    const suffixCode = SUFFIX_CODE.exec(plain)?.[1];
    return suffixCode !== undefined && CODES[language].includes(suffixCode);
}

export function subtitleMatchesLanguage(label: string, language: TranslationLanguage): boolean {
    const lower = label.trim().toLowerCase();
    const plain = withoutAccents(lower);
    const fileForm = asciiLabelKey(lower);
    if (labelMatchesForms(lower, plain, fileForm, language)) {
        return true;
    }
    const codes = CODES[language];
    const headCode = CODE_LABEL_WITH_TAGS.exec(plain)?.[1];
    if (headCode !== undefined && codes.includes(headCode)) {
        return true;
    }
    const tailCode = DELIMITED_CODE.exec(plain)?.[1];
    return tailCode !== undefined && codes.includes(tailCode);
}

export function hasSubtitleIn(tracks: readonly AnimeSubtitleTrack[], language: TranslationLanguage): boolean {
    return findSubtitleIn(tracks, language) !== undefined;
}

export function hasFullSubtitleIn(tracks: readonly AnimeSubtitleTrack[], language: TranslationLanguage): boolean {
    for (const track of tracks) {
        if (PARTIAL_SUBTITLE.test(track.label)) {
            continue;
        }
        const plain = withoutAccents(track.label.trim().toLowerCase());
        const hasAudioHint = FROM_OR_AUDIO_HINT.test(plain);
        if (labelIsInLanguage(track.label, language)) {
            if (hasAudioHint) {
                const primaryPart = plain.split(/[(\-–—]|\bfrom\b/)[0]?.trim() ?? '';
                if (!labelIsInLanguage(primaryPart, language)) {
                    continue;
                }
            }
            return true;
        }
        if (hasAudioHint) {
            continue;
        }
        if (hasLanguageSuffix(plain, language)) {
            return true;
        }
    }
    return false;
}
