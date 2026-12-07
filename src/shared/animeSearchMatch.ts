import type { AnimeSearchResult } from './anime';
import { foldSeries } from './series';

export interface SearchGroups {
    matching: AnimeSearchResult[];
    others: AnimeSearchResult[];
}

const WORD = /[\p{L}\p{N}]+/gu;
const APOSTROPHES = /['’]/g;
const LEAST_WORDS_OF_A_SERIES = 2;

function wordsOf(text: string): string[] {
    return foldSeries(text).replace(APOSTROPHES, '').match(WORD) ?? [];
}

function titlesOf(result: AnimeSearchResult): string[][] {
    return [result.title, result.otherTitle ?? ''].map(wordsOf);
}

function hasTogether(words: readonly string[], wanted: string): boolean {
    return words.some((_word, position) => {
        return words.slice(position).join('').startsWith(wanted);
    });
}

function hasEveryWord(words: readonly string[], wanted: readonly string[]): boolean {
    return wanted.every((part) => {
        return words.some((word) => {
            return word.startsWith(part);
        });
    });
}

function startsWith(words: readonly string[], start: readonly string[]): boolean {
    return start.every((word, position) => {
        return words[position] === word;
    });
}

export function groupSearchResults(query: string, results: readonly AnimeSearchResult[]): SearchGroups {
    const wanted = wordsOf(query);
    const together = wanted.join('');
    const listed = results.map((result) => {
        const titles = titlesOf(result);
        const matches = wanted.length > 0 && titles.some((words) => {
            return hasTogether(words, together) || hasEveryWord(words, wanted);
        });
        return { result, titles, matches };
    });
    if (listed[0]?.matches !== true) {
        return { matching: [...results], others: [] };
    }
    const series = listed.flatMap(({ titles, matches }) => {
        return matches
            ? titles.filter((words) => {
                  return words.length >= LEAST_WORDS_OF_A_SERIES;
              })
            : [];
    });
    const groups: SearchGroups = { matching: [], others: [] };
    listed.forEach(({ result, titles, matches }) => {
        const belongs = matches || titles.some((words) => {
            return series.some((start) => {
                return startsWith(words, start);
            });
        });
        (belongs ? groups.matching : groups.others).push(result);
    });
    return groups;
}
