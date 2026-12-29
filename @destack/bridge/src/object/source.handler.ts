import { defineHandler } from "@destack/object";
import { source } from "./source.ts";

/** Synchronize a source when a person asks for it. */
export default defineHandler(source, {
    refresh: (call) => call.update({ dueAt: call.now }),
    prune: (call) => call.update({ prunedAt: call.now, dueAt: call.now }),
    unfollow: (call) => call.update({ endedAt: call.now, dueAt: call.now }),
});
