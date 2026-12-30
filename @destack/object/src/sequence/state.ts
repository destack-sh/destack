import type { Call } from "@destack/sync";
import type { Submission } from "../client/submission.ts";
import { Markdown } from "../markdown/markdown.ts";
import { type JsonObject, JsonValue, nth, present } from "@destack/schema";
import { TextBlock, type TextLine } from "./block.ts";
import type { UndoSelection } from "../client/undo.ts";
import type { TextBuffer } from "./buffer.ts";
import type { TextChange } from "./edit.ts";
import { TEXT_DEPTH, type TextBlockNode, TextNode } from "./element.ts";
import type { TextMark, TextSpan } from "./mark.ts";
import { TextType, TextValue } from "./rich.ts";
import type { TextRope } from "./rope.ts";
import type { TextContent, TextMarkType, TextSchema } from "./schema.ts";
import { type TextAnchor, TextRange, type TextSelectionKind } from "./anchor.ts";
import { TextSequence } from "./sequence.ts";
import { TextTable } from "./table.ts";
import type { TextTransaction } from "./transaction.ts";

/** The rows and columns each arrow key moves over a table. */
const ARROW_STEPS: Readonly<Record<string, { readonly row: number; readonly column: number }>> = {
    ArrowUp: { row: -1, column: 0 },
    ArrowDown: { row: 1, column: 0 },
    ArrowLeft: { row: 0, column: -1 },
    ArrowRight: { row: 0, column: 1 },
};

/** The characters a person reads as one character. */
const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** The Markdown characters around text that mark it once typed. */
const ENCLOSED: readonly { readonly pattern: RegExp; readonly type: TextMarkType }[] = [
    { pattern: /(?:^|[\s(])(\*\*([^*\s](?:[^*]*[^*\s])?)\*\*)$/u, type: TextType.bold },
    { pattern: /(?:^|[\s(])(__([^_\s](?:[^_]*[^_\s])?)__)$/u, type: TextType.bold },
    { pattern: /(?:^|[\s(])(\*([^*\s](?:[^*]*[^*\s])?)\*)$/u, type: TextType.italic },
    { pattern: /(?:^|[\s(])(_([^_\s](?:[^_]*[^_\s])?)_)$/u, type: TextType.italic },
    { pattern: /(?:^|[\s(])(~~([^~\s](?:[^~]*[^~\s])?)~~)$/u, type: TextType.strike },
    { pattern: /(?:^|[\s(])(~([^~\s](?:[^~]*[^~\s])?)~)$/u, type: TextType.strike },
    { pattern: /(`([^`]+)`)$/u, type: TextType.code },
];

/** Inline TeX between dollar signs, closed by the one just typed. */
const ENCLOSED_MATH = /(?:^|[\s(])(\$([^$\s](?:[^$]*[^$\s])?)\$)$/u;

/** A web address typed up to the caret, apart from the punctuation after it. */
const TYPED_ADDRESS = /(?:^|[\s(])(https?:\/\/[^\s/]\S*?)[.,;:!?'")\]]*$/u;

/** The types of lines that only lay out the lines nested in them side by side. */
const LAYOUT: ReadonlySet<string> = new Set(["columns", "column"]);

/** The type of a table's cell. */
const CELL = "tableCell";

/** A typed fence of a code block, with its language if any. */
const FENCE = /^```\S*$/u;

/** Two empty rows at the end of code, indented or not, after which Enter leaves it. */
const LEAVING = /(?<=[^\s][\t ]*)\n[\t ]*\n[\t ]*$/u;

/** A task box typed at a line's start, `[] `, `[ ] ` or `[x] `, as rich text editors take it. */
const TASK_BOX = /^\[( |x)?\] $/u;

/** The tabs and spaces at the start of a row of code. */
const INDENTATION = /^[\t ]*/u;

/** A paragraph's node. */
const PARAGRAPH: Pick<TextBlockNode, "type" | "value"> = { type: "paragraph", value: null };

/** The empty blocks of every line with nothing nested. */
const NO_BLOCKS: readonly TextBlock[] = [];

/** The chunk an empty text reads from. */
const EMPTY_CHUNK = new TextSequence([]);

/** The one line of an empty text. */
const EMPTY_LINE: TextLine = {
    key: "",
    type: "paragraph",
    value: null,
    depth: 0,
    spans: [],
    offset: 0,
};

/** A rope as read: its lines, characters and chunk offsets, and the index of each line by key. */
class Reading {
    /** The rope, undefined before the first read. */
    readonly rope: TextRope | undefined;
    /** The lines in order. */
    readonly lines: readonly TextLine[];
    /** The offset of each chunk in the text. */
    readonly offsets: ReadonlyMap<TextSequence, number>;
    /** The visible characters of each chunk, with U+FFFC for each node. */
    readonly #pieces: readonly string[];
    /** The index of each line by key, built on the first lookup. */
    #indexes: ReadonlyMap<string, number> | undefined;

    /** Read a rope's lines and characters. */
    constructor(
        rope: TextRope | undefined,
        lines: readonly TextLine[],
        pieces: readonly string[],
        offsets: ReadonlyMap<TextSequence, number>,
    ) {
        // keep the reading
        this.rope = rope;
        this.lines = lines;
        this.#pieces = pieces;
        this.offsets = offsets;
    }

    /** Read the visible characters between two offsets, with U+FFFC for each node. */
    slice(from: number, to: number): string {
        // take the part of each chunk between the offsets
        const parts: string[] = [];
        let start = 0;
        for (const piece of this.#pieces) {
            const end = start + piece.length;
            if (end > from && start < to) {
                parts.push(piece.slice(Math.max(from - start, 0), to - start));
            }
            start = end;
        }

        return parts.join("");
    }

    /** Find the index of a line by key, undefined for none. */
    indexOf(key: string): number | undefined {
        this.#indexes ??= new Map(this.lines.map((line, index) => [line.key, index]));

        return this.#indexes.get(key);
    }
}

/** A chunk as read: the marks open at its start and its end, its lines and its characters. */
interface ChunkReading {
    /** The marks open at its start, carried from the chunks before. */
    readonly carried: readonly TextMark[];
    /** Its flat lines; a first line without a key continues the line before. */
    readonly lines: readonly TextLine[];
    /** The marks still open at its end. */
    readonly open: readonly TextMark[];
    /** Its visible characters, with U+FFFC for each node. */
    readonly characters: string;
}

/** A chunk's lines repaired to fit the schema. */
interface Repair {
    /** The line types open at its start. */
    readonly carried: readonly string[];
    /** Whether its first line continues the line before, so the repair leaves it out. */
    readonly isContinued: boolean;
    /** The repaired lines. */
    readonly lines: readonly TextLine[];
    /** The line types open at its end. */
    readonly open: readonly string[];
}

/** A line joined across two chunks. */
interface Join {
    /** The right side, the first line of the later chunk. */
    readonly right: TextLine;
    /** The joined line. */
    readonly line: TextLine;
}

/** How a state changed: a verb moved its selection, undo or redo restored it, or it edited. */
export type TextStateChange = "select" | "restore" | "edit";

/** A text in an editor: its lines, selection, stored marks and edit verbs. */
export class TextState {
    /** The marks and nodes the text allows. */
    readonly schema: TextSchema;
    /** The content of lines with no block: words, or rows of code. */
    readonly lineContent: TextContent;
    /** The text it edits. */
    readonly #text: TextBuffer;
    /** Run an edit whose undo restores a selection. */
    readonly #select: (selection: UndoSelection, edit: () => Submission<void>) => Submission<void>;
    /** The listeners told of each change. */
    readonly #listeners = new Set<(change: TextStateChange) => void>();
    /** The block and mark types people may add. */
    #offered: ReadonlySet<string> = new Set();
    /** The selection's edges as anchors, which move with their characters. */
    #edges: TextRange;
    /** The text the edges were anchored in, which has their elements. */
    #anchored: TextRope;
    /** The last rope read. */
    #reading: Reading;
    /** The chunks read, so an edit reads only the chunks it changed. */
    readonly #chunks = new WeakMap<TextSequence, ChunkReading>();
    /** The repair of each chunk reading. */
    readonly #repairs = new WeakMap<ChunkReading, Repair>();
    /** The joined lines, by their left side. */
    readonly #joins = new WeakMap<TextLine, Join>();
    /** The chunk each line was read from. */
    readonly #chunkOf = new WeakMap<TextLine, TextSequence>();
    /** The last spans of each line by key, reused while equal. */
    readonly #spans = new Map<string, readonly TextSpan[]>();
    /** The block built from each line, reused while its blocks stay. */
    readonly #nested = new WeakMap<TextLine, TextBlock>();
    /** The open transaction, if any. */
    #transaction: TextTransaction | undefined;
    /** The marks to toggle on the next typed characters, by type. */
    #stored: ReadonlyMap<string, boolean>;

    /** Edit a text of words or code, with the caret at the start. */
    constructor(
        text: TextBuffer,
        lineContent: TextContent = "text",
        select: (selection: UndoSelection, edit: () => Submission<void>) => Submission<void> = (
            _selection,
            edit,
        ) => edit(),
    ) {
        // start empty with the caret at the start
        this.schema = text.schema;
        this.lineContent = lineContent;
        this.#text = text;
        this.#select = select;
        this.#edges = { anchor: { edge: "start" }, head: { edge: "start" }, kind: "text" };
        this.#anchored = text.read();
        this.#reading = new Reading(undefined, [], [], new Map());
        this.#transaction = undefined;
        this.#stored = new Map();
    }

    /** The selection's edges as anchors in the text as it is, also after a refused edit. */
    get edges(): TextRange {
        // follow each edge from the text it was anchored in
        const { anchor, head, kind } = this.#edges;
        const rope = this.#rope();

        return {
            anchor: rope.follow(anchor, this.#anchored),
            head: rope.follow(head, this.#anchored),
            kind,
        };
    }

    /** Restore the selection's edges, anchored in a text, and clear the stored marks. */
    restore(edges: TextRange, anchored = this.#rope()): void {
        // take the edges with their text
        this.#edges = edges;
        this.#anchored = anchored;

        // forget the marks of the last place
        this.#stored = new Map();
        this.#notify("restore");
    }

    /** Tell a listener of each change, until it stops. */
    listen(listener: (change: TextStateChange) => void): () => void {
        this.#listeners.add(listener);

        return () => void this.#listeners.delete(listener);
    }

    /** Set the block and mark types people may add. */
    offer(types: ReadonlySet<string>): void {
        this.#offered = types;
    }

    /** Read a line's spans between two offsets. */
    slice(from: number, to: number): readonly TextSpan[] {
        const line = this.lineAt(from);

        return cropped(line.spans, from - this.start(line), to - this.start(line));
    }

    /** Read the selection as blocks: text within a line as a paragraph, else its cropped lines. */
    copy(): readonly TextBlock[] {
        // copy nothing of an empty selection
        const from = this.from();
        const to = this.to();
        if (from === to) {
            return [];
        }

        // cut the lines to the selection, nested from the least deep
        const first = this.lineIndex(from);
        const last = this.lineIndex(to);
        const isText = first === last && this.selected().kind === "text";
        const lines = this.current().slice(first, last + 1);
        const base = Math.min(...lines.map(({ depth }) => depth));

        return TextBlock.nested(
            lines.map((line) => ({
                key: line.key,
                type: isText ? PARAGRAPH.type : line.type,
                value: isText ? PARAGRAPH.value : line.value,
                spans: cropped(line.spans, from - this.start(line), to - this.start(line)),
                depth: isText ? 0 : line.depth - base,
            })),
        );
    }

    /** Paste blocks over the selection, fitted to the schema. */
    paste(blocks: readonly TextBlock[]): void {
        this.insert(this.schema.flatten(blocks));
    }

    /** Select lines as blocks from the anchor's line to the head's line. */
    selectBlocks(anchor: number, head: number): void {
        // select both lines whole
        const isDown = anchor <= head;
        const start = (index: number) => this.start(nth(this.current(), index));
        this.#place(
            isDown ? start(anchor) : this.end(anchor),
            isDown ? this.end(head) : start(head),
            "blocks",
        );
    }

    /** Select the caret's line text, or every line as blocks when the text is already selected. */
    selectAll(): void {
        // check whether the line's text is selected
        const { anchor, head, kind } = this.selected();
        const index = this.lineIndex(head);
        const line = nth(this.current(), index);
        const isLine =
            this.lineIndex(anchor) === index &&
            Math.min(anchor, head) === this.start(line) &&
            Math.max(anchor, head) === this.end(index);

        // keep a text of one line as text where it is empty or takes no blocks, such as a title
        const isEmpty = this.start(line) === this.end(index);
        const isTitle = this.current().length === 1 && (isEmpty || this.#offered.size === 0);
        if (isTitle) {
            this.select(this.start(line), this.end(index));
        }
        // select every line, or the line's text
        else if (kind !== "text" || isLine || isEmpty) {
            this.selectBlocks(0, this.current().length - 1);
        } else {
            this.select(this.start(line), this.end(index));
        }
    }

    /** Read the selection. */
    selected(): TextRange<number> {
        const { anchor, head, kind } = this.edges;

        return { anchor: this.offset(anchor), head: this.offset(head), kind };
    }

    /** Find an edge's offset; the text's start is its first line's start, after its marker. */
    offset(anchor: TextAnchor): number {
        const first = this.current()[0];
        const isStart = "edge" in anchor && anchor.edge === "start";

        return isStart && first !== undefined ? this.start(first) : this.#rope().offset(anchor);
    }

    /** Read the selection's start. */
    from(): number {
        const { anchor, head } = this.selected();

        return Math.min(anchor, head);
    }

    /** Read the selection's end. */
    to(): number {
        const { anchor, head } = this.selected();

        return Math.max(anchor, head);
    }

    /** Move the selection; edges in two cells select cells. */
    select(anchor: number, head = anchor): void {
        // select cells between two cells of one table, else text
        const lines = this.current();
        const first = this.lineIndex(anchor);
        const last = this.lineIndex(head);
        const isCells =
            first !== last &&
            lines[first]?.type === "tableCell" &&
            lines[last]?.type === "tableCell" &&
            TextTable.around(lines, first)?.index === TextTable.around(lines, last)?.index;
        this.#place(anchor, head, isCells ? "cells" : "text");
    }

    /** Anchor the selection's edges and clear the stored marks. */
    #place(anchor: number, head: number, kind: TextSelectionKind): void {
        // clamp and anchor the offsets
        const rope = this.#rope();
        const selection = {
            anchor: clamp(anchor, rope.length),
            head: clamp(head, rope.length),
            kind,
        };
        if (!TextRange.isSame(selection, this.selected())) {
            this.#stored = new Map();
        }
        this.#edges = {
            anchor: rope.anchor(selection.anchor),
            head: rope.anchor(selection.head),
            kind,
        };
        this.#anchored = rope;
        this.#notify("select");
    }

    /** Count the visible elements; a node counts as one. */
    length(): number {
        return this.#rope().length;
    }

    /** Read the lines with the latest edit. */
    current(): readonly TextLine[] {
        return this.read(this.#rope()).lines;
    }

    /** Find the index of the line at an offset. */
    lineIndex(offset: number): number {
        // search the line starts
        const lines = this.current();
        let low = 0;
        let high = lines.length - 1;
        while (low < high) {
            const middle = Math.ceil((low + high) / 2);
            if (this.start(nth(lines, middle)) <= offset) {
                low = middle;
            } else {
                high = middle - 1;
            }
        }

        return Math.max(low, 0);
    }

    /** Find the index of a line by key. */
    indexOf(key: string): number | undefined {
        return this.read(this.#rope()).indexOf(key);
    }

    /** Find the line at an offset. */
    lineAt(offset: number): TextLine {
        return nth(this.current(), this.lineIndex(offset));
    }

    /** Find the offset where a line's text ends. */
    end(index: number): number {
        // NOTE #Cleanup: start takes a line, end an index, and one form would read better
        const next = this.current()[index + 1];

        return next === undefined ? this.length() : this.start(next) - 1;
    }

    /** Find the index of the last line nested under a line. */
    last(index: number): number {
        // walk while lines are deeper
        const lines = this.current();
        const depth = nth(lines, index).depth;
        let at = index;
        while ((lines[at + 1]?.depth ?? -1) > depth) {
            at += 1;
        }

        return at;
    }

    /** Read a line type's content: text, code, or nothing. */
    contentOf(line: Pick<TextLine, "type">): TextContent {
        return this.schema.block(line.type)?.content ?? this.lineContent;
    }

    /** Report whether the text is one line, such as a title. */
    get isLine(): boolean {
        return this.schema.isLine && this.lineContent !== "code";
    }

    /** Read the visible characters between two offsets. */
    characters(from: number, to: number): string {
        return this.read(this.#rope()).slice(from, to);
    }

    /** Run verbs as one edit, with a change of another text sent and undone with it. */
    edit(
        build: () => void,
        other?: { readonly text: TextState; readonly change: () => void },
    ): void {
        // join an open transaction
        if (this.#transaction !== undefined) {
            build();
        }
        // run the verbs in a new one
        else if (other === undefined) {
            this.#submit(build);
        }
        // change the other text first, and send both texts' calls together
        else {
            const { text, change } = other;
            text.#submit(change, (changed) =>
                this.#submit(build, (calls) => this.#text.send([...changed, ...calls])),
            );
        }
    }

    /** Run verbs in a new transaction, whose undo restores the edges before them. */
    #submit(
        build: () => void,
        send?: (calls: readonly Call[]) => Submission<void>,
    ): Submission<void> {
        // run the verbs while the transaction is open
        const run = (transaction: TextTransaction) => {
            this.#transaction = transaction;
            try {
                build();
            } finally {
                this.#transaction = undefined;
            }
        };

        // edit the text under the edges as they are
        const selection = this.#undoSelection();
        const submission = this.#select(selection, () => this.#text.edit(run, send));
        this.#notify("edit");

        return submission;
    }

    /** Insert spans at an anchor's current offset, with the selection unchanged. */
    insertAt(anchor: TextAnchor, spans: readonly TextSpan[]): void {
        // insert at the anchor's offset, then put the person's selection back
        const { edges } = this;
        this.edit(() => {
            this.select(this.offset(anchor));
            this.insert(spans);
        });
        this.restore(edges);
    }

    /** Remove a line by key with its nested blocks, with the selection unchanged. */
    removeAt(key: string): void {
        // leave a line someone already removed
        const index = this.indexOf(key);
        if (index === undefined) {
            return;
        }

        // erase the line and its nested blocks
        const { edges } = this;
        this.edit(() => {
            const start = this.start(nth(this.current(), index));
            this.#change({
                from: Math.max(start - 1, 0),
                to: this.end(this.last(index)),
                insert: "",
            });
        });

        // put the selection back
        this.restore(edges);
    }

    /** Open an empty paragraph below a line and its nested ones, and put the caret in it. */
    openBelow(index: number): void {
        this.edit(() => {
            // add it at the line's depth, after its last nested one
            const { depth } = nth(this.current(), index);
            const end = this.end(this.last(index));
            this.#change({ from: end, to: end, insert: { ...PARAGRAPH, depth } });
            this.select(end + 1);
        });
    }

    /** Move a caret off a line without text: into its column, else to a paragraph below. */
    #land(): void {
        // leave a selection, and a caret in text
        const index = this.lineIndex(this.from());
        const line = nth(this.current(), index);
        if (this.from() !== this.to() || this.contentOf(line) !== "none") {
            return;
        }

        // go into the column, or below any other
        const inside = this.pastLayout(index, 1);
        if (inside !== index) {
            this.select(this.start(nth(this.current(), inside)));
        } else {
            this.openBelow(index);
        }
    }

    /** Find the nearest line from one on, in a direction, that lays out no others side by side. */
    pastLayout(index: number, by: 1 | -1): number {
        // step over the lines of columns, staying where no other line follows
        const lines = this.current();
        let at = index;
        while (LAYOUT.has(lines[at]?.type ?? "")) {
            at += by;
        }

        return lines[at] === undefined ? index : at;
    }

    /** Write characters over the selection, and apply Markdown shortcuts. */
    write(characters: string): void {
        this.edit(() => {
            // write below a line without text
            this.#land();

            // read the line's text up to the caret
            const from = this.from();
            const to = this.to();
            const index = this.lineIndex(from);
            const line = nth(this.current(), index);
            const written = this.characters(this.start(line), from) + characters;
            const block = { key: "", type: line.type, value: line.value, spans: [], blocks: [] };

            // write a typed task box as a todo item
            const box = TASK_BOX.exec(written);
            const item = line.type === "paragraph" ? "- " : "";
            const prefix = box === null ? written : `${item}[${box[1] ?? " "}] `;
            const isQuoting = written === ">";
            const before = line.type === "paragraph" ? "" : Markdown.stringify([block]);
            const marked = isQuoting ? undefined : Markdown.prefix(before + prefix);
            const kind =
                marked !== undefined &&
                line.type !== CELL &&
                this.#offered.has(marked.type) &&
                JSON.stringify([marked.type, marked.value]) !==
                    JSON.stringify([line.type, line.value])
                    ? marked
                    : undefined;
            const enclosed = ENCLOSED.filter(({ type }) => this.#offered.has(type.name))
                .map(({ pattern, type }) => ({ match: pattern.exec(written), type }))
                .find(({ match }) => match !== null);
            const isCode = this.contentOf(line) === "code";
            const math = this.#offered.has("math") ? ENCLOSED_MATH.exec(written) : null;

            // turn the line into the block its Markdown prefix marks
            if (from === to && kind !== undefined && !isCode) {
                this.#change({ from: this.start(line), to: from, insert: "" });
                this.select(this.start(line));
                this.turn(kind);
            }
            // turn TeX between dollar signs into a formula
            else if (math?.[1] !== undefined && math[2] !== undefined && from === to && !isCode) {
                const start = from - math[1].length + characters.length;
                this.#change({ from: start, to: from, insert: { type: "math", value: math[2] } });
                this.select(start + 1);
            }
            // mark text whose closing Markdown characters this types
            else if (
                enclosed?.match?.[1] !== undefined &&
                enclosed.match[2] !== undefined &&
                from === to &&
                !isCode &&
                !this.isMarked(TextType.code.name, from - 1, from)
            ) {
                this.#enclose(from, enclosed.match[1], enclosed.match[2], enclosed.type);
            }
            // otherwise write the characters with the stored marks
            else {
                const stored = this.#stored;
                const end = from + characters.length;
                this.#change({ from, to, insert: characters });
                if (characters === " ") {
                    this.#linkTyped(from);
                }
                for (const [name, isOn] of stored) {
                    const type = this.schema.markType(name);
                    if (this.isMarked(name, from, end) !== isOn) {
                        this.#mark(from, end, type, isOn ? true : null);
                    }
                }
                this.select(end);
                this.#stored = stored;
            }
        });
    }

    /** Read the TeX of a formula at an offset, undefined for anything else. */
    #formula(offset: number): string | undefined {
        const [span] = this.slice(offset, offset + 1);
        const value =
            span !== undefined && "node" in span && span.node.type === "math"
                ? span.node.value
                : undefined;

        return typeof value === "string" ? value : undefined;
    }

    /** Put an inline node, such as a mention, over the selection. */
    put(node: TextNode): void {
        this.edit(() => {
            // write below a line without text
            this.#land();

            // put it over the selection
            const from = this.from();
            this.#change({ from, to: this.to(), insert: node });
            this.select(from + 1);
        });
    }

    /** Split the line at the selection, as Enter does, returning a line whose blocks it opens. */
    split(): TextLine | undefined {
        // skip single-line texts, and break code rows outside blocks
        if (this.isLine) {
            return undefined;
        } else if (this.schema.isLine) {
            this.#breakCode();

            return undefined;
        }
        let opened: TextLine | undefined = undefined;
        this.edit(() => {
            // read the line and its nested blocks
            this.#materialize();
            const from = this.from();
            this.#linkTyped(from);
            const index = this.lineIndex(from);
            const lines = this.current();
            const line = nth(lines, index);
            const isEmpty = this.start(line) === this.end(index) && this.to() === from;
            const below = lines[index + 1]?.depth ?? -1;
            const isOpening = below > line.depth || isToggle(line);
            const above = lines.findLast((each, at) => at < index && each.depth < line.depth);
            const isLastInside = above !== undefined && isToggle(above) && below < line.depth;
            const content = this.contentOf(line);
            const next = this.schema.block(line.type)?.next ?? null;

            // read a fence typed up to the caret as the line's whole text
            const written = this.characters(this.start(line), this.end(index));
            const isAtEnd = from === this.end(index) && this.to() === from;
            const isFence = isAtEnd && line.type === PARAGRAPH.type && FENCE.test(written);
            const marked = isFence ? Markdown.prefix(`${written} `) : undefined;
            const fenced =
                marked !== undefined && this.#offered.has(marked.type) ? marked : undefined;

            // break a line of a cell or code
            if (line.type === CELL) {
                this.write("\n");
            }
            // leave code after two empty rows, dropping them
            else if (content === "code" && isAtEnd && LEAVING.test(written)) {
                const { index: kept } = present(LEAVING.exec(written), "the empty rows");
                this.#change({ from: this.start(line) + kept, to: from, insert: "" });
                this.openBelow(index);
            } else if (content === "code") {
                this.#breakCode();
            }
            // move an empty nested item, or a toggle's empty last line, out a level
            else if (isEmpty && line.depth > 0 && (next !== null || isLastInside)) {
                this.indent(-1);
            }
            // turn an empty line into a paragraph
            else if (isEmpty && content === "text" && line.type !== PARAGRAPH.type) {
                this.turn(PARAGRAPH);
            }
            // open a paragraph after a line with no text
            else if (content === "none") {
                this.openBelow(index);
            }
            // turn a typed fence into code, with its language
            else if (fenced !== undefined) {
                this.#change({ from: this.start(line), to: from, insert: "" });
                this.select(this.start(line));
                this.turn(fenced);
            }
            // push the line down from its start
            else if (from === this.start(line) && this.to() === from) {
                const node = { ...PARAGRAPH, depth: line.depth };
                this.#change({
                    from: this.start(line) - 1,
                    to: this.start(line) - 1,
                    insert: node,
                });
                this.select(from + 1);
            }
            // split the line at the caret
            else {
                const node =
                    next === null ? PARAGRAPH : { type: line.type, value: continued(line, next) };
                const depth = isOpening ? Math.min(line.depth + 1, TEXT_DEPTH) : line.depth;
                this.#change({ from, to: this.to(), insert: { ...node, depth } });
                this.select(from + 1);
                if (isOpening) {
                    opened = line;
                }
            }
        });

        return opened;
    }

    /** Erase the selection or the character at the caret. */
    erase(direction: "backward" | "forward"): void {
        this.edit(() => {
            // read the selection and its line
            const { kind } = this.selected();
            const from = this.from();
            const to = this.to();
            const index = this.lineIndex(from);
            const line = nth(this.current(), index);
            const tex = from > 0 ? this.#formula(from - 1) : undefined;

            // remove selected blocks
            if (kind === "blocks") {
                this.remove();
            }
            // clear the selected cells, last first
            else if (kind === "cells") {
                const cells = [...this.selectedCells()]
                    .map((key) => present(this.indexOf(key), `the cell '${key}'`))
                    .toSorted((left, right) => right - left);
                for (const cell of cells) {
                    const start = this.start(nth(this.current(), cell));
                    this.#change({ from: start, to: this.end(cell), insert: "" });
                }
                this.select(this.from());
            }
            // erase a range
            else if (from !== to) {
                this.eraseAt(from, to);
            }
            // turn back, unnest, or join at a line's start
            else if (direction === "backward" && from === this.start(line)) {
                this.#join(index);
            }
            // join the next line at a line's end
            else if (direction === "forward" && from === this.end(index)) {
                this.#join(index + 1);
            }
            // open the formula before the caret as TeX
            else if (direction === "backward" && tex !== undefined) {
                this.#change({ from: from - 1, to: from, insert: `$${tex}` });
                this.select(from + tex.length);
            }
            // erase one character
            else {
                const end = this.end(index);
                const before = this.characters(this.start(line), from);
                const after = this.characters(from, end);
                const [last] = [...GRAPHEMES.segment(before)].slice(-1);
                const [next] = GRAPHEMES.segment(after);
                const erased = present(
                    direction === "backward" ? last : next,
                    "a character to erase",
                );
                const size = erased.segment.length;
                this.eraseAt(
                    direction === "backward" ? from - size : from,
                    direction === "backward" ? from : from + size,
                );
            }
        });
    }

    /** Turn the selected lines into a block type. */
    turn({ type, value }: Pick<TextBlockNode, "type" | "value">): boolean {
        // keep a table's cells, which are no blocks of their own
        if (this.isCell) {
            return false;
        }

        this.edit(() => {
            // read the lines and whether the type has text
            this.#materialize();
            const index = this.lineIndex(this.from());
            const last = this.lineIndex(this.to());
            const line = nth(this.current(), index);
            const isVoid = this.contentOf({ type }) === "none";
            const next = this.current()[index + 1];

            // turn each selected line with text
            if (!isVoid) {
                for (const each of this.current().slice(index, last + 1)) {
                    if (this.contentOf(each) !== "none") {
                        this.#set(this.start(each) - 1, { type, value, depth: each.depth });
                    }
                }
            }
            // put a line with no text before the first line
            else if (this.start(line) !== this.end(index)) {
                const at = this.start(line) - 1;
                this.#change({ from: at, to: at, insert: { type, value, depth: line.depth } });
            }
            // replace an empty line's node
            else {
                this.#set(this.start(line) - 1, { type, value, depth: line.depth });
                if (next === undefined) {
                    this.select(this.start(line));
                    this.split();
                } else {
                    this.select(this.start(next));
                }
            }
        });

        return true;
    }

    /** Break a row of code at the selection, with its indentation. */
    #breakCode(): void {
        const from = this.from();
        const row =
            this.characters(this.start(this.lineAt(from)), from)
                .split("\n")
                .at(-1) ?? "";
        this.write(`\n${INDENTATION.exec(row)?.[0] ?? ""}`);
    }

    /** Indent or unindent the selected rows of code by a tab. */
    #indentCode(start: number, by: 1 | -1): void {
        this.edit(() => {
            // find the start of each selected row
            const from = this.from();
            const to = this.to();
            const code = this.characters(start, to);
            const first = start + code.lastIndexOf("\n", from - start - 1) + 1;
            const starts = [first];
            for (let at = first; at < to; at += 1) {
                if (code[at - start] === "\n") {
                    starts.push(at + 1);
                }
            }

            // write a tab at a caret
            if (by === 1 && from === to) {
                this.write("\t");

                return;
            }

            // add or remove a tab at each row, last first
            const changed = starts.filter((at) => by === 1 || code[at - start] === "\t");
            for (const at of changed.toReversed()) {
                this.#change({
                    from: at,
                    to: by === 1 ? at : at + 1,
                    insert: by === 1 ? "\t" : "",
                });
            }

            // select the same characters
            const moved = (offset: number) =>
                offset +
                by * changed.filter((at) => (by === 1 ? at <= offset : at < offset)).length;
            const { anchor, head } = this.selected();
            this.select(moved(anchor), moved(head));
        });
    }

    /** Insert spans over the selection. */
    insert(spans: readonly TextSpan[]): void {
        // write only text and inline nodes into a single-line text
        if (this.schema.isLine) {
            this.edit(() => {
                const from = this.from();
                this.#change({ from, to: this.to(), insert: "" });
                this.select(
                    this.writeAt(
                        from,
                        spans.filter((span) => !("node" in span) || !TextNode.isBlock(span.node)),
                    ),
                );
            });

            return;
        }
        this.edit(() => {
            // go into the column the caret is at
            this.#materialize();
            if (LAYOUT.has(this.lineAt(this.from()).type)) {
                this.#land();
            }

            // erase the selection
            const from = this.from();
            this.#change({ from, to: this.to(), insert: "" });
            const index = this.lineIndex(from);
            const line = nth(this.current(), index);
            const lines = this.schema.split(spans);
            const [head, ...rest] = lines;
            if (head === undefined) {
                return;
            }

            // replace an empty line with the lines
            const depthOf = (each: Line) => Math.min(line.depth + each.depth, TEXT_DEPTH);
            if (this.start(line) === this.end(index)) {
                this.#set(this.start(line) - 1, {
                    type: head.type,
                    value: head.value,
                    depth: depthOf(head),
                });
                const end = rest.reduce(
                    (at, each) => this.writeAt(at, this.spans({ ...each, depth: depthOf(each) })),
                    this.writeAt(this.start(line), head.spans),
                );
                const texts = this.current().slice(index, index + lines.length);
                const first = texts.find((each) => this.contentOf(each) !== "none");
                this.select(
                    this.contentOf(head) === "none" && first !== undefined
                        ? this.start(first)
                        : end,
                );

                return;
            }

            // put block lines before a line the caret starts, leaving no empty line
            const isHeadText = this.contentOf(head) !== "none";
            if (!isHeadText && from === this.start(line)) {
                const end = lines.reduce(
                    (at, each) => this.writeAt(at, this.spans({ ...each, depth: depthOf(each) })),
                    this.start(line) - 1,
                );
                this.select(end + 1);

                return;
            }

            // write the first line at the caret
            const caret = isHeadText ? this.writeAt(from, head.spans) : from;
            const whole = isHeadText ? rest : lines;
            if (whole.length === 0) {
                this.select(caret);

                return;
            }

            // split off the rest of the line, then insert the other lines
            const last = nth(whole, whole.length - 1);
            const isLastText = this.contentOf(last) !== "none";
            this.#change({
                from: caret,
                to: caret,
                insert: { type: line.type, value: line.value, depth: line.depth },
            });
            const end = (isLastText ? whole.slice(0, -1) : whole).reduce(
                (at, each) => this.writeAt(at, this.spans({ ...each, depth: depthOf(each) })),
                caret,
            );

            // append the rest of the line to the last line
            if (isLastText) {
                this.#set(end, { type: last.type, value: last.value, depth: depthOf(last) });
                this.select(this.writeAt(end + 1, last.spans));
            } else {
                this.select(end + 1);
            }
        });
    }

    /** Duplicate the selected lines after the last one. */
    duplicate(): boolean {
        this.edit(() => {
            // insert the copies and select them
            const first = this.lineIndex(this.from());
            const last = this.last(this.lineIndex(this.to()));
            const lines = this.current().slice(first, last + 1);
            const start = this.end(last);
            const end = this.writeAt(
                start,
                lines.flatMap((line) => this.spans(line)),
            );
            if (this.selected().kind === "blocks") {
                this.selectBlocks(last + 1, last + lines.length);
            } else {
                this.select(start + 1, end);
            }
        });

        return true;
    }

    /** Read a line as the spans that write it: its node, then its text. */
    spans({ type, value, depth, spans }: Line): TextSpan[] {
        return [{ node: { type, value, depth } }, ...spans];
    }

    /** Remove the selected lines and their nested blocks. */
    remove(): boolean {
        this.edit(() => {
            // erase from the first line's node to the last nested block
            const first = this.lineIndex(this.from());
            const last = this.last(this.lineIndex(this.to()));
            const start = this.start(nth(this.current(), first));
            this.#change({ from: Math.max(start - 1, 0), to: this.end(last), insert: "" });

            // put the caret in the next line, else at the end
            const next = this.current()[first];
            this.select(next === undefined ? this.length() : this.start(next));
        });

        return true;
    }

    /** Move the selected lines past their sibling. */
    move(by: 1 | -1): boolean {
        this.edit(() => {
            // read the lines and the sibling
            this.#materialize();
            const first = this.lineIndex(this.from());
            const last = this.last(this.lineIndex(this.to()));
            const lines = this.current();
            const depth = nth(lines, first).depth;
            const before = lines.findLastIndex((line, at) => at < first && line.depth <= depth);
            const after = lines[last + 1];

            // move them before or after the sibling
            const from = this.start(nth(lines, first)) - 1;
            const to = this.end(last);
            if (by === -1 && before !== -1) {
                this.#move(from, to, this.start(nth(lines, before)) - 1);
            } else if (by === 1 && after !== undefined) {
                this.#move(from, to, this.end(this.last(last + 1)));
            }
        });

        return true;
    }

    /** Move the selected lines and their nested blocks before another line, or to the end. */
    moveTo(before: number): void {
        this.edit(() => {
            // skip a move into themselves
            this.#materialize();
            const lines = this.current();
            const first = this.lineIndex(this.from());
            const last = this.last(this.lineIndex(this.to()));
            if (before >= first && before <= last + 1) {
                return;
            }

            // move them before the other line, or to the end
            const target = lines[before];
            this.#move(
                this.start(nth(lines, first)) - 1,
                this.end(last),
                target === undefined ? this.length() : this.start(target) - 1,
            );
        });
    }

    /** Indent or unindent the selected lines, or step through cells. */
    indent(by: 1 | -1): boolean {
        // step to the next or previous cell
        const line = this.lineAt(this.from());
        if (line.type === CELL) {
            present(this.table(), "a table around the caret").step(by, this);

            return true;
        }
        // indent code by a tab
        else if (this.contentOf(line) === "code") {
            this.#indentCode(this.start(line), by);

            return true;
        }

        // read the lines and the deepest allowed depth
        const first = this.lineIndex(this.from());
        const last = this.last(this.lineIndex(this.to()));
        const lines = this.current();
        const depth = nth(lines, first).depth;
        const sibling = lines.findLast((each, at) => at < first && each.depth <= depth);
        const isNestable =
            sibling !== undefined &&
            sibling.depth === depth &&
            this.schema.block(sibling.type)?.children !== "none";
        if ((by === 1 && (!isNestable || depth >= TEXT_DEPTH)) || (by === -1 && depth === 0)) {
            return true;
        }

        // move each line by one level
        this.edit(() => {
            for (const each of this.current().slice(first, last + 1)) {
                const next = clamp(each.depth + by, TEXT_DEPTH);
                this.#set(this.start(each) - 1, {
                    type: each.type,
                    value: each.value,
                    depth: next,
                });
            }
        });

        return true;
    }

    /** List the indexes of the selected todo lines. */
    todos(): readonly number[] {
        const index = this.lineIndex(this.from());
        const last = this.lineIndex(this.to());

        return this.current()
            .slice(index, last + 1)
            .flatMap((line, offset) => (line.type === "todo" ? [index + offset] : []));
    }

    /** Check the selected todos, or uncheck them all once every one is checked. */
    check(): void {
        // read whether every selected todo is checked
        const todos = this.todos();
        const isChecked = (index: number) =>
            TextValue.todo.parse(nth(this.current(), index).value).isChecked;
        const isAll = todos.every(isChecked);

        // flip them together in one edit
        this.edit(() => {
            for (const index of todos) {
                this.change(index, { isChecked: !isAll });
            }
        });
    }

    /** Change the value of a line's block, such as a todo's check. */
    change(index: number, value: TextBlockNode["value"]): void {
        this.edit(() => {
            const line = nth(this.current(), index);
            this.#set(this.start(line) - 1, { type: line.type, value, depth: line.depth });
        });
    }

    /** Toggle a mark type over the selection. */
    toggle(type: TextMarkType): boolean {
        // store the mark at a caret for the next characters
        const from = this.from();
        const to = this.to();
        if (from === to) {
            const isMarked =
                this.#stored.get(type.name) ?? this.isMarked(type.name, from - 1, from);
            this.#stored = new Map([...this.#stored, [type.name, !isMarked]]);
        }
        // remove the type if every character has it, else add it
        else {
            this.mark(type, this.isMarkedThroughout(type.name) ? null : true);
        }

        return true;
    }

    /** Mark the selection or the selected cells with a value, or null to unmark. */
    mark(type: TextMarkType, value: JsonValue): void {
        this.edit(() => {
            for (const [from, to] of this.ranges()) {
                this.#mark(from, to, type, value);
            }
        });
    }

    /** Read a mark type's value on the character after an offset. */
    markAt(type: string, offset: number): JsonValue | undefined {
        // walk the line's spans
        const line = this.lineAt(offset);
        let at = this.start(line);
        for (const span of line.spans) {
            const length = "text" in span ? span.text.length : 1;
            if (offset < at + length) {
                return "text" in span ? span.marks?.[type] : undefined;
            }
            at += length;
        }

        return undefined;
    }

    /** Find the link a caret stands inside, with its first and last offset. */
    linkAt(
        offset: number,
    ): { readonly from: number; readonly to: number; readonly href: string } | undefined {
        // join the line's neighboring spans of one address, as other marks split a link
        const line = this.lineAt(offset);
        let from = this.start(line);
        let to = from;
        let href: string | undefined;
        for (const span of line.spans) {
            const value = "text" in span ? span.marks?.[TextType.link.name] : undefined;
            const own = value === undefined ? undefined : TextValue.link.parse(value).href;
            if (own !== href) {
                // stop after the link around the caret
                if (href !== undefined && from < offset && offset < to) {
                    break;
                }
                from = to;
                href = own;
            }
            to += "text" in span ? span.text.length : 1;
        }

        return href !== undefined && from < offset && offset < to ? { from, to, href } : undefined;
    }

    /** Report whether every character between two offsets has a mark type. */
    isMarked(type: string, from: number, to: number): boolean {
        // check each character in the range
        const lines = this.current();
        let isCovered = false;
        for (let index = this.lineIndex(from); index <= this.lineIndex(to); index += 1) {
            const line = nth(lines, index);
            let at = this.start(line);
            for (const span of line.spans) {
                const length = "text" in span ? span.text.length : 1;
                const isOverlapping = at < to && at + length > from;
                if (isOverlapping && "text" in span) {
                    if (span.marks?.[type] === undefined) {
                        return false;
                    }
                    isCovered = true;
                }
                at += length;
            }
        }

        return isCovered;
    }

    /** Report whether all selected text has a mark type, empty cells aside. */
    isMarkedThroughout(type: string): boolean {
        const ranges = this.ranges();

        return ranges.length > 0 && ranges.every(([from, to]) => this.isMarked(type, from, to));
    }

    /** Report whether the caret is in a table's cell, which takes text alone. */
    get isCell(): boolean {
        return this.lineAt(this.from()).type === CELL;
    }

    /** Read the table at the selection. */
    table(): TextTable | undefined {
        return TextTable.around(this.current(), this.lineIndex(this.from()));
    }

    /** Notify the listeners of a change. */
    #notify(change: TextStateChange): void {
        for (const listener of this.#listeners) {
            listener(change);
        }
    }

    /** Build the undo selection of the edges as they are, which restores them here. */
    #undoSelection(): UndoSelection {
        const { edges } = this;
        const anchored = this.#rope();

        return {
            restore: () => this.restore(edges, anchored),
            read: () => this.#undoSelection(),
        };
    }

    /** Read the transaction's rope, else the text's. */
    #rope(): TextRope {
        return this.#transaction?.rope ?? this.#text.read();
    }

    /** Read the open transaction. */
    #open(): TextTransaction {
        return present(this.#transaction, "an open transaction of the text editor");
    }

    /** Replace the visible elements between two offsets. */
    #change(change: TextChange): void {
        this.#open().change(change);
    }

    /** Replace the node at an offset. */
    #set(offset: number, node: TextNode): void {
        this.#open().set(offset, node);
    }

    /** Mark a range with a value, or null to unmark. */
    #mark(from: number, to: number, type: TextMarkType, value: JsonValue): void {
        this.#open().mark(from, to, type, value);
    }

    /** Move a range to another offset. */
    #move(from: number, to: number, at: number): void {
        this.#open().move(from, to, at);
    }

    /** Mark the text between Markdown characters and remove the characters. */
    #enclose(caret: number, whole: string, inner: string, type: TextMarkType): void {
        // remove the closing then the opening characters
        const ends = (whole.length - inner.length) / 2;
        const start = caret - (whole.length - 1);
        if (ends > 1) {
            this.#change({ from: caret - (ends - 1), to: caret, insert: "" });
        }
        this.#change({ from: start, to: start + ends, insert: "" });

        // mark the text and stop the mark at the caret
        this.#mark(start, start + inner.length, type, true);
        this.select(start + inner.length);
        this.#stored = new Map([[type.name, false]]);
    }

    /** Link the address typed up to an offset, except in code or where it is linked already. */
    #linkTyped(offset: number): void {
        // read the address before the offset
        const line = this.lineAt(offset);
        const written = this.characters(this.start(line), offset);
        const href = TYPED_ADDRESS.exec(written)?.[1];
        if (href === undefined || !URL.canParse(href) || this.contentOf(line) === "code") {
            return;
        }

        // link it where the text takes links
        const from = this.start(line) + written.lastIndexOf(href);
        const to = from + href.length;
        const isTaken = [TextType.link.name, TextType.code.name].some((name) =>
            this.isMarked(name, from, to),
        );
        if (!isTaken && this.#offered.has(TextType.link.name)) {
            this.#mark(from, to, TextType.link, { href });
        }
    }

    /** Link the selected text, or write the address as a link. */
    linkTo(href: string): void {
        this.edit(() => {
            // write the address at a caret
            const from = this.from();
            const to = this.to();
            if (from === to) {
                this.#change({ from, to, insert: href });
            }

            // link the text and stop the link at the caret
            const end = from === to ? from + href.length : to;
            this.#mark(from, end, TextType.link, { href });
            this.select(end);
            this.#stored = new Map([[TextType.link.name, false]]);
        });
    }

    /** Replace the selection with characters, with no shortcuts. */
    replace(characters: string): void {
        this.edit(() => {
            const from = this.from();
            this.#change({ from, to: this.to(), insert: characters });
            this.select(from + characters.length);
        });
    }

    /** Erase between two offsets. */
    eraseAt(from: number, to: number): void {
        this.#change({ from, to, insert: "" });
        this.select(from);
    }

    /** Turn a line back, unnest it, or join it to the line before. */
    #join(index: number): void {
        // stop at the text's edges and between cells
        const lines = this.current();
        const line = lines[index];
        const previous = lines[index - 1];
        if (line === undefined || this.start(line) === 0 || line.type === CELL) {
            return;
        }

        // go into the last cell of a table before the line
        if (previous?.type === "tableCell") {
            this.select(this.end(index - 1));
        }
        // turn a line back into a paragraph
        else if (line.type !== "paragraph" && this.contentOf(line) !== "none") {
            this.select(this.start(line));
            this.turn(PARAGRAPH);
        }
        // unnest a nested paragraph
        else if (line.depth > 0 && this.contentOf(line) !== "none") {
            this.select(this.start(line));
            this.indent(-1);
        }
        // select an empty line before as a block
        else if (previous !== undefined && this.contentOf(previous) === "none") {
            this.selectBlocks(index - 1, index - 1);
        }
        // join the text to the line before
        else {
            this.eraseAt(this.start(line) - 1, this.start(line));
        }
    }

    /** Write spans at an offset and return their end. */
    writeAt(offset: number, spans: readonly TextSpan[]): number {
        return spans.reduce((at, span) => {
            // write text with its marks
            if ("text" in span) {
                this.#change({ from: at, to: at, insert: span.text });
                const end = at + span.text.length;
                for (const type of this.schema.marks.values()) {
                    const value = span.marks?.[type.name];
                    if (value !== undefined) {
                        this.#mark(at, end, type, value);
                    } else if (this.markAt(type.name, at) !== undefined) {
                        this.#mark(at, end, type, null);
                    }
                }

                return end;
            }

            // write a node
            this.#change({ from: at, to: at, insert: span.node });

            return at + 1;
        }, offset);
    }

    /** Give a first line with no node a paragraph node. */
    #materialize(): void {
        // skip a first line with a node
        const [first] = this.current();
        if (first !== undefined && first.key !== "") {
            return;
        }
        const { anchor, head, kind } = this.selected();
        this.#change({ from: 0, to: 0, insert: { ...PARAGRAPH, depth: 0 } });
        this.#place(anchor + 1, head + 1, kind);
    }

    /** Read the ranges of text the selection covers, none for a caret, an empty cell or code. */
    ranges(): readonly (readonly [number, number])[] {
        // cover each selected cell's text, else the selection around its code
        const { kind } = this.selected();
        const ranges =
            kind === "cells"
                ? [...this.selectedCells()].map((key) => {
                      const index = present(this.indexOf(key), `the cell '${key}'`);

                      return [this.start(nth(this.current(), index)), this.end(index)] as const;
                  })
                : this.#aroundCode(this.from(), this.to());

        return ranges.filter(([from, to]) => from < to);
    }

    /** Split a range at its lines of code, which take no marks. */
    #aroundCode(from: number, to: number): readonly (readonly [number, number])[] {
        // end a range before each line of code and start the next after it
        const ranges: (readonly [number, number])[] = [];
        const last = this.lineIndex(to);
        let start = from;
        for (let index = this.lineIndex(from); index <= last; index += 1) {
            const line = nth(this.current(), index);
            if (this.contentOf(line) === "code") {
                ranges.push([start, this.start(line) - 1]);
                start = this.end(index) + 1;
            }
        }

        return [...ranges, [start, to]];
    }

    /** Read the keys of the selected cells. */
    selectedCells(): ReadonlySet<string> {
        const range = this.selected();
        const cells = range.kind === "cells" ? this.covered(range) : [];

        return new Set(cells.map(({ key }) => key));
    }

    /** List the lines of a selection by offsets, in order: those between its edges, or its cells. */
    covered({ anchor, head, kind }: TextRange<number>): readonly TextLine[] {
        // list every line between the edges
        const lines = this.current();
        const [first, last] = [this.lineIndex(anchor), this.lineIndex(head)];
        if (kind !== "cells") {
            return lines.slice(Math.min(first, last), Math.max(first, last) + 1);
        }

        // find both cells in their table
        const table = TextTable.around(lines, first);
        const from = table?.place(first);
        const to = table?.place(last);
        if (table === undefined || from === undefined || to === undefined) {
            return [];
        }

        // take each cell between them
        const cells: TextLine[] = [];
        for (let row = Math.min(from.row, to.row); row <= Math.max(from.row, to.row); row += 1) {
            for (
                let column = Math.min(from.column, to.column);
                column <= Math.max(from.column, to.column);
                column += 1
            ) {
                const cell = table.cell(row, column);
                if (cell !== undefined) {
                    cells.push(nth(lines, cell));
                }
            }
        }

        return cells;
    }

    /** Extend the selection by a row or column, as an arrow key does. */
    stretch(key: string, kind: TextSelectionKind): boolean {
        // find the head's cell and the step
        const { anchor, head } = this.selected();
        const lines = this.current();
        const index = this.lineIndex(head);
        const table = TextTable.around(lines, index);
        const place = table?.place(index);
        const step = ARROW_STEPS[key];
        const isEdge =
            head === (step?.column === 1 ? this.end(index) : this.start(nth(lines, index)));
        if (table === undefined || place === undefined || step === undefined) {
            return false;
        } else if (step.column !== 0 && kind !== "cells" && !isEdge) {
            return false;
        }

        // select up to the target cell
        const cell = table.cell(place.row + step.row, place.column + step.column) ?? index;
        this.select(anchor, this.end(cell));

        return true;
    }

    /** Read a rope once: its lines, their keys and its characters. */
    read(rope: TextRope): Reading {
        // read each rope once
        if (rope === this.#reading.rope) {
            return this.#reading;
        }

        // read each chunk again only when it or its carried marks changed
        const lines: TextLine[] = [];
        const characters: string[] = [];
        const offsets = new Map<TextSequence, number>([[EMPTY_CHUNK, 0]]);
        let carried: readonly TextMark[] = [];
        let types: readonly string[] = [];
        let offset = 0;
        for (const [index, chunk] of rope.chunks.entries()) {
            const cached = this.#chunks.get(chunk);
            const reading =
                cached !== undefined && isSameMarks(cached.carried, carried)
                    ? cached
                    : this.#readChunk(rope, index, carried);

            // continue the last line with a first line without a key
            const first = reading.lines[0];
            const last = lines.at(-1);
            const isContinued = first !== undefined && first.key === "" && last !== undefined;
            if (isContinued) {
                lines[lines.length - 1] = this.#joined(last, first);
            }

            // add the other lines, repaired
            const repair = this.#repaired(chunk, reading, types, isContinued);
            for (const line of repair.lines) {
                lines.push(line);
            }

            // note where the chunk starts, and what stays open at its end
            offsets.set(chunk, offset);
            characters.push(reading.characters);
            carried = reading.open;
            types = repair.open;
            offset += nth(rope.lengths, index);
        }

        // give an empty text one empty line
        const read = lines.length === 0 ? [this.#empty(rope)] : lines;
        this.#reading = new Reading(rope, read, characters, offsets);

        return this.#reading;
    }

    /** Find the offset of a line's text in the text, right after its node. */
    start(line: TextLine): number {
        const chunk = present(this.#chunkOf.get(line), `the chunk of the line '${line.key}'`);

        return line.offset + present(this.#reading.offsets.get(chunk), "the chunk's offset");
    }

    /** Repair a chunk's lines, reusing the repair while the carried types match. */
    #repaired(
        chunk: TextSequence,
        reading: ChunkReading,
        carried: readonly string[],
        isContinued: boolean,
    ): Repair {
        // reuse the repair while the carried types match
        const cached = this.#repairs.get(reading);
        if (
            cached !== undefined &&
            cached.isContinued === isContinued &&
            isSameTypes(cached.carried, carried)
        ) {
            return cached;
        }

        // repair the lines but a continued first line, and note their chunk
        const own = isContinued ? reading.lines.slice(1) : reading.lines;
        const { lines, open } = this.schema.repair(own, carried);
        for (const line of lines) {
            this.#chunkOf.set(line, chunk);
        }

        // remember the repair by the reading
        const repair = { carried, isContinued, lines, open };
        this.#repairs.set(reading, repair);

        return repair;
    }

    /** Build the one line of an empty text, in its first chunk or an empty one. */
    #empty(rope: TextRope): TextLine {
        // place a fresh empty line in the first chunk
        const chunk = rope.chunks[0] ?? EMPTY_CHUNK;
        const line = { ...EMPTY_LINE };
        this.#chunkOf.set(line, chunk);

        return line;
    }

    /** Join a line across two chunks, reusing the join while both sides stay. */
    #joined(left: TextLine, right: TextLine): TextLine {
        // reuse the join while both sides stay
        const cached = this.#joins.get(left);
        if (cached?.right === right) {
            return cached.line;
        }

        // join in the left side's chunk, reusing equal spans
        const spans = this.#same(left.key, TextSequence.join(left.spans, right.spans));
        const line = { ...left, spans };
        this.#chunkOf.set(line, present(this.#chunkOf.get(left), "the left side's chunk"));
        this.#joins.set(left, { right, line });

        return line;
    }

    /** Reuse a line's last spans while equal, so only changed lines render. */
    #same(key: string, spans: readonly TextSpan[]): readonly TextSpan[] {
        // compare with the spans read last for the key
        const before = this.#spans.get(key);
        const isSame = before !== undefined && JSON.stringify(before) === JSON.stringify(spans);
        const same = isSame ? before : spans;
        this.#spans.set(key, same);

        return same;
    }

    /** Read a chunk's lines and characters, and remember them by the chunk. */
    #readChunk(rope: TextRope, index: number, carried: readonly TextMark[]): ChunkReading {
        // read the lines, keeping equal spans of keyed lines
        const chunk = nth(rope.chunks, index);
        const read = rope.lines(index, this.schema, carried);
        const lines = read.lines.map((line) =>
            line.key === "" ? line : { ...line, spans: this.#same(line.key, line.spans) },
        );
        for (const line of lines) {
            this.#chunkOf.set(line, chunk);
        }

        // remember the reading by the chunk
        const reading = { carried, lines, open: read.open, characters: chunk.text() };
        this.#chunks.set(chunk, reading);

        return reading;
    }

    /** Nest lines into blocks, reusing unchanged blocks. */
    nest(lines: readonly TextLine[]): readonly TextBlock[] {
        // build each level, innermost first
        const build = (from: number, depth: number): { blocks: TextBlock[]; next: number } => {
            // take this depth's lines and the lines under them
            const blocks: TextBlock[] = [];
            let at = from;
            while (at < lines.length && nth(lines, at).depth >= depth) {
                // build the blocks under a line that has any
                const line = nth(lines, at);
                const isLeaf = at + 1 >= lines.length || nth(lines, at + 1).depth <= line.depth;
                const inner = isLeaf ? undefined : build(at + 1, line.depth + 1);
                const children = inner?.blocks ?? NO_BLOCKS;

                // reuse the line's block while its blocks stay
                const before = this.#nested.get(line);
                const isSame =
                    before !== undefined &&
                    before.blocks.length === children.length &&
                    before.blocks.every((block, index) => block === children[index]);
                const { key, type, value, spans } = line;
                const block = isSame ? before : { key, type, value, spans, blocks: children };
                this.#nested.set(line, block);
                blocks.push(block);
                at = inner?.next ?? at + 1;
            }

            return { blocks, next: at };
        };

        return build(0, 0).blocks;
    }
}

/** Report whether a line folds its nested blocks: a toggle, or a heading that toggles. */
function isToggle(line: TextLine): boolean {
    return (
        line.type === "toggle" ||
        (line.type === "heading" && TextValue.heading.parse(line.value).isToggle)
    );
}

/** Read the value of the line Enter starts after a line, with next's fields reset. */
function continued(line: TextLine, next: JsonObject): JsonObject {
    const { value } = line;
    if (!JsonValue.isObject(value)) {
        throw new TypeError(
            `the block ${line.type} is invalid: it continues without an object value`,
        );
    }

    return { ...value, ...next };
}

/** Report whether two lists of line types are equal. */
function isSameTypes(left: readonly string[], right: readonly string[]): boolean {
    return left.length === right.length && left.every((type, index) => type === right[index]);
}

/** Report whether two lists hold the same marks in order. */
function isSameMarks(left: readonly TextMark[], right: readonly TextMark[]): boolean {
    return left.length === right.length && left.every((mark, index) => mark === right[index]);
}

/** Clamp a value between zero and a maximum. */
function clamp(value: number, largest: number): number {
    return Math.min(Math.max(value, 0), largest);
}

/** Cut spans between two offsets; a node counts as one. */
function cropped(spans: readonly TextSpan[], from: number, to: number): TextSpan[] {
    let at = 0;

    return spans.flatMap((span): TextSpan[] => {
        // cut each span to the offsets
        const length = "text" in span ? span.text.length : 1;
        const start = Math.max(from - at, 0);
        const end = Math.min(to - at, length);
        at += length;
        if (end <= start) {
            return [];
        }

        return "text" in span ? [{ ...span, text: span.text.slice(start, end) }] : [span];
    });
}

/** A line to write: its block type, value, depth and text. */
type Line = ReturnType<TextSchema["split"]>[number];
