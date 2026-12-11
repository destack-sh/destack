import { fileURLToPath } from "node:url";
import { MemoryBucket } from "@destack/bucket";
import { SimulatedClock } from "@destack/environment/simulation";
import { expect, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { Project } from "./project.ts";
import { Schedule } from "./schedule.ts";
import { TestStore } from "./store.ts";

/** The workspace root, whose own packages the schedule reads. */
const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));

/** The time the store's clock starts at, in epoch milliseconds. */
const START = 1_795_000_000_000;

/** Open a store over an empty bucket on a paused clock. */
function emptyStore(): TestStore {
    const clock = new SimulatedClock(START);

    return new TestStore(new MemoryBucket({ ...testHost(), clock }), { ...testHost(), clock });
}

test("schedule a package by its recorded durations", async () => {
    // record every file of this package and its check in the bucket
    const store = emptyStore();
    const project = await Project.open(
        fileURLToPath(new URL("../../", import.meta.url)),
        testHost(),
    );
    const { TestPlan } = await import("@destack/test/plan");
    const planned = await TestPlan.of(project.directory, testHost().files, "dom");
    const durations = new Map(project.files(planned, {}).map((file) => [file, 100]));
    await store.record("@destack/check", durations);
    await store.check("@destack/check", 9_000);

    // schedule the package: one runner checks it and runs every file
    const schedule = await Schedule.of(ROOT, ["@destack/check"], store, testHost());
    expect(schedule.runners).toEqual([
        {
            runner: 1,
            milliseconds: 9_000 + 100 * durations.size,
            isBrowsing: false,
            databases: ["sqlite"],
            work: [{ package: "@destack/check", files: [], isChecked: true, isTested: true }],
        },
    ]);
});

test("assume durations without a store", async () => {
    // schedule a package before any run recorded a duration
    const schedule = await Schedule.of(ROOT, ["@destack/check"], emptyStore(), testHost());
    const total = schedule.runners.reduce((sum, runner) => sum + runner.milliseconds, 0);
    const files = (total - 60_000) / 2000;
    const checks = schedule.runners.flatMap((runner) =>
        runner.work.filter((work) => work.isChecked),
    );
    const tests = schedule.runners.flatMap((runner) => runner.work.filter((work) => work.isTested));

    // expect the package's check and tests scheduled across runners at 60 s and 2 s per file
    expect({
        isWhole: Number.isInteger(files) && files > 0,
        checks: checks.map((work) => work.package),
        hasTests: tests.length > 0,
    }).toEqual({
        isWhole: true,
        checks: ["@destack/check"],
        hasTests: true,
    });
});

test("split heavy check from tests without clamping runner count", async () => {
    // record one 300 s outlier check alongside light packages
    const store = emptyStore();
    await store.check("@destack/check", 300_000);
    await store.check("@destack/error", 10_000);
    await store.check("@destack/schema", 10_000);
    const schedule = await Schedule.of(
        ROOT,
        ["@destack/check", "@destack/error", "@destack/schema"],
        store,
        testHost(),
    );

    // expect check's check-only item separated from its tests, and multiple runners used
    const checkOnly = schedule.runners.flatMap((runner) =>
        runner.work.filter((work) => work.package === "@destack/check" && work.isChecked),
    );
    expect({
        runnerCount: schedule.runners.length >= 2,
        checkOnly,
    }).toEqual({
        runnerCount: true,
        checkOnly: [{ package: "@destack/check", files: [], isChecked: true, isTested: false }],
    });
});

test("list the databases of each runner's test files", async () => {
    // schedule a package testing on SQLite alone and one testing on both
    const packages = ["@destack/check", "@destack/db"];
    const schedule = await Schedule.of(ROOT, packages, emptyStore(), testHost());

    // expect PostgreSQL exactly where db's test files run (not on check-only runners)
    const runners = schedule.runners
        .filter((runner) => runner.work.some((work) => work.isTested))
        .map((runner) => ({
            databases: runner.databases,
            isDb: runner.work.some((work) => work.package === "@destack/db" && work.isTested),
        }));
    const kinds = new Set(runners.map((runner) => JSON.stringify(runner)));
    expect([...kinds].toSorted()).toEqual([
        JSON.stringify({ databases: ["sqlite", "postgresql"], isDb: true }),
        JSON.stringify({ databases: ["sqlite"], isDb: false }),
    ]);
});

test("bound sharding by fixed setup cost", async () => {
    // record a package with 60 s fixed setup and 80 s of files alongside light checks
    const store = emptyStore();
    const project = await Project.open(
        fileURLToPath(new URL("../../", import.meta.url)),
        testHost(),
    );
    const { TestPlan } = await import("@destack/test/plan");
    const planned = await TestPlan.of(project.directory, testHost().files, "dom");
    const listed = project.files(planned, {});
    const perFile = Math.round(80_000 / listed.length);
    await store.record("@destack/check", new Map(listed.map((file) => [file, perFile])), 60_000);
    await store.check("@destack/check", 10_000);

    // expect at most 2 test shards (since 80 s files / 60 s setup = ceil 2), each carrying setup
    const schedule = await Schedule.of(ROOT, ["@destack/check"], store, testHost());
    const testRunners = schedule.runners.filter((runner) =>
        runner.work.some((work) => work.isTested),
    );
    expect({
        shardCount: testRunners.length,
        minRunnerMs: Math.min(...testRunners.map((runner) => runner.milliseconds)) >= 60_000,
    }).toEqual({
        shardCount: 2,
        minRunnerMs: true,
    });
});
