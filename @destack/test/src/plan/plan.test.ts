import { expect, test } from "../runner/bun.ts";
import { TestPlan } from "./plan.ts";

test("derive targets per tier", () => {
    // plan a package's files of every kind against both databases
    const targets = TestPlan.derive(
        [
            "src/note/note.test.ts",
            "src/note/note.test.tsx",
            "src/note/note.server.test.ts",
            "src/note/note.hydration.test.tsx",
            "src/note/note.scenario.ts",
            "src/note/note.browser.scenario.tsx",
            "src/note/note.scenario.tsx",
            "tests/sync.scenario.test.ts",
            "tests/lint.node.test.ts",
            "src/note/note.ts",
        ],
        { databases: ["sqlite", "postgresql"] },
        { all: "src/test/setup.ts" },
        "dom",
    );

    // expect each kind in its target per database, the modules benched
    expect(targets.map((each) => [each.name, each.files])).toEqual([
        ["scenario:browser:sqlite", ["src/note/note.browser.scenario.tsx"]],
        ["scenario:browser:postgresql", ["src/note/note.browser.scenario.tsx"]],
        ["bench:browser:sqlite", ["src/note/note.browser.scenario.tsx"]],
        ["bench:browser:postgresql", ["src/note/note.browser.scenario.tsx"]],
        ["unit:hydration:sqlite", ["src/note/note.hydration.test.tsx"]],
        ["unit:hydration:postgresql", ["src/note/note.hydration.test.tsx"]],
        ["scenario:bun:sqlite", ["src/note/note.scenario.ts", "tests/sync.scenario.test.ts"]],
        ["scenario:bun:postgresql", ["src/note/note.scenario.ts", "tests/sync.scenario.test.ts"]],
        ["bench:bun:sqlite", ["src/note/note.scenario.ts"]],
        ["bench:bun:postgresql", ["src/note/note.scenario.ts"]],
        ["scenario:dom:sqlite", ["src/note/note.scenario.tsx"]],
        ["scenario:dom:postgresql", ["src/note/note.scenario.tsx"]],
        ["bench:dom:sqlite", ["src/note/note.scenario.tsx"]],
        ["bench:dom:postgresql", ["src/note/note.scenario.tsx"]],
        ["unit:server:sqlite", ["src/note/note.server.test.ts"]],
        ["unit:server:postgresql", ["src/note/note.server.test.ts"]],
        ["unit:bun:sqlite", ["src/note/note.test.ts"]],
        ["unit:bun:postgresql", ["src/note/note.test.ts"]],
        ["unit:dom:sqlite", ["src/note/note.test.tsx"]],
        ["unit:dom:postgresql", ["src/note/note.test.tsx"]],
        ["unit:node:sqlite", ["tests/lint.node.test.ts"]],
        ["unit:node:postgresql", ["tests/lint.node.test.ts"]],
    ]);
});

test("run an overridden file against its own databases", () => {
    // plan a SQLite package with one file on both databases
    const targets = TestPlan.derive(
        ["src/storage.test.ts", "src/space.test.ts"],
        {
            databases: ["sqlite"],
            overrides: [{ files: ["src/storage.test.ts"], databases: ["sqlite", "postgresql"] }],
        },
        {},
        "dom",
    );

    // expect every file on SQLite, the overridden one alone on PostgreSQL
    expect(targets.map((each) => [each.name, each.files])).toEqual([
        ["unit:bun:sqlite", ["src/space.test.ts", "src/storage.test.ts"]],
        ["unit:bun:postgresql", ["src/storage.test.ts"]],
    ]);
});

test("run files under an overridden directory against its own databases", () => {
    // plan a SQLite package with one directory on both databases
    const targets = TestPlan.derive(
        [
            "src/server/store.test.ts",
            "src/server/nested/query.test.ts",
            "src/client/replica.test.ts",
        ],
        {
            databases: ["sqlite"],
            overrides: [{ files: ["src/server/"], databases: ["sqlite", "postgresql"] }],
        },
        {},
        "dom",
    );

    // expect every file on SQLite, only the overridden directory on PostgreSQL
    expect(targets.map((each) => [each.name, each.files])).toEqual([
        [
            "unit:bun:sqlite",
            [
                "src/client/replica.test.ts",
                "src/server/nested/query.test.ts",
                "src/server/store.test.ts",
            ],
        ],
        ["unit:bun:postgresql", ["src/server/nested/query.test.ts", "src/server/store.test.ts"]],
    ]);
});

test("play view scenarios in a browser only to screenshot or open them", () => {
    // read the view of each kind of run
    const views = [
        TestPlan.view({ isOpen: false, isMatrix: false, observe: [] }),
        TestPlan.view({ isOpen: false, isMatrix: false, observe: ["markup.html"] }),
        TestPlan.view({ isOpen: false, isMatrix: false, observe: ["screenshot.png"] }),
        TestPlan.view({ isOpen: false, isMatrix: false, observe: ["video.gif"] }),
        TestPlan.view({ isOpen: false, isMatrix: false, observe: ["video.mp4"] }),
        TestPlan.view({ isOpen: false, isMatrix: false, observe: ["video.webm"] }),
        TestPlan.view({ isOpen: false, isMatrix: false, observe: ["trace.zip"] }),
        TestPlan.view({ isOpen: false, isMatrix: false, observe: ["strip.png"] }),
        TestPlan.view({ isOpen: false, isMatrix: false, observe: ["report.html"] }),
        TestPlan.view({ isOpen: false, isMatrix: true, observe: [] }),
        TestPlan.view({ isOpen: true, isMatrix: false, observe: [] }),
    ];

    // place a view scenario in each
    const placed = views.map((view) =>
        TestPlan.derive(["src/note/note.scenario.tsx"], { databases: ["sqlite"] }, {}, view).map(
            (target) => target.name,
        ),
    );
    expect(placed).toEqual([
        ["scenario:dom:sqlite", "bench:dom:sqlite"],
        ["scenario:dom:sqlite", "bench:dom:sqlite"],
        ["scenario:browser:sqlite", "bench:browser:sqlite"],
        ["scenario:browser:sqlite", "bench:browser:sqlite"],
        ["scenario:browser:sqlite", "bench:browser:sqlite"],
        ["scenario:browser:sqlite", "bench:browser:sqlite"],
        ["scenario:browser:sqlite", "bench:browser:sqlite"],
        ["scenario:browser:sqlite", "bench:browser:sqlite"],
        ["scenario:browser:sqlite", "bench:browser:sqlite"],
        ["scenario:browser:sqlite", "bench:browser:sqlite"],
        ["scenario:browser:sqlite", "bench:browser:sqlite"],
    ]);
});

test("keep scenario tests in the DOM", () => {
    const targets = TestPlan.derive(
        ["src/note/note.scenario.tsx", "tests/component.scenario.test.tsx"],
        { databases: ["sqlite"] },
        {},
        "browser",
    );
    expect(targets.map((target) => [target.name, target.files])).toEqual([
        ["scenario:browser:sqlite", ["src/note/note.scenario.tsx"]],
        ["bench:browser:sqlite", ["src/note/note.scenario.tsx"]],
        ["scenario:dom:sqlite", ["tests/component.scenario.test.tsx"]],
    ]);
});

test("attach scenario setup only to scenario and bench targets", () => {
    // plan unit and scenario files with a scenario setup
    const targets = TestPlan.derive(
        ["src/note.test.ts", "src/note.scenario.ts"],
        { databases: ["sqlite"] },
        { scenario: "src/test/scenario.setup.ts" },
        "dom",
    );

    // expect unit targets without the scenario setup, and scenario and bench targets with it
    expect(targets.map((each) => [each.name, each.setups])).toEqual([
        ["scenario:bun:sqlite", ["src/test/scenario.setup.ts"]],
        ["bench:bun:sqlite", ["src/test/scenario.setup.ts"]],
        ["unit:bun:sqlite", []],
    ]);
});
