import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { MemoryBucket } from "@destack/bucket";
import { SimulatedClock } from "@destack/environment/simulation";
import { expect, onTestFinished, test } from "@destack/test";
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

/** Create an empty workspace, removed after the test. */
async function workspace(): Promise<string> {
    const { files } = testHost();
    const root = await files.makeTemporaryDirectory("schedule-");
    onTestFinished(() => files.remove(root, { recursive: true }));

    return root;
}

/** Write a package of empty scenarios and record one duration for each. */
async function scenarioPackage(
    root: string,
    store: TestStore,
    name: string,
    count: number,
    milliseconds: number,
): Promise<void> {
    // write its manifest and definition
    const { files } = testHost();
    const directory = join(root, name);
    await files.mkdir(join(directory, "src"), { recursive: true });
    await files.writeTextFile(join(directory, "package.json"), JSON.stringify({ name }));
    const definition = {
        $schema: "https://destack.app/schemas/destack.json",
        id: "package-01996ab0-0000-7000-8000-000000000001",
        role: "library",
        language: "typescript",
        runtimes: ["bun"],
    };
    await files.writeTextFile(join(directory, "destack.json"), JSON.stringify(definition));

    // write its scenarios and record their durations
    const paths = Array.from({ length: count }, (_, index) => `src/${index}.scenario.test.ts`);
    await Promise.all(paths.map((path) => files.writeTextFile(join(directory, path), "")));
    for (const path of paths) {
        await store.record(name, path, milliseconds);
    }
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
    for (const [file, milliseconds] of durations) {
        await store.record("@destack/check", file, milliseconds);
    }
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
    // record a longer time for each next scenario file of @destack/finance
    const store = emptyStore();
    const project = await Project.open(
        fileURLToPath(new URL("../../../../@destack/finance", import.meta.url)),
        testHost(),
        Toolchain.workspace(),
    );
    const { TestPlan } = await import("@destack/test/plan");
    const planned = await TestPlan.of(project.directory, testHost().files, "dom");
    const scenarioFiles = project.files(planned, { tiers: ["scenario"] });
    const durations = new Map(scenarioFiles.map((file, index) => [file, 10_000 + index * 1000]));
    for (const [file, milliseconds] of durations) {
        await store.record("@destack/finance", file, milliseconds);
    }

    // expect every file once on several runners, the longest first on each
    const schedule = await Schedule.of(ROOT, ["@destack/finance"], store, testHost());
    const runners = schedule.scenario.map((runner) => runner.work.flatMap((work) => work.files));
    const timeOf = (file: string) => durations.get(file) ?? 0;
    expect({
        isSharded: schedule.scenario.length > 1,
        files: runners.flat().toSorted(),
        runners,
    }).toEqual({
        isSharded: true,
        files: scenarioFiles.toSorted(),
        runners: runners.map((files) =>
            files.toSorted((left, right) => timeOf(right) - timeOf(left)),
        ),
    });
});

test("give a file without a record its own runner", async () => {
    // record six short scenarios and a long one, and add one that no run recorded
    const root = await workspace();
    const store = emptyStore();
    const name = "@example/heavy";
    await scenarioPackage(root, store, name, 7, 1_000);
    await store.record(name, "src/6.scenario.test.ts", 60_000);
    const { files } = testHost();
    await files.writeTextFile(join(root, name, "src/new.scenario.test.ts"), "");

    // expect the short ones beside each other
    const { scenario } = await Schedule.of(root, [name], store, testHost());
    const short = Array.from({ length: 6 }, (_, index) => `src/${index}.scenario.test.ts`);
    expect(scenario.map(({ work, milliseconds }) => [work[0]?.files, milliseconds])).toEqual([
        [["src/6.scenario.test.ts"], 60_000],
        [["src/new.scenario.test.ts"], 60_000],
        [short.filter((_, index) => index % 2 === 0), 3_000],
        [short.filter((_, index) => index % 2 === 1), 3_000],
    ]);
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
    for (const [file, milliseconds] of durations) {
        await store.record("@destack/check", file, milliseconds);
    }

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

test("shard a heavy package beside light ones", async () => {
    // write a package of 16 scenarios of 17.5 s, eight runners of 35 s, and 20 of two of 1 s
    const root = await workspace();
    const store = emptyStore();
    const heavy = "@example/heavy";
    await scenarioPackage(root, store, heavy, 16, 17_500);
    const light = Array.from({ length: 20 }, (_, index) => `@example/light-${index}`);
    for (const name of light) {
        await scenarioPackage(root, store, name, 2, 1_000);
    }

    // expect two of its files on each of its eight runners
    const schedule = await Schedule.of(root, [heavy, ...light], store, testHost());
    const shards = schedule.scenario.flatMap((runner) =>
        runner.work.filter((work) => work.package === heavy).map((work) => work.files.length),
    );
    expect(shards).toEqual([2, 2, 2, 2, 2, 2, 2, 2]);
});
