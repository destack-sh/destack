import { Choice, type ObjectGroup, type ObjectType, type ObjectView } from "@destack/object";
import { schema } from "@destack/schema";
import { type JSX, Show, useActionContext, useLocale } from "@destack/view";
import { ChoiceIcon } from "../choice-icon/index.ts";
import { ObjectAvatar } from "../avatar/index.ts";

/** The properties of a group's icon. */
export interface ObjectGroupIconProperties {
    /** The type of the objects. */
    readonly object: ObjectType;
    /** The view. */
    readonly view: ObjectView;
    /** The group. */
    readonly group: ObjectGroup;
}

/** Render the icon of a group's value: a referenced object's avatar, or the value's icon. */
export function ObjectGroupIcon(properties: ObjectGroupIconProperties): JSX.Element {
    // read the group's referenced object, none for a value of the field
    const locale = useLocale();
    const context = useActionContext();
    const choice = () =>
        Choice.group(properties.object, properties.view, properties.group, context(), locale());
    const referenced = () => {
        const { object: row, by } = properties.group;
        const target =
            by === null
                ? undefined
                : properties.object.grouping(properties.view, by).field.target?.();

        return row === undefined || target === undefined
            ? null
            : target.reference(
                  schema.string().parse(row["scope"]),
                  schema.string().parse(row["id"]),
              );
    };

    return (
        <Show when={referenced()} fallback={<ChoiceIcon choice={choice()} />}>
            {(reference) => <ObjectAvatar reference={reference()} size="sm" />}
        </Show>
    );
}
