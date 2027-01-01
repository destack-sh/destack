import type { CanvasGuide, CanvasSnap } from "./state.ts";
import type { CanvasBox } from "./shape.ts";

/** An axis of the canvas. */
type Axis = "x" | "y";

/** A place where a box has equal gaps to its neighbours. */
interface Spacing {
    /** The shift of the box to the place, along the axis. */
    readonly by: number;
    /** The equal gaps at the place, each from one position to another. */
    readonly gaps: readonly (readonly [number, number])[];
}

/** Where a box snaps: to lines of other boxes, to gaps equal to theirs, or to a grid. */
export const Snap = {
    /** Snap a box to the nearest line or equal gap within a distance, with guides along both. */
    toBoxes(
        box: CanvasBox,
        others: readonly CanvasBox[],
        distance: number,
        tolerance: number,
    ): CanvasSnap {
        // shift each axis by what is nearest
        const by = {
            x: shiftOf(box, others, "x", distance),
            y: shiftOf(box, others, "y", distance),
        };
        const moved = { ...box, x: box.x + by.x, y: box.y + by.y };

        return {
            by,
            guides: [
                ...lineGuides(moved, others, "x", tolerance),
                ...lineGuides(moved, others, "y", tolerance),
                ...gapGuides(moved, others, "x", tolerance),
                ...gapGuides(moved, others, "y", tolerance),
            ],
        };
    },

    /** Snap a box's corner to a grid. */
    toGrid(box: CanvasBox, step: number): CanvasSnap {
        const shift = (at: number): number => Math.round(at / step) * step - at;

        return { by: { x: shift(box.x), y: shift(box.y) }, guides: [] };
    },
};

/** Find the shift along an axis to the nearest line or equal gap, zero beyond a distance. */
function shiftOf(
    box: CanvasBox,
    others: readonly CanvasBox[],
    axis: Axis,
    distance: number,
): number {
    // compare every pair of lines, then the equal gaps
    const own = linesOf(box, axis);
    const shifts = [
        ...others.flatMap((other) =>
            linesOf(other, axis).flatMap((line) => own.map((at) => line - at)),
        ),
        ...spacingsOf(box, others, axis).map((spacing) => spacing.by),
    ];

    // take the least, the first of equal ones
    let best = Infinity;
    for (const shift of shifts) {
        best = Math.abs(shift) < Math.abs(best) ? shift : best;
    }

    return Math.abs(best) < distance ? best : 0;
}

/** List guides along the edges and middles a box shares with others on an axis. */
function lineGuides(
    box: CanvasBox,
    others: readonly CanvasBox[],
    axis: Axis,
    tolerance: number,
): CanvasGuide[] {
    const cross = crossOf(axis);

    return linesOf(box, axis).flatMap((at) => {
        // draw the guide across every box with a line there
        const met = others.filter((other) =>
            linesOf(other, axis).some((line) => Math.abs(line - at) < tolerance),
        );
        const ends = [box, ...met].flatMap((each) => [each[cross], endOf(each, cross)]);

        return met.length === 0
            ? []
            : [{ axis, at, from: Math.min(...ends), to: Math.max(...ends) }];
    });
}

/** List guides across the equal gaps around a box on an axis. */
function gapGuides(
    box: CanvasBox,
    others: readonly CanvasBox[],
    axis: Axis,
    tolerance: number,
): CanvasGuide[] {
    // find the equal gaps at the box
    const cross = crossOf(axis);
    const met = spacingsOf(box, others, axis).find(({ by }) => Math.abs(by) < tolerance);
    const at = (box[cross] + endOf(box, cross)) / 2;

    return (met?.gaps ?? []).map(([from, to]) => ({ axis: cross, at, from, to }));
}

/** List the places near a box where its gap to a neighbour equals another gap in its row. */
function spacingsOf(box: CanvasBox, others: readonly CanvasBox[], axis: Axis): Spacing[] {
    // take the boxes in the same row or column, in order
    const cross = crossOf(axis);
    const size = endOf(box, axis) - box[axis];
    const row = others
        .filter((other) => other[cross] < endOf(box, cross) && box[cross] < endOf(other, cross))
        .toSorted((one, other) => one[axis] - other[axis]);

    // pair each with the next, which leave room between them
    return row.flatMap((first, index): Spacing[] => {
        // measure the gap to the next
        const second = row[index + 1];
        const start = endOf(first, axis);
        const end = second?.[axis] ?? 0;
        const gap = end - start;
        if (second === undefined || gap <= 0) {
            return [];
        }

        // place it after the second, or before the first
        const last = endOf(second, axis);
        const beside = [
            {
                by: last + gap - box[axis],
                gaps: [
                    [start, end],
                    [last, last + gap],
                ] as const,
            },
            {
                by: first[axis] - gap - size - box[axis],
                gaps: [
                    [first[axis] - gap, first[axis]],
                    [start, end],
                ] as const,
            },
        ];

        // place it in the middle between them
        const rest = (gap - size) / 2;
        const middle = {
            by: start + rest - box[axis],
            gaps: [
                [start, start + rest],
                [end - rest, end],
            ] as const,
        };

        return rest > 0 ? [...beside, middle] : beside;
    });
}

/** List the lines of a box along an axis: its edges and its middle. */
function linesOf(box: CanvasBox, axis: Axis): readonly number[] {
    const [start, end] = [box[axis], endOf(box, axis)];

    return start === end ? [start] : [start, (start + end) / 2, end];
}

/** Read where a box ends along an axis. */
function endOf(box: CanvasBox, axis: Axis): number {
    return box[axis] + (axis === "x" ? box.width : box.height);
}

/** Read the axis across another. */
function crossOf(axis: Axis): Axis {
    return axis === "x" ? "y" : "x";
}
