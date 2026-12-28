import { feed } from "./feed.ts";

/** Answer every feed without events. */
export const { list } = feed.handle({
    list: async () =>
        await Promise.resolve({
            root: null,
            records: [],
            gone: [],
            refusals: [],
            isCreatable: false,
            cursor: null,
            hasMore: false,
            interval: null,
        }),
});
