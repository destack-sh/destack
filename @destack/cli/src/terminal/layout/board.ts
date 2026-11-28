import { type ObjectType, ObjectView } from "@destack/object";
import type { JsonObject } from "@destack/schema";
import { Cell } from "../cell.ts";
import { Frame, type HeadedGroup } from "../frame.ts";

/** The margin a drawing starts at, beside the gutter's words. */
const MARGIN = "  ";

/** The space between two columns. */
const GAP = "  ";

/** A board drawn for a terminal: one column per value, its cards under it. */
export const BoardPage = {
    /** Draw a board's columns side by side, a heading over each column's cards. */
    draw(
        frame: Frame,
        groups: readonly HeadedGroup[],
        type: ObjectType,
        width: number,
        by: string,
    ): string {
        // write each column's heading, then each card's title over its key fields
        const drawn = groups.map((group) => [
            Cell.fit(
                {
                    ...Cell.plain(`${group.choice.title} ${group.rows.length}`),
                    paint: (text) => frame.terminal.style("bold", text),
                },
                width,
            ),
            ...group.rows.flatMap((row) => frame.card(row, type, width, [by])),
        ]);
        const height = Math.max(...drawn.map((each) => each.length));

        return Array.from({ length: height }, (_, line) =>
            `${MARGIN}${drawn.map((each) => each[line] ?? " ".repeat(width)).join(GAP)}`.trimEnd(),
        ).join("\n");
    },

    /** Write each row's column value and title for a program. */
    records(
        frame: Frame,
        rows: readonly JsonObject[],
        view: ObjectView,
        type: ObjectType,
    ): string[][] {
        return frame
            .groups(rows, view, type)
            .flatMap((group) =>
                group.rows.map((row) => [
                    Frame.key(group.choice.value ?? ""),
                    frame.titleText(type, row),
                ]),
            );
    },
};
