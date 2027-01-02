import type { Clock } from "@destack/environment";
import { type Localization, t } from "@destack/locale";
import type { IconName } from "@destack/icon";
import type { PanelRegion } from "@destack/package/manifest";
import { present } from "@destack/schema";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { color, motion, radius, shadow, space, stroke, width } from "@destack/theme/tokens.stylex";
import {
    type Accessor,
    back,
    createContext,
    createEffect,
    createMemo,
    createSignal,
    flush,
    type JSX,
    Match,
    omit,
    onCleanup,
    onSettled,
    Show,
    Switch,
    useActions,
    useContext,
    useEnvironment,
    useLocale,
    untrack,
    usePageWindow,
    type WindowSize,
} from "@destack/view";
import { Button, type ButtonProperties } from "../button/index.ts";
import { CollectionBuilder } from "../collection/index.ts";
import { Icon } from "../icon/index.ts";
import { DrawerState } from "../drawer/index.ts";
import { createBack } from "../layer/index.ts";
import { isRenderedAtOnce } from "../near/index.ts";
import { createKeyboardInset, OverlaySheetGrip, touch } from "../position/index.ts";
import { Move, Swipe } from "../interaction/index.ts";
import { type ElementProperties, mergeProperties, renderElement } from "../render/index.ts";
import { ShellLayout } from "@destack/view/frame/layout";
import { bands, column, safeArea, titlebar } from "./bands.stylex.ts";
import { isEscapeTaken } from "@destack/view/primitives/escape";
import { createMediaQuery } from "@destack/view/primitives/media";
import { Timeout } from "@destack/view/primitives/timer";
import { toggleEnd, toggleStart } from "./actions.ts";
import { ViewStateRoot } from "../view-state/index.ts";
import { surface } from "@destack/theme/surface";
import { transition } from "@destack/theme/motion";
import { transitionProperty } from "@destack/theme/motion.stylex";

/** The height of a shell: its host's size container. */
const VIEWPORT_HEIGHT = "100cqh";

/** The shares of a compact shell its bottom sheet rests at: half, or all but a strip to tap. */
const SNAP_POINTS = [0.5, 0.92] as const;

/** The largest share of a narrow shell a side sheet takes, as drawers leave content to tap. */
const SHEET_SHARE = 0.85;

/** How long a pointer rests on a focused shell's start edge before its sheet opens. */
const EDGE_DELAY = 200;

/** The pixels a finger travels before the start sheet follows, past a tap's tremble. */
const SWIPE_DISTANCE = 10;

/** The pixels a key moves a region's edge by, as it moves a line between panes. */
const KEY_STEP = 16;

/** How far past its edge a region's handle takes the pointer, more for a finger. */
const REACH = {
    default: `calc(-1 * ${space[1]})`,
    [media.pointerCoarse]: `calc(-1 * ${space[3]})`,
};

/** The icon of the button that folds and unfolds each region. */
const TOGGLE_ICONS: Readonly<Record<PanelRegion, IconName>> = {
    start: "panel-left",
    end: "panel-right",
};

/** The width around the content, in rem: 4 of the rail, 16 of the sidebar, 24 of the inspector. */
const CHROME_WIDTH = 44;
/** The least width of a column of the content, in rem: a list with its titles in one line. */
const COLUMN_WIDTH = 28;

/** The least width of a region beside the content, which fits a property's name and value. */
const LEAST = "12rem";

/** The width of a region beside the content, between its least and its share of the shell. */
const BESIDE = `max(${LEAST}, min(${bands.region}, ${bands.share}))`;

/**
 * The most width each of two regions takes beside the content.
 *
 * They halve what the 24 rem of the content and the 4 rem of a rail leave, down to the least width.
 */
const SHARED = `clamp(${LEAST}, calc((100cqw - 28rem) / 2), 50cqw)`;

/** The width of a region over the content, which leaves the content's edge in view. */
const SHEET = `min(${bands.region}, calc(${String(SHEET_SHARE * 100)}cqw - ${bands.rail}))`;

/** A shell with a region on each side. */
const BOTH = ":has(> [data-slot=shell-start]):has(> [data-slot=shell-end])";

/** A shell whose panes show their tabs. */
const TABBED = ":has([data-slot=pane-header])";

/** The regions beside a shell's content. */
const REGIONS: readonly PanelRegion[] = ["start", "end"];

/** Content with an open region after it. */
const BEFORE_END = ":has(~ [data-slot=shell-end]:not([inert], [data-sheet]))";

/** The shell around a part, null outside one. */
const ShellContext = createContext<ShellState | null>(null);

/** The styles of a shell: its rail, and its regions around its content. */
const styles = style.create({
    shell: {
        display: "grid",
        gridTemplateAreas: '"rail start content end" "bar bar bar bar"',
        gridTemplateColumns: "auto auto minmax(0, 1fr) auto",
        // leave a home indicator its room, which a bar stands in
        gridTemplateRows: `minmax(0, 1fr) minmax(${safeArea.bottom}, auto)`,
        // start below a notch, or beside it
        paddingBlockStart: safeArea.top,
        paddingInlineStart: safeArea.left,
        paddingInlineEnd: safeArea.right,
        position: "relative",
        containerType: "inline-size",
        blockSize: VIEWPORT_HEIGHT,
        // cut a region off as it slides past the edge
        overflow: "clip",
        // set the width of a rail among its parts
        [bands.rail]: { default: "0px", ":has(> [data-slot=rail])": column.rail },
        // set the width of the start region, which the rail moves with as a sheet
        [bands.region]: width.sidebar,
        // leave the window's buttons their room in the first bar, or above the rail
        [bands.room]: {
            default: `calc(${titlebar.start} + min(${titlebar.start}, ${space[3]}))`,
            ":has(> [data-slot=rail])": "0px",
        },
    },
    // draw panes with tabs as cards
    cards: {
        [bands.gap]: { default: "0px", [TABBED]: space[2] },
        [bands.edge]: stroke.border,
        [bands.corner]: { default: "0px", [TABBED]: radius[4] },
        // add a gap at the window's edge
        [bands.lead]: {
            default: bands.gap,
            ":has(> [data-slot=rail])": "0px",
            ":has(> [data-slot=shell-start]:not([inert]):not([data-sheet]))": "0px",
        },
    },
    // reach the bottom of the screen under a dialog or sheet of the app
    covered: { gridTemplateRows: "minmax(0, 1fr) 0" },
    // remove the gaps of the served shell on phones
    served: {
        [bands.gap]: {
            default: "0px",
            [TABBED]: { default: space[2], [media.maxMd]: "0px" },
        },
        [bands.corner]: {
            default: "0px",
            [TABBED]: { default: radius[4], [media.maxMd]: "0px" },
        },
    },
    servedEdge: {
        [bands.edge]: { default: stroke.border, [media.maxMd]: "0px" },
        backgroundColor: { default: color.sidebar, [media.maxMd]: color.background },
        "--destack-surface-ground": {
            default: color.sidebar,
            [media.maxMd]: color.background,
        },
    },
    // remove the gaps on phones
    compact: {
        [bands.gap]: "0px",
        [bands.lead]: "0px",
        [bands.edge]: "0px",
        [bands.corner]: "0px",
    },
    // leave the content its least width between two regions
    shared: { [bands.share]: { default: "50cqw", [BOTH]: SHARED } },
    // stand as the size container a panel in it measures, its handle on the edge by the content
    region: {
        position: "relative",
        display: "flex",
        flexDirection: "column",
        minInlineSize: 0,
        minBlockSize: 0,
        containerType: "size",
    },
    start: {
        gridArea: "start",
        inlineSize: BESIDE,
    },
    end: {
        gridArea: "end",
        [bands.region]: width.inspector,
        [bands.room]: "0px",
        [bands.rail]: "0px",
        inlineSize: BESIDE,
    },
    // lay a side region over the content as a sheet in a narrow shell, its column taking no room
    sheet: {
        position: "absolute",
        // cover the screen from edge to edge, the content between a notch and a home indicator
        gridRowEnd: -1,
        paddingBlockStart: safeArea.top,
        paddingBlockEnd: safeArea.bottom,
        insetBlockStart: `calc(-1 * ${safeArea.top})`,
        insetBlockEnd: 0,
        zIndex: 2,
        inlineSize: SHEET,
        boxShadow: shadow.overlay,
    },
    // lay the end region over a compact shell's content from its bottom edge
    bottom: {
        gridArea: "1 / 1 / -1 / -1",
        insetBlockStart: "auto",
        insetBlockEnd: 0,
        insetInline: 0,
        paddingBlockStart: 0,
        paddingBlockEnd: safeArea.bottom,
        inlineSize: "auto",
        borderStartStartRadius: radius[5],
        borderStartEndRadius: radius[5],
        overflow: "clip",
    },
    // rest at a share of the shell
    share: (share: string) => ({ blockSize: share }),
    // move between the shares
    snapping: {
        transitionProperty: `${transitionProperty.sheet}, translate, opacity, visibility`,
        transitionDuration: motion.durationMedium,
        transitionTimingFunction: motion.easingEmphasised,
    },
    // follow the finger
    dragging: {
        transitionDuration: "0s",
        userSelect: "none",
    },
    // stand on a phone's keyboard
    raised: (inset: string) => ({
        insetBlockEnd: inset,
        maxBlockSize: `calc(100% - ${inset})`,
    }),
    // take a finger over the whole width above the region's parts
    grip: {
        order: -1,
        cursor: "row-resize",
    },
    // catch a pointer at the start edge of a focused shell, over the content
    edge: {
        position: "absolute",
        zIndex: 1,
        insetBlock: 0,
        insetInlineStart: 0,
        inlineSize: space[2],
    },
    // dim the shell up to its edges under an open sheet, closing the sheet once pressed
    scrim: {
        position: "absolute",
        inset: 0,
        zIndex: 1,
        backgroundColor: color.scrim,
    },
    // leave a finger's sideways moves to the swipe, as WebKit decides at the touch
    swipeable: {
        touchAction: "pan-y pinch-zoom",
    },
    hidden: {
        visibility: "hidden",
    },
    clear: {
        opacity: 0,
        visibility: "hidden",
    },
    // fade the scrim as the finger moves the sheet off
    fade: (opacity: string) => ({ opacity }),
    // take the size the person set
    inline: (length: string) => ({
        [bands.region]: length,
    }),
    // fill the room beside the rail, as the size container its frames measure
    content: {
        gridArea: "content",
        // add gaps beside and below the panes
        paddingBlockEnd: bands.gap,
        paddingInlineStart: bands.lead,
        paddingInlineEnd: bands.gap,
        [bands.room]: {
            default: null,
            ":is(:has(> [data-slot=shell-start]:not([inert], [data-sheet])) > *)": "0px",
        },
        position: "relative",
        display: "flex",
        flexDirection: "column",
        minInlineSize: 0,
        minBlockSize: 0,
        containerType: "size",
        isolation: "isolate",
        // continue the page beside a notch and under a home indicator
        "::before": {
            content: { default: "''", [TABBED]: "none" },
            position: "absolute",
            zIndex: -1,
            insetBlockStart: 0,
            insetBlockEnd: `calc(-1 * ${safeArea.bottom})`,
            insetInlineStart: 0,
            insetInlineEnd: {
                default: `calc(-1 * ${safeArea.right})`,
                [BEFORE_END]: 0,
            },
            backgroundColor: color.background,
        },
    },
    // draw the line between the region and the content under the pointer, in a band it grabs
    handle: {
        position: "absolute",
        zIndex: 1,
        touchAction: "none",
        outlineStyle: "none",
        "::before": {
            content: "''",
            position: "absolute",
            backgroundColor: {
                default: color.border,
                ":is(:focus-visible)": color.ring,
                ":is([data-moving])": color.ring,
                [media.forcedColors]: "CanvasText",
            },
        },
        "::after": { content: "''", position: "absolute" },
    },
});

/** The sheet each region turns into in a narrow shell, on its own edge. */
const sheets = style.create({
    start: {
        insetInlineStart: bands.rail,
    },
    // reach the screen's edge beside a notch
    end: {
        insetInlineEnd: `calc(-1 * ${safeArea.right})`,
        paddingInlineEnd: safeArea.right,
        inlineSize: `calc(${SHEET} + ${safeArea.right})`,
    },
});

/** Where each region beside the content folds to: past its own edge, the room it took free. */
const folds = style.create({
    start: {
        marginInlineStart: `calc(-1 * ${BESIDE})`,
        // cut off what slides under the rail
        clipPath: {
            default: `inset(0 0 0 ${BESIDE})`,
            ":dir(rtl)": `inset(0 ${BESIDE} 0 0)`,
        },
    },
    end: {
        marginInlineEnd: `calc(-1 * ${BESIDE})`,
    },
});

/** Where each region's closed sheet waits: past its own edge. */
const closed = style.create({
    // move the rail and the region beside it as one sheet
    start: {
        translate: {
            default: `calc(-1 * (${SHEET} + ${bands.rail})) 0`,
            ":dir(rtl)": `calc(${SHEET} + ${bands.rail}) 0`,
        },
    },
    end: {
        opacity: 0,
        translate: { default: "100% 0", ":dir(rtl)": "-100% 0" },
    },
    bottom: {
        translate: "0 100%",
    },
});

/** The regions the served shell hides by the screen's width. */
const unread = style.create({
    start: { display: { default: "flex", [media.maxMd]: "none" } },
    end: { display: { default: "flex", [media.maxLg]: "none" } },
});

/** The handle of each region, on the edge it moves. */
const handles = style.create({
    start: {
        insetBlock: 0,
        insetInlineEnd: 0,
        cursor: "col-resize",
        "::before": {
            insetBlock: 0,
            insetInlineEnd: 0,
            width: stroke.border,
            opacity: { default: 0, ":is(:hover, :focus-visible, [data-moving])": 1 },
        },
        "::after": { insetBlock: 0, insetInline: REACH },
    },
    end: {
        insetBlock: 0,
        insetInlineStart: 0,
        cursor: "col-resize",
        "::before": {
            insetBlock: 0,
            insetInlineStart: 0,
            width: stroke.border,
            opacity: { default: 0, ":is(:hover, :focus-visible, [data-moving])": 1 },
        },
        "::after": { insetBlock: 0, insetInline: REACH },
    },
});

/** The properties of a shell's element, the native element's attributes included. */
export type ShellElementProperties<Element extends HTMLElement> = Omit<
    JSX.HTMLAttributes<Element>,
    "class"
> &
    ElementProperties;

/** The properties of a shell: its element's, and how the person arranged its regions. */
export type ShellProperties = ShellElementProperties<HTMLDivElement> & {
    /** How the person arranged the regions. */
    readonly layout: ShellLayout;
    /** Handle the person arranging the regions: a finished resize, or a fold. */
    readonly onLayoutChange: (layout: ShellLayout) => void;
    /** What the content shows, such as its address: an open start sheet closes as it changes. */
    readonly place?: string | undefined;
    /** The pages side by side in the content, one when absent. */
    readonly columns?: number | undefined;
};

/** A shell's arrangement as its parts read and change it. */
export class ShellState {
    /** How the person arranged the regions. */
    readonly layout: Accessor<ShellLayout>;
    /** The regions it has. */
    readonly regions = new CollectionBuilder<PanelRegion>();
    /** The size class of the window around the shell. */
    readonly size: Accessor<WindowSize>;
    /** The region open over the content, null with none. */
    readonly sheet: Accessor<PanelRegion | null>;
    /** Whether the columns of the content leave no room for the end region. */
    readonly #isCrowded: Accessor<boolean>;
    /** Whether the shell shows served markup, without a measured size. */
    readonly isServed: Accessor<boolean>;
    /** Whether a dialog or sheet of the content covers it. */
    readonly isCovered: Accessor<boolean>;
    /** Change the number of dialogs and sheets covering the content. */
    readonly #setCovers: (change: (covers: number) => number) => void;
    /** Open a region over the content, or close it with null. */
    readonly #setSheet: (region: PanelRegion | null) => void;
    /** Handle the person arranging the regions. */
    readonly #change: (layout: ShellLayout) => void;
    /** The finger's move of the start sheet, which closes past a share of the shell. */
    readonly swipe: Swipe;

    /** Read a shell's arrangement from its properties and its window's size class. */
    constructor(
        properties: ShellProperties,
        size: Accessor<WindowSize>,
        locale: Accessor<Localization>,
        clock: Clock,
    ) {
        // count the places the person went to, past the first one that loads
        const place = createMemo<{ readonly path: string | undefined; readonly moves: number }>(
            (last) => {
                // stay with the last count at the same place
                const path = properties.place;
                if (last !== undefined && last.path === path) {
                    return last;
                }

                // count a move from a place alone
                const isMove = last?.path !== undefined;

                return { path, moves: (last?.moves ?? 0) + (isMove ? 1 : 0) };
            },
        );
        const moves = createMemo(() => place().moves);

        // start with every sheet closed
        // NOTE #Incomplete: move the focus into an opened sheet and back once it closes, as drawers do
        const [sheet, setSheet] = createSignal<PanelRegion | null>(
            (previous) => {
                moves();

                return previous === undefined || previous === "start" ? null : previous;
            },
            { ownedWrite: true },
        );
        const [covers, setCovers] = createSignal(0, { ownedWrite: true });
        const [isServed, setServed] = createSignal(isRenderedAtOnce(), { ownedWrite: true });
        onSettled(() => {
            setServed(false);
        });
        this.isServed = isServed;
        this.isCovered = () => covers() > 0;
        this.#setCovers = (change) => void setCovers(change);
        this.layout = () => properties.layout;
        this.size = size;
        const columns = createMemo(() => properties.columns ?? 1);
        const isFitting = createMemo(() =>
            createMediaQuery(`(width >= ${String(CHROME_WIDTH + columns() * COLUMN_WIDTH)}rem)`),
        );
        this.#isCrowded = () => columns() > 1 && !isFitting()();
        this.sheet = sheet;
        this.#setSheet = setSheet;
        this.#change = (layout) => properties.onLayoutChange(layout);

        // follow a finger toward the start edge, from the sheet and from the scrim
        this.swipe = new Swipe(
            {
                sides: () => [locale().direction === "rtl" ? "right" : "left"],
                distance: SWIPE_DISTANCE,
                canStart: (event) => event.pointerType === "touch" && this.sheet() === "start",
                onSwipeEnd: ({ side }) => {
                    if (side !== undefined) {
                        this.close();
                    }
                },
            },
            clock,
        );
    }

    /** Read the styles that move the start sheet, which the rail and the region share. */
    sheetStyle(): style.Styles {
        return [
            styles.swipeable,
            transition.slide,
            this.isFolded("start") && [styles.hidden, closed.start],
            this.swipe.style(),
        ];
    }

    /** Read where a region sits: beside the content, or over it as a sheet. */
    arrangement(region: PanelRegion): "beside" | "over" {
        // lay both over a focused or compact shell's content, and the end over a crowded one's
        const isOver =
            this.layout().mode === "focus" ||
            this.size() === "compact" ||
            (region === "end" && (this.size() === "medium" || this.#isCrowded()));

        return isOver ? "over" : "beside";
    }

    /** Read the edge a region's sheet comes from: its side, or a compact shell's bottom. */
    edge(region: PanelRegion): PanelRegion | "bottom" {
        return region === "end" && this.size() === "compact" ? "bottom" : region;
    }

    /** Report whether an open sheet dims the content, as all but a focused shell's do. */
    isModal(): boolean {
        return this.sheet() !== null && this.layout().mode === "all";
    }

    /** Report whether the shell has a region, the start's sheet with the rail alone. */
    has(region: PanelRegion): boolean {
        const isRail = region === "start" && this.arrangement(region) === "over";

        return isRail || this.regions.items().includes(region);
    }

    /** Report whether a region is folded: a closed sheet, or folded in the layout. */
    isFolded(region: PanelRegion): boolean {
        return this.arrangement(region) === "over"
            ? this.sheet() !== region
            : ShellLayout.isFolded(this.layout(), region);
    }

    /** Cover the content until the returned function uncovers it. */
    cover(): () => void {
        this.#setCovers((covers) => covers + 1);

        return () => this.#setCovers((covers) => covers - 1);
    }

    /** Close the sheet open over the content. */
    close(): void {
        this.#setSheet(null);
    }

    /** Set a region's size in pixels. */
    resize(region: PanelRegion, length: number): void {
        this.#change(ShellLayout.resize(this.layout(), region, length));
    }

    /** Fold a region away unless it is folded: close its sheet over the content, else fold it. */
    fold(region: PanelRegion): void {
        if (!this.isFolded(region)) {
            this.toggle(region);
        }
    }

    /** Fold a region away, or unfold it. */
    toggle(region: PanelRegion): void {
        // open or close the sheet, else fold the region as arranged
        if (this.arrangement(region) === "over") {
            this.#setSheet(this.sheet() === region ? null : region);
        } else {
            this.#change(ShellLayout.toggle(this.layout(), region));
        }
    }
}

/** Read the shell around a part that stands without one too, null outside one. */
export function useShellMaybe(): ShellState | null {
    return useContext(ShellContext);
}

/** Read the shell around a part, refusing a part outside one. */
export function useShell(): ShellState {
    const shell = useShellMaybe();
    if (shell === null) {
        throw new TypeError("a shell's parts need a shell around them");
    }

    return shell;
}

/** Render an app's frame: a rail, and its regions around its content. */
export function Shell(properties: ShellProperties): JSX.Element {
    // fold the side regions by their actions
    const [element, setElement] = createSignal<HTMLElement>();
    const pageWindow = usePageWindow();
    const locale = useLocale();
    const shell = new ShellState(properties, pageWindow.size, locale, useEnvironment().clock);
    const rest = new Timeout();

    // report an open inspector
    pageWindow.followInspector(
        () => shell.has("end") && shell.arrangement("end") === "beside" && !shell.isFolded("end"),
    );

    // close the sheet of a wide region
    createEffect(
        () =>
            REGIONS.some(
                (region) => shell.sheet() === region && shell.arrangement(region) === "beside",
            ),
        (isClosing) => {
            if (isClosing) {
                shell.close();
            }
        },
    );

    // fold the regions by their actions
    const actions = useActions();
    onCleanup(
        actions.handle(toggleStart, {
            isEnabled: () => shell.has("start"),
            run: () => shell.toggle("start"),
        }),
    );
    onCleanup(
        actions.handle(toggleEnd, {
            isEnabled: () => shell.has("end"),
            run: () => shell.toggle("end"),
        }),
    );

    // close an open sheet on the way back
    createBack(
        () => shell.isModal(),
        () => shell.close(),
    );

    // go back by the action while a sheet, a framed app or an overlay takes the way back
    const { navigation } = useEnvironment();
    onCleanup(
        actions.handle(back, {
            isEnabled: () => shell.isModal() || shell.isCovered() || navigation.hasBackHandler,
            run: async () => navigation.goBack(),
        }),
    );

    // close an open sheet on an escape nothing in it handled, wherever the focus is
    const closeOnEscape = (event: KeyboardEvent) => {
        if (event.key === "Escape" && !event.defaultPrevented && !isEscapeTaken()) {
            shell.close();
        }
    };
    createEffect(
        () => shell.sheet() !== null,
        (isOpen) => {
            if (!isOpen) {
                return undefined;
            }
            document.addEventListener("keydown", closeOnEscape);

            return () => document.removeEventListener("keydown", closeOnEscape);
        },
    );

    // close an open sheet on a press of the place that already shows
    const closeOnPlace = (event: MouseEvent) => {
        const target = event.target instanceof Element ? event.target : null;
        if (shell.sheet() !== null && target?.closest("[aria-current=page]") != null) {
            shell.close();
        }
    };

    // make all but an open sheet, or a covered app's content, inert
    const frontRegion = () =>
        shell.isModal() ? shell.sheet() : shell.isCovered() ? "content" : null;
    createEffect(
        () => [frontRegion(), element()] as const,
        ([region, root]) => {
            if (region === null || root === undefined) {
                return undefined;
            }
            const rail = region === "start" ? ["rail"] : [];
            const front = new Set([`shell-${region}`, "shell-scrim", ...rail]);
            const behind = [...root.children].filter(
                (child) =>
                    !front.has(child.getAttribute("data-slot") ?? "") &&
                    !child.hasAttribute("inert"),
            );
            for (const each of behind) {
                each.toggleAttribute("inert", true);
            }

            return () => {
                for (const each of behind) {
                    each.removeAttribute("inert");
                }
            };
        },
    );

    // read the start's size, which its rail moves by as well
    const startSize = () => shell.layout().sizes.start;

    // fade the scrim with the part of the sheet that the finger moved off
    const fading = () => {
        const offset = shell.swipe.offset();
        const extent = (element()?.clientWidth ?? 0) * SHEET_SHARE;

        return offset === undefined || extent === 0
            ? null
            : [styles.dragging, styles.fade(String(Math.min(1, 1 - offset / extent)))];
    };

    return (
        <ViewStateRoot>
            <ShellContext value={shell}>
                {renderElement(
                    "div",
                    "shell",
                    mergeProperties(
                        omit(properties, "layout", "onLayoutChange", "place", "children"),
                        mergeProperties(shell.swipe.attributes(), { onClick: closeOnPlace }),
                    ),
                    () => [
                        shell.size() === "compact"
                            ? [
                                  surface.page,
                                  styles.shell,
                                  styles.compact,
                                  shell.isCovered() && styles.covered,
                              ]
                            : [
                                  surface.sidebar,
                                  styles.shell,
                                  styles.cards,
                                  shell.isServed() && [styles.served, styles.servedEdge],
                              ],
                        startSize() !== undefined && styles.inline(`${String(startSize())}px`),
                        REGIONS.every(
                            (region) =>
                                shell.has(region) &&
                                shell.arrangement(region) === "beside" &&
                                !shell.isFolded(region),
                        ) && styles.shared,
                    ],
                    {
                        ref: setElement,
                        get children() {
                            return (
                                <>
                                    {properties.children}

                                    {/* Start edge of a focused shell, opening its start once a pointer rests there */}
                                    <Show
                                        when={
                                            properties.layout.mode === "focus" &&
                                            shell.sheet() === null
                                        }
                                    >
                                        <div
                                            data-slot="shell-edge"
                                            aria-hidden="true"
                                            onPointerEnter={() =>
                                                rest.set(() => shell.toggle("start"), EDGE_DELAY)
                                            }
                                            onPointerLeave={() => rest.clear()}
                                            {...style.attrs(styles.edge)}
                                        />
                                    </Show>

                                    {/* Scrim under an open sheet */}
                                    <div
                                        data-slot="shell-scrim"
                                        aria-hidden="true"
                                        onClick={() => shell.close()}
                                        {...style.attrs(
                                            styles.scrim,
                                            styles.swipeable,
                                            transition.slide,
                                            !shell.isModal() && styles.clear,
                                            fading(),
                                        )}
                                    />
                                </>
                            );
                        },
                    },
                )}
            </ShellContext>
        </ViewStateRoot>
    );
}

/** Render a shell's start region, between its rail and its content. */
export function ShellStart(properties: ShellElementProperties<HTMLElement>): JSX.Element {
    return <ShellRegion {...properties} region="start" />;
}

/** Render a shell's end region, after its content. */
export function ShellEnd(properties: ShellElementProperties<HTMLElement>): JSX.Element {
    return <ShellRegion {...properties} region="end" />;
}

/** Render a shell's content, between its regions. */
export function ShellContent(properties: ShellElementProperties<HTMLElement>): JSX.Element {
    return renderElement("main", "shell-content", properties, styles.content);
}

/** Render the button that folds a region the shell has. */
export function ShellToggle(
    properties: Omit<
        ButtonProperties,
        "children" | "onClick" | "aria-pressed" | "isIconOnly" | "variant" | "size"
    > & {
        /** The region the button folds and unfolds. */
        readonly region: PanelRegion;
    },
): JSX.Element {
    const shell = useShell();

    // leave a phone's screen to what covers the app
    const isShown = () =>
        shell.has(properties.region) && !(shell.size() === "compact" && shell.isCovered());

    return (
        <Show when={isShown()}>
            <Button
                {...omit(properties, "region")}
                isIconOnly
                variant="ghost"
                size="sm"
                aria-pressed={shell.isFolded(properties.region) ? "false" : "true"}
                onClick={() => shell.toggle(properties.region)}
            >
                <Icon icon={TOGGLE_ICONS[properties.region]} />
            </Button>
        </Show>
    );
}

/** Render a region of a shell at the size the person set, with a handle that resizes it. */
function ShellRegion(
    properties: ShellElementProperties<HTMLElement> & {
        /** The region. */
        readonly region: PanelRegion;
    },
): JSX.Element {
    // close a focused shell's sheet a moment after the pointer leaves it
    const leave = new Timeout();

    // add the region to the shell
    const shell = useShell();
    shell.regions.add(untrack(() => properties.region));

    // follow the handle from the size in the layout, until the layout has another
    const size = createMemo(() => shell.layout().sizes[properties.region]);
    const [length, setLength] = createSignal(() => size(), { ownedWrite: true });
    let element: HTMLElement | undefined;

    // drag a bottom sheet between its shares, and past the smallest to close it
    const isBottom = () => shell.edge(properties.region) === "bottom";
    const drawer = new DrawerState({
        snapPoints: SNAP_POINTS,
        defaultActiveSnapPoint: SNAP_POINTS[0],
    });
    const height = () => present(element?.parentElement, "the region's shell").clientHeight;
    const swipe = new Swipe(
        {
            sides: () => ["bottom"],
            onSwipeEnd: (event) => drawer.settle(event, height(), () => shell.close()),
        },
        useEnvironment().clock,
    );
    const keyboard = createKeyboardInset();
    const bottom = () => {
        const offset = swipe.offset();
        const share = Number(drawer.activeSnapPoint());

        return [
            styles.bottom,
            styles.snapping,
            offset === undefined
                ? styles.share(`${String(share * 100)}%`)
                : [styles.dragging, styles.share(`${String(drawer.dragged(offset, height()))}px`)],
            keyboard() > 0 && styles.raised(`${String(keyboard())}px`),
        ];
    };

    return renderElement(
        "aside",
        `shell-${properties.region}`,
        omit(properties, "region", "children"),
        () => {
            const set = length();
            const sized = set === undefined ? undefined : styles.inline(`${String(set)}px`);

            return [
                styles.region,
                surface.sidebar,
                styles[properties.region],
                shell.isServed() && unread[properties.region],
                transition.fold,
                sized,
                shell.arrangement(properties.region) === "over" && [
                    touch,
                    styles.sheet,
                    sheets[properties.region],
                    isBottom() && bottom(),
                ],
                shell.isFolded(properties.region) && [
                    transition.folded,
                    shell.arrangement(properties.region) === "over"
                        ? closed[shell.edge(properties.region)]
                        : folds[properties.region],
                ],
                properties.region === "start" &&
                    shell.arrangement("start") === "over" &&
                    shell.sheetStyle(),
            ];
        },
        {
            get inert() {
                return shell.isFolded(properties.region);
            },
            get "data-sheet"() {
                return shell.arrangement(properties.region) === "over" ? "" : undefined;
            },
            onPointerEnter: () => leave.clear(),
            onPointerLeave: () => {
                // close a focused shell's sheet once the pointer leaves it
                if (shell.layout().mode === "focus") {
                    leave.set(() => shell.close(), EDGE_DELAY);
                }
            },
            ref: (created: HTMLElement) => {
                element = created;
            },
            get children() {
                return (
                    <>
                        {properties.children}
                        <Switch>
                            {/* Bar atop a bottom sheet */}
                            <Match when={isBottom()}>
                                <ShellGrip drawer={drawer} swipe={swipe} />
                            </Match>

                            {/* Edge, which a phone's sheet leaves to the swipe */}
                            <Match when={shell.size() !== "compact"}>
                                <ShellHandle
                                    region={properties.region}
                                    element={() => element}
                                    onMove={setLength}
                                />
                            </Match>
                        </Switch>
                    </>
                );
            },
        },
    );
}

/** Render the bar atop a bottom sheet, which a drag, a tap or the arrow keys resize it by. */
function ShellGrip(properties: {
    /** The shares the sheet rests at. */
    readonly drawer: DrawerState;
    /** The drag of the sheet. */
    readonly swipe: Swipe;
}): JSX.Element {
    // read the shares
    const locale = useLocale();
    const [small, large] = SNAP_POINTS;

    // rest at the larger share on an arrow up, and the smaller on an arrow down
    const step = (event: KeyboardEvent) => {
        const share = { ArrowUp: large, ArrowDown: small }[event.key];
        if (share !== undefined) {
            event.preventDefault();
            properties.drawer.snap(share);
        }
    };

    return (
        <OverlaySheetGrip
            {...mergeProperties(properties.swipe.attributes(), {
                "data-slot": "shell-grip",
                xstyle: styles.grip,
                role: "separator" as const,
                tabindex: 0,
                "aria-orientation": "horizontal" as const,
                get "aria-label"() {
                    return locale().render(t.context("action")`Resize`);
                },
                get "aria-valuenow"() {
                    return Math.round(Number(properties.drawer.activeSnapPoint()) * 100);
                },
                onKeyDown: step,
                onClick: () =>
                    properties.drawer.snap(
                        properties.drawer.activeSnapPoint() === small ? large : small,
                    ),
            })}
        />
    );
}

/** Render the line on a region's edge by the content, which moves the edge and saves the size. */
function ShellHandle(properties: {
    /** The region it resizes. */
    readonly region: PanelRegion;
    /** The region's element, which it measures. */
    readonly element: () => HTMLElement | undefined;
    /** Show the region at a size. */
    readonly onMove: (size: number) => void;
}): JSX.Element {
    // read the region's size and the way its edge moves, mirrored for right to left
    const shell = useShell();
    const locale = useLocale();
    const measure = (): number => {
        const bounds = present(
            properties.element(),
            "the region's element",
        ).getBoundingClientRect();

        return Math.round(bounds.width);
    };
    const sign = (): number => {
        const mirror = locale().direction === "rtl" ? -1 : 1;

        return properties.region === "start" ? mirror : -mirror;
    };
    let start = 0;

    // follow the pointer or the keys from the size at the press, then save the size the region took
    const move = new Move(
        {
            distance: 0,
            onMoveStart: () => {
                start = measure();
            },
            onMove: (event) => {
                // step by the keys from the last step, or follow the pointer from the press
                const isKeyboard = event.pointerType === "keyboard";
                const offset = sign() * (isKeyboard ? event.deltaX * KEY_STEP : event.offsetX);
                start = isKeyboard ? start + offset : start;
                properties.onMove(Math.max(0, isKeyboard ? start : start + offset));
            },
            onMoveEnd: () => {
                // draw the last step
                flush();

                // show and save the size the region took within its limits
                const size = measure();
                properties.onMove(size);
                shell.resize(properties.region, size);
            },
        },
        useEnvironment().clock,
    );

    return renderElement(
        "div",
        "shell-handle",
        {},
        [styles.handle, handles[properties.region]],
        mergeProperties(move.attributes(), {
            role: "separator" as const,
            tabindex: 0,
            "aria-orientation": "vertical" as const,
            get "aria-label"() {
                return locale().render(t.context("action")`Resize`);
            },
            get "data-moving"() {
                return move.isMoving() ? "" : undefined;
            },
        }),
    );
}
