import { expect, test } from "@destack/test";
import { ObjectReference } from "@destack/sync";
import { type Hit, SearchOptions } from "./search.ts";

/** Create a hit by its number, with its relevance and last edit. */
function hit(id: number, relevance: number, updatedAt?: number): Hit {
    const reference = ObjectReference.parse({
        packageId: "package-01a20874-9902-72d2-82c8-45c26af8a821",
        type: "task",
        scope: "space-01a20874-9902-72d2-82c8-45c26af8a822",
        id: `task-01a20874-9902-72d2-82c8-45c26af8a83${id}`,
    });

    return { reference, relevance, row: updatedAt === undefined ? {} : { updatedAt } };
}

test("order hits by relevance or edit", () => {
    // rank an old match, two edited at once, and one of a type without edits
    const hits = [hit(1, 1, 30), hit(2, 3, 10), hit(3, 1, 30), hit(4, 2)];
    const order = (sort: SearchOptions["sort"]) =>
        hits
            .toSorted((one, other) =>
                SearchOptions.compare(sort === undefined ? {} : { sort }, one, other),
            )
            .map(({ reference }) => reference.id.at(-1));

    expect([order(undefined), order("relevance"), order("edited")]).toEqual([
        ["2", "4", "3", "1"],
        ["2", "4", "3", "1"],
        ["3", "1", "2", "4"],
    ]);

    // take a hit as equal to itself
    expect(SearchOptions.compare({}, hit(1, 1, 30), hit(1, 1, 30))).toBe(0);
});
