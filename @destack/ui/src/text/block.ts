import type { Component } from "@destack/view";
import { TextCodeBlock } from "./code.tsx";
import { TextMathBlock } from "./math.tsx";
import { TextContentsBlock } from "./contents.tsx";
import type { TextBlockProperties } from "./context.ts";
import { TextHeadingBlock, TextToggleBlock } from "./heading.tsx";
import { TextColumnsBlock, TextColumnBlock, TextDividerBlock } from "./layout.tsx";
import { TextListBlock, TextTodoBlock } from "./list.tsx";
import { TextBookmarkBlock, TextEmbedBlock, TextImageBlock } from "./media.tsx";
import { TextCalloutBlock, TextQuoteBlock } from "./quote.tsx";
import { TextTableBlock } from "./table.tsx";

/** The kit's block components by block type. */
export const TEXT_BLOCKS: Readonly<Record<string, Component<TextBlockProperties>>> = {
    heading: TextHeadingBlock,
    list: TextListBlock,
    todo: TextTodoBlock,
    quote: TextQuoteBlock,
    callout: TextCalloutBlock,
    toggle: TextToggleBlock,
    codeBlock: TextCodeBlock,
    mathBlock: TextMathBlock,
    divider: TextDividerBlock,
    columns: TextColumnsBlock,
    column: TextColumnBlock,
    table: TextTableBlock,
    image: TextImageBlock,
    embed: TextEmbedBlock,
    bookmark: TextBookmarkBlock,
    contents: TextContentsBlock,
};
