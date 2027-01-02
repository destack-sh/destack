import { Condition, type JsonCondition, Now, type NowScale } from "@destack/db";
import { type Localization, type Message, t } from "@destack/locale";
import type { JsonValue } from "@destack/schema";
import { ObjectTypeReference } from "@destack/sync";
import type { ValueType } from "../presentation/value.ts";

/** The comparisons of one field, as a condition has them. */
export type FieldComparison = Exclude<JsonCondition[string], readonly JsonCondition[]>;

/** What a person compares a field with: nothing, one value, several, or two ends. */
export type ComparisonArity = "none" | "one" | "many" | "range" | "span";

/** A span of time relative to now. */
export interface TimeSpan {
    /** The name a filter keeps it by. */
    readonly name: string;
    /** What it is called. */
    readonly title: Message;
    /** The time it counts from: now, or the start of today or of this week. */
    readonly unit: "now" | "day" | "week";
    /** The days from there to its start, null for all the time before its end. */
    readonly start: number | null;
    /** The days from there to its end. */
    readonly end: number;
}

/** A day, in milliseconds. */
const DAY = 86_400_000;

/** The spans of time a person filters by. */
export const TIME_SPANS: readonly TimeSpan[] = [
    { name: "today", title: t.context("option")`today`, unit: "day", start: 0, end: 1 },
    { name: "yesterday", title: t.context("option")`yesterday`, unit: "day", start: -1, end: 0 },
    { name: "tomorrow", title: t.context("option")`tomorrow`, unit: "day", start: 1, end: 2 },
    { name: "this-week", title: t.context("option")`this week`, unit: "week", start: 0, end: 7 },
    { name: "last-week", title: t.context("option")`last week`, unit: "week", start: -7, end: 0 },
    { name: "next-week", title: t.context("option")`next week`, unit: "week", start: 7, end: 14 },
    { name: "last-7-days", title: t`the last 7 days`, unit: "day", start: -6, end: 1 },
    { name: "next-7-days", title: t`the next 7 days`, unit: "day", start: 0, end: 8 },
    { name: "last-30-days", title: t`the last 30 days`, unit: "day", start: -29, end: 1 },
    { name: "next-30-days", title: t`the next 30 days`, unit: "day", start: 0, end: 31 },
    { name: "past", title: t.context("option")`in the past`, unit: "now", start: null, end: 0 },
];

/** How a field compares with what a person gives. */
export interface Comparison {
    /** The name a filter keeps it by. */
    readonly name: string;
    /** What it compares with. */
    readonly arity: ComparisonArity;
    /** Say how it compares with some values, such as "is" with one and "is any of" with more. */
    readonly title: (locale: Localization, count: number) => string;
    /** Write the comparison with some values, undefined while they are incomplete. */
    readonly write: (values: readonly JsonValue[]) => FieldComparison | undefined;
    /** Read the values of a comparison it writes, undefined for another's. */
    readonly read: (comparison: FieldComparison) => readonly JsonValue[] | undefined;
}

/** A scalar a condition compares with. */
type Scalar = string | number | boolean;

/** Report whether a value is one a condition compares with. */
function isScalar(value: unknown): value is Scalar {
    return typeof value === "string" || typeof value === "number" || typeof value === "boolean";
}

/** Read a comparison's entries, none for a plain value. */
function entriesOf(comparison: FieldComparison): Readonly<Record<string, unknown>> {
    return Condition.is(comparison) ? comparison : {};
}

/** Read the only entry of a comparison, undefined where it has others. */
function only(comparison: FieldComparison, name: string): unknown {
    const entries = entriesOf(comparison);

    return Object.keys(entries).length === 1 ? entries[name] : undefined;
}

/** Compare with one value, or with several at once. */
function matching(
    name: string,
    title: Comparison["title"],
    single: "eq" | "ne",
    several: "in" | "notIn",
): Comparison {
    return {
        name,
        arity: "many",
        title,
        write: (values) => {
            // compare with the value itself, or with a list of several
            const scalars = values.filter(isScalar);
            const [first] = scalars;
            if (first === undefined) {
                return undefined;
            }

            return scalars.length > 1
                ? { [several]: scalars }
                : single === "eq"
                  ? first
                  : { [single]: first };
        },
        read: (comparison) => {
            // take a plain value as an equal one
            if (isScalar(comparison)) {
                return single === "eq" ? [comparison] : undefined;
            }
            const one = only(comparison, single);
            const list = only(comparison, several);

            // leave a list with a placeholder to what reads it
            if (isScalar(one)) {
                return [one];
            }

            return Array.isArray(list) && list.every(isScalar) ? list : undefined;
        },
    };
}

/** Compare with one value by an operator of the engine. */
function comparing(
    name: string,
    title: Comparison["title"],
    operator: string,
    wrap: (value: Scalar) => Scalar = (value) => value,
    unwrap: (value: Scalar) => Scalar | undefined = (value) => value,
): Comparison {
    return {
        name,
        arity: "one",
        title,
        write: ([value]) =>
            isScalar(value)
                ? operator === "eq"
                    ? wrap(value)
                    : { [operator]: wrap(value) }
                : undefined,
        read: (comparison) => {
            // take a plain value as an equal one
            const value =
                operator === "eq" && isScalar(comparison) ? comparison : only(comparison, operator);
            const read = isScalar(value) ? unwrap(value) : undefined;

            return read === undefined ? undefined : [read];
        },
    };
}

/** Compare with nothing: whether there is a value. */
function present(name: string, title: Comparison["title"], operator: string): Comparison {
    return {
        name,
        arity: "none",
        title,
        write: () => ({ [operator]: true }),
        read: (comparison) => (only(comparison, operator) === true ? [] : undefined),
    };
}

/** Match a missing value too, as "is not Ada" says, where the engine's comparison leaves it out. */
function negating(operator: Comparison): Comparison {
    return {
        ...operator,
        write: (values) => {
            const comparison = operator.write(values);

            return Condition.is(comparison) ? { OR: [comparison, { isNull: true }] } : undefined;
        },
        read: (comparison) => {
            // read a program's comparison alone as what it says, too
            const either = only(comparison, "OR");
            const [first, second, ...others] = Array.isArray(either) ? either.filter(isEntry) : [];
            const isEither =
                first !== undefined &&
                second !== undefined &&
                others.length === 0 &&
                only(second, "isNull") === true;

            return operator.read(isEither ? first : comparison);
        },
    };
}

/** Compare a part of a value, such as a reference's identifier, by another comparison. */
function nested(part: string, operator: Comparison): Comparison {
    return {
        ...operator,
        write: (values) => {
            const comparison = operator.write(values);

            return comparison === undefined ? undefined : { [part]: comparison };
        },
        read: (comparison) => {
            const inner = only(comparison, part);

            return isScalar(inner) || isEntry(inner) ? operator.read(inner) : undefined;
        },
    };
}

/** Report whether a value is the comparisons of a field. */
function isEntry(value: unknown): value is JsonCondition {
    return Condition.is(value);
}

/** Write text as a pattern that contains it, its own wildcards escaped. */
function contains(value: Scalar): Scalar {
    return `%${String(value).replaceAll(/[\\%_]/gu, (character) => `\\${character}`)}%`;
}

/** Read the text a pattern contains, undefined for another pattern. */
function contained(value: Scalar): Scalar | undefined {
    // take escaped wildcards as text, and no others
    const pattern = typeof value === "string" ? value : "";

    return /^%(?:[^\\%_]|\\[\\%_])*%$/u.test(pattern)
        ? pattern.slice(1, -1).replaceAll(/\\([\\%_])/gu, "$1")
        : undefined;
}

/** Compare with a value, or with any of several. */
const IS = matching(
    "is",
    (locale, count) =>
        count > 1 ? locale.render(t`is any of`) : locale.render(t.context("option")`is`),
    "eq",
    "in",
);

/** Compare with no value of several. */
const IS_NOT = negating(
    matching(
        "is-not",
        (locale, count) =>
            count > 1 ? locale.render(t`is none of`) : locale.render(t.context("option")`is not`),
        "ne",
        "notIn",
    ),
);

/** Compare with some objects and with the objects of some types. */
const IS_OF: Comparison = {
    ...IS,
    write: (values) => {
        // compare the identifier where every value is one
        const ids = values.filter((value) => typeof value === "string");
        if (ids.length === values.length) {
            return nested("id", IS).write(ids);
        }

        // compare each identifier or type
        const parts = values.flatMap((value): JsonCondition[] => {
            const type = ObjectTypeReference.safeParse(value).data;
            const id = typeof value === "string" ? [{ id: value }] : [];

            return type === undefined ? id : [ObjectTypeReference.of(type)];
        });

        return parts.length > 1 ? Condition.json({ in: parts }) : parts[0];
    },
    read: (comparison) => {
        // read the parts of each
        const list = only(comparison, "in");
        const parts: readonly unknown[] = Array.isArray(list) ? list : [comparison];
        const values = parts.flatMap((part): JsonValue[] => {
            // read an identifier, else a type
            const isObject = isEntry(part) && Object.hasOwn(part, "id");
            const id = isObject ? only(part, "id") : undefined;
            const type = isObject ? undefined : ObjectTypeReference.safeParse(part).data;

            return type !== undefined ? [type] : typeof id === "string" ? [id] : [];
        });

        return values.length === parts.length ? values : nested("id", IS).read(comparison);
    },
};

/** Find a missing value. */
const IS_EMPTY = present(
    "is-empty",
    (locale) => locale.render(t.context("option")`is empty`),
    "isNull",
);

/** Find a value that is there. */
const IS_PRESENT = present("is-present", (locale) => locale.render(t`is not empty`), "isNotNull");

/** The comparison of numbers and times with two ends, both included. */
const BETWEEN: Comparison = {
    name: "between",
    arity: "range",
    title: (locale) => locale.render(t.context("option")`is between`),
    write: ([start, end]) =>
        isScalar(start) && isScalar(end) ? { gte: start, lte: end } : undefined,
    read: (comparison) => {
        const { gte, lte, ...others } = entriesOf(comparison);

        return isScalar(gte) && isScalar(lte) && Object.keys(others).length === 0
            ? [gte, lte]
            : undefined;
    },
};

/** The comparison of times with a span relative to now. */
const WITHIN = within(1);

/** The comparison of dates with a span relative to today. */
const WITHIN_DATES = within("date");

/** Compare with a span relative to now, in the compared field's units. */
function within(scale: NowScale): Comparison {
    // read the time some days from now, rounded to the span's unit
    const at = (days: number, unit: TimeSpan["unit"]) =>
        new Now(days * DAY, scale, unit === "now" ? undefined : unit);

    // write a span as the values a field is between
    const write = ({ start, end, unit }: TimeSpan): JsonCondition => ({
        ...(start === null ? {} : { gte: { placeholder: at(start, unit).placeholder } }),
        lt: { placeholder: at(end, unit).placeholder },
    });

    return {
        name: "within",
        arity: "span",
        title: (locale) => locale.render(t.context("option")`is`),
        write: ([name]) => {
            const span = TIME_SPANS.find((each) => each.name === name);

            return span === undefined ? undefined : write(span);
        },
        read: (comparison) => {
            const written = JSON.stringify(comparison);
            const span = TIME_SPANS.find((each) => JSON.stringify(write(each)) === written);

            return span === undefined ? undefined : [span.name];
        },
    };
}

/** How a number or a duration compares, in the order a menu lists them, the first the default. */
const NUMBER_COMPARISONS: readonly Comparison[] = [
    comparing("is", (locale) => locale.render(t.context("option")`is`), "eq"),
    negating(comparing("is-not", (locale) => locale.render(t.context("option")`is not`), "ne")),
    comparing("above", (locale) => locale.render(t`is more than`), "gt"),
    comparing("least", (locale) => locale.render(t`is at least`), "gte"),
    comparing("below", (locale) => locale.render(t`is less than`), "lt"),
    comparing("most", (locale) => locale.render(t`is at most`), "lte"),
    BETWEEN,
    IS_EMPTY,
    IS_PRESENT,
];

/** How a text or a web address compares, in the order a menu lists them, the first the default. */
const TEXT_COMPARISONS: readonly Comparison[] = [
    comparing(
        "contains",
        (locale) => locale.render(t.context("option")`contains`),
        "ilike",
        contains,
        contained,
    ),
    negating(
        comparing(
            "contains-not",
            (locale) => locale.render(t`does not contain`),
            "notIlike",
            contains,
            contained,
        ),
    ),
    comparing("is", (locale) => locale.render(t.context("option")`is`), "eq"),
    negating(comparing("is-not", (locale) => locale.render(t.context("option")`is not`), "ne")),
    comparing("starts", (locale) => locale.render(t.context("option")`starts with`), "startsWith"),
    comparing("ends", (locale) => locale.render(t.context("option")`ends with`), "endsWith"),
    IS_EMPTY,
    IS_PRESENT,
];

/** How a field of each kind compares, in the order a menu lists them, the first the default. */
const COMPARISONS: Readonly<Record<ValueType["kind"], readonly Comparison[]>> = {
    text: TEXT_COMPARISONS,
    url: TEXT_COMPARISONS,
    email: TEXT_COMPARISONS,
    phone: TEXT_COMPARISONS,
    number: NUMBER_COMPARISONS,
    duration: NUMBER_COMPARISONS,
    time: [
        WITHIN,
        comparing("before", (locale) => locale.render(t.context("option")`is before`), "lt"),
        comparing("after", (locale) => locale.render(t.context("option")`is after`), "gt"),
        comparing("since", (locale) => locale.render(t`is on or after`), "gte"),
        comparing("until", (locale) => locale.render(t`is on or before`), "lte"),
        BETWEEN,
        IS_EMPTY,
        IS_PRESENT,
    ],
    date: [
        WITHIN_DATES,
        comparing("on", (locale) => locale.render(t.context("option")`is on`), "eq"),
        comparing("before", (locale) => locale.render(t.context("option")`is before`), "lt"),
        comparing("after", (locale) => locale.render(t.context("option")`is after`), "gt"),
        comparing("since", (locale) => locale.render(t`is on or after`), "gte"),
        comparing("until", (locale) => locale.render(t`is on or before`), "lte"),
        BETWEEN,
        IS_EMPTY,
        IS_PRESENT,
    ],
    boolean: [
        comparing("is", (locale) => locale.render(t.context("option")`is`), "eq"),
        IS_EMPTY,
        IS_PRESENT,
    ],
    choice: [IS, IS_NOT, IS_EMPTY, IS_PRESENT],
    person: [IS, IS_NOT, IS_EMPTY, IS_PRESENT],
    language: [IS, IS_NOT, IS_EMPTY, IS_PRESENT],
    zone: [IS, IS_NOT, IS_EMPTY, IS_PRESENT],
    object: [nested("id", IS), nested("id", IS_NOT), IS_EMPTY, IS_PRESENT],
    json: [IS_EMPTY, IS_PRESENT],
    fields: [IS_EMPTY, IS_PRESENT],
    message: [IS_EMPTY, IS_PRESENT],
    struct: [IS_EMPTY, IS_PRESENT],
    variant: [IS_EMPTY, IS_PRESENT],
};

/** The comparisons fields take, by what they hold. */
export const Comparison = {
    /** List how a field of a value type compares, the first the default. */
    of(type: ValueType): readonly Comparison[] {
        return type.kind === "object" && type.types === "any"
            ? [IS_OF, nested("id", IS_NOT), IS_EMPTY, IS_PRESENT]
            : COMPARISONS[type.kind];
    },

    /** List the named comparisons of a value type, such as `this-week`. */
    named(type: ValueType): ReadonlyMap<string, JsonCondition> {
        const spans = COMPARISONS[type.kind].find(({ arity }) => arity === "span");

        return new Map(
            TIME_SPANS.flatMap(({ name }) => {
                const comparison = spans?.write([name]);

                return Condition.is(comparison) ? [[name, comparison] as const] : [];
            }),
        );
    },

    /** Match the objects whose searched text has every word of some text. */
    search: comparing("matches", (locale) => locale.render(t.context("option")`matches`), "eq"),

    /** Match an object with a related row whose reference refers to one of some objects. */
    through(reference: string): Comparison {
        return {
            ...nested(reference, nested("id", IS)),
            name: "has",
            title: (locale, count) =>
                count > 1 ? locale.render(t`has any of`) : locale.render(t.context("option")`has`),
        };
    },
};
