import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { ObjectList } from "./object-list.tsx";
import { objectListNotes } from "./object-list.scenario.tsx";

/** Line the checks of group headings and rows up in one column. */
export const objectListAlignChecks = defineScenario({
    of: ObjectList,
    interaction: viewInteraction,
    name: "alignChecks",
    description: t`Line up the checks of the stages' headings and their notes in one column.`,
    from: objectListNotes,
    parameters: {},
    when: [
        {
            wait: 0,
            then: [
                {
                    starts: {
                        css: "[data-slot=object-list-group-check], [data-slot=object-list-item-check]",
                    },
                    is: [373, 373, 373, 373, 373, 373, 373, 373],
                },
            ],
        },
    ],
});
