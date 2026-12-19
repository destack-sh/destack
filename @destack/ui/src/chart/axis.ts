import type { ChartAxisPresentationOptions, ChartValue } from "@tanstack/charts";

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
};
