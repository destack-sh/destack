import { t } from "@destack/locale";
import { field } from "@destack/object";
import { state } from "@destack/theme/state";
import { type Axis, AXES } from "../position/index.ts";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { color, radius, size, space, stroke } from "@destack/theme/tokens.stylex";
import {
    type Accessor,
    createContext,
    createEffect,
    createSignal,
    createUniqueId,
    type JSX,
    omit,
    type Setter,
    Show,
    useContext,
    useEnvironment,
    useLocale,
    untrack,
} from "@destack/view";
import { createElementSize } from "@destack/view/primitives/resize-observer";
import { Move } from "../interaction/index.ts";
import { mergeProperties, renderElement, type Render } from "../render/index.ts";
import { CollectionBuilder } from "../collection/index.ts";
import {
    type ComponentProperties,
    defineComponent,
    type RenderProperties,
} from "@destack/view/declare";

/** The share a keyboard step moves a handle by, in percent of the group. */
const KEYBOARD_STEP = 10;

/** The panel group of the nearest group, null outside one. */
const ResizableContext = createContext<ResizableState | null>(null);

/** How far past its line a handle takes the pointer, more for a finger. */
const REACH = {
    default: `calc(-1 * ${space[1]})`,
    [media.pointerCoarse]: `calc(-1 * ${space[4]})`,
};

/** The styles of a panel group, its panels and handles. */
const styles = style.create({
    group: {
        display: "flex",
        width: "100%",
        height: "100%",
    },
    panel: {
        overflow: "hidden",
        flexBasis: 0,
        flexShrink: 1,
    },
    share: (share: number) => ({
        flexGrow: share,
    }),
    handle: {
        position: "relative",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
        zIndex: 1,
        "::before": { content: "''", position: "absolute" },
        backgroundColor: { default: color.border, [media.forcedColors]: "CanvasText" },
    },
    grip: {
        zIndex: 1,
        borderRadius: radius[2],
        borderWidth: stroke.border,
        borderColor: color.border,
        backgroundColor: color.border,
    },
});

/** The layout of a group, its handles and grips in each direction. */
const directions = style.create({
    horizontal: { flexDirection: "row" },
    vertical: { flexDirection: "column" },
});

/** The thin side and the cursor of a handle in each direction. */
const handles = style.create({
    horizontal: {
        width: stroke.border,
        cursor: "col-resize",
        "::before": { insetBlock: 0, insetInline: REACH },
    },
    vertical: {
        height: stroke.border,
        cursor: "row-resize",
        "::before": { insetBlock: REACH, insetInline: 0 },
    },
});

/** The shape of a handle's grip in each direction. */
const grips = style.create({
    horizontal: { width: space[2], height: size[1] },
    vertical: { width: size[1], height: space[2] },
});

/** A size in a group: a share in percent, or a length in pixels such as `"320px"`. */
export type ResizableSize = number | `${number}px`;

/** A panel of a group, with its share of the group in percent and its limits. */
export interface ResizablePanelState {
    /** The id of the panel element. */
    readonly id: string;
    /** The panel's element, which orders the panels. */
    readonly element: () => Element | undefined;
    /** The panel's share when set. */
    readonly size: Accessor<number | undefined>;
    /** Set the panel's share. */
    readonly resize: Setter<number | undefined>;
    /** The smallest size. */
    readonly minimum: ResizableSize;
    /** The largest size. */
    readonly maximum: ResizableSize;
    /** Whether a drag below half the smallest share collapses the panel. */
    readonly collapsible: boolean;
    /** The size of the collapsed panel. */
    readonly collapsedSize: ResizableSize;
}

/** The panels of a resizable group in order and the shares a handle moves between neighbours. */
export class ResizableState {
    /** The direction the panels line up in. */
    readonly direction: () => Axis;
    /** The panels in document order. */
    readonly panels: Accessor<readonly ResizablePanelState[]>;
    /** The layout the current move reported last, which its commit hands on, none between moves. */
    #reported: readonly number[] | undefined;
    /** The properties of the group, read for its handlers and given layout. */
    readonly #properties: RenderProperties<
        ResizablePanelGroupAttributes,
        typeof RESIZABLE_PANEL_GROUP_PROPERTIES
    >;
    /** The panels as they mount. */
    readonly #panels: CollectionBuilder<ResizablePanelState>;
    /** Replace the group element. */
    readonly #setElement: Setter<HTMLElement | undefined>;
    /** The group element's measured size. */
    readonly #size: { readonly width: number | null; readonly height: number | null };
    /** The handles as they mount. */
    readonly #handles: CollectionBuilder<Accessor<Element | undefined>>;

    /** Create a group without panels, restoring the layout it saved under its id. */
    constructor(
        direction: () => Axis,
        properties: RenderProperties<
            ResizablePanelGroupAttributes,
            typeof RESIZABLE_PANEL_GROUP_PROPERTIES
        >,
    ) {
        // start without panels or handles on the saved layout
        this.#panels = new CollectionBuilder((panel) => panel.element());
        this.#handles = new CollectionBuilder((element) => element());
        this.direction = direction;
        this.panels = () => this.#panels.items();
        this.#properties = properties;
        const [element, setElement] = createSignal<HTMLElement>();
        this.#setElement = setElement;
        this.#size = createElementSize(element);
    }

    /** Set the group element, which pixel sizes measure against. */
    setElement(element: HTMLElement): void {
        this.#setElement(element);
    }

    /** Report whether a size reads as a share now: a share always, pixels once measured. */
    isShareable(value: ResizableSize): boolean {
        return typeof value === "number" || (this.#length() ?? 0) > 0;
    }

    /** Read a size as a share of the group in percent, pixels by the group's measured length. */
    share(value: ResizableSize): number {
        // take a share as it is
        if (typeof value === "number") {
            return value;
        }

        // divide a length by the group's, refusing a group not yet measured
        const length = this.#length();
        if (length === null || length === 0) {
            throw new RangeError(
                `resizable size '${value}' is invalid: the group is not measured yet`,
            );
        }

        return (Number.parseFloat(value) / length) * 100;
    }

    /** Read the group's length along its direction, null before it is measured. */
    #length(): number | null {
        return this.direction() === "horizontal" ? this.#size.width : this.#size.height;
    }

    /** Add a panel until it unmounts. */
    addPanel(panel: ResizablePanelState): void {
        this.#panels.add(panel);
    }

    /** Check whether the panels have a layout. */
    matches(layout: readonly number[]): boolean {
        const current = this.layout();

        return layout.every((share, index) => share === current[index]);
    }

    /** Add a handle until it unmounts, returning its place, the number of the panel before it. */
    addHandle(element: Accessor<Element | undefined>): Accessor<number> {
        return this.#handles.add(element);
    }

    /** Read a panel's share: its own, else an even part of what the panels with shares leave. */
    sizeOf(panel: ResizablePanelState): number {
        // read what the panels with shares take, and how many have none
        const own = panel.size();
        const panels = this.panels();
        const taken = panels.reduce((sum, entry) => sum + (entry.size() ?? 0), 0);
        const open = panels.filter((entry) => entry.size() === undefined).length;

        // split what the panels with shares leave evenly among the others
        if (own === undefined) {
            return (100 - taken) / open;
        }
        // take the panel's share beside panels without one
        else if (open > 0) {
            return own;
        }
        // scale the shares to fill the group after a panel leaves
        else {
            return (own * 100) / taken;
        }
    }

    /** Read every panel's share in order. */
    layout(): number[] {
        return this.panels().map((panel) => this.sizeOf(panel));
    }

    /** Move the boundary after a handle's panel within its neighbours' limits, from a layout. */
    move(handle: number, delta: number, from: readonly number[] = this.layout()): void {
        // read the neighbours of the handle and their shares
        const [before, after] = this.panels().slice(handle, handle + 2);
        const [sizeBefore, sizeAfter] = from.slice(handle, handle + 2);
        if (
            before === undefined ||
            after === undefined ||
            sizeBefore === undefined ||
            sizeAfter === undefined
        ) {
            return;
        }

        // clamp both shares to their limits and their sum
        const limits = (panel: ResizablePanelState) => ({
            minimum: this.share(panel.minimum),
            maximum: this.share(panel.maximum),
            collapsed: this.share(panel.collapsedSize),
        });
        const [first, second] = [limits(before), limits(after)];
        const lowest = Math.max(first.minimum - sizeBefore, sizeAfter - second.maximum);
        const highest = Math.min(first.maximum - sizeBefore, sizeAfter - second.minimum);
        const step =
            collapseStep(before.collapsible, first, sizeBefore, delta) ??
            collapseStep(after.collapsible, second, sizeAfter, -delta, -1) ??
            Math.min(Math.max(delta, lowest), highest);

        // resize both and report the layout the move makes
        before.resize(sizeBefore + step);
        after.resize(sizeAfter - step);
        this.report(from.toSpliced(handle, 2, sizeBefore + step, sizeAfter - step));
    }

    /** Collapse a collapsible panel, or restore it to its smallest share. */
    toggle(handle: number): void {
        // move a collapsed panel to its smallest share and any other to its collapsed share
        const before = this.panels()[handle];
        if (before === undefined || !before.collapsible) {
            return;
        }
        const share = this.sizeOf(before);
        const collapsed = this.share(before.collapsedSize);
        this.move(
            handle,
            share <= collapsed ? this.share(before.minimum) - share : collapsed - share,
        );
    }

    /** Tell the layout handler of a layout, keeping it for the move's commit. */
    report(layout: readonly number[]): void {
        this.#reported = layout;
        this.#properties.onLayout?.(layout);
    }

    /** Tell the commit handler of the layout a finished move last reported. */
    commit(): void {
        this.#properties.onLayoutCommit?.(this.#reported ?? this.layout());
        this.#reported = undefined;
    }
}

/** The step that collapses a collapsible panel dragged below half its smallest share. */
function collapseStep(
    isCollapsible: boolean,
    limits: { readonly minimum: number; readonly collapsed: number },
    share: number,
    delta: number,
    sign = 1,
): number | undefined {
    const isCollapsing =
        isCollapsible && share + delta < limits.minimum / 2 && share > limits.collapsed;

    return isCollapsing ? sign * (limits.collapsed - share) : undefined;
}

/** The properties people change in a panel group's controls and inspector. */
const RESIZABLE_PANEL_GROUP_PROPERTIES = {
    direction: field
        .enum(AXES)
        .labeled(t.context("label")`direction`)
        .described(t`Whether the panels lie side by side or one above the other.`)
        .default("horizontal"),
};

/** The properties of a panel group besides its declared ones: its saved sizes and attributes. */
export interface ResizablePanelGroupAttributes extends Omit<
    JSX.HTMLAttributes<HTMLDivElement>,
    "class"
> {
    /** Handle the panels' shares changing, in order. */
    readonly onLayout?: (layout: readonly number[]) => void;
    /** The panels' shares in order, applied whenever they change, none for their own. */
    readonly layout?: readonly number[] | undefined;
    /** Handle a finished move: a released pointer, a key step, a collapse or a limit. */
    readonly onLayoutCommit?: (layout: readonly number[]) => void;
    /** The StyleX styles applied after the group's styles. */
    readonly xstyle?: style.Styles;
    /** Render another element with its attributes, its own by default. */
    readonly render?: Render;
}

/** The properties of a panel, the native element's attributes included. */
export interface ResizablePanelProperties extends Omit<
    JSX.HTMLAttributes<HTMLDivElement>,
    "class" | "id"
> {
    /** The panel's share of the group at first in percent, an even part by default. */
    readonly defaultSize?: number;
    /** The smallest size, a share in percent or pixels such as `"320px"`, 0 by default. */
    readonly minSize?: ResizableSize;
    /** The largest size, a share in percent or pixels, 100 by default. */
    readonly maxSize?: ResizableSize;
    /** Whether a drag below half the smallest share or Enter on its handle collapses the panel. */
    readonly collapsible?: boolean;
    /** The size of the collapsed panel, a share in percent or pixels, 0 by default. */
    readonly collapsedSize?: ResizableSize;
    /** The StyleX styles applied after the panel's styles. */
    readonly xstyle?: style.Styles;
    /** Render another element with its attributes, its own by default. */
    readonly render?: Render;
}

/** The properties people change in a resize handle's controls and inspector. */
const RESIZABLE_HANDLE_PROPERTIES = {
    withHandle: field
        .boolean()
        .labeled(t.context("label")`grip`)
        .described(t`Shows a grip on the divider, which a person drags.`)
        .default(false),
};

/** The properties of a resize handle besides its declared ones: its attributes. */
export interface ResizableHandleAttributes extends Omit<
    JSX.HTMLAttributes<HTMLDivElement>,
    "class" | "onKeyDown" | "onPointerDown" | "onPointerMove" | "onPointerUp" | "onPointerCancel"
> {
    /** The StyleX styles applied after the handle's styles. */
    readonly xstyle?: style.Styles;
}

/** Read the panel group around an element, refusing elements outside one. */
export function useResizable(): ResizableState {
    const resizable = useContext(ResizableContext);
    if (resizable === null) {
        throw new TypeError("resizable panels and handles need a panel group around them");
    }

    return resizable;
}

/** Render a row or column of panels whose shares the handles between them change. */
export const ResizablePanelGroup = defineComponent({
    name: "resizablePanelGroup",
    properties: RESIZABLE_PANEL_GROUP_PROPERTIES,
    render(
        properties: RenderProperties<
            ResizablePanelGroupAttributes,
            typeof RESIZABLE_PANEL_GROUP_PROPERTIES
        >,
    ): JSX.Element {
        // share one group with its panels and handles
        const resizable = new ResizableState(() => properties.direction, properties);
        const rest = omit(properties, "direction", "layout", "onLayout", "onLayoutCommit");

        // follow each given layout once the panels exist, and leave moves in between
        createEffect(
            () => {
                // take a given layout for the panels, unless the panels have it
                const { layout } = properties;
                const panels = resizable.panels();
                if (layout === undefined || layout.length !== panels.length) {
                    return undefined;
                }

                return untrack(() => resizable.matches(layout)) ? undefined : { layout, panels };
            },
            (followed) => {
                followed?.panels.forEach((panel, index) => panel.resize(followed.layout[index]));
            },
        );

        return (
            <ResizableContext value={resizable}>
                {renderElement(
                    "div",
                    "resizable-panel-group",
                    rest,
                    () => [styles.group, directions[properties.direction]],
                    {
                        get "data-panel-group-direction"() {
                            return properties.direction;
                        },
                        ref: (element) => resizable.setElement(element),
                    },
                )}
            </ResizableContext>
        );
    },
});

/** The properties of a panel group, its native attributes included. */
export type ResizablePanelGroupProperties = ComponentProperties<typeof ResizablePanelGroup>;

/** Render a panel that takes its share of the group. */
export function ResizablePanel(properties: ResizablePanelProperties): JSX.Element {
    // join the group with the panel's share and limits
    const resizable = useResizable();
    const [share, resize] = createSignal(properties.defaultSize, { ownedWrite: true });
    let element: HTMLElement | undefined;
    const panel: ResizablePanelState = {
        id: createUniqueId(),
        element: () => element,
        size: share,
        resize,
        get minimum() {
            return properties.minSize ?? 0;
        },
        get maximum() {
            return properties.maxSize ?? 100;
        },
        collapsible: properties.collapsible === true,
        collapsedSize: properties.collapsedSize ?? 0,
    };
    resizable.addPanel(panel);
    const rest = omit(
        properties,
        "defaultSize",
        "minSize",
        "maxSize",
        "collapsible",
        "collapsedSize",
    );

    // read whether a panel that can collapse is collapsed
    const isCollapsible = (): boolean =>
        panel.collapsible && resizable.isShareable(panel.collapsedSize);
    const isCollapsed = (): boolean =>
        isCollapsible() && resizable.sizeOf(panel) <= resizable.share(panel.collapsedSize);

    // keep the content as its share changes
    return renderElement(
        "div",
        "resizable-panel",
        rest,
        () => [styles.panel, styles.share(resizable.sizeOf(panel))],
        {
            id: panel.id,
            get "data-collapsed"() {
                return isCollapsed() ? "" : undefined;
            },
            get "data-expanded"() {
                return isCollapsible() && !isCollapsed() ? "" : undefined;
            },
            ref: (created) => (element = created),
        },
    );
}

/** Render the window splitter between two panels. */
export const ResizableHandle = defineComponent({
    name: "resizableHandle",
    properties: RESIZABLE_HANDLE_PROPERTIES,
    render(
        properties: RenderProperties<ResizableHandleAttributes, typeof RESIZABLE_HANDLE_PROPERTIES>,
    ): JSX.Element {
        // read the group, this handle's place and the panel before it
        const resizable = useResizable();
        const locale = useLocale();
        let element: HTMLElement | undefined;
        const handle = resizable.addHandle(() => element);
        const rest = omit(properties, "withHandle", "children");
        const before = (): ResizablePanelState | undefined => resizable.panels()[handle()];
        let start: { readonly extent: number; readonly layout: number[] } = {
            extent: 0,
            layout: [],
        };

        // move by the pointer's share of the group since it pressed
        const move = new Move(
            {
                distance: 0,
                onMoveStart: (event) => {
                    const group = event.target.parentElement?.getBoundingClientRect();
                    const extent =
                        resizable.direction() === "horizontal" ? group?.width : group?.height;
                    start = { extent: extent ?? 0, layout: resizable.layout() };
                },
                onMoveEnd: () => resizable.commit(),
                onMove: (event) => {
                    // step by an arrow key along the group's axis, mirrored right to left
                    const isHorizontal = resizable.direction() === "horizontal";
                    const mirror = isHorizontal && locale().direction === "rtl" ? -1 : 1;
                    if (event.pointerType === "keyboard") {
                        const steps = isHorizontal ? event.deltaX * mirror : event.deltaY;
                        resizable.move(handle(), steps * KEYBOARD_STEP);

                        return;
                    }

                    // follow a pointer by its share of the group since it pressed
                    const offset = isHorizontal ? event.offsetX * mirror : event.offsetY;
                    if (start.extent > 0) {
                        resizable.move(handle(), (offset / start.extent) * 100, start.layout);
                    }
                },
            },
            useEnvironment().clock,
        );

        // collapse or restore the panel before on Enter, and move to its limits on Home and End
        const keys = {
            onKeyDown: (event: KeyboardEvent) => {
                const panel = before();
                if (event.key === "Enter") {
                    event.preventDefault();
                    resizable.toggle(handle());
                    resizable.commit();
                } else if (panel !== undefined && (event.key === "Home" || event.key === "End")) {
                    event.preventDefault();
                    const limit = event.key === "Home" ? panel.minimum : panel.maximum;
                    resizable.move(handle(), resizable.share(limit) - resizable.sizeOf(panel));
                    resizable.commit();
                }
            },
        };

        return renderElement(
            "div",
            "resizable-handle",
            rest,
            () => [state.focus, styles.handle, handles[resizable.direction()]],
            mergeProperties(
                mergeProperties(move.attributes(), keys),
                mergeProperties(
                    {
                        role: "separator" as const,
                        tabindex: 0,
                        get "aria-orientation"() {
                            return resizable.direction() === "horizontal"
                                ? "vertical"
                                : "horizontal";
                        },
                        get "aria-controls"() {
                            return before()?.id;
                        },
                        get "aria-valuenow"() {
                            return Math.round(sizeOrZero(resizable, before()));
                        },
                        get "aria-valuemin"() {
                            return limitOf(resizable, before()?.minimum ?? 0);
                        },
                        get "aria-valuemax"() {
                            return limitOf(resizable, before()?.maximum ?? 100);
                        },
                        get children() {
                            return (
                                <Show when={properties.withHandle}>
                                    <div
                                        aria-hidden="true"
                                        {...style.attrs(styles.grip, grips[resizable.direction()])}
                                    />
                                </Show>
                            );
                        },
                    },
                    { ref: (created: HTMLDivElement) => (element = created) },
                ),
            ),
        );
    },
});

/** The properties of a resize handle, its native attributes included. */
export type ResizableHandleProperties = ComponentProperties<typeof ResizableHandle>;

/** Read a handle's limit as a rounded share, none for pixels before the group is measured. */
function limitOf(resizable: ResizableState, limit: ResizableSize): number | undefined {
    return resizable.isShareable(limit) ? Math.round(resizable.share(limit)) : undefined;
}

/** Read a panel's share, or zero before the panel mounts. */
function sizeOrZero(resizable: ResizableState, panel: ResizablePanelState | undefined): number {
    return panel === undefined ? 0 : resizable.sizeOf(panel);
}
