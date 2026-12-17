import { type Message, t } from "@destack/locale";
import { type Accessor, createMemo, type useLocale } from "@destack/view";
import { type DragManager, type DragTarget, Droppable } from "../drag/index.ts";
import type { TreeMove, TreeProjection } from "./projection.ts";

/** The options of a tree's rows as a place rows land in. */
export interface TreeDroppableOptions {
    /** The droppable's id, which each row's home names. */
    readonly id: string;
    /** The type of the rows it takes. */
    readonly type: string;
    /** The gaps rows land in, and their place at each depth. */
    readonly projection: TreeProjection;
    /** The scrolling element around the rows. */
    readonly element: Accessor<HTMLElement | undefined>;
    /** The width a level indents by, as a CSS length. */
    readonly indent: string;
    /** Read the gap nearest an offset from the top of the rows. */
    readonly gapAt: (offset: number) => number;
    /** Read the name of a row, which announcements call it by. */
    readonly label: (key: string) => string;
    /** Hand on a row that lands in another place. */
    readonly onMove: (move: TreeMove) => void;
}

/** A gap between a tree's rows that a dragged row lands in. */
export interface TreeGap {
    /** The index of the row after the gap. */
    readonly index: number;
    /** The depth the row lands at. */
    readonly depth: number;
}

/** The rows of a flat tree as a place rows land in: a gap by height, a depth by travel or keys. */
export class TreeDroppable {
    /** The drag manager it takes rows from. */
    readonly manager: DragManager;
    /** The gap a row drag aims at and its depth, none where the row would stay as it is. */
    readonly gap: Accessor<TreeGap | undefined>;
    /** The droppable's options. */
    readonly #options: TreeDroppableOptions;

    /** Take rows in the gaps between rows, nesting a level per indent the pointer travels. */
    constructor(
        options: TreeDroppableOptions,
        manager: DragManager,
        locale: ReturnType<typeof useLocale>,
    ) {
        // measure the rows and a level's indent at the start of each drag
        this.manager = manager;
        this.#options = options;
        const { projection } = options;
        let bounds: DOMRect | undefined;
        let indent: number | undefined;
        void new Droppable(
            {
                id: options.id,
                group: options.id,
                axis: "block",
                element: options.element,
                accepts: (draggable) => draggable.type === options.type,
                measure: () => {
                    const element = options.element();
                    bounds = element?.getBoundingClientRect();
                    indent = element === undefined ? undefined : indentOf(element, options.indent);
                },
                targetAt: (_x, y, operation) => {
                    // read the gap nearest the pointer, none inside the moved row's children
                    const element = options.element();
                    if (bounds === undefined || indent === undefined || element === undefined) {
                        return undefined;
                    }
                    const index = projection.gapOf(
                        operation.item,
                        options.gapAt(y - bounds.top + element.scrollTop),
                    );
                    if (index === undefined) {
                        return undefined;
                    }

                    // nest a level per indent the pointer travels along the text
                    const travel =
                        locale().direction === "rtl" ? -operation.offsetX : operation.offsetX;
                    const levels = Math.round(travel / indent);
                    const from = gapOf(operation.from).depth;
                    const depth = projection.depthIn(operation.item, index, from + levels);

                    return { kind: "list", droppable: options.id, index, depth };
                },
                step: (target, step) => {
                    // nest a level deeper or shallower along the text, within the gap's depths
                    const operation = this.manager.operation();
                    const gap = gapOf(target);
                    if (operation === undefined) {
                        return undefined;
                    } else if (step === "inline-start" || step === "inline-end") {
                        const nested = gap.depth + (step === "inline-end" ? 1 : -1);
                        const depth = projection.depthIn(operation.item, gap.index, nested);

                        return depth === gap.depth ? undefined : { ...gap, depth };
                    }

                    // step a gap up or down to the next place, past the moved row's children
                    const index = projection.gapBeside(
                        operation.item,
                        gap.index,
                        step === "block-start" ? -1 : 1,
                    );
                    if (index === undefined) {
                        return undefined;
                    }
                    const depth = projection.depthIn(operation.item, index, gap.depth);

                    return { ...gap, index, depth };
                },
                enter: (from) => from,
                describe: (target, operation) => {
                    // describe a gap by the row it lands under and the row after it
                    const gap = gapOf(target);
                    const move = projection.place(operation.item, gap.index, gap.depth);
                    const parent = move.parent === null ? undefined : options.label(move.parent);
                    const next = move.next === null ? undefined : options.label(move.next);

                    return { kind: "label", label: locale().render(gapMessage(parent, next)) };
                },
                drop: (operation) => {
                    // hand on a row landing in another place
                    const gap = gapOf(operation.target);
                    if (projection.isMove(operation.item, gap.index, gap.depth)) {
                        options.onMove(projection.place(operation.item, gap.index, gap.depth));
                    }
                },
            },
            manager,
        );

        // keep one gap while the pointer moves within it
        this.gap = createMemo(() => this.#gap(), {
            equals: (one, other) => one?.index === other?.index && one?.depth === other?.depth,
        });
    }

    /** Read the place a row stands in, where a drag of it starts. */
    home(key: string): DragTarget {
        // find the row among the shown rows
        const rows = this.#options.projection.rows();
        const index = rows.findIndex((row) => row.key === key);
        const row = rows[index];
        if (row === undefined) {
            throw new RangeError(`tree row '${key}' dragged while not shown`);
        } else if (row.kind === "heading") {
            throw new TypeError(`tree row '${key}' is a heading, which never moves`);
        }

        return { kind: "list", droppable: this.#options.id, index, depth: row.depth };
    }

    /** Read the gap a row drag aims at and its depth, none where the row would stay as it is. */
    #gap(): TreeGap | undefined {
        // show a gap only where the drop moves the row
        const operation = this.manager.operation();
        const target = this.manager.targetIn(this.#options.id);
        const gap = target === undefined ? undefined : gapOf(target);
        const isMove =
            operation !== undefined &&
            gap !== undefined &&
            this.#options.projection.isMove(operation.item, gap.index, gap.depth);

        return isMove ? gap : undefined;
    }
}

/** Write where a row lands: under a row, before a row, or both, or at the end. */
function gapMessage(parent: string | undefined, next: string | undefined): Message {
    if (parent !== undefined && next !== undefined) {
        return t`Under ${parent}, before ${next}`;
    } else if (parent !== undefined) {
        return t`Last under ${parent}`;
    } else if (next !== undefined) {
        return t`Before ${next}`;
    }
    // land last at the top
    else {
        return t`At the end`;
    }
}

/** Read a row drag's gap and depth, refusing any other target. */
function gapOf(target: DragTarget): DragTarget & { readonly kind: "list"; readonly depth: number } {
    if (target.kind !== "list" || target.depth === undefined) {
        throw new TypeError(`tree gap is invalid: a ${target.kind} target without a depth`);
    }

    return { ...target, depth: target.depth };
}

/** Measure the pixels a level of depth indents by, as the theme scales it. */
function indentOf(element: HTMLElement, indent: string): number {
    // lay out a probe as wide as the indent, then take it away
    const probe = document.createElement("div");
    probe.style.width = indent;
    element.append(probe);
    const width = probe.getBoundingClientRect().width;
    probe.remove();

    // refuse an indent without width, which no travel could nest by
    if (width === 0) {
        throw new RangeError("tree indent is invalid: measures no width");
    }

    return width;
}
