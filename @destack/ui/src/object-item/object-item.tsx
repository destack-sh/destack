import type { ObjectRow, ObjectType } from "@destack/object";
import type { ObjectReference } from "@destack/sync";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, radius, space, weight } from "@destack/theme/tokens.stylex";
import { For, type JSX, Show, useContext, useObject } from "@destack/view";
import { Item, ItemActions, ItemContent, ItemLink, ItemMedia, ItemTitle } from "../item/index.ts";
import {
    ObjectChip,
    ObjectChipIcon,
    ObjectChipTitle,
    ObjectNavigationContext,
} from "../object-chip/index.ts";
import { ObjectPicture } from "../object-picture/index.ts";
import { ObjectFieldValue } from "../value-field/index.ts";

/** The fields beside the title: as many as fit a line with the title and two buttons. */
const FIELDS = 3;

/** The styles of an object's item. */
const styles = style.create({
    item: {
        flexWrap: "nowrap",
        minBlockSize: "3rem",
        paddingBlock: 0,
        backgroundColor: color.card,
        overflow: "hidden",
    },
    // crop a picture to the item's height, as a thumbnail
    picture: {
        display: "grid",
        placeItems: "center",
        flexShrink: 0,
        inlineSize: { default: null, ":has(img)": "3rem" },
        blockSize: { default: null, ":has(img)": "2rem" },
        overflow: "hidden",
        borderRadius: { default: null, ":has(img)": radius[2] },
    },
    content: {
        flexDirection: "row",
        alignItems: "center",
        gap: space[3],
        minInlineSize: 0,
    },
    title: {
        display: "block",
        minInlineSize: 0,
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
        fontWeight: weight.medium,
    },
    // cut the fields before the title where the line is narrow
    field: {
        flexShrink: 9,
        minInlineSize: 0,
        overflow: "hidden",
        textOverflow: "ellipsis",
        color: color.mutedForeground,
        whiteSpace: "nowrap",
    },
});

/** The properties of an object's item. */
export interface ObjectItemProperties {
    /** The object. */
    readonly reference: ObjectReference;
    /** The principal its fields leave out, such as the person who reads it, none by default. */
    readonly without?: ObjectReference | undefined;
    /** The buttons at its end, such as an answer to it. */
    readonly children?: JSX.Element;
}

/** Render an object as one line: its picture or icon, its title, its first fields and buttons. */
export function ObjectItem(properties: ObjectItemProperties): JSX.Element {
    // open the object where a frame around opens objects
    const navigation = useContext(ObjectNavigationContext);

    return (
        <ObjectChip reference={properties.reference}>
            <Item variant="outline" size="sm" xstyle={styles.item}>
                <ObjectItemMedia reference={properties.reference} />
                <ItemContent xstyle={styles.content}>
                    <ItemTitle xstyle={styles.title}>
                        <ItemLink {...navigation?.link(properties.reference)}>
                            <ObjectChipTitle />
                        </ItemLink>
                    </ItemTitle>
                    <ObjectItemFields
                        reference={properties.reference}
                        without={properties.without}
                    />
                </ItemContent>
                <Show when={properties.children}>
                    {(buttons) => <ItemActions>{buttons()}</ItemActions>}
                </Show>
            </Item>
        </ObjectChip>
    );
}

/** Render an object's picture as a thumbnail, else its icon. */
function ObjectItemMedia(properties: Pick<ObjectItemProperties, "reference">): JSX.Element {
    const found = useObject(() => properties.reference);

    return (
        <ItemMedia aria-hidden="true" xstyle={styles.picture}>
            <Show when={found()} fallback={<ObjectChipIcon />}>
                {(object) => (
                    <ObjectPicture object={object().type} row={object().row}>
                        <ObjectChipIcon />
                    </ObjectPicture>
                )}
            </Show>
        </ItemMedia>
    );
}

/** Render the first fields of an object's card that tell something. */
function ObjectItemFields(
    properties: Pick<ObjectItemProperties, "reference" | "without">,
): JSX.Element {
    const found = useObject(() => properties.reference);

    return (
        <Show when={found()} keyed>
            {(object) => (
                <For
                    each={object.type.card
                        .filter((name) => isTelling(object.type, object.row, name))
                        .filter((name) => !isOf(object.row[name], properties.without))
                        .slice(0, FIELDS)}
                >
                    {(name) => (
                        <span {...style.attrs(text.sm, styles.field)}>
                            <ObjectFieldValue
                                object={object.type}
                                row={object.row}
                                name={name}
                                properties={{}}
                                time="timestamp"
                            />
                        </span>
                    )}
                </For>
            )}
        </Show>
    );
}

/** Report whether a value refers to a principal. */
function isOf(value: unknown, principal: ObjectReference | undefined): boolean {
    return (
        principal !== undefined &&
        typeof value === "object" &&
        value !== null &&
        "id" in value &&
        value.id === principal.id
    );
}

/** Report whether a field tells something: any state, and any other value but its default. */
function isTelling(type: ObjectType, row: ObjectRow, name: string): boolean {
    // leave out a field without a value, a concealed one among them
    const [field = name] = name.split(".");
    const value = row[field] ?? null;
    if (value === null) {
        return false;
    }

    // leave out a default such as no priority, but no state, whose first one tells too
    const declared = type.fields[field];

    return declared?.machine !== undefined || declared?.initial?.value !== value;
}
