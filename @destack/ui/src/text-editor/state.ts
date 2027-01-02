import {
    TextBlock,
    type TextContent,
    type TextLine,
    type TextBuffer,
    type TextRope,
    TextNode,
    type TextSpan,
    TextRange,
    TextState,
    Transfer,
} from "@destack/object";
import { TaskGroup } from "@destack/environment";
import { Markdown, Mention } from "@destack/object/markdown";
import type { Shell } from "@destack/view/frame";
import { canonicalize, nth, present, schema } from "@destack/schema";
import type { ObjectReference } from "@destack/sync";
import type { Direction } from "@destack/locale";
import {
    type Accessor,
    createContext,
    createMemo,
    createSignal,
    onCleanup,
    untrack,
    useContext,
    useActions,
} from "@destack/view";
import type { TextEditorBlock } from "./block.tsx";
import type { TextEditorMark } from "./mark.tsx";
import type { TextEditorBubbleState } from "./bubble.tsx";
import { type AnchorBox, Position, Scroll } from "../position/index.ts";
import { Html } from "./html.ts";
import type { TypeaheadState } from "../list-box/index.ts";

/** No line keys, for a text selection. */
const NO_KEYS: ReadonlySet<string> = new Set();

/** The clipboard type of the editor's blocks, with nodes, marks and inline nodes. */
const BLOCKS_TYPE = "application/x-destack-text";

/** The blocks in the editor's clipboard type. */
const Blocks = schema.array(TextBlock);

/** The highlight the theme's style sheet paints previews with. */
const PREVIEW = "destack-preview";

/** A web address. */
const ADDRESS = /^https?:\/\/\S+$/u;

/** A text in an editor: its lines, blocks and selection, and the verbs on them. */
export class TextEditorState {
    /** The text it edits. */
    readonly text: TextBuffer;
    /** The text, after each change and at once after each local edit. */
    readonly rope: Accessor<TextRope>;
    /** The text's state. */
    readonly state: TextState;
    /** The lines in order. */
    readonly lines: Accessor<readonly TextLine[]>;
    /** The nested blocks. */
    readonly blocks: Accessor<readonly TextBlock[]>;
    /** The selection. */
    readonly selection: Accessor<TextRange<number>>;
    /** The selection's edges as anchors. */
    readonly edges: Accessor<TextRange>;
    /** The first and last lines selected as blocks, undefined otherwise. */
    readonly selectedLines: Accessor<{ readonly first: number; readonly last: number } | undefined>;
    /** The keys of lines selected as blocks or cells. */
    readonly selectedKeys: Accessor<ReadonlySet<string>>;
    /** The block kinds the editor offers, those the schema allows. */
    readonly kinds: readonly TextEditorBlock[];
    /** The marks the editor offers, those the schema allows. */
    readonly marks: readonly TextEditorMark[];
    /** The keys of open toggles. */
    readonly opened: Accessor<ReadonlySet<string>>;
    /** Whether the text or its page accepts no more edits. */
    readonly isEnded: Accessor<boolean>;
    /** The content element, undefined before it mounts. */
    readonly content: Accessor<HTMLElement | undefined>;
    /** Set the content element. */
    readonly setContent: (element: HTMLElement) => void;
    /** Signal a change in the open toggles. */
    readonly #setOpened: (opened: ReadonlySet<string>) => void;
    /** The open toggles, updated before the signal. */
    #opened: ReadonlySet<string>;
    /** The bubble, undefined without one. */
    #bubble: TextEditorBubbleState | undefined;
    /** The menus, such as blocks after a slash and mentions after an at sign. */
    readonly #menus: Set<{
        readonly state: TypeaheadState;
        readonly direction: () => Direction;
    }>;

    /** Edit a text field of words or code with block kinds and marks, the caret at the start. */
    constructor(
        text: TextBuffer,
        offered: {
            /** The block kinds to offer where the schema allows them. */
            readonly kinds: readonly TextEditorBlock[];
            /** The marks to offer where the schema allows them. */
            readonly marks: readonly TextEditorMark[];
        },
        lineContent: TextContent = "text",
    ) {
        // track each placed selection, and the toggles
        const [placed, setPlaced] = createSignal<unknown>(undefined, {
            ownedWrite: true,
            equals: false,
        });
        const [content, setContent] = createSignal<HTMLElement | undefined>(undefined, {
            ownedWrite: true,
        });
        const [opened, setOpened] = createSignal<ReadonlySet<string>>(new Set(), {
            ownedWrite: true,
        });
        this.setContent = (element) => void setContent(element);
        this.opened = opened;
        this.#setOpened = (next) => void setOpened(next);
        this.#opened = new Set();
        this.#menus = new Set();
        this.#bubble = undefined;
        this.text = text;
        const actions = useActions();
        this.state = new TextState(text, lineContent, (selection, edit) =>
            actions.select(selection, edit),
        );

        // offer the kinds and marks the schema allows, and their types to the state
        this.kinds = offered.kinds.filter((each) => this.allows(each));
        this.marks = offered.marks.filter((each) => this.allows(each));
        const types = [
            ...this.kinds.flatMap((each) =>
                each.spans.flatMap((span) => ("node" in span ? [span.node.type] : [])),
            ),
            ...this.marks.map((each) => each.type.name),
        ];
        this.state.offer(new Set(types));

        // follow the end of the text's edits, or of the page's
        const stopping = new AbortController();
        const [isEnded, setEnded] = createSignal(text.end.aborted, { ownedWrite: true });
        text.end.addEventListener("abort", () => setEnded(true), { signal: stopping.signal });
        this.isEnded = () => isEnded() || actions.isEnded();

        // read the text again after each change, and at once after each local edit
        const [changed, setChanged] = createSignal<unknown>(undefined, {
            ownedWrite: true,
            equals: false,
        });
        onCleanup(() => stopping.abort());
        TaskGroup.detached(stopping.signal).run(async (signal) => {
            for await (const rope of text.watch(signal)) {
                setChanged(rope);
            }
        });
        this.rope = createMemo(() => {
            changed();

            return text.read();
        });

        // show each new selection, and focus the text when undo or redo restores one
        this.state.listen((change) => {
            if (change === "edit") {
                setChanged(undefined);
            } else {
                setPlaced(undefined);
            }
            if (change === "restore") {
                this.focus();
            }
        });
        this.content = content;

        // derive the lines and blocks
        this.lines = createMemo(() => this.state.read(this.rope()).lines);
        this.blocks = createMemo(() => this.state.nest(this.lines()));

        // derive the selection's edges, which the text moves too
        this.edges = createMemo(
            () => {
                this.rope();
                placed();

                return this.state.edges;
            },
            {
                equals: (left, right) =>
                    left.anchor === right.anchor &&
                    left.head === right.head &&
                    left.kind === right.kind,
            },
        );

        // derive the selection's offsets from its edges
        this.selection = createMemo(
            () => {
                this.rope();
                this.edges();

                return this.state.selected();
            },
            { equals: (left, right) => TextRange.isSame(left, right) },
        );

        // derive the selected blocks and cells
        this.selectedLines = createMemo(
            () => {
                const { anchor, head, kind } = this.selection();

                return kind === "blocks"
                    ? {
                          first: this.state.lineIndex(Math.min(anchor, head)),
                          last: this.state.lineIndex(Math.max(anchor, head)),
                      }
                    : undefined;
            },
            {
                equals: (left, right) => left?.first === right?.first && left?.last === right?.last,
            },
        );
        this.selectedKeys = createMemo(
            () => {
                // read the selection and the text it is in
                const selection = this.selection();
                this.rope();

                return selection.kind === "text"
                    ? NO_KEYS
                    : new Set(this.state.covered(selection).map(({ key }) => key));
            },
            {
                equals: (left, right) =>
                    left.size === right.size && [...left].every((key) => right.has(key)),
            },
        );
    }

    // ================================================================================
    // Kinds, marks and menus
    // ================================================================================

    /** Report whether the schema allows a block kind or mark. */
    allows(part: TextEditorBlock | TextEditorMark): boolean {
        return "spans" in part
            ? part.spans.every(
                  (span) => "text" in span || this.text.schema.nodes.has(span.node.type),
              )
            : this.text.schema.marks.has(part.type.name);
    }

    /** Show a menu until it unmounts. */
    menu(typeahead: TypeaheadState, direction: () => Direction): void {
        const menu = { state: typeahead, direction };
        this.#menus.add(menu);
        onCleanup(() => this.#menus.delete(menu));
    }

    /** Show a bubble until it unmounts. */
    bubble(editor: TextEditorBubbleState): void {
        this.#bubble = editor;
        onCleanup(() => {
            if (this.#bubble === editor) {
                this.#bubble = undefined;
            }
        });
    }

    /** Report whether its first line is an empty paragraph. */
    isFirstLineEmpty(): boolean {
        // read the first line and its text
        const first = this.state.current()[0];

        return (
            first !== undefined &&
            first.type === "paragraph" &&
            this.state.start(first) === this.state.end(0)
        );
    }

    /** Report whether the selection can get a link. */
    isLinkable(): boolean {
        const isText = this.state.selected().kind === "text";

        return isText && this.state.from() !== this.state.to() && this.#bubble !== undefined;
    }

    /** Ask for a link in the bubble over the selection. */
    link(): void {
        if (this.isLinkable()) {
            this.#bubble?.link();
        }
    }

    /** Report whether a toggle is open. */
    isOpen(block: Pick<TextBlock, "key">): boolean {
        return this.opened().has(block.key);
    }

    /** Split the line at the selection, as Enter does, opening the blocks it splits into. */
    split(): void {
        const opened = this.state.split();
        if (opened !== undefined) {
            this.open(opened, true);
        }
    }

    /** Open or close a toggle. */
    open(block: Pick<TextBlock, "key">, isOpen: boolean): void {
        // update the toggles, then signal
        const next = new Set(this.#opened);
        if (isOpen) {
            next.add(block.key);
        } else {
            next.delete(block.key);
        }
        this.#opened = next;
        this.#setOpened(next);
    }

    // ================================================================================
    // Focus and keys
    // ================================================================================

    /** Focus the text and show the selection. */
    focus(): void {
        // focus the content, then select
        const element = untrack(this.content);
        if (element === undefined) {
            return;
        }
        element.focus({ preventScroll: true });
        const { anchor, head } = this.state.selected();
        const start = this.pointAt(element, anchor);
        const end = this.pointAt(element, head);
        element.ownerDocument
            .getSelection()
            ?.setBaseAndExtent(start.node, start.offset, end.node, end.offset);
    }

    /** Close the menus. */
    close(): void {
        for (const { state } of this.#menus) {
            state.close();
        }
    }

    /** Handle a key in an open menu or on selected blocks or cells, and report whether it did. */
    press(event: KeyboardEvent): boolean {
        // steer an open menu first
        const isMenu = [...this.#menus].some(({ state, direction }) =>
            state.press(event, direction()),
        );
        if (isMenu || event.isComposing) {
            return isMenu;
        }

        // select blocks on Escape where there are kinds, else steer the selected blocks or cells
        const { anchor, head, kind } = this.state.selected();
        const lines = { anchor: this.state.lineIndex(anchor), head: this.state.lineIndex(head) };
        const selected = untrack(this.selectedLines);
        const isShifted = event.shiftKey;
        const isPlain = !event.altKey && !event.ctrlKey && !event.metaKey;
        let isTaken = isPlain;
        const isCaret = kind === "text" && isPlain && !isShifted && anchor === head;
        const onto = isCaret ? this.#stepsOnto(event.key, head) : undefined;
        if (event.key === "Escape" && kind !== "blocks" && isPlain && this.kinds.length > 0) {
            this.state.selectBlocks(lines.anchor, lines.head);
        }
        // clear the selected cells
        else if (
            kind === "cells" &&
            isPlain &&
            (event.key === "Backspace" || event.key === "Delete")
        ) {
            this.state.erase("backward");
        }
        // extend the cell selection with Shift and an arrow
        else if (isShifted && isPlain && this.state.stretch(event.key, kind)) {
            isTaken = true;
        }
        // go into the next column, or select a block without text, as no caret fits in it
        else if (onto !== undefined) {
            const line = nth(this.state.current(), onto);
            if (this.state.contentOf(line) === "none") {
                this.state.selectBlocks(onto, onto);
            } else {
                const isUp = event.key === "ArrowUp";
                this.state.select(isUp ? this.state.end(onto) : this.state.start(line));
            }
        } else if (selected === undefined || !isPlain) {
            isTaken = false;
        }
        // go back to the text after the blocks
        else if (event.key === "Escape" || event.key === "Enter") {
            this.state.select(this.state.end(selected.last));
        }
        // move or extend the block selection by a line
        else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
            const by = event.key === "ArrowUp" ? -1 : 1;
            const next = clamp(
                (isShifted ? lines.head : by === -1 ? selected.first : selected.last) + by,
                this.state.current().length - 1,
            );
            const edge = this.state.pastLayout(next, by);
            this.state.selectBlocks(isShifted ? lines.anchor : edge, edge);
            this.reveal();
        }
        // remove the blocks
        else if (event.key === "Backspace" || event.key === "Delete") {
            this.state.remove();
        } else {
            isTaken = false;
        }

        // stop the key here when blocks or cells used it
        if (isTaken) {
            event.preventDefault();
        }

        return isTaken;
    }

    /** Find the line in a column or without text an arrow steps onto from the caret's edge row. */
    #stepsOnto(key: string, head: number): number | undefined {
        // take the line above or below the caret's
        const by = key === "ArrowUp" ? -1 : key === "ArrowDown" ? 1 : 0;
        const index = this.state.lineIndex(head);
        const next = by === 0 ? undefined : this.state.current()[index + by];
        if (next === undefined || this.state.contentOf(next) !== "none") {
            return undefined;
        }

        // step only from the row at the line's edge, as other rows move within the line
        const line = nth(this.state.current(), index);
        const edge = by === -1 ? this.state.start(line) : this.state.end(index);
        const top = this.box(head, head)?.y;
        const isEdge = top !== undefined && top === this.box(edge, edge)?.y;

        return isEdge && by !== 0 ? this.state.pastLayout(index + by, by) : undefined;
    }

    /** List the keys of the lines actions act on: the selected ones, else the caret's line. */
    items(): string[] {
        const selected = this.selectedKeys();

        return selected.size > 0 ? [...selected] : [this.state.lineAt(this.state.from()).key];
    }

    /** Report whether a block kind turns lines into it: a single block line with content. */
    isTurnable(block: TextEditorBlock): boolean {
        const [line, ...rest] = this.text.schema.split(block.spans);
        const isInline = block.spans.every(
            (span) => !("node" in span) || !TextNode.isBlock(span.node),
        );

        return (
            line !== undefined &&
            rest.length === 0 &&
            !isInline &&
            this.state.contentOf(line) !== "none"
        );
    }

    /** Find the offered block kind of the line at the caret, undefined for another. */
    kind(): TextEditorBlock | undefined {
        // read the line and compare it to each kind's single line
        this.lines();
        const line = this.state.lineAt(this.state.from());

        return this.kinds.find((block) => {
            const [only, ...rest] = this.text.schema.split(block.spans);

            return (
                only !== undefined &&
                rest.length === 0 &&
                only.type === line.type &&
                canonicalize(only.value) === canonicalize(line.value)
            );
        });
    }

    /** Toggle a mark, put inline nodes, turn lines into a block kind, or insert a larger kind. */
    apply(part: Pick<TextEditorBlock, "spans"> | TextEditorMark): void {
        // read the kind's lines, and whether it is inline nodes alone
        const [line, ...rest] = "spans" in part ? this.text.schema.split(part.spans) : [];
        const isInline =
            "spans" in part &&
            part.spans.every((span) => !("node" in span) || !TextNode.isBlock(span.node));

        // toggle a mark
        if (!("spans" in part)) {
            this.state.toggle(part.type);
        }
        // put inline nodes at the caret
        else if (isInline) {
            this.state.insert(part.spans);
        }
        // turn the lines into a single-line kind
        else if (line !== undefined && rest.length === 0) {
            this.state.turn(line);
        }
        // insert the lines of a larger kind
        else {
            this.state.insert(part.spans);
        }
    }

    // ================================================================================
    // Clipboard
    // ================================================================================

    /** Copy the selection: cells as a grid, else blocks, HTML and Markdown. */
    copy(transfer: Pick<DataTransfer, "setData">): boolean {
        // skip an empty selection
        const { kind } = this.state.selected();
        const from = this.state.from();
        const to = this.state.to();
        if (from === to) {
            return false;
        }

        // copy cells as tab-separated rows
        const table = this.state.table();
        if (kind === "cells" && table !== undefined) {
            const grid = table.grid(this.state);
            transfer.setData("text/plain", grid.map((cells) => cells.join("\t")).join("\n"));

            return true;
        }

        // copy the selection as blocks, text within a line as its characters too
        const blocks = this.state.copy();
        const isText = kind === "text" && this.state.lineIndex(from) === this.state.lineIndex(to);

        // write each format, with Markdown as plain text
        const plain = isText ? this.state.characters(from, to).replaceAll("￼", "") : undefined;
        transfer.setData(BLOCKS_TYPE, JSON.stringify(blocks));
        transfer.setData("text/html", Html.stringify(blocks));
        transfer.setData("text/plain", plain ?? Markdown.stringify(blocks));

        return true;
    }

    /** Paste over the selection: cells, blocks, HTML or text, with objects as mentions. */
    paste(transfer: Pick<DataTransfer, "getData">, shell: Pick<Shell, "object"> | null): void {
        // read each format
        const copied = transfer.getData(BLOCKS_TYPE);
        const html = transfer.getData("text/html");
        const text = transfer.getData("text/plain").replaceAll("\r\n", "\n");
        const href = text.trim();
        const line = this.state.lineAt(this.state.from());
        const isCode = this.state.contentOf(line) === "code";
        const isLine = copied === "" && html === "" && !text.includes("\n");
        const objects =
            copied === ""
                ? Transfer.read(transfer, (address) => shell?.object(address)).objects
                : [];
        const isGrid = line.type === "tableCell" && (text.includes("\t") || text.includes("\n"));

        // fill cells from the caret's cell
        if (isGrid) {
            this.state.table()?.fill(
                text.split("\n").map((row) => row.split("\t")),
                this.state,
            );
        }
        // mention the objects of copied links, several as a list
        else if (!isCode && objects.length > 0) {
            this.#mention(objects.map(({ object }) => object));
        }
        // link another address
        else if (!isCode && isLine && ADDRESS.test(href) && URL.canParse(href)) {
            this.state.linkTo(href);
        }
        // write code and single lines as is
        else if (isCode || isLine) {
            this.state.replace(text);
        }
        // insert the richest format, with plain text read as Markdown
        else {
            const blocks =
                copied !== ""
                    ? Blocks.parse(JSON.parse(copied))
                    : html !== ""
                      ? Html.parse(new DOMParser().parseFromString(html, "text/html").body)
                      : Markdown.parse(text, { breaks: true }).flatMap((block) => lined(block));
            this.state.paste(blocks);
        }
    }

    /** Mention objects at the caret, several as a list. */
    #mention(objects: readonly ObjectReference[]): void {
        const nodes = objects.map((object) => Mention.node(object));
        const [node, ...rest] = nodes;
        // mention one in the text
        if (node !== undefined && rest.length === 0) {
            this.state.put(node);
            this.state.write(" ");
        }
        // list several
        else {
            this.state.paste(
                nodes.map((each, index) => ({
                    key: String(index),
                    type: "list",
                    value: { style: "bullet" },
                    spans: [{ node: each }],
                    blocks: [],
                })),
            );
        }
    }

    // ================================================================================
    // DOM
    // ================================================================================

    /** Find the offset of a point in a line element. */
    offsetAt(root: HTMLElement, node: Node, offset: number): number {
        // find the line at the point, else the line before it
        const lineElement = lineOf(root, node, offset);
        const index =
            lineElement === undefined
                ? undefined
                : this.state.indexOf(lineElement.dataset["line"] ?? "");
        if (lineElement === undefined || index === undefined) {
            return 0;
        }
        const line = nth(this.state.current(), index);
        const start = this.state.start(line);

        // count characters and nodes up to the point, none in what a line without text draws
        return this.state.contentOf(line) === "none"
            ? start
            : start + countTo(lineElement, node, offset);
    }

    /** Read the direction of the line at an offset, undefined while nothing shows. */
    direction(offset: number): string | undefined {
        // find the offset's DOM point, then read the element around it
        const element = untrack(this.content);
        if (element === undefined) {
            return undefined;
        }
        const { node } = this.pointAt(element, offset);
        const around = node instanceof Element ? node : node.parentElement;

        return around === null ? undefined : getComputedStyle(around).direction;
    }

    /** Measure the box of the text between two offsets. */
    box(from: number, to: number): AnchorBox | undefined {
        // find the offsets' DOM points, then measure the range
        const element = untrack(this.content);
        if (element === undefined) {
            return undefined;
        }
        const start = this.pointAt(element, from);
        const end = this.pointAt(element, to);
        const range = element.ownerDocument.createRange();
        range.setStart(start.node, start.offset);
        range.setEnd(end.node, end.offset);
        const { x, y, width, height } = range.getBoundingClientRect();

        return { x, y, width, height };
    }

    /** Measure the box around the selected blocks or cells, undefined without any. */
    selectedBox(): AnchorBox | undefined {
        // measure each selected block or cell
        const boxes = this.#boxes(untrack(this.selectedKeys));

        return boxes.length === 0 ? undefined : Position.around(boxes);
    }

    /** Measure each row of a range's text, or each of its blocks or cells. */
    boxes(range: TextRange<number>): readonly AnchorBox[] {
        const { anchor, head, kind } = range;

        return kind === "text"
            ? this.rects(Math.min(anchor, head), Math.max(anchor, head))
            : this.#boxes(this.state.covered(range).map(({ key }) => key));
    }

    /** Measure each block by its line's key: its media, the cell around it, or its line. */
    #boxes(keys: Iterable<string>): readonly DOMRect[] {
        const element = untrack(this.content);

        return [...keys].flatMap((key) => {
            // measure the cell around the line, else its media, else the line
            const line = element?.querySelector(`[data-line="${CSS.escape(key)}"]`);
            const media = line?.querySelector("[data-slot=text-media]");
            const shown = line?.closest("td, th") ?? media ?? line;

            return shown === null || shown === undefined ? [] : [shown.getBoundingClientRect()];
        });
    }

    /** Paint the selected text in a text color or a tint without marking it, until the stop. */
    preview(colors: { readonly text: string; readonly tint: string }): () => void {
        // cover the selection's DOM ranges, one for each selected cell, by the preview highlight
        const element = untrack(this.content);
        const { anchor, head } = untrack(this.selection);
        if (element === undefined || anchor === head) {
            return () => undefined;
        }
        const ranges = this.state.ranges().map(([from, to]) => {
            // find the range's DOM points
            const start = this.pointAt(element, from);
            const end = this.pointAt(element, to);
            const range = element.ownerDocument.createRange();
            range.setStart(start.node, start.offset);
            range.setEnd(end.node, end.offset);

            return range;
        });
        CSS.highlights.set(PREVIEW, new Highlight(...ranges));

        // color it, the selection hidden meanwhile
        element.style.setProperty("--destack-preview-text", colors.text);
        element.style.setProperty("--destack-preview-tint", colors.tint);
        element.dataset["preview"] = "";

        return () => {
            // take the highlight and its colors off
            CSS.highlights.delete(PREVIEW);
            element.style.removeProperty("--destack-preview-text");
            element.style.removeProperty("--destack-preview-tint");
            delete element.dataset["preview"];
        };
    }

    /** Measure each row of text between two offsets. */
    rects(from: number, to: number): readonly AnchorBox[] {
        // find the offsets' DOM points, then measure each row
        const element = untrack(this.content);
        if (element === undefined) {
            return [];
        }
        const start = this.pointAt(element, from);
        const end = this.pointAt(element, to);
        const range = element.ownerDocument.createRange();
        range.setStart(start.node, start.offset);
        range.setEnd(end.node, end.offset);

        // merge the boxes on one row
        const rows: { x: number; y: number; right: number; height: number }[] = [];
        for (const box of range.getClientRects()) {
            const row = rows.find((each) => each.y < box.bottom && box.top < each.y + each.height);
            if (row === undefined) {
                rows.push({ x: box.x, y: box.y, right: box.right, height: box.height });
            } else {
                row.x = Math.min(row.x, box.x);
                row.right = Math.max(row.right, box.right);
            }
        }

        return rows.map(({ x, y, right, height }) => ({ x, y, width: right - x, height }));
    }

    /** Scroll until the caret's row is in view, with a row above and below it. */
    reveal(): void {
        // measure the head's row, an empty line by its element
        const element = untrack(this.content);
        if (element === undefined) {
            return;
        }
        const { head } = this.state.selected();
        const row = (): DOMRect => {
            // take the head's box, or its line where an empty line has none
            const { key } = this.state.lineAt(head);
            const box = this.box(head, head);
            const line = element.querySelector(`[data-line="${CSS.escape(key)}"]`) ?? element;
            const isBoxed = box !== undefined && box.height > 0;
            const { x, y, height } = isBoxed ? box : line.getBoundingClientRect();

            return new DOMRect(x, y - height, 0, 3 * height);
        };

        // scroll each element around it, then the page
        const page = element.ownerDocument.scrollingElement;
        let scroller = Scroll.parentOf(element);
        while (scroller !== undefined) {
            Scroll.reveal(scroller, row());
            scroller =
                scroller.parentElement === null
                    ? undefined
                    : Scroll.parentOf(scroller.parentElement);
        }
        if (page !== null) {
            Scroll.reveal(page, row());
        }
    }

    /** Find the DOM point at an offset. */
    pointAt(root: HTMLElement, offset: number): { readonly node: Node; readonly offset: number } {
        // find the offset's line element
        const line = this.state.lineAt(offset);
        const lineElement = root.querySelector<HTMLElement>(
            `[data-line="${CSS.escape(line.key)}"]`,
        );
        if (lineElement === null) {
            return { node: root, offset: 0 };
        }

        // point before a line without text, since browsers move a caret out of a card
        if (this.state.contentOf(line) === "none") {
            const parent = present(lineElement.parentNode, "a line's parent");
            const at = [...parent.childNodes].findIndex((child) => child === lineElement);

            return { node: parent, offset: at };
        }

        // walk its text and inline nodes
        let remaining = offset - this.state.start(line);
        for (const each of contentOf(lineElement)) {
            // place the point in a text node or next to an inline node
            if (each.nodeType === Node.TEXT_NODE) {
                const length = each.textContent?.length ?? 0;
                if (remaining <= length) {
                    return { node: each, offset: remaining };
                }
                remaining -= length;
            } else {
                const parent = present(each.parentNode, "an inline node's parent");
                const at = [...parent.childNodes].findIndex((child) => child === each);
                if (remaining === 0) {
                    return { node: parent, offset: at };
                }
                remaining -= 1;
                if (remaining === 0) {
                    return { node: parent, offset: at + 1 };
                }
            }
        }

        return { node: lineElement, offset: 0 };
    }

    /** Select as blocks the lines between two heights in the viewport, from the first's line. */
    sweep(start: number, end: number): void {
        // find the lines across the band
        const top = Math.min(start, end);
        const bottom = Math.max(start, end);
        const lines = [...(untrack(this.content)?.querySelectorAll("[data-line]") ?? [])];
        const indexes = lines.flatMap((line) => {
            const box = line.getBoundingClientRect();
            const index = this.state.indexOf(line.getAttribute("data-line") ?? "");

            return box.bottom >= top && box.top <= bottom && index !== undefined ? [index] : [];
        });
        if (indexes.length === 0) {
            return;
        }

        // select from the line at the start to the line at the end
        const first = Math.min(...indexes);
        const last = Math.max(...indexes);
        this.state.selectBlocks(start <= end ? first : last, start <= end ? last : first);
    }
}

/** The editor's context. */
export const TextEditorContext = createContext<TextEditorState | null>(null);

/** Read the editor's context, or fail outside an editor. */
export function useTextEditor(): TextEditorState {
    const editor = useContext(TextEditorContext);
    if (editor === null) {
        throw new TypeError("a text editor's parts need a text editor around them");
    }

    return editor;
}

/** Find the line element at a DOM point, or the line before it. */
function lineOf(root: HTMLElement, node: Node, offset: number): HTMLElement | undefined {
    // return a card right after the point
    const next = node.childNodes[offset];
    if (next instanceof HTMLElement && next.matches("[data-line][contenteditable=false]")) {
        return next;
    }

    // read the line that contains the point
    const element = node instanceof HTMLElement ? node : node.parentElement;
    const around = element?.closest<HTMLElement>("[data-line]");
    if (around !== null && around !== undefined && root.contains(around)) {
        return around;
    }

    // read the last line before the point, else the first line
    const lines = [...root.querySelectorAll<HTMLElement>("[data-line]")];
    const point = (root.ownerDocument ?? document).createRange();
    point.setStart(node, offset);
    let low = 0;
    let high = lines.length;
    while (low < high) {
        const middle = (low + high) >>> 1;
        if (point.comparePoint(nth(lines, middle), 0) < 0) {
            low = middle + 1;
        } else {
            high = middle;
        }
    }

    return lines[Math.max(0, low - 1)];
}

/** Count the characters and inline nodes of content; a node counts as one. */
function countOf(content: Node): number {
    return contentOf(content).reduce(
        (count, each) =>
            count + (each.nodeType === Node.TEXT_NODE ? (each.textContent?.length ?? 0) : 1),
        0,
    );
}

/** Count characters and inline nodes in a line element up to a DOM point. */
function countTo(lineElement: HTMLElement, node: Node, offset: number): number {
    // handle points outside the line element, including ancestor containers
    if (!lineElement.contains(node)) {
        if (node.contains(lineElement)) {
            let child: Node = lineElement;
            while (child.parentNode !== node && child.parentNode !== null) {
                child = child.parentNode;
            }
            const index = Array.prototype.indexOf.call(node.childNodes, child);

            return offset > index ? countOf(lineElement) : 0;
        }
        const position = lineElement.compareDocumentPosition(node);

        return (position & Node.DOCUMENT_POSITION_FOLLOWING) !== 0 ? countOf(lineElement) : 0;
    }

    // walk the line's DOM tree directly without cloning
    let count = 0;
    const walk = (current: Node): boolean => {
        // stop at a target text node and add its prefix length
        if (current.nodeType === Node.TEXT_NODE) {
            if (current === node) {
                count += Math.min(offset, current.textContent?.length ?? 0);

                return true;
            }
            count += current.textContent?.length ?? 0;

            return false;
        }

        // skip decorations and nested lines
        if (current instanceof HTMLElement && current !== lineElement) {
            if (
                current.dataset["decoration"] !== undefined ||
                current.dataset["line"] !== undefined
            ) {
                return current === node || current.contains(node);
            }

            // count an inline node as one and stop if the point is inside it
            if (current.dataset["node"] !== undefined) {
                if (current === node && offset === 0) {
                    return true;
                }
                count += 1;

                return current === node || current.contains(node);
            }
        }

        // descend into children, stopping at the target element's child offset
        const children = current.childNodes;
        const limit = current === node ? Math.min(offset, children.length) : children.length;
        for (let index = 0; index < limit; index += 1) {
            const child = children[index];
            if (child !== undefined && walk(child)) {
                return true;
            }
        }

        return current === node;
    };
    walk(lineElement);

    return count;
}

/** List the text nodes and inline nodes of content, without decorations. */
function contentOf(content: Node): Node[] {
    // skip decorations and the content of inline nodes
    const walker = (content.ownerDocument ?? document).createTreeWalker(
        content,
        NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
        {
            acceptNode: (each) => {
                // skip decorations, other lines and inline node content
                const isElement = each instanceof HTMLElement;
                const isDecoration = isElement && each.dataset["decoration"] !== undefined;
                const isLine = isElement && each !== content && each.dataset["line"] !== undefined;
                const holder = each.parentElement?.closest("[data-node]") ?? null;
                const isInNode = holder !== null && content.contains(holder);

                return isDecoration || isLine || isInNode
                    ? NodeFilter.FILTER_REJECT
                    : NodeFilter.FILTER_ACCEPT;
            },
        },
    );

    // accept text and inline nodes, and descend into other elements
    const found: Node[] = [];
    for (let each = walker.nextNode(); each !== null; each = walker.nextNode()) {
        const isNode = each instanceof HTMLElement && each.dataset["node"] !== undefined;
        if (each.nodeType === Node.TEXT_NODE || isNode) {
            found.push(each);
        }
    }

    return found;
}

/** Clamp a value between zero and a maximum. */
function clamp(value: number, largest: number): number {
    return Math.min(Math.max(value, 0), largest);
}

/** Split a paragraph into one paragraph per line break. */
function lined(block: TextBlock): TextBlock[] {
    // split nested blocks, such as a quote's
    const blocks = block.blocks.flatMap((each) => lined(each));
    if (block.type !== "paragraph") {
        return [{ ...block, blocks }];
    }

    // start a paragraph at each break
    const lines: TextSpan[][] = [[]];
    for (const span of block.spans) {
        const parts = "text" in span ? span.text.split("\n") : [undefined];
        for (const [index, part] of parts.entries()) {
            if (index > 0) {
                lines.push([]);
            }
            const line = nth(lines, lines.length - 1);
            if (part === undefined) {
                line.push(span);
            } else if (part !== "") {
                line.push({ ...span, text: part });
            }
        }
    }

    return lines.map((spans, index) => ({
        ...block,
        key: `${block.key}:${String(index)}`,
        spans,
        blocks: index === lines.length - 1 ? blocks : [],
    }));
}
