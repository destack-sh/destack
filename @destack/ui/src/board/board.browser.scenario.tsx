import { defineScenario } from "@destack/scenario";
import { Board } from "./board.tsx";
import { viewInteraction } from "@destack/view/scenario";
import { boardLongBacklog } from "./board.scenario.tsx";

/** The card counts of the columns, from left to right. */
const counts = { css: "[data-slot=board-column-count]" };

/** Jump to the end of a long column by keys, past the cards in view, and move its last card. */
export const boardWalkLongColumn = defineScenario({
    of: Board,
    interaction: viewInteraction,
    name: "walkLongColumn",
    from: boardLongBacklog,
    parameters: {},
    when: [
        { focus: { role: "option", name: "Ticket 1" } },
        { press: "End" },
        {
            wait: 50,
            then: [
                { focused: {}, is: "Ticket 500" },
                { texts: counts, is: ["500", "0"] },
            ],
        },
        {
            press: "ControlOrMeta+Shift+ArrowRight",
            then: [
                { focused: {}, is: "Ticket 500" },
                { texts: counts, is: ["499", "1"] },
            ],
        },
    ],
});

/** Open the field of a new card below a full column, as high as its line. */
export const boardComposeLongColumn = defineScenario({
    of: Board,
    interaction: viewInteraction,
    name: "composeLongColumn",
    from: boardLongBacklog,
    parameters: {},
    when: [
        {
            click: { css: "[data-slot=board-composer-open]" },
            then: [
                { focused: {}, is: "New card in Backlog" },
                { style: "height", of: { css: "[data-slot=board-composer]" }, is: "36px" },
            ],
        },
    ],
});
