import {
    ActionInput,
    Choice,
    type StateStage,
    TextSpan,
    ValueType,
    type ValueStructure,
} from "@destack/object";
import { Markdown, type MentionForm } from "@destack/object/markdown";
import type { Localization } from "@destack/locale";
import { type JsonValue, PlainDate, schema, TimeZone } from "@destack/schema";
import { ObjectReference, type Subject } from "@destack/sync";
import type { Terminal } from "./index.ts";

/** The nearest a time lies to now and still reads relative, a week in milliseconds. */
const RELATIVE_SPAN = 604_800_000;

/** The units a relative time counts in, each from its length in milliseconds up. */
const RELATIVE_UNITS = [
    ["minute", 60_000],
    ["hour", 3_600_000],
    ["day", 86_400_000],
] as const;

/** The mark of each state stage, drawn as a status icon. */
const STAGE_MARKS: Readonly<Record<StateStage, string>> = {
    initial: "○",
    active: "◐",
    final: "●",
};

/** The microseconds in a millisecond. */
const MICROSECONDS_PER_MILLISECOND = 1000;

/** The milliseconds in a second. */
const MILLISECONDS_PER_SECOND = 1000;

/** What a person reads for an absent value. */
const ABSENT = "–";

/** What a program reads for an absent value. */
const ABSENT_PROGRAM = "-";

/** The styles, zone and locale a cell writes its value in. */
type Surface = Pick<
    Terminal,
    "style" | "tone" | "swatch" | "isTerminal" | "timeZone" | "locale" | "localization"
>;

/** One value as a terminal draws it: its text, its alignment and the paint fitted text takes. */
export interface Cell {
    /** The value as plain text. */
    readonly text: string;
    /** The side the text lines up on, numbers at the end. */
    readonly align: "start" | "end";
    /** Paint fitted text: dim, bold or in a tone. */
    readonly paint: (fitted: string) => string;
}

/** One value as a terminal draws it. */
export const Cell = {
    /** Write rich text as Markdown, each mention by a label in a form. */
    markdown(
        type: Extract<ValueType, { readonly kind: "text"; readonly form: "spans" }>,
        value: JsonValue,
        label: (subject: Subject) => string,
        form: MentionForm,
    ): string {
        const blocks = type.schema.nest(schema.array(TextSpan).parse(value));

        return Markdown.stringify(blocks, label, form);
    },

    /** Write plain text as a cell. */
    plain(text: string): Cell {
        return { text: flatten(text), align: "start", paint: (fitted) => fitted };
    },

    /** Write a value of a type for a person, or whole for a program, at a moment. */
    of(type: ValueType, value: JsonValue | undefined, surface: Surface, now: number): Cell {
        // write a program's value whole, and absence dim
        const dim = (fitted: string) => surface.style("dim", fitted);
        if (!surface.isTerminal) {
            return Cell.plain(program(type, value, surface.localization));
        } else if (value === undefined) {
            return { text: ABSENT, align: "start", paint: dim };
        }
        // write a number in the locale, at the end
        else if (type.kind === "number") {
            const number = schema.number().parse(value);
            const text = new Intl.NumberFormat(surface.locale, type.format).format(number);

            return { ...Cell.plain(text), align: "end" };
        }
        // write an event's time on its clock to the millisecond, any other time near now relative
        else if (type.kind === "time") {
            const instant = ValueType.milliseconds(type, value);

            return Cell.plain(
                type.precision === "millisecond"
                    ? timestamp(instant, surface, now)
                    : time(instant, surface, now),
            );
        }
        // write a date in the locale, with its year when it differs from now's
        else if (type.kind === "date") {
            return Cell.plain(day(PlainDate.parse(value), surface, now));
        }
        // write a duration in its largest fitting unit, at the end
        else if (type.kind === "duration") {
            const text = Cell.duration(ValueType.milliseconds(type, value));

            return { ...Cell.plain(text), align: "end" };
        }
        // write a boolean as a check, false dim
        else if (type.kind === "boolean") {
            return value === true ? Cell.plain("✓") : { text: ABSENT, align: "start", paint: dim };
        }
        // mark a state by its stage and tone, and a choice by its title in its hue
        else if (type.kind === "choice") {
            return choice(type, value, surface);
        }
        // write another object or a principal by its id
        else if (type.kind === "object" || type.kind === "person") {
            return Cell.plain(ObjectReference.parse(value).id);
        }
        // write a language, a time zone or a web address as text
        else if (type.kind === "language" || type.kind === "zone" || type.kind === "url") {
            return Cell.plain(ValueType.text(type, value, surface.localization));
        }
        // write text as it reads
        else if (type.kind === "text" || type.kind === "message") {
            return Cell.plain(textOf(type, value, surface.localization));
        }

        // write a list as its items, each as its type writes it
        const item = ActionInput.item(type);
        if (item !== undefined) {
            const items = schema.array(schema.json()).parse(value);

            return Cell.plain(
                items.map((each) => Cell.of(item, each, surface, now).text).join(", "),
            );
        }

        // write a struct's members, a variant's kind before its members, an unnamed object's too
        const structure =
            type.kind === "struct" || type.kind === "variant" ? type : ActionInput.structure(type);
        if (structure !== undefined) {
            return Cell.plain(
                structureOf(
                    ValueType.structure(structure, schema.jsonObject().parse(value)),
                    surface,
                    now,
                ),
            );
        }

        // write a glyph or a file as its plain text
        const plain = ValueType.plain(type, value, surface.localization);
        if (plain !== undefined) {
            return Cell.plain(plain);
        }

        // write untyped JSON as it is, dim
        return { ...Cell.plain(JSON.stringify(value)), paint: dim };
    },

    /** Write a duration in milliseconds as people read it, such as 120ms or 1.20s. */
    duration(milliseconds: number): string {
        // write under a millisecond in microseconds, under a second in milliseconds
        if (milliseconds < 1) {
            return `${Math.round(milliseconds * MICROSECONDS_PER_MILLISECOND)}µs`;
        } else if (milliseconds < MILLISECONDS_PER_SECOND) {
            return `${milliseconds.toFixed(milliseconds < 10 ? 1 : 0)}ms`;
        }

        return `${(milliseconds / MILLISECONDS_PER_SECOND).toFixed(2)}s`;
    },

    /** Measure text's visible width in terminal cells. */
    width(text: string): number {
        return Bun.stringWidth(text);
    },

    /** Cut text wider than a width at a grapheme, with an ellipsis. */
    cut(text: string, width: number): string {
        // leave text that fits
        if (Cell.width(text) <= width) {
            return text;
        }

        // take graphemes, which the root locale splits, while they and the ellipsis fit
        let kept = "";
        for (const { segment } of new Intl.Segmenter("und").segment(text)) {
            if (Cell.width(kept + segment) > width - 1) {
                break;
            }
            kept += segment;
        }

        return `${kept}…`;
    },

    /** Fit a cell to a width, cut or padded on its alignment's other side, then painted. */
    fit(cell: Cell, width: number): string {
        const fitted = Cell.cut(cell.text, width);
        const space = " ".repeat(Math.max(0, width - Cell.width(fitted)));

        return cell.align === "end"
            ? `${space}${cell.paint(fitted)}`
            : `${cell.paint(fitted)}${space}`;
    },
};

/** Write a value whole for a program: times in ISO 8601, structure as JSON. */
function program(
    type: ValueType,
    value: JsonValue | undefined,
    localization: Localization,
): string {
    // write absence as a dash, a time in ISO 8601, an object by its id, text as it reads
    if (value === undefined) {
        return ABSENT_PROGRAM;
    } else if (type.kind === "time") {
        return new Date(ValueType.milliseconds(type, value)).toISOString();
    } else if (type.kind === "object" || type.kind === "person") {
        return ObjectReference.parse(value).id;
    } else if (type.kind === "text" || type.kind === "message") {
        return textOf(type, value, localization);
    } else if (typeof value === "object") {
        return JSON.stringify(value);
    }

    return String(value);
}

/** Write rich text as Markdown, and other text as it reads. */
function textOf(
    type: Extract<ValueType, { readonly kind: "text" | "message" }>,
    value: JsonValue,
    localization: Localization,
): string {
    return type.kind === "text" && type.form === "spans"
        ? Cell.markdown(type, value, (subject) => subject.id, "link")
        : ValueType.text(type, value, localization);
}

/** Write a choice by its title in its hue, and a state by its stage's mark and tone. */
function choice(
    type: Extract<ValueType, { readonly kind: "choice" }>,
    value: JsonValue,
    surface: Surface,
): Cell {
    // mark a state by its stage, the initial one dim
    const { title, color } = ValueType.choice(type, value, surface.localization);
    const stage = ValueType.stage(type, value);
    if (stage !== undefined) {
        const tone = stage === "final" ? "done" : "accent";
        const paint =
            stage === "initial"
                ? (fitted: string) => surface.style("dim", fitted)
                : (fitted: string) => surface.tone(tone, fitted);

        return { text: `${STAGE_MARKS[stage]} ${title}`, align: "start", paint };
    }

    // write a choice in its hue
    const paint =
        color === undefined
            ? (fitted: string) => fitted
            : (fitted: string) => surface.swatch(color, fitted);

    return { text: flatten(title), align: "start", paint };
}

/** Write a time near a moment relative to it, any other as a date in the locale and zone. */
function time(instant: number, surface: Surface, now: number): string {
    // count a time within a week in its largest whole unit
    const delta = instant - now;
    const distance = Math.abs(delta);
    if (distance < RELATIVE_SPAN) {
        const [unit, length] =
            RELATIVE_UNITS.findLast(([, each]) => distance >= each) ?? RELATIVE_UNITS[0];
        const relative = new Intl.RelativeTimeFormat(surface.locale, { numeric: "auto" });

        return relative.format(Math.round(delta / length), unit);
    }

    // write the date, with the year when it differs from now's and the time when it is not midnight
    const zone = { timeZone: surface.timeZone, hourCycle: "h23" } as const;
    const clock = new Intl.DateTimeFormat("en", { ...zone, hour: "2-digit", minute: "2-digit" });
    const year = new Intl.DateTimeFormat("en", { ...zone, year: "numeric" });
    const isMidnight = clock.format(instant) === "00:00";
    const isThisYear = year.format(instant) === year.format(now);
    const date = new Intl.DateTimeFormat(surface.locale, {
        ...zone,
        weekday: "short",
        day: "numeric",
        month: "short",
        ...(isThisYear ? {} : { year: "numeric" }),
        ...(isMidnight ? {} : { hour: "2-digit", minute: "2-digit" }),
    });

    return date.format(instant);
}

/** Write an instant's time of day to the millisecond, after its date when not today in the zone. */
function timestamp(instant: number, surface: Surface, now: number): string {
    // write the time of day in the zone, to the millisecond
    const zone = { timeZone: surface.timeZone, hourCycle: "h23" } as const;
    const written = new Intl.DateTimeFormat("en", {
        ...zone,
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        fractionalSecondDigits: 3,
    }).format(instant);

    // add the date for another day than today
    const calendar = new Intl.DateTimeFormat("en", {
        timeZone: surface.timeZone,
        dateStyle: "short",
    });
    const date = new Intl.DateTimeFormat(surface.locale, {
        timeZone: surface.timeZone,
        day: "numeric",
        month: "short",
    });
    const isToday = calendar.format(instant) === calendar.format(now);

    return isToday ? written : `${date.format(instant)} ${written}`;
}

/** Write a calendar date in the locale, with its year when it differs from now's in the zone. */
function day(date: PlainDate, surface: Surface, now: number): string {
    // write the year only when it differs from now's in the zone
    const year = PlainDate.year(TimeZone.date(surface.timeZone, now));
    const isThisYear = PlainDate.year(date) === year;
    const format = new Intl.DateTimeFormat(surface.locale, {
        timeZone: "UTC",
        weekday: "short",
        day: "numeric",
        month: "short",
        ...(isThisYear ? {} : { year: "numeric" }),
    });

    return format.format(TimeZone.instant("UTC", date, "00:00"));
}

/** Write text on one line, its tabs and line breaks as spaces, so each row stays one record. */
function flatten(written: string): string {
    return written.replaceAll(/[\t\r\n]/gu, " ");
}

/** Write a struct's given members, or a variant's kind title before its members, for a person. */
function structureOf(structure: ValueStructure, surface: Surface, now: number): string {
    const title =
        structure.kind === undefined ? [] : [Choice.of(structure.kind, surface.localization).title];
    const members = structure.members.map(
        (member) => Cell.of(member.type, member.value, surface, now).text,
    );

    return [...title, members.join(", ")].filter((each) => each !== "").join(" · ");
}
