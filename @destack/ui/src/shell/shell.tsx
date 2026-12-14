import { t } from "@destack/locale";
import type { IconName } from "@destack/icon/name";
import type { PanelRegion } from "@destack/package/manifest";
import { present } from "@destack/schema";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { color, space, stroke, width } from "@destack/theme/tokens.stylex";
import {
    type Accessor,
    createContext,
    createSignal,
    type JSX,
    omit,
    onCleanup,
    useActions,
    useContext,
    useEnvironment,
    useLocale,
} from "@destack/view";
import { Icon } from "../icon/index.ts";
import { Move } from "../interaction/index.ts";
import { type ElementProperties, mergeProperties, renderElement } from "../render/index.ts";
import { StatusBarButton, type StatusBarButtonProperties } from "../status-bar/index.ts";
import { ShellLayout } from "@destack/view/frame/layout";
import { toggleEnd, toggleStart } from "./actions.ts";

/** The height of a shell: its host's size container. */
const VIEWPORT_HEIGHT = "100cqh";

/** The largest share of the window a region takes, so the content has at least as much. */
const LARGEST_SHARE = 0.5;

/** The pixels a key moves a region's edge by, as it moves a line between panes. */
const KEY_STEP = 16;

/** How far past its edge a region's handle takes the pointer, more for a finger. */
const REACH = {
    default: `calc(-1 * ${space[1]})`,
    [media.pointerCoarse]: `calc(-1 * ${space[3]})`,
};

/** The icon of the status bar's button that folds and unfolds each region. */
const TOGGLE_ICONS: Readonly<Record<PanelRegion, IconName>> = {
    start: "panel-left",
    end: "panel-right",
    bottom: "panel-bottom",
};

/** The shell around a part, null outside one. */
const ShellContext = createContext<ShellState | null>(null);

/** The styles of a shell: its rail, its regions around its content, over its status bar. */
const styles = style.create({
    shell: {
        display: "grid",
        gridTemplateAreas:
            '"rail start content end" "rail start bottom end" "rail status status status"',
        gridTemplateColumns: "auto auto minmax(0, 1fr) auto",
        gridTemplateRows: "minmax(0, 1fr) auto auto",
        blockSize: VIEWPORT_HEIGHT,
        backgroundColor: color.sidebar,
    },
    // run the bottom region across under the side regions
    justify: {
        gridTemplateAreas:
            '"rail start content end" "rail bottom bottom bottom" "rail status status status"',
    },
    // stand as the size container a panel in it measures, its handle on the edge by the content
    region: {
        position: "relative",
        display: "flex",
        flexDirection: "column",
        minInlineSize: 0,
        minBlockSize: 0,
        containerType: "size",
        backgroundColor: color.sidebar,
    },
    start: {
        gridArea: "start",
        inlineSize: width.sidebar,
        maxInlineSize: `${String(LARGEST_SHARE * 100)}cqw`,
    },
    end: {
        gridArea: "end",
        inlineSize: width.sidebar,
        maxInlineSize: `${String(LARGEST_SHARE * 100)}cqw`,
    },
    bottom: {
        gridArea: "bottom",
        blockSize: width.sidebar,
        maxBlockSize: `${String(LARGEST_SHARE * 100)}cqh`,
    },
    folded: {
        display: "none",
    },
    // take the size the person set
    inline: (size: string) => ({ inlineSize: size }),
    block: (size: string) => ({ blockSize: size }),
    // fill the room beside the rail, as the size container its frames measure
    content: {
        gridArea: "content",
        display: "flex",
        flexDirection: "column",
        minInlineSize: 0,
        minBlockSize: 0,
        containerType: "size",
        backgroundColor: color.background,
    },
    // draw the line between the region and the content, in a wider band the pointer grabs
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

/** The handle of each region, on the edge it moves. */
const handles = style.create({
    start: {
        insetBlock: 0,
        insetInlineEnd: 0,
        cursor: "col-resize",
        "::before": { insetBlock: 0, insetInlineEnd: 0, width: stroke.border },
        "::after": { insetBlock: 0, insetInline: REACH },
    },
    end: {
        insetBlock: 0,
        insetInlineStart: 0,
        cursor: "col-resize",
        "::before": { insetBlock: 0, insetInlineStart: 0, width: stroke.border },
        "::after": { insetBlock: 0, insetInline: REACH },
    },
    bottom: {
        insetInline: 0,
        insetBlockStart: 0,
        cursor: "row-resize",
        "::before": { insetInline: 0, insetBlockStart: 0, height: stroke.border },
        "::after": { insetInline: 0, insetBlock: REACH },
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
    /** Handle the person arranging the regions: a finished resize, a fold, or an alignment. */
    readonly onLayoutChange: (layout: ShellLayout) => void;
};

/** A shell's arrangement as its parts read and change it. */
export class ShellState {
    /** How the person arranged the regions. */
    readonly layout: Accessor<ShellLayout>;
    /** Handle the person arranging the regions. */
    readonly #change: (layout: ShellLayout) => void;

    /** Read a shell's arrangement from its properties. */
    constructor(properties: ShellProperties) {
        this.layout = () => properties.layout;
        this.#change = (layout) => properties.onLayoutChange(layout);
    }

    /** Set a region's size in pixels. */
    resize(region: PanelRegion, size: number): void {
        this.#change(ShellLayout.resize(this.layout(), region, size));
    }

    /** Fold a region away, or unfold a folded one. */
    toggle(region: PanelRegion): void {
        this.#change(ShellLayout.toggle(this.layout(), region));
    }

    /** Step a region on: show it, run the bottom across, then fold it between the sides again. */
    cycle(region: PanelRegion): void {
        this.#change(ShellLayout.cycle(this.layout(), region));
    }
}

/** Read the shell around a part, refusing a part outside one. */
export function useShell(): ShellState {
    const shell = useContext(ShellContext);
    if (shell === null) {
        throw new TypeError("a shell's parts need a shell around them");
    }

    return shell;
}

/** Render an app's frame: a rail, its regions around its content, and a status bar under them. */
export function Shell(properties: ShellProperties): JSX.Element {
    // fold the side regions by their actions
    const shell = new ShellState(properties);
    const actions = useActions();
    onCleanup(actions.handle(toggleStart, { run: () => shell.toggle("start") }));
    onCleanup(actions.handle(toggleEnd, { run: () => shell.toggle("end") }));

    return (
        <ShellContext value={shell}>
            {renderElement("div", "shell", omit(properties, "layout", "onLayoutChange"), () => [
                styles.shell,
                properties.layout.alignment === "justify" && styles.justify,
            ])}
        </ShellContext>
    );
}

/** Render a shell's start region, between its rail and its content. */
export function ShellStart(properties: ShellElementProperties<HTMLElement>): JSX.Element {
    // NOTE #Incomplete: show the side regions as sheets over the content on narrow screens
    return <ShellRegion {...properties} region="start" />;
}

/** Render a shell's end region, after its content. */
export function ShellEnd(properties: ShellElementProperties<HTMLElement>): JSX.Element {
    return <ShellRegion {...properties} region="end" />;
}

/** Render a shell's bottom region, under its content. */
export function ShellBottom(properties: ShellElementProperties<HTMLElement>): JSX.Element {
    return <ShellRegion {...properties} region="bottom" />;
}

/** Render a shell's content, between its rail and over its status bar. */
export function ShellContent(properties: ShellElementProperties<HTMLElement>): JSX.Element {
    return renderElement("main", "shell-content", properties, styles.content);
}

/** Render the status bar's button that folds a region away and unfolds it, pressed while shown. */
export function ShellToggle(
    properties: Omit<StatusBarButtonProperties, "children" | "onClick" | "aria-pressed"> & {
        /** The region the button folds and unfolds. */
        readonly region: PanelRegion;
    },
): JSX.Element {
    const shell = useShell();

    return (
        <StatusBarButton
            {...omit(properties, "region")}
            aria-pressed={
                ShellLayout.isFolded(shell.layout(), properties.region) ? "false" : "true"
            }
            onClick={() => shell.toggle(properties.region)}
        >
            <Icon icon={TOGGLE_ICONS[properties.region]} />
        </StatusBarButton>
    );
}

/** Render a region of a shell at the size the person set, with a handle that resizes it. */
function ShellRegion(
    properties: ShellElementProperties<HTMLElement> & {
        /** The region. */
        readonly region: PanelRegion;
    },
): JSX.Element {
    // read the size the person set, or the one the handle moves it to
    const shell = useShell();
    const [moved, setMoved] = createSignal<number | undefined>(undefined, { ownedWrite: true });
    const size = () => moved() ?? shell.layout().sizes[properties.region];
    let element: HTMLElement | undefined;

    return renderElement(
        "aside",
        `shell-${properties.region}`,
        omit(properties, "region", "children"),
        () => {
            const set = size();
            const sized =
                set === undefined
                    ? undefined
                    : properties.region === "bottom"
                      ? styles.block(`${String(set)}px`)
                      : styles.inline(`${String(set)}px`);

            return [
                styles.region,
                styles[properties.region],
                sized,
                ShellLayout.isFolded(shell.layout(), properties.region) && styles.folded,
            ];
        },
        {
            get hidden() {
                return ShellLayout.isFolded(shell.layout(), properties.region);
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

        return Math.round(properties.region === "bottom" ? bounds.height : bounds.width);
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
                const isBlock = properties.region === "bottom";
                const offset = isBlock
                    ? -(isKeyboard ? event.deltaY * KEY_STEP : event.offsetY)
                    : sign() * (isKeyboard ? event.deltaX * KEY_STEP : event.offsetX);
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
            "aria-orientation":
                properties.region === "bottom" ? ("horizontal" as const) : ("vertical" as const),
            get "aria-label"() {
                return locale().render(t.context("action")`Resize`);
            },
            get "data-moving"() {
                return move.isMoving() ? "" : undefined;
            },
        }),
    );
}
