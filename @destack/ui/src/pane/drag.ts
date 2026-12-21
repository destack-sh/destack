import { t } from "@destack/locale";
import { untrack, useLocale } from "@destack/view";
import { Draggable, type DragOperation, type DragTarget, Droppable } from "../drag/index.ts";
import { type PaneEntry, type PaneGroupState, PaneMove, type PaneWindow } from "./state.ts";
import { PaneLayout, type PanePlace, type PaneSide } from "@destack/view/frame/pane";

/** The type of a tab as it is dragged. */
export const TAB_TYPE = "tab";

/** The type of a pane as it is dragged. */
export const PANE_TYPE = "pane";

/** The types a pane takes unless it says otherwise. */
const TYPES: readonly string[] = [TAB_TYPE, PANE_TYPE];

/** The share of a pane's body each side takes drops in: a third, as code editors have it. */
const SIDE_SHARE = 1 / 3;

/** The share a side keeps an aim within once it has it, so its border does not flicker. */
const SIDE_HOLD = 0.4;

/** The pixels along the group's own sides that take drops beside every pane. */
const GROUP_REACH = 16;

/** The drags of a group's tabs and panes, and where they land. */
export class PaneDrag {
    /** The group. */
    readonly group: PaneGroupState;

    /** Take what a person drags along the group's own sides. */
    constructor(group: PaneGroupState) {
        // take drops beside every pane
        this.group = group;
        const locale = useLocale();
        void new Droppable(
            {
                id: this.group.prefix,
                group: this.group.prefix,
                axis: "both",
                element: () => this.group.element(),
                accepts: (draggable) => !this.group.isLocked() && TYPES.includes(draggable.type),
                measure: () => undefined,
                targetAt: () => undefined,
                step: () => undefined,
                enter: () => ({ kind: "side", droppable: this.group.prefix, side: "end" }),
                describe: (target) => ({
                    kind: "label",
                    label: locale().render(sideOf(target)),
                }),
                drop: (operation) => {
                    const place = placeOf(operation.target, undefined);

                    return place === undefined ? undefined : this.#drop(operation, place);
                },
                transition: (change) => this.group.animate(change),
            },
            group.manager,
        );

        // open what is dropped outside the page in a window of its own
        const outside = `${this.group.prefix}-outside`;
        void new Droppable(
            {
                id: outside,
                group: this.group.prefix,
                axis: "both",
                area: "outside",
                element: () => this.group.element(),
                accepts: ({ type, item }) =>
                    type === TAB_TYPE && !this.group.isLocked() && this.group.canOpen(item),
                measure: () => undefined,
                targetAt: () => ({ kind: "outside", droppable: outside }),
                step: () => undefined,
                enter: () => ({ kind: "outside", droppable: outside }),
                describe: () => ({ kind: "label", label: locale().render(t`A new window`) }),
                drop: (operation) => this.#drop(operation, this.#window()),
                transition: (change) => this.group.animate(change),
            },
            group.manager,
        );
    }

    /** Read where a window dropped outside the page goes on the screen. */
    #window(): PaneWindow {
        // count the browser's own bars, which are over the page
        const view = this.group.element()?.ownerDocument.defaultView;
        const pointer = this.group.manager.pointer();
        if (view === undefined || view === null || pointer === undefined) {
            return { kind: "window" };
        }

        return {
            kind: "window",
            left: view.screenX + pointer.x,
            top: view.screenY + view.outerHeight - view.innerHeight + pointer.y,
        };
    }

    /** Take what a person drags over a pane, on its sides and its middle. */
    add(entry: PaneEntry): void {
        // say where a drop lands
        const locale = useLocale();
        const droppable = `${this.group.prefix}-${entry.id}`;

        // take drops over its body
        void new Droppable(
            {
                id: droppable,
                group: this.group.prefix,
                axis: "both",
                element: entry.element,
                height: () => this.group.placement(entry.id)?.height ?? 0,
                accepts: ({ type }) =>
                    !this.group.isLocked() && (entry.accepts() ?? TYPES).includes(type),
                measure: () => undefined,
                targetAt: (x, y, operation) => this.#targetAt(entry, droppable, x, y, operation),
                step: () => undefined,
                enter: () => ({ kind: "side", droppable, side: "middle" }),
                describe: (target) => ({
                    kind: "label",
                    label: locale().render(sideOf(target)),
                }),
                drop: (operation) => {
                    const place = placeOf(operation.target, entry.id);

                    return place === undefined ? undefined : this.#drop(operation, place);
                },
                transition: (change) => this.group.animate(change),
            },
            this.group.manager,
        );
    }

    /** Make a draggable of a pane, which its bar lifts. */
    draggable(pane: string, element: () => HTMLElement | undefined): Draggable {
        const locale = useLocale();

        return new Draggable(
            {
                id: `${this.group.prefix}-drag-${pane}`,
                item: pane,
                type: PANE_TYPE,
                kind: "move",
                label: () => locale().render(t.context("title")`the pane`),
                element,
                home: () => ({
                    kind: "side",
                    droppable: `${this.group.prefix}-${pane}`,
                    side: "middle",
                }),
                isDisabled: () => this.group.isLocked(),
                // leave presses on its tabs to them, and a float's to its moves
                canLift: ({ target }) =>
                    PaneLayout.floatOf(this.group.layout(), pane) === undefined &&
                    (!(target instanceof Element) || target.closest("[role=tab]") === null),
            },
            this.group.manager,
        );
    }

    /** Read where a drag aims: the place, and the box it lands in. */
    aim(): { readonly pane: string | undefined; readonly side: PaneSide | "middle" } | undefined {
        // read the aim inside this group
        const target = this.group.manager.operation()?.target;
        if (target?.kind !== "side") {
            return undefined;
        } else if (target.droppable === this.group.prefix) {
            return { pane: undefined, side: target.side };
        }
        const placement = this.group
            .placements()
            .find(({ pane }) => `${this.group.prefix}-${pane.id}` === target.droppable);

        return placement === undefined ? undefined : { pane: placement.pane.id, side: target.side };
    }

    /** Read the pane a drop at the aim ends in, as the move the drop makes lays it out. */
    destination(): string | undefined {
        // lay out the move a drop there makes, its active pane the one it ends in
        const operation = this.group.manager.operation();
        const target = operation?.target;
        const place = target === undefined ? undefined : placeOf(target, this.aim()?.pane);
        if (operation === undefined || place === undefined) {
            return undefined;
        }
        const move = {
            id: operation.item,
            type: operation.type,
            place,
            isCopied: false,
            items: [],
        };

        return PaneMove.apply(this.group.layout(), move).active;
    }

    /** Find where a point lands in a pane. */
    #targetAt(
        entry: PaneEntry,
        droppable: string,
        x: number,
        y: number,
        operation: DragOperation,
    ): DragTarget | undefined {
        // take what comes near the group's own sides beside every pane
        const isBackward = this.group.manager.locale().direction === "rtl";
        const side = (physical: PaneSide): PaneSide =>
            !isBackward || physical === "top" || physical === "bottom"
                ? physical
                : physical === "start"
                  ? "end"
                  : "start";
        const layout = untrack(() => this.group.layout());
        const pane = PaneLayout.pane(layout, entry.id);
        const bounds = (entry.body() ?? entry.element())?.getBoundingClientRect();
        if (bounds === undefined) {
            return undefined;
        }

        // take a tab on its bar after its last one
        if (y < bounds.top) {
            const isLast = pane?.items.at(-1)?.id === operation.item;
            const isTaken = operation.type !== PANE_TYPE && !isLast;

            return isTaken ? { kind: "side", droppable, side: "middle" } : undefined;
        }

        // take what comes near the group's own sides beside every pane, its top below the bars
        const box = this.group.element()?.getBoundingClientRect();
        const top = entry.element()?.getBoundingClientRect().top;
        const isFloating = PaneLayout.floatOf(layout, entry.id) !== undefined;
        const isBeside = !isFloating && !untrack(this.group.isSingle);
        if (box !== undefined && top !== undefined && layout.root.kind === "split" && isBeside) {
            const bar = bounds.top - top;
            const group = new DOMRect(box.x, box.y + bar, box.width, box.height - bar);
            const [outer, distance] = nearestSide(group, x, y, (length) => length);
            if (distance <= GROUP_REACH) {
                return { kind: "side", droppable: this.group.prefix, side: side(outer) };
            }
        }

        // take a pane's sides and its middle, where that changes something
        const isOwn =
            operation.type === PANE_TYPE
                ? operation.item === entry.id
                : pane?.items.some(({ id }) => id === operation.item) === true;
        const isAlone = isOwn && (operation.type === PANE_TYPE || pane?.items.length === 1);
        if (isAlone || untrack(this.group.isSingle)) {
            return undefined;
        }

        // split the own pane at the nearest side everywhere, as its middle changes nothing
        const [near, share] = nearestSide(bounds, x, y, (length, whole) => length / whole);
        const previous = operation.target;
        const isHeld =
            previous?.kind === "side" &&
            previous.droppable === droppable &&
            previous.side === side(near);
        const isSplit = isOwn || share <= (isHeld ? SIDE_HOLD : SIDE_SHARE);

        return { kind: "side", droppable, side: isSplit ? side(near) : "middle" };
    }

    /** Make the move of a drop, settled once the owner took it. */
    #drop(operation: DragOperation, place: PanePlace | PaneWindow): Promise<void> {
        return this.group.move({
            id: operation.item,
            type: operation.type,
            place,
            isCopied: operation.effect === "copy" && operation.items.length === 0,
            items: operation.items,
        });
    }
}

/** Read the side of a box a point is nearest, and how near by a measure of its own. */
function nearestSide(
    box: DOMRect,
    x: number,
    y: number,
    measure: (length: number, whole: number) => number,
): readonly [PaneSide, number] {
    const distances: readonly (readonly [PaneSide, number])[] = [
        ["start", measure(x - box.left, box.width)],
        ["end", measure(box.right - x, box.width)],
        ["top", measure(y - box.top, box.height)],
        ["bottom", measure(box.bottom - y, box.height)],
    ];

    return distances.reduce((least, each) => (each[1] < least[1] ? each : least));
}

/** Read the place of a target. */
function placeOf(target: DragTarget, pane: string | undefined): PanePlace | undefined {
    // land among a pane's items, or beside it, or beside all
    if (target.kind !== "side") {
        return undefined;
    } else if (target.side !== "middle") {
        return pane === undefined
            ? { kind: "side", side: target.side }
            : { kind: "side", pane, side: target.side };
    }

    return pane === undefined ? undefined : { kind: "item", pane };
}

/** Name the side a drag aims at. */
function sideOf(target: DragTarget) {
    // name each side, or the pane itself
    const side = target.kind === "side" ? target.side : "middle";
    if (side === "start") {
        return t`Before the pane`;
    } else if (side === "end") {
        return t`After the pane`;
    } else if (side === "top") {
        return t`Above the pane`;
    } else if (side === "bottom") {
        return t`Below the pane`;
    }

    return t`Into the pane`;
}
