import { defineScenario } from "@destack/scenario";
import { Sortable } from "./sortable.tsx";
import { viewInteraction } from "@destack/view/scenario";
import { sortableFolders, sortableLongList } from "./sortable.scenario.tsx";

/** Step a lifted item past the rows a virtual list mounts, which scrolls along with it. */
export const sortableStepPastWindow = defineScenario({
    of: Sortable,
    interaction: viewInteraction,
    name: "stepPastWindow",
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
        { wait: 50 },
        {
            press: " ",
            then: [
                {
                    text: { role: "status" },
                    is: "Task 1 dropped at position 17 of 1,000 in Tasks.",
                },
            ],
        },
    ],
});

/** Cancel a lifted item stepped past the rows in view, the list scrolling back to it. */
export const sortableCancelPastWindow = defineScenario({
    of: Sortable,
    interaction: viewInteraction,
    name: "cancelPastWindow",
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
                    text: { role: "status" },
                    is: "Moving Task 1 was canceled. It returned to position 1 of 1,000 in Tasks.",
                },
            ],
        },
    ],
});

/** Drag an item by pointer while the list scrolls under it, the item staying mounted. */
export const sortableDragPastWindow = defineScenario({
    of: Sortable,
    interaction: viewInteraction,
    name: "dragPastWindow",
    from: sortableLongList,
    parameters: {},
    when: [
        { pointerMove: { role: "button", name: "Move", nth: 0 } },
        { pointerDown: {} },
        { pointerMove: { css: "[data-slot=sortable-item]", nth: 3 }, position: { x: 8, y: 27 } },
        { wheel: { deltaY: 3600 } },
        { wait: 100 },
        {
            pointerUp: {},
            then: [
                {
                    text: { role: "status" },
                    is: "Task 1 dropped at position 104 of 1,000 in Tasks.",
                },
            ],
        },
    ],
});

/** Drop a file onto a folder's middle, which files it there. */
export const sortableCombineOntoFolder = defineScenario({
    of: Sortable,
    interaction: viewInteraction,
    name: "combineOntoFolder",
    from: sortableFolders,
    parameters: {},
    when: [
        { pointerMove: { text: "Budget" } },
        { pointerDown: {} },
        { pointerMove: { text: "Notes" } },
        { pointerMove: { text: "Photos (0)" } },
        { pointerUp: {} },
    ],
    then: [
        {
            texts: { css: "[data-slot=sortable-item]" },
            is: ["Photos (1)", "Notes", "Itinerary"],
        },
    ],
});

/** Drop a file near a folder's edge, which places it beside the folder. */
export const sortableMoveBesideFolder = defineScenario({
    of: Sortable,
    interaction: viewInteraction,
    name: "moveBesideFolder",
    from: sortableFolders,
    parameters: {},
    when: [
        { pointerMove: { text: "Itinerary" } },
        { pointerDown: {} },
        { pointerMove: { text: "Notes" }, position: { x: 10, y: 2 } },
        { pointerUp: {} },
    ],
    then: [
        {
            texts: { css: "[data-slot=sortable-item]" },
            is: ["Photos (0)", "Itinerary", "Notes", "Budget"],
        },
    ],
});
