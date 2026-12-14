import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { ObjectList } from "./object-list.tsx";
import { objectListMany, objectListNotes } from "./object-list.scenario.tsx";

/** Line up the controls of group headings and rows in one column. */
export const objectListAlignControls = defineScenario({
    of: ObjectList,
    interaction: viewInteraction,
    name: "alignControls",
    description: t`Line up the folds and checks of the stages' headings with the checks of their notes.`,
    from: objectListNotes,
    parameters: {},
    when: [
        {
            wait: 0,
            then: [
                {
                    starts: {
                        css: "[data-slot=object-list-group-check], [data-slot=object-list-group-band] > button svg, [data-slot=object-list-item-check]",
                    },
                    is: [373, 373, 373, 373, 373, 373, 373, 373, 373, 373, 373],
                },
            ],
        },
    ],
});

/** Open, move, rename, fold and scroll through ten thousand notes. */
export const objectListWorkMany = defineScenario({
    of: ObjectList,
    interaction: viewInteraction,
    name: "workMany",
    description: t`Open a note, move down, rename one, fold the ideas and scroll to the end of ten thousand notes.`,
    from: objectListMany,
    parameters: {},
    when: [
        {
            click: { role: "gridcell", name: "Launch post 1" },
            then: [{ text: { css: "output" }, is: "Launch post 1" }],
        },
        { press: "j", then: [{ focused: {}, is: "Customer quote 4" }] },
        {
            click: { role: "button", name: "Rename the launch post" },
            then: [{ count: { role: "gridcell", name: "Launch post, final" }, is: 1 }],
        },
        {
            click: { role: "button", name: "Idea" },
            then: [{ count: { role: "gridcell", name: "Launch post, final" }, is: 0 }],
        },
        { pointerMove: { role: "button", name: "Idea" } },
        {
            wheel: { deltaY: 1_000_000 },
            then: [{ count: { role: "gridcell", name: "Release email 9999" }, is: 1 }],
        },
    ],
});
