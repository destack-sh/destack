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
                    is: "Picked up Pack, position 1 of 3 in Steps.",
                },
            ],
        },
        {
            press: "ArrowDown",
            then: [
                { texts: { css: "[data-slot=sortable-item]" }, is: ["Pack", "Check in", "Board"] },
                {
                    text: { role: "status" },
                    is: "Pack moved to position 2 of 3 in Steps.",
                },
            ],
        },
        {
            press: "ArrowDown",
            then: [
                { texts: { css: "[data-slot=sortable-item]" }, is: ["Pack", "Check in", "Board"] },
                {
                    text: { role: "status" },
                    is: "Pack moved to position 3 of 3 in Steps.",
                },
            ],
        },
        {
            press: " ",
            then: [
                { texts: { css: "[data-slot=sortable-item]" }, is: ["Check in", "Board", "Pack"] },
                {
                    text: { role: "status" },
                    is: "Pack dropped at position 3 of 3 in Steps.",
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
                    is: "Picked up Check in, position 2 of 3 in Steps.",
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
                    is: "Check in moved to position 1 of 3 in Steps.",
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
                    is: "Moving Check in was cancelled. It returned to position 2 of 3 in Steps.",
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
                    is: "Picked up Review the post, position 2 of 2 in To do.",
                },
            ],
        },
        {
            press: "ArrowRight",
            then: [
                {
                    text: { role: "status" },
                    is: "Review the post moved to position 2 of 2 in Done.",
                },
            ],
        },
    ],
});
