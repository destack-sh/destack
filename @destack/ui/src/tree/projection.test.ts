import { expect, test } from "@destack/test";
import { type TreeRow, TreeProjection } from "./projection.ts";

/** A plan: a launch with design and build under it, and a review on its own. */
const PLAN: readonly TreeRow[] = [
    { kind: "item", key: "launch", depth: 0, lastChild: null, isOrderedInParent: false },
    { kind: "item", key: "design", depth: 1, lastChild: null, isOrderedInParent: false },
    { kind: "item", key: "build", depth: 1, lastChild: null, isOrderedInParent: false },
    { kind: "item", key: "review", depth: 0, lastChild: null, isOrderedInParent: false },
];

/** Project moves over fixed rows. */
function projectionOf(rows: readonly TreeRow[]): TreeProjection {
    return new TreeProjection(() => rows, "tree");
}

test("place a moved row", () => {
    // move the review into the launch's children, the build to the top, and nest the review under build
    const tree = projectionOf(PLAN);

    expect({
        underLaunch: tree.place("review", 1, 1),
        afterDesign: tree.place("review", 2, 1),
        top: tree.place("build", 0, 0),
        underBuild: tree.place("review", 3, 2),
        launchGaps: [0, 1, 2, 3, 4].map((index) => tree.gapOf("launch", index)),
        reviewGaps: [0, 1, 2, 3, 4].map((index) => tree.gapOf("review", index)),
        depths: [tree.depths("review", 2), tree.depths("review", 3), tree.depths("build", 0)],
        moves: [tree.isMove("review", 3, 0), tree.isMove("review", 3, 2)],
    }).toEqual({
        underLaunch: {
            key: "review",
            parent: "launch",
            previous: null,
            next: "design",
            heading: null,
        },
        afterDesign: {
            key: "review",
            parent: "launch",
            previous: "design",
            next: "build",
            heading: null,
        },
        top: { key: "build", parent: null, previous: null, next: "launch", heading: null },
        underBuild: { key: "review", parent: "build", previous: null, next: null, heading: null },
        // the gaps inside the launch's children are none, the gap below them is its own place
        launchGaps: [0, undefined, undefined, 0, 4],
        reviewGaps: [0, 1, 2, 3, 3],
        // between design and build one level or two, below build any level, above launch the top
        depths: [
            { min: 1, max: 2 },
            { min: 0, max: 2 },
            { min: 0, max: 0 },
        ],
        moves: [false, true],
    });
});

test("move selected rows together", () => {
    // a launch with a design, a review and a talk, where the talk and the launch move with its design
    const rows: readonly TreeRow[] = [
        { kind: "item", key: "launch", depth: 0, lastChild: null, isOrderedInParent: false },
        { kind: "item", key: "design", depth: 1, lastChild: null, isOrderedInParent: false },
        { kind: "item", key: "review", depth: 0, lastChild: null, isOrderedInParent: false },
        { kind: "item", key: "talk", depth: 0, lastChild: null, isOrderedInParent: false },
    ];
    const selected = ["launch", "design", "talk"];
    const tree = new TreeProjection(
        () => rows,
        "tree",
        (key) => (selected.includes(key) ? selected : [key]),
    );

    expect({
        moving: [tree.moving("talk"), tree.moving("review")],
        talkGaps: [0, 1, 2, 3, 4].map((index) => tree.gapOf("talk", index)),
        end: tree.place("talk", 3, 0),
        underReview: tree.place("launch", 3, 1),
        moves: [tree.isMove("talk", 0, 0), tree.isMove("talk", 3, 0), tree.isMove("review", 2, 0)],
        steps: [tree.step("launch", 1), tree.step("talk", -1)],
    }).toEqual({
        moving: [["launch", "talk"], ["review"]],
        // the gap under the launch is inside a moved row
        talkGaps: [0, undefined, 2, 3, 3],
        end: { key: "talk", parent: undefined, previous: "review", next: null, heading: null },
        underReview: { key: "launch", parent: "review", previous: null, next: null, heading: null },
        moves: [true, true, false],
        steps: [undefined, undefined],
    });
});

test("step a row past children", () => {
    // step the review up between design and build, the launch down past its children, and up from the top
    const tree = projectionOf(PLAN);

    expect([tree.step("review", -1), tree.step("launch", 1), tree.step("launch", -1)]).toEqual([
        { key: "review", parent: "launch", previous: "design", next: "build", heading: null },
        { key: "launch", parent: undefined, previous: "review", next: null, heading: null },
        undefined,
    ]);
});

test("step into and out of siblings", () => {
    // a task above a phase with one open child, stepped down, then the child stepped up past the phase
    const tree = projectionOf([
        { kind: "item", key: "task", depth: 0, lastChild: null, isOrderedInParent: false },
        { kind: "item", key: "phase", depth: 0, lastChild: null, isOrderedInParent: false },
        { kind: "item", key: "child", depth: 1, lastChild: null, isOrderedInParent: false },
    ]);

    expect([tree.step("task", 1), tree.step("child", -1)]).toEqual([
        { key: "task", parent: "phase", previous: null, next: "child", heading: null },
        { key: "child", parent: null, previous: "task", next: "phase", heading: null },
    ]);
});

test("nest a row in its place", () => {
    // indent the build under design, outdent the last child, and refuse past the bounds
    const tree = projectionOf(PLAN);

    expect({
        indentBuild: tree.nest("build", 1),
        outdentBuild: tree.nest("build", -1),
        outdentDesign: tree.nest("design", -1),
        indentDesign: tree.nest("design", 1),
        outdentLaunch: tree.nest("launch", -1),
    }).toEqual({
        indentBuild: { key: "build", parent: "design", previous: null, next: null, heading: null },
        outdentBuild: {
            key: "build",
            parent: null,
            previous: "launch",
            next: "review",
            heading: null,
        },
        // a middle child stays, since its next sibling would land under it
        outdentDesign: undefined,
        indentDesign: undefined,
        outdentLaunch: undefined,
    });
});

test("move a row by arrows along the text", () => {
    // step by up and down, nest by the arrow pointing along the text, mirrored right to left
    const tree = projectionOf(PLAN);

    expect({
        up: tree.move("build", "up", "ltr"),
        down: tree.move("build", "down", "ltr"),
        inward: tree.move("build", "right", "ltr"),
        mirrored: tree.move("build", "left", "rtl"),
        outward: tree.move("build", "right", "rtl"),
    }).toEqual({
        up: tree.step("build", -1),
        down: tree.step("build", 1),
        inward: tree.nest("build", 1),
        mirrored: tree.nest("build", 1),
        outward: tree.nest("build", -1),
    });
});

test("keep families inside their headings", () => {
    // two groups, the first with a nested row, and an empty third
    const tree = projectionOf([
        { kind: "heading", key: "first" },
        { kind: "item", key: "a", depth: 0, lastChild: null, isOrderedInParent: false },
        { kind: "item", key: "b", depth: 1, lastChild: null, isOrderedInParent: false },
        { kind: "heading", key: "second" },
        { kind: "item", key: "c", depth: 0, lastChild: null, isOrderedInParent: false },
        { kind: "heading", key: "third" },
    ]);

    expect({
        upIntoFirst: tree.step("c", -1),
        downIntoSecond: tree.step("a", 1),
        downIntoThird: tree.step("c", 1),
        nestUnderHeading: tree.nest("c", 1),
    }).toEqual({
        upIntoFirst: { key: "c", parent: undefined, previous: "a", next: null, heading: "first" },
        downIntoSecond: {
            key: "a",
            parent: undefined,
            previous: null,
            next: "c",
            heading: "second",
        },
        downIntoThird: {
            key: "c",
            parent: undefined,
            previous: null,
            next: null,
            heading: "third",
        },
        // a heading is never a parent, so the first row of a group stays at the top
        nestUnderHeading: undefined,
    });
});

test("nest under a folded row as its last child", () => {
    // a folded launch keeps design and build hidden under it
    const tree = projectionOf([
        { kind: "item", key: "launch", depth: 0, lastChild: "build", isOrderedInParent: false },
        { kind: "item", key: "review", depth: 0, lastChild: null, isOrderedInParent: false },
    ]);

    expect([tree.depths("review", 1), tree.nest("review", 1)]).toEqual([
        { min: 0, max: 1 },
        { key: "review", parent: "launch", previous: "build", next: null, heading: null },
    ]);
});

test("keep flat rows at the top", () => {
    // move and nest rows that stay at the top: launch, review, ship
    const rows: readonly TreeRow[] = [
        { kind: "item", key: "launch", depth: 0, lastChild: null, isOrderedInParent: false },
        { kind: "item", key: "review", depth: 0, lastChild: null, isOrderedInParent: false },
        { kind: "item", key: "ship", depth: 0, lastChild: null, isOrderedInParent: false },
    ];
    const flat = new TreeProjection(() => rows, "flat");

    expect({
        depths: flat.depths("ship", 1),
        up: flat.step("ship", -1),
        indent: flat.nest("review", 1),
    }).toEqual({
        // a row after another takes no depth below it
        depths: { min: 0, max: 0 },
        up: { key: "ship", parent: undefined, previous: "launch", next: "review", heading: null },
        indent: undefined,
    });
});

test("preserve absent parents", () => {
    // a launch with a build in the first group, and a design whose parent is absent in the second
    const tree = projectionOf([
        { kind: "heading", key: "first" },
        { kind: "item", key: "launch", depth: 0, lastChild: null, isOrderedInParent: false },
        { kind: "item", key: "build", depth: 1, lastChild: null, isOrderedInParent: false },
        { kind: "heading", key: "second" },
        { kind: "item", key: "review", depth: 0, lastChild: null, isOrderedInParent: false },
        { kind: "item", key: "design", depth: 0, lastChild: null, isOrderedInParent: false },
    ]);

    expect({
        out: tree.nest("build", -1),
        toSecond: tree.step("build", 1),
        beside: tree.step("design", -1),
        toFirst: tree.place("design", 3, 0),
        under: tree.nest("design", 1),
    }).toEqual({
        out: { key: "build", parent: null, previous: "launch", next: null, heading: "first" },
        // the build stays under the launch from another group
        toSecond: {
            key: "build",
            parent: undefined,
            previous: null,
            next: "review",
            heading: "second",
        },
        // the design stays under its absent parent
        beside: {
            key: "design",
            parent: undefined,
            previous: null,
            next: "review",
            heading: "second",
        },
        toFirst: {
            key: "design",
            parent: undefined,
            previous: "launch",
            next: null,
            heading: "first",
        },
        under: { key: "design", parent: "review", previous: null, next: null, heading: "second" },
    });
});

test("refuse top places to ordered children", () => {
    // a launch with a build, a review, and a design whose parent is absent, in two groups
    const tree = projectionOf([
        { kind: "heading", key: "first" },
        { kind: "item", key: "launch", depth: 0, lastChild: null, isOrderedInParent: false },
        { kind: "item", key: "build", depth: 1, lastChild: null, isOrderedInParent: true },
        { kind: "item", key: "design", depth: 0, lastChild: null, isOrderedInParent: true },
        { kind: "item", key: "review", depth: 0, lastChild: null, isOrderedInParent: false },
        { kind: "heading", key: "second" },
    ]);

    expect({
        up: tree.step("design", -1),
        down: tree.step("design", 1),
        away: tree.isMove("design", 6, 0),
        under: tree.nest("design", 1),
        out: tree.nest("build", -1),
        toSecond: tree.isMove("build", 6, 0),
        past: tree.place("review", 4, 0),
    }).toEqual({
        // the place above the design is the build's, under the launch
        up: { key: "design", parent: "launch", previous: null, next: "build", heading: "first" },
        down: undefined,
        away: false,
        under: { key: "design", parent: "launch", previous: "build", next: null, heading: "first" },
        out: { key: "build", parent: null, previous: "launch", next: "design", heading: "first" },
        toSecond: false,
        // follow the launch past the design
        past: {
            key: "review",
            parent: undefined,
            previous: "launch",
            next: null,
            heading: "first",
        },
    });
});
