import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import { boardLaunch, boardLongBacklog } from "./board.example.tsx";
import { Board } from "./board.tsx";

/** The card the scenarios drag. */
const card = { text: "Write the launch post" };

/** The second column, Doing. */
const doing = { css: "[data-slot=board-column]", nth: 1 };

/** The cards of the second column. */
const doingCards = { css: "[data-slot=board-item]", within: doing };

/** The copy of the lifted card that follows the pointer. */
const preview = { css: "[data-slot=drag-preview]" };

/** The live region announcing each step of a drag. */
const status = { role: "status" };

/** Drag a card into another column with a mouse. */
export const boardDragAcrossColumns = defineScenario({
    of: Board,
    interaction: viewInteraction,
    name: "dragAcrossColumns",
    description: t`Press a card, drag it into another column with its copy in sight, and drop it there.`,
    from: boardLaunch,
    parameters: {},
    when: [
        { pointerMove: card },
        { pointerDown: {}, then: [{ count: preview, is: 0 }] },
        {
            pointerMove: doing,
            then: [
                { visible: preview, is: true },
                { text: status, is: "⁨Write the launch post⁩ moved to position 2 of 2 in ⁨Doing⁩." },
            ],
        },
        {
            pointerUp: {},
            then: [
                { texts: doingCards, is: ["Price the plans", "Write the launch post"] },
                { count: preview, is: 0 },
            ],
        },
    ],
});

/** Drag a card into another column with a pen. */
export const boardDragAcrossColumnsByPen = defineScenario({
    of: Board,
    interaction: viewInteraction,
    name: "dragAcrossColumnsByPen",
    description: t`Press a card with a pen, drag it into another column with its copy in sight, and drop it there.`,
    from: boardLaunch,
    globals: { pointer: "pen" },
    parameters: {},
    when: [
        { pointerMove: card },
        { pointerDown: {}, then: [{ count: preview, is: 0 }] },
        {
            pointerMove: doing,
            then: [
                { visible: preview, is: true },
                { text: status, is: "⁨Write the launch post⁩ moved to position 2 of 2 in ⁨Doing⁩." },
            ],
        },
        {
            pointerUp: {},
            then: [
                { texts: doingCards, is: ["Price the plans", "Write the launch post"] },
                { count: preview, is: 0 },
            ],
        },
    ],
});

/** Drag a card into another column with a finger, after a long press on it. */
export const boardLongPressAndDragAcrossColumns = defineScenario({
    of: Board,
    interaction: viewInteraction,
    name: "longPressAndDragAcrossColumns",
    description: t`Long-press a card until it lifts, drag it into another column and drop it there.`,
    from: boardLaunch,
    globals: { pointer: "touch" },
    parameters: {},
    when: [
        { pointerMove: card },
        { pointerDown: {}, then: [{ count: preview, is: 0 }] },
        { wait: 500, then: [{ visible: preview, is: true }] },
        { pointerMove: doing },
        {
            pointerUp: {},
            then: [{ texts: doingCards, is: ["Price the plans", "Write the launch post"] }],
        },
    ],
});

/** The cards of the long board's second column, Next. */
const nextCards = {
    css: "[data-slot=board-item]",
    within: { css: "[data-slot=board-column]", nth: 1 },
};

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
        { wait: 50, then: [{ focused: {}, is: "Ticket 500" }] },
        { press: "Alt+Shift+ArrowRight", then: [{ texts: nextCards, is: ["Ticket 500"] }] },
    ],
});
