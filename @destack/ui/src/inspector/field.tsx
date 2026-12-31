import {
    type Action,
    type ActionInput,
    type ObjectRow,
    type ObjectType,
    Place,
} from "@destack/object";
import { type JsonValue, present } from "@destack/schema";
import * as style from "@destack/style";
import { size, space } from "@destack/theme/tokens.stylex";
import type { ObjectReference } from "@destack/sync";
import {
    type Accessor,
    createContext,
    createSignal,
    type JSX,
    omit,
    place,
    Show,
    useAction,
    useActions,
    useContext,
    useEnvironment,
    useLocale,
    useObjects,
} from "@destack/view";
import {
    ObjectPropertyControl,
    ObjectPropertyMember,
    PropertyLockContext,
} from "../object-properties/index.ts";
import { type ElementProperties, renderElement } from "../render/index.ts";
import { ValueField, ValueInput, ValueLineContext } from "../value-field/index.ts";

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
    // group buttons from the line's start, the first icon at its edge
    actions: {
        display: "flex",
        alignItems: "center",
        gap: space[1],
        minHeight: size.row,
        marginInline: `calc(-1 * ${space[1]})`,
    },
});

/** The rows of the objects an inspector shows. */
export const InspectorRowsContext = createContext<Accessor<readonly ObjectRow[]> | null>(null);

/** The properties of a line of an inspector, the native element's attributes included. */
export type InspectorLineProperties = Omit<JSX.HTMLAttributes<HTMLDivElement>, "class"> &
    ElementProperties;

/** The properties of a line of compact fields. */
export type InspectorFieldGroupProperties = InspectorLineProperties & {
    /** The objects whose fields it sets, the inspected ones by default. */
    readonly objects?: readonly ObjectReference[] | undefined;
};

/** Render a line of compact fields side by side, such as X and Y. */
export function InspectorFieldGroup(properties: InspectorFieldGroupProperties): JSX.Element {
    const rest = omit(properties, "objects");
    const line = () => renderElement("div", "inspector-field-group", rest, styles.fields);

    return (
        <Show when={properties.objects !== undefined} fallback={line()}>
            <RelatedRows objects={properties.objects ?? []}>{line()}</RelatedRows>
        </Show>
    );
}

/** Give the fields within the rows of other objects than the inspected ones. */
function RelatedRows(properties: {
    /** The objects. */
    readonly objects: readonly ObjectReference[];
    /** The fields. */
    readonly children: JSX.Element;
}): JSX.Element {
    const found = useObjects(() => properties.objects);

    return (
        <InspectorRowsContext value={() => found().map((object) => object.row)}>
            <div ref={place(() => Place.objects(properties.objects))}>{properties.children}</div>
        </InspectorRowsContext>
    );
}

/** Lock the fields within while an object they lie in refuses changes, such as in the archive. */
export function InspectorEnclosure(properties: {
    /** The objects that the inspected ones lie in. */
    readonly objects: readonly ObjectReference[];
    /** Whether the app locks them besides, such as on a locked canvas. */
    readonly isLocked?: boolean;
    /** The fields. */
    readonly children: JSX.Element;
}): JSX.Element {
    // follow the phases of the objects around
    const { clock } = useEnvironment();
    const found = useObjects(() => properties.objects);
    const isLocked = () =>
        properties.isLocked === true ||
        found().some(({ type, row }) => type.lifecycle.isLocked(row, clock.now()));

    return <PropertyLockContext value={isLocked}>{properties.children}</PropertyLockContext>;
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
    /** The action that sets the member by an input of its name, the field's setter by default. */
    readonly action?: Action;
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
                            action={properties.action}
                        />
                    )}
                </Show>
            </div>
        </ValueLineContext>
    );
}

/** Render the one input of an action as a compact field, while the page runs the action. */
export function InspectorActionField(properties: {
    /** The action. */
    readonly action: Action;
}): JSX.Element {
    // follow the values that the action's handler tells
    const actions = useActions();
    const [element, setElement] = createSignal<HTMLElement | undefined>(undefined, {
        ownedWrite: true,
    });
    const own = useAction(() => ({ action: properties.action, element: element() ?? null }));

    return (
        <Show when={own.input()}>
            {(input) => (
                <InspectorInputField
                    ref={setElement}
                    input={input()}
                    values={own.values()}
                    onValueChange={(value) =>
                        actions.apply(properties.action, element() ?? null, {
                            [input().name]: value,
                        })
                    }
                />
            )}
        </Show>
    );
}

/** Render an input of an action as a compact field. */
export function InspectorInputField(
    properties: Pick<InspectorLineProperties, "ref"> & {
        /** The input. */
        readonly input: ActionInput;
        /** The values it has, several where they differ. */
        readonly values: readonly JsonValue[];
        /** Handle the value changing. */
        readonly onValueChange: (value: JsonValue) => unknown;
    },
): JSX.Element {
    const locale = useLocale();

    return (
        <ValueLineContext value="letter">
            <div
                ref={properties.ref}
                data-slot="inspector-input-field"
                {...style.attrs(styles.field)}
            >
                <ValueField<JsonValue | undefined>
                    value={properties.values[0]}
                    mixed={properties.values.length > 1}
                    onValueChange={(value) => properties.onValueChange(value ?? null)}
                    aria-label={properties.input.title(locale())}
                    icon={properties.input.icon}
                    required
                >
                    {(attributes) => <ValueInput {...attributes} type={properties.input.type} />}
                </ValueField>
            </div>
        </ValueLineContext>
    );
}
