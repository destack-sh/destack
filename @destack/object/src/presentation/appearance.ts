import { Hue } from "@destack/style";
import { ActionContext } from "../declare/template.ts";
import { type JsonObject, schema, present } from "@destack/schema";
import type { Localization } from "@destack/locale";
import type { ObjectType } from "../object/object.ts";
import { Numbered } from "../trait/numbered.ts";
import { Icon, Presentation } from "../trait/presentable.ts";
import type { Choice } from "./choice.ts";
import { ObjectValue } from "./value.ts";

/** How an object looks wherever it shows: its title, icon, color and card. */
export interface ObjectAppearance {
    /** The object's title, else its identifier. */
    readonly title: string;
    /** The object's icon, none when its type shows none. */
    readonly icon: Icon | undefined;
    /** The object's color, stored or by the first condition it meets, none without one. */
    readonly color: Hue | undefined;
    /** The object's subtitle as plain text, else its first extension's, none without one. */
    readonly description: string | undefined;
    /** The values of the fields its card shows beside the title, such as a task's status. */
    readonly card: readonly ObjectValue[];
}

/** How an object looks, read from its row through its type's presentation. */
export const ObjectAppearance = {
    /** Read an object's appearance from its row where it shows, its title in a locale. */
    of(
        type: ObjectType,
        row: JsonObject,
        context: ActionContext,
        localization: Localization,
        key: string | undefined,
    ): ObjectAppearance {
        return {
            title: ObjectAppearance.title(type, row, localization, key),
            icon: ObjectAppearance.icon(type, row, localization),
            color: ObjectAppearance.color(type, row, context, localization),
            description: ObjectAppearance.description(type, row, localization),
            card: type.card.map((name) => ObjectValue.of(type, name, row[name], localization)),
        };
    },

    /** Read an object's subtitle as plain text, else the first of its extensions' read with it. */
    description(type: ObjectType, row: JsonObject, localization: Localization): string | undefined {
        // read the type's own subtitle, none while empty
        const { subtitle } = type.presentation;
        if (subtitle !== undefined) {
            const value = ObjectValue.of(type, subtitle, row[subtitle], localization);

            return value.kind === "text" && value.value !== "" ? value.value : undefined;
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

    /** Read an object's icon: the type's one, its choice's, or its own, else its type's if any. */
    icon(type: ObjectType, row: JsonObject, localization: Localization): Icon | undefined {
        // show the type's one icon
        const { icon } = type.presentation;
        if (icon === undefined || "fixed" in icon) {
            return icon === undefined ? undefined : { icon: icon.fixed };
        }
        // show the icon of the choice a field has, such as a task's status
        else if ("choice" in icon) {
            return ObjectAppearance.chosen(type, icon.choice, row, localization)?.icon;
        }
        // show the icon stored, else the icon beside the type's name, none without either
        else {
            const value = row[icon.field];
            const typed = type.declared.icon;
            const fallback = typed === undefined ? undefined : { icon: typed };

            return value === null || value === undefined ? fallback : Icon.parse(value);
        }
    },

    /** Read an object's color: stored, its choice's, or by the first condition met. */
    color(
        type: ObjectType,
        row: JsonObject,
        context: ActionContext,
        localization: Localization,
    ): Hue | undefined {
        // color by the first condition the row meets
        const { color } = type.presentation;
        if (color === undefined || "conditions" in color) {
            return color?.conditions.find((each) =>
                ActionContext.matches(each.where, type.table, row, context),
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
        const chosen = schema.union([schema.string(), schema.number()]);

        return value === null || value === undefined
            ? undefined
            : field.choice(chosen.parse(value), localization);
    },

    /** Read an object's title, else its key, else its type and number, else its identifier. */
    title(
        type: ObjectType,
        row: JsonObject,
        localization: Localization,
        key: string | undefined,
    ): string {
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
        else if (
            type.numbering !== undefined &&
            type.numbering.identifier === undefined &&
            type.numbering.prefix === undefined &&
            typeof number === "number"
        ) {
            const name = localization.render(type.declared.title, { count: 1 });

            return `${name} ${number}`;
        }
        // read the identifier people use, such as TRK-214
        else {
            return ObjectAppearance.identifier(type, row, key);
        }
    },

    /** Read the label people read for an object: its key, else its title. */
    label(
        type: ObjectType,
        row: JsonObject,
        localization: Localization,
        key: string | undefined,
    ): string {
        return type.keyed === undefined
            ? ObjectAppearance.title(type, row, localization, key)
            : present(type.readKey(row), `the key of a ${type.name}`);
    },

    /** Read the identifier people use for an object: its number's, such as TRK-214, else its id. */
    identifier(type: ObjectType, row: JsonObject, key: string | undefined): string {
        // read the id for a type without numbering, or an object waiting for its number
        const numbering = type.numbering;
        const id = schema.string().parse(row["id"]);
        const number = row["number"];
        if (numbering === undefined || typeof number !== "number") {
            return id;
        }
        // read a frozen identifier as issued
        else if (numbering.identifier === "frozen") {
            return schema.string().parse(row["identifier"]);
        }
        // refuse a live identifier without the key of the object it counts within
        else if (key === undefined && Numbered.withinType(type) !== undefined) {
            throw new TypeError(
                `the identifier of ${type.name} '${id}' needs the key it counts within`,
            );
        }

        return Numbered.format(numbering, key, number);
    },
};
