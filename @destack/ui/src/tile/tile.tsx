import * as style from "@destack/style";
import { swatches } from "@destack/theme/swatch";
import { media } from "@destack/style/media.stylex";
import { text } from "@destack/theme/text";
import { color, radius, space } from "@destack/theme/tokens.stylex";
import { type JSX, omit } from "@destack/view";
import { type ElementProperties, renderElement } from "../render/index.ts";

/** The width of a tile: its media, with room for a title of about twelve characters. */
const TILE_WIDTH = "6rem";

/** The size of a tile's media: its icon with a quarter of the plate around it. */
const MEDIA_SIZE = "3rem";

/** The size of a tile's icon: half its media. */
const ICON_SIZE = "1.5rem";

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
    // stand the icon on a muted plate, as the kit frames icons
    media: {
        display: "grid",
        placeItems: "center",
        inlineSize: MEDIA_SIZE,
        blockSize: MEDIA_SIZE,
        borderRadius: radius[5],
        backgroundColor: color.muted,
        fontSize: ICON_SIZE,
    },
    // tint the plate in the color of what it shows, as a tag tints itself
    tinted: (tint: string) => ({
        backgroundColor: tint,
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

/** The properties of a tile's media, the span's attributes included. */
export type TileMediaProperties = TileElementProperties<HTMLSpanElement> & {
    /** The swatch the plate tints with, the muted color when absent. */
    readonly color?: style.Hue | undefined;
};

/** Render a tile's icon on its plate, tinted in its color. */
export function TileMedia(properties: TileMediaProperties): JSX.Element {
    return renderElement("span", "tile-media", omit(properties, "color"), () => [
        styles.media,
        properties.color !== undefined && styles.tinted(swatches[properties.color].tint),
    ]);
}

/** Render a tile's title, cut short to its width. */
export function TileTitle(properties: TileElementProperties<HTMLSpanElement>): JSX.Element {
    return renderElement("span", "tile-title", properties, [text.sm, styles.title]);
}
