import { fileURLToPath } from "node:url";
import { MemoryBucket } from "@destack/bucket";
import { SimulatedClock } from "@destack/environment/simulation";
import { Digest } from "@destack/schema";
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

    // schedule the package: one runner checks it and runs every file, keying its build outputs
    const schedule = await Schedule.of(ROOT, ["@destack/check"], store, testHost());
    const cache = Digest.parse(schedule.runners[0]?.work[0]?.cache);
    expect(schedule.runners).toEqual([
        {
            runner: 1,
            milliseconds: 9_000 + 100 * durations.size,
            isBrowsing: false,
            databases: ["sqlite"],
            work: [{ package: "@destack/check", files: [], isChecked: true, cache }],
        },
    ]);
});

test("assume durations without a store", async () => {
    // schedule a package before any run recorded a duration
    const schedule = await Schedule.of(ROOT, ["@destack/check"], emptyStore(), testHost());
    const [runner, ...others] = schedule.runners;
    const files = ((runner?.milliseconds ?? 0) - 60_000) / 2000;

    // expect one runner checking the whole package, its files at two seconds each and its check at a minute
    const cache = Digest.parse(runner?.work[0]?.cache);
    expect({
        others,
        work: runner?.work,
        isWhole: Number.isInteger(files) && files > 0,
    }).toEqual({
        others: [],
        work: [{ package: "@destack/check", files: [], isChecked: true, cache }],
        isWhole: true,
    });
});

test("key each package's build outputs by the packages it depends on", async () => {
    // schedule check and build, which depends on more packages than check, twice
    const [first, second] = await Promise.all([cacheKeys(), cacheKeys()]);

    // expect the same keys on each schedule, one for each package
    expect({ second, keys: new Set(Object.values(first)).size }).toEqual({
        second: first,
        keys: 2,
    });
});

test("list the databases of each runner's test files", async () => {
    // schedule a package testing on SQLite alone and one testing on both
    const packages = ["@destack/check", "@destack/db"];
    const schedule = await Schedule.of(ROOT, packages, emptyStore(), testHost());

    // expect PostgreSQL exactly where db's files run
    const runners = schedule.runners.map((runner) => ({
        databases: runner.databases,
        isDb: runner.work.some((work) => work.package === "@destack/db"),
    }));
    const kinds = new Set(runners.map((runner) => JSON.stringify(runner)));
    expect([...kinds].toSorted()).toEqual([
        JSON.stringify({ databases: ["sqlite", "postgresql"], isDb: true }),
        JSON.stringify({ databases: ["sqlite"], isDb: false }),
    ]);
});

/** Schedule check and build over an empty store, answering each package's build outputs' key. */
async function cacheKeys(): Promise<Record<string, string>> {
    const packages = ["@destack/check", "@destack/build"];
    const schedule = await Schedule.of(ROOT, packages, emptyStore(), testHost());
    const work = schedule.runners.flatMap((runner) => runner.work);

    return Object.fromEntries(work.map((each) => [each.package, each.cache]));
}
