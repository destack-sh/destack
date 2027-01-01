import { state } from "@destack/theme/state";
import * as style from "@destack/style";
import { transition } from "@destack/theme/motion";
import { media } from "@destack/style/media.stylex";
import { color, icon, radius, size, space, stroke, weight } from "@destack/theme/tokens.stylex";
import { text } from "@destack/theme/text";
import {
    type Accessor,
    createContext,
    type JSX,
    omit,
    untrack,
    useContext,
    Show,
} from "@destack/view";
import {
    type ComponentProperties,
    type DeclaredProperties,
    defineComponent,
    type RenderProperties,
} from "@destack/view/declare";
import { field } from "@destack/object";
import { t } from "@destack/locale";
import { Separator, type SeparatorProperties } from "../separator/index.ts";
import { renderElement, type Render } from "../render/index.ts";
import { icons } from "../icon/icons.stylex.ts";
import { IconTile, type IconTileProperties } from "../icon/index.ts";
import { contentMarker } from "../card/marker.stylex.ts";
import { itemMarker } from "./marker.stylex.ts";
import { surface } from "@destack/theme/surface";

/** The looks of an item. */
const ITEM_VARIANTS = {
    default: { title: t.context("option")`Default` },
    outline: { title: t.context("option")`Outline` },
    muted: { title: t.context("option")`Muted` },
};

/** The gaps and paddings of an item. */
const ITEM_SIZES = {
    default: { title: t.context("option")`Default` },
    sm: { title: t.context("option")`Small` },
    xs: { title: t.context("option")`Extra small` },
};

/** The looks of a group of items. */
const ITEM_GROUP_VARIANTS = {
    default: {
        title: t.context("option")`Default`,
        description: t`Items apart, each in its own box.`,
    },
    inset: {
        title: t.context("option")`Inset`,
        description: t`Rows in one raised box, with lines between them.`,
    },
};

/** The frames of an item's media. */
const ITEM_MEDIA_VARIANTS = {
    default: {
        title: t.context("option")`Default`,
        description: t`Bare, as an avatar.`,
    },
    icon: {
        title: t.context("option")`Icon`,
        description: t`An icon on a muted tile.`,
    },
    image: {
        title: t.context("option")`Image`,
        description: t`A cropped picture.`,
    },
};

/** The properties people change in an item's controls and inspector. */
const ITEM_PROPERTIES = {
    variant: field
        .enum(ITEM_VARIANTS)
        .labeled(t.context("label")`variant`)
        .described(t`Whether the item stands bare, outlined or on a muted fill.`)
        .default("default"),
    size: field
        .enum(ITEM_SIZES)
        .labeled(t.context("label")`size`)
        .described(t`How much room the item leaves around its content.`)
        .default("default"),
};

/** The properties people change in a group's controls and inspector. */
const ITEM_GROUP_PROPERTIES = {
    variant: field
        .enum(ITEM_GROUP_VARIANTS)
        .labeled(t.context("label")`variant`)
        .described(t`Whether the items stand apart or run as rows in one box.`)
        .default("default"),
};

/** The properties people change in an item's media's controls and inspector. */
const ITEM_MEDIA_PROPERTIES = {
    variant: field
        .enum(ITEM_MEDIA_VARIANTS)
        .labeled(t.context("label")`variant`)
        .described(t`How the media is framed beside the item's content.`)
        .default("default"),
};

/** A row below another, or the first of the rows that load below others. */
const FOLLOWING = ":is(:not(:first-child), [data-slot=loading]:not(:first-child) > :first-child)";

/** The styles of an item and its elements. */
const styles = style.create({
    // set the row's icons at the theme's size, as every row's
    item: {
        [icons.size]: icon.base,
        position: "relative",
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        // fill the row and align the text, for button items too
        width: "100%",
        textAlign: "start",
        borderWidth: stroke.border,
        borderColor: { default: "transparent", ":focus-visible": color.ring },
        borderRadius: radius[3],
    },
    // set a list's rows into a card's or section's inset, their text in line with its title
    group: {
        display: "flex",
        flexDirection: "column",
        // clip a swiped item
        overflowX: { default: null, ":has(> [data-swiping])": "clip" },
        marginInline: {
            default: null,
            [style.when.ancestor(":is(*)", contentMarker)]:
                `calc(-1 * (${space[4]} + ${stroke.border}))`,
        },
    },
    // list an item its caller renders, such as a button, without a box of its own
    entry: {
        display: "contents",
    },
    // a plain button whose hit area covers its item
    button: {
        // cut a long title in the button as beside it
        minInlineSize: 0,
        padding: 0,
        borderWidth: 0,
        backgroundColor: "transparent",
        color: "inherit",
        font: "inherit",
        textAlign: "start",
    },
    link: {
        color: "inherit",
        textDecorationLine: "none",
    },
    // cover the item with the hit area of its button or link
    area: {
        "::after": {
            content: '""',
            position: "absolute",
            inset: 0,
            borderRadius: radius[3],
        },
    },
    // set the rows of an inset group in one raised box with rounded corners
    insetGroup: {
        flexShrink: 0,
        marginInline: 0,
        overflow: "hidden",
        borderWidth: stroke.border,
        borderStyle: "solid",
        borderColor: color.border,
        borderRadius: radius[3],
    },
    // centre an inset row at its minimum height, below a line
    inset: {
        minHeight: size[4],
        borderWidth: 0,
        borderRadius: 0,
        borderBlockStartWidth: { default: 0, [FOLLOWING]: stroke.border },
        borderBlockStartColor: color.border,
    },
    // draw the line above a listed entry of an inset group
    insetEntry: {
        display: "block",
        borderBlockStartWidth: { default: 0, [FOLLOWING]: stroke.border },
        borderBlockStartStyle: "solid",
        borderBlockStartColor: color.border,
    },
    separator: {
        marginBlock: 0,
    },
    media: {
        display: "flex",
        flexShrink: 0,
        alignItems: "center",
        justifyContent: "center",
        gap: space[2],
    },
    content: {
        display: "flex",
        flex: 1,
        flexDirection: "column",
        // set the lines of a dense row together
        gap: {
            default: space[1],
            [style.when.ancestor(":is([data-size=xs])", itemMarker)]: 0,
        },
    },
    title: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
        width: "fit-content",
        maxWidth: "100%",
        fontWeight: weight.medium,
    },
    description: {
        display: "-webkit-box",
        overflow: "hidden",
        WebkitBoxOrient: "vertical",
        WebkitLineClamp: 2,
        color: color.mutedForeground,
        textWrap: "balance",
    },
    // move an inset row's actions below its whole words, and wrap words beside media
    insetContent: {
        flexBasis: { default: "auto", ":is([data-slot=item-media] ~ *)": 0 },
    },
    insetDescription: {
        display: "block",
        textWrap: "pretty",
    },
    // the buttons above a stretched item button, which leave a row as tall as its text
    actions: {
        marginBlock: `calc(-1 * ${space[1]})`,
        position: "relative",
        zIndex: 1,
        display: "flex",
        alignItems: "center",
        gap: space[2],
        whiteSpace: "nowrap",
    },
    // set the note and the buttons in one place as wide as the wider one, side by side on touch
    end: {
        display: "grid",
        gridAutoFlow: "column",
        alignItems: "center",
        justifyItems: "end",
        gap: space[2],
        flexShrink: 0,
    },
    // give way to the buttons where there are any and a pointer hovers
    note: {
        gridArea: { default: "auto", [media.hover]: "1 / 1" },
        color: color.mutedForeground,
        whiteSpace: "nowrap",
        opacity: {
            default: 1,
            ":has(+ [data-slot=item-actions])": {
                default: 1,
                [media.hover]: {
                    default: 1,
                    [style.when.ancestor(":hover", itemMarker)]: 0,
                    [style.when.ancestor(":has(:focus-visible)", itemMarker)]: 0,
                },
            },
        },
    },
    // cover the note while the item is pointed at or focused, beside it on touch
    covering: {
        gridArea: { default: "auto", [media.hover]: "1 / 1" },
        opacity: {
            default: 1,
            [media.hover]: {
                default: 0,
                [style.when.ancestor(":hover", itemMarker)]: 1,
                [style.when.ancestor(":has(:focus-visible)", itemMarker)]: 1,
            },
        },
    },
    edge: {
        display: "flex",
        flexBasis: "100%",
        alignItems: "center",
        justifyContent: "space-between",
        gap: space[2],
    },
});

/** The colors of each variant, a row with a link or button taking the accent under the pointer. */
const variants = style.create({
    default: {
        borderColor: { default: "transparent", [media.forcedColors]: "Canvas" },
        backgroundColor: {
            default: null,
            ":is(:has([data-slot=item-link], [data-slot=item-button]):hover)": {
                default: null,
                [media.hover]: color.hover,
            },
        },
    },
    outline: {
        borderColor: color.border,
        backgroundColor: {
            default: null,
            ":is(:has([data-slot=item-link], [data-slot=item-button]):hover)": {
                default: null,
                [media.hover]: color.hover,
            },
        },
    },
    muted: {
        backgroundColor: {
            default: `color-mix(in oklab, ${color.muted} 50%, transparent)`,
            ":is(:has([data-slot=item-link], [data-slot=item-button]):hover)": {
                default: null,
                [media.hover]: color.hover,
            },
        },
    },
});

/** The background of each variant as a link, which takes the accent under the pointer. */
const links = style.create({
    default: {
        backgroundColor: {
            default: "transparent",
            ":hover": {
                default: null,
                [media.hover]: color.hover,
            },
        },
    },
    outline: {
        backgroundColor: {
            default: "transparent",
            ":hover": {
                default: null,
                [media.hover]: color.hover,
            },
        },
    },
    muted: {
        backgroundColor: {
            default: `color-mix(in oklab, ${color.muted} 50%, transparent)`,
            ":hover": {
                default: null,
                [media.hover]: color.hover,
            },
        },
    },
});

/** The gap and padding of each size. */
const sizes = style.create({
    default: { gap: space[4], padding: space[4] },
    sm: { gap: space[3], paddingInline: space[4], paddingBlock: space[3] },
    // set dense rows as tall as a list's, as rows of objects under a heading
    xs: { gap: space[2], paddingInline: space[4], paddingBlock: space[2] },
});

/** The frame of each media variant. */
const medias = style.create({
    default: {},
    // set the icon's tile at row size
    icon: {
        width: size[2],
        height: size[2],
        borderRadius: radius[3],
        [icons.size]: icon.lg,
    },
    // fill the frame with an image, or with an icon drawn as one
    image: {
        [icons.size]: size[3],
        overflow: "hidden",
        width: size[3],
        height: size[3],
        borderRadius: radius[2],
    },
});

/** The look of the item's group, or undefined outside a group. */
const ItemGroupContext = createContext<Accessor<ItemGroupVariant> | null>(null);

/** The look of an item. */
export type ItemVariant = keyof typeof ITEM_VARIANTS;

/** The gap and padding of an item. */
export type ItemSize = keyof typeof ITEM_SIZES;

/** How a group lays out its items: apart, or as rows in one box. */
export type ItemGroupVariant = keyof typeof ITEM_GROUP_VARIANTS;

/** How an item frames its media: bare, as an icon on a muted tile, or as a cropped picture. */
export type ItemMediaVariant = keyof typeof ITEM_MEDIA_VARIANTS;

/** The properties of an element of an item, the native element's attributes included. */
export type ItemElementProperties<Attributes = JSX.HTMLAttributes<HTMLDivElement>> = Omit<
    Attributes,
    "class"
> & {
    /** The StyleX styles applied after the element's styles. */
    readonly xstyle?: style.Styles;
    /** Render another element with its attributes, its own by default. */
    readonly render?: Render;
};

/** The look of an item: its variant and size. */
type ItemLook = DeclaredProperties<typeof ITEM_PROPERTIES>;

/** Return the StyleX styles of an element that looks like an item, a link's included. */
function itemVariants(look: ItemLook): style.Styles {
    return [
        text.sm,
        state.focus,
        styles.item,
        variants[look.variant],
        links[look.variant],
        transition.hover,
        sizes[look.size],
    ];
}

/** Render a row of media, content and actions, listed as an entry inside a group. */
export const Item = Object.assign(
    defineComponent({
        name: "item",
        properties: ITEM_PROPERTIES,
        render(
            properties: RenderProperties<ItemElementProperties, typeof ITEM_PROPERTIES>,
        ): JSX.Element {
            // list the item in its group, around an element its caller renders, such as a button
            const group = useContext(ItemGroupContext);
            const isGrouped = group !== null;
            const isRendered = untrack(() => properties.render) !== undefined;
            const rest = omit(properties, "variant", "size");
            const item = renderElement(
                "div",
                "item",
                rest,
                () => [
                    text.sm,
                    state.focus,
                    itemMarker,
                    styles.item,
                    variants[properties.variant],
                    transition.hover,
                    sizes[properties.size],
                    group?.() === "inset" && !isRendered && styles.inset,
                ],
                {
                    get "data-variant"() {
                        return properties.variant;
                    },
                    get "data-size"() {
                        return properties.size;
                    },
                    get role() {
                        return isGrouped && !isRendered ? "listitem" : undefined;
                    },
                },
            );

            return isGrouped && isRendered ? (
                <div
                    role="listitem"
                    data-slot="item-entry"
                    {...style.attrs(group() === "inset" ? styles.insetEntry : styles.entry)}
                >
                    {item}
                </div>
            ) : (
                item
            );
        },
    }),
    {
        /** Read the styles of an item, for an element that only looks like one, such as a link. */
        styles: (look: Partial<ItemLook>): style.Styles =>
            itemVariants({ ...Item.defaults, ...look }),
    },
);

/** The properties of an item, the native element's attributes included. */
export type ItemProperties = ComponentProperties<typeof Item>;

/** Render items as a list, apart or as rows in one box. */
export const ItemGroup = defineComponent({
    name: "itemGroup",
    properties: ITEM_GROUP_PROPERTIES,
    render(
        properties: RenderProperties<ItemElementProperties, typeof ITEM_GROUP_PROPERTIES>,
    ): JSX.Element {
        const rest = omit(properties, "variant");

        return (
            <ItemGroupContext value={() => properties.variant}>
                {renderElement(
                    "div",
                    "item-group",
                    rest,
                    () => [
                        styles.group,
                        properties.variant === "inset" && [surface.card, styles.insetGroup],
                    ],
                    {
                        role: "list",
                        get "data-variant"() {
                            return properties.variant;
                        },
                    },
                )}
            </ItemGroupContext>
        );
    },
});

/** The properties of a group of items, the native element's attributes included. */
export type ItemGroupProperties = ComponentProperties<typeof ItemGroup>;

/** Render a line between the items of a group. */
export function ItemSeparator(properties: SeparatorProperties): JSX.Element {
    return (
        <Separator
            data-slot="item-separator"
            {...properties}
            orientation="horizontal"
            xstyle={[styles.separator, properties.xstyle]}
        />
    );
}

/** Render an item's icon, avatar or picture. */
export const ItemMedia = defineComponent({
    name: "itemMedia",
    properties: ITEM_MEDIA_PROPERTIES,
    render(
        properties: RenderProperties<IconTileProperties, typeof ITEM_MEDIA_PROPERTIES>,
    ): JSX.Element {
        // render a picture or an avatar as it is
        const rest = omit(properties, "variant", "color", "icon");
        const plain = () =>
            renderElement(
                "span",
                "item-media",
                rest,
                () => [styles.media, medias[properties.variant]],
                {
                    get "data-variant"() {
                        return properties.variant;
                    },
                },
            );

        // render an icon on its tile
        return (
            <Show when={properties.variant === "icon"} fallback={plain()}>
                <IconTile
                    data-slot="item-media"
                    data-variant="icon"
                    {...omit(properties, "variant")}
                    xstyle={[styles.media, medias.icon, properties.xstyle]}
                />
            </Show>
        );
    },
});

/** The properties of an item's media, the native element's attributes included. */
export type ItemMediaProperties = ComponentProperties<typeof ItemMedia>;

/** Render the title and description of an item, taking the row's free width. */
export function ItemContent(properties: ItemElementProperties): JSX.Element {
    const group = useContext(ItemGroupContext);

    return renderElement("div", "item-content", properties, () => [
        styles.content,
        group?.() === "inset" && styles.insetContent,
    ]);
}

/** Render the title of an item. */
export function ItemTitle(properties: ItemElementProperties): JSX.Element {
    return renderElement("div", "item-title", properties, styles.title);
}

/** Render the description under an item's title, cut to two lines, or one in an inset group. */
export function ItemDescription(
    properties: ItemElementProperties<JSX.HTMLAttributes<HTMLParagraphElement>>,
): JSX.Element {
    const group = useContext(ItemGroupContext);

    return renderElement("p", "item-description", properties, () => [
        styles.description,
        group?.() === "inset" && styles.insetDescription,
    ]);
}

/** Render the button of an item that opens something, its hit area covering the item. */
export function ItemButton(
    properties: ItemElementProperties<JSX.ButtonHTMLAttributes<HTMLButtonElement>>,
): JSX.Element {
    return renderElement(
        "button",
        "item-button",
        properties,
        [state.focus, styles.button, styles.area],
        { type: "button" as const },
    );
}

/** Render the link of an item that opens a page, its hit area covering the item. */
export function ItemLink(
    properties: ItemElementProperties<JSX.AnchorHTMLAttributes<HTMLAnchorElement>>,
): JSX.Element {
    return renderElement("a", "item-link", properties, [state.focus, styles.link, styles.area]);
}

/** Whether the nearest item's end covers its note with the buttons, false outside an end. */
const ItemEndContext = createContext(false);

/** Render the end of an item: a note, and buttons that cover it while the item is pointed at. */
export function ItemEnd(properties: ItemElementProperties): JSX.Element {
    return (
        <ItemEndContext value>
            {renderElement("div", "item-end", properties, styles.end)}
        </ItemEndContext>
    );
}

/** Render a quiet note at the end of an item, such as when it changed. */
export function ItemNote(properties: ItemElementProperties): JSX.Element {
    return renderElement("div", "item-note", properties, [text.sm, styles.note, transition.reveal]);
}

/** Render the buttons at the end of an item, over its note inside an end. */
export function ItemActions(properties: ItemElementProperties): JSX.Element {
    const isCovering = useContext(ItemEndContext);

    return renderElement("div", "item-actions", properties, [
        styles.actions,
        isCovering && [styles.covering, transition.reveal],
    ]);
}

/** Render a full-width row above an item's media and content. */
export function ItemHeader(properties: ItemElementProperties): JSX.Element {
    return renderElement("div", "item-header", properties, styles.edge);
}

/** Render a full-width row below an item's media and content. */
export function ItemFooter(properties: ItemElementProperties): JSX.Element {
    return renderElement("div", "item-footer", properties, styles.edge);
}
