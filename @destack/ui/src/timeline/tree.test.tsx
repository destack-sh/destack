import { expect, onTestFinished, test } from "@destack/test";
import { createRoot, flush } from "@destack/view";
import { type TimelineItem, TimelineTree } from "./tree.ts";

/** A plan in days: a launch with design and build under it, and a review on its own. */
const PLAN: readonly TimelineItem[] = [
    { key: "launch", label: "Launch" },
    { key: "design", label: "Design", parent: "launch", start: 0, end: 3 },
    { key: "build", label: "Build", parent: "launch", start: 3, end: 10 },
    { key: "review", label: "Review", start: 10, end: 12 },
];

/** Nest items as a tree, disposed after the test. */
function treeOf(items: readonly TimelineItem[]): TimelineTree {
    return createRoot((dispose) => {
        onTestFinished(dispose);

        return new TimelineTree({ items, axis: "offset" }, 0);
    });
}

/** Read the rows as their keys and depths. */
function rowsOf(tree: TimelineTree): string[] {
    return tree.rows().map((row) => `${"  ".repeat(row.depth)}${row.item.key}`);
}

test("nest and fold items", () => {
    // fold the launch, then read the rows
    const tree = treeOf(PLAN);
    const open = rowsOf(tree);
    tree.toggle("launch");
    flush();

    expect({ open, folded: rowsOf(tree), isNested: tree.isNested() }).toEqual({
        open: ["launch", "  design", "  build", "review"],
        folded: ["launch", "review"],
        isNested: true,
    });
});

/** Read what reading a tree's rows throws, past the reactive system's wrapping. */
function refusalOf(items: readonly TimelineItem[]): unknown {
    try {
        treeOf(items).rows();
    } catch (error) {
        return error instanceof Error ? error.cause : error;
    }
    throw new TypeError("timeline tree read its rows without the refusal the test expects");
}

test("refuse orphans and loops", () => {
    // a task under a project the plan lacks, and two items each under the other
    const orphan = refusalOf([{ key: "task", label: "Task", parent: "project" }]);
    const looped = refusalOf([
        { key: "a", label: "A", parent: "b" },
        { key: "b", label: "B", parent: "a" },
    ]);

    expect([orphan, looped]).toEqual([
        new RangeError("timeline item 'task' is invalid: its parent 'project' is missing"),
        new RangeError("timeline items 'a', 'b' loop through their parents"),
    ]);
});

test("refuse invalid rows", () => {
    // a task on a person the plan lacks, and a task on a task that is on a person
    const missing = refusalOf([{ key: "copy", label: "Copy", row: "ada", start: 0, end: 1 }]);
    const nested = refusalOf([
        { key: "ada", label: "Ada" },
        { key: "copy", label: "Copy", row: "ada", start: 0, end: 1 },
        { key: "edit", label: "Edit", row: "copy", start: 0, end: 1 },
    ]);

    expect([missing, nested]).toEqual([
        new RangeError("timeline item 'copy' is invalid: its row 'ada' is missing"),
        new RangeError("timeline item 'edit' is invalid: its row 'copy' is drawn on another row"),
    ]);
});

test("roll up folded dates", () => {
    // list a grandchild before its parent and grandparent, then fold the top
    const tree = treeOf([
        { key: "spec", label: "Spec", parent: "design", start: 1, end: 2 },
        { key: "design", label: "Design", parent: "launch" },
        { key: "launch", label: "Launch" },
        { key: "build", label: "Build", parent: "launch", start: 3, end: 10 },
    ]);
    tree.toggle("launch");
    flush();

    // list them in the rows' order: the spec under the design, then the build
    expect(tree.rollup("launch").map((item) => item.key)).toEqual(["spec", "build"]);
});

test("pack single dates into lanes", () => {
    // an open task drawn past the next task's start, and two milestones at one instant
    const tree = treeOf([
        { key: "alice", label: "Alice" },
        { key: "open", label: "Open", row: "alice", start: 0 },
        { key: "next", label: "Next", row: "alice", start: 1, end: 100 },
        { key: "first", label: "First", row: "alice", start: 100, end: 100 },
        { key: "second", label: "Second", row: "alice", start: 100, end: 100 },
    ]);

    // the open task draws 8% of the span, so the next task overlaps it and the milestones stack
    expect(tree.lanes("alice").map((lane) => lane.map((item) => item.key))).toEqual([
        ["open", "first"],
        ["next", "second"],
    ]);
});

test("unfold everything over one", () => {
    const tree = treeOf([
        { key: "run", label: "Run", start: 0, end: 9 },
        { key: "read", label: "Read", parent: "run", start: 0, end: 4 },
        { key: "open", label: "Open", parent: "read", start: 0, end: 1 },
        { key: "write", label: "Write", start: 5, end: 9 },
        { key: "save", label: "Save", parent: "write", start: 8, end: 9 },
    ]);
    for (const key of ["run", "read", "write"]) {
        tree.toggle(key);
        flush();
    }
    const folded = rowsOf(tree);
    tree.unfold("open");
    flush();

    expect({ folded, unfolded: rowsOf(tree) }).toEqual({
        folded: ["run", "write"],
        unfolded: ["run", "  read", "    open", "write"],
    });
});
