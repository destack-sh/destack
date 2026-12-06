import type { ObjectType, ObjectView } from "@destack/object";
import type { JsonObject } from "@destack/schema";
import { type DrawnGroup, Frame, type HeadedGroup } from "../frame.ts";
import { Page } from "../page.ts";

/** A list drawn for a terminal: one object line per row, under its group's heading. */
export const ListPage = {
    /** Draw a list as a page: each group's heading over its lines, or the lines alone. */
    of(frame: Frame, rows: readonly JsonObject[], view: ObjectView, type: ObjectType): Page {
        // draw the lines alone without groups
        if (view.groupBy === undefined || view.groupBy.length === 0) {
            const placed = rows.map((row) => ({ row, depth: 0, guide: "" }));

            return new Page([], frame.lines(placed, type, [], "id"), frame.counted(rows, type));
        }

        // draw each group's value and count over its inner groups or its objects' lines
        const drawn = (group: HeadedGroup, outer: string): DrawnGroup => {
            const key = `${outer}${Frame.key(group.choice.value)}`;

            return {
                key,
                heading: `${group.choice.title} ${frame.terminal.style("dim", String(group.rows.length))}`,
                rows: group.rows,
                groups: group.groups.map((inner) => drawn(inner, `${key}/`)),
            };
        };
        const groups = frame.groups(rows, view, type).map((group) => drawn(group, ""));

        return frame.grouped(groups, type, view.groupBy, [], rows);
    },
};
