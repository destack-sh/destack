import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import { sortableLongList } from "./sortable.example.tsx";
import { Sortable } from "./sortable.tsx";

/** The live region announcing each step of a drag. */
const status = { role: "status" };

/** Step a lifted item past the rows a virtual list mounts, which scrolls along with it. */
export const sortableStepPastWindow = defineScenario({
    of: Sortable,
    interaction: viewInteraction,
    name: "stepPastWindow",
    description: t`Lift the first of a thousand tasks and step it past the sixteen rows the list mounts, the list scrolling along.`,
    from: sortableLongList,
    parameters: {},
    when: [
        { focus: { role: "button", name: "Move", nth: 0 } },
        { press: " " },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        {
            wait: 50,
            then: [{ text: status, is: "⁨Task 1⁩ moved to position 17 of 1,000 in ⁨Tasks⁩." }],
        },
        {
            press: " ",
            then: [{ text: status, is: "⁨Task 1⁩ dropped at position 17 of 1,000 in ⁨Tasks⁩." }],
        },
    ],
});

/** Cancel a lifted item stepped past the rows in view, the list scrolling back to it. */
export const sortableCancelPastWindow = defineScenario({
    of: Sortable,
    interaction: viewInteraction,
    name: "cancelPastWindow",
    description: t`Lift the first of a thousand tasks, step it past the rows the list mounts, and cancel with Escape.`,
    from: sortableLongList,
    parameters: {},
    when: [
        { focus: { role: "button", name: "Move", nth: 0 } },
        { press: " " },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "ArrowDown" },
        { press: "Escape" },
        {
            wait: 50,
            then: [
                {
                    text: status,
                    is: "Moving ⁨Task 1⁩ was cancelled. It returned to position 1 of 1,000 in ⁨Tasks⁩.",
                },
                { visible: { css: "[data-slot=sortable-item]", nth: 0 }, is: true },
                { text: { css: "[data-slot=sortable-item]", nth: 0 }, is: "Task 1" },
            ],
        },
    ],
});

/** Drag an item by pointer while the list scrolls under it, the item staying mounted. */
export const sortableDragPastWindow = defineScenario({
    of: Sortable,
    interaction: viewInteraction,
    name: "dragPastWindow",
    description: t`Press the first of a thousand tasks, wheel the list a hundred rows on, and drop it there.`,
    from: sortableLongList,
    parameters: {},
    when: [
        { pointerMove: { role: "button", name: "Move", nth: 0 } },
        { pointerDown: {} },
        { pointerMove: { css: "[data-slot=sortable-item]", nth: 3 }, position: { x: 8, y: 27 } },
        { wheel: { deltaY: 3600 } },
        {
            wait: 100,
            then: [
                { text: { css: "[data-slot=sortable-item]", nth: 0 }, is: "Task 1" },
                { text: status, is: "⁨Task 1⁩ moved to position 104 of 1,000 in ⁨Tasks⁩." },
            ],
        },
        {
            pointerUp: {},
            then: [{ text: status, is: "⁨Task 1⁩ dropped at position 104 of 1,000 in ⁨Tasks⁩." }],
        },
    ],
});
