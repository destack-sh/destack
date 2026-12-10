import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { text } from "@destack/theme/text";
import { color, motion, radius, shadow, space } from "@destack/theme/tokens.stylex";
import type { JSX } from "@destack/view";
import { type ElementProperties, renderElement } from "../render/index.ts";
import { tileMarker } from "./tile.stylex.ts";

/** The width of a tile: its media, with room for a title of about twelve characters. */
const TILE_WIDTH = "6rem";

/** The size of a tile's media: its icon with a fifth of the plate around it. */
const MEDIA_SIZE = "3.5rem";

/** The size of a tile's icon: three fifths of its media. */
const ICON_SIZE = "2.125rem";

/** How far a hovered tile's media rises off the page. */
const LIFT = "-2px";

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
    // stand the icon on a raised card, lit from the top, as a key on a keyboard
    media: {
        display: "grid",
        placeItems: "center",
        inlineSize: MEDIA_SIZE,
        blockSize: MEDIA_SIZE,
        borderRadius: radius[6],
        backgroundColor: color.card,
        backgroundImage: `linear-gradient(to bottom, transparent, ${color.muted})`,
        boxShadow: {
            default: shadow.raised,
            [style.when.ancestor(":hover", tileMarker)]: {
                default: null,
                [media.hover]: shadow.overlay,
            },
        },
        color: color.foreground,
        fontSize: ICON_SIZE,
        transform: {
            default: null,
            [style.when.ancestor(":hover", tileMarker)]: {
                default: null,
                [media.hover]: `translateY(${LIFT})`,
            },
        },
        transitionProperty: "transform, box-shadow",
        transitionDuration: motion.durationShort,
        transitionTimingFunction: motion.easingStandard,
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

/** Render a tile that opens what it shows, such as an app: its media over its title. */
export function Tile(properties: TileProperties): JSX.Element {
    return renderElement("a", "tile", properties, [tileMarker, styles.tile]);
}

/** Render a tile's icon on its plate. */
export function TileMedia(properties: TileElementProperties<HTMLSpanElement>): JSX.Element {
    return renderElement("span", "tile-media", properties, styles.media);
}

/** Render a tile's title, cut short to its width. */
export function TileTitle(properties: TileElementProperties<HTMLSpanElement>): JSX.Element {
    return renderElement("span", "tile-title", properties, [text.sm, styles.title]);
}
