import type { Component } from "@destack/view";
import { CodeBlockView } from "./code.tsx";
import { MathBlockView } from "./math.tsx";
import { ContentsView } from "./contents.tsx";
import type { TextBlockProperties } from "./context.ts";
import { HeadingView, ToggleView } from "./heading.tsx";
import { ColumnsView, ColumnView, DividerView } from "./layout.tsx";
import { ListView, TodoView } from "./list.tsx";
import { BookmarkView, EmbedView, ImageView } from "./media.tsx";
import { CalloutView, QuoteView } from "./quote.tsx";
import { TableView } from "./table.tsx";

/** The kit's block components by block type. */
export const TEXT_BLOCKS: Readonly<Record<string, Component<TextBlockProperties>>> = {
    heading: HeadingView,
    list: ListView,
    todo: TodoView,
    quote: QuoteView,
    callout: CalloutView,
    toggle: ToggleView,
    codeBlock: CodeBlockView,
    mathBlock: MathBlockView,
    divider: DividerView,
    columns: ColumnsView,
    column: ColumnView,
    table: TableView,
    image: ImageView,
    embed: EmbedView,
    bookmark: BookmarkView,
    contents: ContentsView,
};
