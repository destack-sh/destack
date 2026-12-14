import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { ObjectList } from "./object-list.tsx";
import { objectListNotes } from "./object-list.scenario.tsx";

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
