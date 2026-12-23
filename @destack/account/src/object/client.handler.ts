import { defineHandler } from "@destack/object";
import { client } from "./client.ts";

/** Unsubscribe a client from pushes, and record its activity. */
export default defineHandler(client, {
    unsubscribe: (call) => call.update({ push: null }),
    report: (call) => call.update({ lastActiveAt: call.now }),
});
