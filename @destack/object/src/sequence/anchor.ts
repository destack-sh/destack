import { schema } from "@destack/schema";
import { TextElement } from "./element.ts";

/** An edge of a mark or selection: a side of an element, or the start or end of the whole text. */
export type TextAnchor =
    | {
          /** The element the edge binds to. */
          readonly element: TextElement;
          /** The side of the element the edge sits on. */
          readonly side: "before" | "after";
      }
    | {
          /** The text's start or end. */
          readonly edge: "start" | "end";
      };

/** An edge of a mark or selection. */
export const TextAnchor: schema.Schema<TextAnchor> = schema.union([
    schema.object({
        /** The element the edge binds to. */
        element: TextElement,
        /** The side of the element the edge sits on. */
        side: schema.enum(["before", "after"]),
    }),
    schema.object({
        /** The text's start or end. */
        edge: schema.enum(["start", "end"]),
    }),
]);

/** A selection's kind: text, lines as blocks, or table cells. */
export type TextSelectionKind = "text" | "blocks" | "cells";

/** A selection in a text: where it started, where the caret is, and what it selects. */
export type TextRange<Edge = TextAnchor> = {
    /** The edge the selection started at. */
    readonly anchor: Edge;
    /** The edge with the caret. */
    readonly head: Edge;
    /** Whether it selects text, lines as blocks, or cells. */
    readonly kind: TextSelectionKind;
};

/** Verbs on selections in a text. */
export const TextRange = {
    /** Report whether two selections by offsets are the same. */
    isSame(left: TextRange<number>, right: TextRange<number>): boolean {
        return left.anchor === right.anchor && left.head === right.head && left.kind === right.kind;
    },
};

/** A selection in a text field, as presence and comments store it. */
export type TextSelection = TextRange & {
    /** The text field. */
    readonly field: string;
};

/** A selection in a text field. */
export const TextSelection: schema.Schema<TextSelection> = schema.object({
    /** The text field. */
    field: schema.string().min(1),
    /** The edge the selection started at. */
    anchor: TextAnchor,
    /** The edge the selection ends at, the cursor. */
    head: TextAnchor,
    /** Whether it selects text, lines as blocks, or cells. */
    kind: schema.enum(["text", "blocks", "cells"]),
});
