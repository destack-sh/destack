import { defineHandler } from "@destack/object";
import { SHORTEST_INTERVAL, source, SourceWatch, SYNCED_CONDITION } from "./source.ts";

/** The shortest time between two polls of an open account. */
const POLL_INTERVAL = 30_000;

/** Synchronize a source when a person asks for it. */
export default defineHandler(source, {
    refresh: (call) => call.update({ dueAt: call.now }),
    poll: async (call) => {
        // find the next time of a poll
        const { readAt, dueAt, endedAt, suspendedAt, loan, watch } = call.target;
        const wait = loan === null ? SHORTEST_INTERVAL : POLL_INTERVAL;
        const at = readAt === null ? call.now : Math.max(call.now, readAt + wait);

        // skip due, stopped, failing and watched sources
        const isDue = dueAt !== null && dueAt <= at;
        const isStopped = endedAt !== null || suspendedAt !== null;
        const isFailing = call.target.conditions[SYNCED_CONDITION]?.status === "false";
        const isWatched = SourceWatch.isLive(watch, call.now);

        return isDue || isStopped || isFailing || isWatched
            ? call.target
            : await call.update({ dueAt: at });
    },
    prune: (call) => call.update({ prunedAt: call.now, dueAt: call.now }),
    unfollow: (call) => call.update({ endedAt: call.now, dueAt: call.now }),
});
