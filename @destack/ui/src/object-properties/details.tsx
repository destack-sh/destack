import { t } from "@destack/locale";
import { customizable, ObjectAppearance, type ObjectRow, type ObjectType } from "@destack/object";
import { JsonValue } from "@destack/schema";
import * as style from "@destack/style";
import { space } from "@destack/theme/tokens.stylex";
import { createMemo, For, type JSX, Show, useActionContext, useLocale } from "@destack/view";
import { FieldSizeContext } from "../field/index.ts";
import { PanelAdd, useIsAdding, useIsBrief } from "../panel/index.ts";
import { touch, touchLines } from "../position/index.ts";
import { useSchemaInputs } from "../value-field/index.ts";
import { VisuallyHidden } from "../visually-hidden/index.ts";
import {
    ObjectCustomProperties,
    ObjectProperties,
    ObjectPropertiesTitle,
    ObjectPropertiesValues,
    ObjectPropertyButton,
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
    /** The object's row. */
    readonly row: ObjectRow;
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
                <ObjectSectionList
                    object={properties.object}
                    rows={[properties.row]}
                    of={properties.row.id}
                >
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

    // list every unset property in a card
    const isBrief = useIsBrief();

    // read whether no object has a value
    const isEmpty = (name: string): boolean =>
        properties.rows.every((row) => JsonValue.isEmpty(properties.object.value(row, name)));

    // tell the unset properties apart
    const placed = createMemo<UnsetProperties>((last) => {
        // leave out what has a value since, and leave a property in its line once emptied
        const key = properties.rows.map((row) => row.id).join(" ");
        if (last?.key === key) {
            const unset = [...last.unset].filter(isEmpty);

            return unset.length === last.unset.size ? last : { key, unset: new Set(unset) };
        }

        // find the settable properties without a value, unless a card shows them or they are lists
        const unset = properties.object.properties.filter(
            (name) =>
                !isList(name) &&
                (isBrief || !properties.object.card.includes(name)) &&
                properties.object.isSettable(name, properties.rows) &&
                isEmpty(name),
        );

        return { key, unset: new Set(unset) };
    });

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
                <UnsetPropertyButtons
                    object={properties.object}
                    rows={properties.rows}
                    unset={placed()}
                    filter={isShown}
                />
            </PanelAdd>
        </>
    );
}

/** The unset properties of some objects. */
interface UnsetProperties {
    /** The ids of the objects. */
    readonly key: string;
    /** The names of the properties. */
    readonly unset: ReadonlySet<string>;
}

/** Render a button for each unset property, in place while their list is open. */
function UnsetPropertyButtons(properties: {
    /** The objects' type. */
    readonly object: ObjectType;
    /** The objects' rows. */
    readonly rows: readonly ObjectRow[];
    /** The unset properties. */
    readonly unset: UnsetProperties;
    /** Whether an object shows a property. */
    readonly filter: (name: string) => boolean;
}): JSX.Element {
    // leave a button whose input is open
    const isAdding = useIsAdding();
    const listed = createMemo<UnsetProperties>((last) =>
        isAdding() && last?.key === properties.unset.key ? last : properties.unset,
    );

    return (
        <For each={[...listed().unset].filter((name) => properties.filter(name))}>
            {(name) => (
                <ObjectPropertyButton
                    object={properties.object}
                    rows={properties.rows}
                    name={name}
                />
            )}
        </For>
    );
}
