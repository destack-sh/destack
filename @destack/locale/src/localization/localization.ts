import { ByteSize, type NumberFormat, NumberParser } from "../number/index.ts";
import { MessageFormat, parseMessage, validate } from "messageformat";
import { type Direction, Locale, type LocaleTag } from "../locale/locale.ts";
import type { Catalog } from "../message/catalog.ts";
import { Message } from "../message/message.ts";
import {
    type JsonValue,
    nth,
    type PartialDate,
    PlainDate,
    PlainMonthDay,
    present,
    TimeZone,
    Week,
} from "@destack/schema";

/**
 * An instant under today's time zone rules, 2026-01-01.
 *
 * ICU names a zone by its generic name only in a year the zone observes daylight saving.
 * At 1970, Europe/Zurich reads as Central European Standard Time, since Switzerland began in 1981.
 */
const ZONE_RULES = Date.UTC(2026, 0, 1);

/** A year with a leap day, in which every day of the year is written. */
const LEAP_YEAR = 2000;

/** The format of a date with its year. */
const DATED = { dateStyle: "medium", timeZone: "UTC" } as const;

/** The format of a date without its year. */
const YEARLESS = { month: "short", day: "numeric", timeZone: "UTC" } as const;

/** The smallest relative time unit, with its length in milliseconds. */
const SECOND: readonly [Intl.RelativeTimeFormatUnit, number] = ["second", 1000];

/** The relative time units, from the largest, with their length in milliseconds. */
const UNITS: readonly (readonly [Intl.RelativeTimeFormatUnit, number])[] = [
    ["year", 365 * 24 * 60 * 60 * 1000],
    ["month", 30 * 24 * 60 * 60 * 1000],
    ["week", 7 * 24 * 60 * 60 * 1000],
    ["day", 24 * 60 * 60 * 1000],
    ["hour", 60 * 60 * 1000],
    ["minute", 60 * 1000],
    SECOND,
];

/** The symbols a duration is written in, from the largest, with their length in milliseconds. */
const DURATION_UNITS: readonly (readonly [string, number])[] = [
    ["w", 7 * 24 * 60 * 60 * 1000],
    ["d", 24 * 60 * 60 * 1000],
    ["h", 60 * 60 * 1000],
    ["m", 60 * 1000],
    ["s", 1000],
    ["ms", 1],
];

/** The symbol of the smallest unit, below a millisecond. */
const MICROSECOND: readonly [string, number] = ["μs", 1 / 1000];

/** The length of a second, below which a duration is written in one unit with a fraction. */
const SECOND_LENGTH = 1000;

/** The largest value written with a fraction, such as 8.5ms but 85ms. */
const FRACTION_BELOW = 10;

/** How an instant is written relative to now. */
export interface RelativeFormat {
    /** The smallest unit written, below which it is now, seconds by default. */
    readonly precision?: Intl.RelativeTimeFormatUnitSingular;
}

/** A piece of a rendered message: its text, or the place of one of its arguments. */
export type MessagePart =
    | { readonly kind: "text"; readonly text: string }
    | {
          readonly kind: "argument";
          /** The argument's name. */
          readonly name: string;
          /** The text of the message it renders as, absent for a place its reader fills. */
          readonly text?: string;
      };

/** The arguments a message renders with, none for a message without arguments. */
export type RenderArguments<Names extends string> = [Names] extends [never]
    ? []
    : string extends Names
      ? [arguments?: Readonly<Record<string, JsonValue>>]
      : [arguments: Readonly<Record<Names, JsonValue>>];

/** A person's locale bound to the packages' catalogs, rendering messages and formatting values. */
export interface Localization {
    /** The language and region the person reads. */
    readonly tag: LocaleTag;
    /** The direction text and controls run in, the locale's own unless a host sets another. */
    readonly direction: Direction;
    /** The week of the locale. */
    readonly week: Week;
    /** The time zone the person reads instants in. */
    readonly timeZone: TimeZone;

    /** Render a message in the nearest locale translating it, and a person's text as written. */
    readonly render: <Names extends string>(
        message: Message<Names> | string,
        ...rest: RenderArguments<Names>
    ) => string;

    /** Render a message as text and its arguments: those that are messages, and places to fill. */
    readonly renderToParts: (message: Message) => readonly MessagePart[];

    /** Write a number. */
    readonly number: (value: number, options?: Intl.NumberFormatOptions) => string;
    /** Write a count short, as in "12.7K". */
    readonly count: (value: number) => string;
    /** Read a number as people of the locale write it, undefined for text that is none. */
    readonly parseNumber: (text: string, format?: NumberFormat) => number | undefined;
    /** Write an amount in its currency's minor unit, such as 1200 EUR cents as €12.00. */
    readonly money: (amount: number, currency: string) => string;
    /** Write an instant in UTC epoch milliseconds in the time zone. */
    readonly date: (time: number, options?: Intl.DateTimeFormatOptions) => string;
    /** Write the span between two UTC epoch millisecond instants, sharing their common parts. */
    readonly dateRange: (
        start: number,
        end: number,
        options?: Intl.DateTimeFormatOptions,
    ) => string;
    /** Write a calendar date in the locale. */
    readonly plainDate: (date: PlainDate, options?: Intl.DateTimeFormatOptions) => string;
    /** Write a calendar date, without its year where it has none. */
    readonly partialDate: (date: PartialDate) => string;
    /** Write the span between two calendar dates. */
    readonly plainDateRange: (
        start: PlainDate,
        end: PlainDate,
        options?: Intl.DateTimeFormatOptions,
    ) => string;
    /** Write a list as the locale joins one, such as a, b and c, its messages as in a sentence. */
    readonly list: (
        items: readonly (Message | string)[],
        options?: Intl.ListFormatOptions,
    ) => string;
    /** Write an instant relative to now in its largest whole unit, such as 5 min. ago. */
    readonly relative: (time: number, now: number, format?: RelativeFormat) => string;
    /** Write an instant in the fewest words from now: its clock time, weekday, day or date. */
    readonly timestamp: (time: number, now: number) => string;
    /** Write a day relative to today in whole days, such as today, tomorrow or in 3 days. */
    readonly relativeDay: (day: PlainDate, today: PlainDate) => string;
    /** Write yesterday, today or tomorrow in a word, and another day by its date. */
    readonly nearDay: (
        day: PlainDate,
        today: PlainDate,
        options?: Intl.DateTimeFormatOptions,
    ) => string;
    /** Write a length of time in milliseconds in its two largest units, such as 1h 30m or 8.5ms. */
    readonly duration: (milliseconds: number) => string;
    /** Write text as it stands alone, its first character upper case (CLDR contextTransforms). */
    readonly capitalize: (text: string) => string;
    /** Write a phrase as inside a sentence, its first character lower case but in German. */
    readonly uncapitalize: (text: string) => string;
    /** Write a language as the locale names it, such as Deutsch for de in German. */
    readonly language: (language: LocaleTag) => string;
    /** Write a time zone by its generic name, such as Central European Time for Europe/Zurich. */
    readonly zone: (zone: TimeZone) => string;
}

/** How a localization reads its messages and runs its text. */
export interface LocalizationOptions {
    /** The language messages are written in, English when absent. */
    readonly source?: LocaleTag;
    /** The direction text and controls run in, the locale's own when absent. */
    readonly direction?: Direction;
    /** The time zone instants are written in. */
    readonly timeZone: TimeZone;
    /** Whether values and opposing text are isolated, as MessageFormat 2 does, or not at all. */
    readonly bidiIsolation?: "default" | "none";
}

/** The language messages are written in when a localization names none. */
export const SOURCE_LOCALE: LocaleTag = "en";

/** Unicode's mark that opens left-to-right text. */
const LEFT_TO_RIGHT_ISOLATE = "\u2066";

/** Unicode's mark that opens right-to-left text. */
const RIGHT_TO_LEFT_ISOLATE = "\u2067";

/** Unicode's mark that opens text of its own direction, after its first letter. */
const FIRST_STRONG_ISOLATE = "\u2068";

/** Unicode's mark that closes text of its own direction. */
const POP_ISOLATE = "\u2069";

/** Unicode's marks that open and close text of its own direction, which a person does not see. */
const ISOLATES = new Set([
    LEFT_TO_RIGHT_ISOLATE,
    RIGHT_TO_LEFT_ISOLATE,
    FIRST_STRONG_ISOLATE,
    POP_ISOLATE,
]);

/** The format of a count: its locale's short form with one digit after the point. */
const COUNT: Intl.NumberFormatOptions = { notation: "compact", maximumFractionDigits: 1 };

/** The localizations people read in. */
export const Localization = {
    /** Bind a locale to the catalogs of the packages whose messages it renders. */
    of(
        tag: LocaleTag,
        catalogs: readonly Catalog[],
        {
            source = SOURCE_LOCALE,
            direction,
            timeZone,
            bidiIsolation = "default",
        }: LocalizationOptions,
    ): Localization {
        // index the translations by package and locale, and walk the fallback chain once
        const translations = new Map(
            catalogs.map((catalog) => [`${catalog.package}\u0000${catalog.locale}`, catalog]),
        );
        const chain = Locale.fallback(tag, source);
        const directions = new Map(
            [...chain, source].map((each) => [each, Locale.direction(each)]),
        );
        const runs = direction ?? Locale.direction(tag);
        const week = Locale.week(tag);

        // build each formatter once per options and reuse it
        const numbers = cached(
            (options?: Intl.NumberFormatOptions) => new Intl.NumberFormat(tag, options),
        );
        const parsers = cached((options?: NumberFormat) => new NumberParser(tag, options));
        const dates = cached(
            (options?: Intl.DateTimeFormatOptions) =>
                new Intl.DateTimeFormat(tag, { timeZone, ...options }),
        );
        const lists = cached(
            (options?: Intl.ListFormatOptions) => new Intl.ListFormat(tag, options),
        );
        const relatives = cached(
            () => new Intl.RelativeTimeFormat(tag, { numeric: "auto", style: "short" }),
        );
        let graphemeSegmenter: Intl.Segmenter | undefined;
        const graphemes = (): Intl.Segmenter => {
            graphemeSegmenter ??= new Intl.Segmenter(tag, { granularity: "grapheme" });

            return graphemeSegmenter;
        };
        let languageNames: Intl.DisplayNames | undefined;
        const languages = (): Intl.DisplayNames => {
            languageNames ??= new Intl.DisplayNames(tag, { type: "language", fallback: "code" });

            return languageNames;
        };
        const zones = cached(
            (options?: { readonly timeZone: TimeZone }) =>
                new Intl.DateTimeFormat(tag, { ...options, timeZoneName: "longGeneric" }),
        );
        const formats = new Map<string, MessageFormat>();
        const compile = (locale: LocaleTag, text: string) => {
            // compile each locale's text once
            const key = `${locale}\u0000${text}`;
            const found = formats.get(key) ?? new MessageFormat(locale, text, { bidiIsolation });
            formats.set(key, found);

            return found;
        };

        // read a message's nearest translation
        const translation = (message: Message) =>
            translate(message, chain, source, translations, compile);

        // render a message, writing the phrase it starts with through the lead
        const write = (
            message: Message,
            supplied: Readonly<Record<string, JsonValue>> | undefined,
            lead: (text: string) => string,
        ): string => {
            // render each value that is a message itself, such as a field's label in an action's title
            const values: Record<string, unknown> = Object.fromEntries(
                Object.entries({ ...message.values, ...supplied }).map(([name, value]) => {
                    // parse only objects, as a message is one and most values are not
                    const inner =
                        typeof value === "object" && value !== null
                            ? Message.safeParse(value)
                            : undefined;
                    const phrase =
                        inner?.success === true
                            ? new Phrase(
                                  name,
                                  write(inner.data, undefined, (text) => text),
                              )
                            : value;

                    return [name, phrase];
                }),
            );

            // format the nearest translation, its leading phrase through the lead
            const [compiled, locale] = translation(message);
            const text = format(compiled, values, lead);

            // keep text of a language that runs the other way in its own order
            return directions.get(locale) === runs || bidiIsolation === "none"
                ? text
                : isolate(text);
        };

        return {
            tag,
            direction: runs,
            week,
            timeZone,
            render: (message, ...[supplied]) =>
                // show a person's text as written, and capitalize a phrase that starts a message
                typeof message === "string"
                    ? message
                    : write(message, supplied, (text) => capitalize(text, tag, graphemes())),
            renderToParts: (message) => {
                // read the nearest translation with each message value a phrase and each open argument a place
                const [compiled, , text] = translation(message);
                const values: Record<string, unknown> = Object.fromEntries(
                    Object.entries(message.values).map(([name, value]) => {
                        const inner =
                            typeof value === "object" && value !== null
                                ? Message.safeParse(value)
                                : undefined;

                        return [
                            name,
                            inner?.success === true
                                ? new Phrase(
                                      name,
                                      write(inner.data, undefined, (each) => each),
                                  )
                                : value,
                        ];
                    }),
                );
                for (const name of variables(text)) {
                    values[name] ??= new Place(name);
                }

                return placed(compiled, values);
            },
            number: (value, options) => {
                // write bytes in their largest whole unit
                const size = ByteSize.scale(value, options);

                return numbers(size.format).format(size.amount);
            },
            count: (value) => numbers(COUNT).format(value),
            parseNumber: (text, options) => parsers(options).parse(text),
            money: (amount, currency) => money(amount, currency, numbers),
            date: (time, options) => dates(options).format(time),
            dateRange: (start, end, options) => dates(options).formatRange(start, end),
            plainDate: (date, options) =>
                dates({ ...options, timeZone: "UTC" }).format(
                    TimeZone.instant("UTC", date, "00:00"),
                ),
            partialDate: (date) => {
                // write a day without a year in a year that has every day
                const day = PlainMonthDay.safeParse(date);
                const [written, options] = day.success
                    ? [PlainMonthDay.in(day.data, LEAP_YEAR), YEARLESS]
                    : [PlainDate.parse(date), DATED];

                return dates(options).format(TimeZone.instant("UTC", written, "00:00"));
            },
            plainDateRange: (start, end, options) =>
                dates({ ...options, timeZone: "UTC" }).formatRange(
                    TimeZone.instant("UTC", start, "00:00"),
                    TimeZone.instant("UTC", end, "00:00"),
                ),
            list: (items, options) =>
                // write each message as it reads inside a sentence, uncapitalized
                lists(options).format(
                    items.map((item) =>
                        typeof item === "string" ? item : write(item, undefined, (text) => text),
                    ),
                ),
            relative: (time, now, { precision = "second" } = {}) =>
                relative(time, now, relatives(), precision),
            timestamp: (time, now) =>
                dates(timestampFormat(time, now, { timeZone, week })).format(time),
            relativeDay: (day, today) => relatives().format(PlainDate.daysUntil(today, day), "day"),
            nearDay: (day, today, options) => {
                // write a day next to today in a word
                const ahead = PlainDate.daysUntil(today, day);

                return Math.abs(ahead) <= 1
                    ? relatives().format(ahead, "day")
                    : dates({ ...options, timeZone: "UTC" }).format(
                          TimeZone.instant("UTC", day, "00:00"),
                      );
            },
            duration: (milliseconds) => duration(milliseconds, numbers),
            capitalize: (text) => capitalize(text, tag, graphemes()),
            uncapitalize: (text) => uncapitalize(text, tag, graphemes()),
            language: (language) => present(languages().of(language), `language '${language}'`),
            zone: (zone) => {
                // read the zone's name under its current rules
                const parts = zones({ timeZone: zone }).formatToParts(ZONE_RULES);
                const name = parts.find((part) => part.type === "timeZoneName");

                return present(name, `the name of time zone '${zone}'`).value;
            },
        };
    },
};

/** The source messages, with instants in UTC. */
export const SOURCE_LOCALIZATION: Localization = Localization.of(SOURCE_LOCALE, [], {
    timeZone: TimeZone.utc,
});

/** A message rendered as a value of another, such as a type's title in an action's title. */
class Phrase {
    /** The name of the value it is. */
    readonly name: string;
    /** The rendered text. */
    readonly text: string;

    /** Take a message's rendered text as the named value. */
    constructor(name: string, text: string) {
        this.name = name;
        this.text = text;
    }

    /** Write the text, as the formatter writes a value it does not know. */
    toString(): string {
        return this.text;
    }
}

/** The place of a message's argument, which formatting leaves for a head to fill. */
class Place {
    /** The argument's name. */
    readonly name: string;

    /** Take the place of the named argument. */
    constructor(name: string) {
        this.name = name;
    }
}

/** Read the variables a message's text uses. */
function variables(text: string): ReadonlySet<string> {
    return validate(parseMessage(text)).variables;
}

/** Format a compiled message into text and argument places, refusing one that fails. */
function placed(compiled: MessageFormat, values: Readonly<Record<string, unknown>>): MessagePart[] {
    // collect the formatter's errors, which it would otherwise render around
    const errors: unknown[] = [];
    const parts = compiled.formatToParts(values, (error) => errors.push(error));
    const [first] = errors;
    if (first !== undefined) {
        throw new TypeError(
            `could not format message: '${first instanceof Error ? first.message : JSON.stringify(first)}'`,
        );
    }

    // write each part as text, a phrase or a place as its argument, joining neighbouring text
    const pieces: MessagePart[] = [];
    for (const part of parts) {
        const piece: MessagePart | undefined =
            part.type === "bidiIsolation"
                ? undefined
                : part.type === "unknown" && part.value instanceof Place
                  ? { kind: "argument", name: part.value.name }
                  : part.type === "unknown" && part.value instanceof Phrase
                    ? { kind: "argument", name: part.value.name, text: part.value.text }
                    : { kind: "text", text: textOf(part) };
        const last = pieces.at(-1);
        if (piece?.kind === "text" && last?.kind === "text") {
            pieces[pieces.length - 1] = { kind: "text", text: last.text + piece.text };
        } else if (piece !== undefined) {
            pieces.push(piece);
        }
    }

    return pieces;
}

/** Read a formatted part's text. */
function textOf(part: ReturnType<MessageFormat["formatToParts"]>[number]): string {
    return "parts" in part && Array.isArray(part.parts)
        ? part.parts.map((each: { readonly value?: unknown }) => String(each.value)).join("")
        : "value" in part
          ? String(part.value)
          : "";
}

/** Compile a message in the nearest translation of its package, with the locale that has it. */
function translate(
    message: Message,
    chain: readonly LocaleTag[],
    source: LocaleTag,
    translations: ReadonlyMap<string, Catalog>,
    compile: (locale: LocaleTag, text: string) => MessageFormat,
): readonly [compiled: MessageFormat, locale: LocaleTag, text: string] {
    // take the nearest translation its own package's catalogs hold
    for (const tag of chain) {
        const translated = translations.get(`${message.package}\u0000${tag}`)?.messages[message.id];
        if (translated !== undefined) {
            return [compile(tag, translated), tag, translated];
        }
    }

    // read the source text in the source language
    return [compile(source, message.source), source, message.source];
}

/** Isolate text from the direction of the text around it, its first letter setting its own. */
function isolate(text: string): string {
    return `${FIRST_STRONG_ISOLATE}${text}${POP_ISOLATE}`;
}

/** Format a compiled message, its starting phrase through the lead, refusing one that fails. */
function format(
    compiled: MessageFormat,
    values: Readonly<Record<string, unknown>>,
    lead: (text: string) => string,
): string {
    // collect the formatter's errors, which it would otherwise log and render around
    const errors: unknown[] = [];
    const collect = (error: unknown) => errors.push(error);

    // find the phrase the text starts with, its formatter reading phrases as unknown values
    const isPhrased = Object.values(values).some((value) => value instanceof Phrase);
    const parts = isPhrased
        ? compiled.formatToParts(values, collect).filter((part) => part.type !== "bidiIsolation")
        : [];
    const [start] = parts;
    const phrase =
        start?.type === "unknown" && start.value instanceof Phrase ? start.value : undefined;

    // write a phrase that is the whole text alone, as no text around it needs isolating from it
    const text =
        phrase !== undefined && parts.length === 1
            ? lead(phrase.text)
            : compiled.format(
                  phrase === undefined ? values : { ...values, [phrase.name]: lead(phrase.text) },
                  collect,
              );
    const [first] = errors;
    if (first !== undefined) {
        throw new TypeError(
            `could not format message: '${first instanceof Error ? first.message : JSON.stringify(first)}'`,
        );
    }

    return text;
}

/** Write an amount in its currency's minor unit, a custom x- currency by its code. */
function money(
    amount: number,
    currency: string,
    numbers: (options?: Intl.NumberFormatOptions) => Intl.NumberFormat,
): string {
    // write a custom currency's amount beside its code
    if (currency.startsWith("x-")) {
        return `${numbers().format(amount)} ${currency.slice(2)}`;
    }

    // write the amount shifted by the currency's minor unit digits
    const formatter = numbers({ style: "currency", currency });
    const digits = formatter.resolvedOptions().maximumFractionDigits ?? 2;

    return formatter.format(amount / 10 ** digits);
}

/** Write a length of time in its two largest units, or in one with a fraction below a second. */
function duration(
    milliseconds: number,
    numbers: (options?: Intl.NumberFormatOptions) => Intl.NumberFormat,
): string {
    // write zero as 0s
    const whole = numbers({ maximumFractionDigits: 0, useGrouping: false });
    if (milliseconds === 0) {
        return `${whole.format(0)}s`;
    }
    // write under a second in one unit with a fraction
    else if (milliseconds < SECOND_LENGTH) {
        const [symbol, length] =
            DURATION_UNITS.find(([, each]) => milliseconds >= each) ?? MICROSECOND;
        const value = milliseconds / length;
        const fraction = numbers({ maximumFractionDigits: value < FRACTION_BELOW ? 1 : 0 });

        return `${fraction.format(value)}${symbol}`;
    }

    // round to the unit below the largest, which may round up into a larger one
    const largest = DURATION_UNITS.findIndex(([, each]) => milliseconds >= each);
    const step = nth(DURATION_UNITS, largest + 1)[1];
    const rounded = Math.round(milliseconds / step) * step;

    // write the largest unit, then a nonzero rest in the next unit
    const first = DURATION_UNITS.findIndex(([, each]) => rounded >= each);
    const [symbol, length] = nth(DURATION_UNITS, first);
    const [nextSymbol, nextLength] = nth(DURATION_UNITS, first + 1);
    const amount = Math.floor(rounded / length);
    const rest = Math.round((rounded - amount * length) / nextLength);
    const head = `${whole.format(amount)}${symbol}`;

    return rest === 0 ? head : `${head} ${whole.format(rest)}${nextSymbol}`;
}

/** Write an instant relative to now in its largest whole unit, now below the smallest. */
function relative(
    time: number,
    now: number,
    relatives: Intl.RelativeTimeFormat,
    precision: Intl.RelativeTimeFormatUnitSingular,
): string {
    // take the largest unit the distance covers once, seconds below that
    const distance = time - now;
    const least = UNITS.find(([unit]) => unit === precision)?.[1] ?? SECOND[1];
    if (Math.abs(distance) < least) {
        return relatives.format(0, SECOND[0]);
    }

    // round in that unit, then take the unit the rounded distance covers: 59.9 minutes are an hour
    const [, size] = unitOf(distance);
    const rounded = Math.round(distance / size) * size;
    const [unit, length] = unitOf(rounded);

    return relatives.format(Math.round(rounded / length), unit);
}

/** Choose the format of a timestamp by how far its day is from today. */
function timestampFormat(
    time: number,
    now: number,
    { timeZone, week }: { readonly timeZone: TimeZone; readonly week: Week },
): Intl.DateTimeFormatOptions {
    // read both days in the reader's time zone
    const day = TimeZone.date(timeZone, time);
    const today = TimeZone.date(timeZone, now);

    // write the clock time today
    if (day === today) {
        return { timeStyle: "short" };
    }
    // write the weekday this week
    else if (Week.startOf(week, day) === Week.startOf(week, today)) {
        return { weekday: "short" };
    }
    // write the day this year
    else if (PlainDate.year(day) === PlainDate.year(today)) {
        return { month: "short", day: "numeric" };
    }
    // write the date in another year
    else {
        return { dateStyle: "medium" };
    }
}

/** Find the largest unit a distance covers once, seconds below a minute. */
function unitOf(distance: number): (typeof UNITS)[number] {
    return UNITS.find(([, size]) => Math.abs(distance) >= size) ?? SECOND;
}

/** Return a factory that builds a formatter once per options and returns the same one after. */
function cached<Options, Formatter>(
    create: (options?: Options) => Formatter,
): (options?: Options) => Formatter {
    const formatters = new Map<string, Formatter>();

    return (options) => {
        // reuse the formatter of equal options
        const key = JSON.stringify(options ?? {});
        const known = formatters.get(key);
        if (known !== undefined) {
            return known;
        }

        // build and keep the first one
        const formatter = create(options);
        formatters.set(key, formatter);

        return formatter;
    };
}

/** Write a text's first character a person sees upper case, as the locale writes it. */
function capitalize(text: string, tag: LocaleTag, graphemes: Intl.Segmenter): string {
    return replaceFirst(text, graphemes, (segment) => segment.toLocaleUpperCase(tag));
}

/** Write a phrase's first character lower case, but in German, whose nouns stay upper case. */
function uncapitalize(text: string, tag: LocaleTag, graphemes: Intl.Segmenter): string {
    return new Intl.Locale(tag).language === "de"
        ? text
        : replaceFirst(text, graphemes, (segment) => segment.toLocaleLowerCase(tag));
}

/** Replace a text's first grapheme past direction isolates, such as a letter with its marks. */
function replaceFirst(
    text: string,
    graphemes: Intl.Segmenter,
    replace: (segment: string) => string,
): string {
    for (const { index, segment } of graphemes.segment(text)) {
        if (!ISOLATES.has(segment)) {
            return `${text.slice(0, index)}${replace(segment)}${text.slice(index + segment.length)}`;
        }
    }

    return text;
}
