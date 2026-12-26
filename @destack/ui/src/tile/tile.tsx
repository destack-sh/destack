import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { text } from "@destack/theme/text";
import { color, radius, size, space } from "@destack/theme/tokens.stylex";
import type { JSX } from "@destack/view";
import { IconTile, type IconTileProperties } from "../icon/index.ts";
import { icons } from "../icon/icons.stylex.ts";
import { type ElementProperties, renderElement } from "../render/index.ts";

/** The most width of a tile: its media, with room for a title of about twelve characters. */
const TILE_WIDTH = `calc(2 * ${size[4]})`;

/** The size of a tile's media: its icon with a fifth of the square around it. */
const MEDIA_SIZE = `calc(${size[4]} + ${space[2]})`;

/** The size of a tile's icon: three fifths of its media. */
const ICON_SIZE = `calc(${MEDIA_SIZE} * 3 / 5)`;

/** The styles of a tile and its parts. */
const styles = style.create({
    // start each tile at a column of its own, its media in line with a heading
    group: {
        display: "grid",
        gridTemplateColumns: `repeat(auto-fill, ${TILE_WIDTH})`,
        alignItems: "start",
        justifyItems: "start",
        gap: space[2],
        marginInline: `calc(-1 * ${space[2]})`,
    },
    // wrap the media and the title closely
    tile: {
        display: "grid",
        justifyItems: "start",
        gap: space[2],
        boxSizing: "border-box",
        maxInlineSize: TILE_WIDTH,
        padding: space[2],
        borderRadius: radius[4],
        color: color.foreground,
        textDecoration: "none",
        backgroundColor: {
            default: "transparent",
            ":hover": { default: null, [media.hover]: color.hover },
        },
    },
    media: {
        inlineSize: MEDIA_SIZE,
        blockSize: MEDIA_SIZE,
        borderRadius: radius[6],
        [icons.size]: ICON_SIZE,
    },
    title: {
        maxInlineSize: "100%",
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
    },
});

/** The properties of a tile's element, the native element's attributes included. */
export type TileElementProperties<Element extends HTMLElement> = Omit<
    JSX.HTMLAttributes<Element>,
    "class"
> &
    ElementProperties;

/** The properties of a tile, a link's attributes included. */
export type TileProperties = Omit<JSX.AnchorHTMLAttributes<HTMLAnchorElement>, "class"> &
    ElementProperties;

/** Render tiles in columns, wrapped into rows. */
export function TileGroup(properties: TileElementProperties<HTMLDivElement>): JSX.Element {
    return renderElement("div", "tile-group", properties, styles.group);
}

/** Render a tile that opens what it shows, such as an app: its media over its title. */
export function Tile(properties: TileProperties): JSX.Element {
    return renderElement("a", "tile", properties, styles.tile);
}

/** Render a tile's icon on its square. */
export function TileMedia(properties: IconTileProperties): JSX.Element {
    return (
        <IconTile
            data-slot="tile-media"
            {...properties}
            xstyle={[styles.media, properties.xstyle]}
        />
    );
}

/** Render a tile's title, cut short to its width. */
export function TileTitle(properties: TileElementProperties<HTMLSpanElement>): JSX.Element {
    return renderElement("span", "tile-title", properties, [text.sm, styles.title]);
}
