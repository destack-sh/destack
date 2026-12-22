import { ObjectAppearance, type ObjectType } from "@destack/object";
import { type JsonObject, present, TimeScale } from "@destack/schema";
import { Axis } from "../axis.ts";
import { Cell } from "../cell.ts";
import { Frame } from "../frame.ts";
import { Page, type PageLine } from "../page.ts";

/** The margin a drawing starts at, beside the gutter's words. */
const MARGIN = "  ";

/** The space between two columns. */
const GAP = "  ";

/** The width a drawing takes when the terminal reports none: 80 columns, the VT100's. */
const DEFAULT_COLUMNS = 80;

/** The widest label a timeline gives its rows. */
const TIMELINE_LABEL = 40;

/** The fewest cells a timeline's bars take, so a narrow terminal still shows their order. */
const MINIMUM_BAR = 10;

/** The length from which an axis shows dates in place of elapsed time, two days. */
const DATED_LENGTH = 2 * 24 * 60 * 60 * 1000;

/** The mark after a failed bar, visible without color. */
const FAILED = "✗";

/** A timeline drawn for a terminal: bars on one time axis, nested as the type nests them. */
export const TimelinePage = {
    /** Draw a timeline page: a tick axis, one bar per timed row, and a summary. */
    of(frame: Frame, rows: readonly JsonObject[], type: ObjectType): Page {
        // nest the rows as the type nests them, and place the timed ones on one axis
        const { terminal } = frame;
        const timed = present(type.timed, `the times of ${type.name}`);
        const { nesting } = type;
        const placed = Frame.placed(rows, nesting, 0, "");
        const axis = timed.axis(
            placed.map((each) => each.row),
            frame.context.moment,
        );
        if (axis === undefined) {
            return new Page(
                [],
                [],
                `${MARGIN}${terminal.style("dim", `no ${type.plural} with a start and an end`)}`,
            );
        }

        // pair each entry with its place in the tree, its label and its duration
        const guides = new Map(placed.map((each) => [each.row, each]));
        const drawn = axis.entries.map((entry) => ({
            ...present(guides.get(entry.row), "the guide of an entry"),
            ...entry,
            label: frame.cells(type, entry.row, [Frame.title(type)])[0] ?? Cell.plain(""),
            duration: terminal.localization.duration(entry.end - entry.start),
            isFailed: type.outcome(entry.row) === "failure",
        }));

        // fit the labels, the bars, the durations and the failure marks into the width
        const columns = terminal.columns ?? DEFAULT_COLUMNS;
        const labelWidth = Math.min(
            TIMELINE_LABEL,
            Math.max(...drawn.map((each) => Cell.width(each.guide) + Cell.width(each.label.text))),
        );
        const durationWidth = Math.max(...drawn.map((each) => each.duration.length));
        const markWidth = drawn.some((each) => each.isFailed) ? FAILED.length + 1 : 0;
        const barWidth = Math.max(
            MINIMUM_BAR,
            columns - MARGIN.length - labelWidth - durationWidth - markWidth - 2 * GAP.length,
        );
        const indent = `${MARGIN}${" ".repeat(labelWidth)}${GAP}`;

        // mark the critical path when objects nest, and draw the axis over a rule
        const critical =
            nesting === undefined || drawn.every((each) => each.depth === 0)
                ? new Set<JsonObject>()
                : timed.critical(nesting, rows, frame.context.moment);
        const length = axis.window.end - axis.window.start;
        const ruler =
            length >= DATED_LENGTH
                ? Axis.days(axis.window, barWidth, frame.context.moment.timeZone, terminal.locale)
                : Axis.ruler(length, barWidth, terminal.localization);
        const header = [ruler.labels, ruler.rule].map(
            (line) => `${indent}${terminal.style("dim", line)}`,
        );

        // draw each bar in eighths of a cell, the critical path bright, a failure red
        const lines = drawn.map((each, index): PageLine => {
            // paint by the bar's standing
            const bar = Axis.bar(
                TimeScale.at(axis.window, each.start),
                TimeScale.at(axis.window, each.end),
                barWidth,
            );
            const isCritical = critical.has(each.row);
            const paint = (written: string) =>
                each.isFailed
                    ? terminal.tone("failed", written)
                    : isCritical || critical.size === 0
                      ? terminal.tone("accent", written)
                      : terminal.style("dim", written);

            // place the label, the bar, the duration and a failure's mark
            const label = Cell.fit(
                each.isFailed ? { ...each.label, paint } : each.label,
                Math.max(1, labelWidth - Cell.width(each.guide)),
            );
            const after = " ".repeat(Math.max(0, barWidth - bar.offset - bar.width));
            const duration = terminal.style("dim", each.duration.padStart(durationWidth));
            const mark = each.isFailed ? ` ${terminal.tone("failed", FAILED)}` : "";

            return {
                key: nesting === undefined ? String(index) : Frame.key(each.row[nesting.id]),
                depth: each.depth,
                row: each.row,
                text: `${MARGIN}${terminal.style("dim", each.guide)}${label}${GAP}${" ".repeat(bar.offset)}${paint(bar.text)}${after}${GAP}${duration}${mark}`,
            };
        });

        // sum up the count and length, the critical path and the failures
        const failures = drawn.filter((each) => each.isFailed).length;
        const summary = [
            `${drawn.length} ${type.plural} over ${terminal.localization.duration(length)}`,
            ...(critical.size === 0 ? [] : [`${critical.size} on the critical path`]),
            ...(failures === 0 ? [] : [`${failures} failed`]),
        ].join(" · ");

        return new Page(header, lines, `${MARGIN}${terminal.style("dim", summary)}`);
    },

    /** Write each timed row's start, end, id and title for a program. */
    records(frame: Frame, rows: readonly JsonObject[], type: ObjectType): string[][] {
        // read the times, then each timed row
        const timed = present(type.timed, `the times of ${type.name}`);

        return (timed.axis(rows, frame.context.moment)?.entries ?? []).map((each) => [
            new Date(each.start).toISOString(),
            new Date(each.end).toISOString(),
            ObjectAppearance.word(type, each.row),
            frame.titleText(type, each.row),
        ]);
    },
};
