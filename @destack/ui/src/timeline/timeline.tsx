import { t } from "@destack/locale";
import type { Action } from "@destack/object";
import { present } from "@destack/schema";
import * as style from "@destack/style";
import { space } from "@destack/theme/tokens.stylex";
import {
    handle,
    type JSX,
    omit,
    Show,
    untrack,
    useEnvironment,
    useLocale,
    useNow,
} from "@destack/view";
import { DragAnnouncer, useDragManager } from "../drag/index.ts";
import {
    clearSelection,
    moveItems,
    openItem,
    placeItems,
    selectAll,
    toggleSelection,
    zoomIn,
    zoomOut,
    zoomToFit,
} from "../action/index.ts";
import { Move, Zoom } from "../interaction/index.ts";
import { contentOr, mergeProperties, renderElement } from "../render/index.ts";
import {
    type TimelineOptions,
    TimelineState,
    TimelineContext,
    useTimeline,
    type TimelinePartProperties,
} from "./state.ts";
import { linkItem, panLeft, panRight } from "./actions.ts";
import { TimelineHeader } from "./header.tsx";
import { TimelineLinkLayer } from "./links.tsx";
import { TimelineGrid } from "./marker.tsx";
import { places } from "./places.ts";
import { TimelineRowList } from "./row.tsx";
import { TimelineItem } from "./tree.ts";

/** The styles of a timeline and its body. */
const styles = style.create({
    // set in from the page's edges as a table's cells are, without a frame of its own
    timeline: {
        display: "flex",
        flexDirection: "column",
        minHeight: 0,
        paddingInline: space[3],
        overflow: "hidden",
        outlineStyle: "none",
    },
    body: {
        flexGrow: 1,
        userSelect: "none",
        minHeight: 0,
        overflowY: "auto",
        overflowX: "hidden",
    },
    // fill the body under a few rows, so the grid reaches its end
    rows: {
        position: "relative",
        minHeight: "100%",
    },
    probe: {
        display: "grid",
        height: 0,
    },
    probeTrack: {
        gridColumn: "-2 / -1",
    },
});

/** The rows, which take the timeline's keys. */
const ROW_SLOT = "[data-slot=timeline-row]";

/** The share of the window Alt and an arrow pan it by. */
const PAN_STEP = 0.25;

/** The factor a key or a button zooms by. */
const ZOOM_STEP = 1.5;

/** How often the now marker moves: each minute, as the calendar's now line does. */
const NOW_INTERVAL = { minutes: 1 } as const;

/** The elements a press on pans the window from: a dated item's track outside its bar. */
const EMPTY_TRACK = "[data-slot=timeline-track]:not([data-undated])";

/** The properties of a timeline, the native element's attributes included. */
export interface TimelineProperties
    extends TimelineOptions, Omit<JSX.HTMLAttributes<HTMLDivElement>, "class"> {
    /** The parts, such as a header, a body and a minimap. */
    readonly children?: JSX.Element;
    /** The StyleX styles applied after the timeline's. */
    readonly xstyle?: style.Styles;
}

/** Render items on a time axis as a tree of bars, after Jaeger's traces. */
export function Timeline(properties: TimelineProperties): JSX.Element {
    // share the window, folds and drags with the parts
    const locale = useLocale();
    const drags = useDragManager();
    const environment = useEnvironment();
    const state = new TimelineState(
        properties,
        drags.manager,
        locale,
        environment,
        useNow(NOW_INTERVAL),
    );
    const rest = omit(
        properties,
        "items",
        "links",
        "axis",
        "window",
        "defaultWindow",
        "onWindowChange",
        "onItemsChange",
        "propagate",
        "onAction",
        "onRowMove",
        "selection",
        "canLink",
        "onLinkCreate",
        "onLinkDelete",
        "onLinkAction",
        "timeZone",
        "snap",
        "hideNonWorking",
        "workWeek",
        "rowHeight",
        "labelWidth",
        "onLabelWidthChange",
        "children",
    );

    // handle the timeline's keys on its rows
    const isChangeable = untrack(() => properties.onItemsChange !== undefined);
    const isLinkable = untrack(() => properties.onLinkCreate !== undefined);
    const pan = (sign: 1 | -1): void => {
        // pan the way the arrow points, mirrored in right-to-left text
        state.window.pan((locale().direction === "rtl" ? -sign : sign) * PAN_STEP);
    };
    const rowAt = (element: Element | null): string | undefined => {
        // find the row the person is on, none while a drag takes the keys
        const row = element?.closest<HTMLElement>(ROW_SLOT);

        return state.drag.manager.operation() === undefined ? row?.dataset["key"] : undefined;
    };
    const onRow = (action: Action, isEnabled: () => boolean, run: (key: string) => void) =>
        handle(action, {
            isEnabled: (element) => rowAt(element) !== undefined && isEnabled(),
            run: ({ element }) => run(present(rowAt(element), "the row an action runs on")),
        });
    const isMovable = (): boolean => state.options.onRowMove !== undefined;
    const handlers = [
        // give the rows to the actions on them
        placeItems({
            targets: (element) => {
                const key = rowAt(element);

                return key === undefined
                    ? state.selection.values()
                    : state.selection.targets(key, state.tree.collection);
            },
            reference: (key) => state.options.reference?.(key),
        }),

        // select rows
        onRow(
            toggleSelection,
            () => true,
            (key) => state.selection.toggle(key),
        ),
        handle(selectAll, { run: () => state.selection.selectAll(state.tree.collection) }),
        handle(clearSelection, {
            isEnabled: () =>
                state.drag.manager.operation() === undefined && state.selection.values().length > 0,
            run: () => state.selection.clear(),
        }),

        // open, move and link a row
        onRow(
            openItem,
            () => state.options.onAction !== undefined,
            (key) => state.open(key),
        ),
        handle(moveItems, {
            isEnabled: (element) => rowAt(element) !== undefined && isMovable(),
            accepts: ({ direction }) => direction !== "left" && direction !== "right",
            run: ({ element, values }) => {
                const key = present(rowAt(element), "the row it moves");
                state.stepRow(key, values.direction === "up" ? -1 : 1);
            },
        }),
        onRow(
            linkItem,
            () => isLinkable,
            (key) => state.drag.lift(key, "link-end"),
        ),

        // zoom and pan the window
        handle(zoomIn, { run: () => state.window.zoom(ZOOM_STEP, 0.5) }),
        handle(zoomOut, { run: () => state.window.zoom(1 / ZOOM_STEP, 0.5) }),
        handle(zoomToFit, { run: () => state.window.fit() }),
        handle(panLeft, { run: () => pan(-1) }),
        handle(panRight, { run: () => pan(1) }),
    ];
    const keys = {
        ref: handlers,
        onKeyDown: (event: KeyboardEvent) => {
            // take keys on the rows alone, leaving the toolbar's and the links' keys to them
            const focused = state.focus.current();
            const isOnRow =
                event.target instanceof Element && event.target.closest(ROW_SLOT) !== null;
            if (event.defaultPrevented || !isOnRow || state.drag.manager.key(event)) {
                return;
            }

            // leave arrows with a modifier to the actions
            const isModified = event.altKey || event.ctrlKey || event.metaKey;
            if (isModified && event.key.startsWith("Arrow")) {
                return;
            }

            // unfold the focused row's siblings with an asterisk, as a tree does
            if (focused !== undefined && event.key === "*") {
                event.preventDefault();
                state.tree.expandSiblings(focused);
            }
            // lift the focused row's bar with Space or place an undated item there
            else if (focused !== undefined && isChangeable && event.key === " ") {
                event.preventDefault();
                if (TimelineItem.isDated(state.tree.item(focused))) {
                    state.drag.lift(focused, event.shiftKey ? "end" : "body");
                } else {
                    state.schedule(focused);
                }
            }
            // fold or unfold the focused row on the inline arrows
            else if (state.fold(event, locale().direction)) {
                event.preventDefault();
            }
            // move the focus, extending the selection with Shift
            else {
                const target = state.focus.move(event, locale().direction);
                if (target !== undefined && focused !== undefined && event.shiftKey) {
                    state.selection.extendFrom(focused, target, state.tree.collection);
                }
            }
        },
        onFocusOut: (event: FocusEvent & { readonly currentTarget: Element }) =>
            state.focus.focusOut(event),
    };

    return (
        <TimelineContext value={state}>
            {renderElement(
                "div",
                "timeline",
                rest,
                styles.timeline,
                mergeProperties(
                    {
                        get "data-linking"() {
                            return state.drag.manager.operation()?.kind === "link" ? "" : undefined;
                        },
                        get children() {
                            return (
                                <>
                                    {contentOr(properties, () => (
                                        <>
                                            <TimelineHeader />
                                            <TimelineBody />
                                        </>
                                    ))}
                                    {state.rowLength.render()}
                                </>
                            );
                        },
                    },
                    keys,
                ),
            )}
            <Show when={!drags.isShared}>
                <DragAnnouncer manager={state.drag.manager} />
            </Show>
        </TimelineContext>
    );
}

/** Render the scroller of the rows, which pans and zooms. */
export function TimelineBody(properties: TimelinePartProperties): JSX.Element {
    // zoom by pinches and trackpads around the pointer
    const state = useTimeline();
    const locale = useLocale();
    const mirror = (share: number) => (locale().direction === "rtl" ? -share : share);
    const rest = omit(properties, "children");
    let track: HTMLElement | undefined;
    const zoom = new Zoom({
        onZoom: (event) => {
            const bounds = track?.getBoundingClientRect();
            if (bounds !== undefined && bounds.width > 0) {
                const along = (event.clientX - bounds.left) / bounds.width;
                const around = locale().direction === "rtl" ? 1 - along : along;
                state.window.zoom(event.scale, around, mirror(-event.panX / bounds.width));
            }
        },
    });

    // pan on a horizontal wheel or a shifted one, leaving vertical scrolling to the rows
    const pan = {
        onWheel: (event: WheelEvent) => {
            // read the wheel's travel along the axis, mirrored right to left
            const delta = event.shiftKey ? event.deltaY : mirror(event.deltaX);
            const width = state.window.width();
            const isPanning =
                !event.ctrlKey &&
                delta !== 0 &&
                width !== undefined &&
                width > 0 &&
                Math.abs(event.deltaY) <= Math.abs(delta);
            if (isPanning) {
                event.preventDefault();
                state.window.pan(delta / width);
            }
        },
    };

    // pan by dragging empty track, the window following the pointer
    const drag = new Move(
        {
            keys: [],
            canStart: (event) =>
                event.target instanceof Element && event.target.matches(EMPTY_TRACK),
            onMove: (event) => {
                const width = state.window.width();
                const travel = locale().direction === "rtl" ? event.deltaX : -event.deltaX;
                if (width !== undefined && width > 0) {
                    state.window.pan(travel / width);
                }
            },
        },
        useEnvironment().clock,
    );

    return renderElement(
        "div",
        "timeline-body",
        rest,
        styles.body,
        mergeProperties(
            mergeProperties(
                mergeProperties(mergeProperties(zoom.attributes(), pan), drag.attributes()),
                { ref: (created: HTMLDivElement) => state.attachScroller(created) },
            ),
            {
                role: "treegrid" as const,
                get "aria-label"() {
                    return locale().render(t.context("title")`Timeline`);
                },
                get "aria-rowcount"() {
                    return state.tree.rows().length;
                },
                "aria-multiselectable": "true" as const,
                get children() {
                    return (
                        <div
                            {...style.attrs(
                                styles.rows,
                                places.height(state.virtualizer.totalSize()),
                            )}
                        >
                            {/* Track width probe */}
                            <div
                                aria-hidden="true"
                                {...style.attrs(styles.probe, places.columns(state.template()))}
                            >
                                <div
                                    ref={(created) => {
                                        track = created;
                                        state.window.attachTrack(created);
                                    }}
                                    {...style.attrs(styles.probeTrack)}
                                />
                            </div>

                            {/* Parts */}
                            {contentOr(properties, () => (
                                <>
                                    <TimelineGrid />
                                    <TimelineLinkLayer />
                                    <TimelineRowList />
                                </>
                            ))}
                        </div>
                    );
                },
            },
        ),
    );
}
