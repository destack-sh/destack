import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { MemoryBucket } from "@destack/bucket";
import { SimulatedClock } from "@destack/environment/simulation";
import { expect, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { Toolchain } from "../toolchain/index.ts";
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

/** Report whether a test file is a browser scenario. */
function isBrowserScenario(file: string): boolean {
    return file.includes(".browser.scenario.");
}

test("schedule a package by its recorded durations", async () => {
    // record every file of this package and its check in the bucket
    const store = emptyStore();
    const project = await Project.open(
        fileURLToPath(new URL("../../", import.meta.url)),
        testHost(),
        Toolchain.workspace(),
    );
    const { TestPlan } = await import("@destack/test/plan");
    const planned = await TestPlan.of(project.directory, testHost().files, "dom");
    const unitFiles = project.files(planned, { tiers: ["unit"] });
    const durations = new Map(unitFiles.map((file) => [file, 100]));
    await store.record("@destack/check", durations);
    await store.check("@destack/check", 9_000);

    // schedule the package onto separate check and unit runners
    const schedule = await Schedule.of(ROOT, ["@destack/check"], store, testHost());
    expect({
        check: schedule.check,
        unit: schedule.unit,
        scenario: schedule.scenario,
        browser: schedule.browser,
    }).toEqual({
        check: [{ label: "check: check", milliseconds: 9_000, packages: ["@destack/check"] }],
        unit: [
            {
                label: "test.unit: check",
                milliseconds: 100 * unitFiles.length,
                databases: ["sqlite"],
                work: [{ package: "@destack/check", files: [] }],
            },
        ],
        scenario: [],
        browser: [],
    });
});

test("assume durations without a store", async () => {
    // schedule a package before any run recorded a duration
    const schedule = await Schedule.of(ROOT, ["@destack/check"], emptyStore(), testHost());
    const checkMs = schedule.check.reduce((sum, runner) => sum + runner.milliseconds, 0);
    const unitMs = schedule.unit.reduce((sum, runner) => sum + runner.milliseconds, 0);

    // expect 60 s for the check and 2 s per unit file
    expect({
        checkMs,
        isWholeFiles: unitMs > 0 && Number.isInteger(unitMs / 2000),
    }).toEqual({
        checkMs: 60_000,
        isWholeFiles: true,
    });
});

test("pack checks across multiple runners by duration", async () => {
    // record one heavy check alongside two light checks
    const store = emptyStore();
    await store.check("@destack/check", 40_000);
    await store.check("@destack/error", 10_000);
    await store.check("@destack/schema", 10_000);
    const schedule = await Schedule.of(
        ROOT,
        ["@destack/check", "@destack/error", "@destack/schema"],
        store,
        testHost(),
    );

    // expect the heavy check on its own runner and the two light checks packed together
    const grouped = schedule.check
        .map((runner) => runner.packages)
        .toSorted((left, right) => left.join().localeCompare(right.join()));
    expect(grouped).toEqual([["@destack/check"], ["@destack/error", "@destack/schema"]]);
});

test("list the databases of each test runner", async () => {
    // schedule a package testing on SQLite alone and one testing on both
    const schedule = await Schedule.of(
        ROOT,
        ["@destack/check", "@destack/db"],
        emptyStore(),
        testHost(),
    );

    // expect PostgreSQL on db's unit runner and SQLite alone on check's
    const runners = schedule.unit
        .map((runner) => ({
            databases: runner.databases,
            isDb: runner.work.some((work) => work.package === "@destack/db"),
        }))
        .toSorted((left, right) => Number(left.isDb) - Number(right.isDb));
    expect(runners).toEqual([
        { databases: ["sqlite"], isDb: false },
        { databases: ["sqlite", "postgresql"], isDb: true },
    ]);
});

test("separate browser scenarios from non-browser scenarios", async () => {
    // schedule a package that has both unit tests and browser scenarios
    const schedule = await Schedule.of(ROOT, ["@destack/ui"], emptyStore(), testHost());

    // expect browser scenarios on browser runners alone, in any number of shards
    const browserFiles = schedule.browser.flatMap((runner) =>
        runner.work.flatMap((work) => work.files),
    );
    const unitFiles = schedule.unit.flatMap((runner) => runner.work.flatMap((work) => work.files));
    expect({
        unitRunners: schedule.unit.length,
        isBrowserScheduled: browserFiles.length > 0,
        isBrowserAlone: browserFiles.every(isBrowserScenario),
        isUnitWithoutBrowser: !unitFiles.some(isBrowserScenario),
    }).toEqual({
        unitRunners: 1,
        isBrowserScheduled: true,
        isBrowserAlone: true,
        isUnitWithoutBrowser: true,
    });
});

test("shard a heavy scenario package across multiple runners", async () => {
    // record every scenario file of @destack/finance as heavy so the package exceeds one runner's target
    const store = emptyStore();
    const project = await Project.open(
        fileURLToPath(new URL("../../../../@destack/finance", import.meta.url)),
        testHost(),
        Toolchain.workspace(),
    );
    const { TestPlan } = await import("@destack/test/plan");
    const planned = await TestPlan.of(project.directory, testHost().files, "dom");
    const scenarioFiles = project.files(planned, { tiers: ["scenario"] });
    const durations = new Map(scenarioFiles.map((file) => [file, 30_000]));
    await store.record("@destack/finance", durations);

    // expect the package split across multiple scenario runners covering every file once
    const schedule = await Schedule.of(ROOT, ["@destack/finance"], store, testHost());
    const scheduledFiles = schedule.scenario
        .flatMap((runner) => runner.work.flatMap((work) => work.files))
        .toSorted();
    expect({
        isSharded: schedule.scenario.length > 1,
        files: scheduledFiles,
    }).toEqual({
        isSharded: true,
        files: scenarioFiles.toSorted(),
    });
});

test("shard a heavy unit package across multiple runners", async () => {
    // record every unit file of @destack/check as heavy so the package exceeds one runner's target
    const store = emptyStore();
    const project = await Project.open(
        fileURLToPath(new URL("../../../../@destack/check", import.meta.url)),
        testHost(),
        Toolchain.workspace(),
    );
    const { TestPlan } = await import("@destack/test/plan");
    const planned = await TestPlan.of(project.directory, testHost().files, "dom");
    const unitFiles = project.files(planned, { tiers: ["unit"] });
    const durations = new Map(unitFiles.map((file) => [file, 30_000]));
    await store.record("@destack/check", durations);

    // expect the package split across multiple unit runners covering every file once
    const schedule = await Schedule.of(ROOT, ["@destack/check"], store, testHost());
    const scheduledFiles = schedule.unit
        .flatMap((runner) => runner.work.flatMap((work) => work.files))
        .toSorted();
    expect({
        isSharded: schedule.unit.length > 1,
        files: scheduledFiles,
    }).toEqual({
        isSharded: true,
        files: unitFiles.toSorted(),
    });
});

test("do not let light unsharded packages starve a heavy scenario package's shards", async () => {
    // discover every @destack package in the workspace
    const host = testHost();
    const entries = await host.files.readDirectory(join(ROOT, "@destack"));
    const packages: string[] = [];
    for (const entry of entries) {
        if (entry.kind !== "directory") {
            continue;
        }
        const name = `@destack/${entry.name}`;
        if (await host.files.exists(join(ROOT, name, "package.json"))) {
            packages.push(name);
        }
    }

    // record @destack/notification as heavy (8 shards worth) and all other packages as light
    const store = emptyStore();
    const { TestPlan } = await import("@destack/test/plan");
    let notificationFiles: readonly string[] = [];
    for (const name of packages) {
        const project = await Project.open(join(ROOT, name), host, Toolchain.workspace());
        const planned = await TestPlan.of(project.directory, host.files, "dom");
        const scenarioFiles = project.files(planned, { tiers: ["scenario"] });
        if (scenarioFiles.length === 0) {
            continue;
        }
        // mark notification as heavy so it needs 8 shards
        if (name === "@destack/notification") {
            notificationFiles = scenarioFiles;
            await store.record(name, new Map(scenarioFiles.map((file) => [file, 15_000])));
        }
        // mark all other scenario packages as light
        else {
            await store.record(name, new Map(scenarioFiles.map((file) => [file, 1_000])));
        }
    }

    // schedule the workspace and count how many scenario runners @destack/notification receives
    const schedule = await Schedule.of(ROOT, packages, store, host);
    const notificationRunners = schedule.scenario.filter((runner) =>
        runner.work.some((work) => work.package === "@destack/notification"),
    );

    // expect notification to keep its 8 shards instead of being starved by light unsharded packages
    expect({
        isEnoughFiles: notificationFiles.length > 8,
        shards: notificationRunners.length,
    }).toEqual({
        isEnoughFiles: true,
        shards: 8,
    });
});
