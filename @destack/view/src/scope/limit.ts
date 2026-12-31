import { DEFAULT_PAGE_LIMIT } from "@destack/object";
import { ObjectQuery } from "@destack/object/client";
import { type Accessor, createMemo, createSignal, untrack } from "../solid/reactive.ts";

/** Where a page stores how many rows it reads, for the way back to it. */
export interface StoredLimit {
    /** Read the stored rows, absent for the first page. */
    readonly read: () => number | undefined;
    /** Store the rows. */
    readonly write: (limit: number) => void;
}

/** Create the number of rows a list requires, the first ones again once its question changes. */
export function createLimit(
    question: Accessor<ObjectQuery<unknown> | string | undefined>,
    options: {
        /** The rows it starts with, a page by default. */
        readonly first?: number;
        /** The most rows it requires, any number by default. */
        readonly most?: number;
        /** Where the page stores them. */
        readonly stored?: StoredLimit;
    } = {},
): {
    /** The rows it requires. */
    readonly limit: Accessor<number>;
    /** Require twice as many rows, so reading them all costs twice their number at most. */
    readonly double: () => void;
} {
    // start over once the question changes
    const { first: start = DEFAULT_PAGE_LIMIT, most = Infinity, stored } = options;
    const asked = createMemo(() => ({ question: question() }), {
        equals: ({ question: one }, { question: other }) =>
            one instanceof ObjectQuery && other instanceof ObjectQuery
                ? one.isSame(other)
                : one === other,
    });
    const first = createMemo(() => stored?.read() ?? start);
    const [limit, setLimit] = createSignal(() => {
        asked();

        return first();
    });

    // store the limit with it
    const double = () => {
        const next = setLimit(Math.min(2 * untrack(limit), most));
        stored?.write(next);
    };

    return { limit, double };
}
