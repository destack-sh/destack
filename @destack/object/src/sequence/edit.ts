import { schema } from "@destack/schema";
import { TextElement, type TextRun, TextNode } from "./element.ts";
import { TEXT_SPANS, TextMark, TextSpan } from "./mark.ts";

/** One change to a text: an insertion, deletion, restoration, move, node change or mark. */
export type TextEdit =
    | {
          /** Insert a run's characters, or one node, right after an element or at the start. */
          readonly insert: string | TextNode;
          /** The run's identifier. */
          readonly run: string;
          /** The offset of the first inserted element in its run. */
          readonly start: number;
          /** The element the run follows, absent at the start. */
          readonly after?: TextElement;
      }
    | {
          /** Delete the pieces of runs the editor saw, each as the tombstone length it leaves. */
          readonly delete: readonly TextRun[];
      }
    | {
          /** Restore deleted pieces with their characters or nodes. */
          readonly restore: readonly TextRun[];
      }
    | {
          /** Move pieces of runs after an element, in order. */
          readonly move: readonly TextRun[];
          /** The element they follow, absent at the start. */
          readonly after?: TextElement;
      }
    | {
          /** Replace the node at an element. */
          readonly set: TextElement;
          /** The node it becomes. */
          readonly node: TextNode;
      }
    | {
          /** Add a mark for the store to order. */
          readonly mark: TextMark;
      }
    | {
          /** Remove marks. */
          readonly unmark: readonly TextMark[];
      };

/** A piece of one run deleted or moved: its first element and its length. */
const DeletedPiece = schema.object({
    /** The run the elements were inserted in. */
    run: schema.string().min(1),
    /** The offset of the piece's first element within its run. */
    start: schema.number().int().nonnegative(),
    /** The piece's length. */
    text: schema.number().int().positive(),
});

/** A piece of one run restored: its first element and its characters or node. */
const RestoredPiece = schema.union([
    schema.object({
        /** The run the elements were inserted in. */
        run: schema.string().min(1),
        /** The offset of the piece's first element within its run. */
        start: schema.number().int().nonnegative(),
        /** The piece's characters. */
        text: schema.string().min(1),
    }),
    schema.object({
        /** The run the node was inserted in. */
        run: schema.string().min(1),
        /** The node's offset within its run. */
        start: schema.number().int().nonnegative(),
        /** The node. */
        node: TextNode,
    }),
]);

/** One change to a text. */
export const TextEdit: schema.Schema<TextEdit> = schema.union([
    schema.object({
        /** Insert a run's characters, or one node, right after an element or at the start. */
        insert: schema.union([schema.string().min(1), TextNode]),
        /** The run's identifier. */
        run: schema.string().min(1),
        /** The offset the inserted elements start at in their run. */
        start: schema.number().int().nonnegative(),
        /** The element the run follows, absent at the start. */
        after: TextElement.exactOptional(),
    }),
    schema.object({
        /** Delete the pieces of runs the editor saw, each as the tombstone length it leaves. */
        delete: schema.array(DeletedPiece).min(1),
    }),
    schema.object({
        /** Restore deleted pieces with their characters or nodes. */
        restore: schema.array(RestoredPiece).min(1),
    }),
    schema.object({
        /** Move pieces of runs after an element, in order. */
        move: schema.array(DeletedPiece).min(1),
        /** The element they follow, absent at the start. */
        after: TextElement.exactOptional(),
    }),
    schema.object({
        /** Replace the node at an element. */
        set: TextElement,
        /** The node it becomes. */
        node: TextNode,
    }),
    schema.object({
        /** Add a mark. */
        mark: TextMark,
    }),
    schema.object({
        /** Remove marks. */
        unmark: schema.array(TextMark).min(1),
    }),
]);

/** A replacement of a passage of a text by spans. */
export interface TextReplacement {
    /** The passage to find, which the text has once, absent to append. */
    readonly find?: readonly TextSpan[];
    /** The spans in its place. */
    readonly text: readonly TextSpan[];
}

/** A replacement of a passage of a text by spans. */
export const TextReplacement: schema.Schema<TextReplacement> = schema.object({
    /** The passage to find, absent to append. */
    find: schema.array(TextSpan).min(1).max(TEXT_SPANS).exactOptional(),
    /** The spans in its place. */
    text: schema.array(TextSpan).max(TEXT_SPANS),
});

/** A replacement of visible text between two offsets. */
export interface TextChange {
    /** The offset the change starts at. */
    readonly from: number;
    /** The offset the replaced characters end before. */
    readonly to: number;
    /** The characters inserted at the start, or one node. */
    readonly insert: string | TextNode;
}

/** Replacements of visible text. */
export const TextChange = {
    /** Count the visible elements a change inserts; a node counts as one. */
    inserted(change: Pick<TextChange, "insert">): number {
        return typeof change.insert === "string" ? change.insert.length : 1;
    },

    /** Find the one replacement turning a text into another outside their common ends. */
    between(before: string, after: string): TextChange {
        // skip the common start
        let start = 0;
        const shorter = Math.min(before.length, after.length);
        while (start < shorter && before[start] === after[start]) {
            start += 1;
        }

        // skip the common end after the start
        let end = 0;
        while (
            end < shorter - start &&
            before[before.length - 1 - end] === after[after.length - 1 - end]
        ) {
            end += 1;
        }

        // keep each surrogate pair whole inside the change
        if (start > 0 && isPairHalf(before[start - 1], "high")) {
            start -= 1;
        }
        if (end > 0 && isPairHalf(before[before.length - end], "low")) {
            end -= 1;
        }

        return {
            from: start,
            to: before.length - end,
            insert: after.slice(start, after.length - end),
        };
    },
};

/** Tell whether a value is the high or the low half of a UTF-16 surrogate pair. */
export function isPairHalf(value: unknown, half: "high" | "low"): boolean {
    // read one code unit against its half's range
    const code = typeof value === "string" && value.length === 1 ? value.charCodeAt(0) : -1;
    const first = half === "high" ? 0xd800 : 0xdc00;

    return code >= first && code <= first + 0x3ff;
}
