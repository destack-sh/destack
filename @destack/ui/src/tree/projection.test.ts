import { expect, test } from "@destack/test";
import { type TreeRow, TreeProjection } from "./projection.ts";

/** A plan: a launch with design and build under it, and a review on its own. */
const PLAN: readonly TreeRow[] = [
    { key: "launch", depth: 0, isOpen: true },
    { key: "design", depth: 1, isOpen: true },
    { key: "build", depth: 1, isOpen: true },
    { key: "review", depth: 0, isOpen: true },
];

/** Project moves over fixed rows. */
function projectionOf(rows: readonly TreeRow[]): TreeProjection {
    return new TreeProjection(() => rows);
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
        underLaunch: { key: "review", parent: "launch", previous: null, next: "design" },
        afterDesign: { key: "review", parent: "launch", previous: "design", next: "build" },
        top: { key: "build", parent: null, previous: null, next: "launch" },
        underBuild: { key: "review", parent: "build", previous: null, next: null },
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

test("step a row past children", () => {
    // step the review up between design and build, the launch down past its children, and up from the top
    const tree = projectionOf(PLAN);

    expect([tree.step("review", -1), tree.step("launch", 1), tree.step("launch", -1)]).toEqual([
        { key: "review", parent: "launch", previous: "design", next: "build" },
        { key: "launch", parent: null, previous: "review", next: null },
        undefined,
    ]);
});

test("step into and out of siblings", () => {
    // a task above a phase with one open child, stepped down, then the child stepped up past the phase
    const tree = projectionOf([
        { key: "task", depth: 0, isOpen: true },
        { key: "phase", depth: 0, isOpen: true },
        { key: "child", depth: 1, isOpen: true },
    ]);

    expect([tree.step("task", 1), tree.step("child", -1)]).toEqual([
        { key: "task", parent: "phase", previous: null, next: "child" },
        { key: "child", parent: null, previous: "task", next: "phase" },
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
        indentBuild: { key: "build", parent: "design", previous: null, next: null },
        outdentBuild: { key: "build", parent: null, previous: "launch", next: "review" },
        // a middle child stays, since its next sibling would land under it
        outdentDesign: undefined,
        indentDesign: undefined,
        outdentLaunch: undefined,
    });
});

test("keep a folded row closed", () => {
    // a folded launch takes no row under it
    const tree = projectionOf([
        { key: "launch", depth: 0, isOpen: false },
        { key: "review", depth: 0, isOpen: true },
    ]);

    expect([tree.depths("review", 1), tree.nest("review", 1)]).toEqual([
        { min: 0, max: 0 },
        undefined,
    ]);
});
