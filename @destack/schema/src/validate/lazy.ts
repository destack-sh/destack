import * as z from "zod";

/** Make a schema built on first use and kept, as recursive and late-bound schemas need. */
export function lazy<Built extends z.ZodType>(build: () => Built): z.ZodLazy<Built> {
    // build once, since describers call the getter on every visit
    let built: Built | undefined;

    return z.lazy(() => (built ??= build()));
}
