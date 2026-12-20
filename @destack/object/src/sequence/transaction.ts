import { type JsonValue, present } from "@destack/schema";
import type { TextAnchor } from "./anchor.ts";
import { TextChange, type TextEdit } from "./edit.ts";
import type { TextNode } from "./element.ts";
import type { TextRope } from "./rope.ts";
import type { TextMarkType } from "./schema.ts";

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

    /** Move the visible elements between two offsets to another offset. */
    move(from: number, to: number, at: number): void {
        this.#apply([this.#rope.move(from, to, at)]);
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
