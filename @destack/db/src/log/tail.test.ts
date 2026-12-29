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
