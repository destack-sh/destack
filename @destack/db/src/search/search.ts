import { DatabaseError } from "../error/error.ts";
import type { Term } from "./fulltext.ts";
import { type FoldedText, Tokenizer } from "./tokenizer.ts";

/** The most words someone searches for, a long sentence. */
const MAX_WORDS = 32;

/** The characters of an excerpt, two lines of a list. */
export const EXCERPT_LENGTH = 132;

/** A stretch of a line an excerpt is cut from, to a space where there is one. */
const STRETCH = /.{1,400}(?:\s|$)|.{1,400}/gu;

/** What ends a line of a text: a line break. */
const LINE_END = /\n+/u;

/** The character for an inline node in a line, U+FFFC. */
const NODE = "\ufffc";

/** The lengths from which a word may have one typo, and two, as Algolia allows them. */
const TYPOS = [4, 8];

/** How well texts match, from a text that is the search to words somewhere inside them. */
export const SEARCH_SCORE = {
    /** The whole title. */
    whole: 10,
    /** The title's opening. */
    opening: 8,
    /** Words of the title. */
    words: 6,
    /** The starts of the title's words. */
    starts: 4,
    /** The starts of words across the texts. */
    across: 2,
    /** Characters inside the texts. */
    inside: 1,
} as const;

/** How much less a match of another text than the title scores. */
export const SEARCH_LATER = 1;

/** A match's place in a text: its first character, and the one after its last. */
export type SearchRange = readonly [start: number, end: number];

/** Matches quoted phrases inside a search string. */
const QUOTED_PHRASE = /"([^"]+)"/gu;

/** A passage of a text, and the index of its first inline node. */
export interface Excerpt {
    /** The passage, an inline node in it as U+FFFC. */
    readonly text: string;
    /** The index of the passage's first inline node among the text's. */
    readonly firstNode: number;
}

/** Join a line with the lines after it, up to a length. */
function joinLines(line: string, after: readonly string[], length: number): string {
    let text = line;
    for (const next of after) {
        if (text.length >= length) {
            break;
        }
        text = `${text} ${next.replace(/\s+/gu, " ").trim()}`.trimEnd();
    }

    return text;
}

/** The passages of texts, cut for showing where a search found an object. */
export const Excerpt = {
    /** Cut the passage at a text's start, from its first words on, undefined for none. */
    start(text: string, length: number = EXCERPT_LENGTH): Excerpt | undefined {
        // find the first line with words, counting the nodes before it
        let nodes = 0;
        const lines = text.split(LINE_END);
        for (const [index, raw] of lines.entries()) {
            const own = raw.replace(/\s+/gu, " ").trim();
            const isEmpty = own.replaceAll(NODE, "").trim() === "";

            // cut a line with words, and those after it, at a space within the length
            if (!isEmpty) {
                const line = joinLines(own, lines.slice(index + 1), length + 1);
                const last = line.slice(0, length).lastIndexOf(" ");
                const end =
                    line.length <= length || last === -1 ? Math.min(length, line.length) : last;
                const ending = end >= line.length ? "" : "…";

                return { text: `${line.slice(0, end)}${ending}`, firstNode: nodes };
            }
            // count the nodes of a line without words
            else {
                nodes += own.split(NODE).length - 1;
            }
        }

        return undefined;
    },
};

/** What someone searches for, matched alike in SQLite, PostgreSQL and memory. */
export class Search {
    /** The words, folded. */
    readonly words: readonly string[];
    /** Quoted multi-word phrases, each as folded adjacent words. */
    readonly phrases: readonly (readonly string[])[];
    /** The tokens each match needs, a word's last character left out after its pairs. */
    readonly tokens: readonly string[];

    /** Search for some folded words and optional quoted phrases. */
    constructor(words: readonly string[], phrases: readonly (readonly string[])[] = []) {
        this.words = words;
        this.phrases = phrases;
        this.tokens = words.flatMap((word) => {
            const pairs = Tokenizer.pairs(word);

            return pairs.length > 1 ? pairs.slice(0, -1) : pairs;
        });
    }

    /** Read a search from what someone typed: its words and phrases, none for blank text. */
    static of(text: string): Search {
        return new Search(Tokenizer.words(text).slice(0, MAX_WORDS), extractPhrases(text));
    }

    /** Read a condition's search, refusing one of no words or of too many. */
    static parse(text: string): Search {
        // count its words
        const words = Tokenizer.words(text);
        const { length } = words;
        if (length === 0 || length > MAX_WORDS) {
            throw DatabaseError.of(
                "QUERY_INVALID",
                `search '${text}' is invalid: has ${length} words, not 1 to ${MAX_WORDS}`,
            );
        }

        return new Search(words, extractPhrases(text));
    }

    /** Whether it has no words, so every text matches. */
    get isEmpty(): boolean {
        return this.words.length === 0;
    }

    /** Report whether each token starts a word and every quoted phrase appears contiguously. */
    isIn(texts: readonly string[]): boolean {
        const line = texts.map((text) => Tokenizer.line(text)).join("");
        if (!this.tokens.every((token) => line.includes(startOf(token)))) {
            return false;
        }

        return this.matchesPhrases(texts);
    }

    /** Report whether every quoted phrase appears as contiguous words in at least one text. */
    matchesPhrases(texts: readonly string[]): boolean {
        if (this.phrases.length === 0) {
            return true;
        }
        const lines = texts.map((text) => Tokenizer.line(text));

        return this.phrases.every((phrase) => {
            const needle = ` ${phrase.join(" ")}`;

            return lines.some((line) => line.includes(needle));
        });
    }

    /** Score how well texts match, the title first, undefined where a word is nowhere in them. */
    score(texts: readonly string[]): number | undefined {
        // leave out texts without the tokens anywhere, before taking their words apart
        const folded = texts.map((text) => Tokenizer.fold(text));
        if (!this.tokens.every((token) => folded.some((text) => text.includes(token)))) {
            return undefined;
        }

        // match the starts of words, else the words inside the texts
        if (this.isIn(texts)) {
            return this.relevance(texts);
        }
        const isInside = this.words.every((word) => folded.some((text) => text.includes(word)));

        return isInside ? SEARCH_SCORE.inside : undefined;
    }

    /** Score how well the best of the texts of a row that matches does, the title first. */
    relevance(texts: readonly string[]): number {
        const scores = texts.map((text, index) =>
            Math.max(0, this.#scoreOf(text) - (index === 0 ? 0 : SEARCH_LATER)),
        );

        return Math.max(SEARCH_SCORE.across, ...scores);
    }

    /**
     * List the items whose texts match, the best first, equal ones in their order.
     *
     * An item's first text is its name, and a match of its words comes before one of its keywords.
     */
    rank<Item>(items: readonly Item[], textsOf: (item: Item) => readonly string[]): Item[] {
        // leave them in order without words
        if (this.isEmpty) {
            return [...items];
        }

        // score each match by its name, then by all its texts
        const matched = items.flatMap((item) => {
            // read its texts, the name first
            const texts = textsOf(item);
            const score = this.score(texts);
            const named = this.#scoreOf(texts[0] ?? "");

            return score === undefined ? [] : [{ item, named, score }];
        });

        // put the best first
        return matched
            .toSorted((one, other) => other.named - one.named || other.score - one.score)
            .map(({ item }) => item);
    }

    /** List the places of a text's words that a word starts, else those all words are inside. */
    ranges(text: string): readonly SearchRange[] {
        // find every word at the start of one, or a character of a script without spaces
        const located = Tokenizer.located(text);
        const starts = Array.from(located.text.matchAll(START), ({ index }) => index);
        const found = this.words.flatMap((word) =>
            starts
                .filter((start) => located.text.startsWith(word, start))
                .map((start) => rangeOf(located, start, word.length)),
        );
        if (found.length > 0) {
            return joined(found);
        }

        // else find them all inside
        const inside = this.words.map((word) => [located.text.indexOf(word), word.length] as const);

        return inside.some(([start]) => start === -1)
            ? []
            : joined(inside.map(([start, length]) => rangeOf(located, start, length)));
    }

    /** Choose the word of an index someone most likely meant, undefined for none close. */
    static closest(word: string, terms: readonly Term[], isLast: boolean): string | undefined {
        // keep a word the index has, or whose start it has
        if (terms.some(({ term }) => term.startsWith(word))) {
            return word;
        }

        return Search.near(word, terms, isLast)[0];
    }

    /** List the words of an index someone may have meant: fewest typos first, then most rows. */
    static near(word: string, terms: readonly Term[], isLast: boolean): string[] {
        // compare the start of a term with a last word
        const allowed = TYPOS.filter((length) => word.length >= length).length;
        const near = terms.flatMap(({ term, rows }) => {
            const typos = typosOf(word, term, isLast);

            return typos <= allowed ? [{ term, rows, typos }] : [];
        });

        return near
            .toSorted(
                (one, other) =>
                    one.typos - other.typos ||
                    other.rows - one.rows ||
                    (one.term < other.term ? -1 : 1),
            )
            .map(({ term }) => term);
    }

    /** Cut the passage around the first match of a text, undefined for none. */
    excerpt(text: string, length: number = EXCERPT_LENGTH): Excerpt | undefined {
        // count the nodes before each stretch
        const stretches: Excerpt[] = [];
        let nodes = 0;
        for (const line of text.split(LINE_END)) {
            for (const stretch of line.replace(/\s+/gu, " ").trim().match(STRETCH) ?? []) {
                stretches.push({ text: stretch, firstNode: nodes });
                nodes += stretch.split(NODE).length - 1;
            }
        }

        // take the first of the stretches with the most tokens, each quick to fold
        const counts = stretches.map((stretch) => {
            const folded = Tokenizer.line(stretch.text);

            return this.tokens.filter((token) => folded.includes(startOf(token))).length;
        });
        const most = Math.max(0, ...counts);
        const index = counts.indexOf(most);
        const stretch = most === 0 ? undefined : stretches[index];
        const matched = stretch?.text.trim();
        const [first] = matched === undefined ? [] : this.ranges(matched);
        if (stretch === undefined || matched === undefined || first === undefined) {
            return undefined;
        }

        // join a short line with the lines after it
        const after = stretches.slice(index + 1).map((each) => each.text);
        const line = joinLines(matched, after, first[1] + length);

        // start some words before the match, and end at a space
        const from = Math.max(0, first[0] - Math.floor(length / 3));
        const space = line.slice(from, first[0]).indexOf(" ");
        const start = from === 0 || space === -1 ? from : from + space + 1;
        const full = start + length;
        const last = line.slice(first[1], full).lastIndexOf(" ");
        const end = full >= line.length || last === -1 ? full : first[1] + last;

        // count the nodes before the cut
        const passage = `${start === 0 ? "" : "…"}${line.slice(start, end)}${end >= line.length ? "" : "…"}`;
        const skipped = line.slice(0, start).split(NODE).length - 1;

        return { text: passage, firstNode: stretch.firstNode + skipped };
    }

    /** Score how well one text matches alone, 0 where a token starts none of its words. */
    #scoreOf(text: string): number {
        // compare the words in order, then each token with any
        const line = Tokenizer.line(text);
        const opening = ` ${this.words.join(" ")}`;
        if (line === `${opening} `) {
            return SEARCH_SCORE.whole;
        } else if (line.startsWith(opening)) {
            return SEARCH_SCORE.opening;
        } else if (this.tokens.every((token) => line.includes(wholeOf(token)))) {
            return SEARCH_SCORE.words;
        }

        return this.tokens.every((token) => line.includes(startOf(token)))
            ? SEARCH_SCORE.starts
            : 0;
    }
}

/** Write a token as it starts a word of a line, a pair as it is in one. */
export function startOf(token: string): string {
    return Tokenizer.isUnspaced(token) ? token : ` ${token}`;
}

/** Write a token as it is a word of a line, a pair as it is in one. */
export function wholeOf(token: string): string {
    return Tokenizer.isUnspaced(token) ? token : ` ${token} `;
}

/** The starts of words in a folded text, and each character of a script without spaces. */
const START = new RegExp(
    `[${Tokenizer.unspaced}]|(?<![${Tokenizer.letter}])[${Tokenizer.letter}]|(?<=[${Tokenizer.unspaced}])[${Tokenizer.letter}]`,
    "gu",
);

/** Read the place of some folded characters in their text, with the accents after them. */
function rangeOf({ places }: FoldedText, start: number, length: number): SearchRange {
    // end before the next character of the text folded to others
    const last = places[start + length - 1];
    let end = start + length;
    while (end < places.length && places[end] === last) {
        end += 1;
    }

    return [places[start] ?? 0, places[end] ?? places.at(-1) ?? 0];
}

/** Join ranges that overlap, in order. */
function joined(ranges: readonly SearchRange[]): SearchRange[] {
    const apart: SearchRange[] = [];
    for (const [start, end] of ranges.toSorted(([one], [other]) => one - other)) {
        // grow the last range, or begin another
        const last = apart.at(-1);
        if (last !== undefined && start < last[1]) {
            apart[apart.length - 1] = [last[0], Math.max(last[1], end)];
        } else {
            apart.push([start, end]);
        }
    }

    return apart;
}

/** Count the typos from a word to a term: letters left out, added, changed or swapped. */
function typosOf(word: string, term: string, isStart: boolean): number {
    // leave out terms whose lengths alone differ by more than two typos
    if (word.length - term.length > 2 || (!isStart && term.length - word.length > 2)) {
        return Infinity;
    }

    // count row by row, as Damerau and Levenshtein do
    const width = Math.min(term.length, word.length + 2);
    let beforeLast: number[] = [];
    let last = Array.from({ length: width + 1 }, (_, column) => column);
    for (let row = 1; row <= word.length; row += 1) {
        const counts = [row];
        for (let column = 1; column <= width; column += 1) {
            const isSame = word[row - 1] === term[column - 1];
            const isSwapped =
                row > 1 &&
                column > 1 &&
                word[row - 1] === term[column - 2] &&
                word[row - 2] === term[column - 1];
            counts.push(
                Math.min(
                    (last[column] ?? Infinity) + 1,
                    (counts[column - 1] ?? Infinity) + 1,
                    (last[column - 1] ?? Infinity) + (isSame ? 0 : 1),
                    isSwapped ? (beforeLast[column - 2] ?? Infinity) + 1 : Infinity,
                ),
            );
        }
        beforeLast = last;
        last = counts;
    }

    // compare with the whole term, or with the start of it nearest the word
    return isStart ? Math.min(...last) : (last[width] ?? Infinity);
}

/** Extract quoted multi-word phrases as folded word arrays. */
function extractPhrases(text: string): (readonly string[])[] {
    const phrases: (readonly string[])[] = [];
    for (const match of text.matchAll(QUOTED_PHRASE)) {
        const inner = match[1];
        if (inner === undefined) {
            continue;
        }
        const words = Tokenizer.words(inner);
        if (words.length >= 2) {
            phrases.push(words);
        }
    }

    return phrases;
}
