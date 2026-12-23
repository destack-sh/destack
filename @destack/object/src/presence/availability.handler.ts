import { defineHandler } from "../declare/handler.ts";
import { availability } from "./availability.ts";

/** Record a person's availability. */
export default defineHandler(availability, {
    set: {
        // clear the earlier text and end where the new status has none
        handle: async (call, next) =>
            await next(call.with({ input: { text: "", until: null, ...call.input } })),
    },
});
