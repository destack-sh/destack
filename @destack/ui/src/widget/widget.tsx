import { ScreenArea, type ScreenPlace, ScreenSize } from "@destack/object";
import type { IconName } from "@destack/icon";
import type { SwatchName } from "@destack/style";
import { argument, t } from "@destack/locale";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { surface } from "@destack/theme/surface";
import { transition } from "@destack/theme/motion";
import { state } from "@destack/theme/state";
import { text } from "@destack/theme/text";
import { color, motion, radius, shadow, space, stroke, weight } from "@destack/theme/tokens.stylex";
import {
    type Accessor,
    createContext,
    createEffect,
    createMemo,
    createSignal,
    For,
    type JSX,
    omit,
    onCleanup,
    onSettled,
    type QueryStatus,
    type Setter,
    Show,
    untrack,
    useContext,
    useEnvironment,
    useLocale,
} from "@destack/view";
import { followElement } from "../scroll-area/anchor.ts";
import { Scroll, scrollFade } from "../position/index.ts";
import { AsyncBoundary, BoundaryFailure } from "../boundary/index.ts";
import { Button } from "../button/index.ts";
import { tileSizes } from "../tile/index.ts";
import { tiles } from "../tile/tile.stylex.ts";
import { createResizeObserver } from "@destack/view/primitives/resize-observer";
import {
    DragAnnouncer,
    Draggable,
    type DragManager,
    type DragOperation,
    type DragPlace,
    DragPreview,
    type DragStep,
    DragTarget,
    Droppable,
    useDragManager,
} from "../drag/index.ts";
import { Highlight } from "../highlight/index.ts";
import { Icon } from "../icon/index.ts";
import { Emblem } from "../emblem/index.ts";
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from "../empty/index.ts";
import { Move } from "../interaction/index.ts";
import { requestFrame } from "@destack/view/primitives/raf";
import { ItemGroup } from "../item/index.ts";
import { type ElementProperties, mergeProperties, renderElement } from "../render/index.ts";

/** The width of a column in pixels at most, an app icon with a title. */
const COLUMN = 80;
/** The width of a column in pixels at least, an app icon with the margins. */
const NARROWEST = 64;
/** The height of a row in pixels, the largest button or search bar. */
const ROW = 40;
/** The space between cells in pixels. */
const GAP = 12;
/** The most columns a grid has. */
const COLUMNS = 12;
/** The columns of a tablet, or of a laptop beside the sidebar. */
const MEDIUM = 8;
/** The columns of a phone. */
const NARROW = 4;

/** The empty rows below the widgets during an arrangement, as high as a large widget. */
const SPARE = 8;
/** The widths of a widget in a grid of four columns: a cell, a half or the whole. */
const FRACTIONS = [1, 2, 4] as const;

/** A grid with room for eight of the narrowest columns and 7 gaps, and not for twelve. */
const MEDIUM_QUERY = "@container widget-grid (min-width: 596px) and (max-width: 899.98px)";
/** A grid with room for twelve of the narrowest columns and 11 gaps. */
const WIDE_QUERY = "@container widget-grid (min-width: 900px)";

/** The type of a dragged widget. */
const TYPE = "widget";
/** The media type of a widget dragged in, whose parameters tell the size before the drop. */
const MEDIA_TYPE = "application/x-destack-widget";
/** The droppable of a grid, alone in the manager. */
const GRID = "widget-grid";

/** The milliseconds of a second. */
const SECOND = 1000;

/** The fewest rows with room for a picture over the words, about 140 pixels. */
const PICTURE_ROWS = 3;

/** The styles of a grid of widgets. */
const styles = style.create({
    // measure the room for columns
    room: {
        width: "100%",
        containerType: "inline-size",
        containerName: "widget-grid",
    },
    grid: {
        position: "relative",
        display: "grid",
        gridTemplateColumns: {
            default: `repeat(${String(NARROW)}, minmax(0, 1fr))`,
            [MEDIUM_QUERY]: `repeat(${String(MEDIUM)}, minmax(0, 1fr))`,
            [WIDE_QUERY]: `repeat(${String(COLUMNS)}, minmax(0, 1fr))`,
        },
        gridAutoRows: `${String(ROW)}px`,
        maxWidth: `${String(COLUMNS * (COLUMN + GAP) - GAP)}px`,
        marginInline: "auto",
        gap: `${String(GAP)}px`,
    },
    // leave empty rows below the widgets to move one to
    height: (height: number) => ({ minHeight: `${String(height)}px` }),
    // mark the corners of the cells, each in the middle of a gap
    dots: {
        "::before": {
            content: "''",
            position: "absolute",
            inset: `${String(-GAP / 2)}px`,
            pointerEvents: "none",
            backgroundImage: `radial-gradient(circle, color-mix(in oklab, ${color.mutedForeground} 80%, transparent) 1.4px, transparent 1.8px)`,
            backgroundSize: {
                default: `calc(100% / ${String(NARROW)}) ${String(ROW + GAP)}px`,
                [MEDIUM_QUERY]: `calc(100% / ${String(MEDIUM)}) ${String(ROW + GAP)}px`,
                [WIDE_QUERY]: `calc(100% / ${String(COLUMNS)}) ${String(ROW + GAP)}px`,
            },
            // move each tile back by half of it, as a percentage leaves the tile out
            backgroundPosition: {
                default: `calc(100% / ${String(-2 * (NARROW - 1))}) ${String(-(ROW + GAP) / 2)}px`,
                [MEDIUM_QUERY]: `calc(100% / ${String(-2 * (MEDIUM - 1))}) ${String(-(ROW + GAP) / 2)}px`,
                [WIDE_QUERY]: `calc(100% / ${String(-2 * (COLUMNS - 1))}) ${String(-(ROW + GAP) / 2)}px`,
            },
        },
    },
    widget: {
        position: "relative",
        display: "flex",
        flexDirection: "column",
        boxSizing: "border-box",
        height: "100%",
        minWidth: 0,
        minHeight: 0,
        borderRadius: radius[4],
        transitionProperty: "opacity",
        transitionDuration: motion.durationMedium,
        transitionTimingFunction: motion.easingStandard,
    },
    card: {
        boxShadow: `0 0 0 ${stroke.border} ${color.border}, ${shadow.raised}`,
    },
    // clip the content, so the corner's buttons stand out of the widget
    content: {
        display: "flex",
        flexDirection: "column",
        flexGrow: 1,
        minWidth: 0,
        minHeight: 0,
        borderRadius: "inherit",
    },
    inset: {
        overflow: "hidden",
        padding: space[4],
    },
    // center a tile in each column of the screen, to the edges of the card
    tiles: {
        display: "grid",
        gridTemplateColumns: `repeat(auto-fill, ${tiles.size})`,
        justifyItems: "center",
        columnGap: space[4],
        // leave out the room over and under a tile
        marginBlock: `calc(-1 * ${space[2]})`,
        // leave the room between the tiles to the widget's link
        pointerEvents: "none",
    },
    // widen the columns for the titles, the first icon still at the edge
    tilesTitled: {
        gridTemplateColumns: `repeat(auto-fill, calc(${tiles.size} + ${space[5]}))`,
        columnGap: space[1],
        marginInlineStart: `calc(-1 * ${space[5]} / 2)`,
    },
    flowContent: { pointerEvents: "auto" },
    // stand over the widget's link
    actions: { position: "relative", display: "flex", alignItems: "center" },
    // cover the free room of the widget
    link: {
        position: "absolute",
        inset: 0,
        borderRadius: "inherit",
    },
    // set the figure over what belongs to it, or beside in a wide widget
    figure: {
        display: "flex",
        flexDirection: "column",
        flexGrow: 1,
        gap: space[1],
        minBlockSize: 0,
        minInlineSize: 0,
    },
    figureWide: { flexDirection: "row", gap: space[6] },
    // line up with the titles beside
    figureHeader: {
        paddingBlockStart: `calc(${space[1]} / 2)`,
        display: "flex",
        flexDirection: "column",
        flexShrink: 0,
        fontWeight: weight.medium,
    },
    figureValue: {
        fontSize: `calc(${space[8]} + ${space[2]})`,
        fontWeight: weight.medium,
        lineHeight: 1.1,
        fontVariantNumeric: "tabular-nums",
    },
    figureContent: {
        display: "flex",
        flexDirection: "column",
        flexGrow: 1,
        minBlockSize: 0,
        minInlineSize: 0,
    },
    // line up the rows with the title
    list: { marginInline: `calc(-1 * ${space[2]})` },
    // set each group apart from the one before
    group: {
        marginBlockStart: { default: null, ":not(:first-child)": space[3] },
    },
    heading: {
        margin: 0,
        marginBlockEnd: space[1],
        color: color.mutedForeground,
        fontWeight: weight.medium,
    },
    // stand quietly in the place of the first row
    empty: {
        flexGrow: 1,
        justifyContent: "center",
        minHeight: 0,
        padding: 0,
        color: color.mutedForeground,
        "::before": {
            content: "none",
        },
    },
    // center the loader on the whole widget
    loading: { position: "absolute", inset: 0 },
    // center the mark of a failure
    failure: {
        display: "grid",
        flexGrow: 1,
        alignContent: "center",
        textAlign: "center",
        padding: space[2],
    },
    // center what stands without a title
    flow: {
        // stand over the widget's link, which the free room belongs to
        position: "relative",
        pointerEvents: "none",
        display: "flex",
        flexDirection: "column",
        flexGrow: 1,
        flexShrink: 0,
    },
    // reach the edges of the card, over the widget's link
    bleed: {
        position: "relative",
        display: "flex",
        flexDirection: "column",
        flexGrow: 1,
        minHeight: 0,
        marginInline: `calc(-1 * ${space[4]})`,
        marginBlockEnd: `calc(-1 * ${space[4]})`,
    },
    // scroll what the widget has no room for, to the edges of the card
    limited: {
        // clip the hidden texts of the content too
        position: "relative",
        marginInline: `calc(-1 * ${space[4]})`,
        marginBlockEnd: `calc(-1 * ${space[4]})`,
        paddingInline: space[4],
        paddingBlockEnd: space[4],
        flexShrink: 1,
        flexBasis: 0,
        minHeight: 0,
        overflowY: "auto",
        scrollbarWidth: "thin",
    },
    // stand the icon and the words on one line
    picture: { marginBottom: 0 },
    emblem: {
        inlineSize: `calc(${space[8]} + ${space[3]})`,
        blockSize: `calc(${space[8]} + ${space[3]})`,
    },
    line: {
        flexDirection: "row",
        alignItems: "center",
        gap: space[2],
    },
    quiet: {
        color: color.mutedForeground,
        fontWeight: weight.regular,
    },
    header: {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: space[2],
        flexShrink: 0,
        // stand as high with buttons as without
        blockSize: space[5],
        marginBlockEnd: space[2],
        color: color.mutedForeground,
    },
    // stand apart from the widget above, where no card does
    headerPlain: { boxSizing: "content-box", paddingBlockStart: space[4] },
    // set the actions side by side at the end
    title: {
        margin: 0,
        marginInlineEnd: "auto",
        minWidth: 0,
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
        color: color.foreground,
        fontWeight: weight.medium,
    },
    // cover the cells of each width of the grid
    columns: (small: string, medium: string, wide: string) => ({
        gridColumn: { default: small, [MEDIUM_QUERY]: medium, [WIDE_QUERY]: wide },
    }),
    rows: (small: string, medium: string, wide: string) => ({
        gridRow: { default: small, [MEDIUM_QUERY]: medium, [WIDE_QUERY]: wide },
    }),
    // mark the place the dragged widget lands in
    lifted: {
        opacity: 0.35,
    },
    // cover the content while a person arranges the widgets
    cover: {
        position: "absolute",
        inset: 0,
        zIndex: 1,
        borderRadius: "inherit",
        cursor: "grab",
        userSelect: "none",
        outlineStyle: "solid",
        outlineWidth: stroke.border,
        outlineColor: {
            default: color.border,
            ":hover": { default: null, [media.hover]: color.mutedForeground },
        },
    },
    selected: {
        outlineWidth: stroke.ring,
        outlineColor: color.ring,
    },
    // leave room between the line and content without a card
    coverPlain: { outlineOffset: space[1] },
    // draw the box that selects, as on a canvas
    box: {
        position: "absolute",
        zIndex: 4,
        borderWidth: stroke.border,
        borderStyle: "solid",
        borderColor: color.ring,
        backgroundColor: `color-mix(in oklab, ${color.ring} 12%, transparent)`,
        pointerEvents: "none",
    },
    bounds: (left: number, top: number, width: number, height: number) => ({
        left,
        top,
        width,
        height,
    }),
    // scale a widget down to the room, without the unscaled height
    preview: {
        containerType: "inline-size",
        width: "100%",
        minHeight: 0,
    },
    source: { cursor: "grab" },
    // line up previews of one height, two beside each other in a panel
    gallery: {
        display: "grid",
        gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
        columnGap: space[3],
        rowGap: space[4],
    },
    galleryItem: {
        display: "flex",
        flexDirection: "column",
        gap: space[1],
        minWidth: 0,
    },
    // start the words at the edge of the preview
    galleryTitle: {
        justifyContent: "flex-start",
        // start the text at the edge of the preview
        paddingInline: 0,
        borderInlineWidth: 0,
        fontWeight: weight.regular,
    },
    // center a low widget, and clip a high one at the end
    galleryGround: {
        display: "grid",
        alignItems: "safe center",
        boxSizing: "border-box",
        minHeight: 0,
        aspectRatio: "4 / 3",
        overflow: "clip",
        // leave room for the shadow of a card
        overflowClipMargin: space[1],
    },
    ratio: (width: number, height: number) => ({
        maxWidth: `${String(width)}px`,
        aspectRatio: `${String(width)} / ${String(height)}`,
    }),
    scaled: (width: number, height: number) => ({
        width: `${String(width)}px`,
        height: `${String(height)}px`,
        // divide two lengths, as a scale takes a number
        transform: `scale(tan(atan2(100cqi, ${String(width)}px)))`,
        transformOrigin: "0 0",
    }),
    // follow the pointer, above the widgets around
    stretched: (
        width: number,
        height: number,
        inline: WidgetStretch["inline"],
        block: WidgetStretch["block"],
    ) => ({
        width: `${String(width)}px`,
        height: `${String(height)}px`,
        // leave the opposite edge in place
        justifySelf: inline,
        alignSelf: block,
        zIndex: 3,
    }),
    // mark the cells the widget covers once the pointer lets go
    landing: {
        boxSizing: "border-box",
        borderWidth: stroke.border,
        borderStyle: "solid",
        borderColor: color.ring,
        borderRadius: radius[4],
        backgroundColor: `color-mix(in oklab, ${color.ring} 12%, transparent)`,
    },
    // resize one side from anywhere on the edge
    edge: {
        position: "absolute",
        zIndex: 2,
        touchAction: "none",
    },
    inlineEdge: {
        insetBlock: 0,
        inlineSize: space[4],
        cursor: "ew-resize",
    },
    blockEdge: {
        insetInline: 0,
        blockSize: space[4],
        cursor: "ns-resize",
    },
    inlineStart: { insetInlineStart: `calc(-1 * ${space[2]})` },
    inlineEnd: { insetInlineEnd: `calc(-1 * ${space[2]})` },
    blockStart: { insetBlockStart: `calc(-1 * ${space[2]})` },
    blockEnd: { insetBlockEnd: `calc(-1 * ${space[2]})` },
    // center the dot on the corner's curve, where a quarter circle leaves 0.293 of the radius
    handle: {
        position: "absolute",
        zIndex: 3,
        display: "grid",
        placeItems: "center",
        inlineSize: space[6],
        blockSize: space[6],
        padding: 0,
        borderWidth: 0,
        backgroundColor: "transparent",
        cursor: "nwse-resize",
        touchAction: "none",
        "::after": {
            content: "''",
            boxSizing: "border-box",
            inlineSize: space[3],
            blockSize: space[3],
            borderRadius: radius.full,
            backgroundColor: color.ring,
        },
    },
    handleTop: { insetBlockStart: `calc(${radius[4]} * 0.293 - ${space[6]} / 2)` },
    handleBottom: { insetBlockEnd: `calc(${radius[4]} * 0.293 - ${space[6]} / 2)` },
    handleStart: { insetInlineStart: `calc(${radius[4]} * 0.293 - ${space[6]} / 2)` },
    handleEnd: { insetInlineEnd: `calc(${radius[4]} * 0.293 - ${space[6]} / 2)` },
    handleTurned: { cursor: "nesw-resize" },
    // center the dots on the outline around a widget without a card
    handlePlainTop: {
        insetBlockStart: `calc(${radius[4]} * 0.293 - ${space[6]} / 2 - ${space[1]})`,
    },
    handlePlainBottom: {
        insetBlockEnd: `calc(${radius[4]} * 0.293 - ${space[6]} / 2 - ${space[1]})`,
    },
    handlePlainStart: {
        insetInlineStart: `calc(${radius[4]} * 0.293 - ${space[6]} / 2 - ${space[1]})`,
    },
    handlePlainEnd: {
        insetInlineEnd: `calc(${radius[4]} * 0.293 - ${space[6]} / 2 - ${space[1]})`,
    },
});

/** A widget's place in the grid, in pixels from the corner. */
interface WidgetBounds {
    /** The widget's id. */
    readonly id: string;
    /** The distance from the grid's left edge. */
    readonly left: number;
    /** The distance from the grid's top edge. */
    readonly top: number;
}

/** A widget of a grid. */
interface WidgetEntry {
    /** The widget's id. */
    readonly id: string;
    /** The element. */
    readonly element: () => HTMLElement | undefined;
    /** Read the place on a wide screen. */
    readonly place: () => ScreenPlace;
    /** Read the area in a grid of some columns. */
    readonly sizeOf: (columns: number) => ScreenSize;
    /** Whether a person drags the corner. */
    readonly isResizing: () => boolean;
}

/** The areas of the widgets by id. */
type WidgetAreas = ReadonlyMap<string, ScreenArea>;

/** A drag that lifted a widget. */
interface WidgetLift {
    /** The areas in the grid shown, as the drag lifted. */
    readonly shown: WidgetAreas;
    /** How far from the widget's start and top the pointer pressed, in pixels. */
    grip: { readonly x: number; readonly y: number } | undefined;
}

/** The properties of a grid of widgets, native attributes included. */
export interface WidgetGridProperties
    extends Omit<JSX.HTMLAttributes<HTMLDivElement>, "class" | "style">, ElementProperties {
    /** The name announcements call the grid by. */
    readonly label: string;
    /** Whether a person moves, resizes and removes the widgets, false by default. */
    readonly isEditing?: boolean;
    /** Handle a person moving a widget, settled once the places show. */
    readonly onMove?: (places: ReadonlyMap<string, ScreenPlace>) => unknown;
    /** The ids of the widgets the person selected, none by default. */
    readonly selected?: readonly string[];
    /** Handle a person selecting other widgets. */
    readonly onSelectedChange?: (ids: readonly string[]) => unknown;
    /** Handle a person dropping a widget from a preview at a place. */
    readonly onAdd?: (widget: string, place: ScreenPlace) => unknown;
    /** Handle an area of a wide screen that a person draws on empty cells. */
    readonly onDraw?: (area: ScreenArea) => unknown;
}

/** The widgets of a grid, and a person's arrangement. */
class WidgetGridState {
    /** The drags of the grid. */
    readonly manager: DragManager;
    /** The grid's properties. */
    readonly properties: WidgetGridProperties;
    /** The areas on a wide screen, with the change a person makes now. */
    readonly #wide: Accessor<WidgetAreas>;
    /** The areas on a tablet. */
    readonly #medium: Accessor<WidgetAreas>;
    /** The areas on a phone. */
    readonly #narrow: Accessor<WidgetAreas>;
    /** The areas on a wide screen without the drag. */
    readonly #still: Accessor<WidgetAreas>;
    /** The widgets by id. */
    readonly #entries = new Map<string, WidgetEntry>();
    /** The size of a widget dragged in from a preview, absent without one. */
    readonly #added: Accessor<ScreenSize | undefined>;
    /** The areas after a drop until the owner shows them, absent otherwise. */
    readonly #dropped: Accessor<WidgetAreas | undefined>;
    /** Set the areas after a drop. */
    readonly #setDropped: Setter<WidgetAreas | undefined>;
    /** The drag under way. */
    #lift: WidgetLift | undefined = undefined;
    /** Where each widget stands, by id. */
    #bounds: ReadonlyMap<string, WidgetBounds> = new Map();
    /** How many times a widget came or went. */
    readonly #changes: Accessor<number>;
    /** Count a change. */
    readonly #setChanges: Setter<number>;
    /** How many columns the grid has. */
    readonly columns: Accessor<number>;
    /** Set how many columns fit. */
    readonly #setColumns: Setter<number>;
    /** The grid's element. */
    element: HTMLElement | undefined = undefined;

    /** Create the state of a grid from its properties. */
    constructor(properties: WidgetGridProperties, manager: DragManager) {
        // follow the changes of the widgets
        this.properties = properties;
        this.manager = manager;
        const [changes, setChanges] = createSignal(0, { ownedWrite: true });
        this.#changes = changes;
        this.#setChanges = setChanges;

        // count the columns that fit
        const [columns, setColumns] = createSignal(NARROW, { ownedWrite: true });
        this.columns = columns;
        this.#setColumns = setColumns;

        // show a drop until the owner does
        const [dropped, setDropped] = createSignal<WidgetAreas | undefined>(undefined, {
            ownedWrite: true,
        });
        this.#dropped = dropped;
        this.#setDropped = setDropped;

        // settle the widgets, the one a person resizes first
        this.#still = createMemo(
            () => {
                // follow each widget that comes or goes
                this.#changes();
                const entries = [...this.#entries.values()];
                const areas = new Map(
                    entries.map((entry) => [
                        entry.id,
                        { ...entry.place(), ...entry.sizeOf(COLUMNS) },
                    ]),
                );

                // let one that is resized push the others
                const resized = entries.filter((each) => each.isResizing()).map(({ id }) => id);

                return ScreenArea.settle(areas, resized);
            },
            { equals: isSameAreas },
        );

        // make room for a widget dragged in
        this.#added = createMemo(
            () => {
                const operation = manager.operation();

                return operation === undefined ? undefined : sizeOfType(operation.type);
            },
            { equals: (one, other) => one === other || (!!one && !!other && isSame(one, other)) },
        );

        // move the dragged widget to where it lands
        const aim = createMemo(() => {
            const target = manager.targetIn(GRID);

            return target?.kind === "cell" ? target.key : undefined;
        });
        this.#wide = createMemo(
            () => {
                // read the drag
                const [item, key, still] = [manager.item(), aim(), this.#still()];
                const [added, landed] = [this.#added(), this.#dropped()];
                if (item === undefined || key === undefined) {
                    return landed ?? still;
                }

                // move the dragged widget, or add the one dragged in
                const place = placeOf(key);

                return added === undefined
                    ? this.#moveTo(still, item, place)
                    : ScreenArea.settle(new Map([...still, [item, { ...place, ...added }]]), [
                          item,
                      ]);
            },
            { equals: isSameAreas },
        );
        this.#medium = createMemo(() => this.#fold(this.#wide()), { equals: isSameAreas });
        this.#narrow = createMemo(() => this.#stack(this.#wide()), { equals: isSameAreas });

        // slide every widget to the new place, and end the lift
        createEffect(
            () => [this.#wide(), this.#medium(), this.#narrow()],
            () => this.#settle(),
        );
        createEffect(
            () => manager.item(),
            (item) => {
                if (item === undefined) {
                    this.#lift = undefined;
                }
            },
        );
        void new Droppable(
            {
                id: GRID,
                group: TYPE,
                axis: "both",
                element: () => this.element,
                accepts: (source) =>
                    source.type === TYPE ||
                    (properties.isEditing === true &&
                        properties.onAdd !== undefined &&
                        sizeOfType(source.type) !== undefined),
                measure: () => {
                    this.#lift ??= { shown: untrack(this.#shown), grip: undefined };
                },
                targetAt: (x, y, operation) => this.#targetAt(x, y, operation),
                step: (from, step) => this.#step(from, step),
                enter: () => targetOf({ column: 0, row: 0 }),
                describe: (target) => this.#describe(target),
                drop: (operation) => this.#drop(operation),
            },
            manager,
        );
    }

    /** Add a widget until it unmounts. */
    add(entry: WidgetEntry): void {
        this.#entries.set(entry.id, entry);
        this.#setChanges((count) => count + 1);
        onCleanup(() => {
            this.#entries.delete(entry.id);
            this.#setChanges((count) => count + 1);
        });
    }

    /** Fit the columns to a width: four, eight or twelve. */
    fit(width: number): void {
        const fitting = [COLUMNS, MEDIUM].find((each) => lengthOf(each, NARROWEST) <= width);
        this.#setColumns(fitting ?? NARROW);
    }

    /** Read the pixels of one column of a widget, with the gap. */
    column(): number {
        const width = (this.element?.offsetWidth ?? 0) + GAP;
        const columns = untrack(this.columns);

        // a tablet shows two thirds of the columns
        return width / (columns === NARROW ? NARROW : COLUMNS);
    }

    /** Read the area of a widget for each width of the grid. */
    areasOf(id: string): Readonly<Record<"narrow" | "medium" | "wide", ScreenArea>> {
        const read = (areas: Accessor<WidgetAreas>) => areas().get(id) ?? UNPLACED;

        return {
            narrow: read(this.#narrow),
            medium: read(this.#medium),
            wide: read(this.#wide),
        };
    }

    /** Read the row below the last widget. */
    bottom(): number {
        return Math.max(0, ...[...this.#shown().values()].map(({ row, rows }) => row + rows));
    }

    /** Read a widget's element. */
    elementOf(id: string): HTMLElement | undefined {
        return this.#entries.get(id)?.element();
    }

    /** Read where a widget stands. */
    homeOf(id: string): DragTarget {
        return targetOf(untrack(this.#still).get(id) ?? UNPLACED);
    }

    /** Read the areas in the grid shown. */
    readonly #shown = (): WidgetAreas => {
        const columns = this.columns();

        return columns === COLUMNS
            ? this.#wide()
            : columns === MEDIUM
              ? this.#medium()
              : this.#narrow();
    };

    /** Fold a wide screen to the columns of a tablet, each widget at the same share. */
    #fold(wide: WidgetAreas): WidgetAreas {
        const areas = [...wide].map(([id, area]): [string, ScreenArea] => {
            // cover the cells between both edges, no fewer than the widget needs
            const { columns: least, rows } = this.#sizeOf(id, MEDIUM);
            const start = scale(area.column);
            const columns = Math.max(least, scale(area.column + area.columns) - start);

            return [
                id,
                { column: Math.min(start, MEDIUM - columns), row: area.row, columns, rows },
            ];
        });

        return ScreenArea.settle(new Map(areas));
    }

    /** Stack a wide screen on a phone, row by row. */
    #stack(wide: WidgetAreas): WidgetAreas {
        const stacked = new Map<string, ScreenArea>();
        for (const id of orderOf(wide)) {
            const size = this.#sizeOf(id, NARROW);
            const place = ScreenArea.place([...stacked.values()], size, NARROW);
            stacked.set(id, { ...place, ...size });
        }

        return stacked;
    }

    /** Read the cells a widget covers in a grid of some columns. */
    #sizeOf(id: string, columns: number): ScreenSize {
        const added = this.#added();
        const entry = this.#entries.get(id);

        return entry === undefined && added !== undefined
            ? { columns: Math.min(columns, added.columns), rows: added.rows }
            : (entry?.sizeOf(columns) ?? UNPLACED);
    }

    /** Find the place a widget lands at with the pointer at a point. */
    #targetAt(x: number, y: number, { item, from, offsetX, offsetY }: DragOperation): DragTarget {
        // read the point from the grid's start, on the side a reader starts from
        const corner = this.element?.getBoundingClientRect();
        const lift = this.#lift;
        const columns = untrack(this.columns);
        const isAdded = untrack(this.#added) !== undefined;
        const home = isAdded
            ? { ...UNPLACED, ...untrack(() => this.#sizeOf(item, columns)) }
            : lift?.shown.get(item);
        if (corner === undefined || lift === undefined || home === undefined) {
            return from;
        }
        const width = (corner.width + GAP) / columns;
        const isReversed = this.manager.locale().direction === "rtl";
        const inline = isReversed ? corner.right - x : x - corner.left;
        const block = y - corner.top;

        // move the widget by the point a person pressed, one dragged in by its center
        lift.grip ??= isAdded
            ? { x: (home.columns * width) / 2, y: (home.rows * (ROW + GAP)) / 2 }
            : {
                  x: inline - (isReversed ? -offsetX : offsetX) - home.column * width,
                  y: block - offsetY - home.row * (ROW + GAP),
              };
        const column = Math.round((inline - lift.grip.x) / width);
        const row = Math.max(0, Math.round((block - lift.grip.y) / (ROW + GAP)));
        const place = {
            column: Math.min(Math.max(0, column), columns - home.columns),
            row,
        };

        // stay at home, else read the place on a wide screen
        if (!isAdded && place.column === home.column && place.row === home.row) {
            return from;
        }

        return targetOf(
            columns === COLUMNS
                ? place
                : columns === MEDIUM
                  ? { column: Math.round((place.column * COLUMNS) / MEDIUM), row: place.row }
                  : this.#unstack(item, { ...home, ...place }),
        );
    }

    /** Find the place on a wide screen of an area on a phone. */
    #unstack(item: string | undefined, area: ScreenArea): ScreenPlace {
        // find the widget the area lies on, without the dragged one
        const wide = new Map([...untrack(this.#still)].filter(([id]) => id !== item));
        const shown = this.#stack(wide);
        const order = orderOf(shown);
        const under = order.find((id) => ScreenArea.isOver(shown.get(id) ?? UNPLACED, area));
        const below = {
            column: 0,
            row: Math.max(0, ...[...wide.values()].map(({ row, rows }) => row + rows)),
        };
        if (under === undefined) {
            return below;
        }

        // start where the widget does, or the one after it from its middle on
        const { row, rows } = shown.get(under) ?? UNPLACED;
        const next = order[order.indexOf(under) + 1];
        const found = area.row <= row + rows / 2 ? under : next;

        return (found === undefined ? undefined : wide.get(found)) ?? below;
    }

    /** Step a widget to the next place in a direction that changes the grid. */
    #step(from: DragTarget, step: DragStep): DragTarget | undefined {
        // read the grid as the drag shows it
        const item = untrack(() => this.manager.item());
        const still = untrack(this.#still);
        const area = item === undefined ? undefined : still.get(item);
        if (item === undefined || area === undefined || from.kind !== "cell") {
            return undefined;
        }
        const place = placeOf(from.key);
        const shown = this.#moveTo(still, item, place);
        const bottom = Math.max(...[...still.values()].map(({ row, rows }) => row + rows));

        // pass the places that change nothing
        const [across, down] = STEPS[step];
        for (let count = 1; count <= Math.max(bottom + SPARE, COLUMNS); count += 1) {
            const next = { column: place.column + across * count, row: place.row + down * count };
            const isInside =
                next.column >= 0 &&
                next.column + area.columns <= COLUMNS &&
                next.row >= 0 &&
                next.row <= bottom + SPARE;
            if (!isInside) {
                return undefined;
            }
            if (!isSameAreas(this.#moveTo(still, item, next), shown)) {
                return targetOf(next);
            }
        }

        return undefined;
    }

    /** Describe a place by its column and row in the grid shown. */
    #describe(target: DragTarget): DragPlace {
        // read where the widget settles
        const place = target.kind === "cell" ? placeOf(target.key) : UNPLACED;
        const item = untrack(() => this.manager.item());
        const still = untrack(this.#still);
        const { column, row } =
            (item === undefined ? undefined : this.#moveTo(still, item, place).get(item)) ?? place;
        const label = t`column ${argument("column")}, row ${argument("row")} in ${argument("list")}`;

        return {
            kind: "label",
            label: this.manager
                .locale()
                .render(label, { column: column + 1, row: row + 1, list: this.properties.label }),
        };
    }

    /** Report a drop as the places of all widgets, or as a widget to add. */
    #drop({ item, items, target, type }: DragOperation & { readonly target: DragTarget }): unknown {
        if (target.kind !== "cell") {
            return undefined;
        }
        const place = placeOf(target.key);
        const added = items.find((each) => each.kind === "text" && each.type === type);

        return added?.kind === "text"
            ? this.properties.onAdd?.(added.text, place)
            : this.#land(this.#moveTo(untrack(this.#still), item, place));
    }

    /** Show a move at once, and hand over to the owner once the owner shows the move. */
    async #land(areas: WidgetAreas): Promise<void> {
        this.#setDropped(areas);
        try {
            await this.properties.onMove?.(areas);
        } finally {
            this.#setDropped(undefined);
        }
    }

    /** Move a widget to a place, and the other selected widgets by the same step. */
    #moveTo(areas: WidgetAreas, id: string, place: ScreenPlace): WidgetAreas {
        // leave every widget in place without a step, or for a widget dragged in
        const home = areas.get(id) ?? place;
        const step = { columns: place.column - home.column, rows: place.row - home.row };

        return step.columns === 0 && step.rows === 0
            ? areas
            : ScreenArea.move(areas, this.#movedWith(id), step);
    }

    /** List the widgets that move with one: every selected one, or that one alone. */
    #movedWith(id: string): readonly string[] {
        const selected = untrack(() => this.selected());

        return selected.includes(id) ? selected : [id];
    }

    /** Report whether a widget follows the drag under way. */
    isLifted(id: string): boolean {
        const item = this.manager.item();

        return item !== undefined && this.#movedWith(item).includes(id);
    }

    /** List the selected widgets in the grid. */
    selected(): readonly string[] {
        this.#changes();

        return (this.properties.selected ?? []).filter((id) => this.#entries.has(id));
    }

    /** Select a widget alone, or toggle the widget among the selected ones. */
    select(id: string, isAdded = false): void {
        // list the selected widgets
        const before = untrack(() => this.selected());
        const others = before.filter((each) => each !== id);
        const next = !isAdded ? [id] : others.length < before.length ? others : [...before, id];

        // report others than before
        if (next.length !== before.length || next.some((each) => !before.includes(each))) {
            this.properties.onSelectedChange?.(next);
        }
    }

    /** List the widgets that share a pixel with a box in the grid. */
    within({ left, top, width, height }: WidgetBox): readonly string[] {
        return [...this.#entries.values()].flatMap(({ id, element }) => {
            const found = element();
            const isInside =
                found !== undefined &&
                found.offsetLeft < left + width &&
                left < found.offsetLeft + found.offsetWidth &&
                found.offsetTop < top + height &&
                top < found.offsetTop + found.offsetHeight;

            return isInside ? [id] : [];
        });
    }

    /** Read the cells a box covers, absent where a widget is or for less than two cells. */
    emptyAt({ left, top, width, height }: WidgetBox): ScreenArea | undefined {
        // find the cells at both corners
        const columns = untrack(this.columns);
        const across = ((this.element?.offsetWidth ?? 0) + GAP) / columns;
        const down = ROW + GAP;
        const column = Math.max(0, Math.floor(left / across));
        const row = Math.max(0, Math.floor(top / down));
        const area = {
            column,
            row,
            columns: Math.min(columns, Math.ceil((left + width) / across)) - column,
            rows: Math.ceil((top + height) / down) - row,
        };

        // refuse a single cell, as a press slips that far
        const shown = [...untrack(this.#shown).values()];
        const isEmpty =
            area.columns * area.rows > 1 && !shown.some((each) => ScreenArea.isOver(each, area));
        if (!isEmpty) {
            return undefined;
        }

        // cover the whole row below the others where the grid stacks the widgets
        const size = { columns: NARROW, rows: area.rows };

        return columns === NARROW ? { ...ScreenArea.place(shown, size, NARROW), ...size } : area;
    }

    /** Read an area of the grid shown as the area on a wide screen. */
    widened(area: ScreenArea): ScreenArea {
        // read the same share of a wide screen
        const { column, columns } = area;
        const share = COLUMNS / untrack(this.columns);
        const start = Math.round(column * share);
        const size = { columns: Math.round((column + columns) * share) - start, rows: area.rows };

        // find the place on a wide screen where a phone stacks the widgets
        const { row, ...place } =
            untrack(this.columns) === NARROW
                ? this.#unstack(undefined, area)
                : { column: start, row: area.row };

        return { ...size, row, column: Math.min(place.column, COLUMNS - size.columns) };
    }

    /** Read the id of a widget dragged in over the grid. */
    added(): string | undefined {
        const item = this.manager.item();

        return this.#added() !== undefined && item !== undefined && this.#wide().has(item)
            ? item
            : undefined;
    }

    /** Slide each widget from the old place to the new one. */
    #settle(): void {
        // read where each stands now
        const before = this.#bounds;
        const places = [...this.#entries.values()].flatMap(({ id, element }) => {
            const found = element();

            return found === undefined
                ? []
                : [{ id, left: found.offsetLeft, top: found.offsetTop }];
        });
        this.#bounds = new Map(places.map((each) => [each.id, each]));
        for (const { id, left, top } of places) {
            // add the distance to a slide under way
            const from = before.get(id);
            const element = this.elementOf(id);
            if (
                from !== undefined &&
                element !== undefined &&
                (from.left !== left || from.top !== top)
            ) {
                const { transitionDuration, transitionTimingFunction } = getComputedStyle(element);
                element.animate(
                    [
                        {
                            transform: `translate(${String(from.left - left)}px, ${String(from.top - top)}px)`,
                        },
                        { transform: "translate(0px, 0px)" },
                    ],
                    {
                        duration: Number.parseFloat(transitionDuration) * SECOND,
                        easing: transitionTimingFunction,
                        composite: "add",
                    },
                );
            }
        }
    }
}

/** The height that the content of a widget needs. */
interface WidgetHeight {
    /** The pixels from the top of the widget to the end, zero before the first measure. */
    readonly pixels: number;
    /** Whether the content stays within the size a person set. */
    readonly isLimited: boolean;
}

/** The height of content that is not measured. */
const UNMEASURED: WidgetHeight = { pixels: 0, isLimited: true };

/** The state of a widget that the content reads. */
interface WidgetItemState {
    /** The size in cells of the grid. */
    readonly size: Accessor<ScreenSize>;
    /** Whether the widget draws without a card. */
    readonly isPlain: Accessor<boolean>;
    /** Whether a person arranges the widgets. */
    readonly isEditing: Accessor<boolean>;
    /** Whether the widget is a picture of a widget that a person may add. */
    readonly isPreview: Accessor<boolean>;
    /** Set the height of the content. */
    readonly fit: (height: WidgetHeight) => void;
    /** Limit how small a person makes the widget, undefined for the declared size. */
    readonly limit: (smallest: Accessor<ScreenSize> | undefined) => void;
}

/** The nearest widget, null outside one. */
const WidgetItemContext = createContext<WidgetItemState | null>(null);

/** Read the nearest widget. */
function useWidgetItem(): WidgetItemState {
    const item = useContext(WidgetItemContext);
    if (item === null) {
        throw new TypeError("a part of a widget needs a widget item around it");
    }

    return item;
}

/** How large the tiles of a widget are. */
export type WidgetTileSize = "small" | "medium" | "large";

/** Render tiles from the start in rows, close together. */
export function WidgetTiles(properties: {
    /** How large the tiles are, medium by default. */
    readonly size?: WidgetTileSize;
    /** Whether titles stand below the tiles, which then need more room, by default. */
    readonly isTitled?: boolean;
    /** The tiles. */
    readonly children: JSX.Element;
}): JSX.Element {
    return (
        <div
            data-slot="widget-tiles"
            {...style.attrs(
                styles.tiles,
                properties.isTitled !== false && styles.tilesTitled,
                tileSizes[properties.size ?? "medium"],
            )}
        >
            {properties.children}
        </div>
    );
}

/** The options of the nearest widget's size. */
export interface WidgetSizeOptions {
    /** The smallest size a person can choose, by default the declared one. */
    readonly smallest?: Accessor<ScreenSize>;
}

/** Read the nearest widget's size in cells, also during a resize. */
export function useWidgetSize({ smallest }: WidgetSizeOptions = {}): Accessor<ScreenSize> {
    // limit the size while the content is on the page
    const item = useWidgetItem();
    onSettled(() => {
        if (smallest === undefined) {
            return undefined;
        }
        item.limit(smallest);

        return () => item.limit(undefined);
    });

    return item.size;
}

/** Read whether the nearest widget draws on the page, without a card around. */
export function useWidgetPlain(): Accessor<boolean> {
    return useWidgetItem().isPlain;
}

/** The nearest grid, null outside one. */
const WidgetGridContext = createContext<WidgetGridState | null>(null);

/** A box in the grid in pixels. */
interface WidgetBox {
    /** The distance from the left edge. */
    readonly left: number;
    /** The distance from the top edge. */
    readonly top: number;
    /** The width. */
    readonly width: number;
    /** The height. */
    readonly height: number;
}

/** Render a grid of widgets, as many columns as fit. */
export function WidgetGrid(properties: WidgetGridProperties): JSX.Element {
    // move the widgets by drags
    const drags = useDragManager();
    const grid = new WidgetGridState(properties, drags.manager);
    const [room, setRoom] = createSignal<HTMLElement | undefined>(undefined, { ownedWrite: true });
    createResizeObserver(room, ({ width }) => grid.fit(width));
    const rest = omit(
        properties,
        "label",
        "isEditing",
        "onMove",
        "selected",
        "onSelectedChange",
        "onAdd",
        "onDraw",
        "children",
    );

    // draw an area on empty cells
    const [sketch, setSketch] = createSignal<ScreenArea | undefined>(undefined, {
        ownedWrite: true,
    });

    // select the widgets in a box drawn over them
    const [box, setBox] = createSignal<WidgetBox | undefined>(undefined, { ownedWrite: true });
    const { clock } = useEnvironment();
    let start = { x: 0, y: 0 };
    let before: readonly string[] = [];
    const drawing = new Move(
        {
            canStart: ({ pointerType, target }) =>
                properties.isEditing === true && pointerType !== "touch" && target === grid.element,
            onMoveStart: ({ clientX, clientY, offsetX, offsetY, shiftKey }) => {
                // start where the pointer pressed
                const edge = grid.element?.getBoundingClientRect() ?? { left: 0, top: 0 };
                start = { x: clientX - offsetX - edge.left, y: clientY - offsetY - edge.top };
                before = shiftKey ? untrack(() => grid.selected()) : [];
            },
            onMove: ({ clientX, clientY }) => {
                // span the box from where the pointer pressed
                const edge = grid.element?.getBoundingClientRect() ?? { left: 0, top: 0 };
                const [x, y] = [clientX - edge.left, clientY - edge.top];
                const next = {
                    left: Math.min(start.x, x),
                    top: Math.min(start.y, y),
                    width: Math.abs(x - start.x),
                    height: Math.abs(y - start.y),
                };

                // cover the empty cells, or select what the box touches
                const ids = [...new Set([...before, ...grid.within(next)])];
                const isFree = ids.length === 0 && properties.onDraw !== undefined;
                const cells = isFree ? grid.emptyAt(next) : undefined;
                setSketch(cells);
                setBox(cells === undefined ? next : undefined);
                const shown = untrack(() => grid.selected());
                if (ids.length !== shown.length || ids.some((id) => !shown.includes(id))) {
                    properties.onSelectedChange?.(ids);
                }
            },
            onMoveEnd: () => {
                // remove the box and the area, and report the area
                const area = untrack(sketch);
                setBox(undefined);
                setSketch(undefined);
                if (area !== undefined) {
                    void properties.onDraw?.(grid.widened(area));
                }
            },
        },
        clock,
    );

    return (
        <WidgetGridContext value={grid}>
            <div {...style.attrs(styles.room)}>
                {/* Width, apart from the height that the columns change */}
                <div ref={setRoom} />

                {/* Widgets */}
                {renderElement(
                    "div",
                    "widget-grid",
                    mergeProperties(rest, drawing.attributes()),
                    () => [
                        styles.grid,
                        properties.isEditing === true && styles.dots,
                        properties.isEditing === true &&
                            styles.height(lengthOf(grid.bottom() + SPARE, ROW)),
                    ],
                    {
                        ref: (element: HTMLElement) => (grid.element = element),
                        get children() {
                            return (
                                <>
                                    {/* Where a widget dragged in lands */}
                                    <Show when={grid.added()}>
                                        {(id) => (
                                            <div
                                                aria-hidden="true"
                                                {...style.attrs(
                                                    styles.landing,
                                                    ...stylesOf(grid.areasOf(id())),
                                                )}
                                            />
                                        )}
                                    </Show>
                                    {properties.children}

                                    {/* Area drawn on empty cells */}
                                    <Show when={sketch()}>
                                        {(cells) => (
                                            <div
                                                aria-hidden="true"
                                                data-slot="widget-area"
                                                {...style.attrs(
                                                    styles.landing,
                                                    ...stylesOf({
                                                        narrow: cells(),
                                                        medium: cells(),
                                                        wide: cells(),
                                                    }),
                                                )}
                                            />
                                        )}
                                    </Show>

                                    {/* Box that selects */}
                                    <Show when={box()}>
                                        {(edges) => (
                                            <div
                                                aria-hidden="true"
                                                {...style.attrs(
                                                    styles.box,
                                                    styles.bounds(
                                                        edges().left,
                                                        edges().top,
                                                        edges().width,
                                                        edges().height,
                                                    ),
                                                )}
                                            />
                                        )}
                                    </Show>
                                </>
                            );
                        },
                    },
                )}
            </div>
            <DragPreview manager={grid.manager} element={(id) => grid.elementOf(id)} />
            <Show when={!drags.isShared}>
                <DragAnnouncer manager={grid.manager} />
            </Show>
        </WidgetGridContext>
    );
}

/** The properties of a widget, native attributes included. */
export interface WidgetItemProperties
    extends
        Omit<JSX.HTMLAttributes<HTMLElement>, "class" | "style" | "id" | "onResize">,
        ElementProperties {
    /** The widget's id, unique in the grid. */
    readonly id: string;
    /** What the widget is called, such as Up next. */
    readonly label: string;
    /** The place on a wide screen. */
    readonly place: ScreenPlace;
    /** The size in cells. */
    readonly size: ScreenSize;
    /** The smallest size, one cell by default. */
    readonly smallest?: ScreenSize;
    /** The largest size, the grid's columns and twelve rows by default. */
    readonly largest?: ScreenSize;
    /** Whether the widget draws on a card, as by default, or on the page. */
    readonly variant?: "card" | "plain";
    /** Handle a resize, absent for a fixed size. */
    readonly onResize?: (area: ScreenArea) => unknown;
}

/** The smallest size of a widget that sets none. */
const SMALLEST: ScreenSize = { columns: 1, rows: 1 };
/** The largest size of a widget that sets none: the grid's width, and the height of a laptop. */
const LARGEST: ScreenSize = { columns: COLUMNS, rows: 12 };

/** Render a widget of the nearest grid. */
export function WidgetItem(properties: WidgetItemProperties): JSX.Element {
    // read the grid and the widget's id
    const grid = useContext(WidgetGridContext);
    if (grid === null) {
        throw new TypeError("a widget needs a widget grid around it");
    }
    const id = untrack(() => properties.id);
    const locale = useLocale();
    let element: HTMLElement | undefined;
    let cover: HTMLElement | undefined;

    // show the area a person drags an edge to
    const [dragged, setDragged] = createSignal<ScreenArea | undefined>(undefined, {
        ownedWrite: true,
    });
    const [content, setContent] = createSignal<Accessor<ScreenSize> | undefined>(undefined, {
        ownedWrite: true,
    });
    const smallest = (): ScreenSize =>
        limit(content()?.() ?? SMALLEST, properties.smallest ?? SMALLEST, LARGEST);
    const shown = (): ScreenArea => dragged() ?? { ...properties.place, ...properties.size };
    const limited = (next: ScreenSize, from: ScreenArea, sides: WidgetSides) => {
        // end at the edges of the grid
        const { largest = LARGEST } = properties;
        const columns = sides.inline < 0 ? from.column + from.columns : COLUMNS - from.column;
        const rows = sides.block < 0 ? from.row + from.rows : largest.rows;

        return limit(next, smallest(), {
            columns: Math.min(largest.columns, columns),
            rows: Math.min(largest.rows, rows),
        });
    };

    // follow the pointer in pixels, and let go once the grid has the new size
    const [stretch, setStretch] = createSignal<WidgetStretch | undefined>(undefined, {
        ownedWrite: true,
    });
    createEffect(
        () => [properties.size, properties.place],
        () => {
            if (untrack(stretch) === undefined) {
                setDragged(undefined);
            }
        },
        { defer: true },
    );
    const isEditing = () => grid.properties.isEditing === true;
    const isSelected = () => grid.selected().includes(id);
    const isPlain = () => properties.variant === "plain";
    const isAlone = () => isSelected() && grid.selected().length === 1;

    // show a widget that a person just added until the person moves
    onSettled(() => {
        const isAdded = untrack(() => isEditing() && isAlone());

        return isAdded && element !== undefined ? followElement(element) : undefined;
    });
    const draggable = new Draggable(
        {
            id,
            type: TYPE,
            kind: "move",
            label: () => properties.label,
            element: () => cover,
            home: () => grid.homeOf(id),
            isDisabled: () => !isEditing(),
        },
        grid.manager,
    );
    const [filled, fit] = useContentHeight();
    const roomOf = (available: number): WidgetRoom => ({
        smallest: smallest(),
        available,
        filled: filled(),
    });
    grid.add({
        id,
        element: () => element,
        place: shown,
        sizeOf: (columns) => spanOf(shown(), roomOf(columns)),
        isResizing: () => dragged() !== undefined,
    });
    const item: WidgetItemState = {
        size: createMemo(
            () => {
                const { narrow, medium, wide } = grid.areasOf(id);
                const columns = grid.columns();

                return columns === COLUMNS ? wide : columns === MEDIUM ? medium : narrow;
            },
            { equals: isSame },
        ),
        isPlain,
        isEditing,
        isPreview: () => false,
        fit,
        limit: (next) => void setContent(() => next),
    };
    const rest = omit(
        properties,
        "id",
        "label",
        "place",
        "size",
        "smallest",
        "largest",
        "variant",
        "onResize",
        "children",
    );

    // resize from a corner or an edge, the grid by cells and the widget with the pointer
    let start = { ...UNPLACED, width: 0, height: 0 };
    const { clock } = useEnvironment();
    const resizing = (sides: WidgetSides) =>
        new Move(
            {
                distance: 0,
                onMoveStart: () => {
                    // measure the widget before the first step
                    const { offsetWidth: width = 0, offsetHeight: height = 0 } = element ?? {};
                    start = { ...untrack(shown), width, height };
                    grid.select(id);
                },
                onMove: (event) => {
                    // step one cell for each arrow key
                    const mirror = locale().direction === "rtl" ? -1 : 1;
                    if (event.pointerType === "keyboard") {
                        const area = untrack(shown);
                        const size = {
                            columns: area.columns + event.deltaX * mirror,
                            rows: area.rows + event.deltaY,
                        };
                        setDragged({ ...area, ...limited(size, area, sides) });

                        return;
                    }

                    // follow a pointer from the smallest to the largest size
                    const [column, row] = [grid.column(), ROW + GAP];
                    const across = (event.offsetX * mirror * sides.inline) / column;
                    const down = (event.offsetY * sides.block) / row;
                    const { columns, rows } = limited(
                        { columns: start.columns + across, rows: start.rows + down },
                        start,
                        sides,
                    );
                    setStretch({
                        width: start.width + (columns - start.columns) * column,
                        height: start.height + (rows - start.rows) * row,
                        inline: sides.inline < 0 ? "end" : "start",
                        block: sides.block < 0 ? "end" : "start",
                    });

                    // cover the nearest cells
                    const size = { columns: Math.round(columns), rows: Math.round(rows) };
                    const next = {
                        ...size,
                        column:
                            start.column + (sides.inline < 0 ? start.columns - size.columns : 0),
                        row: start.row + (sides.block < 0 ? start.rows - size.rows : 0),
                    };
                    if (!isSame(next, untrack(shown))) {
                        setDragged(next);
                    }
                },
                onMoveEnd: () => {
                    // glide from the pointer to the cells
                    const from = untrack(stretch);
                    setStretch(undefined);
                    if (from !== undefined && element !== undefined) {
                        glide(element, from);
                    }

                    // report a new size
                    const next = untrack(dragged);
                    if (next === undefined || isSame(next, properties.size)) {
                        setDragged(undefined);
                    } else {
                        void properties.onResize?.(next);
                    }
                },
            },
            clock,
        );
    const corner = resizing({ inline: 1, block: 1 });
    const edges = [
        { move: resizing({ inline: 1, block: 0 }), xstyle: [styles.inlineEdge, styles.inlineEnd] },
        { move: resizing({ inline: 0, block: 1 }), xstyle: [styles.blockEdge, styles.blockEnd] },
    ];

    // resize from the other sides where the widgets stand at places of their own
    const starts = [
        {
            move: resizing({ inline: -1, block: 0 }),
            xstyle: [styles.inlineEdge, styles.inlineStart],
        },
        {
            move: resizing({ inline: 0, block: -1 }),
            xstyle: [styles.blockEdge, styles.blockStart],
        },
    ];
    const corners = [
        {
            move: resizing({ inline: -1, block: -1 }),
            xstyle: [styles.handleTop, styles.handleStart],
            plain: [styles.handlePlainTop, styles.handlePlainStart],
        },
        {
            move: resizing({ inline: 1, block: -1 }),
            xstyle: [styles.handleTop, styles.handleEnd, styles.handleTurned],
            plain: [styles.handlePlainTop, styles.handlePlainEnd],
        },
        {
            move: resizing({ inline: -1, block: 1 }),
            xstyle: [styles.handleBottom, styles.handleStart, styles.handleTurned],
            plain: [styles.handlePlainBottom, styles.handlePlainStart],
        },
    ];
    const hasPlace = () => grid.columns() > NARROW;

    // set the area for each width of the grid
    const area = () => stylesOf(grid.areasOf(id));

    // draw the widget, and the controls on top
    const widget = renderElement(
        "section",
        "widget-item",
        rest,
        () => {
            // stand above the others during the drag
            const followed = stretch();

            return [
                styles.widget,
                properties.variant !== "plain" && [surface.card, styles.card],
                area(),
                followed !== undefined &&
                    styles.stretched(
                        followed.width,
                        followed.height,
                        followed.inline,
                        followed.block,
                    ),
                grid.isLifted(id) && styles.lifted,
            ];
        },
        {
            get "aria-label"() {
                return properties.label;
            },
            ref: (created: HTMLElement) => (element = created),
            get children() {
                return (
                    <WidgetItemContext value={item}>
                        {properties.children}

                        {/* Move, set up and resize */}
                        <Show when={isEditing()}>
                            <div
                                {...mergeProperties(
                                    {
                                        tabindex: 0,
                                        "data-slot": "widget-cover",
                                        onClick: ({ shiftKey }: MouseEvent) =>
                                            grid.select(id, shiftKey),
                                        onFocus: ({ currentTarget }: FocusEvent) => {
                                            // select by the keys alone, a press selects as it ends
                                            if (
                                                currentTarget instanceof Element &&
                                                currentTarget.matches(":focus-visible")
                                            ) {
                                                grid.select(id);
                                            }
                                        },
                                    },
                                    draggable.attributes([" ", "Enter"]),
                                )}
                                aria-pressed={isSelected() ? "true" : "false"}
                                aria-label={locale().render(
                                    t.context("action")`Move ${argument("widget")}`,
                                    { widget: properties.label },
                                )}
                                ref={(created: HTMLElement) => (cover = created)}
                                {...style.attrs(
                                    state.focus,
                                    styles.cover,
                                    isSelected() && styles.selected,
                                    isPlain() && styles.coverPlain,
                                )}
                            />
                            <Show when={properties.onResize}>
                                <For each={hasPlace() ? [...edges, ...starts] : edges}>
                                    {({ move, xstyle }) => (
                                        <div
                                            {...move.attributes()}
                                            {...style.attrs(styles.edge, xstyle)}
                                        />
                                    )}
                                </For>
                            </Show>
                            <Show when={isAlone() && properties.onResize}>
                                <button
                                    type="button"
                                    data-slot="widget-handle"
                                    aria-label={locale().render(
                                        t.context("action")`Resize ${argument("widget")}`,
                                        { widget: properties.label },
                                    )}
                                    {...corner.attributes()}
                                    {...style.attrs(
                                        state.focus,
                                        styles.handle,
                                        styles.handleBottom,
                                        styles.handleEnd,
                                        isPlain() && [
                                            styles.handlePlainBottom,
                                            styles.handlePlainEnd,
                                        ],
                                    )}
                                />
                                <For each={hasPlace() ? corners : []}>
                                    {({ move, xstyle, plain }) => (
                                        <div
                                            {...move.attributes()}
                                            {...style.attrs(
                                                styles.handle,
                                                xstyle,
                                                isPlain() && plain,
                                            )}
                                        />
                                    )}
                                </For>
                            </Show>
                        </Show>
                    </WidgetItemContext>
                );
            },
        },
    );

    return (
        <>
            {/* Cells that the widget covers once a person lets go */}
            <Show when={stretch() !== undefined || grid.isLifted(id)}>
                <div aria-hidden="true" {...style.attrs(styles.landing, ...area())} />
            </Show>
            {widget}
        </>
    );
}

/** The sides a resize moves: the end at 1, the start at -1, and neither at 0. */
interface WidgetSides {
    /** The side across. */
    readonly inline: -1 | 0 | 1;
    /** The side downward. */
    readonly block: -1 | 0 | 1;
}

/** A widget's size in pixels during a resize. */
interface WidgetStretch {
    /** The width. */
    readonly width: number;
    /** The height. */
    readonly height: number;
    /** The side in place across. */
    readonly inline: "start" | "end";
    /** The side in place downward. */
    readonly block: "start" | "end";
}

/** Glide an element from a size to the current one. */
function glide(element: HTMLElement, from: WidgetStretch): void {
    // read the time and the size to end at
    const { transitionDuration, transitionTimingFunction } = getComputedStyle(element);
    const { offsetWidth: width, offsetHeight: height } = element;
    const sides = { justifySelf: from.inline, alignSelf: from.block };

    // glide with the opposite edge in place
    element.animate(
        [
            { width: `${String(from.width)}px`, height: `${String(from.height)}px`, ...sides },
            { width: `${String(width)}px`, height: `${String(height)}px`, ...sides },
        ],
        {
            duration: Number.parseFloat(transitionDuration) * SECOND,
            easing: transitionTimingFunction,
        },
    );
}

/** Render what a widget shows or its failure, still while a person arranges the widgets. */
export function WidgetContent(
    properties: Omit<JSX.HTMLAttributes<HTMLDivElement>, "class" | "style"> & ElementProperties,
): JSX.Element {
    const item = useWidgetItem();

    return (
        <AsyncBoundary
            fallback={null}
            failure={(shown) => (
                <div data-slot="widget-failure" {...style.attrs(styles.failure)}>
                    <BoundaryFailure {...shown} />
                </div>
            )}
        >
            {renderElement(
                "div",
                "widget-content",
                properties,
                () => [styles.content, transition.arrival, !item.isPlain() && styles.inset],
                {
                    get inert() {
                        return item.isEditing();
                    },
                },
            )}
        </AsyncBoundary>
    );
}

/** The properties of a gallery's widget. */
export interface WidgetGalleryItemProperties {
    /** The title of the widget. */
    readonly title: string;
    /** What the button under the preview does, for a screen reader. */
    readonly label: string;
    /** Add the widget. */
    readonly onAdd: () => unknown;
    /** The preview. */
    readonly children: JSX.Element;
    /** Handle a person who points at the widget or focuses it, and who leaves. */
    readonly onPoint?: (isPointed: boolean) => unknown;
}

/** Render previews of widgets beside each other. */
export function WidgetGallery(properties: { readonly children: JSX.Element }): JSX.Element {
    return (
        <div data-slot="widget-gallery" {...style.attrs(styles.gallery)}>
            {properties.children}
        </div>
    );
}

/** Render a widget of a gallery: a preview over the button that adds the widget. */
export function WidgetGalleryItem(properties: WidgetGalleryItemProperties): JSX.Element {
    return (
        <div
            data-slot="widget-gallery-item"
            onPointerEnter={({ pointerType }) => {
                if (pointerType !== "touch") {
                    properties.onPoint?.(true);
                }
            }}
            onPointerLeave={() => properties.onPoint?.(false)}
            onFocusIn={() => properties.onPoint?.(true)}
            onFocusOut={() => properties.onPoint?.(false)}
            {...style.attrs(styles.galleryItem)}
        >
            <div {...style.attrs(styles.galleryGround)}>{properties.children}</div>
            <Button
                variant="ghost"
                size="sm"
                xstyle={styles.galleryTitle}
                aria-label={properties.label}
                onClick={() => void properties.onAdd()}
            >
                <Highlight text={properties.title} />
            </Button>
        </div>
    );
}

/** The properties of a widget's preview. */
export interface WidgetPreviewProperties {
    /** The size in cells. */
    readonly size: ScreenSize;
    /** Whether the widget draws on a card, as by default, or on the page. */
    readonly variant?: "card" | "plain";
    /** The key that a drop passes to the grid, absent for a fixed preview. */
    readonly widget?: string;
    /** The size in the grid, by default the preview's. */
    readonly landing?: ScreenSize;
    /** Handle a click. */
    readonly onClick?: () => unknown;
    /** What the widget shows. */
    readonly children: JSX.Element;
}

/** Render a widget as on a screen, scaled down to the room. */
export function WidgetPreview(properties: WidgetPreviewProperties): JSX.Element {
    // measure the cells
    const across = () => lengthOf(properties.size.columns, COLUMN);
    const down = () => lengthOf(properties.size.rows, ROW);
    const item: WidgetItemState = {
        size: () => properties.size,
        isPlain: () => properties.variant === "plain",
        isEditing: () => true,
        isPreview: () => true,
        fit: () => undefined,
        limit: () => undefined,
    };

    return (
        <div
            data-slot="widget-preview"
            aria-hidden="true"
            draggable={properties.widget === undefined ? "false" : "true"}
            onClick={() => void properties.onClick?.()}
            onDragStart={(event) => {
                // bring the widget and its size on the screen
                const transfer = event.dataTransfer;
                const { size, widget } = properties;
                if (transfer !== null && widget !== undefined) {
                    transfer.effectAllowed = "copy";
                    transfer.setData(typeOfSize(properties.landing ?? size), widget);
                }
            }}
            {...style.attrs(
                styles.preview,
                styles.ratio(across(), down()),
                properties.widget !== undefined && styles.source,
            )}
        >
            <div
                inert
                {...style.attrs(
                    styles.widget,
                    properties.variant !== "plain" && [surface.card, styles.card],
                    styles.scaled(across(), down()),
                )}
            >
                <WidgetItemContext value={item}>{properties.children}</WidgetItemContext>
            </div>
        </div>
    );
}

/** Render the head of a widget: the title, and controls at the end. */
export function WidgetHeader(
    properties: Omit<JSX.HTMLAttributes<HTMLElement>, "class" | "style"> & ElementProperties,
): JSX.Element {
    const item = useWidgetItem();

    return renderElement("header", "widget-header", properties, () => [
        styles.header,
        item.isPlain() && styles.headerPlain,
    ]);
}

/** Render a link over the free room of a widget, such as to the inbox, before the content. */
export function WidgetLink(
    properties: Omit<JSX.AnchorHTMLAttributes<HTMLAnchorElement>, "class" | "style"> &
        ElementProperties & {
            /** The title of the page. */
            readonly "aria-label": string;
        },
): JSX.Element {
    // turn off the browser's drag of the link
    const shown = mergeProperties({ draggable: "false" as const }, properties);

    return renderElement("a", "widget-link", shown, [state.focus, styles.link]);
}

/** Render the buttons at the end of a widget's header. */
export function WidgetActions(
    properties: Omit<JSX.HTMLAttributes<HTMLDivElement>, "class" | "style"> & ElementProperties,
): JSX.Element {
    return renderElement("div", "widget-actions", properties, [styles.actions]);
}

/** Render the title of a widget. */
export function WidgetTitle(
    properties: Omit<JSX.HTMLAttributes<HTMLHeadingElement>, "class" | "style"> & ElementProperties,
): JSX.Element {
    return renderElement("h2", "widget-title", properties, [text.sm, styles.title]);
}

/** The properties of a group of rows. */
export interface WidgetGroupProperties<Item> {
    /** What the rows share, such as a day, none by default. */
    readonly title?: string | undefined;
    /** The objects, in order. */
    readonly each: readonly Item[];
    /** Read what tells an object from the others. */
    readonly keyed: (item: Item) => string;
    /** Render an object, each as tall as the first. */
    readonly children: (item: Accessor<Item>) => JSX.Element;
}

/** Render a group of rows below a common title. */
export function WidgetGroup<Item>(properties: WidgetGroupProperties<Item>): JSX.Element {
    return (
        <section aria-label={properties.title} {...style.attrs(styles.group)}>
            <Show when={properties.title}>
                {(title) => <h3 {...style.attrs(text.xs, styles.heading)}>{title()}</h3>}
            </Show>
            <ItemGroup xstyle={styles.list}>
                <For each={properties.each} keyed={properties.keyed}>
                    {properties.children}
                </For>
            </ItemGroup>
        </section>
    );
}

/** The properties of content that sets the height of a widget. */
export interface WidgetFlowProperties {
    /** Whether the content scrolls in a widget of a fixed size. */
    readonly isLimited?: boolean;
    /** What the widget shows. */
    readonly children: JSX.Element;
}

/** Render content that brings a margin of its page, to the edges of the card. */
export function WidgetBleed(properties: { readonly children: JSX.Element }): JSX.Element {
    return <div {...style.attrs(styles.bleed)}>{properties.children}</div>;
}

/** Render content that grows the widget, unless limited. */
export function WidgetFlow(properties: WidgetFlowProperties): JSX.Element {
    // measure the content
    const item = useWidgetItem();
    let room: HTMLElement | undefined;
    const [flow, setFlow] = createSignal<HTMLElement | undefined>(undefined, { ownedWrite: true });
    const isLimited = () => properties.isLimited === true || item.isPreview();
    createResizeObserver(flow, (_, element) => {
        if (room !== undefined) {
            const pixels = endOf(room, element.offsetHeight);
            item.fit({ pixels, isLimited: untrack(isLimited) });
        }
    });

    // fade the edges with more content beyond, also where a preview cuts
    const [scroller, setRoom] = createSignal<HTMLElement | undefined>(undefined, {
        ownedWrite: true,
    });
    createEffect(
        () => (isLimited() ? scroller() : undefined),
        (element) => (element === undefined ? undefined : Scroll.follow(element)),
    );

    return (
        <div
            ref={(created) => {
                room = created;
                setRoom(created);
            }}
            data-slot="widget-flow"
            {...style.attrs(
                styles.flow,
                transition.arrival,
                isLimited() && styles.limited,
                isLimited() && scrollFade.sides,
            )}
        >
            <div ref={setFlow} {...style.attrs(styles.flowContent)}>
                {properties.children}
            </div>
        </div>
    );
}

/** The properties of what a widget shows without any object. */
export interface WidgetEmptyProperties {
    /** The status of the read. */
    readonly status: QueryStatus;
    /** The icon before the words, or the emblem above where the rows have room. */
    readonly icon: IconName;
    /** The color of the emblem, the app's by default. */
    readonly color?: SwatchName;
    /** The words, such as All read. */
    readonly children: JSX.Element;
}

/** Render one large figure and what belongs to it, for a small widget. */
export function WidgetFigure(
    properties: Omit<JSX.HTMLAttributes<HTMLDivElement>, "class" | "style"> & ElementProperties,
): JSX.Element {
    // set the content beside the figure in a wide widget
    const size = useWidgetSize();

    return renderElement("div", "widget-figure", properties, () => [
        styles.figure,
        size().columns >= BESIDE && styles.figureWide,
    ]);
}

/** Render what a figure counts or names, such as a weekday, over its value. */
export function WidgetFigureHeader(
    properties: Omit<JSX.HTMLAttributes<HTMLDivElement>, "class" | "style"> & ElementProperties,
): JSX.Element {
    return renderElement("div", "widget-figure-header", properties, [text.sm, styles.figureHeader]);
}

/** Render the value of a figure, such as the day of the month. */
export function WidgetFigureValue(
    properties: Omit<JSX.HTMLAttributes<HTMLSpanElement>, "class" | "style"> & ElementProperties,
): JSX.Element {
    return renderElement("span", "widget-figure-value", properties, [styles.figureValue]);
}

/** Render what belongs to a figure, such as the next events. */
export function WidgetFigureContent(
    properties: Omit<JSX.HTMLAttributes<HTMLDivElement>, "class" | "style"> & ElementProperties,
): JSX.Element {
    return renderElement("div", "widget-figure-content", properties, [styles.figureContent]);
}

/** Render what a widget shows without any object: an icon and a few words. */
export function WidgetEmpty(properties: WidgetEmptyProperties): JSX.Element {
    // measure what stands in the middle
    const item = useWidgetItem();
    const [empty, setEmpty] = createSignal<HTMLElement | undefined>(undefined, {
        ownedWrite: true,
    });
    createResizeObserver(empty, (_, element) => {
        const { firstElementChild: header } = element;
        const offsetHeight = header instanceof HTMLElement ? header.offsetHeight : 0;
        item.fit({ pixels: endOf(element, offsetHeight), isLimited: true });
    });

    // draw a picture over the words where the rows have room
    const isTall = () => item.size().rows >= PICTURE_ROWS;

    return (
        <Empty
            ref={setEmpty}
            status={properties.status}
            xstyle={[styles.empty, properties.status === "pending" && styles.loading]}
        >
            <EmptyHeader xstyle={isTall() ? undefined : styles.line}>
                <Show when={isTall()} fallback={<Icon icon={properties.icon} />}>
                    <EmptyMedia xstyle={styles.picture}>
                        <Emblem
                            icon={properties.icon}
                            look="bare"
                            color={properties.color}
                            xstyle={styles.emblem}
                        />
                    </EmptyMedia>
                </Show>
                <EmptyTitle xstyle={[text.sm, styles.quiet]}>{properties.children}</EmptyTitle>
            </EmptyHeader>
        </Empty>
    );
}

/** The fewest columns with room beside a figure. */
const BESIDE = 4;

/** Measure some tracks of a side in pixels, with the gaps. */
function lengthOf(count: number, side: number): number {
    return count * (side + GAP) - GAP;
}

/** The area of a widget the grid does not know yet. */
const UNPLACED: ScreenArea = { column: 0, row: 0, columns: 1, rows: 1 };

/** The columns and rows each step moves by. */
const STEPS: Readonly<Record<DragStep, readonly [number, number]>> = {
    "block-start": [0, -1],
    "block-end": [0, 1],
    "inline-start": [-1, 0],
    "inline-end": [1, 0],
};

/** Scale a column of a wide screen to a tablet. */
function scale(column: number): number {
    return Math.round((column * MEDIUM) / COLUMNS);
}

/** Write a place as the cell of a drag. */
function targetOf({ column, row }: ScreenPlace): DragTarget {
    return { kind: "cell", droppable: GRID, key: `${String(column)},${String(row)}` };
}

/** Read the place that a cell of a drag stands for. */
function placeOf(key: string): ScreenPlace {
    const [column = 0, row = 0] = key.split(",").map(Number);

    return { column, row };
}

/** List the widgets row by row. */
function orderOf(areas: WidgetAreas): readonly string[] {
    return [...areas]
        .toSorted(([, one], [, other]) => one.row - other.row || one.column - other.column)
        .map(([id]) => id);
}

/** Report whether the widgets cover the same cells. */
function isSameAreas(one: WidgetAreas, other: WidgetAreas): boolean {
    return (
        one.size === other.size &&
        [...one].every(([id, area]) => {
            const each = other.get(id);

            return (
                each !== undefined &&
                each.column === area.column &&
                each.row === area.row &&
                isSame(each, area)
            );
        })
    );
}

/** Style an element to cover an area for each width of the grid. */
function stylesOf({ narrow, medium, wide }: ReturnType<WidgetGridState["areasOf"]>) {
    return [
        styles.columns(columnsOf(narrow), columnsOf(medium), columnsOf(wide)),
        styles.rows(rowsOf(narrow), rowsOf(medium), rowsOf(wide)),
    ] as const;
}

/** Write the media type of a dragged preview with the size. */
function typeOfSize({ columns, rows }: ScreenSize): string {
    return `${MEDIA_TYPE};columns=${String(columns)};rows=${String(rows)}`;
}

/** Read the size of a dragged preview from the media type, absent for another type. */
function sizeOfType(type: string): ScreenSize | undefined {
    // read the parameters
    const [name, ...parameters] = type.split(";");
    const values = new Map(
        parameters.map((each) => {
            const [key = "", value] = each.split("=");

            return [key, Number(value)];
        }),
    );
    const size = ScreenSize.safeParse({
        columns: values.get("columns"),
        rows: values.get("rows"),
    });

    return name === MEDIA_TYPE && size.success ? size.data : undefined;
}

/** Write the columns of an area as grid lines. */
function columnsOf({ column, columns }: ScreenArea): string {
    return `${String(column + 1)} / span ${String(columns)}`;
}

/** Write the rows of an area as grid lines. */
function rowsOf({ row, rows }: ScreenArea): string {
    return `${String(row + 1)} / span ${String(rows)}`;
}

/** Report whether two sizes cover the same cells. */
function isSame(left: ScreenSize, right: ScreenSize): boolean {
    return left.columns === right.columns && left.rows === right.rows;
}

/** Limit a size to a smallest and a largest one. */
function limit(given: ScreenSize, smallest: ScreenSize, largest: ScreenSize): ScreenSize {
    return {
        columns: Math.min(Math.max(given.columns, smallest.columns), largest.columns),
        rows: Math.min(Math.max(given.rows, smallest.rows), largest.rows),
    };
}

/** Read how many rows a height in pixels needs. */
function rowsIn(height: number): number {
    return Math.ceil((height + GAP) / (ROW + GAP));
}

/** Read the cells of a size in a grid of some columns, enough for the content's height. */
function cellsOf(
    { columns, rows }: ScreenSize,
    { smallest, available, filled }: WidgetRoom,
): ScreenSize {
    // cover the same share of a tablet, and a cell, a half or the whole of a phone
    const share = Math.max(smallest.columns, Math.round((columns * available) / COLUMNS));
    const fraction = FRACTIONS.find((each) => each >= columns) ?? NARROW;
    const covered = available === NARROW ? fraction : Math.min(share, available);

    // grow with content that shows whole
    const needed = filled.isLimited ? 0 : rowsIn(filled.pixels);

    return { columns: covered, rows: Math.max(rows, smallest.rows, needed) };
}

/** Read the cells of a widget: on a phone's whole width no more than the content needs. */
function spanOf(size: ScreenSize, room: WidgetRoom): ScreenSize {
    // shorten only a widget with nothing beside
    const { columns, rows } = cellsOf(size, room);
    const isAlone = room.available === NARROW && columns === NARROW;

    // show the content whole, no lower than the widget allows
    const { pixels } = room.filled;
    const needed = Math.max(room.smallest.rows, rowsIn(pixels));

    return { columns, rows: isAlone && pixels > 0 ? Math.min(rows, needed) : rows };
}

/** Follow the height of a widget's content, which moves the widgets in the next frame. */
function useContentHeight(): readonly [Accessor<WidgetHeight>, WidgetItemState["fit"]] {
    // cancel a frame that a later height replaces
    const { display } = useEnvironment();
    const [height, setHeight] = createSignal(UNMEASURED, {
        ownedWrite: true,
        equals: isSameHeight,
    });
    let cancel: (() => void) | undefined;
    onCleanup(() => cancel?.());
    const fit = (next: WidgetHeight) => {
        cancel?.();
        cancel = requestFrame(() => setHeight(next), display);
    };

    return [height, fit];
}

/** Report whether two heights are the same. */
function isSameHeight(one: WidgetHeight, other: WidgetHeight): boolean {
    return one.pixels === other.pixels && one.isLimited === other.isLimited;
}

/** Read where content of a height ends in the widget, with the room below. */
function endOf(element: HTMLElement, height: number): number {
    // add the padding of the element around
    const parent = element.parentElement;
    const below = parent === null ? "0" : getComputedStyle(parent).paddingBlockEnd;

    return Math.ceil(element.offsetTop + height + Number.parseFloat(below));
}

/** What limits the cells a widget covers. */
interface WidgetRoom {
    /** The smallest size of the widget. */
    readonly smallest: ScreenSize;
    /** The columns of the grid. */
    readonly available: number;
    /** The height the widget's content needs. */
    readonly filled: WidgetHeight;
}
