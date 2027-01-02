import { expect, test } from "@destack/test";
import { LogTail, type TailEntry } from "./tail.ts";

test("read on until the head", async () => {
    // log three entries, of which one read returns two
    const log: TailEntry[] = [1, 2, 3].map((sequence) => ({
        sequence,
        transaction: `transaction-${sequence}`,
        table: "note",
        scope: "space",
    }));
    const tail = new LogTail<TailEntry>();
    const next = async (after: number) => {
        await tail.advance(0, after, 3, (from) => {
            const entries = log.filter(({ sequence }) => sequence > from).slice(0, 2);
            const sequence = entries.at(-1)?.sequence ?? from;

            return Promise.resolve({ entries, sequence, logStart: 0, isLast: sequence === 3 });
        });

        return tail.page(after, new Set(["note"]), undefined, 10);
    };

    // read the rest without another commit
    expect(await next(0)).toEqual({ entries: log.slice(0, 2), sequence: 2, isLast: false });
    expect(await next(2)).toEqual({ entries: log.slice(2), sequence: 3, isLast: true });
});

test("read again after a failed read", async () => {
    // read an empty log, then fail the read after a commit
    const tail = new LogTail<TailEntry>();
    const empty = { entries: [], sequence: 0, logStart: 0, isLast: true };
    await tail.advance(0, 0, undefined, () => Promise.resolve(empty));
    const failure = new Error("connection closed");
    await expect(tail.advance(1, 0, undefined, () => Promise.reject(failure))).rejects.toBe(
        failure,
    );

    // expect the commit's entry from the next read
    const entry = { sequence: 1, transaction: "transaction-1", table: "note", scope: "space" };
    await tail.advance(1, 0, undefined, () =>
        Promise.resolve({ entries: [entry], sequence: 1, logStart: 0, isLast: true }),
    );
    expect(tail.page(0, new Set(["note"]), undefined, 10)).toEqual({
        entries: [entry],
        sequence: 1,
        isLast: true,
    });
});

test("drop a read that began before a reset", async () => {
    // reset the tail while it reads an old entry
    const tail = new LogTail<TailEntry>();
    const old = { sequence: 9, transaction: "transaction-9", table: "note", scope: "space" };
    const reading = Promise.withResolvers<void>();
    const advancing = tail.advance(5, 0, undefined, async () => {
        await reading.promise;

        return { entries: [old], sequence: 9, logStart: 0, isLast: true };
    });
    tail.reset();
    reading.resolve();
    await advancing;
    expect(tail.page(0, new Set(["note"]), undefined, 10)).toBeUndefined();

    // expect the new log's entry alone
    const entry = { ...old, sequence: 1, transaction: "transaction-1" };
    await tail.advance(5, 0, undefined, () =>
        Promise.resolve({ entries: [entry], sequence: 1, logStart: 0, isLast: true }),
    );
    expect(tail.page(0, new Set(["note"]), undefined, 10)).toEqual({
        entries: [entry],
        sequence: 1,
        isLast: true,
    });
});
