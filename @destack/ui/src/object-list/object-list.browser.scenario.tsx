import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { ObjectListItemEnd } from "./end.tsx";
import { ObjectList, ObjectListItemMeta } from "./object-list.tsx";
import { objectListMany, objectListNotes, objectListWidths } from "./object-list.scenario.tsx";

/** The checked boxes of the rows. */
const PICKED = { css: "[data-slot=object-list-item-check] [data-checked][role=checkbox]" } as const;

/** How a value at a row's end shows: with its words, as its icon alone, or hidden. */
type Shown = "words" | "icon" | "none";

/** Expect how each value of the row in one of the lists shows. */
function shown(list: number, values: Readonly<Record<string, Shown>>) {
    return Object.entries(values).flatMap(([name, is]) => {
        const value = { css: `[data-value=${name}]`, nth: list } as const;
        const label = { css: `[data-label=${name}]`, nth: list } as const;

        return [
            { style: "display", of: value, is: is === "none" ? "none" : "flex" },
            ...(is === "none"
                ? []
                : [{ style: "clip-path", of: label, is: is === "icon" ? "inset(50%)" : "none" }]),
        ];
    });
}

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

/** Select a range with Shift: by the boxes, then to a row. */
export const objectListPickRange = defineScenario({
    of: ObjectList,
    interaction: viewInteraction,
    name: "pickRange",
    from: objectListMany,
    parameters: {},
    when: [
        {
            click: { role: "checkbox", name: "Launch post 1" },
            then: [{ count: PICKED, is: 1 }],
        },
        { keyDown: "Shift" },
        {
            click: { role: "checkbox", name: "Press brief 13" },
            then: [{ count: PICKED, is: 5 }],
        },
        {
            click: { role: "gridcell", name: "Release email 7" },
            then: [
                { count: PICKED, is: 3 },
                { text: { css: "output" }, is: "" },
            ],
        },
        { keyUp: "Shift" },
    ],
});

/** A column of keys as wide as its widest, with the titles after it on one edge. */
export const objectListItemMetaWidest = defineScenario({
    of: ObjectListItemMeta,
    interaction: viewInteraction,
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

/** A row whose tag, place and day give way to its title, from a wide list to a narrow one. */
export const objectListItemEndNarrow = defineScenario({
    of: ObjectListItemEnd,
    interaction: viewInteraction,
    name: "narrow",
    from: objectListWidths,
    parameters: {},
    when: [
        {
            pointerMove: { role: "gridcell", nth: 0 },
            then: [
                // show every value in a wide list
                ...shown(0, { tag: "words", place: "words", day: "words" }),
                // show the tag as an icon alone, hiding the day, which has none
                ...shown(1, { tag: "icon", place: "words", day: "none" }),
                // show icons alone
                ...shown(2, { tag: "icon", place: "icon", day: "none" }),
                // show the title and the last value alone
                ...shown(3, { tag: "none", place: "none", day: "none" }),
            ],
        },
    ],
});
