import type { ChartAxisPresentationOptions, ChartValue } from "@tanstack/charts";

/** About how many grid lines an axis has, the line at zero among them. */
const GRID_LINES = 4;

/** The kit's axes, which a scale's `axis` takes. */
export const chartAxis = {
    /** Label only some values, such as the first, today and the last, the ends inside the plot. */
    ends(values: readonly ChartValue[]): ChartAxisPresentationOptions {
        // anchor the first label at its start and the last at its end, the others centered
        const first = values[0];
        const last = values.at(-1);

        return {
            line: false,
            ticks: { values, size: 0 },
            tickLabels: {
                anchor: ({ value }) =>
                    value === first ? "start" : value === last ? "end" : "middle",
            },
        };
    },
    /** Space round values evenly from the lowest to the highest, with zero among them. */
    lines(values: readonly number[], unit?: number): readonly number[] {
        // step over the span of the values
        const [lowest, highest] = [Math.min(0, ...values), Math.max(0, ...values)];
        const step = stepOf((highest - lowest) / (GRID_LINES - 1), unit);

        // start at or below the lowest, and end at or above the highest
        const first = Math.floor(lowest / step);
        const last = Math.max(first + 1, Math.ceil(highest / step));

        return Array.from({ length: last - first + 1 }, (_each, index) => (first + index) * step);
    },
};

/** Read a round step of at least a length: one, two or five of a power of ten, in whole units. */
function stepOf(least: number, unit?: number): number {
    // count in units, and any fraction without one
    const base = unit ?? 1;
    const needed = unit === undefined ? least : Math.max(least / unit, 1);
    if (needed <= 0) {
        return base;
    }

    // round up within the power of ten
    const power = 10 ** Math.floor(Math.log10(needed));
    const factor = [1, 2, 5, 10].find((each) => each * power >= needed) ?? 10;

    return factor * power * base;
}
