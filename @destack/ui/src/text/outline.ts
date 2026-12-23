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

    /** Report whether two lists have the same headings, their blocks unchanged. */
    isSame(left: readonly TextHeading[], right: readonly TextHeading[]): boolean {
        return (
            left.length === right.length &&
            left.every((heading, index) => {
                // compare the ancestors, then the heading itself
                const before = [...heading.path, heading.block];
                const other = right[index];
                const after = other === undefined ? [] : [...other.path, other.block];

                return (
                    before.length === after.length &&
                    before.every((block, depth) => block === after[depth])
                );
            })
        );
    },
};
