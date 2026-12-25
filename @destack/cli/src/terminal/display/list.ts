import { type ObjectType, Layout } from "@destack/object";
import type { JsonObject } from "@destack/schema";
import { type DrawnGroup, Frame, type HeadedGroup } from "../frame.ts";
import { Page } from "../page.ts";

/** A list drawn for a terminal: one object line per row, under its group's heading. */
export const ListPage = {
    /** Draw a list as a page: each group's heading over its lines, or the lines alone. */
    of(frame: Frame, rows: readonly JsonObject[], layout: Layout, type: ObjectType): Page {
        // draw the lines alone without groups, nested where the layout nests
        const nesting = Frame.nesting(layout, type);
        if (layout.groupBy === undefined || layout.groupBy.length === 0) {
            const placed = Frame.placed(rows, nesting, 0, "");
            const exclude = nesting === undefined ? [] : [nesting.id, nesting.parent];

            return new Page(
                [],
                frame.lines(placed, type, exclude, "id"),
                frame.counted(rows, type),
            );
        }

        // draw each group's value and count over its inner groups or its objects' lines
        const drawn = (group: HeadedGroup, outer: string): DrawnGroup => {
            const key = `${outer}${Frame.key(group.choice.value)}`;

            return {
                key,
                title: group.choice.title,
                heading: `${group.choice.title} ${frame.terminal.style("dim", String(group.rows.length))}`,
                rows: group.rows,
                groups: group.groups.map((inner) => drawn(inner, `${key}/`)),
            };
        };
        const groups = frame.groups(rows, layout, type).map((group) => drawn(group, ""));

        return frame.grouped(groups, type, Layout.values(layout), [], rows, nesting);
    },
};
