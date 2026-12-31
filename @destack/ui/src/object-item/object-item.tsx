import type { ObjectRow, ObjectType } from "@destack/object";
import { canonicalize } from "@destack/schema";
import type { ObjectReference } from "@destack/sync";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, radius, space, weight } from "@destack/theme/tokens.stylex";
import { For, type JSX, Show, useContext, useObjects } from "@destack/view";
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
                    <FoundItemFields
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

/** Render an object's picture as a thumbnail in its chip, else its icon. */
export function ObjectItemMedia(properties: Pick<ObjectItemProperties, "reference">): JSX.Element {
    const found = useObjects(() => [properties.reference]);

    return (
        <ItemMedia aria-hidden="true" xstyle={styles.picture}>
            <Show when={found()[0]} fallback={<ObjectChipIcon />}>
                {(object) => (
                    <ObjectPicture object={object().type} row={object().row}>
                        <ObjectChipIcon />
                    </ObjectPicture>
                )}
            </Show>
        </ItemMedia>
    );
}

/** Render the first fields of an object's card, once the object is read. */
function FoundItemFields(
    properties: Pick<ObjectItemProperties, "reference" | "without">,
): JSX.Element {
    const found = useObjects(() => [properties.reference]);

    return (
        <Show when={found()[0]} keyed>
            {(object) => (
                <ObjectItemFields
                    object={object.type}
                    row={object.row}
                    without={properties.without}
                />
            )}
        </Show>
    );
}

/** The properties of the fields beside an object's title. */
export interface ObjectItemFieldsProperties {
    /** The object's type. */
    readonly object: ObjectType;
    /** The object. */
    readonly row: ObjectRow;
    /** The principal they leave out, none by default. */
    readonly without?: ObjectReference | undefined;
    /** The object it is in, whose references they leave out, none by default. */
    readonly parent?: ObjectRow | undefined;
    /** The most fields it shows, three by default. */
    readonly limit?: number;
}

/** Render the first fields of an object's card that tell something. */
export function ObjectItemFields(properties: ObjectItemFieldsProperties): JSX.Element {
    const names = () => {
        const { object, row, without, parent } = properties;

        return object.card
            .filter((name) => isTelling(object, row, name))
            .filter((name) => !isOf(row[name], without) && !isShared(object, row, parent, name))
            .slice(0, properties.limit ?? FIELDS);
    };

    return (
        <For each={names()}>
            {(name) => (
                <span {...style.attrs(text.sm, styles.field)}>
                    <ObjectFieldValue
                        object={properties.object}
                        row={properties.row}
                        name={name}
                        properties={{}}
                        time="timestamp"
                    />
                </span>
            )}
        </For>
    );
}

/** Report whether an object shares its parent's owner or a reference such as its project. */
function isShared(
    type: ObjectType,
    row: ObjectRow,
    parent: ObjectRow | undefined,
    name: string,
): boolean {
    return (
        parent !== undefined &&
        (type.fields[name]?.target !== undefined || name === type.ownerField) &&
        canonicalize(row[name] ?? null) === canonicalize(parent[name] ?? null)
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
export function isTelling(type: ObjectType, row: ObjectRow, name: string): boolean {
    // leave out a field without a value, a concealed one, an empty text or list among them
    const [field = name] = name.split(".");
    const value = row[field] ?? null;
    if (value === null || value === "" || (Array.isArray(value) && value.length === 0)) {
        return false;
    }

    // leave out a default such as no priority, but no state, whose first one tells too
    const declared = type.fields[field];

    return declared?.machine !== undefined || declared?.initial?.value !== value;
}
