import type { Contact } from "@destack/access";
import { Hue, SwatchName } from "@destack/style";
import { ActionContext } from "../declare/template.ts";
import { type JsonObject, schema, present } from "@destack/schema";
import { type Localization, t } from "@destack/locale";
import type { ObjectType } from "../object/object.ts";
import { Numbered } from "../trait/numbered.ts";
import {
    AvatarShape,
    Icon,
    Presentation,
    type PropertyTones,
    type ValueTone,
} from "../trait/presentable.ts";
import { Choice } from "./choice.ts";
import { TextSpan } from "../sequence/mark.ts";
import { ChoiceValue } from "../field/choice.ts";
import { ValueType } from "./value.ts";

/** What an object without a title of its own reads as. */
export const UNTITLED = t.context("title")`Untitled`;

/** What an object the reader may not read reads as. */
const MISSING = t.context("label")`No access`;

/** What an object reads as where reading it failed. */
const FAILED = t.context("label")`Unavailable`;

/** How an object looks wherever it shows: its title, icon, color and card. */
const objectAppearance = schema.object({
    /** The object's title, else its key, number or identifier, else untitled. */
    title: schema.string(),
    /** Whether the object has no title of its own, so its title reads untitled. */
    isUntitled: schema.boolean(),
    /** The object's icon, none when its type shows none. */
    icon: schema.lazy(() => Icon).exactOptional(),
    /** Whether the object shows a picture or initials. */
    isPortrait: schema.boolean().exactOptional(),
    /** The object's color, stored or by the first condition it meets, none without one. */
    color: SwatchName.exactOptional(),
    /** The outline of the object's avatar, round when absent. */
    shape: schema.lazy(() => AvatarShape).exactOptional(),
    /** The object's subtitle as plain text, else its first extension's, none without one. */
    description: schema.string().exactOptional(),
    /** The values its card shows beside the title by field name, such as a task's status. */
    card: schema.jsonObject(),
});
/** How an object looks wherever it shows: its title, icon, color and card. */
export type ObjectAppearance = schema.Infer<typeof objectAppearance>;

/** How an object looks, read from its row through its type's presentation. */
export const ObjectAppearance = {
    /** The schema of an appearance, as it crosses into a framed app. */
    schema: objectAppearance,

    /** Read how an object looks where it cannot show: hidden from the reader, or failed to read. */
    absent(status: "missing" | "failed", localization: Localization): ObjectAppearance {
        // a lock where the reader lacks access
        if (status === "missing") {
            return {
                title: localization.render(MISSING),
                isUntitled: false,
                icon: { icon: "lock" },
                card: {},
            };
        }
        // a warning where the read failed
        else {
            return {
                title: localization.render(FAILED),
                isUntitled: false,
                icon: { icon: "triangle-exclamation-point" },
                card: {},
            };
        }
    },

    /** Read how an email contact looks. */
    contact(contact: Contact, name = ""): ObjectAppearance {
        const { address } = contact;
        const title = name === "" ? address : name;

        return {
            title,
            isUntitled: false,
            isPortrait: true,
            color: Hue.of(title),
            ...(title === address ? {} : { description: address }),
            card: {},
        };
    },

    /** Read an object's appearance from its row where it shows, its title in a locale. */
    of(
        type: ObjectType,
        row: JsonObject,
        context: ActionContext,
        localization: Localization,
    ): ObjectAppearance {
        // read its title
        const titled = ObjectAppearance.titled(type, row, localization);

        // read its optional parts
        const icon = ObjectAppearance.icon(type, row, localization);
        const color = ObjectAppearance.color(type, row, context, localization);
        const description = ObjectAppearance.description(type, row, localization);
        const { shape } = type.presentation;

        return {
            title: ObjectAppearance.title(type, row, localization),
            isUntitled: titled === undefined,
            ...(icon === undefined ? {} : { icon }),
            ...(ObjectAppearance.isPortrait(type, row) ? { isPortrait: true } : {}),
            ...(color === undefined ? {} : { color }),
            ...(shape === undefined ? {} : { shape }),
            ...(description === undefined ? {} : { description }),
            card: Object.fromEntries(
                type.card.flatMap((name) => {
                    const value = type.value(row, name);

                    return value === undefined ? [] : [[name, value]];
                }),
            ),
        };
    },

    /**
     * Read an object's subtitle as plain text, else the first of its extensions' read with it.
     *
     * A subtitle of a related object, such as a thread's newest email, shows in lists alone.
     */
    description(type: ObjectType, row: JsonObject, localization: Localization): string | undefined {
        // leave a related object's text to lists
        const { subtitle } = type.presentation;
        if (subtitle !== undefined && type.fields[subtitle]?.valueRollup !== undefined) {
            return undefined;
        }
        // read the type's own subtitle, none while empty
        else if (subtitle !== undefined) {
            const valueType = type.valueType(subtitle);
            const value = type.value(row, subtitle);
            if (
                (valueType.kind !== "text" && valueType.kind !== "message") ||
                value === undefined
            ) {
                return undefined;
            }
            const text = ValueType.text(valueType, value, localization);

            return text === "" ? undefined : text;
        }

        // read the subtitles of the extensions the row has, as parts of the object
        const descriptions = type.extensions.map((extension) => {
            const extended = schema.jsonObject().nullish().parse(row[extension.name]);

            return extended === null || extended === undefined
                ? undefined
                : ObjectAppearance.description(extension, extended, localization);
        });

        return descriptions.find((description) => description !== undefined);
    },

    /** Read an object's icon: its picture, the type's, its choice's or its own, else its type's. */
    icon(type: ObjectType, row: JsonObject, localization: Localization): Icon | undefined {
        // fall back to the icon beside the type's name, none without one
        const { icon } = type.presentation;
        const typed = type.declared.icon;
        const fallback = typed === undefined ? undefined : { icon: typed };

        // show an object that is a picture as itself, else the type's icon
        if (icon === undefined) {
            const picture = Presentation.picture(type.presentation, row);

            return picture === undefined ? fallback : { file: picture };
        }
        // show the type's one icon
        else if ("fixed" in icon) {
            return { icon: icon.fixed };
        }
        // show the icon stored, of the choice a field has, such as a task's status, or of the type
        const value = "field" in icon ? row[icon.field] : undefined;
        const chosen =
            icon.choice === undefined
                ? fallback
                : ObjectAppearance.isPortrait(type, row)
                  ? undefined
                  : ObjectAppearance.chosen(type, icon.choice, row, localization)?.icon;

        return value === null || value === undefined ? chosen : Icon.parse(value);
    },

    /** Report whether an object shows a picture or initials. */
    isPortrait(type: ObjectType, row: JsonObject): boolean {
        // skip types without portraits
        const { icon } = type.presentation;
        if (icon === undefined || !("portraits" in icon) || icon.choice === undefined) {
            return false;
        }

        // compare the object's choice
        const value = row[icon.choice];

        return icon.portraits.some((each) => each === value);
    },

    /** Read an object's color: stored, its choice's, or by the first condition met. */
    color(
        type: ObjectType,
        row: JsonObject,
        context: ActionContext,
        localization: Localization,
    ): SwatchName | undefined {
        // color by the first condition the row meets
        const { color } = type.presentation;
        if (color === undefined || "conditions" in color) {
            return color?.conditions.find((each) =>
                ActionContext.matches(each.where, type, row, context),
            )?.swatch;
        }
        // show the color of the choice a field has
        else if ("choice" in color) {
            return ObjectAppearance.chosen(type, color.choice, row, localization)?.color;
        }
        // show the color stored, none without one
        else {
            const value = row[color.field];

            return value === null || value === undefined ? undefined : Hue.parse(value);
        }
    },

    /** Decide whether people inspect a field, or a struct's member such as `style.dash`. */
    isShown(type: ObjectType, path: string, row: JsonObject, context: ActionContext): boolean {
        // find the condition on the field or its member, none for one it always shows
        const [name, member] = path.split(".");
        const property = type.presentation.properties
            ?.filter((each) => typeof each !== "string")
            .find((each) => each.field === name);
        const where = member === undefined ? property?.where : property?.members?.[member];

        return where === undefined || ActionContext.matches(where, type, row, context);
    },

    /** Read the conditions of a field's tones, none for a field without tones. */
    tones(type: ObjectType, name: string): PropertyTones | undefined {
        return type.presentation.properties
            ?.filter((each) => typeof each !== "string")
            .find((each) => each.field === name)?.tone;
    },

    /** Read the tone a field's value shows in, the stronger first, none for an ordinary one. */
    tone(
        type: ObjectType,
        name: string,
        row: JsonObject,
        context: ActionContext,
    ): ValueTone | undefined {
        const tones = ObjectAppearance.tones(type, name);

        return Presentation.tones.find((tone) => {
            const where = tones?.[tone];

            return where !== undefined && ActionContext.matches(where, type, row, context);
        });
    },

    /** Read the choice a field of an object has, as the field lists it, none without a value. */
    chosen(
        type: ObjectType,
        name: string,
        row: JsonObject,
        localization: Localization,
    ): Choice | undefined {
        // read the value as the field's choice, none without one
        const value = row[name];
        const field = present(type.fields[name], `field '${name}'`);
        const { valueType } = field;

        // read the kind of a variant
        if (valueType.kind === "variant") {
            const tag = schema.jsonObject().nullish().parse(value)?.[valueType.tag];
            const kind = valueType.kinds.find((each) => each.value === tag);

            return kind === undefined ? undefined : Choice.of(kind, localization);
        }

        return value === null || value === undefined
            ? undefined
            : field.choice(ChoiceValue.parse(value), localization);
    },

    /** Read the first words of a type's text, such as a comment's, none for a type with a title. */
    excerpt(type: ObjectType, row: JsonObject): string | undefined {
        const [name] = type.presentation.title === undefined ? type.text : [];
        const spans = name === undefined ? [] : schema.array(TextSpan).parse(row[name] ?? []);

        return TextSpan.start(spans)
            ?.flatMap((span) => ("text" in span ? [span.text.trim()] : []))
            .join(" ")
            .trim();
    },

    /** Read an object's title, else untitled. */
    title(type: ObjectType, row: JsonObject, localization: Localization): string {
        // read an object without a title or words as its type where another type nests it
        const titled = ObjectAppearance.titled(type, row, localization);
        if (titled === undefined && type.parent !== undefined && type.parent.object !== type) {
            return localization.capitalize(localization.render(type.title));
        }

        return (
            titled ??
            ObjectAppearance.kind(type, row, localization)?.title ??
            ObjectAppearance.untitled(localization)
        );
    },

    /** Read the kind of an object that takes its icon from a variant, such as a shape's box. */
    kind(type: ObjectType, row: JsonObject, localization: Localization): Choice | undefined {
        // read the field the icon is chosen by
        const { icon } = type.presentation;
        const name = icon !== undefined && "choice" in icon ? icon.choice : undefined;

        return name !== undefined && type.fields[name]?.type === "variant"
            ? ObjectAppearance.chosen(type, name, row, localization)
            : undefined;
    },

    /** Read what an object without a title of its own reads as. */
    untitled(localization: Localization): string {
        return localization.render(UNTITLED);
    },

    /** Read an object's own title, key, type and number, identifier or first words. */
    titled(type: ObjectType, row: JsonObject, localization: Localization): string | undefined {
        // read the title, the key and the number it has
        const title = Presentation.title(type.presentation, row, localization);
        const keyed = type.readKey(row);
        const number = row["number"];

        // read the title it has
        if (title !== undefined) {
            return title;
        }
        // read the key people gave it, such as an installation's name
        else if (keyed !== undefined) {
            return keyed;
        }
        // read a plain number, without a prefix or a key, after its type's name
        else if (type.numbering !== undefined && !type.isIdentified && typeof number === "number") {
            const name = localization.capitalize(localization.render(type.title));

            return `${name} ${number}`;
        }
        // read the identifier people use, such as TRK-214
        else if (type.numbering !== undefined && typeof number === "number") {
            return ObjectAppearance.identifier(type, row);
        }
        // read the first words
        else {
            return ObjectAppearance.excerpt(type, row);
        }
    },

    /** Read the label people read for an object: its key, else its title. */
    label(type: ObjectType, row: JsonObject, localization: Localization): string {
        return type.readKey(row) ?? ObjectAppearance.title(type, row, localization);
    },

    /** Read the word a command finds an object by: its key, else its identifier. */
    word(type: ObjectType, row: JsonObject): string {
        return type.readKey(row) ?? ObjectAppearance.identifier(type, row);
    },

    /** Read the identifier people use for an object: its number's, such as TRK-214, else its id. */
    identifier(type: ObjectType, row: JsonObject): string {
        // read the id for a type without numbering, or an object waiting for its number
        const numbering = type.numbering;
        const number = row["number"];
        if (numbering === undefined || typeof number !== "number") {
            return schema.string().parse(row["id"]);
        }
        // read the identifier its store wrote
        else if (numbering.identifier !== undefined) {
            return schema.string().parse(row["identifier"]);
        }
        // read the number after its prefix
        else {
            return Numbered.format(numbering, undefined, number);
        }
    },
};
