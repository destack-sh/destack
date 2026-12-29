import { t } from "@destack/locale";
import { customizable, ObjectAppearance, type ObjectRow, type ObjectType } from "@destack/object";
import { JsonValue } from "@destack/schema";
import * as style from "@destack/style";
import { space } from "@destack/theme/tokens.stylex";
import { createMemo, For, type JSX, Show, useActionContext, useLocale } from "@destack/view";
import { FieldButton } from "../action/index.ts";
import { FieldSizeContext } from "../field/index.ts";
import { Icon } from "../icon/index.ts";
import { PanelAdd, panelAdd } from "../panel/index.ts";
import { touch, touchLines } from "../position/index.ts";
import { ObjectFieldValue, useSchemaInputs } from "../value-field/index.ts";
import { VisuallyHidden } from "../visually-hidden/index.ts";
import {
    ObjectCustomProperties,
    ObjectFieldLabel,
    ObjectProperties,
    ObjectPropertiesTitle,
    ObjectPropertiesValues,
    ObjectPropertyLines,
    ObjectSectionList,
} from "./object-properties.tsx";
import { contentMarker } from "../card/marker.stylex.ts";

/** The styles of the details. */
const styles = style.create({
    // set the details apart from the text below, and stack their lines across the page
    details: {
        justifySelf: "stretch",
        gap: 0,
        paddingBlockEnd: space[4],
    },
    hidden: {
        display: "none",
    },
});

/** Render an object's details on its page. */
export function ObjectDetails(properties: {
    /** The object's type. */
    readonly object: ObjectType;
    /** The object's identifier. */
    readonly of: string;
    /** The details. */
    readonly children: JSX.Element;
}): JSX.Element {
    const locale = useLocale();

    return (
        <FieldSizeContext value="sm">
            <ObjectProperties
                data-slot="object-details"
                xstyle={[contentMarker, touch, touchLines, styles.details]}
            >
                <VisuallyHidden>
                    <ObjectPropertiesTitle>
                        {locale().render(t.context("title")`Details`)}
                    </ObjectPropertiesTitle>
                </VisuallyHidden>
                <ObjectSectionList object={properties.object} of={properties.of}>
                    {properties.children}
                </ObjectSectionList>
            </ObjectProperties>
        </FieldSizeContext>
    );
}

/** Render the properties of some objects, the unset ones in the list of what to add. */
export function ObjectDetailLines(properties: {
    /** The objects' type. */
    readonly object: ObjectType;
    /** The objects' rows. */
    readonly rows: readonly ObjectRow[];
}): JSX.Element {
    // tell the lists whose items stand on lines of their own
    const inputs = useSchemaInputs();
    const isList = (name: string): boolean => {
        const input = properties.object.setterInput(name);

        return input !== undefined && inputs.placement(input.type) === "rows";
    };

    // leave out a property whose condition an object does not meet
    const context = useActionContext();
    const isShown = (name: string): boolean =>
        properties.rows.every((row) =>
            ObjectAppearance.isShown(properties.object, name, row, context()),
        );

    // tell the unset properties apart once for the objects
    const placed = createMemo<{ readonly key: string; readonly unset: ReadonlySet<string> }>(
        (last) => {
            // stay with the objects shown before
            const key = properties.rows.map((row) => row.id).join(" ");
            if (last?.key === key) {
                return last;
            }

            // find the settable properties without a value, unless a card shows them or they are lists
            const unset = properties.object.properties.filter(
                (name) =>
                    !isList(name) &&
                    !properties.object.card.includes(name) &&
                    properties.object.isSettable(name, properties.rows) &&
                    properties.rows.every((row) =>
                        JsonValue.isEmpty(properties.object.value(row, name)),
                    ),
            );

            return { key, unset: new Set(unset) };
        },
    );

    // leave out the group where every property is unset, or only read and without a value
    const hasShown = () =>
        properties.object.properties.some(
            (name) =>
                !placed().unset.has(name) &&
                ((!isList(name) && properties.object.isSettable(name, properties.rows)) ||
                    properties.rows.some(
                        (row) => !JsonValue.isEmpty(properties.object.value(row, name)),
                    )),
        );

    return (
        <>
            {/* The type's own properties */}
            <ObjectPropertiesValues xstyle={!hasShown() && styles.hidden}>
                <ObjectPropertyLines
                    object={properties.object}
                    rows={properties.rows}
                    filter={(name) => !placed().unset.has(name)}
                />
            </ObjectPropertiesValues>

            {/* The properties people add, each by its name */}
            <Show when={properties.object.has(customizable) ? properties.object : undefined} keyed>
                {(custom) => <ObjectCustomProperties object={custom} />}
            </Show>

            {/* Unset properties */}
            <PanelAdd>
                <For each={[...placed().unset].filter(isShown)}>
                    {(name) => (
                        <ObjectDetailButton
                            object={properties.object}
                            rows={properties.rows}
                            name={name}
                        />
                    )}
                </For>
            </PanelAdd>
        </>
    );
}

/** Render an unset property in the list of what to add: its label, then its value once set. */
function ObjectDetailButton(properties: {
    /** The type. */
    readonly object: ObjectType;
    /** The objects' rows. */
    readonly rows: readonly ObjectRow[];
    /** The property's name. */
    readonly name: string;
}): JSX.Element {
    const set = () =>
        properties.rows.find(
            (row) => !JsonValue.isEmpty(properties.object.value(row, properties.name)),
        );

    return (
        <FieldButton object={properties.object} name={properties.name} xstyle={panelAdd.item}>
            <Show when={properties.object.setter(properties.name).icon}>
                {(shown) => <Icon icon={shown()} />}
            </Show>
            <Show
                when={set()}
                fallback={<ObjectFieldLabel object={properties.object} name={properties.name} />}
            >
                {(row) => (
                    <ObjectFieldValue
                        object={properties.object}
                        row={row()}
                        name={properties.name}
                        properties={{}}
                    />
                )}
            </Show>
        </FieldButton>
    );
}
