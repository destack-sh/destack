import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import { sortableBoard, sortableChecklist } from "./sortable.example.tsx";
import { Sortable } from "./sortable.tsx";

/** Reorder an item with the keyboard. */
export const sortableReorderWithKeys = defineScenario({
    of: Sortable,
    interaction: viewInteraction,
    name: "reorderWithKeys",
    description: t`Lift an item from its handle with Space, move it down with the arrow keys and drop it with Space, announcing each step.`,
    from: sortableChecklist,
    parameters: {},
    when: [
        {
            focus: { role: "button", name: "Move", nth: 0 },
            then: [
                { texts: { css: "[data-slot=sortable-item]" }, is: ["Pack", "Check in", "Board"] },
                { text: { role: "status" }, is: "" },
            ],
        },
        {
            press: " ",
            then: [
                { texts: { css: "[data-slot=sortable-item]" }, is: ["Pack", "Check in", "Board"] },
                {
                    text: { role: "status" },
                    is: "Picked up \u2068Pack\u2069, position 1 of 3 in \u2068Steps\u2069.",
                },
            ],
        },
        {
            press: "ArrowDown",
            then: [
                { texts: { css: "[data-slot=sortable-item]" }, is: ["Pack", "Check in", "Board"] },
                {
                    text: { role: "status" },
                    is: "\u2068Pack\u2069 moved to position 2 of 3 in \u2068Steps\u2069.",
                },
            ],
        },
        {
            press: "ArrowDown",
            then: [
                { texts: { css: "[data-slot=sortable-item]" }, is: ["Pack", "Check in", "Board"] },
                {
                    text: { role: "status" },
                    is: "\u2068Pack\u2069 moved to position 3 of 3 in \u2068Steps\u2069.",
                },
            ],
        },
        {
            press: " ",
            then: [
                { texts: { css: "[data-slot=sortable-item]" }, is: ["Check in", "Board", "Pack"] },
                {
                    text: { role: "status" },
                    is: "\u2068Pack\u2069 dropped at position 3 of 3 in \u2068Steps\u2069.",
                },
            ],
        },
    ],
});

/** Put a lifted item back with Escape. */
export const sortableCancelWithEscape = defineScenario({
    of: Sortable,
    interaction: viewInteraction,
    name: "cancelWithEscape",
    description: t`Lift an item with Enter, move it up and put it back where it was with Escape.`,
    from: sortableChecklist,
    parameters: {},
    when: [
        {
            focus: { role: "button", name: "Move", nth: 1 },
            then: [
                { texts: { css: "[data-slot=sortable-item]" }, is: ["Pack", "Check in", "Board"] },
                { count: { css: "[data-slot=sortable-item][data-dragging]" }, is: 0 },
                { text: { role: "status" }, is: "" },
            ],
        },
        {
            press: "Enter",
            then: [
                { texts: { css: "[data-slot=sortable-item]" }, is: ["Pack", "Check in", "Board"] },
                { count: { css: "[data-slot=sortable-item][data-dragging]" }, is: 1 },
                {
                    text: { role: "status" },
                    is: "Picked up \u2068Check in\u2069, position 2 of 3 in \u2068Steps\u2069.",
                },
            ],
        },
        {
            press: "ArrowUp",
            then: [
                { texts: { css: "[data-slot=sortable-item]" }, is: ["Pack", "Check in", "Board"] },
                { count: { css: "[data-slot=sortable-item][data-dragging]" }, is: 1 },
                {
                    text: { role: "status" },
                    is: "\u2068Check in\u2069 moved to position 1 of 3 in \u2068Steps\u2069.",
                },
            ],
        },
        {
            press: "Escape",
            then: [
                { texts: { css: "[data-slot=sortable-item]" }, is: ["Pack", "Check in", "Board"] },
                { count: { css: "[data-slot=sortable-item][data-dragging]" }, is: 0 },
                {
                    text: { role: "status" },
                    is: "Moving \u2068Check in\u2069 was cancelled. It returned to position 2 of 3 in \u2068Steps\u2069.",
                },
            ],
        },
    ],
});

/** Move a card to the next column with the keyboard. */
export const sortableMoveAcrossColumns = defineScenario({
    of: Sortable,
    interaction: viewInteraction,
    name: "moveAcrossColumns",
    description: t`Move a lifted card into the column beside its own with the cross arrow key.`,
    from: sortableBoard,
    parameters: {},
    when: [
        {
            focus: { role: "button", name: "Move", nth: 1 },
            then: [{ text: { role: "status" }, is: "" }],
        },
        {
            press: " ",
            then: [
                {
                    text: { role: "status" },
                    is: "Picked up \u2068Review the post\u2069, position 2 of 2 in \u2068To do\u2069.",
                },
            ],
        },
        {
            press: "ArrowRight",
            then: [
                {
                    text: { role: "status" },
                    is: "\u2068Review the post\u2069 moved to position 2 of 2 in \u2068Done\u2069.",
                },
            ],
        },
    ],
});
