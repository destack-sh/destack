import { DatabaseError, Filter, type FilterOptions, type JsonCondition } from "@destack/db";
import type { Localization } from "@destack/locale";
import { type Choice, FilterField } from "@destack/object";
import type { JsonValue } from "@destack/schema";
import type { ObjectFilterState } from "./state.ts";

/** A term, with the spaces inside quotes and parentheses. */
const TERMS = /(?:"[^"]*"?|\([^)]*\)?|[^\s"(])+/gu;

/** A term on a field, such as `-estimate:>3`. */
const TERM = /^(?<key>-?[A-Za-z][\w.]*:)(?<operator>>=|<=|>|<)?(?<values>.*)$/su;

/** The separator of the two values of a range, such as `estimate:2..5`. */
const RANGE = "..";

/** The keys that ask for a value, such as `no:assignee`. */
const PRESENCE: ReadonlySet<string> = new Set(["no", "has"]);

/** A term of a filter's text on a field. */
interface FieldTerm {
    /** The field's name. */
    readonly name: string;
    /** The key with its minus and colon. */
    readonly key: string;
    /** The operator before the values, empty for none. */
    readonly operator: string;
    /** The separator between the values. */
    readonly separator: string;
    /** The values as written. */
    readonly values: readonly string[];
}

/** A span of a filter's text and what it reads as. */
export interface ObjectFilterToken {
    /** What it reads as: a field's key, an operator, a value, free text, or nothing it knows. */
    readonly kind: "key" | "operator" | "value" | "text" | "invalid";
    /** Where it starts in the text. */
    readonly start: number;
    /** Where it ends in the text. */
    readonly end: number;
}

/** The tokens and the condition of a text. */
export interface ObjectFilterReading {
    /** The tokens, in order. */
    readonly tokens: readonly ObjectFilterToken[];
    /** The condition. */
    readonly where: JsonCondition;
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

/** A filter as text, such as `status:todo -project:"Spring launch"`. */
export class ObjectFilterText {
    /** The filter it reads and writes. */
    readonly state: ObjectFilterState;
    /** The language of the titles. */
    readonly locale: Localization;

    /** Create the text form of a filter. */
    constructor(state: ObjectFilterState, locale: Localization) {
        this.state = state;
        this.locale = locale;
    }

    /** Write the filter's condition as text. */
    print(): string {
        const text = Filter.format(this.state.where(), this.#options());

        return [...text.matchAll(TERMS)].map(([term]) => this.#print(term)).join(" ");
    }

    /** Read the tokens and the condition of a text. */
    read(text: string): ObjectFilterReading {
        // read each term with the values of its titles
        const terms = [...text.matchAll(TERMS)].map(({ 0: term, index }) => {
            const resolved = this.#resolve(term);

            return { term, index, resolved, where: this.#parse(resolved) };
        });
        const tokens = terms.flatMap(({ term, index, where }) =>
            this.#tokens(term, where !== undefined).map((token) => ({
                ...token,
                start: token.start + index,
                end: token.end + index,
            })),
        );

        // read the text, or only the valid terms
        const whole = terms.every(({ resolved }) => resolved !== undefined)
            ? this.#parse(terms.map(({ resolved }) => resolved).join(" "))
            : undefined;
        const valid = terms.filter(({ where }) => where !== undefined);

        return {
            tokens,
            where: whole ?? this.#parse(valid.map(({ resolved }) => resolved).join(" ")) ?? {},
        };
    }

    /** List what completes the word at the caret: a field's key, or a value of its key. */
    complete(text: string, caret: number): ObjectFilterCompletion {
        // find the term the caret is in
        const term = [...text.matchAll(TERMS)].find(
            ({ 0: word, index }) => index <= caret && caret <= index + word.length,
        );
        const start = term?.index ?? caret;
        const end = start + (term?.[0].length ?? 0);
        const word = text.slice(start, caret);
        const field = termOf(word);

        // offer the keys that start like the word
        if (field === undefined) {
            const negation = word.startsWith("-") ? "-" : "";
            const typed = word.slice(negation.length).toLowerCase();
            const choices = this.#fields()
                .filter(({ value, title }) =>
                    [value, title].some((name) => name.toLowerCase().startsWith(typed)),
                )
                .map((choice) => ({ ...choice, text: `${negation}${choice.value}:` }));

            return { start, end, choices };
        }

        // offer the values that start like the last one
        const typed = unquote(field.values.at(-1) ?? "").toLowerCase();
        const offered = PRESENCE.has(field.name)
            ? this.#fields()
            : this.state.suggestions(field.name, this.locale);
        const choices = offered
            .filter(({ title }) => title.toLowerCase().startsWith(typed))
            .map((choice) => {
                const value = this.#print(`${field.name}:${literal(choice.value)}`).slice(
                    field.name.length + 1,
                );

                return {
                    ...choice,
                    text: write({ ...field, values: [...field.values.slice(0, -1), value] }),
                };
            });

        return { start, end, choices };
    }

    /** List the fields as choices. */
    #fields(): readonly { readonly value: string; readonly title: string }[] {
        return this.state
            .filters()
            .map(({ input }) => ({ value: input.name, title: input.title(this.locale) }));
    }

    /** Read how the engine reads the filter's fields. */
    #options(): FilterOptions {
        const inputs = this.state.filters().map(({ input }) => input);

        return {
            ...FilterField.options(inputs),
            fields: new Set(inputs.map(({ name }) => name)),
            isSearched: this.state.textFilter() !== undefined,
        };
    }

    /** Read a text as a condition, undefined when invalid. */
    #parse(text: string | undefined): JsonCondition | undefined {
        try {
            return text === undefined ? undefined : Filter.parse(text, this.#options());
        } catch (error) {
            if (DatabaseError.is(error, "QUERY_INVALID")) {
                return undefined;
            }
            throw error;
        }
    }

    /** Replace the titles in a term by their values. */
    #resolve(term: string): string | undefined {
        // keep free text and a field's presence as written
        const field = termOf(term);
        if (field === undefined || PRESENCE.has(field.name)) {
            return term;
        }

        // find each value by its title or itself
        const kind = this.state.filter(field.name)?.input.type.kind;
        const choices = this.state.suggestions(field.name, this.locale);
        const values = field.values.map((written) => {
            // match a choice by either
            const typed = unquote(written).toLowerCase();
            const choice = choices.find(
                ({ value, title }) =>
                    title.toLowerCase() === typed ||
                    unquote(literal(value)).toLowerCase() === typed,
            );
            if (choice !== undefined) {
                return literal(choice.value);
            }

            // keep another value as written where the field takes any
            const isRefused =
                kind === "choice" ||
                kind === "boolean" ||
                (kind === "number" && Number.isNaN(Number(typed)));

            return isRefused ? undefined : written;
        });

        return values.every((value) => value !== undefined)
            ? write({ ...field, values })
            : undefined;
    }

    /** Replace the values in a term by their titles. */
    #print(term: string): string {
        // keep the values of other fields
        const field = termOf(term);
        const kind = field && this.state.filter(field.name)?.input.type.kind;
        if (field === undefined || (kind !== "object" && kind !== "person")) {
            return term;
        }

        // replace each identifier by its title
        const choices = this.state.choices(field.name, this.locale);
        const values = field.values.map((value) => {
            const choice = choices.find((each) => each.value === unquote(value));

            return choice === undefined ? value : literal(choice.title);
        });

        return write({ ...field, values });
    }

    /** Split a term into tokens. */
    #tokens(term: string, isValid: boolean): readonly ObjectFilterToken[] {
        // mark free text whole
        const field = termOf(term);
        const end = term.length;
        if (field === undefined) {
            return [{ kind: "text", start: 0, end }];
        }

        // mark a known key without a value as valid
        const isOpen = field.values.join("") === "" && this.state.filter(field.name) !== undefined;
        const kindOf = (kind: ObjectFilterToken["kind"]) =>
            isValid || isOpen ? kind : ("invalid" as const);
        const operatorStart = field.key.length;
        const valueStart = operatorStart + field.operator.length;

        return [
            { kind: kindOf("key"), start: 0, end: operatorStart },
            ...(field.operator === ""
                ? []
                : [{ kind: kindOf("operator"), start: operatorStart, end: valueStart }]),
            { kind: kindOf("value"), start: valueStart, end },
        ];
    }
}

/** Read a term on a field, undefined for free text. */
function termOf(term: string): FieldTerm | undefined {
    // read the key
    const { key, operator = "", values = "" } = TERM.exec(term)?.groups ?? {};
    if (key === undefined) {
        return undefined;
    }

    // split the values
    const separator = !values.includes('"') && values.includes(RANGE) ? RANGE : ",";
    const list =
        separator === RANGE ? values.split(RANGE) : values.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/u);

    return { name: key.replace(/^-/u, "").slice(0, -1), key, operator, separator, values: list };
}

/** Write a term on a field. */
function write({ key, operator, separator, values }: FieldTerm): string {
    return `${key}${operator}${values.join(separator)}`;
}

/** Read a value without its quotes and escapes. */
function unquote(value: string): string {
    return value
        .replace(/^"/u, "")
        .replace(/(?<!\\)"$/u, "")
        .replace(/\\(.)/gu, "$1");
}

/** Write a value as one word, or quoted. */
function literal(value: JsonValue): string {
    if (typeof value !== "string") {
        return JSON.stringify(value);
    }

    return /^[\p{L}][\p{L}\d_-]*$/u.test(value) ? value : `"${value.replace(/["\\*]/gu, "\\$&")}"`;
}
