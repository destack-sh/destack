import { Digest } from "@destack/schema";
import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { BuildFileCache } from "./cache.ts";

/** Fail a read of a value that is stored. */
const read = () => Promise.reject(new Error("the values are stored"));

/** A file of a number of bytes, its digest a repeated character. */
const fileOf = (character: string, size: number) => ({
    digest: Digest.parse(character.repeat(64)),
    size,
});

test("share values between owners and running reads within one", async () => {
    // derive a value twice as each of two owners at once
    const first = BuildFileCache.of(testSimulation().telemetry);
    const second = first.fork();
    const file = fileOf("a", 1);
    const runs: string[] = [];
    const derive = (owner: string) => async () => {
        runs.push(owner);

        return { owner };
    };
    const together = await Promise.all([
        first.derive(file, "owner", derive("first")),
        first.derive(file, "owner", derive("first")),
        second.derive(file, "owner", derive("second")),
        second.derive(file, "owner", derive("second")),
    ]);

    // expect a run per owner, the first value for all, and no run once it is stored
    const later = await first.fork().derive(file, "owner", derive("third"));
    expect({ runs, values: new Set([...together, later]) }).toEqual({
        runs: ["first", "second"],
        values: new Set([{ owner: "first" }]),
    });
});

test("read again after a failed read", async () => {
    // fail a read two callers join, then read again
    const cache = new BuildFileCache();
    const file = fileOf("a", 1);
    const failure = new TypeError("the first read fails");
    const failed = await Promise.allSettled([
        cache.bytes(file, () => Promise.reject(failure)),
        cache.bytes(file, () => Promise.reject(failure)),
    ]);
    const again = await cache.bytes(file, async () => new Uint8Array([1]));
    expect({ failed, again }).toEqual({
        failed: [
            { status: "rejected", reason: failure },
            { status: "rejected", reason: failure },
        ],
        again: new Uint8Array([1]),
    });
});

test("drop the least recently used values past 4 MiB", async () => {
    // derive three values of 1.5 MiB, using the first again before the third
    const cache = BuildFileCache.of(testSimulation().telemetry);
    const runs: string[] = [];
    const take = async (name: string) =>
        await cache.derive(fileOf(name, 1.5 * 1024 * 1024), "name", async () => {
            runs.push(name);

            return name;
        });
    for (const name of ["a", "b", "a", "c", "a", "b"]) {
        await take(name);
    }
    expect(runs).toEqual(["a", "b", "c", "b"]);
});

test("refuse a stored value of another kind or name", async () => {
    // store bytes where a manifest and a derived value are asked
    const file = fileOf("a", 1);
    const bytes = { kind: "bytes", size: 1, bytes: new Uint8Array() } as const;
    const cache = new BuildFileCache(
        new Map([
            [`manifest ${file.digest}`, bytes],
            [`derived ${file.digest} parsed`, bytes],
        ]),
    );
    const refused = await Promise.allSettled([
        cache.manifest(file, read),
        cache.derive(file, "parsed", read),
    ]);
    expect(refused).toEqual([
        {
            status: "rejected",
            reason: new TypeError(`the value 'manifest' of file '${file.digest}' is 'bytes'`),
        },
        {
            status: "rejected",
            reason: new TypeError(`the value 'parsed' of file '${file.digest}' is 'bytes'`),
        },
    ]);
});
