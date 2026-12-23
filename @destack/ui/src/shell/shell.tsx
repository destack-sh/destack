import { t } from "@destack/locale";
import type { IconName } from "@destack/icon/name";
import type { PanelRegion } from "@destack/package/manifest";
import { present } from "@destack/schema";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { color, shadow, space, stroke, width } from "@destack/theme/tokens.stylex";
import {
    type Accessor,
    createContext,
    createEffect,
    createSignal,
    type JSX,
    omit,
    onCleanup,
    Show,
    useActions,
    useContext,
    useEnvironment,
    useLocale,
    untrack,
} from "@destack/view";
import { Button, type ButtonProperties } from "../button/index.ts";
import { Icon } from "../icon/index.ts";
import { Move } from "../interaction/index.ts";
import { type ElementProperties, mergeProperties, renderElement } from "../render/index.ts";
import { ShellLayout } from "@destack/view/frame/layout";
import { createElementSize } from "@destack/view/primitives/resize-observer";
import { bands, bar, column, titlebar } from "./bands.stylex.ts";
import { Timeout } from "@destack/view/primitives/timer";
import { toggleEnd, toggleStart } from "./actions.ts";
import { ViewStateRoot } from "../view-state/index.ts";
import { surface } from "@destack/theme/surface";
import { transition } from "@destack/theme/motion";
import { surfaces } from "@destack/theme/surface.stylex";

/** The height of a shell: its host's size container. */
const VIEWPORT_HEIGHT = "100cqh";

/** The largest share of a narrow shell a side sheet takes, as drawers leave content to tap. */
const SHEET_SHARE = 0.85;

/** The rems under which a shell lays its sides over its content: the theme's medium breakpoint. */
const NARROW_REMS = 48;

/** How long a pointer rests on a focused shell's start edge before its sheet opens. */
const EDGE_DELAY = 200;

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

/** The width of a region beside the content, at most its share of the shell. */
const BESIDE = `min(${bands.region}, ${bands.share})`;

/**
 * The most width each of two regions takes beside the content.
 *
 * They halve what the 24 rem of the content and the 4 rem of a rail leave, at least 12 rem each.
 */
const SHARED = "clamp(12rem, calc((100cqw - 28rem) / 2), 50cqw)";

/** A shell with a region on each side. */
const BOTH = ":has(> [data-slot=shell-start]):has(> [data-slot=shell-end])";

/** The regions beside a shell's content. */
const REGIONS: readonly PanelRegion[] = ["start", "end"];

/** The shell around a part, null outside one. */
const ShellContext = createContext<ShellState | null>(null);

/** The styles of a shell: its rail, and its regions around its content. */
const styles = style.create({
    shell: {
        display: "grid",
        gridTemplateAreas: '"rail start content end"',
        gridTemplateColumns: "auto auto minmax(0, 1fr) auto",
        gridTemplateRows: "minmax(0, 1fr)",
        position: "relative",
        containerType: "inline-size",
        blockSize: VIEWPORT_HEIGHT,
        // cut a region off as it slides past the edge
        overflow: "clip",
        // set the tab row's height while it shows
        [bands.tabs]: { default: "0px", ":has([data-slot=pane-header])": bar.height },
        // set the width of a rail among its parts
        [bands.rail]: { default: "0px", ":has(> [data-slot=rail])": column.rail },
        // leave the window's buttons their room in the first bar, or above the rail
        [bands.room]: { default: titlebar.start, ":has(> [data-slot=rail])": "0px" },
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
    // stand apart from the content by a line
    start: {
        borderInlineEndWidth: stroke.border,
        borderInlineEndStyle: "solid",
        borderInlineEndColor: color.border,
        gridArea: "start",
        [bands.region]: width.sidebar,
        inlineSize: BESIDE,
    },
    // stand apart from the content by a line
    end: {
        borderInlineStartWidth: stroke.border,
        borderInlineStartStyle: "solid",
        borderInlineStartColor: color.border,
        gridArea: "end",
        [bands.region]: width.inspector,
        [bands.room]: "0px",
        [bands.rail]: "0px",
        inlineSize: BESIDE,
    },
    // draw a ground under the element below the tab row
    card: {
        isolation: "isolate",
        // set the page as the ground of the content
        "--destack-surface-ground": color.background,
        "::before": {
            content: "''",
            position: "absolute",
            zIndex: -1,
            insetBlockStart: bands.tabs,
            insetBlockEnd: 0,
            insetInline: 0,
            backgroundColor: surfaces.ground,
            // edge it atop, under the tabs
            boxShadow: `0 calc(-1 * ${stroke.border}) ${color.border}`,
        },
    },
    // lay a side region over the content as a sheet in a narrow shell, its column taking no room
    sheet: {
        position: "absolute",
        insetBlock: 0,
        zIndex: 2,
        inlineSize: `min(${bands.region}, calc(${String(SHEET_SHARE * 100)}cqw - ${bands.rail}))`,
        boxShadow: shadow.overlay,
        "::before": { display: "none" },
    },
    // catch a pointer at the start edge of a focused shell, over the content
    edge: {
        position: "absolute",
        zIndex: 1,
        insetBlock: 0,
        insetInlineStart: 0,
        inlineSize: space[2],
    },
    // dim the content under an open sheet, closing the sheet once pressed
    scrim: {
        gridArea: "1 / 1 / -1 / -1",
        zIndex: 1,
        backgroundColor: color.scrim,
    },
    clear: {
        opacity: 0,
        visibility: "hidden",
    },
    // take the size the person set
    inline: (length: string) => ({
        [bands.region]: length,
    }),
    // fill the room beside the rail, as the size container its frames measure
    content: {
        gridArea: "content",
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
    end: {
        insetInlineEnd: 0,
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
    start: {
        opacity: 0,
        translate: { default: "-100% 0", ":dir(rtl)": "100% 0" },
    },
    end: {
        opacity: 0,
        translate: { default: "100% 0", ":dir(rtl)": "-100% 0" },
    },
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
};

/** A shell's arrangement as its parts read and change it. */
export class ShellState {
    /** How the person arranged the regions. */
    readonly layout: Accessor<ShellLayout>;
    /** Where the regions sit: beside the content, or over it as sheets while narrow or focused. */
    readonly arrangement: Accessor<"beside" | "over">;
    /** The region open over the content, null with none. */
    readonly sheet: Accessor<PanelRegion | null>;
    /** Open a region over the content, or close it with null. */
    readonly #setSheet: (region: PanelRegion | null) => void;
    /** Handle the person arranging the regions. */
    readonly #change: (layout: ShellLayout) => void;

    /** Read a shell's arrangement from its properties and its width. */
    constructor(properties: ShellProperties, isNarrow: Accessor<boolean>) {
        // set the regions over the content while narrow or focused, every sheet closed at first
        // NOTE #Incomplete: move the focus into an opened sheet and back once it closes, as drawers do
        const [sheet, setSheet] = createSignal<PanelRegion | null>(null, { ownedWrite: true });
        this.layout = () => properties.layout;
        this.arrangement = () =>
            isNarrow() || properties.layout.mode === "focus" ? "over" : "beside";
        this.sheet = sheet;
        this.#setSheet = setSheet;
        this.#change = (layout) => properties.onLayoutChange(layout);
    }

    /** Report whether a region is folded away: a closed sheet over the content, else as set. */
    isFolded(region: PanelRegion): boolean {
        return this.arrangement() === "over"
            ? this.sheet() !== region
            : ShellLayout.isFolded(this.layout(), region);
    }

    /** Close the sheet open over the content. */
    close(): void {
        this.#setSheet(null);
    }

    /** Set a region's size in pixels. */
    resize(region: PanelRegion, length: number): void {
        this.#change(ShellLayout.resize(this.layout(), region, length));
    }

    /** Fold a region away, or unfold a folded one, one sheet at a time over the content. */
    toggle(region: PanelRegion): void {
        // open or close the sheet, else fold the region as arranged
        if (this.arrangement() === "over") {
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
    // measure whether it is narrow in rems of the page's root size
    const [element, setElement] = createSignal<HTMLElement>();
    const box = createElementSize(element);
    const isNarrow = () => {
        // measure nothing before the element has a width, as on the server or before layout
        const { width: measured } = box;
        if (measured === null || measured === 0) {
            return false;
        }
        const root = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);

        return measured < NARROW_REMS * root;
    };

    // fold the side regions by their actions
    const shell = new ShellState(properties, isNarrow);
    const edge = new Timeout();

    // close the sheet once the regions go back beside the content
    createEffect(
        () => shell.arrangement(),
        (arrangement) => {
            if (arrangement === "beside") {
                shell.close();
            }
        },
    );

    // close the start's sheet once the content shows something else
    createEffect(
        () => properties.place,
        () => {
            if (untrack(shell.sheet) === "start") {
                shell.close();
            }
        },
        { defer: true },
    );
    const actions = useActions();
    onCleanup(actions.handle(toggleStart, { run: () => shell.toggle("start") }));
    onCleanup(actions.handle(toggleEnd, { run: () => shell.toggle("end") }));

    // close an open sheet on an escape nothing in it handled, wherever the focus is
    const closeOnEscape = (event: KeyboardEvent) => {
        if (event.key === "Escape" && !event.defaultPrevented) {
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

    // make all but a narrow shell's open sheet inert
    const isModal = () => shell.sheet() !== null && properties.layout.mode === "all";
    createEffect(
        () => [isModal() ? shell.sheet() : null, element()] as const,
        ([sheet, root]) => {
            if (sheet === null || root === undefined) {
                return undefined;
            }
            const rail = sheet === "start" ? ["rail"] : [];
            const front = new Set([`shell-${sheet}`, "shell-scrim", ...rail]);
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

    return (
        <ViewStateRoot>
            <ShellContext value={shell}>
                {renderElement(
                    "div",
                    "shell",
                    omit(properties, "layout", "onLayoutChange", "place", "children"),
                    () => [
                        surface.sidebar,
                        styles.shell,
                        REGIONS.every((region) => !shell.isFolded(region)) && styles.shared,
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
                                                edge.set(() => shell.toggle("start"), EDGE_DELAY)
                                            }
                                            onPointerLeave={() => edge.clear()}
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
                                            transition.fold,
                                            !isModal() && [styles.clear, transition.folded],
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
    return renderElement("main", "shell-content", properties, [styles.card, styles.content]);
}

/** Render the button that folds a region away and unfolds it, pressed while shown. */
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

    return (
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

    // read the size the person set, or the one the handle moves it to
    const shell = useShell();
    const [moved, setMoved] = createSignal<number | undefined>(undefined, { ownedWrite: true });
    const length = () => moved() ?? shell.layout().sizes[properties.region];
    let element: HTMLElement | undefined;

    return renderElement(
        "aside",
        `shell-${properties.region}`,
        omit(properties, "region", "children"),
        () => {
            const set = length();
            const sized = set === undefined ? undefined : styles.inline(`${String(set)}px`);

            return [
                styles.region,
                properties.region === "start" && surface.sidebar,
                properties.region === "end" && styles.card,
                styles[properties.region],
                transition.fold,
                sized,
                shell.arrangement() === "over" && [
                    [surface.page, styles.sheet],
                    sheets[properties.region],
                ],
                shell.isFolded(properties.region) && [
                    transition.folded,
                    (shell.arrangement() === "over" ? closed : folds)[properties.region],
                ],
            ];
        },
        {
            get inert() {
                return shell.isFolded(properties.region);
            },
            get "data-sheet"() {
                return shell.arrangement() === "over" ? "" : undefined;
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
                        <ShellHandle
                            region={properties.region}
                            element={() => element}
                            onMove={setMoved}
                        />
                    </>
                );
            },
        },
    );
}

/** Render the line on a region's edge by the content, which moves the edge and saves the size. */
function ShellHandle(properties: {
    /** The region it resizes. */
    readonly region: PanelRegion;
    /** The region's element, which it measures. */
    readonly element: () => HTMLElement | undefined;
    /** Show the region at a size while it moves, none once it ends. */
    readonly onMove: (size: number | undefined) => void;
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
                // save the size the region took within its limits
                shell.resize(properties.region, measure());
                properties.onMove(undefined);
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
