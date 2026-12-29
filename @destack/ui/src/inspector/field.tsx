import type { ObjectRow, ObjectType } from "@destack/object";
import { present } from "@destack/schema";
import * as style from "@destack/style";
import { size, space } from "@destack/theme/tokens.stylex";
import { type Accessor, createContext, type JSX, Show, useContext } from "@destack/view";
import { ObjectPropertyControl, ObjectPropertyMember } from "../object-properties/index.ts";
import { type ElementProperties, renderElement } from "../render/index.ts";
import { ValueLineContext } from "../value-field/index.ts";

/** The styles of an inspector's compact fields. */
const styles = style.create({
    // share the width between the fields of a line
    fields: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
        minWidth: 0,
        minHeight: size.row,
    },
    field: {
        flexGrow: 1,
        flexShrink: 1,
        flexBasis: 0,
        minWidth: 0,
    },
    // spread buttons over the line, their icons at its edges
    actions: {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        minHeight: size.row,
        marginInline: `calc(-1 * ${space[1]})`,
    },
});

/** The rows of the objects an inspector shows. */
export const InspectorRowsContext = createContext<Accessor<readonly ObjectRow[]> | null>(null);

/** The properties of a line of an inspector, the native element's attributes included. */
export type InspectorLineProperties = Omit<JSX.HTMLAttributes<HTMLDivElement>, "class"> &
    ElementProperties;

/** Render a line of compact fields side by side, such as X and Y. */
export function InspectorFieldGroup(properties: InspectorLineProperties): JSX.Element {
    return renderElement("div", "inspector-field-group", properties, styles.fields);
}

/** Render a line of buttons, such as the sides to align to. */
export function InspectorActions(properties: InspectorLineProperties): JSX.Element {
    return renderElement("div", "inspector-actions", properties, styles.actions);
}

/** The properties of a compact field. */
export interface InspectorFieldProperties {
    /** The type whose field it sets. */
    readonly object: ObjectType;
    /** The field's name. */
    readonly name: string;
    /** The member of a structured field, the whole field by default. */
    readonly member?: string;
}

/** Render a field of the inspected objects with its mark inside, such as a width. */
export function InspectorField(properties: InspectorFieldProperties): JSX.Element {
    const rows = present(useContext(InspectorRowsContext), "the inspector around a field");

    return (
        <ValueLineContext value="letter">
            <div data-slot="inspector-field" {...style.attrs(styles.field)}>
                <Show
                    when={properties.member}
                    fallback={
                        <ObjectPropertyControl
                            object={properties.object}
                            rows={rows()}
                            name={properties.name}
                        />
                    }
                >
                    {(member) => (
                        <ObjectPropertyMember
                            object={properties.object}
                            rows={rows()}
                            name={properties.name}
                            member={member()}
                        />
                    )}
                </Show>
            </div>
        </ValueLineContext>
    );
}
