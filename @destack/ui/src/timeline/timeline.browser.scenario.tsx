import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { Timeline } from "./index.ts";
import { viewInteraction } from "@destack/view/scenario";
import { row, timelinePlan } from "./timeline.scenario.tsx";

/** The day and week marks along the axis. */
const marks = { css: "[data-slot=timeline-axis-mark]" };

/** Zoom a plan in with a key and the wheel, pan it, and fit it again. */
export const timelineZoomAndPan = defineScenario({
    of: Timeline,
    interaction: viewInteraction,
    name: "zoomAndPan",
    description: t`Zoom a plan in with the plus key, pan it with a horizontal wheel, and fit every task again with zero.`,
    from: timelinePlan,
    parameters: {},
    when: [
        {
            focus: row,
            then: [
                {
                    texts: marks,
                    is: [
                        "2",
                        "3",
                        "4",
                        "5",
                        "6",
                        "7",
                        "8",
                        "9",
                        "10",
                        "11",
                        "12",
                        "13",
                        "14",
                        "15",
                        "16",
                    ],
                },
            ],
        },
        {
            press: "+",
            then: [{ texts: marks, is: ["5", "6", "7", "8", "9", "10", "11", "12", "13"] }],
        },
        { pointerMove: { css: "[data-slot=timeline-body]" } },
        {
            wheel: { deltaX: 300 },
            then: [
                { texts: marks, is: ["8", "9", "10", "11", "12", "13", "14", "15", "16", "17"] },
            ],
        },
        {
            press: "0",
            target: row,
            then: [
                {
                    texts: marks,
                    is: [
                        "2",
                        "3",
                        "4",
                        "5",
                        "6",
                        "7",
                        "8",
                        "9",
                        "10",
                        "11",
                        "12",
                        "13",
                        "14",
                        "15",
                        "16",
                    ],
                },
            ],
        },
    ],
});
