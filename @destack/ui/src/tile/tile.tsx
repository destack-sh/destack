import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { text } from "@destack/theme/text";
import { swatches } from "@destack/theme/swatch";
import { color, motion, radius, size, space, stroke, weight } from "@destack/theme/tokens.stylex";
import type { JSX } from "@destack/view";
import { IconTile, type IconTileProperties } from "../icon/index.ts";
import { icons } from "../icon/icons.stylex.ts";
import { tile } from "../icon/tile.stylex.ts";
import { Progress, type ProgressProperties, useProgress } from "../progress/index.ts";
import { type ElementProperties, renderElement } from "../render/index.ts";
import { Hint } from "../tooltip/index.ts";

/** The room beside a tile's media, for a title of about ten characters. */
const TILE_ROOM = space[4];

/** The width of a tile: its media and the room on both sides. */
const TILE_WIDTH = `calc(${size[4]} + 2 * ${TILE_ROOM})`;

/** The size of a tile's icon: the share of its media that a rail's icon has of its tile. */
const ICON_SIZE = `calc(${size[4]} * 0.55)`;

/** The hairline around a tile's media. */
const RING = `inset 0 0 0 ${stroke.border} ${tile.ring}`;

/** The shade over a tile that is not ready, light enough to tell its icon. */
const SHADE = "color-mix(in oklab, black 48%, transparent)";

/** The light that crosses a tile that is not ready. */
const LIGHT = "color-mix(in oklab, white 34%, transparent)";

/** The size of the mark on a tile's corner. */
const MARK_SIZE = space[4];

/** The colors of a tile's mark by its tone. */
const MARKS = { warning: "yellow", danger: "red" } as const;

/** How a light crosses a tile, then rests until the next time. */
const cross = style.keyframes({
    "0%": { transform: "translateX(-100%)" },
    "60%, 100%": { transform: "translateX(100%)" },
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
        borderRadius: radius[4],
        color: color.foreground,
        textDecoration: "none",
    },
    // stand as a tile of the rail, with its fill under the pointer
    media: {
        position: "relative",
        inlineSize: size[4],
        blockSize: size[4],
        borderRadius: radius[6],
        boxShadow: {
            default: `${RING}, inset 0 0 0 ${size[4]} transparent`,
            ":is([data-slot=tile]:hover *)": {
                default: null,
                [media.hover]: `${RING}, inset 0 0 0 ${size[4]} ${color.selected}`,
            },
        },
        [icons.size]: ICON_SIZE,
    },
    // cover the whole tile
    progress: {
        position: "absolute",
        inset: 0,
        display: "block",
        inlineSize: "auto",
        overflow: "hidden",
        borderRadius: "inherit",
    },
    // rise fast at first, then ever slower towards the end of the step
    shade: {
        position: "absolute",
        inset: 0,
        backgroundImage: `linear-gradient(to top, transparent, ${SHADE} 12%)`,
        forcedColorAdjust: "none",
        transitionProperty: "transform",
        transitionDuration: `calc(16 * ${motion.durationLong})`,
        transitionTimingFunction: motion.easingEmphasised,
    },
    rise: (share: number) => ({
        transform: {
            default: `translateY(${String(-100 * share)}%)`,
            "@starting-style": "none",
        },
    }),
    light: {
        position: "absolute",
        inset: 0,
        backgroundImage: `linear-gradient(105deg, transparent 30%, ${LIGHT} 50%, transparent 70%)`,
        transform: "translateX(-100%)",
        animationName: { default: cross, "@media (prefers-reduced-motion: reduce)": "none" },
        animationDuration: `calc(4 * ${motion.durationLong})`,
        animationTimingFunction: motion.easingStandard,
        animationIterationCount: "infinite",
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
    tone: (ground: string, ink: string) => ({ backgroundColor: ground, color: ink }),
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

/** Render the progress of what a tile opens as a shade that rises off its media. */
export function TileProgress(properties: ProgressProperties): JSX.Element {
    return (
        <Progress
            data-slot="tile-progress"
            {...properties}
            xstyle={[styles.progress, properties.xstyle]}
        >
            <TileShade />
            <span {...style.attrs(styles.light)} />
        </Progress>
    );
}

/** Render the shade over the share of a tile that is not done. */
function TileShade(): JSX.Element {
    const progress = useProgress();

    return <span {...style.attrs(styles.shade, styles.rise(progress.share() ?? 0))} />;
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
