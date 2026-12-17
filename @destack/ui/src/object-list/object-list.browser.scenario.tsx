import { defineScenario } from "@destack/scenario";
import { layoutInteraction } from "@destack/view/scenario";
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
    interaction: layoutInteraction,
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
    interaction: layoutInteraction,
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
    interaction: layoutInteraction,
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

/** Values of a column of keys, each with room for the widest, the words after them on one edge. */
export const objectListItemMetaWidest = defineScenario({
    of: ObjectListItemMeta,
    interaction: layoutInteraction,
    name: "widest",
    layout: "padded",
    render: () => (
        <div>
            {["N-9", "N-10", "N-100"].map((key) => (
                <div>
                    <ObjectListItemMeta widest="N-100">{key}</ObjectListItemMeta>
                    <span data-title>{`Note ${key}`}</span>
                </div>
            ))}
        </div>
    ),
    then: [
        // start every title on one edge, past the widest key, in any font
        { aligned: { css: "[data-title]" }, edge: "start", is: true },
    ],
});
