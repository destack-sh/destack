import * as style from "@destack/style";
import {
    color,
    icon,
    motion,
    radius,
    size,
    space,
    stroke,
    swatch,
} from "@destack/theme/tokens.stylex";
import { brand } from "@destack/theme/brand.stylex";
import { transitionProperty } from "@destack/theme/motion.stylex";
import { useDragOpen } from "../drag/index.ts";
import { icons, weights } from "../icon/icons.stylex.ts";
import { tileFill } from "../icon/tile.tsx";
import { edges, tile } from "../icon/tile.stylex.ts";
import { media } from "@destack/style/media.stylex";
import {
    type Accessor,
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
import { type FrameBadge } from "@destack/view/frame";
import { createScrollLine, scrollLine } from "../position/index.ts";
import { present } from "@destack/schema";
import { swatches } from "@destack/theme/swatch";
import type { SwatchName } from "@destack/style";
import { Icon } from "../icon/index.ts";
import { EmblemContext, type EmblemState } from "../emblem/index.ts";
import { CounterBadge } from "../counter-badge/index.ts";
import { Skeleton } from "../skeleton/index.ts";
import { AsyncBoundary } from "../boundary/index.ts";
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
import { transition } from "@destack/theme/motion";
import { useShellMaybe } from "../shell/shell.tsx";
import { column, safeArea, titlebar } from "../shell/bands.stylex.ts";
import { inset } from "../position/inset.stylex.ts";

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
const URGENCY = { danger: 3, warning: 2, success: 1, default: 0 } as const;

/** The room between the rail's edge and its tiles on every side, which the pill stands in. */
const EDGE = space[3];

/** The room between any two places: tiles, frames and the separator. */
const GAP = space[2];

/** The share of a tile its drawing spans: 22 of a 40 pixel tile, room for the glyph to breathe. */
const FACE_SHARE = 0.55;

/** The hairline around a tile. */
const TILE_RING = `inset 0 0 0 ${stroke.border} ${tile.ring}`;

/** The clear layer over a resting tile. */
const TILE_CLEAR = `inset 0 0 0 ${size[3]} transparent`;

/** The layer over a tile under the pointer. */
const TILE_FILL = `inset 0 0 0 ${size[3]} ${color.selected}`;

/** The size of a place's mark on a closed group's tile: two and their gap in 32 of 40 pixels. */
const GROUP_MARK_SIZE = "14px";

/** A place under a drop that would make a group of both. */
const JOINING = ":is([data-drop=inside] *)";

/** The edge of a picture on a tile: a dark hairline around it. */
const TILE_EDGE = `inset 0 0 0 ${stroke.border} ${edges.filled}`;

/** The styles of rail tiles: Destack's own, and one a picture fills, such as a space's. */
export const railTile = style.create({
    // stand as a place of Destack's own: the planet's orange on its deep space
    brand: {
        [tile.ground]: brand.space,
        [tile.glyph]: brand.signal,
        [tile.ring]: edges.filled,
    },
    fill: {
        inlineSize: "100%",
        blockSize: "100%",
        borderRadius: "inherit",
        borderWidth: 0,
        boxShadow: TILE_EDGE,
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
        // fit the tiles and the window's buttons
        boxSizing: "content-box",
        inlineSize: column.rail,
        // start below the window's own buttons
        paddingBlockStart: titlebar.height,
        // stand between a notch and a home indicator
        height: `calc(${VIEWPORT_HEIGHT} - ${titlebar.height} - ${safeArea.top} - ${safeArea.bottom})`,
        // take the shell's rail column, its whole height
        gridArea: "rail",
    },
    // hide the served rail on phones
    served: { display: { default: "flex", [media.maxMd]: "none" } },
    // stand over the content of a narrow shell, beside its start region
    sheet: {
        position: "absolute",
        insetBlockStart: `calc(-1 * ${safeArea.top})`,
        insetInlineStart: 0,
        zIndex: 3,
        paddingBlockStart: `calc(${titlebar.height} + ${safeArea.top})`,
        paddingBlockEnd: safeArea.bottom,
    },
    // wait past the shell's start edge
    aside: {
        opacity: 0,
        translate: { default: "-100% 0", ":dir(rtl)": "100% 0" },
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
        borderWidth: 0,
        // stand a tile as a squircle on its plate
        borderRadius: radius[5],
        backgroundColor: tile.ground,
        color: tile.glyph,
        // fade the selected fill in under the pointer
        boxShadow: {
            default: `${TILE_RING}, ${TILE_CLEAR}`,
            ":hover": { default: null, [media.hover]: `${TILE_RING}, ${TILE_FILL}` },
        },
        // shrink as another place lands on it, making a group of both
        scale: { default: null, [JOINING]: 0.7 },
        transitionProperty: "background-color, box-shadow, color, scale",
        transitionDuration: motion.durationShort,
        transitionTimingFunction: motion.easingStandard,
        [icons.size]: `calc(${size[3]} * ${FACE_SHARE})`,
        [icons.weight]: weights.tile,
        // grow the pill under the pointer
        "::before": {
            content: "''",
            position: "absolute",
            insetInlineStart: `calc(-1 * ((${column.rail} - ${size[3]}) / 2 + ${PILL_WIDTH} / 2))`,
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
    // fill a card while shown
    selected: {
        boxShadow: `${TILE_RING}, ${TILE_FILL}`,
    },
    // grow the pill to the tile's whole height while shown
    shown: {
        backgroundColor: {
            default: tile.ground,
            [media.forcedColors]: "Highlight",
        },
        color: { default: tile.glyph, [media.forcedColors]: "HighlightText" },
        forcedColorAdjust: { default: null, [media.forcedColors]: "none" },
        "::before": {
            blockSize: {
                default: size[3],
                ":hover": { default: null, [media.hover]: size[3] },
            },
        },
    },
    // draw a quiet glyph on the rail's own ground
    action: {
        [tile.ground]: "transparent",
        [tile.glyph]: color.mutedForeground,
        [tile.ring]: "transparent",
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
    // place the dot on the corner of an icon
    glyph: {
        position: "relative",
        display: "grid",
    },
    // set a small dot off an icon's corner
    corner: {
        insetBlockEnd: `calc(-1 * ${space[1]})`,
        insetInlineEnd: `calc(-1 * ${space[1]})`,
        inlineSize: space[2],
        blockSize: space[2],
    },
    // fill the dot with a color
    dot: (fill: string) => ({ backgroundColor: fill }),
    // tone the dot as the status asks
    statusSuccess: {
        backgroundColor: swatch.successMark,
    },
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
        [inset.size]: space[1],
    },
    // sit on the tile's top end corner, small enough to leave the tile readable
    counter: {
        position: "absolute",
        insetBlockStart: `calc(-1 * ${space[1]})`,
        insetInlineEnd: `calc(-1 * ${space[1]})`,
        boxShadow: `0 0 0 ${stroke.mark} ${surfaces.ground}`,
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
    open: (solid: string) => ({
        backgroundColor: `color-mix(in oklab, ${solid} 22%, transparent)`,
        "--destack-surface-ground": `color-mix(in oklab, ${solid} 22%, ${color.sidebar})`,
        borderRadius: `calc(${radius[5]} + ${space[1]})`,
        marginInline: `calc(-1 * ${space[1]})`,
        padding: space[1],
    }),
    // head an open group with its folder alone, lower than a place
    folder: (solid: string) => ({
        [tile.ground]: "transparent",
        [tile.ring]: "transparent",
        height: size[2],
        color: solid,
    }),
    // stand the marks of a closed group's places in two rows of two
    marks: {
        display: "grid",
        gridTemplateColumns: `repeat(2, ${GROUP_MARK_SIZE})`,
        gridAutoRows: GROUP_MARK_SIZE,
        gap: stroke.ring,
        inlineSize: "100%",
        blockSize: "100%",
        justifyContent: "center",
        alignContent: "center",
    },
    mark: {
        display: "grid",
        placeItems: "center",
        overflow: "hidden",
        borderRadius: radius[2],
        backgroundColor: tile.ground,
        color: tile.glyph,
        [icons.size]: "9px",
    },
    // stand a list's places in a column, as far apart as the rail's
    list: {
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: GAP,
    },
    // tint a closed group's tile in its color, behind the marks of its places
    closed: (solid: string) => ({
        [tile.ground]: `color-mix(in oklab, ${solid} 22%, ${color.sidebar})`,
        [tile.ring]: "transparent",
    }),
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
    // slide in and out with the start region of a narrow shell
    const shell = useShellMaybe();
    const isOver = () => shell?.arrangement("start") === "over";
    const isFolded = () => shell?.isFolded("start") === true;

    return renderElement(
        "nav",
        "rail",
        merge(properties, {
            get inert() {
                return isOver() && isFolded();
            },
            get children() {
                return <AsyncBoundary fallback={null}>{properties.children}</AsyncBoundary>;
            },
        }),
        () => [
            surface.sidebar,
            styles.rail,
            shell?.isServed() === true && styles.served,
            isOver() && [styles.sheet, transition.fold],
            isOver() && isFolded() && [styles.aside, transition.folded],
        ],
    );
}

/** Render the top of a rail, as high as a pane's header, such as a space's mark. */
export function RailHeader(properties: RailElementProperties<HTMLDivElement>): JSX.Element {
    return renderElement(
        "div",
        "rail-header",
        merge(properties, {
            get children() {
                return <AsyncBoundary fallback={null}>{properties.children}</AsyncBoundary>;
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
                return <AsyncBoundary fallback={null}>{properties.children}</AsyncBoundary>;
            },
        }),
        [styles.content, scrollLine.ends],
        { ref: createScrollLine() },
    );
}

/** Render the foot of a rail, such as the person's account. */
export function RailFooter(properties: RailElementProperties<HTMLDivElement>): JSX.Element {
    return renderElement(
        "div",
        "rail-footer",
        merge(properties, {
            get children() {
                return <AsyncBoundary fallback={null}>{properties.children}</AsyncBoundary>;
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
    /** The color of the place's app, which fills its tile. */
    readonly color?: SwatchName | undefined;
    /** The badge there. */
    readonly badge?: FrameBadge | undefined;
};

/** Render a place of a rail as its mark, named in a hint beside the rail and marked while shown. */
export function RailItem(properties: RailItemProperties): JSX.Element {
    // render a link for an address, else a button, which a drag opens too
    const opening = useDragOpen();
    const rest = omit(properties, "active", "color", "xstyle", "href", "badge", "children");
    const badgeId = createUniqueId();
    const isPressed = () => String(properties["aria-pressed"]) === "true";
    const state: EmblemState = {
        isOpen: () => properties.active === true,
        count: () => properties.badge?.count ?? 0,
        isAlone: false,
    };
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
                        {...mergeProperties(mergeProperties(attributes, opening), rest)}
                        aria-describedby={properties.badge ? badgeId : undefined}
                        data-slot="rail-item"
                        data-drag-face=""
                        xstyle={[
                            styles.item,
                            tileFill(properties.color),
                            properties.active === true && styles.shown,
                            (properties.active === true || isPressed()) &&
                                properties.color === undefined &&
                                styles.selected,
                            properties.xstyle,
                        ]}
                    >
                        {/* Mark, which moves as the place opens */}
                        <EmblemContext value={state}>{properties.children}</EmblemContext>

                        {/* Badge */}
                        <CounterBadge
                            id={badgeId}
                            badge={properties.badge}
                            xstyle={styles.counter}
                        />
                    </Button>
                )}
            />

            {/* Name, beside the rail */}
            <TooltipContent side="right">{properties["aria-label"]}</TooltipContent>
        </Tooltip>
    );
}

/** Render an action of a rail, such as adding an app. */
export function RailAction(properties: RailItemProperties): JSX.Element {
    return <RailItem {...properties} xstyle={[styles.action, properties.xstyle]} />;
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
                    properties.isOpen && styles.open(swatches[properties.color].solid),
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

/** Render a group's tile: up to four marks of its places while closed, a folder while open. */
export function RailGroupTrigger(properties: RailItemProperties): JSX.Element {
    // read the group's color
    const group = useRailGroup();
    const solid = () => swatches[group.color()].solid;
    const rest = omit(properties, "children", "badge", "xstyle");

    return (
        <RailItem
            aria-expanded={group.isOpen() ? "true" : "false"}
            {...rest}
            badge={group.isOpen() ? undefined : properties.badge}
            xstyle={[
                group.isOpen() ? styles.folder(solid()) : styles.closed(solid()),
                properties.xstyle,
            ]}
        >
            <Show when={!group.isOpen()} fallback={<Icon icon="folder-open" />}>
                <span aria-hidden="true" {...style.attrs(styles.marks)}>
                    {properties.children}
                </span>
            </Show>
        </RailItem>
    );
}

/** The properties of a place's mark on its closed group's tile. */
export type RailGroupMarkProperties = RailElementProperties<HTMLSpanElement> & {
    /** The color of the place's tile. */
    readonly color?: SwatchName | undefined;
};

/** Render a place's mark on its closed group's tile, its tile in small. */
export function RailGroupMark(properties: RailGroupMarkProperties): JSX.Element {
    return renderElement("span", "rail-group-mark", omit(properties, "color"), () => [
        styles.mark,
        tileFill(properties.color),
    ]);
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

/** Render statuses as one place: the icon of the most urgent, and the panels on a click. */
export function RailStatusItem(properties: RailStatusProperties): JSX.Element {
    const urgent = () => urgentOf(properties.entries);

    return (
        <Popover>
            {/* Icon, with a dot while a status asks for the person */}
            <PopoverTrigger
                render={(attributes) => (
                    <RailAction {...attributes} aria-label={urgent().content.text}>
                        <span {...style.attrs(styles.glyph)}>
                            <Icon
                                icon={urgent().content.icon ?? "refresh-cw"}
                                xstyle={
                                    urgent().content.progress !== undefined && styles.statusWorking
                                }
                            />
                            <Show when={urgent().content.tone !== undefined}>
                                <span
                                    {...style.attrs(
                                        styles.status,
                                        styles.corner,
                                        urgent().content.tone === "success" && styles.statusSuccess,
                                        urgent().content.tone === "warning" && styles.statusWarning,
                                        urgent().content.tone === "danger" && styles.statusDanger,
                                    )}
                                />
                            </Show>
                        </span>
                    </RailAction>
                )}
            />

            {/* Panels */}
            <PopoverContent side="right" align="end" xstyle={styles.panel}>
                {properties.children}
            </PopoverContent>
        </Popover>
    );
}

/** Render a small mark on a tile's corner, such as the space of an app apart from it. */
export function RailBadge(properties: RailElementProperties<HTMLSpanElement>): JSX.Element {
    return renderElement("span", "rail-badge", properties, styles.badge);
}

/** The properties of a dot on a tile's corner. */
export type RailDotProperties = RailElementProperties<HTMLSpanElement> & {
    /** The color of the dot. */
    readonly color: SwatchName;
};

/** Render a dot on a tile's corner, such as a person's status. */
export function RailDot(properties: RailDotProperties): JSX.Element {
    return renderElement("span", "rail-dot", omit(properties, "color"), () => [
        styles.status,
        styles.dot(swatches[properties.color].solid),
    ]);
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
    const urgent = () => urgentOf(properties.entries);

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
                                    urgent().content.tone === "success" && styles.statusSuccess,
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

/** Find the status that asks for the most attention, else the first with work under way. */
function urgentOf(entries: readonly StatusEntry[]): StatusEntry {
    const [first, ...rest] = entries;
    const shown = present(first, "a tile's status");

    return rest.reduce((best, entry) => (rankOf(entry) > rankOf(best) ? entry : best), shown);
}

/** Rank a status by the attention it asks: its tone first, then whether work is under way. */
function rankOf(entry: StatusEntry): number {
    // weigh the tone over the work, so any danger outranks a warning under way
    const tone = 2 * URGENCY[entry.content.tone ?? "default"];
    const work = entry.content.progress === undefined ? 0 : 1;

    return tone + work;
}
