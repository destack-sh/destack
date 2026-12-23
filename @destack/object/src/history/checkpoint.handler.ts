import { defineHandler } from "../declare/handler.ts";
import { checkpoint } from "./checkpoint.ts";

/** Mark the log position a checkpoint is created at. */
export default defineHandler(checkpoint, {
    create: async (call, next) =>
        next(call.with({ input: { ...call.input, position: call.base } })),
});
