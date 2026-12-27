import { type JsonValue, nth, present } from "@destack/schema";
import type { TextAnchor } from "./anchor.ts";
import { TextChange, type TextEdit } from "./edit.ts";
import type { TextNode } from "./element.ts";
import type { TextMark } from "./mark.ts";
import type { TextRope } from "./rope.ts";
import type { TextExpand, TextMarkType } from "./schema.ts";

/** Where a writer types: its run, the offset of its next element, and its count of marks. */
export interface TextWriter {
    /** The run it types into. */
    readonly run: string;
    /** The offset of the next element in its run. */
    readonly offset: number;
    /** The count of marks added on its run, which sets the next mark identifier. */
    readonly marks: number;
}

/** The edits of one action; each applies to the draft before the next. */
export class TextTransaction {
    /** The run it types into. */
    readonly #run: string;
    /** The edits in order. */
    readonly edits: TextEdit[];
    /** The text with the edits. */
    #rope: TextRope;
    /** The offset of the next element in its run. */
    #offset: number;
    /** The count of marks added on its run, which sets the next mark identifier. */
    #marks: number;

    /** Start a transaction on a text, typing where a writer is. */
    constructor(rope: TextRope, writer: TextWriter) {
        // start with no edits
        this.#run = writer.run;
        this.edits = [];
        this.#rope = rope;
        this.#offset = writer.offset;
        this.#marks = writer.marks;
    }

    /** The text with the edits. */
    get rope(): TextRope {
        return this.#rope;
    }

    /** The writer after the edits, which the next transaction continues. */
    get writer(): TextWriter {
        return { run: this.#run, offset: this.#offset, marks: this.#marks };
    }

    /** Replace the visible elements between two offsets with characters or one node. */
    change(change: TextChange): void {
        const edits = this.#rope.change(change, { run: this.#run, offset: this.#offset });
        this.#offset += TextChange.inserted(change);
        this.#apply(edits);
    }

    /** Replace the node at an offset, such as a paragraph with a heading. */
    set(offset: number, node: TextNode): void {
        const element = present(this.#rope.element(offset), `the text's element at ${offset}`);
        this.#apply([{ set: element, node }]);
    }

    /** Mark a range with a value, or null to unmark. */
    mark(from: number, to: number, type: TextMarkType, value: JsonValue): void {
        // anchor the range by the type's growth, with an identifier on the run
        const range = this.#rope.range(from, to, type.expand);
        this.#marks += 1;
        const id = `${this.#run}.${String(this.#marks)}`;
        this.#apply([{ mark: { id, type: type.name, value, ...range, order: null } }]);
    }

    /** Move the visible elements between two offsets to another offset, with their marks. */
    move(from: number, to: number, at: number): void {
        // read each mark's offsets before the move
        const before = this.#rope;
        const marks = before.read().marks.map((mark) => ({
            mark,
            start: before.offset(mark.start),
            end: before.offset(mark.end),
        }));
        this.#apply([before.move(from, to, at)]);

        // anchor each mark again over the stretches its elements moved to
        for (const { mark, start, end } of marks) {
            const stretches = TextTransaction.#moved(start, end, { from, to, at });
            this.#follow(mark, stretches);
        }
    }

    /** Anchor a mark again over stretches of offsets, where they differ from its own. */
    #follow(mark: TextMark, stretches: readonly { from: number; to: number }[]): void {
        // keep a mark that still covers its one stretch
        const [first, ...rest] = stretches;
        const from = this.#rope.offset(mark.start);
        const to = this.#rope.offset(mark.end);
        if (first === undefined || (rest.length === 0 && first.from === from && first.to === to)) {
            return;
        }

        // replace the mark over the first stretch, keeping its order
        const expand = TextTransaction.#expand(mark);
        const edits: TextEdit[] = [
            { unmark: [mark] },
            { mark: { ...mark, ...this.#rope.range(first.from, first.to, expand) } },
        ];

        // add a mark of the same order over each other stretch
        for (const stretch of rest) {
            this.#marks += 1;
            const id = `${this.#run}.${String(this.#marks)}`;
            const range = this.#rope.range(stretch.from, stretch.to, expand);
            edits.push({ mark: { ...mark, id, ...range } });
        }
        this.#apply(edits);
    }

    /** Read how a mark grows from its edges: outside its elements where it grows. */
    static #expand(mark: TextMark): TextExpand {
        // grow past an edge anchored to a neighbour or the text's end
        const isGrowingBefore = "edge" in mark.start || mark.start.side === "after";
        const isGrowingAfter = "edge" in mark.end || mark.end.side === "before";
        if (isGrowingBefore && isGrowingAfter) {
            return "both";
        } else if (isGrowingBefore) {
            return "before";
        }

        return isGrowingAfter ? "after" : "none";
    }

    /** Map a range of offsets through a move, as the stretches it lands in, in order. */
    static #moved(
        start: number,
        end: number,
        move: { readonly from: number; readonly to: number; readonly at: number },
    ): { from: number; to: number }[] {
        // cut the range where the move cuts the text
        const cuts = [start, move.from, move.to, move.at, end].filter(
            (offset, index, all) =>
                offset >= start && offset <= end && all.indexOf(offset) === index,
        );
        const points = cuts.toSorted((left, right) => left - right);

        // map each piece, joining pieces that land next to each other
        const stretches: { from: number; to: number }[] = [];
        for (const [index, from] of points.slice(0, -1).entries()) {
            const to = nth(points, index + 1);
            const landed = TextTransaction.#position(from, move);
            const last = stretches.at(-1);
            if (last !== undefined && last.to === landed) {
                last.to += to - from;
            } else {
                stretches.push({ from: landed, to: landed + to - from });
            }
        }

        return stretches;
    }

    /** Find where the element at an offset lands after a move. */
    static #position(
        offset: number,
        move: { readonly from: number; readonly to: number; readonly at: number },
    ): number {
        // place a moved element at the target, shifting the others around it
        const size = move.to - move.from;
        if (offset >= move.from && offset < move.to) {
            return (move.at < move.from ? move.at : move.at - size) + offset - move.from;
        } else if (move.at < move.from && offset >= move.at && offset < move.from) {
            return offset + size;
        } else if (move.at >= move.to && offset >= move.to && offset < move.at) {
            return offset - size;
        }

        return offset;
    }

    /** Turn the text into another version: its elements, nodes, order and marks. */
    restore(version: TextRope): void {
        // add, show, hide, set and move the elements
        const other = version.read();
        this.#apply(this.#rope.read().restore(other));

        // remove the marks the version lacks and add its marks with new identifiers,
        //  anchoring each missing element's edge at the same offset
        const kept = new Set(other.marks.map(({ id }) => id));
        const added = this.#rope.read().marks.filter(({ id }) => !kept.has(id));
        const current = new Set(this.#rope.read().marks.map(({ id }) => id));
        const removed = other.marks.filter(({ id }) => !current.has(id));
        if (added.length > 0) {
            this.#apply([{ unmark: added }]);
        }
        for (const mark of removed) {
            this.#marks += 1;
            const id = `${this.#run}.${String(this.#marks)}`;
            const start = this.#anchor(mark.start, version);
            const end = this.#anchor(mark.end, version);
            this.#apply([{ mark: { ...mark, id, start, end, order: null } }]);
        }
    }

    /** Reuse an anchor whose element exists, else anchor the version's offset here. */
    #anchor(anchor: TextAnchor, version: TextRope): TextAnchor {
        // reuse an edge or an existing element
        if ("edge" in anchor || this.#rope.has(anchor.element)) {
            return anchor;
        }

        // anchor the offset to the element after it, else before it
        const offset = version.offset(anchor);
        const element = this.#rope.element(offset);

        return anchor.side === "before" && element !== undefined
            ? { element, side: "before" }
            : this.#rope.anchor(offset);
    }

    /** Apply edits to the draft and record them. */
    #apply(edits: readonly TextEdit[]): void {
        for (const edit of edits) {
            this.#rope = this.#rope.apply(edit);
            this.edits.push(edit);
        }
    }
}
