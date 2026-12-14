import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { FilterInput } from "./input.tsx";
import { filterNarrow } from "./filter.scenario.tsx";

/** Fold an idle filter field to its icon in a narrow header, and open it with a click. */
export const filterFold = defineScenario({
    of: FilterInput,
    interaction: viewInteraction,
    name: "fold",
    description: t`Fold an idle filter field to its icon in a narrow header, and open it with a click.`,
    from: filterNarrow,
    parameters: {},
    when: [
        // fold the field to the square of its icon, one size step before the filter's button
        {
            wait: 0,
            then: [
                {
                    starts: {
                        css: "[data-slot=filter-input], [data-slot=header-actions] > button",
                    },
                    is: [356, 388],
                },
            ],
        },
        {
            click: { css: "[data-slot=filter-input] svg" },
            then: [
                {
                    names: { role: "option" },
                    is: ["Title", "State", "Assignee", "Estimate", "Due", "Pinned"],
                },
            ],
        },
    ],
});
