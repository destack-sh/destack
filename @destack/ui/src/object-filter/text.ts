import type { Localization } from "@destack/locale";
import { type Choice, Comparison } from "@destack/object";
import type { JsonValue } from "@destack/schema";
import type {
    ObjectFilterState,
    ObjectFilterEntry,
    ObjectFilterRule,
    ObjectFilterSet,
} from "./state.ts";

/** The words of a filter's text: a key and its values, maybe negated, or free text. */
const WORDS =
    /(?<negation>-)?(?<key>[A-Za-z][\w.]*):(?<values>(?:"[^"]*"?|[^\s"])*)|"[^"]*"?|\S+/gu;

/** The comparisons each operator before a value writes, by the names fields give them. */
const OPERATORS: readonly { readonly operator: string; readonly names: readonly string[] }[] = [
    { operator: ">=", names: ["least", "since"] },
    { operator: "<=", names: ["most", "until"] },
    { operator: ">", names: ["above", "after"] },
    { operator: "<", names: ["below", "before"] },
];

/** The separator of the two values of a range, such as `estimate:2..5`. */
const RANGE = "..";

/** The key of a filter on a field without a value, such as `no:assignee`. */
const EMPTY = "no";

/** The key of a filter on a field with a value, such as `has:assignee`. */
const PRESENT = "has";

/** A span of a filter's text and what it reads as. */
export interface ObjectFilterToken {
    /** What it reads as: a field's key, an operator, a value, free text, or nothing it knows. */
    readonly kind: "key" | "operator" | "value" | "text" | "invalid";
    /** Where it starts in the text. */
    readonly start: number;
    /** Where it ends in the text. */
    readonly end: number;
}

/** A filter's text as read: its tokens, and its conditions, with those text does not write. */
export interface ObjectFilterReading {
    /** The tokens, in order. */
    readonly tokens: readonly ObjectFilterToken[];
    /** The conditions. */
    readonly root: ObjectFilterSet;
}

/** What completes the word at the caret: the span it replaces, and the choices. */
export interface ObjectFilterCompletion {
    /** Where the replaced word starts. */
    readonly start: number;
    /** Where the replaced word ends. */
    readonly end: number;
    /** The choices, each with the text it writes. */
    readonly choices: readonly (Choice & { readonly text: string })[];
}

/** A filter written as text, such as `status:todo,started -priority:low estimate:>3`. */
export class ObjectFilterText {
    /** The filter it reads and writes. */
    readonly state: ObjectFilterState;
    /** The language its values are read and written in. */
    readonly locale: Localization;

    /** Create the text form of a filter. */
    constructor(state: ObjectFilterState, locale: Localization) {
        this.state = state;
        this.locale = locale;
    }

    /** Print the filter's conditions on fields as text, leaving out those text does not write. */
    print(): string {
        return this.state
            .root()
            .items.flatMap((item) => (item.kind === "rule" ? [this.#printRule(item)] : []))
            .filter((word) => word !== undefined)
            .join(" ");
    }

    /** Read text as the filter's conditions, its sets and others left as they are. */
    read(text: string): ObjectFilterReading {
        // read each word as a rule, and the free text as one search
        const tokens: ObjectFilterToken[] = [];
        const rules: ObjectFilterRule[] = [];
        const free: string[] = [];
        for (const match of text.matchAll(WORDS)) {
            const start = match.index;
            const groups = match.groups ?? {};
            const key = groups["key"];

            // a key and its values
            if (key !== undefined) {
                const read = this.#readWord(
                    key,
                    groups["negation"] === "-",
                    groups["values"] ?? "",
                );
                const keyStart = start + (groups["negation"] === "-" ? 1 : 0);
                const operatorStart = keyStart + key.length + 1;
                const operator = operatorOf(groups["values"] ?? "");
                const valueStart = operatorStart + (operator?.operator.length ?? 0);

                // mark the key, the operator before the value, then the value
                const isRead = read !== undefined;
                tokens.push(
                    { kind: isRead ? "key" : "invalid", start, end: operatorStart },
                    ...(operator === undefined
                        ? []
                        : [
                              {
                                  kind: isRead ? ("operator" as const) : ("invalid" as const),
                                  start: operatorStart,
                                  end: valueStart,
                              },
                          ]),
                    {
                        kind: isRead ? "value" : "invalid",
                        start: valueStart,
                        end: start + match[0].length,
                    },
                );
                if (read !== undefined) {
                    rules.push(read);
                }
            }
            // free text
            else {
                free.push(unquote(match[0]));
                tokens.push({ kind: "text", start, end: start + match[0].length });
            }
        }

        // search the free text as the type searches its objects
        const searched = this.#search(free.join(" "));
        const others = this.state.root().items.filter((item) => item.kind !== "rule");
        const items: ObjectFilterEntry[] = [
            ...others,
            ...rules,
            ...(searched === undefined ? [] : [searched]),
        ];

        return { tokens, root: { ...this.state.root(), match: "AND", items } };
    }

    /** List what completes the word at the caret: a field's key, or a value of its key. */
    complete(text: string, caret: number): ObjectFilterCompletion {
        // find the word the caret is in
        const before = text.slice(0, caret);
        const start = before.search(/\S*$/u);
        const end = caret + (/^\S*/u.exec(text.slice(caret))?.[0].length ?? 0);
        const word = text.slice(start, caret);
        const colon = word.indexOf(":");

        // offer the keys that start like the word, without a colon yet
        if (colon === -1) {
            const negation = word.startsWith("-") ? "-" : "";
            const typed = word.slice(negation.length).toLowerCase();
            const choices = this.state
                .filters()
                .map((filter) => filter.input)
                .filter(
                    (input) =>
                        input.name.toLowerCase().startsWith(typed) ||
                        input.title(this.locale).toLowerCase().startsWith(typed),
                )
                .map((input) => ({
                    value: input.name,
                    title: input.title(this.locale),
                    text: `${negation}${input.name}:`,
                }));

            return { start, end, choices };
        }

        // offer the values of the key that start like the last value typed
        const prefix = word.slice(0, colon + 1);
        const name = prefix.replace(/^-/u, "").slice(0, -1);
        const values = word.slice(colon + 1).split(",");
        const typed = unquote(values.at(-1) ?? "").toLowerCase();
        const written = values.slice(0, -1).join(",");
        const field = name === EMPTY || name === PRESENT ? undefined : name;
        const choices =
            field === undefined
                ? this.state.filters().map((filter) => ({
                      value: filter.input.name,
                      title: filter.input.title(this.locale),
                  }))
                : this.state.suggestions(field, this.locale);

        return {
            start,
            end,
            choices: choices
                .filter((choice) => choice.title.toLowerCase().startsWith(typed))
                .map((choice) => ({
                    ...choice,
                    text: `${prefix}${written === "" ? "" : `${written},`}${quote(this.#printValue(field, choice.value))}`,
                })),
        };
    }

    /** Print a rule as a word, none for a comparison text does not write. */
    #printRule(rule: ObjectFilterRule): string | undefined {
        // read the comparison the rule takes beside the field's first
        const comparisons = this.state.comparisons(rule.field);
        const [first] = comparisons;
        const values = rule.values.map((value) => quote(this.#printValue(rule.field, value)));
        const operator = OPERATORS.find(({ names }) => names.includes(rule.comparison));

        // searched text, as the free words it came from
        if (rule.comparison === Comparison.search.name) {
            return rule.values.filter((value) => typeof value === "string").join(" ");
        }
        // the first comparison, or its negation
        else if (rule.comparison === first?.name || rule.comparison === `${first?.name}-not`) {
            const negation = rule.comparison === first?.name ? "" : "-";

            return `${negation}${rule.field}:${values.join(",")}`;
        }
        // an operator before one value
        else if (operator !== undefined) {
            return `${rule.field}:${operator.operator}${values.join("")}`;
        }
        // a range
        else if (rule.comparison === "between") {
            return `${rule.field}:${values.join(RANGE)}`;
        }
        // no value, or any value
        else if (rule.comparison === "is-empty" || rule.comparison === "is-present") {
            return `${rule.comparison === "is-empty" ? EMPTY : PRESENT}:${rule.field}`;
        }

        return undefined;
    }

    /** Print a value of a field: an object by its title, anything else as it is. */
    #printValue(field: string | undefined, value: JsonValue): string {
        const kind = field === undefined ? undefined : this.state.filter(field)?.input.type.kind;
        const choice =
            field === undefined || (kind !== "object" && kind !== "person")
                ? undefined
                : this.state.choices(field, this.locale).find((each) => each.value === value);

        return choice?.title ?? (typeof value === "string" ? value : JSON.stringify(value));
    }

    /** Read a key and its values as a rule, none for a word that reads as no rule. */
    #readWord(key: string, isNegated: boolean, written: string): ObjectFilterRule | undefined {
        // read a field without a value, or with any value
        if (key === EMPTY || key === PRESENT) {
            const comparison = key === EMPTY ? "is-empty" : "is-present";

            return this.#rule(written, comparison, []);
        }

        // read the comparison the operator, the range or the negation picks, else the field's first
        const comparisons = this.state.comparisons(key);
        const [first] = comparisons;
        const operator = operatorOf(written);
        const isRange = written.includes(RANGE);
        const comparison =
            operator !== undefined
                ? comparisons.find((each) => operator.names.includes(each.name))
                : isRange
                  ? comparisons.find((each) => each.name === "between")
                  : isNegated
                    ? comparisons.find((each) => each.name === `${first?.name}-not`)
                    : first;
        if (comparison === undefined) {
            return undefined;
        }

        // read its values, refusing one the field does not take, and none without any yet
        const rest = written.slice(operator?.operator.length ?? 0);
        const words = rest === "" ? [] : isRange ? rest.split(RANGE) : splitValues(rest);
        const values = words.map((word) => this.#readValue(key, unquote(word)));

        return values.includes(undefined)
            ? undefined
            : this.#rule(
                  key,
                  comparison.name,
                  values.filter((value) => value !== undefined),
              );
    }

    /** Read a value of a field: a choice by its value or its title, a number, or the text. */
    #readValue(field: string, word: string): JsonValue | undefined {
        // match a choice the field offers, by value or by title
        const kind = this.state.filter(field)?.input.type.kind;
        const lowered = word.toLowerCase();
        const choice = this.state
            .suggestions(field, this.locale)
            .find(
                (each) =>
                    (typeof each.value === "string" && each.value.toLowerCase() === lowered) ||
                    each.title.toLowerCase() === lowered,
            );

        // a choice found, a number, an object by its identifier, else the text
        if (choice !== undefined) {
            return choice.value;
        } else if (kind === "number") {
            const number = Number(word);

            return word === "" || Number.isNaN(number) ? undefined : number;
        } else if (kind === "choice" || kind === "boolean") {
            return undefined;
        }

        return word === "" ? undefined : word;
    }

    /** Build a rule whose comparison writes its values, or one without values yet. */
    #rule(field: string, name: string, values: readonly JsonValue[]): ObjectFilterRule | undefined {
        // find the comparison by its name
        const comparison: Comparison | undefined = this.state
            .comparisons(field)
            .find((each) => each.name === name);

        // refuse values it does not write, keeping a rule without values yet, as the bar does
        const isWritten = values.length === 0 || comparison?.write(values) !== undefined;
        if (comparison === undefined || !isWritten) {
            return undefined;
        }

        return { id: this.state.next(), kind: "rule", field, comparison: name, values };
    }

    /** Build the rule searching free text as the type searches, none without either. */
    #search(text: string): ObjectFilterRule | undefined {
        const filter = this.state.textFilter();

        return filter === undefined || text === ""
            ? undefined
            : this.#rule(filter.input.name, Comparison.search.name, [text]);
    }
}

/** Find the operator a key's values start with, none for a plain value. */
function operatorOf(written: string): (typeof OPERATORS)[number] | undefined {
    return OPERATORS.find((each) => written.startsWith(each.operator));
}

/** Split a key's values at commas outside quotes. */
function splitValues(written: string): string[] {
    return [...written.matchAll(/(?:"[^"]*"?|[^,"])+/gu)].map((match) => match[0]);
}

/** Read a word without its quotes. */
function unquote(word: string): string {
    return word.replace(/^"/u, "").replace(/"$/u, "");
}

/** Write a value as a word, quoted where it has spaces, commas or quotes. */
function quote(value: string): string {
    return /[\s,"]/u.test(value) ? `"${value.replaceAll('"', "")}"` : value;
}
