import checkIcon from "@destack/icon/phosphor/check";
import {
    type Choice,
    type Field,
    type ObjectRow,
    type ObjectType,
    ObjectValue,
} from "@destack/object";
import * as style from "@destack/style";
import { color, space } from "@destack/theme/tokens.stylex";
import type { Localization } from "@destack/locale";
import { type JSX, Show, useLocale } from "@destack/view";
import { useChoice } from "../avatar/index.ts";
import { ChoiceIcon } from "../choice-icon/index.ts";
import { Icon } from "../icon/index.ts";

/** The text an absent value shows, a dash muted beside present ones. */
export const ABSENT = "–";

/** The styles of a value: a choice's icon beside its title, and absence muted. */
const styles = style.create({
    choice: {
        display: "inline-flex",
        alignItems: "center",
        gap: space[1],
        minWidth: 0,
    },
    title: {
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
    },
    absent: {
        color: color.mutedForeground,
    },
    number: {
        fontVariantNumeric: "tabular-nums",
    },
});

/** The properties of a field's value. */
export interface ValueProperties {
    /** The value, as its field's type reads it. */
    readonly value: ObjectValue;
    /** The object a reference or a subject points to, as a choice, none to show its identifier. */
    readonly related?: Choice | undefined;
}

/** Render one field's value by its kind: a choice or an object by its icon and title. */
export function Value(properties: ValueProperties): JSX.Element {
    const locale = useLocale();

    return <>{draw(properties.value, properties.related, locale)}</>;
}

/** The properties of an object's field value. */
export interface ObjectFieldValueProperties {
    /** The object's type. */
    readonly object: ObjectType;
    /** The object. */
    readonly row: ObjectRow;
    /** The field's name, or a property's as `properties.size`. */
    readonly name: string;
    /** The fields of the properties people add to the type, by name. */
    readonly properties: Readonly<Record<string, Field>>;
}

/** Render an object's field value as it is, another object or a person by its face. */
export function ObjectFieldValue(properties: ObjectFieldValueProperties): JSX.Element {
    // read the value by its field, a property's under the object's properties
    const locale = useLocale();
    const value = () =>
        ObjectValue.of(
            properties.object,
            properties.name,
            ObjectValue.at(properties.row, properties.name),
            locale,
            properties.properties,
        );

    return (
        <Show
            when={(() => {
                const shown = value();

                return shown.kind === "reference" || shown.kind === "subject" ? shown : undefined;
            })()}
            keyed
            fallback={<Value value={value()} />}
        >
            {(shown) => <RelatedValue value={shown} />}
        </Show>
    );
}

/** Render a value pointing to another object or a person, by the face it follows. */
function RelatedValue(properties: {
    /** The value. */
    readonly value: Extract<ObjectValue, { readonly kind: "reference" | "subject" }>;
}): JSX.Element {
    const related = useChoice(() => properties.value.value);

    return <Value value={properties.value} related={related()} />;
}

/** Draw a value by its kind, in a reader's locale. */
function draw(value: ObjectValue, related: Choice | undefined, locale: Localization): JSX.Element {
    // write text as it is, a number in the reader's format and a time as their date
    if (value.kind === "text") {
        return <span {...style.attrs(styles.title)}>{value.value}</span>;
    } else if (value.kind === "number") {
        return (
            <span {...style.attrs(styles.number)}>{locale.number(value.value, value.format)}</span>
        );
    } else if (value.kind === "time") {
        return <span>{locale.date(value.value, { month: "short", day: "numeric" })}</span>;
    } else if (value.kind === "date") {
        return <span>{locale.plainDate(value.value, { month: "short", day: "numeric" })}</span>;
    }
    // check a true boolean
    else if (value.kind === "boolean" && value.value) {
        return <Icon icon={checkIcon} />;
    }
    // show a choice or a state by its icon and title
    else if (value.kind === "choice" || value.kind === "state") {
        return (
            <span {...style.attrs(styles.choice)}>
                <ChoiceIcon choice={value} />
                <span {...style.attrs(styles.title)}>{value.title}</span>
            </span>
        );
    }
    // show another object or a principal by its icon and title, else by its key
    else if (value.kind === "reference" || value.kind === "subject") {
        return (
            <span {...style.attrs(styles.choice)}>
                {related === undefined ? null : <ChoiceIcon choice={related} />}
                <span {...style.attrs(styles.title)}>{related?.title ?? value.value.id}</span>
            </span>
        );
    }
    // show structure as its JSON, muted
    else if (value.kind === "json") {
        return (
            <span {...style.attrs(styles.absent, styles.title)}>{JSON.stringify(value.value)}</span>
        );
    }

    return <span {...style.attrs(styles.absent)}>{ABSENT}</span>;
}
