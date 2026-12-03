import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { Chart } from "./chart.tsx";
import { defineChart, dot } from "./index.ts";
import { scaleLinear } from "./module/scales/linear.ts";

/** Ten thousand response times, one a second, a deterministic ripple over a slow rise. */
const READINGS = Array.from({ length: 10_000 }, (_, at) => ({
    at,
    milliseconds: 120 + at / 100 + 40 * Math.sin(at / 37) * Math.cos(at / 11),
}));

/** Ten thousand readings drawn as dots on a canvas, as large datasets draw. */
export const chartCanvas = defineScenario({
    of: Chart,
    name: "canvas",
    description: t`Ten thousand readings drawn as dots on a canvas, as large datasets draw.`,
    layout: "padded",
    render: () => (
        <Chart
            label="Ten thousand response times"
            renderer="canvas"
            definition={defineChart({
                marks: [dot(READINGS, { x: "at", y: "milliseconds" })],
                scales: {
                    x: { scale: scaleLinear },
                    y: { scale: scaleLinear, nice: true, grid: true },
                },
            })}
        />
    ),
});
