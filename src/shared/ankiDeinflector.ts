export const V1 = 1 << 0;
export const V5 = 1 << 1;
export const VS = 1 << 2;
export const VK = 1 << 3;
export const ADJ_I = 1 << 4;
export const STEM = 1 << 5;
export const TE = 1 << 6;
export const TA = 1 << 7;
export const MASU = 1 << 8;
export const INITIAL_RULES = V1 | V5 | VS | VK | ADJ_I | TE | TA | MASU;
export const ANY = INITIAL_RULES | STEM;

const MAX_REASONS = 10;

interface Rule {
    kanaIn: string;
    kanaOut: string;
    rulesIn: number;
    rulesOut: number;
    reasons: readonly string[];
}

export interface DeinflectCandidate {
    term: string;
    rules: number;
    reasons: string[];
}

interface GodanRow {
    dictionary: string;
    i: string;
    a: string;
    e: string;
    o: string;
    past: string;
    te: string;
}

const GODAN_ROWS: readonly GodanRow[] = [
    { dictionary: 'う', i: 'い', a: 'わ', e: 'え', o: 'お', past: 'った', te: 'って' },
    { dictionary: 'く', i: 'き', a: 'か', e: 'け', o: 'こ', past: 'いた', te: 'いて' },
    { dictionary: 'ぐ', i: 'ぎ', a: 'が', e: 'げ', o: 'ご', past: 'いだ', te: 'いで' },
    { dictionary: 'す', i: 'し', a: 'さ', e: 'せ', o: 'そ', past: 'した', te: 'して' },
    { dictionary: 'つ', i: 'ち', a: 'た', e: 'て', o: 'と', past: 'った', te: 'って' },
    { dictionary: 'ぬ', i: 'に', a: 'な', e: 'ね', o: 'の', past: 'んだ', te: 'んで' },
    { dictionary: 'ぶ', i: 'び', a: 'ば', e: 'べ', o: 'ぼ', past: 'んだ', te: 'んで' },
    { dictionary: 'む', i: 'み', a: 'ま', e: 'め', o: 'も', past: 'んだ', te: 'んで' },
    { dictionary: 'る', i: 'り', a: 'ら', e: 'れ', o: 'ろ', past: 'った', te: 'って' }
];

const HONORIFIC_I_STEMS: readonly string[] = ['いらっしゃい', 'ください', 'おっしゃい', 'なさい', 'ござい'];

const TE_AUXILIARIES: readonly (readonly [string, number, string])[] = [
    ['いる', V1, 'progressive'],
    ['しまう', V5, 'completive'],
    ['おく', V5, 'preparatory'],
    ['ある', V5, 'resultative'],
    ['いく', V5, 'continuing'],
    ['みる', V1, 'trial'],
    ['あげる', V1, 'benefactive'],
    ['くれる', V1, 'benefactive']
];

function buildRules(): Rule[] {
    const rules: Rule[] = [
        { kanaIn: 'ました', kanaOut: 'ます', rulesIn: INITIAL_RULES, rulesOut: MASU, reasons: ['past'] },
        { kanaIn: 'ません', kanaOut: 'ます', rulesIn: INITIAL_RULES, rulesOut: MASU, reasons: ['negative'] },
        { kanaIn: 'ませんでした', kanaOut: 'ます', rulesIn: INITIAL_RULES, rulesOut: MASU, reasons: ['negative', 'past'] },
        { kanaIn: 'ましょう', kanaOut: 'ます', rulesIn: INITIAL_RULES, rulesOut: MASU, reasons: ['volitional'] },
        { kanaIn: 'まして', kanaOut: 'ます', rulesIn: INITIAL_RULES, rulesOut: MASU, reasons: ['te-form'] },
        { kanaIn: 'ます', kanaOut: '', rulesIn: MASU, rulesOut: STEM, reasons: ['polite'] },
        { kanaIn: 'だった', kanaOut: 'だ', rulesIn: INITIAL_RULES, rulesOut: ANY, reasons: ['past'] },
        { kanaIn: 'でした', kanaOut: 'です', rulesIn: INITIAL_RULES, rulesOut: ANY, reasons: ['polite', 'past'] },
        { kanaIn: 'じゃない', kanaOut: '', rulesIn: ADJ_I, rulesOut: ANY, reasons: ['negative'] },
        { kanaIn: 'たい', kanaOut: '', rulesIn: ADJ_I, rulesOut: STEM, reasons: ['desire'] },
        { kanaIn: 'たがる', kanaOut: '', rulesIn: V5, rulesOut: STEM, reasons: ['desire (third person)'] },
        { kanaIn: 'ながら', kanaOut: '', rulesIn: INITIAL_RULES, rulesOut: STEM, reasons: ['while'] },
        { kanaIn: 'つつ', kanaOut: '', rulesIn: INITIAL_RULES, rulesOut: STEM, reasons: ['while'] },
        { kanaIn: 'そう', kanaOut: '', rulesIn: INITIAL_RULES, rulesOut: STEM, reasons: ['appearance'] },
        { kanaIn: 'すぎる', kanaOut: '', rulesIn: V1, rulesOut: STEM, reasons: ['excess'] },
        { kanaIn: 'やすい', kanaOut: '', rulesIn: ADJ_I, rulesOut: STEM, reasons: ['easy to'] },
        { kanaIn: 'にくい', kanaOut: '', rulesIn: ADJ_I, rulesOut: STEM, reasons: ['hard to'] },
        { kanaIn: 'なさい', kanaOut: '', rulesIn: INITIAL_RULES, rulesOut: STEM, reasons: ['polite imperative'] },
        { kanaIn: 'くない', kanaOut: 'い', rulesIn: ADJ_I, rulesOut: ADJ_I, reasons: ['negative'] },
        { kanaIn: 'かった', kanaOut: 'い', rulesIn: ADJ_I, rulesOut: ADJ_I, reasons: ['past'] },
        { kanaIn: 'くて', kanaOut: 'い', rulesIn: ADJ_I, rulesOut: ADJ_I, reasons: ['te-form'] },
        { kanaIn: 'く', kanaOut: 'い', rulesIn: ADJ_I, rulesOut: ADJ_I, reasons: ['adverbial'] },
        { kanaIn: 'ければ', kanaOut: 'い', rulesIn: ADJ_I, rulesOut: ADJ_I, reasons: ['conditional (ba)'] },
        { kanaIn: 'かったら', kanaOut: 'い', rulesIn: ADJ_I, rulesOut: ADJ_I, reasons: ['conditional (tara)'] },
        { kanaIn: 'さ', kanaOut: 'い', rulesIn: INITIAL_RULES, rulesOut: ADJ_I, reasons: ['nominalization'] },
        { kanaIn: 'そう', kanaOut: 'い', rulesIn: INITIAL_RULES, rulesOut: ADJ_I, reasons: ['appearance'] },
        { kanaIn: 'すぎる', kanaOut: 'い', rulesIn: V1 | ADJ_I, rulesOut: ADJ_I, reasons: ['excess'] },
        { kanaIn: 'ないで', kanaOut: 'ない', rulesIn: INITIAL_RULES, rulesOut: ADJ_I, reasons: ['without doing'] },
        { kanaIn: 'ずに', kanaOut: 'ず', rulesIn: INITIAL_RULES, rulesOut: ANY, reasons: ['without doing'] },
        { kanaIn: '', kanaOut: 'る', rulesIn: STEM, rulesOut: V1, reasons: [] },
        { kanaIn: 'ない', kanaOut: 'る', rulesIn: ADJ_I, rulesOut: V1, reasons: ['negative'] },
        { kanaIn: 'ず', kanaOut: 'る', rulesIn: INITIAL_RULES, rulesOut: V1, reasons: ['negative (zu)'] },
        { kanaIn: 'ぬ', kanaOut: 'る', rulesIn: INITIAL_RULES, rulesOut: V1, reasons: ['negative (nu)'] },
        { kanaIn: 'た', kanaOut: 'る', rulesIn: TA, rulesOut: V1, reasons: ['past'] },
        { kanaIn: 'て', kanaOut: 'る', rulesIn: TE, rulesOut: V1, reasons: ['te-form'] },
        { kanaIn: 'られる', kanaOut: 'る', rulesIn: V1, rulesOut: V1, reasons: ['potential or passive'] },
        { kanaIn: 'れる', kanaOut: 'る', rulesIn: V1, rulesOut: V1, reasons: ['potential (colloquial)'] },
        { kanaIn: 'させる', kanaOut: 'る', rulesIn: V1, rulesOut: V1, reasons: ['causative'] },
        { kanaIn: 'よう', kanaOut: 'る', rulesIn: INITIAL_RULES, rulesOut: V1, reasons: ['volitional'] },
        { kanaIn: 'ろ', kanaOut: 'る', rulesIn: INITIAL_RULES, rulesOut: V1, reasons: ['imperative'] },
        { kanaIn: 'よ', kanaOut: 'る', rulesIn: INITIAL_RULES, rulesOut: V1, reasons: ['imperative'] },
        { kanaIn: 'れば', kanaOut: 'る', rulesIn: INITIAL_RULES, rulesOut: V1, reasons: ['conditional (ba)'] }
    ];
    for (const row of GODAN_ROWS) {
        rules.push(
            { kanaIn: row.i, kanaOut: row.dictionary, rulesIn: STEM, rulesOut: V5, reasons: [] },
            { kanaIn: `${row.a}ない`, kanaOut: row.dictionary, rulesIn: ADJ_I, rulesOut: V5, reasons: ['negative'] },
            { kanaIn: `${row.a}ず`, kanaOut: row.dictionary, rulesIn: INITIAL_RULES, rulesOut: V5, reasons: ['negative (zu)'] },
            { kanaIn: `${row.a}ぬ`, kanaOut: row.dictionary, rulesIn: INITIAL_RULES, rulesOut: V5, reasons: ['negative (nu)'] },
            { kanaIn: row.past, kanaOut: row.dictionary, rulesIn: TA, rulesOut: V5, reasons: ['past'] },
            { kanaIn: row.te, kanaOut: row.dictionary, rulesIn: TE, rulesOut: V5, reasons: ['te-form'] },
            { kanaIn: `${row.e}る`, kanaOut: row.dictionary, rulesIn: V1, rulesOut: V5, reasons: ['potential'] },
            { kanaIn: `${row.a}れる`, kanaOut: row.dictionary, rulesIn: V1, rulesOut: V5, reasons: ['passive'] },
            { kanaIn: `${row.a}せる`, kanaOut: row.dictionary, rulesIn: V1, rulesOut: V5, reasons: ['causative'] },
            { kanaIn: `${row.a}される`, kanaOut: row.dictionary, rulesIn: V1, rulesOut: V5, reasons: ['causative passive'] },
            { kanaIn: `${row.o}う`, kanaOut: row.dictionary, rulesIn: INITIAL_RULES, rulesOut: V5, reasons: ['volitional'] },
            { kanaIn: row.e, kanaOut: row.dictionary, rulesIn: INITIAL_RULES, rulesOut: V5, reasons: ['imperative'] },
            { kanaIn: `${row.e}ば`, kanaOut: row.dictionary, rulesIn: INITIAL_RULES, rulesOut: V5, reasons: ['conditional (ba)'] }
        );
    }
    for (const stem of HONORIFIC_I_STEMS) {
        rules.push({
            kanaIn: stem,
            kanaOut: `${stem.slice(0, -1)}る`,
            rulesIn: INITIAL_RULES | STEM,
            rulesOut: V5,
            reasons: []
        });
    }
    rules.push(
        { kanaIn: '行った', kanaOut: '行く', rulesIn: TA, rulesOut: V5, reasons: ['past'] },
        { kanaIn: '行って', kanaOut: '行く', rulesIn: TE, rulesOut: V5, reasons: ['te-form'] },
        { kanaIn: 'いった', kanaOut: 'いく', rulesIn: TA, rulesOut: V5, reasons: ['past'] },
        { kanaIn: 'いって', kanaOut: 'いく', rulesIn: TE, rulesOut: V5, reasons: ['te-form'] },
        { kanaIn: 'する', kanaOut: '', rulesIn: VS, rulesOut: VS, reasons: [] },
        { kanaIn: 'し', kanaOut: 'する', rulesIn: STEM, rulesOut: VS, reasons: [] },
        { kanaIn: 'しない', kanaOut: 'する', rulesIn: ADJ_I, rulesOut: VS, reasons: ['negative'] },
        { kanaIn: 'せず', kanaOut: 'する', rulesIn: INITIAL_RULES, rulesOut: VS, reasons: ['negative (zu)'] },
        { kanaIn: 'せぬ', kanaOut: 'する', rulesIn: INITIAL_RULES, rulesOut: VS, reasons: ['negative (nu)'] },
        { kanaIn: 'した', kanaOut: 'する', rulesIn: TA, rulesOut: VS, reasons: ['past'] },
        { kanaIn: 'して', kanaOut: 'する', rulesIn: TE, rulesOut: VS, reasons: ['te-form'] },
        { kanaIn: 'しよう', kanaOut: 'する', rulesIn: INITIAL_RULES, rulesOut: VS, reasons: ['volitional'] },
        { kanaIn: 'しろ', kanaOut: 'する', rulesIn: INITIAL_RULES, rulesOut: VS, reasons: ['imperative'] },
        { kanaIn: 'せよ', kanaOut: 'する', rulesIn: INITIAL_RULES, rulesOut: VS, reasons: ['imperative'] },
        { kanaIn: 'すれば', kanaOut: 'する', rulesIn: INITIAL_RULES, rulesOut: VS, reasons: ['conditional (ba)'] },
        { kanaIn: 'できる', kanaOut: 'する', rulesIn: V1, rulesOut: VS, reasons: ['potential'] },
        { kanaIn: 'される', kanaOut: 'する', rulesIn: V1, rulesOut: VS, reasons: ['passive'] },
        { kanaIn: 'させる', kanaOut: 'する', rulesIn: V1, rulesOut: VS, reasons: ['causative'] }
    );
    const kuruVariants: readonly (readonly [string, string, string])[] = [
        ['来る', '来', '来'],
        ['くる', 'き', 'こ']
    ];
    for (const [dictionary, stem, negative] of kuruVariants) {
        rules.push(
            { kanaIn: stem, kanaOut: dictionary, rulesIn: STEM, rulesOut: VK, reasons: [] },
            { kanaIn: `${negative}ない`, kanaOut: dictionary, rulesIn: ADJ_I, rulesOut: VK, reasons: ['negative'] },
            { kanaIn: `${negative}ず`, kanaOut: dictionary, rulesIn: INITIAL_RULES, rulesOut: VK, reasons: ['negative (zu)'] },
            { kanaIn: `${negative}ぬ`, kanaOut: dictionary, rulesIn: INITIAL_RULES, rulesOut: VK, reasons: ['negative (nu)'] },
            { kanaIn: `${stem}た`, kanaOut: dictionary, rulesIn: TA, rulesOut: VK, reasons: ['past'] },
            { kanaIn: `${stem}て`, kanaOut: dictionary, rulesIn: TE, rulesOut: VK, reasons: ['te-form'] },
            { kanaIn: `${negative}よう`, kanaOut: dictionary, rulesIn: INITIAL_RULES, rulesOut: VK, reasons: ['volitional'] },
            { kanaIn: `${negative}い`, kanaOut: dictionary, rulesIn: INITIAL_RULES, rulesOut: VK, reasons: ['imperative'] },
            { kanaIn: `${negative}れば`, kanaOut: dictionary, rulesIn: INITIAL_RULES, rulesOut: VK, reasons: ['conditional (ba)'] },
            { kanaIn: `${negative}られる`, kanaOut: dictionary, rulesIn: V1, rulesOut: VK, reasons: ['potential or passive'] },
            { kanaIn: `${negative}させる`, kanaOut: dictionary, rulesIn: V1, rulesOut: VK, reasons: ['causative'] }
        );
    }
    for (const [auxiliary, category, reason] of TE_AUXILIARIES) {
        rules.push(
            { kanaIn: `て${auxiliary}`, kanaOut: 'て', rulesIn: category, rulesOut: TE, reasons: [reason] },
            { kanaIn: `で${auxiliary}`, kanaOut: 'で', rulesIn: category, rulesOut: TE, reasons: [reason] }
        );
    }
    rules.push(
        { kanaIn: 'てる', kanaOut: 'て', rulesIn: V1, rulesOut: TE, reasons: ['progressive (colloquial)'] },
        { kanaIn: 'でる', kanaOut: 'で', rulesIn: V1, rulesOut: TE, reasons: ['progressive (colloquial)'] },
        { kanaIn: 'ちゃう', kanaOut: 'て', rulesIn: V5, rulesOut: TE, reasons: ['completive (colloquial)'] },
        { kanaIn: 'じゃう', kanaOut: 'で', rulesIn: V5, rulesOut: TE, reasons: ['completive (colloquial)'] },
        { kanaIn: 'とく', kanaOut: 'て', rulesIn: V5, rulesOut: TE, reasons: ['preparatory (colloquial)'] },
        { kanaIn: 'どく', kanaOut: 'で', rulesIn: V5, rulesOut: TE, reasons: ['preparatory (colloquial)'] },
        { kanaIn: 'てくる', kanaOut: 'て', rulesIn: VK, rulesOut: TE, reasons: ['approaching'] },
        { kanaIn: 'でくる', kanaOut: 'で', rulesIn: VK, rulesOut: TE, reasons: ['approaching'] },
        { kanaIn: 'てもらう', kanaOut: 'て', rulesIn: V5, rulesOut: TE, reasons: ['benefactive'] },
        { kanaIn: 'でもらう', kanaOut: 'で', rulesIn: V5, rulesOut: TE, reasons: ['benefactive'] },
        { kanaIn: 'たら', kanaOut: 'た', rulesIn: INITIAL_RULES, rulesOut: TA, reasons: ['conditional (tara)'] },
        { kanaIn: 'だら', kanaOut: 'だ', rulesIn: INITIAL_RULES, rulesOut: TA, reasons: ['conditional (tara)'] },
        { kanaIn: 'たり', kanaOut: 'た', rulesIn: INITIAL_RULES, rulesOut: TA, reasons: ['representative (tari)'] },
        { kanaIn: 'だり', kanaOut: 'だ', rulesIn: INITIAL_RULES, rulesOut: TA, reasons: ['representative (tari)'] }
    );
    return rules;
}

const RULES = buildRules();
const EMPTY_RULES: Rule[] = [];
const RULES_BY_LAST_CHAR = new Map<string, Rule[]>();

for (const rule of RULES) {
    const key = rule.kanaIn.length === 0 ? '' : (rule.kanaIn[rule.kanaIn.length - 1] as string);
    if (key.length === 0) {
        EMPTY_RULES.push(rule);
    } else {
        const list = RULES_BY_LAST_CHAR.get(key);
        if (list === undefined) {
            RULES_BY_LAST_CHAR.set(key, [rule]);
        } else {
            list.push(rule);
        }
    }
}

function isValidDeinflectTerm(base: string, rule: Rule): boolean {
    if (base.length === 0 && rule.kanaOut.length <= 1 && !(rule.kanaIn === 'だった' && rule.kanaOut === 'だ')) {
        return false;
    }
    if (base.startsWith('っ')) {
        return false;
    }
    if (base.endsWith('っ') && rule.kanaOut !== 'て' && rule.kanaOut !== 'で' && rule.kanaOut !== 'た' && rule.kanaOut !== 'だ') {
        return false;
    }
    return true;
}

function applyRules(
    current: DeinflectCandidate,
    bucket: readonly Rule[],
    candidates: DeinflectCandidate[],
    seen: Set<string>
): void {
    for (const rule of bucket) {
        if ((current.rules & rule.rulesIn) === 0 || !current.term.endsWith(rule.kanaIn)) {
            continue;
        }
        const base = current.term.slice(0, current.term.length - rule.kanaIn.length);
        if (!isValidDeinflectTerm(base, rule)) {
            continue;
        }
        const term = `${base}${rule.kanaOut}`;
        const key = `${term}\0${String(rule.rulesOut)}`;
        if (term.length === 0 || seen.has(key)) {
            continue;
        }
        seen.add(key);
        candidates.push({
            term,
            rules: rule.rulesOut,
            reasons: rule.reasons.length === 0 ? current.reasons : [...current.reasons, ...rule.reasons]
        });
    }
}

export function deinflect(text: string): DeinflectCandidate[] {
    const candidates: DeinflectCandidate[] = [{ term: text, rules: INITIAL_RULES, reasons: [] }];
    const seen = new Set<string>([`${text}\0${String(INITIAL_RULES)}`]);
    for (let index = 0; index < candidates.length; index += 1) {
        const current = candidates[index] as DeinflectCandidate;
        if (current.reasons.length >= MAX_REASONS || current.term.length === 0) {
            continue;
        }
        const lastChar = current.term[current.term.length - 1] as string;
        const bucket = RULES_BY_LAST_CHAR.get(lastChar);
        if (bucket !== undefined) {
            applyRules(current, bucket, candidates, seen);
        }
        if ((current.rules & STEM) !== 0 && EMPTY_RULES.length > 0) {
            applyRules(current, EMPTY_RULES, candidates, seen);
        }
    }
    return candidates;
}

interface FastCandidate {
    term: string;
    rules: number;
    depth: number;
}

function expandFast(
    current: FastCandidate,
    bucket: readonly Rule[],
    queue: FastCandidate[],
    seen: Map<string, number>,
    predicate: (term: string) => boolean
): boolean {
    for (const rule of bucket) {
        if ((current.rules & rule.rulesIn) === 0 || !current.term.endsWith(rule.kanaIn)) {
            continue;
        }
        const base = current.term.slice(0, current.term.length - rule.kanaIn.length);
        if (!isValidDeinflectTerm(base, rule)) {
            continue;
        }
        const term = `${base}${rule.kanaOut}`;
        if (term.length === 0) {
            continue;
        }
        const visitedMask = seen.get(term);
        if (visitedMask !== undefined && (visitedMask & rule.rulesOut) === rule.rulesOut) {
            continue;
        }
        if (visitedMask === undefined && predicate(term)) {
            return true;
        }
        seen.set(term, (visitedMask ?? 0) | rule.rulesOut);
        queue.push({
            term,
            rules: rule.rulesOut,
            depth: current.depth + rule.reasons.length
        });
    }
    return false;
}

export function matchesDeinflected(text: string, predicate: (term: string) => boolean): boolean {
    if (text.length === 0) {
        return false;
    }
    if (predicate(text)) {
        return true;
    }
    const queue: FastCandidate[] = [{ term: text, rules: INITIAL_RULES, depth: 0 }];
    const seen = new Map<string, number>([[text, INITIAL_RULES]]);
    for (let index = 0; index < queue.length; index += 1) {
        const current = queue[index] as FastCandidate;
        if (current.depth >= MAX_REASONS || current.term.length === 0) {
            continue;
        }
        const lastChar = current.term[current.term.length - 1] as string;
        const bucket = RULES_BY_LAST_CHAR.get(lastChar);
        if (bucket !== undefined && expandFast(current, bucket, queue, seen, predicate)) {
            return true;
        }
        if ((current.rules & STEM) !== 0 && EMPTY_RULES.length > 0 && expandFast(current, EMPTY_RULES, queue, seen, predicate)) {
            return true;
        }
    }
    return false;
}

export function categoryOfTag(tag: string): number {
    if (tag === 'v1' || tag === 'v1-s' || tag === 'vz') {
        return V1;
    }
    if (tag === 'vk') {
        return VK;
    }
    if (tag === 'vs' || tag === 'vs-i' || tag === 'vs-s') {
        return VS;
    }
    if (tag === 'adj-i' || tag === 'adj-ix') {
        return ADJ_I;
    }
    if (tag.startsWith('v5')) {
        return V5;
    }
    return 0;
}
