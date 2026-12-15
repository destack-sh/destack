import { t } from "@destack/locale";
import { Place } from "@destack/object";
import { present } from "@destack/schema";
import * as style from "@destack/style";
import { type ObjectReference, ObjectTypeReference } from "@destack/sync";
import { space } from "@destack/theme/tokens.stylex";
import type { View } from "@destack/view/declare";
import {
    type Accessor,
    createMemo,
    For,
    type JSX,
    type LookupObject,
    place,
    Show,
    useAppearance,
    useLocale,
    useLocation,
    useObjects,
    useSelection,
} from "@destack/view";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../empty/index.ts";
import { ChoiceIcon } from "../choice-icon/index.ts";
import { FieldSizeContext } from "../field/index.ts";
import { Header, HeaderIcon, HeaderTitle } from "../header/index.ts";
import { type ElementProperties, renderElement } from "../render/index.ts";
import {
    ObjectProperties,
    ObjectPropertiesTitle,
    ObjectPropertiesValues,
    ObjectProperty,
    ObjectPropertyLine,
} from "../object-properties/index.ts";
import { ObjectTitleInput } from "../object-header/index.ts";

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

/** Follow the objects a tab inspects by type: its selection, else those its location shows. */
export function useInspected(view: View): Accessor<readonly (readonly ObjectReference[])[]> {
    const selection = useSelection();
    const [location] = useLocation(view);

    return () => {
        // take the selection, else what the location shows
        const selected = selection.items();
        const inspected = selected.length > 0 ? selected : Object.values(location().objects);

        // group them by type, each type where its first object stands
        const groups = new Map<string, ObjectReference[]>();
        for (const reference of inspected) {
            const key = ObjectTypeReference.key(reference);
            groups.set(key, [...(groups.get(key) ?? []), reference]);
        }

        return [...groups.values()];
    };
}

/** Render an inspector's header: the one object's icon and title, else how many it inspects. */
export function InspectorHeader(properties: {
    /** The objects it inspects. */
    readonly references: readonly ObjectReference[];
}): JSX.Element {
    // read the objects, the first of which titles the header alone
    const locale = useLocale();
    const found = useObjects(() => properties.references);

    // count several by their one type's name, else as objects
    const title = () => {
        // read the count as written, and the objects' types
        const count = properties.references.length;
        const types = new Set(found().map((object) => object.type));
        const [type] = types;
        const number = locale().number(count);

        return types.size === 1 && type !== undefined
            ? locale().render(t`${number} ${locale().render(type.declared.title, { count })}`)
            : locale().render(t`${number} objects`);
    };

    return (
        <Show when={properties.references.length > 0}>
            <Header>
                <Show
                    when={properties.references.length === 1 && found()[0]}
                    keyed
                    fallback={<HeaderTitle>{title()}</HeaderTitle>}
                >
                    {(object) => <InspectorTitle object={object} />}
                </Show>
            </Header>
        </Show>
    );
}

/** Render a found object's icon and title in a header. */
function InspectorTitle(properties: { readonly object: LookupObject }): JSX.Element {
    const appearance = useAppearance(properties.object.type);
    const shown = () => appearance(properties.object.row);

    return (
        <>
            {/* Icon, where its type shows one */}
            <Show when={shown().icon !== undefined && shown()} keyed>
                {(each) => (
                    <HeaderIcon>
                        <ChoiceIcon
                            choice={{
                                value: properties.object.row.id,
                                title: each.title,
                                icon: each.icon,
                                color: each.color,
                            }}
                        />
                    </HeaderIcon>
                )}
            </Show>
            <HeaderTitle>
                <ObjectTitleInput object={properties.object.type} row={properties.object.row} />
            </HeaderTitle>
        </>
    );
}

/** The properties of inspected objects of one type. */
export interface InspectorObjectProperties {
    /** The objects, one or several set together. */
    readonly references: readonly ObjectReference[];
    /** What the inspector shows of the objects. */
    readonly children: JSX.Element;
}

/** Render inspected objects' groups of properties below each other, set through their place. */
export function InspectorObject(properties: InspectorObjectProperties): JSX.Element {
    // set one object as the current one, several as a selection
    const placed = () => {
        const [first] = properties.references;

        return properties.references.length === 1 && first !== undefined
            ? Place.current(first)
            : Place.selected(properties.references);
    };

    return (
        <div ref={place(placed)} {...style.attrs(styles.object)}>
            {properties.children}
        </div>
    );
}

/** Render the properties objects of one type declare, the empty state once all are gone. */
export function InspectorProperties(properties: {
    /** The objects, one or several set together. */
    readonly references: readonly ObjectReference[];
}): JSX.Element {
    const found = useObjects(() => properties.references);

    return (
        <Show when={found().length > 0} fallback={<InspectorEmpty />}>
            <InspectorPropertiesValues objects={found()} />
        </Show>
    );
}

/** Render the inspector a frame draws where its view declares none: the objects' properties. */
export function InspectorPanel(properties: { readonly view: View }): JSX.Element {
    const inspected = useInspected(properties.view);

    return (
        <>
            <InspectorHeader references={inspected().flat()} />
            <Inspector>
                <For each={inspected()} fallback={<InspectorEmpty />}>
                    {(references) => (
                        <InspectorObject references={references}>
                            <InspectorProperties references={references} />
                        </InspectorObject>
                    )}
                </For>
            </Inspector>
        </>
    );
}

/** Render the properties found objects' type declares. */
function InspectorPropertiesValues(properties: {
    readonly objects: readonly LookupObject[];
}): JSX.Element {
    // read the objects' one type, and its lines anew only when the type changes, then their rows
    const locale = useLocale();
    const type = createMemo(() => present(properties.objects[0], "an inspected object").type);
    const lines = createMemo(() => ObjectProperty.lines(type(), type().properties));
    const rows = () => properties.objects.map((object) => object.row);

    return (
        <ObjectProperties>
            <ObjectPropertiesTitle>
                {locale().render(t.context("title")`Properties`)}
            </ObjectPropertiesTitle>
            <ObjectPropertiesValues>
                <For each={lines()}>
                    {(names) => <ObjectPropertyLine object={type()} rows={rows()} names={names} />}
                </For>
            </ObjectPropertiesValues>
        </ObjectProperties>
    );
}
