import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { text } from "@destack/theme/text";
import { color, radius, size, space } from "@destack/theme/tokens.stylex";
import { type IconSky, TILE_SCALE } from "@destack/icon";
import { type JSX, omit } from "@destack/view";
import { type ElementProperties, renderElement } from "../render/index.ts";

/** The width of a tile: its media, with room for a title of about twelve characters. */
const TILE_WIDTH = `calc(2 * ${size[4]})`;

/** The size of a tile's media: its icon with a fifth of the plate around it. */
const MEDIA_SIZE = `calc(${size[4]} + ${space[2]})`;

/** The size of a tile's icon: three fifths of its media. */
const ICON_SIZE = `calc(${MEDIA_SIZE} * 3 / 5)`;

/** The styles of a tile and its parts. */
const styles = style.create({
    tile: {
        display: "grid",
        justifyItems: "center",
        gap: space[2],
        inlineSize: TILE_WIDTH,
        paddingBlock: space[3],
        borderRadius: radius[4],
        color: color.foreground,
        textDecoration: "none",
        backgroundColor: {
            default: "transparent",
            ":hover": { default: null, [media.hover]: color.hover },
        },
    },
    // set the icon on a flat plate
    media: {
        display: "grid",
        placeItems: "center",
        inlineSize: MEDIA_SIZE,
        blockSize: MEDIA_SIZE,
        borderRadius: radius[6],
        backgroundColor: color.muted,
        color: color.foreground,
        fontSize: ICON_SIZE,
    },
    // set a colour icon on its sky, the sky showing around it
    sky: (gradient: string) => ({
        backgroundImage: gradient,
        fontSize: `calc(${MEDIA_SIZE} * ${String(TILE_SCALE)})`,
    }),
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

/** Render a tile that opens what it shows, such as an app: its media over its title. */
export function Tile(properties: TileProperties): JSX.Element {
    return renderElement("a", "tile", properties, styles.tile);
}

/** Render a tile's icon on its plate. */
export function TileMedia(properties: TileElementProperties<HTMLSpanElement>): JSX.Element {
    return renderElement("span", "tile-media", properties, styles.media);
}

/** Render a tile's colour icon on its sky. */
export function TileSky(
    properties: TileElementProperties<HTMLSpanElement> & {
        /** The sky. */
        readonly sky: IconSky;
    },
): JSX.Element {
    return renderElement("span", "tile-sky", omit(properties, "sky"), () => [
        styles.media,
        styles.sky(properties.sky.gradient),
    ]);
}

/** Render a tile's title, cut short to its width. */
export function TileTitle(properties: TileElementProperties<HTMLSpanElement>): JSX.Element {
    return renderElement("span", "tile-title", properties, [text.sm, styles.title]);
}
