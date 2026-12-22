import type { IconDrawing, IconName } from "@destack/icon";
import { ValueType } from "@destack/object";
import { type JSX, omit } from "@destack/view";
import { Icon, type IconProperties } from "../icon/index.ts";

/** The properties of a value's icon, with its icon's own. */
export type ValueIconProperties = Omit<IconProperties, "icon"> & {
    /** The icon in place of its kind's. */
    readonly icon?: IconDrawing | IconName | undefined;
    /** What the value is: its kind, and the schema JSON of it meets. */
    readonly type: Parameters<typeof ValueType.icon>[0];
};

/** Render the icon of a kind of value, another where it is given. */
export function ValueIcon(properties: ValueIconProperties): JSX.Element {
    // take the given icon, else the type's
    const icon = () => properties.icon ?? ValueType.icon(properties.type);
    const rest = omit(properties, "type", "icon");

    return <Icon {...rest} icon={icon()} />;
}
