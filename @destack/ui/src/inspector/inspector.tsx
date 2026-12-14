import { t } from "@destack/locale";
import { Place } from "@destack/object";
import * as style from "@destack/style";
import type { ObjectReference } from "@destack/sync";
import { space } from "@destack/theme/tokens.stylex";
import type { View } from "@destack/view/declare";
import {
    type Accessor,
    For,
    type JSX,
    type LookupObject,
    place,
    Show,
    useAppearance,
    useLocale,
    useLocation,
    useObject,
    useSelection,
} from "@destack/view";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../empty/index.ts";
import { FieldSizeContext } from "../field/index.ts";
import { type ElementProperties, renderElement } from "../render/index.ts";
import {
    ObjectProperties,
    ObjectPropertiesTitle,
    ObjectPropertiesValues,
    ObjectProperty,
} from "../object-properties/index.ts";

/** The styles of an inspector. */
const styles = style.create({
    inspector: {
        display: "flex",
        flexDirection: "column",
        gap: space[6],
        padding: space[4],
    },
    // stack an object's groups of properties as the inspector stacks its objects
    object: {
        display: "flex",
        flexDirection: "column",
        gap: space[6],
    },
});

/** The properties of an inspector's parts, the native element's attributes included. */
export type InspectorElementProperties = Omit<JSX.HTMLAttributes<HTMLDivElement>, "class"> &
    ElementProperties;

/** Render an inspector: the objects a tab inspects, below each other. */
export function Inspector(properties: InspectorElementProperties): JSX.Element {
    // set its fields small, as a dense sheet of properties
    return (
        <FieldSizeContext value="sm">
            {renderElement("div", "inspector", properties, styles.inspector)}
        </FieldSizeContext>
    );
}

/** Render what an inspector shows without objects: how to select one. */
export function InspectorEmpty(): JSX.Element {
    const locale = useLocale();

    return (
        <Empty>
            <EmptyHeader>
                <EmptyTitle>{locale().render(t.context("title")`No selection`)}</EmptyTitle>
                <EmptyDescription>
                    {locale().render(t`Select an object to see and change it here.`)}
                </EmptyDescription>
            </EmptyHeader>
        </Empty>
    );
}

/** Follow the objects a tab inspects: its selection, else the objects its location shows. */
export function useInspected(view: View): Accessor<readonly ObjectReference[]> {
    const selection = useSelection();
    const [location] = useLocation(view);

    return () => {
        const selected = selection.items();

        return selected.length > 0 ? selected : Object.values(location().objects);
    };
}

/** The properties of an inspected object. */
export interface InspectorObjectProperties {
    /** The object. */
    readonly reference: ObjectReference;
    /** What the inspector shows of the object. */
    readonly children: JSX.Element;
}

/** Render an inspected object's groups of properties below each other, set through its place. */
export function InspectorObject(properties: InspectorObjectProperties): JSX.Element {
    return (
        <div ref={place(() => Place.current(properties.reference))} {...style.attrs(styles.object)}>
            {properties.children}
        </div>
    );
}

/** Render an object's title and the properties its type declares, the empty state once gone. */
export function InspectorProperties(properties: {
    readonly reference: ObjectReference;
}): JSX.Element {
    const found = useObject(() => properties.reference);

    return (
        <Show when={found()} keyed fallback={<InspectorEmpty />}>
            {(object) => <InspectorPropertiesValues object={object} />}
        </Show>
    );
}

/** Render the inspector a frame draws where its view declares none: each object's properties. */
export function InspectorPanel(properties: { readonly view: View }): JSX.Element {
    const inspected = useInspected(properties.view);

    return (
        <Inspector>
            <For each={inspected()} fallback={<InspectorEmpty />}>
                {(reference) => (
                    <InspectorObject reference={reference}>
                        <InspectorProperties reference={reference} />
                    </InspectorObject>
                )}
            </For>
        </Inspector>
    );
}

/** Render a found object's title and the properties its type declares. */
function InspectorPropertiesValues(properties: { readonly object: LookupObject }): JSX.Element {
    const { type, row } = properties.object;
    const appearance = useAppearance(type);

    return (
        <ObjectProperties>
            <ObjectPropertiesTitle>{appearance(row).title}</ObjectPropertiesTitle>
            <ObjectPropertiesValues>
                <For each={type.properties}>
                    {(name) => <ObjectProperty object={type} row={row} name={name} />}
                </For>
            </ObjectPropertiesValues>
        </ObjectProperties>
    );
}
