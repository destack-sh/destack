import { JsonKey, type Moment } from "@destack/db";
import { type Localization, type Message, t } from "@destack/locale";
import { type JsonObject, schema } from "@destack/schema";
import type { ObjectReference } from "@destack/sync";
import type { Field } from "../field/field.ts";
import type { ObjectType } from "../object/object.ts";
import { ObjectAppearance } from "./appearance.ts";
import { ObjectValue } from "./value.ts";
import { ObjectView } from "./view.ts";

/** The title of a detail's one section when its type declares none. */
const DEFAULT_SECTION = t.context("title")`Details`;

/** The title of a detail's section of the space's properties. */
const PROPERTIES_SECTION = t.context("title")`Properties`;

/** The most fields a detail's key section shows when its type names none. */
const KEY_FIELDS = 3;

/** One field of an object and its value. */
export interface ObjectField {
    /** The field's name. */
    readonly field: string;
    /** The field's label as declared or as a person named a property, absent to show its name. */
    readonly label: Message | string | undefined;
    /** The field's value, by what it means. */
    readonly value: ObjectValue;
}

/** One titled group of an object's fields. */
export interface ObjectSection {
    /** The section's title, in the detail's locale. */
    readonly title: string;
    /** Its fields. */
    readonly fields: readonly ObjectField[];
}

/** The objects of one type that reference an object, as a view filtered to it. */
export interface ObjectRelated {
    /** The referencing type, by name. */
    readonly type: string;
    /** Its reference field pointing to the object. */
    readonly field: string;
    /** The view of the referencing objects. */
    readonly view: ObjectView;
}

/** One object in detail: its reference, appearance, sections and referrers. */
export interface ObjectDetail {
    /** The object. */
    readonly reference: ObjectReference;
    /** How it looks. */
    readonly appearance: ObjectAppearance;
    /** Its fields, in titled sections. */
    readonly sections: readonly ObjectSection[];
    /** The objects that reference it, one view per referencing field. */
    readonly related: readonly ObjectRelated[];
}

/** One object in detail, read from its row through its type's presentation. */
export const ObjectDetail = {
    /** Read an object's key fields as one section, its title in a locale. */
    key(
        type: ObjectType,
        row: JsonObject,
        moment: Moment,
        localization: Localization,
        key: string | undefined,
        properties: Readonly<Record<string, Field>> = {},
    ): ObjectDetail {
        const names = ObjectDetail.keys(type);

        return {
            ...identify(type, row, moment, localization, key),
            sections: [
                {
                    title: localization.render(DEFAULT_SECTION),
                    fields: names.map((name) =>
                        ObjectDetail.field(type, row, name, localization, properties),
                    ),
                },
            ],
            related: [],
        };
    },

    /** Read an object's fields and properties in sections, and its referrers among some types. */
    full(
        type: ObjectType,
        row: JsonObject,
        types: readonly ObjectType[],
        moment: Moment,
        localization: Localization,
        key: string | undefined,
        properties: Readonly<Record<string, Field>> = {},
    ): ObjectDetail {
        // take the declared sections, else one with every shown field, then the active properties
        const declared = type.presentation.page;
        const sections = [
            ...(declared?.sections ?? [
                { title: DEFAULT_SECTION, fields: ObjectDetail.shown(type) },
            ]),
            ...(Object.keys(properties).length === 0
                ? []
                : [{ title: PROPERTIES_SECTION, fields: Object.keys(properties) }]),
        ];

        // list each reference field of the given types that points to this type, or those declared
        const id = schema.string().parse(row["id"]);
        const named = declared?.related;
        const related = types
            .flatMap((other) =>
                Object.entries(other.fields).flatMap(([field, declaredField]) =>
                    declaredField.target?.().same(type) === true
                        ? [{ type: other.name, title: other.definition.title, field }]
                        : [],
                ),
            )
            .filter((each) => named === undefined || named.includes(`${each.type}.${each.field}`))
            .map((each) => ({
                type: each.type,
                field: each.field,
                view: {
                    name: relatedName(each.type, each.field),
                    title: each.title,
                    where: { [each.field]: { id } },
                    layout: { kind: "table" as const },
                },
            }));

        return {
            ...identify(type, row, moment, localization, key),
            sections: sections.map((section) => ({
                title: localization.render(section.title),
                fields: section.fields.map((name) =>
                    ObjectDetail.field(type, row, name, localization, properties),
                ),
            })),
            related,
        };
    },

    /** List a type's key fields: its declared card's, else its first shown ones. */
    keys(type: ObjectType): readonly string[] {
        return type.presentation.card ?? ObjectDetail.shown(type).slice(0, KEY_FIELDS);
    },

    /** List the fields a type shows beside its title. */
    shown(type: ObjectType): string[] {
        // leave out the presentation's own fields
        const { presentation } = type;
        const presented = new Set(
            [presentation.title, presentation.icon, presentation.color, presentation.cover].flatMap(
                (piece) =>
                    piece === undefined
                        ? []
                        : typeof piece === "string"
                          ? [piece]
                          : "field" in piece
                            ? [piece.field]
                            : [],
            ),
        );

        return Object.entries(type.fields)
            .filter(
                ([name, field]) =>
                    !presented.has(name) && field.type !== "text" && field.type !== "json",
            )
            .map(([name]) => name);
    },

    /** Read one field or property of an object. */
    field(
        type: ObjectType,
        row: JsonObject,
        name: string,
        localization: Localization,
        properties: Readonly<Record<string, Field>> = {},
    ): ObjectField {
        return {
            field: name,
            label: type.field(name, properties)?.label,
            value: ObjectValue.of(type, name, JsonKey.read(row, name), localization, properties),
        };
    },
};

/** Read what an object is and how it looks. */
function identify(
    type: ObjectType,
    row: JsonObject,
    moment: Moment,
    localization: Localization,
    key: string | undefined,
) {
    const scope = schema.string().parse(row["scope"]);
    const id = schema.string().parse(row["id"]);

    return {
        reference: type.reference(scope, id),
        appearance: ObjectAppearance.of(type, row, moment, localization, key),
    };
}

/** Build the key of the view of a type's objects referring to one, such as `tasks-by-list-id`. */
function relatedName(type: string, field: string): string {
    return [type, "by", field]
        .map((word) => word.replaceAll(/[A-Z]/gu, (upper) => `-${upper.toLowerCase()}`))
        .join("-");
}
