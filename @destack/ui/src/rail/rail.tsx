import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import {
    color,
    icon,
    motion,
    radius,
    size,
    space,
    stroke,
    swatch,
    weight,
} from "@destack/theme/tokens.stylex";
import { transitionProperty } from "@destack/theme/motion.stylex";
import { icons, weights } from "../icon/icons.stylex.ts";
import { media } from "@destack/style/media.stylex";
import {
    type Accessor,
    Boundary,
    children,
    createContext,
    createUniqueId,
    type JSX,
    merge,
    omit,
    Show,
    type StatusEntry,
    untrack,
    useContext,
} from "@destack/view";
import { present } from "@destack/schema";
import { swatches } from "@destack/theme/swatch";
import type { SwatchName } from "@destack/style";
import { Icon } from "../icon/index.ts";
import { Skeleton } from "../skeleton/index.ts";
import { BoundaryFailure } from "../boundary/index.ts";
import { Button, type ButtonProperties } from "../button/index.ts";
import { Hint, Tooltip, TooltipContent, TooltipTrigger } from "../tooltip/index.ts";
import { Popover, PopoverContent, PopoverTrigger } from "../popover/index.ts";
import {
    type ElementProperties,
    mergeProperties,
    type RenderAttributes,
    renderElement,
} from "../render/index.ts";
import { surfaces } from "@destack/theme/surface.stylex";
import { surface } from "@destack/theme/surface";

/** The width of the pill marking a place, half of it past the rail's edge, as chat apps draw it. */
const PILL_WIDTH = space[2];

/** The height of the app: its host's size container, as a sidebar beside the rail takes. */
const VIEWPORT_HEIGHT = "100cqh";

/** The size of a tile's badge: a mark with room around it, as large as the count. */
const STATUS_SIZE = `calc(${icon.base} + ${space[1]})`;

/** The size of a tile's status dot, small beside its tile as a presence dot is. */
const DOT_SIZE = space[3];

/** The breathing of a status dot while work is under way. */
const breathe = style.keyframes({
    "0%": { opacity: 1 },
    "50%": { opacity: 0.35 },
    "100%": { opacity: 1 },
});

/** The width of a tile's status panels: room for a task's name, its value and its bar. */
const PANEL_WIDTH = `calc(8 * ${size[3]})`;

/** How much each tone of status asks for attention, the most urgent shown on the tile. */
const URGENCY = { danger: 3, warning: 2, default: 0 } as const;

/** The room between the rail's edge and its tiles on every side, which the pill stands in. */
const EDGE = space[3];

/** The room between any two places: tiles, frames and the separator. */
const GAP = space[2];

/** The most places a closed group shows the marks of, its count's corner left free. */
export const RAIL_PREVIEW = 3;

/** The cells of a closed group's marks, the top end left to its count. */
const cells = style.create({
    topStart: { gridArea: "1 / 1", display: "inline-flex" },
    bottomStart: { gridArea: "2 / 1", display: "inline-flex" },
    bottomEnd: { gridArea: "2 / 2", display: "inline-flex" },
});

/** The cells in the order marks fill them. */
const CELL_ORDER = [cells.topStart, cells.bottomStart, cells.bottomEnd];

/** The share of a filled tile its drawing spans: 24 of a 40 pixel tile, as tiles on phones draw. */
const FACE_SHARE = 0.6;

/** The light from above on a filled tile, as a glossy app icon has it. */
const FACE_LIGHT = `linear-gradient(to bottom, color-mix(in oklab, white 16%, transparent), transparent 60%)`;

/** The edge of a filled tile: a dark hairline around it, a light one atop. */
const FACE_EDGE = `inset 0 0 0 ${stroke.border} color-mix(in oklab, black 12%, transparent), inset 0 ${stroke.border} 0 color-mix(in oklab, white 24%, transparent)`;

/** The style of a face filling a tile, such as a space's mark: its shape, light and edge. */
export const railFace = style.create({
    fill: {
        inlineSize: "100%",
        blockSize: "100%",
        borderRadius: "inherit",
        borderWidth: 0,
        backgroundImage: FACE_LIGHT,
        boxShadow: FACE_EDGE,
    },
});

/** The styles of a rail and its places. */
const styles = style.create({
    rail: {
        position: "sticky",
        top: 0,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        flexShrink: 0,
        // stand one tile wide between its edges
        boxSizing: "content-box",
        inlineSize: `calc(${size[3]} + 2 * ${EDGE})`,
        height: VIEWPORT_HEIGHT,
        borderInlineEndWidth: stroke.border,
        borderInlineEndStyle: "solid",
        borderInlineEndColor: color.border,
        // take the shell's rail column, its whole height
        gridArea: "rail",
    },
    // stand the first place at the top, apart from the rest
    header: {
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        alignSelf: "stretch",
        flexShrink: 0,
        gap: GAP,
        paddingBlockStart: EDGE,
        paddingInline: EDGE,
    },
    // stand each place in a column, scrolling past the rail's height
    content: {
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        alignSelf: "stretch",
        flexGrow: 1,
        minBlockSize: 0,
        gap: GAP,
        paddingBlock: GAP,
        paddingInline: EDGE,
        overflowY: "auto",
        scrollbarWidth: "none",
    },
    // stand the account's tile at the bottom
    footer: {
        display: "flex",
        flexDirection: "column",
        gap: GAP,
        alignItems: "center",
        alignSelf: "stretch",
        flexShrink: 0,
        paddingBlockEnd: EDGE,
        paddingInline: EDGE,
    },
    // stand each place as a rounded tile, its pill at the rail's edge
    item: {
        position: "relative",
        flexShrink: 0,
        width: size[3],
        height: size[3],
        // round a resting tile, squaring it under the pointer
        borderRadius: {
            default: radius.full,
            ":hover": { default: null, [media.hover]: radius[5] },
        },
        // stand as a tile even without a hue, as each place does
        backgroundColor: {
            default: color.muted,
            ":hover": { default: null, [media.hover]: color.selected },
        },
        boxShadow: FACE_EDGE,
        transitionProperty: "background-color, border-radius",
        transitionDuration: motion.durationShort,
        transitionTimingFunction: motion.easingStandard,
        [icons.size]: icon.lg,
        // grow the pill under the pointer
        "::before": {
            content: "''",
            position: "absolute",
            insetInlineStart: `calc(-1 * (${EDGE} + ${PILL_WIDTH} / 2))`,
            top: "50%",
            inlineSize: PILL_WIDTH,
            blockSize: {
                default: 0,
                ":hover": { default: null, [media.hover]: `calc(${size[3]} / 2)` },
            },
            translate: "0 -50%",
            borderRadius: radius.full,
            backgroundColor: { default: color.foreground, [media.forcedColors]: "Highlight" },
            transitionProperty: transitionProperty.indicator,
            transitionDuration: motion.durationShort,
            transitionTimingFunction: motion.easingStandard,
        },
    },
    // fill the tile with its hue
    filled: (background: string, foreground: string) => ({
        backgroundColor: background,
        // light it from above, edged by a hairline
        backgroundImage: FACE_LIGHT,
        boxShadow: FACE_EDGE,
        color: foreground,
        [icons.size]: `calc(${size[3]} * ${FACE_SHARE})`,
        [icons.weight]: weights.tile,
    }),
    // show a short pill while anything there is unread
    waiting: {
        "::before": {
            blockSize: {
                default: space[2],
                ":hover": { default: null, [media.hover]: `calc(${size[3]} / 2)` },
            },
        },
    },
    // fill the tile while shown, its pill its whole height
    shown: {
        borderRadius: radius[5],
        backgroundColor: { default: color.selected, [media.forcedColors]: "Highlight" },
        color: { default: color.foreground, [media.forcedColors]: "HighlightText" },
        forcedColorAdjust: { default: null, [media.forcedColors]: "none" },
        "::before": {
            blockSize: {
                default: size[3],
                ":hover": { default: null, [media.hover]: size[3] },
            },
        },
    },
    // stand a tile and what sits on its corners, such as its status
    tile: {
        position: "relative",
        flexShrink: 0,
    },
    // fill a tile's square
    skeleton: {
        flexShrink: 0,
        width: size[3],
        height: size[3],
        borderRadius: radius[5],
    },
    // sit on the tile's bottom end corner, as an app's space badge does
    status: {
        position: "absolute",
        insetBlockEnd: `calc(-1 * ${space[1]} / 2)`,
        insetInlineEnd: `calc(-1 * ${space[1]} / 2)`,
        boxSizing: "border-box",
        inlineSize: DOT_SIZE,
        blockSize: DOT_SIZE,
        padding: 0,
        borderWidth: 0,
        borderRadius: radius.full,
        backgroundColor: color.mutedForeground,
        boxShadow: `0 0 0 ${stroke.mark} ${surfaces.ground}`,
        cursor: "default",
    },
    // tone the dot as the status asks
    statusWarning: {
        backgroundColor: swatch.warningMark,
    },
    statusDanger: {
        backgroundColor: swatch.destructiveMark,
    },
    // breathe while work is under way
    statusWorking: {
        animationName: breathe,
        animationDuration: `calc(3 * ${motion.durationLong})`,
        animationIterationCount: "infinite",
        animationTimingFunction: motion.easingStandard,
    },
    // sit on the tile's bottom end corner, ringed in the ground, as a space's status does
    badge: {
        position: "absolute",
        insetBlockEnd: `calc(-1 * ${space[1]})`,
        insetInlineEnd: `calc(-1 * ${space[1]})`,
        display: "inline-flex",
        overflow: "hidden",
        inlineSize: STATUS_SIZE,
        blockSize: STATUS_SIZE,
        borderRadius: radius[2],
        boxShadow: `0 0 0 ${stroke.mark} ${surfaces.ground}`,
        pointerEvents: "none",
    },
    // fit a status's panels beside the rail
    panel: {
        inlineSize: PANEL_WIDTH,
        padding: space[1],
    },
    // sit on the tile's top end corner, small enough to leave the tile readable
    count: {
        position: "absolute",
        insetBlockStart: `calc(-1 * ${space[1]})`,
        insetInlineEnd: `calc(-1 * ${space[1]})`,
        boxSizing: "border-box",
        minInlineSize: space[4],
        blockSize: space[4],
        paddingInline: space[1],
        borderRadius: radius.full,
        boxShadow: `0 0 0 ${stroke.mark} ${surfaces.ground}`,
        backgroundColor: swatch.destructiveSolid,
        color: swatch.destructiveLabel,
        lineHeight: space[4],
        fontWeight: weight.semibold,
        fontVariantNumeric: "tabular-nums",
        textAlign: "center",
    },
    // part the rail's first place from the rest
    separator: {
        flexShrink: 0,
        inlineSize: size[3],
        blockSize: stroke.border,
        backgroundColor: color.border,
    },
    // stand a group's places in a column
    group: {
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: GAP,
    },
    // tint the ground in the group's color while open, its corners around its tiles'
    open: (tint: string) => ({
        backgroundColor: `color-mix(in oklab, ${tint} 50%, transparent)`,
        "--destack-surface-ground": `color-mix(in oklab, ${tint} 50%, ${color.sidebar})`,
        borderRadius: `calc(${radius[5]} + ${space[1]})`,
        marginInline: `calc(-1 * ${space[1]})`,
        padding: space[1],
    }),
    // draw an open group's folder in its color
    folder: (solid: string) => ({
        color: solid,
    }),
    // stand a list's places in a column, as far apart as the rail's
    list: {
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: GAP,
    },
    // lay up to three places' marks in a square on a ground
    preview: {
        borderRadius: "inherit",
        backgroundColor: color.selected,
        display: "grid",
        gridTemplateColumns: "1fr 1fr",
        gridTemplateRows: "1fr 1fr",
        gap: space[1],
        padding: space[1],
        inlineSize: "100%",
        blockSize: "100%",
        boxSizing: "border-box",
        [icons.size]: `calc((${size[3]} - 3 * ${space[1]}) / 2)`,
    },
    // fold a group's places while it is closed
    folded: {
        display: "none",
    },
});

/** The properties of a rail's element, the native element's attributes included. */
export type RailElementProperties<Element extends HTMLElement> = Omit<
    JSX.HTMLAttributes<Element>,
    "class"
> &
    ElementProperties;

/** Render a narrow column of places, such as a space's apps, beside a sidebar. */
export function Rail(properties: RailElementProperties<HTMLElement>): JSX.Element {
    return renderElement(
        "nav",
        "rail",
        merge(properties, {
            get children() {
                return (
                    <Boundary ungranted="ask" fallback={BoundaryFailure}>
                        {properties.children}
                    </Boundary>
                );
            },
        }),
        [surface.sidebar, styles.rail],
    );
}

/** Render the top of a rail, as high as a pane's header, such as a space's mark. */
export function RailHeader(properties: RailElementProperties<HTMLDivElement>): JSX.Element {
    return renderElement(
        "div",
        "rail-header",
        merge(properties, {
            get children() {
                return (
                    <Boundary ungranted="ask" fallback={BoundaryFailure}>
                        {properties.children}
                    </Boundary>
                );
            },
        }),
        styles.header,
    );
}

/** Render a rail's places, scrolling when they overflow. */
export function RailContent(properties: RailElementProperties<HTMLDivElement>): JSX.Element {
    return renderElement(
        "div",
        "rail-content",
        merge(properties, {
            get children() {
                return (
                    <Boundary ungranted="ask" fallback={BoundaryFailure}>
                        {properties.children}
                    </Boundary>
                );
            },
        }),
        styles.content,
    );
}

/** Render the foot of a rail, such as the person's account. */
export function RailFooter(properties: RailElementProperties<HTMLDivElement>): JSX.Element {
    return renderElement(
        "div",
        "rail-footer",
        merge(properties, {
            get children() {
                return (
                    <Boundary ungranted="ask" fallback={BoundaryFailure}>
                        {properties.children}
                    </Boundary>
                );
            },
        }),
        styles.footer,
    );
}

/** Render a column of a rail's places, such as the list a drag reorders. */
export function RailList(properties: RailElementProperties<HTMLDivElement>): JSX.Element {
    return renderElement("div", "rail-list", properties, styles.list);
}

/** Render a placeholder place while a rail's places load, as large as a place's tile. */
export function RailSkeleton(properties: RailElementProperties<HTMLDivElement>): JSX.Element {
    return renderElement("div", "rail-skeleton", properties, styles.tile, {
        get children() {
            return <Skeleton xstyle={styles.skeleton} />;
        },
    });
}

/** Render a short line between a rail's places, such as under its first. */
export function RailSeparator(properties: RailElementProperties<HTMLDivElement>): JSX.Element {
    return renderElement("div", "rail-separator", properties, styles.separator, {
        role: "separator",
    });
}

/** The properties of a rail's place: a link or button named by its label, marked while shown. */
export type RailItemProperties = Omit<ButtonProperties, "isIconOnly" | "variant" | "size"> & {
    /** The place's name, which its hint shows. */
    readonly "aria-label": string;
    /** The place's address, which renders the place as a link. */
    readonly href?: string | undefined;
    /** Whether the place is shown. */
    readonly active?: boolean | undefined;
    /** How many things there need the person, such as mentions. */
    readonly count?: number | undefined;
    /** How many things there are unread, which the short pill shows. */
    readonly unread?: number | undefined;
    /** The hue the tile fills with, such as its app's, else none. */
    readonly color?: SwatchName | undefined;
};

/** Render a place of a rail as its mark, named in a hint beside the rail and marked while shown. */
export function RailItem(properties: RailItemProperties): JSX.Element {
    // render a link for an address, else a button
    const rest = omit(
        properties,
        "active",
        "xstyle",
        "href",
        "count",
        "unread",
        "color",
        "children",
    );
    const countId = createUniqueId();
    const isCounted = () => (properties.count ?? 0) > 0;
    const link =
        untrack(() => properties.href) === undefined
            ? {}
            : {
                  render: (attributes: RenderAttributes) => (
                      <a {...attributes} href={properties.href} />
                  ),
              };

    return (
        <Tooltip>
            {/* Mark */}
            <TooltipTrigger
                render={(attributes) => (
                    <Button
                        {...link}
                        isIconOnly
                        variant="ghost"
                        aria-current={properties.active === true ? "page" : undefined}
                        {...mergeProperties(attributes, rest)}
                        aria-describedby={isCounted() ? countId : undefined}
                        data-slot="rail-item"
                        data-drag-face=""
                        xstyle={[
                            styles.item,
                            (isCounted() || (properties.unread ?? 0) > 0) && styles.waiting,
                            properties.active === true && styles.shown,
                            properties.color !== undefined &&
                                styles.filled(
                                    swatches[properties.color].solid,
                                    swatches[properties.color].label,
                                ),
                            properties.xstyle,
                        ]}
                    >
                        {properties.children}

                        {/* Count */}
                        <Show when={isCounted()}>
                            <span
                                id={countId}
                                data-slot="rail-count"
                                {...style.attrs(text.xs, styles.count)}
                            >
                                {properties.count}
                            </span>
                        </Show>
                    </Button>
                )}
            />

            {/* Name, beside the rail */}
            <TooltipContent side="right">{properties["aria-label"]}</TooltipContent>
        </Tooltip>
    );
}

/** What a rail's group shares with its parts: whether it is open, and its color. */
interface RailGroupState {
    /** Whether the group shows its places. */
    readonly isOpen: Accessor<boolean>;
    /** The color of its ground and its open folder. */
    readonly color: Accessor<SwatchName>;
}

/** The group around a rail's part, null outside one. */
const RailGroupContext = createContext<RailGroupState | null>(null);

/** The properties of a rail's group. */
export type RailGroupProperties = RailElementProperties<HTMLDivElement> & {
    /** Whether the group shows its places. */
    readonly isOpen: boolean;
    /** The color its ground is tinted in while open. */
    readonly color: SwatchName;
};

/** Render a group of a rail's places: their marks while closed, the places while open. */
export function RailGroup(properties: RailGroupProperties): JSX.Element {
    const rest = omit(properties, "isOpen", "color", "xstyle");
    const state: RailGroupState = {
        isOpen: () => properties.isOpen,
        color: () => properties.color,
    };

    return (
        <RailGroupContext value={state}>
            {renderElement(
                "div",
                "rail-group",
                rest,
                () => [
                    styles.group,
                    properties.isOpen && styles.open(swatches[properties.color].tint),
                    properties.xstyle,
                ],
                {
                    get "data-open"() {
                        return properties.isOpen ? "" : undefined;
                    },
                },
            )}
        </RailGroupContext>
    );
}

/** Render the tile that opens and closes a rail's group: its places' marks while closed. */
export function RailGroupTrigger(properties: RailItemProperties): JSX.Element {
    const group = useRailGroup();

    return (
        <RailItem
            aria-expanded={group.isOpen() ? "true" : "false"}
            {...properties}
            count={group.isOpen() ? undefined : properties.count}
            unread={group.isOpen() ? undefined : properties.unread}
        >
            <Show
                when={!group.isOpen()}
                fallback={
                    <Icon icon="folder" xstyle={styles.folder(swatches[group.color()].solid)} />
                }
            >
                <RailPreview>{properties.children}</RailPreview>
            </Show>
        </RailItem>
    );
}

/** Render up to three marks in a square, top start, then bottom start, then bottom end. */
function RailPreview(properties: { readonly children?: JSX.Element }): JSX.Element {
    // place each mark in its cell, refusing more than the square leaves free
    const marks = children(() => properties.children);
    const placed = () => {
        const all = marks.toArray();
        if (all.length > RAIL_PREVIEW) {
            throw new RangeError(
                `closed group is invalid: it shows more than '${String(RAIL_PREVIEW)}' marks`,
            );
        }

        return all.map((mark, index) => (
            <span {...style.attrs(present(CELL_ORDER[index], "a closed group's cell"))}>
                {mark}
            </span>
        ));
    };

    return <span {...style.attrs(styles.preview)}>{placed()}</span>;
}

/** Render a rail's group's places, folded while the group is closed. */
export function RailGroupContent(properties: RailElementProperties<HTMLDivElement>): JSX.Element {
    const group = useRailGroup();

    return renderElement("div", "rail-group-content", properties, () => [
        styles.group,
        !group.isOpen() && styles.folded,
    ]);
}

/** Read the rail's group around a part, refusing a part outside one. */
function useRailGroup(): RailGroupState {
    const group = useContext(RailGroupContext);
    if (group === null) {
        throw new TypeError("rail group part is invalid: it stands outside a rail group");
    }

    return group;
}

/** Render a place on the rail: its tile and what sits on the tile's corners, such as its status. */
export function RailTile(properties: RailElementProperties<HTMLDivElement>): JSX.Element {
    return renderElement("div", "rail-tile", properties, styles.tile);
}

/** Render a small mark on a tile's corner, such as the space of an app apart from it. */
export function RailBadge(properties: RailElementProperties<HTMLSpanElement>): JSX.Element {
    return renderElement("span", "rail-badge", properties, styles.badge);
}

/** The properties of a tile's status: its statuses, and their panels the caller renders. */
export type RailStatusProperties = {
    /** The statuses, the most urgent one shown on the tile. */
    readonly entries: readonly StatusEntry[];
    /** The statuses' panels, which a click opens beside the rail. */
    readonly children: JSX.Element;
};

/** Render a tile's statuses: the most urgent one's dot on its corner, the panels on a click. */
export function RailStatus(properties: RailStatusProperties): JSX.Element {
    // show the status that asks for the most attention, else the first with work under way
    const urgent = () => {
        const [first, ...rest] = properties.entries;
        const shown = present(first, "a tile's status");

        return rest.reduce((best, entry) => (rankOf(entry) > rankOf(best) ? entry : best), shown);
    };

    return (
        <Popover>
            {/* Mark, its text in a hint */}
            <Hint text={urgent().content.text}>
                {(hint) => (
                    <PopoverTrigger
                        render={(attributes) => (
                            <button
                                {...mergeProperties(attributes, hint)}
                                type="button"
                                aria-label={urgent().content.text}
                                data-slot="rail-status"
                                {...style.attrs(
                                    styles.status,
                                    urgent().content.tone === "warning" && styles.statusWarning,
                                    urgent().content.tone === "danger" && styles.statusDanger,
                                    urgent().content.progress !== undefined && styles.statusWorking,
                                )}
                            />
                        )}
                    />
                )}
            </Hint>

            {/* Panels */}
            <PopoverContent side="right" align="start" xstyle={styles.panel}>
                {properties.children}
            </PopoverContent>
        </Popover>
    );
}

/** Rank a status by the attention it asks: its tone first, then whether work is under way. */
function rankOf(entry: StatusEntry): number {
    // weigh the tone over the work, so any danger outranks a warning under way
    const tone = 2 * URGENCY[entry.content.tone ?? "default"];
    const work = entry.content.progress === undefined ? 0 : 1;

    return tone + work;
}
