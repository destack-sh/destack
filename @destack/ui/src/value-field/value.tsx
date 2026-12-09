import checkIcon from "@destack/icon/phosphor/check";
import { type Field, type ObjectType, ObjectValue } from "@destack/object";
import type { JsonObject } from "@destack/schema";
import * as style from "@destack/style";
import { color, space } from "@destack/theme/tokens.stylex";
import type { Localization } from "@destack/locale";
import { For, type JSX, useLocale } from "@destack/view";
import {
    ObjectChip,
    ObjectChipIcon,
    ObjectChipPreview,
    ObjectChipTitle,
    ObjectChipTrigger,
} from "../object-chip/index.ts";
import { ChoiceIcon } from "../choice-icon/index.ts";
import { Icon } from "../icon/index.ts";
import { Badge } from "../badge/index.ts";
import { Cluster } from "../cluster/index.ts";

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
}

/** Render one field's value by its kind: a choice or an object by its icon and title. */
export function Value(properties: ValueProperties): JSX.Element {
    const locale = useLocale();

    return <>{draw(properties.value, locale)}</>;
}

/** The properties of an object's field value. */
export interface ObjectFieldValueProperties {
    /** The object's type. */
    readonly object: ObjectType;
    /** The object's row. */
    readonly row: JsonObject;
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

    return <Value value={value()} />;
}

/** Draw a value by its kind, in a reader's locale. */
function draw(value: ObjectValue, locale: Localization): JSX.Element {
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
    } else if (value.kind === "duration") {
        return <span {...style.attrs(styles.number)}>{locale.duration(value.value)}</span>;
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
    // show a list of texts as badges
    else if (value.kind === "texts") {
        return (
            <Cluster space="1">
                <For each={value.value}>
                    {(text) => (
                        <Badge variant="soft" color="gray">
                            {text}
                        </Badge>
                    )}
                </For>
            </Cluster>
        );
    }
    // show another object or a principal as its chip
    else if (value.kind === "reference" || value.kind === "subject") {
        return (
            <ObjectChip reference={value.value}>
                <ObjectChipTrigger variant="plain">
                    <ObjectChipIcon />
                    <ObjectChipTitle />
                </ObjectChipTrigger>
                <ObjectChipPreview />
            </ObjectChip>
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
