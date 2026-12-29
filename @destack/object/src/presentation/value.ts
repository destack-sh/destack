import type { IconName } from "@destack/icon";
import { argument, LocaleTag, type Localization, Message, plural, t } from "@destack/locale";
import {
    Email,
    Hours,
    type JsonObject,
    JsonValue,
    Phone,
    PartialDate,
    PlainDate,
    type PlainTime,
    schema,
    SchemaReference,
    type RecurrenceDay,
    type RecurrenceFrequency,
    type RecurrenceRule,
    Repeat,
    Timing,
    TimeZone,
    toJsonSchema,
    Url,
} from "@destack/schema";
import { ObjectFile } from "../file/file.ts";
import { Cover, Icon } from "../trait/presentable.ts";
import type { Timed } from "../trait/timed.ts";
import { Glyph } from "./glyph.ts";
import { SCHEMA_ICONS, VALUE_ICONS } from "./icon.ts";
import { ChoiceValue, FieldChoice } from "../field/choice.ts";
import { StateMachine, type StateStage } from "../field/field.ts";
import { TimeUnit } from "../field/unit.ts";
import { ActionInput } from "../declare/input.ts";
import type { NumberInput } from "../declare/number.ts";
import { ObjectReference, type ObjectTypeReference, Subject } from "@destack/sync";
import { TextSpan } from "../sequence/mark.ts";
import type { TextSchema } from "../sequence/schema.ts";
import { Choice } from "./choice.ts";

/** A true value as plain text. */
const YES = t.context("option")`yes`;

/** A false value as plain text. */
const NO = t.context("option")`no`;

/** The named schemas whose values read as words, such as every week on Monday. */
const PHRASE_SCHEMAS = [
    "schema.timing",
    "schema.repeat",
    "schema.hours",
    "schema.partialDate",
] as const;

/** The named schemas whose values read as one short text: a glyph, an icon, a file, a cover. */
const SCALAR_SCHEMAS = new Set([
    "object.glyph",
    "object.icon",
    "object.file",
    "object.cover",
    ...PHRASE_SCHEMAS,
]);

/** How often a calendar timing repeats, by its frequency. */
const REPEATS = {
    daily: t`${plural(argument("count"), { one: "every day", other: "every # days" })}`,
    weekly: t`${plural(argument("count"), { one: "every week", other: "every # weeks" })}`,
    monthly: t`${plural(argument("count"), { one: "every month", other: "every # months" })}`,
    yearly: t`${plural(argument("count"), { one: "every year", other: "every # years" })}`,
} satisfies Record<RecurrenceFrequency, Message<"count">>;

/** A repeat on some weekdays. */
const REPEAT_ON = t`${argument("repeat")} on ${argument("days")}`;

/** A repeat on Monday to Friday. */
const REPEAT_WEEKDAYS = t`${argument("repeat")} on weekdays`;

/** The weekdays of a week, Monday to Friday, as a rule lists them. */
const WEEKDAYS = "1,2,3,4,5";

/** Every day of a week, as a rule lists them. */
const EVERY_DAY = "1,2,3,4,5,6,7";

/** A repeat at a time of day. */
const REPEAT_AT = t`${argument("repeat")} at ${argument("time")}`;

/** A repeat until its last date. */
const REPEAT_UNTIL = t`${argument("repeat")} until ${argument("date")}`;

/** A repeat that ends after some times. */
const REPEAT_COUNT = t`${argument("repeat")}, ${plural(argument("count"), { one: "once", other: "# times" })}`;

/** A repeat after some hours. */
const REPEAT_HOURS = t`${plural(argument("count"), { one: "every hour", other: "every # hours" })}`;

/** A repeat after some minutes. */
const REPEAT_MINUTES = t`${plural(argument("count"), { one: "every minute", other: "every # minutes" })}`;

/** A repeat within the hours of a day. */
const REPEAT_BETWEEN = t`${argument("repeat")} from ${argument("first")} to ${argument("last")}`;

/** The first time of day, where a day's repeats start by default. */
const MIDNIGHT = "00:00";

/** The last time of day, where a day's repeats end by default. */
const LAST_MINUTE = "23:59";

/** A minute in milliseconds. */
const MINUTE = 60_000;

/** A Monday, to write weekday names from. */
const MONDAY = "2024-01-01";

/** What a value is: its kind, and what reading, drawing and taking one need. */
export type ValueType =
    | { readonly kind: "text"; readonly form: "plain" }
    | { readonly kind: "text"; readonly form: "identifier"; readonly identity: string }
    | { readonly kind: "text"; readonly form: "spans"; readonly schema: TextSchema }
    | { readonly kind: "message" }
    | { readonly kind: "language" }
    | { readonly kind: "zone" }
    | { readonly kind: "url" }
    | { readonly kind: "email" }
    | { readonly kind: "phone" }
    | { readonly kind: "boolean" }
    | { readonly kind: "date" }
    | { readonly kind: "person" }
    | (NumberInput & { readonly kind: "number" })
    | {
          readonly kind: "time";
          /** The unit the value counts in. */
          readonly unit: TimeUnit;
          /** How precise it is: a record's to the minute, an event's to the millisecond. */
          readonly precision: "minute" | "millisecond";
      }
    | {
          readonly kind: "duration";
          /** The unit the value counts in. */
          readonly unit: TimeUnit;
      }
    | {
          readonly kind: "choice";
          /** The values it takes, with how each looks. */
          readonly choices: readonly FieldChoice[];
          /** The state machine whose states the choices are, none for a plain choice. */
          readonly machine: StateMachine | undefined;
      }
    | {
          readonly kind: "object";
          /** The types the objects are of, any type for a reference that names none. */
          readonly types: readonly ObjectTypeReference[] | "any";
      }
    | {
          readonly kind: "struct";
          /** The members, each taken as an input of its own. */
          readonly members: readonly ActionInput[];
      }
    | {
          readonly kind: "variant";
          /** The member a value stores its kind under. */
          readonly tag: string;
          /** The kinds it takes one of, each a choice with its members. */
          readonly kinds: readonly (FieldChoice & { readonly members: readonly ActionInput[] })[];
          /** The times of the objects it places, absent where it takes more than a period. */
          readonly times: Timed | undefined;
      }
    | {
          readonly kind: "fields";
          /** The input picking the object the named fields are taken from. */
          readonly from: string;
      }
    | {
          readonly kind: "json";
          /** The JSON Schema the value meets, whose name, such as a color's, picks its input. */
          readonly schema: JsonObject;
      };

/** A struct's or a variant's value as it reads: its kind, and its members given a value. */
export interface ValueStructure {
    /** The kind a variant's value names, none for a struct or a kind no longer listed. */
    readonly kind: FieldChoice | undefined;
    /** The members given a value, each with its input. */
    readonly members: readonly { readonly input: ActionInput; readonly value: JsonValue }[];
}

/** What a value is, and how its stored form reads. */
export const ValueType = {
    /** Any JSON value, the type of a field or column of no schema of its own. */
    any: {
        kind: "json",
        schema: JsonValue.object(toJsonSchema(schema.json())),
    } as const satisfies ValueType,

    /** Read the icon of a kind of value: its named schema's, else its kind's. */
    icon(
        type:
            | Pick<Exclude<ValueType, { readonly kind: "json" }>, "kind">
            | Extract<ValueType, { readonly kind: "json" }>,
    ): IconName {
        const name = type.kind === "json" ? SchemaReference.root(type.schema) : null;

        return (name === null ? undefined : SCHEMA_ICONS[name]) ?? VALUE_ICONS[type.kind];
    },

    /** Read the object of a reference or a principal, the group for a group's members. */
    reference(
        type: Extract<ValueType, { readonly kind: "object" | "person" }>,
        value: JsonValue,
    ): ObjectReference {
        return type.kind === "person"
            ? Subject.object(Subject.parse(value))
            : ObjectReference.parse(value);
    },

    /** Read a value as text: a message in a locale, spans line by line, a language by name. */
    text(
        type: Extract<
            ValueType,
            {
                readonly kind: "text" | "message" | "language" | "zone" | "url" | "email" | "phone";
            }
        >,
        value: JsonValue,
        localization: Localization,
    ): string {
        // render a message, and a person's text as written
        if (type.kind === "message") {
            return localization.render(Message.or(schema.string().min(1)).parse(value));
        }
        // name a language and a time zone in the locale
        else if (type.kind === "language") {
            return localization.capitalize(localization.language(LocaleTag.parse(value)));
        } else if (type.kind === "zone") {
            return localization.capitalize(localization.zone(TimeZone.parse(value)));
        }
        // write a web address as it is
        else if (type.kind === "url") {
            return Url.parse(value);
        }
        // write an email address as typed
        else if (type.kind === "email") {
            return Email.parse(value);
        }
        // write a phone number as typed
        else if (type.kind === "phone") {
            return Phone.parse(value);
        }
        // join a text's lines
        else if (type.form === "spans") {
            const lines = type.schema.split(schema.array(TextSpan).parse(value));

            return lines.map((line) => TextSpan.plain(line.spans)).join("\n");
        }

        return schema.string().parse(value);
    },

    /** Report whether a value reads as one short text: a scalar, a glyph or a file. */
    isScalar(type: ValueType): boolean {
        // read a glyph and a file as scalars, other JSON, objects and structures as more
        if (type.kind === "json") {
            const root = SchemaReference.root(type.schema);

            return root !== null && SCALAR_SCHEMAS.has(root);
        }

        return (
            type.kind !== "object" &&
            type.kind !== "person" &&
            type.kind !== "struct" &&
            type.kind !== "variant"
        );
    },

    /** Report whether JSON reads as words, such as a date without its year or when it repeats. */
    isPhrase(type: ValueType): boolean {
        const root = type.kind === "json" ? SchemaReference.root(type.schema) : null;

        return PHRASE_SCHEMAS.some((each) => each === root);
    },

    /** Report whether a value has members, unlike a scalar, a linked object or a person. */
    isStructure(type: ValueType): boolean {
        return !ValueType.isScalar(type) && type.kind !== "object" && type.kind !== "person";
    },

    /** Write a value as plain text in a locale, a structure as its items or pairs. */
    plain(type: ValueType, value: JsonValue, localization: Localization): string {
        // write a choice by its title
        if (type.kind === "choice") {
            return ValueType.choice(type, value, localization).title;
        }
        // write a number in the locale
        else if (type.kind === "number") {
            return localization.number(schema.number().parse(value));
        }
        // write a time as a date in the locale
        else if (type.kind === "time") {
            return localization.date(ValueType.milliseconds(type, value));
        }
        // write a duration in its largest unit
        else if (type.kind === "duration") {
            return localization.duration(ValueType.milliseconds(type, value));
        }
        // write a date in the locale
        else if (type.kind === "date") {
            return localization.plainDate(PlainDate.parse(value), { dateStyle: "medium" });
        }
        // write a boolean as yes or no
        else if (type.kind === "boolean") {
            return localization.render(schema.boolean().parse(value) ? YES : NO);
        }
        // write text as it reads
        else if (
            type.kind === "text" ||
            type.kind === "message" ||
            type.kind === "language" ||
            type.kind === "zone" ||
            type.kind === "url" ||
            type.kind === "email" ||
            type.kind === "phone"
        ) {
            return ValueType.text(type, value, localization);
        }
        // write a principal or a subject set by its id
        else if (type.kind === "person") {
            return typeof value === "string" ? value : Subject.parse(value).id;
        }
        // write another object by its id, a local one's as stored
        else if (type.kind === "object") {
            return typeof value === "string" ? value : ObjectReference.parse(value).id;
        }
        // write a struct's and a variant's members
        else if (type.kind === "struct" || type.kind === "variant") {
            return plainStructure(type, value, localization);
        }
        // write field names as a list
        else if (type.kind === "fields") {
            return schema.array(schema.string()).parse(value).join(", ");
        }

        return plainJson(type, value, localization);
    },

    /** Write when something repeats, such as every week on Monday. */
    repeat(repeat: Repeat, localization: Localization): string {
        return plainRepeat(repeat, localization);
    },

    /** Read the glyph of a value: a glyph, or an icon's glyph, none for an image. */
    glyph(type: ValueType, value: JsonValue): Glyph | undefined {
        // read the named schema
        const root = type.kind === "json" ? SchemaReference.root(type.schema) : null;

        // read a glyph as is
        if (root === "object.glyph") {
            return Glyph.parse(value);
        }
        // read an icon's glyph, none for an image
        else if (root === "object.icon") {
            const icon = Icon.parse(value);

            return "file" in icon ? undefined : icon;
        }
        // else read none
        else {
            return undefined;
        }
    },

    /** Read the stored file of a value: a file, a cover's image or an icon's image. */
    file(type: ValueType, value: JsonValue): ObjectFile | undefined {
        // read the named schema
        const root = type.kind === "json" ? SchemaReference.root(type.schema) : null;

        // read a file as is
        if (root === "object.file") {
            return ObjectFile.parse(value);
        }
        // read a cover's image
        else if (root === "object.cover") {
            return Cover.parse(value).file;
        }
        // read an icon's image, none for a glyph
        else if (root === "object.icon") {
            const icon = Icon.parse(value);

            return "file" in icon ? icon.file : undefined;
        }
        // else read none
        else {
            return undefined;
        }
    },

    /** Read a time in whole milliseconds, or a duration in milliseconds. */
    milliseconds(
        type: Extract<ValueType, { readonly kind: "time" | "duration" }>,
        value: JsonValue,
    ): number {
        const milliseconds = TimeUnit.milliseconds(schema.number().parse(value), type.unit);

        return type.kind === "time" ? Math.floor(milliseconds) : milliseconds;
    },

    /** Read a choice as it looks in a locale, titled as stored where it is listed no more. */
    choice(
        type: Extract<ValueType, { readonly kind: "choice" }>,
        value: JsonValue,
        localization: Localization,
    ): Choice {
        const chosen = ChoiceValue.parse(value);
        const listed = type.choices.find((each) => each.value === chosen);

        return Choice.of(listed ?? { value: chosen }, localization);
    },

    /** Read a struct's given members, or a variant's kind and its given members. */
    structure(
        type: Extract<ValueType, { readonly kind: "struct" | "variant" }>,
        value: JsonObject,
    ): ValueStructure {
        // read the kind a variant's value names, and the members of it or of the struct
        const kind =
            type.kind === "variant"
                ? type.kinds.find((each) => each.value === value[type.tag])
                : undefined;
        const members = type.kind === "struct" ? type.members : (kind?.members ?? []);

        // take each member given a value
        const given = members.flatMap((member) => {
            const each = value[member.name];

            return each === undefined || each === null ? [] : [{ input: member, value: each }];
        });

        return { kind, members: given };
    },

    /** Write a structure on one line: its kind, then its members' values without their titles. */
    line(
        type: Extract<ValueType, { readonly kind: "struct" | "variant" }>,
        value: JsonObject,
        localization: Localization,
    ): string {
        // read the kind and the members given
        const { kind, members } = ValueType.structure(type, value);
        const title = kind === undefined ? [] : [Choice.of(kind, localization).title];
        const values = members
            .filter(({ input }) => !input.isHidden)
            .map(({ input, value: each }) => plainInner(input.type, each, localization));

        return [...title, ...values].filter((each) => each !== "").join(", ");
    },

    /** Read the stage of a state, none for a plain choice. */
    stage(
        type: Extract<ValueType, { readonly kind: "choice" }>,
        value: JsonValue,
    ): StateStage | undefined {
        return type.machine === undefined
            ? undefined
            : StateMachine.stage(type.machine, schema.string().parse(value));
    },
};

/** Write a JSON value as plain text: a glyph, a file, a list, a record, a union, or its shape. */
function plainJson(
    type: Extract<ValueType, { readonly kind: "json" }>,
    value: JsonValue,
    localization: Localization,
): string {
    // write a timing as how often it repeats
    if (SchemaReference.root(type.schema) === "schema.timing") {
        return plainTiming(Timing.parse(value), localization);
    }
    // write a repeat in words
    else if (SchemaReference.root(type.schema) === "schema.repeat") {
        return plainRepeat(Repeat.parse(value), localization);
    }
    // write hours by their days and times
    else if (SchemaReference.root(type.schema) === "schema.hours") {
        return plainHours(Hours.parse(value), localization);
    }
    // write a date with or without its year
    else if (SchemaReference.root(type.schema) === "schema.partialDate") {
        return localization.partialDate(PartialDate.parse(value));
    }

    // write a glyph as its emoji or icon name, and a stored file by its name
    const glyph = ValueType.glyph(type, value);
    const file = ValueType.file(type, value);
    if (glyph !== undefined) {
        return "emoji" in glyph
            ? glyph.emoji
            : typeof glyph.icon === "string"
              ? glyph.icon
              : glyph.icon.name;
    } else if (file !== undefined) {
        return file.name;
    }

    // write a list as its items, each as its type writes it
    const item = ActionInput.item(type);
    if (item !== undefined) {
        const items = schema.array(schema.json()).parse(value);

        return items.map((each) => plainInner(item, each, localization)).join(", ");
    }

    // write an unnamed object's members, and a record's entries as pairs
    const structure = ActionInput.structure(type);
    const entry = ActionInput.entry(type);
    if (structure !== undefined) {
        return plainStructure(structure, value, localization);
    } else if (entry !== undefined) {
        const entries = Object.entries(schema.jsonObject().parse(value));

        return entries
            .flatMap(([key, each]) =>
                each === undefined || each === null
                    ? []
                    : [`${key}: ${plainInner(entry, each, localization)}`],
            )
            .join(", ");
    }

    // write a union's value as the branch that takes it, else by its own shape
    const branch = ActionInput.branch(type, value);

    return branch === undefined
        ? plainShape(value, localization)
        : ValueType.plain(branch, value, localization);
}

/** Write a timing as how often it repeats, such as every week on Monday at 09:00. */
function plainTiming(timing: Timing, localization: Localization): string {
    // write a one-off by its time, an interval by its length, and cron as written
    if (timing.timing === "once") {
        return localization.date(timing.startsAt, { dateStyle: "medium", timeStyle: "short" });
    } else if (timing.timing === "interval") {
        return localization.capitalize(plainEvery(timing.interval / MINUTE, localization));
    } else if (timing.timing === "cron") {
        return timing.cron;
    }

    // write how often the rule repeats, or the gap between a day's repeats
    const { rule, startsOn, at, every, lastAt } = timing;
    const repeat =
        every === undefined
            ? localization.render(REPEATS[rule.frequency], { count: rule.interval ?? 1 })
            : plainEvery(every, localization);
    const days =
        rule.frequency === "weekly" ? (rule.byDay ?? [{ day: PlainDate.dayOfWeek(startsOn) }]) : [];
    const on = plainDays(repeat, days, localization);

    // write the time of day, or the hours a day's repeats span unless the whole day
    const isWholeDay = at === MIDNIGHT && lastAt === undefined;
    const written =
        every === undefined
            ? localization.render(REPEAT_AT, { repeat: on, time: plainClock(at, localization) })
            : isWholeDay
              ? on
              : localization.render(REPEAT_BETWEEN, {
                    repeat: on,
                    first: plainClock(at, localization),
                    last: plainClock(lastAt ?? LAST_MINUTE, localization),
                });

    return localization.capitalize(written);
}

/** Write a time of day on the reader's clock. */
function plainClock(time: PlainTime, localization: Localization): string {
    return localization.date(TimeZone.instant(TimeZone.utc, MONDAY, time), {
        hour: "numeric",
        minute: "2-digit",
        timeZone: TimeZone.utc,
    });
}

/** Write hours by their days and times, such as every week on Monday from 09:00 to 17:00. */
function plainHours({ days, from, to }: Hours, localization: Localization): string {
    // write the weekdays, or every day
    const isDaily = days.join() === EVERY_DAY;
    const every = localization.render(REPEATS[isDaily ? "daily" : "weekly"], { count: 1 });
    const picked = days.map((day) => ({ day }));
    const repeat = plainDays(every, picked, localization);

    return localization.capitalize(
        localization.render(REPEAT_BETWEEN, {
            repeat,
            first: plainClock(from, localization),
            last: plainClock(to, localization),
        }),
    );
}

/** Write a repeat's rules, such as every week on Monday until 18 December 2026. */
function plainRepeat({ rules }: Repeat, localization: Localization): string {
    return localization.capitalize(
        localization.list(rules.map((rule) => plainRule(rule, localization))),
    );
}

/** Write how often a rule repeats, on which weekdays, and when it ends. */
function plainRule(rule: RecurrenceRule, localization: Localization): string {
    // write how often it repeats, and the weekdays it lists
    const count = rule.interval ?? 1;
    const every = localization.render(REPEATS[rule.frequency], { count });
    const days = rule.frequency === "weekly" ? (rule.byDay ?? []) : [];
    const repeat = plainDays(every, days, localization);

    // write its last date, else how many times it happens
    if (rule.until !== undefined) {
        const date = localization.plainDate(rule.until, { dateStyle: "medium" });

        return localization.render(REPEAT_UNTIL, { repeat, date });
    } else if (rule.count !== undefined) {
        return localization.render(REPEAT_COUNT, { repeat, count: rule.count });
    }

    return repeat;
}

/** Write a repeat on its weekdays: all or none as they are, Monday to Friday as weekdays. */
function plainDays(
    repeat: string,
    days: readonly RecurrenceDay[],
    localization: Localization,
): string {
    // name the days in the reader's language
    const picked = days.map(({ day }) => day).join();
    const names = days.map(({ day }) =>
        localization.plainDate(PlainDate.add(MONDAY, { days: day - 1 }), { weekday: "long" }),
    );

    return names.length === 0 || picked === EVERY_DAY
        ? repeat
        : picked === WEEKDAYS
          ? localization.render(REPEAT_WEEKDAYS, { repeat })
          : localization.render(REPEAT_ON, { repeat, days: localization.list(names) });
}

/** Write a repeat after some minutes, in whole hours where it fits. */
function plainEvery(minutes: number, localization: Localization): string {
    return minutes % 60 === 0
        ? localization.render(REPEAT_HOURS, { count: minutes / 60 })
        : localization.render(REPEAT_MINUTES, { count: minutes });
}

/** Write a struct's members as pairs, and a variant's kind before them. */
function plainStructure(
    type: Extract<ValueType, { readonly kind: "struct" | "variant" }>,
    value: JsonValue,
    localization: Localization,
): string {
    // read the kind and the given members, each but the hidden as a pair
    const structure = ValueType.structure(type, schema.jsonObject().parse(value));
    const title =
        structure.kind === undefined ? [] : [Choice.of(structure.kind, localization).title];
    const pairs = structure.members.flatMap(({ input, value: each }) =>
        input.isHidden
            ? []
            : [`${input.title(localization)}: ${plainInner(input.type, each, localization)}`],
    );

    return [...title, pairs.join(", ")].filter((each) => each !== "").join(" · ");
}

/** Write a value inside a structure, itself a structure in parentheses. */
function plainInner(type: ValueType, value: JsonValue, localization: Localization): string {
    const text = ValueType.plain(type, value, localization);

    return ValueType.isStructure(type) && text !== "" ? `(${text})` : text;
}

/** Write a JSON value of no schema by its shape: lists as items, objects as pairs. */
function plainShape(value: JsonValue, localization: Localization): string {
    // write a scalar as it reads, and null as nothing
    if (value === null) {
        return "";
    } else if (typeof value === "boolean") {
        return localization.render(value ? YES : NO);
    } else if (typeof value === "number") {
        return localization.number(value);
    } else if (typeof value === "string") {
        return value;
    }
    // write a list's items
    else if (!JsonValue.isObject(value)) {
        return value.map((each) => plainShapeInner(each, localization)).join(", ");
    }

    return Object.entries(value)
        .flatMap(([key, each]) =>
            each === undefined || each === null
                ? []
                : [`${key}: ${plainShapeInner(each, localization)}`],
        )
        .join(", ");
}

/** Write a JSON value inside a list or an object by its shape, a list or object in parentheses. */
function plainShapeInner(value: JsonValue, localization: Localization): string {
    const text = plainShape(value, localization);

    return typeof value === "object" && value !== null && text !== "" ? `(${text})` : text;
}
