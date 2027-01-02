import {
    FieldChoice,
    MarkdownLine,
    ObjectAppearance,
    ObjectFile,
    type ObjectType,
    type StateStage,
    TextSpan,
    ValueType,
} from "@destack/object";
import { Markdown, type MentionForm } from "@destack/object/markdown";
import type { Localization } from "@destack/locale";
import type { ChangeCount } from "@destack/resource";
import { type JsonObject, type JsonValue, PlainDate, schema, TimeZone } from "@destack/schema";
import { ObjectReference, Subject } from "@destack/sync";
import type { Terminal } from "./index.ts";

/** The links to objects in a line of text, which a terminal writes by their labels. */
const LINKS = new MarkdownLine(["link"]);

/** The length of a second, in milliseconds. */
const SECOND = 1000;

/** The length of a minute, in milliseconds. */
const MINUTE = 60 * SECOND;

/** The mark of each state stage, drawn as a status icon. */
const STAGE_MARKS: Readonly<Record<StateStage, string>> = {
    initial: "○",
    active: "◐",
    final: "●",
};

/** The marks of the icons states show, each the character closest to its shape. */
const ICON_MARKS: Readonly<Record<string, string>> = {
    "circle-dashed": "◌",
    circle: "○",
    contrast: "◐",
    "circle-check": "●",
    "circle-x": "⊗",
};

/** The time of day on the 24-hour clock, by the smallest unit written. */
const CLOCKS = {
    minute: { hour: "2-digit", minute: "2-digit", hourCycle: "h23" },
    second: { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" },
    millisecond: {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        fractionalSecondDigits: 3,
        hourCycle: "h23",
    },
} as const;

/** The sign and the tone of each count of a change, as a diff has them. */
const CHANGE_SIGNS = [
    { name: "added", sign: "+", tone: "done" },
    { name: "changed", sign: "~", tone: "warning" },
    { name: "deleted", sign: "−", tone: "danger" },
] as const;

/** What a person reads for an absent value: nothing, so values stand out. */
export const ABSENT = "";

/** What a program reads for an absent value. */
export const ABSENT_PROGRAM = "-";

/** The styles, zone and locale a cell writes its value in. */
type Surface = Pick<
    Terminal,
    "style" | "tone" | "swatch" | "isTerminal" | "timeZone" | "locale" | "localization"
>;

/** The smallest unit a moment is written to. */
export type MomentPrecision = keyof typeof CLOCKS;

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

    /** Write a number in the locale, at the end. */
    number(value: number, { localization }: Pick<Surface, "localization">): Cell {
        return { ...Cell.plain(localization.number(value)), align: "end" };
    },

    /** Write the counts of a change as a diff does, such as +12  ~3, each sign in its tone. */
    changes(
        counts: ChangeCount,
        { localization, tone }: Pick<Surface, "localization" | "tone">,
    ): Cell {
        // leave out the counts of zero
        const text = CHANGE_SIGNS.flatMap(({ name, sign }) => {
            const count = counts[name];

            return count === 0 ? [] : [`${sign}${localization.number(count)}`];
        }).join("  ");

        return {
            ...Cell.plain(text),
            paint: (fitted) =>
                CHANGE_SIGNS.reduce(
                    (painted, each) => painted.replace(each.sign, tone(each.tone, each.sign)),
                    fitted,
                ),
        };
    },

    /** Write an instant by its day and time, such as yesterday 18:00. */
    moment(
        instant: number,
        surface: Pick<Surface, "localization" | "timeZone">,
        now: number,
        precision: MomentPrecision = "minute",
    ): string {
        const date = TimeZone.date(surface.timeZone, instant);

        return `${day(date, surface, now)} ${surface.localization.date(instant, CLOCKS[precision])}`;
    },

    /** List the Unix minutes with instants at different seconds. */
    shared(instants: readonly number[]): ReadonlySet<number> {
        const seconds = new Set(instants.map((instant) => Math.floor(instant / SECOND)));
        const minutes = Map.groupBy(seconds, (second) => Math.floor(second / 60));

        return new Set([...minutes].flatMap(([minute, each]) => (each.length > 1 ? [minute] : [])));
    },

    /** Pick the unit of an instant: seconds within a shared minute. */
    precision(instant: number, shared: ReadonlySet<number>): MomentPrecision {
        return shared.has(Math.floor(instant / MINUTE)) ? "second" : "minute";
    },

    /** Read the instant that names an untitled object, absent for any other object. */
    instant(type: ObjectType, row: JsonObject): number | undefined {
        // read the title
        const { titleTime } = type;
        const { title } = type.presentation;
        const own = title === undefined ? undefined : row[title];
        const isTitled = own !== undefined && own !== null && own !== "";

        return titleTime === undefined || isTitled
            ? undefined
            : schema.number().parse(row[titleTime]);
    },

    /** Write an object's title, or the moment that names an untitled one. */
    title(
        type: ObjectType,
        row: JsonObject,
        surface: Pick<Surface, "localization" | "timeZone">,
        now: number,
    ): string {
        const instant = Cell.instant(type, row);

        return instant === undefined
            ? ObjectAppearance.title(type, row, surface.localization)
            : Cell.moment(instant, surface, now);
    },

    /** Write a value of a type for a person, or whole for a program, at a moment. */
    of(
        type: ValueType,
        value: JsonValue | undefined,
        surface: Surface,
        now: number,
        precision: MomentPrecision = "minute",
    ): Cell {
        // write a program's value whole
        if (!surface.isTerminal) {
            return Cell.plain(program(type, value, surface.localization));
        }
        // leave absence blank, and a rank of zero too, as it ranks nothing
        else if (value === undefined || (type.kind === "choice" && FieldChoice.isNone(value))) {
            return Cell.plain(ABSENT);
        }
        // write a number in the locale, at the end
        else if (type.kind === "number") {
            const number = schema.number().parse(value);
            const text = new Intl.NumberFormat(surface.locale, type.format).format(number);

            return { ...Cell.plain(text), align: "end" };
        }
        // write a time by its day, an event's to the millisecond
        else if (type.kind === "time") {
            const instant = ValueType.milliseconds(type, value);
            const smallest = type.precision === "millisecond" ? "millisecond" : precision;

            return Cell.plain(Cell.moment(instant, surface, now, smallest));
        }
        // write a date in the locale, with its year when it differs from now's
        else if (type.kind === "date") {
            return Cell.plain(day(PlainDate.parse(value), surface, now));
        }
        // write a duration through the localization, at the end
        else if (type.kind === "duration") {
            const text = surface.localization.duration(ValueType.milliseconds(type, value));

            return { ...Cell.plain(text), align: "end" };
        }
        // write a boolean as a check, false blank
        else if (type.kind === "boolean") {
            return Cell.plain(value === true ? "✓" : ABSENT);
        }
        // write a choice by its title
        else if (type.kind === "choice") {
            return Cell.plain(ValueType.choice(type, value, surface.localization).title);
        }
        // write another object by its id
        else if (type.kind === "object") {
            return Cell.plain(ObjectReference.parse(value).id);
        }
        // write a principal or a principal set by its id
        else if (type.kind === "person") {
            return Cell.plain(Subject.parse(value).id);
        }
        // write a language, a time zone or a web address as text
        else if (type.kind === "language" || type.kind === "zone" || type.kind === "url") {
            return Cell.plain(ValueType.text(type, value, surface.localization));
        }
        // write text as it reads
        else if (type.kind === "text" || type.kind === "message") {
            return Cell.plain(textOf(type, value, surface.localization));
        }

        // write a file on one line
        const file = ValueType.file(type, value);

        return Cell.plain(
            file === undefined
                ? ValueType.plain(type, value, surface.localization)
                : ObjectFile.line(file, surface.localization),
        );
    },

    /** Mark a status by its icon or stage, in its colour, none for a choice of no state machine. */
    mark(
        type: Extract<ValueType, { readonly kind: "choice" }>,
        value: JsonValue,
        surface: Surface,
    ): Cell | undefined {
        // leave a choice outside a state machine
        const stage = ValueType.stage(type, value);
        if (stage === undefined) {
            return undefined;
        }

        // draw the shape of its icon, else of its stage
        const { color, icon } = ValueType.choice(type, value, surface.localization);
        const name = icon !== undefined && "icon" in icon ? icon.icon : undefined;
        const drawn = typeof name === "string" ? ICON_MARKS[name] : undefined;
        const mark = Cell.plain(drawn ?? STAGE_MARKS[stage]);

        // paint it, plain without a colour

        return color === undefined
            ? mark
            : { ...mark, paint: (fitted) => surface.swatch(color, fitted) };
    },

    /** Measure text's visible width in terminal cells. */
    width(text: string): number {
        return Bun.stringWidth(text);
    },

    /** Break text into lines of a width at its spaces, or within a longer word. */
    wrap(text: string, width: number): string[] {
        return Cell.width(text) <= width
            ? [text]
            : Bun.wrapAnsi(text, width, { hard: true }).split("\n");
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
    } else if (type.kind === "object") {
        return ObjectReference.parse(value).id;
    } else if (type.kind === "person") {
        return Subject.parse(value).id;
    } else if (type.kind === "text" || type.kind === "message") {
        return textOf(type, value, localization);
    }

    // write a file on one line
    const file = ValueType.file(type, value);
    if (file !== undefined) {
        return ObjectFile.line(file, localization);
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
        : LINKS.plain(ValueType.text(type, value, localization));
}

/** Write a day near today as a word, else its date, with its year when it differs from now's. */
function day(
    date: PlainDate,
    { localization, timeZone }: Pick<Surface, "localization" | "timeZone">,
    now: number,
): string {
    // write yesterday, today and tomorrow as words
    const today = TimeZone.date(timeZone, now);
    if (Math.abs(PlainDate.daysUntil(today, date)) <= 1) {
        return localization.relativeDay(date, today);
    }

    // write any other day by its date
    const isThisYear = PlainDate.year(date) === PlainDate.year(today);

    return localization.date(TimeZone.instant(timeZone, date, "12:00"), {
        day: "numeric",
        month: "long",
        ...(isThisYear ? {} : { year: "numeric" }),
    });
}

/** Write text on one line, its tabs and line breaks as spaces, so each row stays one record. */
function flatten(written: string): string {
    return written.replaceAll(/[\t\r\n]/gu, " ");
}
