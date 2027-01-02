import type { FamilyError } from "@destack/error";
import { DatabaseError } from "../error/error.ts";
import { type Comparable, COMPARISONS, Condition, type JsonCondition } from "./condition.ts";
import { Predicate } from "./predicate.ts";
import type { Row } from "../table/row.ts";

/** The comparison operators of a restriction, longest first so `<=` reads before `<`. */
const COMPARATORS = ["<=", ">=", "!=", "=", "<", ">", ":"] as const;

/** The words a filter reserves for combining restrictions. */
const KEYWORDS: ReadonlySet<string> = new Set(["AND", "OR", "NOT"]);

/** A comparison operator of a restriction. */
type Comparator = (typeof COMPARATORS)[number];

/** The condition key of each ordering comparison. */
const ORDERINGS = { "<": "lt", "<=": "lte", ">": "gt", ">=": "gte" } as const;

/** The key of a filter on a field without a value, such as `no:assignee`. */
const EMPTY = "no";

/** The key of a filter on a field with a value, such as `has:assignee`. */
const PRESENT = "has";

/** The comparisons with an opposite, which a minus writes. */
const OPPOSITES = [
    ["ne", "eq"],
    ["notIn", "in"],
    ["notIlike", "ilike"],
] as const;

/** The separator of a range's two values, such as `estimate:2..5`. */
const RANGE = "..";

/** A date with a time of day, whose colons are no comparators. */
const ISO_TIME = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?/uy;

/** A restriction without spaces, such as `cost:12`, unlike a title or a web address. */
const COMPACT = /^[\p{L}_][\p{L}\p{N}_-]*(?:[<>!]?=|[<>:])(?!\/\/)\S/u;

/** The keys of a field's comparisons, beside the names of its relation's fields. */
const OPERATORS = new Set<string>([
    ...COMPARISONS,
    "in",
    "notIn",
    "has",
    "like",
    "ilike",
    "notLike",
    "notIlike",
    "startsWith",
    "endsWith",
    "characters",
    "length",
    "isNull",
    "isNotNull",
    "AND",
    "OR",
    "NOT",
]);

/** A token of a filter: a word, a quoted text, an operator or a parenthesis. */
type Token =
    | { readonly kind: "word"; readonly text: string; readonly start: number }
    | {
          readonly kind: "text";
          readonly text: string;
          /** The text between its wildcards. */
          readonly runs: readonly string[];
          readonly start: number;
      }
    | { readonly kind: "comparator"; readonly text: Comparator; readonly start: number }
    | { readonly kind: "open" | "close" | "minus" | "comma"; readonly start: number };

/** How one word of a filter stands for a condition. */
export interface FilterWords {
    /** Find the condition of a word. */
    readonly read: (word: string) => JsonCondition | undefined;
    /** Find the word of a condition. */
    readonly write: (condition: JsonCondition) => string | undefined;
}

/** How a filter reads its fields and values. */
export interface FilterOptions {
    /** The fields a filter may use, any when absent. */
    readonly fields?: ReadonlySet<string>;
    /** The path of the field each alias reads, in lower case, such as `due-date` for `due`. */
    readonly aliases?: ReadonlyMap<string, readonly string[]>;
    /** Whether the caller resolves names such as `@me`. */
    readonly isNamed?: boolean;
    /** Whether a dotted name walks relations, by default, or is one field like an attribute. */
    readonly isRelational?: boolean;
    /** The fields a dotted name reads one key of, like an AIP-160 map, such as JSON columns. */
    readonly maps?: ReadonlySet<string>;
    /** The relations a value compares by its related object's identifier, as `parent = page-1`. */
    readonly references?: ReadonlySet<string>;
    /** The text fields, whose `:` finds text inside, every field when absent. */
    readonly texts?: ReadonlySet<string>;
    /** The named comparisons of each field, such as `this-week`. */
    readonly comparisons?: ReadonlyMap<string, ReadonlyMap<string, JsonCondition>>;
    /** The words of each reference that stand for conditions. */
    readonly words?: ReadonlyMap<string, FilterWords>;
    /** Whether free words search the rows' text, refused when absent. */
    readonly isSearched?: boolean;
}

/** Filters in AIP-160's filter language with SQL's precedence and short forms, as conditions. */
export const Filter = {
    /** Read a filter into a condition. */
    parse(filter: string, options: FilterOptions = {}): JsonCondition {
        return new FilterReader(tokenize(filter), filter, options).read();
    },

    /** Write a condition as a filter, in its short forms where they fit. */
    format(condition: JsonCondition, options: FilterOptions = {}): string {
        return new FilterWriter(options).write(condition);
    },

    /** Read a filter over plain rows, such as attribute maps, into a match deciding like SQL. */
    compile(
        filter: string,
        options: Omit<FilterOptions, "isRelational"> = {},
    ): (row: Row) => boolean {
        // name every restriction's whole name as a field
        const condition = Filter.parse(filter, { ...options, isRelational: false });
        const match = Predicate.compile(Condition.resolve(condition, namesOf(condition)));

        return (row) => Predicate.matches(match, row);
    },

    /** Report whether a word is written as a restriction of any field, such as `cost:12`. */
    isCompact(word: string): boolean {
        return COMPACT.test(word);
    },

    /** Report whether a word restricts one of the lower-case fields, such as `Status = backlog`. */
    isRestriction(word: string, fields: ReadonlySet<string>): boolean {
        // find the first comparator
        const indexes = COMPARATORS.map((comparator) => word.indexOf(comparator));
        const at = Math.min(...indexes.filter((index) => index > 0));
        if (at === Infinity) {
            return false;
        }

        // read the field before it
        const name = word.slice(0, at).trim().toLowerCase().split(".")[0] ?? "";

        return name === EMPTY || name === PRESENT || fields.has(name);
    },
};

/** A reader of one filter's tokens, binding NOT, then AND, then OR. */
class FilterReader {
    /** The filter's tokens. */
    readonly #tokens: readonly Token[];
    /** The filter's text, for refusals. */
    readonly #filter: string;
    /** How the filter reads fields and values. */
    readonly #options: FilterOptions;
    /** The next token's position. */
    #position = 0;

    /** Read a filter's tokens. */
    constructor(tokens: readonly Token[], filter: string, options: FilterOptions) {
        this.#tokens = tokens;
        this.#filter = filter;
        this.#options = options;
    }

    /** Read the whole filter, refusing tokens after its expression. */
    read(): JsonCondition {
        // match every row without a term
        if (this.#tokens.length === 0) {
            return {};
        }

        // read the expression and require the end
        const condition = this.#expression();
        const rest = this.#tokens[this.#position];
        if (rest !== undefined) {
            throw this.#refuse("expected AND, OR or the end", rest.start);
        }

        return condition;
    }

    /** Read conjunctions joined by `OR`. */
    #expression(): JsonCondition {
        // read each conjunction after an OR
        const conjunctions = [this.#conjunction()];
        while (this.#isWord("OR")) {
            this.#position++;
            conjunctions.push(this.#conjunction());
        }

        // return a single conjunction as it is
        const [only] = conjunctions;

        return conjunctions.length === 1 && only !== undefined ? only : { OR: conjunctions };
    }

    /** Read terms joined by `AND` or adjacent, which must all match. */
    #conjunction(): JsonCondition {
        // read each term after an AND or beside the previous one
        const read = [this.#term()];
        while (this.#isWord("AND") || this.#startsTerm()) {
            if (this.#isWord("AND")) {
                this.#position++;
            }
            read.push(this.#term());
        }

        // join the free words into one search
        const words = read.flatMap((term) => (isSearch(term) ? [term.SEARCH] : []));
        const first = read.findIndex(isSearch);
        const terms = read.flatMap((term, index): JsonCondition[] =>
            index === first ? [{ SEARCH: words.join(" ") }] : isSearch(term) ? [] : [term],
        );

        // return a single term as it is
        const [only] = terms;

        return terms.length === 1 && only !== undefined ? only : { AND: terms };
    }

    /** Read a negated term, a parenthesized expression or a restriction. */
    #term(): JsonCondition {
        // negate the next term
        const token = this.#tokens[this.#position];
        if (token?.kind === "minus" || this.#isWord("NOT")) {
            this.#position++;

            const term = this.#term();

            return this.#options.isNamed === true ? { NOT: term } : negate(term);
        }

        // read a parenthesized expression
        if (token?.kind === "open") {
            this.#position++;
            const grouped = this.#expression();
            if (this.#tokens[this.#position]?.kind !== "close") {
                throw this.#refuse("expected )", this.#offset());
            }
            this.#position++;

            return grouped;
        }

        return this.#restriction();
    }

    /** Read a restriction: free words, a field's presence, or a field, its comparator and value. */
    #restriction(): JsonCondition {
        // read free words as a search
        const token = this.#tokens[this.#position];
        const next = this.#tokens[this.#position + 1];
        if (
            this.#options.isSearched === true &&
            (token?.kind === "text" ||
                (token?.kind === "word" &&
                    this.#keyword(this.#position) === undefined &&
                    next?.kind !== "comparator"))
        ) {
            this.#position++;

            return { SEARCH: token.text };
        }
        // read a field without a value, or with any value
        else if (
            token?.kind === "word" &&
            (token.text === EMPTY || token.text === PRESENT) &&
            next?.kind === "comparator" &&
            next.text === ":"
        ) {
            this.#position += 2;
            const presence = token.text === EMPTY ? { isNull: true } : { isNotNull: true };

            const name = this.#tokens[this.#position];
            const path = this.#field();
            const isReference =
                name?.kind === "word" && this.#options.references?.has(name.text) === true;

            return nest(isReference ? path.slice(0, -1) : path, presence);
        }

        // read the field and its comparator
        const field = token;
        const path = this.#field();
        const comparator = this.#tokens[this.#position];
        if (comparator?.kind !== "comparator") {
            throw this.#refuse(`expected a comparison after ${path.join(".")}`, this.#offset());
        }
        this.#position++;

        // read the values after a colon
        if (comparator.text === ":") {
            const words = this.#conditions(field?.kind === "word" ? field.text : "");

            return words ?? nest(path, this.#values(path));
        }

        // read one value
        const runs = runsOf(this.#tokens[this.#position]);
        const value = this.#value();
        if (value === null && comparator.text !== "=" && comparator.text !== "!=") {
            throw this.#refuse("null compares only with = or !=", comparator.start);
        }

        return nest(path, compare(comparator.text, value, runs));
    }

    /** Read a field's name as the relations it walks, refusing one the filter does not take. */
    #field(): readonly string[] {
        // read the field's path
        const field = this.#tokens[this.#position];
        if (
            field?.kind !== "word" ||
            this.#keyword(this.#position) !== undefined ||
            field.text.startsWith("@")
        ) {
            throw this.#refuse("expected a field", field?.start ?? this.#filter.length);
        }
        const alias = this.#options.aliases?.get(field.text.toLowerCase());
        if (alias !== undefined) {
            this.#position++;

            return alias;
        }
        const path = this.#path(field.text);
        const isRelational = this.#options.isRelational !== false;
        const segments = isRelational ? field.text.split(".") : path;
        const [name] = segments;

        // refuse an empty segment or a field the caller does not take
        if (
            name === undefined ||
            segments.some((segment) => segment === "") ||
            (this.#options.fields !== undefined && !this.#options.fields.has(name))
        ) {
            throw this.#refuse(`unknown field ${field.text}`, field.start);
        }
        this.#position++;

        return path;
    }

    /** Read the words of a reference as conditions. */
    #conditions(name: string): JsonCondition | undefined {
        // read each word between commas
        const words = this.#options.words?.get(name);
        const start = this.#position;
        const texts = words === undefined ? [] : [this.#text()];
        while (texts.length > 0 && this.#isSeparator(false)) {
            this.#position++;
            texts.push(this.#text());
        }

        // compare with each word or identifier
        const read = texts.map((text) => (text === undefined ? undefined : words?.read(text)));
        if (read.some(isPresent)) {
            const conditions = texts.flatMap((id, index): JsonCondition[] => {
                const condition = read[index] ?? (id === undefined ? undefined : { id });

                return condition === undefined ? [] : [condition];
            });
            const [only] = conditions;

            return Condition.json({
                [name]: conditions.length === 1 && only !== undefined ? only : { in: conditions },
            });
        }

        // read identifiers alone from the first again
        this.#position = start;

        return undefined;
    }

    /** Read the next token as text. */
    #text(): string | undefined {
        const token = this.#tokens[this.#position];
        this.#position++;

        return token?.kind === "word" || token?.kind === "text" ? token.text : undefined;
    }

    /** Read what follows a field's colon: an ordering, a range, or values any of which match. */
    #values(path: readonly string[]): Comparable | JsonCondition {
        // read a named comparison
        const token = this.#tokens[this.#position];
        const named =
            token?.kind === "word"
                ? this.#options.comparisons?.get(path.join("."))?.get(token.text)
                : undefined;
        if (named !== undefined) {
            this.#position++;

            return named;
        }
        // compare by order
        else if (
            token?.kind === "comparator" &&
            token.text !== "=" &&
            token.text !== "!=" &&
            token.text !== ":"
        ) {
            this.#position++;
            const value = this.#value();
            if (value === null) {
                throw this.#refuse("null compares only with = or !=", token.start);
            }

            return { [ORDERINGS[token.text]]: value };
        }
        // compare by a range of two values
        else if (token?.kind === "word" && token.text.includes(RANGE)) {
            this.#position++;
            const bounds = token.text.split(RANGE).map((word) => this.#literal(word));
            const [low, high] = bounds;
            if (bounds.length !== 2 || low === undefined || low === null || !isPresent(high)) {
                throw this.#refuse("expected a range of two values", token.start);
            }

            return { gte: low, lte: high };
        }

        // read the values between commas, or between OR in parentheses, null alone as no value
        const isGrouped = token?.kind === "open";
        this.#position += isGrouped ? 1 : 0;
        const values = [this.#value()];
        while (this.#isSeparator(isGrouped)) {
            this.#position++;
            values.push(this.#value());
        }
        if (isGrouped && this.#tokens[this.#position]?.kind !== "close") {
            throw this.#refuse("expected OR or )", this.#offset());
        }
        this.#position += isGrouped ? 1 : 0;
        const present = values.filter(isPresent);
        if (values.length === 1 && present.length === 0) {
            return { isNull: true };
        } else if (present.length < values.length) {
            throw this.#refuse("null compares only with = or !=", token?.start ?? 0);
        }

        // find text inside a text field
        const [only] = present;
        if (this.#options.texts?.has(path.join(".")) ?? true) {
            const matches = present.map((value) => ({ ilike: `%${escape(String(value))}%` }));
            const [match] = matches;

            return matches.length === 1 && match !== undefined ? match : { OR: matches };
        }
        // match one of the values of another field
        else {
            return present.length === 1 && only !== undefined ? only : { in: present };
        }
    }

    /** Report whether the next token separates two values: a comma, or OR in parentheses. */
    #isSeparator(isGrouped: boolean): boolean {
        const token = this.#tokens[this.#position];

        return (
            token?.kind === "comma" ||
            (isGrouped && token?.kind === "word" && token.text.toUpperCase() === "OR")
        );
    }

    /** Split a field's name into the relations it walks, keeping a map's key with the map. */
    #path(name: string): readonly string[] {
        // read a name whole without relations, or as a map and its key
        const path = name.split(".");
        const [head] = path;
        const isWhole =
            this.#options.isRelational === false ||
            (head !== undefined && path.length === 2 && this.#options.maps?.has(head) === true);

        // read a whole name as one field
        if (isWhole) {
            return [name];
        }
        // compare a reference by its object's identifier
        else if (this.#options.references?.has(name) === true) {
            return [name, "id"];
        }
        // walk each relation of a dotted name
        else {
            return path;
        }
    }

    /** Read a restriction's value: quoted text, a named value, null, boolean, number or word. */
    #value(): Comparable | null {
        // read the literal
        const token = this.#tokens[this.#position];
        if (token?.kind !== "word" && token?.kind !== "text") {
            throw this.#refuse("expected a value", token?.start ?? this.#filter.length);
        }
        this.#position++;

        return token.kind === "text" ? token.text : this.#literal(token.text, token.start);
    }

    /** Read a word as a named value, null, a boolean, a number or text. */
    #literal(word: string, start = 0): Comparable | null {
        // read a named value
        if (word.startsWith("@")) {
            if (this.#options.isNamed !== true) {
                throw this.#refuse(`unknown value ${word}`, start);
            }

            return word;
        }
        // read null, a boolean and a number
        else if (word === "null") {
            return null;
        } else if (word === "true" || word === "false") {
            return word === "true";
        } else if (/^-?\d+(\.\d+)?$/u.test(word)) {
            return Number(word);
        }

        return word;
    }

    /** Report whether the next token is a keyword. */
    #isWord(keyword: string): boolean {
        return this.#keyword(this.#position) === keyword;
    }

    /** Read the keyword at a position, in lower case only before a restriction. */
    #keyword(position: number): string | undefined {
        // read a capital keyword anywhere
        const token = this.#tokens[position];
        const keyword = token?.kind === "word" ? token.text.toUpperCase() : "";
        if (token?.kind !== "word" || !KEYWORDS.has(keyword)) {
            return undefined;
        } else if (token.text === keyword) {
            return keyword;
        }

        // keep the lower-case word of a search, such as salt and pepper
        const next = this.#tokens[position + 1];
        const isJoining =
            keyword !== "NOT" &&
            (this.#tokens[position - 1]?.kind === "close" ||
                this.#tokens[position - 2]?.kind === "comparator");
        const isRestricting =
            isJoining ||
            next?.kind === "open" ||
            next?.kind === "minus" ||
            this.#tokens[position + 2]?.kind === "comparator" ||
            this.#keyword(position + 1) !== undefined;

        return isRestricting && next?.kind !== "comparator" ? keyword : undefined;
    }

    /** Report whether the next token starts another term of a conjunction. */
    #startsTerm(): boolean {
        const token = this.#tokens[this.#position];

        return (
            token !== undefined &&
            (token.kind === "open" ||
                token.kind === "minus" ||
                token.kind === "text" ||
                (token.kind === "word" &&
                    [undefined, "NOT"].includes(this.#keyword(this.#position))))
        );
    }

    /** Read the next token's offset, the filter's end past its last. */
    #offset(): number {
        return this.#tokens[this.#position]?.start ?? this.#filter.length;
    }

    /** Refuse a filter at an offset. */
    #refuse(reason: string, offset: number): FamilyError<"QUERY_INVALID"> {
        return DatabaseError.of(
            "QUERY_INVALID",
            `filter '${this.#filter}' is invalid: '${reason}' at ${offset}`,
        );
    }
}

/** A writer of conditions as filters, in the short forms where they fit. */
class FilterWriter {
    /** How the filter reads fields and values. */
    readonly #options: FilterOptions;

    /** Create a writer of filters a reader with the same options reads back. */
    constructor(options: FilterOptions) {
        this.#options = options;
    }

    /** Write a condition, each entry of which must match. */
    write(condition: JsonCondition): string {
        // group an alternative beside other entries
        const entries = Object.entries(condition);

        return entries
            .map(([name, entry]) => {
                const written = this.#entry(name, entry);

                return name === "OR" && entries.length > 1 ? `(${written})` : written;
            })
            .join(" ");
    }

    /** Write one entry of a condition: a combination, a search or a field. */
    #entry(name: string, entry: unknown): string {
        // write every condition, grouping alternatives
        if (name === "AND") {
            return conditionsOf(entry)
                .map((each) => this.#group(each))
                .join(" ");
        }
        // write any condition
        else if (name === "OR") {
            return conditionsOf(entry)
                .map((each) => this.write(each))
                .join(" OR ");
        }
        // write the negation
        else if (name === "NOT" && Condition.is(entry)) {
            return `-${this.#group(entry)}`;
        }
        // write the searched words
        else if (name === "SEARCH" && typeof entry === "string") {
            const words = entry.split(" ");

            return words.every((word) => /^\S+$/u.test(word))
                ? words.map((word) => this.#literal(word)).join(" ")
                : this.#literal(entry);
        }

        return this.#field([name], entry);
    }

    /** Write a condition as one term, in parentheses unless it is one entry. */
    #group(condition: JsonCondition): string {
        // keep a single field, search or negation as it is
        const names = Object.keys(condition);
        const isSingle = names.length === 1 && names[0] !== "AND" && names[0] !== "OR";

        return isSingle ? this.write(condition) : `(${this.write(condition)})`;
    }

    /** Write a field's comparisons, or its relation's fields. */
    #field(path: readonly string[], entry: unknown): string {
        // write equality to a value
        const name = path.join(".");
        const isText = this.#options.texts?.has(name) ?? true;
        if (isComparable(entry)) {
            return isText ? this.#equality(name, "=", entry) : `${name}:${this.#literal(entry)}`;
        }
        // refuse anything else than comparisons and relations
        else if (!isObject(entry)) {
            throw this.#refuse(entry);
        }

        // write a named or negated comparison
        const named = this.#named(name, entry) ?? this.#words(name, entry);
        const negated = complementOf(entry);
        if (named !== undefined) {
            return `${name}:${named}`;
        } else if (negated !== undefined) {
            return `-${this.#field(path, negated)}`;
        }

        // write a range, then each comparison or relation's field
        const keys = Object.keys(entry);
        const { gte, lte } = entry;
        if (keys.length === 2 && isComparable(gte) && isComparable(lte)) {
            return `${name}:${this.#literal(gte)}${RANGE}${this.#literal(lte)}`;
        }

        return keys
            .map((key) =>
                OPERATORS.has(key)
                    ? this.#comparison(path, key, entry[key], isText)
                    : this.#field(this.#relation(path, key), entry[key]),
            )
            .join(" ");
    }

    /** Find the name of a field's comparison. */
    #named(field: string, entry: Readonly<Record<string, unknown>>): string | undefined {
        const written = JSON.stringify(entry);
        const comparisons = [...(this.#options.comparisons?.get(field) ?? [])];

        return comparisons.find(([, each]) => JSON.stringify(each) === written)?.[0];
    }

    /** Write the conditions of a reference as words. */
    #words(field: string, entry: Readonly<Record<string, unknown>>): string | undefined {
        // take one or several conditions
        const words = this.#options.words?.get(field);
        const { in: list, ...others } = entry;
        const isList = Array.isArray(list) && Object.keys(others).length === 0;
        const conditions: readonly unknown[] = isList ? list : [entry];

        // write each as its word
        const written = conditions.map((each) =>
            Condition.is(each) ? (words?.write(each) ?? idOf(each)) : undefined,
        );

        return words !== undefined && written.every(isPresent)
            ? written.map((word) => this.#literal(word)).join(",")
            : undefined;
    }

    /** Write one comparison of a field. */
    #comparison(path: readonly string[], key: string, value: unknown, isText: boolean): string {
        // read the comparison's operator, text found inside, and values
        const name = path.join(".");
        const ordering = Object.entries(ORDERINGS).find(([, each]) => each === key)?.[0];
        const contained = isText ? containedOf(value) : undefined;
        const values = Array.isArray(value) && value.every(isComparable) ? value : undefined;

        // compare by equality, difference or order
        if ((key === "eq" || key === "ne") && isComparable(value)) {
            return this.#equality(name, key === "eq" ? "=" : "!=", value);
        } else if (ordering !== undefined && isComparable(value)) {
            return `${name}:${ordering}${this.#literal(value)}`;
        }
        // find text inside, or match a pattern
        else if (key === "ilike" && contained !== undefined) {
            return `${name}:${this.#literal(contained)}`;
        } else if ((key === "like" || key === "notLike") && typeof value === "string") {
            const negation = key === "like" ? "" : "-";

            return `${negation}${name} = ${this.#pattern(value)}`;
        } else if ((key === "startsWith" || key === "endsWith") && typeof value === "string") {
            return `${name} = ${this.#runs(key === "startsWith" ? [value, ""] : ["", value])}`;
        }
        // match one of some values, or none of them
        else if ((key === "in" || key === "notIn") && values !== undefined && !isText) {
            const negation = key === "in" ? "" : "-";

            return `${negation}${name}:${values.map((each) => this.#literal(each)).join(",")}`;
        }
        // match a missing or present value
        else if (key === "isNull" || key === "isNotNull") {
            return `${key === "isNull" ? EMPTY : PRESENT}:${name}`;
        }
        // match any comparison, every one, or the negation
        else if (key === "OR" && Array.isArray(value)) {
            return this.#alternatives(path, value, isText);
        } else if (key === "AND" && Array.isArray(value)) {
            return value.map((each) => this.#field(path, each)).join(" ");
        } else if (key === "NOT") {
            return `-(${this.#field(path, value)})`;
        }
        // refuse any other comparison
        else {
            throw this.#refuse({ [key]: value });
        }
    }

    /** Write a field's equality or difference. */
    #equality(name: string, comparator: "=" | "!=", value: Comparable): string {
        const written = typeof value === "string" ? this.#runs([value]) : this.#literal(value);

        return `${name} ${comparator} ${written}`;
    }

    /** Write a field's alternatives: texts found inside as a list, else joined by OR. */
    #alternatives(path: readonly string[], value: readonly unknown[], isText: boolean): string {
        // write texts found inside as one list
        const contained = value.map((each) =>
            isObject(each) && Object.keys(each).length === 1 && isText
                ? containedOf(each["ilike"])
                : undefined,
        );
        const name = path.join(".");
        if (contained.every((each) => each !== undefined)) {
            return `${name}:${contained.map((each) => this.#literal(each)).join(",")}`;
        }

        return `(${value.map((each) => this.#field(path, each)).join(" OR ")})`;
    }

    /** Extend a field's path by a relation's field, a reference reading its identifier. */
    #relation(path: readonly string[], key: string): readonly string[] {
        return key === "id" && this.#options.references?.has(path.join(".")) === true
            ? path
            : [...path, key];
    }

    /** Write a pattern of whole runs as a value with wildcards, refusing one-character ones. */
    #pattern(pattern: string): string {
        // split at unescaped percent signs, refusing an unescaped underscore
        const runs = pattern.split(/(?<!\\)%/u);
        if (runs.some((run) => /(?<!\\)_/u.test(run))) {
            throw this.#refuse({ like: pattern });
        }

        return this.#runs(runs.map(unescape));
    }

    /** Write the runs of a text with wildcards between them. */
    #runs(runs: readonly string[]): string {
        // write plain runs without quotes
        const word = this.#literal(runs.join("*"));
        if (!runs.some((run) => run.includes("*"))) {
            return word;
        }

        return `"${runs.map((run) => run.replaceAll(/["\\*]/gu, (character) => `\\${character}`)).join("*")}"`;
    }

    /** Write a value as a word, or as quoted text where a word would read otherwise. */
    #literal(value: Comparable): string {
        // write numbers and booleans as they are
        if (typeof value !== "string") {
            return String(value);
        }

        // quote text that reads as another token, a keyword or another value
        const isWord =
            /^[^\s(),"'<>=!:@-][^\s(),"'<>=!:]*$/u.test(value) &&
            !value.includes(RANGE) &&
            !KEYWORDS.has(value.toUpperCase()) &&
            !["null", "true", "false"].includes(value) &&
            !/^-?\d+(\.\d+)?$/u.test(value);

        return isWord ? value : `"${value.replaceAll(/["\\]/gu, (character) => `\\${character}`)}"`;
    }

    /** Refuse a condition a filter cannot write. */
    #refuse(entry: unknown): FamilyError<"QUERY_INVALID"> {
        return DatabaseError.of(
            "QUERY_INVALID",
            `condition ${JSON.stringify(entry)} is invalid: a filter cannot write it`,
        );
    }
}

/** Split a filter into tokens, refusing an unclosed text. */
function tokenize(filter: string): Token[] {
    // read one token at a time
    const tokens: Token[] = [];
    let index = 0;
    while (index < filter.length) {
        const character = filter.charAt(index);
        const comparator = comparatorAt(filter, index);

        // skip whitespace
        if (/\s/u.test(character)) {
            index++;
        }
        // read parentheses, commas and a leading minus
        else if (character === "(" || character === ")") {
            tokens.push({ kind: character === "(" ? "open" : "close", start: index });
            index++;
        } else if (character === ",") {
            tokens.push({ kind: "comma", start: index });
            index++;
        } else if (character === "-" && !/\d/u.test(filter[index + 1] ?? "")) {
            tokens.push({ kind: "minus", start: index });
            index++;
        }
        // read a text in double or single quotes with backslash escapes
        else if (character === '"' || character === "'") {
            const start = index;
            const runs = [""];
            index++;
            while (index < filter.length && filter[index] !== character) {
                // start a run after each wildcard
                if (filter[index] === "*") {
                    runs.push("");
                } else {
                    index += filter[index] === "\\" ? 1 : 0;
                    runs.push((runs.pop() ?? "") + filter.charAt(index));
                }
                index++;
            }
            if (index >= filter.length) {
                throw DatabaseError.of(
                    "QUERY_INVALID",
                    `filter '${filter}' is invalid: unclosed text at ${start}`,
                );
            }
            tokens.push({ kind: "text", text: runs.join("*"), runs, start });
            index++;
        }
        // read a comparator
        else if (comparator !== undefined) {
            tokens.push({ kind: "comparator", text: comparator, start: index });
            index += filter.startsWith("==", index) ? 2 : comparator.length;
        }
        // read a leading exclamation mark as a minus
        else if (character === "!") {
            tokens.push({ kind: "minus", start: index });
            index++;
        }
        // read a word up to whitespace, a parenthesis, a comma, a quote or a comparator
        else {
            const start = index;
            let timeEnd = index;
            while (
                index < filter.length &&
                !/[\s(),"']/u.test(filter.charAt(index)) &&
                (comparatorAt(filter, index) === undefined || index < timeEnd)
            ) {
                // take the colons of a time whole
                timeEnd = Math.max(timeEnd, index + timeAt(filter, index));
                index++;
            }
            tokens.push({ kind: "word", text: filter.slice(start, index), start });
        }
    }

    return tokens;
}

/** Read the runs of a text between its wildcards. */
function runsOf(token: Token | undefined): readonly string[] {
    return token?.kind === "text"
        ? token.runs
        : token?.kind === "word"
          ? token.text.split("*")
          : [];
}

/** Negate a term, so rows without a value match too. */
function negate(term: JsonCondition): JsonCondition {
    // negate a single field in place
    const [[name, entry] = [], ...others] = Object.entries(term);
    if (name === undefined || others.length > 0 || ["AND", "OR", "NOT", "SEARCH"].includes(name)) {
        return { NOT: term };
    } else if (isComparable(entry)) {
        return { [name]: { OR: [{ ne: entry }, { isNull: true }] } };
    }

    // negate a comparison with its opposite
    const [[key, value] = [], ...rest] = isObject(entry) ? Object.entries(entry) : [];
    const opposite = OPPOSITES.find(([, one]) => one === key)?.[0];
    if (opposite !== undefined && value !== undefined && rest.length === 0) {
        return { [name]: Condition.json({ OR: [{ [opposite]: value }, { isNull: true }] }) };
    } else if (key === "id" && rest.length === 0 && Condition.is(entry)) {
        return Condition.json({ [name]: negate(entry) });
    }

    return { NOT: term };
}

/** Read the comparison that a negated one negates. */
function complementOf(entry: Readonly<Record<string, unknown>>): unknown {
    // take the alternative beside a missing value
    const either = Object.keys(entry).length === 1 ? entry["OR"] : undefined;
    const [first, second, ...others] = Array.isArray(either) ? either.filter(isObject) : [];
    const [[key, value] = [], ...rest] = Object.entries(first ?? {});
    const isEither =
        second !== undefined &&
        others.length === 0 &&
        rest.length === 0 &&
        Object.keys(second).length === 1 &&
        second["isNull"] === true;
    const opposite = isEither ? OPPOSITES.find(([one]) => one === key)?.[1] : undefined;

    return opposite === undefined ? undefined : opposite === "eq" ? value : { [opposite]: value };
}

/** Compare a field with a value. */
function compare(
    comparator: Exclude<Comparator, ":">,
    value: Comparable | JsonCondition | null,
    runs: readonly string[],
): Comparable | JsonCondition {
    // match a missing value, or a present one
    if (value === null) {
        return comparator === "=" ? { isNull: true } : { isNotNull: true };
    }

    // match a pattern for an equality with wildcards
    if (
        (comparator === "=" || comparator === "!=") &&
        typeof value === "string" &&
        runs.length > 1
    ) {
        // match the start or the end of a text
        const [first, last, ...others] = runs;
        if (comparator === "=" && others.length === 0 && last === "" && first !== "") {
            return { startsWith: first ?? "" };
        } else if (comparator === "=" && others.length === 0 && first === "" && last !== "") {
            return { endsWith: last ?? "" };
        }
        const pattern = runs.map(escape).join("%");

        return comparator === "=" ? { like: pattern } : { notLike: pattern };
    }

    // compare by equality or order
    if (comparator === "=") {
        return value;
    } else if (comparator === "!=") {
        return { ne: value };
    }

    return { [ORDERINGS[comparator]]: value };
}

/** Escape a pattern's `%`, `_` and `\`. */
function escape(text: string): string {
    return text.replaceAll(/[\\%_]/gu, (character) => `\\${character}`);
}

/** Nest a field's comparison under the relations in its path. */
function nest(path: readonly string[], entry: Comparable | JsonCondition): JsonCondition {
    const [name, ...rest] = path;
    if (name === undefined) {
        throw DatabaseError.of("QUERY_INVALID", "filter restriction is invalid: missing field");
    }

    return { [name]: rest.length === 0 ? entry : nest(rest, entry) };
}

/** Collect the field names a condition compares, inside its combinations. */
function namesOf(condition: JsonCondition): Set<string> {
    const names = new Set<string>();
    for (const [name, entry] of Object.entries(condition)) {
        // descend into combinations and leave the other names
        if (name === "AND" || name === "OR" || name === "NOT") {
            const combined = Array.isArray(entry) ? entry : [entry];
            for (const each of combined.filter(Condition.is)) {
                namesOf(each).forEach((found) => names.add(found));
            }
        } else {
            names.add(name);
        }
    }

    return names;
}

/** Read the comparator starting at an offset, absent for none. */
function comparatorAt(filter: string, index: number): Comparator | undefined {
    return COMPARATORS.find((comparator) => filter.startsWith(comparator, index));
}

/** Read the length of an ISO 8601 time at an index of a filter, 0 for none. */
function timeAt(filter: string, index: number): number {
    ISO_TIME.lastIndex = index;

    return ISO_TIME.exec(filter)?.[0].length ?? 0;
}

/** Report whether a condition is only a search. */
function isSearch(condition: JsonCondition): condition is { readonly SEARCH: string } {
    return Object.keys(condition).length === 1 && typeof condition["SEARCH"] === "string";
}

/** Read the identifier of a condition on nothing else. */
function idOf({ id, ...others }: JsonCondition): string | undefined {
    return typeof id === "string" && Object.keys(others).length === 0 ? id : undefined;
}

/** Report whether a literal is present. */
function isPresent<Value>(value: Value | null | undefined): value is Value {
    return value !== null && value !== undefined;
}

/** Report whether a value is a scalar a condition compares. */
function isComparable(value: unknown): value is Comparable {
    return typeof value === "string" || typeof value === "number" || typeof value === "boolean";
}

/** Report whether a value is an object of entries. */
function isObject(value: unknown): value is Readonly<Record<string, unknown>> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Read a combination's conditions, refusing anything else. */
function conditionsOf(entry: unknown): readonly JsonCondition[] {
    const conditions = Array.isArray(entry) ? entry.filter(Condition.is) : [];
    if (!Array.isArray(entry) || conditions.length < entry.length) {
        throw DatabaseError.of("QUERY_INVALID", "condition is invalid: expected conditions");
    }

    return conditions;
}

/** Read the text a pattern finds anywhere inside, none for another pattern. */
function containedOf(pattern: unknown): string | undefined {
    // take the run between a leading and a trailing percent sign
    const inner = typeof pattern === "string" ? /^%(?<inner>.*)%$/su.exec(pattern) : null;
    const text = inner?.groups?.["inner"];

    return text === undefined || /(?<!\\)[%_]/u.test(text) ? undefined : unescape(text);
}

/** Read an escaped run of a pattern as its text. */
function unescape(run: string): string {
    return run.replaceAll(/\\(?<character>.)/gsu, "$<character>");
}
