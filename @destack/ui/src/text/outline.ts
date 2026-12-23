import { type TextBlock, TextValue } from "@destack/object";

/** A heading of a text. */
export interface TextHeading {
    /** The heading's block. */
    readonly block: TextBlock;
    /** The level, one the largest. */
    readonly level: number;
    /** The ancestor blocks, outermost first. */
    readonly path: readonly TextBlock[];
}

/** Headings of a text. */
export const TextHeading = {
    /** List the headings in blocks, in order, with their ancestors. */
    list(blocks: readonly TextBlock[], path: readonly TextBlock[] = []): TextHeading[] {
        return blocks.flatMap((block) => {
            const heading =
                block.type === "heading" ? TextValue.heading.parse(block.value) : undefined;

            return [
                ...(heading === undefined ? [] : [{ block, level: heading.level, path }]),
                ...TextHeading.list(block.blocks, [...path, block]),
            ];
        });
    },
};
