import { type JsonObject, type JsonValue, schema } from "@destack/schema";
import { TextBlock, type TextLine } from "./block.ts";
import { TextNode } from "./element.ts";
import type { TextEdit } from "./edit.ts";
import type { TextMark, TextSpan } from "./mark.ts";

/** How a mark's range grows when text is inserted at its edges. */
export type TextExpand = "before" | "after" | "both" | "none";

/** A type of mark a text schema allows, such as bold or a link. */
export interface TextMarkType {
    /** The type's name. */
    readonly name: string;
    /** How a mark's range grows at its edges. */
    readonly expand: TextExpand;
    /** Whether marks of the type overlap, such as several people's highlights. */
    readonly isMultiple: boolean;
    /** The mark types this one removes where it applies, such as code removing bold. */
    readonly excludes: readonly string[];
    /** The schema of a mark's value, true for a plain style. */
    readonly value: schema.Schema<JsonValue>;
}

/** A block's content: marked text, unmarked code, or nothing. */
export type TextContent = "text" | "code" | "none";

/** The block types allowed in a block: none, any, or some by type. */
export type TextChildren = "none" | "any" | readonly string[];

/** A block type, which starts a line. */
export interface TextBlockType {
    /** The kind of node. */
    readonly kind: "block";
    /** The type's name. */
    readonly name: string;
    /** The schema of a block's value. */
    readonly value: schema.Schema<JsonValue>;
    /** The block's content. */
    readonly content: TextContent;
    /** The block types allowed in it. */
    readonly children: TextChildren;
    /** The block types it may be in; none means anywhere. */
    readonly parents: readonly string[];
    /** The value fields a new line of this type resets on Enter, null to start a paragraph. */
    readonly next: JsonObject | null;
    /** Whether the store indexes the value as a reference, such as an embed. */
    readonly isReferencing: boolean;
}

/** An inline node type, such as a mention. */
export interface TextInlineType {
    /** The kind of node. */
    readonly kind: "inline";
    /** The type's name. */
    readonly name: string;
    /** The schema of a node's value. */
    readonly value: schema.Schema<JsonValue>;
    /** Whether the store indexes the value as a reference, such as a mention. */
    readonly isReferencing: boolean;
}

/** A block or inline node type. */
export type TextNodeType = TextBlockType | TextInlineType;

/** A flat line: its block type, value, depth and text. */
type Line = Pick<TextLine, "type" | "value" | "depth" | "spans">;

/** The paragraph type, for unknown blocks, misplaced blocks and leading text. */
const PARAGRAPH = "paragraph";

/** The value of a plain style: present or absent. */
const STYLE = schema.literal(true);

/** The marks and nodes one text field allows. */
export class TextSchema {
    /** The allowed mark types by name. */
    readonly marks: ReadonlyMap<string, TextMarkType>;
    /** The allowed node types by name. */
    readonly nodes: ReadonlyMap<string, TextNodeType>;
    /** Whether the text is one line, such as a title; it allows no blocks. */
    readonly isLine: boolean;

    /** Allow some mark and node types. */
    constructor(marks: readonly TextMarkType[], nodes: readonly TextNodeType[]) {
        this.marks = new Map(marks.map((type) => [type.name, type]));
        this.nodes = new Map(nodes.map((type) => [type.name, type]));
        this.isLine = nodes.every((type) => type.kind !== "block");
    }

    /** Compose a schema of mark and node types, refusing two types of one name. */
    static of(...types: readonly (TextMarkType | TextNodeType)[]): TextSchema {
        // refuse a name given twice
        const names = types.map((type) => type.name);
        const repeated = names.find((name, index) => names.indexOf(name) !== index);
        if (repeated !== undefined) {
            throw new TypeError(`text type '${repeated}' is declared twice`);
        }

        // split the types into marks and nodes
        return new TextSchema(
            types.filter((type): type is TextMarkType => "expand" in type),
            types.filter((type): type is TextNodeType => "kind" in type),
        );
    }

    /** Declare a mark type, by default a style that grows after its end. */
    static mark(
        name: string,
        options: {
            readonly expand?: TextExpand;
            readonly isMultiple?: boolean;
            readonly excludes?: readonly string[];
            readonly value?: schema.Schema<JsonValue>;
        } = {},
    ): TextMarkType {
        return {
            name,
            expand: options.expand ?? "after",
            isMultiple: options.isMultiple ?? false,
            excludes: options.excludes ?? [],
            value: options.value ?? STYLE,
        };
    }

    /** Declare a block type; by default a text line with no value that allows any nested blocks. */
    static block(
        name: string,
        options: {
            readonly value?: schema.Schema<JsonValue>;
            readonly content?: TextContent;
            readonly children?: TextChildren;
            readonly parents?: readonly string[];
            readonly next?: JsonObject;
            readonly isReferencing?: boolean;
        } = {},
    ): TextBlockType {
        return {
            kind: "block",
            name,
            value: options.value ?? schema.null(),
            content: options.content ?? "text",
            children: options.children ?? "any",
            parents: options.parents ?? [],
            next: options.next ?? null,
            isReferencing: options.isReferencing ?? false,
        };
    }

    /** Declare an inline node type, with no value by default. */
    static inline(
        name: string,
        options: {
            readonly value?: schema.Schema<JsonValue>;
            readonly isReferencing?: boolean;
        } = {},
    ): TextInlineType {
        return {
            kind: "inline",
            name,
            value: options.value ?? schema.null(),
            isReferencing: options.isReferencing ?? false,
        };
    }

    /** Read an allowed block type, undefined otherwise. */
    block(name: string): TextBlockType | undefined {
        const type = this.nodes.get(name);

        return type?.kind === "block" ? type : undefined;
    }

    /** Split spans into lines at block nodes, with leading spans in a paragraph. */
    split(spans: readonly TextSpan[]): Pick<TextLine, "type" | "value" | "depth" | "spans">[] {
        const lines: { type: string; value: JsonValue; depth: number; spans: TextSpan[] }[] = [];
        for (const span of spans) {
            // start a line at a block node, else append to the last line
            const last = lines.at(-1);
            if ("node" in span && TextNode.isBlock(span.node)) {
                const { type, value, depth } = span.node;
                lines.push({ type, value, depth, spans: [] });
            } else if (last === undefined) {
                lines.push({ type: PARAGRAPH, value: null, depth: 0, spans: [span] });
            } else {
                last.spans.push(span);
            }
        }

        return lines;
    }

    /**
     * Repair lines to fit the schema, the same way on every reader.
     *
     * A line of an unknown type becomes a paragraph.
     * A line nests at most one level below the line before.
     * A line nests under the nearest line whose type allows it, else at the top.
     * A line whose type needs a missing parent becomes a paragraph.
     * Carried line types are open before the first line, so a text repairs in parts.
     */
    repair<Item extends Pick<TextLine, "type" | "value" | "depth">>(
        lines: readonly Item[],
        carried: readonly string[] = [],
    ): { readonly lines: Item[]; readonly open: readonly string[] } {
        // track the open line types by depth, innermost last
        const open = [...carried];
        const repaired = lines.map((line) => {
            // read the type, with unknown types as paragraphs
            const known = this.block(line.type);
            const type = known === undefined ? PARAGRAPH : line.type;
            const value = known === undefined ? null : line.value;
            const parents = known?.parents ?? [];

            // close deeper lines, then lines that do not allow the type
            open.length = Math.min(open.length, line.depth);
            while (open.length > 0 && !this.#takes(open.at(-1), type)) {
                open.pop();
            }

            // turn a misplaced type into a paragraph, else nest it
            const parent = open.at(-1);
            const isPlaced =
                parents.length === 0 || (parent !== undefined && parents.includes(parent));
            const placed = isPlaced ? { type, value } : { type: PARAGRAPH, value: null };
            const depth = open.length;
            open.push(placed.type);

            return placed.type === line.type && depth === line.depth && placed.value === line.value
                ? line
                : { ...line, ...placed, depth };
        });

        return { lines: repaired, open };
    }

    /** Report whether a block type allows another in it; the top allows any. */
    #takes(parent: string | undefined, child: string): boolean {
        const children = parent === undefined ? "any" : (this.block(parent)?.children ?? "any");

        return children === "any" || (children !== "none" && children.includes(child));
    }

    /** Require the nodes and the mark of an edit the schema allows. */
    require(edit: TextEdit): void {
        // check an inserted, restored or set node, and an added mark
        if ("insert" in edit && typeof edit.insert !== "string") {
            this.#requireNode(edit.insert);
        } else if ("restore" in edit) {
            for (const piece of edit.restore) {
                if ("node" in piece) {
                    this.#requireNode(piece.node);
                }
            }
        } else if ("set" in edit) {
            this.#requireNode(edit.node);
        } else if ("mark" in edit) {
            this.#requireMark(edit.mark);
        }
    }

    /** Require a valid node of an allowed type. */
    #requireNode(node: TextNode): void {
        // refuse unknown types, wrong depths and invalid values
        const type = this.nodes.get(node.type);
        if (type === undefined) {
            throw new RangeError(`text node ${node.type} is invalid: the field does not allow it`);
        } else if ((type.kind === "block") !== TextNode.isBlock(node)) {
            const rule = type.kind === "block" ? "a block node needs" : "an inline node takes no";
            throw new RangeError(`text node ${node.type} is invalid: '${rule}' depth`);
        } else if (!type.value.safeParse(node.value).success) {
            throw new RangeError(
                `text node ${node.type} is invalid: its value does not match its schema`,
            );
        }
    }

    /** Require a mark the schema allows, with a valid value or null removing a single type. */
    #requireMark(mark: Pick<TextMark, "type" | "value">): void {
        // refuse unknown types and invalid values
        const type = this.marks.get(mark.type);
        if (type === undefined) {
            throw new RangeError(`text mark ${mark.type} is invalid: the field does not allow it`);
        } else if (mark.value === null && type.isMultiple) {
            throw new RangeError(
                `text mark ${mark.type} is invalid: overlapping marks are removed by identifier`,
            );
        } else if (mark.value !== null && !type.value.safeParse(mark.value).success) {
            throw new RangeError(
                `text mark ${mark.type} is invalid: its value does not match its schema`,
            );
        }
    }

    /** Nest spans as blocks, each keyed by its line's place: the inverse of `flatten`. */
    nest(spans: readonly TextSpan[]): TextBlock[] {
        return TextBlock.nested(
            this.split(spans).map((line, index) => ({ ...line, key: String(index) })),
        );
    }

    /**
     * Flatten external blocks, such as pasted Markdown, into allowed spans.
     *
     * Each block becomes its node, with depth for nesting, then its text.
     * A block that has text but is empty takes the text of its first paragraph.
     * Blocks of unknown types become paragraphs, with their nested blocks after them.
     * Disallowed marks and inline nodes are dropped, and code has neither.
     * A field without blocks takes each block's text as a line.
     */
    flatten(blocks: readonly TextBlock[]): TextSpan[] {
        // join the lines of a field without blocks by line breaks
        const lines = this.#flatten(blocks, 0);
        if (this.block("paragraph") === undefined) {
            return lines.flatMap(({ spans }, index) =>
                index === 0 ? spans : [{ text: "\n" }, ...spans],
            );
        }

        // write each line after its block
        return this.repair(lines).lines.flatMap(({ type, value, depth, spans }) => [
            { node: { type, value, depth } },
            ...spans,
        ]);
    }

    /** Flatten blocks at a depth, with nested blocks one deeper. */
    #flatten(blocks: readonly TextBlock[], depth: number): Line[] {
        return blocks.flatMap((block): Line[] => {
            // read the known type and value
            const type = this.block(block.type);
            const parsed = type?.value.safeParse(block.value);
            const spans =
                type?.content === "code" ? plainOf(block.spans) : this.#spans(block.spans);
            const [first, ...rest] = block.blocks;
            const isTaking =
                type?.content !== "none" &&
                spans.length === 0 &&
                first?.type === "paragraph" &&
                first.blocks.length === 0;

            // write a known block, with its first paragraph's text if it has none
            if (type !== undefined && parsed?.success === true) {
                const own = isTaking ? this.#spans(first.spans) : spans;
                const inner = isTaking ? rest : block.blocks;

                return [
                    { type: block.type, value: parsed.data, depth, spans: own },
                    ...this.#flatten(inner, depth + 1),
                ];
            }

            // write any other block as a paragraph of its text
            const paragraph = { type: "paragraph", value: null, depth, spans };

            return [
                ...(spans.length === 0 ? [] : [paragraph]),
                ...this.#flatten(block.blocks, depth),
            ];
        });
    }

    /** Filter spans to the allowed marks and inline nodes. */
    #spans(spans: readonly TextSpan[]): TextSpan[] {
        return spans.flatMap((span): TextSpan[] => {
            // filter the marks to allowed types and values
            if ("text" in span) {
                const marks = Object.entries(span.marks ?? {}).filter(
                    ([name, value]) =>
                        this.marks.get(name)?.value.safeParse(value).success === true,
                );

                return [
                    marks.length === 0
                        ? { text: span.text }
                        : { text: span.text, marks: Object.fromEntries(marks) },
                ];
            }

            // accept inline nodes of allowed types and values
            const type = this.nodes.get(span.node.type);
            const isAllowed =
                type !== undefined &&
                type.kind === "inline" &&
                type.value.safeParse(span.node.value).success;

            return isAllowed ? [span] : [];
        });
    }

    /** Read a mark type the schema allows, refusing an unknown one. */
    markType(type: string): TextMarkType {
        const declared = this.marks.get(type);
        if (declared === undefined) {
            throw new RangeError(`text mark ${type} is invalid: the field does not allow it`);
        }

        return declared;
    }
}

/** The plain text schema: characters alone, no marks and no nodes. */
export const PLAIN_TEXT = new TextSchema([], []);

/** Join spans into one plain stretch, none when empty. */
function plainOf(spans: readonly TextSpan[]): TextSpan[] {
    const text = spans.map((span) => ("text" in span ? span.text : "")).join("");

    return text === "" ? [] : [{ text }];
}
