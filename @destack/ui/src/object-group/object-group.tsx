import { Choice, type ObjectGroup, type ObjectType, type Layout } from "@destack/object";
import { type JsonObject, schema } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import { type JSX, Show, useActionContext, useLocale } from "@destack/view";
import { ChoiceIcon } from "../choice-icon/index.ts";
import { ObjectAvatar, ObjectTitle, ReferenceIcon } from "../avatar/index.ts";

/** The properties of a group's icon or title. */
export interface ObjectGroupProperties {
    /** The type of the objects. */
    readonly object: ObjectType;
    /** The layout. */
    readonly layout: Layout;
    /** The group. */
    readonly group: ObjectGroup<JsonObject>;
}

/** Render the icon of a group's value: a person's avatar, an object's icon or a choice's icon. */
export function ObjectGroupIcon(properties: ObjectGroupProperties): JSX.Element {
    // read the value as the layout shows it
    const locale = useLocale();
    const context = useActionContext();
    const choice = () =>
        Choice.group(properties.object, properties.layout, properties.group, context(), locale());

    // show the avatar of a principal
    const isPerson = () => {
        const { field: name } = properties.group;

        return (
            name !== null &&
            properties.object.grouping(properties.layout, name).field.valueType.kind === "person"
        );
    };

    return (
        <Show when={referenceOf(properties)} fallback={<ChoiceIcon choice={choice()} />}>
            {(reference) => (
                <Show when={isPerson()} fallback={<ReferenceIcon reference={reference()} />}>
                    <ObjectAvatar reference={reference()} size="xs" />
                </Show>
            )}
        </Show>
    );
}

/** Render the title of a group's value: its object's title, or the value's. */
export function ObjectGroupTitle(properties: ObjectGroupProperties): JSX.Element {
    // read the value as the layout shows it
    const locale = useLocale();
    const context = useActionContext();
    const choice = () =>
        Choice.group(properties.object, properties.layout, properties.group, context(), locale());

    return (
        <Show when={referenceOf(properties)} fallback={<>{choice().title}</>}>
            {(reference) => <ObjectTitle reference={reference()} />}
        </Show>
    );
}

/** Read the object or person a group's value refers to, null for a value of the field. */
function referenceOf(properties: ObjectGroupProperties): ObjectReference | null {
    // read no reference without a value
    const { object: row, field: name, value, rows } = properties.group;
    if (name === null || value === null) {
        return null;
    }

    // read the listed object, else the person its first row refers to
    const { field } = properties.object.grouping(properties.layout, name);
    const target = field.target?.();
    if (row !== undefined && target !== undefined) {
        return target.reference(
            schema.string().parse(row["scope"]),
            schema.string().parse(row["id"]),
        );
    }

    return ObjectReference.safeParse(rows[0]?.[name]).data ?? null;
}
