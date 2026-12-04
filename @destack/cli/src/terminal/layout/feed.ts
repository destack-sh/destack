import { LineExporter } from "@destack/environment/line";
import type { ObjectType, ObjectView } from "@destack/object";
import { type JsonObject, type JsonValue, present, schema } from "@destack/schema";
import { Cell } from "../cell.ts";
import { Frame } from "../frame.ts";
import { Page } from "../page.ts";

/** A feed drawn for a terminal: one line per event, oldest first, never cut. */
export const FeedPage = {
    /** Draw a feed as a page: each event's line, oldest first, under no header. */
    of(frame: Frame, rows: readonly JsonObject[], view: ObjectView, type: ObjectType): Page {
        const lines = FeedPage.ordered(rows).map((row) => ({
            key: Frame.key(row["id"]),
            depth: 0,
            row,
            text: FeedPage.line(frame, row, view, type),
        }));

        return new Page([], lines, frame.counted(rows, type));
    },

    /** Draw events as lines alone, oldest first, as a feed appends them. */
    draw(frame: Frame, rows: readonly JsonObject[], view: ObjectView, type: ObjectType): string {
        // write records for a program, else each event's line
        if (!frame.terminal.isTerminal) {
            return frame.records(rows, view, type);
        }

        return FeedPage.ordered(rows)
            .map((row) => FeedPage.line(frame, row, view, type))
            .join("\n");
    },

    /** Write events as records for a program: the time and each field whole, oldest first. */
    records(
        frame: Frame,
        rows: readonly JsonObject[],
        view: ObjectView,
        type: ObjectType,
    ): string[][] {
        const columns = ["time", ...FeedPage.fields(view, type)];

        return FeedPage.ordered(rows).map((row) =>
            frame.cells(type, row, columns).map((cell) => cell.text),
        );
    },

    /** Write an event's line: its time, then each field, choices padded, objects as key=value. */
    line(frame: Frame, row: JsonObject, view: ObjectView, type: ObjectType): string {
        // read the time and each field's cell
        const { terminal } = frame;
        const fields = FeedPage.fields(view, type);
        const [time, ...cells] = frame.cells(type, row, ["time", ...fields]);

        // write each field whole after the time
        const written = fields.map((name, index) => {
            // read the field's value, its cell and its choices' width
            const value = row[name];
            const cell = present(cells[index], `the cell of '${name}'`);
            const width = FeedPage.width(frame, type, name);
            // leave out an absent value
            if (value === undefined || value === null) {
                return "";
            }
            // write an object as its key=value pairs
            else if (isRecord(value)) {
                return LineExporter.attributes(value);
            }
            // pad a choice to its field's longest, so the fields after it line up
            else if (width !== undefined) {
                return cell.paint(cell.text.padEnd(width));
            }
            // write any other value as drawn
            else {
                return cell.paint(cell.text);
            }
        });

        // join them, leaving no padding at the end
        const parts = [
            terminal.style("dim", present(time, "the time cell").text),
            ...written.filter((text) => text !== ""),
        ];

        return parts.join(" ").trimEnd();
    },

    /** Read the fields an entry shows after its time: the view's, else the title and card ones. */
    fields(view: ObjectView, type: ObjectType): readonly string[] {
        return view.fields ?? [Frame.title(type), ...type.card];
    },

    /** Read the width of a field's longest choice, absent for a field without choices. */
    width(frame: Frame, type: ObjectType, name: string): number | undefined {
        const field = type.fields[name];
        const titles = field?.choices?.map(
            (choice) => field.choice(choice.value, frame.terminal.localization).title,
        );

        return titles === undefined
            ? undefined
            : Math.max(...titles.map((title) => Cell.width(title)));
    },

    /** Order events oldest first, by their time. */
    ordered(rows: readonly JsonObject[]): JsonObject[] {
        return rows.toSorted((one, other) => timeOf(one) - timeOf(other));
    },
};

/** Report whether a value is a JSON object, which a line writes as key=value pairs. */
function isRecord(value: JsonValue | undefined): value is { readonly [key: string]: JsonValue } {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Read an event's time, in Unix microseconds. */
function timeOf(row: JsonObject): number {
    return schema.number().parse(row["time"]);
}
