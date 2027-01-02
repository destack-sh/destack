import type { Direction } from "@destack/locale";
import { JsonValue, schema } from "@destack/schema";
import { TextSpan } from "./mark.ts";

/** The first letter of a text. */
const LETTER = /\p{L}/u;

/** The blocks of Unicode for scripts that run from right to left. */
const RIGHT_TO_LEFT =
    /[\u{590}-\u{8ff}\u{fb1d}-\u{fdff}\u{fe70}-\u{feff}\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]/u;

/** A block of a text, such as a heading, with the blocks in it. */
export type TextBlock = {
    /** What tells it from its siblings as the text changes: an element, an object or a place. */
    readonly key: string;
    /** The type, such as heading. */
    readonly type: string;
    /** The type's value, such as a heading's level. */
    readonly value: JsonValue;
    /** The text, with its marks and inline nodes. */
    readonly spans: readonly TextSpan[];
    /** The blocks in it, such as a list item's. */
    readonly blocks: readonly TextBlock[];
};

/** A block as one line before nesting: its node, depth and text. */
export type TextLine = Omit<TextBlock, "blocks"> & {
    /** The nesting depth, zero at the top. */
    readonly depth: number;
    /** The offset of its text in the chunk it was read from, right after its node. */
    readonly offset: number;
};

/** A block of a text, such as a heading, with the blocks in it. */
const TextBlockSchema: schema.Schema<TextBlock> = schema.lazy(() =>
    schema.object({
        /** What tells it from its siblings. */
        key: schema.string(),
        /** The type. */
        type: schema.string().min(1),
        /** The type's value. */
        value: schema.json(),
        /** The text. */
        spans: schema.array(TextSpan),
        /** The blocks in it. */
        blocks: schema.array(TextBlockSchema),
    }),
);

/** Blocks of a text, and how they read. */
export const TextBlock = Object.assign(TextBlockSchema, {
    /** Nest lines under the less deep lines before them. */
    nested(
        lines: readonly Pick<TextLine, "key" | "type" | "value" | "spans" | "depth">[],
    ): TextBlock[] {
        // track the open blocks by depth, innermost last
        const roots: TextBlock[] = [];
        const open: TextBlock[][] = [];
        for (const { key, type, value, spans, depth } of lines) {
            // add each line to the open block one level up, else to the root
            open.length = Math.min(open.length, depth);
            const into: TextBlock[] = [];
            (open.at(-1) ?? roots).push({ key, type, value, spans, blocks: into });
            open.push(into);
        }

        return roots;
    },

    /** Keep the blocks of before that are the same, so what draws them leaves them. */
    kept(blocks: readonly TextBlock[], before: readonly TextBlock[]): TextBlock[] {
        // find each by its key
        const byKey = new Map(before.map((block) => [block.key, block]));

        return blocks.map((block) => {
            // take a same block as it was, else one with the same spans and blocks in it
            const last = byKey.get(block.key);
            if (last === undefined || last === block) {
                return block;
            }
            const inner = TextBlock.kept(block.blocks, last.blocks);
            const spans = block.spans.map((span, index) => {
                const known = last.spans[index];

                return known !== undefined && JsonValue.equals(known, span) ? known : span;
            });
            const isSame =
                block.type === last.type &&
                JsonValue.equals(block.value, last.value) &&
                spans.length === last.spans.length &&
                spans.every((span, index) => span === last.spans[index]) &&
                inner.length === last.blocks.length &&
                inner.every((each, index) => each === last.blocks[index]);

            return isSame ? last : { ...block, spans, blocks: inner };
        });
    },

    /** Read blocks as plain text, a line for each, a table's cells apart by tabs. */
    plain(blocks: readonly TextBlock[]): string {
        return blocks.map((block) => lineOf(block)).join("");
    },

    /** Read the direction of blocks from their first letter, undefined without one. */
    direction(blocks: readonly TextBlock[]): Direction | undefined {
        for (const block of blocks) {
            // read the block's own text, without the names of what it mentions
            const text = block.spans.map((span) => ("text" in span ? span.text : "")).join("");
            const letter = LETTER.exec(text)?.[0];
            if (letter !== undefined) {
                return RIGHT_TO_LEFT.test(letter) ? "rtl" : "ltr";
            }

            // read the blocks in it
            const inner = TextBlock.direction(block.blocks);
            if (inner !== undefined) {
                return inner;
            }
        }

        return undefined;
    },

    /** Cut blocks where their plain text has a length, whole ones staying as they are. */
    cut(blocks: readonly TextBlock[], length: number): readonly TextBlock[] {
        return Number.isFinite(length) ? cutBlocks(blocks, { left: length }) : blocks;
    },
});

/** Write a block's plain text, the blocks in it under its own. */
function lineOf(block: TextBlock): string {
    const own = TextSpan.plain(block.spans);
    const gap = own !== "" && block.blocks.length > 0 ? "\n" : "";

    return own + gap + TextBlock.plain(block.blocks) + (block.type === "tableCell" ? "\t" : "\n");
}

/** Cut blocks, taking off the characters left what they have. */
function cutBlocks(blocks: readonly TextBlock[], rest: { left: number }): readonly TextBlock[] {
    const kept: TextBlock[] = [];
    for (const block of blocks) {
        // stop at the end, and keep a block that fits as it is
        if (rest.left <= 0) {
            break;
        }
        const { length } = lineOf(block);
        if (length <= rest.left) {
            rest.left -= length;
            kept.push(block);
        }
        // else cut its text, and the blocks in it
        else {
            const spans = cutSpans(block.spans, rest);
            const gap = spans.length > 0 && block.blocks.length > 0 ? 1 : 0;
            rest.left -= gap;
            kept.push({ ...block, spans, blocks: cutBlocks(block.blocks, rest) });
            rest.left = 0;
        }
    }

    return kept;
}

/** Cut spans, taking off the characters left what they have. */
function cutSpans(spans: readonly TextSpan[], rest: { left: number }): readonly TextSpan[] {
    const kept: TextSpan[] = [];
    for (const span of spans) {
        if (rest.left <= 0) {
            break;
        }
        const { length } = TextSpan.plain([span]);
        kept.push(
            "text" in span && length > rest.left
                ? { ...span, text: span.text.slice(0, rest.left) }
                : span,
        );
        rest.left -= length;
    }

    return kept;
}
