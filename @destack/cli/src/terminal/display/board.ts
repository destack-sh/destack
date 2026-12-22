import { ObjectAppearance, type ObjectType, Layout } from "@destack/object";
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
        by: readonly string[],
    ): string {
        // write each column's heading, then its inner groups' dim headings over their cards
        const cards = (group: HeadedGroup): string[] =>
            group.groups.length === 0
                ? group.rows.flatMap((row) => frame.card(row, type, width, by))
                : group.groups.flatMap((inner) => [
                      Cell.fit(
                          {
                              ...Cell.plain(`${inner.choice.title} ${inner.rows.length}`),
                              paint: (text) => frame.terminal.style("dim", text),
                          },
                          width,
                      ),
                      ...cards(inner),
                  ]);
        const drawn = groups.map((group) => [
            Cell.fit(
                {
                    ...Cell.plain(`${group.choice.title} ${group.rows.length}`),
                    paint: (text) => frame.terminal.style("bold", text),
                },
                width,
            ),
            ...cards(group),
        ]);
        const height = Math.max(...drawn.map((each) => each.length));

        return Array.from({ length: height }, (_, line) =>
            `${MARGIN}${drawn.map((each) => each[line] ?? " ".repeat(width)).join(GAP)}`.trimEnd(),
        ).join("\n");
    },

    /** Write each row's column values, id and title for a program. */
    records(
        frame: Frame,
        rows: readonly JsonObject[],
        layout: Layout,
        type: ObjectType,
    ): string[][] {
        // write each row under the keys of its groups, outermost first
        const records = (group: HeadedGroup, outer: readonly string[]): string[][] => {
            const keys = [...outer, Frame.key(group.choice.value ?? "")];

            return group.groups.length === 0
                ? group.rows.map((row) => [
                      ...keys,
                      ObjectAppearance.word(type, row),
                      frame.titleText(type, row),
                  ])
                : group.groups.flatMap((inner) => records(inner, keys));
        };

        // write each row alone in a list without groups, after its depth where the layout nests,
        //  else under its groups' keys
        const nesting = Frame.nesting(layout, type);
        if (
            (layout.groupBy === undefined || layout.groupBy.length === 0) &&
            nesting !== undefined
        ) {
            return Frame.placed(rows, nesting, 0, "").map(({ row, depth }) => [
                String(depth),
                ObjectAppearance.word(type, row),
                frame.titleText(type, row),
            ]);
        } else if (layout.groupBy === undefined || layout.groupBy.length === 0) {
            return rows.map((row) => [
                ObjectAppearance.word(type, row),
                frame.titleText(type, row),
            ]);
        }

        return frame.groups(rows, layout, type).flatMap((group) => records(group, []));
    },
};
