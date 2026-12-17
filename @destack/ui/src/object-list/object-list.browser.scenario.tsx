import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { ObjectList, ObjectListItemMeta } from "./object-list.tsx";
import { objectListMany, objectListNotes } from "./object-list.scenario.tsx";

/** The icon of the post that quotes nest under. */
const POST_ICON =
    "[data-slot=object-list-item-icon]:has([data-slot=object-list-item-fold]) > span svg";

/** The fold that takes that icon's place. */
const POST_FOLD = "[data-slot=object-list-item-fold] svg";

/** Line up the controls of group headings and rows in one column. */
export const objectListAlignControls = defineScenario({
    of: ObjectList,
    interaction: viewInteraction,
    name: "alignControls",
    from: objectListNotes,
    parameters: {},
    when: [
        {
            wait: 0,
            then: [
                {
                    starts: {
                        css: "[data-slot=object-list-group-check], [data-slot=object-list-group-band] > button svg, [data-slot=object-list-item-check]",
                    },
                    is: [369, 369, 369, 369, 369, 369, 369, 369, 369, 369, 369],
                },
            ],
        },
    ],
});

/** Open, move, rename, fold and scroll through ten thousand notes. */
export const objectListWorkMany = defineScenario({
    of: ObjectList,
    interaction: viewInteraction,
    name: "workMany",
    from: objectListMany,
    parameters: {},
    when: [
        {
            click: { role: "gridcell", name: "Launch post 1" },
            then: [{ text: { css: "output" }, is: "Launch post 1" }],
        },
        { press: "j", then: [{ focused: {}, is: "Customer quote 4" }] },
        {
            click: { role: "button", name: "Rename the launch post" },
            then: [{ count: { role: "gridcell", name: "Launch post, final" }, is: 1 }],
        },
        {
            click: { role: "button", name: "Idea" },
            then: [{ count: { role: "gridcell", name: "Launch post, final" }, is: 0 }],
        },
        { pointerMove: { role: "button", name: "Idea" } },
        {
            wheel: { deltaY: 1_000_000 },
            then: [{ count: { role: "gridcell", name: "Release email 9999" }, is: 1 }],
        },
    ],
});

/** The fold of the post's quotes, centered on the post's icon. */
export const objectListFoldCentered = defineScenario({
    of: ObjectList,
    interaction: viewInteraction,
    name: "foldCentered",
    from: objectListNotes,
    parameters: {},
    then: [
        // center the fold on the icon across the line
        { middles: { css: POST_ICON }, is: [221] },
        { middles: { css: POST_FOLD }, is: [221] },

        // and along it
        { starts: { css: POST_ICON }, is: [393] },
        { starts: { css: POST_FOLD }, is: [393] },
    ],
});

/** A column of keys as wide as its widest, with the titles after it on one edge. */
export const objectListItemMetaWidest = defineScenario({
    of: ObjectListItemMeta,
    interaction: viewInteraction,
    name: "widest",
    layout: "padded",
    render: () => (
        // measure in monospace, one width on every system
        <div style={{ "font-family": "monospace" }}>
            {["N-9", "N-10", "N-100"].map((key) => (
                <div>
                    <ObjectListItemMeta widest="N-100">{key}</ObjectListItemMeta>
                    <span data-title>{`Note ${key}`}</span>
                </div>
            ))}
        </div>
    ),
    then: [
        // start every title on one edge, past the widest key
        { starts: { css: "[data-title]" }, is: [67, 67, 67] },
    ],
});

/** Drag a note onto the done heading, to the start of that group. */
export const objectListDragToGroup = defineScenario({
    of: ObjectList,
    interaction: viewInteraction,
    name: "dragToGroup",
    from: objectListNotes,
    parameters: {},
    when: [
        { pointerMove: { role: "gridcell", name: "Pricing page" } },
        { pointerDown: {} },
        { pointerMove: { role: "columnheader", name: "Done" }, position: { x: 40, y: 10 } },
        { pointerMove: { role: "columnheader", name: "Done" }, position: { x: 40, y: 30 } },
        { pointerUp: {} },
    ],
    then: [
        {
            names: { role: "gridcell" },
            is: [
                "Answers for the FAQ",
                "Launch post",
                "Customer quotes",
                "Pricing page",
                "Press brief",
            ],
        },
    ],
});

/** Drag a note along the text, under the note before it. */
export const objectListNestByDrag = defineScenario({
    of: ObjectList,
    interaction: viewInteraction,
    name: "nestByDrag",
    from: objectListNotes,
    parameters: {},
    when: [
        {
            pointerMove: { role: "gridcell", name: "Answers for the FAQ" },
            position: { x: 60, y: 20 },
        },
        { pointerDown: {} },
        {
            pointerMove: { role: "gridcell", name: "Answers for the FAQ" },
            position: { x: 90, y: 20 },
        },
        {
            pointerMove: { role: "gridcell", name: "Answers for the FAQ" },
            position: { x: 130, y: 20 },
        },
        { pointerUp: {} },
    ],
    then: [{ count: { role: "button", name: "Pricing page" }, is: 1 }],
});
