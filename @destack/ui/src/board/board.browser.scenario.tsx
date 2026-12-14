import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { Board } from "./board.tsx";
import { viewInteraction } from "@destack/view/scenario";
import { boardLaunch, boardLongBacklog } from "./board.scenario.tsx";

/** The card counts of the columns, from left to right. */
const counts = { css: "[data-slot=board-column-count]" };

/** Jump to the end of a long column by keys, past the cards in view, and move its last card. */
export const boardWalkLongColumn = defineScenario({
    of: Board,
    interaction: viewInteraction,
    name: "walkLongColumn",
    description: t`Jump to the end of a backlog that mounts only the cards in view, then move its last card across.`,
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
            press: "Alt+Shift+ArrowRight",
            then: [
                { focused: {}, is: "Ticket 500" },
                { texts: counts, is: ["499", "1"] },
            ],
        },
    ],
});

/** Start each column's header and its cards' text at one line. */
export const boardAlignHeaders = defineScenario({
    of: Board,
    interaction: viewInteraction,
    name: "alignHeaders",
    description: t`Start each column's header and its cards' text at one line.`,
    from: boardLaunch,
    parameters: {},
    when: [
        {
            wait: 0,
            then: [
                { starts: { css: "[data-slot=board-column-header]" }, is: [240, 524, 808] },
                { starts: { css: "[data-slot=board-item]" }, is: [240, 240, 240, 524, 808] },
            ],
        },
    ],
});
