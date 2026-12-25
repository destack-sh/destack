import { type Search } from "@destack/db";
import { IconName } from "@destack/icon";
import type { SwatchName } from "@destack/style";
import { type Localization, type Message, t } from "@destack/locale";
import type { ActionContext } from "../declare/template.ts";
import {
    canonicalize,
    type JsonObject,
    type JsonValue,
    PlainDate,
    WEEK_DAYS,
} from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import type { Hit } from "../client/search.ts";
import type { ObjectType } from "../object/object.ts";
import type { ChoiceValue, FieldChoice } from "../field/choice.ts";
import { TextSpan } from "../sequence/mark.ts";
import { ObjectAppearance } from "./appearance.ts";
import type { Field } from "../field/field.ts";
import type { Icon } from "../trait/presentable.ts";
import { ValueType } from "./value.ts";
import type { ObjectGroup, Layout, Period } from "./layout.ts";

/** The titles of the groups of times near today. */
const NEAR: ReadonlyMap<ChoiceValue, Message> = new Map([
    ["earlier-this-month", t.context("title")`Earlier this month`],
    ["last-7-days", t.context("title")`Last 7 days`],
    ["yesterday", t.context("title")`Yesterday`],
    ["today", t.context("title")`Today`],
    ["tomorrow", t.context("title")`Tomorrow`],
    ["next-7-days", t.context("title")`Next 7 days`],
    ["later-this-month", t.context("title")`Later this month`],
]);

/** The date formats of the periods. */
const PERIOD_FORMATS: Readonly<Record<Period, Intl.DateTimeFormatOptions>> = {
    relative: { month: "long", year: "numeric" },
    day: { weekday: "long", day: "numeric", month: "long", year: "numeric" },
    week: { day: "numeric", month: "long", year: "numeric" },
    month: { month: "long", year: "numeric" },
    year: { year: "numeric" },
};

/** One of the values a person picks, groups or filters by, with how it looks. */
export interface Choice {
    /** The value. */
    readonly value: JsonValue;
    /** The title. */
    readonly title: string;
    /** The icon, none without one. */
    readonly icon?: Icon | undefined;
    /** Whether the object shows a picture or initials. */
    readonly isPortrait?: boolean | undefined;
    /** The color, none without one. */
    readonly color?: SwatchName | undefined;
    /** One sentence on when to choose it, none without one. */
    readonly description?: string | undefined;
    /** The passage a search matched, with its inline nodes, none without one. */
    readonly excerpt?: readonly TextSpan[] | undefined;
    /** The title of the type a search found, such as Note. */
    readonly typeTitle?: string | undefined;
    /** The plural title of the choice's type, such as Notes. */
    readonly typePlural?: string | undefined;
    /** The identifier people use for a numbered object a search found, such as TASK-1. */
    readonly identifier?: string | undefined;
    /** The object it is in. */
    readonly parent?: ObjectReference | undefined;
    /** When a search's object last changed, in milliseconds since the epoch. */
    readonly updatedAt?: number | undefined;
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

    /** Report whether two choices look the same, icons by reference. */
    isSame(one: Choice, other: Choice): boolean {
        return (
            canonicalize(one.value) === canonicalize(other.value) &&
            one.title === other.title &&
            isSameIcon(one.icon, other.icon) &&
            one.isPortrait === other.isPortrait &&
            one.color === other.color &&
            one.description === other.description &&
            canonicalize(one.excerpt ?? null) === canonicalize(other.excerpt ?? null) &&
            one.typeTitle === other.typeTitle &&
            one.typePlural === other.typePlural &&
            one.identifier === other.identifier &&
            canonicalize(one.card ?? null) === canonicalize(other.card ?? null) &&
            one.isUntitled === other.isUntitled
        );
    },

    /** Reuse each earlier choice that looks the same, and the earlier list when all do. */
    reuse(earlier: readonly Choice[], choices: readonly Choice[]): readonly Choice[] {
        // take an earlier choice for each that looks the same
        const next = choices.map(
            (choice) => earlier.find((each) => Choice.isSame(each, choice)) ?? choice,
        );
        const isEarlier =
            next.length === earlier.length &&
            next.every((choice, index) => choice === earlier[index]);

        return isEarlier ? earlier : next;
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
        // show nobody for a missing person, else the field's own icon
        const title = localization.render(field?.none ?? t.context("option")`No value`);
        if (field === undefined) {
            return { value: null, title };
        }
        const icon =
            field.valueType.kind === "person"
                ? "circle-user-dashed"
                : (field.icon ?? ValueType.icon(field.valueType));

        return { value: null, title, icon: { icon } };
    },

    /** Make an object a choice, valued by its reference and looking as it appears. */
    object(reference: ObjectReference, appearance: ObjectAppearance): Choice {
        return { value: reference, ...appearance };
    },

    /** Read a layout's group as a choice in a locale: none, its referenced object, or its value. */
    group(
        type: ObjectType,
        layout: Layout,
        group: Pick<ObjectGroup, "field" | "value" | "object">,
        context: ActionContext,
        localization: Localization,
    ): Choice {
        // every object
        if (group.field === null) {
            return Choice.none(localization, undefined);
        }

        // read the field the group groups by, and the type it refers to
        const { field, by } = type.grouping(layout, group.field);
        const target = field.target?.();
        const none = Choice.none(localization, field);

        // the objects without a value
        if (group.value === null) {
            return by === "value" ? none : { value: null, title: none.title };
        }
        // an initial, as it is
        else if (by === "initial") {
            return { value: group.value, title: String(group.value) };
        }
        // a period of time
        else if (by !== "value") {
            return { value: group.value, title: periodTitle(by, group.value, localization) };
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

    /** Report whether a search found a choice by more than its long text, such as its title. */
    isNamed({ title, identifier, excerpt }: Choice, search: Search): boolean {
        // match its title and identifier, else require a passage without the words
        return (
            search.isIn([title, identifier ?? ""]) ||
            search.excerpt(TextSpan.lines(excerpt ?? [])) === undefined
        );
    },

    /** Read a search's hit of a type as a choice in a locale, as it looks where it shows. */
    hit(
        type: ObjectType,
        { reference, row, excerpt }: Hit,
        context: ActionContext,
        localization: Localization,
    ): Choice {
        // read its parent, edit time and numbered identifier
        const identifier =
            type.numbering === undefined || typeof row["number"] !== "number"
                ? undefined
                : ObjectAppearance.identifier(type, row);
        const parent =
            row["parent"] === undefined || row["parent"] === null
                ? undefined
                : ObjectReference.parse(row["parent"]);
        const updatedAt = row["updatedAt"];

        return {
            ...Choice.object(reference, type.appearance(row, context, localization)),
            ...(excerpt === undefined ? {} : { excerpt }),
            ...(parent === undefined ? {} : { parent }),
            ...(typeof updatedAt === "number" ? { updatedAt } : {}),
            ...(identifier === undefined ? {} : { identifier }),
            typeTitle: localization.capitalize(localization.render(type.title, { count: 1 })),
            typePlural: localization.capitalize(localization.render(type.title, { count: 2 })),
        };
    },
};

/** Report whether two icons are the same, a package's icon by its package and name. */
function isSameIcon(one: Icon | undefined, other: Icon | undefined): boolean {
    // compare icon set icons by name
    if (one !== undefined && other !== undefined && "icon" in one && "icon" in other) {
        return IconName.isSame(one.icon, other.icon);
    }
    // tell an icon set icon apart from anything else
    else if ((one !== undefined && "icon" in one) || (other !== undefined && "icon" in other)) {
        return false;
    }
    // compare emoji, images and no icon as JSON
    else {
        return canonicalize(one ?? null) === canonicalize(other ?? null);
    }
}

/** Write the title of a group of times. */
function periodTitle(by: Period, value: ChoiceValue, localization: Localization): string {
    // write a word near today
    const near = NEAR.get(value);
    if (near !== undefined) {
        return localization.render(near);
    }

    // write the period
    const day = PlainDate.parse(value);
    if (by === "week") {
        return localization.plainDateRange(
            day,
            PlainDate.add(day, { days: WEEK_DAYS - 1 }),
            PERIOD_FORMATS.week,
        );
    }

    return localization.plainDate(day, PERIOD_FORMATS[by]);
}
