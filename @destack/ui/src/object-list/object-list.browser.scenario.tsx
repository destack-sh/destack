import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { objectListNotes } from "./object-list.scenario.tsx";
import { ObjectList } from "./object-list.tsx";

/** The notes' rows, in the order they show. */
const notes = { css: "[role=gridcell]" };

/** Drag an idea onto the done heading, where it becomes done. */
export const objectListDragToGroup = defineScenario({
    of: ObjectList,
    interaction: viewInteraction,
    name: "dragToGroup",
    description: t`Drag the pricing page onto the Done heading, where it becomes done.`,
    from: objectListNotes,
    parameters: {},
    when: [
        { pointerMove: { text: "Pricing page" } },
        { pointerDown: {} },
        { pointerMove: { role: "columnheader", name: "Done" } },
        {
            pointerUp: {},
            then: [
                {
                    texts: notes,
                    is: [
                        "Answers for the FAQ",
                        "Launch post",
                        "Customer quotes",
                        "Pricing page",
                        "Press brief",
                    ],
                },
            ],
        },
    ],
});
