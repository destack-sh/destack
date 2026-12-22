import { ObjectAppearance, type ObjectType } from "@destack/object";
import type { JsonObject } from "@destack/schema";
import { Frame } from "../frame.ts";
import { Page } from "../page.ts";
import type { Terminal } from "../terminal.ts";

/** The margin a drawing starts at, beside the gutter's words. */
const MARGIN = "  ";

/** The space between two columns. */
const GAP = "  ";

/** The width a drawing takes when the terminal reports none: 80 columns, the VT100's. */
const DEFAULT_COLUMNS = 80;

/** The widest card of a gallery. */
const GALLERY_CARD = 24;

/** Cards of one width laid out beside each other. */
export const CardGrid = {
    /** Draw as many cards in a row as fit a terminal, a blank line below rows of tall cards. */
    lines(
        cards: readonly (readonly string[])[],
        width: number,
        terminal: Pick<Terminal, "columns">,
    ): string[] {
        // fit as many as the terminal's width takes
        const room = (terminal.columns ?? DEFAULT_COLUMNS) - MARGIN.length + GAP.length;
        const perLine = Math.max(1, Math.floor(room / (width + GAP.length)));
        const blank = " ".repeat(width);
        const gap = cards.some((card) => card.length > 1) ? [blank] : [];

        // draw each row of cards to the height of its tallest
        const lines: string[] = [];
        for (let index = 0; index < cards.length; index += perLine) {
            const row = cards.slice(index, index + perLine);
            const height = Math.max(...row.map((card) => card.length));
            lines.push(
                ...Array.from({ length: height }, (_, line) =>
                    row.map((card) => card[line] ?? blank).join(GAP),
                ),
                ...gap,
            );
        }

        return lines;
    },
};

/** A gallery drawn for a terminal: cards in as many columns as fit. */
export const GalleryPage = {
    /** Draw a gallery as a page: one object line per row. */
    of(frame: Frame, rows: readonly JsonObject[], type: ObjectType): Page {
        const placed = rows.map((row) => ({ row, depth: 0, indent: "", guide: "" }));

        return new Page([], frame.lines(placed, type, [], "id"), frame.counted(rows, type));
    },

    /** Draw one card per row in as many columns as fit. */
    draw(frame: Frame, rows: readonly JsonObject[], type: ObjectType): string {
        const cards = rows.map((row) => frame.card(row, type, GALLERY_CARD, []));

        return CardGrid.lines(cards, GALLERY_CARD, frame.terminal)
            .map((line) => `${MARGIN}${line}`.trimEnd())
            .join("\n")
            .trimEnd();
    },

    /** Write each row's id and title for a program. */
    records(frame: Frame, rows: readonly JsonObject[], type: ObjectType): string[][] {
        return rows.map((row) => [ObjectAppearance.word(type, row), frame.titleText(type, row)]);
    },
};
