import { MemoryBucket } from "@destack/bucket";
import { SimulatedClock } from "@destack/environment/simulation";
import { expect, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { TestStore } from "./store.ts";

/** The time the store's clock starts at, in epoch milliseconds. */
const START = 1_795_000_000_000;

/** Open a store over a bucket on a paused clock. */
function bucketStore() {
    const host = testHost();
    const clock = new SimulatedClock(START);
    const environment = { ...host, clock };

    return { clock, store: new TestStore(new MemoryBucket(environment), environment) };
}

test("read newest file durations", async () => {
    // record two files, then one of them again later
    const { clock, store } = bucketStore();
    await store.record(
        "@example/notes",
        new Map([
            ["a.test.ts", 10.4],
            ["b.test.ts", 20],
        ]),
    );
    clock.advance(1_000);
    await store.record("@example/notes", new Map([["a.test.ts", 30]]));

    // take the newer duration of the file run twice, rounded, and the older one of the other
    expect(Object.fromEntries(await store.durations("@example/notes"))).toEqual({
        "a.test.ts": 30,
        "b.test.ts": 20,
    });
});

test("read newest check durations", async () => {
    // check a package twice
    const { clock, store } = bucketStore();
    await store.check("@example/notes", 4_000);
    clock.advance(1_000);
    await store.check("@example/notes", 5_000);

    // read the second check's duration
    expect(await store.checked("@example/notes")).toBe(5_000);
    expect(await store.checked("@example/tasks")).toBeUndefined();
});

test("open without a bucket", async () => {
    // open the store without any variable
    const host = testHost();
    const alone = await TestStore.open({ ...host, process: { ...host.process, variables: {} } });
    expect(alone.bucket).toBeUndefined();

    // refuse a store named without its token
    const partial = TestStore.open({
        ...host,
        process: { ...host.process, variables: { DESTACK_CI_STORE: "https://example.com/ci" } },
    });
    await expect(partial).rejects.toThrow(
        "the test store needs DESTACK_CI_STORE, DESTACK_CI_STORE_KEY_ID and DESTACK_CI_STORE_TOKEN together",
    );
});

test("report refused writes", async () => {
    // record a file and a check over a bucket refusing every write
    const host = testHost();
    const clock = new SimulatedClock(START);
    const refusing = new (class extends MemoryBucket {
        /** Refuse every write, as an unreachable bucket does. */
        override async put(): Promise<never> {
            throw new Error("bucket is unreachable");
        }
    })({ ...host, clock });
    const written: string[] = [];
    const decoder = new TextDecoder();
    const stderr = {
        ...host.process.stderr,
        writeSync: (chunk: string | Uint8Array) => {
            written.push(typeof chunk === "string" ? chunk : decoder.decode(chunk));
        },
    };
    const environment = { ...host, clock, process: { ...host.process, stderr } };
    const store = new TestStore(refusing, environment);
    await store.record("@example/notes", new Map([["a.test.ts", 10]]));
    await store.check("@example/notes", 1000);

    // expect each refused write reported by its key
    expect(written).toEqual([
        "cannot record 'tests/@example/notes/latest.json': bucket is unreachable\n",
        "cannot record 'tests/@example/notes/check.json': bucket is unreachable\n",
    ]);
});

test("read file, check and setup durations together without check overwriting files", async () => {
    // record files with setup, then check separately
    const { store } = bucketStore();
    await store.record("@example/notes", new Map([["a.test.ts", 250]]), 42_000);
    await store.check("@example/notes", 8_000);

    // expect all three read back cleanly
    const read = await store.read("@example/notes");
    expect({
        files: Object.fromEntries(read.files),
        check: read.check,
        setup: read.setup,
    }).toEqual({
        files: { "a.test.ts": 250 },
        check: 8_000,
        setup: 42_000,
    });
});

test("record check and sharded test outcomes by input digest", async () => {
    // record check and two separate shards for one input digest
    const { store } = bucketStore();
    await store.check("@example/notes", 4_000, "digest-1");
    await store.record("@example/notes", new Map([["a.test.ts", 10]]), undefined, "digest-1");
    await store.record(
        "@example/notes",
        new Map([
            ["b.test.ts", 20],
            ["c.test.ts", 30],
        ]),
        undefined,
        "digest-1",
    );

    // expect both shards and the check under digest-1, and nothing under digest-2
    const hit = (await store.read("@example/notes", "digest-1")).outcome;
    const miss = (await store.read("@example/notes", "digest-2")).outcome;
    expect({
        hit: { check: hit.check, files: [...hit.files].toSorted() },
        miss: { check: miss.check, files: [...miss.files] },
    }).toEqual({
        hit: { check: "pass", files: ["a.test.ts", "b.test.ts", "c.test.ts"] },
        miss: { check: undefined, files: [] },
    });
});
