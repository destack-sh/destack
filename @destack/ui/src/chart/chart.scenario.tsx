import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import { chartBar } from "./chart.example.tsx";
import { Chart } from "./chart.tsx";

/** Focus a chart's first point and move between its points with the arrow keys, each announced. */
export const chartMoveBetweenPoints = defineScenario({
    of: Chart,
    interaction: viewInteraction,
    name: "moveBetweenPoints",
    description: t`Focus a chart to focus its first point, then move to the next point and back with the arrow keys, each announced in a status.`,
    from: chartBar,
    parameters: {},
    when: [
        {
            focus: { role: "img", name: "Notes per notebook" },
            then: [{ name: { role: "status" }, is: "Notebook: Work\nNotes: 93" }],
        },
        {
            press: "ArrowRight",
            then: [{ name: { role: "status" }, is: "Notebook: Trips\nNotes: 36" }],
        },
        {
            press: "ArrowLeft",
            then: [{ name: { role: "status" }, is: "Notebook: Work\nNotes: 93" }],
        },
    ],
});
