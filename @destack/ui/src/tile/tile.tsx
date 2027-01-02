import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { text } from "@destack/theme/text";
import { swatches } from "@destack/theme/swatch";
import { color, motion, radius, size, space, stroke, weight } from "@destack/theme/tokens.stylex";
import type { JSX } from "@destack/view";
import { IconTile, type IconTileProperties } from "../icon/index.ts";
import { icons } from "../icon/icons.stylex.ts";
import { tile } from "../icon/tile.stylex.ts";
import {
    Progress,
    ProgressCircle,
    ProgressCircleRange,
    ProgressCircleTrack,
    type ProgressProperties,
} from "../progress/index.ts";
import { type ElementProperties, renderElement } from "../render/index.ts";
import { tiles } from "./tile.stylex.ts";
import { Hint } from "../tooltip/index.ts";

/** The room beside a tile's media, for a title of about ten characters. */
const TILE_ROOM = space[4];

/** The width of a tile: its media and the room on both sides. */
const TILE_WIDTH = `calc(${tiles.size} + 2 * ${TILE_ROOM})`;

/** The size of a tile's icon: the share of its media that a rail's icon has of its tile. */
const ICON_SIZE = `calc(${tiles.size} * 0.55)`;

/** The hairline around a tile's media. */
const RING = `inset 0 0 0 ${stroke.border} ${tile.ring}`;

/** The size of the mark on a tile's corner. */
const MARK_SIZE = space[4];

/** The width of the ring in a tile, in its view box of 20: some 3 pixels on a tile of 48. */
const CIRCLE_WIDTH = "1.2";

/** The colors of a tile's mark by its tone. */
const MARKS = { warning: "yellow", danger: "red" } as const;

/** The turn a tile's circle repeats while it fills. */
const turn = style.keyframes({
    to: { transform: "rotate(360deg)" },
});

/** The styles of a tile and its parts. */
const styles = style.create({
    // start each tile at a column of its own, the first media in line with a heading
    group: {
        display: "grid",
        gridTemplateColumns: `repeat(auto-fill, ${TILE_WIDTH})`,
        alignItems: "start",
        gap: space[2],
        marginBlockStart: `calc(-1 * ${space[2]})`,
        marginInlineStart: `calc(-1 * ${TILE_ROOM})`,
    },
    // center the title under the media
    tile: {
        display: "grid",
        justifyItems: "center",
        gap: space[2],
        boxSizing: "border-box",
        maxInlineSize: TILE_WIDTH,
        paddingBlock: space[2],
        paddingInline: 0,
        borderWidth: 0,
        backgroundColor: "transparent",
        borderRadius: radius[4],
        color: color.foreground,
        textDecoration: "none",
        pointerEvents: "auto",
    },
    // stand as a tile of the rail, with its fill under the pointer
    media: {
        position: "relative",
        inlineSize: tiles.size,
        blockSize: tiles.size,
        borderRadius: tiles.radius,
        boxShadow: {
            default: `${RING}, inset 0 0 0 ${tiles.size} transparent`,
            ":is([data-slot=tile]:hover *)": {
                default: null,
                [media.hover]: `${RING}, inset 0 0 0 ${tiles.size} ${color.selected}`,
            },
        },
        [icons.size]: ICON_SIZE,
    },
    // sit on the corner of the tile, apart from it by a line of the ground
    mark: {
        position: "absolute",
        insetBlockStart: `calc(-1 * ${space[1]})`,
        insetInlineEnd: `calc(-1 * ${space[1]})`,
        display: "grid",
        placeItems: "center",
        inlineSize: MARK_SIZE,
        blockSize: MARK_SIZE,
        borderRadius: radius.full,
        boxShadow: `0 0 0 ${stroke.mark} ${color.background}`,
        fontWeight: weight.bold,
    },
    // run between the icon and the edge of the tile
    progress: {
        position: "absolute",
        inset: "-4%",
        display: "block",
        inlineSize: "auto",
        color: tile.glyph,
        animationName: { default: turn, "@media (prefers-reduced-motion: reduce)": "none" },
        animationDuration: `calc(4 * ${motion.durationLong})`,
        animationTimingFunction: "linear",
        animationIterationCount: "infinite",
    },
    tone: (ground: string, ink: string) => ({ backgroundColor: ground, color: ink }),
    title: {
        maxInlineSize: "100%",
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
    },
});

/** The sizes a grid gives the media of its tiles. */
export const tileSizes = style.create({
    small: { [tiles.size]: size[2], [tiles.radius]: radius[4] },
    medium: { [tiles.size]: size[4], [tiles.radius]: radius[6] },
    large: {
        [tiles.size]: `calc(1.5 * ${size[4]})`,
        [tiles.radius]: `calc(1.5 * ${radius[6]})`,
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

/** Render the progress of what a tile opens as a circle in its media. */
export function TileProgress(properties: ProgressProperties): JSX.Element {
    return (
        <Progress
            data-slot="tile-progress"
            {...properties}
            xstyle={[styles.progress, properties.xstyle]}
        >
            <ProgressCircle>
                <ProgressCircleTrack stroke-width={CIRCLE_WIDTH} />
                <ProgressCircleRange stroke-width={CIRCLE_WIDTH} />
            </ProgressCircle>
        </Progress>
    );
}

/** The properties of a tile's mark. */
export interface TileMarkProperties {
    /** What needs a person, which a hint shows. */
    readonly "aria-label": string;
    /** Whether it waits for a person or failed. */
    readonly tone: keyof typeof MARKS;
}

/** Render a mark on the corner of a tile's media that needs a person. */
export function TileMark(properties: TileMarkProperties): JSX.Element {
    const swatch = () => swatches[MARKS[properties.tone]];

    return (
        <Hint text={properties["aria-label"]}>
            {(hint) => (
                <span
                    {...hint}
                    role="img"
                    aria-label={properties["aria-label"]}
                    data-slot="tile-mark"
                    {...style.attrs(
                        text.xs,
                        styles.mark,
                        styles.tone(swatch().solid, swatch().label),
                    )}
                >
                    !
                </span>
            )}
        </Hint>
    );
}
