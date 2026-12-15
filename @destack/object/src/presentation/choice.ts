import type { SwatchName } from "@destack/style";
import { type Localization, t } from "@destack/locale";
import type { ActionContext } from "../declare/template.ts";
import { canonicalize, type JsonObject, type JsonValue } from "@destack/schema";
import type { ObjectReference } from "@destack/sync";
import type { Hit } from "../client/search.ts";
import type { ObjectType } from "../object/object.ts";
import type { FieldChoice } from "../field/choice.ts";
import type { Field } from "../field/field.ts";
import type { Icon } from "../trait/presentable.ts";
import type { ObjectGroup, ObjectView } from "./view.ts";

/** One of the values a person picks, groups or filters by, with how it looks. */
export interface Choice {
    /** The value. */
    readonly value: JsonValue;
    /** The title. */
    readonly title: string;
    /** The icon, none without one. */
    readonly icon?: Icon | undefined;
    /** The color, none without one. */
    readonly color?: SwatchName | undefined;
    /** One sentence on when to choose it, none without one. */
    readonly description?: string | undefined;
    /** The passage a search matched, none without one. */
    readonly excerpt?: string | undefined;
    /** The values an object's card shows by field name, none for a plain value. */
    readonly card?: JsonObject | undefined;
    /** Whether an object's title reads untitled, as it has none of its own. */
    readonly isUntitled?: boolean | undefined;
}

/** One of the values a person picks, groups or filters by, with how it looks. */
export const Choice = {
    /** Report whether a person may pick a choice: an active one, or an archived one held. */
    isOffered({ value, archivedAt }: FieldChoice, held?: JsonValue): boolean {
        return archivedAt === undefined || value === held;
    },

    /** Report whether two lists of choices are the same, each choice looking the same. */
    isSame(one: readonly Choice[], other: readonly Choice[]): boolean {
        return (
            one.length === other.length &&
            one.every((choice, i) => canonicalize(choice) === canonicalize(other[i] ?? null))
        );
    },

    /** Read a field's value as a choice in a locale, titled as stored without a title. */
    of(
        { value, title, icon, color, description }: FieldChoice,
        localization: Localization,
    ): Choice {
        return {
            value,
            title: title === undefined ? String(value) : localization.render(title),
            ...(icon === undefined ? {} : { icon: { icon } }),
            ...(color === undefined ? {} : { color }),
            ...(description === undefined ? {} : { description: localization.render(description) }),
        };
    },

    /** The choice of the objects without a listed value, titled as their field labels it. */
    none(localization: Localization, field: Field | undefined): Choice {
        const title = field?.none ?? t.context("option")`No value`;

        return { value: null, title: localization.render(title) };
    },

    /** Read an object as a choice in a locale, as its type presents its row where it shows. */
    object(
        type: ObjectType,
        reference: ObjectReference,
        row: JsonObject,
        context: ActionContext,
        localization: Localization,
    ): Choice {
        return { value: reference, ...type.appearance(row, context, localization) };
    },

    /** Read a view's group as a choice in a locale: none, its referenced object, or its value. */
    group(
        type: ObjectType,
        view: ObjectView,
        group: ObjectGroup,
        context: ActionContext,
        localization: Localization,
    ): Choice {
        // every object, or those without a value as the field titles them
        if (group.by === null) {
            return Choice.none(localization, undefined);
        } else if (group.value === null) {
            return Choice.none(localization, type.grouping(view, group.by).field);
        }

        // read the field the group groups by, and the type it refers to
        const { field, kind } = type.grouping(view, group.by);
        const target = field.target?.();

        // an initial, as it is
        if (kind === "initial") {
            return { value: group.value, title: String(group.value) };
        }
        // a referenced object, as its type presents it
        else if (group.object !== undefined && target !== undefined) {
            return {
                value: group.value,
                ...target.appearance(group.object, context, localization),
            };
        }
        // a value of the field
        else {
            return field.choice(group.value, localization);
        }
    },

    /** Read a search's hit as a choice in a locale, as it looks where it shows. */
    hit(
        { type, reference, row, excerpt }: Hit,
        context: ActionContext,
        localization: Localization,
    ): Choice {
        return {
            ...Choice.object(type, reference, row, context, localization),
            ...(excerpt === undefined ? {} : { excerpt }),
        };
    },
};
