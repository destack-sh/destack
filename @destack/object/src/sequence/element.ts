import { type JsonValue, schema } from "@destack/schema";

/** A stable element of a sequence: a run and an offset within it. */
export type TextElement = {
    /** The run the element was inserted in, the inserting party's site. */
    readonly run: string;
    /** The element's offset within its run, the site's clock when it inserted the element. */
    readonly offset: number;
};

/** The object replacement character, U+FFFC, which stands for each node. */
export const NODE_CHARACTER = "\uFFFC";

/** The deepest nesting: 16 levels of 1.5em are 384px, over half of a 720px page. */
export const TEXT_DEPTH = 15;

/** A node that starts a line. */
export type TextBlockNode = {
    /** The block's type, such as heading. */
    readonly type: string;
    /** The type's value, such as a heading's level. */
    readonly value: JsonValue;
    /** The nesting depth, zero at the top. */
    readonly depth: number;
};

/** A node within a line's text, such as a mention. */
export type TextInlineNode = {
    /** The node's type, such as mention. */
    readonly type: string;
    /** The type's value, such as the mentioned subject. */
    readonly value: JsonValue;
};

/** A node in place of a character: a block or an inline node. */
export type TextNode = TextBlockNode | TextInlineNode;

/** Consecutive elements of one run in sequence order: characters, a tombstone length or a node. */
export type TextRun =
    | {
          /** The run the elements were inserted in. */
          readonly run: string;
          /** The offset of the piece's first element within its run. */
          readonly start: number;
          /** The piece's characters, or its length once deleted. */
          readonly text: string | number;
      }
    | {
          /** The run the node was inserted in. */
          readonly run: string;
          /** The node's offset within its run. */
          readonly start: number;
          /** The node, one element long. */
          readonly node: TextNode;
      };

/** A stable element of a sequence. */
export const TextElement: schema.Schema<TextElement> = schema.object({
    /** The run the element was inserted in. */
    run: schema.string().min(1),
    /** The element's offset within its run. */
    offset: schema.number().int().nonnegative(),
});

/** A node starting a line. */
export const TextBlockNode: schema.Schema<TextBlockNode> = schema.object({
    /** The block's type. */
    type: schema.string().min(1),
    /** The type's value. */
    value: schema.json(),
    /** The nesting depth. */
    depth: schema.number().int().min(0).max(TEXT_DEPTH),
});

/** A node within a line's text. */
export const TextInlineNode: schema.Schema<TextInlineNode> = schema.object({
    /** The node's type. */
    type: schema.string().min(1),
    /** The type's value. */
    value: schema.json(),
});

/** The schema of a block or inline node. */
const TextNodeSchema: schema.Schema<TextNode> = schema.union([TextBlockNode, TextInlineNode]);

/** Nodes in place of characters. */
export const TextNode = Object.assign(TextNodeSchema, {
    /** Report whether a node starts a line. */
    isBlock(node: TextNode): node is TextBlockNode {
        return "depth" in node;
    },

    /** Read a node in a line: a block node as a line break, an inline node as U+FFFC. */
    line(node: TextNode): string {
        return TextNode.isBlock(node) ? "\n" : NODE_CHARACTER;
    },

    /** Read typed characters in a line, a typed U+FFFC as a space. */
    typed(text: string): string {
        return text.replaceAll(NODE_CHARACTER, " ");
    },
});

/** Consecutive elements of one run in sequence order. */
export const TextRun: schema.Schema<TextRun> = schema.union([
    schema.object({
        /** The run the elements were inserted in. */
        run: schema.string().min(1),
        /** The offset of the piece's first element within its run. */
        start: schema.number().int().nonnegative(),
        /** The piece's characters, or its length once deleted. */
        text: schema.union([schema.string().min(1), schema.number().int().positive()]),
    }),
    schema.object({
        /** The run the node was inserted in. */
        run: schema.string().min(1),
        /** The node's offset within its run. */
        start: schema.number().int().nonnegative(),
        /** The node. */
        node: TextNodeSchema,
    }),
]);
