import type { AnimeSearchResult } from '@shared/anime';
import { groupSearchResults } from '@shared/animeSearchMatch';

function listOf(...titles: Array<string | [string, string]>): AnimeSearchResult[] {
    return titles.map((title, position) => {
        return typeof title === 'string' ? { index: position + 1, title } : { index: position + 1, title: title[0], otherTitle: title[1] };
    });
}

function placesOf(query: string, results: AnimeSearchResult[]): { matching: number[]; others: number[] } {
    const { matching, others } = groupSearchResults(query, results);
    const places = (group: AnimeSearchResult[]): number[] => {
        return group.map((result) => {
            return result.index;
        });
    };
    return { matching: places(matching), others: places(others) };
}

const KONOSUBA = listOf(
    ["KONOSUBA -God's blessing on this wonderful world!", 'Kono Subarashii Sekai ni Shukufuku wo!'],
    ["KONOSUBA -God's blessing on this wonderful world! 2", 'Kono Subarashii Sekai ni Shukufuku wo! 2'],
    ['KONOSUBA -An Explosion on This Wonderful World!', 'Kono Subarashii Sekai ni Bakuen wo!'],
    'Kono Subarashii Sekai ni Shukufuku wo! 4',
    ['Cautious Hero: The Hero Is Overpowered but Overly Cautious', 'Shinchou Yuusha: Kono Yuusha ga Ore TUEEE Kuse ni Shinchou Sugiru'],
    ['Kono Oto Tomare!: Sounds of Life', 'Kono Oto Tomare!'],
    ['In This Corner of the World', 'Kono Sekai no Katasumi ni']
);

describe('groupSearchResults', () => {
    it('keeps the anime of the search together, also a season that only has the other title, and the rest apart', () => {
        expect(placesOf('Konosuba', KONOSUBA)).toEqual({ matching: [1, 2, 3, 4], others: [5, 6, 7] });
    });

    it('gives back every result as it was, in the order of the source, with none lost', () => {
        const { matching, others } = groupSearchResults('Konosuba', KONOSUBA);
        expect([...matching, ...others]).toEqual(KONOSUBA);
    });

    it.each<[string, string, AnimeSearchResult[], number[], number[]]>([
        ['the words in any order, whatever the accents and the case', 'stone DR', listOf('Dr. STONE', 'Dr. STONE: STONE WARS', "JoJo's Bizarre Adventure: STONE OCEAN", 'Dr. Slump'), [1, 2], [3, 4]],
        ['words of the title left out', 'Classroom of Elite', listOf('Classroom of the Elite', 'Assassination Classroom'), [1], [2]],
        ['a word that is not finished', 'froz fri', listOf(['Frieren: Beyond the Frozen Journey', 'Sousou no Frieren'], 'Fruits Basket'), [1], [2]],
        ['the other title', 'shingeki', listOf(['Attack on Titan', 'Shingeki no Kyojin'], 'Shinigami Bocchan'), [1], [2]],
        ['words written together or apart', 'deathnote', listOf('DEATH NOTE', 'Death Parade'), [1], [2]],
        ['an apostrophe left out', 'jojos', listOf('JoJo’s Bizarre Adventure', 'Joshiraku'), [1], [2]]
    ])('matches %s', (_case, query, results, matching, others) => {
        expect(placesOf(query, results)).toEqual({ matching, others });
    });

    it.each<[string, string, AnimeSearchResult[]]>([
        ['nothing matches, like a name with a mistake', 'konosba', KONOSUBA],
        ['the source put first one that it knows by another name', 'aot', listOf('Attack on Titan', 'Aoto no Hi')],
        ['the name is in another alphabet', 'この素晴らしい', KONOSUBA],
        ['there are no letters in the search', '!!', KONOSUBA],
        ['everything matches', 'stone', listOf('Dr. STONE', 'Stone Age')],
        ['there are no results', 'naruto', []]
    ])('shows everything together when %s', (_case, query, results) => {
        expect(groupSearchResults(query, results)).toEqual({ matching: results, others: [] });
    });

    it('does not take a word in the middle of another one, nor a series by one word', () => {
        expect(placesOf('one', listOf('One', 'Clone Wars', 'Gone'))).toEqual({ matching: [1], others: [2, 3] });
        expect(placesOf('your lie', listOf(['Your Lie', 'Kimi'], 'Kimi ni Todoke'))).toEqual({ matching: [1], others: [2] });
    });
});
