import { createHash } from "node:crypto";
import { expect, refusal, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { MemoryBucket } from "./memory.ts";
import { SimulatedClock } from "@destack/environment/simulation";

test("behave like a host bucket", async () => {
    // write three files, one locked for a minute
    const clock = new SimulatedClock(Date.UTC(2026, 9, 1));
    const bucket = new MemoryBucket({ clock, crypto: testHost().crypto });
    const first = await bucket.put("a/1", "hello");
    await bucket.put("a/2", "world", { retainUntil: new Date(clock.now() + 60_000) });
    await bucket.put("b", "!");

    // read a range, a failed precondition and a refused write
    const range = await (await bucket.get("a/1", { range: { offset: 1, length: 3 } }))?.text();
    const unchanged = await refusal(
        bucket.get("a/1", { onlyIf: { etagDoesNotMatch: first.etag } }),
    );
    const refusedWrite = await refusal(
        bucket.put("a/1", "again", { onlyIf: { etagMatches: "other" } }),
    );

    // list one entry a page, the delimited prefix once
    const pages: string[][] = [];
    let cursor: string | undefined;
    do {
        const page = await bucket.list({
            delimiter: "/",
            limit: 1,
            ...(cursor === undefined ? {} : { cursor }),
        });
        pages.push([...page.delimitedPrefixes, ...page.files.map((file) => file.key)]);
        cursor = page.truncated ? page.cursor : undefined;
    } while (cursor !== undefined);

    // refuse a lock lapsing now, and deleting the locked file until its lock lapses
    const lapsed = await refusal(bucket.put("c", "late", { retainUntil: new Date(clock.now()) }));
    const locked = await refusal(bucket.delete("a/2"));
    clock.advance(60_000);
    await bucket.delete("a/2");

    expect({
        range,
        unchanged: unchanged[0],
        refusedWrite: refusedWrite[0],
        pages,
        lapsed,
        locked,
        deleted: await bucket.head("a/2"),
    }).toEqual({
        range: "ell",
        unchanged: "PRECONDITION_FAILED",
        refusedWrite: "PRECONDITION_FAILED",
        pages: [["a/"], ["b"]],
        lapsed: [
            "BAD_REQUEST",
            "ARGUMENT_INVALID",
            "retain-until date '2026-10-01T00:00:00.000Z' is invalid: not in the future",
        ],
        locked: ["FORBIDDEN", "ACCESS_DENIED", "file 'a/2' is forbidden: locked"],
        deleted: null,
    });
});

test("verify supplied checksums", async () => {
    const bucket = new MemoryBucket({
        clock: new SimulatedClock(Date.UTC(2026, 9, 1)),
        crypto: testHost().crypto,
    });
    const sha256 = createHash("sha256").update("hello").digest("hex");

    const stored = await bucket.put("a", "hello", { sha256 });
    expect([
        stored.digest.toJSON().sha256,
        await refusal(bucket.put("b", "hello", { sha256: "0".repeat(64) })),
    ]).toEqual([
        sha256,
        [
            "BAD_REQUEST",
            "CONTENT_INVALID",
            "object checksum is invalid: does not match its contents",
        ],
    ]);
});

test("count versions per bucket", async () => {
    // write twice to one bucket and once to another
    const clock = new SimulatedClock(Date.UTC(2026, 9, 1));
    const first = new MemoryBucket({ clock, crypto: testHost().crypto });
    const second = new MemoryBucket({ clock, crypto: testHost().crypto });
    const versions = [
        (await first.put("a", "1")).version,
        (await first.put("a", "2")).version,
        (await second.put("a", "1")).version,
    ];

    expect(versions).toEqual(["1", "2", "1"]);
});
