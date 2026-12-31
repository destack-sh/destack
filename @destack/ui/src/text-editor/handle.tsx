import { t } from "@destack/locale";
import { nth, present, Uuid } from "@destack/schema";
import { TextTable } from "@destack/object";
import * as style from "@destack/style";
import { color, radius, size, stroke, swatch } from "@destack/theme/tokens.stylex";
import {
    type Accessor,
    createEffect,
    createMemo,
    createSignal,
    createUniqueId,
    type JSX,
    onCleanup,
    Show,
    untrack,
    useActions,
    useEnvironment,
    useLocale,
} from "@destack/view";
import { openMenu } from "../action/action.ts";
import { Button } from "../button/index.ts";
import {
    DragAnnouncer,
    type DragManager,
    DragPreview,
    Draggable,
    type DragTarget,
    Droppable,
    useDragManager,
} from "../drag/index.ts";
import { Icon } from "../icon/index.ts";
import { TopLayer } from "../layer/index.ts";
import { bleed } from "../page/bleed.stylex.ts";
import { type AnchorBox, Position, PositionPopover } from "../position/index.ts";
import { mergeProperties } from "../render/index.ts";
import { type TextEditorState, useTextEditor } from "./state.ts";
import { surfaces } from "@destack/theme/surface.stylex";
import { media } from "@destack/style/media.stylex";

/** The gap between the handle and its line, in pixels. */
const GAP = 4;

/** The size of a row or column grip, which sits across the table's border, in pixels. */
const CELL_GRIP = 16;

/** The least width of a line's grip, which its icon fills. */
const LINE_GRIP = 16;

/** The thickness of a bar that adds a row or a column, short of the next line, in pixels. */
const EDGE_BAR = 12;

/** The drag item kind of an editor's lines. */
const LINE = "text-editor-line";

/** What a grip stands for: a line, a row, a column or a table edge. */
const GRIP_TARGETS = ["line", "row", "column", "bottom", "end"] as const;

/** The table edges, whose grips add a row or a column. */
const EDGES = new Set<TextEditorGripTarget>(["bottom", "end"]);

/** What a grip stands for. */
type TextEditorGripTarget = (typeof GRIP_TARGETS)[number];

/** A cell's place in its table. */
interface TextEditorCell {
    /** The row, from zero at the top. */
    readonly row: number;
    /** The column, from zero at the start. */
    readonly column: number;
}

/** The styles of an editor's handle. */
const styles = style.create({
    content: {
        // lay out only while open, as a closed popover stays hidden
        display: { default: null, ":popover-open": "flex" },
        alignItems: "center",
        gap: 0,
        inset: "auto",
        margin: 0,
        // stay on its side of the line
        marginInlineStart: 0,
        positionTryFallbacks: "none",
        padding: 0,
        borderWidth: 0,
        backgroundColor: "transparent",
        color: color.mutedForeground,
        overflow: "visible",
    },
    button: {
        borderRadius: radius[2],
        color: color.mutedForeground,
        cursor: "grab",
    },
    // fit the page's margin
    line: {
        inlineSize: `clamp(${String(LINE_GRIP)}px, ${bleed.margin} - ${String(GAP)}px, ${size[1]})`,
        minInlineSize: 0,
        padding: 0,
    },
    // a small grip on the border of a row or column, over the page
    cell: {
        blockSize: `${String(CELL_GRIP)}px`,
        inlineSize: `${String(CELL_GRIP)}px`,
        minBlockSize: 0,
        minInlineSize: 0,
        padding: 0,
        backgroundColor: surfaces.ground,
        borderStyle: "solid",
        borderWidth: stroke.border,
        borderColor: color.border,
        cursor: "default",
    },
    // a bar along a whole table edge, touching the table so the pointer crosses no gap
    bottom: {
        inlineSize: "anchor-size(width)",
        paddingBlockStart: `${String(GAP)}px`,
    },
    end: {
        blockSize: "anchor-size(height)",
        paddingInlineStart: `${String(GAP)}px`,
    },
    // fill the bar with a quiet button, tinted under the pointer
    add: {
        minInlineSize: 0,
        minBlockSize: 0,
        padding: 0,
        borderWidth: 0,
        borderRadius: radius[2],
        color: color.mutedForeground,
        backgroundColor: {
            default: color.muted,
            ":hover": { default: color.muted, [media.hover]: color.hover },
        },
    },
    addRow: {
        inlineSize: "100%",
        blockSize: `${String(EDGE_BAR)}px`,
    },
    addColumn: {
        inlineSize: `${String(EDGE_BAR)}px`,
        blockSize: "100%",
    },
    plus: {
        inlineSize: `${String(EDGE_BAR)}px`,
        blockSize: `${String(EDGE_BAR)}px`,
    },
    drop: {
        position: "fixed",
        height: stroke.ring,
        borderRadius: radius[1],
        backgroundColor: swatch.accentMark,
        pointerEvents: "none",
    },
});

/** The handle next to the pointed line. */
export class TextEditorHandleState {
    /** The editor. */
    readonly editor: TextEditorState;
    /** The index of the line, undefined while hidden. */
    readonly line: Accessor<number | undefined>;
    /** Move to another line, or hide. */
    readonly #setLine: (line: number | undefined) => void;
    /** The drags that move lines. */
    readonly manager: DragManager;
    /** The dragged line. */
    readonly draggable: Draggable;
    /** The drags that move the pointed table's rows and columns. */
    readonly tables: { readonly row: TextEditorTableDrag; readonly column: TextEditorTableDrag };
    /** The drop target between two lines. */
    readonly drop: Accessor<AnchorBox | undefined>;
    /** The identifier that names the handle's anchor. */
    readonly #id: string;
    /** The drop target's identifier. */
    readonly #lines: string;
    /** The line indexes and boxes at drag start, top to bottom. */
    #boxes: readonly { readonly index: number; readonly box: DOMRect }[];
    /** The pointed cell's row and column, undefined outside a table. */
    readonly cell: Accessor<TextEditorCell | undefined>;
    /** Move to another cell, or leave the table. */
    readonly #setCell: (cell: TextEditorCell | undefined) => void;
    /** The grips beside the line, the cell's row and above its column, once they mount. */
    readonly #popovers: Partial<Record<TextEditorGripTarget, PositionPopover>>;
    /** The space before the shown line in pixels: a list marker's or a frame's. */
    readonly inset: Accessor<number>;
    /** Measure another line's inset. */
    readonly #setInset: (inset: number) => void;

    /** Place the handle next to an editor's lines and drag them. */
    constructor(editor: TextEditorState, manager: DragManager) {
        // track the line
        const [line, setLine] = createSignal<number | undefined>(undefined, { ownedWrite: true });
        this.editor = editor;
        this.line = line;
        this.#setLine = (next) => void setLine(() => next);
        const [cell, setCell] = createSignal<TextEditorCell | undefined>(undefined, {
            ownedWrite: true,
        });
        this.cell = cell;
        this.#setCell = (next) => void setCell(() => next);
        this.#popovers = {};
        const [inset, setInset] = createSignal(0, { ownedWrite: true });
        this.inset = inset;
        this.#setInset = (next) => void setInset(next);

        // drag the line and drop it between lines
        const id = `text-editor-${createUniqueId().replaceAll(/[^\w-]/gu, "")}`;
        this.manager = manager;
        this.#id = id;
        this.#lines = `${id}-lines`;
        this.#boxes = [];
        this.draggable = new Draggable(
            {
                id: `${id}-handle`,
                type: LINE,
                kind: "move",
                label: () => this.lineElement(untrack(this.line))?.textContent?.trim() ?? "",
                element: () => editor.content(),
                home: () => ({
                    kind: "list",
                    droppable: this.#lines,
                    index: this.#position(),
                }),
            },
            manager,
        );
        void new Droppable(
            {
                id: this.#lines,
                group: this.#lines,
                axis: "block",
                element: () => editor.content(),
                accepts: (source) => source.id === this.draggable.id,
                measure: () => this.#measure(),
                targetAt: (_x, y) => this.#targetAt(y),
                step: (target, step) => this.#step(target, step),
                enter: (from) => from,
                describe: (target) => ({
                    kind: "position",
                    position: target.kind === "list" ? target.index + 1 : 1,
                    count: this.#boxes.length,
                    list: manager.locale().render(t.context("title")`the text`),
                }),
                drop: ({ from, target }) => {
                    // move the selected lines before the target line, else to the end
                    if (from.kind === "list" && target.kind === "list") {
                        const before =
                            this.#boxes[target.index]?.index ?? editor.state.current().length;
                        editor.state.moveTo(before);
                    }

                    // follow the line to its new place
                    const { state } = editor;
                    this.#setLine(state.lineIndex(state.from()));
                    this.#setCell(undefined);
                },
            },
            manager,
        );
        this.tables = {
            row: new TextEditorTableDrag(this, "row", `${id}-rows`),
            column: new TextEditorTableDrag(this, "column", `${id}-columns`),
        };
        this.drop = createMemo(() => this.#dropOf(manager.operation()?.target), {
            equals: (one, other) => Position.isSameBox(one, other),
        });
    }

    /** Set the handle element. */
    setContent(target: TextEditorGripTarget, element: HTMLElement): void {
        this.#popovers[target] = new PositionPopover(element, `${this.#id}-${target}`);
    }

    /** Move next to the line under the pointer, and stay between lines. */
    point(target: EventTarget | null): void {
        // stay on the dragged line during a drag
        if (this.manager.operation() !== undefined) {
            return;
        }
        const element = target instanceof Element ? target.closest("[data-line]") : null;
        const key = element?.getAttribute("data-line");
        const index =
            key === null || key === undefined ? undefined : this.editor.state.indexOf(key);
        if (index === undefined) {
            return;
        }

        // point at a table for a cell in it, and at the cell's row and column
        const table = TextTable.around(this.editor.state.current(), index);
        const isBorder = table !== undefined && table.index === untrack(this.line);
        this.#setLine(table?.index ?? index);

        // stay at the last cell on the table's border, where the grips are
        const cell = table?.place(index) ?? (isBorder ? untrack(this.cell) : undefined);
        this.#setCell(cell);
    }

    /** Hide when the pointer leaves the text and handle. */
    leave(target: EventTarget | null): void {
        const isHandle =
            target instanceof Node &&
            Object.values(this.#popovers).some((popover) => popover.content.contains(target));
        const isText =
            target instanceof Node && untrack(this.editor.content)?.contains(target) === true;
        if (!isHandle && !isText) {
            this.hide();
        }
    }

    /** Hide while a person types, until the pointer moves. */
    hide(): void {
        this.#setLine(undefined);
        this.#setCell(undefined);
    }

    /** Select what a grip stands for: the line as a block, or the cell's row or column. */
    press(target: TextEditorGripTarget, isExtending: boolean): void {
        // skip a hidden handle and the table edges
        const state = this.editor.state;
        const index = untrack(this.line);
        const cell = untrack(this.cell);
        if (index === undefined || EDGES.has(target)) {
            return;
        }

        // select the line, extend the selected blocks to it, or keep those it is in
        const lines = state.current();
        const key = lines[index]?.key;
        const isSelected = key !== undefined && untrack(this.editor.selectedKeys).has(key);
        const { anchor, kind } = state.selected();
        if (target === "line" && isExtending && kind === "blocks") {
            state.selectBlocks(state.lineIndex(anchor), index);
        } else if (target === "line" && !isSelected) {
            state.selectBlocks(index, index);
        }
        // select the cells of the row or column
        else if (target !== "line" && cell !== undefined) {
            const table = present(TextTable.around(lines, index), "the pointed table");
            const isRow = target === "row";
            const first = isRow ? table.cell(cell.row, 0) : table.cell(0, cell.column);
            const last = isRow
                ? table.cell(cell.row, table.value.columns.length - 1)
                : table.cell(table.rows.length - 1, cell.column);
            const start = state.start(nth(lines, present(first, "the first cell")));
            state.select(start, state.end(present(last, "the last cell")));
        }
    }

    /** Add a row or a column at the pointed table's edge. */
    add(edge: "bottom" | "end", column: string): void {
        // select the last cell
        const state = this.editor.state;
        const index = untrack(this.line);
        const lines = state.current();
        const table = index === undefined ? undefined : TextTable.around(lines, index);
        if (table === undefined) {
            return;
        }
        const last = table.cell(table.rows.length - 1, table.value.columns.length - 1);
        state.select(state.start(nth(lines, present(last, "the last cell"))));

        // add the row or column after it
        if (edge === "bottom") {
            table.addRow("after", state);
        } else {
            table.addColumn("after", column, state);
        }
    }

    /** Read the element a grip stands beside: the line, the cell's row, or its column's top. */
    element(target: TextEditorGripTarget): HTMLElement | undefined {
        // read the line, else the pointed cell's row or its column's first cell
        const index = untrack(this.line);
        const cell = untrack(this.cell);
        const lines = this.editor.state.current();
        const table = index === undefined ? undefined : TextTable.around(lines, index);
        const line = this.lineElement(index);

        // stand beside a list item's marker or checkbox, else beside the line
        if (target === "line") {
            return line?.closest<HTMLElement>("li") ?? line;
        }
        // stand nowhere outside a table
        else if (table === undefined || cell === undefined) {
            return undefined;
        }
        // stand beside the table
        else if (EDGES.has(target)) {
            return this.lineElement(table.index)?.querySelector("table") ?? undefined;
        }
        // stand beside the row
        else if (target === "row") {
            return this.lineElement(table.rows[cell.row]?.index);
        }

        return this.lineElement(table.cell(0, cell.column))?.closest("td, th") ?? undefined;
    }

    /** Read a line element by index. */
    lineElement(index: number | undefined): HTMLElement | undefined {
        const key = index === undefined ? undefined : this.editor.state.current()[index]?.key;

        return key === undefined
            ? undefined
            : (untrack(this.editor.content)?.querySelector<HTMLElement>(
                  `[data-line="${CSS.escape(key)}"]`,
              ) ?? undefined);
    }

    /** Read the line elements, top to bottom. */
    #elements(): HTMLElement[] {
        return [
            ...(untrack(this.editor.content)?.querySelectorAll<HTMLElement>("[data-line]") ?? []),
        ];
    }

    /** Read a line element's index, failing for an element of another text. */
    #indexOf(element: HTMLElement): number {
        const key = element.dataset["line"] ?? "";

        return present(this.editor.state.indexOf(key), `the line '${key}'`);
    }

    /** Read the shown line's position among the line elements. */
    #position(): number {
        // find the element of the shown line
        const index = untrack(this.line);
        const position = this.#elements().findIndex((element) => this.#indexOf(element) === index);
        if (position === -1) {
            throw new RangeError("the dragged line is invalid: the text does not show it");
        }

        return position;
    }

    /** Read the dragged block's, row's or column's element, for its preview. */
    lifted(): HTMLElement | undefined {
        // show a dragged row or column, else the block with its marker
        const dragged = untrack(this.manager.operation)?.draggable;
        const table = Object.values(this.tables).find((each) => each.draggable.id === dragged);

        return table === undefined ? this.element("line") : table.lifted();
    }

    /** Measure the lines at drag start or scroll. */
    #measure(): void {
        this.#boxes = this.#elements().map((element) => ({
            index: this.#indexOf(element),
            box: element.getBoundingClientRect(),
        }));
    }

    /** Target the first line whose middle is below a point, else the end. */
    #targetAt(y: number): DragTarget {
        const index = this.#boxes.findIndex(({ box }) => y < box.top + box.height / 2);

        return {
            kind: "list",
            droppable: this.#lines,
            index: index === -1 ? this.#boxes.length : index,
        };
    }

    /** Move a target one line up or down. */
    #step(target: DragTarget, step: string): DragTarget | undefined {
        // move within the lines
        if (target.kind !== "list" || (step !== "block-start" && step !== "block-end")) {
            return undefined;
        }
        const index = target.index + (step === "block-start" ? -1 : 1);

        return index < 0 || index > this.#boxes.length ? undefined : { ...target, index };
    }

    /** Draw a target: above its line, or below the last. */
    #dropOf(target: DragTarget | undefined): AnchorBox | undefined {
        // skip a target outside the lines
        const content = untrack(this.editor.content);
        if (target?.kind !== "list" || target.droppable !== this.#lines || content === undefined) {
            return undefined;
        }

        // draw between the lines, across the block the drop lands next to
        const after = this.#boxes[target.index];
        const before = this.#boxes[target.index - 1];
        const y = after === undefined ? (before?.box.bottom ?? 0) : after.box.top;
        const beside = after ?? before;

        // span the block from its marker, else the text
        const line = this.lineElement(beside?.index);
        const block = (line?.closest("li") ?? line ?? content).getBoundingClientRect();
        const end = (line ?? content).getBoundingClientRect().right;

        return { x: block.left, y: y - 1, width: end - block.left, height: 2 };
    }

    /** Show each grip beside what it stands for, else hide it; hide all when not shown. */
    sync(isShown = true): void {
        // measure the space before the shown line
        const line = isShown ? this.element("line") : undefined;
        this.#setInset(line === undefined ? 0 : insetOf(line));

        // show each grip beside its anchor
        for (const target of GRIP_TARGETS) {
            const popover = this.#popovers[target];
            const element = isShown ? this.element(target) : undefined;
            if (element !== undefined) {
                popover?.show(element, () => untrack(this.line) !== undefined);
            } else {
                popover?.hide();
            }
        }
    }
}

/** A drag that moves a table's row or column between the others. */
class TextEditorTableDrag {
    /** The dragged row or column. */
    readonly draggable: Draggable;
    /** The drop line between two rows or columns. */
    readonly drop: Accessor<AnchorBox | undefined>;
    /** Whether it moves rows or columns. */
    readonly #axis: "row" | "column";
    /** The handle pointing at the table. */
    readonly #handle: TextEditorHandleState;
    /** The droppable's identifier. */
    readonly #id: string;
    /** The table and the boxes of its rows or columns at drag start. */
    #measured: { readonly table: TextTable; readonly boxes: readonly DOMRect[] } | undefined;

    /** Drag the pointed table's rows or columns. */
    constructor(handle: TextEditorHandleState, axis: "row" | "column", id: string) {
        // drag the pointed row or column from its place
        const manager = handle.manager;
        this.#axis = axis;
        this.#handle = handle;
        this.#id = id;
        this.#measured = undefined;
        this.draggable = new Draggable(
            {
                id: `${id}-handle`,
                type: `text-editor-${axis}`,
                kind: "move",
                label: () => this.lifted()?.textContent?.trim() ?? "",
                element: () => handle.editor.content(),
                home: () => ({ kind: "list", droppable: id, index: this.#place() }),
            },
            manager,
        );

        // drop it between the others
        const isRow = axis === "row";
        void new Droppable(
            {
                id,
                group: id,
                axis: isRow ? "block" : "inline",
                element: () => handle.editor.content(),
                accepts: (source) => source.id === this.draggable.id,
                measure: () => this.#measure(),
                targetAt: (x, y) => this.#targetAt(isRow ? y : x),
                step: (target, step) => this.#step(target, step),
                enter: (from) => from,
                describe: (target) => ({
                    kind: "position",
                    position: target.kind === "list" ? target.index + 1 : 1,
                    count: this.#measured?.boxes.length ?? 0,
                    list: manager.locale().render(t.context("title")`the table`),
                }),
                drop: ({ from, target }) => {
                    // move the row or column before the target, else past the last
                    const table = this.#measured?.table;
                    if (from.kind === "list" && target.kind === "list" && table !== undefined) {
                        const state = handle.editor.state;
                        if (isRow) {
                            table.moveRow(from.index, target.index, state);
                        } else {
                            table.moveColumn(from.index, target.index, state);
                        }
                    }

                    // hide the grips until the pointer moves
                    handle.hide();
                },
            },
            manager,
        );
        this.drop = createMemo(() => this.#dropOf(manager.operation()?.target), {
            equals: (one, other) => Position.isSameBox(one, other),
        });
    }

    /** Read the dragged row's line, or the column's first cell, for its preview. */
    lifted(): HTMLElement | undefined {
        // read the pointed table and cell
        const table = this.#table();
        const cell = untrack(this.#handle.cell);
        if (table === undefined || cell === undefined) {
            return undefined;
        }

        return this.#axis === "row"
            ? this.#handle.lineElement(table.rows[cell.row]?.index)
            : this.#cellElement(table, cell.column);
    }

    /** Read the table the handle points at. */
    #table(): TextTable | undefined {
        const index = untrack(this.#handle.line);

        return index === undefined
            ? undefined
            : TextTable.around(this.#handle.editor.state.current(), index);
    }

    /** Read a column's first cell element. */
    #cellElement(table: TextTable, column: number): HTMLElement | undefined {
        return this.#handle.lineElement(table.cell(0, column))?.closest("td, th") ?? undefined;
    }

    /** Read the pointed row's or column's place. */
    #place(): number {
        const cell = present(untrack(this.#handle.cell), "the pointed cell");

        return this.#axis === "row" ? cell.row : cell.column;
    }

    /** Measure the rows or the columns at drag start or scroll. */
    #measure(): void {
        // measure the rows' lines, or each column's first cell
        const table = present(this.#table(), "the pointed table");
        const elements =
            this.#axis === "row"
                ? table.rows.map((row) => this.#handle.lineElement(row.index))
                : table.value.columns.map((_, column) => this.#cellElement(table, column));
        const boxes = elements.map((element) =>
            present(element, `a ${this.#axis} of the table`).getBoundingClientRect(),
        );
        this.#measured = { table, boxes };
    }

    /** Target the first row or column whose middle is past a point, else the end. */
    #targetAt(at: number): DragTarget {
        // compare along the axis
        const boxes = this.#measured?.boxes ?? [];
        const isRow = this.#axis === "row";
        const index = boxes.findIndex((box) =>
            isRow ? at < box.top + box.height / 2 : at < box.left + box.width / 2,
        );

        return { kind: "list", droppable: this.#id, index: index === -1 ? boxes.length : index };
    }

    /** Move a target one row or column along its axis. */
    #step(target: DragTarget, step: string): DragTarget | undefined {
        // move within the rows or columns
        const isRow = this.#axis === "row";
        const back = isRow ? "block-start" : "inline-start";
        const forward = isRow ? "block-end" : "inline-end";
        if (target.kind !== "list" || (step !== back && step !== forward)) {
            return undefined;
        }
        const index = target.index + (step === back ? -1 : 1);
        const count = this.#measured?.boxes.length ?? 0;

        return index < 0 || index > count ? undefined : { ...target, index };
    }

    /** Draw a target: a line before its row or column, or after the last. */
    #dropOf(target: DragTarget | undefined): AnchorBox | undefined {
        // skip a target elsewhere
        const measured = this.#measured;
        if (target?.kind !== "list" || target.droppable !== this.#id || measured === undefined) {
            return undefined;
        }

        // read the table's box and the boxes around the target
        const table = this.#handle.lineElement(measured.table.index)?.querySelector("table");
        const around = table?.getBoundingClientRect();
        const after = measured.boxes[target.index];
        const before = measured.boxes[target.index - 1];

        // draw nothing without the table
        if (around === undefined) {
            return undefined;
        }
        // draw across the table above the target row
        else if (this.#axis === "row") {
            const y = after === undefined ? (before?.bottom ?? around.top) : after.top;

            return { x: around.left, y: y - 1, width: around.width, height: 2 };
        }
        // draw down the table before the target column
        else {
            const x = after === undefined ? (before?.right ?? around.left) : after.left;

            return { x: x - 1, y: around.top, width: 2, height: around.height };
        }
    }
}

/** Render the grips of the pointed line and cell until the text ends. */
export function TextEditorHandle(): JSX.Element {
    const editor = useTextEditor();

    return (
        <Show when={!editor.isEnded()}>
            <TextEditorGrips />
        </Show>
    );
}

/** Render the grips beside the pointed line, and beside the pointed cell's row and column. */
function TextEditorGrips(): JSX.Element {
    // follow the pointed line and hide while typing
    const editor = useTextEditor();
    const drags = useDragManager();
    const locale = useLocale();
    const handle = new TextEditorHandleState(editor, drags.manager);
    createEffect(
        () => [handle.line(), handle.cell(), editor.lines()],
        () => handle.sync(),
    );
    onCleanup(() => handle.sync(false));
    createEffect(editor.content, (element) => {
        if (element === undefined) {
            return undefined;
        }
        const stopping = new AbortController();
        const { signal } = stopping;
        // leave the grips still while a press selects
        element.addEventListener(
            "pointermove",
            (event) => event.buttons === 0 && handle.point(event.target),
            { signal, passive: true },
        );

        // follow the tapped line too, as a finger moves no pointer before it taps
        element.addEventListener("pointerdown", (event) => handle.point(event.target), {
            signal,
            passive: true,
        });

        // hide as a mouse or pen leaves, and leave the tapped line shown as a finger lifts
        element.addEventListener(
            "pointerleave",
            (event) => event.pointerType !== "touch" && handle.leave(event.relatedTarget),
            { signal },
        );
        element.addEventListener("keydown", () => handle.hide(), { signal });

        return () => stopping.abort();
    });

    return (
        <>
            {/* Grips beside the line, beside the cell's row, and above its column */}
            <TextEditorGrip
                state={handle}
                target="line"
                label={locale().render(t.context("action")`Open block menu`)}
            />
            <TextEditorGrip
                state={handle}
                target="row"
                label={locale().render(t.context("action")`Open row menu`)}
            />
            <TextEditorGrip
                state={handle}
                target="column"
                label={locale().render(t.context("action")`Open column menu`)}
            />
            <TextEditorTableAdd
                state={handle}
                edge="bottom"
                label={locale().render(t.context("action")`Add row`)}
            />
            <TextEditorTableAdd
                state={handle}
                edge="end"
                label={locale().render(t.context("action")`Add column`)}
            />

            {/* Drop targets and preview */}
            <Show when={handle.drop() ?? handle.tables.row.drop() ?? handle.tables.column.drop()}>
                {(box) => (
                    <div
                        aria-hidden="true"
                        data-slot="text-editor-drop"
                        {...style.attrs(styles.drop, Position.box(box()))}
                    />
                )}
            </Show>
            <DragPreview manager={drags.manager} element={() => handle.lifted()} />
            <Show when={!drags.isShared}>
                <DragAnnouncer manager={drags.manager} />
            </Show>
        </>
    );
}

/** Render a grip: a press selects, a drag moves lines, and a click opens the menu. */
function TextEditorGrip(properties: {
    /** The handle. */
    readonly state: TextEditorHandleState;
    /** What it stands for. */
    readonly target: TextEditorGripTarget;
    /** The accessible label. */
    readonly label: string;
}): JSX.Element {
    // stand beside the line or row, or above the column
    const { scheduler } = useEnvironment();
    const actions = useActions();
    const { state: handle, target } = properties;
    const side = target === "column" ? "top" : "left";
    const press = (event: PointerEvent | MouseEvent) => handle.press(target, event.shiftKey);
    const draggable = () =>
        target === "row" || target === "column"
            ? handle.tables[target].draggable
            : handle.draggable;

    return (
        <div
            popover="manual"
            data-slot="text-editor-handle"
            data-target={target}
            ref={(element: HTMLElement) => {
                TopLayer.of(element).watch(element, scheduler);
                handle.setContent(target, element);
            }}
            onPointerLeave={(event) => handle.leave(event.relatedTarget)}
            {...style.attrs(
                ...Position.beside(side, target === "column" ? "center" : "start"),
                Position.offset(side, target === "line" ? GAP + handle.inset() : -CELL_GRIP / 2),
                styles.content,
            )}
        >
            <Button
                size="sm"
                variant="ghost"
                isIconOnly
                aria-haspopup="menu"
                aria-label={properties.label}
                {...mergeProperties(draggable().pointerAttributes(), { onPointerDown: press })}
                onClick={(event) => {
                    // select it, extend the selection on Shift, else open the menu at the grip
                    press(event);
                    if (!event.shiftKey) {
                        void actions.run(openMenu, event.currentTarget).catch(reportError);
                    }
                }}
                xstyle={[styles.button, target === "line" ? styles.line : styles.cell]}
            >
                <Icon icon={target === "column" ? "grip" : "grip-vertical"} />
            </Button>
        </div>
    );
}

/** Render the button at a table edge that adds a row or a column. */
function TextEditorTableAdd(properties: {
    /** The handle. */
    readonly state: TextEditorHandleState;
    /** The edge. */
    readonly edge: "bottom" | "end";
    /** The accessible label. */
    readonly label: string;
}): JSX.Element {
    // center it on its edge
    const { scheduler, random } = useEnvironment();
    const { state: handle, edge } = properties;
    const side = edge === "bottom" ? "bottom" : "right";

    return (
        <div
            popover="manual"
            data-slot="text-editor-table-add"
            data-target={edge}
            ref={(element: HTMLElement) => {
                TopLayer.of(element).watch(element, scheduler);
                handle.setContent(edge, element);
            }}
            onPointerLeave={(event) => handle.leave(event.relatedTarget)}
            {...style.attrs(
                ...Position.beside(side, "center"),
                Position.offset(side, 0),
                styles.content,
                edge === "bottom" ? styles.bottom : styles.end,
            )}
        >
            <Button
                size="sm"
                variant="ghost"
                isIconOnly
                aria-label={properties.label}
                onClick={() => handle.add(edge, Uuid.v4(random))}
                xstyle={[styles.add, edge === "bottom" ? styles.addRow : styles.addColumn]}
            >
                <Icon icon="plus" xstyle={styles.plus} />
            </Button>
        </div>
    );
}

/** Measure the space before a line: a list item's marker, or a frame's start. */
function insetOf(line: HTMLElement): number {
    // read the list around an item, else the frame around a line
    const view = line.ownerDocument.defaultView;
    const isItem = line.tagName === "LI";
    const around = isItem ? line.parentElement : line.closest<HTMLElement>("[data-framed]");
    if (around === null || view === null) {
        return 0;
    }

    // measure from the block's inline start to the line's
    const { listStyleType, direction } = view.getComputedStyle(line);
    const box = line.getBoundingClientRect();
    const outer = around.getBoundingClientRect();
    const inset = direction === "rtl" ? outer.right - box.right : box.left - outer.left;

    return isItem && listStyleType === "none" ? 0 : inset;
}
