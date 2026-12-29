import { feed } from "./feed.ts";

/** Answer every feed without events. */
export default feed.handle({
    list: async () =>
        await Promise.resolve({
            records: [],
            deleted: [],
            next: { kind: "later", cursor: null },
        }),
});
