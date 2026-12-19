import { LocaleTag, type Localization, Message, t } from "@destack/locale";
import {
    Email,
    type JsonObject,
    JsonValue,
    Phone,
    PlainDate,
    schema,
    SchemaReference,
    TimeZone,
    toJsonSchema,
    Url,
} from "@destack/schema";
import { ObjectFile } from "../file/file.ts";
import { Cover, Icon } from "../trait/presentable.ts";
import { Glyph } from "./glyph.ts";
import { ChoiceValue, FieldChoice } from "../field/choice.ts";
import { StateMachine, type StateStage } from "../field/field.ts";
import { TimeUnit } from "../field/unit.ts";
import { ActionInput } from "../declare/input.ts";
import type { NumberInput } from "../declare/number.ts";
import { ObjectReference, type ObjectTypeReference } from "@destack/sync";
import { TextSpan } from "../sequence/mark.ts";
import type { TextSchema } from "../sequence/schema.ts";
import { Choice } from "./choice.ts";

/** A true value as plain text. */
const YES = t.context("option")`yes`;

/** A false value as plain text. */
const NO = t.context("option")`no`;

/** The named schemas whose values read as one short text: a glyph, an icon, a file, a cover. */
const SCALAR_SCHEMAS = new Set(["object.glyph", "object.icon", "object.file", "object.cover"]);

/** What a value is: its kind, and what reading, drawing and taking one need. */
export type ValueType =
    | { readonly kind: "text"; readonly form: "plain" }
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
        // name a language and a time zone as the reader's locale does
        else if (type.kind === "language") {
            return localization.language(LocaleTag.parse(value));
        } else if (type.kind === "zone") {
            return localization.zone(TimeZone.parse(value));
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
            return localization.plainDate(PlainDate.parse(value));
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
        // write another object or a principal by its id
        else if (type.kind === "object" || type.kind === "person") {
            return ObjectReference.parse(value).id;
        }
        // write a struct's and a variant's members
        else if (type.kind === "struct" || type.kind === "variant") {
            return plainStructure(type, value, localization);
        }

        return plainJson(type, value, localization);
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
    const isStructure =
        !ValueType.isScalar(type) && type.kind !== "object" && type.kind !== "person";

    return isStructure && text !== "" ? `(${text})` : text;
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
